# Database indexing and query review — application-wide (2026-12-03)

**Status:** analysis and plan done. Operator decisions (2026-12-03):
- **Approved:** I-1, I-2, I-3, and I-4/5/6 (measure first, then fix).
- **Declined:** dropping the redundant indexes (I-7 stays as is).

Progress is in §8.

Labels: **MEASURED** = timed on the copy below in this review; **STATIC** = read from code;
**ESTIMATE** = reasoned, not measured.

## 1. Environment and method

| Item | Value |
|---|---|
| Environment | Development PC only. No production or qualification database was touched. |
| Database engine | PostgreSQL 18, one database (`digilog_db`). Prisma 6.19.3 ORM; migrations through `prisma migrate deploy` plus the drift guard `scripts/verify-migrations.ps1`. |
| Data measured | `digilog_perf`, a one-year copy: `audit_trail` 7.4 M rows (3.6 GB + 2.8 GB indexes), `filter_events` 6.2 M (2.7 GB + 1.3 GB), `cleaning_stage_approvals` 1.02 M, `cleaning_cycles` 569 k, 3,061 filters, 309 users. Every other table is under 3,300 rows. |
| Postgres settings on this PC | `shared_buffers` 128 MB, `work_mem` 4 MB (the defaults). The installer sets them from server memory since 2026-12-03 (P-2), so a customer server should be faster than the timings here. |
| API | Built API on port 3100, pool of 10, slow-query log at 100 ms, one request at a time. Every URL was called twice: the **first** call is cold, the **repeat** call is warm. |

What was done:
1. Catalogued every table, every index (size, definition, use count), every overlapping index and every foreign key without an index. Files: `evidence/db-inventory.sql` and `evidence/db-inventory.txt`.
2. Listed every GET route with its query parameters: 127 routes across 31 route modules (`evidence/get-routes.tsv`).
3. Swept 99 list, search, report and dashboard endpoints as Super Admin, with ranges of a month, a year, no range, a search term, a hierarchy filter and a sort (`evidence/sweep-before.json`).
4. Re-ran 25 of them, the exports included, as a **QA** and an **ADMIN** account. Those roles get the audit visibility filter and role-scoped lists (`evidence/sweep-role-*.json`).
5. Ran `EXPLAIN (ANALYZE, BUFFERS)` on every endpoint slower than 500 ms.
6. Built candidate indexes on the copy, measured them and dropped them again (`evidence/sort-study.txt`; 0 study objects left).

This builds on three earlier reviews and does not repeat them: 11-17 (`../2026-11-17-delta/`, page-by-page web and backend audit), 12-02 (F-01…F-25 fixed) and 12-03 (`../2026-12-03-audit/`, P-1…P-7).

## 2. Results at a glance (MEASURED)

**Of 99 endpoint calls, 97 answered; the 2 failures are the same endpoint (Stage Approvals, two date ranges).** 72 answered in under 100 ms on the first (cold) call. The ones that matter:

| # | Page → endpoint | First call | Repeat | Root cause | Item |
|---|---|---|---|---|---|
| 1 | **Stage Approvals** (web + tablet; opens on "all pending + last 30 days") → `GET /api/stage-approvals?from=` | **500 after 4.6 s** (30 days) / **400 after 55 s** (1 year) | same | Not an index problem. The list is **unpaged**: 30 days = 84,080 approvals on this copy. The stage-details lookup puts every id in one `IN (…)`, and past 32,767 values Postgres refuses the statement. For one year, reading the ~1 M approvals alone took 12–17 s. | I-1 |
| 2 | **Audit Trail** sorted by Role / Action / User | **7.3–7.8 s** (1 year), 0.6–0.77 s (1 month) | same | The single-column `(user_role)` / `(action)` index forces reading the whole group (463 k pages) to sort it by `chain_position` | I-2 |
| 3 | `GET /api/super-admin/data/audit-trail` (Super Admin data API; **no page reads it**, see I-3) | 2.7 s | 2.7 s | `COUNT(*)` over all 7.4 M audit rows on every call; the user-facing lists cap their counts, these did not | I-3 |
| 4 | `GET /api/super-admin/data/filter-events` (no page reads it) | 2.6 s | 1.0 s | Same uncapped whole-table count (6.2 M rows). The Cleaning Cycles tab (569 k rows) answered in 108–118 ms. | I-3 |
| 5 | Cleaning cycles, search over 1 year | 1.2 s | 0.9 s | `cycle_code ILIKE '%…%'` cannot use a b-tree index | I-4 |
| 6 | `GET /api/pm-schedules/pending-tasks-map` (tablet missed-PM cache) | 1.6 s | 1.3 s | Not captured yet | I-5 |
| 7 | PM schedule export (`entries/export.xlsx`), 2,163 rows | 2.8 s | 2.5 s | Not captured yet. The data read is small, so the index is probably not the cause (ESTIMATE). | I-6 |
| 8 | `GET /api/filters/batch-states` (tablet) | 2.1 s, 18.8 MB | 1.2 s | Size of the answer, not the query (F-15) | deferred (operator: after go-live) |
| 9 | Audit Trail search, first view of a month | 3.7 s | 0.16 s | Cold cache (P-4 / P-2) | P-4 |

Everything else measured fine. Hierarchy (blocks, areas, AHUs, filters, tree) answered in 4–65 ms warm. Filter master and RFID lookup: 2–65 ms. Cleaning record over a year (any block / AHU / search): 50–360 ms. Filter events over a year or by filter: 6–30 ms. PM entries / deviations / QNN: under 100 ms. Replacement schedule list / due / tasks / blocked: 25–60 ms. Retirement and replacement lists: 15–130 ms. Users, roles, groups: under 40 ms. Notifications and logs: under 30 ms. Admin requests, block-change requests, FCR, AHU ON/OFF: under 30 ms. Audit Trail at one year (no search, default sort) as Super Admin, QA or ADMIN: 8–157 ms. Audit export count (`exactTotal`) over a year: 3.9 s cold, then 26 ms.

## 3. Index inventory (the four large tables; every other table is under 3,300 rows)

Full list for all tables: `evidence/db-inventory.txt` §B.

| Table | Index (columns, order) | Type | Size | Serves | Verdict |
|---|---|---|---|---|---|
| audit_trail | `timestamp DESC` | b-tree | 285 MB | every date-range list / count / export (P-4) | keep |
| audit_trail | `chain_position` | b-tree | 159 MB | verify-chain, total sort tie-break | keep |
| audit_trail | `user_id, timestamp DESC` | b-tree | 514 MB | user filter + range | keep |
| audit_trail | `user_id` | b-tree | 47 MB | — (leading prefix of the one above) | **redundant**; replace (I-2) |
| audit_trail | `user_role` | b-tree | 50 MB | role filter | replace with `(user_role, chain_position)` (I-2) |
| audit_trail | `action` | b-tree | 46 MB | action filter | replace with `(action, chain_position)` (I-2) |
| audit_trail | `target_type, target_id` | b-tree | 221 MB | record history | keep |
| audit_trail | `session_id`, `signature_audit_id` | b-tree | 58 / 77 MB | session end, signature link | keep |
| audit_trail | 7 × `gin_trgm_ops` (user_id, user_name, user_role, action, target_type, target_id, reason) | GIN | 1,071 MB | column search at any range (P-3, 12-03) | keep |
| audit_trail | `(after_value->>'newFilterId') WHERE action='FILTER_REPLACED'` | partial expression | 16 kB | replacement credit | keep |
| filter_events | `filter_id, performed_at DESC` | b-tree | 422 MB | per-filter history, current state | keep |
| filter_events | `filter_id, cycle_id, event_type` | b-tree | 242 MB | stage lookups | keep |
| filter_events | `filter_id, cycle_id` | b-tree | 88 MB | — (prefix of the one above) | **redundant** (I-7, decision) |
| filter_events | `cycle_id`, `performed_at`, `event_type, filter_id` | b-tree | 76 / 174 / 66 MB | cycle lifecycle, date lists, type filters | keep |
| cleaning_cycles | `filter_id, status, started_at DESC` / `…, completed_at` / `filter_id, started_at DESC` | b-tree | 37 / 27 / 22 MB | current cycle, history | keep |
| cleaning_cycles | `filter_id, status` | b-tree | 4.7 MB | — (prefix of both above) | **redundant** (I-7, decision) |
| cleaning_cycles | `started_at`, `status`, `cycle_code` (unique), FKs | b-tree | 3.6–47 MB | lists, codes | keep |
| cleaning_cycles | one IN_PROGRESS per filter | partial unique | 152 kB | integrity rule | keep (never drop) |
| cleaning_stage_approvals | `requested_at`, `status, approver_role`, `cycle_id, stage_key`, `filter_id` | b-tree | 6–58 MB | queue, window, per-cycle | keep |

Other checks (`evidence/db-inventory.txt` §C/§D):
- **16 overlapping prefix pairs.** The four above are the only ones over 1 MB. The other 12 are small single-column indexes duplicated by a unique key (for example `pm_schedule_entries(schedule_id)` vs unique `(schedule_id, planned_date)`), under 1 MB each.
- **3 foreign keys without an index:** `filter_pipeline_connections.to_stage_id` (144 rows), `notification_rule_recipients.group_id`, `filter_profiles.default_pm_schedule_id` (tiny tables). An index would make no measurable difference. **No change.**
- **No missing index for the Block → Area → AHU → Filter hierarchy.** Those tables hold 3,232 rows and every hierarchy query measured under 65 ms. Block / area / AHU filters on the large tables go through `filter_id` (indexed on every large table) after a 3,000-row lookup.

## 4. Plan (prioritised, waiting for go-ahead)

### I-1 Critical — Stage Approvals list fails at volume (not an index problem)
- **Cause (MEASURED + STATIC):** `stage-approvals/service.ts` `list()` returns every PENDING approval plus every approval in the window, with no page. `withStageDetails` → `collectStageDetails` then loads cycles and events with one `IN (…)` of all their ids. 30 days = 84,080 approvals = more than Postgres's 32,767 statement parameters.
  - 30 days fails with 500 after 4.6 s.
  - One year runs 55 s and ends in 400 `DATA_CONSTRAINT`, which wrongly says the data is at fault.
- **Volume caveat:** this copy assumes an approval for every gated stage of every cycle (1.02 M a year). A site that gates fewer stages reaches the limit later, but any site passes it eventually, because the page always asks for 30 days.
- **Fix:**
  - Page the decided rows on the server: newest first, keyset on (`requested_at`, `id`), page size like the other lists.
  - Keep returning **every PENDING row**, because select-all and bulk approve need them.
  - Also split the details lookup into batches well under the limit, as a guard.
  - The Stage Approvals page (one component for web and tablet) gets "load more" / pages for the decided history.
- **Touches:** `stage-approvals/service.ts` + `routes.ts`, `stage-details.ts`, `routes/stage-approvals/index.tsx`, its tests, plus a new e2e test with more than 32,767 rows.
- **Not changed:** who sees what (role routing + own requests), approve / reject, AHU and segregation-of-duties gates.
- **Note (MEASURED):** in that 500 the body carried Prisma's message text. That happens only with `NODE_ENV=development` (`exposeInternalMessage`, `app.ts:309`). Installed servers run `production` and answer "Internal server error". No change needed.

### I-2 High — Audit Trail column sort (*decision: about 0.7 GB more index space at one year*)
- **Fix:** replace three single-column indexes with two-column ones, with the same number of index entries per audit insert:
  - `audit_trail(user_role)` → `(user_role, chain_position)`
  - `audit_trail(action)` → `(action, chain_position)`
  - `audit_trail(user_id)`, which is redundant → `(user_id, chain_position)`
- **MEASURED on the copy** (index built, measured, dropped):

  | Sort | Before | After |
  |---|---|---|
  | Role, 1 year | 7,263 ms | **0.6 ms** |
  | Role descending, 1 year | — | 0.7 ms |
  | Role, 1 month | 595 ms | **0.08 ms** |
  | Action, 1 month | 690 ms | **0.19 ms** |
  | Action, 1 year, page 400 | — | 143 ms |
  | Role, 1 day | — | 22 ms (the planner rightly keeps the timestamp index) |

  Built sizes: 287 MB (role) and 331 MB (action). The user index is about 250 MB (ESTIMATE). Net about +0.7 GB at 7.4 M rows, after the 143 MB of replaced indexes go.
- **Build time:** 25–29 s each at 7.4 M rows. A plain `CREATE INDEX` blocks audit writes for that time, so it runs inside the upgrade, while the service is stopped (`upgrade.ps1` stops it anyway). Prisma migrations cannot use `CONCURRENTLY`.
- **Not changed:** the sort order itself (column, `chain_position`, `id` — total, 2026-12-02), results, the checksum and the hash chain.
- **Alternative if the space is unwanted:** keep today's indexes and accept 7 s for a one-year column sort (1 month stays under 1 s).

### I-3 Medium — Super Admin data lists count whole tables
- **Correction (2026-12-03, after approval):** the Filter Data Management **tabs** read the user lists (`/api/audit`,
  `/api/filters/events`, `/api/filters/cycles`), which were already capped; no page was slow. The uncapped lists
  are `GET /api/super-admin/data/{audit-trail,filter-events,cleaning-cycles}` (API only; the page uses that
  path only to edit / delete one record) and the console's own Notifications / PM Entries tabs (small tables today).
  Fixed anyway: it breaks the "big totals are capped" rule and a direct API call cost a whole-table count.
- **Fix:** route the `paginatedList` count in `super-admin/routes.ts` through `cappedCount` (10,000, with `orderBy` on each table's date column, the P-4 rule). The tabs then show "10,000+" exactly as the Audit Trail and Filter Events pages already do. Expected: 2.7 s → tens of ms (ESTIMATE, from the same change on `/api/audit`: 2.6–13 s → 86 ms).
- **No index.**
- **Touches:** `super-admin/routes.ts`, `routes/config/filter-data-management.tsx` (total label), tests.

### I-4 Medium — cleaning cycle code search
- **Option:** a trigram GIN index on `cleaning_cycles.cycle_code`, the same pattern as P-3. Measure first on the copy: ESTIMATE about 30–40 MB, and 1.2 s → under 100 ms.
- Only if the measurement shows the gain.

### I-5 / I-6 Medium — tablet missed-PM map (1.3–1.6 s) and PM export (2.5–2.8 s)
- Capture the cause first: the slow-query log plus a timing per step.
- Fix the cause found, whether a query, an N+1 or the workbook build. No index is assumed.

### I-7 Low — redundant indexes (*decision: destructive schema change*)
- **Candidates:** drop `filter_events(filter_id, cycle_id)` (88 MB), `cleaning_cycles(filter_id, status)` (4.7 MB) and `asset_identifiers(asset_id)` (152 kB). Each is the leading prefix of another index on the same table. `audit_trail(user_id)` is handled by I-2.
- **What it saves:** about 93 MB, plus one index write per filter event and cycle insert.
- **Risk:** the planner may pick a different plan. Each query that used the dropped index is checked with `EXPLAIN` before and after.
- Recommended **only** together with an EXPLAIN check; otherwise leave them.

### Not proposed (with reason)
- **BRIN on `audit_trail.timestamp` / `filter_events.performed_at`:** the b-tree indexes already answer every range in under 160 ms warm, and a BRIN adds nothing the b-tree does not.
- **Covering (`INCLUDE`) indexes:** no measured query is held up by heap reads of an otherwise index-only plan.
- **Keyset pagination for the big lists:** deep pages measured fine (Audit Trail page 50 = 33–66 ms; cycles page 100 = 59–226 ms), because counts are capped and offsets stay under 10,000 rows. I-1 is the exception.
- **Hierarchy indexes:** see §3.

### Already done (not repeated)
- **12-03:**
  - P-1: tablet reference lists cached, 100 users now pass.
  - P-2: Postgres memory set by the installer, plus ANALYZE.
  - P-3: Audit Trail search uses trigram indexes, one-year rare-term search 30 s → 173 ms.
  - P-4: every capped count ordered by its date column, 2.6–13 s → 86 ms.
- **12-02:** F-01…F-25: missed-PM gate, `/due`, dashboard bounded, statement time limits, 5,000-row page cap on cycles / events.
- **Open from 12-03, unchanged:**
  - P-5: one slow audit enrichment `IN`.
  - P-7: no response compression (a new dependency, *decision*).
  - F-15: delta `batch-states`, deferred by the operator until after go-live.

## 5. Verification plan (for each item, once approved)
- **Same results:** the list output for the same filters is compared before and after (row ids + order) on the copy.
  - I-1: decided rows across all pages = today's list for a window under the limit.
  - I-2: sorted rows are identical, with the order unchanged.
  - I-3: the same rows, and the total equals the old total below 10,000.
- **API tests** for each touched module, plus the full API suite (detached runner). **Web tests** for the Stage Approvals and FDM pages. API and web `tsc`.
- **Migrations:** `migrate deploy` on `digilog_test_db`, the perf copies and `digilog_db` (additive or replace, never reset). `verify-migrations.ps1` PASS, with `required.sql` updated only if a guarded object changes.
- **Timings re-measured** with the same sweep (`evidence/sweep.mjs`) for a before/after table, and EXPLAIN for each new index.
- **Browser check** of Stage Approvals (web + tablet width) and the FDM tabs: no console errors, the totals labelled correctly.

## 6. What this review did NOT cover (coverage gaps)
- Write paths (POST / PUT) were not timed here. The 100-user mixed load on 12-03 covers the common ones.
- Data older than one year was not tested. The copy has one year; multi-year behaviour is inferred from the plans (capped counts, date-range indexes), not measured.
- Concurrent report generation beyond the 12-03 load test.
- Browser rendering time. Measured on 11-17 (`06_FRONTEND_PERFORMANCE.md`), not re-measured.
- Endpoints with path parameters other than one sample filter, AHU or block.
- The cause of I-5 and I-6.

## 7. Qualification impact (H)
- **Every item that changes code or schema is a change-control item.** It needs an impact assessment and regression testing before it reaches a qualification or production system. Nothing here may be applied there without approval.
- **I-1 changes how the Stage Approvals page shows decided approvals** (paged instead of one long list). This is a visible behaviour change on a GxP approval screen, and the OQ steps that open that page need review.
- **I-2 and I-7 are schema changes** (indexes only: no table, column, data, checksum or audit row changes). IQ: the database object list changes. OQ: Audit Trail sorting and filtering regression.
- **I-3 changes the FDM total label** ("10,000+"). Super Admin only.
- **No item changes report content, calculations, historical values, audit records, role access or workflow rules.** No item deletes or rewrites data.
- Measurements were taken on a development PC with default Postgres memory. They show the relative gain, not site performance. Site performance is measured at qualification on the actual server.

## 8. Progress (results as items land)

| Item | State | Result (MEASURED, one-year copy) | Evidence |
|---|---|---|---|
| I-2 Audit sort indexes | **DONE** 2026-12-03 | Role, one year: 7,263 → **0.5 ms**. Role descending: 1.2 ms. Action, one month: 690 → **0.17 ms**. User, one year: 0.28 ms. User filter still uses `(user_id, timestamp DESC)`: 1.3 ms. Retirement-list action filter: 0.3 ms. New indexes 287 + 331 + 287 MB; 143 MB dropped. | `evidence/sort-after.txt`; migration `20261203180000`; drift guard PASS (298); `audit-sort-column-indexes.test.ts`; audit tests 120/120 |
| I-1 Stage Approvals paging | **DONE** 2026-12-03 | 30 days: 500 after 4.6 s → page 1 **27–429 ms**, page 100 24–50 ms. One year: 400 after 55 s → page 1 **19–25 ms**. An old app's unpaged call past 5,000 rows: `PAGE_TOO_LARGE` in 4–31 ms. A role-scoped page with no rows: 148–818 ms (the OR on role / requester, no index needed at this size). | `evidence/approvals-after.txt`, `time-approvals.mts`; `list-paging.e2e.test.ts` (5,004 rows); stage-approvals 118/118; web 41/41; tsc 0 |
| I-3 Super Admin data lists capped | **DONE** 2026-12-03 | Whole-table count: audit trail 3,789 → **7.7 ms**, filter events 3,318 → **9.7 ms**, cleaning cycles **65 ms** (psql, the statement the list now runs). Console Notifications / PM Entries tabs show "10,000+" past the cap. | `super-admin/routes.ts` `paginatedList`; e2e 10,001-row test; web capped-total test; console e2e 37/37; web config tests; api + web tsc 0 errors |
| I-4 cycle code search | **DONE** 2026-12-03 | One year, rare code, page: 1,316 → **4.7 ms**. No-match count: 371 → **0.2 ms**. Code OR filter id: 8.3 ms (BitmapOr; the filter-id half uses `cleaning_cycles_filter_id_status_idx`, one of the I-7 "redundant" indexes the operator kept). 23 MB. | `evidence/cycle-search-study.txt`, `cycle-search-after.txt`; migration `20261203190000`; drift guard PASS (299); `cycle-code-trigram-index.test.ts`; search e2e 7/7 |
| I-5 tablet missed-PM map | **DONE** 2026-12-03 | Cause: 39,221 per-(filter, visit) probes, ~18 µs each; a narrower index alone changed nothing (716 → 716 ms). Fix: one read per filter + pick per visit in code, served index-only by the partial `cleaning_cycles_pm_completion_idx` (27 MB). Database time per call 712–988 → **158–240 ms**; whole call (repeat) 1,350 → **701 ms**. | `evidence/pm-map-after.txt`, `profile-pm.mts`; migration `20261203200000`; `required.sql`; drift guard PASS (300); equivalence test vs the old SQL; PM tests 346 + gate 104 |
| I-6 PM export | **DONE** 2026-12-03 | Cause: not the database (9–39 ms) — a new `Intl` formatter per date, 0.13–0.44 ms each. Fix: cached formatters, same text. 17,000 dates 3.9–7.5 s → **0.17–0.22 s**; PM export 1.8–1.9 s → **0.49–0.64 s**. Also speeds the replacement schedule export and PM upload results. | `evidence/bench-fmt.mts`; `format-datetime-cache.test.ts` (old vs new, 7 zones × 6 × 2 formats × 409 dates) |
| I-7 drop redundant indexes | **declined** by the operator | — | — |

I-2 rows are identical before and after, as an argument, not a measurement: the sort is total (column,
`chain_position`, `id`; `id` is unique), so the data fixes the page content, whatever plan Postgres picks.
