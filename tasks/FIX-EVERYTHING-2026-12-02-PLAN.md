# "Fix everything" — 2026-12-02 plan

Operator: "fix everything" (after the pending list of 2026-12-02). Source of the findings:
`docs/production-readiness/2026-11-17-delta/README.md` (F-xx ids), the 12-01 known limits
(`memory/project_session_2026_12_01.md`), and the OneDrive build lock found while rebuilding the APK on 12-02.

Status: **CODE DONE + COMMITTED 2026-12-02 (A1–A15, B1, B2, B5; plus the operator's same-day "a lock must not unlock automatically"). B1 = option A (refuse one answer > 5,000 rows on cycles/events) + E (time limit); B2 = items 1–3 (F-04, F-20, desktop offline AHU); B5 included. Remaining after the commit: perf retests, browser checks, APK, and the operator's admin "Lock" option (decided 2026-12-02: reuses the Unlock permission; ENABLED accounts only; Enable/Disable refuse LOCKED; one login message). Details: CHANGELOG 2026-12-02.**

## A. Fix without asking (the report's own recommended options; behaviour/answers unchanged)

| # | Item | What changes |
|---|---|---|
| A1 | F-03 time limits | Statement / lock / idle-in-transaction timeouts on the APP's connections only (not migrations, pg_dump, restore scripts); long in-app jobs (verify-chain, backup/restore, exact-total exports, restore gate) lift it for their own transaction. Pool pinned (`connection_limit`/`pool_timeout`) in `install.ps1` AND the upgrade path. `/api/health` answers within the tablet's 5 s probe even when the pool is busy. How Prisma 6.19 passes the timeout is checked in its source first, not assumed. |
| A2 | F-02 Audit Trail search | Page opens with a default date range (last 31 days, widenable). Search rules unchanged. |
| A3 | F-07 / F-08 / F-09 web | Error + Retry instead of "no records" on Audit Trail, My Tasks, Notifications, Replacement List (and the other list pages the report names); one `/api/hierarchy/tree` shape for all pages; error boundary resets on navigation and keeps the sidebar. |
| A4 | F-10 / F-11 PM pending map + gate | Read only unresolved visits (same answers); one bulk pass for the pending map instead of AHU-by-AHU. No date cutoff. |
| A5 | F-12 / F-14 / F-19 indexes | Additive migration(s): replacement lineage (`after_value->>'newFilterId'`), audit role sort, `(filter_id, started_at DESC)` for latest cycle. Debug Traces stops exact-counting the whole trail every 10 s. `migrate deploy` only; drift guard (`verify-migrations.ps1`) must PASS. |
| A6 | F-13 dashboard | The two all-time scans bounded / cached so a refresh does not occupy the pool. |
| A7 | F-16 DB-down errors | Unreachable DB → 503 SERVICE_BUSY, fast, not 500 after 10–17 s. |
| A8 | F-17 bulk user delete | Audit rows + delete in ONE transaction. |
| A9 | F-18 LDAP | Operation timeout so a stalled directory cannot hang login. |
| A10 | F-21 | FDM Block Changes honours the date range; FDM search + Approvals tiles not limited to the current page; RFID track record / QNN exports not stopped at 500. |
| A11 | F-22 / F-24 / F-25 | Backup cleanup `.catch`; redact/hard-delete take locks in one order; `pm_overdue_check` + `password_expiry_check` also at boot; deviation-sweep close N+1; session sweep evicts the auth cache; `/stage-approvals/queue` GET writes no audit rows. |
| A12 | F-06 / F-23 dev + perf tooling | Dev `LOG_DIR` outside OneDrive; `throwaway-pg.mjs` spaced-path fix; `restart-under-load.ps1` hang; `start-perf-api.ps1` log dir; `web-users.mjs` updated to the current client. |
| A13 | Site-APK script vs OneDrive | `build-site-apk.ps1` builds with the build dir outside OneDrive (init script); still restores `rootca.pem` in `finally` and still proves the only difference is that file + `META-INF`. Guard test stays green. |
| A14 | Known limit: DATE columns west of UTC | PM planned/window dates no longer show a day early in a timezone west of UTC. |
| A15 | Known limit: AHU check vs transaction | The AHU-running check for RFID / filter edit / delete is repeated inside the write transaction (still also before the signature). |

## B. Needs an operator decision (asked 2026-12-02)

| # | Item | Options |
|---|---|---|
| B1 | F-05 server page cap (reverses 2026-09-04 "any limit") | Cap only the heavy lists (`/api/filters/cycles`, `/api/filters/events`) per request; small tables (users, profiles, PM entries) keep `ALL_ROWS`. Callers checked first. / No cap. |
| B2 | Offline code (protected surface) | F-04 (cap + pace the 3,000-call fallback, single-flight full sync, back off after 5xx), F-20 (tablet checklist-profiles limit), desktop-browser offline AHU refusal. F-15 (`batch-states` payload shape, large) proposed as its own project. |
| B3 | AHU / FCR history export permission | **DECIDED 12-02: leave as is** (anyone who can see the page can export). |
| B4 | End of work | **DECIDED 12-02: commit (no push) + new APK. No Setup.exe.** |

B1 and B2: the operator asked "is there any other way / how can we resolve these" — explained 12-02, waiting for the choice.
Facts found: no page sends a huge `limit` to cycles/events today (ALL_ROWS callers are users, profiles, PM entries,
`cycles?status=IN_PROGRESS`, FDM generic tabs). Desktop-browser offline AHU: `refuseOfflineIfAhuRunning` (use-core.ts)
is shared, but the map is filled only by `refreshAhuRunningCache` in `mobile-operations.tsx` / `mobile-wrapper.tsx`, so on
a desktop browser it is always empty. F-20: `mobile-operations.tsx:592` asks `/api/checklist-profiles?expand=questions`
(default limit 50) and line 692 overwrites the full `checklist-profiles` cache with it.

### B5. Operator requirement 2026-12-02: AHU status saved before going offline

"Before going offline check the AHUs status ON or OFF; offline also stop all activities when the AHU is ON; when OFF,
cleaning and other activities should happen."

Already true (12-01): every offline-capable write checks `lib/ahu-running-cache.ts`: `use-core` advance /
startAndAdvance / startWithStartChecklist / submitChecklist, the drying panel, and the tablet batch submit
(mobile-operations ~1155). RFID / retire / replace are online-only (the server 409s; mobile-wrapper
`heldByRunningAhus` pre-checks). No page queues terminate/bypass offline.

Gap: the map is refreshed only on the operations screen mount / online flip (mobile-operations ~776), on a batch
submit, and on the RFID/replace actions. It is NOT refreshed periodically, in `syncAllDataForOffline`, on other tablet
screens, or ever on a desktop browser.

Fix:
1. Refresh every 30 s while online in the tablet shell (mobile-wrapper, like the instances poll) and inside
   `syncAllDataForOffline`.
2. Refresh on the desktop Filter Operations page too (covers B2 item 3).
3. Store `savedAt` with the map; the offline popup says "status saved HH:MM".

Edge cases explained to the operator: ON after the tablet went offline → work allowed and recorded on replay
(`replayExemptGates: AHU_RUNNING`); OFF after it went offline → refused until the next refresh online.

## C. Only the operator can do

- Test Case 7 answers (Audit Trail blank cells, protocol number, "GIL").
- SOP blanks (SOP No., version, dates, signatories, Change Control No.).
- Go-live ticks on the customer server (AHU/FCR per role, Tablet Access, Role Assignments).
- Installing the APK on the tablets.
- Whether to commit the unrelated uncommitted files (launchers, 11-17 CHANGELOG notes, perf scripts, documents).
- Push (only on an explicit "push").

## D. Finish line (one heavy job at a time)

1. Serial API suite → web → shared; `tsc` clean; drift guard PASS.
2. Perf retests named by the report: L4–L6 + the D7 pool flood, `LOG_DIR` outside OneDrive. Pass mark: health < 1 s during the flood, searches end with a clear refusal, 100 users complete.
3. Browser checks for A2/A3 (+ console clean).
4. Rebuild APK (supersedes the 10:35 build `44bdf82b`).
5. ~~Setup.exe~~ — not this round (B4).
6. Docs: CHANGELOG, CLAUDE.md counts if any change, report §2 statuses, memory.
