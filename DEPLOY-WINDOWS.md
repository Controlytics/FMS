# DigiLog — Windows Deployment (pointer)

> **This manual deployment guide has been retired.** DigiLog now ships as a packaged
> **`FMS-Setup-<ver>.exe`** (Inno Setup; named `DigiLog-Setup-<ver>.exe` up to 1.1.2) installer that bundles its own portable PostgreSQL,
> writes its runtime config, provisions the database, and registers Windows services — the customer
> installs nothing else. The old manual flow this file used to describe (install external
> PostgreSQL + TimescaleDB + Mosquitto by hand, run `install-on-target.ps1` /
> `install-mosquitto.ps1` / `package-for-production.ps1`) is gone: those scripts were removed
> 2026-07-04, and TimescaleDB / MQTT / Redis were removed earlier (see below).

## Where the deployment docs live now

| You want to… | Read |
|---|---|
| **Deploy DigiLog on a customer / on-prem Windows box** (the runbook) | **`docs/PHARMA_DEPLOYMENT_21CFR.md`** — `.exe` installer, internal-CA HTTPS, no reverse proxy, 21 CFR Part 11 controls, step-by-step runbook, tablet/APK + root-CA trust |
| **Understand what the installer bundles and how it's built** (internals) | **`tasks/EXE-PACKAGING-PLAN.md`** — milestones M0–M8; the build + install + upgrade scripts |
| **Build the installer** | `scripts/build-installer.ps1` (→ `build-bundle.ps1` → stage runtime + portable Postgres + WinSW → Inno `ISCC` → `Setup.exe`) |
| **Provision / register / upgrade at install time** (run by the installer) | `scripts/install.ps1` → `provision-db.ps1` + `register-services.ps1`; upgrades via `scripts/upgrade.ps1` |
| **Smoke-check a running deployment** | `scripts/verify-windows-deployment.ps1` (API `/api/health`) |
| **Restore the database from a nightly / pre-upgrade / downloaded backup of any size** (since 2026-12-17 the Backup page restores any size: over 100 MB through the server tool, DECISIONS #91) | **`docs/RESTORE-LARGE-DATABASE.md`**: operator guide for `scripts/restore-database.ps1` (D-DB-6, 2026-10-22; §1a the in-app path) |

## What the current stack is (and isn't)

- **Two components on the server:** PostgreSQL 18 (single database: `dfms` on an install made by FMS-Setup 1.2.1 or later, `digilog_db` on older installs and on the dev PC — an upgrade never renames it; the name in use is the one in `C:\ProgramData\DigiLog\config\digilog.env` `DATABASE_URL`) and one Node process — the Fastify API serves the built SPA on `:3000` (HTTPS). There is no job queue: five scheduled jobs run in-process (node-cron), plus Windows Scheduled Tasks for the nightly DB backup and the certificate check (and two on-demand restart tasks used only by the Services page).
- **Services:** the installer registers `DigiLogDB` (bundled Postgres) and `DigiLogAPI` (WinSW) as auto-starting Windows services.
- **Data survives upgrades:** program files in `C:\Program Files\DigiLog`, data + secrets in `C:\ProgramData\DigiLog`. `upgrade.ps1` is data-safe (pg_dump backup → forward-only `prisma migrate deploy`, never `db push`).
- **Backups in the data root, report copies on D: (operator 2026-12-08; backups moved back 2026-12-14, DECISIONS #72).** Every database backup goes to **`C:\ProgramData\DigiLog\backups`** (`<DataRoot>\backups`), as the approved OQ script TS-01 12.12 says, and a copy of every report a user downloads to **`D:\FMS-reports\<report type>\`** (`BACKUP_DIR` / `REPORT_COPY_DIR` in `digilog.env`; `scripts/data-folders.ps1`). From 2026-12-08 to 2026-12-14 a fresh install put the backups in `D:\FMS-backups`; the next upgrade sets `BACKUP_DIR` back to the data root, and the backups already on D: stay there.
  - **D: must be a local fixed disk** (for the report copies). The API runs as SYSTEM, which cannot see a mapped drive. Setup (`InitializeSetup`) and `install.ps1` refuse a fresh install without one.
  - **Both folders are locked to SYSTEM + Administrators**: a backup is the whole database, a report copy is a GMP record. Open them as an administrator.
  - **Nightly backup** (`DigiLog Nightly Backup`, 01:30) keeps the backups of the newest **14 days that have one** (`backup-retention.ps1`): the 15th day's backup deletes the oldest day's file, only after the new one was written and checked. `pre-upgrade-*` / `pre-restore-*` files are never deleted. `C:\ProgramData\DigiLog\backups\LAST-BACKUP-STATUS.txt` says whether the last run worked (OK or FAIL, time, file, size, detail).
  - **Report copies are never deleted by FMS.** The server keeps the file the browser saved, byte for byte, tied to the signed export (`POST /api/audit/report-copy`); a failed copy leaves the user their file and shows "Server copy not saved" (the reason is in `logs\app\error`).
  - **Uninstall never removes either folder** (`-PurgeData` keeps the backups folder inside the data root). An upgrade of an older server adds the two keys (backups in `<DataRoot>\backups`; report copies on D:\ when usable, otherwise `<DataRoot>\reports` with a warning) and locks both folders.
- **Setup records what it did (1.2.3, 2026-10-23):** everything `install.ps1` / `upgrade.ps1` print goes to `C:\ProgramData\DigiLog\logs\install-<stamp>.log` / `upgrade-<stamp>.log`. A failed step shows its FATAL lines and the log path, ends on "Setup did not finish" and exits with code 10 (`installer/run-setup-script.iss`). The superadmin password is never on a command line or in a log (earlier Setups left it in `%TEMP%\Setup Log *.txt` — see CHANGELOG 1.2.3). A first install that stopped before its database was set up leaves `config\install-incomplete`; Setup refuses to run over it until the folder is cleared.
- **PostgreSQL memory is sized from the server's RAM (2026-12-03, perf audit P-2).** `scripts/set-pg-memory.ps1`
  writes ONE marked block at the end of `C:\ProgramData\DigiLog\db\postgresql.conf`: `shared_buffers` 25 % of RAM
  (128 MB – 8 GB), `effective_cache_size` 50 %, `work_mem` 16 MB (8 MB below 8 GB RAM), `maintenance_work_mem` 5 %
  (64 MB – 1 GB). Before this every install ran on PostgreSQL's defaults (128 MB / 4 MB) whatever the RAM. A fresh
  install writes it before the first start; **an upgrade writes it and restarts the DigiLogDB service once (a few
  seconds, the API is already stopped)** — only when the block actually changed; if PostgreSQL will not start with
  it, the previous `postgresql.conf` (kept as `postgresql.conf.before-memory`) goes back and the upgrade continues on
  the old settings. After a RAM change: run the script (as Administrator, `-DataDir C:\ProgramData\DigiLog\db`) and
  restart DigiLogDB. The upgrade and `restore-database.ps1` also run `ANALYZE` (fresh planner statistics; never fatal).
- **What Setup asks on a FRESH install (1.1.0 rebuilt 2026-12-04; an upgrade asks none of it):** the database
  administrator's name (default `postgres`) and password — the PostgreSQL superuser; **not stored anywhere, IT must
  keep it**; the password of the FMS database account `digilog` (stored in `digilog.env`, must differ); the
  superadmin password; optional server NAMES (e.g. `fms.company.local`, added to `digilog-addresses.ini` beside the
  LAN IP); and the HTTPS certificate — the FMS's own, or IT's as a `.pfx/.p12`, a certificate (`.crt/.cer/.pem/.der`)
  + `.key`, or a `.p7b/.p7c` + `.key`, with optional intermediate / root files and a password. IT's certificate is
  switched to after FMS first answers on its own; if it cannot be used, Setup shows the reason, FMS keeps its own
  certificate and the install completes (change it later: Start menu → FMS → **Change SSL certificate**). For a
  company certificate Setup names the ROOT file the tablets must trust (not the "Install tablet certificate" one).
  `digilog.env` and the two certificate private keys are readable only by SYSTEM and Administrators (also applied by
  every upgrade).
- **Back up `digilog.env` (2026-12-12, DB-10).** It holds `CONFIG_SECRET_KEY`, the key the e-mail, SMS and directory
  (LDAP) passwords are stored scrambled with; Setup writes it, an upgrade adds it to an older install (the API then
  scrambles the stored passwords at its first start) and never changes it. The key is NOT in the database or in
  backups. A server rebuilt without it, or a backup restored on another server, cannot read those passwords: the
  Super Admin dashboard names each one and its page, and it must be typed again. Keep a copy of `digilog.env` with the
  backups, stored separately from them. The API will not start without the key. **Going back to an older FMS
  version:** always restore the pre-upgrade backup with it (it still holds the passwords as typed); an older version
  on the upgraded database reads the scrambled text as the password, and e-mail, SMS and directory sign-in fail.
- **Check code (2026-12-11, INF-05):** every `FMS-Setup-*.exe` and APK build has a `.sha256` file beside it. Send it
  separately from the file; on the customer PC, `Get-FileHash <file> -Algorithm SHA256` must show the same value.
- **Services page (Super Admin, 2026-12-04):** shows `DigiLogAPI`, `DigiLogDB`, the six in-app jobs and the two
  scheduled tasks; Restart API / database (through the on-demand tasks `DigiLog Restart API` / `DigiLog Restart
  Database`), stop / start / run now a job or task. Each action asks for a reason and the password, and is audited.
- **Login page "Version":** a fresh install shows the installer's `-AppVersion` (stamped into the staged `install-baseline.json` by `build-installer.ps1`); an upgrade keeps the site's own Configuration → Branding value.
- **HTTPS is required for the APK** — use an internal-CA cert bound to an internal DNS hostname (or the mkcert dev certs with `rootCA.pem` trusted on each tablet). See `docs/PHARMA_DEPLOYMENT_21CFR.md` §3.2.
- **Server addresses live in ONE file (2026-10-10):** `C:\ProgramData\DigiLog\config\digilog-addresses.ini` — every name/IP the server is reached by and its port. Edit it from Start menu → FMS → **Edit server addresses**, then **Apply server addresses** (asks for Administrator): certificate, `PORT`, `ALLOWED_ORIGINS`, firewall, shortcut, API restart. A mistake in the file changes nothing. Created on install; created + applied on upgrade for older installs.
- **Server IP changes (DHCP) are handled (2026-10-10).** `scripts/issue-lan-cert.ps1` (run by install AND upgrade) issues the server certificate for the LAN's whole /24 (x.y.z.1-254) from the install CA, so any new DHCP address is already covered; the tablet then finds the server again on its own (or via **Find server** on the Server Address screen). If the PC moves to a DIFFERENT network (e.g. 192.168.1.x → 10.0.0.x), the **"DigiLog Certificate Check"** scheduled task (2026-10-31; at startup + whenever a network connects, `scripts/check-lan-cert.ps1`) re-issues the certificate for the new range from the SAME install CA and restarts the API, so nothing is needed on the server; the tablet finds the server itself when it is on that network too (or press **Find server**). Add any new NAME to `digilog-addresses.ini` and run **Apply server addresses** (that Start-menu shortcut failed before doing anything on every install from 2026-10-10 until Setup 1.1.0 of 2026-10-31: PS 5.1 `$PSScriptRoot` in a `param()` default). See `tasks/AUTO-IP-RECOVERY-PLAN.md`.
- **A new install starts with the approved setup, and an upgrade never overwrites it (2026-10-14).** A fresh install seeds the roles, role configs, re-auth (e-signature) and tablet access, plus 30 settings, from `apps/api/prisma/install-baseline.json`. That file is exported from the reference PC by `prisma/export-install-baseline.ts` through an allowlist: no credentials, no IPs, no master data, no users except `superadmin`. Every seed write is create-only, so an upgrade keeps each site's own roles and settings. Before this, every upgrade reset `action-reauth` to `{}` (e-signature off) and reset the built-in roles. Re-export and review the diff whenever the approved role matrix changes; `src/__tests__/install-baseline.test.ts` guards the file.
- **Tablets without a certificate install (2026-10-19):** build that site's own app with the server's certificate authority inside. Copy `C:\ProgramData\DigiLog\certs\rootCA.pem` and `server.crt` (never `rootCA.key`) from the server to the build PC, then run `powershell -ExecutionPolicy Bypass -File scripts\build-site-apk.ps1 -RootCa <rootCA.pem> -ServerCert <server.crt> -Site <name>`. For a COMPANY certificate give the company ROOT as `-RootCa` (a binary `.cer` is fine) and its server certificate WITH the intermediates as `-ServerCert` (accepted since 2026-10-31; `-CheckOnly` checks without building). Install `dist\site-apks\FMS-<name>.apk` on the tablets; it installs as an update over the general app. Rebuild it only if that site's certificate authority is re-created, never for an IP change. Build every site app on the same PC (same signing key), or the tablets must uninstall first and lose unsynced offline work. **Since 2026-12-10 (FE-01) a site app trusts ONLY that site's authority** — not Android's public ones, not one installed on the tablet — so a server certified by anything else is refused. Two consequences: a site whose server certificate comes from a PUBLIC authority (GlobalSign, DigiCert, …) is refused by the build and uses the general `DigiLog-FilterOps.apk`; and when IT moves the server to another authority, the tablets cannot reach it until a new site app is installed (build it BEFORE the switch). Site apps built before 2026-12-10 still trust the public list: rebuild them.
- **Setup refuses a data folder Windows has no record of (2026-12-10, INF-01(c)).** An upgrade happens only when Windows records that FMS was installed with that data folder (`HKLM\SOFTWARE\Controlytics\FMS`, value `DataRoot`, written at the end of every install and upgrade; an install from before then is found through Setup's own uninstall entry). Otherwise Setup stops at once: *"The folder … holds FMS settings, but Windows has no record that FMS was ever installed on this computer."* — a `digilog.env` any Windows user could have created. **If FMS was never installed there:** delete the folder and run Setup again. **If it was** (an install from before 2026-12-10 that was uninstalled with its data kept): after checking the folder really is that install's, run as Administrator `reg add "HKLM\SOFTWARE\Controlytics\FMS" /v DataRoot /t REG_SZ /d "C:\ProgramData\DigiLog" /f /reg:64` and run Setup again. When a data folder is deleted BY HAND, delete the record too: `reg delete "HKLM\SOFTWARE\Controlytics\FMS" /f /reg:64`.
- **Company / bought HTTPS certificate (2026-10-31): Start menu → FMS → *Change SSL certificate*** (`scripts/set-certificate.ps1`, asks for Administrator). Pick the `.pfx` (or `.crt` + `.key`) from IT; it checks the pair, the full chain (intermediates included - Android never fetches one), the root and the names BEFORE changing anything, switches `TLS_KEY_PATH`/`TLS_CERT_PATH`, restarts the API, checks the certificate actually served and rolls back by itself. Option 2 goes back to the FMS's own certificate; option 3 only checks a file. Tablets trust the ROOT: a renewal under the same company root needs nothing on any tablet. Changes are logged in `C:\ProgramData\DigiLog\logs\certificate-changes.log`; the Super Admin dashboard warns 14 days before the certificate expires. A company certificate names the company's server names, not localhost: after a switch (and at every **Apply server addresses**) the FMS shortcut opens the first `[server]` name it covers. To open FMS with no port (`https://<name>`), set `api = 443` under `[ports]` and Apply; every address FMS writes then leaves out `:443` (2026-12-08). Health checks in install / upgrade / restore never check the certificate (`scripts/health-probe.ps1`), so a company certificate no longer makes an upgrade report "did NOT finish".
- **The tablet APK ships inside Setup.exe** (`C:\Program Files\DigiLog\tablet\FMS.apk`, Start menu → FMS → *Tablet app*). Rebuild `DigiLog-FilterOps.apk` before building the installer if the web UI changed.
- **Not used anymore — do NOT install:** TimescaleDB (dropped 2026-06-11), Mosquitto / any MQTT broker / EMQX (removed 2026-06-17), Redis / Memurai (removed 2026-05-01), Microsoft Edge / Chromium (the server-side reports PDF engine that needed it was removed 2026-07-04). There are no `TSDB_*`, `MQTT_*`, `EMQX_*`, `UNS_*`, or `MOSQUITTO_*` env keys — see `apps/api/.env.example`.

## Historical upgrade caveats (no longer apply to installer-managed databases)

The retired guide's "Phase 8.7 release notes" covered one-time manual-upgrade caveats for environments
that had been hand-migrated via `prisma db push` before 2026-05-03:

- the `20260503162127_capture_schema_vs_db_drift` drift migration needing `prisma migrate resolve --applied` on populated DBs,
- pre-8.7 tablet offline queues (`tapeVersion: null`) 400-ing on first sync after the APK upgrade,
- the 2026-05-04 audit-hardening cutover (`OFFLINE_REPLAY_SECRET`, `audit_hash_chain` migration, `GET /api/audit/verify-chain`, `offline-grant` flow).

These do **not** apply to installer-managed databases (fresh installs are greenfield — every migration
applies in order; upgrades run forward-only `migrate deploy` on a DB the installer created). The full
narrative is preserved in **`CHANGELOG.md`** (search "Phase 8.7", "audit hash chain", "OFFLINE_REPLAY_SECRET").
