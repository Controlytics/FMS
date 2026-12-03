-- Read-only index / table inventory for the indexing review (run on the one-year copy digilog_perf).
\pset pager off
\pset footer off
SET statement_timeout = 0;

\echo '=== A. Tables: rows, size, scans (cumulative counters since stats_reset) ==='
SELECT now() - pg_postmaster_start_time() AS pg_uptime, (SELECT stats_reset FROM pg_stat_database WHERE datname = current_database()) AS stats_reset;
SELECT c.relname AS table, c.reltuples::bigint AS rows_est,
       pg_size_pretty(pg_table_size(c.oid)) AS table_size, pg_size_pretty(pg_indexes_size(c.oid)) AS index_size,
       s.seq_scan, s.seq_tup_read, s.idx_scan, s.n_live_tup
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY pg_total_relation_size(c.oid) DESC;

\echo '=== B. Every index: table, name, definition, size, scans ==='
SELECT t.relname AS table, i.relname AS index, pg_size_pretty(pg_relation_size(i.oid)) AS size,
       coalesce(s.idx_scan, 0) AS idx_scan, ix.indisunique AS uniq, ix.indisprimary AS pk,
       regexp_replace(pg_get_indexdef(i.oid), '^CREATE (UNIQUE )?INDEX \S+ ON public\.\S+ USING ', '') AS def
FROM pg_index ix
JOIN pg_class i ON i.oid = ix.indexrelid
JOIN pg_class t ON t.oid = ix.indrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
LEFT JOIN pg_stat_user_indexes s ON s.indexrelid = i.oid
WHERE n.nspname = 'public'
ORDER BY t.relname, i.relname;

\echo '=== C. Overlapping b-tree indexes: one is a leading prefix of another on the same table (non-unique, non-PK, no predicate) ==='
WITH idx AS (
  SELECT ix.indrelid, i.relname AS name, ix.indkey::int2[] AS cols, ix.indisunique, ix.indisprimary,
         pg_get_expr(ix.indpred, ix.indrelid) AS pred, am.amname, pg_relation_size(i.oid) AS bytes
  FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid JOIN pg_am am ON am.oid = i.relam
  JOIN pg_class t ON t.oid = ix.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public' AND ix.indexprs IS NULL
)
SELECT t.relname AS table, a.name AS shorter, b.name AS longer, pg_size_pretty(a.bytes) AS shorter_size
FROM idx a JOIN idx b ON a.indrelid = b.indrelid AND a.name <> b.name
JOIN pg_class t ON t.oid = a.indrelid
WHERE a.amname = 'btree' AND b.amname = 'btree' AND NOT a.indisunique AND NOT a.indisprimary
  AND a.pred IS NULL AND b.pred IS NULL
  AND array_length(a.cols, 1) <= array_length(b.cols, 1)
  AND b.cols[1:array_length(a.cols, 1)] = a.cols
ORDER BY t.relname, a.name;

\echo '=== D. Foreign keys whose referencing columns are NOT the leading columns of any index ==='
SELECT c.conrelid::regclass AS table, c.conname AS fk,
       (SELECT string_agg(a.attname, ', ' ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS columns,
       c.confrelid::regclass AS references,
       (SELECT reltuples::bigint FROM pg_class WHERE oid = c.conrelid) AS rows_est
FROM pg_constraint c
WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
  AND NOT EXISTS (
    SELECT 1 FROM pg_index ix
    WHERE ix.indrelid = c.conrelid
      AND (ix.indkey::int2[])[0:array_length(c.conkey, 1) - 1] = c.conkey
  )
ORDER BY rows_est DESC;
