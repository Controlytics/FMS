/**
 * No account is created without its USER_CREATED row (2026-12-03, the
 * audit-in-transaction sweep; the create half of user-change-audit-atomic).
 *
 * userService.create committed the user, then its first password-history row,
 * then wrote USER_CREATED on its own: an audit write that failed left an account
 * nobody recorded creating (§11.10(e)). userRepository.createAudited now writes
 * all three in one transaction; the in-app notification and the dispatch still run
 * after the commit (so a refused create sends neither).
 *
 * Against the real database: the audit write is made to fail (every other call
 * goes to the real auditLog, chain lock included) and nothing may exist; with the
 * audit working, the same call creates the account with exactly one audit row.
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
import { userService } from '../user.service.js';
import { runSuffix, createUser, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';
import { validUserId } from './support/cva-fixtures.js';

const SUF = runSuffix();
const PW = 'UccCreate@2026xQ';
const userIds: string[] = [];
let ctx: { userId: string; userSub: string; userRole: string; ipAddress: string; userAgent: string; sessionId: string };

const notifications = () => prisma.notification.count({ where: { type: 'USER_CREATED', createdBy: ctx.userId } });

beforeAll(async () => {
  const username = `ucc_sa_${SUF}`.toLowerCase();
  const id = await createUser(username, 'SUPER_ADMIN', PW);
  userIds.push(id);
  ctx = { userId: username, userSub: id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'ucc' };
});
afterEach(() => { failOn.clear(); });
afterAll(async () => {
  await cleanupAll([
    ['notifications', () => prisma.notification.deleteMany({ where: { createdBy: ctx.userId } })],
    ['users + sessions + history', () => deleteUsers(userIds)],
  ]);
});

describe('userService.create: user + password history + USER_CREATED, one transaction', () => {
  it('USER_CREATED fails → no account, no password history, no notification', async () => {
    const username = await validUserId();
    const data = { username, fullName: 'Atomic Create', department: 'QA', role: 'OPERATOR', password: PW };

    failOn.add('USER_CREATED');
    await expect(userService.create({ ...data }, ctx)).rejects.toThrow('simulated: the USER_CREATED audit write failed');
    failOn.clear();
    expect(await prisma.user.findUnique({ where: { username } })).toBeNull();
    expect(await prisma.passwordHistory.count({ where: { user: { username } } })).toBe(0);
    expect(await notifications()).toBe(0);

    const created = await userService.create({ ...data }, ctx);
    userIds.push(created.id);
    expect(created).toMatchObject({ username, role: 'OPERATOR', department: 'QA', status: 'ENABLED' });
    expect(await prisma.passwordHistory.count({ where: { userId: created.id } })).toBe(1);
    const rows = await prisma.auditTrail.findMany({ where: { action: 'USER_CREATED', targetId: created.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].afterValue).toMatchObject({ username, department: 'QA', role: 'OPERATOR' });
    expect(await notifications()).toBe(1);
  });
});
