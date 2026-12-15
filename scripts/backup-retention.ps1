<#
.SYNOPSIS
  Which nightly backup files to delete: everything older than the newest N DAYS
  that have a backup. Dot-sourced by backup-db.ps1 (operator decision 2026-12-08;
  N = 14 since 2026-12-14, the approved OQ script TS-01 step 12.12, DECISIONS #72).

.DESCRIPTION
  "Keep N days. When the next day's backup is made, delete the oldest day's file."
  So the rule counts DAYS THAT HAVE A BACKUP, not calendar days back from today:
    - a server that was off for a week still keeps its last N backups (an age
      cut-off of N calendar days could have deleted every one of them);
    - a day with two backups (the nightly run plus a "Run now" from the Services
      page) still counts as ONE day, so a manual run never pushes a day out.
  The day is read from the file NAME (nightly-<db>-<yyyyMMdd>-<HHmmss>.sql), the
  name backup-db.ps1 writes, never from the file's dates, which a copy changes.
  A file whose name does not have that shape is never selected: this deletes only
  what backup-db.ps1 itself wrote (pre-upgrade-*.sql and pre-restore-*.dump in the
  same folder are kept).

  Pure: takes names, returns names. backup-db.ps1 deletes them, and only after a
  new backup was written and checked, so a failed night never deletes a good file.
  Tested by apps/api/src/lib/__tests__/backup-retention.test.ts.
#>

function Select-DigilogStaleNightlyBackups {
  param(
    [string[]]$Names,
    [int]$KeepDays
  )
  if ($KeepDays -lt 1) { $KeepDays = 1 }
  $byDay = @{}
  foreach ($n in @($Names)) {
    if ($n -match '^nightly-.+-(\d{8})-\d{6}\.sql$') {
      $day = $Matches[1]
      if (-not $byDay.ContainsKey($day)) { $byDay[$day] = @() }
      $byDay[$day] += $n
    }
  }
  # yyyyMMdd sorts as text in date order.
  $days = @($byDay.Keys | Sort-Object -Descending)
  $stale = @()
  for ($i = $KeepDays; $i -lt $days.Count; $i++) { $stale += $byDay[$days[$i]] }
  return ,$stale
}
