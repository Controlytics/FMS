import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { FMS_TASKS, FMS_RESTART_TASKS, FMS_RESTORE_TASK } from '../../modules/services/windows-control.js';

/**
 * Rules for the Windows scripts the installer ships (scripts/*.ps1|cmd|mjs),
 * each learnt from a failure that only showed on a customer-style machine.
 * Source-level on purpose: the scripts cannot run inside vitest.
 */
const REPO = join(__dirname, '..', '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');
const withoutComments = (src: string) => src.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');

/** The scripts build-installer.ps1 copies into {app}\scripts. */
function stagedScripts(): string[] {
  const m = read('scripts/build-installer.ps1').match(/foreach \(\$s in ((?:'[^']+',?\s*)+)\)\s*\{\s*Copy-Item \(Join-Path \$PSScriptRoot \$s\)/);
  if (!m) throw new Error('staging list not found in scripts/build-installer.ps1 - update this test');
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

/** The text of the first param( ... ) block, parentheses balanced. */
function paramBlock(src: string): string | null {
  const at = src.search(/\bparam\s*\(/i);
  if (at < 0) return null;
  let depth = 0;
  for (let i = src.indexOf('(', at); i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return src.slice(at, i + 1);
  }
  return null;
}

const REGISTRARS = ['register-backup-task.ps1', 'register-cert-check-task.ps1', 'register-restart-tasks.ps1'];

/** Task names a register-*-task(s).ps1 creates: $taskName = '...' or $taskNames = @('...', '...'). */
function registeredTaskNames(file: string): string[] {
  const src = read(`scripts/${file}`);
  const one = src.match(/\$taskName\s*=\s*'([^']+)'/)?.[1];
  const many = [...(src.match(/\$taskNames\s*=\s*@\(([^)]*)\)/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
  // 2026-12-17: register-restart-tasks.ps1 also registers the large-restore task ($restoreTask).
  const restore = src.match(/\$restoreTask\s*=\s*'([^']+)'/)?.[1];
  const names = [...(one ? [one] : many), ...(restore ? [restore] : [])];
  if (names.length === 0) throw new Error(`${file}: no $taskName / $taskNames - update this test`);
  return names;
}

const scriptDirs = ['scripts', 'installer/test'];
const ps1Files = scriptDirs.flatMap((d) => readdirSync(join(REPO, d)).filter((f) => f.endsWith('.ps1')).map((f) => `${d}/${f}`));

describe('Windows scripts', () => {
  // 2026-10-31: in an advanced script ([CmdletBinding()]) Windows PowerShell 5.1
  // leaves $PSScriptRoot EMPTY while it evaluates param() defaults. The Start-menu
  // "Apply server addresses" (no arguments) died there on every install since
  // 2026-10-10: `[string]$InstallDir = (Split-Path -Parent $PSScriptRoot)`.
  it.each(ps1Files)('%s: no $PSScriptRoot in an advanced script\'s param() defaults', (rel) => {
    const src = read(rel);
    if (!/\[CmdletBinding\(/i.test(src)) return;
    const block = paramBlock(withoutComments(src.slice(src.search(/\[CmdletBinding\(/i))));
    expect(block, `${rel}: no param block after [CmdletBinding()]`).not.toBeNull();
    expect(block!, `${rel}: resolve the default in the script body instead`).not.toMatch(/\$PSScriptRoot/i);
  });

  it('every sibling a shipped script calls is shipped too (else it fails on the customer PC)', () => {
    const staged = new Set(stagedScripts());
    const missing: string[] = [];
    for (const s of staged) {
      const src = withoutComments(read(`scripts/${s}`));
      const refs = s.endsWith('.cmd')
        ? [...src.matchAll(/%~dp0([\w.-]+\.(?:ps1|mjs|cmd))/g)].map((m) => m[1])
        : [...src.matchAll(/Join-Path \$(?:PSScriptRoot|scriptsDir) '([\w.-]+\.(?:ps1|mjs|cmd))'/g)].map((m) => m[1]);
      for (const r of refs) if (!staged.has(r)) missing.push(`${s} -> ${r}`);
    }
    // Start-menu shortcuts into {app}\scripts
    for (const m of read('installer/DigiLog.iss').matchAll(/Filename: "\{app\}\\scripts\\([\w.-]+)"/g)) {
      if (!staged.has(m[1])) missing.push(`DigiLog.iss -> ${m[1]}`);
    }
    // set-certificate.ps1 runs the checker by variable, not Join-Path literal
    if (!staged.has('check-certificate.mjs')) missing.push('set-certificate.ps1 -> check-certificate.mjs');
    expect(missing).toEqual([]);
    for (const s of staged) expect(existsSync(join(REPO, 'scripts', s)), s).toBe(true);
  });

  // Windows PowerShell 5.1 reads a BOM-less script in the ANSI code page: one
  // em dash in CODE tokenises as garbage (CHANGELOG, 2026-04); in a comment it is
  // harmless (backup-db.ps1 has a section sign there). cmd.exe reads .cmd in the
  // OEM code page. Node reads .mjs as UTF-8, so those are exempt.
  it('shipped .ps1 code and .cmd files are ASCII only', () => {
    const bad = stagedScripts().filter((s) => {
      if (s.endsWith('.mjs')) return false;
      let src = read(`scripts/${s}`);
      if (s.endsWith('.ps1')) src = withoutComments(src.replace(/<#[\s\S]*?#>/g, ''));
      return Array.from(src).some((ch) => ch.charCodeAt(0) > 0x7f);
    });
    expect(bad).toEqual([]);
  });

  it('every scheduled task is registered by install AND upgrade, and removed by uninstall', () => {
    const install = withoutComments(read('scripts/install.ps1'));
    const upgrade = withoutComments(read('scripts/upgrade.ps1'));
    const uninstall = withoutComments(read('scripts/uninstall.ps1'));
    const registrars = readdirSync(join(REPO, 'scripts')).filter((f) => /^register-.*-tasks?\.ps1$/.test(f));
    expect(registrars.sort()).toEqual(REGISTRARS);
    for (const r of registrars) {
      for (const name of registeredTaskNames(r)) {
        expect(uninstall, `uninstall.ps1 must remove '${name}'`).toMatch(new RegExp(`Unregister-ScheduledTask -TaskName '${name}'`));
      }
      expect(install, `install.ps1 must call ${r}`).toContain(`'${r}'`);
      expect(upgrade, `upgrade.ps1 must call ${r} (Setup's upgrade path never runs install.ps1)`).toContain(`'${r}'`);
    }
  });

  // 2026-12-25 (sandbox test of Setup): `sc stop` returns before the service has stopped, and Windows refuses to stop
  // the database while the API that depends on it still runs. Uninstall left the database running, its files deleted.
  it('uninstall waits for the API to stop before it stops the database, and for the database before it unregisters it', () => {
    const src = withoutComments(read('scripts/unregister-services.ps1'));
    const steps = [
      `'sc.exe' @('stop', $ApiService)`, 'Wait-ServiceStopped $ApiService',
      `'sc.exe' @('stop', $DbService)`, 'Wait-ServiceStopped $DbService', `$pgctl @('unregister'`,
    ].map((step) => src.indexOf(step));
    expect(steps.every((at) => at >= 0), `a step is missing: ${steps.join(', ')}`).toBe(true);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
  });

  // 2026-12-04: the Services page reads and controls these tasks BY NAME. A
  // renamed task would read "not installed" on every server, silently.
  it('the Services page names exactly the tasks the scripts register', () => {
    const registered = REGISTRARS.flatMap(registeredTaskNames).sort();
    // + the Backup page's large-restore task (2026-12-17), named in the app but not shown on the Services page.
    const onPage = [...Object.values(FMS_TASKS).map((t) => t.name), ...Object.values(FMS_RESTART_TASKS), FMS_RESTORE_TASK].sort();
    expect(onPage).toEqual(registered);
    // and the restart script restarts the two services the page shows
    const restart = read('scripts/restart-fms-service.ps1');
    expect(restart).toMatch(/\$ApiService\s*=\s*'DigiLogAPI'/);
    expect(restart).toMatch(/\$DbService\s*=\s*'DigiLogDB'/);
  });

  // Laptop servers: Windows' default skips a task on battery and kills a running
  // one when the charger is pulled (the nightly backup never ran on battery).
  it('every FMS scheduled task runs on battery too', () => {
    for (const r of REGISTRARS) {
      const src = withoutComments(read(`scripts/${r}`));
      expect(src, r).toMatch(/New-ScheduledTaskSettingsSet[^\n]*-AllowStartIfOnBatteries[^\n]*-DontStopIfGoingOnBatteries/);
    }
  });

  it('the legacy OpenSSL provider is staged for old .pfx files (set-certificate.ps1)', () => {
    const b = read('scripts/build-installer.ps1');
    expect(b).toMatch(/x64\\lib\\ossl-modules\\legacy\.dll/);
    expect(b).toMatch(/Join-Path \$sslDest 'ossl-modules\\legacy\.dll'/);
    expect(read('scripts/set-certificate.ps1')).toMatch(/\$env:OPENSSL_MODULES\s*=\s*Join-Path \(Split-Path \$OpenSsl\) 'ossl-modules'/);
  });

  // 2026-12-04: with the repo in OneDrive, unpacking the WHOLE PostgreSQL zip put
  // pgAdmin's files past the 260-character path limit; Expand-Archive rolled back,
  // deleted bin\ and the installer could not be built. Only bin/lib/share and only
  // node.exe are taken from the archives.
  it('the build takes only what it ships from the PostgreSQL and Node zips (no whole-zip unpack)', () => {
    const b = read('scripts/build-installer.ps1');
    expect(b).not.toMatch(/Expand-Archive[^\n]*\$PgZip/);
    expect(b).not.toMatch(/Expand-Archive[^\n]*\$NodeZip/);
    expect(b).toMatch(/foreach \(\$sub in 'bin','lib','share'\) \{\s*\$n = Expand-ZipEntries \$PgZip "\$pgPrefix\$sub\/"/);
    expect(b).toMatch(/Expand-ZipFile \$NodeZip \$nodeEntry \$nodeExe/);
  });
});

// 2026-12-26: the FMS shortcut showed a blank page: it opens a .url, which has no picture of its own.
describe('The FMS picture', () => {
  it('every shortcut to FMS, Installed apps and Setup itself use fms.ico, and Setup installs it', () => {
    const iss = read('installer/DigiLog.iss');
    const shortcuts = iss.split(/\r?\n/).filter((l) => /^Name: .*Filename: "\{app\}\\DigiLog\.url"/.test(l));
    expect(shortcuts).toHaveLength(2);
    for (const l of shortcuts) expect(l).toContain('IconFilename: "{app}\\fms.ico"');
    expect(iss).toMatch(/^Source: "fms\.ico"; DestDir: "\{app\}"/m);
    expect(iss).toMatch(/^SetupIconFile=fms\.ico\r?$/m);
    expect(iss).toMatch(/^UninstallDisplayIcon=\{app\}\\fms\.ico\r?$/m);
    expect([...readFileSync(join(REPO, 'installer/fms.ico')).subarray(0, 4)]).toEqual([0, 0, 1, 0]);
  });
});

// Setup, 2026-12-04: the database administrator's name and both database
// passwords are TYPED by the person installing. A typed password may hold
// ' @ : / # % $ and must never reach a command line or a log.
describe('Database accounts typed in Setup', () => {
  it('Setup passes every password in the environment, and install.ps1 drops each one before any child process starts', () => {
    const iss = read('installer/DigiLog.iss');
    const install = withoutComments(read('scripts/install.ps1'));
    const names = [...iss.matchAll(/AddSetupScriptSecret\('([A-Z_]+)'/g)].map((m) => m[1]);
    expect(names.sort()).toEqual(['FMS_SETUP_CERT_PASSWORD', 'FMS_SETUP_DB_APP_PASSWORD', 'FMS_SETUP_DB_SUPER_PASSWORD']);
    const firstChild = install.indexOf("'issue-lan-cert.ps1'");
    expect(firstChild).toBeGreaterThan(0);
    for (const n of [...names, 'FMS_SETUP_ADMIN_PASSWORD']) {
      expect(install, `install.ps1 must read ${n}`).toContain(`$env:${n}`);
      const dropped = install.search(new RegExp(`Remove-Item [^\\n]*Env:${n}\\b`));
      expect(dropped, `install.ps1 must Remove-Item Env:${n}`).toBeGreaterThan(0);
      expect(dropped, `${n} must be dropped before openssl / psql / node inherit it`).toBeLessThan(firstChild);
    }
    // the name is not a secret and goes as a parameter; no password does
    expect(iss).toMatch(/-DbSuperUser "' \+ DbSuperUserName \+ '"/);
    expect(iss).not.toMatch(/-(?:Db)?\w*Password\b/);
    // a script Setup runs can never wait, unseen, on a question
    expect(read('installer/run-setup-script.iss')).toMatch(/Params := '-NoProfile -NonInteractive /);
  });

  it('provision-db.ps1: the typed administrator, no fixed postgres account, the account password only over stdin', () => {
    const src = withoutComments(read('scripts/provision-db.ps1'));
    expect(src).toMatch(/'-U', \$SuperUser, '--auth=scram-sha-256', "--pwfile=\$pwFile"/);
    expect(src).not.toMatch(/-U'?,?\s*'?postgres\b/);
    expect(src, 'a DO block with a password lands in the server log on any error').not.toMatch(/DO\s+\$\$[\s\S]{0,400}PASSWORD/);
    const pwLines = src.split('\n').filter((l) => /PASSWORD '/.test(l));
    expect(pwLines.length).toBeGreaterThan(0);
    for (const l of pwLines) expect(l.trim(), 'the password SQL must go through Invoke-SecretSql').toMatch(/^Invoke-SecretSql "/);
    const fn = src.slice(src.indexOf('function Invoke-SecretSql'), src.indexOf('function Invoke-SecretSql') + 1600);
    expect(fn).toMatch(/SET log_statement TO 'none'/);
    expect(fn).toMatch(/SET log_min_error_statement TO panic/);
    expect(fn).toMatch(/-f -/);              // stdin, never -c (a command line)
    expect(fn).toMatch(/'\*{8}'/);            // psql's own error text is masked
  });

  it('the password is URL-encoded where DATABASE_URL is written and decoded where a shipped script reads it', () => {
    expect(withoutComments(read('scripts/install.ps1'))).toMatch(/postgresql:\/\/digilog:\$\(\[uri\]::EscapeDataString\(\$appDbPassword\)\)@/);
    expect(withoutComments(read('scripts/provision-db.ps1'))).toMatch(/\[uri\]::EscapeDataString\(\$AppPassword\)/);
    const readers = stagedScripts().filter((s) => s.endsWith('.ps1') && /postgres\(\?:ql\)\?:\/\//.test(read(`scripts/${s}`)));
    expect(readers.sort()).toEqual(['backup-db.ps1', 'restore-database.ps1', 'upgrade.ps1']);
    for (const s of readers) {
      const full = withoutComments(read(`scripts/${s}`));
      // only the statements right after the URL parse: other regexes reuse $Matches
      const at = full.search(/postgres\(\?:ql\)\?:\/\//);
      const src = full.slice(at, at + 600);
      const all = (src.match(/\$Matches\[2\]/g) ?? []).length;
      const decoded = (src.match(/\[uri\]::UnescapeDataString\(\$Matches\[2\]\)/g) ?? []).length;
      expect(all, `${s}: parses no password?`).toBeGreaterThan(0);
      expect(decoded, `${s}: every password read from DATABASE_URL must be [uri]::UnescapeDataString-decoded`).toBe(all);
    }
  });

  it('the certificate chosen in Setup: its password never on a command line, applied once FMS runs, never a question', () => {
    const iss = read('installer/DigiLog.iss');
    const params = iss.slice(iss.indexOf('function CertParams'), iss.indexOf('end;', iss.indexOf('function CertParams')));
    expect(params).toMatch(/CertPfx/);
    expect(params, 'CertParams builds install.ps1 parameters: file paths only').not.toMatch(/Password/i);
    const install = withoutComments(read('scripts/install.ps1'));
    expect(install).not.toMatch(/\[string\]\$Cert\w*Pass/);
    expect(install, 'kept as a SecureString, the form set-certificate.ps1 takes').toMatch(/ConvertTo-SecureString \$env:FMS_SETUP_CERT_PASSWORD -AsPlainText -Force/);
    const health = install.indexOf('Wait-DigilogHealth -Port $ApiPort -Seconds 120');
    const apply = install.indexOf("'set-certificate.ps1'");
    expect(apply, 'switched only once FMS answers on its own certificate').toBeGreaterThan(health);
    expect(install.slice(apply - 400, apply)).toMatch(/Yes = \$true; ResultFile = \$resultFile/);
    // every question set-certificate.ps1 can ask is behind -Yes / the interactive menu
    const sc = withoutComments(read('scripts/set-certificate.ps1'));
    const asks = [...sc.matchAll(/Read-Host/g)].map((m) => m.index!);
    expect(asks.length).toBeGreaterThan(0);
    for (const at of asks) expect(sc.slice(Math.max(0, at - 420), at), 'a Read-Host Setup could reach').toMatch(/-not \$Yes|if \(\$interactive\)/);
  });

  it('digilog.env and the certificate private keys are locked to SYSTEM + Administrators', () => {
    const install = withoutComments(read('scripts/install.ps1'));
    const lock = install.indexOf('Protect-DigilogPath -Path $configDir -Folder');
    expect(lock).toBeGreaterThan(0);
    expect(lock, 'lock the folder BEFORE digilog.env is written into it').toBeLessThan(install.indexOf('Set-Content -Path $envFile'));
    // upgrade.ps1 locks config\, both keys and db\ in one loop (2026-12-10, INF-03).
    const upgrade = withoutComments(read('scripts/upgrade.ps1'));
    expect(upgrade).toContain('@{ Path = $configDir; Folder = $true }');
    expect(upgrade).toContain('Protect-DigilogPath -Path $p.Path -Folder:$p.Folder');
    const cert = withoutComments(read('scripts/issue-lan-cert.ps1'));
    expect(cert).toMatch(/foreach \(\$k in @\(\$caKey, \$srvKey\)\)[\s\S]{0,80}Protect-DigilogPath -Path \$k/);
    const helper = withoutComments(read('scripts/secure-paths.ps1'));
    expect(helper).toContain("'/inheritance:r'");
    expect(helper).toContain('Set-DigilogLockedAcl -Path $Path -Grants @("*S-1-5-18:$grant", "*S-1-5-32-544:$grant") -Folder:$Folder');
  });
});

// Database backups in the data root's backups folder, 14 days: the approved OQ script TS-01 step 12.12
// (C:\ProgramData\DigiLog\backups, operator 2026-12-14, DECISIONS #72; D:\FMS-backups and 7 days from
// 2026-12-08). A copy of every downloaded report in D:\FMS-reports (one folder per report type, never deleted).
// INF-13 (security audit 2026-12-10, fixed 2026-12-15): apply-schema.ps1 runs IN its caller's
// process (provision-db, upgrade, restore-database), so what it puts in the environment every
// later child of Setup inherited: the database address with its password, and the superadmin
// password typed in Setup. upgrade.ps1 left PGPASSWORD set for node, schtasks and the rest.
describe('INF-13: install secrets live only as long as the child that needs them', () => {
  it('apply-schema.ps1 puts DATABASE_URL, INITIAL_ADMIN_PASSWORD and SEED_INSTALL_BASELINE back as they were, in its finally', () => {
    const src = withoutComments(read('scripts/apply-schema.ps1'));
    expect(src).toMatch(/\$secretEnvNames = 'DATABASE_URL', 'INITIAL_ADMIN_PASSWORD', 'SEED_INSTALL_BASELINE'/);
    const saved = src.indexOf("$envBefore[$n] = [Environment]::GetEnvironmentVariable($n, 'Process')");
    expect(saved).toBeGreaterThan(0);
    expect(saved).toBeLessThan(src.indexOf('$env:DATABASE_URL = $DatabaseUrl'));
    const fin = src.slice(src.lastIndexOf('finally {'));
    expect(fin).toMatch(/\[Environment\]::SetEnvironmentVariable\(\$n, \$envBefore\[\$n\], 'Process'\)/);
  });

  it('upgrade.ps1 drops PGPASSWORD right after each psql / pg_dump, and its throwaway password is from a CSPRNG', () => {
    const src = withoutComments(read('scripts/upgrade.ps1'));
    const sets = [...src.matchAll(/\$env:PGPASSWORD = /g)].map((m) => m.index!);
    expect(sets.length).toBe(4);
    sets.forEach((at, i) => {
      const next = i + 1 < sets.length ? sets[i + 1] : src.length;
      const drop = src.indexOf('Remove-Item Env:PGPASSWORD', at);
      expect(drop, `PGPASSWORD set #${i + 1} is never dropped`).toBeGreaterThan(at);
      expect(drop, `PGPASSWORD set #${i + 1} must be dropped before the next step`).toBeLessThan(next);
      // between the set and the drop: one psql / pg_dump call, nothing else that starts a process
      const span = src.slice(at, drop);
      expect((span.match(/psql\.exe|\$pgDump/g) ?? []).length, span).toBe(1);
      expect(span).not.toMatch(/apply-schema|schtasks|node|sc\.exe/);
    });
    expect(src.indexOf("apply-schema.ps1')")).toBeGreaterThan(src.indexOf('Remove-Item Env:PGPASSWORD', sets[1]));
    // ... and the other way: every psql / pg_dump call has the password, i.e. sits inside a set -> drop span.
    // pg_isready ($pgReady, used by Restart-DigilogDb while the database restarts) authenticates nothing.
    const spans = sets.map((at) => [at, src.indexOf('Remove-Item Env:PGPASSWORD', at)] as const);
    const calls = [...src.matchAll(/psql\.exe|& \$pgDump\b/g)].map((m) => m.index!);
    expect(calls.length).toBe(4);
    for (const c of calls) expect(spans.some(([a, b]) => c > a && c < b), `a database call at ${c} runs without PGPASSWORD`).toBe(true);
    expect(src).toMatch(/& \$pgReady -h \$dbHost -p \$dbPort/);
    expect(src).not.toMatch(/Get-Random/);
    expect(src).toMatch(/\[System\.Security\.Cryptography\.RandomNumberGenerator\]::Create\(\)\.GetBytes\(\$throwawayBytes\)/);
  });

  it.skipIf(process.platform !== 'win32')('run for real: the children get the values, the caller has none of them afterwards (and a value it had is kept)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inf13-'));
    try {
      const api = join(dir, 'api');
      const seen = join(dir, 'seen.txt');
      for (const d of [join(api, 'prisma'), join(api, 'node_modules', 'prisma', 'build')]) {
        spawnSync('cmd.exe', ['/c', 'mkdir', d]);
      }
      // stand-ins for prisma migrate deploy and the seed: they record what they inherited
      const rec = (who: string) => `require('fs').appendFileSync(${JSON.stringify(seen)}, '${who} ' + [!!process.env.DATABASE_URL, process.env.INITIAL_ADMIN_PASSWORD || '-', process.env.SEED_INSTALL_BASELINE || '-'].join(' ') + '\\n');`;
      writeFileSync(join(api, 'node_modules', 'prisma', 'build', 'index.js'), rec('migrate'));
      writeFileSync(join(api, 'prisma', 'seed.mjs'), `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); ${rec('seed')}`);
      writeFileSync(join(api, 'prisma', 'install-baseline.json'), '{}');
      const wrapper = join(dir, 'wrapper.ps1');
      writeFileSync(wrapper, [
        "$env:DATABASE_URL = 'kept-by-caller'",
        `& '${join(REPO, 'scripts', 'apply-schema.ps1')}' -NodeExe node -ApiDir '${api}' -DatabaseUrl 'postgresql://u:secret@h/db' -AdminPassword 'typed-in-setup' -UseInstallBaseline | Out-Null`,
        "Write-Output ('EXIT=' + $LASTEXITCODE)",
        "Write-Output ('URL=' + $env:DATABASE_URL)",
        "Write-Output ('PW=' + [string]$env:INITIAL_ADMIN_PASSWORD)",
        "Write-Output ('BASE=' + [string]$env:SEED_INSTALL_BASELINE)",
      ].join('\r\n'));
      const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', wrapper], { encoding: 'utf8' });
      expect(out.stdout, out.stderr).toContain('EXIT=0');
      expect(out.stdout).toContain('URL=kept-by-caller');
      expect(out.stdout).toMatch(/PW=\r?\n/);
      expect(out.stdout).toMatch(/BASE=\r?\n/);
      expect(readFileSync(seen, 'utf8').trim().split(/\r?\n/)).toEqual(['migrate true - -', 'seed true typed-in-setup 1']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// G-07 (security audit 2026-12-10, closed 2026-12-15): Prisma reads a .env beside the app by
// itself. Setup must never ship one, and the Prisma client must be generated where none exists
// (it records the .env path it saw at generate time). deployment-check names a stray one.
describe('G-07: no .env ships, and the Prisma client is generated without one', () => {
  it('build-installer.ps1 generates the client in a git-archive clean room and refuses any .env in the payload', () => {
    const src = withoutComments(read('scripts/build-installer.ps1'));
    const archive = src.indexOf('git archive --format=zip -o $archiveZip HEAD');
    const generate = src.indexOf('node node_modules/prisma/build/index.js generate --schema apps/api/prisma/schema.prisma');
    expect(archive).toBeGreaterThan(0);
    expect(generate).toBeGreaterThan(archive);
    expect(src).toContain("($_.Name -match '^\\.env($|\\.)' -and $_.FullName -notmatch '\\\\node_modules\\\\')");
    expect(src).toMatch(/if \(\$leaks\.Count -gt 0\) \{[\s\S]{0,400}exit 1/);
  });

  it('the service names its settings file (DOTENV_CONFIG_PATH), so the API never falls back to a .env in its folder', () => {
    expect(read('scripts/register-services.ps1')).toMatch(/<env name="DOTENV_CONFIG_PATH" value="\$EnvFile" \/>/);
  });
});

describe('Backup and report-copy folders (<data root>\\backups, D:\\FMS-reports)', () => {
  it('the defaults live once, in data-folders.ps1, and both folders are shipped', () => {
    const df = withoutComments(read('scripts/data-folders.ps1'));
    expect(df).toMatch(/function Get-DigilogDefaultBackupDir\(\[string\]\$DataRoot\) \{ return \(Join-Path \$DataRoot 'backups'\) \}/);
    expect(df).not.toContain('DigilogDefaultBackupDir =');
    expect(df).toContain("$script:DigilogFormerBackupDir = 'D:\\FMS-backups'");
    expect(df).toContain("$script:DigilogDefaultReportDir = 'D:\\FMS-reports'");
    expect(withoutComments(read('scripts/install.ps1'))).toContain('if (-not $BackupDir) { $BackupDir = Get-DigilogDefaultBackupDir $DataRoot }');
    expect(stagedScripts()).toEqual(expect.arrayContaining(['data-folders.ps1', 'backup-retention.ps1']));
    for (const s of ['install.ps1', 'upgrade.ps1']) {
      expect(withoutComments(read(`scripts/${s}`)), `${s} must dot-source data-folders.ps1`).toContain("(Join-Path $PSScriptRoot 'data-folders.ps1')");
    }
    expect(withoutComments(read('scripts/backup-db.ps1'))).toContain("(Join-Path $PSScriptRoot 'backup-retention.ps1')");
  });

  it('both folders are LOCKED to SYSTEM + Administrators (D:\\ lets every user read)', () => {
    const df = withoutComments(read('scripts/data-folders.ps1'));
    expect(df).toMatch(/function Initialize-DigilogDataFolder[\s\S]*Protect-DigilogPath -Path \$Path -Folder/);
    // Set-DigilogDataFolders (kept env, upgrade) initialises every folder it returns.
    expect(df).toMatch(/function Set-DigilogDataFolders[\s\S]*Initialize-DigilogDataFolder -Path \$path/);
    const install = withoutComments(read('scripts/install.ps1'));
    expect(install).toContain("Initialize-DigilogDataFolder -Path $BackupDir -What 'Database backups'");
    expect(install).toContain("Initialize-DigilogDataFolder -Path $ReportDir -What 'Report copies'");
    expect(install).toContain('Set-DigilogDataFolders -EnvFile $envFile -DataRoot $DataRoot');
    expect(withoutComments(read('scripts/upgrade.ps1'))).toContain('Set-DigilogDataFolders -EnvFile $envFile -DataRoot $DataRoot');
  });

  it('a fresh install stops when either folder is not on a local fixed disk (SYSTEM cannot see a mapped drive)', () => {
    const install = withoutComments(read('scripts/install.ps1'));
    const check = install.indexOf('Get-DigilogDriveProblem $f.Path');
    expect(check).toBeGreaterThan(0);
    // Before anything is written: no database, no env file, no service yet.
    expect(check).toBeLessThan(install.indexOf('Set-Content -Path $envFile'));
    expect(install.slice(check, check + 600)).toMatch(/exit 1/);
    const df = withoutComments(read('scripts/data-folders.ps1'));
    expect(df).toMatch(/'Fixed'\s*\{/);
    expect(df).toMatch(/StartsWith\('\\\\'\)/); // a \\server\share path is refused
    // Setup checks the drive before it copies a single file (fresh install only).
    const iss = read('installer/DigiLog.iss');
    expect(iss).toMatch(/function InitializeSetup: Boolean;[\s\S]{0,200}digilog\.env[\s\S]{0,80}DataDriveProblem/);
    expect(iss).toMatch(/GetDriveTypeW/);
    expect(iss).toMatch(/digilog\.env/);
  });

  it('the new env file names both folders; every backup writer reads BACKUP_DIR', () => {
    const install = read('scripts/install.ps1');
    expect(install).toMatch(/^BACKUP_DIR=\$BackupDir\r?$/m);
    expect(install).toMatch(/^REPORT_COPY_DIR=\$ReportDir\r?$/m);
    expect(withoutComments(read('scripts/backup-db.ps1'))).toMatch(/BACKUP_DIR/);
    expect(withoutComments(read('scripts/restore-database.ps1'))).toMatch(/Get-EnvValue \$envFile 'BACKUP_DIR'/);
    // The pre-upgrade dump goes to the same folder.
    const up = withoutComments(read('scripts/upgrade.ps1'));
    expect(up).toMatch(/\$backupDir = \$folders\['BACKUP_DIR'\]/);
  });

  it('the nightly backup keeps 14 days by default (backup-db, register, install, upgrade, Services page agree; OQ TS-01 12.12)', () => {
    expect(withoutComments(read('scripts/backup-db.ps1'))).toMatch(/\[int\]\$RetainDays\s*=\s*14\b/);
    expect(withoutComments(read('scripts/register-backup-task.ps1'))).toMatch(/\[int\]\$RetainDays\s*=\s*14\b/);
    expect(withoutComments(read('scripts/install.ps1'))).toMatch(/\$BackupRetainDays\s*=\s*14\b/);
    expect(withoutComments(read('scripts/upgrade.ps1'))).toMatch(/\$BackupRetainDays\s*=\s*14\b/);
    expect(FMS_TASKS['nightly-backup'].description).toContain('keeps the backups of the newest 14 days');
  });

  it('Setup asks for a disk D: only for the report copies; uninstall never removes the backups folder, -PurgeData included', () => {
    const iss = read('installer/DigiLog.iss');
    expect(iss).not.toContain('FMS-backups');
    expect(iss).toContain("'FMS keeps a copy of every downloaded report in D:\\FMS-reports, so the server '");
    const un = withoutComments(read('scripts/uninstall.ps1'));
    // the purge skips the backups folder when it sits in the data root
    expect(un).toMatch(/Where-Object \{ \$_\.Name -ne \$keepTop \}/);
    expect(un).toContain("$backupsKept = Join-Path $DataRoot 'backups'");
  });

  it('the status file is rewritten on success AND failure, in the backups folder', () => {
    const b = withoutComments(read('scripts/backup-db.ps1'));
    expect(b).toContain("'LAST-BACKUP-STATUS.txt'");
    expect(b).toContain('FMS database backup');
    // $statusFile is placed in the resolved backups folder, before any step can fail.
    expect(b.indexOf('$backupDir =')).toBeLessThan(b.indexOf('$statusFile'));
    // Pruning happens only after the new dump was written and checked.
    expect(b.indexOf('Select-DigilogStaleNightlyBackups')).toBeGreaterThan(b.search(/pg_dump/));
  });
});

// 2026-12-10 (found while wiring INJ-06): `else` after a foreach's closing brace is
// not a syntax error in PowerShell. It parses as a COMMAND named "else" and throws
// when that line runs. restore-database.ps1 had one in its failure handler from
// 84d5593 (2026-10-22) to 2026-12-10: every failed restore that moved the data back
// threw there, so the API stayed stopped and Disabled and no FAIL line was written.
// Only the PowerShell parser sees it; a regex over the text cannot.
const PARSE_SCAN = [
  '$root = $env:FMS_REPO_ROOT',
  "$files = @(Get-ChildItem -Path (Join-Path $root 'scripts'), (Join-Path $root 'installer') -Recurse -Include *.ps1, *.psm1 -File | Where-Object { $_.FullName -notlike '*node_modules*' })",
  "'FILES ' + $files.Count",
  'foreach ($f in $files) {',
  '  $t = $null; $e = $null',
  '  $ast = [System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$t, [ref]$e)',
  "  foreach ($x in $e) { 'PARSE ' + $f.Name + ':' + $x.Extent.StartLineNumber + ' ' + $x.Message }",
  "  $hits = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] -and @('else', 'elseif', 'catch', 'finally', 'until') -contains $n.GetCommandName() }, $true)",
  "  foreach ($h in $hits) { 'KEYWORD ' + $f.Name + ':' + $h.Extent.StartLineNumber + ' ' + $h.GetCommandName() }",
  '}',
].join('\n');

describe.skipIf(process.platform !== 'win32')('every PowerShell script parses, and no keyword is run as a command', () => {
  it('scripts/ and installer/: no parse error, no else / elseif / catch / finally / until parsed as a command', () => {
    const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-EncodedCommand', Buffer.from(PARSE_SCAN, 'utf16le').toString('base64')],
    { encoding: 'utf8', env: { ...process.env, FMS_REPO_ROOT: REPO }, timeout: 120_000 });
    expect(out.status, out.stderr).toBe(0);
    const lines = out.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const files = Number(lines.find((l) => l.startsWith('FILES '))?.slice(6));
    expect(files).toBeGreaterThan(30); // the scan really ran over the scripts
    expect(lines.filter((l) => !l.startsWith('FILES '))).toEqual([]);
  });
});

// INJ-06 (security audit 2026-12-10): the console restore loads a pg_dump archive as
// the database owner, with the archive's own schema, and re-creates nothing itself.
describe('restore-database.ps1 checks the database protections (INJ-06)', () => {
  const ps = withoutComments(read('scripts/restore-database.ps1'));
  const helper = read('scripts/restore-database-helper.mjs');

  it('reads them from the live database before the safety backup; checks them after the load and migrations, before the audit carry-over', () => {
    const before = ps.indexOf("Invoke-Helper @('schema-guards', '--out', $guardsFile) -AppCode");
    const after = ps.indexOf("Invoke-Helper @('schema-guards', '--before', $guardsFile) -AppCode");
    expect(before).toBeGreaterThan(ps.indexOf('$preFp = Get-Fingerprint'));
    expect(before).toBeLessThan(ps.indexOf("Log '[5/9] Safety backup"));
    expect(ps.slice(before, before + 300)).toMatch(/if \(-not \$guardsBefore\.ok\) \{ Fail /);
    expect(after).toBeGreaterThan(ps.indexOf("& (Join-Path $PSScriptRoot 'apply-schema.ps1')"));
    expect(after).toBeLessThan(ps.indexOf('Invoke-Helper $carryArgs -AppCode'));
    // A failed check and a lost protection both Fail: the catch moves the data back.
    const check = ps.slice(after, after + 600);
    expect(check).toMatch(/if \(-not \$guards\.ok\) \{ Fail /);
    expect(check).toMatch(/if \(@\(\$guards\.refuse\)\.Count\) \{ Fail "The restore was stopped: /);
    // What the live database already lacked goes on the BACKUP_RESTORED row.
    expect(ps).toMatch(/schemaProtectionsChecked = \$true; schemaProblemsRemaining = \$schemaProblemsRemaining/);
  });

  it("the helper runs the app's own reading and comparison, never a copy of them", () => {
    expect(helper).toMatch(/'schema-guards': schemaGuards,/);
    expect(helper).toMatch(/const \{ readSchemaGuards, compareSchemaGuards \} = await mod\('modules\/backup\/required-schema'\);/);
    expect(helper).not.toMatch(/pg_trigger|pg_rewrite|pg_proc/);
  });

});

// 2026-12-17 (DECISIONS #91): a backup over 100 MB restored from the Backup page runs through restore-database.ps1
// -FromApp, started by the on-demand task "DigiLog Restore Database". The operator: the application is DOWN from the
// start until the end, and starts again by itself.
describe('restore-database.ps1 -FromApp (large restore from the app)', () => {
  const ps = withoutComments(read('scripts/restore-database.ps1'));
  const helper = read('scripts/restore-database-helper.mjs');
  const reg = withoutComments(read('scripts/register-restart-tasks.ps1'));

  it('the task: SYSTEM, -FromApp, -NonInteractive, NO time limit, never two at once', () => {
    expect(reg).toMatch(/\$restoreTask\s*=\s*'DigiLog Restore Database'/);
    expect(reg).toMatch(/\$restoreArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"\$restoreScript`" -FromApp /);
    expect(reg).toMatch(/-MultipleInstances IgnoreNew -ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/);
    expect(reg).toMatch(/New-ScheduledTaskPrincipal -UserId 'SYSTEM'/);
  });

  it('stops the application FIRST, then checks the request against the database and the file', () => {
    const step0 = ps.indexOf('Restore requested from the application');
    const stop = ps.indexOf('Stop-Api', step0);
    const verify = ps.indexOf("Invoke-Helper @('verify-request'");
    const file = ps.indexOf("Invoke-Helper @('verify-file'");
    expect(step0).toBeGreaterThan(0);
    expect(stop).toBeGreaterThan(step0);
    expect(verify).toBeGreaterThan(stop);
    expect(file).toBeGreaterThan(verify);
    expect(file).toBeLessThan(ps.indexOf("Log '[1/9] Checking the backup file'"));
    expect(ps).toMatch(/if \(\$v\.userRole -ne 'SUPER_ADMIN' -and \$vf\.state -ne 'signed'\) \{ Fail /);
    expect(ps).toMatch(/\$vf\.contentSha256 -ne \$request\.contentSha256\) \{ Fail /);
  });

  it('asks nothing: the request carries reason, signature and "Restore anyway"; anomalies refuse instead of a prompt', () => {
    expect(ps).toMatch(/\$Reason = \[string\]\$request\.reason\s+\$Force = \$true\s+\$ApplyMigrations = \$true\s+\$AcceptChainAnomalies = \[bool\]\$request\.force/);
    expect(ps.indexOf('elseif ($RequestMode) { Fail')).toBeLessThan(ps.indexOf("Read-Host 'Type ACCEPT"));
    expect(ps.indexOf('if ($RequestMode) {\n    Log "  Signed in the application')).toBeGreaterThan(0);
  });

  it('a refusal "Restore anyway" can cure carries its code; expired requests never stand in front of a newer one', () => {
    expect(ps).toMatch(/\$script:refusalCode = 'AUDIT_ANOMALIES'/);
    expect(ps).toMatch(/if \(\$script:refusalCode\) \{ \$st\.refusal = \$script:refusalCode \}/);
    const loop = ps.indexOf('foreach ($p in $pending)');
    expect(loop).toBeGreaterThan(0);
    expect(ps.slice(loop, loop + 900)).toMatch(/message = 'The restore request expired before it was started\. Nothing was changed\.'/);
    expect(ps.indexOf('$requestTaken = [System.IO.Path]::ChangeExtension($live.FullName')).toBeGreaterThan(loop);
  });

  it('writes the result BEFORE the application starts again, on success and on failure', () => {
    const ok = ps.indexOf("state = 'succeeded'");
    expect(ok).toBeGreaterThan(0);
    expect(ok).toBeLessThan(ps.indexOf('if ($apiStopped) { [void](Start-Api $serviceStartType); $apiStopped = $false }', ok));
    const catchAt = ps.lastIndexOf('catch {');
    const failStatus = ps.indexOf('state = $outcome', catchAt);
    expect(failStatus).toBeGreaterThan(catchAt);
    expect(failStatus).toBeLessThan(ps.indexOf('Start-Api $serviceStartType', failStatus - 1));
  });

  it('WAPT-14 / #69 here too: the server copies are kept and changed records counted before the carry-over', () => {
    const keep = ps.indexOf("Invoke-Helper @('keep-live-copies', '--source', $asidePublic) -AppCode");
    expect(keep).toBeGreaterThan(ps.indexOf("& (Join-Path $PSScriptRoot 'apply-schema.ps1')"));
    expect(keep).toBeLessThan(ps.indexOf('Invoke-Helper $carryArgs -AppCode'));
    expect(ps).toMatch(/if \(\$changedCount\) \{ \$newCount \+= \$changedCount \}/);
    expect(helper).toMatch(/live\.liveAuditCopiesToKeepFromPark\(tx, source\)/);
    expect(helper).toMatch(/live\.putBackLiveAuditCopies\(tx, source,/);
    expect(helper).toMatch(/check\.findChangedAuditRecords\(source,/);
  });

  it('WAPT-28: psql is locked with the helper\'s own key before the backup streams in; the file\'s own pair is dropped', () => {
    expect(helper).toMatch(/\/\^\\\\restrict \\S\+\$\//);
    expect(helper).toMatch(/\/\^\\\\unrestrict \\S\+\$\//);
    const lock = helper.indexOf("psql.stdin.write(`\\\\restrict ${randomBytes(24).toString('hex')}\\n`)");
    expect(lock).toBeGreaterThan(0);
    expect(lock).toBeLessThan(helper.indexOf('const seen = await walkSqlFile(sqlFile, psql.stdin)'));
    expect(helper).not.toMatch(/stdin\.write\(`\\\\unrestrict/);
  });

  it('the nightly backup and the safety backup are signed; a failure to sign never fails the backup', () => {
    const b = withoutComments(read('scripts/backup-db.ps1'));
    const sign = b.indexOf('& $node $helper sign-file --file $backupFile');
    expect(sign).toBeGreaterThan(b.indexOf('Finish $false "pg_dump exited $dumpCode'));
    expect(sign).toBeLessThan(b.indexOf('$size = (Get-Item $backupFile).Length'));
    expect(b.slice(sign, b.indexOf('$size = (Get-Item $backupFile).Length'))).not.toMatch(/Finish \$false/);
    expect(ps.indexOf("Invoke-Helper @('sign-file', '--file', $safety)")).toBeLessThan(ps.indexOf('$safetySha = (Get-FileHash'));
  });
});

// The upgrade's folder step, run for real (Windows PowerShell 5.1): a BACKUP_DIR still on the former default
// D:\FMS-backups (installs of 2026-12-08..14) moves to the data root, as the approved OQ script TS-01 12.12 expects;
// any other value is the operator's and stays; a missing one is added (DECISIONS #72). The folder creation and lock
// are stubbed out: they need Administrator rights and are covered above.
describe.skipIf(process.platform !== 'win32')('Set-DigilogDataFolders moves the former D:\\FMS-backups to the data root', () => {
  const run = (envText: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'fms-folders-'));
    try {
      const envFile = join(dir, 'digilog.env');
      const root = join(dir, 'DigiLog');
      writeFileSync(envFile, envText.replace(/\n/g, '\r\n'), 'utf8');
      const ps = [
        `. '${join(REPO, 'scripts', 'address-config.ps1').replace(/'/g, "''")}'`,
        `. '${join(REPO, 'scripts', 'data-folders.ps1').replace(/'/g, "''")}'`,
        'function Initialize-DigilogDataFolder([string]$Path, [string]$What, [switch]$DryRun, [switch]$Required) { return $true }',
        '$r = Set-DigilogDataFolders -EnvFile $env:T_ENV -DataRoot $env:T_ROOT',
        "'RESULT=' + $r['BACKUP_DIR']",
        "'ENV=' + (Get-DigilogEnvKey $env:T_ENV 'BACKUP_DIR')",
        "'REPORTS=' + (Get-DigilogEnvKey $env:T_ENV 'REPORT_COPY_DIR')",
      ].join('\n');
      const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
      { encoding: 'utf8', env: { ...process.env, T_ENV: envFile, T_ROOT: root }, timeout: 60_000 });
      expect(out.status, out.stderr).toBe(0);
      const value = (k: string) => out.stdout.split(/\r?\n/).find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1).trim();
      return { root, result: value('RESULT'), env: value('ENV'), reports: value('REPORTS'), stdout: out.stdout };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('D:\\FMS-backups (any case, trailing \\) becomes <data root>\\backups in digilog.env and in the answer', () => {
    for (const former of ['D:\\FMS-backups', 'd:\\fms-backups\\']) {
      const r = run(`BACKUP_DIR=${former}\nREPORT_COPY_DIR=E:\\Reports\n`);
      expect(r.result, former).toBe(join(r.root, 'backups'));
      expect(r.env, former).toBe(join(r.root, 'backups'));
      expect(r.stdout).toContain('stay there');
      expect(r.reports).toBe('E:\\Reports'); // the report copies are never moved
    }
  }, 120_000);

  it('a folder the operator chose stays; a missing BACKUP_DIR is added as <data root>\\backups', () => {
    const kept = run('BACKUP_DIR=E:\\OurBackups\nREPORT_COPY_DIR=E:\\Reports\n');
    expect(kept.env).toBe('E:\\OurBackups');
    expect(kept.result).toBe('E:\\OurBackups');
    const added = run('REPORT_COPY_DIR=E:\\Reports\n');
    expect(added.env).toBe(join(added.root, 'backups'));
  }, 120_000);
});

// uninstall.ps1 -PurgeData, run for real on throwaway folders: since the backups folder is back inside the data root
// (DECISIONS #72) the purge removes everything there EXCEPT the backups folder; a backups folder outside the data root
// is never touched; a dry run and a plain uninstall delete nothing. The block is cut out of the script by its first and
// last lines, so this runs the shipped code, not a copy.
describe.skipIf(process.platform !== 'win32')('uninstall.ps1 -PurgeData keeps the backups folder', () => {
  const src = read('scripts/uninstall.ps1');
  const start = src.indexOf("$backupsKept = Join-Path $DataRoot 'backups'");
  const endMark = src.indexOf('(report copies) are never removed by uninstall.');
  const purgeBlock = src.slice(start, src.indexOf('\n', endMark));

  const run = (envText: string, flags: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'fms-purge-'));
    try {
      const root = join(dir, 'DigiLog');
      const outside = join(dir, 'OutsideBackups');
      const blockFile = join(dir, 'purge-block.ps1');
      writeFileSync(blockFile, 'param([string]$DataRoot,[switch]$PurgeData,[switch]$DryRun)\r\n' + purgeBlock + '\r\n', 'utf8');
      const ps = [
        "$ErrorActionPreference = 'Stop'",
        "foreach ($d in 'backups','db','config','logs','uploads') { New-Item -ItemType Directory -Force (Join-Path $env:T_ROOT $d) | Out-Null }",
        "New-Item -ItemType Directory -Force $env:T_OUT | Out-Null; Set-Content (Join-Path $env:T_OUT 'keep.sql') 'x'",
        "Set-Content (Join-Path $env:T_ROOT 'backups\\nightly-dfms-20261201-013000.sql') 'x'",
        "Set-Content (Join-Path $env:T_ROOT 'db\\PG_VERSION') '18'",
        "Set-Content (Join-Path $env:T_ROOT 'config\\digilog.env') ($env:T_ENVTEXT -replace '<OUT>', $env:T_OUT)",
        `& $env:T_BLOCK -DataRoot $env:T_ROOT ${flags} | Out-Null`,
        "'LEFT=' + ((Get-ChildItem -LiteralPath $env:T_ROOT -Force -ErrorAction SilentlyContinue | ForEach-Object Name | Sort-Object) -join ',')",
        "'ROOT=' + (Test-Path $env:T_ROOT)",
        "'NIGHTLY=' + (Test-Path (Join-Path $env:T_ROOT 'backups\\nightly-dfms-20261201-013000.sql'))",
        "'OUTSIDE=' + (Test-Path (Join-Path $env:T_OUT 'keep.sql'))",
      ].join('\n');
      const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
      { encoding: 'utf8', env: { ...process.env, T_ROOT: root, T_OUT: outside, T_BLOCK: blockFile, T_ENVTEXT: envText }, timeout: 60_000 });
      expect(out.status, out.stderr).toBe(0);
      const value = (k: string) => out.stdout.split(/\r?\n/).find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1).trim();
      return { left: value('LEFT'), root: value('ROOT'), nightly: value('NIGHTLY'), outside: value('OUTSIDE') };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('the block was found in the script', () => {
    expect(start).toBeGreaterThan(0);
    expect(purgeBlock).toContain('if ($PurgeData)');
  });

  it('backups in the data root: the purge leaves only the backups folder, its files intact', () => {
    const r = run('DATABASE_URL=x', '-PurgeData');
    expect(r.left).toBe('backups');
    expect(r.nightly).toBe('True');
  }, 60_000);

  it('BACKUP_DIR outside the data root: the data root goes, the backups folder is not touched', () => {
    const r = run('BACKUP_DIR=<OUT>', '-PurgeData');
    expect(r.root).toBe('False');
    expect(r.outside).toBe('True');
  }, 60_000);

  it('a dry run and an uninstall without -PurgeData delete nothing', () => {
    expect(run('DATABASE_URL=x', '-PurgeData -DryRun').left).toBe('backups,config,db,logs,uploads');
    expect(run('DATABASE_URL=x', '').left).toBe('backups,config,db,logs,uploads');
  }, 120_000);
});
