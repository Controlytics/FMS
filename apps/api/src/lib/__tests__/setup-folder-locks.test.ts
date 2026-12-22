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
  const rootFn = helper.slice(helper.indexOf('function Protect-DigilogDataRoot'), helper.indexOf('function Find-DigilogForeignItem'));

  it('the lock looks for links, then changes the owner, then replaces EVERY permission (hand-set ones too)', () => {
    expect(rootFn.length, 'Protect-DigilogDataRoot').toBeGreaterThan(100);
    for (const fn of [lockFn, progFn, rootFn]) {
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
    // WAPT-49: the WHOLE data root is looked at (was config, db, certs, custom-cert), then the
    // data root itself is locked, looked at again, and only then is what it holds taken over.
    expect(block).not.toMatch(/foreach \(\$sub in @\('config'/);
    const look1 = block.indexOf('$found = @(Find-DigilogForeignItem -DataRoot $DataRoot)');
    const lockRoot = block.indexOf('if (-not (Protect-DigilogDataRoot -Path $DataRoot)) {');
    const look2 = block.indexOf('$late += @(Find-DigilogForeignItem -DataRoot $DataRoot)');
    const takeOver = block.indexOf('if (-not (Protect-DigilogDataRoot -Path $DataRoot -Contents)) {');
    expect(look1, 'first look').toBeGreaterThan(block.indexOf('Find-DigilogReparsePoint $DataRoot'));
    expect(lockRoot, 'the data root itself, after the first look').toBeGreaterThan(look1);
    expect(look2, 'looked at again after that lock').toBeGreaterThan(lockRoot);
    expect(block.slice(lockRoot, look2), 'links again too').toContain('Find-DigilogReparsePoint $DataRoot');
    expect(takeOver, 'what it holds only after the second look').toBeGreaterThan(look2);
    for (const at of [look1, look2]) expect(block.slice(at, at + 900), 'refused').toMatch(/exit 1/);
    // Setup's former "service-modify" (every Windows service) and the plain icacls take-over are gone.
    expect(block).not.toContain('S-1-5-6');
    expect(block).not.toContain("'/setowner'");
    expect(read('installer/DigiLog.iss')).toMatch(/^Name: "\{commonappdata\}\\DigiLog"\r?$/m);
    expect(read('installer/DigiLog.iss')).not.toMatch(/^[^;]*service-modify/m);
    // The data root keeps Users "list" (no inheritance, no create), like certs\.
    expect(helper).toContain("$script:DigilogDataRootGrants = @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-32-545:(RX)')");
    expect(rootFn).toMatch(/if \(\$Contents\) \{ \$ownArgs \+= '\/T' \}/);
    expect(rootFn).toContain('Set-DigilogLockedAcl -Path $Path -Grants $script:DigilogDataRootGrants -Folder:$Contents');
    // A folder OUTSIDE the data root that already holds files is kept, and the operator is told.
    expect(install).toMatch(/StartsWith\(\$rootPrefix[\s\S]{0,300}WARN: \$\(\$f\.Path\) \(\$\(\$f\.What\)\) already held \$n file\(s\) before this install/);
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
    // INF-08 / WAPT-49: initdb and pg_ctl drop Administrators from their token, so db\ and logs\
    // (pg_ctl's postgres.log) let THIS account in, by name, from step 1's locks until step 3b.
    const step1 = install.indexOf('foreach ($d in @($logDir, $uploadDir)) {');
    const open = install.indexOf('foreach ($d in @($dbDir, $logDir)) {');
    expect(open, 'opened after step 1 locked logs\\').toBeGreaterThan(step1);
    expect(step1).toBeGreaterThan(0);
    expect(install.slice(open, open + 300)).toMatch(/\$p = Open-DigilogFolderForProvisioning \$d[\s\S]*exit 1/);
    expect(open, 'opened before the database is made').toBeLessThan(provision);
    const relockLogs = install.indexOf('Protect-DigilogPath -Path $logDir -Folder');
    expect(relockLogs, 'logs\\ locked again after it').toBeGreaterThan(provision);
    expect(relockLogs).toBeLessThan(register);
    const fn = helper.slice(helper.indexOf('function Open-DigilogFolderForProvisioning'), helper.indexOf('$script:DigilogInstallRecordKey ='));
    expect(fn).toContain('Find-DigilogReparsePoint $Path');
    expect(fn).toContain(`Set-DigilogLockedAcl -Path $Path -Grants @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', "*\${me}:(OI)(CI)F") -Folder`);
    expect(fn, 'never Users / Everyone / Authenticated Users').not.toMatch(/S-1-5-32-545|S-1-1-0|S-1-5-11/);
    const upgrade = withoutComments(read('scripts/upgrade.ps1'));
    expect(upgrade).toContain('@{ Path = $dbDir; Folder = $true }');
    expect(upgrade).toContain('Protect-DigilogProgramFolder $InstallDir');
    // WAPT-49: every upgrade locks the data root itself, and never resets or takes over what it holds.
    expect(upgrade).toContain('if (-not (Protect-DigilogDataRoot -Path $DataRoot)) { $problems += $script:DigilogLockProblem }');
    expect(upgrade).not.toMatch(/Protect-DigilogDataRoot[^\r\n]*-Contents/);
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
    expect(r.out).toMatch(/FATAL: .*\\data could not be locked: Administrators could not be made the owner of .*\\data \(icacls exit/);
    expect(existsSync(join(r.dataRoot, 'config'))).toBe(false);
  }, 180_000);

  it('WAPT-49: a first install looks at the WHOLE data root: a planted photo, backup or log is refused, Setup\'s own log is not', async () => {
    const own = join('logs', 'install-20261222-101010.log');
    const r = await firstInstall('planted-anywhere', (d) => {
      for (const sub of ['uploads', 'backups', join('logs', 'app')]) mkdirSync(join(d, sub), { recursive: true });
      writeFileSync(join(d, own), 'Setup\'s own log');
      writeFileSync(join(d, 'uploads', 'photo.png'), 'planted');
      writeFileSync(join(d, 'backups', 'nightly-dfms-20261201-013000.sql'), 'planted');
      writeFileSync(join(d, 'logs', 'app', 'x.log'), 'planted');
    });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/already holds files FMS did not make/);
    for (const f of [join('uploads', 'photo.png'), join('backups', 'nightly-dfms-20261201-013000.sql'), join('logs', 'app', 'x.log')]) {
      expect(r.out, f).toContain(f);
    }
    expect(r.out, 'Setup\'s own log is FMS\'s').not.toContain('install-20261222-101010.log');
    expect(existsSync(join(r.dataRoot, 'config'))).toBe(false);
    expect(existsSync(join(r.root, 'reports'))).toBe(false);

    // With only Setup's own log there, it goes on to the data root's lock (not elevated: it stops there).
    const clean = await firstInstall('own-log-only', (d) => {
      mkdirSync(join(d, 'logs'), { recursive: true });
      writeFileSync(join(d, own), 'Setup\'s own log');
    });
    expect(clean.out).not.toMatch(/already holds files/);
    expect(clean.out).toMatch(/could not be locked: Administrators could not be made the owner/);
  }, 360_000);

  it('WAPT-49: Find-DigilogForeignItem names what another Windows account owns, and only Setup\'s own log is allowed', async () => {
    const r = await ps(`
      $ErrorActionPreference = 'Stop'
      . ${q(join(SCRIPTS, 'secure-paths.ps1'))}
      $d = Join-Path ${q(base)} 'foreign'; New-Item -ItemType Directory -Path (Join-Path $d 'logs'), (Join-Path $d 'db') | Out-Null
      Set-Content (Join-Path $d 'logs\\install-20261222-101010.log') 'setup'
      "CLEAN=[" + (@(Find-DigilogForeignItem -DataRoot $d) -join ';') + "]"
      "COUNT0=" + @(Find-DigilogForeignItem -DataRoot (Join-Path $d 'missing')).Count
      Set-Content (Join-Path $d 'logs\\install-2026.log') 'a look-alike name'
      Set-Content (Join-Path $d 'db\\install-20261222-101010.log') 'not in logs'
      "FILES=[" + (@(Find-DigilogForeignItem -DataRoot $d) -join ';') + "]"
      # This run's account owns everything here; told it is not allowed, the data root itself is named.
      "OWNER=[" + (@(Find-DigilogForeignItem -DataRoot $d -AllowedOwners @('S-1-5-18', 'S-1-5-32-544')) -join ';') + "]"
    `);
    expect(r.out).toContain('CLEAN=[]');
    expect(r.out).toContain('COUNT0=0');
    expect(r.out).toMatch(/FILES=\[[^\]]*logs\\install-2026\.log/);
    expect(r.out).toMatch(/FILES=\[[^\]]*db\\install-20261222-101010\.log/);
    expect(r.out).toMatch(/OWNER=\[[^;\]]*\\foreign \(made by another Windows account\)\]/);
  }, 120_000);

  it('WAPT-49: locking the data root itself takes the open "create" away from what inherits, and leaves a locked folder as it is', async () => {
    const r = await ps(`
      $ErrorActionPreference = 'Stop'
      . ${q(join(SCRIPTS, 'secure-paths.ps1'))}
      # A stand-in for C:\\ProgramData: every user may create files and folders in what it holds.
      $pd = Join-Path ${q(base)} 'programdata'; New-Item -ItemType Directory -Path $pd | Out-Null
      $null = & icacls.exe $pd /grant '*S-1-5-32-545:(OI)(CI)(WD,AD)' '*S-1-5-6:(OI)(CI)M'
      $root = Join-Path $pd 'DigiLog'; $open = Join-Path $root 'custom-cert'; $locked = Join-Path $root 'config'
      New-Item -ItemType Directory -Path $open, $locked | Out-Null
      # What Setup's [Dirs] "service-modify" put ON the data root itself until 2026-12-22 (Granules has it).
      $null = & icacls.exe $root /grant '*S-1-5-6:(OI)(CI)M'
      Set-Content (Join-Path $open 'a.pem') 'x'
      $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      $p = Set-DigilogLockedAcl -Path $locked -Grants @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', "*\${me}:(OI)(CI)F") -Folder
      $lockedBefore = (Get-Acl $locked).Sddl
      function Rights($x, $sid) { @((Get-Acl $x).Access | Where-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq $sid } | ForEach-Object { "$($_.FileSystemRights)/$($_.InheritanceFlags)" }) -join '+' }
      "BEFORE users=" + (Rights $open 'S-1-5-32-545') + " service=" + (Rights $open 'S-1-5-6')
      # Protect-DigilogDataRoot without -Contents, as an upgrade does, minus the owner change (not elevated here).
      $p = Set-DigilogLockedAcl -Path $root -Grants ($script:DigilogDataRootGrants + "*\${me}:(OI)(CI)F")
      "PROBLEM=[" + $p + "]"
      "ROOT users=" + (Rights $root 'S-1-5-32-545') + " service=" + (Rights $root 'S-1-5-6') + " protected=" + (Get-Acl $root).AreAccessRulesProtected
      "OPEN users=[" + (Rights $open 'S-1-5-32-545') + "] service=[" + (Rights $open 'S-1-5-6') + "] file=[" + (Rights (Join-Path $open 'a.pem') 'S-1-5-32-545') + "]"
      "LOCKED unchanged=" + ($lockedBefore -eq (Get-Acl $locked).Sddl)
    `);
    expect(r.out, 'the stand-in really was open').toMatch(/BEFORE users=[^\r\n]*CreateFiles[^\r\n]* service=[^\r\n]*Modify/);
    expect(r.out).toContain('PROBLEM=[]');
    // Users may list the data root itself, nothing inherits it; services lose their entry.
    expect(r.out).toMatch(/ROOT users=ReadAndExecute, Synchronize\/None service= protected=True/);
    expect(r.out).toContain('OPEN users=[] service=[] file=[]');
    expect(r.out).toContain('LOCKED unchanged=True');
  }, 120_000);

  it('INF-08 / WAPT-49: the database is made by this account with Administrators switched off: db\\ and logs\\ let it in by name, and nobody else', async (ctx) => {
    const r = await ps(`
      $ErrorActionPreference = 'Continue'
      . ${q(join(SCRIPTS, 'secure-paths.ps1'))}
      $id = [Security.Principal.WindowsIdentity]::GetCurrent(); $me = $id.User.Value
      "ELEVATED=" + ([Security.Principal.WindowsPrincipal]::new($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
      $initdb = @(Get-ChildItem 'C:\\Program Files\\PostgreSQL\\*\\bin\\initdb.exe' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName)
      "INITDB=" + [bool]$initdb
      # db\\ and logs\\ as a first install leaves them before step 3: SYSTEM + Administrators. An elevated
      # Setup still LOOKS inside (Administrators); initdb / pg_ctl, with Administrators switched off, cannot
      # write. This account (not elevated) gets "list" only, to play both parts.
      $root = Join-Path ${q(base)} 'provision'; $db = Join-Path $root 'db'; $logs = Join-Path $root 'logs'
      New-Item -ItemType Directory -Path $db, $logs | Out-Null
      $p = foreach ($d in $db, $logs) { Set-DigilogLockedAcl -Path $d -Grants @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', "*\${me}:(OI)(CI)RX") -Folder }
      "SETUP=[" + ($p -join '') + "]"
      function Try-Write($dir) { try { Set-Content -LiteralPath (Join-Path $dir 'postgres.log') 'x' -ErrorAction Stop; 'ok' } catch { 'denied' } }
      function Try-Initdb($dir) { if (-not $initdb) { return 'none' }; $null = & $initdb[0] -D $dir -U postgres --auth=trust -E UTF8 2>&1; if (Test-Path (Join-Path $dir 'PG_VERSION')) { 'ok' } else { 'failed' } }
      "BEFORE logs=" + (Try-Write $logs) + " initdb=" + (Try-Initdb $db)
      "OPEN=[" + (Open-DigilogFolderForProvisioning $db) + (Open-DigilogFolderForProvisioning $logs) + "]"
      "AFTER logs=" + (Try-Write $logs) + " initdb=" + (Try-Initdb $db)
      $others = foreach ($d in $db, $logs) { (Get-Acl $d).Access | Where-Object { @('S-1-5-32-545', 'S-1-1-0', 'S-1-5-11') -contains $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } }
      "OTHERS=" + @($others).Count
    `);
    if (/ELEVATED=True/.test(r.out)) ctx.skip(); // an elevated run keeps Administrators; the refusal below needs it switched off
    expect(r.out).toContain('SETUP=[]');
    // As locked until now: pg_ctl could not open postgres.log, initdb could not write the cluster.
    expect(r.out).toMatch(/BEFORE logs=denied initdb=(failed|none)/);
    expect(r.out).toContain('OPEN=[]');
    expect(r.out).toMatch(/AFTER logs=ok initdb=(ok|none)/);
    expect(r.out).toContain('OTHERS=0');
    if (/INITDB=True/.test(r.out)) expect(r.out).toMatch(/BEFORE logs=denied initdb=failed[\s\S]*AFTER logs=ok initdb=ok/);
  }, 180_000);
});
