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
 * 2026-12-04: process(…, 'approve') too. The claim, the account change with its
 * own audit row and ADMIN_REQUEST_APPROVED are ONE transaction; ending sessions,
 * the auth cache and notices follow the commit. Before, the claim committed
 * first, a failed action was handed back by a second write, and a failed
 * decision row left the account changed and the request APPROVED with no record
 * of who approved it.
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

import { randomUUID } from 'node:crypto';
import { prisma } from '../../../lib/prisma.js';
import { verifyPassword } from '../../../lib/password.js';
import { runSuffix, createUser, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';
import { validUserId } from '../../users/__tests__/support/cva-fixtures.js';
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

describe('approve: the claim, the account change and both audit rows are ONE transaction (2026-12-04)', () => {
  const approve = (id: string) => adminRequestService.process(id, 'approve', 'Approved after checking', ctx);
  const request = async (requestType: string, requestData: Record<string, unknown>, requesterEmployeeId?: string) => {
    const r = await adminRequestService.create({
      requestType, requesterName: `Arat ${requestType} ${SUF}`, requesterEmployeeId, requestData, remarks: 'Please process this',
    });
    requestIds.push(r.id);
    return r.id;
  };
  const rows = (action: string, targetId: string) => prisma.auditTrail.count({ where: { action, targetId } });
  const newOperator = async (tag: string) => {
    const username = `arat_${tag}_${SUF}`.toLowerCase();
    const id = await createUser(username, 'OPERATOR', 'AratUser@2026x');
    userIds.push(id);
    return { id, username };
  };

  it('ENABLE_ACCOUNT: a failed decision row, or a failed account row, leaves the request PENDING and the account unchanged', async () => {
    const user = await newOperator('dis');
    await prisma.user.update({ where: { id: user.id }, data: { status: 'DISABLED' } });
    const id = await request('ENABLE_ACCOUNT', { username: user.username });
    const before = await prisma.adminRequest.findUniqueOrThrow({ where: { id } });

    for (const action of ['ADMIN_REQUEST_APPROVED', 'USER_ENABLED']) {
      failOn.add(action);
      await expect(approve(id)).rejects.toThrow(`simulated: the ${action} audit write failed`);
      failOn.clear();
      expect(await prisma.adminRequest.findUniqueOrThrow({ where: { id } })).toEqual(before);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).status).toBe('DISABLED');
      expect(await rows('USER_ENABLED', user.id)).toBe(0);
      expect(await rows('ADMIN_REQUEST_APPROVED', id)).toBe(0);
    }

    expect(await approve(id)).toMatchObject({ id, status: 'APPROVED', processedBy: ctx.userId, actionTaken: true });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).status).toBe('ENABLED');
    expect(await rows('USER_ENABLED', user.id)).toBe(1);
    expect(await rows('ADMIN_REQUEST_APPROVED', id)).toBe(1);
  });

  it('FORGOT_PASSWORD: no session ends for a rolled-back approval; two at the same moment reset the password once', async () => {
    const user = await newOperator('fp');
    const { passwordHash: hashBefore } = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    const session = await prisma.session.create({
      data: { userId: user.id, tokenHash: `arat-${randomUUID()}`, expiresAt: new Date(Date.now() + 3_600_000) },
    });
    const id = await request('FORGOT_PASSWORD', { username: user.username });

    failOn.add('ADMIN_REQUEST_APPROVED');
    await expect(approve(id)).rejects.toThrow('simulated: the ADMIN_REQUEST_APPROVED audit write failed');
    failOn.clear();
    expect((await prisma.adminRequest.findUniqueOrThrow({ where: { id } })).status).toBe('PENDING');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).passwordHash).toBe(hashBefore);
    expect((await prisma.session.findUniqueOrThrow({ where: { id: session.id } })).isActive).toBe(true);
    expect(await rows('PASSWORD_RESET', user.id)).toBe(0);

    const results = await Promise.allSettled([approve(id), approve(id)]);
    const won = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof approve>>> => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0].reason as Error).message).toBe('Request has already been processed');
    expect(await rows('PASSWORD_RESET', user.id)).toBe(1);
    expect(await rows('ADMIN_REQUEST_APPROVED', id)).toBe(1);
    // The password the winner hands out is the one stored (two approvals used to
    // overwrite each other's).
    const temporaryPassword = (won[0].value as { temporaryPassword?: string }).temporaryPassword;
    expect(temporaryPassword).toBeTruthy();
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(await verifyPassword(temporaryPassword as string, after.passwordHash)).toBe(true);
    // The compromise response ran after the commit.
    expect(await prisma.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ isActive: false, terminationReason: 'password_reset' });
  });

  it('CREATE_USER: no account without its approval row; the requester role is read inside the transaction', async () => {
    const username = await validUserId();
    const id = await request('CREATE_USER', { username, fullName: `Arat New ${SUF}`, department: 'QA', requestedRole: 'OPERATOR' }, username);

    failOn.add('ADMIN_REQUEST_APPROVED');
    await expect(approve(id)).rejects.toThrow('simulated: the ADMIN_REQUEST_APPROVED audit write failed');
    failOn.clear();
    expect(await prisma.user.count({ where: { username } })).toBe(0);
    expect((await prisma.adminRequest.findUniqueOrThrow({ where: { id } })).status).toBe('PENDING');

    expect(await approve(id)).toMatchObject({ id, status: 'APPROVED', username });
    const created = await prisma.user.findUniqueOrThrow({ where: { username } });
    userIds.push(created.id);
    expect(await rows('USER_CREATED', created.id)).toBe(1);
    // The requester IS the account just created: its role is read through the
    // approval's transaction, which already holds the new row.
    const decision = await prisma.auditTrail.findFirstOrThrow({ where: { action: 'ADMIN_REQUEST_APPROVED', targetId: id } });
    expect(decision.afterValue).toMatchObject({ requesterRole: 'OPERATOR', status: 'APPROVED' });
  });
});
