# Large (GB) backups restored from the Backup page, 2026-12-17 (operator: same Restore section, Admin + Super Admin, app down until done + auto restart, another FMS's file too; DECISIONS #91-#93)

- [x] First: full suites on the WAPT fixes (API 6331/1*/15 of 502, *a test added mid-run, 20/20 alone; web 6011/6011;
  shared 470/470), then SIX commits 38429d5 (W07) 148c4d3 (W10) 182551c (W14) 2955722 (.dump connections) 15e89b4
  (W20) cb16642 (W21), not pushed. Each type-checked on its own tree (API + web).
- [x] Signed backup files (`lib/backup-file-signature.ts`): DUMP download, nightly backup, the tool's safety backup.
- [x] Upload in pieces + background check (`modules/backup/large-backup.ts`), restore request + status
  (`large-restore.ts`), routes (`large-backup.routes.ts`), public outcome path, BACKUP_RESTORE_REQUESTED.
- [x] Tool `restore-database.ps1 -FromApp` (stop first, verify-request, verify-file, no questions, status file before
  Start-Api); helper sign-file / verify-file / verify-request / keep-live-copies; `\restrict` lock (WAPT-28);
  #88 + #69 in the tool; `lib/whole-chain-check.ts`; task "DigiLog Restore Database" (no time limit) + uninstall.
- [x] WAPT-23 (.bak cap + async gunzip), WAPT-77 (`{app}\pgsql\bin`), Admin + signed small DUMP.
- [x] Web: same section, progress, same card / dialog / result, waiting screen; pg_dump script of any size.
- [x] Type checks (API + web clean) + touch-point tests (API 30 files, web 5 files, all green after fixes).
- [x] Drills, tool -FromApp in test mode on digilog_lr91_perf: custom archive OK; redaction after the backup KEPT;
  tampered file refused, nothing changed; injected failure rolled back; plain .sql + the app's saved chain check OK;
  signed .sql with `\! echo PWNED` refused by the psql lock, marker never written, nothing changed.
- [x] Browser (throwaway API :3911, Admin, 134 MB signed .sql): progress, check steps, card, dialog, password, the
  no-task refusal; only the expected 409. Fixed after: size in MB, message wording, backup date from the signature.
- [x] Review fixes: refusal AUDIT_ANOMALIES -> "Restore anyway" offered on the kept upload; queued > 3 min = failed;
  expired requests closed first; Admin told up front for SQL / CSV; WAPT-22 note (#91, report, memory).
- [x] Time the in-app chain check on digilog_perf (7.4 M rows) with the query limits on: first run FAILED (30 s limit in
  `newestChangeRecordPosition`), fixed by `e07177a` (16 ms); rerun walked 7.4 M rows in ~336 s, then stopped only on
  `audit_chain_head` missing (that copy is at 32 of 41 migrations; an install has it).
- [x] Full suites again: API 6362/0/15 (505 files), web 6026/6026 (413 files, 1 worker), shared 470/470; then ONE
  commit (separate from the six + `e07177a`), not pushed.
- [ ] NOT possible on the dev PC: the real task / service stop / restart. Needs a Setup build + a throwaway install.

# WAPT-02 fix 2026-12-16 (operator: "give that only for super admin ... sidebar option ... in future ... give to other role users")

- [x] Shared: AHU_FILTER_SET_VIEW / _UPDATE, toggles ahu_filter_set.view / .edit, menu item ahu-filter-set,
  always-on UPDATE_AHU_FILTER_SET; snapshot + counts; ahu-filter-set-catalog.test.ts (shared 465/465, tsc clean).
- [x] API: /ahu-configs GET (view or update) + PUT (update) on the new permissions, enforceReauthAlways; save only an
  ACTIVE AHU (side bug: any asset id took a mode); def permissions + reauthAction; PERMISSION_META labels. tsc clean.
- [x] Web: route gate, sidebar item after PM Schedules, page useCan('ahu_filter_set.edit') + always-on action, hidden
  from the Configuration Access matrix. tsc -b clean.
- [x] Tests: pm-schedules-crud-routes (AHU block rewritten), d0309 (role gets the permission), page test, sidebar
  tests. API touch-point files 13/13 (386 passed); web touch-point files green.
- [x] Docs: DECISIONS #84, CHANGELOG, CLAUDE.md + shared CLAUDE.md counts, answers.md item 49, maps.json regenerated
  (also gains DELETE_PM_SCHEDULE, missing since 12-14), WAPT report status line.
- [x] Full web suite 4 shards: 411 files, 5,990/5,990; RERUN after the menu fix 5,995/5,995. API retest on the copy,
  all 7 roles: 16/16 PASS. API: 13 touch-point files only (386 passed); the FULL API suite is due before any Setup.
- [x] Browser (copy, dev tree on :3911): Shift Officer no menu item + typed URL Access Denied; SA menu item + page +
  password prompt; Cancel writes nothing; Roles & Access shows the 2 toggles + menu card, off for Supervisor.
  Evidence: docs/production-readiness/2026-12-15-wapt-review/evidence/wapt-02-fix/ (README + 5 screenshots).
- [x] Found in the browser, fixed: menu highlighted Configuration together with Equipment Groups / AHU Filter Set
  (prefix match); now the longest address wins (`sidebar.tsx` activeHref; 5 new cases, 3 failed on the old code).
- [ ] NOT done live (operator chose to remove the copy): a SIGNED change in the browser + its audit check, and giving
  the page to the Supervisor on Roles & Access (both need a password typed into the browser). Covered by tests only.
- [x] Copy removed 2026-12-16 (operator: "remove the copy and commit it"): API stopped, DROP DATABASE fms_wapt_1215,
  copy env / data / prisma-copy / web build deleted, browser-tool files deleted. digilog_db untouched.
- [ ] Open: WAPT-02 part 3 (freeze an open visit's counted set) not done; new Setup only when asked.
- [x] WAPT-01, WAPT-03, WAPT-04 accepted by the operator 2026-12-16 (no code change); commit + push asked 12-16.

# WAPT MEDIUM findings, one by one (operator 2026-12-16: "explain medium points one by one")
- [x] WAPT-05 accepted (no code change, "ignore this one").
- [x] WAPT-06 fixed in the working tree (operator: "super admin only"; DECISIONS #85): 19 routes Super Admin only,
  rule test send signed (MANAGE_NOTIFICATION_RULES), 4 notification rows hidden from Configuration Access.
  Tests: API 8 files 235/235 (notification rules / settings / user groups + the other files that call them), web 13
  files 163/163; the 2 new Test-button tests fail on the old page code. API + web tsc clean.
- [x] WAPT-06 committed 2026-12-16 (operator: "commit it"), not pushed; not in a Setup. Full API suite still due before any Setup.
- [x] WAPT-07 fixed in the working tree (operator: "only super admin can manage an admin"; DECISIONS #86): one rule
  `canManageAccount` (shared), a strictly LOWER rank only; web View / notes; e2e wapt07 test fails 5/8 on the old code.
  Uncommitted. Open questions to the operator: OQ TS-01 (17.4 unlock, 7.2 role choice), role assignment still `>`.
- [x] WAPT-08 accepted again 12-16 ("ignore this one"; OQ TS-01 section 10 + "4 to 24 characters" in TS-02..09).
- [x] WAPT-10 (operator 2026-12-16: "dont consider superadmin to part 11"; answers: edits "Intact, with a note",
  "Yes, deletes too", "Yes, include it"). A Super Admin edit / delete of an audit record no longer breaks the chain:
  checked against its own chained record. Unchained rows and unchained change records count as broken.
  - [x] `lib/audit-recorded-changes.ts`: one index of the chained change records (edits, deletions incl. copies of
        deleted change records, redactions); undo recorded edits newest first (only the fields each edit changed, after
        checking the row still holds what it wrote); fill a deleted gap from whole-row copies that fit the chain.
  - [x] `evidenceFor`: a change record with no chain position vouches for nothing (WAPT-10 b).
  - [x] Verify Chain (`audit-verify.ts`): use it; EDITED_WITH_RECORD / DELETED_WITH_RECORD notes; UNCHAINED_ROW counted.
  - [x] Backup check (`verifyBackupAuditChain`), restore gate, dump check (`dump-audit-check.ts`), audit list/detail
        `integrityValid`: the same helper; `unchainedRows` counted; notes shown under CHAIN INTACT.
  - [x] Edit routes (audit PUT, replacement, retirement, RFID): row re-read under the lock (409 CONCURRENT_CHANGE),
        the 3 Filter Data Management edits refuse a REDACTED row (as the audit PUT does), texts no longer say "broken".
  - [x] Guest purge record keeps whole rows (`deletedRowCopy`).
  - [x] Web: backup page notes + unchained count; delete dialog / Filter Data Management texts.
  - [x] Tests (both orders redact/edit, forged twins, backup validate, unchained), docs (#87 + CHANGELOG + CLAUDE.md + API_REFERENCE +
        AUDIT_TRAIL_SQL_REFERENCE + architecture doc). Full API suite 2026-12-16 (WAPT-07 + WAPT-10 tree, single fork, 20
        chunks): 500 files, 6,306 passed, 0 failed, 15 skipped. Browser check of the backup page on a throwaway copy
        (own chain key): CHAIN INTACT + note, ANOMALIES FOUND + unchained line, Restore dialog; no console errors.
  - [x] Found + fixed: verify-chain's response schema dropped `recordedChanges` / `unchainedRows` (Fastify strips
        undeclared fields); declared, checked through the real route in `e2e/wapt10-recorded-changes.test.ts`.
- [x] WAPT-11 (tail delete + head counter reset) = ACCEPTED 2026-12-16 (operator: "A"), no code change.
- [x] WAPT-13 (no tamper check on cleaning / PM / filter rows) = ACCEPTED 2026-12-16 ("Accept, note it"), no code change.
- [x] WAPT-14 (restore undid redactions / audit edits) = FIXED 2026-12-16, UNCOMMITTED (operator "b", DECISIONS #88):
      a restore keeps the server's copy of an audit record redacted, or edited by the Super Admin, after the backup
      (`modules/backup/live-audit-copies.ts`); the .dump check (#69) no longer counts those; its reason text changed.
  - [x] Found + fixed: the .dump check's new read had Prisma's 5 s transaction limit (7.1 s at 7.4 M rows on
        digilog_perf) -> 300 s.
  - [x] Tests: live-audit-copies (9, real DB), backup-restore-unit (48), dump-audit-check (10), backup group 29 files
        463/0/3; web backup-page 40/40; tsc both clean. End to end on throwaway fms_wapt14_check: JSON + .dump restores
        kept the redactions / edits, a database change came back, Verify Chain intact; page shows the new reason.
  - [ ] ASK: should a record the Super Admin DELETED after the backup also stay deleted on restore? (not covered;
        measured on the copy, JSON + .dump: the row comes back, verifies, Verify Chain intact)
  - [x] OQ: no local OQ copy (91) quotes the changed refusal text; TS-01 12.6 quotes only "CHAIN INTACT".
  - [ ] Check Granules for audit rows with no chain position (WAPT-10 makes them ANOMALIES FOUND, which would break
        TS-01 12.6 "CHAIN INTACT"); digilog_db has 0 of 1,451.
- [x] Found while checking WAPT-14 (separate change, UNCOMMITTED): after an in-app .dump restore every rule notification
      failed (XX000 "cache lookup failed for type") until those connections closed (an API restart). `replacePublicSchema` +
      `renewDatabaseConnections` (lib/prisma.ts). Proven on the copy: 0 failures after the fix.
- [ ] ASK: P2021 / P2022 (table / column missing, e.g. a request during a .dump restore) answer 400 DATA_CONSTRAINT
      (the tablet treats it as final); 503 or 500? Not changed.
- [ ] Note: `e2e/backup-routes.test.ts` "every other format holds no stored password hash" failed once in a group run
      (cause not captured; 71 s alone of its 120 s limit); passed alone, in its file and in the group rerun.
- [x] WAPT-15 (a bypass can jump over a QA-held stage) = ACCEPTED 2026-12-16 (operator: "if he want a bypass he will
      do it"), no code change. digilog_db: 3 active profiles all STRICT.
- [x] WAPT-16 (a filter waiting for review / approval can be edited through the API) = ACCEPTED 2026-12-16 (operator:
      "no change"); the Filters page never offers Edit on a waiting filter.
- [x] WAPT-17 (report reviews + server copies are built by the browser) = ACCEPTED 2026-12-16 (operator: "there is no
      report review and approve concept so ignore that"), no code change.
- [x] WAPT-20 (the e-signature policy save had no rank check) = FIXED 2026-12-16, UNCOMMITTED (operator: "make it super
      admin only", DECISIONS #89): `GET` / `PUT /api/config/action-reauth` Super Admin only (before the signature), the
      Roles & Access Re-auth tab Super Admin only. Also fixed (found in the page check, older): the Sidebar tab read
      `/api/users` without "View Users" (403 + an empty user picker). API 6 files + web 90 files green, both tsc clean,
      page check on a throwaway copy (dropped). Nobody loses anything today (only SA holds ROLE_MANAGE).
- [x] WAPT-21 (unlimited profile-photo uploads) = FIXED (limit half) 2026-12-16, UNCOMMITTED (operator: "b", DECISIONS
      #90): `POST /api/uploads/photo` 30/hour per signed-in account (`signedInUserRateLimitKey`), 429 "Too many photo
      uploads. Try again in …", the fifth rate limit. No quota / keep-newest (not chosen): worst case ~7 GB per account
      before the sweep. API: new e2e + policy + route tests and the upload / rate-limit files 102/102, tsc clean; web
      profile + header 46/46, tsc clean. WAPT-20 follow-up: #89 OQ line restated (decoded search, 0 hits); the config
      index card needed no change (Super Admin section only).
- [x] WAPT-22 (a crafted .dump restore can plant database logic) = ACCEPTED 2026-12-16 (operator: "leave the dump
      restore as is"), no code change. Procedure: restore only .dump files this FMS made.
- [ ] Then 23, 27-28.

# Security audit 2026-12-10: the LOW decisions (operator answers, 2026-12-11, "yes go one by one")

To fix (each with a test that fails on the old code, every touch point tested):
- [x] D1. AUTH-02: a DISABLED account answers 403 ACCOUNT_DISABLED to ANY password, right or wrong, after the check
  (like LOCKED since G-02). A wrong one writes LOGIN_FAILED and is never counted. Enable unchanged (keeps the password).
- [x] D2. INF-05: every Setup.exe and APK build writes `<file>.sha256` beside the file (the "check code" to send
  separately; the customer compares with Get-FileHash). Code-signing certificate: operator decides later (the build's
  `-Sign` already works with one).
- [x] D3. DB-10: the integration secrets (e-mail, directory/LDAP, SMS, OAuth) stored scrambled in `system_config`,
  key in the server's locked settings file (not in backups); existing values scrambled at upgrade. After a restore on
  a DIFFERENT server the admin re-types them once. Partly closes DB-01 part 2 (HIGH). Medium change: plan first.
- [x] D4. DB-12: a daily check for history rows that point to a missing record; warns the Super Admin (dashboard) and
  the error log. Blocks nothing. (Check BUILT 2026-12-11: `lib/history-reference-check.ts`, 6th background job; docs open.)
- [x] D4b. DB-12 deletes (operator 2026-12-12, "Refuse them"): the five Super Admin deletes that left history pointing
  to nothing are REFUSED (409, naming what is linked) while history still points to the record: PM schedule delete,
  console PM visit delete, console cleaning-cycle delete, console Unretire (deletes the replacement filter), console
  retired-filter delete. The Audit Trail delete ("Super Admin deletes everything") is NOT affected.
- [x] R1. Operator report 2026-12-12: Password Policy save answered "Password is required" to the CORRECT password.
  Cause: PUT /api/config/password-policy runs two gates (policy `enforceReauth`, then always-on `enforceReauthAlways`);
  the live row UPDATE_PASSWORD_POLICY = [ADMIN], so for a Super Admin the first gate took `_currentPassword` out of the
  body and returned, and the second found no password (401 REAUTH_REQUIRED). The page sent the body only.
  Fixed: `lib/reauth-check.ts` `takeBodyPassword` keeps the taken password for later gates of the same request (WeakMap,
  never on the body); `password-policy.tsx` uses `putWithReauth` (header + body, like datetime). Tests:
  `e2e/reauth-body-password-two-gates.test.ts` (2/4 fail on old code), `password-policy-page.test.tsx` (+1 test, 2 fail on
  old page). Only the static config PUT has two gates in one request (checked every route). Docs: CHANGELOG + DECISIONS #65.
- [x] D3 approved 2026-12-12 ("Yes, build it"), BUILT 2026-12-12 (DECISIONS #65; `lib/config-secrets.ts`, tests
  `config-secrets.test.ts` 18, `config-secrets-boundary.test.ts` 7, `e2e/db10-config-secrets.test.ts` 8 (6 fail on the old
  wiring), `config-secret-key-script.test.ts`; dev `.env` has NO key on purpose, ask before adding): AES-256-GCM (node crypto), `CONFIG_SECRET_KEY` in digilog.env (Setup
  creates, Upgrade adds if missing, never changes; production refuses to start without it), plain values scrambled once
  at API start with an audit row, pages keep ****, restore on another server = value unreadable = counts as empty +
  Super Admin dashboard names what to re-type.

Accepted risk / later (operator):
- INF-06 firewall: leave as is (port open on every network type).
- INF-07 LocalSystem services: separate project (later Setup version, tested on a spare PC first).
- INF-10 install CA: leave as is.
- G-09 dev keys in OneDrive: leave as is.
- LOG-05 unknown User IDs: 7-day security log only (no audit row) - as now.
- FE-06 owner-less queued work: keep syncing it under the signed-in user (2026-09-02 decision kept).

Granules upgrade 2026-12-15 (operator: "update exe with latest changes ... without disturb previous installation and that data"; Granules = Setup 5a4fdd07 of 2026-12-08 = f164fa7; "Rehearse first"; tablet app "Commit and push it"):
- [x] Release APK from f039b7d (scripts/build-apk.ps1), apk-checks OK, commit b24ee96 (sha256 57aad669), pushed RFID + main.
- [x] Setup.exe 1.1.0 from b24ee96 (build-installer.ps1, 732 s): dist\FMS-Setup-1.1.0.exe 170,031,213 bytes, sha256 c1940efe4ce9328c42c4bc7416b6fd02be56f60dfc41d8ee1cd573953554ce9b (+ .sha256); 12-12 build 55ccfa82 moved to dist\superseded. Stage checked: tablet\FMS.apk = 57aad669, 31 scripts = HEAD (5 differ only in CRLF), 41 migrations, no source map, no sanitize-html.
- [x] UPGRADE rehearsal (no admin here): f164fa7 built in a worktree + scratch cluster :5441 provisioned by its own provision-db.ps1 + install baseline; 12-08-shaped digilog.env (company-style cert, BACKUP_DIR D:\FMS-backups, no CONFIG_SECRET_KEY); data made through the OLD API (superadmin first login + change, operator "Ann & Co <QA>" dept "R&D", pending request "Bob & Sons"/"QA & QC", e-mail password). Then the staged upgrade.ps1 steps in order (4a-upgrade.ps1: data folders, both key checks + CONFIG_SECRET_KEY added, case-clash 0, pre-upgrade pg_dump 252 KB, staged apply-schema 7 s, apply-addresses -DryRun, pool params, chain key kept, set-pg-memory + restart + ANALYZE). NEW API healthy in 6.9 s (second start 6.1 s), error log empty; every table unchanged except audit_chain_head +1, audit 13 -> 19 (TYPED_TEXT_RESTORED x1, CONFIG_SECRETS_SCRAMBLED x1, own logins); password hashes unchanged, old passwords sign in; text restored; e-mail password enc:v1 and opens to the typed value with the new key; verify-chain valid; marker consumed; second start writes nothing. digilog.env: only DATABASE_URL (+pool params), BACKUP_DIR (D: -> data root) and CONFIG_SECRET_KEY (added) changed, 17 of 19 keys byte-identical incl. TLS paths + AUDIT_CHAIN_KEY. Staged health-probe.ps1 200 both ways (curl + .NET) on the company-style cert. Rollback core: pre-upgrade dump loaded (app role) into an empty DB = before-snapshot IDENTICAL; 12-08 API on it healthy 4.7 s, logins + verify-chain valid. FINDINGS: (1) the 12-08 cleaner LOWER-CASED tag-like text at save ("<QA>" -> "&lt;qa&gt;"); the restore gives "<qa>", the original case is lost (not an upgrade fault). (2) Setup overlays {app}\runtime (no InstallDelete): 12-08 leftovers stay (old *.map source maps, lib\sanitize.js, sanitize-html + deps); package changes since 12-08 are removals only; the API refuses *.map (planted map -> 404); nothing loads code by folder scan. NOT rehearsed (admin / real install): install record + ACL locks (secure-paths.ps1, 271 lines changed), services stop/start, scheduled tasks, firewall, shortcuts, the Setup wizard itself, restore-database.ps1 rollback. Scripts + results: scratchpad upgrade-rehearsal\. Worktree, cluster, data and passwords deleted.
- [ ] Granules runbook: given in chat 12-15 (copy config + certs + custom-cert + digilog.env off the server before AND after, manual backup, why DigiLogAPI was stopped 12-14, ports 443/5433 vs FMSAPI/FMSDB, run Setup as admin, expected changes, rollback). Installation guide still names Setup 55ccfa82 + D:\FMS-backups (7 days): regenerate? (asked)

Release 2026-12-12 (operator "yes push it", then "rebuild the Setup.exe"):
- [x] Pushed: origin RFID = main = d701a2c (a727ca1 launcher, 7fa9e0e audit #60-#65, d701a2c release APK 6f07f3f5).
- [x] Setup.exe rebuilt from d701a2c (no tracked change): `dist\FMS-Setup-1.1.0.exe` 164,922,229 B, sha256
  55ccfa82…b685 (+ `.sha256` file, + `.zip` with the exe only), UNSIGNED; old 5a4fdd07 moved to `dist\superseded`.
  Staged APK = release APK 6f07f3f5; 31 staged scripts = HEAD (every script the .iss and the .cmd shortcuts call is
  staged); leak scan clean; 0 source maps (13 MB smaller, mostly the release APK and no source maps). Rehearsal from
  `dist\stage` (throwaway :5439 / :3901): provision-db.ps1, the shipped API in PRODUCTION mode on a digilog.env the
  REHEARSAL wrote (AUDIT_CHAIN_KEY + CONFIG_SECRET_KEY + BACKUP_DIR + REPORT_COPY_DIR), backup-db.ps1,
  set-certificate.ps1: 24 PASS / 0 FAIL, leak-scan control OK, verify-chain intact (row 1 = v3 LOGIN_SUCCESS, the
  genesis, so preChainRows 1), config-secrets keyed.
- [ ] NOT run: install.ps1 / upgrade.ps1 themselves (their env template, key generation, folder locks, HKLM record,
  services, firewall, scheduled tasks; need admin). An UPGRADE is not rehearsed (the 12-05 laptop upgrade failure is
  still undiagnosed; this Setup adds upgrade steps: both keys, scrambling stored passwords, the install record, folder
  locks). Take a backup before upgrading Granules; going back to the old version needs that backup restored too.
  2026-12-14: operator "skip the upgrade rehearsal" - not done (this session was not elevated either).
- [x] 2026-12-14 Granules ("apk should trust the wildcard granules ssl"): NO build needed. The general release APK
  6f07f3f5 trusts it: aapt2 dump of its network rules (res/8G.xml) = base-config system + user + raw/rootca, no
  cleartext; the wildcard *.granulesindia.com chains GlobalSign RSA OV SSL CA 2018 -> GlobalSign Root CA - R3 (in
  Android's store); openssl -verify_hostname glsfms.granulesindia.com OK, -verify_ip 172.28.32.10 FAILS -> tablets must
  use the NAME (and "Find server" cannot find it: it checks candidates over https by IP). A site APK cannot trust a
  public authority (#63). The own-CA FMS-Granules.apk de03849e moved to `superseded` (dist\site-apks + the hand-over
  folder); `~/fms-site-certs/Granules/tablets` now holds DigiLog-FilterOps.apk + .sha256 and a rewritten README.
  Blocker unchanged: Granules IT's DNS A record. The Downloads zip holds the OLD wildcard (expired 2026-07-02); the
  server's renewed one expires 2027-01-14.
- [x] 2026-12-14 Installation guide regenerated (`~/fms-docs-source/install-guide/make-guide.js`, not in git): sha
  55ccfa82 / 164,922,229 B / 12 Dec 2026, and the content: local D: + D:\FMS-backups (7 days) + D:\FMS-reports, the
  one-time tablet uninstall, https only, case C public certificate (name + DNS), CONFIG_SECRET_KEY (8, 9.1, 10.1),
  downgrade needs the pre-upgrade backup, six background jobs, new troubleshooting rows, Appendix A edition row.
- [x] 2026-12-14 Full WEB suite on HEAD d701a2c: 5,941 passed / 408 files / 0 failed (4 shards x 2 workers).
- [x] 2026-12-14 Flake fixed: replacement-schedule workflow-tasks.coverage "a completed row is frozen" added its
  later filter at `new Date()`, which can equal the replacement's performed_at at ms precision (a filter joining AT
  the completion moment is a member by design). Now performed_at + 1 ms. File reran 48/48.
- [x] 2026-12-14 `dist\site-apks\FMS-DevPC.apk` rebuilt on the release APK 6f07f3f5 (code d701a2c): sha256 a38cf615…,
  FMS release key 0c477238…, trusts ONLY the mkcert CA (site network rules), differs from the general APK only in the
  certificate + network rules + signature (the script's proof). The 12-09 debug-signed DevPC APK 0b39d665 was
  overwritten (the script does not move the old one; it could not install over the release app anyway).
- [x] 2026-12-14 `dist\FMS-Installation-Guide-1.1.0.{docx,pdf}` = the 12 Dec edition (19 pages, TOC updated in Word,
  pages checked); the 4 Dec edition moved to `dist\superseded\*.2026-12-04-edition.*`.

Pending findings, one at a time with the operator's OK (operator 2026-12-14 "fix everything asking one by one and
confirming by me"; DECISIONS #66):
- [x] G-01 LAN lock-out: "Keep as is" (accepted risk, #46 unchanged).
- [x] LOG-11 back-dated cleaning: "Shorter limit (72 h)" + "Flag late entries". 72 h limit (`offline-time-window.ts`),
  `lib/late-entry.ts` + `__offlineReplay` marker on start / complete / terminate, "Entered Late" on the Cleaning Record
  (screen, PDF, Excel), lifecycle report remarks, cycle detail page (+ PDF / Excel), Filter Traceability, tablet cards. Also fixed: manual status rows had no Dry By cell.
  Tests: API late-entry e2e 5/5 + offline-time unit 16/16, filter-operations + replay suites 39 files 593 passed / 5
  skipped / 0 failed, 5 more cycle-reading files 79/79; web Cleaning Record set 242/242, tablet 485/485; both tsc clean.
  Perf (digilog_perf, 6.2 M events), the late-entry query alone, warm: 5,000-cycle page 144 ms; 25-row page < 1 ms
  (cold not measured). NOT committed.
- [x] 2026-12-14 12:13 RELEASE APK rebuilt (operator "remove debug and build apk with trusting wildcard granules ssl"):
  `DigiLog-FilterOps.apk` sha256 ac6c0f2f63af991df36b089792c532d50a495e554f88ccb250dc667e6e39697a, built from the
  WORKING TREE = 15c84e9 + uncommitted #66 (carries the tablet "Entered late" line). Checked: not debuggable, no backup,
  https only, trusts system + user + built-in CA (system = GlobalSign, the Granules wildcard), release key 0c477238,
  0 source maps. Web tests before the build: 37 report files 550/550, tablet + filter pages 68 files 911/911, tsc clean.
- [x] SEC-06 rest: "Fix it" (DECISIONS #67). `assets/kind-permission.ts` + 3 calls in `instance.routes.ts`; guard
  instances.e2e "SEC-06" (3 tests, all fail on the old code with 401 instead of 403). Reported, NOT changed: a filter
  created through the generic POST is checked against the template's rules, not the Filter Field Options list.
  NOT committed; the APK ac6c0f2f does not contain it (server only, needs Setup.exe).
  Tests: instances.e2e 21/21; every API file writing the generic route + hierarchy + install-baseline 30 files 472
  passed / 10 skipped / 0 failed; api tsc clean; web always-reauth guard + filter-management 40 files 430/430.
- [ ] Web flake seen 2026-12-14 (once in 5 runs, under load): filter-operations-equipment-group.test.tsx "Dry In readings
  step, two groups, not bound" (4.5 s). Passes alone 3/3. Find the race (wait for the precondition, never a longer timeout).
- [x] Filter fields on the generic create (operator "Check it, then fix if real"): REAL (test DB stored "BOGUS-99",
  "2026-02-31"). `instanceService.assertCanCreate` (create checks before the signature) + `validateAndBuildFilterAttributes`
  for a FILTER. Guard instances.e2e "a filter's fields follow…" (old code 401, fix 400). instances 22/22; the 30 files
  writing the generic route 473 passed / 10 skipped / 0 failed; api tsc clean. Recorded in #67 + CHANGELOG.
- [ ] Operator 2026-12-14 "fix the pending ones one by one" (each asked first), in this order: SEC-05 (Excel that
  unpacks huge; measured: real uploads 3-4x, a 40,000-row filter file 2.2 MB -> 19.5 MB, 8.9x), G-08 (own action),
  INJ-06 rest, SEC-09, SEC-14, SEC-15, SEC-16, SEC-20, S9, S10, P-5/P-6/P-7, then the INFO items.
- [x] SEC-05 "Fix, 50 MB limit" (DECISIONS #68). `lib/xlsx-guard.ts` `loadUploadedWorkbook` = the only opener of an
  uploaded .xlsx (3 readers); filter upload route checks before the signature. Tests: xlsx-guard 15/15, route e2e 1/1
  (fails on the old code: filter upload 200 after the password); every Excel upload test file 24 files 339/339; assets
  services + PM __tests__ 24 files 247/247; api tsc clean. NOT committed; needs Setup.exe (server only).
- [x] G-08: operator 2026-12-14 "Keep as is" (accepted risk): the unused FMS Granules CA files stay in `~/fms-site-certs/Granules`.
- [x] INJ-06 rest "Check both" (DECISIONS #69): `backup/dump-audit-check.ts`; a .dump restore verifies the archive's chain + refuses changed
  live audit records, rolls back, "Restore anyway" reaches the dump path. Tests: dump-audit-check 8, restore-unit 44, routes-mapping 29,
  web backup-page 38 (8 fail on the committed code); api + web tsc clean. NOT committed.
- [ ] SEC-09 LEFT by the operator 12-14 ("leave this feature continue"): still OPEN, nothing built; plan kept below for later.
  (one read mark per role notification). Operator 12-14: "provide as configuration, in super admin level i will
  select which type of notifications should send to which role users"; then: OWN COPY PER PERSON, extra roles ADD to the
  approvers (never replace), a NEW Configuration card. Plan (nothing edited yet):
  - [ ] open decisions: Super Admin's own list (only what is sent to SA, SA ticked by default) + which types are on the page
  - [ ] config def `notification-recipients` (Super Admin only, dynamic page, one role multiselect per type; "always sent
        to" in each description); 12-touchpoint rule (config-discovery + card in config/index.tsx)
  - [ ] `lib/notify-roles.ts`: acting roles + configured extra roles -> distinct users -> one row each (forUserId = user,
        forRole = the role they hold), one insert, retried like notifyAfterCommit
  - [ ] visibility.ts: a role match only on SHARED rows (forUserId null); copies only to their owner; QNN gate on shared rows only
  - [ ] callers: request-notify (AHU/FCR), block change, stage interlock, PM overdue x3, QNN (roles = its own visibleRoles page),
        report review (role assignee), admin request, auth (ACCOUNT_LOCKED, PASSWORD_RESET_REQUEST: a SUPER_ADMIN's request
        only ever to SUPER_ADMIN, AZ-05), user.service x5, password-expiry (dedupe query), decision notices to the requester
  - [ ] tests: one member's read leaves another unread (fails on committed code); extras; AZ-05; QNN; mark-all-read; delete own copy
  - [ ] docs: DECISIONS #7x, CHANGELOG, CLAUDE.md, audit report rows, memory
- [x] SEC-14 "Fix, no new package" (DECISIONS #70): `lib/pinned-fetch.ts` (node http/https, checked addresses = the connection lookup);
  hardenedFetch + instrument-fetch use it. Tests: pinned-fetch 10 (8 fail on committed code), 108 files / 1508 green; api tsc clean. NOT committed.
- [x] SEC-15 "Limit to 5,000 per request" + "Don't count the report table" (DECISIONS #71): `lib/list-size-guard.ts` (global
  preValidation, 400 TOO_MANY_ITEMS before validation / permission / password; bulk-operate + report-reviews exempt by name);
  `inPieces()` in shared, Stage Approvals / PM / Replacement pages send pieces inside one re-auth callback. Tests:
  list-size-guard 8, sec15-list-limit e2e 9, shared list-limit, stage-approvals-pieces (fails on committed page); 60 API
  files 1,372 green. NOT committed.
- [x] OQ alignment (operator 12-14 "move everything as per [the approved OQ documents]"; the documents are NOT edited,
  DECISIONS #72), each conflict asked: (1) Admin DUMP offered again (TS-01 12.1; DB-01 part 1 reversed, accepted risk);
  (2) gateway error = "Request failed" in the message + each Latest value box (TS-11 5.8); (3) no Entered Late column,
  "Entered late: …" inside Stage Remarks (TS-02 13.13, TS-04 12.12/12.15, TS-05 9.11); (4) backups back to
  C:\ProgramData\DigiLog\backups, 14 days (TS-01 12.12): an upgrade moves BACKUP_DIR=D:\FMS-backups back, uninstall
  -PurgeData keeps the backups folder, restore tool finds a state file in the former folder. Tests: web cleaning-cycles +
  remarks + registries + backup-page + traceability 15 files 235/235, equipment-groups-page 33/33; API backup +
  backup-routes e2e (an Admin downloads a real dump) + equipment-groups 25 files green; windows-scripts 67 (the
  Set-DigilogDataFolders run fails on the committed script) + backup-retention 7; services + report-copy 22; api + web
  tsc clean. NOT committed. ⚠ The Granules server needs the new Setup as an UPGRADE to move its backups; 12.12 can pass
  only 15 days after that.
- [ ] Operator 12-14 "fix all safe ones one by one" + "which are disturb oq dont change that": only items that change no
  approved OQ step (checked against the OQ texts). NOT to do: AUTH-14 (TS-01 10.15 "4-128"), INF-16 (TS-01 12.12 .sql).
  Parked by earlier decisions: SEC-09, DB-03, INF-07, INF-05 signing. Conditional ones only in the safe way.
  - [x] SEC-16 (DECISIONS #73): MULTIPART_LIMITS, 413 UPLOAD_FORM_TOO_LARGE. sec16 e2e 11 (7 fail on old); 74 upload files 1,020 green.
  - [x] SEC-20 (DECISIONS #74): one rule + cache (`lib/session-length.ts`); setting NOT moved (TS-01). sec20 e2e 5 (3 fail on old); 38 files 589 green.
  - [x] S9 (DECISIONS #75): photos need sign-in; web hooks/use-photo-src.ts; CSP img-src blob:. Real-browser check on a throwaway API: OK.
  - [x] S10 (DECISIONS #76, operator: keep switch + warning): dashboard banner + GET /api/system-health/tls-checks; e-mail page certificate box, LDAP StartTLS box. Real-browser check OK.
  - [x] AZ-10 signatures on 4 writes (not in OQ) — 2026-12-14, DECISIONS #77: sweep commands removed, templates SA only + MANAGE_NOTIFICATION_RULES, PM schedule delete always signed
  - [x] LOG-08 manual marker inside an existing cell (no new column) — DONE 2026-12-15, DECISIONS #78 (note in the performer cell; performer must be a user, before the signature)
  - [x] FE-07 caches cleared at sign-out — DONE 2026-12-15, DECISIONS #79 (in-memory page data cleared at every sign-out / sign-in; offline reference copies kept)
  - [x] P-6 statistics after an in-app restore — DONE 2026-12-15, DECISIONS #80 (ANALYZE at the end of every in-app restore)
  - [x] P-5 re-measure — CLOSED 2026-12-15, no change (largest piece: 1,695 filter ids 3 ms, 1,000 cycle ids 212 ms, primary-key index; not a true cold start)
  - [x] P-7 compression — SKIPPED 2026-12-15 (operator: "skip P-7 and LOG-09"; would need the new package @fastify/compress)
  - [x] Test debt — DONE 2026-12-15 (operator "yes give 120 seconds"): both JSON export tests now have 120 s like their sibling whole-database exports; db06 pieced-pages "five ordinary pages" test too (operator "Give it 120 s": 26 s alone, 21 requests over the shared test DB).
  - [x] Full suites 2026-12-15 on the final tree: API 6,255 passed / 1 failed (db06, then 120 s, 9/9) / 15 skipped (497 files); web 5,980/5,980 (411 files); shared 461/461; API + web tsc clean; drift guard PASS (307). Was: `e2e/backup-routes.test.ts` "json: signed" and `e2e/phase5-decision-tape-backup.test.ts` JSON export pass in 31.6 s against a 30 s limit: digilog_test_db's audit_trail has grown to 207,907 rows (276 MB) from suite runs, and the JSON export reads all of it. Not a product change; decide: trim the test DB or give the whole-database export tests their own limit.
  - [x] INFO AUTH-09, AUTH-10, AUTH-12, AZ-09, INJ-09 — DONE 2026-12-15, DECISIONS #81 (INJ-09 also fixed the http:// redirect URI on HTTPS servers)
  - [x] INFO AUTH-11 (no token from /verify), AUTH-13 (LDAP schema + roles + Users note) — DONE 2026-12-15, added to DECISIONS #81
  - [x] LOG-09 automatic alerts — SKIPPED 2026-12-15 (operator: "skip P-7 and LOG-09"; a new feature)
  - [x] INFO (DECISIONS #82, 2026-12-15, UNCOMMITTED): LOG-10 NOT_EMITTED_AUDIT_ACTIONS, DB-14 lock-site guard (fixed by DB-08), DB-13 RESTRICT migration 20261215090000 (both DBs, drift PASS), INF-13 apply-schema/upgrade secrets, G-07 stray .env check; AUTH-08 closed by measurement (555 vs 533 ms median), FE-09 closed by S9
  - [ ] INF-15 (CSP inside the APK, ServerScan port) — next APK build + device check with the operator
  - [ ] Next Setup rehearsal must cover: migration 20261215090000 + INF-13 upgrade.ps1 PGPASSWORD drops (not rehearsed) + G-07 + migration 20261215100000 / start-up step typed_text_restore (upgrade a copy holding &amp; text: restored once, one TYPED_TEXT_RESTORED row)
  - [ ] #83 Granules: operator 2026-12-15 "yes correct the Granules rows at next upgrade" -> one-time restore built (lib/typed-text-restore.ts + marker migration 20261215100000); runs by itself at the Granules upgrade; after it, check the TYPED_TEXT_RESTORED row on that server
  - (INF-14, INF-18, DB-15 = own actions)
  - [x] S16 — CLOSED 2026-12-15 (DECISIONS #83, operator "Save exactly as typed"): the existing cleaner escaped & < > into records ("R&D" -> "R&amp;D", AHU "1&2" upload refused); replaced by lib/typed-text.ts, sanitize-html removed; no OQ text types & < >
  - [x] audit report: the six outdated "open" rows corrected 2026-12-15 (SEC-04 fixed in code, SEC-10 #65, SEC-11 + SEC-17 #64, S14 #65, INFO-01 partly #64); S14/S16/S17 row split
- [ ] Setup.exe + APK rebuild after the last one (the APK ac6c0f2f in the tree predates SEC-15 and the OQ alignment: do not hand it out).

# Security audit 2026-12-10: LOW findings (operator "start fixing", 2026-12-11)

The 21 LOW items that need no operator decision, one at a time, each with a test that fails on the old code, touch
points tested. Operator decides later: AUTH-02 (Enable part), INF-05, INF-06, INF-07, INF-10, DB-10, DB-12, G-09,
LOG-05 unknown-ID rows, FE-06 second half (hold ownerless queued work + a "this was mine" claim on the tablet).

- [x] 1. LOG-02 control characters in log lines — DONE: `log-format.ts` escapes C0 (not TAB), DEL, C1, U+2028/9 in values, JSON values, message lines, error message + stack, label; a message's own 
 lines stay indented continuation lines; login route logs at most 100 chars of the typed User ID. 12 tests fail on old code; touch points 173 green
- [x] 2. G-02 locked account — DONE: LOCKED (not SA) answers 403 ACCOUNT_LOCKED to every password after the check (wrong = LOGIN_FAILED row, never counted, no LDAP sync); reverses F7 for LOCKED only (DISABLED/EXPIRED keep 401). Unit test fails on old code; auth-routes test that pinned the leak updated; 56 touch files green
- [x] 3. AZ-05 — DONE: reset-request list + pending count apply hiddenAccountRoles(caller); a SA's forgot-password notice goes to forRole SUPER_ADMIN. Test fails on old code (ADMIN saw the SA request); 12 touch files 331 green; web unchanged
- [x] 4. INF-12 — DONE: `lib/example-secrets.ts` (sha256 of every published 32+ char example: .env.example + LOCAL_SETUP_WINDOWS.md); jwt.ts + offline-replay-token.ts FATAL in production; Deployment Check reports JWT / VERIFICATION / OFFLINE secrets + AUDIT_CHAIN_KEY (+ KEYED_FROM), reads ALLOWED_ORIGINS only (CORS_ORIGIN was read by nothing else; "will default to *" was false). 6 tests fail on old code; 29 touch files 636 green. Boot-fail on a MISSING chain key = item 19 (needs upgrade to add a key)
- [x] 5. G-06 — DONE: vite `sourcemap: false` (+ workbox); `lib/web-static-options.ts` allowedPath refuses any `.map` (app.ts uses it; `%2Emap` etc. were served before); stage-runtime `/XF *.map` on API, web AND shared dist (API maps unused: no --enable-source-maps); leak scan refuses our maps; apk-checks refuses maps in assets/public. `source-maps-not-shipped.test.ts` 13 (9 fail on old) + release-apk source test. vite build = 0 maps. ⚠ DigiLog-FilterOps.apk still has 104 maps → rebuild in item 22 (release-apk "passes every check" + "site-only" red until then)
- [x] 6. G-05 — DONE: `lib/tls-policy.ts` (TLS 1.2-1.3, ECDHE + AEAD only, honorCipherOrder) spread into app.ts httpsOptions. `tls-policy.test.ts` 15 (real https server, RSA + ECDSA certs by openssl; 8 fail on old: all 6 weak suites were accepted). Real clients OK on a throwaway server with certs/server.*: Windows curl TLS1.3, PowerShell HttpWebRequest (Server 2016 path) TLS1.2 ECDHE-RSA-AES128-GCM, OpenSSL curl. Dev API picks it up at next restart
- [x] 7. INF-08 — DONE: install.ps1 locks logs + uploads right after config (warn, never stop); upgrade.ps1 1a loop adds both; `/uploads/` images only (`uploadsStaticOptions`: jpg/jpeg/png/gif/webp; .html/.svg/.js were served before). `logs-uploads-locked.test.ts` 20 (12 fail on old); 26 touch files 451 green; tsc clean. API + tasks run as SYSTEM, tools as Admin: nothing loses access
- [x] 8. INF-09 — DONE: `Protect-DigilogCertFolder` (secure-paths.ps1): links refused, owner Admins, SYSTEM+Admins (OI)(CI)F, Users (RX) on the folder only + (R) on rootCA.pem (Start-menu tablet-cert shortcut still works, no create). issue-lan-cert.ps1 calls it BEFORE the first genrsa and again after a new rootCA.pem (covers install, upgrade via apply-addresses, cert-check task, set-certificate -UseBuiltIn). `cert-folder-lock.test.ts` 3 (real icacls, only /setowner stubbed; all 3 fail on old); 6 touch files 116 green. NB secure-paths/issue-lan-cert are LF files: grep -c  is unreliable here, count with python
- [x] 9. INJ-03 — DONE: `interpretHttpGatewayResult` returns a safe `error` (status code + pattern only) and the reply as `detail`, which only the services log gets (`smsLog.warn`); an http-gateway socket error is one sentence (SSRF-guard refusal kept); Twilio/Vonage unchanged (fixed public hosts). Tests: sms-channel + sms-http-gateway updated, + 4 route cases in notification-settings-routes (answer AND delivery-log row carry no reply); 12 fail on old; 8 files 169 green
- [x] 10. INJ-04 — DONE: `testUrl` records `INSTRUMENT_URL_TESTED` (who, address without user:pass + credential params via `recordableAddress`, success, keys) and answers ONE sentence (`TYPED_ADDRESS_FAILED`) for every far-side failure; policy refusals kept; cause to services log. Live cleaning fetch (stored address) keeps causes. Template + AUDIT_ACTIONS entry (actions 117->118, templates 182->183 — recount at docs time); page cells say 'Not read', reason once in the banner. Tests: instrument-fetch unit +3, equipment-groups e2e (+3 INJ-04, 3 rewritten), defects e2e, web page + audit-helpers; 8 fail on old; api 56 + 238 registry, web 248, shared 65, api tsc clean
- [x] 11. AZ-07 decide routes: checks before the signature. Report review/approve (`assertCanReview` /
  `assertCanApprove`), stage approve/reject (`assertCanDecide`; bulk: no signature when no item can be decided,
  `precheckBulk`), admin requests (target load + rank for UNLOCK/ENABLE/DISABLE/FORGOT_PASSWORD, `newAccountFrom` +
  `assertCanCreate` for CREATE_USER). Test `e2e/az07-decide-before-sign.test.ts` 25/25; old code 23 fail (each case
  alone). 3 tests that probed the gate with a made-up id updated. Touch: API 51 files 854 passed, web 24 files 481, tsc clean.
- [x] 12. AZ-08 SA-only pages SA-only on the API. SA-only GET: access-matrix, audit-templates,
  cleaning-profile-assignment, export-options, report-page-titles, report-signatories, pm/replacement-schedule-filters,
  pagination, export-limit, backup-format. ROLE_MANAGE GET (the Roles & Access page + its saves use it; DOCS: record
  this exception in CLAUDE.md + DECISIONS #64): roles, roles/:role, users/:userId, action-reauth. users/:userId read +
  save: hidden account 404, higher rank 403, save refuses before the signature (`assertMayConfigureUser`). Web: the
  Configuration index reads `my-modules` (the full matrix 403s for ADMIN, and its cards are default-deny). Tests:
  `e2e/az08-config-reads.test.ts` 7/7 (old code 4 fail; 3 are controls), web index test (old page 1 fail);
  static-routes.coverage updated. Touch: API 31 files 545, web config 67 files 857, both tsc clean. API_REFERENCE done.
- [x] 13. AZ-06 report copy sha256 recorded; review downloads audited. New audit action `REPORT_COPY_SAVED`
  (+ template, 'Data & Approvals'): written after every saved copy (`auditReportCopy`, lib/report-copy.ts), bound to
  the export's REPORT_GENERATED row or the review, afterValue = file, sha256, bytes, format (+ exportId/part or
  reviewId/title/status). Audit failure = file kept, error log with sha256, 503 REPORT_COPY_NOT_RECORDED; the browser
  warns "Server copy not recorded" (not "not saved"). Export copy already write-once per export+part; review copies
  stay one per download (operator, #59), each now recorded. Tests: report-copy.test 24/24 (old 2 fail), web
  report-export-log 37/37 (old 1 fail), audit-helpers 53/53. Touch: API 23 files 517, shared 27 files 456, web 16
  files 257, both tsc clean. DOCS: audit actions + templates +1 each (recount); DECISIONS #59: copy = bytes the
  browser sent, attested by its audit row.
- [x] 14. INJ-06 restores re-check the database protections. ONE rule, `modules/backup/required-schema.ts`: the drift
  guard's own `verify-migrations.required.sql` (sync test) + md5 of the 3 protection function bodies, read with
  `pg_catalog, public` first (an archive's `public.pg_trigger` view / function cannot answer; proven: the old order
  passes the hostile test). Read BEFORE the restore touches anything and AFTER the load; a protection lost in the
  restore (REFUSE_IF_LOST: audit triggers + functions, chain head, partial unique indexes, User ID indexes unless
  skipped for clashes, consistency + mirror triggers), a changed protection function body, or any extra trigger /
  rule on audit_trail / audit_chain_head = 400 RESTORE_REMOVES_PROTECTIONS; everything else = recorded on
  BACKUP_RESTORED (`schemaProtectionsChecked`, `schemaProblemsRemaining`). All three paths: in-app pg_dump (refusal
  inside the safety-dump rollback), JSON/BAK (before the audit row, whole tx rolls back), console
  `restore-database.ps1` (helper `schema-guards` runs the app's code; step 4 reads, step 7 refuses -> move-back).
  required.sql also gained the INJ-06 UNEXPECTED trigger/rule lines and accepts the reloaded spelling of
  `ahus_running_state_check` (PostgreSQL prints it differently after pg_dump/pg_restore: every restored database
  showed a false "definition differs"; found by the console proof). FOUND + FIXED: `restore-database.ps1` failure
  handler had `else` after a foreach (= a command named else) since 84d5593 (2026-10-22): every failed restore that
  moved back cleanly threw there, API left stopped + Disabled, no FAIL history line; new tree-wide PowerShell parser
  guard in windows-scripts.test (40 scripts; old code fails naming line 1141). Tests: required-schema 16/16 (real DB,
  rolled back), backup-restore-unit +6 (old code 11 fail), windows-scripts +3 (old 3 fail). Console proof on my own
  `inj06_live_perf`: archive with audit_trail_no_delete DISABLED -> refused at step 7, moved back, "exactly as it
  was before", FAIL line written; normal archive -> OK, "Database protections intact", row records []. Drift guard
  PASS twice (307). Touch: API 21 files 354, tsc clean. OPEN (report, not fixed): the pg_dump path has no audit-chain
  gate (an archive row with a live row's id replaces it). DOCS: DECISIONS #64.
- [x] 15. INJ-07 admin regexes (2026-12-11). ALL THREE parts of the finding:
  (1) regex: new `lib/admin-regex.ts` runs every administrator pattern in node:vm with a timeout (User ID 50 ms,
  SMS 100 ms; one compiled script + one context; pattern/text are context VALUES, never script source). A length
  cap alone was NOT enough (29 chars of `(a+)+` = 2 s) and neither is a shape check (`\d*` x12 has no nesting).
  `validateUserId` refuses > 50 chars first (shared `USERNAME_MAX_LENGTH`, every format) and on a timeout says
  "takes too long" + warn log; `/user-id/validate` body `maxLength: 50`. Saves check the pattern BEFORE the
  signature (D03-09): PUT /config/user-id -> 400 USER_ID_PATTERN_INVALID / _TOO_SLOW (probes of 50 chars);
  PUT /notification-settings/sms -> 400 SMS_SUCCESS_PATTERN_INVALID / _TOO_SLOW (probes of 1 KiB: 4 KiB
  refused `.*success.*`). At SEND time a slow/invalid success pattern is SKIPPED (default check decides),
  never a failure (a failure retries = duplicate SMS). User-id 400 schema gained `message` (was stripped).
  (2) reply size: `lib/read-capped.ts` `readCappedBody` (moved from instrument-fetch, behaviour unchanged there);
  SMS reads <= 64 KiB, a longer reply is judged on that part + warn log (not failed: duplicate-SMS reason).
  (3) body encoding: `{message}` encoded by Content-Type (JSON string content / form value / XML text / else
  as is), plain text byte-identical in JSON. FUNCTION replacements: a message holding `$&` used to put the
  placeholder back (real bug). `{phone}` deliberately NOT encoded (E.164-checked; %2B would break gateways).
  Web: user-id test box `maxLength=50` and shows the server's reason (was always "Validation failed").
  Only 2 non-literal `new RegExp(` sites exist in apps/api/src (grep 2026-12-11; the other 3 are code constants).
  Tests: lib/__tests__/admin-regex.test.ts (13), e2e/inj07-admin-regex.test.ts (8), + user-id-validator,
  sms-http-gateway, sms-channel, web user-id-page. Old-code proof: 21 API tests + the helper file + 2 web tests
  fail on the old code (slow inputs kept <= 27 chars so the old run finishes). Touch points: API 23 files /
  546, web 6 files / 77, shared 456; API + web tsc clean. Backups: scratchpad az03/low/inj07/*.before.
- [x] 16. AUTH-04 in-session password checks limited (2026-12-11). New `lib/session-password-guard.ts`
  `checkSessionPassword` wraps `checkUserPassword` in all FOUR in-session places (re-auth gates, /verify,
  /change-password, /offline-grant; grep found no fifth). After the Password Policy's `maxFailedAttempts`
  (3-10, default 5) wrong STORED passwords in a row (`countsTowardLock` only: a directory refusal/outage never
  counts) the SESSION is ended: row closed (`termination_reason='password_failures'`, conditional on
  isActive), new audit action SESSION_ENDED_PASSWORD_FAILURES (+template; audit actions 119->120, templates
  184->185) in the same transaction, auth cache evicted, answer 401 SESSION_ENDED_PASSWORD_FAILURES (not in
  CREDENTIAL_401_CODES, so web + tablet go back to sign-in by themselves; no web change). A Super Admin too;
  NOT a lockout (S6 unchanged). ACCOUNT_LOCKED keeps precedence for a local account that locks at the same
  count. A correct password clears the count. In memory per session id (single process; a restart resets;
  Restart is always-on signed). Burst: synchronous count after each compare + a check before it -> exactly one
  request ends the session, later ones (a correct password included) answer 'ended'. NO fifth rate limit on
  /offline-grant (operator's 'only four limits' decision; the counter covers it) -> DECISIONS. Behaviour
  change to TELL the operator: N wrong signature passwords in a row now sign a Super Admin out.
  Tests: lib/__tests__/session-password-guard.test.ts (8), e2e/auth04-session-password-limit.test.ts (7),
  web audit-helpers (+1). Old-code proof: 6 e2e + the unit file fail on old code. Touch points: 82 API files
  1455 pass + 1 PRE-EXISTING flake (replacement-schedule workflow-tasks.coverage 'a completed row is frozen':
  same-millisecond join vs completion, `settleMembers` uses <=; passes alone 2/2; NOT caused by this) ; web 8
  files 170; shared 456; API + web tsc clean. Backups: scratchpad az03/low/auth04/*.before.
- [x] 17. LOG-01 logs + SYSTEM_ERROR notice (2026-12-11). CONFIRMED live first: a refused query's value
  (`createdAt: "MARKER"`, a raw query's uuid text) was copied into `[prisma]` database/error lines.
  (a) REDACT_PATHS + `_currentPassword`, clientSecret, bindPassword, twilioAuthToken, vonageApiSecret, the SMS
  gateway url/body/headers, `x-offline-replay-token`, at top / `*.` / `*.*.` (pino supports 2 wildcards; probed).
  (b) NEW `lib/prisma-error-log.ts`: the logger's `err` serializer (ONE place, every module) prints a Prisma
  request error as class + P-code + `prisma.x.y()` + source location + argument name + database code + meta
  NAMES + real stack frames, never Prisma's text; same for an error CAUSED by one; recognised by `name` OR class.
  Initialization errors keep their text (host/account). `lib/prisma.ts` error event -> `prismaEventTextForLog`.
  (c) NEW `lib/system-error-notice.ts`: SYSTEM_ERROR e-mail/SMS = class, plain code, ROUTE pattern, request id
  ('Reference <reqId>: the server's error log has the details'); no message, no query; variable names kept
  (saved templates). The dispatch-failure warn logs `err: dispatchErr` + reqId, not err.message.
  Sample generator's fake P2002 made realistic (logs:sample shows the summary). Left as is: the 503
  database-fault `detail` (last line of a timeout / lock / connection message, no request values) and the
  dev-only slow-query params (installs run NODE_ENV=production).
  Tests: e2e/log01-log-values (9, real Prisma errors + real error handler), lib system-error-notice (11),
  logger-redaction (+19). Old-code proof: 26 fail (passes = the 2 cases that never leaked). Touch points:
  64 files 1077 pass; tsc clean. Backups: scratchpad az03/low/log01/*.before.
- [x] 18. LOG-05 directory sign-in failures audited (2026-12-11). `auth.service.ts` `recordLoginPasswordFailure`:
  LOGIN_FAILED with `reason` DIRECTORY_REFUSED / DIRECTORY_ERROR / NO_LOCAL_PASSWORD (like TABLET_ACCESS_DENIED), also
  for a LOCKED account's refused password of any kind; nothing counted (directory accounts are never locked by
  the app); answers unchanged; a wrong LOCAL password keeps its old row (no reason). Not rate-capped: bounded by
  the 100/min login limit per address, same as a Super Admin's wrong passwords today. Unknown User IDs: still
  no row (operator decision). Tests: e2e/log05-directory-login-failed (5; 4 fail on old code). Touch points:
  45 sign-in files 494 pass; tsc clean. Backup: scratchpad az03/low/log05/auth.service.ts.before.
- [x] 19. DB-09 audit chain key (2026-12-11). ONE rule `lib/hash-chain.ts` `auditChainKeyProblem` (missing, <32,
  published example, KEYED_FROM not a whole number). app.ts: production / staging REFUSE TO START (FATAL, like
  ALLOWED_ORIGINS / JWT), dev warns; placed before any route or DB work. The Deployment Check already reported it
  (INF-12). NEW `scripts/audit-chain-key.ps1` (staged by build-installer): upgrade 1a2 stops BEFORE any DB change
  on a key that is there but < 32 chars (never replaced: rows signed with it need it); upgrade 5d2, after the
  migration + with the API stopped, adds a missing key (48 random bytes) + KEYED_FROM = audit_chain_head
  last_position + 1 (fallback = the migration's own seed expression), or only KEYED_FROM when the key is there.
  NOT handled by the upgrade: a hand-copied published example key on an installed server (Setup never writes one):
  the API then refuses to start after the upgrade; the message says why. Setup NOT rebuilt (item 22).
  Tests: lib/__tests__/audit-chain-key.test.ts (20: rule, 2 REAL production start-ups, the real PS functions on
  scratch env files, upgrade step order, staging, ASCII); old code: 19/19 fail (old API started and ran until
  killed; no process left on :3987). Touch points: 48 files 820 pass; PS parser clean; tsc clean.
  Backups: scratchpad az03/low/db09/*.before.
- [x] 20. FE-05 offline grant (2026-12-11). ONE function `apps/web/src/lib/offline-replay-grant.ts`
  `clearOfflineReplayGrant` (both copies + expiry). Called on: the forced sign-out (generic 401 in api-client:
  was MISSING, the finding), logout (replaces its 4 hand-written lines), web sign-in and tablet sign-in (after a
  successful login POST: an earlier session's grant is useless to the new one, the server binds it to its session;
  it used to survive a sign-in that minted none, e.g. a forced password change). Not on a refused credential
  (REAUTH_FAILED / wrong login password). sync-engine's own expiry clear left as is (protected surface).
  Tests: lib/__tests__/offline-replay-grant.test.ts (keys = what sync-engine reads + mint writes; no other file
  removes a grant key by hand), api-client (2), use-auth (2), tablet login (1). Old code: exactly the 4 new
  behaviour/guard tests fail. Touch points: 78 files 1101 pass; web tsc -b clean.
  Backups: scratchpad az03/low/fe05/*.before.
- [x] 21. FE-06 offline ops owner (2026-12-11). ONE reader `lib/local-context.ts` `readSessionUserIdentity`: the
  session TOKEN's `sub` (sessionStorage access_token, the one api-client sends; expiry ignored on purpose: an
  offline shift outlives the 1 h token), name from the cached profile only when it is the same user. Used for the
  stamp in executeOrQueue (the ONE door to queueOperation), the badge count (use-offline) and both drain
  partitions (sync-engine, identity source swapped on 2 lines, partition logic untouched). No token / unreadable
  -> executeOrQueue REFUSES before queueOperation (OFFLINE_SIGNED_OUT: 'this step was NOT recorded. Sign in again,
  then repeat it.'), nothing queued, no optimistic cache write. Also closed: neither sign-in clears the cached
  profile, so until /me answered after an app killed without signing out, B's work was stamped A and A's held work
  drained under B's token. NOT done (operator, decided 2026-09-02 the other way): null-owner rows still drain;
  no new one can be created now. No IDB bump, no performer field sent.
  Test fixtures: `test-utils/session-token.ts` testSessionToken; page-harness's token now names its user;
  `signedInBearer()` replaces 11 'Bearer test-token' checks in 7 files; sync-engine-paths token; drying panel.
  Tests: lib/__tests__/session-user-identity.test.ts (13 incl. a source guard: only the one door queues, nobody
  reads the cached identity for ownership), use-offline (5), sync-engine (1). Old code: 18/19 new fail (the
  expired-token guard passes on both, by design). Touch points: 108 offline/filter-op files 2011 pass + the 7
  bearer files 181 pass; web tsc -b clean. jsdom 'navigation' stderr in page-harness.test is pre-existing
  (same on the old helper). Backups: scratchpad az03/low/fe06/*.before.
- [ ] 22. Touch-point tests, full suites (sharded), docs (DECISIONS #64, CHANGELOG, CLAUDE.md, audit §0), memory + REBUILD DigiLog-FilterOps.apk (scripts/build-apk.ps1) after all web edits (G-06)

# Security audit 2026-12-10: MEDIUM findings, Group 2 (operator "fix remaining medium groups also", 2026-12-10)

Operator answers 2026-12-10: G-10 keep 4 (accepted risk); G-04 part 2 "same process" (label only, accepted risk);
G-03 add 10/min; DB-06 NO cap, send big pages in pieces; DB-08 part 2 yes; DB-03 separate project later;
FE-01 + INF-04 both (one release APK, one-time reinstall per tablet). G-08 = operator's own action.
Full API + web suites run ONCE at the end (paused after group 1 of 18: 25 files / 184 tests green).

- [x] 1. G-03 public user-lookup: 10/min per address — DONE (USER_LOOKUP_RATE_LIMIT; policy test = 4 limits; e2e/g03-user-lookup-rate-limit fails on old code; stale "global 5000/min" + "20/15min" comments corrected)
- [x] 2. DB-08 part 2 gap-free chain positions: `next_audit_chain_position()` bumps the one-row `audit_chain_head` in the caller's transaction (auditLog + the column default); restores realign it; migration `20261210090000`
- [x] 3. DB-02 `audit_trail_no_truncate` trigger; verify-chain `CHAIN_START_MISSING` (keyed chain must start at AUDIT_CHAIN_KEYED_FROM) + `CHAIN_TAIL_MISSING` (trail below audit_chain_head); SQL backup script raises the counter, restore helper runs both checks
- [x] 4. AUTH-03 + DB-11 case-insensitive User IDs: `lib/username.ts` (lower(username)=lower($1), exact first, null when ambiguous) on every typed lookup (login, forgot password, admin requests, public lookup, create duplicate); unique `users_username_lower_key` + partial `users_ldap_dn_lower_key` (migration `20261210091000`, RAISE names clashes; upgrade.ps1 pre-flight stops before its backup); LDAP provisioning refuses a 2nd account (409 LDAP_ACCOUNT_EXISTS → login 401); JSON/BAK restore refuses a clashing backup up front (400 BACKUP_USER_ID_CLASH); pg_dump restore re-applies this round's guards (`backup/schema-guards.ts`). Side fix found: 6 `equals`+insensitive (unescaped ILIKE) → `in: [x]`. Tests fail on old code (auth03-username-case 9, ilike-wildcard-names 4, schema-guards 4, restore unit +2); drift guard PASS 307
- [x] 5. DB-06 audit list + debug traces: no cap; a page above 1,000 rows is read and sent in pieces of 1,000 (`lib/page-pieces.ts`; first piece + count before any byte, Prisma cursor on id after it, one row schema for both deliveries, part-way failure logged). Probe on a quiet test DB: cursor = one read for all 24 sort/direction/offset cases incl. NULL roles/users. `e2e/db06-pieced-pages` 9 tests, 2 fail on old code (one read of 2,500). Touch points 22 files green; fixed stale `list-capped-totals` (DB-05 needs AUDIT_EXPORT)
- [x] 6. INF-01/02/03 Setup: `secure-paths.ps1` refuses links at/inside a path before any icacls, makes Administrators the owner first (`Find-DigilogReparsePoint`, `$script:DigilogLockProblem`), new `Protect-DigilogProgramFolder` (outside Program Files: SYSTEM/Admins F, Users RX); install.ps1 step 0e (first install: no link, no file in config/db/certs/custom-cert, data root taken over, program folder locked), config + D:\ folders required on a first install, db\ locked after provisioning (3b); upgrade.ps1 locks config, keys, db\, program folder (warnings); set-certificate locks custom-cert itself, owner first, work folder `<time>-<8 hex>`; collect-logs says when it is not elevated. `setup-folder-locks.test.ts` 8 tests (4 run the real scripts), all fail on old code. NOT PROVEN HERE (session not elevated): the owner change and PostgreSQL as SYSTEM on a locked db\. OPEN (operator): INF-01(c) planted digilog.env takes Setup down the upgrade path (HKLM-marker fix can block a legitimate reinstall)
- [x] 7. FE-01 + INF-04: web https-only (`normalizeServerUrl` refuses http, `getApiBase` ignores http from every source, discovery https-only) + "Server: …" on the tablet login; Android: allowBackup/fullBackupContent off + data_extraction_rules, cleartext off, MIXED_CONTENT_NEVER_ALLOW, allowMixedContent false, WebView debugging off unless FMS_WEBVIEW_DEBUG=1; release signing from ~/fms-signing (key made, ACL locked; cert sha256 0c477238…), `scripts/build-apk.ps1` + `scripts/apk-checks.ps1` (checks the BUILT file), build-site-apk release + base check + same key. DigiLog-FilterOps.apk rebuilt (sha256 7717400b…, release). Tests: web 5 + release-apk 5 + site-apk 1 fail on old code. FE-01 second half (another trusted https server) OPEN = operator.
- [x] 8. Docs (DECISIONS #62, CHANGELOG, CLAUDE.md, API_REFERENCE, audit report §0)
- [x] 9. Full API suite (18 groups) then full web suite, one at a time; fix anything red — API DONE (5,717 passed, before item 10's script edits; the 8 API files touching those scripts rerun after: 128/128); full WEB suite 2026-12-11 on the final tree: 5,896 passed in 404 files, 0 failed (4 shards, 2 workers; the first try was stopped for low memory); web tsc clean
- [x] 10. "fix the open ones also" (DECISIONS #63): INF-01(c) HKLM install record (`Test-DigilogInstallRecord` = `FmsInstallRecordedFor`; Setup PrepareToInstall step 0a, upgrade.ps1 before reading the env, install.ps1 own record only; written at the end of install + every upgrade); lock helper `Set-DigilogLockedAcl` (lock path FIRST, remove stray/deny entries + read back, then /reset /T the contents; a reset-first draft reopened locked secrets for a moment, caught in review); FE-01 site APK trusts only its site (`apps/android/site-apk/network_security_config.xml`, `apk-checks.ps1 -SiteOnlyTrust` + RootCaFile/NscFile, `is-public-root.mjs` refuses a public root or one issued by it, proof via the resource table, Gradle copy deleted in finally); `build-apk.ps1` refuses leftover site settings; wipe tool (Downloads) removes the record. DevPC site APK built end to end into scratch (45f34c64…, one trust anchor). Tests fail on old code: setup-folder-locks 6 + order 1, site-apk 5+1, release-apk 2. Setup harness 179/0. NOT rebuilt: Setup.exe, dist\site-apks

# Security audit 2026-12-10: MEDIUM findings, Group 1 (operator "fix", 2026-12-10)

Report: `docs/production-readiness/2026-12-10-security-audit/00-AUDIT-REPORT.md` §3.2. One at a time; each gets a test
that fails on the old code. Nothing committed until the operator says so. Group 2 (11) waits on operator answers;
G-08 is the operator's own action.

- [x] 1. AZ-03 encoded `/%61pi/...` path skips the auth hook (carve-out also tests `routeOptions.url`; e2e/az03-encoded-path-auth + coverage test fail on old code; plugins 108/108, swagger 26/26)
- [x] 2. INJ-05 IPv4-mapped IPv6 passes the SSRF guard (node:net BlockList; also closed long-form `0:0:0:0:0:0:0:1` for LDAP/SMTP hosts; canary e2e + unit fail on old code; 27 files / 391 tests green)
- [x] 3. INJ-02 report-copy upload read before the ticket check; D: free-space floor 2 GB (`withReportCopyUpload` + `checkReportCopyTarget`, both copy routes; stalled-upload e2e answered nothing for 5 s on old code; 27 files / 512 tests green). Residual: a VALID ticket may still send 100 MB per part, buffered
- [x] 4. FE-02 e-mail / SMS settings API SUPER_ADMIN only (9 routes; templates + logs keep CONFIG_*; notification-settings e2e moved to SA, re-auth policy snapshotted/restored; FE-02 tests fail on old code; 65/65)
- [x] 5. G-04 part 1 "Identity not verified" on public admin requests — DONE: amber badge in list + row aria-label + warning note in details (unless manualEntry===true; unknown = public); admins' notification says it; web 44/44, API admin-request 56/56; tests fail on old code
- [x] 6. DB-04 — OPERATOR DECISION 2026-12-10: Super Admin may delete EVERY audit row, meta rows included (no refusal; DB-04 part 1 accepted risk). DONE: every deletion record (single, bulk, FDM replacement delete) keeps the WHOLE row (deletedRowCopy, lib/audit-redaction.ts) from the row locked in the tx (chain lock -> FOR UPDATE); deleting a deletion record keeps it whole, copy inside. 3 tests fail on old code; 13 related files 288/288
- [x] 7. DB-05 exact audit count: export holders only, statement limit kept — DONE: exactTotal=true 403 EXACT_TOTAL_EXPORT_ONLY unless SA or AUDIT_EXPORT; exact count no longer lifts the time limits (503 QUERY_TIMEOUT past 30 s); e2e/db05-audit-exact-total.test.ts fails on old code
- [x] 8. DB-07 verify-chain in windows — DONE: reads 5,000 chain positions per query (min() skips runs of deleted positions), no time-limit lift; redaction records read once, lazily. One-year copy (digilog_perf, read-only): 7,407,660 rows in 268 s, peak 323 MB, intact (was ~8 GB in one read). 2 tests fail on old code; 6 verifier files 114/114
- [x] 9. DB-08 part 1 no burnt chain position — DONE: every write that can fail now comes BEFORE its audit row (16 sites: 6 console paths, RFID track edit, audit PUT, dashboards x2, notification log/template, user groups x2, RFID assign, hierarchy delete); audit_trail edits take the chain lock first (F-24). Kept on purpose (guard allowlist): audit-row deletes x4, pipeline bypass + approval. Guard lib/__tests__/audit-row-last.test.ts + e2e/db08-refused-delete-no-chain-gap.test.ts fail on old code

# Backups to D:\FMS-backups (7 days) + a server copy of every downloaded report in D:\FMS-reports (operator 2026-12-08)

Answers: server has a local D: (this PC has none) -> fresh install stops if D: is missing / not a fixed disk; keep the
backups of the 7 most recent days (8th day's backup succeeds -> oldest day deleted); copy fails -> user still gets the
file + warning "Server copy not saved", server logs the error; fresh install.

Touchpoints:
- Backups: `scripts/backup-db.ps1` (BACKUP_DIR from digilog.env, keep newest 7 DATES, prune only after success),
  `register-backup-task.ps1` (default 7), `install.ps1` (D: check, create + lock both folders, BACKUP_DIR +
  REPORT_COPY_DIR in digilog.env, retain 7), `upgrade.ps1` (pre-upgrade dump to BACKUP_DIR; keys added only when
  missing; lock folders), `restore-database.ps1` (state, work dir, safety dump -> BACKUP_DIR), `uninstall.ps1` (message),
  `installer/DigiLog.iss` (fresh install: refuse without a local fixed D:; upgrade failure text), API
  `modules/services/windows-control.ts` (description names the real folder).
- Security: lock D:\FMS-backups + D:\FMS-reports to SYSTEM + Administrators (`Protect-DigilogPath`); the old
  `<DataRoot>\backups` was never locked (pg_dump readable by every local user) -> lock it too.
- Report copies: API `lib/report-copy.ts` (folder REPORT_COPY_DIR, server-chosen name, magic bytes, size cap, write
  once); `POST /api/audit/report-export-log` returns `exportId` (the REPORT_GENERATED row id = the ticket);
  `POST /api/audit/report-copy` (ticket: same user + session, REPORT_GENERATED, <= 15 min, format matches);
  `POST /api/report-reviews/:id/copy` (approved-review download, same read rule as GET /:id).
  Web: `requireExportReauth` returns `{ password, exportId, warn }`; `report.save(name, sig)` / `exportToExcel({ copy })`
  build ONE blob, download it and upload the same bytes; PM + Replacement schedule server .xlsx upload their blob;
  `downloadReview` uploads too. 25 export sites + request-workflow + report review.
- Tests: API e2e (ticket rules, write-once, format, size, folder missing -> 503 + error log, export-log exportId),
  web unit (save helpers upload the downloaded bytes; warning on failure; guard: every export site passes its signature),
  `windows-scripts.test.ts` (PS 5.1 rules for the changed scripts), backup retention logic run against a temp folder.
- Docs: CLAUDE.md, DEPLOY-WINDOWS.md, PHARMA_DEPLOYMENT_21CFR.md, API_REFERENCE.md, CHANGELOG.md, apps/api/DECISIONS.md.
- Build: web dist, Setup.exe (heavy, alone). Tablet exports copy only after a new APK (offer).

- [x] Backup scripts + installer
- [x] API report copy + tests (e2e/report-copy 15/15; folder path never sent to the browser)
- [x] Web report copy + tests (libs 100/100, pages 148 files / 1,999, guard 3/3)
- [ ] Full suites, typecheck, lint; [x] browser check: 5 exports in their type folders, byte-identical; folder missing -> file kept + warning; console clean
- [x] Docs + CHANGELOG + DECISIONS #59 (CLAUDE, DEPLOY-WINDOWS, RESTORE-LARGE-DATABASE, PHARMA_DEPLOYMENT, API_REFERENCE)
- [x] Setup.exe built 19:28 (sha256 5a4fdd07, unsigned) + APK 3ea39629 + FMS-Granules.apk de03849e; install-script parts dry-run on this PC (no D:) earlier

# Gateway keys + whole-step operating limits + old SOP pictures (operator 2026-12-07 "fix the open things")

- [x] Shared rule `instrument-steps.ts` (limit = whole step of the least count) + test (16); build shared
- [x] API `validateInstrument` uses it (400 before the signature) + e2e test (400, no REAUTH row); 62/62 EG tests
- [x] Web `handleSave` uses it; defaults = ch2_pressure(bar) / ch1_pressure(bar) / ch3_temp(degC); hint + placeholder; page 33/33, tsc web+api clean
- [x] Page tests updated + client refusal test; full API (436 files / 5,577) + web (402 / 5,860) suites green 2026-12-08, typecheck, lint 0 errors
- [x] Browser check on throwaway clone (fresh --mode browsercheck web build): defaults, refusal, console clean; found + fixed: dialog error out of sight (scrolls into view, role=alert)
- [x] Committed + pushed 2026-12-08 (RFID and main)
- [ ] SOP + TS-02/04/06/11 wording (keys pre-filled; FMS refuses off-step limits); CHANGELOG
- [ ] SOP pictures still showing the old browser date box: 14 found by contact sheet (u05-create-filter, u05-edit, u07-record,
  u11-deviations/pm-list/pm-new/pm-review/tasks/tasks-range, u13-audit/lifecycle/qnn/rfid, r-pm-qa) + u09-t-task (remarks
  "optional") + u12-page (removed guest request); capture scripts moved to `input[data-format]` + `typeDate` (lib/capture.js)
- [ ] Rebuild SOP, page check, guarded copy; Setup rebuild (heavy, alone); APK decision; memory; ask about commit

# SOP + OQ for the 2026-12-07 role matrix (#57) and editing approved records (#58)

Operator 2026-12-07: "update sop and oq documents". Work folder: scratchpad `oq1207b/` (BRIEF.md, role-diff.txt,
password-table.md, in/ = folder copies + in.md5, dump/, specs/, notes/). Build with `oq1206/scripts/build_role.py`.

- [x] Per-role before/after diff (install baseline 7eb9dd2 vs 2060b6d) + password table + brief with exact UI texts
- [x] Specs per document (TS-01..TS-09 step specs, TS-10 matrix cells + 7 rows), reviewed against code + brief
- [x] Build, strip lists, header borders, validate; rules check (no step-number refs, no Super Admin, no tags)
- [x] Render PDFs (Word closed), pagecheck; placed with md5 check; backups in fms-docs-source/oq-backups
- [x] SOP: privilege table + password text (#57); new section 5.17 + screenshots (#58); 153 p; copied to repo root
- [ ] APK rebuild (web changed since 764d116c)

# FCR: no acknowledge step - a request goes straight to My Tasks (operator 2026-12-05, "for fcr also same process")

Operator chose "No step: straight to My Tasks": a raised request is OPEN at once (stored status APPROVED = open),
its AHU coverage frozen at request time, cleaning appears in My Tasks, the receiving roles (`fcr-approval.approveRoles`)
are notified; the notification opens FCR -> Requests; each open item has "Clean" (reason FCR). Reject stays (reason
required; requester may reject own, as 12-03) but only before any cleaning of the request has been done or started
(409 FCR_CLEANING_STARTED). Progress counts from `decidedAt ?? requestedAt` (one helper; never write decidedBy at create).
Legacy PENDING rows (0 in any local DB; only from a restored backup) show "Open for cleaning" (old ACKNOWLEDGE path,
APPROVE_FCR) + Reject - no boot step (a restore would bypass it anyway).

- [x] API: helper for the start time; createRequest opens at once (coverage frozen + re-checked in tx); notification
      to receiving roles always; Reject on open requests + refusal when cleaning started; messages; route docs
- [x] fcr-cycle: openItemsFor / evaluate maps through the helper; FCR_TASK_REQUIRED message
- [x] Shared labels: fcr.approve node, APPROVE_FCR / REJECT_FCR labels, snapshot; config def + Role Assignments "Receiving"
- [x] Web FCR page: statuses Open / Done / Rejected (+ legacy Waiting), per-item Clean, ?tab=requests / initialTab,
      decision column, export labels; My Tasks + task card wording; tablet-access wording
- [x] Notification links: FCR_REQUESTED opens FCR -> Requests (web + tablet), per-link privileges; type labels
- [x] Reject vs start race closed (advisor): request row FOR UPDATE (Reject) / FOR SHARE (start); 2 race tests, both
      fail with the locks removed; fcr e2e + start paths + page contract 54/54 after the change
- [x] Tests: fcr e2e 19/19, related API e2e 99/99, fcr page 28/28, wrapper 14/14, notifications 46/46, card + My Tasks +
      role assignments + AHU page 87/87, shared 439/439; API + web tsc clean
- [x] Docs (CLAUDE.md, CHANGELOG, DECISIONS #53) + memory
- [ ] Full API + web suites and the browser check on the clone: waiting for the operator's OK (low RAM, one at a time)
- [ ] APK rebuild (older tablets show Acknowledge, refused on open requests) - not done; OQ / SOP wording - not done

# AHU ON/OFF: the receiver SWITCHES the AHU on the request, no "approve" (operator 2026-12-05)

Operator: "i dont need like approve, once request is received user will open that request and proceed with action".
Defaults taken (operator said "go" without answering): Reject stays (reason required); buttons "Switch ON" / "Switch OFF".
Kept: stored keys (status APPROVED, approveRoles, AHU_STATE_APPROVE, APPROVE_AHU_STATE, AHU_STATE_APPROVED notification
type), separation of duties (requester never switches own request), REFUSE / already-in-state refusals, signatures.

- [x] API: decide takes SWITCH (APPROVE kept for older APKs); new audit action AHU_STATE_REQUEST_DONE for new rows;
      messages + notifications say switched / done
- [x] Shared: audit action + template, re-auth + permission labels, snapshot
- [x] Config def + Role Assignments card: "Switch Roles"
- [x] Web + tablet page: Switch ON / Switch OFF, Waiting / Done, export labels, opens on Requests via ?tab=requests
- [x] Notification of a request opens AHU -> Requests (web notifications page + tablet notification list)
- [ ] Tests updated + AHU suites + full api / web / shared suites + browser check
- [x] Docs: CLAUDE.md, CHANGELOG, DECISIONS, plan file; memory

# SETUP 1.1.0 (rebuilt) + SERVICES PAGE (operator 2026-12-04) - clean install on a new laptop

Operator answers (2026-12-04): Setup asks the DB admin (superuser) name + password AND the app account password;
a refused company certificate = install continues on the built-in one and says why; API + Database = Restart only;
all 5 background jobs may be stopped (reason + password, audited, red warning while stopped).
Assumptions (stated to the operator): DB created as DFMS = `dfms` (PostgreSQL lower-cases names, as since 1.2.1);
version 1.1.1 (after the 1.1.0 handed out) - CORRECTED by the operator the same day: Setup and application version
stay **1.1.0** (the 31 Oct release, sha256 BC366C16, moved to dist\superseded\...-RELEASED.exe; tell the two apart by
SHA256); superadmin page, bundled Node / PostgreSQL / OpenSSL / VC++ unchanged.

Touch points
- installer/DigiLog.iss (pages, checks, finish text), installer/run-setup-script.iss (several secrets, never logged)
- scripts/install.ps1, provision-db.ps1 (superuser name, typed passwords, URL-encoding, SQL quoting),
  set-certificate.ps1 (non-interactive from Setup, .p7b, chain file), backup-db.ps1 + upgrade.ps1 (decode the URL
  password - a typed password with @ # % broke both), register-restart-tasks.ps1 + restart-fms-service.ps1 (new),
  upgrade.ps1 + uninstall.ps1 (register / remove the restart tasks), build-installer.ps1 staging list,
  lib/__tests__/windows-scripts.test.ts
- API: lib/background-jobs.ts (registry: last run / result / next run / pause, persisted in system_config
  `background-jobs`), app.ts scheduler, modules/services (list, restart, stop/start/run), Windows adapter (fixed
  allow-list, execFile, no user text in arguments)
- shared: reauth actions + ALWAYS_REAUTH_ACTIONS, audit actions + templates
- web: routes/services page, sidebar item (SUPER_ADMIN only, not a role-configurable item), main.tsx route,
  audit-helpers colours, Home module guide
- docs: CLAUDE.md counts, CHANGELOG, DECISIONS, API_REFERENCE, DEPLOY-WINDOWS, install guide (new edition)

- [x] 1 background-job registry + app.ts + tests
- [x] 2 services module (API) + Windows adapter + restart task scripts + tests
- [x] 3 shared registries (re-auth rows always-on, audit actions/templates) + count tests
- [x] 4 web Services page + sidebar + route + tests (UI checked in a browser, console clean)
- [x] 5 Setup: DB page (superuser name/password, app password), provision/install/backup/upgrade decode
  (+ digilog.env and certificate keys locked to SYSTEM + Administrators, secure-paths.ps1)
- [x] 6 Setup: certificate pages (built-in / PFX-P12 / CRT-CER-PEM + KEY / P7B, chain, root CA) + apply after health
  (+ server names page; set-certificate: DER / p7b / DER keys / -ChainFile / -ResultFile; rollback when the
  restart throws (bug); Setup warning box cut at 300 chars (bug); page rules in setup-rules.iss checked against
  install.ps1; wizard pages checked on screen from a preview build that cannot install)
- [x] 7 rehearsal on the staged payload (typed passwords with symbols; certificate formats); ISCC build 1.1.0
  (first build failed: long paths after the OneDrive move - fixed in build-installer.ps1). First rehearsal (build
  25d8eb1f, not handed out): accounts, no password in any log, staged API + sign-in, backup, live .pfx switch and a
  refused wrong-password .pfx all PASS - and it found a checker bug: a root inside the certificate file was counted
  as an intermediate and served (fixed in check-certificate.mjs, + the current root read from root-ca.pem beside
  server.crt; 2 tests). FINAL build 86C9A04A… (172,966,550 bytes) + second rehearsal on a fresh folder: 24 PASS /
  0 FAIL (section 7 scans all 5 typed secrets in 30 files after the certificate switch; control: the encoded
  DATABASE_URL password IS found in digilog.env, so the scan reads the files).
- [x] 8 full suites (API single-fork, web, shared), docs + counts, install guide, commit (no push). Suites:
  API 5527 / 2 failed (db-limits-wiring.test.ts, red since cc6c9b0 + the encoded install URL; fixed, rerun green),
  web 5818/5818, shared 439/439. Guide: 17 pages, every page checked, dist\FMS-Installation-Guide-1.1.0.* +
  Downloads\FMS-Installation-Guide-1.1.0-2026-12-04.* (the 31 Oct edition kept in dist\superseded).
- [ ] FOLLOW-UP (next build, comment only): scripts/restore-database.ps1:44 still says the cluster superuser
  password "is generated at install"; since 12-04 Setup asks for it (still stored nowhere). Not changed now so the
  handed-out exe matches the commit.
- [ ] OPERATOR, on the new laptop: a real Setup run (wizard to Install, services, firewall, restart tasks via the
  Services page, a company certificate chosen in Setup). Not verifiable on this PC.

# FIX EVERYTHING 2 (operator 2026-12-03 "fix everything" = go on the 12-02 OQ app-fix list, recommendations 1-6) - f6

Decisions taken (operator did not answer 1-6; "fix everything" read as "use your recommendations"):
D1 QA gets Filter Cleaning Analytics; D2 tablet idle logout, online only; D3 offline Wash/Dry Out approval LEFT AS IS
(SOP states it); D4 replacement upload skips duplicates; D5 own re-auth row for replacement resubmit; D6 Reviewed /
Approved By columns on PM + Replacement Schedule. STILL OPEN (operator): 12.11 backup folder/days, SOP version, menu
screenshots, DS replace row, Admin Lock section. Offline-surface items (A11 sync/grant, D2) last, one at a time.
Not touching f2's files: lib/capped-count.ts, audit/routes.ts, debug-traces/routes.ts, filter-operations.service.ts.

- [x] A1 Audit Trail by URL for Supervisor / Shift Officer: drop the read permission (data migration + baseline + seed)
- [x] A2 role codes on screen (dashboard banner, tablet home, "review by MANAGER" texts)
- [x] A3 Deviations: From/To filter the list; PDF gets Completed By
- [x] A4 Cleaning Record PDF subtitle: status label, not key
- [x] A5 second tab, same user: not "Another User is Logged In"
- [x] A6 change password page shows the max length
- [x] A7 tablet "attempts remaining" dead line
- [x] A8 RFID tag in use: name the filter
- [x] A9 Replacement Schedule: hide Approve/Reject from submitter/reviewer; Download Template only for uploaders
- [x] A10 Equipment groups: Min/Max message labels; Get Latest Values gate for create-only role
- [x] A11 tablet: completed replacement task performer; Remove RFID confirm; auto-sync "Synced"; offline grant after
      forced password change
- [x] A12 restore ends all sessions
- [x] A13 login over another user's browser session: check before LOGIN_SUCCESS
- [x] A14 dead session-conflict code
- [x] A15 dump file check "Tables 0"
- [x] A16 export formats: Manager PDF only; Retirement / Replacement List get export options
- [x] D2 (tablet idle logout, online only) - D1 / D4 / D5 (own re-auth row RESUBMIT_REPLACEMENT_ENTRY, migration 20261203140000) / D6 (Reviewed by / Approved by columns) DONE
- [x] Docs: OQ steps changed by these fixes; TS-01 12.11; Admin Lock section (TS-01 + SOP); SOP offline-approval note
      (12-03 evening: TS-01..TS-09 + SOP updated in oq_updated/Updated_02-12-2026; TS-10 untouched, operator: ignore the DS)
- [x] PDFs + page checks (render_all.ps1, after Word closes) (CHANGELOG + CLAUDE.md counts DONE 12-03)
      (12-03: all clean after trHeight fix on TS-06 6.1 / TS-08 7.2; SOP 134 pages, login figures recaptured, copied to repo root)

# FIX EVERYTHING (operator 2026-12-02, "go") - plan: tasks/FIX-EVERYTHING-2026-12-02-PLAN.md

B1 = A + E (refuse one answer > 5,000 rows on cycles/events + statement_timeout); B2 = items 1-3; B5 in.
End = commit on RFID (no push) + APK. No Setup.exe. Five workers, one file set each, test DB clones
digilog_test_db_a..e (drop at the end), heavy jobs serialised by scratchpad/fix-everything/heavy.mjs.

- [x] Probe: Prisma 6.19 timeout errors = P2010 meta.code 57014/55P03 (raw) / Unknown with PostgresError
      text (typed) -> today 400 / 500; must be 503 (a 400 drops a queued tablet replay)
- [x] Installed-APK check for B1: APKs built before 2026-10-23 ask cycles?limit=1000000 -> refused once
      > 5,000 cycles match; tell the operator (new APK fixes it)
- [x] worker server: A1 timeouts + health + pool pin, A7 503 mapping, B1 cap, F-22, F-24, F-25 boot; audit sort tie-break
- [x] worker pm-db: A4 pending map / gate, A5 indexes + debug-traces count, A6 dashboard, A14 DATE west of UTC,
      deviation sweep N+1 + manual-sweep guard; sweep OPEN half pre-reads (no P2002 noise in logs/app/error)
- [x] worker misc: A8 user bulk delete tx, A9 LDAP timeout, session sweep cache + atomic, stage-approvals
      queue GET writes, A15 AHU check in tx; asset + every console write audited in its tx; console DATE = bare day
- [x] worker web: A2 audit default range, A3 error states / tree shape / boundary, A10 FDM + approvals + exports;
      config forms never show defaults after a failed load; A14 handoff; audit export pins its end; SA dialog 'date'
- [x] worker offline: B2 (F-04 single-flight/back-off/paced fallback, F-20, desktop AHU) + B5 (30 s refresh,
      savedAt in popup); evictLruCache root fix; one offline door (executeOrQueue); retry budget; tablet My Tasks
- [x] worker lockout (operator 12-02 "lock must not unlock automatically", fixed rule): login-security removed;
      LDAP one password check, directory accounts (no local count, PASSWORD_MANAGED_BY_DIRECTORY, unlock w/o temp
      pw); users/ audits in the change's tx
- [x] A12 (lead): dev LOG_DIR -> C:\Users\hello\digilog-dev-logs (apps/api/.env, local); perf tools:
      start-perf-api -LogDir default %LOCALAPPDATA%\DigiLog-perf, profile scripts follow, restart-under-load
      in-process (no pipe hang), throwaway-pg pathToFileURL (untracked file - not committed)
- [x] A13 (lead): build-site-apk.ps1 builds via init script in %LOCALAPPDATA%\DigiLog-site-apk-build, no
      in-repo clean; guard test +1 (5/5). End-to-end run after the APK rebuild.
- [x] Merge review of worker reports; cross-owner changes applied (app.ts boot line; DB_QUERY_TIMEOUTS=off in the
      restore helper / vitest.env / perf-env; schema comment; LDAP help text)
- [x] migrate deploy (20261202090000) on digilog_db + digilog_test_db + both perf DBs; verify-migrations PASS (277)
- [ ] Follow-up (NOT this round): ~196 auditLog call sites (config saves etc.) still audit after commit - classify + fix
- [x] Serial suites: API 402/5244 (cov 95.96) -> web 399/5776 -> shared 26/436; tsc clean
- [x] D7 flood retest PASS (health max 43 ms; searches end at 5-30 s)
- [x] (rerun PASSED 12-03, see 3f056da) 100-user run NOT passed (current model aborted ~210 s, 10-17 model ~60 s; per-request cost unchanged vs 11-17;
      batch-states 11.4 MB = F-15). Rerun with OneDrive paused + Chrome closed; F-15 project for the operator
- [x] Browser checks (throwaway API :3911): A2, A3, config forms, B5 map saved, lockout, local Unlock
- [x] APK 59748ed (c8a52eed) + build-site-apk.ps1 end-to-end (FMS-DevPC cc07f0a2)
- [x] Docs: CHANGELOG, CLAUDE.md, DECISIONS #44-46, API_REFERENCE, OFFLINE_SYNC_ARCHITECTURE, package CLAUDE.mds
- [x] Commits 13fc5a8 + 8c20bc5 + 59748ed (no push); clones a..e + fms_fix_check dropped
- [x] (done 1c8c32e) Operator's admin "Lock" option (worker lockout, decided 12-02) -> own commit; then drop digilog_test_db_f; tell f6 texts

# PERFORMANCE / RELIABILITY AUDIT - delta against HEAD (operator 2026-11-17, "Standard" runtime scope)

Report only, NO code changes until the operator picks fixes. Builds on docs/production-readiness/
(10-17/10-19) and test-results/ (10-23). Report folder: docs/production-readiness/2026-11-17-delta/.
Evidence tags: MEASURED (run file) / STATIC (file:line) / CARRIED-FORWARD (re-checked at HEAD y/n) /
NEEDS-RUNTIME. Disposable DBs only (digilog_perf = 1 year, digilog_day1_perf = go-live); never
digilog_db / digilog_test_db; never superadmin on :3000; one heavy job at a time.

- [x] Perf DBs migrated to HEAD (perf +1, day1 +4; all additive)
- [x] Static: page -> API map (2 agents), backend timeouts / unbounded / N+1 / locks (1 agent) -> A/B/C
- [x] Re-check every open item of 10-17 FINAL §4 + test-results conditions at HEAD -> README §3
- [x] Single-shot timing of every page's GETs on digilog_perf (prod build :3100) -> D1
- [x] Profile instance: slow queries + EXPLAIN for the slow endpoints -> D2/D3
- [x] Load 10 / 50 / 100 + control (19 Oct build) + what-if (no /due) -> D4: 100 users FAIL at HEAD,
      PASS on 4ddd2cd and on HEAD without /api/pm-schedules/due (root cause F-01 = 43eb1a9)
- [x] Failure injection: pool flood, DB outage 60 s, DB restart, API kill, browser-faked slow/5xx -> D7
- [x] Browser: cross-page crash (F-08/F-09), empty-state-on-failure (F-07), tablet open,
      Scenario 5 rapid search + paging with a held-back stale response (PASS)
- [x] Report: docs/production-readiness/2026-11-17-delta/README.md (+ A-D); CHANGELOG; memory
- [x] OPERATOR picked F-01 first ("fix the pm due endpoint first", 2026-11-17 evening)
- [x] F-01 double read removed: settlePmVisits(preload) + countedAhuFrom; equivalence on both perf
      copies (content identical; tie order of same-date visits was already unstable at HEAD);
      410 tests / 20 files green; tsc clean; idle 294 ms vs 241 ms on 4ddd2cd; L8 100 users COMPLETED
      (p95 2.5 s vs L6 1.9 s). COMMITTED a28a425 (2026-12-01, re-run 22 files / 475 tests green), not pushed.
- [ ] F-01 rest: same-sitting L6 rerun (stopped: PC out of memory at 140 s); F-19 index migration;
      shared short snapshot = OPERATOR decision (My Tasks would lag a finished cleaning)
- [ ] F-10 pending-tasks-map: same double read (loadCountedFilters then settlePmVisits) + per-AHU loop
- [ ] NEW: My Tasks past date range at one year = 5-10 s (recentCycles has no upper bound), pre-existing.
      CAUTION: bounding recentCycles breaks PmVisitPreload's contract (it must hold EVERY completion
      since the earliest window opened; no test checks it) - pass settlePmVisits its own cycle set then.
- [ ] OPERATOR: pick the next fixes from README §5
- [ ] Not done (scope/needs admin/client HW): soaks, 500 users, pg_stat_statements, real Postgres
      service restart, replacement history at real volume (F-12), SA-only pages at runtime

# IP + SSL CHANGES: "do best plan" (operator 2026-10-31)

Goal: an IP change or a company SSL renewal costs nothing on the tablets, and our own tools never
report a false failure. Plan agreed in chat (fixes 1-6), plus a bug found while checking (0).

- [x] 0. Start menu "Apply server addresses" dies at parameter binding: `[CmdletBinding()]` + PS 5.1
      leaves $PSScriptRoot empty in param() defaults (apply-addresses.ps1:29). Broken since 10-10;
      upgrade.ps1 passes -InstallDir so upgrades worked. Fix + guard test (no $PSScriptRoot in an
      advanced script's param block). Same pattern in dev install-services-phase5.ps1.
- [x] 1. One health probe for install / upgrade / restore / apply-addresses (`scripts/health-probe.ps1`):
      127.0.0.1, no certificate check (curl.exe -sk --ssl-no-revoke; Server 2016 fallback = per-request
      callback in C#). Company-certificate sites no longer report "did NOT finish". Staged; guard test.
- [x] 2. Start menu "Change SSL certificate" (`set-certificate.ps1` + `.cmd` + `check-certificate.mjs`):
      .pfx or .crt+.key; checks key matches, chain complete (intermediates in the file), not expired,
      server use, names; switches TLS_KEY_PATH/TLS_CERT_PATH, restarts, verifies the SERVED certificate,
      rolls back automatically; -UseBuiltIn returns to the FMS certificate; log file. legacy.dll staged
      for old .pfx files. Tested against a throwaway HTTPS process, never :3000.
- [x] 3. Expiry warning: SUPER_ADMIN-only `GET /api/system-health/certificate` + dashboard banner
      (14 days); warn log at boot. No new cron job.
- [x] 4. Scheduled task "DigiLog Certificate Check" (startup + network connected): re-issues the FMS
      certificate from the SAME CA when the network range changed, restarts the API only when the file
      changed, skips a company certificate. install + upgrade register, uninstall removes. Staged.
- [x] 5. Tablet "Find server": one FMS answering with a NEW identity is offered ("Use this server"),
      never adopted automatically. Tests.
- [x] 6. build-site-apk.ps1: -ServerCert with intermediates (-untrusted), warn on an intermediate given as
      -RootCa, -CheckOnly. Tested with a generated root > intermediate > leaf chain.
- [x] Found on the way: issue-lan-cert.ps1 died mid-issue whenever a caller CAPTURED its output (OpenSSL 3
      "Certificate request self-signature ok" on stderr + 'Stop' = terminating in PS 5.1) -> Invoke-Ssl.
- [x] Tests: health-probe-address (9), windows-scripts (37), check-certificate-script (9), certificate-expiry (6),
      banner (4), server-discovery + server-config (+4); sandbox runs of set-certificate (10 scenarios incl.
      RC2 .pfx + automatic rollback), check-lan-cert (4), build-site-apk -CheckOnly (6), health probe (both paths).
      NOT run: the task's SYSTEM registration + the service-restart branch (no admin, no DigiLogAPI service here).
- [x] Build: APK 23e68262 (blank URL, same key). Self-tests 43/43 + 4/4. Suites: API 4665/0 failed; web 5209/5210
      (profile Escape race fixed, passes alone). Setup 48d30f14 built + checked, then SUPERSEDED (lacks the
      server.crt-temp-file fix found afterwards).
- [x] Setup 1.1.0 rebuilt: dist/FMS-Setup-1.1.0.exe 177,602,380 B sha256 bc366c16 (with the server.crt fix, APK 23e68262).
- [x] Docs: CHANGELOG, CLAUDE.md (TLS notes, PS 5.1 traps, scheduler line, IP-change note), memory.
- [ ] Operator: commit (offered as 2 commits: morning probe fix, then this); install the new Setup on the laptop.

# REPLACEMENT + PM: Qty follows the AHU (operator 2026-10-26, "go")

Operator rule (agreed table): match on MICRON ONLY (dimensions = info). A filter of that micron
ADDED → Qty +1 on future / pending / in-window rows; RETIRED or DELETED → Qty −1 (overdue rows too,
or they could never finish); REPLACED → no change (new filter takes the old one's place). OVERDUE
rows take no new filters (and never block them). COMPLETED rows are frozen. PM the same, by the AHU's
counted filters (no micron). A new filter counts once APPROVED.

Design: ONE membership rule, computed live (no migration, no stored Qty change):
- a filter's SLOT joins the AHU when it is created / moved in / approved (latest); a filter made by a
  replacement inherits the join time of the filter it replaced (FILTER_REPLACED links, like credit);
- an entry's members = counted slots that joined before its window closed (local midnight after the
  last day) AND before it was complete — completion = the earliest moment every member that had
  joined by then was done (replacement: credited; PM: PM-cleaned since the window opened, any filter
  of the slot). One pure function (`settleMembers`, assets/filter-slots.ts) for both.
- uploaded `qty` stays as the approved record; the API serves `currentQty`.

Touchpoints:
- [x] assets/filter-slots.ts (new): slot join times + lineage, settleMembers (pure, unit-tested)
- [x] replacement service: members per micron (counted = approved only), listSchedules, listTaskEntries
      (+ toReplaceFilterIds / memberFilterIds), listDueEntries, blocked set + single check (start-cycle),
      assertCanExecuteReplacement (other micron / joined late → 409 before signature; ALREADY_COMPLETE
      per row), executeReplacement completion, upload validation micron-only (dimensions optional)
- [x] replacement export.ts: current Qty + replaced
- [x] web replacement-schedule.tsx: Qty column, AHU filter lines only for rows the filter belongs to,
      PDF export; tablet mobile-wrapper.tsx: list + scan use toReplaceFilterIds
- [x] PM: settlePmVisits (pm-shared) → My Tasks, missed-PM gate (+ tablet cache map), deviation sweep
      open + close (close no longer stuck on a replaced / retired filter in dev.filterIds)
- [x] Tests (fail-first): overdue + new filter; overdue + retire; overdue + replace under task;
      pending + same / other micron; completed + new filter; PM completed visit + new filter;
      PM overdue + new filter; sweep closes after a member is replaced. Rewrite all-AHU tests on purpose.
- [x] tsc (api + web), web build, read-only live-data check (AHU-01 µ1 blocks 3 not 6), browser check on a
      throwaway demo-DB copy (:3911, dropped); full API + web suites — see the session report
- [x] Found on the way: start-cycle gate test fixture; P-1 flake root cause (batch-preload, Prisma findUnique batching)
- [x] APK rebuilt 2026-10-27 (sha 83be0cbf…, blank server address, same signing key) — uncommitted
- [x] Committed 2026-10-28 (operator): `43eb1a9` feature, `6169781` batch-preload, `c9f2a3f` test row, `76a5123` APK.
      0-member closed-visit rule confirmed ("Keep it").
- [x] Setup rebuilt 2026-10-28 as **1.1.0** (operator's number): `dist\FMS-Setup-1.1.0.exe`, 172,259,194 B,
      sha256 c51512f2…, unsigned, from `76a5123`, bundles APK 83be0cbf…, leak scan clean. NOT installed anywhere yet.
      An August 1.1.0 build (openssl blocker) shares the filename — never hand that one out.
- [ ] Operator: push
- [x] Docs: CLAUDE.md replacement section, CHANGELOG, stale "All-AHU-filters" comments, memory

# SUPER ADMIN — "own work not held" (operator 2026-10-24)

Operator: "remove all interlocks or anything to super admin" → chose ONLY tier 1 of 4 (AskUserQuestion):
Super Admin's OWN work is not held by the stage interlock, the AHU interlock, or a review step.
NOT chosen (unchanged): SA approving its own work (SoD stays), SA without passwords (OD-01 stays),
data-integrity refusals, SA-protecting rules (kill switch, lockout exemptions, rate limit, single session).

Rule: `isSuperAdminOwnWork(ctx)` = role SUPER_ADMIN and not an offline replay (replay is already exempt).
Every skipped gate is RECORDED: `superAdminExemptGates` on the event attributes + audit afterValue
(same pattern as `replayExemptGates`). The stage interlock is keyed on WHO ENTERED the gated stage:
an operator's held filter still needs a real approval, whoever scans it next. Call shape unchanged
for every client (bare entry into a final gated stage + checklist after; stageLookup untouched).

- [x] Stage interlock: decideStageEntry (no PENDING, INTERLOCK_ENTRY / INTERLOCK_TERMINAL recorded),
      advance / bypass / submit-checklist write the list, leave gate + submit-checklist honour the entry
      marker, current-state: no self-heal + blocksLeaving false for an SA-exempt entry
- [x] AHU interlock: assertAhuInterlockSatisfied exempts SA (recorded AHU_COMPLETION); web/tablet
      pre-flight treats INTERLOCK as POPUP for SA (warning, not a block)
- [x] Filter create / bulk upload / resubmit: APPROVED at once for SA when the workflow is on (audit FILTER_REVIEW)
- [x] PM: upload / add visit / create schedule, resubmit, edit-approved → applied + APPROVED for SA (PM_REVIEW)
- [x] Replacement schedule upload / resubmit → APPROVED for SA (REPLACEMENT_REVIEW)
- [x] Tests: e2e per gate (SA skipped + recorded; operator unchanged; SA scanning an operator's held
      filter still refused), web pre-flight test
- [x] Docs: CLAUDE.md note, CHANGELOG; full API + web suites; live check; commit
- [ ] Operator: push; rebuild Setup + APK (1.2.3 again or 1.2.4); refresh the 1.1.0 manual chapters that changed

# USER MANUALS (operator 2026-10-23) — Word + PDF, separate demo DB, all at once (no sample chapter)

Two manuals: (1) Super Admin manual; (2) one manual for ADMIN / MANAGER / QA / SHIFTOFFICER /
SUPERVISOR / OPERATOR. Every screen: real screenshot, numbered red markers placed from the DOM, a
numbered explanation table under the image, then steps. Plain language for someone new to the app.
Demo env: own DB built like a fresh 1.2.3 install + realistic data created through the app; own API
port; digilog_db untouched. Generator outside git like the install guide.

- [x] Finish installer rebuild (97b6452) — done (fe5c6364), guide regenerated
- [x] Inventory: routes, sidebar per role (baseline roleConfigs), feature toggles per role
- [x] Demo env: fms_manual_demo DB (+ snapshot fms_manual_demo_snap, reset-demo.ps1), API :3910
- [x] Demo data through the app (seed-demo.js)
- [x] Screenshot + annotation harness (lib/capture.js, lib/tablet.js, trim-images.py)
- [x] User manual (6 roles): 16 chapters, 103 figures, 111 pages, every page checked; in Downloads
- [x] Super Admin manual: capture + write (scope = every "set by the Super Admin" promise in the user manual)
- [x] Generate SA docx/pdf, check every page, copy to Downloads, memory (both as "FMS 1.1.0 - …")
- [x] Product fixes found while writing (committed 671788a 2026-10-24; still NOT in Setup 1.2.3 / APK): My Tasks future visits
      shown Overdue (pm-due-tasks.ts); Edit User showed the wrong role (users/edit.tsx); audit detail
      checksum always empty (audit/routes.ts list schema). CHANGELOG done.
      Operator decides: rebuild (1.2.3 again or 1.2.4) and commit. PDF-logo fix 5104af8 is in the same boat.

# STATUS 2026-10-23 — campaign closed (operator: "finish right now")

- [x] Release decision: **CONDITIONAL PASS** (`test-results/FINAL-RELEASE-DECISION.md`); 01–10 written; CHANGELOG through 1.2.3
- [x] Coverage gates 90×4 on API / Web / Shared; Stryker: pipeline 88.7 %, API security libs 96.6 %
- [x] Builds: `DigiLog-FilterOps.apk` (`11e36da`), `dist\FMS-Setup-1.2.3.exe` (unsigned)
- [x] 2026-10-23 operator "fix the installer defects and rebuild" (rebuild AS 1.2.3, operator choice): report 10 § 5 both fixed in `745980d` — install/upgrade run from [Code] (logged to ProgramData\DigiLog\logs, exit 10 + "Setup did not finish" on failure), password via env var (the old [Run] line wrote it into %TEMP%\Setup Log — control-tested), install-incomplete marker, version stamped at build; harness 34/34; installer rebuilt; guide regenerated
- [ ] GO-LIVE CONDITIONS (not run by operator decision): clean-machine install of 1.2.3; 100-user perf + 2–8 h soak on client hardware (plan + tooling in tests/performance); SA probe session (QA/tests/security/sa-session-probes.mjs); copy backups off the server; sign the installer
- [ ] Open decisions: Prisma 7 upgrade (3 HIGH CLI advisories); audit pg_trgm index; whether ADMIN gets back audit-templates / report-signatories / access-matrix
- [ ] Minor known: Deviations PDF date filter west of UTC; desktop offline pending-checklist vs stale-cache; FDM page split; HTTP SSRF pinning; field-ids gate
- [ ] PUSH: operator runs `! git push origin RFID`

# Coverage campaign: ≥90% lines/statements/branches/functions, API and Web separately (started 2026-10-21)

Operator pasted "MASTER PROMPT: Full Application Test Audit and 90%+ Code Coverage". Decisions 2026-10-21:
finish UI Phase 2 first (web tests after the restyle lands); install Stryker (dev-only) for mutation
testing on critical modules; parallel background agents per module, tests only — agents REPORT real
defects (failing test + root cause), production fixes are made centrally with a regression test.

Baseline (reproduced 2026-10-21 on 70adf40-era code, `QA/coverage/baseline-2026-10-21/`):
API 63.3 % lines/statements, 73.7 % branches, 76.6 % functions (34,577 lines). Web 19.7 % / 65.7 % /
42.5 % (56,075 lines). Web branch % is inflated: v8 only counts branches of LOADED files, so it will
fall as pages get rendered before it rises.

- [ ] API wave 1: pm-schedules (98.9 % lines, committed `3deaf18`) · super-admin + debug-traces + deployment-check + block-change + report-reviews (99.7 %) · backup + notification-delivery/rules/notifications (99.2 %)
  - [x] GO-LIVE BLOCKER found + fixed: fresh install had 0 asset_templates → first block impossible (`19d80f5`)
  - [x] PM defects D1–D11 fixed failing-first (`dbde772`); D2 + D4b by operator decision (`b88f754`); `/auth/me` null→{} (`85992cb`, from a sweep of every 200 schema)
  - [x] SA, backup/notif wave-1 defects fixed + committed (see below)
  - [x] Web wave 1 committed `3bcebf7`; F1–F3 `5859053`; harness `7b5bb7b`; config 1–13 `bbc09ce`; filter D4–D10 `8a2014b`
  - [x] 2026-10-22 operator decisions, each fixed failing-first: offline OFF-1..5 + WSH-IDB-1/2 (+ the "network" 4xx replay stall) `037520a` · recorded readings shown exactly `5cb0f9c` · CSV backup exact restore `08c2706` · SMS exact text `3c94263` · A-13 left as is · New Schedule ADDS a visit (D-OPS-10, cov-web-ops) · "Test setup" badge: REMOVE
  - [x] Page size: 11 list pages hard-coded / seeded their size (`1e15dee`); rule split 2026-10-22: list pages open on the FIRST configured option (`usePageSize`), report pages on `limit` = max (`useReportPageSize`; RFID Track Record had a fixed 50). Equipment Groups was one of the 11 (no operator question needed)
  - [x] API wave 2 committed: assets slice `c33cdaf` + D1–D9 `98a9abc`/`2849fef`/`a201b41` + replacement 413 `ac0498a` + fixture isolation `3d48a52`; filter-ops `c5cdcf5`; core `0c3bc94` (+ `cc3d655` untrack a stray upload, ignore apps/api/uploads/)
  - [ ] Web wave 2 commits: cov-web-shared fixes (30 items) · cov-web-ops fixes + D-OPS-10 (API + web) · cov-web-admin tests · cov-web-mobile tests · page-size guard — waiting on a clean full web run
  - [ ] Defect round 2 (each agent fixes its own findings failing-first): cov-api-filterops (4: getFilter accepts AHU ids …) · cov-api-core (19: logout w/o body, config write before check, dashboards, uploads, uuid params …) · cov-web-admin (profile Cancel submits, dashboard cards → Access Denied, cancel-shows-error class, reset-request remarks rule …) · cov-web-mobile (stale dryer duration, refused start shown as started, …, blur timer) · cov-web-ops (create() upload-role check, pm-import version/UTC, drop-zone keyboard) · cov-web-shared (config datetime preview, MMM DD padding)
  - [x] Remove the "Test setup" header badge (operator 2026-10-22) `452407a`
  - [x] A-01 regression: desktop could not complete a cycle whose last stage has a checklist — fixed `6cadccf` (shared advanceMustCarryChecklist)
  - [ ] OPERATOR DECISION 2026-10-22: "stage should be there, checklist should be there, all conditions should work, any stage anywhere and checklist also" → EVERY pipeline shape must complete (Dry In last/first/without Dry Out, single stage, checklists before/between/after/consecutive/disabled, interlock on/off). cov-api-filterops: matrix e2e (red list) → root fixes in shared + server → client half (desktop + tablet) scheduled after cov-web-admin / cov-web-mobile land
    - [x] Server + shared: matrix 99/99 `00bf4d3` (root causes A–F, complete-cycle.ts, assertEquipmentGroupMatchesCycle); desktop batches per filter `fab68fc`
    - [ ] Dry In last + checklist (readings + answers in ONE call): cov-web-admin built it IN the panel (own ChecklistDialog, per-row planFinalStageBatch, executeOrQueue widened; no opener prop needed) — adding an optional `ahuPreflight` prop (the panel path had no AHU pre-flight) → commit → panel passes to cov-web-mobile for 3b, queued-op completion logging, Android back, tablet ahuPreflight wiring
    - [ ] START checklists (tablet + desktop, same rules): dialog FIRST, nothing written; then start → submit-checklist(null) → advance; held through the missed-PM 409; batches grouped by batch-plan.ts, ONE dialog per distinct START checklist; NEVER a compound start-and-advance for such a filter (replay exemption would skip it silently); offlinePerformedAt non-decreasing
    - [ ] Offline final Dry In closes the cycle LOCALLY: dryerReadingsSubmitted written to the cache row BEFORE the recompute (helper beside rememberQueuedDryerStart); offline-cache.ts:351 applies callCompletesStageWork; panel never writes currentCycle back after a completing recompute
    - [x] Desktop half `00a7ac8` (final Dry In + checklist in one call, no-instrument Dry In, START checklists first, profile change = notice); tablet station rule `2ceed59`; offline final Dry In completes on readings + START answer kept `f81c3fa`
    - [ ] cov-web-mobile ran out of context 2026-10-22 → cov-web-mobile2 (handoff): afterStage null + START completion logging; tablet START checklists (reuse admin helpers); loader START gap (local-context ~:416); profileSyncWarning in cache; finding 5 split; later the panel (3b local close, queued completion, Android back, ahuPreflight, panel load flake)
    - [ ] cov-api-filterops: old-APK offline replay cases (plain readings at final Dry In + checklist; second start after local clear)
    - [x] cov-api-filterops: bypass into the final stage completes (6.1); SET_A/SET_B choice frozen on the approval (6.2); docs + API_REFERENCE `f745d8c`. digilog_db: 0 bypass events ever → nothing stranded
    - [ ] Load-only web flakes (pass alone): drying panel exact value; admin-requests reset creds; equipment-groups paging; FDM cycles filters; replacement-schedule paging → cov-web-shared (4) + cov-web-mobile (panel)
  - [ ] OPERATOR DECISION 2026-10-22: a block with >1 active equipment group → the operator PICKS the group in the readings dialog (web Filter Operations, Dry In panel, tablet). Today the UI silently uses the oldest (API now lists every group, `874aa96`). Live data: 1 group per block. Start after cov-web-admin / cov-web-mobile land (they are in filter-operations.tsx / mobile-operations.tsx)
- [ ] SECURITY 06 (audit-phase1-2, in progress) findings:
  - [ ] OPERATOR DECISION 2026-10-22 (OD-01): audit edit/redact/delete, Filter Data Management writes, user delete, role + permission saves (incl. per-user overrides) and the re-auth policy save ALWAYS require the password, for every user incl. SUPER_ADMIN (live policy listed SA on 2 of 84 actions; screens had no SA column). Operator ALSO: backup restore, user edit, filter/hierarchy delete + manual lifecycle change (NOT notification deletes) → sec-od01 (API + web + docs; ALWAYS_REAUTH_ACTIONS in shared drives "Always required" rows)
  - [ ] P1 redacted audit rows escape verify-chain (hash-chain.ts checks only "payloads NULL"; who/what/when rewritable by a DB actor) → cov-api-sa
  - [ ] P2 SEC-03 OPERATOR: REMOVE POST /api/notification-settings/send; test e-mail/SMS get an audit row → cov-api-sa
  - [x] SEC-07 OPERATOR: filter + replacement-schedule decisions stay policy-driven (no code change)
  - [ ] npm audit OPERATOR: upgrade server packages now (when no agent runs tests), Capacitor in code (APK later)
  - [ ] P3 fixes to schedule: SEC-08 LDAP test-connection destination check (ssrf.ts), SEC-12 OAuth2 code/state in http log, SEC-13 login 429 not in security log
  - [ ] P2 hypotheses needing the VM / a probe: no ACLs on digilog.env / keys / dumps; xlsx decompression bomb
  - [ ] SA-only dynamic probes: one script, one operator SA session at the end
- [ ] DATABASE 05 defects: D-DB-3/4/5/10/7/8 → cov-api-core; D-DB-1 drift guard + D-DB-2 identifier race → cov-api-assets; D-DB-9 cycles bind overflow (server) → cov-api-filterops, tablet limit=1000000 → cov-web-mobile2
  - [ ] D-DB-6 OPERATOR "Both": restore script + guide now (backup-restore-script agent), in-app streaming rework after
  - [ ] Perf P-1..P-7 (batch-states 17,934 queries/call at volume, audit COUNT seq scans, events COUNT, dashboard aggregates) → deliverable 07
- [ ] Offline queue: same-millisecond ops replay in random order (IDB key `op-${Date.now()}-rand`) → cov-web-mobile2, approved protected fix
- [x] API wave 1 fixes committed: SA `fc2242f`, backup/notif `419358e`, audit signature bound `b00098f`, A-05 one error handler `efa340c` (full API suite 2,427 passed / 0 failed after)
- [ ] Final docs for the waves: CHANGELOG through fab68fc `4918581` (add the client pipeline half when it lands); root CLAUDE.md PM six doors + POST /visits done `d09dd71`; Pipeline Flow section (cov-api-filterops)
- [ ] OPERATOR 2026-10-22: "after completion of testing everything build the exe and apk" -> after the fix rounds + package upgrades + full suites: rebuild prisma/seed.mjs (build-bundle.ps1), build FMS-Setup (next version) + the general APK (Capacitor upgraded); the installer is also what the VM install test (10) uses. Placeholder CA in the general APK: a dev tablet needs a site APK.
- [ ] FINAL SEQUENCE once every agent reports DONE (PC quiet): (1) server npm upgrades + Capacitor in code → full suites; (2) Stryker install + mutation runs (auth / rbac / reauth / audit chain / filter-ops gates, then wider); (3) full serial API + web coverage → 90 % thresholds; (4) perf 07 + soaks 1/4/12/24 h (operator: keep full plan); (5) 09 reliability; (6) operator SA session (probe script); (7) 10 deployment on the operator VM; (8) CHANGELOG + API_REFERENCE doc commit; FINAL-RELEASE-DECISION
- [ ] Coverage thresholds 90 % in both vitest configs + html/json reporters; CI check; exclusions documented (only non-production scripts)
- [ ] Final serial runs, coverage comparison table, `QA/COVERAGE_FINAL_REPORT.md`

# Pending-items pass (2026-10-21, operator: "complete the pending ones")

Decisions 2026-10-21: password reuse = keep strict rule (no 12-month window); dev CA out of
customer builds; PM year-end gap left; fonts + `qa_sa_01` deleted; chain-test rows already gone
(10-07 wipe); P4-01 = 10-08 live roles are correct (update the doc); P4-07 = report reviews stay SA-only.

- [x] Placeholder CA in `res/raw/rootca.pem` (key destroyed) + guard test; build-site-apk docs
- [x] Old fonts deleted; `qa_sa_01` deleted (clone); M27/M37 on digilog_db = 0 rows
- [x] Phase 4 role matrix (`QA/PHASE4_ROLE_MATRIX.md`), Phase 5 write abuse (`QA/PHASE5_WRITE_ABUSE.md`), Phase 12 coverage (API 63.3% lines, web 19.7%)
- [x] Fix P4-02 export-log gates on the export permission, not read
- [x] Fix P4-04 PM entry edit gate + `pm.upload`/`pm.resubmit` granting PM_CREATE
- [x] Fix P4-03 checklist ↔ cleaning-profile cross-unlock
- [x] Fix P4-10 role-config change takes a mandatory reason
- [x] Fix P5-01 generic instance update can un-retire via free-text status
- [x] Fix P5-02 retire/replace offline-replay payload + replayExemptGates
- [x] Fix P5-03 PrismaClientUnknownRequestError → 400; P4-09 small error codes
- [x] P4-01 doc: align ROLE-PRIVILEGES-DOC-ALIGNMENT + target matrix to 10-08 live roles
- [x] VIEWER + MAINTENANCE removed everywhere (operator 2026-10-21) — `edf0955`; live settings via 4 audited rows (chain 22956–22959)
- [x] UI Phase 2 — `7d26909` `0bb90ee` `6ca851d` `fbfd0ec`; 92-route screenshot sweep, 0 console errors
- [x] Full suites green + docs/CHANGELOG + commit `70adf40` (no push). Operator: NO rebuild of APK/installer this session

# QA campaign: exhaustive feature / workflow / abuse testing (started 2026-10-19)

Operator pasted "MASTER PROMPT 2" (14 phases, deliverables under `QA/`). Rules carried over from the
load-test campaign: disposable DBs only (`digilog_perf`, `digilog_day1_perf`, test DB for vitest), never
`digilog_db`; synthetic accounts `perf_user_*`; no test marked PASS unless executed; every number grep-backed.

- [x] 2026-10-19 per-site tablet app: `scripts/build-site-apk.ps1` builds `dist/site-apks/FMS-<site>.apk` with the site's rootCA.pem built in (refusals, restore, zip diff, server-cert verify, same signing key all proven with throwaway certs). Operator: run it with a real site's rootCA.pem + server.crt and try it on a tablet
- [x] 2026-10-19 release: APK rebuilt (`7fe4417`, sha256 a11b7eb6…), branding baseline 1.2.2, `dist/FMS-Setup-1.2.2.exe` built (sha256 048bdae4…, UNSIGNED, bundled APK = repo APK, new migration staged). Operator: push RFID, run Setup on a clean machine + as an upgrade over 1.2.1, install the APK on a tablet
- [x] Phase 1 discovery (4 read-only agents → `QA/_discovery/`): frontend inventory (7 parts deleted by an agent's cleanup, all restored, counts re-verified) · backend workflows + error codes · code smells · existing-tests map
- [x] `QA/FEATURE_INVENTORY.md` (40 feature groups, R1–R15) + `QA/TEST_STRATEGY.md` (two lanes, denylist, triage) + `QA/DEFECT_REGISTER.md` (seeded: 19 OQ bugs, 32 July mediums, 2 operator decisions)
- [x] QA clone `digilog_qa_perf` (from go-live copy) + API on :3104 (`start-perf-api.ps1 -Database digilog_qa_perf -Port 3104 -NoBuild`)
- [x] Probes: R2 session config validated (PASS; sweep overstated) · R6a PM execution race **FAIL** (QA-D001: 2–5 duplicates per 20 concurrent) · R1 stage-screen dialogs (QA-D002, code) · QA-D003 dynamic config unvalidated (code) · QA-D004 block-change race (code)
- [ ] ⚠️ `qa_sa_01` SUPER_ADMIN created on the clone by SQL; auto-mode classifier then flagged it as a permission grant → paused, NOT used. Operator to decide: keep (unblocks D003/D004 runtime probes + SA-only sweep rows) or delete
- [ ] Next: endpoint sweep over 429 ops (non-SA roles), remaining risk probes (R7, R8, R10, R11, R15, sanitizer), Playwright for QA-D002
- [ ] **"fix everything" (operator 2026-10-19)** — plan `QA/FIX_PLAN.md`. Answers: no commit until done; Cycles 30 d kept; filter approval needs a different person; offline: fix access fail-open + cache eviction only, keep offline approval skip. SA runtime testing set aside (verify in-process)
  - [x] Re-verify OQ 19 + July 32 against today's code (`QA/_discovery/reverify-open-items.md`: 14 July already fixed)
  - [x] Batch 1 server · [x] Batch 2 frontend blockers · [x] Batch 3 OQ · [x] Batch 4 UX/perf · [x] offline access + cache (helpers did web/tablet; I verified: backups restored, 16/17 new web test files fail on committed code, offline diff reviewed)
  - [x] Suites 2026-10-19: API 180 files 1,704 passed / 0 failed; web 94 files 1,031 passed / 0 failed. Rebuilt QA API: PM race 5×20 → 1 execution each; sweep clean
  - [x] CHANGELOG entry, `QA/DEFECT_REGISTER.md` (D001–D024), `QA/FINAL_QA_REPORT.md` (READY WITH CONDITIONS), CLAUDE.md sanitizer + scheduler (5 jobs) corrected
  - [x] 2026-10-19 later: M10 (SQL paging, 23/23 equivalence), M11 residual, two back arrows fixed; migration applied to digilog_db, drift guard PASS; RFID tags on digilog_db 0/38 non-canonical; web dist + APK rebuilt (APK verified, not installed — no tablet); browser pass done (stage-screen missed-PM dialog proven end to end); committed `4ddd2cd` + `e09851f` on RFID (one commit — the two days share files). Suites: API 182/1,707, web 95/1,037, shared 20/361
  - [ ] Operator: push RFID (+ merge to main), install APK + tablet pass, confirm password-reuse window removal, decide on deleting `qa_sa_01` (QA clone), `digilog_restore_perf` + 9 GB dumps
  - [ ] Not done: Phase 4 role matrix vs baseline, write-path abuse sweep with real tokens, coverage report
- [ ] Phases 2–10 test implementation + execution (safe subset on this PC), defect register, regression after each fix
- [ ] Phases 12–14: traceability, commands, `QA/FINAL_QA_REPORT.md`
- [x] Soak 30 min @100 users with NEW polling (go-live copy, :3102, 2026-10-19 10:25–10:55): 32,608 req, 3 ECONNRESET (0.009 %), p50 144 ms / p95 1.9 s / p99 3.5 s; minutes 14–27 p95 2–5 s with API CPU doubled at constant load → single Node thread is the ceiling at 100 users (07 §4, FINAL §1/§3/§4). Idle cost unchanged after; no leak. [ ] prove the GC/queueing hypothesis with `--trace-gc` or an inspector profile (not run)

# Production readiness / load testing (started 2026-10-17)

Plan + risks: `docs/production-readiness/00_PLAN_AND_RISKS.md`. Target = clone `digilog_perf` +
production-build API on :3100 (`tests/performance/start-perf-api.ps1`). Never `digilog_db`.

- [x] Clone `digilog_perf`; prod API on :3100 healthy
- [x] `postgresql.conf`: `shared_preload_libraries='pg_stat_statements'` (backup `.bak-2026-10-17-perf`) — **needs an ADMIN restart** of `postgresql-x64-18`, then `CREATE EXTENSION pg_stat_statements` in digilog_perf
- [x] Load runner (`tests/performance/api/run-load.mjs`), token cache, resource sampler
- [x] 03 endpoint inventory · 05a frontend static audit · synthetic data generator (scale 1 = one year, 10 GB in `digilog_perf`; go-live copy `digilog_day1_perf`)
- [x] Fixed from load-test evidence (CHANGELOG 2026-10-17): verify-chain false positives; audit chain-head full scan on every write; PM due overflow; last-cleaned groupBy; Cleaning Record loading every cycle id. Each proven byte-identical old vs new (`tests/performance/equivalence/`).
- [x] Scenario: web users (polls + pages, role-based personas). [x] tablet operators (cycle state machine) — 50 users @3×: 3,635 req, 0 errors, 142/123 cycles, chain intact; races answered correctly (INVALID_STATUS / CONCURRENT_DECISION / STALE_TAPE). Found + fixed tape defect (SET_DRYER_DURATION offered while gated, fix 7). [ ] bulk-operate burst, login/re-auth storm
- [x] Soak 30 min: 100 users aborted ×2 (old polling); 50 users PASS (0 err, memory plateau 2.9 GB) — doc 07
- [x] 100 users with NEW polling: 0 err, p50 54 ms, p95 570 ms (04 §8). 200 still fails on the 11 MB first-load payload
- [x] Bulk burst 10 ops × 50 tags: 2,890 items, 0 err, chain intact (04 §6). Restart under load: back in ≈4 s (08). Backup/restore of 10 GB: 4.1/6.4 min custom, 1.6/10.4 min plain; restored chain window intact (10)
- [x] Pool what-if (year copy, 100 users, connection_limit 20) — KILLED by the Claude Code memory guard at 5 GB API RSS; recorded as a finding (04 §2b), not rerun. [x] full test suites 2026-10-17 21:52: 258 files / 2,912 passed / 13 skipped / 0 failed; web 913 passed
- [x] Ramp: smoke · 25 · 50 · 100 · 200 on go-live data, before and after every fix (04). Final: 100 PASS with the new polling; 200 still fails during the ramp (11 MB first-load payload). Year copy @100: pool starvation → now 503, open decision. Spike profile and the writes scenario ran (04 §6); chain verified intact after every write run
- [x] 🔴 `GET /api/filters/batch-states`: 17,300 Prisma queries + 7 s CPU per call → **fixed** (`batch-preload.ts`, operator approved): 286 queries, 0.63 s, response byte-identical on both clones; reruns at 25/50/100/200 in 04
- [x] 503 for P2024/P2028 + sync-engine keeps ops pending on 5xx (test 4b); UV_THREADPOOL_SIZE=8 in service def
- [x] Operator-approved (20:35): tablet cache refresh 5 min, Cycles view 30 d, Approvals `?from=` (test), audit count 60 s cache; before/after 100-user run in 04 §8. Open: batch-states 11 MB payload shape; wrapper status/rfid/replace full cycle list; Cycles window 30 d vs 7 d/paging at year-two volume (11 §2)
- [x] DB: EXPLAIN on the slow queries at scale 1 (05); scale 5 extrapolated only (≈ 50 GB), not generated. `pg_stat_statements` still needs the ADMIN Postgres restart
- [x] Soak 30 min (07). 2 h / 8 h / 24 h / 72 h NOT run — condition 4 of the final report (client hardware)
- [x] Failure injection on clones: API kill under load (08). Postgres restart under load BLOCKED (needs admin)
- [x] Reports 00–12 + FINAL written (verdict READY WITH CONDITIONS)
- [ ] NOT possible here: 8/24/72 h soak, WS2022 clean offline install, real tablets/RFID, production-server numbers, Postgres restart (admin)
- [ ] Operator: commit + push (exclude `apps/web/tsconfig.tsbuildinfo`); rebuild + install the APK; drop `digilog_restore_perf` (9.2 GB) and `tests/performance/results/backups/` (9.1 GB) when no longer needed; stop the test APIs on :3100 / :3102 (`tests/performance/stop-perf-api.ps1 -Port`)

# Tablet leftovers from 10-05 (2026-10-06)

- [x] Status "Scan RFID" popup: shared `normalizeRfidScan` + case-insensitive match; 4 copies replaced
- [x] `GET /api/config/cleaning-profile-assignment/current` (no permission) + tablet reads it; e2e
- [x] Tablet polls block changes only when the role holds BLOCK_CHANGE_REQUEST / _APPROVE
- [x] Browser check: Status popup resolves `ca000c07ca000c07` → FD/AHU-02/20-00 (`.playwright-mcp/status-scan-rfid.js`)
- [x] APK rebuild (zip verified, bundle == dist) — NOT installed, no tablet attached

# Dry In as the FIRST stage: no dryer duration (2026-10-06)

Operator (2026-10-05): "duration selection is not coming in Dry In" on the CWH block, whose
profile (DRY STORAGE) begins with Dry In. The cycle entered Dry In with no duration and the
dryer phase was skipped silently (executor, server, tablet, web).

- [x] Executor: at DRY_IN with no dryer start the tape offers ONLY `SET_DRYER_DURATION` in place (`actions.ts`)
- [x] Server: entering DRY_IN needs `SET_DURATION` unless the dryer runs (guard #28, `dryer.ts` + `advance.ts`)
- [x] Server: leaving DRY_IN with the dryer never started is refused (`DRYER_DURATION_REQUIRED`), no longer a silent pass
- [x] Tablet: every start-and-advance payload for a DRY_IN start carries the duration from the queue header
- [x] Web: single + batch start payloads carry the duration; cache primed like the mid-pipeline dryer start
- [x] Core hook: a QUEUED SET_DURATION writes the dryer timing to the cache row BEFORE the tape recompute (offline Dry Out scan was going to be refused otherwise)
- [x] Tests: executor (11), server e2e (6), core hook
- [x] Existing Dry In suites green (phase2-filter-operations, bulk-operate x2, concurrent-operator, ahu-completion-gate x2) — 91 tests
- [x] Browser check: tablet + web Dry In start send `dryerAction: SET_DURATION` + header minutes (faked writes, zero rows; `.playwright-mcp/dry-in-start-*.js`); live tape of stuck CWH/AHU-02/18-00 = `SET_DRYER_DURATION→DRY_IN` only
- [x] CHANGELOG + CLAUDE.md note + memory
- [x] APK rebuild (blank `VITE_API_URL`; zip verified, bundle == dist; sha256 dee0d81e…) — NOT installed, no tablet attached

# Tablet: refused cycle start -> "No active cleaning cycle" (2026-10-01)

- [x] Root cause from the API log (start-cycle 409, advance 400 x2) + `handleEquipSubmit`
- [x] Refusal shown; start payload kept; next Submit is a START (`mobile-operations.tsx`)
- [x] `startWithPmGate` shared by the reason path and the readings-dialog path
- [x] Batch: `retryBulkStartsForMissedPm` (both /bulk-operate start paths)
- [x] First-stage check before a start, online (tablet single + cold-cache queue, web batch)
- [x] Browser-verified with faked server answers (3 scenarios, zero writes); guard test; tsc; web suite
- [x] Missed-PM question for the deferred first-stage-checklist start (`extraCycleFields`; unit-tested)
- [x] Refusal code + message on the http / error / security log lines (`lib/refusal-log.ts`)
- [x] Offline replay: a refused compound start skips the filter's dependents (`markStartRefused`)
- [x] `GET /api/config/field-ids/current` — field labels 403'd for every operator
- [x] Tested for real: tablet cycle start, tablet bulk reject + single approve, Permissions tab (SA)
- [x] Tested with faked answers: batch missed-PM retry, offline missed-PM question
- [ ] Android back button on a real device (cannot be driven from here)
- [ ] APK rebuild to carry this and the Stage Approvals change

# Tablet Stage Approvals = the web page (2026-10-01)

Operator: the tablet's Stage Approvals differed from web; wants them exactly the same.

- [x] `/m` Stage Approvals tab renders the web `StageApprovalsPage`; the tablet copy in `mobile-wrapper.tsx` deleted
- [x] Android back closes the page's dialog (`overlayBackRef`); offline notice kept
- [x] Touch sizing on the page under `pointer: coarse` (buttons 40–44px, checkboxes 24px)
- [x] Guard test `routes/mobile/__tests__/stage-approvals-single-implementation.test.ts`
- [x] Verified web vs tablet at 4 sizes; dialogs opened + cancelled; tsc + web suite
- [ ] Operator: decide the PENDING Wash Out on MUPS/RCB/SA/17-01 from the tablet (real approve / reject not exercised)
- [ ] APK rebuild to carry it (blank `VITE_API_URL`); back button on a real device

# Retirement / Replacement List View permissions (2026-10-01)

Operator: the Permissions tab had no View toggle for the Retirement List or the
Replacement List (both rode on "View Filters").

- [x] `RETIREMENT_LIST_VIEW` / `REPLACEMENT_LIST_VIEW` constants; `retirement.view` / `replacement.view` configurable (single-permission grant); snapshot + count tests (106 / 87)
- [x] Sidebar visibility + route guards on the new permissions; Replacement List tab gated; Module Guide steps
- [x] `GET /api/filters/{retirements,replacements}` accept the new permission or `ASSET_READ`
- [x] Data migration `20261001090000_list_view_permissions` (dev + test DB applied; before-snapshot saved); `default-roles.ts`
- [x] Tests: shared, web (sidebar + Permissions-tab grouping), API e2e; tsc; drift guard
- [x] Live check as MANAGER / QA / OPERATOR / ADMIN
- [x] Docs: CHANGELOG, CLAUDE (root + shared), role-matrix note, count sweep
- [ ] Operator to confirm on the Permissions tab (SUPER_ADMIN screen not screenshotted — session was live)
- [ ] OPEN (found on the way, NOT changed): `prisma/seed.ts` upsert overwrites `roles.permissions` for the 6 default roles, and `scripts/apply-schema.ps1` runs the seed on upgrade — a customer upgrade would reset ADMIN / SUPERVISOR / OPERATOR to the shipped defaults. Needs an operator decision.

# UI redesign — all screens (started 2026-10-01)

Operator ask: "update all the screens ui colors, cards, everything, fonts — more
professional". 189 screen/component files, no shared page primitives, so the work
is done from the foundation outwards. Light theme only; the 10 colour themes keep
working; web and tablet share pages, so one change covers both.

Direction ("the batch record"): paper-white surfaces, hairline borders instead of
heavy shadows, tighter corners, ONE brand hue (the active theme) for actions and
navigation, status colours reserved for status, identifiers / timestamps /
readings in a mono face. IBM Plex Sans + IBM Plex Mono, self-hosted (air-gapped).

## Phase 1 — foundation (touches ~20 files, changes every screen)
- [x] P1.1 Self-host IBM Plex Sans (400/500/600/700) + IBM Plex Mono (400/500); drop Sora / Bricolage / JetBrains Mono
- [x] P1.2 `app.css` tokens: font stacks, radius scale, shadow scale, `brand-*` / `accent-*` scales derived from the theme, `cyan-*` / `teal-*` remapped onto them (hardcoded cyan now follows the theme), focus ring, base table / form rules
- [x] P1.3 `lib/themes.ts`: primaries that fail AA contrast with white text deepened (ocean, emerald, sunset, forest)
- [x] P1.4 `components/ui/*`: button, card, badge, input, select, table, dialog, pagination, toast, message-dialog
- [x] P1.5 Shell: sidebar, header, app-layout
- [x] P1.6 Auth screens: login, contact-admin, forgot-password, change-password
- [x] P1.7 Verify: before/after screenshots (desktop 1440 + tablet 800), console clean, web tsc + vitest

## Phase 2 — page sweeps (per area, each verified by screenshot)
- [~] P2.1 Page headers: rainbow gradient icon tiles -> brand DONE (codemod1 + header pass); a shared `PageHeader` primitive is NOT built
- [ ] P2.2 Stat cards -> one `StatCard`
- [ ] P2.3 Tables: density, header style, row actions (30 raw tables)
- [ ] P2.4 Filter bars / form controls (raw inputs + selects)
- [ ] P2.5 Dashboard
- [ ] P2.6 Filter management (list, operations, status, traceability, retirement, replacement)
- [~] P2.7 Config hub + 34 config pages — colours / labels / focus done by the codemods; no per-page layout work
- [~] P2.8 Users, admin requests, audit, notifications, reports — colours / labels / focus done by the codemods; no per-page layout work
- [ ] P2.9 Tablet wrapper (`/m`) touch targets re-checked
- [ ] P2.10 Text below 11px raised (596 uses of 9-11px)

## Done outside the original list
- [x] Codemod 1 (gradients, glow shadows, ALL-CAPS labels, backdrops, 2px borders), codemod 2 (focus states), codemod 3 (decorative violet/indigo/purple -> brand). Scripts kept in the session scratchpad; rules + skip lists are described in `apps/web/CLAUDE.md` § Theme.
- [x] `components/auth-shell.tsx` — all signed-out screens incl. tablet `/m/login`, `/m/forgot-password`
- [x] Fixes: `use-rfid-guard` autofill crash; RFID Track Record 317px rows; wrapping in Cleaning Cycles + PM Schedules
- [ ] Delete the unreferenced old fonts in `apps/web/public/fonts/` (11 woff2 + `fonts.css`) — needs operator OK
- [ ] Tablet home / operations (`routes/mobile/*`) not restyled beyond the shared tokens — those files carry uncommitted 09-25 work

## Constraints
- No logic changes. Offline / sync surface is not touched.
- Semantic colours stay semantic: emerald = active/done, amber = pending, red = rejected/terminated, stage colours on Filter Operations.
- Uncommitted 09-25 work is still in the tree: Phase 1 files do not overlap it; Phase 2 does — commit before Phase 2.

---

# Stage Approvals: stage details on every request + SUPER_ADMIN edit (2026-09-05)

Operator ask: (1) SUPER_ADMIN Edit on the Stage Approvals page; (2) a Wash Out
request shows the Wash In details (done time, RO water pressure, air pressure,
cleaning reason, user) and the Wash Out done time + user; a Dry Out request
shows Dry In started time, duration, temperature, ended time, user, and the
Dry Out done time + user. Web AND tablet. Existing frozen snapshot stays.

Decisions:
- Stage details are DERIVED LIVE on the server from the cycle + `filter_events`
  (not frozen into `detailsSnapshot`): historic rows get them too, and a
  SUPER_ADMIN edit of an event shows up immediately.
- Edit = two existing dialogs, no new editor: the approval RECORD through a new
  `PUT /api/super-admin/filter-data/stage-approvals/:id`; the stage details
  (cycle + events) through the existing cycle editor + console PUTs.
- Edit is on the web page only; the tablet shows the details (read-only).

## Backend (apps/api)
- [x] B1 `stage-approvals/stage-details.ts` — pure `deriveStageDetails()` + DB `collectStageDetails()`; attached as `stageDetails` on queue / list / getById rows
- [x] B2 (15 tests) unit tests for the pure derivation (event picking rules: reject rows excluded, dryer started/ended discriminator, latest-before-request, fallbacks)
- [x] B3 `super-admin/record-edit-routes.ts` new `PUT /filter-data/stage-approvals/:id` (status, approverRole, requestedBy/At, decidedBy/At, decisionRemarks) → MANUAL_RECORD_UPDATED

## Frontend (apps/web)
- [x] F1 `lib/stage-approval.ts` — `StageDetails` type + `stageDetailGroups()` rows builder (+ test)
- [x] F2 `components/stage-approval-details.tsx` — one card for web + tablet
- [x] F3 (+ Row inline-component -> render function) `routes/stage-approvals/index.tsx` — details in the decision dialog + per-row expander; SA Edit (record dialog) + Edit stage details (cycle editor)
- [x] F4 `routes/mobile/mobile-wrapper.tsx` — details in the card expander + in the decision dialog
- [x] F5 `routes/audit/audit-helpers.ts` — `cleaning_stage_approval` record-type label

## Verify
- [x] V1 API tsc clean, 42/42 module tests (queue-supersede mock gained cycle/event/user models); web tsc clean, 827/827
- [x] V2 live `verify_stage_details.cjs` 27/27: drive a MUPS test filter DRY_IN → DRY_OUT to raise a PENDING; check `stageDetails` on queue/list for DRY_OUT and on a historic WASH_OUT row; SA PUT + ADMIN 403; edit reverted
- [x] V3 browser (Playwright; real pointer clicks went dead mid-session -> JS clicks via evaluate): web page as SA (details, both Edit paths), as non-SA (no pencils); tablet /m card + dialog
- [x] V4 docs: CHANGELOG, BACKEND_GUIDE, docs/compliance/stage-interlock.md, API docs, memory

# SUPER_ADMIN record edits on 6 user-facing pages (2026-09-05)

Operator ask (confirmed): SUPER_ADMIN-only Edit on RFID Track Record, Filters,
Admin Requests, Notifications, Retirement List, Replacement List. Edits write
through the API to the linked tables. Chain break on audit-row edits ACCEPTED.
"Update live tag too" ACCEPTED for RFID / Filter RFID changes.

## Rules applied to every edit
- backend `requireRole('SUPER_ADMIN')` + `requireDataEditReauth` (SUPER_ADMIN_DATA_EDIT) + `_changeReason` >= 5
- audit row per edit (MANUAL_RECORD_UPDATED, or AUDIT_RECORD_UPDATED meta-row FIRST when the record IS an audit row)
- reference values are dropdowns (Area/AHU/Filter/Set/Status/Event/User/type enums)

## Backend touch points (apps/api)
- [x] B1 `assets/services/identifier.service.ts` getRfidTrackRecord: rows carry `id`, `filterId`, `ahuId`, `userId`
- [x] B2 `super-admin/record-edit-routes.ts` NEW `PUT /filter-data/rfid-events/:id` — edit ASSET_IDENTIFIER_CREATED/DELETED audit row (timestamp, event, rfidNumber, filterId, user, remarks->reason), meta-audit first, live `asset_identifiers` update when the row is the tag's LATEST event
- [x] B3 `super-admin/record-edit-routes.ts` NEW `PUT /filter-data/filters/:id` — full filter edit: name/attrs/set via filterService.update, AHU move (filters.ahu_id + trigger + asset_relationships swap), lifecycle via instanceService.changeLifecycleState, RFID via identifierService create/delete, MANUAL_RECORD_UPDATED audit
- [x] B4 `super-admin/routes.ts` extend `PUT /filter-data/retirements/:id` with retiredAt / retiredBy / remarks -> FILTER_RETIRED audit row (meta-audit first, chainBroken)
- [x] B5 `super-admin/routes.ts` `PUT /data/notifications/:id` accept `createdAt`; `notifications/routes.ts` GET list returns targetUserId/forUserId/forRole/createdBy (currently stripped by the response schema)
- [x] B6 unit tests: `__tests__/rfid-event-edit.test.ts` 14/14 (payload placement + live-tag rule; the own-row rule was found by the test, fixed); shared helpers moved to `super-admin/manual-change.ts`

## Frontend touch points (apps/web)
- [x] F1 NEW `components/super-admin-record-edit.tsx` — shared dialog (fields spec, reason, own reauth dialog, chain warning) + `useIsSuperAdmin`
- [x] F2 `routes/filter-management/rfid-track-record.tsx` — SA Edit column + dialog (datetime, Event, RFID, AHU->Filter cascade, User, Remarks)
- [x] F3 `routes/filter-management/filter-list.tsx` + `filter-list/dialogs/EditFilterDialog.tsx` + `filter-list/types.ts` — SA sees Area/AHU cascade, Status, RFID, reason in the same Edit dialog; submit goes to the SA endpoint; retired rows also editable for SA
- [x] F4 `routes/admin-requests/index.tsx` — SA Edit (all columns)
- [x] F5 `routes/notifications/index.tsx` (`forUserId` is a USERNAME - picker keyed by username; full 33-value NotificationType list) — SA Edit (all columns)
- [x] F6 `routes/filter-management/retirement-list.tsx` — SA Edit (name, set, date, performer, remarks)
- [x] F7 `routes/filter-management/replacement-list.tsx` — SA Edit (old/new filter, date, performer, remarks)

## Batch 2 (same day): Cleaning Record, cycle View, Lifecycle report, Deviations, Quality Notifications
- [x] G1 `components/super-admin-cycle-edit.tsx` — cycle row + every stage event (from/to, time, performer, remarks, reading values) through the console's cycle + event PUTs, one reason, one re-auth; cycle=null for a manual status update row
- [x] G2 backend `PUT /data/deviations/:id` + `PUT /data/quality-notifications/:id` (user pickers resolve `*Name`; QNN unique -> 409); `CONSOLE_ENUM_FIELDS.deviation`; QNN list exposes `performedBy`
- [x] G3 **bug fixed**: event PUT replaced `attributes` wholesale -> now merges (the console's cycle dialog was dropping `action` / `dryerDurationMinutes` / `cleaningReasonKey`)
- [x] G4 pages: `cleaning-cycles/history.tsx` (cycle + manual rows), `timeline.tsx` (Edit record in the header), `filter-lifecycle.tsx` (inside the expanded cycle), `deviations/index.tsx`, `quality-notifications.tsx`
- [x] G5 verify: API tsc + touched tests 82/82; web tsc + 820/820; live `verify_sa_edit2.cjs` 19/21 (the 2 "fails" = the QNN row's original performer is a deleted user, which the API rightly refuses - restored by SQL); browser: SA Edit on all five surfaces, MANAGER none, real saves through the cycle editor (reading value) and the QNN dialog, Lifecycle editor opens inside the expanded cycle; nested-<button> warning found by the sweep and fixed (`PencilIcon`)
- [x] G6 docs: CHANGELOG, BACKEND_GUIDE, MODULES, API_ENDPOINTS, API_LIST
- [x] H1 Audit Trail page: SA pencil per row (not redacted / not meta rows) -> existing `PUT /api/audit/:id` (reauth UPDATE_AUDIT_RECORD, body key `reason`); generic dialog gained `reauthAction`; audit list now returns `userName`. Browser 13/13 (real save + meta row + revert; MANAGER none); meta row PUT -> 409 live

## Verify (each page: web typecheck + vitest, API typecheck + vitest, live curl, browser as SA + as ADMIN (no button, 403))
- [x] V1 API tsc clean; touched-module tests 191/191; web tsc clean; web suite 820/820 after making `useIsSuperAdmin` router-free (the admin-requests page test renders without a Router)
- [x] V2 live `verify_sa_edit.cjs`: 34/34 (403s for ADMIN, RFID remarks + tag move with `asset_identifiers` following, filter attrs + AHU move + tag with mirror/relationships/track record, lifecycle with reason rule, retirement audit-row fields, notification createdAt + enum rejection). Test edits reverted; the retirement row's performer restored by SQL (the API cannot write a NULL performer)
- [x] V3 browser (headless): SA sees Edit on all 6 pages (Filters list = `/filter-list`, block card -> Filters tab), a temp ADMIN sees none; real saves through the Notifications dialog and the Filters dialog (Area/AHU cascade preselected from the row, micron size written, reason on the audit row), both reverted. RFID <-> Filters cross-page refresh verified at the API level (track record shows the tag rows), not by a second browser tab
- [x] V4 docs: CHANGELOG, BACKEND_GUIDE, future/backend/{MODULES,API_ENDPOINTS}.md, future/overview/API_LIST.md, memory

Residue: PENDING WASH_OUT approval f1a9b925-064d-49aa-a1e8-f7625d25391a on MUPS/RCB/SA/17-01 (cycle CC-MUPS/RCB/SA/17-01-008-20260905) left for the operator's tablet check; MANUAL_RECORD_UPDATED rows with "verification:" / "browser verification" reasons on that approval and its WASH_IN event (values reverted).

# Strict audit — non-SUPER_ADMIN surface (2026-09-04)

Operator ask: complete, strict audit for bugs / broken / dead connections /
"other reviews", skipping SUPER_ADMIN role and functionality.

Rule for this audit: **nothing goes in the report unverified.** A static
finding must be reproduced live (API or browser) or it is dropped/downgraded.

## Passes

- [x] A1 — Backend route + gate inventory (381 routes; brace-matched, not windowed)
- [x] A2 — Frontend API-call inventory (301 calls, 168 distinct)
- [x] A3 — Cross-check: **0 dead connections** (15 candidates, all live-verified as artefacts)
- [x] A4 — Strict response schemas: 22 hits, all request-body or fully-read; no strip bug
- [x] B1 — Per-role API smoke: 128 reachable GETs × 6 temp users (one per role).
      **0 × 5xx.** 10 status-0 cells re-probed 3× each → all real statuses (they
      coincided with tsx-watch restarts while patching). Non-200/403 breakdown:
      19 × 400 = missing required query params (`user-lookup`, `filter-upload-template.xlsx`,
      `action-reauth/check`) + 1 × `notification-rules/:id` (see #7);
      1 × 401 = `backup/export` reauth-required by design; 42 × 404 = substituted
      id of the wrong entity type. Temp users deleted (verified 0 remaining).
- [x] B2 — Per-role browser sweep (headless Chromium, token injected into
      sessionStorage): 6 roles × every sidebar page = 63 page loads.
      **0 page errors, 0 error boundaries, 0 redirects.** Two distinct failing
      calls only (#8, #9), both fixed; re-sweep after the fixes: 63/63 clean.
- [x] C  — Re-verified the 32 open Mediums (5 out of scope: M06 M07 M50 M51 M76)
- [x] D  — Fixed confirmed bugs; the rest reported with evidence

## Findings (verified) and what was done

| # | sev | where | what | status |
|---|---|---|---|---|
| 1 | Med | `POST /api/backup/restore` catch-all | any unmatched error → 500 RESTORE_FAILED, incl. Fastify's own 406 multipart error | **fixed** (4xx passed through; verified 406 live) |
| 2 | Low | `POST /api/audit/report-export-log` | any authenticated user can write a REPORT_GENERATED audit row with caller-supplied reportType/recordCount (self-attributed) | **fixed** (reportType allow-listed; verified 400 live) |
| 3 | Low | `GET /api/admin-requests/user-lookup` (public, rate-limited) | pre-login exact employee-ID existence check returns fullName; by design for contact-admin | **fixed** (name masked; request resolves the real name server-side) |
| 4 | Info | `GET /api/replacement-schedules/{due,tasks,blocked-filters}` | ungated by design; ADMIN/QA can read replacement tasks via API though the doc gives them no Replacement List | **fixed** (VIEW or OPERATE required; ADMIN 403 live) |
| 5 | Med | `/api/filters/{events,cycles,cleaning-record,manual-status-changes}` | `page=-1` / `limit=0` reached Prisma → 500 | **fixed** (schema `minimum`; verified 400 live). Regression: the `maximum: 100` added with it 400'd the tablet cycles view (`limit=200`, clamped to 100 by the service for months) - removed same day |
| 6 | Med | AHU dashboard "Recent Activity" (M89) | queried `/api/filters/events?filterId=<AHU id>` — events are per filter, so always empty | **fixed** (`ahuId` param resolves child filters; 43 rows live, random uuid → 0) |
| 7 | Info | `GET /api/notification-rules/:id` unknown id | 400 DATA_CONSTRAINT instead of 404 (findUniqueOrThrow). No FE caller of the GET | **fixed** (404 NOT_FOUND; verified live) |
| 8 | Med | `GET /api/config/report-labels/current` | gated CONFIG_READ but read by every report page for every role → 403 + SWR error on 22 of 63 page loads | **fixed** (all-authenticated, same contract as page-titles) |
| 9 | Low | `triggerSync('app-start')` + 60 s poll | roles without ASSET_VIEW/FILTER_OPERATE (ADMIN) 403 on `/api/sync/since` at start and every poll | **fixed** (gated on the user's permissions) |

## Phase C — the 32 open Mediums, verdicts

Fixed this session: **M15** (cleaning-profiles PUT items schema), **M23**
(filter-profiles PUT constraints), **M58** (contact-admin blank Email/Department/
Role/Status rows — lookup returns username + fullName only), **M62** (DRY_OUT
badge text-amber-200 → 700), **M70** (audit search debounced 300 ms), **M88**
(cleaning-profile search server-side; was current page only), **M89** (#6),
**M90** (`filterTemplateIds` Set memoised).

Already closed on re-check: M11, M29 (400s), M32, M74, M87.

**M27 CLOSED 2026-09-04** (was 6 by then: legacy delete path now refuses a
mid-cycle filter with 409; the six stranded cycles were ended through the
audited console edit). Open, reported: **M30** (visibility rule duplicated in service +
repository + single-read), **M47** (`delete()` lacks isSystem guard; gate
ROLE_MANAGE, SA-only in practice), **M63/M79/M82** (history / pm-schedules /
admin-requests never render a fetch error), **M80** (orphan
`/pm-schedules/:entityId` route). Latent: **M55** (0 photos on disk). Out of
scope (SUPER_ADMIN): M06 M07 M50 M51 M76.

## Test evidence

- API: filter-operations + cleaning-profiles + filter-profiles + backup →
  23 files, 254 passed, 4 skipped. Config/sync/notification-rules run after #8.
- Web: 63 files, 816 passed. `tsc --noEmit` clean on both apps.
- `vite build` rebuilt after the FE edits.

## False positives caught (recorded so they are not re-raised)

- Dashboard `PUT /:id` / widget writes "ungated" — windowed grep stopped before a
  long schema; they gate on `DASHBOARD_MANAGE`. Inventory rewritten to brace-match.
- 15 "dead" FE calls — `fetch(apiUrl())` POSTs logged as GET, runtime-generated
  `/api/config/dynamic/*` + un-suffixed config paths, bare `/` root routes.
- B1 status-0 cells — my own API restarts, not server faults (re-probed clean).
- The per-role page sweep covered SIDEBAR pages only; the tablet `/m` views were
  not in it, which is how the `limit=200` regression got past. Next sweep must
  include the tablet views with the exact params they send.

## Follow-up the same day - every record cap removed (operator decision)

See the CHANGELOG entry "Every record cap removed, backend and web
(2026-09-04)" for the full removed / kept lists. Rule going forward: no
`maximum` on limit, no `Math.min(limit, N)`, no hard `take: N` on a list, no
`maxItems` on a bulk action, no `.slice(0, N)` on a rendered data list. Fetch-all
web calls use `ALL_ROWS` from `lib/page-size.ts`.

---

# Dry In: multi-select duration + temperature, auto-fetch on half time (2026-09-04)

Operator ask (confirmed 3 assumptions: edited fetched value recorded as
AUTO_OVERRIDDEN; per-filter half-time; fetch failure -> manual fallback).

- [x] A. Backend: `readingSources` on advance + bulk payloads; `source` stored per reading in the event
- [x] B. Shared hook `useDryerAutoFetch`: auto-start at half time, no Get Values, editable -> AUTO_OVERRIDDEN
- [x] C. Desktop: queue checkboxes + one DRY_IN duration dropdown; drying panel checkboxes + one temperature + change value + Submit selected (bulk)
- [x] D. Tablet: same on the scan queue and the Currently Drying panel
- [x] E. Tests (hook 14/14, web 820/820), typecheck both apps, desktop live check (source AUTO + AUTO_OVERRIDDEN in filter_events), CHANGELOG, commit
- [x] F. Tablet half-time submit - verified 2026-09-05 headless on `/m` (operator 101012, block MUPS, tags CA000BEA + CA000BD9), ONLINE and OFFLINE:
  - offline temperature: both drying rows ready from the cached state, Select all ready, one temperature, Submit (2) -> 2 SUBMIT_READINGS ops queued with `readingSources: MANUAL`; reconnect drained them in 4 s; `filter_events` hold `source: MANUAL`, `dryer_readings_submitted = true`.
  - offline duration: 2 tags scanned offline, one 5-min duration, Submit Selected (2) -> 2 SET_DURATION ops queued, Currently Drying counted down from the cache; half time reached offline -> one temperature -> 2 more ops; 4 ops synced on reconnect; `dryer_started_at` anchored to the offline time (10:23), not the sync time (10:26).
  - no fetch offline by design (`isAuto` requires `online`); the manual dropdown is used. No code change was needed.
  - harness note: an injected token skips the login page, so the offline-replay grant must be minted by hand (`POST /api/auth/offline-grant`) or sync stalls on "waiting on re-authentication" - that is the harness, not the app.
  - the physical tap on a real tablet is still the operator's.

## 2026-09-24 — Strict whole-application audit (audit log)

Five sub-audits + page sweep + npm audit; ~45 findings verified and fixed in the
working tree (uncommitted at time of writing — see CHANGELOG "Strict
whole-application audit"). Docs touched: CHANGELOG, CLAUDE.md (lib count 39→45,
audit actions 97→98, Important Notes), memory `project_strict_audit_2026_09_24`.
Live data changed through the API: 4 audit rows redacted (plaintext password),
`PROCESS_RESET_REQUEST` + 4 PM re-auth rows set. Open: grant-header ≠ proof of
offline (design), non-SA backup restore, 2 orphan FILTER parents, AHU soft-delete
orphans, bulk tapeVersion optional, offline timestamp floors.

## 2026-09-25 — Close the items the 09-24 audit left open

Operator: "fix the open items one by one". Order = code first, then live data,
then dependencies. Destructive data steps (chain test rows, 174 gaps) need
explicit operator confirmation before they run.

- [x] 1 Offline-grant header ≠ proof of offline — replay calls must carry
      `offlinePerformedAt` + `clientOpId`; every gate a replay skips is recorded
      on the event + audit row (`replayExemptGates`) so an inspector can see it.
      Retroactive PENDING approvals at replay = follow-up needing the operator.
- [x] 2 A-F4 `PUT /api/assets/instances/:id` on a FILTER: parent must be an
      active AHU; attributes go through the filter master-data validator.
      Repair the 2 live rows (L8/AHU-89/SA/00-00 parent NULL, Pre-Filter-21 →
      inactive AHU "PC").
- [x] 3 A-F7 AHU/Block soft-delete orphans — consumers ignore inactive AHUs
      (PM due tasks, replacement tasks); equipment groups deactivated in the tx.
- [x] 4 C-F10 offline timestamp per-event floor (≥ latest event in the cycle).
- [x] 5 C-F11 bulk `tapeVersion` required for cycle-bound kinds.
- [x] 6 web F3 approval gate on scan surfaces (tablet + web ops).
- [x] 7 web F6 `use-offline.ts` cache refresh for the `-with-checklist` kinds.
- [x] 8 compliance F2 e-signature row ↔ signed row: `signature_audit_id` column,
      stamped from the REAUTH_SUCCESS row via AsyncLocalStorage; in the checksum.
- [x] 9 compliance F5 restore must never destroy post-backup audit rows —
      live rows absent from the backup are re-inserted after the load (JSON/BAK
      and pg_dump paths).
- [x] 10 filter-ops F15 terminate replay dedup before `assertCycleActive`;
      F8 lifecycle-state audit inside its tx.
- [x] 11 Stranded tags: retire() KEEPS the tag (2026-07-15 invariant kept); re-assignment
      releases a tag held by a retired/deactivated filter, audited. The 12 live ones released
      through `DELETE /api/assets/identifiers/:id`.
- [x] 12 Phantom roles PROJECT_LEADER / VIEWER stripped from action-reauth.
- [x] 13 Live data: orphan IN_PROGRESS cycle 0c71d6e8 (filter hard-deleted);
      12 deleted performers restored as DISABLED users (old ids, audited);
      12 stranded tags released; unique index on active names (migration).
- [ ] 14 Chain test rows (141) + 174 gaps — OPERATOR DECISION before any delete (asked 2026-09-25, still open).
- [x] 15 npm: uuid pinned ^11.1.1 via root override (exceljs advisory gone), esbuild 0.27.7;
      7 advisories remain, ALL major bumps (prisma 7, vitest 5, esbuild 0.28 blocked by tsx ~0.27) — reported.
- [x] 16 Tests + tsc + docs + memory. NOT committed — operator did not ask.

### Audit log (2026-09-25)
Items 1–13 closed; see CHANGELOG "Strict-audit follow-up". Extra defect found
and fixed on the way: offline replay never applied the tablet's missed-PM
write-offs. Live data changed through audited endpoints only (12 tag releases,
1 filter re-parented, 1 filter soft-deleted, 1 orphan cycle terminated, 12
disabled user rows restored under their original ids, re-auth policy
de-phantomed). Two migrations, both additive; drift guard PASS. Tests updated
where they asserted the old behaviour (audit insert shape, AHU gate return
value, replay payload fields, bulk tapeVersion, delete-tx mock).

## FCR acknowledge rework (2026-12-03)
- [x] Acknowledge instead of approve; requester may acknowledge own request (API, web, tablet, audit `FCR_ACKNOWLEDGED`)
- [x] Requests list opens on All; Acknowledged + Cleaning columns
- [x] Operator + Shift Officer request and acknowledge (migration 20261203160000 + install baseline)
- [x] OQ / SOP wording (see scratchpad doc_changes.md): TS-06 / TS-08 acknowledge sections, SOP 5.15 + privilege rows
- [x] Full web suite re-run: 400 / 400 files, 5803 tests (before commit 95b5247); APK eb7c0c8
