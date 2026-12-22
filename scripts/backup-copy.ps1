<#
.SYNOPSIS
  The second copy of the nightly backup (WAPT-48, operator 2026-12-22, DECISIONS #108).
  Dot-sourced by backup-db.ps1.

.DESCRIPTION
  The folder is set by the Super Admin in the app (Configuration > Second Backup
  Copy, system_config 'backup-copy-folder'), checked there, and read from the
  database by backup-db.ps1 at every run. It is another drive (E:\FMS-backup-copy)
  or a network share (\\fileserver\fms-backups), so a failure of the server's disk
  does not take the backups with it. The task runs as SYSTEM: a share must give
  this computer's account (DOMAIN\COMPUTER$) write access, and a mapped drive
  letter is not seen.

  Copy-DigilogNightlyBackup copies ONE nightly backup there:
    - the folder's text is checked again (the same rules as the app's check, in
      apps/api/src/modules/backup/backup-copy-folder.ts copyFolderFormProblem):
      a value written into the database by other means is not trusted;
    - the folder must exist and not be a link; it is never created;
    - the file is copied under a temporary name (.partial), compared with the
      backup (SHA-256), and only then given its real name, so a half-copied file
      never looks like a backup;
    - the copy folder keeps the newest KeepDays days of nightly-*.sql files
      (backup-retention.ps1, the same rule as the backups folder); nothing else in
      it is ever deleted, except this script's own .partial files left by a run
      that was cut off (older than 12 hours).
  It never throws, and it never touches the backups folder: the approved OQ step
  TS-01 12.12 checks that folder and its LAST-BACKUP-STATUS.txt, which keeps its
  Result line for the BACKUP only (a failed copy does not make it FAIL).

  Tested by apps/api/src/lib/__tests__/backup-copy-script.test.ts.
#>

. (Join-Path $PSScriptRoot 'backup-retention.ps1')

# What is wrong with the folder's TEXT, or $null. The mirror of the app's check.
function Get-DigilogCopyFolderProblem {
  param(
    [string]$Folder,
    [string]$BackupDir
  )
  if (-not $Folder) { return 'no folder is given' }
  if ($Folder.Length -gt 200) { return 'the path is longer than 200 characters' }
  if ($Folder -match '[\x00-\x1f"<>|?*]' -or $Folder -match '^\\\\\.\\') { return 'the path holds a character a folder name cannot have' }
  $local = [regex]::Match($Folder, '^([A-Za-z]):\\')
  $unc = [regex]::Match($Folder, '^\\\\([^\\]+)\\([^\\]+)(\\|$)')
  if (-not $local.Success -and -not $unc.Success) { return 'it is not a full folder path (E:\...) or network share (\\server\share\...)' }
  if ($local.Success) { $rest = $Folder.Substring(3) } else { $rest = $Folder.Substring(2) }
  $parts = @($rest -split '\\')
  if ($parts -contains '.' -or $parts -contains '..') { return 'the path contains "." or ".." parts' }
  for ($i = 0; $i -lt $parts.Count - 1; $i++) { if ($parts[$i] -eq '') { return 'the path has an empty part (two backslashes in a row)' } }
  if ($rest -match ':') { return 'the path holds a character a folder name cannot have' }

  $me = "$env:COMPUTERNAME".ToLowerInvariant()
  if ($unc.Success) {
    $h = $unc.Groups[1].Value.ToLowerInvariant()
    if ($h -eq 'localhost' -or $h -eq '::1' -or $h -eq '[::1]' -or $h -eq '0.0.0.0' -or $h -match '^127\.' -or ($me -and ($h -eq $me -or $h.Split('.')[0] -eq $me))) {
      return 'the share is on this server'
    }
  }
  $bLocal = [regex]::Match("$BackupDir", '^([A-Za-z]):\\')
  $bUnc = [regex]::Match("$BackupDir", '^\\\\([^\\]+)\\([^\\]+)(\\|$)')
  if ($local.Success -and $bLocal.Success -and $local.Groups[1].Value.ToUpperInvariant() -eq $bLocal.Groups[1].Value.ToUpperInvariant()) {
    return "it is on the same drive as the backups ($($bLocal.Groups[1].Value.ToUpperInvariant()):)"
  }
  if ($unc.Success -and $bUnc.Success -and $unc.Groups[1].Value -eq $bUnc.Groups[1].Value -and $unc.Groups[2].Value -eq $bUnc.Groups[2].Value) {
    return 'it is on the same share as the backups'
  }
  return $null
}

# One line, at most 300 characters: it goes into the status file's "Copy note" line.
function Format-DigilogCopyNote([string]$Text) {
  $t = ("$Text" -replace '[\r\n]+', ' ').Trim()
  if ($t.Length -gt 300) { $t = $t.Substring(0, 300) }
  return $t
}

# Copies one nightly backup to the second folder. Returns State (OK / FAILED), To, Note. Never throws.
function Copy-DigilogNightlyBackup {
  param(
    [string]$File,
    [string]$CopyDir,
    [string]$BackupDir,
    [int]$KeepDays = 14
  )
  $result = [pscustomobject]@{ State = 'FAILED'; To = $CopyDir; Note = '' }
  $problem = Get-DigilogCopyFolderProblem -Folder $CopyDir -BackupDir $BackupDir
  if ($problem) { $result.Note = Format-DigilogCopyNote "second backup folder refused: $problem"; return $result }

  try {
    $item = Get-Item -LiteralPath $CopyDir -Force -ErrorAction Stop
  } catch {
    $result.Note = 'the folder was not found or could not be reached (a network share must give this computer''s account write access)'
    return $result
  }
  if (-not $item.PSIsContainer) { $result.Note = 'that path is a file, not a folder'; return $result }
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { $result.Note = 'that folder is a link to another folder'; return $result }

  $name = Split-Path -Leaf $File
  $target = Join-Path $CopyDir $name
  $partial = "$target.partial"
  try {
    Copy-Item -LiteralPath $File -Destination $partial -Force -ErrorAction Stop
    $source = (Get-FileHash -LiteralPath $File -Algorithm SHA256 -ErrorAction Stop).Hash
    $copied = (Get-FileHash -LiteralPath $partial -Algorithm SHA256 -ErrorAction Stop).Hash
    if ($source -ne $copied) {
      Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
      $result.Note = 'the copy did not match the backup and was removed'
      return $result
    }
    Move-Item -LiteralPath $partial -Destination $target -Force -ErrorAction Stop
  } catch {
    Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
    $result.Note = Format-DigilogCopyNote "the copy failed: $($_.Exception.Message)"
    return $result
  }

  # The newest KeepDays days of nightly backups stay in the copy folder too; only this job's file names are touched.
  $names = @(Get-ChildItem -LiteralPath $CopyDir -Filter 'nightly-*.sql' -File -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
  # Not wrapped in @(): the rule returns its list with the unary comma, and @() would nest it (one item = every name).
  $stale = Select-DigilogStaleNightlyBackups -Names $names -KeepDays $KeepDays
  $pruned = 0
  $kept = 0
  foreach ($n in $stale) {
    if (-not $n) { continue }
    Remove-Item -LiteralPath (Join-Path $CopyDir $n) -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath (Join-Path $CopyDir $n)) { $kept++ } else { $pruned++ }
  }
  $cutoff = (Get-Date).AddHours(-12)
  Get-ChildItem -LiteralPath $CopyDir -Filter 'nightly-*.sql.partial' -File -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt $cutoff } |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }

  $result.State = 'OK'
  $result.To = $target
  $note = "copied and checked (SHA-256); kept the newest $KeepDays day(s) there, deleted $pruned older file(s)"
  if ($kept -gt 0) { $note += ", could not delete $kept" }
  $result.Note = $note
  return $result
}
