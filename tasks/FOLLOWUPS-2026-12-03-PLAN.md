# Follow-ups after 2026-12-03 — status

**Operator decisions (2026-12-03):**
- **Item 1:** "fix the open things" → **DONE 2026-12-03/04** (see its section).
- **Items 2 and 3:** "After go-live" → **DEFERRED**. They touch the tablet's protected offline sync, and the
  100-user test passes.
- **P-7 compression:** not started (a new dependency, its own decision).

Three items left open by the 12-02 "fix everything" and the 12-03 performance audit. Each changes a lot of code
or the tablet's protected offline sync, so each needs an explicit "go" before any code is written.
Context: the 100-user test now PASSES (12-03: 10 min, 0 errors, p95 230 ms; `batch-states` p95 959 ms), so items
2 and 3 are no longer blocking go-live; item 1 is a compliance item.

## 1. Audit row in the SAME transaction as the change — the remaining saves (compliance) — DONE 2026-12-04

**Done by four helpers, one module group each, reviewed by the lead.**
- **Converted:** about 110 change sites. Event-only rows were left standalone, as planned. Each group has
  `*-audit-atomic.e2e.test.ts`: a forced audit failure leaves everything unchanged; a working audit writes
  exactly 1 row.
- **Decisions taken on the way:**
  - The PM upload writes one row per (AHU, year) inside that bucket's transaction, plus the summary row
    (`summary: true`).
  - Filter review / approve / reject commit in chunks of 100 (no wider timeout, no new maxItems).
  - The JSON/BAK restore writes BACKUP_RESTORED inside the restore and takes the chain lock first.
  - LDAP provisioning / sync are no longer best-effort.
- **Left open, for the operator — ALL FOUR CLOSED 2026-12-04 (later), operator "fix everything"; see CHANGELOG:**
  - `ADMIN_REQUEST_APPROVED` (needs an intermediate claim status = a schema change). → Done without a schema change:
    the claim, the action and both audit rows are one transaction; the claim's row lock serialises two approvals.
  - The e-mail OAuth2 authorize / callback write settings with NO audit row; the callback has no user. → Done:
    `UPDATE_EMAIL_CONFIG` rows, the callback attributed to the administrator who started it (`oauth2PendingBy`).
  - login() writes three statuses with no audit row: Super Admin auto-unlock, Super Admin recovery from EXPIRED,
    and temporary-password EXPIRED→ENABLED. They need new audit actions. → Done: `ACCOUNT_AUTO_UNLOCKED`,
    `ACCOUNT_EXPIRY_AUTO_CLEARED`, `ACCOUNT_ENABLED_AT_LOGIN`.
  - A notification that fails after commit is not retried (pre-existing). → Done: `lib/notify-after-commit.ts`
    (retried twice, never fails the change). Not crash-durable: an outbox table would be a schema change.

The original plan follows.

**Rule (CLAUDE.md, 2026-12-02):** a change never commits without its audit row. Users, assets, every Super Admin
console write and the AHU check already follow it.

**Scope (STATIC, counted 2026-12-03):** 207 `auditLog(` calls in 70 files; 78 inside the change's transaction,
**129 not**. By module (not in a transaction): pm-schedules 22, config 16, auth 14, assets 8, backup 7,
checklist-profiles 7, replacement-schedule 7, dashboards 6, cleaning-profiles 4, notification-rules 4,
equipment-groups 3, filter-profiles 3, help 3, ldap 3, others ≤ 2.

**Not every one is a gap.** Classify each call first:
- *Event-only* (no data change: sign-in / sign-out, re-auth success / failure, refusals, exports, report downloads)
  — correct as is: nothing to roll back.
- *Change + audit after commit* — the real gaps: config saves (dynamic + static routes), PM schedule / entry
  writes, checklist / cleaning / filter profiles, notification rules, equipment groups, help articles, LDAP config,
  replacement schedule.

**Method per gap:** wrap the write and its `auditLog(…, tx)` in one `prisma.$transaction`; keep the lock order
filter_details → AHU rows → stage approvals → audit chain (first `auditLog` takes the chain lock); move any
notification / e-mail AFTER the commit. One module per commit, each with a test that a forced audit failure rolls
the change back (pattern: `users/__tests__/user-change-audit-atomic.e2e.test.ts`).

**Risk:** longer transactions on the audit-chain lock (writes are short; measured insert +0.14 ms with the new
trigram indexes). **Estimate:** 1–2 days; full suites after each group.

## 2. F-15 — `batch-states` sends only what changed (tablet sync; protected surface)

**Today:** `GET /api/filters/batch-states` returns EVERY active filter's state (11–19 MB at ~3,000 filters) to the
tablet on start, every 5 min and after each sync (`lib/offline-sync-service.ts:419`, `mobile-operations.tsx:725`);
desktop Filter Operations asks per block (`use-filter-operations-offline-cache.ts`).

**Proposal:** a version cursor. The answer carries `version` (the `cache_versions.cycles` counter from P-1, already
moved by every cycle write in the same transaction); the tablet sends `?since=<version>` and gets only the filters
whose state changed since then (from `filter_details.updated_at` / events after that commit), plus a `full: true`
fallback when the cursor is unknown, too old, or a restore moved the counters. The offline cache merges deltas into
its stored states instead of replacing them.

**Risk (high):** this is the offline sync — a wrong merge shows a stale stage at scan time. Needs the offline
replay / stage-order tests, a full-vs-delta equivalence test (`tests/performance/equivalence/`), and a tablet run.
Old APKs keep working (no `since` = full answer). **Estimate:** 2–3 days.

## 3. ETag / 304 for the tablet's reference lists (tablet sync; protected surface)

**Proposal:** the four lists P-1 caches already have a version per answer; send it as `ETag`, and answer
`304 Not Modified` (no body) when the tablet's `If-None-Match` matches. Saves the 1–2 MB download per poll on Wi-Fi;
the server CPU is already saved by P-1.

**Risk (medium):** the tablet's fetch / SWR path must treat 304 as "keep what I have" — the browser does this
for normal fetches, but the offline cache code reads bodies directly. Needs the offline tests + a tablet run.
**Estimate:** 0.5–1 day. **Cheaper alternative first:** P-7 response compression (gzip) for large JSON — no
client change at all, typically 5–10× smaller downloads.

## Questions for the operator
1. Start item 1 (audit-in-transaction sweep), module by module? (recommended)
2. Items 2 and 3 touch the tablet's offline sync: do them now, or after go-live (the 100-user test passes)?
3. Add P-7 compression first (no tablet change)?
