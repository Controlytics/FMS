<#
.SYNOPSIS
  Build the general tablet app, DigiLog-FilterOps.apk, as a RELEASE build signed
  with the FMS release key, and check the finished file (INF-04 / FE-01, security
  assessment 2026-12-10).

.DESCRIPTION
  Until 2026-12-10 every APK was a DEBUG build signed with this PC's Android debug
  key: debuggable, so with brief USB access `adb run-as` read the signed-in session
  and the offline queue; backup allowed; plain http allowed.

  This script:
    1. refuses a baked server address (apps/web/.env.production VITE_API_URL must be
       blank: a baked address skips the Server Address screen on a fresh install);
    2. builds the web app (vite build) and copies it into the Android project
       (npx cap copy android) with WebView debugging OFF;
    3. builds with Gradle `assembleRelease` OUTSIDE the repo (OneDrive locks the
       folders Gradle creates, 2026-12-02); the release key is read from
       %USERPROFILE%\fms-signing\fms-release.properties (or FMS_SIGNING_PROPERTIES),
       see apps/android/android/app/build.gradle;
    4. checks the BUILT file (scripts/apk-checks.ps1): not debuggable, no backup, no
       http, no WebView debugging, signed with the release key, not the debug key;
    5. copies it to -OutFile (default: DigiLog-FilterOps.apk at the repo root) and
       prints its SHA-256 and the signing key's SHA-256.

  The FIRST release-signed APK cannot install over an app signed with the debug key.
  Each tablet: let it show "Data Synced", uninstall the app, install this APK, and
  enter the Server Address again. Unsynced offline work is lost by the uninstall.
  Later APKs signed with the same release key install as normal updates.

  Keep a backup of the whole %USERPROFILE%\fms-signing folder (key + password). Lose
  it and no installed tablet can ever be updated again.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build-apk.ps1
#>
[CmdletBinding()]
param(
  [string]$OutFile,
  [string]$JavaHome = $env:JAVA_HOME,
  [string]$AndroidHome = $env:ANDROID_HOME,
  # The web app in apps/web/dist is already built from the current code.
  [switch]$SkipWebBuild
)

$ErrorActionPreference = 'Stop'
$repoRoot   = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'apk-checks.ps1')
. (Join-Path $PSScriptRoot 'checksum-file.ps1')
$webDir     = Join-Path $repoRoot 'apps\web'
$capDir     = Join-Path $repoRoot 'apps\android'
$androidDir = Join-Path $capDir 'android'
if (-not $OutFile) { $OutFile = Join-Path $repoRoot 'DigiLog-FilterOps.apk' }
# Same reason as build-site-apk.ps1: build outside OneDrive.
$buildRoot  = Join-Path $env:LOCALAPPDATA 'DigiLog-apk-build'
$initScript = Join-Path $buildRoot 'outside-repo.init.gradle'
$builtApk   = Join-Path $buildRoot 'out\_app\outputs\apk\release\app-release.apk'

function Fail($msg) { throw $msg }

if (-not $JavaHome -or -not (Test-Path $JavaHome)) { Fail 'JAVA_HOME is not set (JDK 21). Pass -JavaHome.' }
if (-not $AndroidHome -or -not (Test-Path $AndroidHome)) { Fail 'ANDROID_HOME is not set (Android SDK). Pass -AndroidHome.' }
$signing = if ($env:FMS_SIGNING_PROPERTIES) { $env:FMS_SIGNING_PROPERTIES } else { Join-Path $env:USERPROFILE 'fms-signing\fms-release.properties' }
if (-not (Test-Path -LiteralPath $signing)) {
  Fail ("The FMS release signing key is not on this PC ($signing). Restore the fms-signing folder from its backup. " +
        'Never make a new key while tablets run the app: they could not be updated.')
}

# --- 0. no site's trust settings left behind -----------------------------------
# A site build (build-site-apk.ps1) swaps the site's authority and the site-only network
# rules into the Android project and puts them back in `finally`. A site build killed
# mid-Gradle leaves them in place, and this APK (shipped in Setup.exe to EVERY customer)
# would trust only that one site.
$rawRel  = 'apps/android/android/app/src/main/res/raw/rootca.pem'
$nscFile = Join-Path $repoRoot 'apps\android\android\app\src\main\res\xml\network_security_config.xml'
$siteNsc = Join-Path $repoRoot 'apps\android\site-apk\network_security_config.xml'
& git -C $repoRoot diff --quiet -- $rawRel
if ($LASTEXITCODE -ne 0) { Fail "$rawRel is not the repo's placeholder (a site build may have died). Restore it with: git checkout -- $rawRel" }
if ((Test-Path -LiteralPath $siteNsc) -and
    ((Get-FileHash -LiteralPath $nscFile -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $siteNsc -Algorithm SHA256).Hash)) {
  Fail "$nscFile holds the SITE APK network rules (a site build may have died). Restore it with: git checkout -- apps/android/android/app/src/main/res/xml/network_security_config.xml"
}

# --- 1. no baked server address -----------------------------------------------
$envProd = Join-Path $webDir '.env.production'
if (Test-Path $envProd) {
  $baked = Select-String -LiteralPath $envProd -Pattern '^\s*VITE_API_URL\s*=\s*(\S+)' | Select-Object -First 1
  if ($baked) { Fail "apps/web/.env.production sets VITE_API_URL. Leave it blank: a baked address skips the Server Address screen on a fresh install." }
}

# --- 2. web app into the Android project --------------------------------------
Remove-Item Env:FMS_WEBVIEW_DEBUG -ErrorAction SilentlyContinue
function Invoke-Step([string]$what, [string]$dir, [scriptblock]$cmd) {
  Write-Host "==> $what" -ForegroundColor Cyan
  Push-Location $dir
  try { & $cmd; if ($LASTEXITCODE -ne 0) { Fail "$what failed (exit $LASTEXITCODE)." } } finally { Pop-Location }
}
if (-not $SkipWebBuild) { Invoke-Step 'Building the web app (vite build)' $webDir { & npx.cmd vite build } }
Invoke-Step 'Copying it into the Android project (cap copy)' $capDir { & npx.cmd cap copy android }

# --- 3. release build, outside the repo ---------------------------------------
Write-Host '==> Building the release APK (Gradle)' -ForegroundColor Cyan
$env:JAVA_HOME = $JavaHome
$env:ANDROID_HOME = $AndroidHome
$env:PATH = "$JavaHome\bin;$env:PATH"
if (Test-Path $buildRoot) {
  # \\?\ : Gradle's output runs past 260 characters, which Remove-Item (PS 5.1) cannot delete.
  & cmd.exe /d /c "rd /s /q `"\\?\$buildRoot`""
  if (Test-Path $buildRoot) { Fail "Could not empty $buildRoot (is Android Studio or a Gradle process using it?)." }
}
New-Item -ItemType Directory -Force -Path $buildRoot | Out-Null
$outRoot = (Join-Path $buildRoot 'out') -replace '\\', '/'
[System.IO.File]::WriteAllLines($initScript, @(
  '// Written by scripts/build-apk.ps1: every project builds outside the OneDrive repo.'
  "def buildRoot = new File('$outRoot')"
  'allprojects { p ->'
  "    def name = p.path == ':' ? '_root' : p.path.replace(':', '_')"
  '    p.layout.buildDirectory.set(new File(buildRoot, name))'
  '}'
))
Push-Location $androidDir
try {
  & .\gradlew.bat --stop | Out-Null
  & .\gradlew.bat --init-script $initScript --project-cache-dir (Join-Path $buildRoot 'project-cache') assembleRelease --no-daemon
  if ($LASTEXITCODE -ne 0) { Fail "Gradle build failed (exit $LASTEXITCODE)." }
} finally { Pop-Location }
if (-not (Test-Path $builtApk)) { Fail "Gradle reported success but $builtApk is missing (unsigned? see app/build.gradle)." }

# --- 4. check the finished file -----------------------------------------------
Write-Host '==> Checking the APK' -ForegroundColor Cyan
$check = Get-FmsApkProblems -Apk $builtApk -AndroidHome $AndroidHome -JavaHome $JavaHome
if ($check.Problems.Count -gt 0) { Fail ("The built APK is not fit for a tablet:`n  - " + ($check.Problems -join "`n  - ")) }
Write-Host '  release build, no backup, https only, no WebView debugging, release key - OK'

# --- 5. publish ----------------------------------------------------------------
Copy-Item -LiteralPath $builtApk -Destination $OutFile -Force
# INF-05: the check code goes beside the APK (<apk>.sha256); send it separately from the file.
$sum = Write-DigilogChecksumFile -Path $OutFile
$sha = $sum.Hash
Write-Host "==> APK: $OutFile" -ForegroundColor Green
Write-Host "  APK SHA-256      : $sha"
Write-Host "  Check code file  : $($sum.File) (send it separately; check with Get-FileHash <apk> -Algorithm SHA256)"
Write-Host "  Signed by        : $($check.SignerDn)"
Write-Host "  Signing key SHA-256: $($check.SignerSha256)"
Write-Host '  First release APK on a tablet that has the debug-signed app: sync, uninstall, install, enter the Server Address.' -ForegroundColor Yellow
