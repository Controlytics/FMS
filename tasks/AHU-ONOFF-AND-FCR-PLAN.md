# AHU ON/OFF requests + FCR (Filter Cleaning Request): two new sidebar pages

Operator, 2026-12-01 (verbatim, abridged):
"add 2 side bar options AHU and FCR.
- In AHU page provide Block, Area, AHU dropdowns. Finally the user will select AHU should be on/off. One role user
  will request for AHU on or off, another role user will approve the request, then after approval the requested
  AHU should go to on/off.
- If off, the user can do cleaning activities, retirement, replacement, tags assign/unassign. Once the AHU is on,
  no activity on its filters should be allowed until the AHU is off. Show the popup 'AHU is ON, filters fixed to
  AHU in area now, if you want to do any action please take request for AHU off'.
- Who requests and who approves: role selection for Super Admin in configurations. AHU selection single or bulk.
- FCR: Block, Area, AHU, filter dropdowns. The user selects bulk or single AHUs or filters and requests cleaning.
  Once approved, those filters or AHUs are added to My Tasks for cleaning. The task completes when the filter is
  cleaned, or for an AHU when all its filters are cleaned.
- Request and approve roles in configuration, approve and reject. Reject = nothing added. Other users of the
  selected role see statuses (under review / approved / rejected). History, and a time period selection."

**Status:** DONE 2026-12-01 (see CHANGELOG "2026-12-01 (evening)"). Operator answers:
- D1: every AHU starts OFF.
- D2: make it a SUPER ADMIN SETTING. `ahu-state-approval.midCleaningOnPolicy` is REFUSE (default) or FREEZE.
  - REFUSE: an ON request or approval is refused while any filter of the AHU has an active cycle.
  - FREEZE: the AHU goes ON and the cycle cannot continue until the AHU is OFF again.
- D3: only an FCR-reason cleaning completes an FCR task.
  - A new cleaning reason with key `FCR`.
  - It may be chosen only for a filter with an OPEN, APPROVED FCR item. That is my default, so the reason cannot be
    used without a request.
  - The cycle is linked to the item.
- D4: FCR tasks appear in My Tasks for every role that can clean filters (FILTER_OPERATE holders + Super Admin).

## What exists today (checked 2026-12-01)

- No ON/OFF concept anywhere. The `ahus` table has `status` ("Active") and `isActive` only. The existing
  "AHU completion process" is a different rule (a set of filters must finish together).
- Workflow role selection already exists for block change, filter approval, and the PM and replacement
  workflows. Those are config defs edited on Config → Role Assignments. The new pages reuse that pattern.
- My Tasks (web + tablet) shows PM tasks today. FCR tasks are added there.

## Design

### A. AHU ON/OFF

- **State:** new columns on `ahus`: `running_state` ('ON' | 'OFF'), `running_state_changed_at`,
  `running_state_changed_by`. The default is decided by D1.
- **Requests:** new table `ahu_state_requests`: one row per AHU, grouped by `batchId` for a bulk request.
  - Fields: target state, requester, remarks, status (PENDING / APPROVED / REJECTED), decider, decision remarks,
    times.
  - One open request per AHU at a time.
- **Page "AHU"** (new sidebar item):
  - Block → Area → AHU dropdowns plus a multi-select list showing each AHU's current state and any pending
    request.
  - "Request ON" / "Request OFF" for one or many AHUs, with mandatory remarks.
  - A Requests tab with status chips (Under review / Approved / Rejected), approve/reject with mandatory remarks
    (single + bulk), and history with a date range, status filter and export (PDF / Excel).
  - The requester sees their requests; the approver sees the queue; others in the configured roles see status
    only.
- **Config:** new def `ahu-state-approval` (requester roles, approver roles) on Config → Role Assignments,
  editable by Super Admin only.
- **Enforcement** (server, the one place every write passes through):
  - While an AHU is ON, refuse with 409 `AHU_RUNNING` and the operator's message for: start / advance / bypass /
    terminate / checklist / bulk-operate, retire, replace (incl. the replacement-schedule execute), RFID
    assign / unassign / re-tag, manual status and lifecycle moves, and filter move / delete.
  - Checked before the signature, like every other refusal.
  - Web + tablet show the popup.
  - The tablet caches the AHU states (offline map) and refuses offline the same way.
  - Offline replay is exempt and recorded (`replayExemptGates: AHU_RUNNING`), as every other gate is.
- **Approval effects:**
  - Approving ON is refused while any filter of that AHU has a cleaning cycle in progress (D2).
  - Approving flips the state, audits `AHU_STATE_CHANGED` and notifies the requester.
  - Reject changes nothing.

### B. FCR: Filter Cleaning Request

> **2026-12-05 (operator: "for fcr also same process", then "No step: straight to My Tasks"):** there is no approve /
> acknowledge step any more. A raised request is open at once (stored `APPROVED`), its AHU coverage frozen at request
> time, its cleaning in My Tasks, the receiving roles notified (the notice opens FCR -> Requests, each open item has
> Clean). Cleanings count from `fcrOpenedAt` (`decidedAt ?? requestedAt`). Reject stays until the cleaning starts
> (409 `FCR_CLEANING_STARTED`). A PENDING request from before that day is opened with "Open for cleaning"
> (ACKNOWLEDGE / APPROVE). Keys unchanged. See apps/api/DECISIONS.md #53. The text below is the 2026-12-01 design.

- **Tables:** `fcr_requests` (requester, remarks, status, decider, decision remarks, times) and `fcr_items`.
  - One `fcr_items` row per selected filter or AHU.
  - For an AHU item, the filters it covers are frozen at approval: the AHU's counted filters at that time.
- **Page "FCR"** (new sidebar item):
  - Block → Area → AHU → Filter dropdowns.
  - Select single or bulk AHUs or filters and "Request cleaning", with mandatory remarks.
  - Requests tab: status, approve/reject with remarks (single + bulk), history with date range, status filter and
    export.
- **Config:** new def `fcr-approval` (requester roles, approver roles) on Role Assignments.
- **On approval:** a task appears in My Tasks (web + tablet) for each item, for the roles in D4.
  - A filter task is done when that filter has a COMPLETED cleaning cycle after the approval (D3).
  - An AHU task is done when every covered filter has one.
  - The task shows progress (x of y filters), and the request shows Completed when all its items are done.
- Reject adds nothing.

### Common to both

- Remarks mandatory everywhere (THE remarks rule). Password signature per Action Re-auth, with new reauth actions
  for request / approve / reject × 2.
- Audit rows for every request, decision and state change, with the typed text in `reason`.
- In-app notifications to the approvers when a request is raised, and to the requester when it is decided.
- New permissions + sidebar items + permission-tree nodes:
  - view page, request, approve, for each module;
  - granted per role on Roles & Access;
  - the workflow role selection decides WHO may request or approve (as block change does).
- A Super Admin's own request is applied without waiting (operator rule 2026-10-24, "SA own work not held"),
  recorded as `superAdminExemptGates`. Nobody approves their own request.
- Configured date format everywhere, using `DateInput` for the date range.
- Migration hand-authored; the drift guard must PASS.

## Decisions for the operator

- D1: the starting state of every existing AHU when this goes live.
- D2: an ON request while a filter of that AHU is mid-cleaning.
- D3: what completes an FCR task.
- D4: who sees and does the FCR cleaning tasks.

## Execution contract (2026-12-01): every worker reads this AND the remarks "Execution contract"

The rules of `tasks/REMARKS-MANDATORY-PLAN.md` "Execution contract" all apply:
- the remarks rule;
- validate before signing;
- the audit `reason` column;
- offline replay exempt and recorded;
- protected offline files untouched;
- no commits;
- your own test DB clone;
- hands off CHANGELOG / CLAUDE.md / docs / memory.

Use `DateInput` for any date and `useDatetimeFormat` for display.

### Names (fixed; use exactly these)

**Permissions** (`packages/shared/src/types/permissions.ts`):
- `AHU_STATE_VIEW`, `AHU_STATE_REQUEST`, `AHU_STATE_APPROVE`
- `FCR_VIEW`, `FCR_REQUEST`, `FCR_APPROVE`

**Sidebar items:**

| Item | Label | Route | Page |
|---|---|---|---|
| `ahu-state` | AHU | `/ahu-state` | `apps/web/src/routes/ahu-state/index.tsx` |
| `fcr` | FCR | `/fcr` | `apps/web/src/routes/fcr/index.tsx` |

**Permission-tree nodes** (all configurable):
- `ahu_state.view` (gate AHU_STATE_VIEW), `ahu_state.request` (AHU_STATE_REQUEST), `ahu_state.approve`
  (AHU_STATE_APPROVE);
- `fcr.view`, `fcr.request`, `fcr.approve` likewise.

Each node grants only its own permission; request and approve also grant the VIEW permission.

**Reauth actions** (policy-driven, not always-on): `REQUEST_AHU_STATE`, `APPROVE_AHU_STATE`, `REJECT_AHU_STATE`,
`REQUEST_FCR`, `APPROVE_FCR`, `REJECT_FCR`.

**Audit actions + templates:** `AHU_STATE_REQUESTED`, `AHU_STATE_APPROVED`, `AHU_STATE_REJECTED`,
`AHU_STATE_CHANGED`, `FCR_REQUESTED`, `FCR_APPROVED`, `FCR_REJECTED`, `FCR_TASK_COMPLETED`.

**Config defs** (on Config → Role Assignments, Super Admin only):
- `ahu-state-approval`:
  - `requestRoles: string[]`
  - `approveRoles: string[]`
  - `midCleaningOnPolicy: 'REFUSE'|'FREEZE'` (default REFUSE)
- `fcr-approval`:
  - `requestRoles: string[]`
  - `approveRoles: string[]`

Permissions decide who may OPEN the page and act. The config roles decide which roles may request and which may
approve, as block change does. Empty lists mean Super Admin only.

**Cleaning reason:** key `FCR`, label "FCR – Filter Cleaning Request". The migration appends it to the
`filter-cleaning-reasons` config of EXISTING sites when it is absent; it is also added to the seed / install
baseline. It is NOT a PM reason.

### Schema (one hand-authored migration; the drift guard must PASS)

- `ahus` gains:
  - `running_state VARCHAR(3) NOT NULL DEFAULT 'OFF'` with CHECK IN ('ON','OFF');
  - `running_state_changed_at timestamptz NULL`;
  - `running_state_changed_by uuid NULL`;
  - `running_state_changed_by_name varchar NULL`.
- `ahu_state_requests`:
  - Columns: id, batch_id, ahu_id (FK ahus), target_state ('ON'|'OFF'), status ('PENDING'|'APPROVED'|'REJECTED'),
    requested_by, requested_by_name, request_remarks, requested_at, decided_by, decided_by_name,
    decision_remarks, decided_at, super_admin_exempt (bool, default false).
  - Indexes on (ahu_id, status) and (requested_at).
  - A partial unique index allows one PENDING request per ahu_id.
- `fcr_requests`:
  - id;
  - request_number `FCR-000001`, from sequence `fcr_seq`;
  - requested_by, requested_by_name, request_remarks, requested_at;
  - status ('PENDING'|'APPROVED'|'REJECTED'|'COMPLETED');
  - decided_by, decided_by_name, decision_remarks, decided_at, completed_at;
  - super_admin_exempt.
- `fcr_items`:
  - id, request_id (FK), item_type ('FILTER'|'AHU'), filter_id NULL, ahu_id NULL;
  - covered_filter_ids jsonb DEFAULT '[]', frozen at approval (a FILTER item holds [filter_id]);
  - completed_at NULL.
- `cleaning_cycles.fcr_item_id uuid NULL` (FK fcr_items): the cycle started for that item.

### API contracts

**AHU state** (`apps/api/src/modules/ahu-state/`, prefix `/api/ahu-state`)

`GET /ahus?blockId&areaId` (AHU_STATE_VIEW). Returns one row per AHU: `{ id, name, areaId, areaName, blockId,
blockName, runningState, changedAt, changedByName, pendingRequest }`. `pendingRequest` is
`{id, targetState, requestedByName, requestedAt}` or null.

`POST /requests { ahuIds: uuid[], targetState: 'ON'|'OFF', remarks }`:
- Needs AHU_STATE_REQUEST and a configured request role; reauth REQUEST_AHU_STATE.
- Every refusal comes before the signature: already in that state, already pending, ON blocked by
  `midCleaningOnPolicy`.
- Returns `{ batchId, requests: [...] }`.
- A Super Admin's own request is applied at once.

`GET /requests?status&from&to&ahuId&page&limit` (AHU_STATE_VIEW). Returns `{ items, total }`.

> **2026-12-05 (operator: "i dont need like approve"):** the second step is now SWITCH, not approve: the user who
> receives the request opens it and clicks Switch ON / Switch OFF; the AHU switches at once. Body `action: 'SWITCH'`
> (`'APPROVE'` still accepted from older APKs); audit `AHU_STATE_REQUEST_DONE`; keys unchanged. See apps/api/DECISIONS.md #52.

`POST /requests/decide { requestIds: uuid[], action: 'APPROVE'|'REJECT', remarks }`:
- Needs AHU_STATE_APPROVE and a configured approve role; reauth APPROVE_AHU_STATE / REJECT_AHU_STATE.
- No one may decide their own request.
- APPROVE flips `ahus.running_state` (audit AHU_STATE_CHANGED) and re-checks the policy.

`GET /running-map` (any signed-in user) returns `{ [ahuId]: 'ON'|'OFF' }`. It is the tablet's offline cache.

**Gate:** `assertAhusNotRunning(filterIds | {ahuIds}, opts)` in `modules/ahu-state/ahu-running-gate.ts`.
- Refuses with 409 `AHU_RUNNING`. Message: "AHU is ON — filters are fixed to the AHU in the area now. To do any
  action, raise a request to switch the AHU OFF." Details: `{ ahus: [{ id, name }] }`.
- Called BEFORE the signature in every write that touches a filter of an ON AHU:
  - cycle writes: start / advance / advance-with-checklist / submit-checklist / bypass / terminate / bulk-operate;
  - retire, replace, replacement-schedule execute;
  - RFID assign / unassign / re-tag;
  - manual status / lifecycle moves;
  - filter move / delete / edit;
  - Super Admin console writes on such a filter.
- Offline replay is exempt, recorded as `replayExemptGates: 'AHU_RUNNING'`.

**FCR** (`apps/api/src/modules/fcr/`, prefix `/api/fcr`)

`POST /requests { items: [{ type:'FILTER', filterId } | { type:'AHU', ahuId }], remarks }`:
- Needs FCR_REQUEST and a configured request role; reauth REQUEST_FCR.
- A Super Admin's own request is approved at once.

`GET /requests?status&from&to&page&limit` (FCR_VIEW). Returns `{ items, total }`; each item is a request with its
items and progress `{done, total}`.

`POST /requests/decide { requestIds, action, remarks }`:
- Needs FCR_APPROVE and a configured approve role; reauth APPROVE_FCR / REJECT_FCR.
- No one may decide their own request.
- APPROVE freezes `covered_filter_ids`.

`GET /tasks?from&to` (FILTER_OPERATE or Super Admin). The My Tasks feed: open and done FCR items with per-filter
progress.

**Start-cycle with reasonKey 'FCR'** requires an OPEN, approved item covering that filter (400
`FCR_TASK_REQUIRED` otherwise) and sets `cleaning_cycles.fcr_item_id`.

**On cycle COMPLETED with fcr_item_id:**
- Mark progress.
- An item is done when every covered filter has a COMPLETED FCR cycle after the approval.
- The request is COMPLETED when all its items are (audit FCR_TASK_COMPLETED).

**Web popup:** `apps/web/src/components/ahu-running-dialog.tsx`, mounted once in AppLayout and in the tablet
wrapper.
- The api-client emits an event for any response with code `AHU_RUNNING`; the dialog shows the message and the AHU
  names.
- On the tablet's offline path, `lib/ahu-running-cache.ts` (new file; refreshed online, like
  `pm-pending-cache.ts`) shows the same dialog offline.

### Worker split

**ADMIN**: FOUNDATION, first, then it messages "foundation ready".
- Schema + migration, with `verify-migrations` passing.
- Shared catalog: permissions, tree, sidebar, reauth, audit actions / templates, counts tests.
- The 2 config defs, with config-discovery, Role Assignments cards and the 12-touchpoint rule.
- The FCR cleaning reason: migration + seed / baseline.
- main.tsx routes and sidebar entries pointing at 2 stub pages.

**CLEANING**
- The `ahu-state` API module: routes, service, running-map, gate helper.
- Gate wiring in `filter-operations/**`, including retire / replace / bulk.
- FCR start-cycle and completion hooks in `filter-operations/**`, calling SCHEDULES' service functions.
- The global popup and the api-client event.
- The tablet `mobile-operations.tsx` cache and offline refusal.

**FILTERS**
- Gate in `assets/**` (identifiers, status / lifecycle, edit / delete), `hierarchy/**`, `super-admin` filter
  writes, and replacement-schedule execute (call only).
- The Filters page and `mobile-wrapper.tsx`: the RFID / replace screens show the popup, and the tablet My Tasks
  view renders FCR tasks with SCHEDULES' component.

**SCHEDULES**
- The `fcr` API module: requests, decide, tasks feed, and the progress / completion service functions that
  CLEANING calls.
- My Tasks web integration, plus a shared FCR task card component for the tablet.
- Notifications to approvers and requester for BOTH modules.

**AUDIT**: both web PAGES, built against the API contracts above.
- `routes/ahu-state/index.tsx` and `routes/fcr/index.tsx`.
- Dropdowns, single / bulk selection, a request dialog with remarks.
- Requests tab with status chips, and approve / reject (single + bulk).
- History with `DateRangeFilter`, a status filter, and PDF / Excel export through `report-labels.ts`.

Until "foundation ready", workers may write code that does not need the new Prisma types: pages against the
contract, the inventory of gate sites, test plans. Everything else comes after.

### Contract additions

- **2026-12-01, `GET /api/fcr/scope`** (SCHEDULES; asked for by AUDIT).
  - **Gate:** any of FCR_VIEW / FCR_REQUEST / FCR_APPROVE.
  - **Returns:** `{ ahus:[{id,name,areaId,areaName,blockId,blockName,runningState}],
    filters:[{id,name,ahuId,openFcr}] }`. Only active AHUs and counted filters are listed.
  - **Why:** the FCR page dropdowns would otherwise depend on `/api/hierarchy` (ASSET_VIEW).
- **2026-12-01, export reauth rows** (ADMIN): `EXPORT_AHU_STATE_REQUESTS` and `EXPORT_FCR_REQUESTS`, with their
  `REPORT_EXPORT_ACTIONS`. AUDIT adds the API REPORT_EXPORT_NAMES / GATES, `report-labels`, `export-surfaces` and
  `report-types` entries.
- **2026-12-01, gate scope decisions** (FILTERS' questions, defaults accepted):
  - **Filter create:** single, instances and bulk create under an ON AHU are refused. Bulk refuses per row.
  - **Review / approve / reject:** left open. Resubmit is gated.
  - **Super Admin data console:** cleaning-cycle / filter-event CRUD on a filter of an ON AHU is gated. Pure
    record corrections are left open.
  - **AHU / Area / Block:** renames and status changes are left open. DELETE is gated, because it cascades.
  - **Super Admin console gate:** a preHandler that runs before `requireDataEditReauth`.
  - **Clients:** one `isAhuRunningError(e)` predicate (from CLEANING) means no double message alongside the
    global dialog.
