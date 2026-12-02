/**
 * F-25 (production-readiness 2026-11-17, fixed 2026-12-02): the 5-minute session
 * sweep ends a session AND evicts it from the auth plugin's 30 s session cache,
 * and writes its LOGOUT row in the same transaction.
 *
 * Before: the sweep wrote `isActive: false` but never touched the cache, so a
 * session the sweep had just ended kept passing auth from the cache for up to
 * 30 s, and the cache entry was never removed (the maps grew for the life of the
 * process). The end and its LOGOUT row were also two separate writes.
 *
 * The sweep acts on EVERY session in the database, so this file runs it with the
 * idle rule OFF (the Password Policy read is stubbed): only sessions already past
 * their hard expiry — which the auth plugin refuses anyway — can be ended, never
 * a live session of another suite.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, authGet } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import { sweepExpiredSessions } from '../session-sweep.js';
import { authRepository } from '../auth.repository.js';
import { authCacheStats, pruneAuthCaches } from '../../../plugins/auth.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';
import { expectChained } from '../../users/__tests__/support/cva-fixtures.js';

const SUF = runSuffix();
const USER = `sse_${SUF}`.toLowerCase();
const PW = 'SseUser@2026x';
let app: FastifyInstance;
const userIds: string[] = [];

const hardExpiryOnly = () => vi.spyOn(authRepository, 'getPasswordPolicyConfig').mockResolvedValue({ autoLogoutEnabled: false } as any);
const sessionOf = async (token: string) => {
  const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId as string;
  return sessionId;
};

beforeAll(async () => {
  app = await buildApp([]);
  userIds.push(await createUser(USER, 'OPERATOR', PW));
});

afterEach(() => { vi.restoreAllMocks(); });

afterAll(async () => {
  await cleanupAll([
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

describe('session sweep (F-25)', () => {
  it('a swept session is refused on the very next request, not up to 30 s later from the cache', async () => {
    const token = await login(app, USER, PW);
    const sessionId = await sessionOf(token);
    expect((await authGet(app, '/api/auth/me', token)).statusCode).toBe(200); // now cached
    expect(authCacheStats(sessionId).sessionCached).toBe(true);

    // The session runs past its hard expiry in the database (the cache still holds the old expiry).
    await prisma.session.update({ where: { id: sessionId }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    hardExpiryOnly();
    const { swept } = await sweepExpiredSessions();
    expect(swept).toBeGreaterThanOrEqual(1);

    const row = await prisma.session.findUnique({ where: { id: sessionId } });
    expect(row).toMatchObject({ isActive: false, terminationReason: 'session_timeout' });
    expect(authCacheStats(sessionId).sessionCached).toBe(false);

    const res = await authGet(app, '/api/auth/me', token);
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('SESSION_INVALID');

    // Exactly one LOGOUT row, linked into the chain — and a second sweep adds none.
    await sweepExpiredSessions();
    const logouts = await prisma.auditTrail.findMany({ where: { action: 'LOGOUT', targetId: sessionId } });
    expect(logouts).toHaveLength(1);
    expect(logouts[0]).toMatchObject({ userId: USER, afterValue: { username: USER, reason: 'session_timeout' } });
    await expectChained(logouts[0]);
  });

  it('pruneAuthCaches drops entries past their TTL and keeps fresh ones', async () => {
    const token = await login(app, USER, PW);
    const sessionId = await sessionOf(token);
    expect((await authGet(app, '/api/auth/me', token)).statusCode).toBe(200);
    expect(authCacheStats(sessionId).sessionCached).toBe(true);
    pruneAuthCaches(Date.now());
    expect(authCacheStats(sessionId).sessionCached).toBe(true); // fresh: kept
    const dropped = pruneAuthCaches(Date.now() + 61_000);
    expect(dropped.sessions + dropped.touches).toBeGreaterThanOrEqual(1);
    expect(authCacheStats(sessionId).sessionCached).toBe(false);
    // Nothing changes for the user: the next request re-reads and passes.
    expect((await authGet(app, '/api/auth/me', token)).statusCode).toBe(200);
  });
});
