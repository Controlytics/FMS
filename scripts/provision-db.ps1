<#
.SYNOPSIS
  Provision a PRIVATE, isolated PostgreSQL cluster for DigiLog and load the app
  schema + seed. This is what the customer installer runs against the bundled
  Postgres binaries so the customer needs no pre-installed database.
  See tasks/EXE-PACKAGING-PLAN.md section 7 (M3).

.DESCRIPTION
  Idempotent-safe: refuses to clobber a non-empty data dir. Steps:
    1. initdb a fresh cluster (scram auth, UTF8) in -DataDir
    2. pin port + listen_addresses=localhost in postgresql.conf
    3. start the cluster (standalone process; M4 turns this into a service)
    4. create the app role + database
    5. apply prisma/sql/extensions.sql (ltree + pgcrypto) BEFORE migrate
    6. prisma migrate deploy
    7. seed (requires INITIAL_ADMIN_PASSWORD)
    8. verify (roles + superadmin user present)

  Connection details are written to -EnvOut as a DATABASE_URL the API can load.

.PARAMETER PgBin     Dir containing initdb.exe/pg_ctl.exe/postgres.exe/psql.exe
.PARAMETER DataDir   Target cluster data directory (must be empty/absent)
.PARAMETER Port      TCP port for this private cluster (default 5433)
.PARAMETER AppDb / AppRole / AppPassword   The application database + login
.PARAMETER SuperUser       Name of the cluster superuser (default 'postgres'). Since
                           2026-12-04 the person installing chooses it in Setup.
.PARAMETER SuperPassword   Password for the cluster bootstrap superuser. Since 2026-12-04
                           typed by the person installing and NOT stored anywhere.
                           Typed passwords: printable ASCII, no spaces (one rule with
                           the wizard), because they cross a pwfile, psql's stdin and
                           a URL. Never put either password on a command line or in
                           a printed line: Setup logs every line this script prints.
.PARAMETER AdminPassword   INITIAL_ADMIN_PASSWORD for the app seed
.PARAMETER ApiDir    apps/api (for prisma schema, extensions.sql, seed)
.PARAMETER NodeExe   node.exe to run prisma/seed with (default: 'npx'/'node' on PATH)
.PARAMETER StopWhenDone   Stop the cluster after provisioning. The installer MUST
                          pass this. An earlier note here claimed the installer
                          "leaves it for the service" - that is wrong and caused a
                          fresh-install failure: a running postmaster holds the data
                          dir, the port and postmaster.pid, so the DigiLogDB service
                          starts a SECOND postmaster which dies on the lock, and
                          DigiLogAPI then fails with 1068. A live cluster cannot be
                          handed over to a Windows service; the service starts its own.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)] [string]$PgBin,
  [Parameter(Mandatory)] [string]$DataDir,
  [int]$Port = 5433,
  # 'dfms' since 1.2.1 (operator, 2026-10-17). Lower case on purpose: PostgreSQL
  # folds an unquoted DFMS to dfms anyway. Only a FRESH install uses this - an
  # existing install keeps the name in its digilog.env DATABASE_URL, which every
  # other script (upgrade, backup-db) reads instead of assuming a name.
  [string]$AppDb = 'dfms',
  [string]$AppRole = 'digilog',
  [string]$SuperUser = 'postgres',
  [Parameter(Mandatory)] [string]$AppPassword,
  [Parameter(Mandatory)] [string]$SuperPassword,
  [Parameter(Mandatory)] [string]$AdminPassword,
  [Parameter(Mandatory)] [string]$ApiDir,
  [string]$NodeExe = 'node',
  [string]$LogDir,
  [string]$EnvOut,
  [switch]$StopWhenDone,
  # Seed the approved starting setup (prisma\install-baseline.json) instead of the
  # code defaults. install.ps1 passes it; see apply-schema.ps1 -UseInstallBaseline.
  [switch]$UseInstallBaseline
)

# Gate on $LASTEXITCODE; never ErrorActionPreference=Stop with native stderr.
$initdb = Join-Path $PgBin 'initdb.exe'
$pgctl  = Join-Path $PgBin 'pg_ctl.exe'
$psql   = Join-Path $PgBin 'psql.exe'
foreach ($e in @($initdb,$pgctl,$psql)) { if (-not (Test-Path $e)) { Write-Host "Missing $e" -ForegroundColor Red; exit 1 } }
if ((Test-Path $DataDir) -and (Get-ChildItem $DataDir -Force -ErrorAction SilentlyContinue)) {
  Write-Host "Refusing to clobber non-empty data dir: $DataDir" -ForegroundColor Red; exit 1
}
if (-not $LogDir) { $LogDir = Join-Path (Split-Path $DataDir -Parent) 'logs' }

# Names go into SQL unquoted and onto command lines: lower-case identifiers only.
# The superuser must not be the app role, or the role-exists check below would skip
# creating it and the API would connect as superuser with the wrong password.
$identRule = '^[a-z_][a-z0-9_]{0,62}$'
foreach ($n in @(@{ Name = $SuperUser; What = 'database administrator name' }, @{ Name = $AppRole; What = 'database account name' }, @{ Name = $AppDb; What = 'database name' })) {
  if ($n.Name -cnotmatch $identRule -or $n.Name -like 'pg_*' -or $n.Name -eq 'public') {
    Write-Host "FATAL: the $($n.What) '$($n.Name)' is not allowed: lower-case letters, digits and _ only, starting with a letter or _, not pg_... or public." -ForegroundColor Red; exit 1
  }
}
if ($SuperUser -eq $AppRole) { Write-Host "FATAL: the database administrator cannot be named '$AppRole' (that is the FMS account)." -ForegroundColor Red; exit 1 }
# Passwords: printable ASCII without spaces, 1..100 characters. The values are never printed.
foreach ($p in @(@{ Value = $SuperPassword; What = 'database administrator password' }, @{ Value = $AppPassword; What = 'FMS database account password' })) {
  if ($p.Value -cnotmatch '^[\x21-\x7E]{1,100}$') {
    Write-Host "FATAL: the $($p.What) may only use letters, digits and keyboard symbols (no spaces, no accented letters), at most 100 characters." -ForegroundColor Red; exit 1
  }
}

New-Item -ItemType Directory -Force -Path $DataDir, $LogDir | Out-Null
$pgLog = Join-Path $LogDir 'postgres.log'
# User and password URL-encoded: a typed password may hold @ : / # % ? and the like.
# Every reader decodes (Prisma, backup/pg-tools.ts, backup-db.ps1, upgrade.ps1,
# restore-database.ps1).
$dbUrl = "postgresql://$([uri]::EscapeDataString($AppRole)):$([uri]::EscapeDataString($AppPassword))@localhost:${Port}/${AppDb}?schema=public"

function Run($exe, $argList, $desc) {
  Write-Host "==> $desc" -ForegroundColor Cyan
  & $exe @argList
  if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: $desc (exit $LASTEXITCODE)" -ForegroundColor Red; exit 1 }
}

# 1. initdb - scram auth, UTF8. Superuser password via temp pwfile, in this
#    account's own %TEMP% (readable only by it, SYSTEM and Administrators) - not
#    the logs folder, which every local user can read - and deleted right after.
$pwFile = [IO.Path]::GetTempFileName()
Set-Content -Path $pwFile -Value $SuperPassword -NoNewline -Encoding ascii
try {
  Run $initdb @('-D', $DataDir, '-U', $SuperUser, '--auth=scram-sha-256', "--pwfile=$pwFile", '-E', 'UTF8') "initdb (fresh cluster, administrator '$SuperUser')"
} finally {
  Remove-Item $pwFile -Force -ErrorAction SilentlyContinue
}

# 2. Pin port + localhost-only + server logging in postgresql.conf
#
# Log type 5 (the Postgres server log). The API's own database channel
# (lib/prisma.ts) can only report faults the API is alive to see; when the
# postmaster refuses connections, crashes, or runs out of disk, the evidence
# exists ONLY here.
#
# Retention is Postgres's own, and it is exactly 7 days with no code and no
# sweep: '%a' names the file by weekday abbreviation (postgresql-Mon.log ...
# postgresql-Sun.log), log_rotation_age rolls daily, and log_truncate_on_rotation
# empties next Monday's file when it comes round again. Seven files, recycled
# forever, matching the app-log retention rule in lib/log-retention.ts.
#
# log_rotation_size = 0 is REQUIRED: left at its default a busy day would roll
# on size mid-day and, with a weekday-only filename, immediately truncate the
# same file it was writing - losing that morning's log.
$conf = Join-Path $DataDir 'postgresql.conf'
$pgLogSettings = @"

# --- DigiLog installer overrides ---
port = $Port
listen_addresses = 'localhost'

# --- DigiLog logging (7-day rolling, by weekday) ---
logging_collector = on
log_destination = 'stderr'
log_directory = 'log'
log_filename = 'postgresql-%a.log'
log_rotation_age = 1d
log_rotation_size = 0
log_truncate_on_rotation = on
log_line_prefix = '%m [%p] %q%u@%d '
log_connections = on
log_disconnections = on
log_checkpoints = on
log_lock_waits = on
log_min_duration_statement = 1000
log_min_messages = warning
# NO log_timezone here. initdb already writes the machine's own zone (e.g.
# 'Asia/Calcutta'). 'localtime' is not a zone PostgreSQL accepts, so the
# 2026-08-31 line that set it made postgresql.conf invalid and the cluster
# refused to start - every fresh install failed at "start cluster" until 2026-10-14.

"@
Add-Content -Path $conf -Value $pgLogSettings

# 2b. Memory sized from this machine's RAM (perf audit 2026-12-03, P-2). Written
#     BEFORE the first start, so a fresh install needs no restart for it. Until
#     then every install ran PostgreSQL on its built-in defaults (shared_buffers
#     128 MB, work_mem 4 MB) whatever the server's RAM. A tuning step: if it
#     cannot run, the install carries on with the defaults (they work, slower).
& (Join-Path $PSScriptRoot 'set-pg-memory.ps1') -DataDir $DataDir
if ($LASTEXITCODE -ne 0) { Write-Host "WARNING: PostgreSQL memory left at its defaults (set-pg-memory exit $LASTEXITCODE). Run scripts\set-pg-memory.ps1 -DataDir `"$DataDir`" later and restart DigiLogDB." -ForegroundColor Yellow }

# The superuser password is in PGPASSWORD only for the length of one psql call, so
# no other child (node / prisma in apply-schema) ever inherits it.
function Psql($db, $sql) {
  $env:PGPASSWORD = $SuperPassword
  try { & $psql -X -h localhost -p $Port -U $SuperUser -d $db -v ON_ERROR_STOP=1 -qtAc $sql }
  finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
  # Only for SQL without a secret: the failure line prints the statement.
  if ($LASTEXITCODE -ne 0) { Write-Host "psql failed: $sql" -ForegroundColor Red; & $pgctl -D $DataDir stop -m fast | Out-Null; exit 1 }
}

# SQL that carries a password: sent on psql's STDIN (never its command line, which
# any local user can see in the process list), nothing printed but a line with the
# passwords masked, and the session tells the server never to write the statement
# to its own log (log_min_error_statement would log it on an error).
function Invoke-SecretSql([string]$sql, [string]$what) {
  $env:PGPASSWORD = $SuperPassword
  try {
    $script = "SET log_min_error_statement TO panic;`nSET log_min_duration_statement TO -1;`nSET log_statement TO 'none';`n$sql`n"
    $out = $script | & $psql -X -h localhost -p $Port -U $SuperUser -d postgres -v ON_ERROR_STOP=1 -qtA -f - 2>&1
    $code = $LASTEXITCODE
  } finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
  if ($code -ne 0) {
    $said = ($out | ForEach-Object { "$_" }) -join ' '
    foreach ($s in @($AppPassword, $AppPassword.Replace("'", "''"), $SuperPassword)) { if ($s) { $said = $said.Replace($s, '********') } }
    Write-Host "FAILED: $what (psql exit $code). psql said (passwords masked): $said" -ForegroundColor Red
    & $pgctl -D $DataDir stop -m fast | Out-Null; exit 1
  }
}

# From `pg_ctl start` on, EVERY way out of this script must pass the finally below
# (an `exit` inside try runs it too). The postmaster inherits this process's
# handles - Setup's output pipe included (installer/run-setup-script.iss) - and
# Setup waits until every holder of that pipe has gone. A cluster left running
# here = Setup stuck on "Setting up the FMS database..." with no error shown
# (installer/test harness, mode 'orphan'). So the start is INSIDE the try: a start
# that fails or times out while the postmaster is still coming up is stopped too.
# install.ps1 always passes -StopWhenDone; without it (dev use) nothing is stopped.
try {
  # 3. Start the cluster
  Run $pgctl @('-D', $DataDir, '-l', $pgLog, '-w', 'start') "start cluster on :$Port"

  # 4. App role + database. The cluster is brand new (a non-empty data dir is refused
  #    above), so the role cannot exist yet unless it IS the superuser, which is
  #    refused above too. No DO $$ block: a typed password holding $$ would end it.
  #    In a standard string only ' needs doubling (standard_conforming_strings is on).
  Write-Host "==> create role + database" -ForegroundColor Cyan
  $roleExists = Psql 'postgres' "SELECT 1 FROM pg_roles WHERE rolname='$AppRole';"
  if (-not $roleExists) {
    Invoke-SecretSql "CREATE ROLE $AppRole LOGIN PASSWORD '$($AppPassword.Replace("'", "''"))';" "create the database account '$AppRole'"
  }
  $exists = Psql 'postgres' "SELECT 1 FROM pg_database WHERE datname='$AppDb';"
  if (-not $exists) { Psql 'postgres' "CREATE DATABASE $AppDb OWNER $AppRole;" }

  # 5. Extensions BEFORE migrate (baseline uses ltree/pgcrypto, doesn't create them)
  Write-Host "==> apply extensions.sql" -ForegroundColor Cyan
  $env:PGPASSWORD = $SuperPassword
  try { & $psql -X -h localhost -p $Port -U $SuperUser -d $AppDb -v ON_ERROR_STOP=1 -q -f (Join-Path $ApiDir 'prisma\sql\extensions.sql') }
  finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
  if ($LASTEXITCODE -ne 0) { Write-Host "extensions failed" -ForegroundColor Red; & $pgctl -D $DataDir stop -m fast | Out-Null; exit 1 }

  # 6 + 7. migrate deploy + seed via the shared, customer-safe apply-schema step
  #        (bundled node.exe only; npx/tsx dev fallback). Fresh + upgrade both go
  #        through apply-schema.ps1 so they can never drift. See EXE-PACKAGING-PLAN M6.
  $schemaArgs = @{ NodeExe = $NodeExe; ApiDir = $ApiDir; DatabaseUrl = $dbUrl; AdminPassword = $AdminPassword }
  if ($UseInstallBaseline) { $schemaArgs['UseInstallBaseline'] = $true }
  & (Join-Path $PSScriptRoot 'apply-schema.ps1') @schemaArgs
  if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: apply-schema" -ForegroundColor Red; & $pgctl -D $DataDir stop -m fast | Out-Null; exit 1 }

  # 8. Verify
  $roleCount = Psql $AppDb "SELECT count(*) FROM roles;"
  $adminCount = Psql $AppDb "SELECT count(*) FROM users WHERE username='superadmin';"
  if ($UseInstallBaseline) {
    # The baseline is what makes tablet access and e-signatures match the
    # approved setup; a seed that silently skipped it must not pass as success.
    $baselineRows = Psql $AppDb "SELECT count(*) FROM system_config WHERE config_key IN ('tablet-access','action-reauth');"
    if ("$baselineRows".Trim() -ne '2') {
      Write-Host "FAILED: install baseline not applied (tablet-access / action-reauth missing)." -ForegroundColor Red
      exit 1
    }
  }
  Write-Host "`nProvisioned OK - roles=$roleCount, superadmin=$adminCount, db=$AppDb @ :$Port" -ForegroundColor Green
  if ($EnvOut) { Set-Content -Path $EnvOut -Value "DATABASE_URL=$dbUrl" -Encoding ascii; Write-Host "Wrote $EnvOut" }
}
finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  if ($StopWhenDone) {
    # -w: wait for shutdown to complete, so postmaster.pid is gone before the
    # caller registers/starts the Windows service over the same data directory.
    Write-Host "==> stopping cluster (StopWhenDone)" -ForegroundColor Cyan
    & $pgctl -D $DataDir -m fast -w stop | Out-Null
  }
}
exit 0  # explicit success so callers reading $LASTEXITCODE are not misled by stale codes
