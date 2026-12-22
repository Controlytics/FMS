<#
.SYNOPSIS
  DigiLog post-install orchestrator. Run elevated by the Inno Setup installer
  after files are copied. Generates secrets, writes the runtime env file,
  provisions the bundled Postgres, and registers the Windows services.
  See tasks/EXE-PACKAGING-PLAN.md section 7 (M5).

.DESCRIPTION
  Fresh install path (this script). Upgrade safety is M6 (see -Upgrade stub).
  Idempotent on secrets: an existing config\digilog.env is REUSED, never
  regenerated (regenerating would invalidate sessions + offline-replay grants).

  Layout (parameters default to the standard install):
    InstallDir   C:\Program Files\DigiLog   (program - replaced on upgrade)
    DataRoot     C:\ProgramData\DigiLog     (data - survives upgrade/uninstall)

.PARAMETER AdminPassword  INITIAL_ADMIN_PASSWORD for the seed (required on fresh
                          install). Setup does NOT pass it here: it sets the
                          FMS_SETUP_ADMIN_PASSWORD environment variable instead
                          (installer\run-setup-script.iss), because a command line
                          lands in Setup's log. Use this only when running by hand.
.PARAMETER DbSuperUser    Name of the database administrator (PostgreSQL superuser)
                          of a FRESH install (Setup from 2026-12-04 on, its "Database
                          administrator" page). Not a secret.
                          Its password and the FMS account's ('digilog') come in the
                          FMS_SETUP_DB_SUPER_PASSWORD / FMS_SETUP_DB_APP_PASSWORD
                          environment variables, never as parameters. Missing (a run
                          by hand) = random ones; the administrator password is then
                          known to nobody, as before 2026-12-04.
.PARAMETER ServerNames    Names (or more IPs) people will type to reach this server
                          besides its LAN IP, comma separated, e.g. fms.company.local.
                          Setup's "Server name" field (2026-12-04). Written into
                          digilog-addresses.ini when it is created (fresh install),
                          so the FMS certificate, the allowed origins and a company
                          certificate's name check all cover them.
.PARAMETER CertPfx        Setup's certificate page (2026-12-04): a company certificate
                          to switch to once FMS runs - a .pfx / .p12, OR -CertFile (PEM
                          / DER .cer / .p7b) with -CertKeyFile; -CertChainFile and
                          -CertRootCa when IT sent those separately. Its password comes
                          in FMS_SETUP_CERT_PASSWORD, never as a parameter. A certificate
                          that cannot be used does not fail the install (operator
                          decision 2026-12-04): FMS stays on its own certificate, WARN.
.PARAMETER BackupDir      Where every database backup goes. Empty = <DataRoot>\backups
                          (C:\ProgramData\DigiLog\backups, the approved OQ script TS-01 12.12;
                          operator 2026-12-14, DECISIONS #72; D:\FMS-backups 2026-12-08..14).
                          Written as BACKUP_DIR into digilog.env.
.PARAMETER ReportDir      Where a copy of every downloaded report goes, one folder per
                          report type, kept for ever. Empty = D:\FMS-reports. Written as
                          REPORT_COPY_DIR. Both must be on a LOCAL FIXED disk: a fresh
                          install stops otherwise (data-folders.ps1 says why).
.PARAMETER BackupRetainDays  Nightly backups kept: the newest N days that have one.
.PARAMETER DryRun         Print the plan + commands without executing.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = 'C:\Program Files\DigiLog',
  [string]$DataRoot   = 'C:\ProgramData\DigiLog',
  [int]$ApiPort = 3000,
  [int]$PgPort  = 5433,
  # Application database name for a FRESH install (1.2.1+: dfms; 1.2.0 and older
  # created digilog_db). A kept digilog.env keeps whatever name it already has.
  [string]$AppDb = 'dfms',
  [string]$AdminPassword,
  [string]$DbSuperUser = 'postgres',
  [string]$ServerNames,
  [string]$CertPfx,
  [string]$CertFile,
  [string]$CertKeyFile,
  [string]$CertChainFile,
  [string]$CertRootCa,
  [string]$BackupDir,
  [string]$ReportDir,
  [int]$BackupRetainDays = 14,
  [switch]$Upgrade,
  [switch]$DryRun
)

$pgBin      = Join-Path $InstallDir 'pgsql\bin'
$nodeExe    = Join-Path $InstallDir 'runtime\node.exe'
$appEntry   = Join-Path $InstallDir 'runtime\api\dist\app.js'
$webDist    = Join-Path $InstallDir 'runtime\web\dist'
$apiDir     = Join-Path $InstallDir 'runtime\api'
$winswExe   = Join-Path $InstallDir 'service\WinSW-x64.exe'
$serviceDir = Join-Path $InstallDir 'service'
# Sibling scripts (provision/register) are co-located with this one under
# {app}\scripts; resolve via $PSScriptRoot so the orchestrator is location-robust.
$scriptsDir = $PSScriptRoot

$dbDir     = Join-Path $DataRoot 'db'
$uploadDir = Join-Path $DataRoot 'uploads'
$logDir    = Join-Path $DataRoot 'logs'
$configDir = Join-Path $DataRoot 'config'
$envFile   = Join-Path $configDir 'digilog.env'
# Present from the start of a first install on an EMPTY data root until its
# database is migrated and seeded. Setup refuses to "upgrade" over it
# (installer\DigiLog.iss PrepareToInstall): digilog.env is written before the
# database, so a first install that stopped half-way looks like an install.
$incompleteMarker = Join-Path $configDir 'install-incomplete'

# Setup hands the password over in an environment variable (never a command line).
# Read it, then drop it so no child process (node, pg tools) inherits it.
if (-not $AdminPassword -and $env:FMS_SETUP_ADMIN_PASSWORD) { $AdminPassword = $env:FMS_SETUP_ADMIN_PASSWORD }
Remove-Item Env:FMS_SETUP_ADMIN_PASSWORD -ErrorAction SilentlyContinue
# The two database passwords from Setup's database pages (2026-12-04), same rule.
# Dropped from the environment BEFORE any child process starts (openssl below).
$dbSuperPassword = $env:FMS_SETUP_DB_SUPER_PASSWORD
$dbAppPassword   = $env:FMS_SETUP_DB_APP_PASSWORD
Remove-Item Env:FMS_SETUP_DB_SUPER_PASSWORD, Env:FMS_SETUP_DB_APP_PASSWORD -ErrorAction SilentlyContinue
# The password of the certificate chosen in Setup (.pfx, or a protected key). Kept
# only as a SecureString, the form set-certificate.ps1 takes it in (step 7).
$certPassword = $null
if ($env:FMS_SETUP_CERT_PASSWORD) { $certPassword = ConvertTo-SecureString $env:FMS_SETUP_CERT_PASSWORD -AsPlainText -Force }
Remove-Item Env:FMS_SETUP_CERT_PASSWORD -ErrorAction SilentlyContinue

. (Join-Path $PSScriptRoot 'secure-paths.ps1')
. (Join-Path $PSScriptRoot 'address-config.ps1')
. (Join-Path $PSScriptRoot 'data-folders.ps1')
. (Join-Path $PSScriptRoot 'config-secret-key.ps1')
# Resolved here, not in param(): the defaults live once, in data-folders.ps1.
if (-not $BackupDir) { $BackupDir = Get-DigilogDefaultBackupDir $DataRoot }
if (-not $ReportDir) { $ReportDir = $script:DigilogDefaultReportDir }

# 0a. INF-01(c) (security assessment 2026-12-10): settings this run did not write are
#     never used. Setup runs this script only when the data root held no digilog.env
#     (otherwise it upgrades), so one that is here now appeared while Setup was copying
#     its files - every Windows user may create files in the new config folder until
#     it is locked - or this script was started by hand on a data root FMS never
#     finished installing. It used to be kept as FMS's own: its JWT secret, its
#     database address. A data root FMS installed carries the install record
#     (secure-paths.ps1, Test-DigilogInstallRecord). Checked before anything is
#     written, dry run included.
if ((Test-Path -LiteralPath $envFile) -and -not (Test-DigilogInstallRecord -DataRoot $DataRoot -OwnRecordOnly)) {
  Write-Host "FATAL: $envFile exists, but FMS was never installed with this data folder (Windows has no record of it). FMS does not use settings it did not write. Nothing was changed." -ForegroundColor Red
  Write-Host "       If FMS was never installed on this computer, delete the folder $DataRoot and run Setup again. Otherwise contact Controlytics support." -ForegroundColor Red
  exit 1
}

function NewSecret([int]$bytes) {
  $b = New-Object byte[] $bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  -join ($b | ForEach-Object { $_.ToString('x2') })   # hex, env-safe
}

Write-Host "DigiLog install orchestrator" -ForegroundColor Cyan
Write-Host "  InstallDir : $InstallDir"
Write-Host "  DataRoot   : $DataRoot"
Write-Host "  API :$ApiPort   DB :$PgPort"
if ($DryRun) { Write-Host "  (DRY RUN - no changes)" -ForegroundColor Yellow }
Write-Host ""

if ($Upgrade) {
  Write-Host "==> Upgrade requested; delegating to upgrade.ps1 (backup + migrate deploy + reseed)" -ForegroundColor Cyan
  $upgArgs = @{ InstallDir = $InstallDir; DataRoot = $DataRoot; ApiPort = $ApiPort }
  if ($DryRun) { $upgArgs['DryRun'] = $true }
  & (Join-Path $scriptsDir 'upgrade.ps1') @upgArgs
  exit $LASTEXITCODE
}

# 0. A FRESH install's database administrator name + passwords, checked before
#    anything is written (provision-db.ps1 checks the same again). The rule matches
#    Setup's database pages: a name of lower-case letters, digits and _, not the
#    FMS account 'digilog'; passwords of printable ASCII without spaces (they cross
#    a pwfile, psql's stdin and a URL). A kept digilog.env ignores all of this.
if (-not (Test-Path $envFile)) {
  if ($DbSuperUser -cnotmatch '^[a-z_][a-z0-9_]{0,62}$' -or $DbSuperUser -like 'pg_*' -or $DbSuperUser -eq 'public' -or $DbSuperUser -eq 'digilog') {
    Write-Host "FATAL: the database administrator name '$DbSuperUser' is not allowed (lower-case letters, digits and _, starting with a letter or _; not digilog, public or pg_...)." -ForegroundColor Red; exit 1
  }
  foreach ($p in @(@{ Value = $dbSuperPassword; What = 'database administrator password' }, @{ Value = $dbAppPassword; What = 'FMS database account password' })) {
    if ($p.Value -and $p.Value -cnotmatch '^[\x21-\x7E]{8,100}$') {
      Write-Host "FATAL: the $($p.What) must be 8 to 100 letters, digits and keyboard symbols (no spaces, no accented letters)." -ForegroundColor Red; exit 1
    }
  }
  if ($dbSuperPassword -and $dbAppPassword -and $dbSuperPassword -ceq $dbAppPassword) {
    Write-Host "FATAL: the FMS database account password must differ from the database administrator password (it is stored in digilog.env)." -ForegroundColor Red; exit 1
  }
  $who = if ($dbSuperPassword) { 'password chosen in Setup' } else { 'random password, not kept' }
  Write-Host "==> Database administrator: $DbSuperUser ($who); FMS account: digilog ($(if ($dbAppPassword) { 'password chosen in Setup' } else { 'random password' }))" -ForegroundColor Cyan
}

# 0b. Setup's "Server name" field (2026-12-04): the same rule as the address file
#     (address-config.ps1) and as Setup's page. No wildcard (a name people TYPE) and
#     no loopback (the certificate always covers it).
$extraNames = @()
foreach ($raw in @("$ServerNames" -split '[,;\s]+' | Where-Object { $_ })) {
  $problem = Get-DigilogServerNameProblem $raw
  if ($problem) { Write-Host "FATAL: server name: $problem (e.g. fms.company.local or 192.168.1.20)." -ForegroundColor Red; exit 1 }
  $h = ConvertTo-DigilogHost $raw
  if ($extraNames -notcontains $h) { $extraNames += $h }
}
if ($extraNames.Count) { Write-Host "==> Server names besides this PC's IP: $($extraNames -join ', ')" -ForegroundColor Cyan }

# 0c. Setup's certificate page (2026-12-04): applied in step 7, once FMS runs. A
#     certificate that cannot be used never stops the install (operator decision):
#     here a missing file only drops the switch, with a WARN.
$certChoice = $null
if ($CertPfx -or $CertFile) {
  $files = @($CertPfx, $CertFile, $CertKeyFile, $CertChainFile, $CertRootCa) | Where-Object { $_ }
  $missing = @($files | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) })
  $refusal = if ($CertPfx -and $CertFile) { 'Setup gave both a .pfx and a certificate file; neither is used.' }
             elseif ($missing.Count) { "certificate file(s) not found: $($missing -join ', ')." }
  if ($refusal) {
    Write-Host "WARN: $refusal" -ForegroundColor Yellow
    Write-Host "WARN: FMS uses its own certificate. Change it later from Start menu: FMS > Change SSL certificate." -ForegroundColor Yellow
  } else {
    $certChoice = @{}
    if ($CertPfx) { $certChoice.Pfx = $CertPfx } else { $certChoice.CertFile = $CertFile; if ($CertKeyFile) { $certChoice.KeyFile = $CertKeyFile } }
    if ($CertChainFile) { $certChoice.ChainFile = $CertChainFile }
    if ($CertRootCa) { $certChoice.RootCa = $CertRootCa }
    Write-Host "==> Certificate chosen in Setup: $($files -join ', ') (switched to once FMS runs)" -ForegroundColor Cyan
  }
}

# 0d. The backups and report-copy folders of a FRESH install (<DataRoot>\backups,
#     DECISIONS #72; D:\FMS-reports, operator 2026-12-08). Both must be on a local fixed disk, checked
#     before anything is written: the backup task and FMS run as SYSTEM, which
#     cannot see a mapped drive, so every backup would fail from the first night.
#     Setup checks the same before it copies a file (DigiLog.iss InitializeSetup).
#     A kept digilog.env keeps its own folders (step 2, Set-DigilogDataFolders).
if (-not (Test-Path $envFile)) {
  foreach ($f in @(@{ Path = $BackupDir; What = 'database backups' }, @{ Path = $ReportDir; What = 'report copies' })) {
    $problem = Get-DigilogDriveProblem $f.Path
    if ($problem) { Write-Host "FATAL: the folder for $($f.What) ($($f.Path)) cannot be used: $problem" -ForegroundColor Red; exit 1 }
  }
  Write-Host "==> Database backups: $BackupDir; report copies: $ReportDir" -ForegroundColor Cyan
}

# 0e. INF-01 / INF-02 (security assessment 2026-12-10): a FIRST install trusts no
#     folder it did not make. Every Windows user may create folders under
#     C:\ProgramData (and at the root of D:\) before Setup runs, and stays the owner
#     of what they made: an owner can always give itself access again, to the
#     digilog.env secrets, the database files and the certificate keys. And keys or
#     settings planted there would be used as FMS's own. So, before anything is
#     written:
#       - no junction / symbolic link anywhere in the data root;
#       - nothing in it that Setup did not make (WAPT-49, DECISIONS #110,
#         Find-DigilogForeignItem in secure-paths.ps1): no file but Setup's own log, and
#         nothing owned by another Windows account (until 2026-12-22: no file in config\,
#         db\, certs\ or custom-cert\ only, looked for once, before any lock);
#       - the data root ITSELF is locked (SYSTEM + Administrators; Users may list it), so
#         from then on no other Windows user can add anything to it or to a folder that
#         inherits from it; then it is looked at again, for what appeared between the
#         first look and the lock (until 2026-12-22 it was set back to C:\ProgramData's
#         own entries, where every user may create, plus Setup's service-modify);
#       - Administrators become the owner of everything in it, and the permissions set
#         by hand inside it are removed (it all inherits the locked data root's);
#       - a program folder outside Program Files is locked (INF-02).
#     A kept digilog.env (Setup run again over a kept data root) skips this: that
#     data root is FMS's own, and upgrade.ps1 locks what it holds.
if (-not (Test-Path $envFile) -and -not $DryRun) {
  $planted = $null
  try { $planted = Find-DigilogReparsePoint $DataRoot }
  catch { Write-Host "FATAL: $DataRoot could not be checked ($($_.Exception.Message)). Nothing was changed." -ForegroundColor Red; exit 1 }
  if ($planted) {
    Write-Host "FATAL: $planted is a junction or symbolic link. A first FMS install does not use a data folder that points somewhere else. Nothing was changed." -ForegroundColor Red
    exit 1
  }
  try { $found = @(Find-DigilogForeignItem -DataRoot $DataRoot) }
  catch { Write-Host "FATAL: $DataRoot could not be read ($($_.Exception.Message)). Nothing was changed." -ForegroundColor Red; exit 1 }
  if ($found.Count -gt 0) {
    Write-Host "FATAL: this is a first FMS install, but $DataRoot already holds files FMS did not make:" -ForegroundColor Red
    foreach ($f in $found) { Write-Host "         $f" -ForegroundColor Red }
    Write-Host "       FMS never uses keys, settings or a database it did not create. If FMS was installed on this computer before and its records matter, delete nothing and contact Controlytics support. Otherwise delete the folder $DataRoot and run Setup again. Nothing was changed." -ForegroundColor Red
    exit 1
  }
  if (Test-Path -LiteralPath $DataRoot) {
    # The data root itself first, alone: from here no other Windows user can add anything to it.
    if (-not (Protect-DigilogDataRoot -Path $DataRoot)) {
      Write-Host "FATAL: $DataRoot could not be locked: $script:DigilogLockProblem Nothing was installed." -ForegroundColor Red
      exit 1
    }
    # Looked at again: what appeared between the first look and the lock (nothing can appear after it).
    $late = @()
    try {
      $link = Find-DigilogReparsePoint $DataRoot
      if ($link) { $late += "$link (a junction or symbolic link)" }
      $late += @(Find-DigilogForeignItem -DataRoot $DataRoot)
    } catch { Write-Host "FATAL: $DataRoot could not be read ($($_.Exception.Message)). Nothing was installed." -ForegroundColor Red; exit 1 }
    if ($late.Count -gt 0) {
      Write-Host "FATAL: something was put into $DataRoot while Setup was running:" -ForegroundColor Red
      foreach ($f in $late) { Write-Host "         $f" -ForegroundColor Red }
      Write-Host "       Another Windows user may be signed in to this server. FMS never uses keys, settings or a database it did not create. Make sure no one else is signed in, delete the folder $DataRoot and run Setup again. Nothing was installed." -ForegroundColor Red
      exit 1
    }
    if (-not (Protect-DigilogDataRoot -Path $DataRoot -Contents)) {
      Write-Host "FATAL: Administrators could not be made the owner of what $DataRoot holds, or it could not be locked: $script:DigilogLockProblem Nothing was installed." -ForegroundColor Red
      exit 1
    }
    Write-Host "==> $DataRoot locked: only SYSTEM and Administrators can change it (other users may list it); Administrators own all it holds" -ForegroundColor Cyan
  }
  if (-not (Protect-DigilogProgramFolder $InstallDir)) {
    Write-Host "FATAL: the program folder $InstallDir is outside Program Files and could not be locked: $script:DigilogLockProblem Every Windows user could change the programs FMS runs as SYSTEM. Choose a folder under Program Files, or fix the cause, and run Setup again." -ForegroundColor Red
    exit 1
  }
}

# 1. Data directories (survive program upgrades)
if ($DryRun) { Write-Host "[dry-run] create $dbDir, $uploadDir, $logDir, $configDir; lock $configDir, $logDir, $uploadDir to SYSTEM + Administrators" -ForegroundColor Yellow }
else {
  New-Item -ItemType Directory -Force -Path $dbDir, $uploadDir, $logDir, $configDir | Out-Null
  # 2026-12-04: the config folder (digilog.env = JWT secret, audit-chain key,
  # database password) is SYSTEM + Administrators only, BEFORE the env file is
  # written into it. secure-paths.ps1 says why; upgrade.ps1 does the same for an
  # existing install.
  if (Protect-DigilogPath -Path $configDir -Folder) { Write-Host "==> $configDir locked to SYSTEM + Administrators" -ForegroundColor Cyan }
  elseif (-not (Test-Path $envFile)) {
    # A first install never writes its secrets into a folder it could not lock (INF-01).
    Write-Host "FATAL: $configDir could not be locked to SYSTEM + Administrators: $script:DigilogLockProblem Nothing was installed." -ForegroundColor Red
    exit 1
  }
  else { Write-Host "WARN: could not restrict access to $configDir ($script:DigilogLockProblem). Every local user may read digilog.env; restrict the folder to SYSTEM + Administrators by hand." -ForegroundColor Yellow }
  # INF-08 (security audit 2026-12-10): the logs (user names, addresses, refusal reasons, security events) and the
  # uploaded photos are SYSTEM + Administrators only too. Under C:\ProgramData every local user could read the logs
  # and drop a file into uploads\, which the server then served on the FMS address. The API service and the
  # scheduled tasks run as SYSTEM and keep full access. A warning, never a stop; upgrade.ps1 tries again.
  foreach ($d in @($logDir, $uploadDir)) {
    if (Protect-DigilogPath -Path $d -Folder) { Write-Host "==> $d locked to SYSTEM + Administrators" -ForegroundColor Cyan }
    else { Write-Host "WARN: could not restrict access to $d ($script:DigilogLockProblem). Every local user may read or add files there; run Setup again, or restrict the folder to SYSTEM + Administrators by hand." -ForegroundColor Yellow }
  }
}
# The backups and report-copy folders of a fresh install: created and locked before anything can
# write into them (data-folders.ps1 says why they are locked).
if (-not (Test-Path $envFile)) {
  $null = Initialize-DigilogDataFolder -Path $BackupDir -What 'Database backups' -DryRun:$DryRun -Required
  $null = Initialize-DigilogDataFolder -Path $ReportDir -What 'Report copies' -DryRun:$DryRun -Required
  # WAPT-49 (DECISIONS #110): a folder OUTSIDE the data root may already hold files from before this
  # install (D:\FMS-reports keeps the report copies of an earlier FMS install, which are never deleted).
  # They are kept, owned by Administrators and locked now; the operator is told how many. Inside the
  # data root, step 0e refused any file Setup did not make.
  if (-not $DryRun) {
    $rootPrefix = [IO.Path]::GetFullPath($DataRoot).TrimEnd('\') + '\'
    foreach ($f in @(@{ Path = $BackupDir; What = 'database backups' }, @{ Path = $ReportDir; What = 'report copies' })) {
      if (([IO.Path]::GetFullPath($f.Path).TrimEnd('\') + '\').StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)) { continue }
      $n = @(Get-ChildItem -LiteralPath $f.Path -Recurse -Force -File -ErrorAction SilentlyContinue).Count
      if ($n -gt 0) { Write-Host "WARN: $($f.Path) ($($f.What)) already held $n file(s) before this install; FMS did not make them. They are kept (copies from an earlier FMS install are never deleted), and only Administrators can change them now. Check what they are." -ForegroundColor Yellow }
    }
  }
}

# 1a. First install on an empty data root: mark it unfinished until the database
#     is complete (removed after step 3). Never on a data root that already has an
#     env file or a database - deleting such a folder could destroy records.
if (-not $DryRun -and -not (Test-Path $envFile) -and -not (Test-Path (Join-Path $dbDir 'PG_VERSION'))) {
  Set-Content -Path $incompleteMarker -Encoding ascii -Value @(
    "First FMS install started $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss'). This file is deleted when the database is set up.",
    'While it is here, Setup will not run over this folder (an unfinished first install holds no records).')
}

# 1b. M8: HTTPS-on-LAN certs (so the Android tablet can connect over HTTPS)
$certDir = Join-Path $DataRoot 'certs'
# OpenSSL CLI ships in its OWN {app}\openssl directory, NOT in pgsql\bin: the
# PostgreSQL "binaries" distribution contains libcrypto/libssl but no openssl.exe,
# and the CLI build carries those DLLs under identical filenames at a different
# patch level - so it must not be unpacked over PostgreSQL's copies.
$openssl = Join-Path $InstallDir 'openssl\openssl.exe'
# OpenSSL 3.x reads its config from a compiled-in OPENSSLDIR that does not exist here.
# Without it `req`/`x509` fail ("No store loader found ... default or base providers")
# while `genrsa` still succeeds - i.e. it half-works and looks like a cert bug.
$env:OPENSSL_CONF = Join-Path $InstallDir 'openssl\openssl.cnf'
# 2026-10-10: the certificate covers the LAN's whole /24 so a DHCP address change
# never breaks the tablet (tasks/AUTO-IP-RECOVERY-PLAN.md). Shared with upgrade.ps1.
$lanIp = (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } |
          Select-Object -First 1).IPv4Address.IPAddress
if (-not $lanIp) { $lanIp = '127.0.0.1' }
$srvKey = Join-Path $certDir 'server.key'
$srvCrt = Join-Path $certDir 'server.crt'

# 1c. digilog-addresses.ini - the ONE place for this server's names / IPs / port
#     (tasks/AUTO-IP-RECOVERY-PLAN.md, Part 3). Created here on a fresh install;
#     a file left by an earlier install is kept and wins over -ApiPort, so the
#     port, certificate, origins and firewall all agree with it. Setup's server
#     names (step 0b) go in with the LAN IP (2026-12-04).
$addrFile = Join-Path $configDir 'digilog-addresses.ini'
$firstAddresses = @(@($lanIp | Where-Object { $_ -ne '127.0.0.1' }) + $extraNames | Select-Object -Unique)
if (-not (Test-Path $addrFile)) {
  if ($DryRun) { Write-Host "[dry-run] create $addrFile (addresses $($firstAddresses -join ', '), api $ApiPort)" -ForegroundColor Yellow }
  else {
    New-DigilogAddressFile -Path $addrFile -Addresses $firstAddresses -ApiPort $ApiPort -Apply 'Start menu: FMS > Apply server addresses'
    Write-Host "==> Created $addrFile" -ForegroundColor Cyan
  }
} elseif ($extraNames.Count) {
  Write-Host "WARN: $addrFile already exists and is kept, so the server names from Setup ($($extraNames -join ', ')) were not added. Add them under [server] and run Start menu: FMS > Apply server addresses." -ForegroundColor Yellow
}
try {
  $addrCfg = if (Test-Path $addrFile) { Read-DigilogAddresses -Path $addrFile -DefaultApiPort $ApiPort }
             else { @{ Addresses = $firstAddresses; Ips = @(); Names = @(); ApiPort = $ApiPort; WebPort = 0 } }
} catch { Write-Host "FATAL: $($_.Exception.Message)" -ForegroundColor Red; exit 1 }
$addrCfg.WebPort = 0
if ($addrCfg.ApiPort -ne $ApiPort) {
  Write-Host "==> Using port $($addrCfg.ApiPort) from $addrFile (not $ApiPort)" -ForegroundColor Cyan
  $ApiPort = $addrCfg.ApiPort
}

$certArgs = @{ CertDir = $certDir; OpenSsl = $openssl; OpenSslConf = $env:OPENSSL_CONF; ExtraNames = $addrCfg.Addresses }
if ($DryRun) { $certArgs['DryRun'] = $true }
& (Join-Path $scriptsDir 'issue-lan-cert.ps1') @certArgs
if ($LASTEXITCODE -ne 0) { exit 1 }

# 2. Secrets + env file. Reuse if present (idempotent); never regenerate.
$appDbPassword = $null
$allowedOrigins = Get-DigilogAllowedOrigins $addrCfg
# Prisma connection pool, pinned in DATABASE_URL (F-03, 2026-12-02; condition 3 of
# the 10-17 readiness report). Unpinned, Prisma sizes the pool from the CPU
# (2 x physical cores + 1: 9 on the 4-core test PC, 25 on a 12-core server) and
# waits 10 s for a free connection.
#   connection_limit=10 - PROVISIONAL, near the 9 the 100-user runs passed with; a
#     20-connection pool took the API process to 5 GB on one year of data. Measure
#     on the client's server and tune it here (digilog.env), never in code.
#   pool_timeout=5 (s) - how long a request waits for a connection. It is also how
#     long requests take to fail when the database is DOWN (measured 2026-12-02:
#     a warm pool's waiting requests fail only at pool_timeout). Lower = faster
#     503s in an outage but more 503s under a burst; 5 s matches the tablet's
#     5 s health probe and Prisma's 5 s transaction limit.
# The statement / lock / idle-in-transaction limits are NOT here: they are set by
# the API in code (apps/api/src/lib/database-url.ts), because pg_dump, pg_restore
# and the migrations read this same URL and must run unbounded.
# upgrade.ps1 adds the same two parameters to an existing install.
$poolParams = [ordered]@{ connection_limit = '10'; pool_timeout = '5' }
$poolQuery = ($poolParams.Keys | ForEach-Object { "$_=$($poolParams[$_])" }) -join '&'
if (Test-Path $envFile) {
  Write-Host "==> Reusing existing $envFile (secrets preserved)" -ForegroundColor Cyan
  # An UPGRADE reuses the existing env file, so a key added in a later release is
  # never present on an upgraded box unless it is appended here. Without this,
  # an upgraded install would fall back to the compiled-in default and write its
  # logs INSIDE the program dir - which the next upgrade deletes.
  # Append-only and idempotent: never rewrite a key the operator may have tuned.
  $existing = Get-Content -Path $envFile -Raw
  if ($existing -notmatch '(?m)^\s*LOG_DIR\s*=') {
    if ($DryRun) {
      Write-Host "[dry-run] append LOG_DIR=$logDir to $envFile" -ForegroundColor Yellow
    } else {
      Add-Content -Path $envFile -Encoding ascii -Value "`r`n# Added on upgrade: operational log directory (7-day rolling, per channel).`r`nLOG_DIR=$logDir"
      Write-Host "==> Added LOG_DIR to $envFile" -ForegroundColor Cyan
    }
  }
  # PORT + ALLOWED_ORIGINS belong to digilog-addresses.ini now, so a reinstall
  # over a kept env file must follow it (everything else stays untouched).
  if ($DryRun) { Write-Host "[dry-run] set PORT=$ApiPort + ALLOWED_ORIGINS in $envFile" -ForegroundColor Yellow }
  else {
    Set-DigilogEnvKey $envFile 'PORT' $ApiPort
    Set-DigilogEnvKey $envFile 'ALLOWED_ORIGINS' $allowedOrigins
  }
  # BACKUP_DIR / REPORT_COPY_DIR a kept env file lacks (2026-12-08): added when
  # missing, never changed (but a BACKUP_DIR still on the former D:\FMS-backups moves to the
  # data root, DECISIONS #72); both folders created and locked (data-folders.ps1).
  $folders = Set-DigilogDataFolders -EnvFile $envFile -DataRoot $DataRoot -DryRun:$DryRun
  $BackupDir = $folders['BACKUP_DIR']; $ReportDir = $folders['REPORT_COPY_DIR']
  # DB-10 (2026-12-12): the key the e-mail / SMS / directory passwords are stored scrambled with. Added when
  # missing, never changed (config-secret-key.ps1): the passwords stored with it open only with it.
  if (Get-DigilogConfigSecretKeyProblem -EnvFile $envFile) {
    Write-Host "FATAL: $(Get-DigilogConfigSecretKeyProblem -EnvFile $envFile). FMS would refuse to start with it, and it cannot be replaced without losing the passwords stored with it. Contact Controlytics support." -ForegroundColor Red
    exit 1
  }
  if ((Set-DigilogConfigSecretKey -EnvFile $envFile -DryRun:$DryRun) -eq 'added') {
    Write-Host "$(if ($DryRun) { '[dry-run] add' } else { '==> Added' }) CONFIG_SECRET_KEY to $envFile (the e-mail, SMS and directory passwords are stored scrambled with it). Back up digilog.env." -ForegroundColor Cyan
  }
  # Pool parameters a kept env file lacks (2026-12-02). Added only when missing:
  # a value the operator tuned is never changed, and nothing is added twice.
  $keptUrl = Get-DigilogEnvKey $envFile 'DATABASE_URL'
  if ($keptUrl) {
    $pinnedUrl = $keptUrl
    foreach ($k in $poolParams.Keys) {
      if ($pinnedUrl -notmatch "[?&]$k=") { $pinnedUrl += $(if ($pinnedUrl.Contains('?')) { '&' } else { '?' }) + "$k=$($poolParams[$k])" }
    }
    if ($pinnedUrl -ne $keptUrl) {
      if ($DryRun) { Write-Host "[dry-run] add the pool parameters ($poolQuery, where missing) to DATABASE_URL in $envFile" -ForegroundColor Yellow }
      else { Set-DigilogEnvKey $envFile 'DATABASE_URL' $pinnedUrl; Write-Host "==> Pinned the database pool in DATABASE_URL ($poolQuery, where missing)" -ForegroundColor Cyan }
    }
  }
} else {
  if (-not $AdminPassword) { Write-Host "FATAL: no superadmin password (FMS_SETUP_ADMIN_PASSWORD or -AdminPassword) on a fresh install." -ForegroundColor Red; exit 1 }
  $appDbPassword = if ($dbAppPassword) { $dbAppPassword } else { NewSecret 18 }
  $jwt           = NewSecret 48
  $verify        = NewSecret 48
  $offline       = NewSecret 48
  $auditKey      = NewSecret 48
  $configKey     = NewSecret 48
  # URL-encoded: a typed password may hold @ : / # % ? (every reader decodes it).
  $dbUrl = "postgresql://digilog:$([uri]::EscapeDataString($appDbPassword))@localhost:${PgPort}/${AppDb}?schema=public&$poolQuery"
  $envBody = @"
DATABASE_URL=$dbUrl
JWT_SECRET=$jwt
VERIFICATION_TOKEN_SECRET=$verify
OFFLINE_REPLAY_SECRET=$offline
# 21 CFR Part 11 tamper-evidence: keyed HMAC-SHA256 audit chain (checksum_version=3).
# Generated per-install and MUST be backed up OUTSIDE the database. If lost/changed,
# all v3 audit rows become permanently unverifiable. Do NOT remove to "fix" a verify
# error - losing this key is itself the compliance failure. See lib/hash-chain.ts.
AUDIT_CHAIN_KEY=$auditKey
# Cutover anchor for the keyed HMAC chain. A fresh install starts with an
# empty audit_trail, so the very first audited row (chain_position 1) is
# already keyed - every row must be v3 from the start. Do NOT change.
AUDIT_CHAIN_KEYED_FROM=1
# DB-10: the e-mail, SMS and directory (LDAP) passwords are stored scrambled with this key (AES-256-GCM).
# Generated per-install, never in the database. Back it up with the backups: without it those passwords
# must be typed again. Do NOT change it. See apps/api/src/lib/config-secrets.ts.
CONFIG_SECRET_KEY=$configKey
# JWT lifetime ceiling in hours (integer). The Session Settings page can offer
# a longer 'Session Duration', but signToken clamps every token to this value.
# Unset = 1 hour. The old JWT_EXPIRES_IN key was read by nothing and was
# removed 2026-08-18 (security assessment API-15).
JWT_EXPIRY_HOURS=1
NODE_ENV=production
# API_DOCS is deliberately NOT set: Swagger UI at /docs is opt-in and fail-closed.
# Adding it here would publish the full API map on the customer machine.
# Security assessment 2026-08-17, finding F-01 / API-07. See lib/swagger.ts.
PORT=$ApiPort
API_HTTPS=true
TLS_KEY_PATH=$srvKey
TLS_CERT_PATH=$srvCrt
SERVE_WEB=true
WEB_DIST_DIR=$webDist
UPLOAD_DIR=$uploadDir
# Operational logs (error / application / http / database / services / security
# and per-module files) land in <LOG_DIR>\app\, alongside WinSW's own service
# logs in <LOG_DIR>\. MUST point at the data root: the program dir is read-only
# and replaced wholesale on upgrade, so logs written there would be destroyed by
# the next upgrade - and lost exactly when someone needs them to explain it.
# Retention is 7 days per channel; override with LOG_RETENTION_DAYS.
# These are NOT the 21 CFR Part 11 audit trail (that lives in the database,
# hash-chained and retained permanently) - they are rotated and deleted.
LOG_DIR=$logDir
# Every database backup: the nightly task, the one taken before an upgrade and the
# one taken before a restore (backup-db.ps1, upgrade.ps1, restore-database.ps1).
# The nightly task keeps the backups of the newest 14 days. Local disk only;
# SYSTEM + Administrators only (scripts\data-folders.ps1).
BACKUP_DIR=$BackupDir
# A copy of every report a user downloads (PDF / Excel), in one folder per report
# type, never deleted by FMS. Same rules as BACKUP_DIR.
REPORT_COPY_DIR=$ReportDir
# Browser origins allowed to call the API - generated from digilog-addresses.ini.
# Change the addresses there and use Start menu > FMS > Apply server addresses.
ALLOWED_ORIGINS=$allowedOrigins
"@
  if ($DryRun) { Write-Host "[dry-run] write $envFile (secrets generated, app-db password random)" -ForegroundColor Yellow }
  else { Set-Content -Path $envFile -Value $envBody -Encoding ascii; Write-Host "==> Wrote $envFile (secrets generated)" -ForegroundColor Cyan }
}

# 3. Provision the bundled Postgres (fresh cluster + schema + seed).
#    On reuse we already have a populated cluster; skip if the data dir exists.
$dbAlreadyInit = Test-Path (Join-Path $dbDir 'PG_VERSION')
if ($dbAlreadyInit) {
  Write-Host "==> DB cluster already initialized at $dbDir - skipping provision (fresh install only)" -ForegroundColor Cyan
} else {
  if (-not $appDbPassword) { Write-Host "FATAL: env file exists but DB not initialized - inconsistent state. Manual review needed." -ForegroundColor Red; exit 1 }
  # Hashtable splatting (binds by NAME). Array splatting would bind positionally.
  $provArgs = @{
    PgBin = $pgBin; DataDir = $dbDir; Port = $PgPort; AppDb = $AppDb;
    AppPassword = $appDbPassword; SuperUser = $DbSuperUser;
    SuperPassword = $(if ($dbSuperPassword) { $dbSuperPassword } else { NewSecret 18 });
    AdminPassword = $AdminPassword; ApiDir = $apiDir; LogDir = $logDir;
    NodeExe = $nodeExe
    # Fresh install: seed the approved roles / re-auth / tablet access / settings
    # (prisma install-baseline.json), not the code defaults.
    UseInstallBaseline = $true
    # MUST be $true. provision-db starts the cluster directly (pg_ctl start) to run
    # migrate+seed. If it is left running it keeps the data dir, port and
    # postmaster.pid, so `sc start DigiLogDB` launches a SECOND postmaster which
    # immediately dies on the lock; DigiLogAPI then fails 1068 (dependency not
    # running) and this script exits before the firewall rule and backup task are
    # created. A running cluster CANNOT be adopted by the Windows service - the
    # service must start its own. (Fixed 2026-08-19; the old default left it up.)
    StopWhenDone = $true
  }
  if ($DryRun) { Write-Host "[dry-run] open $dbDir and $logDir to this account while the database is made; provision-db.ps1 (DataDir=$dbDir Port=$PgPort ApiDir=$apiDir)" -ForegroundColor Yellow }
  else {
    # initdb and pg_ctl drop Administrators from their own token: db\ (the cluster) and
    # logs\ (pg_ctl's postgres.log) let THIS account in, by name, until step 3b locks
    # them again (secure-paths.ps1 Open-DigilogFolderForProvisioning says why; the data
    # root itself is locked, so no one else gets in meanwhile).
    foreach ($d in @($dbDir, $logDir)) {
      $p = Open-DigilogFolderForProvisioning $d
      if ($p) { Write-Host "FATAL: the database cannot be created in $d`: $p Nothing was installed." -ForegroundColor Red; exit 1 }
    }
    & (Join-Path $scriptsDir 'provision-db.ps1') @provArgs
    if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: provisioning" -ForegroundColor Red; exit 1 }
    # Prove the cluster really stopped before we register the service over the same
    # data dir. pg_isready succeeding here means a postmaster is still holding the
    # port, and registration would produce the 1068 cascade described above.
    $pgReadyExe = Join-Path $pgBin 'pg_isready.exe'
    & $pgReadyExe -h localhost -p $PgPort 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) {
      Write-Host "==> cluster still accepting connections after provisioning; stopping it" -ForegroundColor Yellow
      & (Join-Path $pgBin 'pg_ctl.exe') -D $dbDir -m fast -w stop 2>&1 | Out-Null
      Start-Sleep -Seconds 2
      & $pgReadyExe -h localhost -p $PgPort 2>&1 | Out-Null
      if ($LASTEXITCODE -eq 0) {
        Write-Host "FATAL: a PostgreSQL process is still holding port $PgPort / $dbDir." -ForegroundColor Red
        Write-Host "       The DigiLogDB service cannot start while it runs. Stop it and re-run Setup." -ForegroundColor Red
        exit 1
      }
    }
    # The database is migrated and seeded: from here on, running Setup again is a
    # safe repair (the upgrade path re-registers services and keeps the data).
    if (Test-Path $incompleteMarker) {
      Remove-Item -Path $incompleteMarker -Force -ErrorAction SilentlyContinue
      if (Test-Path $incompleteMarker) { Write-Host "WARN: could not delete $incompleteMarker - delete it by hand, or the next Setup run will refuse to start." -ForegroundColor Yellow }
    }
    # INF-01(c): Windows' record that FMS is installed with this data root
    # (secure-paths.ps1). Only now, with the install complete: a first install that
    # stopped half-way leaves no record, so its leftovers never pass for an install.
    if (Set-DigilogInstallRecord -DataRoot $DataRoot) { Write-Host "==> Install record written (HKLM\$($script:DigilogInstallRecordKey))" -ForegroundColor Cyan }
    else { Write-Host "WARN: $($script:DigilogRecordProblem) The next upgrade still finds this install through Setup's own uninstall entry." -ForegroundColor Yellow }
  }
}

# 3b. INF-03 (security assessment 2026-12-10): the database files and the PostgreSQL
#     server log are SYSTEM + Administrators only. Under C:\ProgramData every local
#     user could read them: the password hashes, the whole audit trail, every record.
#     After provisioning, which runs the cluster as this (restricted) account, and
#     before the service, which runs it as SYSTEM. A warning, never a stop: the
#     database is complete by now, and upgrade.ps1 tries again. logs\ too: the entry
#     step 3 gave this account for pg_ctl's postgres.log goes (INF-08).
if (-not $DryRun -and (Test-Path (Join-Path $dbDir 'PG_VERSION'))) {
  if (Protect-DigilogPath -Path $dbDir -Folder) { Write-Host "==> $dbDir (database files + server log) locked to SYSTEM + Administrators" -ForegroundColor Cyan }
  else { Write-Host "WARN: could not restrict access to $dbDir ($script:DigilogLockProblem). Every local user may read the database files; run Setup again, or restrict the folder to SYSTEM + Administrators by hand." -ForegroundColor Yellow }
}
if (-not $DryRun) {
  if (Protect-DigilogPath -Path $logDir -Folder) { Write-Host "==> $logDir locked to SYSTEM + Administrators" -ForegroundColor Cyan }
  else { Write-Host "WARN: could not restrict access to $logDir ($script:DigilogLockProblem); run Setup again, or restrict the folder to SYSTEM + Administrators by hand." -ForegroundColor Yellow }
}

# 4. Register the Windows services (DB + API), auto-start.
$regArgs = @{
  PgBin = $pgBin; PgDataDir = $dbDir; Port = $PgPort;
  NodeExe = $nodeExe; AppEntry = $appEntry; EnvFile = $envFile;
  WinswExe = $winswExe; ServiceDir = $serviceDir; LogDir = $logDir
}
if ($DryRun) { $regArgs['DryRun'] = $true }
& (Join-Path $scriptsDir 'register-services.ps1') @regArgs
if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: service registration" -ForegroundColor Red; exit 1 }

# 4b. Nightly DB backup task (21 CFR S11.10(c) - record protection). Non-fatal:
#     a missing backup job must not block the install, but register-backup-task
#     WARNs loudly so it is not signed off at IQ. upgrade.ps1 calls the same
#     script, because the installer's upgrade path never runs this file.
$btArgs = @{ InstallDir = $InstallDir; DataRoot = $DataRoot; RetainDays = $BackupRetainDays }
if ($DryRun) { $btArgs['DryRun'] = $true }
& (Join-Path $scriptsDir 'register-backup-task.ps1') @btArgs

# 4c. Certificate check task (2026-10-31): keeps the FMS's own certificate covering
#     the network range the server is on. Non-fatal, like the backup task;
#     upgrade.ps1 registers it too.
$ctArgs = @{ InstallDir = $InstallDir; DataRoot = $DataRoot }
if ($DryRun) { $ctArgs['DryRun'] = $true }
& (Join-Path $scriptsDir 'register-cert-check-task.ps1') @ctArgs

# 4d. Restart tasks for the Services page (2026-12-04): on demand, SYSTEM; they
#     restart the API / database from outside the API process. Non-fatal.
$rtArgs = @{ InstallDir = $InstallDir; DataRoot = $DataRoot }
if ($DryRun) { $rtArgs['DryRun'] = $true }
& (Join-Path $scriptsDir 'register-restart-tasks.ps1') @rtArgs

# 5. Firewall rule (optional - lets the Android tablet reach the API over LAN).
if ($DryRun) { Write-Host "[dry-run] netsh advfirewall add rule DigiLog-API TCP $ApiPort" -ForegroundColor Yellow }
else {
  netsh advfirewall firewall add rule name="DigiLog API" dir=in action=allow protocol=TCP localport=$ApiPort | Out-Null
}

# 6. Health check.
if (-not $DryRun) {
  Write-Host "==> Waiting for API health..." -ForegroundColor Cyan
  # 127.0.0.1 and no certificate check: health-probe.ps1 says why (2026-10-31:
  # localhost made every fresh install report "did NOT finish"; a checked probe
  # does the same on a site with its own company certificate).
  . (Join-Path $scriptsDir 'health-probe.ps1')
  if (Wait-DigilogHealth -Port $ApiPort -Seconds 120) { Write-Host "`nDigiLog is running. Open https://localhost:$ApiPort  (login: superadmin)" -ForegroundColor Green }
  else { Write-Host "`nWARN: API did not report healthy within 120 s. Check $logDir." -ForegroundColor Yellow; exit 1 }
}

# 7. The certificate chosen in Setup (2026-12-04). set-certificate.ps1 is the
#    Start-menu tool itself: it checks the files, switches digilog.env, restarts
#    DigiLogAPI, proves the server SERVES the new certificate and otherwise puts the
#    FMS certificate back. Never a question (-Yes; Setup runs -NonInteractive). A
#    refusal is a WARN, not a failed install (operator decision): FMS keeps running
#    on its own certificate. Only an API that is not running afterwards fails.
if ($certChoice) {
  if ($DryRun) { Write-Host "[dry-run] set-certificate.ps1 -Yes $(($certChoice.Keys | ForEach-Object { "-$_" }) -join ' ')" -ForegroundColor Yellow }
  else {
    Write-Host "==> Switching FMS to the certificate chosen in Setup..." -ForegroundColor Cyan
    $resultFile = Join-Path $logDir "certificate-setup-$(Get-Date -Format 'yyyyMMdd-HHmmss').json"
    $scArgs = @{ InstallDir = $InstallDir; DataRoot = $DataRoot; Yes = $true; ResultFile = $resultFile } + $certChoice
    if ($certPassword) { $scArgs.Password = $certPassword }
    $scError = $null
    try { & (Join-Path $scriptsDir 'set-certificate.ps1') @scArgs } catch { $scError = $_.Exception.Message }
    $certPassword = $null
    # The script's own record of the outcome: its exit code is not trustworthy
    # after a throw, and its FAILED: line names no next step for Setup's box.
    $sc = $null
    if (Test-Path $resultFile) {
      try { $sc = Get-Content $resultFile -Raw | ConvertFrom-Json } catch { $sc = $null }
      Remove-Item $resultFile -Force -ErrorAction SilentlyContinue
    }
    if ($sc -and $sc.ok -and -not $scError) {
      Write-Host "==> FMS now uses the certificate chosen in Setup: $($sc.subject) (valid until $($sc.validTo))" -ForegroundColor Green
      # Not certs\rootCA.pem: the Start-menu "Install tablet certificate" shortcut
      # opens the FMS's OWN root, which this certificate does not chain to.
      if ($sc.tabletRoot) { Write-Host "NOTE: Tablets must trust the company root certificate once: copy $($sc.tabletRoot) to each tablet (Settings > Security > Install certificate), or build a site APK with it. It is NOT the file the Start menu shortcut 'Install tablet certificate' opens (that one belongs to the FMS's own certificate)." }
      elseif ($sc.rootSource -eq 'public') { Write-Host "NOTE: The certificate is from a public authority Android already trusts: nothing to install on the tablets." }
      if ($sc.namesOnly) { Write-Host "NOTE: The certificate names only server names ($(@($sc.names) -join ', ')). Open FMS at $(if ($sc.openAt) { $sc.openAt } else { "https://<one of those names>:$ApiPort" }) on every PC and tablet - an IP address will be refused." }
    } else {
      $why = if ($sc -and $sc.reason) { $sc.reason } elseif ($scError) { $scError } else { 'set-certificate.ps1 gave no result' }
      # Two lines: Setup's box shortens a long line, and the next step must survive.
      Write-Host "WARN: The certificate chosen in Setup was not used: $why" -ForegroundColor Yellow
      Write-Host "WARN: FMS uses its own certificate. Change it later from Start menu: FMS > Change SSL certificate." -ForegroundColor Yellow
      # set-certificate.ps1 puts the previous certificate back; make sure FMS runs.
      if (Wait-DigilogHealth -Port $ApiPort -Seconds 120) { Write-Host "==> FMS is running on its own certificate." -ForegroundColor Cyan }
      else { Write-Host "FATAL: FMS is not running after the certificate could not be used. Check $logDir and the DigiLogAPI service." -ForegroundColor Red; exit 1 }
    }
  }
}

Write-Host "Install orchestration complete." -ForegroundColor Green
exit 0
