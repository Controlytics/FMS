<#
.SYNOPSIS
  DigiLog UPGRADE orchestrator (v(N) -> v(N+1)). Run elevated by the Inno Setup
  installer AFTER the new program files are copied, when a prior install exists.
  See tasks/EXE-PACKAGING-PLAN.md section 8 (M6).

.DESCRIPTION
  Data-safety first (21 CFR Part 11): the customer's database + uploads live in
  C:\ProgramData\DigiLog and are NEVER touched destructively. The only schema
  change is forward-only `prisma migrate deploy` (records each step in
  _prisma_migrations); no db push, ever.

  Sequence:
    1. Validate a prior install exists (digilog.env + an initialised DB cluster).
    2. Ensure the DB service is up (needed for the backup + migrate).
    3. Stop the API service (the installer normally already did, before copying
       the new files over the running exe; this is defensive).
    4. pg_dump the app database to <BACKUP_DIR>\pre-upgrade-<ver>-<ts>.sql
       (D:\FMS-backups since 2026-12-08; ProgramData\DigiLog\backups before).
       FATAL if the backup fails - we do not migrate an audited DB unbacked.
    5. Apply schema: migrate deploy + idempotent seed (shared apply-schema.ps1;
       same node-only path as fresh install). Admin password is a throwaway - the
       seed's superadmin upsert never overwrites an existing password.
    6. Start the API service; health check.

  Secrets (digilog.env) are PRESERVED, never regenerated - regenerating would
  invalidate live sessions and every outstanding offline-replay grant.

  ROLLBACK on failure is manual (documented, not automated): restore the
  pre-upgrade dump and reinstall the previous program version. This script tells
  the operator exactly which dump to restore.

.PARAMETER Version   Version string used in the backup filename (from the installer).
.PARAMETER DryRun    Print the plan without executing.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = 'C:\Program Files\DigiLog',
  [string]$DataRoot   = 'C:\ProgramData\DigiLog',
  [int]$ApiPort = 3000,
  [string]$Version = 'unknown',
  [string]$DbService  = 'DigiLogDB',
  [string]$ApiService = 'DigiLogAPI',
  [int]$BackupRetainDays = 7,
  [switch]$DryRun
)

$pgBin     = Join-Path $InstallDir 'pgsql\bin'
$nodeExe   = Join-Path $InstallDir 'runtime\node.exe'
$apiDir    = Join-Path $InstallDir 'runtime\api'
$configDir = Join-Path $DataRoot 'config'
$envFile   = Join-Path $configDir 'digilog.env'
$dbDir     = Join-Path $DataRoot 'db'
# The backups folder: BACKUP_DIR in digilog.env (step 1a2 adds it when missing).
$backupDir = Join-Path $DataRoot 'backups'
$pgDump    = Join-Path $pgBin 'pg_dump.exe'
$pgReady   = Join-Path $pgBin 'pg_isready.exe'

# Stop + start the DB service and wait until it accepts connections (step 5e).
# $true = it is up. Uses $dbHost / $dbPort, parsed from digilog.env in step 1.
function Restart-DigilogDb {
  Write-Host "==> Restarting $DbService" -ForegroundColor Cyan
  sc.exe stop $DbService | Out-Null
  foreach ($i in 1..60) { if ((Get-Service -Name $DbService).Status -eq 'Stopped') { break }; Start-Sleep -Seconds 1 }
  sc.exe start $DbService | Out-Null
  foreach ($i in 1..60) { & $pgReady -h $dbHost -p $dbPort | Out-Null; if ($LASTEXITCODE -eq 0) { return $true }; Start-Sleep -Seconds 1 }
  return $false
}

Write-Host "DigiLog UPGRADE orchestrator (-> v$Version)" -ForegroundColor Cyan
Write-Host "  InstallDir : $InstallDir"
Write-Host "  DataRoot   : $DataRoot"
if ($DryRun) { Write-Host "  (DRY RUN - no changes)" -ForegroundColor Yellow }
Write-Host ""

# 1. Validate a prior install. Missing pieces => this is not an upgrade; bail so
#    the caller runs the fresh install path instead of half-migrating nothing.
if (-not (Test-Path $envFile)) {
  Write-Host "FATAL: no existing $envFile - this is not an upgrade. Run install.ps1 (fresh)." -ForegroundColor Red; exit 1
}
if (-not (Test-Path (Join-Path $dbDir 'PG_VERSION'))) {
  Write-Host "FATAL: no initialised DB cluster at $dbDir - cannot upgrade. Manual review needed." -ForegroundColor Red; exit 1
}

# Parse DATABASE_URL from the preserved env file. Prisma keeps ?schema=public,
# which libpq (pg_dump) does not accept, so we pass the full URL to prisma but
# split components out for pg_dump.
$dbUrl = ((Get-Content $envFile | Where-Object { $_ -match '^DATABASE_URL=' }) -replace '^DATABASE_URL=','').Trim()
if (-not $dbUrl) { Write-Host "FATAL: DATABASE_URL not found in $envFile" -ForegroundColor Red; exit 1 }
if ($dbUrl -notmatch 'postgres(?:ql)?://([^:]+):([^@]+)@([^:/]+):(\d+)/([^?]+)') {
  Write-Host "FATAL: could not parse DATABASE_URL from $envFile" -ForegroundColor Red; exit 1
}
# Decoded (2026-12-04): since 2026-12-04 the password is typed by a person in Setup and
# URL-encoded in DATABASE_URL, like restore-database.ps1 has always read it.
$dbUser = [uri]::UnescapeDataString($Matches[1]); $dbPass = [uri]::UnescapeDataString($Matches[2]); $dbHost = $Matches[3]; $dbPort = $Matches[4]; $dbName = [uri]::UnescapeDataString($Matches[5])

# 1a. Lock the config folder (digilog.env = JWT secret, audit-chain key, database
#     password) and the certificate private keys to SYSTEM + Administrators
#     (2026-12-04; installs made before then left them readable by every local user).
#     secure-paths.ps1 says why nothing legitimate loses access. A warning, never
#     a reason to stop the upgrade.
. (Join-Path $PSScriptRoot 'secure-paths.ps1')
if ($DryRun) { Write-Host "[dry-run] lock $configDir and certs\*.key to SYSTEM + Administrators" -ForegroundColor Yellow }
else {
  $locked = Protect-DigilogPath -Path $configDir -Folder
  foreach ($k in @('server.key', 'rootCA.key')) { $locked = (Protect-DigilogPath -Path (Join-Path (Join-Path $DataRoot 'certs') $k)) -and $locked }
  if ($locked) { Write-Host "==> $configDir and the certificate keys locked to SYSTEM + Administrators" -ForegroundColor Cyan }
  else { Write-Host "WARN: could not restrict access to $configDir or a certificate key (icacls failed); every local user may still read them." -ForegroundColor Yellow }
}

# 1a2. The backups and report-copy folders (operator 2026-12-08). An install from
#      before then has neither key: BACKUP_DIR / REPORT_COPY_DIR are added (D:\ when
#      D: is a local disk, the data root otherwise), never changed once set, and
#      both folders are created and locked to SYSTEM + Administrators. The OLD
#      backups folder in the data root was never locked and still holds full
#      database dumps, so it is locked too. data-folders.ps1 says why.
. (Join-Path $PSScriptRoot 'address-config.ps1')
. (Join-Path $PSScriptRoot 'data-folders.ps1')
$folders = Set-DigilogDataFolders -EnvFile $envFile -DataRoot $DataRoot -DryRun:$DryRun
if ($folders['BACKUP_DIR']) { $backupDir = $folders['BACKUP_DIR'] }
$oldBackups = Join-Path $DataRoot 'backups'
if ($oldBackups -ne $backupDir -and (Test-Path -LiteralPath $oldBackups)) {
  if ($DryRun) { Write-Host "[dry-run] lock $oldBackups to SYSTEM + Administrators" -ForegroundColor Yellow }
  elseif (Protect-DigilogPath -Path $oldBackups -Folder) { Write-Host "==> $oldBackups (older backups) locked to SYSTEM + Administrators" -ForegroundColor Cyan }
  else { Write-Host "WARN: could not restrict access to $oldBackups (icacls failed); every local user may still read the database backups in it." -ForegroundColor Yellow }
}

# 1b. Re-create missing services (2026-10-17). Setup treats a machine as an
#     UPGRADE whenever digilog.env survives - and uninstall keeps it, on purpose,
#     with the database. But uninstall REMOVES both services, so "uninstall, then
#     install again" used to arrive here with no DigiLogDB to start and stop at
#     step 2. Register only what is missing, and do NOT start anything: the DB is
#     started by step 2, the API only after the migration (step 6) - starting new
#     code against the old schema first is exactly what this order prevents.
$missing = @($DbService, $ApiService | Where-Object { -not (Get-Service -Name $_ -ErrorAction SilentlyContinue) })
if ($missing.Count -gt 0) {
  Write-Host "==> Service(s) missing ($($missing -join ', ')) - re-registering (reinstall over kept data)" -ForegroundColor Cyan
  $regArgs = @{
    PgBin = $pgBin; PgDataDir = $dbDir; Port = [int]$dbPort;
    NodeExe = $nodeExe; AppEntry = (Join-Path $apiDir 'dist\app.js'); EnvFile = $envFile;
    WinswExe = (Join-Path $InstallDir 'service\WinSW-x64.exe'); ServiceDir = (Join-Path $InstallDir 'service');
    LogDir = (Join-Path $DataRoot 'logs'); DbService = $DbService; ApiService = $ApiService;
    SkipExisting = $true; NoStart = $true
  }
  if ($DryRun) { $regArgs['DryRun'] = $true }
  & (Join-Path $PSScriptRoot 'register-services.ps1') @regArgs
  if ($LASTEXITCODE -ne 0) { Write-Host "FATAL: could not re-register the services; nothing was changed in the database." -ForegroundColor Red; exit 1 }
}

# 2. Ensure the DB service is up (leave it running for backup + migrate).
if (-not $DryRun) {
  & $pgReady -h $dbHost -p $dbPort | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Host "==> Starting $DbService (was not accepting connections)" -ForegroundColor Cyan
    sc.exe start $DbService | Out-Null
    foreach ($i in 1..30) { & $pgReady -h $dbHost -p $dbPort | Out-Null; if ($LASTEXITCODE -eq 0) { break }; Start-Sleep -Seconds 1 }
    & $pgReady -h $dbHost -p $dbPort | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Host "FATAL: $DbService did not accept connections; aborting before any change." -ForegroundColor Red; exit 1 }
  }
}

# 3. Stop the API service (defensive; the installer stops it before copying files).
if ($DryRun) { Write-Host "[dry-run] sc stop $ApiService" -ForegroundColor Yellow }
else { Write-Host "==> Stopping $ApiService" -ForegroundColor Cyan; sc.exe stop $ApiService | Out-Null; Start-Sleep -Seconds 2 }

# 4. Back up the DB BEFORE any schema change. Non-negotiable for an audited system.
$stamp = (Get-Date -Format 'yyyyMMdd-HHmmss')
$backupFile = Join-Path $backupDir "pre-upgrade-v$Version-$stamp.sql"
if ($DryRun) {
  Write-Host "[dry-run] pg_dump $dbName -> $backupFile" -ForegroundColor Yellow
} else {
  New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
  Write-Host "==> Backing up $dbName -> $backupFile" -ForegroundColor Cyan
  $env:PGPASSWORD = $dbPass
  & $pgDump -h $dbHost -p $dbPort -U $dbUser -d $dbName -f $backupFile
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $backupFile) -or (Get-Item $backupFile).Length -eq 0) {
    Write-Host "FATAL: pre-upgrade backup failed. NO schema change applied. Aborting." -ForegroundColor Red; exit 1
  }
  Write-Host "    backup OK ($([int]((Get-Item $backupFile).Length/1KB)) KB)" -ForegroundColor DarkGray
}

# 5. Apply schema (forward-only migrate deploy + idempotent seed). Shared with
#    fresh install so the two paths can never drift. Throwaway admin pw (upsert
#    never overwrites the existing superadmin password).
if ($DryRun) {
  Write-Host "[dry-run] apply-schema.ps1 (migrate deploy + seed) against $dbName" -ForegroundColor Yellow
} else {
  $throwaway = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 20 | ForEach-Object { [char]$_ })
  & (Join-Path $PSScriptRoot 'apply-schema.ps1') -NodeExe $nodeExe -ApiDir $apiDir -DatabaseUrl $dbUrl -AdminPassword $throwaway
  if ($LASTEXITCODE -ne 0) {
    Write-Host "FATAL: schema apply failed. The DB may be partially migrated." -ForegroundColor Red
    Write-Host "ROLLBACK: restore $backupFile and reinstall the previous DigiLog version." -ForegroundColor Yellow
    exit 1
  }
}

# 5b. (Re-)register the nightly DB backup task. Idempotent, and NOT only an
#     install-time concern: the installer's [Run] section invokes THIS script
#     directly on upgrade (never install.ps1), so this is the only place a
#     customer upgrading from a build that predates the backup feature can pick
#     it up. Also refreshes the definition if paths/retention changed.
$btArgs = @{ InstallDir = $InstallDir; DataRoot = $DataRoot; RetainDays = $BackupRetainDays }
if ($DryRun) { $btArgs['DryRun'] = $true }
& (Join-Path $PSScriptRoot 'register-backup-task.ps1') @btArgs
# 5b2. Certificate check task (2026-10-31; see install.ps1 4c). Same reason as
#      5b: this is the only place an existing customer picks it up.
$ctArgs = @{ InstallDir = $InstallDir; DataRoot = $DataRoot }
if ($DryRun) { $ctArgs['DryRun'] = $true }
& (Join-Path $PSScriptRoot 'register-cert-check-task.ps1') @ctArgs
# 5b3. Restart tasks for the Services page (2026-12-04; see install.ps1 4d).
$rtArgs = @{ InstallDir = $InstallDir; DataRoot = $DataRoot }
if ($DryRun) { $rtArgs['DryRun'] = $true }
& (Join-Path $PSScriptRoot 'register-restart-tasks.ps1') @rtArgs

# 5c. Server addresses (2026-10-10, tasks/AUTO-IP-RECOVERY-PLAN.md Part 3):
#     creates config\digilog-addresses.ini from this PC's IP + the current port if
#     an older install has none, then applies it - HTTPS certificate for the
#     LAN's whole /24 + every listed name (same install CA, so tablets keep
#     trusting it), PORT + ALLOWED_ORIGINS in digilog.env, firewall, shortcut.
#     Installs from before this release had a certificate for ONE address and
#     broke on every DHCP change. Not fatal: the schema is already upgraded and
#     the old settings still work on the old address.
$addrArgs = @{ InstallDir = $InstallDir; DataRoot = $DataRoot; ApiService = $ApiService; DefaultApiPort = $ApiPort; CreateIfMissing = $true; NoRestart = $true }
if ($DryRun) { $addrArgs['DryRun'] = $true }
& (Join-Path $PSScriptRoot 'apply-addresses.ps1') @addrArgs
if ($LASTEXITCODE -ne 0) { Write-Host "WARNING: server addresses were not applied (see above). Fix digilog-addresses.ini and use Start menu > FMS > Apply server addresses." -ForegroundColor Yellow }
# 5d. Pin the Prisma connection pool in DATABASE_URL (F-03, 2026-12-02; condition
#     3 of the 10-17 readiness report). Same values and reasons as install.ps1
#     step 2 ($poolParams there): connection_limit=10 (provisional - tune it in
#     digilog.env after measuring on this server), pool_timeout=5 (s). Added only
#     when missing, so an operator's tuned value is never changed and nothing is
#     added twice. The API reads the file at its start in step 6. The database
#     time limits are NOT put here: pg_dump / migrate read this same URL.
. (Join-Path $PSScriptRoot 'address-config.ps1')
$poolParams = [ordered]@{ connection_limit = '10'; pool_timeout = '5' }
$keptUrl = Get-DigilogEnvKey $envFile 'DATABASE_URL'
$pinnedUrl = $keptUrl
foreach ($k in $poolParams.Keys) {
  if ($pinnedUrl -notmatch "[?&]$k=") { $pinnedUrl += $(if ($pinnedUrl.Contains('?')) { '&' } else { '?' }) + "$k=$($poolParams[$k])" }
}
if ($pinnedUrl -ne $keptUrl) {
  if ($DryRun) { Write-Host "[dry-run] add the missing pool parameters to DATABASE_URL in $envFile" -ForegroundColor Yellow }
  else { Set-DigilogEnvKey $envFile 'DATABASE_URL' $pinnedUrl; Write-Host "==> Pinned the database pool in DATABASE_URL (connection_limit / pool_timeout, where missing)" -ForegroundColor Cyan }
}

# 5e. PostgreSQL memory sized from this machine's RAM + fresh planner statistics
#     (perf audit 2026-12-03, P-2 / P-6; operator-approved, including the restart).
#     Every install ran PostgreSQL on its built-in defaults (shared_buffers 128 MB,
#     work_mem 4 MB) whatever the server's RAM. The settings need a PostgreSQL
#     restart; the API is stopped here, so it costs seconds. If the cluster will not
#     start with them, the previous postgresql.conf goes back and the upgrade carries
#     on with the old settings: a warning, never a failed upgrade.
if ($DryRun) {
  & (Join-Path $PSScriptRoot 'set-pg-memory.ps1') -DataDir $dbDir -DryRun
  Write-Host "[dry-run] restart $DbService with those settings; ANALYZE $dbName" -ForegroundColor Yellow
} else {
  $pgConf = Join-Path $dbDir 'postgresql.conf'
  $confBefore = (Get-FileHash -Path $pgConf -Algorithm SHA256).Hash
  & (Join-Path $PSScriptRoot 'set-pg-memory.ps1') -DataDir $dbDir
  $memExit = $LASTEXITCODE
  $confChanged = $memExit -eq 0 -and (Get-FileHash -Path $pgConf -Algorithm SHA256).Hash -ne $confBefore
  if ($memExit -eq 0 -and -not $confChanged) {
    Write-Host '    memory settings unchanged; no restart needed' -ForegroundColor DarkGray
  } elseif ($confChanged) {
    if (-not (Restart-DigilogDb)) {
      Write-Host "WARNING: $DbService did not start with the new memory settings; putting the previous postgresql.conf back." -ForegroundColor Yellow
      Copy-Item -Path (Join-Path $dbDir 'postgresql.conf.before-memory') -Destination (Join-Path $dbDir 'postgresql.conf') -Force
      if (-not (Restart-DigilogDb)) {
        Write-Host "FATAL: $DbService does not start even with the previous postgresql.conf. Check $dbDir\log, then start $DbService." -ForegroundColor Red
        exit 1
      }
    }
  } else {
    Write-Host 'WARNING: PostgreSQL memory settings were not changed (see above).' -ForegroundColor Yellow
  }
  # Planner statistics: sampled, quick, never fatal. The app role owns every
  # application table; the catalogs it may not analyse are skipped quietly.
  $env:PGPASSWORD = $dbPass
  & (Join-Path $pgBin 'psql.exe') -X -q -h $dbHost -p $dbPort -U $dbUser -d $dbName -c 'SET client_min_messages = error; ANALYZE;' | Out-Null
  if ($LASTEXITCODE -eq 0) { Write-Host '==> Planner statistics refreshed (ANALYZE)' -ForegroundColor Cyan }
  else { Write-Host "WARNING: ANALYZE failed (psql exit $LASTEXITCODE); autovacuum refreshes the statistics later." -ForegroundColor Yellow }
}

# The port the API will actually listen on (digilog.env PORT, now in step with the ini).
$envPortNow = (Get-Content $envFile -ErrorAction SilentlyContinue | Where-Object { $_ -match '^\s*PORT\s*=\s*(\d+)' } | Select-Object -First 1)
if ($envPortNow -match '=\s*(\d+)') { $ApiPort = [int]$Matches[1] }

# 6. Start the API service + health check.
if ($DryRun) { Write-Host "[dry-run] sc start $ApiService; poll https://127.0.0.1:$ApiPort/api/health" -ForegroundColor Yellow; exit 0 }
Write-Host "==> Starting $ApiService" -ForegroundColor Cyan
sc.exe start $ApiService | Out-Null
# 127.0.0.1, no certificate check - see health-probe.ps1.
. (Join-Path $PSScriptRoot 'health-probe.ps1')
if (Wait-DigilogHealth -Port $ApiPort -Seconds 120) {
  Write-Host "`nUpgrade to v$Version complete. API healthy at https://localhost:$ApiPort" -ForegroundColor Green
  Write-Host "Pre-upgrade backup retained: $backupFile" -ForegroundColor Gray
  exit 0
} else {
  Write-Host "`nWARN: API did not report healthy within 120 s after upgrade." -ForegroundColor Yellow
  Write-Host "Migrations applied + backup at $backupFile. Check $DataRoot\logs, then restart $ApiService." -ForegroundColor Yellow
  exit 1
}
