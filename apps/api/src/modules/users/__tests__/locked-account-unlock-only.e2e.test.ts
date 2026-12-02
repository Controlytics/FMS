/**
 * Unlock is the ONLY way out of a lock (operator decision 2026-12-02).
 *
 * Enable, Disable and an edit of the status all refuse a LOCKED account with
 * 409 ACCOUNT_LOCKED_USE_UNLOCK "This account is locked. Use Unlock.", before
 * the signature (D03-09): no password asked, no REAUTH_* row, nothing written.
 *
 * Replaces enable-clears-lockout.e2e.test.ts. Earlier on 2026-12-02 Enable (or
 * an edit to ENABLED) was how a locked person got back in, and it cleared the
 * lockout counters (`lockResetOnEnable`); Disable turned a lock into "disabled",
 * which Enable then lifted. Both doors are shut; Unlock clears the lock (with a
 * temporary password), after which Enable / Disable work as before.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, authPost, authPut } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import { runSuffix, createUser, deleteUsers, deleteRoles, cleanupAll, addReauth, removeReauth, type ReauthGrant } from '../../../e2e/support/owned-fixtures.js';
import { makeRole } from './support/cva-fixtures.js';

const SUF = runSuffix();
const PW = 'LuoUser@2026xY';
const REASON = 'Identity confirmed by phone';
const R_ADM = `LUO_AD_${SUF}`;
const R_OP = `LUO_OP_${SUF}`;
const LOCKED_ANSWER = { error: 'ACCOUNT_LOCKED_USE_UNLOCK', message: 'This account is locked. Use Unlock.' };
let app: FastifyInstance;
let adminId = '';
let adminTok = '';
let reauthAdded: ReauthGrant = [];
const userIds: string[] = [];

async function account(tag: string, status: 'LOCKED' | 'DISABLED' | 'ENABLED') {
  const username = `luo_${tag}_${SUF}`.toLowerCase();
  const id = await createUser(username, R_OP, PW);
  userIds.push(id);
  await prisma.user.update({
    where: { id },
    data: { status, department: 'QA', ...(status === 'LOCKED' ? { failedLoginAttempts: 5, lockedAt: new Date() } : {}) },
  });
  return { id, username };
}
const row = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
const auditCount = (action: string, targetId: string) => prisma.auditTrail.count({ where: { action, targetId } });
const signatures = () => prisma.auditTrail.count({ where: { action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] }, targetId: adminId } });

beforeAll(async () => {
  await makeRole(R_ADM, 5, ['USER_READ', 'USER_UPDATE', 'USER_ENABLE_DISABLE', 'USER_UNLOCK']);
  await makeRole(R_OP, 2, ['USER_READ']);
  // The policy signs Enable / Disable for this role, so a refusal that came
  // AFTER the gate would answer 401 REAUTH_REQUIRED instead of 409.
  reauthAdded = await addReauth([['ENABLE_USER', R_ADM], ['DISABLE_USER', R_ADM]]);
  app = await buildApp([]);
  const admin = `luo_admin_${SUF}`.toLowerCase();
  adminId = await createUser(admin, R_ADM, PW);
  userIds.push(adminId);
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: admin, password: PW, force: true } });
  adminTok = res.json().token;
}, 60_000);

afterAll(async () => {
  await cleanupAll([
    ['reauth', () => removeReauth(reauthAdded)],
    ['users', () => deleteUsers(userIds)],
    ['roles', () => deleteRoles([R_ADM, R_OP])],
    ['app', async () => { await app?.close(); }],
  ]);
}, 60_000);

describe('a LOCKED account leaves its lock only through Unlock', () => {
  it('Enable, Disable and an edit of the status are refused (409) before the signature; nothing changes', async () => {
    const u = await account('lk', 'LOCKED');
    const before = await row(u.id);
    const sigsBefore = await signatures();
    for (const res of [
      await authPost(app, `/api/users/${u.id}/enable`, adminTok, { reason: REASON }),
      await authPost(app, `/api/users/${u.id}/disable`, adminTok, { reason: REASON }),
      await authPut(app, `/api/users/${u.id}`, adminTok, { status: 'ENABLED', reason: REASON }),
      await authPut(app, `/api/users/${u.id}`, adminTok, { status: 'DISABLED', reason: REASON }),
    ]) {
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual(LOCKED_ANSWER);
    }
    expect(await row(u.id)).toEqual(before);
    expect(await signatures()).toBe(sigsBefore);
    for (const action of ['USER_ENABLED', 'USER_DISABLED', 'USER_UPDATED']) expect(await auditCount(action, u.id)).toBe(0);
  });

  it('an edit that leaves the status alone still works on a LOCKED account; it stays LOCKED', async () => {
    const u = await account('ed', 'LOCKED');
    const res = await authPut(app, `/api/users/${u.id}`, adminTok, { fullName: 'Renamed While Locked', reason: REASON }, PW);
    expect(res.statusCode).toBe(200);
    expect(await row(u.id)).toMatchObject({ fullName: 'Renamed While Locked', status: 'LOCKED', failedLoginAttempts: 5 });
  });

  it('after Unlock, Disable and Enable work as before', async () => {
    const u = await account('ul', 'LOCKED');
    const unlock = await authPost(app, `/api/users/${u.id}/unlock`, adminTok, { newPassword: 'LuoTemp#2031kQ', reason: REASON }, PW);
    expect(unlock.statusCode).toBe(200);
    expect(await row(u.id)).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 0, lockedAt: null });
    expect((await authPost(app, `/api/users/${u.id}/disable`, adminTok, { reason: REASON }, PW)).statusCode).toBe(200);
    expect((await row(u.id)).status).toBe('DISABLED');
    expect((await authPost(app, `/api/users/${u.id}/enable`, adminTok, { reason: REASON }, PW)).statusCode).toBe(200);
    expect((await row(u.id)).status).toBe('ENABLED');
  });

  it('Enable on a DISABLED account is unchanged: only the status moves, the audit row as before', async () => {
    const u = await account('di', 'DISABLED');
    expect((await authPost(app, `/api/users/${u.id}/enable`, adminTok, { reason: REASON }, PW)).statusCode).toBe(200);
    expect((await row(u.id)).status).toBe('ENABLED');
    const audit = await prisma.auditTrail.findFirst({ where: { action: 'USER_ENABLED', targetId: u.id }, orderBy: { chainPosition: 'desc' } });
    expect(audit?.afterValue).toEqual({ username: u.username, status: 'ENABLED' });
    expect(audit?.reason).toBe(REASON);
  });
});
