/**
 * No account change commits without its audit row (2026-12-02, same class as
 * F-17 / user-delete-atomic.e2e.test.ts).
 *
 * Enable, Disable, Edit, Unlock (both kinds), Reset Password and a reset
 * request's approve / reject used to commit the change and THEN write the audit
 * row on its own: an audit write that failed left a committed account change with
 * no §11 record. Each now writes the row through the change's own transaction.
 *
 * Against the real database: the audit write is made to fail (the audit module is
 * wrapped — every other call goes to the real auditLog, chain lock included), and
 * the row, its password history, the reset request and the user's sessions must
 * all be exactly as before; with the audit working, the same call commits with
 * exactly one audit row.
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
import { ldapService } from '../../ldap/ldap.service.js';
import { userService } from '../user.service.js';
import { runSuffix, createUser, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';

const SUF = runSuffix();
const PW = 'UcaUser@2026x';
const REASON = 'Atomic audit test reason';
const NOTES = 'Atomic audit test notes';
const userIds: string[] = [];
const ctx = { userId: `uca_sa_${SUF}`.toLowerCase(), userSub: 'uca', userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'uca-session' };

async function newUser(tag: string, data: Record<string, unknown> = {}) {
  const id = await createUser(`uca_${tag}_${SUF}`.toLowerCase(), 'OPERATOR', PW);
  userIds.push(id);
  await prisma.user.update({ where: { id }, data: { department: 'QA', ...data } as any });
  // A live session, to prove no after-commit step ran either.
  await prisma.session.create({ data: { userId: id, tokenHash: `uca-${randomUUID()}`, expiresAt: new Date(Date.now() + 3_600_000) } });
  return id;
}

const snapshot = async (id: string) => ({
  user: await prisma.user.findUniqueOrThrow({ where: { id } }),
  history: await prisma.passwordHistory.count({ where: { userId: id } }),
  activeSessions: await prisma.session.count({ where: { userId: id, isActive: true } }),
  audit: await prisma.auditTrail.count({ where: { targetId: id } }),
});

/** Call with the audit for `action` failing: refused, and nothing about the user changed. */
async function expectNothingChanges(id: string, action: string, call: () => Promise<unknown>) {
  const before = await snapshot(id);
  failOn.add(action);
  try {
    await expect(call()).rejects.toThrow(`simulated: the ${action} audit write failed`);
  } finally {
    failOn.delete(action);
  }
  const after = await snapshot(id);
  expect(after).toEqual(before);
}

beforeAll(async () => { await prisma.$connect(); });
afterEach(() => { vi.restoreAllMocks(); failOn.clear(); });
afterAll(async () => {
  await cleanupAll([
    ['reset requests', () => prisma.passwordResetRequest.deleteMany({ where: { userId: { in: userIds } } })],
    ['notifications', () => prisma.notification.deleteMany({ where: { createdBy: ctx.userId } })],
    ['users + sessions', () => deleteUsers(userIds)],
  ]);
});

describe('account changes and their audit rows commit together', () => {
  it('enable', async () => {
    const id = await newUser('en', { status: 'DISABLED' });
    await expectNothingChanges(id, 'USER_ENABLED', () => userService.enable(id, ctx, REASON));
    await userService.enable(id, ctx, REASON);
    expect((await prisma.user.findUniqueOrThrow({ where: { id } })).status).toBe('ENABLED');
    expect(await prisma.auditTrail.count({ where: { action: 'USER_ENABLED', targetId: id } })).toBe(1);
  });

  it('disable (sessions are ended only after the commit)', async () => {
    const id = await newUser('dis');
    await expectNothingChanges(id, 'USER_DISABLED', () => userService.disable(id, ctx, REASON));
    await userService.disable(id, ctx, REASON);
    expect(await snapshot(id)).toMatchObject({ user: { status: 'DISABLED' }, activeSessions: 0 });
    expect(await prisma.auditTrail.count({ where: { action: 'USER_DISABLED', targetId: id } })).toBe(1);
  });

  it('edit', async () => {
    const id = await newUser('upd');
    await expectNothingChanges(id, 'USER_UPDATED', () => userService.update(id, { fullName: 'Renamed Person' }, ctx, REASON));
    await userService.update(id, { fullName: 'Renamed Person' }, ctx, REASON);
    expect((await prisma.user.findUniqueOrThrow({ where: { id } })).fullName).toBe('Renamed Person');
    expect(await prisma.auditTrail.count({ where: { action: 'USER_UPDATED', targetId: id } })).toBe(1);
  });

  it('unlock with a temporary password (row + password history)', async () => {
    const id = await newUser('unl', { status: 'LOCKED', failedLoginAttempts: 5, lockedAt: new Date() });
    await expectNothingChanges(id, 'ACCOUNT_UNLOCKED', () => userService.unlock(id, 'UcaTemp#2031kQ', ctx, REASON));
    await userService.unlock(id, 'UcaTemp#2031kQ', ctx, REASON);
    expect(await snapshot(id)).toMatchObject({ user: { status: 'ENABLED', isTemporaryPassword: true }, history: 1, activeSessions: 0 });
  });

  it('unlock of a company-directory account', async () => {
    vi.spyOn(ldapService, 'getConfig').mockResolvedValue({ enabled: true } as any);
    const id = await newUser('unldir', { status: 'LOCKED', failedLoginAttempts: 5, authSource: 'ldap', passwordHash: 'LDAP_EXTERNAL_AUTH' });
    await expectNothingChanges(id, 'ACCOUNT_UNLOCKED', () => userService.unlock(id, undefined, ctx, REASON));
    await userService.unlock(id, undefined, ctx, REASON);
    expect(await snapshot(id)).toMatchObject({ user: { status: 'ENABLED', passwordHash: 'LDAP_EXTERNAL_AUTH' }, history: 0 });
  });

  it('reset password (row + password history)', async () => {
    const id = await newUser('rst');
    await expectNothingChanges(id, 'PASSWORD_RESET', () => userService.resetPassword(id, 'UcaTemp#2031kQ', ctx, REASON));
    await userService.resetPassword(id, 'UcaTemp#2031kQ', ctx, REASON);
    expect(await snapshot(id)).toMatchObject({ user: { isTemporaryPassword: true }, history: 1 });
  });

  it('a reset request: approve and reject leave the request PENDING when their audit fails', async () => {
    const id = await newUser('req');
    const approve = await prisma.passwordResetRequest.create({ data: { userId: id, status: 'PENDING' } });
    await expectNothingChanges(id, 'PASSWORD_RESET_REQUEST_APPROVED',
      () => userService.processResetRequest(approve.id, 'approve', 'UcaTemp#2031kQ', NOTES, ctx));
    expect((await prisma.passwordResetRequest.findUniqueOrThrow({ where: { id: approve.id } })).status).toBe('PENDING');

    const reject = await prisma.passwordResetRequest.create({ data: { userId: id, status: 'PENDING' } });
    failOn.add('PASSWORD_RESET_REQUEST_REJECTED');
    await expect(userService.processResetRequest(reject.id, 'reject', undefined, NOTES, ctx)).rejects.toThrow(/audit write failed/);
    failOn.clear();
    expect((await prisma.passwordResetRequest.findUniqueOrThrow({ where: { id: reject.id } })).status).toBe('PENDING');
    expect(await prisma.auditTrail.count({ where: { action: 'PASSWORD_RESET_REQUEST_REJECTED', targetId: reject.id } })).toBe(0);

    await userService.processResetRequest(approve.id, 'approve', 'UcaTemp#2031kQ', NOTES, ctx);
    expect((await prisma.passwordResetRequest.findUniqueOrThrow({ where: { id: approve.id } })).status).toBe('APPROVED');
    expect(await prisma.auditTrail.count({ where: { action: 'PASSWORD_RESET_REQUEST_APPROVED', targetId: id } })).toBe(1);
  });
});

describe('password reset request: two decisions at the same moment (2026-12-04)', () => {
  it('two approvals of one request set ONE password and write ONE approval row', async () => {
    const id = await newUser('race');
    const req = await prisma.passwordResetRequest.create({ data: { userId: id, status: 'PENDING' } });
    const historyBefore = await prisma.passwordHistory.count({ where: { userId: id } });
    const passwords = ['UcaTemp#2031kA', 'UcaTemp#2031kB'];
    const results = await Promise.allSettled(passwords.map((pw) => userService.processResetRequest(req.id, 'approve', pw, NOTES, ctx)));

    const wonAt = results.findIndex((r) => r.status === 'fulfilled');
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect((lost?.reason as Error).message).toBe('Reset request has already been processed');
    expect(await prisma.auditTrail.count({ where: { action: 'PASSWORD_RESET_REQUEST_APPROVED', targetId: id } })).toBe(1);
    expect(await prisma.passwordHistory.count({ where: { userId: id } })).toBe(historyBefore + 1);
    const { passwordHash } = await prisma.user.findUniqueOrThrow({ where: { id } });
    expect(await verifyPassword(passwords[wonAt], passwordHash)).toBe(true);
    // An administrator-set password ends the account's sessions, as Reset Password does.
    expect(await prisma.session.count({ where: { userId: id, isActive: true } })).toBe(0);
  });

  it('a decision on a request already decided is refused, and writes nothing', async () => {
    const id = await newUser('decided');
    const req = await prisma.passwordResetRequest.create({ data: { userId: id, status: 'PENDING' } });
    await userService.processResetRequest(req.id, 'reject', undefined, NOTES, ctx);
    await expect(userService.processResetRequest(req.id, 'approve', 'UcaTemp#2031kC', NOTES, ctx)).rejects.toThrow('Reset request has already been processed');
    expect(await prisma.auditTrail.count({ where: { action: 'PASSWORD_RESET_REQUEST_APPROVED', targetId: id } })).toBe(0);
  });
});
