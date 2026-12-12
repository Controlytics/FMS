/**
 * The database protections a restore must not remove (INJ-06, security audit
 * 2026-12-10; DECISIONS #64).
 *
 * A pg_dump archive is SQL the restore runs as the database owner: it can drop or
 * disable audit_trail_no_delete, rewrite block_audit_trail_delete() to guard
 * nothing, drop the partial unique indexes, or add a trigger that rewrites audit
 * rows. Nothing re-checked the result, so one signed restore could remove those
 * protections silently and for good. Every restore now reads the protections
 * BEFORE it touches anything and again AFTER the load, with the drift guard's own
 * query (scripts/verify-migrations.required.sql):
 *   - a protection the database had and the restore removed REFUSES the restore
 *     (the in-app pg_dump restore rolls back to its safety dump; the JSON / BAK /
 *     SQL / CSV restore rolls its transaction back; restore-database.ps1 moves the
 *     old data back);
 *   - anything else still missing afterwards (an object a backup older than its
 *     migration lacks, or damage the database already had) is recorded on the
 *     BACKUP_RESTORED row and in the error log, never refused: a restore must not
 *     be blocked by what it did not cause.
 */
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';

type Tx = { $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T> };

/**
 * scripts/verify-migrations.required.sql from the statement after its
 * `SET search_path`, word for word (__tests__/required-schema.test.ts holds them
 * equal). Each row is one problem; no rows = every protection present.
 */
export const REQUIRED_SCHEMA_QUERY = String.raw`WITH expected(kind, name, def) AS (VALUES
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
      END`;

/**
 * pg_catalog FIRST. The check runs on what a restored archive just wrote, as its
 * owner: a public.pg_trigger view, a public.pg_get_triggerdef() or an operator of
 * its own would otherwise answer the catalog questions and hide what it removed.
 */
export const CHECK_SEARCH_PATH = 'pg_catalog, public';

/**
 * Functions whose BODY must not change in a restore. The query above only asks
 * that the two guards still RAISE somewhere, which a body like
 * `IF false THEN RAISE EXCEPTION ...` satisfies while guarding nothing. Compared
 * as md5 of the body without `--` comments and with whitespace collapsed (copies
 * of one body differ only in those, see verify-migrations.catalog.sql).
 */
export const PROTECTION_FUNCTIONS: readonly string[] = [
  'block_audit_trail_delete',
  'block_audit_trail_truncate',
  'next_audit_chain_position',
];

const BODY_QUERY = String.raw`SELECT p.proname::text AS name,
       pg_catalog.md5(pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '\s+', ' ', 'g'))) AS body
  FROM pg_catalog.pg_proc p
 WHERE p.pronamespace = 'public'::pg_catalog.regnamespace
   AND p.proname = ANY($1::text[])`;

/**
 * Objects whose loss refuses a restore: what lib/audit.ts and the 21 CFR §11
 * guards rely on (the finding's list: the triggers enabled, the raising guard
 * functions, the audit-chain head and the partial unique indexes), plus the
 * case-insensitive User ID indexes (AUTH-03). Every `UNEXPECTED` line (another
 * trigger or a rule on the audit tables) refuses too.
 */
export const REFUSE_IF_LOST: readonly string[] = [
  'audit_trail_no_delete',
  'audit_trail_no_truncate',
  'block_audit_trail_delete()',
  'block_audit_trail_truncate()',
  'audit_chain_head(id = 1)',
  'audit_chain_head_one_row',
  'asset_instances_active_name_key',
  'idx_cleaning_cycles_one_in_progress_per_filter',
  'users_username_lower_key',
  'users_ldap_dn_lower_key',
  'trg_filter_event_consistency',
  'trg_asset_relationship_pair',
  'trg_mirror_asset_instance_iud',
  'trg_mirror_typed_to_asset_instance',
];

/** What one reading found: the problem lines, and each protection function's body fingerprint (absent = no such function). */
export interface SchemaGuardState {
  problems: string[];
  bodies: Record<string, string>;
}

/**
 * Read the protections, in the caller's transaction or in a short one of its own.
 * The search path is set for this transaction only (`set_config(..., true)`, never
 * a bare SET on a pooled connection) and put back afterwards.
 */
export async function readSchemaGuards(tx?: Tx): Promise<SchemaGuardState> {
  if (!tx) return prisma.$transaction((t: Tx) => readSchemaGuards(t));
  const [{ prev }] = await tx.$queryRawUnsafe<Array<{ prev: string }>>(`SELECT pg_catalog.current_setting('search_path') AS prev`);
  await tx.$queryRawUnsafe(`SELECT pg_catalog.set_config('search_path', $1, true)`, CHECK_SEARCH_PATH);
  const rows = await tx.$queryRawUnsafe<Array<Record<string, unknown>>>(REQUIRED_SCHEMA_QUERY);
  const bodyRows = await tx.$queryRawUnsafe<Array<{ name: string; body: string }>>(BODY_QUERY, [...PROTECTION_FUNCTIONS]);
  await tx.$queryRawUnsafe(`SELECT pg_catalog.set_config('search_path', $1, true)`, prev);
  return {
    problems: rows.map((r) => String(Object.values(r)[0])).sort(),
    bodies: Object.fromEntries(bodyRows.map((r) => [r.name, r.body])),
  };
}

/** The object a REQUIRED line names: "REQUIRED trigger audit_trail_no_delete: ..." -> "audit_trail_no_delete". */
function objectOf(line: string): string | null {
  return /^REQUIRED \S+ (.+?): /.exec(line)?.[1] ?? null;
}

/**
 * Compare a reading taken after the restore with the one taken before it.
 * `userIndexesSkipped`: reapplySchemaGuards deliberately did not re-create the two
 * User ID indexes because the restored accounts clash (DECISIONS #62: "skipped,
 * never the restore"); their absence is then expected.
 * Returns the problems that refuse the restore and every problem still present.
 */
export function compareSchemaGuards(
  before: SchemaGuardState,
  after: SchemaGuardState,
  opts: { userIndexesSkipped?: boolean } = {},
): { refuse: string[]; remaining: string[] } {
  const had = new Set(before.problems);
  const excused = (line: string) => opts.userIndexesSkipped === true
    && /^REQUIRED index users_(username|ldap_dn)_lower_key: MISSING/.test(line);
  const refuse = after.problems.filter((line) => !had.has(line) && !excused(line)
    && (line.startsWith('UNEXPECTED ') || REFUSE_IF_LOST.includes(objectOf(line) ?? '')));
  for (const fn of PROTECTION_FUNCTIONS) {
    const was = before.bodies[fn];
    const now = after.bodies[fn];
    if (was && now && was !== now) refuse.push(`CHANGED function ${fn}(): its body is not the one this database had`);
  }
  return { refuse, remaining: after.problems };
}

/**
 * Throw 400 RESTORE_REMOVES_PROTECTIONS when the restore removed a protection;
 * otherwise return the problems still present (for the BACKUP_RESTORED row).
 */
export function assertRestoreKeepsGuards(
  before: SchemaGuardState,
  after: SchemaGuardState,
  opts: { userIndexesSkipped?: boolean } = {},
): string[] {
  const { refuse, remaining } = compareSchemaGuards(before, after, opts);
  if (refuse.length > 0) {
    throw new AppError(400, 'RESTORE_REMOVES_PROTECTIONS',
      `The restore was stopped: it would remove database protections the audit trail and records rely on (${refuse.join('; ')}).`);
  }
  return remaining;
}
