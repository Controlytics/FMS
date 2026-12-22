<#
.SYNOPSIS
  DigiLog nightly database backup. Run unattended by the Windows Task Scheduler
  job "DigiLog Nightly Backup", registered by install.ps1 (see section 5b).
  Safe to run by hand for an on-demand dump or to test the job.

.DESCRIPTION
  21 CFR Part 11 §11.10(c) - protection of records. Without this, disk loss costs
  the customer every record back to the last time an operator manually clicked
  Export in-app. Dumps the app database (name read from DATABASE_URL) to ProgramData\backups and prunes its own old
  dumps so it cannot fill the disk.

  FAILURE MUST BE VISIBLE. A backup job that errors into the void is worse than
  no backup - it manufactures false confidence at inspection. Three signals, in
  the order an operator/auditor will actually find them:
    1. <backups folder>\LAST-BACKUP-STATUS.txt - one file, always rewritten, carries
       timestamp + OK/FAIL + path + size + error. A STALE TIMESTAMP is itself
       the alarm (task disabled/deleted/never fired reads exactly the same as
       never-ran, which is the point).
    2. logs\backup.log - append-only history; shows a pattern of failures.
    3. Non-zero exit -> Task Scheduler "Last Run Result" column goes non-0x0.
  We deliberately do NOT use the Windows Event Log: Write-EventLog throws unless
  the source was registered elevated beforehand, so the visibility mechanism
  itself could fail silently. The status file has no such dependency.

  CREDENTIALS: never on a command line. The scheduled task stores no password
  (/ru SYSTEM). The DB password is parsed out of the operator's own digilog.env
  at RUN time and passed to pg_dump via the PGPASSWORD env var of this process -
  same approach as upgrade.ps1. Nothing readable via `schtasks /query /xml`.

  FOLDER: BACKUP_DIR in digilog.env - <DataRoot>\backups (C:\ProgramData\DigiLog\backups),
  as the approved OQ script TS-01 step 12.12 says (operator 2026-12-14, DECISIONS #72;
  install.ps1 writes it and locks the folder to SYSTEM + Administrators). From
  2026-12-08 to 2026-12-14 a fresh install wrote D:\FMS-backups; an upgrade moves it
  back (data-folders.ps1). No BACKUP_DIR = <DataRoot>\backups. upgrade.ps1 and
  restore-database.ps1 read the same key.

  SECOND COPY (WAPT-48, operator 2026-12-22, DECISIONS #108): when the Super Admin has
  set a second backup folder in the app (Configuration > Second Backup Copy, another
  drive or a network share), every good backup is also copied there, checked
  (SHA-256) and kept for the same RetainDays days (backup-copy.ps1). The folder is
  read from the database at every run. The status file says what the copy did on
  its own lines (Copy / Copy to / Copy note); a failed copy never changes Result,
  which is the BACKUP's result (approved OQ TS-01 12.12), and never the exit code.
  The Super Admin dashboard warns when the backup or its copy failed or is old.

  RETENTION: keeps the backups of the newest RetainDays (14) DAYS THAT HAVE A BACKUP
  (approved OQ TS-01 12.12: one file for each of the last 14 days; the count of
  backup days is the operator's rule of 2026-12-08, then with 7).
  backup-retention.ps1 says why it counts backup days, not calendar days. Prunes
  ONLY this job's own `nightly-*.sql` files. The backups dir is shared with
  upgrade.ps1's `pre-upgrade-v*.sql` and the restore tool's `pre-restore-*.dump`
  - a blanket sweep would eat them, and they are the ones worth keeping longest.

.PARAMETER RetainDays  Keep the nightly backups of this many days. Default 14.
.PARAMETER DryRun      Print the plan without dumping or deleting.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = 'C:\Program Files\DigiLog',
  [string]$DataRoot   = 'C:\ProgramData\DigiLog',
  [int]$RetainDays    = 14,
  [switch]$DryRun
)

$pgBin     = Join-Path $InstallDir 'pgsql\bin'
$pgDump    = Join-Path $pgBin 'pg_dump.exe'
$configDir = Join-Path $DataRoot 'config'
$envFile   = Join-Path $configDir 'digilog.env'
$logDir    = Join-Path $DataRoot 'logs'
$logFile   = Join-Path $logDir 'backup.log'
# The backups folder: BACKUP_DIR in digilog.env, else the pre-2026-12-08 place.
# Resolved before Finish can run, so even a failure writes its status file there.
$backupDir = Join-Path $DataRoot 'backups'
if (Test-Path $envFile) {
  # First match, like every other reader of digilog.env (Get-DigilogEnvKey).
  $bdLine = Get-Content $envFile | Where-Object { $_ -match '^\s*BACKUP_DIR\s*=' } | Select-Object -First 1
  if ($bdLine) {
    $bd = ($bdLine -replace '^\s*BACKUP_DIR\s*=', '').Trim()
    if ($bd) { $backupDir = $bd }
  }
}
$statusFile = Join-Path $backupDir 'LAST-BACKUP-STATUS.txt'

# What the second copy did (backup-copy.ps1). Until a backup is made there is nothing to copy.
$script:copyState = 'NOT TRIED'
$script:copyTo = '-'
$script:copyNote = 'no backup was made'

# Every exit path goes through Finish so the status file is ALWAYS current -
# including the early credential/binary failures, which are exactly the ones a
# silent job would hide.
function Finish([bool]$ok, [string]$detail, [string]$file, [long]$bytes) {
  $now = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
  $verdict = 'FAIL'
  if ($ok) { $verdict = 'OK' }
  $body = @"
FMS database backup
  Result    : $verdict
  Timestamp : $now
  File      : $file
  Size      : $([int]($bytes/1KB)) KB
  Detail    : $detail
  Copy      : $($script:copyState)
  Copy to   : $($script:copyTo)
  Copy note : $($script:copyNote)

If Result is FAIL, or Timestamp is not from last night, the nightly backup is
NOT protecting your records. If Copy is FAILED, the backup is on this server only
(see Copy note); the second backup folder is set in FMS > Configuration > Second
Backup Copy. Check FMS > Services (Nightly database backup) or
Task Scheduler -> "DigiLog Nightly Backup", and $logFile; then run this script by
hand to see the error.
"@
  if (-not $DryRun) {
    New-Item -ItemType Directory -Force -Path $backupDir, $logDir | Out-Null
    # UTF-8 without a byte order mark (2026-12-22, WAPT-48): for plain English text the same bytes as the ASCII file
    # this wrote before; a folder name with an accented letter (the second backup folder, or
    # BACKUP_DIR) is no longer written as "?". Set-Content / Add-Content -Encoding UTF8 would put a mark at the start (PS 5.1).
    $utf8 = New-Object System.Text.UTF8Encoding $false
    try {
      [System.IO.File]::WriteAllText($statusFile, $body + "`r`n", $utf8)
      [System.IO.File]::AppendAllText($logFile, "$now  $verdict  $file  $([int]($bytes/1KB))KB  $detail  copy=$($script:copyState) $($script:copyNote)`r`n", $utf8)
    } catch {
      Write-Host "    could not write the status file: $($_.Exception.Message)" -ForegroundColor Yellow
    }
  }
  if ($ok) {
    Write-Host "Backup OK -> $file ($([int]($bytes/1KB)) KB)" -ForegroundColor Green
    exit 0
  }
  Write-Host "BACKUP FAILED: $detail" -ForegroundColor Red
  exit 1
}

Write-Host "DigiLog nightly backup" -ForegroundColor Cyan
if ($DryRun) { Write-Host "  (DRY RUN - no changes)" -ForegroundColor Yellow }

if (-not (Test-Path $pgDump))  { Finish $false "pg_dump.exe not found at $pgDump" '(none)' 0 }
if (-not (Test-Path $envFile)) { Finish $false "no $envFile - is DigiLog installed?" '(none)' 0 }

# Parse DATABASE_URL exactly as upgrade.ps1 does: Prisma keeps ?schema=public,
# which libpq (pg_dump) will not accept, so split the components out.
$dbUrl = ((Get-Content $envFile | Where-Object { $_ -match '^DATABASE_URL=' }) -replace '^DATABASE_URL=','').Trim()
if (-not $dbUrl) { Finish $false "DATABASE_URL not found in $envFile" '(none)' 0 }
if ($dbUrl -notmatch 'postgres(?:ql)?://([^:]+):([^@]+)@([^:/]+):(\d+)/([^?]+)') {
  Finish $false "could not parse DATABASE_URL from $envFile" '(none)' 0
}
# Decoded (2026-12-04): since 2026-12-04 the password is typed by a person in Setup and
# URL-encoded in DATABASE_URL, like restore-database.ps1 has always read it.
$dbUser = [uri]::UnescapeDataString($Matches[1]); $dbPass = [uri]::UnescapeDataString($Matches[2]); $dbHost = $Matches[3]; $dbPort = $Matches[4]; $dbName = [uri]::UnescapeDataString($Matches[5])

$stamp      = (Get-Date -Format 'yyyyMMdd-HHmmss')
$backupFile = Join-Path $backupDir "nightly-$dbName-$stamp.sql"

if ($DryRun) {
  Write-Host "[dry-run] pg_dump $dbName -> $backupFile" -ForegroundColor Yellow
  Write-Host "[dry-run] keep the nightly-*.sql backups of the newest $RetainDays day(s) in $backupDir, delete older ones" -ForegroundColor Yellow
  Write-Host "[dry-run] copy the backup to the second backup folder, if one is set (read from the database at run time)" -ForegroundColor Yellow
  exit 0
}

New-Item -ItemType Directory -Force -Path $backupDir, $logDir | Out-Null
Write-Host "==> Dumping $dbName -> $backupFile" -ForegroundColor Cyan
$env:PGPASSWORD = $dbPass
& $pgDump -h $dbHost -p $dbPort -U $dbUser -d $dbName -f $backupFile
$dumpCode = $LASTEXITCODE
$env:PGPASSWORD = $null

# A partial/empty dump is more dangerous than none - it looks like a backup in a
# directory listing. Bin it so nothing can mistake it for a restorable file.
if ($dumpCode -ne 0 -or -not (Test-Path $backupFile) -or (Get-Item $backupFile).Length -eq 0) {
  if (Test-Path $backupFile) { Remove-Item -Force $backupFile -ErrorAction SilentlyContinue }
  Finish $false "pg_dump exited $dumpCode (partial file discarded)" '(none)' 0
}

# Signed with this server's audit-chain key (2026-12-17, DECISIONS #91: an Admin may restore only a backup an FMS
# server signed; lib/backup-file-signature.ts through the restore helper, one trailer line after "dump complete").
# A failure to sign never fails the backup: the file is complete, only a Super Admin can restore it then.
$signNote = 'not signed'
$node = Join-Path $InstallDir 'runtime\node.exe'
$helper = Join-Path $PSScriptRoot 'restore-database-helper.mjs'
$apiDist = Join-Path $InstallDir 'runtime\api\dist'
if ((Test-Path $node) -and (Test-Path $helper) -and (Test-Path $apiDist)) {
  $out = & $node $helper sign-file --file $backupFile --api-dist $apiDist --env-file $envFile 2>$null
  $res = @($out | Where-Object { "$_" -like '@@restore-result@@*' }) | Select-Object -Last 1
  if ($res) {
    $r = ("$res".Substring('@@restore-result@@'.Length)) | ConvertFrom-Json
    if ($r.ok -and $r.signed) { $signNote = 'signed' }
    elseif ($r.ok) { $signNote = 'not signed (no audit-chain key)' }
    else { $signNote = "not signed ($($r.error))" }
  } else { $signNote = "not signed (the signing helper exited $LASTEXITCODE)" }
} else { $signNote = 'not signed (node / helper / API not found)' }
Write-Host "    $signNote" -ForegroundColor DarkGray
$size = (Get-Item $backupFile).Length

# Prune AFTER a verified-good dump only - never drop yesterday's good backup on a
# night when today's failed. Only this job's own nightly-*.sql names
# (backup-retention.ps1), so upgrade / restore dumps are never touched.
. (Join-Path $PSScriptRoot 'backup-retention.ps1')
$names = @(Get-ChildItem -Path $backupDir -Filter 'nightly-*.sql' -File -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
$stale = Select-DigilogStaleNightlyBackups -Names $names -KeepDays $RetainDays
$pruned = 0
foreach ($n in $stale) {
  Remove-Item -Force -LiteralPath (Join-Path $backupDir $n) -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath (Join-Path $backupDir $n)) { Write-Host "    could not delete $n" -ForegroundColor Yellow }
  else { $pruned++; Write-Host "    pruned $n" -ForegroundColor DarkGray }
}

# The second copy (WAPT-48, DECISIONS #108). The folder is read from the database at every run, hex-encoded so a
# name in any language survives the console's code page. Any failure here is a FAILED copy, never a failed backup.
. (Join-Path $PSScriptRoot 'backup-copy.ps1')
$psql = Join-Path $pgBin 'psql.exe'
$copyFolder = $null
$settingProblem = $null
if (-not (Test-Path $psql)) {
  $settingProblem = "could not read the second backup folder setting: psql.exe not found at $psql"
} else {
  $env:PGPASSWORD = $dbPass
  $hex = & $psql -h $dbHost -p $dbPort -U $dbUser -d $dbName -w -X -q -A -t -c "SELECT encode(convert_to(COALESCE(config_value->>'folder', ''), 'UTF8'), 'hex') FROM system_config WHERE config_key = 'backup-copy-folder'" 2>$null
  $psqlCode = $LASTEXITCODE
  $env:PGPASSWORD = $null
  if ($psqlCode -ne 0) {
    $settingProblem = "could not read the second backup folder setting (psql exited $psqlCode)"
  } else {
    $hex = (@($hex) -join '').Trim()
    if ($hex -and $hex -match '^([0-9a-fA-F]{2})+$') {
      $bytes = New-Object byte[] ($hex.Length / 2)
      for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($hex.Substring($i * 2, 2), 16) }
      $copyFolder = [Text.Encoding]::UTF8.GetString($bytes).Trim()
    } elseif ($hex) {
      $settingProblem = 'could not read the second backup folder setting (unexpected answer from the database)'
    }
  }
}
if ($settingProblem) {
  $script:copyState = 'FAILED'; $script:copyTo = '-'; $script:copyNote = $settingProblem
} elseif (-not $copyFolder) {
  $script:copyState = 'NOT SET'; $script:copyTo = '-'; $script:copyNote = 'no second backup folder is set'
} else {
  Write-Host "==> Copying to the second backup folder $copyFolder" -ForegroundColor Cyan
  $copy = Copy-DigilogNightlyBackup -File $backupFile -CopyDir $copyFolder -BackupDir $backupDir -KeepDays $RetainDays
  $script:copyState = $copy.State; $script:copyTo = $copy.To; $script:copyNote = $copy.Note
}
if ($script:copyState -eq 'FAILED') { Write-Host "    SECOND COPY FAILED: $($script:copyNote)" -ForegroundColor Red }
else { Write-Host "    second copy: $($script:copyState) - $($script:copyNote)" -ForegroundColor DarkGray }

Finish $true "pg_dump OK, $signNote; kept the backups of the newest $RetainDays day(s), deleted $pruned older file(s)" $backupFile $size
