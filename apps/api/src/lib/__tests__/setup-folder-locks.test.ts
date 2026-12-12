/**
 * INF-01 / INF-02 / INF-03 (security assessment 2026-12-10, DECISIONS #62): Setup
 * trusts no folder it did not make.
 *
 *  - INF-01: every Windows user may create a folder under C:\ProgramData or at the
 *    root of D:\ before FMS is installed, and stays its OWNER, which can always give
 *    itself access again. The lock (secure-paths.ps1) now refuses junctions /
 *    symbolic links at or inside the path BEFORE any icacls call (icacls /T follows
 *    them), and makes Administrators the owner first. A first install refuses a data
 *    root that already holds keys, settings or a database, and stops when a folder
 *    it needs cannot be secured. The certificate tool locks custom-cert itself and
 *    names its work folder with 8 random hex digits.
 *  - INF-02: a program folder outside Program Files is locked (Users read + run).
 *  - INF-03: the database folder (files + PostgreSQL log) is locked after
 *    provisioning and on every upgrade.
 *  - Found after the first fix: icacls /inheritance:r + /grant:r kept any entry the
 *    maker of a folder had set by hand ("Everyone: read" on D:\FMS-backups). Every
 *    lock now goes through Set-DigilogLockedAcl, which resets the path itself first.
 *  - INF-01(c): a kept digilog.env counts as FMS's own only when Windows records that
 *    FMS was installed (HKLM: FMS's install record, or Setup's uninstall entry for an
 *    older install). Setup, upgrade.ps1 and install.ps1 refuse otherwise.
 *
 * Static checks read the scripts; the behaviour checks run the REAL scripts under
 * Windows PowerShell 5.1. This test process is not elevated, so they stop at the
 * point that needs Administrator (the owner change) - everything before it, the
 * refusals included, is exercised for real.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO = join(__dirname, '..', '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');
const withoutComments = (src: string) => src.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');
const SCRIPTS = join(REPO, 'scripts');

/** Awaited, not spawnSync: a blocked worker cannot answer vitest's own messages. */
function ps(command: string, ms = 120_000): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], { windowsHide: true });
    p.stdout.on('data', (d) => { out += String(d); });
    p.stderr.on('data', (d) => { out += String(d); });
    const t = setTimeout(() => { p.kill(); resolve({ code: null, out: out + '\n[timed out]' }); }, ms);
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out }); });
  });
}
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

describe('INF-01/02/03: the scripts (static)', () => {
  const helper = withoutComments(read('scripts/secure-paths.ps1'));
  const aclFn = helper.slice(helper.indexOf('function Set-DigilogLockedAcl'), helper.indexOf('function Protect-DigilogPath'));
  const lockFn = helper.slice(helper.indexOf('function Protect-DigilogPath'), helper.indexOf('function Protect-DigilogProgramFolder'));
  const progFn = helper.slice(helper.indexOf('function Protect-DigilogProgramFolder'), helper.indexOf('$script:DigilogInstallRecordKey ='));

  it('the lock looks for links, then changes the owner, then replaces EVERY permission (hand-set ones too)', () => {
    for (const fn of [lockFn, progFn]) {
      const link = fn.indexOf('Find-DigilogReparsePoint $Path');
      const owner = fn.indexOf("'/setowner' '*S-1-5-32-544'") >= 0 ? fn.indexOf("'/setowner' '*S-1-5-32-544'") : fn.indexOf("'/setowner', '*S-1-5-32-544'");
      const acl = fn.indexOf('Set-DigilogLockedAcl -Path $Path');
      expect(link, 'links checked').toBeGreaterThan(0);
      expect(owner, 'owner changed').toBeGreaterThan(link);
      expect(acl, 'permissions after the owner, through the one helper').toBeGreaterThan(owner);
      expect(fn, 'no permission change of its own').not.toContain("'/inheritance:r'");
      // No /C: a file whose owner or permissions cannot be changed is a failure.
      expect(fn).not.toMatch(/'\/C'/);
    }
    // The helper keeps the path closed at every moment: its FIRST icacls call on the path
    // is the lock itself, and it never /resets the path (a reset turns inheritance back on,
    // so a locked digilog.env or key would briefly carry its parent's "Users: read").
    // /inheritance:r + /grant:r alone keep an entry set by hand for anyone else, so the
    // stray entries are then removed and read back, and only then the CONTENTS are reset.
    const body = withoutComments(aclFn);
    const calls = [...body.matchAll(/& icacls\.exe ([^\r\n]+)/g)].map((m) => m[1]);
    expect(calls[0]).toMatch(/^\$Path '\/inheritance:r' '\/grant:r' @Grants/);
    for (const c of calls) expect(c, 'no /reset on the path itself').not.toMatch(/^\$Path[^\r\n]*'\/reset'|^@resetArgs/);
    expect(body).toContain("& icacls.exe (Join-Path $Path '*') '/reset' '/T' '/Q'");
    const lock = body.indexOf("'/inheritance:r' '/grant:r' @Grants");
    const strays = body.indexOf('GetAccessRules($true, $false, $sidType)');
    const contents = body.indexOf("(Join-Path $Path '*') '/reset'");
    expect(strays, 'stray entries after the lock').toBeGreaterThan(lock);
    expect(contents, 'contents reset after the stray entries').toBeGreaterThan(strays);
    expect(body).toMatch(/\$_\.AccessControlType -eq 'Deny' -or \$keep -notcontains \$_\.IdentityReference\.Value/);
    expect(body).not.toMatch(/'\/C'/);
    // The program folder keeps read + run for Users, and is left alone under Program Files.
    expect(progFn).toContain("'*S-1-5-32-545:(OI)(CI)RX'");
    for (const v of ['$env:ProgramFiles', '${env:ProgramFiles(x86)}', '$env:ProgramW6432']) expect(progFn).toContain(v);
    expect(progFn).toContain('[StringComparison]::OrdinalIgnoreCase');
  });

  it('a first install: checks the data root, takes it over and locks the program folder before writing anything', () => {
    const install = withoutComments(read('scripts/install.ps1'));
    const step = install.indexOf('if (-not (Test-Path $envFile) -and -not $DryRun) {');
    expect(step, 'step 0e').toBeGreaterThan(0);
    const firstWrite = install.indexOf('New-Item -ItemType Directory -Force -Path $dbDir, $uploadDir, $logDir, $configDir');
    expect(firstWrite).toBeGreaterThan(step);
    const block = install.slice(step, firstWrite);
    expect(block).toContain('Find-DigilogReparsePoint $DataRoot');
    expect(block).toMatch(/foreach \(\$sub in @\('config', 'db', 'certs', 'custom-cert'\)\)/);
    expect(block).toContain("icacls.exe $DataRoot '/setowner' '*S-1-5-32-544' '/T' '/Q'");
    expect(block).toContain("'*S-1-5-6:(OI)(CI)M'");
    expect(block).toMatch(/if \(-not \(Protect-DigilogProgramFolder \$InstallDir\)\)[\s\S]{0,400}exit 1/);
    // Its config\ lock and its two D:\ folders are required, not warnings.
    expect(install).toMatch(/elseif \(-not \(Test-Path \$envFile\)\) \{[\s\S]{0,300}FATAL: \$configDir could not be locked[\s\S]{0,120}exit 1/);
    expect(install).toContain("Initialize-DigilogDataFolder -Path $BackupDir -What 'Database backups' -DryRun:$DryRun -Required");
    expect(install).toContain("Initialize-DigilogDataFolder -Path $ReportDir -What 'Report copies' -DryRun:$DryRun -Required");
    const df = withoutComments(read('scripts/data-folders.ps1'));
    expect(df).toMatch(/if \(\$Required\) \{[\s\S]{0,300}exit 1/);
  });

  it('the database folder is locked after provisioning, before the service, and on every upgrade', () => {
    const install = withoutComments(read('scripts/install.ps1'));
    const provision = install.indexOf("& (Join-Path $scriptsDir 'provision-db.ps1') @provArgs");
    const stillUp = install.indexOf("-D $dbDir -m fast -w stop");
    const lock = install.indexOf('Protect-DigilogPath -Path $dbDir -Folder');
    const register = install.indexOf("& (Join-Path $scriptsDir 'register-services.ps1')");
    expect(provision).toBeGreaterThan(0);
    expect(lock, 'after provisioning (the cluster runs as this account then)').toBeGreaterThan(provision);
    expect(lock, 'after the stray-cluster stop, which needs the files').toBeGreaterThan(stillUp);
    expect(register, 'the service (SYSTEM) starts it after the lock').toBeGreaterThan(lock);
    const upgrade = withoutComments(read('scripts/upgrade.ps1'));
    expect(upgrade).toContain('@{ Path = $dbDir; Folder = $true }');
    expect(upgrade).toContain('Protect-DigilogProgramFolder $InstallDir');
  });

  it('the certificate tool locks custom-cert itself and names its work folder unpredictably', () => {
    const sc = withoutComments(read('scripts/set-certificate.ps1'));
    expect(sc).toContain("$workName   = '{0}-{1}' -f $stamp, ([guid]::NewGuid().ToString('N').Substring(0, 8))");
    const root = sc.indexOf('Protect-Folder $customRoot');
    const work = sc.indexOf('$work = Join-Path $customRoot $workName');
    expect(root).toBeGreaterThan(0);
    expect(work, 'custom-cert is locked before the work folder is made in it').toBeGreaterThan(root);
    expect(sc).not.toContain('Join-Path $customRoot $stamp');
    const fn = sc.slice(sc.indexOf('function Protect-Folder'), sc.indexOf('function Protect-Folder') + 1400);
    expect(fn).toContain('[IO.FileAttributes]::ReparsePoint');
    expect(sc).toContain(". (Join-Path $PSScriptRoot 'secure-paths.ps1')");
    expect(fn.indexOf("'/setowner'"), 'owner first').toBeGreaterThan(0);
    expect(fn.indexOf("'/setowner'"), 'owner first').toBeLessThan(fn.indexOf('Set-DigilogLockedAcl -Path $dir'));
  });

  it('every permission lock in the scripts goes through Set-DigilogLockedAcl', () => {
    for (const f of readdirSync(SCRIPTS).filter((n) => n.endsWith('.ps1'))) {
      // Block comments (<# ... #>) out too: the helper's note names the flag.
      const src = withoutComments(read(`scripts/${f}`).replace(/<#[\s\S]*?#>/g, ''));
      const count = src.split('/inheritance:r').length - 1;
      if (f === 'secure-paths.ps1') {
        expect(count, f).toBe(1);
        expect(aclFn).toContain('/inheritance:r');
      } else {
        expect(count, `${f} locks a path itself`).toBe(0);
      }
    }
  });

  it('INF-01(c): a kept digilog.env is FMS\'s own only when Windows records an install (Setup, upgrade.ps1, install.ps1)', () => {
    const iss = read('installer/DigiLog.iss');
    const rules = read('installer/setup-rules.iss');
    const sp = withoutComments(read('scripts/secure-paths.ps1'));
    // One uninstall-entry name, from Setup's AppId, in both rules.
    const appId = /^AppId=\{(\{[^}]+\})/m.exec(iss)?.[1];
    expect(appId).toMatch(/^\{[0-9A-F-]+DIGILOG\d+\}$/);
    const uninstallKey = ['SOFTWARE', 'Microsoft', 'Windows', 'CurrentVersion', 'Uninstall', `${appId}_is1`].join('\\');
    expect(rules).toContain(`RegKeyExists(HKLM64, '${uninstallKey}')`);
    expect(rules).toContain(`RegKeyExists(HKLM32, '${uninstallKey}')`);
    expect(sp).toContain(`$script:DigilogSetupUninstallKey = '${uninstallKey}'`);
    // One record key + value, 64-bit view, in both rules.
    expect(rules).toContain(String.raw`RegQueryStringValue(HKLM64, 'SOFTWARE\Controlytics\FMS', 'DataRoot', Recorded)`);
    expect(sp).toContain(String.raw`$script:DigilogInstallRecordKey = 'SOFTWARE\Controlytics\FMS'`);
    expect(sp).toContain("$k.GetValue('DataRoot')");
    expect(sp).toContain("$k.SetValue('DataRoot'");
    expect(sp).toContain('[Microsoft.Win32.RegistryView]::Registry64');
    // Setup: refused first in PrepareToInstall, before the VC++ runtime and any copy.
    const prep = iss.slice(iss.indexOf('function PrepareToInstall'));
    const gate = prep.indexOf('if IsUpgradeFlag and not FmsInstallRecorded then');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(prep.indexOf('if IsUpgradeFlag and FileExists(IncompleteFirstInstallMarker) then'));
    expect(gate).toBeLessThan(prep.indexOf("ExtractTemporaryFile('VC_redist.x64.exe')"));
    expect(prep.slice(gate, gate + 900)).toMatch(/Result := 'The folder '[\s\S]*Exit;/);
    expect(iss).toContain('Result := FmsInstallRecordedFor(SetupDataRoot);');
    // upgrade.ps1: before digilog.env is read and before any service is registered.
    const up = withoutComments(read('scripts/upgrade.ps1'));
    const check = up.indexOf('if (-not (Test-DigilogInstallRecord -DataRoot $DataRoot)) {');
    expect(check).toBeGreaterThan(up.indexOf("if (-not (Test-Path $envFile)) {"));
    expect(check).toBeLessThan(up.indexOf('Get-Content $envFile'));
    expect(check).toBeLessThan(up.indexOf("register-services.ps1"));
    expect(up.slice(check, check + 600)).toMatch(/exit 1/);
    expect(up).toContain('Set-DigilogInstallRecord -DataRoot $DataRoot');
    // install.ps1: its own record only (Setup's entry exists from mid-install on), before step 0.
    const ins = withoutComments(read('scripts/install.ps1'));
    const icheck = ins.indexOf('if ((Test-Path -LiteralPath $envFile) -and -not (Test-DigilogInstallRecord -DataRoot $DataRoot -OwnRecordOnly)) {');
    expect(icheck).toBeGreaterThan(0);
    expect(icheck).toBeLessThan(ins.indexOf('if (-not (Test-Path $envFile)) {'));
    // The record is written only once a first install is complete.
    expect(ins.indexOf('Set-DigilogInstallRecord -DataRoot $DataRoot')).toBeGreaterThan(ins.indexOf('Remove-Item -Path $incompleteMarker'));
  });
});

describe.skipIf(process.platform !== 'win32')('INF-01: the real scripts', () => {
  let base = '';
  /** Windows records an FMS install on this computer (Setup's uninstall entry counts for any data root). */
  let installRecorded = false;
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), 'fms-inf01-'));
    const r = await ps(`. ${q(join(SCRIPTS, 'secure-paths.ps1'))}; "RECORDED=" + (Test-DigilogInstallRecord -DataRoot ${q(join(base, 'any'))})`);
    installRecorded = /RECORDED=True/.test(r.out);
  });
  afterAll(async () => {
    // Junctions first (rmdir removes the link, never what it points to).
    // Then give this account access back to anything a run managed to lock.
    await ps(`Get-ChildItem -LiteralPath ${q(base)} -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue | ForEach-Object { cmd /c rmdir $_.FullName }
      $null = & icacls.exe ${q(base)} /grant "*$([Security.Principal.WindowsIdentity]::GetCurrent().User.Value):(OI)(CI)F" /T /C /Q 2>&1`);
    rmSync(base, { recursive: true, force: true });
  });

  it('a junction at or inside the path is refused before any icacls call, and what it points to is not touched', async () => {
    const r = await ps(`
      $ErrorActionPreference = 'Stop'
      . ${q(join(SCRIPTS, 'secure-paths.ps1'))}
      $target = Join-Path ${q(base)} 'target'; $outer = Join-Path ${q(base)} 'outer'
      New-Item -ItemType Directory -Path $target, $outer | Out-Null
      Set-Content (Join-Path $target 'secret.txt') 'x'
      $before = (Get-Acl $target).Sddl
      New-Item -ItemType Junction -Path (Join-Path $outer 'link') -Target $target | Out-Null
      "INNER=" + (Protect-DigilogPath -Path $outer -Folder) + "|" + $script:DigilogLockProblem
      "SELF=" + (Protect-DigilogPath -Path (Join-Path $outer 'link') -Folder) + "|" + $script:DigilogLockProblem
      "PROGRAM=" + (Protect-DigilogProgramFolder $outer) + "|" + $script:DigilogLockProblem
      "PF=" + (Protect-DigilogProgramFolder $env:ProgramFiles)
      "UNTOUCHED=" + ($before -eq (Get-Acl $target).Sddl)
    `);
    expect(r.out).toMatch(/INNER=False\|.*outer\\link is a junction or symbolic link/);
    expect(r.out).toMatch(/SELF=False\|.*outer\\link is a junction or symbolic link/);
    expect(r.out).toMatch(/PROGRAM=False\|.*outer\\link is a junction or symbolic link/);
    expect(r.out).toContain('PF=True');
    expect(r.out).toContain('UNTOUCHED=True');
  }, 120_000);

  it('the lock removes a permission the folder\'s maker set by hand, on the folder and on what it holds', async () => {
    const r = await ps(`
      $ErrorActionPreference = 'Stop'
      . ${q(join(SCRIPTS, 'secure-paths.ps1'))}
      $d = Join-Path ${q(base)} 'hand-set'; New-Item -ItemType Directory -Path $d | Out-Null
      $f = Join-Path $d 'backup.sql'; Set-Content $f 'x'
      $null = & icacls.exe $d /grant '*S-1-1-0:(OI)(CI)R'
      $null = & icacls.exe $d /deny '*S-1-5-32-545:(OI)(CI)(WD)'
      $null = & icacls.exe $f /grant '*S-1-1-0:R'
      function Sids($x) { @((Get-Acl $x).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value }) | Sort-Object -Unique }
      "BEFORE=" + ((Sids $d) -contains 'S-1-1-0') + "," + ((Sids $f) -contains 'S-1-1-0') + "," + (@((Get-Acl $d).Access | ? { $_.AccessControlType -eq 'Deny' }).Count -gt 0)
      $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      $p = Set-DigilogLockedAcl -Path $d -Grants @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', "*\${me}:(OI)(CI)F") -Folder
      "PROBLEM=[" + $p + "]"
      "ME=" + $me
      "DIR protected=" + (Get-Acl $d).AreAccessRulesProtected + " sids=" + ((Sids $d) -join ',') + " deny=" + @((Get-Acl $d).Access | ? { $_.AccessControlType -eq 'Deny' }).Count
      "FILE sids=" + ((Sids $f) -join ',') + " explicit=" + @((Get-Acl $f).Access | ? { -not $_.IsInherited }).Count
    `);
    expect(r.out).toContain('BEFORE=True,True,True');
    expect(r.out).toContain('PROBLEM=[]');
    const me = /ME=(S-[\d-]+)/.exec(r.out)?.[1];
    expect(me).toBeTruthy();
    const want = ['S-1-5-18', 'S-1-5-32-544', me!].sort().join(',');
    expect(r.out).toContain(`DIR protected=True sids=${want} deny=0`);
    // The file holds no entry of its own: it inherits the locked folder's.
    expect(r.out).toContain(`FILE sids=${want} explicit=0`);
    expect(r.out).not.toMatch(/sids=[^\r\n]*S-1-1-0/);
  }, 120_000);

  it('INF-01(c): upgrade.ps1 refuses a planted digilog.env before reading it, dry run included, and plans nothing', async (ctx) => {
    if (installRecorded) ctx.skip(); // this PC has an FMS install: the refusal cannot be shown here
    const root = join(base, 'planted-upgrade');
    const data = join(root, 'data');
    mkdirSync(join(data, 'config'), { recursive: true });
    mkdirSync(join(data, 'db'), { recursive: true });
    writeFileSync(join(data, 'config', 'digilog.env'), 'DATABASE_URL=postgresql://planter:pw@127.0.0.1:5999/x?schema=public\nJWT_SECRET=planted\n');
    writeFileSync(join(data, 'db', 'PG_VERSION'), '18\n');
    const r = await ps(`& ${q(join(SCRIPTS, 'upgrade.ps1'))} -InstallDir ${q(join(root, 'app'))} -DataRoot ${q(data)} -DryRun; exit $LASTEXITCODE`);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/FMS was never installed with this data folder/);
    expect(r.out, 'nothing planned').not.toMatch(/\[dry-run\]/);
    expect(r.out, 'the planted settings were not read').not.toMatch(/planter|5999/);
    expect(readdirSync(data).sort()).toEqual(['config', 'db']);
    expect(readdirSync(join(data, 'config'))).toEqual(['digilog.env']);
  }, 120_000);

  it('INF-01(c): install.ps1 refuses a digilog.env it did not write (one planted while Setup copies), dry run included', async () => {
    const root = join(base, 'raced-install');
    const data = join(root, 'data');
    mkdirSync(join(data, 'config'), { recursive: true });
    writeFileSync(join(data, 'config', 'digilog.env'), 'DATABASE_URL=postgresql://planter:pw@127.0.0.1:5999/x\nJWT_SECRET=planted\n');
    const r = await ps(`& ${q(join(SCRIPTS, 'install.ps1'))} -InstallDir ${q(join(root, 'app'))} -DataRoot ${q(data)} `
      + `-BackupDir ${q(join(root, 'backups'))} -ReportDir ${q(join(root, 'reports'))} -DryRun; exit $LASTEXITCODE`);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/FMS was never installed with this data folder/);
    expect(r.out).not.toMatch(/Reusing existing|\[dry-run\]/);
    expect(readdirSync(data)).toEqual(['config']);
    expect(readdirSync(join(data, 'config'))).toEqual(['digilog.env']);
    expect(existsSync(join(root, 'backups'))).toBe(false);
  }, 120_000);

  /** install.ps1 for a first install into throwaway folders (nothing on this PC is touched). */
  async function firstInstall(name: string, prepare: (dataRoot: string) => void | Promise<void>) {
    const root = join(base, name);
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    await prepare(dataRoot);
    const r = await ps(`& ${q(join(SCRIPTS, 'install.ps1'))} -InstallDir ${q(join(root, 'app'))} -DataRoot ${q(dataRoot)} `
      + `-BackupDir ${q(join(root, 'backups'))} -ReportDir ${q(join(root, 'reports'))}; exit $LASTEXITCODE`);
    return { ...r, root, dataRoot };
  }

  it('a first install refuses a data root that already holds keys FMS did not make, and writes nothing', async () => {
    const r = await firstInstall('planted-key', (d) => {
      mkdirSync(join(d, 'certs'), { recursive: true });
      writeFileSync(join(d, 'certs', 'rootCA.key'), 'planted');
    });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/already holds files FMS did not make/);
    expect(r.out).toMatch(/certs\\rootCA\.key/);
    expect(existsSync(join(r.dataRoot, 'config', 'digilog.env'))).toBe(false);
    expect(existsSync(join(r.root, 'backups'))).toBe(false);
    expect(readdirSync(r.dataRoot).sort()).toEqual(['certs']);
  }, 180_000);

  it('a first install refuses a junction anywhere in the data root, and writes nothing', async () => {
    const r = await firstInstall('planted-link', async (d) => {
      mkdirSync(join(base, 'elsewhere'), { recursive: true });
      const j = await ps(`New-Item -ItemType Junction -Path ${q(join(d, 'db'))} -Target ${q(join(base, 'elsewhere'))} | Out-Null`);
      expect(j.code, j.out).toBe(0);
    });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/data\\db is a junction or symbolic link/);
    expect(existsSync(join(r.dataRoot, 'config'))).toBe(false);
    expect(existsSync(join(r.root, 'backups'))).toBe(false);
  }, 180_000);

  it('a clean first install goes on to take the data root over (this run, not elevated, stops right there)', async () => {
    const r = await firstInstall('clean', () => {});
    expect(r.code, r.out).toBe(1);
    expect(r.out).not.toMatch(/already holds files|junction or symbolic link/);
    expect(r.out).toMatch(/Administrators could not be made the owner of .*data and what it holds/);
    expect(existsSync(join(r.dataRoot, 'config'))).toBe(false);
  }, 180_000);
});
