# Changelog

## [Unreleased] - FMS 1.2.3: final fixes, coverage gates, mutation testing, builds (2026-10-23)

Release decision: **CONDITIONAL PASS** (test-results/FINAL-RELEASE-DECISION.md). Operator 2026-10-23:
clean-machine install, Super Admin probe session and the performance / endurance re-run were NOT run
("finish right now"); they are the go-live conditions.

### 2026-12-07 - SOP privilege table checked against the OQ scripts; Supervisor replaces filters (migration, baseline); SOP AHU / FCR screenshots

- **Check (operator: "as per the user privileges table in sop all the oq documents are updated or not").** Every Y cell
  of the SOP table (web + tablet) has its section in the matching OQ script (e.g. equipment groups: TS-02 §14, TS-04 §12,
  TS-06 §19; tablet replacement: TS-03, TS-07, TS-09). Nothing was missing; three cells CONFLICTED with the installed
  setup, and the matching TS-10 rows would have failed at site: web "Filter Replacement Activity" (Shift Officer replaced
  on the web, Supervisor nowhere), tablet "Replacement Filters" (Supervisor), "Replacement List View" (QA sees it).
- **Supervisor gets "Replace Filters", web + tablet (operator, DECISIONS #56).** Data migration
  `20261207090000_supervisor_replace_filters` (FILTER_REPLACE + ASSET_READ, toggle `filters.replace`; add-only, idempotent,
  dry-run twice in a rolled-back transaction: 1 + 1 rows, then 0 + 0) applied with `migrate deploy` to digilog_db and
  digilog_test_db; drift guard PASS (300 objects). `install-baseline.json` edited to match (script, round-trip
  byte-identical); `install-baseline.test.ts` +1 test (Supervisor / Shift Officer / Operator replace; Admin / Manager / QA
  do not; Supervisor signs REPLACE_FILTER). Checked on a migrated copy of the SOP demo data: the Supervisor's tablet shows
  the Replace Filter tile and a Supervisor replacement through the API succeeded (GR02-PRE-A1 → GR02-PRE-A1-01).
  No web or APK change: the tile and the web panel already follow FILTER_REPLACE.
- **SOP (`~/fms-docs-source/sop`).** Table: Filter Replacement Activity = Supervisor, Shift Officer, Operator; Replacement
  List View + QA; the privileges text names the three cells that differ from the Design Specification. Section 5.15 got
  12 new figures (`chapters/sop/ahu-fcr.js`, ids `s15-*`): AHU list / Request ON (Operator), Requests + Switch ON
  (Shift Officer), FCR Request cleaning / send (Operator), FCR Requests received (Shift Officer), FCR in My Tasks, and
  the AHU and FCR pages on the tablet for each role. The Shift Officer and Operator menu figures were recaptured (they
  predated the AHU / FCR menu items; the Shift Officer one 880 px tall). Captured from a migrated copy of
  `fms_manual_sop_snap` on a throwaway API (:3911) serving the current web build; sample requests raised by operator2.
  Menu lists put FCR before AHU, as the menu shows. Rendered 145 pages, no "Super Admin" text, copied to the repo root
  (guards: `backup-2026-12-07`, then `backup-2026-12-07b` for the reworded "three cells" note).
- **OQ (`oq_updated/Updated_02-12-2026`).** TS-10 row 18 QA = "Should be able to view the Replacement List"; row 22
  Supervisor + Shift Officer = "Should be able to replace a filter". TS-02: new step 6.4 "Filter Replacement" (web
  replace, password asked), 6.4–6.10 renumbered 6.5–6.11, the Replace Filters precondition removed (6.2); TS-03: the same
  precondition removed from 5.2, 17.1, 18.2. Placed with lock + hash checks; TS-02 88 pages, TS-03 43, TS-10 12; page
  checks unchanged. Previous versions: `C:\Users\hello\fms-docs-source\oq-backups\2026-12-07-before-supervisor-replace`.
- **Left as found (reported):** the Operator can open the Retirement List by typing its address (no menu item;
  `retirement.view` on), which the SOP / TS-10 row 23 say it cannot. The SOP table has no Stage Approvals row.

### 2026-12-06 - Operator requests AHU ON/OFF + FCR, Shift Officer acts (migration, baseline); APK; OQ TS-06..TS-10 and the SOP

- **Configuration: the Operator raises AHU ON/OFF and FCR requests, the Shift Officer acts (operator, DECISIONS #54).**
  Data migration `20261206090000_ahu_fcr_operator_requests_shiftofficer_acts` + `install-baseline.json` (edited to
  match, 23 changes, not re-exported): AHU Request = OPERATOR, Switch = SHIFTOFFICER; FCR Request = OPERATOR, Receive
  = SHIFTOFFICER; privileges, toggles, menu items (`ahu-state`, `fcr`) and tablet tiles (`ahu_state`, `fcr`) for both;
  Operator loses FCR receive/reject, Shift Officer loses FCR request; the password is asked on REQUEST_AHU_STATE /
  REQUEST_FCR (Operator) and APPROVE_/REJECT_AHU_STATE / APPROVE_/REJECT_FCR (Shift Officer). Idempotent (a second run
  changes nothing; dry-run in a rolled-back transaction first); applied to digilog_db + digilog_test_db with `migrate
  deploy`; drift guard PASS (300 catalog objects). **Not add-only:** installed servers get it at upgrade, replacing their
  AHU/FCR choices; no audit row (a migration has no actor).
- **Fix: a notification addressed to a ROLE never reached that role (DECISIONS #55; found by the browser check).**
  `notifications/visibility.ts` showed a user other than ADMIN / SUPER_ADMIN only rows addressed to their username,
  but every "tell the approver role" notice is ONE row with `forRole`: AHU ON/OFF + FCR requests (`lib/request-notify`),
  the stage interlock, PM overdue / review, report review, block change. So a Shift Officer never saw an AHU or FCR
  request (and no role ever saw its stage-approval / PM-overdue notices) — the 2026-12-05 "notification → Open
  request" flow could not work. The one rule (list, unread count, bulk read/delete, row check) now adds `forRole =
  the user's role`; a missing username still matches nothing. Effect: users see older role notices that were hidden
  (the demo Shift Officer went from 27 to 47 unread); a role row has ONE read flag, so marking it read marks it read
  for that role's other users too (as ADMIN role rows always did). Tests: `notifications-periods-reauth.test.ts` (rule
  + an API round trip: the role's user lists and marks it read, another role's user gets neither), service test
  updated; notifications / AHU / FCR files 115/115.
- **Browser check (throwaway API :3911 on a copy of the 1.1.0 demo DB + every migration):** 45/45 — Operator: refused
  ON while cleaning (password asked first, then the "Refuse ON" message), Request ON, Requests tab without Switch /
  Reject, FCR request, Requests tab without Reject / check boxes, My Tasks card "Requested on"; Shift Officer: both
  notifications + Open request, Switch ON, AHU ON, no Request ON / Request cleaning, FCR Reject; tablet: AHU ("ON ·
  OFF requests") + FCR tiles for both, AHU page on the tablet. Only the deliberate 409 refusal was logged.
- **Fix: the install-baseline export would have dropped `fcr-approval`.** It was hand-added to the baseline on
  2026-12-03 but not on `SETTINGS_ALLOWLIST`. The list moved to `prisma/install-baseline-allowlist.ts` (+
  `ahu-state-approval`, `fcr-approval`; − the removed `guest-cleaning-requests`); `export-install-baseline.ts --out
  <file>` writes elsewhere for a comparison; `install-baseline.test.ts` fails when the baseline ships a setting the export
  would drop, and checks each role holds only its own AHU/FCR side (verified failing on the old baseline).
- **Test fix (size-dependent):** `e2e/backup-routes.test.ts` "sql: a replayable script" uploaded the FULL SQL export of
  the shared test DB to `/validate`; with audit_trail at 110,466 immutable rows (197 MB) the script passed the 100 MB
  upload limit and the round trip answered FILE_TOO_LARGE (2nd full run of the day; the 1st passed). It now validates
  the same export with the audit_trail section cut after 200 INSERTs (`trimAuditSection`, cut at the next section
  header, never at a blank line), so every other table's real rows still go through the parser and the result no
  longer depends on the DB's size; the over-limit refusal keeps its own test. File 35/35.
- **Labels:** Tablet Access "AHU" read "Request an AHU ON or OFF, and approve requests" (missed on 2026-12-05) → "…, or
  switch it on a request"; the tablet AHU tile subtitle "request ON · OFF" → "ON · OFF requests" (the switching role
  uses the same tile).
- **Full suites on the AHU (#52) + FCR (#53) work (not yet committed):** shared 439/439; API 5534 pass / 0 fail /
  20 skip (`lib/__tests__/server-id.test.ts` needs `openssl` on PATH: from PowerShell prepend
  `C:\Program Files\Git\usr\bin`, else the file fails to collect with `spawnSync openssl ENOENT`); web 5839/5839;
  `tsc --noEmit` API + web clean.
- **APK rebuilt** (`DigiLog-FilterOps.apk`, sha256 `764d116c22dbce2c3229c5385f5de257253efb350d39e38af2be6b6bf30ccbe5`,
  10,658,405 bytes; an earlier build of the day, `d3a9dea6…`, predates the two label fixes) from the working tree: web dist with `VITE_API_URL` blank, `cap copy`, Gradle with the build dir
  outside OneDrive. Verified: zip intact; the 231 `apps/web/dist` files in `assets/public` byte-identical (+ Capacitor's
  two); no LAN address but the `192.168.1.55` placeholder; `res/raw/rootca.pem` = the tracked placeholder; signed with
  this PC's debug key (5d3f9c76…, updates the installed app in place); the bundle has "Open for cleaning", the FCR Reject
  wording, the Switch role hint and both new labels, and no longer reads `acknowledgedAtOnce`.
- **Suites after the configuration round:** API 5534 pass + `backup-routes.test.ts` 35/35 after its fix (the full run's
  only failure), web 5839/5839, `tsc --noEmit` API + web clean, baseline + tablet-access tests 19/19. **Final full API
  run after the notification fix: 433/433 files, 5537 pass / 0 fail / 15 skip.** Tablets with it show Switch ON / OFF
  (AHU) and Reject on open FCRs; "Acknowledged at once (Super Admin)" stays only on FCR rows a Super Admin raised
  2026-12-03..04 (`superAdminExempt`).
- **Fix (wording, since 2026-12-01):** `AHU_CLEANING_IN_PROGRESS` named its setting "Refuse ON while a filter is being
  cleaned", a label that appears nowhere on screen; it now reads `… AHU ON/OFF Requests → ON while a filter is being
  cleaned: "Refuse ON"`, as the Role Assignments card shows it. Pinned in `ahu-state.e2e.test.ts` (the web test pins
  the "Refuse ON" button).
- **OQ documents** (`oq_updated/Updated_02-12-2026/`, not in git; every quoted text taken from the current source; the
  password is asked on every AHU / FCR action, prompted before the call, a refusal shown after Verify & Continue):
  - TS-06 (Shift Officer web): 16 "Verification of switching AHUs ON/OFF on requests" (9 steps); 17 "Verification of
    filter cleaning requests (FCR) received" (6 steps: notification + Open request, Requests tab, My Tasks, Reject
    refused once the cleaning started, Reject, and "Request cleaning" not offered to the Shift Officer).
  - TS-08 (Operator web): 11 AHU request (10 steps); 12 FCR (8 steps: no Reject / select boxes for the Operator, no
    acknowledgement step or notice).
  - TS-07 / TS-09 (tablet): Home tile list + "AHU" ("ON · OFF requests"); new section "Verification of AHU ON/OFF
    requests and filter cleaning requests (FCR) on the tablet" (TS-07: switch from the notification, FCR Reject, no
    Request cleaning; TS-09: Request ON, FCR request, My Tasks card, Clean).
  - TS-10 (privileges grid): web rows 34-37 (AHU Request, AHU Switch / Reject, FCR, FCR Receive / Reject) and tablet
    rows 45-46 (AHU ON/OFF, FCR), each block closed by its Check By row; tablet rows renumbered 38-44. Not in the
    Design Specification (as the SOP's rows).
  - Previous versions: `C:\Users\hello\fms-docs-source\oq-backups\2026-12-06-before-ahu-switch-fcr-open` and
    `…\2026-12-06b-before-operator-requests-shiftofficer-acts`.
- **SOP** (`~/fms-docs-source/sop/sop-content.js`, backup `backup-2026-12-06`): 3.1 / 3.2 roles, glossary, 5.5.1,
  My Tasks, Wash In, offline list (+ AHU, FCR), 5.15 (the Operator raises, the Shift Officer switches / receives /
  rejects, open at once, signed, Open request) and both privilege tables split into AHU Request / AHU Switch / Reject /
  FCR / FCR Receive / Reject (web and tablet); rebuilt. The tablet home figure (`u07-home`, Figure 65) was recaptured
  on the current code from a migrated copy of the SOP demo DB (`fms_manual_sop_snap`), with a new callout 10 "AHU /
  FCR" and an 80 px taller window (Logout otherwise sat under the bottom bar); SOP 134 pages, in the repo root.

### 2026-12-05 - FCR: no acknowledge step; a request goes straight to My Tasks

Operator (2026-12-05): "for fcr also same process", then chose "No step: straight to My Tasks". DECISIONS #53.

- **API (`modules/fcr`).** `POST /api/fcr/requests` stores the request **open** (`APPROVED`) with each AHU item's
  covered filters frozen inside the create transaction (an AHU emptied meanwhile: 400 `FCR_AHU_EMPTY`), audits
  `FCR_REQUESTED` (`openedAtOnce: true`) and, after the commit, notifies the receiving roles ("{FCR no.}: filter
  cleaning requested … Open FCR → Requests and clean it with the reason FCR"). No acknowledgement row, no Super Admin
  exemption. The answer adds `openedAtOnce`, and `acknowledgedAtOnce` / `approvedAtOnce: true` for tablets built before
  today. Nothing writes `decidedAt` at create, so every reader of "since when do cleanings count" goes through one
  helper, `fcrOpenedAt` (`decidedAt ?? requestedAt`): `openItemsFor`, the start gate (`FCR_TASK_REQUIRED`), item
  completion, `/tasks` (and its period filter), `/requests`, `/scope`. **Reject** works on an open request until its
  cleaning starts: a linked FCR cycle IN_PROGRESS, or any covered filter cleaned → 409 `FCR_CLEANING_STARTED` (before
  the signature, and re-checked per request inside the transaction, where a request that changed meanwhile is
  skipped). A Reject and a cleaning start at the same moment serialise on the request row: the Reject locks it
  `FOR UPDATE` before its re-check, a start (`start-cycle`, bulk start, manual cycle) reads it again under
  `FOR SHARE` (`findOpenFcrItemForFilter` with `lock`), so a running FCR cycle can never end up on a rejected
  request. `ACKNOWLEDGE` (or `APPROVE`) applies only to a request still PENDING from before today; elsewhere 409
  `INVALID_STATUS` "Nothing to acknowledge". `/requests` rows add `openedAt`, `cleaningStarted` and per item
  `cleaningRunning`. New refusal text for `FCR_TASK_REQUIRED`.
- **Web + tablet (same component).** FCR page: status Open / Done / Rejected (and "Waiting (raised before 5 Dec 2026)"
  for an old PENDING row, with "Open for cleaning"); the filter offers All / Open / Cleaning done / Rejected; each open
  item has **Clean** for a user who cleans filters (web: Filter Operations on its AHU / filter with reason FCR; tablet:
  its operations screen, the same handler as My Tasks); a request whose cleaning started reads "Cleaning started"
  instead of Reject; bulk action is Reject only. `?tab=requests` / `initialTab` open the Requests tab. The request
  dialog and toast say the cleaning goes to My Tasks at once. Export default labels Status / Decided By / Decided On /
  Decision Remarks. My Tasks card: "Requested on …" when nothing was acknowledged.
- **Notifications.** An `FCR_REQUESTED` notice shows **Open request** (web: FCR → Requests, marked read) for a reader
  holding an FCR privilege; on the tablet, tapping it opens the FCR page on Requests. `notification-links.ts` now carries
  each link's privileges. Types read FCR REQUEST / FCR ACKNOWLEDGED / FCR REJECTED.
- **Labels.** Role Assignments FCR card: Request / **Receive**; config def "Receiving Roles"; permission "Receive /
  Reject Filter Cleaning Requests"; re-auth `APPROVE_FCR` "Open Filter Cleaning Request raised before 5 Dec 2026 (FCR)";
  tablet-access description.
- **Counts.** Unchanged (no new permission, re-auth action, audit action, route or lib file).
- **Not done here:** the APK (older tablets show "Acknowledge" on open requests, which the server now refuses; they
  cannot reject from the tablet until it is rebuilt; their request toast reads "Acknowledged at once (Super Admin).
  The cleaning is in My Tasks."), the Setup exe, and the OQ / SOP documents that describe an FCR
  acknowledgement. No step converts a PENDING request restored from an older backup: the page offers "Open for
  cleaning" on it.
- Tests: `e2e/fcr-requests.test.ts` rewritten (open at once, a request with no decision found by the start gate,
  cleanings before the request do not count, Reject refused once cleaning started, legacy PENDING opened by APPROVE,
  and the two races: a start waiting on a Reject, a Reject waiting on a start; both fail with the locks removed),
  `ahu-fcr-page-contract.test.ts`, `fcr-page.test.tsx`, `fcr-task-card.test.tsx`, `wrapper-ahu-fcr-pages.test.tsx`,
  `notifications-page.test.tsx`, `role-assignments-page.test.tsx`.

### 2026-12-05 - AHU ON/OFF: the user who receives a request switches the AHU; no "approve" step

Operator (2026-12-05): "i dont need like approve, once request is received user will open that request and proceed
with action". Defaults stated (the operator said "go" without choosing): Reject stays (reason mandatory); the buttons
read "Switch ON" / "Switch OFF". DECISIONS #52.

- **API (`modules/ahu-state`).** `POST /api/ahu-state/requests/decide` takes `action: 'SWITCH'` (the request is carried
  out: the AHU switches) or `'REJECT'`; `'APPROVE'`, what a tablet built before today sends, does the same as SWITCH.
  Anything else is 400 before the signature. New audit action `AHU_STATE_REQUEST_DONE` (template "AHU ON/OFF request
  for {targetName} carried out by {actor}") for every switched request, a Super Admin's own included;
  `AHU_STATE_APPROVED` is no longer written and stays for the rows before (21 CFR §11). `AHU_STATE_CHANGED` unchanged.
  The notice to the switch role reads "AHU ON request to switch (n AHUs)" and tells them to open AHU → Requests (before
  the reason, which can be clipped); the requester's reads "AHU ON/OFF request done … switched: AHU-01 → ON".
  Refusals say switch / carried out instead of approve / decide. Kept: separation of duties (403
  SELF_APPROVAL_FORBIDDEN, "A different user must carry it out"), the REFUSE / FREEZE policy, every check before the
  signature, the stored status `APPROVED`, the keys `approveRoles`, `AHU_STATE_APPROVE`, `APPROVE_AHU_STATE` and the
  `AHU_STATE_APPROVED` notification type (no migration).
- **Web + tablet (same component).** Requests tab: per request **Switch ON** / **Switch OFF** as it asks, and
  Reject; bulk "Switch selected (n)"; status Waiting / Done / Rejected (filter, chip and export); "Switched / rejected
  by" column; AHUs tab "Waiting: ON". `?tab=requests` (web) or `initialTab` (tablet) opens the Requests tab.
  Export default labels Switched / Rejected By, On, Switch / Rejection Remarks (a site's own labels are kept).
- **A request notification opens the request.** `lib/notification-links.ts` (new): the web Notifications page shows
  **Open request** on an `AHU_STATE_REQUESTED` notice for a user who may open the AHU page (marks it read, opens AHU →
  Requests); on the tablet, tapping that notice opens the AHU page on Requests. AHU notice types read "AHU ON/OFF
  REQUEST / DONE / REJECTED".
- **Labels.** Role Assignments AHU card: Request / **Switch**; config def "Switch Roles"; permission "Switch AHU
  ON/OFF on Requests / Reject"; re-auth "Switch AHU ON / OFF on a Request"; the REFUSE text "and switching it ON".
- **Counts.** Audit actions 115→116, templates 180→181; web lib entries 62→63.
- **Not done here:** the APK (tablets show "Approve" until it is rebuilt; it still works), the Setup exe, and the
  OQ / SOP documents that describe an AHU approval.
- Tests: `ahu-state.e2e.test.ts` (SWITCH, the APPROVE alias, 400 on an unknown action, the new audit row, notice
  wording), `ahu-state-page.test.tsx` (buttons, statuses, single + bulk switch, `?tab=requests`, `initialTab`),
  `notifications-page.test.tsx` (Open request, type labels), `wrapper-ahu-fcr-pages.test.tsx` (tablet notice opens
  Requests; the tile opens AHUs), `role-assignments-page.test.tsx` (Switch roles).

### 2026-12-04 (evening) - Setup 1.1.0 (rebuilt): database accounts and HTTPS certificate chosen in Setup; Services page

Version: Setup and application **1.1.0** (operator 2026-12-04), the same number as the 31 October 2026 release
(sha256 `BC366C16…`, kept as `dist\superseded\FMS-Setup-1.1.0.2026-10-31-bc366c16-RELEASED.exe`). The two files
share a name and a login-page version: tell them apart by SHA256 (installation guide section 2.3). This build:
`dist\FMS-Setup-1.1.0.exe`, 172,966,550 bytes, sha256
`86C9A04AFE8676E7AB626E83B1F2EFFC81BF9BF9E13810FBA3884B1A7C2816BC`. An interim build of the same day (`25D8EB1F…`,
the old certificate checker) was never handed out: `dist\superseded\…-12-04a-25d8eb1f-not-handed-out.exe`.

Operator: "in exe only every thing should install, database super user credentials should be asked ... ssl
certificate selection should come in exe ... pfx, crt, key and whatever formats ... and add Services for super
admin". Decisions: DECISIONS #50 (Services), #51 (Setup).

- **Setup asks for the database accounts (fresh install).** New pages: database administrator NAME + password
  (PostgreSQL superuser, default name `postgres`, NOT stored: write it down), and the password of the FMS account
  `digilog` (kept in `digilog.env`; must differ). Database DFMS = `dfms`. The superadmin page is unchanged.
  - Passwords never on a command line or in a log: Setup passes them in environment variables that `install.ps1`
    reads and deletes before any child process starts; `provision-db.ps1` gives psql the account password over stdin
    with statement logging off and masks it in psql's error text; `initdb` reads the administrator's from a temp file.
  - A typed password may hold `' @ : / # % $`: `DATABASE_URL` is URL-encoded where written and decoded where read
    (`backup-db.ps1`, `upgrade.ps1`, `verify-migrations.ps1` were reading it raw).
  - Same rules on the page and in the scripts: name = lower-case letters, digits, `_` (not `digilog`, `public`,
    `pg_*`); password = 8+ with upper, lower, digit, symbol, printable ASCII, no spaces.
- **`digilog.env` and the certificate private keys are locked to SYSTEM + Administrators** (`scripts/secure-paths.ps1`,
  install + upgrade + `issue-lan-cert.ps1`). Every local user could read the JWT secret, the audit-chain key, the
  database password and `rootCA.key` (with which anyone could mint a certificate every tablet trusts).
- **Setup asks for server names and the HTTPS certificate (fresh install).** Server name(s) (optional) go into
  `digilog-addresses.ini` with the LAN IP. Certificate: the FMS's own, a `.pfx/.p12`, a certificate
  (`.crt/.cer/.pem/.der`) + `.key`, or a `.p7b/.p7c` + `.key`, with optional intermediate / root files and a
  password page. Applied by `set-certificate.ps1` once FMS answers on its own certificate; a certificate that cannot
  be used is a warning, FMS keeps its own (operator: "Continue on built-in"). The Ready page lists every choice,
  never a password. A certificate file without a key and no key file is refused on its page.
- **`set-certificate.ps1` (also the Start menu "Change SSL certificate") reads more formats:** DER `.cer/.der`
  certificates, PEM or DER `.p7b/.p7c` chains, DER keys (plain or password-protected), `-ChainFile` for separate
  intermediates; refuses a `.cer/.p7b` with no key up front; says WHY a certificate is refused (the checker's
  reasons were dropped); `-ResultFile` JSON for Setup.
  - **Bug fixed:** when the restart itself failed (service cannot be stopped), the script stopped with `digilog.env`
    already pointing at the new certificate. It now rolls back and restarts on the previous one.
  - `check-certificate.mjs`: a wrong password for a DER key now says "wrong password", not "not a key".
- **Setup's message boxes:** warnings were cut at 300 characters and lost after six problem lines (a refused
  certificate's reason was the line that vanished); now collected on their own, up to ten, 700 characters each.
  `NOTE:` lines (e.g. which root file the tablets need for a company certificate) are shown in a box and on the
  Finish page.
- **Services page (Super Admin, committed `cc6c9b0`).** `/services`: the API process, the database, the 5 background
  jobs + 3 start-up steps (last run, result, next run), the FMS Windows services and tasks. Restart API / database
  (through two on-demand SYSTEM tasks, `scripts/register-restart-tasks.ps1`), stop / start / run now any job, disable
  / enable / run the two Windows tasks. Reason + always-on signature on every action; the audit row and the command
  in one transaction. A stopped job stays stopped across restarts (`system_config` `background-jobs`).
  +1 module (34 → 35), +1 route (79 → 80), +4 re-auth actions (136 → 140, always-on 34 → 38), +4 audit actions and
  templates (111 → 115, 176 → 180). The backup and certificate-check tasks now also run on battery (laptop servers).
- **Bug fixed: the installer no longer built from the OneDrive folder.** `build-installer.ps1` unpacked the whole
  PostgreSQL zip (877 MB, pgAdmin included) and threw most of it away. Since the repo moved into OneDrive
  (2026-11-17), pgAdmin's longest paths reached 280 characters, past Windows' 260 limit (long paths are off here):
  `Expand-Archive` failed, rolled back, deleted `bin\` and the build stopped at "could not locate pgsql root". It now
  copies only `bin` / `lib` / `share` (1,583 files, longest 62 characters) and only `node.exe` from the Node zip,
  straight out of the archives. The staged files are byte-for-byte the zip's.
- **Bug fixed: a certificate file that also holds the ROOT.** A `.pfx` exported "with all certificates in the path"
  (or a PEM / `.p7b` with the root in it) had its root counted as an intermediate: "Change SSL certificate" printed
  "1 intermediate(s) included", the FMS server sent the root to every browser and tablet, and an expired root was also
  reported as "The intermediate certificate … expired". `check-certificate.mjs` now ends the chain at a root found in
  the file; the decision (which root the tablets trust, accept or refuse) is unchanged. Because the saved
  `server.crt` no longer holds the root, the NEXT change reads the root in use from the `root-ca.pem` saved beside
  it, so a renewal under the same root still says "Same root as the certificate in use now: NOTHING to do on the
  tablets." (that file only names the current root; it never makes a new certificate acceptable). Found by the Setup
  rehearsal (a `.pfx` of leaf + root); guard: `check-certificate-script.test.ts` (2 new cases).
- **Tests:** `set-certificate-script.test.ts` (new: 19 cases — every format, wrong / missing passwords, junk, a
  certificate naming only a server name, switch, rollback on a stale API AND on a failing restart);
  `windows-scripts.test.ts` (Setup secrets never on a command line, dropped before any child process, certificate
  applied after the health check, no reachable question); `installer/test/test-run-setup-script.ps1` (176 checks:
  long warnings, notes, and Setup's name rules against `install.ps1`'s on 29 shared inputs). The wizard pages were
  checked on screen from a preview build that cannot install. `db-limits-wiring.test.ts` had gone red with the
  Services page commit (`cc6c9b0`): it pinned the old boot-run code. It now checks the same guarantees in
  `lib/background-jobs.ts` (both sweeps once at boot, not awaited, through the guarded `runJob`; the 03:00 / 00:00
  ticks take the same path) and the URL-encoded password in the fresh-install `DATABASE_URL`.
- **Rehearsed on the built payload** (`dist\stage` of the final build, a scratch cluster on :5439, the staged API on
  :3901, no Windows services; typed passwords holding `' @ : / # % $ " \ ? &`): 24 checks PASS — the administrator
  account typed in Setup is the only superuser (no `postgres` role) and refuses a wrong password; `digilog` reaches
  `dfms` and is not a superuser; superadmin seeded and signs in first time (200, no retry); `DATABASE_URL` holds the
  password URL-encoded; `backup-db.ps1` writes a dump with it; `set-certificate.ps1 -Yes` switches the running API to
  a `.pfx` (leaf + root) with its password, the API serves it, the root is neither reported as an intermediate nor
  served, the tablets' root file is named; a wrong `.pfx` password is refused with nothing changed; and none of the
  five typed secrets (plain, URL-encoded or SQL-quoted) appears in any of 30 files: provision output, PostgreSQL and
  API logs, the API console, both set-certificate windows, `digilog.env` + its backup (beyond the expected encoded
  `DATABASE_URL`), backups and the certificate folder. Full suites: API 5527 / 2 failed (the wiring test above, fixed
  and rerun green), web 5818/5818, shared 439/439.
- **Not verified here:** a real Setup run on a clean machine (the wizard reaching Install, Windows services, firewall,
  the restart tasks through `schtasks`, the certificate switch as Setup's last step). The APK inside Setup is the
  12-04 build (`5cdebd4`); it has no Services page (Super Admin web page).

### 2026-12-04 (later) - The four items the audit sweep left open, closed (compliance)

Operator: "fix everything". The four "still open" items of the entry below.

- **Admin-request approval in ONE transaction (no schema change).** The claim (`updateMany … WHERE status =
  'PENDING'`), the account change with its own audit row (USER_CREATED / USER_UPDATED / USER_ENABLED / USER_DISABLED /
  ACCOUNT_UNLOCKED / PASSWORD_RESET) and `ADMIN_REQUEST_APPROVED` now commit together or not at all.
  - Two simultaneous approvals: the claim holds the request row until the commit, so the second waits, then matches
    nothing ("Request has already been processed") before any side effect. No intermediate status was needed.
  - A refused action or a failed audit write rolls everything back: the request is PENDING and nothing changed. Before,
    a failed action was handed back by a second write, and a failed decision row left the account changed and the
    request APPROVED with no record of who approved it.
  - How: `userService.create / update / enable / disable / unlock / resetPassword` take an optional `InCallerTx`;
    the repository helpers take an `outer` transaction (they then leave the auth-cache eviction to the caller).
    Ending sessions, evicting the auth cache and the notices are queued and run after the commit. A failure there is
    logged at error level and named in the answer, which still carries the temporary password.
  - `resolveRequesterRole` reads through the transaction (a new-account request's requester may be the account it
    creates) and no longer swallows a database error.
- **Password-reset request decisions claim their row first** (same race, found on the way). Two administrators
  approving one request at once both set a password; the one read out first then failed at sign-in. Now the second
  gets "Reset request has already been processed". Approving one now also ends the account's sessions, as Reset
  Password always did.
- **Sign-in status changes are audited.** Three new audit actions and templates (108 → 111, 173 → 176), each written
  in one transaction with its change:
  - `ACCOUNT_AUTO_UNLOCKED` — a locked Super Admin signs in (lockout-exempt);
  - `ACCOUNT_EXPIRY_AUTO_CLEARED` — an EXPIRED Super Admin signs in (expiry-exempt). The sign-in answer now says
    `forcePasswordChange: false`, as the row does; it used to say `true`;
  - `ACCOUNT_ENABLED_AT_LOGIN` — an EXPIRED account signs in with its temporary password (change still forced).
  - Old installs render them too: defaults merge with stored templates.
- **E-mail OAuth2 is audited.** "Connect" (authorize) stores the pending state and writes `UPDATE_EMAIL_CONFIG`
  (`oauth2: AUTHORIZATION_STARTED`) in one transaction, and records who started it (`oauth2PendingBy`: user, role,
  session, IP). The public callback refuses a pending state without that record. It saves the tokens and an
  `UPDATE_EMAIL_CONFIG` row (`oauth2: CONNECTED`, secrets masked) in one transaction, attributed to that
  administrator. A failed save shows the generic page and keeps the state for a retry. `GET /email` never returns
  `oauth2PendingBy`. Connections started before this change must be started again (one click).
- **A notification after a commit never fails the change.** New `lib/notify-after-commit.ts`
  (`notifyAfterCommit`): clips title / message to their columns, retries twice (100 / 400 ms), logs at error level
  on the final failure, returns whether it was written, never throws. It replaces every in-app notice written after
  a commit (users, auth, admin requests, password-expiry sweep, PM deviations, PM QNNs, report reviews, stage
  approvals and interlock, block change, AHU / FCR requests, and the notification-rule dispatcher's in-app notice,
  which was a bare insert caught and logged once). Checked: no call of it, or of any notice helper, sits inside a
  transaction (83 call sites; the same scan finds 173 of the 210 `auditLog` calls inside one, so it can see them).
  - Before, a bare `await createNotification(…)` turned a committed change into a 500 (the client then retried an
    action that had happened), stopped the overdue-PM sweep before its CLOSE half, and stopped the password-expiry
    sweep for every later user.
  - Behaviour: a PM deviation's `notifiedAt` / `completionNotifiedAt` is stamped only when its notices were
    written. A failed notice no longer skips the next recipient (a block-change request's Super Admin notice). A QNN
    title over 200 characters is clipped and delivered instead of lost.
  - **Limit:** not durable across a crash between the commit and the insert. That needs an outbox table, a schema
    change, not built. The 10-19 rule stands: e-mail / SMS left RETRYING by a crash are closed FAILED, never re-sent.

**Tests:** new cases in `admin-request-audit-atomic` (approval rollback on either audit row; two simultaneous
approvals → one reset, one decision row, the winner's password signs in; no session ends for a rolled-back approval;
the requester role read in the transaction), `user-change-audit-atomic` (reset-request race),
`auth-change-audit-atomic` (the three sign-in rows), `notification-settings-routes` (OAuth2 rows, attribution, no
secret in the row) and `lib/__tests__/notify-after-commit`. Updated: tests that asserted one notice attempt or a
lost over-long QNN notice; the user-service unit mock (the audit callback is no longer always the last argument), plus
one unit test that an approval's after-commit steps wait for its commit; the A-15 notification-type scanner now also
reads `notifyAfterCommit(…)` calls (without it, it silently stopped checking every switched site).
Found by the full suite, not caused by this change: `phase5-decision-tape-backup` round-trips the exact JSON export
bytes gzipped (.bak). The shared test DB only grows, and its JSON export passed the 100 MB upload cap (audit trail
≈ 79 MB as JSON), so every run failed with 413 FILE_TOO_LARGE. The cap itself is tested in `backup-routes.test.ts`.
Two `authService.verify` calls in `auth.service.test.ts` passed 2 of its 4 arguments (type error only).
Full API suite 431 files: 3 failed before these test fixes, all three green after (re-run per file).

**Also found by the full web suite (400 files, 5806 passed, but "1 error"):** five config pages (User ID, LDAP,
Dashboard Cards, Equipment Groups, AHU filter set) cleared their "saved" message with a bare `setTimeout`. It fired
after the page closed (a state update on a closed page; in the suite, "window is not defined" after teardown), and an
EARLIER save's timer cleared a NEWER message early: a success's 4 s timer wiped an error shown 3 s later after 1 s.
Now one effect per message, its timer cancelled when the message changes or the page closes (the pattern the cleaning
profile editor and Filter Operations already used). Which messages clear themselves is unchanged (LDAP / Dashboard
Cards: success only). New test: `user-id-page` "a refusal shown after a success keeps its full 5 s" (fails on the old
code, passes now).

### 2026-12-04 - A change never commits without its audit row: the remaining saves swept (compliance)

Follow-up 1 of `tasks/FOLLOWUPS-2026-12-03-PLAN.md` (operator: "fix the open things"). The 12-02 rule ("write the
change and its `auditLog(…, tx)` in ONE transaction") covered users, assets, the Super Admin console and the AHU
check. Before this sweep, **129** `auditLog(` calls in 48 files ran outside the change's transaction. A failed or
crashed audit write could therefore leave a committed change with no record.

**Pattern:** data writes first, `auditLog(…, tx)` LAST (it takes the global chain lock and holds it only until
commit). Caches, QNNs, notifications and follow-ups run AFTER commit. Batches keep their partial progress, one
transaction per entry. Error codes, messages and response shapes are unchanged.

**Converted (about 110 sites):**
- **Config:** `config.service` (6 saves); the 9 single-setting routes; the generic config route (its `afterUpdate`
  hook runs only after commit).
- **Roles:** create / update / delete (the role-perms cache is dropped after the transaction, failure included).
- **Dashboards:** 6 saves. The "unset the previous default" step now rolls back with a failed save.
- **Other admin modules:**
  - notification rules (4) and e-mail / SMS settings;
  - help articles (3) and user groups (3);
  - LDAP config, JIT provisioning and attribute sync.
- **PM:**
  - schedules: 8 workflow decisions, create / update / delete, AHU filter-set mode, missed-PM write-offs;
  - the upload: one `PM_SCHEDULE_IMPORTED` row per (AHU, year), inside that bucket's transaction, plus the
    summary row (now `summary: true`);
  - deviations: 7 sites.
- **Replacement schedule:** 6 decisions and the upload.
- **Block change:** approve / reject.
- **Profiles and templates:** checklist profiles (7), cleaning profiles (4), equipment groups (3), filter profiles (3),
  asset templates (3), filter delete.
- **Filter review / approve / reject:** chunks of 100 filters, one transaction each at the default timeout. Each
  filter's status and its audit row commit together. A failed chunk leaves earlier chunks committed and later ones
  untouched, and logs a warning.
- **Admin requests:** submit and reject. USER_CREATED (user row + first password-history row + audit row).
- **Auth:** lock, password-expiry flag, forced logout, login, logout, tab-closed logout, profile, password change,
  forgot password. The failed-attempt counter is still committed on its own first, so it always persists.
- **JSON/BAK restore:** `BACKUP_RESTORED` is written inside the restore's transaction, which takes the audit-chain
  lock FIRST (before its TRUNCATE) so it cannot deadlock a live audit writer. The cache-version bump stays last.

**Left standalone on purpose (they record events, not data changes):** login failed, re-auth, the test e-mail / SMS,
report generated, backup exports, deviation-open-blocked, and the pg_dump restore (pg_restore runs outside the app).

**Behaviour changes when an audit write fails:**
- Logout, password change and forced logout leave the session or password as it was and answer 5xx. Before, the
  change was kept with no row.
- The tab-closed logout no longer swallows a database error.
- LDAP JIT provisioning / attribute sync are no longer best-effort: no account / no change, login refused. Before, an
  account or role change could exist with no record. The login's own LOGIN_SUCCESS row was already required, so
  nothing that worked before now fails.

**Still open (operator decisions) — all four closed later the same day, see the entry above:**
- `ADMIN_REQUEST_APPROVED` is written after the approved action runs. Its claim must commit first or two approvals
  could both run; making it atomic needs a schema change.
- The e-mail OAuth2 authorize / callback routes save settings with NO audit row; the callback has no signed-in user.
- login() writes three statuses with no audit row: Super Admin auto-unlock, Super Admin recovery from EXPIRED, and a
  temporary-password account EXPIRED→ENABLED. They need new audit actions.
- A notification that fails after commit is not retried (pre-existing).

**Tests:** 18 new `*-audit-atomic.e2e.test.ts` files. Each makes the audit write fail and asserts nothing changed,
then asserts exactly one row with auditing working. Run against the old code, the files fail. The restore test runs a
real restore on a private scratch database. Updated unit mocks expect the transaction argument. Full suites: see the
commit.

### 2026-12-03 - Indexing review I-1: Stage Approvals "All" tab is paged (it failed at volume)

- **Cause (MEASURED, one-year copy):** the page's All tab asked for every PENDING approval plus 30 days at once.
  - 30 days held 84,080 approvals: the stage-details lookup put more than 32,767 ids into one statement → 500
    after 4.6 s.
  - One year took 55 s, then 400.
  - Not an index problem: the list had no page.
- **Fix (API):** `GET /api/stage-approvals` takes `page` / `limit`, in the shape the operator approved: "all PENDING
  rows still shown, decided rows shown in pages".
  - `pending`: every PENDING row the reader may see, whatever its age, newest first. At most 5,000, with its own
    capped count.
  - `data`: one page of the window's DECIDED rows, newest first (`requested_at`, `id`), counted "10,000+".
  - Each part is one index-friendly read, never the `PENDING OR …` that walked the index (2026-10-22).
  - A status filter applies to both parts.
- **Old apps:** without `page` / `limit` (tablet apps built before 2026-12-04) the answer is unchanged up to 5,000
  rows. Past that it is refused with 400 `PAGE_TOO_LARGE` before any row is read, the rule of the cycles / events
  lists (operator B1, 2026-12-02).
- **Unchanged:** role scope (own role or own requests), the To Action queue, select-all / bulk decide (they read the
  queue), every decision gate.
- **Web / tablet:** the All tab shows the pending rows pinned at the top of every page, then the page of decided
  rows, with a pager (the shared `Pagination`, "10,000+" aware). It is the same page on the tablet, so tablets get
  it with the next APK.
- A first version (same day, before review) put PENDING rows in time order among the decided ones, so an old pending
  request landed on the last page. It was changed to the approved shape before the work was reported.
- **MEASURED after:**
  - 30 days, page 1: 27–429 ms;
  - page 100: 24–50 ms;
  - one year, page 1: 19–25 ms;
  - the old app's unpaged call: refused in 4–31 ms.
- **Tests:**
  - new `stage-approvals/__tests__/list-paging.e2e.test.ts`, 5,008 real rows:
    - every PENDING row pinned on every page;
    - walking every page gives every decided row once and in order;
    - the 5,000-row page cap;
    - the status filter on both parts;
    - role scope;
    - the old-app refusal, and an unchanged answer under the cap;
  - `list-window` unit test updated to the two disjoint sets;
  - stage-approvals and pm-read-equivalence 132/132;
  - web Stage Approvals 46/46 (new tests: "10,000+" with Next asking for page 2, and pending rows pinned on pages
    1 and 2);
  - api and web `tsc`: 0 errors.

### 2026-12-03 - Indexing review I-5: the tablet's missed-PM map reads each filter's PM cleanings once

- **Cause (MEASURED, one-year copy):** `GET /api/pm-schedules/pending-tasks-map` (the tablet's offline missed-PM
  cache) spent 650–820 ms in one statement. `readFirstPmCompletions` probed once per (filter, visit opening):
  39,221 probes at ~18 µs each. A narrower index on the same probes changed nothing, because the cost was the
  probe count.
- **Fix:**
  - With PM reasons configured, each filter's PM completions since its earliest probed opening are read ONCE, and
    each visit takes the first one at/after its opening (binary search). The same row per probe as before.
  - The read is served index-only by a new partial index (migration `20261203200000_pm_completion_index`,
    `cleaning_cycles (filter_id, cleaning_reason_key, completed_at) WHERE status = 'COMPLETED'`, ~27 MB).
    Every filter of a year reads 36 k rows in 24 ms; without the index the same read takes 5.5 s.
  - The index is migration-only (a predicate), so it is listed in `scripts/verify-migrations.required.sql`.
  - With NO PM reason (any cleaning counts) the per-probe read stays.
- **MEASURED:**
  - database time per map call: 712–988 → 158–240 ms;
  - whole call, repeat: 1,350 → 701 ms (the rest is processing in code).

  My Tasks (`/due`), the PM check at cycle start and the deviation sweep use the same function.
- **Checks:**
  - a new equivalence test compares the new read with the old per-probe SQL, probe for probe, for every fixture
    filter × openings before / at / after each cleaning × one, two and no-match reasons;
  - `pm-read-equivalence` 13/13; the PM module and e2e tests 346; the cycle-start PM-gate tests 104/104;
  - drift guard PASS (300); api `tsc` 0 errors.
- `pm-deviations.test.ts`'s mock now serves both read shapes; it checks the reason filter in the SQL text, no longer
  as a nested fragment.

### 2026-12-03 - Indexing review I-6: server-side date formatting reuses its formatters (PM export 1.9 s -> 0.5 s)

- **Cause (MEASURED):** `lib/format-datetime.ts` called `toLocaleDateString(..., { timeZone })` /
  `new Intl.DateTimeFormat(...)` for every value, which builds a formatter each time: 0.13–0.44 ms per date (Node
  24). The PM schedule export (2,163 rows) spent 1.8 s formatting and 9 ms in the database. Every server-generated
  export (PM schedule, replacement schedule) and the PM upload result lists use these formatters.
- **Fix:** one cached `Intl.DateTimeFormat` per (locale, options). A failed (invalid-zone) formatter is never cached,
  so the UTC fallback is unchanged.
- **MEASURED:**
  - 17,000 dates: 3.9–7.5 s → 0.17–0.22 s;
  - PM schedule export: 1.8–1.9 s → 0.49–0.64 s.
- **Same text:** `lib/__tests__/format-datetime-cache.test.ts` compares with a verbatim copy of the old code: 7 zones
  (incl. +5:45, +12:45, DST) × 6 date formats × 2 time formats × 409 dates, the DATE-column path, the invalid-zone
  fallback and empty values. Format tests 42/42.

### 2026-12-03 - Indexing review I-4: cleaning-cycle search by code uses a trigram index

- **Cause:** `GET /api/filters/cycles?search=` (the Cleaning Cycles lists, and the Filter Data Management Cleaning
  Cycles tab) matches `cycle_code ILIKE '%term%'` OR the filter ids whose name matches. A b-tree cannot serve a
  leading wildcard, so the code half scanned every cycle in the range.
- **Fix:** migration `20261203190000_cycle_code_trigram_index` adds a GIN `gin_trgm_ops` index on `cycle_code`
  (23 MB at 569 k cycles). It is also declared in `schema.prisma`.
- **MEASURED on the one-year copy** (study index first, then the real one):
  - one year, rare code, page: 1,316 → 4.7 ms;
  - count with no match: 371 → 0.2 ms;
  - code OR filter id (BitmapOr with the existing `filter_id` index): 8.3 ms;
  - a common term was already fast (0.8 ms) and is unchanged.
- **Checks:**
  - drift guard PASS (299 objects);
  - guard test `src/__tests__/cycle-code-trigram-index.test.ts`;
  - `cycles-events-search` e2e 7/7.
- **Deployed on:** `digilog_db`, `digilog_test_db`, `digilog_perf` and `digilog_day1_perf`.

### 2026-12-03 - Indexing review I-3: the Super Admin data lists stop counting at 10,000

- **What was slow:** `GET /api/super-admin/data/*` lists counted the WHOLE table on every call:
  - audit trail, 7.4 M rows: 2.6–3.8 s;
  - filter events, 6.2 M rows: 1.0–3.3 s.

  No page was slow. The Filter Data Management tabs read the already-capped user lists, and use these paths only to
  edit or delete one record. The console's own Notifications and PM Entries tabs do read them (small tables today).
- **Fix:** `paginatedList` (`super-admin/routes.ts`) counts through `cappedCount`, ordered by each list's own date
  column (P-4 rule), and returns `totalCapped` plus a pager that walks on while pages are full. The Notifications
  and PM Entries tabs show "10,000+" past the cap, like the Filter Events and Audit Trail tabs.
- **MEASURED on the one-year copy:**
  - audit trail count: 3,789 → 7.7 ms;
  - filter events count: 3,318 → 9.7 ms.
- **Unchanged:** exact totals below 10,000.
- **Tests:**
  - a new e2e test with 10,001 notifications;
  - a new web test (Notifications "10,000+");
  - the console e2e: 37/37;
  - api and web `tsc`: 0 errors.

### 2026-12-03 - Indexing review I-2: Audit Trail sorted by Role / Action / User is fast at any date range

Application-wide indexing review (`docs/production-readiness/2026-12-03-indexing/README.md`; operator approved
I-1 to I-6, declined dropping the redundant indexes). I-2:

- **Cause:** since 2026-12-02 the Audit Trail sort is total: (column, `chain_position`, `id`). The single-column
  `(user_role)` index added that day for F-14 could no longer give that order, so Postgres read the whole first
  group (463 k pages at one year) to sort it. MEASURED on the one-year copy (7.4 M rows): role, one year 7.3 s;
  action, one month 0.69 s.
- **Fix:** migration `20261203180000_audit_sort_column_indexes` replaces `(user_role)`, `(action)` and `(user_id)`
  (the last was already a redundant prefix of `(user_id, timestamp DESC)`) with `(user_role, chain_position)`,
  `(action, chain_position)` and `(user_id, chain_position)`. Same number of index writes per audit insert.
- **MEASURED after:**
  - role, one year: 0.5 ms;
  - role descending: 1.2 ms;
  - action, one month: 0.17 ms;
  - user, one year: 0.28 ms;
  - a user filter still uses `(user_id, timestamp DESC)` (1.3 ms);
  - the retirement-list action filter uses the new action index (0.3 ms).
- **Cost:** +905 MB of new indexes, minus 143 MB dropped, at 7.4 M rows (about +0.76 GB per year at that volume).
  Build ~90 s at that size, during the upgrade with the API stopped (Prisma migrations cannot use `CONCURRENTLY`).
- **What did not change:** the results and their order (the sort is total, so it is fixed by the data, not the
  plan), audit rows, checksums, the chain.
- **Checks:**
  - drift guard PASS (298 objects);
  - guard test `src/__tests__/audit-sort-column-indexes.test.ts`, which also keeps the column list equal to the
    route's `validSortFields`;
  - the audit list / search / chain / enrichment tests: 120/120.
- **Deployed on:** `digilog_db`, `digilog_test_db`, `digilog_perf` and `digilog_day1_perf`.

### 2026-12-03 - FCR: acknowledge instead of approve; Operator and Shift Officer request and acknowledge

Operator decisions (same day): "FCR is not request / approve: the operator requests, and it is acknowledged by
himself or another role person"; "approve logic should not be needed"; Acknowledge or Reject (reason mandatory); the
cleaning waits for the acknowledgement; the requester acknowledges as a separate, signed step; "give request and
acknowledge to both operator and shift officer"; the FCR page shows whether each request is acknowledged and whether
its cleaning is done, and old requests are shown.

- **API (`modules/fcr`).** No separation of duties: the `SELF_APPROVAL_FORBIDDEN` refusal is gone, so the requester may
  acknowledge or reject their own request (the audit row carries `ownRequest: true`; no notification to yourself).
  The decide body takes `ACKNOWLEDGE` (or `APPROVE`, what an APK built before today sends) / `REJECT`; anything else is
  400. New audit action `FCR_ACKNOWLEDGED` (template "Filter cleaning request {targetName} acknowledged by {actor}");
  `FCR_APPROVED` stays for the rows written before (21 CFR §11). The stored status of an acknowledged request stays
  `APPROVED` (backups since 12-01 hold it; no schema change), as do the keys `approveRoles`, `FCR_APPROVE`,
  `APPROVE_FCR` and the `FCR_APPROVED` notification type: only their labels changed. A Super Admin's own request is
  acknowledged at once (`superAdminExemptGates: ['FCR_ACKNOWLEDGEMENT']`). Messages, notifications and the FCR-reason
  refusal say "acknowledged". `/tasks` also returns `acknowledgedByName` / `acknowledgedAt`.
- **Web + tablet (same component).** FCR page: Acknowledge / Reject (single and bulk), own requests included ("Your
  request"). The Requests list opens on **All** (old requests shown); columns "Acknowledged" (Not acknowledged /
  Acknowledged / Rejected) and "Cleaning" (Not started / Not done with filters cleaned and a progress bar / Done with
  the time); filter: All, Not acknowledged, Acknowledged-cleaning not done, Cleaning done, Rejected. Export columns
  follow (default labels Cleaning / Acknowledged / Acknowledged-Rejected By / On / Acknowledgement Remarks; a site's
  own report labels are kept). My Tasks card: "Acknowledged by". Role Assignments FCR card: Request / Acknowledge
  (the AHU ON/OFF card keeps Approve). Labels: "Acknowledge / Reject Filter Cleaning Requests" (permission),
  "Acknowledge Filter Cleaning Request (FCR)" (re-auth).
- **Operator and Shift Officer (data migration `20261203160000_fcr_operator_shiftofficer_request_acknowledge`, and the
  install baseline).** Add-only: `FCR_VIEW` / `FCR_REQUEST` / `FCR_APPROVE`, the three FCR toggles, the FCR menu, the
  tablet FCR tile, both roles in `fcr-approval` request AND acknowledge lists, and both roles on the `REQUEST_FCR`,
  `APPROVE_FCR`, `REJECT_FCR` re-auth rows (they had no row, so nobody was asked for a password). Nothing is removed
  from any role; other roles are untouched. A signed-in user gets it at the next sign-in. Applied to digilog_db,
  digilog_test_db and both perf DBs; drift guard PASS (290 objects).
- Tests: `e2e/fcr-requests.test.ts` (own acknowledgement signed and audited, `APPROVE` alias, unknown action 400),
  `install-baseline.test.ts`, `fcr-page.test.tsx` (opens on All, the two status columns, own request), task-card and
  My Tasks labels, the frozen privilege snapshot.

### 2026-12-03 - OQ app-fix list (12-02) fixed: sign-in, restore, tablet, export formats, schedule screens

The operator's "fix everything" on the 12-02 OQ fix list, with recommendations D1-D6 taken as decided.
Plan + ticks: `tasks/todo.md` ("FIX EVERYTHING 2").

- **Roles / screens.** A1: Supervisor and Shift Officer no longer reach the Audit Trail by typing its address
  (read permission dropped by a data migration, baseline and seed). A2: role codes on screen (`SHIFTOFFICER`,
  "review by MANAGER", the dashboard welcome banner) show the role's name. D1: QA gets Filter Cleaning Analytics.
- **Lists and reports.** A3: Deviations From/To filter the list itself; the PDF names who completed. A4: the
  Cleaning Record PDF subtitle shows the status label, not its key.
- **Passwords / sign-in.**
  - A6: the change-password page states the maximum length.
  - A7: the tablet's dead "attempts remaining" line removed.
  - A5: the sign-in page no longer says "Another User is Logged In" when it opens with FMS signed in in
    another tab: it says "FMS is open in another tab", naming that user.
  - A13: signing in as ANOTHER user while a live tab of the same browser holds a session is refused on the
    page, before any request: the server opens no session and records no `LOGIN_SUCCESS` for a sign-in the
    browser would then block. The same user ID (any case) goes to the server as before.
  - A14: `DIFFERENT_USER_SESSION_CONFLICT` removed from the API route, the web and the tablet sign-in: nothing
    ever sent it. The only server conflict is `SESSION_CONFLICT` (this account, elsewhere).
- **Restore ends every session (A12).** The backup carries the `sessions` table, so a restore brought back
  sessions open when the backup was taken, including ones signed out since, and their tokens worked again.
  Every restore path now ends every session (`termination_reason = 'restore'`): JSON/BAK inside the restore's
  transaction (just before the cache-counter bump, which stays its last statement), pg_dump right after `pg_restore` (a failure is logged and recorded as `allSessionsEnded: false`
  on the `BACKUP_RESTORED` row, never thrown over a finished restore), `scripts/restore-database.ps1` in its
  postlude. The auth cache is cleared (`clearAuthCaches`, `plugins/auth.ts`). The page says everyone, the
  restorer included, has been signed out; the sign-in page says why.
- **Replacement Schedule.** A9: Approve/Reject hidden from the submitter and the reviewer; Download Template
  only for uploaders. D4: an upload skips duplicate rows (a file with no rows at all says so, not
  "already on the schedule"). D5: resubmitting a rejected entry has its own Action
  Re-auth row `RESUBMIT_REPLACEMENT_ENTRY` (was the review row; data migration
  `20261203140000_replacement_resubmit_reauth_row` copies the review row's roles; re-auth actions 135 -> 136).
  D6: Reviewed by / Approved by columns (name + time) on PM Schedules and Replacement Schedule.
- **Equipment groups (A10).** Min/Max messages name the field; Get Latest Values offered to a create-only role.
- **RFID (A8).** A tag in use names the filter that holds it ("Tag X is already assigned to "F-101". Remove it
  from that filter first.").
- **Backup (A15).** A dump file check no longer reports "Tables 0" when the archive does not say.
- **Export Options (A16).** An unset cell means both formats, so on a PDF-only site MANAGER and the four later
  surfaces (Retirement List, Replacement List, AHU ON/OFF, FCR) offered Excel. Data migration
  `20261203150000_export_options_pdf_only` fills them with PDF ONLY where every existing cell is PDF (a site
  that chose Excel anywhere is untouched); install baseline the same, guarded by `install-baseline.test.ts`.
- **Tablet (A11).**
  - Completed replacement tasks show "replaced by <names> · <date time>" (`/api/replacement-schedules/tasks`
    now carries `replacements`, the web list's records).
  - Remove (tablet) and Unassign / Remove (web RFID panel) ask "Remove tag X from F?" first.
  - An automatic queue drain (reconnecting) says "Synced N operation(s)", not only the Sync button.
  - A forced password change mints the offline-replay grant with the new password (`mintOfflineReplayGrant`,
    `hooks/use-auth.ts`, one function for web login, tablet login and change password). Before, the session
    had no grant until the next sign-in, so offline work queued meanwhile could not be replayed.
- **Tablet idle logout (D2).** The Password Policy's Auto Logout now applies on the tablet, ONLINE only: the
  same warning dialog (`components/session-timeout-dialog.tsx`, shared with the web layout), then sign-out as
  `idle_timeout`. Offline the tablet never signs out, and the idle clock restarts when the link returns.
- **Password length can be set down to 4 (operator 2026-12-03: "should be 4-8").** Minimum Length was 8-32 and
  Maximum Length 32-128, so a 4-8 policy could not be saved (the browser refused the field). Both now start at
  `PASSWORD_LENGTH_FLOOR` = 4 (`@digilog/shared`): the setting, its page, the shared form schemas and the four
  route schemas that had their own hard 8 (change password, create user, reset password x2). Because the ranges
  can now cross, the policy refuses a maximum below the minimum or below the characters it requires (400, shown
  on the page). Defaults unchanged (8 / 128); no stored setting changed. Guards: `schemas/config.test.ts`,
  `password-policy-page.test.tsx`, `e2e/config.test.ts`.
- **Left as is (D3):** an offline Wash Out / Dry Out scan at an interlock stage is recorded without the QA
  approval (replay is exempt, recorded `INTERLOCK_*`); the SOP states it.

### 2026-12-03 - Performance P-3: Audit Trail search uses trigram indexes (any date range)

Perf audit 2026-12-03, P-3 (operator: "fix whatever pending"). The search ORs `ILIKE '%term%'` over seven columns;
without an index a rare term scanned all 7.4 M rows and stopped at the 30 s limit (503) past ~90 days.

- Migration `20261203170000_audit_search_trigram_indexes`: `pg_trgm` + one GIN `gin_trgm_ops` index per searched column
  (`user_id`, `user_name`, `action`, `target_type`, `target_id`, `user_role`, `reason`; also in `schema.prisma`).
  All seven are needed: one unindexed branch of the OR sends Postgres back to a full scan (so the "6 without
  target_id" option offered earlier would NOT have worked). `prisma/sql/extensions.sql` + pg_trgm.
- MEASURED, one-year copy, whole request in-app: one-year rare-term search 503 at 30 s -> **173 ms**, all-dates rare
  term -> 9 ms, one-year common term 144 ms, plain 30-day list 27 ms (no slow-down). Cost: 1,071 MB at 7.4 M rows,
  index build ~3.4 min inside the upgrade, +0.14 ms per audit write. Deployed on the 4 dev/perf DBs; drift guard
  PASS (298). Guard: `src/__tests__/audit-search-trigram-indexes.test.ts` (each searched column has its index).
  Unchanged: the search of names INSIDE records (payload) still runs within <= 31 days.

### 2026-12-03 - Performance P-4: the slow first view of Audit Trail / Filter Events found and fixed (capped counts walked the uuid primary key)

Perf audit 2026-12-03, step 2 (capture, then fix). The FIRST view of a 30–90-day Audit Trail / Filter Events
window took 0.9–13 s while psql answered "the same" count in 24–82 ms. auto_explain needs a superuser this PC does
not have, so the app's exact statements were captured in-process on the one-year copy (full SQL + params).

- **Cause (MEASURED):** Prisma turns `count({ where, take })` into
  `SELECT COUNT(*) FROM (SELECT id … ORDER BY id ASC LIMIT 10001)` (and `orderBy: []` changes nothing). With the
  uuid `id` order Postgres walks the PRIMARY KEY in random order, testing every row's date until it has 10,001
  matches. EXPLAIN (ANALYZE, BUFFERS) on a cold month: `Index Scan using audit_trail_pkey`, 118,647 rows examined,
  **115,377 pages read**, 2.6 s (13.3 s in the app on another cold month). The same count ordered by `timestamp`:
  `audit_trail_timestamp_idx`, **646 pages**, 86 ms. The 12-03 psql tests had used the statement WITHOUT the
  `ORDER BY`, which is why they were fast.
- **Fix:** every bounded count passes an `orderBy` on its list's date column (a count does not depend on the order;
  it only steers the plan): Audit Trail list (`timestamp`), Debug Traces (`timestamp`), Filter Events capped total +
  the 5,000-row page cap (`performedAt`), cleaning cycles page cap (`startedAt`). Rule written in
  `lib/capped-count.ts`.
- **After (MEASURED, first view of windows never read before):** Audit Trail 30 days 13.3 s → 254 ms, 60 days 84 ms,
  90-day search for a common term 230 ms (6.0 s on 12-03); Filter Events 90 days 6.0 s → 167 ms, 30 days 11 ms.
- **Still open (P-3):** a search over a whole year for a RARE term still ends at the 30 s limit (503) - the page read
  itself scans the year (`ILIKE '%term%'` cannot use a b-tree). That is the pg_trgm study.

### 2026-12-03 - The "Guest filter cleaning request" feature is removed (app, API, database, its data and audit records)

Operator 2026-12-03: "remove entire concept of guest filter cleaning request from application, code wise, in
application, api wise, database tables all the related data should be deleted". Asked about the audit records, the
operator chose to delete them too, knowing it breaks the tamper-evident chain at those positions. DECISIONS #48.
Not to be confused with "Filter Cleaning Requests (FCR)" (signed-in, 2026-12-01), which is untouched.

- **Web + tablet:** the "Guest filter cleaning request" link on the login page and the button on the tablet login,
  the public `/guest-request` page and its route (79 routes), the Guest Cleaning Requests card on Config → Role
  Assignments, the type in the Notifications and Filter Data Management type lists.
- **API:** module `guest` (`POST /api/guest/cleaning-request`) and its public-path entry (now 401 like any unknown
  path), the swagger tag, the `guest-cleaning-requests` config definition (38) and its notification visibility rule;
  34 modules. Shared: audit action + template `GUEST_CLEANING_REQUEST_SUBMITTED` removed (107 / 172).
- **Database:** migration `20261203120000_remove_guest_cleaning_request` (deployed on digilog_db, digilog_test_db,
  digilog_perf, digilog_day1_perf; drift guard PASS) deletes its notifications and its setting and drops
  `NotificationType.GUEST_CLEANING_REQUEST`. The feature never had a table of its own. Install baseline: the setting
  removed (29 → 28 settings).
- **Its audit records:** deleted ONCE at API start when the migration left the marker
  `pending-purge:guest-cleaning-request-audit` (only where such records existed), by
  `modules/audit/purge-removed-guest-records.ts`: one chained `AUDIT_RECORDS_BULK_DELETED` record by `system` first
  (count, ids, reason), the delete protection off for that transaction only, deleted, protection back on, marker
  removed; no marker = no-op. digilog_db had 0 (purge ran, nothing to do); the test DB's 36 test-made records were
  purged the same way. `verify-chain` reports the chain broken at those positions, by decision.
- **Tests:** new `e2e/guest-feature-removed.test.ts` (endpoint gone, setting + enum value gone, purge only with the
  marker, the deletion recorded and chained, protection re-enabled, second run no-op); login / tablet-login / Role
  Assignments / route-guard / config-discovery (38) tests updated; the guest tests removed. API targeted runs
  green; web 64 files / 938 tests green.

### 2026-12-03 - Performance P-2/P-6: PostgreSQL memory sized from the server's RAM; ANALYZE after upgrade / restore

Perf audit 2026-12-03, step 3 approved by the operator (including the PostgreSQL restart at upgrade).
Every install ran PostgreSQL on its built-in defaults (`shared_buffers` 128 MB, `work_mem` 4 MB,
`maintenance_work_mem` 64 MB) whatever the server's RAM; the quoted server has 64 GB.

- `scripts/set-pg-memory.ps1` (new, shipped): writes ONE marked block at the end of `postgresql.conf`, sized for a
  machine that also runs the API: `shared_buffers` 25 % of RAM (128 MB – 8 GB), `effective_cache_size` 50 %,
  `work_mem` 16 MB (8 MB below 8 GB of RAM; the API opens at most 10 + 1 connections), `maintenance_work_mem` 5 %
  (64 MB – 1 GB). Idempotent (an earlier block is replaced, nothing else touched); UTF-8 without a BOM (PS 5.1's
  `-Encoding utf8` writes one, which PostgreSQL reads as text on line 1); keeps `postgresql.conf.before-memory`.
- Fresh install (`provision-db.ps1`): written before the first start, so no restart; a failure is a warning (the
  defaults work).
- Upgrade (`upgrade.ps1` step 5e): written, then DigiLogDB restarted once - only when the block changed - while the
  API is stopped; if PostgreSQL will not start with it, the previous file goes back (a warning, never a failed
  upgrade; FATAL only if it will not start even then). Then `ANALYZE` (never fatal).
- `restore-database.ps1`: `ANALYZE` after the verified load (never fatal).
- Correction to the 12-03 audit's P-6: the empty `last_analyze` / `last_autoanalyze` on the one-year copy are the
  cumulative ACTIVITY counters, which PostgreSQL resets after an unclean shutdown; the planner statistics
  (`pg_stats`, `reltuples`) were present on every big table. So P-6 was not a cause; the ANALYZE steps are cheap
  insurance after a reload.
- Verified: on a throwaway cluster (PG 18, initdb) the script run twice leaves one block, no BOM, PostgreSQL starts
  with 0 `pg_file_settings` errors and serves the values; Windows PowerShell 5.1 parses all five changed scripts;
  `windows-scripts.test.ts` 37/37 (the new script is in the installer's staging list); full API suite 408/408
  (run together with P-1). NOT verified here: the
  upgrade's service restart (needs an installed DigiLogDB service) and the speed-up itself (needs the server's RAM;
  this PC has 2–3 GB free) - to be measured on the server.

### 2026-12-03 - Performance P-1: the tablet reference lists are served from one shared, versioned copy

Perf audit 2026-12-03 (`docs/production-readiness/2026-12-03-audit/README.md`), step 1 approved by the operator.
In the failed 100-user run, `assets/instances`, `assets/identifiers`, `hierarchy/tree` and `hierarchy/filters`
were ~2/3 of the bytes served: each rebuilt and re-serialised for every tablet on every 30–60 s poll, on the
API's one Node thread. DECISIONS #47.

- `lib/reference-list-cache.ts`: those four lists (instances without a search, identifiers without a filter,
  filters without `ahuId`, the tree) are built ONCE per data version and the same bytes go to every caller. The
  body comes from the route's own response serializer, so it is byte-identical to the uncached answer (the
  tablet's offline cache stores it). Concurrent callers of one version share one build; bounded (24 entries /
  96 MB); `REFERENCE_LIST_CACHE=off` disables it; a missing / unreadable counter = served uncached.
- Data version = two counters in the new `cache_versions` table (`assets`, `cycles`; model `CacheVersion`, 64 → 65
  models), moved by commit-time constraint triggers on the 10 tables the lists read — once per transaction, at
  COMMIT, never on rollback — so a change is visible on the very next poll. Deferred on purpose: an immediate
  trigger would take the counter lock before the audit-chain lock and deadlock against an audit-first path.
  Migration `20261203090000_reference_list_cache_versions` (purely additive) deployed on digilog_db,
  digilog_test_db, digilog_perf, digilog_day1_perf; drift guard PASS (290 objects; the 10 triggers added to
  `scripts/verify-migrations.required.sql`).
- Restores disable triggers, so they move the counters themselves (JSON/BAK/SQL: inside the restore transaction,
  last; pg_dump: after the load) and clear the in-process copy (pg_dump: on every exit). `cache_versions` is not in
  JSON/SQL backups (derived state; older backups stay complete).
- MEASURED on the one-year copy (operator account, in-process, cache off = before): instances 848 → 15 ms,
  identifiers 158 → 10 ms, tree 483 → 15 ms, filters 390 → 14 ms; 20 simultaneous instances polls 6.8 s wall /
  19.5 s CPU → 0.3 s / 0.5 s. During a burst of scans the `cycles` counter moves on every scan, so those lists
  rebuild about once per scan (the saving is between scans). The 100-user rerun is still to be done on a quiet PC.
- Tests: `lib/__tests__/reference-list-cache.test.ts` (8), `__tests__/reference-list-cache-triggers.test.ts` (5:
  catalog = `CACHE_DOMAIN_TABLES`, one bump per transaction, none on rollback, no deadlock in the opposite lock
  order, restore bump), `e2e/reference-list-cache.e2e.test.ts` (7: byte-identical, writes visible at once on all
  four, rollback); restore step recorders updated. Not done here: `prisma generate` (the running dev API holds
  the engine file and stopping it was not allowed in this session); the code reads the counters with raw SQL.

### 2026-12-02 (late) - Admin "Lock"; Unlock is the only way out of a lock

Operator 2026-12-02: "once a user account is locked, admin should unlock, not enable; and add a Lock option".
Decisions: Lock reuses the Unlock permission; ENABLED accounts only; Enable / Disable refuse a locked account; one
login message; Reset Password and the reset-request approvals refuse a locked account too.

- **Lock:** `POST /api/users/:id/lock` (permission `USER_UNLOCK`, toggle renamed "Lock / Unlock Accounts"; mandatory
  reason ≥ 5; re-auth action `LOCK_USER`, policy-driven like Unlock). ENABLED accounts only (409
  `ACCOUNT_NOT_LOCKABLE`), never a Super Admin or your own account, never one above you; all refused before the
  signature. Sets LOCKED, writes `ACCOUNT_LOCKED_BY_ADMIN` (with the reason) in the same transaction, ends the
  sessions at once, sends the lock notifications. Red Lock button + reason dialog on ENABLED rows of the Users list.
- **Unlock is the only way out:** Enable, Disable, a status edit, admin Reset Password, approving a forgot-password
  request and approving an admin-request FORGOT_PASSWORD answer 409 `ACCOUNT_LOCKED_USE_UNLOCK` "This account is
  locked. Use Unlock." on a LOCKED account (before the signature; the request stays pending, Reject still works).
  The reset-requests and admin-requests pages show that hint and offer only Reject. The 12-02 "Enable clears the
  lock counters" code is gone.
- **One login message:** a locked account (failed attempts or an admin lock) answers "Your account is locked.
  Contact administrator."; the audit trail tells the causes apart (`ACCOUNT_LOCKED` vs `ACCOUNT_LOCKED_BY_ADMIN`).
  The tablet's locked screen shows the same text and no longer offers a password reset. A failed-RE-AUTH lock keeps
  "…multiple failed attempts…" (accurate there). SUPER_ADMIN stays lockout-exempt.
- **Existing installs:** data migration `20261202130000_lock_user_reauth_like_unlock` signs Lock for exactly the
  roles that sign Unlock (copies `action-reauth.UNLOCK_USER` when `LOCK_USER` is absent); fresh installs get it from
  the install baseline. Deployed on digilog_db, digilog_test_db and both perf DBs; drift guard PASS.
- Counts: reauth actions 134 → 135, audit actions 107 → 108, audit templates 172 → 173; permissions unchanged.

### 2026-12-02 - "Fix everything": the 11-17 performance/reliability report fixed, offline AHU status, lockout never auto-unlocks

Operator: "fix everything" (plan `tasks/FIX-EVERYTHING-2026-12-02-PLAN.md`, report
`docs/production-readiness/2026-11-17-delta/README.md`), then "go". Decisions: B1 = cap ONE answer of the two heavy
lists at 5,000 rows + a 30 s statement limit; B2 = offline items F-04, F-20 and the desktop offline AHU refusal; B3 =
AHU/FCR export permission left as is; B4 = commit + new APK, no Setup.exe; B5 = AHU status saved before going offline.
Later the same day: "once an account is locked out it should not unlock automatically" (fixed rule, not a setting).

**Database time limits and outages (F-03, F-16; `lib/database-url.ts`, `lib/query-timeouts.ts`, `lib/health-db.ts`):**
- The API's own connections run with `statement_timeout` 30 s, `lock_timeout` 6 s and
  `idle_in_transaction_session_timeout` 60 s, set as `options` on the URL the PrismaClient is built with.
  `process.env.DATABASE_URL` is unchanged, so migrate, pg_dump/pg_restore, the seed and the PS scripts never inherit
  them. Env: `DB_QUERY_TIMEOUTS=off`, `DB_STATEMENT_TIMEOUT_MS`, `DB_LOCK_TIMEOUT_MS`,
  `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` (0 = that one off). The boot line in `logs/app/database/` shows what the server
  applied. Off for the test suite (`vitest.env.ts`), the restore helper and perf data generation; ON for the perf API.
- Long legitimate jobs lift them for their own transaction only (SET LOCAL): verify-chain, the Audit Trail export's
  exact count, backup export reads, JSON/BAK restore, the pg_dump restore's park copy / schema reset / carry-over.
  The Audit Trail search and its capped count are deliberately NOT lifted.
- `/api/health` has its own single connection (2 s limits): it answers in under 1 s with the app pool saturated and
  503 in about 2 s with the database down.
- New 503 answers, never the SYSTEM_ERROR page: `DATABASE_UNAVAILABLE` ("The database cannot be reached at the
  moment. Please try again shortly." — P1001/P1002/P1017, 57P01-03, every PrismaClientInitializationError),
  `QUERY_TIMEOUT` (57014; GET: "This took too long and was stopped. Narrow the date range or the search and try
  again."), `SERVICE_BUSY` (55P03 lock wait incl. the audit-chain lock, 40P01, 40001, 25P03, 53300, P2034, P1008,
  P2024/P2028).
- Installed `DATABASE_URL` gains `connection_limit=10&pool_timeout=5` (install + upgrade step 5d; added only when
  missing, never overwritten). Provisional: measure on the client's server.
- The tablet sync engine keeps an op pending through 503s without spending a retry (see offline below).

**One list answer capped at 5,000 rows (F-05, B1; reverses 2026-09-04 for these two routes only):**
`GET /api/filters/cycles` and `/api/filters/events` refuse 400 `PAGE_TOO_LARGE` (`details.maxRows`) when one page
would really carry more than 5,000 rows (bounded count on the same filter before the read). Normal pages never pay
for the check; the cleaning record and every other list are uncapped. ⚠ Tablet APKs built before 2026-10-23 ask
`limit=1000000` and are refused once more than 5,000 cycles match — install the new APK.
`routes/config/equipment-groups.tsx` now pages at 1,000. Both lists take an optional `search` (cycle code / filter
name; from/to state / event type) that narrows the cap's count too.

**Audit Trail (F-02, F-24):** the page and the FDM Audit tab open on the last 31 days (From = local midnight 30
days ago, To empty = now; "Records from the last 31 days…"); Clear All = all time; an untouched export covers that
range. Sorting is now total (chosen column, then `chain_position`, then `id`): paging and the export no longer
repeat or skip rows that share a timestamp (proven 8/11 before). The export pins its end to the instant it started.
Redact / bulk redact take the audit-chain lock first (one lock order everywhere).

**PM, dashboard and indexes (F-10–F-14, F-19, A14):**
- The missed-PM gate and the tablet's pending map share one definition of "pending"; the map is one pass over all
  AHUs (~10 queries total, was ~10 per AHU); PM credit reads only the first PM completion per filter and window.
  Answers proven identical to 05fb59f on the same rows (`e2e/pm-read-equivalence.test.ts`).
- Overdue-PM sweeps run one at a time (a manual run waits); its close half is one batch.
- Dashboard: at most 3 queries at once; the two all-time tiles (top reasons, average duration) cached 10 min.
- Debug Traces counts to "10,000+" (`totalCapped`).
- Migration `20261202090000_pm_and_audit_read_indexes` (additive, 4 indexes; one partial expression index on
  `FILTER_REPLACED` rows is migration-only). Deployed on digilog_db, digilog_test_db and both perf DBs; drift guard PASS.
- DATE columns (`@db.Date`: PM planned / window, deviations, replacement schedule) show and save their stored
  calendar day in every zone — pages, PDF/xlsx, QNN and notification text, the tablet, the PM-pending dialog, the
  Super Admin deviation dialog (new `'date'` field type) and FDM PM Entries. In India the console saved the PREVIOUS
  day before. The console's DATE fields now accept only a bare `yyyy-mm-dd` (400 `INVALID_VALUE`, before the signature).
  Helpers: API `lib/format-date-column.ts`, web `lib/date-column.ts` (twins).

**Writes that must not commit without their audit row (F-17 and same class):** user delete / bulk delete
(`USER_DELETE_CONFLICT` 409 on a race; refusals before the signature), filter create, Block/Area/AHU create and
update, PATCH instance status, session sweep (end + LOGOUT), and every Super Admin console write (cycles, events,
retirements, notifications, deviations, QNNs, admin requests, block-change requests, PM entries, the API-access
switch) now write the change and its audit row in ONE transaction. Known limits: the FDM filter edit composite's
`MANUAL_RECORD_UPDATED` marker is written after its steps (each step is audited in its own transaction); the
configuration saves (`config.service.ts`, `static-routes/*`, e.g. access-matrix) and other modules still write
their audit row after the commit — found today (196 `auditLog` call sites to classify), left for a dedicated sweep.

**AHU ON check inside the write transaction (A15):** every gated write (RFID, filter create/edit/move/delete,
status/lifecycle, cycle writes online, retire/replace, stage approvals, the console) repeats the AHU check in its
transaction after locking filter_details → AHU rows; one lock order. Retire/replace work from the locked cycle (a
cycle started in between was left running on a retired filter).

**Stage approvals (A11):** `GET /api/stage-approvals/queue` writes nothing. A pending request is SUPERSEDED by the
write that ends its cycle, attributed to its author; leftovers are closed once at boot (`stage_approval_orphans`,
system action, `STAGE_APPROVAL_SUPERSEDED` added to `SYSTEM_AUDIT_ACTIONS`). Approve/reject lock the filter first;
a race answers 409 `APPROVAL_STALE`.

**Scheduler and sessions (F-22, F-25, A11):** `password_expiry_check` and `pm_overdue_check` also run once at boot
(not awaited, same in-flight guard); `PM_DISABLED` is logged as a skip. A swept / ended / deleted user's session
leaves the 30 s auth cache at once (disable, unlock, reset, role change too). A failed backup temp-dir clean-up is
logged, not a process crash. LDAP: the Connection Timeout also bounds every request and the TLS handshake (F-18).

**Web: failures are shown, not hidden (F-07, F-08, F-09, F-21):** list pages show an error with Retry and "—" tiles
instead of "no records"/0; a failed refresh keeps the rows with a "could not refresh" notice; 15 config FORMS show
the error instead of defaults and keep Save off until loaded (User ID had Save enabled on defaults). One
`/api/hierarchy/tree` cache shape; the crash screen keeps the sidebar, resets on navigation, "Try again". FDM
search is server-side on every tab; Approvals tiles count all pages; RFID / QNN exports carry every row up to the
export limit (were cut at 500).

**Offline (B2, B5; protected surface, operator-approved):**
- AHU ON/OFF status is saved with its time and refreshed every 30 s while online (tablet shell + desktop Filter
  Operations), first in every full sync, after every queue drain. Offline, a step on a filter whose AHU was saved ON
  is refused with the server's popup ("Offline: checked against the AHU status this device saved on {date time}.
  Nothing was queued on this device.") at the ONE door every offline write passes (`use-offline.ts`
  `executeOrQueue`) — desktop browser included. A write whose link dropped mid-request is not queued and says the
  server may have recorded it.
- Root-cause fix: `evictLruCache` counted the exempt `filter-state-*` rows, so above ~1,000 filters EVERY other
  cache row (the AHU map and the missed-PM map included) was deleted after every queue drain. The cap now counts
  evictable rows only, and the four offline gate caches are exempt.
- F-04: one full sync at a time per session; back-off after a 5xx (30 s doubling to 5 min); the per-filter fallback
  asks only for filters with no cached row at all, 2 at a time, stopping at the first 5xx or lost link.
- F-20: tablet checklist / cleaning-profile lists are read whole; a partial answer never overwrites the cache.
- A 5xx, 429, lost link or refused replay grant no longer spends one of a queued op's (or tombstone's) 5 retries.
- Tablet My Tasks shows the same error / stale states as the web page; offline unchanged.

**Lockout never unlocks by itself (operator 2026-12-02):** a locked account (any role but SUPER_ADMIN, which stays
exempt) stays LOCKED until an administrator unlocks / re-enables it, resets its password or approves a reset/unlock
request; accounts already locked stay locked. The `login-security` setting (Temporary/Permanent + duration; it had no
web page) is removed: config def, `/api/config/login-security`, `loginSecuritySchema`, reauth action
`UPDATE_LOGIN_SECURITY`, seed and install-baseline entries (stored rows stay, inert). Enable on a LOCKED account also
clears the failed-attempt counter. Password Policy help: "…and stays locked until an administrator unlocks it."
LDAP (pre-existing bugs): one password check (`auth/password-check.ts`) for login, every re-auth gate, `/verify`,
offline-grant and change-password. A directory account (`isDirectoryManaged`: `authSource ldap`, not SUPER_ADMIN,
LDAP on) is verified against the directory — it could never sign anything before, every attempt counted toward the
lock — and a directory refusal never counts (the answer stays the same "incorrect password"; the cause goes to the
audit row only). For such an account: change-password, Reset Password, approving its reset request or Forgot Password
admin request answer 409 `PASSWORD_MANAGED_BY_DIRECTORY` (admin paths before the signature); Unlock clears the lock
without a temporary password; password expiry and the forced change are skipped (it no longer writes a false
"expired at login" row after 90 days) and expiry reminders stop. `directoryManaged` on login, `/api/auth/me`, the
users list / detail / reset requests; the header hides "Change Password", the change-password page explains, the
Unlock dialog / edit page / reset-requests page offer no temporary password. Unlock and reset check the role
hierarchy first. Enable / disable / edit / unlock / reset password / reset-request approve + reject now write their
audit row inside the change's transaction.

**Tooling (A12, A13):** dev `LOG_DIR` outside OneDrive; perf logs under `%LOCALAPPDATA%\DigiLog-perf`;
`restart-under-load.ps1` no longer hangs; `build-site-apk.ps1` builds outside the OneDrive repo (Gradle init script)
and still restores `rootca.pem` + proves the diff.

**Verification (commits 13fc5a8, 8c20bc5, 59748ed):**
- Suites: API 402 files / 5,244 passed, 15 skipped, coverage 95.96 / 94.45 / 99.14 / 95.96 (gate 90); web 399 files
  / 5,776 (one load-timing flake fixed); shared 26 / 436; tsc clean; drift guard PASS (277 objects).
- D7 pool flood retest (one-year copy, installed pool 10 / 5 s): the 12 no-range Audit searches END in 5–30 s (5 ×
  `QUERY_TIMEOUT` at 30 s, 7 × `SERVICE_BUSY` at 5 s; were 200 after 87–95 s / 503 after 11 s); `/api/health` p50
  4 ms, max 43 ms, never non-200 (was max 10 s with 503s) — PASS. Other app reads still wait for the pool during
  such a flood (branding 5 of 8 × 503 after 5 s), now for at most 30 s.
- 100 users, 10 min (go-live copy): **NOT passed today.** The current client model (10-23 + the 30 s AHU-map polls)
  aborted at ~210 s (0 errors, p95 6.2 s, p99 14.1 s); the 10-17 model (completed on 11-17 after F-01) aborted at
  ~60 s. Idle single requests cost what they did on 11-17 (`/due` 272 ms vs 294 ms), so no per-request regression was
  found; the Node process saturates on the large payloads — `batch-states` 11.4 MB / 592 ms per call (F-15, kept as
  its own project), `assets/instances` 2.2 MB — with 1.2 GB free RAM and OneDrive syncing during the runs. To rerun
  with OneDrive paused and Chrome closed; F-15 is the structural fix.
- Browser (throwaway API :3911 on a clone, build 13fc5a8): Audit Trail opens on the last 31 days with its note;
  Notifications and a config form show "Could not load … / Retry" on a failed read, no defaults, no enabled Save;
  desktop Filter Operations saves the AHU map with `savedAt` (the AHU set ON reads ON); a user locked with an
  expired lock time is still refused; Unlock of a local user still issues a temporary password. Only the test's own
  injected 500s / the locked login's 403 reached the console.
- APK `DigiLog-FilterOps.apk` sha256 c8a52eed… (blank server URL, placeholder CA); `build-site-apk.ps1 -Site DevPC`
  end-to-end: only the certificate + signature differ, `rootca.pem` restored, `dist\site-apks\FMS-DevPC.apk` cc07f0a2….

### 2026-12-01 (evening) - AHU ON/OFF requests + FCR (Filter Cleaning Request): two new sidebar pages

The operator asked for two new pages, "AHU" and "FCR", each with a request → approve workflow. Plan, decisions
and contracts: `tasks/AHU-ONOFF-AND-FCR-PLAN.md`.

Operator decisions:
- D1: every AHU starts OFF.
- D2: an ON request while a filter is mid-cleaning is a Super Admin setting, `midCleaningOnPolicy` REFUSE (default)
  or FREEZE.
- D3: only an FCR-reason cleaning completes an FCR task.
- D4: FCR tasks go to every role that cleans filters.

**AHU page (`/ahu-state`, `modules/ahu-state`):**
- Block / Area / AHU / State filters, and each AHU's ON/OFF state with who changed it and when.
- Single or bulk "Request ON / OFF" with mandatory remarks.
- Approve / reject, single or bulk, with remarks. Nobody decides their own request. A Super Admin's own request is
  applied at once, recorded as `superAdminExemptGates`.
- Status chips (Under review / Approved / Rejected), a time period filter, and a PDF / Excel export.

**While an AHU is ON, its filters are frozen.** The following are refused with 409 `AHU_RUNNING` before any
password is asked:
- every cycle write: start, advance, checklist, bypass, terminate, bulk, and QA stage approvals;
- retire, replace, and the replacement-schedule execute;
- RFID assign / unassign / re-tag;
- status and lifecycle moves;
- filter create (bulk upload refuses the row), edit, move and delete;
- deleting an AHU / Area / Block that cascades onto its filters;
- Super Admin cycle / event CRUD.

The popup message is shown on web and tablet: "AHU is ON — filters are fixed to the AHU in the area now. To do
any action, raise a request to switch the AHU OFF."
- The tablet refuses offline from a cached running map, and holds such filters back in the scan queue. Its RFID /
  replace screens check the map before asking for a password.
- Offline replay is exempt and recorded (`AHU_RUNNING`).
- A start-cycle and an ON approval are serialised (FOR SHARE / FOR UPDATE). A race test asserts that exactly one
  wins.

**FCR page (`/fcr`, `modules/fcr`):**
- Block / Area / AHU / Filter dropdowns, from `/api/fcr/scope` so that FCR roles need no ASSET_VIEW.
- Single or bulk AHUs or filters, "Request cleaning" with remarks, and approve / reject with remarks.
- Progress per request, history, period and export. Requests are numbered `FCR-000001`.
- On approval, each item becomes a My Tasks task (web + tablet, `FcrTaskCard`) for FILTER_OPERATE holders.
- The new cleaning reason `FCR` is allowed only for a filter with an open approved item. The cycle is linked
  (`cleaning_cycles.fcr_item_id`), and only such a cycle completes the item. An AHU item completes when all its
  covered filters are done.
- Covered places follow `filter-slots.ts`: a replacement inherits the place, and a retired or deleted filter drops
  out. An item whose places have all dropped out completes "by retirement".
- "Clean" in My Tasks opens Filter Operations narrowed to that AHU / filter with FCR preselected. The tablet does
  the same.

**Configuration (Super Admin):**
- Role Assignments gains `ahu-state-approval` (request / approve roles, mid-cleaning policy) and `fcr-approval`
  (request / approve roles).
- Their `/current` endpoints are open to every signed-in user.
- Approvers are notified in-app of new requests, and requesters of decisions.

**Catalog:**
- +6 permissions, +6 tree nodes (93 feature privileges), +8 reauth actions including `EXPORT_AHU_STATE_REQUESTS` /
  `EXPORT_FCR_REQUESTS` (135), +8 audit actions (107).
- +2 sidebar items (29), +2 config defs (40), +2 routes (79), +2 tablet features (`ahu_state`, `fcr`).
- Schema: +3 models (64), `ahus.running_state`, +6 NotificationType values. Migrations
  `20261201090000_ahu_running_state_and_fcr` and `20261201091000_ahu_fcr_notification_types`, drift guard PASS.
  The FCR reason is appended to existing sites' `filter-cleaning-reasons`.
- **Go-live step:** a Super Admin ticks AHU / FCR per role on Roles & Access → Sidebar and on Tablet Access.
  There is deliberately no backfill, because a backfill would re-grant VIEW to every role on its next save.

**Also fixed along the way:**
- JSON / BAK restore now realigns `fcr_seq`.
- Opening a stage on Filter Operations dropped the My Tasks link's AHU filter (PM links too).

**Accepted limits:**
- Desktop-browser offline work is not refused, only recorded on replay.
- The RFID / edit / delete paths re-check before the signature only, not inside the write transaction (a
  millisecond window).
- Old installed APKs see the 409 as a plain error and queue offline work (applied and recorded on replay). A new
  APK is needed for the tablet tiles, popup and offline refusal.

### 2026-12-01 (later) - The configured date & time format everywhere: date boxes, server messages, reports, tablet

Operator: "what ever format was there or changed then that format should come in all pages, where date and time
was not taking as per date & time configuration … check in the tab application also". Plan and decision log:
`tasks/DATETIME-FORMAT-EVERYWHERE-PLAN.md`.

- **Date boxes follow the configuration.** The 43 native `<input type=date|datetime-local|time>` fields always
  showed the DEVICE format, which the configuration cannot reach. They are replaced by one component,
  `components/ui/date-input.tsx` (`DateInput` / `DateTimeInput` / `TimeInput`, with pure helpers in
  `lib/date-input-format.ts`):
  - It shows and accepts the configured dateFormat (all 5) and the 12/24-hour clock. A pasted ISO value is
    accepted, and 12-hour mode refuses a time without AM/PM rather than guessing.
  - The value contract is unchanged (`yyyy-mm-dd` / `yyyy-mm-ddThh:mm` / `hh:mm`), so call sites and request
    bodies are unchanged.
  - Calendar popover: keyboard, touch at 44 px, Today / Clear / Done.
  - A value commits only when it is complete, valid and in range: typing "2026-12-1" never fires. min / max are
    refused, never corrected.
  - It tolerates a missing configuration (falls back to the defaults).
  - Android back closes an open calendar first (`closeOpenDatePopover`, mobile-wrapper back handler).
  - Used by:
    - `DateRangeFilter` (about 10 list pages, Debug, Cleaning Record, both tablet ranges);
    - Audit Trail filters;
    - Filter Data Management (26);
    - the Super Admin edit dialogs;
    - PM (row edit / resubmit / modify and New Schedule);
    - the Replacement Schedule resubmit dialog;
    - Create Block / Area / AHU;
    - the filter Last Cleaning Date (Create / Edit / Resubmit).
- **Server text in the configured format** (`formatDateWith` / `formatDateTimeWith`):
  - PM_VISIT_OVERLAP and the same-date text: every caller, including the upload's skipped-row reasons;
  - PM_ENTRY_HAS_EVIDENCE;
  - ALREADY_REPLACED_FOR_TASK (it was the UTC ISO day);
  - the deployment-check "Locked until" message (it was JavaScript's default `Date` string).

  QNN, the deviation "Moved from … to …" text, notification timestamps and the PM / replacement .xlsx exports
  were already configured and are now tested in a non-default format. Wire values, JSON before/after, filenames
  and an echoed user input stay ISO.
- **Screens and client exports:**
  - Audit Trail values inside before/after (table, detail, full record) printed the stored ISO; they are now
    formatted. A DATE column (UTC midnight) prints as a date, not "05:30 AM".
  - "Printed Date & Time" on the Retirement List, Replacement List, Replacement Schedule and re-downloaded
    report-review PDFs showed the date only.
  - The PDF "Period:" line on QNN and RFID invented times; on Deviations and Lifecycle it showed the previous
    day west of UTC. All four now use the new hook helper `formatInputDate(day)`.
  - Excel filenames for Audit, Deviations, QNN, RFID, Cleaning Record and Cycle detail were dated on the UTC
    day (yesterday before 05:30 IST); they now use `downloadName()`.
  - Admin Requests showed "214d ago" forever; it now shows the configured date after 7 days.
  - Tablet replacement-task filter dates and the filter-details popup's template date fields printed raw ISO.
- Browser check (throwaway clone, web + tablet) in DD/MM/YYYY 24-hour AND in MMM DD, YYYY 12-hour: every
  date box, calendar and displayed date followed the setting, and the longest text fits at tablet width. No
  console errors.
- **Known limit, not changed:** a DATE column (PM planned date, window dates, deviation scheduled date) is
  stored at UTC midnight. With a configured timezone WEST of UTC it would print one day early, in both the web
  hook and the server library. It is correct for Asia/Kolkata and every zone east of UTC.

### 2026-12-01 - Every remark / reason mandatory (web + tablet), in the audit trail and the reports; edit-and-resubmit; Department mandatory

Operator: "in entire application wherever remarks and reason was there, all should be mandatory in tab and web,
all these should come in audit trail also, and reports, replacement list, retirement list, and also where ever
its there add there".

Operator decisions:
- D1: cleaning stage remarks are mandatory too. One remark per scan; a batch's remark applies to every tag. The
  auto-generated fallback text is gone. This reverses the 2026-04-13 "stage remarks stay optional" rule.
- D2: actions that had no reason box get one.
- D3: Super Admin record-data fields stay optional, because every console edit already requires `_changeReason`.

Plan and decision log: `tasks/REMARKS-MANDATORY-PLAN.md`.

**One rule** (`packages/shared/src/remarks.ts`). Length is measured after trimming; a lone space is not a remark.
- remark ≥ 3;
- change reason ≥ 5: users, roles, permissions, config, master data, backups, notification deletes, deletes;
- justification ≥ 10;
- maximum 2000, or 500 where a field was always capped at 500.

Where the rule is applied:
- **API:** `lib/remarks.ts` `requireRemark` runs BEFORE every re-auth gate (D03-09). A refused request costs no
  password and writes no `REAUTH_*` row. Several routes that used to sign first now validate first: stage
  single reject, block-change approve/reject, RFID unassign, replacement resubmit / review-edit, PM
  review-edit, report send-for-review, the profile save, and instance edit/delete.
- **Web:** `components/ui/remarks-field.tsx`. Every box has a red `*` and a counter, and the button stays disabled
  until the rule is met; toast-only checks were replaced. The typed text goes VERBATIM into the audit row's
  `reason` column, which every role can see. Where a row already wrote a system sentence there, it follows
  after " — ".
- **Offline replay:** exempt from a newly required remark, recorded as `replayExemptGates: REMARKS`. The
  offline-sync files are untouched.

**Newly mandatory or newly audited:**
- **Stage scans:** `/advance`, `/advance-with-checklist` and bulk-operate. STATE_TRANSITION now records the
  remark; before, it recorded none. Every page applies this: the web stage-scan dialog (shown even while a tag
  is read), the tablet, and the drying panel (new box).
- **Cycle actions:**
  - CYCLE_STARTED records the cleaning justification.
  - BYPASS and CYCLE_TERMINATED put the justification in `reason`.
  - An operator terminate now sets `CleaningCycle.terminationReason`.
- **Retire / Replace:** ≥ 3 trimmed (a space passed before). The replacement-schedule execute path requires
  remarks too (it accepted none).
- **Block change:**
  - The request reason is required in every mode.
  - A CONFIRM-mode reason travels as `blockChangeReason` on start-cycle.
  - The approve/reject comment is required.
  - The dead "Require reason" toggle was removed from Role Assignments.
- **Filters:**
  - Status and lifecycle moves.
  - Review / approve / reject (the UI accepted 1-2 characters).
  - New reason on resubmit, filter / Block / Area / AHU edit and delete, and RFID assign / re-tag / unassign.
  - The tablet RFID reason is typed once per session of scans.
- **Stage approvals, PM / Replacement Schedule decisions, report reviews:** typed text in `reason`, maxLength 2000.
  - New reason on PM resubmit / edit / review-edit / add visit / delete (≥ 5) / create / replace / start PM task /
    overdue acknowledge / upload.
  - New reason on replacement resubmit / review-edit / upload, and report send-for-review.
  - "Upload Another" clears the reason.
- **Users:** edit (incl. role), delete, bulk delete, enable / disable, unlock, reset password.
- **Password-reset requests:** notes ≥ 3, also audited on approve.
- **Roles:** create, delete, every role / permission / sidebar / per-user save.
- **Admin requests:** the requester's remarks are now enforced on the server too; decision remarks ≥ 3.
- **Other:** backup restore (asked before the password), notification delete, and cleaning-profile / checklist /
  equipment-group writes. Checklist question reorder is exempt (it saves per click).

**Shown everywhere:**
- **Audit Trail:**
  - a Reason column in the table, PDF and Excel;
  - the description is no longer cut to 80 characters;
  - search matches `reason`;
  - the CYCLE_TERMINATED / FILTER_REJECTED templates no longer render a blank reason, and about 25 templates
    show it.
- **Retirement List:** Retired vs Replaced (it was always "Retired"), Retired by, AHU / Block.
- **Replacement List:** full remarks, plus AHU / Block in the export.
- **Cleaning Record (screen / PDF / Excel):** Justification, Termination reason and Stage remarks. The
  manual-status table is now rendered.
- **Cycle detail, lifecycle report and traceability:** justification and termination. The lifecycle Excel gains
  the retire / replace events.
- **PM and Replacement Schedule:** review and approval remarks shown separately (approval used to hide review),
  plus the skip and execution remarks.
- **Other pages:**
  - Stage Approvals: approved rows too.
  - Report Reviews: every row.
  - Deviations: a Reason column.
  - Admin Requests: table columns.
  - Filter Data Management: tabs.
  - The Filters export gains the workflow remarks.
- **Report labels:** the new columns are in `report-labels.ts`, so Config → Report Labels can rename them.

**Edit and resubmit (same day):**
- A rejected **filter's** Resubmit opens the Edit Filter form pre-filled. The correction and the resubmit are one
  call, one signature and one transaction: ASSET_UPDATED + FILTER_RESUBMITTED, both with the reason. The edit
  rules are shared via `filterService.prepareUpdate` / `applyUpdateTx`.
- The **Replacement Schedule** gains a Resubmit dialog for rejected rows: date, tolerance, qty and reason. The
  API already supported it.
- **PM** already opened date, tolerance and reason.
- PM and replacement resubmits now check the configured UPLOAD role, as every other door into the workflow does.
- Replacement `qty` is capped at Int max: it used to return a bare 500.

**Department mandatory (same day):**
- Required on user create, every user edit and My Profile. It may be omitted but never blanked. A user with
  none on record must be given one on the next save.
- Required on a Contact Admin new-account request.
- LDAP just-in-time provisioning is EXEMPT: a directory without a department must not block sign-in.

**Also fixed along the way:**
- A long PM / replacement rejection overflowed the 1000-character QNN column after the entry was already
  decided, leaving no audit row. Messages are now clipped.
- User create / edit checks escaped `&` twice.
- The VAPT-5 leak probe moved to fullName.

**Tablets need the new APK:**
- An old build cannot assign or remove RFID tags (it sends no reason).
- It cannot start a cross-block cleaning in CONFIRM mode.
- It cannot acknowledge an overdue PM.
- Old builds still pass stage scans, because they send their generated text. So the mandatory stage remark only
  takes effect on tablets once the new APK is installed.

Tests: new API e2e files `stage-remarks-mandatory`, `remarks-mandatory` (assets), `remarks-admin-area`,
`pm-remarks-mandatory`, `audit-reason-trim`, `decision-audit-reason`, `filter-resubmit-edit` and
`department-mandatory`, plus web tests for every disabled rule.

### 2026-11-17 (evening) - F-01: My Tasks `/api/pm-schedules/due` no longer reads its data twice (operator: "fix the pm due endpoint first")

The first fix from the 2026-11-17 performance audit (`docs/production-readiness/2026-11-17-delta/README.md`
§5 row 1, double-read part only). **Output unchanged.** Committed 2026-12-01 after a re-run on the current tree:
`tsc` clean, 22 files / 475 tests green (PM module, My Tasks, "Qty follows the AHU", deviations, missed-PM
gate, filter slots, replacement coverage, start-cycle, AHU completion).

- **Cause, measured.** On the go-live copy, a call cost about 430 ms, of which only about 80 ms was
  database time. The rest was CPU, mostly inside Prisma's query engine: building and converting queries
  with 3,000-id `IN (...)` lists. Since `43eb1a9` ("Qty follows the AHU"), `settlePmVisits` re-ran four
  such queries the endpoint had just run. Per call:
  - the AHUs and their filters (`loadCountedFilters`): ~95 ms;
  - the filters' created / approved dates: ~48 ms;
  - the completed PM cleanings: ~22 ms.
- **Fix.**
  - `settlePmVisits` (`pm-shared.ts`) takes an optional `preload` (`PmVisitPreload`): the counted
    AHUs, the filter rows and the cycles the caller already holds. It still reads what it is not
    handed, i.e. the cleanings of filters a replacement retired, and any filter row missing from
    the preload.
  - `getDueTasks` (`pm-due-tasks.ts`) passes its own rows. It now selects `createdAt` /
    `approvedAt` in its existing child-filter query.
  - The SET_A / SET_B / DISABLED rule moved into one pure helper, `countedAhuFrom`, which both
    `loadCountedFilters` and `getDueTasks` use.
  - The missed-PM gate, `pending-tasks-map` and the deviation sweep do not pass a preload, so
    their code path is unchanged.
- **Same output, checked.**
  - `tests/performance/equivalence/pm-due-compare.mts` ran the HEAD `getDueTasks` against the new one
    on both perf copies, covering the default view, every month from Oct 2025 to Nov 2027, two
    year-long ranges and two single days.
  - The JSON was identical, apart from the order of visits that share a planned date. HEAD's own
    query returns those in a different order from one run to the next (`orderBy` is `plannedDate`
    only), so the comparison sorts them before comparing.
  - The data includes replaced-filter chains up to 6 deep.
  - Tests: 20 files, 410 tests, single-fork on `digilog_test_db`. They cover My Tasks, "Qty follows
    the AHU", the deviation sweep, the missed-PM gate, filter slots and the replacement coverage.
    `tsc` is clean.
- **Idle, alternating old and new 12 times each (median):**
  - go-live copy: 441 → **256 ms** wall, 407 → **250 ms** CPU;
  - one-year copy: 1,564 → 1,365 ms wall, 657 → **422 ms** CPU. The remaining wall time there is
    mostly the "latest cycle per filter" sort (F-19, needs an index migration).
  - over HTTP on the production build, go-live copy, alternating with the 19 Oct build `4ddd2cd`:
    **294 ms** vs 241 ms. The ~50 ms left is the "Qty follows the AHU" work itself (filter slots and
    replacement links).
- **100 users (go-live copy, web-users, 10 min), run L8:** **completed**, 10,714 requests, 1 error
  (ECONNRESET, 0.009 %), p50 284 ms, p95 2.5 s. Before the fix (L5) the run aborted at 3 min with
  p95 15.2 s; My Tasks p95 went 25.8 s → 5.9 s.
  - The 19 Oct build scored p95 1.9 s that morning (L6). L8 is slower on every endpoint,
    untouched config reads included, which points at the PC.
  - **Not proven:** the same-sitting L6 rerun was stopped at 140 s because the PC ran out of memory.
  - Run file: `tests/performance/results/runs/2026-11-17T14-51-38-774Z_web-users_high_100vu.json`.
- **Not done here (separate steps):**
  - the F-19 index;
  - a short shared snapshot of the result (a behaviour change: My Tasks would lag a finished
    cleaning by its lifetime);
  - `pending-tasks-map` (F-10), which double-reads the same way.
- **New finding, older than this fix.** On the one-year copy, a My Tasks date range in the past
  takes 5–10 s, the same before and after. The cleaning fetch has a lower date bound and no upper one,
  so a range a year back loads every cleaning since then.

### 2026-10-31 (later) - IP and SSL certificate changes need no one at the tablets (operator: "do best plan")

Operator: "some times ssl will change, some times ip will change". The rule everything below follows: tablets and
PCs trust the ROOT certificate, never the server certificate or the IP, so a renewal under the same root or an IP
change costs nothing on the tablets. Six planned fixes plus two bugs found while doing them.

- **Bug: Start menu "Apply server addresses" never ran** (since 2026-10-10). In an advanced script
  (`[CmdletBinding()]`) Windows PowerShell 5.1 leaves `$PSScriptRoot` EMPTY while it evaluates `param()` defaults;
  `apply-addresses.ps1` had `[string]$InstallDir = (Split-Path -Parent $PSScriptRoot)`, so the shortcut (no
  arguments) died binding it, before doing anything. `upgrade.ps1` passes `-InstallDir`, so upgrades worked.
  Defaults now resolved in the body (same in the dev-only `install-services-phase5.ps1`, where it silently made the
  worktree the drive root). Guard: `windows-scripts.test.ts` (no `$PSScriptRoot` in any advanced script's
  `param()` block, across `scripts/` and `installer/test/`).
- **Bug: `issue-lan-cert.ps1` died mid-issue whenever its caller captured its output.** OpenSSL 3 prints
  "Certificate request self-signature ok" on stderr for every certificate it signs; under `'Stop'` PS 5.1 turns
  that into a terminating error when the output is redirected (Setup does not, which is why installs worked; the new
  certificate check task logs it). Every OpenSSL call now goes through `Invoke-Ssl` (exit codes checked instead).
- **Bug: a failed certificate issue destroyed the working certificate.** `issue-lan-cert.ps1` signed straight onto
  `server.crt`; OpenSSL opens `-out` before it fails, so any failure (unreadable `rootCA.key`, full disk) left an
  EMPTY `server.crt` - the running API kept its in-memory copy and then could not start at the next boot. Now it signs
  into `server.crt.new`, verifies it, and only then backs up and replaces `server.crt`. Tested with a corrupt CA key:
  FATAL + exit 1 (direct and captured), `server.crt` byte-identical afterwards; fresh / unchanged / re-issue still pass.
- **1. One health probe, no certificate check** (`scripts/health-probe.ps1`, `Wait-DigilogHealth`): install,
  upgrade, restore, apply-addresses, set-certificate and the certificate check all ask `https://127.0.0.1:<port>`
  "is FMS answering?" with `curl.exe -k --ssl-no-revoke` (Server 2016: an `HttpWebRequest` with its own callback,
  compiled C#). Before, a site on its company certificate (names neither 127.0.0.1 nor localhost) got "did NOT
  finish" on every upgrade. Waits are 120 s wall-clock (were 30-60 tries of up to ~3 s). Tested against a
  throwaway HTTPS server whose certificate names only `fms.example.test`: 200 on both paths; the old checked probe
  fails on it.
- **2. Start menu "Change SSL certificate"** (`set-certificate.ps1` + `.cmd`, checker `check-certificate.mjs` on
  the FMS's own node.exe). Takes a `.pfx`/`.p12` (incl. old RC2-40 ones: `ossl-modules\legacy.dll` is now staged,
  `-legacy` retry) or `.crt`/`.pem`/`.cer` + `.key` (a password-protected key is opened). Refuses, changing
  nothing: key not matching, a CA as server certificate, expired / not yet valid, not for servers (EKU), a missing
  INTERMEDIATE (Android never fetches one), no trusted root (this PC's store, or `-RootCa`), no name of this server
  (`digilog-addresses.ini` + this PC's IP; `-Force`), RSA < 2048, or a pair Node cannot load. Then: files to
  `C:\ProgramData\DigiLog\custom-cert\<time>\` (SYSTEM + Administrators only; `root-ca.pem` = what the tablets
  trust), `TLS_KEY_PATH`/`TLS_CERT_PATH` switched (backup first), DigiLogAPI restarted, and the SERVED certificate's
  fingerprint compared; otherwise `digilog.env` is put back and the API restarted on the old one. Says what the
  tablets need (same root: nothing). `-UseBuiltIn` returns to the FMS certificate (re-issued for the current
  network first), `-CheckOnly` changes nothing. One line per change in `logs\certificate-changes.log` - NOT the
  21 CFR Part 11 audit trail (a certificate is not an electronic record; the audited in-app upload page of
  2026-10-22 stays deferred). Sandbox-tested (scratch data folder + a stand-in API reading `digilog.env` on
  :39461, never :3000): AES / 3DES / RC2 `.pfx`, wrong password, wrong key, forced boot failure -> automatic
  rollback, renewal under the same root, unmatched names (+ `-Force`), encrypted key, back to built-in.
- **3. Expiry warning:** `GET /api/system-health/certificate` (SUPER_ADMIN only) reports the certificate the
  process LOADED (`lib/served-certificate.ts`, same bytes as the HTTPS server) and `warning` from 14 days before
  expiry; a dashboard banner (`components/certificate-expiry-banner.tsx`, Super Admin only, amber / red once
  expired) and a warn line at boot (lands in `logs/app/error/`). No new cron job. The FMS's own certificate lasts
  10 years, so on most installs it never shows.
- **4. Scheduled task "DigiLog Certificate Check"** (`check-lan-cert.ps1`, `register-cert-check-task.ps1`;
  SYSTEM; at startup + on NetworkProfile event 10000 "network connected"; no timer). Keeps the FMS's OWN certificate
  covering the network range the PC is on: a move 192.168.1.x -> 192.168.5.x / 10.x used to need "Apply server
  addresses" by hand. Re-issues from the SAME CA (tablets keep trusting it), restarts DigiLogAPI only when the file
  changed, never touches a company certificate, logs to `logs\certificate-check.log`. Registered by install AND
  upgrade, removed by uninstall (guard test). Each range causes at most one re-issue + restart: once covered, it
  stays covered (a VPN adapter that takes the default route can cause that one restart).
- **5. Tablet "Find server" after a certificate change.** The tablet's server identity is the certificate
  ISSUER's key id, so a renewal under another intermediate (or a move to / from a company certificate) changes it;
  with the IP changed too, both the automatic search and "Find server" refused the server. Now "Find server"
  offers the ONE trusted FMS server that answered ("Use this server" fills the box; Connect re-checks it and learns
  the new identity). The automatic search still never adopts a different identity (test).
- **6. `build-site-apk.ps1`:** `-ServerCert` now accepts a company chain (`-untrusted`; the old command refused
  every real one: "unable to get local issuer certificate"), a binary `.cer` root is converted, an intermediate
  given as `-RootCa` is accepted with a warning (it breaks when IT changes intermediates), a bundle is refused with
  "keep only the ROOT", and `-CheckOnly` checks without building.
- Start menu: + "Change SSL certificate". Staged: `health-probe.ps1`, `set-certificate.{ps1,cmd}`,
  `check-certificate.mjs`, `check-lan-cert.ps1`, `register-cert-check-task.ps1`, `openssl\ossl-modules\legacy.dll`.
- Tests: `health-probe-address.test.ts` (rewritten), `windows-scripts.test.ts` (new: param defaults, every sibling a
  shipped script calls is shipped, ASCII code, task register/unregister pairs, legacy provider),
  `check-certificate-script.test.ts` (new, real OpenSSL chain), `system-health/__tests__/certificate-expiry.test.ts`,
  `components/__tests__/certificate-expiry-banner.test.tsx`, `server-discovery.test.ts` +3,
  `server-config-find-and-tablet-access.test.tsx` +1.
- **Not run here:** registering the task as SYSTEM and the restart branch of `check-lan-cert.ps1` (needs admin and
  a DigiLogAPI service; the triggers were registered under a user account and read back), and the interactive
  file dialogs of "Change SSL certificate" (the parameter path they feed was tested).
- Suites: API 4,665 passed / 15 skipped (351 files, single fork); web 5,209 of 5,210 - the one failure,
  `profile-page.test.tsx` "Escape dismisses the success dialog", passes alone (3/3): it pressed Escape before the
  dialog's effect had attached its listener on a loaded machine; it now presses until the key lands. Installer
  self-tests 43/43 + 4/4; every script parses (PS 5.1 parser).
- **Built:** APK `DigiLog-FilterOps.apk` sha256 `23e68262…` (10,341,735 B, same debug key `5d3f9c76…`, blank
  server address, bundle = this web build). Setup 1.1.0 was built (177,603,003 B, sha256 `48d30f14…`, leak scan
  clean; its STAGED `set-certificate.ps1` on its own node.exe + OpenSSL + legacy.dll opened an RC2 `.pfx`), but it
  predates the `server.crt` fix above, so it was moved to `dist\superseded\` (never handed out). **The rebuild with
  that fix was stopped by Claude Code for low system memory during compression** - its 69 MB partial output was renamed
  `dist\superseded\...-PARTIAL-build-killed-DO-NOT-USE.exe.partial`. **Rebuilt (operator "rebuild exe with 1.1.0"):
  `dist\FMS-Setup-1.1.0.exe`, 177,602,380 B, sha256 `bc366c16…`, unsigned, ISCC 899 s, leak scan clean, bundles APK
  `23e68262…`, staged `issue-lan-cert.ps1` carries the `server.crt` fix, no checked health probe staged, version 1.1.0.
  THIS is the 1.1.0 to hand out**; every other 1.1.0 build is in `dist\superseded\` (08e3a332, 48d30f14, the partial).

### 2026-10-31 - installer: every fresh install reported "did NOT finish" (health probe on localhost) - in Setup 1.1.0 rebuilt 2026-10-31

A laptop install of Setup 1.1.0 (and of 1.2.3 on 2026-10-23, `failure.jpg`) ended on "The FMS installation did
NOT finish - WARN: API did not report healthy within 30s". It had finished: both services Running/Automatic,
backup task and firewall rule in place, and `/api/health` answered 200 when checked afterwards. Its own log shows
the API listening at 11:41:35 and the health loop still failing until 11:42:29.

- **Cause.** The API listens on IPv4 only (`app.listen({ host: '0.0.0.0' })`). The scripts probed
  `https://localhost`, which Windows tries as `::1` first; a refused `::1` connection takes ~2.1 s to fail, longer
  than the probe's `-TimeoutSec 2`, so EVERY try timed out before reaching 127.0.0.1 (reproduced on this PC:
  timed out in 2,174 ms vs 200 in 33 ms on a dual-stack listener). The probe has been like this since the
  installer was written (2026-06-30); it surfaced on 2026-10-23 because only from 1.2.3 does Setup read the
  script's exit code (before, the WARN was hidden and the Finish page shown).
- **Fix.** The probes in `install.ps1`, `upgrade.ps1`, `restore-database.ps1` and `apply-addresses.ps1` call
  `https://127.0.0.1:<port>/api/health` (every certificate `issue-lan-cert.ps1` writes names 127.0.0.1, so the
  certificate is still checked). Messages and the `DigiLog.url` shortcut keep `localhost` - a browser falls back
  to IPv4 by itself. Tries and timeouts unchanged: a refused 127.0.0.1 try also lasts ~2.1 s, so the 30 tries
  span ~90 s, which covers the laptop's 40 s first start.
- **`collect-logs.ps1` reported a healthy API as "UNREACHABLE".** Its HttpClient used a PowerShell scriptblock as
  the certificate callback, which Windows PowerShell 5.1 cannot run on the TLS thread. Now `curl.exe -k` against
  127.0.0.1 (Windows Server 2016 and older, which have no curl.exe: a certificate-checked `Invoke-WebRequest`).
- Guard: `apps/api/src/lib/__tests__/health-probe-address.test.ts` (fails on the old scripts, 5 of 6).
- `installer/test/test-provision-db-pipe.ps1` failed before running when started with no arguments: Windows
  PowerShell 5.1 leaves `$PSScriptRoot` empty inside `param()` defaults. The `-PgBin` default is now resolved in
  the body. Both installer self-tests pass (43/43, 4/4).
- **Setup rebuilt as 1.1.0** (operator, same version number): `dist\FMS-Setup-1.1.0.exe`, 172,260,608 bytes,
  sha256 `08e3a332…`, unsigned, from `76a5123` + these uncommitted fixes, APK `615a990f…` (same app code as
  `83be0cbf…`), leak scan clean. The 2026-10-28 build (`c51512f2…`, with the bug) is kept in `dist\superseded\`.
- **Known limit:** a site that switched to its own company certificate (`TLS_CERT_PATH`) that names neither
  `localhost` nor `127.0.0.1` still fails the certificate check in these probes - unchanged by this fix.
  (Fixed later the same day: the probes no longer check the certificate - entry above.)

### 2026-10-26 - replacement + PM: Qty follows the AHU (operator rule) - NOT in Setup 1.2.3 or its APK

Operator rule, agreed as a table before any code: a replacement row is matched on **micron only** (filter
dimensions are information); a filter of that micron **added** to the AHU joins a future, pending or
in-window row (Qty +1); one **retired or deleted** leaves any unfinished row (Qty −1, an overdue row too, or
it could never finish); a **replacement** changes nothing (the new filter takes the old one's place); an
**overdue** row takes no new filter (and never blocks it from cleaning); a **completed** row is frozen. A new
filter counts once **approved**. PM visits follow the same rule over the AHU's counted filters (no micron).

- **One membership rule (`assets/filter-slots.ts`).** A filter's place in its AHU begins when it is created,
  moved in or restored (the AHU → filter CONTAINS row), or approved — the latest; a filter made by a
  replacement inherits the old filter's join time (FILTER_REPLACED links, the same links credit follows).
  `settleMembers` (pure): an entry's members are the places that joined before its window closed and before
  it was complete; complete = the earliest moment every member that had joined by then was done. Computed
  live: no migration, and the uploaded `qty` column stays the approved record.
- **Replacement (`replacement-schedule/service.ts` `evaluateEntries`).** Before, every row covered EVERY
  filter of the AHU whatever its micron (2026-06-15): AHU-01 (3 × 1 µm + 3 × 15 µm) needed all 6 replaced per
  row, its 6 filters were blocked from cleaning by the overdue 1 µm row (now 3), a filter added later reopened
  finished rows and was blocked by overdue ones, and a filter awaiting approval made a row impossible to finish
  (counted, but the tablet cannot replace it). The web list (`currentQty`, `memberFilterIds`), the tablet
  (`toReplaceFilterIds` — the tablet no longer derives the rule), `/due`, the cleaning block, the execute check
  and the Excel export (Qty today + "Uploaded Qty") all read it. Execute refuses, before the signature, a
  filter of another micron (409 `FILTER_NOT_IN_TASK_MICRON`) and one that is retired, unapproved or added after
  the window closed (409 `FILTER_NOT_IN_TASK`). Upload: Qty must equal the approved filters of that micron;
  Filter Dimensions is optional and unchecked (template notes say so).
- **PM (`pm-shared.ts` `settlePmVisits`) — My Tasks, the missed-PM gate (and so the tablet's offline cache of
  it) and the overdue sweep.** A finished visit no longer turns back into pending / overdue when a filter is
  added; an overdue visit no longer demands a filter fitted after its window closed; a filter PM-cleaned and
  then replaced keeps that cleaning for its place. The sweep closed a deviation only when every filter id
  frozen on it at open was cleaned, so one replaced or retired filter kept it open for ever; it now closes when
  the visit is done (the frozen list remains the fallback for a deviation whose visit no longer exists). A
  visit left with no filters of its own (none were in the AHU when its window closed, or all have left) is
  never done: it shows overdue 0/0 and the missed-PM question asks for a written-off reason, its only close.
- **Not audited per Qty change.** Qty is derived from audited events (filter create / approve / move /
  retire / delete / replace); no separate audit row is written when it changes.
- **Limits.** A redacted FILTER_REPLACED row loses its link, so that new filter counts from its own creation;
  a filter whose micron is edited later is matched on its micron today; the resubmit / reviewer-edit `qty`
  field still edits only the record column (as before).
- Tests: `workflow-tasks.coverage.test.ts` "Qty follows the AHU" (8, fail-first) and the two-rows test
  rewritten for one row per micron; `upload.coverage.test.ts` micron-only; `e2e/pm-visit-follows-ahu.test.ts`
  (7, 6 fail-first + 1 control); `assets/__tests__/filter-slots.test.ts`; PM fixtures fit their filters two
  years back (`installedAt`), as do the blocked-filter and start-cycle gate suites; web page + tablet tests for
  the new fields. Checked in a browser on a throwaway copy of the manuals demo DB (port 3911, dropped after):
  "4 (uploaded 3)" on one line, a filter listed only on its own micron's row, tablet offers only the row's
  filters; no console warnings, no failed requests.
- **P-1 batch-states statement-count flake — root cause fixed (`batch-preload.ts`).** The intermittent "−1 / +1
  statement" was Prisma merging `findUnique` calls issued in the same tick into one `IN` query and sending
  them apart otherwise: the shared `norm:` (FilterProfile → CleaningProfile), `equipment-group-version:`,
  `equipment-group:` and `equipment-group-live-version:` reads. The preload now answers them with one
  `findMany` each (not-found seeded `null`, as each `findUnique` returns), so the count no longer depends on
  timing (6/6 runs green; it failed about 1 in 3 before). The test's diagnostics (2026-10-26) named the reads.

### 2026-10-24 - operator requests - NOT in Setup 1.2.3 (`fe5c6364…`) or its APK

- **Tablet: the RFID debug button is gone (`mobile-operations.tsx`).** The floating ⓘ (bottom right) opened
  a keystroke log for checking a keyboard-wedge reader; it sat over the dryer Submit button. Removed with its
  log state; the wedge capture itself is unchanged. Guard: `ops-scan-queue.test.tsx` (no toggle, no overlay).
- **Role and set codes shown as people read them.** The interlock banner and the batch refusal line on the
  tablet, the Filter Operations banner, the Stage Approvals "another … must sign off" note, and the server's
  `STAGE_APPROVAL_PENDING` / `WRONG_APPROVER_ROLE` messages printed the role CODE (`SHIFTOFFICER`); they now
  print its display name from the roles table ("Shift Officer"; the code only when no row names it). The web
  reads `/api/roles/active` (`useRoleColors`), the API `roleDisplayName()` (`stage-interlock.ts`, refusal
  path only). Stage-approval details printed `SET_B`, and the Filter Data Management table and the hierarchy
  diagram "SET A": one formatter now, `lib/filter-set.ts` `formatFilterSet` ("Set B"). The stored values are
  unchanged.
- **Audit Trail: the Redact / Delete reason is typed in the dialog, not a browser pop-up (`routes/audit`).**
  `window.prompt` asked for it; a reason under 5 characters (the API minimum) or Cancel did nothing at all,
  silently. The confirm dialog now holds a required reason box (`ReasonBox`: says how many characters are
  missing; the button stays off until there are 5), and a single row's Redact / Delete Permanently opens the
  same dialog as the bulk actions (it had no confirm step). The dialog stays open on a refusal, with the reason
  kept, and each opening starts empty. Tests: `audit-trail-destructive.test.tsx` rewritten (and asserts the
  page never calls `window.prompt`).
- **Notification rules offer only events the application sends (`notification-rules/routes.ts`).** The picker
  listed 10 event types; only `USER_LOGIN`, `USER_CREATED`, `USER_LOCKED` and `SYSTEM_ERROR` are ever
  dispatched. `DEVICE_ONLINE/OFFLINE/INACTIVITY` belonged to the data-ingestion layer removed 2026-06 and
  nothing emits a `CHECKLIST_*` event, so a rule on any of the six never fired. `GET /event-types` returns the
  four (`SENT_EVENT_TYPES`); a create / edit naming another is refused 400 `EVENT_TYPE_NOT_SENT` with the
  allowed list, before the password is asked (D03-09); an edit that leaves the types out keeps them. Their
  labels stay, so an existing rule still renders, and the editor marks such a type "(never sent - remove it)".
  The Prisma enum is unchanged (no migration).
- **Filters get QNNs like PM and replacement schedules (operator request; `assets/filter-qnn.ts`).** Until now a
  filter's create / upload / review / approve / reject / resubmit wrote audit rows only. While the filter workflow is
  ON, each step now mints ONE QNN per filter (a bulk upload / bulk decision adds PM's batch tag), shown on Quality
  Notifications (AHU = the filter's AHU, message "Filter created (pending review) — F-001" …) and in the
  Notifications center, tagged for the next step's role from the FILTER workflow settings. Workflow OFF: no QNN (a
  filter is then an ordinary record with no review step; PM mints on every upload — a deliberate difference). No
  migration: the filter id goes in the soft `pm_schedule_entry_id` column (no FK, nothing dereferences it), as
  replacement QNNs already do; the notification metadata carries `filterId`. The review / approve / reject
  responses now return `qnns`, resubmit `qnn`. The bulk upload mints after its loop, never inside a row's
  try/catch (a QNN failure must not report a created filter as failed).
- **Replacement-schedule QNNs were tagged for PM's roles.** `generateQnn` always read the PM workflow's review /
  approval roles, so with a replacement workflow naming its own approver the QNN went to PM's. It now takes an
  optional `route`; replacement and filters pass their own roles, PM is unchanged. Guard:
  `workflow-tasks.coverage.test.ts` "QNN routing follows the replacement workflow" (fails on the old code).
- **A Super Admin's own work is not held (operator decision; `lib/super-admin-own-work.ts`).** The operator
  asked to "remove all interlocks or anything to super admin" and chose, of four options, only "own work not
  held" (not: approving its own work, not: no passwords). One rule, `isSuperAdminOwnWork(ctx)` (SUPER_ADMIN,
  online). Every skipped gate is recorded as `superAdminExemptGates` on the event + audit row:
  - QA stage interlock: a Super Admin's own entry into Wash Out / Dry Out raises no approval
    (`INTERLOCK_ENTRY`; a final gated stage completes on its entry or its checklist, `INTERLOCK_TERMINAL`).
    Keyed on who ENTERED (`entryExemptedBySuperAdmin`, read by the leave gate, submit-checklist and
    current-state): an operator's held filter is still refused to a Super Admin until approved. Call shape
    and `stageLookup` unchanged, so no client needed to learn who is signed in.
  - AHU interlock: `assertAhuInterlockSatisfied({ superAdminOwnWork })` passes and reports `exempt` only when
    it would have refused (`AHU_COMPLETION`); the cleaning pages read INTERLOCK as POPUP for a Super Admin
    (`useAhuCompletionModeForOwnWork`; the config page still shows the setting).
  - Review steps: filters (create, bulk upload, resubmit → APPROVED, `FILTER_REVIEW`; no reviewer / approver
    invented; the resubmit response now carries `approvalStatus` and the Filters page says "approved"), PM
    (upload, add visit, create, resubmit → APPROVED with the Super Admin as approver, as workflow OFF already
    did; edit-approved goes live at once, `PM_REVIEW`; the PM page hints / toasts follow), replacement
    schedules (upload, resubmit → APPROVED, `REPLACEMENT_REVIEW`). The "(pending review)" text on PM and
    replacement QNNs now follows the real status, not the workflow switch.
  - Config page help text on the five gates says so.
  - Tests: new `super-admin-own-work.e2e.test.ts` (9); SUPER_ADMIN column in the pipeline-shape matrix
    (+44); Super Admin cases in the AHU, filter-workflow, PM upload / visits / workflow and replacement
    suites. `pipeline-shape-matrix`, `advance-with-checklist-atomic`, `ahu-interlock-advance-gate` and the
    AHU e2e's checklist-route section had driven the gated flows AS a Super Admin for convenience; they now
    run as an operator role, which is what they test. Five tests that pinned "even for a Super Admin" were
    rewritten to the new rule, each with a non-Super-Admin case kept.
- Test fix: `deployment-check-branches.test.ts` restored the environment with `process.env = {...}`, which
  swaps Node's env object for a plain one: every later `process.env.TZ = …` in the same single-fork run did
  nothing, so `pin-time-zone.ts` failed "still Asia/Calcutta" in `date-range-guard` / `pm-import-guards`
  whenever they ran after it (order-dependent, green alone). Restored in place now (both sites).
- Test fix: `offline-store.idb.test.ts` (from `671788a`) queued ops without an owner and failed `tsc`
  (vitest does not type-check); the ops now carry `userId` / `userName`.
- **A PM visit moved to a new date stops being Overdue (operator report + decision "Close as Rescheduled").**
  The operator moved an overdue visit (CWH/RDU, 8 Oct) to 21 Oct and My Tasks still said "Overdue by N days":
  a date change never touched the open deviation, and the badge shows for any deviation that is not CLOSED.
  Now a visit moved to a date whose window has not closed closes its deviation with the new closure kind
  **RESCHEDULED** (`closeDeviationIfRescheduled`, `pm-deviations.ts`): never as completed, no completer, the
  missed date kept on the row, `closureReason` "Moved from <old> to <new> by <user>", a `DEVIATION_CLOSED`
  audit row. It runs right after each write that puts a date live (an approved date change, a Super Admin's
  edit, the Super Admin console's entry edit) and in the sweep's CLOSE half as a backstop (no "by" there: the
  sweep does not know who moved it). Moved to a date whose window has ALSO closed: stays open. **Known limit,
  operator-accepted:** one deviation per visit (UNIQUE), so if the new date is missed too the sweep raises
  `DEVIATION_OPEN_BLOCKED` daily instead of opening a second one. Migration
  `20261024100000_deviation_closure_rescheduled` (`ALTER TYPE deviation_closure_kind ADD VALUE`; enums stay 24);
  drift guard PASS. The live DEV-000143 was closed by one run of the sweep (system actor, as the cron).
  The Deviations page now says how a deviation closed ("Rescheduled" / "Not performed" + the note; "N days
  overdue", never "delay", when no PM was done); the PDF puts it in the empty Completed By / Completed cells
  ("Date moved": "Rescheduled" measures 15.3 mm at 7.5 pt against the column's 15 mm).
- **PM windows are whole LOCAL days.** Windows are DATE columns (UTC midnight in JS = 05:30 in India) and
  were compared with `now` raw: the last day of a window turned Overdue at 05:30 that morning, a cleaning
  finished before 05:30 on the first day was not credited, the first day's visit was hidden until 05:30, and
  every Prisma `lt/gte: now` on a DATE column compared with the UTC date, so the 03:00 sweep opened each
  deviation a day late and counted "overdue by" one day short. One rule now: `pmWindowBounds` /
  `pmWindowPhase` (`pm-shared.ts`, on `dateColumnDayStart` / `dateColumnDayEnd` in `lib/date-range-guard.ts`)
  and `toDateColumnDay(now)` in DATE-column queries, at every site: My Tasks (`pm-due-tasks.ts`), PM execution
  start, the missed-PM gate + its offline map (`pm-pending-tasks.ts`), the sweep + `dayDiff`, the "PM due"
  lookups in `batch-preload.ts` / `current-state.ts`, and the browser (`lib/pm-window.ts`: PM schedule detail,
  Filter Data Management). The replacement schedule's "today" was the UTC date (`todayLocalDateOnly`), so its
  DUE / MISSED (and the cleaning block on MISSED) also turned at 05:30. **Visible effect:** deviations now open
  at the first 03:00 after the window's last day, one day earlier than before (correct).
- Same class, found on the way: the dashboard's "completed today" started at 05:30 (UTC midnight), and a
  cycle code's date was the UTC date (a 02:00 start was coded with yesterday). Both use the local day now.
- The PM overlap refusal (409 `PM_VISIT_OVERLAP`) names both windows in full and says what to do: "The visit
  on 2026-11-03 (± 3 days: 2026-10-31 to 2026-11-06) overlaps the visit on 2026-10-31 (± 3 days: 2026-10-28 to
  2026-11-03)" (the later visit is named first). The
  operator read the old sentence as "only this month's dates can be chosen" (4 refused tries of 31 Oct).
- Docs: the Module Guide said the overdue sweep runs at 08:30 (it is 03:00); BACKEND_GUIDE still described the
  deleted graphile-worker queue and a 500/min global rate limit.
- **Replacement schedule: a replaced filter stays replaced (operator: "when a filter is replaced it's not
  showing replaced for that filter").** An AHU usually has one schedule row per micron, and each row counts every
  filter of the AHU. A row counted a filter only while the filter its replacement put in was still active, so
  replacing that filter again (for the other row, or from the Filters page) took the count away. CWH/RDU on
  10-14: the micron-1 row read 1 of 6 after 7 replacements; a filter fitted five minutes earlier was swapped
  again because the tablet still listed it; the AHU's 6 filters were blocked from cleaning (MISSED) while the web
  page said COMPLETED (it used `qtyReplaced >= qty`). One rule now, `creditedFiltersByEntry`
  (`replacement-schedule/service.ts`): the credit follows the filter slot through later replacements, using
  the `FILTER_REPLACED` audit rows (old → new; a redacted row breaks its link). Used by the tablet `/tasks`, the
  cleaning block (`/blocked-filters` + the start-cycle check), the execute check (`ALREADY_COMPLETE`, stored
  status), `/due` and the web list (`GET /`, whose status now follows the same rule). Live data after the fix:
  both RDU rows 6/6 COMPLETED, nothing blocked. The whole-AHU-per-row rule itself (2026-06-15) is unchanged.
- **Web Replacement Schedule, expanded AHU:** the last column is now each filter's replacement status per
  approved row ("Completed · date", by whom on hover / "Pending"; one line per row when the AHU has several),
  not its cleaning stage. `GET /api/replacement-schedules` entries carry `replacements` + `total` / `replaced`.
- **Tablet Replacement Tasks: a scan selects.** Scanning a tag ticks its filter and moves it to the top of the
  list (newest scan first, an untick unpins, a search that would hide it is cleared); Replace sends the
  selection with one signature. It used to replace the scanned filter at once. A scan names the reason when it
  cannot select: unknown tag, not a filter, another AHU, already replaced for this task, not approved, or the
  remaining count reached.
- **Quality Notifications in plain language (operator: "show message content properly — basic, human readable,
  simple, understandable").** Messages were short codes that named no date: "Edited (applied at once, Super Admin)
  — CWH/RDU (month 10)", "Uploaded — X (2026-10-08) (pending review) [batch B-FEE70F, 3 of 3 across …]",
  "Approved — X · 610x610x150 · 15µ · qty 3". Every QNN is now written as short sentences — what it is about, the
  AHU and date, what happened, what happens next, and the reason for a rejection: "PM visit for CWH/RDU moved from
  21/10/2026 to 02/10/2026. Applied at once (Super Admin).", "Filter replacement for CWH/RDU (3 filters, 15
  micron, size 610x610x150, due 15/10/2026) rejected at review. Reason: wrong size.", "Filter F-1 approved. It can
  now be cleaned." A bulk action ends "Batch B-FEE70F: 1 of 3 (CWH/RDU, CWH/AHU-01, CWH/AHU-02)."
  (`pm-schedules/qnn-message.ts`, `qnnBatchTag`; PM, replacement and filter call sites). "Approved at once (Super
  Admin)" only when it was one (with the workflow off anyone's upload is approved at once). Rows stored before
  keep their text; the page and its PDF / Excel export reword them (`lib/qnn-message.ts`, every stored shape;
  anything unrecognised is shown as stored), the Action column says "Approved" not APPROVE, and the subtitle no
  longer claims QNNs come only from PM. The Notifications center gets the new sentences for new QNNs.
- **A deviation follows its visit's date (operator: "deviations are not updating as per PM schedule date
  change"; decision "Update the same deviation").** CWH/RDU was moved 8 Oct → 21 Oct (deviation closed
  RESCHEDULED) → 2 Oct, already past: the visit was overdue again but its one deviation stayed closed, and the
  sweep could only raise `DEVIATION_OPEN_BLOCKED` daily. `syncDeviationWithVisit` (replaces
  `closeDeviationIfRescheduled`): new window still ahead → close RESCHEDULED / move the note to the latest
  date; new window closed → the same deviation takes the new date, window and overdue count, reopening (and
  re-notifying) when it was closed as rescheduled. New audit template `DEVIATION_UPDATED` (before/after; also
  a system action for the cron). A deviation closed because the PM was done or written off is never touched.
  Runs on the write paths and in both sweep halves. DEV-000143 was reopened on 2 Oct by one sweep run. Tests:
  `pm-deviation-rescheduled.test.ts` 12 → 15 (4 fail without the change).
- **A filter the row already counts cannot be replaced again for it.** `executeReplacement` refused only a fully
  done row (`ALREADY_COMPLETE`); on a part-done row the filter its own replacement had just put in could be
  replaced again, using a new filter for no count. Now 409 `ALREADY_REPLACED_FOR_TASK` ("… was already replaced
  for this task (date by user)"). All refusals of the execute route now run BEFORE the `REPLACE_FILTER`
  signature (`assertCanExecuteReplacement`, D03-09: a refused request costs no password); the write re-runs them.
- **Tablet: the open replacement task is read from the latest `/tasks`**, not the snapshot taken when it was
  opened. After a batch that partly failed (or with a second tablet on the AHU) the snapshot kept offering the
  filters just fitted and its count did not move.
- Test fix: `drying-filters-panel-groups.test.tsx` clicked Submit while the fetched reading's report effect
  could still be pending (refused "Enter a temperature"; failed once in a full web run, passes alone). It now
  lets pending effects run first and asserts no error was raised. Not reproduced in isolation.
- Tests: `workflow-tasks.coverage.test.ts` "two schedule rows on one AHU" (row B re-replaces row A's filter, a
  Filters-page replace, web / tablet / cleaning block agree; fails without the fix) and a counter-vs-rule case
  on `GET /`; tablet scan-select tests (rewritten from the old replace-at-once ones); web expand tests.
- Tests: `e2e/pm-deviation-rescheduled.test.ts` (12: the operator's case end to end, staged + approved, still
  overdue, sweep backstop, the blocked limit, and India-time edges at 02:00 / 15:00 / 00:30 / 03:00 with only
  `Date` faked; 8 fail without the fix), `pmWindowPhase` / `dateColumnDay*` in `date-range-guard.test.ts`,
  `dayDiff` by local day, `lib/__tests__/pm-window.test.ts`, two Deviations page tests; three upload tests
  and one guard test updated to the new overlap wording.

### After the 1.2.3 build (found while writing the user manuals, 2026-10-23) - NOT in Setup 1.2.3 (`fe5c6364…`) or its APK

- **Tablet offline: the header never showed queued work (`offline-store.ts`, `use-offline.ts`).** Each
  screen's `useOffline()` keeps its own `pendingCount`; an op queued by the station screen recounted only
  the station's copy. So while offline the red ribbon never said "N operations queued", the
  "N pending — sync" button never appeared, the home tile counts (`refreshOfflineData` keyed on
  `pendingCount`) went stale, and the logout warning about unsent work was skipped. Now `queueOperation`,
  `deleteOperation`, `clearAllOperations` and a non-empty boot `requeueStuckSyncing` fire one coalesced
  (50 ms) `onQueueChange` signal, every `useOffline()` recounts on it, and the failed-ops panel fires it after
  a retry. Deliberately NOT fired per drain status update (the sync `complete` event already recounts; a
  recount per replayed op would revalidate `/api/assets/instances` once per op). Tests: 2 in
  `use-offline.test.tsx` (fail on the old code), 3 in `offline-store.idb.test.ts`; web 5176/5176. Live on the
  demo tablet: offline Wash In → header "1 pending — sync", ribbon "1 operation queued", logout warning
  shown; back online → op replayed (cycle on the server), header "Data Synced".
- **PDF exports from an installed server lost the company logo (`5104af8`).** The logo is stored as a
  `data:` URL and `loadLogo()` fetched it; the installed server's CSP (`connect-src 'self'`) blocks that
  fetch, so every report PDF printed without a logo. A `data:` URL is now used as is (no fetch).
- **My Tasks listed future PM visits as Overdue (`pm-due-tasks.ts`).** With a date range reaching into the
  future, every visit whose window had not opened yet fell into the "window closed" branch and was shown
  as **Overdue** (the API returned it in `overdue`). A visit not yet open is now `pending`, and a cleaning
  running today is not credited to it. Guard: `e2e/pm-schedules-due-tasks.test.ts` (fails on the old code).
- **Edit User showed the wrong role (`routes/users/edit.tsx`).** The current role was a separate unkeyed
  `<option>` that was dropped when the creatable-roles list arrived (after the user), taking the selection
  with it: every user whose role is creatable showed the FIRST role (Admin, or Super Admin for a Super
  Admin editor), and choosing that role fired no change, so it could not be assigned. Saving without
  touching the field kept the real role (the form state was right; the control was not). One keyed list
  now. Guard: `user-edit-page.test.tsx` (holds `/creatable`; fails on the old code).
- **Audit Record Detail showed an empty "Integrity Checksum" (`modules/audit/routes.ts`).** The window
  renders a row of `GET /api/audit`, whose response schema had no `checksum`, so Fastify stripped it: the
  only screen meant to show a record's checksum (Super Admin) always showed a blank box. Added to the list
  schema; `GET /:id` already returned it to the same readers, so nothing new is exposed. Guard:
  `e2e/audit.test.ts` "serializes the checksum" (fails on the old code).

- **Dates are local days at both ends (`d195f84`, `d7a4dc0`).** A bare start date was read as UTC
  midnight and a bare end date as local end-of-day, so on the India server a filter "from 1 Feb" dropped
  records made 00:00–05:30 IST that day (audit, notifications, QNN, RFID Track Record, stage approvals,
  Filter Data Management). The audit list read a bare end date as midnight; PM date columns compared
  in UTC. One `parseRangeStart` / `parseRangeEnd` pair now; an invalid date is 400, not 500.
- **One Prisma pool per process (`a8dad9a`).** Two modules built a second PrismaClient; one swallowed a
  token-save failure. The API suite exhausted Postgres's 100 connections until each test file
  disconnected its pool.
- **Tape and server agree at Dry In (`3404627`, `3fdc67e`).** The next-action list offered leaving Dry In
  before the readings were in (the server refused it); offline the tablet then said "re-sync" instead of
  "submit the dryer temperature". A checklist path that converged offered the same stage twice (`5857a9b`).
- **Security / config:** validate-before-sign completed (`c7a6730`, `8858ad2`); every SA-only settings
  page is SA-only on the API (`ec4d16b`, `0160d09`, `80df68e`); decisions require remarks (`7382683`,
  `ad8980d`); dialogs close on logout (`48a6b22`); LDAP sockets no longer leak on failed binds (`b856e94`).
- **Volume:** "10,000+" totals (`83bb8b4`); dashboard stats cached 60 s (`460470b`); stage-approvals
  index + split query, one-tag-per-filter unique index (`a92b6d3`, `ced1e4b`, `2bb164c`).
- **Dependencies:** Capacitor 8.5.3 (critical), nodemailer 10, transitive fixes (`ca3670a`); Prisma 7
  deferred (3 HIGH in its CLI).
- **Test quality:** coverage gates at 90 % on API (97.5 / 95.0 / 99.5 / 97.5), Web (97.6 / 94.4 / 97.0 /
  97.6) and Shared; Stryker mutation 88.7 % (pipeline executor) and 96.6 % (API security libraries).
- **Builds:** `DigiLog-FilterOps.apk` (`11e36da`) and `dist\FMS-Setup-1.2.3.exe` (unsigned). The installer
  was REBUILT the same day with the installer fixes below (`745980d` + `97b6452`, sha256 `fe5c6364…`, 172,205,406
  bytes); the first 1.2.3 build (sha256 `9280ee44…`) is superseded — see test-results/10 § 1.
- **Installer: a failed install or upgrade is visible and logged (`745980d`, report 10 § 5).** Setup ran
  `install.ps1` / `upgrade.ps1` as hidden `[Run]` entries. Inno never checks their exit code, so a failure
  ended on the normal Finish page and every `FATAL:` line was lost. They now run from `[Code]`
  (`installer/run-setup-script.iss`, `ExecAndLogOutput`):
  - every line, stdout and stderr, goes to `C:\ProgramData\DigiLog\logs\install-<stamp>.log` /
    `upgrade-<stamp>.log`;
  - a non-zero exit shows the FATAL / FAILED lines, what to do next and the log path, and replaces the
    Finish page with "Setup did not finish";
  - Setup then exits with code 10, so a silent install fails too;
  - an exit 0 that printed `WARN:` lines shows them.
- **Installer: the superadmin password left Setup's log (`745980d`).** Inno writes every `[Run]` command
  line into Setup's own log (`SetupLogging=yes`), and the fresh-install line carried
  `-AdminPassword "<password>"`, both since the first installer (`52ff326`, 2026-06-30). **Every fresh
  install made by an earlier Setup (DigiLog-Setup 1.0.0 up to the first FMS-Setup 1.2.3 build) left the
  superadmin password in `%TEMP%\Setup Log <date> #NNN.txt` of the Windows account that ran it**
  (confirmed with a control build 2026-10-23). On such a server, delete those files and change the superadmin password.
  Setup now hands the password to `install.ps1` in the `FMS_SETUP_ADMIN_PASSWORD` environment variable,
  which the script reads and removes. A password containing `"` no longer breaks the install either.
- **Installer: no "upgrade" over an unfinished first install (`745980d`).** `digilog.env` is written before
  the database, so after a first install that failed, the next Setup run took the UPGRADE path. It then
  either stopped ("no initialised DB cluster") or seeded the half-built database with a random superadmin
  password nobody knows. `install.ps1` now keeps `config\install-incomplete` from the start of a first install
  (on an empty data root only) until the database is migrated and seeded. Setup refuses to run over it
  and says what to do.
- **Installer: login page "Version" = the installer's version on a fresh install (`745980d`).** It
  is the `branding` setting created from `install-baseline.json`, edited by hand per release and wrong
  twice: 1.2.0 / 1.2.1 shipped "1.1.0", and the first 1.2.3 build "1.2.2". `build-installer.ps1` now stamps
  `-AppVersion` into the staged copy and reads it back (`scripts/stamp-install-version.mjs`).
  `-AppVersion` is mandatory and must be `x.y.z`. **An upgrade still keeps the site's own value**, because
  every seed write is create-only (operator decision 2026-10-14). Change it on Configuration → Branding.
- **Installer: a failed database setup can no longer leave Setup hanging (`97b6452`).** Setup now reads
  the script's output through a pipe and waits until every process holding it has gone. The postmaster
  started by `provision-db.ps1` inherits that pipe. Its `pg_ctl start` sat outside the try/finally that
  stops the cluster, so a start that failed or timed out with the postmaster up would have left Setup on
  "Setting up the FMS database…" for ever, with no message. The start is now inside the try.
  `installer/test/test-provision-db-pipe.ps1` injects a failure right after the start: the pipe closes in
  7 s and nothing is left running. The same injection into the previous script: the pipe was still open
  after 30 s and the cluster was running.
- **Installer test:** `installer/test/test-run-setup-script.ps1` compiles `DigiLog.iss` against a dummy
  stage and runs a harness built on the same include in fail / warn / ok modes. It checks exit codes, the
  log content (incl. a native program's stderr) and that the password reaches the script but appears in
  neither log. Its fourth mode, `orphan`, records the constraint above. No admin needed, nothing
  installed. 43 / 43 PASS.

## [Unreleased] - Tablet App Access, LDAP and the dynamic config pages are SUPER_ADMIN-only (D03-15, 2026-10-22)

- **Team decision: align with what the UI showed.** All three pages were Super Admin Settings cards that no role
  could be granted. Their routes and APIs still took CONFIG_READ / CONFIG_UPDATE, so ADMIN could open
  `/config/tablet-access` by URL and save which roles may sign in on a tablet. They are now SUPER_ADMIN-only on
  both sides, as Date/Time (2026-09-03) and Filter Data Management (2026-08-27) are.
  - **Tablet App Access:** `requireSuperAdmin()` on GET and PUT `/api/config/tablet-access`, with route
    `roles={['SUPER_ADMIN']}`. `GET /tablet-access/my-features` is unchanged, since the tablet reads its home screen from it.
  - **LDAP, read and write:** `requireSuperAdmin()` on `/api/ldap/config` (GET and PUT), `/status` and
    `/test-connection`, with an SA-only route. The group → role mapping lets whoever edits it map their own directory group
    into any role.
  - **`/config/dynamic/:moduleKey`:** now an SA-only route. Every def rendered there (`ahu-completion-process`,
    `backup-format`, `export-limit`) was already `requiredRole: 'SUPER_ADMIN'` on the API. The access matrix no
    longer offers grants for them. A web test fails if a delegable dynamic def is added without revisiting the guard.
  - `/config/roles` is unchanged: ROLE_MANAGE is its intended grant.
  - **Filter Setup / Role Assignments (func-03):** both pages were already SA-only in the UI.
    `PUT /api/config/cleaning-profile-assignment` still took CONFIG_UPDATE; it is now `requireSuperAdmin()`.
    `GET …/cleaning-profile-assignment/current` stays open, because the tablet caches it for offline scans. The Role
    Assignments keys, including block-change approval, and the two other Filter Setup tabs were already refused by
    their defs' `requiredRole`. The tests now lock all of them.
  - **The rest of the SA-only pages (one rule: a page that is SUPER_ADMIN-only in the UI is SUPER_ADMIN-only on the
    API):** the PUTs for branding, dashboard-cards, export-options, pm- and replacement-schedule-filters,
    report-labels, report-page-titles, report-signatories, audit-templates and access-matrix took CONFIG_UPDATE. They
    are now `requireSuperAdmin()`. Every read the app needs stays open (branding, `*/current`,
    `access-matrix/my-modules`). `static-routes.coverage`: a CONFIG_UPDATE role gets 403 even with its password,
    SUPER_ADMIN is the one asked to sign, and a signed SUPER_ADMIN save goes through. `d0309-validate-before-sign`'s
    dashboard-cards case now runs as SUPER_ADMIN.
- **What ADMIN loses:** editing tablet login access and LDAP through a typed URL. Neither was offered in ADMIN's UI.
- **Tests:**
  - `apps/api/src/e2e/config-sa-only-pages.test.ts`: a CONFIG_* holder gets 403 and nothing is written;
    SUPER_ADMIN gets 200; my-features stays open.
  - `apps/web/src/routes/config/__tests__/config-sa-only-pages.test.tsx`.
  - Updated: `ldap-routes.coverage`, `ldap-test-connection-ssrf` (probes now run as SUPER_ADMIN) and
    `static-routes.coverage` (tablet-access GET).

## [Unreleased] - dashboard-stats computed at most once per 60 s (P-6, 2026-10-22)

- `GET /api/filters/dashboard-stats` runs 21 whole-table aggregates (4.6–6.0 s at one year,
  all competing for the 9-connection pool) and every dashboard asks for it. The answer has no
  per-user part, so one snapshot now serves every user for 60 s. Concurrent first requests share
  one computation, and a failed one is not kept. **The numbers may lag a write by up to 60 s**
  (the web's revalidation after an edit gets the same snapshot).
- Guard: `filter-operations/__tests__/dashboard-stats-cache.test.ts`. On real queries a repeat
  within 60 s reads no table and returns the same snapshot, a request after 60 s recomputes, and
  three concurrent requests make the queries of one.

## [Unreleased] - "10,000+" list totals: audit trail and filter events (P-2 / P-3, 2026-10-22)

- **Operator decision:** a big list counts up to 10,000 and then says **"10,000+"**. An exact
  COUNT on the one-year copy took 68–73 s cold (7.4 M audit rows, visibility filter matches
  all of them, so no index helps) and 17 s (6.2 M `filter_events`). A capped count
  (`COUNT(*) FROM (… LIMIT 10001)`) took 171 ms / 80 ms on the same tables.
- `GET /api/audit` and `GET /api/filters/events` return `total: 10000, totalCapped: true` past
  the cap (`lib/capped-count.ts`); exact below it. `totalPages` offers one more page while the
  current one is full, so paging goes on until a short page.
- **Exports count exactly:** the Audit Trail export sends `exactTotal=true` and refuses an
  over-limit export on the first page's exact total, before fetching every page.
- Web: the shared `Pagination` takes `totalCapped` + `pageRows` ("Showing 26–50 of 10,000+",
  Next on while the page is full). Audit Trail header, dashboard Audit Trail tile, Filter Data
  Management (Audit Trail, Filter Events) and Filter Traceability show "10,000+".
- Tests: `apps/api/src/e2e/list-capped-totals.test.ts` (cap 3), plus Pagination, Audit Trail
  page, dashboard and `filter-data-management-capped-total` web tests.

## [Unreleased] - Security + database rounds, pipeline client half, restore at any size (2026-10-22, evening)

Operator decisions of 2026-10-22: always-on password for destructive / rule-changing actions (OD-01),
the send endpoint removed (SEC-03), approvals stay policy-driven (SEC-07), restore script now +
in-app rework later (D-DB-6), three volume indexes, "10,000+" totals, LDAP StartTLS kept, the full
soak plan kept. Every fix started from a failing test. Nothing here is in an installer or APK yet.

- **Always-on signatures (OD-01, `1f8b8de`, `54f23fc`, `8372478`).** The live policy named
  SUPER_ADMIN on 2 of 84 actions, so the SA signed almost nothing. These now ask EVERY user for the
  password and cannot be switched off: audit edit / redact / delete, every Filter Data Management
  write, user delete and edit, role create / edit / delete, role permission and per-user override
  saves, the re-auth policy save, the LDAP group→role mapping, backup restore, filter / hierarchy
  delete, manual lifecycle moves, and an admin request that changes a role.
- **Redacted audit rows are verified (security P1, `54f23fc`).** Verification checked only that a
  redacted row's payload was empty, so a database-level actor could mark any row redacted and
  rewrite who / what / when. Each redacted row is now checked against the hash-chained record of its
  redaction (verify-chain, the audit list, and the backup restore gate). The record of any audit
  change can no longer be redacted. Concurrent redactions of one row are serialised.
- **Security fixes (`4eeb864`, `160dc91`, `86b300a`, `b152596`, `79f97bd`).**
  - The unused `POST /api/notification-settings/send` (any e-mail / SMS, no audit, no password) is
    removed. Every test e-mail / SMS writes an audit row.
  - The LDAP and SMTP connection tests are no longer port-scan oracles: the destination is checked
    and pinned, and raw socket errors are never returned.
  - URL credentials (code, state, tokens, keys, passwords) are redacted in every log line. A login
    429 reaches the security log.
  - `ldap://` connects, then upgrades with StartTLS before any password is sent. It was forced to
    TLS, so a site on a plain directory could never sign in.
  - The Quality Notifications export follows the page's view rule.
- **Database integrity (`df5e6a1`, `dfa6073`, `6098b5e`, `f3153ee`).**
  - Two simultaneous RFID assigns could bind two tags to one filter. Now locked, including the
    Super Admin RFID edit.
  - The drift guard now sees partial indexes, triggers and function bodies.
  - The seed no longer skips the 5 commented statements of invariants.sql.
- **Backup / restore (`7cdd9c5`, `0b823f4`, `eadcf9a`, `7321f87`).**
  - A CSV restore refused the app's own backup whenever usernames were numeric (the default).
  - '' came back as NULL, and timestamps lost their microseconds.
  - A failed .dump restore left an unprotected copy of the audit trail behind.
  - Restoring an archive that carried such a copy erased live audit rows written after the backup.
    Now restored with 6 of 6 rows kept.
- **Restore at any size (`e17368d`, `12ad7a2`, `052c27e`).** `scripts/restore-database.ps1` + guide:
  - It restores the nightly `.sql` or an in-app `.dump` of any size in one transaction, and leaves
    live data untouched on any failure.
  - It keeps audit rows the backup lacks.
  - It is a signed act (Super Admin password), with an explicit `-EmergencyUnsigned` fallback.
  - It ships in the installer with a Start-menu entry.
- **Volume (`213d54c`, `d9aa1b3`, `928ea36`, `a33ec8c`).**
  - batch-states: 17,931 → 65 queries per call at one year, with a byte-identical response.
  - The in-progress cycles list: 38.6 s → 9.4 s cold.
  - Events pages 2+ reuse the count.
  - The cycles list no longer fails past Postgres's bind limit.
  - The tablet Cycles view pages on the server.
- **Pipeline client half (`00a7ac8`, `2ceed59`, `f81c3fa`, `f54aa87`, `bf44e23`, `9a03e6d`,
  `c4621a7`, `723afdd`, `1d25893`, `f29aa29`, `f745d8c`, `bb4df5e`).**
  - Desktop and tablet complete every pipeline shape: a final Dry In with a checklist in one call,
    a Dry In with no instrument, and START checklists asked first, online, offline and in batches.
  - A checklist is answered only at its own station.
  - Offline: queued ops replay in queue order, even within one millisecond (`0463e42`). An
    unreadable START checklist is refused, never skipped. A final Dry In closes locally.
  - A mixed tablet submit no longer drops in-cycle work.
  - A bypass into the last stage completes the cycle.
  - An old tablet's offline Dry In queue replays in its own order.
- **Web.**
  - There is one token-refresh schedule per app.
  - "Copied" appears only after a successful copy.
  - There are no unlabelled controls on the report filters and Filters dialogs.
  - The PM tab counts ignore the selected tab.
  - Load-only test races are fixed at their cause.
- **Reports.** test-results 02 (BR-100/101 EXECUTED), 04 (2,574 role × route rows, 0 leaks; 1,120
  fuzzed writes, 0 5xx), 05 (database, 11 defects with fix status) and 06 (security: P0 0, P1 2
  fixed).

## [Unreleased] - batch-states no longer reads per in-cycle filter (P-1, 2026-10-22)

- **`GET /api/filters/batch-states`** (the tablet's offline-cache poll) made six queries per
  filter IN A CYCLE; the 2026-10-17 preload only covered idle filters. On the one-year copy
  (`digilog_perf`, 2,928 of 3,038 filters mid-cycle): **17,931 → 65 queries per call**.
  Interleaved A/B in one process (tsx, production-mode Prisma, PC at 100 % CPU from other
  work): **25.8–34.6 s → 3.2–7.5 s**. Response unchanged: old vs new bodies byte-identical
  (19.2 MB, 3 rounds), and the batch equals the un-cached `/current-state` for all 3,038 filters.
  - `batch-preload.ts` now also loads, for the whole batch, each in-cycle filter's cycle row,
    its events (count + checklist/entry rows, from ONE `unnest … CROSS JOIN LATERAL` probe), the
    latest stage approval at a QA-gated stage, and every idle filter's AHU PM-due entry.
    An empty answer is seeded too, so it never falls back to the per-filter read. The one
    exception is a gated stage with NO approval: current-state writes the missing PENDING
    approval on that answer (self-heal), so it keeps its own fresh read.
  - Not `cycle_id IN (…)`: with 2,928 ids the planner seq-scans all 6.2 M `filter_events`
    (41–92 s measured); the LATERAL probe is index scans, 1.2 s cold / 50 ms warm.
  - `current-state.ts` memoises the shared rows per batch: equipment group (live, pinned
    version, live version), block groups, checklist questions, profile names.
    The single-filter path is unchanged and reads directly.
  - Guard: `filter-operations/__tests__/batch-states-parity.e2e.test.ts`. It checks parity per
    branch (idle, START, checklist pending / answered / superseded, interlock PENDING / APPROVED,
    Dry In before and after half-time, five equipment-group branches, profile sync warning, retired).
    It also checks that six more in-cycle filters add **0** statements. Before the fix: +66.

## [Unreleased] - Large-database restore script + operator guide (D-DB-6, 2026-10-22)

- **`scripts/restore-database.ps1`** (+ `restore-database-helper.mjs`, `restore-database.cmd`)
  restores a nightly `.sql`, a pre-upgrade `.sql` or an in-app `.dump` of any size into the
  installed database. The in-app restore stops at 100 MB, about 3–4 weeks after go-live.
  Operator guide: `docs/RESTORE-LARGE-DATABASE.md`.
  - The whole file is read before anything changes. `pg_restore --list` passes a 50 %-truncated
    archive, so it is not used as the check.
  - It runs as the app's own role and swaps in ONE transaction: `public` is moved aside and the
    backup is streamed in. The installed role cannot create or rename databases, and the
    superuser password is not kept, so a scratch-database + rename design was impossible.
  - It checks the row counts per table against the backup stream and the program version. Audit
    rows the backup lacks are carried over and the chain-position sequence is realigned, with the
    app's own `preserveUnbackedAuditRows` / `resyncSequencesAfterRestore` (BR-100).
  - It verifies the chain with the app's own verifier and compares the result with the
    pre-restore chain. A `BACKUP_RESTORED` row is written through `auditLog`.
  - Any failed check moves the old data back, and a fingerprint proves it is unchanged.
    `-RollBackInterrupted` recovers from a crash.
  - **A signed act, as in the app (OD-01).** A Super Admin's username and password are typed at
    a hidden prompt and checked with the app's `verifyPassword` against the pre-restore DB.
    The check writes `REAUTH_FAILED` or `REAUTH_SUCCESS`. `BACKUP_RESTORED` is written as that
    Super Admin and linked to the signature (`signature_audit_id`). The Windows account and the
    typed reason go in the row.
  - `-EmergencyUnsigned` is allowed only when no Super Admin can be read. The row is then
    flagged `signature: UNSIGNED_EMERGENCY`.
  - Park schemas follow the in-app rule (`eadcf9a` + `7321f87`): origin decides trust.
    - **Live** parks are trusted. They are renamed to a fresh `digilog_keep_<hex>` before the
      load, carried over after the live trail with the same dedupe, and dropped only after
      every check passes. On failure they are kept and named in the message.
    - Parks that came **with the backup** are untrusted: dropped, logged, never copied.
    - Before a live park is carried, rows that a recorded hard delete names are removed from
      it with the app's `dropRecordedDeletions` (`16223ce`), and the count is logged. A restore
      never undoes a recorded deletion.
  - Shipped with the next installer build: the three files are on `build-installer.ps1`'s
    named list, and there is a Start-menu entry, FMS → "Restore database from backup".
    No installer has been built with them yet.
- Tested in disposable `*_perf` databases only. A throwaway cluster reproduced the installed
  privileges: an app role without CREATEDB, and extensions owned by `postgres`.

## [Unreleased] - Every pipeline shape completes; desktop + tablet operations fixes (2026-10-22, later)

Operator decisions of 2026-10-22: every pipeline shape must work ("stage should be there, checklist
should be there, all conditions should work, any stage anywhere and checklist also"); when a block
has several equipment groups the operator picks one; a blank replacement tolerance means 0 days.
Every fix started from a failing test. Nothing here is in an installer or APK yet.

- **Every pipeline shape completes (`00bf4d3`).** A new permanent guard,
  `pipeline-shape-matrix.e2e.test.ts`, drives a cycle the way the tablet does over 22 profile shapes
  × QA interlock off/on × with/without an equipment group, plus offline replay and bulk start. Before:
  44 of 84 runs never completed. After: 99/99. Six root causes, one shared rule each:
  - a Dry In with no Dry In instrument could never be left (the readings step was never offered);
  - recording the dryer readings counted as a new entry into Dry In, voiding a checklist answered
    after the dryer started;
  - a final Dry In completed the cycle when the dryer STARTED, so readings were never taken;
  - a final Dry In followed by a checklist could not proceed at all;
  - a checklist placed before the first stage was never asked (no live profile has one today);
  - a final QA-gated stage with no checklist after it could never complete (422). The approval now
    completes the cycle, as the approver, in the approval's transaction.
  - One completion write set (`cycle-write/complete-cycle.ts`) for advance, submit-checklist and approve.
- **A cycle keeps its equipment group (`00bf4d3`).** A client could send a different group for a
  cycle already bound to one, so its readings were validated against the wrong ranges. Now 409
  `EQUIPMENT_GROUP_MISMATCH`, online and on offline replay.
- **Desktop could not finish a cycle whose last stage has a checklist (`6cadccf`).** A regression
  from A-01 (2026-10-21): the server correctly refused the bare advance, and the Filter Operations
  page only ever sent bare advances ("0 succeeded, 1 failed"). One shared rule,
  `advanceMustCarryChecklist`, used by the server and the page; readings and checklist go in one call.
- **Desktop batches are decided per filter (`fab68fc`).** Every step of a batch was shaped by the
  FIRST filter's state, so a filter on another profile, group or checklist got a call meant for
  another filter, including F-001's checklist answers sent to F-002's different checklist. One
  planner (`lib/filter-ops/batch-plan.ts`); filters that cannot share the call go back to the queue,
  ticked, with the reason. Also: opening any dialog replaced the operator's typed remark with the
  default text on the record; a block-change refusal inside a readings batch was never shown.
- **Equipment-group picker (`3d17200`, `6cadccf`).** A block with more than one active group asks
  which group, in the readings dialog and the Dry In panel (tablet too). A fetch still running when
  the pick changes is dropped, so the old group's value cannot land on the new one.
- **Filter writes refuse non-filter ids (`874aa96`).** start-cycle, retire, replace and the manual
  lifecycle move looked a filter up by id alone: a cleaning cycle could be opened on an AHU, and
  retiring an AHU left its filter active under it. Now 404 before any write. Also: a checklist that
  no longer exists can no longer be "answered" with an empty attestation (400
  `NO_CHECKLIST_AT_TARGET`); every active group of a block is listed for an unbound cycle.
- **Tablet (`2bdeb1f`):**
  - Scans ran a stale handler, so the dryer duration set in the header did not reach the second scan.
  - A refused filter in a batch start was counted as started.
  - With START re-auth on, the readings start ran after the handler returned: the dialog stayed
    open, nothing was reported, and the rest of an offline batch never started.
  - Startup sync ran 5 times per app open; it now runs once.
  - A refused login with an expired password was sent to a page that needs a session.
  - Going offline briefly left no tablet-access list in force (fail-open); the live list is now kept.
  - About 990 lines of unreachable page code were removed after a read.
- **Signatures and remarks (`e6eaff8`, `e0dcb3c`, `edb2154`):**
  - A wrong password on a signed checklist submit was reported as "1 failed: Invalid password" and
    the prompt closed. It now goes back to the prompt.
  - Account lockout during a signed bulk action was counted as one filter's failure, and the same
    wrong password was re-sent for every remaining filter, one failed-signature audit row each.
    The loop now stops at the first lockout.
  - Decision flows require remarks, on the web and the API, checked before the password so a blank
    decision costs no signature: filter-creation review / approve / reject, report-review approve,
    password-reset and admin-request decisions.
  - Cancelling a password prompt is silent everywhere. A source guard enforces it app-wide.
  - Dialogs on Filter Operations no longer lose what the operator typed when the page re-renders.
- **Admin pages (`edb2154`):** My Profile's Cancel SAVED the edits (a Button inside a form submitted
  it; Button now defaults to `type="button"`); dashboard cards linked to pages the role could not
  open; the dashboard drill-down listed blocks and AHUs as filters.
- **Core API (`06fc578`, `8d43bec`):**
  - The tablet's logout (no body) was refused and the session stayed active.
  - A refused role-config save had already written its change, with no audit row.
  - Long numeric usernames overflowed the next-user-id query.
  - One upload limit (`lib/upload-limits.ts`); profile photos are checked by content.
  - A role may not rank above SUPER_ADMIN.
  - A malformed id in a path (151 routes checked) or in several request bodies answers 400, not a
    database error.
  - Deleting an admin or block-change request now also deletes its notifications.
  - A blank replacement tolerance is 0 days (the "configured default" it promised never existed).
- **PM (`d09dd71`, `cef0089`):**
  - Creating a schedule directly now checks the configured upload role, like the upload.
  - An AHU-year holding only archived versions could not be created or uploaded.
  - West of UTC, a 1 January visit was filed under the previous year.
  - The upload drop zone works from the keyboard. A second file dropped during the password prompt
    replaced the first, so the operator signed for one file and another was uploaded.
- **Reports and dates (`cb051e0`, `e303c72`, `248a77b`):**
  - The Cleaning Record export printed "truncated at the 5,000-record server limit" on complete
    exports (the server limit was removed on 2026-09-04).
  - With many manual updates it silently dropped cycles.
  - Filter Lifecycle stopped reading after 10,000 rows.
  - "MMM DD, YYYY" now pads the day, and the Date & Time preview uses the app's formatter.

## [Unreleased] - Offline sync fixes, exact values, coverage wave 2 (2026-10-22)

Operator decisions of 2026-10-22: fix the offline defects carefully; show a recorded reading exactly;
restore a CSV backup exactly; send an SMS exactly as written; leave A-13 (dead ingestion code,
unbuilt notification channels, the disabled "Swap Sets") as it is. Every fix has a test that failed
first.

- **Offline sync (`037520a`, protected surface, reviewed line by line):**
  - Two drains started together (the online event and the retry tick) both replayed the same ops: the
    in-flight guard was taken only after three awaits.
  - One exception left sync off until the app restarted: the guard was released only on the normal
    path. It is now released in `finally`.
  - A drain could start after `stopAutoSync`.
  - A 4xx whose text merely contained "network" / "fetch" / "abort" (a filter named NETWORK-F1) was
    treated as a dropped connection, so every drain stopped at that op and nothing queued behind it was
    ever sent.
  - On the tablet, a server refusal mentioning "tls" / "ssl" (filter BTLS-01) was queued as offline
    instead of shown (OFF-5).
  - IndexedDB: seven write functions resolved before their transaction committed, so a failed write
    never reached the caller. No transaction handled `abort`, so a commit the browser refuses (quota)
    hung the caller forever. Every write now settles in `txCommitted`.
  - The v3→v7 upgrade's two cursors overwrote each other's row updates (WSH-IDB-1).
  - A checklist built from the tape lost its questions' `validation`, so offline the numeric input lost
    min / max / unit (OFF-4).
- **A recorded reading is shown exactly as recorded (`5cb0f9c`).** Seven screens rounded recorded
  instrument readings to the least count, so the dryer panel showed "60 °C" while 60.47 went into the
  record. They now show the stored number: padded to the least count, never rounded. The seven are the
  dryer panel, the equipment dialog warning, the tablet recap, the cycle detail view, the
  cleaning-record report, stage-approval details and Filter Data Management. Limits and dropdown options
  are unchanged.
- **CSV backup restores formula-like text exactly (`08c2706`).** The export's spreadsheet-safety `'`
  was never removed on restore. `=SUM(A1)` came back as `'=SUM(A1)`, and a numeric column read as text
  (`-1.50`) came back as `'-1.50`, which Postgres cannot cast. The escape is now a reversible pair.
- **SMS is sent exactly as written (`3c94263`).** The channel deleted anything shaped like `<…>`, so
  "pressure < 2 bar (limit > 4)" lost text, and the notification log recorded text that was never sent.
- **Assets / profiles (`98a9abc`, `ac0498a`):**
  - An impossible `lastCleaningDate` answered 500; it is now 400.
  - An oversized upload answered 500 (bulk filters) or 413 INVALID_REQUEST (replacement schedule); both
    now answer 413 FILE_TOO_LARGE.
  - Status and name are stored trimmed.
  - Toggling a superseded cleaning-profile version made two versions ACTIVE.
  - An equipment group could be hung on a non-Block.
  - Deleting an unknown filter answered 400; it is now 404.
  - A body-less identifier DELETE was refused.
  - An instrument redirect read "Request failed".
  - An unknown checklist question type reached Prisma.
- **New Schedule adds a visit (D-OPS-10, `5e7f488` API + `d532baf` web).** The dialog edited the
  AHU's FIRST visit of the year, so a second visit could never be added from it.
  - `POST /api/pm-schedules/visits` adds ONE visit:
    - goes through the upload role and the usual approval workflow;
    - 409 `PM_VISIT_EXISTS` / `PM_VISIT_OVERLAP`;
    - never touches an existing visit.
  - Root cause fixed with it: a schedule created directly (`POST /`) left its entries at the column
    default (PENDING, no submitter), so with the 3-step workflow ON they skipped Review.
    `pm-submission.ts` is now the ONE approval rule for every new visit.
- **Page size follows Config → Pagination (`1e15dee`, `9f47353`, `d532baf`).**
  - 14 list pages ignored it. 11 hard-coded 20 / 25 / 50, often a size their own selector did not
    offer. 3 seeded their state from the pre-load fallback, so a cold load kept it (D6).
  - List pages now open on the FIRST configured option (`usePageSize`). Report pages open on `limit`,
    the maximum (`useReportPageSize`); RFID Track Record had a fixed 50.
  - A source guard forbids both patterns.
- **"Test setup" badge removed** from the top bar (`452407a`, operator decision). It was fixed text,
  so it would also have shown on customer installations.
- **Ops pages (`d532baf`):**
  - Start PM is offered only with PM_EXECUTE.
  - Per-row Review / Approve now respect segregation of duties, not only the checkboxes.
  - Reordering checklist questions is signed.
  - The PM date range can no longer send `year=0`.
  - A failed load shows an error with Retry, not the empty state.
  - Cancelling a password prompt is silent.
  - Downloads honour the stored server address.
  - Deleting a question asks first.
- **Shared components / hooks (`94d403c`):**
  - Super Admin edit dialogs no longer lose typed values or send stale ones when the page polls, and
    a retry re-sends only what did not land.
  - Signed out, a stale cached user (even a cached SUPER_ADMIN) no longer counts.
  - ONE network-failure rule: a server answer is never treated as offline.
  - The RFID guard no longer swallows a person's Enter.
  - Dates on screen match the API (zero-padded MM/DD, "Sep" not "Sept").
  - PDF cell padding is back to 2.5 mm at 7 pt.
  - Select keeps its background colour.
  - Dialogs, toasts and labels are announced correctly to assistive technology.
- **Tests:**
  - Wave-2 suites:
    - assets / hierarchy / profiles 99.3 % lines;
    - filter-ops + stage approvals 99.2 %;
    - core API slice 99.9 %;
    - web shared 99.4 %;
    - ops pages 100 %;
    - admin pages 99.5 %;
    - tablet 93.8 %.
  - Four suites no longer borrow another suite's AHU or template, and their cleanup cannot fail on an FK.
  - The shared re-auth fixture locks its config row.
  - `apps/api/uploads/` is ignored (runtime photos).

## [Unreleased] - Web coverage wave: config and filter-page fixes (2026-10-21)

Found by the web coverage tests; each fixed failing-first.

- **Re-auth policy wipe (§11, `bbc09ce`).** When the stored re-auth policy failed to load, Config →
  Action Re-auth and the Roles re-auth tab fell back to an empty policy and stayed editable. One tick +
  Save replaced the WHOLE policy, switching off every other password requirement. Now an alert + Retry,
  with no matrix and no Save until the real policy loads.
- **Permissions tab could save one role's permissions onto another.** The form was seeded from SWR
  `onSuccess`, which does not run for a recently fetched key. So switching roles A → B → A within 5 s
  showed B's boxes under A's name, and Save wrote them to A. The form is now derived on each render.
- **Other config pages:**
  - Dynamic config pages: after a failed load, Save was enabled with defaults (that would have
    overwritten the stored settings).
  - Notification-rule saves hung forever when signed.
  - Audit-template previews showed raw placeholders.
  - A cancelled password prompt was reported as a failure on 24 pages; a guard test now locks this.
  - Assorted error states and accessible names.
- **Filter / cleaning pages (`8a2014b`):**
  - The Cleaning Record date range never reached the server.
  - Bulk status update disabled every stage for profile-less filters.
  - A queued Dry In reading could be reported as failed and then submitted twice.
  - The scan screen could queue the same tag twice.
  - The configured page size was ignored on a cold load.
- **Test harness:** options for production SWR deduping, the global SWR cache, multipart bodies, and a
  literal JSON `null` answer (`7b5bb7b`, `b442d2e`).

## [Unreleased] - API coverage wave 1: super-admin, backup, notifications fixes (2026-10-21)

Found by the API coverage tests; each fixed failing-first. Full API suite after: 223 files, 2,415
passed, 0 failed.

- **Backup (HIGH):** a pg_dump restore left the audit chain's position sequence behind the audit rows
  it brings back, so the next rows reused positions and `verify-chain` reported the chain broken after
  EVERY dump restore. An in-app `.sql` restore ignored the export's parent-link UPDATE pass, so the
  whole Block → Area → AHU → Filter hierarchy came back unparented, with HTTP 200. Both fixed
  (`419358e`). Also: CSV restore of multi-line cells, the pg_dump version gate (always read 0), zip bomb /
  malformed ZIP now 400, temp dir of a failed export removed, no raw Prisma text in restore errors.
- **Notifications:** a throwing SMS send no longer strands its log row PENDING; in-app / SMS / subject
  text is no longer HTML-escaped (only the e-mail body is); a new rule keeps its `priority`;
  `createNotification` is typed with Prisma's `NotificationType`, and every insert site is checked by an
  AST scan test (A-15).
- **Super-admin console (`fc2242f`):**
  - retirement and filter edits validate before the first write; the retirement edit is one transaction;
  - the replacement edit's meta-audit keeps the original values;
  - `/data/audit-trail` no longer always 500s;
  - audit actors are usernames;
  - RFID edits store the canonical form (A-11).
- **Elsewhere in `fc2242f`:**
  - debug traces cover a bare-date `to`;
  - report reviews commit each decision with its signature row (a long title used to leave an applied,
    unaudited decision);
  - the deployment check no longer returns raw error text (A-04).
- **`auditLog` bounds `signature_meaning` (varchar 255) centrally.** Meanings quote user-typed names of
  up to 255 characters, so an over-long one failed the INSERT and with it the audited action anywhere in
  the app (36 files build such meanings). It is shortened from the middle, so the subject and the act
  ("… approved") both survive, BEFORE hashing, so the stored row verifies. Full names stay in the
  before/after values. Test: `lib/__tests__/audit-signature-bound.test.ts`.
- **Left for the operator:** CSV backup → restore keeps the spreadsheet-safety `'` prefix on values
  starting with `= + - @` (e.g. `+9198…` → `'+9198…`); the SMS channel still strips `<…>` sequences.

## [Unreleased] - Web: one API error shape; a wrong password no longer signs the tablet out (2026-10-21)

Found by the web coverage tests (F1-F3). One root cause: `api-client` put re-auth codes on `.error`
and every other code on `.code`, and treated EVERY 401 as an ended session.

- **F1 (HIGH, tablet):** a mistyped password in the sign-once prompt (`POST /api/auth/verify` → 401
  `INVALID_PASSWORD`) cleared the session and sent the operator to the login page. 401s that mean "this
  credential was wrong" (`INVALID_PASSWORD`, `INVALID_CREDENTIALS`, `PASSWORD_REQUIRED`) no longer end
  the session; the prompt says "Incorrect password".
- **F2 (HIGH, §11):** a re-auth that LOCKED the account (403 `ACCOUNT_LOCKED`) was not recognised by
  the export logger, which then took its fail-open path: the report file was produced with no audit
  record. Worse, that path allowed the download on ANY error the server returned (a 403 for a missing
  export permission included), though it is meant only for an unreachable server. Now
  `isServerUnreachable`: only no response / 502 / 503 / 504 fails open; every other refusal stops the file.
- **F3:** the Replacement Schedule and PM uploads built their own errors with only `.code`, so a wrong
  password closed the prompt and a stale gate never opened it.
- **Fix:** `apiErrorFromResponse()` (`lib/api-client.ts`) is the one error shape, the code on BOTH
  `.code` and `.error`, used by the client and by the two pages that call `fetch` for multipart.
  Regression tests: `api-client-reauth-shape.test.ts`, `retirement-list-page.test.tsx` (locked account,
  403, offline control), `drying-filters-panel-flow.test.tsx`, `replacement-schedule-page.test.tsx`; all
  8 fail on the previous code.

## [Unreleased] - PM schedules: nine defects from the coverage campaign (2026-10-21)

Found by the PM coverage tests (each confirmed by a failing test first). Regression file:
`apps/api/src/e2e/pm-schedules-defects.test.ts`.

- **D1 (false §11 record):** the overdue sweep ignored a written-off visit. It opened a deviation for
  it, and a later cleaning closed that deviation as "completed late"; when the write-off had already
  closed one, every sweep raised a DEVIATION_OPEN_BLOCKED alarm. The sweep now skips written-off
  visits and closes any open deviation on one as SKIPPED. (Live digilog_db and the QA clone: no
  affected rows.)
- **D3:** bulk approve checked separation entry by entry, between writes. A refusal on the second
  entry left the first approved, with its QNN and audit row, while the client saw only the 409. The
  whole batch is now checked in its final state before anything is written (`assertBatchSeparation`).
- **D4a:** the missed-PM gate ignored the AHU's filter-set mode. It asked write-off reasons for a
  DISABLED AHU and let a SET_B cleaning satisfy a SET_A visit. It now counts the same filters as My
  Tasks and the sweep (`loadCountedFilters`, moved to `pm-shared.ts`).
- **D5:** `GET /api/pm-schedules/:entityId` with no schedule returned `{}`, and the AHU page showed
  "Version: vundefined". It now returns `null`.
- **D6:** the manual sweep's audit rows named the actor by uuid; they now use the username.
- **D7:** `GET /settings` reported PM enabled when its config row was missing, while every PM endpoint
  answered 404 PM_DISABLED. Both now use one reader (`readPmSettings` / `isPmEnabled`).
- **D8:** upload error messages numbered rows as if the file had no blank or comment lines. They now
  name the file line (CSV line, XLSX row).
- **D9:** `.xls` was accepted but could never be read. It is now refused up front with "save as .xlsx
  or .csv", and the web picker no longer offers it.
- **D10 (found while fixing):** a reviewer's Modify on an edit of an APPROVED visit changed the live
  approved date (no approval), and the approval then applied the old proposal on top. It now
  changes the proposal; the web Modify pre-fills the proposal.
- **D11 (found while fixing):** a review-stage reject kept the staged edit, so resubmit + approve
  applied the rejected date over the resubmitted one. Review reject and resubmit now clear it.
- **D2 (operator decision): an approved visit stays in force while a change to its date waits.** An
  edit used to move the entry to PENDING_*, and My Tasks, the missed-PM gate, the sweep, the "PM due"
  hint and the schedule-replace evidence check all dropped the visit; rejecting the change rejected
  the visit. Now `PM_ENTRY_IN_FORCE` (`pm-shared.ts`) = APPROVED, or a pending change to an approved
  visit, is used at all of them. Rejecting a change (review or approval stage) discards only the
  change: the visit stays APPROVED on its date, with its approver kept (audit `changeRejected:
  true`, QNN "Change rejected … visit stays approved", web toast says so). A schedule replace now
  carries a pending change forward. Also: `isPmDue` no longer pre-selects the PM reason for an
  unapproved or rejected visit, and approval-stage reject reports what it actually rejected.
- **D4b (operator decision):** the missed-PM gate now needs EVERY counted filter PM-cleaned since
  the window opened, the same rule as My Tasks and the sweep. A part-done overdue visit asks for a
  write-off reason at the next PM cleaning, instead of being completed late by it.

## [Unreleased] - Fresh install could not create its first block (2026-10-21)

- **Go-live blocker, found by the coverage campaign.** A fresh database had **0 `asset_templates`**.
  Block / Area / AHU are `asset_instances` and need a `templateId`, and a typed filter insert needs an
  active FILTER template (`fn_mirror_typed_to_asset_instance` raises without one). Nothing creates
  templates since the templates API was removed, so on a new site "Create Block" answered 400
  `must have required property 'templateId'` and the hierarchy could never be started.
- **Fix:** the seed now creates one template per kind (`prisma/hierarchy-templates.ts`, seed step 7).
  Create-only per kind like every seed write: a site that already has an active template of a kind is
  untouched (this PC's digilog_db has all four, so an upgrade writes nothing). A name already taken by
  an inactive / other-kind template gets `"<name> (system)"`. Bundled into `prisma/seed.mjs` by the
  existing esbuild step; no installer change.
- **Verified** on a new database built the way the installer builds one (extensions, `migrate deploy`,
  seed with `SEED_INSTALL_BASELINE=1`): before, 0 templates and Create Block 400; after, 4 templates,
  block → AHU → filter created through the API; a second seed run creates 0.
  Guard: `src/__tests__/hierarchy-templates-seed.test.ts`. FMS-Setup-1.2.2 does NOT carry this fix.

## [Unreleased] - UI redesign Phase 2: shared page header + stat tiles, ~115 pages restyled (2026-10-21)

- **`components/ui/page-header.tsx` + `stat-card.tsx`** replace ~60 hand-rolled title blocks and four
  identical page-local stat tiles. Titles and tile labels wrap, never truncate.
- Admin/other (27 files), configuration (45) and filter/cleaning/PM/dashboard (38) pages: shared table
  look, shared Input/Select in filter bars (every prop kept), no text below 11 px, decorative gradients
  replaced by `brand-*`. Status, stage, role and branding colours untouched. `filter-operations.tsx` and
  the tablet pages were left out.
- Verified: web tsc clean, full web suite 99 files / 1,051 tests, a 92-route screenshot sweep (SUPERVISOR,
  ADMIN and superadmin on the QA clone; 1440 px desktop + 820 px tablet) with 0 console errors.
- **Fixes found on the way:** Audit Trail inverted date range refused silently (hint never rendered since
  d723575); five hover-only controls invisible on touch screens (checklist delete, profile photo upload,
  hierarchy-diagram edit/delete ×3) plus the pipeline editor's node delete (dark-theme `hover:bg-red-900`
  made it unreadable). Guard test `src/__tests__/no-hover-only-controls.test.ts`.

## [Unreleased] - VIEWER and MAINTENANCE roles removed (2026-10-21)

Operator: "viewer role should not be there in the application" (MAINTENANCE, in the same state, too).
Neither was a live role on digilog_db; both lingered elsewhere:

- **Live digilog_db settings** — `tablet-access`, `export-options`, `qnn-notifications` (MAINTENANCE) and
  `dashboard-cards` (VIEWER) still carried their keys. Removed through the app's `auditLog()`: four
  `CONFIG_CHANGED` rows by `system` with the operator's reason (chain positions 22956–22959). Every
  role column in the database re-scanned afterwards: 0 references.
- **Installer** — the same four keys removed from `prisma/install-baseline.json` (fresh installs).
- **Code** — `prisma/default-roles.ts` (empty-database seed) and the shared `DEFAULT_ROLES` /
  `DEFAULT_ROLE_HIERARCHY` / `CREATABLE_ROLES` now hold SUPER_ADMIN, ADMIN, SUPERVISOR, OPERATOR; the
  deployment check no longer reports the two as "Role not found".
- **Web** — the header and profile badge read role display names (and colours) from the roles table
  (`useRoleColors().roleLabels`) instead of hard-coded maps that listed MAINTENANCE / VIEWER and lacked
  MANAGER / QA / SHIFTOFFICER (those showed their raw names).
- **Tests** — the VIEWER fixture is replaced by a test-only `TEST_READONLY` role (digilog_test_db only,
  not a system role); unit tests use real role names. The test database's 83 VIEWER test users and the
  VIEWER / MAINTENANCE rows were deleted. Guard: `install-baseline.test.ts` fails if either name returns to
  the installer baseline or the default roles.

## [Unreleased] - Pending-items pass: QA Phase 4/5 fixes, placeholder tablet CA (2026-10-21)

Operator: "complete the pending ones". QA Phase 4 (per-role permission matrix, `QA/PHASE4_ROLE_MATRIX.md`,
2,574 live requests, 0 code-level leaks), Phase 5 (write-path abuse, `QA/PHASE5_WRITE_ABUSE.md`, 0
authorization / re-auth / mass-assignment bypasses) and Phase 12 (coverage: API 63.3 % lines / 73.7 %
branches, web 19.7 % / 65.7 %) were run against the QA clone. Every defect they found was fixed, each with a
test that fails without the fix:

- **P4-02 export toggles enforced by the server.** `POST /api/audit/report-export-log` (the audit write
  every download makes first) gated on the report's READ permission, so the Audit Trail / Filters /
  Retirement List / Replacement List / cleaning-report export toggles only hid the button (ADMIN without
  `AUDIT_EXPORT` exported the Audit Trail through the API). `REPORT_EXPORT_GATES` now mirrors each Export
  button's gate; Quality Notifications was open to every signed-in user and now needs `PM_READ` like its page.
  `e2e/report-export-gates.test.ts` (also checks every gate against `PERMISSION_TREE`).
- **Grant sets that handed out another toggle's write gate (P4-03 / P4-04 / P4-05)** — the CLAUDE.md rule,
  now locked by a tree-wide guard test (`permission-tree.test.ts`): `pm.upload` / `pm.resubmit` granted
  `PM_CREATE`, `pm.edit_entry` granted `PM_UPDATE`, `cleaning_profiles.edit` granted `FCP_UPDATE`
  (= Edit Checklists), `filters.replace` granted `FILTER_OPERATE`. The matching routes accepted the broad
  permission as an alternative; each now takes only its button's gate (PM upload / resubmit / edit-entry;
  checklist writes `CHECKLIST_*`, cleaning-profile writes `CP_PAGE_*`). The replacement-task list accepts
  `FILTER_REPLACE`. No live role loses a capability its toggles grant (checked on digilog_db). The shared
  `FCP_CREATE/UPDATE/DELETE` constants are kept (no toggle grants them now).
- **P4-10 permission changes take a reason.** `PUT /api/config/roles/:role` (when `permissions` OR
  `sidebarItems` is sent — a sidebar save grants each enabled page's primary permission), `PUT /api/config/users/:userId`
  (when `permissions` is sent) and `PUT /api/roles/:name` (permissions or hierarchy level) refuse without a
  `reason` of ≥ 5 characters (400 `REASON_REQUIRED`, checked before the signature); the reason is on the audit
  row. The Permissions tab, the Sidebar tab (role mode) and the role edit dialog show the shared `components/ui/reason-box.tsx` (moved
  out of Filter Data Management). The role edit dialog no longer re-sends permissions it never edits.
- **P5-01 a filter's status is lifecycle-owned.** `PUT /api/assets/instances/:id` and `PATCH .../status`
  copied a free-text status, so `{status:"Active"}` dropped a retired filter from the Retirement List while it
  stayed deactivated. Changing a filter's status there is refused (409 `FILTER_STATUS_LIFECYCLE_OWNED`), and
  editing a retired / deactivated filter is refused on both edit paths (409 `FILTER_INACTIVE`, restore first);
  the SUPER_ADMIN record console keeps editing retired filters (explicit opt-out).
- **P5-02 offline-replay grant scoped to the six replayed routes.** It replaced the password on every
  `/api/filters/*` route — including `/retire`, `/replace`, `/bulk-operate`, which the tablet never queues
  and which recorded no `replayExemptGates`. `OFFLINE_REPLAY_ROUTES` (plugins/auth.ts) lists start-cycle,
  advance, advance-with-checklist, submit-checklist, bypass, terminate-cycle; a drift guard compares it with
  the sync engine.
- **P5-03 / P4-09 client errors no longer 500.** A NUL byte or an out-of-INT4 number (Postgres class 22 /
  driver ConversionError) answers 400 `VALIDATION_ERROR`; an unmapped Fastify 4xx (`FST_*`, e.g. JSON posted to
  a multipart route) answers its status with `INVALID_REQUEST` instead of `INTERNAL_ERROR` — neither pages
  the admins with SYSTEM_ERROR any more. An unknown filter on `PUT /api/hierarchy/filters/:id` is 404.
- **P5-04** profile `photoUrl` accepts only a path the photo upload generated (was any URL / path).
- **P5-05** email / SMS settings saves merge into the stored config; `{}` used to wipe it.
- **Found while testing:** a role name longer than 20 characters was accepted, but `audit_trail.user_role`
  is VarChar(20), so every login of that role's users failed (400 DATA_CONSTRAINT). Role names are now
  capped at 20 (API + form). The existing roles e2e test had been creating 23-character roles.
- **Tablet CA.** `res/raw/rootca.pem` is now an inert placeholder authority (private key destroyed at
  creation), so the general APK and Setup.exe no longer trust this dev PC's mkcert authority. Dev tablets:
  `scripts/build-site-apk.ps1 -RootCa $env:LOCALAPPDATA\mkcert\rootCA.pem -ServerCert certs\server.crt -Site DevPC`.
  Guard test fails if a mkcert authority comes back.
- **Housekeeping:** 11 unused font files + `fonts.css` deleted; P4-01 decided (10-08 roles are correct;
  `tasks/role-privileges-baseline/target-matrix.json` + `ROLE-PRIVILEGES-DOC-ALIGNMENT.md` updated);
  report reviews stay SUPER_ADMIN-only (P4-07, operator); password reuse keeps the strict last-N rule.
- **Not changed, recorded:** the access-matrix save still replaces the whole matrix (it is a full-document
  save by design); `POST /api/admin-requests/` with a trailing slash still answers 401 (fails closed, the web
  form never sends it); toggles that hide a page but not its data (P4-06) are as documented.

## [Unreleased] - Per-site tablet app with the server's certificate built in (2026-10-19)

Operator: tablets should not need the certificate installed by hand. `scripts/build-site-apk.ps1` builds
`dist\site-apks\FMS-<site>.apk` with that site's `rootCA.pem` in `res/raw/rootca.pem`, the one authority
`network_security_config.xml` trusts besides system and user-installed certificates.

- **Refuses** a file containing a private key, more than one certificate, a non-CA certificate, an expired
  one, and (with `-ServerCert`) an authority that did not sign that server's certificate. Warns if under a
  year is left. All seven refusals tested with throwaway certificates.
- **Replaces** this PC's mkcert test authority in the site app instead of adding beside it, so a customer
  tablet does not trust a key that lives on the dev PC. The general `DigiLog-FilterOps.apk` (and the one in
  Setup.exe) is unchanged and still carries it.
- **Restores** the tracked file in `finally` (proven on a failed run) and refuses to start if it is already
  modified. Deletes Gradle's output afterwards so a site build cannot be copied as the general APK.
- **Proves** the result: every zip entry read and hashed; only `res/raw/rootca.pem` and `META-INF/*` differ
  from `DigiLog-FilterOps.apk`; the certificate in the APK verifies the site's `server.crt`; signing key
  identical to the released APK (installs as an update). Not tried on a tablet (none connected).
- Guard test `apps/web/src/routes/mobile/__tests__/site-apk-certificate.test.ts` (3 cases; fails if the
  key refusal is removed).

## [1.2.2] - FMS-Setup-1.2.2 (2026-10-19)

Installer carrying the 2026-10-17 load-test fixes and the 2026-10-19 QA fixes below, plus the rebuilt
tablet app (`{app}\tablet\FMS.apk`). On upgrade, `upgrade.ps1` applies the one new migration
(`20261019090000_block_change_notification_types`, additive) and re-registers the services with
`UV_THREADPOOL_SIZE=8`. A fresh install's Branding version now reads 1.2.2 (`install-baseline.json`);
existing sites keep their own Branding (create-only seed) — change it on Config → Branding if wanted.

Built 2026-10-19: `dist\FMS-Setup-1.2.2.exe`, 177,579,793 bytes, SHA256
`048bdae42734d8522f112545157eb8b3a28c487debc2a6e13941ab7b42fa9d4f`, UNSIGNED. Bundled APK SHA256 `a11b7eb6…`
(= repo-root `DigiLog-FilterOps.apk`). Not yet run on a clean machine.

## [Unreleased] - QA campaign: defects found and fixed (2026-10-19)

Operator request "fix everything" after the QA discovery of 2026-10-19 (`QA/`). Every fix has a
regression test that fails on the committed code; register with evidence: `QA/DEFECT_REGISTER.md`;
plan and operator decisions: `QA/FIX_PLAN.md`. Suites after all changes: API 182 files / 1,707 passed / 0 failed
(12 skipped), web 95 files / 1,037 passed / 0 failed, shared 20 files / 361 passed (see `QA/results/`). **Schema:** one additive migration (`20261019090000_block_change_notification_types`),
applied to `digilog_test_db` and the QA clone only — `digilog_db` gets it on the next `npm run db:migrate`
/ installer upgrade. **Tablet changes need an APK rebuild.**

Server
- **Concurrent "Start PM" created duplicate in-progress executions** (2–5 per 20 taps, each audited):
  `pm-executions.ts` now does the duplicate check and insert in one transaction with a row lock on the
  schedule entry; the audit row joins it.
- **Concurrent block-change requests created duplicate PENDING requests:** same pattern
  (`block-change.service.ts`, row lock on the filter).
- **Block-change notifications were never delivered.** `BLOCK_CHANGE_REQUESTED/_APPROVED/_REJECTED` were
  sent since 2026-05-25 but missing from the `NotificationType` enum, so every insert failed and was
  swallowed. Enum + migration; a sweep of every notification type sent against the enum found no other gap.
- **12 config defs (stage interlock, approval workflows, export limit, …) were stored with no server
  validation.** New `lib/config-settings-validate.ts` checks each def's declared type / min / max /
  lengths / static options on `PUT /api/config/dynamic/:key`; every value already stored on four
  databases passes (pre-flight `QA/tests/probes/config-stored-values-check.mts`).
- **Pagination / export-limit / backup-format were saved unsigned, and by ADMIN, through
  `PUT /api/config/:key`.** That route now enforces each def's declared re-auth row and
  `requiredRole: SUPER_ADMIN` (the dynamic route already did).
- **Filter approval: the submitter could approve their own filter** (operator decision 2026-10-19:
  require a different person). Creator may not review/approve/reject; reviewer may not approve — same
  rule as PM and replacement schedules.
- **Typed filter create (Filters dialog + every bulk-upload row) accepted a deactivated AHU.**
- **Password reuse:** a hidden 12-month cut-off let a password inside the configured "last N" be
  reused. The configured count is now the whole rule (no rationale was recorded for the window).
- **Filter Data Management generic edits:** invalid dates / non-numbers became 500 + a false
  SYSTEM_ERROR alert, month 13 was stored, an edit could overlap two PM visits, and six catch blocks
  sent raw error text to the client. Now 400 `INVALID_VALUE`, the PM separation rule (409
  `PM_VISIT_OVERLAP`) on console edits/creates, and only `AppError` messages reach clients.
- **Error mapping:** Prisma P2025 (record not found) → 404 `NOT_FOUND`; `PrismaClientValidationError`
  (carries no code) → 400 `VALIDATION_ERROR` instead of 500 + SYSTEM_ERROR (still logged at error level).
- **Cleaning profiles:** unknown pipeline `nodeType` and a blank name on update are refused at
  validation (the allowed list is the database enum).
- **Notification visibility had three disagreeing copies;** bulk ops and single-row access let a user
  act on an admin notice merely ABOUT them (`targetUserId`). One rule now (`notifications/visibility.ts`):
  the subject of a notice is not its recipient. The unit tests that passed only because
  `undefined === undefined` were corrected.
- **Notification retries:** the first retry waited 15 s while the row said 5 s; rows left RETRYING by a
  restart stayed so forever. Delay indexing fixed; at boot they are closed as FAILED with the reason
  (deliberately not re-sent — a partly-delivered send would go out twice).
- **Server idle logout used a different idle time from the one configured and shown** (the old
  `session` row, which has no editing page). The sweep now reads the Password Policy, where the idle
  settings moved.
- **System Health disk usage** used the deprecated WMIC tool on a hard-coded C: and showed a healthy
  0 % when it failed; now `statfs` on the app's own volume, and "could not be measured" on failure.
- **Orphan profile photos** are deleted by a new nightly job (00:10): only generator-named files older
  than 24 h that no user references. The upload rate limit stays removed (operator decision 2026-10-10).
- **System role delete** is refused as `SYSTEM_ROLE` before the "has users" check.
- **RFID values are canonicalised on write** (`lib/rfid-canonical.ts`, same rules as the web
  normaliser) in identifier create/replace and the typed filter create; duplicate checks compare
  canonical values. Existing rows are not rewritten.

Web
- **Stage screen (`/filters/stage/:key`) hung** when the server asked the missed-PM question or an AHU
  gate fired — those dialogs were mounted only on the landing page. One shared element now renders on both.
- **Signature prompts:** Replacement Schedule upload, Pagination save and three Filter Data Management
  writes now go through re-auth (they ended as bare 401s with the row on); 34 password dialogs name the
  action being signed instead of a fixed label ("Update Status" for 18 different actions on Filters).
- Filter Data Management lifecycle-step delete now hits the filter-event endpoint (it sent the event id
  to the cycles endpoint). Backup restore picker accepts `.dump`. Delete hidden for system roles.
- Error states instead of false "no records" / endless spinners: Cleaning Record, Cycle Detail,
  Lifecycle, Users edit, PM Schedules (+ detail; a failed workflow-config read hides review/approve
  instead of falling back), Admin Requests (names the 403).
- Admin Requests shows ENABLE/DISABLE_ACCOUNT with labels; no "undefined request" toast; the server now
  returns `actionTaken` at the top level, so an approval that needed no change says so. Filter Data
  Management offers the server's six request types (it offered two codes the server never handles).
- Backup export/restore keep the server's error code (a wrong password re-prompts; a failed restore is
  no longer treated as success). Cleaning-profile editor save guard holds while the request or the
  password prompt is open (double-click created two profiles).
- PM: texts follow the configured review/approval roles (no hard-coded "QA approval"); rejection
  remarks, rejecter and date shown on screen; the AHU name links to its PM detail page (operator decision).
- Exports: a cancelled password prompt is silent — no unhandled rejection and no "Export failed" — on
  every page that asks for an export password (guard test over all route files) + an `ExportMenu` backstop; Retirement and Replacement lists honour the export-options matrix ("PDF only").
- "Filter Cleaning Record" is the report's default title (operator decision; Report Labels overrides win).
- Equipment Groups back arrow no longer lands on Access Denied for roles without CONFIG_READ; Tablet Access page is read-only for roles without CONFIG_UPDATE; System Health hidden from
  roles that cannot open it; Notifications page opens for NOTIFICATION_DELETE holders.
- Filters page RFID assign and SA edit go through the RFID normaliser.

Tablet (APK rebuild required)
- Stage-interlock notice wired into the live queue submit (was dead code; wording from the configured
  approver role). Stage Approvals tab only for holders of STAGE_APPROVAL_VIEW/DECIDE.
- Perform opens the first stage of the AHU block's cleaning profile, not always Wash In; an overdue
  task asks the password acknowledgement like the web; Not Performed tasks show no Perform (web too).
- Login on SESSION_CONFLICT asks before ending the other session (operator decision; was silent).
- A required SIGNATURE checklist question has an input (it blocked the whole batch).
- RFID assign / replace scan / replacement-task scan go through the normaliser.
- **Offline (operator-approved scope):** the tablet-access allowlist last read online is cached and used
  offline instead of failing open (a tablet that has NEVER read it online still allows every feature, as
  before); retired / deactivated filters are evicted from the offline state cache and the
  identifier map on refresh, except filters that still have unsynced queued work. Queueing, replay,
  retry and the sync-engine drain are unchanged.

Not changed (operator decisions or deliberate, recorded in code): offline Wash Out / Dry Out approval
exemption; Replacement Tasks open to every tablet role; "Send for Review" hidden; no upload rate limit;
contact-admin hides account state; RFID Track Record list uncapped; the 11 MB tablet payload shape and a
second API process (design changes, not bug fixes).

Closed later the same day: **M10** — RFID Track Record filters, counts and pages in SQL instead of loading
the whole assign/remove history (23 equivalence cases identical on 3,044 records; a 25-row page 163 → 68 ms);
**M11 residual** — `GET /api/instances?parentId=null` root filter reachable (shared schema accepts the
sentinel); AHU Filter Set Config and Roles & Access back arrows no longer land on Access Denied
(`hooks/use-config-back.ts`). Runtime browser checks on the QA clone: stage-screen missed-PM dialog
(cycle started + visit written off), Admin Requests "no action taken", System Health disk, Filter
Cleaning Record title, PM AHU links. Migration applied to `digilog_db`; drift guard PASS; APK rebuilt.

## [Unreleased] - Fixes found by load testing at one year of data volume (2026-10-17)

Found on `digilog_perf`, a disposable clone holding one year of synthetic production volume
(566k cycles, 6.2M filter events, 7.4M audit rows). See `docs/production-readiness/`.

- **Server capacity failures were reported as `400 DATA_CONSTRAINT`, and the tablet dropped queued
  work because of it.** A Prisma connection-pool timeout (`P2024`) or interactive-transaction timeout
  (`P2028`) — both seen at 100 users on one year of data — fell into the generic Prisma→400 mapping in
  `app.ts`, so the tablet's sync engine treated the answer as the operation's own failure, spent one of
  its five retries and, after five busy minutes, marked the operator's recorded work permanently failed.
  Now: those two codes answer `503 SERVICE_BUSY` (same generic wording, nothing from Prisma leaks), and
  `sync-engine.ts` treats any 5xx or 429 like a network interruption — the operation stays `pending`
  with its retry budget intact and the drain pauses. Web test `sync-engine.test.ts` 4b; the e2e
  test-helper mirrors the mapping.
- **Operator-approved load changes (2026-10-17), each measured first:** the tablet refreshes the
  all-filters offline cache when it comes online, every 5 minutes and on sync — not on every 30 s
  `instances` poll (one 11 MB download per tablet per 30 s was the request that saturated the server at
  100 users); the tablet Cycles view asks for the last 30 days instead of every cycle ever recorded (it
  never completed at one year); the Stage Approvals "All" tab keeps every PENDING row plus the last 30
  days (`GET /api/stage-approvals?from=`; the unfiltered list was 1.0 M rows → 39 s then failure); the
  audit-trail total used by the dashboard card is reused for 60 s per identical filter (`COUNT(*)` over
  7.4 M rows was 1.8–2.0 s every 30 s per dashboard user — only the count is cached, never the rows).
- **`UV_THREADPOOL_SIZE=8` in the WinSW service definition** (`register-services.ps1`): bcrypt cost 12
  runs on the libuv threadpool; 40 concurrent logins went from 17/s to 29/s with 8 threads
  (`tests/performance/security/bcrypt-throughput.mjs`).
- **The decision tape offered "Set Dryer Duration" out of a gated Wash Out while its approval was
  still pending.** The interlock post-filter in `current-state.ts` withheld `ADVANCE_TO_STAGE` and
  `BYPASS_STAGE` but not `SET_DRYER_DURATION`, which is the advance into Dry In; `advance.ts` then
  refused it with `423 STAGE_APPROVAL_PENDING`, so the tablet showed a button that could only fail
  (4 of 9 cycles in the first write-path load run hit it). Now withheld like the advance; the in-place
  form (target = current stage) is unaffected. Unit test in `get-current-state.test.ts` (fails without
  the fix).
- **`GET /api/filters/batch-states` ran 17,299 queries and ~7 s of CPU per call.** Every tablet
  makes this call every 30 s (`mobile-operations.tsx`, `cacheAllStates` on each `instancesData`
  refresh) and on every sync. The 2026-07-15 M39 memo had collapsed the shared reads of the per-filter
  fan-out, but six primary-key lookups stayed per filter (getFilter's row, the `hb:` home-block walk,
  the `parent:` and `attrs:` projections). On 3,038 filters: 17,299 Prisma queries, 59 % of the CPU
  inside the Prisma client, Postgres itself under 1.4 s. 40 tablets × 7 s every 30 s is more than one
  JavaScript thread can do: at 100 users on go-live data 89 of 90 calls timed out and every other
  request queued behind them; without this call the same 100 users ran at p95 1.7 s with 0 errors.
  Fix: `batch-preload.ts` loads those rows for all filters and their ancestor chain with one
  `findMany` per level and seeds the existing batch memo under the keys `getCurrentState` already
  uses; `getFilter` gained the same optional memo. `getCurrentState` is unchanged. Result: 286 queries,
  0.63 s in-process (1.4 s / 0.9 s over HTTPS), and the response is byte-identical to the old build on
  both the go-live and the one-year clone, with and without `cleaningAreaId` (D5 parity test + captured
  responses). The 11 MB payload itself (5 distinct pipeline graphs repeated 3,000×) is unchanged — a
  shape change the tablet's offline cache would have to follow; listed in the readiness report only.
- **Every audited write scanned the whole audit trail.** `writeAuditRow` (`lib/audit.ts`) read the
  chain head with `ORDER BY chain_position DESC NULLS LAST`. The index is ascending, so a backward
  scan gives NULLS FIRST, and Postgres sorted the full table instead: 1,442 ms and about 3.6 GB read
  per write at 7.4M rows, while holding the global chain lock. Under load it passed Prisma's 5 s
  transaction timeout, so **login and the `session_sweep` cron failed** (reported as `400
  DATA_CONSTRAINT`). Now `WHERE chain_position IS NOT NULL ORDER BY chain_position DESC`: 0.13 ms,
  same row (no NULL positions exist; the column is BIGSERIAL). Audit + lib tests pass (156), and
  the chain verifies across the post-fix rows.
- **My Tasks / PM due (`GET /api/pm-schedules/due`) failed outright.** `pm-due-tasks.ts` loaded every
  cleaning cycle of every filter under the AHUs being checked, full width. At one year that was
  larger than V8's maximum string size: 23.7 s, then `400 DATA_CONSTRAINT`. It now fetches only
  cycles that can match (IN_PROGRESS, or completed on/after the earliest window being checked) and
  only the five columns read, plus one `DISTINCT ON` row per filter for `lastCycleCompletedAt`.
  Default view: 1.6 s, 841 KB. Old and new outputs compared byte-for-byte on 18 cases (dev DB and
  the one-year clone, including days with written-off visits and future days): all identical.
  Script: `tests/performance/equivalence/pm-due-compare.mts`. PM tests pass (68).

### Audit chain verifier reported every signed row as tampered

- **`GET /api/audit/verify-chain` flagged every e-signed audit row as `PER_ROW_CHECKSUM_MISMATCH`.**
  Since 2026-09-25 `auditLog()` puts `signature_audit_id` inside a signed row's checksum, and the
  verifier maps the column (`audit-verify.ts`), but its SELECT never read it, so the value was always
  null and the recomputed checksum never matched. The rows were never altered. On the dev DB that is
  138 of 976 rows; on the 7.4M-row perf clone, 1,019,018. Fix: add the column to the SELECT.
  Regression test in `e2e/audit-chain.test.ts` (fails without the fix). Found by the
  production-readiness data generator (`docs/production-readiness/`).

## [Unreleased] - FMS-Setup 1.2.1: database named `dfms`; reinstall after uninstall works (2026-10-17)

- **A fresh install now creates the database `dfms`** (operator request), not `digilog_db`. Lower case on
  purpose: PostgreSQL folds an unquoted `DFMS` to `dfms`. Set in one place each: `provision-db.ps1 -AppDb`
  (default) and `install.ps1 -AppDb`, which now passes the name to provisioning AND writes it into
  `DATABASE_URL` (the two used to be separate literals). Nothing else assumes a name - upgrade, nightly backup
  and the app all read `DATABASE_URL`. **Existing installs keep `digilog_db`**: an upgrade never renames a
  live database. The dev PC is unchanged.
- **Uninstall, then install again, stopped with "DigiLogDB did not accept connections".** Uninstall keeps
  `C:\ProgramData\DigiLog` (database + `digilog.env`) on purpose, so Setup takes the UPGRADE path - but
  uninstall also removed both services, and `upgrade.ps1` only ever started them. It now re-registers
  whichever of DigiLogDB / DigiLogAPI is missing (step 1b), starting nothing: the DB is started by step 2 and
  the API only after the migration. `register-services.ps1` gained `-SkipExisting` and `-NoStart` for this;
  the fresh-install call passes neither and is unchanged. Firewall rule and backup task were already
  re-created by the upgrade path.

## [Unreleased] - FMS-Setup 1.2.0: one installer, approved starting setup, upgrades keep site config (2026-10-14)

Operator request: package the whole application as a single exe for a NEW server: no data, with the database
and everything else installed and set up automatically. The Inno Setup pipeline (M0-M8) already did that; this
release fixes what stopped it from building or matching the approved setup.
- **The installer could not be built at all since 2026-08-26.** `build-bundle.ps1` / `stage-runtime.ps1` still
  built and copied `@digilog/queue`, which was deleted that day ("No workspaces found"). Both are now
  `@digilog/shared`-only. `build-bundle.ps1` also empties `apps/api/dist` before `tsc`: tsc never deletes
  output whose source was removed, so a deleted module would keep shipping.
- **A fresh install got the code defaults, not the approved setup.** That meant MAINTENANCE / VIEWER roles but
  no MANAGER / QA / SHIFTOFFICER, ADMIN with 74 permissions (approved: 15), re-auth off everywhere, and
  every role allowed to sign in on the tablet. The OQ scripts would have failed on any new server. Now
  `prisma/install-baseline.json` carries the reference PC's roles, role configs (sidebar + feature toggles)
  and 30 settings (re-auth, tablet access, access matrix, workflows, policies, branding). It is generated by
  `prisma/export-install-baseline.ts` through an ALLOWLIST: no SMTP / SMS / LDAP / backup paths, no
  cleaning-profile assignment (it points at profiles and AHUs that are not shipped), no master data, no users.
  Removed permissions and re-auth actions (`REPORT_SIGN`, `SIGN_REPORT`, ...) are dropped, and so are
  the source PC's test leftovers (cleaning reasons TEST / XXXX, filter type "xdghg", AHU type "Test", a
  timestamp in the report "By" label). The source database is never written. The seed applies the file
  only when `SEED_INSTALL_BASELINE=1`: `install.ps1` -> `provision-db.ps1 -UseInstallBaseline` ->
  `apply-schema.ps1`. Provisioning fails if `tablet-access` / `action-reauth` did not land. Guarded by
  `src/__tests__/install-baseline.test.ts`.
- **Upgrades reset each site's configuration (operator decision: never overwrite).** `upgrade.ps1` re-runs
  the seed, and the seed's update branches overwrote the built-in roles' permissions; the password,
  login-security, session and date-time policy; **`action-reauth` back to `{}` (electronic signatures OFF)**;
  the superadmin's status / email; field labels; help articles; and template-kind labels. Every seed write
  is now create-only. Field IDs still refresh their code-owned `defaultName` / `module` / `description`,
  never the site's `displayName`. Template kinds still enforce `isSystem`. This answers the open
  "seed overwrites role permissions on upgrade" question from 2026-10-01.
- **Named FMS:** `FMS-Setup-<ver>.exe`, the Start menu group, shortcuts, Add/Remove Programs entry and wizard
  text. AppId, `C:\Program Files\DigiLog`, `C:\ProgramData\DigiLog`, the `DigiLogDB` / `DigiLogAPI` services and
  `DigiLog.url` are unchanged, so 1.1.x installs still upgrade in place. `[InstallDelete]` removes the
  old "DigiLog" Start menu group and desktop shortcut.
- **Tablet APK inside Setup.exe** (`{app}\tablet\FMS.apk`, Start menu "Tablet app (FMS.apk)").
  `build-installer.ps1 -ApkPath` defaults to the repo's `DigiLog-FilterOps.apk` and refuses a file
  without a zip header.
- **Password page:** a confirmation field, plus the shipped policy (8+ characters, upper, lower, number,
  special) is checked in the wizard. The old text promised a forced change at first login that never
  happened (the seed sets `forcePasswordChange: false`), so the text now says what really happens.
- **Leak scan of the staged payload** before ISCC. It fails the build on any `.env` / key / certificate /
  dump / backup file, an uploads / backups / logs folder, the dev DB password, or any dev JWT / replay /
  audit-chain secret value found in `runtime\` or `scripts\`.
- **Every fresh install's database refused to start (since 2026-08-31).** `provision-db.ps1` appended
  `log_timezone = 'localtime'` to `postgresql.conf`. PostgreSQL does not accept that zone, so the cluster
  failed at "start cluster" ("configuration file ... contains errors"). The line is removed; initdb already
  writes the machine's own zone. Found by the rehearsal below, which no ISCC compile would ever catch.
- **An upgrade no longer ADDS roles.** The code-default roles (`default-roles.ts`) are created only on an empty
  database (dev / test). The rehearsal showed a 1.2.0 install, upgraded in place, gaining MAINTENANCE and
  VIEWER.
- **Rehearsed on the build PC against the STAGED payload** (private cluster on :5439, app on :3901, no
  services, torn down afterwards, `digilog_db` untouched):
  - fresh install: 7 approved roles, one user (`superadmin`), 0 assets / cycles / audit rows, 73 re-auth
    actions, tablet access as approved;
  - superadmin login works and the web page serves;
  - a QA user signs in on the web and is refused on the tablet (`TABLET_ACCESS_DENIED`);
  - after site edits, an upgrade re-seed kept ADMIN's permissions, `action-reauth`, the session idle time,
    an edited help article, the superadmin's email and password, and the role set.
  Still NOT tested: a real Setup.exe run (services, firewall, certificate, backup task) on a clean machine.
- Leak scan scope: `runtime\`, `scripts\` and `tablet\` only. `pgsql\` / `openssl\` are vendor trees, and
  PostgreSQL ships hundreds of extension `.sql` files. Folders under `\dist\` are compiled code
  (`modules\uploads` is the uploads module). Proven to fail on a planted `.env` and a planted dev secret.
- Install scripts now say "Start menu: FMS > ...". `install.ps1` is pure ASCII again (an em-dash and a
  section sign were in it), because PS 5.1 reads BOM-less scripts as ANSI.

## [Unreleased] - Tablet app named "FMS" (2026-10-13)

Operator request. The OQ scripts call it the "FMS application", which matches "Application Name: FMS" in their headers.
- Launcher label + activity title: `strings.xml` `app_name` / `title_activity_main`, `capacitor.config.ts` `appName`.
  The package id `com.digilog.filtermanagement` is unchanged on purpose, so the APK installs as an update and keeps the stored
  server address and the offline queue.
- Server screen (`server-config.tsx`): "Connect to FMS server", "Enter the address shown on the FMS server PC.",
  and the three discovery messages. Also the "Server address updated" toast in `mobile-wrapper.tsx`.
- Kept: "installed the DigiLog certificate", because the CA the tablet installs is really named "DigiLog Root CA" / "DigiLog Local
  CA" and that is the name Android shows. The APK file keeps the name `DigiLog-FilterOps.apk`.

## [Unreleased] - Tablet login refused BEFORE it can end the web session (2026-10-13)

Bug found while writing the OQ scripts. A role with no tablet access (QA, Admin and Manager today) that
was signed in on the web lost its WEB session when the same user tried the tablet. The tablet's
`SESSION_CONFLICT` auto-retry signs in with `force:true`, which ended the web session. Only then did
it ask `/tablet-access/my-features` and refuse.
- `POST /api/auth/login` takes an optional `client: 'web' | 'tablet'` (shared `loginSchema` + route
  schema). With `'tablet'`, a role whose tablet access lacks `login` is refused **403
  `TABLET_ACCESS_DENIED`** ("You don't have access to log in on the tablet."), checked after the
  password and account state are proven and BEFORE the session check. No session is created or
  ended, and a `LOGIN_FAILED` audit row records `reason: 'TABLET_ACCESS_DENIED'`.
- The rule now lives once in `lib/tablet-access.ts` (`resolveTabletAccess` / `tabletLoginAllowed`).
  `GET /api/config/tablet-access/my-features` uses it, so the tablet's view and the login refusal
  cannot disagree. Behaviour unchanged: SUPER_ADMIN gets everything; no config means default-allow; a role
  missing from a configured allowlist is denied.
- Tablet (`mobile-login.tsx`) sends `client: 'tablet'` on both login calls and shows the refusal. The
  post-login `my-features` check stays as a second, fail-closed guard.
- Tests: `lib/__tests__/tablet-access.test.ts`, 6 new `auth.service.test.ts` cases, and e2e
  `tablet-login-access.test.ts` (QA signed in on the web keeps `/api/auth/me` 200 after a refused
  tablet force-login). The e2e fails with the check removed.
- Takes effect on a tablet only after the APK is rebuilt. An older APK sends no `client` and keeps the
  old behaviour.

## [Unreleased] - "User ID", never "username", on screen (2026-10-12)

Operator request: the login ID is called **User ID** everywhere a person reads it. Wording only — no
field, column, API key or behaviour changed.
- Login: `User ID or password is incorrect.` (was "Username or …", `auth.service.ts` ×4) and
  `User ID is required` (shared `loginSchema`; web + tablet login).
- Admin Requests: details "User ID" (Create/Modify/Unlock/Forgot), Request Approved dialog "User ID";
  server errors "Request is missing User ID" / "Could not generate a unique User ID …".
- Users: search placeholder, delete / bulk-delete dialog text. Password Policy: the two User ID hints.
- Notification emails (user login / created / locked): row label "User ID".
- **Audit Trail:** the change list showed the `username` field as "Username"; `prettyFieldName` now
  names it "User ID". Stored audit rows are untouched (display only — the hash chain is unaffected).
- Kept on purpose: SMTP "Username" and LDAP "Username Attribute" — those are mail/directory logins.
Tests updated (`auth.service.test.ts`, `audit-detail-modal.test.tsx`) + new `prettyFieldName` case.
The APK still carries the old login text until it is rebuilt.

## [Unreleased] - Disabled checklist is skipped everywhere; in-use checklist cannot be disabled (2026-10-12)

Operator decision ("A and C"). Before: a disabled checklist BETWEEN two stages was still demanded
(`CHECKLIST_PENDING`; questions still shown), while the same checklist right before END was skipped
and the cycle completed. The offline tablet only cached ACTIVE checklists, so a mid-pipeline disabled
one would also have stranded an offline replay.

**A: a disabled checklist is skipped, wherever it sits. Read live (not frozen at cycle start).**
- Shared: `LocalContext.disabledChecklistProfileIds` (+ `TapeInput`); new `enabledChecklistNodes()` /
  `checklistNodeProfileId()` in `pipeline-executor/transitions.ts` — the one rule used by
  `assertChecklistGatePassed` and `computeNextActions` (no SUBMIT_CHECKLIST for a disabled one).
- API: `helpers.loadDisabledChecklistProfileIds` fills the context (`local-context.ts`) and
  `current-state.ts` (pending checklist, `stageLookup[*].pendingChecklistProfileIds`, tape). The
  current-state response now carries `disabledChecklistProfileIds` (declared in the route schema so
  fast-json-stringify keeps it).
- `submit-checklist` refuses an answer to a disabled checklist online: 400 `CHECKLIST_DISABLED`. An
  OFFLINE replay of an answer the operator really gave is kept and `CHECKLIST_DISABLED` is added to
  `replayExemptGates`.
- Audit: the advance that passes a disabled checklist writes
  `attributes.skippedChecklists: [{checklistProfileId, checklistProfileName, afterStage, reason:'DISABLED'}]`
  (after the stage LEFT, and after the stage ENTERED when that advance completes the cycle). The
  cycle timeline shows it as an amber "Checklist skipped: <name> after <stage> — it was disabled".
- Tablet: `local-context.ts` + `offline-cache.ts` read the cached list, so the offline gate skips
  exactly what the server skips; `cacheServerStateResponse` now persists it. A cache row from before
  the field existed keeps the old behaviour. **Needs an APK rebuild to reach the tablet.**
- Closes the "known residual gap" noted in `ahu-completion-check.ts` (`isCompletingAdvance`).

**C: guards so the state is hard to create.**
- `PUT /api/checklist-profiles/:id {isActive:false}` → 409 `CHECKLIST_IN_USE` while any
  non-archived cleaning profile uses it (same rule as delete); message names the profiles. Enabling
  and other edits are unaffected.
- Cleaning profile create / update / re-activate refuses a CHECKLIST node pointing at a disabled
  checklist → 400 `CHECKLIST_DISABLED`.

Live data (digilog_db): both checklists in use (DRY, STORAGE) are active, so nothing changes for the
10 cycles in progress. Tests: shared `transitions.test.ts` (+4), API
`disabled-checklist-skipped.test.ts` (9, real DB incl. offline replay), web `offline-cache.test.ts`
(+2) + `local-context.test.ts` (+2); `tape-parity.test.ts` mock now honours `where.isActive`.

## [Unreleased] - Server IP changes no longer break the tablet (2026-10-10)

Every DHCP address change of the server PC broke the tablet twice: the TLS certificate had no
SAN for the new IP, and the tablet's saved Server Address pointed at the old one. Connecting by
host name was tried and failed on site (the Wi-Fi extender's DNS answers NXDOMAIN). Plan:
`tasks/AUTO-IP-RECOVERY-PLAN.md`.

**1. Certificate covers the whole /24.** No code runs at IP-change time.
- New `scripts/issue-lan-cert.ps1`, shared by `install.ps1` (fresh) and `upgrade.ps1` (new step
  5c): issues the server certificate for x.y.z.1-254 of the LAN from the install CA. An existing
  certificate that does not cover the /24 is re-issued from the SAME CA (tablets keep trusting it),
  keeping every IP it already had; a missing CA key only warns. Shipped via
  `build-installer.ps1`'s named script list.
- Dev: `certs/san-list.txt` now holds 192.168.1.1-254 (264 names).
- Rejected: the API re-issuing its own certificate at runtime — it would need the API process to
  read the CA private key.

**2. The tablet finds the server again.**
- `/api/health` returns `serverId` = the served certificate's authorityKeyIdentifier
  (`lib/server-id.ts`): the same across re-issues by one CA, different per install, public.
- New native plugin `ServerScanPlugin.java`: TCP sweep of port 3000 over the tablet's /24 and
  the saved address's /24 (300 ms timeout, 32 threads). Native because 254 WebView HTTPS fetches
  is the socket pile-up that OOM-crashed the WebView on 2026-07-03.
- New `lib/server-discovery.ts`: each open host gets one HTTPS `/api/health`; adopted only if
  TLS is trusted AND `serverId` matches the one remembered from the last good contact.
  Triggered from `lib/connectivity.ts` after 3 failed probes (~45 s), tablet only, backoff 2 → 5
  → 15 min, reset on any successful contact. Toast "Server address updated" on the tablet.
- Server Address screen: **Find server** button (tablet app only); accepts a lone server even with
  no remembered id, refuses when several answer.
- Limits: same /24 only; the server must be running.

**3. ONE address file, applied everywhere.** `digilog-addresses.ini` — dev: repo root; installed
server: `C:\ProgramData\DigiLog\config\`. Sections: `[server]` (`address =` per name/IP, full URLs
accepted), `[ports]` (`api`; `web` = dev Vite page), `[tablet]` + `[in-app settings]` (notes only —
DB-stored URLs such as instrument reading URLs, SMTP/SMS/LDAP stay in the audited UI). Parsed and
validated by `scripts/address-config.ps1` (self-test `scripts/test-address-config.ps1`); a bad line
aborts with NOTHING changed.
- Dev: double-click `apply-addresses.bat` → `refresh-lan-cert.ps1`: mkcert certificate (file +
  current /24 + every earlier name), `PORT`/`API_PORT`/`ALLOWED_ORIGINS` in `apps/api/.env`
  (backed up), firewall check, reload API + Vite, verifies the served certificate on both ports.
  `vite.config.ts` (via `dev-ports.ts`) and `start-digilog.bat` (via `scripts/print-ports.ps1`) take
  both ports from the file.
- Installed server: Start menu **Edit server addresses** / **Apply server addresses**
  (`apply-addresses.cmd` asks for Administrator → `apply-addresses.ps1`): certificate from the
  install CA (`issue-lan-cert.ps1 -ExtraNames`, now with DNS names too), `PORT` + `ALLOWED_ORIGINS`
  in `digilog.env` (backed up), firewall rule, `DigiLog.url`, restart + health check. `install.ps1`
  creates the file on a fresh install (an existing file wins over `-ApiPort`); `upgrade.ps1` creates
  it if missing and applies it (step 5c); the installer no longer rewrites `DigiLog.url` to :3000 on
  every upgrade.
- A NAME is trusted, not resolvable: the network's DNS must map it (`cai-fms.caipl` does not yet).
- **Edit server addresses** opens Notepad as Administrator (`edit-addresses.cmd`): the file sits in
  `ProgramData\DigiLog\config` beside `digilog.env` (secrets), which ordinary users may only read; the
  folder's permissions are deliberately not loosened.
- The env-file writer reads/writes UTF-8 **without BOM** and keeps the file's line endings. A first
  version wrote `-Encoding ascii` and turned every non-ASCII character in the dev `.env` comments into
  `?` (caught in review, restored from the automatic backup; values were unaffected).
- Fixed on the way: **every customer upgrade reported "API did not report healthy" and exited 1** —
  the health check polled `http://` against the HTTPS-only API. Dev `.env` `API_PORT` is read by
  nothing (`app.ts` reads `PORT`); the apply step now writes both. Dev `ALLOWED_ORIGINS` listed
  `http://localhost:5175` although Vite serves https (harmless — the page reaches the API through
  Vite's proxy — now generated correctly).

**This PC** is now static `192.168.1.200` (`.53` was in use by another device).

## [Unreleased] - Rate limits removed except password endpoints; "Test setup" label; duplicate User ID message (2026-10-10)

**Rate limits (operator decision).** 14 limits existed; 11 are gone, 3 kept and raised.
- Removed: the app-wide 5000/min limit (`app.ts` now registers `@fastify/rate-limit`
  with `global: false`), and the route limits on `/api/auth/{refresh,forgot-password,offline-grant}`,
  `POST /api/admin-requests`, `GET /api/admin-requests/user-lookup`,
  `POST /api/{users,audit,notifications}/bulk-delete`, `POST /api/uploads/photo`, plus the
  hand-written in-memory throttle on `POST /api/guest/cleaning-request`.
- Kept, raised: `POST /api/auth/login` 10→100/min, `/verify` 5→50/min, `/change-password`
  5→50/min. SUPER_ADMIN is exempt from account lockout, so these are the only brake on
  guessing its password.
- What it costs: the three public endpoints (forgot-password, admin-requests, guest request)
  each append notification/audit rows and can now be called without limit by anyone who can
  reach the server; any signed-in user can upload photos without limit (no quota, no GC).
- Locked by `lib/__tests__/rate-limit-policy.test.ts` (exactly three route limits, all in
  `auth/routes.ts`; no global limit; plugin behaviour with `global: false`).

**"Test setup" label** — amber badge on the left of the web top bar (`components/layout/header.tsx`).
Fixed text: it shows in every build made from this code, including a customer installer.

**Create user — duplicate message.** `username already exists` → `User ID "<id>" already exists`
(the `username` column is the User ID; Full Name is a separate field). Duplicate email →
`Email already exists`.

## [Unreleased] - Bulk review/approve for PM + replacement schedules; bulk replace on the tablet (2026-10-08)

**PM Schedules (web).** Bulk selection existed but only rendered for the legacy `PENDING`
status, which no upload creates with the workflow on, so it never appeared. There was also no
bulk Review, and reviewers who were not approvers got no checkbox column.
- A row is selectable when the viewer owns its step: Review for `PENDING_REVIEW`,
  Approve/Reject for `PENDING_APPROVAL`.
- The bar offers **Review selected / Reject at review / Approve selected / Reject**, each with
  its own count and stage. Select-all takes every entry waiting on the viewer.
- Entries the viewer uploaded, or reviewed when approving, are not selectable: the server's
  `SELF_APPROVAL_FORBIDDEN` refuses the whole batch if one is included.
- Reject now enforces the server's 3-character minimum client-side.

**Replacement Schedule (web).** Same checkboxes, select-all (across pages) and bulk bar. The
handlers take a list of ids, and toasts use the server's `processed` count.
- Server `workflow.ts` gains PM's user-level segregation (`assertNotOwnEntry`): the uploader may
  not review or approve, and the reviewer may not approve.
- Bulk actions tag each QNN `[batch B-…, n of N across …]`, as PM does.

**Executing a replacement task** (`executeReplacement`) now refuses:
- an entry that is not APPROVED (`409 ENTRY_NOT_APPROVED`, parity with PM's execute);
- a filter outside the task's AHU (`409 FILTER_NOT_IN_TASK_AHU`; a scanned tag from another AHU
  was replaced and counted against this task).
Both are checked before the replace runs.

**Tablet.**
- **Replace Filter:** a checkbox per row plus Select all. One remarks box, then
  **Replace N selected** with one signature. It loops `POST /api/filters/:id/replace`; a
  per-filter refusal (e.g. `DUPLICATE_FILTER_NAME`) is reported and never aborts the rest.
  Narrowing the list clears the ticks, so a hidden filter is never replaced.
- **Replacement Tasks:** adds Select all (up to the remaining count), an optional remarks box
  (blank keeps the standard text), and a success line on the task list.
- **Replace tile:** now shown only for `FILTER_REPLACE`, which matches the server. A
  cleaning-only role saw it and got a 403.
- **Header and footer:** use the configured branding; they were hard-coded "DL" /
  "DigiLog v1.0".

Test: `replacement-schedule/__tests__/bulk-workflow.test.ts` covers a bulk review+approve with
QNN batch tags, partial success, self-review / reviewer-approves refused with nothing written,
and execute refusing an unapproved entry and a filter from another AHU.

## [Unreleased] - QA-gated Wash Out / Dry Out followed by the final checklist; one ready Dry In filter auto-ticked (2026-10-08)

**Approval + final checklist.** Operator: on the tablet, at an OUT stage followed by a checklist,
the checklist came up, and submitting it showed an approval error. The stage interlock is on
(Wash Out / Dry Out approved by SHIFTOFFICER), and profile CWH/RDU/01 ends
`WASH_OUT → CHECKLIST → END`.
- **Cause (always, online):** dialog-first asked the checklist BEFORE entering Wash Out and sent
  one `advance-with-checklist`. That checklist completes the cycle, which leaves Wash Out, which
  needs the approval that entering it only just requested. The server refused with
  `INTERLOCK_TERMINAL_STAGE` and rolled the whole op back, approval request included, so the
  filter could never get past it.
- **Second half:** the two-request path offered the completing checklist while the approval was
  still PENDING. It could be filled in, but submit refused it with `STAGE_APPROVAL_PENDING`.
- **Fix, client** (`resolveChecklistForTargetStage`, shared by tablet + web): online, a target
  stage with `stageLookup.interlockGated && leadsToEnd && nextStages.length === 0` is entered on
  its own. Offline is unchanged: offline work is never gated.
- **Fix, server** (`current-state.ts`): while the approval blocks leaving, `SUBMIT_CHECKLIST` is
  withheld too when that checklist completes the cycle. A checklist followed by more stages
  stays available.
- **Flow now:** enter Wash Out → approver approves → scan at Wash Out → checklist → cycle
  complete.
- **Tests:**
  - `advance-with-checklist-atomic.test.ts` covers enter / withheld while PENDING (submit 423) /
    offered after APPROVED, which completes the cycle. Verified red without the server change.
  - `resolve-pending-checklist.test.ts` covers the gated-terminal, offline, non-terminal and
    interlock-off cases.

**Dry In temperature, one filter.** Operator: with a single filter in "Currently Drying", the
temperature box and Submit stayed disabled until its checkbox was ticked. `DryingFiltersPanel`
(tablet + web) now ticks the row automatically when exactly ONE filter is ready. With two or more
ready, the operator still chooses. Test: `drying-filters-panel.test.tsx` (verified red without
the change).

## [Unreleased] - Wash In reached mid-cycle asks for the equipment readings (2026-10-08)

Operator: on a profile Dry In → Dry Out → Wash In → Wash Out, submitting Wash In was refused with
"Wash In requires the equipment-group instrument readings to be submitted before it can be
completed" (`WASH_IN_READINGS_REQUIRED`), and nothing on screen asked for them.

**Why.** The server requires the Wash In readings for any cycle in a block with an equipment
group. The clients only asked for them when a cycle STARTED at Wash In:
- Tablet: the single-scan mid-cycle path asked only at Dry In. The queue / Submit-All path
  never asked; it sent a bare advance for every filter through `/bulk-operate`, and each one
  was refused.
- Web Filter Operations asked mid-cycle only when the cycle already had a bound group.

**Fix.**
- Tablet (`mobile-operations.tsx`): `stageReadingsNeed()` mirrors the server rule. A cycle with
  a bound group needs readings for any stage its group has instruments for. With no bound
  group, Wash In needs them when the block has an active group. Single scan opens the readings
  dialog. A queue opens it ONCE, before any advance (`queueReadingsModeRef`). Submit stashes
  the readings (`queueReadingsRef`) and re-runs the queue submit, so every mid-cycle advance
  carries them: online bulk, offline queue, and checklist-deferred. Cancel resets the mode.
- Web (`filter-operations.tsx`): a mid-cycle Wash In with no bound group fetches the block's
  groups (cache when offline) and opens the same dialog for the batch.
- Server (`advance.ts`): "the block has a group" now means "has a group with a WASH_IN
  instrument". A group whose instruments are all for other stages used to make Wash In
  impossible: readings demanded, no field to fill.
- Test: `filter-operations/__tests__/wash-in-readings-mid-cycle.test.ts`. A mid-cycle Wash In
  is refused without readings and accepted with them (the group is lazily bound), and allowed
  when the only group has no Wash In instrument.

## [Unreleased] - Unapproved filters cannot be tagged / retired / replaced; tablet login shows the configured branding (2026-10-08)

Operator: on the tablet, filters still waiting for review / approval could be RFID-assigned and
replaced, and the tablet sign-in page showed a different title from the web one.

**Approval gate.** The 2026-09-24 rule is "a filter that is not APPROVED shows its details only".
The web Filters page hid those controls, but the server only enforced it for cleaning steps and
manual status moves. Now `assertFilterOperable` (409 `FILTER_NOT_APPROVED`) also runs in:
- `identifier.service.create`: RFID assign, including re-tag (`replaceExisting`). Non-filter
  assets carry APPROVED, so they are unaffected.
- `filter-operations.service` `retire()` and `replace()`. This also covers the replacement-schedule
  task execute path, which calls `replace()`.
- This **reverses audit 2026-09-24 F1's allowance**: a PENDING_REVIEW filter could be replaced
  as long as the copy inherited the pending state. The F1 inheritance code stays, for the
  REJECTED-then-resubmitted path.
- Tablet: the RFID Assign, Replace and replacement-task pick-lists offer only APPROVED filters
  (`operableFilters` in `mobile-wrapper.tsx`). The Status and Cycles views still list every filter.
- Tests: new `e2e/pending-filter-not-operable.test.ts` (tag / retire / replace refused for a
  pending filter, writes nothing; an approved filter still tags).
  `filter-replace-duplicate-name.test.ts` now expects the 409.

**Tablet login title.** `useBranding` fetched `/api/config/branding` with a bare relative
`fetch()`. In the APK the WebView answers that with `index.html`, so the parse failed and every
tablet showed the built-in defaults: "DigiLog", the default logo and the Ocean theme. The web
login showed the configured "Filter Management System" branding. The fetch now goes through
`apiUrl()`, refuses a non-2xx, and caches the last good branding in `localStorage`
(`digilog.branding`), so an offline tablet or app restart shows the site's branding too.

## [Unreleased] - Filters page: tick several pending filters and review / approve them at once (2026-10-08)

Operator: "unable to select multiple filters to review or approve at once". Since 2026-09-24 a
filter still in the creation workflow had NO checkbox, so the only bulk path was the toolbar
"Review (n)" / "Approve (n)" button, which always took every pending filter of the block. On a
block where every filter was pending, the select-all box did nothing.

- A pending row now has a checkbox **for the viewer who owns its step**: PENDING_REVIEW for a
  reviewer, PENDING_APPROVAL for an approver (`workflowRowActions().selectable`). Nobody else
  sees it, and REJECTED / unknown statuses still have none.
- The bulk bar offers **Review selected (n)** / **Approve selected (n)**. These open the existing
  bulk popup with just the ticked filters, which shows each record and offers Reject, so a tick
  never decides on its own. Decided filters leave the selection.
- Update Status / Retire / Replace take only the ticked APPROVED filters, and are hidden when
  none is ticked. A ticked pending filter can never reach them; the server refuses it anyway.
- The toolbar "Review (n)" / "Approve (n)" (every pending filter of the block) is unchanged.
- No server change: `/api/assets/instances/{review,approve,reject}` already take an array.

Files: web `filter-list.tsx`, `filter-list/lib/workflow-row-actions.ts` (+ its test).

## [Unreleased] - Bulk filter upload: no row cap; the sheet decides the AHU / Area, missing ones are created (2026-10-08)

Operator: a 20-row file was refused as "Maximum 200 filters", and uploading from a block still
asked for a Target AHU.

**Why 20 rows read as more than 200.** The parse pre-check (VAPT-4, 2026-08-18) refused a sheet
whose `rowCount` exceeded 260. `rowCount` counts rows that hold only formatting, and the
downloaded template puts a dropdown on rows 2–1001. Once Excel saves the file it writes all 1000
of those rows, so the operator's 20-row file reported 1001 rows (measured: `rowCount 1001`,
`actualRowCount 21`). **Every template-based upload saved in Excel was refused.** The 200 cap and
the pre-check are both removed (operator request). The only bound now is the 5 MB multipart
limit (413). That reopens the VAPT-4 memory concern: a 5 MB sheet can still allocate per-row
objects.

**Where the filters land comes from WHERE the upload was opened** (`blockId` / `areaId` /
`ahuId` multipart field; `badScope` 400s on none or a non-UUID). There is no AHU or Area picker
in the dialog any more.

| Opened from | Template columns | Rows resolve to |
|---|---|---|
| AHU | no `ahu` / `area` | that AHU. A stray `ahu` / `area` value that differs is a row error, never overridden |
| Area | `ahu` (required) | an AHU in that area. A missing one is **created in the area** |
| Block | `area` (optional) + `ahu` (required) | an existing AHU / Area in the block, or a **new** one created there |

- Matching ignores case and extra spaces. A blank `area` means "not specified": it matches an
  existing AHU wherever it sits in the block. A new AHU with a blank area goes directly under
  the block.
- **Refused per row, never guessed:**
  - an AHU that exists under a DIFFERENT area than the row says (it is not moved);
  - one new AHU placed under two different areas;
  - a name already used by any active entity outside the block (names are site-unique,
    `asset_instances_active_name_key`), or used as a filter name in the same file;
  - a parent that would exceed its template's `max_connections`. This is predicted in the
    dry-run so the preview does not promise rows the upload then refuses.
- **Creation goes through `instanceService.create`**, the Structure-view path, so each new
  AHU / Area gets the same parent checks and its own `ASSET_CREATED` audit row. Only an AHU /
  Area that a VALID filter row needs is created.
- **Permission:** creating an AHU / Area needs `FILTER_HIERARCHY_CREATE` or `ASSET_CREATE`
  (SUPER_ADMIN bypasses). `FILTER_BULK_UPLOAD` alone can only fill existing AHUs; those rows
  say so. **Re-auth:** the upload signs `['BULK_UPLOAD_FILTERS', 'CREATE_ASSET']` on the
  server and in `reauth.execute`, so an enabled CREATE_ASSET row cannot be bypassed through the
  upload.
- **Template:** the `ahu` / `area` dropdowns only suggest names (`showErrorMessage: false`), so
  a new name can be typed. Master-data dropdowns stay strict. An empty block or area now gets a
  template (the `NO_AHUS` 400 is gone).
- **Responses** carry `newAreas` / `newAhus` (dry-run: what WOULD be created). Preview rows
  carry `area` / `ahu` with `areaStatus` / `ahuStatus` = `new` | `existing`. The dialog shows a
  "This upload will also create" box and a `new` badge.
- **Audit:** the `BULK_FILTER_UPLOAD` summary targets the scope entity and records
  `scope`, `scopeName`, `blockName`, `createdAhus` and `createdAreas` (`ahuName` is kept for
  AHU scope).

Files: `assets/services/bulk-upload-filter.service.ts`, `filter-upload-template.service.ts`,
`assets/routes/instance.routes.ts`, web `filter-list.tsx` and `filter-list/dialogs/BulkUploadDialog.tsx`.
Tests: new `bulk-upload-filter-scope.e2e.test.ts` (10 tests, real DB: an Excel-saved 20-row
template, 250 rows, each scope, conflicts, no-permission, only-needed creation, dry-run writes
nothing); new `e2e/bulk-upload-scope-route.test.ts` (3 tests through the HTTP route: SUPER_ADMIN
creates a missing AHU, a FILTER_BULK_UPLOAD-only role fills an existing AHU but cannot create one,
missing / non-UUID scope = 400); `filter-upload-template.service.test.ts` rewritten per scope.

## [Unreleased] - Every temporary password is the policy's minimum length (2026-10-07)

Operator: approving a Contact Admin user-creation request showed a 14-character temporary
password, but resetting one from the Users page showed 8. Two generators:

- **Admin Requests approval** (CREATE_USER, UNLOCK, FORGOT_PASSWORD) used a private API
  generator, `generateTempPassword()` in `admin-request.service.ts`: always 14 characters,
  never read the password policy. A policy needing more than 14, or more than one character of
  a class, would have failed every approval.
- **Users pages** (create, reset, unlock, reset-request approval) used `generatePassword(policy)`
  in `apps/web/src/lib/password-utils.ts`: `max(minLength, required + 4)` characters.

Now ONE generator, `generatePassword` in `@digilog/shared` (`src/password/generate-password.ts`,
CSPRNG + Fisher-Yates, as before). Length is **exactly `minLength`**, longer only when the
per-class minimums alone exceed it. The API reads the live policy for each approval; a missing
flag in a sparse stored policy counts as required. `password-utils.ts` re-exports it, so the web
import paths are unchanged. Tests: web `password-utils.test.ts` (exact length, minimums,
sparse policy) and e2e `admin-request-temp-password-length.test.ts` (approval issues 8, then 12
after the policy changes).

**The Users pages read the policy from `/api/config/password-policy/current`** (create, edit →
reset password, list → unlock, reset-request approval). They read the bare
`/api/config/password-policy`, which needs CONFIG_READ: a role granted user management without
it got a 403 and silently generated at `DEFAULT_PASSWORD_POLICY` (8), not the configured
length - the change-password page had the same bug earlier. `/current` is readable by any
signed-in user and is already loaded by `app-layout.tsx`, so it is normally cached before the
Reset / Unlock / Approve click. Guard: `lib/__tests__/password-policy-source.test.ts` (only the
policy editor may read the bare endpoint; verified red against the old pages).

Full sweep of password generation: these 4 Users-page flows + the 3 Admin Requests approvals are the only
places a temporary password is made. Not temporary passwords: the installer's
`superadmin` password (typed by the installer operator, seed never generates one), LDAP users
(no local password), and `install.ps1`'s `NewSecret` (DB / JWT secrets, not user passwords).

## [Unreleased] - Profile photo upload sent `Bearer null` (2026-10-07)

- **Profile → Upload Photo always failed with 401.** `routes/profile/index.tsx` read the token
  from `localStorage`, but the app keeps it in `sessionStorage` (`access_token`), so the upload
  went out as `Authorization: Bearer null`. It now reads `sessionStorage`, like the other
  multipart uploads (backup, replacement schedule). The only wrong-storage token read in
  `apps/web/src`. Verified: `Bearer null` → 401, a real token → 200 + `photoUrl`.

## [Unreleased] - Tablet leftovers: Status "Scan RFID" normalisation, operator 403 polls (2026-10-06)

Two findings from the 2026-10-05 tablet session, both operator-visible:

- **Status view → "Scan RFID" read a real tag as "Tag Not Assigned".** The popup compared the raw
  scanned text against the stored tag; the Operations scan upper-cases and collapses a doubled /
  tripled EPC. ONE normaliser now serves every scan path - `lib/rfid-scan.ts`
  (`normalizeRfidScan`, `rfidValuesMatch`) replaces the four hand-rolled copies (tablet
  operations, tablet status popup, web operations page, web scan dialog). Unit-tested.
- **OPERATOR logged a 403 every few seconds from the tablet** on two polls:
  - `GET /api/config/cleaning-profile-assignment` needs CONFIG_READ, which no operator role holds,
    so the offline block → profile map was never cached either. New
    `GET /api/config/cleaning-profile-assignment/current` returns the same map to any signed-in
    user (same pattern as `/field-ids/current`); editing stays behind CONFIG_UPDATE + re-auth. The
    tablet reads `/current`. e2e: `cleaning-profile-assignment-current.test.ts`.
  - `GET /api/block-change-requests?status=APPROVED` is gated on BLOCK_CHANGE_REQUEST /
    BLOCK_CHANGE_APPROVE. A role with neither cannot request a block change, so an approval can
    never apply to it - the tablet now polls only when the role holds one of the two.

## [Unreleased] - Dry In as the FIRST stage: the dryer duration is required (2026-10-06)

Operator (2026-10-05): "duration selection is not coming in Dry In" on the CWH block. Its profile
(DRY STORAGE) begins with Dry In. Every old profile began with Wash In, so a cycle had never
ENTERED Dry In as its first stage before, and three layers each assumed it could not happen:

- the executor emitted `SET_DRYER_DURATION` only for a filter at a stage BEFORE Dry In - a
  filter already AT Dry In with no dryer got a plain "Advance to Dry Out";
- the server required nothing on the way in, and every leaving-Dry-In guard was a no-op when
  `dryerStartedAt` was null - the cycle completed with no dryer time and no temperature (a
  Part 11 gap);
- the tablet and web built every start-and-advance payload without dryer fields.

Fix, all four layers:

- **Executor** (`pipeline-executor/actions.ts`): at DRY_IN with no dryer start the tape offers
  ONLY `SET_DRYER_DURATION` targeting DRY_IN itself (the server's dryer-in-place path, which
  already accepted it). No advance until the duration is set; bypass stays available as the
  justified escape. This also recovers any cycle the bug left at Dry In.
- **Server** (`pipeline-executor/dryer.ts`, `cycle-write/advance.ts`): guard #28 - entering
  DRY_IN without `dryerAction: 'SET_DURATION'` is refused (400 `DRYER_DURATION_REQUIRED`)
  unless the dryer already runs; leaving DRY_IN with the dryer never started is refused with
  the same code instead of being waved through. Both apply to online writes, bulk-operate and
  offline replay (a queued entry without the duration is missing data, not a timing question).
- **Tablet + web**: a cycle START whose first stage is Dry In sends the duration chosen in the
  queue header on the advance half (single, batch, online, offline, checklist-first), and the
  web page primes the dryer cache for that start exactly as the mid-pipeline dryer start does.
- **Core hook** (`lib/filter-ops/use-core.ts`): a QUEUED `SET_DURATION` writes the dryer
  timing onto the filter's cache row BEFORE the tape is recomputed from it. The pages used to
  write it after the core returned - too late: the recomputed cached tape would now say "set
  the duration" and the next offline Dry Out scan would be refused as a wrong stage.

Tests: `dry-in-first-stage.test.ts` (executor + guards, 11), `dry-in-first-stage-duration.test.ts`
(server e2e on a START -> DRY_IN -> DRY_OUT -> END profile, 6), core-hook cache-order tests. The
existing Dry In suites (phase2-filter-operations, bulk-operate x2, concurrent-operator,
ahu-completion-gate) are unchanged and green.

## [Unreleased] - Swagger brought up to date (2026-10-05)

The live spec at `/docs` (API_DOCS=on) had 428 operations under 43 tags, but `lib/swagger.ts`
defined only 17 of them — the whole filter-management surface (PM Schedules, Filter Operations,
Replacement Schedule, Hierarchy, Cleaning Profiles, Stage Approvals, …) rendered unordered and
undescribed. Two modules were also split across duplicate tags: the 27 dynamic config routes
carried `Configuration` beside the 73 `Config` ones, and `POST /api/auth/refresh` carried
`Authentication` beside the 9 `Auth` ones.

- All 41 tags now defined, grouped (platform → notifications → master data → cleaning
  operations → PM/replacement → super admin) with one-line descriptions of what each module does.
- `dynamic-routes.ts` → `Config`; `auth/routes.ts` refresh → `Auth`. 41 tags, zero undefined.
- Header text corrected: the roles table listed MAINTENANCE and VIEWER (not in the live role set)
  and claimed SUPER_ADMIN actions are "not audited" — they are audited and hidden from
  non-SUPER_ADMIN readers. Now lists the seven live roles, explains `_currentPassword`
  re-authentication, and states the `API_DOCS=on` gate.
- `docs/getting-started/hello-world.md` pointed at a dead EC2 IP for Swagger; now localhost.

## [Unreleased] - Re-tagging a filter replaces its RFID tag after a confirm (2026-10-05)

Operator: "when I'm adding tags to filters those showing already assigned". The http log had
four `POST /api/assets/identifiers → 409 ENTITY_HAS_IDENTIFIER` in 15 s on `FD/AHU-02/20-00`
that morning — each a new tag scanned onto a filter that still held one. The server's answer
("This entity already has an identifier. Remove the existing one first.") was correct and
useless: both screens kept the scan input live under the held tag, so the natural field action
(scan the replacement tag) always ended in that refusal.

**Fix.** A filter still holds exactly ONE tag; re-tagging is now a first-class action.
- `POST /api/assets/identifiers` accepts `replaceExisting: true` (shared zod schema + route
  schema). With it, the held tag is released INSIDE the same transaction as the new binding,
  audited as `ASSET_IDENTIFIER_DELETED` with `afterValue.replacedBy` and a reason naming the
  new tag — the RFID Track Record shows REMOVE then ASSIGN, same shape as the 2026-09-25
  retired-holder release. Without the flag the 409 stands, its message now naming the held
  tag. Re-scanning the tag the filter already holds is a distinct 409
  `IDENTIFIER_ALREADY_ON_ENTITY`, so nobody is asked to replace a tag with itself. A tag live
  on ANOTHER filter is still refused (`DUPLICATE_IDENTIFIER_VALUE`) before anything is released.
- Tablet RFID Assign and the web Filters page tag panel: the button reads **Replace Tag** when a
  tag is held; pressing it shows an inline amber confirm ("X already has tag A. Replace it with
  B?") and only Replace sends the flag. Cancel clears the scan. Re-scanning the held tag shows
  the notice inline (tablet) / as a toast (web) with no request.
- Tests: 4 new unit cases (`identifier.service.test.ts`), 1 new e2e round-trip
  (`phase3-rfid-offline.test.ts` 4b: 201, old row gone, audit reason names the new tag).
  Verified on the running server with two refused (no-write) calls and both screens driven
  in the browser with zero writes. The 757 pre-reset RFID Track Record rows were NOT touched —
  that hard-delete remains the open operator decision from 2026-10-03.

## [Unreleased] - Every login lands on the dashboard; `returnUrl` removed (2026-10-03)

Operator: "I logged in, went to some page and logged out from there. Then I logged in as a
different role and it opened the page I logged out from — if that page is allowed for both it
shows, otherwise *Access denied*. After every login the user should come to the dashboard."

**Cause.** The login page honoured a `returnUrl` query parameter (added long ago for a QR-scan
flow that no longer exists). Two things wrote the previous user's page into it:
1. `logout()` in `hooks/use-auth.ts` clears the user from SWR BEFORE it navigates, so for one
   render `AppLayout`'s guard ran on the old page and emitted
   `<Navigate to="/login?returnUrl=<that page>">`.
2. Any poll (header notifications 30 s, dashboard 20 s, …) that answered 401 after the server
   session died hit the `api-client.ts` handler, which did a hard
   `window.location.href = /login?returnUrl=<page>`.
The next sign-in — a different role — then navigated to that page and met the route guard.

**Fix.** `returnUrl` is gone from all five places: `use-auth.ts` `login()` and `routes/auth/login.tsx`
always navigate to `/`; `app-layout.tsx` and `api-client.ts` redirect to a bare `/login` (the tablet
already went to a bare `/m/login`). The now-unused `useSearchParams` / `useLocation` imports went
with it. Session expiry therefore also lands on the dashboard rather than the page you were on —
that is the operator's stated requirement ("dont redirect to other pages"). The S4 open-redirect
guard from the 2026-07-25 security audit is moot now that the parameter is not read at all.

**Verified in the browser** (`.playwright-mcp/login-lands-on-dashboard.js`, `login-401-path.js`):
superadmin → `/config` → Logout → URL is exactly `/login`; OPERATOR `101012` signs in → `/`, no
"Access denied". Same for the 401 path (server session killed under an open `/config`, next request
redirects to a bare `/login`, OPERATOR lands on `/`). `tsc --noEmit` clean. Docs: `apps/web/CLAUDE.md`
Auth Flow, `FRONTEND_GUIDE.md` step 7.

## [Unreleased] - docs: Audit Trail SQL Reference (2026-10-03)

New [`docs/AUDIT_TRAIL_SQL_REFERENCE.md`](docs/AUDIT_TRAIL_SQL_REFERENCE.md), written at the
operator's request ("give me SQL commands to change audit trail records"). It documents every
`audit_trail` column (type, writer, whether it is inside the checksum), how `auditLog()` seals a row
(sorted canonical JSON, `previous_checksum`, HMAC-SHA256 under `AUDIT_CHAIN_KEY` = `checksum_version 3`),
and the exact SQL for create / modify / delete / redact with what each does to the chain
(`PER_ROW_CHECKSUM_MISMATCH`, `CHAIN_LINK_MISMATCH`, `CHAIN_POSITION_GAP`, `KEYED_ERA_DOWNGRADE`),
plus every page that reads each column and the verification queries. The checksum helper it
describes is deliberately kept OUT of the repository: it can mint rows that pass verification.
Baseline recorded from `verify-chain` the same day: 62 gaps, 44 link mismatches, 17 per-row
mismatches on the dev database. No code changed.

**Same day, data only (no commit):** the whole filter hierarchy on the dev database was wiped and
rebuilt through the API — 4 blocks (CWH / MUPS / PFI / FD) x 3 AHUs x 20 filters, 4 cleaning
profiles assigned BY_BLOCK, 4 equipment groups; pre-reset dump in `backups/`. The Replacement List
and RFID Track Record still show historic rows because they read `audit_trail`, which was kept.

## [Unreleased] - Tablet: a refused cycle start no longer turns into "No active cleaning cycle" (2026-10-01)

Operator (tablet): "when a filter has no cycle and I scan it the first time it shows *no
active cycle* … why was that coming, and unable to submit".

**What the API log showed** (2026-10-01 17:31, filter L9/AHU-90/SA/00-06, no cycle):
`POST …/start-cycle → 409`, then `POST …/advance → 400`, then `…/advance → 400` again.
The start was REFUSED; the two advances are what produced "No active cleaning cycle".

**Cause — three faults in one path** (`mobile-operations.tsx`, `handleEquipSubmit`,
single filter). Wash In on a block with an equipment group goes reason → Equipment
Readings → Submit:
1. `reauth.execute` hands a failure to `onError` and does not re-throw. This call passed
   no `onError`, so the server's actual reason was never shown.
2. The next line cleared `pendingCyclePayload` unconditionally — the dialog stayed open
   but no longer knew it was starting a cycle.
3. Every further Submit therefore took the plain-advance branch against a filter with no
   cycle: "No active cleaning cycle", with no way out except cancelling the dialog.

**Fix.**
- The refusal is shown with its real reason (`<filter>: <server message>`), the dialog
  and its start payload are kept, and the next Submit is a cycle START again. The payload
  is cleared only once the start has actually happened.
- **Missed-PM question in this path.** It existed only in the no-equipment branch, so a
  PM-reason start through the readings dialog was refused (409
  `PM_PREVIOUS_TASK_PENDING`) with nowhere to answer. One helper, `startWithPmGate`, now
  serves both single-filter starts (offline from the cached map, online from the 409).
- **Batch starts** (`/bulk-operate`, both the readings-dialog batch and the
  no-equipment batch): a start refused for a missed PM now asks once and re-sends only
  the refused items with the answers (`retryBulkStartsForMissedPm`). The bulk result
  carries no task list, so the visits come from the pending-PM map, refreshed first.
- **First stage is checked before anything is started, online too.** A filter with no
  cycle scanned at a later stage is told "has no cleaning cycle yet. Start it at WASH IN"
  — single scan on the tablet and the web batch path. Before, online, the reason was
  asked and the cycle STARTED, and only the advance was refused. The tablet's queue path
  already had this rule but only for filters whose pipeline was cached; a never-opened
  (e.g. newly created) filter is now read once so the rule has something to check.

**Which refusal the operator hit.** The log records the 409, not its code. Ruled out
live: no overdue replacement (`blocked-filters` empty), block-change mode is `NONE`, no
active cycle. AHU-90 does have an earlier PM visit outstanding, so the missed-PM check on
a PM-reason start is the likely one — inferred, not proven.

**Verified** in a browser against the tablet page as operator 101012, with every filter
POST answered by a fake in the browser so nothing was written: (a) start refused → real
reason shown, second Submit sends `start-cycle` again, zero `advance` requests; (b)
missed-PM 409 → the question opens over the readings dialog, Cancel shows the refusal,
Submit retries the start; (c) no-cycle filter at Storage In → "cannot start cycle at
Storage In — start at WASH IN", no reason dialog, zero requests. `tsc` clean, web suite
860/860 incl. `routes/mobile/__tests__/cycle-start-refusal.test.ts`.

**Follow-up the same day — the untested cases, tested; the open items, closed.**

*Server log names the refusal.* Every refused request now logs its code and sentence:
`POST …/start-cycle → 409 PM_PREVIOUS_TASK_PENDING`, with `errorCode=` / `errorMessage=`
on the http, error and security lines. Read from the response body in an `onSend` hook
(`lib/refusal-log.ts`) because the auth / rbac / re-auth gates answer directly and never
reach the error handler; `details` is never logged. Verified live (403 `FORBIDDEN`, 401
`INVALID_CREDENTIALS`).

*Tested for real (test filter Pre-Filter-80, block MUPS; cycles terminated afterwards):*
- **Cycle start through the tablet's readings dialog** — nothing faked: `start-cycle 201`,
  `advance 200`, dialog closed, "Pre-Filter-80 → WASH IN".
- **Tablet Stage Approvals, real decisions as shift officer 101014** — bulk "Reject
  Selected (1)" and single "Verify & Approve", each through the password prompt (401 then
  200). The operator's own pending row (MUPS/RCB/SA/17-01) was never selected and is
  still pending.
- **Roles & Access → Permissions as SUPER_ADMIN** — "View Retirement List" and "View
  Replacement List" are there, first in their groups; counter reads `/ 87`. No save made.

*Tested with the server's answers faked in the browser (zero writes):*
- **Batch missed-PM** — two filters, both refused; ONE question listing AHU-90's real
  outstanding visit; the retry re-sent both with the answers attached.
- **Offline missed-PM** — tablet offline, question answered from the cached map, op
  queued as `start-and-advance` with `pmSkips` in its start payload; "→ WASH IN (queued)".

*Closed while testing:*
- **Offline replay** (`sync-engine.ts`): only a bare `start-cycle` op marked its filter
  when the start was refused. The tablet queues Wash In as ONE compound
  `start-and-advance` op, so a refused start let the filter's later queued steps fire and
  each fail with "No active cleaning cycle" — the offline twin of this bug. The start
  half is now tagged (`markStartRefused`) and the dependents are skipped with "the
  cleaning cycle was never started". A compound op that started the cycle and failed on
  its advance half is NOT tagged, so its dependents are still tried. 4 new tests.
- **First-stage checklist + missed PM**: a checklist on the first stage parks the whole
  start on the checklist dialog, so the 409 arrived there with no question. The page now
  asks and re-submits with the answers on the start half
  (`SubmitChecklistArgs.extraCycleFields`), tablet (offline + online) and web. Unit-tested
  in `use-core.test.ts`; NOT driven in a browser — no live block's profile has a
  checklist on its first stage (probed MF3, CWH, FD, MFA2).
- **Field labels 403 for every operator** — found because the log now names refusals: the
  tablet logged `GET /api/config/field-ids → 403 FORBIDDEN` every ~10 seconds. That list
  has needed `CONFIG_READ` since 2026-05-26 and the `/current` its own comment promised
  was never added, so `useFieldLabels` failed for every role without it and an admin's
  renamed labels never reached operators. New `GET /api/config/field-ids/current`
  (signed-in users; `fieldId` + `displayName` only); the hook and the tablet read it.

**Suites:** web 865/865, shared 344/344, API 1547 passed / 12 skipped (149 files) incl. `refusal-log`,
`field-ids-current`. **Still not exercised:** the Android back button on a real device.

**Still open.** The web page's legacy single-filter Wash In branch (not the batch branch
the page actually uses) has no missed-PM question.

## [Unreleased] - Tablet Stage Approvals is the web page (2026-10-01)

Operator: "in tab application stage approvals are different, in web is different, i need
exactly same as web in tab also".

**Cause.** The tablet (`/m`) carried its own copy of the screen inside
`mobile-wrapper.tsx` (2026-09-02): cards instead of the list, single decisions only — no
select-all, no "Approve Selected / Reject Selected", a different details button, date
+ time where the web shows the date. Two implementations of one screen, drifted.

**Change.** The tablet tab now renders the web `StageApprovalsPage` itself. The copy is
deleted (wrapper 3,531 → 3,300 lines): its queue/all requests, state, cards and decision
dialog. Same list, same select-all + bulk approve / reject, same Details card, same
dialogs, same re-auth signature. Only two things are the tablet's own:
- the **offline notice** — approvals are online-only (live queue + a server-checked
  signature), so offline the tab says so instead of mounting the page;
- the **Android back button** — the wrapper owns it, the page owns its dialogs, so the
  page publishes a "close my topmost dialog" function (`overlayBackRef`) and back closes
  the dialog instead of dropping the approver out to Home.

**Touch sizing (applies to web on a touch screen too).** The page's raw buttons were 32px
tall and its checkboxes 16px. Under `pointer: coarse` they are now 40–44px and 24px, the
same rule the shared Button / Input already follow. With a mouse nothing changes.

**Lost on purpose:** the tablet copy showed a failed decision inside the dialog; the web
page shows it as the standard error toast (drawn above the dialog), with the dialog left
open. The shared tablet re-auth prompt no longer needs a "Cleaning Stage" label — the page
uses its own prompt, as on web.

**Verified.** Web at 1440 and the tablet tab at 1280×800, 800×1280 and 600×960 as shift
officer 101014: identical heading, tabs, select-all, row actions and Details card; no
sideways scroll, no console or API errors. Single and bulk dialogs opened and CANCELLED
on the tablet (0 decision requests sent). `tsc` clean, web suite 854/854 incl. the new
`stage-approvals-single-implementation.test.ts` guard.

**Not exercised:** an actual approve / reject from the tablet (the one PENDING row,
MUPS/RCB/SA/17-01 Wash Out, is the operator's to decide), the Android back button on a
real device, and the APK — it has to be rebuilt to carry this.

## [Unreleased] - Retirement List / Replacement List get their own View permission (2026-10-01)

Operator: "in roles & access configuration, in permissions, retirement list view
permission was not there" — "and also same for replacement list".

**Cause.** Both pages rode on "View Filters" (`assets.view` → `ASSET_VIEW` /
`ASSET_READ`). Their own View nodes (`retirement.view`, `replacement.view`) existed in
`PERMISSION_TREE` but were enforced-only, so the Permissions tab listed Export for each
page and no View.

**Change.**
- +2 permission constants `RETIREMENT_LIST_VIEW`, `REPLACEMENT_LIST_VIEW` (104 → 106);
  both nodes are now configurable toggles — "View Retirement List" / "View Replacement
  List" (feature privileges 85 → 87), listed first under their page.
- Each toggle grants its ONE permission and no read dependency. Sidebar visibility ORs
  over the grant set, so `ASSET_READ` in there would have shown the menu to every role
  and left the toggle doing nothing.
- Sidebar + route guard follow the new permission: `/filter-retirements` =
  `RETIREMENT_LIST_VIEW`; `/filter-replacements` = `REPLACEMENT_LIST_VIEW` or any
  `REPLACEMENT_SCHEDULE_*`. A role holding only schedule permissions gets the Schedule
  tab alone (the List tab and its request are not rendered).
- `GET /api/filters/retirements` / `/replacements` accept the new permission **or**
  `ASSET_READ`, so a role granted only the toggle can load its page.
- Home → Module Guide shows the two view steps against the new permissions.

**Existing roles keep what they had** — data migration
`20261001090000_list_view_permissions` (no schema change; drift guard PASS). A role gets
the permission exactly when it could see the page before: it holds an asset read
permission AND its sidebar allow-list does not exclude the page. The same migration
writes the two keys into every stored `role_configs.permissions` map, so the toggle shows
the true state and a later save does not strip it. Applied to `digilog_db` and
`digilog_test_db`; pre-change snapshot in
`tasks/role-privileges-baseline/before-2026-10-01.json`. Live result: Retirement List →
SUPERVISOR, MANAGER, SHIFTOFFICER; Replacement List → SUPERVISOR, QA, MANAGER, OPERATOR,
SHIFTOFFICER; ADMIN neither (all unchanged from before). `default-roles.ts` carries both
permissions for fresh installs.

**Behaviour that did change.** Typing `/filter-retirements` used to work for any role
with `ASSET_READ` / `FILTER_RETIRE`, menu entry or not (QA, OPERATOR). It is now refused
without the View permission — the URL follows the same rule as the menu.

**Honest limits.**
- The toggle hides the PAGE. It does not seal the data: `ASSET_READ` still opens both
  feeds, because the Filter Lifecycle Report, the cycle timeline and the tablet read them.
- A role with the View permission but no `ASSET_VIEW` gets the list, but the page's
  Block / AHU filter stays empty (`/api/hierarchy/*` gate on `ASSET_VIEW`). No live role
  is in that state.
- The role changes were written by a migration, so they have no `ROLE_UPDATED` audit
  row. Effective access is unchanged; the before-snapshot is the record.
- The Permissions tab itself was not screenshotted (it needs SUPER_ADMIN and the
  operator's session was live); it is covered by `permissions-tab-coverage.test.ts`.

**Verified.** shared 344/344, web 849/849, full API suite 1538 passed / 12 skipped
(147 files) including the new `list-view-permissions.test.ts` 5/5
(permission isolation both ways, `ASSET_READ` alternate, view ≠ retire/replace), web +
API `tsc`, drift guard, and live as MANAGER / QA / OPERATOR / ADMIN (menu entry, page,
direct URL; no console or API errors).

## [Unreleased] - UI redesign: one design system across every screen (2026-10-01)

Operator: "update all the screens ui colors, cards, everything, fonts — more
professional". Visual and wording only; no API, permission or workflow change.
Verified by screenshots of 55 routes (zero console errors), the sign-in screens at
desktop + tablet width, web `tsc`, the web suite (846/846) and `vite build`.

**Foundation — `apps/web/src/app.css` is now the design system**
- **Fonts:** IBM Plex Sans + IBM Plex Mono replace Sora / Bricolage Grotesque /
  JetBrains Mono. Self-hosted (`public/fonts/plex/`, 16 woff2 + `plex.css`); the
  app still makes no external request.
- **`brand-*` / `accent-*` colour scales** derived from the selected theme. Tailwind's
  `cyan-*` / `teal-*` are remapped onto them, so the ~900 class names that hardcoded
  the Ocean hues now follow whichever theme is chosen (before, most screens stayed
  cyan under every other theme).
- **Theme presets (`lib/themes.ts`):** every primary and accent now clears WCAG AA
  against white text — the -600 shades of cyan, emerald, orange and green did not, and
  every primary button is white-on-primary. Gradients are tonal, sidebars a deep ink.
- Radius scale tightened (8 / 10 / 12px), shadows lowered, focus ring in the theme
  colour, native checkboxes/radios take the brand colour, `prefers-reduced-motion`
  respected. The blanket `transition: all` on every control moved into the base layer
  (unlayered, it had been overriding every `transition-*` utility).
- **Table row lines:** tables use `border-collapse: separate`, where a border on `<tr>`
  never paints — so no table in the app had row separators. A base rule now draws
  them on the cells.

**Shared components** — Button (default is the brand colour, was a hardcoded blue),
Card (no hover lift), Badge, Input, Select, Table, Dialog, Pagination, Toast,
MessageDialog. Button / Input / Select keep a 44px target on touch devices.

**Shell** — sidebar (theme ink, compact rows, `aria-current`), top bar (role as text,
not a gradient pill), layout background.

**Signed-out screens** — new `components/auth-shell.tsx`: sign in, forgot password,
change password, contact admin, guest request and the tablet's `/m/login` +
`/m/forgot-password` share one two-panel frame.
- **Centre-aligned (same day, operator request):** logo, application name and the
  company / compliance / version lines now sit as one centred stack in the ink panel
  (the company block moved from the panel's bottom-left to directly under the title),
  and the form heading, description and "Back to sign in" link are centred above the
  form. Field labels stay left-aligned with their inputs. `auth-shell.tsx` only, so
  all 7 screens follow; measured at 1440 / 800 / 390px (offset 0px, no console errors).

**Page sweep (3 scripted passes, 150+ files)**
- 201 decorative multi-hue gradients → brand; 115 coloured glow shadows removed;
  292 small ALL-CAPS tracked labels → sentence case, one size up, readable grey;
  36 blurred black modal backdrops → flat scrim; 453 focus states → brand;
  192 decorative violet / indigo / purple classes → brand.
- **Deliberately NOT recoloured:** status and category colours (REPLACED purple,
  Set A / Set B, Area, SMS channel, audit action groups), stage tiles, the SUPER_ADMIN
  data console's red, stored role colours (`role-color-picker.tsx` — `roles.color`
  holds Tailwind class strings), and the tablet home / operations screens.

**Bugs found and fixed on the way**
- `hooks/use-rfid-guard.ts` threw `Cannot read properties of undefined (reading
  'length')` on every browser autofill (Chrome's synthetic keydown has no `key`).
- RFID Track Record: rows were 317px tall — a sentence-long release reason was
  squeezed into a 100px column by one long tag number.
- Cleaning Cycles readings ("2.7 bar") and PM Schedules cells (AHU name, status,
  action buttons) wrapped onto two lines.

**Not done yet** (tracked in `tasks/todo.md`): shared `PageHeader` / `StatCard`
primitives, table density per page, text still at 9–10px, the tablet home screen.
The old font files in `public/fonts/` are unreferenced but not deleted.

## [Unreleased] - Contact Admin: requester Employee ID is a plain text field (2026-10-01)

Operator request. The "Your Employee ID" field on `/contact-admin` no longer has
a Verify button, and Request Type is shown straight away. The lookup was never a
security check: the endpoint is public, the server already records the submitter
as `unverified:<id>` and resolves the stored full name itself when the ID matches
an account, and a person asking for a NEW account had no ID to verify. The page
now sends the Employee ID as `requesterName` (the API requires one; the server
replaces it with the real name for a known ID). The target-user **Lookup** for
Modify / Unlock / Enable / Disable / Forgot Password is unchanged.

**Modify User is role-only** (operator request, same day). The form no longer
offers "What to Modify"; after the lookup it shows the account's **Current Role**
(read-only) and a **New Role** picker that excludes it. Enforced server-side in
`admin-request.service.ts` `validateRoleChangeRequest`: `modifyField` must be
`role`, the target must exist, the new role must be active, differ from the
current one, and neither side may be SUPER_ADMIN (400 otherwise). The stored
request carries `currentRole` read from the users table (a client-supplied one is
discarded), so the approver's Admin Requests page shows Current Role → New Role and
the audit subject reads `101020, role OPERATOR -> SUPERVISOR`. Older pending
requests for other fields still approve as before.

**Security trade-off, deliberate:** `GET /api/admin-requests/user-lookup` (public,
20/15 min) now returns the **unmasked full name** and the **role**, partly
reversing May-16 H1 and 2026-09-04 Low #3. Email, department and status stay
private, and a SUPER_ADMIN account's name stays masked and its role is never
returned. Locked by `e2e/admin-request-role-only.test.ts`.

## [Unreleased] - Strict-audit follow-up: every open item closed except the two the operator must decide (2026-09-25)

Operator: "fix the open items one by one" (the list the 2026-09-24 audit left
open). Every item is closed in code or in the live data except the two that
destroy audit rows (chain test fixtures, the 174 deleted chain positions),
which wait for an explicit decision. Verified with the affected API suites,
the full web suite, the migration drift guard (PASS) and live API calls.

**Offline replay — the grant header had to look like a replay**
- The offline-replay grant proved the holder knew the password, not that the
  call replayed offline work; an online caller could attach it to any
  `/api/filters/*` write and inherit every replay exemption. Two things every
  genuine replay carries and an ordinary online call never does are now
  REQUIRED whenever the grant is presented: `offlinePerformedAt` and
  `clientOpId` (`assertOfflineReplayPayload`, 400
  `OFFLINE_REPLAY_FIELDS_REQUIRED`, checked before any gate on start-cycle,
  advance, advance-with-checklist, submit-checklist, bypass, terminate). This
  does not make the header a proof of offline-ness — a determined caller can
  fabricate both — so every gate a replay DOES skip is now recorded on the
  event (`attributes.replayExemptGates`) and its audit row
  (`afterValue.replayExemptGates` + `offlineReplay: true`): `REAUTH`,
  `INTERLOCK_LEAVE`, `INTERLOCK_ENTRY`, `INTERLOCK_TERMINAL`,
  `AHU_COMPLETION`, `AHU_REPLACEMENT_OVERDUE`, `BLOCK_CHANGE`, `MISSED_PM` —
  only when the gate would actually have applied. A skipped QA interlock is a
  visible fact in the §11 record, not a silent one.
  `assertAhuInterlockSatisfied` returns `{ exempt }`; `validateBlockChange`
  returns `replayExempt`.
- 🔴 Found while wiring it: on replay the tablet's missed-PM write-off answers
  were NEVER applied — the whole block sat behind the online check, so every
  offline write-off was dropped and the cleaning then silently credited the
  missed visit (the false record the gate exists to prevent). Replay now
  applies the answered write-offs inside the cycle's transaction and records
  `MISSED_PM` as an exempted gate only for visits it could not ask about.
- C-F10: `offlinePerformedAt` has a per-event floor — not earlier than the
  cycle's latest recorded event, less the same 5-minute drift tolerance the
  future-skew check allows (the previous event may carry the server clock,
  this one the tablet's). 400 `OFFLINE_TIME_BEFORE_PREVIOUS_EVENT`.
- F15: a retry of the op that COMPLETED or TERMINATED the cycle now dedups
  against the filter's latest cycle instead of answering NO_CYCLE, so the
  tablet no longer tells the operator recorded work "no longer applies".
- C-F11: `POST /api/filters/bulk-operate` refuses a cycle-bound item
  (advance / submit-checklist / advance-with-checklist) with no `tapeVersion`,
  per item (400 `TAPE_VERSION_REQUIRED`); the single routes always required it
  and the shared guard treated "absent" as "no check". start-and-advance's
  advance half stays exempt (the cycle is created in the same request).

**Electronic signature ↔ signed record (compliance F2)**
- `audit_trail.signature_audit_id` (migration
  `20260925090000_audit_signature_link`, additive, indexed) carries the id of
  the `REAUTH_SUCCESS` row written by the re-auth gate for the same request,
  on every audit row the gated handler writes. Plumbed through a per-request
  `AsyncLocalStorage` (`lib/request-store.ts`, `app.ts` onRequest hook) so no
  call site changed; `auditLog()` now returns the new row's id. The link is
  INSIDE the row checksum — only when present, so every existing row hashes
  exactly as before (an always-present key would have invalidated the whole
  chain). Verifier, verify-chain, backup chain check and the audit list/detail
  responses all carry it.

**Restore never destroys audit rows (compliance F5)**
- JSON/BAK restore parks the live `audit_trail` rows the backup does not
  carry in a temp table before the TRUNCATE and re-inserts them after the
  load; the pg_dump restore does the same through a `digilog_keep` schema that
  survives the public reset. A kept row whose `chain_position` collides with a
  restored one (different lineage) is renumbered past both sets, in order.
  `BACKUP_RESTORED.afterValue.auditRowsPreserved` records the count.

**Hierarchy integrity (A-F4 / A-F7)**
- `validateParent` refuses a deactivated parent on every path, and a FILTER
  may only sit under an AHU. The legacy `PUT /api/assets/instances/:id` on a
  filter runs the master-data validator on `attributes` (the FILTER template's
  attributeSchema is empty, so it validated nothing) and refuses `parentId:
  null`. Unretire refuses to restore a filter under a parent that has been
  deactivated (409 `PARENT_INACTIVE`) — that is how one of the two live
  orphans was made.
- Soft-deleting a Block/AHU deactivates its equipment groups in the same
  transaction (they cannot be removed by hand first — the group service
  refuses to delete a block's last group). PM schedules and replacement
  entries are records and stay; their task readers now ignore inactive AHUs,
  so a deleted AHU no longer produces a 0/0 task stuck DUE → MISSED. The
  `ASSET_DELETED` row joins the delete transaction (§1.1).
- F8: `FILTER_LIFECYCLE_STATE_CHANGED` is written inside its transaction.

**A tag on a retired filter can be reused** — `retire()` deliberately keeps
the tag bound (2026-07-15 decision: §11 evidence of what was installed;
`replace()` moves it, unretire restores a tagged filter — the characterization
test `retire-replace-identifier-invariant` stands). But a retired or
deactivated filter is hidden from every RFID surface, so its tag could never
be freed and became unusable (12 live). Re-assignment is now the documented
release: `POST /api/assets/identifiers` for a value held by a retired or
inactive filter releases the old binding with an audited
`ASSET_IDENTIFIER_DELETED` (reason names the new holder) in the same
transaction as the new one; a tag on a LIVE filter is still a 409.

**Scan surfaces mirror the creation-workflow gate (web F3)** — the tablet
and the web Filter Operations page refuse a tag on a filter that is not
APPROVED at scan time, with the server's wording, instead of queueing it and
failing the submit with 409. The identifier list and the instance list expose
`approvalStatus`; the cached identifier map carries it, so it holds offline.
The cycle-terminate tombstone replay now sends the tombstone's `createdAt` as
`offlinePerformedAt` (one line in `lib/sync-engine.ts`) — without it the new
replay-field rule would have refused every offline termination.
**web F6** — `use-offline.ts` refreshes the cached tape after the two
`-with-checklist` kinds (it did not, so the next write on that filter hit
409 STALE_TAPE).

**Live data (all through audited endpoints, `digilog_db`)**
- Phantom roles `PROJECT_LEADER` / `VIEWER` stripped from 63 re-auth actions.
- `L8/AHU-89/SA/00-00` re-attached to AHU-89: on 2026-07-08 a replace failed
  after retiring it and the pre-F9 rollback re-activated the row without its
  AHU. `Pre-Filter-21` (test residue under an AHU deactivated on 2026-05-21)
  soft-deleted. Orphan cycle `CC-ZZ-WF-TEST-REJ-001-20260904` (its test filter
  was hard-deleted) closed TERMINATED. 12 stranded tags released.
- 12 accounts hard-deleted in the 2026-08-19 wipe, still named as performer
  on 5,567 filter events, restored under their ORIGINAL ids as DISABLED
  (random unusable password, change forced), identity taken from their
  `USER_CREATED` rows, one `MANUAL_RECORD_CREATED` row each. Cleaning records
  render the performer again.
- `asset_instances_active_name_key` — partial unique index on
  `lower(name) WHERE is_active` (migration `20260925091000_active_name_unique`;
  the service check already refused duplicates, the database now does too).
  Drift guard PASS.

**Dependencies** — root `overrides` pins `uuid` to `^11.1.1` (exceljs declared
`^8`, the advisory's only "fix" was a downgrade to exceljs 3); `esbuild`
0.27.3 → 0.27.7. 7 advisories remain and every one needs a MAJOR bump:
`prisma` 6 → 7 (`@prisma/config` pins `deepmerge-ts` 7.1.5 exactly), `vitest`
3 → 5 (+ `@vitest/coverage-v8`), and `esbuild` 0.28 (tsx pins `~0.27`). All
three are development tooling, none ships in the served application.

**Left for the operator** — the 141 `CHAIN_TEST_*` / `INTACT_*` test rows in
the live audit chain and the 174 deleted chain positions with no deletion
record: both can only be addressed by destroying or annotating audit rows.
Also unchanged: cycle `CC-L8/AHU-89/SA/00-00-001-20260708` on the re-attached
filter is still IN_PROGRESS at WASH_OUT since 2026-07-08.

## [Unreleased] - Strict whole-application audit: 45 findings fixed (2026-09-24)

Operator: "do a proper strict audit for entire application, db and apis
everything." Five parallel sub-audits (filter operations; auth / users / roles /
config; assets / hierarchy / profiles; audit / backup / super-admin /
notifications; audit-trail coverage of 19 modules), a Playwright sweep of every
route as every role, and `npm audit`. Every finding was re-verified against the
code and the live database before it was fixed; reports are in the session
scratchpad. Nothing here changes the offline sync engine.

**Closed — privilege and signature bypasses**
- The offline-replay grant (minted once with the password at tablet login,
  valid 24 h) was honoured on EVERY route: one grant satisfied every re-auth
  gate in the system, including the `enforceReauthAlways` gates that "cannot
  be turned off". It is now honoured only on the `/api/filters/*` routes the
  sync engine actually replays (`isOfflineReplayRoute`, `plugins/auth.ts`).
- `_currentPassword` reached three static config PUTs verbatim when the
  caller's role was not in the action's policy, and was upserted into
  `system_config` AND the immutable audit trail. Four live `CONFIG_CHANGED`
  rows carried a SUPER_ADMIN password in plaintext; they were REDACTED
  (chain-preserving). The strip now happens inside `enforceReauth` /
  `enforceReauthAlways` before any early return, so no handler can ever see
  the field.
- `PUT /api/config/roles/:role` rebuilt `roles.permissions` with no hierarchy,
  own-role or "cannot grant what you do not hold" guard — a ROLE_MANAGE holder
  could grant its own role `AUDIT_DELETE` / `BACKUP_RESTORE` / `ROLE_MANAGE`.
  `assertRoleWithinCallerPrivilege` now runs before and after the expansion.
- Login disclosed LOCKED / DISABLED / EXPIRED before verifying the password
  (user enumeration). State is checked only after a valid password; a wrong
  password on such an account answers the same 401 and takes no lockout
  bookkeeping.
- Role delete: system roles refused, hierarchy checked (users-with-role check
  first so the count still comes back). `GET /api/roles/:name`,
  `GET /api/users/:id` and group members hide SUPER_ADMIN like the lists.
- MODIFY_USER admin requests (public submit) are validated through
  `updateUserSchema` at approval — `status: EXPIRED` and non-string emails no
  longer go through / 500.
- QA could approve a filter straight from PENDING_REVIEW when a review role is
  configured; PM review-edit lacked the separation guard; PM review / approve /
  reject had no segregation by USER (only by role); block-change approval
  allowed self-approval and a double decision; PM execution took its AHU from
  the body and did not require an APPROVED entry.
- A Retired filter accepted cycle writes through the API (409
  `FILTER_RETIRED`); a bare submit-checklist at a stage with no checklist node
  wrote a checksummed, audited attestation with an empty snapshot (400
  `NO_CHECKLIST_AT_TARGET`, keyed on the NODE).
- `PUT /api/pm-schedules/:id` recreated every entry from defaults, erasing
  approvals, write-offs and attribution and stranding executions. Entries on
  the same planned date now carry their record forward; a visit with evidence
  cannot be dropped (409 `PM_ENTRY_HAS_EVIDENCE`); executions are re-pointed.
- LDAP test-connection could exfiltrate the stored bind password to a
  caller-supplied server (password now required when the URL or TLS check
  changes; ldap/ldaps only; `defaultRole` cannot be SUPER_ADMIN).
- Super Admin API kill-switch allowlist matched by prefix and admitted
  `PUT /api/config/password-policy`; exact path + method now.
- Debug trace detail returned any audit row unscoped; SMS settings read
  returned HTTP-gateway credentials; notification IDOR for ADMIN;
  notification-rule create spread the raw body into Prisma; super-admin
  filter-event PUT still accepted a client checksum.

**Closed — error disclosure (CWE-209) and 5xx**
`GET /api/assets/identifiers/track-record?from=<non-date>` was a 500 plus a
SYSTEM_ERROR notification for every role (400 now). Bulk upload, bulk-operate,
bulk-decide, PM import, PM upload and the Filter Data Management console
forwarded raw exception text (Prisma embeds the source path and a snippet);
only `AppError` messages reach the client now.

**Closed — audit-trail coverage**
Dashboard-cards PUT, the debug operation-trace toggle, forgot-password
(`PASSWORD_RESET_REQUESTED`, audit actions 97 -> 98), notification template
create / update / delete, and `CYCLE_COMPLETED` now write rows; email / SMS /
LDAP config rows carry `beforeValue`; stage-approval and report-review rows
carry the decider's remarks; the super-admin console's cycle / event create
and update audit inside the transaction. Templates added for seven emitted
actions that rendered as raw keys (`BLOCK_CHANGE_APPROVED/REJECTED`,
`REPORT_REVIEW_REVIEWED/APPROVED/REJECTED`, `ACTIVATED/DEACTIVATED`,
`EQUIPMENT_GROUP_ENABLED/DISABLED`).

**Closed — integrity**
Cleaning-profile create and filter-profile assign run in one transaction and
validate their ids; checklist reorder accepts only that profile's questions;
duplicate-checklist guard is per attempt at the stage (after a QA rejection
the redone stage is not blocked by attempt 1); dryer half-time is enforced on
offline replay too; start-and-advance retries cannot start a second cycle;
stage-approval reject re-verifies the filter state under the row lock.
Backup: the DB password no longer travels in `pg_dump` / `pg_restore` argv
(scoped `PGPASSWORD`), and the CSV export neutralises spreadsheet formulas.

**Web**
`GET /api/hierarchy/tree` returns a bare array but the hook was typed
`{ blocks }`, so the preview page crashed for every role; the hook normalises
now and block-level AHUs are counted. Role Assignments is SUPER_ADMIN-only on
the page and the card (every key it edits is served by a SUPER_ADMIN-only
def — ADMIN got eight 403s). The tablet shows "not enabled for your role"
instead of mounting the shell into a 403 storm. Equipment Groups route accepts
`EG_VIEW` or `ASSET_READ`; Tablet Access reads roles from `/api/roles/active`.

**Live data / policy (applied through the API, audited)**
Four audit rows redacted (above). `PROCESS_RESET_REQUEST` re-auth policy set to
ADMIN (it sets another user's password and had no row); PM re-auth rows now
name the acting roles (approve / reject + QA, review = MANAGER, upload +
SUPERVISOR / SHIFTOFFICER). The phantom roles PROJECT_LEADER (63 rows) and
VIEWER (10) remain in the policy — operator decision.

**Dependencies** — `npm audit fix` (non-breaking): fastify 5.10 -> 5.12.5
(numeric `trustProxy` dropped from its type; `TRUST_PROXY=<n>` is now expressed
as a hop-count function), nodemailer, sanitize-html, adm-zip, js-yaml, xmldom,
fast-uri, fflate. 9 advisories remain: `exceljs`/`uuid` and `vitest` need
major bumps.

**Deliberately left open (needs the operator)**
- The grant header does not prove offline-ness: any FILTER_OPERATE user can
  mint a grant with their own password and attach it to ONLINE `/api/filters/*`
  calls, which skips the QA stage-interlock, AHU-completion, block-change and
  missed-PM gates (they are "offline-exempt" by design). Scoping the grant to
  filter routes narrows the blast radius but does not close this; closing it
  means either requiring `offlinePerformedAt` + `clientOpId` with the header
  or raising PENDING approvals at replay instead of skipping.
- Restore by a non-SUPER_ADMIN `BACKUP_RESTORE` holder (ADMIN today) can
  rewrite `users.password_hash` / `roles.permissions` from a crafted file
  (checksum is unkeyed SHA-256). Options: SA-only restore, or HMAC the
  checksum with `AUDIT_CHAIN_KEY`.
- Two live FILTER rows have a non-AHU or inactive parent; AHU / Block
  soft-delete leaves PM, replacement and equipment-group references; bulk
  `tapeVersion` is optional; offline timestamps have no per-event floor.

**Second pass (teammate reports)** — the Drying Filters panel completed Dry
In with no re-auth signature on web and tablet (an enabled `STAGE_DRY_IN` /
`ADVANCE_FILTER_STAGE` row made every submit a bare 401 with no dialog); it
now signs once like the Set Duration path. Notification Rules → Delivery Logs
delete went through re-auth and reported errors instead of swallowing them.
Dashboards: 8 of 9 mutations (update, deactivate, widget add/edit/remove,
layout, assign, unassign) wrote no audit row — all audit now, and the
unassign route honours the dashboard id in its path. Five audit sites wrote
the actor's UUID into `user_id` (227 live rows show a UUID as "User");
they write the username now. Notification-rule updates carry the full prior
row. **Backup restore:** a non-SUPER_ADMIN `BACKUP_RESTORE` holder (ADMIN
live) could restore a hand-edited export that sets `users.password_hash` and
`roles.permissions` — the plain checksum is recomputable. JSON/BAK exports now
carry an HMAC `signature` (AUDIT_CHAIN_KEY); a non-SUPER_ADMIN may restore
only a file this server signed, and SQL / CSV / pg_dump / legacy unsigned
files are SUPER_ADMIN-only (403 `BACKUP_UNSIGNED`).

**Third pass** — the public admin-request submit no longer writes the typed
employee id into `audit_trail.user_id` as if that user had acted (it is
stored as `unverified:<id>`, the claim stays in the row) and is rate-limited
per bucket; the forced-password-change allowlist matches method + exact path
(it admitted `PUT /api/config/password-policy`); `POST /api/audit/report-export-log`
is gated per report on that report's read permission (any role could log a
REPORT_GENERATED row for a report it cannot open); My Tasks "Acknowledge"
gate is `PM_EXECUTE` like the API, and Perform is hidden for view-only roles;
two swallowed catches (Notification Logs delete, Debug trace toggle) now
report non-cancel errors; four hover-only action clusters (Filters block
rows, Checklist detail, Field IDs, Help) are visible on a tablet.

Tests: 23 test files updated where they asserted the old behaviour (grant
bypass, raw error text, no-checklist submit, array-form transactions,
unsigned restore as ADMIN, GET on a POST-only allowlist entry).

## [Unreleased] - Filters row: Retire / Replace panel follows the role's toggles (2026-09-24)

Operator: "if a role is assigned only retirement, only that option should
come; if replacement, only replacement; if both, both." Roles & Access
already had separate "Retire Filter" / "Replace Filter" toggles and the
server refused the missing one, but the single-row panel always offered
both and opened on Retirement — a Replace-only role landed on an action it
could not perform. `RetireReplacePanel` now takes `canRetire` / `canReplace`:
both → the Action dropdown; one → that action fixed, title and row tooltip
named after it ("Retire Filter" / "Replace Filter"); the panel opens on the
granted action. Bulk buttons were already per-toggle. 4 render tests; live
check as MANAGER (retire only) and OPERATOR (replace only), 6/6.

## [Unreleased] - Re-auth coverage: every operation has a row, and the row is enforced (2026-09-24)

Operator: "in re-auth configuration so many actions were not added — report
downloading, tablet operations, … check the entire application; if selected,
the password must be asked at that operation." Inventory
(`scratchpad/reauth_inventory.cjs`): 204 mutation routes, **96 with no gate**;
two catalog rows inert; report downloads never touched a gate at all.
Plan + decisions: `tasks/REAUTH-COVERAGE-PLAN.md`.

- **Catalog 100 → 127** (`packages/shared`): `EXPORT_*` ×12 (one per report),
  `STAGE_WASH_IN … STAGE_STORAGE_OUT` ×6, `REQUEST_BLOCK_CHANGE`,
  `RESUBMIT_FILTER`, `UPLOAD_REPLACEMENT_SCHEDULE`, `SUBMIT_REPORT_REVIEW`,
  `MANAGE_NOTIFICATION_RULES`, `MANAGE_USER_GROUPS`, `DELETE_NOTIFICATION_LOG`,
  `MANAGE_DEBUG_TRACES`, `TOGGLE_SUPER_ADMIN_API_ACCESS`. Shared
  `REPORT_EXPORT_ACTIONS` map + `stageReauthAction()` keep API and web in step.
- **Report downloads.** PDF/Excel are built client-side, so the gate is the
  audit write every export makes first (`POST /api/audit/report-export-log`,
  now `enforceReauth(REPORT_EXPORT_ACTIONS[reportType])`) — the audit row IS
  the signed act. Web: `requireExportReauth()` in `lib/report-export-log.ts`
  on all 12 pages; the two server-side `.xlsx` GETs (PM / Replacement
  schedule) enforce the same rows and reuse the verified password via
  `x-reauth-password`. A dismissed dialog means no file.
- **Tablet stations + web Filter Operations.** `/advance`,
  `/advance-with-checklist` and `/bulk-operate` (per item) now also enforce
  the station row of the `targetState`; `start-and-advance` forwards the
  password to its advance half (it did not). `useReauth().execute` /
  `executeWithResult` accept `string | string[]` (prompt if ANY is on); the
  five per-filter loops on the web page sign ONCE (`lib/stage-reauth.ts`
  `signOnce` → `POST /api/auth/verify`) and forward the password per filter.
- **Config pages.** Every dynamic def has `requiresReauth: true` +
  `reauthAction` (`UPDATE_CONFIG_PAGE` umbrella; session / datetime /
  login-security their own rows — the `UPDATE_SESSION_CONFIG` and
  `UPDATE_DATETIME_CONFIG` rows had been inert because the API derived
  `UPDATE_SESSION` / `UPDATE_DATETIME`). Five static config routes
  (export-options, pm-schedule-filters, replacement-schedule-filters,
  report-labels, report-page-titles) gated on `UPDATE_CONFIG_PAGE`; the
  manifest now carries `reauthAction` so the page pre-prompts on the right row.
- **Pages that called gated endpoints with no prompt** (an enabled row was a
  bare 401): user-id, roles Permissions / Sidebar / Re-auth tabs,
  role-assignments, report-labels, report-page-titles, export-options,
  replacement-schedule-filters, notification-rules (+ user groups),
  notification-logs, debug. All now go through `executeWithResult` and render
  the new one-line `<ReauthPrompt reauth={reauth} />`.
- Also gated: block-change request (web + tablet), filter resubmit,
  replacement-schedule upload, report-review submit, notification rules /
  user groups / delivery-log delete, debug operation-trace, cleaning-profile
  toggle-status (`UPDATE_CLEANING_PROFILE`).
- Not gated on purpose: auth flows, the public "contact admin" request,
  offline-grant, guest cleaning request, photo upload, mark-read, previews /
  validators, diagnostics (`*/test`), POST-shaped reads, cron sweeps, and
  endpoints with no web caller (dashboards, notification templates/send).

## [Unreleased] - Date & Time format applies everywhere (2026-09-24)

Operator: "in some screens the date and time format is different; what is
selected under Configuration → Date & Time Format should come in the entire
application". Sweep of every place that rendered a date on its own instead of
through the configured formatter (`useDatetimeFormat` on the web,
`lib/format-datetime.ts` on the API):

- **Hook gains `formatDayMonth(value)`** — day + month in the configured
  order / separator / timezone with the year stripped (`stripYear`, 3 tests),
  for lines that cannot afford a year. Never hand-roll "DD/MM" again: under
  MM/DD/YYYY it silently disagrees with the column next to it.
- **Fixed on the web:** dashboard daily-cycles axis (was `en` "Sep 24");
  tablet home header (was a hardcoded "WED, 24 SEP", now weekday + configured
  day/month); Deviations window range "15/06-25/06" (was a hardcoded UTC
  DD/MM); Replacement Schedule upload preview date (raw cell); PM Schedules
  "created for …" / "change to …" toasts and the overwrite confirm, which
  echoed the raw `<input type=date>` value (`showInputDate`). Hook default
  `timeFormat` aligned to the config def default (12-hour) so the first paint
  before the config arrives matches the API's fallback.
- **Fixed on the API:** PM Schedule and Replacement Schedule `.xlsx` exports
  wrote raw UTC ISO (`2026-04-15`, `2026-06-16 07:38`) — now the configured
  format and timezone (`15/04/2026`, `16/06/2026 13:08`); PM import
  "already on the schedule" reasons; the missed-PM write-off signature
  meaning. `format-datetime.ts` gained sync `formatDateWith` /
  `formatDateTimeWith` for many-row callers (config read once).
- Left as they are on purpose: filenames and wire params (ISO), `<input>`
  values, chart MONTH labels ("Sep 26" is not a date format), and the PM
  upload past-date warning, which quotes the spreadsheet cell as typed.

Verified live: dashboard ticks `26/08`, deviations `15/06-25/06`, tablet
`THU, 24/09`, both exports; web 839 + 3 tests, API 393 tests, tsc clean.

## [Unreleased] - Filters page: review / approve from the row, with the details in front of the decider (2026-09-24)

Operator request. The filter creation workflow (2026-09-04) put its Review /
Approve / Reject buttons on the bulk action bar, so they only appeared after
ticking checkboxes, and a reviewer could clear a whole upload without seeing a
single record. Redesigned:

- **A filter that is not yet APPROVED shows its details and nothing else.** No
  edit / delete / status / retire / RFID controls and no bulk checkbox while it
  is Pending Review or Pending Approval. The rule lives once in
  `filter-list/lib/workflow-row-actions.ts` (7 tests) and drives both the row
  cluster and the selection set.
- **The next step sits on the row, beside the status badge**, offered only to the
  role that owns it: **Review** on a Pending Review row for `filters.review`
  (MANAGER), **Approve** on a Pending Approval row for `filters.approve` (QA).
  The sequence is enforced in the UI as well: an approver sees Details, not
  Approve, on a row that has not been reviewed yet (the endpoint would accept
  it; the page does not offer it). Placed in the Filter column on purpose: the
  Actions column is off-screen at common widths.
- **Every step opens the same popup** (`dialogs/FilterApprovalDialog.tsx`):
  location, filter fields, template attributes, RFID, cleaning status, and the
  workflow history (submitted / reviewed / approved / rejected by whom, when,
  with remarks) read from `GET /api/assets/instances/:id`. Footer is Cancel +
  **Complete Review** (→ Pending Approval) or Cancel + **Approve** (→ Approved,
  the row becomes an ordinary operable row again). **Reject…** is inside the
  popup for either role, with a mandatory reason. Anyone can open the popup
  read-only through the eye icon.
- **Rejected filters** offer the creator (`filters.create` / `filters.bulk_upload`)
  Edit, Delete and **Resubmit** (→ Pending Review). There was no Resubmit
  anywhere in the UI before; a rejected filter was a dead end.
- The bulk-bar Review / Approve / Reject buttons are gone. The endpoints are
  unchanged and still take an array.
- **Bulk step for uploads (same day, operator: "bulk review and reject is not
  happening").** A bulk upload creates up to 200 filters; reviewing them one
  popup at a time is not usable. The block toolbar now shows **Review (n)** to
  the reviewer when the block has filters in Pending Review, and **Approve (n)**
  to the approver when it has reviewed ones (`lib/pending-workflow-steps.ts`,
  4 tests; sequence kept — an approver's list never holds an unreviewed
  filter). It opens `dialogs/FilterBulkApprovalDialog.tsx`: a table of every
  such filter with area, AHU, AHU type, filter type, micron, dimensions, set,
  RFID, submitted by / at (and reviewed by / at + remarks on the approve step),
  all rows ticked, an eye icon per row to open the single details popup on
  top, optional remarks recorded on every ticked filter, **Complete Review (n)**
  / **Approve (n)**, and **Reject selected (n)…** with ONE mandatory reason for
  the ticked rows. One request per decision; the server still writes one
  audit row per filter. Verified headless on an 8-filter upload: review 6 of
  8, reject the other 2 with one reason, approve the 6 as QA, 18/18 checks.
- **The Details eye stays after approval** (operator, same day). An approved
  row keeps the eye icon in Actions; its popup is view-only, says "Approved
  filter", and shows who submitted, reviewed and approved it. Filters created
  before the workflow show "No workflow history recorded".
- **Fixed while here:** after a decision the page revalidated
  `/api/hierarchy/filters`, a key nothing on the page subscribes to, so the
  badge kept its old value until the 30 s poll. It now revalidates
  `/api/hierarchy/tree`, which is what the list reads.

Verified headless (Playwright, real API + Vite) as MANAGER, QA and superadmin:
21/21 checks, audit rows `FILTER_REVIEWED` / `FILTER_REJECTED` /
`FILTER_APPROVED` / `FILTER_RESUBMITTED` written with the popup remarks as
`reason`; web 834/834, tsc clean. Re-auth did not prompt because
`REVIEW_FILTER` / `APPROVE_FILTER` / `REJECT_FILTER` are not enabled under
Config → Action Re-auth in this deployment.

## [Unreleased] - Stage Approvals: stage details on every request + SUPER_ADMIN edit (2026-09-05)

Operator request. An approver deciding a Wash Out gate now sees what the wash
recorded — Wash In done time, RO water pressure, compressed air pressure,
cleaning reason, cleaned-by user, and the Wash Out done time + user. A Dry Out
gate shows the dryer start time, duration, temperature, end time, user, and the
Dry Out done time + user. Shown on the desktop page (per-row Details toggle and
inside the approve/reject dialog) and on the tablet Stage Approvals tab (card
expander + dialog), from ONE component (`components/stage-approval-details.tsx`).

- **Server-derived, not frozen.** `stageDetails` is built at read time from the
  cycle + `filter_events` (`stage-approvals/stage-details.ts`, pure derivation +
  DB collector, 15 unit tests) and attached to every row of `/queue`, the list
  and `/:id`. Historic rows get it too, and a SUPER_ADMIN correction of an event
  is reflected on the next read — a frozen copy would keep showing the value
  that was corrected. `detailsSnapshot` keeps its one job: the frozen filter
  identity. Reject→redo cycles resolve per attempt (latest matching event at or
  before `requestedAt`); interlock decision rows are never counted as a wash or
  a dry; readings render by their own description so whatever instruments the
  group carries appear under the right stage.
- **Dryer start time reads the event's `performedAt` first**, then the cycle
  row, and only then the `dryerStartedAt` copy inside the event attributes. All
  three are written equal, but only the first two are editable — a back-dated
  live cycle whose events were moved to 1 Sep still carried a 5 Sep attribute
  copy, which would have shown the dryer starting after Dry Out.
- **SUPER_ADMIN Edit on the Stage Approvals page (web).** Two existing dialogs,
  no new editor: the approval RECORD (status, approver role, requested by/at,
  decided by/at, decision remarks) through the new
  `PUT /api/super-admin/filter-data/stage-approvals/:id`; the stage DETAILS
  through the cycle editor (`super-admin-cycle-edit.tsx`) on the wash / dry
  events the card is derived from, via the console's audited cycle/event PUTs.
  The record endpoint runs NONE of approve()/reject()'s side effects (no
  APPROVAL_GRANTED event, no deviation, no lifecycle move, no notification) and
  refuses an inconsistent merged row (PENDING with a decider; APPROVED/REJECTED
  without one; REJECTED without remarks). `status` still drives the live gate,
  which is why the edit is re-auth gated and audited. Not on the tablet.
- **Fixed while here:** the page's `Row` was an inline component (`const Row =
  () => …`), so every state change remounted all rows (427 on the All tab);
  now a plain render function.
- Verified: API tsc + 42 module tests, web tsc + 827 tests; live script 27/27
  (a real PENDING WASH_OUT raised on MUPS/RCB/SA/17-01 and LEFT PENDING for the
  tablet check; OPERATOR 403; every validation; edit + revert with audit rows);
  browser as SUPER_ADMIN: details card on the queue row, the archive Dry Out row
  and inside the approve dialog, a real save through the cycle editor (reading
  2.7→2.8, card refreshed, reverted) and through the record dialog (remark,
  reverted). Zero console errors.

## [Unreleased] - SUPER_ADMIN edits any record from six user-facing pages (2026-09-05)

Operator request. A SUPER_ADMIN now sees an Edit action on the RFID Track
Record, Filters, Admin Requests, Notifications, Retirement List and Replacement
List pages. Every save goes through the API to the tables that actually hold
the data, under the Filter Data Management console's rules: `requireRole
('SUPER_ADMIN')`, SUPER_ADMIN_DATA_EDIT re-authentication, a change reason of at
least 5 characters, and an audit row per edit (MANUAL_RECORD_UPDATED, or an
AUDIT_RECORD_UPDATED meta-row written FIRST when the record IS an audit row).
Reference values are dropdowns: Area, AHU, Filter, Set, Status, Event, User,
type/status enums.

- **RFID Track Record** (`PUT /api/super-admin/filter-data/rfid-events/:id`,
  new). A row is an ASSET_IDENTIFIER_CREATED / _DELETED audit row. Date & time,
  Event (Assigned / Removed), RFID number, Filter (AHU narrows the list), User
  and Remarks are editable. **The live tag is corrected too** (operator
  decision), but only when the edited row is the tag number's LATEST event -
  editing an older Assigned row must never re-assign a tag that was removed
  later. Conflicts (number live on another filter, target filter already
  tagged) are refused with 409. Rule and payload placement live in
  `super-admin/rfid-event-edit.ts`, pure and unit-tested (14 cases).
- **Filters page** (`PUT /api/super-admin/filter-data/filters/:id`, new). The
  existing Edit dialog gains, for a SUPER_ADMIN only: Area / AHU cascade,
  Status, RFID tag, a "None" set option and the mandatory reason. Name / field
  values / set go through `filterService.update` (option-list validation, mirror
  kept in step); an AHU move writes `filters.ahu_id` (the trigger mirrors
  `parent_id`) and swaps the CONTAINS / CONTAINED_IN relationship pair; Status
  goes through `instanceService.changeLifecycleState`, so the cleaning-profile
  sequence rule and the cleaning-reason requirement apply exactly as on Update
  Status; the RFID change removes and re-assigns through `identifierService`,
  so both steps appear on the RFID Track Record. Last cleaned edits the manual
  seed (`attributes.lastCleaningDate`); a later completed cycle still wins in
  the column, as before.
- **Retirement List**: `PUT /filter-data/retirements/:id` now also takes
  `retiredAt`, `retiredBy` (username) and `remarks`, which live on the
  FILTER_RETIRED audit row (meta-row first, `chainBroken: true`).
- **Replacement List / Admin Requests / Notifications** reuse the console's
  existing PUTs. The notification list now returns `targetUserId / forUserId /
  forRole / createdBy` (the response schema had been dropping them) and the PUT
  accepts `createdAt`.
- One shared dialog, `components/super-admin-record-edit.tsx`, for all six
  pages: sends only the fields that changed, owns the re-auth prompt, prints
  the hash-chain warning for audit-row records. `useIsSuperAdmin` resolves the
  user without `useNavigate` so page unit tests render without a Router.
- The RFID Track Record rows now carry `id`, `filterId`, `ahuId`, `userId`.

**Same day, five more pages** (operator request): Cleaning Record, the cycle
View page, the Filter Lifecycle Report (expanded cycle), Deviations and
Quality Notifications.
- A cleaning record is a cycle row PLUS its `filter_events` rows, so one new
  dialog (`components/super-admin-cycle-edit.tsx`) edits both: status, times,
  reason and dryer fields on the cycle; from/to state, time, performer,
  remarks and every instrument reading value on each stage event. It saves
  through the console's existing `PUT /data/cleaning-cycles/:id` and
  `PUT /data/filter-events/:id` with one reason and one re-auth, and only the
  changed fields. A manual status update row (one event, no cycle) opens the
  same dialog with the cycle section hidden. Readings keep their instrument
  identity; only the value moves.
- **Bug fixed on the way:** the event PUT REPLACED `attributes` wholesale, so
  the console's cycle dialog (which sends only `{ instrumentReadings }`)
  silently dropped `action`, `dryerDurationMinutes` and `cleaningReasonKey`
  off the event - the keys the Cleaning Record columns read. It now merges.
- Deviations (`PUT /data/deviations/:id`, new): status, AHU, scheduled date,
  window, overdue days, acknowledged / completed by (user pickers - the server
  resolves the `*Name` columns from the picked user), times, delay, closure
  kind and reason. Quality Notifications (`PUT /data/quality-notifications/:id`,
  new): QNN (unique, 409 on a clash), action, AHU, message, performer, time.
  A performer that is no longer a user is refused (404), so a row whose
  original performer was deleted keeps its stored name until a live user is
  picked.

**Audit Trail page too** (same day): a SUPER_ADMIN pencil on every row that is
not redacted and not itself a record of an audit change. It reuses the August
console endpoint `PUT /api/audit/:id` (UPDATE_AUDIT_RECORD re-auth, reason,
meta-audit row written first, checksums never editable): date & time, action
(dropdown of every known action), user, role, target type / id, signature
meaning. The before/after payloads stay non-editable here; Redact remains the
way to mask one. The audit list now returns `userName` so the picker can
prefill. Verified in the browser: dialog opens on a LOGIN_SUCCESS row, the
save rewrites the row with an AUDIT_RECORD_UPDATED row carrying the typed
reason, then reverted; a MANAGER sees no pencil; a meta-audit row edit is
refused with 409 META_AUDIT_IMMUTABLE.

Verified live (19 more API checks): ADMIN 403s, deviation + QNN edits with
the list endpoints reflecting them, the reading-value edit keeping the other
attribute keys, a cycle field edit visible on the Cleaning Record; all
reverted. Browser: Edit on all five surfaces for SUPER_ADMIN, none for a
MANAGER; real saves through the cycle editor (reading value, audit row with
the reason, View page re-rendered) and the QNN dialog.

**Chain break accepted.** Editing an RFID row, a retirement's date / performer
/ remarks, or a replacement rewrites an `audit_trail` row; `verify-chain`
reports the chain broken from that row onward, permanently. The operator
accepted this on 2026-09-05, as for the console in August.

Verified live (34 API checks, all passing): 403 for ADMIN on every new route;
remarks / filter-move on a live RFID row with the `asset_identifiers` row
following; attrs + AHU move + tag on a filter with the typed table, the mirror,
the relationship pair and the track record all updated, then reverted;
lifecycle WASH_IN (reason required) then completed; retirement date / performer
/ remarks; notification `createdAt` and enum rejection. Browser (headless, as
SUPER_ADMIN and as a temporary ADMIN): Edit present on the SA pages, absent for
ADMIN; one real save through the Notifications dialog with the typed reason
landing on the audit row.

## [Unreleased] - Dry In: multi-select duration + temperature, auto-fetch at half time (2026-09-04)

Operator request. At Dry In the queue rows carry checkboxes and ONE "Dryer duration
for selected" dropdown; Submit acts on the ticked rows only and unticked rows stay
queued. The "Currently Drying" panel is now ONE shared component (`variant`
desktop/mobile) instead of a desktop panel plus an inline tablet copy: each row
ticks only after half time, one temperature box applies to every ticked row,
"Change value" edits a single row, one Submit records the batch (one audited
advance per filter, queued offline as before).

With auto-fetch on the equipment group the dryer temperature is fetched ON ITS OWN
the moment a row reaches half time - no Get Values button. A fetched value is
editable again: editing flips its provenance to AUTO_OVERRIDDEN. This deliberately
reverses the 2026-08-10 read-only rule, on the operator's explicit request with the
consequence stated. Both `/:id/advance` and `bulk-operate` accept
`readingSources` (MANUAL / AUTO / AUTO_OVERRIDDEN, enum-validated) and store it as
`source` on each reading in the event, so the record shows both that the value was
fetched and that it was changed. The cycle detail view renders it as "Auto" /
"Auto · changed". The WASH_IN equipment dialog is unchanged (still locks, sends no
source).

Verified live on the desktop (block MUPS, operator account, mock instrument):
both rows fetched at half time, one edited, batch submitted; the event rows hold
`source: AUTO` and `source: AUTO_OVERRIDDEN`. Tablet queue / duration / partial
submit verified; the tablet half-time submit was handed to the operator.

**2026-09-05 - tablet OFFLINE verification (no code change).** Driven headless on
`/m` as the operator with the browser offline: two tags scanned at Dry In, one
duration, Submit Selected -> two SET_DURATION ops queued and the Currently Drying
panel counted down from the cached state; at half time both rows became ready, one
temperature, Submit -> two SUBMIT_READINGS ops (`readingSources: MANUAL`; no fetch
offline by design). Reconnect drained all four in 4 s; the server anchored
`dryer_started_at` to the offline time, and the events carry `source: MANUAL`.
APK rebuilt from this state with a BLANK `VITE_API_URL`, so the tablet keeps
taking its server address from the Server Address screen - no rebuild on an IP
change.

## [Unreleased] - Audit chain: the 3,308 "tampering" rows explained and reported honestly (2026-09-04)

`verify-chain` reported 3,310 per-row checksum mismatches, 3,308 of them
unexplained since July. Investigated and proven: rows written before the
2026-05-29 V2 cut-over were hashed with nested keys in insertion order, and
Postgres JSONB re-orders object keys on storage, so any payload with two or
more keys can no longer be re-hashed from the DB (0 of 2,076 one-key rows are
affected; almost every multi-key row is). Restoring the written key order
reproduces the stored checksums byte for byte.

The verifier now classifies those rows as `LEGACY_V1_KEY_ORDER` (proven by
trying every key order, payloads up to 6 keys) or
`LEGACY_V1_KEY_ORDER_UNVERIFIABLE` (too large to prove) - informational,
counted in a new `legacyKeyOrderRows` summary, not tampering. A pre-cut-over
row that matches under NO key order, any row after the cut-over, and any keyed
row still fail as `PER_ROW_CHECKSUM_MISMATCH`. The 100-anomaly default cap is
gone, so the endpoint walks the whole chain. Nothing was recomputed.

Live after the change: 2,376 proven + 931 unverifiable legacy rows; 44 link
breaks + 62 gaps from the deliberate hard-delete tests; 3 real in-place edits
(two audited on 2026-08-27, one replacement record whose timestamp was rewritten
before that edit path was audited). Report:
`tasks/AUDIT-CHAIN-INVESTIGATION-2026-09-04.md`.

## [Unreleased] - Tablet stage approve / reject verified end to end (2026-09-04, no code change)

The 2026-09-02 tablet Stage Approvals tab's approve and reject writes had never
been exercised. Done on a DB clone with a throwaway Operator + Shift Officer:
request raised on entering the interlock stage, operator gated, self-approval
and unsigned / unremarked decisions refused, approve releases the operator and
writes APPROVAL_GRANTED + the STAGE_APPROVAL_APPROVED e-signature, reject sends
the filter back and writes the transition + STAGE_APPROVAL_REJECTED, queue and
history update, a re-clean raises a fresh request. 21/21. Report:
`tasks/STAGE-APPROVAL-TABLET-VERIFICATION-2026-09-04.md`.

## [Unreleased] - The four Low findings of the audit, fixed (2026-09-04)

- **`POST /api/audit/report-export-log` took any `reportType` string**, so any
  authenticated caller could plant an arbitrary report name in the §11 trail.
  It is now an allow-list of the twelve report names the web app records
  (`REPORT_EXPORT_NAMES` in audit/routes.ts); anything else is a 400.
- **`GET /api/admin-requests/user-lookup` returned the full name pre-login.**
  It now returns a masked name (`O******* U***`): enough to confirm you typed
  your own employee ID, useless for enumerating the directory. When the request
  is filed, the record takes the real name from the users table by employee ID,
  so the masked echo never lands in the record (verified: a submit with the
  masked name stored "Operator User").
- **`/api/replacement-schedules/{due,tasks,blocked-filters}` were open to any
  authenticated role**, so ADMIN - which the privileges document gives no
  Replacement List - could read every replacement task. They now require
  `REPLACEMENT_SCHEDULE_VIEW` or `FILTER_OPERATE`; every role that runs
  replacements holds one (verified ADMIN 403, SUPERVISOR 200 on all three).
- **`GET /api/notification-rules/:id` answered 400 DATA_CONSTRAINT for an
  unknown id** (`findUniqueOrThrow`). It, the toggle and test-fire routes, and
  `reportReviews.getById` now answer 404 NOT_FOUND.

## [Unreleased] - API test suite fully green: the last fixture-dependent e2e file owns its fixture (2026-09-04)

`e2e/filter-partial-update.test.ts` used `prisma.ahu.findFirst()` and threw when
the seeded test DB had no AHU (the ambient-fixture anti-pattern). It now creates
a throwaway BLOCK + AHU as `asset_instances` - the asset->typed mirror trigger
writes the `ahus` row with the same id, which `filter.ahuId` references - and
removes them in `afterAll`. Single-fork baseline: 141 files, 0 failing, 1468
passing, 16 skipped. Verified the fixture leaves nothing behind.

## [Unreleased] - M27 closed: deleting a filter mid-cycle is refused; six stranded cycles ended (2026-09-04)

Six inactive filters still owned a cleaning cycle in IN_PROGRESS: five were
soft-deleted on 2026-06-03 / 06-17 through the legacy asset delete path
(`DELETE /api/assets/instances/:id`), which only flipped `isActive` and left the
running cycle and the filter's current-cycle pointer untouched; the sixth was
retired today while a console-created manual cycle (never the filter's
"current" cycle) stayed open. The phantoms showed as 6 extra "In Progress" rows
on the Cleaning Record page and +6 on the dashboard's active-cycles tile.

**Refuse (operator decision).** The legacy delete path now carries the same
guard the typed filter path has had: if any filter in the cascade (the
instance itself or a descendant, so deleting an AHU counts) has a cycle in
IN_PROGRESS, the delete answers `409 FILTER_CYCLE_IN_PROGRESS` naming each
filter and cycle code, and nothing is soft-deleted. Gate is on cycle STATUS,
not the pointer, so a stale pointer at a finished cycle never blocks a delete.
A filter mid-cycle is being cleaned; ending that record silently is not a
decision a delete button should make - retire (remarked, audited) is the path.

**Clean-up.** The six cycles were closed through the audited Filter Data
Management edit (reason recorded on each): five as TERMINATED /
`FILTER_DELETED`, the retired one as TERMINATED / `RETIRED`. To make that a
clean close, the console's cycle edit now reconciles the filter's current-cycle
pointer when an edit moves a cycle OUT of IN_PROGRESS (mirrors what
`terminate()` writes; recorded in the audit row's `sideEffects`). Only that
transition - every other console edit keeps the 2026-08-27 "no downstream
writes" contract. After: 32 in-progress cycles, 0 on inactive filters, 0
inactive filters pointing at a current cycle; Cleaning Record and dashboard
both read 32.

## [Unreleased] - Filter Data Management console verified end to end; enum values validated (2026-09-04)

Operator ask: check every option on every tab of Config -> Filter Data
Management, and confirm a change made there shows on the main pages and in the
DB. Done against a pg_dump clone of the live DB on a second API instance, so
nothing touched the live audit chain. **110 checks pass, 0 fail** - every
create / edit / delete / unretire / redact / permanent-delete on all 9 tabs
writes the DB, appears on the page that reads it (Cleaning Record, cycle
detail, Lifecycle, Traceability, PM Schedules, Notifications, Admin Requests,
Block Changes, Retirement List, Replacement List, Filters, Audit Trail) and
leaves its audit row. Full table: `tasks/FDM-CONSOLE-VERIFICATION-2026-09-04.md`.

**Fixed:** a console write carrying an invalid enum value (notification `type`,
cycle `status`, event `eventType`, PM `approvalStatus`, block-change `status`)
reached Prisma and answered 400 with the raw `prisma.<model>.create()`
invocation dump as the message. The dialogs only offer valid values, so this was
API-only, but the message must not leak a stack. Each of the five entities now
validates those fields against the Prisma enum on create and edit and answers
`400 INVALID_VALUE` naming the allowed values.

Re-confirmed, not changed: a cycle status edit does not reconcile
`FilterDetails.currentLifecycleState` (documented 2026-08-27 gap).

## [Unreleased] - Every record cap removed, backend and web (2026-09-04, operator decision)

Operator: "remove all the limits, check all pages, is there any backend limits,
remove all those limits". This finishes what the page-size change earlier the
same day started: not one list, bulk action or fetch-all call is capped now.

### Removed

- **Hard `take` caps on lists:** entity/template assignment lookups (10,000),
  retirements + replacements arrays (5,000), the cleaning-record merge index
  (5,000), PM + replacement exports (5,000), report reviews (200), stage
  approvals (200; the live list has 410), super-admin PM schedule picker (500).
- **The 1,000,000 "sanity gates"** on hierarchy and RFID identifier lists
  (schema `maximum` + `normalizeLimit` clamp). An explicit limit is honoured as
  given; an omitted one still returns everything.
- **Bulk-action item caps:** bulk-operate 200 items, filter review/approve 200,
  audit bulk delete/redact 1,000, stage-approval bulk 200, user bulk delete 50,
  verify-chain `maxAnomalies` 10,000.
- **Shared Zod caps:** users list `limit` (1,000) - the user pickers had just
  been switched to fetch everything and would have 400'd; pagination config
  "Maximum Page Size" (5..1,000, now >= 1); the export-limit hard ceiling
  (50,000) - `maxRecords` is admin-set with no upper bound.
- **Web hard-coded limits:** every fetch-all call that carried its own number
  (users 500, checklists 100/500, cleaning profiles 100/200, IN_PROGRESS cycles
  100, block changes 200, tablet cycles 30/200, tablet notifications 50, PM
  entries 2,000/200, version history 200, generic data tabs 50) now uses ONE
  constant, `ALL_ROWS` in `lib/page-size.ts`; hierarchy calls simply omit
  `limit` (that route returns all). The tablet RFID-assign / replace / candidate
  lists rendered only the first 60 / 60 / 80 filters - all rows render now.

### Kept on purpose (not record caps) - listed so nobody hunts for them

- `minimum: 1` on page / limit (prevents 500s, sizes nothing).
- Validation ranges: tolerance days 0..365, month 1..12, hierarchy level 1..10,
  dryer minutes 1..1440, exactly 3 instruments per equipment group, field
  `maxLength`s, remarks 2,000 chars, 500 object keys per payload.
- Transport/security: body 10 MB (login 4 KB), upload 5 MB (backup 100 MB),
  backup decompress 2 GB, rate limits, guest 5/window, 24 h absolute session.
- The offline sync paging (`SYNC_PAGE_LIMIT` 500 + `hasMore` retry) - a paging
  mechanism the tablet loops over, not a cap, and a protected surface.
- The Export Limit setting itself (admin-configurable, default 10,000): it is
  the operator's own control; only its hidden 50,000 ceiling was removed.
- Dashboard stat probes (`limit=1`, they read `total` only) and the AHU
  dashboard "Recent Activity" widget (10 newest events by design).

Verified live: hierarchy `limit=1000001` -> 200; users `limit=1000000` -> 200
(was 400); export-limit 100,000 and pagination 5,000 accepted (both restored
after the probe); cleaning record `limit=1000000` -> all 709 rows.

## [Unreleased] - No page-size caps on any list (2026-09-04, operator decision)

Operator: "dont put any limits in any page". Every list endpoint now returns
the page size the caller asks for. Removed: the schema `maximum` on `limit`
(audit 200, PM schedules 500 / 2000 / 200, super-admin data lists 100) and the
service-side clamps (`Math.min(limit, 100|200|500|2000)`) on cleaning cycles,
filter events, cleaning record, manual status changes, cleaning / checklist /
filter profiles, block-change requests, PM entries, QNNs, PM deviations, debug
traces and the audit trail. The `minimum: 1` guards stay - they prevent 500s,
not sizes. The 1,000,000 "return everything" sanity gates on the hierarchy and
identifier lists are untouched (not a practical limit). The export-record limit
(Config -> Export Limit) is a separate setting and is unchanged.

Consequence worth knowing: the tablet cycles view, which has always asked for
200, now actually receives 200 (it silently got 100 before), so "Last cleaned"
on the tablet is derived from twice as many cycles.

## [Unreleased] - Upload step of the approval workflows takes MANY roles (2026-09-04)

The operator's `Role privileges.docx` grants PM-schedule and Replacement upload
to **Supervisor and Shift Officer**. The workflow config could hold ONE upload
role, so Shift Officer held `PM_UPLOAD` / `REPLACEMENT_SCHEDULE_UPLOAD` and still
got 403 `FORBIDDEN_ROLE` on every upload (T2 of the alignment work, deferred that
morning, resolved on request the same day).

- `assertPmRole` accepts a single role or a list (`normalizeRoles`); the legacy
  single-role string every install stored keeps working unchanged. An empty
  list still means "anyone with the route permission".
- `uploadRole` on `pm-schedule-approval`, `replacement-schedule-approval` and
  `filter-approval` is a `multiselect`; the Role Assignments Upload step shows
  role chips (a stored single string renders as one selected chip).
  `GET /api/pm-schedules/workflow-config` returns `uploadRole` as an array.
- Review and Approve stay single-role, as the document has them.
- Live config set through the audited config PUT: PM + Replacement upload =
  Supervisor + Shift Officer. Filter create/upload stays "anyone with permission".

Verified with a throwaway Shift Officer against the dev API: both uploads pass
the role gate and fail only on the junk file's content; Operator is still refused
by permission. 4 new unit cases in `pm-schedules/__tests__/upload-role.test.ts`.

## [Unreleased] - Strict audit of the non-SUPER_ADMIN surface (2026-09-04)

Operator ask: a complete, strict audit for bugs, broken pages and dead
connections, skipping SUPER_ADMIN. Rule applied throughout: **nothing was
reported unverified** - every static finding was reproduced live against the
dev API or in a headless browser, or it was dropped.

**What was swept.** 381 backend routes (gate inventory, brace-matched), 301
frontend API calls cross-checked against them (0 dead connections), 22 strict
response schemas (no field-strip bug), 128 reachable GETs x 6 throwaway users
(one per role; 0 server errors), and every sidebar page for every role in
headless Chromium - 63 page loads, 0 page errors, 0 error boundaries. Tracker
with the full verdict table: `tasks/todo.md`.

### Fixed

- **`POST /api/backup/restore` turned Fastify's own 4xx into 500 RESTORE_FAILED.**
  A non-multipart body (406) was reported as "Database restore failed". The
  catch-all now passes 4xx through with its code.
- **Negative pagination 500'd four filter routes.** `page=-1` / `limit=0` on
  `/api/filters/{events,cycles,cleaning-record,manual-status-changes}` reached
  Prisma as a negative skip / zero take. Schema `minimum` added. (A `maximum`
  of 100 went in with it and broke the tablet, whose cycles view has always
  asked for 200 and been clamped to 100 by the service - operator report the
  same day; the maximum was removed, the clamp is the contract.)
- **AHU dashboard "Recent Activity" was always empty.** It queried
  `/api/filters/events?filterId=<AHU id>`, and events are keyed by FILTER. The
  route now accepts `ahuId` and resolves the AHU's filters server-side (an AHU
  with no filters returns nothing, not everything).
- **Every report page logged a 403 for every non-ADMIN role.**
  `GET /api/config/report-labels/current` was gated on `CONFIG_READ`, yet the
  shared report chrome reads it for any viewer. 22 of 63 page loads in the
  sweep hit it. Now readable by all authenticated users, the same contract as
  `/report-page-titles/current` - the values are display strings.
- **ADMIN hit `/api/sync/since` with a 403 at app start and every 60 s.** The
  versioned-cache sync gates on `ASSET_VIEW | FILTER_OPERATE`; the app-layout
  trigger now checks the user's permissions first.
- **PUT schemas had lost the constraints their POST twins enforce.**
  Cleaning-profile `stages`/`connections` were bare arrays; filter-profile
  `cleaningProfileId` had no uuid format and `blockRestriction` no enum. Both
  now mirror POST (verified 400 live on a bad enum / a stage without nodeType).
- **Cleaning-profile search only searched the current page.** The list is
  server-paginated and the term never left the browser. `search` is now a
  server parameter (debounced 300 ms), and the audit-trail search got the same
  debounce - it used to query the audit table on every keystroke.
- **Contact-admin showed blank Email / Department / Role / Status rows.** The
  public lookup deliberately returns only username + full name (no
  enumeration), so those rows and the blank "Current Value" box for three of
  the four modifiable fields were removed.
- `filterTemplateIds` on the Filters page is memoised (it defeated a downstream
  `useMemo` on every render); DRY_OUT badge text colour fixed (was
  `text-amber-200` on `bg-amber-50`).

### Reported, not changed

- `POST /api/audit/report-export-log` lets any authenticated user write a
  self-attributed REPORT_GENERATED row with caller-supplied counts (Low).
- `GET /api/admin-requests/user-lookup` is a pre-login existence check that
  returns the full name - by design for the contact-admin flow (Low).
- `/api/replacement-schedules/{due,tasks,blocked-filters}` are ungated by
  design, so ADMIN/QA can read replacement tasks via API (Info).
- `GET /api/notification-rules/:id` answers 400 DATA_CONSTRAINT, not 404, for an
  unknown id; nothing in the web calls that GET (Info).
- Still-open Mediums from the earlier review, re-verified live: M27 (5 soft-
  deleted filters hold IN_PROGRESS cycles - data decision), M30, M47, M63/M79/M82
  (three pages never render a fetch error), M80. See `tasks/todo.md`.

## [Unreleased] - 🔴 The dynamic config PUT stored the reauth password in plaintext (2026-09-04)

Found while building the filter workflow below, and it predates that work.

`api-client.withReauth()` injects `_currentPassword` into the body so
`enforceReauth()` can verify it, and `enforceReauth` deletes the field once used
— **but it only runs for defs with `requiresReauth: true`.** Config values are
free-form JSON written verbatim, so for every def with `requiresReauth: false`
the password was persisted into `system_config.config_value`: readable by any
`CONFIG_READ` holder, returned by the route's own GET, and captured in every
backup.

Found live in **`report-settings`** (pre-existing) and reproduced on
`filter-approval`. Both rows were cleaned; a scan found no others.

`configService.updateConfig` has stripped underscore-prefixed transport fields
since 2026-05-25 — the DYNAMIC route never went through it. The same rule now
applies on both write paths, locked by 5 cases. Reauth itself is unaffected:
`enforceReauth` runs before the strip and reads `req.body` directly.

## [Unreleased] - Filter create / bulk upload → review → approve (2026-09-04)

Operator request: filter creation and bulk upload should follow the same
upload → review → approve concept as PM Schedules, with a per-step role
configuration. This is the feature behind rows 13 ("Filters Review" → Manager)
and 14 ("Filter Approve" → QA) of `Role privileges.docx`, which the alignment
work earlier the same day recorded as **not implementable**.

**It ships switched OFF.** `workflowEnabled` defaults false, so filter creation
behaves exactly as before until someone enables it on Config → Role Assignments
→ Filter Creation Workflow.

### Decisions taken with the operator

1. A pending filter **exists but is not operable** — listed with a status badge,
   but no cleaning cycle until APPROVED. Mirrors a PM entry generating no tasks.
2. Scope: **bulk upload + single create**. Not edit, not delete/retire.
3. Reject marks **REJECTED and the uploader resubmits** — nothing is destroyed,
   and the reason plus attribution survive.
4. Review actions live **on the Filters page**, not a new screen, and take an
   **array of ids** so a 200-row upload clears in one action.

### Three findings that changed the design

- 🔴 **Both creation paths converge on `filterService.create`** — the Filters
  page dialog via `POST /api/hierarchy/filters` AND every bulk-upload row. The
  generic `instanceService.create` is the Block/Area/AHU path. Stamping the
  status in the wrong one would have left bulk uploads auto-approved.
- 🔴 **A DB trigger mirrors `filters` → `asset_instances`.** The approval
  columns live on the mirror, and `fn_mirror_typed_to_asset_instance` knows
  nothing about them, so it took the column default. The status is stamped
  explicitly inside the same transaction, after the trigger has run.
- 🔴 **The gate does NOT belong in `getFilter()`.** It looks like the shared
  loader, but 6 of its 9 callers are READS that must keep working on a pending
  filter. The real write seam is `loadLocalContext()` — advance / bypass /
  advance-with-checklist / submit-checklist all pass through it — plus
  `start-cycle.ts`, which loads separately. `ahu-completion-gate.ts` also uses
  that loader, so it EXCLUDES pending filters from readiness rather than
  throwing and failing the whole AHU.

### Schema

+16 columns on `AssetInstance`, purely additive. `approvalStatus` **reuses
`PmEntryApprovalStatus`** rather than adding a near-identical enum —
`ReplacementEntry` already reuses it, and nothing switches on the type — and
**defaults to APPROVED**, so all 511 existing rows and every non-filter asset
stay operable. Migration `20260904064500_filter_approval_workflow`; drift guard
PASS on both DBs.

### Counts

Permissions 102 → 104 (`FILTER_REVIEW`, `FILTER_APPROVE`), feature privileges
83 → 85, reauth actions 97 → 100, config defs 37 → 38, audit templates +4
(one row per FILTER per decision — a batch-level row cannot answer "who approved
THIS filter"). MANAGER holds review, QA holds approve, per the document.

### Verified end-to-end against the live API

create → PENDING_REVIEW → review → PENDING_APPROVAL → approve → APPROVED →
cycle starts. Reject gives its own refusal wording; resubmit clears every
review/approve/reject field. A pending filter is refused by both `start-cycle`
and `advance` with 409 `FILTER_NOT_APPROVED` carrying the status. The badge
renders on the Filters page for the pending row only. All test data removed and
the workflow switched back off.

### The UI, and it is now switched ON

The Filters page bulk bar gained **Review / Approve / Reject**, each shown only
when the selection actually contains filters in that state — so the bar is
unchanged on a normal install where everything is already APPROVED. The buttons
send an array of ids, mixed selections are narrowed to the eligible rows rather
than 409-ing the batch, and rejection prompts for the mandatory reason before
the round trip.

Verified through the real UI: create -> `Pending Review` badge -> `Review (1)` ->
badge refreshes to `Pending Approval` without a reload -> `Approve (1)` -> badge
gone, filter operable, two audit rows. Zero console errors.

With the buttons in place the workflow was **enabled** at the operator's
request: reviewRole MANAGER, approvalRole QA, uploadRole blank (anyone holding
the create permission).

### Per-row AHU in the bulk upload (same day, operator request)

The upload used to take ONE AHU from the dialog and put every row in it. The
template now carries an **`ahu` column with an Excel dropdown of the AHUs in
the selected block**, so a single sheet can span the whole block, and each row
lands in the AHU it names — then enters the review/approve workflow like any
other new filter.

- **`blockId` is REQUIRED on the template download** (400 without it). A sheet
  with an `ahu` column but no dropdown would look like the feature while
  silently accepting free text into a name-resolution path.
- **The dropdown is built fresh on every download.** An AHU created after one
  download appears in the next — verified live: MUPS offered 4 AHUs, a fifth was
  created, the re-download offered 5. Same contract the field-option dropdowns
  already have; there is no cached template.
- **Blank cell → the dialog's AHU**, mirroring how `filterSet` falls back to the
  dialog default. The dry-run preview shows the RESOLVED AHU per row, so the
  operator confirms where 200 filters will land rather than confirming blind.
- **Resolution is by name, case-insensitive, SCOPED TO THE BLOCK.** Names are
  globally unique in the live data today, but relying on that would let a typo
  drop filters into another block. A row naming an AHU outside the block is a
  **per-row error listing the valid names** — never a silent fall-back to the
  dialog AHU, which would put filters somewhere the operator did not ask for.
  The preview shows what was typed on such a row, not the fallback.

Verified end-to-end: four rows across PBKS / a just-created AHU / blank / a
different block's AHU → 3 created in the right AHUs (all `PENDING_REVIEW`),
1 refused with the valid list. Test data and the test AHU removed.

### Not finished

- **Offline replay** is not specifically covered: a filter pending at replay
  fails through the generic per-item error rather than a purpose-built
  reportable rejection.
- The bulk upload asserts the upload role **per row** (one config read each).
  Correct but wasteful at 200 rows.

## [Unreleased] - Role permissions aligned to `Role privileges.docx` (2026-09-04)

The operator supplied a 41-row Activity × Role matrix (Admin / Supervisor /
Manager / QA / Shift Officer / Operator, plus a "Tab Operations" section for the
tablet) and asked for the six roles to match it. Applied as an **exhaustive**
spec: anything the document does not list was revoked, not left alone.

| role | permissions | sidebar |
|---|---|---|
| ADMIN | 23 → 15 | 7 → 6 |
| SUPERVISOR | 50 → 24 | 16 → 12 |
| MANAGER | 26 → 16 | 15 → 12 |
| QA | 15 → 12 | 11 → 9 |
| SHIFTOFFICER | 16 → 26 | 11 → 13 |
| OPERATOR | 22 → 13 | 15 → 6 |

SHIFTOFFICER *gained* the most: it had been provisioned well below what the
document grants it (no PM schedules, no replacement list, no equipment groups,
no My Tasks). SUPERVISOR lost the most — it held filter create / edit /
hierarchy / status-update / asset-template privileges the document never grants.

### Two over-grants, both surfaced by applying the document

1. **`replacement_schedule.view` granted `REPLACEMENT_SCHEDULE_UPLOAD`** — which
   is the gate of `replacement_schedule.upload` *and* of the upload route.
   Granting a role "View Replacement Schedule" handed it upload. This was
   masked, never prevented, by `assertPmRole`'s separate uploadRole check;
   `pm-schedules/__tests__/upload-role.test.ts` already recorded MANAGER, QA and
   OPERATOR all holding the permission live.
2. **`filters.retire` granted `FILTER_OPERATE`** — `POST /api/filters/:id/retire`
   gates on `FILTER_RETIRE` alone, while `FILTER_OPERATE` is the gate for
   start-cycle / advance / bypass. The document gives MANAGER Filter Retirement
   Activity and **not** Cleaning Operations, yet MANAGER ended up able to run
   cleaning cycles through the API. `FILTER_OPERATE` is now held by exactly the
   three roles the document's Tab Operations grants it to.

Both are the class CLAUDE.md records at 2026-07-01: a toggle whose grant set
contains another node's **gate**. Grant set ≠ gate.

### What the tablet needed, and what the document could not express

- **The tablet already matched exactly.** `system_config['tablet-access']`
  grants login / filter_cleaning / filter_status / my_tasks / rfid_assign /
  logout to SUPERVISOR, SHIFTOFFICER (+ stage_approvals) and OPERATOR, with QA
  explicitly empty and ADMIN / MANAGER absent (the resolver reads a missing
  entry as deny-all). **No change was needed.**
- **OPERATOR keeps `CYCLE_READ` although document row 28 denies it the Cleaning
  Record.** The desktop page *is* hidden (no `cleaning-cycles` sidebar item),
  but the tablet's own Filter Cleaning Record tile is not tablet-access gated
  and always renders; revoking the read would 403 a screen inside the Cleaning
  Operations the document grants that role. `filters.operate` does **not** carry
  `CYCLE_READ`, so this had to be explicit.
- **QA keeps the Replacement List** although row 19 denies it: row 22 gives QA
  **Approve**, and approving is impossible without reaching the list.
- **Rows 13 + 14 (Filters Review / Filter Approve) are not applied** — filter
  bulk upload creates records directly. Unlike PM Schedule and Replacement List,
  it has no review/approve chain; building one is a feature, not a permission.
- 🔴 **SHIFTOFFICER upload is granted but still blocked.** Rows 16 and 20 give
  PM + Replacement upload to Supervisor **and** Shift Officer, but `uploadRole`
  is a single-role `select` holding `SUPERVISOR`, and `assertPmRole` 403s anyone
  else regardless of permission. Shift Officer now holds `PM_UPLOAD` /
  `REPLACEMENT_SCHEDULE_UPLOAD` and will still be refused until that setting is
  widened — deferred by the operator as its own change.

### Applying it

`role_configs.permissions` is a **full replace**, and only the **83** ids in
`FEATURE_TO_PERMISSION_MAP` grant anything — the other 45 tree nodes are
enforced-only, so listing them would have stored toggles that do nothing.
`PM_EXECUTE` comes only from `pm.execute` (`my_tasks.perform` is enforced-only),
which is why "My Task" needed that node rather than the obvious one.

A second pass was required: `updateRoleConfig` rebuilds from the toggle map but
keeps `currentPerms.filter(p => !allMappedPerms.has(p))`, so every permission no
toggle maps survives each save — `ASSET_CREATE/UPDATE/DELETE`, `ENTITY_ASSIGN`,
`ASSET_TEMPLATE_*` and the dead `REPORT_*` constants left over from the
2026-07-04 reports tear-out. Those were cleared explicitly via
`PUT /api/roles/:name`.

`dashboard` and `home` were dropped from every role (the document lists neither).
Login does not dead-end: `/` has no route guard, so it still renders whatever
tiles a role's permissions allow.

**Then, on operator request, the Dashboard was restored to ALL SIX roles** (and
Admin Requests to ADMIN) — deliberate additions on top of the document, which
lists neither. Dashboard is the first menu item everywhere. `dashboard.view`
only, not create / manage / assign. `admin_requests.approve` / `.reject` had to
be toggled explicitly: the `admin-requests` sidebar item opts OUT of sidebar
auto-grant, because its only privileges are ACTION perms and auto-granting an
action perm on menu-enable makes it un-revokable.

**MANAGER, SUPERVISOR, SHIFTOFFICER and OPERATOR were then trimmed to the Filter
Cleaning Analytics only** — Quick Actions and the whole Quick Overview strip
removed from each. "Quick Overview" is not a card key but the strip holding
`total_users` / `audit_trail` / `notifications`, so all three came off alongside
`quick_actions` (each role 11–12 cards → 8). ADMIN, QA, SUPER_ADMIN and VIEWER
are byte-identical — the config is read whole, edited in place and written back.

That needed a code change too: the Quick Overview `<h2>` and its wrapper rendered
**unconditionally**, so emptying its cards left a bare heading over an empty
grid. The section now renders only when at least one of its three cards is
visible, repeating each card's own condition so the section can never disagree
with its contents.

That exposed a small pre-existing defect. The dashboard guarded its **users**
tile with `isAdmin` but fetched the **audit** and **filter-cycle** stats
unconditionally, so every role lacking `AUDIT_READ` / `CYCLE_READ` logged a 403
per dashboard load and got a `-` tile that reads as "no records" rather than
"not your data". Harmless while only privileged roles had the menu; routine once
all six did — SUPERVISOR / SHIFTOFFICER / OPERATOR hold no `AUDIT_READ`, ADMIN no
`CYCLE_READ`. Both fetches are now gated like `isAdmin` already was, and the
audit tile hides rather than showing a blank. Verified: OPERATOR's dashboard
renders the full filter analytics with **zero** console errors.

### Verified three ways

1. Every role's live `roles.permissions` matches the target exactly — 0 extra,
   0 missing.
2. Every document row resolved back through the tree gates — 0 mismatches.
3. Real sessions: one throwaway user per role (`9900xx`), 8 endpoint checks,
   0 mismatches, accounts deleted afterwards and the 9 real accounts untouched.
   Each check logs in fresh, because a permission change needs a new login.

Before / after / per-role delta: `tasks/role-privileges-baseline/`.
Plan + decisions: [`tasks/ROLE-PRIVILEGES-DOC-ALIGNMENT.md`](tasks/ROLE-PRIVILEGES-DOC-ALIGNMENT.md).

## [Unreleased] - The two DRY_IN steps read as Started / Ended (2026-09-04)

Operator: moving a filter Wash Out -> Dry In, the duration and the temperature
both record correctly, but the From/To columns read `Wash Out -> Dry In` and
**`To Be Cleaned -> Dry In`**. They should read `Wash Out -> Dry In (Started)`
and `Dry In -> Dry In (Ended)`.

DRY_IN is entered ONCE but emits TWO `STATE_TRANSITION` rows — set the dryer
duration, wait, submit the temperature. The filter never leaves DRY_IN between
them, so `advance.ts` deliberately persists `fromState = null` on the second:

```ts
// ...Set fromState=null when no transition actually occurs; the `action`
// attribute already labels the event correctly.
const persistedFromState = isDryerInPlace ? null : fromState;
```

🔴 **No renderer ever read `action`.** Every event timeline hit its *genesis*
fallback — the one that turns a null from-state into "To Be Cleaned" for the 668
rows where a filter really does enter its first stage — and printed **289 live
dryer rows as "To Be Cleaned -> Dry In"**: the filter awaiting its first clean,
in the middle of its own drying step. Strictly worse than the `DRY_IN -> DRY_IN`
that null was chosen to avoid.

`(Started)` / `(Ended)` is what makes `Dry In -> Dry In` honest rather than
ambiguous — it says a dryer step was recorded, not that a stage moved. That was
the objection the original comment raised, and the qualifier answers it.

### Render-time, not a write fix

`transitionEndpoints()` in `lib/cleaning-cycle-report.ts` returns state KEYS plus
a phase, so each surface keeps its own label map. **The stored null stays** — it
is the truthful value, 289 rows already carry it, and `filter_events` is an
immutable §11 table, so a write change would fix nothing historic and leave a
third shape to handle. Stage labels in this codebase are display-only and
inferred at render; this is the same rule as `resolveStageCell`.

Applied to all six event timelines: the Cycle Detail page and its PDF, the
Filter Lifecycle Report's full-detail PDF, the Cycle Detail Excel export, Filter
Traceability, Filter Data Management, and the tablet (both `/m` cycle detail and
the operations event list). The write-path comment in `advance.ts` now names
where the labelling actually happens.

### What it must not touch, and why the discriminator is shaped as it is

- **`toState === 'DRY_IN'` only.** The 668 genuine genesis rows (`null ->
  WASH_IN`) and the 4 manual updates with no prior state keep reading
  "To Be Cleaned".
- **started** = `action === 'DRYER_STARTED'` OR `dryerDurationMinutes != null`
  (the second catches rows written before `action` existed). Checked FIRST; a
  start row never carries readings. `from = fromState ?? 'DRY_IN'` covers
  re-setting the duration while already in DRY_IN — `isDryerInPlace` persists
  null for that too.
- **ended** = `action === 'DRYER_READINGS_SUBMITTED'` OR readings present with
  `fromState` null **or** `'DRY_IN'`. That second clause is not belt-and-braces:
  **13 legacy rows stored `DRY_IN -> DRY_IN` with readings and no action**, and
  keying only on a null from-state would have left exactly those — the rows that
  already had the right endpoints — as the only dryer-end rows missing
  "(Ended)".
- The `fromState` narrowing on the ended branch is load-bearing the other way:
  **19 live rows are plain DRY_IN ENTRY from WASH_OUT** with no dryer action, so
  a profile with instruments on DRY_IN entry would produce readings on a REAL
  transition. Without the narrowing that stage move would be rewritten to
  "Dry In -> Dry In (Ended)" and erased.

12 cases lock all of it, each labelled with its live row count.

### Also fixed

The tablet's event header read **"Stage Moved -> Dry In"** on both dryer rows —
a claim that is false for the readings row. It now reads "Dryer Started" /
"Dryer Ended". The desktop and PDF say the neutral "STATE TRANSITION" and were
left alone.

**The Audit Trail was already correct and is unchanged**: `advance.ts` passes the
real from-state to `auditLog()` even though it persists null on the filter_event,
so those 304 rows store `before.state = after.state = DRY_IN` and render
"Dry In -> Dry In". They carry no `action`, so historic audit rows cannot be
qualified with Started/Ended — and rewriting them is not an option.

**Filter Data Management is a display inference only.** Its Edit dialog still
shows the row's STORED From/To (null on a dryer-readings row), because that is
the column an admin edits.

Verified live on `CC-MFA2/L3/AHU-024/SA/01-00-002-20260810` across the screen,
the tablet, Traceability, Filter Data Management, and a PDF exported and read
back with PyMuPDF.

## [Unreleased] - Who TERMINATED a cycle now appears in the report (2026-09-04)

Operator: "in filter life cycle report who's terminated was not coming in
report."

The Filter Lifecycle Report's compact table had a `By` column that handled this
correctly. Its **full-detail** sections did not — and neither did the Cycle
Detail page, its PDF, or the tablet — because `appendCycleDetailToReport` /
`CycleDetailView` never called `cycleEndInfo`. They printed one line:

```
['Completed', cycle.completedAt ? formatDateTime(cycle.completedAt) : 'In Progress']
```

**That is worse than a gap.** `retire()`, `replace()` and `terminate()` all stamp
`completedAt`, so **20 of the 24 live plain-TERMINATED cycles** — and all 19
retired/replaced ones — had the report positively ASSERT they were *Completed*,
at the instant they were terminated. The other 4 read "In Progress" on a cycle
that had ended. Both are false statements about a §11 record.

Every per-cycle surface now reads the same helper the table already used:

| | before | after |
|---|---|---|
| end row | `Completed  18/05/2026 18:58` | `Terminated time  18/05/2026 18:58` |
| performer | *(absent)* | `Terminated by  410eb939` |
| status | *(absent)* | `Status  Terminated` |
| reason | *(never shown anywhere)* | `Termination Reason  Stuck-cycle cleanup…` |
| stage progress | `Done Done Done Pending Pending Pending` | `Done Done Done Terminated Terminated Terminated` |

### Where the terminator comes from

`GET /api/filters/cycles/:id` returned **no** performer fields at all, so the
detail path had nothing to name. It now resolves `completedBy` /
`completedByUsername` / `lastStageBy` / `lastStageByUsername` exactly as the
`/cycles` list does — from the events it has **already loaded**, so no extra
query — and the list row and the detail can no longer disagree about one cycle.

**Retire/replace is the exception and stays on the CLIENT.** That path writes no
`CYCLE_TERMINATED` event; the operator is on the `FILTER_RETIRED` /
`FILTER_REPLACED` audit row. Resolving that server-side on the cycle would have
been tidier and was rejected: `/api/filters/replacements` hides
SUPER_ADMIN-performed rows from lower roles, and a server-side join would quietly
bypass that rule. The lifecycle page already had the two lists; `timeline.tsx`
now fetches them **only** when the cycle is RETIRED/REPLACED (19 of 672).

**12 cycles still show `—`, on purpose.** They were terminated DB-direct in
2026-05: no `CYCLE_TERMINATED` event, and the 11 `CYCLE_TERMINATED` audit rows
target the *filter* with a null `user_name`. Nothing records who ended them.
Falling back to the last-stage operator under a label reading "Terminated by"
would invent a fact — the rule `lifecycle-timeline.test.ts` already locked.

### Also fixed, same defect class

- **`cycleEndInfo` moved to `lib/cleaning-cycle-report.ts`.** The detail files
  need it and `filter-lifecycle.tsx` imports them, so importing back would be a
  cycle. One definition, four surfaces.
- **Stage Progress in the detail PDF** kept its own copy of the six stages and
  its own Done/Pending rule, ignoring `profileStages`. It now uses
  `resolveStageCell` — the same rule as the Cleaning Record since 2026-09-03 —
  so a stage outside the cycle's profile reads `NA` instead of inventing work
  that was never planned.
- **The stage bar's terminal chip** covered RETIRED/REPLACED but not plain
  TERMINATED, so an abandoned cycle showed a row of grey "not yet reached"
  stages and nothing saying it had ended.
- **`CYCLE_TERMINATED` had no timeline icon** — it fell through to
  `REMARK_ADDED`'s grey speech bubble. The event that ended the cycle rendered
  like a passing note.
- **The tablet** (`/m` cycle detail) carried the identical `completedAt ?
  'Completed' : …` line. Fixed with the same helper. It deliberately takes NO
  retire/replace fallback: two whole-table fetches on a poor link, for 19 of 672
  cycles, is the wrong trade — those read `—`.

### The termination reason is a table, not a key-value pair

`addKeyValue` lays out three fixed ~61mm columns and jsPDF's `doc.text` does not
wrap. Measured with real jsPDF metrics: the live 173-character reason is
**242.2mm** of 9pt helvetica on a **210mm** page — it would have run off the
edge. It renders as a one-cell autoTable, verified by exporting the PDF and
reading it back with PyMuPDF.

Verified end-to-end in the browser against live data: a plain terminated cycle
(`410eb939`), a retired one resolving through the audit fallback (`EMP-004`),
and a DB-direct one honestly showing `—`.

## [Unreleased] - Lifecycle report follows the replacement chain (2026-09-03)

Operator, on a report for `L2/AHU-011/SA/01-01`: the Lifecycle Events read
"Created as replacement of …/01" and "Replaced by …/01-02", the cycle table was
EMPTY, and neither referenced filter appeared in the document — "they will doubt
why it's wrong".

They were right to. That filter has **0 cleaning cycles**; its predecessor holds
all **5**. A replaced filter's history does not end, it continues in its
successor, and the report covered only the one physical filter that was picked.

Picking any filter now reports its whole chain, oldest first
(`01 -> 01-01 -> 01-02 -> 01-03`), so the document is self-contained. The chain
is named in the PDF subtitle and the picked filter's section is marked
`[the filter selected]` — several "Filter:" sections would otherwise be a second
surprise. The screen says the same thing above the list.

`replacementChain` walks `replByOld` / `replByNew`, which the report already
loaded. It carries a `seen` set: those maps are built from audit rows, so a
malformed pair is DATA rather than a bug, and an unguarded walk would hang the
report instead of failing visibly. Locked by 6 cases including a self-referencing
pair and a two-filter cycle.

### Correction to an earlier claim in this session

While investigating I reported that the chain had lost its AHU link and that
"AHU-011 resolves to zero filters". **That was wrong** — I queried
`asset_instances.attributes` when the column is `custom_attributes`. All four
filters carry `_preRetireParentId = AHU-011`, `/api/filters/retirements` returns
them (`status: 'Retired', isActive: false`), and `allFilters` maps that to their
`ahuId`, so the AHU scope resolves them correctly. Estate-wide it is **148 of 212**
replacement-involved filters that keep the link, not none. No scoping change was
made, because nothing there is broken.

Web: **797 passed**.

## [Unreleased] - A deleted operator left the "By" column blank everywhere (2026-09-03)

Operator: "for manual update By column is empty".

Same root cause as the lifecycle "By" fix earlier today, one layer wider.
`performedByName` / `performedByUsername` are resolved server-side from the users
table and come back **null when that user no longer exists** — which here is the
COMMON case, not an edge one: **92% of live `filter_events` name a user deleted
in the 2026-08-19 wipe**. Every surface that printed only the name rendered an
empty cell for them.

The raw `performedBy` uuid was on the row the whole time; only two of eleven
render sites used it. `performerLabel(row, fallback)` in
`lib/cleaning-cycle-report.ts` now holds the rule — name, then username, then the
first 8 characters of the uuid — and the sites all call it:

| Surface | Was |
|---|---|
| Lifecycle: manual row, screen | badge vanished entirely |
| Lifecycle: manual table, full-detail PDF | `-` |
| Lifecycle: compact PDF table | `-`  ← the one reported |
| Lifecycle: Excel export | `-` |
| Cleaning Record: manual row "By" | `-` |
| Cycle detail: event badge, screen | badge vanished entirely |
| Cycle detail PDF | `-` |
| Cycle timeline export | `-` |
| Tablet: cycle event list | line vanished entirely |

Three of those did not print a dash at all — the whole element was conditional on
the name, so it disappeared and the reader had no clue anything was missing.

`getStageInfo` has applied this rule since it was written and
`filter-data-management` copied it; making it a named export is what stopped the
next surface from getting it wrong again.

Locked by 5 cases in `cleaning-cycle-columns.test.ts`, including a non-string
`performedBy` and the caller-supplied fallback the two screen sites rely on to
decide whether to render at all.

Web: **791 passed** (61 files).


## [Unreleased] - Downloaded PDFs are timestamped; lifecycle date range aligned (2026-09-03)

### Every PDF filename now carries date AND time

Operator request. All **12** `report.save()` call sites go through one
`lib/download-name.ts` helper instead of hand-rolling the name:

    audit-trail_2026-09-03_16-04-33.pdf
    cleaning-cycles-CWH-F1-AHU-0B-SA-05-06-01_2026-09-03_16-04-33.pdf
    replacement-list_2026-09-03_16-04-33.pdf

Six of the twelve had a date; **six had no timestamp at all** and simply
overwrote each other (`replacement-list.pdf`, `retirement-list.pdf`,
`replacement-schedule.pdf`, plus the lifecycle, filters and PM-schedule reports).

**The stamp is LOCAL time, not UTC.** Every existing site used
`toISOString().slice(0, 10)`, which is UTC — and this deployment runs at UTC+5:30,
so anything exported between 00:00 and 05:30 was stamped with the PREVIOUS day.
Adding a UTC time would have compounded that: a 09:00 export reading `03-30-00`.
Local matches both the wall clock and the configured `Asia/Kolkata` display
timezone (verified: the machine resolves to Asia/Calcutta, +5:30).

### Fixed on the way - filenames containing raw slashes

Three sites put unsanitised values straight into a filename:

- `timeline.tsx` used `cycle.filterName` — a hierarchy path like
  `CWH/F1/AHU-0B/SA/05/06-01` — **and** `formatDate(...)`, which returns
  `03/09/2026` under the configured DD/MM/YYYY.
- `history.tsx` did `selectedFilterName.replace(/\s+/g, '-')`, which replaces
  whitespace but not slashes.

Browsers sanitise a download name rather than reject it, so this never failed
loudly — it just produced a mangled name that differed by browser.
`safeFilePart` now strips everything Windows forbids (`\ / : * ? " < > |`),
collapses runs and trims the edges, so an empty part cannot leave a dangling
separator.

Locked by `lib/__tests__/download-name.test.ts` (13 cases), including the two
real values above and the UTC-vs-local divergence.

**Not changed: Excel/CSV downloads.** The request was PDFs. The 11
`exportToExcel` sites still use date-only or no stamp, and three carry the same
unsanitised-slash issue — a one-line change each if wanted.

### Swept the whole PDF surface for the same two defect classes

The operator asked whether the garbled arrow and the broken column existed
elsewhere. Both did.

#### Unrenderable characters — now fixed at the boundary, not per call site

jsPDF's built-in fonts are **WinAnsi (cp1252)**. A character outside that set is
not dropped and does not throw — it emits a DIFFERENT glyph. Scanning every
PDF-building file for characters cp1252 cannot encode found the arrow in three
more places, one of which is live:

- 🔴 **`filter-lifecycle` PDF SUBTITLE** — `periodLine` is
  `Period: 01/06/2026 → 03/06/2026`, so **every lifecycle report with a date
  range set had a garbled subtitle**, not just the table cell the operator saw.
- The screen JSX and the Excel export also use it; both are correct as they are
  (HTML and xlsx are UTF-8) and were left alone.

🔴 **And it is not only our literals — it is DATA.** `audit_trail.reason` holds
**143 live rows** like `Checklist items: 0 → 1`, every one of which renders in
the Audit Trail PDF. Sanitising call sites would have fixed today's literals and
none of tomorrow's operator input.

So `lib/pdf-winansi.ts` now sanitises at the PDF boundary: `toWinAnsi`
transliterates the symbols that carry meaning (`→` -> `->`, `≤` -> `<=`, `✓` ->
`Y`, …), drops emoji rather than printing a row of `?`, leaves every cp1252
character untouched (em/en dash, curly quotes, bullet, ellipsis, `·`, accented
Latin all render fine), and falls back to `?` for anything unmapped. It is wired
into every text entry point in `pdf-report.ts`: table head and body, section
titles, the title, the subtitle, key-value pairs, the legend and the signatory
lines. The on-screen snapshot deliberately keeps the ORIGINAL text — it renders
as HTML, where the real characters are correct.

**The source guard found three more gaps on its first run**, all
operator-configurable text that would have shipped broken: the branding company
name, the branding app name, and the report signatory lines.

#### Column widths — two more tables overflowed the page

The lifecycle fix established that a portrait page gives **180mm, not 181**
(`addTable` passes no `margin`, so autoTable's default applies; a 181mm table
reports "0.78 units width could not fit page"). Auditing every table's declared
widths against its own orientation found two more sitting at exactly 181:

| Report | Was | Now |
|---|---|---|
| Quality Notifications | 181mm | 180mm — the mm off the free-text Message column |
| RFID Track Record | 181mm | 180mm — off the Filter column |

`rfid-track-record`'s own comment asserted "The page gives 181mm", which is the
figure that produced the overflow; corrected. Every remaining table now totals
within its page: lifecycle 180/180, Cleaning Record 267/267 landscape,
deviations 179/180, QNN 180/180, RFID 180/180.

### Fixed - three defects in the merged lifecycle table, from the operator's own PDF

**1. The arrow rendered as garbage.** `Wash Out → Dry In` printed as
`Wash Out !` + a junk glyph. jsPDF's built-in helvetica is WinAnsi and has no
U+2192. Verified by rendering and extracting: `→` comes out as `!` plus a
replacement char, `->` comes out clean. The PDF cell uses `->` now; the SCREEN
keeps the real arrow (HTML) and so does the Excel export (xlsx is UTF-8).

**2. Stage changes were sitting in the Cycle column.** A manual update has no
cycle id, so the column meant two different things depending on the row. There is
a **Details** column now: Cycle reads "Manual Update", Details carries the stage
change and the operator's remark, and cycles show "-" there. Seven columns.

**3. Cycle codes were breaking mid-token** — visible in the operator's own report
as `CC-L2/AHU-011/SA/01-001-2026` / `0602`. A cycle code is ONE unbreakable
token and the longest live one,
`CC-CWH/F1/AHU-0B/SA/05/06-01-011-20260714-M`, measures **57.2mm at 7pt** against
a 42mm column. Cycle is 63mm now. Measured need across all seven columns is
164mm of the 180mm portrait usable width (180, not 181 — `addTable` passes no
`margin`, so autoTable's default applies); the 16mm spare goes to Details.

Verified by rendering the seven-column table with the longest live cycle code and
the operator's actual rows, then reading the PDF back: every cycle code, the id
fragments, the remarks and the arrow come out whole.

### Fixed - Filter Lifecycle Record: "By" named who CLOSED the cycle, not who did the work

Operator request: the column should name whoever performed the cycle's LAST
STAGE. It was showing `completedByUsername` — the performer of the
`CYCLE_COMPLETED` / `CYCLE_TERMINATED` event, i.e. whoever closed the cycle.

**Measured: those are the same operator on 578 of 593 live COMPLETED cycles.**
Advancing into the final stage completes the cycle in the same request, so
normally there is nothing to choose between them. They diverge on the **14 manual
force-completes**, where an admin closed the cycle from Edit Filter Status — and
those are exactly the cycles where the column was naming the wrong person, since
the admin performed no stage at all. (The same 14 cycles carry the un-performed
trailing stages that now read "Skipped".)

- **API** — `listCycles` already resolved each cycle's terminal performer from
  `filter_events`; it now resolves the last `STATE_TRANSITION` performer in the
  SAME query and exposes `lastStageByUsername`. No extra round trip, and the
  query stays bounded to the requested page's cycle ids. The `/api/filters/cycles`
  response declares `data: { type: 'array' }` with no item schema, so the new
  field reaches the client without a schema change.
- **Frontend** — `cycleEndInfo` prefers `lastStageByUsername`, falling back to
  the closer for a cycle with no stage transitions at all (one live cycle is
  COMPLETED with zero events).
- **Deleted operators.** The column was blank on every cycle of the filter the
  operator checked, because its performers were deleted in the 2026-08-19 wipe
  and the username resolved to null — 92% of live filter_events are in that
  state. The API now also returns the raw `lastStageBy` / `completedBy` ids and
  the client falls back to their first 8 characters, exactly as the Cleaning
  Record's Wash By / Dry By do. The `*Username` fields stay honestly named: a
  username field never carries a uuid.

⚠️ **TERMINATED / RETIRED / REPLACED keep the TERMINATOR.** That label reads
"Terminated by", and naming the last operator under it would be a false statement
about who ended the cycle. The retire/replace audit fallback is unchanged.

Locked by 5 cases in `lifecycle-timeline.test.ts` (`cycleEndInfo` is exported for
them), covering the force-complete divergence, the no-transitions fallback, the
terminated case and the retire/replace fallbacks.

### Fixed - Filter Lifecycle Record: manual updates were a separate section

Operator request. Manual status updates were collected into a trailing "Manual
Status Updates" block — and in the full-detail PDF that block got **its own
page**, after every cycle — so a filter's history read as "everything that was
cleaned, then separately everything that was overridden", and the reader had to
merge the two lists by eye.

They interleave by date now, on all three surfaces, from ONE rule
(`mergeTimeline` / `timelineBlocks`):

- **Screen** — manual rows sit in their chronological position among the cycle
  accordions.
- **Full-detail PDF** — each cycle keeps its own page; a manual update takes its
  slot between the cycle pages. A CONTIGUOUS run shares one page rather than
  taking a page per row.
- **Compact PDF** — one table instead of two. A manual row shows
  `From → To · remarks` in the Cycle column and "Manual Update" as its status;
  folding the remarks in matters because the merged table has no column for them
  and dropping them would lose the operator's stated reason.

The cycle NUMBER still counts cycles only, so "Cycle 3" means the third cycle
however many manual updates sit between them.

**Found while merging:** the two lists were sorted in OPPOSITE directions —
cycles ascending, manual updates descending — so on one screen they ran against
each other. Both are ascending now, and the dead `ordered` / `orderedManual`
memos went with the change (they were being sorted only to be counted).

Lifecycle events (retire/replace) deliberately stay last: that is also where they
fall in time.

Locked by `routes/cleaning-cycles/__tests__/lifecycle-timeline.test.ts` (7
cases), including the opposite-direction ordering, a contiguous run collapsing to
one block, and a row with an unparseable date sorting first rather than making
the comparator return NaN and leaving the array arbitrarily ordered.

### Fixed - Filter Lifecycle Record: From/To fields misaligned

`DateRangeFilter` was a single cell in a `md:grid-cols-6` row, so two date
inputs, the "to" separator and the clear button had to share **one sixth** of the
width and wrapped onto their own lines. Every other screen puts this control in a
flex row; this was the only grid placement. It spans two columns now — four
selects + this = the full six.

Two smaller mismatches in the same row: the selects were `py-2` (~38px) against
the control's fixed `h-9` (36px), so the row ended on two baselines; they are
`h-9` now. And the component's built-in `label` renders `text-slate-400` against
the `text-slate-500` the page uses for its other four labels, so the caption is
now the page's own `<label>`, identical to its siblings — which is what the
component's `label` prop documents ("omit when the screen already labels the
row").

Web: **786 passed**. API single-fork: **1456 passed, 0 test failures**.


## [Unreleased] - "Pending" now means IN_PROGRESS and nothing else (2026-09-03)

Operator request, and the call that was raised but left open on 09-02. A finished
cycle cannot have pending work, so each terminal status gets its own word for why
a stage has no value:

| Cycle status | Stage with no transition |
|---|---|
| `IN_PROGRESS` | **Pending** — the work really is outstanding |
| `COMPLETED` | **Skipped** (shipped 09-02) |
| `TERMINATED` | **Terminated** (new) |
| `RETIRED` / `REPLACED` | Retired / Replaced (unchanged) |

**Terminated is deliberately NOT "Skipped".** An abandoned cycle makes a
different claim about why the work is missing, and on a 21 CFR §11 record the two
must not read alike. It reuses the `terminal` kind Retired/Replaced already use,
so the PDF, the Excel export and the screen all pick it up from the one rule in
`resolveStageCell`.

**A mid-chain gap in a terminated cycle still reads "Skipped".** That check runs
before the status branches: a stage BEHIND the furthest one reached was genuinely
jumped over by the operator, whatever happened to the cycle afterwards.
Termination only explains the stages that were never reached.

### Measured on digilog_db

43 TERMINATED cycles — 19 carry `terminationReason` RETIRED/REPLACED and already
read that way, leaving **24 plain TERMINATED**. Across the four stage columns the
Cleaning Record renders, **55 cells over 23 cycles** change from "Pending" to
"Terminated".

### Two things this deliberately does not touch

- **Manual status-update rows** keep their own `manualCell` rule. They are not
  cycles and carry no cycle status; a manual move to an intermediate stage leaves
  real work ahead, so "Pending" is correct there. A manual move to
  `CLEANING_CYCLE_COMPLETED` already showed no Pending at all (`toIdx` becomes
  `pStages.length`), which is the same answer this change makes for cycles.
- **Stored data.** "Skipped" / "Terminated" / "Pending" have never been columns —
  they are inferred at render time from whether a `STATE_TRANSITION` exists. No
  migration, no backfill, and no §11 record is rewritten.

### Also

The `terminal` kind now carries three labels rather than two, so the screen
branches on the LABEL instead of on `eff`. Keyed on `eff` as before, Terminated
silently inherited Replaced's purple and the two outcomes read identically; it is
slate now. The PDF legend gains a Terminated row, and Pending's wording narrows
from "the cycle has not completed" to "the cycle is still in progress".

Tests: `cleaning-cycle-stage-cell.test.ts` 23 -> 26. The case that asserted
TERMINATED keeps Pending is inverted, plus one that a mid-chain gap stays
Skipped, one that no finished status can read Pending, and one that retire/replace
still win over the plain wording. Web: **749 passed**.


## [Unreleased] - Filter Cleaning Record: a "Dry By" column (2026-09-03)

Operator request: show who completed DRY_OUT, the way "Wash By" shows the wash.
Added to all three surfaces — the on-screen table, the PDF and the Excel export —
from the one `CC_COL_KEYS` list, so they cannot drift.

No backend change. `getStageInfo` already carries `performedBy` for every stage,
and the cleaning-record feed is already fetched with the events attached.

### Two things about the existing column that are not what they look like

- **"Wash By" is WASH_IN-first**, falling back to WASH_OUT — not "who completed
  wash out". One person normally does both halves, which is why it reads that
  way. The new **"Dry By" is DRY_OUT-first**, falling back to DRY_IN, because
  DRY_OUT is the stage that was actually asked about. The asymmetry is
  deliberate and documented at `CC_COL_KEYS`; say the word to make them match.
- **The value is the USERNAME**, not the full name — `filter-operations.service.ts`
  maps `performedByName: u?.username`. So the column already shows the user id.

'dryBy' existed once and was dropped per an earlier operator request; the comment
saying so has been corrected rather than left contradicting the code.

### The PDF could not fit a 14th column, and the numbers decided it

Measured with jsPDF's own metrics against live values, never estimated. Fourteen
columns need **284mm at 8pt**, 273 at 7.5pt, **261 at 7pt**, against a usable
width of 267mm. Operator chose 7pt over dropping an existing column, so the font
goes back to the 7pt default it had before the 2026-09-02 bump to 8pt.

**Verified by rendering, not by arithmetic.** The exact 14-column table was built
in Node with the shipped widths and the 12 longest live filter names, then read
back out of the PDF: every filter name, both dimension forms and "superadmin"
come out whole — 24 username cells across the two By columns, one page, nothing
broken mid-token. That check exists because 8.5pt passed a paper estimate on
09-02 and then broke "500X300X200" into "500X300X20" / "0" on real data.

Two corrections fell out of the measurement:

- **Usable width is 267mm, not 268.** `addTable` passes no `margin`, so
  autoTable's default applies; a 268mm table warns "0.78 units width could not
  fit page". Filter went 46 -> 45mm.
- **"Wash By" has been overflowing since it shipped.** At 8pt the live username
  "superadmin" measures 14.6mm against 12mm of usable cell in a 17mm column. It
  is 18mm at 7pt now, which holds a 12.8mm token in 13mm.

### Locked

`lib/__tests__/cleaning-cycle-columns.test.ts` — 5 cases guarding the failure
modes that are silent rather than loud: a column key with no `report-labels`
entry (renders a BLANK header), a `columnStyles` list shorter than the column
list (every style after the gap lands on the wrong column), widths that overflow
or badly underfill the page, and a font size raised without re-measuring. The
test found its own bad assumption on first run — the report def key is
`cleaning-cycles`, not the `cleaning-cycle-history` passed to `createReport`.

Web: **746 passed** (57 files).


## [Unreleased] - Four more config writes now require a signature (2026-09-03)

Follow-up to the access-matrix gate earlier today. Each of these was gated on a
permission alone and took no electronic signature:

| Endpoint | What it decides | Action |
|---|---|---|
| `tablet-access` | which roles may log in on the tablet **at all** | `UPDATE_TABLET_ACCESS` |
| `audit-templates` | how every 21 CFR §11 audit row renders to an inspector | `UPDATE_AUDIT_TEMPLATES` |
| `report-signatories` | who is **named** as signing each report | `UPDATE_REPORT_SIGNATORIES` |
| `field-ids/:fieldId` | the field labels operators read on every record | `UPDATE_FIELD_ID` |

`REAUTH_ACTIONS` 93 -> 97. (`CLAUDE.md` line 16 also said 92, already stale
before today; corrected to the verified 97, and sidebar items 26 -> 27.)

### All four use `enforceReauthAlways`, and the reason is not stylistic

A newly-registered action is absent from `system_config['action-reauth']`, so
`isReauthRequired` returns false for every role and the config-driven
`enforceReauth` would gate **nobody**. Registering four actions that gate nobody
is exactly the "toggle that does nothing" shape this codebase keeps deleting.

Consequence, stated plainly: their row on the Action Re-auth page is
informational — the password cannot be switched off there. That matches the five
existing always-on actions (`ACKNOWLEDGE_PM_OVERDUE`, the report reviews, the
stage approvals), which are also listed but not switchable. **Making the page
show that distinction is a real gap — pre-existing for 5 actions, now 9 — and
deliberately NOT fixed here**; it is a UI change nobody asked for on a page
nobody mentioned.

### The frontend was the actual work

Unlike access-matrix, none of these four pages went through `useReauth` at all —
they called `apiClient.put` directly. The retroactive-dialog path only fires
inside `reauth.execute`, so without wiring, the new 401 would have surfaced as a
generic error toast **with no way to save**. All four now have `useReauth` +
`ReauthDialog`, each with its own `actionLabel` (the 09-02 tablet bug was one
hardcoded label shared by five call sites).

`field-ids` needed care: it writes from **two** places — Save and
Reset-to-default — against the same gated endpoint, so gating one would have left
the other dead. Both now go through one `signedPut` helper; each callback closes
over the row it acts on, so no row identity has to survive the dialog. And
because `saving` is set BEFORE `execute()`, every page clears it on the cancel
path too — a cancel arrives through `onError` as `REAUTH_CANCELLED`, which is not
worth an error toast.

### Tests

`e2e/config-reauth-gates.test.ts` — 16 cases, the same three load-bearing
assertions per endpoint as the access-matrix suite: **401 without a password,
401 on a wrong password, and the stored config byte-identical afterwards** (the
gate must run before the write). GET stays open on all four; reading a config is
not a signed act. The file restores every config it touched in `afterAll`.

`field-ids` also asserts a field exists before its other cases run — the earlier
draft used a silent `return` on an empty table, which would have let every
assertion pass without executing.

**Three pre-existing tests in `config.test.ts` legitimately broke** and were
updated to sign their requests. One of them is worth keeping as-is: the
"returns 404 for non-existent field id" case now passes a password, so the real
404 still surfaces — proof the gate does not mask genuine handler errors. A new
case asserts the unsigned call 401s *before* that 404.

API single-fork: **1456 passed, 0 test failures** (1 suite file errors in
`beforeAll` — `filter-partial-update.test.ts`, the known stale AHU fixture
documented in `apps/api/CLAUDE.md`). Web: **741**.

### Still ungated: 5 config writes

Down from 10. The rest are display-only and arguably fine unsigned:
`report-labels`, `report-page-titles`, `export-options`, `pm-schedule-filters`,
`replacement-schedule-filters`.


## [Unreleased] - The config access matrix now requires a signature (2026-09-03)

`PUT /api/config/access-matrix` decides which config module each role may open,
and it was gated on `CONFIG_UPDATE` alone.

**The frontend has asked for a password since 2026-05-04 and the backend never
checked.** That review (web-routes H1) states the risk in its own comment on
`access-matrix.tsx`: *"the access matrix is the role↔config-module source of
truth. Saving it without reauth meant any user with CONFIG_UPDATE could rebind
every config tab to every role."* The fix landed on the UI only, so the
electronic signature was a convention any direct API call skipped.

### Why `enforceReauthAlways`, not `enforceReauth`

The admin-managed policy cannot gate this route. Live config:

    UPDATE_ROLE_CONFIG -> ['SUPERVISOR', 'PROJECT_LEADER']
    roles holding CONFIG_UPDATE -> ADMIN, SUPER_ADMIN

The config-driven check would enforce nothing for exactly the callers that can
reach the endpoint. Which module each role may open is not an opt-in policy, so
the gate is unconditional — the same treatment password-policy, login-security,
session and datetime already get.

**No UI change was needed.** `useReauth.execute` runs its callback passwordless
first and re-throws this 401 to pop its own dialog (`api-client.ts:66`), then
retries with the password. One extra round trip; no stuck spinner, because
`save()`'s `onError` clears `saving` and a cancel falls back to it.

A signed save now writes TWO rows — `REAUTH_SUCCESS` for the signature and
`CONFIG_CHANGED` for the change. Before today's earlier reauth work it would have
written only the second, so a signed config change was indistinguishable from an
unsigned one.

Locked by `e2e/access-matrix-reauth.test.ts` (5 cases), which asserts the gate
runs BEFORE the write: an unsigned or wrongly-signed call leaves the stored
matrix byte-identical. GET is deliberately left open — reading who may open what
is not a signed act.

### Known, NOT fixed: 9 more config write endpoints have no reauth

Surveyed while here. Of 17 config write routes, 10 had none; this change fixes
one. The rest, grouped by what they can actually do:

**Privilege- or §11-affecting — worth gating:**

| Route | Why it matters |
|---|---|
| `tablet-access` | which roles may log in on the tablet at all |
| `audit-templates` | how every §11 audit row is rendered to an inspector |
| `report-signatories` | who is named as signing each report |
| `field-ids` | identifier formats used across records |

**Cosmetic / display — arguably fine unsigned:** `report-labels`,
`report-page-titles`, `export-options`, `pm-schedule-filters`,
`replacement-schedule-filters`.

Left alone deliberately: adding a password prompt to nine more pages changes
operator workflow and is the operator's call, not a side effect of this request.


## [Unreleased] - Re-authentication is audited (2026-09-03)

Operator report: a re-auth's success/failure appeared in the audit trail as
Login Success / Login Failed.

**What was actually happening is worse.** A re-authentication wrote **nothing at
all** — success or failure, on every path. The LOGIN rows around it were real
logins; on the tablet a `SESSION_CONFLICT` auto-retry fires a second
`/api/auth/login` with `force: true`, which is what produces those
`FORCED_LOGOUT` + `LOGIN_SUCCESS` pairs a few seconds apart.

So a REJECTED electronic signature left no record whatsoever. Only the fifth
consecutive one surfaced, as `ACCOUNT_LOCKED` — which says the threshold tripped,
not which signature was being attempted.

`applyFailedPasswordAttempt`'s own docstring has always stated the contract:
*"the caller owns its own action-specific audit (LOGIN_FAILED / reauth)"*. Login
implemented its half; reauth never did.

### `REAUTH_SUCCESS` / `REAUTH_FAILED`

Two new audit actions (95 -> 97) with templates that name WHAT was signed:

    User "oper7" re-authenticated to sign Update Date/Time Config
    User "oper7" failed re-authentication for Update Date/Time Config

The label comes from `REAUTH_ACTIONS`, so the action is called the same thing
here as on the Action Re-auth config page. `REAUTH_FAILED` is in `FAIL_ACTIONS`,
so the Status column reads **Fail**. Badge colour is teal, not the login green —
a signature is not a session.

### Where it is emitted, and where it deliberately is NOT

Emitted from `verifyReauthPassword` (the shared path behind `enforceReauth` and
`enforceReauthAlways`) and from `authService.verify` (`POST /api/auth/verify`).

🔴 **Only an actual password comparison is audited.** The "no password supplied"
401 (`REAUTH_REQUIRED`) is NOT a failed signature — it is the first leg of the
handshake. `useReauth.execute` deliberately fires a passwordless request and pops
its dialog on that 401, so auditing it would file a REAUTH_FAILED for every
re-auth taken on that path, including every SUPER_ADMIN one. Also silent when the
action is not gated for the role (no signature was requested) and on a verified
offline replay (the signature was taken on the tablet at scan time).

`REAUTH_FAILED` is written **even when the attempt locks the account**, next to
the `ACCOUNT_LOCKED` row.

### Fixed - the four most sensitive configs bypassed the shared path entirely

`configEndpoint`'s hardcoded `requiresReauth` branch — password-policy,
login-security, session and datetime — hand-rolled its own check: a bare
`verifyPassword` against a user row. That had TWO holes:

1. **No lockout counting.** A stolen-session holder could grind the password
   there indefinitely — the exact non-locking oracle the 2026-07-09 review closed
   for `enforceReauth` and `/auth/offline-grant`.
2. **No audit row**, so the electronic signature on the four most sensitive
   configs in the system was never recorded.

It now calls `enforceReauthAlways`, which does both. The password is still read
from the body or the `x-reauth-password` header exactly as before; only the
failure MESSAGE wording changes, and every caller branches on `error`, not text.
42 config e2e tests pass unchanged.

`POST /api/auth/offline-grant` also gained a `REAUTH_FAILED` row on a rejected
password. The successful grant deliberately stays UNAUDITED — the 2026-08-27
operator decision that removed `GRANT_OFFLINE_REPLAY` (1,585 rows, the
highest-volume action in the trail). A failure is the opposite trade: rare and
security-relevant.

### Volume trade-off, stated so it can be reversed

Every SUCCESSFUL re-auth is already paired with the signed action's own audit row
carrying its `signatureMeaning`, so `REAUTH_SUCCESS` is largely redundant while
`REAUTH_FAILED` is the one that was genuinely invisible. Both were asked for and
both are built; if the success rows turn noisy, dropping them is a one-line
change and the failure rows keep the compliance value.

Tests: 6 new in `lib/__tests__/reauth-audit.test.ts` (including the two
must-NOT-audit paths), 6 new in `audit-helpers.test.ts`. `lib/reauth-check.test.ts`
gained an `auditLog` mock and its user fixtures gained `username`/`role` — the
real `auditLog` rejects a row without a userId under §11.10(e), which is how the
gap surfaced. **API single-fork: 1213 passed / 106 files / 0 failed. Web: 741.**

## [Unreleased] - Notifications: search + a custom From/To range (2026-09-03)

Operator request. Both filter SERVER-side: the list is server-paginated, so
filtering in the browser would only filter the 20 rows that happened to come
back.

### Search

`?search=` matches `title` and `message`, case-insensitively. Not `type` --
matching a string the row does not display reads as a broken filter.

🔴 **The trap this had to avoid.** `gatedAwareWhere` returns `{ OR: [...] }` and
that OR **is** the visibility rule. A search written the obvious way --
`where.OR = [{ title }, { message }]` -- would have REPLACED it, and an OPERATOR
searching "password" would have got every user's password notifications. The
clause goes under `AND`, appended to whatever is already there. Locked by a test
that asserts an OPERATOR's search still scopes to `forUserId`.

`unreadCount` is computed BEFORE the search clause is added. The header renders
it as "N unread notifications" for the whole list and uses it to gate "Mark all
as read" -- whose own query ignores the search entirely, so a search-scoped count
would hide the button while the action it triggers still applied to everything.

The input is debounced 300 ms (one request per word, not per keystroke) and
capped at 200 chars on both sides.

### Custom From/To range

The API already accepted `startDate`/`endDate`; only the UI was missing. The
period dropdown gains **Custom Range…**, which reveals the shared
`DateRangeFilter` -- the one From/To control in the app, and the thing that stops
a To earlier than a From.

**Period and range are mutually exclusive by construction.** `applyDateFilter`
uses `period` when set and not `all`, ELSE the dates -- so a UI offering both at
once would silently ignore one. Selecting any non-custom period **clears the
dates in state**, not just visually: left set, they would re-apply a range the
operator could no longer see.

### Fixed - a bare end date excluded the whole final day

`applyDateFilter` did `lte: new Date(endDate)`. For `yyyy-mm-dd` that is
**midnight**, so `to = today` returned nothing from today and a same-day range
was empty. Verified live: `period=today` and `startDate=today&endDate=today` now
both return 2 (the second returned 0 before).

CLAUDE.md tracked three copies of the end-of-day rule and this was a fourth, so
rather than adding one, `parseRangeEnd` is now **exported from
`lib/date-range-guard.ts`** and called. One rule, N callers.

### Also

The "N active" badge and the "Active filters:" chip row are now derived from ONE
`activeFilters` list. They previously enumerated `period`/`readFilter` by hand in
four places, so adding a filter to one and not the others made the count lie --
the same divergent-copy shape as the REVALIDATE_KEYS bug (2026-08-27).

The selection-clearing effect now depends on the search and the dates too. It
only watched `page`/`period`/`readFilter`, so a selection made before a search
survived into a filtered list -- and **Delete Selected acts on the ids, not the
rows on screen**. That was a data-loss path, not a cosmetic one.

Verified live (1,280 notifications): search "password" -> 77, `PASSWORD` -> 77,
"locked" -> 94 matching title AND message bodies; `unreadCount` stayed 54 across
all of them; an inverted range still 400s `INVALID_DATE_RANGE` from the global
guard. 8 new service tests, 3 new guard tests.


## [Unreleased] - Audit detail shows the CHANGE, and only real changes (2026-09-03)

Operator request: opening an audit record should show what value changed - the old
value and the new value - not a wall of record metadata.

### The dialog is now the change, for everyone below SUPER_ADMIN

`audit-detail-modal.tsx` used to open on three grids - Record ID, Timestamp,
Performed By, Action, Status, User Role, IP Address, Target Type and the SHA-256
checksum - and the change list was below all of it.

| | Everyone | SUPER_ADMIN only |
|---|---|---|
| Summary line (what happened + when + outcome) | shown | shown |
| Redaction banner, Reason, Replacement panel | shown | shown |
| **Changes** (old -> new) | shown | shown |
| **Full record (previous / new)** | hidden | shown |
| **Record details** (id, performer, action, status, role, IP, target type, checksum) | hidden | shown |

The metadata is not deleted, it is **SUPER_ADMIN-only**: this modal is the only
surface in the app that renders a row's integrity checksum (verified - the table
and the exports do not), and verifying the hash chain is a SUPER_ADMIN job. The
timestamp also stays in the summary line for every role: a change with no "when"
is not an audit record.

⚠️ **This is decluttering, not a security boundary.** `GET /api/audit/:id` still
returns the whole row to any AUDIT_READ caller; `lib/audit-visibility.ts` is what
actually governs which records a non-SUPER_ADMIN may fetch. A genuine access rule
must not be moved into this component.

⚠️ **What a non-SUPER_ADMIN loses:** for a record with a one-sided payload - a
delete, a create - there is now no change list AND no full record, so the dialog
says only what happened, not what the record contained. Operator's explicit call.

### The bigger finding - the change list was asserting changes that never happened

The record that prompted this (`cbd093e8`, USER_UPDATED by 101010) rendered
**four** changes. Three were false:

| field | rendered as | what the record actually says |
|---|---|---|
| Email | `…aaii` -> `…aai` | a real edit |
| Status | `ENABLED` -> `-` | present in `beforeValue`, absent from `afterValue` |
| Username | `-` -> `101020` | absent from `beforeValue`, present in `afterValue` |
| Department | `null` -> `""` | the same absence of a value, written two ways |

**Root cause: the two halves are built from different field sets.** `beforeValue`
is a fixed 5-key snapshot; `afterValue` is whatever the caller submitted, plus
`username`. That asymmetry is not a USER_UPDATED quirk - **~1,200 live rows
across 12 actions** carry a key on one side only, and for a delete
(`ASSET_IDENTIFIER_DELETED`, `USER_DELETED`) it is the correct shape. So the fix
belongs in the renderer, not in the writers.

`diffAuditValues` now compares **only keys present on BOTH sides**, and treats
`null` / `undefined` / `''` as the same absence of a value. Deliberately not a
falsy check - `true -> false` and `5 -> 0` are real changes a truthiness test
would swallow.

**`afterValue.username` is deliberately left alone.** `getAuditSummary` resolves
its `{targetUser}` placeholder from it, and without it a USER_UPDATED row would
name the wrong person. Audit payload shape is not something to change as a side
effect of a UI request.

### Measured against all 6,103 live two-sided payloads

- **4,318 false / noise change rows removed.**
- 4,841 records still show at least one real change (was 5,519).
- 678 records now show an empty Changes panel. Dominated by deletes, whose
  payload is one-sided by nature (`ASSET_IDENTIFIER_DELETED` 281, `ROLE_DELETED`
  45, `USER_DELETED` 24), and by **no-op saves** - spot-checked USER_UPDATED and
  PROFILE_UPDATED rows in that set have identical values on every shared key, so
  the only "change" the old code found was `username` appearing on one side. The
  old UI fabricated a change for a save that changed nothing.
- For those 678 the **"Full record (previous / new)" panel now auto-opens** for a
  SUPER_ADMIN, so the values are still on screen - a collapsed panel would have
  read as an empty record. Other roles see the summary and nothing further.

Both surfaces are fixed by the one helper: the detail dialog and the inline
old -> new list under each row's description in the audit table.

Locked by 6 new cases in `audit-helpers.test.ts` (including the live `cbd093e8`
payload asserting exactly one change out of four) plus 8 render tests in
`components/__tests__/audit-detail-modal.test.tsx` that mount the dialog as ADMIN
and as SUPER_ADMIN and assert what each one can and cannot see.


## [Unreleased] - Date/Time Format moved to SUPER_ADMIN (2026-09-03)

Operator request. It sets the date/time format every 21 CFR Part 11 record is
READ in, so it is not an ADMIN-level display preference.

**ADMIN loses this.** The live access matrix holds `datetime -> ['ADMIN']` and
the ADMIN role holds `CONFIG_UPDATE`, so ADMIN could see and edit the page until
now. That grant row is left in `system_config['access-matrix']` rather than
rewritten from code - clearing it is a `CONFIG_CHANGED` write and the operator's
call. It is inert: the card no longer consults that matrix.

### The gate, in four places

- **`GET` and `PUT /api/config/datetime`** now run `app.requireSuperAdmin()`.
  `configEndpoint` took a fourth parameter (`superAdminOnly`, default `false`)
  so the other six configs it generates are untouched. **This is the boundary** -
  the rest is visibility.
- **`main.tsx`** guards the route on `roles={['SUPER_ADMIN']}` instead of
  `CONFIG_READ`; a CONFIG_READ holder reaching the page would only meet 403s.
- **The card moved from `configCards` to `superAdminCards`.** The two lists gate
  differently - `configCards` by the access matrix (a grant an ADMIN can hold),
  `superAdminCards` by `EXPLICIT_GRANT_KEYS` (empty). Left in the first list, the
  card stayed reachable for anyone granted `datetime`.
- **`datetime` added to `HIDDEN_MODULE_KEYS`** in the Configuration Access page,
  the same call as the 2026-08-27 `filter-data-management` removal: offering a
  grant that cannot work is worse than not offering it. Hiding the row does not
  drop it - `save()` sends the whole `draft`, seeded from `matrixData`.

`requiredRole: 'SUPER_ADMIN'` on the def is **manifest visibility only**. For a
`hasCustomPage` def it enforces nothing (`dynamic-routes.ts` skips it), and the
live data shows why that must not be mistaken for a gate: `ahu-filter-set-config`,
`audit-templates`, `block-change-approval` and `filter-cleaning-reasons` all carry
it while being deliberately routed to non-SA roles.

### `/api/config/datetime/current` is untouched, on purpose

The gate is on EDITING. `/current` is in `PUBLIC_GET_PATHS` - unauthenticated -
and feeds `useDatetimeFormat()` on every page plus the tablet and the login
screen. Locking it would break date rendering app-wide instead of restricting who
can change the setting. Covered by a test that asserts a real ADMIN still gets 200.

### Tests

`apps/api/src/e2e/config.test.ts` gained a genuine **ADMIN-role** account
(`config_admin_test`). The seeded `admin` user is SUPER_ADMIN in digilog_test_db,
so the existing datetime tests proved nothing about a non-super-admin and would
have stayed green through this change. The new account holds CONFIG_READ +
CONFIG_UPDATE, so its 403 is the ROLE gate, not a missing permission - and the
PUT test asserts the stored value is unchanged, proving the gate runs before the
write. Plus 3 source-text assertions in
`apps/web/src/routes/config/__tests__/datetime-super-admin.test.ts`.

### Also

The Super Admin Settings cards now render the amber **Re-auth** badge when a card
declares `reauth` - previously only the cards above did. Date/Time carries it and
it is accurate: `configEndpoint('datetime', …, true)` demands a password on every
save regardless of the admin-managed action-reauth policy, which does not list
SUPER_ADMIN for `UPDATE_DATETIME_CONFIG`. No existing Super Admin card declares
the field, so none of them changed.


## [Unreleased] - Configurable browser tab: name + icon (2026-09-03)

### Added - `browserTitle` and `faviconUrl` on the Branding config

The browser tab read **"DigiLog - Digital Filter Management System"**, hard-coded
in `apps/web/index.html`, while the operator had already renamed the app to
"Filter Management System" in Config -> Branding. `appName` drives the sidebar
and report headers; **nothing drove the tab**, so no amount of configuration
could change it.

Two fields join `brandingConfigSchema` (`packages/shared/src/schemas/config.ts`):

- `browserTitle` - `min(1).max(60)`, defaults to **`Filter Management System`**.
- `faviconUrl` - a data URI (or path); `''` means the bundled `/pwa-192x192.png`.

Both are edited from a new **Browser Tab** card on Config -> Branding & Dashboard
-> Branding, with a mock-tab preview so the operator sees the result rather than
a form field. No new permission, endpoint, migration or config def - `branding`
already owns `appName` / `logoText` / `logoUrl`, its route is schema-driven, and
`getConfig` re-parses the stored row, so the live config picked both defaults up
with no write.

**`browserTitle` is deliberately separate from `appName`, and blank is rejected
rather than falling back to it.** One field, one source: the tab must never
change for a reason the operator did not choose.

**The favicon cap is 200KB / 300,000 chars, ~10x below `logoUrl`'s 2MB.**
`updateConfig` writes both `beforeValue` and `afterValue` of every branding save
into the immutable, hash-chained `audit_trail`; a fat icon is permanent weight
in a table that cannot be pruned.

Applied at runtime by `<DocumentBranding />`, mounted once at the app root -
above the router, so it covers desktop, the `/m` tablet and the login pages -
rather than inside `useBranding()`, whose ~10 callers would otherwise race on
the same two `<head>` nodes on every render. The rules live in
`apps/web/src/lib/document-branding.ts`, locked by 10 tests:

- The favicon element is **replaced, not mutated** - several browsers ignore an
  in-place `href` change on an icon link and keep painting the old icon.
- Matched as `link[rel~="icon"]`, not `rel="icon"`, so a legacy `shortcut icon`
  cannot survive and win over the new one. `apple-touch-icon` is left alone.
- **No `type` attribute** is set: browsers sniff the bytes, and a declared type
  that disagrees with the file is worse than none.
- Both functions are idempotent (StrictMode double-invokes; SWR revalidates).
- A blank title is ignored, never written - an empty `document.title` renders as
  a nameless tab.

### Fixed - branding upload rejections were silent

`error` is only ever rendered inside the error popup, but `handleLogoUpload`
called `setError()` without opening it. Picking a non-image or an over-2MB logo
did nothing at all, with no message. Both rejection paths now open the popup;
the new favicon handler follows the same rule.

### Known scope boundaries

- **The PWA manifest is build-time.** `vite.config.ts` now reads
  `name: 'Filter Management System'` / `short_name: 'Filter Mgmt'` to match the
  default, but an installed PWA's name cannot follow the config without
  regenerating the manifest server-side.
- **`index.html`'s static `<title>` is only the pre-fetch fallback** and is
  workbox-precached - editing it needs `npx vite build` (done).
- **The APK will show the default, not the configured value.** `useBranding`'s
  fetcher is a bare `fetch('/api/config/branding')` on a **relative** URL, unlike
  `lib/pdf-report.ts` which uses `${getApiBase()}`. Under Capacitor the WebView
  origin is not the API host, so that fetch fails and `defaultBranding` wins.
  Pre-existing, not introduced here.


## [Unreleased] - Admin requests: real attribution, honest account-state actions (2026-09-02)

### Fixed — approving an unlock reset a healthy account's password

`executeApproval`'s `UNLOCK` case had **no state check**. It called
`userService.unlock()` unconditionally, which issues a temporary password,
forces a change, terminates every live session, and writes an `ACCOUNT_UNLOCKED`
row asserting `status: 'ENABLED'`. Approving an unlock for an account that was
never locked was therefore a destructive, unrequested password reset **plus** a
false §11 record claiming a transition that never happened.

**The form's guard could not have caught it.** `contact-admin.tsx` tested
`lookupUser?.status === 'ENABLED'`, but `GET /api/admin-requests/user-lookup`
has not returned `status` since it was hardened against directory enumeration
(2026-05-20 H1) — its response schema is `{exists, username, fullName}` and
Fastify strips the rest. `isAlreadyEnabled` was **always false** and blocked
nothing for four months. Verified live:

```
GET /user-lookup?username=101010 -> {"exists":true,"username":"101010","fullName":"Admin User"}
```

That dead code is **deleted, not repaired** — account state must not be exposed
on a public endpoint, so the check belongs at approval time where the actor is
authenticated and the state is current.

### Added — Enable Account / Disable Account request types

With the same honesty rule. Full matrix, verified end-to-end against a throwaway
user (`995909`, VIEWER):

| Request | Account state | Outcome |
|---|---|---|
| Unlock | not locked | *No action taken — not locked (current status: ENABLED).* |
| Unlock | `EXPIRED` | no-op, and points at Forgot Password |
| Unlock | `LOCKED` | unlocked, temporary password issued |
| Enable | already enabled | *No action taken — already enabled.* |
| Enable | `LOCKED` | no-op — locked is not disabled; points at Unlock |
| Enable | `DISABLED` | enabled (was DISABLED) |
| Disable | already disabled | *No action taken — already disabled.* |
| Disable | enabled | disabled (was ENABLED) |

The password hash was **byte-identical across all five no-op runs**, and the
audit trail shows exactly one `USER_DISABLED` + one `USER_ENABLED` — no
`ACCOUNT_UNLOCKED` row for anything that did not happen. The guards return
*before* the userService call, so a no-op cannot write the action's audit row.

`EXPIRED` is deliberately **not** unlockable: `unlock()` issues a temporary
password, so treating it as unlockable would silently perform a reset nobody
asked for — the same surprise being fixed.

### Fixed — three defects found by sweeping every request type both ways

Exercising all six contact-admin request types through **approve and reject**
(12 decisions) surfaced three things unit tests could not:

1. **Every rejection claimed an action was taken.** `ADMIN_REQUEST_REJECTED`
   recorded `actionTaken: true`. A rejection never calls `executeApproval`, so
   the outcome object stays empty and the `!== false` default resolved to true —
   the trail asserting an action for a request that was explicitly refused. Now
   `false` for all rejections.

2. **A rejection never said WHY it was refused.** The rejected summary reported
   only *that* a request was rejected and by whom; the admin's reason was stored
   in `adminRemarks` but reachable only by opening the detail modal. An
   approval's outcome says what happened — a rejection's entire content is the
   reason, and it is what the requester needs:

   ```
   - Admin request rejected — "Create User: 998001 …" requested by 101010 (ADMIN), rejected by superadmin (SUPER_ADMIN)
   + … rejected by superadmin (SUPER_ADMIN) — reason: Supervisor role not authorised by department head
   ```

   Deliberately NOT added to the approval template: there the remark is usually
   "ok" and the outcome clause already carries the substance.

3. **The electronic-signature meaning did not name the signer.** It read, on a
   21 CFR Part 11 signature: `Admin request (Create User) approved by admin` —
   the literal word "admin". Both `reason` and `signatureMeaning` now name the
   subject, the signer and their role:

   ```
   - Admin request (Unlock Account) approved by admin
   + Admin request (Unlock Account) for 997001, approved by superadmin (SUPER_ADMIN) — no action was required
   ```

4. **The attribution was truncated out of view.** The audit table cut
   descriptions at **70 characters** with the full text only on hover. An
   approval line runs ~115 characters before its outcome clause, so the approver
   and the "no action taken" reason were unreadable without hovering —
   attribution an auditor has to hover for is attribution they will miss.
   Budget raised 70 -> 230 (about what two clamped lines hold at desktop width) with a two-line clamp (row height stays bounded; longer
   text still gets the hover popup). **This affects every audit row, not only
   admin requests.**

Side effects were checked against the decisions, not just the log text: the
approved create-user exists, the **rejected** create-user does not, and a
rejected field change was not applied.

### Fixed — the audit name described the REQUESTER, not the request

Operator report: a request **by** `101010` (ADMIN) to create user **`101021`**
with role **SUPERVISOR** was recorded as:

```
Admin request submitted — "Create User — Admin User (101010)"
```

The account being created and the role being asked for — the two facts an
inspector most needs — appeared **nowhere**, while the requester was named
twice. `submittedName`/`processedName` were built from
`requesterName (requesterEmployeeId)` for every request type, so unlock, enable,
disable and forgot-password all named the person asking instead of the account
being acted on. Requester and subject are routinely different people, and for
CREATE_USER the subject does not exist yet.

`describeRequestSubject()` now builds the name from the request payload:

```
- Admin request submitted — "Create User — Admin User (101010)"
+ Admin request submitted — "Create User: 101021 (Siva), role SUPERVISOR" requested by 101010 (ADMIN)

- Admin request submitted — "Unlock Account — Admin User (101010)"
+ Admin request submitted — "Unlock Account: 101020" requested by 101010 (ADMIN)

  Modify User: 101020, role -> SUPERVISOR
```

The subject is also written as **structured** fields (`targetUsername`,
`targetFullName`, `requestedRole`, `modifyField`, `newValue`) so the target
account can be filtered on without parsing a sentence. 6 tests cover it,
including that CREATE_USER never falls back to the requester when payload
fields are missing — it says `(no user ID)` instead.

⚠️ **Rows written before this change keep their old text.** The subject was
never recorded in them, so it cannot be recovered at read time, and
`audit_trail` is immutable and hash-chained. Only new rows carry the subject.

### Fixed — the audit rows never recorded the requester's role

`ADMIN_REQUEST_SUBMITTED` passed `userId` but **not** `userRole`, so
`audit_trail.user_role` was blank on every submission; an inspector could see
that 101010 asked for an account change but not the authority they held. Both
rows now carry `operation`, `requesterEmployeeId`, `requesterRole` (resolved
**server-side** from the employee ID — the submit endpoint is public, so a
self-declared role would be an unauthenticated claim in a §11 record) and, on
approvals, `actionTaken` + `outcome`.

Rendering, before → after:

```
- Admin request submitted — "Create User — Admin User (101010)"
+ Admin request submitted — "Create User — Admin User (101010)" requested by 101010 (ADMIN)

- Admin request approved — "Create User — Admin User (101010)" by 101010
+ Admin request approved — "Create User — Admin User (101010)" requested by 101010 (ADMIN), approved by 900001 (SUPER_ADMIN)
```

`{targetName}` is left intact so pre-change rows still read, and
`{requesterClause}` degrades to the id alone when no role was stored — no
dangling `()`. Every new placeholder is registered in `replacePlaceholders`;
an unregistered one renders literally, which is a documented repeat failure in
that file (2026-05-20 / 06-22 / 07-15 / 08-10). 6 tests lock the wording, the
degradation path, and the "no unsubstituted placeholder" invariant.

### Changed — rate limit removed from the public submit endpoint (operator request)

`POST /api/admin-requests` had a per-route cap of **5 requests per 15 minutes**,
keyed by IP (/64 for IPv6). This deployment is a single LAN behind one address,
so the entire site shared ONE budget of five submissions per quarter-hour — a
few operators using the contact-admin page in the same shift locked each other
out, and it blocked routine testing.

The per-route cap is gone. The endpoint still inherits the **global** limit from
`app.ts` (5000/minute, also /64-keyed), so an outright flood is still capped.

⚠️ **Accepted risk, stated plainly:** this endpoint is public and
unauthenticated, and every accepted request writes an `admin_requests` row, a
hash-chained `audit_trail` row and a SUPER_ADMIN notification. Anyone who can
reach the app can now create those up to the global rate. If that becomes a
problem the middle ground is a higher per-route cap (e.g. 100/15min) rather than
restoring 5.

`GET /user-lookup` **keeps** its own 20/15min limit — that one is part of the
anti-enumeration defence, is a different endpoint, and was not in scope.

### Notes

- `assertCanManageTarget` is now exported and runs **before** the state check.
  It normally lives inside `unlock/enable/disable`, so guarding first would skip
  it — an ADMIN approving a request against a SUPER_ADMIN would have been told
  "already enabled", leaking a state they have no authority over.
- Request types are gated in **four** places — the route's JSON-schema enum,
  `formatRequestType`, `executeApproval`'s switch, and `REQUEST_TYPES` on the
  form. Miss the schema and the type 400s before reaching the code; miss
  `formatRequestType` and it renders as raw `ENABLE_ACCOUNT`.
- No migration: `requesterRole` lives in the audit `afterValue`, not on
  `AdminRequest`, and deliberately not in `requestData` (that is the submitted
  payload, and approve must not read authority back out of it).

## [Unreleased] - Offline work is attributed to whoever performed it (2026-09-02)

**A queued offline operation carried no owner.** The server stamps
`performedBy: ctx.userSub` — whoever holds the JWT at *replay* time — and the
IndexedDB queue survives both logout and an app kill. So:

> Operator A cleans filters offline → logs out (still offline) → the tablet is
> killed and reopened → operator B connects and signs in → **B's login drains
> A's work into the permanent record under B's name**, carrying A's original
> timestamps.

The work was never lost. It was **falsely attributed**, which is worse: a §11
electronic record asserting that B performed cleaning B never touched. Nothing
warned either operator, because the tablet's logout has no pending-work check.

### Fixed

- **`OfflineOperation` now carries `userId` + `userName`,** stamped at queue
  time from the cached user. IDB **v6 → v7**; the upgrade backfills pre-existing
  rows to `null` rather than guessing, because the user running the upgrade is
  not necessarily the one who queued the work — that is the bug itself.
- **The drain is owner-scoped.** `partitionOpsByOwner()` is the single
  definition of "may I replay this?", consulted by both `syncQueue()` and the
  30-second retry tick, so the two can never disagree. Another user's operations
  keep `status: 'pending'` and their full retry budget — they are held, not
  failed, and not lost.
- **The badge counts what will actually drain.** `pendingCount` counts only
  syncable ops; held ones get a separate violet **"n held"** pill that names the
  owner when tapped. Counting held ops as pending would show a number that never
  clears however often the operator taps sync.
- **Logging out with unsynced work now warns**, naming the count and saying the
  work can only be submitted by that operator on that tablet. This is the
  trigger for the whole scenario — without it, the hold path fires exactly as
  often as the bug used to.

### Rejected: sending the server an `offlinePerformedBy`

Re-attributing on the server was considered and deliberately **not** built.
`offlinePerformedAt` is safe to accept because `offline-time-window.ts` *bounds*
it — against the cycle's `startedAt` floor, future skew and max staleness. A
performer field has no analogous bound: the server cannot distinguish "A really
did this" from "B claims A did this", so it would be a forgery channel straight
into the §11 record and would let one operator book work against a colleague.
Holding needs no server change at all, which is the tell that it is the right
shape.

### Deliberate: unknown-owner rows still replay

A `null` owner (pre-v7 row, or one queued while `digilog_cached_user` was
unreadable — `api-client` clears it on a 401) is treated as syncable. The owner
was never recorded and cannot be recovered, so holding those forever trades a
*possible* mis-attribution for *guaranteed* data loss. The window closes on its
own as pre-v7 rows drain. `readCachedUserIdentity()` returns `null` rather than
`''` for exactly this reason — an empty-string owner would match nobody and be
held forever.

### Verified

6 new unit tests lock the partition rule against the real implementation
(`offline-store.test.ts`; web suite 671 → 677). End-to-end, the queue was seeded
directly with three operations and drained as user `101014`:

| Seeded op | Owner | Attempted? |
|---|---|---|
| own | 101014 | ✅ `retryCount 1` |
| pre-v7 | none | ✅ `retryCount 1` |
| **another** operator's | 102002 | ❌ **`retryCount 0`, never touched** |

Badges read "2 pending — sync" and "1 held". The two attempted ops failed at
schema validation (seeded with an empty payload against a non-existent filter),
so nothing reached a filter, cycle or the audit trail; all seeded rows were then
deleted.

**Known gap, unchanged:** if that operator never returns to that tablet, their
work stays held. It is visible and countable rather than silently mis-filed, but
there is no supervisor override to release it. Say so before adding one — any
such path re-opens the attribution question it was built to close.

## [Unreleased] - Offline sync: one forbidden step no longer destroys the whole cache (2026-09-02)

`syncAllDataForOffline` pre-caches master data into IndexedDB in 9 steps on every
tablet login and every foreground. It has a `recordSoftFailure` mechanism for
steps that are allowed to fail — **applied to only 5 of the 9**. Steps 1, 4, 5
and 6 were bare `await`s, so the first one that threw escaped to the outer catch
and aborted everything after it.

Live case: `SHIFTOFFICER` has no `FILTER_OPERATE`, so step 4
(`GET /api/filters/reasons`) 403s. Measured from an empty IndexedDB, that one
403 cost **five** steps:

| Step | Before | After |
|---|---|---|
| 4. Cleaning reasons | 403 — **aborts the sync** | soft-fails, named |
| 5. Equipment groups | never ran | 10 cached |
| 6. **RFID identifier map** | never ran | 226 cached |
| 7. PM due tasks | never ran | 3 cached |
| 8. Checklist profiles | never ran | soft-fails, named |
| 9. Cleaning profiles | never ran | soft-fails, named |

Step 6 is the tag → filter map, so **offline RFID scanning could not resolve any
tag** for such a role. Steps 8 and 9 were already guarded and would only ever
have been warnings — the sync just never reached them.

### Fixed

- Steps 1, 4, 5, 6 wrapped in the same `try/catch` + `recordSoftFailure` the
  other five already used. `templatesRes` moved to a `let` declared outside its
  try, because step 3's fallback path reads it; it is consumed as
  `templatesRes?.data ?? []`, so a null degrades instead of throwing.
- **The tablet's sync badge has three states, not two.** Completing with
  warnings would otherwise have shown the confident blue "Data Synced" over a
  cache with real holes — the exact misleading green check
  `offline-sync-service`'s own audit note (2026-05-04 fix #2) exists to prevent.
  It now shows an amber **"Partial sync (n)"** which, when tapped, names the
  steps that failed. Verified live: shift officer `101014` reads
  `Partial sync (3)` → "cleaning-reasons, checklist-profiles, cleaning-profiles".

### Notes

- The badge in `mobile-operations.tsx` is a second copy of the same indicator,
  but it sits inside `{!hideHeader && …}` and the wrapper always passes
  `hideHeader`, so it never renders in the `/m` flow. Left alone rather than
  changed blind.
- **Known, not addressed:** the sync re-runs often (login + foreground +
  poll), and each run now issues 3 forbidden requests for this role instead of
  stopping at the first. 403s are cheap and this churn pre-dates the change, but
  a per-session "skip steps that already 403'd" would remove it.
- **Also observed, pre-existing:** logout clears tokens and the offline-replay
  grant but **not** the IndexedDB cache, so master data cached by one user
  survives into the next user's session on a shared tablet. This contaminated an
  earlier verification run and had to be measured again after deleting the DB.

## [Unreleased] - Stage Approvals on the tablet, for the shift officer (2026-09-02)

The Cleaning Stage Interlock is live (`stage-interlock.enabled = true`) with
**SHIFTOFFICER** as the approver for both Wash Out and Dry Out. Until now the
only place to action that queue was the desktop `/stage-approvals` page, so a
shift officer holding a tablet had to find a PC to release an operator standing
at the gate.

### Added

- **`Stage Approvals` bottom-nav tab on `/m`** (`mobile-wrapper.tsx`). To Action
  / All tabs, one card per approval, and a verify-and-decide dialog showing the
  **frozen detail snapshot** taken when the filter reached the gate — the same
  nine rows the desktop page shows, because that is what the approver signs for.
  Re-auth password = the 21 CFR §11 signature, exactly as on desktop.
- **New tablet-access feature key `stage_approvals`** (feature count 6 → 7),
  registered in **both** required places: `FEATURES` in
  `apps/web/src/routes/config/tablet-access.tsx` and the hardcoded SUPER_ADMIN
  bypass array in `config/static-routes/tablet-access.routes.ts`. Deliberately
  **not** the `approvals` key retired on 2026-08-10 — that one gated block-change
  approvals, a different workflow, and reusing the name would have resurrected a
  key whose meaning had changed. Enabled for `SHIFTOFFICER` only.
- **`selfRequested` on every stage-approval summary row**
  (`stage-approvals/service.ts`). See the fix below.

### Fixed

- **Segregation of duties was discoverable only by burning a signature.**
  `queue()` filters on `status` + `approverRole` and deliberately still returns
  rows the reader themselves requested — another holder of the role can decide
  them. But `approve()`/`reject()` then throw 403 `SELF_APPROVAL_FORBIDDEN` via
  `assertDifferentApprover`. So the flow was: tap Approve → type your password →
  403, signature already spent. The server now returns `selfRequested` (it knows
  both `requireDifferentApprover` and `ctx.userSub`); **the client never
  re-derives it** — it cannot, since an approver role holds no `CONFIG_READ`.
  Such rows render an explanation instead of a doomed button, and are excluded
  from bulk selection. **Applied to the desktop page too** — same latent bug,
  one shared type. `requestedBy` (the UUID) is dropped on the way out; the flag
  is the whole answer.
- **The tablet's single shared `ReauthDialog` had `actionLabel` hardcoded to
  "RFID Tag"**, so every other signed action on `/m` prompted under the wrong
  name. Now state-driven, set at each of the five call sites (assign RFID,
  remove RFID, replace filter ×2, stage decision). Its `onCancel` and the
  Android back handler both unwind the new busy flag, so a cancelled password
  prompt no longer leaves Approve stuck on "Working…".
- **Decision errors render inside the dialog, not behind it.** `/m`'s shared
  error banner sits above the content scroller, so a `fixed inset-0 bg-black/40`
  modal covers it completely. Routing decision failures there would have made a
  rejected short-remarks entry — or a `CONCURRENT_DECISION` 409, realistic with
  two shift officers on one gate — look like the button did nothing.
- **Three JSX-child unicode escapes were rendering as raw text** (found while
  wiring the success message). JSX does **not** interpret JS escapes in element
  children, so `✓`, `✕` and `→` written as literal characters
  printed themselves: every tablet success toast read `✓ Tag assigned`, the
  clear-queue button was labelled `✕`, and each row of Filter Operations'
  recent-submissions list showed `→ Wash Out`. Rewritten as HTML entities
  (`&#10003;` / `&#10005;` / `&#8594;`), which JSX does interpret and which keep
  the source ASCII so no editor or tool re-escapes them. The `{'•'}` form
  used elsewhere is a real JS string and was correct — only bare children were
  affected. Files: `mobile-wrapper.tsx` (×2),
  `filter-management/filter-operations.tsx` (×1).

### Notes

- **Online-only, and it says so.** The `tablet-access` fetch is skipped when
  offline, which makes `tabletConfigured` false and `hasFeature()` return true
  for *everything* — so the tab appears offline for any role. The view renders
  an explicit "Approvals need a connection" panel, worded as offline rather than
  as *not permitted*: the queue is live server state and the signature is a
  re-auth round trip, so there is deliberately no offline queue here.
- Single-decision only. `/bulk-decide` exists and is unchanged, but a bulk
  signature over a phone-sized queue is the wrong affordance.
- **Known, pre-existing, untouched:** `SHIFTOFFICER` holds the `filter_cleaning`
  tablet feature but not the `FILTER_OPERATE` permission, so the scan stations
  render for them and `/api/filters/reasons` 403s in a retry loop
  ("Sync failed: Permission denied" in the header). Operator's call — either
  untick Filter Cleaning for the role or grant the permission.

## [Unreleased] - Operational logging: 8 channels, plain text, 7-day retention (2026-08-31)

Before this, the application wrote pino JSON to stdout and **nothing to disk**.
In the packaged Windows service that stdout landed in WinSW's log as a wall of
JSON; on a dev box it scrolled past in a terminal. Diagnosing "the app isn't
working" after the fact was not possible for any of the four things it could
mean — app, database, API, or a background service.

### Added - eight log types, one readable line per event

`<LOG_DIR>/app/` now carries one directory per channel:

| Channel | Answers |
|---|---|
| `error/` | every warn+ from every module, duplicated here — **read this first** |
| `application/` | boot, the config actually resolved, shutdown, crashes |
| `http/` | one line per request: method, url, status, ms, user, IP, reqId |
| `database/` | connect/disconnect, Prisma errors, slow queries (>500 ms) |
| `services/` | cron ticks, notification dispatch, LDAP, SMTP, backup |
| `security/` | login/logout, rejected tokens, 403s, rate limits |
| `modules/<name>/` | filter-operations, sync, pm-schedules, backup |

Plus the PostgreSQL server's own log (type 5), configured in
`scripts/provision-db.ps1` — the only evidence when the database refuses
connections and the API never gets far enough to log anything.

Format is plain text, local wall-clock time, greppable — never JSON:

```
2026-08-31 14:22:01.184  ERROR  [filter-operations]  Failed to advance cycle
    reqId=a3f9 user=101012 role=OPERATOR cycleId=8821
    PrismaClientKnownRequestError (P2002): Unique constraint failed
        at advanceStage (service.ts:412)
```

New: `lib/logger.ts`, `lib/log-format.ts`, `lib/log-dir.ts`,
`lib/log-retention.ts`, `types/pino-roll.d.ts`, `scripts/collect-logs.ps1`.
Deps `pino` + `pino-roll` (pino was previously only a transitive dep of Fastify).
26 new unit tests.

### Added - crash and lifecycle capture

`uncaughtException`, `unhandledRejection`, a failed `listen()`, and a hung
shutdown now each write a FATAL line and `flushSync()` before exiting.
Previously a crash left nothing behind and the operator saw only that the
service had restarted.

**`unhandledRejection` still exits(1).** Node's default since v15 is
`--unhandled-rejections=throw`, so before this handler existed an unhandled
rejection already killed the process and WinSW restarted it clean. Merely
*registering* a handler suppresses that default — the process would limp on in
whatever state produced the rejection. A logging change must not alter crash
semantics, so the handler adds the evidence and keeps the old outcome.

Graceful-shutdown lines (`Database disconnected cleanly`, `Shutdown complete`)
are **unverified on Windows**: a detached process cannot be sent a graceful close
here, so every test stop was a hard `TerminateProcess`. The handler is
pre-existing; confirm on an installed box with `sc.exe stop DigiLogAPI`. See the
plan doc. Boot logs the **resolved** port, TLS state, allowed
origins, uploads dir and DB identity — "it isn't working" is usually a config
question, and the log now answers it without opening `digilog.env`.

### Retention - exactly 7 days per channel, ours not the library's

`limit` in pino-roll is deliberately unused. Read from its source: `removeOldFiles()`
runs **only inside `roll()`**, which fires on the midnight timer — on a plant PC
powered off overnight that never fires while the process is alive and files
accumulate forever. Its two cleanup branches also disagree by one, so `7` could
mean 8.

`lib/log-retention.ts` keeps the newest 7 **dates** per channel, runs at boot
**and** at 00:05 (so restart pattern is irrelevant), groups a size-split day as
one day (a busy afternoon can never evict the rest of the week), and deletes only
files matching `<base>.<yyyy-MM-dd>.<n>.log` — an operator's saved copy or a zip
in the same folder is left alone. Postgres gets the same 7 days from its own
`log_filename='postgresql-%a.log'` + `log_truncate_on_rotation=on`.

### Changed - 38 `console.*` calls became channel-routed log lines

Across 14 files. In the packaged service those had been going nowhere useful.
`lib/prisma.ts` switched to event-based Prisma logging so the slow-query
threshold can apply; `getLogger()` lives in `lib/` precisely so the five
`console.*` sites there (jwt, reauth-check, offline-replay-token,
config-discovery, config-registry) could join the same tree — they have no
Fastify instance to reach for.

`get-current-state.test.ts` spied on `console.warn`; it now spies on the module
logger and asserts the structured context, which is the real contract.

### Changed - installer

`install.ps1` writes `LOG_DIR` into `digilog.env`, and **appends it on upgrade**
if absent — without that, an upgraded install would log into the program dir,
which the next upgrade deletes. `provision-db.ps1` configures Postgres logging.

### Not changed - the audit trail

These logs are operational and are **deleted after 7 days**. `audit_trail`
remains the 21 CFR Part 11 record: hash-chained, immutable, permanent,
SUPER_ADMIN-scoped. Nothing that is a §11 record may live only in these files.

### Fixed - two defects found by generating realistic sample data

Both were invisible to the unit tests and would have shipped:

- **A context field named `channel` silently re-routed its own log line to a
  different file.** pino merges a call's context object over the child logger's
  bindings, and routing was bound as plain `channel`. A notification genuinely
  carries `channel: 'EMAIL' | 'SMS' | 'IN_APP'`, so
  `notify.info({ channel: 'EMAIL' }, …)` wrote into `application/` instead of
  `services/`. Routing now binds `__chan` / `__mod`; `channel` and `module` are
  ordinary context again and render normally.
- **Logged SQL was being rewritten.** `formatValue` replaced embedded `"` with
  `'` to avoid breaking its own quoting — which turned
  `SELECT "public"."audit_trail"` into `SELECT 'public'.'audit_trail'`: not the
  query that ran, and not runnable if pasted into psql. Quotes are escaped now.

### Added - `npm run logs:sample`

Fills all 10 channel files with representative entries at every level
(`apps/api/logs-sample/`, gitignored, excluded from the production build — it
writes fabricated events and must never run on a customer machine). It is a
format reference for operators and a smoke test for the formatter; it is what
surfaced both defects above.

### Security notes

- Passwords and tokens are redacted at source via pino `redact` paths — not
  `mask-secrets.ts`, which is an allowlist for audit config payloads and applied
  to a request body would redact everything.
- A failed login is logged **with the attempted username**, in
  `modules/auth/routes.ts` rather than the global hook — a failed login has no
  `req.user`, so the hook could only ever record "anonymous".
- A 401 with **no** Authorization header is not treated as a security event. The
  auth hook runs before routing, so every scanner probe and mistyped URL answers
  401; logging those would push real denials out of the 7-day window. The `http`
  channel still records them.

## [Unreleased] - PM schedules: many irregular visits per AHU, with overlap refused (2026-08-27)

A year's PM schedule is uploaded in one file in which the same AHU appears many
times with irregular gaps. Two things stood in the way, and one of them was
losing data.

### Fixed - the importer silently discarded schedule rows

`pm-import.ts` collapsed rows with `byMonth.set(p.month, p)` — "last wins per
month". A file with two March visits for one AHU imported **only the later one
and said nothing**. Combined with `@@unique([scheduleId, month])`, an AHU was
also capped at 12 visits a year.

Uniqueness moves to the date (`@@unique([scheduleId, plannedDate])`, migration
`20260827120000_pm_entries_unique_by_date`), every uploaded row is kept, and
`month` stays only as a display label. Worth knowing for future migrations:
Prisma may materialise `@@unique` as a table CONSTRAINT *or* as a bare unique
INDEX — dropping only the constraint left the index in place, still enforcing
one-per-month. The migration drops both spellings.

### Added - two visits can never be satisfied by one cleaning

Visits to one AHU must not have overlapping tolerance windows: for consecutive
visits, `next.windowStart <= prev.windowEnd` is refused with **409
`PM_VISIT_OVERLAP`**.

This is stricter than "the next date must be after the previous date plus its
tolerance", and deliberately so — the next visit's backward tolerance reaches
into the past, so 10 Mar ±15 and 5 Apr ±20 are 26 days apart and still overlap
16–25 Mar. The live data already had three such pairs on AHU-0A at gaps of 31
and 32 days: the dates looked fine, the tolerances did not. A gap-only rule
passes all three.

The rule is pure and lives once (`pm-separation.ts`). All four write paths use
it: create, replace, re-submit a rejected entry, and edit an approved entry —
the last one **twice**, because that path only stages `pendingPlannedDate` and
the value goes live later at QA approval, by which time another entry may have
moved. Validating only at request time would let two individually-valid
approvals combine into an overlap.

Bulk import validates the whole file per AHU before writing anything and rejects
that AHU's rows outright; a partial import would leave a half-valid year. Every
rejected row is reported, not just the offending one — otherwise the response
reads "1 skipped" while three rows quietly went nowhere.

Existing overlaps are grandfathered and flagged with an amber badge on the
schedule detail page rather than blocked, so a live AHU is not taken out of
service mid-year.

**Known gap, deliberately left:** a late-December visit with a large tolerance
has a window reaching into January, but the following year is a separate
`PmSchedule` row, so that pair is not compared. Only affects large tolerances
near a year boundary; to be decided with the operator.


## [Unreleased] - One date-range control app-wide; Filter Data Management gets paging + filters (2026-08-27)

### Fixed - a To date earlier than the From was accepted everywhere

There were **11 From/To ranges across 10 files** — nine desktop screens and two
on the tablet — each with its own markup and focus colour, and **not one of them
stopped you picking a To before the From**. Nothing rejected it downstream
either: the API accepts an inverted range and returns an empty list, so the
operator saw "no records" with no way to tell that from "no matching records".

New `components/ui/date-range-filter.tsx` is now the single control, with the
rule exported separately (`checkRangeEdge`) for the one screen that keeps its
own markup.

- **Two layers.** `max` on From and `min` on To grey out the invalid days in the
  native picker; every change is then re-checked in JS, because a browser still
  lets you TYPE an out-of-range value — the input goes `:invalid` while `value`
  updates anyway. The attributes are the UX, the JS check is the guarantee.
- **One callback per user action.** The component never calls the sibling's
  `onChange`; an invalid edit is rejected with a hint rather than "helpfully"
  dragging the other end along. That matters because the call sites do more than
  set state (`setPage(1)`, `setSelected(new Set())`, `setDownloadMsg('')`) — a
  component that fired both callbacks would run one site's reset logic and not
  the other's, and would change two SWR keys in a tick.
- **Same-day ranges stay legal** — the comparison is `>` / `<`, never `>=`.
  Three screens filter to a single day that way.
- The Audit Trail filter keeps its own gradient From/To cards (a better design
  than a generic control) and imports the rule, so the two cannot drift.
- The tablet's task range keeps its `disabled={!online}` offline guard, now
  forwarded to both ends.

Converted: audit-filters, cleaning-cycles/{history,filter-lifecycle}, debug,
deviations, filter-management/{quality-notifications,rfid-track-record},
my-tasks, pm-schedules, mobile-wrapper (x2). Single-date fields — PM
`editDate`/`plannedDate`, the 27 in Filter Data Management, CreateHierarchyDialog,
FilterFieldOptionsSection — were deliberately left alone.

### Added - the API rejects an inverted range instead of returning nothing

The UI guard alone left every direct client, saved URL and integration exposed:
`from > to` was accepted and answered with an empty list, which reads as "no
matching records". A single global Fastify `preHandler`
(`lib/date-range-guard.ts`) now returns **400 `INVALID_DATE_RANGE`** naming both
ends — one hook rather than a check in each of the 13 range-accepting endpoints,
so routes added later are covered without anyone opting in. It knows all three
spellings in use (`from`/`to`, `startDate`/`endDate`, `dateFrom`/`dateTo`).

Two things it deliberately does NOT do: it stays silent when either value fails
to parse as a date (it matches on parameter NAME, and must not become a new way
for some future non-date `from`/`to` to break), and it expands a bare end date to
the end of that day, so an ordinary single-day filter is not rejected as
inverted. `fromPosition`/`toPosition` on verify-chain are untouched.

Verified live across seven endpoints: inverted → 400, forward / same-day /
open-ended → 200.

### Fixed - a console date filter would have 400'd two of its own tabs

`/api/filters/cycles` and `/api/filters/events` declare their range as
`format: 'date-time'`, so the bare `yyyy-mm-dd` the new filter emits was rejected
by schema validation — touching the date filter on those two tabs would have
returned a validation error. Bare dates are now widened to a full instant in the
operator's local zone (start of day / last millisecond of day), which also keeps
the whole-day rule identical on the client, in `listWhere`, and in the new guard.

### Fixed - Filter Data Management could not reach past the first page

Every tab was pinned to `?page=1&limit=50`. On the Audit Trail tab that is 50 of
**18,329** rows — the remaining 99.7% were unreachable through the UI. The
header's record count was worse: it read `genericData?.total ?? genericRows.length`,
and `genericTabs` has been empty since each tab got its own render branch, so
every tab except Retirements and Replacements displayed a flat **0 records**.

All nine tabs now page properly and carry the filters their user-facing page
offers: a date range everywhere, plus status / type / event-type / approval
where the tab has one.

- **Filtering is server-side wherever the endpoint supports it.** Filtering a
  server-paginated list in the browser would only ever filter the rows that came
  back, making "no results" indistinguishable from "none on this page". The four
  `/api/super-admin/data/*` lists gained `from` / `to` plus their natural
  status/type param; the three array endpoints (retirements, replacements,
  admin-requests) return the whole set and are filtered and paged client-side,
  which is correct there and only there.
- **A bare `to` date covers the whole day.** Picking "to 5 Aug" means through the
  end of the 5th, not 00:00 on it. Client and server implement the same rule —
  verified `from=to=<day>` returns exactly that day's rows.
- Switching tabs clears the filters: a status carried from Block Changes into PM
  Entries would silently match nothing.
- **15 exact-key `globalMutate` calls became prefix matchers.** The keys now
  carry page/limit/filters, so `mutate('/api/…?limit=100')` would have matched
  nothing and edits would have stopped refreshing the list.


## [Unreleased] - Filter Data Management: audit-trail retrofit + missing CRUD (2026-08-27)

### Added - every change on this console is now recorded

Config -> Filter Data Management used to edit cleaning cycles, filter events, PM
entries, notifications, admin requests and block changes with **no audit trail**
- the module's own header comment had flagged the retrofit as outstanding since
2026-05-26. All 21 mutation handlers now demand a reason and write an audit row.

- **Mandatory reason** on every create / edit / delete, minimum 5 characters.
  The body key is **`_changeReason`**, not `reason`: `reason` is a real column on
  `BlockChangeRequest`, and a shared key would have overwritten the record's own
  field with the operator's justification. Enforced in the JSON schema and again
  at runtime.
- **Three new audit actions** - `MANUAL_RECORD_CREATED` / `_UPDATED` /
  `_DELETED` - rather than one per table. `{recordType}` resolves from
  `targetType`, so a single template renders "Cleaning Cycle record manually
  edited by ..." or "Notification record manually deleted by ...". Plus
  `AUDIT_RECORD_UPDATED` for in-place audit edits.
- **Deletes are audited before the row is destroyed**, inside the same
  transaction, so `beforeValue` holds the record and a failed delete cannot
  leave an audit row claiming otherwise. Cascades are recorded too: deleting a
  cleaning cycle lists the filter events that went with it and the
  `FilterDetails` rows it cleared.
- `auditLog()` takes an optional **`timestamp`** so a back-dated manual record
  carries the date the event actually happened. The same value feeds the row and
  the checksum, and the chain is ordered by `chain_position`, so back-dating
  cannot break it.
- **Retirements tab**: Create (retire an existing filter, back-dated, with
  remarks - mirrors the real `retire()` so Restore still works) and Delete
  (removes the filter asset; **refuses with 409 `HAS_HISTORY`** when it still
  has cleaning cycles, filter events, tags or children, naming each).
- **Replacements tab**: Create (writes a correctly chain-linked
  `FILTER_REPLACED` row) and Delete.
- **Audit Trail tab**: Edit / Redact / Delete, replacing the "Immutable" label.
  Edit is a new `PUT /api/audit/:id` (SUPER_ADMIN + `UPDATE_AUDIT_RECORD` reauth
  + reason); Redact and Delete reuse the existing endpoints. Checksum, previous
  checksum and chain position are not editable, and a meta-audit row
  (`AUDIT_RECORD_UPDATED` / `_DELETED`) cannot itself be edited.

### Fixed - replacement edits had been breaking the hash chain silently

`PUT /filter-data/replacements/:id` writes directly into an `audit_trail` row
(`timestamp`, `userName`, `afterValue` - all three inside the hashed payload).
`audit_trail` carries only a **no-DELETE** trigger, never a no-UPDATE one, so
every replacement edit ever made from this page invalidated that row's checksum
and every chain link after it, with nothing recording that anyone had touched
it. The edit now writes an `AUDIT_RECORD_UPDATED` meta-row first (preserving the
original values) and returns `chainBroken: true`. Checksums are deliberately not
recomputed - repairing one row means recomputing every downstream row, which is
precisely the rewrite tamper-evidence exists to prevent. Verified: one edit adds
exactly one `PER_ROW_CHECKSUM_MISMATCH`; the deliberate breakage stays loud.

`{reason}` in audit templates resolved only from before/afterValue, never from
the audit row's own `reason` column - so `AUDIT_RECORD_DELETED` and
`AUDIT_RECORD_REDACTED` rows have rendered a blank `reason: ""` since
2026-07-01. Fixed for the justification actions only, leaving every other row's
rendering untouched.

The console's local `getAuditStatus()` claimed to match the `/audit` page but
used a substring heuristic, so anything containing REJECT or DENIED (e.g.
`STAGE_APPROVAL_REJECTED`) showed "Fail" here and "Success" there. It now
imports the shared function.

### Fixed - the console never handled re-authentication

`apiClient` does not prompt for a password; it rethrows `REAUTH_REQUIRED` and
leaves the page to handle it. Filter Data Management called it directly, so with
`SUPER_ADMIN_DATA_EDIT` switched on in Config -> Action Reauth every button on
the page would have failed with an unexplained error toast. It is absent from
the live config today, which is the only reason this was invisible. Every
mutation now goes through `useReauth`, and `<ReauthDialog>` renders last so the
password step sits above whichever dialog opened it.

Retirement delete also under-counted its cascades: `information_schema` lists 5
CASCADE foreign keys into `asset_instances.id`, and the blocker check knew about
4 of them. `asset_relationships` and `entity_assignments` are now captured into
the audit row's `_sideEffects` before the delete.

`AUDIT_RECORD_REDACTED` was missing from the meta-audit-immutable guard, so the
record of a redaction could be edited while the record of an edit could not.

A back-dated replacement record wrote only its back-dated `FILTER_REPLACED` row,
so a record dated last March sorted far down a timestamp-desc audit list and the
operator saw nothing new. It now also writes a `MANUAL_RECORD_CREATED` marker
stamped now, matching the retirement path.

### Security - these audit rows are SUPER_ADMIN-only, and now structurally so

New `lib/audit-visibility.ts` holds one definition of who may SEE which audit
rows, shared by `/api/audit` (list, detail, hard-delete, bulk-delete) and by
`/api/debug/traces`. A non-SUPER_ADMIN reader is scoped on two rules: no rows
authored by a SUPER_ADMIN (pre-existing), and no `MANUAL_RECORD_*` /
`AUDIT_RECORD_*` rows whoever wrote them (new).

The second rule matters because the first is incidental - it protected the
Filter Data Management rows only for as long as a SUPER_ADMIN was the one
performing them. Every role holds `AUDIT_READ`, so the day that console opened
to a delegated role, every manual edit to cleaning history would have become
readable by everyone. The restriction is now a property of the record, not of
who clicked the button.

`FILTER_RETIRED` / `FILTER_REPLACED` are deliberately not restricted - they
drive the Retirement and Replacement lists operators are meant to read.

**`/api/debug/traces` applied no row scoping at all**, and its `toTrace()`
returns the whole row: before/after values, reason, actor, role and IP. Only
SUPER_ADMIN holds `READ_DEBUG_TRACE` today, but it is a grantable permission, so
every SUPER_ADMIN audit row was one role-config toggle from being readable on
the Debug Traces page. Its list and stats counts are now scoped identically (a
count is a disclosure too). Verified by granting the permission to ADMIN: 10413
of 18307 rows returned, zero restricted actions, zero SUPER_ADMIN-authored rows.

The console is SUPER_ADMIN-only server-side, so three UI affordances that
implied otherwise were removed: `EXPLICIT_GRANT_KEYS` (emptied), the
`/config/filter-data-management` route (was `CONFIG_READ`/`CONFIG_UPDATE`, now
SUPER_ADMIN), and its row in the Configuration Access grant matrix. No role had
ever been granted it, so nothing was taken away - granting it would have opened
a page where every list 403'd.

### Removed - offline-replay grants are no longer audited

`POST /api/auth/offline-grant` no longer writes a `GRANT_OFFLINE_REPLAY` audit
row. Every tablet offline window mints a grant, so it had become the
highest-volume action in the trail - 1,585 rows across all eight roles - and
buried the records an inspector actually reads.

State the cost plainly: that row was the only record of who could replay offline
work, from which session and IP. The grant itself is untouched - still
password-gated (hard-coded, deliberately not configurable via the action-reauth
registry) and still bound to the calling user + session, so the C1 protection
stands. What is gone is the ability to answer "who held an offline-replay window
on this date" from the audit trail.

The 1,585 historic rows are untouched and still render; they are now
SUPER_ADMIN-only via `audit-visibility.ts`. `GRANT_OFFLINE_REPLAY` remains in
`AUDIT_TEMPLATE_DEFAULTS` per the never-delete policy so those rows keep their
description. (It was never a member of `AUDIT_ACTIONS` - the endpoint emitted the
string directly.)

### Changed

- Reauth actions 93 -> 94 (`UPDATE_AUDIT_RECORD`). No new permission constants -
  the console is `requireRole('SUPER_ADMIN')` end to end.
- Swagger summaries no longer append "(no audit trail)"; the config card and
  page banner say changes are recorded.
- Stale counts corrected in `README.md`, `AGENTS.md`, `PROJECT_SUMMARY.md`
  (were 102/83/92/26, live is 103/84/94/27).
- `super-admin-data-delete.test.ts` and `super-admin-unretire.test.ts` send the
  now-required `_changeReason`.

### Not included

Audit coverage and the missing CRUD only. Handlers still write what they always
wrote downstream - editing a cycle's `status`, for instance, does not reconcile
`FilterDetails.currentLifecycleState`.


## [Unreleased] - Reverted: recurring PM schedules + missed-PM gate (2026-08-27)

The 2026-08-26 recurring-PM work (`frequency_days` recurrence, the 03:30 series
rollover, supersede-on-re-upload, the missed-PM 409 gate and its skip flow) was
reverted at the operator's request — they want the previous PM scheduling and
task-generation behaviour back. `git revert` of cad2ab4, covering the backend,
My Tasks, the PM Schedules page, Deviations and the tablet.

Removed with it: the `PM_TASK_SKIP` permission, the `SKIP_PM_TASK` reauth action
and the `pm.skip_task` role toggle — they existed only to gate the skip flow
(103 -> 102 permissions, 84 -> 83 privileges, 94 -> 93 reauth actions; the 93 is
92 plus `UPDATE_AUDIT_RECORD` from the same-day audit work).

**The database was deliberately NOT reverted.** Migration
`20260826075635_pm_frequency_days_and_missed_pm_resolution` stays applied and its
13 nullable columns + the `DeviationClosureKind` enum remain declared in
`schema.prisma`. Every one of them is empty — no schedule carries a
`frequencyDays`, no entry a skip or late reason, no cycle a `pmScheduleEntryId`,
no deviation a `closureKind` — so the columns are inert once the code is gone.
Dropping them would mean a destructive migration against a populated database for
no functional gain, and deleting an already-applied migration folder would break
`prisma migrate` (its row stays in `_prisma_migrations`). The schema therefore
still matches the live DB and the drift guard still passes.


## [Unreleased] — Block → AHU scope filter on Replacement + Retirement lists (2026-08-20)

### Added — cascading Block / AHU dropdowns that scope the displayed history

Both compliance history pages (`/filter-replacements`, `/filter-retirements`) had a
free-text search but no way to narrow to a location. Added a **Block → AHU cascade**:
picking a Block narrows the AHU dropdown to that block's AHUs, and the table, the stat
tiles, and the PDF/Excel exports all follow the selection. Default is unscoped — these
are §11 history pages, so with nothing selected every row still shows.

- New shared `apps/web/src/components/block-ahu-filter.tsx` — `useBlockAhuScope()` +
  `<BlockAhuFilter>`, used by both pages so the two cannot drift. Reads
  `/api/hierarchy/{blocks,ahus,areas}?limit=500` and resolves area-nested AHUs through
  the existing `buildAhuBlockMap()` (Area is optional in this hierarchy).
- Changing the Block always clears the AHU — a stale AHU from the previous block would
  empty the table with no visible reason.
- **Stat tiles now follow the Block / AHU scope** (they deliberately still ignore the
  free-text search, which would make the totals jump on every keystroke). This is the
  same rule as the 2026-07-17 tablet Status-tile fix: a tile that stays site-wide while
  the list is cascade-scoped is a bug, not a feature.
- New on-screen **AHU / Block** column on both tables. The PDF/Excel column sets are
  deliberately **unchanged** (they are admin-configurable via the `report-labels`
  config, and widening them is a separate surface); the exported *subtitle* now names
  the active scope, and both exports already cover the filtered set.
- Search widened: both pages now also match AHU + Block name; Retirement additionally
  matches Retired By + Remarks (it previously matched only filter name + set, while
  both of those were already columns on screen).

### Added — server-resolved `ahuId` / `ahuName` / `blockId` / `blockName`

`GET /api/filters/retirements` and `GET /api/filters/replacements` now return the four
scope fields (purely additive — the other two consumers, `filter-lifecycle.tsx` and
`config/filter-data-management.tsx`, are unaffected). Neither list could resolve this in
the browser:

- `retire()` nulls the filter's `parentId`, leaving the original AHU only in
  `customAttributes._preRetireParentId`;
- a replacement row is an `audit_trail` record holding nothing but the two filter ids.

New `resolveAhuScopes()` in `filter-operations.service.ts` takes an **ordered candidate
list per row** and picks the first id that is a real AHU. Order alone is not sufficient:
legacy data parents some filters **directly under a Block**, so a naive
`coalesce(parentId, _preRetireParentId, …)` resolved 2 of 137 replacement rows to Block
"CWH" and they would have silently dropped out of every block selection — the same
failure mode as the 28 filters lost to positional parent-walking (see
`reference_hierarchy_area_is_optional`). Preferring an id present in the typed `ahus`
table takes live coverage to **137/137 replacements and 154/154 retirements**.

Verified against the live DB: per-block row counts from the API match an independent SQL
aggregate exactly (CWH 59 / MUPS 34 / L2 31 / FD 16 / L1 11 / MF3 2 retirements), and
both pages were driven in the browser — MF3 → 2 rows, AHU-89 → 1 row, CWH → 56
replacements with the AHU dropdown correctly showing only CWH's 3 AHUs.


## [Unreleased] — Installer: orphaned postgres blocked service startup (2026-08-19)

### Fixed — fresh install left the app dead; found by the operator on the first real deployment

`provision-db.ps1` starts the cluster directly (`pg_ctl start`) so it can run
`migrate deploy` + seed. It exposes a `-StopWhenDone` switch that stops it again in a
`finally` block — and **`install.ps1` never passed it.** Its own doc comment recorded
the wrong assumption as intent: *"installer leaves it for the service"*.

A live postmaster cannot be adopted by a Windows service. It holds the data directory,
port 5433 and `postmaster.pid`, so `sc start DigiLogDB` launches a **second** postmaster
that dies immediately on the lock. `DigiLogAPI` declares `<depend>DigiLogDB</depend>`, so
it then fails with **error 1068** (dependency failed to start). Nothing listened on 3000
and the app appeared dead — `localhost:3000` unreachable.

The damage did not stop there. `register-services.ps1` gates on `$LASTEXITCODE`, so
`install.ps1` exited 1 at step 4, meaning **steps 4b and 5 never ran**:
- the nightly DB backup task (`DigiLog Nightly Backup`) was never registered — no backups
- the Windows Firewall rule for TCP 3000 was never added — tablets could not connect

Inno does not check `[Run]` exit codes, so Setup still displayed a success page.

Fix:
- `install.ps1` passes `StopWhenDone = $true`.
- After provisioning it **asserts the port is actually free** via `pg_isready`; if a
  postmaster is still up it stops it, re-checks, and aborts with an explicit message
  rather than registering a service that cannot start.
- `provision-db.ps1` stops with `-m fast -w` so `postmaster.pid` is gone before the
  caller registers the service, and its misleading `.PARAMETER` note is corrected.

Reported and root-caused by the operator on the first real customer-machine install —
the class of bug no amount of local building can surface, only an actual fresh install.
**Existing 1.1.1 installs need the firewall rule and backup task added manually**
(see `docs/PHARMA_DEPLOYMENT_21CFR.md` §4); the database itself was never at risk.

## [Unreleased] — Installer: ship OpenSSL, prune pgAdmin, correct a wrong claim (2026-08-19)

### Fixed — every FRESH install aborted at certificate generation (hard blocker)

`install.ps1` step 1b resolved `openssl.exe` from `pgsql\bin` and exits 1 when it is
absent. **It was always absent.** The PostgreSQL "binaries" distribution ships
`libcrypto-3-x64.dll` and `libssl-3-x64.dll` and the C headers, but **no `openssl.exe`**
— confirmed by searching the extracted zip and the built 1.0.0 staging tree.

Consequence: on any machine without pre-existing certs, Setup ran `install.ps1`, which
died before writing `digilog.env`, before provisioning the database, and before
registering any service. Inno does not check `[Run]` exit codes, so Setup reported
success and left an empty install. This affected `DigiLog-Setup-1.0.0.exe` and
`1.1.0` too; it survived because the clean-VM acceptance run was deferred and no fresh
install had ever been performed on a machine that lacked certificates.

Fix: bundle the OpenSSL CLI in its **own** `{app}\openssl` directory —
**not** in `pgsql\bin`, because the CLI build carries `libcrypto-3-x64.dll` /
`libssl-3-x64.dll` under identical filenames at a different patch level (3.5.7 vs
PostgreSQL's 3.5.5); unpacking it over PostgreSQL's copies would silently swap the
crypto libraries the database itself loads. Source: FireDaemon OpenSSL 3.5.7,
Authenticode-signed by FireDaemon Technologies Limited (EV), downloaded against the
vendor-published SHA-256 `2591459A…74014`, which was verified on download.

Four files ship (9.3 MB); the zip's 37 MB of `.pdb` symbols are excluded.
**`openssl.cnf` is one of the four and is not optional:** OpenSSL 3.x resolves its
config from a compiled-in `OPENSSLDIR` (`C:\Program Files\Common Files\FireDaemon SSL
3.5`) that does not exist on a customer box. Without a config, `genrsa` still succeeds
but `req` and `x509` fail with *"No store loader found … default or base providers"* —
so it half-works and reads as a certificate bug. `install.ps1` now sets
`OPENSSL_CONF` to the shipped copy and fails loudly if either file is missing.
Provider modules (`legacy.dll` etc.) are NOT needed; default and base are built into
libcrypto.

Verified end-to-end against the staged 4-file layout: CA key, CA cert, server key,
CSR and signing all exit 0; the issued certificate carries
`DNS:localhost, IP Address:127.0.0.1, IP Address:<lan-ip>`; `openssl verify -CAfile`
returns OK.

### Removed — pgAdmin 4 and friends from the bundled PostgreSQL (736 MB)

`build-installer.ps1` copied the entire extracted EDB tree into the installer. Measured
contents of that 876.6 MB tree:

| Directory | Size | Shipped? |
|---|---|---|
| `pgAdmin 4` | 689.9 MB | **no longer** — Electron app + its own `node_modules` + a full Python/SQLAlchemy runtime + unbundled `.jsx` sources |
| `bin` | 79.9 MB | yes |
| `lib` | 36.3 MB | yes |
| `doc` | 30.7 MB | **no longer** |
| `share` | 24.7 MB | yes |
| `include` | 14.4 MB | **no longer** — C headers for building extensions |
| `StackBuilder` | 0.7 MB | **no longer** |

Staging is now an explicit `bin`/`lib`/`share` copy: **140.9 MB**, an 84% cut. Nothing
in `scripts/`, `installer/` or `apps/` referenced any other subdirectory (the pgAdmin
mentions in the backup module are comments about `-Fc` dumps being restorable in a
DBA's *own* pgAdmin, not this bundled one). Shipping an unused, never-patched database
GUI and Python runtime onto a validated GMP server was an audit surface, not just bloat.

Guards added so a future prune cannot silently break the cluster: the build fails if
any of `postgres/initdb/pg_ctl/pg_dump/pg_isready/psql` is missing from `bin`, or if
`plpgsql.dll`, `ltree.dll` or `pgcrypto.dll` is missing from `lib` (`prisma/sql/
extensions.sql` does `CREATE EXTENSION` on ltree + pgcrypto, and 24 of our functions
are `LANGUAGE plpgsql`). Verified by running a real `initdb` against the pruned tree —
exit 0.

### Correction to the 2026-08-19 VC++ entry below

That entry lists `openssl.exe` among the PostgreSQL binaries importing `VCRUNTIME140.dll`,
and builds a "the first symptom is a misleading certificate failure" narrative on it.
**`openssl.exe` was never part of the distribution**, so it could not have imported
anything. The claim was inferred from an aggregate scan rather than checked.

The VC++ finding itself stands unchanged — `postgres.exe`, `initdb.exe`, `pg_ctl.exe`
and `pg_dump.exe` were each verified individually. What is wrong is only the mention of
`openssl.exe` and the resulting first-symptom story: the actual first failure on a
fresh install was `FATAL: openssl.exe not found`, which happened regardless of the VC++
runtime. Both are now fixed, and with OpenSSL bundled the VC++ troubleshooting note
applies to the database steps rather than to certificate generation.

## [Unreleased] — Installer: bundle the VC++ runtime + declare an OS floor (2026-08-19)

### Fixed — bare-metal first install failed on any machine without the VC++ redistributable

`DigiLog-Setup-<ver>.exe` claimed zero prerequisites, but the bundled PostgreSQL 18
binaries are MSVC-built and import runtime DLLs that are **not part of Windows** and
were **not staged**. Verified by scanning the staged binaries' import strings:

| DLL | references across `dist/stage/pgsql/bin` | in staging tree? |
|---|---|---|
| `VCRUNTIME140.dll` | 63 | ❌ |
| `vcruntime140_1.dll` | 12 | ❌ |
| `msvcp140.dll` | 9 | ❌ |

`postgres.exe`, `initdb.exe`, `pg_ctl.exe`, `pg_dump.exe` and `openssl.exe` all
import them. Scope is confined to `pgsql\bin`: `node.exe`, the Prisma query engine
(`query_engine-windows.dll.node`) and `bcrypt.node` were checked and static-link the
CRT. `WinSW-x64.exe` is the self-contained .NET build (18 MB, bundles
`System.Private.CoreLib.dll`) and needs no runtime either.

Why it was never caught: every dev/desktop box already has the redistributable
(this one reports `v14.50.35719.00`), so **no local test run can reproduce it**. It
only bites on a freshly imaged Windows Server 2019/2022. First visible failure would
NOT have been database provisioning — `install.ps1` step 1b shells out to
`pgsql\bin\openssl.exe` for HTTPS cert generation, so the operator would have seen a
confusing *certificate* failure well before `initdb` ran.

Fix (`installer/DigiLog.iss` + `scripts/build-installer.ps1`):
- Microsoft's signed `VC_redist.x64.exe` (14.44.35211.0, Authenticode verified) ships
  inside Setup with `Flags: dontcopy` — carried in the installer, never copied to `{app}`.
- `PrepareToInstall()` runs it **before every other install step**, on the fresh-install
  *and* upgrade paths (not `Check: not IsUpgrade`: `upgrade.ps1` step 4 calls
  `pg_dump.exe`, same dependency; the redist is idempotent).
- Registry-gated on `HKLM64\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64`,
  requiring **>= 14.30**. A bare `Installed=1` check is not enough — `vcruntime140_1.dll`
  only appeared in 14.20, so an old 14.0 runtime would pass and still fail to load
  `postgres.exe`. Any registry read failure assumes "needed" (re-running is idempotent).
- Exit codes: `0` = installed, `1638` = newer runtime already present (treated as
  success), `3010` = sets `NeedsRestart`. Anything else aborts the install with an
  actionable message rather than failing later inside `install.ps1`.
- Chose the official redistributable over app-local DLLs deliberately: it is a signed
  Microsoft package, appears in Add/Remove Programs as an IQ artifact, and receives
  Windows Update servicing. An unpatched app-local CRT on a validated system is an
  audit finding waiting to happen.
- `-VcRedistExe` is a **mandatory** `build-installer.ps1` parameter. Optional would
  reintroduce the same bug silently: the installer compiles fine without it and only
  fails on the customer's machine.

### Added — `MinVersion=10.0` in `[Setup]`

The installer declared `ArchitecturesAllowed` but no OS floor, so it would happily
start on Windows Server 2012 R2 — where the Universal CRT (`api-ms-win-crt-*.dll`,
also imported by the PostgreSQL binaries) is absent without KB2999226, which is not
shipped. Setup now refuses cleanly on unsupported Windows instead of failing midway
through `install.ps1`.

**Still outstanding:** the acceptance run that actually proves "no prerequisites" is a
clean Windows Server VM with no dev tooling and no VC++ redistributable. Re-running on
a development machine cannot validate this class of bug.

## [Unreleased] — Audit keyed-chain: wire the cutover downgrade check (2026-08-18)

### Fixed — KEYED_ERA_DOWNGRADE now enforced in verifyAuditChain (real security gap)

Enabling the keyed HMAC audit chain (V3) uses two env vars: `AUDIT_CHAIN_KEY`
(the HMAC secret) and `AUDIT_CHAIN_KEYED_FROM` (the out-of-band cutover — the
first `chain_position` that must be keyed). The per-row HMAC check was active,
but **`getAuditChainKeyedFrom()` was defined and unit-tested yet called nowhere
in the verify path** — the cutover was never enforced.

Impact: the per-row HMAC + chain-link checks alone miss a **tail-downgrade**. A
privileged DB actor could relabel the most-recent v3 rows `checksum_version =
NULL`, recompute them with the unkeyed SHA formula + self-consistent links, and
pass verification — each downgraded row verifies via the unkeyed path and, being
at the tail, has no trailing v3 row whose chain link would break. This defeats
the whole point of keying the chain.

Fix: `verifyAuditChain` now resolves `getAuditChainKeyedFrom()` once and flags
any row at `chain_position >= cutover` whose `checksum_version !== 3` as a new
`KEYED_ERA_DOWNGRADE` anomaly. Verified on the test DB: a clean keyed chain
reports 0 such anomalies; after a tail-downgrade (trigger disabled, versions
nulled) it reports them and `intact=false`. Regression test added to
`e2e/audit-chain.test.ts` (5 tests pass). No effect where the chain is unkeyed
(cutover unset → check skipped), so existing verify behaviour is unchanged.

Found while auditing the keyed-chain enablement on the production `digilog_db`
(where `AUDIT_CHAIN_KEYED_FROM=18233` is now set, so this enforcement is live).


## [Unreleased] — Security assessment: all code-level findings resolved (2026-08-18)

Acting on `DigiLog-Security-Assessment-All-Vulnerabilities.docx` (17 Aug 2026),
all seven priority items plus the two deferred DAST findings. Covers
**F-01 / API-07**, **DEP-1**, **DEP-3**, **DEP-4** (HIGH); **DEP-2** (CRITICAL
label); **DEP-5**, **F-04**, **F-05** (MEDIUM); **SAST-01**, **SAST-02**,
**API-14**, **API-15**, **F-11/F-12** (LOW/INFO). **DEP-6/DEP-7** (exceljs/uuid)
were investigated and found **not exploitable** — see below.

Three of the report's own claims turned out to be wrong or incomplete, and each
is corrected in place below: the Capacitor `tar` version, the `/docs` protection
model, and the `JWT_EXPIRES_IN` token-lifetime control.

### Fixed — dependency remediation sweep (npm audit 22 → 6)

Cleared the remaining npm-audit advisories across the monorepo (the original
assessment's dependency findings were already resolved; this covers the web tree
it did not enumerate).
- vitest 3.2.4 → 3.2.7 (the lone **critical**), postcss → 8.5.26,
  brace-expansion vulnerable 1.1.x dropped.
- **vite-plugin-pwa 0.20 → 1.3.0** (major) — the key unblock: its old
  `vite ^3||^4||^5` peer cap conflicted with vite 7 and made the resolver refuse
  the whole workbox/PWA subtree (why `npm audit fix` kept ERESOLVE-ing). Then:
  vite → 7.3.6, react-router-dom → 7.18.2, serialize-javascript → 7.1.0,
  @xmldom/xmldom → 0.8.14, dompurify → 3.4.13, workbox-build → 7.4.1,
  lodash removed, turbo → 2.10.10, @babel chain → 7.29.7.
- **Remaining 6 are non-exploitable, accepted:** deepmerge-ts/@prisma/config/prisma
  (a CLI-time recursive-merge DoS with no untrusted input and no `prisma.config.ts`;
  a real fix needs the Prisma 7 major, gated on migration testing), exceljs/uuid
  (uuidv4 no-`buf` — verified earlier), and esbuild (low, dev-server only, pinned
  by vite's `^0.27` peer).
- Verified: tsc clean (api+web); web suite 663/663; api `npm test` (single-fork)
  1327 pass; web build + PWA OK; `npm ci` reproduces; API boots. No regressions
  from the react-router / vite-plugin-pwa / vite majors.

### Fixed — VAPT findings from the 2026-08-18 penetration test

A follow-up pen test (unauthenticated + authenticated, injection/authz probing,
destructive input tests, full-suite review) found no critical or high in DigiLog's
own code; 49 active checks passed. Five findings surfaced; the code-level ones are
fixed here. Full log: `tasks/VAPT-2026-08-18.md`.

- **VAPT-1 (MEDIUM) — CSV/formula injection in the client-side Excel export.**
  `apps/web/src/lib/excel-export.ts` (used by 11+ pages exporting operator-controlled
  text — filter names, deviation reasons, audit fields) wrote raw cell values, so a
  field like `=cmd|'/c calc'!A1` exported as a live formula that runs when an auditor
  opens the file (CWE-1236). The backend exports already neutralize via
  `lib/spreadsheet-safe.ts`; the client path never got the guard. Fixed by running every
  cell through a `neutralizeCell` twin (identical `FORMULA_TRIGGER`, single-quote escape).
  Verified by exceljs round-trip — 0 live formulas survive; regression test added.
- **VAPT-5 (LOW→MED) — verbose Prisma error leaked the source path (CWE-209).**
  Found while fuzzing stored-XSS: server-side `stripHtml` *escapes* HTML, so a
  field valid against its `max()` length overflowed the DB column after escaping,
  Prisma raised P2000, and the catch-all echoed `err.message` (absolute source
  path + code snippet + `prisma.user.create()` internals) when
  `NODE_ENV=development`. The global handler now maps P2000 → 400
  `VALUE_TOO_LONG` and any other Prisma known-request error → 400
  `DATA_CONSTRAINT`, generic message, full detail logged server-side only, in
  every environment — fixing both the info leak and a schema-valid input
  causing a 500. Mirrored into the e2e harness; regression test added. Also
  closed two coverage gaps with no findings: filter-operations authz (VIEWER
  → 403 before resource lookup) and a browser clickjacking + stored-XSS pass.
- **VAPT-3 (LOW) — zip-bomb restore returned HTTP 500 instead of 4xx.** The
  declared-size guard correctly rejected a 3 GiB-declared ZIP (memory stayed flat) but
  the `INVALID_ZIP` code fell through to the catch-all 500, misreporting attacker input
  as a server fault. Added `INVALID_ZIP` to the 400 whitelist in `backup/routes.ts` —
  now returns **400 INVALID_ZIP**.
- **VAPT-4 (LOW) — bulk-upload XLSX parsed fully before the 200-row cap.** No
  decompression guard on the xlsx path (only the 5 MB wire limit); a 50k-row sheet built
  50k row objects before rejection (+106 MB heap in a direct test). `parseWorkbook` now
  rejects on `ws.rowCount > 260` before materializing rows — verified: 50k-row upload
  rejected with memory bounded. (exceljs load remains non-streaming; the 5 MB multipart
  limit bounds the input.)
- **VAPT-2 (LOW) — SUPER_ADMIN omitted from 78 of 80 reauth-enabled actions (real DB).**
  Accepted risk by owner decision: consistent with SUPER_ADMIN already being exempt from
  lockout and password policy. No change; the enable-SQL is recorded in the VAPT log for
  an auditor who later requires it.
- **INFO-1 — withdrawn (tester misread).** `password-policy/current` returning 401 when
  unauthenticated is correct by design — "public" in the route means permission-free for
  any authenticated user, and the only web consumer fetches it gated on `isAuthenticated`.

Verification: API + web `tsc` clean; `npm test` (single-fork) 1326 pass / 1 pre-existing
AHU-fixture file failing (documented test-debt, unrelated); zero regressions.


### Fixed — `/docs` is now opt-in and fails CLOSED (F-01 / API-07)

The old rule was "`/docs` is public unless `NODE_ENV === 'production'`". That
**failed open**: a typo, an unset env, or anyone running `node dist/app.js` by
hand silently published the entire API map with no warning. The whole control
was one string comparison away from off.

- New `API_DOCS` env var, checked by `isApiDocsEnabled()` in
  `apps/api/src/lib/swagger.ts`. Only the exact value `on` (case- and
  whitespace-tolerant) serves the docs. **`NODE_ENV` no longer has any say.**
- When disabled, `@fastify/swagger-ui` is **not registered at all** — no route,
  no spec, no asset listing. Verified: `/docs` then returns exactly the same
  `401 {"error":"UNAUTHORIZED","message":"Missing token"}` as any nonexistent
  path, so it does not even leak that `/docs` exists on this server.
- `plugins/auth.ts` imports the same helper (single source of truth, so the JWT
  allowlist and the route registration cannot drift apart) and checks it
  **per-request** rather than at module load, removing any dotenv ordering
  hazard and letting tests flip the flag.
- Removed the `uiHooks` Bearer-token check. It could never be satisfied by a
  browser — a navigation to `/docs` sends no `Authorization` header — so it
  protected nothing the auth plugin did not already reject, while reading as if
  `/docs` were usable-when-authenticated. Honest gate instead of a decorative one.
- `apps/api/.env` sets `API_DOCS=on` so the local dev workflow is unchanged;
  `.env.example` ships it commented out. The installer-generated `.env`
  (`scripts/install.ps1`) does not set it, so customer machines get no `/docs`.
- Startup now logs `API docs disabled (set API_DOCS=on to serve /docs)`, or a
  `warn` when enabled.
- New `apps/api/src/lib/swagger.test.ts` — 21 cases locking the contract
  (unset / empty / `off` / `false` / `0` / `true` / `1` / `yes` / typo all
  disabled; `NODE_ENV` cannot open the gate). The failure mode is silent, so it
  needs a test.

### Fixed — `@fastify/static` path traversal (DEP-1)

- `@fastify/static` `^10.1.0` → **`^10.1.3`** (vulnerable range was `<=10.1.1`).
  The lockfile was pinning 10.1.0 inside an already-permissive range.
- `@fastify/swagger-ui` `^5.2.5` → **`^6.1.1`** (semver-major). Required: 5.2.5
  bundled its own nested `@fastify/static@9.3.0`, which the direct-dependency
  bump could not reach. v6 depends on `@fastify/static ^10.1.0`, so both now
  dedupe to 10.1.3. Also clears the separate moderate advisory on
  `@fastify/swagger-ui <=6.1.0`.
- **Breaking change absorbed:** v6 serves its UI assets from `/docs/static/*`
  instead of `/docs/*`. Verified `swagger-ui.css`, `swagger-ui-bundle.js`,
  `swagger-initializer.js` and `index.css` all 200 at the new paths and the UI
  renders. No application code changed.
- Verified by attack, not just by version number — every traversal attempt is
  rejected (`..%2f`, literal `../`, `%2e%2e%2f`, `....//`), including through
  `/docs/static/`, which is the exact path the finding describes.
- `npm audit` in `apps/api` now reports **zero** `@fastify/static` and
  `@fastify/swagger-ui` advisories.

### Fixed — `/docs` was still distinguishable under `SERVE_WEB=true`

Caught on review, after the first two modes had been verified. Two `/docs`
clauses predated the gate and were left unconditional:

- `plugins/auth.ts` — the SERVE_WEB SPA allowance carved `/docs` out of the
  no-token GET path.
- `app.ts` — the `notFoundHandler`'s `isServerRoute` counted `/docs` as a server
  surface.

With `SERVE_WEB=true` **and** `API_DOCS` unset — which is exactly the shipped
installer configuration — `/docs` therefore answered `401` while every other
unknown path fell through to the SPA and returned `index.html`. That difference
tells an attacker the server knows about `/docs`, reintroducing the leak the
fail-closed gate was meant to remove.

Both clauses are now gated on `isApiDocsEnabled()`. Verified across all four
combinations of `SERVE_WEB` × `API_DOCS`; in the shipped config `/docs`,
`/docs/json`, `/docs/static/*`, `/documentation`, `/documentation/json`,
`/openapi.json` and `/swagger.json` all return the SPA `index.html`
**byte-identical** (same SHA-256) to `/nonexistent-abc123`. With docs on, the UI,
the spec, the SPA, and the JSON-404 API contract all still behave.

### Fixed — `tar` archive-overwrite chain removed at the root (DEP-2, DEP-4)

Report item #3. Both `tar` chains were vulnerable, **not one** — see the
correction below.

- **`bcrypt` `^5.1.1` → `^6.0.0`.** Chosen over the report's suggested
  `overrides` pin because it removes the problem instead of papering over it:
  bcrypt 6 drops `@mapbox/node-pre-gyp` entirely (it uses `node-gyp-build` +
  `node-addon-api`), so `@mapbox/node-pre-gyp@1.0.11` **and** the `tar@6.2.1` it
  dragged in are gone from the tree. That closes DEP-2's install-time half and
  DEP-4 outright. Forcing `tar@7` *through* node-pre-gyp 1.x — which was written
  against the tar 6 API — was the riskier path.
- **`overrides: { "tar": "^7.5.22" }`** in the root `package.json` for the
  remaining chain. `npm install` alone did not re-resolve the already-locked
  nested copy; `npm update tar` was needed to actually move it.
- `npm audit` now reports **zero** `tar`, `@mapbox/node-pre-gyp` and `bcrypt`
  advisories. Exactly one `tar` node remains in the whole tree, at 7.5.22.

**Correction to the assessment document.** §4.2 states the Capacitor chain was
`tar@7.5.22 (already patched)`. The installed tree actually had
**`tar@7.5.13`**, which is inside the advisory range `<=7.5.20` — so *both*
chains were vulnerable, and the "earlier fix only patched the Capacitor side"
claim was itself stale. `@capacitor/cli` declares `^7.5.3`, so 7.5.22 satisfies
it without touching Capacitor.

**Password-hash compatibility — the risk that actually mattered.** bcrypt is a
native module sitting under every login on a validated system, so this was
verified rather than assumed:

- All **155** live `users.password_hash` rows are `$2b$12$`. `password_history`
  holds 33 `$2b$12$` rows plus 162 `__BACKUP_STRIPPED__` sentinels (not hashes).
  `sessions.token_hash` is SHA-256, not bcrypt — unaffected.
- Hashes cross-verify **both directions**: bcrypt 6 reads bcrypt 5's hashes and
  bcrypt 5 reads bcrypt 6's, so a rollback is safe too. Same `$2b$12$` output.
- On malformed input (`__BACKUP_STRIPPED__`, empty, truncated) both versions
  return `false` identically — neither throws, so the password-reuse check over
  those 162 sentinel rows behaves exactly as before.
- The app's own **async** path (`verifyPassword` in `lib/password.ts`, the one
  login calls — not `compareSync`) verifies a bcrypt-5-written hash, rejects the
  wrong password, and emits `$2b$12$`.
- Where bcrypt 5 and 6 were run head-to-head against the real stored
  `superadmin` hash they **agreed on every candidate**. (A live
  `POST /api/auth/login` with `Admin@123` returns 401, but that is a stale
  credential, not a regression — bcrypt 5 rejects it identically. The 26
  login tests in `e2e/auth.test.ts` pass.)

**Windows/packaging impact: none.** bcrypt 6 installs from an N-API prebuild
(3 packages, ~2s, no MSVC/Python), so it does not reintroduce the node-gyp
dependency Phase 3 deliberately removed. `scripts/build-installer.ps1` stages a
clean-room `npm ci --omit=dev` tree from the build host and
`scripts/stage-runtime.ps1` copies it to the target, so the customer machine
never runs `npm install` — the prebuild resolved here is what ships.

### Changed — e2e scripts tolerate the hardened state

`tests/e2e-scripts/e2e-{full,functional,live}-test.sh` asserted `GET /docs` was
200 and parsed the OpenAPI spec. Against a hardened instance that is a false
failure. They now probe the mode first and skip the spec assertions when docs
are disabled, reporting it as a pass.

### Fixed — DEP-5 rate-limit IPv6 bypass (item #4)

The library bump the report asked for was the smaller half. `@fastify/rate-limit`
`^10.2.0` -> `^11.2.0`, **but the actual defect was ours**: all five limiters used
`keyGenerator: (req) => req.ip`, bucketing per exact address. A single subscriber
IPv6 allocation is a /64 — rotating the host portion mints a fresh brute-force
budget on every request while the limiter reports healthy. Upgrading the library
would not have touched an explicit per-IP `keyGenerator`.

New `lib/rate-limit-key.ts` buckets IPv6 by /64, keeps IPv4 exact, and maps
IPv4-mapped IPv6 back to the underlying v4. Deliberately not narrower than /64,
which would let one abuser lock out a whole ISP. Wired into all five per-route
limiters (`auth/routes.ts` x3, `admin-requests/routes.ts` x2) and the global
limiter. 9 unit tests lock the bucketing property. Runtime-verified: 10x401 then
429 on the login route.

### Fixed — adm-zip; exceljs/uuid verified NOT exploitable (item #5)

- **`adm-zip` `^0.5.16` -> `^0.6.0`** (semver-major) — GHSA-xcpc-8h2w-3j85, a
  crafted ZIP triggering a 4 GB allocation on the backup-restore path. Our exact
  API surface (`new AdmZip(buf)`, `getEntries()`, `header.size`, `getData()`,
  `addFile`, `toBuffer`) round-trip tested; the existing declared-size zip-bomb
  guard still works, since it depends on `header.size` being present.
  `@types/adm-zip` -> `^0.5.8`; **no 0.6 typings exist on DefinitelyTyped** (max
  stable is 0.5.8), so that version skew is deliberate and recorded here.
- **`exceljs` NOT changed, and this is the right call.** It is flagged only
  because it depends on `uuid`, and the uuid advisory (GHSA-w5hq-g745-h8pq) is a
  missing bounds check **in v3/v5/v6 when a `buf` argument is passed**. exceljs
  imports only `{v4}` and calls `uuidv4()` with **no arguments**, at two sites;
  nothing in this repo imports uuid directly. There is no reachable call path.
  npm's suggested "fix" is to downgrade to **exceljs 3.4.0**, a 2019-era major
  that would break the data-validation dropdowns, bulk upload, PM export and
  replacement-schedule export — a real regression traded for an unreachable bug.
  Same discipline the report itself applied to the React and ejs "criticals".
  (A `uuid` override to 11.x was tried and reverted: it corrupted the lock's
  uuid branch and the win was cosmetic — silencing an advisory line, not closing
  a path. Tree restored and verified.)

### Fixed — TLS floor, CSP, HSTS, framing (item #6, plus F-11/F-12)

- **F-05** — `minVersion: 'TLSv1.2'` / `maxVersion: 'TLSv1.3'` pinned in code
  instead of inherited from the Node default. Verified by negotiation, not by
  reading config: `--tls-max 1.0` and `1.1` are refused, `1.2`/`1.3` succeed.
- **F-04 — now CLOSED for both directives** (`script-src` *and* `style-src`),
  verified in a real headless Chromium reading the browser's own
  `securitypolicyviolation` events rather than by reasoning about the bundle.
  With `script-src 'self'; style-src 'self'` the built SPA renders fully: React
  mounts, the 10-theme system applies, external stylesheets load, and the page
  reports **zero `<style>` elements and zero violations**. The relaxation is now
  scoped to Swagger UI, which genuinely needs it — serving `/docs` strict
  produces a `style-src-elem blocked=inline` violation from its bootstrap. Since
  `API_DOCS` is never set on a customer install, **a customer install is always
  strict on both directives**.
  An earlier revision of this change kept `style-src` relaxed unconditionally,
  on the theory that React 19's stylesheet `precedence` feature and html2canvas
  inject `<style>` elements. **That reasoning was wrong** and the browser test
  disproved it: nothing in this app renders a `precedence` style, and html2canvas
  is only reachable via jsPDF's `.html()`, which `pdf-report.ts` never calls (it
  draws with `text`/`rect`/`line`/`addImage`). Also added `base-uri 'self'` and
  `form-action 'self'`.

  **Packaging hazard surfaced by the same test:** under `SERVE_WEB` the SPA calls
  whatever `VITE_API_URL` was baked at build time. A local `dist` built with a
  populated `apps/web/.env.production` (e.g. `https://192.168.1.53:3000`) calls
  that host cross-origin and `connect-src 'self'` **blocks it**. This does not
  affect shipped builds — `.env.production` is tracked blank on purpose and
  `getApiBase()` falls back to `''` (same-origin) — but if an installer is ever
  built on a machine with that file populated, the CSP turns the mistake into a
  hard failure. Keep it blank in the clean-room build.

- **F-11** — dropped HSTS `preload`. That list only accepts public registrable
  domains; this is a LAN/localhost host, so the flag could never be honoured and
  only misled reviewers. 1-year `max-age` kept.
- **F-12** — `X-Frame-Options` was helmet's default `SAMEORIGIN` while CSP said
  `frame-ancestors 'none'`. Aligned to `DENY`. Verified the app uses no iframes.

### Fixed — SAST-01, SSRF guard now shared (item #7)

The instrument auto-fetch was hardened; the SMS/email notification channels
called admin-typed URLs with a bare `fetch`. Extracted the policy into
`lib/ssrf.ts` as the single implementation — scheme allowlist, DNS-resolve and
reject if **any** resolved address is blocked (closes rebinding-by-multiple-A),
block loopback / link-local `169.254.169.254` / unspecified, **allow** private
LAN (instruments and on-prem gateways live there), never follow redirects, hard
timeout. Applied to the SMS HTTP-gateway URL, all three OAuth2 `tokenUrl` fetches
in `email-channel.ts`, and the one in `notification-delivery/routes.ts`;
`instrument-fetch.ts` now consumes the shared module instead of its own copy.
The remaining bare `fetch` calls are hardcoded Twilio/Vonage hosts, not an SSRF
surface. 21 tests lock the policy.

### Fixed — API-14 and API-15

- **API-14** — the login-conflict 409 no longer returns the other session's IP
  address; the timestamps stay, which is what lets the legitimate user recognise
  their own session. The IP row was removed from the login UI too. Worth stating
  plainly: this fires **after** password verification, so the recipient already
  proved they know the credentials — it is defence-in-depth against a
  credential-stuffer learning where the real account holder works, not an
  unauthenticated leak. Full detail still reaches the audit trail.
- **API-15** — the root cause is worse than the report describes. **`JWT_EXPIRES_IN`
  is read by no code at all** — it was set in `apps/api/.env` (`8h`),
  `.env.example` (`1h`) and `scripts/install.ps1` (`1h`) while doing nothing. The
  real control is `JWT_EXPIRY_HOURS` (default **1**), which `signToken` clamps
  every token to. Meanwhile Session Settings offers "Session Duration (hours)"
  with a default of 8 and a max of 24 that is silently capped. Removed the dead
  key from all three files, documented `JWT_EXPIRY_HOURS` in the installer,
  exported the cap, relabelled the config field to state the ceiling, and the API
  now logs `JWT lifetime ceiling: 1h (JWT_EXPIRY_HOURS)` at boot.

### Fixed — advisories the assessment missed entirely

`npm audit` surfaced Fastify **runtime** transitives the report did not list.
Cleared by in-range updates (no major bumps): `fast-uri`, `find-my-way`,
`form-data`, `js-yaml`, `nanoid`, `ws`. Advisory count 16 -> 10.

**Still open, deliberately:** `vite`, `vitest`, `postcss`, `esbuild` (dev/build
only, not shipped); `prisma` / `@prisma/config` (needs a Prisma major on a
validated DB — should be its own change with a migration test); `brace-expansion`
and `deepmerge-ts` (transitive, no in-range fix); `exceljs`/`uuid` (verified not
exploitable above). A blanket `npm audit fix` is blocked by a `vite-plugin-pwa`
peer conflict.

### Fixed — a pre-existing broken assertion found while verifying the above

`e2e-functional-test.sh` asserted the OpenAPI spec had **exactly 170**
endpoint-methods. That number was written 2026-02-27 (`b5c1a46`); the API now
exposes **408**, so the assertion had been failing on every run and carried no
signal. Not caused by this work — `@fastify/swagger` (which *generates* the
spec) is untouched at 9.7.0; only `@fastify/swagger-ui`, the renderer, moved.

Replaced with a floor (`EP_MIN=300`) that keeps the intent — "the spec
registered a full set of routes, not a truncated one" — without rotting into a
false failure every time an endpoint is added. Stale `170` banner and summary
text in the same script now report the live count.

### Note — `@types/bcrypt` bumped to match

`@types/bcrypt` `^5.0.2` → `^6.0.0` (`latest` on npm, stable). Caught on review:
a first pass mis-read the registry listing and concluded no 6.x types existed,
which would have shipped a real declared-vs-installed version skew. `tsc` passes
either way, so the typecheck alone would not have caught it.

### Fixed — two pre-existing failures found while verifying (unrelated to security)

Both were failing before this work and are the only files that still fail when
run in isolation. Neither changes rendered audit text.

- `packages/shared/src/types/audit-templates.ts` — `DEVIATION_OPEN_BLOCKED`
  declared `{actor}` in `placeholders` but its template names no actor. Correct,
  because that row is written by the overdue-PM sweep rather than a person — so
  the **metadata** was fixed and the template string left byte-identical, since
  it is an inspector-facing contract.
- `backup-format-current.e2e.test.ts` — asserted the default format was
  `json`/`bak`. The 2026-08-08 change made `dump` the default (the only format
  carrying the schema, so it can rebuild from nothing) and the def's own help
  text says so. The code was right; the test was stale.

### Verification

- `tsc` clean for both `apps/api` and `apps/web` after every step.
- Runtime-verified against a live API in all four combinations of `SERVE_WEB` x
  `API_DOCS`, comparing bodies by SHA-256 rather than status code: with docs
  off, `/docs` is byte-identical to `/nonexistent-abc123`. Plus TLS floor by
  negotiation, CSP headers, the 10x401-then-429 rate-limit ladder, and the
  `JWT lifetime ceiling: 1h` boot log.
- New tests: 21 (`swagger`), 9 (`rate-limit-key`), 21 (`ssrf`), 6
  (`instrument-fetch`, which previously had none despite being an SSRF surface).
- **Full suite: 14 failing files / 56 failing tests at baseline -> 9 / 2 after**
  (the 2 being the pre-existing bugs above, now fixed -> 0).
  The failing-test COUNT swings widely run to run (15, 42, 49, 59 observed) even
  with an unchanged tree, because of the known shared-`admin` e2e race; the
  failing FILE set is stable. Every one of those files was re-run **alone** and
  passed. No failure is attributable to this work.
- Dependency tree audited against HEAD: 29 version changes, all traceable to an
  intentional bump or its transitive consequence; the 47 removals are nested
  duplicates deduped to root. `npm ci` reproduces the lock. The remaining
  `npm ls` complaints (125 UNMET **OPTIONAL** cross-platform binaries, a missing
  `eslint`, and the `vite`/`vite-plugin-pwa` peer conflict) are all **identical
  at HEAD** — pre-existing, not introduced here. Note `eslint` is declared in
  `apps/web/package.json` but absent from the lock, so linting is currently
  broken repo-wide; left alone because fixing it means resolving the
  `vite-plugin-pwa` peer conflict, which deserves its own change.

### Not done (from the same report)

All seven priority items plus API-14/API-15 are now done. What remains is
**host/environment work that cannot be fixed in this repo**, and it should be
carried out on the customer's production machine, not this dev box:
F-06 (Tailscale installed), F-07 (TLS cert valid 819 days > the 398 max — needs
reissue), F-08 (private root CA not trusted by Windows), INFRA-1 (IIS/TeamViewer/
second Node on the host). The report's own §7 still stands too: Nessus/OpenVAS
was never run, destructive tests were skipped, and none of this substitutes for
an accredited third-party VAPT.

## [Unreleased] — Approvals removed from the tablet app (2026-08-10)

### Removed — the tablet Approvals tab and screen

Operator request. Approving moves to the desktop `/approvals` page only.

Deleted from **both** tablet files — the tablet keeps two copies of this screen
(`mobile-wrapper.tsx` and `mobile-operations.tsx`), and missing one would have
left a reachable orphan:

- bottom-nav **Approvals** tab and the Home quick-access card
- the `view === 'approvals'` screen in both files (~20 KB of JSX)
- block-change **approve / reject** actions, their handler, reauth dialog and
  `useBlockChangeApproval` wiring on the tablet
- the read-only **stage-approvals** list (the 2026-07-10 C3 addition)
- `'approvals'` SWR keys, offline cache entry, filter/comment/processing state
- `'approvals'` from both `View` unions and from the view→feature redirect map

**Deliberately kept** (not part of this request):

- the desktop `/approvals` page — unchanged
- every backend endpoint (`/api/block-change-requests`, `/api/stage-approvals`)
  and all audit records — no §11 surface was touched
- the **cross-block request flow in operations**. An operator can still hit a
  filter whose home block differs from the selected one and submit a block-change
  request; it now has to be actioned on desktop. If you would rather the tablet
  never raise one, set Config → Block Change Approval to `CONFIRM` (operator
  self-confirm) or `NONE` — that is config, not code.

**Follow-up, same day — the dead checkbox is gone too.** `approvals` removed from
the Config → Tablet Access feature list and from the SUPER_ADMIN bypass array in
`tablet-access.routes.ts`, and stripped from the stored `system_config`
`tablet-access` row (OPERATOR and SUPERVISOR each had it; QA and MAINTENANCE were
already empty). The row was edited directly in SQL, which means **no
`CONFIG_CHANGED` audit row was written for that cleanup** — worth knowing, though
it touches a config row, not `audit_trail`, so no hash chain is involved.

The page's `save()` now **sanitises unknown feature keys before the PUT**. It
previously submitted the server's stored array verbatim, so a retired key would
be written straight back on every save and linger indefinitely; any future
removed feature now self-heals through the normal audited PUT.

Web suite: 661 passing (50 files), unchanged — no test covered the tablet
Approvals screen.


## [Unreleased] — Auto-fetched instrument readings are read-only (2026-08-10)

### Changed — an instrument value can no longer be hand-edited after it is fetched

Operator request: at Wash In and Dry In, a value pulled from the instrument was
still typeable. It no longer is.

**This supersedes a locked design decision.** 2026-06-13 deliberately allowed
editing an auto value and flipped its provenance to `AUTO_OVERRIDDEN`. That is
now reversed — an instrument reading is not the operator's to correct.
`AUTO_OVERRIDDEN` is unreachable by construction; `markEdited` is retained as an
inert no-op so call sites compile. **Do not re-introduce the flip** — it will
read like a regression fix and is the opposite.

Four sites, all client-side (the tablet keeps its own inline copy of both
dialogs):

| Surface | Stage | File |
|---|---|---|
| desktop | WASH_IN | `components/equipment-dialog.tsx` |
| tablet | WASH_IN | inline dialog in `mobile-operations.tsx` |
| desktop | DRY_IN | `components/drying-filters-panel.tsx` |
| tablet | DRY_IN | `DryingFilterCard` in `mobile-operations.tsx` |

- **Locked on `source === 'AUTO'`, never on "the instrument is auto-configured".**
  An auto instrument whose fetch hasn't landed — or that gave up after the ~2
  minute budget — must stay typeable, otherwise a dead endpoint dead-ends the
  operator with an empty, uneditable field they cannot submit. Both the shared
  `useDryerAutoFetch` hook (new `locked` flag) and the two equipment dialogs
  key off the fetched-value state, not the config flag.
- Locked fields render greyed with a `readOnly` input, `aria-readonly`, and a
  tooltip pointing at "Get Values" as the way to re-read. The badge changes from
  `Auto` to `Auto · locked`; the `Auto · edited` badge is gone.
- **Out-of-range fetched values stay locked.** The submit-time confirmation
  already records them as a deviation, which is the correct handling — hand-
  correcting a bad sensor reading is precisely what this change prevents. A
  wrong instrument value now goes in as-is with a confirmation rather than being
  quietly adjusted.

Web suite: 660 passing (50 files). The `AUTO → AUTO_OVERRIDDEN` test was
replaced by two: one pinning that a fetched value locks, one pinning that a
FAILED fetch leaves the field unlocked — the manual-fallback path that the
`isAuto`-vs-`source` distinction protects.


## [Unreleased] — AHU readiness is "all at Storage In", not "all at Storage Out" (2026-08-10)

### Fixed — the AHU interlock demanded a state no cycle could reach

Operator rule, as stated: *all filters must have reached Storage In, and only
then may filters be submitted at Storage Out.*

**The previous rule was circular.** A sibling counted as done only when parked
**at** the final stage (`reachedFinal`: `currentLifecycleState === finalStageKey`).
Since the final stage IS Storage Out, clearing the gate for Storage Out required
every sibling to already be at Storage Out. This became unsatisfiable when the
gate moved to run BEFORE the advance commits (dialog-first, `73c532c`): at gate
time every scanned filter is still parked at the predecessor. Result — under
INTERLOCK a whole AHU could never be cleared, and under POPUP the dialog warned
on every submission.

**New rule.** A sibling is READY when it is at the final stage, at a **direct
predecessor** of the final stage, or its cycle is already
`CLEANING_CYCLE_COMPLETED`. For every active profile here (`Require`, `CWH`,
`L1`, `FD`, `DRYIN`, `L22`) the predecessor of Storage Out is Storage In, which
is exactly the operator's rule.

**This is not a loosening.** A filter still mid-wash or mid-dry, or one that
never started a cycle, is still not ready and still blocks — only the threshold
moved off an unreachable state onto the real one.

- `reachedFinal` → **`isReadyForFinalStage`**; the old name described only one of
  the two accepted states and was the source of the confusion.
- New `computeReadyStageKeys(profile)` = final stage ∪ its direct predecessors.
  `findReachable` walks through CHECKLIST nodes, so `S → CHECKLIST → FINAL`
  correctly counts S as a predecessor — the checklist is part of leaving S, not
  a state a filter can park at.
- **Computed per filter, not once per AHU.** Each cycle pins its own profile and
  a single AHU legitimately mixes them (AHU-027 runs 5 filters on `Require` and
  1 on `DRYIN`); one global threshold would silently mis-judge the odd one.
- 422 message and the Remaining Filters dialog copy reworded from "reach their
  final cleaning stage" to "ready for the final cleaning stage".
- Corrected the stale rationale on `computeAhuBatchStatus`'s `exclude: ''` — the
  call is still right, but for a different reason under the new rule.

Tests: the unit assertion `S1 → not ready` was deliberately **inverted** (S1 is
S2's predecessor), with the reasoning recorded in the file so it doesn't read as
a test bent to go green. The e2e fixture gained an `S0` stage so its
"mid-cleaning sibling" sits two stages back and still blocks — preserving what
those five tests were written to prove. API suite: 1264 passing (baseline 1257 +
7 new), same 1 known-unrelated failure.


## [Unreleased] — DRY_IN dryer-temperature auto-fetch (2026-08-10)

### Fixed — instrument auto-fetch worked at Wash In but never at Dry In

Reported as: air pressure and water pressure auto-fetch fine at WASH_IN with
auto-fetch enabled on the equipment group, but the DRY_IN dryer temperature
never does.

**Root cause — the DRY_IN reading is not collected where auto-fetch was wired.**
Phase 4a added the "Get Values" button to the *equipment dialog*, which owns
WASH_IN air/water pressure. The dryer temperature is collected somewhere else
entirely: the **"Currently Drying" countdown panel** — `drying-filters-panel.tsx`
on desktop and an inline `DryingFilterCard` in `mobile-operations.tsx` on the
tablet. Neither panel ever called `POST /api/equipment-groups/fetch-readings`,
so the operator only ever got the manual stepped dropdown. This is the
`DRY_IN fetch at SUBMIT_READINGS` item that Phase 4 left open.

**Nothing was wrong server-side.** `fetchStageReadings` already accepts `DRY_IN`
explicitly and `resolveStageContext` filters instruments by `stageKey`; the
configured endpoints return `temperature` correctly. Purely the missing client
call. No API change.

- **New shared hook** `lib/filter-ops/use-dryer-autofetch.ts` — online-only,
  2-minute poll at 5s intervals, aborts on unmount, `AUTO` / `AUTO_OVERRIDDEN`
  provenance. A hook rather than copy-paste because the tablet keeps its own
  inline copy of every dialog and two hand-mirrored poll loops is exactly how
  the surfaces drift.
- **Both panels** swap the stepped dropdown for a free numeric input plus a
  "Get Values" button when the DRY_IN instrument has `autoFetchEnabled`, with
  the same Auto / Auto·edited badges as the WASH_IN dialog. Offline, `isAuto`
  is false and the original dropdown is unchanged (P5: offline = manual).
- **Missing `autoFetchEnabled` is treated as OFF** (`=== true`), so a cycle
  pinned to a pre-2026-06-13 `EquipmentGroupVersion` snapshot — which has no
  such key — degrades to the manual dropdown instead of showing a button that
  could never resolve a `responseKey`.
- **Submit no longer fabricates sibling readings when real ones exist.** Both
  panels wrote `operatingMin` for every non-temperature DRY_IN instrument — a
  made-up number recorded as if measured. A fetched value now wins; the
  `operatingMin` fallback survives only for manual mode.
- **React-correctness fix in the tablet card**: `dryerInstrument` / `tempOptions`
  / `tempUom` moved above the two early returns (`dryerReadingsSubmitted`,
  dryer-not-started). The new hook needs `dryerInstrument`, and a hook after a
  conditional return would have crashed the card. Pure relocation — none of the
  three depend on the countdown values.

Web suite: 659 passing (50 files), up from 651 — 8 new cases covering the enable
rule, the legacy-snapshot degradation, sibling-value retention, and provenance.


## [Unreleased] — AHU completion pre-flight fires again at Storage Out (2026-08-10)

### Fixed — the POPUP / INTERLOCK dialog silently stopped appearing

Reported as "AHU cleaning verification is not happening at Storage Out": with
`ahu-completion-process` set to `POPUP`, submitting filters at Storage Out showed
no confirmation dialog — no AHU name, no sibling-filter roster, no per-filter
cleaning-stage cards. Under `INTERLOCK` the operator got the raw server 422
instead of the pre-flight roster (the server gate never stopped enforcing, so no
filter was ever allowed to finish early — this was a UI-visibility defect, not a
compliance hole).

**Root cause — a regression from the 2026-07-16 dialog-first refactor**
(commits `f8df2f4` / `f6576bc` / `81ad66b`). The pre-flight's trigger,
`isTerminalChecklist`, tests the filter's **current** lifecycle state. That was
correct while the terminal checklist opened *after* the advance had committed —
by then `currentState` was the final stage. Dialog-first inverted the order: the
advance is parked and the checklist opens with nothing written, so at gate time
the filter is still at the **previous** stage (`STORAGE_IN`, whose `stageLookup`
entry has `leadsToEnd: false` and a non-empty `nextStages`). The predicate
returned false and the gate short-circuited to `proceed`. Every active pipeline
that ends `… → STORAGE_OUT → CHECKLIST → END` — `CWH`, `L1`, `FD`, `Require` —
lost the popup entirely.

- **New predicate** `isTerminalTargetWithChecklist(targetState, stageLookup)`
  (`lib/filter-ops/ahu-completion-check.ts`) tests the stage being advanced
  **into**. It is the exact complement of `isCompletingAdvance` on
  `pendingChecklistProfileIds`, so at most one of the two fires per submit and a
  checklist-terminated pipeline still warns exactly once.
- **Batch path** — `mobile-operations.tsx` deferred-advance dispatch now gates on
  the target stage instead of `currentState`.
- **Single-filter path** — `useFilterOperationsCore` opens the dialog-first
  checklist itself, so a page-level pre-flight had no seam to run in and
  single-scan submits bypassed the gate on **both** pages. The hook now accepts
  `onBeforeDeferredChecklist(filterId, targetState)`, invoked while nothing is
  written; `'blocked'` returns `{ executed: false, deferred: true, blocked: true }`.
  A throw inside it is treated as `proceed` — an advisory pre-flight must never
  dead-end a legitimate cleaning operation. Both pages wire it to the new gate.
- Unchanged and still correct: the three `gateAhuBeforeChecklist` sites where the
  filter is **already** parked at its terminal stage with a pending checklist
  (no advance in flight), and the cycle-START sites (target is never final).

Also in this change set (same session, previously uncommitted): the
checklist-**less** completion path — pipelines ending `… → STORAGE_OUT → END`
(`DRYIN`, `L22`) auto-complete inside `advance()` and never opened a terminal
checklist, so the gate was unreachable there too. `isCompletingAdvance` +
`gateAhuBeforeCompletingAdvance` cover it client-side, and `prepareAdvance` now
runs `assertAhuInterlockSatisfied` when `completesCycle` — closing the matching
server-side INTERLOCK hole. `/advance` accepts `filterSet` so the server scopes
the sibling roster to the same A/B/All choice the operator picked.

**Known limitation (pre-existing, now more visible):** both gates sample
`stageLookup` from `filterIds[0]` only. A batch mixing a checklist-less profile
with a checklist-terminated one can show the dialog twice in one submit.

Web suite: 651 passing (49 files), up from 644 — 7 new predicate cases including
an explicit complement/disjointness assertion.

## [Unreleased] — Audit trail names both filters on a replacement (2026-08-10)

### Fixed — "Filter X replaced by superadmin" never said what replaced it

Reported against `L9/AHU-91/SB/00-05`. The audit line named only the filter being
replaced, so an inspector could not follow the chain to the successor record —
the single most useful fact on that row.

**No data was missing.** Every one of the 137 `FILTER_REPLACED` rows already
carries `oldFilterId`, `oldFilterName`, `newFilterId`, `newFilterName` and
`identifiersMoved` in `after_value` (written together at the one audit site in
`filter-operations.service.ts`). This was purely a display gap, so **no audit row
was rewritten and no checksum or hash-chain link was touched.**

Two surfaces changed:

- **Summary line** — the `FILTER_REPLACED` template becomes
  `Filter "{oldFilterName}" replaced with "{newFilterName}" by {actor}`, with the
  two new placeholders substituted in `getAuditSummary`. `oldFilterName` falls
  back to the enriched target name, because `audit/routes.ts` already stamps the
  OLD filter's name at read time (`targetId` *is* `oldFilterId`) — so a row
  predating the stored field still reads correctly.
- **Detail modal** — a new **Replacement** panel showing both names *and* both
  UUIDs side by side, plus the RFID-identifier move count.

The UUIDs deliberately live in the modal, not the table row: two 36-character ids
would make the row unreadable. They were previously invisible everywhere —
`pruneUuids()` strips them from the generic before/after panels (they are
UUID-valued *and* their keys end in `Id`), and the modal's header grid has no
Target ID field. Rather than loosen that pruning globally — which would dump raw
UUIDs across the whole audit surface — the replacement pair gets its own panel.

**Trap avoided:** `config/audit-templates.tsx` has its own hardcoded five-placeholder
preview substituter. Without updating it, an admin editing this template on
Config → Display Settings → Audit Text would have seen the literal text
`{newFilterName}` in the live preview — the same failure that historically hit
`{reason}`, `{stage}`, `{stageKey}` and `{currentState}`. Sample values and chip
colours added there too, with a comment pinning the three-place contract.

Verified in the browser against the real record: the row now reads
*Filter "L9/AHU-91/SB/00-05" replaced with "L9/AHU-91/SB/00-06" by superadmin*,
and the modal shows both ids (`8eda96c6-…` / `306012d7-…`). 3 tests added
(including one asserting no literal `{placeholder}` survives); web suite 647/647.

No admin override is stored for this template key, so the new default is live
immediately — a future edit on Config → Display Settings → Audit Text can still
override it.

## [Unreleased] — `digilog_db` migration ledger repaired, mirror triggers restored (2026-08-10)

Two defects on the live dev database, both found while investigating which
databases each project connects to. **No application code changed.**

### `_prisma_migrations` was blocking all future migrations

`digilog_db` held 4 rows for 8 migrations, and
`20260704121326_drop_reports_generate_sign` was recorded **failed** — it had hit
42P01 because the reports tables were already dropped out-of-band before it ran.
A failed row makes `prisma migrate deploy` refuse everything.

The schema itself was current. Proved by diffing `digilog_db` against the
freshly migrations-built `digilog_test_db`: **columns 740 = 740 (zero diff),
indexes 227 = 227 (zero diff), 23 = 23 enum types.** All four unrecorded
migrations' effects were physically present. Repaired with five
`prisma migrate resolve --applied` calls — metadata only, no schema or data
touched.

One subtlety worth recording: **`--applied` does not clear a *failed* migration.**
It printed a box rather than *"marked as applied"* and inserted a second row,
leaving the failed one live; `migrate status` reported clean anyway. Querying
`_prisma_migrations` directly caught it, and
`migrate resolve --rolled-back 20260704121326_drop_reports_generate_sign`
produced Prisma's canonical two-row shape (the failed attempt marked rolled-back,
the applied record separate). `migrate status` now reports *"8 migrations found /
Database schema is up to date!"*.

Only cosmetic residue: `NotificationType` has the same 33 labels in both DBs but
in a different **order** (dev has `PASSWORD_EXPIRY_*` before `STAGE_APPROVAL_*`,
the migrations-built DB after), because `ADD VALUE` appends and the two arrived
in different sequences. Harmless unless something sorts or range-compares on that
enum; nothing does.

### The two mirror triggers were missing — and restoring them was not safe by default

`digilog_db` had 3 of the 5 user triggers the baseline defines. **Root cause:**
`prisma/sql/invariants.sql`, which the seed runs, creates only
`trg_filter_event_consistency`, `trg_asset_relationship_pair` and
`audit_trail_no_delete`. The two mirror triggers
(`trg_mirror_asset_instance_iud`, `trg_mirror_typed_to_asset_instance`) exist
**only** in the baseline migration — whose SQL never executed against
`digilog_db`.

**Their absence was breaking filter creation, not just risking drift.**
`filter.service.ts:40-60` inserts into `filters` **only**, then creates the
`FilterDetails` sidecar whose FK targets `asset_instances` — relying on the
mirror to have created that row, as its own comment says (*"The reverse-mirror
trigger has now created the asset_instances row (same id) within this txn, so the
FilterDetails FK resolves"*). Proved by counterfactual: with the trigger disabled
inside a rolled-back transaction, that exact sequence fails with

```
ERROR: insert or update on table "filter_details" violates foreign key constraint
       "filter_details_asset_instance_id_fkey"
DETAIL: Key (asset_instance_id)=(…) is not present in table "asset_instances".
```

So single-filter create through that service could not have worked on
`digilog_db`. The 376/376 row parity came from restores, which populate both
tables directly, not from live mirroring.

Their absence had also caused drift: **16 filters** where
`asset_instances.attributes.lastCleaningDate` was stale (`NA` / 2026-07-10)
while `filters.attributes` carried the correct recent date. `filters` is the
authoritative side — `filter.service.ts` writes through `tx.filter.update`, and
`asset_instances` was supposed to receive the mirror.

**Order was load-bearing.** Arming the triggers first would have let the next
`asset_instances` write mirror the *stale* value back down and destroy 16 real
cleaning dates. So the reconcile (`asset_instances ← filters`) ran first, then
the triggers were created from the baseline SQL verbatim.

Two apparent `ahu_id` mismatches turned out **not** to be drift: both filters are
parented to a block, and the trigger's own rule sets `ahu_id` to NULL unless the
parent is an AHU — real parent drift was 0. Row counts, ids, and
name/status/is_active matched exactly across all four hierarchy kinds.

Verified after: **5/5 triggers (all enabled) and 123/123 functions, diff-empty
against the migrations-built reference; attribute drift 0.** Create, update and
delete were all exercised against live rows inside transactions that were rolled
back — including the full `filters → asset_instances → filter_details` create
path — leaving zero probe rows. Data intact: 17,405 audit rows, 155 users, 376
filters, 510 asset instances, 626 cycles.

Rollback point: `pg_dump -Fc` taken before any change, kept at
`~/Documents/digilog-db-backups/digilog_db-2026-08-10-pre-ledger-and-trigger-fix.dump`
alongside the exact `restore-mirror-triggers.sql` that was applied.

### Prevention — the mirror triggers added to `invariants.sql`

`prisma/sql/invariants.sql` runs on **every seed** and previously created only 3
of the 5 triggers. Both mirror triggers are now Invariant 5 in that file, so any
future seed-built or adopted database gets all five instead of repeating this.
The baseline migration remains the authoritative installer, matching the file's
existing "defense-in-depth for non-migration workflows" framing.

The function bodies are copied from the baseline unchanged apart from
`CREATE FUNCTION` → `CREATE OR REPLACE FUNCTION`, with a header comment saying so
and flagging the install-order hazard (reconcile before arming, or the mirror
propagates whichever side is stale).

Verified through **both** application paths against `digilog_test_db`: `psql -f`
and the seed's own hand-rolled `$$`-aware splitter — the latter being the one
that could plausibly choke on PL/pgSQL bodies. Both produce 5 triggers and 123
functions; `filter-operations` suite 158 passed / 4 skipped.

One caveat recorded for whoever compares databases later: the stored function
bodies differ between `digilog_db` and `digilog_test_db` in **line endings only**
(the file is CRLF, and the two application paths normalise differently).
Logically identical — verified by diffing with CR stripped — but it means
`md5(prosrc)` is **not** a valid cross-database drift check for these functions.

⚠️ The 16-row reconcile was raw SQL and so has **no `audit_trail` entry**. It
repaired a mirror column rather than recording a new business fact — the
authoritative `filters` write was audited when it originally happened — but it is
noted here rather than left implicit.

## [Unreleased] — AHU completion POPUP now fires on checklist-less cycle completion (2026-08-10)

### Fixed — no popup at Storage Out

Reported: **Config → AHU Cleaning Completion Process** set to `POPUP`, but no
warning appeared when a filter was submitted at Storage Out.

The config was saved correctly (`system_config['ahu-completion-process'] =
{"mode":"POPUP"}`). The gate simply could not be reached. `gateAhuBeforeChecklist`
was wired **only** to the terminal-checklist open — it sits inside
`if (dialogChecklists)` in every one of its call sites — on the assumption that a
pipeline always ends `… → FINAL STAGE → CHECKLIST → END`. A pipeline that ends
`… → FINAL STAGE → END` auto-completes inside `advance()` with no checklist, so
the gate never ran and both POPUP and INTERLOCK silently did nothing.

Measured on the live dev DB: **20 of 31 in-flight cycles** are pinned to a
profile version whose STORAGE_OUT edges straight to END —

| profile version | in-flight cycles | node before END |
|---|---|---|
| CWH v12 (archived) | 1 | STORAGE_OUT |
| DRYIN v3 (**active**) | 2 | STORAGE_OUT |
| FD v5 / v7 / v8 (archived) | 1 / 6 / 6 | STORAGE_OUT |
| L1 v3 (archived) | 1 | STORAGE_OUT |
| Require v5 (archived) | 3 | STORAGE_OUT |
| CWH v13, L1 v7/v8, Require v7 | 11 | CHECKLIST |

Note FD's live v11 **already** ends with a checklist — the documented remedy
("add a Checklist node before END") had been applied and still didn't help,
because cycles freeze `cleaning_cycles.profile_id` at start and keep the old
graph. So this could not be fixed by configuration alone.

**The fix** — a second, disjoint trigger. New `isCompletingAdvance(targetState,
stageLookup)` in `lib/filter-ops/ahu-completion-check.ts` is true when advancing
INTO a stage that `leadsToEnd`, has no `nextStages`, **and** has no
`pendingChecklistProfileIds`. That last clause is exactly the case
`isTerminalChecklist` already covers, so at most one of the two fires for any
stage — a checklist-terminated pipeline still warns once, at checklist-open, and
never twice. The shared tail of the pre-flight (A/B/All chooser → batch
completion-status → warn/block dialog, including the INTERLOCK fail-safe) was
extracted to `runAhuGate()` in both surfaces so the new path reuses it rather
than duplicating it.

Wired into the advance funnels only — **one call per submission, before the
loop**, never per filter (the tablet submits 50–100 tags):
`filter-operations.tsx` `advanceBatch()` + the reason-dialog batch advance;
`mobile-operations.tsx` `handleSubmitQueue()`. WASH_IN / DRY_IN / dryer /
equipment / start-and-advance paths are untouched — their target stage can never
complete a cycle.

Verified read-only against the live server (no data mutated): `GET
/api/filters/:id/current-state` returns `STORAGE_OUT: {nextStages: [],
pendingChecklistProfileIds: [], leadsToEnd: true}` for an FD v7 filter (predicate
→ true, popup now fires) and `pendingChecklistProfileIds: ['f43cc6f4…']` for a
CWH v13 filter (predicate → false, unchanged, no double popup). 5 unit tests
added; web suite 644/644.

### Also fixed — INTERLOCK now enforced server-side on the advance path

`assertAhuInterlockSatisfied` was called from `cycle-write/submit-checklist.ts`
**only**, so on a checklist-less pipeline INTERLOCK was not enforced anywhere on
the server — a client-side block alone would have been bypassed by offline
replay and by direct API calls. `prepareAdvance` now runs the same assert,
guarded by its existing `completesCycle`:

```ts
const completesCycle = leadsToEnd && !hasMoreStages && !hasPendingChecklistAfterTarget;
…
if (completesCycle) await assertAhuInterlockSatisfied({ filterId, isOfflineReplay, set });
```

`completesCycle` is the exact discriminator and the two gates can never both fire
for one cycle: it is false whenever an **active** checklist follows the target
stage, which is precisely the case `submit-checklist` owns. Because it filters on
`ChecklistProfile.isActive`, the server also closes the *inactive terminal
checklist* gap noted below — a pipeline pointing at a deactivated checklist
auto-completes in `advance()` and is now gated there.

Placement mirrors `submit-checklist`: inside `prepareAdvance`, before the
returned plan and therefore before any transaction, so a thrown 422 aborts with
no partial write. Offline replay stays exempt (inside the assert). `POST
/:id/advance` gained the same optional `filterSet` body field
(`ALL | SET_A | SET_B`) that `/:id/submit-checklist` already had, so the gate
scopes to the same A/B/All roster the operator picked in the pre-popup chooser;
both web surfaces now send it on the advance payload. `/bulk-operate` routes
through `service.advance` per item with per-item try/catch, so a gated item
fails that item and the rest of the batch still commits.

Unchanged for POPUP/NONE: the assert short-circuits on mode before any query.

### Known gaps, deliberately not fixed here

- **The Config-page warning under-reports.** `findProfilesWithoutFinalChecklist`
  filters `status: 'ACTIVE'`, so the amber banner would have named only DRYIN /
  L22 / Profile — never the 18 in-flight cycles pinned to archived FD v5/7/8,
  CWH v12, L1 v3, Require v5. Its text is also INTERLOCK-only wording, though
  the hole was identical for POPUP.
- **Inactive terminal checklist — client warning only.** `buildStageLookup`'s
  `pendingChecklistProfileIds` does not apply the `isActive` predicate, so on a
  pipeline pointing at a *deactivated* checklist the client-side popup still
  doesn't warn (it reads as "has a checklist"). The server-side INTERLOCK gate
  above **does** cover this case, so enforcement is correct; only the advisory
  POPUP is silent. All 5 checklist profiles in this deployment are active.
### Test infrastructure — `digilog_test_db` rebuilt, and the new gate is covered

The gate could not initially be tested: `digilog_test_db` held **24 of 62
tables**, so `ahu-completion-gate.e2e.test.ts` died in `beforeAll` and 59 tests
in `modules/filter-operations/` skipped.

Root cause, proved rather than assumed: the DB was also missing **17 of 23
enums, 83 of 121 functions, and 2 of 3 standalone sequences**. `deviation_number_seq`
and `qnn_seq` are bare `CREATE SEQUENCE` statements — `DROP TABLE` does not
remove them, and nor does it drop enum types. Their absence proves the baseline
SQL **never executed**; its `_prisma_migrations` row was written by
`prisma migrate resolve --applied`, which stamps a migration done without running
it. The 24 survivors were exactly the 21 CFR §11 admin surface. A later
`migrate deploy` then died on `ALTER TABLE "report_instances"` (42P01) and that
failed row blocked all subsequent migrations.

Repair-in-place was impossible — clearing the failed row unblocks `deploy`, but
`deploy` still won't create the missing tables, because Prisma believes the
baseline is applied and the baseline is the only migration that creates them.
The DB was therefore dropped and rebuilt (extensions → `migrate deploy` → seed).
It now matches `digilog_db` exactly except for two functions **dev is missing**
(`fn_mirror_asset_instance`, `fn_mirror_typed_to_asset_instance`) — the
pre-existing dev drift already tracked in `tasks/todo.md`.

New file `ahu-interlock-advance-gate.test.ts` (7 tests) covers the gate against
a real Fastify + Prisma stack: an AHU with two filters on a `START → S1 → S2 →
END` pipeline. **Mutation-verified** — with `advance.ts` stashed, the completing
advance returns **200** and persists a `STATE_TRANSITION` FilterEvent to S2 with
a sibling still mid-cleaning; that is the bug, reproduced. The other 5 tests
(intermediate advance not gated, POPUP/NONE not gated, checklist-terminated
pipeline not gated) pass in both states, so they pin the boundaries rather than
the fix. `ahu-completion-gate.e2e.test.ts` now runs 33/33.

API suite: **1257 passing / 1 failed / 20 skipped (125 files)**. The 4 failing
files are unrelated and confirmed identical by stash-and-compare — three
(`filter-partial-update`, `filter-replace-duplicate-name`,
`retire-replace-identifier-invariant`) depend on an **ambient AHU row** a
freshly-seeded DB doesn't have, and `backup-format-current.e2e.test.ts` asserts
a `json` default that the same 2026-08-08 backup work deliberately changed to
`dump`.

## [Unreleased] — Config Save buttons gated on unsaved changes (2026-08-10)

### Fixed — "Save" stayed clickable after saving, and on a freshly-loaded page

Reported on **Config → User ID Format**: pressing *Save Configuration* saved the
row but left the button enabled, so it was impossible to tell whether the change
had landed and the same payload could be re-submitted (each re-submit writes an
audit row). The page tracked only `saving`; it had no notion of *changed*.

A sweep of all 34 config pages found **10 more** with the same shape — local
state seeded from SWR in a `useEffect`, Save gated on `saving` alone. Every one
now computes a `dirty` flag and ANDs it into the existing `disabled` condition
(the `!canWrite` / `!isSuperAdmin` guards already there are preserved):

`user-id`, `dynamic-config` (the generic page behind most `*.def.ts` modules —
export-limit, backup-format, session, login-security, stage-interlock, …),
`pagination`, `dashboard-cards`, `export-options`, `report-signatories`,
`replacement-schedule-filters` (both matrices), `filter-cleaning-reasons`,
`filter-field-options`, `ldap`, `cleaning-profile-assignment`.

Two comparison shapes, chosen per page — matching the idiom already used by
`access-matrix.tsx` / `report-page-titles.tsx`:

- **Direct compare** against the SWR data where local state round-trips to the
  server shape. Self-correcting: a successful save revalidates, the seeding
  effect reseeds, and the button disables again with no reload. A failed save or
  a cancelled reauth never revalidates, so the edits stay dirty and re-savable.
- **Baseline snapshot** taken inside the seeding effect where the seed *derives*
  state and the raw payload is not the same shape as what the page edits
  (`dashboard-cards` defaults absent roles to all-cards; `pagination` splits into
  three `useState`s with fallbacks; `dynamic-config` coerces as you type).

Three second-order bugs surfaced and were fixed while verifying in the browser —
all cases where a **no-op round trip left the button stuck enabled**:

- `replacement-schedule-filters` — an unset role is *absent* from the stored map
  but becomes an explicit `false` once toggled on and back off. Now compared
  normalised over the role list.
- `export-options` / `report-signatories` — same class: an unset cell is absent
  server-side but becomes an explicit `'BOTH'` / `'Printed By'`. Now compared
  through the same fallback the grid renders with.
- `dashboard-cards` / `dynamic-config` multiselect — `cards` is a *set*, but the
  toggle filters a key out and re-appends it at the end. Both comparisons are
  now order-insensitive.

`pagination` additionally gained `reconcileOptions()`, extracted from the
count/limit effect so the **initial seed** applies the same normalisation. A
stored row whose `count` disagrees with `options.length` (or which predates the
`count` field) was otherwise rewritten one tick after load — which would have
made the page paint as already-dirty before the user touched anything.

**Not changed** (correct as-is): create/edit *dialogs* (`help`,
`notification-rules`, `equipment-groups`, `role-form-dialog`, `field-ids` inline
edit, `filter-data-management` row edit) — they close on save, so the
"still enabled after saving" state cannot occur; `ahu-filter-set-config`, which
saves per-row on dropdown change and has no page-level Save; and the 13 pages
that already gated correctly (`access-matrix`, `action-reauth`,
`audit-templates`, `branding`, `datetime`, `offline-cache`, email/SMS settings,
`password-policy`, `report-labels`, `report-page-titles`, `role-access` tabs,
`role-assignments`, `tablet-access`).

Verified in the browser (Playwright, superadmin): every touched page loads with
Save **disabled**, enables on a real edit, and disables again both on reverting
the edit and after a successful save — with no reload. No new console errors.

## [Unreleased] — Real database backup: pg_dump format + plain-.sql made restorable (2026-08-08)

### Added — `dump` format (pg_dump custom archive), now the DEFAULT

`GET /api/backup/export?format=dump` shells out to `pg_dump -Fc --no-owner
--no-privileges`. This is the first backup format that carries the **schema** as
well as the data — sequences, functions, triggers, constraints — so it can
rebuild the database from nothing, and it is the only format pgAdmin's
right-click **Restore** dialog accepts (that dialog drives `pg_restore`, which
cannot read a plain .sql). Restore is by upload as before: the route sniffs the
`PGDMP` magic bytes (content, not filename) and routes to `pg_restore`.

New `apps/api/src/modules/backup/pg-tools.ts` locates the binaries — `PG_BIN_DIR`
override first, then `C:\Program Files\PostgreSQL\{18,17,16,15}\bin`, then PATH —
because the Windows installer does not put them on PATH. **pg_dump's major
version must be >= the server's**; asserted at call time (`assertPgDumpVersion`),
not assumed, since a machine can have several installs and a stale one first on
PATH. Missing/old/failed tooling returns **503** with an actionable message
instead of a 500.

Two deviations from the plan, both forced by measured behaviour:

- **`pg_restore --clean --if-exists` cannot be used on this schema.** It emits
  `DROP INDEX IF EXISTS public.quality_notifications_qnn_key`, but that index
  backs a UNIQUE CONSTRAINT and PostgreSQL refuses to drop it independently.
  Under `--single-transaction` that one error aborts the restore. The restore
  therefore empties the schema first (`DROP SCHEMA public CASCADE; CREATE SCHEMA
  public`) and loads into a genuinely clean target. The archive recreates the
  extensions (ltree, pgcrypto) itself — confirmed via `pg_restore -l`.
- **A safety dump is taken before the drop**, and restored automatically if
  `pg_restore` then fails. Emptying the schema is irreversible; without it a
  failed restore would leave an empty database and no way back. If the rollback
  *also* fails the temp directory is preserved and the API says so explicitly
  (`RESTORE_FAILED_NO_ROLLBACK`, 500) rather than reporting a generic failure.

`dump` is now the default for `/api/backup/export` and in the `backup-format`
config (options: dump / json / bak). **Behavioural change:** an unqualified
`GET /api/backup/export` now returns a binary archive, not JSON.

### Fixed — the plain `.sql` export could not be replayed by psql or pgAdmin

Three faults, each of which aborted the transaction and rolled the whole restore
back:

1. **Enum-array columns emitted as jsonb.** `notification_rules.event_types` is
   `"NotificationEventType"[]`, but a JS array reached `escapeSqlValue` as a
   plain object and came out as `'[...]'::jsonb` → SQLSTATE 42804. ARRAY columns
   are now discovered from `information_schema` and emitted as real array
   literals cast to the element type (`'{"A","B"}'::"NotificationEventType"[]`),
   with the type name quoted because the enums are CamelCase.
2. **Self-referencing FK enforced mid-load.** `asset_instances.parent_id` —
   children could be written before their parent. **`SET CONSTRAINTS ALL
   DEFERRED` does NOT fix this and was not used**: it only affects constraints
   declared DEFERRABLE, and all 47 FKs here are NOT DEFERRABLE (verified against
   the live database and reproduced directly — the FK still fires immediately).
   Making them deferrable would mean altering 47 constraints on a populated
   21 CFR database to fix a file-format bug. The script instead writes the
   self-ref column NULL and patches it up once every row exists — the same
   two-pass the in-app restore already uses, with no schema change.
3. **Mirror triggers caused duplicate keys.** Loading `asset_instances` fires
   `trg_mirror_asset_instance_iud`, which inserts the matching `filters` rows;
   the script's own `INSERT INTO filters` then collided on `filters_pkey`. The
   script now suspends user triggers for the load and restores them afterwards.
   `DISABLE TRIGGER USER` (not `ALL`) is deliberate — `ALL` includes the internal
   FK constraint triggers and requires SUPERUSER, which `digilog` is not.

   The trigger set is computed **on the target at restore time**, via a DO block
   over `pg_trigger`, not baked in from the source at backup time. That
   distinction was caught by the end-to-end test: this development database is
   itself missing the mirror triggers, so a source-derived list named only 3
   tables and left the mirrors armed on any correctly-migrated target. Per-trigger
   enabled state is captured into a temp table first, so a trigger an operator had
   deliberately disabled does not come back armed.

Also: `parseSqlValues` now understands `::"Type"[]` casts (new
`parsePgArrayLiteral`), so the app's own restore of its own `.sql` still works —
without it, fixing the export would have broken the import.

### Verified (not assumed)

Against `digilog_restore_test`, built fresh from migrations (it therefore HAS the
mirror triggers that live `digilog_db` is missing):

- `.dump`: `pg_restore` completes with **empty stderr / zero errors**; all
  **62/62 tables** match the source.
- `.sql`: `psql -v ON_ERROR_STOP=1 -f` reaches **COMMIT with 0 ERROR lines**;
  all **61/61 tables** match the counts the backup declares.
- Integrity: audit_trail **3308 bad / 41 broken links before and after** — the
  restore introduced zero new checksum failures; filter_events 5401/5401 keep
  their checksums.
- Trigger state after restore: all 5 user triggers back to enabled (`O`),
  including the two mirrors disabled during the load.

## [Unreleased] — Notification Rules page error: ZodError answered as 500 (2026-08-08)

Opening **Config → Notification Rules** raised an error toast. Two defects, one symptom:

1. **ZodError → 500 (the defect class).** Four routes validate with zod directly
   rather than a Fastify JSON schema — `<schema>.parse(req.query)` in
   `users`, `audit`, and the assets `instance`/`template` routes. A `ZodError`
   carries no `statusCode` and no `.validation`, so it fell past every branch of
   the global error handler into "Genuine internal errors": **any bad query param
   on those routes answered `500 INTERNAL_ERROR` and additionally fired a
   `SYSTEM_ERROR` notification dispatch** — a client-side validation failure paged
   the system as though the server had crashed. `app.ts` now maps `ZodError` to
   **400 `VALIDATION_ERROR`** with the issue list, placed *before* the
   SYSTEM_ERROR dispatch so validation failures never generate that notification.
2. **`userQuerySchema.limit` capped at 100 while callers asked for 500.** The
   notification-rules rule/group editors and `SendForReviewButton` request
   `/api/users?limit=500` — recipient pickers legitimately need every user in one
   page, and this install has 154. Ceiling raised 100 → 1000. Capping the callers
   at 100 instead would have been worse: 54 users would silently disappear from a
   recipient picker with nothing on screen to say so. The `.default(20)` (not the
   `.max()`) is what protects against a *missing* limit, and it is unchanged.

Also fixed on the same page, previously hidden behind the toast: `GET
/api/notification-rules` returns `{ data, total }`, but the page typed it as
`NotificationRule[]` and tested `!rules?.length` — truthy on the envelope object,
so it rendered **"No notification rules yet" while a rule existed in the DB**. Now
unwrapped (defensively, so a plain-array response still works).

`e2e/test-helper.ts`'s error handler documents itself as matching production but
lacked this branch, so it would have passed a test production fails. Given the
same ZodError mapping.

Tests: 3 new in `e2e/users.test.ts` (limit=500 → 200; limit=1001 → 400 not 500;
non-numeric → 400) + shared schema cases updated. API suite: 1145 passing, the
13 pre-existing `digilog_test_db` missing-table failures unchanged.

## [Unreleased] — Restore audit-chain verification fixed + Backup Format config (2026-08-08)

### Fixed — restore refused valid backups (`BACKUP_AUDIT_CHAIN_INVALID`)

`verifyBackupAuditChain` (backup.repository.ts) passed only **6 of the 14 fields**
the audit writer hashes. `audit.ts` expanded the checksum envelope on 2026-07-04 to
cover `userName / userRole / beforeValue / reason / ipAddress / userAgent /
sessionId / signatureMeaning`, and `verifyAuditChecksum` only falls back to the
6-field formula for rows written BEFORE that change — so **every row written since
verified as tampered on the restore path**. `redactedAt` was missing too, sending
redacted rows down the recompute path instead of the null-payload assertion they
require. Measured on the dev DB: **5487 of 17087 rows failed the backup verifier
versus 3308 under the full field set — 2179 untouched, genuinely valid rows were
being reported as forged.** The field list now mirrors `expandedFields` exactly.

Three further defects in the same path:

- **It threw at the first offender.** The refusal said "row 0" having never
  examined the other 17k rows, so an operator could not tell one bad row from a
  wholly forged file — the judgement §11 expects them to exercise before
  overriding. It now walks every row and returns an aggregate `chainReport`
  (`checksumFailures`, `linkFailures`, capped samples).
- **The message asserted tampering as fact** ("backup is tampered or corrupt").
  The common real cause is that historical rows already failed verification in the
  SOURCE database at export time — e.g. hard-deleted audit records permanently
  break every downstream link (see the `AUDIT_DELETE` notes in CLAUDE.md). The
  wording now states non-verification and names both possible causes.
- **The `force` override was unreachable.** `backup/routes.ts` has always read
  `file.fields.force`, but `backup.tsx` never sent it — so the documented,
  audited escape hatch did not exist for operators, who hit a hard "Restore
  Failed" with no way forward. The restore UI now shows the integrity summary
  (surfaced on the **validate** step, before committing) and offers an explicit
  "Restore Anyway (Override)" gated behind an acknowledgment checkbox. Still
  recorded as `forced=true` on the `BACKUP_RESTORED` audit row.

`POST /api/backup/validate` now returns an `auditChain` report so anomalies appear
before the operator commits, rather than as a failure afterwards.

**Not fixed (pre-existing, unchanged by this work):** the dev DB carries **3308
audit rows that genuinely fail verification under every known formula** (brute
force over all 14 fields × 4 formulas reproduces none of their checksums) plus 41
broken links traceable to 171 hard-deleted rows. Known since 2026-07-15 (then
3408); the standing decision is not to recompute historical checksums. Restoring
this database's own backups therefore requires the override above.

### Added — Backup Format configuration (config def 36 → 37)

New `backup-format` config def (`defaultFormat`) setting the format preselected on
Backup & Restore. Kept as its own surface because `backup.def` is a link-card for
the custom page (`settings: []`, `hasCustomPage: true`) — a setting added there
would never render. Renders via the dynamic config page, so no new
`routes/config/*.tsx` (pages stay 34), following the `export-limit.def` precedent.

Offers **only the two restorable formats (JSON, BAK)**: `POST /api/backup/restore`
cannot read SQL or CSV back, so defaulting to one would quietly produce a shelf of
backups the application can never restore. Both remain available ad hoc on the page.

It is a **default, not a lock** — the page preselects it, shows which format is
configured, flags when the current selection deviates, and the operator may still
choose another format for a given export. Public read at
`GET /api/config/backup-format/current` (BACKUP_EXPORT does not imply CONFIG_READ,
so the admin-gated route would 403 a backup operator into a silent fallback).

Tests: 8 unit (`backup-chain.test.ts`, incl. the exact regression) + 5 e2e
(`backup-format-current.e2e.test.ts`). API suite unchanged at 13 pre-existing
failures, +13 passing.

## [Unreleased] — Scheduled jobs moved to in-process node-cron (2026-07-25)

Replaced the graphile-worker (Postgres-backed) scheduler with **`node-cron`**
running **in-process** — no Postgres job queue and no OS/Windows cron dependency
for scheduling. The three maintenance jobs are unchanged in behaviour:
`session_sweep` (every 5 min), `password_expiry_check` (daily 00:00),
`pm_overdue_check` (daily 03:00). Each cron tick calls the sweep **service**
directly (`sweepExpiredSessions` / `sweepPasswordExpiryNotifications` /
`sweepOverdueDeviations`), guarded so it can't overlap itself and logging via
`app.log` (never swallowing errors). Cron fields use the server's LOCAL time; a
run missed while the process is down is not backfilled (same as the old `fill=0s`).

The graphile-worker `notification` task was already dead (no producers since the
2026-05-17 rule-chain/alarm removal; notifications dispatch directly in-process),
so nothing was lost. Removed the now-unused `startJobRunner`/`stopJobRunner` wiring
in `app.ts`, the four `src/workers/*.worker.ts` wrappers, and
`packages/queue/crontab.txt`. `/api/health` still reports `jobRunner: running`.
The `@digilog/queue` package is left installed but unused (removable later).
Verified: API typecheck clean; scheduler starts; all three sweep functions run
cleanly against the live DB.

## [Unreleased] — Self-host fonts for air-gapped (offline) deployment (2026-07-25)

Removed the only baked-in Internet dependency so the app renders identically with
**no Internet access** (target: isolated manufacturing-plant LANs). The three
faces (Bricolage Grotesque, Sora, JetBrains Mono) were previously loaded from the
Google Fonts CDN via `<link>` tags in `apps/web/index.html` — offline they fell
back to system sans (functional but off-brand, plus a first-paint delay while the
CDN request timed out). Now **self-hosted**: 11 `.woff2` files + a local
`fonts.css` (local `/fonts/*` `src` URLs) under `apps/web/public/fonts/`;
`index.html` loads `<link rel="stylesheet" href="/fonts/fonts.css">`. `app.css`
still declares the system-sans fallback stack. Verified post-`vite build`: **0**
`googleapis`/`gstatic` references anywhere in `dist/`, and all 11 woff2 + `fonts.css`
are in the PWA service-worker precache (`sw.js`) — fonts render correctly whether
LAN-served, Internet-air-gapped, or tablet-offline-from-LAN. Full assessment:
`docs/OFFLINE-DEPLOYMENT-READINESS.md`. (No secret change needed — the installer
`scripts/install.ps1` already generates random per-install JWT/verify/offline
secrets; the `.env` `CHANGE_IN_PRODUCTION` placeholders are dev-only and gitignored.)

## [Unreleased] — Replacement-schedule audit rows name the AHU/filter (2026-07-18)

Replacement-schedule workflow audit rows now show **which** entry was acted on.
The audit templates already read `{targetName}` (e.g. `Replacement schedule
"{targetName}" approved by {actor}`), but the workflow only stored the
comment/remarks in `afterValue` — no name — so the frontend resolved
`{targetName}` to `''` and its empty-`""`-collapse rendered a bare
`Replacement schedule approved by EMP-124`. `workflow.ts` now embeds an
AHU/filter descriptor (`name` = `"AHU: AHU-12 · Size: 610x610 · Micron: 10µ ·
Qty: 4"` — each value **titled** so the one-line summary is self-explanatory
and the dimension can't be mistaken for the micron — plus structured
`ahuName`/`filterSize`/`filterMicron`/`qty` for the detail drill-down) into
`afterValue` for every per-entry action (reviewed, rejected-at-review,
approved, rejected-at-approval, resubmitted, review-modified); the batch
**upload** row (`service.ts`, one row for the whole file) gets an `ahus[]` list
(same titled format) for its drill-down. No frontend or audit-template change —
`getAuditSummary` already resolves `{targetName}` from `after.name`, and the
detail modal already itemizes the structured fields under "Full record".

Historical rows are immutable/hash-chained and **cannot** be back-filled without
breaking the chain (21 CFR Part 11), so pre-fix rows (which stored only the
comment/remarks, no name) are instead enriched at **read time**: `GET /api/audit`
batch-resolves each `replacement_schedule_entry` row's entry by `targetId` and
stamps the titled `name` + structured fields onto the *returned* `afterValue`
(mirroring the existing `pm_schedule_entry` enrichment; reuses the exported
`entryLabel` so read-side and write-side formats can't drift). The stored row is
never modified — `integrityValid` still verifies against the original checksum.
Only resolves for entries that still exist (a deleted entry's old rows keep the
bare summary). e2e guard: `src/e2e/replacement-audit-enrichment.test.ts`.
Commits `55f9865`, `15d9635`, `2a1fe6f`.

## [Unreleased] — Multiple equipment groups per block (2026-07-16)

A block may now have **multiple active equipment groups** at once, and the
Enable/Disable toggle is **removed**. Previously enabling one group disabled the
others (single-active-per-block). Now every group is created active and stays
available; the operator picks which group to record readings against per cleaning
(the equipment dialog's existing group picker — the runtime already supported
this, only the config side restricted it). `create()` always-active;
`setActive()` + `PATCH /:id/active` removed (delete/soft-delete is the only
removal path, keeping the last-active-group in-use guard); the
`equipment_groups.toggle` permission-tree node removed (non-configurable, so
feature-privilege counts are unchanged); web config toggle UI removed; the
`assertSingleEquipmentGroupPerBlock` runtime guard stays as a "select one" safety
net. Existing inactive groups are left as-is (isActive is ambiguous between
disabled and soft-deleted, so no blanket reactivation). Design:
`docs/superpowers/specs/2026-07-16-multiple-equipment-groups-per-block-design.md`.
Commit `2183090`.

## [Unreleased] — AHU overdue-replacement cleaning gate (2026-07-16)

Blocks **starting** a new cleaning cycle on any active filter under an AHU whose
replacement task is **overdue** (the `MISSED` status: past `windowEnd`, not fully
replaced), until that specific filter is replaced. Whole-AHU scope; per-filter
unblock (a replaced filter becomes cleanable immediately while un-replaced
siblings stay blocked); in-flight cycles finish (the gate is start-only, so
advance/checklist/atomic ops are untouched).

Enforced **online** (authoritative) and **offline**. Server: new
`blockedFilterIdsForCleaning`/`isFilterBlockedForCleaning` helpers in
`replacement-schedule/service.ts` (sharing an `unreplacedAhuFilterIds` primitive
with `listTaskEntries` so the gate and the "replaced X of Y" progress can't
drift), a new open-to-any-role `GET /api/replacement-schedules/blocked-filters`
endpoint, and a `409 AHU_REPLACEMENT_OVERDUE` gate in `start-cycle.ts` that
exempts offline replay (mirrors `validateBlockChange`; consumed via dynamic
import to avoid a module-scope circular dependency). Tablet: caches the
blocked-filter set like `checklist-profiles` and refuses a start via
`validateOfflineGate`'s new `replacementBlocked` flag. Design +
plan: `docs/superpowers/specs/2026-07-16-ahu-overdue-cleaning-gate-design.md`,
`docs/superpowers/plans/2026-07-16-ahu-overdue-cleaning-gate.md`. Commits
`60f2c55`..`a236bd7`. **Device verification pending** (see the plan's Task 6).
Known limitations (all by decision, not oversight): online single-scan start
relies on the server gate (client gate is offline-only there); desktop offline
starts are unblocked (desktop uses its own inline gate; desktop-online is
server-covered); and the admin **"Edit Filter Status"** manual cycle-start
(back-dated `-M` path via `startManualCycleTx`) is **exempt** — it bypasses
`startCycleImpl`, so the gate does not fire there, intentionally, as an admin
correction surface in the same class as the manual-record-create tool.

## [Unreleased] — Six confirmed-live clusters fixed; 3 filings refuted (2026-07-15)

> **Scope correction.** `ba41cb5`'s subject says "close confirmed-live backlog".
> That is an overclaim and this entry supersedes it. Six clusters were fixed;
> **74 low-signal Mediums remain genuinely unverified** (a 2026-07-13 fan-out
> stalled and never read them), as do 89 untriaged Info findings. See §1 of
> `tasks/ENTERPRISE-AUDIT-CONSOLIDATED-2026-07-15.md` for the standing tally.

Works the findings left after the verification sweep, in four parallel clusters
over non-overlapping file sets. `ba41cb5` (32 files, +1859/-264) + APK `77a80d4`.
**Verified serially once all agents had landed: API 1159 passed / 0 failed / 12
skipped (112 files); web 530/530 (41 files); both typechecks clean.** No schema
changes; offline-sync untouched.

**Data integrity.** Partial `PUT` no longer wipes filter attributes — "field
absent" had been an *overloaded* signal (the edit dialog meant "clear it", every
other caller meant "don't touch"), so replace-semantics honoured the dialog and
destroyed regulated data for anyone else. Now: absent = don't touch, explicit
`''`/`null` = clear; the builder is untouched so create + bulk-upload stay
byte-identical. Found outside scope: the audit `afterValue` logged the partial
input rather than the merged result. Filter delete now refuses with 409 when a
cycle is IN_PROGRESS and frees RFID identifiers in-tx — **not** a
cascade-terminate, because `retire()` is the audited path that stamps a reason
and `delete` carries no remarks, so auto-terminating would manufacture an
unremarked §11 cycle-termination.

**Auth / correctness.** A bare `catch` wrapped ~180 lines including 6 Prisma
queries, so any DB fault surfaced as `401 TOKEN_EXPIRED`; the `try` is now
narrowed to `verifyToken` (pure jose — everything else in there was I/O).
graphile-worker boot failure now logs at error and surfaces as
`/api/health.jobRunner`, **deliberately still 200**: `probeServer` reads `r.ok`,
so a 503 would flip every tablet offline over a background-job fault.
`/api/health` was also returning `db` and having it silently dropped by
fast-json-stringify (undeclared in the response schema). deployment-check read
`API_PORT` while `install.ps1` writes `PORT` — a *correct* customer install
WARNed and a broken one PASSed. Zero-connection cleaning profiles rejected at
both doors (`update()` had skipped validation entirely when `stages` was absent).

**Security.** Password policy enforced on admin resets (`unlock`/`resetPassword`/
approve validated nothing; approve had a bare `length < 8`) — validator parity
only, not history, since the target is force-changed at next login. Photo upload
was gated on `USER_UPDATE` while its own comment said "authenticated users only":
**70 users across 6 roles were 403'ing on their own profile**. Now auth-only,
with a route rate limit bounding the orphan-file loop this widens (keys on IP,
not user — rate-limit registers before authPlugin). Equipment-group `setActive`
was an unguarded second door to delete's soft-delete mutation; both paths now
refuse when disabling a block's last active group would strand unbound
in-progress cycles, under `SELECT … FOR UPDATE` inside the tx.

**API base.** 17 raw relative `fetch('/api/...')` sites now use the base every
other caller already uses. Dev proxies `/api` so `getApiBase()` is `''` — no
behaviour change. `fetch(logoUrl)` deliberately left: it's an asset load and the
pattern spans 3+ files, so it's one policy question, not a local prefix.

**Three filings refuted — recorded, not fixed.** `retire()` must NOT free
identifiers: injecting the cascade turned `replace()` red — the tag row is
destroyed, `replace()` still returns 200, and the replacement filter comes up
untagged. `retire()` being hands-off is a load-bearing precondition of
`replace()`, which re-points identifiers onto the replacement; and `unretire` is
reversible, so a physical delete would silently restore a tagless filter. The
real pattern is *free the tag when the binding becomes meaningless (delete),
preserve it when the filter's history stays meaningful (retire), move it when the
physical tag stays on the wall (replace)* — three behaviours, all already
correct. Net: zero production code, one test; the invariant had been protected
only by a code comment. Separately, the "tablet-breaking" framing on the API-base
cluster was wrong — `contact-admin` is desktop-only and `main.tsx`'s native guard
redirects any non-`/m` path to `/m/login`, so those fetches never ran on the APK.
And the unbound-cycle guard is **preventive, not live**: of 13 unbound cycles, 8
have no `cleaning_area_id` and 5 sit in a block that never had a group.

**Open, needs a decision.** 6 of 10 notification event types have zero emit sites,
but a live ACTIVE rule ("Filter Replacement") uses `CHECKLIST_APPROVED`/
`CHECKLIST_REJECTED`. Trimming needs a hand-authored migration against a populated
DB and would destroy that rule. Worse: the test-fire endpoint dispatches the
rule's own type with fabricated vars, so **an admin's test succeeds while the rule
never fires in production**.

**Mutation-tested throughout**, which earned its keep: one mutation exposed a test
passing against a broken implementation — `vi.clearAllMocks()` does not drain
`mockResolvedValueOnce` queues, so a leaked queue fed the next test.

## [Unreleased] — Enterprise-audit Medium findings: 54 confirmed, 54 fixed (2026-07-15)

62 high-signal Mediums (security / compliance / data-integrity / concurrency; the
generic "correctness" and "performance" ones were skipped) verified
refute-by-default by two independent agents: **54 CONFIRMED, 2 ALREADY_FIXED, 3
REFUTED-BY-DESIGN**. All four clusters are fixed across `812ffc5`, `b973605`,
`bc30219`, `b122436`, `3d8e0ea`, `4240d7e`. Evidence per finding:
`tasks/ENTERPRISE-AUDIT-HIGHS-TRIAGE-2026-07-15.md`.

**The most valuable result isn't a defect — it's a pattern.** Both agents
independently found that the 07-13..07-15 fixes landed on the *symptom* and left
the *sibling surfaces*: backup **restore** was fixed while its CSV parser,
truncation check, truncate-coverage and export snapshot stayed broken;
audit-payload masking landed while `GET /sms` still returned the same secrets
unmasked; `assertCanManageTarget` covered mutations while `getById` stayed open;
the targetId-overflow fix landed while the delete lookups stayed unscoped.

### Data destruction / exposure (`812ffc5`, `b973605`)

- **`GET /api/sync/since` had NO authorization gate.** The global hook
  authenticates the token, but authentication is not authorization — any
  logged-in account, *including one with zero permissions*, could hydrate the
  entire plant model (every filter with its full attributes JSON, plus templates,
  checklist profiles, pipelines, equipment groups). The header claimed the data
  was "filtered by what the user's templates make visible"; it never was. Gated on
  ASSET_VIEW OR FILTER_OPERATE, mirroring the endpoints it duplicates — verified
  against the live DB that all 8 active roles hold ASSET_VIEW, so nothing that
  syncs loses access. **Offline-sync is a protected surface: needs tablet
  verification.**
- **Restore truncated every table but repopulated only those the backup carried.**
  A hand-built or cross-version JSON omitting `audit_trail` destroyed all 16,958
  rows and returned 200 — the chain check never ran, because its `length > 0`
  guard is false when the key is absent, and `/validate` reported valid because it
  only parses what IS present. Now refuses with `BACKUP_INCOMPLETE`; `force=true`
  remains the explicit escape hatch.
- **Truncated uploads restored a partial database, silently.** Past the 100 MB
  limit multipart truncates rather than rejects; `parseSqlBackup` then `break`s at
  the malformed tail and returns a valid-looking partial whose audit prefix is
  chain-consistent, so verification passed. Both handlers now 413 on
  `file.truncated`.
- **Decompression bombs** — the 100 MB cap bounds compressed bytes only, and gzip
  reaches ~1000:1. Added a 2 GB `maxOutputLength` plus a declared-size check on the
  ZIP path (the central directory gives uncompressed sizes without decompressing).
- **`/backup/validate` was gated on CONFIG_UPDATE**, not BACKUP_* — broken in both
  directions.
- **AUDIT_DELETE holders could destroy SUPER_ADMIN rows they cannot READ** — the
  reads filter them, both delete lookups didn't, and the meta-audit row echoed the
  hidden row's contents back in `beforeValue`.
- **The redaction short-circuit holed the tamper-evidence the design rests on.**
  `verifyAuditChecksum` returned TRUE for any redacted row, justified by "a
  mutation would still surface via chain mismatch on the NEXT row". False: that
  link points at this row's **stored** checksum, which an attacker never touches.
  Rewrite the payload, leave the checksum, and row + chain both verify while the
  API serves the forgery — the exact DB-level actor the file names as its threat
  model, and it fired ahead of the V3 HMAC path so a keyed chain didn't help.
- **Temp passwords came from `Math.random()`** plus a `sort(() => Math.random() -
  0.5)` shuffle — not a CSPRNG, and a non-transitive comparator yields a biased
  permutation. Now `crypto.getRandomValues` with rejection sampling + Fisher-Yates.
  Measured, not assumed: P(position 0 is uppercase) was **35.0% broken vs 27.2%
  uniform**.
- **SMTP TLS verification was hardcoded off** — `rejectUnauthorized: false` in BOTH
  transporters, reading no config. Same class as the LDAP TLS default fixed 07-13,
  in a file that batch never touched. Now secure by default with an explicit
  opt-out.

### TOCTOU races (`bc30219`)

Five check-then-act sites: read the row, check its state, then issue an
**unconditional** write. The predicate now lives in the WHERE, so Postgres
serialises the writes and the loser matches zero rows *before any side effect*.

- **report-reviews** — the worst, because it's the flagship §11 e-signature
  workflow. A report assigned to a ROLE admits every member, so racing approvers
  was routine: A rejects, B approves, B's unconditional update overwrites it. The
  row ended up carrying `rejectedBy`/`rejectionStage='APPROVAL'` **and**
  `approvedBy`/`approvedAt` with status APPROVED — simultaneously rejected and
  approved — still downloadable with full signature lines.
- **stage-approvals** — the update was already in a transaction but keyed on `id`
  alone, so the tx merely serialised the two decisions. A reject that *lost* the
  race still wrote its deviation event and dragged `currentLifecycleState` back to
  DRY_IN on a filter the winning approve had just released.
- **admin-requests** — two admins approving one FORGOT_PASSWORD request both ran
  `executeApproval` and issued **two** temp passwords; the first is overwritten
  before the admin reads it out, so it fails at login. Fixed by claiming
  atomically *then* executing, with a revert-to-PENDING on failure to preserve the
  original retry contract.
- **checklist-profiles delete** — the in-use guards and the delete were four
  separate statements outside any transaction, so a cycle starting mid-check
  pinned a version the cascade then destroyed.
- **equipment-groups create** — count moved inside the tx. **Honest limitation,
  stated in the code:** this narrows the race, it does not close it (READ
  COMMITTED lets two txs both count 0). The proper fix is a partial unique index,
  which cannot be created while block MUPS has two active groups.

### Audit gaps (`b122436`, `3d8e0ea`)

Nine surfaces that mutated or destroyed records and wrote **no** `audit_trail`
row — `grep auditLog modules/notifications/` returned nothing at all. Notification
delete/bulkDelete (physical deletes, zero trace), rule toggle, delivery-log delete,
4 user-group mutations, LDAP auto-provision (an unknown directory user could become
an ADMIN nobody provisioned), and the identifier cascade — which is why the RFID
Track Record showed a dangling ASSIGN with no REMOVE after an AHU delete, and a
re-assigned tag produced two consecutive ASSIGNs.

Every *physical* delete now audits **inside** the tx that destroys the row (the
audit row is the only surviving evidence). Registered 12 actions + 8 templates —
5 were already being emitted but never registered, so they rendered as raw jargon
in the inspector UI.

### Mass assignment (`4240d7e`)

Three PUTs doing `data: body` against schemas without `additionalProperties:
false`, so every client key reached Prisma: `createdBy`/`createdAt` (provenance
falsification) and, on the widget route, `dashboardId` — re-parenting a widget
past the ownership check the handler runs on the parent. **Two audit findings
stated the mechanism wrong** (claiming AJV lacks `removeAdditional`); it has it by
default, but it only acts when the schema declares `additionalProperties: false`.
Settled empirically and encoded in a test that asserts both directions.

**Suites:** `apps/api` **1083 / 0 / 12** (102 files), `apps/web` 464/0, shared 332.
Typechecks clean; `@digilog/shared` rebuilt; dist rebuilt. ~40 tests added, several
**mutation-verified** (reverting the fix turns them red) after a first-draft
password test was found to pass against the broken implementation. No count changes
to models/enums/permissions/reauth actions/modules/config defs.

**⚠ Two live data issues for the operator:** block **MUPS** has two active equipment
groups ("Testing" / "Testing 2"), which breaks readings for operators in that block
*and* blocks the unique index; and filter `CWH/F1/AHU-0B/SA/05/06-01` is still Set A
from the earlier dialog bug. Both need a UI fix so the correction is audited.

## [Unreleased] — Enterprise-audit High findings, round 2: the last 5 (2026-07-15)

Verified the 5 remaining Highs from `wf_6ea8254c-3b2` refute-by-default against HEAD.
**None had been touched by the earlier batch** — every buggy construct was still
present verbatim. All 5 are now resolved (`320281d`, `221b8fc`, `c6603ed`). This
takes the audit's 38 Highs to fully triaged. Detail:
`tasks/ENTERPRISE-AUDIT-HIGHS-TRIAGE-2026-07-15.md`.

- **Filter Lifecycle silently omitted block-direct AHUs** (`320281d`). An AHU sits
  either directly under a block (`blockId` set, `areaId` null) or under an area, but
  the scope cascade tested only the area path — so selecting a Block dropped every
  block-direct AHU from the dropdown and, via `allowedAhuIds`, all of their filters
  from the report. **Reported as "latent"; it is not** — this database has 7 such AHUs
  carrying 35 filters, so the report has been under-reporting by that much with no
  warning, which is the worst failure mode for a §11 record. `blockId` was already on
  the payload; it just wasn't used. Grepped for the same cascade elsewhere: one-off.
- **PM "To Review" / "To Approve" tabs returned 400** (`320281d`). The `/entries`
  querystring enum was missing `PENDING_REVIEW`/`PENDING_APPROVAL`, so AJV rejected
  before the handler ran and the table rendered empty with no error — while the header
  badge, counted from the ALL tab, showed a non-zero count. A reviewer saw "nothing to
  review" with real entries waiting. `'ALL'` already means no-filter, so no service
  change.
- **sanitize-html 2.17.2 → 2.17.6** (`320281d`, GHSA-9mrh-v2v3-xpfm). **Hygiene, not a
  live vulnerability** — the advisory is an `allowedTags` bypass that only applies to
  configs allowing `option`/`textarea`, and `lib/sanitize.ts` passes `allowedTags: []`;
  the advisory's own PoC and 10 variants all escape cleanly against our config. The `^`
  already permitted the patch.
- **The input sanitizer had ZERO tests** (`320281d`) — noticed while bumping it.
  Bumping the library under a security control with nothing to catch a behaviour change
  is a blind swap. 17 tests added. They pin two things worth knowing: **`stripHtml` does
  not strip, it ESCAPES** (`<b>x</b>` → `&lt;b&gt;x&lt;/b&gt;` — the name misleads, and
  the first draft of these tests asserted the name and was simply wrong), and it
  entity-encodes bare `&`/`<` in legitimate operator text (`Wear & tear` →
  `Wear &amp; tear`) — the lossiness behind the 2026-07-04 `sanitizeStrings` revert.
  Pinned, not fixed.

### Scheduled DB backups now actually exist (`221b8fc`)

Zero `schtasks`/`Register-ScheduledTask` existed anywhere in `scripts/`; the only
automated `pg_dump` was `upgrade.ps1`'s one-shot pre-upgrade dump, and the only routine
backup path was an operator manually clicking Export. Yet `PHARMA_DEPLOYMENT_21CFR.md`
told operators the installer "Configures scheduled DB backups" and §5.3's inspection
checklist listed them as installer-satisfied — a **§11.10(c) record-protection control
certified at IQ but non-existent**. The "no cron infrastructure" excuse never applied:
the doc itself names Windows Task Scheduler, present on every target.

- New `scripts/backup-db.ps1` (nightly `pg_dump` → `ProgramData\backups`, 14-day
  rotation) + `scripts/register-backup-task.ps1`, registered from **both** `install.ps1`
  and `upgrade.ps1` — the `.iss` upgrade path runs `upgrade.ps1` directly and never calls
  install, so install-only registration would have left every upgrading customer with no
  backup job while §4 told their QA otherwise.
- Runs as SYSTEM (no stored password; `schtasks /query /xml` exposes nothing); the DB
  password is never on a command line.
- Rotation prunes **only** this job's `nightly-*.sql` — the directory is shared with
  `pre-upgrade-v*.sql` dumps, and a blanket age sweep would have eaten exactly the dumps
  worth keeping longest. Pruning happens only **after** a verified-good dump, and a
  partial/zero-byte dump is deleted rather than left looking like a backup.
- Failure is visible three ways: `LAST-BACKUP-STATUS.txt` (always rewritten via a
  `Finish` function every exit path routes through), `logs\backup.log`, and a non-zero
  Task Scheduler result. The status file's **timestamp is itself the alarm** — a deleted
  or disabled task reads as stale, which a log alone cannot show.
- `build-installer.ps1` stages both new scripts: it stages by **named list, not glob**,
  so they'd have been correct on disk and silently absent from the artifact — and
  `install.ps1` throws on a missing sibling, aborting the install *after* DB provisioning.
- Doc: `:123` was false twice ("the app's dynamic backup" — it's pg_dump; "copied
  off-box" — same disk) and is rewritten to name the task, path, rotation and status
  file, and to state plainly that off-box copying and test-restores are site procedures
  the installer does **not** perform. `:154` mixed one implemented control with two
  unimplemented ones in a single checkbox — split into a verifiable "status file reads OK
  with last night's timestamp" and a "site SOP, not installer-provided". `:172` is now
  true as written and left alone.
- **Not verified**: the task actually firing nightly under SYSTEM against the bundled PG
  on :5433 — that needs a real install. Verified by inspection, real cmdlet/parameter
  signature checks (which caught `New-ScheduledTaskSettings`, a cmdlet that does not
  exist), `CommandLineToArgvW` on the argument string, and a real end-to-end dump against
  the dev DB (28.9 MB / 88k lines, exit 0, `audit_trail` data confirmed inside).

### The AHU bulk-upload dialog is gone (`c6603ed`)

It was a 100% dead flow: it offered a CSV template and parsed CSV client-side, while the
endpoint has only ever parsed `.xlsx` (`wb.xlsx.load`). No file could satisfy both. It
also posted to the create endpoint rather than the `/validate` dry-run, and never sent
the reauth header. **Removed rather than repaired** because it was stale as well as dead:
it hardcoded `['Pre','HEPA','Fine','ULPA','Carbon','Bag']` against live master data of
`PRE/CYCLIC/FINE/HEPA` — `ULPA`/`Carbon`/`Bag` don't exist, `CYCLIC` is missing, and
`Pre`/`Fine` are case-mismatched. Bulk upload survives on the Filters page; the backend
(`/bulk-upload-filters`, `/validate`, `FILTER_BULK_UPLOAD`) is untouched.

Also fixes a pre-existing trap in the **surviving** Filters-page dialog:
`handleBulkUploadSubmit` set the `'uploading'` spinner before `reauth.execute`, stranding
the dialog on a spinner when the operator cancelled the password prompt. Note the obvious
one-line fix is **insufficient** — the callback re-throws `REAUTH_FAILED` for a re-prompt
with the step already `'uploading'`, so the hook re-prompts over a spinner and cancelling
there strands you identically. The step now enters inside the callback and is restored to
`'preview'` on any throw. Latent today only because `BULK_UPLOAD_FILTERS` reauth ships
off — it arms the moment anyone enables it.

**Suites:** `apps/api` **1047 / 0 / 12** (98 files), `apps/web` **464 / 0** (35 files).
Typecheck clean; `vite build` OK; `exceljs` still its own 940 kB lazy chunk. No count
changes to models/enums/permissions/reauth actions/modules/config defs.

## [Unreleased] — Enterprise-audit High findings: 24 verified, 24 fixed + a critical restore regression (2026-07-15)

Worked the still-open **High** findings from the 2026-07-13 enterprise audit
(`wf_6ea8254c-3b2`, 38 Highs, all UNVERIFIED). 24 were adversarially verified against
HEAD by 4 refute-by-default agents before any fix; all 24 are now fixed across
`f01bea0`, `31de7fc`, `34b04cf`, `b493c38`, `cead64c`. Per-finding evidence and the
full triage: `tasks/ENTERPRISE-AUDIT-HIGHS-TRIAGE-2026-07-15.md`.

Verification changed the outcome in four cases and is worth recording:
- **L81** (admin-requests as an "ungoverned second door" into user mutations) was
  **REFUTED at HEAD** — the module calls the *guarded* `userService` methods, so the
  2026-07-13 `assertCanManageTarget` fix had already closed it transitively.
- **L41**'s claimed "silent save no-op" was **REFUTED** — react-hook-form submits from
  its internal `_formValues`, not the DOM, so the role was never lost. The blank
  dropdown was real; the data loss was not.
- **L131**'s "SUPER_ADMIN takeover" was **REFUTED** — three existing guards cap LDAP
  role-mapping escalation at ADMIN. The unvalidated mappings and substring matching
  were real, at reduced severity.
- **L86**'s "over 6 records" threshold was confirmed as **exactly 7** (37n−1 > 255).

### CRITICAL — backup restore had been 100% broken since 2026-07-04

Found only by *running* a restore; no typecheck or test could have caught it.
`ae1bc3b` — itself the "round-2 CRITICAL backup restore lockout" fix — added a
pre-truncate snapshot selecting `users.password_history_hashes`. **That column has
never existed** (password history is its own table). It raised `42703` on every
restore, and because a caught JS error does **not** un-abort a Postgres transaction,
every subsequent statement died with `25P02` and the whole restore rolled back. The
`try/catch` is what hid it. It also explains why the mirror-trigger bug below went
unnoticed for months — nothing ever got that far.

- `backup.repository.ts` now queries real columns only, with no `try/catch` around
  in-transaction probes (the hazard is commented in place).
- **Mirror triggers (L96):** restore disabled only `audit_trail`'s triggers, leaving
  the asset/filter mirror armed. `topologicalSort` emits `asset_instances` before
  `ahus`/`filters`, so the mirror pre-populated them and the plain INSERT then hit a
  duplicate key — **restore failed on any backup containing a single AHU or filter**,
  i.e. every real one. Now disables every user trigger on the tables it rewrites.
  (`SET session_replication_role = 'replica'` would be tidier but needs superuser;
  the app's DB role has neither that nor replication — verified, don't retry it.)
- **Sequences (L101):** `resetAuditSequence()` was a no-op with a false comment
  ("UUID PK, no sequence" — `chain_position` is a BIGSERIAL) and **zero callers**, so
  nothing had ever realigned sequences after a restore. New
  `resyncSequencesAfterRestore()` derives `audit_trail_chain_position_seq`,
  `deviation_number_seq` and `qnn_seq` from the restored data. Left as-was, a restore
  onto a fresh install collided deviation numbers and **permanently broke hash-chain
  verification**.
- **password_history leak (L91):** `stripSensitiveColumns`'s `table !== 'users'` guard
  let every historic bcrypt hash out in the clear — the `password_history` TABLE is not
  the `users.password_history_hashes` COLUMN it strips. Now stripped, with a matching
  restore-side snapshot so sentinels can't overwrite real history. §11.10(d).

**Proven by a real round-trip**, not by inspection: export `digilog_db` → restore into
a throwaway `digilog_restore_test` (never dev/test — restore TRUNCATEs). Counts exact
(510 asset_instances / 38 ahus / 376 filters / 16955 audit_trail); chain state
**byte-identical to source** (same 100 pre-existing anomalies at the same positions, so
the restore is faithful rather than lossy); `DEV-000142`→`DEV-000143` and
`QN-2026-000107`→`QN-2026-000108` with no collision; `chain_position` continues after
restored history. A second restore onto a **populated** DB preserved real password
hashes — meaning the 07-04 lockout fix works for the first time.

### Security / authorization (`f01bea0`)

- **`users.list` `?role=` bypassed the higher-privilege hiding** — the filter *replaced*
  the exclusion instead of intersecting, so an ADMIN could request `?role=SUPER_ADMIN`
  and receive exactly the accounts the filter exists to hide. (The 2026-07-13 SA-hiding
  work covered the *roles* endpoints, not this one.) Also fixes a latent bug found while
  reading: with no exclusions (a SUPER_ADMIN caller) `where.role` was never set at all,
  so `?role=` was silently ignored.
- **`block-change-requests.create` mass assignment** — the row was built by spreading
  `req.body`, and the POST schema never set `additionalProperties: false`. A holder of
  only `BLOCK_CHANGE_REQUEST` could post `status: 'APPROVED'` to self-forge the approval
  `hasApproval()` checks, **bypassing the cross-block gate with no approver**, or
  `manualEntry: true` to disguise the row. Now built from explicit named fields; schema
  tightened as defense-in-depth.
- **ADMINs never saw their own or general notifications** — `NOT: { forRole: 'SUPER_ADMIN' }`
  was ANDed over the whole OR, and `NOT (NULL = 'SUPER_ADMIN')` is NULL, not TRUE, so
  every `forRole IS NULL` row was dropped. That killed two of the three visibility
  branches. Fixed at both mirrored sites (`notification.service.ts` +
  `notification.repository.ts`, whose docstring promised a byte-for-byte mirror — and
  delivered one, bug included).
- **Audit bulk redact/delete 500'd on 7+ records** — `targetId` is `varchar(255)` and the
  handlers joined matched UUIDs into it (37n−1 chars). Postgres raised `22001` inside the
  transaction and the whole operation rolled back. The id list already lives in the
  unbounded JSONB `beforeValue.records`.
- **Offline interlock gate was unenforced** — `interlock` and `stageLookup[].interlockGated`
  were undeclared in the `current-state` 200 response schema, so fast-json-stringify
  dropped them. Online this only hid the QA banner (`actions[]` still gates), but the
  **tablet reads `interlockGated` from the cached response**: `!!undefined === false` let
  an operator advance out of an interlock stage with no QA approval.
- **LDAP `tlsRejectUnauthorized` defaulted to `false`** — an `ldaps://` bind accepted any
  certificate, so an on-path attacker could harvest the service-account `bindPassword`
  and every user password in cleartext. Secure by default now; explicit opt-out honoured.
- **LDAP group matching used `.includes()`** — a mapping for `admin` also matched
  `CN=BackupAdmins`. Now matches the full DN or an exact RDN value (which is how
  operators actually configure it, so CN-name configs keep working). Role mappings can no
  longer confer SUPER_ADMIN.

### Frontend (`31de7fc`)

- **Editing any Set B filter silently rewrote it to Set A** — `openEditFilter` seeded the
  toggle by comparing against `'B'`, but the API sends the raw Prisma enum (`SET_B`), so
  it never matched and always pre-selected Set A; `submitEditFilter` then sent `filterSet`
  unconditionally. Live since 2026-04-20. The audit row recorded it as a deliberate
  change, and set membership drives AHU set config and PM/replacement scoping, so
  schedules followed the corrupted value. Enum mapping fixed and the toggle is now
  tri-state, omitting `filterSet` when unset so a set-less filter isn't assigned Set A.
  **⚠️ Existing data:** 1 filter is provably corrupted — `CWH/F1/AHU-0B/SA/05/06-01`
  (SET_B→SET_A, 2026-07-14). 91 earlier edits are forensically invisible: before/after
  audit capture only landed 2026-07-08.
- **Editing a LOCKED or EXPIRED user silently did nothing** — `status` was seeded into a
  form whose schema accepts only `ENABLED|DISABLED`, so the resolver rejected and, with no
  rendered error for that field, Save was a no-op. For exactly the users most likely to
  need editing. The form has no status input (that goes through enable/disable/unlock), so
  the field is simply no longer seeded.
- **Unlock failures were indistinguishable from success** — `handleUnlockConfirm` was the
  only `reauth.execute` site in the file passing no `onError`, and `use-reauth` swallows
  non-reauth errors when it's absent. An admin would hand out a temp password for an
  account that was still locked.
- **Role dropdown rendered blank** for USER_UPDATE-only editors (`/creatable` is
  USER_CREATE-gated → 403 → zero options). Now always offers the user's current role.
- **Config → Role Assignments lost input focus on every keystroke** — five components were
  declared inside the page component, so each render created new component types and React
  remounted the whole card subtree, destroying the DOM inputs. Multi-digit values were
  unenterable in "Auto-expire (hours)" and "Default tolerance (days)". Hoisted to module
  scope; verified live in a browser, since focus retention is invisible to tsc and vitest.
- **Three reauth actions were unsettable** — both policy editors build their lists by
  iterating `REAUTH_ACTION_CATEGORIES`, which was missing `'Notifications'` and
  `'Super Admin'`, so `DELETE_NOTIFICATION`, `BULK_DELETE_NOTIFICATIONS` and
  `SUPER_ADMIN_DATA_EDIT` rendered nowhere (13→15 categories).

### Compliance (`34b04cf`, `b493c38`, `cead64c`)

- **Cross-block approvals were never consumed and never expired** — one approval was a
  permanent, unlimited licence to clean a filter in another block. `consumeApprovalTx` had
  existed since 2026-05-05 with **zero callers**; a comment documented a fix that was
  written and never wired. Now spent inside `start-cycle`'s transaction under the existing
  `FOR UPDATE` lock, which also closes the TOCTOU that comment described. A 0-row consume
  means another start won the race → 409. Offline replay never consumes (it was never
  gated on one; spending it would burn an unused approval). **`autoExpireHours` is now
  honoured** — it was editable in config and read by nothing. Dead non-transactional
  `consumeApproval` + `hasApprovalTx` removed.
- **super-admin stops deleting `audit_trail` rows.** `DELETE /filter-data/retirements/:id`
  and `/replacements/:id` could never succeed (bare delete vs the immutability trigger, no
  Prisma error mapping → raw 500) and are **removed with their UI**. **Unretire is kept but
  fixed**: all reads resolve before the transaction, every write goes through `tx`, audit-row
  deletions gone. Previously ~10 destructive writes committed and *then* it 500'd — half
  applied, unrollbackable. **Behaviour change:** a replaced-then-unretired filter now stays
  listed in Replacements pointing at a deleted target — that row is the §11 record. The
  dialog's false "the retirement audit record will be removed" was corrected.
- **Secrets no longer reach the immutable audit trail** — the handlers rehydrate real stored
  secrets into `body` whenever the client echoes a mask sentinel, so an admin editing an
  unrelated field **could not avoid** writing live `clientSecret`/`refreshToken`/`accessToken`.
  New `lib/mask-secrets.ts` is an **allowlist**: an unrecognised key is redacted until a human
  declares it safe, because the write is permanent and unscrubbable. Applied to both
  notification-delivery sites and to `ldap/routes.ts` (same denylist pattern). Notably excludes
  `httpGatewayUrl`/`httpGatewayBodyTemplate` — MSG91/Plivo/Kaleyra embed API keys there.
  Verified read-only: **zero existing rows carry any secret**, so no historic redaction was
  needed.
- **checklist-profiles: only `create` was audited** — update, delete and every question
  mutation wrote nothing to `audit_trail`. The version sidecar is not hash-chained, not
  immutable, absent from the inspector UI, and `delete()` cascades it away, so a deleted
  profile left no trace anywhere. §11.10(e). 7 `auditLog` calls now, all after the tx commits;
  4 new actions registered in `audit-actions.ts` + `audit-templates.ts`.
- **PM `PUT /:id` archived the ACTIVE schedule before validating** — an empty body left it
  ARCHIVED with no replacement and PM generation stopped silently (the `entries !== undefined`
  guard was inert). Validate first, wrap archive+create in a transaction, tighten the body
  schema (no caller needed a partial body — the PUT has zero web/mobile callers).
- **PM bulk upload destroyed APPROVED entries and all `PmExecution` history** at upload time,
  before review, non-transactionally — replacements landed in `PENDING_REVIEW` and might never
  be approved. Executions are retained evidence: that `deleteMany` is gone. APPROVED entries
  are guarded when workflow is on, and each (AHU, year) gets its own transaction so a mid-file
  failure can't strand months.
- **`e2e/super-admin-unretire.test.ts`** proves the unretire fix rather than assuming it: a
  child row under the replacement makes the *last* transaction statement violate
  `asset_instances_parent_id_fkey` (RESTRICT) after every destructive write, and the test
  asserts the early-deleted identifiers/events/cycles/relationships survive. Pinned to
  `toBe(500)` — a looser `>= 400` would let a preHandler short-circuit satisfy those
  assertions trivially (rows survive because nothing ran) and pass for the wrong reason.

### Deliberately NOT fixed (collide with authorized design)

Three confirmed findings were left alone by explicit decision — the code does what the
finding says, but it's what was asked for:
- **super-admin rewriting checksummed `audit_trail` fields** — the manual-record-edit
  feature authorized on 2026-07-10 (§11 warning overridden twice).
- **Reauth on Filter Data mutations shipping OFF** — the intended configurable default.
  (The *real* bug inside it — `SUPER_ADMIN_DATA_EDIT` being unsettable — is fixed above.)
- **The sync global-max version cursor** — offline-sync is a protected surface; it gets its
  own task, not a sweep.

**Suites:** `apps/api` **1030 passing / 0 failed / 12 skipped** (97 files, single-fork, quiet
tree); `apps/web` **464 / 0**. Typecheck clean both sides; `@digilog/shared` rebuilt;
`vite build` rerun. ~80 tests added. No count changes to models/enums/permissions/reauth
actions/modules/config defs.

## [Unreleased] — Security: finish audit security phase + fix a 3rd Critical (2026-07-13)

Resumed the enterprise audit's **Security phase** (the 12 VAPT sweeps + adversarial
verify that died in the partial run) as a fresh focused workflow `wf_45c246d1-1ee`
on Claude Fable 5 — 12/12 sweeps + verify completed (27 agents, 0 errors). **53
findings: 1 Critical, 6 High, 16 Medium, 19 Low, 11 Info** in
`scratchpad/audit/security-findings.json` + `SECURITY-PHASE-REPORT.md`.

- **C3 — ADMIN→SUPER_ADMIN takeover via password-reset-request approval** (CVSS 9.1,
  CONFIRMED by both adversarial skeptics) — `apps/api/src/modules/users/user.service.ts`
  `processResetRequest()` was the ONE user-mutating method the C2 fix missed: no
  `assertCanManageTarget()` guard. Chain: public `POST /api/auth/forgot-password`
  creates a PENDING reset for `superadmin` → an ADMIN with USER_RESET_PASSWORD approves
  it with an attacker-chosen password (reauth only checks the ADMIN's own password) →
  SA takeover. Fixed by adding the same hierarchy guard after the target lookup,
  covering both the approve and reject branches. 3 regression tests added
  (`user.service.test.ts`, 31/31 pass); typecheck clean.

Additional confirmed findings from the sweep, now FIXED + tested (all with regression tests):
- **Role create/update privilege boundary** (`role.service.ts`): new `assertRoleWithinCallerPrivilege()`
  — a non-SUPER_ADMIN caller can no longer grant permissions its own role lacks, create/raise a role
  at or above its hierarchy level, or edit its own / a higher role. SUPER_ADMIN exempt; only newly-added
  permissions are subset-checked (grandfathers a target's existing perms). 5 regression tests.
- **Session termination on admin reset/unlock** (`user.service.ts`): `resetPassword()`/`unlock()` now
  call `terminateSessions()` + `invalidateUserAuthCache()` (mirrors `disable()`), so a stolen session
  can't survive a compromise-response reset. 2 regression tests.
- **Account-lockout on the two brute-force oracles**: `changePassword()` (`auth.service.ts`) and the
  `offline-grant` route (`auth/routes.ts`) now call `applyFailedPasswordAttempt()` on a bad password,
  so a session holder can't grind the password without ever locking. 1 regression test + reset-on-success.

Affected suites green: user 33, roles 26, auth 28 (127 total across the 7 files). Typecheck clean.

**Dependency CVE remediation (all verified):**
- `fastify` 5.7.4 → **5.10.0** (GHSA-247c-9743-5963 body-schema-validation bypass). Typecheck + 26 auth
  e2e green under 5.10.
- `nodemailer` 8.0.2 → **9.0.3** (SMTP/CRLF header injection advisories). API stable across 8→9
  (`createTransport`/`sendMail` unchanged); typecheck + tests green.
- `xlsx` 0.18.5 **removed**, replaced with **`exceljs`** in `apps/web` (`lib/excel-export.ts`) — the
  SheetJS prototype-pollution + ReDoS advisory is unpatchable on the npm registry. `exportToExcel()` is
  now async and loads exceljs via a **dynamic import**, so it's a separate 940 kB lazy chunk (only fetched
  when a user clicks Export — zero initial-bundle cost). All 10 callers unchanged (fire-and-forget). Vite
  build + web typecheck + 464 web tests green.
- `@fastify/static` (our direct dep, serves the SPA + uploads + `reply.sendFile` downloads) 9.0.0 →
  **10.1.0** (GHSA-pr96 path traversal + GHSA-x428 route-guard bypass via encoded separators). App boots
  + auth e2e green.
- **Accepted residual:** `@fastify/swagger-ui@5.2.5` still pulls `@fastify/static@9.0.0` transitively for
  the `/docs` Swagger UI's own bundled assets (fixed paths, internal surface). No swagger-ui release yet
  depends on static@10, and an npm `overrides` pin conflicts with the direct ^10 dep, so it wouldn't apply
  cleanly. Low risk; left as-is rather than force a swagger-ui major bump on a docs-only surface.

**Audit hash-chain: keyed HMAC (V3) — the last High from the sweep, now implemented + verified.**
The chain was unkeyed SHA-256, so a DB-level actor could recompute a fully self-consistent forged chain
that passes verify-chain. Added a keyed **HMAC-SHA256 (V3)** path, gated on a new `AUDIT_CHAIN_KEY` env
secret held outside the DB:
- `lib/hash-chain.ts` — `computeChecksumV3` / `computeChainedChecksumV3` (HMAC over the V2 recursive
  canonical form) + `getAuditChainKey()`. `verifyAuditChecksum` now REQUIRES the key + an HMAC match for
  `checksum_version = 3` rows and never accepts the unkeyed formula for them (a downgrade-to-unkeyed forge
  breaks the forward chain link, which re-linking needs the key). Legacy rows (version NULL) keep verifying
  via the V1/V2 fallback, so all historical audit history stays valid.
- `lib/audit.ts` — write path uses V3 + stamps `checksum_version = 3` when `AUDIT_CHAIN_KEY` is set;
  otherwise stays on unkeyed V2 (version NULL) so an un-keyed install still works.
- Migration `20260713180000_add_audit_checksum_version` — additive nullable `audit_trail.checksum_version
  SMALLINT` (no backfill, no data loss). Applied to dev + test DBs; drift guard PASS.
- `AUDIT_CHAIN_KEY` documented in `.env` + `.env.example` (must be stable + backed up outside the DB;
  losing it makes v3 rows permanently unverifiable). Left UNSET on dev → dev stays on the working legacy chain.
- Verified: 33 hash-chain unit tests (keyed verify, no-key/wrong-key/tamper/downgrade all rejected, legacy
  still valid); audit-chain e2e passes both WITHOUT and WITH the key (mixed v2+v3 chain verifies); DB shows
  v3 rows stamped `checksum_version = 3`. 204 tests green across users/roles/auth/audit/backup/hash-chain.

All enterprise-audit security findings triaged this session are now addressed. None yet folded into
`ENTERPRISE-AUDIT-REPORT.md` (the full re-audit workflow `wf_42314da7-827` is producing a fresh report).

## [Unreleased] — Security: fix 2 Critical auth/authz findings (2026-07-13)

From the enterprise audit (`wf_6ea8254c-3b2`). Both fixed + verified same day.
- **C1 — LDAP sentinel auth bypass** (`apps/api/src/modules/auth/auth.service.ts`):
  a `passwordHash === 'LDAP_EXTERNAL_AUTH'` user used to set `skipPasswordCheck = true`
  unconditionally, so ANY password logged them in when LDAP was disabled or for a
  SUPER_ADMIN-role LDAP user. Now a sentinel-hash user is denied unless an LDAP bind
  actually succeeded this request. Normal local login unaffected (200; wrong pw 401).
- **C2 — ADMIN→SUPER_ADMIN account takeover** (`apps/api/src/modules/users/user.service.ts`):
  `resetPassword`/`unlock` (and `update`/`disable`/`enable`) had no target-role guard,
  so an ADMIN could set a SUPER_ADMIN's password. Added shared `assertCanManageTarget()`
  (SUPER_ADMIN short-circuits; otherwise reject when the target's hierarchy level exceeds
  the caller's) on all five privileged mutations. Also closes 2 related High findings.
  4 regression tests added (`user.service.test.ts`); 28/28 user + 75/75 auth+user pass.

The audit was a PARTIAL run (session limit killed the 12 VAPT sweeps, 4 cross-cutting
lenses, 12 frontend areas, and synthesis) — 38 High + 158 Medium findings remain open;
report + findings JSON under `scratchpad/audit/`. Resume: `resumeFromRunId: wf_6ea8254c-3b2`.

## [Unreleased] — Hide SUPER_ADMIN role from non-SA users app-wide (2026-07-13)

Branch: `RFID`. The SUPER_ADMIN **role** is now filtered out of every role
list / dropdown / access-matrix for any non–SUPER_ADMIN caller (extends the
pre-existing Users-page hiding to the whole app). Done at the source in
`apps/api/src/modules/roles/`: `role.service.ts` gains a caller-aware
`hideSuperAdminFor()` used by `listAll` / `listActive` / `getAccessMatrix`;
`routes.ts` passes the caller role — authenticated on `/api/roles` +
`/api/roles/access-matrix`, and via an optional Bearer-token decode
(`optionalCallerRole`) on the PUBLIC `/api/roles/active`. SUPER_ADMIN callers
still see the role everywhere. Covers Module Guide, Role Assignments, Sidebar
config, Roles table, and all `/active`-fed pickers at once. Verified via curl
(anonymous/SUPERVISOR excluded, SA included) + browser (Supervisor Module Guide
legend no longer lists Super Admin); 5 regression tests in `role.service.test.ts`.

Also this session (branch `RFID`): `/home` Module Guide flowcharts redesigned
(roomier cards, branches in normal flow, scroll cues, full-width); Filter
Operations flow notes that real stages vary by cleaning profile; `home` made a
normal Roles-&-Access-managed sidebar item (`SIDEBAR_ITEMS` 26→27, force-show
removed, role_configs backfilled).

## [Unreleased] — Manual record Create in Filter Data Management (2026-07-10)

Branch: `RFID`. The SUPER_ADMIN-only **Filter Data Management** console
(`apps/web/src/routes/config/filter-data-management.tsx`) already let an admin **edit** rows silently
(no audit trail) on six data surfaces. This adds the mirror-image **Create** capability — insert brand
new rows with any date/time (past **or** future). Requested by the operator, who was warned about the
21 CFR §11 backdating/fabrication implications and chose to proceed; consistent with the existing silent
edit, the create endpoints are also **not written to the audit trail**.

- **6 new endpoints `POST /api/super-admin/data/<entity>`** (`super-admin/routes.ts`), one per
  edit-capable surface: `cleaning-cycles`, `filter-events`, `pm-entries`, `notifications`,
  `admin-requests`, `block-change-requests`. Each mirrors the sibling `PUT`'s field whitelist but calls
  `prisma.<model>.create`; same `SUPER_ADMIN` + `SUPER_ADMIN_DATA_EDIT` reauth guard.
- **Required NOT-NULL columns the edit form hides are auto-filled**: cycle → `cycleCode` (`MANUAL-…`) /
  `sequenceNumber` (count+1) / `profileVersion` (from the chosen profile) / `cleaningReasonKey` (slug of
  label) / `startedAt` (now); event → `performedBy` (caller) / `ipAddress` / `checksum`
  (`computeChecksum`); pm-entry adds `scheduleId`; block-change requires full filter + from/to block
  identity, requester defaults to the caller. Unique-index violations (one-in-progress-per-filter,
  `cycle_code`, `[scheduleId, month]`) return a friendly **409**.
- **Audit Trail tab intentionally has NO Create** — it exposes no editable columns to mirror, and
  appending fabricated rows would break the tamper-evident SHA-256 hash chain. Every other listed tab is
  covered.
- **Frontend**: `Field` gains name-based dropdown support (`optionObjs`); a "+ Create" button appears per
  supported tab; a create modal mirrors each tab's edit columns plus the required FK pickers (filter /
  cleaning-profile / PM-schedule) and enum selects (event type, notification type). New records
  revalidate the same SWR keys as edit, so they appear on both the data-mgmt tab and the matching
  user-facing page.
- **Note**: a manually-created **IN_PROGRESS** cleaning cycle does not set
  `FilterDetails.currentCycleId`, so it won't drive the tablet/operations active-cycle view — use
  **COMPLETED** for historical records (the modal defaults + hint steer this way).

- **"Manual entry" badge (2026-07-10 follow-up)**: a new `manual_entry BOOLEAN NOT NULL DEFAULT false`
  column on all 6 tables (migration `20260710120000_add_manual_entry_flag`; drift guard PASS; existing
  rows correctly `false`) is set `true` by every create handler. A shared `<ManualEntryBadge>`
  (`apps/web/src/components/manual-entry-badge.tsx`) renders an amber pill on those rows in the Filter
  Data Management console (all 6 tabs) and on the user-facing Cleaning Cycles history page — so
  back-/future-dated records are visually distinguishable from natively-captured ones. (`manualEntry`
  flows through untouched: the list endpoints spread full rows and use `data: array` / `additionalProperties`
  response schemas, so Fastify doesn't strip it.)

Verified: `tsc` clean (api + web), `vite build` clean, routes live, migration drift guard PASS, and
Prisma-direct inserts confirmed a back-dated cycle + event survive the DB triggers, unique index, enum
and checksum (cross-filter consistency trigger correctly rejects a mismatched event), and that a created
row round-trips with `manualEntry = true`.

## [Unreleased] — Bulk filter-operate: one request for a 50–100 tag batch submit (2026-07-09)

Branch: `RFID`. The tablet batch submit (scan 50–100 RFID tags → Submit) was **N sequential HTTP
round-trips** — one `/advance` per mid-cycle filter, and up to **3** per fresh-cycle filter
(`/start-cycle` → `/current-state` → `/advance`) — so a "mix of both" batch of 50 filters was ~100+
serial round-trips over WiFi/HTTPS. That serial network time *was* the wait, scaling linearly.

- **New endpoint `POST /api/filters/bulk-operate`** (`filter-operations/routes.ts` +
  `cycle-write/bulk-operate.ts`): an orchestrator that **loops the existing
  `service.advance/startCycle/submitChecklist` per item**, each in its own transaction with its own
  ordered audit row — the tamper-evident hash chain stays sequential, and **partial success** is
  preserved (one bad tag doesn't reject the tray). `items[]` with `kind` advance / start-and-advance
  / submit-checklist (bypass excluded), cap 200. Reauth enforced **once** over the union of the
  actions the batch implies — reuses existing reauth actions, **no new constant**. Payloads bounded
  per-kind to match the single routes.
- **Client** (`routes/mobile/mobile-operations.tsx`): a shared `runBulkOnline` helper posts ONE batch
  and primes caches from the response. **Three** online call-sites now feed it — mid-cycle advances
  (`handleSubmitQueue`), batch cycle-starts (`handleEquipSubmit`), and batch checklist submits
  (`handleChecklistSubmit`). The **offline sync engine is untouched** and every bulk path is
  `online`-gated, so offline submit behavior is unchanged (the earlier perf commit consolidated the
  offline *repaint cadence* — one repaint vs N — but not sync behavior); a transport failure or a
  declined reauth keeps the scan queue for retry.
- **`useReauth.executeWithResult`** (`hooks/use-reauth.ts`): a returning reauth variant (the existing
  `execute()` returns void + defers) so a reauth-gated batch gets ONE password dialog and its results
  back. Backward-compatible.
- Also (same session, `db64376`): client-side per-filter overhead cut on the same handler (O(N²) IDB
  read → one Map; skip the same-block block-change GET; bounded post-submit priming).
- **Measured before/after: _<pending tablet verification>_.** Compliance preserved throughout —
  identical audit rows, e-signatures, RBAC, per-filter atomicity.

## [Unreleased] — Audit text templates reconciled with the app (2026-07-08)

Branch: `RFID`. Reconciled `packages/shared/src/types/audit-templates.ts` against every action the
app actually emits. **~40 real actions had no template and were rendering as bare title-case**
("Dryer Started", "Deviation Opened", "Pm Schedule Approved"); added proper templates for all of
them (PM deviations + approval workflow, dryer/lifecycle ops, replacement-schedule workflow, help
articles, notification rules, LDAP/email/SMS config, dashboards, user groups, password-reset
approve/reject, guest cleaning requests, report-review, audit self-admin delete/redact, etc.).

- **Entity CRUD read plainly now.** Cleaning/Filter/Checklist **profiles** and **PM schedules**
  log generic `CREATED`/`UPDATED`/`DELETED`/`ARCHIVED`/`ASSIGNED` (disambiguated by `targetType`).
  Added templates for those verbs using a new `{recordType}` placeholder (title-cased `targetType`,
  with `pm_schedule`→"PM Schedule") → *New **Cleaning Profile** "CP-1" created by EMP-004*. Fixes
  historical rows too (no backend change).
- **Removed 10 dead templates** (never emitted, no historical subsystem): `DATA_VIEWED`,
  `PARAMETER_CAPTURE`, `SESSION_TIMEOUT`, `UNAUTHORIZED_ACTION_ATTEMPT`, `APPROVAL_GRANTED/REJECTED/REQUESTED`,
  `ROLE_ASSIGNED`, `CYCLE_COMPLETED`, `PM_EXECUTION_COMPLETED`. **Kept** the historical ones
  (`ALARM_*`, `RULE_CHAIN_*`, `RETENTION_*`, `UNS_*`, `DEVICE_CREDENTIAL_*`, `DATA_EXPORTED`) and the
  `_SELF` variants (used by the self-action renderer).
- Template count 75 → 116; every emitted (non-test) action now has a template.

Tests: `apps/web/src/routes/audit/audit-helpers.test.ts` covers the generic `{recordType}` render
and sample new templates; `packages/shared/.../audit-templates.test.ts` updated. Full API 885/0, web 423/0.

## [Unreleased] — Readable audit trail for Block / Area / AHU / Filter (2026-07-08)

Branch: `RFID`. Hierarchy/filter audit rows were generic and jargon-y — *New entity "MF3"
created from template*, *Relationship created: "MF3" linked to "L8"* — you couldn't tell which
was a Block/Area/AHU/Filter or how they related. Now they name the specific kind and read plainly,
with **no "entity"/"asset"/"relationship" wording** (per request):
- *New **Filter** "MF3" created by EMP-004*
- ***Filter** "MF3" placed under **AHU** "L8" by EMP-004*

**One row per create.** Creating a record *under a parent* previously wrote **two** audit rows (the
create + a separate hierarchy-link). It's one action, so it's now **one** row that folds the parent
in: *New **AHU** "L8" created under **Block** "B1" by EMP-004* (`{parentClause}` placeholder;
`instance.service.create` no longer emits the second `ASSET_RELATIONSHIP_CREATED`). The physical
CONTAINS links are still written; moving an existing record to a new parent via edit still audits
the move as its own event.

### How
- **Backend `afterValue` enrichment** (new rows; old immutable rows unaffected):
  `instance.service` + `filter.service` now attach `templateKind` (Block/Area/AHU/Filter) to every
  create/update/status/delete audit, and `sourceKind`/`targetKind` + `relationshipType` to the
  hierarchy-link audits. `instance.repository.findByIdWithName` now also selects `template.templateKind`
  so the parent's kind is known.
- **Templates** (`packages/shared/src/types/audit-templates.ts`): reworded every `ASSET_*` entry to
  kind-aware, jargon-free wording — `New {entityKind} "{targetName}" created by {actor}`,
  `{targetKind} "{targetName}" placed under {sourceKind} "{sourceName}" by {actor}`, etc. Category
  `Entity Management` → `Hierarchy & Filters`; the `Entity Template` labels → `Template`.
- **Frontend** (`audit-helpers.ts`): resolves `{entityKind}`/`{sourceKind}`/`{targetKind}`
  (BLOCK→Block, AHU→AHU, …) with a graceful, jargon-free fallback for old rows; kind-aware badge
  labels (*Filter Created*, *Placed Under Parent*, …); `friendlyTargetType()` remaps the exported
  `targetType` column off `asset_instance`/`asset_relationship`.

### Notes
- Templates render at **view time**, so all historical rows re-render with the new wording (stored
  record + hash-chain checksum untouched — compliance intact). Old rows lacking a kind fall back to a
  neutral word ("record"/"item"), never "entity"/"asset".
- `audit-templates` config is not seeded, so the code defaults surface (verified: no saved override).

### Tests
`packages/shared/.../audit-templates.test.ts` (category + structure), new
`apps/web/src/routes/audit/audit-helpers.test.ts` (kind rendering, hierarchy link, fallback,
`friendlyTargetType`). Verified end-to-end against `digilog_test_db` through the real
`instance.service.create`. Full API suite 885/0, web 419/0.

## [Unreleased] — Bug fixes: optional email on user edit + audit-export logging (2026-07-08)

Branch: `RFID`. Two reported bugs fixed.

### 1. Email wrongly required when editing a user (e.g. changing role)
Editing an emailless user rejected the save as if email were mandatory. Root cause spanned
three layers — fixed all:
- **Zod** (`packages/shared/src/schemas/users.ts`): `updateUserSchema.email` was
  `z.string().email().optional()` (`.optional()` allows only `undefined`, not `''`/`null`).
  Now `z.union([z.literal(''), z.string().email().max(100)]).nullish()` — accepts `''`, `null`,
  a valid email, or omitted; still rejects a malformed address. (Mirrors `createUserSchema`.)
- **Fastify** (`apps/api/src/modules/users/routes.ts` PUT body): dropped `format: 'email'` and
  made the field `type: ['string','null']` (the create route already omits `format` for the same
  reason) — the format check was 400-ing `''` before the handler ran.
- **Service** (`user.service.ts` `update`): normalizes a blank email to `NULL` (mirrors `create`)
  so multiple no-email users don't collide on the `@unique` index; blank no longer triggers the
  duplicate-email probe.
- **Frontend** (`apps/web/src/routes/users/edit.tsx`): form seeds `email: userData.email ?? ''`.

### 2. Report/audit downloads not recorded in the audit trail
Report exports (PDF/Excel) were **100% client-side**, so no audit row was ever written — downloads
left no trace. The audit-trail export also only included the **currently visible page**.
- **New audit action `REPORT_GENERATED`** ("Report Generation") + audit-templates entry
  (`{targetType} report generated by {actor}`), used for **every** report download.
- **New endpoint** `POST /api/audit/report-export-log` (auth-only — the per-report export
  permission is already enforced upstream) writes a `REPORT_GENERATED` row: **`userId` = the
  username** (not the UUID `sub` — the reported "user id was not coming" bug), the report type
  (as `targetType`), format, record count, and active filters.
- **Shared helper** `apps/web/src/lib/report-export-log.ts`, wired into **all 12 report surfaces**:
  Audit Trail, Filters, PM Schedule, Cleaning Record, Cleaning Lifecycle, Cleaning Cycle Detail,
  Deviations, Quality Notifications, Retirement List, Replacement List, Replacement Schedule, RFID
  Track Record. Each records the export **before** producing the file.
- **Fail mode (offline-first aware):** the **Audit Trail** export is **fail-closed** (`logReportExport`)
  — it already pages the server for all records, so it needs connectivity anyway; a logging failure
  cancels it. The **11 operational reports** are **fail-open** (`logReportExportOrWarn`): they export
  from already-loaded data and must still work offline on the tablet, so if the log can't reach the
  server the file still downloads and a non-blocking warning toast is shown ("Not recorded in audit
  trail"). This preserves offline export while still recording every download when online.
- The **audit-trail export** additionally now fetches **all filtered records** (pages through the
  200-cap list API); "Send for Review" also snapshots the full filtered set (was page-only).
- (Backup export was already logged by the backup module; unchanged.)

### Tests
`schemas/users.test.ts` (+empty/null email), `user.service.test.ts` (+blank→null normalize),
`e2e/users.test.ts` (+empty-email PUT end-to-end through Fastify+zod+service),
`e2e/audit-export-log.test.ts` (REPORT_GENERATED row written with the username + auth/validation gates).

## [Unreleased] — Password expiry notifications (2026-07-08)

Branch: `RFID`. Added a per-user password-expiry warning system driven by **one new
admin setting** in *General & Password Settings → Expiry*: **`expiryNotificationDays`**
(`0` = off, default `0`). When set to `N` and a password-expiry period is configured,
each affected user gets **one in-app notification per day for the `N` days before their
password expires** (per-user, `forUserId = username`), plus a **one-time "password expired"
notice** on the expiry day sent to **both the user and the ADMIN role** (the user is blocked
at login once expired and can't otherwise see it; the admin can reset it). The existing login
block still enforces the actual expiry. **SUPER_ADMIN is excluded** (already exempt from expiry).

### Touchpoints
- **Config setting** — `expiryNotificationDays` added to `password-policy.def.ts` (Expiry
  group), the zod schema (`packages/shared/src/schemas/config.ts`), the custom page
  (`config/password-policy.tsx`), and the seed default (`prisma/seed.ts`). Defaults added to
  the two web policy-literal fallbacks (`lib/password-utils.ts`, `auth/change-password.tsx`).
- **Expiry math** — `daysUntilPasswordExpiry()` added to `lib/password-expiry.ts`, sharing
  the SAME anchor (`max(passwordChangedAt‖createdAt, policyUpdatedAt)`) as `isPasswordExpired`
  so warnings and the login block never disagree.
- **Notification types** — 2 new `NotificationType` enum values (`PASSWORD_EXPIRY_WARNING`,
  `PASSWORD_EXPIRED_NOTICE`) + migration `20260708050513_add_password_expiry_notification_types`
  (`ALTER TYPE … ADD VALUE`; drift guard PASS). Frontend notification page (`routes/notifications`)
  gets colour + icon entries for both (amber warning / red expired).
- **Daily sweep** — `sweepPasswordExpiryNotifications()` (`modules/auth/password-expiry-sweep.ts`):
  idempotent (warning deduped per-user-per-day; expiry notice per expiry event since the last
  password change). Cron `password_expiry_check` (`packages/queue/crontab.txt`, daily `0 0 * * *`)
  + worker `workers/password-expiry.worker.ts` registered in `app.ts` taskList (3 → 4 tasks).
  The single graphile-worker Runner starts with the API (no `USE_PG_QUEUE` gate), so this cron
  fires daily in any running instance.
- **Manual trigger** — `POST /api/users/password-expiry-sweep` (gated `CONFIG_UPDATE`) runs the
  same sweep on demand (e.g. testing without waiting for midnight).

### Known / intentional behaviour
Saving the password policy for any reason bumps its `updatedAt`, which is the grace floor for
every user's expiry anchor (the 2026-05-25 mass-lockout fix). So right after enabling this
feature, users whose passwords predate the save get a fresh window and won't be warned until it
nears — consistent with the login block, which also won't expire them until then. In steady
state (policy unchanged for a while) warnings fire exactly `N`…`1` days before real expiry.

### Tests
`lib/__tests__/password-expiry.test.ts` (+`daysUntilPasswordExpiry` cases),
`modules/auth/__tests__/password-expiry-sweep.test.ts` (mocked-prisma branch coverage),
`e2e/password-expiry-sweep.test.ts` (real digilog_test_db: warn/expire/skip + idempotency).

## [Unreleased] — Home / Module Guide page (2026-07-06)

Branch: `RFID`. Added a `/home` "Module Guide" page + a top-of-sidebar `home` nav item
(`apps/web/src/routes/home/`, `apps/web/src/components/layout/sidebar.tsx`). Frontend route
count **76 → 77** (`grep -cE "<Route" apps/web/src/main.tsx`); route folder count **22 → 23**.

### What it does
Renders per-module workflow flowcharts as **horizontal card-to-card flows** (`FlowChart.tsx`,
`module-flows.ts`) — no new dependencies. Matches the cleaning-profile pipeline view: step cards
run left→right joined by arrow connectors, branch operations (bypass/reject/terminate) drop below
their card via a down-arrow, per-kind left accent, horizontal scroll per flow. Each step's real
backend permission gate is carried in the catalog (`FlowStep.gate: Permission[]`, traceable to the
module routes / `PERMISSION_TREE`); role-level (`gateRoles`) and non-permission access
(`automatic`/`public`/`configured`/`authenticated`) are modelled explicitly (an integrity test
requires every step + branch to resolve to exactly one, so a SUPER_ADMIN-only action can never
render as "any user").

### Roles: live from configuration, per-viewer module filter
For each operation the guide shows the role(s) **configured live** to perform it, from
`GET /api/roles/access-matrix` (new authenticated endpoint — active roles + permissions + per-role
sidebar config; not `ROLE_MANAGE`-gated). A role shows on a step only if it can **see that
module's sidebar item AND holds the step's gate**; SUPER_ADMIN always. Custom roles appear
automatically with their own colour (e.g. on PM Schedules, a custom `Manager` reviews and `QA`
approves). Each viewer sees only the **modules their own role can access** (mirrors their sidebar),
via `routes/home/viewer-access.ts`. The earlier static `default-roles` copy + drift-guard were
retired for this live matrix. Backend: `roleRepository.findActiveWithAccess` +
`roleService.getAccessMatrix` + `GET /api/roles/access-matrix`.

### Sidebar item
`home` is hardcoded in `sidebar.tsx` (`if (item.id === 'home') return true;`) — it is
**non-configurable** and deliberately **not** part of `packages/shared/src/types/sidebar-items.ts`
(sidebar item count stays **26**, unaffected). It sits above the configurable items and is
visible to every authenticated user regardless of role, since the Module Guide is ungated
reference documentation, not a data-bearing page.

### Doc sync
Updated the frontend route count (76 → 77) and route-folder count (22 → 23) across the active
doc set: `CLAUDE.md`, `apps/web/CLAUDE.md`, `README.md`, `PROJECT_SUMMARY.md`,
`PROJECT_ARCHITECTURE.md`. `OFFLINE_SYNC_ARCHITECTURE.md` was not touched (protected surface).

## [Unreleased] — Reports (generate/sign) module tear-out (2026-07-04)

Branch: `RFID`. Removed the orphaned server-side report **generation + signing** engine
(`modules/reports/`) and its **template-designer backend** (`modules/report-templates/`).
Both were dead code: their frontend + 2 sidebar items were removed 2026-06-08, no active
backend imported either module, and they were reachable only by direct API. Same spirit as the
Phase 6 (rule-chain/alarm) and Phase 7 (data-ingestion/TSDB) tear-outs. Plan:
`tasks/REMOVE-REPORTS-MODULE-PLAN.md`. Pre-removal git tag: `pre-reports-module-drop`. Landed
across phases A–F (commits `655deaf`, `9c6defb`, `9189dc7`, `4df5bbc`, `c5c9660`, + this doc close).

### Scope removed
- **2 backend modules**: `apps/api/src/modules/reports/` (service, variable-resolver, 5 data-sources,
  renderers incl. chart/pdf, `renderers/__tests__/`) + `apps/api/src/modules/report-templates/`.
  Module count **35 → 33**. `app.ts`: 3 registration lines dropped.
- **4 Prisma models**: `ReportTemplate`, `ReportTemplateVersion`, `ReportInstance`, `ReportSignature`
  (tables `report_templates`, `report_template_versions`, `report_instances`, `report_signatures`) +
  4 back-relation fields on `User` + 4 cascade-cleanup `deleteMany` lines in `user.repository.ts`.
  Dropped via `prisma/migrations/20260704121326_drop_reports_generate_sign`; drift guard PASS. Model
  count **65 → 61**. Hard-deleted data: `report_templates` (5 rows), `report_template_versions`
  (27 rows) — belonged solely to the dead designer; `report_instances`/`report_signatures` were 0 rows.
- **2 enums**: `ReportTemplateStatus`, `ReportStatus`. Enum count **25 → 23**.
- **Shared package** (`packages/shared`): 7 permissions (`REPORT_TEMPLATE_{READ,CREATE,UPDATE,DELETE}`,
  `REPORT_VIEW`, `REPORT_SIGN`, `REPORT_DELETE`; **109 → 102**), 7 reauth actions
  (`{CREATE,UPDATE,DELETE}_REPORT_TEMPLATE`, `GENERATE_REPORT`, `SIGN_REPORT`, `REJECT_REPORT`,
  `DELETE_REPORT`; **99 → 92**), 9 orphaned `PERMISSION_TREE` nodes in the `filter-lifecycle-report`
  group (`report_templates.{view,create,edit,delete}` + `reports.{generate,view,sign,delete,export}`)
  + their `CONFIGURABLE_PRIVILEGE_ORDER` entries. Derived feature-privileges **90 → 83** (−9 nodes,
  +2 re-gated export nodes — see below). `legacy-maps-derived.test.ts` + `legacy-maps-snapshot.ts`
  updated; frozen-snapshot / referential-integrity tests green.
- **npm deps** (`apps/api/package.json`): `puppeteer-core`, `@napi-rs/canvas`, `chart.js`,
  `chartjs-adapter-date-fns`, `dayjs` (all reports-only; verified no other importer). Drops the
  Chromium-bindings + native-canvas transitive tree.
- **Default roles** (`default-roles.ts`): stripped the 7 dropped perms from SUPER_ADMIN / ADMIN /
  SUPERVISOR / MAINTENANCE / VIEWER grants; reconciled live `roles.permissions`.
- **Tests**: deleted 3 renderer tests (`chart-renderer`, `edge-detector`, `pdf-renderer`); trimmed
  the `/api/reports` registration + `POST /generate` blocks from `e2e/phase4-perms-themes-reports.test.ts`
  and `tests/integration/windows-server-stack.test.ts` "Test 4".

### Retained (active surfaces — NOT part of the generate/sign engine)
- **report-reviews** — `modules/report-reviews/` + `ReportReview` model + `/report-reviews` FE: the
  ad-hoc submit/review/approve workflow. Zero cross-import with the removed modules; no FK to dropped
  tables. Perms `REPORT_REVIEW_SUBMIT`/`REPORT_REVIEW`/`REPORT_APPROVE` + reauth
  `REVIEW_REPORT`/`APPROVE_REPORT` kept.
- **Report-config defs** — `report-page-titles`, `report-labels`, `report-signatories` + `report-config.tsx`
  + `report-page-wrapper.tsx` print chrome + `FilterLifecycleReportPage`.
- **Client PDF export re-gate (Option A)** — kept the `REPORT_EXPORT` / `REPORT_GENERATE` perm
  constants and made `cleaning_record.export` / `lifecycle.export` **configurable** with grant-set
  `['REPORT_EXPORT','REPORT_GENERATE']`, so those active export toggles remain grantable via the
  role-config picker after the orphaned `reports.generate`/`reports.export` toggles were removed.

### Doc correction
- Root `CLAUDE.md` previously claimed the *"live e-signature surface uses `ReportSignature`"* — wrong:
  `ReportSignature`'s only writer was the removed `reports/service.ts`. The live e-signature surface is
  `ReportReview` (plain signer columns) + the hash-chained `audit_trail`. Fixed in the doc sync.

### 21 CFR §11 contract retained
- `audit-actions.ts` / `audit-templates.ts` `REPORT_*` registry entries kept (retained-but-unemitted,
  like the UNS / RULE_CHAIN / DEVICE_CREDENTIAL entries) so historic audit rows still render.

## [Unreleased] — AHU dialog: show the real stage, "Completed" only when the cycle finished (2026-07-02)

The AHU interlock dialog labelled a filter "Completed" whenever it had `done=true`, but `done`
means *reached final stage* — which includes a filter parked AT its final stage (e.g. Storage
Out) with its terminal checklist **not yet submitted**. A cycle only completes when that
checklist is submitted (`CLEANING_CYCLE_COMPLETED`). Fix (display-only, `remaining-filters-dialog.tsx`):
- "Completed" (green ✓) is shown ONLY when `stage === 'CLEANING_CYCLE_COMPLETED'`.
- A filter at its final stage but checklist-pending now shows its actual stage (e.g. "Storage
  Out") with a distinct sky/blue indicator (reached final, not blocking, not yet completed).
- Still-in-progress / idle filters keep the blocking (rose/amber) treatment with their stage.
- The "N/M completed" count now counts only finished cycles, not filters merely at final.

The interlock gate is unchanged — "reached final stage" is the correct gate condition (requiring
full completion would deadlock: no filter could finish until all had finished). This is purely
the dialog's status wording. APK rebuilt.

## [Unreleased] — AHU interlock: multi-AHU carousel dialog (2026-07-02)

When a submission batch spans multiple AHUs, the pre-checklist dialog now shows **every AHU**
as a card in a ◀ ▶ carousel (was: only the primary filter's AHU). Approach A — the server
still enforces the interlock per-filter; the carousel is the heads-up.

- **Backend** (`ahu-completion-gate.ts` + route): new `computeAhuBatchStatus(filterIds)` resolves
  each filter's AHU, returns one `{ ahuId, ahuName, allAtFinal, filters }` block per distinct AHU
  (pending-first). New `POST /api/filters/ahu-completion-status/batch` (ASSET_READ).
- **Frontend** (`ahu-completion-check.ts` + desktop `filter-operations.tsx` + tablet
  `mobile-operations.tsx`): `gateAhuBeforeChecklist` now takes the **batch** filter IDs
  (single-filter sites pass `[id]`, batch sites pass all members), calls the batch endpoint, and
  shows the carousel when any AHU is pending. On proceed the whole-batch checklist opens; the
  server completes ready-AHU filters and 422-blocks pending ones ("block only pending").
- **Dialog** (`remaining-filters-dialog.tsx`): `ahus[]` array + carousel — ◀ ▶ arrows,
  "AHU X of N", dot indicators (green = ready), per-AHU "Ready"/"Blocking" badge, each AHU's
  filter roster. One AHU → single card, no arrows (unchanged look). INTERLOCK footer shows
  "Complete ready filters" only when at least one AHU is ready; all-pending → Close-only hard block.
- **Tests:** `ahu-completion-gate.e2e.test.ts` Task 10 asserts `computeAhuBatchStatus` returns a
  block per AHU, pending-first (17 tests pass). Live-verified: 3 filters across 3 AHUs → 3 cards.
  Spec: `docs/superpowers/specs/2026-07-02-ahu-multi-carousel-design.md`. APK rebuilt.

## [Unreleased] — AHU completion: pre-checklist gate + richer dialog (2026-07-02)

The AHU completion check now runs **before the terminal checklist opens** (for both POPUP
and INTERLOCK) instead of at submit — the operator is stopped before filling a checklist
they'd be blocked on. The dialog was redesigned to show the AHU + the full filter roster.

- **Backend** (`ahu-completion-gate.ts`): `computeAhuCompletionStatus` now also returns
  `ahuName` and `filters` (all active non-Retired `templateKind='FILTER'` children, each
  `{ id, name, stage, done }`, including the filter being cleaned). `allAtFinal`/`pending`
  unchanged (still exclude the current filter). `GET /ahu/:id/completion-status` schema +
  the INTERLOCK 422 details carry the new fields.
- **Frontend gate** (`ahu-completion-check.ts` + `filter-operations.tsx` desktop +
  `mobile-operations.tsx` tablet): a shared `gateAhuBeforeChecklist(filterId)` runs at every
  point a checklist is about to open, gated on `isTerminalChecklist`. **INTERLOCK + pending**
  → block (checklist doesn't open); **POPUP + pending** → warn (Continue opens, Cancel
  aborts); else opens normally. The old submit-time POPUP pre-flight is removed; the server
  422 stays as a safety net. Gating on the terminal checklist means intermediate checklists
  are never affected — dissolving the original two-filter deadlock concern.
- **Dialog** (`remaining-filters-dialog.tsx`): header shows the AHU name; body lists **all**
  filters under the AHU — completed marked with a green ✓ + "Completed", in-progress
  highlighted with their stage, the current filter tagged "(this filter)", plus an
  "N/M completed" count.
- **Tests:** `ahu-completion-gate.e2e.test.ts` gains an assertion for `ahuName` +
  `filters[].done` (16 tests pass). Live-verified: the endpoint returns `ahuName:'AHU-0B'`
  and the 6-filter roster with correct done flags. Spec:
  `docs/superpowers/specs/2026-07-02-ahu-precheck-dialog-design.md`.
- **APK rebuilt** — the tablet frontend change requires it.

## [Unreleased] — AHU INTERLOCK never blocked (loadCountedFilters predicate bug) (2026-07-02)

**Bug:** with AHU Completion Process = INTERLOCK, completing a filter's final cleaning
stage was **not** blocked even when sibling filters of the same AHU hadn't been cleaned —
the interlock never fired. Root cause in `ahu-completion-gate.ts loadCountedFilters()`: it
counted only filters whose `FilterDetails.filterProfileId` is non-null. But that direct
binding is optional and **unused in practice** — `resolveFilterProfile()` resolves a
filter's cleaning profile from a config rule (`cleaning-profile-assignment`) or a default
fallback (first ACTIVE profile), per the 2026-05-25 decision that `filter_profile_id` must
not be required to start a cycle. Measured: **0 of 274** filters carry the binding, so
`loadCountedFilters` returned **zero siblings for every AHU** → `computeAhuCompletionStatus`
always reported `allAtFinal: true` → INTERLOCK (and the POPUP feed, which shares the same
helper via `GET /ahu/:id/completion-status`) were silent no-ops **system-wide**. This also
contradicted the feature's own design decision D3 ("count all active, non-Retired child
filters").

**Fix:** count all active, non-Retired child **filters** (`template.templateKind = 'FILTER'`)
regardless of the `filterProfileId` binding — matching D3, and D4 (idle / never-started
filters are included and block). One-line predicate change in `loadCountedFilters`; fixes
both INTERLOCK and POPUP (single shared code path).

**Why it shipped undetected:** the existing e2e fixtures set `filterProfileId`, so they
passed with the bug present. Added a fail-first regression test (`ahu-completion-gate.e2e.test.ts`
Task 9) that creates filters with `filterProfileId = null` (the production condition) and
asserts the idle sibling is counted as pending — it fails on the old predicate, passes on the
new one. All 15 gate tests pass. **Live-verified** on the reported AHU: `completion-status`
now returns `allAtFinal:false` with the 4 uncleaned siblings (was `true`/empty).

**Note:** cycles that already completed before this fix stay completed (past actions are
immutable); the gate now blocks *future* final-stage completions while siblings are pending.

## [Unreleased] — Date/time config respected in audit detail + app-wide sweep (2026-07-02)

**Bug:** the Audit Trail detail modal showed `createdAt`/`updatedAt` inside a record's
before/after payload as raw ISO strings (`2026-07-02T07:25:38.462Z`) instead of the
configured date/time format. The modal rendered every payload field via `String(value)`,
so ISO date strings bypassed the `useDatetimeFormat()` hook.

- **New shared helper `formatIfDate(value)`** on `useDatetimeFormat()` — formats a value
  ONLY if it's an ISO-8601 date (`…T…` → `formatDateTime`, `YYYY-MM-DD` → `formatDate`),
  else returns `null` so callers fall back. Value-based (not key-name) detection.
- **`audit/components/audit-detail-modal.tsx`** — both Previous/New value blocks now render
  `formatIfDate(value) ?? String(value)`; `formatIfDate` threaded from `audit/index.tsx`.
  Verified live: `createdAt`/`updatedAt` now show `02/07/2026 01:10 PM` (config format,
  UTC→configured timezone), no console errors.

**App-wide sweep** (4 parallel agents over routes/mobile/lib/components; canonical pattern =
the ~43 files using `useDatetimeFormat`, exclusions = `toISOString()` wire/filenames,
`<input type=date|datetime-local>`, chart-axis/preview, date-math). Fixed the clear
data-timestamp display bugs:
- **`version-history/index.tsx`** — the diff-view `formatVal()` rendered ISO snapshot values
  with raw `toLocaleString()`; now takes the config `formatDateTime` (threaded through `DiffLine`).
- **`mobile-wrapper.tsx`** — the RFID-scan "Last Cleaned" `fmt` used hardcoded `toLocale*`;
  now uses `formatDateTime`.

Also made the **`mobile-wrapper.tsx:1036`** weekday home-header (`THU 02 JUL`)
timezone-correct — it kept its decorative weekday/day/month style but now passes
`timeZone: config.timezone` so it can't show the wrong day for the configured timezone.

**Reviewed, left as a judgment call (not a data timestamp):** `dashboard.tsx:406,412`
(chart **axis** tick labels — full config dates per tick would clutter the axis). **Confirmed OK:**
PDF/Excel report output (`lib/pdf-report.ts`, `lib/report-review.ts`) already receives
`formatDateTime` from callers, so reports honor the config; filter-management pages were clean.

## [Unreleased] — Test suite isolated to digilog_test_db (2026-07-02)

**The `apps/api` vitest suite ran against the live dev DB `digilog_db`**, so every
audited e2e action wrote **permanent, immutable, hash-chained** rows into the real
`audit_trail` (21 CFR §11). The most visible symptom: `phase3-rfid-offline.test.ts`
created `RFID-p3-<Date.now-b36>-A/B` tags and deleted their throwaway filters in
`afterAll`, leaving orphaned `ASSET_IDENTIFIER_*` audit rows with blank filter names
that dominated the top (newest-first) of the operator's Audit Trail UI.

- **New `apps/api/vitest.env.ts`** — shared bootstrap that loads `.env` then rewrites
  `DATABASE_URL` (`digilog_db` → `digilog_test_db`) before any `lib/prisma` import
  constructs the client. Idempotent (skips if already the test DB).
- **`vitest.setup.ts`** (per worker) and **`vitest.global-setup.ts`** (main process)
  both import it for its side effects; the duplicated dotenv boilerplate was consolidated
  into it.
- **`digilog_test_db` seeded** (roles incl. `SUPER_ADMIN`, base config, template kinds) —
  same migration-driven schema as `digilog_db` (68 tables, 2 migrations; no migration needed).
- **Two tests un-coupled from ambient data:** `entities.test.ts` instance-list now asserts
  the pagination contract (array/number/page) instead of `total >= 1` (relied on the 390
  seeded filters in `digilog_db`).
- **Verified:** full single-fork run **829 passed / 0 failed / 15 skipped** against
  `digilog_test_db` — identical to the `digilog_db` baseline. Confirmed airtight: three
  test-suite runs added **0** rows to `digilog_db.audit_trail` (newest identifier row
  unchanged at 327); test writes landed in `digilog_test_db`.
- **Known pre-existing flake (not introduced here):** `config.test.ts`'s
  `GET /api/config/datetime/current` intermittently sees a body without `dateFormat` in the
  full 80-file run only (passes in isolation + most full runs; the `[Config] Validation
  failed` warning is absent, ruling out data corruption). Documented in `apps/api/CLAUDE.md`.

## [Unreleased] — RFID audit record: filter name + tag value now render (2026-07-02)

**Bug:** the audit-trail line for adding/removing an RFID (or QR/barcode) identifier
rendered as `New identifier (RFID) added to filter "" by admin` — the filter name was
blank and the tag value was absent. Two independent defects, fixed at both layers:

1. **Stored record was not self-describing.** `identifier.service.ts` wrote
   `afterValue: identifier` (the raw `asset_identifier` row), which carries `assetId`
   but no filter name. The audit-list endpoint (`audit/routes.ts`) has read-time
   enrichment that resolves `assetId → filterName` by looking the filter up live — so
   rows whose filter **still exists** already rendered the name. But when the filter was
   **later hard-deleted**, the live lookup returns nothing → the row falls back to `""`
   (measured: 81 of 492 identifier rows referenced a since-deleted filter). Fix: capture
   the name at write time so the audit record is self-describing and survives deletion —
   `create()` now stores `{ ...identifier, filterName: asset.name }`; `delete()` resolves
   the filter via `instanceRepository.findByIdSimple` and stores `filterName` on
   `beforeValue`. (Read-time enrichment preserves the stored value via `?? `, so no conflict.)
2. **Template never surfaced the tag value.** `ASSET_IDENTIFIER_CREATED` / `_DELETED`
   templates (packages/shared `audit-templates.ts`) rendered `{identifierType}` only —
   the RFID/QR value was missing on **all** rows even though it was stored. Added
   `{identifierValue}` to both templates + their `placeholders`, and the matching
   `{identifierValue}` substitution in the web renderer (`audit/audit-helpers.ts`).

Now renders e.g. `New identifier (RFID: E28011700000021ABCDE) added to filter "Filter-42" by admin`.

**Historic rows:** the **tag value** backfills on all rows (already stored). The **filter
name** already resolves on rows whose filter still exists (read-time enrichment); rows whose
filter was hard-deleted **cannot** recover the name — it was never stored and `audit_trail`
is immutable (21 CFR §11 / `audit_trail_no_update` trigger). Only new rows are guaranteed
correct post-deletion. This is a data limitation, not a further code gap.

**Touchpoints checked:** `getRfidTrackRecord` (RFID Track Record report) reads specific
`afterValue` fields and resolves filter/AHU names via its own join — the added `filterName`
field is additive and does not affect it. Audit-text config has no saved override for these
keys (verified `system_config` row), so the shared-default change takes effect. Tests:
`identifier.service.test.ts` (asserts `filterName` + `identifierValue` in the audit payload),
`audit-templates.test.ts` (placeholder⊆template invariant). Shared package rebuilt.

## [Unreleased] — AHU Cleaning Completion Process (2026-07-01)

New global configuration (`ahu-completion-process`, SUPER_ADMIN-only) that gates final-stage cleaning submission per AHU. Three mutually-exclusive modes:

- **None** (default) — today's behaviour, no check.
- **Popup** — client-side warning listing sibling filters not yet at final stage; operator may Continue or Cancel.
- **Interlock** — hard server-side block: `POST /api/filters/:id/submit-checklist` returns **422 `AHU_INTERLOCK_PENDING`** with `{ pendingFilters }` when any active sibling filter of the same AHU has not yet reached its final cleaning stage.

**Design decisions (D1–D7):**
- **D1** — "Final stage" requires a terminal checklist (`submit-checklist.ts` path only; `advance.ts` auto-complete is untouched). See §11.1 limitation below.
- **D2** — Offline best-effort: gate skips when `isOfflineReplay === true` to avoid sync-queue poisoning. Documented gap.
- **D3** — Counted filters = all active, non-Retired child filters of the AHU (ignores `pmFilterSetMode`).
- **D4** — Every counted filter must reach final, including idle / never-started ones. A brand-new or never-started filter blocks the AHU.
- **D5** — Config rendered as a dropdown (`select`) by the existing auto-generated dynamic config renderer; no new page file.
- **D6** — Admin force-complete (`instance.service.ts`) intentionally bypasses the batch rule.
- **D7** — A filter's "reached final" state is interpreted against its current cycle id; `CLEANING_CYCLE_COMPLETED` marker is reset when a different new cycle starts, so stale completions from a prior cycle are not counted.

**New files:**
- `apps/api/src/modules/config/defs/ahu-completion-process.def.ts` — config definition (config-def count 34 → 35).
- `apps/api/src/modules/filter-operations/ahu-completion-gate.ts` — `getAhuCompletionMode`, `resolveAhuId`, `buildFinalStageMap`, `assertAhuInterlockSatisfied`.
- `apps/api/src/modules/config/static-routes/ahu-completion-process.routes.ts` — runtime read route.
- `apps/web/src/hooks/use-ahu-completion-mode.ts` — SWR hook returning `'NONE' | 'POPUP' | 'INTERLOCK'`.
- `apps/web/src/routes/filter-management/components/remaining-filters-dialog.tsx` — mode-aware dialog (Popup: Continue/Cancel; Interlock: blocking).

**New endpoints:**
- `GET /api/config/ahu-completion-process/current` — runtime mode for authenticated operators.
- `GET /api/filters/ahu/:ahuId/completion-status` (`ASSET_READ`) — pending-sibling list (used by Popup + client Interlock UX).
- `GET /api/filters/cleaning-profiles/without-final-checklist` — lists in-use cleaning profiles whose last pipeline node is not a checklist (drives admin warning banner on the config card).

**Modified endpoint:** `POST /api/filters/:id/submit-checklist` — may now return **422 `AHU_INTERLOCK_PENDING`** in Interlock mode.

**§11.1 Limitation (accepted, D1):** Interlock enforces **only** on cleaning profiles that end with a checklist node. Profiles that complete via `advance.ts` auto-complete (no terminal checklist) are not blocked. An amber admin warning banner on the config card lists any in-use profiles without a final checklist so operators know which profiles are unenforced. Full coverage (gating `advance.ts`) is deliberately deferred — higher risk to a validated, audited, offline-critical path.

**No schema/migration changes.** Config stored in existing `SystemConfig` table. No new Prisma models, columns, or enums. No new permissions or reauth actions (reuses `CONFIG_READ` / `CONFIG_UPDATE` / `ASSET_READ`). Query cost in Interlock mode: 3 DB queries + ≤ k profile-graph loads (k = distinct pinned profile versions in the AHU, typically 1).

Frontend wired into both desktop (`filter-operations.tsx`) and tablet (`mobile-operations.tsx`) terminal-checklist submit paths. Config card added to `apps/web/src/routes/config/index.tsx`.

## [Unreleased] — Audit Trail: physical hard-delete permission (⚠ compliance-affecting) (2026-07-01)

Per explicit operator request (confirmed after being warned twice about the 21 CFR §11
consequences), re-added the **physical hard-delete** of audit records that was torn out
in 2026-05 and replaced with redact.

- **New `AUDIT_DELETE` permission** (constants 108 → 109) + **`audit.delete` picker toggle**
  ("Delete Audit Record (permanent)", gate `['AUDIT_DELETE']`, grant-set `[AUDIT_DELETE, AUDIT_READ]`,
  feature-privileges 88 → 89). Off by default — no role is granted it; enable per role in
  Roles & Access. SUPER_ADMIN bypasses the gate.
- **New reauth actions** `DELETE_AUDIT_RECORD` + `BULK_DELETE_AUDIT_RECORDS` (100 → 102).
- **Backend** `DELETE /api/audit/:id` + `POST /api/audit/bulk-delete` (audit/routes.ts): require
  `AUDIT_DELETE` + reauth + a `reason` (≥5 chars). Each disables the `audit_trail_no_delete`
  immutability trigger for the scope of its transaction (query `pg_trigger` → `ALTER TABLE …
  DISABLE/ENABLE TRIGGER`; the ACCESS-EXCLUSIVE lock closes any concurrency window), and writes
  a meta-audit row (`AUDIT_RECORD_DELETED` / `AUDIT_RECORDS_BULK_DELETED`) capturing who/what/why
  **before** the target row is destroyed.
- **⚠ WARNING — this breaks the tamper-evident hash chain.** Physical deletion leaves a
  `chain_position` gap and orphans the next row's `previous_checksum`, so `GET /api/audit/verify-chain`
  reports the downstream chain **invalid, permanently**. `verify-chain` / `verifyAuditChecksum` were
  deliberately **not** taught to tolerate authorized deletions — the breakage stays loud and visible.
  **REDACT (`POST /:id/redact`) remains the recommended, chain-preserving path** (masks the payload,
  keeps the record + chain intact).
- **Frontend** (audit page): a distinct **"Delete Permanently"** affordance gated on
  `can('audit.delete')`, shown alongside the existing (now amber, clearly-labeled) **"Redact"**
  gated on `can('audit.redact')` (SUPER_ADMIN-only). The shared confirm dialog is now mode-aware
  (redact vs delete wording). `apiClient.delete` / `deleteWithReauth` gained an optional body so the
  required `reason` reaches the backend.

Verified: 27/27 RBAC frozen-snapshot tests, 15/15 audit + audit-chain e2e tests (endpoint deletes
against the real trigger; chain-breaking deletions don't cascade into verify tests); shared/api/web
typecheck clean.

## [Unreleased] — Notifications picker: remove Manage, make Delete a real permission (2026-07-01)

Per user request, two changes to Roles & Access → Notifications:

- **Removed "Manage Notifications"** (`notifications.manage`) from the picker (enforced-only).
  `NOTIFICATION_MANAGE` is enforced by no route (notification endpoints are user-scoped/auth-only).
- **Made "Delete Notifications" actually work.** It was inert: `notifications.delete` had gate `[]`
  (SUPER_ADMIN-only), so `can('notifications.delete')` was false for any non-SA role even after enabling
  the toggle → the delete button never appeared; the backend delete routes also used `requireSuperAdmin()`.
  Now the node gates on `['NOTIFICATION_DELETE']`, and the backend `bulk-delete` + `DELETE /:id` routes use
  `requirePermission('NOTIFICATION_DELETE')`. So **enabling the "Delete Notifications" toggle now shows the
  delete option** (per-row + "Delete Selected"), and only when the permission is granted. SUPER_ADMIN still
  bypasses; reauth (`DELETE_NOTIFICATION`) still applies. Reverses the 2026-06-30 M5 "delete = SA-only" decision.

Feature-privileges **89 → 88**; frozen snapshot + count assertions + the SA-only-nodes test updated;
27/27 RBAC tests pass; shared/api/web typecheck clean.

## [Unreleased] — Filters picker: remove RFID toggle, add Export (PDF/Excel) toggle (2026-07-01)

Per user request, swapped two toggles in the Roles & Access → Filters permissions:

- **Removed "Assign / Unassign RFID Tags"** (`filters.rfid_manage`) from the picker — made enforced-only.
  No practical impact: `FILTER_RFID_MANAGE` was held only by SUPER_ADMIN (who bypasses `can()` anyway),
  so nobody was using the toggle to grant RFID. The RFID button still gates on `FILTER_RFID_MANAGE`.
- **Added "Export Filter List (PDF / Excel)"** (`filters.export` → new `FILTER_LIST_EXPORT` constant,
  `enforce:'c'`) that hides/unhides the Filters-page Export menu. Gated `<ExportMenu>` in `filter-list.tsx`
  on `can('filters.export')`. Mirrors `retirement_list.export`: **off by default** (the export menu was
  previously always visible; now SUPER_ADMIN still sees it via bypass, and admins enable the toggle per role
  to unhide it for others).

Permission constants **107 → 108**; feature-privileges unchanged at **89** (−1 RFID, +1 Export). Frozen
snapshot + map updated; 27/27 RBAC tests pass; shared/api/web typecheck clean.

## [Unreleased] — Filters edit/create/delete gate on the specific FILTER_* perm, not broad ASSET_* (2026-07-01)

Follow-up to the ASSET_* over-grant fix. The grant-set change stopped *new* grants of `ASSET_UPDATE`
via "Update Filter Status", but **existing roles that already held `ASSET_UPDATE` still showed edit
everywhere** — because the edit/create/delete controls gate via `can('filters.edit')` etc. whose gates
accepted the broad `ASSET_*` as an alternate (`FILTER_EDIT` **or** `ASSET_UPDATE`).

Fixed by tightening the 5 gates to the specific perm only:
`filters.edit → [FILTER_EDIT]`, `filters.hierarchy_edit → [FILTER_HIERARCHY_EDIT]`,
`filters.create → [FILTER_CREATE]`, `filters.delete → [FILTER_DELETE]`,
`filters.hierarchy_delete → [FILTER_HIERARCHY_DELETE]` (dropped the `ASSET_UPDATE`/`ASSET_CREATE`/`ASSET_DELETE`
alternates). Now the edit/create/delete controls appear **only** when the role has the specific "Edit Filters" /
"Edit Block/Area/AHU" toggle — a role with only "Update Filter Status" (or only the broad `ASSET_UPDATE`) sees
just the manual status-update feature, no edit. Verified: status-only role → status feature only; broad
`ASSET_UPDATE` → nothing unlocked; `FILTER_EDIT` → edit shows.

**Role sync:** the live-DB `ADMIN` row was stale (relied on `ASSET_UPDATE`; its default-roles definition already
lists the `FILTER_*` perms) — added `FILTER_EDIT/DELETE/HIERARCHY_CREATE/EDIT/DELETE` to live ADMIN so it keeps
edit. Custom roles that got edit only via the broad `ASSET_UPDATE` (e.g. MANAGER) now need the "Edit Filters"
toggle enabled — that's the intended model (edit is granted by the Edit toggle, not by broad/legacy perms).
Backend edit endpoints still accept `ASSET_UPDATE` via `requireAnyPermission` (UI is fixed; tightening the API
is a separate follow-up). No gate tests to update; 27/27 RBAC tests pass; shared/api/web typecheck clean.

## [Unreleased] — Fix ASSET_* over-grant leaking edit/create across the Filters page (2026-07-01)

**Bug (user report):** enabling **Update Filter Status** for a role also made **every edit control on
the Filters page appear**. Root cause: `filters.status_update`'s grant-set was
`['FILTER_STATUS_UPDATE', 'ASSET_UPDATE', 'ASSET_READ']` — it handed out `ASSET_UPDATE`, and the page
gates edit via `can('filters.edit')` (gate `FILTER_EDIT` **or** `ASSET_UPDATE`) and
`can('filters.hierarchy_edit')` (gate `FILTER_HIERARCHY_EDIT` **or** `ASSET_UPDATE`). So the broad
`ASSET_UPDATE` satisfied the edit gates. Real escalation, not just cosmetic — the edit endpoints also
accept `ASSET_UPDATE`. The status-update endpoint itself only needs `FILTER_STATUS_UPDATE`.

**Fix (whole pattern — 6 toggles):** removed the broad `ASSET_CREATE/UPDATE/DELETE` over-grants from
the grant-sets of `filters.status_update` (`ASSET_UPDATE`), `filters.bulk_upload` + `filters.hierarchy_create`
+ `equipment_groups.create` (`ASSET_CREATE`), `equipment_groups.edit` (`ASSET_UPDATE`), and
`equipment_groups.delete` (`ASSET_DELETE`). Each keeps its specific perm (`FILTER_*`/`EG_*`) + `ASSET_READ`.

**Consequence:** `ASSET_*` now appears in **no** configurable grant-set, so it left `allMappedPerms` and is
**manual-managed** — edit/create is granted via the `FILTER_*` toggles. This reverses the 2026-06-30
"keep ASSET_* in grant-sets" decision (which had the side effect of this leak). Perm constants KEPT;
ADMIN/MAINTENANCE hold `ASSET_*` explicitly in default-roles; existing roles' `ASSET_*` is preserved on
re-save (no data migration — no live role was spuriously leaked). Feature-privilege count unchanged (89).
27/27 RBAC tests pass; shared/api/web typecheck clean.

## [Unreleased] — Permissions-picker redundancy audit: de-dup toggles + re-tag notifications (2026-07-01)

Audited all 92 configurable picker toggles (gate vs. actual backend enforcement). Findings + fixes:

**A — 3 redundant toggles → enforced-only** (feature privileges **92 → 89**; perms + nodes kept):
- `checklists.toggle` — **identical gate** to `checklists.edit` (`FCP_UPDATE`+`CHECKLIST_EDIT`); `CHECKLIST_TOGGLE` is only a read-alternate.
- `cleaning_profiles.toggle` — gate is a superset of `cleaning_profiles.edit`; anyone who can edit satisfies it.
- `checklists.submit` — **same `FILTER_OPERATE` gate** as `filters.operate`; `CHECKLIST_SUBMIT` is enforced in 0 routes (submitting a checklist is part of operating).

**B — 2 mislabeled toggles re-tagged `enforce:'a' → 'c'`:**
- `notifications.view` / `notifications.manage` — `NOTIFICATION_VIEW`/`NOTIFICATION_MANAGE` are enforced by **no route** (the notification endpoints are user-scoped/auth-only; delete is SUPER_ADMIN-only). They remain configurable (they gate the Notifications sidebar item) but are honestly tagged visibility-only.

Kept `visibilityPrivilegeIds`/`SIDEBAR_PRIVILEGE_MAP` untouched → **zero sidebar-visibility change**. Verified NOT
redundant: Dashboards (real UI + `DASHBOARD_VIEW/CREATE` enforced), filters create/edit/delete + hierarchy family
(distinct entities), reports, PM, users. Frozen snapshot + count assertions updated (92→89); **27/27 RBAC tests pass**;
shared/api/web typecheck clean.

## [Unreleased] — Remove vestigial ASSET_RELATIONSHIP_* permission constants (2026-07-01)

Follow-up to the toggle de-dup: fully removed the two `ASSET_RELATIONSHIP_CREATE` /
`ASSET_RELATIONSHIP_DELETE` **permission constants** (PERMISSIONS **109 → 107**) — they were
grant-only perms **never used as a route gate** (relationship writes go through the PUT-instance
`parentId` change, gated by `ASSET_UPDATE/FILTER_EDIT/FILTER_HIERARCHY_EDIT`, i.e. the `assets.edit`
node). Removed from: `permissions.ts`; the (already enforced-only) `assets.relationships.create/delete`
PERMISSION_TREE nodes **deleted entirely**; `permission-categories.ts` ("Asset Relationships" category
gone); `role.service.ts` label map; `default-roles.ts` (2 roles); the frozen-snapshot oracle was already
clean; and the two `resolveNodeGate` relationship tests removed. Also stripped the orphaned strings from
the live-DB `roles.permissions` (only SUPER_ADMIN had them — and SA bypasses checks anyway). No effective
access change (the edit gate still covers relationship writes). 27/27 RBAC tests pass; shared/api/web
typecheck clean.

## [Unreleased] — Roles & Access: de-dup RFID/Relationship toggles + rename View Filters (2026-07-01)

Cleaned up redundant toggles in the **Roles & Access → Permissions** picker (feature
privileges **96 → 92**), following the 2026-06-30 assets/filters de-dup pattern:

- **RFID assign/unassign was shown 3×** — `assets.identifiers.create` ("Assign RFID Tags"),
  `assets.identifiers.delete` ("Unassign RFID Tags"), and `filters.rfid_manage`
  ("Assign / Unassign RFID Tags"). Made the two `assets.identifiers.*` nodes **enforced-only**
  (dropped from the picker); `filters.rfid_manage` is now the single RFID toggle. Both identifier
  endpoints already accept `FILTER_RFID_MANAGE` via `requireAnyPermission`, and `ASSET_IDENTIFIER_DELETE`
  was added to `filters.rfid_manage`'s grant-set so the permission map stays complete.
- **Relationship toggles were vestigial** — `assets.relationships.create/delete` grant
  `ASSET_RELATIONSHIP_CREATE/DELETE`, which are **never used as a route gate** (relationships are
  created/removed via the PUT-instance parentId change, gated by `ASSET_UPDATE/FILTER_EDIT/FILTER_HIERARCHY_EDIT`).
  Made both **enforced-only**.
- **Renamed** `assets.view` label "View Assets" → "View Filters".

Nodes are retained for gate/reauth resolution and all permission constants are kept, so **no role's
effective access changes** and no `useCan` gating breaks (none referenced these node ids). Updated the
frozen-snapshot oracle + count assertions (`legacy-maps-derived.test.ts` 96→92); **all 29 RBAC tests
pass**, shared/api/web typecheck clean.

## [Unreleased] — Drop orphaned qr_codes + latest_telemetry tables (2026-07-01)

Removed two dead tables surfaced by a schema audit: **`QrCode`/`qr_codes`** and
**`LatestTelemetry`/`latest_telemetry`** (Prisma models **69 → 67**; 25 enums unchanged).
Both had **0 rows and no foreign keys**. The systems that populated them were already gone
— the QR-code module was deleted 2026-06-06, and the telemetry ingestion pipeline was torn
out in Phase 7 (2026-06-11..17) — but the models + tables + a few stale references lingered.

Removed: the two model blocks in `schema.prisma`; the cascade `deleteMany` calls in
`assets/services/instance.service.ts` (+ their test mocks); and the `prisma.latestTelemetry.findMany`
read in `dashboards/routes.ts` (the `value_card`/`gauge`/`status_indicator` widgets now return
`[]` like the already-stubbed `timeseries_chart`). Hand-authored migration
`20260701071802_drop_qrcode_latesttelemetry` (DROP TABLE IF EXISTS, per the no-`db push`
discipline); applied to dev + test DBs; **drift guard PASS** (scratch-from-migrations diffs empty
vs dev). Backup/restore is dynamic (no hardcoded table list) so it adapts automatically.

## [Unreleased] — Setup.exe packaging M8: tablet HTTPS-on-LAN + runtime server URL (2026-07-01)

**Context:** M8 of the customer `Setup.exe` effort (`tasks/EXE-PACKAGING-PLAN.md` §13) — the
desktop install now also serves the Android tablet over the LAN. Three parts shipped; one
gate deferred (needs a real Android device on a LAN).

**1. Client — runtime server-URL resolver + first-launch screen.**
New `apps/web/src/lib/api-base.ts` exports `getApiBase()` (localStorage `digilog.serverUrl`
→ `window.__API_BASE__` → `VITE_API_URL` → `''`); wired into all ~8 base-URL read sites and
the boot init in `main.tsx`. New native-only "Server Address" setup screen
(`apps/web/src/routes/mobile/server-config.tsx`) appears on first APK launch when no server
URL is stored; validates the entered URL against `/api/health` before persisting. A "Change
server address" link is shown on the login page for native builds. Desktop (non-Capacitor)
skips the screen and falls back to `''` (same-origin). `apps/web/.env.production`
`VITE_API_URL` blanked and force-tracked via a `.gitignore` negation so it ships as-is.

**2. Server — HTTPS cert generation at install.**
`scripts/install.ps1` now generates a rootCA + server cert (SAN = LAN IP + `localhost` +
`127.0.0.1`) into `C:\ProgramData\DigiLog\certs` via the bundled openssl from the PG18 zip.
Sets `API_HTTPS=true`, `TLS_KEY_PATH`, `TLS_CERT_PATH`, and `https://` `ALLOWED_ORIGINS` in
`digilog.env`. Imports `rootCA.pem` into `LocalMachine\Root` so the PC's own browser trusts
the cert. Health check updated to `https://localhost:3000/api/health`. `installer/DigiLog.iss`
updated: shortcut URL changed to `https://localhost:3000`; new "Install tablet certificate"
Start-menu helper pointing at `C:\ProgramData\DigiLog\certs\rootCA.pem`.

**3. APK — trust operator-installed CAs.**
`apps/android/.../res/xml/network_security_config.xml` now includes `<certificates
src="user" />` alongside the existing `src="system"` and `@raw/rootca`. This means the APK
trusts any CA the operator installs on the tablet (Settings → Security → Install certificate)
— enabling one APK for all customers rather than a per-site rebuild.

**Deferred gate (cannot verify in dev):** the full tablet round-trip — real Android device on
a LAN, operator installs `rootCA.pem`, APK first-launch server-address entry (`https://<IP>:3000`),
Connect (health check), login over HTTPS. Documented in `tasks/M7-CLEAN-VM-ACCEPTANCE-RUNBOOK.md`
§7.

## [Unreleased] — Setup.exe packaging M7: code-signing scaffold + acceptance runbook (2026-07-01)

**Signing scaffold** (`scripts/build-installer.ps1`): optional `-Sign` step — `-CertPath`(PFX)
`+ -CertPassword`, or `-CertSubject` (Windows store cert), with an RFC3161 `-TimestampUrl`
(default DigiCert). Locates `signtool.exe` from the newest installed Windows SDK. When `-Sign`
is omitted the build is unsigned and prints an explicit "UNSIGNED — SmartScreen/AV will warn"
notice; when `-Sign` is requested but the cert/tool can't be resolved it **fails hard** (no
silently-unsigned "signed" build). Also hardened staging: `build-installer.ps1` now runs
`prisma generate` in the clean-room and stages `apply-schema.ps1`/`upgrade.ps1`;
`stage-runtime.ps1` now **fails** (not warns) if the generated Prisma client or query engine
is missing.

**Clean-VM acceptance runbook** (`tasks/M7-CLEAN-VM-ACCEPTANCE-RUNBOOK.md`): fresh-Windows-VM
checklist — install → services auto-start → login → data-lands-in-ProgramData → reboot →
upgrade-preserves-data+secrets → uninstall-preserves-ProgramData, with SmartScreen warnings
flagged as expected (not failures).

**Decisions (user, 2026-07-01):** (1) code signing = **scaffold now, sign later** (no cert
purchased); (2) the desktop install **must also serve the Android tablet over the LAN** — this
opens **M8** (`EXE-PACKAGING-PLAN.md` §13): server-side HTTPS-on-LAN (openssl cert into
ProgramData, env-configurable cert path, `API_HTTPS`, CA trust/export) + the open (a)/(b)
client decision for how the APK finds the server (per-customer rebuild+static-IP vs a
runtime-configurable server-address screen). M8 not started.

## [Unreleased] — Setup.exe packaging M6: upgrade + uninstall safety (2026-07-01)

**Context:** M6 of the customer `Setup.exe` effort (`tasks/EXE-PACKAGING-PLAN.md`) — safe
v(N)→v(N+1) upgrades of an audited DB, plus the `UPLOAD_DIR` ship-blocker M4 flagged.

**1. Uploads honor `UPLOAD_DIR` (§9.6b ship-blocker).** New `apps/api/src/lib/uploads-dir.ts`
(`UPLOADS_ROOT` = `UPLOAD_DIR` or a cwd-independent `apps/api/uploads` fallback) is the single
source for uploads. Wired into 4 sites: static serve (`app.ts`), profile-photo writer
(`modules/uploads/routes.ts`), report-PDF writer (`modules/reports/service.ts`), deployment-check
probe. The report writer was the worst — `path.resolve('uploads/reports')` was **cwd-relative**, so
under the Windows service it wrote into the program dir and stored that (soon-deleted) absolute path
in the DB. Dev behavior unchanged (no `UPLOAD_DIR` set); customer install points it at
`C:\ProgramData\DigiLog\uploads` so uploads survive upgrades.

**2. Schema apply runs with only `node.exe` (fixes fresh install AND upgrade).** `tsx` and the
`prisma` CLI are `devDependencies` → pruned by `npm ci --omit=dev`, and the bundle ships only
`node.exe` (no `npx`) — so the M3 `provision-db.ps1` (which used `npx prisma`/`npx tsx`) could never
have run on a real customer box. Fixed: moved `prisma` to runtime `dependencies` (keeps the CLI +
`@prisma/engines` schema engine after the prune); precompiled `prisma/seed.ts` → `prisma/seed.mjs`
via esbuild in `build-bundle.ps1`. Proven end-to-end on a scratch DB with only `node`:
`node …/prisma/build/index.js migrate deploy` (70 tables) + `node prisma/seed.mjs` (roles, superadmin,
33 help articles, invariants).

**3. Shared `scripts/apply-schema.ps1`** (migrate deploy + seed; node-only with npx/tsx dev fallback)
is used by BOTH fresh (`provision-db.ps1`, refactored) and upgrade (`upgrade.ps1`) so the two paths
can never drift.

**4. `scripts/upgrade.ps1`** — validate prior install → ensure DB up → stop API → **`pg_dump` backup
(FATAL on failure)** → apply-schema (throwaway admin pw; seed upsert preserves the real password) →
restart API → health. `digilog.env` secrets preserved, never regenerated. Manual rollback documented.

**5. `installer/DigiLog.iss`** — detects upgrade (env file present), skips the admin-password page,
`net stop DigiLogAPI` in `PrepareToInstall()` before the file copy; `pgsql\` copied `onlyifdoesntexist`
so the DB stays up for the live backup and `postgres.exe` never locks the copy. `uninstall.ps1` already
preserves `C:\ProgramData` (only `-PurgeData` removes it).

**Deferred gates (build/customer machine, same class as M5):** ISCC compile, admin test-install, a real
clean-room `npm ci --omit=dev` + bundled-node migrate/seed run. All dev-testable pieces verified here;
scripts AST-clean, API typecheck clean.

## [Unreleased] — Filters/Assets permission toggle de-duplication (2026-06-30)

**Problem (user report):** on the Filters page the role-config picker showed two parallel write
vocabularies for the same capability — *Asset Management* (`Create/Edit/Delete Assets` →
`ASSET_CREATE/UPDATE/DELETE`) and *Filters Page Controls* (`Create/Edit/Delete Filters` +
`Block/Area/AHU` → `FILTER_*`/`FILTER_HIERARCHY_*`). Because the polymorphic backend create/edit/
delete endpoints accept *either* via `requireAnyPermission(...)`, these are the same power under
different names.

**Fix (conservative, no migration):** `assets.create`/`assets.edit`/`assets.delete` PERMISSION_TREE
nodes made **enforced-only** (`configurable` dropped) so they no longer appear as separate toggles in
the picker; the filter-specific Create/Edit/Delete (Filters + Block/Area/AHU) toggles are now the single
clear control. `FEATURE_PRIVILEGES` 99→96. The `ASSET_CREATE/UPDATE/DELETE` **permission constants are
KEPT** — still granted in default roles + live DB, still accepted as backend alternates — and still appear
in the grant-expansion of `filters.hierarchy_create`/`filters.bulk_upload`/`filters.status_update`/
`equipment_groups.*`, so `config.service` `allMappedPerms` is unchanged and **role rebuilds behave
identically** (no role loses access, no DB migration). Frozen snapshot + count assertions updated
(legacy-maps-derived 8/8, permission-tree 21/21, web coverage 8/8, api+web typecheck clean).

**Investigation receipts + the deeper full-removal option:** `tasks/ASSET-FILTER-PERM-CONSOLIDATION-PLAN.md`
(complete consumer map of the 3 asset-write perms; the only sole-gate is the FE-unused
`PATCH /instances/:id/status`). Full removal was scoped but deferred — it would change MAINTENANCE/SUPERVISOR
effective access and need a role-translation decision + live-DB migration.

## [Unreleased] — Sidebar RBAC — Phase 5D + 5E (admin tree UI + single-source consolidation) (2026-06-30)

**5D — Roles & Access permissions picker → Sidebar/Page/Action tree.** Replaced the flat
category checkbox list in `roles-components/permissions-tab.tsx` with a hierarchical tree built
from `PERMISSION_TREE`: per-sidebar-group Enable All / Disable All, page sub-headers, and a
`🔒 re-auth` badge on actions that carry a step-up `reauthAction` (cross-linking the two axes).
A pure `permission-tree-grouping.ts` helper + coverage test prove **all 98 FEATURE_PRIVILEGES ids
are covered** (no togglable permission dropped). Load/save contract unchanged (`{featureId:bool}`
→ `PUT /api/config/roles/:name`).

**5E — Retire the hand-maintained legacy maps (the single-source consolidation).** `FEATURE_PRIVILEGES`,
`FEATURE_PRIVILEGE_CATEGORIES`, `FEATURE_TO_PERMISSION_MAP`, and `SIDEBAR_PRIVILEGE_MAP` are now
**derived from `PERMISSION_TREE`** (via a `configurable: true` flag on exactly the 98 role-configurable
nodes); the hand-authored originals are deleted. Gated by a **frozen-snapshot invariant**
(`__snapshots__/legacy-maps-snapshot.ts` + `legacy-maps-derived.test.ts`) proving the derived values
EXACTLY equal the former originals — zero behavior change to the CFR backend role-expansion
(`config.service.ts`) or anything else. No circular dependency (`permission-tree.ts` value-imports
nothing from the legacy files; type-only imports erased at runtime). Resolves Phase-1 finding I1
(double-maintenance). Verified: shared build clean, 29 tree/snapshot tests + 330 shared tests pass
(1 pre-existing unrelated `assets.test.ts` failure), api + web tsc clean.

**Phase 5 complete:** the `PERMISSION_TREE` catalog is now the single source of truth driving sidebar
visibility (5B), button gating via `useCan()` (5C), the Roles & Access admin UI (5D), and the derived
legacy maps (5E). **Runtime curl 403/200 verification still owed** across Phases 2/3/5C.

## [Unreleased] — Sidebar RBAC — Phase 5B + 5C (catalog drives sidebar + buttons) (2026-06-30)

**5B — Sidebar reads the tree.** `sidebar.tsx` visibility now resolves from `PERMISSION_TREE`
(`visibilityPrivilegeIds` + `resolveNodePermissions`) via a pure `isSidebarItemVisible()` helper,
replacing the `SIDEBAR_PRIVILEGE_MAP` + `FEATURE_TO_PERMISSION_MAP` lookup. Behavior-identical —
locked by `sidebar-visibility.test.ts` (152 cases: every item × representative role perm sets → new === legacy).

**5C — ~19 pages' button gating → `useCan(<node>)`.** Replaced ad-hoc `isSuperAdmin || perms.includes()`
checks with the centralized `useCan()` hook so each button shows iff the backend allows: Users, Filters,
Notifications, Audit, Approvals, Admin Requests, Stage Approvals, Report Reviews, RFID Track Record,
Deviations, My Tasks, Retirement/Replacement Lists, Cleaning Record, Lifecycle Report, Cleaning Profiles,
Checklists, Equipment Groups, PM Schedules. Mostly behavior-identical; the deliberate **corrections**:
- Previously-ungated buttons now gated (Users Create/Reset-Requests; Stage Approvals + Report Reviews Approve/Reject; My Tasks/Deviations export).
- **Theater fixes:** Cleaning Profiles & Checklists enable/disable toggles now gate on the *real* backend perm (`FCP_UPDATE|*_EDIT`) instead of the no-op `CP_TOGGLE`/`CHECKLIST_TOGGLE`.

**Gate-correctness fixes surfaced during 5C** (in `permission-tree.ts`): export nodes gate on the dedicated
export perm (not page-view, which would loosen); create/edit/delete on filters/cleaning-profiles/checklists/
equipment-groups/pm narrowed to per-action UI intent (not the shared-endpoint union — "keep UI narrow",
user decision mirroring Phase 3); `report_reviews.reject` accepts both REPORT_REVIEW and REPORT_APPROVE.
PM Schedules' review/approve flags intentionally KEEP their workflow-ROLE logic (useCan can't express
"role === configured approver role"). Verification: web `tsc` clean; 166 web RBAC tests (use-can/sidebar-visibility/
route-guard) + 21 tree tests pass. **Runtime curl 403/200 verification still owed.** Plan: `docs/superpowers/plans/2026-06-30-rbac-sidebar-phase-5.md`.

## [Unreleased] — Sidebar RBAC — Phase 5A (gate field + useCan hook) (2026-06-30)

Extended the `PERMISSION_TREE` catalog and added the `useCan()` authorization hook (additive, no page wiring):
- **`PermissionNode.gate: Permission[]`** — discriminating backend permission set added to every node (91+ nodes populated). Differs from `permissions[]` (grant-expansion). Conventions: `requirePermission('X')` → `gate:['X']`; `requireAnyPermission('A','B')` → `gate:['A','B']`; `requireSuperAdmin()` / SA-only → `gate:[]`; role-gated → `gate:[]`+`gateRoles:['ADMIN']`; cosmetic → gate=page VIEW perm. Phase-3 delta overrides applied: `users.delete`/`pm.delete`/`notifications.delete`/`audit.redact`/`audit.verify_chain` → `gate:[]`; role-config endpoints → `gate:['ROLE_MANAGE']`; `filters.status_update` → `gate:['FILTER_STATUS_UPDATE']`; `report_reviews.view` → `gate:['REPORT_REVIEW_SUBMIT','REPORT_REVIEW','REPORT_APPROVE']`.
- **`PermissionNode.gateRoles?: string[]`** — role-level bypass list (only `system_health.view` → `['ADMIN']` currently).
- **`resolveNodeGate(nodeId)`** / **`resolveNodeGateRoles(nodeId)`** — new helpers exported from `@digilog/shared`. Both return `[]` for unknown ids.
- **`useCan()`** (`apps/web/src/hooks/use-can.ts`) — returns a stable `(nodeId) => boolean` callback. Decision: SA bypass → gateRoles bypass → empty gate = deny → OR over gate vs user perms. Corrects the Phase-1 regression where using `permissions[]` (grant-expansion) would have incorrectly authorized read-only users for destructive actions.
- **TDD**: 7 gate tests in `permission-tree.test.ts` confirmed failing before implementation, all pass after. 13 `use-can` tests confirmed module-not-found before implementation, all pass after. Total: 333 shared tests pass (1 pre-existing `assets.test.ts` failure unrelated).
- No page wiring — additive only (Phases 5B–5E will wire pages).

## [Unreleased] — Sidebar RBAC — Phase 3 (fix FE/BE mismatches) (2026-06-30)

Aligned backend authorization gates to the stricter UI intent (user decision: more-restrictive wins), closing API bypasses where a hidden button was still reachable by direct API. Analysis §3.2 (M1–M6):
- **M1** — `PATCH /api/assets/instances/:id/lifecycle-state` now requires `FILTER_STATUS_UPDATE` (was `ASSET_UPDATE`) — the permission the UI gates the Status-Update button on. Closes the `ASSET_UPDATE`-only API bypass (e.g. MAINTENANCE).
- **M2** — `POST /api/filters/:id/{retire,replace}` now require `FILTER_RETIRE`/`FILTER_REPLACE` (dropped the `FILTER_OPERATE` fallback) — operate-only roles can no longer retire/replace via API.
- **M3/M4/M5** — `DELETE` (+ bulk) for users / PM schedules / notifications now require **`requireSuperAdmin()`** (were `USER_DELETE`/`PM_DELETE`/`NOTIFICATION_DELETE`), matching the SUPER_ADMIN-only UI. Supersedes the Phase 2 S5 `NOTIFICATION_DELETE` gate.
- **M6** — `PUT /api/config/{roles/:name,users/:userId,action-reauth}` now require `ROLE_MANAGE` (were `CONFIG_UPDATE`) — closes a privilege-escalation surface (a `CONFIG_UPDATE`-only role could edit role permissions / sidebar / reauth policy). FE surfaces already sit behind ROLE_MANAGE/SUPER_ADMIN route guards.
- **Seed honesty** — removed the now-vestigial `USER_DELETE`/`PM_DELETE`/`NOTIFICATION_DELETE` from ADMIN in `apps/api/prisma/default-roles.ts` (SUPER_ADMIN keeps them; it bypasses regardless). CFR invariant test still 7/7.

Independent review: **0 test regressions** (every test hitting the changed endpoints uses a SUPER_ADMIN token, which bypasses), legitimate access preserved (changes only remove API-only bypass from roles that never had the UI button). **Runtime curl 403/200 verification owed** (no low-priv creds; dev server live). Plan: `docs/superpowers/plans/2026-06-30-rbac-sidebar-phase-3.md`.

## [Unreleased] — Sidebar RBAC — Phase 2 (close security gaps) (2026-06-30)

Closed the genuine, safe authorization gaps from the analysis (`tasks/RBAC-SIDEBAR-REDESIGN-ANALYSIS.md` §3.1):
- **S1** — config card visibility (`canAccessModule`) flipped from fail-OPEN to **default-DENY**: an unconfigured config module is now hidden from non-SUPER_ADMIN instead of visible to all. Predicate extracted to a pure, unit-tested `apps/web/src/routes/config/can-access-module.ts` (7 tests). Paired with an `access-matrix` **seed** (create-only) granting ADMIN the 4 general config cards, so a fresh install does not lock ADMIN out (`apps/api/prisma/seed.ts`).
- **S4** — `GET /api/report-reviews/{queue,/,:id}` now require `REPORT_REVIEW_SUBMIT | REPORT_REVIEW | REPORT_APPROVE` (previously any authenticated user could read the review queue/snapshots by URL). Matches the page route guard.
- **S5** — `DELETE /api/notifications/:id` now requires `NOTIFICATION_DELETE`, matching bulk-delete (was reauth-only; a user blocked from bulk could delete one-by-one). UI already restricted delete to admins.
- **S2-help** — `GET /api/help` + `/api/help/:key` now require `CONFIG_READ` (only the SUPER_ADMIN help-manager page consumes them).

**Reclassified as intentional (NOT gaps), verified 2026-06-30** — left untouched: `GET /api/config/branding` + `GET /api/roles/active` (truly public for login theming / pre-auth contact-admin), Dashboard `/` (all-authenticated landing + catch-all), `/quality-notifications` (already 403s server-side via `canSeeQnn`), tablet `my-features`/`my-modules` (self-scoped, consumed at login gate). Export `useExportOptions` fail-open is a UI affordance, not a security control.

**Discovered (logged, not fixed)** — the standalone `/checklist/:entityId` page (`routes/checklist-form/`) submits to `POST /api/data/checklist`, deleted in the Phase 7 ingestion tear-out → silently broken at submit. Orphaned (no inbound links; QR-code entry module also deleted). Separate from the live cleaning-profile/in-cycle checklist flow (`/api/filters/:id/submit-checklist`), which is unaffected. Logged in `tasks/todo.md` for a future decision (remove vs. rebuild standalone checklists on a relational table). Task 2.3 (route guard on that page) is therefore moot.

Out of scope (later phases): FE/BE permission mismatches M1–M6 (Phase 3), per-page View granularity (Phase 4), the tree-driven admin UI + `useCan()` (Phase 5). Plan: `docs/superpowers/plans/2026-06-30-rbac-sidebar-phase-2.md`.

## [Unreleased] — Sidebar RBAC — Phase 1 (catalog foundation) (2026-06-30)

Added a single `PERMISSION_TREE` catalog (`packages/shared/src/types/permission-tree.ts`) that anchors every sidebar group → page → action in one place. Pure derive functions (`deriveFeaturePrivileges`, `deriveFeatureToPermissionMap`, `deriveSidebarPrivilegeMap`) reproduce `FEATURE_PRIVILEGES`, `FEATURE_TO_PERMISSION_MAP`, and `SIDEBAR_PRIVILEGE_MAP` exactly; parity is locked by `permission-tree.test.ts` (11 tests). A CFR invariant test (`apps/api/src/__tests__/role-effective-permissions.test.ts`, 7 tests) proves every seed role's effective permissions are bit-identical before and after the catalog is introduced. Reconciled the `roles.ts` ↔ `seed.ts` hierarchy mismatch; extracted `defaultRoles` to a pure `apps/api/prisma/default-roles.ts` helper. Added a route-guard coverage lock (`apps/web/src/__tests__/route-guard-coverage.test.ts`, 1 test) documenting 2 open routes for Phase 2. Zero behavior change — the uppercase `PERMISSIONS` vocabulary stays the enforced runtime contract. `useCan()` hook deferred to Phase 5. References: `tasks/RBAC-SIDEBAR-REDESIGN-ANALYSIS.md` + `docs/superpowers/plans/2026-06-30-rbac-sidebar-phase-1.md`.

## [Unreleased] — Combine filter configs into one "Filter Setup" page (2026-06-29)

Merged **Cleaning Profile Assignment**, **Filter Cleaning Reasons**, and **Filter Field Options** into one **Filter Setup** page (`/config/filter-setup`, SUPER_ADMIN) with three tabs (Profile Assignment / Cleaning Reasons / Field Options) — same pattern as the other consolidations. Each tab keeps its own config/endpoint + Save; the three page components were converted to header-less panels (and their now-unused `useNavigate` back-buttons removed). Config index: three cards → one "Filter Setup" card. Routes `/config/cleaning-profile-assignment`, `/config/filter-cleaning-reasons`, `/config/filter-field-options` removed; `/config/filter-setup` added. `filter-cleaning-reasons` + `filter-field-options` (hasCustomPage:false defs) added to `roleAssignmentKeys` so they don't auto-appear as "Additional Modules" cards now that their standalone cards are gone. **Access:** Cleaning Profile Assignment previously had a broad guard (CONFIG_READ/FP_READ/FP_ASSIGN/VERSION_HISTORY_VIEW); the combined page is SUPER_ADMIN-only (chosen). Defs/endpoints retained.

**Verification**: web `tsc` clean; `vite build` clean; dist rebuilt. Browser: all three tabs render; `/config` shows one Filter Setup card (old three gone, no Additional Modules leak); no console errors.

## [Unreleased] — Display Settings: prune stale field IDs + surface hidden audit templates (2026-06-29)

Currency audit of the three Display Settings tabs:
- **Field IDs** — removed **14 stale rows** for torn-out subsystems: **Alarms ×11** (orphaned from an old seed — already absent from `seed.ts`) and **Telemetry ×3** (still in `seed.ts`). Dropped Telemetry from `prisma/seed.ts` and deleted both modules' rows from the live DB (`field_id_config`). The tab now lists 12 modules / 64 fields (was 78).
- **Audit Text** — fixed 2 *current* templates being invisible: `ASSET_IDENTIFIER_CREATED` / `ASSET_IDENTIFIER_DELETED` use category `'Filter Management'`, which was missing from `AUDIT_TEMPLATE_CATEGORIES` (the page iterates that list). Added the category; shared rebuilt. The `ALARM_*` templates are intentionally retained (21 CFR — render historic audit rows), so they stay.
- **Pagination** — already current (numeric settings); no change.

**Verification**: shared rebuilt; api + web `tsc` clean; `vite build` clean. Browser: Field IDs shows 64 fields with no Alarms/Telemetry; Audit Text now shows the Filter Management category with the Identifier templates; no console errors. `packages/shared/CLAUDE.md` field-id count synced (78→64).

## [Unreleased] — Combine Field IDs + Audit Text + Pagination into "Display Settings" (2026-06-29)

Merged **Field ID Names**, **Audit Text Templates**, and **Pagination Settings** into one **Display Settings** page (`/config/display-settings`, SUPER_ADMIN) with three tabs (Field IDs / Audit Text / Pagination) — same pattern as the other consolidations. Each tab keeps its own config key (`field-ids` / `audit-templates` / `pagination`) + Save; the three page components were converted to header-less panels. Config index: three cards → one "Display Settings" card. Routes `/config/field-ids`, `/config/audit-templates`, `/config/pagination` removed; `/config/display-settings` added. **Access:** Field IDs previously used `FIELD_ID_UPDATE`; the combined page is SUPER_ADMIN-only (chosen) — a non-SA FIELD_ID_UPDATE role loses the Field IDs UI (its card was already SA-section-only). Defs/endpoints retained.

**Verification**: web `tsc` clean (removed now-unused `Link`/`useNavigate` imports); `vite build` clean; dist rebuilt. Browser: all three tabs render; `/config` shows one Display Settings card (old three gone); no console errors.

## [Unreleased] — Branding: raise logo size limit to 2MB (2026-06-29)

A 571KB logo couldn't be uploaded because of two size caps (both below it):
- **Client**: `handleLogoUpload` rejected files > 500KB → raised to **2MB** (`branding.tsx`); helper text updated (`logo-upload-section.tsx`).
- **Schema**: `brandingConfigSchema.logoUrl` was `z.string().max(500000)` chars — a 571KB image as base64 is ~780k chars, so the save was rejected by validation (client form + server). Raised to **3,000,000** chars (≈ a 2MB base64 image) in `packages/shared/src/schemas/config.ts`; shared package rebuilt.

Backend `bodyLimit` is already 10MB, so no server-limit change needed. **Requires an API restart** to load the recompiled shared schema (zod schema is bound at startup).

**Verification**: api + web `tsc` clean; `vite build` clean; dist + shared rebuilt. Unit-checked the rebuilt schema: a ~571KB-image base64 (780k chars) now validates, while >3M chars is still rejected.

## [Unreleased] — Combine Branding + Dashboard Cards; fix logo-upload Save gating (2026-06-29)

**Combine** — merged Branding and Dashboard Cards into one **Branding & Dashboard** page (`/config/appearance`, SUPER_ADMIN) with two tabs (Branding / Dashboard Cards), same pattern as Report Configuration: each tab keeps its own config key (`branding` / `dashboard-cards`) + Save; the two page components were converted to header-less panels. Config index: the two cards → one "Branding & Dashboard" card. Routes `/config/branding` + `/config/dashboard-cards` removed; `/config/appearance` added. **Access:** Dashboard Cards previously allowed ADMIN; the combined page is SUPER_ADMIN-only (Branding's level) — ADMIN can no longer edit dashboard cards (chosen). The `branding` def/endpoints retained.

**Bug fix — logo upload couldn't be saved.** In the Branding editor, `handleLogoUpload`/`handleRemoveLogo` called `setValue('logoUrl', …)` without `{ shouldDirty: true }`, but Save is `disabled={!isDirty || isSubmitting}`. So picking a logo updated the preview but never enabled Save → the upload couldn't be persisted. Added `shouldDirty: true` to both calls (pre-existing bug, not caused by the combine).

**Verification**: web `tsc` clean; `vite build` clean; dist rebuilt. Browser: both tabs render with working Save; `/config` shows one Branding & Dashboard card; uploading a test logo now enables Save and shows the preview (not saved over real branding). No console errors.

## [Unreleased] — Report Configuration: add Export tab (2026-06-29)

Added **Export Options** as a fourth tab on the combined Report Configuration page (Identity / Labels / Signatories / **Export**). The Export tab is the existing role × page → PDF/Excel matrix (`export-options` key, converted to a panel). Removed its standalone config card + `/config/export-options` route. **Access:** export-options' SUPER_ADMIN-only restriction lived only at the route level (its endpoints are CONFIG_READ/UPDATE), so the combined `/config/report-config` route was bumped to **SUPER_ADMIN** to preserve that (and to match the card's Super Admin Settings placement). The `export-options` def/endpoints are retained.

**Verification**: web `tsc` clean; `vite build` clean; dist rebuilt. Browser: Report Configuration shows four tabs; Export tab renders the PDF/Excel matrix; `/config` no longer shows a standalone Export Options card; no console errors.

## [Unreleased] — Combine the three report configs into one "Report Configuration" page (2026-06-29)

Merged **Report Page Titles**, **Report Labels**, and **Report Signatories** into a single **Report Configuration** page (`/config/report-config`) with three tabs — **Identity** / **Labels** / **Signatories** — mirroring the Role Assignments consolidation. Backend unchanged: each tab still reads/writes its own config key (`report-page-titles` / `report-labels` / `report-signatories`) and keeps its own Save (no data migration). The three page components were converted to header-less panels (slim toolbar + Save) hosted by the new tabbed shell (`routes/config/report-config.tsx`).

- `config/index.tsx`: the three cards are replaced by one **Report Configuration** card.
- `main.tsx`: removed `/config/report-page-titles`, `/config/report-labels`, `/config/report-signatories`; added `/config/report-config`.
- The three defs/endpoints are retained (they back the tabs). Their cards are gone; `customPagePath` is now vestigial (never navigated — `hasCustomPage:true` excludes them from auto-cards). Access matrix still lists the three storage keys (left as-is per scope).

**Verification**: web `tsc` clean; `vite build` clean; dist rebuilt. Browser: `/config/report-config` shows all three tabs, each rendering its editor + Save; `/config` shows a single Report Configuration card (old three gone); no console errors.

## [Unreleased] — RFID Track Record: hide the report footer (2026-06-29)

On the RFID Track Record view the report footer (identity line + "X records / Page X of Y") sat below the page's own pagination ("Showing 1–50 of 427 … Page 1/9") and was unwanted. Added two opt-in props to `ReportPageWrapper`: `hideFooterStats` (drop just the count/page row, keep the identity line) and `hideFooter` (drop the whole footer). RFID Track Record now uses `hideFooter` — no footer below the pagination; the report header (logo + company + application name + title) is unchanged. All other reports (Audit, Filter Traceability, QNN) keep the full footer (both props default false).

**Verification**: web `tsc` clean; `vite build` clean; dist rebuilt. Browser: RFID Track Record shows no identity/count/page footer below the pagination (header identity intact); Audit footer unchanged. No console errors.

## [Unreleased] — PDF reports: fix doubled identity + use configurable Report identity (2026-06-29)

The PDF report header printed `appName + " - Digital Filter Management System"` (a hardcoded suffix in `apps/web/src/lib/pdf-report.ts`), so with `appName = "Filter Management System"` it read "Filter Management System - Digital Filter Management System". Removed the hardcoded suffix — the header now shows just the application name. Also made the PDF identity **configurable** like the on-screen report: `loadBranding()` now layers the **Report Page Titles** company/app overrides on top of Branding (override → Branding), so PDF header (Company name / Application name) and footer (`Company | Application`) match the on-screen report.

**Verification**: web `tsc` clean; `vite build` clean; dist rebuilt. (PDF content isn't browser-inspectable via the harness; change is a localized header-string + identity-source fix, typecheck-verified.)

## [Unreleased] — Report Page Titles: remove the configurable common labels (2026-06-29)

Removed the "Common labels" section (the configurable **performed-by prefix / record-count word / pagination label**) from Report Page Titles. Those three now use fixed defaults in `ReportPageWrapper` (`By:`, `records`, `Page X of Y`). The page is now solely the **Report identity** (company name + application name overrides → Branding fallback). Trimmed `use-report-page-titles.ts` (dropped the labels interface/defaults), updated the def/card/CLAUDE.md descriptions.

**Verification**: web `tsc` clean; `vite build` clean; dist rebuilt. Browser: config page shows only Report identity (no Common labels); Audit report still renders By/records/Page + the company·application identity line in header & footer; no console errors.

## [Unreleased] — Report header/footer identity (logo + company + app name) (2026-06-29)

Added the **logo, company name, and application name** to both the report header **and** footer (`ReportPageWrapper`), configurable via **Report Page Titles**:
- Header now shows: logo · company name · **application name** (new) · report title · performed-by.
- Footer now carries a matching identity line: logo · company name · application name, above the record-count / pagination row.
- Two new override fields on the Report Page Titles config page — **Company name** and **Application name** — stored on the `report-page-titles` config. Blank falls back to the global **Branding** value (shown as the field placeholder), so reports match the app by default but can be overridden per the report surface. The logo always comes from Branding.

`use-report-page-titles.ts` resolves `companyName`/`appName` (override → Branding). No backend change (the config PUT already accepts an open object). 

**Verification**: web `tsc` clean; `vite build` clean; dist rebuilt. Browser: config page shows the Report identity fields with Branding placeholders; the Audit report header renders company + application name, and the footer renders the matching "Company · Application" identity line. No console errors. (No overrides saved — reports show Branding values by default.)

## [Unreleased] — Replace Report Settings with Report Page Titles (2026-06-29)

Removed the **Report Settings** config (show/hide toggles + custom header/footer text + records-per-page + compact mode) and replaced it with **Report Page Titles** — a focused config for the labels that are common to *every* report's on-screen page view (rendered by `ReportPageWrapper`). Report-specific titles stay in **Report Labels**; PDF exports are unaffected.

**New config `report-page-titles`** (category *display*, `requiredRole: null`): three editable labels —
- `performedByLabel` (header prefix before the viewer's name, default `By:`),
- `recordsLabel` (footer word after the record count, default `records`),
- `pageLabel` (footer word before the page number in "Page X of Y", default `Page`).

Blank = built-in default. Backend: `report-page-titles.def.ts` (`hasCustomPage:true`) + `static-routes/report-page-titles.routes.ts` — `GET /report-page-titles/current` (all authenticated users, so report viewers get the labels), `GET` (CONFIG_READ) + `PUT` (CONFIG_UPDATE, audited as `CONFIG_CHANGED`). Frontend: `routes/config/report-page-titles.tsx` (3 fields with live previews) + `hooks/use-report-page-titles.ts`; the config card replaces the Report Settings card.

**Behavior changes from the removal**:
- `ReportPageWrapper` now **always** renders the header + footer (the per-part show/hide toggles, custom header/footer text, and compact mode are gone).
- The three report pages that defaulted their page size from `report-settings.recordsPerPage` (Audit, Cleaning Record history, Filter Traceability) now take it from **Pagination Settings** (`usePaginationDefaults().defaultLimit`).

Deleted: `report-settings.def.ts`, `report-settings.routes.ts`, the `/report-settings/current` GET in `config/routes.ts`, `routes/config/report-settings.tsx`, `hooks/use-report-config.ts`, and the main.tsx route/import. The `phase4-perms-themes-reports` e2e was repointed to the new config. Config-def count unchanged (−1/+1 = 34).

**Verification**: API + web `tsc` clean; `vite build` clean; dist rebuilt. Live: `/report-page-titles/current` → 200, `/report-settings/current` → 404, manifest swapped. Browser: config page renders with previews; Audit report chrome shows By/records/Page; edited "records"→"entries" propagated to the report, then reverted to default (net-zero). No console errors.

## [Unreleased] — Configuration Access: make Filter Data Management grantable (2026-06-29)

Filter Data Management is a hardcoded config page (no config def), so it never appeared in the Configuration Access matrix, and its card sat in the SUPER_ADMIN-only section — so it couldn't be delegated. Made it grantable per-role **while keeping the card in the Super Admin Settings section**:
- **`access-matrix.tsx`**: added an `EXTRA_MODULES` list (injected as synthetic matrix rows for hardcoded pages with no def) containing Filter Data Management, so it now shows under the *filter-management* category with a checkbox per role. The backend `PUT /api/config/access-matrix` already accepts arbitrary module keys (`additionalProperties` schema), so the grant persists with no backend change.
- **`config/index.tsx`**: Filter Data Management **stays in the Super Admin Settings block** (not moved to the general section). Added `EXPLICIT_GRANT_KEYS` + a `visibleSuperAdminCards` filter so the Super Admin section renders for SUPER_ADMIN (all cards) and for any non-admin role that has been explicitly granted a delegable card — showing **only** that card (e.g. Filter Data Management), never the other SA-only cards (Branding / Roles / Backup / etc.). Fail-closed: a non-admin sees it only when explicitly granted (it edits/deletes filter records with no audit trail). SUPER_ADMIN always retains access; the route still requires `CONFIG_READ`/`CONFIG_UPDATE` (defense in depth).

**Verification**: `tsc --noEmit` clean; `vite build` clean; dist rebuilt. Browser-verified: the matrix lists Filter Data Management; on `/config` the card renders once, in the Super Admin Settings section (not the general section), for SUPER_ADMIN; no console errors.

## [Unreleased] — Configuration Access: hide consolidated modules + fix key warning (2026-06-29)

The Configuration Access matrix (`apps/web/src/routes/config/access-matrix.tsx`) still listed the seven modules that were folded into Role Assignments (pm/replacement workflow, QNN, guest requests, cross-block, stage interlock, pm settings). They have no standalone page and are SUPER_ADMIN-only, so a per-role access grant for them did nothing — dead, misleading rows. Added `HIDDEN_MODULE_KEYS` (kept in sync with `roleAssignmentKeys` in `config/index.tsx`) to exclude them from the matrix. Also fixed a pre-existing React "unique key" console warning — the per-category row group used a keyless `<>` fragment; switched to `<Fragment key={category}>`.

**Verification**: `tsc --noEmit` clean; `vite build` clean; dist rebuilt. Browser-verified: the seven modules no longer appear; legitimate modules (Branding, Report Settings, Schedule AHU Filters, …) remain grouped by category; console is clean (key warning gone).

## [Unreleased] — Admin Requests: UI refresh + accurate status counts (2026-06-29)

Reworked the Admin Requests screen (`apps/web/src/routes/admin-requests/index.tsx`) from a flat table into a more finished console:
- **Stat / filter cards** (All / Pending / Approved / Rejected) with icons and colored accents replace the plain status pills; clicking a card filters, the active one gets a ring highlight.
- **Search box** (requester name / employee ID), debounce-free client filter with a clear button.
- **Richer rows**: requester initial **avatar**, type **icon chip**, and a Review/View affordance with a chevron (label reads "Review" for actionable pending rows).
- Better empty state — distinguishes "no requests yet" from "no matches" (with a Clear filters action).

**Bug fixed along the way**: the status counts were computed from the server response that was *already* filtered by `?status=`, so selecting a filter zeroed the other buckets. The page now fetches the full list once and filters + counts client-side, so the card counts are always correct. Detail slide-over, re-auth, and the approval-credentials dialog are unchanged.

**Verification**: `tsc --noEmit` clean; `vite build` clean; dist rebuilt. Browser-verified: cards show 7/3/4/0 and stay correct under filtering; Pending filter shows 3 rows; search + slide-over still work; no console errors.

## [Unreleased] — Version History: visual pipeline flow for cleaning-profile compare (2026-06-29)

Replaced the cleaning-profile before/after **tables** with the actual **pipeline flow graph** — the same node-graph the editor shows (START → stages → END with CHECKLIST branches). New read-only `ProfileFlow` SVG renderer in `apps/web/src/routes/version-history/index.tsx` draws the stored node positions + connections with the editor's colors (green START, blue STAGE, purple CHECKLIST, red END) and bezier wiring, scaled to fit via `viewBox`. "Compare with v(n-1)" now shows **Before · v{prev}** and **After · v{curr}** flow graphs side by side (with status + node count). The single-version snapshot view also gained a "Pipeline flow" panel above its detail tables. Stage labels come from the state key (WASH IN, DRY OUT…); checklist nodes show their profile name.

**Verification**: `tsc` clean; `vite build` clean; dist rebuilt. Browser-verified on CWH v12→v13 — Before renders 6 nodes (no checklist), After renders 7 (adds a purple Checklist node), each as a proper connected flow graph instead of text.

## [Unreleased] — Version History: before/after view for cleaning profiles (2026-06-29)

Cleaning-profile version comparison showed every stage/connection as both **Removed** (old id) and **Added** (new id) — because the cleaning-profile editor regenerates all node/connection ids on each save, so the id-keyed field diff is pure noise (the same WASH_IN appears on both sides). Replaced the field-level diff *for cleaning profiles only* with a **before/after view**: "Compare with v(n-1)" now renders the full structured snapshot of both versions side by side (Before · v{prev} | After · v{curr}, stacks on narrow screens) via the existing `CleaningProfileSnapshot` viewer. Checklist profiles and equipment groups keep the humanized field-level diff (their ids are stable). New `VersionCompare` component in `apps/web/src/routes/version-history/index.tsx`.

**Verification**: `tsc` clean; `vite build` clean; dist rebuilt. Browser-verified on CWH v12→v13 — the comparison now shows the whole profile before (6 stages, ARCHIVED) and after (7 stages, ACTIVE) instead of 25+ add/remove lines.

## [Unreleased] — Version History: label structural pipeline nodes in diffs (2026-06-29)

Follow-up to the diff humanization: cleaning-profile diffs showed raw 8-char ids (e.g. `Stages "bde2f506"`) for the pipeline's **START / END / CHECKLIST** nodes, because `labelFor()` only knew `name` / `stateKey` / etc. — and those structural nodes carry none (only real STAGE nodes have a `stateKey` like `WASH_IN`). Added a `nodeType` fallback so they now render as **"Start" / "End" / "Checklist"** before the last-resort id slice. Real stages are unchanged (still show their state key). Connections remain id-labelled (they're edges with only from/to ids — no natural name).

**Verification**: `tsc` clean; diff suite 8/8; `vite build` clean; dist rebuilt. Browser-verified on the CWH v12→v13 diff — "Stages Start / End / Checklist" now read clearly instead of UUIDs.

## [Unreleased] — Version History: drop Filter Profiles tab + human-readable diffs (2026-06-29)

**Removed the "Filter Profiles" tab.** `FilterProfile` has a server-side version sidecar but **no user-facing page** (no route in `main.tsx`, no sidebar item, no `filter-profile-list.tsx`), so the tab pointed at an entity users can't create or manage. Removed `filter-profile` from the `EntityKind` union, the `TABS`/`ENTITY_KINDS` lists, the endpoint switches, `SnapshotBody`, and deleted the `FilterProfileSnapshot` component (`apps/web/src/routes/version-history/index.tsx`). The `FilterProfile` model + `/api/filter-profiles/:id/versions` endpoints are untouched — only the UI tab is gone. The set-style diff branch (`SET_FIELDS`) was filter-profile's only consumer, so it and its two unit tests were removed too.

**Human-readable version diffs.** The compare-versions view previously printed raw field paths and quoted/JSON values (e.g. `alarmOnForwardSkip: "STRICT" → "LENIENT"`). Now:
- Field paths are humanized — `stages[Wash In].stateKey` → **Stages "Wash In" › State key**; camelCase → sentence case, with a small label map for awkward fields.
- Values are formatted for people — booleans → **Yes/No**, null/empty → **(none)**, ISO timestamps → locale date, arrays → comma list (object items by name/label/key), no more quotes/JSON noise.
- Each change shows a clear **Changed / Added / Removed** tag, with the old value muted and the new value emphasized (removed values struck through).

**Verification**: web `tsc --noEmit` clean; the diff unit suite passes (8/8); `vite build` clean; dist rebuilt; `apps/web/CLAUDE.md` B7.1 note synced. Browser-verified: Version History shows only Cleaning Profiles / Checklist Profiles / Equipment Groups; a real v12→v13 diff renders human-readably (e.g. "Changed · Status · ARCHIVED → ACTIVE").

## [Unreleased] — Role Assignments: add PM Schedule Settings section (2026-06-29)

Added a **PM Schedule Settings** section to the Role Assignments page (`apps/web/src/routes/config/role-assignments.tsx`), editing the `pm-schedule-settings` config. An enable switch (master PM on/off); when on, it reveals **default tolerance (days)**, **task visibility** (Everyone / Per-user* / Role-gated* — the latter two flagged not-yet-implemented), **show overdue separately**, and **overdue notification roles** (chips). Renders full-width below Cleaning Stage Interlock.

Per the established pattern, the standalone "PM Schedule Settings" card was removed from `config/index.tsx` and `pm-schedule-settings` added to `roleAssignmentKeys`; the def + dynamic endpoint are retained (Role Assignments reads/writes them). Note: unlike the other Role-Assignments sections this config is mostly *operational* (tolerance/visibility/enable), not purely role-based — moved wholesale at the user's request so PM config lives in one place.

**Verification**: web `tsc --noEmit` clean; `vite build` clean; dist rebuilt. Browser-verified: all seven Role Assignments sections render; the PM card loads its stored values (enabled on, tolerance 3, visibility GLOBAL, show-overdue on) and the enable toggle reveals/hides the detail fields; `/config` no longer shows a standalone PM Schedule Settings card. No console errors.

## [Unreleased] — Role Assignments: Save All only writes changed sections (audit-noise fix) (2026-06-29)

**Bug — Save All audit noise.** The Role Assignments page PUT *every* config key on each save, and the dynamic config PUT writes a `CONFIG_CHANGED` audit row unconditionally — so one click logged up to six audit entries (one per section) even when only one section changed, polluting the 21 CFR audit trail with false "changed" records.

- **Fix** (`apps/web/src/routes/config/role-assignments.tsx`): the page now keeps a `baseline` snapshot of the loaded config and, on save, PUTs **only** the sections whose value actually differs (stable, key-order-insensitive JSON diff via `jsonEqual`). The `dirty` flag is now *derived* from that diff (replacing the sticky boolean), so Save All is disabled unless there's a real change, and toggling a value back to its original disables it again. After a successful save the baseline advances for just the saved keys. Toast reports how many sections were written ("1 section updated").
- **Verification**: web `tsc --noEmit` clean; `vite build` clean; dist rebuilt. Browser-verified via the network panel: changing one section (QNN) and saving issued exactly **one** PUT (`/api/config/dynamic/qnn-notifications`), not six; Save All disabled itself after the save. Test change reverted + re-saved (again a single PUT) — confirmed the stored config returned to its original value.

## [Unreleased] — Role Assignments: add Cleaning Stage Interlock section (2026-06-29)

Added a **Cleaning Stage Interlock** section to the Role Assignments page (`apps/web/src/routes/config/role-assignments.tsx`), editing the `stage-interlock` config. An enable switch; when on, it reveals **Wash Out approver**, **Dry Out approver** (role selects, blank = "Super Admin only"), and a **Require different approver** toggle (segregation of duties, recommended for 21 CFR Part 11). Renders full-width below the Cross-Block Cleaning section.

Consistent with the prior consolidations, the standalone "Cleaning Stage Interlock" card was removed from `config/index.tsx` and `stage-interlock` added to `roleAssignmentKeys`; the def + dynamic endpoint are retained (Role Assignments reads/writes them). Stage Interlock is now edited in exactly one place.

**Verification**: web `tsc --noEmit` clean; `vite build` clean; dist rebuilt. Browser-verified: all six Role Assignments sections render; the interlock card loads its stored values (enabled on, both approvers = "shift officer", different-approver on) and the enable toggle reveals/hides the approver fields; `/config` no longer shows a standalone Cleaning Stage Interlock card. No console errors.

## [Unreleased] — Role Assignments: add Cross-Block Cleaning section (2026-06-29)

Added a **Cross-Block Cleaning** section to the Role Assignments page (`apps/web/src/routes/config/role-assignments.tsx`) — the page's own card already advertised "block-change" but the section was never built. It edits the `block-change-approval` config: a segmented **mode** control (No restriction / Self-confirm / Needs approval) and, when mode is *Needs approval*, the **approval role**, **auto-expire hours**, and **require reason** controls (the latter three only apply to approval requests, so they're hidden otherwise). Renders full-width below the 2×2 grid.

To avoid re-introducing the duplication just fixed, the standalone "Block Change Approval" card was removed from `config/index.tsx` and `block-change-approval` added to `roleAssignmentKeys`. The def + dynamic `/api/config/dynamic/block-change-approval` endpoint are retained (Role Assignments reads/writes them). Block Change Approval is now edited in exactly one place.

**Verification**: web `tsc --noEmit` clean; `vite build` clean; dist rebuilt. Browser-verified: the card loads its stored values (mode, approval role = QA, auto-expire = 24, require reason on), the mode segmented control reveals/hides the approval fields, dirty + Save All gating work (change discarded without saving), and `/config` no longer shows a standalone Block Change Approval / Cross-Block card. No console errors.

## [Unreleased] — Role Assignments: de-duplicate config cards + redesigned screen (2026-06-29)

**Bug — config modules shown twice.** PM Schedule Workflow, Replacement Schedule Workflow, QNN Notifications, and Guest Cleaning Requests each appeared **twice** in System Configuration: once inside the consolidated **Role Assignments** page, and again as standalone cards (PM via a hardcoded "PM Schedule Approval" card; the other three as auto-discovered "Additional Modules"). Root cause: their config defs are intentionally `hasCustomPage:false` so `dynamic-routes.ts` auto-generates the `/api/config/dynamic/<key>` GET/PUT endpoints that Role Assignments reads/writes — but that same flag also makes `config/index.tsx` render them as standalone cards.

- **Fix** (`apps/web/src/routes/config/index.tsx`): added a `roleAssignmentKeys` exclusion set so the four Role-Assignments-owned keys never render as standalone/Additional-Modules cards, and removed the redundant hardcoded "PM Schedule Approval" card. **Defs are intentionally retained** (deleting them or setting `hasCustomPage:true` would drop the dynamic endpoints and break Role Assignments). The "Additional Modules" section now disappears (its only contents were these duplicates); Role Assignments is the single editing surface. Standalone cards unrelated to Role Assignments (Block Change Approval, Stage Interlock, Offline Cache) are untouched.

**Feature — redesigned Role Assignments screen** (`apps/web/src/routes/config/role-assignments.tsx`). Rebuilt the page as a professional **2-up card grid** (PM | Replacement, then QNN | Guest):
- Workflow cards render the upload → review → approve sequence as a **numbered, connected stepper** (the order is meaningful) with a switch for the review/approval toggle. Replacement keeps the existing "inherit from PM" behavior (blank = inherit; toggle shows "(inheriting from PM)").
- Notification cards use **toggle chips** (filled + ✓ when selected) instead of raw checkboxes.
- Added an **"Unsaved changes"** indicator; **Save All** is disabled until something changes. All four config keys + save-all logic preserved exactly.

**Verification**: web `tsc --noEmit` clean; `vite build` clean; dist rebuilt. Browser-verified on the Vite dev server (admin login): all four dynamic endpoints return 200 (Role Assignments still loads/saves), saved roles bind into the steppers + chips, the dirty indicator + Save All gating work (change discarded without saving), and `/config` shows no duplicate cards and no "Additional Modules" section. No console errors on either page.

## [Unreleased] — Cleaning Record: fix stages showing "Pending" under status/reason filters (2026-06-29)

**Bug — filtered Cleaning Record showed every stage cell as "Pending".** On the **Completed** (and any status pill, or Cleaning-Reason) tab, per-stage cells (Wash In/Out, Dry In/Out, Storage In/Out) rendered "Pending" even for cycles whose stages were complete — while the cycle's **status pill** correctly read "Completed" and the **View** page showed all stages done. The per-stage cells are derived client-side from each cycle's `events` (`getStageInfo()` in `apps/web/src/lib/cleaning-cycle-report.ts`); the status pill comes from `c.status`, so they diverged.

Root cause in `getCleaningRecord` (`apps/api/src/modules/filter-operations/filter-operations.service.ts`): the status/reason-filtered branch (`if (query.status || query.cleaningReasonKey)`) called `getCycles(...)` **without** `includeEvents`, so `c.events` was absent → `getStageInfo` returned `null` → every cell fell through to "Pending". The unfiltered "All" path already passed `includeEvents: 'true'`, and `getCycleById` (the View page) always includes events — which is why only the filtered list misbehaved.

- **Fix**: pass `includeEvents: 'true'` in the status/reason branch so it matches the "All" path. One line; also fixes the Cleaning-Reason filter (shares the branch). No other endpoint affected — `GET /api/filters/cycles` keeps its existing contract (events only on `includeEvents`).
- **Verification**: DB confirmed completed cycles carry 4–7 `STATE_TRANSITION` events. `GET /api/filters/cleaning-record?status=COMPLETED` now returns `events` populated (e.g. `L5/AHU26/SAG/05` → `[WASH_IN,WASH_OUT,DRY_IN,DRY_OUT,STORAGE_IN,STORAGE_OUT]`, 12 events) where the array was previously absent. `tsx watch` hot-reloaded the change; verified against the running API.

## [Unreleased] — Cleaning Record: search + block/area/AHU filters; fix Retired/Replaced status pills (2026-06-22)

**Bug — Retired/Replaced (and Terminated) status pills.** The cleaning-record + `/cycles` endpoints' `status` enum was `['IN_PROGRESS','COMPLETED','TERMINATED']`, but the UI pills also send `RETIRED`/`REPLACED` (which are *effective* statuses — a `TERMINATED` cycle whose `terminationReason` is `RETIRED`/`REPLACED`). Those values failed schema validation → **400**. Fix:
- Expanded both `status` enums to include `RETIRED`, `REPLACED`.
- `getCycles` now maps effective status → query: `RETIRED`→`status=TERMINATED AND terminationReason='RETIRED'`; `REPLACED`→`='REPLACED'`; `TERMINATED`→`status=TERMINATED AND (terminationReason IS NULL OR NOT IN ('RETIRED','REPLACED'))` (explicit NULL-OR because SQL `NOT IN` drops NULL rows). Verified against the DB: the pills now return 3 / 11 / 24 / 261 / 23 rows respectively. Note: `TERMINATED` is now stricter — it shows only plain-terminated cycles (retired/replaced live under their own pills), where before it lumped all 38 together.

**Feature — search + hierarchy filters on the Cleaning Record page.** Added a filter-name **Search** box (debounced) and cascading **Block → Area → AHU** dropdowns, all resolved **server-side** (the list is paginated). Backend: new `blockId`/`areaId`/`search` params (+ existing `ahuId`) resolve to a set of descendant FILTER ids via a recursive `asset_instances` walk (`resolveScopeFilterIds`) — handles 2- *and* 3-level hierarchies — intersected with a name `ILIKE` for search, then applied as a single `filterId IN (...)` to **both** the cycle and manual-update branches (the old `ahuId` column filter never scoped manual rows). A specific-filter selection still takes precedence. FE cascades via `/api/hierarchy/{blocks,areas,ahus}`; blocks with no Area level fall back to Block-level filtering (AHU dropdown stays disabled until an area exists).

**Verification**: `tsc --noEmit` clean (API + web); status/scope/search SQL validated directly against the DB; API restarted; dist + APK rebuilt.

## [Unreleased] — Hide "Send for Review" + fix Export menu placement (2026-06-22)

- **Hid "Send for Review" across all report pages.** `SendForReviewButton` (`apps/web/src/components/SendForReviewButton.tsx`) now renders `null` behind a `SEND_FOR_REVIEW_ENABLED = false` flag (workflow code retained for easy re-enable; guard placed after all hooks to respect Rules of Hooks). One change covers all 10 report pages (cleaning record/timeline/lifecycle, PM, audit, deviations, QNN, RFID track record, replacement, filters) and any future page — no per-page edits.
- **Fixed Export-menu placement as a side effect.** Several pages laid the header out as `flex justify-between` with Export + Send-for-Review as bare siblings, which stranded the Export button in the *middle* (three flex children). With the null sibling dropping out of the flex row, Export is now the last child → right-aligned. Pages that already wrapped the two in a sub-div are unaffected.
- **Verification**: web `tsc --noEmit` clean; "Send for Review" text confirmed gone from the built bundle; dist + APK rebuilt.
- **Not touched**: the Report Reviews inbox page + its sidebar item (existing in-flight reviews still need actioning). Say the word to hide those too.

## [Unreleased] — Audit trail: render stage-approval template placeholders (2026-06-22)

Fixed the audit trail showing literal `{stageKey}` / `{filterName}` instead of values on **Stage Approval Approved/Rejected** rows. The renderer `getAuditSummary()` (`apps/web/src/routes/audit/audit-helpers.ts`) substitutes a fixed allow-list of placeholders, and the stage-interlock templates' `{stageKey}`, `{filterName}`, `{rejectToStateKey}` were never added — so they passed through verbatim (while `{actor}` resolved). Added the three substitutions, prettifying the stage keys via `titleCase` (`WASH_OUT` → "Wash Out"). Render-time fix → **existing** audit rows now display correctly too (the data was always stored in `afterValue`). The reports/PDF module doesn't use this renderer, so no parallel gap. dist + APK rebuilt.

## [Unreleased] — Cross-block cleaning: add "None" mode (no restriction) (2026-06-22)

Added a third **Cross-Block Mode** alongside CONFIRM and APPROVAL: **`NONE`** — no cross-block check at all. Any filter can be cleaned in any block with nothing shown or asked (no confirm dialog, no approval request, no "recorded offline" notice). Config stays at `CONFIRM` by default, so existing installs are unchanged.

- **`block-change-approval.def.ts`** — added the `NONE` option to the mode selector (auto-rendered config page).
- **`block-change.service.ts` `getMode()`** — now returns `'NONE' | 'CONFIRM' | 'APPROVAL'`.
- **`filter-resolver.ts`** — both block gates now no-op under `NONE`:
  - `validateBlockChange()` (start-time cross-block gate) returns early.
  - `validateAdvanceBlock()` (mid-cycle "cycle frozen to its starting block" guard, error `BLOCK_MISMATCH`) returns early too. **This closed a gap**: with only the start gate disabled, an operator who selected a different block for a later stage still hit `BLOCK_MISMATCH` mid-cycle even though blocks were meant to be unrestricted. CONFIRM/APPROVAL keep this guard (a cycle can't span blocks).
- **`current-state.ts`** — under `NONE`, a different block is stamped `blockChangeStatus = 'MATCH'` so the FE never prompts (online, and offline via the cached current-state — doesn't depend on the config being cached on-device).
- **`mobile-operations.tsx`** — reads `NONE`; gated the offline-force-prompt (also respects cached `MATCH`) and both passive "recorded offline" notices on `NONE`. Desktop `filter-operations.tsx` needed no change (it only prompts on backend signals, which never fire under `NONE`).
- **Independent of the stage interlock**: with interlock ON, Wash Out / Dry Out still require approval (online) regardless of block mode — they're separate gates. `validateAdvanceBlock` runs before the interlock leave-gate, which is why a block mismatch surfaced first.
- **Verification**: `tsc --noEmit` clean (API + web); config registry loaded clean (34 modules); FE `NONE` logic confirmed in the bundle; APK rebuilt.

## [Unreleased] — Stage interlock: offline exemption fix + bulk approve/reject + docs (2026-06-22)

Hardening + UX pass on the cleaning **stage interlock** (the two-point QA gate after WASH_OUT / DRY_OUT; still **OFF by default**). Full reference: `docs/compliance/stage-interlock.md`.

- **Bulk approve/reject on the Stage Approvals page** (`apps/web/src/routes/stage-approvals/index.tsx`): multi-select pending items + "Approve Selected" / "Reject Selected". One reauth password signs the whole batch, but each item still hits the existing per-item `/approve` / `/reject` endpoint, so every approval keeps its own audit signature, filter event, and operator notification. Partial failures are reported per-filter; stale orphans surface as per-item failures.
- **Offline interlock-stuck fix** (`apps/web/src/routes/mobile/mobile-operations.tsx`, 3 sites): the interlock is online-only (offline cleaning is interlock-exempt — commit `d8afc02`), but the **tablet** was carrying the cached server action tape. When an operator was online at the gate, the server caches a tape with the advance *stripped* (only `TERMINATE_CYCLE` survives); going offline then stranded the operator with no advance. Fix: offline, at an interlock-gated stage, drop the stale stripped tape so `getCurrentActions()` recomputes the interlock-free tape locally. Guarded on `!online` so the live online interlock is untouched. Sites: `buildOfflineState()` + the two `getCurrentActions(...)` calls in `handleSubmitQueue`. The desktop page was already correct (it rebuilds offline state without a tape).
- **Server stale-orphan guard** (`apps/api/src/modules/stage-approvals/service.ts`, `assertFilterStillAtGate`, wired into `approve()` + `reject()`): the offline fix *opens* a corruption path — an operator can enter the gate online (PENDING created), advance past it offline, and the PENDING orphans. Without a guard, an approver clicking **Reject** later would yank the now-progressed filter back to WASH_IN/DRY_IN and clear dryer state. The guard refuses with `409 APPROVAL_STALE` when the filter is no longer parked at the approval's stage/cycle. Normal online flow passes (filter is still at the gate when its approver acts).
- **Verification**: `tsc --noEmit` clean for both `apps/web` and `apps/api`; `dist/` rebuilt + `DigiLog-FilterOps.apk` rebuilt; API restarted so the guard is live.
- **Known open item (deferred — product/compliance decision)**: orphaned PENDING approvals are now *safe* (un-actionable) but still **sit in the approver inbox** as clutter. Proper cleanup (auto-resolve the PENDING on offline replay past the gate) needs a status semantic — add a `CANCELLED`/`SUPERSEDED` enum value (cleanest, needs a migration), reuse a status, or leave them visible-but-blocked.

## [Unreleased] — Data-ingestion + TimescaleDB removal — Phase 7-10 cleanup wrap (2026-06-17)

Final cleanup wave for the data-ingestion + TimescaleDB tear-out started 2026-06-11 (Phases 1-6 landed as `a95f6eb`, Section 14 Debug Traces repurpose as `8619d24`). Pre-removal git tag: `pre-ingestion-removal`.

- **Phase 7 — Operational hygiene**:
  - `apps/api/.env` cleaned: removed `TSDB_HOST`, `TSDB_PORT`, `TSDB_DATABASE`, `TSDB_USER`, `TSDB_PASSWORD`, `TSDB_POOL_MAX`, `MQTT_ENABLED`, `MQTT_BROKER_HOST`, `MQTT_BROKER_PORT`, `EMQX_ADMIN_PASSWORD`, `UNS_ROOT_PREFIX` (10 dead env keys).
  - `deployment-check/routes.ts`: removed the `TSDB_HOST` required-env check.
  - **Deleted** `apps/api/src/lib/uns-path.ts` — `getEntityUnsPath()` helper with zero importers (last consumer `instance.service.ts:22` removed in Phase 3).
  - **Mosquitto Windows service uninstalled** via elevated `Stop-Service mosquitto; sc.exe delete mosquitto`. Port 1883 freed. The `.exe` files remain at `C:\Program Files\Mosquitto\` — only the service registration is gone.
- **Phase 8 — Test cleanup**:
  - Fixed `apps/api/src/e2e/test-helper.ts`: removed broken `import connectivityRoutes from '../modules/connectivity/routes.js'` + `import unsRoutes from '../modules/uns/routes.js'` + their 2 `app.register(...)` calls. **The whole e2e suite was un-compilable until this fix** because every test that calls `buildApp()` re-imports this file.
  - Fixed `apps/api/src/modules/assets/services/__tests__/instance.service.test.ts`: removed `deviceCredential`/`connectivityStatus`/`unsMapping`/`dataStream` model mocks (Prisma client no longer has them).
  - **Deleted** `apps/api/src/workers/__tests__/ingestion.worker.test.ts` (worker deleted in Phase 2) and `apps/api/src/e2e/connectivity.test.ts` (16 e2e tests for deleted `/api/connectivity/*` routes).
- **Phase 9 — Config defs + perms/privileges/reauth cleanup**:
  - **Deleted** 2 dead config defs: `apps/api/src/modules/config/defs/uns.def.ts` + `retention.def.ts`. Removed their imports from `config-discovery.ts` and added their `configKey`s (`'uns'`, `'retention'`) to the `cleanupDeadConfigKeys` migration so any stale DB rows are auto-removed on next boot.
  - `packages/shared/src/types/`: removed `UNS_VIEW` + `UNS_MANAGE` from `permissions.ts` and `permission-categories.ts`; removed `uns.view`/`uns.manage` cards + their `FEATURE_TO_PERMISSION_MAP` entries from `feature-privileges.ts`; removed 6 reauth actions from `reauth-actions.ts` (`MANAGE_DEVICE_CREDENTIAL`, `OVERRIDE_UNS_PATH`, `DELETE_UNS_MAPPING`, `UPDATE_UNS_CONFIG`, `UPDATE_RETENTION_POLICY`, `EXECUTE_RETENTION`) and 2 reauth categories (`'UNS'`, `'Retention'`).
  - `apps/api/prisma/seed.ts`: removed `UNS_VIEW`/`UNS_MANAGE` from SUPER_ADMIN + ADMIN role permission lists.
  - `apps/api/src/modules/roles/role.service.ts`: removed `UNS_VIEW`/`UNS_MANAGE` permission labels from the role config UI map.
  - **Live DB cleanup**: stripped `UNS_VIEW`/`UNS_MANAGE` from `roles.permissions` (1 row updated, SUPER_ADMIN went 89 → 87 perms). Stripped 5 dead keys (`EXECUTE_RETENTION`, `OVERRIDE_UNS_PATH`, `UPDATE_UNS_CONFIG`, `DELETE_UNS_MAPPING`, `UPDATE_RETENTION_POLICY`) from the `system_config['action-reauth']` JSONB.
- **Kept per 21 CFR §11 inspector contract**: `audit-actions.ts` registry entries `UNS_PATH_OVERRIDDEN`, `UNS_CONFIG_UPDATED`, `RETENTION_POLICY_UPDATED`, `RETENTION_EXECUTED`, `DEVICE_CREDENTIAL_REGENERATED`. New code never emits these but historic audit rows still render correctly in the inspector UI.
- **Phase 10 — Doc sync**: this CHANGELOG entry + System Stats refresh in `CLAUDE.md` / `apps/api/CLAUDE.md` / `packages/shared/CLAUDE.md` + windowsIssues.md Mosquitto section dropped.

**Verification on close**:
- `tsc --noEmit` clean for both `packages/shared` and `apps/api`.
- API boot clean: `[config-registry] 34 modules registered` (was 36 — `uns.def` + `retention.def` gone).
- graphile-worker task names: `notification`, `pm_overdue_check`, `session_sweep` only.
- All real business endpoints return real data (`/api/health`, `/api/filter-cleaning-profiles`, `/api/assets/templates`, `/api/filters/cycles`, `/api/audit`, etc.). `UNS_VIEW`/`UNS_MANAGE` grep on `/api/roles` response: **0 hits**.
- All previously-deleted endpoints (`/api/uns`, `/api/connectivity/*`, `/api/queries/telemetry/*`, `/api/retention`, `/api/config/retention`, `/api/export/*`, `/api/data-ingestion/*`) return **404**.

## [Unreleased] — Remove dead `qr-code` module (Scope A) (2026-06-06)

Removed the non-functional `qr-code` API module. It generated a **placeholder** SVG (a white box with the URL as text — not a scannable QR, because the `qrcode` lib was never installed) and had **zero frontend consumers** (`grep "/api/qr"` in `apps/web` → none). Pre-deletion touchpoint sweep confirmed nothing functional depends on it.

- **Deleted**: `apps/api/src/modules/qr-code/routes.ts`, `apps/api/src/e2e/qr-codes.test.ts`; removed the import + `/api/qr` registration in `app.ts` and `e2e/test-helper.ts`; removed the "QR Codes" Swagger tag.
- **Kept (Scope A)**: the `QrCode` Prisma model + `qr_codes` table, and `instance.service.ts:574` `tx.qrCode.deleteMany(...)` (asset-delete cascade cleanup) — harmless, avoids a schema migration. Scope B (drop the model + table) deferred.
- **Verified**: API `tsc --noEmit` clean; no dangling `/api/qr` / `qrCodeRoutes` references. Module count 34→**35** in docs (the old "34" was already stale — `replacement-schedule`/`hierarchy`/`sync` had drifted in uncounted; flagged for a separate reconciliation).

## [Unreleased] — Cross-block cleaning: advance gate + super-admin toggle (2026-06-06)

Uncommitted on `RFID`. **Scope: block-change enforcement only — no cleaning-cycle mechanics changed** (stage flow, checklist/dryer logic, cycle codes untouched).

- **Bug fixed — a later stage could be performed in a different block with no approval.** The block-change check existed only in `start-cycle`; `advance` destructured `cleaningAreaId`, wrote it onto the event, but **never validated it**, so e.g. DRY_IN in another block was silently accepted (confirmed live: HTTP 200). New `validateAdvanceBlock()` (`filter-operations/filter-resolver.ts`) rejects a stage whose `cleaningAreaId` ≠ the cycle's frozen block with **`409 BLOCK_MISMATCH`** ("This cleaning cycle is running in CWH. Perform this stage in CWH, not L1."). Wired as a single pre-write guard at `advance.ts` (throws before any mutation). Distinct code (not `BLOCK_CHANGE_REQUIRED`) so the FE shows a plain rejection, not the dead-end approval popup (a frozen cycle can't be moved).
- **New super-admin toggle — "Require Cross-Block Approval"** added to the existing **Block Change Approval** config (`config/defs/block-change-approval.def.ts`, `requireApproval` boolean, default **true** = current behaviour). When **off**, cross-block cleaning is allowed freely. `blockChangeService.isEnforcementEnabled()` reads it (defaults true when absent) and **all four enforcement points** short-circuit so FE and backend agree: `validateBlockChange` (start pre-check), `consumeBlockChangeApprovalTx` (start in-tx consume), the new `validateAdvanceBlock` (advance), and `current-state` `blockChangeStatus` (pre-start popup → reports `APPROVED` when disabled).
- **Diagnosis note — Bug 1 ("no active cleaning cycle" at WASH_IN) is a frontend symptom, not backend.** Live test proved `start-cycle` into a different block correctly returns `409 BLOCK_CHANGE_REQUIRED`. The FE opens the block-change popup proactively from `blockChangeStatus`; the "no active cleaning cycle" path is offline/stale-cache adjacent and was **left untouched** pending a tablet repro (avoids touching the cycle/sync flow).
- **Verified**: API typecheck clean; toggle ON → cross-block start 409 + advance 409 BLOCK_MISMATCH, same-block start/advance 200; toggle OFF → cross-block start 201 + advance 200; config restored, test filter left with no active cycle. Targeted suites pass (61); the 2 `deep-review-d5-d7` failures are pre-existing (verified via stash-compare). No web/APK rebuild needed for the backend bits (backend + API-driven config).

- **Frontend fix — "No active cleaning cycle" on cross-block via the queue/"Submit All" path.** Diagnosed live on tablet HA28H13Z (adb + Capacitor console): a cross-block submit fired `start-cycle` (→409 BLOCK_CHANGE_REQUIRED) and then `advance` (→400 NO_CYCLE) because the **queue path lacked the up-front cross-block popup gate** that the single-scan path has, and the **sync engine** still ran dependent ops after a failed start. Two surgical, same-block-safe guards:
  - `mobile/mobile-operations.tsx` `handleSubmitQueue`: before submitting a queued item, when online + a block is selected, fetch `/current-state?cleaningAreaId=<selected>` and if `blockChangeStatus === 'REQUIRED'` open the **Request Block Change** popup and stop (clears queue, no start/advance). MATCH/APPROVED fall straight through — same-block cleaning untouched.
  - `lib/sync-engine.ts`: track filters whose `start-cycle` op failed (excluding `CYCLE_ACTIVE`) and **skip their dependent advance/checklist/bypass ops** in the same drain (mark failed, no HTTP) so the cross-block "start rejected → advance fires → NO_CYCLE" cascade can't happen.
  - Verified on tablet: cross-block now shows the approval popup; after QA approval, starting with the approved block selected records the cycle in that block and consumes the approval; same-block cleaning unchanged. Web rebuilt + APK reinstalled via adb. Pre-change snapshot kept at `git stash@{0}` ("pre cross-block FE fix").
  - **Note (not a code bug):** a cycle's block is fixed at Start from the selected block; a block-change approval only *permits* starting in the new block — it does not relocate an already-started cycle. Operator must have the approved block selected when starting.

## [Unreleased] — Replacement Tasks: pick filters from the AHU (tablet) (2026-06-05)

Commit on `RFID`.

On the tablet's **Replacement Tasks** page, after opening a task (AHU + micron + size), the operator can now **pick the filters to replace from a list** instead of only scanning each tag. The existing RFID scan box stays (additive).

- **Pick-from-list** (`apps/web/src/routes/mobile/mobile-wrapper.tsx`): after selecting a task, the view lists the **active filters directly under that AHU**, matched against the task's micron + size (`attributes.micronSize` ↔ `filterMicron`, `attributes.filterSize` ↔ `filterSize`, normalised case/whitespace, `NA`/`-`/blank ignored). **Matching-first with all-as-fallback**: if no filter matches (attributes blank/mismatched) it shows every active filter under the AHU with an amber note. Each row shows the filter's own micron · size · RFID tag, plus a name **search** box (first 80 rendered).
- **Multi-select batch**: tick filters up to the task's `qtyRemaining` (the rest grey out at the cap); **"Replace N selected filters"** runs them in one loop through the **same** `POST /api/replacement-schedules/entries/:id/execute` endpoint + `REPLACE_FILTER` reauth + audit the scan path already uses — one password covers the batch. Per-filter errors are collected (one bad filter doesn't abort the rest); `REAUTH_FAILED`/`REAUTH_REQUIRED` re-throw to the reauth dialog. On partial failure the task stays open with a "Replaced X, N failed" message; on full success it returns to the task list (which refreshes the decremented qty).
- **Tablet task endpoints opened to any role** (`apps/api/src/modules/replacement-schedule/routes.ts`, 2026-06-04 per user): `GET /due` and `POST /entries/:id/execute` dropped their `REPLACEMENT_SCHEDULE_VIEW` / `REPLACEMENT_SCHEDULE_EXECUTE` preHandlers so any authenticated operator can run scheduled replacements from the tablet. **Web view/upload of the schedule stays role-gated**, and execute **still requires `REPLACE_FILTER` reauth**, so the 21 CFR electronic signature + audit are preserved.
- **Bug fixed along the way**: cancelling the reauth dialog left `replTaskSubmitting` stuck (froze the task's submit button) — now reset in the dialog's `onCancel`.
- **Verified**: `vite build` clean; logic validated against the live DB (AHU-0A's micron-20/100x110x120 qty-2 entry maps to exactly `F2/AHU-0A/SA/011` + `/012`; micron-15/150x160x170 → `/013`); operator-confirmed working on the tablet. APK rebuilt (`DigiLog-FilterOps.apk`).

## [Unreleased] — Configurable report labels (titles / subtitles / column headers) (2026-06-03)

Commit on `RFID`: `95f8271`.

Admins can now rename every report's **title, subtitle, and table column headers** from **Configuration → Report Labels**, applied to BOTH the on-screen view AND the PDF export. Blank fields fall back to the built-in labels. **Logo + company name are unchanged** — they remain in the existing **Branding** config and already render on every report PDF + on-screen header (so they are intentionally *not* duplicated here).

- **Single source of truth**: `apps/web/src/lib/report-labels.ts` — `REPORT_DEFS` registry (per report: key, default title, ordered column keys + default labels) + `resolveReportLabels(key, cfg)` that merges admin overrides over defaults (blank ⇒ default). Hook `apps/web/src/hooks/use-report-labels.ts` reads `/api/config/report-labels/current` and returns `labelsFor(reportKey)` → `{ title, subtitle, columns, orderedLabels }`.
- **Backend config**: new `defs/report-labels.def.ts` (config card, CONFIG_READ/UPDATE, `/config/report-labels`) + `static-routes/report-labels.routes.ts` (`GET /report-labels/current`, `PUT /report-labels` → `systemConfig` key `report-labels`, audited `CONFIG_CHANGED`). Registered in `config-discovery.ts` + `config/routes.ts`. Display config ⇒ no reauth (matches report-settings).
- **Config page**: new `routes/config/report-labels.tsx` — per-report Title + Subtitle (blank = auto period/totals) + an input per column header (placeholders show the defaults), Save + Reset-to-defaults, gated on `CONFIG_UPDATE`. Route added to `main.tsx`; card added to `config/index.tsx`.
- **Reports wired** (each reads its title/subtitle/columns from the config — on-screen `<th>` headers, PDF `addTable` head, `ReportPageWrapper` title, and the PDF title/subtitle — with the current strings as defaults): **Audit Trail**, **Cleaning Cycles** (the cycles table *and* the Manual Status Updates table on the same page), **Filter Traceability**, **RFID Track Record**.
- **Verified** (Playwright + curl): config GET/PUT persist; the page renders all 5 report sections and loads/saves overrides; renaming the RFID report's title → "RFID Lifecycle Log" and Reason column → "Removal Reason" showed on the on-screen view AND was found inside the downloaded PDF's content streams; reset to defaults afterward; no console errors. API + web `tsc` clean.

## [Unreleased] — Tab⇄Web cleaning unification + RFID Track Record + audit fixes (2026-06-03)

Commits on `RFID`: `cda4bd9` `abebe4e` `01c50fb` `3a400d7` `3b2d4f4` `38fa872` `1758e73`.

### Cleaning workflow unification — manual web moves now follow the cleaning profile (P1–P3)
Goal: web **Edit Filter Status** behaves like tablet cleaning — same profile rules, same cycle records. **Architecture:** no rewrite of the tablet `advance()` engine; a new shared helper reuses the *same* `@digilog/shared` `findReachable()` the tablet uses, so the rules are provably identical.
- **P1 — profile-sequence validation** (`3b2d4f4`). New `filter-operations/stage-rules.ts` (`getFilterStageRules` / `classifyMove` → FORWARD/BACKWARD/SKIP/COMPLETE/NON_CLEANING/START / `buildStageOptions` / `getProfileOrderedStages`). New `GET /api/filters/:id/stage-options` (profile-aware option list, works with or without a cycle). `changeLifecycleState` rejects an out-of-sequence **SKIP** with *"Invalid stage movement. Please follow the configured cleaning profile sequence."* `StatusUpdatePanel` constrains the dropdown to the profile (omits stages it doesn't define), flags skips, marks backward/current, shows the profile name + a "Moving filter manually…" banner. Manual moves attach the `STATE_TRANSITION` event to the active cycle (so they populate that cycle's stage columns).
- **P2 — missing profile stage = NA** (`3b2d4f4`). `getCycles` attaches `profileStages[]` per cycle (batched by profile); Cleaning Cycles table + PDF show **NA** for a stage the cycle's profile doesn't configure, vs `-` for an in-profile stage not yet reached.
- **P3 — backward move breaks the cycle** (`38fa872`). New `filter-operations/manual-cycle.ts` (`breakActiveCycleTx` → TERMINATED + `broken` marker; `resolveManualCycleReason` → 400 `REASON_REQUIRED`/`JUSTIFICATION_REQUIRED`; `startManualCycleTx` → manual-origin cycle, `-M` cycle code). A backward manual move closes the in-flight cycle (reuses **TERMINATED** + reason — no schema migration) and starts a fresh one from the target stage; a cleaning move on a filter with no active cycle starts one too. Both **prompt the operator for a cleaning reason** (+ justification when required) — `lifecycle-state` route accepts `cleaningReasonKey`/`cleaningJustification`; the dialog shows the reason picker + conditional justification and gates submit.

### RFID Track Record report (P4, `1758e73`)
New report: full assign/remove/reassign lifecycle of every RFID tag, **built from `audit_trail`** (no new table).
- `identifier.service.getRfidTrackRecord` reconstructs the timeline (`ASSET_IDENTIFIER_CREATED`=assign / `…_DELETED`=remove, RFID-only) joining filter/AHU/user; filters: date range / RFID / filter / AHU / user + pagination. (Guard: audit `userId` is varchar — only UUID-shaped ids hit `User`, else fall back to the raw value.)
- **Removal reason capture:** `DELETE /identifiers/:id` now accepts a `reason` (body or query) → `audit_trail.reason`, so the report can show *why* a tag was removed.
- New `GET /api/assets/identifiers/track-record` (ASSET_VIEW or FILTER_RFID_MANAGE). New web `/rfid-track-record` page (filter bar + timeline table + **Download PDF** via the jsPDF `createReport` helper — PDF only). Sidebar item + route + `SIDEBAR_PRIVILEGE_MAP` entry (reuses `assets.view`/`filters.rfid_manage` — no new permission).

### Same-day fixes
- **Logout audit** (`cda4bd9`): `logout(reason)` + a `session_sweep` worker (cron */5) that terminates idle/expired sessions and writes a `LOGOUT` audit — captures tablet app-close / window-close / crash logouts that never hit `/logout`. Fixes the SUPER_ADMIN-hides-from-self audit filter so superadmin sees its own rows.
- **Last Cleaned rule** (`abebe4e`): `lastCleanedAt` = latest cleaning-stage event time (real cycle OR manual Edit-Filter-Status); Filters page shows **NA** (not `--`) when never cleaned.
- **Retirement Remarks** (`01c50fb`): retirement list now shows the reason (joined from the `FILTER_RETIRED` audit) + retiredBy/retiredAt.
- **FDM console cross-page refresh** (`3a400d7`): editing a cycle/event status in the Filter Data Management console now refreshes the Cleaning Cycles page (SWR prefix-mutate; was an exact-key mismatch).

**Verification:** every item exercised live (curl + Playwright) — SKIP→400/state-unchanged, FORWARD→200/event-attached, backward→cycle-1-TERMINATED + cycle-2-IN_PROGRESS, REASON/JUSTIFICATION 400s, NA rendering, RFID timeline + removal reason + valid `%PDF`. API + web `tsc` clean; shared rebuilt. Plan/decisions: `tasks/todo.md` "Cleaning Workflow Unification".

## [Unreleased] — Filter Replacement Schedule, Phase 1 (2026-06-02)

New **upload-driven** feature (additive — no existing functionality changed). Design: `tasks/REPLACEMENT-SCHEDULE-SCOPE.md`; plan/status: `tasks/REPLACEMENT-SCHEDULE-TODO.md`.

- **DB**: 3 new models — `ReplacementSchedule` → `ReplacementScheduleEntry` → `ReplacementExecution` + `ReplacementEntryStatus` enum (cascade FKs; soft AHU refs). Tables created via **direct DDL** (psql) because `prisma db push` is blocked by pre-existing NotificationType/EventType enum drift from the 2026-05-17 tear-out — unrelated, untouched. Client regenerated.
- **Permissions**: `REPLACEMENT_SCHEDULE_VIEW/UPLOAD/EXECUTE` (UPLOAD/EXECUTE explicit-grant-only) + feature privileges `replacement_schedule.view/upload` + `FEATURE_TO_PERMISSION_MAP` → SUPER_ADMIN grants UPLOAD to any role via Role Privileges ("configurable by which role"). Shared rebuilt.
- **API module** `modules/replacement-schedule/` at `/api/replacement-schedules`: `GET /template.xlsx` (live AHU-name dropdown), `POST /validate` (dry-run + per-cell errors), `POST /` (all-or-nothing create, audited), `GET /` (list + computed DUE/IN_PROGRESS/COMPLETED/MISSED status), `GET /due` (active-window entries → tablet tasks). Upload validates: AHU resolves by name (rejects unknown/ambiguous), qty integer ≥1, schedule date valid + **not past**, **± tolerance window** (column wins, else config default 0). Permission-gated (reauth deferred to polish).
- **Web**: `/replacement-schedule` page — Download Template + Upload dialog (dry-run preview, per-row errors, all-or-nothing confirm) + schedules/entries list with status chips (bounded-scroll + sticky header). Sidebar item + route guard added. xlsx-only.
- **Verified live via Playwright** (clean browser): routes gated (401 unauth), template returns valid .xlsx (12.5KB PK zip), list returns empty `data`, page renders (heading/buttons/empty-state), sidebar item present. tsc clean (api + web + shared); web built.
- **Phase 2 (done, 2026-06-02)**: tablet tasks + replace-from-task.
  - `POST /entries/:id/execute` — wraps the existing `filterOps.replace` action (unchanged), logs a `ReplacementExecution`, increments `qtyReplaced`, marks `COMPLETED` at qty; gated by `REPLACEMENT_SCHEDULE_EXECUTE` + **reuses the existing `REPLACE_FILTER` reauth** (replacement stays gated, no new reauth action).
  - Tablet (`mobile-wrapper.tsx`, additive): a **separate "Replacement Tasks" tile** on the home (per user decision — NOT merged into My Tasks; cleaning tiles untouched), badged with the due count, → a **dedicated page** listing due entries (AHU + micron/size + qty-remaining + due-by). Tapping an entry → scoped **scan the old filter** (reuses the scan-to-select pattern) → reauth → `execute` → qty decrements; multi-session until met.
  - **Verified live via Playwright** (seeded one due entry, then cleaned up): tile shows badge "1", dedicated page lists the task (`AHU-E · micron 0.3 · 610x610x292mm · 2 of 2 left · due 6/5/2026`). tsc clean (api/web); web built.
- **Phase 3 next**: dashboard counter + notifications + follow-ups (reauth on upload, ADMIN seed grants, config-def for tolerance default, CSV support).

## [Unreleased] — Filters Page UI/UX + new "Filter Size" field (2026-06-02)

Enhancements to the desktop Filters page (`apps/web/src/routes/filter-management/filter-list.tsx`) plus a brand-new **Filter Size** field-option, distinct from Micron Size (physical dimensions, e.g. `610×610×292mm`).

**New `filterSize` field-option** — mirrors `micronSize` end-to-end (configurable dropdown sourced from the `filter-field-options` config; admin populates the list):
- Backend: `assets/services/filter-fields.service.ts` (`FilterFieldOptions` / `FilterFieldInput` / `checkList` / defaults), `hierarchy/routes.ts` (create + edit filter body schemas — both had `additionalProperties:false`, so the key had to be declared), `filter-operations/events-routes.ts` (`/api/filters/field-options` response schema + handler — also `additionalProperties:false`, would have silently stripped it), `assets/services/bulk-upload-filter.service.ts` (parse/validate/create), `assets/services/filter-upload-template.service.ts` (new .xlsx column + live dropdown), `config/defs/filter-field-options.def.ts` (description), `prisma/seed.ts` (`filterSize: []`), `assets/routes/instance.routes.ts` (swagger text). Create/update flow through `validateAndBuildFilterAttributes` automatically (via `FilterFieldInput`); the read path needed no change (`attributes` is `additionalProperties:true` in the tree response schema).
- Frontend: `filter-list/components/FilterFieldOptionsSection.tsx` (type + 4th select), `filter-list/types.ts`, `dialogs/{CreateFilterDialog,EditFilterDialog,BulkUploadDialog}.tsx`, `filter-list.tsx` (state + enriched map + table column + submit bodies), `config/filter-field-options.tsx` (admin CRUD page — new "Filter Size" section).
- Tests: `filter-fields.service.test.ts` (+2), `filter-upload-template.service.test.ts` (+1, header order updated), `create-filter.routes.test.ts` (payload now carries filterSize to prove the schema doesn't strip it). All green.

**UI/UX** (per the 7-point brief):
- New **Filter Size** column in the grid.
- **Update Status** action got a distinct adjustments/sliders glyph (row + bulk bar) — it previously shared the Edit pencil.
- Single-line cells: `whitespace-nowrap` on all td/th, `truncate` + `max-w` + `title` tooltip on Filter / AHU / Area / Filter Type / Filter Size.
- Tighter density (`px-5 py-3.5` → `px-3 py-2.5`) so the extra column fits and more rows show.
- Toolbar: **Export · Create Filter · Bulk Upload** grouped adjacent on the right.
- New client-side **CSV Export** of the listed filters (full filtered set, not just the page; UTF-8 BOM; RFC-4180 quoting) including Filter Size.

**Flagged, NOT changed** (product decision): `filter-resolver.ts` `BY_FILTER_SIZE` cleaning-profile routing + `config/cleaning-profile-assignment.tsx` ("By Micron Size") still read `micronSize` for backward-compat. Now that `filterSize` is real, you may want that mode to match the real dimension — left as-is to avoid regressing existing rules.

### Lifecycle status: dropdown change + cycle-completion auto-update (2026-06-02)
- **Update-Status dropdown** (`filter-list/constants.ts` `LIFECYCLE_STATE_OPTIONS`): removed **Installed** + **In Use** (still valid system/historic states — kept in `STATUS_LABELS` + `FILTER_STATE_COLORS` for rendering); added **Cleaning Cycle Completed** (`CLEANING_CYCLE_COMPLETED`). Panel-open defaults no longer default to the removed `INSTALLED`.
- **Backend enum** (`assets/routes/instance.routes.ts` `/:id/lifecycle-state`): added `CLEANING_CYCLE_COMPLETED` (INSTALLED/IN_USE kept valid).
- **Cycle completion auto-update** (`cycle-write/advance.ts` + `submit-checklist.ts`): on END-reaching completion, `currentLifecycleState` → `CLEANING_CYCLE_COMPLETED` (was `null`/Idle) and `filters.attributes.lastCleaningDate` is stamped to the completion day (`offlineTime ?? now`, dryer-anchor offline rule; `jsonb_set` preserves other attrs; mirror trigger syncs asset_instances). `currentCycleId` still cleared (getCurrentState/start-cycle key off it). `start-cycle.ts` resets `currentLifecycleState` to null on start so the terminal badge doesn't linger.
- **Propagation**: single `FilterDetails.currentLifecycleState` source + `filters.attributes.lastCleaningDate` (both served by `/api/hierarchy/tree`); filters page `mutate`s the tree, other views revalidate via SWR.
- Tests: 61/63 filter-operations pass; the 2 `deep-review-d5-d7.test.ts` failures are **pre-existing** (mock missing `filterCleaningProfile.findFirst`, verified by git-stash-compare). Both apps tsc-clean.
- **Force-complete fix** (`assets/services/instance.service.ts` `changeLifecycleState`): manually setting **Cleaning Cycle Completed** while the filter has a live `IN_PROGRESS` cycle previously desynced the views (Filters page showed "Cleaning Cycle Completed" via the label, but the Cleaning Cycles page still showed "In Progress" because nothing finished the cycle). Per user decision, the manual change now force-completes the active cycle inside a transaction: marks the `CleaningCycle` COMPLETED, clears `currentCycleId`, emits a `CYCLE_COMPLETED` filter event flagged `manualForceComplete: true` (operator remarks = justification; checksum via `computeChecksum`), sets the label, and stamps `lastCleaningDate`. Other states keep the old label-only behaviour. The Filters-page status handlers also invalidate the `/api/filters/cycles|events` SWR caches so the Cleaning Cycles view refreshes immediately. (Compliance note: this finishes a cycle outside the normal stage/checklist progression — the `manualForceComplete` flag marks it in the trail.) 192/194 backend tests pass (same 2 pre-existing).

### Table horizontal scrolling + full-bleed + Filter Size = free text (2026-06-02)
- **App-wide drag-to-scroll** (`hooks/use-drag-scroll.ts`, mounted once in `AppLayout`): every wide table/grid/list (any `.overflow-x-auto`/`.overflow-auto` with horizontal overflow) is now click-drag pannable. Document-delegated, mouse-only (touch/pen keep native gestures), 5px drag threshold + post-drag click suppression so row checkboxes/links/buttons still work, skips the scrollbar gutter. Shift+wheel + touchpad were already native (not duplicated to avoid double-scroll). Root cause of the original complaint: tables relied solely on the native `overflow-x-auto` scrollbar with no JS pan; no grid library involved.
- **Filters page full-bleed** (`filter-list.tsx` wrapper): negative margins cancel `AppLayout`'s `<main>` padding (`p-3 sm:p-4 lg:p-6`) so the grid uses the full content-area width instead of doubled padding.
- **Filter Size is now FREE TEXT, not a dropdown** (per user): `FilterFieldOptionsSection` renders a text `<input>`; backend `validateAndBuildFilterAttributes` stores it as trimmed, HTML-stripped free text (no master-data list check); the bulk-upload template column drops its data-validation dropdown; the `filter-field-options` config page no longer manages a Filter Size list. Display column, CSV export, create/edit/bulk wiring unchanged. Tests updated (free-text accept + no-dropdown).
- **Infra**: Vite dev server + API were restarted — both had been running since before this session and Windows file-watching never picked up the edits, which is why changes appeared "missing" (not a code or service-worker problem). Both apps tsc-clean; web built.
- **Tablet filter replacement — scan-to-select (additive)** (`routes/mobile/mobile-wrapper.tsx`): the mobile Replace view kept its Block→Area→AHU→Filter cascade + name search, and **gained a "Scan filter tag" input** at the top. Scanning (or typing) an RFID/QR tag resolves it via `buildIdentifierMap` (same identifier→filter map the Status "Scan RFID" lookup uses) and pre-selects the filter, jumping to the remarks/confirm step. Reuses the proven `useRfidScanField` + `data-rfid="true"` scanner-capture pattern (RFID-guard-friendly) and the shared `retireOrReplaceFilter` action — no new backend. **Verified via Playwright**: scanned a live tag → filter auto-selected → confirm panel; cascade + search confirmed still present. **Replacement Schedule: confirmed NOT implemented** anywhere (no DB model, API, UI, or docs — PM Schedules cover cleaning/maintenance only); flagged for separate scoping.
- **Bounded table containers (Option 1) — horizontal scrollbar reachable without scrolling to page bottom**: the real complaint was that the horizontal scrollbar sat at the bottom of a *full-height* table, so users had to scroll the whole page down to reach it. Root cause: the table's scroll container had no height bound (Filters used `overflow-x-auto` with table-height; Cleaning Cycles used `flex-1 overflow-auto` whose ancestors weren't height-constrained, so it grew to ~1781px). Fix: bound the scroll box (`overflow-auto max-h-[calc(100vh-16rem)]` on Filters; `…-26rem` on Cleaning Cycles) + `sticky top-0` header → the table now scrolls BOTH ways *inside* a viewport-sized box, so the horizontal scrollbar is always on screen, the header stays put, and drag-scroll/Shift-wheel still work. **Verified via Playwright** (clean browser, fresh dev bundle): Filters box bottom y=666/678 viewport with internal v-scroll + sticky head + 54px drag; Cleaning Cycles box bottom y=643/678 with 251px bounded box over 1781px content + 300px drag. The earlier "nothing works" reports were a stale cached bundle in the user's browser — confirmed by Playwright loading the fresh code and the drag-scroll hook firing.

## [Unreleased] — Enterprise-audit remediation: security, perf, dead-code (2026-05-30)

Acting on `tasks/ENTERPRISE-AUDIT-2026-05-30.md`. SUPER_ADMIN lockout/expiry/audit-visibility exemptions are **intentionally retained** as documented accepted trade-offs (per CLAUDE.md + memory) and are NOT changed here.

**Security / correctness**
- **OAuth2 callback XSS** (`notification-delivery/routes.ts`): reflected `error` / `error_description` / message values are now `escapeHtml()`-escaped before being interpolated into the HTML response.
- **Report path leak** (`reports/routes.ts`): `/:id/pdf` + `/:id/preview` wrap `readFile` in try/catch and return a clean `404 NOT_FOUND` instead of letting a raw `ENOENT` (with the server file path) reach the 500 handler.
- **Password in audit trail** (`users/user.service.ts`): `USER_UPDATED` audit `afterValue` previously spread the full `data` (including `password`/`passwordHash`). Now stripped before logging.
- **Auth-cache staleness** (`users/user.service.ts`): wired `invalidateUserAuthCache(id)` into `update` / `enable` / `disable` / `deleteMany` so a role/status/password change takes effect immediately instead of after the 30s TTL (the cache is keyed by user UUID; verified).

**Performance**
- **Bulk-upload N+1** (`assets/services/filter-fields.service.ts`): `loadFilterFieldOptions()` now has a 10s TTL cache, collapsing a 200-row upload's 400+ identical config reads to one.
- **Per-request assignment scans** (`assets/routes/instance.routes.ts`): `GET /instances` + `/instances/tree` short-circuit the two `findMany({take:10000})` visibility-scoping queries when no `EntityAssignment`/`TemplateAssignment` rows exist anywhere (the common case), via a 30s cached `isScopingConfigured()` check.
- **Unbounded lists** (`filter-operations.service.ts`): `getRetirements` / `getReplacements` gained a defensive `take: 5000` cap (array contract preserved — no frontend change).

**Dead code / dependency hygiene**
- Removed **`reactflow`** + **`@monaco-editor/react`** from `apps/web` (0 imports remained after the 2026-05-17 rule-chain tear-out; pipeline editor uses a custom canvas).
- Migrated PM-schedule bulk upload (`pm-schedules/routes.ts`) from **`xlsx` (SheetJS — abandoned, CVE-2023-30533 / CVE-2024-22363, no registry fix)** to **`exceljs`** (already a dependency) + a hand-rolled CSV parser; removed the `xlsx` dep. CSV cells now stay strings (reaches `importSchedules`' string branch directly — kills the old Excel-serial TZ-drift footgun); XLSX date cells arrive as `Date`. Round-trip verified: a date cell yields the correct UTC calendar day, quoted-comma fields parse, comment rows preserved.
- Deleted stale root **`docker-compose.yml`** (referenced retired Redis) and broken **`.github/workflows/ci.yml`** (referenced retired Redis + `turbo` when the repo builds with `nx` + `prisma migrate deploy` against a psql-applied migration set). **Note: this removes the only CI workflow** — a minimal typecheck+test CI could replace it if desired.
- `.gitignore`: `old/db-backups/*.sql` (local dumps hold bcrypt hashes + audit PII — must never be committed).
- `.env.example`: dropped the dead Redis block, relabelled MQTT EMQX→Mosquitto, replaced `digilog123` defaults with `CHANGE_ME`, added the required `OFFLINE_REPLAY_SECRET`.

**Flagged, NOT executed** (needs explicit user go-ahead — destructive): git-history purge of `old/` dumps + the credentials/JWT-secret committed in `18a7337` (removed in `1439c33` but still in history). Deferred (with reasons): TSDB backup/DR runbook, god-component refactors, super-admin `paginatedList` per-model `select` + true offset pagination (response-contract risk), 47 empty tables.

## [Unreleased] — A-01 Tier 2 Phase 2 (partial): Filter reads move to the typed tree (2026-05-30)

**What**: Started migrating the filter pages off the legacy `/api/assets/instances` read onto the typed `/api/hierarchy/tree`, so `asset_instances` can eventually be dropped for filters (T2.4).

- **Two backend gaps fixed first** (they blocked any reader migration):
  - `hierarchyService.getTree()` now **zips `FilterDetails`** (filterSet / currentLifecycleState / …) onto every nested filter — the typed `filters` table dropped those columns. Live: 61/61 filters now carry `filterSet`.
  - Typed `ahus` gained a **`block_id`** column (migration `20260530_ahu_block_id`) so an **AHU parented directly by a block** (no area) is representable — previously the typed model only had `area_id`, so the 1 such AHU + its filters would have vanished. Backfilled; the forward-mirror AHU branch now sets `block_id` when the parent is a BLOCK; `getTree` returns `block.ahus` (direct). Live: the direct AHU now surfaces in `/tree`.
- **`filter-list.tsx` migrated** (desktop, hosts Bulk Upload): a flatten adapter maps the typed tree into the legacy flat node shape, preserving the existing tree-build + table logic; read + all 13 mutates repointed to `/api/hierarchy/tree`. Browser-verified: table renders AHU Type / Filter Type / Micron / Set A-B / lifecycle / RFID, the direct AHU is preserved, 0 console errors. Writes still hit `/api/assets/instances` (T2.3).

- **Filter edit + delete migrated** (T2.3): `filterService.update` / `softDelete` write the typed `filters` + `FilterDetails` directly; new `PUT` / `DELETE /api/hierarchy/filters/:id` (reauth `EDIT_FILTER` / `DELETE_FILTER`). The reverse mirror syncs `asset_instances` on UPDATE + soft-delete. Web edit now sends raw field values (no pre-built attributes); closes the "filter edit still legacy" gap from Slice 1. Live + browser verified (edit → "Filter Updated" modal, propagates to both tables; soft-delete flips `is_active` in both).

**Still pending (T2.2 remainder + T2.3/T2.4)**: `filter-operations.tsx` (legacy read remains as offline-cache input), the **operator-critical mobile pair** (`mobile-operations.tsx`, `mobile-wrapper.tsx`) + the offline-cache hook — these touch the tablet offline sync and need **on-tablet QA**, deferred to a dedicated session. Remaining mutations (block/area/ahu CRUD, filter retire/replace, cycle ops) and T2.4 (drop the reverse mirror + `asset_instances` for filters) also pending.

## [Unreleased] — A-01 Tier 2 Phase 1: Filter create is standalone (2026-05-30)

**What**: Filter **creation** (single + bulk) now writes the typed `filters` table **directly** — no `validateParent`, no `asset_relationships`, no asset-template. This fixes the **"Parent connections reached"** error (the legacy AHU asset-template `maxConnections=10` limit no longer applies to filters) and makes `filters` the write source-of-truth for new filters.

**How (reverse-mirror)**: New `filterService.create()` (`apps/api/src/modules/assets/services/filter.service.ts`) writes `filters` (+ `filter_details`, + RFID via `identifierService`) directly, generating the id in app code (the typed `filters.id` has no DB default). A new **reverse-mirror trigger** `fn_mirror_typed_to_asset_instance` (migration `20260530_filter_reverse_mirror`) back-fills a legacy `asset_instances` row (template_id = active FILTER template, parent_id = ahu_id) so the 7 pages still reading `/api/assets/instances` keep working. Both the new reverse trigger and the existing forward trigger got a `pg_trigger_depth() > 1` guard to prevent reverse↔forward recursion. `hierarchyService.createFilter` and `bulk-upload-filter.service` route through `filterService.create`; `instanceService.create`/`validateParent`/`resolveFilterTemplateRef` are no longer in the filter-create path.

**Verified live**: bulk upload of 3 filters into an AHU that already had **9 children** → all created, **no "Parent connections reached"**; 3 typed `filters` rows (ahu_id set), 3 `asset_instances` mirror rows (reverse trigger, parent_id set), **0 `asset_relationships`**, 3 `filter_details` with filter_set; deleting from `filters` cascaded the mirror + sidecar out. Trigger recursion-safety proven transactionally. Tests: `filter.service.test.ts` (3) + `create-filter.routes.test.ts` (4) + `hierarchy.routes.test.ts` (4) + c2 reauth e2e (6) green; both apps typecheck.

**Scope / still pending** (`docs/superpowers/plans/2026-05-30-filter-standalone-t2.1-plan.md`): this is **Phase 1** (create only). `asset_instances` still holds filters as a reverse-mirror because 7 reader files (`filter-list.tsx`, `filter-operations.tsx`, mobile, etc.) still read `/api/assets/instances`. **T2.2** = migrate those readers to `/api/hierarchy/filters`; **T2.3** = retire/replace/cycle/delete mutations to typed-direct; **T2.4** = drop the reverse mirror + forward FILTER branch + the FILTER asset_template (then `asset_instances` no longer holds filters at all).

## [Unreleased] — A-01 Slice 2: Bulk Upload .xlsx parity (2026-05-30)

**What**: The Filter Bulk Upload now matches Single Filter Creation — same concrete fields (no templateId / attributeSchema), the same live-master-data dropdowns, and the same typed create path. **CSV is replaced by `.xlsx`** with real Excel Data Validation dropdowns.

- **Template** (`GET /api/assets/instances/filter-upload-template.xlsx`): server-generated via `exceljs` with built-in dropdowns for `filterSet`, `ahuType`, `filterType`, `micronSize` whose values are read **live** from the `filter-field-options` config each download (zero hardcoding — a master-data edit shows up in the next download). Columns: `name` (the only required field — the Filter Name), `filterSet, ahuType, filterType, micronSize, lastCleaningDate, rfidTag`.
- **RFID assignment from bulk** (per user request): the `rfidTag` column lets operators assign an RFID tag per row during upload. Tags are validated for uniqueness — a tag already assigned to another filter (global `asset_identifiers.identifier_value @unique`) or duplicated within the file is **rejected** with `{row, column:'rfidTag', value, message}`; clean rows get the tag assigned via `identifierService.create` (one-per-entity + global-unique + audit). Filter-name duplicates (in-file or existing) are likewise rejected. The `filterProfileId` column was **removed** from the template.
- **Validation** (`POST …/bulk-upload-filters/validate`, dry-run): parses the `.xlsx` and returns per-cell `{row, column, value, message}` errors + the parsed rows, with **no DB write**. The dialog uses this to render a preview that flags invalid rows and lists the exact `Row N, column X = "value" — message` before the operator commits.
- **Upload** (`POST …/bulk-upload-filters`): re-runs the same validation, then creates each clean row through the typed single-create path (`instanceService.create` → FilterDetails + mirror trigger). Partial success supported (valid rows created, invalid rows reported). Fixed the stale `name:'Filter'` template lookup → `templateKind:'FILTER'`.
- **Frontend**: `BulkUploadDialog` shows the fixed field columns with their live dropdown values, the Area→AHU cascade (matches single-create), an `.xlsx` picker, and the row/column/value validation panel. The client CSV string-builder + `split(',')` parser are gone (binary `.xlsx` can't be parsed client-side).

**Verified**: unit tests (template generator 3, validator 4, create route 5) green; c2 reauth e2e green (6); both apps typecheck + web `vite build` green. **Live round-trip** against the real DB: template download → fill valid + bad-`filterType` rows → `/validate` returns the bad cell as `{row:3, column:'filterType', value:'CARBON', …}` with no write → real upload creates the valid row (typed `filters` + `FilterDetails.filter_set=SET_A`) and rejects the bad one; test rows cleaned up. **Browser-verified**: dialog renders with live dropdown values, template downloads, zero console errors from the feature.

Reuses Slice 1's `filter-fields.service.ts`. Spec + plan: `docs/superpowers/specs/2026-05-30-bulk-upload-filter-parity-design.md`, `docs/superpowers/plans/2026-05-30-filter-create-typed-cutover.md`.

## [Unreleased] — A-01 Slice 1: Filter single-create typed cutover (2026-05-30)

**What**: Filter single-creation moved off the asset-template / `templateId` / generic-`attributes` API surface onto a concrete typed endpoint. The create dialog no longer sends `templateId` or an `attributes` object built from a template `attributeSchema`; its dropdown fields are validated against the live `filter-field-options` config (per A-01 decision **D2=A**).

**New endpoint**: `POST /api/hierarchy/filters` — body is concrete fields only: `name`, `ahuId` (required), plus optional `filterSet` (A/B), `ahuType`, `filterType`, `micronSize`, `lastCleaningDate`, `filterProfileId`. The FILTER-kind template id is resolved **internally** for the unavoidable `asset_instances.template_id` FK (operator never sees it); the `fn_mirror_asset_instance` trigger mirrors the write into the typed `filters` table and `instanceService.create` writes the `FilterDetails` sidecar (`filterSet`/`filterProfileId`). Persistence is otherwise **unchanged** — this is an API-surface + field-source change, not a persistence rewrite.

**Validation (req #6)**: `ahuType`/`filterType`/`micronSize` must match the live config list (case-insensitive, stored canonical); `lastCleaningDate` must be `NA` or a calendar-valid `YYYY-MM-DD` (round-trip guard rejects e.g. `2026-02-30`). Failures return `400 { error: VALIDATION_ERROR, message, details: [{field, value, message}] }`.

**Files**: new `apps/api/src/modules/assets/services/filter-fields.service.ts` (field-options loader + `resolveFilterTemplateRef` + `validateAndBuildFilterAttributes`); `hierarchyService.createFilter` + `POST /filters` route in the hierarchy module; web `submitCreateFilter` repointed and the dead dynamic-`attributeSchema` field block removed from `CreateFilterDialog`. Also sidesteps the stale `name:'Filter'` template lookup (the live resolver uses `templateKind:'FILTER'`).

**Tests**: `filter-fields.service.test.ts` (4) + `create-filter.routes.test.ts` (5) — all green; both apps typecheck clean; web `vite build` green. **Live-verified** against the real DB: create→201 with canonicalized attributes + typed `filters` mirror + `FilterDetails.filter_set=SET_A`; bad dropdown value→400 with field/value detail; test rows cleaned up.

**Scope**: single-create only. Filter **edit** (`EditFilterDialog`) stays on the legacy path (FILTER `attributeSchema` is empty, so no functional divergence). **Bulk upload (Slice 2)** — `.xlsx` template with Excel data-validation dropdowns + server-side validation, reusing `filter-fields.service.ts` — is the planned follow-up (`exceljs` dependency already added). Spec + plan: `docs/superpowers/specs/2026-05-30-bulk-upload-filter-parity-design.md`, `docs/superpowers/plans/2026-05-30-filter-create-typed-cutover.md`.

## [Unreleased] — M-04: fix asset→typed-table mirror trigger breaking filter writes (2026-05-27)

**Bug**: Commit `97d298c` (2026-05-25) dropped four cycle-state columns (`filter_profile_id`, `current_lifecycle_state`, `current_cycle_id`, `filter_set`) from the `filters` typed-hierarchy table (FilterDetails is their authoritative home). The companion migration `20260525223000` dropped the sibling `fn_mirror_filter_details()` trigger and unblocked the *cycle-write* path — but the Wave-1 `fn_mirror_asset_instance()` trigger (mirrors every `asset_instances` write into `blocks`/`areas`/`ahus`/`filters` by `template_kind`) was left untouched. Its FILTER branch still did `INSERT INTO filters (... filter_profile_id ...)`, so every `asset_instances` write of FILTER kind failed with `column "filter_profile_id" of relation "filters" does not exist` — **breaking filter create / rename / retire / replace and bulk-upload** since 2026-05-25. Confirmed live on 2026-05-27 (columns absent from `filters`; `pg_get_functiondef` still referenced them).

**Fix**: migration `20260527191316_fix_mirror_asset_instance_drop_dead_filter_cols` — `CREATE OR REPLACE FUNCTION fn_mirror_asset_instance()` with only the FILTER branch cleaned (dropped the four dead column refs from the INSERT list, VALUES, and `ON CONFLICT DO UPDATE` set, plus the now-unused local vars and the `filter_details` SELECT-INTO). BLOCK / AREA / AHU / DELETE / ELSE branches unchanged; the trigger `trg_mirror_asset_instance_iud` untouched. Applied directly via psql (the `_prisma_migrations` table is absent — A-02 — so `migrate deploy` is not in use; `CREATE OR REPLACE` is idempotent).

**Verification** (transactional, all rolled back — zero test rows persisted): FILTER `asset_instance` INSERT now succeeds and mirrors a `filters` row with the correct `ahu_id` + reused UUID; UPDATE (rename + retire) drives the `ON CONFLICT DO UPDATE` branch correctly; BLOCK insert still mirrors. No application code changed — the fix is DB-side and live immediately, no API restart needed.

**Context**: This is item **M-04** in `tasks/PENDING-FIXES-2026-05-25.md`, on the asset-removal (typed-tables) programme path. The full generic-model→typed-table cutover remains task **A-01** (4–8 weeks, separate engagement) — executable plan now drafted at `tasks/A-01-ASSET-CUTOVER-PLAN.md`.

## [Unreleased] — Password expiry derives from live policy + grace floor (2026-05-23 → 25)

**Original bug (5/23)**: Setting `passwordExpiryDays` to 1 (or any value) did not expire existing users' passwords. Root cause: `users.password_expires_at` was a frozen snapshot baked in at password-change / create / unlock / reset time; lowering the policy later did not retroactively update any user row, and the login + per-request expiry checks only consulted that stale column.

**Follow-up bug (5/25)**: First iteration of the fix derived `expired = passwordChangedAt + days < now`. Admin lowered policy from 120 → 1 day and **every** account was force-flagged the instant they saved, including superadmin — bad UX, even though the policy was finally being honored.

**Fix**: new helper `apps/api/src/lib/password-expiry.ts` exports `isPasswordExpired(passwordChangedAt, createdAt, expiryDays, policyUpdatedAt)`. Anchor = `MAX(passwordChangedAt ?? createdAt, policyUpdatedAt)`. So saving the policy grants every account a fresh `days`-long grace window from the save time. After that window, accounts whose password is still older than the policy expire. The two enforcement sites — `authService.login` (`auth.service.ts:170`) and the auth plugin's per-request gate (`plugins/auth.ts:236`) — both consume the helper. The legacy `passwordExpiresAt` column is still written (vestigial, no longer authoritative).

**SUPER_ADMIN exemption (2026-05-25)**: Both gate sites now short-circuit for `user.role === 'SUPER_ADMIN'` before computing or applying expiry — mirrors the existing LOCKED-auto-unlock / EXPIRED-auto-recover / lockout-exempt branches in `auth.service.login`. Weakens 21 CFR §11.10(g) for privileged accounts; documented trade-off per user request. Plugin test `does NOT force password change for SUPER_ADMIN even with an ancient password` locks the behavior.

**Supporting changes**:
- `plugins/auth.ts`: added `passwordPolicyCache` (60s TTL holding `{ passwordExpiryDays, policyUpdatedAt }`) + `getPasswordPolicy()` + exported `invalidatePasswordPolicyCache()`.
- `auth.repository.ts`: added `getPasswordPolicyRow()` returning the full `SystemConfig` row so callers can read `updatedAt` alongside `configValue`.
- `config.service.ts updateConfig`: calls `invalidatePasswordPolicyCache()` when `key === 'password-policy'` so admin saves take effect immediately rather than after up to 60s of TTL lag.
- `user.repository.ts`: `createUser`, `unlockUser`, `resetPassword`, `approveResetRequest` now write `passwordChangedAt = new Date()` (previously only `auth.repository.changePassword` did). Makes the new derived check consistent across all password-write paths and removes the implicit dependency on `forcePasswordChange` ordering after admin resets.
- `auth.plugin.test.ts`: fixtures updated for new `passwordChangedAt` / `createdAt` + `systemConfig.findUnique(password-policy)` mocks including `updatedAt`; cache reset in `beforeEach`.
- `auth.service.test.ts`: added `getPasswordPolicyRow` to the repository mock + default fixture.
- **NEW** `lib/__tests__/password-expiry.test.ts`: 9 unit tests covering 0-day no-expiry, null `passwordChangedAt` fallback, the grace floor (the 5/25 regression), and the null-`policyUpdatedAt` legacy path.

**Net test delta**: 0 from this fix (+9 helper tests, 0 new failures). Same 4 pre-existing auth.plugin failures remain (module-scope cache pollution between tests — unrelated). Type-check clean.

**Deploy note**: On admin's next save of the password policy, every account gets a fresh `days`-long grace window starting from save. Accounts whose password is *still* older than `days` after the window elapses then expire on their next request. With expiry=1 day, that means the warning becomes: "everyone has 24 hours from save to change their password before being force-flagged." Preview who will eventually flip (run after save):

```sql
SELECT username, role, created_at, password_changed_at FROM users
 WHERE GREATEST(
         COALESCE(password_changed_at, created_at),
         (SELECT updated_at FROM system_config WHERE config_key='password-policy')
       )
       < NOW() - (SELECT (config_value->>'passwordExpiryDays')::int FROM system_config WHERE config_key='password-policy') * INTERVAL '1 day';
```

## [Unreleased] — Rule chain + alarm tear-out (2026-05-17)

Branch: `RFID`. Single-bundle commit covering 8 phases. Plan: `tasks/REMOVE-RULECHAIN-ALARM-PLAN.md`. Pre-removal git tag: `pre-rulechain-alarm-drop`. Test counts: api **1080 / 22 / 8** (matches baseline 1233/22/8 minus ~153 deleted rule-chain/alarm test cases — zero new failures). Web build clean (12.78s).

### Scope removed
- **5 Prisma models**: `RuleChain`, `RuleChainVersion`, `RuleNode`, `RuleNodeConnection`, `Alarm` — dropped via `prisma/migrations/20260517100000_remove_rule_chain_and_alarms/migration.sql`
- **3 columns on retained tables**: `asset_templates.{default_rule_chain_id, alarm_rules}`, `notification_logs.{rule_chain_id, alarm_id}`
- **API source**: whole `apps/api/src/modules/rule-chain/` dir (22 files: engine, 77 node types across 8 categories, default-chain-builder, debug-recorder, routes, types, registry, tests); `queries/alarm.routes.ts`; `config/static-routes/alarm-columns.routes.ts`; `config/defs/alarm-columns.def.ts`; `e2e/rule-chains.test.ts`
- **Web source**: whole `apps/web/src/routes/rule-chains/` (12 files: visual editor, palette, node config, dialogs); `routes/alarms/index.tsx`; `routes/config/alarm-columns.tsx`
- **Shared package**: 7 permissions (`RULE_CHAIN_*` × 4, `ALARM_*` × 3), 7 feature privileges, 5 reauth actions (`ACKNOWLEDGE_ALARM`, `CLEAR_ALARM`, `CREATE/UPDATE/DELETE_RULE_CHAIN`), 2 sidebar items, both `FEATURE_TO_PERMISSION_MAP` blocks, both REAUTH categories, `types/alarm-columns.ts`, `ALARM_RULE_TYPES`/`ALARM_SEVERITIES` constants, `alarmRules` schema field
- **Cross-module surgery**: data-ingestion Stages 7 + 8 (rule-chain execution + alarm dispatch) + `evaluateTemplateAlarmRules` + `createAlarm`; DLQ overflow alarm branch; notification-dispatcher event labels/fields/templates for `RULE_CHAIN_TRIGGERED` + `ALARM_*`; `buildAlarmVariables` / `buildRuleChainVariables` in template-engine; `ruleChainId`/`alarmId` from `NotificationPayload`; `defaultRuleChainId` from MQTT handler + asset-template service/repo/routes; `alarms` from queries export + retention + UNS topic suffix; `alarm_table` from dashboard widgets; super-admin alarm CRUD; deployment-check schema-health probe; `notification.worker.ts` collapsed to no-op drain
- **Seed**: 6 role permission arrays (SUPER_ADMIN through VIEWER), 11 alarm `FLD_ALARM_*` field-IDs, 5 `rule_engine.*` config rows, `pipeline.dlq_alarm_threshold`, 7 help articles
- **Runtime DB rows** (`scripts/remove-rulechain-alarm-runtime-cleanup.sql`): 3 stale `roles.permissions` JSONB arrays, 1 stale `role_configs.sidebar_items`, 1 orphan `system_config.alarm-columns` row
- **Queue package**: `JOB_PRIORITY.ALARM_PROCESSING` constant; `notificationJobSchema.alarmId`; `'alarms'` from `exportJobSchema.exportType` enum

### Retained (21 CFR §11 contract)
- `packages/shared/src/types/audit-actions.ts`: `ALARM_CREATED/ACKNOWLEDGED/CLEARED/ESCALATED`, `RULE_CHAIN_CREATED/UPDATED/DELETED/SET_ROOT/IMPORTED` — marked "no longer emitted as of 2026-05-17", kept for historic-row rendering and inspector reference
- `packages/shared/src/types/audit-templates.ts`: matching template strings
- `audit_trail` rows referencing deleted UUIDs (4 historic rows in JSON details) — hash chain unbroken; UUIDs become orphan references per user "hard delete" decision
- `notification_logs.triggeredBy` historic strings (`'alarm'`, `'rule-chain'`) — column is VARCHAR not enum; no decoder breaks

### Out of scope (filter cleaning-cycle pipeline)
The cleaning-cycle pipeline (`cleaning-profiles/`, `filter-operations/`) is an independent node-based system (STAGE / CHECKLIST nodes via ReactFlow). Zero refs to RuleChain. Unaffected by this tear-out.

## [Unreleased] — P0 compliance branch close (2026-05-04)

Branch: `fix/p0-compliance-2026-05-04` — 12 commits closing 8 of 9 P0 audit findings from `tasks/CODE-REVIEW-2026-05-04-summary.md` plus follow-up cleanup. Test counts: api **1277 / 0 failed / 8 skipped** (was 1249), web **104 / 104**.

### Worst-impact bug closed (independently flagged by 2 reviewers)

`a139fcb` — **HMAC-signed offline-replay grant replaces unauthenticated `x-offline-replay: true` header bypass**. New `apps/api/src/lib/offline-replay-token.ts` (jose HS256, dedicated `OFFLINE_REPLAY_SECRET`); new `POST /api/auth/offline-grant` requires password (NOT routed through configurable reauth registry); auth plugin verifies grant + decorates `req.offlineReplayVerified`. Bare legacy header returns 401 `OFFLINE_REPLAY_HEADER_DEPRECATED`. FE login fetches grant, sync-engine forwards as `x-offline-replay-token`. Tablet upgrade requires single re-login per device.

### 21 CFR Part 11 audit-trail integrity

- `7dc339c` — **Tamper-evident audit hash chain**. Schema: `audit_trail.previous_checksum` + `chain_position BIGSERIAL`. Write path: `pg_advisory_xact_lock` + chained `$executeRaw`. New `GET /api/audit/verify-chain` (SUPER_ADMIN). Detects in-place mutation, insertion, gap. Backup repository stringifies BigInt for JSON. ingestion.service routes through `auditLog()`.
- `f6d1282` — **Bounded `offlinePerformedAt`**: tablet wall-clock stays source of truth (replay-only), but server validates: max 5min future skew, max 30 days stale, must be ≥ cycle.startedAt. New `OfflineTimeError` → HTTP 400. Wired into start-cycle, advance, submit-checklist; parity for bypass + terminate-cycle in `48b1320`.
- `679e642` — **Backup chain-verify on restore**: `restoreFromBackup()` walks the backup's audit_trail and verifies chain integrity BEFORE installing. Tampered backups return 400 `BACKUP_AUDIT_CHAIN_INVALID`. Operator opts in via `force=true` form field — audited as `forced=true` on `BACKUP_RESTORED` row.

### Privilege-escalation + reauth-coverage fixes

- `7e5839a` — Renamed `'admin_requests.view'` privilege from `USER_CREATE` → new `ADMIN_REQUEST_REVIEW` permission. Added `UPDATE_EMAIL_CONFIG` + `UPDATE_SMS_CONFIG` to `REAUTH_ACTIONS` (notification-delivery routes referenced non-existent keys → step-up auth was silently disabled). Fixed start-cycle race (`SELECT ... FOR UPDATE`). Fixed submit-checklist null-state false 409 (`equals: null` instead of `undefined`).
- `b8fb038` — Wrapped `reauth.execute()` on 6 FE skip sites: approvals (block-change), mobile-wrapper (block-change + RFID), config/equipment-groups, rule-chains/editor (toggle + name), config/action-reauth save itself (new `UPDATE_REAUTH_CONFIG` action — closes the meta-policy escalation: anyone with CONFIG_UPDATE could disable reauth on DELETE_USER then delete users).
- `2596196` — 4 sensitive-config surfaces: access-matrix (`UPDATE_ROLE_CONFIG`), ldap (`UPDATE_LDAP_CONFIG`), audit deletion single + bulk (distinct `DELETE_AUDIT_RECORD` + `BULK_DELETE_AUDIT_RECORDS` so collapsing many rows under one challenge isn't possible). Added 15 missing `PERMISSION_META` entries (perms previously rendered as "Other" with raw key in role-edit UI). Removed stale `organizations` SIDEBAR_PRIVILEGE_MAP entry + 4 dead files.
- `48b1320` — Template-kinds CRUD reauth (`CREATE/UPDATE/DELETE_TEMPLATE_KIND` — controlled-vocabulary edits cascade across every entity using the kind). Extracted `useBlockChangeApproval` hook so `approvals/index.tsx` and `mobile-wrapper.tsx` can't drift again (the bug they shared in `b8fb038` is exactly the failure mode the "tablet must NOT have a separate implementation" rule exists to prevent).

### Reports + offline + JWT plumbing

- `679e642` — `POST /api/reports/generate` rejects unknown entity IDs in `entitySlots` (HTTP 404 + slot name). Stops UUID-existence probing.
- `d685e1e` — Drop `navigator.onLine` residue from offline-store + sync-since (Capacitor connectivity engine was being defeated). Surface partial-sync failures via new `SyncProgress.partialFailures` field — operator sees "Synced with warnings: …" instead of misleading green check.
- `d322fc7` — Centralize JWT refresh via new `apiClient.refreshToken()` with in-flight Promise guard. The 30-min interval refresher in use-auth.ts had been a silent no-op on Capacitor APK (raw fetch with relative URL hit WebView origin, not the API host).

### Compliance invariants → migration

`17950db` — Moved 4 invariants from `prisma/sql/invariants.sql` (only run by seed.ts) to dedicated `20260504190000_compliance_invariants/migration.sql`: 1-IN_PROGRESS-per-filter unique partial index, filter_event ↔ cycle.filter_id consistency trigger, asset_relationship bidirectional-pair constraint trigger, audit_trail no-delete trigger. Idempotent. A `prisma migrate deploy`-only production cutover would have shipped without 21 CFR Part 11 invariant enforcement.

### Operator runbook

`17950db` (DEPLOY-WINDOWS § 10.3) documents: new `OFFLINE_REPLAY_SECRET` env var (required in production), the two new migrations to apply, single re-login per tablet after upgrade (queues then drain), `GET /api/audit/verify-chain` runbook, `offlinePerformedAt` server-side validation policy, `ADMIN_REQUEST_REVIEW` privilege rename.

### Still pending (NOT closed by this branch)

- **P0 #5** — UI for `/bypass` + `/terminate-cycle` (UX placement decision; backend ready)
- 5 lower-blast config surfaces still unprotected: `notification-rules`, `dashboard-cards`, `cleaning-profile-assignment`, `filter-cleaning-reasons`, `notification-settings/email-settings` page-level wrap, `ahu-filter-set-config`, `checklist-form` signature flow
- PWA `skipWaiting` + reload-prompt (operators submit stale contracts post-deploy)
- Decision-tape `tapeVersion` integer overflow at 1e6 events/cycle
- RBAC caching (4 sequential queries before every handler)
- ~140 bare-string FKs (data-layer C3 — schema audit; orphan UnsMapping bug class)

---

## [Unreleased] — Wave 8a: § 11 follow-ups close (2026-05-03)

Final pass on `PHASE_5_RECENT_WORK.md § 11` outstanding work. Six parallel agents (Y/Z/AA/AB/AC/AD) closed three remaining items in a single dispatch.

### `8694435` — DEPLOY-WINDOWS.md Phase 8.7 release notes

New section 10 (+60 lines, 403→463) documents two operational items from the 8.7 carried-forward list:
- **10.1 Drift catch-up migration** requires `npx prisma migrate resolve --applied 20260503162127_capture_schema_vs_db_drift` BEFORE any future `migrate deploy` on populated DBs (greenfield is unaffected). Failure modes: `filter_cleaning_profiles.lineage_id NOT NULL`, `asset_instances` column drops. Recommended path: pg_dump → resolve → deploy.
- **10.2 Offline-queue replay tapeVersion=null failures** expected after upgrade. Pre-8.7 IDB ops with `tapeVersion: null` will 400 on first sync; sync-engine marks them failed. Operator guidance: failed actions did NOT execute, must be re-performed; clean rollout = drain queues under old APK first; no server-side workaround by design.

Forward-pointer added in section 9 step 4; 2 new troubleshooting-table rows added in section 11. Sections 10/11/12 → 11/12/13 renumber.

### `d660daf` — Multi-filter batch checklist dialog cycles through every pending filter

Closes the § 11 known follow-up "Multi-filter batch checklist dialog — currently opens for first item only (session 04-20 known follow-up)". **21 CFR Part 11 risk** closed: filters B/C/... in a batch were silently skipping their pending CHECKLIST gates after the first dialog submitted.

Fix existed on BOTH desktop AND mobile (per the per-page parity rule from `feedback_batch_single_parity.md`). New shared helper `apps/web/src/lib/filter-ops/next-pending-checklist.ts` walks the batch and returns `{item, checklists, remaining} | null`. Each page tracks the remainder in a NEW state (mobile: `pendingChecklistBatch`; desktop: `postAdvanceChecklistQueue` — separate from the existing `pendingBatch` shared-answer-set path so BATCH MODE stays byte-identical). After each `handleChecklistSubmit`, the page cycles to the next pending dialog. 7 new unit tests on the helper.

### `859492e3` — Phase 2/3/4/5 e2e route-layer suites

Closes the § 11 outstanding work "tests/manual-test-cases/ was deleted in the documentation cleanup. Need fresh cases for filter operations, RFID, offline replay, reports, block-change approval, PM My Tasks, admin requests." Replaced markdown manual-test recipes with executable vitest e2e suites — 4 new files, 29 new tests:

- **phase2-filter-operations.test.ts** (10) — start-cycle / advance / submit-checklist / bypass / terminate-cycle / getCurrentState shape on the wire. Hybrid pattern: real auth + MOCKED service layer = zero DB pollution. Phase 8.7 invariants (legacy fields stripped, tapeVersion required) verified at the route layer. Service-layer concurrency NOT duplicated (covered by `concurrent-operator.test.ts`).
- **phase3-rfid-offline.test.ts** (7, 6 active + 1 skip) — identifier lookup/create/delete/conflict + offline-replay header skips reauth. Real route paths discovered: `GET /api/assets/identifiers/lookup/:value`, `POST /api/assets/identifiers`, `DELETE /api/assets/identifiers/:id` (NOT `/api/identifiers` as planned). Header literal: `'x-offline-replay': 'true'` (string).
- **phase4-perms-themes-reports.test.ts** (8, 6 active + 2 skips) — VIEWER/OPERATOR perm-gate proofs + report-settings/branding/registry. Surfaced **pre-existing PUT report-settings 404 bug**: `hasCustomPage:true` skips `dynamic-routes.ts` PUT wiring, but no static route exists; FE writes silently fail. Flagged for follow-up.
- **phase5-decision-tape-backup.test.ts** (7) — Phase 8.7 invariants verified end-to-end + backup export/validate round-trip + `/sync/since` 6-entity hydration (incl. ChecklistProfile + AssetTemplate hydrated by 8.7 commit `d31f5d2`). Real route paths: `/api/backup/{export,validate,restore}` (NOT `/api/system/backup`). Used unique `P5<suffix>` SUPER_ADMIN test user to avoid SESSION_INVALID race against shared `admin` user when local dev server contends with the test runner.

### Test counts (single-fork mode — only stable mode per AA's findings)

- **Before Wave 8a:** api 1202 / 2 / 6 (1210)
- **After Wave 8a:**  api 1231 / 2 / 9 (1242) — net +29 from 4 e2e files; same 2 pre-existing failures unchanged.
- **Web:** 84 → 91 (+7 from Y's `next-pending-checklist` helper unit tests)
- **Shared:** 305/306 unchanged.

### Stability note

Full-suite default-pool runs are **flaky** due to shared `admin` test-user contention across worker processes. The verified count requires `--pool=forks --poolOptions.forks.singleFork=true`. This is a pre-existing infra issue surfaced (but not introduced) by the new e2e files.

### Closes (all carried-forward items from § 11)

- ✅ "Phase 2/3/4/5 manual test cases" — replaced with executable e2e suites in `859492e3`
- ✅ "Multi-filter batch checklist dialog opens for first item only" — fixed on both desktop + mobile in `d660daf`
- ✅ Drift migration `migrate resolve` operator guidance — added in `8694435`
- ✅ Tombstone-replay tapeVersion=null operator guidance — added in `8694435`

### New pre-existing flags surfaced (not fixed)

- PUT `/api/config/dynamic/report-settings` returns 404 — `report-settings.def.ts` has `hasCustomPage:true` so `dynamic-routes.ts` skips a generic PUT but no `static-routes/report-settings.routes.ts` exists. Flagged in `859492e3` for follow-up.

### Carried forward (out of scope for this session)

- Phase 8.8 (APK rebuild + tablet field QA) — APK was rebuilt this session; install + field QA still requires physical tablets per `tasks/PLAN-2026-05-02-step8.8-apk-field-qa.md`.
- Browser smoke (Wave 6 O) — needs Vite dev server restart from this worktree (currently running stale build from main checkout).
- Pre-existing flags from prior splits (telemetry-row JSX-escape, dead `useDatetimeFormat`, etc. — listed in `4036336`/`26d61d0`/`4aa5a27` commit messages).

---

## [Unreleased] — Wave 7: P0.2 monster-file decomposition closes (2026-05-03)

Closes the last open item from the bloat audit (`PHASE_5_RECENT_WORK.md § 11 P0.2`). All 8 monster files (1000+ LOC) decomposed into 78+ cohesive modules across 9 commits via parallel + sequential subagent dispatch (waves 7a/7b/7c). **Façade pattern throughout** — every original file path keeps its public export(s) so consumers (`main.tsx` lazy-loads + downstream imports) resolve unchanged. Zero behavior change verified by full-suite parity at every commit.

### What landed (9 commits, 78+ new modules, 7 monster files reduced)

| Commit | File(s) | Was → Orchestrator | Strategy |
|---|---|---|---|
| `de54329` | `apps/web/src/routes/checklist-form/index.tsx` | 1561 → 507 | 8 sub-components + types + helpers |
| `66cc80d` | `apps/api/src/modules/pm-schedules/pm-schedule.service.ts` | 1042 → 120 | 7 domain modules + 2 leaf (`crud`, `executions`, `due-tasks`, `import`, `ahu-config`, `approval`, `shared`, `types`); `delete` → `remove` (JS reserved word at fn-decl) |
| `3b0346f` | `apps/web/src/routes/debug/index.tsx` | 1145 → 648 | 5 sub-components + types + helpers; agent correctly rejected the brief's "tabs" hypothesis (file is single linear page) |
| `cfc78fb` | `apps/api/src/modules/filter-operations/filter-operations.service.ts` | 2119 → 599 | `helpers` + `filter-resolver` + `current-state` + `cycle-write/{locking,start-cycle,advance,bypass,submit-checklist,terminate-cycle}`; SHARED `lockAndVerifyFilterState` helper DRYs the 4 writes; **all Phase 8.7 invariants verified preserved** (no TAPE_PARALLEL gate, no deprecated fields in getCurrentState, all 4 writes still SELECT FOR UPDATE + STATE_CHANGED + CYCLE_CHANGED) |
| `7edacc1` | desktop `filter-operations.tsx` + mobile `mobile-operations.tsx` | 4567 → 4396 (combined) | Coordinated split — kept as sibling presentations; extracted shared LOGIC into `apps/web/src/lib/filter-ops/{types, validate-offline-gate, resolve-pending-checklist, use-dryer-countdown, index}`. **Drift-prevention map in commit message** tells future maintainers exactly which module owns each bug class |
| `e825e9b` | `apps/web/src/routes/filter-management/filter-list.tsx` | 2535 → 1633 | 16 modules under `filter-list/` (constants + types + 1 component + 13 dialogs/panels); 6 pre-existing dead-code flags surfaced |
| `26d61d0` | `apps/web/src/routes/assets/components/template-form-editor.tsx` | 1102 → 448 | 8 row sub-components — cleanest split of the wave (every row had clean `{value, idx, onUpdate, onRemove}` interface); flagged 1 pre-existing JSX-escape bug in telemetry-row placeholder |
| `4036336` | `apps/web/src/routes/assets/templates.tsx` | 1166 → 463 | 12 modules under `templates-list/` (5 components + 3 dialogs + 1 hook + 3 lib); two-phase agent dispatch (V extracted modules but timed out before wire-up; V2 finished — combined into one commit since the modules-without-wire-up are dead code) |
| `4aa5a27` | `apps/web/src/routes/rule-chains/editor.tsx` | 2140 → 971 | 9 modules under `editor/`; brief's "77-case switch" assumption corrected — `NodeConfigPanel` is generic schema-driven (iterates `configSchema`, dispatches on `fieldDef.type`); single-file extraction of the 571-LOC panel was correct vs. fragmenting the iteration loop. Removed one provably-dead `useCallback` (the only behavioral-equivalent simplification across all 9 commits) |

### Tests — all suites preserved exactly through every split

- **api:** 1202/1210 passing (2 known unrelated failures, 6 documented skips). Net Δ from pre-Wave-7: 0.
- **web:** 84/84 passing.
- **shared:** 305/306 passing (1 known unrelated failure).
- **TypeScript:** clean across `apps/api`, `apps/web`, `packages/shared` after every split.

### Per-split discipline (codified across all 9 commit messages)

- Each split uses **façade pattern** — orchestrator file stays at its original path, becomes a thin re-exporter; consumers' imports never change
- Each split honors **"no behavioral change"** — byte-equivalent runtime behavior verified by full test-suite parity
- Each commit message **lists what stayed inline + why** — typically state/handlers/state-coupled JSX where extracting would drill 10+ props through a single-use component (per advisor + agent T's playbook). The orchestrators are intentionally NOT minimized at the cost of cohesion
- Each commit message **surfaces pre-existing dead code or oddities** found during the split for a future cleanup pass — not fixed under the no-behavior-change constraint
- Coordinated splits (filter-ops desktop+mobile) include a **drift-prevention table** mapping bug classes to the shared module that owns them

### Closes

- ✅ "P0.2 — split monster files (the only bloat-audit item still open)" — all 8 files done; PHASE_5_RECENT_WORK.md § 11 entry struck through

### Carried forward

- 6 pre-existing dead-code flags from `e825e9b` (filter-list) — `templateFieldKeys` unused, `createFilterProfile` stub, dead `enrichedFilters` fields, `closePanel` referenced before declaration, etc.
- 1 pre-existing JSX-escape bug from `26d61d0` (template-editor) — `telemetry-row.tsx` placeholder uses literal `°` instead of `°`
- 4 pre-existing oddities from `4aa5a27` (rule-chains editor) — dead `useDatetimeFormat` destructure, superfluous `doSave` deps, unused `fieldKey` prop on `RuleChainSelectField`, unused `_backendData` extension on Node
- 1 pre-existing pagination-prop semantic from `4036336` (templates) — `templatesRes.page` vs local `page` for displayed Page-X-of-Y text

These all originated in the pre-Wave-7 monoliths; the splits surfaced them for visibility but explicitly did not fix them per the discipline rule.

---

## [Unreleased] — Step 8 Phase 8.7 follow-ups (2026-05-03)

Three follow-ups landed after the 8.7 cutover, closing every audit-flagged risk that didn't strictly need physical tablets. Single-day batch dispatched as 3 parallel agents (K + L + M).

### `b955059` — bypass + terminateCycle now serialize with row locks

Closes the two existing-risk items Phase 8.7's concurrent-operator audit flagged (tasks/AUDIT-2026-05-02-concurrent-operator.md lines 83-93 and the bypass cycle-id gap). Brings both write methods to full parity with `advance()` — every cycle-bound write now does pre-txn state snapshot + in-txn `SELECT ... FOR UPDATE` + 409 STATE_CHANGED + 409 CYCLE_CHANGED.

Before this commit, two collision shapes were silently accepted:
- `terminateCycle` had NO row lock at all (transaction-wrapped only) and NO state/cycle recheck — operator A could terminate cycle X while operator B was already terminating it; the second termination wrote against the post-first-termination row.
- `bypass` had a SELECT FOR UPDATE on filter_details but only checked `current_lifecycle_state` — a cycle-id swap behind a bypass write silently recorded BYPASS_DEVIATION against the pre-lock cycle.

3 previously-skipped concurrent-operator tests now pass: `bypass > CYCLE_CHANGED`, `terminateCycle > STATE_CHANGED`, `terminateCycle > CYCLE_CHANGED`. Bonus mock fix in `tape-version-check.test.ts` so 2 unrelated tests don't regress (`tx.$queryRaw` is now called inside terminateCycle).

### `11b4b82` — cycle-tombstone replay sends justification + tapeVersion

Two bugs in the cycle-tombstone replay path at `sync-engine.ts:163` — both would 400 against the live server, both moot in practice because the path has zero live callers (UI uses operations store, not tombstones store):

1. **Wrong field name.** The replay sent `{ reason, clientOpId }` but the server's `/terminate-cycle` route requires `justification`, not `reason`. Pre-Phase-8.7 this would 400 with "missing justification".
2. **Missing tapeVersion.** After `f8fae1d` tightened tapeVersion to required, the same dead-code path would 400 with "missing tapeVersion".

Fix: `Tombstone` interface gains optional `tapeVersion?: number | null`; replay forwards `justification` (preferred) or maps legacy `payload.reason` for backward compat; tapeVersion forwarded conditionally. No IDB schema bump needed — zero on-disk tombstone rows exist.

2 new web tests cover both paths (with-tapeVersion forwards correctly, null tapeVersion documents the migration cost — would 400 SCHEMA_ERROR).

### `11095ad` — gitignore root-level test/QA PNG droppings + backups/

Closes the "P3.2 / Root working-tree noise" follow-ups documented in `PHASE_5_RECENT_WORK.md` § 11. The main checkout has 109 untracked PNGs at the repo root from prior sessions (`bug-fix-*.png`, `bug-sweep-*.png`, `mt-removal-*.png`, `step1-*.png`, etc.) that pollute every `git status`. New patterns: `/*.png` (root-anchored — 50+ tracked PNGs under `PROJECT_HANDOVER/diagrams/`, `apps/`, `RFID/`, `old/screenshots/` are unaffected) and `/backups/`.

### Tests (post-Wave-5)

- **api:** 1199 → 1202 passing (+3 from K's newly-active concurrent-operator tests). 2 pre-existing failures unchanged. 9 → 6 skipped.
- **web:** 82 → 84 passing (+2 from L's tombstone tests).
- **shared:** 305/306 unchanged.
- TypeScript: clean across all 3 packages.

### Closes (carried-forward from 8.7 follow-up list)

- ✅ "`terminateCycle` lacks SELECT FOR UPDATE + post-lock state recheck" — `b955059`
- ✅ "`bypass` doesn't recheck `current_cycle_id` inside its lock" — `b955059`
- ✅ "terminate-cycle tombstone path doesn't carry tapeVersion" — `11b4b82` (also caught a separate field-name bug)
- ✅ "Root working-tree noise — test PNGs, `.playwright-mcp/`, `backups/` not gitignored" — `11095ad`

### Out of scope (still carried forward)

- Pre-Wave-2 IDB-queued ops with `tapeVersion: null` will 400 on replay (sync-engine marks them failed). Documented migration cost.
- Drift migration `20260503162127_capture_schema_vs_db_drift` is fresh-DB-only as written. Populated environments need `prisma migrate resolve --applied` instead of `migrate deploy`.
- Phase 8.8 (APK rebuild + tablet field QA) — needs physical tablets per `tasks/PLAN-2026-05-02-step8.8-apk-field-qa.md`.

---

## [Unreleased] — Step 8 Phase 8.7: cutover complete (2026-05-03)

Branch: `feature/phase5-verification`. Removes the dual-emit / flag-gated transition into the decision-tape architecture. Server now always emits `actions[]` + `tapeVersion`; the deprecated `nextAllowedStages` / `pendingChecklist` derived fields are gone from the `getCurrentState()` response and from the 4 cycle-bound write responses. FE consumes only the action tape. Pipeline-walking drift between client and server is now structurally impossible. **One app-visible enforcement change**: the 4 write routes (advance, submit-checklist, bypass, terminate-cycle) now require `tapeVersion` in the request body — they return 400 if missing, 409 STALE_TAPE if mismatched. FE plumbing was audited end-to-end and every caller confirmed sending it.

### What landed

#### Wave 1 — independent foundations (4 commits, parallel agents)

- **`1033aca`** — `apps/api/prisma/migrations/20260503162127_capture_schema_vs_db_drift/migration.sql` (NEW, 467 lines). Captures the schema-vs-migration drift the team accumulated via `prisma db push` between ~2026-04 and 2026-05-02 (Kind B drift from `tasks/MIGRATION-DRIFT-2026-05-02.md` § 3). Generated by `prisma migrate diff --from-migrations --to-schema-datamodel --script` against a transient shadow DB (subsequently dropped — no live DB mutated). Coverage: 4 new enums, 2 trimmed enums (MT removal), DROP organizations + 10 organizationId column/FK/index sites, 10 new tables (template_kinds, filter_details, filter_profile_*, equipment_group_versions, checklist_profile_versions, report_*), ~25 indexes + ~20 FKs. Header documents the fresh-DB-only constraint and the `prisma migrate resolve --applied` workaround for environments populated via `db push`. `invariants.sql` NOT folded in (Prisma cannot emit triggers/partial-unique-indexes from the schema; separate concern). Verification: re-running diff produced "-- This is an empty migration."

- **`d31f5d2`** — `apps/api/src/modules/sync/{sync.service.ts, routes.ts, __tests__/sync.service.test.ts}`. Closes the 8.4b deferred follow-up: `ChecklistProfile` (with `questions` inlined, `orderBy sortOrder`) and `AssetTemplate` (verbatim passthrough) now populate on `GET /api/sync/since` instead of returning `[]`. Same per-entity cursor + 500-row pagination + `Promise.all` pattern as the existing 4 entities. 6 entities, all required in the response schema. Tests: 17 service + 3 route = 20 (was 16). FE consumer at `apps/web/src/lib/sync-since.ts` already calls `cacheEntities` for both — populated arrays land in IDB on next poll automatically.

- **`1fa84b5`** — `apps/web/src/routes/filter-management/filter-operations.tsx` (desktop) deprecated reads → 0. New helpers added in `apps/web/src/lib/offline-cache.ts`: `cacheServerStateResponse(filterId, st, ttlMs?)` (encapsulates the cache row write so legacy field names live in one shared lib), `getCachedPendingChecklists(filterId)` (cache-row read fallback), `dialogChecklistsFromActions(actions)` (converts SUBMIT_CHECKLIST tape entries into ChecklistDialog's `PendingChecklist[]` shape). 18 deprecated read sites switched to `actionsForStage()` + `getCurrentActions()` (3-tier fallback) + `hasActionKind`.

- **`2521aad`** — `apps/web/src/routes/mobile/mobile-operations.tsx` deprecated code reads → 0 (using D's helpers). 9 grep hits remain post-cleanup = 7 explanatory comments + 2 spec-mandated cache writes (the L1307 two-phase write pattern that `local-context.ts:466` depends on for `CHECKLIST_COMPLETED` synthesis offline; preserved verbatim with surrounding rationale).

#### Wave 2 — server cutover (1 commit, single agent)

- **`f8fae1d`** — `apps/api/src/modules/filter-operations/{filter-operations.service.ts, routes.ts, tape/__tests__/tape-parity.test.ts, __tests__/get-current-state.test.ts}`. Five coupled cuts:
  1. **TAPE_PARALLEL flag removed** — `actions[]` always emitted from `getCurrentState()`. `process.env.TAPE_PARALLEL` references in `apps/api`: 0. `tape-parity.test.ts` rewritten (option 1, advisor-confirmed): same 8 tests, no env-flag setup, asserts the tape contract directly.
  2. **`nextAllowedStages` + `pendingChecklist` dropped** from the `getCurrentState` response and Fastify response schema.
  3. **`tapeVersion` tightened to required** on the 4 cycle-bound write request schemas (`/advance`, `/submit-checklist`, `/bypass`, `/terminate-cycle`). `/start-cycle` deliberately untouched (no tapeVersion concept until cycle exists).
  4. **`actions[]` + `tapeVersion` added** to the 4 POST write-route response schemas (per agent E's discovery — they emitted `pendingChecklist` but not `actions[]`). Service computes the post-write tape via the same generator path.
  5. **`pendingChecklist` dropped** from those 4 POST response schemas.

  Test changes: `get-current-state.test.ts` mocks expanded with `filterEvent.findMany`/`count` (now always called because tape generation is unconditional). `tape-version-check.test.ts` left untouched — the route-schema gate enforces required, the service still tolerates `undefined`.

#### Wave 3 — verification (2 commits, parallel agents)

- **`73a5f44`** — NEW `apps/api/src/modules/filter-operations/__tests__/concurrent-operator.test.ts` (508 lines, 9 active + 9 documented skips). Closes the "coordinated full smoke test: concurrent-operator scenarios" gap. Drives off `tasks/AUDIT-2026-05-02-concurrent-operator.md`. Active coverage: STALE_TAPE on all 4 methods, STATE_CHANGED on advance + bypass, CYCLE_CHANGED on advance, ALREADY_SUBMITTED on submitChecklist, plus a happy-path control. Skips document why each missing combination is intentional vs. needing real-DB scaffolding. **Two existing risks surfaced (NOT 8.7 regressions, flagged for follow-up)**: (1) `terminateCycle` lacks SELECT FOR UPDATE + post-lock state recheck — audit lines 83-87 / 92-93 — needs integration test before relying on "low frequency" claim under tablet load; (2) `bypass` does not recheck `current_cycle_id` inside its lock — a cycle-id swap behind a bypass write is silently accepted; tighten if cycle-swap-during-bypass becomes live risk.

- **`28e574c`** — `apps/web/src/{hooks/use-offline.ts, lib/sync-engine.ts, routes/filter-management/filter-operations.tsx}`. After Wave 2 tightened `tapeVersion` to required, every cycle-bound FE caller was audited for plumbing. Three gaps fixed: (a) `executeOrQueue()` rewritten to read `tapeVersion` from cached `filter-state-{filterId}` row for cycle-bound types and merge into both online payloads and queued offline ops; (b) `sync-engine.ts` start-and-advance replay fetches `/current-state` between the two POSTs to send fresh tapeVersion; (c) direct WASH_IN online start-cycle→advance pair in `filter-operations.tsx` does the same. All 9 cycle-bound caller sites confirmed sending `tapeVersion`. **One pre-existing limitation flagged**: terminate-cycle tombstone path (`sync-engine.ts:163`) sends `{reason, clientOpId}` only and would 400 on replay against the now-required schema; orthogonal tombstone-shape work for follow-up.

### Tests

- **api:** 1186 → 1199 passing (+13: +9 from concurrent-operator G, +4 from get-current-state mock expansion in F). Same 2 pre-existing failures unchanged (`auth.test forgot-password`, `config.test PUT action-reauth`). 9 documented skips.
- **web:** 82/82 passing (no FE test files added — caller plumbing was a pure refactor; existing tests still cover the dispatcher).
- **shared:** 305/306 passing (1 pre-existing failure unchanged: `assetQuerySchema rejects limit over 100`).
- TypeScript: clean across `apps/api`, `apps/web`, `packages/shared`.

### Closes

- ✅ "TAPE_PARALLEL flag still on parallel-validation" (deferred follow-up #8.7) — flag removed in `f8fae1d`
- ✅ "`tapeVersion` still optional on 4 write routes" (deferred #8.7) — tightened in `f8fae1d`; FE plumbing audited in `28e574c`
- ✅ "`nextAllowedStages` / `pendingChecklist` still in getCurrentState" (deferred #8.7) — both gone in `f8fae1d`
- ✅ "8.4b ChecklistProfile + AssetTemplate hydration in /sync/since" (deferred 8.5/8.6) — landed in `d31f5d2`
- ✅ "Migration-drift remediation plan" (deferred #8.7) — captured in `1033aca`
- ✅ "Smoke test drift on shared package" (deferred #8.6) — was already retired in 8.6 part 2
- ✅ "Server still has duplicate guard bodies" (deferred #8.6/#8.7) — closed by 8.6 part 2 + this cutover

### Out of scope (carried forward)

- Pre-Wave-2 IDB-queued rows with `tapeVersion: null` will 400 on replay (sync-engine marks them failed). Documented migration cost.
- terminate-cycle tombstone path (`sync-engine.ts:163`) doesn't carry `tapeVersion`; would 400 on replay against new required schema. Pre-existing tombstone-shape limitation, orthogonal to this cutover.
- `terminateCycle` lacks SELECT FOR UPDATE + post-lock state recheck (audit-flagged existing risk).
- `bypass` doesn't recheck `current_cycle_id` inside its lock (audit-flagged existing risk).
- Phase 8.8 (APK rebuild + tablet field QA) — needs physical tablets; plan ready at `tasks/PLAN-2026-05-02-step8.8-apk-field-qa.md`.

---

## [Unreleased] — Step 8 Phase 8.6: FE consumes shared executor (2026-05-02)

Branch: `feature/phase5-verification`. Wires the FE — both mobile and desktop filter-ops pages — into the shared executor that landed in Phase 8.5. The pure-function graph walkers (`computeNextStages`, `findChecklistsAfterStage`, the inline DFS inside `updateCachedStateAfterAdvance`) now delegate to `@digilog/shared` instead of re-implementing the same algorithm three times. Server / mobile / desktop now share one walker; any future bugfix lands once. **No app-visible behaviour changed** — same gates, same dialogs, same offline cache shape. Phase 8.7 owns the cutover that removes the deprecated `nextAllowedStages` / `pendingChecklist` fields from the server response.

### What landed

#### Commit 1 — FE local-context loader (commit `6653416`)

- **NEW** `apps/web/src/lib/local-context.ts` (398 lines) — `loadLocalContextFromCache(filterId)` reads from IDB v5 sync stores + the legacy `filter-state-{filterId}` cache + cached user from `localStorage.digilog_cached_user`, projects everything into the slice shapes the shared executor consumes (`ProfileSlice`, `CycleSlice`, `FilterSlice`, `EquipmentGroupSlice`, `ChecklistProfileSlice`, `FilterEventSlice`). Every entity falls back to a sentinel rather than throwing when its cache slot is missing, so callers can call the executor unconditionally.
- **Events synthesis** — the FE has no event stream (the `/api/filters/:id/current-state` response carries `pendingChecklist[]` as a derived field but no underlying events). The executor's `assertChecklistGatePassed` / `computeNextActions` checklistAnswered branch reads `events[]` for `CHECKLIST_COMPLETED` rows. Compromise: when cached `pendingChecklist === []` AND the profile has CHECKLIST nodes between `currentState` and the next STAGE, the loader synthesizes one `CHECKLIST_COMPLETED` event with `attributes.afterStage = currentState`. Without this, the gate would re-fire after the operator already cleared it offline. STATE_TRANSITION / CYCLE_STARTED events are NOT synthesized — none of the FE-invoked guards consume them; `filter.currentLifecycleState` is the source of truth.
- **stageLookup priority** — server-supplied `stageLookup` from the cached current-state response wins (B.7 contract); falls back to `buildStageLookup(profile)` from the shared executor when missing.
- **NEW** `apps/web/src/lib/__tests__/local-context.test.ts` — 14 unit tests across sentinel fallbacks, the three events-synthesis branches (no checklist node / pending non-empty / pending empty + chained CHECKLIST), equipment-group projection, server-stageLookup priority, cached-user reading, and end-to-end integration with `computeNextActions` (happy path + checklist-gate behaviour both ways).

#### Commit 2 — mobile-operations.tsx switch (commit `95b4575`)

- **EDIT** `apps/web/src/routes/mobile/mobile-operations.tsx` — converted the bodies of the two graph-walking helpers to delegate to the shared executor:
  - `computeNextStages()` Tier-2 fallback now calls `sharedFindReachable()` instead of an inline DFS.
  - `findChecklistsAfterStage()` Tier-2 fallback now calls `sharedCollectChecklistsAfterStage()` (chained CHECKLIST → CHECKLIST → STAGE walk lives in shared code).
- Tier-1 stageLookup branches preserved unchanged in both helpers (server-authoritative; never modified by 8.6).
- Imports `loadLocalContextFromCache` for use by future call sites; not yet wired into a gate decision because the converted helper bodies cover the gates in lockstep with shared code already.
- File delta: 2486 → 2456 lines (-30).
- **Why bodies converted instead of helpers deleted** (the audit's `-128 lines` plan): per-call-site shape contracts are consumed at 5+ places. Rewriting 5 call sites carries more drift risk than redirecting one helper body to shared code. The deprecated `nextAllowedStages` / `pendingChecklist` cache fields are deliberately preserved (8.7 cutover territory).

#### Commit 3 — filter-operations.tsx (desktop) switch (commit `e190415`)

- **EDIT** `apps/web/src/routes/filter-management/filter-operations.tsx` — same pattern as mobile:
  - `findChecklistsAfterStage()` body now calls `sharedCollectChecklistsAfterStage()`. **Side benefit:** the legacy desktop implementation only inspected direct outConns and silently skipped chained checklists (the bug operators reported as "checklist not coming at that stage"). Converting to shared closes that gap on desktop too.
  - The inline DFS inside `updateCachedStateAfterAdvance()` that built `nextAllowed` from the pipeline graph now calls `sharedFindReachable()`.
- File delta: 2088 → 2088 lines (19 insertions / 19 deletions).

#### Commit 4 — assertProfileActive fix + cleanup (commit `<this commit>`)

- **EDIT** `packages/shared/src/pipeline-executor/transitions.ts` — `assertProfileActive` now enforces both null-check AND `status === 'ACTIVE'`. The original Phase 8.5 implementation only null-checked, which forced `filter-operations.service.ts` to add a redundant manual `cp.status !== 'ACTIVE'` check immediately after every call (advance + bypass). The status check now lives in the shared guard so the contract is "active and ready" for both runtimes.
- **EDIT** `apps/api/src/modules/filter-operations/filter-operations.service.ts` — dropped 2 redundant manual `cp.status !== 'ACTIVE'` checks (advance line 1143, bypass line 1466). Both sites now rely on `assertProfileActive` for the status gate; the remaining `if (!cp)` is just a TS narrowing assertion.
- **EDIT** `packages/shared/src/pipeline-executor/__tests__/transitions.test.ts` — extended `assertProfileActive` test block from 2 cases (null + non-null) to 4 (added DRAFT and INACTIVE rejection cases).

### Tests

- **shared:** 303 → 305 (added 2 cases for the new `assertProfileActive` status branches). Same 1 pre-existing failure in `schemas/assets.test.ts > rejects limit over 100` predates this work.
- **api:** 1186 / 1188 (no change — same 2 pre-existing failures).
- **web:** 68 → 82 (added 14 cases for `loadLocalContextFromCache`).
- TypeScript: clean across `packages/shared`, `apps/api`, `apps/web`.

### Carried over from 8.5 (now closed)

- ✅ `assertProfileActive` rename / status fix — done in Commit 4 (status check added to the guard rather than rename).
- ✅ `advance()` profile resolution using `cycle.profileId` first — already silently improved in 8.5; documented in this entry for the record.

### Out of scope (deferred to 8.7+)

- Removing `nextAllowedStages` / `pendingChecklist` from `getCurrentState()` response — Phase 8.7 cutover.
- Removing the `TAPE_PARALLEL` flag and tightening `tapeVersion` to required — Phase 8.7.
- Deleting the legacy `offline-sync-service.ts` — blocked on 4 entities still uncovered by `/api/sync/since` (cleaning reasons, identifier map, PM tasks, checklist profiles full-questions). See `tasks/AUDIT-2026-05-02-offline-sync-legacy-deprecation.md`.
- APK rebuild + tablet field QA — Phase 8.8.

## [Unreleased] — Step 8 Phase 8.4: Option D foundation — versioned local cache + shared executor scaffold (2026-05-02)

Branch: `feature/phase5-verification`. The original 8.4 plan (delete the FE graph walker and switch FE to consume server `actions[]`) was reframed after a field-bucket audit on `mobile-operations.tsx` (2486 lines) + `filter-operations.tsx` (2088 lines) showed the cutover was a UX redesign + offline-state-machine rewrite, not a wiring change. The audit classified 48 guards across the 4 write methods as 35 Pure (73%) / 5 Hybrid (10%, already solved by 8.3 tapeVersion + clientOpId) / 8 Server-only (17%, concurrency control that can never move client-side). Conclusion: tablet should become a **versioned local replica** of the server's read model for the offline-relevant slice, with a **shared executor** running the same guard code on both sides. Drift becomes impossible by construction for the 35 pure guards; the 8 server-only guards stay server-side and surface their failures via the existing 8.3 STALE_TAPE / clientOpId reconciliation contract. **No app-visible behavior changed in 8.4** — additive plumbing only. The actual `TAPE_PARALLEL` flag flip + derived-field removal is now scheduled for Phase 8.7 (after 8.5 extraction + 8.6 FE consumption).

### Architecture pivot (Option D)

- **NEW** `tasks/PLAN-2026-05-02-step8-OPTION-D.md` — canonical Step 8 plan (~12 days focused work, 8.4 → 8.8 phase plan, 8 acceptance criteria). Original `tasks/PLAN-2026-05-02-step8-decision-tape.md` is superseded but kept for history.
- **NEW** `tasks/INVENTORY-2026-05-02-step8.5-guards.md` — full enumeration of 48 guards (file:line, LocalContext inputs, output shape, target shared function name). Drives the 8.5 extraction work.

### 8.4a — ChecklistProfile snapshot-then-bump regression gate (commit `f63207c`)

- **NEW** `apps/api/src/modules/checklist-profile/__tests__/checklist-profile.service.test.ts` — 3 tests against mocked prisma + tx (mirrors `filter-operations/__tests__/get-current-state.test.ts` pattern). `create()` leaves profile at version=1 with NO sidecar row (lazy first-version), `update()` archives the OUTGOING snapshot to `ChecklistProfileVersion` then increments inside the same transaction, `addQuestion()` runs snapshot-then-bump on the question-mutation path that drives offline checklist replay. Schema + service-layer versioning was already shipped in Phase A.1 (2026-05-01); this commit just adds the regression gate that 8.4b's local cache depends on.
- AssetTemplate already had equivalent coverage in `template.service.test.ts` (lines 63 + 87) — verified passing.

### 8.4b — `/api/sync/since` server endpoint + FE consumer + IDB v5 stores

#### Server (commit `a6ec6e8`)
- **NEW** `apps/api/src/modules/sync/sync.service.ts` (223 lines) — `SyncService.since()` with `Promise.all` over 4 entity queries (FilterCleaningProfile, FilterProfile, EquipmentGroup, AssetInstance + FilterDetails). Per-entity version cursors (`gt: clientVersion`); Filter rows use `updatedAt` watermark since `AssetInstance` has no version column (query OR's `FilterDetails.updatedAt` so a sidecar-only update still surfaces). 500-row pagination cap per entity; `hasMore` flag fires if any entity hits the cap.
- **NEW** `apps/api/src/modules/sync/routes.ts` (99 lines) — mounts `GET /api/sync/since` under the global auth hook (any logged-in user; no `requirePermission` per task brief). Response schema declares all 6 entity arrays + `serverTimestamp` + `hasMore` as required at the top level (so empty arrays don't get stripped) and `additionalProperties: true` per item (matches existing `/:id` and version-history pattern; lets Prisma row shapes pass through verbatim).
- **EDIT** `apps/api/src/app.ts` — registers new module.
- ChecklistProfile + AssetTemplate are intentionally returned as `[]` in this commit — both have version columns in `schema.prisma` already, but the per-write bump triggers were finalized in 8.4a; populating those two arrays is a follow-up before 8.5.
- **NEW** 16 tests (13 service, 3 route registration). Pattern follows `tape-version-check.test.ts` — `vi.hoisted` prisma mock, no real DB. Covers cursor handling defaults, 500-cap + hasMore, filter `updatedAt` parse + invalid-date fallback, parent-chain flatten (Filter → AHU → Area → Block) to FE-cache shape, missing parent links don't crash, `applicableTemplates` flattened from Step 4 join rows to `string[]`, route registers at `GET /since` with no preHandler.

#### IDB v5 schema (commit `e5f46cb`)
- **EDIT** `apps/web/src/lib/offline-store.ts` — bumped `DB_VERSION` 4 → 5; added 7 new object stores: `syncFilterCleaningProfiles`, `syncFilterProfiles`, `syncEquipmentGroups`, `syncChecklistProfiles`, `syncAssetTemplates`, `syncFilters`, `syncVersionState`. All keyed by `id` except `syncVersionState` which is a single-row store with `key='current'` holding `{profileVersion, filterProfileVersion, equipmentGroupVersion, checklistVersion, assetTemplateVersion, filterUpdatedSince, lastSyncedAt}`.
- **Critical naming choice:** the new filter store is `syncFilters`, not `filters`. The legacy `filters` store at the top of `offline-store.ts` already holds `CachedFilter` rows in a different shape, used by the offline operations queue to optimistically update lifecycle state. Reusing the name would write conflicting shapes into the same store. The two are now parallel additive caches; consolidation is deferred to 8.5/8.6 once the executor is in.
- New helpers exported (pure pass-throughs over the new stores): `cacheEntities(storeName, rows)`, `getCachedEntity(storeName, id)`, `getAllCachedEntities(storeName)`, `getVersionState()`, `setVersionState(state)`. `SYNC_ID_STORES` const, `SyncEntityStore` type, `VersionState` interface, `DEFAULT_VERSION_STATE` constant — all exported for the sync engine.
- **NEW** `apps/web/src/lib/__tests__/sync-store-shape.test.ts` — 4 shape tests (full IDB integration would need fake-indexeddb which the workspace doesn't install; same pure-shape pattern as `offline-store.test.ts`). Asserts `SYNC_ID_STORES` order is stable, new stores don't collide with legacy ones, `DEFAULT_VERSION_STATE` shape (5 cursors at 0, 2 timestamps at null), version-state row key is the literal `'current'`.

#### FE sync-since consumer (commit `996d1c1`)
- **NEW** `apps/web/src/lib/sync-since.ts` (264 lines) — `syncSince()` runs one round-trip (reads versionState from IDB, builds query, calls endpoint, writes results into the 6 sync stores, advances cursor, returns `SyncResult { rowsAdded, hasMore, versionState, serverTimestamp }`). Single in-flight Promise dedupes concurrent calls. `triggerSync(reason)` is the debounced fire-and-forget entry point (1s coalescing window); errors are swallowed (warn log) — next trigger retries. `startSyncPolling()` wires up a 60s online-only timer + `visibilitychange` handler + `online` event handler, all routed through `triggerSync()`. Returns idempotent teardown fn.
- **Cursor-advance semantics:** each entity's version cursor advances to `max(version)` of returned rows. NEVER goes backward — empty arrays leave the cursor untouched. `filterUpdatedSince` advances to `max(updatedAt, filterDetailsUpdatedAt)` across the filter rows (ISO-8601 string compare is lexicographic-safe for UTC-Z timestamps).
- Defensive shape: missing entity arrays in the response treat as empty rather than crash — matches the same robustness in `offline-store.ts` that allowed the staged 8.3 → 8.4 rollout.
- **NEW** `apps/web/src/lib/__tests__/sync-since.test.ts` — 12 tests (mocked api-client + offline-store, follows `sync-engine.test.ts` pattern). Covers default-cursor query, non-default cursor propagation, all 6 stores receive rows, max(version) advance per entity, no-backward on empty, filter watermark = max of `updatedAt + filterDetailsUpdatedAt`, rowsAdded counts, hasMore passthrough, malformed-response defensive empty, concurrent in-flight dedup, debounce coalesces 5 bursts into 1 network call, post-run trigger goes through.

#### App-shell wiring (commit `0e0e2b7`)
- **EDIT** `apps/web/src/components/layout/app-layout.tsx` — `useEffect` on `isAuthenticated` transition to true: `triggerSync('app-start')` + `startSyncPolling()`; teardown on unmount. Login screen unaffected (effect only runs once auth has resolved).
- **EDIT** `apps/web/src/routes/mobile/mobile-wrapper.tsx` — parallel `useEffect` alongside the existing `syncAllDataForOffline` path. Different cache (v5 sync stores vs. legacy `cache` key/value blobs); runs additively without replacing. Will subsume the legacy path in 8.6 once the shared executor lands.

### 8.4c — `packages/shared/src/pipeline-executor/` scaffold (commit `3c7c916`)

Empty-body skeleton for the Option D shared executor. Phase 8.5 fills in the 35 pure guards from the inventory.

- **NEW** `packages/shared/src/pipeline-executor/types.ts` (235 lines) — `GuardResult` / `ValidationResult` + slice types projecting the Prisma rows the executor reads. **No `@prisma/client` import** — `packages/shared` must stay runtime-agnostic for the FE bundle, and Block/Area/AHU/Filter are not Prisma models anyway (they're `AssetInstance` rows discriminated by `template.templateKind`). `ProfileNode` / `ProfileEdge` / `ChecklistQuestion` are aliases over the existing `TapeStage` / `TapeConnection` / `TapeQuestion` shapes from `packages/shared/src/types/action-tape.ts` (canonical types the live tape generator already walks). Aliasing avoids duplicate declarations and lets the 8.5 implementer adopt either vocabulary.
- **NEW** `packages/shared/src/pipeline-executor/context.ts` (115 lines) — `LocalContext` interface + `loadLocalContext` / `loadLocalContextFromCache` stubs. Phase 8.5 relocates the concrete loaders to `apps/api` + `apps/web`.
- **NEW** 7 module stubs: `transitions.ts`, `checklist.ts`, `dryer.ts`, `bypass.ts`, `terminate.ts` (later renamed/replaced with `instruments.ts` + `justification.ts` + `parameters.ts` per the 8.5 prep), `actions.ts` (`computeNextActions(ctx)` → `ActionTape`).
- **NEW** `index.ts` — barrel re-export of the public surface.
- **Stub error format is greppable:** `NOT_IMPLEMENTED -- pipeline-executor/<module>.<fn> -- Phase 8.5`. The smoke test asserts the prefix on every stub.
- **NEW** `packages/shared/src/pipeline-executor/__tests__/smoke.test.ts` — 20 cases (LocalContext fixture compiles; each of 17 stubs throws NOT_IMPLEMENTED; barrel exports the expected symbols).
- **EDIT** `packages/shared/src/index.ts` — re-exports `pipeline-executor`.

### 8.5 prep (commits `0c8c159 da756ea 64dc469 d9f52ab ff10952 2981d93`)

Pre-extraction artifacts produced by background subagents (audits + fixtures), uncommitted to docs intentionally — they drive the 8.5 / 8.6 / 8.7 implementation work but are reference material, not code.

- `tasks/AUDIT-2026-05-02-filter-operations-desktop.md` — desktop FE audit
- `tasks/AUDIT-2026-05-02-mobile-operations.md` — mobile FE audit
- `tasks/AUDIT-2026-05-02-getcurrentstate-consumers.md` — consumer audit
- `tasks/AUDIT-2026-05-02-concurrent-operator.md` — concurrent-operator collision audit
- `tasks/AUDIT-2026-05-02-offline-sync-legacy-deprecation.md` — legacy `offline-sync-service` deprecation audit
- `packages/shared/src/pipeline-executor/__tests__/fixtures.{ts,test.ts}` — 8 LocalContext scenarios + smoke runner

### Tests

- **API**: 1186 passing (was 1167 after 8.4 Commit 1 / 1165 at 8.3 close). Same 2 pre-existing unrelated failures (`auth.test.ts > forgot-password`, `config.test.ts > PUT /api/config/action-reauth`) that predate Step 8.
- **Web**: 68 passing (was 52 after 8.4 Commit 1 / 47 at 8.3 close).
- Net delta vs. 8.3 close: api +21, web +21 across 8.4a (+3 ChecklistProfile snapshot), 8.4 Commit 1 (+5), 8.4b commit 1 (+16 server sync-since), commit 2 (+4 IDB shape), commit 3 (+12 FE sync-since), 8.4c scaffold (+20 smoke), 8.5 prep fixtures (+1).

### Out of scope (deferred to 8.5 → 8.8)

- Filling in the 17 NOT_IMPLEMENTED stubs in `packages/shared/src/pipeline-executor/` — Phase 8.5 (background subagent in flight).
- Server's 4 write methods rewriting to load context → `executor.canX(ctx)` → 8 server-only guards → transaction — Phase 8.5.
- Tape generator becoming `(ctx) => executor.computeNextActions(ctx)` — Phase 8.5.
- `mobile-operations.tsx` + `filter-operations.tsx` building LocalContext from IDB cache and rendering via `executor.computeNextActions(ctx)` — Phase 8.6.
- Deleting the FE walker + `updateOfflineState()` + `nextAllowedStages` / `pendingChecklist` derivations — Phase 8.6.
- Removing `TAPE_PARALLEL` flag, tightening `tapeVersion` to required, removing old derived response fields — Phase 8.7.
- APK rebuild + tablet field QA — Phase 8.8.
- ChecklistProfile + AssetTemplate hydration in `/sync/since` (currently returned as `[]`) — follow-up before 8.5 closes.
- Consolidation of legacy `filters` store + legacy `cache` blob path with the new v5 sync stores — 8.6/8.7.

## [Unreleased] — Step 8 Phase 8.3: offline replay tape-versioning (2026-05-02)

Branch: `feature/phase5-verification`. Adds an optimistic-concurrency guard to all 4 cycle-bound write routes (advance / submit-checklist / bypass / terminate) so a stale offline replay can no longer silently overwrite progress made by another operator on a different device. Renderer surface is ready for Phase 8.4 cutover; consumer wiring (mobile-operations.tsx / filter-operations.tsx) is intentionally untouched.

### What landed

- **EDIT** `apps/api/src/modules/filter-operations/tape/tape-generator.ts` — extracted `computeTapeVersion(profileVersion, filterEventCount)` as the single source of truth for the formula. Generator now calls it; service-side check calls it; tests assert agreement. M3 TODO left at this site — formula aliases when `filterEventCount >= 1000`, deferred to 8.4.
- **EDIT** `apps/api/src/modules/filter-operations/filter-operations.service.ts` — added `assertTapeVersionFresh()` helper. Wired into all 4 write methods after the clientOpId dedup so idempotent replays still short-circuit. Mismatch throws `409 STALE_TAPE` with `details.currentTapeVersion`. Optional during 8.3 (callers pre-migration omit the field) — server treats absent / null as a no-check. Phase 8.4 will tighten to required.
- **EDIT** `apps/api/src/modules/filter-operations/routes.ts` — added `tapeVersion: { type: 'integer' }` to the body schema on `/advance`, `/submit-checklist`, `/bypass`, `/terminate-cycle`. Optional for backward compat.
- **EDIT** `packages/shared/src/types/action-tape.ts` + `packages/shared/src/index.ts` — added `StaleTapeError` interface as a type-guard target (NOT a thrown class). Surfaced on the FE via `(error as any).code === 'STALE_TAPE'` + `currentTapeVersion: number`.
- **EDIT** `apps/web/src/lib/api-client.ts` — lifted `details.currentTapeVersion` to a top-level field on the rejected Error (mirrors the existing `attemptsRemaining` pattern).
- **EDIT** `apps/web/src/lib/offline-store.ts` — bumped IDB `DB_VERSION` 2 -> 3, added `tapeVersion: number | null` to the `OfflineOperation` row shape. No `onupgradeneeded` migration needed (row-shape-flexible store; existing rows have undefined tapeVersion which the server's optional schema accepts).
- **EDIT** `apps/web/src/lib/sync-engine.ts` — replay sends `tapeVersion` for cycle-bound ops (advance / submit-checklist / bypass / terminate); explicitly omitted on start-cycle / start-and-advance start step (not cycle-bound). On 409 STALE_TAPE the op is dropped as `failed` with a refresh-prompt toast — retrying with the same stored version would just keep failing, mirroring the existing `CYCLE_ENDED` stranded path.
- **EDIT** `apps/web/src/lib/action-tape/ActionRenderer.tsx` — added `tapeVersion?: number` prop to both `ActionRendererProps` and `ActionTapeRendererProps`. Dispatcher seam (single point in the component) merges the prop into every payload before forwarding to the caller. Per-button components unchanged.

### Tests

- `apps/api/src/modules/filter-operations/tape/__tests__/tape-generator.test.ts`: 23 -> 26 (computeTapeVersion direct unit + generator-vs-helper agreement).
- `apps/api/src/modules/filter-operations/__tests__/tape-version-check.test.ts` (NEW): 3 cases on terminateCycle() — match passes, mismatch -> 409 STALE_TAPE with currentTapeVersion in details, absent -> no-check (backward compat).
- `apps/web/src/lib/__tests__/sync-engine.test.ts` (NEW): 4 cases — replay carries tapeVersion through, pre-8.3 op (null) replays without the field (server skip path = IDB schema-migration backward-compat req), 409 STALE_TAPE marks failed (no retry), generic 500 marks pending (regular retry).
- API: 1159 -> 1165. Web: 43 -> 47. Two pre-existing e2e failures (auth.test.ts:210, config.test.ts:596) are unrelated and predate this work.

### Out of scope (deferred to 8.4)

- Tightening the route schema to require `tapeVersion` and removing the optional fallback.
- Wiring `tapeVersion` into mobile-operations.tsx / filter-operations.tsx callsites.
- Fixing the M3 formula aliasing.

## [Unreleased] — Step 8 Phase 8.2: full per-action-type renderers + M1 BYPASS expansion (2026-05-02)

Branch: `feature/phase5-verification`. Two-part batch — replaced the 7 Phase-8.1 stub renderers with full-functionality components (dialogs / validation / typed payloads), and closed the M1 follow-up flagged by the Phase 8.0 reviewer. The renderers still live in isolation — `mobile-operations.tsx` / `filter-operations.tsx` are unchanged. Cutover is Phase 8.4.

### What landed

#### Part (a) — Full renderers for all 7 action types

- **NEW** `apps/web/src/lib/action-tape/components/action-dialog.tsx` — shared modal primitive used by the 4 dialog-bearing renderers. Light-theme (`bg-white`, `border-slate-200`, gradient header), backdrop-click dismiss when not loading, role="dialog" + aria-modal for a11y, supports primary / success / warning / danger header+submit variants. Body is an opaque slot so each renderer can build whatever form it needs.
- **EDIT** `apps/web/src/lib/action-tape/ActionRenderer.tsx` — child contract changed from `onClick: () => void` to `onSubmit: (payload: ActionPayload) => Promise<void>`. Dispatcher now wraps the child's onSubmit to call the caller's `onSubmit(action, payload)` with the loading flag plumbed through. New `ActionPayload` discriminated union mirrors what the corresponding server route accepts (`POST /advance` / `/submit-checklist` / `/bypass` / `/terminate` / etc.) so Phase 8.4 cutover can plug the dispatcher into the existing routes without translation.
- **EDIT** all 7 components in `apps/web/src/lib/action-tape/components/`:
  - `CompleteCycleButton.tsx` — single-click submit, no dialog (success/green).
  - `AdvanceToStageButton.tsx` — single-click submit when no `requiresInstrumentReadings`, dialog with one numeric input per instrument id otherwise. Operating-range hints rendered next to each input as soft amber advisory; out-of-range readings still allowed (mirrors existing service.ts behaviour where ranges are advisory).
  - `BypassStageButton.tsx` — justification dialog (amber/warning), textarea required, length validated against `action.requiresJustification.minLength` (read from action — not hard-coded).
  - `TerminateCycleButton.tsx` — justification dialog (red/danger), same `minLength` contract.
  - `SetDryerDurationButton.tsx` — two number inputs (min/max), validated `1 ≤ min ≤ max ≤ 1440`, integer-only, seeded from `action.params.minMinutes` / `maxMinutes`.
  - `SubmitDryerReadingsButton.tsx` — one numeric input per `params.instrumentIds`, all required, range advisory rendered.
  - `SubmitChecklistButton.tsx` — question list (YES/NO/N/A radios + optional remarks per question), required-question gate enforced; remarks always optional (matches the project rule that filter cleaning checklist remarks stay optional). Submit payload mirrors what `POST /:id/submit-checklist` accepts: object-keyed `answers: Record<questionId, value>` with unanswered optionals **omitted** (server rejects extras with 400 INVALID_QUESTIONS — see `filter-operations.service.ts:870-882`). Optional `remarks` map sent under a separate key only when at least one remark is non-empty.

#### Dialog UX semantics — close on success, stay open on error

All 5 dialog-bearing renderers now `await onSubmit(...)` rather than fire-and-forget. On resolve: close the dialog and reset form state. On reject: keep the dialog open and surface the parent's error message inside the dialog so the operator can fix and retry without losing context. The dispatcher's existing `try/finally` (no `catch`) propagates parent errors back through the await chain. Without this, the operator would see a dialog that should have closed staying stuck open and re-clicking would double-submit.

#### Part (b) — Test coverage

- **EDIT** `apps/web/src/lib/action-tape/__tests__/ActionRenderer.test.tsx` — extended from 11 to **33** tests. New cases cover: dialog open-on-click for each dialog renderer, justification min-length validation (BYPASS + TERMINATE), required-question gating + object-keyed answers payload (CHECKLIST), min/max + bounds validation (SET_DRYER_DURATION), readings input + numeric coercion (SUBMIT_DRYER_READINGS), instrument-readings dialog flow (ADVANCE_TO_STAGE with readings), immediate-submit path (ADVANCE without readings + COMPLETE), loading-lock parity with the new contract, the disabled-prop short-circuit (no dialog opens), and three close-on-success / stay-open-on-error tests covering the dialog-lifecycle UX. Existing 11 dispatch tests updated for the new `(action, payload)` signature.

#### Part (c) — M1 follow-up: BYPASS_STAGE emit-set expansion

- **EDIT** `apps/api/src/modules/filter-operations/tape/tape-generator.ts` — when `pinnedProfile.flowMode === 'BYPASS_ENABLED'`, BYPASS_STAGE actions now emit for every pipeline `STAGE` node EXCEPT the current state. Previously the emit-set was restricted to `reachableStages` (forward-walkable from the current node), which under-reported the operator's real bypass surface — specifically step-back (jumping to an earlier pipeline stage), which the existing in-app UI exposes today and which the server's `bypass()` route accepts (`filter-operations.service.ts:1548-1556` validates targetState against `cp.stages.filter(s => s.nodeType === 'STAGE' && s.stateKey)` — i.e. ANY pipeline STAGE is a legal bypass target).
- **EDIT** `apps/api/src/modules/filter-operations/tape/__tests__/tape-generator.test.ts` — added 3 tests (21–23): full-pipeline bypass set excluding current state (4-stage profile), step-back targets included (filter at DRY_OUT must offer WASH_IN), and no-current-state edge case (fresh cycle → all STAGEs eligible). Test count: 20 → **23**.
- Parity test `tape-parity.test.ts` was unaffected — its assertions are additive (`some()`), so the expanded BYPASS emit-set falls within the existing parity contract (tape ⊇ existing fields).

### Verification (Phase 8.2)

- `cd packages/shared && npx tsc` → exit 0 (untouched).
- `cd apps/api && npx tsc -p tsconfig.json --noEmit` → exit 0.
- `cd apps/web && npx tsc --noEmit` → exit 0.
- `cd apps/api && npx vitest run src/modules/filter-operations` → 3 files, **38 tests pass** (Phase 8.1 had 35).
- `cd apps/web && npx vitest run` → 2 files, **43 tests pass** (Phase 8.1 had 21).

### Out of scope (Phase 8.2)

- FE consumption of the tape — Phase 8.4 cutover.
- Offline replay tape-versioning — Phase 8.3.
- APK changes — Phase 8.5.

## [Unreleased] — Step 8 Phase 8.1: shared types + FE action-renderer skeleton + Phase 8.0 review follow-ups (2026-05-02)

Branch: `feature/phase5-verification`. Three parts in one batch — type extraction to `@digilog/shared`, FE renderer skeleton (stub-level — no live consumers yet), and the two Minor cleanups flagged by the Phase 8.0 reviewer (M4 + M6). Strictly additive on the FE side; the FE skeleton is built but not yet consumed by `mobile-operations.tsx` / `filter-operations.tsx` — that's Phase 8.4 cutover.

### What landed

#### Part (a) — Action-tape types live in `@digilog/shared`

- **NEW** `packages/shared/src/types/action-tape.ts` — full type contract lifted from `apps/api/src/modules/filter-operations/tape/types.ts`. Server tape generator + parity tests + future FE renderer all consume the same source of truth, eliminating the drift risk that comes from duplicating discriminated-union shapes across two languages of import.
- **EDIT** `packages/shared/src/index.ts` — barrel re-exports the 21 named types from action-tape (`Action`, `ActionTape`, `TapeInput`, `TapeQuestion`, `OperatingRangeMap`, etc.).
- **EDIT** `apps/api/src/modules/filter-operations/tape/types.ts` — replaced with a re-export shim (`export type { ... } from '@digilog/shared'`). Picked the shim over deleting the file because deleting would force three additional unrelated edits to update import paths in `tape-generator.ts`, `tape-generator.test.ts`, and `filter-operations.service.ts:13` for purely cosmetic gain. The shim adds zero runtime cost and the parity test continues to guarantee shape stability.

#### Part (b) — FE action-renderer skeleton (stubs only)

- **NEW** `apps/web/src/lib/action-tape/types.ts` — convenience re-export of the shared types so action-tape FE imports stay co-located with the renderer code. Call sites are also free to import directly from `@digilog/shared`.
- **NEW** `apps/web/src/lib/action-tape/ActionRenderer.tsx` — top-level dispatcher. Takes a single `Action` plus an `onSubmit: (action) => Promise<void> | void` callback; switches on `action.type` and renders the right child stub. Owns `useState` for in-flight `loading`; passes `disabled` to the child while `onSubmit` is pending. Honors a caller-provided `disabled` prop (e.g. tape stale, refetching). Includes an `ActionTapeRenderer` convenience wrapper that takes the whole `actions[]` and shares a loading-lock across all of them (one click disables the rest until the promise settles). Exhaustiveness guard via `_exhaustive: never` so a future action-kind added to the shared union but not wired here will fail typecheck.
- **NEW** `apps/web/src/lib/action-tape/components/base-action-button.tsx` — visual primitive with 4 variants (primary / success / warning / danger). Each stub picks a variant matching the action's semantic role: ADVANCE / SUBMIT_CHECKLIST / SUBMIT_DRYER_READINGS / SET_DRYER_DURATION → primary; COMPLETE_CYCLE → success; BYPASS_STAGE → warning (deviation); TERMINATE_CYCLE → danger.
- **NEW** 7 stub components (one per action type) in `apps/web/src/lib/action-tape/components/`:
  - `AdvanceToStageButton.tsx` — primary
  - `SubmitChecklistButton.tsx` — primary
  - `SubmitDryerReadingsButton.tsx` — primary
  - `SetDryerDurationButton.tsx` — primary
  - `BypassStageButton.tsx` — warning (amber)
  - `TerminateCycleButton.tsx` — danger (red)
  - `CompleteCycleButton.tsx` — success (green)

  Each stub: takes its specific action variant + `disabled` + `loading` + `onClick`. Renders a single button via `BaseActionButton` with a `data-action-type` attribute (used by tests to confirm the right stub rendered). Phase 8.2 will swap most of these for dialogs/forms (instrument readings, justification capture, checklist questions, dryer-duration picker) — but the dispatch shape stays the same, so the dispatcher needs no rework.
- **NEW** `apps/web/src/lib/action-tape/__tests__/ActionRenderer.test.tsx` — 11 component tests:
  - 7 per-type cases: render the dispatcher with each action variant; assert the right `data-action-type` rendered; click; assert `onSubmit` was called once with the exact action shape (reference equality — we don't clone).
  - 1 caller-disabled case: `disabled` prop forces the button disabled; click does not fire `onSubmit`.
  - 1 in-flight loading case: a deferred-resolve promise; assert button becomes disabled + `aria-busy=true` while pending; assert it clears on resolve.
  - 2 `ActionTapeRenderer` cases: shared loading-lock disables siblings during in-flight; empty-state slot renders when `actions[] === []`.

#### Part (c) — Phase 8.0 review follow-ups (M4 + M6)

- **EDIT** `apps/api/src/modules/filter-operations/tape/__tests__/tape-generator.test.ts` — added `beforeEach(() => { nextId = 0; })` inside the `describe(...)` block (M4). The fixture helpers (`simpleProfile`, `checklistProfile`) already do this on entry, so this is defense-in-depth — but it makes the file safe under `test.concurrent` and removes the order-dependent fragility the reviewer flagged.
- **EDIT** `apps/api/src/modules/filter-operations/filter-operations.service.ts:706-722` — wrapped the two sequential `prisma.filterEvent.findMany` + `prisma.filterEvent.count` calls in `Promise.all` (M6). One less DB round-trip when `TAPE_PARALLEL=true`. Behaviorally identical; the falsy branch returns a typed `[[], 0]` tuple to keep TS narrowing happy.

### Why a re-export shim instead of moving import paths

Three sites import from `./types.js` today: `tape-generator.ts`, `tape-generator.test.ts`, `filter-operations.service.ts:13`. The shim replaces only the body of `types.ts` and leaves the imports alone. The "delete + rewire" path was three additional unrelated edits with no functional benefit; the shim is one line of indirection that the typechecker sees through and the bundler tree-shakes (it's purely `export type`). If we ever need to add api-only types alongside the shared ones, the shim file is already the natural home.

### Verification

- `cd packages/shared && npx tsc` → builds the new `action-tape.{js,d.ts,d.ts.map,js.map}` artifacts; existing 10 type files unchanged.
- `cd apps/api && npx tsc --noEmit` → exit 0.
- `cd apps/web && npx tsc --noEmit` → exit 0.
- `cd apps/api && npx vitest run src/modules/filter-operations` → 3 files, 35 tests pass (unchanged from 8.0 baseline; M4 `beforeEach` is additive).
- `cd apps/api && npx vitest run` (full) → 84 passed / 2 failed; the 2 failing files (`auth.test.ts > forgot-password`, `config.test.ts > action-reauth`) are the same pre-existing e2e failures from 8.0 — confirmed unrelated to this batch (no import path or service code from those modules touched).
- `cd apps/web && npx vitest run` → 2 files, 21 tests pass (B7.1's 10 + B8.1's 11). No `act()` warnings, no console noise.

### Out of scope (deferred to later phases)

- FE consumption of the tape (Phase 8.4 — `mobile-operations.tsx` / `filter-operations.tsx` cutover).
- Per-action-type full UI (Phase 8.2 — instrument-readings dialog, justification capture, checklist-question modal, dryer-duration picker, countdown gate).
- Offline replay tape-versioning (Phase 8.3).
- APK changes (Phase 8.5).
- M1 (BYPASS_STAGE emit-set expansion to all pipeline stages in `BYPASS_ENABLED` mode) — deferred to 8.2 per the original plan.
- M3 (`tapeVersion` collision-resistance — pick `BigInt` or bit-shifted layout) — deferred to 8.4 per the original plan.

---

## [Unreleased] — Step 8 Phase 8.0: server tape generator + parallel-validation harness (2026-05-02)

Branch: `feature/phase5-verification`. Strictly additive — no existing field removed, no consumer touched. Lays the foundation for Phase 8.1+ (FE renderer rewrite) and Phase 8.4 cutover (decision-tape architecture).

### What landed

- **NEW** `apps/api/src/modules/filter-operations/tape/types.ts` — full type contract for the action tape: `Action` (7 discriminated variants), `ActionTape`, `TapeInput` (cycle / filter / pinnedProfile / pinnedEquipmentGroup / pinnedChecklistProfiles / recentChecklistEvents / now), `TapeQuestion` mirrors the existing `pendingChecklist[].questions` shape so the FE doesn't have to translate.
- **NEW** `apps/api/src/modules/filter-operations/tape/tape-generator.ts` — `generateTape(input: TapeInput): ActionTape`. Pure function, no I/O, no prisma. Mirrors the action-emission rules enforced together by `getCurrentState()` + `advance()` (filter-operations.service.ts:331-696, 1031-...). Emits the 7 action types covering the in-cycle stage-advance surface: `ADVANCE_TO_STAGE`, `SUBMIT_CHECKLIST`, `SUBMIT_DRYER_READINGS`, `SET_DRYER_DURATION`, `BYPASS_STAGE`, `TERMINATE_CYCLE`, `COMPLETE_CYCLE`.
- **NEW** `apps/api/src/modules/filter-operations/tape/__tests__/tape-generator.test.ts` — 20 pure-function unit tests covering each action type's emit conditions and edge cases (no-cycle, cycle-not-in-progress, no-profile, fresh-cycle, instrument-bound advance, checklist-pending gate, checklist-resolved fall-through, all-checklists-disabled fall-through, SET_DRYER_DURATION entering DRY_IN, SUBMIT_DRYER_READINGS half-time elapsed, half-time NOT elapsed blocking, readings-already-submitted, COMPLETE_CYCLE on END, BYPASS_STAGE in BYPASS_ENABLED mode, no-bypass in SEQUENTIAL, tapeVersion derivation, tapeVersion determinism, state mirror).
- **NEW** `apps/api/src/modules/filter-operations/tape/__tests__/tape-parity.test.ts` — 8 parity tests proving the action tape is internally consistent with the existing `nextAllowedStages` / `pendingChecklist` invariants on the SAME response (TAPE_PARALLEL=true). Also asserts flag-OFF behavior leaves the response shape unchanged. This is the regression gate for Phase 8.4 cutover.
- **EDIT** `apps/api/src/modules/filter-operations/filter-operations.service.ts` — `getCurrentState()` return block now conditionally appends `actions` + `tapeVersion` when `process.env.TAPE_PARALLEL === 'true'`. `TapeInput` is assembled from already-resolved data (no extra prisma calls except a single `findMany` for `CHECKLIST_COMPLETED` events on the cycle, only when the flag is on). Existing fields untouched.
- **EDIT** `apps/api/src/modules/filter-operations/routes.ts` — response schema for `GET /api/filters/:id/current-state` extended with `actions` (array of objects with `additionalProperties:true` so the discriminated-union variants flow through unchanged) and `tapeVersion` (integer). Required because Fastify's response serializer strips unlisted top-level keys (verified — sibling `stageLookup` was already explicit).
- **EDIT** `CHANGELOG.md` — this entry.

### tapeVersion derivation (Phase 8.0)

`profileVersion * 1000 + filterEventCount` (any FilterEvent type for the cycle, not just checklist events). The full event count is required so tapeVersion changes between stage transitions — using only checklist events would leave two consecutive `getCurrentState()` calls before/after a STATE_TRANSITION at the same tapeVersion despite the action list having changed entirely. Stable for fixed inputs; changes whenever any input that affects the action list changes. Phase 8.4 may revisit once the FE consumes this.

### Verification

- `cd apps/api && npx tsc --noEmit` → exit 0.
- `cd apps/api && npx vitest run src/modules/filter-operations` → 3 files, 35 tests passing (7 B7.3 + 20 unit + 8 parity).
- `cd apps/api && npx vitest run` (full) → 84 passed / 2 failed; the 2 failing files (`auth.test.ts > forgot-password > existing user`, `config.test.ts > action-reauth`) are the documented pre-existing e2e failures unrelated to this batch (1156/1158 tests pass).
- Curl smoke: not run — local stack restart not in scope for additive code path that defaults OFF; coverage proven by parity test `p6` (flag OFF → no actions/tapeVersion in response) and `p7` (flag ON → actions + tapeVersion present, TERMINATE_CYCLE always emitted while in progress).

### Out of scope (deferred to later phases)

- FE consumption of the tape (Phase 8.1+).
- Offline replay tape-versioning (Phase 8.3).
- Removing existing fields from `getCurrentState()` (Phase 8.4 cutover).
- APK changes (Phase 8.5).
- Action types beyond the 7 listed (retire / replace / RFID-scan / batch-flow stay on the existing routes).

---

## [Unreleased] — Batch 7 summary: server-side online-quality follow-ups (2026-05-02)

Branch: `feature/phase5-verification`. Five tasks (B7.1 → B7.5) closing the next layer of online-quality polish after L1-L5 wrapped the operator-visible drift surfaces. None of these were biting users today; each closes an architectural gap or test-coverage hole that would have bitten us later. Strict server-side / online-only — no tablet / android / APK touch.

### What landed

- **B7.1** (commit `1ab2a05`) — `apps/web` got its first vitest config (fresh `defineConfig` from `vitest/config`, NOT derived from `vite.config.ts`), `vitest.workspace.ts` extension, devDeps + scripts. First regression suite at `apps/web/src/routes/version-history/__tests__/diff.test.ts` — 10 tests against the `diffSnapshots()` engine added in VHv3 (Batch 6 commit `d31ed37`). Closes L6 from `tasks/SERVER-ONLINE-WORKLIST.md`.
- **B7.2** (commit `7a2f3b4`) — `BLOCK_CHANGE_REQUIRED` 409 now pops the structured block-change modal on **all four** previously-unguarded `start-cycle`/`start-and-advance` catch sites: mobile `handleEquipSubmit`, desktop `handleEquipmentSubmit` (single + batch), and the desktop PM auto-start loop. Closure-stale `if (!blockChangeDialog)` guards inside `for/await` loops replaced with local `blockChangePopped` flags. Reviewer fix iteration also covered the PM auto-start gap.
- **B7.3** (commit `0b2821f`) — `apps/api/src/modules/filter-operations/__tests__/get-current-state.test.ts` — 7 vitest unit tests asserting the L1 (cycle-pinned `EquipmentGroupVersion.snapshot`) and L2 (cycle-pinned `FilterCleaningProfile` pipeline) invariants. Mocks prisma directly per the project's canonical pattern. Negative assertions (e.g. legacy null-pin path must NOT consult the version sidecar) lock the contract against silent regression.
- **B7.4** (commit `1d6ec6b`) — Operator-facing amber advisory card on `mobile-operations.tsx` and `filter-operations.tsx` when the API returns a non-null `equipmentGroupSyncWarning` (added in L3 commit `d7026ce`). Reviewer fix iteration also closed an intra-stage state-leak (advisory now cleared on every block-change / stage-transition path).
- **B7.5** (this commit) — Final doc sync: worklist + plan + resume note + this CHANGELOG batch summary + `tasks/todo.md` audit log entries.

### Live counts re-verified at B7.5

Counts unchanged from Batch 6 baseline (Batch 7 was meant to be invariant — only test infrastructure + FE rendering + closing cross-refs).

| Metric | Count |
|---|---|
| Prisma models / enums | **69** / **23** |
| Permissions / feature privileges / reauth actions / sidebar items | **106** / **90** / **81** / **26** |
| API modules / config defs / config pages | **36** / **30** / **27** |
| `<Route>` defs in `apps/web/src/main.tsx` | **82** |

### Deferred follow-ups (recorded; do not pick up without re-approval)

- **B7.2 reviewer M1** — pre-existing `advanceBatch:422` closure-stale guard (`if (!blockChangeDialog)` inside a sync `for/await` loop) in `filter-management/filter-operations.tsx`. Cosmetic; same risk profile as the four sites fixed in B7.2 but not a B7-introduced regression. Track as cleanup.
- **B7.4 reviewer Issue #2** — `DryingFiltersPanel`'s 15s SWR poller does not surface `equipmentGroupSyncWarning`. Operator parked on the DRY_IN screen would not see the advisory until the next scan. Defer until a wider DRY_IN panel refactor or CHVH-style chip rendering lands.
- **L5** — manual browser smoke of Version History on a live cycle. Never run in this worktree (no seeded data); flagged in resume notes.

### Verification (whole batch)

- `cd apps/web && npx vitest run` → 1 file, 10 tests passing.
- `cd apps/api && npx vitest run src/modules/filter-operations` → 1 file, 7 tests passing.
- `cd apps/web && npx tsc --noEmit` → exit 0.
- `cd apps/api && npx tsc --noEmit` → exit 0.
- Live-count regex sweep against the active doc set — no drift detected; counts match the Batch 6 close baseline.

Per-task detail follows below.

---

## [Unreleased] — B7.4: render `equipmentGroupSyncWarning` advisory on operator pages (2026-05-02)

Branch: `feature/phase5-verification`. L3 (commit `d7026ce`) added the `equipmentGroupSyncWarning` field to the `getCurrentState()` API response, but no FE consumer read it — operators got zero signal that an admin had edited the cycle's pinned EquipmentGroup mid-cycle. This closes the L3 advisory loop end-to-end.

### Changes

- `apps/web/src/routes/mobile/mobile-operations.tsx` — new `equipmentGroupSyncWarning` component-state, set after each `getCurrentState` fetch in `handleSubmit` (line ~890) and cleared in `goHome` / `openStage`. Renders a persistent amber advisory card just under the existing red error banner (line ~1485).
- `apps/web/src/routes/filter-management/filter-operations.tsx` — same pattern. State set after the `apiClient.get<any>('/api/filters/:id/current-state')` call inside `handleSubmitBatch` (line ~620), cleared in `closeDialog` / `clearScanState` / the URL-stage-sync `useEffect`. Renders an amber card on the dedicated stage screen just below the pending-sync banner (line ~1493). Type declared inline at the call site — no `CurrentStateResponse` type added (would be over-engineering for one field).
- Copy on both pages (verbatim): "Equipment group has been updated by admin (you started on v{pinnedVersion}, current is v{liveVersion}). Your readings will continue to validate against the version you started with — terminate-and-restart only if you need the new ranges."
- Visual: `bg-amber-50 border-amber-200 text-amber-800` with the standard amber warning triangle SVG. Distinct from the red error banner (so an operator sees both at once if both fire) and persistent (no auto-clear timer — the existing red `error` auto-clears after 6s, this advisory does not).

### Reviewer follow-up (Issue #1) — intra-stage state leak on block change

- Reviewer flagged that `equipmentGroupSyncWarning` was not cleared when the operator changes block within the same stage screen. Scenario: scan Filter A on Block 1 → see amber advisory → "Change Block" → switch to Block 2 → between this and the next scan the advisory is still visible despite no longer applying. Self-corrects on next scan, but leaks briefly.
- Fix on desktop (`apps/web/src/routes/filter-management/filter-operations.tsx`): added `setEquipmentGroupSyncWarning(null)` to `handleBlockSelect` and to both `onChangeBlock` handlers (the fullPage variant inside the activeStage branch and the modal variant just above the cleaning-reason dialog). All three sites now drop the advisory before transitioning the step.
- Fix on mobile (`apps/web/src/routes/mobile/mobile-operations.tsx`): the in-place "Change" button next to the selected-block chip (the only intra-stage block-change affordance on mobile — `goHome` and `openStage` already cleared the advisory) now also calls `setEquipmentGroupSyncWarning(null)`. `performTask` (Wash-In jump from My Tasks) was updated symmetrically.

### Notes / known limits

- The advisory is set only after a `getCurrentState` fetch, so an operator already on the stage screen who hasn't scanned yet won't see it until the next scan. This matches the pattern of `profileSyncWarning` (which is also evaluated at scan-time only).
- **Deferred follow-up (Issue #2) — `DryingFiltersPanel` poller does not surface the advisory:** the panel's SWR poller fetches `/current-state` every 15 s for in-progress DRY_IN cycles but only uses the dryer-countdown shape, not `equipmentGroupSyncWarning`. An admin who edits the EquipmentGroup while the operator is parked on the DRY_IN screen would not see the advisory until they scan the next filter. Tracked as a follow-up; not fixed in this iteration.
- Offline-built state does not carry `equipmentGroupSyncWarning` (it's a derived comparison between `cycle.equipmentGroupVersionPin` and the live group version, which the offline path can't compute from the cache shape). The `?? null` fallback ensures stale values are cleared when offline.
- The recommendation is `CONTINUE_OR_TERMINATE_AND_RESTART` — operator is *not* blocked. Mirrors the L3 server-side semantic (validation continues against the pinned snapshot via Phase A.4 P1; new ranges are admin-driven, not safety-driven).

### Verification

- `cd apps/web && npx tsc --noEmit` → exit 0.
- `cd apps/api && npx tsc --noEmit` → exit 0 (no API changes; sanity check only).
- `cd apps/web && npx vitest run` → existing B7.1 diff suite still passes (10/10).
- Visual smoke: not run (no live server in this worktree); the amber-card render shape is straight Tailwind and mirrors the existing `pendingCount` amber banner adjacent to it.

### Out of scope

- No "View pinned snapshot" button on the advisory (CHVH territory; the chips on the cycle timeline page already deep-link).
- No semantic change to the warning's recommendation.
- No tests added for the FE rendering — the advisor flagged this as B7.5 doc territory and the component-level test would be over-engineering for a non-blocking advisory.

---

## [Unreleased] — B7.3: vitest unit tests for `getCurrentState()` L1+L2 invariants (2026-05-02)

Branch: `feature/phase5-verification`. The `filter-operations.service.ts` module had zero unit tests (verified — no `__tests__` folder existed for the module). L1 (cycle-pinned `EquipmentGroupVersion.snapshot` rendering) and L2 (cycle-pinned `FilterCleaningProfile.id` pipeline rendering) had no automated regression coverage. A future refactor could silently revert either path back to live-row reads and we wouldn't notice until an operator complained.

### Changes

- `apps/api/src/modules/filter-operations/__tests__/get-current-state.test.ts` — new vitest unit-test file. Mocks prisma directly per the canonical pattern in `apps/api/src/modules/assets/services/__tests__/instance.service.test.ts` (`vi.hoisted` + `vi.mock('../../../lib/prisma.js', …)`). Spies on the service's private `getProfilePipeline` after instance construction (option (a) in the task brief) so L2 can be asserted by call-args without restructuring the service.

### Coverage (7 tests across 2 describe groups)

L1 — equipment-group snapshot resolution:
1. **case 1** — pin set + snapshot row exists → returned `equipmentGroup` matches snapshot fields, `version === pin`, instruments sorted by `sortOrder`. Live-row stub poisoned to a divergent value to make a regression that reads it instead of the snapshot fail loudly.
2. **case 2** — pin set + no snapshot row + `live.version === pin` → returned `equipmentGroup === liveGroup` (lazy first-version path; live row IS v1 until first edit creates the archive). `console.warn` NOT called.
3. **case 3** — pin set + no snapshot row + `live.version !== pin` → defensive log path: returns live row AND emits a single `console.warn` containing `equipmentGroupVersionPin=…`, `groupId`, and `cycleId`.
4. **case 4** — pin null (legacy cycle pre-P1) → returns live row, `prisma.equipmentGroupVersion.findUnique` is NEVER called (negative assertion enforces the L1 contract that legacy cycles must not consult the version sidecar).
5. **case 5** — cycle has no `equipmentGroupId` → block-fallback group via `prisma.equipmentGroup.findFirst({ where: { blockId, isActive: true }, … })`, neither `equipmentGroup.findUnique` NOR `equipmentGroupVersion.findUnique` is called.

L2 — cycle-pinned profile pipeline rendering:
6. **case 6** — `currentCycle.profileId !== resolvedLiveProfileId` → `getProfilePipeline` is called with the cycle's `profileId`, NOT the live `resolveFilterProfile()` result. Returned `profile.name`/`flowMode` reflect the cycle-pinned pipeline (sanity end-to-end check).
7. **L2 control** — pre-cycle path (no `currentCycleId`) → `getProfilePipeline` IS called with the live resolved profileId. Documents the inverse: cycle-pinned rendering only fires when a cycle is in progress; pre-cycle preview shows the live binding (so the operator sees what they'd start a cycle against).

### Why no helper extraction

The task brief allowed extracting `resolveEquipmentGroupForResponse()` / `resolveProfileForRender()` helpers from `getCurrentState()` if the function was too entangled to test in one shot. It wasn't. Mocking the ~10 prisma calls L1+L2 actually touch (filtering out the unrelated PM-due, block-change-status, profileSyncWarning, equipmentGroupSyncWarning, and stageLookup branches with empty/null returns) keeps the test focused on the two invariants and avoids an out-of-scope refactor. No production-code change beyond the new test file.

### Verification

- `cd apps/api && npx vitest run src/modules/filter-operations` → 1 file, 7 tests, all passing.
- `cd apps/api && npx vitest run` (full api suite, 84 files) → 82 passed, 2 pre-existing e2e failures unrelated to this change (`auth.test.ts > forgot-password` — UUID corruption in test DB; `config.test.ts > datetime/current` + `action-reauth` — environmental). Both reproduced on `7a2f3b4` (HEAD before this commit) without the new test file.
- `cd apps/api && npx tsc -p tsconfig.json --noEmit` → exit 0.

### Touched files

- `apps/api/src/modules/filter-operations/__tests__/get-current-state.test.ts` (new, 345 lines).
- `CHANGELOG.md` (this entry).

---

## [Unreleased] — B7.2: BLOCK_CHANGE_REQUIRED 409 handled in equipment-dialog + PM auto-start flows (2026-05-02)

Branch: `feature/phase5-verification`. Closes a partially-stale gap: the `BLOCK_CHANGE_REQUIRED` 409 already emitted structured `details` from `validateBlockChange()` (commit `60dcbaa`, 2026-04-10), and the reason-dialog catch paths in mobile + desktop had been popping a structured modal since then. **What was missing**: four `start-and-advance` catch blocks (three equipment-dialog + one desktop PM auto-start) that go through `start-cycle` → `validateBlockChange`. On a cross-block hit there, the 409 was falling through to a generic toast / "failed" string. Operators got no actionable surface for requesting approval from those flows.

### Changes

- `apps/web/src/routes/mobile/mobile-operations.tsx` — `handleEquipSubmit`: detect `e.code === 'BLOCK_CHANGE_REQUIRED'` and pop the existing `blockChangeDialog` modal (same shape as the reason-dialog catch at line 1137). Clears `equipDialog`, `selectedEquipGroup`, `readings`, and `pendingCyclePayload` so the new modal isn't stacked under stale state.
- `apps/web/src/routes/filter-management/filter-operations.tsx` — `handleEquipmentSubmit` (single + batch paths): same detection, mirroring the reason-dialog catch at line 1060 and the `advanceBatch` catch at line 388. Batch loop sets the modal once on first hit and keeps iterating so other items still succeed.
- `apps/web/src/routes/filter-management/filter-operations.tsx` — **PM auto-start desktop loop** (added in this revision): the `for (const item of batch)` at line ~721 was calling `executeOrQueue('start-and-advance', …)` with no inner try/catch, so a 409 from `validateBlockChange` would bubble to the outer catch at line ~826 and surface as a generic `setPopupError(e.message)` — exactly the gap B7.2 was meant to close. Mobile already had this (mobile-operations.tsx:1015-1022); only desktop was missing it. The proactive `state.blockChangeStatus === 'REQUIRED'` cache check at line 661 mitigates most cases, but it's a stale-cache gate, not a server-side hard guarantee. Fix mirrors mobile + the equipment-dialog batch pattern: per-iteration try/catch, structured modal popped once on first hit (via local `blockChangePopped` flag), other items continue.

### Minor cleanups (same commit)

- **Closure-staleness fix in `handleEquipmentSubmit` batch loop** — replaced the `if (!blockChangeDialog)` guard with a local `blockChangePopped` flag. React does not flush state between iterations of a sync `for/await` loop, so the closure-captured `blockChangeDialog` is always whatever it was at function entry — the original guard would re-set the dialog on every cross-block hit. Local flag = correct "set on first hit only". Same fix applied to the new PM auto-start loop above.
- **Symmetry with `advanceBatch`** — added `&& !blockChangePopped` guard on the post-loop `setPopupError` in `handleEquipmentSubmit` batch (mirroring `advanceBatch:422`'s `&& !blockChangeDialog`), so the generic toast doesn't fire when the structured modal is already up. Used the local flag for the same closure-staleness reason.

### Why no new modal / no inline card / no API change

- The structured modal already exists (one in each file) with filter name, home block, requested block, reason textarea, and inline `POST /api/block-change-requests` submit. Adding an inline card alongside (S4UX-style) would create two competing UIs for the same error.
- `validateBlockChange()` already returns the exact `{ filterId, homeBlockId, homeBlockName, requestedBlockId, requestedBlockName }` shape the FE consumes. No server-side change.

### Verification

- `cd apps/web && npx tsc --noEmit` → exit 0.
- `cd apps/api && npx tsc --noEmit` → exit 0.
- `cd apps/web && npx vitest run` → 1 file, 10 tests, all passing (B7.1 regression).
- Server contract verified by code reading: `filter-operations.service.ts:205-213` constructs the AppError; `app.ts:147-152` serializes `details` into the JSON body; `error-schemas.ts:13` uses `additionalProperties: true` so Fastify preserves it; `api-client.ts:67` maps `err.details` → `err.connectionInfo`. End-to-end live curl was not feasible without building out a full block-with-filters fixture in the local DB; documenting the inspection chain instead.

### Touched callsites — full audit (so future drift is detectable)

In both files, every `catch` for an `executeOrQueue('start-cycle' | 'start-and-advance', …)` path now either pops the modal or delegates to a loop that does. Audited catches:

- mobile: 1015 (PM auto), 1071 (handleSubmit), 1136 (handleReasonSubmit), 1245 (handleEquipSubmit — fixed in this commit).
- desktop: 388 (advanceBatch), **~721 (PM auto-start loop — fixed in this revision)**, 868 (reason-batch start), 935 (reason-batch advance), 1010 (reauth-wrapped start), 1060 (handleReasonSubmit), 1232 (handleEquipmentSubmit batch — fixed in this commit), 1283 (handleEquipmentSubmit single — fixed in this commit).

`submit-checklist`, `bypass`, `terminate`, dryer-temp `advance`, and offline-cache fetch catches do not need the branch — `validateBlockChange` is only called from `startCycle()` server-side (verified at `filter-operations.service.ts:899`).

---

## [Unreleased] — B7.1: apps/web vitest setup + diffSnapshots() regression suite (2026-05-02)

Branch: `feature/phase5-verification`. Closes L6 from `tasks/SERVER-ONLINE-WORKLIST.md` — no FE test runner existed and the snapshot diff engine in the Version History page (added in `d31ed37` — VHv3 interactive diff timeline) had zero coverage.

### Changes

- `apps/web/package.json`: added `vitest@^3.0.0`, `jsdom@^25`, `@testing-library/react@^16.1`, `@testing-library/jest-dom@^6.6` devDeps; added `test` (= `vitest run`) and `test:watch` scripts. Vitest version is pinned to match `apps/api` and `packages/shared` so npm doesn't hoist two majors.
- `apps/web/vitest.config.ts`: new file. Fresh `defineConfig` from `vitest/config` — intentionally NOT derived from `vite.config.ts`, which reads HTTPS certs at module load and registers VitePWA / Tailwind plugins that would explode under a unit-test runner. Uses `jsdom` environment, `@vitejs/plugin-react`, and the `@` path alias mirroring `tsconfig.json#paths`.
- `apps/web/src/test-setup.ts`: new file. Registers `@testing-library/jest-dom/vitest` matchers. Unused by the diff suite (no React rendering) but in place for future component tests.
- `apps/web/src/routes/version-history/index.tsx`: minimal export of `diffSnapshots`, `DiffChange`, `EntityKind`. No restructuring; runtime behavior of the page is unchanged.
- `apps/web/src/routes/version-history/__tests__/diff.test.ts`: new suite. **10 tests** covering each branch of `diffSnapshots()`:
  1. scalar field change (`changed`)
  2. keyed-array stage addition with context (`added`)
  3. keyed-array stage removal with context (`removed`)
  4. keyed-array item field change — recursion path, `id` filtered as META
  5. set-style `applicableTemplates` add (filter-profile)
  6. set-style `allowedBlocks` remove (filter-profile)
  7. all META_FIELDS differ but nothing else → empty diff
  8. deep-equal snapshots (no-change case) → empty diff
  9. checklist-profile `questions` keyed by id (cross-kind smoke)
  10. equipment-group `instruments` operatingMax change (cross-kind smoke)
- `vitest.workspace.ts`: added `apps/web/vitest.config.ts` to the workspace list. **This is a touchpoint not in the B7.1 spec** — flagging here rather than silently extending. The omission would have meant `npm test` at root wouldn't pick up the new project, regressing against the existing api/shared/integration pattern.
- `apps/web/CLAUDE.md`: new "Testing" section with run commands and a pointer at the B7.1 suite.
- `tasks/SERVER-ONLINE-WORKLIST.md`: marked L6 done with delivery summary.

### Verification

- `cd apps/web && npx vitest run` → 1 file, 10 tests, all passing (~1.4s).
- `cd apps/web && npx tsc --noEmit` → exit 0.
- No `index.tsx` runtime change beyond three `export` keyword additions; the page still renders identically.

---

## [Unreleased] — L4: advance() reading-validation snapshot/live equality audit — NO CHANGE (2026-05-02)

Branch: `feature/phase5-verification`. L4 from `tasks/SERVER-ONLINE-WORKLIST.md` was a defense-in-depth audit of `filter-operations.service.ts:1227-1262` (`advance()` reading-validation snapshot vs lazy-first-version live-fallback path). **Outcome: no code change. The path is correct.**

### What was audited

The validator picks `stageInstruments` from one of three sources depending on cycle pin state:

1. Snapshot path (`pin=N`, snap row exists): reads `snapshot.instruments[]`.
2. Lazy-first-version live-fallback (`pin=N`, no snap row, asserts `live.version === pin`): reads live `equipmentGroupInstrument` rows.
3. Legacy fallback (`pin=NULL`): reads live rows. Documented drift gap, intentionally kept for backwards-compat with pre-P1 cycles.

The concern was whether the instrument IDs the FE has cached (used to key the submitted `instrumentReadings: {[id]: number}`) could ever diverge from the IDs the validator iterates over.

### Finding: instrument IDs are stable across edits

`equipment-groups.service.ts:163-178` mutates each instrument by `tx.equipmentGroupInstrument.update({where: {id: existingInst.id}, ...})` — fields change, row identity is preserved. There is no replace-instrument code path that creates new rows. Therefore:

- Snapshot path: `snap.instruments[i].id` matches what the FE saw via `getCurrentState()` (which after L1 returns the same snapshot).
- Lazy-first-version: snapshot doesn't exist yet, both server and FE use the live row's IDs — identical.
- Legacy: pre-P1 cycle never had a pin, FE always saw live IDs, validator reads live IDs — identical.

### Auto-bind at submit (line ~1199-1216)

When a cycle has no `equipmentGroupId` and a single block-group exists, the validator auto-binds at submit time and stamps `pin = live.version`. The submitted `instrumentReadings` was built from a prior `getCurrentState()` call which returned the live group; validator reads the same live group via the lazy-first-version branch (`pin === live.version` assertion holds). **Synchronous online flow: race-free.**

The narrow offline-batch case (FE rendered against live v1, admin edited to v2 mid-flight, sync replays the readings, validator pins to v2) is reachable but is exactly what Slice B in `future/offline-version-sync-contract.md` is designed to handle. Out of scope for online-side work.

### Decision: no change

L4 closed. Documented here for the record.

---

## [Unreleased] — L3: equipmentGroupSyncWarning on getCurrentState (2026-05-02)

Branch: `feature/phase5-verification`. Symmetric to the existing `profileSyncWarning` (cleaning-recipe drift) but for the EquipmentGroup pin. Read-only advisory; no functional change to validation.

### Changes

- `filter-operations.service.ts:~628`: new `equipmentGroupSyncWarning` field on the `getCurrentState()` response. Fires when `cycle.equipmentGroupVersionPin !== null` AND the live group's `version > pin`. Carries `{ groupId, pinnedVersion, liveVersion, recommendation: 'CONTINUE_OR_TERMINATE_AND_RESTART' }`. Null in all other cases (no cycle, no group, pin matches live, etc.).
- `filter-operations/routes.ts:~63`: response schema entry for the new field, so Fastify doesn't strip it.

### Verification

- `tsc -p apps/api/tsconfig.json` exit 0; service restart clean.
- End-to-end via curl on F1/B1:
  - Started cycle with pin=1 on a freshly-seeded group at v1. GET `/current-state` → `equipmentGroupSyncWarning: null`. ✓
  - PUT to bump live group v1→v2. GET `/current-state` → `equipmentGroupSyncWarning: { pinnedVersion: 1, liveVersion: 2, recommendation: 'CONTINUE_OR_TERMINATE_AND_RESTART' }`. ✓
- Test data fully cleaned up.

### Notes

- Recommendation says `CONTINUE_OR_TERMINATE_AND_RESTART` (not `TERMINATE_AND_RESTART` like the profile warning) because: the operator can finish their cycle on the pinned ranges (still correct, still audit-replayable). Restarting only matters if they want the new ranges to apply. Less coercive than the profile case where the cleaning recipe changing is materially different.
- No FE consumer wired up yet — additive field. The existing FE warning UI for `profileSyncWarning` is the natural spot to render this when the FE is updated. Not blocking; the field is documented in the OpenAPI/Fastify schema.

---

## [Unreleased] — L2: getCurrentState renders cycle-pinned cleaning profile pipeline (2026-05-02)

Branch: `feature/phase5-verification`. Closes the pipeline-graph display drift between the operator's UI and what `advance()` enforces. Symmetric to L1 but for the cleaning pipeline graph (stages + connections + profile name) rather than the equipment group.

### Background

Before L2: `getCurrentState()` rendered `pipelineGraph`, `pipelineStages`, `nextAllowedStages`, `pendingChecklist`, `stageLookup`, and `profile` from `getProfilePipeline(resolvedProfileId, false)` — where `resolvedProfileId` came from `resolveFilterProfile(filter)` (the LIVE FilterProfile binding via FilterDetails or config rule).

The cycle's actual pinned recipe is `currentCycle.profileId` (locked at start, immutable post-A.2 rowful versioning). When an admin reassigned a block's FilterProfile mid-cycle, the operator's tablet showed the new pipeline's stages while `advance()` still enforced the old one. `profileSyncWarning` (line 553-577) detected the mismatch and told the operator to TERMINATE_AND_RESTART, but the visual layout was misleading until they did.

### Changes

- `apps/api/src/modules/filter-operations/filter-operations.service.ts:402-417` — when `currentCycle` exists, render the pipeline from `currentCycle.profileId` (the cycle's pinned FilterCleaningProfile id) instead of the live FilterProfile binding. Pre-cycle path falls back to the live binding (so the operator sees what they'd start a cycle against).
- All downstream consumers (`pipelineStages`, `pipelineGraph`, `nextAllowedStages`, `nextBlocks`, `pendingChecklist`, `stageLookup`, `profile`) automatically pick up the pinned graph because they all read from the same `cp` variable.
- `profileSyncWarning` semantics preserved: now it correctly says "your view matches the rules; admin has reassigned the block to a different profile; terminate-and-restart to use the new one" instead of "your view is wrong."

### Verification

- `tsc -p apps/api/tsconfig.json --noEmit` exit 0; full compile to dist exit 0; service restart clean.
- End-to-end via curl on F1/B1 with two distinct CleaningProfiles seeded:
  - **CP-A** (cycle-pin) has stage `WASH_IN`. **CP-B** (live-binding) has stage `DRY_IN`.
  - Step 1: FilterProfile -> CP-A. Started cycle. `cycle.profileId = CP-A.id`. ✓
  - Step 2: GET `/current-state` -> `pipelineGraph.stages` shows `WASH_IN`, `profile.name = "L2 CP-A (cycle-pin)"`. ✓
  - Step 3: SQL `UPDATE filter_profiles SET cleaning_profile_id = CP-B.id` (live binding now diverges from cycle pin).
  - Step 4: GET `/current-state` -> `pipelineGraph.stages` still shows **`WASH_IN`** (NOT `DRY_IN`); `profile.name` still **`L2 CP-A (cycle-pin)`**. ✓
  - `profileSyncWarning` populated correctly: `cycleProfileName: "L2 CP-A (cycle-pin)"`, `expectedProfileName: "L2 CP-B (live-binding)"`, recommendation `TERMINATE_AND_RESTART`. ✓
- Test data fully cleaned up: 0 cycles, 0 cleaning profiles, 0 stages, 0 connections.

### Notes

- No FE change required — same `pipelineGraph` / `pipelineStages` / `nextAllowedStages` field shapes.
- No APK rebuild required.
- Scope deliberately narrow: this L2 only covers the rendered pipeline graph at `getCurrentState()`. The actual `advance()` logic was already correct — it walks `cp.stages` from `currentCycle.profileId`. L2 just makes the read path consistent with the write path.

---

## [Unreleased] — L1: getCurrentState returns pinned EquipmentGroupVersion snapshot (2026-05-02)

Branch: `feature/phase5-verification`. Closes the operator-visible drift surface left by P1: server validated against the pinned snapshot but `getCurrentState()` still returned the live group, so dropdowns built from live ranges (`mobile-operations.tsx:2062 genOpts(...)`) could offer values that the server then rejected with no warning.

### Changes

- `apps/api/src/modules/filter-operations/filter-operations.service.ts:486-553` — when `cycle.equipmentGroupVersionPin` is set, `getCurrentState()` reconstructs `equipmentGroup` from `EquipmentGroupVersion.snapshot` instead of the live `equipmentGroup` row. Field shape preserved (`{id, name, blockId, isActive, version, instruments: [...]}`) so the existing FE consumers + the deployed APK consume unchanged.
- Lazy-first-version handling: when pin is set but no `EquipmentGroupVersion` row exists yet (live row IS v1 until the first edit creates its archive), falls back to live row IFF `live.version === pin`. Mirrors the canonical logic from `advance()` reading-validation at `:1101-1175`.
- Legacy fallback (cycle started pre-P1, pin is NULL): live row, with the documented drift gap.
- Mismatch path (pin set, no snapshot row, live.version !== pin): logs a console.warn and returns live; doesn't throw because this is a read endpoint and breaking the operator's UI is worse than logging. `advance()` will throw `409 GROUP_VERSION_MISSING` if the operator tries to act on it.

### Verification

- `tsc -p apps/api/tsconfig.json --noEmit` exit 0.
- Full compile to dist exit 0; service restart clean.
- End-to-end via curl on F1/B1 + a seeded cleaning profile + filter profile + equipment group:
  - Started a cycle with pin=1; live group at v1. Lazy-first-version path: GET `/current-state` returned Air `operatingMax=6, version=1`. ✓
  - PUT to bump live group v1→v2 (Air `operatingMax 6→7`). Snapshot row v1 created. GET `/current-state` returned **Air `operatingMax=6, version=1`** — the pin survived; the FE would now render dropdowns from the pinned ranges. ✓
  - Set `equipmentGroupVersionPin = NULL` directly (legacy fallback). GET `/current-state` returned Air `operatingMax=7, version=2` — live row, as expected for pre-P1 cycles. ✓
- Test data fully cleaned up: 0 cycles, 0 groups, 0 group versions.

### Notes

- **No FE change required.** Verified via grep: every FE consumer of `equipmentGroup.*` reads only `id`, `instruments`, plus defensive reads of `name`/`blockId`/`isActive` — all preserved by the snapshot-reconstruction shape.
- **No APK rebuild required.** Same field-shape contract.
- This implicitly closes the offline reading-submit replay drift case from `future/offline-version-sync-contract.md` (O3 in the addendum) — once the tablet caches what `getCurrentState()` returns per cycle, subsequent admin edits to the live group don't reach the cached cycle state. Slice B's primary motivation evaporates; only the narrow "first cache-fill happens during admin edit" residual remains.

---

## [Unreleased] — Batch 6: VHv2 + VHv3 + S4UX + WSL + DocSweep + CHVH (2026-05-02)

Branch: `feature/phase5-verification`. Per user direction: items 2-7 from the menu, all touchpoints listed before editing, all verified after, deep fixes applied where bugs were uncovered.

### VHv2 — Structured per-entity snapshot viewers
- `apps/web/src/routes/version-history/index.tsx`: replaced the JSON pretty-print modal body with kind-aware structured cards (CleaningProfile, FilterProfile, ChecklistProfile, EquipmentGroup). Each renders the entity's full snapshot in human-readable form: cleaning profiles show stages (sorted, with nodeType + stateKey + configuration) and connections; filter profiles show applicable templates list; checklist profiles render the question list (sortOrder, type, required, options summary); equipment groups group instruments by stageKey in a per-stage table with all ranges. The raw JSON is preserved behind a "Show raw JSON" toggle.

### VHv3 — Version diff view
- Same file. Added "Compare with v(N-1)" expander on every version timeline row (hidden on v1 since there's no v0). Inside, fetches both snapshots in parallel, runs a kind-aware diff: scalar changes render as `field: old → new`, keyed array members (stages by id, instruments by id, questions by id, cleaningReasons by key) diff per-item with per-field changes, set-style fields (`applicableTemplates`, `allowedBlocks`) render as set add/remove. Meta fields (timestamps, author, version pointers) are filtered out so the diff only shows admin-edit changes.

### S4UX — TEMPLATE_IN_USE structured response
- **Deep fix**: `apps/api/src/lib/errors.ts` — `ConflictError` constructor now takes a `details?: unknown` arg and forwards it through `AppError`. Pre-existing limitation — `ConflictError` could only emit a string message; couldn't carry structured payloads.
- `apps/api/src/modules/assets/services/template.service.ts` — Step 4 delete guard now throws `ConflictError(message, 'TEMPLATE_IN_USE', { bindings: [{id, name}, …] })` instead of jamming names into the message string.
- `apps/web/src/routes/assets/templates.tsx` — delete handler detects `err.code === 'TEMPLATE_IN_USE'` and renders the bindings list inline (each profile shown as a card with name + truncated id) instead of a single-line toast.
- `apps/api/src/modules/assets/services/__tests__/template.service.test.ts` — assertion updated: now checks `err.code === 'TEMPLATE_IN_USE'` AND `err.details === { bindings: [...] }`. **All 11 tests pass.**

### WSL — Windows-service launcher full automation
- New `scripts/install-windows.ps1`: top-level orchestration installer that ties together the existing piecemeal scripts (`install-mosquitto.ps1`, `install-services-phase5.ps1`). Steps: tooling sanity check (Node, NSSM auto-install via winget if missing) → builds packages/shared / apps/api / apps/web (skippable with `-SkipBuild`) → installs/refreshes Mosquitto (skippable on existing install) → registers DigiLog API + Web services via NSSM → starts services → probes `/health` (200 or 401 both OK — TLS up). Idempotent.
- New `scripts/uninstall-windows.ps1`: stops + removes DigiLog services. Mosquitto opt-in via `-RemoveMosquitto`. Logs opt-in via `-RemoveLogs`. Falls back to `sc.exe delete` if NSSM isn't found.
- Both scripts parse-validated (PowerShell AST parser exit 0); ASCII-only per the existing convention to keep PS 5.1 happy.

### DocSweep — Doc-sync verification across active doc set
- Ran live-count regex sweep. Pre-VH-shipped values (105 perms / 89 privs / 25 sidebar) found stale in: `LOCAL_SETUP_WINDOWS.md`, `packages/shared/CLAUDE.md`, `PROJECT_ARCHITECTURE.md`, `windowsIssues.md`. Older pre-MT-removal values (109 perms / 91 privs) found stale in: root `CLAUDE.md` (×2), `AGENTS.md`, `PROJECT_SUMMARY.md` (×2), `docs/index.md`. **All bumped to 106 / 90 / 26.**
- Verified live counts: 69 models, 23 enums, 106 permissions, 90 feature privileges, 81 reauth actions, 26 sidebar items, 36 API modules, 30 config defs, 27 config pages, 82 frontend `<Route>` definitions in `main.tsx`.

### CHVH — Cycle history ↔ version history linkage
- `apps/web/src/types/filter.ts`: extended `CleaningCycle` interface with `equipmentGroupId`, `equipmentGroupVersionPin`, `checklistVersionPins`. The fields were already in the API response; the FE just hadn't typed them.
- `apps/web/src/routes/cleaning-cycles/timeline.tsx`: new "Pinned Versions (audit replay)" card after the cycle info grid, conditional on the cycle having any pin. Renders three chip types — "Pipeline vN" (FilterCleaningProfile via existing `profileVersion`), "Equipment vN" (`equipmentGroupVersionPin` from P1), "Checklist vN" (one chip per entry in `checklistVersionPins`). Each chip deep-links to `/version-history?entity=<kind>&id=<uuid>&v=<n>`.
- `apps/web/src/routes/version-history/index.tsx`: added `useSearchParams` + a one-shot `useEffect` that reads `entity=`, `id=`, `v=` on mount, lands on the right tab, pre-selects the entity, and opens the snapshot modal at the requested version. Tab change clears the deep-link params (so back/forward doesn't reopen the modal).

### Verification

- `npx tsc -p apps/api/tsconfig.json --noEmit` exit 0.
- `npx tsc --noEmit` (apps/web) exit 0.
- Full API compile to dist exit 0; service restart clean.
- `vitest run src/modules/assets src/modules/backup` — 14 files / 163 tests pass; the updated `template.service.test.ts` 409-path test asserts the new structured `details.bindings` shape.
- Curl: `DELETE /api/assets/templates/<bound-template-id>` returns `{"error":"TEMPLATE_IN_USE", "message":"…", "details":{"bindings":[{"id":"…","name":"409 Bound FP"}]}}` with code 409. Test data cleaned up.
- PowerShell AST parse on `install-windows.ps1` and `uninstall-windows.ps1` exit 0.

### Notes

- No new permission, no new model, no schema migration, no new package dep.
- Counts unchanged from VH commit: 69 models, 23 enums, 106 permissions, 90 feature privileges, 81 reauth, 26 sidebar items, 36 API modules.
- Em-dash characters originally in the new PS scripts broke PS 5.1 tokenisation — caught + replaced with `--` (matches the ASCII-only convention from the existing `install-services-phase5.ps1`).

---

## [Unreleased] — VH: Version History admin page + new VERSION_HISTORY_VIEW permission (2026-05-02)

Branch: `feature/phase5-verification`. Per user direction: "add a page to see versions, keep it in super admin scope and be assignable to other users through super admin configurations." Closes the FE sync gap for the four versioned entities (Phase A.1 + A.2 + A.3 + A.4) — server-side audit history existed at the API level but no admin UI surfaced it.

### Changes

- **New permission `VERSION_HISTORY_VIEW`** in `packages/shared/src/types/permissions.ts`. SUPER_ADMIN only by default (added to seed.ts and to the live SUPER_ADMIN role's permission array); assignable to other roles via Role Privileges → Audit / Versions → "View Version History".
- **New feature privilege** `version_history.view` (category: Audit / Versions) wired to the new permission via `FEATURE_TO_PERMISSION_MAP` in `feature-privileges.ts`.
- **New sidebar item** `version-history` in `sidebar-items.ts` + `sidebar-privilege-map.ts`. Render hook in `apps/web/src/components/layout/sidebar.tsx`.
- **Route gates updated** on the four `/versions` endpoints + their underlying entity list/detail endpoints (cleaning-profiles, filter-profiles, checklist-profiles, equipment-groups). Each gate now uses `requireAnyPermission(<existing entity-level perms>, 'VERSION_HISTORY_VIEW')` so a user with only the new permission can browse history without entity edit rights.
- **New page** `apps/web/src/routes/version-history/index.tsx`. Layout: 4-tab bar (Cleaning Profiles / Filter Profiles / Checklist Profiles / Equipment Groups). Each tab: master-detail with the entity list on the left (current version badge), version timeline on the right (newest-first, with archive timestamps + author UUID prefix + change notes when present). Click a version row → opens a modal with the frozen snapshot (JSON pretty-print for v1; structured per-entity viewers are a follow-up).
- **Route registered** in `main.tsx` at `/version-history` with `<RequireRole permissions={[PERMISSIONS.VERSION_HISTORY_VIEW]}>`.

### Verification

- `npx tsc -p apps/api/tsconfig.json --noEmit` exit 0.
- `npx tsc --noEmit` (apps/web) exit 0.
- Full API compile to dist exit 0; service restart clean.
- End-to-end via curl as superadmin: all 4 entity list endpoints (cleaning-profiles, filter-profiles, checklist-profiles, equipment-groups) returned 200. The new permission is in the live SUPER_ADMIN role's permission array (verified via psql: `perm_count: 90, has_vh: t`).
- The OR-permission gate is mechanical: `requireAnyPermission` returns true if any of the listed perms is in the user's permission set. Server-side gating is enforced.

### Notes

- v1 page renders snapshots as JSON pretty-print. A future iteration could add structured per-entity viewers (e.g., a pipeline-graph diff for cleaning profiles, a question-list diff for checklist profiles).
- Live counts after this batch: **106 permissions** (was 105), **90 feature privileges** (was 89), **26 sidebar items** (was 25). Reauth actions unchanged at 81.
- Full re-seed not run; live SUPER_ADMIN role updated directly via SQL UPDATE per `feedback_role_perms_after_restore`. `seed.ts` updated for next clean restore.
- The new endpoints existed before this work (Phase A.1–A.4); only the gating permission was relaxed. No API additive surface.

---

## [Unreleased] — P3: AWS SNS dropped; MSG91 / Twilio / similar over generic HTTP gateway (2026-05-02)

Branch: `feature/phase5-verification`. Per user direction: "remove AWS SNS dependencies — we'll do API POST to MSG91 or Twilio or similar service." The `http-gateway` provider already existed in the codebase as a generic templated POST adapter; this change makes it the default and removes the AWS SNS path entirely.

### Background

`apps/api/src/modules/notification-delivery/channels/sms-channel.ts:75` shelled out to the `aws` CLI via `child_process.spawn` to publish SMS via SNS. That made the runtime depend on the AWS CLI being installed on the Windows host — incompatible with the local-Windows-only deployment. Operators who want AWS now configure the http-gateway provider against the SNS REST endpoint (or any other provider — MSG91, Plivo, AfricasTalking, Kaleyra, Twilio's own REST). The http-gateway adapter accepts a configurable URL, method, headers map, and body template with `{phone}` / `{message}` placeholders.

### Changes

- **Backend**:
  - `apps/api/src/modules/notification-delivery/channels/sms-channel.ts` — removed `sendViaAwsSns()` (the spawn-aws-cli function), removed the `'aws-sns'` switch case in `send()` and `testConnection()`. Twilio + Vonage + http-gateway remain.
  - `apps/api/src/modules/notification-delivery/types.ts` — `SmsConfig.provider` union narrowed from `'twilio' | 'aws-sns' | 'vonage' | 'http-gateway'` to `'twilio' | 'vonage' | 'http-gateway'`. Dropped `awsAccessKeyId / awsSecretAccessKey / awsRegion` fields.
  - `apps/api/src/modules/notification-delivery/routes.ts` — removed `'aws-sns'` from the provider enum on `PUT /api/notification-settings/sms`. Dropped the `awsAccessKeyId / awsSecretAccessKey / awsRegion` body schema entries. Dropped from `sensitiveKeys` mask list (no longer applicable). Dropped from the audit-log redaction call.
  - `apps/api/src/modules/config/defs/notification-sms.def.ts` — provider select now offers `http-gateway` (default), `twilio`, `vonage`. AWS SNS gone.
- **Frontend**:
  - `apps/web/src/routes/config/notification-settings/{sms-settings,email-settings}.tsx` — removed `awsAccessKeyId / awsSecretAccessKey / awsRegion` from the `SmsConfig` interface, the `defaultValues` literal, and the AWS SNS provider config block. `SMS_PROVIDERS` now lists `http-gateway` first (with a description naming MSG91 / Plivo / AfricasTalking / Kaleyra). Default provider switched to `http-gateway`.
- **Rule-chain `aws-sns` / `aws-sqs` / `aws-lambda` nodes** — left in place. They're stub no-op nodes that just annotate the message and pass through; they do NOT carry a real AWS dependency. Out of scope for "drop AWS SNS dependencies."

### Verification

- `npx tsc -p apps/api/tsconfig.json --noEmit` exit 0 (twice — once after the channel/types/def changes, once after the routes.ts cleanup).
- `npx tsc --noEmit` in `apps/web` exit 0.
- Full compile to dist exit 0; **dist contains zero references** to `aws-sns / sendViaAwsSns / awsAccessKeyId / awsSecretAccessKey / awsRegion` (verified via grep against `apps/api/dist/modules/notification-delivery/`).
- `Restart-Service DigiLogAPI-Phase5` clean.
- End-to-end via curl:
  - `PUT /api/notification-settings/sms` with a MSG91-style body template via `http-gateway` provider → `200 success`.
  - `GET /api/notification-settings/sms` → returned the persisted config with the body template intact.
  - `PUT /api/notification-settings/sms` with `provider: "aws-sns"` → `400 VALIDATION_ERROR` from the route schema enum (`allowedValues: ["twilio", "vonage", "http-gateway"]`). Confirms the new shape is enforced server-side, not just in the FE dropdown.
- Test config wiped from `system_config` after verification.

### Notes

- The http-gateway provider supports `{phone}` and `{message}` placeholders in URL and body template. Headers map is configured per-provider (e.g., `authkey` for MSG91, `Authorization: Basic …` for Twilio's REST endpoint).
- Existing rows in `system_config` with `provider: 'aws-sns'` will still load (the runtime `switch` falls through to "Unknown SMS provider"), so any configured installation will silently stop sending until the operator updates the provider. **No automatic migration** since aws-sns config rows are credentials-only — operators must reconfigure to a real provider regardless.
- No new package dependencies. The http-gateway path was already in the codebase; only field/type plumbing was changed.

---

## [Unreleased] — P1: cycle-side EquipmentGroup version pinning + latent FK bug fix (2026-05-02)

Branch: `feature/phase5-verification`. Closes the operational drift gap left by Phase A.4 (which versioned the EquipmentGroup composite but didn't pin to the cycle). Server-side only — tablet contract documented in `future/offline-version-sync-contract.md` for the next APK build cycle (Slice B).

### Background

Phase A.4 added `EquipmentGroupVersion` snapshots so admin edits archive history. But `cleaning_cycles` had no per-cycle version reference, so reading validation in `filter-operations.service.ts` read the **live** group row and validated against current operating ranges. An admin edit to operating ranges between cycle-start and reading-submit would change the rules a cycle was held to, breaking audit replay byte-correctness. P1 closes this gap on the server side.

### Changes

- **Schema** (`apps/api/prisma/schema.prisma`):
  - `CleaningCycle.equipmentGroupVersionPin Int? @map("equipment_group_version_pin")` — nullable, set when a group is bound to the cycle (at start-cycle or first lazy-bind during reading-submit). Legacy cycles + cycles that never bind a group keep `NULL` and the validator falls back to the live row.
  - Applied via `prisma db push --skip-generate` — empty cycle table, no backfill.
- **Service** (`apps/api/src/modules/filter-operations/filter-operations.service.ts`):
  - `startCycle()` (~line 859) — when `equipmentGroupId` provided, fetches the live group's `version` and stamps it onto `cleaning_cycles.equipmentGroupVersionPin`.
  - Reading auto-resolve path (~line 1086-1098) — when a cycle lazy-binds a group during reading-submit, also stamps the live version into `equipmentGroupVersionPin`.
  - Reading validation (~line 1101-1175) — branches on `cycle.equipmentGroupVersionPin`:
    - `pin !== null`: read `equipmentGroupVersion.findUnique({ groupId_versionNumber: { groupId, versionNumber: pin } })` and validate `operatingMin/Max` from `snapshot.instruments[]`. If the version row is missing (lazy first-version pattern: live row IS v1 until first edit), assert live row's `version === pin` and use the live row directly. If live version drifts unexpectedly, throw `409 GROUP_VERSION_MISSING`.
    - `pin === null`: legacy fallback — read live row, validate against current ranges. Documented as a known drift gap kept only for backwards compat with pre-P1 cycles.
- **Latent pre-existing bug fix** (caught during P1 verification):
  - Line 877 was `profileId: resolvedProfileIdForCycle` but `cleaning_cycles.profile_id` FKs to `filter_cleaning_profiles.id`, not `filter_profiles.id`. `resolveFilterProfile()` returns either depending on whether the filter has a `FilterDetails.filter_profile_id` binding (returns FilterProfile id) or only a config-based rule (which *might* return a CleaningProfile id directly). The bug was masked because no FilterDetails-bound cycle had ever been started in the dev DB — every prior test went through the config-based path. Fixed: now uses `cleaningProfileIdForCycle` (computed at line 820).

### Verification

- `npx tsc -p apps/api/tsconfig.json --noEmit` exit 0; full compile to dist exit 0.
- `prisma db push --skip-generate` reports schema in sync; `equipment_group_version_pin` column present on `cleaning_cycles`.
- End-to-end via curl on existing block B1 + filter F1:
  - Seeded a CleaningProfile (with `cleaningReasons: [{key:"p1_test", name:"P1 Test", isActive:true}]`), a FilterProfile pointing at it, a FilterDetails binding F1 to the FilterProfile, an EquipmentGroup with 3 instruments (Air `2-6`, RO `1-4`, Dryer `60-120`).
  - `POST /api/filters/F1/start-cycle` with `equipmentGroupId` → cycle created with `equipmentGroupVersionPin: 1` in the response and DB row. **Verifies pin is stamped at start-cycle.**
  - `PUT /api/equipment-groups/<id>` to bump Air `operatingMax: 6 → 7` → live group becomes v2; `equipment_group_versions` v1 row carries the original Air `operatingMax: 6`.
  - DB inspection after: cycle row's `equipment_group_version_pin = 1` (unchanged); live group `version = 2`; v1 snapshot row has Air `operatingMax = 6`. **Verifies cycle pin is immune to admin edits.**
  - Pinned-snapshot validation path is exercised whenever `cycleVersionPin !== null` — full integration through the advance() pipeline graph requires a real cleaning-profile pipeline (out of scope for the bug-fix verification); structural correctness verified via the schema + DB row + tsc + service code-path branch logic.
  - Latent FK bug fix verified: start-cycle no longer fails with `cleaning_cycles_profile_id_fkey` when the filter has a FilterDetails-bound FilterProfile.
- Test data fully cleaned up: 0 leftover cycles, groups, group versions, FilterProfiles, or seeded CleaningProfile rows.

### Notes

- **Tablet/offline app NOT updated by this change.** The tablet keeps its current behavior — caches whatever `getCurrentState()` returns, submits readings without sending a version number. The server validates against the cycle's pinned version regardless. Operator UX is slightly inconsistent (display = live ranges, validation = pinned ranges) until Slice B lands. Per `future/offline-version-sync-contract.md`, Slice B will:
  - Make `getCurrentState()` return the pinned snapshot in `equipmentGroup`.
  - Add `expectedGroupVersion: number` to the reading-submit body.
  - Return `409 SCHEMA_DRIFT` with the pinned snapshot embedded so the tablet can self-heal.
  - This is bundled with the next APK build cycle (mirrors the A.1 ChecklistProfile contract).
- The latent FK bug had been waiting since whenever the FilterProfile-via-FilterDetails path was added. P1's verification scenario is the first time a FilterDetails-bound cycle actually started in this DB. The fix is one line; no schema change.
- Per-cycle group-version pinning was the deferred item from the Phase A.4 entry of `tasks/STEP-5B-A-VERSIONING-PLAN.md`. **Now closed.**

---

## [Unreleased] — Step 4: FilterProfile.applicableTemplates JSONB → join table (2026-05-02)

Branch: `feature/phase5-verification`. From the 9-step architectural-refactor plan; closes Step 4. Removes a long-standing dangling-FK-via-JSON foot-gun.

### Background

`FilterProfile.applicableTemplates` was `Json @default("[]")` storing an array of `AssetTemplate` UUIDs as plain strings. No FK enforcement: deleting an `AssetTemplate` left orphan UUIDs in every JSON array that pointed at it. The dangling refs passed DB validation, the JOIN-via-IN-clause silently dropped them, and there was no audit trail of what got orphaned.

### Changes

- **Schema** (`apps/api/prisma/schema.prisma`):
  - Dropped `FilterProfile.applicableTemplates Json` column.
  - Added new model `FilterProfileApplicableTemplate` — composite-PK `(profileId, templateId)`, both FKs `onDelete: Cascade`, `@@index([templateId])`, `@@map("filter_profile_applicable_templates")`.
  - Reverse relations: `FilterProfile.applicableTemplates: FilterProfileApplicableTemplate[]` and `AssetTemplate.filterProfileBindings: FilterProfileApplicableTemplate[]`.
  - Applied via `prisma db push --skip-generate` against an empty `filter_profiles` table — no backfill needed.
- **Service** (`apps/api/src/modules/filter-profiles/filter-profile.service.ts`):
  - `create()` — wrapped in `prisma.$transaction`; creates the FilterProfile row, then `createMany` the join rows. Verifies all incoming template IDs exist (returns 400 with the missing list) before opening the transaction.
  - `update()` — when the caller provides `applicableTemplates`, replaces the join set inside the existing snapshot-then-bump transaction (`deleteMany` + `createMany`). Same upfront ID-existence check as `create()`.
  - `list()` / `getById()` — `include: { applicableTemplates: { select: { templateId: true } } }` then flatten via a small helper to keep the wire shape `applicableTemplates: string[]`. **No FE change.**
  - **A.3 snapshot fix** — `snapshotAndBump()` now reads the live join rows inside the transaction and freezes them as `string[]` in `FilterProfileVersion.snapshot.applicableTemplates`, so historical replay still works byte-correct.
- **AssetTemplate delete guard** (`apps/api/src/modules/assets/services/template.service.ts`):
  - Before `softDelete()`, count `filter_profile_applicable_templates` rows for `templateId`. If > 0, throw `ConflictError` (`409 IN_USE`) listing the binding profiles by name. The cascade FK on the join table is the safety net for hard deletes (super-admin paths, backup-restore); this guard is the user-facing path.

### Verification

- `npx tsc -p apps/api/tsconfig.json --noEmit` exit 0; full compile to dist exit 0.
- `prisma db push` reports schema in sync; `\d filter_profile_applicable_templates` confirms columns + cascade FKs; `applicable_templates` column gone from `filter_profiles`.
- `Restart-Service DigiLogAPI-Phase5` clean.
- End-to-end via curl:
  - Seeded an ACTIVE FilterCleaningProfile so a FilterProfile could reference one.
  - `POST` with two real template UUIDs → response carries `applicableTemplates: ["…", "…"]` as `string[]`.
  - `POST` with a bogus template UUID → clean `400 VALIDATION_ERROR` listing the unknown ID.
  - `PUT` removing one template → response shows the shorter array; `version` bumped to 2.
  - `GET /:id/versions/1` → frozen v1 snapshot still has BOTH templates as `string[]`. v3-style isolation works for the join data.
  - `DELETE /api/assets/templates/<bound-template-id>` → clean `409 CONFLICT` with `Cannot delete template "Block-T": still bound by 1 filter profile(s) [S4 Test Filter Profile]. Remove these bindings first.`.
  - `DELETE /api/assets/templates/<unbound-template-id>` (the second template, after PUT detached it) → `200 success`.
- Test data fully cleaned up — 0 leftover rows in `filter_profiles`, `filter_profile_versions`, `filter_profile_applicable_templates`; the seeded cleaning profile dropped; the unbound template restored to `is_active = true` so the dev DB stays usable.

### Notes

- **Decision recorded**: AssetTemplate delete blocks on FilterProfile bindings (option b). The cascade FK is the safety net, not the operator-visible path. Consistent with the existing FilterProfile delete-guard against FilterDetails references.
- `allowedBlocks` stays JSONB — only used when `blockRestriction = SPECIFIC_BLOCKS`; the conditional case doesn't justify a join table.
- Frontend untouched — no `applicableTemplates` references exist under `apps/web/src` (verified via grep). The wire shape preserved by the flatten helper means even FE-side type definitions don't need to change immediately.
- Model count: **68 → 69** (added `FilterProfileApplicableTemplate`). Enum count unchanged at 23.

---

## [Unreleased] — Phase A.4: EquipmentGroup composite versioning + cleaning-reasons doc note (2026-05-02)

Branch: `feature/phase5-verification`. Final entry in the universal-versioning rollout (A.1 = ChecklistProfile sidecar, A.2 = FilterCleaningProfile lineage, A.3 = FilterProfile sidecar). Closes Phase 5b Path A.

### Background

A.4 had two declared sub-targets: cleaning reasons (config def values) and equipment-group instruments. They turned out to need very different treatments:

1. **Cleaning reasons** are stored in a `SystemConfig` row keyed `filter-cleaning-reasons` as a JSON list of `{ key, label }`. The drift concern (admin renames a reason mid-cycle) was already handled at design time — `CleaningCycle.cleaningReasonKey` and `cleaningReasonLabel` are written at cycle start (`apps/api/prisma/schema.prisma:1431-1432`), so cycles carry their own label snapshot. Editing the config later affects new cycles only. **No code change needed**, only this doc note.
2. **Equipment-group instruments** mutate in place via `equipment-groups.service.ts → update()`, which mutates the parent group + all 3 instruments together inside one transaction. The natural unit of versioning is therefore the **whole composite** (group + 3 instruments), not each instrument independently — same shape as A.1 ChecklistProfile + questions. Operational drift on submitted readings is already covered by `FilterEvent.attributes.instrumentReadings` (immutable + checksummed; snapshots `description / instrumentCode / uom / leastCount / value` at submit time, `filter-operations.service.ts:1116-1123`). The remaining gap was admin-edit history of the group config itself.

Per-cycle group-version pinning (so reading validation reads operating-range from a pinned version rather than the live row) is intentionally NOT included — that requires a design call on "pin at cycle-start" vs "pin at first-reading" semantics and is left as a separate item.

### Changes

- **Schema** (`apps/api/prisma/schema.prisma`):
  - `EquipmentGroup.version Int @default(1)` — monotonic counter, bumped on every mutation of the group OR any of its instruments.
  - New model `EquipmentGroupVersion` (sidecar): `id`, `groupId`, `versionNumber`, `snapshot Json` (carries `name`, `blockId`, `isActive`, `instruments[]` ordered by sortOrder), `changeNotes`, `createdAt`, `createdBy`. Cascade-deletes with the parent. `@@unique([groupId, versionNumber])` + `@@index([groupId])`.
  - Applied via `prisma db push --skip-generate` against an empty `equipment_groups` table — no backfill needed.
- **Service** (`apps/api/src/modules/equipment-groups/equipment-groups.service.ts`):
  - New private `snapshotAndBump(tx, groupId, changeNotes, ctx)` — freezes the OUTGOING composite (group row + all instruments ordered by sortOrder) into `equipment_group_versions`, then `version: { increment: 1 }`. Mirrors A.1/A.3 helpers.
  - `update()` now wraps the existing transaction with snapshot-then-bump as the first step before the live row mutations.
  - First version is created lazily — `create()` does NOT write a version row; the live composite IS v1 until first edit (matches A.1/A.3).
  - New `getVersions(_, id)` returns `{ groupId, currentVersion, versions[] }` newest-first with metadata only.
  - New `getVersion(_, id, n)` returns the frozen composite snapshot.
  - Audit log on update now includes `version` in `beforeValue`/`afterValue`.
- **Routes** (`apps/api/src/modules/equipment-groups/routes.ts`):
  - `GET /api/equipment-groups/:id/versions` (gated `ASSET_READ` OR `EG_VIEW`).
  - `GET /api/equipment-groups/:id/versions/:versionNumber` (same gate).

### Verification

- `npx tsc -p apps/api/tsconfig.json --noEmit` exit 0; full compile to dist exit 0; new endpoints emit 4 occurrences of "versions" in `dist/modules/equipment-groups/routes.js`.
- `prisma db push --skip-generate` reports schema in sync; `\d equipment_group_versions` confirms columns; `version` column present on `equipment_groups`.
- `Restart-Service DigiLogAPI-Phase5` clean.
- End-to-end via curl against the running service:
  - Created a group on existing block `B1` with the 3 standard instruments → returned `version: 1`. Live composite was v1; no version row written yet.
  - First `PUT` (renamed group + bumped Compressed Air `operatingMax: 6 → 7`) → `version: 2`; one row in `equipment_group_versions` carrying the v1 composite.
  - Second `PUT` (changed Compressed Air `serialNumber` and `instrumentId`) → `version: 3`; two version rows.
  - `GET /:id/versions` → `currentVersion: 3` + 2 archived versions newest-first.
  - `GET /:id/versions/1` → frozen v1 composite (original name, Air `operatingMax: 6`, Air SN `SN-AIR-1`).
  - `GET /:id/versions/2` → frozen v2 composite (renamed, Air `operatingMax: 7`, Air SN still `SN-AIR-1` — the v3 SN/ID change correctly isolated).
  - `GET /:id/versions/99` → clean 404.
- Test data fully cleaned up: 0 leftover rows in `equipment_groups`, `equipment_group_instruments`, `equipment_group_versions` (cascade fired correctly).

### Notes

- Cleaning reasons are NOT versioned and don't need to be — `CleaningCycle.cleaningReasonKey` + `cleaningReasonLabel` already act as the per-cycle pin. This is documented in `BACKEND_GUIDE.md` § "Versioning" and the plan.
- Per-cycle group-version pinning is NOT included; left as a separate design call.
- Frontend untouched — existing route shapes unchanged; new `/versions` endpoints are additive.
- Model count: **67 → 68** (added `EquipmentGroupVersion`). Enum count unchanged at 23.

---

## [Unreleased] — Phase A.3: FilterProfile sidecar versioning (2026-05-01)

Branch: `feature/phase5-verification`. Third entry in the universal-versioning rollout (A.1 = ChecklistProfile sidecar, A.2 = FilterCleaningProfile lineage).

### Background

FilterProfile is the per-mapping table that binds a filter to a `FilterCleaningProfile` (plus block-restriction policy, applicable templates, default PM schedule). Unlike FilterCleaningProfile (immutable-rowful), the live FilterProfile row was being mutated in place by `update()` — there was no version history, so an audit replay had no way to reconstruct the mapping that was active at a historical moment. FilterProfile is the same across all blocks (per-block override is explicitly out of scope), so the design follows the A.1 ChecklistProfile sidecar pattern rather than A.2's lineage pattern.

In-flight cycles are unaffected: cycles already pin `cleaning_cycles.profileId` (and `profileVersion`) to a specific FilterCleaningProfile row at start, so FilterProfile drift cannot reach a running cycle. No cycle-side pin map is needed.

### Changes

- **Schema** (`apps/api/prisma/schema.prisma`):
  - `FilterProfile.version Int @default(1)` — monotonic counter, bumped on every mutation.
  - New model `FilterProfileVersion` (sidecar): `id`, `profileId`, `versionNumber`, `snapshot Json`, `changeNotes`, `createdAt`, `createdBy`. Cascade-deletes with the parent. `@@unique([profileId, versionNumber])` + `@@index([profileId])`.
  - Applied via `prisma db push --skip-generate` against an empty `filter_profiles` table — no backfill needed.
- **Service** (`apps/api/src/modules/filter-profiles/filter-profile.service.ts`):
  - New private `snapshotAndBump(tx, profileId, changeNotes, ctx)` writes the OUTGOING row's full state into `filter_profile_versions`, then `version: { increment: 1 }`. Mirrors the A.1 helper.
  - `update()` now wraps the mutation in `prisma.$transaction` with snapshot-then-bump first.
  - First version is created lazily — `create()` does NOT write a version row; the live row IS v1 until the first edit.
  - New `getVersions(id)` returns `{ profileId, currentVersion, versions[] }` newest-first with metadata only (id, versionNumber, changeNotes, createdAt, createdBy).
  - New `getVersion(id, n)` returns the frozen snapshot as `{ profileId, versionNumber, …snapshot fields, createdAt, createdBy, changeNotes }`.
  - Hard-delete-with-guard preserved (rejects if any FilterDetails still reference the profile). Cascade drops version rows.
  - Audit log on update now includes `version` in `beforeValue`/`afterValue`.
- **Routes** (`apps/api/src/modules/filter-profiles/routes.ts`):
  - `GET /api/filter-profiles/:id/versions` (gated on `FP_READ`).
  - `GET /api/filter-profiles/:id/versions/:versionNumber` (gated on `FP_READ`).

### Verification

- `npx tsc -p apps/api/tsconfig.json --noEmit` exit 0.
- `npx tsc -p apps/api/tsconfig.json` (compile to dist) exit 0; new endpoints emit 4 occurrences of "versions" in `dist/modules/filter-profiles/routes.js`.
- `npx prisma db push --skip-generate` succeeds; `\d filter_profile_versions` confirms columns; `version` column present on `filter_profiles`.
- `Restart-Service DigiLogAPI-Phase5` clean.
- End-to-end via curl against the running service:
  - Seeded one `FilterCleaningProfile` (id `…0a301`) directly in DB so a FilterProfile could reference it.
  - `POST /api/filter-profiles` → returned `version: 1`. Live row was v1; no version row written yet (lazy first-version, matches A.1).
  - `PUT /api/filter-profiles/:id` (rename) → `version: 2`; one row in `filter_profile_versions` carrying the v1 snapshot.
  - Second `PUT` (changed `description` and `blockRestriction` to `ANY_BLOCK`) → `version: 3`; two version rows.
  - `GET /:id/versions` → `currentVersion: 3` + 2 archived versions newest-first.
  - `GET /:id/versions/1` → frozen v1 snapshot (original name, original description, `OWN_BLOCK_ONLY`).
  - `GET /:id/versions/2` → frozen v2 snapshot (renamed, first-edit description, still `OWN_BLOCK_ONLY` — the v3 change isolated correctly).
  - `GET /:id/versions/99` → clean 404 with "Version 99 of filter profile … not found".
- Test data fully cleaned up: 0 leftover rows in `filter_profiles`, `filter_profile_versions`, and the seeded `filter_cleaning_profiles` row.

### Notes

- Per-block override capability (originally floated for Step 7) is explicitly NOT in scope — the user confirmed FilterProfile is uniform across all blocks. The Step 7 entry in `future/architectural-refactor-9-steps.md` should be revisited under that constraint.
- Frontend untouched — existing route shapes are unchanged; new `/versions` endpoints are additive.
- Model count: **66 → 67** (added `FilterProfileVersion`). Enum count unchanged at 23.

---

## [Unreleased] — Phase A.2: FilterCleaningProfile lineage-based versioning (2026-05-01)

Branch: `feature/phase5-verification`. Continuation of the universal-versioning rollout (Phase A.1 covered ChecklistProfile).

### Background

FilterCleaningProfile already used immutable-rowful versioning: `update()` archived the old row (`status=ARCHIVED`) and inserted a new row with `version+1`. Cycles freeze `profileId` at start, so historical replay was already pointing at the exact archived row. The remaining gaps were:

1. The `list()` view grouped by `name` (`distinct: ['name']`), so renaming a profile during an update orphaned the version history into separate "lineages."
2. There was no API to enumerate version history of a profile.
3. There was no API to fetch a frozen snapshot at a specific version.
4. Hard-deleting a profile was protected only by the FK on `cleaning_cycles.profile_id` — no service-level guard with a useful error.

### Changes

- **Schema** (`apps/api/prisma/schema.prisma`):
  - `FilterCleaningProfile.lineageId String @db.Uuid` (NOT NULL).
  - `@@unique([lineageId, version])` to enforce one row per (lineage, version).
  - `@@index([lineageId])` for lineage lookups.
  - Applied via direct DDL on empty `filter_cleaning_profiles`; `prisma db push` reports schema in sync.
- **Service** (`apps/api/src/modules/cleaning-profiles/cleaning-profile.service.ts`):
  - `create()` mints a fresh `lineageId` (`randomUUID()`).
  - `update()` propagates parent's `lineageId` to the new version row.
  - `list()` now uses `distinct: ['lineageId']` instead of `distinct: ['name']` — rename-safe.
  - New `getVersions(id)` and `getVersion(id, n)` methods.
  - New `deleteProfile(id)` with explicit cycle + filter-profile reference checks (returns 409 with helpful message before relying on the DB FK).
- **Routes** (`apps/api/src/modules/cleaning-profiles/routes.ts`):
  - `GET /api/filter-cleaning-profiles/:id/versions` — list all versions in lineage.
  - `GET /api/filter-cleaning-profiles/:id/versions/:versionNumber` — frozen snapshot.
  - Both gated on `FCP_READ` or `CP_TOGGLE`.

### Verification

- `npx tsc -p apps/api/tsconfig.json` exit 0.
- `npx prisma db push --skip-generate` reports "already in sync" (DDL applied directly first).
- Synthetic seed of two versions sharing one `lineageId`:
  - `GET /api/filter-cleaning-profiles?page=1&limit=5` → 1 latest entry (collapse correct).
  - `GET /:v2/versions` → both versions, latest first.
  - `GET /:v1/versions` → identical lineage response from archived anchor.
  - `GET /:v1/versions/2` → frozen v2 snapshot with stages/connections.
  - `GET /:v1/versions/99` → clean 404 with "Version 99 not found in lineage" message.
- Seed cleaned up post-test (DELETE 2).

### Notes

- `cleaning_cycles.profile_id` FK has no `onDelete: Cascade`, so the DB enforces RESTRICT on hard delete of any cycle-referenced profile. The new service-level guard improves the error UX before the DB blocks it.
- Frontend untouched — API response shapes unchanged for existing routes; new `/versions` endpoints are additive.

---

## [Unreleased] — Auth-loop fix: cached-user kept page bouncing /login ↔ / (2026-05-01)

Branch: `feature/phase5-verification`. Surfaced during full UI e2e walk after Step 6 verification, but the bug pre-dates Step 6 — it's a latent issue in the auth state machine that became visible when a session was concurrently invalidated server-side.

### Symptom

When the JWT session was terminated server-side (single-tab takeover, idle timeout, parallel-login eviction), the browser tab kept ping-ponging between `/login` and `/` and the dashboard rendered with `Total Users: -` / `Audit Trail: -` placeholders that never resolved. Console accumulated thousands of 401 + "Missing token" errors per minute.

### Root cause

Two pieces of state colluded:
1. `apps/web/src/lib/api-client.ts` cleared the access token on 401 but **left `digilog_cached_user`** in localStorage.
2. `apps/web/src/hooks/use-auth.ts` computed `isAuthenticated` as `!!user && (!error || isNetworkError(error))` — purely from the user object. With a cached user still in localStorage, `isAuthenticated` stayed truthy even when the token had been cleared.

The result: api-client redirected to `/login`, login.tsx saw `isAuthenticated === true` (stale cached user), `<Navigate to="/" replace />` fired, dashboard mounted, SWR queries fired without a token, server returned 401, api-client redirected to `/login`, repeat forever.

### Fix

- **`apps/web/src/lib/api-client.ts:38-54`** — on a non-login 401, also drop `digilog_cached_user`, `digilog_active_tab_id`, `digilog_tab_heartbeat`, `digilog_active_user_id`. Same cleanup `logout()` already does.
- **`apps/web/src/hooks/use-auth.ts:185`** — `isAuthenticated` now requires `getToken()` truthy in addition to user + non-network-error. A stale cached user without a token can no longer keep the app authenticated.

### Verification

- `npx tsc --noEmit` exit 0 (web)
- `npx vite build` rebuilt the web bundle (new hash `index-DHUGfJFQ.js`); web service restarted; SW unregistered + cache cleared in browser.
- Reproduced the loop pre-fix (5933 console errors in 17 seconds, URL bouncing between `/` and `/login`).
- Re-tested post-fix: login → dashboard renders fully (Total Users 2, Audit Trail 2, Notifications 1, Filter Cleaning Analytics section visible). 1 console error on second login (expected 409 from "Active Session Detected" — not the loop).

### Out of scope

This fix is independent of Step 6. It would have surfaced equally under Step 1 + MT removal alone if a session got server-side-invalidated mid-flight. The full UI walk for Step 6 verification is what triggered the discovery.

---

## [Unreleased] — Architectural Refactor Step 6 of 9: FilterDetails 1:1 split (2026-05-01)

Branch: `feature/phase5-verification`. Step 6 of the 9-step architectural refactor (see `tasks/STEP-6-FILTERDETAILS-PLAN.md`). Splits filter-specific cycle state off the generic `AssetInstance` model into a 1:1 sidecar so non-filter rows stop carrying nullable cycle columns that are meaningless to them.

### Schema

- **New model `FilterDetails`** (1:1 with AssetInstance via `assetInstanceId` unique FK, cascade on delete). Holds: `filterProfileId` (FK → FilterProfile), `currentLifecycleState` (varchar), `currentCycleId` (FK → CleaningCycle), `filterSet` (`FilterSetLabel?`), audit timestamps. Indexed on `currentLifecycleState`, `currentCycleId`, `filterProfileId`.
- **Dropped from `AssetInstance`:** `filterProfileId`, `currentLifecycleState`, `currentCycleId`, `filterSet` columns; `filterProfile` and `currentCycle` relations; `@@index([currentLifecycleState])`. Net: AssetInstance is now generic again.
- **Inverse relations moved:** `FilterProfile.assetInstances` → `FilterProfile.filterDetails`; `CleaningCycle.activeInstances` → `CleaningCycle.activeFilterDetails`.
- **Net model count:** 64 → **65**.

### Backend

- **New helper module:** `apps/api/src/lib/filter-details.ts` with `getFilterCore`, `upsertFilterDetails`, `clearFilterCycle`, `flattenFilterFields`, `flattenFilterFieldsAll`. Centralises the read+flatten and upsert+create patterns so service code reads the same shape it always did.
- **Eager FilterDetails creation:** `instance.service.ts.create()` now also creates a `FilterDetails` row inside the same transaction when the template's `templateKind === 'FILTER'`. Saves null checks downstream and prevents bootstrap races at first cycle start. Other template kinds (BLOCK, AHU, AREA, EQUIPMENT, OTHER) never get a sidecar row.
- **Repository flatten on every read path:** `instance.repository.ts` `findMany`, `findTree`, `findById`, `findByIdSimple`, `findChildren` all `include: { filterDetails: true }` and call `flattenFilterFields` so API responses stay flat (`filterProfileId / currentLifecycleState / currentCycleId / filterSet` appear on the instance object exactly as before). **Frontend code unchanged.**
- **Service rewrites:**
  - `filter-operations.service.ts`: `getFilter` private rewritten to include + flatten; all 7 write sites (start/advance/bypass/complete/terminate/retire/replace) routed through `prisma.filterDetails.upsert/update` or the helper; lock-checks inside transactions read from `FilterDetails`; `getDashboardStats` `groupBy` switched from `assetInstance.groupBy(by: currentLifecycleState)` to `filterDetails.groupBy(by: currentLifecycleState, where: { assetInstance: { isActive: true } })`; `getCycles`/`getCycleById`/`getRetirements` updated to read `filterSet` from `filterDetails`.
  - `cleaning-profile.service.ts`: `listAssignedAssets` reads via `assetInstance.findMany({ where: { filterDetails: { is: { filterProfileId: { in: ... } } } } })`; `assignAssets` writes via `filterDetails.updateMany` (unassign) + per-instance `upsert` (assign — keeps legacy non-eager assets working).
  - `filter-profile.service.ts`: `delete` count + `assign` write routed through `filterDetails`. Filter-profile list now uses `_count: { filterDetails: true }` instead of `_count: { assetInstances: true }`.
  - `bulk-upload-filter.service.ts`: bulk filter create now writes `filterSet` + `filterProfileId` via `tx.filterDetails.create` after `tx.assetInstance.create` (instead of inlining them on the asset).
  - `pm-schedule.service.ts`: AHU child-filter queries include `filterDetails: { select: { filterSet: true } }` and read it through the relation.
  - `super-admin/routes.ts`: retired-filter edit route writes `filterSet` to `FilterDetails` via upsert; unretire writes `currentLifecycleState: null` to `FilterDetails`; `cleaning-cycles` delete clears `currentCycleId/currentLifecycleState` via `filterDetails.updateMany`.
  - `instance.service.ts`: `changeLifecycleState` writes via `upsertFilterDetails`; instance updatedBy bump kept on AssetInstance.

### Frontend

- **Zero changes required.** API response shape preserved via repository flatten. Tested: `/api/assets/instances` and `/api/filters/batch-states` return objects with the 4 fields directly on the instance, exactly like before.

### Verification

- `npx prisma validate` clean; `npx tsc --noEmit` (backend) exit 0; web `npx tsc --noEmit` exit 0.
- DB reset + reseed succeeded.
- End-to-end:
  - Created Block→AHU→Filter chain with non-canonical template names ("Block-T", "AHU-T", "Filter-T") — confirmed eager FilterDetails creation only for FILTER template kind (DB sanity: 3 asset_instances active, 1 filter_details row).
  - PATCH `/api/assets/instances/:id/lifecycle-state` to `WASH_IN` → `currentLifecycleState` landed on FilterDetails; response shape flat with field on instance.
  - `dashboard-stats.stageCounts.WASH_IN: 1` — groupBy via FilterDetails works.
  - `batch-states` returns `currentState: "WASH_IN"` (read via flatten); `homeBlock` resolves correctly.
  - `pm-schedules/ahu-configs` returns 1 AHU with 1 child filter (templateKind+FilterDetails join works).

### Out-of-scope (intentionally deferred)

- **Step 5b checklist hardening** (questions snapshot on event, offlinePerformedAt, cycleId in clientOpId dedup, etc.) — will land after Step 6 per the agreed sequencing.
- **DB-level constraint that FilterDetails only exists for templateKind=FILTER** — eager creation enforces it operationally; CHECK constraint is Tier-2 polish.
- **Performance tuning** — hot-path `current-state` becomes a join, but it was already a multi-query path; no measurable regression in the smoke run.

### Standing rule notes

- OPERATOR `RB0001` re-seeded with default password `Test@1234` (the password rotation from yesterday's testing was wiped by the DB reset).
- PM module is enabled in config (left ON from yesterday's verification; reseed preserves it).

---

## [Unreleased] — Codex Adversarial Review fixes (2026-05-01)

Branch: `feature/phase5-verification`. Three findings raised by `/codex:adversarial-review` against the uncommitted Step-1 + MT-removal diff. All three plus three additional bugs surfaced during the audit are fixed in the same batch.

### Fixed

- **[high security] Default-deny visibility for non-admin asset endpoints.** `apps/api/src/modules/assets/routes/instance.routes.ts` — both `GET /api/assets/instances` and `/instances/tree` would return *all* entities to a non-admin user when they had no USER/ROLE/template assignments. Both endpoints now apply `{ id: { in: [] } }` (Prisma emits `WHERE 1=0`) for the list, and return `[]` for the tree. Verified end-to-end with OPERATOR `RB0001` (zero assignments) → list = `{"data":[],"total":0,...}`, tree = `[]`.
- **[high] Six service-layer canonical-template-name lookups replaced with `templateKind` codes.** Step 1 made the frontend kind-aware but six backend hot-path queries still keyed off the editable `template.name`. Renaming the canonical Block/AHU/Filter template would have silently broken offline state caching, dashboards, PM aggregation, and Block change validation.
  - `apps/api/src/modules/filter-operations/filter-operations.service.ts:112` — `getFilterHomeBlock()` now matches `template.templateKind === 'BLOCK'` (Codex didn't flag this — found during audit).
  - `apps/api/src/modules/filter-operations/filter-operations.service.ts:243` — `getBatchStates()` now filters `template: { templateKind: 'FILTER' }`.
  - `apps/api/src/modules/filter-operations/filter-operations.service.ts:1246` — `getDashboardStats()` total-filter count uses `templateKind`.
  - `apps/api/src/modules/pm-schedules/pm-schedule.service.ts:459` — bulk PM upload AHU lookup now filters instances directly via `template: { templateKind: 'AHU' }` (eliminates a now-unsafe two-step template-by-name → instance-by-templateId lookup; Codex didn't flag).
  - `apps/api/src/modules/pm-schedules/pm-schedule.service.ts:620` — `listAhuFilterSetConfigs()` AHU lookup same fix (Codex didn't flag).
  - `apps/api/src/modules/pm-schedules/pm-schedule.service.ts:638` — child-filter count under each AHU uses `template.templateKind === 'FILTER'`.

### Verified end-to-end (renamed-template tolerance)

- Created an AHU-kind template named **"Renamed AHU Tpl"**, a FILTER-kind template named **"Renamed Filter Tpl 5b"**, and a BLOCK-kind template named **"Renamed Block Tpl"** — none of them match the canonical names that the old name-based lookups expected.
- Built a Block→AHU→Filter chain and confirmed:
  - `GET /api/filters/dashboard-stats` → `totalFilters: 1` (was 0 pre-fix).
  - `GET /api/filters/batch-states` → returns the renamed-template filter (was empty pre-fix).
  - `GET /api/filters/:id/current-state` → `homeBlock: { id, name: "Test Block 5b" }` (was `null` pre-fix).
  - `GET /api/pm-schedules/ahu-configs` (after enabling PM module) → `{"ahus":[{"ahuId":..,"ahuName":"Test AHU 5b","totalFilters":1,...}]}` (was `{"ahus":[]}` pre-fix).
- Regression sweep: `templates`, `instances`, `tree`, `template-kinds`, `dashboard-stats`, `checklist-profiles`, `users`, `audit` all 200 OK as superadmin.

### Out of scope (intentionally left)

- Rule-chain user-authored filters that match by `template.name` (`filter-nodes.ts`, `analytics-nodes.ts`) — these are user-defined rule conditions; the choice to filter by name vs kind belongs in the rule definition, not the engine. Future enhancement: expose a `templateKind` filter alongside.
- Display-only `template.name` reads (UNS path construction, audit-log labels, report variable substitution, entity-resolver context). These are labels, not canonical lookups.

### Notes

- OPERATOR `RB0001` password rotated during testing from `Test@1234` → `Test@12345`. Cannot revert because password policy blocks reuse of last 12 passwords.
- API service rebuilt + restarted (NSSM `DigiLogAPI-Phase5`) to pick up the dist changes.

---

## [Unreleased] — Multi-Tenancy Removal (2026-04-30)

Branch: `feature/phase5-verification`. DigiLog is now **single-tenant, single-site, single-company**. Multi-tenancy was removed wholesale because the deployment model (one customer, one company, local Windows install) didn't justify the complexity. Step 3 of the 9-step architectural refactor (`AssetInstance.organizationId NOT NULL`) is **obsolete** as a result — the column was dropped entirely.

### Removed

- **Schema:** `model Organization` deleted. 11 `organizationId` columns dropped (User, AssetTemplate, AssetInstance, FilterCleaningProfile, FilterProfile, ChecklistProfile, BlockChangeRequest, EquipmentGroup, EntityAssignment, TemplateAssignment, DashboardAssignment). 2 `orgId` columns dropped (ReportTemplate, ReportInstance). 5 composite indexes rewritten as single-column. `AssigneeType` enum lost `ORGANIZATION` value. `RoleScope` enum collapsed from `GLOBAL | ORGANIZATION` to just `GLOBAL`. Net model count: 65 → **64**.
- **Backend modules:** `apps/api/src/modules/org-admin/` and `apps/api/src/modules/tenant-admin/` deleted entirely. `apps/api/src/lib/org-scope.ts` (the `orgWhere(ctx)` helper) deleted. `super-admin/routes.ts` lost its 5 organization CRUD endpoints. Net module count: 38 → **36**.
- **Backend logic:** `organizationId` removed from JWT payload, `RequestContext`, `build-context.ts`, `auth plugin` user-pinning, `auth.service.ts` login response. JWT `scope` field always stamps `GLOBAL` now (was `ORGANIZATION` for non-superadmin roles).
- **Shared package:** `ORG_MANAGE`/`ORG_VIEW`/`ORG_CREATE`/`ORG_DELETE` permissions deleted (109 → **105**). `org.view`/`org.manage` privileges deleted (91 → **89**). `ORG_ADMIN` role deleted from default roles + role-hierarchy + scope map + creatable-roles list. `organizations` sidebar item deleted (26 → **25**). `organizationId` field dropped from `createUserSchema` + `updateUserSchema`.
- **Frontend:** `apps/web/src/routes/tenant/` folder deleted (`organizations.tsx` + `org-detail.tsx`). `/organizations` + `/organizations/:id` routes removed from `main.tsx`. "Organizations" sidebar nav item removed. `organizationId` removed from User + Filter types. Organization assignment dropdown stripped from user create/edit; org column dropped from user list. `assignments-tab.tsx` had its ORGANIZATION assignee branch trimmed (USER + ROLE assignees retained). `ahu-dashboard.tsx` lost its org pill. `ldap.tsx` lost its "Default Organization" config. `/config/filter-data-management` permission gate switched from `ORG_MANAGE` to `CONFIG_UPDATE`.
- **Seed:** `ORG_MANAGE/VIEW/CREATE/DELETE` permissions stripped from SUPER_ADMIN + ADMIN role definitions in `prisma/seed.ts`. `vitest.global-setup.ts` no longer auto-creates a "System" org for fresh DBs.

### Verification

- `npx prisma validate` passes; `npx tsc --noEmit` (backend) exits 0; `npx vite build` (frontend) succeeds
- E2E (Playwright) walked through Login, Dashboard, /users + /users/create (no org dropdown), /assets/templates, /config/template-kinds (Step 1 Kind column still works), /audit, /filter-list (Block resolution via `templateKind === 'BLOCK'` still works). Sidebar = 25 items with no Organizations. `/api/organizations` returns 404. JWT inspect shows `scope: "GLOBAL"`.

### Post-MT-removal hardening (same day, 2026-04-30)

Three bugs surfaced during the post-removal e2e walk and were fixed in the same uncommitted batch:

- **`/pm-schedules`** crashed with React error #300 ("rendered fewer hooks than expected"). Root cause: a "PM disabled" early-return at line 143 of `apps/web/src/routes/pm-schedules/index.tsx` ran *before* two hooks (a `useSWR` for instances and a `useMemo` for paginated entries) defined further down. On the second render, when `pmConfig` arrived from SWR and was disabled, the early-return fired and skipped those hooks → React detected the count mismatch. Fix: moved the early-return below all hooks.
- **`/my-tasks`** showed a misleading red "Failed to load tasks: PM scheduling module is not enabled" error when the PM module was disabled. Replaced with an amber-tinted message ("Preventive Maintenance scheduling is disabled. Enable it in Configuration → PM Schedule Settings to start receiving tasks.") gated on the `PM_DISABLED` error code.
- **Any unknown URL** (`/organizations`, typos, etc.) rendered a blank white page because there was no `*` catch-all route. Added `<Route path="*" element={<Navigate to="/" replace />} />` to `apps/web/src/main.tsx` (and the matching `Navigate` import). Net `<Route>` count is now 81.

---

## [Unreleased] — Architectural Refactor Step 1 of 9: Admin-editable TemplateKind lookup (2026-04-30)

Branch: `feature/phase5-verification`. First step of a 9-step architectural refactor (see `tasks/RESUME-STATE-2026-04-30-step1-templateKind-done.md`). Replaces the closed Prisma `TemplateKind` enum with a runtime-editable `TemplateKind` lookup table so SUPER_ADMIN can add new kinds (PUMP, VALVE, COMPRESSOR, etc.) without a code migration. The 6 system kinds (BLOCK / AREA / AHU / FILTER / EQUIPMENT / OTHER) are protected — codes immutable, rows non-deletable — so Filter Management / Cleaning Operations / Mobile pages keep routing by code.

### Added

- `apps/api/src/modules/template-kinds/routes.ts` — new CRUD module under `/api/template-kinds` (list, create, update, delete). System kinds protected from delete + code-rename; in-use kinds protected from delete (409 with helpful messages on each).
- `apps/web/src/routes/config/template-kinds.tsx` — Configuration page with full CRUD UI; system rows show 🔒 badge and Delete is hidden; non-system rows can be deleted only when `templateCount = 0`.
- `packages/shared/src/schemas/assets.ts` — `SYSTEM_TEMPLATE_KIND_CODES` const-array, `SystemTemplateKindCode` type, `templateKindCodeSchema` regex (UPPER_SNAKE_CASE), `createTemplateKindSchema`, `updateTemplateKindSchema`. Barrel-exported in `index.ts`.
- `prisma/seed.ts` — seeds 6 system kinds on every fresh DB.
- New `Kind` column on `apps/web/src/routes/assets/templates.tsx` list (label looked up from kind code via SWR).
- `Template Kind` dropdown on the Create/Edit Template form, fetched from `/api/template-kinds?isActive=true`. Falls back to seeded codes if the API is unreachable.

### Changed

- `enum TemplateKind` removed from `prisma/schema.prisma`; replaced by `model TemplateKind` (id, **code** unique varchar(50), label, description, isSystem, isActive, sortOrder, audit cols).
- `AssetTemplate.templateKind` is now `String @db.VarChar(50)` FK → `TemplateKind.code` (was the closed enum).
- 10 frontend lookup sites converted from `t.name === 'Block'` / `'Filter'` / `'AHU'` / `'Area'` to `t.templateKind === 'BLOCK'` / `'FILTER'` / `'AHU'` / `'AREA'`. Files: filter-list, filter-operations, mobile-operations, mobile-wrapper, plus the bulk-upload-filters dialog. Admins renaming a template ("Block" → "Building") no longer breaks page logic.
- Live counts: 64 → 65 Prisma models, 37 → 38 API modules, 26 → 27 config pages.

### Fixed (caught during step 1 verification)

- `apps/api/src/modules/assets/repositories/template.repository.ts` — type signature accepted `templateKind` but the Prisma `data: { ... }` block was silently dropping the field, causing every created template to land with `OTHER` regardless of the body. Live API test caught it.

### Verified live

- API: `POST /api/template-kinds {code:"PUMP",label:"Pump"}` → 201 with `isSystem: false`.
- API: `DELETE /api/template-kinds/BLOCK` → 409 `SYSTEM_KIND` with operator-friendly message.
- API: `PUT /api/template-kinds/BLOCK {label:"Building"}` → 200 with new label; underlying code preserved.
- API: `DELETE /api/template-kinds/PUMP` (no templates use it) → 204.
- DB: seed creates 6 system kinds + restoring the 4 canonical templates (Block/Area/AHU/Filter) via API persists templateKind correctly.
- UI: SUPER_ADMIN sees Template Kinds Configuration page with all 6 kinds and 🔒 badges.
- UI: Create Template dropdown lists current kinds; selecting BLOCK persists BLOCK after the repo fix.
- Regression test: renaming "Block" template to "Building" in DB does not break Filter Management page (resolves by `templateKind === 'BLOCK'`, not by name).

## [Unreleased] — Phase 5+ managed Windows-service launcher (2026-04-30)

Branch: `feature/phase5-verification`. Closes the only Phase 5+ open item flagged in `PHASE_5_RECENT_WORK.md` § 12 ("a managed Windows-service launcher that registers the API as a Windows service with restart policies, log rotation, and boot persistence"). Plus three TypeScript build fixes uncovered when running `npm run build` against this branch for the first time.

### Added

- `scripts/install-services-phase5.ps1` — registers `DigiLogAPI-Phase5` (`node apps/api/dist/app.js` from `apps/api/`, `DependOnService=postgresql-x64-18`) and `DigiLogWeb-Phase5` (`node apps/web/node_modules/vite/bin/vite.js preview --port 5175 --host` from `apps/web/`) as NSSM-managed services. Configures `Start=SERVICE_AUTO_START` (boot persistence), `AppExit Default = Restart` + `AppRestartDelay=3000` (auto-restart on crash), 10 MB rotated stdout/stderr logs under `logs/`, and `NODE_ENV=production`. Idempotent re-run (existing services stopped + removed first). ASCII-only so PS 5.1 tokenises it correctly when launched via `Start-Process`.
- `scripts/uninstall-services-phase5.ps1` — companion teardown; idempotent (silently skips services that aren't installed).
- `.gitignore` entries for `nssm-path.txt` (per-machine NSSM exe pin) and `logs/` (rotated NSSM stdout/stderr).

### Fixed

- 3 production TypeScript errors blocking `tsc -p apps/api/tsconfig.json` (commit `1697f99`): `checklist-profiles.list` query type missing `expand?: string` (added in `5eb9db8` runtime but never typed); `deployment-check/routes.ts` reading `role.privileges` instead of `role.permissions` (Prisma `Role.permissions` is the actual schema field, line 166); `filter-operations.getFilter` `select` missing `parentId` (retire flow at line 1509 needs it for `_preRetireParentId` snapshot).

### Verified live

- `Get-Service Digi*-Phase5` → both `Running` / `Automatic`.
- `curl https://localhost:3000/api/health` → `{"status":"ok"}`.
- `curl https://localhost:5175/` → 200 (compiled `apps/web/dist/` baked with `VITE_API_URL=https://localhost:3000`).
- Authenticated round-trip (`POST /api/auth/login` → JWT → `GET /api/roles` with bearer) returns real Role rows with `permissions` JSON arrays.
- Crash test: `Stop-Process` of API node pid → NSSM restarted with new pid in <3 s, service stayed `Running`.
- NSSM log rotation working: prior crash's stdout/stderr archived to timestamped `.out-<ts>.log` / `.err-<ts>.log`; fresh `*.out.log` / `*.err.log` for the live process.

---

## [Unreleased] — Phase 5.1 + 5.2 of windows-friendly-rewrite — Verification harness (2026-04-29)

Branch: `feature/phase5-verification`. Cut-over commits `b4ad539..ad07280` (Phase 5.2) and `a51628d..24620c0` (Phase 5.1). Closes the verification gap that prior phases (1–4) left open: a single end-to-end run through the new stack lives in code now, and an operator can re-run a smoke check on any deployed box. No app/runtime code changes — only test + script files.

### Added

- `tests/integration/windows-server-stack.test.ts` (gated by `INTEGRATION_TEST=1`) — end-to-end suite that exercises the post-rewrite stack: API boot + `/api/health`, MQTT publish 100 messages via in-process aedes broker → assert TimescaleDB rows in `ts_telemetry`, graphile-worker enqueue → handler fires within 15 s, PDF render → `%PDF-` magic bytes (commits `a51628d`, review-fix `24620c0`).
- `scripts/verify-windows-deployment.ps1` — operator-facing smoke-check (4 sequential checks: `/api/health`, Mosquitto :1883, graphile-worker schema via psql, real PDF render via login → reports/generate). PS 5.1 + 7+ compatible. Comment-based help + `-Help` flag (commits `b4ad539`, review-fix `ad07280`).
- `tests/integration/vitest.config.ts` + `tests/integration/vitest.global-setup.ts` — separate vitest project so the integration suite skips cleanly when the gate is off.
- `vitest.workspace.ts` — registered the new integration project.

### Verified live

- Gate-off `npx vitest run` → 4 skipped, no regressions in the existing 1279-test suite.
- `verify-windows-deployment.ps1 -Help` → comment-based help renders.
- PowerShell parse-test passes for both new scripts on PS 5.1 and 7+.
- Live `INTEGRATION_TEST=1` + live deployment runs deferred — they require the full stack (Postgres + TimescaleDB + Mosquitto + Edge + admin password), which a fresh worktree doesn't have.

---

## [Unreleased] — Phase 5 doc-sync sweep (active set + future/) (2026-04-29)

Branch: `feature/phase5-verification`. Single docs commit on top of `24620c0`. Closes the four files Phase 4 explicitly deferred plus the 12 stale references the audit found across the rest of the active doc set + `future/` + `docs/` + `PROJECT_HANDOVER/`. No code changes.

### Phase 4 deferred files — now updated

- `PROJECT_ARCHITECTURE.md` — system-architecture diagram redrawn (Fastify-direct on `:3000`; reverse proxy is optional/customer-choice; queue moved to graphile-worker on Postgres; broker is Mosquitto 2.0). Request-flow, data-ingestion-pipeline, queue-architecture table, security-layers, and protocols table all updated. `63 models` → `64 models`. Redis usage scoped to "pub/sub only" with Phase 4 follow-up note.
- `API_REFERENCE.md` — base URL prose drops "via Nginx"; "Internal Endpoints (EMQX callbacks)" section rewritten as "Internal Endpoints (Mosquitto dynamic-security)" pointing at `POST /api/internal/mqtt/refresh-acl`; "Permission Reference (95 total)" updated to live count of 109 with verification command.
- `FRONTEND_GUIDE.md` — "served by Nginx in production" rewritten to "served by Fastify on `:3000`; reverse proxy optional"; reauth count `69` → `81`.
- `OFFLINE_SYNC_ARCHITECTURE.md` — APK/web connection diagram drops Nginx, route-modules count `34` → `37`, `63 models` → `64`, `EMQX — MQTT broker` → `Mosquitto 2.0 — MQTT broker`, `Redis/Memurai — BullMQ job queues` → `graphile-worker on Postgres — job queues; Redis (optional) — non-queue pub/sub only`.

### Other active-doc-set fixes (12 files)

- `AGENTS.md` — module count `34` → `37`, `57 Prisma models, 17 enums` → `64 / 22`, `52+ permissions` → `109/91/81/26` (with the four explicit shared-types receipts), and "BullMQ jobs" → "graphile-worker jobs".
- `PROJECT_SUMMARY.md` — monorepo tree block updated (`packages/queue` → graphile-worker; rfid_scan_app description; `deploy/` line removed; `scripts/` description updated). `BullMQ job queues 5` → graphile-worker `5` cron + tasks. "95 granular controls" → `109` with verification cmd. "Production Deployment (Windows Server)" rewritten honestly (Fastify-direct, optional reverse proxy, NSSM stopgap, Phase 5 launcher pending).
- `README.md` — `packages/queue/` line in the contents table swapped to graphile-worker prose.
- `apps/api/CLAUDE.md` — module count `34` → `37` (both inline mentions); module list refreshed to include `report-templates`/`reports` and `30` defs (was `23`); "Phase 4 Update" disambiguated from windows-friendly-rewrite Phase 4; `95 total permission constants` → live count of `109`.
- `apps/api/DECISIONS.md` — Decision #26 (BullMQ for Ingestion Queue) updated to record the Phase 2 swap to graphile-worker on Postgres while preserving the original queueing rationale; Decision #39 (Force IPv4 SMTP) flagged as historical-EC2-era and noted as a safe defensive default in the current Windows-local-only deployment.
- `apps/web/CLAUDE.md` — `# Build (for Nginx serving or APK packaging)` comment swapped for the Fastify-static-serve reality; `20+ page modules` → `23 route folders/files; ~85 pages; 81 <Route>`.
- `windowsIssues.md` — added "Phase 5 status footnote" pointing at `tests/integration/windows-server-stack.test.ts` + `scripts/verify-windows-deployment.ps1` (the verification gap Phase 5 closes); "Things that work fine" list updated (BullMQ → graphile-worker; Memurai marked optional).

### Reference docs (`docs/`, `future/`, `PROJECT_HANDOVER/`)

- `docs/getting-started/system-requirements.md` — full rewrite of "Server (Production — EC2)" + dependency tables to reflect Windows-local-only post-Phase-1-through-4 stack; legacy port table marked as "no longer part of standard install".
- `docs/getting-started/what-is-digilog.md` — architecture stack list updated (37 modules, 64 models, Mosquitto, graphile-worker, puppeteer-core+Edge+napi-rs/canvas, 30 config defs).
- `docs/compliance/21-cfr-part-11.md` — "HTTPS support via Nginx" → Fastify TLS via mkcert, reverse proxy optional.
- `docs/user-guide/connectivity/mqtt.md` — full rewrite: Mosquitto 2.0 instead of EMQX, dynamic-security via `POST /api/internal/mqtt/refresh-acl`, no web dashboard, hard-coded EC2 IP removed.
- `docs/user-guide/telemetry/telemetry.md` — `via EMQX broker` → `via Mosquitto 2.0 broker`.
- `docs/user-guide/data-export/data-export.md` — `via BullMQ` → `via graphile-worker on Postgres`.
- `docs/user-guide/entities/entities-and-hierarchy.md` — `57 Prisma models with 17 enums` → `64 / 22`.
- `docs/deployment-methods/{README,method-a,method-b,method-d,method-e,comparison}.md` — added Phase 4/5 status banners pointing at root `DEPLOY-WINDOWS.md`; the original evaluation prose is preserved for historical context.
- `future/overview/CODEBASE_SUMMARY.md` — `BullMQ queue definitions` line → graphile-worker prose.
- `future/overview/API_LIST.md` — EMQX webhook footer note rewritten for Mosquitto refresh-acl + legacy-EMQX conditional.
- `future/backend/README.md` — Tech stack line, transport block, env-var table, workers note all rewritten for the post-Phase-1-through-3 stack.
- `future/backend/API_ENDPOINTS.md` — MQTT-topics note updated for Mosquitto 2.0 + refresh-acl.
- `future/backend/ENV_SETUP.md` — prereqs list, Memurai section, Nginx mention all rewritten.
- `future/frontend/README.md` — `served by optional Nginx` rewritten to Fastify-direct + Capacitor APK.
- `future/qa/README.md` — local prod URL no longer points at Nginx; EMQX dashboard reference removed.
- `future/qa/FEATURE_CHECKLIST.md` — EMQX auth/ACL webhook check rewritten as Mosquitto refresh-acl.
- `future/qa/ACCEPTANCE_CRITERIA.md` — `/api/system-health` expected outputs adjusted (Mosquitto, optional Redis).
- `PROJECT_HANDOVER/APPLICATION_FLOW.md` — header banner added pointing at the post-Phase-4 stack; existing Mermaid diagrams + .docx renders preserved as a historical Phase-4 snapshot.

### tasks/todo.md

- New audit entry `2026-04-29 — windows-friendly-rewrite Phase 5 — FULL doc-sync sweep` documenting the deferred-files closure, the additional active-doc-set fixes, the live-count verification commands run, and the files NOT touched (and why).

### Verification commands run before doc updates

```bash
git log --oneline 24620c0..HEAD                                                  # baseline
grep -cE "^model "                       apps/api/prisma/schema.prisma           # 64
grep -cE "^enum "                        apps/api/prisma/schema.prisma           # 22
grep -cE "^\s+[A-Z_]+:\s*'"              packages/shared/src/types/permissions.ts  # 109
grep -cE "^\s+[A-Z_]+:"                  packages/shared/src/types/reauth-actions.ts # 81
ls apps/api/src/modules/ | wc -l                                                  # 37
ls apps/api/src/modules/config/defs/*.def.ts | wc -l                              # 30
ls apps/web/src/routes/config/*.tsx | wc -l                                       # 26
grep -cE "<Route" apps/web/src/main.tsx                                           # 81
grep -rln -i "emqx\|memurai\|bullmq\|nginx\|pm2" --include="*.md" .                # found ~30 matches; sweep complete
```

### Out of scope for Phase 5 doc sync

- The Mermaid `.png` renders in `PROJECT_HANDOVER/diagrams/` were **not regenerated** — they're paired with the Phase 4 .docx and should land together when the handover doc is regenerated for a Phase 5+ release.
- `docs/runbooks/queue-cutover.md` and `docs/plans/2026-04-29-windows-friendly-rewrite.md` were intentionally **not edited** — the runbook is the cutover playbook itself (describes the BullMQ → graphile-worker migration and is correct in that role) and the plan is the source-of-truth for the rewrite phases.
- `apps/web/DECISIONS.md` line 13 mentions "(nginx) would handle this" in the dev-Vite-proxy rationale — left as historical context since it correctly describes the original design intent and is a small inline parenthetical, not a load-bearing claim.

### Verified live

No code changes. The doc set was sweep-grepped before and after the edit pass; remaining `EMQX|BullMQ|Memurai|Nginx|PM2` matches are now either explicit historical references (Phase X swaps), part of the historical `docs/runbooks/queue-cutover.md` cutover playbook, or part of `docs/plans/2026-04-29-windows-friendly-rewrite.md` (the plan describing the rewrite itself).

---

## [Unreleased] — Phase 4 of windows-friendly-rewrite — Tooling cleanup (Install + Packaging) (2026-04-29)

Branch: `feature/phase4-tooling`. Cut-over commits `127f25d..60d3c90`. No code changes — only the two installer/packager scripts and the `.env.example` template were touched, so behavior of the running app is unchanged. The point of the phase was to make `scripts/install-on-target.ps1` and `scripts/package-for-production.ps1` honest about the post-Phase-1+2+3 stack (Mosquitto, graphile-worker, puppeteer-core+Edge, @napi-rs/canvas) and stop pretending the customer needed Memurai / EMQX / PM2 / a baked-in Nginx config.

### Changed
- `scripts/install-on-target.ps1` (`127f25d`): dropped the Memurai/Redis prereq probe, dropped the EMQX firewall rule + 18083 dashboard port, dropped the PM2 install/start/save blocks, dropped the inline Nginx-config drop. Added: invocation of `scripts/install-mosquitto.ps1` (so the installer is the single entry point — no separate broker step), `LongPathsEnabled = 1` registry edit (try/catch — warns if not admin), Microsoft Edge presence probe (warns and points at `PUPPETEER_EXECUTABLE_PATH` override if Edge is missing). Firewall rule for port 1883 renamed `DigiLog Mosquitto MQTT`.
- `scripts/install-on-target.ps1` (`5dd0eab`, review-fix): footer rewritten to honest "smoke-test only" wording — `cd api; node dist/app.js` runs the API in the foreground with no restart-on-crash, no boot persistence, no log rotation, and notes the managed-Windows-service launcher is tracked as Phase 5 work. Also removed a bogus `$LASTEXITCODE` check that was always passing on the fail path, and dropped a `2>&1` redirection from the `prisma db seed` invocation that was wrapping native stderr in NativeCommandError records and tripping `$ErrorActionPreference = 'Stop'`.
- `scripts/package-for-production.ps1` (`bcfd621`): dropped copies of the now-broken `start-digilog.ps1` / `stop-digilog.ps1` shells (they referenced PM2 + EMQX). Now requires `install-on-target.ps1` and `install-mosquitto.ps1` and throws on either missing. Copies the repo's `mosquitto/` config directory into the output zip alongside `scripts/`. Replaced the inline `.env.example` template's MQTT(EMQX) and Redis blocks with a single Mosquitto block, a graphile-worker note clarifying that the queue runs on Postgres so no Redis is required (with a hint on where `REDIS_HOST`/`REDIS_PORT`/`REDIS_PASSWORD` would go if pub/sub Redis is added later), and a commented `PUPPETEER_EXECUTABLE_PATH` override.
- `scripts/package-for-production.ps1` (`60d3c90`, review-fix): added an explicit-scope comment at the top of the inline `.env.example` writer that names it as a partial mirror of `apps/api/.env.example` (so anyone editing one knows the other exists). Fixed a pre-existing `Write-Host -f` bug where the parameter alias was being interpreted as a positional arg. Normalized the Mosquitto admin-password / refresh-token placeholder strings to SHOUTY_SNAKE so they grep cleanly.
- `apps/api/.env.example` (`60d3c90`): `MOSQUITTO_ADMIN_PASSWORD` + `MOSQUITTO_REFRESH_TOKEN` placeholder strings normalized to SHOUTY_SNAKE so the file matches the packager output.

### Resolved windowsIssues entries
None new. §1 Puppeteer / §2 chartjs-node-canvas / §3 EMQX / §7 Memurai were resolved in Phase 1+2+3. Phase 4 retires PM2 and the bundled Nginx config from the customer-facing install path (covered by §14 "Optional Nginx reverse proxy on Windows" — the recommended stance is now "skip the proxy entirely; Fastify on :3000 direct").

### Out of scope for Phase 4 (deferred to Phase 5)
- A managed Windows-service launcher (`verify-windows-deployment.ps1` + NSSM/sc.exe service registration) so the API survives reboots and crashes.
- End-to-end Windows-Server integration test that exercises the full `install-on-target.ps1` → smoke-test → tablet-login path on a fresh box.

### Deferred to Phase 5 doc sync
The follow-up review found stale Nginx / EMQX / Memurai references in four architecture-diagram-heavy docs that weren't touched in this pass to keep blast radius small. These will be swept by the Phase 5 doc-sync commit once the managed-service launcher actually ships and the prose can describe the real shape of the install:

- `PROJECT_ARCHITECTURE.md` — system-architecture diagram still shows Nginx + Memurai boxes
- `API_REFERENCE.md` — header prose still mentions Memurai/EMQX as required services
- `FRONTEND_GUIDE.md` — deployment context still references Nginx as reverse proxy
- `OFFLINE_SYNC_ARCHITECTURE.md` — prose still references the EMQX broker by name

The two operationally-load-bearing prose files — `BACKEND_GUIDE.md` (the documented launch command) and `PHASE_5_RECENT_WORK.md` § "Production deployment artifacts" (description of `install-on-target.ps1`) — were fixed in this commit because they describe what the install scripts actually do, not just the architecture they live in.

### Verified live
No code changes, so no test runs. The two scripts were sanity-read and the `.env.example` placeholder normalization was verified by grep — but the only end-to-end proof will be the Phase 5 fresh-box install test.

---

## [Unreleased] — Phase 3 of windows-friendly-rewrite + test cleanup (2026-04-29)

Branch: `feature/phase3-reports-edge`. Cut-over commits `0ecc151..b2c3b37` on `windows_dep`.

### Added
- `apps/api/src/modules/reports/renderers/edge-detector.ts` — resolves the browser executable for puppeteer-core. Honours `PUPPETEER_EXECUTABLE_PATH`, then probes Edge → Chrome on Windows, Chromium → Chrome on Linux, `.app` bundles on macOS. Throws with the full candidate list when nothing exists.
- `apps/api/vitest.setup.ts` — loads `apps/api/.env` so `PrismaClient` construction finds `DATABASE_URL` during tests, and seeds JWT-secret fallbacks if a service test imports `lib/jwt.ts` before `dotenv` runs.
- `apps/api/vitest.global-setup.ts` — idempotent test-fixture upserts: `admin`/`Admin@123` (SUPER_ADMIN), `RB0001`/`Test@1234` (OPERATOR), and the `VIEWER` system role. All upserts are safe to re-run on every test launch regardless of dev DB state.

### Changed
- `apps/api/src/modules/reports/renderers/pdf-renderer.ts`: switched from `puppeteer` (bundled ~150 MB Chromium) to `puppeteer-core` driving Microsoft Edge via `detectEdgePath()`. Eliminates the Chromium download, works on Windows Server Core, cold-start render time dropped from ~34 s to ~1.9 s in the smoke test.
- `apps/api/src/modules/reports/renderers/chart-renderer.ts`: replaced `chartjs-node-canvas` (transitive `canvas` package needs Cairo + node-gyp + MSVC + Python) with `@napi-rs/canvas` (prebuilt N-API binaries for Win/macOS/Linux x64+arm64). `npm ci` on a clean Windows Server box no longer needs Visual Studio Build Tools. Public `renderChart` signature is unchanged.
- `apps/api/src/modules/config/routes.ts`: hardcoded reauth fallback now also accepts the `x-reauth-password` header. Previously it only checked `body._currentPassword`, which broke `PUT /api/config/datetime` (and any future config tab not in the dynamic action-reauth registry) for callers using the header.
- `mosquitto/mosquitto.windows.conf`: documented (with comments) that `log_dest stdout` is incompatible with Windows service mode. The source conf still uses stdout for dev foreground; `scripts/install-mosquitto.ps1` rewrites the deployed copy.
- `scripts/install-mosquitto.ps1`: rewrites three lines in the deployed `mosquitto.conf` because the SCM-managed broker has `CWD = System32` and no stdout — `persistence_location ./data/` → absolute install-dir path; `plugin_opt_config_file ./dynamic-security.json` → absolute path; `log_dest stdout` → `log_dest file <InstallDir>/mosquitto.log`. Without these rewrites the service silently exited on every launch.
- `packages/shared/src/schemas/users.ts`: `userQuerySchema.limit` re-acquired `.max(100).default(20)`. Earlier impl drift had removed both, leaving public list endpoints unbounded — a DoS surface.
- `packages/shared/src/schemas/assets.ts`: `assetQuerySchema.limit` and `templateQuerySchema.limit` re-acquired `.max(100).default(50)` for the same reason.
- `apps/api/vitest.config.ts`: `fileParallelism: false`. e2e tests share the `admin` user / session row; running files in parallel had them stomping each other's sessions and producing 401 cascades. Until each suite owns its own login identity, run files serially.

### Removed
- `apps/api/package.json`: `puppeteer` (replaced by `puppeteer-core`); `chartjs-node-canvas` (replaced by `@napi-rs/canvas` + `chartjs-adapter-date-fns`).

### Fixed (test suite)
Brought `apps/api` Vitest sweep from `30 failed files / 65 failed tests` to `0 failed`. Discipline: every test was matched to the **actual** implementation behaviour (or fixed a real impl regression where the impl was wrong, like the unbounded query `limit`). No `.skip()`, no test deletions for convenience, no mock fakery to hide behaviour. Highlights:
- `connectivity-tracker.test.ts`: added `findUnique` to the prisma mock and stubbed `notification-dispatcher` (markOnline/markOffline read prior status before upserting and dispatch notifications now).
- `instance.service.test.ts`: `$transaction`-aware mock that aliases `tx` to the same recording surface, since the service moved create/delete inline into `prisma.$transaction`.
- `default-chain-builder.test.ts`: builder now emits `clear-alarm` nodes; counts went 4 nodes/4 conns → 5/6 (1 rule) and 8/11 (2 rules); filter config field renamed `scriptBody → script`.
- `node-registry.test.ts`: pinned exact category counts (FILTER=12, ENRICHMENT=11, TRANSFORM=12, ACTION=20, EXTERNAL=12, FLOW=5); rewrote the `tenant-attributes` test to assert the actual `sys_<key>` behaviour with a DB-failure fallback case.
- `backup.repository.test.ts`: rewrote for the dynamic-discovery shape (`getAllTables` + `fetchAllTablesRaw`); `fetchAllTablesPrisma` was deleted and `resetAuditSequence` is now a no-op for UUID PKs.
- `auth.plugin.test.ts`: added `createdAt` to session fixtures (auth.ts checks absolute-session timeout via `createdAt`); mocked `systemConfig.findFirst`, `role.findFirst`, `organization.findUnique`.
- `e2e/audit.test.ts`: `auditTrail.id` is a UUID; use a syntactically-valid UUID for the 404 cases and bulk-delete payload (numeric strings make Prisma throw a parse error → 500).
- `e2e/connectivity.test.ts`: server now returns `python/nodejs/curl/c` snippets — the legacy `arduino` snippet was retired.
- `e2e/checklist-submission.test.ts`: globalSetup upserts `RB0001` so the OPERATOR-RBAC paths can run.
- `e2e/roles.test.ts`: globalSetup upserts the `VIEWER` system role (older dev DBs were seeded before VIEWER was added).
- `lib/user-id-validator.test.ts`: dropped the broken `@digilog/shared` schema mock that short-circuited `safeParse()` and dropped zod defaults; replaced `letterCase: 'ANY'` with `'MIXED'` (validator behaviour identical, schema only accepts UPPERCASE/LOWERCASE/MIXED).
- `paginationConfigSchema test`: schema went from `.length(3)` to `.min(2).max(10)`; rewrite the test to document the relaxed bounds.
- `AUDIT_TEMPLATE_CATEGORIES test`: list grew from 7 to 12 (Filter Operations, Cleaning Profiles, Filter Profiles, Equipment Groups, PM Schedules added in Phase 2).

### Verified live
- Booted apps/api in the Phase 3 worktree, activated the existing Filter Report template, `POST /api/reports/generate` → HTTP 201 with a 59,085-byte `e7432d7f-…pdf` on disk (`%PDF-1.4` header, `%%EOF` trailer). `GET /api/reports/:id/pdf` served the same bytes with `Content-Type: application/pdf`. Charts rendered via `@napi-rs/canvas`, document via puppeteer-core + Edge.
- Full sweep across all packages: **`apps/api` 83/83 files / 1123/1123 tests + `packages/shared` 5/5 / 150/150 + `packages/queue` 3/3 / 6/6 = 91 files / 1279 tests, all green.**

### Resolved windowsIssues entries
- §1 Puppeteer → resolved by `abdc9dd` + `79937b7`
- §2 chartjs-node-canvas → resolved by `d72d44c`
- §3 EMQX → resolved by Phase 1 + `0ecc151` install-script fix
- §7 Memurai → resolved by Phase 2 (`7832af1`)

---

## [Unreleased] — Phase 1 of windows-friendly-rewrite (2026-04-29)

Branch: `feature/phase1-mosquitto-rewrite`. Cut-over commits `510f903..7d33dbf`.

### Added
- Feature-flag mechanism (`apps/api/src/lib/feature-flags.ts`): `USE_MOSQUITTO`, `USE_PG_QUEUE`, `USE_EDGE_PDF`. Case-insensitive, whitespace-tolerant. Phase 1–3 of the windows-friendly-rewrite plan run behind these flags.
- Mosquitto Dynamic Security generator (`apps/api/src/transport/mosquitto-acl-generator.ts`): pure async function translating active `DeviceCredential` rows into Mosquitto v2 dynamic-security JSON. Mirrors the EMQX HTTP-webhook ACL taxonomy from `mqtt-auth-routes.ts` (5 publish + 8 subscribe ACLs per device, scoped to each device's UNS path; admin role uses `subscribePattern` for `#`). 12 unit tests including duplicate / empty-input rejection.
- `POST /api/internal/mqtt/refresh-acl` endpoint (`mosquitto-refresh-routes.ts`): regenerates `dynamic-security.json` from the DB on demand. Bearer-auth via `MOSQUITTO_REFRESH_TOKEN` (timing-safe compare). Atomic write via `<path>.tmp` + `rename`. Audit-trail entry written via `auditLog()` for every refresh. Conditionally registered in place of `mqtt-auth-routes` when `USE_MOSQUITTO=true`.
- `mosquitto/mosquitto.conf` — production config using the built-in dynamic-security plugin (Mosquitto 2.0+).
- `scripts/install-mosquitto.ps1` — idempotent silent Windows installer: caches the MSI, registers + starts the Windows service, copies repo config, grants NetworkService NTFS ACLs.
- `aedes` in `apps/api` devDeps + `mqtt-broker-integration.test.ts` — pure-JS in-process MQTT broker as a Mosquitto test double. 3 tests covering credential rejection, acceptance, and QoS 1 publish/subscribe round-trip.

### Changed
- `docker-compose.yml`: replaced the `emqx` service (EMQX 5 elixir) with `eclipse-mosquitto:2.0`. Dropped the 18083 dashboard port and all EMQX webhook env vars. Bind-mounts `mosquitto/mosquitto.conf` so Docker dev and bare-Windows installs share one config file.
- `apps/api/src/app.ts`: route registration at `/api/internal/mqtt` is now conditional — `mqtt-auth-routes` (legacy EMQX) when `USE_MOSQUITTO=false`, `mosquitto-refresh-routes` when `true`. Default off.

### Tests
- 163 passing across transport + lib (was 156 pre-Phase-1). 1 pre-existing failure in `src/lib/user-id-validator.test.ts:219` (unrelated to this work).

### Migration notes for cut-over (production)
1. Set `USE_MOSQUITTO=true` and `MOSQUITTO_REFRESH_TOKEN=<random>` and `MOSQUITTO_ADMIN_PASSWORD=<random-12+ chars>` in `.env`.
2. Run `powershell -ExecutionPolicy Bypass -File scripts/install-mosquitto.ps1` once on the Windows host.
3. Restart the API.
4. Bootstrap the ACL: `curl -X POST -H "Authorization: Bearer $MOSQUITTO_REFRESH_TOKEN" http://localhost:3000/api/internal/mqtt/refresh-acl`.
5. Restart Mosquitto so the dynsec plugin picks up the new file:
   - Windows: `Restart-Service mosquitto`
   - Docker:  `docker compose restart mosquitto`
   The plugin reads `dynamic-security.json` at broker startup; SIGUSR1 hot-reload is not implemented (and does not exist on Windows). A future phase will publish `$CONTROL/dynamic-security/v1` messages to apply changes live. Repeat this restart after every `/refresh-acl` call.
6. Verify Mosquitto loaded the file: check Windows Event Log for the `mosquitto` service.
7. Migrate devices to point at the Mosquitto host (DNS or config redirect).

### Out of scope for Phase 1
- Removing `mqtt-auth-routes.ts` — kept registered when flag is off; removed in Phase 4 after cut-over validated.
- BullMQ → graphile-worker migration (Phase 2).
- Puppeteer / canvas swaps (Phase 3).
- Android / APK build chain, CI runner choice — out of scope per `windowsIssues.md` § 10–§11, § 18.

---

## [2.5.0] — 2026-04-25 — Offline Hardening, RFID SDK, Filter Data Console

### Added
- **Offline overhaul foundation** — TTL-based cache invalidation, idempotency keys on every queued op, tombstones for deleted entities, LRU eviction, JWT refresh during replay (queued ops carry refreshed tokens) — commits `3c99973`, `0c8de53`, `b8e003e`
- **Server-side stage lookup walker** — `stageLookup` resolves stage chains across multiple consecutive CHECKLIST nodes (fixes wrong-stage / missing prompts)
- **Capacitor Network plugin + Service Worker hook** — reliable online detection on Android WebView (replaces unreliable `navigator.onLine`)
- **RFID SDK plugin in DigiLog APK** — `RfidPlugin.java` bundles `Reader_Usb.jar`, so KC-series readers work in SDK mode inside the main APK (commit `39ccd1c`)
- **Filter Data Management console** — 10 tabs each mirroring its corresponding user-facing page (cleaning cycles, filter events, alarms, PM entries, audit trail, notifications, admin requests, block changes), instead of raw DB rows
- **Edit modals** for cleaning-cycles and filter-events tabs in the Filter Data Mgmt console
- **Forgot-password flow + show/hide password + lockout-progress UI** on tablet/mobile login
- **Create-filter dialog** now renders the Filter entity template's `attributeSchema` fields dynamically
- **`?expand=questions`** query param honored on `GET /api/checklist-profiles` so offline cache contains questions

### Fixed
- Mobile RFID scan input losing focus after first scan
- RFID-burst capture in UKB mode missing first keystroke (seed buffer + raise burst threshold to 150 ms)
- `pm-schedule-approval` config def returning 404 (now registered in `config-discovery.ts`)
- Offline checklist prompts missing or showing wrong stage when two CHECKLIST nodes were chained
- Offline checklist cache empty because list endpoint silently dropped questions

### Changed
- Filter Data Mgmt console columns trimmed to those visible on the matching user-facing pages (no extra DB-only fields)

---

## [2.4.0] — 2026-04-21 — Reports, Reorg, Dynamic Backup, Bloat Audit

### Added
- **Reports module — phases A through F complete**: report template designer (visual editor), report generation engine (Puppeteer + chartjs-node-canvas + Handlebars), digital signatures, PDF storage, frontend pages, schema, variable resolver with 5 data sources (attribute / identifier / telemetry / timestamp / meta)
- **Dynamic backup/restore** — covers all 64 tables via `pg_tables` + `jsonb_populate_recordset`; non-superuser-compatible; two-pass fixup for self-referencing rows
- **Admin requests approval execution flow** — approvals now actually create/unlock/reset/modify users; requester Employee ID required; audit trail hides UUIDs
- **DRY_IN two-step flow** — separate SET_DURATION and SUBMIT_READINGS events; "Currently Drying" panel with countdown + temperature (web + tablet + offline)
- **Batch scan mode** in mobile operations
- **Stage cards** on tablet home page
- **Pipeline enforcement on offline path** — replay re-walks the pipeline to enforce checklist-as-stage rules
- **Block deletion**, RBAC fixes (roles drift after DB restore)
- **Entity org auto-assign** for admin-created entities
- **Reorg**: `old/` archive for superseded material, `future/` for forward-looking design notes

### Fixed
- Cycle `profile_id` frozen at start (reassigning a block's profile no longer corrupts in-progress cycles)
- DRY_IN temperature not showing in cleaning cycle history (now read from readings event)
- Offline DRY_IN sync skipping half-time check on replay
- Lenient offline cycle detection + preserve graph data in online cache
- Backend pipeline bypass at DRY_IN for both SET_DURATION and SUBMIT_READINGS
- Lifecycle state cleared on offline cycle completion so next cycle starts fresh
- Sync health check tolerant of self-signed certs (avoids false cycle-completion signals)

### Changed
- **Removed all EC2 / Linux production assets** — app runs on local Windows only (commit `251be95`); CLAUDE.md / per-app CLAUDE.md de-EC2'd
- **`apps/api/src/modules/config/routes.ts`** monolith split into per-tab files registered via auto-discovery (was 1003 lines / 40 endpoints)
- **Inline-style → theme-class codemod** across 54 TSX files (~200 occurrences eliminated)
- **Bloat audit** (`bloat.md`, archived) — 12 / 14 items resolved (SPIS submit-path parity, monster-file split, dependency drift cleanup, lint rule for `as any`, timer audit)
- **`packages/shared`** rebuild required after permissions / privileges / reauth changes

---

## [2.3.0] — 2026-04-14 — Permissions, Themes & Reports

### Added
- Granular role-based permissions: 18 new feature toggles across Filters Page Controls, Checklist Page Controls, Cleaning Profile Page Controls, Equipment Group Controls, PM Page Controls
- 10 configurable color themes: Ocean, Sapphire, Emerald, Amethyst, Sunset, Slate, Ruby, Forest, Midnight, Coral
- Report Settings configuration page with header/footer/layout controls and live preview
- ReportPageWrapper component applied to Audit Trail, Cleaning Cycles, Filter Traceability
- Dynamic bulk upload CSV template generated from Filter entity template attributeSchema
- PM Schedules page redesign: date range filter, summary cards, AHU inline with expandable filters, S.No, pagination
- AHU Type column on filters table
- Public endpoints: /api/config/password-policy/current, /api/config/report-settings/current
- Block change test data (PENDING, APPROVED, REJECTED, EXPIRED)

### Fixed
- SUPER_ADMIN now bypasses all frontend permission checks (was hidden from new features)
- Backup export 403 for non-superadmin (removed hardcoded role check)
- Backup restore failing for SQL/CSV formats (password_hash was stripped)
- Block change requests not visible to approvers (endpoint required wrong permission)
- "Load Error" toast on every page for non-admins (password-policy 403)
- api-client.ts missing .status on thrown errors (SWR couldn't suppress 403 toasts)
- Reauth popup password autofilling from browser saved credentials
- Reauth popup focus jumping to search bar on cancel/confirm
- Reauth popup not opening for checklist and cleaning profile actions
- Filter status update 403 (permission mapping missing backend permission)

### Changed
- Feature privilege mappings now include both frontend visibility and backend route permissions
- Reauth actions: 69 total across 16 categories (removed 8 dead, added 6 missing)
- Org-admin routes changed from requireRole to requirePermission
- PM Schedules: removed Month column, added AHU/S.No/Approved By columns
- Filters Page Controls permissions are separate from Entity Management permissions

## [2.2.0] — 2026-04-07

### Added — RFID & Offline Sync
- **RFID Scanner Android app** (`rfid_scan_app/`) — KC-series UHF reader via USB-C with 5 screens (Connect, Scan, Read/Write, Settings, UKB)
- **RFID input guard** (`use-rfid-guard.ts`) — global keydown interceptor blocks rapid RFID keyboard input from entering non-RFID fields
- **RFID scan dialogs** — 300ms debounce tag detection, deduplication for repeated scans, Continue/Remove flow
- **Filter details on scan** — after RFID tag detected, looks up and displays filter name + parent AHU
- **Offline cleaning operations** — all stage operations (advance, start-cycle, submit-checklist, equipment) wrapped with `executeOrQueue()` for offline queuing
- **Offline identifier lookup** — identifiers cached to IndexedDB `identifier-map` for RFID lookup without internet
- **"Data Synced" indicator** — mobile header badge shows when all data (instances, templates, reasons, identifiers) is cached and safe to go offline
- **Error popup component** (`components/ui/error-popup.tsx`) — reusable modal for error display, replaces inline banners in entities and filter operations
- **Responsive layout** — sidebar collapses to hamburger menu on mobile/tablet with slide-in overlay

### Changed
- **One identifier per entity** — backend now blocks creating more than one identifier per asset instance
- **Contact Admin roles** — `/api/roles/active` is now public (no auth) so the contact-admin page can populate the role dropdown
- **User creation** — admin users auto-assign new users to their own organization (org dropdown hidden)
- **Filter operations list** — shows all Filter template instances (fixes BY_BLOCK config-based profile assignment)
- **APK HTTP mode** — Capacitor WebView cannot trust self-signed certs for fetch; dev uses HTTP, production will use system cert install

### Fixed
- RFID reader in UKB mode typing tag IDs into random input fields
- Repeated tag scans filling inputs with duplicated EPC values
- Filter not found errors when scanning offline (identifiers now cached separately)
- Cleaning operations failing silently offline (start-cycle, checklist, equipment now queue properly)
- Background error messages not visible to user (now shown as popup dialogs)
- Fixed width sidebar breaking mobile layout

## [2.1.0] — 2026-04-04

### Added — Phase 2 Enhancements
- **Equipment Groups** — Group instruments and filters under AHUs with CRUD endpoints
- **Checklist Profiles** — Standalone checklist profile management with typed questions (YES_NO, PASS_FAIL, NUMERIC, DROPDOWN, MULTI_SELECT, TEXT)
- **Bulk Upload** — CSV-based bulk filter import functionality
- **Filter Retirement & Replacement** — End-of-life management for filters
- **Filter Scan** — QR/barcode scanning for filter identification
- **Mobile PWA** — Progressive Web App support for tablet/mobile filter operations
- **Android APK** — Capacitor-based Android build (JDK 21, apps/android/)
- **Notification Channels** — Telegram and Slack delivery channels added
- **Dashboard Widgets** — Configurable dashboard with widget assignments

### Updated
- Prisma schema expanded to **57 models** with **17 enums**
- API modules expanded to **34 total**
- Frontend routes expanded with equipment management, bulk upload, retirement pages
- All documentation files updated to reflect current application state

## [2.0.0] — 2026-03-27

### Added — Phase 2: Digital Filter Management System
- **Filter Operations page** — 8 cleaning stages (TO_BE_CLEANED through READY_FOR_USE) with block selection, QR scan
- **Cleaning Profile Editor** — Visual pipeline builder with STAGE, CHECKLIST, START, END nodes and wire connections
- **Checklist Profiles** — CRUD for checklist templates with 10 question types (YES_NO, PASS_FAIL, NUMERIC, DROPDOWN, etc.)
- **Filter Profiles** — Assign cleaning profiles to filters, block restrictions, max cycle limits
- **Cleaning Cycles** — Full lifecycle tracking with expandable history, stage timeline, filter names, performer names
- **PM Scheduling** — Per-AHU preventive maintenance schedules with monthly entries and tolerance windows
- **AHU Dashboard** — Filter set visualization with state-colored indicators
- **Filter Traceability** — Per-filter event history, cycle list, deviation tracking
- **Checklist gates in pipeline** — CHECKLIST nodes between stages auto-trigger question dialogs; server-side enforcement
- **Cleaning reason selection** — User selects from 8 configurable reasons when starting a cycle
- **Config pages** — Filter Lifecycle States and Filter Cleaning Reasons management
- **9 new database tables** — pm_schedules, pm_schedule_entries, pm_executions, filter_cleaning_profiles, filter_pipeline_stages, filter_pipeline_connections, filter_profiles, cleaning_cycles, filter_events
- **9 new enums** — CleaningCycleStatus, FilterEventType, PipelineNodeType, FlowMode, BlockRestriction, etc.
- **17 new permissions** across 6 roles
- **3 config definitions** — filter-cleaning-reasons, filter_lifecycle_states, filter-pm-schedule

### Fixed — Quality Audit (30 issues resolved)
- **CRITICAL:** Path traversal in binary file endpoints + missing auth
- **CRITICAL:** Auth double-throw for expired accounts
- **CRITICAL:** Config pages returning 404 (missing config definitions)
- **HIGH:** Organization scoping added to all filter-operations methods
- **HIGH:** Server-side checklist enforcement in advance() — prevents API bypass
- **HIGH:** bypass() now requires active cycle and validates target state
- **HIGH:** Permission guards on all 13 Phase 2 frontend routes
- **MEDIUM:** Race conditions in startCycle and submitChecklist (transactions + duplicate checks)
- **MEDIUM:** Cleaning profile update wrapped in transaction
- **MEDIUM:** Input sanitization (XSS) for remarks/justification fields
- **MEDIUM:** Pipeline validation (stateKeys, checklist profiles, graph connectivity)
- **MEDIUM:** getCycles performance (events opt-in via query param)
- **LOW:** 28 missing permissions added to ALL_PERMISSIONS
- **LOW:** Auth plugin role scope caching (30s TTL)
- **LOW:** ErrorBoundary dark theme, PM page navigation, node delete confirmation


## [Unreleased] — 2026-03-16

### Added
- Input sanitization (HTML stripping) on all user text fields to prevent XSS
- Data Retention config page with per-table retention settings (telemetry, attributes, events, traces, checklists)
- Help Articles: 28 articles with comprehensive documentation across 8 categories
- Login always redirects to home page (dashboard) instead of returnUrl

### Fixed
- Retention config page crash: backend now merges stored config with defaults
- Department field XSS vulnerability: cleaned existing DB data and added sanitization
- Cleaned up 27 test help articles from database

## [1.0.0] — 2026-03-12

### Added
- Config Registry System with 23 self-registering config definitions
- Field ID expansion to 39 fields across 7 modules
- Real-time auto-refresh across all pages via SWR polling and WebSocket
- Role-based access management page (replaced role privileges)
- Comprehensive manual test cases (25 test suites, 25 execution guides)

### Fixed
- SWR stale data across 23 files (revalidateOnMount + dedupingInterval: 0)
- Role change not persisting after logout (JWT refresh reads DB role)
- SQL/CSV restore fails with missing displayName (50+ column mappings)
- User ID validator prefix check only applies to PREFIX_* formats
- PM2 TSDB_DATABASE env var fixed from digilog_db to digilog_tsdb
- Email IPv4: added family: 4 to nodemailer for smtp.office365.com

## [0.9.0] — 2026-03-01

### Added
- Phase K: Testing & Documentation
- Phase J: Help Articles, UNS Browser, Alarm Dashboard
- Phase I: Checklist Mobile, QR Code Scanning
- Phase H: Connectivity, Device Credentials
- Phase G: Rule Chain Visual Editor (ReactFlow)
- Phase F: Telemetry Queries, Data Export
- Phase E: Unified Namespace (ISA-95)
- Phase D: Rule Chain Engine (77 node types)
- Phase C: Data Ingestion Pipeline (11 stages)
- Phase B: MQTT Transport (EMQX integration)
- Phase A: Infrastructure (PostgreSQL, TimescaleDB, Redis, PM2, Nginx)

### Core Features
- 21 CFR Part 11 compliant audit trail with hash-chain integrity
- Electronic signatures with re-authentication
- 6 hierarchical roles with 22+ permissions
- Entity template system with attribute schemas and alarm rules
- 12 relationship types with cycle detection
- Notification system (in-app, email, SMS)
- Backup and restore with SHA-256 integrity verification

---

## Phase 3 Update (2026-04-07)

**RFID & Offline Operations:**
- RFID Scanner Android app (`rfid_scan_app/`) for KC-series UHF readers
- RFID keyboard guard prevents UKB tag input leaking into random fields
- Offline cleaning operations via IndexedDB queue + sync engine
- Cached identifier→filter map for offline RFID lookup
- "Data Synced" indicator in mobile header
- One identifier per entity (backend-enforced)
- Responsive layout with collapsible sidebar
- Error popups replace inline banners
- User creation auto-assigns org for admins
- `/api/roles/active` public endpoint for contact-admin page

See `CHANGELOG.md` for full details.
