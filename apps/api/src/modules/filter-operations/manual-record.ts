/**
 * Which retirement / replacement records were keyed in or changed by hand
 * (LOG-08, security audit 2026-12-10; DECISIONS #78).
 *
 * A Super Admin can record a retirement or replacement after the fact (Filter
 * Data Management, `afterValue.manualEntry: true`) or edit one in place (the
 * console, the Retirement / Replacement List edit, the Audit Trail edit). The
 * performer and date are then chosen, not captured, yet the lists showed them
 * like any other row: the record of that change is Super Admin only
 * (`lib/audit-visibility.ts`). The lists now carry `manualRecord`, shown as a
 * note inside the performer cell, never who keyed it in.
 *
 *   ENTERED - written by hand (`manualEntry: true` on the row);
 *   CHANGED - written by the workflow, then edited in place: every in-place edit
 *             of an audit row writes AUDIT_RECORD_UPDATED with targetType
 *             'audit_trail' and targetId = that row's id (the three edit paths).
 *   ENTERED wins when both apply.
 *
 * In-place edits are rare (Super Admin only, signed every time), so their target
 * ids are read whole through the action index rather than as an IN list of every
 * retirement / replacement id.
 */
import { prisma } from '../../lib/prisma.js';

export type ManualRecordKind = 'ENTERED' | 'CHANGED';

export async function manualRecordKinds(
  rows: ReadonlyArray<{ id: string; afterValue: unknown }>,
): Promise<Map<string, ManualRecordKind>> {
  const kinds = new Map<string, ManualRecordKind>();
  if (rows.length === 0) return kinds;
  for (const r of rows) {
    if ((r.afterValue as { manualEntry?: unknown } | null)?.manualEntry === true) kinds.set(r.id, 'ENTERED');
  }
  const edited = await prisma.auditTrail.findMany({
    where: { action: 'AUDIT_RECORD_UPDATED', targetType: 'audit_trail' },
    select: { targetId: true },
  });
  const editedIds = new Set(edited.map((e) => e.targetId).filter((t): t is string => !!t));
  for (const r of rows) {
    if (!kinds.has(r.id) && editedIds.has(r.id)) kinds.set(r.id, 'CHANGED');
  }
  return kinds;
}
