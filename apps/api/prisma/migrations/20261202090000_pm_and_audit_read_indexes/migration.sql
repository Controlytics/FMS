-- 2026-12-02 ("fix everything", production-readiness report 2026-11-17, F-11 /
-- F-12 / F-14 / F-19): four read indexes. Purely additive: no table, column,
-- constraint, trigger or row changes.

-- 1. The earliest PM completion at/after a visit's window opening, one probe per
--    (filter, visit): pm-shared.ts readFirstPmCompletions (`filter_id = ? AND
--    status = 'COMPLETED' AND completed_at >= ? ORDER BY completed_at LIMIT 1`).
--    The missed-PM gate, the tablet's pending map, My Tasks and the deviation
--    sweep read PM credit through it. The existing indexes carry started_at,
--    never completed_at, so each probe would read every completed cycle of the
--    filter. Also declared in schema.prisma (@@index([filterId, status, completedAt])).
CREATE INDEX "cleaning_cycles_filter_id_status_completed_at_idx" ON "cleaning_cycles" ("filter_id", "status", "completed_at");

-- 2. The latest cycle per filter (pm-due-tasks.ts, LATERAL `ORDER BY started_at
--    DESC LIMIT 1` per filter). (filter_id, status, started_at DESC) has status
--    in the middle and cannot serve it: the old DISTINCT ON read and sorted 569k
--    rows on disk (948 ms at one year, D3). Also declared in schema.prisma
--    (@@index([filterId, startedAt(sort: Desc)])).
CREATE INDEX "cleaning_cycles_filter_id_started_at_idx" ON "cleaning_cycles" ("filter_id", "started_at" DESC);

-- 3. Audit Trail sorted by role (`ORDER BY user_role … LIMIT 20`): 8.1 s at one
--    year with no index (D1). Also declared in schema.prisma (@@index([userRole])).
CREATE INDEX "audit_trail_user_role_idx" ON "audit_trail" ("user_role");

-- 4. Replacement lineage, walked back from the new filter (assets/filter-slots.ts:
--    `action = 'FILTER_REPLACED' AND target_type = 'filter' AND
--    after_value->>'newFilterId' IN (…)`), on every My Tasks, pending-map, sweep
--    and replacement-schedule read. Only the action index applied, so every
--    FILTER_REPLACED row ever was fetched and its jsonb parsed on each lineage
--    step. Partial on the action, so it holds only replacement rows (one per
--    replacement) and costs other audit writes nothing but the predicate test.
--    MIGRATION-ONLY: schema.prisma cannot express an expression or partial index.
CREATE INDEX "audit_trail_replaced_new_filter_id_idx" ON "audit_trail" ((after_value ->> 'newFilterId')) WHERE action = 'FILTER_REPLACED';
