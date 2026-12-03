-- Cleaning-cycle search by code at any date range (indexing review I-4, 2026-12-03; operator approved "measure + fix").
-- GET /api/filters/cycles?search= (Cleaning Cycles lists, Filter Data Management Cleaning Cycles tab) matches
-- `cycle_code ILIKE '%term%'` OR the filter ids whose name matches (filter-operations.service.ts list()). A b-tree
-- cannot serve a leading wildcard, so the code half scanned every cycle of the range.
-- MEASURED on the one-year copy (569 k cycles), index built, measured, dropped: page, rare code 1,316 ms -> 3.3 ms;
-- count 383 ms -> 3.5 ms; no match 371 ms -> 0.05 ms; a common term (already fast, 0.8 ms) unchanged. 23 MB.
-- The filter-id half of the OR is served by the existing filter_id b-tree indexes (BitmapOr).
-- pg_trgm is already installed by 20261203170000; IF NOT EXISTS keeps this migration self-contained.
-- Rollback: DROP INDEX "cleaning_cycles_cycle_code_trgm_idx".

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateIndex
CREATE INDEX "cleaning_cycles_cycle_code_trgm_idx" ON "cleaning_cycles" USING GIN ("cycle_code" gin_trgm_ops);
