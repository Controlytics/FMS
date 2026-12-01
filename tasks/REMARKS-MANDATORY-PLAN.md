# Remarks / reason: mandatory everywhere, in the audit trail, reports and lists

Operator 2026-12-01: "in entire application wherever remarks and reason was there, all should be
mandatory in tab and web, all these should come in audit trail also, and reports, replacement list,
retirement list, and also where ever its there add there".

Status: **IN PROGRESS (2026-12-01).** Operator answers: D1 = mandatory, one remark per batch; D2 = include the new
reason boxes now; D3 = Super Admin record-data fields stay optional.

Inventory (read-only, 2026-12-01): about 50 API fields across 16 modules and about 40 web/tablet inputs.
Spot-checked: `advance.ts:669-679` (STATE_TRANSITION afterValue has no remarks), `audit-helpers.ts:146`
(`JUSTIFICATION_ACTIONS`), `audit/index.tsx:328` (export description cut to 80 chars).
The live `system_config['audit-templates']` is `{}`, so the default templates in
`packages/shared/src/types/audit-templates.ts` are what renders.

## Decisions for the operator

- **D1. Cleaning stage remarks.** Every stage scan, web + tablet, including 50-100-tag batches and the
  drying panel. The current rule is that they stay optional (CLAUDE.md "Approval/decision flows require
  remarks; filter cleaning stage remarks stay optional", and memory "Remarks mandatory", 2026-04-13). The
  request says all. If yes: one remark per scan / per batch, applied to every tag; the auto-generated
  fallback text is removed; the drying panel gets an input. Update CLAUDE.md and the memory in the same change.
- **D2. Actions with NO reason field today** (Phase 4 below): new fields, both apps + API + audit.
- **D3. Super Admin record-data fields** (closureReason, terminationReason, notes, decisionRemarks,
  message … in the console edit forms) and checklist TEXT answers. These are stored data, not the reason for
  an action. Default: leave optional; every console edit already requires `_changeReason`.

## Rules applied everywhere (no question needed)

- One length rule, server and UI alike, always **after trimming spaces**:
  - decision remarks (approve / review / reject / comment) ≥ 3;
  - change reasons (`_changeReason`, role / permission `reason`, audit edit / redact / delete) ≥ 5;
  - justification (bypass, terminate, cleaning reason that requires one) ≥ 10;
  - every other remark ≥ 3;
  - every field gets a maxLength (2000; the 500-limited ones keep 500).
  Today a single space passes `/retire`, `/replace` and lifecycle-state, and five spaces pass the audit
  routes. The filter review / approve UI accepts 1-2 characters that the API then refuses.
- **Offline replay is exempt** from any NEW requirement on the six replay routes. Ops already queued on
  installed tablets would otherwise be refused. The exemption is recorded in `replayExemptGates` like
  the other gates. `sync-engine.ts` / `offline-store.ts` / `use-offline.ts` are not touched (protected surface).
- **Validate before signing (D03-09).** Each new check runs before `enforceReauth*`, using the same
  validator the write runs. Three places sign first today; they are fixed here:
  - stage single reject (`stage-approvals/routes.ts:79`);
  - block-change approve / reject;
  - identifier DELETE.
- **Audit trail.** The typed text goes into the audit row's `reason` column. The detail modal shows that
  column to every role; afterValue-only remarks are invisible to non-Super-Admins today. afterValue keeps
  its copy. New rows only: no backfill, and no change to any checksum formula.
- **Tablet.** Where a separate tablet copy exists (stage remarks, block change, cleaning reason,
  replace), both copies change in the same commit. No consolidation refactor.

## Phase 1: server

**Becomes mandatory** (today optional):
- `/advance`, `/advance-with-checklist`, bulk-operate items `remarks`: only if D1 = yes. Replay exempt.
- `POST /api/block-change-requests` `reason`, in every mode. The "Require reason" toggle is dead config (no
  service reads it).
- block-change approve / reject `comment`.
- `POST /api/admin-requests` `remarks`. The web already requires it; the API does not.
- `POST /api/replacement-schedules/entries/:id/execute` `remarks`. It bypassed `/replace`'s rule.
- `PATCH /api/assets/instances/:id/status` `remarks`.
- `DELETE /api/assets/identifiers/:id` `reason` (RFID unassign).
- role / user config `reason`: required on every save, not only on permission changes.

**Trim and length fixes** (already mandatory): retire, replace, lifecycle-state, the five audit routes,
stage approve / reject, PM / replacement / report decisions, filter review / approve / reject,
admin-request `adminRemarks`.

**Audit rows gain the typed text in `reason`**:
- STATE_TRANSITION (stage remarks): nothing is recorded today;
- CYCLE_STARTED (justification): nothing today;
- BYPASS_DEVIATION, CYCLE_TERMINATED;
- FILTER_RETIRED, FILTER_REPLACED;
- STAGE_APPROVAL_APPROVED / _REJECTED;
- PM_SCHEDULE_*, REPLACEMENT_SCHEDULE_*, REPORT_REVIEW_*;
- BLOCK_CHANGE_REQUESTED (nothing today), BLOCK_CHANGE_APPROVED / _REJECTED;
- ADMIN_REQUEST_SUBMITTED (nothing today);
- PASSWORD_RESET_REQUEST_APPROVED (nothing today);
- the manual lifecycle move's `cleaningJustification`.

Also: an operator terminate sets `CleaningCycle.terminationReason`. Today it is never set, so the
cycle screen's "Termination reason" box never shows.

## Phase 2: web + tablet

- Every input from the inventory: label with a red `*`, button disabled until the rule is met (no
  toast-only checks), and the same minimum as the server.
- Remove the auto-generated fallback remarks (only if D1 = yes):
  - `lib/filter-ops/use-core.ts:310`;
  - `filter-operations.tsx:658,1394,1505,1550,1640,2095,2119`;
  - `mobile-operations.tsx:1582,1609,1681,2215,2261,2586,2665,2729,2812,3124`;
  - `drying-filters-panel.tsx:201,220`: add an input;
  - `mobile-wrapper.tsx:971` (replacement task).
- New inputs where the API has the field but the UI has none: block-change CONFIRM mode, RFID unassign
  (web + tablet).
- The stage-scan remarks box is hidden while an RFID tag is detected (`stage-scan-dialog.tsx:316`); it is
  shown when the remark is required.

## Phase 3: show the remarks

- **Audit Trail:**
  - a Reason column in the table, the PDF and the Excel;
  - the description is no longer cut to 80 characters;
  - templates render the reason; fix CYCLE_TERMINATED and FILTER_REJECTED, which render a blank reason today;
  - add the new actions to the `{reason}` fallback (`JUSTIFICATION_ACTIONS`).
- **Retirement List** (page + PDF/Excel):
  - return `terminationReason` and show Retired vs Replaced (Status is hard-coded "Retired" today);
  - a Retired by column.
- **Replacement List:** Remarks are already shown. Check the tablet schedule path now that the fallback is gone.
- **Cleaning Record** (page + PDF/Excel): Justification, Termination reason, and the stage remarks
  (one column, "Stage: remark; …"). The manual status-update remarks table is defined but never rendered.
- **Lifecycle report:**
  - the Excel gains the retire/replace events and their remarks;
  - broad-scope PDF cycle rows show justification and termination instead of "-".
- **PM Schedules** (screen, PDF, server Excel): review remarks and approval remarks as separate columns
  (today approval hides review), plus the skip reason.
- **Replacement Schedule** (screen, PDF, server Excel): review and approval remarks, plus execution remarks
  (shown nowhere today).
- **Stage Approvals:** decision remarks on approved rows too, not only rejected.
- **Report Reviews:** remarks on every row.
- **Admin Requests:** remarks columns in the table.
- **Filters export:** workflow remarks.
- **Deviations export:** its own Reason column.
- **Filter Data Management:**
  - Retirements tab gains a Remarks column;
  - Cleaning Cycles tab gains justification and termination;
  - PM Entries tab gains review / approval remarks and skip reason.

## Phase 4: new reason fields (only if D2 = yes)

- RFID assign / re-tag.
- **Users:** delete, bulk delete, enable / disable, unlock, edit / role change, reset password.
- **Roles:** create and delete; edit when the level is unchanged; per-user sidebar save / reset.
- **Filters and hierarchy:** filter edit / delete; Block / Area / AHU edit / delete; filter resubmit.
- **PM:** resubmit, edit, reviewer modify, add visit, delete schedule, start PM task, overdue-PM acknowledge.
- **Replacement schedule:** resubmit, reviewer modify, upload.
- **Other:** report "Send for review", backup restore, notification delete, cleaning-profile / checklist /
  equipment-group saves.

## Tests

- API e2e per changed route:
  - blank / spaces / short → 400 before any `REAUTH_*` row;
  - a valid value lands in `audit_trail.reason`;
  - offline replay without remarks is still applied and recorded in `replayExemptGates`.
- Web unit tests for each dialog's disabled rule.
- Existing PM / filter-ops / pipeline-shape-matrix / d0309 suites stay green.
- One browser pass, web + tablet: remarks visible on each list, report and export.

## Execution contract (every worker reads this)

Foundation, already written (do not fork it):
- `packages/shared/src/remarks.ts`: `REMARK_MIN` 3, `CHANGE_REASON_MIN` 5, `JUSTIFICATION_MIN` 10,
  `REMARK_MAX` 2000, `isRemarkValid(v, kind)`, `remarkShortfall`, `remarkRequiredMessage`. Exported from
  `@digilog/shared`, which is already built.
- `apps/api/src/lib/remarks.ts`:
  - `requireRemark(value, { kind, label, max })` returns the TRIMMED text, or throws 400 `REMARKS_REQUIRED`
    (`REMARKS_TOO_LONG` above max);
  - `remarkSchemaProp(desc, max)` gives a string with maxLength and NO minLength (AJV counts spaces, so the
    trimmed check is the rule).
- The existing helpers now read the same constants; keep using them where they already fit:
  - `lib/decision-remarks.ts` (decisions, 3);
  - `lib/change-reason.ts` (5);
  - `super-admin/manual-change.ts` (`_changeReason`, 5).
- `apps/web/src/components/ui/remarks-field.tsx`:
  - `<RemarksField value onChange label kind ...>`: red `*`, "N more characters required";
  - re-exports `isRemarkValid`;
  - disable the action button with `!isRemarkValid(value, kind)`, never a toast-only check.
  `components/ui/reason-box.tsx` (`ReasonBox`, change reasons, 5) stays for the existing change-reason screens.

Kinds for NEW boxes (Phase 4), body field `reason` unless the endpoint already has `remarks`:
- operational actions = `remark` (3): resubmits, RFID assign / unassign, PM add visit / start / acknowledge,
  send for review;
- changes to users, roles, permissions, config, master data (filters, Block / Area / AHU, cleaning profiles,
  checklists, equipment groups), backups and notifications = `changeReason` (5).
- DELETE routes accept `reason` in the body AND `?reason=`.

Rules:
1. **Validate before signing (D03-09):** call `requireRemark` before `enforceReauth` /
   `enforceReauthAlways`, then again in the service. A `useReauth` callback can run twice (always-on
   actions), so read the reason from state captured before the call.
2. **Audit:** the trimmed typed text goes VERBATIM into the `reason` column of that action's `auditLog` row.
   - Keep the existing afterValue copies.
   - If a row already writes a system sentence in `reason`, keep that information: append it after the
     typed text (" — ") or move it into afterValue. Never drop it.
   - New rows only: no backfill, no checksum-formula change.
3. **Offline replay** (the six cycle-write routes, `isOfflineReplayRoute`): a NEW requirement is skipped on
   replay and recorded in `replayExemptGates` as `'REMARKS'`.
   - Never edit `sync-engine.ts`, `offline-store.ts`, `offline-sync-service.ts`, `use-offline.ts`,
     `connectivity.ts`, `idempotency.ts` or `OFFLINE_SYNC_ARCHITECTURE.md` (protected surface).
4. **Tablet:** where the tablet has its own copy of a dialog, change it in the same pass. Do not consolidate
   copies.
5. **File ownership:** edit only the files your brief owns.
   - Exception: any worker may add a remark to an EXISTING test's request when its own server change makes
     that test fail.
   - If Edit reports the file changed on disk, re-read it and retry. Never `Write` over a file you did not
     create.
   - A change needed in another worker's file goes into your final report, not into the file.
6. **Hands off:** `CHANGELOG.md`, any `CLAUDE.md`, `tasks/todo.md`, `docs/`, memory. No git
   commit / stash / checkout / reset. No dev servers on :3000 / :5175. No browser.
7. **Tests:**
   - API DB tests ONLY on your own clone, and only the files you touched or that cover your area (never the
     whole suite):
     `DATABASE_URL=postgresql://digilog:digilog123@localhost:5432/digilog_test_db_<x> npx vitest run --pool=forks --poolOptions.forks.singleFork=true <files>`
     from `apps/api`.
   - Web: `cd apps/web && npx vitest run <files>`.
   - Type-check at the end: `cd apps/api && npx tsc -p tsconfig.json --noEmit` and the web `tsc -b` (see
     `apps/web/package.json`).
   - Add API tests per changed route: blank / spaces / too short → 400 with NO `REAUTH_*` row written; a
     valid value → present in `audit_trail.reason`. Add web tests for the disabled rule where the component
     is testable.
8. **Final report:** files changed; per endpoint / screen what it now requires; the tests run with their
   counts; anything left undone; any cross-worker requests.

Cross-worker contracts:
- **CLEANING:** `GET /api/filters/retirements` rows gain `terminationReason` (`'RETIRED'|'REPLACED'|null`) and
  the performer's name. An operator terminate sets `CleaningCycle.terminationReason` = the justification.
  `/retire` and `/replace` require remarks ≥ 3 (trimmed).
- **SCHEDULES:** `POST /api/replacement-schedules/entries/:id/execute` requires `remarks` ≥ 3. FILTERS (tablet
  `mobile-wrapper.tsx`) builds its UI.
- **AUDIT:** the Audit Trail table shows the `reason` column for every action, so a new reason needs no
  template change to be visible.

## Follow-up request (operator 2026-12-01, same session)

"in filters creation or replacement schedule or pm schedules if manager or QA rejects the new request resubmit
option will come right, when submit is came then edit option should come if any details wrong user will edit
those details and resubmit, and department is mandatory in users creation"

- **Filters:** Resubmit on a rejected filter opens the filter's details, pre-filled; the fields are the same as
  Edit Filter (operator's choice). One call saves the edit, flips the status to PENDING_REVIEW and records the
  reason, under one signature. Worker: FILTERS.
- **Replacement Schedule:** a rejected row gets a Resubmit action that edits date, tolerance and qty, plus a
  reason. The API already supported it; there was no web screen. Worker: SCHEDULES.
- **PM Schedules:** no change. Resubmit already opens date, tolerance and reason inline (`pm-schedules/index.tsx:741`).
- **Users:** Department is mandatory on create AND edit (operator's choice), and on a Contact Admin new-account
  request. LDAP just-in-time provisioning is exempt, because a directory without a department must not block
  sign-in. Worker: ADMIN.
