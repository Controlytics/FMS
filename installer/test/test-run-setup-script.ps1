<#
.SYNOPSIS
  Proves installer\run-setup-script.iss (how FMS Setup runs install.ps1 /
  upgrade.ps1) without installing FMS: no admin, no services, no ProgramData.

.DESCRIPTION
  1. Compiles installer\DigiLog.iss against a dummy staging folder (catches any
     [Code] error in seconds instead of at the end of a 20-minute build).
  2. Compiles run-setup-script-harness.iss with a fake password and runs it
     silently three times (fake-setup-script.ps1 -Mode fail / warn / ok), checking:
       - Setup's exit code: 10 when the script fails, 0 otherwise;
       - the install-*.log holds the script's Write-Host lines AND a native
         program's stdout and stderr, plus the exit code;
       - the password reached the script (environment variable) and appears in
         neither that log nor Setup's own log; the same for a second secret queued
         with AddSetupScriptSecret (2026-12-04), an empty one is not set, all are
         cleared after the run, and powershell.exe runs -NonInteractive.
     and a fourth time (-Mode orphan) to record a CONSTRAINT: Setup waits for every
     process still holding its output pipe, so no script it runs may leave one
     running (provision-db.ps1: test-provision-db-pipe.ps1).
  Exit 0 = all checks passed. Takes about a minute (the orphan case waits 45 s).

.PARAMETER Iscc  ISCC.exe (Inno Setup 6.3 or newer - ExecAndLogOutput).
#>
[CmdletBinding()]
param(
  [string]$Iscc = 'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
  [string]$WorkDir = (Join-Path $env:TEMP "fms-run-setup-script-test-$(Get-Date -Format 'yyyyMMdd-HHmmss')")
)

$here = $PSScriptRoot
$failures = New-Object System.Collections.Generic.List[string]
function Check([bool]$ok, [string]$what) {
  if ($ok) { Write-Host "  PASS  $what" -ForegroundColor Green }
  else     { Write-Host "  FAIL  $what" -ForegroundColor Red; $failures.Add($what) }
}

if (-not (Test-Path $Iscc)) { Write-Host "FAILED: ISCC not found at $Iscc" -ForegroundColor Red; exit 1 }
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
Write-Host "Work folder: $WorkDir"

# 1. DigiLog.iss compiles (dummy payload: one small file per staged folder).
Write-Host "==> Compile installer\DigiLog.iss against a dummy stage" -ForegroundColor Cyan
$stage = Join-Path $WorkDir 'stage'
foreach ($d in 'prereq','pgsql','runtime','service','openssl','scripts','tablet') { New-Item -ItemType Directory -Force -Path (Join-Path $stage $d) | Out-Null }
Set-Content (Join-Path $stage 'prereq\VC_redist.x64.exe') 'dummy' -Encoding ascii
foreach ($d in 'pgsql','runtime','service','openssl','scripts','tablet') { Set-Content (Join-Path $stage "$d\placeholder.txt") 'dummy' -Encoding ascii }
& $Iscc /Q "/DStageDir=$stage" '/DAppVersion=0.0.1' "/DOutputDir=$(Join-Path $WorkDir 'digilog-out')" (Join-Path (Split-Path $here -Parent) 'DigiLog.iss')
Check ($LASTEXITCODE -eq 0) 'DigiLog.iss compiles'

# 2. The harness. The secret has the characters that broke the old command line
#    (a double quote cannot be compiled into a Pascal literal; & % ^ $ ! < > | can).
$secret = 'Hx7&9%x^$!<>|Qz'
# A database password as a person types it: URL characters (2026-12-04).
$secret2 = 'Db@pp:/#%?x1;Z'
Write-Host "==> Compile the harness" -ForegroundColor Cyan
$hOut = Join-Path $WorkDir 'harness-out'
& $Iscc /Q "/DTestSecret=$secret" "/DTestSecret2=$secret2" "/DOutDir=$hOut" (Join-Path $here 'run-setup-script-harness.iss')
Check ($LASTEXITCODE -eq 0) 'harness compiles'
$harness = Join-Path $hOut 'run-setup-script-harness.exe'
if (-not (Test-Path $harness)) { Write-Host "FAILED: no harness exe" -ForegroundColor Red; exit 1 }

foreach ($case in @(
    @{ Mode = 'fail'; Exit = 10; Lines = @('==> harness step one (fail)', 'harness-native-stdout', 'harness-native-stderr', 'FATAL: harness failure line', 'Exit code: 3', ' - FAILED') },
    @{ Mode = 'warn'; Exit = 0;  Lines = @('WARN: harness warning line', 'harness-native-stderr', 'Exit code: 0', ' - OK')
       SetupLines = @('finished with warnings:', 'WARN: harness warning line', 'Please note:', 'harness note beside a warning') },
    # NOTE: lines (2026-12-04): an information box after a finished run, never a problem.
    @{ Mode = 'note'; Exit = 0;  Lines = @('NOTE: harness note line', 'Exit code: 0', ' - OK')
       SetupLines = @('run finished.', 'Please note:', 'harness note line'); NotSetupLines = @('finished with warnings', 'did NOT finish') },
    # Warnings are collected past the six problem lines and kept up to 700 characters.
    @{ Mode = 'longwarn'; Exit = 0; Lines = @('END-OF-LONG-WARNING', 'Exit code: 0', ' - OK')
       SetupLines = @('finished with warnings:', 'END-OF-LONG-WARNING', 'WARN: harness next step line') },
    @{ Mode = 'ok';   Exit = 0;  Lines = @('harness finished', 'harness-native-stdout', 'Exit code: 0', ' - OK') },
    # CONSTRAINT, not a feature: a process left running that holds Setup's output
    # pipe (as the postmaster does after `pg_ctl start`) keeps Setup waiting until it
    # exits - measured 46 s for a 45 s process on 2026-10-23. So no script Setup runs
    # may leave one behind; test-provision-db-pipe.ps1 holds provision-db.ps1 to that.
    # If this check ever fails, Inno stopped waiting - harmless, update the comment.
    @{ Mode = 'orphan'; Exit = 10; MinSeconds = 40; Lines = @('FATAL: harness failure with a process left running', 'Exit code: 3') })) {
  $m = $case.Mode
  Write-Host "==> Run the harness, mode $m" -ForegroundColor Cyan
  $dir = Join-Path $WorkDir "run-$m"; $data = Join-Path $dir 'data'; $setupLog = Join-Path $dir 'setup.log'
  # Setup cannot create its /LOG file in a missing folder (it exits 1, "failed to initialize").
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process -FilePath $harness -Wait -PassThru -ArgumentList @(
         '/VERYSILENT', '/SUPPRESSMSGBOXES', "/LOG=`"$setupLog`"", "/DIR=`"$dir\app`"", "/DataRoot=`"$data`"", "/Mode=$m")
  $sw.Stop()
  Check ($p.ExitCode -eq $case.Exit) "mode $m`: Setup exit code $($p.ExitCode) (expected $($case.Exit))"
  if ($case.MinSeconds) { Check ($sw.Elapsed.TotalSeconds -ge $case.MinSeconds) ("mode $m`: Setup waited {0:N1} s for the process holding its pipe (constraint: >= $($case.MinSeconds) s)" -f $sw.Elapsed.TotalSeconds) }
  $log = Get-ChildItem (Join-Path $data 'logs') -Filter 'install-*.log' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1
  Check ($null -ne $log) "mode $m`: an install-*.log was written in data\logs"
  if (-not $log) { continue }
  $text = Get-Content $log.FullName -Raw
  foreach ($l in $case.Lines) { Check ($text.Contains($l)) "mode $m`: log contains '$l'" }
  Check (-not $text.Contains($secret)) "mode $m`: password absent from the install log"
  Check (-not $text.Contains($secret2)) "mode $m`: second secret absent from the install log"
  Check ($text.Contains('not recorded: FMS_SETUP_DB_APP_PASSWORD)')) "mode $m`: the install log names the second secret (name only)"
  Check ($text.Contains('-NonInteractive')) "mode $m`: the script runs with -NonInteractive"
  $setupText = if (Test-Path $setupLog) { Get-Content $setupLog -Raw } else { '' }
  Check ($setupText.Length -gt 0) "mode $m`: Setup's own log was written"
  Check (-not $setupText.Contains($secret)) "mode $m`: password absent from Setup's own log"
  Check (-not $setupText.Contains($secret2)) "mode $m`: second secret absent from Setup's own log"
  Check ($setupText.Contains('harness: every secret cleared after the run')) "mode $m`: every secret cleared from Setup's environment after the run"
  foreach ($l in @($case.SetupLines)) { if ($l) { Check ($setupText.Contains($l)) "mode $m`: Setup's message box says '$l'" } }
  foreach ($l in @($case.NotSetupLines)) { if ($l) { Check (-not $setupText.Contains($l)) "mode $m`: Setup's log does not say '$l'" } }
  $received = Get-Content (Join-Path $data 'received-secret.txt') -Raw -ErrorAction SilentlyContinue
  Check ($received -eq $secret) "mode $m`: the script received the exact password through the environment"
  $received2 = Get-Content (Join-Path $data 'received-secret2.txt') -Raw -ErrorAction SilentlyContinue
  Check ($received2 -eq $secret2) "mode $m`: the script received the exact second secret"
  Check ((Get-Content (Join-Path $data 'received-empty-defined.txt') -Raw -ErrorAction SilentlyContinue) -eq 'False') "mode $m`: an empty secret is not set at all"
  Check ((Get-Content (Join-Path $data 'noninteractive.txt') -Raw -ErrorAction SilentlyContinue) -eq 'True') "mode $m`: powershell.exe was started with -NonInteractive"
}

# 3. Setup's input rules (installer\setup-rules.iss) against install.ps1's own
#    (scripts\address-config.ps1), 2026-12-04. A name Setup's page accepts but
#    install.ps1 refuses would stop the install with FATAL after every page was done.
Write-Host "==> Setup's input rules against install.ps1's" -ForegroundColor Cyan
$rOut = Join-Path $WorkDir 'rules-out'
& $Iscc /Q "/DOutDir=$rOut" (Join-Path $here 'setup-rules-harness.iss')
Check ($LASTEXITCODE -eq 0) 'rules harness compiles'
. (Join-Path (Split-Path (Split-Path $here -Parent) -Parent) 'scripts\address-config.ps1')
$long63 = 'a' * 63; $long64 = 'a' * 64
# setup = what Setup's page must answer; joined = what install.ps1 -ServerNames gets.
$names = @(
  @{ v = 'fms.company.local'; setup = 'ok'; joined = 'fms.company.local' },
  @{ v = 'FMS.Company.Local'; setup = 'ok'; joined = 'fms.company.local' },
  @{ v = 'fms'; setup = 'ok'; joined = 'fms' },
  @{ v = '192.168.1.20'; setup = 'ok'; joined = '192.168.1.20' },
  @{ v = '10.0.0.1, fms.company.local'; setup = 'ok'; joined = '10.0.0.1,fms.company.local' },
  @{ v = ' a.b;c  d,,'; setup = 'ok'; joined = 'a.b,c,d' },
  @{ v = '   '; setup = 'ok'; joined = '' },
  @{ v = '01.1.1.1'; setup = 'ok'; joined = '01.1.1.1' },
  @{ v = '1.2.3.a'; setup = 'ok'; joined = '1.2.3.a' },
  @{ v = "$long63.local"; setup = 'ok'; joined = "$long63.local" },
  @{ v = '010.1.1.1'; setup = 'bad' }, @{ v = '256.1.1.1'; setup = 'bad' }, @{ v = '1.2.3'; setup = 'bad' },
  @{ v = '1.2.3.4.5'; setup = 'bad' }, @{ v = '123'; setup = 'bad' }, @{ v = '-fms.local'; setup = 'bad' },
  @{ v = 'fms-.local'; setup = 'bad' }, @{ v = 'fms..local'; setup = 'bad' }, @{ v = '.fms'; setup = 'bad' },
  @{ v = 'fms.'; setup = 'bad' }, @{ v = 'localhost'; setup = 'bad' }, @{ v = '127.0.0.1'; setup = 'bad' },
  @{ v = '*.company.local'; setup = 'bad' }, @{ v = 'https://fms.company.local'; setup = 'bad' },
  @{ v = 'fms.company.local:3000'; setup = 'bad' }, @{ v = 'fms_1.local'; setup = 'bad' },
  @{ v = "$long64.local"; setup = 'bad' }, @{ v = 'fe80::1'; setup = 'bad' }, @{ v = 'fms.local, 999.1.1.1'; setup = 'bad' })
$keyPem = Join-Path $WorkDir 'bundle-with-key.pem'; $keyDer = Join-Path $WorkDir 'cert.der'
Set-Content $keyPem "-----BEGIN CERTIFICATE-----`nAAAA`n-----END CERTIFICATE-----`n-----BEGIN ENCRYPTED PRIVATE KEY-----`nAAAA`n-----END ENCRYPTED PRIVATE KEY-----" -Encoding ascii
[IO.File]::WriteAllBytes($keyDer, [byte[]](0x30, 0x82, 0x01, 0x0a, 0x02, 0x82, 0x00, 0xff, 0x00))
# INF-01(c): Setup's "was FMS installed here?" (FmsInstallRecordedFor) against the
# scripts' (secure-paths.ps1 Test-DigilogInstallRecord), for the real data root and two
# others. Both read the same registry keys, so they must agree on THIS computer,
# whatever it holds.
. (Join-Path (Split-Path (Split-Path $here -Parent) -Parent) 'scripts\secure-paths.ps1')
$recordRoots = @('C:\ProgramData\DigiLog', 'C:\ProgramData\DigiLog\', (Join-Path $WorkDir 'not-a-data-root'))
$inFile = Join-Path $WorkDir 'rules-in.txt'; $outFile = Join-Path $WorkDir 'rules-answers.txt'
Remove-Item $outFile -ErrorAction SilentlyContinue
Set-Content $inFile -Encoding ascii -Value (@($names | ForEach-Object { "names`t$($_.v)" }) + "key`t$keyPem" + "key`t$keyDer" + @($recordRoots | ForEach-Object { "record`t$_" }))
$null = Start-Process -FilePath (Join-Path $rOut 'setup-rules-harness.exe') -Wait -PassThru -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', "/In=`"$inFile`"", "/Out=`"$outFile`"")
$answers = @(Get-Content $outFile -ErrorAction SilentlyContinue)
Check ($answers.Count -eq ($names.Count + 2 + $recordRoots.Count)) "rules harness answered every line ($($answers.Count) of $($names.Count + 2 + $recordRoots.Count))"
for ($i = 0; $i -lt $names.Count; $i++) {
  $n = $names[$i]; $a = "$($answers[$i])" -split "`t"
  $setupOk = ($a.Count -ge 3) -and ($a[2] -eq '')
  Check ($setupOk -eq ($n.setup -eq 'ok')) "Setup's page answers '$($n.v)': $(if ($setupOk) { 'accepted' } else { 'refused (' + $a[2] + ')' }) (expected $($n.setup))"
  if ($setupOk) {
    $joined = if ($a.Count -ge 4) { $a[3] } else { '' }
    Check ($joined -eq $n.joined) "Setup passes '$($n.v)' to install.ps1 as '$joined' (expected '$($n.joined)')"
    foreach ($one in @($joined -split ',' | Where-Object { $_ })) {
      $p = Get-DigilogServerNameProblem $one
      Check ($p -eq '' -and (ConvertTo-DigilogHost $one) -eq $one) "install.ps1 accepts '$one' as Setup gives it$(if ($p) { ': ' + $p })"
    }
  }
}
Check ("$($answers[$names.Count])".EndsWith("`tTrue")) 'a PEM bundle with its key: the key box may stay empty'
Check ("$($answers[$names.Count + 1])".EndsWith("`tFalse")) 'a DER certificate holds no key: the key box must be filled'
for ($i = 0; $i -lt $recordRoots.Count; $i++) {
  $a = "$($answers[$names.Count + 2 + $i])" -split "`t"
  $ps = Test-DigilogInstallRecord -DataRoot $recordRoots[$i]
  Check (($a.Count -ge 3) -and ($a[2] -eq "$ps")) "install record for '$($recordRoots[$i])': Setup says $(if ($a.Count -ge 3) { $a[2] } else { '(no answer)' }), the scripts say $ps"
}

Write-Host ""
if ($failures.Count -gt 0) { Write-Host "$($failures.Count) check(s) FAILED" -ForegroundColor Red; exit 1 }
Write-Host "All checks passed. (Work folder kept: $WorkDir)" -ForegroundColor Green
exit 0
