/**
 * A block-change decision never commits without its audit row (2026-12-03, same
 * class as users/__tests__/user-change-audit-atomic.e2e.test.ts).
 *
 * Approve / reject claimed the PENDING request and THEN wrote the audit row on
 * its own: an audit write that failed left a decided request — an approval the
 * cleaning gate honours — with no §11 record. The claim and the row now commit
 * in one transaction; the requester's notification follows the commit.
 *
 * Against the real database: the audit write is made to fail (the audit module
 * is wrapped — every other call goes to the real auditLog), and the request must
 * still be PENDING with no audit row and no notification; with the audit
 * working, the same call commits with exactly one audit row.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';

const { failOn } = vi.hoisted(() => ({ failOn: new Set<string>() }));
vi.mock('../../../lib/audit.js', async (orig) => {
  const real = await orig<typeof import('../../../lib/audit.js')>();
  return {
    ...real,
    auditLog: (entry: Parameters<typeof real.auditLog>[0], tx?: Parameters<typeof real.auditLog>[1]) =>
      failOn.has(entry.action) ? Promise.reject(new Error(`simulated: the ${entry.action} audit write failed`)) : real.auditLog(entry, tx),
  };
});

import { randomUUID } from 'node:crypto';
import { prisma } from '../../../lib/prisma.js';
import type { RequestContext } from '../../../types/context.js';
import { blockChangeService } from '../block-change.service.js';
import { cleanupAll, createUser, deleteUsers, runSuffix } from '../../../e2e/support/owned-fixtures.js';

const S = runSuffix();
const APPROVER = `bcaap${S}`.toLowerCase();
const REQUESTER = `bcarq${S}`.toLowerCase();
const ids: Record<string, string> = {};
const requestIds: string[] = [];
let ctx: RequestContext;

async function pendingRequest() {
  const r = await prisma.blockChangeRequest.create({
    data: {
      filterId: randomUUID(), filterName: `bca${S}-F`, fromBlockId: randomUUID(), fromBlockName: 'Block A',
      toBlockId: randomUUID(), toBlockName: 'Block B', reason: 'home bay closed',
      requestedBy: ids.rq, requestedByName: REQUESTER,
    },
  });
  requestIds.push(r.id);
  return r.id;
}

const snapshot = async (id: string) => ({
  request: await prisma.blockChangeRequest.findUniqueOrThrow({ where: { id } }),
  audit: await prisma.auditTrail.count({ where: { targetId: id } }),
  notifications: await prisma.notification.count({ where: { metadata: { path: ['requestId'], equals: id } } }),
});

beforeAll(async () => {
  ids.ap = await createUser(APPROVER, 'SUPER_ADMIN', 'BcaAudit@2026!x');
  ids.rq = await createUser(REQUESTER, 'SUPER_ADMIN', 'BcaAudit@2026!x');
  ctx = { userId: APPROVER, userSub: ids.ap, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'bca-suite' };
}, 60_000);

afterEach(() => { failOn.clear(); });

afterAll(async () => {
  await cleanupAll([
    ['notifications', () => prisma.notification.deleteMany({ where: { createdBy: APPROVER } })],
    ['requests', () => prisma.blockChangeRequest.deleteMany({ where: { id: { in: requestIds } } })],
    ['users', () => deleteUsers(Object.values(ids))],
  ]);
}, 60_000);

describe('a block-change decision and its audit row commit together', () => {
  it.each([
    ['approve', 'BLOCK_CHANGE_APPROVED', 'APPROVED'],
    ['reject', 'BLOCK_CHANGE_REJECTED', 'REJECTED'],
  ] as const)('%s', async (action, auditAction, status) => {
    const id = await pendingRequest();
    const before = await snapshot(id);
    failOn.add(auditAction);
    await expect(blockChangeService.process(ctx, id, action, 'decision remarks')).rejects.toThrow(`simulated: the ${auditAction} audit write failed`);
    failOn.clear();
    expect(await snapshot(id)).toEqual(before);
    expect(before.request.status).toBe('PENDING');

    const updated = await blockChangeService.process(ctx, id, action, 'decision remarks');
    expect(updated).toMatchObject({ status, processedBy: ids.ap, processedComment: 'decision remarks' });
    expect(await prisma.auditTrail.count({ where: { action: auditAction, targetId: id } })).toBe(1);
    expect((await snapshot(id)).notifications).toBe(1);
  });
});
