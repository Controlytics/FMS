import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * "Test the overwrite and QNN" (2026-07-16).
 *
 * Overwriting a PM schedule routes through `editApprovedEntry`. Since 2026-12-07 (DECISIONS #58, setting
 * approved-record-edit, default REAPPROVE) the visit takes the new date and goes back to review
 * (PENDING_REVIEW when the workflow is on), flagged edited_after_approval, and a QNN is raised. Before
 * that the new date was staged as a pending change and the old one stayed in force. The QNN's
 * notification must reach the REVIEW role — the fix this run made in
 * generateQnn (EDIT/RESUBMIT were previously unrouted).
 *
 * prisma + the leaf I/O (createNotification, format-datetime, audit) are mocked;
 * editApprovedEntry, getPmWorkflowConfig and generateQnn run for real, so this
 * exercises the whole overwrite→QNN chain against mocked storage.
 */
const { mockPrisma } = vi.hoisted(() => {
  const m: any = {
    systemConfig: { findUnique: vi.fn() },
    // findMany backs the 2026-08-27 separation guard, which reads the entry's
    // siblings before allowing a date change.
    pmScheduleEntry: { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    // 2026-12-07: "work done" check of an approved visit's edit.
    pmExecution: { count: vi.fn(async () => 0) },
    qualityNotification: { create: vi.fn() },
    assetInstance: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  };
  // The change and its audit row commit in one interactive transaction
  // (2026-12-03); here the transaction client is the same mock.
  m.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(m));
  return { mockPrisma: m };
});
vi.mock('../../../lib/prisma.js', () => ({ prisma: mockPrisma }));
vi.mock('../pm-shared.js', async (importOriginal) => ({
  checkPmEnabled: vi.fn(async () => {}),
  // The real reason rule (2026-12-01): an edit of an approved visit says why.
  requirePmReason: (await importOriginal<typeof import('../pm-shared.js')>()).requirePmReason,
  pmVisitMonth: (await importOriginal<typeof import('../pm-shared.js')>()).pmVisitMonth,
  // 2026-12-07: no filter of the visit has been PM-cleaned for it (the edit is allowed).
  settlePmVisits: vi.fn(async () => new Map()),
  resolvePmReasonKeys: vi.fn(async () => null),
}));
vi.mock('../../../lib/audit.js', () => ({ auditLog: vi.fn(async () => {}) }));
vi.mock('../../../lib/format-datetime.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/format-datetime.js')>()),
  formatConfiguredDateTime: vi.fn(async () => '16 Jul 2026, 18:00'),
  // QNN messages name their dates (qnn-message.ts): a DATE's own day in the
  // configured format (lib/format-date-column.ts, 2026-12-02), here dd/mm/yyyy.
  // The configured zone is WEST of UTC on purpose: the day must not move.
  getDatetimeConfig: vi.fn(async () => ({ dateFormat: 'DD/MM/YYYY', timeFormat: '12-hour', timezone: 'America/New_York' })),
}));
vi.mock('../../notifications/notification.service.js', () => ({ createNotification: vi.fn(async () => ({})) }));

import { editApprovedEntry } from '../pm-approval.js';
import { generateQnn } from '../pm-workflow.js';
import { createNotification } from '../../notifications/notification.service.js';

const P = mockPrisma as any;
const CN = createNotification as any;
const ctx = { userId: 'supervisor1', userSub: 'sub-1', userRole: 'SUPERVISOR', ipAddress: '::1', userAgent: 'vitest' } as any;

// Workflow ON, reviewer MANAGER, approver QA — mirrors the live config.
const WF_CONFIG = { configValue: { workflowEnabled: true, uploadRole: 'SUPERVISOR', reviewRole: 'MANAGER', approvalRole: 'QA' } };

const APPROVED_ENTRY = {
  id: 'entry-1', month: 3, plannedDate: new Date('2026-03-15'), toleranceDays: 5,
  approvalStatus: 'APPROVED', scheduleId: 'sched-1', schedule: { id: 'sched-1', entityId: 'ahu-1' },
};

beforeEach(() => {
  vi.clearAllMocks();
  P.systemConfig.findUnique.mockResolvedValue(WF_CONFIG);
  P.pmScheduleEntry.findUnique.mockResolvedValue(APPROVED_ENTRY);
  // No siblings: this entry is the only visit on its schedule, so the separation
  // guard has nothing to compare against and must let the edit through.
  P.pmScheduleEntry.findMany.mockResolvedValue([]);
  P.pmScheduleEntry.update.mockImplementation(async ({ data }: any) => ({ ...APPROVED_ENTRY, ...data }));
  P.qualityNotification.create.mockResolvedValue({});
  P.assetInstance.findMany.mockResolvedValue([{ id: 'ahu-1', name: 'AHU-01' }]);
  P.$queryRaw.mockResolvedValue([{ seq: 42n }]);
});

describe('overwrite = editApprovedEntry (back to review + QNN)', () => {
  it('moves the visit to the new date and sends it back to PENDING_REVIEW, flagged (REAPPROVE)', async () => {
    await editApprovedEntry(ctx, 'entry-1', { reason: 'shutdown moved', plannedDate: '2026-07-20', toleranceDays: 3 });

    expect(P.pmScheduleEntry.update).toHaveBeenCalledTimes(1);
    const data = P.pmScheduleEntry.update.mock.calls[0][0].data;
    // The visit itself takes the new date; nothing is staged; it is out of force until approved again.
    expect(data.plannedDate).toBeInstanceOf(Date);
    expect(data.plannedDate.toISOString().slice(0, 10)).toBe('2026-07-20');
    expect(data.toleranceDays).toBe(3);
    expect(data.pendingPlannedDate).toBeNull();
    expect(data.approvalStatus).toBe('PENDING_REVIEW');
    expect(data.editedAfterApproval).toBe(true);
    expect(data.approvedBy).toBeNull();
  });

  it('raises a QNN (action EDIT) for the entry', async () => {
    await editApprovedEntry(ctx, 'entry-1', { reason: 'shutdown moved', plannedDate: '2026-07-20' });

    expect(P.qualityNotification.create).toHaveBeenCalledTimes(1);
    const qnn = P.qualityNotification.create.mock.calls[0][0].data;
    expect(qnn.action).toBe('EDIT');
    expect(qnn.pmScheduleEntryId).toBe('entry-1');
    expect(qnn.scheduleId).toBe('sched-1');
  });

  it('routes the QNN notification to the REVIEW role (MANAGER)', async () => {
    await editApprovedEntry(ctx, 'entry-1', { reason: 'shutdown moved', plannedDate: '2026-07-20' });

    expect(CN).toHaveBeenCalledTimes(1);
    const note = CN.mock.calls[0][0];
    expect(note.type).toBe('PM_SCHEDULE_QNN');
    expect(note.forRole).toBe('MANAGER'); // the fix — EDIT was previously unrouted
  });

  it('refuses to overwrite an entry that is not yet approved', async () => {
    P.pmScheduleEntry.findUnique.mockResolvedValue({ ...APPROVED_ENTRY, approvalStatus: 'PENDING_REVIEW' });

    await expect(editApprovedEntry(ctx, 'entry-1', { reason: 'shutdown moved', plannedDate: '2026-07-20' }))
      .rejects.toMatchObject({ statusCode: 400, code: 'INVALID_STATUS' });
    expect(P.pmScheduleEntry.update).not.toHaveBeenCalled();
    expect(P.qualityNotification.create).not.toHaveBeenCalled();
  });
});

describe('generateQnn — QNN role routing matrix', () => {
  const qnnFor = async (action: any) => {
    await generateQnn(action, { pmScheduleEntryId: 'e', scheduleId: 's', ahuName: 'AHU-01' }, ctx);
    return CN.mock.calls[0][0].forRole;
  };

  it('routes EDIT (overwrite) to the review role', async () => {
    expect(await qnnFor('EDIT')).toBe('MANAGER');
  });
  it('routes RESUBMIT to the review role', async () => {
    expect(await qnnFor('RESUBMIT')).toBe('MANAGER');
  });
  it('routes UPLOAD to the review role (unchanged)', async () => {
    expect(await qnnFor('UPLOAD')).toBe('MANAGER');
  });
  it('routes REVIEW to the approval role (unchanged)', async () => {
    expect(await qnnFor('REVIEW')).toBe('QA');
  });
  it('leaves APPROVE unrouted (unchanged)', async () => {
    expect(await qnnFor('APPROVE')).toBeUndefined();
  });

  it('always records the QualityNotification row regardless of routing', async () => {
    await generateQnn('APPROVE', { pmScheduleEntryId: 'e', scheduleId: 's' }, ctx);
    expect(P.qualityNotification.create).toHaveBeenCalledTimes(1);
    expect(P.qualityNotification.create.mock.calls[0][0].data.action).toBe('APPROVE');
  });
});
