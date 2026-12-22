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
       (ProgramData\DigiLog\backups; an install of 2026-12-08..14 named D:\FMS-backups,
       which step 1a2 moves back, DECISIONS #72).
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
  [int]$BackupRetainDays = 14,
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
# 1. (continued) INF-01(c) (security assessment 2026-12-10): a digilog.env is FMS's
#    own only when Windows' install record says FMS was installed with this data root
#    (secure-paths.ps1, Test-DigilogInstallRecord: FMS's record, or Setup's own
#    uninstall entry for an install made before the record). Any Windows user may
#    create one before FMS is installed, and this script would use its secrets and
#    database address and register the db\ folder beside it as the DigiLogDB service,
#    which runs as SYSTEM. Checked before anything is read from it, dry run included.
. (Join-Path $PSScriptRoot 'secure-paths.ps1')
if (-not (Test-DigilogInstallRecord -DataRoot $DataRoot)) {
  Write-Host "FATAL: $envFile exists, but FMS was never installed with this data folder (Windows has no record of it). FMS does not use settings it did not write. Nothing was changed." -ForegroundColor Red
  Write-Host "       If FMS was never installed on this computer, delete the folder $DataRoot and run Setup again. If it was, contact Controlytics support." -ForegroundColor Red
  exit 1
}
if ($DryRun) { Write-Host "[dry-run] write the install record (HKLM\$($script:DigilogInstallRecordKey))" -ForegroundColor Yellow }
elseif (-not (Set-DigilogInstallRecord -DataRoot $DataRoot)) { Write-Host "WARN: $($script:DigilogRecordProblem)" -ForegroundColor Yellow }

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
#     a reason to stop the upgrade. (secure-paths.ps1 is dot-sourced in step 1.)
#     2026-12-10 (security assessment): the owner becomes Administrators and links are
#     refused first (INF-01, secure-paths.ps1); the database folder - files and server
#     log - is locked too (INF-03), and a program folder outside Program Files
#     (INF-02). The database service runs as SYSTEM, which keeps full access.
#     INF-08 (security audit 2026-12-10): logs\ and uploads\ too (every local user read the
#     logs and could drop a file into uploads\, which the server served). The API service
#     and the scheduled tasks run as SYSTEM.
#     WAPT-49 (2026-12-22, DECISIONS #110): the data root ITSELF too (Protect-DigilogDataRoot):
#     every local user could create files in it (C:\ProgramData's entries) and every service
#     could change it (Setup's former service-modify). Only the folder itself changes; the
#     folders above keep their own locks, and nothing in it is deleted or taken over.
if ($DryRun) { Write-Host "[dry-run] lock $configDir, certs\*.key, $dbDir, logs, uploads, the data root itself ($DataRoot) and (outside Program Files) $InstallDir" -ForegroundColor Yellow }
else {
  $problems = @()
  foreach ($p in @(@{ Path = $configDir; Folder = $true }, @{ Path = (Join-Path (Join-Path $DataRoot 'certs') 'server.key'); Folder = $false },
                   @{ Path = (Join-Path (Join-Path $DataRoot 'certs') 'rootCA.key'); Folder = $false }, @{ Path = $dbDir; Folder = $true },
                   @{ Path = (Join-Path $DataRoot 'logs'); Folder = $true }, @{ Path = (Join-Path $DataRoot 'uploads'); Folder = $true })) {
    if (-not (Protect-DigilogPath -Path $p.Path -Folder:$p.Folder)) { $problems += $script:DigilogLockProblem }
  }
  if (-not (Protect-DigilogDataRoot -Path $DataRoot)) { $problems += $script:DigilogLockProblem }
  if (-not (Protect-DigilogProgramFolder $InstallDir)) { $problems += $script:DigilogLockProblem }
  if ($problems.Count -eq 0) { Write-Host "==> $configDir, the certificate keys, $dbDir, logs, uploads and the data root itself locked to SYSTEM + Administrators" -ForegroundColor Cyan }
  else { foreach ($m in $problems) { Write-Host "WARN: not locked to SYSTEM + Administrators, every local user may still read it (or, for the data root, add files to it): $m" -ForegroundColor Yellow } }
}

# 1a2. The backups and report-copy folders (operator 2026-12-08). An install from
#      before then has neither key: BACKUP_DIR / REPORT_COPY_DIR are added (backups in
#      the data root; report copies on D:\ when D: is a local disk, the data root
#      otherwise), never changed once set (except a BACKUP_DIR still on the former
#      default D:\FMS-backups: moved to the data root, DECISIONS #72), and
#      both folders are created and locked to SYSTEM + Administrators. The OLD
#      backups folder in the data root was never locked and still holds full
#      database dumps, so it is locked too. data-folders.ps1 says why.
. (Join-Path $PSScriptRoot 'address-config.ps1')
. (Join-Path $PSScriptRoot 'data-folders.ps1')
$folders = Set-DigilogDataFolders -EnvFile $envFile -DataRoot $DataRoot -DryRun:$DryRun
# DB-09: a key that is there but unusable is never replaced (rows signed with it need it) and the
# new API refuses to start with it: stop before any change to the database.
. (Join-Path $PSScriptRoot 'audit-chain-key.ps1')
$chainKeyProblem = Get-DigilogAuditChainKeyProblem -EnvFile $envFile
if ($chainKeyProblem) {
  Write-Host "FATAL: $chainKeyProblem. FMS would refuse to start with it, and it cannot be replaced without breaking the audit records signed with it. Contact Controlytics support. Nothing in the database was changed." -ForegroundColor Red
  exit 1
}
# DB-10 (security audit 2026-12-10): the key the e-mail, SMS and directory passwords are stored scrambled
# with. An unusable one stops the upgrade here, before any change (the new API would refuse to start, and
# replacing it loses the passwords stored with it). A missing one is added, never changed; the new API
# scrambles the passwords still stored as typed at its first start (config-secret-key.ps1).
. (Join-Path $PSScriptRoot 'config-secret-key.ps1')
$configKeyProblem = Get-DigilogConfigSecretKeyProblem -EnvFile $envFile
if ($configKeyProblem) {
  Write-Host "FATAL: $configKeyProblem. FMS would refuse to start with it, and it cannot be replaced without losing the e-mail, SMS and directory passwords stored with it. Contact Controlytics support. Nothing in the database was changed." -ForegroundColor Red
  exit 1
}
$configKeyResult = Set-DigilogConfigSecretKey -EnvFile $envFile -DryRun:$DryRun
if ($configKeyResult -eq 'added') {
  if ($DryRun) { Write-Host "[dry-run] add CONFIG_SECRET_KEY to $envFile" -ForegroundColor Yellow }
  else { Write-Host "==> Added CONFIG_SECRET_KEY to $envFile (the e-mail, SMS and directory passwords are stored scrambled with it from the next start). Back up digilog.env." -ForegroundColor Cyan }
}
if ($folders['BACKUP_DIR']) { $backupDir = $folders['BACKUP_DIR'] }
$oldBackups = Join-Path $DataRoot 'backups'
if ($oldBackups -ne $backupDir -and (Test-Path -LiteralPath $oldBackups)) {
  if ($DryRun) { Write-Host "[dry-run] lock $oldBackups to SYSTEM + Administrators" -ForegroundColor Yellow }
  elseif (Protect-DigilogPath -Path $oldBackups -Folder) { Write-Host "==> $oldBackups (older backups) locked to SYSTEM + Administrators" -ForegroundColor Cyan }
  else { Write-Host "WARN: could not restrict access to $oldBackups ($script:DigilogLockProblem); every local user may still read the database backups in it." -ForegroundColor Yellow }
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

# 2b. AUTH-03 / DB-11 (security audit 2026-12-10): migration 20261210091000 makes
#     User IDs unique whatever their case, and allows one account per directory
#     (LDAP) entry. A database that already holds two User IDs differing only in
#     case, or two accounts on one directory entry, cannot take those indexes, and
#     the migration would stop half-way through the upgrade. Check HERE, before the
#     backup and before any change, and name the accounts. Nothing has changed yet.
if ($DryRun) { Write-Host "[dry-run] check for User IDs that differ only in case" -ForegroundColor Yellow }
else {
  $env:PGPASSWORD = $dbPass
  $clashSql = "SELECT 'User IDs ' || string_agg(username, ', ' ORDER BY username) FROM users GROUP BY lower(username) HAVING count(*) > 1 UNION ALL SELECT 'one directory entry for ' || string_agg(username, ', ' ORDER BY username) FROM users WHERE ldap_dn IS NOT NULL GROUP BY lower(ldap_dn) HAVING count(*) > 1;"
  $clashes = @(& (Join-Path $pgBin 'psql.exe') -X -q -A -t -h $dbHost -p $dbPort -U $dbUser -d $dbName -c $clashSql)
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue  # INF-13: only psql / pg_dump get it
  if ($LASTEXITCODE -ne 0) {
    Write-Host "FATAL: could not check the user accounts before the upgrade (psql exit $LASTEXITCODE). Nothing was changed." -ForegroundColor Red; exit 1
  }
  $clashes = @($clashes | Where-Object { $_ -and $_.Trim() })
  if ($clashes.Count -gt 0) {
    Write-Host "FATAL: these accounts differ only in upper / lower case, or share one directory entry:" -ForegroundColor Red
    foreach ($c in $clashes) { Write-Host "  $c" -ForegroundColor Red }
    Write-Host "This version allows one account per User ID whatever its case. Contact support to resolve them, then run Setup again. Nothing was changed." -ForegroundColor Yellow
    exit 1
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
  $dumpExit = $LASTEXITCODE
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue  # INF-13
  if ($dumpExit -ne 0 -or -not (Test-Path $backupFile) -or (Get-Item $backupFile).Length -eq 0) {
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
  # INF-13: a CSPRNG value (Get-Random is not one). The seed never sets it on the existing
  # superadmin; it only satisfies the seed's required INITIAL_ADMIN_PASSWORD.
  $throwawayBytes = New-Object byte[] 24
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($throwawayBytes)
  $throwaway = -join ($throwawayBytes | ForEach-Object { $_.ToString('x2') })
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

# 5d2. The audit trail's key (DB-09, security audit 2026-12-10). A server installed before
#      2026-07-25 has no AUDIT_CHAIN_KEY, and an upgrade never added one, so its audit trail
#      stayed chained with no key, silently; the API now refuses to start without it. Added
#      only when missing, never changed (scripts/audit-chain-key.ps1). Its start position is
#      the position the NEXT audit row will get: read after the migration (step 5 creates
#      audit_chain_head) with the API stopped (step 3), so no row can take it first.
if ($DryRun) {
  $chainKeyResult = Set-DigilogAuditChainKey -EnvFile $envFile -NextPosition 1 -DryRun
  if ($chainKeyResult -ne 'kept') { Write-Host "[dry-run] add the audit trail key settings to $envFile ($chainKeyResult)" -ForegroundColor Yellow }
} else {
  $env:PGPASSWORD = $dbPass
  $nextSql = "SELECT COALESCE((SELECT last_position FROM audit_chain_head WHERE id = 1), GREATEST(COALESCE((SELECT max(chain_position) FROM audit_trail), 0), (SELECT CASE WHEN is_called THEN last_value ELSE last_value - 1 END FROM audit_trail_chain_position_seq))) + 1;"
  $nextOut = @(& (Join-Path $pgBin 'psql.exe') -X -q -A -t -h $dbHost -p $dbPort -U $dbUser -d $dbName -c $nextSql)
  $nextExit = $LASTEXITCODE
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue  # INF-13
  $nextText = (@($nextOut | Where-Object { $_ -and $_.Trim() }) | Select-Object -First 1)
  if ($nextExit -ne 0 -or -not ($nextText -match '^\s*\d+\s*$')) {
    Write-Host "FATAL: could not read the audit trail's next position (psql exit $nextExit). The schema is already upgraded; FMS needs its audit trail key before it can start." -ForegroundColor Red
    Write-Host "ROLLBACK: restore $backupFile and reinstall the previous DigiLog version, or run Setup again." -ForegroundColor Yellow
    exit 1
  }
  $chainKeyResult = Set-DigilogAuditChainKey -EnvFile $envFile -NextPosition ([long]$nextText.Trim())
  switch ($chainKeyResult) {
    'added-key'   { Write-Host "==> Added the audit trail key to $envFile (audit records from position $($nextText.Trim()) on are keyed). Back up digilog.env: the key is needed to verify them." -ForegroundColor Cyan }
    'added-start' { Write-Host "==> Added AUDIT_CHAIN_KEYED_FROM=$($nextText.Trim()) to $envFile" -ForegroundColor Cyan }
  }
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
  $analyzeExit = $LASTEXITCODE
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue  # INF-13
  if ($analyzeExit -eq 0) { Write-Host '==> Planner statistics refreshed (ANALYZE)' -ForegroundColor Cyan }
  else { Write-Host "WARNING: ANALYZE failed (psql exit $analyzeExit); autovacuum refreshes the statistics later." -ForegroundColor Yellow }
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
