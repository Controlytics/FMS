-- PM completions per filter in one index range (indexing review I-5, 2026-12-03; operator approved "measure + fix").
-- settlePmVisits (My Tasks, the missed-PM gate, GET /pending-tasks-map, the deviation sweep) needs, per filter and
-- visit, the earliest PM completion at/after the visit's window opened. It probed once per (filter, visit): 39,221
-- probes = 650-820 ms on the one-year copy for the tablet's pending map. pm-shared.ts readFirstPmCompletions now
-- reads each filter's PM completions since its earliest opening ONCE and picks per visit in code; this partial index
-- serves that read index-only (every filter of a year: 36 k rows, 24 ms; 5.5 s without it).
-- Partial (status = 'COMPLETED'): schema.prisma cannot express the predicate, so the index is migration-only and is
-- listed in scripts/verify-migrations.required.sql. ~27 MB at 569 k cycles; one more index write when a cycle row is
-- written.
-- Rollback: DROP INDEX "cleaning_cycles_pm_completion_idx" (and revert readFirstPmCompletions to the per-probe read).

-- CreateIndex
CREATE INDEX "cleaning_cycles_pm_completion_idx" ON "cleaning_cycles" ("filter_id", "cleaning_reason_key", "completed_at")
  WHERE "status" = 'COMPLETED';
