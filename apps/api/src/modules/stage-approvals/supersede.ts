/**
 * Undecidable stage approvals are closed by the WRITE that makes them so (2026-12-02).
 *
 * Until 2026-12-02 `GET /api/stage-approvals/queue` closed "orphaned" PENDING
 * approvals as SUPERSEDED itself: a GET that wrote one transaction and one audit
 * row per orphan, under the global audit-chain lock, attributed to whichever
 * approver happened to open the queue (production-readiness 2026-11-17, C §0 #12
 * / F-25). The queue is a pure read again; the close moved to the writes.
 *
 * Two different things were both called "orphan" there:
 *
 *  1. The filter is AWAY from the gated stage but still on the approval's cycle
 *     (an offline replay advanced past the gate, or went back to rewash). The
 *     request is not dead: the filter can come back to the gate on the same cycle
 *     (an offline re-entry raises no new request, and self-heal never raises one
 *     for a stage reached offline), and then THIS request is the one the approver
 *     must decide — closing it would leave the filter at the gate with nothing to
 *     approve and the leave-gate refusing (423) forever. So it stays PENDING. While
 *     the filter is away, `isFilterAtGate` keeps it out of the queue and approve()
 *     / reject() refuse it (409 APPROVAL_STALE), exactly as before.
 *
 *  2. The approval's CYCLE is no longer the filter's current cycle: it completed,
 *     was terminated, the filter was retired / replaced, or a manual move broke it
 *     and started another. Nothing can ever decide this request. The write that
 *     ended the cycle closes it as SUPERSEDED — closed without a decision — with an
 *     audit row saying why, in its own transaction, attributed to whoever made
 *     that write: completeCycleTx (every completion), terminate, retire / replace
 *     (retireInTx) and the manual lifecycle move. The Super Admin console's cycle
 *     edits must call it too (lead's files). Rows left by writes before this
 *     change are closed once at boot (`supersedeExistingOrphans`).
 *
 * Locking: every writer of approval rows holds the filter's filter_details row
 * first (the cycle writes' FOR UPDATE, an UPDATE of the row, or approve/reject's
 * own lock), so two writers on one filter's approvals queue on that row and
 * cannot deadlock on the approval rows or the audit-chain lock.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { getLogger } from '../../lib/logger.js';

const log = getLogger('stage-approvals', 'application');

type GateRow = { filterId: string; stageKey: string; cycleId: string | null };
type LiveFilterState = { currentLifecycleState: string | null; currentCycleId: string | null } | null;

/** Who the SUPERSEDED audit row is attributed to: the person whose write ended the cycle. */
export interface SupersedeActor {
  userId?: string;
  userRole: string;
  ipAddress?: string;
  userAgent?: string;
  sessionId?: string;
}

/**
 * The boot clean-up's actor: no person did it. Written like the PM overdue
 * sweep's DEVIATION_* rows — no userId, role SYSTEM, ip 127.0.0.1 — which is
 * why STAGE_APPROVAL_SUPERSEDED is in lib/audit.ts SYSTEM_AUDIT_ACTIONS. The
 * close inside a write keeps that write's author.
 */
export const SYSTEM_SUPERSEDE_ACTOR: SupersedeActor = { userRole: 'SYSTEM', ipAddress: '127.0.0.1' };

/**
 * Is the filter at the approval's gate right now? The predicate shared by the
 * approve/reject guard and the queue. Both MUST answer it identically: a row the
 * queue still offers but the guard would 409 is exactly the stuck-forever bug.
 */
export function isFilterAtGate(fd: LiveFilterState, row: GateRow): boolean {
  if (!fd) return false;
  if (fd.currentLifecycleState !== row.stageKey) return false;
  if (row.cycleId && fd.currentCycleId !== row.cycleId) return false;
  return true;
}

/**
 * Can this request never be decided? True when its cycle is no longer the
 * filter's current cycle (or the filter has no details row at all). A filter
 * merely away from the gate on the SAME cycle is not — see case 1 above.
 */
export function approvalCycleEnded(fd: LiveFilterState, row: GateRow): boolean {
  if (!fd) return true;
  return !!row.cycleId && fd.currentCycleId !== row.cycleId;
}

const ENDED_REASON =
  'the cleaning cycle this approval belongs to ended (completed, terminated, retired, replaced or restarted) before the approval was decided, so it can no longer be approved or rejected';

/**
 * Close one PENDING approval as SUPERSEDED, inside `tx`, with its audit row.
 * The status predicate makes it idempotent: a row decided or closed meanwhile
 * matches nothing and writes no second audit row. Returns true when THIS call
 * closed it.
 */
async function supersedeRowTx(
  tx: Prisma.TransactionClient,
  row: GateRow & { id: string; detailsSnapshot: unknown },
  fd: LiveFilterState,
  actor: SupersedeActor,
): Promise<boolean> {
  const claimed = await tx.cleaningStageApproval.updateMany({
    where: { id: row.id, status: 'PENDING' },
    data: { status: 'SUPERSEDED', decidedAt: new Date() },
  });
  if (claimed.count === 0) return false;
  await auditLog(
    {
      userId: actor.userId,
      userRole: actor.userRole,
      action: 'STAGE_APPROVAL_SUPERSEDED',
      targetType: 'cleaning_stage_approval',
      targetId: row.id,
      beforeValue: { status: 'PENDING' },
      afterValue: {
        status: 'SUPERSEDED',
        stageKey: row.stageKey,
        filterName: (row.detailsSnapshot as { filterName?: string } | null)?.filterName ?? null,
        currentState: fd?.currentLifecycleState ?? null,
        reason: ENDED_REASON,
      },
      reason: ENDED_REASON,
      // Deliberately no signatureMeaning — nobody signed anything. This is the
      // system closing an undecidable request, not an approver's decision.
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
      sessionId: actor.sessionId,
    },
    tx,
  );
  return true;
}

/**
 * Inside the caller's transaction, AFTER it wrote the filters' filter_details:
 * close every PENDING approval of these filters whose cycle that write ended.
 * One indexed read when there is nothing pending (the common case).
 * Returns how many were closed.
 */
export async function supersedeOrphanedApprovalsTx(
  tx: Prisma.TransactionClient,
  filterIds: string[],
  actor: SupersedeActor,
): Promise<number> {
  const ids = [...new Set(filterIds.filter(Boolean))];
  if (ids.length === 0) return 0;
  const pending = await tx.cleaningStageApproval.findMany({
    where: { filterId: { in: ids }, status: 'PENDING' },
    select: { id: true, filterId: true, stageKey: true, cycleId: true, detailsSnapshot: true },
  });
  if (pending.length === 0) return 0;
  const live = await tx.filterDetails.findMany({
    where: { assetInstanceId: { in: [...new Set(pending.map((p) => p.filterId))] } },
    select: { assetInstanceId: true, currentLifecycleState: true, currentCycleId: true },
  });
  const byFilter = new Map(live.map((f) => [f.assetInstanceId, f]));
  let closed = 0;
  for (const row of pending) {
    const fd = byFilter.get(row.filterId) ?? null;
    if (!approvalCycleEnded(fd, row)) continue;
    if (await supersedeRowTx(tx, row, fd, actor)) closed++;
  }
  return closed;
}

/**
 * One-time clean-up of requests whose cycle already ended before 2026-12-02,
 * when only a queue read closed them. Run at boot. Each row in its own
 * transaction: the filter_details row is locked FOR UPDATE first (the lock order
 * every approval writer uses), the rule re-checked under the lock, then the row
 * closed as SYSTEM. A failure on one row is logged and the rest still run; it is
 * never swallowed silently.
 */
export async function supersedeExistingOrphans(): Promise<{ closed: number; failed: number }> {
  const pending = await prisma.cleaningStageApproval.findMany({
    where: { status: 'PENDING' },
    select: { id: true, filterId: true, stageKey: true, cycleId: true, detailsSnapshot: true },
  });
  let closed = 0;
  let failed = 0;
  for (const row of pending) {
    try {
      const did = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ current_lifecycle_state: string | null; current_cycle_id: string | null }>>`
          SELECT current_lifecycle_state, current_cycle_id FROM filter_details
          WHERE asset_instance_id = ${row.filterId}::uuid FOR UPDATE`;
        const fd: LiveFilterState = locked[0]
          ? { currentLifecycleState: locked[0].current_lifecycle_state, currentCycleId: locked[0].current_cycle_id }
          : null;
        if (!approvalCycleEnded(fd, row)) return false;
        return supersedeRowTx(tx, row, fd, SYSTEM_SUPERSEDE_ACTOR);
      });
      if (did) closed++;
    } catch (err) {
      failed++;
      log.error({ err, approvalId: row.id }, 'Closing an orphaned stage approval at boot failed');
    }
  }
  if (closed > 0 || failed > 0) log.info({ closed, failed }, 'Orphaned stage approvals closed at boot');
  return { closed, failed };
}
