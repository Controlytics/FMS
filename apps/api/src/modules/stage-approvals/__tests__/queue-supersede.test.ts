/**
 * Orphaned stage approvals (rewritten 2026-12-02 — contract change required by
 * the "fix everything" brief, production-readiness 2026-11-17 C §0 #12 / F-25).
 *
 * Until 2026-12-02 `GET /api/stage-approvals/queue` closed every PENDING row
 * whose filter was not at the gate as SUPERSEDED itself: a GET that wrote a
 * transaction and an audit row per row, attributed to whichever approver opened
 * the queue. Now:
 *  - queue() is a PURE READ: such a row is still never offered (same predicate),
 *    but nothing is written;
 *  - a row is closed only when its CYCLE ends, by the write that ends it, in that
 *    write's transaction (`supersedeOrphanedApprovalsTx`, supersede.ts),
 *    attributed to whoever made that write — unit-tested here; the real write
 *    paths are covered end to end in orphan-supersede-paths.e2e.test.ts. A filter
 *    merely away from the gate on the same cycle keeps its request PENDING: it can
 *    come back, and then that request is the one to decide;
 *  - approve()/reject() keep the stale guard, and re-check it INSIDE the
 *    transaction under the filter row lock, taken before the approval row.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    cleaningStageApproval: { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    filterDetails: { findMany: vi.fn(), findUnique: vi.fn() },
    // Read by withStageDetails() for every actionable row (stage-details.ts);
    // empty here — the derivation has its own unit tests.
    cleaningCycle: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn() },
    filterEvent: { findMany: vi.fn().mockResolvedValue([]) },
    user: { findMany: vi.fn().mockResolvedValue([]) },
    $transaction: vi.fn(),
  },
}));

vi.mock('../../../lib/audit.js', () => ({ auditLog: vi.fn() }));
// The AHU ON/OFF gate (2026-12-01) is covered by ahu-running-gate.e2e.test.ts; here every AHU is OFF.
vi.mock('../../ahu-state/ahu-running-gate.js', () => ({
  assertAhusNotRunning: vi.fn(async () => ({ running: [], exempt: false })),
  assertAhuNotRunningTx: vi.fn(async () => ({ running: [], exempt: false })),
  findRunningAhus: vi.fn(async () => []),
}));

// Reads system_config; irrelevant to these paths and stubbed so the stale guard
// is reached. (Segregation of duties is always on since 2026-10-21; these paths
// use a different approver, so it does not interfere with the stale 409 under test.)
vi.mock('../../filter-operations/stage-interlock.js', () => ({
  getInterlockConfig: vi.fn(async () => ({})),
  prettyStage: (s: string) => s,
}));

// approve() asks whether it completes the cycle (approvalCompletesCycle) before
// its transaction; here it does not (no pinned profile).
vi.mock('../../filter-operations/local-context.js', () => ({
  loadLocalContext: vi.fn(async () => ({ ctx: {}, cp: null, rawCycle: null })),
}));

import { stageApprovalService } from '../service.js';
import { supersedeOrphanedApprovalsTx, isFilterAtGate, approvalCycleEnded } from '../supersede.js';
import { prisma } from '../../../lib/prisma.js';
import { auditLog } from '../../../lib/audit.js';

const ctx = { userId: 'qa1', userRole: 'QA', userSub: 'sub-qa1', ipAddress: '127.0.0.1', userAgent: 't', sessionId: 's' } as any;

/** A PENDING approval parked at DRY_OUT on cycle c1. */
function approval(over: Record<string, unknown> = {}) {
  return {
    id: 'a1', cycleId: 'c1', filterId: 'f1', stageKey: 'DRY_OUT', status: 'PENDING',
    approverRole: 'QA', rejectToStateKey: 'DRY_IN', attemptSeq: 1,
    detailsSnapshot: { filterName: 'FLT-001' },
    requestedBy: 'sub-op1', requestedByName: 'op1', requestedAt: new Date(),
    ...over,
  };
}

describe('stageApprovalService.queue — a pure read', () => {
  beforeEach(() => vi.clearAllMocks());

  it('withholds an orphan and writes NOTHING (no transaction, no audit row, no update)', async () => {
    vi.mocked(prisma.cleaningStageApproval.findMany).mockResolvedValue([approval()] as any);
    // Filter has moved on to CLEANING_CYCLE_COMPLETED — the live 40-row signature.
    vi.mocked(prisma.filterDetails.findMany).mockResolvedValue([
      { assetInstanceId: 'f1', currentLifecycleState: 'CLEANING_CYCLE_COMPLETED', currentCycleId: 'c1' },
    ] as any);

    expect(await stageApprovalService.queue(ctx)).toEqual([]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.cleaningStageApproval.updateMany).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('offers a filter still parked at the gate', async () => {
    vi.mocked(prisma.cleaningStageApproval.findMany).mockResolvedValue([approval()] as any);
    vi.mocked(prisma.filterDetails.findMany).mockResolvedValue([
      { assetInstanceId: 'f1', currentLifecycleState: 'DRY_OUT', currentCycleId: 'c1' },
    ] as any);
    const out = await stageApprovalService.queue(ctx);
    expect(out.map((r) => r.id)).toEqual(['a1']);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('withholds a filter rolled onto a DIFFERENT cycle, and one with no filter_details row', async () => {
    vi.mocked(prisma.cleaningStageApproval.findMany).mockResolvedValue([
      approval({ id: 'a1', filterId: 'f1' }), approval({ id: 'a2', filterId: 'f2' }), approval({ id: 'a3', filterId: 'f3' }),
    ] as any);
    vi.mocked(prisma.filterDetails.findMany).mockResolvedValue([
      { assetInstanceId: 'f1', currentLifecycleState: 'DRY_OUT', currentCycleId: 'c2' },
      { assetInstanceId: 'f3', currentLifecycleState: 'DRY_OUT', currentCycleId: 'c1' },
    ] as any);
    const out = await stageApprovalService.queue(ctx);
    expect(out.map((r) => r.id)).toEqual(['a3']);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('short-circuits with no filter lookup when nothing is pending', async () => {
    vi.mocked(prisma.cleaningStageApproval.findMany).mockResolvedValue([] as any);
    expect(await stageApprovalService.queue(ctx)).toEqual([]);
    expect(prisma.filterDetails.findMany).not.toHaveBeenCalled();
  });

  it('scopes to the approver role for non-SUPER_ADMIN, all roles for SUPER_ADMIN', async () => {
    vi.mocked(prisma.cleaningStageApproval.findMany).mockResolvedValue([] as any);
    await stageApprovalService.queue(ctx);
    expect(prisma.cleaningStageApproval.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'PENDING', approverRole: 'QA' } }),
    );
    await stageApprovalService.queue({ ...ctx, userRole: 'SUPER_ADMIN' });
    expect(prisma.cleaningStageApproval.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { status: 'PENDING' } }),
    );
  });
});

describe('supersedeOrphanedApprovalsTx — the close, inside the write that ends the cycle', () => {
  beforeEach(() => vi.clearAllMocks());

  /** A transaction client mock holding these pending rows and live filter states. */
  function txWith(pending: any[], live: any[], claim = { count: 1 }) {
    return {
      cleaningStageApproval: { findMany: vi.fn().mockResolvedValue(pending), updateMany: vi.fn().mockResolvedValue(claim) },
      filterDetails: { findMany: vi.fn().mockResolvedValue(live) },
    } as any;
  }
  const operator = { userId: 'op1', userRole: 'OPERATOR', ipAddress: '10.0.0.9', userAgent: 'tablet', sessionId: 's-op' };
  const ENDED = { assetInstanceId: 'f1', currentLifecycleState: 'CLEANING_CYCLE_COMPLETED', currentCycleId: null };

  it('closes a request whose cycle ended as SUPERSEDED through the caller\'s tx, attributed to the person whose write ended it', async () => {
    const tx = txWith([approval()], [ENDED]);
    expect(await supersedeOrphanedApprovalsTx(tx, ['f1'], operator)).toBe(1);
    // closed only from PENDING (atomic claim)
    expect(tx.cleaningStageApproval.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'a1', status: 'PENDING' }, data: expect.objectContaining({ status: 'SUPERSEDED' }) }),
    );
    expect(auditLog).toHaveBeenCalledTimes(1);
    const [entry, usedTx] = vi.mocked(auditLog).mock.calls[0];
    expect(usedTx).toBe(tx);
    expect(entry).toMatchObject({
      action: 'STAGE_APPROVAL_SUPERSEDED', targetType: 'cleaning_stage_approval', targetId: 'a1',
      userId: 'op1', userRole: 'OPERATOR', ipAddress: '10.0.0.9', sessionId: 's-op',
      beforeValue: { status: 'PENDING' },
      afterValue: { status: 'SUPERSEDED', stageKey: 'DRY_OUT', filterName: 'FLT-001', currentState: 'CLEANING_CYCLE_COMPLETED' },
    });
    expect(entry.reason).toMatch(/cleaning cycle this approval belongs to ended/);
    // Nobody signed this — it must not masquerade as a decision.
    expect(entry.signatureMeaning).toBeUndefined();
  });

  it('a filter rolled onto ANOTHER cycle, or with no filter_details row, counts as ended', async () => {
    const tx = txWith([approval({ id: 'a1', filterId: 'f1' }), approval({ id: 'a2', filterId: 'f2' })],
      [{ assetInstanceId: 'f1', currentLifecycleState: 'DRY_OUT', currentCycleId: 'c2' }]);
    expect(await supersedeOrphanedApprovalsTx(tx, ['f1', 'f2'], operator)).toBe(2);
  });

  it('a filter AWAY from the gate on the SAME cycle keeps its request PENDING (it can come back to the gate)', async () => {
    const tx = txWith([approval()], [{ assetInstanceId: 'f1', currentLifecycleState: 'STORAGE_IN', currentCycleId: 'c1' }]);
    expect(await supersedeOrphanedApprovalsTx(tx, ['f1'], operator)).toBe(0);
    expect(tx.cleaningStageApproval.updateMany).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('leaves an approval whose filter is still at the gate PENDING', async () => {
    const tx = txWith([approval()], [{ assetInstanceId: 'f1', currentLifecycleState: 'DRY_OUT', currentCycleId: 'c1' }]);
    expect(await supersedeOrphanedApprovalsTx(tx, ['f1'], operator)).toBe(0);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('is idempotent — a row decided or closed meanwhile writes no audit row', async () => {
    const tx = txWith([approval()], [ENDED], { count: 0 });
    expect(await supersedeOrphanedApprovalsTx(tx, ['f1'], operator)).toBe(0);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('costs one read when nothing is pending (the common case)', async () => {
    const tx = txWith([], []);
    expect(await supersedeOrphanedApprovalsTx(tx, ['f1'], operator)).toBe(0);
    expect(tx.filterDetails.findMany).not.toHaveBeenCalled();
  });

  it('isFilterAtGate (offered / decidable) and approvalCycleEnded (closed) answer different questions', () => {
    const row = { filterId: 'f1', stageKey: 'DRY_OUT', cycleId: 'c1' };
    expect(isFilterAtGate({ currentLifecycleState: 'DRY_OUT', currentCycleId: 'c1' }, row)).toBe(true);
    expect(isFilterAtGate({ currentLifecycleState: 'DRY_OUT', currentCycleId: 'c2' }, row)).toBe(false);
    expect(isFilterAtGate({ currentLifecycleState: 'STORAGE_IN', currentCycleId: 'c1' }, row)).toBe(false);
    expect(isFilterAtGate(null, row)).toBe(false);
    expect(approvalCycleEnded({ currentLifecycleState: 'STORAGE_IN', currentCycleId: 'c1' }, row)).toBe(false);
    expect(approvalCycleEnded({ currentLifecycleState: null, currentCycleId: null }, row)).toBe(true);
    expect(approvalCycleEnded({ currentLifecycleState: 'DRY_OUT', currentCycleId: 'c2' }, row)).toBe(true);
    expect(approvalCycleEnded(null, row)).toBe(true);
  });
});

describe('stageApprovalService approve/reject — stale guard', () => {
  beforeEach(() => vi.clearAllMocks());

  // A row that slipped through (stale between read and decide) still has to 409.
  it.each(['approve', 'reject'] as const)('%s 409s APPROVAL_STALE once the filter left the gate', async (action) => {
    vi.mocked(prisma.cleaningStageApproval.findUnique).mockResolvedValue(approval() as any);
    vi.mocked(prisma.filterDetails.findUnique).mockResolvedValue({
      currentLifecycleState: 'CLEANING_CYCLE_COMPLETED', currentCycleId: 'c1',
    } as any);

    await expect(stageApprovalService[action](ctx, 'a1', 'some remarks'))
      .rejects.toMatchObject({ statusCode: 409, code: 'APPROVAL_STALE' });
  });

  // 2026-12-02: the filter row is locked and re-checked FIRST in the decision's
  // transaction, before the approval row is claimed — a filter that moved after
  // the pre-check is refused with the same 409 and nothing is claimed.
  it.each(['approve', 'reject'] as const)('%s re-checks under the filter lock BEFORE claiming the approval', async (action) => {
    vi.mocked(prisma.cleaningStageApproval.findUnique).mockResolvedValue(approval() as any);
    vi.mocked(prisma.filterDetails.findUnique).mockResolvedValue({ currentLifecycleState: 'DRY_OUT', currentCycleId: 'c1' } as any);
    vi.mocked(prisma.cleaningCycle.findUnique).mockResolvedValue({ status: 'IN_PROGRESS' } as any);
    const calls: string[] = [];
    const tx = {
      $queryRaw: vi.fn(async () => { calls.push('lockFilter'); return [{ current_lifecycle_state: 'STORAGE_IN', current_cycle_id: 'c1' }]; }),
      cleaningStageApproval: { updateMany: vi.fn(async () => { calls.push('claim'); return { count: 1 }; }) },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (cb: any) => cb(tx));
    await expect(stageApprovalService[action](ctx, 'a1', 'some remarks'))
      .rejects.toMatchObject({ statusCode: 409, code: 'APPROVAL_STALE' });
    expect(calls).toEqual(['lockFilter']);
    expect(tx.cleaningStageApproval.updateMany).not.toHaveBeenCalled();
  });
});
