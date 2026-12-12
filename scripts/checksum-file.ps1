<#
.SYNOPSIS
  Writes the SHA-256 "check code" of a finished build file next to it, as <file>.sha256.
.DESCRIPTION
  INF-05 (security audit 2026-12-10; operator 2026-12-11 "Yes, free fix now"): Setup.exe is not
  code-signed, and nothing let the person installing tell the real Setup.exe or APK from one changed
  on the way. Every build now writes <file>.sha256 beside its output (build-installer.ps1 after the
  optional signing, build-apk.ps1, build-site-apk.ps1). Send the code SEPARATELY from the file (for
  example in your own e-mail). The person installing compares it with:
      Get-FileHash .\FMS-Setup-<version>.exe -Algorithm SHA256
  Same code = the file is the one that was built. Different = do not install it.
  The file uses the sha256sum format ("<64 hex>  <file name>"), so `sha256sum -c` reads it too.
  A code-signing certificate (the build's -Sign) is the operator's decision for later.
#>

function Write-DigilogChecksumFile {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$Path)
  $item = Get-Item -LiteralPath $Path -ErrorAction Stop
  if ($item.PSIsContainer) { throw "Not a file: $Path" }
  $hash = (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  $out = "$($item.FullName).sha256"
  [System.IO.File]::WriteAllText($out, "$hash  $($item.Name)`n", (New-Object System.Text.UTF8Encoding($false)))
  [pscustomobject]@{ Hash = $hash; File = $out }
}
