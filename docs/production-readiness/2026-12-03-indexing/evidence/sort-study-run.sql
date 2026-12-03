-- Study (digilog_perf only): would (col, chain_position) indexes make the Audit Trail column sorts fast?
-- Builds a study index, measures ASC/DESC at 1 year / 1 month / 1 day, then DROPS it. Nothing is left behind.
\pset pager off
\timing on
SET statement_timeout = 0;

\echo '=== BEFORE (existing indexes) ==='
\echo '-- role asc, 1 year'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2025-10-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY user_role ASC, chain_position ASC, id ASC LIMIT 25;
\echo '-- role asc, 1 month'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2026-09-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY user_role ASC, chain_position ASC, id ASC LIMIT 25;
\echo '-- action asc, 1 month'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2026-09-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY action ASC, chain_position ASC, id ASC LIMIT 25;

\echo '=== build study indexes ==='
CREATE INDEX CONCURRENTLY study_audit_role_pos ON audit_trail (user_role, chain_position);
CREATE INDEX CONCURRENTLY study_audit_action_pos ON audit_trail (action, chain_position);
SELECT relname, pg_size_pretty(pg_relation_size(oid)) FROM pg_class WHERE relname LIKE 'study_audit_%';

\echo '=== AFTER ==='
\echo '-- role asc, 1 year'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2025-10-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY user_role ASC, chain_position ASC, id ASC LIMIT 25;
\echo '-- role desc, 1 year'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2025-10-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY user_role DESC, chain_position DESC, id DESC LIMIT 25;
\echo '-- role asc, 1 month'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2026-09-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY user_role ASC, chain_position ASC, id ASC LIMIT 25;
\echo '-- role asc, 1 day'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2026-10-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY user_role ASC, chain_position ASC, id ASC LIMIT 25;
\echo '-- action asc, 1 month'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2026-09-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY action ASC, chain_position ASC, id ASC LIMIT 25;
\echo '-- action asc, 1 year, page 400 (offset 9975)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2025-10-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY action ASC, chain_position ASC, id ASC LIMIT 25 OFFSET 9975;

\echo '=== drop study indexes ==='
DROP INDEX CONCURRENTLY IF EXISTS study_audit_role_pos;
DROP INDEX CONCURRENTLY IF EXISTS study_audit_action_pos;
SELECT count(*) AS study_indexes_left FROM pg_class WHERE relname LIKE 'study_audit_%';
