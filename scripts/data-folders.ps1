<#
.SYNOPSIS
  The two folders FMS keeps outside its data root (operator 2026-12-08):
    D:\FMS-backups  - every database backup (nightly, pre-upgrade, pre-restore)
    D:\FMS-reports  - a copy of every report a user downloads, one folder per
                      report type, kept for ever
  Dot-sourced by install.ps1 and upgrade.ps1, after secure-paths.ps1 and
  address-config.ps1 (it uses Protect-DigilogPath and the digilog.env helpers).

.DESCRIPTION
  Where: BACKUP_DIR and REPORT_COPY_DIR in digilog.env. backup-db.ps1, upgrade.ps1
  and restore-database.ps1 read BACKUP_DIR; the API reads REPORT_COPY_DIR
  (apps/api/src/lib/report-copy.ts). A key the operator already has is never changed.

  A LOCAL FIXED DISK only. The nightly backup task and the DigiLogAPI service run
  as SYSTEM, and SYSTEM does not see a mapped network drive: backups and report
  copies would fail every time. A fresh install refuses such a folder (install.ps1
  step 0d); an upgrade of a server without a usable D: keeps both folders in the
  data root instead, and says so.

  LOCKED to SYSTEM + Administrators, like digilog.env. A new folder on D:\ inherits
  the drive root's permissions, which let every signed-in Windows user read (and
  often create) files there. A database backup holds the whole database (password
  hashes, the audit trail); a report copy is a GMP record. Run on every install
  and upgrade (idempotent), so a folder made by hand is locked too.
#>

$script:DigilogDefaultBackupDir = 'D:\FMS-backups'
$script:DigilogDefaultReportDir = 'D:\FMS-reports'

<# $null when $Path is on a local fixed disk of this computer that is ready; otherwise
   the reason, in words an installer can show. #>
function Get-DigilogDriveProblem([string]$Path) {
  if (-not $Path) { return 'no folder given.' }
  if ($Path.StartsWith('\\')) { return "$Path is a network path. Use a folder on a local disk of this server." }
  try { $root = [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($Path)) } catch { return "$Path is not a valid folder path." }
  if (-not $root -or $root -notmatch '^[A-Za-z]:\\$') { return "$Path is not on a drive of this server." }
  $drive = New-Object IO.DriveInfo $root
  switch ([string]$drive.DriveType) {
    'Fixed'           { if ($drive.IsReady) { return $null } else { return "drive $root is not ready." } }
    'NoRootDirectory' { return "this server has no drive $root" }
    'Network'         { return "drive $root is a network drive. The backup task and FMS run as SYSTEM, which cannot see a mapped drive. Use a local disk." }
    default           { return "drive $root is a $($drive.DriveType) drive, not a local disk of this server." }
  }
}

<# Create $Path if needed and lock it to SYSTEM + Administrators. $true = done.
   -Required (a FIRST install, INF-01 2026-12-10): a folder that cannot be created or
   locked stops the install. D:\FMS-backups may have been made in advance by any
   Windows user, who would then read every backup; a junction there would send the
   backups, and the lock, to another folder. An upgrade keeps the warning. #>
function Initialize-DigilogDataFolder([string]$Path, [string]$What, [switch]$DryRun, [switch]$Required) {
  if ($DryRun) { Write-Host "[dry-run] create $Path ($What) and lock it to SYSTEM + Administrators" -ForegroundColor Yellow; return $true }
  New-Item -ItemType Directory -Force -Path $Path -ErrorAction SilentlyContinue | Out-Null
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
    if ($Required) { Write-Host "FATAL: could not create $Path ($What). Nothing was installed." -ForegroundColor Red; exit 1 }
    Write-Host "WARN: could not create $Path ($What)." -ForegroundColor Yellow
    return $false
  }
  if (Protect-DigilogPath -Path $Path -Folder) {
    Write-Host "==> $What`: $Path (SYSTEM + Administrators only)" -ForegroundColor Cyan
    return $true
  }
  if ($Required) {
    Write-Host "FATAL: $Path ($What) could not be locked to SYSTEM + Administrators: $script:DigilogLockProblem Delete or rename that folder, or choose another one, and run Setup again. Nothing was installed." -ForegroundColor Red
    exit 1
  }
  Write-Host "WARN: could not restrict access to $Path ($script:DigilogLockProblem). Every local user may read it; restrict it to SYSTEM + Administrators by hand." -ForegroundColor Yellow
  return $false
}

<# For an EXISTING digilog.env (upgrade, or Setup run again over a kept data root):
   add BACKUP_DIR / REPORT_COPY_DIR when missing - D:\ when D: is a local disk, the
   data root otherwise - then create and lock both folders. Returns the two paths. #>
function Set-DigilogDataFolders([string]$EnvFile, [string]$DataRoot, [switch]$DryRun) {
  $wanted = @(
    @{ Key = 'BACKUP_DIR';      Default = $script:DigilogDefaultBackupDir; Fallback = (Join-Path $DataRoot 'backups'); What = 'Database backups' },
    @{ Key = 'REPORT_COPY_DIR'; Default = $script:DigilogDefaultReportDir; Fallback = (Join-Path $DataRoot 'reports'); What = 'Report copies' }
  )
  $result = @{}
  foreach ($w in $wanted) {
    $path = Get-DigilogEnvKey $EnvFile $w.Key
    if (-not $path) {
      $problem = Get-DigilogDriveProblem $w.Default
      if ($problem) {
        $path = $w.Fallback
        Write-Host "WARN: $($w.What) go to $path, not $($w.Default): $problem" -ForegroundColor Yellow
      } else { $path = $w.Default }
      if ($DryRun) { Write-Host "[dry-run] add $($w.Key)=$path to $EnvFile" -ForegroundColor Yellow }
      else { Set-DigilogEnvKey $EnvFile $w.Key $path; Write-Host "==> Added $($w.Key)=$path to $EnvFile" -ForegroundColor Cyan }
    }
    $null = Initialize-DigilogDataFolder -Path $path -What $w.What -DryRun:$DryRun
    $result[$w.Key] = $path
  }
  return $result
}
