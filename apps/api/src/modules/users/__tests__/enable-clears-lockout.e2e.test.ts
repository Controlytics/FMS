/**
 * LOCKED → ENABLED clears the lockout counters (2026-12-02).
 *
 * The operator decided on 2026-12-02 that a locked account never unlocks by
 * itself, so an administrator's Enable (POST /api/users/:id/enable) or an edit to
 * status ENABLED is how a locked person gets back in. Both flipped the status
 * only: failedLoginAttempts stayed at the threshold (lockedAt / lockoutUntil
 * set), so the FIRST wrong password locked the account again. They now clear
 * them, as unlockUser() does, and the audit row records what was cleared.
 * Enabling a DISABLED account is unchanged.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import { userService } from '../user.service.js';
import { authRepository } from '../../auth/auth.repository.js';
import { runSuffix, createUser, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';

const SUF = runSuffix();
const PW = 'Unlock@2026xY';
const REASON = 'Identity confirmed by phone';
let app: FastifyInstance;
let saId = '';
const userIds: string[] = [];
const ctx = () => ({ userId: `ecl_sa_${SUF}`.toLowerCase(), userSub: saId, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'ecl' });

/** An OPERATOR account in the given state, with a department (mandatory on edits). */
async function account(tag: string, status: 'LOCKED' | 'DISABLED', failedLoginAttempts: number) {
  const username = `ecl_${tag}_${SUF}`.toLowerCase();
  const id = await createUser(username, 'OPERATOR', PW);
  userIds.push(id);
  await prisma.user.update({
    where: { id },
    data: { status, failedLoginAttempts, department: 'QA', ...(status === 'LOCKED' ? { lockedAt: new Date(), lockoutUntil: new Date(Date.now() + 3_600_000) } : {}) },
  });
  return { id, username };
}
const wrongPassword = (username: string) =>
  app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'Wrong@Password1' } });

let maxAttempts = 5;

beforeAll(async () => {
  app = await buildApp([]);
  saId = await createUser(`ecl_sa_${SUF}`.toLowerCase(), 'SUPER_ADMIN', PW);
  userIds.push(saId);
  maxAttempts = (((await authRepository.getPasswordPolicyConfig()) as { maxFailedAttempts?: number }).maxFailedAttempts) ?? 5;
});

afterAll(async () => {
  await cleanupAll([
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

describe('LOCKED → ENABLED clears the lockout counters', () => {
  it('the lockout threshold leaves room for one wrong password (otherwise this test proves nothing)', () => {
    expect(maxAttempts).toBeGreaterThan(1);
  });

  it('Enable on a locked account: counters cleared, audited, and ONE wrong password does not lock it again', async () => {
    const u = await account('en', 'LOCKED', maxAttempts + 3);
    await userService.enable(u.id, ctx(), REASON);
    expect(await prisma.user.findUnique({ where: { id: u.id } })).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 0, lockedAt: null, lockoutUntil: null });
    const row = await prisma.auditTrail.findFirst({ where: { action: 'USER_ENABLED', targetId: u.id }, orderBy: { chainPosition: 'desc' } });
    expect(row?.beforeValue).toMatchObject({ status: 'LOCKED', failedLoginAttempts: maxAttempts + 3 });
    expect(row?.afterValue).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 0, lockedAt: null, lockoutUntil: null });

    const res = await wrongPassword(u.username);
    expect(res.statusCode).toBe(401);
    expect(await prisma.user.findUnique({ where: { id: u.id } })).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 1 });
  });

  it('an edit to status ENABLED does the same', async () => {
    const u = await account('up', 'LOCKED', maxAttempts + 1);
    await userService.update(u.id, { status: 'ENABLED' }, ctx(), REASON);
    expect(await prisma.user.findUnique({ where: { id: u.id } })).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 0, lockedAt: null, lockoutUntil: null });
    const row = await prisma.auditTrail.findFirst({ where: { action: 'USER_UPDATED', targetId: u.id }, orderBy: { chainPosition: 'desc' } });
    expect(row?.beforeValue).toMatchObject({ status: 'LOCKED', failedLoginAttempts: maxAttempts + 1 });
    expect(row?.afterValue).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 0, lockedAt: null, lockoutUntil: null });

    await wrongPassword(u.username);
    expect(await prisma.user.findUnique({ where: { id: u.id } })).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 1 });
  });

  it('Enable on a DISABLED account is unchanged: only the status moves, the audit row as before', async () => {
    const u = await account('di', 'DISABLED', 2);
    await userService.enable(u.id, ctx(), REASON);
    expect(await prisma.user.findUnique({ where: { id: u.id } })).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 2 });
    const row = await prisma.auditTrail.findFirst({ where: { action: 'USER_ENABLED', targetId: u.id }, orderBy: { chainPosition: 'desc' } });
    expect(row?.afterValue).toEqual({ username: u.username, status: 'ENABLED' });
  });
});
