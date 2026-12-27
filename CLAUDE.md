# DigiLog — CLAUDE.md

## Project
DigiLog (21cfrlogbook) — IoT data logging platform with 21 CFR Part 11 compliance and an integrated Digital Filter Management System for pharmaceutical cleanrooms.

## Repository
- **Remote:** github.com/Controlytics/FMS.git (private; `origin`). Mirrored from github.com/pankajexa/21cfrlogbook 2026-10-06, kept locally as remote `pankajexa`.
- **Active branch:** `RFID` (feature work) → merges to `DigitalFMS` → `main`

## Monorepo Structure
```
apps/api/         — Fastify backend (TypeScript, port 3000)
apps/web/         — React SPA (Vite, port 5175 dev)
apps/android/     — Capacitor Android wrapper (DigiLog-FilterOps.apk)
rfid_scan_app/    — Native Kotlin RFID scanner (KC-series UHF readers)
packages/shared/  — Permissions (106), privileges (87), reauth (127), sidebar items (27), zod schemas
docs/             — Project docs (current)
(old/            — archived superseded docs: moved out of the repo 2026-10-19 to `C:\Users\hello\21cfrlogbook-archive-2026-10-19` (still in git history: `git show a6e404a:<path>`))
future/           — Forward-looking design notes
```

## Local Dev Environment (Windows)
The app runs ONLY on local Windows for development. There is no live EC2 / Linux production environment to push to.

- Node.js 20+, PostgreSQL 18
- **No Redis dependency.** Phase 2 of windows-friendly-rewrite moved the job
  queue to graphile-worker on Postgres. Phase 4 (2026-05-01) retired Redis
  for pub/sub too (in-process EventEmitter bus); `ioredis` is no longer in
  package.json. Those pub/sub consumers (WebSocket events, pipeline tracing,
  debug recorder) were all torn out in Phase 6/7, and the now-orphaned bus
  (`lib/internal-bus.ts`) + the `@fastify/websocket` plugin were removed
  2026-07-03 as dead code — there is no pub/sub layer anymore.
  (The device-RPC correlation cache `lib/rpc-cache.ts` was removed 2026-07-01
  as dead code — its only consumer, the data-ingestion MQTT RPC handler, went
  in the Phase 7 tear-out.)
- **No TimescaleDB or MQTT dependency** (removed 2026-06-11..2026-06-17 — see
  Phase 7 below). `digilog_tsdb` database dropped, `packages/db` workspace
  deleted, `mqtt` + `aedes` + `@types/pg` deps uninstalled, Mosquitto Windows
  service removed. 47 transitive npm packages dropped with the cleanup.
- Convenience: `start-digilog.bat` / `stop-digilog.bat`
- API runs via `tsx watch` in dev (no PM2 locally), Vite serves frontend
- See `LOCAL_SETUP_WINDOWS.md` and `DEPLOY-WINDOWS.md` for full details

## Build Commands
```bash
# Backend (dev — auto-reload)
cd apps/api && npx tsx watch src/app.ts

# Backend (prod-style local build)
npx tsc -p apps/api/tsconfig.json && node apps/api/dist/app.js

# Frontend (dev)
cd apps/web && npx vite --host

# Frontend (build)
cd apps/web && npx vite build

# Shared packages
npm run build -w @digilog/shared && npm run build -w @digilog/queue

# APK (RELEASE build, FMS release key, checked; 2026-12-10 INF-04) -> DigiLog-FilterOps.apk
# (+ DigiLog-FilterOps.apk.sha256, the check code to send separately; INF-05, 2026-12-11. Setup.exe and site APKs too.)
powershell -ExecutionPolicy Bypass -File scripts/build-apk.ps1
```

## Default Login
- **Username:** `superadmin`
- **Password:** `Admin@123` (forced change on first login)

## Key Local URLs
- App: http://localhost:5175 (Vite dev)
- API: https://localhost:3000 — `API_HTTPS=true` in `apps/api/.env` (mkcert certs at `certs/server.{key,crt}` rooted by `certs/rootCA.pem`)
- Swagger: https://localhost:3000/docs — **opt-in and fail-closed**: served only when
  `API_DOCS=on` is set in `apps/api/.env` (it is, locally). `NODE_ENV` has no say.
  Unset it and `/docs` is not registered at all, answering like any unknown path.
  Security assessment 2026-08-17, F-01 / API-07. Never enable on a customer machine.

### TLS notes
- **APK requires HTTPS** — plain HTTP causes a Capacitor TLS parse error on login. Tablet must trust `rootCA.pem` (Settings → Security → Install certificate) — **or, since 2026-10-19, use a per-site APK that has it built in:** `scripts/build-site-apk.ps1 -RootCa <site rootCA.pem> -ServerCert <site server.crt> -Site <name>` → `dist\site-apks\FMS-<name>.apk`. It REPLACES `res/raw/rootca.pem` for the build — **since 2026-10-21 that tracked file is an inert placeholder authority (key destroyed), so the general APK / Setup.exe trust no dev CA; a dev tablet against this PC needs `-RootCa $env:LOCALAPPDATA\mkcert\rootCA.pem -ServerCert certs\server.crt -Site DevPC` or the CA installed by hand** — restores it in `finally`, refuses a private key / non-CA / expired file, and proves the APK differs from `DigiLog-FilterOps.apk` only in that file + `META-INF/*`. **Since 2026-12-10 (FE-01, DECISIONS #63) a site APK trusts ONLY its site** (also swaps in `apps/android/site-apk/network_security_config.xml`: no `system`, no `user`), refuses a PUBLIC authority (that site uses the general APK), and the proof also allows the network rules file; a site whose CA changes cannot reach its server until the new site APK is installed. Since 2026-12-10 (INF-04) a RELEASE build signed with the FMS release key in `%USERPROFILE%\fms-signing` (was this PC's `~/.android/debug.keystore`), like the general APK (`scripts/build-apk.ps1`); the script refuses a debug-built base — an APK signed with another key will not update the installed app (uninstall = offline queue lost); back that folder up. Rebuild only when the site CA changes, never for an IP change. Guard: `routes/mobile/__tests__/site-apk-certificate.test.ts`. `apps/web/.env.production` is **`skip-worktree` and tracked blank** on purpose (no dev's IP in the repo); it is set locally only (currently `https://192.168.1.53:3000`, = this PC's static IP). **The baked value only affects a FRESH install** — `getApiBase()` (`apps/web/src/lib/api-base.ts`) reads `localStorage['digilog.serverUrl']` FIRST, so a tablet with an existing Server Address keeps using it across APK updates; change it on-device. See the network IP-change runbook in memory.
- **Browser dev** — `http://localhost:5175 → https://localhost:3000` is fine (browser allows it; no mixed-content issue for fetch).
- **Certificate chosen in Setup (2026-12-04, fresh install only):** Setup's pages take the FMS's own, a `.pfx/.p12`, a
  certificate (`.crt/.cer/.pem/.der`) + `.key`, or a `.p7b/.p7c` + `.key` (+ intermediate / root files, password), and
  optional server NAMES (into `digilog-addresses.ini`). `install.ps1` applies it with `set-certificate.ps1 -Yes` only
  after FMS answers on its own certificate; a refused certificate is a WARN and FMS keeps its own (operator decision,
  DECISIONS #51). The page rules live in `installer/setup-rules.iss` and are held against `address-config.ps1`
  `Get-DigilogServerNameProblem` by `installer/test/test-run-setup-script.ps1`. Setup's typed secrets (database
  administrator + `digilog` account + superadmin + certificate passwords) travel ONLY as `FMS_SETUP_*` environment
  variables that `install.ps1` deletes before any child process (`windows-scripts.test.ts`). Since 2026-12-15 (INF-13,
  DECISIONS #82) `apply-schema.ps1` (run IN its caller's process) puts `DATABASE_URL` / `INITIAL_ADMIN_PASSWORD` /
  `SEED_INSTALL_BASELINE` back as they were once migrate + seed end, and `upgrade.ps1` drops `PGPASSWORD` right after
  each psql / pg_dump: a later child of Setup inherits none of them.
- **Company / bought certificate on an installed server (2026-10-31):** Start menu "Change SSL certificate"
  (`scripts/set-certificate.ps1` + `check-certificate.mjs`) — never hand-edit `TLS_KEY_PATH`/`TLS_CERT_PATH`. It
  refuses a key mismatch, a missing intermediate (Android never fetches one), no trusted root, no name of this
  server, expiry; then switches, checks the SERVED certificate and rolls back by itself. `-UseBuiltIn` returns to
  the FMS certificate. Tablets trust the ROOT: a renewal under the same root needs nothing on any tablet. Every
  install / upgrade / restore / apply-addresses health probe goes through `scripts/health-probe.ps1` (127.0.0.1,
  NO certificate check — a company certificate names neither 127.0.0.1 nor localhost). The Super Admin dashboard
  warns 14 days before the served certificate expires (`GET /api/system-health/certificate`).
- **Windows PowerShell 5.1 traps in the shipped scripts** (locked by `apps/api/src/lib/__tests__/windows-scripts.test.ts`):
  `$PSScriptRoot` is EMPTY in an advanced script's `param()` defaults (Start menu "Apply server addresses" never ran
  2026-10-10 → 10-31) — resolve defaults in the body; a native tool's stderr becomes a terminating error under
  `'Stop'` once the output is captured — call OpenSSL through `Invoke-Ssl` / `Invoke-Native`; every sibling a
  shipped script calls must be in `build-installer.ps1`'s staging list.
- **Verify TLS up** — `curl -sk -o /dev/null -w "%{http_code}" https://localhost:3000/health` should return a code (even 401 means TLS is up).
- **Don't use HTTPS with self-signed in Capacitor *dev* mode** — WebView's `fetch()` rejects self-signed certs (Capacitor's `BridgeActivity` overrides the WebViewClient after `onCreate`). Keep dev cleartext if testing in-WebView, or install root CA on the device.

## System Stats (current — 2026-06-17, verified post data-ingestion + TimescaleDB removal)
- **Backend:** **35** API modules under `apps/api/src/modules/` (2026-12-04: +`services`, the Super Admin Services page; 2026-12-03: −`guest`, the guest filter cleaning request was removed; 2026-12-01: +`ahu-state`, +`fcr`; verified `ls`), 200+ endpoints (verified `ls` 2026-07-04). 2026-06-11..2026-06-17 dropped 4 modules (`data-ingestion`, `uns`, `connectivity`, `queries`) and re-added `debug-traces` (now reads from `audit_trail` instead of dropped `ts_pipeline_traces`). **2026-07-04 dropped 2 modules** (`reports`, `report-templates`) as dead code — the orphaned report generate/sign engine; the active `report-reviews` module + the report-config defs (`report-page-titles`, `report-labels`, `report-signatories`) SURVIVE.
- **Database:** **66 Prisma models, 24 enums** (2026-12-15: `ahu_state_requests.ahu_id` ON DELETE RESTRICT, was CASCADE,
  so deleting an AHU row can never erase its signed ON/OFF requests; migration `20261215090000_ahu_state_requests_restrict`,
  safe to run twice; DB-13, DECISIONS #82; drift guard PASS, 307 objects) (2026-12-10: +`AuditChainHead` / `audit_chain_head`, gap-free audit chain positions, + the `audit_trail_no_truncate` trigger, migration `20261210090000_audit_chain_head_and_no_truncate`; + unique `users_username_lower_key` and partial `users_ldap_dn_lower_key`, migration `20261210091000_username_case_insensitive`; drift guard PASS, 307 objects) (2026-12-03: +`CacheVersion` / `cache_versions`, the change counters of the shared reference-list cache, + 2 functions and 10 commit-time triggers; migration `20261203090000_reference_list_cache_versions`; drift guard PASS, 290 objects) (2026-12-03: `NotificationType` −`GUEST_CLEANING_REQUEST` with the guest filter cleaning request; migration `20261203120000_remove_guest_cleaning_request`, enums still 24) (2026-12-01: +`AhuStateRequest`, `FcrRequest`, `FcrItem`; `ahus.running_state` + `cleaning_cycles.fcr_item_id`; +6 `NotificationType` values; migrations `20261201090000_ahu_running_state_and_fcr` + `20261201091000_ahu_fcr_notification_types`; drift guard PASS); **2026-09-04 filter creation workflow:** +16 columns on `AssetInstance` (`approvalStatus` + submitted/reviewed/approved/rejected attribution), purely additive. `approvalStatus` REUSES `PmEntryApprovalStatus` (no new enum — `ReplacementEntry` already reuses it) and **defaults to APPROVED**, so all 511 existing rows and every non-filter asset (Block/Area/AHU) are untouched and operable. Migration `20260904064500_filter_approval_workflow`; drift guard PASS. **TimescaleDB DROPPED entirely** (was 6 hypertables — `ts_telemetry`, `ts_attributes`, `ts_checklist_responses`, `ts_device_events`, `ts_binary_data`, `ts_pipeline_traces`). Only `digilog_db` (Prisma) + `digilog_test_db` remain. **2026-06-11..2026-06-17 dropped 6 models** (`DeviceCredential`, `UnsMapping`, `ConnectivityStatus`, `DataStream`, `DeadLetterQueue`, `IngestionSystemConfig`) and 33 rows of dead ingestion config. TemplateKind is a lookup table (admin-editable since Step 1); not an enum. Phase A.3 added `FilterProfileVersion` sidecar; Phase A.4 added `EquipmentGroupVersion` sidecar; Step 4 (2026-05-02) replaced `FilterProfile.applicableTemplates` JSONB array with the `FilterProfileApplicableTemplate` join table. Audit C3 (2026-05-04) added `audit_trail.previous_checksum` + `chain_position BIGSERIAL` for tamper-evident hash chain. **2026-05-17 dropped 5 models** (`RuleChain`, `RuleChainVersion`, `RuleNode`, `RuleNodeConnection`, `Alarm`). **2026-07-01 dropped 2 orphaned tables** (`QrCode`/`qr_codes`, `LatestTelemetry`/`latest_telemetry` — both 0 rows, no FKs; the QR module went 2026-06-06 and the telemetry pipeline went in Phase 7, but the model+table lingered). Migration `20260701071802_drop_qrcode_latesttelemetry`; drift guard PASS. **2026-07-04 dropped 2 more orphaned tables** (`ChecklistReview`/`checklist_reviews`, `ElectronicSignature`/`electronic_signatures` — both 0 rows, 0 code refs, no relations; introduced with the data-ingestion feature set and stranded by the Phase 6/7 tear-outs: ChecklistReview linked to the dropped `ts_checklist_responses` hypertable, ElectronicSignature keyed off the removed `Alarm.id`/`ChecklistReview.id`. Live e-signature surface uses `ReportReview` + the hash-chained `audit_trail`). Migration `20260704062157_drop_checklistreview_electronicsignature`; drift guard PASS. **2026-07-04 dropped 4 models** (`ReportTemplate`, `ReportTemplateVersion`, `ReportInstance`, `ReportSignature`) + 2 enums (`ReportTemplateStatus`, `ReportStatus`) with the reports generate/sign tear-out (`ReportSignature` was orphaned — only the deleted reports module wrote it; the active e-signature surface is `ReportReview`). Migration `20260704121326_drop_reports_generate_sign`. **2026-08-26 recurring PM schedules + missed-PM gate:** +1 enum (`DeviationClosureKind`, 23->24), +13 nullable columns - `PmSchedule.{frequencyDays,anchorDate,seriesId}`, `PmScheduleEntry.{skippedAt,skippedBy,skippedByName,skipReason,lateReason,lateReasonBy,lateReasonAt}`, `Deviation.{closureKind,closureReason}`, `CleaningCycle.pmScheduleEntryId`. Purely additive. Migration `20260826075635_pm_frequency_days_and_missed_pm_resolution`; drift guard PASS. **The recurring-PM LOGIC was reverted 2026-08-27 (operator request) but these columns and the `DeviationClosureKind` enum were deliberately KEPT** — all are nullable with zero rows, dropping them would be a destructive migration for no gain, and the schema must keep matching the live DB. **2026-09-25:** +1 nullable column `AuditTrail.signatureAuditId` (+index; migration `20260925090000_audit_signature_link`) and the partial unique index `asset_instances_active_name_key` (migration `20260925091000_active_name_unique`, not expressible in `schema.prisma`). Both additive; drift guard PASS. Models/enums unchanged (61 / 24).
- **Permissions:** **113** constants, **94** feature privileges, **143** reauth actions, **30** sidebar items (2026-12-22, WAPT-48, DECISIONS #108: +`UPDATE_BACKUP_COPY_FOLDER` "Change Second Backup Folder", always-on (always-on set 40→41), the Super Admin's second backup folder; no permission, no sidebar item: the page is SUPER_ADMIN only, shown by role) (2026-12-22, WAPT-47, DECISIONS #107: −`AUDIT_DELETE` and the `audit.delete` toggle "Delete Audit Record (permanent)" (114→113 / 95→94): the permanent audit delete is SUPER_ADMIN only, like redact; the node stays enforced-only, gate `[]`; the routes check the role, so an `AUDIT_DELETE` left in a role on an older server grants nothing; no migration) (2026-12-17, DECISIONS #91: +`BACKUP_RESTORE_REQUESTED` audit action + template, the signed request for a large restore; audit actions 122→123, templates 187→188) (2026-12-16, WAPT-02, DECISIONS #84: +`AHU_FILTER_SET_VIEW` / `AHU_FILTER_SET_UPDATE`, toggles `ahu_filter_set.view` / `.edit`, menu item `ahu-filter-set` "AHU Filter Set", always-on re-auth `UPDATE_AHU_FILTER_SET` (always-on set 39→40): the AHU PM filter-set mode is Super Admin only by default (no role holds them, no migration) and asks the password every time; it no longer takes PM_UPDATE / UPDATE_CONFIG_PAGE) (2026-12-15, DECISIONS #83: +`TYPED_TEXT_RESTORED` audit action + template, the one-time restore of text saved escaped; audit actions 121→122, templates 186→187) (2026-12-14, AZ-10, DECISIONS #77: `DELETE_PM_SCHEDULE` always-on, always-on set 38→39; `MANAGE_NOTIFICATION_RULES` also signs the message templates, now Super Admin only, label "… Notification Rule or Template"; the API sweep commands `POST /api/users/password-expiry-sweep` + `POST /api/pm-schedules/deviations/sweep` removed, Run now on the Services page remains) (2026-12-12, DB-10, DECISIONS #65: +`CONFIG_SECRETS_SCRAMBLED` audit action + template; audit actions 120→121, templates 185→186) (2026-12-11, security audit LOW, DECISIONS #64: +`INSTRUMENT_URL_TESTED`, `REPORT_COPY_SAVED`, `SESSION_ENDED_PASSWORD_FAILURES` audit actions + templates; audit actions 117→120, templates 182→185) (2026-12-07: +`EDIT_REPLACEMENT_ENTRY` re-auth row and `APPROVED_RECORD_CHANGED` audit action + template, editing approved records, DECISIONS #58; reauth 140→141, audit actions 116→117, templates 181→182) (2026-12-05: +`AHU_STATE_REQUEST_DONE` audit action + template, an AHU request is switched, not approved; audit actions 115→116, templates 180→181; `AHU_STATE_APPROVED` kept for older rows; labels only for `ahu_state.approve` / `APPROVE_AHU_STATE`) (2026-12-04 Services page: +`RESTART_SERVICE`, `STOP_SCHEDULED_JOB`, `START_SCHEDULED_JOB`, `RUN_SCHEDULED_JOB`, all always-on, 136→140, always-on set 34→38; audit actions +`SERVICE_RESTART_REQUESTED`, `SCHEDULED_JOB_STOPPED`, `SCHEDULED_JOB_STARTED`, `SCHEDULED_JOB_RUN_REQUESTED` 111→115, templates 176→180; no permission and no sidebar item: the page is SUPER_ADMIN only, shown by role) (2026-12-04: +`ACCOUNT_AUTO_UNLOCKED`, `ACCOUNT_EXPIRY_AUTO_CLEARED`, `ACCOUNT_ENABLED_AT_LOGIN` audit actions + templates, the three status changes a sign-in itself makes, which had no row; audit actions 108→111, templates 173→176) (2026-12-03 late: +`FCR_ACKNOWLEDGED` audit action + template, an FCR is acknowledged, not approved; audit actions 107→108, templates 172→173; `FCR_APPROVED` kept for older rows) (2026-12-03: +`RESUBMIT_REPLACEMENT_ENTRY`, its own row for resubmitting a rejected replacement entry, 135→136, migration `20261203140000`) (2026-12-02 late: +`LOCK_USER` for the admin Lock, policy-driven like Unlock, 134→135; audit actions +`ACCOUNT_LOCKED_BY_ADMIN` 107→108; 2026-12-03: −`GUEST_CLEANING_REQUEST_SUBMITTED` 108→107, templates 173→172, removed with the guest filter cleaning request, its records deleted by operator decision) (2026-12-02: −`UPDATE_LOGIN_SECURITY` with the removed `login-security` setting, 135→134, always-on set 35→34) (2026-12-01 AHU ON/OFF + FCR: +6 perms `AHU_STATE_*`/`FCR_*`, +6 tree nodes, +8 reauth incl. 2 `EXPORT_*`, +2 sidebar items `ahu-state`/`fcr`; audit actions 99→107). **2026-10-01 — list-page View toggles (104→106 / 85→87):** `retirement.view` ("View Retirement List", `RETIREMENT_LIST_VIEW`) and `replacement.view` ("View Replacement List", `REPLACEMENT_LIST_VIEW`) are configurable; both nodes existed as enforced-only and rode on `assets.view`, so the Permissions tab offered Export for each page but no View. Each grants its ONE permission and nothing else — `isSidebarItemVisible` ORs over the GRANT set, so a read dependency (`ASSET_READ`) there would show the menu to every role and make the toggle inert. Route guards: `/filter-retirements` = `RETIREMENT_LIST_VIEW`; `/filter-replacements` = `REPLACEMENT_LIST_VIEW` or any `REPLACEMENT_SCHEDULE_*` (without the list permission only the Schedule tab is offered). `GET /api/filters/{retirements,replacements}` accept the new permission OR `ASSET_READ` (kept: lifecycle report, cycle timeline and tablet read the same feeds — so the toggle hides the PAGE, it does not seal the data from an `ASSET_READ` holder). Existing roles keep their pages through the data migration `20261001090000_list_view_permissions` (grants the permission to every role that could see the page: asset read perm AND not excluded by its sidebar allow-list; also writes the two keys into stored `role_configs.permissions`). **2026-09-24 — re-auth coverage sweep (100→127):** every operation now has a row on Config → Action Re-auth and is enforced server-side: +12 `EXPORT_*` (one per report; the gate is `POST /api/audit/report-export-log`, the audit write every download makes first, plus the two server-side `.xlsx` GETs), +6 `STAGE_*` station rows (Wash In … Storage Out; enforced IN ADDITION to `ADVANCE_FILTER_STAGE` / `START_CLEANING_CYCLE` from `targetState` on `/advance`, `/advance-with-checklist`, `/bulk-operate`), +`REQUEST_BLOCK_CHANGE`, `RESUBMIT_FILTER`, `UPLOAD_REPLACEMENT_SCHEDULE`, `SUBMIT_REPORT_REVIEW`, `MANAGE_NOTIFICATION_RULES`, `MANAGE_USER_GROUPS`, `DELETE_NOTIFICATION_LOG`, `MANAGE_DEBUG_TRACES`, `TOGGLE_SUPER_ADMIN_API_ACCESS` (was enforced-always but absent from the catalog). Every dynamic config def now carries `requiresReauth: true` + `reauthAction` (`UPDATE_CONFIG_PAGE` umbrella; session/datetime/login-security their own rows — `UPDATE_SESSION_CONFIG`/`UPDATE_DATETIME_CONFIG` had been inert because the derived key never matched). `useReauth().execute` accepts `string | string[]`. See `tasks/REAUTH-COVERAGE-PLAN.md`. 🔴 A web page that calls a gated endpoint MUST go through `reauth.execute`/`executeWithResult` and render `<ReauthPrompt reauth={reauth} />` — eleven pages (user-id, roles tabs, role-assignments, report-labels, …) called gated endpoints with no prompt, so an enabled row was a bare 401. **2026-09-04 — filter creation workflow:** +2 perms (`FILTER_REVIEW`, `FILTER_APPROVE`; 102->104), +2 feature privileges (`filters.review`, `filters.approve`; 83->85), +3 reauth actions (`REVIEW_FILTER`, `APPROVE_FILTER`, `REJECT_FILTER`; 97->100), +4 audit templates (`FILTER_{REVIEWED,APPROVED,REJECTED,RESUBMITTED}`). These implement rows 13/14 of the operator's `Role privileges.docx`, which had no counterpart in the app before; granted to MANAGER (review) and QA (approve). Inert until the workflow is enabled. **2026-08-27 - recurring-PM revert:** the 2026-08-26 `PM_TASK_SKIP` perm, `SKIP_PM_TASK` reauth action and `pm.skip_task` tree node were removed with the feature (103->102 / 94->93 / 84->83). `UPDATE_AUDIT_RECORD` (2026-08-27) keeps reauth at 93. **2026-09-03: reauth 93 -> 97** —
`UPDATE_TABLET_ACCESS`, `UPDATE_AUDIT_TEMPLATES`, `UPDATE_REPORT_SIGNATORIES`,
`UPDATE_FIELD_ID`, for four config writes that took no signature at all. All four
use `enforceReauthAlways`, so their row on the Action Re-auth page is
informational, like the existing always-on actions. **2026-07-13 — Home sidebar item:** `home` (Module Guide) added to `SIDEBAR_ITEMS` (26→27) and its force-show in `sidebar.tsx` removed, so it is now a normal Roles-&-Access-managed sidebar item (toggleable per role/user on Config → Roles & Access → Sidebar; visible-to-all by permission since it has no `PERMISSION_TREE` group; SUPER_ADMIN bypasses). Existing role_configs backfilled with `home`. NOT added to the Permissions/Feature-Privileges tab (grants no capability). **2026-07-04 — reports generate/sign removal:** dropped 7 perms (`REPORT_TEMPLATE_{READ,CREATE,UPDATE,DELETE}`, `REPORT_VIEW`, `REPORT_SIGN`, `REPORT_DELETE`; 109→102), 7 reauth actions (`{CREATE,UPDATE,DELETE}_REPORT_TEMPLATE`, `GENERATE_REPORT`, `SIGN_REPORT`, `REJECT_REPORT`, `DELETE_REPORT`; 99→92), 9 feature-privilege tree nodes (90→83). The ACTIVE cleaning-record + lifecycle PDF export were re-gated by making `cleaning_record.export`/`lifecycle.export` configurable (kept `REPORT_EXPORT` + `REPORT_GENERATE` perms). `REPORT_REVIEW_SUBMIT/REVIEW/APPROVE` perms + `REVIEW_REPORT`/`APPROVE_REPORT` reauth actions SURVIVE (ad-hoc report-review workflow). **2026-07-02 — RFID picker re-added (regression fix):** `filters.rfid_manage` ("Assign / Unassign RFID Tags") made **configurable again** (89→90 FP), reversing the 2026-07-01 enforced-only removal. With the toggle gone, only SUPER_ADMIN (+ OPERATOR via a leftover `ASSET_IDENTIFIER_CREATE` grant) could assign RFID — every other role got a 403 on the tablet RFID-assign page with no UI way to grant it. Enabling the toggle grants `[FILTER_RFID_MANAGE, ASSET_IDENTIFIER_CREATE, ASSET_IDENTIFIER_DELETE, ASSET_READ]` (satisfies the `POST/DELETE /api/assets/identifiers` `requireAnyPermission` gate). Re-added to `CONFIGURABLE_PRIVILEGE_ORDER` + frozen snapshot (both count tests 89→90). **2026-07-01 — Audit hard-delete (compliance-affecting; operator-requested):** re-added the physical audit-record DELETE that was torn out in 2026-05 for 21 CFR §11.10(e). New `AUDIT_DELETE` perm (+1 constant), `audit.delete` picker toggle ("Delete Audit Record (permanent)", gate `['AUDIT_DELETE']`, grant-set `[AUDIT_DELETE, AUDIT_READ]`, FP 88→89), 2 reauth actions `DELETE_AUDIT_RECORD`/`BULK_DELETE_AUDIT_RECORDS` (100→102; **2026-07-04 removed 3 dead `*_TEMPLATE_KIND` reauth actions — theater, never enforced by any endpoint; 102→99**). Backend `DELETE /api/audit/:id` + `POST /api/audit/bulk-delete` (audit/routes.ts) require `AUDIT_DELETE` (SUPER_ADMIN bypasses) + reauth + a `reason`; each disables the `audit_trail_no_delete` immutability trigger for its transaction (query pg_trigger → `ALTER TABLE … DISABLE/ENABLE TRIGGER`, ACCESS-EXCLUSIVE lock closes the window), writes a meta-audit row (`AUDIT_RECORD_DELETED`/`AUDIT_RECORDS_BULK_DELETED`) recording who/what/why BEFORE the row is destroyed. **WARNING: physical deletion BREAKS the tamper-evident hash chain** — `GET /api/audit/verify-chain` reports the downstream chain invalid, permanently; verify-chain/`verifyAuditChecksum` were deliberately NOT taught to tolerate deletions (breakage stays loud). **Superseded for the Super Admin 2026-12-16 (WAPT-10, DECISIONS #87):** a SUPER_ADMIN's deletion is checked against the whole copy its record keeps and reads as a note (chain intact); a deletion by any other role holding `AUDIT_DELETE` still breaks the chain, loudly. **Superseded 2026-12-22 (WAPT-47, operator, DECISIONS #107): the delete is SUPER_ADMIN only** (`requireSuperAdmin()` on both routes, like redact and edit); the `audit.delete` toggle and the `AUDIT_DELETE` constant are gone (node enforced-only, gate `[]`). Another role's deletion record already in a trail still reads as broken. REDACT (`POST /:id/redact`, chain-preserving) remains the recommended path. Frontend audit page adds a distinct "Delete Permanently" affordance (`can('audit.delete')`) alongside the existing amber "Redact" (`can('audit.redact')`, SA-only); the shared confirm dialog is now mode-aware. Off by default (no role granted `AUDIT_DELETE`; grant per role via the picker) - until 2026-12-22: since WAPT-47 no role can be given it. **2026-07-01 — Notifications picker:** `notifications.manage` ("Manage Notifications") made enforced-only (removed from picker; `NOTIFICATION_MANAGE` is enforced by no route). `notifications.delete` ("Delete Notifications") made a **real grantable perm** — its gate was `[]` (SUPER_ADMIN-only) so enabling the toggle did nothing; now gate `['NOTIFICATION_DELETE']` and the backend delete routes (`bulk-delete`, `DELETE /:id`) use `requirePermission('NOTIFICATION_DELETE')` instead of `requireSuperAdmin()` (reverses the 2026-06-30 M5 SA-only decision; SUPER_ADMIN still bypasses). FP 89→88. **2026-07-01 — Filters picker RFID→Export swap:** `filters.rfid_manage` ("Assign / Unassign RFID Tags") made enforced-only (removed from picker per user request; RFID still gated on `FILTER_RFID_MANAGE`, held only by SUPER_ADMIN so no practical impact). Added `filters.export` (`FILTER_LIST_EXPORT`, +1 constant, enforce:'c') gating the Filters page Export (PDF/Excel) menu (`can('filters.export')` in filter-list.tsx) — off by default (SUPER_ADMIN bypasses; enable per role to unhide), mirrors `retirement_list.export`. Net feature-privileges unchanged (89). **2026-07-01 — ASSET_* over-grant fix (privilege leak):** removed the broad `ASSET_CREATE/UPDATE/DELETE` from the grant-sets of `filters.status_update` / `filters.bulk_upload` / `filters.hierarchy_create` + `equipment_groups.create/edit/delete`. Those broad perms leaked edit/create/delete across the Filters page via `useCan` (granting "Update Filter Status" handed out `ASSET_UPDATE`, which satisfies the `filters.edit` / `filters.hierarchy_edit` gate → every edit control lit up; a real backend escalation too since the edit endpoints accept `ASSET_UPDATE`). `ASSET_*` now grants via **no** picker toggle → it LEFT `allMappedPerms` and is **manual-managed** (edit/create granted via the `FILTER_*` toggles; this reverses the 2026-06-30 "keep ASSET_* in grant-sets" decision). Perm constants KEPT; existing roles' `ASSET_*` preserved on re-save. **2026-07-01 — picker redundancy audit (92→89):** `checklists.toggle` (identical gate to `checklists.edit`), `cleaning_profiles.toggle` (redundant with `cleaning_profiles.edit`), and `checklists.submit` (same `FILTER_OPERATE` gate as `filters.operate`; `CHECKLIST_SUBMIT` never enforced) made **enforced-only** (dropped from picker; perms/nodes kept). Also re-tagged `notifications.view`/`notifications.manage` `enforce:'a'→'c'` — `NOTIFICATION_VIEW/MANAGE` are enforced by **no route** (notification endpoints are user-scoped/auth-only, delete is SUPER_ADMIN-only), so those toggles are visibility-only. **2026-07-01 — RFID/Relationships toggle de-dup:** `assets.identifiers.create`/`assets.identifiers.delete` (RFID assign/unassign) + `assets.relationships.create`/`assets.relationships.delete` made enforced-only (dropped from the picker; 96→92 FPs). RFID is fully covered by the single `filters.rfid_manage` toggle (both identifier endpoints accept `FILTER_RFID_MANAGE` via `requireAnyPermission`; `ASSET_IDENTIFIER_DELETE` added to its grant so the map stays complete). `ASSET_RELATIONSHIP_CREATE/DELETE` were grant-only perms never used as a route gate (real gate = `ASSET_UPDATE/FILTER_EDIT/FILTER_HIERARCHY_EDIT` on PUT-instance) — so their nodes **AND the perm constants were removed entirely** (constants 109→107; also stripped from default-roles + live DB SUPER_ADMIN; relationship writes go through the edit gate / `assets.edit`). RFID `ASSET_IDENTIFIER_*` constants KEPT (real gates). `assets.view` label renamed "View Assets"→"View Filters". Roles unchanged. **2026-06-30 — Filters/Assets toggle de-dup:** `assets.create`/`assets.edit`/`assets.delete` made enforced-only (dropped from the role-config picker; 99→96 FPs). They duplicated the filter-specific Create/Edit/Delete Filters + Block/Area/AHU toggles — same capability under different names (backend create/edit/delete endpoints accept `ASSET_*` OR `FILTER_*`/`FILTER_HIERARCHY_*` via `requireAnyPermission`). The `ASSET_CREATE`/`UPDATE`/`DELETE` **permission constants are KEPT** (still granted in roles + accepted as backend alternates); only the duplicate picker toggles were hidden, so roles are unchanged. See `tasks/ASSET-FILTER-PERM-CONSOLIDATION-PLAN.md`. The 2026-06-11..2026-06-17 tear-out removed 2 perms (`UNS_VIEW`, `UNS_MANAGE`), 2 privileges (`uns.view`, `uns.manage`), 6 reauth actions (`MANAGE_DEVICE_CREDENTIAL`, `OVERRIDE_UNS_PATH`, `DELETE_UNS_MAPPING`, `UPDATE_UNS_CONFIG`, `UPDATE_RETENTION_POLICY`, `EXECUTE_RETENTION`), and 2 reauth categories (`UNS`, `Retention`). Audit-action and audit-template registry entries for old subsystems (UNS, RETENTION, DEVICE_CREDENTIAL, RULE_CHAIN, ALARM) are **retained** per 21 CFR §11 (no longer emitted; inspector contract preserved).
- **Config:** **39 definitions** (2026-12-07: +`approved-record-edit`, edited on Role Assignments, DECISIONS #58) (2026-12-03: −`guest-cleaning-requests` with the guest filter cleaning request feature) (2026-12-02: −`login-security` — a lockout never expires now, so its TEMPORARY/PERMANENT + duration setting went; it never had a web page) (2026-12-01: +`ahu-state-approval`, +`fcr-approval`, edited on Role Assignments) (`apps/api/src/modules/config/defs/*.def.ts`) + auto-discovery, **34** corresponding pages (`filter-approval.def.ts` added 2026-09-04 — the filter create/upload → review → approve workflow's role assignment; edited on the Role Assignments page, so it adds no `routes/config/*.tsx`; `uns.def` + `retention.def` removed 2026-06-17; `ahu-completion-process.def.ts` added 2026-07-01; `export-limit.def.ts` added 2026-07-14 — configurable max export records + message, renders via the dynamic config page so no new `routes/config/*.tsx`; `backup-format.def.ts` added 2026-08-08 — default backup file format, same dynamic-page pattern)
- **Themes:** 10 preset color themes (Ocean / Sapphire / Emerald / Amethyst / Sunset / Slate / Ruby / Forest / Midnight / Coral)
- **Frontend:** **81 Routes** in `main.tsx` (2026-12-22: +`/config/backup-copy`, Second Backup Copy, WAPT-48; 2026-12-04: +`/services`; 2026-12-03: −`/guest-request`; 2026-12-02: +1 pathless `PageErrorBoundary` layout route inside `AppLayout`; 2026-12-01: +`/ahu-state`, +`/fcr`), **32** custom hooks (2026-12-16: +`use-account-reach.ts`, WAPT-07; 2026-12-14: +`use-photo-src.ts`, S9), **65** lib entries (63 files + the `action-tape/` and `filter-ops/` folders; `ls apps/web/src/{hooks,lib}` minus `__tests__`, re-verified 2026-12-11; 2026-12-11 added `offline-replay-grant.ts`; 2026-12-08 added `report-copy.ts`; 2026-12-05 added `notification-links.ts`; HEAD 05fb59f already had 59, the earlier "56" had gone stale; 2026-12-02 added `date-column.ts`, `paged-export.ts`, `use-ahu-running-refresh.ts`)
- **Scheduler:** **in-process `node-cron`** in `apps/api/src/app.ts` — **7 jobs**: `audit_chain_check` (02:30, 2026-12-22, WAPT-46, DECISIONS #106: walks the WHOLE audit trail by the Verify Chain rule (`lib/nightly-chain-check.ts`, unchained rows count), keeps the result in `system_config` `audit-chain-check` with the newest record it checked; Super Admin dashboard banner red while not intact / amber when the trail changed since the check (a restore), one SYSTEM_ERROR notice to the Super Admins per NEW break; at boot only when due: no result, out of date or > 24 h; both in-app restores run inside `whileAuditTrailIsReplaced`; the web has NO Verify Chain button, so this is the only check of the live trail), `history_reference_check` (00:15 and once at boot, 2026-12-11, DB-12: counts history rows that point to a missing filter / AHU / cycle / PM visit, changes nothing, the Super Admin dashboard warns), `session_sweep` (5 min; idle time read from the Password Policy since 2026-10-19), `password_expiry_check` (00:00 — also once at boot since 2026-12-02, F-25), `log_retention` (00:05, added 2026-08-31 — also runs once at boot), `photo_orphan_sweep` (00:10, added 2026-10-19 — deletes unreferenced generator-named profile photos older than 24 h; since 2026-12-17 also large backup uploads not restored for 24 h, #91), `pm_overdue_check` (03:00 — also once at boot since 2026-12-02; `PM_DISABLED` is a skip, not FAILED; two sweeps never run at once). Boot runs are not awaited and share the cron's in-flight guard. **Since 2026-12-04 the Super Admin Services page (`/services`) shows each job's last run / result / next run and can STOP / START / RUN NOW any of the 7** (one registry, `lib/background-jobs.ts`; a stopped job is kept in `system_config` `background-jobs` and skipped at every scheduled and boot run, across restarts; reason + always-on signature + audit). Plus five boot-only steps (`typed_text_restore`, 2026-12-15, DECISIONS #83: ONCE, only when migration `20261215100000` left its marker, text saved as `&amp;` / `&lt;` / `&gt;` in user names / departments, equipment groups + instruments and pending account requests is put back as typed, one `TYPED_TEXT_RESTORED` row; `config_secret_scramble`, 2026-12-12, DB-10: stored e-mail / SMS / directory passwords still as typed are scrambled, one `CONFIG_SECRETS_SCRAMBLED` row, nothing written when there are none; also run after every restore): `notification_retry_recovery` (2026-10-19): notification rows a dead process left RETRYING are closed as FAILED, never re-sent automatically; `stage_approval_orphans` (2026-12-02): PENDING stage approvals whose cycle has ended are closed SUPERSEDED as a system action (`GET /stage-approvals/queue` writes nothing; the write that ends a cycle closes its request); `removed_guest_audit_purge` (2026-12-03): the one-time purge of the removed guest request's audit records, a no-op without its marker (DECISIONS #48). (`pm_series_rollover` at 03:30 went with the 2026-08-27 recurring-PM revert.) **No job queue.** `packages/queue` + the `graphile-worker` dependency were DELETED 2026-08-26: `startJobRunner` had no caller after the 2026-07-25 move to node-cron, and the queue's job types all belonged to the Phase-7 ingestion tear-out. These jobs only run while the API process is up — `/api/health` reports `jobRunner`. The ONLY schedulers outside the app are the two Windows Scheduled Tasks the installer registers (install + upgrade; uninstall removes them): `DigiLog Nightly Backup` (daily 01:30; into `BACKUP_DIR` = `<data root>\backups` = `C:\ProgramData\DigiLog\backups`, newest 14 days kept, the approved OQ script TS-01 12.12, DECISIONS #72; `D:\FMS-backups` / 7 days 2026-12-08..14, #59, moved back by the next upgrade; since 2026-12-22 also COPIED to the Super Admin's second backup folder when one is set, see WAPT-48 below) and, since 2026-10-31, `DigiLog Certificate Check` (at startup + when a network connects; `scripts/check-lan-cert.ps1`). Since 2026-12-04 install + upgrade also register two ON-DEMAND SYSTEM tasks with no trigger, `DigiLog Restart API` / `DigiLog Restart Database` (`scripts/register-restart-tasks.ps1` → `restart-fms-service.ps1`), run only by the Services page's Restart: the API cannot restart its own process; since 2026-12-17 also `DigiLog Restore Database` (`restore-database.ps1 -FromApp`, NO time limit, DECISIONS #91), run only by the Backup page's large restore. Both scheduled tasks now also run on battery (laptop servers).
- **Tenancy:** **single-tenant, single-site, single-company.** Multi-tenancy was removed 2026-04-30 (`Organization` model + `organizationId` columns + `org-admin`/`tenant-admin` modules dropped). JWT `scope` always stamps `GLOBAL`. The `RoleScope` enum and `AssigneeType` enum are retained but trimmed to one/two values respectively.

## Important Notes
- 🔴 **Strict audit 2026-09-24** (see CHANGELOG): the offline-replay grant is honoured ONLY on
  the six cycle-write routes the sync engine replays (`OFFLINE_REPLAY_ROUTES` /
  `isOfflineReplayRoute`, `plugins/auth.ts`; was all of `/api/filters/*` until 2026-10-21, P5-02 —
  retire/replace/bulk-operate took the grant silently) — never widen it without a reason;
  `_currentPassword` is stripped INSIDE `enforceReauth`/`enforceReauthAlways` before any early
  return, so handlers must never persist `req.body` expecting the field to be gone by other means
  (since 2026-12-12 a LATER gate of the same request still gets the taken password, a WeakMap on the
  request: the password policy save runs two gates and the first one used to leave the second none);
  only `AppError` messages may be forwarded to clients from catch blocks (Prisma text embeds the
  source path). The grant header still does not PROVE offline-ness, but since 2026-09-25 a
  grant-bearing write must carry `offlinePerformedAt` + `clientOpId` (400
  `OFFLINE_REPLAY_FIELDS_REQUIRED`, `assertOfflineReplayPayload`) and every gate a replay skips is
  recorded on the event + audit row as `replayExemptGates` — the bypass is visible, not silent.
- 🔴 **Always-on signatures (OD-01, operator decision 2026-10-22).** Record-destroying,
  record-rewriting and rule-changing actions use `enforceReauthAlways`: the password is asked of
  EVERY caller, SUPER_ADMIN included, and the Action Re-auth policy cannot switch it off — audit
  edit / redact / delete (single + bulk), every Filter Data Management write and the SA record
  edits on the user-facing pages (`SUPER_ADMIN_DATA_EDIT`, `requireDataEditReauth`), user delete +
  bulk delete, role create / edit / delete, role permission + sidebar saves
  (`PUT /api/config/roles/:role`, `UPDATE_ROLE_CONFIG`) and the policy save itself
  (`UPDATE_REAUTH_CONFIG`); part 2 (operator-approved extras): backup restore, user edit
  (`UPDATE_USER` — it can change a role), per-user overrides (`UPDATE_USER_CONFIG`), the LDAP
  group→role mapping (`UPDATE_LDAP_CONFIG`), Block/Area/AHU/filter delete
  (`DELETE_ASSET`/`DELETE_FILTER`/`DELETE_HIERARCHY_NODE`), manual lifecycle moves
  (`UPDATE_FILTER_LIFECYCLE`) and, since 2026-12-14 (AZ-10, DECISIONS #77), a PM schedule delete
  (`DELETE_PM_SCHEDULE`) and, since 2026-12-16 (WAPT-02, DECISIONS #84), the AHU Filter Set mode
  (`UPDATE_AHU_FILTER_SET`) and, since 2026-12-22 (WAPT-48, DECISIONS #108), the second backup folder
  (`UPDATE_BACKUP_COPY_FOLDER`; 41 always-on actions). Approving an admin request that changes a ROLE (MODIFY_USER,
  modifyField `role`, read from the STORED request) is gated always on
  `[APPROVE_ADMIN_REQUEST, UPDATE_USER]`; every other admin-request decision stays policy-driven, so
  `APPROVE_ADMIN_REQUEST` is NOT in the always list. Notification deletes stay policy-driven
  (operator). They were policy-driven before, and (per security finding OD-01) the live
  policy named SUPER_ADMIN on 2 of 84 actions. Always-on actions are never in `/my-actions` (the
  tablet caches it): the page sends the call, the server answers 401 REAUTH_REQUIRED, `useReauth`
  prompts and re-runs the callback with the password — so a callback runs TWICE and must send its
  gated request before any other write (FDM's cycle edit signs cycle + readings with ONE prompt).
  Only an always-on action whose request carries a FILE is asked up front (`PROMPT_UP_FRONT` in
  `hooks/use-reauth.ts`, today `RESTORE_BACKUP`), so a restore uploads its file once. The policy screens show
  every always-on action as an informational "Always required" row, never a checkbox, and leave its
  stored roles alone (`ALWAYS_REAUTH_ACTIONS` / `isAlwaysReauth` in
  `packages/shared/src/types/reauth-actions.ts`; `apps/web/src/__tests__/always-reauth-actions.test.ts`
  keeps it equal to the API's `enforceReauthAlways` call sites — literal, array, ternary and the
  `config/routes.ts` variable form; an unrecognised dynamic call site fails the test). Guard:
  `apps/api/src/e2e/od01-always-reauth.test.ts`. Never move one of these back to `enforceReauth`.
- 🔴 **A Super Admin's OWN work is not held (operator decision 2026-10-24, tier 1 of 4 offered;
  `lib/super-admin-own-work.ts`).** One rule, `isSuperAdminOwnWork(ctx)` = role SUPER_ADMIN and not an
  offline replay (replay is exempt already). Skipped for that work, and ALWAYS recorded as
  `superAdminExemptGates` on the event attributes + audit afterValue (like `replayExemptGates`):
  - the QA stage interlock (`INTERLOCK_ENTRY` / `INTERLOCK_TERMINAL`) — keyed on who ENTERED the gated
    stage (`entryExemptedBySuperAdmin`, the leave gate + current-state read the marker on the current
    entry): an operator's held filter still needs a real approval, whoever scans it. Call shape unchanged
    (a final gated stage is still entered bare, checklist after), `stageLookup.interlockGated` untouched;
  - the AHU interlock (`AHU_COMPLETION`, only when it WOULD have refused); the web/tablet pre-flight reads
    INTERLOCK as POPUP for a Super Admin (`useAhuCompletionModeForOwnWork`);
  - the review step: filter create / bulk upload / resubmit (`FILTER_REVIEW`), PM upload / add visit /
    create / resubmit / edit-approved (`PM_REVIEW`; the edit goes live at once), replacement upload /
    resubmit (`REPLACEMENT_REVIEW`).
  NOT changed (the operator kept them): segregation of duties (a Super Admin still cannot approve what it
  performed), OD-01 always-on passwords, data-integrity refusals, the rules that protect the Super Admin.
  Guards: `filter-operations/__tests__/super-admin-own-work.e2e.test.ts` + the SUPER_ADMIN column of
  `pipeline-shape-matrix.e2e.test.ts` (whose operator columns now run as a real operator role).
- 🔴 **Strict-audit follow-up 2026-09-25** (see CHANGELOG): `audit_trail.signature_audit_id` links a
  signed row to its `REAUTH_SUCCESS` row via `lib/request-store.ts` (AsyncLocalStorage filled by the
  re-auth gate) — it is inside the checksum ONLY when present; never make it an always-present key
  or every existing row stops verifying. `auditLog()` returns the new row id. Restore (JSON/BAK and
  pg_dump) never destroys live audit rows the backup lacks (`preserveUnbackedAuditRows`).
  `retire()` KEEPS the RFID tag bound (2026-07-15 invariant test); a tag held by a retired /
  deactivated filter is released, audited, when it is assigned again (`identifier.service.create`).
  A FILTER may only sit under an ACTIVE AHU (create/update), and unretire refuses a deactivated
  parent (409 `PARENT_INACTIVE`). Bulk cycle-bound items
  need `tapeVersion`. Offline replay applies the tablet's missed-PM write-offs (it never did).
  Partial unique index `asset_instances_active_name_key` (`lower(name) WHERE is_active`) is
  migration-only — `schema.prisma` cannot express it. **The drift guard covers it only since
  2026-10-22 (D-DB-1)**: `prisma migrate diff` alone printed PASS with it dropped, recreated
  without `WHERE`, or with `audit_trail_no_delete` dropped. `scripts/verify-migrations.ps1` now
  also (a) compares a catalog fingerprint of BOTH DBs (`verify-migrations.catalog.sql`: every
  index's full definition incl. predicate, every user trigger + its enabled state, every
  non-extension function body (md5 with `--` comments and whitespace normalised — the seed
  re-applies part of `prisma/sql/invariants.sql`, whose copies differ from the baseline's only in
  comments / CRLF), CHECK/EXCLUDE constraints, sequences,
  extensions) and (b) asserts on the migrated scratch DB alone that the 2 partial unique indexes,
  the 5 triggers (enabled) and a raising `block_audit_trail_delete()` exist exactly
  (`verify-migrations.required.sql` — (a) cannot see a migration that drops an object from both
  sides). A deliberate change to one of those objects updates `required.sql` in the same commit.
- 🔴 **A redacted audit row is verified against the record of its redaction (security assessment
  P1, 2026-10-22).** Redaction NULLs the payload but keeps the checksum, and `audit_trail` has no
  UPDATE trigger, so a DB-level actor could set `redacted_at` on any row, rewrite who / what / when,
  and verify-chain still passed. The redaction meta row (`AUDIT_RECORD_REDACTED` /
  `AUDIT_RECORDS_BULK_REDACTED`, itself hash-chained) now holds every non-payload column of the
  row plus who redacted it, when and why (`redactionSnapshot`, `snapshotVersion: 2`,
  `lib/audit-redaction.ts`). `verifyRedactedRow` (`hash-chain.ts`) checks the row against it in
  verify-chain, in the audit list / detail `integrityValid`, and at the backup restore gate (evidence
  from the backup's own rows). No DDL and no change to any checksum formula.
  - No record → `REDACTION_UNRECORDED`; a field that differs → `REDACTED_ROW_MISMATCH`. Both count
    against `intact`. A redacted row is never passed as valid on its null payload alone.
  - Records written 2026-07-04 → 2026-10-22 hold 5 fields (action, timestamp, userId, targetType,
    targetId). Those are enforced; the rest is reported as informational
    `REDACTION_PARTIALLY_VERIFIED`, which does not flip `intact`.
  - Records older than 2026-07-04 → `REDACTION_RECORD_UNTRUSTED`, which **counts against `intact`**
    (operator decision 2026-10-22). Their REDUCED checksum does not cover `beforeValue`, so the
    record itself is forgeable; treating it as informational would reopen P1. No known database holds
    one: digilog_db had 0 redacted rows on 2026-10-22 (its audit trail was wiped 2026-10-07), and
    every customer install is 1.2.x from 2026-10-14.
  - No record of a change to the audit trail can be redacted: the same five actions the edit
    refusal uses (`AUDIT_META_ACTIONS`, `lib/audit-redaction.ts`: `AUDIT_RECORD_UPDATED/_DELETED`,
    `AUDIT_RECORDS_BULK_DELETED` and both redaction records; 409 `META_AUDIT_IMMUTABLE`, single and
    bulk; operator decision 2026-10-22). An `AUDIT_RECORD_DELETED` row's `beforeValue` is the only
    surviving copy of the deleted row. Only the two REDACTION records are evidence. The Audit Trail
    page offers neither Edit nor Redact on them, and a bulk redaction sends only rows the API would
    redact (`canRedactRecord` / `AUDIT_META_ACTIONS`, `routes/audit/audit-helpers.ts`). Tests keep
    the web list, the API list and the edit refusal's list equal. Redact locks its row(s) (`SELECT … FOR UPDATE`, bulk `ORDER BY id`), so two simultaneous
    redactions of one row cannot both succeed.
  - **Limit:** this stops a DB-level forger only on a KEYED chain (`AUDIT_CHAIN_KEY` +
    `AUDIT_CHAIN_KEYED_FROM`, v3 rows). On an unkeyed (V1/V2) chain, anyone with database access can
    still recompute every checksum forward, the record included, exactly as before.
- 🔴 **A signed record must point to its OWN signature (WAPT-45, DECISIONS #105, `lib/signature-link.ts`).** Verify Chain,
  the restore checks and the JSON/BAK backup check report `SIGNATURE_LINK_INVALID` (counted) unless `signature_audit_id`
  names an EARLIER (chain position, never time) `REAUTH_SUCCESS` by the same `user_id`, in the same session when both rows
  hold one; a Super Admin's recorded edits / deletion of either row are undone first. A new writer that links a row to a
  signature links it to the signer's own, earlier one.
- 🔴 **A Super Admin's recorded audit edit or delete verifies against its record (WAPT-10, operator 2026-12-16:
  "dont consider superadmin to part 11", DECISIONS #87; `lib/audit-recorded-changes.ts`).** The audit Edit, the Filter
  Data Management replacement / retirement edits and the RFID Track Record edit rewrite the row and keep its checksum;
  the permanent delete leaves a hole. Verify Chain, the audit list / detail `integrityValid`, the backup check and the
  .dump restore check undo a row's recorded edits (newest first, only the fields written, only if the row still holds
  them) and fill a deleted position from its record's whole copy (`deletedRowCopy`); then it must verify and fit the
  chain. Informational `EDITED_WITH_RECORD` / `DELETED_WITH_RECORD`, CHAIN INTACT with a note.
  - A record vouches only when it is in the chain, unredacted, EXPANDED, and written by `SUPER_ADMIN` or `SYSTEM`
    (`RECORDED_CHANGE_ROLES`). Another role's deletion, a change with no record and a field changed again after its
    edit stay tampering. Never widen that set, and never accept a record with no chain position.
  - An edit route locks its row after the chain lock and calls `assertAuditRowUnchanged` (409 `CONCURRENT_CHANGE`), so
    its record holds exactly what it replaced; a REDACTED row is never rewritten (409 `REDACTED`, before the
    signature). A new writer that edits or deletes audit rows must record `afterValue` = the fields written +
    `beforeValue` = their old values, or the whole row (`deletedRowCopy`), or it breaks the chain.
  - A row with NO chain position counts against `intact` (was informational; whole-trail check, backup check, .dump
    check). A database holding such rows (old pre-chain restores) now shows ANOMALIES FOUND. `chain_position` stays
    nullable (code only, operator).
  - 🔴 **A restore never undoes a redaction or a Super Admin's recorded edit (WAPT-14, operator "b", DECISIONS #88;
    `modules/backup/live-audit-copies.ts`).** The server's copy of an audit row is kept (the backup's is not loaded)
    when it is the same chained row (id + position + checksum), verifies with its records under the rule above, and
    one of those records is not in the backup. JSON / BAK parks it before the TRUNCATE; .dump copies it back from the
    park before the carry-over, and its INJ-06 check does not count it as changed. Everything else restores from the
    backup, a database change with no record included. NOT deletions: a row deleted after the backup comes back
    (asked separately). NOT YET the server tool `restore-database.ps1` (its carry-over keeps no server copy, found
    2026-12-17; closed with the in-app restore of large backups). A long read of the trail inside a NEW `prisma.$transaction` needs `{ timeout: 300_000 }`:
    Prisma's 5 s default fails a one-year site (the park read takes ~7 s at 7.4 M rows).
- Only one database now: `digilog_db` (Prisma). TimescaleDB (`digilog_tsdb`) was dropped 2026-06-11 with the data-ingestion tear-out.
- 🔴 **Text is stored EXACTLY as typed, only trimmed (operator 2026-12-15, DECISIONS #83).** `lib/typed-text.ts`
  (`typedText` / `trimStrings`) replaced `lib/sanitize.ts` (`stripHtml` / `sanitizeStrings`, sanitize-html
  `recursiveEscape`), which saved "dp > 2 mm OK" as "dp &gt; 2 mm OK", "R&D" as "R&amp;D" and refused a
  replacement-schedule row for an AHU named "AHU 1&2". Escape at OUTPUT, never at input: React escapes, PDFs and
  Excel are text, e-mail templates escape each value (`template-engine.ts` `resolveTemplate`, html mode); a new
  place that puts stored text into HTML calls `escapeHtml` there. Never bring back an input escaper
  (`typed-text.test.ts` refuses `sanitize-html` / `lib/sanitize` in API source). Records saved before 2026-12-15
  keep their escaped text; the rows still in use (user names / departments, equipment groups + instruments, pending
  account requests) are put back as typed ONCE at the upgrade (`lib/typed-text-restore.ts`, marker migration
  `20261215100000`, operator: "yes correct the Granules rows at next upgrade"). Never run that decode at every start:
  a later "&amp;" may be what someone typed.
- **Outbound calls to admin-typed URLs must use `apps/api/src/lib/ssrf.ts`** (
  `hardenedFetch` / `checkOutboundUrl`) — scheme allowlist, DNS-resolved destination
  check blocking loopback/link-local/metadata, no redirect-follow, hard timeout.
  Private LAN is allowed on purpose (instruments + on-prem SMS gateways). Never
  add a bare `fetch()` on a configurable URL. (SAST-01, 2026-08-18.) The timeout covers the WHOLE reply, body included
  (`lib/whole-reply-timeout.ts`, WAPT-41, DECISIONS #102); a fixed-host provider call (Twilio, Vonage) uses
  `fetchWithWholeReplyTimeout` too, and a reply is read through `readCappedBody` / `readCappedJson` (64 KB), never a bare
  `res.json()`.
- **Admin-typed non-HTTP sockets (LDAP, SMTP) use `checkOutboundHost` (`lib/ssrf.ts`) and connect to
  the CHECKED address** (typed name kept as TLS servername): no DNS-rebinding window. Their test
  endpoints never return raw socket / TLS / DNS errors (they were port-scan oracles, SEC-08); LDAP
  failures below the protocol wait a 5 s floor; so do the instrument URL test's far-side failures (5.25 s,
  `testTypedAddress`, WAPT-40, DECISIONS #101), which also return only the response keys asked for. The HTTP guard (instruments, SMS, OAuth) pins the
  checked address too since 2026-12-14 (SEC-14, DECISIONS #70, `lib/pinned-fetch.ts`): never a bare `fetch()` on an
  admin-typed URL, even after `checkOutboundUrl`. `ldap://` connects then upgrades with **StartTLS** before any bind (`startTls`,
  default on; a refused StartTLS refuses the bind, never cleartext); `ldaps://` = TLS. Every LDAP path
  unbinds in `finally` (each failed bind used to leak a socket). (2026-10-22.)
- **Validate before you sign (D03-09, 2026-10-22).** A gated handler runs its cheap checks (schema,
  existence, format, remarks, state) BEFORE `enforceReauth` / `enforceReauthAlways`, calling the SAME
  validator the write re-runs (no copy). An invalid request must cost no password and write no
  `REAUTH_*` row. By design still after the gate: a backup's content checks (inside restore) and PM
  upload row-level skips. Guards: `e2e/d0309-*.test.ts`; Configuration saves (roles, settings, e-signature policy,
  audit templates, field labels) since 2026-12-17, `e2e/wapt36-config-validate-before-sign.test.ts` (DECISIONS #96).
- **A page that is SUPER_ADMIN-only in the UI is SUPER_ADMIN-only on the API** (2026-10-22: tablet
  access, LDAP, `/config/dynamic/*`, cleaning-profile assignment, role assignments, branding, dashboard
  cards, report identity / labels / signatories, export options, schedule filters, audit templates,
  access matrix). Reads the app needs for every role (`*/current`, `/branding`,
  `/tablet-access/my-features`, `access-matrix/my-modules`) stay open. `field-ids` keeps its own
  `FIELD_ID_UPDATE` gate (a permission-tree question). **2026-12-11 (AZ-08, #64)** the READS too: access matrix,
  audit templates, cleaning-profile assignment, export options, report identity + signatories, PM / replacement
  schedule filters, pagination, export limit, backup format. Exception: the Roles & Access reads (`roles`,
  `roles/:role`, `users/:userId`) stay on `ROLE_MANAGE`, the page's own permission (the e-signature policy
  `action-reauth`, read AND save, is SUPER_ADMIN only since 2026-12-16, WAPT-20, #89; its Re-auth tab shows to the
  Super Admin only; `/action-reauth/my-actions` + `/check` stay open);
  `users/:userId` answers 404 for a hidden account and 403 for the same or a higher rank (read and save, the save before
  the signature; same rank since WAPT-07, #86). The Configuration index reads `my-modules`. **2026-12-16 (WAPT-06, #85)** also every route of
  `/api/notification-rules` and `/api/user-groups`, and the delivery logs + template list of `/api/notification-settings`
  (were CONFIG_READ / CONFIG_UPDATE, which ADMIN holds); a rule's Test send is signed with `MANAGE_NOTIFICATION_RULES`.
- 🔴 **An account is managed only DOWN the ranks (WAPT-07, operator 2026-12-16, DECISIONS #86).** Anyone but the Super
  Admin manages (edits, enables / disables, locks / unlocks, resets, decides the requests of, sets the overrides of)
  only an account ranked strictly BELOW its own: ONE rule, `canManageAccount` (`@digilog/shared`), used by
  `assertCanManageTarget` (API) and `useAccountReach` (web). So an Admin manages no other Admin and not its own account
  through Users (My Profile is separate). Never go back to `>` (one Admin reset another and read its temporary password).
  Creating / promoting to a role still uses `>` (not changed, operator's call).
- **Big totals are capped (operator 2026-10-22).** `GET /api/audit` and `/api/filters/events` count to
  10,000 and return `totalCapped: true` beyond it ("10,000+" in the UI); an export asks for
  `exactTotal=true`. `ALL_ROWS` (`lib/page-size.ts`) is only for tables that stay small; page or
  narrow anything that grows with use. 🔴 **Every bounded count passes an `orderBy` on its date column** (P-4, 2026-12-03, `lib/capped-count.ts`):
  Prisma turns `count({ where, take })` into `… ORDER BY id LIMIT take`, and the uuid order walked the primary key —
  115,377 pages / 2.6–13 s for one cold month of audit trail; ordered by `timestamp` it reads 646 pages / 86 ms. The audit name search (values inside rows) runs only within a
  date range of 31 days or less (37 s at one year without one). The COLUMN search (user, action, target, role,
  reason) is index-backed at any range since 2026-12-03 (7 pg_trgm GIN indexes, migration `20261203170000`; every
  searched column needs one, or the OR falls back to a full scan). Since 2026-12-02 the Audit Trail (page + FDM tab)
  OPENS on the last 31 days (`routes/audit/default-range.ts`), its sort is total (column, `chain_position`, `id`)
  and its export pins the end instant; Debug Traces counts to 10,000 too. Every sortable column has a
  `(column, chain_position)` index (I-2, migration `20261203180000`; role, one year: 7.3 s → 0.5 ms). A new
  sortable column needs one too (`audit-sort-column-indexes.test.ts`).
- 🔴 **Stage Approvals list is paged (2026-12-03, I-1):** `GET /api/stage-approvals?page=&limit=` → `pending` (EVERY
  PENDING row, any age, pinned) + `data` (one page of the window's decided rows, newest first, "10,000+"). Unpaged (APKs before 2026-12-04) = the old answer up to 5,000 rows, 400
  `PAGE_TOO_LARGE` past it. 30 days was 84,080 rows on the one-year copy and failed with a 500.
- 🔴 **One list answer of `/api/filters/cycles` or `/events` carries at most 5,000 rows (operator B1,
  2026-12-02; `filter-operations/page-row-cap.ts`, DECISIONS #44).** 400 `PAGE_TOO_LARGE` only when a page would
  really send more; normal pages never pay for the check; the cleaning record and every other list are uncapped.
  Tablet APKs built before 2026-10-23 ask `limit=1000000` → refused past 5,000 matching cycles. A search clause must
  be added ABOVE `assertAnswerWithinCap` (it counts with the same `where`), and via `where.AND`, never `where.OR`.
- 🔴 **Database time limits (2026-12-02, DECISIONS #45).** The API's PrismaClient runs with statement 30 s / lock
  6 s / idle-in-transaction 60 s (`lib/database-url.ts`, as `options` on the in-memory URL — NEVER put them in
  `DATABASE_URL`: migrate, pg_dump and the restore scripts read it). A long legitimate job lifts them for its own
  transaction (`lib/query-timeouts.ts` `liftQueryTimeouts` / `withoutQueryTimeouts`); a search must stay limited.
  `/api/health` has its own one-connection client (`lib/health-db.ts`). Timeouts / lock waits / an unreachable DB
  answer 503 `QUERY_TIMEOUT` / `SERVICE_BUSY` / `DATABASE_UNAVAILABLE`, never the SYSTEM_ERROR page. Env:
  `DB_QUERY_TIMEOUTS=off` (suite, restore helper, perf data generation), `DB_*_TIMEOUT_MS`.
- 🔴 **The four tablet reference lists are served from one shared, versioned copy (2026-12-03, P-1, DECISIONS #47).**
  `GET /api/assets/instances` (no search), `/api/assets/identifiers` (no filter), `/api/hierarchy/tree`,
  `/api/hierarchy/filters` (no `ahuId`) answer from `lib/reference-list-cache.ts`: built once per data version,
  the same bytes (the route's own serializer) to every caller. The version is two counters in `cache_versions`
  (`assets`, `cycles`), moved by DEFERRED (commit-time) constraint triggers on the 10 tables those lists read,
  once per transaction, never on rollback, so a committed change is seen on the very next poll. **A list served
  from it must read only tables in `CACHE_DOMAIN_TABLES`** (adding a table = its trigger in a migration + that
  list; `reference-list-cache-triggers.test.ts` compares them with the catalog). Restores disable triggers, so
  every restore path moves the counters (`bumpAllCacheVersions`) and clears the copy; `cache_versions` is not in
  JSON/SQL backups (`EXCLUDED_TABLES`). Never make the triggers immediate: the counter lock would come before the
  audit-chain lock (deadlock). `REFERENCE_LIST_CACHE=off` disables it. Measured on the one-year copy: instances
  848 → 15 ms, 20 tablets at once 6.8 s → 0.3 s.
- **The guest filter cleaning request is removed (operator 2026-12-03, DECISIONS #48).** No login-page / tablet
  link, no `/guest-request` page, no `/api/guest` module, no `guest-cleaning-requests` setting, no
  `GUEST_CLEANING_REQUEST` notification type, no `GUEST_CLEANING_REQUEST_SUBMITTED` audit action. Its notifications and
  setting were deleted by migration `20261203120000`; its AUDIT RECORDS too, by operator decision, knowing it breaks the
  chain at those positions: once, at API start, when that migration left the `pending-purge:guest-cleaning-request-audit`
  marker, with one chained `AUDIT_RECORDS_BULK_DELETED` record by `system` (`modules/audit/purge-removed-guest-records.ts`).
  "Filter Cleaning Requests (FCR)" is a different, signed-in feature and stays.
- 🔴 **A change never commits without its audit row (2026-12-02).** Write the change and its `auditLog(…, tx)` in
  ONE transaction (users, assets, every Super Admin console write and the AHU check now do). Lock order: filter_details
  → AHU rows → stage approvals → the audit chain (taken by the first `auditLog`). **Swept everywhere on 2026-12-03**
  (config, roles, dashboards, notification rules / settings, help, user groups, LDAP, PM, deviations, replacement,
  block change, profiles, templates, users, auth, JSON/BAK restore): data writes first, `auditLog(…, tx)` LAST (it
  takes the global chain lock, held only to commit); caches, QNNs and notifications AFTER commit. A restore takes the
  chain lock FIRST (`lockAuditChain`, before its TRUNCATE) or it deadlocks a live audit writer. Batches commit per
  entry; filter review / approve / reject per chunk of 100 (`DECISION_CHUNK_SIZE`). Event-only rows stay standalone
  (login failed, re-auth, test e-mail / SMS, report generated, backup exports, the pg_dump restore). LDAP JIT
  provisioning and attribute sync are NO LONGER best-effort: a failed audit = no account / no change, login refused.
  Known exception: the FDM filter edit composite's marker row. **An admin-request APPROVAL is one transaction since
  2026-12-04**: claim (holds the request row to commit) → the account change + its audit row → `ADMIN_REQUEST_APPROVED`;
  the userService writes join it through `InCallerTx` (`users/user.service.ts`; repository helpers take an `outer`
  tx and then leave the auth-cache eviction to the caller) and queue sessions / cache / notices on `after`, run after
  the commit (a failure there is logged + named in the answer, which carries the temporary password). A password-reset
  request decision claims its row first too (two simultaneous approvals set ONE password). The three status changes a
  sign-in makes (Super Admin auto-unlock / expiry cleared, temporary password EXPIRED→ENABLED) write
  `ACCOUNT_AUTO_UNLOCKED` / `ACCOUNT_EXPIRY_AUTO_CLEARED` / `ACCOUNT_ENABLED_AT_LOGIN` with the change, and the e-mail
  OAuth2 authorize + callback save their `UPDATE_EMAIL_CONFIG` row with it (the callback, which has no signed-in user,
  is attributed to the administrator who started it: `oauth2PendingBy`). Guards: the `*-audit-atomic.e2e.test.ts` files.
- 🔴 **An in-app notification after a commit never fails the change (2026-12-04).** Every one goes through
  `lib/notify-after-commit.ts` `notifyAfterCommit`: clipped to its columns (title 200 / message 1000), retried twice
  (100 / 400 ms), logged at error level on the final failure, returns whether it was written, never throws. A bare
  `await createNotification(…)` after a commit turned a committed change into a 500 (the client retried an action that
  had happened) and stopped the overdue-PM / password-expiry sweeps half-way. The PM deviation `notifiedAt` /
  `completionNotifiedAt` stamps are set only when the notices were written. Not durable across a crash between the
  commit and the insert (that needs an outbox table — not built). E-mail / SMS keep `dispatchNotification` + its delivery log.
- 🔴 **A locked account never unlocks by itself, and only Unlock lifts a lock (operator 2026-12-02, DECISIONS #46).**
  LOCKED (any role but SUPER_ADMIN, which stays exempt) until an administrator UNLOCKS it. Enable, Disable, a status
  edit, Reset Password and approving a reset / FORGOT_PASSWORD request answer 409 `ACCOUNT_LOCKED_USE_UNLOCK` ("This
  account is locked. Use Unlock.") before the signature. An admin can also LOCK an ENABLED account
  (`POST /api/users/:id/lock`, `USER_UNLOCK` = "Lock / Unlock Accounts", re-auth `LOCK_USER`, audit
  `ACCOUNT_LOCKED_BY_ADMIN` + reason). One login message: "Your account is locked. Contact administrator." Directory (LDAP) accounts — `authSource
  ldap`, not SA, LDAP on: `auth/password-check.ts` `isDirectoryManaged` — sign with the directory password (one check
  for login, re-auth, `/verify`, offline-grant), are never counted toward the lock, and get 409
  `PASSWORD_MANAGED_BY_DIRECTORY` on change-password / reset; Unlock clears the lock without a temporary password;
  expiry and the forced change are skipped.
- 🔴 **A restore ends every session (2026-12-03, A12).** The backup carries `sessions`, so a restore used to bring back
  tokens signed out since. JSON/BAK end them inside the restore transaction (before the cache-counter bump, which
  stays last), pg_dump right after `pg_restore`, `scripts/restore-database.ps1` in its postlude; the auth cache is
  cleared (`clearAuthCaches`). One statement: `modules/backup/end-sessions.ts`. Every in-app restore that happened
  ends with a database-wide ANALYZE (P-6, DECISIONS #80, `backup/refresh-statistics.ts`; a failure never fails it). The tablet's idle logout
  (Password Policy Auto Logout) runs ONLINE only; offline it never signs out (D2). **A .dump restore renews the API's
  database connections after every load (2026-12-16, `replacePublicSchema` → `renewDatabaseConnections`):** it rebuilds
  the schema, every enum gets a new internal number, and a statement prepared before then with a LIST of enum values
  failed (XX000 "cache lookup failed for type") until those connections closed (an API restart): rule notifications stopped. Anything new that
  drops and recreates types under the running API must renew them too.
- 🔴 **A backup over 100 MB (or a pg_dump script of any size) is restored from the SAME Restore from Backup section
  (operator 2026-12-17, DECISIONS #91), by the server tool, with the application DOWN from the confirm to the end.**
  The page uploads it in 16 MB pieces (`apps/web/src/lib/large-backup.ts`), the server checks it in the background
  (`modules/backup/large-backup.ts`, + the CURRENT chain while the app still runs), the signed request
  (`large-restore.ts`: `BACKUP_RESTORE_REQUESTED` + a request file in `<BACKUP_DIR>\restore-requests`) starts the
  on-demand SYSTEM task "DigiLog Restore Database" (no time limit) = `restore-database.ps1 -FromApp`: stops the API
  FIRST, re-checks the request against the database (helper `verify-request`) and the file, asks nothing, writes
  `<BACKUP_DIR>\restore-status\<id>.json` BEFORE it starts the API again (success or rollback); the page waits on the
  public `GET /api/backup/restore-outcome/:id` (state only). Never let the tool ask a question in that mode (the task is
  `-NonInteractive`), and never move the status write after `Start-Api`.
  - **Every backup FILE the FMS makes is signed** (`lib/backup-file-signature.ts`: a trailer line, sha256 + HMAC with
    `AUDIT_CHAIN_KEY`): DUMP download, nightly backup, the tool's safety backup. An Admin restores only a file THIS
    server signed (large, and a small DUMP: `assertDumpRestoreAllowed`, before the password); anything else is Super
    Admin only. A new backup writer signs its file.
  - **The server tool now applies #88 and #69** (helper `keep-live-copies`, before the carry-over) and **locks psql**
    with its own random `\restrict` key before the backup streams in (WAPT-28; the file's own pair is dropped). Never
    stream a backup into psql without that lock.
  - One whole-chain walk (`lib/whole-chain-check.ts`) for the tool and the app.
- 🔴 **Every report download keeps a server copy (2026-12-08, DECISIONS #59).** A report is saved ONLY through
  `downloadReportFile` (`apps/web/src/lib/report-copy.ts`): it saves the Blob, then sends the same Blob to
  `POST /api/audit/report-copy` (bound to the signed export's `REPORT_GENERATED` row, `exportId`) or, for a review,
  `POST /api/report-reviews/:id/copy`. `report.save` / `exportToExcel` take a REQUIRED `ServerCopy`, so a new export
  that forgets the copy does not compile; `src/__tests__/report-server-copy-guard.test.ts` forbids `doc.save(` and
  a second `saveBlobAs`. Copies go to `REPORT_COPY_DIR\<report type>\` (`D:\FMS-reports` on an install; dev:
  `C:\Users\hello\digilog-dev-reports`), write-once, never deleted. A missing top folder is REFUSED, never created
  (it would inherit the drive's permissions). Backups: `BACKUP_DIR` (`C:\ProgramData\DigiLog\backups`), newest 14 days (#72).
- 🔴 **A second copy of every nightly backup (WAPT-48, operator 2026-12-22, DECISIONS #108).** The Super Admin sets the
  folder on Configuration → Second Backup Copy (`/config/backup-copy`; `GET`/`PUT /api/backup/copy-folder`, SUPER_ADMIN
  only, always-on `UPDATE_BACKUP_COPY_FOLDER`, `CONFIG_CHANGED` record; `system_config` `backup-copy-folder`). The folder is
  TYPED (a browser cannot browse the server). The text is checked before the password (`backup/backup-copy-folder.ts`
  `copyFolderFormProblem`: a full path, not the backups' drive or share, not a share on this server); the folder itself
  AFTER it (`probeCopyFolder`: exists, is not a link, write + read back; a share must resolve to a private address):
  probing a share connects with the server's computer account, so it is never done unsigned. Never create the folder.
  The nightly task copies after the backup (`scripts/backup-copy.ps1`, dot-sourced by `backup-db.ps1`: `.partial`,
  SHA-256 compare, rename, newest 14 days kept there) and repeats the text check (`Get-DigilogCopyFolderProblem`, kept
  equal to the app's by `backup-copy-script.test.ts`). A failed copy NEVER turns Result to FAIL (OQ TS-01 12.12): it is
  the status file's `Copy` / `Copy to` / `Copy note` lines, read by `GET /api/system-health/nightly-backup` and the
  Super Admin dashboard banner (`nightly-backup-status.ts`: backup failed / copy failed after the folder was set = red,
  backup older than 36 h / folder set 36 h+ with no copy = amber). The status file and `backup.log` are UTF-8 without a
  mark since then (identical bytes for plain English). Not encrypted (option B declined); a restore brings back the
  setting the backup held.
- 🔴 **The password expiry count restarts ONLY when the period is lowered (operator 2026-12-22, DECISIONS #109).** Every
  expiry check (sign-in, every request, the nightly notices) floors a user's count at `passwordExpiryFloor` (the
  `system_config` `password-expiry-clock` row; a server not saved since then: the policy row's save time). Only the
  policy save writes that row (`lib/password-expiry-clock.ts`, under the policy row's lock): lowered / turned on =
  restart at the save; raised, off, same value, another field = no change. Never floor at the policy row's
  `updated_at` again (any save moved it, so re-saving the page postponed expiry for ever).
- **Rate limiters must use `rateLimitKeyGenerator`** (`apps/api/src/lib/rate-limit-key.ts`).
  Keying on `req.ip` alone lets an IPv6 attacker rotate the host portion of their
  /64 for an unlimited budget. (DEP-5, 2026-08-18.)
- **Server IP changes (2026-10-10):** the cert covers the LAN's whole /24 (`scripts/issue-lan-cert.ps1`,
  install + upgrade; dev: `certs/san-list.txt` + `refresh-lan-cert.ps1`), and the tablet rediscovers
  the server (`lib/server-discovery.ts` + native `ServerScanPlugin.java`, matched on `/api/health`
  `serverId` = cert authorityKeyIdentifier). Never move discovery into WebView fetches (OOM) and never
  adopt a server without a matching serverId automatically ("Find server" OFFERS the one trusted server whose
  serverId changed — a certificate renewed under another issuer — and the operator confirms, 2026-10-31). A move to
  ANOTHER network range is handled by the `DigiLog Certificate Check` task (re-issues the FMS certificate from the
  same CA; skips a company certificate). Plan: `tasks/AUTO-IP-RECOVERY-PLAN.md`.
  **Every server name/IP/port lives in `digilog-addresses.ini`** (dev: repo root → `apply-addresses.bat`;
  installed: `C:\ProgramData\DigiLog\config\` → Start menu "Apply server addresses"). It drives the
  certificate, `PORT`, `ALLOWED_ORIGINS`, firewall, Vite + start-digilog ports. Never hand-edit those
  keys; never move DB-stored URLs (instruments, SMTP, LDAP) into it — those changes must stay audited.
- 🔴 **Only FIVE rate limits exist (2026-10-10, operator decision; the fourth 2026-12-10, G-03; the fifth 2026-12-16,
  WAPT-21, #90; AUTH-04 2026-12-11 added a per-session COUNTER, not a limit):** `POST /api/auth/login`
  (100/min), `/verify` (50/min), `/change-password` (50/min), the public user lookup on the sign-in
  page (10/min per address, `USER_LOOKUP_RATE_LIMIT`), and the profile-photo upload (30/hour per signed-in ACCOUNT,
  `PHOTO_UPLOAD_RATE_LIMIT` + `signedInUserRateLimitKey`; it slows a flood, it does not cap disk use). No app-wide limit
  (`global: false` in `app.ts`); every other route/public endpoint is unlimited. The three password limits are the
  only brake on guessing the SUPER_ADMIN password (SA is exempt from lockout) — don't remove
  them without asking. Locked by `lib/__tests__/rate-limit-policy.test.ts`.
- 🔴 **Security audit group 2 (2026-12-10, DECISIONS #62; INF-01(c) + FE-01 second half #63):**
  - **Audit chain:** a position comes from the one-row `audit_chain_head` (`next_audit_chain_position()`, in the
    writer's transaction), never straight from the sequence; every restore sets the head from the restored trail.
    `audit_trail_no_truncate` refuses TRUNCATE. verify-chain reports `CHAIN_START_MISSING` / `CHAIN_TAIL_MISSING`.
  - **User IDs are case-insensitive:** look a typed User ID up ONLY through `lib/username.ts` (exact spelling first,
    nothing when two match); unique `users_username_lower_key` + partial `users_ldap_dn_lower_key`. Never
    `equals` + `mode: 'insensitive'` for an exact match: Prisma sends an unescaped ILIKE (`_`, `%` are wildcards).
  - **Audit / debug pages above 1,000 rows** are sent in pieces of 1,000 (`lib/page-pieces.ts`), no cap.
  - **Setup trusts no folder it did not make:** `secure-paths.ps1` refuses links before any icacls and sets the owner
    first; a first install refuses anything in the WHOLE data root Setup did not make or another account owns, looks
    again after locking the data root ITSELF (SYSTEM + Administrators, Users list only; WAPT-49, DECISIONS #110: was
    open to every user's create + Setup's `service-modify`; every upgrade locks it too, `Protect-DigilogDataRoot`); `db\` and a program
    folder outside Program Files are locked. 🔴 `initdb` / `pg_ctl` drop Administrators from their token: from step 3 to
    3b `db\` + `logs\` name the Setup account (`Open-DigilogFolderForProvisioning`); a lock before provisioning without
    it = no database (INF-08 broke every first install 2026-12-12..22). Every permission lock goes through `Set-DigilogLockedAcl`: lock the path FIRST,
    then remove every other entry on it, then `/reset /T` its CONTENTS (`/inheritance:r /grant:r` alone kept a
    hand-set entry). 🔴 Never `/reset` the path itself: it reopens a locked secret to its parent's entries. A kept `digilog.env` is FMS's own
    ONLY with Windows' install record (`HKLM\SOFTWARE\Controlytics\FMS` `DataRoot`, or Setup's uninstall entry for
    an older install; `Test-DigilogInstallRecord` = `FmsInstallRecordedFor`): Setup, `upgrade.ps1` and
    `install.ps1` refuse otherwise. A data root deleted by hand needs `reg delete "HKLM\SOFTWARE\Controlytics\FMS"
    /f /reg:64` too.
  - **Tablet:** https only (an http Server Address is refused or ignored), the server shown on the login screen,
    RELEASE build only (`scripts/build-apk.ps1`, key in `%USERPROFILE%\fms-signing`, never in the repo; checked by
    `scripts/apk-checks.ps1`): not debuggable, no backup, no cleartext, no WebView debugging. The first release APK
    needs a one-time uninstall per tablet (the old app was debug-signed). A SITE APK trusts ONLY its site
    (`apps/android/site-apk/network_security_config.xml`, swapped in by `build-site-apk.ps1`, checked with
    `apk-checks.ps1 -SiteOnlyTrust`; a public authority is refused by `scripts/is-public-root.mjs`); the general
    APK still trusts system + user, and `build-apk.ps1` refuses to build while a site's settings are left in place. A release build renames resources (`res/raw/rootca.pem` → `res/Kx.pem`): find
    an APK's file through its resource table (`RootCaFile` / `NscFile`), never by a fixed path.
- 🔴 **Security audit LOW (2026-12-11, DECISIONS #64). Never reopen these doors:**
  - **Offline queue owner = the session TOKEN** (`readSessionUserIdentity`, `apps/web/src/lib/local-context.ts`), never
    the cached profile (a 401 clears it; after a sign-in it is the PREVIOUS user's until /me answers). Only
    `executeOrQueue` calls `queueOperation`, and it refuses with no session (`OFFLINE_SIGNED_OUT`); the badge and both
    drain partitions read the same identity. Rows with no owner still drain (operator decision pending).
  - **The offline grant is dropped only through `clearOfflineReplayGrant`** (`lib/offline-replay-grant.ts`): every
    sign-out (the 401 one too) and every sign-in.
  - **A password checked inside a session goes through `checkSessionPassword`** (`lib/session-password-guard.ts`):
    `maxFailedAttempts` wrong ones in a row END the session (401 `SESSION_ENDED_PASSWORD_FAILURES`), Super Admin too.
  - **Never log Prisma's error text** (it holds the values sent): log `{ err }`; the serializer
    (`lib/prisma-error-log.ts`) summarises. A secret settings field needs its `REDACT_PATHS` entry (`lib/logger.ts`).
  - **An administrator-typed regular expression runs only through `lib/admin-regex.ts`** (vm + timeout), checked
    before the signature on save, skipped (never a failure) when slow at send time. Never `new RegExp(adminText)`.
  - **A restore checks the database protections** (`modules/backup/required-schema.ts`): a new protection object goes
    into `scripts/verify-migrations.required.sql`, which the restore reads too.
  - **Production refuses to start without `AUDIT_CHAIN_KEY` + `AUDIT_CHAIN_KEYED_FROM`** (`auditChainKeyProblem`); an
    upgrade adds a missing key (`scripts/audit-chain-key.ps1`) and never changes one.
  - `/uploads/` serves images only; no source map is built, served or shipped; HTTPS = TLS 1.2-1.3, ECDHE + AEAD
    (`lib/tls-policy.ts`); a LOCKED account answers 403 `ACCOUNT_LOCKED` to any password; every saved report copy writes
    `REPORT_COPY_SAVED` (sha256).
- 🔴 **Security audit decisions (2026-12-12, DECISIONS #65). Never reopen these doors:**
  - **The e-mail, SMS and directory passwords are stored SCRAMBLED** (`lib/config-secrets.ts`, AES-256-GCM, key from
    `CONFIG_SECRET_KEY` in digilog.env, never in the DB). Every write of `notification-email` / `notification-sms` /
    `ldap` goes through `sealConfigSecrets`, every use through `openConfigSecrets`, every page read through
    `maskConfigSecrets`; a new secret field goes into `CONFIG_SECRET_FIELDS` first. `config-secrets-boundary.test.ts`
    holds the exact list of places. Production refuses to start without the key; Setup writes it, an upgrade adds it
    (`scripts/config-secret-key.ps1`) and NEVER changes it (a changed key = every stored password lost). An unreadable
    value (a backup from another server) counts as empty; the dashboard names it (`/api/system-health/config-secrets`).
    🔴 This dev PC has NO key in `apps/api/.env` on purpose: ask the operator before adding one (the next start would
    rewrite digilog_db's settings rows and write an audit row).
  - **A delete that would leave history pointing to nothing is refused** (409 `HAS_HISTORY`, `lib/history-links.ts`,
    one list shared with the daily check `lib/history-reference-check.ts`): PM schedule delete and the Filter Data
    Management PM visit / cleaning-cycle / retired-filter delete and Unretire. Checked before the signature and again
    in the transaction. Never add a delete of a filter, cycle or PM visit without `assertNoHistoryLinks`.
  - **A DISABLED account answers 403 `ACCOUNT_DISABLED` to every password** (AUTH-02), like LOCKED.
- 🔴 **Security audit decisions (2026-12-14, DECISIONS #66):** G-01 (network lock-out) KEPT as it is (#46 unchanged).
  LOG-11: a replayed step's `offlinePerformedAt` may be at most **72 h** back (`MAX_OFFLINE_STALENESS_HOURS`, was 30
  days). A cycle with a REPLAYED step 4 h+ late carries `lateEntryMinutes` on `/api/filters/cycles` + `/cycles/:id`
  (`lib/late-entry.ts`), shown as "Entered late: …" (Cleaning Record: a line INSIDE Stage Remarks, never a column (#72,
  the approved OQ column lists), screen / PDF / Excel; lifecycle report, cycle detail page + PDF / Excel, Filter
  Traceability, tablet cards).
  "Replayed" = the marker written only when the server took the client's time (`__offlineReplay` start / complete /
  terminate, `__offlineEntry` advance / bypass, `offlinePerformedAt` checklist). Never use `created_at - performed_at`
  alone: the Super Admin console and manual updates store chosen times. A new replay writer must write a marker.
  SEC-06 (DECISIONS #67): `POST` / `PUT` / `DELETE /api/assets/instances` require the permission of the RECORD's kind
  (`assets/kind-permission.ts`: a filter = `FILTER_*`, every other kind = `FILTER_HIERARCHY_*`, `ASSET_*` either),
  before the AHU gate and the signature. Never widen a generic route's union without a kind check.
  SEC-05 (DECISIONS #68): an uploaded .xlsx is opened ONLY through `lib/xlsx-guard.ts` `loadUploadedWorkbook` (50 MB
  unpacked, measured with zlib under a limit, before the signature; 413 `FILE_TOO_LARGE_UNPACKED`, 400 `INVALID_XLSX`).
  Never `xlsx.load` an upload directly.
  INJ-06 rest (DECISIONS #69): a .dump restore checks the archive's audit history right after the load
  (`backup/dump-audit-check.ts`: Verify Chain up to its last position + no live audit record changed, before any live
  row is carried back); a refusal rolls back and answers 400 `BACKUP_AUDIT_CHAIN_INVALID`; "Restore anyway" (`force`)
  reaches the dump path and is recorded.
  SEC-14 (DECISIONS #70): an admin-typed HTTP(S) URL is called ONLY through `hardenedFetch` or, with the addresses
  `checkOutboundUrl` returned, `pinnedFetch` (`lib/pinned-fetch.ts`, node http/https with the checked addresses as the
  connection's lookup, the typed name kept for Host + TLS). A bare `fetch()` resolves the name again (DNS rebinding).
- 🔴 **The approved OQ documents win (operator 2026-12-14, DECISIONS #72).** `oq_updated/Updated_02-12-2026/`
  (Protocol + TestCase01..11) is approved by Granules QA and other departments: NEVER edit it. A change to anything a
  step quotes (a message, a column list, a menu, a folder, a format list) must keep the step true, or be asked first.
  Pinned by tests: the Cleaning Record columns + PDF remarks title (`history-page.test.tsx` "OQ"), the gateway's
  "Request failed" (`instrument-fetch.test.ts`, `equipment-groups-page.test.tsx`), the Admin's five backup formats
  (`backup-page.test.tsx`), backups in the data root for 14 days (`windows-scripts.test.ts`).
- 🔴 **A profile photo needs a sign-in (S9, DECISIONS #75, 2026-12-14).** `/uploads/photos/` is no longer in
  `PUBLIC_GET_PATHS` (`/uploads/branding/` stays: the sign-in page logo). The web shows a photo ONLY through
  `hooks/use-photo-src.ts` (fetched with the token, shown from a `blob:` address; the CSP allows `img-src blob:`), never a
  bare `<img src="/uploads/photos/...">`, which now answers 401.
- **Switched-off server checks are kept and warned about (S10, DECISIONS #76, 2026-12-14).** E-mail / LDAP
  certificate check and LDAP StartTLS: off only when stored `false`; the Super Admin dashboard says so
  (`GET /api/system-health/tls-checks`, rule `lib/tls-check-status.ts`, read through `getEmailConfig` /
  `ldapService.getConfig`, never a new reader of those rows). Both pages carry the switches.
- **A hand-entered retirement / replacement says so (LOG-08, DECISIONS #78, 2026-12-15).** The two list feeds carry
  `manualRecord` (`ENTERED` / `CHANGED` / null, `filter-operations/manual-record.ts`); the web shows it INSIDE the
  performer cell (`apps/web/src/lib/manual-record.ts`), never as a column (#72) and never naming who keyed it in. A Filter
  Data Management performer must be a user, checked before the signature (`super-admin/performer.ts`).
- **Sign-out and sign-in clear the page's data (FE-07, DECISIONS #79, 2026-12-15):** `clearPageDataCache`
  (`apps/web/src/lib/page-data-cache.ts`) in `useAuth().logout` / `.login` and the tablet's `mobile-login.tsx`. A new
  sign-in path must call it too. The tablet's offline reference copies (IndexedDB) are kept on purpose.
- **The last INFO findings (DECISIONS #82, 2026-12-15):** `NOT_EMITTED_AUDIT_ACTIONS` (`@digilog/shared`) names the 34
  registry actions nothing writes (a 403 is never an audit row); emit one = take it off (`audit-actions-not-emitted.test.ts`).
  A NEW early `lockAuditChain(tx)` must lock only audit_trail rows after it (`audit-chain-lock-sites.test.ts` lists the
  reviewed sites). The deployment check WARNs on a `.env` beside the API that is not the configured settings file (G-07).
  P-7 and LOG-09 skipped (operator); INF-15 (a CSP inside the APK) waits for an APK build + device check.
- 🔴 **At most 5,000 items in one list of one request (SEC-15, DECISIONS #71).** `lib/list-size-guard.ts`, a global
  `preValidation` hook: 400 `TOO_MANY_ITEMS` before validation, permission and password. Exempt by name only (operator):
  `POST /api/report-reviews` (bulk-operate was exempt until 2026-12-19, WAPT-43, DECISIONS #103). A page that can select more sends `inPieces()`
  (`@digilog/shared`) inside ONE re-auth callback.
- Capacitor APK uses **HTTPS**; its Server Address is set on the tablet (`VITE_API_URL` is built blank)
- 🔴 **Dates/times: never a native `<input type=date|datetime-local|time>` (2026-12-01).** It shows the DEVICE
  format, which the Date & Time config cannot reach. Use `components/ui/date-input.tsx` (`DateInput` /
  `DateTimeInput` / `TimeInput`: same value contract, configured format, calendar popover, touch). Display via
  `useDatetimeFormat()` (`formatInputDate` for a bare `yyyy-mm-dd`); server text via `formatDateWith` /
  `formatDateTimeWith`. Plan: `tasks/DATETIME-FORMAT-EVERYWHERE-PLAN.md`.
  **A `@db.Date` column (PM planned / window, deviations, replacement schedule) is a calendar DAY, not an instant
  (2026-12-02, A14):** show it with `lib/date-column.ts` (`useDateColumnFormat`, `dateColumnDay`; API twin
  `lib/format-date-column.ts`), edit it in a DATE box sending a bare `yyyy-mm-dd` (Super Admin dialog field type
  `'date'`, never `'datetime'`). Through the zone it showed — and in India SAVED — the day before. The console
  refuses anything but a bare day for those fields (400 `INVALID_VALUE`).
- 🔴 **AHU ON/OFF + FCR (2026-12-01).** While an AHU is ON (`ahus.running_state`), NO activity on its filters:
  every cycle write, retire/replace, RFID assign/unassign, status/lifecycle moves, filter create/edit/move/delete,
  stage approvals, Super Admin cycle/event CRUD → 409 `AHU_RUNNING` BEFORE the signature (`modules/ahu-state/
  ahu-running-gate.ts` + `modules/assets/ahu-gate-targets.ts`); one global popup (`components/ahu-running-dialog.tsx`,
  `isAhuRunningError`); the tablet refuses offline from `lib/ahu-running-cache.ts`; offline replay is exempt and
  recorded (`AHU_RUNNING`). ON/OFF is request → **SWITCH** (operator 2026-12-05, "i dont need like approve"; DECISIONS
  #52): a user of the switch role opens the request and clicks **Switch ON / Switch OFF** as it asks (or Reject, reason
  mandatory) and the AHU switches at once; no approval step, still signed, and the requester never switches their OWN
  request. Keys kept: status `APPROVED` (reads "Done"), `approveRoles` (labelled Switch Roles), `AHU_STATE_APPROVE`,
  `APPROVE_AHU_STATE`, the `AHU_STATE_APPROVED` notification type; the decide body takes `SWITCH` (and `APPROVE` from an
  older APK); new rows are audited `AHU_STATE_REQUEST_DONE` (`AHU_STATE_APPROVED` kept for older rows). A request
  notification opens AHU → Requests (`lib/notification-links.ts`; web `?tab=requests`, tablet `initialTab`). Roles +
  `midCleaningOnPolicy` REFUSE|FREEZE live in `ahu-state-approval` (`/api/ahu-state`). An FCR (`/api/fcr`) is **OPEN
  the moment it is raised** (operator 2026-12-05, "for fcr also same process"; DECISIONS #53): stored `APPROVED` (= open),
  what each AHU item covers frozen in the create transaction, its cleaning in My Tasks at once, the receiving roles
  (`fcr-approval.approveRoles`, labelled Receiving Roles) notified, a Super Admin's request too (nothing exempted). The
  notification opens FCR → Requests (`lib/notification-links.ts`), where each open item has **Clean** (web
  `fcrCleanPath`, tablet the wrapper's `cleanFcrTask`). No decision columns are written at create: every progress map,
  the start gate and My Tasks read ONE start time, `fcrOpenedAt` (`fcr-cycle.ts`: `decidedAt ?? requestedAt`). **Reject**
  stays (reason mandatory; the requester may reject their own) but only before the cleaning starts: a running FCR cycle
  or a cleaned filter → 409 `FCR_CLEANING_STARTED`, before the signature and again in the transaction, which serialises
  with a cleaning start on the request row (Reject `FOR UPDATE`, the start `FOR SHARE` in `findOpenFcrItemForFilter`;
  lock order filter_details → AHU → fcr_requests → audit chain). A request still
  PENDING from before 2026-12-05 shows "Open for cleaning" (decide `ACKNOWLEDGE`, or `APPROVE` from an older APK;
  re-auth `APPROVE_FCR`; audit `FCR_ACKNOWLEDGED`, cleanings count from then); on any other row ACKNOWLEDGE is 409
  `INVALID_STATUS`. Keys kept: `approveRoles`, `FCR_APPROVE`, `APPROVE_FCR`, the `FCR_APPROVED` notification type.
  The create answer carries `acknowledgedAtOnce` / `approvedAtOnce: true` for older APKs. **Since 2026-12-06 (operator,
  DECISIONS #54, migration `20261206090000` + install baseline) the OPERATOR raises AHU ON/OFF and FCR requests and the
  SHIFTOFFICER switches the AHU / receives (or rejects) the FCR**: role lists set exactly, each role holds only its own
  side (Operator lost FCR receive, Shift Officer lost FCR request), AHU + FCR menu items and tablet tiles for both, and the
  password is asked on all six actions (REQUEST_* the Operator, APPROVE_* / REJECT_* the Shift Officer). Not add-only:
  installed servers get it at upgrade, replacing their AHU/FCR choices (it superseded `20261203160000`, both roles
  request and receive FCR). Open items are My Tasks tasks for FILTER_OPERATE;
  ONLY a cycle started with cleaning reason `FCR` (allowed only with an open item; linked via
  `cleaning_cycles.fcr_item_id`) completes them; places follow `filter-slots.ts` (replaced → new filter inherits;
  retired → drops out). New pages are the SAME component on web and tablet tiles. AHU/FCR menu items and tablet
  features (`ahu_state`, `fcr`) are ticked per role by a Super Admin — no backfill (a backfill would re-grant VIEW on
  every role save). Exceptions by operator decision: 2026-12-03 FCR for OPERATOR and SHIFTOFFICER (add-only migration);
  2026-12-06 AHU + FCR for both, split request / act (migration `20261206090000`, DECISIONS #54). Plan: `tasks/AHU-ONOFF-AND-FCR-PLAN.md`.
  **2026-12-02:** every gated write repeats the check INSIDE its transaction after locking filter_details → AHU rows
  (A15; still also before the signature). Offline (B5): the map is saved `{ map, savedAt }`, refreshed every 30 s
  while online (tablet shell + desktop Filter Operations, `lib/use-ahu-running-refresh.ts`), first in every full sync
  and after every queue drain; the refusal sits at the ONE offline door, `use-offline.ts` `executeOrQueue`, so a
  desktop browser refuses too. Never-saved map → refuses nothing (fail open, by design).
- 🔴 **Offline cache LRU counts EVICTABLE rows only (2026-12-02).** `evictLruCache` used to subtract the cap from ALL
  rows while only non-exempt rows could go, so above ~1,000 filters (one exempt `filter-state-*` row each) every
  other cache row — the AHU map and the missed-PM map included — was deleted after every queue drain.
  `isLruExemptKey` (`lib/offline-store.ts`) also protects the offline GATE caches (`ahu-running-map`,
  `pm-pending-tasks-map`, `blocked-filter-ids`, `block-change-mode`): a gate cache whose absence turns a refusal into
  "allowed" must be on that list. A 5xx / 429 / lost link / refused replay grant never spends a queued op's retry.
- Light theme only — `bg-white`, `bg-slate-50`, `border-slate-200`, gradient dialog headers OK
- **Design system = `apps/web/src/app.css`** (UI redesign 2026-10-01): IBM Plex Sans/Mono
  self-hosted, `brand-*` / `accent-*` scales derived from the selected theme (`cyan-*` /
  `teal-*` are remapped onto them), tight radii, low shadows, sentence-case labels. Use
  `brand-*` for anything brand-coloured; status colours stay semantic. Rules + the list of
  what must NOT be recoloured: `apps/web/CLAUDE.md` § "Theme / design system".
- **Sidebar RBAC redesign (2026-06-30, branch RFID):** `packages/shared/src/types/permission-tree.ts`
  (`PERMISSION_TREE`) is the **single source of truth** — a Sidebar→Page→Action catalog. Each node
  carries `permissions` (grant-expansion set = the role-config toggle), `gate` (the *discriminating*
  backend permission `useCan()` checks — `[]` = SUPER_ADMIN-only), `reauthAction`, `enforce` (a/b/c),
  `configurable` (is it a role-toggle), and per-group `visibilityPrivilegeIds`. `FEATURE_PRIVILEGES`,
  `FEATURE_PRIVILEGE_CATEGORIES`, `FEATURE_TO_PERMISSION_MAP`, and `SIDEBAR_PRIVILEGE_MAP` are now
  **derived** from the tree (hand-maintained originals retired; frozen-snapshot test locks zero drift).
- SUPER_ADMIN bypasses frontend permission checks. **Button gating uses the `useCan('<node-id>')` hook**
  (`apps/web/src/hooks/use-can.ts`, ~19 pages) which gates on the node's `gate`; sidebar visibility uses
  `isSidebarItemVisible()` over the tree. The older inline `isSuperAdmin || perms.includes(...)` pattern
  remains only for non-button logic (PM workflow-role checks, data-layer queries). Grant set ≠ gate:
  never OR over `permissions`/`resolveNodePermissions` as an auth check (it includes read deps).
- Feature toggles need BOTH frontend visibility perm AND backend route perm — encoded in each tree node;
  `FEATURE_TO_PERMISSION_MAP` (derived) still drives the backend role→permissions expansion (`config.service.ts`).
- 🔴 **A node's grant set must never contain another node's GATE.** That is how a
  read/adjacent toggle silently hands out a write capability. Three found so far:
  `ASSET_*` (2026-07-01), and on **2026-09-04** `replacement_schedule.view` →
  `REPLACEMENT_SCHEDULE_UPLOAD` (viewing granted uploading) and `filters.retire` →
  `FILTER_OPERATE` (retiring granted the whole cleaning operation, though
  `/filters/:id/retire` gates on `FILTER_RETIRE` alone). **2026-10-21 (QA Phase 4)** five more,
  all fixed: `pm.upload`/`pm.resubmit` → `PM_CREATE`, `pm.edit_entry` → `PM_UPDATE`,
  `cleaning_profiles.edit` → `FCP_UPDATE` (= Edit Checklists), `filters.replace` →
  `FILTER_OPERATE`. Now locked tree-wide by `permission-tree.test.ts` ("no configurable toggle
  grants another configurable toggle's write gate"; `*_READ`/`*_VIEW` exempt). Each matching
  ROUTE must also take only its button's gate — an `requireAnyPermission(broad, specific)`
  alternative is the same leak on the server side.
- **Only the 94 ids in `FEATURE_TO_PERMISSION_MAP` grant anything** (counted 2026-12-22: 138 tree nodes, 94 configurable); the other 44
  `PERMISSION_TREE` nodes are enforced-only and their toggles are inert. `PM_EXECUTE`
  comes only from `pm.execute` — `my_tasks.perform` grants nothing.
- **`updateRoleConfig` cannot revoke an unmapped permission**: it keeps
  `currentPerms.filter(p => !allMappedPerms.has(p))`, so `ASSET_*`, `ENTITY_ASSIGN`
  and dead constants survive every save. Clear those with `PUT /api/roles/:name`.
- **Live role↔permission matrix** (applied from the operator's `Role privileges.docx`,
  2026-09-04): [`tasks/ROLE-PRIVILEGES-DOC-ALIGNMENT.md`](tasks/ROLE-PRIVILEGES-DOC-ALIGNMENT.md)
  + `tasks/role-privileges-baseline/` (target matrix, before/after, per-role delta).
  **2026-12-07 (DECISIONS #58, migration `20261207130000`):** editing an APPROVED filter / PM visit / replacement row
  follows ONE setting, `approved-record-edit` (`NOT_EDITABLE` | `REAPPROVE` default | `DIRECT`). Under REAPPROVE the
  record goes back to the first workflow step, is NOT in force until approved again (filter un-operable, PM visit out of
  My Tasks, replacement row off the tablet) and shows "Approved record details changed by <user>"
  (`edited_after_approval`). Work already done = 409 `APPROVED_RECORD_WORK_DONE`, before the signature. Editors = the
  workflow's upload roles; Supervisor + Shift Officer got `pm.edit_entry`. 🔴 An edited filter waiting for re-approval
  STILL COUNTS for its AHU (operator: "Keep counting it"): `COUNTED_FILTER_WHERE` = approved OR `editedAfterApproval`
  (as `AND: [{ OR }]` — a caller adds its own `OR`), and its place keeps `in_service_since` (migration `20261207140000`)
  so re-approval never makes it new. Never count APPROVED-only again: the other filters' work completed the AHU's PM
  visit without it (guard `edited-filter-still-counted.e2e.test.ts`).
  Change a role's access there, not ad hoc. **2026-12-07 (DECISIONS #56, migration `20261207090000`):** SUPERVISOR
  replaces filters too (web + tablet): ONE `filters.replace` privilege covers both, so the SOP / DS split "tablet yes,
  web no" cannot be configured; the SOP privilege table and OQ TS-10 were changed instead (QA's Replacement List View too).
  **2026-12-07 later (DECISIONS #57, migration `20261207120000_role_privileges_from_sop_table`):** the operator answered
  every SOP-table row and every non-table privilege (roles + password = "every role that has it"); the migration and the
  install baseline are GENERATED from one target and SET the six roles' toggles, menu items, the answered e-signature
  rows, the Admin dashboard cards, QNN roles and PDF-only exports (not add-only). `install-baseline.test.ts` holds the
  whole matrix. The target + generator + answers live in `tasks/role-privileges-baseline/2026-12-07/`.
- RBAC redesign analysis + phase plans: `tasks/RBAC-SIDEBAR-REDESIGN-ANALYSIS.md`, `docs/superpowers/plans/2026-06-30-rbac-sidebar-phase-{1..5}.md`. Phases 1–3 + 5 done; Phase 4 (per-page View) optional/not executed.
- New config defs must be imported in `config-discovery.ts` AND registered as a card in `config/index.tsx`
- 🔴 **Every remarks / reason field is mandatory, web AND tablet (operator 2026-12-01)** — including the cleaning
  stage remarks (one remark per scan; a batch's one remark applies to every tag; no auto-generated fallback text).
  ONE rule, `@digilog/shared` `remarks.ts`, measured after trimming: remark ≥3, change reason ≥5, justification ≥10,
  max 2000. API `lib/remarks.ts` `requireRemark` runs BEFORE the re-auth gate; web `components/ui/remarks-field.tsx`
  (button disabled, never toast-only). The typed text goes into the audit row's `reason` column. Offline replay is
  exempt from a newly-required remark (`replayExemptGates: REMARKS`). Super Admin record-data fields (closure
  reason, notes, message …) stay optional — every console edit already requires `_changeReason`.
  Plan + decision log: `tasks/REMARKS-MANDATORY-PLAN.md`.
- **Rejected → edit and resubmit in one step (2026-12-01):** a rejected filter's Resubmit carries the Edit Filter
  fields (one call, one signature, one transaction; `filterService.prepareUpdate`/`applyUpdateTx` shared with
  the normal edit); Replacement Schedule and PM resubmit carry date/tolerance(/qty). Every resubmit checks the
  configured UPLOAD role. **Department is mandatory** on user create/edit/My Profile and on a new-account admin
  request (`lib/department.ts`); LDAP just-in-time provisioning is exempt.
- Cycle `profile_id` is locked at start — reassigning a block's profile does NOT migrate in-progress cycles
- **Tablet Stage Approvals IS the web page (2026-10-01).** `/m` renders `StageApprovalsPage`
  (`routes/stage-approvals/index.tsx`); the separate tablet copy in `mobile-wrapper.tsx` was deleted
  after it drifted (no select-all / bulk approve). The wrapper keeps only the offline notice and passes
  `overlayBackRef` so Android back closes the page's dialog. Never grow a second copy — guarded by
  `routes/mobile/__tests__/stage-approvals-single-implementation.test.ts`.
- 🔴 **A filter rejected at Wash Out waits BEFORE Wash In (operator 2026-12-25, DECISIONS #111).** `stateAfterReject`
  (`stage-approvals/service.ts`) sets the stage Wash In was entered from, usually `null` = START with the cycle still
  running, so the next scan is Wash In. Never set `WASH_IN` there again: the next allowed scan was then Wash Out, and a
  rejected wash came back unwashed. Dry Out goes back to Dry In with the dryer cleared. A null stage with a running cycle
  is therefore normal: never read it as "no cycle", and never fall back from it to an older cached stage.
- **One replacement row without a file: `POST /api/replacement-schedules/entries` (2026-12-25, #111)** runs the upload's
  own `processRows`; a new row rule goes there, once.
- 🔴 **The device's "not connected" is a question, never the answer (2026-12-25, `lib/connectivity.ts`).** Capacitor's
  `connected` = Android confirmed INTERNET access, false on a plant LAN without internet while the server answers. A
  real loss (`connectionType: 'none'`) probes `/api/health` and only a failed probe shows offline; `connected: false` ON
  a network never does (the poll's two failures decide). Never call `notify(false)` straight from it.
- **A USB RFID reader hides Android's on-screen keyboard** (it counts as a keyboard); only the tablet's own setting shows
  both. `KeyboardPlugin.java` + `on-screen-keyboard-notice.tsx` (#111).
- 🔴 **`reauth.execute` does not re-throw.** A callback failure reaches ONLY `onError`; with no handler
  the server's refusal vanishes, and it returns before the callback runs when a password prompt is
  needed — so state cleared "after" it is cleared on failure too. That is how a refused cycle START on
  the tablet became a permanent "No active cleaning cycle" (2026-10-01: start-cycle 409 hidden, start
  payload cleared, every further Submit sent a bare `/advance`). In `mobile-operations.tsx` a
  single-filter start goes through `startWithPmGate` (missed-PM question, offline + online), a batch
  start through `retryBulkStartsForMissedPm`, and the start payload is cleared only on success.
  "No active cleaning cycle" in the field usually means an EARLIER start was refused — look for the
  409 just before it in `logs/app/http` (the line now names the refusal code). The same holds offline:
  `sync-engine.ts` marks a filter when a queued start is refused — including the START half of a compound
  `start-and-advance` op (`markStartRefused`) — and skips its later queued steps instead of sending them.
  A start parked behind a first-stage checklist asks the missed-PM question on checklist submit
  (`SubmitChecklistArgs.extraCycleFields`).
- 🔴 **A cycle may only ENTER Dry In with the dryer running (2026-10-06).** `advance` into
  `DRY_IN` needs `dryerAction: 'SET_DURATION'` unless `dryerStartedAt` is already set (guard #28,
  400 `DRYER_DURATION_REQUIRED`), and leaving `DRY_IN` with the dryer never started is refused with
  the same code — both on online writes, bulk-operate and offline replay. The executor offers
  `SET_DRYER_DURATION` IN PLACE (target = current stage) for a cycle sitting at Dry In without a
  dryer, so such a cycle recovers by scanning Dry In again. The live "DRY STORAGE" profile begins
  with Dry In, which is how a cycle entered the stage with no duration and completed with no dryer
  time. Every START payload for a Dry In first stage carries the queue-header duration
  (`dryerFieldsForStart` on both pages); a QUEUED `SET_DURATION` writes the dryer timing onto the
  cache row BEFORE the tape recompute (`rememberQueuedDryerStart`, `use-core.ts`) or the next
  offline Dry Out scan is refused as a wrong stage.
- 🔴 **Tablet access is decided AT LOGIN, before the session check (2026-10-13).** The tablet sends `client: 'tablet'`; `auth.service.login` refuses a role without tablet `login` with 403 `TABLET_ACCESS_DENIED` before it creates or ends any session. The rule lives once in `lib/tablet-access.ts`, which `/tablet-access/my-features` also uses. Never move that check back after sign-in: the tablet's SESSION_CONFLICT auto-retry is `force:true`, so a post-login check ended a refused role's WEB session (QA/Admin/Manager).
- **Field labels: `GET /api/config/field-ids/current`** (any signed-in user, `{fieldId, displayName}` only).
  Same pattern (2026-10-06): `GET /api/config/cleaning-profile-assignment/current` — the tablet's
  offline block→profile map; the CONFIG_READ list 403'd for every operator. **Every RFID scan path
  normalises through `apps/web/src/lib/rfid-scan.ts`** (upper-case + doubled/tripled EPC collapse).
  `useFieldLabels` and the tablet read this; the bare `/field-ids` list needs `CONFIG_READ` and 403'd for
  every operator on every page from 2026-05-26 until 2026-10-01.
- 🔴 **Security audit fixes (2026-12-10, DECISIONS #60 HIGH + #61 MEDIUM group 1). Never reopen these doors:**
  - **Failed logins:** counted by ONE atomic increment, and the lock is a conditional update
    (`incrementFailedLoginAttempts` / `lockAccountIfNotLocked`). Never read-modify-write the counter: parallel wrong
    passwords then count as one.
  - **Backups:** ~~`format=dump` is SUPER_ADMIN only~~ REVERSED 2026-12-14 (#72, operator): the approved OQ script TS-01
    12.1 offers the Admin DUMP, so every role with the download permission may take one (accepted risk: it holds the
    password hashes). Restoring a dump stays Super Admin only. Do not put the restriction back without the operator.
  - **Filters:** a FILTER is never edited through `PUT /api/assets/instances/:id` (409 `USE_FILTER_EDIT`). Its edits
    go through `PUT /api/hierarchy/filters/:id`, which applies the approved-record rule (#58).
  - **PM schedules:** `PUT /api/pm-schedules/:id` only adds visits and removes ones with no evidence. A stored visit
    must arrive unchanged (409 `PM_VISIT_CHANGE_NOT_ALLOWED`), and a carried visit's executions, deviation and cycle
    link move with it.
  - **Audit row LAST (DB-08):** `chain_position` comes from a sequence, so an audit row rolled back leaves a gap that
    verify-chain reports as a deleted row. In a transaction, every write that can still fail (delete, create, a
    `*Tx(tx)` helper, a lock / AHU check) comes BEFORE `auditLog(…, tx)` / `auditManualChange(…, tx)`. Editing an
    `audit_trail` row: `lockAuditChain(tx)`, the edit, then its record (F-24). Only the audit-row DELETES keep their
    record first (it must link to the row it deletes). Guard: `lib/__tests__/audit-row-last.test.ts` (syntax tree,
    exact allowlist).
  - **Audit Trail:** verify-chain reads 5,000 positions per query, never the whole trail (DB-07). A deletion record
    keeps the whole row (`deletedRowCopy`, DB-04; Super Admin may delete any row, operator decision).
    `exactTotal=true` is for Super Admin + `AUDIT_EXPORT` and keeps the statement limit (DB-05).
  - **Sign-in hook** decides on the MATCHED route (`routeOptions.url`) as well as the raw URL: `/%61pi/...` is
    `/api/...` (AZ-03).
  - **Outbound addresses** are judged by `net.BlockList` in `lib/ssrf.ts`, which also catches `::ffff:127.0.0.1`
    (INJ-05). A report copy checks its ticket before it reads the file (`withReportCopyUpload`, INJ-02).
  - **E-mail / SMS settings** routes are SUPER_ADMIN only, like their pages (FE-02).

## Phase Snapshots (history is in `CHANGELOG.md`)

### Phase 2 — Digital Filter Management
Cleaning profiles, filter operations (cycle start/advance/bypass/checklist), PM scheduling, equipment groups, checklist profiles, filter traceability.

### Phase 3 — RFID & Offline
RFID Scanner Android app (Reader_Usb.jar SDK), web RFID keyboard guard, offline IndexedDB queue + sync engine, cached identifier→filter map, "Data Synced" indicator, responsive collapsible sidebar.

### Phase 4 — Permissions, Themes, Reports
18 granular feature toggles introduced (Filters / Checklists / Cleaning Profiles / Equipment / PM) — total privileges grew to 91 over Phases 4 + 5 (later trimmed to 89 in MT removal 2026-04-30, then 90 after VERSION_HISTORY 2026-05-02); 10 color themes; configurable report header/footer/layout; dynamic bulk upload from template attributeSchema; reauth actions grew to 81 across 16 categories.

### Phase 6 — Subsystem Reduction (2026-05-17)
**Rule chain + alarm tear-out.** Deleted both subsystems wholesale: 5 Prisma models, 22 source files (`apps/api/src/modules/rule-chain/`), 12 web files (`apps/web/src/routes/{rule-chains,alarms}/`, `config/alarm-columns.tsx`), 7 perms / 7 privileges / 5 reauth actions / 2 sidebar items, 6 role permission arrays + 11 alarm field-IDs + 5 `rule_engine.*` configs + 7 help articles from seed, and stale runtime rows from `roles` / `role_configs` / `system_config`. Telemetry ingest pipeline lost Stages 7 + 8 (rule-chain execution + alarm dispatch); the cleaning-cycle pipeline is unrelated and survives. **Retained**: `audit-actions.ts` + `audit-templates.ts` entries for both subsystems (21 CFR §11 inspector contracts — no longer emitted, still rendered for historic rows). Hash chain unaffected; only 4 historic `audit_trail` JSON-detail UUIDs become orphans (accepted per user "hard delete" decision). Plan + execution: `tasks/REMOVE-RULECHAIN-ALARM-PLAN.md`. Pre-removal git tag: `pre-rulechain-alarm-drop`.

### Phase 7 — Data-Ingestion + TimescaleDB Removal (2026-06-11..2026-06-17)
**Complete tear-out of the dormant ingestion layer.** Pre-removal verification confirmed 5 of 6 hypertables were always empty and only 234 debug-trace rows in `ts_pipeline_traces` — the whole subsystem was carrying weight without serving traffic. Removed in 10 phases:
- **Phase 1** — 2 frontend route files (`config/uns.tsx`, `config/retention.tsx`) + their config cards + Route entries
- **Phase 2** — 55 backend files: `modules/{data-ingestion,uns,connectivity,queries}/`, `transport/`, `workers/ingestion.worker.ts`, `workers/maintenance-retention.ts`
- **Phase 3** — Wire-up cleanup: deleted `lib/operation-tracer.ts` + `workers/maintenance.worker.ts` + 6 other touchpoints (app.ts hooks, instance.service auto-provision block, deployment-check TSDB/MQTT checks, audit.ts dynamic import)
- **Phase 4** — Dropped 6 Prisma models (`DeviceCredential`, `UnsMapping`, `ConnectivityStatus`, `DataStream`, `DeadLetterQueue`, `IngestionSystemConfig`) — 33 rows of dead `ingestion_system_config` data dropped via `prisma db push --accept-data-loss`
- **Phase 5** — `DROP DATABASE digilog_tsdb` — all 6 hypertables gone
- **Phase 6** — Deleted `packages/db/` workspace; uninstalled `@digilog/db`, `mqtt`, `aedes`, `@types/pg` from `apps/api/package.json`; migrated `/api/health` to local `lib/prisma.js`; stubbed `dashboards/routes.ts` timeseries_chart widget + `reports/data-sources/telemetry-source.ts`; `npm install` removed **47 transitive packages**
- **Phase 7** — Cleaned `apps/api/.env` (TSDB_*, MQTT_*, EMQX_*, UNS_ROOT_PREFIX gone); deleted dead `lib/uns-path.ts`; uninstalled Mosquitto Windows service
- **Phase 8** — Fixed `e2e/test-helper.ts` (was importing 2 deleted route modules → broken until fixed); fixed `instance.service.test.ts` Prisma-client mock; deleted 2 orphan test files (`workers/__tests__/ingestion.worker.test.ts`, `e2e/connectivity.test.ts`)
- **Phase 9** — Deleted 2 dead config defs (`uns.def.ts`, `retention.def.ts`); removed 2 perms / 2 privileges / 6 reauth actions / 2 reauth categories from `packages/shared`; stripped DB rows in `roles.permissions` (1 row updated) + `system_config['action-reauth']` (5 stale keys removed)
- **Phase 10** — Doc sync (this update)

**Section 14 (Debug Traces repurpose)** — landed 2026-06-12 as commit `8619d24`: `/api/debug/traces` repointed onto `audit_trail` so the existing Debug Traces UI keeps working (each audited action → single-stage SUCCESS PipelineTrace). 9.8k records render. Limits: only successes (no error codes / durations).

**What survived**: cleaning-cycle pipeline, PM workflows, audit trail (hash chain unaffected), reports, dashboards (timeseries_chart returns `[]` cleanly), offline sync, RFID, all 35 active modules. Reports module's `{{ts.<slot>.<key>}}` template tags return `{value: null, error: "Telemetry data source has been removed."}` instead of crashing.

**Retained per 21 CFR §11**: `audit-actions.ts` registry entries for `UNS_*`, `RETENTION_*`, `DEVICE_CREDENTIAL_REGENERATED` — historic audit rows still render correctly in inspector UI even though new code never emits these.

Pre-removal git tag: `pre-ingestion-removal` (commit `ed88400`). Phases 1-6 landed as commit `a95f6eb` on `RFID` (82 files, -16736 LoC). Runbook: `~/Downloads/DigiLog-Data-Ingestion-Removal-Plan.docx`.

### Phase 5 — Reports, Offline Hardening, RFID SDK, Filter Data Console (Apr 15–29, 2026)
Reports module A–F complete (visual template designer + puppeteer-core/Edge / @napi-rs/canvas / Handlebars PDF engine + digital signatures — Phase 3 of windows-friendly-rewrite swapped from `puppeteer` + `chartjs-node-canvas` to eliminate the bundled Chromium download and the node-gyp/MSVC dependency), offline overhaul (TTL cache, idempotency keys, tombstones, LRU, JWT refresh, server-side `stageLookup`, Capacitor Network plugin + SW hook), RFID SDK plugin in DigiLog APK (`Reader_Usb.jar` via `RfidPlugin.java`), Filter Data Management console mirroring 10 user-facing pages, DRY_IN two-step flow with persisted countdown panel, dynamic backup/restore covering all 64 tables, bloat audit 12/14 resolved, EC2/PM2 production assets removed (local-Windows-only), decision-tape proposal for future client/server pipeline drift elimination. Full architectural detail in `PHASE_5_RECENT_WORK.md`.

**Phase 5 verification harness** (Apr 29–30, 2026) — closed the verification gap left by Phases 1–4:
- **5.1** — `tests/integration/windows-server-stack.test.ts` originally exercised aedes MQTT broker + 100 telemetry publishes → `ts_telemetry` → graphile-worker → puppeteer-core PDF render. **2026-07-15 (M39-batch audit, finding M05): the dead halves were REMOVED, not just noted stale.** The top-level `aedes`/`mqtt` imports failed module resolution — which `describe.skipIf` cannot prevent — so **every root-level `npx vitest run` died at collection**, gate or no gate. Dropped: the MQTT→`ts_telemetry` test (aedes/mqtt uninstalled; `transport/`, `workers/ingestion.worker.ts`, `packages/db/` deleted; `digilog_tsdb` dropped; the `Organization`/`UnsMapping`/`ConnectivityStatus`/`DeviceCredential` models its fixture needed are all gone). The PDF-render test was already removed 2026-07-04 with the reports generate/sign tear-out — so the pre-2026-07-15 claim here that "PDF assertions still valid" was itself stale. **KEPT**: the API-boot/`/api/health` check. (The graphile-worker `addJob` → dispatch check was removed 2026-08-26 with the queue package — it exercised a subsystem nothing started.) The file + its `vitest.workspace.ts` entry survive; ungated it now registers 2 skipped tests and exits 0.
- **5.2** — `scripts/verify-windows-deployment.ps1`: operator-facing smoke check (health endpoint, graphile-worker schema via psql, real PDF render via login → reports/generate). **Mosquitto :1883 check stale post-Phase-7** (service uninstalled); the `graphile_worker` schema check was removed 2026-08-26 with the queue package, leaving a single `/api/health` check. PS 5.1 + 7+ compatible.

## Key API Endpoints (filter operations)
```
POST /api/filters/:id/start-cycle       — Start cleaning cycle
POST /api/filters/:id/advance           — Advance to next stage
POST /api/filters/:id/submit-checklist  — Submit checklist answers
POST /api/filters/:id/bypass            — Bypass stage (deviation)
POST /api/filters/:id/terminate         — Terminate cycle (with reason)
POST /api/filters/bulk-operate          — Batch advance / start-and-advance / submit-checklist in ONE request (partial success; per-item tx + audit; reauth once). Tablet 50–100 tag submit.
GET  /api/filters/:id/current-state     — Filter state + next actions (full server snapshot)
GET  /api/filters/cycles                — List cleaning cycles (mounted by filter-operations/events-routes.ts under the /api/filters prefix)
GET  /api/filters/events                — List filter events
GET  /api/filter-cleaning-profiles                       — List cleaning profiles (latest version per lineage)
GET  /api/filter-cleaning-profiles/:id/versions          — Phase A.2: list lineage version history
GET  /api/filter-cleaning-profiles/:id/versions/:n       — Phase A.2: frozen snapshot at version n
GET  /api/filter-profiles/:id/versions                   — Phase A.3: list archived FilterProfile versions
GET  /api/filter-profiles/:id/versions/:n                — Phase A.3: frozen FilterProfile snapshot at version n
GET  /api/equipment-groups/:id/versions                  — Phase A.4: list archived EquipmentGroup versions (group + 3 instruments composite)
GET  /api/equipment-groups/:id/versions/:n               — Phase A.4: frozen EquipmentGroup composite snapshot at version n
GET  /api/checklist-profiles?expand=questions — Used for offline cache
GET  /api/config/report-settings/current — Report layout config
GET  /api/config/password-policy/current — Password policy (public endpoint)
```

## Pipeline Flow
- CHECKLIST nodes between STAGE nodes trigger automatic question dialogs
- Server-side enforcement: `advance()` blocks if pending checklist not completed
- 🔴 **Every pipeline shape completes (2026-10-22, operator: "any stage anywhere and checklist also").**
  The cycle completes at the call that FINISHES the last stage's work — the same rules for an advance
  and a bypass (`cycle-write/stage-entry.ts` `decideStageEntry`; one write set, `complete-cycle.ts`):
  - last stage, nothing enabled after it → on the entry (advance or bypass);
  - last stage with an enabled checklist after it → on that checklist, carried on the entry (A-01 below);
  - last **Dry In** → on its readings (`SUBMIT_READINGS`), never at dryer start (shared
    `callCompletesStageWork`); the checklist after it rides on the readings call. Online a checklist
    sent on its own before the readings is refused (400 `DRYER_READINGS_REQUIRED`); on offline replay
    (a tablet built before 2026-10-22 asks it as the dryer starts) it is recorded without completing,
    `replayExemptGates: CHECKLIST_BEFORE_READINGS`, and the readings then complete the cycle;
  - last **QA-gated** stage (interlock on, online) → the entry raises PENDING and the **approval**
    completes the cycle, as the approver, under the approval's signature (`stage-approvals` `approve()`;
    its AHU gate uses the operator's set choice frozen on the approval, `completionFilterSet`). With a
    checklist after it, the checklist answered after approval completes it. A composed entry (carrying
    answers) still answers 422 `INTERLOCK_TERMINAL_STAGE`; offline replay is never gated (completes,
    recorded `INTERLOCK_TERMINAL`).
  - Checklists between START and the first stage are asked after start-cycle (`afterStage: null`) and
    gate the first entry (`CHECKLIST_PENDING`; an older tablet's offline queue is applied, recorded
    `START_CHECKLIST`). An in-place dryer step is not an entry into Dry In (shared `isEntryIntoStage`),
    so it never voids an answered checklist; "answered" is ONE rule, `checklistAnsweredInCurrentEntry`,
    for the gate, the tape and current-state.
  - Regression guard: `apps/api/src/modules/filter-operations/__tests__/pipeline-shape-matrix.e2e.test.ts`
    drives every shape × interlock × equipment group, plus bypass and offline-replay variants, through
    the real routes. Add the shape there before changing any of these rules.
- Stage chain may include multiple consecutive CHECKLIST nodes — server uses `stageLookup` to resolve
- 🔴 **Final stage + checklist = ONE call (2026-10-21, A-01).** A bare `/advance` — or `/bypass`, since
  2026-10-22 — into the last stage whose enabled checklist follows it is refused online (409
  `CHECKLIST_REQUIRED`); the server contract is `/advance-with-checklist`, or `/bypass` with `answers`.
  Exceptions: a QA-interlock final stage (enter → PENDING approval → checklist after approval), the entry
  into a final Dry In (the checklist rides on `SUBMIT_READINGS` through `/advance-with-checklist`), and
  offline replay (applied, recorded `replayExemptGates: TERMINAL_CHECKLIST`). ⚠ As of 2026-10-22 the
  SERVER implements the Dry In / START-checklist / bypass parts; the web + tablet half (readings carrying
  the checklist at a final Dry In, asking the START checklist, readings with no Dry In instrument) is
  scheduled, not shipped. No web or tablet page issues `/bypass` at all today (API only).
- 🔴 **A DISABLED checklist is skipped wherever it sits (2026-10-12)** — mid-pipeline and before END
  alike, read live (not pinned at cycle start). One rule: `enabledChecklistNodes()` (shared
  `transitions.ts`) over `LocalContext.disabledChecklistProfileIds`, filled by
  `loadDisabledChecklistProfileIds` and shipped to the tablet in the current-state response. The
  advance names each skip in `attributes.skippedChecklists`. Disabling a checklist a non-archived
  cleaning profile uses is refused (409 `CHECKLIST_IN_USE`), and a profile cannot be saved/activated
  pointing at a disabled one (400 `CHECKLIST_DISABLED`). Never re-add a checklist gate that ignores
  the disabled list — that is how mid-pipeline and end-of-pipeline behaved differently.
## Filter Data Management - audit-trail retrofit (2026-08-27)

Config -> Filter Data Management is no longer a silent-edit console. Every
create / edit / delete across all 9 tabs writes an audit row.

- **Mandatory reason.** Body key is **`_changeReason`** (min 5 chars), NOT
  `reason` - `reason` is a real column on `BlockChangeRequest` and a shared key
  would overwrite the record's own field. Enforced twice: JSON-schema `required`
  plus a runtime `readChangeReason()` (so routes whose schema predates the
  retrofit still refuse).
- **3 generic actions, not one per table**: `MANUAL_RECORD_CREATED` /
  `_UPDATED` / `_DELETED`. The `{recordType}` placeholder resolves from
  `targetType` (`audit-helpers.ts`), so one template still renders
  "Cleaning Cycle record manually edited by ...". `+ AUDIT_RECORD_UPDATED`
  (audit actions 91 -> 95, reauth 93 -> 94 via `UPDATE_AUDIT_RECORD`).
  **2026-09-03: audit actions 95 -> 97** — `REAUTH_SUCCESS` / `REAUTH_FAILED`.
  **2026-09-24: audit actions 97 -> 98** — `PASSWORD_RESET_REQUESTED` (forgot-password had no row).
  **2026-10-22: audit actions 98 -> 99** — `NOTIFICATION_TEST_SENT` (SEC-03: every `/email/test`
  and `/sms/test` writes who / channel / recipient / outcome, never the error text or a config value;
  the manual `POST /api/notification-settings/send` was removed the same day).
  A re-authentication is the §11 electronic signature and used to write NO audit
  row at all; see the CHANGELOG entry of that date.
  **No new permission constants** - the whole console is
  `requireRole('SUPER_ADMIN')`.
- **Deletes audit BEFORE the row dies**, in the same transaction: `beforeValue`
  needs the record while it exists, and a rolled-back delete must not leave an
  audit row claiming it happened. Cascading deletes (cleaning cycle -> its
  filter events + `FilterDetails` pointers; unretire -> the replacement filter)
  record the blast radius in `afterValue._sideEffects`. **Since 2026-12-12 (DB-12,
  DECISIONS #65) a delete whose cascade would destroy history is REFUSED (409
  `HAS_HISTORY`)**: a cycle with any step, an Unretire whose replacement filter was
  tagged, cleaned or appears in records, a PM visit with an execution or a linked
  record. What is left to cascade is live state only.
- **`auditLog()` accepts an optional `timestamp`** for back-dated manual
  records. Chain-safe: the same value feeds the row AND the checksum, and the
  chain is ordered by `chain_position`, not time.

**Records that ARE audit rows.** A *replacement* record is an `audit_trail` row
(`FILTER_REPLACED`); `getReplacements()` reads straight from it. A *retirement*
record is the filter's own `AssetInstance` (status `Retired`) joined to its
`FILTER_RETIRED` audit row for remarks/performer/date.

- **Editing or deleting a replacement breaks the hash chain** from that row
  onward. **Since 2026-12-16 (WAPT-10, DECISIONS #87) not for the Super Admin:**
  the row verifies against its `AUDIT_RECORD_UPDATED` / deletion record and the
  edit answers `chainBroken: false`; see the WAPT-10 rule above. Before that: `audit_trail` has only a no-DELETE trigger, never a no-UPDATE one, so
  the pre-existing `PUT /filter-data/replacements/:id` had been doing this
  **silently since it was written**. It now writes an `AUDIT_RECORD_UPDATED`
  meta-row first and returned `chainBroken: true`. Checksums are deliberately NOT
  recomputed - repairing one row means recomputing every downstream row, which
  is the exact rewrite the chain exists to prevent.
- **Creating** a replacement/retirement record ADDS to the chain (written
  through `auditLog()`, correctly linked) - only edit/delete break it (a Super
  Admin's no longer does, WAPT-10).
- Retirement DELETE removes the `AssetInstance` and **refuses with 409
  `HAS_HISTORY`** when the filter still has cleaning cycles, filter events,
  identifiers or children, naming each. No cascade: one click must not erase
  cleaning history. The `FILTER_RETIRED` audit row always survives.
- Retirement CREATE retires an EXISTING live filter (mirrors
  `filter-operations.service.ts` `retire()` exactly - cycle termination,
  `_preRetireParentId` stash, relationship teardown - so Restore can undo it).
  It does not invent a filter.
- The **Audit Trail tab** now offers Edit / Redact / Delete. Edit is
  `PUT /api/audit/:id` (SUPER_ADMIN + `UPDATE_AUDIT_RECORD` reauth + reason);
  delete and redact reuse the 2026-07-01 `/api/audit/:id` endpoints. `checksum`,
  `previousChecksum`, `chainPosition` and `checksumVersion` are NOT editable -
  editable, they would let an operator forge a link and hide the break. Rows
  whose action is `AUDIT_RECORD_UPDATED` / `_DELETED` refuse editing (409
  `META_AUDIT_IMMUTABLE`): the record of a previous audit change must not itself
  be rewritable. Redact stays the recommended path - it preserves the chain.

**Visibility: these audit rows are SUPER_ADMIN-only** (`lib/audit-visibility.ts`,
one definition shared by `/api/audit` list + detail and by
`/api/debug/traces`; its raw-SQL twin `auditVisibilitySql` by the RFID Track Record
since 2026-12-19, WAPT-37, DECISIONS #97: a new raw-SQL reader of `audit_trail` that
another role can open must use it). The Retirement List feed applies the actor rule to a filter's newest
`FILTER_RETIRED` row (#98): another role gets the filter with `retirementRecordHidden: true` and no record fields,
because the Lifecycle Report needs the filter and its cycles; the web reads it through `isHiddenRetirement`.
A Super Admin's `CYCLE_TERMINATED` step names no one for other roles (#99, `filter-operations/hidden-terminator.ts`:
performer id / names / IP null in `/cycles`, `/cycles/:id`, `/events`; `terminatedByHidden` stops the web's
retire / replace fallback); its reason stays. A new read that sends a step's performer must apply it.
Two rules, both applied to non-SUPER_ADMIN readers:
1. **Actor** (pre-existing) - no rows authored by a SUPER_ADMIN.
2. **Action** (2026-08-27) - no `MANUAL_RECORD_*` / `AUDIT_RECORD_*` rows,
   whoever wrote them.

Rule 2 exists because rule 1 alone is incidental - it protects these rows only
while a SUPER_ADMIN is the one performing them. `FILTER_RETIRED` /
`FILTER_REPLACED` are deliberately NOT restricted: they drive the Retirement and
Replacement lists operators are meant to read. The `MANUAL_RECORD_CREATED`
marker written beside a manual entry carries the "a human keyed this in" fact,
and that marker IS restricted. **Visibility, not existence** - the rows are
always written, hash-chained and backed up.

🔴 **`/api/debug/traces` had NO row scoping at all** until this change, and
`toTrace()` returns the whole row (before/after, reason, actor, role, IP). Only
SUPER_ADMIN holds `READ_DEBUG_TRACE` today, but it is grantable - the leak was
one role-config toggle away. Verified: with the permission granted to ADMIN, the
endpoint returned 10413 of 18307 rows and zero restricted actions.

**The page itself is SUPER_ADMIN-only too.** All its endpoints are
`requireRole('SUPER_ADMIN')`, so 2026-08-27 also removed the three places that
implied otherwise: `EXPLICIT_GRANT_KEYS` (now empty), the `/config/filter-data-management`
route (was gated on `CONFIG_READ`/`CONFIG_UPDATE`, now `RequireRole roles={[]}`
= SUPER_ADMIN only), and its row in the Configuration Access grant matrix
(`EXTRA_MODULES`, now empty). No role had been granted it, so nothing was taken
away - the affordance had never worked.

**Offline-replay grants are no longer audited (2026-08-27, operator decision).**
`POST /api/auth/offline-grant` used to write a `GRANT_OFFLINE_REPLAY` row per
issuance. Every tablet offline window mints a grant, so it became the
highest-volume action in the trail (1,585 rows across all 8 roles) and buried
what an inspector actually reads. **What that costs:** the row was the only
record of WHO could replay offline work, from which session and IP. The grant
itself is unchanged - still password-gated (hard-coded, not configurable) and
still bound to user + session; only the record is gone. The 1,585 historic rows
are untouched, still render, and are SUPER_ADMIN-only. `GRANT_OFFLINE_REPLAY`
stays in `AUDIT_TEMPLATE_DEFAULTS` per the never-delete policy (it was never in
`AUDIT_ACTIONS` - the endpoint emitted the string directly).

**Scope of the retrofit:** audit coverage + the missing CRUD. It does NOT change
what each handler writes downstream - e.g. editing a cycle's `status` still does
not reconcile `FilterDetails.currentLifecycleState`.

Plan + decision log: [`tasks/FILTER-DATA-MGMT-AUDIT-RETROFIT.md`](tasks/FILTER-DATA-MGMT-AUDIT-RETROFIT.md).

## Date ranges + list filters (2026-08-27)

**`apps/web/src/components/ui/date-range-filter.tsx` is the one From/To control.**
11 ranges across 10 files were hand-rolled and none clamped To >= From; the API
accepts an inverted range and returns empty, so it read as "no records".

- `max` on From / `min` on To greys out invalid days in the picker; a JS re-check
  on every change is the actual guard (a browser still lets you TYPE an
  out-of-range value).
- **The component NEVER calls the sibling's `onChange`** — invalid edits are
  rejected, not auto-corrected. Call sites do more than set state (`setPage(1)`,
  `setSelected(new Set())`), so firing both callbacks would run one site's reset
  and not the other's, and change two SWR keys in one tick.
- Comparison is `>` / `<`, never `>=`: same-day ranges are legitimate.
- The Audit Trail filter keeps its own markup and imports `checkRangeEdge`, so
  the rule lives in one place. Rule locked by
  `components/ui/__tests__/date-range-filter.test.ts`.
- The tablet task range carries `disabled={!online}` — forward it.

**Filter Data Management tabs paginate for real.** Every tab was pinned to
`?page=1&limit=50` (50 of 18,329 audit rows) and the header record count was
hard-wired to a `genericTabs` array that has been empty for months, so 7 of 9
tabs displayed `0 records`. Each tab now pages and offers its page's filters.
Filtering is **server-side wherever the endpoint supports it** — filtering a
server-paginated list in the browser filters only the rows that came back. The
four `/api/super-admin/data/*` lists gained `from`/`to` + a status/type param
(`listWhere` / `listQuery` in `super-admin/routes.ts`); retirements, replacements
and admin-requests return whole arrays and are paged client-side. A bare `to`
date covers the **whole day**, on both sides. When adding a tab filter, check the
endpoint really supports the param — a dropdown that silently does nothing is
worse than no dropdown.

**Backend guard:** `lib/date-range-guard.ts` is a global Fastify `preHandler`
registered in `app.ts` BEFORE the route plugins (a hook only covers routes
registered after it). It 400s `INVALID_DATE_RANGE` on any inverted range in
`from`/`to`, `startDate`/`endDate` or `dateFrom`/`dateTo`. It ignores values that
don't parse as dates — it matches on parameter NAME, so it must never become a
new way for a non-date `from`/`to` to break.

🔴 **A bare `yyyy-mm-dd` is the server's LOCAL day at BOTH ends (2026-10-23).**
ONE pair in `lib/date-range-guard.ts`: `parseRangeStart` (local 00:00:00.000) and
`parseRangeEnd` (local 23:59:59.999), plus `rangeStartOrThrow`/`rangeEndOrThrow`
(400 `INVALID_DATE`) for query sites. Every site that reads a range uses them —
the guard, audit list, debug traces, notifications, notification logs, QNN,
RFID Track Record, stage approvals, PM due tasks and `listWhere` (super-admin);
the four `/api/filters` lists accept only `date-time` instants (below). Never
`new Date(start)` on a bare query bound: a bare date is UTC midnight, 05:30 in
India, and night-shift records of the first day dropped out of lists, reports
and exports; west of UTC the guard also passed a range inverted by one day. A
**`@db.Date` column** (PM `plannedDate`) also needs `toDateColumnDay` on both
ends: Prisma compares a DATE column with the UTC date of the value, so the local
midnight the console sends (31 Jan 18:30 UTC in India for "1 Feb") listed 31
Jan. The console's `asInstant`/`inDateRange` apply the same rule in the
browser's zone; change one side and change the other. Tests that need a zone
use `src/lib/__tests__/pin-time-zone.ts` (`delete process.env.TZ` does not reset
Node's zone); `vitest.setup.ts` fails any file that leaves the zone changed.
Note `/api/filters/{cycles,events}` require `format: date-time`, so a bare
`yyyy-mm-dd` is rejected by schema validation before the guard ever runs — the
console widens bare dates to instants for that reason.

## PM schedules: many irregular visits per AHU (2026-08-27)

A year is uploaded in ONE file. The same AHU appears in it many times with
**irregular** gaps — some near a month, some longer, some shorter. Dates are
supplied explicitly; nothing is generated. (This is NOT the 2026-08-26
`frequency_days` feature, which generated dates from a fixed 30-day multiple and
was reverted the next day.)

**The rule — two visits must never be satisfiable by one cleaning.** Windows are
symmetric (`plannedDate ± toleranceDays`), so for consecutive visits sorted by
date it is a violation when **`next.windowStart <= prev.windowEnd`**.

Deliberately stricter than "next date after previous date + tolerance": the next
visit's BACKWARD tolerance reaches into the past, so dates that look far apart
still overlap. 10 Mar ±15 and 5 Apr ±20 are 26 days apart and overlap 16–25 Mar.
The live data had three such pairs on AHU-0A at gaps of 31–32 days — the DATES
looked fine, the TOLERANCES overlapped. A gap-only check passes all three.

- Rule lives once, pure, in `pm-schedules/pm-separation.ts`; `pm-separation-guard.ts`
  is the thin DB layer that throws **409 `PM_VISIT_OVERLAP`**.
- **Six write paths in the PM module, all guarded** (grep `assertSeparation` /
  `assertSetSeparation` / `assertBatchSeparation`, 2026-10-22) — create and replace
  (`pm-schedule-crud.ts`), re-submit a rejected entry, edit an approved entry, the
  reviewer's Modify (`pm-approval.ts`), and **add a visit** (`pm-visits.ts`,
  `POST /visits`, 2026-10-22). The upload checks its whole file against the
  existing visits itself (`checkSeparation`), and the Super Admin console's entry
  create/edit (`super-admin/routes.ts`) call `assertSeparation` too.
  Edit-approved needs the check **twice**: `editApprovedEntry` only STAGES
  `pendingPlannedDate`, and it goes live later at QA approval, by which time
  another entry may have moved. Validating only at request time lets two
  individually-fine approvals combine into an overlap.
- **New Schedule ADDS one visit (D-OPS-10, operator decision 2026-10-22).**
  `POST /api/pm-schedules/visits` puts ONE visit on the AHU's ACTIVE schedule for
  the year (creating the schedule when there is none) and never changes an
  existing visit: a date already scheduled is 409 `PM_VISIT_EXISTS`, an overlap
  409 `PM_VISIT_OVERLAP`. The dialog used to "overwrite" `entries[0]`, i.e.
  whichever visit came first. To move a visit use the row's Edit (approved) or
  Resubmit (rejected).
- **Every door that creates visits applies the same rules** — the upload,
  `POST /visits` and `POST /`: the configured upload role (`assertPmRole`, step 1
  of the SoD chain), ONE approval rule (`pm-submission.ts`
  `submissionApprovalFields`: workflow ON → `PENDING_REVIEW` with the submitter,
  for everyone; OFF → SUPER_ADMIN `APPROVED`, others `PENDING`), a new schedule
  takes the NEXT version (`pm-schedule-version.ts`; an AHU-year can hold only
  ARCHIVED versions, and v1 collided with `@@unique([entityId, year, version])`),
  and year/month are read in UTC (dates are stored at UTC midnight; the upload
  used the server zone). Until 2026-10-22 `POST /` wrote the column default
  (`PENDING`, no submitter), so with the workflow ON its entries skipped Review.
- **The upload APPENDS; it never replaces (2026-08-27).** It used to hard-delete
  every entry for the (AHU, year) and recreate them, with two guards refusing the
  wipe when it would destroy execution evidence or APPROVED entries. Those guards
  made a whole-year re-upload impossible in practice — **13 of 15 live AHUs held
  an approved entry** and were refused outright, and the suggested remedy (edit
  each month by hand) does not scale to a year of visits per AHU. Nothing is
  deleted now, so the guards went with the wipe.
  - An uploaded date that already exists is the SAME visit: **skipped and left
    unchanged**, so re-uploading a corrected file is idempotent rather than
    failing on every unchanged row.
  - Separation is checked against **existing entries as well as new ones** — the
    operator cannot see the current schedule from inside their spreadsheet.
  - Removing a visit is a deliberate per-entry act, never a side effect of
    uploading a file. That preserves a past APPROVED visit that WAS performed
    (evidence it was scheduled), a past APPROVED visit that was NOT performed
    (an obligation the missed-PM gate still tracks), and any QA approval given.
  - Rows are validated per AHU **before any write**, and **every** rejected row
    is reported, not only the offending one, or the operator reads "1 skipped"
    while three rows went nowhere.
- **`@@unique([scheduleId, plannedDate])`** replaced `[scheduleId, month]`
  (migration `20260827120000_pm_entries_unique_by_date`; drift guard PASS). The
  old key capped an AHU at 12 visits a year and made the importer silently
  collapse same-month rows ("last wins") — real schedule rows discarded with no
  error. `month` survives as a **display label only**.
  Note Prisma may materialise `@@unique` as a CONSTRAINT or a bare unique INDEX:
  the migration drops both spellings, because dropping only the constraint left
  the index still enforcing one-per-month (observed on digilog_db).
- Pre-existing overlaps are **grandfathered and flagged**, not blocked
  (`pm-schedules/detail.tsx` amber badge) — blocking would take a live AHU out
  of service mid-year.

**Known gap:** a late-December visit with a large tolerance has a window running
into January, but the next year is a separate `PmSchedule` row, so that pair is
not compared. Only bites large tolerances near year end (live data has 21 Dec
±25). Decide with the operator before closing it.

Plan + decision log: [`tasks/PM-IRREGULAR-SCHEDULE-PLAN.md`](tasks/PM-IRREGULAR-SCHEDULE-PLAN.md).

🔴 **A PM window is whole LOCAL calendar days (2026-10-24).** `windowStart` / `windowEnd`
are DATE columns, i.e. UTC midnight in JS = 05:30 in India. Never compare `now` (or a
cleaning's timestamp) with them raw: use `pmWindowBounds` / `pmWindowPhase`
(`pm-shared.ts`; opens at local midnight of the first day, closes at local midnight after
the last) and, in a Prisma query on the DATE columns, `toDateColumnDay(now)`. The browser
copy is `apps/web/src/lib/pm-window.ts`; change one, change the other. The raw comparison
made the last day Overdue from 05:30 and opened every deviation a day late.

🔴 **A PM visit has ONE status rule and ONE month rule (2026-12-27, OQ TS-08 6.4 / TS-05 6.2).** Status: `pmVisitStatus`
(`pm-shared.ts`), read by My Tasks and, as `visitStatus` through `pmVisitStatuses`, by the PM Schedule page and the Super
Admin's PM Entries; the web chip is `pmVisitChip` (`lib/pm-window.ts`). Never decide it from `PmExecution`: nothing ever
completes one, so a finished visit read Overdue. Month: `pmVisitMonth(plannedDate)`; the stored `month` is only a copy,
written with every planned date.

🔴 **A visit's deviation follows its date (operator decisions 2026-10-24: "Close as Rescheduled",
then "Update the same deviation").** One deviation per visit (UNIQUE `pm_schedule_entry_id`), kept
in step by `syncDeviationWithVisit` (`pm-deviations.ts`): new window not closed → an open deviation
closes `closureKind: RESCHEDULED` ("Moved from … to … by …"; a closed-rescheduled one gets its note
moved to the latest date); new window closed → the deviation takes the new date, window and overdue
count, and one closed as RESCHEDULED REOPENS (overdue roles notified). Each change writes
`DEVIATION_UPDATED` (before/after) — the earlier dates live in the audit trail, not on the row. A
deviation closed because the PM was done (or written off) is never reopened. Called after an approved
date change, a Super Admin's edit, the console entry edit, and in both halves of the sweep.
Guard: `e2e/pm-deviation-rescheduled.test.ts`.

🔴 **Replacement schedule: ONE credit rule (2026-10-24).** Which filters a schedule row has replaced
comes only from `creditedFiltersByEntry` (`replacement-schedule/service.ts`): each execution's new
filter, followed through later replacements (`FILTER_REPLACED` audit rows, old → new) to the filter in
place today. The tablet `/tasks`, the cleaning block (`/blocked-filters`, start-cycle), the execute
check, `/due` and the web list all read it. Never count "newFilterId is still active" again: a second
replacement of the same slot (another micron row of the AHU, or the Filters page) erased the first row's
credit, blocked the AHU from cleaning and sent operators to swap filters fitted minutes earlier. Guard:
`workflow-tasks.coverage.test.ts` "rows on one AHU".

🔴 **Replacement rows and PM visits: Qty follows the AHU (operator rule 2026-10-26).** A replacement row
covers its MICRON's approved filters in the AHU (dimensions are information only; was every filter of the
AHU, 2026-06-15); a PM visit covers the AHU's counted filters. ONE membership rule for both
(`assets/filter-slots.ts`): a filter's place joins the AHU when it is created / moved in / restored (the
AHU → filter CONTAINS row) or approved, the latest (an approved filter edited and approved again keeps its first time
in service, `in_service_since`, 2026-12-07); a filter made by a replacement inherits the old one's join
time (FILTER_REPLACED links). `settleMembers`: members = places that joined before the window CLOSED and
before the entry was COMPLETE (the earliest moment every member joined by then was done). So: added → +1 on
future / pending / in-window entries; retired or deleted → −1 (overdue too); replaced → no change; overdue →
takes no new filter and never blocks it; completed → frozen. Computed live, no migration: the uploaded `qty`
column stays the approved record and the API serves `currentQty` (replacement: `evaluateEntries` — list,
tablet `toReplaceFilterIds`, `/due`, cleaning block, execute, export; PM: `settlePmVisits` — My Tasks, the
missed-PM gate + tablet cache, the sweep's open AND close). A visit with no filters of its own is never done
(overdue 0/0; closes only by write-off). Never count "every active filter of the AHU today" again. Guards:
`workflow-tasks.coverage.test.ts` "Qty follows the AHU", `e2e/pm-visit-follows-ahu.test.ts`,
`assets/__tests__/filter-slots.test.ts`.

## Missed-PM gate: "previous scheduled task is pending" (2026-08-27)

Starting a **PM-reason** cleaning on an AHU that still owes an earlier PM is
refused with **409 `PM_PREVIOUS_TASK_PENDING`**, whose `details.pendingPmTasks`
carries the outstanding visits so the client renders the dialog with no second
round trip. The operator gives a reason **per visit**; the same call is retried
with `pmSkips: [{ entryId, reason }]`.

**Why the gate has to exist:** PM tasks stack, and `pm-due-tasks.ts` gives an
overdue entry NO upper bound on credit (`windowClosed || completedAt <=
windowEnd`). Without the gate, the April cleaning silently marks March done too
— a PM recorded as performed on a day nobody performed it.

- **A written-off visit is NOT a completed visit.** `skippedAt` is a separate
  terminal state; no `PmExecution` is written; My Tasks shows amber
  **"Not Performed"** with the reason, never a green Completed, and the
  Completed stat tile excludes it. Recording it as done would be a false record.
- **`skippedAt` OUTRANKS the cleaned computation** in `pm-due-tasks.ts` —
  otherwise the very cleaning that prompted the write-off would satisfy the
  no-upper-bound credit rule and flip the task from "not performed" to
  "completed".
- The write-off runs **inside the cleaning's transaction**: a reason recorded
  against a cycle that never started is a phantom justification.
- Scope: only PM-reason cleanings (a breakdown clean neither satisfies nor is
  blocked by a PM task); **offline replay is EXEMPT** — the tablet asked at scan
  time and the answers ride in the queued payload, so re-asking on replay would
  strand the op; asked **once per AHU**, not once per tag (the first item of a
  50-tag batch writes the write-offs).
- Deviations close as `closureKind = SKIPPED` with the reason; each write-off
  emits a `PM_TASK_SKIPPED` audit row.
- **Offline (tablet).** There is no 409 to react to when disconnected, so the
  tablet answers the same question from `lib/pm-pending-cache.ts`, a mirror of
  `GET /api/pm-schedules/pending-tasks-map` refreshed whenever it is online. The
  endpoint reuses `getPendingEarlierPmTasks` per AHU, so the cached answer and
  the server gate cannot disagree by construction. Answers ride in the queued
  payload and replay is exempt from re-asking. Staleness is bounded in the safe
  direction: a task resolved since the last refresh is asked about but writes
  nothing (`applyPmSkips` ignores entries that are no longer pending); a task
  newly overdue is caught by the next ONLINE start. Blocking cleaning because we
  cannot check would stop real work over a bookkeeping gap. Written-off entries
  are dropped from the cache on both paths, so a second scan in the same offline
  session does not re-ask.
- Files: `pm-schedules/pm-pending-tasks.ts` (detection + write-off),
  `components/pm-pending-tasks-dialog.tsx` (ONE dialog for web + tablet).
- 🔴 **One "done" rule, one "in force" rule (2026-10-21, operator decisions D2/D4b).** A visit is
  done only when EVERY one of its filters (`settlePmVisits` since 2026-10-26: the counted filters of
  `loadCountedFilters`, honours `pmFilterSetMode`, kept in step with the AHU — see "Qty follows the
  AHU") has a PM cleaning since its window opened — My Tasks, the sweep and this gate. A visit is an obligation
  when `PM_ENTRY_IN_FORCE` (`pm-shared.ts`): APPROVED, or an approved visit whose date change awaits
  sign-off. Rejecting such a change discards only the change; the visit stays APPROVED. Never filter
  obligations on `approvalStatus: 'APPROVED'` alone, and use it as `AND: [PM_ENTRY_IN_FORCE]` (it
  carries its own OR). The sweep also skips written-off visits (`skippedAt: null`).

## Filter Data Management: cache invalidation (2026-08-27)

**An edit that saves but does not appear is a cache bug, not a save bug.** A
cleaning-cycle edit refreshed `/api/filters/cycles` but NOT
`/api/filters/cleaning-record` — which is what the user-facing Cleaning Record
page actually reads (`history.tsx:129`). The write was always correct; the
operator saw a stale page and reasonably concluded it had not saved.

Root cause was **three divergent copies** of the invalidation list (edit, create,
delete). There is now ONE map, `REVALIDATE_KEYS`, listing every SWR key each
entity can affect, with a comment per key saying why. **Over-invalidate on
purpose**: a needless refetch costs one request; a missed one shows wrong data.
When adding a screen that reads cycle/event/PM data, add its key there.

Cycle data is served by more keys than are obvious: `cleaning-record`, `cycles`,
`manual-status-changes`, `dashboard-stats`, `batch-states`,
`ahu-completion-status`.

**Per-cycle lifecycle.** The Cleaning Cycles tab has a Lifecycle expander showing
that cycle's own ordered stage events, each editable/deletable in place. It needs
no extra request — the cycles feed is already fetched with `includeEvents=true` —
and it reuses the SAME event dialog and audited endpoint as the Filter Events
tab. A second edit path would be a second set of rules to keep in step.

**The columns on the Cleaning Cycles row come from EVENTS, not the cycle.** RO
water pressure, compressed air pressure, dryer temperature, the per-stage times
and the per-stage performer all live on `filter_events` — readings inside
`attributes.instrumentReadings`. The cycle's own edit dialog only ever held
cycle columns, which is why none of them appeared there. They are edited from
the **Lifecycle** expander, on the event they belong to.

- **Readings are editable from BOTH the cycle dialog and the event dialog.** They
  are STORED on individual events — and only two of a cycle's ~12 steps carry any
  (the WASH_IN transition holds RO water + compressed air, one DRY_IN holds dryer
  temperature). So opening Edit on the cycle, or on any of the other ten steps,
  showed no reading fields at all, which reads as "not editable". The cycle
  dialog now surfaces every reading the cycle has, grouped by stage, and writes
  each back to the event that owns it through the same audited event endpoint.
  The Lifecycle panel also shows each step's readings inline, so it is obvious
  which step to open.
- Editing a reading changes **only its `value`**. `instrumentId`, `description`,
  `uom` and `leastCount` describe the instrument, not the operator's reading, and
  are written back untouched — rebuilding the array from the form would quietly
  drop the identity that makes a reading traceable.
- **From/To State are dropdowns, not text.** The live data shows what free text
  cost: `WASH_IN`, `WASHIN`, `washin` and `WASH-IN` all exist as separate values,
  as do `washout`/`WASHOUT`/`WASH_OUT`. Every variant is invisible to
  `getStageInfoFromEvents` (which matches `toState === 'WASH_IN'`), so one typo
  silently blanks that stage's column for the whole cycle. `statesWith()` adds
  the row's current value to the list so opening the dialog on a legacy row never
  discards it.
- **Performed By is a user picker** — `performed_by` is a UUID FK, and a
  hand-typed uuid is either wrong or unverifiable.

**Row actions are no longer hover-only.** 17 action clusters used
`opacity-0 group-hover:opacity-100`; there is no hover on a tablet, and an
operator cannot discover an action they cannot see.

## Operational logging (2026-08-31)

**When something is broken, read `logs/app/error/` first.** Every warning and
error from every module is duplicated there, so one file answers "what broke?".

`LOG_DIR` (installer: `C:\ProgramData\DigiLog\logs`; dev default:
`apps/api/logs`) resolves through `lib/log-dir.ts`, mirroring `uploads-dir.ts`.
**This dev PC sets `LOG_DIR=C:\Users\hello\digilog-dev-logs` in `apps/api/.env` (2026-12-02):** the repo sits in
OneDrive, and syncing the log files cost a full CPU core (F-06). Perf runs log under `%LOCALAPPDATA%\DigiLog-perf`.
Our files live under `<LOG_DIR>/app/`; WinSW's service logs stay in `<LOG_DIR>/`.

**These are NOT the §11 audit trail.** `audit_trail` is hash-chained, immutable
and retained permanently. These files ROTATE — they are deleted after 7 days.
Nothing that is a §11 record may ever live only here.

### The 8 log types

| # | Channel | Directory | What it answers |
|---|---|---|---|
| 1 | *(fan-in of every warn+)* | `error/` | "something broke — what?" |
| 2 | `application` | `application/` | boot, resolved config, shutdown, crash |
| 3 | `http` | `http/` | one line/request: method, url, status, **errorCode + errorMessage on a refusal**, ms, user, IP, reqId |
| 4 | `database` | `database/` | connect/disconnect, Prisma errors, slow queries (>`SLOW_QUERY_MS`, default 500) |
| 5 | *(Postgres itself)* | `<DataRoot>/db/log/` | the DB refusing connections — see `provision-db.ps1` |
| 6 | `services` | `services/` | cron ticks, notifications, LDAP, SMTP, backup |
| 7 | `security` | `security/` | login/logout, rejected tokens, 403s, rate limits |
| 8 | `mod:<name>` | `modules/<name>/` | filter-operations, sync, pm-schedules, backup |

**See what every channel looks like:** `cd apps/api && npm run logs:sample`
writes a fully-populated set of all 10 files to `apps/api/logs-sample/app/`
(gitignored, excluded from the production build — it writes FABRICATED events and
must never run against a customer machine). Useful as a format reference and as a
smoke test after touching the formatter.

Write to one with `getLogger('<module>', '<channel>')`, or `getModuleLogger()`
for a type-8 channel. **A module channel must be in `MODULE_CHANNELS`
(`lib/logger.ts`)** — streams are opened up front because the write path is
synchronous; an unlisted `mod:` channel falls back to `application` with a
one-time warning rather than being dropped.

### Rules that are load-bearing

- **stdout is never removed.** WinSW captures it and is the only thing that sees
  a crash before the logger exists (e.g. the TLS `readFileSync` at module load).
  Files are an addition, not a replacement.
- **Retention is ours, not pino-roll's.** pino-roll only prunes inside `roll()`,
  which fires on the midnight timer — on a PC powered off overnight that never
  happens and files accumulate forever. And its two cleanup branches disagree by
  one, so "7" could mean 8. `lib/log-retention.ts` keeps the newest 7 **dates**
  per channel (a size-split day counts once), runs at boot AND at 00:05, and
  deletes only files matching `<base>.<yyyy-MM-dd>.<n>.log`. Locked by
  `lib/__tests__/log-retention.test.ts`.
- **One directory per channel.** pino-roll's `detectLastNumber()` scans the whole
  directory and takes the highest trailing number from *any* file in it, so
  co-locating channels makes one inherit another's file number.
- **Streams are `sync: false`.** Crash-safety comes from `flushLogs()`, wired
  into all four death paths (uncaughtException, SIGTERM/SIGINT, shutdown
  timeout, failed listen). `sync: true` would put a blocking disk write on the
  request path.
- **Redaction is explicit paths in `lib/logger.ts`**, NOT `mask-secrets.ts` —
  that is an allowlist for audit config payloads and would redact a whole body.
- 🔴 **Routing is bound as `__chan` / `__mod`, never `channel` / `module`.** pino
  merges a call's context object OVER the child's bindings, so a call site
  passing a field with one of those names silently re-routed its own line to a
  different FILE. Live case: a notification carries `channel: 'EMAIL'`, and
  `notify.info({ channel: 'EMAIL' }, …)` landed in `application/` instead of
  `services/`. Found by generating realistic samples, not by a unit test — now
  locked by one in `__tests__/logger-redaction.test.ts`.
- **`formatValue` escapes embedded quotes (`\"`), never substitutes them.** An
  earlier version replaced `"` with `'`, which rewrote logged SQL: Postgres
  identifiers are double-quoted, so the recorded query was not the query that ran.
- **Login is logged in `modules/auth/routes.ts`, not the global hook**: a failed
  login has no `req.user`, so the hook could only say "anonymous", and the
  attempted username is the point. A 401 with **no** Authorization header is
  deliberately NOT a security event — the auth hook runs before routing, so
  every scanner probe and typo answers 401 and would flood the channel.
- **A refused request logs WHY (2026-10-01).** `→ 409 PM_PREVIOUS_TASK_PENDING`, plus `errorCode=` /
  `errorMessage=` fields, on the http, error and security lines. Captured in an `onSend` hook from the
  response BODY (`lib/refusal-log.ts`), not in the error handler — the auth / rbac / re-auth gates answer
  directly and never reach it. `details` is never logged. Before this a 409 on `/start-cycle` named none
  of the six rules that produce it.
- No config def for log level — `LOG_LEVEL` / `LOG_RETENTION_DAYS` are env vars.
- `scripts/collect-logs.ps1` zips all four sources (app, WinSW, Postgres, Windows
  Event Log) plus a live snapshot. Read-only; safe to run while services are up.

Plan + decision log: [`tasks/LOGGING-INTEGRATION-PLAN.md`](tasks/LOGGING-INTEGRATION-PLAN.md).

## Documentation Sync Rule

**Hard rule:** every numerical claim in any doc must be backed by a `grep`/`ls` against live code at the moment the doc is touched. Don't trust prior docs — verify.

**Active doc set** (kept current together):
- Root: `README`, `CLAUDE`, `AGENTS`, `CHANGELOG`, `PROJECT_SUMMARY`, `PROJECT_ARCHITECTURE`, `API_REFERENCE`, `BACKEND_GUIDE`, `FRONTEND_GUIDE`, `OFFLINE_SYNC_ARCHITECTURE`, `PHASE_5_RECENT_WORK`, `DEPLOY-WINDOWS`, `LOCAL_SETUP_WINDOWS`, `windowsIssues`
- Per-package: `apps/{api,web}/{CLAUDE,DECISIONS}.md`, `packages/shared/CLAUDE.md`
- Reference: `docs/`, `future/`, `tasks/todo.md`, `PROJECT_HANDOVER/`
- **Compliance/admin architecture flow:** [`docs/architecture-flows/digilog-architecture.md`](docs/architecture-flows/digilog-architecture.md) (+ `.html` artifact) — deep end-to-end flows for the **21 CFR Part 11 admin surface**: user management/RBAC, audit trail + hash chain, password policy, re-auth, notifications, backup/restore, configuration, electronic signatures. 12 Mermaid diagrams, ER schema, endpoint + model-field tables, an auditor verification matrix (with `file:line` proof + 2 known RBAC gaps), and §11 coverage. **Filter-management/FMMS operations are deliberately excluded (separate project).** Verified against branch `RFID` 2026-07-18.

**Per-change mapping:** see [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) "Change → Docs map" — read it before touching code that affects counts, modules, shared types, or any public surface. Same file holds the **12-touchpoint rule** for new config defs and the **pre-deletion rule** with receipts.

**Live-count verification (run before quoting any count):**

```bash
grep -cE "^model "                              apps/api/prisma/schema.prisma
grep -cE "^enum "                               apps/api/prisma/schema.prisma
grep -cE "^\s+[A-Z_]+:\s*'"                     packages/shared/src/types/permissions.ts
grep -cE "^\s+[A-Z_]+:"                         packages/shared/src/types/reauth-actions.ts
ls apps/api/src/modules/                        | wc -l
ls apps/api/src/modules/config/defs/*.def.ts    | wc -l
ls apps/web/src/routes/config/*.tsx             | wc -l
ls apps/web/src/hooks/ apps/web/src/lib/        | wc -l
grep -cE "<Route"                               apps/web/src/main.tsx
```

**Stale-stat sweep:** when changing any count, generate a regex from the *previous* numbers and grep across the active doc set; every match needs an update. Don't bake hardcoded numbers into the regex — derive them on the spot from the System Stats above.

**Always-update on any feature change:** `CHANGELOG.md`, `PHASE_5_RECENT_WORK.md` § 11 if closing an open gap, memory after corrections, `tasks/todo.md` audit-log entry for non-trivial doc work.

**Pre-deletion:** read each file's actual content for unique knowledge before deleting; when in doubt, restore. Receipts in `docs/CONTRIBUTING.md`.


## Defaults, not absolutes
If a rule below would produce a worse outcome in a specific case, say so 
and explain — don't silently comply with a rule that's misfiring.

## Never
- Don't swallow exceptions to silence errors.
- Don't hardcode values or comment out assertions to make tests pass.
- Don't invent APIs, function signatures, or config keys. If unsure, check or ask.
- Say "I don't know" when you don't know. Don't guess at fixes.
- Confirm before destructive actions (deleting files, dropping data, 
  rewriting git history).
- State assumptions explicitly in your response so I can correct them.
-while testing front end check for unlined Ui elements and consle logs that return unexpceted responses

## Correctness
- before editing the code fnd and list all the touch point this code change will effect, after code change, test all touch points, if you find a bug, fix it even if it not in your scope, only then consider the task done.
- Find root causes. No temporary fixes, no swallowing symptoms.
-be brutally honest

## Multi-session work
- For tasks spanning multiple sessions or 5+ steps, maintain `tasks/todo.md` 
  with checkable items. Skip this for smaller tasks.
