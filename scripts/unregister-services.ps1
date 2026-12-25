<#
.SYNOPSIS
  Stop and remove the DigiLog Windows services. Run by the uninstaller (elevated).
  Does NOT touch the data directory - the uninstaller decides that separately so
  customer audit records are never destroyed by accident.
  See tasks/EXE-PACKAGING-PLAN.md section 8 (M4/M6).

.PARAMETER PgBin       Bundled Postgres bin dir (for pg_ctl unregister)
.PARAMETER ServiceDir  Where DigiLogAPI.exe (WinSW) lives
.PARAMETER DryRun      Print commands instead of running them
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)] [string]$PgBin,
  [Parameter(Mandatory)] [string]$ServiceDir,
  [string]$DbService  = 'DigiLogDB',
  [string]$ApiService = 'DigiLogAPI',
  [switch]$DryRun
)

$pgctl  = Join-Path $PgBin 'pg_ctl.exe'
$apiExe = Join-Path $ServiceDir "$ApiService.exe"

function Do-Cmd($desc, $exe, [string[]]$argList, [switch]$IgnoreFail) {
  if ($DryRun) {
    Write-Host "[dry-run] $desc" -ForegroundColor Yellow
    Write-Host "          $exe $($argList -join ' ')" -ForegroundColor DarkGray
    return
  }
  Write-Host "==> $desc" -ForegroundColor Cyan
  & $exe @argList
  if ($LASTEXITCODE -ne 0 -and -not $IgnoreFail) { Write-Host "WARN: $desc (exit $LASTEXITCODE)" -ForegroundColor Yellow }
}

# "sc stop" only ASKS a service to stop and returns at once. Wait for it (2026-12-25, found by the
# sandbox test of Setup): the API depends on the database, so Windows refuses to stop the database
# while the API is still stopping. The database then kept running after its program files were
# deleted, and a new install before the next restart of Windows could not register it.
function Wait-ServiceStopped([string]$Name, [int]$Seconds = 90) {
  if ($DryRun) { return }
  foreach ($i in 1..$Seconds) {
    $svc = Get-Service -Name $Name -ErrorAction SilentlyContinue
    if (-not $svc -or $svc.Status -eq 'Stopped') { return }
    Start-Sleep -Seconds 1
  }
  Write-Host "WARN: $Name did not stop within $Seconds seconds. Restart Windows before installing FMS again." -ForegroundColor Yellow
}

# Stop both first, the API before the database it depends on (ignore failures - they may already be stopped).
Do-Cmd "stop $ApiService" 'sc.exe' @('stop', $ApiService) -IgnoreFail
Wait-ServiceStopped $ApiService
Do-Cmd "stop $DbService"  'sc.exe' @('stop', $DbService)  -IgnoreFail
Wait-ServiceStopped $DbService

# Remove the API service via WinSW, then the DB service via pg_ctl.
if (Test-Path $apiExe) {
  Do-Cmd "uninstall $ApiService (WinSW)" $apiExe @('uninstall') -IgnoreFail
} else {
  Do-Cmd "delete $ApiService (sc fallback)" 'sc.exe' @('delete', $ApiService) -IgnoreFail
}
Do-Cmd "unregister $DbService (PostgreSQL)" $pgctl @('unregister','-N',$DbService) -IgnoreFail

Write-Host "`nServices removed. Data directory left intact (uninstaller handles it)." -ForegroundColor Green
exit 0
