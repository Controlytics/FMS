/**
 * An administrator locks an account (operator decision 2026-12-02).
 *
 * POST /api/users/:id/lock — the "Lock / Unlock Accounts" permission
 * (USER_UNLOCK), a mandatory reason, signed per the LOCK_USER row of the re-auth
 * policy. ENABLED accounts only; never a Super Admin, never your own. The lock
 * and its ACCOUNT_LOCKED_BY_ADMIN audit row (with the reason) commit together;
 * the sessions end at once; the usual lock notifications go out. It stays
 * LOCKED until an administrator unlocks it, and sign-in answers the ONE lock
 * message whatever the cause.
 *
 * Real routes, plugin and test DB; owned roles and users only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, authGet, authPost } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import { runSuffix, createUser, deleteUsers, deleteRoles, cleanupAll, addReauth, removeReauth, type ReauthGrant } from '../../../e2e/support/owned-fixtures.js';
import { makeRole, auditFor, expectChained } from './support/cva-fixtures.js';

const SUF = runSuffix();
const PW = 'UlkUser@2026xY';
const REASON = 'Suspected shared password';
const R_ADM = `ULK_AD_${SUF}`;   // may lock / unlock (level 5)
const R_OP = `ULK_OP_${SUF}`;    // a target (level 2)
const R_HIGH = `ULK_HI_${SUF}`;  // above the admin (level 7)
const R_NONE = `ULK_NO_${SUF}`;  // no lock permission
const LOCKED_SIGN_IN = { error: 'ACCOUNT_LOCKED', message: 'Your account is locked. Contact administrator.' };

let app: FastifyInstance;
let adminId = '';
let adminTok = '';
let reauthAdded: ReauthGrant = [];
const users: Record<string, string> = {};

async function mk(tag: string, role: string, extra: Record<string, unknown> = {}) {
  const username = `ulk_${tag}_${SUF}`.toLowerCase();
  users[username] = await createUser(username, role, PW);
  await prisma.user.update({ where: { username }, data: { department: 'QA', ...extra } as any });
  return username;
}
const signIn = (username: string, password = PW) =>
  app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password, force: true } });
const row = (username: string) => prisma.user.findUniqueOrThrow({ where: { username } });
const signatures = () => prisma.auditTrail.count({ where: { action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] }, targetId: adminId } });

beforeAll(async () => {
  await makeRole(R_ADM, 5, ['USER_READ', 'USER_UNLOCK', 'USER_ENABLE_DISABLE']);
  await makeRole(R_OP, 2, ['USER_READ']);
  await makeRole(R_HIGH, 7, ['USER_READ']);
  await makeRole(R_NONE, 5, ['USER_READ']);
  // LOCK_USER signed for the admin role: a refusal that came AFTER the gate would
  // answer 401 REAUTH_REQUIRED instead of its own code.
  reauthAdded = await addReauth([['LOCK_USER', R_ADM]]);
  app = await buildApp([]);
  const admin = await mk('admin', R_ADM);
  adminId = users[admin];
  adminTok = (await signIn(admin)).json().token;
}, 60_000);

afterAll(async () => {
  const names = Object.keys(users);
  await cleanupAll([
    ['reauth', () => removeReauth(reauthAdded)],
    ['notifications', () => prisma.notification.deleteMany({ where: { OR: [{ targetUserId: { in: names } }, { forUserId: { in: names } }] } })],
    ['users', () => deleteUsers(Object.values(users))],
    ['roles', () => deleteRoles([R_ADM, R_OP, R_HIGH, R_NONE])],
    ['app', async () => { await app?.close(); }],
  ]);
}, 60_000);

describe('an administrator\'s Lock', () => {
  it('locks an ENABLED account: sessions end, audited with the reason (chained), notified; sign-in gives the one lock message; Unlock lets them back', async () => {
    const u = await mk('target', R_OP);
    const userTok = (await signIn(u)).json().token;
    expect((await authGet(app, '/api/auth/me', userTok)).statusCode).toBe(200);

    // LOCK_USER is in the policy for this role: no password → asked for one.
    const unsigned = await authPost(app, `/api/users/${users[u]}/lock`, adminTok, { reason: REASON });
    expect(unsigned.statusCode).toBe(401);
    expect(unsigned.json().error).toBe('REAUTH_REQUIRED');
    expect((await row(u)).status).toBe('ENABLED');

    const res = await authPost(app, `/api/users/${users[u]}/lock`, adminTok, { reason: `  ${REASON}  ` }, PW);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, message: 'Account locked. It stays locked until an administrator unlocks it.' });

    const locked = await row(u);
    expect(locked).toMatchObject({ status: 'LOCKED' });
    expect(locked.lockedAt).toBeInstanceOf(Date);
    // The session ended at once (not after the 30 s auth cache).
    expect((await authGet(app, '/api/auth/me', userTok)).statusCode).toBe(401);
    expect(await prisma.session.count({ where: { userId: users[u], isActive: true } })).toBe(0);

    const audit = await auditFor('ACCOUNT_LOCKED_BY_ADMIN', users[u]);
    expect(audit).toMatchObject({ userId: `ulk_admin_${SUF}`.toLowerCase(), userRole: R_ADM, reason: REASON, signatureMeaning: 'User account locked by administrator' });
    expect(audit?.beforeValue).toMatchObject({ status: 'ENABLED' });
    expect(audit?.afterValue).toMatchObject({ status: 'LOCKED' });
    expect(audit?.signatureAuditId).toBeTruthy(); // linked to the LOCK_USER signature
    await expectChained(audit);
    // Not the failed-attempts action: the trail tells the two causes apart.
    expect(await auditFor('ACCOUNT_LOCKED', users[u])).toBeNull();
    expect(await prisma.notification.count({ where: { type: 'ACCOUNT_LOCKED', targetUserId: u } })).toBe(2);

    // The correct password meets the same answer as a lock from failed attempts.
    const blocked = await signIn(u);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toEqual(LOCKED_SIGN_IN);

    // Enable is not the way out; Unlock is.
    const enable = await authPost(app, `/api/users/${users[u]}/enable`, adminTok, { reason: REASON }, PW);
    expect(enable.statusCode).toBe(409);
    expect(enable.json().error).toBe('ACCOUNT_LOCKED_USE_UNLOCK');
    const unlock = await authPost(app, `/api/users/${users[u]}/unlock`, adminTok, { newPassword: 'UlkTemp#2031kQ', reason: REASON }, PW);
    expect(unlock.statusCode).toBe(200);
    expect((await signIn(u, 'UlkTemp#2031kQ')).statusCode).toBe(200);
  });

  it('refuses, BEFORE the signature and without writing anything: own account, Super Admin, above the caller, not ENABLED, unknown, no reason', async () => {
    const sa = await mk('sa', 'SUPER_ADMIN');
    const high = await mk('high', R_HIGH);
    const peer = await mk('peer', R_ADM); // WAPT-07: the caller's own rank
    const disabled = await mk('disabled', R_OP, { status: 'DISABLED' });
    const lockedAlready = await mk('locked', R_OP, { status: 'LOCKED', failedLoginAttempts: 5 });
    const plain = await mk('plain', R_OP);
    const sigsBefore = await signatures();
    const cases: Array<[string, Record<string, unknown>, number, string | RegExp]> = [
      [adminId, { reason: REASON }, 400, 'You cannot lock your own account'],
      [users[sa], { reason: REASON }, 403, 'A Super Admin account cannot be locked'],
      [users[high], { reason: REASON }, 403, /Only a higher role can manage this account/],
      [users[peer], { reason: REASON }, 403, /Only a higher role can manage this account/],
      [users[disabled], { reason: REASON }, 409, 'Only an enabled account can be locked (this one is DISABLED).'],
      [users[lockedAlready], { reason: REASON }, 409, 'Only an enabled account can be locked (this one is LOCKED).'],
      ['00000000-0000-4000-8000-000000000000', { reason: REASON }, 404, 'User not found'],
      [users[plain], { reason: 'abc' }, 400, /reason/i],
    ];
    for (const [id, body, status, message] of cases) {
      const res = await authPost(app, `/api/users/${id}/lock`, adminTok, body);
      expect(res.statusCode, `${id} ${JSON.stringify(body)}`).toBe(status);
      expect(res.json().message).toMatch(message);
    }
    expect(await signatures()).toBe(sigsBefore);
    expect((await row(plain)).status).toBe('ENABLED');
    expect((await row(disabled)).status).toBe('DISABLED');
    for (const u of [sa, high, peer, plain, disabled]) expect(await auditFor('ACCOUNT_LOCKED_BY_ADMIN', users[u])).toBeNull();
  });

  it('needs the Lock / Unlock permission', async () => {
    const noPerm = await mk('noperm', R_NONE);
    const tok = (await signIn(noPerm)).json().token;
    const target = await mk('target2', R_OP);
    const res = await authPost(app, `/api/users/${users[target]}/lock`, tok, { reason: REASON }, PW);
    expect(res.statusCode).toBe(403);
    expect((await row(target)).status).toBe('ENABLED');
  });
});
