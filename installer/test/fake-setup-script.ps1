<#
  Stand-in for install.ps1 / upgrade.ps1, run by run-setup-script-harness.iss.
  Prints the kinds of output the real scripts print (Write-Host, a native
  program's stdout and stderr), records the secret it received in a file the
  test reads (so the secret itself is never printed), then exits per -Mode.
#>
param(
  [ValidateSet('ok', 'warn', 'note', 'longwarn', 'fail', 'orphan')] [string]$Mode = 'ok',
  [Parameter(Mandatory)] [string]$DataRoot
)

Write-Host "==> harness step one ($Mode)" -ForegroundColor Cyan
cmd /c "echo harness-native-stdout & echo harness-native-stderr 1>&2"
$secret = $env:FMS_SETUP_ADMIN_PASSWORD
Set-Content -Path (Join-Path $DataRoot 'received-secret.txt') -Value "$secret" -Encoding ascii -NoNewline
Write-Host "secret received: $($secret.Length) characters"
# 2026-12-04: further secrets queued with AddSetupScriptSecret; an empty one must be absent.
Set-Content -Path (Join-Path $DataRoot 'received-secret2.txt') -Value "$env:FMS_SETUP_DB_APP_PASSWORD" -Encoding ascii -NoNewline
Set-Content -Path (Join-Path $DataRoot 'received-empty-defined.txt') -Value "$(Test-Path Env:FMS_SETUP_HARNESS_EMPTY)" -Encoding ascii -NoNewline
Set-Content -Path (Join-Path $DataRoot 'noninteractive.txt') -Value "$([Environment]::GetCommandLineArgs() -contains '-NonInteractive')" -Encoding ascii -NoNewline

# NOTE: (2026-12-04) = what the operator must do after a finished install; never a problem.
if ($Mode -eq 'warn') { Write-Host "WARN: harness warning line" -ForegroundColor Yellow; Write-Host "NOTE: harness note beside a warning"; exit 0 }
if ($Mode -eq 'note') { Write-Host "NOTE: harness note line" -ForegroundColor Green; exit 0 }
# A refused certificate: set-certificate.ps1's own FAILED: lines first (more than the
# six problem lines), then a WARN longer than a problem line may be, then its next step.
if ($Mode -eq 'longwarn') {
  1..7 | ForEach-Object { Write-Host "FAILED: harness inner step $_" -ForegroundColor Red }
  Write-Host ("WARN: harness long warning " + ('x' * 400) + " END-OF-LONG-WARNING") -ForegroundColor Yellow
  Write-Host "WARN: harness next step line" -ForegroundColor Yellow
  exit 0
}
if ($Mode -eq 'orphan') {
  # What a failure after `pg_ctl start` looks like: postgres (via cmd) inherits
  # every inheritable handle of this process - Setup's output pipe included -
  # even though its own stdout goes to a log file, and outlives the script.
  # Setup must still finish when this script exits, not when that process does.
  cmd /c "start /b ping -n 45 127.0.0.1 > nul"
  Write-Host "FATAL: harness failure with a process left running" -ForegroundColor Red
  exit 3
}
if ($Mode -eq 'fail') {
  Write-Host "FAILED: harness step two (exit 1)" -ForegroundColor Red
  Write-Host "FATAL: harness failure line" -ForegroundColor Red
  exit 3
}
Write-Host "harness finished"
exit 0
