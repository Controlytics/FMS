<#
.SYNOPSIS
  Restarts the FMS API or the FMS Database Windows service. Run ONLY by the
  on-demand scheduled tasks "DigiLog Restart API" / "DigiLog Restart Database"
  (SYSTEM, scripts/register-restart-tasks.ps1), which the Services page starts
  (2026-12-04). The API cannot restart its own service: stopping it would end the
  very process doing the restart, so Windows does it from outside.
.DESCRIPTION
  Waits a few seconds first, so the API has committed the audit row and answered
  the page. Database: the API depends on it, so the API is stopped first, the
  database restarted, then the API started again. Whatever happens, the API is
  never left stopped by this script. One line per step goes to
  <DataRoot>\logs\service-restart.log (and to the task's output).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][ValidateSet('api', 'database')][string]$Service,
  [string]$DataRoot     = 'C:\ProgramData\DigiLog',
  [string]$ApiService   = 'DigiLogAPI',
  [string]$DbService    = 'DigiLogDB',
  [int]$DelaySeconds    = 3
)
$ErrorActionPreference = 'Stop'

$logFile = Join-Path (Join-Path $DataRoot 'logs') 'service-restart.log'
function Write-RestartLog([string]$Message) {
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Write-Host $line
  try {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $logFile) | Out-Null
    Add-Content -Path $logFile -Value $line -Encoding ASCII
  } catch {
    Write-Host "WARN: could not write $logFile : $($_.Exception.Message)"
  }
}

Start-Sleep -Seconds $DelaySeconds
$code = 0
try {
  if ($Service -eq 'api') {
    Write-RestartLog "Restarting $ApiService (requested from the Services page)"
    Restart-Service -Name $ApiService -Force
  } else {
    Write-RestartLog "Restarting $DbService (requested from the Services page): stopping $ApiService first, it depends on the database"
    Stop-Service -Name $ApiService -Force
    Restart-Service -Name $DbService -Force
    (Get-Service -Name $DbService).WaitForStatus('Running', [TimeSpan]::FromMinutes(2))
    Write-RestartLog "$DbService is running again"
    Start-Service -Name $ApiService
  }
  (Get-Service -Name $ApiService).WaitForStatus('Running', [TimeSpan]::FromMinutes(2))
  Write-RestartLog "Done: $ApiService is running"
} catch {
  $code = 1
  Write-RestartLog "FAILED: $($_.Exception.Message)"
}

# Never leave the API stopped (the page that asked for this restart lives in it).
if ((Get-Service -Name $ApiService -ErrorAction SilentlyContinue).Status -ne 'Running') {
  try {
    if ($Service -eq 'database' -and (Get-Service -Name $DbService -ErrorAction SilentlyContinue).Status -ne 'Running') {
      Start-Service -Name $DbService
    }
    Start-Service -Name $ApiService
    Write-RestartLog "Started $ApiService again after the failure"
  } catch {
    $code = 1
    Write-RestartLog "FAILED to start $ApiService again: $($_.Exception.Message). Start it from Windows Services (services.msc)."
  }
}
exit $code
