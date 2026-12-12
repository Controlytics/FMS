-- Must-exist check for scripts/verify-migrations.ps1 (D-DB-1, 2026-10-22).
--
-- READ-ONLY. Run against the scratch DB built purely from migrations. Prints
-- one line per migration-only object the application relies on that the
-- migrations do NOT produce exactly as below; no output = all present.
--
-- Why this exists beside the catalog comparison: comparing scratch with the
-- reference only catches DIVERGENCE. A migration that drops
-- audit_trail_no_delete, once `migrate deploy`ed to the dev DB as well, leaves
-- both sides identical and the comparison passes. These objects must come out
-- of the migrations whatever the reference DB holds.
--
-- What relies on each one:
--   asset_instances_active_name_key  one ACTIVE filter / hierarchy node per name
--                                    (case-insensitive); retired names reusable.
--   idx_cleaning_cycles_one_in_progress_per_filter
--                                    one IN_PROGRESS cleaning cycle per filter.
--   cleaning_cycles_pm_completion_idx
--                                    PM completions per filter in one index range
--                                    (2026-12-03, I-5; pm-shared readFirstPmCompletions).
--   users_username_lower_key         one User ID per spelling whatever its case, and
--   users_ldap_dn_lower_key          one account per directory entry (AUTH-03 / DB-11,
--                                    2026-12-10; lib/username.ts, LDAP provisioning).
--   asset_identifiers_one_per_asset  one identifier (RFID tag) per asset (2026-10-22;
--                                    not @unique in schema.prisma on purpose).
--   audit_trail_no_delete +          21 CFR §11: audit rows cannot be deleted
--   block_audit_trail_delete()       (the hard-delete endpoint disables it inside
--                                    its own transaction; at rest it is enabled).
--   audit_trail_no_truncate +        the trail cannot be emptied either (DB-02,
--   block_audit_trail_truncate()     2026-12-10; restores disable it for their own
--                                    transaction, like audit_trail_no_delete).
--   trg_filter_event_consistency     a filter event's cycle belongs to its filter.
--   trg_asset_relationship_pair      CONTAINS / CONTAINED_IN rows come in pairs.
--   trg_mirror_asset_instance_iud,   asset_instances <-> typed filters mirror.
--   trg_mirror_typed_to_asset_instance
--   ahu_state_requests_one_pending_per_ahu
--                                    one PENDING ON/OFF request per AHU (2026-12-01).
--   ahus_running_state_check         an AHU is ON or OFF, nothing else (2026-12-01);
--                                    the AHU_RUNNING gate reads 'ON' literally.
--   trg_cache_version_* (10)         the shared reference-list cache (2026-12-03, P-1,
--                                    lib/reference-list-cache.ts) serves a cached list
--                                    until its counter moves; a missing or immediate
--                                    trigger = tablets shown stale filter state / a
--                                    deadlock against the audit-chain lock.
--
--   (no other trigger, no rule)      on audit_trail / audit_chain_head (INJ-06,
--                                    2026-12-10): one could rewrite or drop audit
--                                    rows as they are written while every check
--                                    above still passes.
--
-- Also run by the APP after every in-app restore and by restore-database.ps1
-- (INJ-06, security audit 2026-12-10; modules/backup/required-schema.ts holds a
-- copy of the query below, word for word, and a test keeps them equal). There it
-- runs on a database a restored archive has just written, as its owner: the
-- archive may have created a public.pg_trigger view, a public.pg_get_triggerdef()
-- or an operator that makes this check pass. pg_catalog is therefore searched
-- FIRST. Keep every catalog name in this file unqualified only because of that.
--
-- Changing one of these objects ON PURPOSE (in a new migration) means changing
-- its expected definition here in the same commit.
SET search_path = pg_catalog, public;

WITH expected(kind, name, def) AS (VALUES
  ('index', 'cleaning_cycles_pm_completion_idx',
   'CREATE INDEX cleaning_cycles_pm_completion_idx ON public.cleaning_cycles USING btree (filter_id, cleaning_reason_key, completed_at) WHERE (status = ''COMPLETED''::cleaning_cycle_status)'),
  ('index', 'asset_instances_active_name_key',
   'CREATE UNIQUE INDEX asset_instances_active_name_key ON public.asset_instances USING btree (lower((name)::text)) WHERE is_active'),
  ('index', 'idx_cleaning_cycles_one_in_progress_per_filter',
   'CREATE UNIQUE INDEX idx_cleaning_cycles_one_in_progress_per_filter ON public.cleaning_cycles USING btree (filter_id) WHERE (status = ''IN_PROGRESS''::cleaning_cycle_status)'),
  ('index', 'users_username_lower_key',
   'CREATE UNIQUE INDEX users_username_lower_key ON public.users USING btree (lower((username)::text))'),
  ('index', 'users_ldap_dn_lower_key',
   'CREATE UNIQUE INDEX users_ldap_dn_lower_key ON public.users USING btree (lower(ldap_dn)) WHERE (ldap_dn IS NOT NULL)'),
  ('index', 'asset_identifiers_one_per_asset',
   'CREATE UNIQUE INDEX asset_identifiers_one_per_asset ON public.asset_identifiers USING btree (asset_id)'),
  ('trigger', 'audit_trail_no_delete',
   'CREATE TRIGGER audit_trail_no_delete BEFORE DELETE ON public.audit_trail FOR EACH ROW EXECUTE FUNCTION block_audit_trail_delete()'),
  ('trigger', 'audit_trail_no_truncate',
   'CREATE TRIGGER audit_trail_no_truncate BEFORE TRUNCATE ON public.audit_trail FOR EACH STATEMENT EXECUTE FUNCTION block_audit_trail_truncate()'),
  ('check', 'audit_chain_head_one_row',
   'CHECK ((id = 1))'),
  ('trigger', 'trg_filter_event_consistency',
   'CREATE TRIGGER trg_filter_event_consistency BEFORE INSERT OR UPDATE OF cycle_id, filter_id ON public.filter_events FOR EACH ROW EXECUTE FUNCTION check_filter_event_consistency()'),
  ('trigger', 'trg_asset_relationship_pair',
   'CREATE CONSTRAINT TRIGGER trg_asset_relationship_pair AFTER INSERT OR DELETE ON public.asset_relationships DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_asset_relationship_pair()'),
  ('trigger', 'trg_mirror_asset_instance_iud',
   'CREATE TRIGGER trg_mirror_asset_instance_iud AFTER INSERT OR DELETE OR UPDATE ON public.asset_instances FOR EACH ROW EXECUTE FUNCTION fn_mirror_asset_instance()'),
  ('trigger', 'trg_mirror_typed_to_asset_instance',
   'CREATE TRIGGER trg_mirror_typed_to_asset_instance AFTER INSERT OR DELETE OR UPDATE ON public.filters FOR EACH ROW EXECUTE FUNCTION fn_mirror_typed_to_asset_instance()'),
  ('index', 'ahu_state_requests_one_pending_per_ahu',
   'CREATE UNIQUE INDEX ahu_state_requests_one_pending_per_ahu ON public.ahu_state_requests USING btree (ahu_id) WHERE ((status)::text = ''PENDING''::text)'),
  ('check', 'ahus_running_state_check',
   'CHECK (((running_state)::text = ANY ((ARRAY[''ON''::character varying, ''OFF''::character varying])::text[])))'),
  ('trigger', 'trg_cache_version_asset_instances',
   'CREATE CONSTRAINT TRIGGER trg_cache_version_asset_instances AFTER INSERT OR DELETE OR UPDATE ON public.asset_instances DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark(''assets''::text)) EXECUTE FUNCTION cache_version_bump(''assets'')'),
  ('trigger', 'trg_cache_version_asset_templates',
   'CREATE CONSTRAINT TRIGGER trg_cache_version_asset_templates AFTER INSERT OR DELETE OR UPDATE ON public.asset_templates DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark(''assets''::text)) EXECUTE FUNCTION cache_version_bump(''assets'')'),
  ('trigger', 'trg_cache_version_asset_identifiers',
   'CREATE CONSTRAINT TRIGGER trg_cache_version_asset_identifiers AFTER INSERT OR DELETE OR UPDATE ON public.asset_identifiers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark(''assets''::text)) EXECUTE FUNCTION cache_version_bump(''assets'')'),
  ('trigger', 'trg_cache_version_filters',
   'CREATE CONSTRAINT TRIGGER trg_cache_version_filters AFTER INSERT OR DELETE OR UPDATE ON public.filters DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark(''assets''::text)) EXECUTE FUNCTION cache_version_bump(''assets'')'),
  ('trigger', 'trg_cache_version_blocks',
   'CREATE CONSTRAINT TRIGGER trg_cache_version_blocks AFTER INSERT OR DELETE OR UPDATE ON public.blocks DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark(''assets''::text)) EXECUTE FUNCTION cache_version_bump(''assets'')'),
  ('trigger', 'trg_cache_version_areas',
   'CREATE CONSTRAINT TRIGGER trg_cache_version_areas AFTER INSERT OR DELETE OR UPDATE ON public.areas DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark(''assets''::text)) EXECUTE FUNCTION cache_version_bump(''assets'')'),
  ('trigger', 'trg_cache_version_ahus',
   'CREATE CONSTRAINT TRIGGER trg_cache_version_ahus AFTER INSERT OR DELETE OR UPDATE ON public.ahus DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark(''assets''::text)) EXECUTE FUNCTION cache_version_bump(''assets'')'),
  ('trigger', 'trg_cache_version_filter_details',
   'CREATE CONSTRAINT TRIGGER trg_cache_version_filter_details AFTER INSERT OR DELETE OR UPDATE ON public.filter_details DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark(''cycles''::text)) EXECUTE FUNCTION cache_version_bump(''cycles'')'),
  ('trigger', 'trg_cache_version_filter_events',
   'CREATE CONSTRAINT TRIGGER trg_cache_version_filter_events AFTER INSERT OR DELETE OR UPDATE ON public.filter_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark(''cycles''::text)) EXECUTE FUNCTION cache_version_bump(''cycles'')'),
  ('trigger', 'trg_cache_version_cleaning_cycles',
   'CREATE CONSTRAINT TRIGGER trg_cache_version_cleaning_cycles AFTER INSERT OR DELETE OR UPDATE ON public.cleaning_cycles DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark(''cycles''::text)) EXECUTE FUNCTION cache_version_bump(''cycles'')')
),
-- The same rule as PostgreSQL prints it after a pg_dump / pg_restore round trip
-- (2026-12-11, found by the INJ-06 restore check): re-reading the printed CHECK
-- moves the varchar-to-text cast into each array element. Same rule, other text,
-- and stable from then on; every restored database holds this spelling. Either
-- spelling passes; any other text is still a difference.
also_accepted(kind, name, def) AS (VALUES
  ('check', 'ahus_running_state_check',
   'CHECK (((running_state)::text = ANY (ARRAY[(''ON''::character varying)::text, (''OFF''::character varying)::text])))')
),
actual AS (
  SELECT 'index' AS kind, c.relname::text AS name, pg_get_indexdef(i.indexrelid) AS def, 'O' AS enabled
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
  WHERE c.relnamespace = 'public'::regnamespace
  UNION ALL
  SELECT 'trigger', t.tgname::text, pg_get_triggerdef(t.oid), t.tgenabled::text
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
  UNION ALL
  SELECT 'check', con.conname::text, pg_get_constraintdef(con.oid), 'O'
  FROM pg_constraint con
  WHERE con.contype = 'c' AND con.connamespace = 'public'::regnamespace
)
SELECT 'REQUIRED ' || e.kind || ' ' || e.name || ': ' ||
       CASE
         WHEN a.name IS NULL THEN 'MISSING from the migrated schema'
         WHEN NOT d.ok THEN 'definition differs - expected [' || e.def || '] got [' || a.def || ']'
         ELSE 'present but DISABLED (tgenabled=' || a.enabled || ')'
       END
FROM expected e
LEFT JOIN actual a ON a.kind = e.kind AND a.name = e.name
CROSS JOIN LATERAL (
  SELECT a.def = e.def OR EXISTS (
    SELECT 1 FROM also_accepted x WHERE x.kind = e.kind AND x.name = e.name AND x.def = a.def
  ) AS ok
) d
WHERE a.name IS NULL OR NOT d.ok OR a.enabled <> 'O'

UNION ALL
-- The trigger's function must still refuse the delete. A body rewritten to
-- RETURN OLD keeps the trigger "present and enabled" while it guards nothing.
SELECT 'REQUIRED function block_audit_trail_delete(): ' ||
       CASE WHEN p.oid IS NULL THEN 'MISSING from the migrated schema'
            ELSE 'body no longer raises an exception' END
FROM (SELECT 1) one
LEFT JOIN pg_proc p ON p.oid = to_regprocedure('public.block_audit_trail_delete()')
WHERE p.oid IS NULL OR p.prosrc !~* 'RAISE\s+EXCEPTION'

UNION ALL
SELECT 'REQUIRED function block_audit_trail_truncate(): ' ||
       CASE WHEN p.oid IS NULL THEN 'MISSING from the migrated schema'
            ELSE 'body no longer raises an exception' END
FROM (SELECT 1) one
LEFT JOIN pg_proc p ON p.oid = to_regprocedure('public.block_audit_trail_truncate()')
WHERE p.oid IS NULL OR p.prosrc !~* 'RAISE\s+EXCEPTION'

UNION ALL
-- INJ-06: only the two guards may be triggers on the audit tables, and no rule.
SELECT 'UNEXPECTED trigger ' || t.tgname || ' on ' || c.relname || ': only audit_trail_no_delete and audit_trail_no_truncate may exist on the audit tables'
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
WHERE NOT t.tgisinternal
  AND c.relnamespace = 'public'::regnamespace
  AND c.relname IN ('audit_trail', 'audit_chain_head')
  AND NOT (c.relname = 'audit_trail' AND t.tgname IN ('audit_trail_no_delete', 'audit_trail_no_truncate'))

UNION ALL
SELECT 'UNEXPECTED rule ' || r.rulename || ' on ' || c.relname || ': no rule may exist on the audit tables'
FROM pg_rewrite r
JOIN pg_class c ON c.oid = r.ev_class
WHERE c.relnamespace = 'public'::regnamespace
  AND c.relname IN ('audit_trail', 'audit_chain_head')
  AND r.rulename <> '_RETURN'

UNION ALL
-- DB-08 part 2: lib/audit.ts takes every chain position from this ONE row.
-- CASE + query_to_xml: the row is counted only when the table exists (a plain
-- subquery naming a missing table fails at parse time instead of reporting).
SELECT 'REQUIRED row audit_chain_head(id = 1): MISSING from the migrated schema'
WHERE CASE WHEN to_regclass('public.audit_chain_head') IS NULL THEN true
           ELSE (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM public.audit_chain_head WHERE id = 1', false, true, '')))[1]::text::int = 0
      END;
