**CORRECTED 2026-12-03: not a finding.** Those are activity counters, reset by an unclean shutdown; planner statistics (`pg_stats`, `reltuples`) were present. ANALYZE after upgrade / restore added as insurance (`6844f6f`)

Operator request 2026-12-02 (late): full performance audit of search, date ranges, large history and request
failures; report first, then implement the approved fixes. This report builds on the 2026-11-17 audit
(`docs/production-readiness/2026-11-17-delta/`, findings F-01…F-25, appendices A–D: every page → API call map,
backend static review, one-year measurements) and on the "fix everything" work of 2026-12-02 (commits `13fc5a8`,
`8c20bc5`, `59748ed`, `31a4865`, `61e46fb`), which fixed most of them. Everything below was re-measured on the
build of `13fc5a8` unless marked otherwise.

**Evidence tags.** MEASURED = run on this PC today (numbers below); STATIC = read in the code (file named);
CARRIED = 11-17 measurement, not repeated; ESTIMATE = expected effect, not measured.

**Test data.** `digilog_perf` = one year of synthetic volume: 7.4 M audit rows (3.6 GB + 1.7 GB indexes),
6.2 M filter events (2.7 GB + 1.3 GB), 569 k cleaning cycles, 3,232 assets (≈ 3,000 filters). `digilog_day1_perf` =
go-live shape. Production build, API pool pinned as installed (10 connections, 5 s wait), statement limit 30 s.
PC: 8 logical cores, 16 GB RAM (1.2–2.8 GB free during the runs), NVMe SSD, OneDrive syncing, Chrome open.

---

## 1. Summary

| # | Class | Finding | Status |
|---|---|---|---|
| P-1 | **Critical** | 100 users for 10 min do not complete: the single Node process saturates serialising large answers for every tablet on every poll. In 210 s of the failed run the API served 1.9 GB: `assets/instances` 32 % (2.2 MB × 295), `batch-states` 26 % (11 MB × 45), `identifiers` 15 %, `hierarchy/tree` 13 %, `hierarchy/filters` 7 %. Between scans most of those answers are identical from poll to poll, but `instances` and `hierarchy/filters` carry each filter's live cycle state, so they change with every scan. | OPEN (MEASURED) |
| P-2 | **High** | Postgres runs with the default 128 MB `shared_buffers` and 4 MB `work_mem` — on this PC AND on every customer install (the installer never sets them); the quoted server has 64 GB RAM. Sorts spill to disk (CARRIED D3). Its effect on the slow first view below is NOT proven (a cold window costs Postgres only 78 ms in psql). | OPEN (MEASURED config) |
| P-3 | **High** | Audit Trail text search scans all 7.4 M rows past ~90 days: 2–8 s up to 90 days, refused at the 30 s limit (`QUERY_TIMEOUT`) for 1 year / all. No trigram index; the search ILIKEs 7 columns. | **FIXED 2026-12-03**: 7 trigram GIN indexes (migration 20261203170000); one-year rare-term search 503 at 30 s -> 173 ms in-app |
| P-4 | **High** | The FIRST view of a 30–90-day window of Audit Trail / Filter Events takes 0.9–9.5 s in the app (the count was 4.4 s in the slow-query log), while the same statement shape costs 24–82 ms in psql cold or warm, with literal or parameter values and a generic plan. The exact cause is NOT pinned down yet (the logger truncates the statement). | OPEN, cause to capture (MEASURED) |
| P-5 | Medium | One audit-list enrichment query (an `IN (…)` of many ids) took 1.1 s on a cold cache. | CLOSED 2026-12-15: re-measured, 212 ms for the largest piece (1,000 cycle ids, primary-key index), no change (see 2026-12-10-security-audit/D-database.md) |
| P-6 | Medium | Table statistics on the two big tables were never refreshed on the copy (`last_analyze` / `last_autoanalyze` empty). | OPEN (MEASURED) |
| P-7 | Medium | Every response is sent uncompressed (no `@fastify/compress`); the tablet downloads 11–19 MB `batch-states` and 2.2 MB `instances` over Wi-Fi. | OPEN (STATIC) |
| — | — | F-01…F-25 of 11-17: fixed 2026-12-02 except F-15 (= P-1) — §6. | FIXED |

No finding needs a date-range ban: every list is server-paged, so a longer range does not make the answer bigger.
The only refusal is the Audit Trail **search** past ~90 days (P-3), and §4 gives the way to lift it.

---

## 2. Affected pages and endpoints

| Page (web / tablet) | Endpoint(s) | Problem | Finding |
|---|---|---|---|
| Every tablet screen (`/m` shell), desktop Filter Operations | `GET /api/assets/instances` (30 s poll), `/api/assets/identifiers` (30–60 s), `/api/filters/batch-states` (5 min + sync), `/api/replacement-schedules/tasks` + `/blocked-filters` (30 s), `/api/pm-schedules/due` (120 s) | CPU per poll × number of tablets saturates the one Node process; every other request then waits (config reads 7–12 s under load) | P-1, P-7 |
| Audit Trail (+ FDM Audit tab) | `GET /api/audit` | cold first read of a window (P-2/P-4); search past ~90 days refused (P-3) | P-2, P-3, P-4, P-5 |
| FDM Filter Events tab | `GET /api/filters/events` | cold first read 1.2–6.0 s for 7–90 days | P-2, P-4 |
| Dashboard | `/api/filters/dashboard-stats` | bounded 12-02 (≤ 3 queries at once, all-time tiles cached 10 min) | fixed (F-13) |
| My Tasks, tablet PM | `/api/pm-schedules/due`, `/pending-tasks-map` | fixed 12-02 (single read, bulk map, indexes); idle `/due` 272 ms | fixed (F-01, F-10, F-11, F-19) |
| Cleaning Record, Cycles, Notifications, RFID Track Record, QNN, notification logs | their list endpoints | fast at every range (§3) | — |

## 3. Measurements (MEASURED, 2026-12-03, one-year copy, one request at a time)

Ranges end at the last day of the generated history (2026-10-17). `10000+` = capped total. Times are the FIRST
request for that window unless noted, i.e. as a user experiences it on a server that has not read it recently.

| Endpoint | 1 day | 7 days | 30 days | 90 days | 1 year | all |
|---|---:|---:|---:|---:|---:|---:|
| `/api/audit` (ADMIN) | 133 ms | 513 ms | 1.2 s | **7.2 s** | 246 ms | 56 ms |
| `/api/audit` search, common term (2,803 hits / 30 d) | 342 ms | 2.0 s | 3.7 s | 6.0 s | **503 at 30 s** | **503 at 30 s** |
| `/api/audit` search, rare term (0 hits) | 399 ms | 1.4 s | 2.9 s | 8.4 s | **503 at 30 s** | **503 at 30 s** |
| `/api/filters/cycles` | 147 ms | 72 ms | 88 ms | 91 ms | 286 ms | 148 ms |
| `/api/filters/cycles` + search | 45 ms | 43 ms | 228 ms | 561 ms | 1.0 s | 1.1 s |
| `/api/filters/events` | 26 ms | 1.2 s | 1.8 s | **6.0 s** | 189 ms | 9 ms |
| `/api/filters/cleaning-record` | 349 ms | 63 ms | 57 ms | 86 ms | 174 ms | 159 ms |
| notifications / RFID track record / QNN / notification logs | ≤ 39 ms / ≤ 518 ms / ≤ 17 ms / ≤ 13 ms at every range (small volumes in this data) | | | | | |

Other single requests: audit page 2,000 = 696 ms; cleaning record page 2,000 = 539 ms; cycles `limit=5000` over 30 days
= 1.8 s / 6 MB (the cap's edge); cycles `limit=1000000` = 400 `PAGE_TOO_LARGE` in 20 ms; audit exact total for 1 year
(exports) = 5.1 s (7.39 M rows).

**Cold vs warm (same build, profiling instance):** audit 30-day window never read before **9.5 s**, again 16 ms;
another 90-day window 0.9 s, again 18 ms. Part of "again" is the API's own 60 s count cache.
**What was ruled out for the slow first view (P-4):** the slow-query log shows the visibility-filtered capped count
(`user_role <> 'SUPER_ADMIN'`, `action NOT IN (…)`, `lib/audit-visibility.ts`) at 4,411 ms for the 90-day window. The
same statement shape in psql: 24 ms warm; 78 ms on a window nobody had read (652 pages from disk); 82 ms as a
prepared statement with every value — the row limit included — as a parameter under a forced generic plan. So it is
neither the disk alone nor the plan cache. Not yet checked: the exact statement Prisma sent (the log line is
truncated) and what ran beside it. Next step: `auto_explain` (log plans over 1 s) on the perf database only
(`ALTER DATABASE digilog_perf SET session_preload_libraries …`, no restart), then repeat the first views.

**Load (MEASURED 2026-12-02, go-live copy, 100 users, 10 min):** current client model (10-23 model + the 30 s
AHU-map poll) aborted at ~210 s — 4,531 requests, 0 errors, p50 419 ms, p95 6.2 s, p99 14.1 s; slowest
`batch-states` p95 27 s, replacement tasks / blocked filters 15 s, `/due` 12.9 s, plain config reads 7–10 s. The
10-17 model aborted at ~60 s. Idle single requests cost what they did on 11-17 (`/due` 272 ms vs 294 ms), so no
per-request regression was found; under load the Node process is the bottleneck (CARRIED 11-17: Postgres averaged
1.5 active connections of 10).

**Pool flood (MEASURED 2026-12-02):** 12 simultaneous no-range Audit searches on the one-year copy: all end in
5–30 s (5 × `QUERY_TIMEOUT`, 7 × `SERVICE_BUSY`), `/api/health` max 43 ms and never failed (was max 10 s with 503s);
other app reads wait for the pool meanwhile (branding 5 of 8 × 503 after 5 s).

## 4. Root causes, fixes, risks (prioritised)

### P-1 Critical — tablet polls rebuild multi-megabyte answers for every tablet

- **Where.** `assets/routes/instance.routes.ts` (`GET /instances`), `filter-operations/routes.ts:334`
  (`GET /batch-states`), `assets/routes/identifier.routes.ts` (`GET /identifiers`); pollers in
  `routes/mobile/mobile-wrapper.tsx` and `lib/offline-sync-service.ts`.
- **Cause.** Each call re-reads the database and JSON-serialises the whole answer (2.2 MB / 11–19 MB / 1.1 MB) on
  the one Node thread; with most of the 100 simulated users on tablets polling, serialisation alone keeps the event loop busy, so every request
  queues behind it. Nothing changed between polls in most cases.
- **Fix, step A (recommended, contained, no client change).** A shared, versioned cache of the SERIALISED answer for
  `assets/instances`, `assets/identifiers`, `hierarchy/tree`, `hierarchy/filters` (≈ 67 % of the bytes in the failed
  run): build once, serve the same bytes to every caller until the data behind it changes. **Caveat (STATIC,
  2026-12-03):** only `identifiers` is truly rarely-changing — `instances` and `hierarchy/filters` carry each
  filter's `currentLifecycleState` / `currentCycleId` / `lastCleanedAt`, which change with every stage scan. So the
  version must move on every such write, with no stale window: a transactional change counter bumped in the SAME
  transaction as the write (a statement trigger on the source tables updating one row per domain — writes already
  serialise on the audit-chain lock, so the extra row lock adds no new contention), read with one primary-key lookup
  per poll; concurrent polls of one version share a single build. The saving is therefore polls ÷ writes per
  interval — large between scans, small during a burst of scans; to be measured, not assumed. Per-role / per-query
  differences (and the opt-in visibility scoping, `instance.routes.ts` `isScopingConfigured`) are part of the key.
  Then rerun the 100-user test.
- **Not for `batch-states`.** Its data changes with every scan (each cycle write), so a version cache would almost
  never be reused, and a TTL cache would hand a tablet the old state just after its own write. It belongs to F-15:
  return only the states changed since the tablet's last version (delta sync). Its own plan, client + server +
  offline surface — needs approval.
- **Step B, separate (needs approval: protected offline surface).** `ETag` / `304 Not Modified` so an unchanged poll
  sends no body at all. It changes what the tablet's sync code receives.
- **Risk.** A stale answer if a write path forgets to bump the version → mitigated by the TTL and by one central
  bump helper with a test per write path. **Estimate:** serialisation of unchanged reference data drops to a buffer
  write; expected to let 100 users complete (to be measured on a quiet PC, not promised).

### P-2 High — Postgres memory left at defaults

- **Where.** `scripts/provision-db.ps1` (writes `postgresql.conf`: port, listen address, logging — no memory
  settings), the upgrade path, this dev cluster (`shared_buffers` 128 MB, `work_mem` 4 MB, `effective_cache_size` 4 GB).
- **Cause.** 128 MB of Postgres buffer for ≈ 9 GB of hot tables at one year (audit 3.6 + 1.7 GB, events 2.7 + 1.3 GB);
  the rest relies on the Windows file cache. 4 MB `work_mem` makes larger sorts spill to disk (CARRIED D3: 23 MB
  external merge in the PM-due query before its 12-02 rewrite).
- **Fix.** Set from the machine's RAM at install / upgrade (`ALTER SYSTEM`, then a Postgres restart): `shared_buffers`
  ≈ 25 % of RAM (≈ 16 GB on the quoted 64 GB server), `effective_cache_size` ≈ 50–60 %, `work_mem` 16–32 MB,
  `maintenance_work_mem` 512 MB–1 GB. App connections are capped at 10 + 1 (health), so `work_mem` × connections stays small.
- **Risk.** Needs a Postgres service restart (a maintenance window on the customer server). On this PC every database
  shares one cluster, so a restart takes the operator's dev DB down, and with 1–3 GB free RAM a large value cannot be
  tried here: the direction can be shown on the throwaway :5433 cluster with a modest value; the real gain can only be
  measured on the server. **Estimate:** fewer disk reads and no spilled sorts; its share of the slow first view (P-4)
  is unproven.

### P-3 High — Audit Trail search past ~90 days cannot finish

- **Where.** `audit/routes.ts` (list `where.OR` of 7 `contains … insensitive` clauses + `payloadSearchIds` inside
  ≤ 31 days).
- **Cause.** `ILIKE '%term%'` cannot use a b-tree index; past ~90 days the scan of 7.4 M rows exceeds 30 s.
- **Options.** (a) `pg_trgm` GIN indexes on the searched text columns (`user_name`, `action`, `target_id`, `reason`, …):
  index-assisted `ILIKE` at any range; costs disk (several hundred MB at one year, ESTIMATE) and a little time on
  every audit insert, which runs inside the chain lock. (b) Exact filters (user, action, target) already exist as
  dropdowns and are index-backed — make them the first choice in the UI. (c) A background "search the whole history"
  export that runs past 30 s off the request path. **Recommended:** (a) on 2–3 columns after measuring the insert
  cost, plus (c) for multi-year searches; keep the 30 s limit for interactive requests.

### P-4 High — slow first view of a 30–90-day window (cause still to be captured)

- **Where.** `audit/routes.ts` list (`Promise.all` of the page read, `cachedAuditCount` → `lib/capped-count.ts`, then
  the enrichment reads), `filter-operations.service.ts` `getEvents` (page read + capped count).
- **What is known.** App first view 0.9–9.5 s, repeat ≈ 20 ms (partly the app's 60 s count cache); the same count
  shape costs 24–82 ms in psql however it is run (§3). **Fix only after the cause is captured** (`auto_explain` on the
  perf DB, §3). Candidate fixes, depending on what it shows: a covering index
  `audit_trail (timestamp) INCLUDE (user_role, action)` (and the `filter_events` equivalent) if the count is the
  slow statement; a change to how the query is built if Prisma sends a different statement; P-5 if the enrichment
  dominates. **Risk** of the index: size + an insert cost inside the audit chain lock.

### P-5 Medium — slow audit enrichment query
One enrichment query with a long `IN (…)` of ids took 1,113 ms on a cold cache (profiling instance). Find the
statement (2026-05-20 enrichment, `audit/routes.ts`), EXPLAIN it, and index / batch it as needed.

### P-6 Medium — statistics
`ANALYZE` after a restore / upgrade (the restore helper and `upgrade.ps1`), and confirm autovacuum analyse runs on
the big tables. Cheap; protects every plan above.

### P-7 Medium — no compression
`@fastify/compress` (gzip/br) for JSON above a size threshold. Cuts the tablet download of `batch-states` /
`instances` several-fold (ESTIMATE ~5–10×, JSON compresses well) at some CPU cost per response — combine with P-1's
cached bytes (compress once, serve many) so it does not add to the CPU problem.

## 4a. Limits in force, why, and what the user does instead

| Limit | Why it exists | What the user does instead |
|---|---|---|
| Names / values INSIDE audit records are searched only within ≤ 31 days (`VALUE_SEARCH_MAX_DAYS`, `audit/routes.ts`; the columns — user, action, target, reason — are searched at any range) | Searching the JSON payloads of 7.4 M rows took 37–100 s (F-02) | Narrow the range to ≤ 31 days for a payload search; P-3 (c) would add a background whole-history search |
| One request may run a database statement for at most 30 s (`lib/database-url.ts`) | One unbounded search held a pool connection for 90 s; 12 of them took `/api/health` (and every tablet) down (F-02/F-03) | The page says "narrow the date range or the search"; exports and verify-chain run without the limit; P-3 would let wide searches finish inside it |
| One answer of `/api/filters/cycles` / `/events` carries ≤ 5,000 rows (`page-row-cap.ts`) | One request built a 424 MB answer in 57–69 s (F-05) | Page through (every screen already does; page 2,000 answers in < 0.7 s); old APKs → install the current APK |

No limit removes access to historical data: every record of any date stays reachable by paging, the exact filters
and narrower searches.

## 5. Questions answered from the brief

- **Search on the server?** Yes on every list (12-02 made FDM, notifications, PM entries, cycles and events
  server-side; Approvals tiles count all pages). **Debounce?** The server-searched boxes wait for typing to pause (300 ms on the FDM tabs; not re-checked on every page today). **Stale requests?** SWR keys
  per query; a held-back stale response does not overwrite a newer one (CARRIED 11-17, Scenario 5 PASS).
- **Pagination strategy.** Offset pagination with a TOTAL sort order (12-02: column, then `chain_position`, then
  `id`) and capped totals ("10,000+") is right for these screens: users page near the top, page 2,000 still answers
  in 0.5–0.7 s. Keyset (cursor) pagination is recommended only for whole-history exports; the Audit export already
  pins its end instant so new rows cannot shift its pages.
- **Large date ranges.** Lists are paged, so a longer range never makes the answer larger; the cost is the count and
  cold reads (P-2, P-4). Exports of very large ranges are bounded by the configurable export limit; a multi-year
  export should become a background job (with P-3 (c)). No historical access is removed.
- **Request failures and their causes (MEASURED 12-02):** `503 QUERY_TIMEOUT` = a statement over 30 s (only the
  wide Audit search, P-3); `503 SERVICE_BUSY` = pool full for 5 s (only during the flood); `503
  DATABASE_UNAVAILABLE` = database down (was 500 after 10–17 s); `400 PAGE_TOO_LARGE` = a tablet APK older than
  2026-10-23 asking for every cycle; `403` = permission (expected; e.g. QA has no Block Changes). No 429 outside the
  three login limits; no 502/504 (no reverse proxy); the client has no request timeout of its own, the server's 30 s
  bounds every request now; tokens refresh every 30 min and no request outlives that.
- **Loading / error states.** Fixed 12-02 (F-07): error + Retry instead of an empty list, "—" tiles, "could not
  refresh" while rows stay, config forms never show defaults after a failed load; one failed read does not blank the
  page; the crash screen keeps the sidebar and resets on navigation.
- **Frontend rendering.** Tables render one server page (10–100 rows); virtualisation is not needed. The heavy
  client work is the tablet's offline cache of the big answers (P-1).

## 6. Status of the 2026-11-17 findings

F-01 (`/due` double read) fixed 11-17/12-01; F-02/F-03 bounded (default 31-day range, 30 s statement limit, health on
its own connection); F-04 single-flight + back-off + paced fallback; F-05 5,000-row cap; F-06 logs outside OneDrive;
F-07/F-08/F-09 web error states, one tree shape, boundary reset; F-10/F-11/F-19 PM reads + indexes; F-12 replacement
lineage index + map lookup; F-13 dashboard bounded; F-14 role index + capped Debug Traces; F-16 503 mapping; F-17 user
delete in one transaction; F-18 LDAP timeout; F-20 tablet lists read whole; F-21 FDM search / approvals / exports;
F-22/F-23/F-24/F-25 tooling, locks, boot sweeps. **Open: F-15 (= P-1).** Details: CHANGELOG 2026-12-02.

## 7. Implementation plan (each step: measure before → change → test → measure after)

1. **P-1 step A (code, contained, no client change):** versioned shared cache of the serialised answer for
   `instances`, `identifiers`, `hierarchy/tree`, `hierarchy/filters`; a test per write path that must bump the
   version; then the 100-user run on a quiet PC (OneDrive paused, Chrome closed). *Needs approval of the approach.*
2. **P-4 capture (diagnostic only):** `auto_explain` on `digilog_perf`, repeat the first views, then pick the fix.
3. **P-6 + P-2 (installer / upgrade scripts):** size the Postgres memory settings from the machine's RAM and `ANALYZE`
   after restore / upgrade. *Needs approval: a Postgres restart on each server at install / upgrade.* Measured on the
   server (or the throwaway :5433 cluster for direction), not on this PC.
4. **P-1 step B — ETag / 304** for those reads. *Needs approval: protected offline surface.*
5. **P-7:** compression of large JSON (after step 1, so cached bytes are compressed once).
6. **P-3:** measure `pg_trgm` index size and insert cost on the perf copy, then decide (a)/(b)/(c) with the operator.
7. **P-5:** find and fix the slow enrichment statement.
8. **F-15 delta sync** for `batch-states` — its own plan (client + server + offline surface).

Not measured here (honest gaps): frontend render times per page (11-17 found no render bottleneck; tables are paged),
per-request database query counts at load (needs the profiling instance under load), a quiet-PC 100-user run.

---

## 8. Results of the approved steps (2026-12-03)

All MEASURED on this PC, one-year copy `digilog_perf`, in-process app (the e2e harness) unless noted.

### Step 1 — P-1 shared versioned copy of the four tablet lists (`d0e5d16`)
Cache off (= before) → on, operator account, repeat polls with no change between: `assets/instances` 848 → 15 ms
(2.2 MB), `assets/identifiers` 158 → 10 ms, `hierarchy/tree` 483 → 15 ms, `hierarchy/filters` 390 → 14 ms; 20
simultaneous `instances` polls 6.8 s wall / 19.5 s CPU → 0.3 s / 0.5 s. Bodies byte-identical. Correctness rests on
`cache_versions` counters moved by commit-time triggers (DECISIONS #47). Not covered: `batch-states` (F-15).
**Still to do: the 100-user rerun on a quiet PC.**

### Step 2 — P-4 cause captured and fixed
auto_explain needs a superuser this PC lacks, so the app's exact statements were captured in-process (full SQL +
params). The only slow statement of a first view was the capped total:
`SELECT COUNT(*) FROM (SELECT id FROM audit_trail WHERE … ORDER BY id ASC LIMIT 10001)`. Prisma adds the
`ORDER BY id` to every `count({ take })` (and `orderBy: []` does not remove it). EXPLAIN (ANALYZE, BUFFERS), cold
month: `Index Scan using audit_trail_pkey`, 118,647 rows examined, **115,377 pages read**, 2.6 s (13.3 s in the app on
another cold month). Same filter `ORDER BY timestamp`: `audit_trail_timestamp_idx`, **646 pages**, 86 ms. The §3 psql
checks had used the statement without the `ORDER BY` — that is why they were fast.
Fix: an `orderBy` on the date column for every bounded count (audit list, Debug Traces, events total + page cap,
cycles page cap). After, first view of windows never read: Audit 30 d **13.3 s → 254 ms**, 60 d 84 ms, 90-day common-
term search 230 ms (6.0 s in §3); Events 90 d **6.0 s → 167 ms**, 30 d 11 ms, 7 d 10 ms.

### Step 3 — P-2 / P-6 installer (`6844f6f`)
`scripts/set-pg-memory.ps1` (install: before first start; upgrade: restart once when changed, rollback if Postgres
will not start) + ANALYZE after upgrade / restore. P-6 corrected: the empty `last_analyze` were activity counters
reset by an unclean shutdown; planner statistics were present. The memory gain itself must be measured on the server.

### Step 4 — P-3 pg_trgm study (indexes built and dropped again; nothing left on the copy)
| | Without | With 7 GIN trigram indexes (one per searched column) |
|---|---|---|
| 1-year search, rare term (count) | 17.8 s, parallel seq scan | **1.5 ms**, BitmapOr of the 7 indexes |
| 1-year search, term in 4.5 M rows (full count) | — | 14 s (seq scan; the app's capped count + page stop early) |
| Build on 7.4 M rows | — | ≈ 3.4 min (target_id alone 1 min 53 s) |
| Disk | — | **1,071 MB** (target_id 591, action 155, user_id 133, target_type 90, user_role 86, reason 8, user_name 8) |
| 5,000 one-row inserts (as `auditLog` writes) | 191 ms | 878 ms → **+0.14 ms per audit write** |

Options for the operator: (a) all 7 (≈ 1.1 GB at one year, any rare-term search instant); (b) 6 without `target_id`
(≈ 0.48 GB; a search for part of a record id would still scan); (c) none (the 30 s limit keeps refusing whole-year
rare-term searches). **Correction + decision:** (b) would NOT work: the search ORs all seven columns, and Postgres can use the indexes only
when every branch has one. (a) was implemented (operator: "fix whatever pending"), migration 20261203170000. In-app
after: one-year rare-term search **173 ms** (was 503 at 30 s), all-dates rare term 9 ms, one-year common term 144 ms.

### 100-user rerun (2026-12-03, after steps 1–3 + the P-4 fix)
Same set-up as the failed 12-02 run: production build on `digilog_day1_perf` :3102, pool 10 / 5 s, scenario
`web-users-1202`, profile `high` (100 users, 10 min). PC: ~2.8 GB free, Chrome open, OneDrive running (not quiet).

| | 12-02 (before) | 12-03 (after) |
|---|---|---|
| Outcome | ABORTED at ~210 s | **COMPLETED 10 min** |
| Requests / errors | 4,531 / 0 | 12,947 / 0 |
| p50 / p95 / p99 | 419 ms / 6.2 s / 14.1 s | **20 ms / 230 ms / 474 ms** |
| Slowest (p95) | `batch-states` 27 s | `batch-states` 959 ms, `/due` 415 ms |

**The 100-user pass mark is met.** Note: the build included another session's uncommitted work-in-progress (role,
replacement and backup edits), none of it on these read paths. `batch-states` (F-15) is still the heaviest answer.
