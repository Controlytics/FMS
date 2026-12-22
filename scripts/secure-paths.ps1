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
  refused; the caller decides whether that is a warning. Nothing is printed here:
  $script:DigilogLockProblem says, in words a caller can show, why it was $false.

  A folder that ALREADY EXISTS is not trusted (INF-01, security assessment
  2026-12-10). Every Windows user may create a folder under C:\ProgramData or at the
  root of D:\ before FMS is installed, and its creator stays its OWNER: icacls
  /grant:r replaces the entries but an owner can always give itself access again.
  So, before any icacls call:
    - a path that is a junction or symbolic link (a "reparse point") is refused, and
      so is a folder with one anywhere inside it: icacls /T follows a link and would
      rewrite the permissions of whatever it points to;
    - the owner of the path and of everything in it becomes Administrators.
#>

$script:DigilogLockProblem = $null

<# The first junction / symbolic link at or inside $Path (the path itself first), or
   $null. Walks the folder itself and never descends into a link. #>
function Find-DigilogReparsePoint([string]$Path) {
  $reparse = [IO.FileAttributes]::ReparsePoint
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if ($item.Attributes -band $reparse) { return $item.FullName }
  if (-not $item.PSIsContainer) { return $null }
  $todo = New-Object System.Collections.Generic.Queue[string]
  $todo.Enqueue($item.FullName)
  while ($todo.Count -gt 0) {
    $dir = New-Object IO.DirectoryInfo $todo.Dequeue()
    foreach ($e in $dir.EnumerateFileSystemInfos()) {
      if ($e.Attributes -band $reparse) { return $e.FullName }
      if ($e.Attributes -band [IO.FileAttributes]::Directory) { $todo.Enqueue($e.FullName) }
    }
  }
  return $null
}

<#
  Replace the permissions of $Path, and for a folder of everything in it, with exactly
  $Grants (icacls "*SID:rights" strings): set on the path, inherited by all it holds.
  $null when done, else the problem in words.

  Every entry already there goes, the ones set by hand included (INF-01, found
  2026-12-10 after the first fix). icacls /inheritance:r + /grant:r alone is NOT a
  lock: /grant:r replaces only the entries of the accounts it names, so an entry the
  maker of a folder gave themselves before Setup ran ("Everyone: read" on
  D:\FMS-backups, say) stayed after the lock.

  The order keeps the path closed at every moment:
    1. the path itself: /inheritance:r + /grant:r FIRST. Never /reset on the path: a
       reset turns inheritance back on, and for that moment a locked digilog.env,
       db\ or private key carries its parent's entries (Users: read, under
       C:\ProgramData) - a handle opened then keeps that access;
    2. every other entry set on the path itself (an account not in $Grants, or any
       deny) is removed, and the result is read back;
    3. a folder's contents are /reset /T, AFTER the lock: they then inherit only the
       locked folder's entries (done before it, a key locked on its own inside a
       folder locked for the first time would carry the folder's open entries).
  Callers run as an Administrator or SYSTEM (both in every grant list here) or grant
  themselves (the certificate tool), so they can still list the folder in step 3.
  No /C: a refused file is a failure, not something to skip.
#>
function Set-DigilogLockedAcl {
  param(
    [Parameter(Mandatory)] [string]$Path,
    [Parameter(Mandatory)] [string[]]$Grants,
    [switch]$Folder
  )
  $ErrorActionPreference = 'Continue'
  # 1. The path itself, closed first.
  $null = & icacls.exe $Path '/inheritance:r' '/grant:r' @Grants 2>&1
  if ($LASTEXITCODE -ne 0) { return "The permissions of $Path could not be set (icacls exit $LASTEXITCODE)." }
  # 2. Every other entry set on the path itself goes.
  $keep = @($Grants | ForEach-Object { ($_ -replace '^\*', '') -replace ':.*$', '' })
  $sidType = [System.Security.Principal.SecurityIdentifier]
  for ($pass = 1; $pass -le 2; $pass++) {
    try { $rules = @((Get-Acl -LiteralPath $Path -ErrorAction Stop).GetAccessRules($true, $false, $sidType)) }
    catch { return "The permissions of $Path could not be read ($($_.Exception.Message))." }
    $stray = @($rules | Where-Object { $_.AccessControlType -eq 'Deny' -or $keep -notcontains $_.IdentityReference.Value })
    if ($stray.Count -eq 0) { break }
    if ($pass -eq 2) { return "The permissions of $Path still hold an entry for $(($stray | ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique) -join ', ')." }
    foreach ($r in $stray) {
      $kind = if ($r.AccessControlType -eq 'Deny') { '/remove:d' } else { '/remove:g' }
      $null = & icacls.exe $Path $kind "*$($r.IdentityReference.Value)" 2>&1
      if ($LASTEXITCODE -ne 0) { return "An entry for $($r.IdentityReference.Value) could not be removed from $Path (icacls exit $LASTEXITCODE)." }
    }
  }
  # 3. A folder's contents: back to inheriting only from the now-locked folder.
  if ($Folder -and (Get-ChildItem -LiteralPath $Path -Force -ErrorAction SilentlyContinue | Select-Object -First 1)) {
    $null = & icacls.exe (Join-Path $Path '*') '/reset' '/T' '/Q' 2>&1
    if ($LASTEXITCODE -ne 0) { return "The permissions inside $Path could not be reset (icacls exit $LASTEXITCODE)." }
  }
  return $null
}

function Protect-DigilogPath {
  param(
    [Parameter(Mandatory)] [string]$Path,
    [switch]$Folder
  )
  # Local to this function: a native tool's stderr must never become a terminating
  # error in a caller that runs with 'Stop' (lib/__tests__/windows-scripts.test.ts).
  $ErrorActionPreference = 'Continue'
  $script:DigilogLockProblem = $null
  if (-not (Test-Path -LiteralPath $Path)) { return $true }
  # INF-01: no link at or inside the path (see above). A folder that cannot be
  # walked is refused too: what it holds was not checked.
  try { $link = Find-DigilogReparsePoint $Path }
  catch { $script:DigilogLockProblem = "$Path could not be checked for links ($($_.Exception.Message))."; return $false }
  if ($link) {
    $script:DigilogLockProblem = "$link is a junction or symbolic link (it points to another place). FMS does not lock or use such a folder."
    return $false
  }
  # INF-01: Administrators become the owner of the path and of everything in it,
  # FIRST, so whoever created a folder in advance loses the control an owner keeps.
  # No /C: a file whose owner cannot be changed is a failure, not something to skip.
  $ownArgs = @($Path, '/setowner', '*S-1-5-32-544', '/Q')
  if ($Folder) { $ownArgs += '/T' }
  $null = & icacls.exe @ownArgs 2>&1
  if ($LASTEXITCODE -ne 0) {
    $script:DigilogLockProblem = "Administrators could not be made the owner of $Path or of something in it (icacls exit $LASTEXITCODE)."
    return $false
  }
  $grant = if ($Folder) { '(OI)(CI)F' } else { 'F' }
  # Then SYSTEM + Administrators only, on the path and on all it holds; every entry
  # already there goes (Set-DigilogLockedAcl says why). *S-1-5-18 = SYSTEM,
  # *S-1-5-32-544 = Administrators (SIDs: no trouble with a non-English Windows).
  $script:DigilogLockProblem = Set-DigilogLockedAcl -Path $Path -Grants @("*S-1-5-18:$grant", "*S-1-5-32-544:$grant") -Folder:$Folder
  return (-not $script:DigilogLockProblem)
}

<#
  The program folder ({app}) when it is NOT under Program Files (INF-02, security
  assessment 2026-12-10). Program Files is writable by Administrators only, but
  Setup lets the operator choose another folder, e.g. D:\FMS, which inherits the
  drive root's permissions: every signed-in user may change files in it. SYSTEM runs
  code from it (the DigiLogAPI / DigiLogDB services, node.exe, every scheduled task's
  script), so that was a way for any Windows user to run code as SYSTEM.
  Locked like a data folder (links refused, owner Administrators), except that
  Users keep read + run, so the FMS shortcut and the Start-menu tools still open.
  $true when done or not needed (under Program Files, or the folder does not exist).
#>
function Protect-DigilogProgramFolder([string]$Path) {
  $ErrorActionPreference = 'Continue'
  $script:DigilogLockProblem = $null
  if (-not (Test-Path -LiteralPath $Path)) { return $true }
  $full = [IO.Path]::GetFullPath($Path).TrimEnd('\') + '\'
  foreach ($pf in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramW6432)) {
    if (-not $pf) { continue }
    $root = [IO.Path]::GetFullPath($pf).TrimEnd('\') + '\'
    if ($full.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  try { $link = Find-DigilogReparsePoint $Path }
  catch { $script:DigilogLockProblem = "$Path could not be checked for links ($($_.Exception.Message))."; return $false }
  if ($link) { $script:DigilogLockProblem = "$link is a junction or symbolic link (it points to another place)."; return $false }
  $null = & icacls.exe $Path '/setowner' '*S-1-5-32-544' '/T' '/Q' 2>&1
  if ($LASTEXITCODE -ne 0) { $script:DigilogLockProblem = "Administrators could not be made the owner of $Path or of something in it (icacls exit $LASTEXITCODE)."; return $false }
  # *S-1-5-32-545 = Users: read and run only. Every entry already there goes.
  $script:DigilogLockProblem = Set-DigilogLockedAcl -Path $Path -Grants @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-32-545:(OI)(CI)RX') -Folder
  return (-not $script:DigilogLockProblem)
}

<#
  The certificate folder, <data root>\certs (INF-09, security audit 2026-12-10). It holds
  the two private keys AND rootCA.pem, the public authority every tablet is given: the
  Start-menu shortcut "Install tablet certificate (rootCA.pem)" opens this folder in
  Explorer, for any user. So it was never locked, and issue-lan-cert.ps1 wrote each key
  with the folder's inherited "Users: read", locking it a moment later: a user polling
  the folder could copy rootCA.key and mint certificates the tablets trust. Users could
  also create files in it (and get in the way of a re-issue's server.crt.new).
  Now SYSTEM + Administrators have full control, inherited by everything in it; Users may
  only list the folder itself (no inheritance, no create) and read rootCA.pem. A key
  written after this inherits SYSTEM + Administrators from its first byte.
  Links are refused and the owner becomes Administrators first, as for every lock here.
  Call it BEFORE a key is written, and again after a new rootCA.pem is (it gets the
  Users read entry). $true when done or the folder does not exist yet.
#>
function Protect-DigilogCertFolder([string]$Path) {
  $ErrorActionPreference = 'Continue'
  $script:DigilogLockProblem = $null
  if (-not (Test-Path -LiteralPath $Path)) { return $true }
  try { $link = Find-DigilogReparsePoint $Path }
  catch { $script:DigilogLockProblem = "$Path could not be checked for links ($($_.Exception.Message))."; return $false }
  if ($link) { $script:DigilogLockProblem = "$link is a junction or symbolic link (it points to another place). FMS does not lock or use such a folder."; return $false }
  $null = & icacls.exe $Path '/setowner' '*S-1-5-32-544' '/T' '/Q' 2>&1
  if ($LASTEXITCODE -ne 0) { $script:DigilogLockProblem = "Administrators could not be made the owner of $Path or of something in it (icacls exit $LASTEXITCODE)."; return $false }
  # *S-1-5-32-545 = Users: (RX) with no (OI)(CI) = list this folder only; nothing in it inherits that entry.
  $script:DigilogLockProblem = Set-DigilogLockedAcl -Path $Path -Grants @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-32-545:(RX)') -Folder
  if ($script:DigilogLockProblem) { return $false }
  $pem = Join-Path $Path 'rootCA.pem'
  if (Test-Path -LiteralPath $pem) {
    $null = & icacls.exe $pem '/grant' '*S-1-5-32-545:(R)' 2>&1
    if ($LASTEXITCODE -ne 0) {
      $script:DigilogLockProblem = "Users could not be given read access to $pem (icacls exit $LASTEXITCODE): the tablet certificate shortcut will not open it for a standard user."
      return $false
    }
  }
  return $true
}

<#
  The data root itself (WAPT-49, operator 2026-12-22, DECISIONS #110). Windows lets every
  local user create files and folders under C:\ProgramData, and the data root inherited
  that, plus Setup's own "service-modify" (every Windows service): anyone on the server
  could add files to it, and to every folder in it without a lock of its own, before and
  after FMS was installed. Nothing FMS runs needs it: the database, the API and every
  scheduled task run as SYSTEM, Setup and the Start-menu tools as Administrator.
  Now SYSTEM + Administrators have full control, inherited by what it holds; Users may only
  list the folder itself (no inheritance, no create), as for certs\. The folders with a
  lock of their own (config\, db\, logs\, uploads\, backups\, certs\) keep it: theirs does
  not inherit. Without -Contents (an upgrade) only the folder itself changes: its owner and
  its own entries; what inherits from it loses the open entries with them. -Contents (a
  first install, after Find-DigilogForeignItem): links refused, Administrators the owner of
  everything in it, and what it holds back to inheriting only from it.
  $true when done or the folder does not exist; else $script:DigilogLockProblem says why.
#>
$script:DigilogDataRootGrants = @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-32-545:(RX)')
function Protect-DigilogDataRoot {
  param(
    [Parameter(Mandatory)] [string]$Path,
    [switch]$Contents
  )
  $ErrorActionPreference = 'Continue'
  $script:DigilogLockProblem = $null
  if (-not (Test-Path -LiteralPath $Path)) { return $true }
  try {
    if ($Contents) { $link = Find-DigilogReparsePoint $Path }
    elseif ((Get-Item -LiteralPath $Path -Force -ErrorAction Stop).Attributes -band [IO.FileAttributes]::ReparsePoint) { $link = $Path }
    else { $link = $null }
  }
  catch { $script:DigilogLockProblem = "$Path could not be checked for links ($($_.Exception.Message))."; return $false }
  if ($link) { $script:DigilogLockProblem = "$link is a junction or symbolic link (it points to another place). FMS does not lock or use such a folder."; return $false }
  $ownArgs = @($Path, '/setowner', '*S-1-5-32-544', '/Q')
  if ($Contents) { $ownArgs += '/T' }
  $null = & icacls.exe @ownArgs 2>&1
  if ($LASTEXITCODE -ne 0) {
    $what = if ($Contents) { "$Path or of something in it" } else { $Path }
    $script:DigilogLockProblem = "Administrators could not be made the owner of $what (icacls exit $LASTEXITCODE)."
    return $false
  }
  $script:DigilogLockProblem = Set-DigilogLockedAcl -Path $Path -Grants $script:DigilogDataRootGrants -Folder:$Contents
  return (-not $script:DigilogLockProblem)
}

<#
  A FIRST install: what in the data root Setup did not make (WAPT-49, DECISIONS #110). Setup
  makes only its empty folders ([Dirs] in DigiLog.iss) and its own log,
  logs\install-<yyyymmdd>-<hhnnss>.log (run-setup-script.iss), all as Administrator. So
  this names, at most $First of them:
    - every file but that log (until 2026-12-22 only files in config\, db\, certs\ and
      custom-cert\ were looked for, so a "backup", a photo or a log planted elsewhere
      stayed, owned by Administrators after the take-over like FMS's own files);
    - every folder or file whose owner is not Administrators, SYSTEM or the account
      running Setup ($AllowedOwners): another Windows user made it, and its owner can
      always give itself access again, even after a lock, and add a link into it.
  Walks the folder itself and never descends into a link. Throws when something cannot
  be read: what it holds was not checked. Call it as @(Find-DigilogForeignItem ...).
#>
function Find-DigilogForeignItem {
  param(
    [Parameter(Mandatory)] [string]$DataRoot,
    [int]$First = 3,
    [string[]]$AllowedOwners = @('S-1-5-32-544', 'S-1-5-18', [Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
  )
  $found = New-Object System.Collections.Generic.List[string]
  $root = New-Object IO.DirectoryInfo ([IO.Path]::GetFullPath($DataRoot))
  if (-not $root.Exists) { return }
  $setupLogs = Join-Path $root.FullName 'logs'
  $sidType = [Security.Principal.SecurityIdentifier]
  $ownerOnly = [Security.AccessControl.AccessControlSections]::Owner
  $todo = New-Object 'System.Collections.Generic.Queue[IO.FileSystemInfo]'
  $todo.Enqueue($root)
  while ($todo.Count -gt 0 -and $found.Count -lt $First) {
    $e = $todo.Dequeue()
    $owner = $e.GetAccessControl($ownerOnly).GetOwner($sidType).Value
    if ($AllowedOwners -notcontains $owner) { $found.Add("$($e.FullName) (made by another Windows account)"); continue }
    if ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) { $found.Add("$($e.FullName) (a junction or symbolic link)"); continue }
    if (-not ($e.Attributes -band [IO.FileAttributes]::Directory)) {
      $ownLog = ($e.DirectoryName -eq $setupLogs) -and ($e.Name -match '^install-\d{8}-\d{6}\.log$')
      if (-not $ownLog) { $found.Add($e.FullName) }
      continue
    }
    foreach ($c in $e.EnumerateFileSystemInfos()) { $todo.Enqueue($c) }
  }
  return $found.ToArray()
}

<#
  A first install creates its database as the account running Setup (provision-db.ps1),
  and PostgreSQL's initdb and pg_ctl drop the Administrators group from their own token
  before they touch a file: db\ (the cluster) and logs\ (pg_ctl's start log,
  postgres.log) must let that ACCOUNT in, by name. Locked to SYSTEM + Administrators only,
  initdb answered "Permission denied" (db\, since the data root itself is locked,
  WAPT-49, DECISIONS #110) and pg_ctl "could not start server" (logs\, locked before the
  database since 2026-12-12, INF-08): a first install stopped at "start cluster".
  Upgrades never create a database. Only that one account is added (never Users), and
  only between the locks of step 1 and step 3b of install.ps1, which remove it again
  (Set-DigilogLockedAcl removes every entry it was not given). Returns $null when done,
  or the problem.
#>
function Open-DigilogFolderForProvisioning([string]$Path) {
  # Never through a link (INF-01): the grant would land on the place it points to.
  try { $link = Find-DigilogReparsePoint $Path } catch { return "$Path could not be checked for links ($($_.Exception.Message))." }
  if ($link) { return "$link is a junction or symbolic link (it points to another place). FMS does not use such a folder." }
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  return (Set-DigilogLockedAcl -Path $Path -Grants @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', "*${me}:(OI)(CI)F") -Folder)
}

<#
  Windows' record that FMS was installed on this computer, kept where only an
  Administrator can write (INF-01(c), security assessment 2026-12-10):
  HKLM\SOFTWARE\Controlytics\FMS, value DataRoot, in the 64-bit registry view.

  Setup took a computer for an UPGRADE whenever <data root>\config\digilog.env existed,
  and every Windows user may create C:\ProgramData\DigiLog\config\digilog.env before
  FMS is installed. The upgrade then used that file's secrets and database address as
  FMS's own and, with no FMS services yet, registered the db\ folder beside it as the
  DigiLogDB service, which runs as SYSTEM: a way for any Windows user to run code as
  SYSTEM. And a first install kept a digilog.env that appeared while Setup was copying
  its files. So a digilog.env is FMS's own only when this record says FMS was installed
  with that data root - or, for an install made before the record existed, when Setup's
  own uninstall entry is there (-OwnRecordOnly leaves that out: it exists from the
  middle of a first install on).

  install.ps1 writes the record when a first install has COMPLETED (one that stopped
  half-way leaves none, so its data root, once deleted as Setup says, leaves nothing to
  trust); upgrade.ps1 writes it on every upgrade. Uninstall keeps it, like the data
  root, so Setup run again over the kept data root is still an upgrade. A data root
  deleted BY HAND leaves the record behind: delete it too, with
  reg delete "HKLM\SOFTWARE\Controlytics\FMS" /f /reg:64
#>
$script:DigilogInstallRecordKey = 'SOFTWARE\Controlytics\FMS'
# Setup's own uninstall entry: AppId in installer\DigiLog.iss + '_is1' (Inno Setup).
$script:DigilogSetupUninstallKey = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{8F3B2C71-1A4D-4E9A-9C2B-DIGILOG000001}_is1'
$script:DigilogRecordProblem = $null

function Test-DigilogInstallRecord {
  param(
    [Parameter(Mandatory)] [string]$DataRoot,
    [switch]$OwnRecordOnly
  )
  $want = [IO.Path]::GetFullPath($DataRoot).TrimEnd('\')
  foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
    $hklm = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, $view)
    try {
      if ($view -eq [Microsoft.Win32.RegistryView]::Registry64) {
        $k = $hklm.OpenSubKey($script:DigilogInstallRecordKey)
        if ($k) {
          try {
            $v = [string]$k.GetValue('DataRoot')
            if ($v) {
              $have = $null
              try { $have = [IO.Path]::GetFullPath($v).TrimEnd('\') } catch { $have = $null }
              if ($have -and ($have -ieq $want)) { return $true }
            }
          } finally { $k.Dispose() }
        }
      }
      if (-not $OwnRecordOnly) {
        $u = $hklm.OpenSubKey($script:DigilogSetupUninstallKey)
        if ($u) { $u.Dispose(); return $true }
      }
    } finally { $hklm.Dispose() }
  }
  return $false
}

function Set-DigilogInstallRecord {
  param([Parameter(Mandatory)] [string]$DataRoot)
  $script:DigilogRecordProblem = $null
  try {
    $hklm = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry64)
    try {
      $k = $hklm.CreateSubKey($script:DigilogInstallRecordKey)
      try { $k.SetValue('DataRoot', [IO.Path]::GetFullPath($DataRoot).TrimEnd('\'), [Microsoft.Win32.RegistryValueKind]::String) }
      finally { $k.Dispose() }
    } finally { $hklm.Dispose() }
    return $true
  } catch {
    $script:DigilogRecordProblem = "The install record could not be written to HKLM\$($script:DigilogInstallRecordKey) ($($_.Exception.Message))."
    return $false
  }
}
