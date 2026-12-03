/**
 * No admin-request write commits without its audit row (2026-12-03, the
 * audit-in-transaction sweep; same class as users/user-change-audit-atomic).
 *
 *  - create (the PUBLIC submit) stored the request and THEN wrote
 *    ADMIN_REQUEST_SUBMITTED on its own;
 *  - process(…, 'reject') committed the REJECTED claim and THEN wrote
 *    ADMIN_REQUEST_REJECTED on its own.
 * A failed audit write left a stored request / a rejection with no §11 record.
 * Each now writes the row through the change's own transaction; the admins'
 * notification is still written after the commit.
 *
 * NOT covered (not changed): process(…, 'approve'). Its claim must commit before
 * executeApproval runs, and each action is a userService write with its own
 * audited transaction, so the decision row is still written after the action.
 *
 * Against the real database: the audit write is made to fail (every other call
 * goes to the real auditLog, chain lock included) and nothing may change; with the
 * audit working, the same call commits with exactly one audit row.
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

import { prisma } from '../../../lib/prisma.js';
import { runSuffix, createUser, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';
import { adminRequestService } from '../admin-request.service.js';

const SUF = runSuffix();
const requestIds: string[] = [];
const userIds: string[] = [];
let ctx: { userId: string; userSub: string; userRole: string; ipAddress: string; userAgent: string; sessionId: string };

const submit = (requesterName: string) => adminRequestService.create({
  requestType: 'ENABLE_ACCOUNT',
  requesterName,
  requestData: { username: `arat_nobody_${SUF}`.toLowerCase() },
  remarks: 'Please enable my account',
});
const notificationsFor = (requestId: string) =>
  prisma.notification.count({ where: { type: 'USER_CREATION_REQUEST_SUBMITTED', metadata: { path: ['requestId'], equals: requestId } } });

beforeAll(async () => {
  const username = `arat_sa_${SUF}`.toLowerCase();
  const id = await createUser(username, 'SUPER_ADMIN', 'AratAdmin@2026x');
  userIds.push(id);
  ctx = { userId: username, userSub: id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'arat' };
});
afterEach(() => { failOn.clear(); });
afterAll(async () => {
  await cleanupAll([
    ['notifications', async () => { for (const id of requestIds) await prisma.notification.deleteMany({ where: { metadata: { path: ['requestId'], equals: id } } }); }],
    ['requests', () => prisma.adminRequest.deleteMany({ where: { id: { in: requestIds } } })],
    ['users', () => deleteUsers(userIds)],
  ]);
});

describe('admin-request writes and their audit rows commit together', () => {
  it('submit: no stored request (and no admin notification) without ADMIN_REQUEST_SUBMITTED', async () => {
    const requesterName = `Arat Requester ${SUF}`;
    failOn.add('ADMIN_REQUEST_SUBMITTED');
    await expect(submit(requesterName)).rejects.toThrow('simulated: the ADMIN_REQUEST_SUBMITTED audit write failed');
    failOn.clear();
    expect(await prisma.adminRequest.count({ where: { requesterName } })).toBe(0);

    const r = await submit(requesterName);
    requestIds.push(r.id);
    expect(await prisma.adminRequest.count({ where: { requesterName } })).toBe(1);
    expect(await prisma.auditTrail.count({ where: { action: 'ADMIN_REQUEST_SUBMITTED', targetId: r.id } })).toBe(1);
    expect(await notificationsFor(r.id)).toBe(1);
  });

  it('reject: the request stays PENDING when ADMIN_REQUEST_REJECTED fails', async () => {
    const r = await submit(`Arat Reject ${SUF}`);
    requestIds.push(r.id);
    const before = await prisma.adminRequest.findUniqueOrThrow({ where: { id: r.id } });

    failOn.add('ADMIN_REQUEST_REJECTED');
    await expect(adminRequestService.process(r.id, 'reject', 'Not needed any more', ctx))
      .rejects.toThrow('simulated: the ADMIN_REQUEST_REJECTED audit write failed');
    failOn.clear();
    expect(await prisma.adminRequest.findUniqueOrThrow({ where: { id: r.id } })).toEqual(before);
    expect(await prisma.auditTrail.count({ where: { action: 'ADMIN_REQUEST_REJECTED', targetId: r.id } })).toBe(0);

    const out = await adminRequestService.process(r.id, 'reject', 'Not needed any more', ctx);
    expect(out).toMatchObject({ id: r.id, status: 'REJECTED', processedBy: ctx.userId, adminRemarks: 'Not needed any more' });
    expect(await prisma.auditTrail.count({ where: { action: 'ADMIN_REQUEST_REJECTED', targetId: r.id } })).toBe(1);
  });

  it('reject: a request already decided is refused with the same message, no audit row', async () => {
    const r = await submit(`Arat Twice ${SUF}`);
    requestIds.push(r.id);
    await adminRequestService.process(r.id, 'reject', 'First decision', ctx);
    await expect(adminRequestService.process(r.id, 'reject', 'Second decision', ctx)).rejects.toThrow('Request has already been processed');
    expect(await prisma.auditTrail.count({ where: { action: 'ADMIN_REQUEST_REJECTED', targetId: r.id } })).toBe(1);
  });
});
