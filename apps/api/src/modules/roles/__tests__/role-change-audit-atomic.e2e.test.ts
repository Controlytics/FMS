/**
 * No role change commits without its audit row (2026-12-03, the
 * audit-in-transaction sweep; same class as
 * modules/users/__tests__/user-change-audit-atomic.e2e.test.ts).
 *
 * Role create / update / delete used to commit the change and THEN write
 * ROLE_CREATED / ROLE_UPDATED / ROLE_DELETED on its own: an audit write that
 * failed left a committed role (or a permission change, or a deleted role with
 * its role_configs row) with no §11 record. Each now writes the row through the
 * change's own transaction.
 *
 * Against the real database: the audit write is made to fail (the audit module
 * is wrapped; every other call goes to the real auditLog) and the role and its
 * role_configs row must be exactly as before; with the audit working, the same
 * call commits with exactly one audit row.
 *
 * Owns: one custom role (unique name) and its role_configs row.
 */
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';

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
import { roleService } from '../role.service.js';
import { cleanupAll, deleteRoles, runSuffix } from '../../../e2e/support/owned-fixtures.js';

const S = runSuffix();
const NAME = `ACA_ROLE_${S}`; // <= 20 chars (audit_trail.user_role)
const REASON = 'Atomic audit test reason';
const ctx = { userId: `aca_role_sa_${S}`.toLowerCase(), userSub: 'aca-role', userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'aca-role-session' };

const snapshot = async () => ({
  role: await prisma.role.findUnique({ where: { name: NAME } }),
  roleConfig: await prisma.roleConfig.findUnique({ where: { role: NAME } }),
});
const audit = (action: string) => prisma.auditTrail.count({ where: { action, targetId: NAME } });

async function expectNothingChanges(action: string, call: () => Promise<unknown>) {
  const before = await snapshot();
  failOn.add(action);
  try {
    await expect(call()).rejects.toThrow(`simulated: the ${action} audit write failed`);
  } finally {
    failOn.delete(action);
  }
  expect(await snapshot()).toEqual(before);
  expect(await audit(action)).toBe(0);
}

afterEach(() => { failOn.clear(); });
afterAll(async () => {
  await cleanupAll([['role + role_configs', () => deleteRoles([NAME])]]);
});

describe('role changes and their audit rows commit together', () => {
  it('create', async () => {
    const body = { name: NAME, displayName: 'Aca role', hierarchyLevel: 1, permissions: [] };
    await expectNothingChanges('ROLE_CREATED', () => roleService.create(body, ctx, REASON));
    expect((await snapshot()).role).toBeNull();

    await roleService.create(body, ctx, REASON);
    expect((await snapshot()).role).toMatchObject({ name: NAME, displayName: 'Aca role' });
    expect(await audit('ROLE_CREATED')).toBe(1);
  });

  it('update (permissions included)', async () => {
    const body = { displayName: 'Aca role renamed', permissions: ['USER_READ'] };
    await expectNothingChanges('ROLE_UPDATED', () => roleService.update(NAME, body, ctx, REASON));

    await roleService.update(NAME, body, ctx, REASON);
    expect((await snapshot()).role).toMatchObject({ displayName: 'Aca role renamed', permissions: ['USER_READ'] });
    expect(await audit('ROLE_UPDATED')).toBe(1);
  });

  it('delete (the role AND its role_configs row survive a failed audit)', async () => {
    await prisma.roleConfig.create({ data: { role: NAME, sidebarItems: ['users'], updatedBy: ctx.userId } });
    await expectNothingChanges('ROLE_DELETED', () => roleService.delete(NAME, ctx, REASON));
    expect(await snapshot()).toMatchObject({ role: { name: NAME }, roleConfig: { role: NAME } });

    await roleService.delete(NAME, ctx, REASON);
    expect(await snapshot()).toEqual({ role: null, roleConfig: null });
    expect(await audit('ROLE_DELETED')).toBe(1);
  });
});
