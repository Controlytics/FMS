/**
 * AUTH-01 (security audit 2026-12-10): wrong passwords sent AT THE SAME MOMENT
 * must all count toward the lock.
 *
 * The count used to be read before the slow password check and written back as
 * "old + 1", so parallel attempts overwrote each other: on the audit copy, 30
 * simultaneous wrong logins left the account ENABLED with a count of 1, i.e.
 * one rate-limit window of guesses cost a single strike. The count now moves in
 * one statement (`incrementFailedLoginAttempts`) and the lock is conditional
 * (`lockAccountIfNotLocked`), so a burst locks the account ONCE: one
 * ACCOUNT_LOCKED record, one 403, one notice to the user.
 *
 * Owns its role and user (suffix per run). The password policy is only READ.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { cleanupAll, runSuffix, createUser, deleteUsers, deleteRoles } from './support/owned-fixtures.js';
import { makeRole } from '../modules/users/__tests__/support/cva-fixtures.js';

const S = runSuffix();
const PW = 'Auth01Burst@2026x';
const ROLE = `A01_${S}`.slice(0, 20);
const USERNAME = `a01_burst_${S}`.toLowerCase();

let app: FastifyInstance;
let userId = '';
let maxAttempts = 5;

describe('AUTH-01: parallel wrong passwords all count toward the lock', () => {
  beforeAll(async () => {
    await makeRole(ROLE, 2, ['USER_READ']);
    userId = await createUser(USERNAME, ROLE, PW, 'Auth01 Burst');
    const row = await prisma.systemConfig.findUnique({ where: { configKey: 'password-policy' } });
    maxAttempts = Number((row?.configValue as Record<string, unknown> | undefined)?.maxFailedAttempts ?? 5);
    app = await buildApp();
  }, 60_000);

  afterAll(async () => {
    await cleanupAll([
      ['notifications', () => prisma.notification.deleteMany({ where: { OR: [{ targetUserId: USERNAME }, { forUserId: USERNAME }] } })],
      ['users', () => deleteUsers(userId ? [userId] : [])],
      ['roles', () => deleteRoles([ROLE])],
      ['app', async () => { await app?.close(); }],
    ]);
  }, 60_000);

  it('a burst well past the threshold locks the account once', async () => {
    // Well past the threshold, well under the login limit (100 a minute).
    const burst = Math.max(12, maxAttempts + 7);
    const responses = await Promise.all(Array.from({ length: burst }, () =>
      app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: USERNAME, password: 'Wrong-password-1' } })));

    const codes = responses.map((r) => r.statusCode);
    // Every attempt is refused; exactly one of them is the lock itself.
    expect(codes.every((c) => c === 401 || c === 403)).toBe(true);
    expect(codes.filter((c) => c === 403)).toHaveLength(1);
    expect(responses.find((r) => r.statusCode === 403)!.json().error).toBe('ACCOUNT_LOCKED');

    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.status).toBe('LOCKED');
    expect(user.lockedAt).not.toBeNull();
    // Each attempt that saw the account ENABLED was counted (no lost updates):
    // never fewer than the threshold, never more than the attempts made.
    expect(user.failedLoginAttempts).toBeGreaterThanOrEqual(maxAttempts);
    expect(user.failedLoginAttempts).toBeLessThanOrEqual(burst);

    // One lock record and one notice to the user, however many requests crossed
    // the threshold together.
    const lockRows = await prisma.auditTrail.count({ where: { action: 'ACCOUNT_LOCKED', targetId: userId } });
    expect(lockRows).toBe(1);
    const notices = await prisma.notification.count({ where: { type: 'ACCOUNT_LOCKED', forUserId: USERNAME } });
    expect(notices).toBe(1);

    // And the right password is refused afterwards: the lock holds.
    const right = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: USERNAME, password: PW } });
    expect(right.statusCode).toBe(403);
    expect(right.json().error).toBe('ACCOUNT_LOCKED');
  }, 60_000);
});
