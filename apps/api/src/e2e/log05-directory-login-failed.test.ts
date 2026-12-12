/**
 * LOG-05 (security audit 2026-12-10): a refused sign-in of a company-directory (LDAP) account
 * writes LOGIN_FAILED, with the reason, and still counts nothing (a directory account is never
 * locked by the app). The answers the caller sees are unchanged. No directory exists here: the
 * two ldapService calls are spied, as in modules/auth/__tests__/directory-accounts.e2e.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { ldapService } from '../modules/ldap/ldap.service.js';
import { runSuffix, createRole, createUser, deleteUsers, deleteRoles, cleanupAll } from './support/owned-fixtures.js';

const S = runSuffix();
const ROLE = `LOG05_${S}`;
const DIRPW = 'Directory#Pass2031';
const LOCALPW = 'Log05Local@2026x';
const SENTINEL = 'LDAP_EXTERNAL_AUTH';

let app: FastifyInstance;
const ids: string[] = [];

function directory(opts: { enabled?: boolean; down?: boolean } = {}) {
  vi.spyOn(ldapService, 'getConfig').mockResolvedValue({ enabled: opts.enabled ?? true, syncAttributes: false, roleMappings: [], defaultRole: 'OPERATOR' } as never);
  vi.spyOn(ldapService, 'authenticateUser').mockImplementation(async (username: string, password: string) => {
    if (opts.down) throw new Error('connect ECONNREFUSED 10.0.0.9:389');
    return (password === DIRPW ? { success: true, userDn: `cn=${username}`, attributes: { fullName: '', email: '', department: '' }, groups: [] } : null) as never;
  });
}

async function account(tag: string, extra: Record<string, unknown> = {}, ldap = true): Promise<string> {
  const username = `log05_${tag}_${S}`.toLowerCase();
  const id = await createUser(username, ROLE, LOCALPW, `Log05 ${tag}`);
  ids.push(id);
  await prisma.user.update({ where: { id }, data: { ...(ldap ? { authSource: 'ldap', passwordHash: SENTINEL } : {}), ...extra } as never });
  return username;
}
const login = (username: string, password: string) => app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password, force: true } });
const failedRows = (username: string) => prisma.auditTrail.findMany({ where: { action: 'LOGIN_FAILED', userId: username }, orderBy: { chainPosition: 'asc' } });
const userRow = (username: string) => prisma.user.findUnique({ where: { username } });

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

describe('LOG-05: refused sign-ins of directory accounts are recorded', () => {
  it('the directory refuses the password: same 401, one LOGIN_FAILED per attempt with reason DIRECTORY_REFUSED, nothing counted', async () => {
    directory();
    const u = await account('refused');
    for (let i = 0; i < 6; i++) {
      const res = await login(u, 'Wrong#Directory1');
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ error: 'INVALID_CREDENTIALS', message: 'User ID or password is incorrect.' });
    }
    const rows = await failedRows(u);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({ userRole: ROLE, targetType: 'user', afterValue: { username: u, fullName: 'Log05 refused', reason: 'DIRECTORY_REFUSED' } });
    expect(await userRow(u)).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 0 });
    expect((await login(u, DIRPW)).statusCode).toBe(200);
  });

  it('the directory cannot be asked: same 401 LDAP_ERROR, a row with reason DIRECTORY_ERROR and no directory text', async () => {
    directory({ down: true });
    const u = await account('down');
    const res = await login(u, DIRPW);
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('LDAP_ERROR');
    const rows = await failedRows(u);
    expect(rows).toHaveLength(1);
    expect(rows[0].afterValue).toEqual({ username: u, fullName: 'Log05 down', reason: 'DIRECTORY_ERROR' });
    expect(JSON.stringify(rows[0], (_k, v) => (typeof v === 'bigint' ? String(v) : v))).not.toContain('ECONNREFUSED');
  });

  it('a directory account with directory sign-in switched off: same 401, a row with reason NO_LOCAL_PASSWORD', async () => {
    directory({ enabled: false });
    const u = await account('off');
    const res = await login(u, DIRPW);
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('INVALID_CREDENTIALS');
    expect((await failedRows(u)).map((r) => (r.afterValue as { reason?: string }).reason)).toEqual(['NO_LOCAL_PASSWORD']);
  });

  it('a LOCKED directory account: the lock answer, and the refused password is recorded too', async () => {
    directory();
    const u = await account('locked', { status: 'LOCKED', lockedAt: new Date() });
    const res = await login(u, 'Wrong#Directory1');
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('ACCOUNT_LOCKED');
    expect((await failedRows(u)).map((r) => (r.afterValue as { reason?: string }).reason)).toEqual(['DIRECTORY_REFUSED']);
  });

  it('a local account keeps the row it always had (no reason field)', async () => {
    directory({ enabled: false });
    const u = await account('local', {}, false);
    expect((await login(u, 'Wrong#Local1')).statusCode).toBe(401);
    const rows = await failedRows(u);
    expect(rows).toHaveLength(1);
    expect(rows[0].afterValue).toEqual({ username: u, fullName: 'Log05 local' });
    expect((await userRow(u))?.failedLoginAttempts).toBe(1);
  });
});
