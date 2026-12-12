/**
 * DB-12 (security audit 2026-12-10; operator 2026-12-11 "Daily check + warning"): the history tables
 * carry almost no foreign keys, so a record deleted at the database level, or by a future code path,
 * would leave history pointing to nothing, silently. This daily background job (and once at start)
 * counts every history row whose reference to a filter, AHU, cleaning cycle or PM visit points to a
 * row that no longer exists. It CHANGES NOTHING: it logs a warning (services channel, so also the
 * error log) and the Super Admin dashboard shows the last result (GET /api/system-health/history-references).
 *
 * Deliberately NOT checked, because a missing row there is normal by design:
 *  - references to USERS (performed_by, requested_by, ...): an account may be deleted while its
 *    history stays, and every history row keeps the person's name as text;
 *  - quality_notifications (QNN): a numbered notification log that keeps its own copy of the details
 *    and outlives a deleted PM schedule;
 *  - audit_trail target ids: the trail records deleted records by design;
 *  - references that already have a foreign key (filter_events.cycle_id, fcr_items.request_id, ...).
 * Every table / column named here is checked against the live catalog by its test.
 */
import { prisma } from './prisma.js';
import { readWithoutQueryTimeouts } from './query-timeouts.js';
import { getLogger } from './logger.js';

export interface HistoryReference {
  /** "<table>.<column>" */
  id: string;
  table: string;
  column: string;
  parent: 'asset_instances' | 'cleaning_cycles' | 'pm_schedule_entries' | 'pm_executions';
  /** NULL means "no reference" (only counted when set). */
  nullable: boolean;
  /** Plain words for the dashboard. */
  label: string;
}

const ref = (table: string, column: string, parent: HistoryReference['parent'], nullable: boolean, label: string): HistoryReference =>
  ({ id: `${table}.${column}`, table, column, parent, nullable, label });

export const HISTORY_REFERENCES: readonly HistoryReference[] = [
  ref('cleaning_cycles', 'filter_id', 'asset_instances', false, 'Cleaning cycles whose filter no longer exists'),
  ref('cleaning_cycles', 'pm_schedule_entry_id', 'pm_schedule_entries', true, 'Cleaning cycles whose PM visit no longer exists'),
  ref('cleaning_cycles', 'pm_execution_id', 'pm_executions', true, 'Cleaning cycles whose PM execution record no longer exists'),
  ref('filter_events', 'filter_id', 'asset_instances', false, 'Cleaning steps whose filter no longer exists'),
  ref('cleaning_stage_approvals', 'cycle_id', 'cleaning_cycles', false, 'Stage approvals whose cleaning cycle no longer exists'),
  ref('cleaning_stage_approvals', 'filter_id', 'asset_instances', false, 'Stage approvals whose filter no longer exists'),
  ref('deviations', 'pm_schedule_entry_id', 'pm_schedule_entries', false, 'Deviations whose PM visit no longer exists'),
  ref('deviations', 'ahu_id', 'asset_instances', false, 'Deviations whose AHU no longer exists'),
  ref('fcr_items', 'filter_id', 'asset_instances', true, 'FCR items whose filter no longer exists'),
  ref('fcr_items', 'ahu_id', 'asset_instances', true, 'FCR items whose AHU no longer exists'),
  ref('block_change_requests', 'filter_id', 'asset_instances', false, 'Block change requests whose filter no longer exists'),
  ref('pm_schedules', 'entity_id', 'asset_instances', false, 'PM schedules whose AHU no longer exists'),
  ref('pm_executions', 'entity_id', 'asset_instances', false, 'PM execution records whose AHU no longer exists'),
  ref('replacement_schedule_entries', 'ahu_id', 'asset_instances', false, 'Replacement schedule rows whose AHU no longer exists'),
  ref('replacement_executions', 'old_filter_id', 'asset_instances', false, 'Replacement records whose old filter no longer exists'),
  ref('replacement_executions', 'new_filter_id', 'asset_instances', true, 'Replacement records whose new filter no longer exists'),
];

export interface HistoryReferenceResult {
  checkedAt: string;
  /** Broken LINKS found, all references together (one row with two missing links counts twice). */
  total: number;
  /** Only the references with at least one broken row. */
  broken: { id: string; label: string; count: number }[];
}

const IDENT = /^[a-z_]+$/;

/** The count statement for one reference (identifiers come only from HISTORY_REFERENCES). */
export function historyReferenceCountSql(r: HistoryReference): string {
  for (const name of [r.table, r.column, r.parent]) {
    if (!IDENT.test(name)) throw new Error(`Not a plain identifier: ${name}`);
  }
  return `SELECT count(*)::bigint AS n FROM "${r.table}" h `
    + `WHERE ${r.nullable ? `h."${r.column}" IS NOT NULL AND ` : ''}`
    + `NOT EXISTS (SELECT 1 FROM "${r.parent}" p WHERE p.id = h."${r.column}")`;
}

let last: HistoryReferenceResult | null = null;

/** The result of the last completed check in this API process (null before the first one). */
export function lastHistoryReferenceCheck(): HistoryReferenceResult | null {
  return last;
}

const log = getLogger('history-check', 'services');

/**
 * Runs every count in ONE read-only batch with the statement limits lifted (a whole-table count on a
 * year of data can pass the 30 s request limit; it is a nightly job, not a request).
 */
export async function runHistoryReferenceCheck(): Promise<HistoryReferenceResult> {
  const rows = await readWithoutQueryTimeouts(
    prisma.$queryRawUnsafe<{ n: bigint | number }[]>(
      HISTORY_REFERENCES.map((r, i) => `SELECT ${i} AS i, n FROM (${historyReferenceCountSql(r)}) c${i}`).join(' UNION ALL '),
    ),
  ) as unknown as { i: number; n: bigint | number }[];
  const counts = new Map(rows.map((row) => [Number(row.i), Number(row.n)]));
  const broken = HISTORY_REFERENCES
    .map((r, i) => ({ id: r.id, label: r.label, count: counts.get(i) ?? 0 }))
    .filter((b) => b.count > 0);
  const result: HistoryReferenceResult = {
    checkedAt: new Date().toISOString(),
    total: broken.reduce((sum, b) => sum + b.count, 0),
    broken,
  };
  last = result;
  if (result.total > 0) {
    log.warn({ broken: result.broken, total: result.total },
      `History check: ${result.total} link(s) in history records point to a record that no longer exists (${result.broken.map((b) => `${b.id}=${b.count}`).join(', ')}). Nothing was changed.`);
  } else {
    log.info({ references: HISTORY_REFERENCES.length }, 'History check: every link in the history records points to a record that exists.');
  }
  return result;
}

/** Tests only. */
export function resetHistoryReferenceCheckForTests(): void {
  last = null;
}
