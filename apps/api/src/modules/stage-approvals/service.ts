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
 *   - REJECT  → the stage is done again from Wash In / Dry In; a deviation
 *               FilterEvent is logged. Wash Out: the filter waits BEFORE Wash In,
 *               so its next scan is Wash In (stateAfterReject, 2026-12-25). Dry Out:
 *               it goes back to Dry In with the dryer cleared, so the operator must
 *               actually re-dry. A fresh PENDING is raised when they re-reach the
 *               gated stage.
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
import { cappedCount, cappedTotalPages } from '../../lib/capped-count.js';
import { assertAnswerWithinCap, LIST_ANSWER_ROW_CAP } from '../filter-operations/page-row-cap.js';
import { requireDecisionRemarks } from '../../lib/decision-remarks.js';
import { requireRemark } from '../../lib/remarks.js';
import * as executor from '@digilog/shared';
import { computeChecksum, activeChecklistIdsAfterStage } from '../filter-operations/helpers.js';
import { getProfilePipeline } from '../filter-operations/filter-resolver.js';
import { completeCycleTx } from '../filter-operations/cycle-write/complete-cycle.js';
import { loadLocalContext } from '../filter-operations/local-context.js';
import { readFilterSetChoice } from '../filter-operations/cycle-write/stage-entry.js';
import { assertAhuInterlockSatisfied } from '../filter-operations/ahu-completion-gate.js';
import { prettyStage, roleDisplayName } from '../filter-operations/stage-interlock.js';
import { notifyAfterCommit } from '../../lib/notify-after-commit.js';
import { getLogger } from '../../lib/logger.js';
import { collectStageDetails, type StageDetails } from './stage-details.js';
import { assertAhusNotRunning, assertAhuNotRunningTx, findRunningAhus } from '../ahu-state/ahu-running-gate.js';
import { isFilterAtGate } from './supersede.js';
import type { Prisma } from '@prisma/client';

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

/**
 * Where a rejected filter waits. Dry Out: AT Dry In, with the dryer cleared (its
 * work is the dryer run, done again in place). Wash Out: at the position BEFORE
 * Wash In (operator 2026-12-25: "it should start from wash in again"). Left AT
 * Wash In, as before, the next scan the pipeline allowed was Wash Out: a rejected
 * wash went back for approval without anyone washing it.
 *
 * That position is the stage the cycle last really entered Wash In from; null is
 * START, a cycle whose first stage is still to come. Only a position the pipeline
 * leads from into Wash In counts (a manual status edit can record any stage); with
 * none, the filter stays at Wash In as it did.
 */
async function stateAfterReject(row: { cycleId: string | null; stageKey: string; rejectToStateKey: string }): Promise<string | null> {
  const target = row.rejectToStateKey;
  if (target === 'DRY_IN' || !row.cycleId) return target;
  const cycle = await prisma.cleaningCycle.findUnique({ where: { id: row.cycleId }, select: { profileId: true } });
  const cp = cycle?.profileId ? await getProfilePipeline(cycle.profileId, false) : null;
  if (!cp) return target;
  const entries = await prisma.filterEvent.findMany({
    where: { cycleId: row.cycleId, toState: target, eventType: { in: ['STATE_TRANSITION', 'BYPASS_DEVIATION'] } },
    orderBy: { performedAt: 'desc' },
    select: { fromState: true, attributes: true },
  });
  const from = entries.filter((e) => !executor.isInterlockDecision(e)).map((e) => e.fromState);
  for (const position of [...from, null]) {
    if (position === row.stageKey) continue;
    const node = cp.stages.find((s) => (position === null ? s.nodeType === 'START' : s.stateKey === position));
    if (node && executor.findReachable(node.id, cp.stages as any, cp.connections).reachableStages.includes(target)) return position;
  }
  return target;
}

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

/** The 409 for an approval whose filter left the gate (pre-check and in-transaction re-check alike). */
function approvalStaleError(): AppError {
  return new AppError(
    409,
    'APPROVAL_STALE',
    'This filter has already moved past the gated stage (it was completed offline). This approval is no longer actionable.',
  );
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
 * Such orphans are closed as SUPERSEDED by the write that orphaned them
 * (supersede.ts, 2026-12-02); queue() no longer offers them.
 */
async function assertFilterStillAtGate(row: GateRow) {
  const fd = await prisma.filterDetails.findUnique({
    where: { assetInstanceId: row.filterId },
    select: { currentLifecycleState: true, currentCycleId: true },
  });
  if (!isFilterAtGate(fd, row)) throw approvalStaleError();
}

/**
 * The same check INSIDE the decision's transaction, holding the filter's
 * filter_details row FOR UPDATE until commit (2026-12-02). Taken FIRST in
 * approve() and reject(), before the approval row is claimed: every other
 * writer of this filter's approvals (the cycle writes, retire / replace, the
 * manual lifecycle move — which now close orphaned approvals in their own
 * transactions) locks the filter row first, so the decision must too, or the
 * two would deadlock (decision holds the approval row and waits for the filter;
 * the cycle write holds the filter and waits for the approval row). reject()
 * used to lock after the claim and approve() only when completing — an approve
 * of a non-final gate could release a filter that an offline replay had moved
 * on between the pre-check and the claim.
 */
async function lockFilterAtGate(tx: Prisma.TransactionClient, row: GateRow): Promise<void> {
  const locked = await tx.$queryRaw<Array<{ current_lifecycle_state: string | null; current_cycle_id: string | null }>>`
    SELECT current_lifecycle_state, current_cycle_id
    FROM filter_details
    WHERE asset_instance_id = ${row.filterId}::uuid
    FOR UPDATE
  `;
  const fd = locked[0] ? { currentLifecycleState: locked[0].current_lifecycle_state, currentCycleId: locked[0].current_cycle_id } : null;
  if (!isFilterAtGate(fd, row)) throw approvalStaleError();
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

/** Newest first; `id` breaks ties, so a page boundary never repeats or skips a row. */
const LIST_ORDER: Prisma.CleaningStageApprovalOrderByWithRelationInput[] = [{ requestedAt: 'desc' }, { id: 'desc' }];

/**
 * The list's filters. Non-super-admins see approvals routed to their role (to act on) AND approvals they
 * themselves REQUESTED (the tablet operator who advanced into a gated stage tracks whether QA decided it; without
 * the requestedBy arm the operator's screen was empty). `from` (2026-10-17 load test, operator decision: with no
 * window the list returned every approval ever made, 1.0 M rows after a year) keeps every PENDING row whatever its
 * age plus everything requested on/after `from`. That is read as TWO index-friendly sets, never one
 * `PENDING OR requested_at >= from` (2026-10-22: the planner walked the whole requested_at index backwards for the
 * OR, 3.9-4.3 s): the window, and the PENDING rows requested before it.
 */
function listWheres(ctx: RequestContext, opts: { status?: string; from?: string }) {
  const where: Record<string, unknown> = {};
  if (opts.status) where.status = opts.status;
  const clauses: Record<string, unknown>[] = [];
  if (ctx.userRole !== 'SUPER_ADMIN') {
    clauses.push({ OR: [{ approverRole: ctx.userRole }, { requestedBy: ctx.userSub }] });
  }
  if (clauses.length) where.AND = clauses;
  const from = opts.from ? parseRangeStart(opts.from) : null;
  if (!from) return { all: where, window: null, olderPending: null };
  return {
    all: where,
    window: { ...where, AND: [...clauses, { requestedAt: { gte: from } }] },
    // PENDING rows requested BEFORE the window: every one of them sorts after every window row.
    olderPending: { ...where, AND: [...clauses, { status: 'PENDING' }, { requestedAt: { lt: from } }] },
  };
}

/**
 * The paged answer (indexing review I-1, operator-approved shape 2026-12-03): EVERY PENDING row the reader may see,
 * whatever its age, pinned in `pending` (newest first; at most LIST_ANSWER_ROW_CAP, with its own capped count), and
 * one page of the DECIDED rows of the window in `data` (newest first, requested_at then id), counted "10,000+".
 * A status filter applies to both: `status=PENDING` leaves `data` empty, a decided status leaves `pending` empty.
 * Each part is one index-friendly read (2026-10-22: never one `PENDING OR requested_at >= from`).
 */
async function listPage(ctx: RequestContext, opts: { status?: string; from?: string; page?: number; limit?: number }) {
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const limit = Math.max(1, Math.floor(opts.limit ?? 50));
  const skip = (page - 1) * limit;
  const w = listWheres(ctx, opts);
  const scope = w.all as { AND?: Record<string, unknown>[] };
  const clauses = scope.AND ?? [];
  const from = opts.from ? parseRangeStart(opts.from) : null;
  const decidedWhere = { ...scope, AND: [...clauses, { status: { not: 'PENDING' } }, ...(from ? [{ requestedAt: { gte: from } }] : [])] };
  const pendingWhere = { ...scope, AND: [...clauses, { status: 'PENDING' }] };
  const count = (where: unknown, take: number, skipRows = 0) =>
    prisma.cleaningStageApproval.count({ where: where as any, skip: skipRows, take, orderBy: { requestedAt: 'desc' } });
  await assertAnswerWithinCap(LIST_ANSWER_ROW_CAP, page, limit, (s, take) => count(decidedWhere, take, s));
  const [decidedTotal, pendingTotal, decided, pending] = await Promise.all([
    cappedCount((take) => count(decidedWhere, take)),
    cappedCount((take) => count(pendingWhere, take), LIST_ANSWER_ROW_CAP),
    prisma.cleaningStageApproval.findMany({ where: decidedWhere as any, orderBy: LIST_ORDER, skip, take: limit, select: SUMMARY_SELECT }),
    prisma.cleaningStageApproval.findMany({ where: pendingWhere as any, orderBy: LIST_ORDER, take: LIST_ANSWER_ROW_CAP, select: SUMMARY_SELECT }),
  ]);
  const [data, pendingRows] = await Promise.all([
    withStageDetails(await withSelfFlag(ctx, decided)),
    withStageDetails(await withSelfFlag(ctx, pending)),
  ]);
  return {
    pending: pendingRows,
    pendingTotal: pendingTotal.total,
    pendingCapped: pendingTotal.totalCapped,
    data,
    total: decidedTotal.total,
    totalCapped: decidedTotal.totalCapped,
    page,
    limit,
    totalPages: cappedTotalPages(decidedTotal, page, limit, decided.length),
  };
}

/** Unpaged (older clients): every matching row, refused past LIST_ANSWER_ROW_CAP rows. */
async function listAll(ctx: RequestContext, opts: { status?: string; from?: string }) {
  const w = listWheres(ctx, opts);
  const probe = async (where: unknown, take: number) => prisma.cleaningStageApproval.count({ where: where as any, take, orderBy: { requestedAt: 'desc' } });
  const inMain = await probe(w.window ?? w.all, LIST_ANSWER_ROW_CAP + 1);
  const answerRows = inMain + (w.olderPending && inMain <= LIST_ANSWER_ROW_CAP ? await probe(w.olderPending, LIST_ANSWER_ROW_CAP + 1 - inMain) : 0);
  if (answerRows > LIST_ANSWER_ROW_CAP) {
    throw new AppError(
      400,
      'PAGE_TOO_LARGE',
      `More than ${LIST_ANSWER_ROW_CAP.toLocaleString('en-US')} stage approvals match. Open the list page by page `
      + '(install the current FMS app on a tablet: apps built before 4 Dec 2026 ask for every approval at once) '
      + 'or choose a shorter period.',
      { maxRows: LIST_ANSWER_ROW_CAP },
    );
  }
  return listAllRows(ctx, opts);
}

/**
 * The unpaged rows: the window newest first, then the older PENDING rows (or, with no window, every row the filters
 * match). The same set as the 2026-10-22 two-query merge (PENDING of any age + the window): a PENDING row inside the
 * window is a window row.
 */
async function listAllRows(ctx: RequestContext, opts: { status?: string; from?: string }) {
  const w = listWheres(ctx, opts);
  if (!w.window) {
    return withStageDetails(await withSelfFlag(ctx, await prisma.cleaningStageApproval.findMany({
      where: w.all as any, orderBy: LIST_ORDER, select: SUMMARY_SELECT,
    })));
  }
  const [recent, older] = await Promise.all([
    prisma.cleaningStageApproval.findMany({ where: w.window as any, orderBy: LIST_ORDER, select: SUMMARY_SELECT }),
    prisma.cleaningStageApproval.findMany({ where: w.olderPending as any, orderBy: LIST_ORDER, select: SUMMARY_SELECT }),
  ]);
  return withStageDetails(await withSelfFlag(ctx, [...recent, ...older]));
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
   * A pure read (2026-12-02). It used to close every row whose filter was not at
   * the gate as SUPERSEDED itself — a GET that wrote one transaction and one audit
   * row per row, under the global audit-chain lock, attributed to whichever
   * approver opened the queue, and that also killed requests the filter could
   * still come back to (supersede.ts, case 1). Now a request is closed by the
   * write that ENDS its cycle; rows left before that are closed once at boot. A
   * row the guard would 409 is still never offered: the same predicate filters it.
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
    const actionable = rows.filter((row) => isFilterAtGate(stateByFilter.get(row.filterId) ?? null, row));
    return withStageDetails(await withSelfFlag(ctx, actionable));
  },

  /**
   * Broader list — ?status=APPROVED|REJECTED|PENDING for the archive.
   *
   * PAGED when the caller sends `page` or `limit` (indexing review I-1, 2026-12-03): every PENDING row pinned in
   * `pending`, and one page of the decided rows, newest first, with a "10,000+" total (listPage). Unpaged (APKs built before 2026-12-04 send neither) it answers as before
   * while the answer is at most LIST_ANSWER_ROW_CAP (5,000) rows, and refuses a larger one with 400 PAGE_TOO_LARGE
   * (the rule of the cycles / events lists, operator B1 2026-12-02). Before, the web page's default "pending +
   * last 30 days" read every row: 84,080 approvals on the one-year copy put more than 32,767 ids into one
   * statement (500), and one year took 55 s.
   */
  async list(ctx: RequestContext, opts: { status?: string; from?: string; page?: number; limit?: number }) {
    if (opts.page != null || opts.limit != null) return listPage(ctx, opts);
    return { data: await listAll(ctx, opts) };
  },

  async getById(id: string) {
    const row = await prisma.cleaningStageApproval.findUnique({ where: { id } });
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Stage approval not found.');
    const [withDetails] = await withStageDetails([row]);
    return withDetails;
  },

  /**
   * Every refusal ONE decision can give before its transaction (AZ-07, security audit 2026-12-10). The routes run
   * it BEFORE the always-on signature (D03-09: a decision that will be refused costs no password and leaves no
   * REAUTH_* row); approve() / reject() run the same function again, and their transaction re-checks the gate and
   * the AHU under locks. Returns the row, and for an approval whether it completes the cycle.
   */
  async assertCanDecide(ctx: RequestContext, id: string, action: 'approve' | 'reject') {
    const row = await prisma.cleaningStageApproval.findUnique({ where: { id } });
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Stage approval not found.');
    if (row.status !== 'PENDING') throw new AppError(400, 'INVALID_STATUS', 'This stage approval is not pending.');
    await assertRoleAllowed(ctx, row.approverRole);
    await assertDifferentApprover(ctx, row.requestedBy, action);
    // The filter's AHU must be OFF (2026-12-01).
    await assertAhusNotRunning([row.filterId]);
    // Refuse a stale orphan (filter already advanced past the gate offline). For a reject: rejecting after the
    // filter advanced past the gate offline would yank an already-progressed filter back to WASH_IN / DRY_IN.
    await assertFilterStillAtGate(row);

    if (action === 'reject') {
      // Cycle must still be active — a rejection that re-points lifecycle state at a
      // terminated/completed cycle would corrupt it.
      if (!row.cycleId) throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'This approval is not bound to a cycle.');
      const cycle = await prisma.cleaningCycle.findUnique({ where: { id: row.cycleId }, select: { status: true } });
      if (!cycle || cycle.status !== 'IN_PROGRESS') {
        throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'The cleaning cycle is no longer in progress.');
      }
      return { row, completion: null };
    }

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
    return { row, completion };
  },

  /** APPROVE — release the operator. Records APPROVAL_GRANTED + audit signature. */
  async approve(ctx: RequestContext, id: string, remarks?: string) {
    const why = requireDecisionRemarks(remarks); // an approval says why too (D03-13)
    const { row, completion } = await stageApprovalService.assertCanDecide(ctx, id, 'approve');

    const cleanRemarks = why;

    const updated = await prisma.$transaction(async (tx) => {
      // Lock the filter and re-verify it still sits at this gate in this cycle,
      // FIRST and on every approve (2026-12-02; was only when completing): a
      // terminate or an offline replay that landed since the checks above must
      // not be released or flipped back to COMPLETED. Lock order: filter, AHU,
      // approval row, audit chain — the same as every cycle write.
      await lockFilterAtGate(tx, row);
      // The AHU check again, under a share lock on the AHU row (2026-12-02): an ON
      // approval landing after the pre-check above cannot slip this decision in.
      await assertAhuNotRunningTx(tx, row.filterId);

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

    const { row } = await stageApprovalService.assertCanDecide(ctx, id, 'reject');

    // DRY_OUT reject sends the filter back to DRY_IN — clear the dryer state so the
    // operator must actually re-dry (half-time + readings gates re-fire). Per the
    // offline-anchor rule, the redo restamps dryer_started_at fresh.
    const clearsDryer = row.rejectToStateKey === 'DRY_IN';
    // Read before the lock: nothing about it can change while the filter stays at the gate (re-checked below).
    const waitsAt = await stateAfterReject(row);

    const updated = await prisma.$transaction(async (tx) => {
      // Audit 2026-09-24 (F14): take the same FOR UPDATE row lock every cycle
      // write takes and re-verify the filter is still at the gate INSIDE the
      // tx — assertFilterStillAtGate above is a pre-tx read, so an offline
      // replay racing this reject could be overwritten by the rollback below.
      // 2026-12-02: taken FIRST, before the claim (was after it): the lock order
      // every approval writer uses (lockFilterAtGate), else this reject and a
      // cycle write closing this approval as orphaned could deadlock.
      await lockFilterAtGate(tx, row);
      // The AHU check again, in the transaction (2026-12-02; see approve()).
      await assertAhuNotRunningTx(tx, row.filterId);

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
        data: { currentLifecycleState: waitsAt },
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
  /**
   * AZ-07: what each item of a bulk decision would answer before its transaction, without deciding anything. The
   * bulk route asks for the signature only when at least one item can be decided; when none can, it answers these
   * results as they are (the same shape bulkDecide answers), with no password taken.
   */
  async precheckBulk(ctx: RequestContext, ids: string[], action: 'approve' | 'reject') {
    const results: Array<{ id: string; status: 'ok' | 'failed'; error?: { code: string; message: string } }> = [];
    for (const id of ids) {
      try {
        await stageApprovalService.assertCanDecide(ctx, id, action);
        results.push({ id, status: 'ok' });
      } catch (e: any) {
        results.push({ id, status: 'failed', error: { code: e?.code ?? 'DECISION_FAILED', message: e instanceof AppError ? e.message : 'Failed' } });
      }
    }
    return results;
  },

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
    await notifyAfterCommit({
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
