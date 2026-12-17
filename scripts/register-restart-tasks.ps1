<#
.SYNOPSIS
  Registers the two ON-DEMAND scheduled tasks behind the Restart buttons of the
  Services page (2026-12-04): "DigiLog Restart API" and "DigiLog Restart Database".
  Called by install.ps1 (fresh) AND upgrade.ps1 (the installer's upgrade path
  never runs install.ps1), like register-backup-task.ps1.
.DESCRIPTION
  No trigger: they run only when started (the API starts them with schtasks /Run;
  the page asks for a reason and the Super Admin's password first, audited).
  They run restart-fms-service.ps1 as SYSTEM, outside the API process, which is
  why the API can restart itself and the database it depends on.
  Idempotent (-Force replaces the definition). NON-FATAL: without them FMS runs
  and the Restart buttons answer "not available"; it says so loudly.

  2026-12-17 (DECISIONS #91): also "DigiLog Restore Database", the on-demand task
  behind restoring a backup over 100 MB from the Backup page. It runs
  restore-database.ps1 -FromApp as SYSTEM, with NO time limit (a one-year restore
  takes over an hour; a limit would stop it half-way with the application Disabled)
  and -NonInteractive (any question it might ask fails at once instead of waiting).
#>
[CmdletBinding()]
param(
  [string]$InstallDir = 'C:\Program Files\DigiLog',
  [string]$DataRoot   = 'C:\ProgramData\DigiLog',
  [switch]$DryRun
)

$script    = Join-Path $InstallDir 'scripts\restart-fms-service.ps1'
$taskNames = @('DigiLog Restart API', 'DigiLog Restart Database')
$targets   = @{ 'DigiLog Restart API' = 'api'; 'DigiLog Restart Database' = 'database' }

$failed = @()
foreach ($taskName in $taskNames) {
  $taskArgs = "-NoProfile -ExecutionPolicy Bypass -File `"$script`" -Service $($targets[$taskName]) -DataRoot `"$DataRoot`""
  if ($DryRun) {
    Write-Host "[dry-run] register on-demand task '$taskName' (SYSTEM): powershell.exe $taskArgs" -ForegroundColor Yellow
    continue
  }
  try {
    $action    = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $taskArgs
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
    Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings `
      -Description 'FMS: started only from the Services page (Restart). Do not run by hand.' -Force -ErrorAction Stop | Out-Null
  } catch {
    Write-Host "WARN: could not register '$taskName': $($_.Exception.Message)" -ForegroundColor Yellow
  }
  # Verify by READ-BACK, not by the cmdlet's own return.
  if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Write-Host "==> Registered '$taskName' (on demand, for the Services page)" -ForegroundColor Cyan
  } else {
    $failed += $taskName
  }
}

# The large-backup restore (2026-12-17): no trigger, no time limit, never two at once.
$restoreTask = 'DigiLog Restore Database'
$restoreScript = Join-Path $InstallDir 'scripts\restore-database.ps1'
$restoreArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$restoreScript`" -FromApp -InstallDir `"$InstallDir`" -DataRoot `"$DataRoot`""
if ($DryRun) {
  Write-Host "[dry-run] register on-demand task '$restoreTask' (SYSTEM, no time limit): powershell.exe $restoreArgs" -ForegroundColor Yellow
} else {
  try {
    $action    = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $restoreArgs
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    # ExecutionTimeLimit 0 = no limit (PT0S).
    $settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
    Register-ScheduledTask -TaskName $restoreTask -Action $action -Principal $principal -Settings $settings `
      -Description 'FMS: started only from the Backup page (restore of a backup over 100 MB). Do not run by hand.' -Force -ErrorAction Stop | Out-Null
  } catch {
    Write-Host "WARN: could not register '$restoreTask': $($_.Exception.Message)" -ForegroundColor Yellow
  }
  if (Get-ScheduledTask -TaskName $restoreTask -ErrorAction SilentlyContinue) {
    Write-Host "==> Registered '$restoreTask' (on demand, for the Backup page)" -ForegroundColor Cyan
  } else {
    $failed += $restoreTask
  }
}

if ($failed.Count -gt 0) {
  Write-Host "WARN: not registered: $($failed -join ', '). FMS runs, but the Services page cannot restart" -ForegroundColor Yellow
  Write-Host "      the API / database (restart them from Windows Services, services.msc), and a backup over" -ForegroundColor Yellow
  Write-Host "      100 MB is restored on the server with restore-database.ps1 (Start menu)." -ForegroundColor Yellow
}
exit 0
