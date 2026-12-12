/**
 * DB-12 deletes (security audit 2026-12-10; operator 2026-12-12 "Refuse them"): a delete is REFUSED
 * while history still points to the record it would remove. Five Super Admin deletes used to leave
 * history pointing to nothing, or destroy that history with the record:
 *   - PM schedule delete (its visits; it also deleted their PM execution records),
 *   - Filter Data Management PM visit delete,
 *   - Filter Data Management cleaning-cycle delete (it also deleted the cycle's steps),
 *   - Filter Data Management Unretire (it deletes the replacement filter, with its cycles, steps and tag),
 *   - Filter Data Management retired-filter delete.
 * The operator rejected "delete linked history too", so a cascade that destroys history is refused
 * like a link left dangling: the answer is 409 HAS_HISTORY naming each kind of linked record.
 *
 * ONE list: every reference the daily check watches (`HISTORY_REFERENCES`) blocks the delete of its
 * parent, plus the history links that have a foreign key (so the daily check skips them) - an RFID tag
 * or a child record of a filter, a cycle's own steps, a PM visit's execution records. The refusal and
 * the daily check therefore cannot disagree (`history-links.test.ts` holds that).
 * Not history, never blocking: user references, quality notifications, audit rows, relationships,
 * entity assignments, `filter_details.current_cycle_id` (live state).
 *
 * Every caller refuses BEFORE the signature (D03-09) and checks again inside its transaction after
 * taking its locks. Known gap, recorded in DECISIONS #65: a cycle start that links a PM visit, and the
 * deviation sweep, do not lock the visit row, so a link created in the instant between the second
 * check and the commit is not seen; the daily check reports it.
 */
import type { FastifyReply } from 'fastify';
import { prisma } from './prisma.js';
import { AppError } from './errors.js';
import { HISTORY_REFERENCES, type HistoryReference } from './history-reference-check.js';

/** The records a delete may remove. `pm_executions` is not here: no delete removes one any more. */
export type LinkParent = 'asset_instances' | 'cleaning_cycles' | 'pm_schedule_entries';

export interface HistoryLink {
  table: string;
  column: string;
  /** Key in the 409 answer's `blockers` (references of one kind share it). */
  key: string;
  one: string;
  many: string;
}

type Kind = Pick<HistoryLink, 'key' | 'one' | 'many'>;
const kind = (key: string, one: string, many: string): Kind => ({ key, one, many });
const CYCLES = kind('cycles', 'cleaning cycle', 'cleaning cycles');
const EVENTS = kind('events', 'filter event', 'filter events');
const APPROVALS = kind('stageApprovals', 'stage approval', 'stage approvals');
const DEVIATIONS = kind('deviations', 'deviation', 'deviations');
const FCR_ITEMS = kind('fcrItems', 'FCR item', 'FCR items');
const BLOCK_CHANGES = kind('blockChangeRequests', 'block change request', 'block change requests');
const PM_SCHEDULES = kind('pmSchedules', 'PM schedule', 'PM schedules');
const PM_EXECUTIONS = kind('pmExecutions', 'PM execution record', 'PM execution records');
const REPLACEMENT_ROWS = kind('replacementScheduleRows', 'replacement schedule row', 'replacement schedule rows');
const REPLACEMENTS = kind('replacementRecords', 'replacement record', 'replacement records');
const TAGS = kind('identifiers', 'RFID/identifier tag', 'RFID/identifier tags');
const CHILDREN = kind('children', 'child record', 'child records');

/** The kind of each daily-check reference, by its id ("<table>.<column>"). */
const KIND_OF_REFERENCE: Record<string, Kind> = {
  'cleaning_cycles.filter_id': CYCLES,
  'cleaning_cycles.pm_schedule_entry_id': CYCLES,
  'cleaning_cycles.pm_execution_id': CYCLES,
  'filter_events.filter_id': EVENTS,
  'cleaning_stage_approvals.cycle_id': APPROVALS,
  'cleaning_stage_approvals.filter_id': APPROVALS,
  'deviations.pm_schedule_entry_id': DEVIATIONS,
  'deviations.ahu_id': DEVIATIONS,
  'fcr_items.filter_id': FCR_ITEMS,
  'fcr_items.ahu_id': FCR_ITEMS,
  'block_change_requests.filter_id': BLOCK_CHANGES,
  'pm_schedules.entity_id': PM_SCHEDULES,
  'pm_executions.entity_id': PM_EXECUTIONS,
  'replacement_schedule_entries.ahu_id': REPLACEMENT_ROWS,
  'replacement_executions.old_filter_id': REPLACEMENTS,
  'replacement_executions.new_filter_id': REPLACEMENTS,
};

/** History links with a foreign key (the daily check skips them) - history all the same. */
const FOREIGN_KEY_LINKS: Record<LinkParent, HistoryLink[]> = {
  asset_instances: [
    { table: 'asset_identifiers', column: 'asset_id', ...TAGS },
    { table: 'asset_instances', column: 'parent_id', ...CHILDREN },
  ],
  cleaning_cycles: [{ table: 'filter_events', column: 'cycle_id', ...EVENTS }],
  pm_schedule_entries: [{ table: 'pm_executions', column: 'schedule_entry_id', ...PM_EXECUTIONS }],
};

/** Every history link that blocks deleting a record of this table, in message order. */
export function historyLinksFor(parent: LinkParent): HistoryLink[] {
  const checked = HISTORY_REFERENCES
    .filter((r: HistoryReference) => r.parent === parent)
    .map((r) => {
      const k = KIND_OF_REFERENCE[r.id];
      if (!k) throw new Error(`No kind for history reference ${r.id}`);
      return { table: r.table, column: r.column, ...k };
    });
  return [...checked, ...FOREIGN_KEY_LINKS[parent]];
}

export interface HistoryBlocker extends Kind {
  count: number;
}

const IDENT = /^[a-z_]+$/;

/** Rows of each kind that point to one of these records (kinds with none are left out). */
export async function countHistoryLinks(
  parent: LinkParent,
  ids: readonly string[],
  db: { $queryRawUnsafe: typeof prisma.$queryRawUnsafe } = prisma,
): Promise<HistoryBlocker[]> {
  const want = [...new Set(ids.filter((v) => typeof v === 'string' && v.length > 0))];
  if (want.length === 0) return [];
  const links = historyLinksFor(parent);
  for (const l of links) {
    if (!IDENT.test(l.table) || !IDENT.test(l.column)) throw new Error(`Not a plain identifier: ${l.table}.${l.column}`);
  }
  const sql = links
    .map((l, i) => `SELECT ${i} AS i, count(*)::bigint AS n FROM "${l.table}" WHERE "${l.column}" = ANY($1::uuid[])`)
    .join(' UNION ALL ');
  const rows = await db.$queryRawUnsafe<{ i: number; n: bigint | number }[]>(sql, want);
  const byKey = new Map<string, HistoryBlocker>();
  for (const row of rows) {
    const n = Number(row.n);
    if (n === 0) continue;
    const l = links[Number(row.i)];
    const b = byKey.get(l.key) ?? { key: l.key, one: l.one, many: l.many, count: 0 };
    b.count += n;
    byKey.set(l.key, b);
  }
  // Message order = link order.
  const order = [...new Set(links.map((l) => l.key))];
  return order.flatMap((k) => (byKey.has(k) ? [byKey.get(k)!] : []));
}

/** "1 cleaning cycle, 2 filter events" */
export function describeHistoryLinks(blockers: readonly HistoryBlocker[]): string {
  return blockers.map((b) => `${b.count} ${b.count === 1 ? b.one : b.many}`).join(', ');
}

/** The 409 answer: `{ error: 'HAS_HISTORY', message, blockers: { <key>: count } }`. */
export class HistoryLinksError extends AppError {
  readonly blockers: Record<string, number>;

  constructor(message: string, blockers: readonly HistoryBlocker[]) {
    const map = Object.fromEntries(blockers.map((b) => [b.key, b.count]));
    super(409, 'HAS_HISTORY', message, { blockers: map });
    this.blockers = map;
  }
}

/**
 * Throws HistoryLinksError when any history points to one of these records.
 * `message` gets the description ("1 cleaning cycle, 2 filter events") and returns the whole sentence (built
 * only when refusing, so it may look names up).
 */
export async function assertNoHistoryLinks(
  parent: LinkParent,
  ids: readonly string[],
  message: (linked: string) => string | Promise<string>,
  db?: { $queryRawUnsafe: typeof prisma.$queryRawUnsafe },
): Promise<void> {
  const blockers = await countHistoryLinks(parent, ids, db);
  if (blockers.length > 0) throw new HistoryLinksError(await message(describeHistoryLinks(blockers)), blockers);
}

/** Sends the 409 in the one shape every refusing route uses. Returns false for any other error. */
export function sendHistoryLinksError(reply: FastifyReply, e: unknown): boolean {
  if (!(e instanceof HistoryLinksError)) return false;
  void reply.code(409).send({ error: e.code, message: e.message, blockers: e.blockers });
  return true;
}

/** The sentence every refusal ends with. */
export const HISTORY_LINKS_REASON = 'History must not point to a record that no longer exists.';
