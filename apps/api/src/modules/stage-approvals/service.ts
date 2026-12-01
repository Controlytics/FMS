/**
 * Stage Approvals service — the approver side of the cleaning stage interlock.
 *
 * A CleaningStageApproval is created (PENDING) by the operator's advance INTO an
 * interlock stage (see filter-operations/advance.ts). Here the configured
 * approver re-authenticates (the digital signature) and either:
 *   - APPROVE → the operator is released to continue per the cleaning-profile graph.
 *               When the gated stage is the LAST one and no enabled checklist
 *               follows it, the approval is the stage's completing act and it
 *               completes the cycle in the same transaction (2026-10-22).
 *   - REJECT  → the filter's currentLifecycleState moves back (WASH_OUT→WASH_IN,
 *               DRY_OUT→DRY_IN); a deviation FilterEvent is logged; for a DRY_OUT
 *               reject the cycle's dryer fields are cleared so the operator must
 *               actually re-dry. The operator re-cleans and a fresh PENDING is
 *               raised when they re-reach the gated stage.
 *
 * Guards (per locked decisions 2026-06-12):
 *   - role match: decider's role === the approval's frozen approverRole (SUPER_ADMIN
 *     always allowed).
 *   - segregation of duties (always on since 2026-10-21, A-03): the operator who
 *     performed the stage cannot sign their own approval.
 *
 * The reauth password check is the digital signature; it happens in routes.ts via
 * enforceReauthAlways before these methods run.
 */
import type { RequestContext } from '../../types/context.js';
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { parseRangeStart } from '../../lib/date-range-guard.js';
import { requireDecisionRemarks } from '../../lib/decision-remarks.js';
import { requireRemark } from '../../lib/remarks.js';
import * as executor from '@digilog/shared';
import { computeChecksum, activeChecklistIdsAfterStage } from '../filter-operations/helpers.js';
import { lockAndVerifyFilterState } from '../filter-operations/cycle-write/locking.js';
import { completeCycleTx } from '../filter-operations/cycle-write/complete-cycle.js';
import { loadLocalContext } from '../filter-operations/local-context.js';
import { readFilterSetChoice } from '../filter-operations/cycle-write/stage-entry.js';
import { assertAhuInterlockSatisfied } from '../filter-operations/ahu-completion-gate.js';
import { prettyStage, roleDisplayName } from '../filter-operations/stage-interlock.js';
import { createNotification } from '../notifications/notification.service.js';
import { getLogger } from '../../lib/logger.js';
import { collectStageDetails, type StageDetails } from './stage-details.js';
import { assertAhusNotRunning, findRunningAhus } from '../ahu-state/ahu-running-gate.js';

const stageApprovalLog = getLogger('stage-approvals', 'application');

const SUMMARY_SELECT = {
  id: true,
  cycleId: true,
  filterId: true,
  stageKey: true,
  status: true,
  approverRole: true,
  rejectToStateKey: true,
  attemptSeq: true,
  detailsSnapshot: true,
  requestedBy: true,
  requestedByName: true,
  requestedAt: true,
  decidedByName: true,
  decidedAt: true,
  decisionRemarks: true,
} as const;

/** Decider must hold the approval's frozen role (or be SUPER_ADMIN). */
async function assertRoleAllowed(ctx: RequestContext, approverRole: string) {
  if (ctx.userRole === 'SUPER_ADMIN') return;
  if (ctx.userRole !== approverRole) {
    throw new AppError(403, 'WRONG_APPROVER_ROLE', `Only ${await roleDisplayName(approverRole)} can act on this approval.`);
  }
}

/**
 * Segregation of duties — the performer cannot sign their own stage, either way.
 * The message names the action actually refused (P5R-02, 2026-10-22: a
 * self-REJECT was told it "cannot approve"); the code stays SELF_APPROVAL_FORBIDDEN.
 */
async function assertDifferentApprover(ctx: RequestContext, requestedBy: string, action: 'approve' | 'reject') {
  // Fail closed (A-07): a missing caller id is never "a different person".
  if (!ctx.userSub || ctx.userSub === requestedBy) {
    throw new AppError(
      403,
      'SELF_APPROVAL_FORBIDDEN',
      `The operator who performed this stage cannot ${action} it. A different user must decide it.`,
    );
  }
}

/**
 * Segregation of duties, answered SERVER-side and attached to every summary row.
 *
 * `queue()` filters on status + approverRole only — it deliberately still offers
 * a row the reader themselves requested, because another holder of the same role
 * CAN decide it. But for THIS reader it is un-actionable: approve()/reject()
 * throw 403 SELF_APPROVAL_FORBIDDEN via assertDifferentApprover. Without the
 * flag a client's only way to discover that is to burn a re-auth signature on a
 * guaranteed failure.
 *
 * Computed here rather than in the client because the client cannot compute it:
 * the answer needs the requester id, which is dropped from the response. `requestedBy` is dropped on the way
 * out — the flag is the whole answer, and the UUID adds nothing over the name
 * the row already carries.
 */
async function withSelfFlag<T extends { requestedBy: string }>(
  ctx: RequestContext,
  rows: T[],
): Promise<(Omit<T, 'requestedBy'> & { selfRequested: boolean })[]> {
  if (rows.length === 0) return [];
  return rows.map(({ requestedBy, ...rest }) => ({
    ...rest,
    selfRequested: requestedBy === ctx.userSub,
  }));
}

/**
 * Attach the live stage details (Wash In / Wash Out or Dry In / Dry Out times,
 * performers, readings, cleaning reason) to each summary row. Derived from the
 * cycle + filter_events at read time — see stage-details.ts for why it is not
 * frozen into detailsSnapshot.
 */
async function withStageDetails<T extends { id: string; cycleId: string | null; stageKey: string; requestedAt: Date; requestedByName: string | null }>(
  rows: T[],
): Promise<(T & { stageDetails: StageDetails })[]> {
  if (rows.length === 0) return [];
  const details = await collectStageDetails(rows);
  return rows.map((r) => ({ ...r, stageDetails: details.get(r.id) ?? { cleaningReason: null } }));
}

type GateRow = { filterId: string; stageKey: string; cycleId: string | null };
type LiveFilterState = { currentLifecycleState: string | null; currentCycleId: string | null } | null;

/**
 * The staleness predicate, shared by the approve/reject guard and the queue()-side
 * close. Both MUST answer this question identically: a row the queue still offers
 * but the guard would 409 is exactly the stuck-forever bug.
 */
function isFilterAtGate(fd: LiveFilterState, row: GateRow): boolean {
  if (!fd) return false;
  if (fd.currentLifecycleState !== row.stageKey) return false;
  if (row.cycleId && fd.currentCycleId !== row.cycleId) return false;
  return true;
}

/**
 * Guard against acting on a STALE (orphaned) approval.
 *
 * Online, a filter cannot LEAVE a gated stage until its approval is decided, so
 * when the approver acts the filter is still parked at `row.stageKey` on the
 * same cycle. But stage interlock is an ONLINE-only gate — offline cleaning is
 * interlock-exempt (commit d8afc02). An operator who entered the gate online
 * (or whose PENDING was created by the self-heal on an online poll) can advance
 * PAST it offline; on replay the leave-gate is skipped and the filter moves on,
 * leaving this PENDING approval orphaned.
 *
 * Acting on such an orphan is unsafe: reject() would yank an already-progressed
 * filter back to WASH_IN / DRY_IN and clear dryer state mid-cycle. Refuse when
 * the filter is no longer parked at this approval's gated stage (or has rolled
 * to a different cycle). The legitimate online flow is unaffected — the filter
 * is still at the gate when its approver acts, so this passes.
 *
 * queue() closes such orphans as SUPERSEDED so they stop being offered here.
 */
async function assertFilterStillAtGate(row: GateRow) {
  const fd = await prisma.filterDetails.findUnique({
    where: { assetInstanceId: row.filterId },
    select: { currentLifecycleState: true, currentCycleId: true },
  });
  if (!isFilterAtGate(fd, row)) {
    throw new AppError(
      409,
      'APPROVAL_STALE',
      'This filter has already moved past the gated stage (it was completed offline). This approval is no longer actionable.',
    );
  }
}

/**
 * Close an orphaned PENDING approval as SUPERSEDED — closed WITHOUT a decision.
 *
 * There is no honest decision available: the filter left the gate, so approve()
 * would release an operator who already moved on and reject() would yank a
 * progressed filter backwards. Recording an APPROVED/REJECTED here would forge an
 * e-signature no human gave. SUPERSEDED says what actually happened, and the audit
 * row carries WHY so an inspector can see why a §11 request ended undecided.
 *
 * Idempotent: the status predicate in the WHERE means a concurrent/retried queue
 * read matches zero rows and writes no second audit entry.
 * Returns true if THIS call closed the row.
 */
async function supersedeOrphan(
  ctx: RequestContext,
  row: { id: string; stageKey: string; detailsSnapshot: unknown },
  currentState: string | null,
): Promise<boolean> {
  const filterName = (row.detailsSnapshot as any)?.filterName ?? null;
  const reason =
    'the filter advanced past this gated stage before the approval was decided, so it can no longer be approved or rejected';
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.cleaningStageApproval.updateMany({
      where: { id: row.id, status: 'PENDING' },
      data: { status: 'SUPERSEDED', decidedAt: new Date() },
    });
    if (claimed.count === 0) return false;

    await auditLog(
      {
        userId: ctx.userId,
        userRole: ctx.userRole,
        action: 'STAGE_APPROVAL_SUPERSEDED',
        targetType: 'cleaning_stage_approval',
        targetId: row.id,
        beforeValue: { status: 'PENDING' },
        afterValue: {
          status: 'SUPERSEDED',
          stageKey: row.stageKey,
          filterName,
          currentState,
          reason,
        },
        reason,
        // Deliberately no signatureMeaning — nobody signed anything. This is the
        // system closing an undecidable request, not an approver's decision.
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        sessionId: ctx.sessionId,
      },
      tx,
    );
    return true;
  });
}

/**
 * Does approving this gate COMPLETE the cycle? (2026-10-22)
 *
 * Yes when the gated stage is the cycle's last stage (it leads to END with no
 * stage after it) and no ACTIVE checklist follows it — the same two facts
 * advance() reads to decide its own completion (findReachable over the cycle's
 * pinned profile + activeChecklistIdsAfterStage). The bare advance into such a
 * stage now enters it and raises this approval instead of answering 422
 * INTERLOCK_TERMINAL_STAGE, so a pipeline ending at a gated stage completes.
 * With a checklist after the stage nothing changes: the checklist answered after
 * approval completes the cycle, as before.
 */
async function approvalCompletesCycle(
  ctx: RequestContext,
  row: { filterId: string; cycleId: string | null; stageKey: string },
): Promise<{ sequenceNumber: number } | null> {
  const { ctx: localCtx, cp, rawCycle } = await loadLocalContext(row.filterId, ctx);
  if (!cp || !rawCycle || rawCycle.id !== row.cycleId || rawCycle.status !== 'IN_PROGRESS') return null;
  const stage = cp.stages.find((s: any) => s.stateKey === row.stageKey);
  if (!stage) return null;
  const reach = executor.findReachable(stage.id, localCtx.profile.nodes, localCtx.profile.edges);
  if (!reach.hasEndNext || reach.reachableStages.length > 0) return null;
  if ((await activeChecklistIdsAfterStage(stage, cp.stages, cp.connections)).length > 0) return null;
  return { sequenceNumber: rawCycle.sequenceNumber };
}

export const stageApprovalService = {
  /**
   * AHU ON/OFF (2026-12-01): a decision on a stage of a filter whose AHU is ON is
   * activity on that filter — under the FREEZE policy an approve can even complete
   * the frozen cycle — so it is refused with 409 AHU_RUNNING, BEFORE the always-on
   * signature (the routes call this) and again in approve() / reject().
   *  - 'any': a single decision, refused when its AHU is ON;
   *  - 'all': a bulk decision decides item by item (partial success, the ON items
   *    fail AHU_RUNNING inside bulkDecide), so it is refused up front only when
   *    EVERY item is on an ON AHU and the signature could buy nothing.
   * Unknown ids are left to the decision itself (404 per item).
   */
  async assertAhusOffForDecision(ids: string[], mode: 'any' | 'all'): Promise<void> {
    const rows = await prisma.cleaningStageApproval.findMany({ where: { id: { in: ids } }, select: { id: true, filterId: true } });
    if (rows.length === 0) return;
    if (mode === 'any') {
      await assertAhusNotRunning(rows.map((r) => r.filterId));
      return;
    }
    if (rows.length < ids.length) return;
    for (const r of rows) if ((await findRunningAhus([r.filterId])).length === 0) return;
    await assertAhusNotRunning(rows.map((r) => r.filterId));
  },

  /**
   * PENDING items the current user can act on (their role, or all for SUPER_ADMIN).
   *
   * Orphaned rows are closed as SUPERSEDED here rather than merely hidden. The
   * queue must not offer a row that approve()/reject() can only 409 on — but a
   * hidden-yet-PENDING row is a §11 approval request left open forever with no
   * record of why. Closing on detection is the honest end state, and it is the
   * only write path available: both update sites sit behind the stale guard.
   *
   * Yes, this writes on a GET. Accepted because supersedeOrphan's status
   * predicate makes it idempotent — a repeated or concurrent read closes nothing
   * twice and emits no duplicate audit row. Each close gets its own transaction so
   * one failure neither aborts the read nor the other closes.
   */
  async queue(ctx: RequestContext) {
    const where =
      ctx.userRole === 'SUPER_ADMIN'
        ? { status: 'PENDING' as const }
        : { status: 'PENDING' as const, approverRole: ctx.userRole };
    const rows = await prisma.cleaningStageApproval.findMany({
      where,
      orderBy: { requestedAt: 'desc' },
      select: SUMMARY_SELECT,
    });
    if (rows.length === 0) return [];

    // One lookup for the whole page — not a findUnique per row.
    const live = await prisma.filterDetails.findMany({
      where: { assetInstanceId: { in: [...new Set(rows.map((r) => r.filterId))] } },
      select: { assetInstanceId: true, currentLifecycleState: true, currentCycleId: true },
    });
    const stateByFilter = new Map(live.map((f) => [f.assetInstanceId, f]));

    const actionable: typeof rows = [];
    for (const row of rows) {
      const fd = stateByFilter.get(row.filterId) ?? null;
      if (isFilterAtGate(fd, row)) {
        actionable.push(row);
        continue;
      }
      try {
        await supersedeOrphan(ctx, row, fd?.currentLifecycleState ?? null);
      } catch (e) {
        // Don't let a failed close blank the approver's queue — but don't hide it
        // either, and don't re-offer a row that can only 409.
        stageApprovalLog.error({ err: e, rowId: row.id }, 'Superseding an orphan stage approval failed');
      }
    }
    return withStageDetails(await withSelfFlag(ctx, actionable));
  },

  /** Broader list — ?status=APPROVED|REJECTED|PENDING for the archive. */
  async list(ctx: RequestContext, opts: { status?: string; from?: string }) {
    const where: Record<string, unknown> = {};
    if (opts.status) where.status = opts.status;
    const clauses: Record<string, unknown>[] = [];
    // Non-super-admins see approvals routed to their role (to act on) AND
    // approvals they themselves REQUESTED (to track the status of their own
    // requests — the tablet operator who advanced into a gated stage needs to
    // see whether QA approved/rejected it). Without the requestedBy arm the
    // operator saw an empty approvals screen because stage approvals are routed
    // to the QA/approver role, never to OPERATOR.
    if (ctx.userRole !== 'SUPER_ADMIN') {
      clauses.push({ OR: [{ approverRole: ctx.userRole }, { requestedBy: ctx.userSub }] });
    }
    // 2026-10-17 load test (operator decision): with no window the list returned
    // every approval ever made — 1.0 M rows after one year, 39 s and then a hard
    // failure. `from` keeps every PENDING row (whatever its age) plus everything
    // requested on/after `from`; older decided rows stay reachable with a status
    // filter and no `from`.
    const from = opts.from ? parseRangeStart(opts.from) : null; // a bare date = local midnight
    if (clauses.length) where.AND = clauses;
    if (!from) {
      return withStageDetails(await withSelfFlag(ctx, await prisma.cleaningStageApproval.findMany({
        where,
        orderBy: { requestedAt: 'desc' },
        select: SUMMARY_SELECT,
      })));
    }
    // The window is read as TWO queries, merged here, not one `PENDING OR
    // requested_at >= from` (2026-10-22). With cleaning_stage_approvals_requested_at_idx
    // the planner answered the OR by walking the whole index backwards and
    // filtering 0.94 M of 1.0 M rows: 3.9-4.3 s against 2.1-3.0 s without the
    // index (digilog_perf, alternating A/B; up to 70 s on a loaded machine).
    // Split, PENDING is ~2 ms and the window an index range: 0.4-2.1 s.
    const [pending, recent] = await Promise.all([
      prisma.cleaningStageApproval.findMany({ where: { ...where, AND: [...clauses, { status: 'PENDING' }] }, select: SUMMARY_SELECT }),
      prisma.cleaningStageApproval.findMany({
        where: { ...where, AND: [...clauses, { requestedAt: { gte: from } }] },
        orderBy: { requestedAt: 'desc' },
        select: SUMMARY_SELECT,
      }),
    ]);
    const byId = new Map<string, (typeof recent)[number]>();
    for (const r of [...recent, ...pending]) if (!byId.has(r.id)) byId.set(r.id, r);
    const rows = [...byId.values()].sort((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime());
    return withStageDetails(await withSelfFlag(ctx, rows));
  },

  async getById(id: string) {
    const row = await prisma.cleaningStageApproval.findUnique({ where: { id } });
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Stage approval not found.');
    const [withDetails] = await withStageDetails([row]);
    return withDetails;
  },

  /** APPROVE — release the operator. Records APPROVAL_GRANTED + audit signature. */
  async approve(ctx: RequestContext, id: string, remarks?: string) {
    const why = requireDecisionRemarks(remarks); // an approval says why too (D03-13)
    const row = await prisma.cleaningStageApproval.findUnique({ where: { id } });
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Stage approval not found.');
    if (row.status !== 'PENDING') throw new AppError(400, 'INVALID_STATUS', 'This stage approval is not pending.');
    await assertRoleAllowed(ctx, row.approverRole);
    await assertDifferentApprover(ctx, row.requestedBy, 'approve');
    // The filter's AHU must be OFF (2026-12-01; the route checked it before the signature).
    await assertAhusNotRunning([row.filterId]);
    // Refuse a stale orphan (filter already advanced past the gate offline).
    await assertFilterStillAtGate(row);

    const cleanRemarks = why;

    // A final gated stage with nothing after it: this approval completes the
    // cycle. The AHU-completion gate is the completion's gate, checked BEFORE the
    // transaction like advance()/submit-checklist — a 422 refuses the approval
    // and writes nothing (the approval stays PENDING). Its roster is the filter
    // set the OPERATOR chose on the entering advance/bypass, frozen on the row
    // (2026-10-22): the completing advance carried that choice before; the
    // approval is now the completing act, so it honours it.
    const completion = await approvalCompletesCycle(ctx, row);
    if (completion) {
      await assertAhuInterlockSatisfied({
        filterId: row.filterId,
        isOfflineReplay: false,
        set: readFilterSetChoice((row.detailsSnapshot as { completionFilterSet?: unknown } | null)?.completionFilterSet),
      });
    }

    const updated = await prisma.$transaction(async (tx) => {
      // Completing: lock the filter and re-verify it still sits at this gate in
      // this cycle, as every cycle write does — a terminate that landed since the
      // checks above must not be flipped back to COMPLETED.
      if (completion) await lockAndVerifyFilterState(tx, row.filterId, row.stageKey, row.cycleId);

      // The PENDING check above is a check-then-act — it reads, then this used
      // to issue an UNCONDITIONAL update. Two holders of the same approverRole
      // deciding one gate together both passed the check; the transaction merely
      // serialised them, so the second overwrote the first. Both wrote a
      // decision FilterEvent and an audit e-signature, and the losing decision
      // still ran its side effects — a reject that lost the race still yanked
      // currentLifecycleState back and cleared the dryer on a filter whose
      // operator the winning approve had just released.
      //
      // Predicate in the WHERE makes the transition atomic: the loser matches
      // zero rows and aborts before any side effect.
      const claimed = await tx.cleaningStageApproval.updateMany({
        where: { id, status: 'PENDING' },
        data: {
          status: 'APPROVED',
          decidedBy: ctx.userSub,
          decidedByName: ctx.userId,
          decidedAt: new Date(),
          decisionRemarks: cleanRemarks,
        },
      });
      if (claimed.count === 0) {
        throw new AppError(409, 'CONCURRENT_DECISION',
          'Someone else decided this stage approval while you were deciding. Reload to see the current status.');
      }
      const u = await tx.cleaningStageApproval.findUniqueOrThrow({ where: { id } });

      // Immutable cycle-timeline entry for the signature.
      const eventData = {
        filterId: row.filterId,
        cycleId: row.cycleId,
        eventType: 'APPROVAL_GRANTED' as const,
        performedBy: ctx.userSub,
        attributes: {
          kind: 'STAGE_INTERLOCK_APPROVED',
          stageKey: row.stageKey,
          attemptSeq: row.attemptSeq,
          approvalId: row.id,
        },
        remarks: cleanRemarks,
      };
      await tx.filterEvent.create({
        data: {
          ...eventData,
          checksum: computeChecksum({
            filterId: row.filterId,
            cycleId: row.cycleId ?? '',
            eventType: 'APPROVAL_GRANTED',
            performedBy: ctx.userSub,
            stageKey: row.stageKey,
            attemptSeq: row.attemptSeq,
          }),
          ipAddress: ctx.ipAddress,
          telemetrySnapshot: {},
        },
      });

      await auditLog(
        {
          userId: ctx.userId,
          userRole: ctx.userRole,
          action: 'STAGE_APPROVAL_APPROVED',
          targetType: 'cleaning_stage_approval',
          targetId: row.id,
          // Audit 2026-09-24: the approver's remarks are on the row (decisionRemarks) but were not in the signature record.
          afterValue: { stageKey: row.stageKey, filterName: (row.detailsSnapshot as any)?.filterName ?? null, remarks: cleanRemarks },
          // The typed remarks are the audit row's `reason` too (2026-12-01): the
          // detail view shows that column to every role.
          reason: cleanRemarks,
          signatureMeaning: `${prettyStage(row.stageKey)} approved for filter "${(row.detailsSnapshot as any)?.filterName ?? row.filterId}"`,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          sessionId: ctx.sessionId,
        },
        tx,
      );

      // The approval is the final stage's completing act: the CYCLE_COMPLETED
      // event + audit row are the approver's, in this transaction, and the audit
      // row carries this request's signature like the approval's own row.
      if (completion) {
        await completeCycleTx(tx, {
          filterId: row.filterId,
          cycleId: row.cycleId!,
          sequenceNumber: completion.sequenceNumber,
          ctx,
          finalStage: row.stageKey,
          attributes: { approvalId: row.id },
        });
      }
      return u;
    });

    const filterLabel = (row.detailsSnapshot as any)?.filterName ?? row.filterId;
    await notifyOperator(row, 'STAGE_APPROVAL_APPROVED', 'Cleaning stage approved',
      completion
        ? `${prettyStage(row.stageKey)} for "${filterLabel}" was approved by ${ctx.userId}. The cleaning cycle is complete.`
        : `${prettyStage(row.stageKey)} for "${filterLabel}" was approved by ${ctx.userId}. You can continue cleaning.`, ctx);

    return updated;
  },

  /** REJECT — move the filter back and require a re-clean. Remarks mandatory. */
  async reject(ctx: RequestContext, id: string, remarks?: string) {
    // THE remarks rule (trimmed, >= 3, <= REMARK_MAX); the route checks it first.
    const clean = requireRemark(remarks);

    const row = await prisma.cleaningStageApproval.findUnique({ where: { id } });
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Stage approval not found.');
    if (row.status !== 'PENDING') throw new AppError(400, 'INVALID_STATUS', 'This stage approval is not pending.');
    await assertRoleAllowed(ctx, row.approverRole);
    await assertDifferentApprover(ctx, row.requestedBy, 'reject');
    // The filter's AHU must be OFF (2026-12-01; the route checked it before the signature).
    await assertAhusNotRunning([row.filterId]);
    // Refuse a stale orphan — rejecting after the filter advanced past the gate
    // offline would yank an already-progressed filter back to WASH_IN / DRY_IN.
    await assertFilterStillAtGate(row);

    // Cycle must still be active — a rejection that re-points lifecycle state at a
    // terminated/completed cycle would corrupt it.
    if (!row.cycleId) throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'This approval is not bound to a cycle.');
    const cycle = await prisma.cleaningCycle.findUnique({ where: { id: row.cycleId }, select: { status: true } });
    if (!cycle || cycle.status !== 'IN_PROGRESS') {
      throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'The cleaning cycle is no longer in progress.');
    }

    // DRY_OUT reject sends the filter back to DRY_IN — clear the dryer state so the
    // operator must actually re-dry (half-time + readings gates re-fire). Per the
    // offline-anchor rule, the redo restamps dryer_started_at fresh.
    const clearsDryer = row.rejectToStateKey === 'DRY_IN';

    const updated = await prisma.$transaction(async (tx) => {
      // Same atomic claim as approve() above — without it, a reject that lost
      // the race still wrote its deviation event and dragged the filter's
      // lifecycle state backwards after the winning approve had released it.
      const claimed = await tx.cleaningStageApproval.updateMany({
        where: { id, status: 'PENDING' },
        data: {
          status: 'REJECTED',
          decidedBy: ctx.userSub,
          decidedByName: ctx.userId,
          decidedAt: new Date(),
          decisionRemarks: clean,
        },
      });
      if (claimed.count === 0) {
        throw new AppError(409, 'CONCURRENT_DECISION',
          'Someone else decided this stage approval while you were deciding. Reload to see the current status.');
      }
      const u = await tx.cleaningStageApproval.findUniqueOrThrow({ where: { id } });

      // Audit 2026-09-24 (F14): take the same FOR UPDATE row lock every cycle
      // write takes and re-verify the filter is still at the gate INSIDE the
      // tx — assertFilterStillAtGate above is a pre-tx read, so an offline
      // replay racing this reject could be overwritten by the rollback below.
      await lockAndVerifyFilterState(tx, row.filterId, row.stageKey, row.cycleId ?? null);

      // Immutable deviation entry: backward transition caused by QA rejection.
      const eventData = {
        filterId: row.filterId,
        cycleId: row.cycleId,
        eventType: 'STATE_TRANSITION' as const,
        fromState: row.stageKey,
        toState: row.rejectToStateKey,
        performedBy: ctx.userSub,
        attributes: {
          kind: 'STAGE_INTERLOCK_REJECTED',
          stageKey: row.stageKey,
          attemptSeq: row.attemptSeq,
          approvalId: row.id,
        },
        deviationDetails: {
          type: 'STAGE_APPROVAL_REJECTED',
          stageKey: row.stageKey,
          rejectedBy: ctx.userId,
          remarks: clean,
        },
        remarks: clean,
      };
      await tx.filterEvent.create({
        data: {
          ...eventData,
          checksum: computeChecksum({
            filterId: row.filterId,
            cycleId: row.cycleId ?? '',
            eventType: 'STATE_TRANSITION',
            fromState: row.stageKey,
            toState: row.rejectToStateKey,
            performedBy: ctx.userSub,
            attemptSeq: row.attemptSeq,
          }),
          ipAddress: ctx.ipAddress,
          telemetrySnapshot: {},
        },
      });

      // Move the filter back so the operator re-cleans.
      await tx.filterDetails.update({
        where: { assetInstanceId: row.filterId },
        data: { currentLifecycleState: row.rejectToStateKey },
      });

      if (clearsDryer) {
        await tx.cleaningCycle.update({
          where: { id: row.cycleId! },
          data: { dryerStartedAt: null, dryerDurationMinutes: null, dryerReadingsSubmitted: false },
        });
      }

      await auditLog(
        {
          userId: ctx.userId,
          userRole: ctx.userRole,
          action: 'STAGE_APPROVAL_REJECTED',
          targetType: 'cleaning_stage_approval',
          targetId: row.id,
          afterValue: { stageKey: row.stageKey, rejectToStateKey: row.rejectToStateKey, filterName: (row.detailsSnapshot as any)?.filterName ?? null, remarks: clean },
          reason: clean,
          signatureMeaning: `${prettyStage(row.stageKey)} rejected for filter "${(row.detailsSnapshot as any)?.filterName ?? row.filterId}" — restart from ${prettyStage(row.rejectToStateKey)}`,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          sessionId: ctx.sessionId,
        },
        tx,
      );
      return u;
    });

    await notifyOperator(row, 'STAGE_APPROVAL_REJECTED', 'Cleaning stage rejected',
      `${prettyStage(row.stageKey)} for "${(row.detailsSnapshot as any)?.filterName ?? row.filterId}" was rejected by ${ctx.userId}. Restart from ${prettyStage(row.rejectToStateKey)}. Reason: ${clean}`, ctx);

    return updated;
  },

  /**
   * Batch approve/reject N cleaning-stage approvals in ONE request. Loops the
   * existing approve()/reject() per id — each keeps its own transaction, audit
   * row (the e-signature) and operator notification, so the tamper-evident trail
   * is byte-identical to N single decisions. Per-item try/catch → PARTIAL SUCCESS:
   * one failed decision neither rolls back nor blocks the others. Reauth (the
   * digital signature) is enforced ONCE at the route before this runs, exactly as
   * one operator signing the whole selection. Batch size is capped at the route.
   */
  async bulkDecide(
    ctx: RequestContext,
    ids: string[],
    action: 'approve' | 'reject',
    remarks?: string,
  ): Promise<{ results: Array<{ id: string; status: 'ok' | 'failed'; error?: { code: string; message: string } }> }> {
    const results: Array<{ id: string; status: 'ok' | 'failed'; error?: { code: string; message: string } }> = [];
    for (const id of ids) {
      try {
        if (action === 'approve') await stageApprovalService.approve(ctx, id, remarks);
        else await stageApprovalService.reject(ctx, id, remarks);
        results.push({ id, status: 'ok' });
      } catch (e: any) {
        // Audit 2026-09-24 (C-F6): never forward non-AppError text to the client.
        results.push({ id, status: 'failed', error: { code: e?.code ?? 'DECISION_FAILED', message: e instanceof AppError ? e.message : 'Failed' } });
      }
    }
    return { results };
  },
};

/** Best-effort notification to the operator who requested the approval. */
async function notifyOperator(
  row: { id: string; filterId: string; stageKey: string; requestedByName: string },
  type: 'STAGE_APPROVAL_APPROVED' | 'STAGE_APPROVAL_REJECTED',
  title: string,
  message: string,
  ctx: RequestContext,
): Promise<void> {
  try {
    await createNotification({
      type,
      title,
      // notifications.message is varchar(1000): a rejection quotes the remarks
      // (up to 2000 characters since 2026-12-01), which would fail the insert.
      message: message.length > 1000 ? `${message.slice(0, 999)}…` : message,
      forUserId: row.requestedByName, // *Name fields hold the User ID (username)
      metadata: { stageApprovalId: row.id, filterId: row.filterId, stageKey: row.stageKey },
      createdBy: ctx.userId,
    });
  } catch (e) {
    stageApprovalLog.error({ err: e }, 'Stage approval: notifying the operator failed');
  }
}
