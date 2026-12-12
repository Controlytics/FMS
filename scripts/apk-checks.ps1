<#
.SYNOPSIS
  Checks a BUILT tablet APK is a release build fit for a tablet (INF-04 / FE-01,
  security assessment 2026-12-10). Dot-source it; used by build-apk.ps1 and
  build-site-apk.ps1.

.DESCRIPTION
  Reads the finished file, never the source, because the source can say one thing
  and the build another (a debug build is debuggable whatever the manifest says;
  capacitor.config.ts only reaches the APK through `npx cap copy`):
    - AndroidManifest.xml: not debuggable (with brief USB access `adb run-as` reads
      the signed-in session and the offline queue), allowBackup=false,
      usesCleartextTraffic=false, dataExtractionRules present;
    - res/xml/network_security_config.xml: cleartextTrafficPermitted=false;
    - assets/capacitor.config.json: no mixed content, no WebView debugging;
    - the signature verifies and is NOT the Android debug key; with
      -ExpectedSignerSha256, it is that exact key;
    - with -SiteOnlyTrust (a site APK, FE-01): the network rules trust ONE authority,
      the built-in raw/rootca, and neither Android's public authorities ("system")
      nor one a user installed on the tablet ("user").
  Returns @{ Problems = [string[]]; SignerDn; SignerSha256; RootCaFile; NscFile }.
  No problems = fit. RootCaFile / NscFile are the APK's file names of raw/rootca and
  xml/network_security_config (a release build shortens them, e.g. res/Kx.pem).
#>

function Get-FmsApkProblems {
  param(
    [Parameter(Mandatory)][string]$Apk,
    [Parameter(Mandatory)][string]$AndroidHome,
    [Parameter(Mandatory)][string]$JavaHome,
    [string]$ExpectedSignerSha256,
    [switch]$SiteOnlyTrust
  )
  $problems = New-Object System.Collections.Generic.List[string]
  $result = @{ Problems = $problems; SignerDn = $null; SignerSha256 = $null; RootCaFile = $null; NscFile = $null }
  if (-not (Test-Path -LiteralPath $Apk)) { $problems.Add("APK not found: $Apk"); return $result }
  $bt = Get-ChildItem -LiteralPath (Join-Path $AndroidHome 'build-tools') -Directory -ErrorAction SilentlyContinue |
    Where-Object { Test-Path (Join-Path $_.FullName 'aapt2.exe') } |
    Sort-Object { [version]($_.Name -replace '[^0-9.].*$', '') } | Select-Object -Last 1
  if (-not $bt) { $problems.Add("No Android build-tools with aapt2.exe under $AndroidHome"); return $result }
  $aapt2 = Join-Path $bt.FullName 'aapt2.exe'
  $apksigner = Join-Path $bt.FullName 'apksigner.bat'

  # A native tool's stderr would be a terminating error under 'Stop' (PS 5.1).
  $run = {
    param([string]$exe, [string[]]$argList)
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $o = & $exe @argList 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $prev }
    return @{ Code = $LASTEXITCODE; Text = (@($o) -join "`n") }
  }

  # --- the manifest ----------------------------------------------------------
  $m = & $run $aapt2 @('dump', 'xmltree', '--file', 'AndroidManifest.xml', $Apk)
  if ($m.Code -ne 0) { $problems.Add("aapt2 could not read the manifest: $($m.Text)") }
  else {
    $attr = { param($name) if ($m.Text -match ":$name\(0x[0-9a-f]+\)=(\S+)") { $Matches[1] } else { $null } }
    if ((& $attr 'debuggable') -eq 'true') { $problems.Add('debuggable: this is a DEBUG build (adb run-as reads the app data). Build with assembleRelease.') }
    if ((& $attr 'allowBackup') -ne 'false') { $problems.Add("allowBackup is not false (is '$(& $attr 'allowBackup')').") }
    if ((& $attr 'usesCleartextTraffic') -ne 'false') { $problems.Add("usesCleartextTraffic is not false (is '$(& $attr 'usesCleartextTraffic')').") }
    if (-not (& $attr 'dataExtractionRules')) { $problems.Add('dataExtractionRules missing (Android 12+ device-to-device transfer would copy the app data).') }
  }

  # --- the network rules -----------------------------------------------------
  # A release build shortens resource file names (res/xml/network_security_config.xml
  # becomes e.g. res/8G.xml), so the file is found through the resource table.
  $res = & $run $aapt2 @('dump', 'resources', $Apk)
  $nscFile = if ($res.Text -match 'xml/network_security_config\s*\r?\n\s*\(\)\s*\(file\)\s*(\S+)') { $Matches[1] } else { $null }
  # raw/rootca: its id (a trust anchor names it as src=@0x...) and its file.
  $caId = $null
  if ($res.Text -match 'resource (0x[0-9a-f]+) raw/rootca\s*\r?\n\s*\(\)\s*\(file\)\s*(\S+)') { $caId = $Matches[1]; $result.RootCaFile = $Matches[2] }
  $result.NscFile = $nscFile
  if (-not $nscFile) { $problems.Add("xml/network_security_config not found in the resource table: $(($res.Text -split "`n" | Select-Object -First 3) -join ' ')") }
  else {
    $n = & $run $aapt2 @('dump', 'xmltree', '--file', $nscFile, $Apk)
    if ($n.Code -ne 0) { $problems.Add("$nscFile (network_security_config) not readable: $($n.Text)") }
    else {
      # A plain (non-android:) attribute: printed `cleartextTrafficPermitted=false`. No
      # base-config `false`, or a `true` anywhere (a domain-config), = http allowed.
      if ($n.Text -notmatch 'E: base-config[^\n]*\n\s+A: cleartextTrafficPermitted(\(0x[0-9a-f]+\))?=false' -or
          $n.Text -match 'cleartextTrafficPermitted(\(0x[0-9a-f]+\))?=true') { $problems.Add('network_security_config.xml permits cleartext (http).') }
      if ($SiteOnlyTrust) {
        # Exactly one trust list holding exactly one entry, the built-in raw/rootca: no
        # "system", no "user", no domain-config or debug-overrides with anchors of its own.
        $srcs = @([regex]::Matches($n.Text, 'A: src(?:\(0x[0-9a-f]+\))?=(\S+)') | ForEach-Object { $_.Groups[1].Value })
        if ($srcs -contains '"system"') { $problems.Add('Site APK: trusts Android''s public authorities ("system"); it must trust only the site''s own.') }
        if ($srcs -contains '"user"') { $problems.Add('Site APK: trusts authorities a user installs on the tablet ("user"); it must trust only the site''s own.') }
        $lists = [regex]::Matches($n.Text, 'E: trust-anchors').Count
        if (-not $caId) { $problems.Add('Site APK: raw/rootca not found in the resource table.') }
        elseif ($lists -ne 1 -or $srcs.Count -ne 1 -or $srcs[0] -ne "@$caId") {
          $problems.Add("Site APK: the network rules must trust exactly one authority, raw/rootca (@$caId); found $lists trust list(s) naming: $($srcs -join ', ').")
        }
      }
    }
  }

  # --- the app's own settings ------------------------------------------------
  try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $Apk).Path)
    try {
      $e = $zip.GetEntry('assets/capacitor.config.json')
      if (-not $e) { $problems.Add('assets/capacitor.config.json missing (was `npx cap copy android` run?).') }
      else {
        $r = New-Object System.IO.StreamReader($e.Open())
        try { $cfg = $r.ReadToEnd() | ConvertFrom-Json } finally { $r.Dispose() }
        if ($cfg.android.allowMixedContent -eq $true) { $problems.Add('capacitor.config.json: allowMixedContent is true.') }
        if ($cfg.android.webContentsDebuggingEnabled -eq $true) { $problems.Add('capacitor.config.json: WebView debugging is ON (FMS_WEBVIEW_DEBUG was set for `cap copy`).') }
      }
      # G-06 (security audit 2026-12-10): no source map in the web app (the original source, comments included).
      $maps = @($zip.Entries | Where-Object { $_.FullName -like 'assets/public/*' -and $_.FullName -match '\.map$' })
      if ($maps.Count -gt 0) {
        $problems.Add("$($maps.Count) source map(s) in the web app, e.g. $($maps[0].FullName): rebuild the web app (vite build) before ``cap copy``.")
      }
    } finally { $zip.Dispose() }
  } catch { $problems.Add("The APK is not a readable zip: $($_.Exception.Message)") }

  # --- the signature ---------------------------------------------------------
  $oldJava = $env:JAVA_HOME; $oldPath = $env:PATH
  $env:JAVA_HOME = $JavaHome; $env:PATH = "$JavaHome\bin;$env:PATH"
  try { $s = & $run $apksigner @('verify', '--print-certs', $Apk) } finally { $env:JAVA_HOME = $oldJava; $env:PATH = $oldPath }
  if ($s.Code -ne 0) { $problems.Add("The signature does not verify: $($s.Text)") }
  else {
    if ($s.Text -match 'Signer #1 certificate DN: (.+)') { $result.SignerDn = $Matches[1].Trim() }
    if ($s.Text -match 'Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})') { $result.SignerSha256 = $Matches[1] }
    if ($s.Text -match 'Signer #2') { $problems.Add('More than one signer.') }
    if (-not $result.SignerSha256) { $problems.Add("No signer found: $($s.Text)") }
    elseif ($result.SignerDn -match 'CN=Android Debug') { $problems.Add('Signed with the Android DEBUG key, not the FMS release key.') }
    elseif ($ExpectedSignerSha256 -and $result.SignerSha256 -ne $ExpectedSignerSha256.ToLower()) {
      $problems.Add("Signed with key $($result.SignerSha256), expected $($ExpectedSignerSha256.ToLower()): it will not install as an update.")
    }
  }
  return $result
}
