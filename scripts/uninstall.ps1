<#
.SYNOPSIS
  DigiLog pre-uninstall orchestrator. Run elevated by the Inno Setup uninstaller
  BEFORE program files are removed. Stops + removes the Windows services.
  See tasks/EXE-PACKAGING-PLAN.md section 8.

.DESCRIPTION
  CRITICAL: never deletes C:\ProgramData\DigiLog by default. The customer's
  database + uploads + audit records (21 CFR Part 11) live there and must
  survive an uninstall unless the operator explicitly opts in (-PurgeData).
#>
[CmdletBinding()]
param(
  [string]$InstallDir = 'C:\Program Files\DigiLog',
  [string]$DataRoot   = 'C:\ProgramData\DigiLog',
  [switch]$PurgeData,
  [switch]$DryRun
)

$pgBin      = Join-Path $InstallDir 'pgsql\bin'
$serviceDir = Join-Path $InstallDir 'service'
$scriptsDir = $PSScriptRoot  # unregister-services.ps1 is co-located

# Hashtable splatting binds by name (array splatting would bind positionally).
$unregArgs = @{ PgBin = $pgBin; ServiceDir = $serviceDir }
if ($DryRun) { $unregArgs['DryRun'] = $true }
& (Join-Path $scriptsDir 'unregister-services.ps1') @unregArgs

# Nightly backup task cleanup (best-effort). Must go: it points at
# {app}\scripts\backup-db.ps1, which the uninstaller is about to delete - a left
# -behind task would fail every night into a status file nobody reads.
# The DUMPS THEMSELVES are data and stay in the backups folder (BACKUP_DIR in
# digilog.env: $DataRoot\backups; D:\FMS-backups on an install of 2026-12-08..14).
if ($DryRun) { Write-Host "[dry-run] unregister scheduled task 'DigiLog Nightly Backup'" -ForegroundColor Yellow }
else {
  Unregister-ScheduledTask -TaskName 'DigiLog Nightly Backup' -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Removed scheduled task 'DigiLog Nightly Backup' (existing dumps kept)." -ForegroundColor Gray
}
# Same for the certificate check (points at {app}\scripts\check-lan-cert.ps1).
# The certificates stay under $DataRoot\certs.
if ($DryRun) { Write-Host "[dry-run] unregister scheduled task 'DigiLog Certificate Check'" -ForegroundColor Yellow }
else {
  Unregister-ScheduledTask -TaskName 'DigiLog Certificate Check' -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Removed scheduled task 'DigiLog Certificate Check' (certificates kept)." -ForegroundColor Gray
}
# The Services page's restart tasks (point at {app}\scripts\restart-fms-service.ps1) and the Backup page's
# large-restore task (2026-12-17, {app}\scripts\restore-database.ps1 -FromApp).
if ($DryRun) { Write-Host "[dry-run] unregister scheduled tasks 'DigiLog Restart API', 'DigiLog Restart Database', 'DigiLog Restore Database'" -ForegroundColor Yellow }
else {
  Unregister-ScheduledTask -TaskName 'DigiLog Restart API' -Confirm:$false -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName 'DigiLog Restart Database' -Confirm:$false -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName 'DigiLog Restore Database' -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Removed scheduled tasks 'DigiLog Restart API', 'DigiLog Restart Database' and 'DigiLog Restore Database'." -ForegroundColor Gray
}

# Firewall rule cleanup (best-effort)
if ($DryRun) { Write-Host "[dry-run] netsh advfirewall delete rule 'DigiLog API'" -ForegroundColor Yellow }
else { netsh advfirewall firewall delete rule name="DigiLog API" 2>$null | Out-Null }

# Never deleted here, not even with -PurgeData (2026-12-08): the backups folder and
# the report copies (BACKUP_DIR / REPORT_COPY_DIR). They are records; deleting them is
# a person's act. Since 2026-12-14 (DECISIONS #72) the backups folder is $DataRoot\backups
# again, INSIDE the data root, so a purge removes everything there but that folder.
$backupsKept = Join-Path $DataRoot 'backups'
$envForUninstall = Join-Path $DataRoot 'config\digilog.env'
if (Test-Path -LiteralPath $envForUninstall) {
  $bdLine = Get-Content -LiteralPath $envForUninstall | Where-Object { $_ -match '^\s*BACKUP_DIR\s*=' } | Select-Object -First 1
  if ($bdLine -and ($bdLine -replace '^\s*BACKUP_DIR\s*=', '').Trim()) { $backupsKept = ($bdLine -replace '^\s*BACKUP_DIR\s*=', '').Trim() }
}
if ($PurgeData) {
  if ($DryRun) { Write-Host "[dry-run] DESTROY $DataRoot (database + uploads + audit records), keeping $backupsKept" -ForegroundColor Red }
  else {
    Write-Host "Purging $DataRoot (operator opted in), keeping $backupsKept" -ForegroundColor Red
    $keepFull = [IO.Path]::GetFullPath($backupsKept).TrimEnd('\')
    $rootFull = [IO.Path]::GetFullPath($DataRoot).TrimEnd('\')
    if ($keepFull.StartsWith($rootFull + '\', [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $keepFull)) {
      # The backups folder sits in the data root: remove every other entry of the data root.
      $keepTop = $keepFull.Substring($rootFull.Length + 1).Split('\')[0]
      Get-ChildItem -LiteralPath $DataRoot -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -ne $keepTop } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
    } else {
      Remove-Item -Recurse -Force $DataRoot -ErrorAction SilentlyContinue
    }
  }
} else {
  Write-Host "Data left intact at $DataRoot (database + uploads + audit records preserved)." -ForegroundColor Green
}
Write-Host "$backupsKept (database backups) and D:\FMS-reports (report copies) are never removed by uninstall." -ForegroundColor Green
exit 0
