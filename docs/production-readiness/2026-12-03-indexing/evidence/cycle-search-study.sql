-- Study (digilog_perf only): does a trigram index on cleaning_cycles.cycle_code speed up the cycles search
-- (GET /api/filters/cycles?search=, filter-operations.service.ts: started_at range AND (cycle_code ILIKE OR filter_id IN))?
-- Builds it, measures, DROPS it. The filter-name half is measured with an empty id list (term matches no filter name).
\pset pager off
\timing on
SET statement_timeout = 0;

\echo '=== BEFORE ==='
\echo '-- count, 1 year, rare code term (one cycle)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT COUNT(*) FROM (SELECT id FROM cleaning_cycles WHERE started_at >= '2025-10-16 18:30:00+00' AND started_at <= '2026-10-17 18:29:59.999+00' AND (cycle_code ILIKE '%AHU-29/12-00-189-2026%') ORDER BY started_at DESC OFFSET 0 LIMIT 5001) s;
\echo '-- page, 1 year, rare code term'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM cleaning_cycles WHERE started_at >= '2025-10-16 18:30:00+00' AND started_at <= '2026-10-17 18:29:59.999+00' AND (cycle_code ILIKE '%AHU-29/12-00-189-2026%') ORDER BY started_at DESC LIMIT 25;
\echo '-- count, 1 year, no match (WASH)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT COUNT(*) FROM (SELECT id FROM cleaning_cycles WHERE started_at >= '2025-10-16 18:30:00+00' AND started_at <= '2026-10-17 18:29:59.999+00' AND (cycle_code ILIKE '%WASH%') ORDER BY started_at DESC OFFSET 0 LIMIT 5001) s;
\echo '-- page, 1 year, common term (AHU-29)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM cleaning_cycles WHERE started_at >= '2025-10-16 18:30:00+00' AND started_at <= '2026-10-17 18:29:59.999+00' AND (cycle_code ILIKE '%AHU-29%') ORDER BY started_at DESC LIMIT 25;

\echo '=== build study index ==='
CREATE INDEX CONCURRENTLY study_cycles_code_trgm ON cleaning_cycles USING GIN (cycle_code gin_trgm_ops);
SELECT pg_size_pretty(pg_relation_size('study_cycles_code_trgm'));

\echo '=== AFTER ==='
\echo '-- count, 1 year, rare code term (one cycle)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT COUNT(*) FROM (SELECT id FROM cleaning_cycles WHERE started_at >= '2025-10-16 18:30:00+00' AND started_at <= '2026-10-17 18:29:59.999+00' AND (cycle_code ILIKE '%AHU-29/12-00-189-2026%') ORDER BY started_at DESC OFFSET 0 LIMIT 5001) s;
\echo '-- page, 1 year, rare code term'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM cleaning_cycles WHERE started_at >= '2025-10-16 18:30:00+00' AND started_at <= '2026-10-17 18:29:59.999+00' AND (cycle_code ILIKE '%AHU-29/12-00-189-2026%') ORDER BY started_at DESC LIMIT 25;
\echo '-- count, 1 year, no match (WASH)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT COUNT(*) FROM (SELECT id FROM cleaning_cycles WHERE started_at >= '2025-10-16 18:30:00+00' AND started_at <= '2026-10-17 18:29:59.999+00' AND (cycle_code ILIKE '%WASH%') ORDER BY started_at DESC OFFSET 0 LIMIT 5001) s;
\echo '-- page, 1 year, common term (AHU-29)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM cleaning_cycles WHERE started_at >= '2025-10-16 18:30:00+00' AND started_at <= '2026-10-17 18:29:59.999+00' AND (cycle_code ILIKE '%AHU-29%') ORDER BY started_at DESC LIMIT 25;

\echo '=== drop study index ==='
DROP INDEX CONCURRENTLY IF EXISTS study_cycles_code_trgm;
SELECT count(*) AS study_indexes_left FROM pg_class WHERE relname LIKE 'study_%';
