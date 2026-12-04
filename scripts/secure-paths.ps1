<#
.SYNOPSIS
  Lock a folder or a file of the FMS data root to SYSTEM + Administrators.
  Dot-sourced by install.ps1, upgrade.ps1 and issue-lan-cert.ps1 (2026-12-04).

.DESCRIPTION
  Windows lets every local user READ C:\ProgramData and what is created under it.
  Until 2026-12-04 that included config\digilog.env (JWT secret, audit-chain key,
  database password) and certs\server.key / rootCA.key, so any Windows account on
  the FMS server could forge a session token, the audit-chain checksums or a
  certificate the tablets trust. Everything that reads these runs as SYSTEM (the
  DigiLogAPI service, the scheduled tasks) or as Administrator (Setup and every
  Start-menu tool, which elevate themselves: edit-addresses.cmd says why), so
  nothing legitimate loses access.

  A folder gets SYSTEM + Administrators full control, inherited by everything in
  it (a file written later - an env backup, a re-issued key - is covered too), and
  its existing children are reset to inherit only that. A file gets the same two
  entries and no inherited ones (for files that live in a folder others may read,
  like the certs folder with the public rootCA.pem the tablets need).

  Returns $true when done (or the path does not exist yet), $false when icacls
  refused; the caller decides whether that is a warning. Nothing is printed here.
#>

function Protect-DigilogPath {
  param(
    [Parameter(Mandatory)] [string]$Path,
    [switch]$Folder
  )
  # Local to this function: a native tool's stderr must never become a terminating
  # error in a caller that runs with 'Stop' (lib/__tests__/windows-scripts.test.ts).
  $ErrorActionPreference = 'Continue'
  if (-not (Test-Path -LiteralPath $Path)) { return $true }
  $grant = if ($Folder) { '(OI)(CI)F' } else { 'F' }
  # Existing children FIRST: drop any entry of their own so they inherit only from
  # the folder. Done after the lock, a caller that is not an Administrator could no
  # longer list the folder, and icacls reset nothing yet reported success (seen
  # 2026-12-04). No /C: a refused file is a failure, not something to skip.
  if ($Folder -and (Get-ChildItem -LiteralPath $Path -Force -ErrorAction SilentlyContinue | Select-Object -First 1)) {
    $null = & icacls.exe (Join-Path $Path '*') '/reset' '/T' '/Q' 2>&1
    if ($LASTEXITCODE -ne 0) { return $false }
  }
  # Then the folder (or file) itself; Windows carries the folder's two entries down
  # to everything in it. *S-1-5-18 = SYSTEM, *S-1-5-32-544 = Administrators (SIDs:
  # no trouble with a non-English Windows).
  $null = & icacls.exe $Path '/inheritance:r' '/grant:r' "*S-1-5-18:$grant" "*S-1-5-32-544:$grant" 2>&1
  if ($LASTEXITCODE -ne 0) { return $false }
  return $true
}
