-- After I-2 (real indexes from migration 20261203180000) on digilog_perf: the same sorts as the study, plus user_id.
\pset pager off
\timing on
SET statement_timeout = 0;
\echo '-- role asc, 1 year'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2025-10-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY user_role ASC, chain_position ASC, id ASC LIMIT 25;
\echo '-- role desc, 1 year'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2025-10-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY user_role DESC, chain_position DESC, id DESC LIMIT 25;
\echo '-- action asc, 1 month'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2026-09-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY action ASC, chain_position ASC, id ASC LIMIT 25;
\echo '-- user_id asc, 1 year'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2025-10-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY user_id ASC, chain_position ASC, id ASC LIMIT 25;
\echo '-- user_id desc, 1 month'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE timestamp >= '2026-09-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY user_id DESC, chain_position DESC, id DESC LIMIT 25;
\echo '-- filter user_id = perf_user_146, 1 year, default sort (must still use user_id/timestamp index)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE user_id = 'perf_user_146' AND timestamp >= '2025-10-16 18:30:00+00' AND timestamp <= '2026-10-17 18:29:59.999+00' ORDER BY timestamp DESC, chain_position DESC, id DESC LIMIT 25;
\echo '-- filter action = FILTER_RETIRED (retirement list), all time'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM audit_trail WHERE action = 'FILTER_RETIRED' ORDER BY timestamp DESC LIMIT 500;
\echo '-- sizes'
SELECT relname, pg_size_pretty(pg_relation_size(oid)) FROM pg_class WHERE relname LIKE 'audit_trail_%chain_position_idx' ORDER BY 1;
