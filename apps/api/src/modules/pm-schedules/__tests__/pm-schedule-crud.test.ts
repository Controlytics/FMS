import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ───────────────────────────────────────────────────────────────────
vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    pmSchedule: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    deviation: { findMany: vi.fn(), updateMany: vi.fn() },
    pmExecution: { updateMany: vi.fn() },
    cleaningCycle: { updateMany: vi.fn() },
    // Wired in beforeEach: an interactive tx runs on this same mock.
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}));
vi.mock('../pm-shared.js', async (importOriginal) => ({
  checkPmEnabled: vi.fn(async () => {}),
  // The real reason rule (2026-12-01): a new version of the visits says why.
  requirePmReason: (await importOriginal<typeof import('../pm-shared.js')>()).requirePmReason,
}));
vi.mock('../../../lib/audit.js', () => ({ auditLog: vi.fn() }));
vi.mock('../pm-workflow.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../pm-workflow.js')>()),
  getPmWorkflowConfig: vi.fn(async () => ({ workflowEnabled: false, uploadRole: [], reviewRole: '', approvalRole: '' })),
}));

import { update } from '../pm-schedule-crud.js';
import { prisma } from '../../../lib/prisma.js';
import { auditLog } from '../../../lib/audit.js';

const P = prisma as any;
const ctx = { userId: 'tester', userSub: 'user-1', userRole: 'ADMIN', ipAddress: '::1', userAgent: 'vitest' } as any;

const EXISTING = { id: 'sched-1', entityId: 'ahu-1', year: 2026, version: 1, status: 'ACTIVE', entries: [] };
const VALID_ENTRIES = [{ month: 4, plannedDate: '2026-04-12', toleranceDays: 3 }];

beforeEach(() => {
  vi.clearAllMocks();
  P.pmSchedule.findUnique.mockResolvedValue(EXISTING);
  P.pmSchedule.update.mockResolvedValue({ ...EXISTING, status: 'ARCHIVED' });
  P.pmSchedule.updateMany.mockResolvedValue({ count: 1 });
  P.deviation.findMany.mockResolvedValue([]);
  P.deviation.updateMany.mockResolvedValue({ count: 0 });
  P.pmExecution.updateMany.mockResolvedValue({ count: 0 });
  P.cleaningCycle.updateMany.mockResolvedValue({ count: 0 });
  P.$queryRaw.mockResolvedValue([]);
  P.pmSchedule.create.mockResolvedValue({ id: 'sched-2', version: 2, entries: [] });
  // update() runs an interactive tx (audit 2026-09-24, C-F7); the array form is kept for anything else.
  P.$transaction.mockImplementation(async (arg: any) => (typeof arg === 'function' ? arg(P) : Promise.all(arg)));
});

describe('update — entry validation precedes any write', () => {
  // The archive is destructive and irreversible in-request: a throw after it
  // would leave the AHU/year with no ACTIVE schedule and silently halt PM tasks.
  it.each([
    ['an empty body', {}],
    ['an empty entries array', { entries: [] }],
    ['a non-array entries value', { entries: 'oops' }],
    ['a null entries value', { entries: null }],
  ])('rejects %s WITHOUT archiving the existing schedule', async (_label, body) => {
    await expect(update(ctx, 'sched-1', body)).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });

    expect(P.pmSchedule.update).not.toHaveBeenCalled();
    expect(P.pmSchedule.updateMany).not.toHaveBeenCalled();
    expect(P.pmSchedule.create).not.toHaveBeenCalled();
    expect(P.$transaction).not.toHaveBeenCalled();
  });

  it('validates before even reading the schedule (404 cannot mask a bad body)', async () => {
    await expect(update(ctx, 'sched-1', {})).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(P.pmSchedule.findUnique).not.toHaveBeenCalled();
  });

  it('still 404s for a missing schedule when the body is valid', async () => {
    P.pmSchedule.findUnique.mockResolvedValue(null);
    await expect(update(ctx, 'nope', { entries: VALID_ENTRIES })).rejects.toMatchObject({ statusCode: 404 });
    expect(P.pmSchedule.update).not.toHaveBeenCalled();
    expect(P.pmSchedule.updateMany).not.toHaveBeenCalled();
  });

  it('refuses an archived version (409 PM_SCHEDULE_NOT_ACTIVE) before any write', async () => {
    P.pmSchedule.findUnique.mockResolvedValue({ ...EXISTING, status: 'ARCHIVED' });
    await expect(update(ctx, 'sched-1', { entries: VALID_ENTRIES, reason: 'new version' }))
      .rejects.toMatchObject({ statusCode: 409, code: 'PM_SCHEDULE_NOT_ACTIVE' });
    expect(P.$transaction).not.toHaveBeenCalled();
  });

  it('refuses when the version was archived between the check and the write (lost race)', async () => {
    P.pmSchedule.updateMany.mockResolvedValue({ count: 0 });
    await expect(update(ctx, 'sched-1', { entries: VALID_ENTRIES, reason: 'new version' }))
      .rejects.toMatchObject({ statusCode: 409, code: 'PM_SCHEDULE_NOT_ACTIVE' });
    expect(P.pmSchedule.create).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });
});

describe('update — archive + recreate atomicity', () => {
  it('archives and recreates in a single transaction, bumping the version', async () => {
    const result = await update(ctx, 'sched-1', { entries: VALID_ENTRIES, reason: '  new version  ' });

    expect(P.$transaction).toHaveBeenCalledTimes(1);
    expect(typeof P.$transaction.mock.calls[0][0]).toBe('function');
    // Archived only from ACTIVE (2026-12-10), and the visits re-read under a row lock.
    expect(P.pmSchedule.updateMany).toHaveBeenCalledWith({ where: { id: 'sched-1', status: 'ACTIVE' }, data: { status: 'ARCHIVED' } });
    expect(P.$queryRaw).toHaveBeenCalledTimes(1);
    expect(P.pmSchedule.create.mock.calls[0][0].data).toMatchObject({ version: 2, status: 'ACTIVE' });
    expect(result).toMatchObject({ id: 'sched-2' });
    // The typed reason, trimmed, is the UPDATED audit row's reason (2026-12-01).
    // Inside the archive + recreate transaction (2026-12-03).
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'UPDATED', reason: 'new version' }), P);
  });

  it('derives the tolerance window from plannedDate ± toleranceDays', async () => {
    await update(ctx, 'sched-1', { entries: [{ month: 4, plannedDate: '2026-04-12', toleranceDays: 2 }], reason: 'new version' });

    const [entry] = P.pmSchedule.create.mock.calls[0][0].data.entries.create;
    expect(entry.windowStart.toISOString()).toBe('2026-04-10T00:00:00.000Z');
    expect(entry.windowEnd.toISOString()).toBe('2026-04-14T00:00:00.000Z');
    // A new date is a new submission (2026-12-10): workflow OFF, not a Super Admin → PENDING with its submitter.
    expect(entry).toMatchObject({ approvalStatus: 'PENDING', submittedBy: 'user-1', submittedByName: 'tester' });
  });

  it('does not audit when the transaction fails', async () => {
    P.$transaction.mockRejectedValue(new Error('serialization failure'));
    await expect(update(ctx, 'sched-1', { entries: VALID_ENTRIES, reason: 'new version' })).rejects.toThrow('serialization failure');
    expect(auditLog).not.toHaveBeenCalled();
  });
});
