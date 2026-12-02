<#
.SYNOPSIS
  Size the DigiLog PostgreSQL cluster's memory settings from this machine's RAM
  (perf audit 2026-12-03, P-2). Writes ONE marked block into postgresql.conf.

.DESCRIPTION
  Every install ran PostgreSQL on its built-in defaults: shared_buffers 128 MB,
  work_mem 4 MB, maintenance_work_mem 64 MB, effective_cache_size 4 GB, whatever
  the server's RAM (the quoted server has 64 GB). Larger sorts spilled to disk and
  the database cached ~128 MB of a multi-GB working set itself.

  The block is sized for a machine that ALSO runs the API (one Node process) and
  Windows itself, i.e. not a dedicated database server:
    shared_buffers        25 % of RAM, at least 128 MB, at most 8 GB
    effective_cache_size  50 % of RAM (a planner hint; allocates nothing)
    work_mem              16 MB (8 MB below 8 GB of RAM); the API opens at most
                          10 + 1 connections, so the sum stays small
    maintenance_work_mem  5 % of RAM, at least 64 MB, at most 1 GB (index builds,
                          VACUUM, restore)

  Idempotent: an earlier DigiLog memory block is replaced, nothing else in the
  file is touched. postgresql.conf is read top to bottom and the LAST setting
  wins, so the block is appended at the end. The previous file is kept as
  postgresql.conf.before-memory (the caller restores it if the cluster then
  refuses to start).

  The settings take effect at the next PostgreSQL start: a fresh install writes
  them before the first start (provision-db.ps1); an upgrade restarts the
  DigiLogDB service after writing them (upgrade.ps1).

.PARAMETER DataDir     The cluster's data directory (holds postgresql.conf).
.PARAMETER TotalRamMB  Override the detected RAM (tests, or a shared server).
.PARAMETER DryRun      Print the block, change nothing.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)] [string]$DataDir,
  [int]$TotalRamMB = 0,
  [switch]$DryRun
)

$conf = Join-Path $DataDir 'postgresql.conf'
if (-not (Test-Path $conf)) { Write-Host "set-pg-memory: no postgresql.conf in $DataDir" -ForegroundColor Red; exit 1 }

if ($TotalRamMB -le 0) {
  $TotalRamMB = [int]([math]::Floor((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1MB))
}
if ($TotalRamMB -le 0) { Write-Host 'set-pg-memory: could not read the RAM size' -ForegroundColor Red; exit 1 }

function Clamp([int]$v, [int]$lo, [int]$hi) { [math]::Max($lo, [math]::Min($hi, $v)) }

$sharedBuffers  = Clamp ([int]($TotalRamMB * 0.25)) 128 8192
$effectiveCache = [math]::Max(512, [int]($TotalRamMB * 0.50))
$workMem        = if ($TotalRamMB -ge 8192) { 16 } else { 8 }
$maintWorkMem   = Clamp ([int]($TotalRamMB * 0.05)) 64 1024

$begin = '# --- DigiLog memory (sized from RAM by set-pg-memory.ps1) ---'
$end   = '# --- end DigiLog memory ---'
$block = @(
  $begin,
  "# Machine RAM: $TotalRamMB MB. Re-run set-pg-memory.ps1 after a RAM change.",
  "shared_buffers = ${sharedBuffers}MB",
  "effective_cache_size = ${effectiveCache}MB",
  "work_mem = ${workMem}MB",
  "maintenance_work_mem = ${maintWorkMem}MB",
  $end
)

if ($DryRun) { $block | ForEach-Object { Write-Host $_ }; exit 0 }

# Drop an earlier DigiLog memory block (begin marker through end marker).
$lines = [System.IO.File]::ReadAllLines($conf)
$kept = New-Object System.Collections.Generic.List[string]
$inBlock = $false
foreach ($l in $lines) {
  if ($l -eq $begin) { $inBlock = $true; continue }
  if ($inBlock) { if ($l -eq $end) { $inBlock = $false }; continue }
  $kept.Add($l)
}
# Trailing blank lines left by an earlier block: one blank line before the new block is enough.
while ($kept.Count -gt 0 -and $kept[$kept.Count - 1].Trim() -eq '') { $kept.RemoveAt($kept.Count - 1) }

Copy-Item -Path $conf -Destination "$conf.before-memory" -Force
$out = @($kept) + @('') + $block
# UTF-8 WITHOUT a byte-order mark: Windows PowerShell 5.1's '-Encoding utf8' writes
# one, and PostgreSQL reads it as text on line 1 (a syntax error = no start).
[System.IO.File]::WriteAllLines($conf, [string[]]$out, (New-Object System.Text.UTF8Encoding($false)))
Write-Host ("==> PostgreSQL memory sized from {0} MB RAM: shared_buffers {1}MB, effective_cache_size {2}MB, work_mem {3}MB, maintenance_work_mem {4}MB" -f $TotalRamMB, $sharedBuffers, $effectiveCache, $workMem, $maintWorkMem) -ForegroundColor Cyan
exit 0
