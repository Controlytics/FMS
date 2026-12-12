import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { FMS_TASKS, FMS_RESTART_TASKS } from '../../modules/services/windows-control.js';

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
  const names = one ? [one] : many;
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

  // 2026-12-04: the Services page reads and controls these tasks BY NAME. A
  // renamed task would read "not installed" on every server, silently.
  it('the Services page names exactly the tasks the scripts register', () => {
    const registered = REGISTRARS.flatMap(registeredTaskNames).sort();
    const onPage = [...Object.values(FMS_TASKS).map((t) => t.name), ...Object.values(FMS_RESTART_TASKS)].sort();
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

// Operator 2026-12-08: database backups in D:\FMS-backups (7 days), a copy of every
// downloaded report in D:\FMS-reports (one folder per report type, never deleted).
describe('Backup and report-copy folders (D:\\FMS-backups, D:\\FMS-reports)', () => {
  it('the defaults live once, in data-folders.ps1, and both folders are shipped', () => {
    const df = withoutComments(read('scripts/data-folders.ps1'));
    expect(df).toContain("$script:DigilogDefaultBackupDir = 'D:\\FMS-backups'");
    expect(df).toContain("$script:DigilogDefaultReportDir = 'D:\\FMS-reports'");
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

  it('the nightly backup keeps 7 days by default (backup-db, register, install, upgrade agree)', () => {
    expect(withoutComments(read('scripts/backup-db.ps1'))).toMatch(/\[int\]\$RetainDays\s*=\s*7\b/);
    expect(withoutComments(read('scripts/register-backup-task.ps1'))).toMatch(/\[int\]\$RetainDays\s*=\s*7\b/);
    expect(withoutComments(read('scripts/install.ps1'))).toMatch(/\$BackupRetainDays\s*=\s*7\b/);
    expect(withoutComments(read('scripts/upgrade.ps1'))).toMatch(/\$BackupRetainDays\s*=\s*7\b/);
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
