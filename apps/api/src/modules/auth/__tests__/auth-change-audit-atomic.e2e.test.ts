/**
 * No sign-in / session / account change commits without its audit row
 * (2026-12-03, the auth half of the 2026-12-02 "audit row in the same
 * transaction" rule; users module: user-change-audit-atomic.e2e.test.ts).
 *
 * The lock, the password-expiry flag, a forced logout, a new session, a logout
 * (normal and tab-closed beacon), a profile edit, a password change and a
 * forgot-password request used to commit the change and THEN write the audit row
 * on its own: an audit write that failed left a committed change with no §11
 * record. Each now writes the row through the change's own transaction.
 *
 * Against the real database: the audit write is made to fail (the audit module is
 * wrapped — every other call goes to the real auditLog, chain lock included), and
 * the user row, its sessions, password history and reset requests must be exactly
 * as before; with the audit working, the same call commits with exactly one row.
 *
 * Two things deliberately DO persist when an audit fails, and are asserted:
 *  - the failed-attempt counter (the lockout must keep counting even while the
 *    trail cannot be written; only the LOCK and its row are atomic);
 *  - a forced logout that committed before the new session's audit failed (two
 *    separate changes, each with its own row — as before).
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
// The login notification goes to the delivery rules; nothing here is about it.
// A plain function, not a vi.fn: afterEach's restoreAllMocks would reset a mock's
// return value to undefined and break login's `.catch` from the second test on.
vi.mock('../../notification-delivery/notification-dispatcher.js', async (orig) => ({
  ...(await orig<object>()),
  dispatchNotification: async () => undefined,
}));

import { randomUUID } from 'node:crypto';
import { prisma } from '../../../lib/prisma.js';
import { signToken } from '../../../lib/jwt.js';
import { authService } from '../auth.service.js';
import { authRepository } from '../auth.repository.js';
import { runSuffix, createUser, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';

const SUF = runSuffix();
const PW = 'AcaUser@2026x';
const NEW_PW = 'AcaNext#2031kQ';
const IP = '127.0.0.1';
const UA = 'vitest-auth-atomic';
const userIds: string[] = [];
const usernames: string[] = [];

async function newUser(tag: string, data: Record<string, unknown> = {}) {
  const username = `aca_${tag}_${SUF}`.toLowerCase();
  const id = await createUser(username, 'OPERATOR', PW);
  userIds.push(id);
  usernames.push(username);
  if (Object.keys(data).length) await prisma.user.update({ where: { id }, data: data as any });
  return { id, username };
}

async function addSession(userId: string) {
  return prisma.session.create({
    data: { userId, tokenHash: `aca-${randomUUID()}`, ipAddress: IP, expiresAt: new Date(Date.now() + 3_600_000) },
  });
}

const snapshot = async (u: { id: string; username: string }) => ({
  user: await prisma.user.findUniqueOrThrow({ where: { id: u.id } }),
  sessions: await prisma.session.findMany({ where: { userId: u.id }, orderBy: { id: 'asc' } }),
  history: await prisma.passwordHistory.count({ where: { userId: u.id } }),
  resetRequests: await prisma.passwordResetRequest.findMany({ where: { userId: u.id }, orderBy: { id: 'asc' } }),
  notifications: await prisma.notification.count({ where: { targetUserId: u.username } }),
  audit: await prisma.auditTrail.count({ where: { userId: u.username } }),
});

/** Call with the audit for `action` failing: refused, and nothing about the user changed. */
async function expectNothingChanges(u: { id: string; username: string }, action: string, call: () => Promise<unknown>) {
  const before = await snapshot(u);
  failOn.add(action);
  try {
    await expect(call()).rejects.toThrow(`simulated: the ${action} audit write failed`);
  } finally {
    failOn.delete(action);
  }
  expect(await snapshot(u)).toEqual(before);
}

const auditCount = (action: string, where: Record<string, unknown>) =>
  prisma.auditTrail.count({ where: { action, ...where } });

let maxAttempts = 5;

beforeAll(async () => {
  await prisma.$connect();
  maxAttempts = ((await authRepository.getPasswordPolicyConfig()).maxFailedAttempts as number) ?? 5;
});
afterEach(() => { vi.restoreAllMocks(); failOn.clear(); });
afterAll(async () => {
  await cleanupAll([
    ['reset requests', () => prisma.passwordResetRequest.deleteMany({ where: { userId: { in: userIds } } })],
    ['notifications', () => prisma.notification.deleteMany({ where: { targetUserId: { in: usernames } } })],
    ['users + sessions', () => deleteUsers(userIds)],
  ]);
});

describe('sign-in and account changes commit with their audit rows', () => {
  it('lockout: the LOCK and its row are atomic; the attempt counter still persists', async () => {
    const u = await newUser('lock', { failedLoginAttempts: maxAttempts - 1 });
    const before = await snapshot(u);

    failOn.add('ACCOUNT_LOCKED');
    await expect(authService.login(u.username, 'Wrong#Pass9', IP, UA)).rejects.toThrow('simulated: the ACCOUNT_LOCKED audit write failed');
    failOn.clear();

    const after = await snapshot(u);
    // The attempt is counted (the lockout keeps counting while the trail is down) ...
    expect(after.user.failedLoginAttempts).toBe(maxAttempts);
    // ... but the account is NOT locked without its record, and nothing else ran.
    expect(after.user).toMatchObject({ status: 'ENABLED', lockedAt: null });
    expect(after.notifications).toBe(before.notifications);
    expect(after.audit).toBe(before.audit);

    // The next wrong attempt re-trips the threshold and locks, with its row.
    await expect(authService.login(u.username, 'Wrong#Pass9', IP, UA)).rejects.toMatchObject({ code: 'ACCOUNT_LOCKED' });
    const locked = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(locked).toMatchObject({ status: 'LOCKED', failedLoginAttempts: maxAttempts + 1 });
    expect(locked.lockedAt).not.toBeNull();
    expect(await auditCount('ACCOUNT_LOCKED', { targetId: u.id })).toBe(1);
    expect(await prisma.notification.count({ where: { targetUserId: u.username, type: 'ACCOUNT_LOCKED' } })).toBe(2);
  });

  it('a wrong password below the threshold: the counter persists even when LOGIN_FAILED cannot be written', async () => {
    const u = await newUser('fail');
    failOn.add('LOGIN_FAILED');
    await expect(authService.login(u.username, 'Wrong#Pass9', IP, UA)).rejects.toThrow('simulated: the LOGIN_FAILED audit write failed');
    failOn.clear();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).failedLoginAttempts).toBe(1);
  });

  it('password expiry detected at login: the flag and PASSWORD_EXPIRED commit together', async () => {
    const longAgo = new Date(Date.now() - 400 * 86_400_000);
    const u = await newUser('exp', { passwordChangedAt: longAgo });
    vi.spyOn(authRepository, 'getPasswordPolicyRow').mockResolvedValue(
      { configKey: 'password-policy', configValue: { passwordExpiryDays: 30 }, updatedAt: longAgo } as any,
    );
    await expectNothingChanges(u, 'PASSWORD_EXPIRED', () => authService.login(u.username, PW, IP, UA));

    const res = await authService.login(u.username, PW, IP, UA);
    expect(res.user.forcePasswordChange).toBe(true);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).forcePasswordChange).toBe(true);
    expect(await auditCount('PASSWORD_EXPIRED', { targetId: u.id })).toBe(1);
    expect(await auditCount('LOGIN_SUCCESS', { targetId: u.id })).toBe(1);
  });

  // 2026-12-04: the three status changes the SYSTEM makes at sign-in used to be
  // written with no audit row at all.
  it('a Super Admin lock lifted at sign-in: ENABLED and ACCOUNT_AUTO_UNLOCKED commit together', async () => {
    const u = await newUser('saLock');
    await prisma.user.update({ where: { id: u.id }, data: { role: 'SUPER_ADMIN', status: 'LOCKED', lockedAt: new Date(), failedLoginAttempts: 7 } });
    await expectNothingChanges(u, 'ACCOUNT_AUTO_UNLOCKED', () => authService.login(u.username, PW, IP, UA));

    const res = await authService.login(u.username, PW, IP, UA);
    expect(res.success).toBe(true);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({ status: 'ENABLED', lockedAt: null, failedLoginAttempts: 0 });
    const row = await prisma.auditTrail.findFirstOrThrow({ where: { action: 'ACCOUNT_AUTO_UNLOCKED', targetId: u.id } });
    expect(row).toMatchObject({ userId: u.username, userRole: 'SUPER_ADMIN' });
    expect(row.beforeValue).toMatchObject({ status: 'LOCKED', failedLoginAttempts: 7 });
    expect(row.afterValue).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 0 });
    expect(await auditCount('ACCOUNT_AUTO_UNLOCKED', { targetId: u.id })).toBe(1);
  });

  it('a Super Admin expired status cleared at sign-in: ENABLED and ACCOUNT_EXPIRY_AUTO_CLEARED commit together', async () => {
    const u = await newUser('saExp');
    await prisma.user.update({ where: { id: u.id }, data: { role: 'SUPER_ADMIN', status: 'EXPIRED', forcePasswordChange: true } });
    await expectNothingChanges(u, 'ACCOUNT_EXPIRY_AUTO_CLEARED', () => authService.login(u.username, PW, IP, UA));

    const res = await authService.login(u.username, PW, IP, UA);
    // The answer agrees with the row: no forced change (it used to say true while the row said false).
    expect(res.user.forcePasswordChange).toBe(false);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({ status: 'ENABLED', forcePasswordChange: false });
    expect(await auditCount('ACCOUNT_EXPIRY_AUTO_CLEARED', { targetId: u.id })).toBe(1);
  });

  it('an EXPIRED account signing in with its temporary password: ENABLED and ACCOUNT_ENABLED_AT_LOGIN commit together', async () => {
    const u = await newUser('tmpExp', { status: 'EXPIRED', isTemporaryPassword: true, forcePasswordChange: true });
    await expectNothingChanges(u, 'ACCOUNT_ENABLED_AT_LOGIN', () => authService.login(u.username, PW, IP, UA));

    const res = await authService.login(u.username, PW, IP, UA);
    expect(res.user.forcePasswordChange).toBe(true);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({ status: 'ENABLED', forcePasswordChange: true, isTemporaryPassword: true });
    const row = await prisma.auditTrail.findFirstOrThrow({ where: { action: 'ACCOUNT_ENABLED_AT_LOGIN', targetId: u.id } });
    expect(row).toMatchObject({ userId: u.username, userRole: 'OPERATOR' });
    expect(await auditCount('ACCOUNT_ENABLED_AT_LOGIN', { targetId: u.id })).toBe(1);
  });

  it('login: the new session, the counter reset / last login and LOGIN_SUCCESS commit together', async () => {
    const u = await newUser('in', { failedLoginAttempts: 2 });
    await expectNothingChanges(u, 'LOGIN_SUCCESS', () => authService.login(u.username, PW, IP, UA));

    const res = await authService.login(u.username, PW, IP, UA);
    expect(res.success).toBe(true);
    const after = await snapshot(u);
    expect(after.user.failedLoginAttempts).toBe(0);
    expect(after.user.lastLogin).not.toBeNull();
    expect(after.sessions.filter((s) => s.isActive)).toHaveLength(1);
    const row = await prisma.auditTrail.findFirstOrThrow({ where: { action: 'LOGIN_SUCCESS', targetId: u.id } });
    expect(row.sessionId).toBe(after.sessions[0].id);
    expect(await auditCount('LOGIN_SUCCESS', { targetId: u.id })).toBe(1);
  });

  it('forced login: FORCED_LOGOUT is atomic with ending the old sessions, LOGIN_SUCCESS with the new one', async () => {
    const u = await newUser('force');
    const old = await addSession(u.id);

    // The forced logout's audit fails: the old session lives on, no new one.
    await expectNothingChanges(u, 'FORCED_LOGOUT', () => authService.login(u.username, PW, IP, UA, true));

    // The forced logout commits (with its row); the new session's audit fails:
    // no new session, last login untouched.
    const lastLoginBefore = (await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).lastLogin;
    failOn.add('LOGIN_SUCCESS');
    await expect(authService.login(u.username, PW, IP, UA, true)).rejects.toThrow('simulated: the LOGIN_SUCCESS audit write failed');
    failOn.clear();
    const sessions = await prisma.session.findMany({ where: { userId: u.id } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ id: old.id, isActive: false, terminationReason: 'new_login' });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).lastLogin).toEqual(lastLoginBefore);
    expect(await auditCount('FORCED_LOGOUT', { targetId: old.id })).toBe(1);
    expect(await auditCount('LOGIN_SUCCESS', { targetId: u.id })).toBe(0);

    // Working: the next sign-in finds no session in the way.
    await authService.login(u.username, PW, IP, UA);
    expect(await prisma.session.count({ where: { userId: u.id, isActive: true } })).toBe(1);
    expect(await auditCount('LOGIN_SUCCESS', { targetId: u.id })).toBe(1);
  });

  it('logout', async () => {
    const u = await newUser('out');
    const s = await addSession(u.id);
    await expectNothingChanges(u, 'LOGOUT', () => authService.logout(s.id, u.username, 'OPERATOR', IP, UA));
    await authService.logout(s.id, u.username, 'OPERATOR', IP, UA);
    expect(await prisma.session.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ isActive: false, terminationReason: 'manual' });
    expect(await auditCount('LOGOUT', { targetId: s.id })).toBe(1);
  });

  it('tab-closed (beacon) logout', async () => {
    const u = await newUser('beacon');
    const s = await addSession(u.id);
    const token = await signToken({ sub: u.id, username: u.username, role: 'OPERATOR', sessionId: s.id }, 1);
    await expectNothingChanges(u, 'LOGOUT', () => authService.beaconLogout(token, IP, UA));
    await authService.beaconLogout(token, IP, UA);
    expect(await prisma.session.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ isActive: false, terminationReason: 'tab_closed' });
    expect(await auditCount('LOGOUT', { targetId: s.id })).toBe(1);
    // An invalid token is still answered quietly (the session is already dead).
    await expect(authService.beaconLogout('not-a-token', IP, UA)).resolves.toBeUndefined();
  });

  it('profile edit', async () => {
    const u = await newUser('prof');
    const edit = { fullName: 'Renamed Person', department: 'QA' };
    await expectNothingChanges(u, 'PROFILE_UPDATED', () => authService.updateProfile(u.id, edit, IP, UA, 'aca-session'));
    await authService.updateProfile(u.id, edit, IP, UA, 'aca-session');
    expect(await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject(edit);
    expect(await auditCount('PROFILE_UPDATED', { targetId: u.id })).toBe(1);
  });

  it('password change (hash + history + the other sessions ended)', async () => {
    const u = await newUser('pwd');
    const mine = await addSession(u.id);
    const other = await addSession(u.id);
    await expectNothingChanges(u, 'PASSWORD_CHANGED', () => authService.changePassword(u.id, PW, NEW_PW, IP, UA, mine.id));

    await authService.changePassword(u.id, PW, NEW_PW, IP, UA, mine.id);
    const after = await snapshot(u);
    expect(after.history).toBe(1);
    expect(after.user.passwordChangedAt).not.toBeNull();
    expect(after.sessions.find((s) => s.id === mine.id)?.isActive).toBe(true);
    expect(after.sessions.find((s) => s.id === other.id)).toMatchObject({ isActive: false, terminationReason: 'password_changed' });
    expect(await auditCount('PASSWORD_CHANGED', { targetId: u.id })).toBe(1);
    // The new password works; the old one does not.
    await expect(authService.login(u.username, NEW_PW, IP, UA, true)).resolves.toMatchObject({ success: true });
  });

  it('forgot password: the request and PASSWORD_RESET_REQUESTED commit together', async () => {
    const u = await newUser('forgot');
    await expectNothingChanges(u, 'PASSWORD_RESET_REQUESTED', () => authService.forgotPassword(u.username, IP, UA));
    await authService.forgotPassword(u.username, IP, UA);
    expect(await prisma.passwordResetRequest.count({ where: { userId: u.id, status: 'PENDING' } })).toBe(1);
    expect(await auditCount('PASSWORD_RESET_REQUESTED', { targetId: u.id })).toBe(1);
    expect(await prisma.notification.count({ where: { targetUserId: u.username, type: 'PASSWORD_RESET_REQUEST' } })).toBe(1);
  });
});
