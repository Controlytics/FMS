/**
 * Remarks plan (operator 2026-12-01): the approver's typed remarks are the
 * STAGE_APPROVAL_APPROVED / _REJECTED audit row's `reason` (trimmed), as well as
 * afterValue.remarks and the approval's decisionRemarks. The audit detail view
 * shows `reason` to every role; afterValue-only remarks were visible to
 * SUPER_ADMIN alone. A rejection's notification quotes the remarks, clipped to
 * the notifications.message column (varchar 1000) so a long reason never loses it.
 *
 * The cycle machinery is mocked: these cases are about what the decision writes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const tx = {
  // The decision locks the filter row first and re-checks the gate (2026-12-02): still at it here.
  $queryRaw: vi.fn(async () => [{ current_lifecycle_state: 'WASH_OUT', current_cycle_id: 'c1' }]),
  cleaningStageApproval: { updateMany: vi.fn(), findUniqueOrThrow: vi.fn() },
  filterEvent: { create: vi.fn() },
  filterDetails: { update: vi.fn() },
  cleaningCycle: { update: vi.fn() },
};
vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    cleaningStageApproval: { findUnique: vi.fn() },
    filterDetails: { findUnique: vi.fn() },
    cleaningCycle: { findUnique: vi.fn() },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  },
}));
vi.mock('../../../lib/audit.js', () => ({ auditLog: vi.fn() }));
// The AHU ON/OFF gate (2026-12-01) is covered by ahu-running-gate.e2e.test.ts; here every AHU is OFF.
vi.mock('../../ahu-state/ahu-running-gate.js', () => ({
  assertAhusNotRunning: vi.fn(async () => ({ running: [], exempt: false })),
  assertAhuNotRunningTx: vi.fn(async () => ({ running: [], exempt: false })),
  findRunningAhus: vi.fn(async () => []),
}));
vi.mock('../../notifications/notification.service.js', () => ({ createNotification: vi.fn(async () => ({})) }));
vi.mock('../../filter-operations/stage-interlock.js', () => ({ prettyStage: (s: string) => s, roleDisplayName: async (r: string) => r }));
vi.mock('../../filter-operations/helpers.js', () => ({ computeChecksum: () => 'checksum', activeChecklistIdsAfterStage: async () => [] }));
vi.mock('../../filter-operations/cycle-write/locking.js', () => ({ lockAndVerifyFilterState: vi.fn() }));
vi.mock('../../filter-operations/cycle-write/complete-cycle.js', () => ({ completeCycleTx: vi.fn() }));
vi.mock('../../filter-operations/cycle-write/stage-entry.js', () => ({ readFilterSetChoice: () => undefined }));
vi.mock('../../filter-operations/ahu-completion-gate.js', () => ({ assertAhuInterlockSatisfied: vi.fn() }));
// Not the final stage: the approval does not complete the cycle.
vi.mock('../../filter-operations/local-context.js', () => ({ loadLocalContext: vi.fn(async () => ({ ctx: {}, cp: null, rawCycle: null })) }));
vi.mock('../stage-details.js', () => ({ collectStageDetails: vi.fn(async () => new Map()) }));

import { stageApprovalService } from '../service.js';
import { prisma } from '../../../lib/prisma.js';
import { auditLog } from '../../../lib/audit.js';
import { createNotification } from '../../notifications/notification.service.js';

const pending = {
  id: 'a1', cycleId: 'c1', filterId: 'f1', stageKey: 'WASH_OUT', status: 'PENDING',
  approverRole: 'QA', rejectToStateKey: 'WASH_IN', attemptSeq: 1, detailsSnapshot: { filterName: 'F-01' },
  requestedBy: 'sub-performer', requestedByName: 'performer', requestedAt: new Date(),
};
const ctx = { userId: 'qa1', userRole: 'QA', userSub: 'sub-qa', ipAddress: '127.0.0.1', userAgent: 't', sessionId: 's' } as any;
const auditRow = (action: string) => vi.mocked(auditLog).mock.calls.map((c) => c[0] as any).find((r) => r.action === action);

describe('stage-approval decisions: the remarks are the audit reason', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.cleaningStageApproval.findUnique).mockResolvedValue(pending as any);
    vi.mocked(prisma.filterDetails.findUnique).mockResolvedValue({ currentLifecycleState: 'WASH_OUT', currentCycleId: 'c1' } as any);
    vi.mocked(prisma.cleaningCycle.findUnique).mockResolvedValue({ status: 'IN_PROGRESS' } as any);
    tx.cleaningStageApproval.updateMany.mockResolvedValue({ count: 1 });
    tx.cleaningStageApproval.findUniqueOrThrow.mockResolvedValue({ ...pending, status: 'APPROVED' });
  });

  it('approve: the trimmed remarks are the reason, the afterValue copy and the decisionRemarks', async () => {
    await stageApprovalService.approve(ctx, 'a1', '  readings checked  ');
    const row = auditRow('STAGE_APPROVAL_APPROVED');
    expect(row.reason).toBe('readings checked');
    expect(row.afterValue).toMatchObject({ remarks: 'readings checked', filterName: 'F-01' });
    expect(tx.cleaningStageApproval.updateMany.mock.calls[0][0].data.decisionRemarks).toBe('readings checked');
  });

  it('reject: the trimmed remarks are the reason; a blank or short one writes nothing', async () => {
    await stageApprovalService.reject(ctx, 'a1', ' water pressure low ');
    const row = auditRow('STAGE_APPROVAL_REJECTED');
    expect(row.reason).toBe('water pressure low');
    expect(row.afterValue).toMatchObject({ remarks: 'water pressure low' });

    vi.clearAllMocks();
    for (const bad of [undefined, '', '   ', ' ab ']) {
      await expect(stageApprovalService.reject(ctx, 'a1', bad)).rejects.toMatchObject({ statusCode: 400, code: 'REMARKS_REQUIRED' });
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('a long rejection reason is recorded whole, and the operator still gets the notification (clipped to 1000)', async () => {
    const long = `re-clean ${'z'.repeat(1500)}`;
    await stageApprovalService.reject(ctx, 'a1', long);
    expect(auditRow('STAGE_APPROVAL_REJECTED').reason).toBe(long);
    const note = vi.mocked(createNotification).mock.calls[0][0];
    expect(note.message.length).toBe(1000);
    expect(note.message.endsWith('…')).toBe(true);
  });
});
