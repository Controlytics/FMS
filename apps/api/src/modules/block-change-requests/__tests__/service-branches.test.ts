import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * block-change.service branches the real-database suite
 * (e2e/block-change-requests.test.ts) cannot reach without rewriting the shared
 * `block-change-approval.mode` (start-cycle reads it) or breaking the
 * notification store: the three cross-block modes, list defaults, and the rule
 * that a failed notification never undoes or fails the request / decision.
 */

const { mockPrisma, notify } = vi.hoisted(() => {
  const m: any = {
    systemConfig: { findUnique: vi.fn() },
    blockChangeRequest: { findFirst: vi.fn(), create: vi.fn(), findMany: vi.fn(), count: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), groupBy: vi.fn().mockResolvedValue([]) },
    $queryRaw: vi.fn().mockResolvedValue([]),
  };
  m.$transaction = vi.fn(async (fn: (tx: any) => unknown) => fn(m));
  return { mockPrisma: m, notify: vi.fn() };
});
vi.mock('../../../lib/prisma.js', () => ({ prisma: mockPrisma }));
vi.mock('../../../lib/audit.js', () => ({ auditLog: vi.fn().mockResolvedValue('audit-id') }));
vi.mock('../../notifications/notification.service.js', () => ({ createNotification: (...a: unknown[]) => notify(...a) }));

import { blockChangeService } from '../block-change.service.js';
import { auditLog } from '../../../lib/audit.js';

const ctx: any = { userId: 'approver', userSub: 'sub-approver', userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1' };
const cfg = (configValue: unknown) => mockPrisma.systemConfig.findUnique.mockResolvedValue(configValue === undefined ? null : { configValue });

beforeEach(() => {
  vi.clearAllMocks();
  notify.mockReset();
});

describe('getMode', () => {
  it.each([
    [{ mode: 'NONE' }, 'NONE'],
    [{ mode: 'APPROVAL' }, 'APPROVAL'],
    [{ mode: 'CONFIRM' }, 'CONFIRM'],
    [{ mode: 'SOMETHING_ELSE' }, 'CONFIRM'],
    [{}, 'CONFIRM'],
    [undefined, 'CONFIRM'],
  ])('config %j -> %s', async (value, expected) => {
    cfg(value);
    expect(await blockChangeService.getMode()).toBe(expected);
  });
});

describe('getAutoExpireHours', () => {
  it('accepts a numeric string and rejects negatives', async () => {
    cfg({ autoExpireHours: '12' });
    expect(await blockChangeService.getAutoExpireHours()).toBe(12);
    cfg({ autoExpireHours: -5 });
    expect(await blockChangeService.getAutoExpireHours()).toBe(0);
  });
});

describe('a failed notification never fails the write', () => {
  // The reason is required (2026-12-01).
  const data = { filterId: 'f', filterName: 'F', fromBlockId: 'b1', fromBlockName: 'B1', toBlockId: 'b2', toBlockName: 'B2', reason: 'home bay closed' };

  it('create(): the request and its audit row stand when notifying approvers throws', async () => {
    mockPrisma.blockChangeRequest.findFirst.mockResolvedValue(null);
    mockPrisma.blockChangeRequest.create.mockResolvedValue({ id: 'req-1', ...data, status: 'PENDING' });
    cfg({ approvalRole: 'QA' });
    notify.mockRejectedValue(new Error('notification store down'));
    const r = await blockChangeService.create(ctx, data);
    expect(r).toMatchObject({ id: 'req-1', status: 'PENDING' });
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'BLOCK_CHANGE_REQUESTED', targetId: 'req-1', reason: 'home bay closed' }), mockPrisma);
    // 2026-12-04 (notifyAfterCommit): each notice is tried three times and a failed
    // one no longer skips the next, so the approver role AND Super Admin are tried.
    expect(notify).toHaveBeenCalledTimes(6);
    expect(notify.mock.calls.map((c) => (c[0] as { forRole?: string }).forRole)).toEqual(['QA', 'QA', 'QA', 'SUPER_ADMIN', 'SUPER_ADMIN', 'SUPER_ADMIN']);
  });

  it('process(): the decision and its audit row stand when notifying the requester throws', async () => {
    mockPrisma.blockChangeRequest.findUnique
      .mockResolvedValueOnce({ id: 'req-2', status: 'PENDING', requestedBy: 'someone-else', requestedByName: 'op', filterName: 'F', toBlockName: 'B2' })
      .mockResolvedValueOnce({ id: 'req-2', status: 'REJECTED' });
    mockPrisma.blockChangeRequest.updateMany.mockResolvedValue({ count: 1 });
    notify.mockRejectedValue(new Error('notification store down'));
    // Decision remarks are required (>= 3, 2026-12-01).
    const r = await blockChangeService.process(ctx, 'req-2', 'reject', 'not needed');
    expect(r).toMatchObject({ status: 'REJECTED' });
    // Written through the decision's own transaction (2026-12-03).
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'BLOCK_CHANGE_REJECTED', afterValue: { status: 'REJECTED', comment: 'not needed' }, reason: 'not needed' }), mockPrisma);
  });
});

describe('process(): separation of duties fails closed (AZ-09, 2026-12-15)', () => {
  it('a caller with no id is refused before anything is written, approve and reject alike', async () => {
    for (const action of ['approve', 'reject'] as const) {
      mockPrisma.blockChangeRequest.findUnique.mockResolvedValueOnce({ id: 'req-3', status: 'PENDING', requestedBy: 'someone-else' });
      await expect(blockChangeService.process({ ...ctx, userSub: undefined }, 'req-3', action, 'decision remarks'))
        .rejects.toMatchObject({ statusCode: 403, code: 'SELF_APPROVAL_FORBIDDEN' });
    }
    expect(mockPrisma.blockChangeRequest.updateMany).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('the requester still cannot decide their own request', async () => {
    mockPrisma.blockChangeRequest.findUnique.mockResolvedValueOnce({ id: 'req-4', status: 'PENDING', requestedBy: ctx.userSub });
    await expect(blockChangeService.process(ctx, 'req-4', 'approve', 'decision remarks'))
      .rejects.toMatchObject({ statusCode: 403, code: 'SELF_APPROVAL_FORBIDDEN' });
  });
});

describe('list defaults', () => {
  it('page 1, 20 per page, no filters when called with nothing', async () => {
    mockPrisma.blockChangeRequest.findMany.mockResolvedValue([]);
    mockPrisma.blockChangeRequest.count.mockResolvedValue(41);
    mockPrisma.blockChangeRequest.groupBy.mockResolvedValueOnce([{ status: 'PENDING', _count: { _all: 40 } }, { status: 'EXPIRED', _count: { _all: 1 } }]);
    const r = await blockChangeService.list(ctx, {});
    expect(r).toEqual({
      data: [], total: 41, page: 1, limit: 20, totalPages: 3,
      statusCounts: { PENDING: 40, APPROVED: 0, REJECTED: 0, EXPIRED: 1, ALL: 41 },
    });
    expect(mockPrisma.blockChangeRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {}, skip: 0, take: 20 }));
    expect(mockPrisma.blockChangeRequest.groupBy).toHaveBeenCalledWith({ by: ['status'], where: {}, _count: { _all: true } });
  });

  // F-21 (2026-12-02): the counts share the list's scope but never its status tab.
  it('mine + range + search narrow rows AND counts; the status tab narrows the rows only', async () => {
    mockPrisma.blockChangeRequest.findMany.mockResolvedValue([]);
    mockPrisma.blockChangeRequest.count.mockResolvedValue(0);
    await blockChangeService.list(ctx, { mine: true, status: 'APPROVED', from: '2026-11-01', to: '2026-11-30', search: 'pend' });
    const where = mockPrisma.blockChangeRequest.findMany.mock.calls[0][0].where;
    const scopeWhere = mockPrisma.blockChangeRequest.groupBy.mock.calls[0][0].where;
    expect(where.AND).toHaveLength(4);
    expect(where.AND[3]).toEqual({ status: 'APPROVED' });
    expect(scopeWhere.AND).toEqual(where.AND.slice(0, 3));
    expect(where.AND[0]).toEqual({ requestedBy: 'sub-approver' });
    // a bare day is the local day at both ends
    expect(where.AND[1].createdAt.gte).toEqual(new Date('2026-11-01T00:00:00.000'));
    expect(where.AND[1].createdAt.lte).toEqual(new Date('2026-11-30T23:59:59.999'));
    // "pend" matches the PENDING status by name as well as the text columns
    expect(where.AND[2].OR).toEqual([
      { filterName: { contains: 'pend', mode: 'insensitive' } },
      { fromBlockName: { contains: 'pend', mode: 'insensitive' } },
      { toBlockName: { contains: 'pend', mode: 'insensitive' } },
      { requestedByName: { contains: 'pend', mode: 'insensitive' } },
      { status: { in: ['PENDING'] } },
    ]);
  });

  it('a search that names no status searches the text columns only; an unreadable date is a 400', async () => {
    mockPrisma.blockChangeRequest.findMany.mockResolvedValue([]);
    mockPrisma.blockChangeRequest.count.mockResolvedValue(0);
    await blockChangeService.list(ctx, { search: '  Block A ' });
    const or = mockPrisma.blockChangeRequest.findMany.mock.calls[0][0].where.AND[0].OR;
    expect(or).toHaveLength(4);
    expect(or[0]).toEqual({ filterName: { contains: 'Block A', mode: 'insensitive' } });
    await expect(blockChangeService.list(ctx, { from: 'yesterday' })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_DATE' });
  });
});
