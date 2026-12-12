/**
 * AUTH-02 (security audit 2026-12-10; operator 2026-12-11 "Same answer always"): a DISABLED account
 * answers 403 ACCOUNT_DISABLED to every password, right or wrong. Before, a wrong password answered
 * 401 "incorrect" and the right one 403 "disabled", and nothing was counted: an unlimited password
 * oracle, and Enable keeps the password. A refused password is still recorded (LOGIN_FAILED) and is
 * never counted; a directory account's attributes are not synced while it is disabled. Enable is
 * unchanged. EXPIRED keeps the F7 answer (401 to a wrong password).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { ldapService } from '../modules/ldap/ldap.service.js';
import { runSuffix, createRole, createUser, deleteUsers, deleteRoles, cleanupAll } from './support/owned-fixtures.js';

const S = runSuffix();
const ROLE = `AUTH02_${S}`;
const PW = 'Auth02Local@2026x';
const DIRPW = 'Directory#Pass2031';
const SENTINEL = 'LDAP_EXTERNAL_AUTH';
const DISABLED_ANSWER = { error: 'ACCOUNT_DISABLED', message: 'Your account has been disabled. Contact administrator.' };

let app: FastifyInstance;
const ids: string[] = [];

async function account(tag: string, extra: Record<string, unknown> = {}, role = ROLE): Promise<{ username: string; id: string }> {
  const username = `auth02_${tag}_${S}`.toLowerCase();
  const id = await createUser(username, role, PW, `Auth02 ${tag}`);
  ids.push(id);
  if (Object.keys(extra).length) await prisma.user.update({ where: { id }, data: extra as never });
  return { username, id };
}
const login = (username: string, password: string) =>
  app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password, force: true } });
const failedRows = (username: string) =>
  prisma.auditTrail.findMany({ where: { action: 'LOGIN_FAILED', userId: username }, orderBy: { chainPosition: 'asc' } });
const userRow = (id: string) => prisma.user.findUnique({ where: { id } });
const sessions = (id: string) => prisma.session.count({ where: { userId: id } });

beforeAll(async () => {
  await createRole(ROLE, ['USER_READ']);
  app = await buildApp();
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => {
  await cleanupAll([
    ['users', () => deleteUsers(ids)],
    ['roles', () => deleteRoles([ROLE])],
    ['app', () => app?.close()],
  ]);
});

describe('AUTH-02: a disabled account gives every password the same answer', () => {
  it('a wrong password answers exactly what the right one does: 403 ACCOUNT_DISABLED, no session, nothing counted', async () => {
    const { username, id } = await account('local', { status: 'DISABLED', failedLoginAttempts: 2 });
    const wrong = await login(username, 'Nope@12345');
    const right = await login(username, PW);
    expect(wrong.statusCode).toBe(403);
    expect(right.statusCode).toBe(403);
    expect(wrong.json()).toEqual(DISABLED_ANSWER);
    expect(right.json()).toEqual(DISABLED_ANSWER);
    expect(await sessions(id)).toBe(0);
    expect(await userRow(id)).toMatchObject({ status: 'DISABLED', failedLoginAttempts: 2 });
    // Only the refused password is recorded; the right one writes no failure row.
    const rows = await failedRows(username);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userRole: ROLE, targetType: 'user', targetId: id });
  });

  it('many wrong passwords: still the same answer, never LOCKED, the counter never moves', async () => {
    const { username, id } = await account('many', { status: 'DISABLED' });
    for (let i = 0; i < 8; i++) {
      const res = await login(username, `Wrong@${i}2345`);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual(DISABLED_ANSWER);
    }
    expect(await userRow(id)).toMatchObject({ status: 'DISABLED', failedLoginAttempts: 0, lockedAt: null });
    expect(await failedRows(username)).toHaveLength(8);
  });

  it('a disabled SUPER_ADMIN account gets the same answer too (no role is exempt)', async () => {
    const { username } = await account('sa', { status: 'DISABLED' }, 'SUPER_ADMIN');
    const wrong = await login(username, 'Nope@12345');
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json()).toEqual(DISABLED_ANSWER);
  });

  it('a disabled directory account: the same answer to a refused and to the right directory password; no attribute sync', async () => {
    vi.spyOn(ldapService, 'getConfig').mockResolvedValue({ enabled: true, syncAttributes: true, roleMappings: [], defaultRole: 'OPERATOR' } as never);
    vi.spyOn(ldapService, 'authenticateUser').mockImplementation(async (u: string, p: string) =>
      (p === DIRPW ? { success: true, userDn: `cn=${u}`, attributes: { fullName: 'Changed', email: '', department: '' }, groups: [] } : null) as never);
    const sync = vi.spyOn(ldapService, 'syncUserAttributes');
    const { username, id } = await account('dir', { status: 'DISABLED', authSource: 'ldap', passwordHash: SENTINEL });

    const refused = await login(username, 'Wrong#Directory1');
    const right = await login(username, DIRPW);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual(DISABLED_ANSWER);
    expect(right.json()).toEqual(DISABLED_ANSWER);
    expect(sync).not.toHaveBeenCalled();
    expect((await failedRows(username)).map((r) => (r.afterValue as { reason?: string }).reason)).toEqual(['DIRECTORY_REFUSED']);
    expect((await userRow(id))?.fullName).toBe('Auth02 dir');
  });

  it('Enable is unchanged: once ENABLED again, the user signs in with their own password', async () => {
    const { username, id } = await account('back', { status: 'DISABLED' });
    expect((await login(username, PW)).statusCode).toBe(403);
    await prisma.user.update({ where: { id }, data: { status: 'ENABLED' } });
    expect((await login(username, PW)).statusCode).toBe(200);
  });

  it('EXPIRED keeps the F7 answer: a wrong password is the plain 401', async () => {
    const { username } = await account('expired', { status: 'EXPIRED' });
    const res = await login(username, 'Nope@12345');
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('INVALID_CREDENTIALS');
  });
});
