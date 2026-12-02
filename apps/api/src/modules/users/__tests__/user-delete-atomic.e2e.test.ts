/**
 * F-17 (production-readiness 2026-11-17, fixed 2026-12-02): a user delete and its
 * audit rows are ONE transaction.
 *
 * Bulk delete used to commit one BULK_USER_DELETED row per user on its own,
 * BEFORE `deleteMany`, outside any transaction (single delete: one USER_DELETED
 * row, the same way). A delete that then failed left the audit trail recording
 * deletions that never happened. Against the real database:
 *  - a delete that FAILS (the DELETE statement itself is made to throw, inside the
 *    real transaction) leaves the users AND no audit row for them;
 *  - a delete that succeeds writes exactly one row per user, each linked to the
 *    row before it in the chain;
 *  - the delete refusals (unknown / own account / SUPER_ADMIN) answer BEFORE the
 *    always-on signature (D03-09): no password asked, no REAUTH row.
 *
 * The failure is injected by wrapping the transaction client the repository is
 * handed: only `user.delete(Many)` throws; the audit writes, the reads and the
 * chain lock are the real ones. No DDL is created (there is no foreign key left
 * that refuses a user delete — every FK to users cascades).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import { userService } from '../user.service.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';
import { expectChained } from './support/cva-fixtures.js';

const SUF = runSuffix();
const SA = `uda_sa_${SUF}`.toLowerCase();
const SA_PW = 'UdaSa@2026x';
const PW = 'UdaUser@2026x';
const REASON = 'F-17 atomic delete test';
const userIds: string[] = [];
let app: FastifyInstance;
let saToken = '';
let saId = '';

const ctx = () => ({ userId: SA, userSub: saId, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'uda-session' });

async function newUser(tag: string): Promise<string> {
  const id = await createUser(`uda_${tag}_${SUF}`.toLowerCase(), 'OPERATOR', PW);
  userIds.push(id);
  return id;
}

/**
 * Run `fn` with every transaction's user DELETE made to fail, as a foreign key or
 * a dropped connection would. `$transaction` is swapped by plain assignment and
 * put back in `finally`: a spy's restore DELETES the property, and on Prisma's
 * client proxy that left `prisma.$transaction` undefined for the rest of the file.
 */
async function withFailingDelete<T>(fn: () => Promise<T>): Promise<T> {
  const client = prisma as any;
  const original = client.$transaction;
  client.$transaction = (cb: any, opts?: any) => {
    if (typeof cb !== 'function') return original.call(client, cb, opts);
    return original.call(client, async (tx: any) => cb(new Proxy(tx, {
      get(target, prop) {
        if (prop === 'user') {
          return new Proxy(target.user, {
            get(u, p) {
              if (p === 'delete' || p === 'deleteMany') return async () => { throw new Error('simulated: the DELETE failed'); };
              const v = Reflect.get(u, p);
              return typeof v === 'function' ? v.bind(u) : v;
            },
          });
        }
        const v = Reflect.get(target, prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    })), opts);
  };
  try {
    return await fn();
  } finally {
    client.$transaction = original;
  }
}

const auditCount = (action: string, ids: string[]) => prisma.auditTrail.count({ where: { action, targetId: { in: ids } } });

beforeAll(async () => {
  app = await buildApp([]);
  saId = await createUser(SA, 'SUPER_ADMIN', SA_PW);
  userIds.push(saId);
  saToken = await login(app, SA, SA_PW);
});

afterAll(async () => {
  await cleanupAll([
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

describe('F-17: bulk user delete — audit rows and delete commit or roll back together', () => {
  it('a delete that fails leaves the users and NO BULK_USER_DELETED row', async () => {
    const a = await newUser('fa');
    const b = await newUser('fb');
    await expect(withFailingDelete(() => userService.bulkDelete([a, b], saId, ctx(), REASON))).rejects.toThrow('simulated: the DELETE failed');
    expect(await prisma.user.count({ where: { id: { in: [a, b] } } })).toBe(2);
    expect(await auditCount('BULK_USER_DELETED', [a, b])).toBe(0);
  });

  it('a delete that succeeds writes exactly one chained row per user and answers with the deleted users', async () => {
    const a = await newUser('sa1');
    const b = await newUser('sb1');
    const res = await userService.bulkDelete([a, b], saId, ctx(), REASON);
    expect(res.deletedCount).toBe(2);
    expect(res.deletedUsers.map((u) => u.id).sort()).toEqual([a, b].sort());
    expect(await prisma.user.count({ where: { id: { in: [a, b] } } })).toBe(0);
    const rows = await prisma.auditTrail.findMany({ where: { action: 'BULK_USER_DELETED', targetId: { in: [a, b] } }, orderBy: { chainPosition: 'asc' } });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ reason: REASON, afterValue: { deleted: true } });
      await expectChained(row);
    }
  });
});

describe('F-17: single user delete — the same rule', () => {
  it('a delete that fails leaves the user and NO USER_DELETED row', async () => {
    const a = await newUser('fs');
    await expect(withFailingDelete(() => userService.delete(a, saId, ctx(), REASON))).rejects.toThrow('simulated: the DELETE failed');
    expect(await prisma.user.findUnique({ where: { id: a } })).not.toBeNull();
    expect(await auditCount('USER_DELETED', [a])).toBe(0);
  });

  it('a delete that succeeds writes one chained USER_DELETED row and ends the user\'s sessions', async () => {
    const a = await newUser('ss');
    await login(app, `uda_ss_${SUF}`.toLowerCase(), PW);
    expect(await prisma.session.count({ where: { userId: a, isActive: true } })).toBe(1);
    await userService.delete(a, saId, ctx(), REASON);
    expect(await prisma.user.findUnique({ where: { id: a } })).toBeNull();
    expect(await prisma.session.count({ where: { userId: a } })).toBe(0); // cascaded
    const rows = await prisma.auditTrail.findMany({ where: { action: 'USER_DELETED', targetId: a } });
    expect(rows).toHaveLength(1);
    await expectChained(rows[0]);
  });
});

describe('D03-09: a refused delete is refused before the signature', () => {
  const signatures = (since: Date) => prisma.auditTrail.count({
    where: { userId: SA, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
  });
  // No x-reauth-password header at all: before the fix these answered 401 REAUTH_REQUIRED.
  const send = (method: 'DELETE' | 'POST', url: string, payload: Record<string, unknown>) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${saToken}` }, payload });

  it.each([
    ['an unknown user', () => send('DELETE', '/api/users/00000000-0000-4000-8000-00000000f017', { reason: REASON }), 404],
    ['the caller\'s own account', () => send('DELETE', `/api/users/${saId}`, { reason: REASON }), 400],
    ['bulk: nothing found', () => send('POST', '/api/users/bulk-delete', { userIds: ['00000000-0000-4000-8000-00000000f018'], reason: REASON }), 404],
    ['bulk: own account', () => send('POST', '/api/users/bulk-delete', { userIds: [saId], reason: REASON }), 400],
  ])('%s is answered without asking for the password', async (_name, call, status) => {
    const since = new Date();
    const res = await call();
    expect(res.statusCode, res.body).toBe(status);
    expect(await signatures(since)).toBe(0);
  });

  it('a deletable user still needs the password (the always-on gate is unchanged)', async () => {
    const a = await newUser('gate');
    const res = await send('DELETE', `/api/users/${a}`, { reason: REASON });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('REAUTH_REQUIRED');
    expect(await prisma.user.findUnique({ where: { id: a } })).not.toBeNull();
  });
});
