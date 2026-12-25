# DigiLog — API Reference

**Base URL:** `https://<server-ip>:3000/api` (Fastify direct; reverse proxy is optional / customer-choice after Phase 4 of the windows-friendly-rewrite)
**Authentication:** JWT Bearer token (header: `Authorization: Bearer <token>`)
**Content-Type:** `application/json`

**Size limits on every route (2026-12-14):**
- A JSON list (array) of more than 5,000 items anywhere in a request body: 400 `TOO_MANY_ITEMS`, before validation,
  permission and password (SEC-15, DECISIONS #71). Exempt: `POST /api/report-reviews` (bulk-operate since WAPT-43, 2026-12-19, is limited too).
- An upload (multipart/form-data) carries one file and at most 10 form fields of 16 KB each: more answers 413
  `UPLOAD_FORM_TOO_LARGE` (SEC-16, DECISIONS #73). The file size limit is `MAX_FILE_SIZE` (default 5 MB; backup and
  report copy 100 MB).

## Authentication

### Login
```
POST /api/auth/login
Body: { username, password, force?, client? }
Response: { token, user: { id, username, fullName, role, forcePasswordChange }, expiresIn }
```
`force: true` terminates any existing session for this user.
`client: 'tablet'` (sent by the FilterOps app): a role whose tablet access has no `login` is refused with 403 `TABLET_ACCESS_DENIED` before any existing session is touched — so `force` cannot end the user's web session.

### Logout
```
POST /api/auth/logout
Auth: Bearer token
Response: { success: true }
```

### Refresh Token
```
POST /api/auth/refresh
Auth: Bearer token
Response: { token, expiresIn }
```

### Re-authenticate (for sensitive operations)
```
POST /api/auth/verify
Auth: Bearer token
Body: { password }
Response: { success: true } (no token since 2026-12-15, AUTH-11; a wrong password is 401 INVALID_PASSWORD and counts toward the lock)
```
Used by the tablet's sign-once stage prompt to check a password in the dialog. A gated write takes the
PASSWORD itself, in the `x-reauth-password` header or the body field `_currentPassword`
(`lib/reauth-check.ts`; the gate strips `_currentPassword` before the handler runs).

In this file, `Reauth: X` = `enforceReauth(X)`: asked only of the roles the stored policy
(Config → Action Re-auth) lists for X. `Reauth always: X` = `enforceReauthAlways(X)`: asked of
EVERY caller, SUPER_ADMIN included, whatever the policy says. Since OD-01 (2026-10-22) every
action that destroys or rewrites a §11 record or changes the rules is `Reauth always`: audit
edit / redact / delete, every Filter Data Management write (`SUPER_ADMIN_DATA_EDIT`), user
delete and edit, per-user overrides, role create / edit / delete, role permission + sidebar saves,
the LDAP config, backup restore, Block/Area/AHU/filter delete, manual lifecycle moves, and the
re-auth policy save. The web client sends them, takes the 401 REAUTH_REQUIRED and retries signed;
only a file upload (backup restore) is asked up front.

### Get Current User
```
GET /api/auth/me
Auth: Bearer token
Response: { id, username, fullName, email, role, permissions[], scope }
```

### Change Password
```
POST /api/auth/change-password
Auth: Bearer token
Body: { currentPassword, newPassword }
Reauth: CHANGE_PASSWORD
```

### Forgot Password
```
POST /api/auth/forgot-password
Body: { username }
Response: 200 always (prevents user enumeration)
```

---

## Users

### List Users
```
GET /api/users?page=1&limit=20&search=john&status=ENABLED
Permission: USER_READ
Response: { data: User[], total, page, limit, totalPages }
```

### Create User
```
POST /api/users
Permission: USER_CREATE
Reauth: CREATE_USER
Body: { username, fullName, email, password, role, department? }
```

### Update User
```
PUT /api/users/:id
Permission: USER_UPDATE
Reauth always: UPDATE_USER (an edit can change the user's role)
Body: { fullName?, email?, role?, department?, status? }
```

### Delete User
```
DELETE /api/users/:id
Permission: SUPER_ADMIN only
Reauth always: DELETE_USER

POST /api/users/bulk-delete
Permission: SUPER_ADMIN only
Reauth always: BULK_DELETE_USERS
Body: { userIds: string[] }
```

### Enable/Disable/Unlock
```
POST /api/users/:id/enable     Permission: USER_ENABLE_DISABLE, Reauth: ENABLE_USER
POST /api/users/:id/disable    Permission: USER_ENABLE_DISABLE, Reauth: DISABLE_USER
POST /api/users/:id/unlock     Permission: USER_UNLOCK, Reauth: UNLOCK_USER
```

### Password Reset Requests
```
GET  /api/users/reset-requests                    Permission: USER_RESET_PASSWORD
GET  /api/users/reset-requests/pending             Permission: USER_RESET_PASSWORD
POST /api/users/reset-requests/:id/process         Permission: USER_RESET_PASSWORD, Reauth
Body: { action: "approve"|"reject", remarks? }
```

---

## Roles

```
GET    /api/roles                      Permission: ROLE_MANAGE
GET    /api/roles/active               Public (for dropdowns)
GET    /api/roles/:name                Permission: ROLE_MANAGE
POST   /api/roles                      Permission: ROLE_MANAGE, Reauth always: CREATE_ROLE
PUT    /api/roles/:name                Permission: ROLE_MANAGE, Reauth always: UPDATE_ROLE
DELETE /api/roles/:name                Permission: ROLE_MANAGE, Reauth always: DELETE_ROLE
GET    /api/roles/permissions/all      Permission: ROLE_MANAGE
```

---

## Configuration

### Static Config (per key)
```
GET /api/config/<key>                  Permission: CONFIG_READ
PUT /api/config/<key>                  Permission: CONFIG_UPDATE

Keys: password-policy, session, datetime, pagination,
      branding, user-id, report-config, tablet-access, cleaning-profile-assignment,
      audit-templates, action-reauth
      (alarm-columns removed 2026-05-17 with the alarm subsystem; login-security removed
      2026-12-02 — a lockout never expires, only an administrator unlocks)

SUPER_ADMIN only (GET and PUT), whatever CONFIG_* a role holds:
  datetime        (2026-09-03)
  tablet-access   (2026-10-22, D03-15: which roles may sign in on a tablet;
                   GET /api/config/tablet-access/my-features stays open to every user)
PUT /api/config/cleaning-profile-assignment   SUPER_ADMIN only (2026-10-22, Filter Setup);
                   GET /api/config/cleaning-profile-assignment/current stays open to every user
PUT SUPER_ADMIN only (2026-10-22, D03-15: each is edited only on a SUPER_ADMIN-only page):
  branding, dashboard-cards, export-options, pm-schedule-filters, replacement-schedule-filters,
  report-labels, report-page-titles, report-signatories, audit-templates, access-matrix
GET SUPER_ADMIN only too (2026-12-10, AZ-08: the editor read of a SUPER_ADMIN-only page):
  access-matrix, audit-templates, cleaning-profile-assignment, export-options, report-page-titles,
  report-signatories, pm-schedule-filters, replacement-schedule-filters, pagination, export-limit,
  backup-format
  Still open to every signed-in user: GET /branding, every */current read, /report-signatories/resolved,
  /access-matrix/my-modules (the Configuration index reads it for its cards), /my-config,
  /action-reauth/my-actions and /check, /tablet-access/my-features
GET/PUT /api/config/dynamic/<key>   — every key is requiredRole SUPER_ADMIN (incl. the
                   Role Assignments workflow keys and the block-change approval mode)
```

### Public Config (no auth)
```
GET /api/config/password-policy/current
GET /api/config/datetime/current
GET /api/config/pagination/current
GET /api/config/branding
GET /api/config/report-config/current
GET /api/config/audit-templates/current
GET /api/config/action-reauth/check?action=CREATE_USER
GET /api/config/action-reauth/my-actions   — policy-listed actions only; `Reauth always` actions are not in it
                                             (the client prompts on the server's 401 REAUTH_REQUIRED)
GET /api/config/tablet-access/my-features
GET /api/config/registry/manifest
GET /api/config/field-ids           — full records; requires CONFIG_READ
GET /api/config/field-ids/current   — {fieldId, displayName}[] for any signed-in user (what useFieldLabels reads)
```

### Role & User Config
```
GET /api/config/roles, /roles/:role    Permission: ROLE_MANAGE (2026-12-10, AZ-08; was CONFIG_READ)
PUT /api/config/roles/:role            Permission: ROLE_MANAGE, Reauth always: UPDATE_ROLE_CONFIG
GET /api/config/users/:userId          Permission: ROLE_MANAGE (2026-12-10, AZ-08; was CONFIG_READ). Read or saved by anyone but a
                                       Super Admin: an account the user list hides is 404, a higher-ranked one 403 (the save
                                       refuses before its signature)
GET /api/config/action-reauth          SUPER_ADMIN only (2026-12-16, WAPT-20, DECISIONS #89; was ROLE_MANAGE, AZ-08)
PUT /api/config/users/:userId          Permission: ROLE_MANAGE, Reauth always: UPDATE_USER_CONFIG. Menu items + home widgets only:
                                       a body with `permissions` is 400 PER_USER_PERMISSIONS_NOT_SUPPORTED before the signature
                                       (2026-12-17, WAPT-35, DECISIONS #95: privileges are set per role)
PUT /api/config/action-reauth          SUPER_ADMIN only (2026-12-16, WAPT-20; was ROLE_MANAGE), refused before the
                                       signature; Reauth always: UPDATE_REAUTH_CONFIG. /action-reauth/my-actions
                                       and /action-reauth/check stay open to every signed-in user
GET /api/ldap/config, GET /api/ldap/status, POST /api/ldap/test-connection   SUPER_ADMIN only (2026-10-22, D03-15)
PUT /api/ldap/config                   SUPER_ADMIN only (2026-10-22, D03-15), Reauth always: UPDATE_LDAP_CONFIG (the group -> role mapping)
POST /api/admin-requests               Public ("Contact Admin"). A CREATE_USER request for the SUPER_ADMIN role is 400
                                       "This role cannot be requested here" (2026-12-17, WAPT-33, DECISIONS #94), like a
                                       MODIFY_USER role change to it
POST /api/admin-requests/:id/process   Permission: ADMIN_REQUEST_APPROVE / ADMIN_REQUEST_REJECT (by action), Reauth: APPROVE_ADMIN_REQUEST;
                                       Reauth always [APPROVE_ADMIN_REQUEST, UPDATE_USER] when APPROVING a stored MODIFY_USER request whose modifyField is role
GET /api/config/my-config              Public
```

---

## Assets

### Templates
```
GET    /api/assets/templates           Permission: ASSET_VIEW
POST   /api/assets/templates           Permission: ASSET_TEMPLATE_CREATE, Reauth
PUT    /api/assets/templates/:id       Permission: ASSET_TEMPLATE_UPDATE, Reauth
DELETE /api/assets/templates/:id       Permission: ASSET_TEMPLATE_DELETE, Reauth
```

### Template Kinds (admin-editable lookup, Step 1 of architectural refactor)
```
GET    /api/template-kinds             Permission: ASSET_VIEW
POST   /api/template-kinds             Permission: CONFIG_UPDATE
PUT    /api/template-kinds/:code       Permission: CONFIG_UPDATE  (code is immutable; updates label/description/sortOrder/isActive)
DELETE /api/template-kinds/:code       Permission: CONFIG_UPDATE  (rejected with 409 SYSTEM_KIND for system kinds; rejected with 409 IN_USE if any AssetTemplate references this kind)
```
System kinds seeded by `prisma/seed.ts`: BLOCK · AREA · AHU · FILTER · EQUIPMENT · OTHER. Their `code` is the stable identifier the Filter Management / Cleaning Operations / Mobile pages compare against; admins can rename `label` but not `code`.

### Instances
```
GET    /api/assets/instances           Permission: ASSET_VIEW
GET    /api/assets/instances/:id       Permission: ASSET_VIEW
POST   /api/assets/instances           Permission: ASSET_CREATE, Reauth
PUT    /api/assets/instances/:id       Permission: ASSET_UPDATE, Reauth — Block / Area / AHU only; a FILTER is 409 USE_FILTER_EDIT before the signature (2026-12-10, AZ-01): use PUT /api/hierarchy/filters/:id
DELETE /api/assets/instances/:id       Permission: ASSET_DELETE | FILTER_DELETE | FILTER_HIERARCHY_DELETE, Reauth always: DELETE_ASSET / DELETE_FILTER / DELETE_HIERARCHY_NODE
PATCH  /api/assets/instances/:id/lifecycle-state  Permission: FILTER_STATUS_UPDATE, Reauth always: UPDATE_FILTER_LIFECYCLE
DELETE /api/hierarchy/filters/:id      Permission: ASSET_DELETE | FILTER_DELETE, Reauth always: DELETE_ASSET / DELETE_FILTER
```

### Relationships
```
GET    /api/assets/relationships       Permission: ASSET_VIEW
POST   /api/assets/relationships       Permission: ASSET_RELATIONSHIP_CREATE, Reauth
DELETE /api/assets/relationships/:id   Permission: ASSET_RELATIONSHIP_DELETE, Reauth
```

### Identifiers (RFID, QR, Barcode)
```
GET    /api/assets/identifiers         Permission: ASSET_VIEW
POST   /api/assets/identifiers         Permission: ASSET_IDENTIFIER_CREATE, Reauth — one identifier per entity; `replaceExisting: true` swaps the held tag (released + audited in the same tx), else 409 ENTITY_HAS_IDENTIFIER
DELETE /api/assets/identifiers/:id     Permission: ASSET_IDENTIFIER_DELETE, Reauth
```

---

## Filter Operations

### Filter State
```
GET /api/filters/:id/current-state     Permission: ASSET_READ
Response: { filter, currentStage, nextActions[], pendingChecklist?, cycle? }
```

### Cleaning Cycle
```
POST /api/filters/:id/start-cycle      Permission: FILTER_OPERATE, Reauth: START_CLEANING_CYCLE
Body: { cleaningReasonKey, cleaningJustification?, equipmentGroupId? }

POST /api/filters/:id/advance          Permission: FILTER_OPERATE, Reauth: ADVANCE_FILTER_STAGE (+ the STAGE_* row of targetState)
Body: { targetState, tapeVersion, remarks?, equipmentGroupId?, instrumentReadings?, readingSources?,
        dryerAction?: 'SET_DURATION' | 'SUBMIT_READINGS', dryerDurationMinutes?, filterSet?: 'ALL' | 'SET_A' | 'SET_B',
        offlinePerformedAt?, clientOpId? }
  409 CHECKLIST_REQUIRED: into the LAST stage whose enabled checklist follows it (A-01) - use
  /advance-with-checklist. A final Dry In completes on its SUBMIT_READINGS call, never at dryer start.

POST /api/filters/:id/advance-with-checklist   Permission: FILTER_OPERATE,
     Reauth: ADVANCE_FILTER_STAGE + SUBMIT_CHECKLIST_WITH_SIGNATURE (+ the STAGE_* row of targetState)
Body: the /advance fields + { answers, expectedProfileVersions? } (required: targetState, answers, tapeVersion)
  The entry and the checklist after it are ONE transaction.

POST /api/filters/:id/bypass           Permission: FILTER_BYPASS, Reauth: BYPASS_FILTER_STAGE
                                       (+ SUBMIT_CHECKLIST_WITH_SIGNATURE when `answers` is sent)
Body: { targetState, justification (10+ chars), tapeVersion, parameters?, answers?, expectedProfileVersions?,
        filterSet?, offlinePerformedAt?, clientOpId? }
  Records a BYPASS_DEVIATION. Since 2026-10-22 it enters the target under the advance's rules
  (cycle-write/stage-entry.ts decideStageEntry): into the last stage it completes the cycle; with a
  checklist after that stage the answers ride in the same call (409 CHECKLIST_REQUIRED without them);
  into a QA-gated stage it raises the approval. No web or tablet page calls it today.

POST /api/filters/:id/submit-checklist Permission: FILTER_OPERATE, Reauth: SUBMIT_CHECKLIST_WITH_SIGNATURE
Body: { answers: { [questionId]: answer },
        offlinePerformedAt?: ISO timestamp,         // Phase 5b.1: regulatory time
        clientOpId?: UUID,                          // idempotent replay
        expectedProfileVersions?: { [profileId]: int } }  // Phase A.1: drift detection

Response 409 SCHEMA_DRIFT (Phase A.1) — body.details.drift = [{ profileId, expected, current }]
when client's expectedProfileVersions don't match the cycle's pinned versions.

POST /api/filters/bulk-operate          Permission: FILTER_OPERATE
Body: { items: [ { clientOpId, filterId, kind, payload?/cyclePayload?/advancePayload? } ] }  // 1–200 items
  kind = 'advance' | 'start-and-advance' | 'submit-checklist'  (bypass NOT supported)
  payloads carry the SAME fields (+ bounds) as the single /advance, /start-cycle, /submit-checklist routes.
Reauth: enforced ONCE over the union of the actions the batch's kinds imply
  (advance→ADVANCE_FILTER_STAGE, start-and-advance→START_CLEANING_CYCLE, submit-checklist→SUBMIT_CHECKLIST_WITH_SIGNATURE).
Processing: loops the existing single-op service methods, one transaction + one ordered audit row
  per item (hash chain intact). PARTIAL SUCCESS — one item failing does not affect the others.
Response 200: { results: [ { clientOpId, filterId, status: 'ok', snapshot } | { status: 'failed', error: { code, message } } ] }
  Each ok snapshot is the same post-write state (actions[] + tapeVersion) the single routes return.
Purpose: collapses the tablet's 50–100 tag batch submit from N sequential round-trips to ONE.

GET  /api/checklist-profiles/:id/versions          List archived versions
GET  /api/checklist-profiles/:id/versions/:n       Fetch immutable snapshot at version n
```

### Cycle & Event History
```
GET /api/filters/cycles                Permission: ASSET_READ
GET /api/filters/cycles/:cycleId       Permission: ASSET_READ
GET /api/filters/events                Permission: ASSET_READ
GET /api/filters/events/:eventId       Permission: ASSET_READ
GET /api/filters/retirements           Permission: RETIREMENT_LIST_VIEW | ASSET_READ
GET /api/filters/replacements          Permission: REPLACEMENT_LIST_VIEW | ASSET_READ
```

Each retirement / replacement row carries `manualRecord` (LOG-08, 2026-12-15, DECISIONS #78): `ENTERED` = keyed in
on Filter Data Management, `CHANGED` = changed there or on the Audit Trail, `null` = as the workflow wrote it. It
never names who keyed it in. Replacement rows written by a Super Admin stay hidden from other roles, as before.

Since 2026-12-02 one answer of `/cycles` or `/events` carries at most 5,000 rows: a page that would really
send more answers 400 `PAGE_TOO_LARGE` (`details.maxRows: 5000`). Both take an optional `search` (cycles: cycle
code or filter name; events: from/to state or event type), which narrows that count too.

---

## Cleaning Profiles

```
GET    /api/filter-cleaning-profiles                     Permission: FCP_READ | CP_TOGGLE
GET    /api/filter-cleaning-profiles/:id                 Permission: FCP_READ | CP_TOGGLE
GET    /api/filter-cleaning-profiles/:id/versions        Permission: FCP_READ | CP_TOGGLE     # Phase A.2
GET    /api/filter-cleaning-profiles/:id/versions/:n     Permission: FCP_READ | CP_TOGGLE     # Phase A.2 (frozen snapshot)
POST   /api/filter-cleaning-profiles                     Permission: FCP_CREATE | CP_PAGE_CREATE, Reauth
PUT    /api/filter-cleaning-profiles/:id                 Permission: FCP_UPDATE | CP_PAGE_EDIT, Reauth
DELETE /api/filter-cleaning-profiles/:id                 Permission: FCP_DELETE | CP_PAGE_DELETE, Reauth   # soft archive
PATCH  /api/filter-cleaning-profiles/:id/toggle-status   Permission: FCP_UPDATE | CP_PAGE_EDIT
POST   /api/filter-cleaning-profiles/:id/validate        Permission: FCP_READ | CP_TOGGLE
GET    /api/filter-cleaning-profiles/:id/assigned-assets Permission: FCP_READ | CP_TOGGLE
POST   /api/filter-cleaning-profiles/:id/assign-assets   Permission: FCP_UPDATE | CP_PAGE_EDIT
```

---

## Filter Profiles

`FilterProfile` binds a filter to a `FilterCleaningProfile` (plus block-restriction policy and applicable templates). Phase A.3 (2026-05-01) added a snapshot-then-bump version sidecar — every `update()` archives the OUTGOING state into `filter_profile_versions` and bumps `FilterProfile.version`. First version is created lazily (the live row IS v1 until first edit).

```
GET    /api/filter-profiles                              Permission: FP_READ
GET    /api/filter-profiles/:id                          Permission: FP_READ
GET    /api/filter-profiles/:id/versions                 Permission: FP_READ                     # Phase A.3
GET    /api/filter-profiles/:id/versions/:n              Permission: FP_READ                     # Phase A.3 (frozen snapshot)
POST   /api/filter-profiles                              Permission: FP_CREATE, Reauth
PUT    /api/filter-profiles/:id                          Permission: FP_UPDATE, Reauth          # snapshot-then-bump
DELETE /api/filter-profiles/:id                          Permission: FP_DELETE, Reauth          # hard delete; rejects if filters still assigned
POST   /api/filter-profiles/:id/assign                   Permission: FP_ASSIGN, Reauth
```

**Versioning notes:**
- `GET /:id/versions` returns `{ profileId, currentVersion, versions[] }` newest-first; `versions[]` carries metadata only (id, versionNumber, changeNotes, createdAt, createdBy).
- `GET /:id/versions/:n` returns the frozen snapshot fields (`name`, `description`, `cleaningProfileId`, `applicableTemplates`, `defaultPmScheduleId`, `blockRestriction`, `allowedBlocks`, `maxCleaningCycles`, `isActive`) plus `versionNumber`, `createdAt`, `createdBy`, `changeNotes`.
- 404 with `"Version N of filter profile … not found"` when the version number is out of range.
- No cycle-side pin map is needed — cycles already pin `cleaning_cycles.profileId` to a `FilterCleaningProfile` row at start, so FilterProfile drift cannot reach an in-flight cycle.

---

## Equipment Groups

`EquipmentGroup` is a per-block group with exactly 3 instruments (Compressed Air Pressure / RO Water Pressure / Dryer Temperature). Phase A.4 (2026-05-02) added a composite-snapshot version sidecar — every `update()` archives the OUTGOING composite (group + 3 instruments together) into `equipment_group_versions` and bumps `EquipmentGroup.version`. First version is created lazily (the live composite IS v1 until first edit). Cycles do NOT pin a group version; submitted reading drift is already covered by `FilterEvent.attributes.instrumentReadings` (immutable).

```
GET    /api/equipment-groups                            Permission: ASSET_READ | EG_VIEW
GET    /api/equipment-groups/:id                        Permission: ASSET_READ | EG_VIEW
GET    /api/equipment-groups/by-block/:blockId          Permission: ASSET_READ | EG_VIEW
GET    /api/equipment-groups/:id/versions               Permission: ASSET_READ | EG_VIEW                  # Phase A.4
GET    /api/equipment-groups/:id/versions/:n            Permission: ASSET_READ | EG_VIEW                  # Phase A.4 (frozen composite)
POST   /api/equipment-groups                            Permission: ASSET_CREATE | EG_CREATE, Reauth
PUT    /api/equipment-groups/:id                        Permission: ASSET_UPDATE | EG_EDIT, Reauth        # snapshot-then-bump composite
DELETE /api/equipment-groups/:id                        Permission: ASSET_DELETE | EG_DELETE, Reauth      # soft-delete (isActive=false); rejects if active cycles reference
```

**Versioning notes:**
- `GET /:id/versions` returns `{ groupId, currentVersion, versions[] }` newest-first; `versions[]` carries metadata only.
- `GET /:id/versions/:n` returns the frozen composite snapshot: `{ groupId, versionNumber, name, blockId, isActive, instruments[] (ordered by sortOrder, full instrument shape), createdAt, createdBy, changeNotes }`.
- 404 with `"Version N of equipment group … not found"` when out of range.
- Cleaning reasons (config def `filter-cleaning-reasons`) are NOT versioned — `CleaningCycle.cleaningReasonKey` + `cleaningReasonLabel` columns written at cycle start act as the per-cycle pin (see `CHANGELOG.md` Phase A.4 entry for rationale).

---

## PM Schedules

Routes as registered in `apps/api/src/modules/pm-schedules/routes.ts` and
`execution-routes.ts` (verified 2026-10-22). "Reauth" = `enforceReauth(<action>)`
(asks for the password only when the row is on for the role on Config → Action
Re-auth); "Reauth always" = `enforceReauthAlways`. Schedule and entry routes call
`checkPmEnabled()` and answer 404 `PM_DISABLED` while the PM module is off;
`/settings` reports the flag.

```
GET    /api/pm-schedules/settings                       PM_READ
GET    /api/pm-schedules/workflow-config                PM_READ
GET    /api/pm-schedules/template.csv                   PM_READ or PM_DOWNLOAD_TEMPLATE
POST   /api/pm-schedules/upload                         PM_UPLOAD, Reauth UPLOAD_PM_SCHEDULES
GET    /api/pm-schedules/ahu-configs                    PM_READ
PUT    /api/pm-schedules/ahu-configs/:ahuId             PM_UPDATE, Reauth UPDATE_CONFIG_PAGE

GET    /api/pm-schedules/entries                        PM_READ
GET    /api/pm-schedules/entries/pending-counts         PM_READ
GET    /api/pm-schedules/entries/export.xlsx            PM_READ, Reauth EXPORT_PM_SCHEDULE
POST   /api/pm-schedules/entries/review                 PM_REVIEW, Reauth REVIEW_PM_SCHEDULE
POST   /api/pm-schedules/entries/approve                PM_APPROVE, Reauth APPROVE_PM_SCHEDULE
POST   /api/pm-schedules/entries/reject                 PM_APPROVE, Reauth REJECT_PM_SCHEDULE
POST   /api/pm-schedules/entries/:id/resubmit           PM_RESUBMIT, Reauth RESUBMIT_PM_ENTRY
PUT    /api/pm-schedules/entries/:id/edit               PM_EDIT_ENTRY, Reauth EDIT_PM_SCHEDULE
PUT    /api/pm-schedules/entries/:id/review-edit        PM_REVIEW, Reauth REVIEW_PM_SCHEDULE

(POST  /api/pm-schedules/deviations/sweep and POST /api/users/password-expiry-sweep were REMOVED 2026-12-14,
 AZ-10 / DECISIONS #77: run either job from the Services page, POST /api/services/jobs/:id/run, Super Admin,
 always-on password.)
GET    /api/pm-schedules/deviations                     PM_READ
POST   /api/pm-schedules/deviations/:id/acknowledge     PM_EXECUTE, Reauth always ACKNOWLEDGE_PM_OVERDUE
GET    /api/pm-schedules/pending-tasks-map              PM_READ
GET    /api/pm-schedules/due                            PM_READ

GET    /api/pm-schedules/qnn/visible                    signed in
GET    /api/pm-schedules/qnn                            role in qnn-notifications.visibleRoles (+ SUPER_ADMIN), else 403

GET    /api/pm-schedules/:entityId?year=YYYY            PM_READ  — the ACTIVE schedule, or null when there is none
GET    /api/pm-schedules/:entityId/history              PM_READ
POST   /api/pm-schedules                                PM_CREATE, Reauth CREATE_PM_SCHEDULE
POST   /api/pm-schedules/visits                         PM_CREATE, Reauth CREATE_PM_SCHEDULE
PUT    /api/pm-schedules/:id                            PM_UPDATE, Reauth UPDATE_PM_SCHEDULE — new version: only ADDS visits (upload role, approval workflow) and removes visits with no evidence; a stored date must be sent exactly as stored (409 PM_VISIT_CHANGE_NOT_ALLOWED); ACTIVE version only (409 PM_SCHEDULE_NOT_ACTIVE) (2026-12-10, AZ-02)
DELETE /api/pm-schedules/:id                            SUPER_ADMIN only, Reauth always DELETE_PM_SCHEDULE (2026-12-14, AZ-10: always-on, OD-01 list)

POST   /api/pm-executions                               PM_EXECUTE, Reauth START_PM_TASK
```

**Creating visits — the same rules on every door** (upload, `POST /visits`, `POST /`):
- **Upload role.** Each runs `assertPmRole(role, uploadRole, 'upload')` — step 1
  of the segregation-of-duties chain (403 `FORBIDDEN_ROLE`; a no-op when no
  upload role is configured; SUPER_ADMIN exempt). `POST /` gained this on
  2026-10-22.
- **Approval fields** (`pm-submission.ts`, `submissionApprovalFields`). Workflow
  ON: every new visit is `PENDING_REVIEW` with `submittedBy`/`submittedByName`
  (no bypass, not even for SUPER_ADMIN). Workflow OFF: SUPER_ADMIN's visit is
  `APPROVED` with `approvedBy`/`approvedByName`/`approvedAt`; anyone else's is
  `PENDING` with its submitter. Until 2026-10-22 `POST /` wrote the column
  default (`PENDING`, no submitter) whatever the workflow said, so with the
  workflow ON its entries skipped Review.
- **Next version** (`pm-schedule-version.ts`). A new schedule for an (AHU, year)
  takes the latest version + 1, never the default 1 — an AHU-year can hold
  ARCHIVED versions with no ACTIVE one, and v1 collided with
  `@@unique([entityId, year, version])`.
- **UTC dates.** A visit's year and month are read in UTC (planned dates are
  stored at UTC midnight).

**`POST /api/replacement-schedules/entries`** — add ONE replacement row (the web New Schedule, 2026-12-25).
`REPLACEMENT_SCHEDULE_UPLOAD` + the configured upload role, reauth `UPLOAD_REPLACEMENT_SCHEDULE`. Body `{ ahuId,
filterMicron, scheduleDate, toleranceDays?, reason }`; Qty and dimensions are the AHU's own. 400 `VALIDATION` (row rule),
400 `REMARKS_REQUIRED`, 409 `REPLACEMENT_ROW_EXISTS`, all before the signature. `GET
/api/replacement-schedules/new-entry-options` (same permission) lists the AHUs and their microns.

**`POST /api/pm-schedules/visits`** — add ONE visit (the web New Schedule
dialog; operator decision 2026-10-22, D-OPS-10):
```
Body: { entityId: uuid (an active AHU), plannedDate: "YYYY-MM-DD", toleranceDays?: 0..365 }
      toleranceDays defaults to pm-schedule-settings.defaultToleranceDays.
201:  { scheduleId, scheduleCreated: boolean, entry: PmScheduleEntry, qnn }
404 NOT_FOUND         entityId is not an active AHU
409 PM_VISIT_EXISTS   that date is already on the AHU's schedule for the year
409 PM_VISIT_OVERLAP  the visit's window (plannedDate ± toleranceDays) overlaps
                      another visit's (pre-existing overlaps between OTHER visits
                      stay grandfathered)
409 CONFLICT          the year's schedule was created concurrently — retry
```
Adds the visit to the AHU's ACTIVE schedule for the year of `plannedDate`,
creating the schedule (next version) in the same transaction when there is none.
Existing visits are never changed — to move one, use
`PUT /entries/:id/edit` (approved) or `/resubmit` (rejected). Writes one
`CREATED` audit row (`targetType: pm_schedule_entry`) in the transaction and mints
one QNN (`UPLOAD`) for the entry, as the upload does per row.

A **Super Admin's own** visit / upload / schedule / resubmit is `APPROVED` at once,
and its `PUT /entries/:id/edit` goes live at once instead of being staged — the
audit row records `superAdminExemptGates: ["PM_REVIEW"]` (operator decision
2026-10-24, `lib/super-admin-own-work.ts`). Everyone else's goes through the
workflow as above.

**`POST /api/pm-schedules`** — create the year's schedule with its entries.
409 `CONFLICT` when the AHU already has an ACTIVE schedule for the year (use
`POST /visits` to add to it); 409 `PM_VISIT_OVERLAP` when two of the given
entries overlap.

---

## Audit Trail

```
GET    /api/audit?page=1&limit=20&search=&period=7d&action=CREATED
Permission: AUDIT_READ
Response: { data: AuditEntry[], total, page, limit }

Filters: period (1d,7d,30d,90d), startDate, endDate, search, userId,
         action, targetType, targetId
Sort: timestamp, action, userId, userRole
exactTotal=true   the exact count instead of "10,000+" (exports). SUPER_ADMIN or AUDIT_EXPORT only,
                  else 403 EXACT_TOTAL_EXPORT_ONLY; runs under the 30 s statement limit (503
                  QUERY_TIMEOUT on a very long range: narrow it) (DB-05, 2026-12-10)
No maximum page size (DB-06, 2026-12-10). A page above 1,000 rows is read and sent in pieces of
1,000 (same JSON shape; the first piece and the count are read before any byte, so a failure
there is a normal 503). A failure later cuts the answer short (incomplete JSON) and is logged.
GET /api/debug/traces?pageSize= behaves the same way.

GET    /api/audit/verify-chain    SUPER_ADMIN only. ?fromPosition&toPosition&maxAnomalies
       Reads the trail 5,000 chain positions per query (DB-07, 2026-12-10); one year
       (7.4 M rows) takes about 4.5 minutes. With no range, a row that has no chain
       position is reported as UNCHAINED_ROW and, since 2026-12-16 (WAPT-10), flips intact
       (was informational); counted in `unchainedRows`. A Super Admin's audit-record edit or
       deletion that verifies against its record is reported as EDITED_WITH_RECORD /
       DELETED_WITH_RECORD (informational: intact stays true), counted in
       `recordedChanges: { edited, deleted }` (DECISIONS #87).
       Since 2026-12-10 (DB-02): CHAIN_START_MISSING (a keyed chain does not start at
       AUDIT_CHAIN_KEYED_FROM) and CHAIN_TAIL_MISSING (the trail ends below audit_chain_head,
       the last position handed out) both flip intact. TRUNCATE of audit_trail is refused.

POST   /api/audit/:id/redact      SUPER_ADMIN only, Reauth always: REDACT_AUDIT_RECORD        Body: { reason }
POST   /api/audit/bulk-redact     SUPER_ADMIN only, Reauth always: BULK_REDACT_AUDIT_RECORDS  Body: { ids, reason }
PUT    /api/audit/:id             SUPER_ADMIN only, Reauth always: UPDATE_AUDIT_RECORD        Body: { reason, ...fields }  (verifies against its record)
DELETE /api/audit/:id             SUPER_ADMIN only, Reauth always: DELETE_AUDIT_RECORD        Body: { reason }             (see below)
POST   /api/audit/bulk-delete     SUPER_ADMIN only, Reauth always: BULK_DELETE_AUDIT_RECORDS  Body: { ids, reason }        (see below)
       Since 2026-12-22 (WAPT-47, DECISIONS #107) both are SUPER_ADMIN only (403 for every other role,
       before the password, even one whose role still holds the removed AUDIT_DELETE).
       Since 2026-12-16 (WAPT-10, DECISIONS #87) a SUPER_ADMIN's edit or deletion verifies against its chained
       record (the edit's old values, the deletion's whole copy) and leaves verify-chain intact; a deletion record
       by any other role (possible until 2026-12-22) still breaks the hash chain. PUT answers { success, chainBroken: false },
       409 REDACTED on a redacted row (before the password), 409 CONCURRENT_CHANGE when the row changed
       since it was read.
       The AUDIT_RECORD_DELETED / AUDIT_RECORDS_BULK_DELETED record keeps a FULL copy of each deleted row
       (beforeValue = the copy, or { recordCount, records: [copies] }; copyVersion 2: every column incl.
       checksum, previousChecksum, chainPosition, redaction columns). Any row may be deleted, records of
       earlier audit changes included (operator decision 2026-12-10, DB-04).

POST   /api/audit/report-export-log   any signed-in user, Reauth: EXPORT_<report> (per report row)
       Body: { reportType, format: PDF|Excel, recordCount, period?, search?, startDate?, endDate?, filters? }
       Response: { success: true, exportId }   exportId = the REPORT_GENERATED row (2026-12-08)

POST   /api/audit/report-copy     the server copy of a downloaded report (2026-12-08)
       multipart/form-data, fields BEFORE the file: exportId, part? (1-20, the n-th file of one
       export: PM Schedule = one workbook per year), file (PDF or .xlsx, at most 100 MB)
       Written to REPORT_COPY_DIR\<report type>\<yyyy-MM-dd_HH-mm-ss>_<type>_<user>_<id8>[_partN].<ext>
       (D:\FMS-reports on an install), never overwritten, never deleted by FMS.
       200 { saved, file }  404 EXPORT_NOT_FOUND (not this user's export in this session, or not an
       export)  410 EXPORT_TICKET_EXPIRED (signed > 15 min ago)  400 REPORT_COPY_FORMAT (bytes are not
       the format the export signed)  409 REPORT_COPY_EXISTS  413 FILE_TOO_LARGE
       503 REPORT_COPY_NOT_CONFIGURED / REPORT_COPY_FOLDER_MISSING / REPORT_COPY_FAILED /
       REPORT_COPY_DISK_LOW (under 2 GB would be left free on the copy drive) (logged; the
       browser keeps its file and warns "Server copy not saved")
       The ticket is checked BEFORE the file is read; a refused upload is drained, not held (INJ-02)

POST   /api/report-reviews/:id/copy   REPORT_REVIEW_SUBMIT | REPORT_REVIEW | REPORT_APPROVE, and a
       party of THIS review (same rule as GET /api/report-reviews/:id). multipart: the PDF the
       browser saved. Written to REPORT_COPY_DIR\Report Reviews\, a new file per download.
       No ticket: a review download writes no audit row to bind it to (see DECISIONS #59).
```

Filter Data Management (`/api/super-admin/filter-data/*`, `/api/super-admin/data/*`) and the
Super Admin record edits on the user-facing pages: every POST / PUT / DELETE is SUPER_ADMIN only,
`Reauth always: SUPER_ADMIN_DATA_EDIT`, and needs `_changeReason` (min 5 chars).
A manual retirement / replacement (`POST` / `PUT .../filter-data/retirements[/:id]`, `.../replacements[/:id]`):
`performedBy` / `retiredBy` must name a user (typed User ID, any case; stored in the account's spelling; blank =
the signed-in Super Admin; the record's current name may be sent back unchanged), else 404 `NOT_FOUND`
`User "…" not found` BEFORE the signature (LOG-08, 2026-12-15, DECISIONS #78).

---

## Backup

```
GET  /api/backup/export?format=dump|json|sql|csv|bak   (default dump)
Permission: BACKUP_EXPORT, Reauth: EXPORT_BACKUP
format=dump (full pg_dump, stored password hashes included): every role with BACKUP_EXPORT
  (2026-12-14, DECISIONS #72: the approved OQ script TS-01 12.1 offers the Admin DUMP; the
  Super-Admin-only rule of 2026-12-10, DB-01, was reversed as an accepted risk). The .dump is
  SIGNED with the server's audit-chain key (2026-12-17, DECISIONS #91; BACKUP_CREATED records
  signed + sha256): an Admin may restore a signed dump; an unsigned one stays SUPER_ADMIN only.
  json / sql / csv / bak replace every stored password hash with __BACKUP_STRIPPED__.
Response: File download

POST /api/backup/restore
Permission: BACKUP_RESTORE, Reauth always: RESTORE_BACKUP (checked before the upload is read)
Body: multipart/form-data (backup file)
  An audit record redacted, or edited by the Super Admin, after the backup was taken keeps the SERVER's copy
  (WAPT-14, DECISIONS #88; JSON / BAK and .dump, with or without force); BACKUP_RESTORED records
  auditRowsKeptFromServer + auditRecordsKeptFromServer (first 100 ids). The .dump audit-history check does not count
  those as changed records. A .dump restore closes the API's database connections after each load (2026-12-16).
  A pg_dump archive this server did not sign: 403 BACKUP_UNSIGNED for anyone but SUPER_ADMIN, before the password
  (DECISIONS #91). A .bak unpacks to at most ~512 MB (V8's longest string), off the event loop (WAPT-23, #92).

POST /api/backup/validate
Permission: BACKUP_EXPORT | BACKUP_RESTORE
Body: multipart/form-data (backup file)

A backup over 100 MB, or a pg_dump script of any size (2026-12-17, DECISIONS #91). All BACKUP_RESTORE; only the
person who started an upload sees, adds to or restores it; one large upload at a time on the server.
POST   /api/backup/large-uploads                 { fileName, size } -> 201 upload (chunkSize 16 MB, missing[])
                                                  409 LARGE_UPLOAD_IN_PROGRESS (someone else's), 507 INSUFFICIENT_STORAGE
PUT    /api/backup/large-uploads/:id/chunks/:n   application/octet-stream (one piece), header x-chunk-sha256
                                                  400 CHUNK_CHECKSUM_MISMATCH / BAD_CHUNK; a piece may be sent again
GET    /api/backup/large-uploads/:id             the upload: missing pieces, state uploading|checking|checked|refused,
                                                  checkStep, check { format, signature, sameHistory, historyNote, problems }
POST   /api/backup/large-uploads/:id/complete    every piece in: the check runs in the background (poll the GET)
DELETE /api/backup/large-uploads/:id             cancel (204)
POST   /api/backup/large-uploads/:id/restore     { reason (5+), force? } Reauth always: RESTORE_BACKUP -> 202 { restoreId }
  Before the password: 403 BACKUP_UNSIGNED (not SUPER_ADMIN and not signed by this server), 409 BACKUP_DIFFERENT_HISTORY
  (another history without force), 409 RESTORE_IN_PROGRESS, 409 SERVICE_CONTROL_UNAVAILABLE (no "DigiLog Restore
  Database" task). Writes BACKUP_RESTORE_REQUESTED + the request file, starts the task: the APPLICATION STOPS within
  seconds until the restore ends, then starts again by itself.
GET    /api/backup/large-restores/:id            progress / result { state, step, message, ... } (BACKUP_RESTORE)
GET    /api/backup/restore-outcome/:id           NO sign-in (every session ends with a restore): { state, finishedAt }
                                                  state queued|running|succeeded|failed|rolled-back

# Second backup copy (2026-12-22, WAPT-48, DECISIONS #108) - SUPER_ADMIN only
GET    /api/backup/copy-folder                   { backupFolder, copyFolder, copyFolderSetAt, lastRun, warning }
                                                  (the same view as GET /api/system-health/nightly-backup)
PUT    /api/backup/copy-folder                   { folder }  ('' removes it) Reauth always: UPDATE_BACKUP_COPY_FOLDER
  Text checked BEFORE the password: 400 VALIDATION_ERROR (not a full path, the backups' drive or share, a share on
  this server, . / .. parts, forbidden characters, > 200 characters). The folder checked AFTER it: 400
  BACKUP_COPY_FOLDER_UNUSABLE (not found - never created -, a link, not writable, a share not on a private address,
  no answer in 20 s). Writes CONFIG_CHANGED (system_config / backup-copy-folder, before / after folder).
  The nightly task (scripts/backup-copy.ps1) copies each backup there; a failed copy never fails the backup.
```

---

## System Health

```
GET  /api/health                      (no auth)
Response: { status, db, jobRunner, serverId }   serverId = served certificate's authorityKeyIdentifier

GET  /api/system-health
Role: SUPER_ADMIN or ADMIN
Response: os, memory, cpu, disk, process, api, database, timestamp

GET  /api/system-health/certificate   (2026-10-31)
Role: SUPER_ADMIN
Response: { certificate: { subject, issuer, validFrom, validTo, daysLeft, fingerprint256 } | null,
            warnDays: 14, warning }   - the certificate this process LOADED at start; warning from 14 days
            before expiry (dashboard banner). null = plain HTTP.

GET  /api/system-health/history-references   (2026-12-11, DB-12)
Role: SUPER_ADMIN
Response: { result: { checkedAt, total, broken: [{ id, label, count }] } | null, warning }
            - the last daily history link check (00:15 and at start); changes nothing (dashboard banner).

GET  /api/system-health/audit-chain   (2026-12-22, WAPT-46, DECISIONS #106)
Role: SUPER_ADMIN
Response: { state: NOT_CHECKED | INTACT | PROBLEMS | CHANGED_SINCE_CHECK, warning, running,
            result: { checkedAt, durationSeconds, intact, problemCount, totalRows, highestPosition,
                      problems: [{ kind, label, count }], notes: [{ kind, label, count }],
                      firstProblems: [{ position, kind, label }] } | null }
            - the kept result of the nightly audit trail check (02:30, Services page "Audit trail check"; at start
              when due). CHANGED_SINCE_CHECK = the newest record it verified has changed or is gone since (a restore):
              the old verdict is not repeated. warning drives the dashboard banner.

GET  /api/system-health/nightly-backup   (2026-12-22, WAPT-48, DECISIONS #108)
Role: SUPER_ADMIN
Response: { backupFolder, copyFolder, copyFolderSetAt,
            lastRun: { result: OK|FAIL|null, at, file, detail, copy: { state: OK|FAILED|NOT_SET|NOT_TRIED|UNKNOWN, to, note } } | null,
            warning: { kind: BACKUP_FAILED | COPY_FAILED | BACKUP_STALE | COPY_MISSING, hours? } | null }
            - read from <BACKUP_DIR>\LAST-BACKUP-STATUS.txt and the second backup folder setting. COPY_FAILED only for
            a run after the folder was last set; BACKUP_STALE / COPY_MISSING after 36 h (dashboard banner).

GET  /api/system-health/config-secrets   (2026-12-12, DB-10)
Role: SUPER_ADMIN
Response: { keyed, warning, unreadable: [{ configKey, field, label, page }] }
            - the stored e-mail / SMS / directory passwords this server cannot read (scrambled with another
            server's CONFIG_SECRET_KEY); each counts as empty until typed again. Names only, never a value.

GET  /api/system-health/tls-checks   (2026-12-14, S10)
Role: SUPER_ADMIN
Response: { warning, off: [{ key, label, page }] }
            - the server checks that are switched off (dashboard banner): key email-certificate (e-mail
            settings tlsRejectUnauthorized stored false), ldap-certificate (LDAP tlsRejectUnauthorized false),
            ldap-starttls (LDAP startTls false on an ldap:// address). Absent = on. Names only, never a value.
```

**Refused deletes (2026-12-12, DB-12):** `DELETE /api/pm-schedules/:id` and the Filter Data Management deletes of a
PM visit, a cleaning cycle and a retired filter, and its Unretire, answer **409 `HAS_HISTORY`**
`{ error, message, blockers: { <kind>: <count> } }` while history still points to the record (before the password is
asked, and again inside the transaction). **Stored passwords (2026-12-12, DB-10):** the e-mail / SMS / LDAP settings
GETs show a set password as the mask and one this server cannot read as `''`.

---

## Services (2026-12-04)

Super Admin page `/services`: what runs on the server, with restart / stop / start / run now.
Every route is `SUPER_ADMIN` only. Every POST needs `{ reason }` (a change reason, at least 5
characters, checked BEFORE the signature) and is **always signed** (OD-01: the password is asked of
every caller and the Action Re-auth policy cannot switch it off). The audit row and the Windows
command are one transaction: a refused command leaves no row. Windows is reached through a fixed
allow-list of names (`modules/services/windows-control.ts`), never user text.

```
GET  /api/services
Response: { checkedAt, api: { pid, startedAt, nodeVersion }, database: { connected, version, startedAt },
            jobs: [ { id, label, description, scheduleText, stopWarning, available, unavailableReason,
                      stopped: { at, by, reason } | null, nextRunAt, running, lastStartedAt, lastFinishedAt,
                      lastResult: OK | FAILED | SKIPPED_STOPPED, lastError, lastDurationMs,
                      lastTrigger: schedule | start-up | manual } ],
            startupSteps: [ ... ] }       (lib/background-jobs.ts: the 5 cron jobs + the 3 start-up steps)
            503 DATABASE_UNAVAILABLE when the stopped-job setting cannot be read.

GET  /api/services/windows        (takes a few seconds; cached briefly)
Response: { checkedAt, platformSupported, error,
            services: [ { key: api | database, name: DigiLogAPI | DigiLogDB, label, installed, state, startMode,
                          pid, startedAt, restartAvailable } ],
            tasks: [ { key, name: "DigiLog Nightly Backup" | "DigiLog Certificate Check", label, description,
                       stopWarning, installed, state, lastRunAt, lastResult, nextRunAt } ] }
            Anything Windows does not report reads installed: false; its actions answer 409
            SERVICE_CONTROL_UNAVAILABLE.

POST /api/services/windows/:key/restart      key = api | database     re-auth RESTART_SERVICE
     Runs the on-demand SYSTEM task "DigiLog Restart API" / "DigiLog Restart Database"
     (scripts/register-restart-tasks.ps1): the API cannot restart itself. Audit SERVICE_RESTART_REQUESTED.
POST /api/services/jobs/:id/stop | start     re-auth STOP_ / START_SCHEDULED_JOB
     A stopped job is kept in system_config `background-jobs`, read at every run, so it stays stopped
     across restarts; its scheduled and start-up runs are skipped. Audit SCHEDULED_JOB_STOPPED / _STARTED.
POST /api/services/jobs/:id/run              re-auth RUN_SCHEDULED_JOB   -> 202 { id, started: true }
     Audit SCHEDULED_JOB_RUN_REQUESTED. Runs once even when the job is stopped. 409 JOB_ALREADY_RUNNING
     while it runs, 409 JOB_UNAVAILABLE when it cannot run on this server (both before the signature).
POST /api/services/tasks/:key/stop | start | run    the FMS Windows scheduled tasks (disable / enable /
     run now), same re-auth actions and audit actions as the jobs.
```

---

## Notifications

```
GET    /api/notifications?page=1&limit=20&isRead=false
GET    /api/notifications/unread-count
PUT    /api/notifications/mark-all-read
PUT    /api/notifications/:id/read
PUT    /api/notifications/:id/unread
DELETE /api/notifications/:id
```

## Notification Settings

```
(FE-02, 2026-12-10: the e-mail / SMS routes are SUPER_ADMIN only, like their pages; WAPT-06, 2026-12-16: the logs and the template list too)
GET    /api/notification-settings/email                     SUPER_ADMIN (secrets masked)
PUT    /api/notification-settings/email                     SUPER_ADMIN · Reauth: UPDATE_EMAIL_CONFIG
POST   /api/notification-settings/email/test                SUPER_ADMIN · Body: { recipient? }
GET    /api/notification-settings/email/oauth2/redirect-uri SUPER_ADMIN
GET    /api/notification-settings/email/oauth2/authorize    SUPER_ADMIN
GET    /api/notification-settings/email/oauth2/code         no JWT (OAuth2 provider redirect; checks the stored state)
GET    /api/notification-settings/email/oauth2/status       SUPER_ADMIN
GET    /api/notification-settings/sms                       SUPER_ADMIN (secrets masked)
PUT    /api/notification-settings/sms                       SUPER_ADMIN · Reauth: UPDATE_SMS_CONFIG
POST   /api/notification-settings/sms/test                  SUPER_ADMIN · Body: { recipient }
GET    /api/notification-settings/logs                      SUPER_ADMIN (was CONFIG_READ until 2026-12-16, WAPT-06)
GET    /api/notification-settings/logs/stats                SUPER_ADMIN
DELETE /api/notification-settings/logs/:id                  SUPER_ADMIN · Reauth: DELETE_NOTIFICATION_LOG (policy-driven)
GET    /api/notification-settings/templates                 SUPER_ADMIN
POST   /api/notification-settings/templates                 SUPER_ADMIN only, Reauth MANAGE_NOTIFICATION_RULES (2026-12-14, AZ-10; was CONFIG_UPDATE, no signature); a taken name 409 before the signature
PUT    /api/notification-settings/templates/:id             SUPER_ADMIN only, Reauth MANAGE_NOTIFICATION_RULES; unknown id 404 / taken name 409 before the signature
DELETE /api/notification-settings/templates/:id             SUPER_ADMIN only, Reauth MANAGE_NOTIFICATION_RULES; unknown id 404 before the signature
```

Notification rules and user groups (every route SUPER_ADMIN only since 2026-12-16, WAPT-06 / DECISIONS #85; was
CONFIG_READ / CONFIG_UPDATE). Re-auth rows are policy-driven (Action Re-auth); refused roles get 403 before any password.

```
GET    /api/notification-rules/event-types                  SUPER_ADMIN
GET    /api/notification-rules                              SUPER_ADMIN
GET    /api/notification-rules/:id                          SUPER_ADMIN
POST   /api/notification-rules                              SUPER_ADMIN · Reauth: MANAGE_NOTIFICATION_RULES
PUT    /api/notification-rules/:id                          SUPER_ADMIN · Reauth: MANAGE_NOTIFICATION_RULES
DELETE /api/notification-rules/:id                          SUPER_ADMIN · Reauth: MANAGE_NOTIFICATION_RULES
PUT    /api/notification-rules/:id/toggle                   SUPER_ADMIN · Reauth: MANAGE_NOTIFICATION_RULES
POST   /api/notification-rules/:id/test                     SUPER_ADMIN · Reauth: MANAGE_NOTIFICATION_RULES (since 2026-12-16), unknown id 404 first; sends to the rule's real recipients
GET    /api/user-groups                                     SUPER_ADMIN
POST   /api/user-groups                                     SUPER_ADMIN · Reauth: MANAGE_USER_GROUPS
PUT    /api/user-groups/:id                                 SUPER_ADMIN · Reauth: MANAGE_USER_GROUPS
DELETE /api/user-groups/:id                                 SUPER_ADMIN · Reauth: MANAGE_USER_GROUPS
GET    /api/user-groups/:id/members                         SUPER_ADMIN
POST   /api/user-groups/:id/members                         SUPER_ADMIN · Reauth: MANAGE_USER_GROUPS
DELETE /api/user-groups/:id/members/:userId                 SUPER_ADMIN · Reauth: MANAGE_USER_GROUPS
```
- **Test-sends are audited (SEC-03, 2026-10-22).** Every `/email/test` and `/sms/test` call writes one
  `NOTIFICATION_TEST_SENT` row: who, `targetId` `notification-email` / `notification-sms`, and
  `afterValue { channel, recipient, mode: SEND | CONNECTION_CHECK, success }`. `/email/test` without a
  recipient is the SMTP connection check (`recipient: null`). The row never holds the error text or any
  config value, because a delivery error can echo an http-gateway URL that carries an API key. The error
  is in the response and in the delivery log. A refused request (400 / 403) writes no row.
- **`POST /api/notification-settings/send` was removed 2026-10-22 (SEC-03).** It sent any e-mail or SMS
  to any recipient with no signature, no audit row and no sender recorded, and nothing called it. It now
  answers like any unknown path (404).

---

## Error Response Format

```json
{
  "error": "VALIDATION_ERROR",
  "message": "Username already exists",
  "details": { "field": "username" }
}
```

Common error codes:
- `UNAUTHORIZED` (401) — missing or invalid token
- `FORBIDDEN` (403) — insufficient permissions
- `NOT_FOUND` (404) — resource doesn't exist
- `VALIDATION_ERROR` (400) — invalid request body
- `SESSION_CONFLICT` (409) — another session exists
- `TABLET_ACCESS_DENIED` (403) — `POST /api/auth/login` with `client: 'tablet'` for a role whose tablet access has no `login` (checked before any existing session is touched)
- `ACCOUNT_LOCKED` (403) — "Your account is locked. Contact administrator."; since 2026-12-02 it stays locked until an administrator unlocks it (no timer)
- `ACCOUNT_LOCKED_USE_UNLOCK` (409) — enable / disable / status edit / reset password / approving a reset request on a LOCKED account; only Unlock lifts a lock (2026-12-02)
- `ACCOUNT_NOT_LOCKABLE` (409) — `POST /api/users/:id/lock` on an account that is not ENABLED (2026-12-02)
- `PASSWORD_MANAGED_BY_DIRECTORY` (409) — change-password / reset on a company-directory (LDAP) account (2026-12-02)
- `LDAP_ACCOUNT_EXISTS` (409, the login answers 401) — directory sign-in would create a SECOND account for one directory entry, or one whose User ID differs from an existing one only in case (AUTH-03, 2026-12-10)
- `BACKUP_USER_ID_CLASH` (400) — `POST /api/backup/restore` (JSON / BAK) of a backup holding User IDs that differ only in case, or two accounts on one directory entry; refused before anything is touched, `force` does not override (DB-11, 2026-12-10)
- `429` on `GET /api/admin-requests/user-lookup` — more than 10 lookups a minute from one address (G-03, 2026-12-10; the fourth rate limit, with login, `/verify` and `/change-password`)
- `429` `TOO_MANY_REQUESTS` on `POST /api/uploads/photo` — more than 30 photo uploads an hour by one signed-in ACCOUNT (any address), "Too many photo uploads. Try again in <time>."; refused before the file is read, nothing written (WAPT-21, 2026-12-16, DECISIONS #90; the fifth rate limit)
- `ACCOUNT_LOCKED` (403) is also the answer to ANY password, right or wrong, on a LOCKED account (not a Super Admin), after the check (G-02, 2026-12-11)
- `SESSION_ENDED_PASSWORD_FAILURES` (401) — the Password Policy's `maxFailedAttempts` wrong passwords in a row inside one session (re-auth, `/verify`, `/change-password`, `/offline-grant`) ended that session; sign in again. A Super Admin too; not a lockout (AUTH-04, 2026-12-11)
- `USER_ID_PATTERN_INVALID` / `USER_ID_PATTERN_TOO_SLOW` (400) — `PUT /api/config/user-id` pattern that does not compile / takes too long on a 50-character probe; checked before the signature (INJ-07, 2026-12-11)
- `SMS_SUCCESS_PATTERN_INVALID` / `SMS_SUCCESS_PATTERN_TOO_SLOW` (400) — the same for the SMS gateway success pattern, `PUT /api/notification-settings/sms` (INJ-07, 2026-12-11)
- Instrument URL test (equipment groups): a failure at the far side answers `{ ok: false, error: "Request failed" }` whatever the cause (INJ-04, 2026-12-11; the exact text since 2026-12-14, DECISIONS #72, as the approved OQ script TS-11 5.8 expects; the cause is in the services log); every test is audited `INSTRUMENT_URL_TESTED`
- `RESTORE_REMOVES_PROTECTIONS` (400) — a restore (any path) that would lose or change an audit-trail protection (trigger, function, chain head, partial unique index) or add a trigger / rule on the audit tables; the database is put back (INJ-06, 2026-12-11)
- `REPORT_COPY_NOT_RECORDED` (503) — a report copy was saved but its `REPORT_COPY_SAVED` audit row was not written; the file is kept (AZ-06, 2026-12-11)
- `PAGE_TOO_LARGE` (400) — one `/api/filters/cycles` or `/events` page over 5,000 rows (2026-12-02)
- `USER_DELETE_CONFLICT` (409) — a user changed or was deleted by another request during a delete; nothing deleted (2026-12-02)
- `DATABASE_UNAVAILABLE` (503) — the database cannot be reached (2026-12-02; was 500)
- `QUERY_TIMEOUT` (503) — a statement passed the API's 30 s limit (2026-12-02)
- `SERVICE_BUSY` (503) — pool / transaction / lock wait timeout, deadlock, serialization failure
- `INTERNAL_ERROR` (500) — server error

---

## Permission Reference (102 total — verified by `grep -cE "^\s+[A-Z_]+:\s*'" packages/shared/src/types/permissions.ts`; the list below is illustrative grouping, not exhaustive)

### User Management
`USER_CREATE`, `USER_READ`, `USER_UPDATE`, `USER_DELETE`, `USER_ENABLE_DISABLE`, `USER_UNLOCK`, `USER_RESET_PASSWORD`

### Configuration
`CONFIG_READ`, `CONFIG_UPDATE`, `FIELD_ID_UPDATE`, `ROLE_MANAGE`

### Assets
`ASSET_READ`, `ASSET_VIEW`, `ASSET_CREATE`, `ASSET_UPDATE`, `ASSET_DELETE`, `ASSET_TEMPLATE_CREATE`, `ASSET_TEMPLATE_UPDATE`, `ASSET_TEMPLATE_DELETE`, `ASSET_RELATIONSHIP_CREATE`, `ASSET_RELATIONSHIP_DELETE`, `ASSET_IDENTIFIER_CREATE`, `ASSET_IDENTIFIER_DELETE`, `ENTITY_ASSIGN`

### Filter Operations
`FILTER_OPERATE`, `FILTER_BYPASS`, `FILTER_BULK_UPLOAD`, `FILTER_RETIRE`, `FILTER_REPLACE`, `FILTER_STATUS_UPDATE`, `FILTER_HIERARCHY_CREATE`, `FILTER_RFID_MANAGE`

### Cleaning Profiles
`FCP_READ`, `FCP_CREATE`, `FCP_UPDATE`, `FCP_DELETE`, `CP_TOGGLE`, `CP_PAGE_CREATE`, `CP_PAGE_EDIT`, `CP_PAGE_DELETE`

### Checklists
`CHECKLIST_SUBMIT`, `CHECKLIST_CREATE`, `CHECKLIST_EDIT`, `CHECKLIST_DELETE`, `CHECKLIST_TOGGLE`

### PM Schedules
`PM_READ`, `PM_CREATE`, `PM_UPDATE`, `PM_DELETE`, `PM_EXECUTE`, `PM_APPROVE`, `PM_REVIEW`, `PM_DOWNLOAD_TEMPLATE`, `PM_UPLOAD`, `PM_EDIT_ENTRY`, `PM_RESUBMIT`

### Reports
`REPORT_GENERATE`, `REPORT_EXPORT`, `REPORT_REVIEW_SUBMIT`, `REPORT_REVIEW`, `REPORT_APPROVE` (report generate/sign template perms `REPORT_TEMPLATE_*` / `REPORT_VIEW` / `REPORT_SIGN` / `REPORT_DELETE` removed 2026-07-04; `REPORT_GENERATE`/`REPORT_EXPORT` now gate the cleaning-record + lifecycle PDF export)

### Other
`AUDIT_READ`, `AUDIT_EXPORT`, `EVENT_READ`, `CYCLE_READ`, `NOTIFICATION_VIEW`, `NOTIFICATION_CREATE`, `NOTIFICATION_UPDATE`, `NOTIFICATION_DELETE`, `NOTIFICATION_MANAGE`, `DASHBOARD_CREATE`, `DASHBOARD_MANAGE`, `DASHBOARD_VIEW`, `DASHBOARD_ASSIGN`, `READ_DEBUG_TRACE`, `MANAGE_DEBUG_TRACE`, `BLOCK_CHANGE_REQUEST`, `BLOCK_CHANGE_APPROVE`, `BACKUP_MANAGE`, `EG_VIEW`, `EG_CREATE`, `EG_EDIT`, `EG_DELETE`, `FP_READ`, `FP_CREATE`, `FP_UPDATE`, `FP_DELETE`, `FP_ASSIGN`

> **Removed:** `ALARM_VIEW/ACKNOWLEDGE/CLEAR` + `RULE_CHAIN_VIEW/CREATE/UPDATE/DELETE` (rule-chain + alarm tear-out, 2026-05-17); `UNS_VIEW/UNS_MANAGE` (data-ingestion tear-out, 2026-06-17).

> **Note (MT removal 2026-04-30):** `ORG_MANAGE`, `ORG_VIEW`, `ORG_CREATE`, `ORG_DELETE` permissions and the `/api/organizations` + `/api/org-admin` + `/api/tenant-admin` route prefixes were deleted. DigiLog is now single-tenant.
