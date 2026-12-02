/**
 * A password reset never lifts a lock (operator decision 2026-12-02, "refuse
 * them too"): Unlock is the ONLY way out of a lock.
 *
 * An administrator's Reset Password and approving a forgot-password request
 * both set a temporary password AND turned a LOCKED account back on. Both now
 * answer 409 ACCOUNT_LOCKED_USE_UNLOCK "This account is locked. Use Unlock."
 * BEFORE the signature: no password asked, no REAUTH_* row, nothing written,
 * the request stays PENDING. Rejecting the request still works. The queue the
 * reset-requests page reads says which requests are for a locked account.
 * (The admin-request Forgot Password path: admin-requests.coverage.test.ts.)
 *
 * Real routes, plugin and test DB; owned roles and users only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, authGet, authPost } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import { runSuffix, createUser, deleteUsers, deleteRoles, cleanupAll, addReauth, removeReauth, type ReauthGrant } from '../../../e2e/support/owned-fixtures.js';
import { makeRole, auditFor } from './support/cva-fixtures.js';

const SUF = runSuffix();
const PW = 'LrrUser@2026xY';
const TEMP = 'LrrTemp#2031kQ';
const REASON = 'Forgot the password';
const R_ADM = `LRR_AD_${SUF}`;
const R_OP = `LRR_OP_${SUF}`;
const LOCKED_ANSWER = { error: 'ACCOUNT_LOCKED_USE_UNLOCK', message: 'This account is locked. Use Unlock.' };
let app: FastifyInstance;
let adminId = '';
let adminTok = '';
let reauthAdded: ReauthGrant = [];
const users: Record<string, string> = {};

async function lockedAccount(tag: string) {
  const username = `lrr_${tag}_${SUF}`.toLowerCase();
  users[username] = await createUser(username, R_OP, PW);
  await prisma.user.update({ where: { username }, data: { department: 'QA', status: 'LOCKED', failedLoginAttempts: 5, lockedAt: new Date() } });
  return username;
}
const row = (username: string) => prisma.user.findUniqueOrThrow({ where: { username } });
const signatures = () => prisma.auditTrail.count({ where: { action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] }, targetId: adminId } });
const queueEntry = async (requestId: string) =>
  ((await authGet(app, '/api/users/reset-requests', adminTok)).json().data as Array<{ id: string; accountLocked?: boolean }>).find((r) => r.id === requestId);

beforeAll(async () => {
  await makeRole(R_ADM, 5, ['USER_READ', 'USER_RESET_PASSWORD', 'USER_UNLOCK']);
  await makeRole(R_OP, 2, ['USER_READ']);
  // Every gate here is signed for the admin role, so a refusal that came AFTER
  // the gate would answer 401 REAUTH_REQUIRED instead of 409.
  reauthAdded = await addReauth([['RESET_PASSWORD', R_ADM], ['PROCESS_RESET_REQUEST', R_ADM], ['UNLOCK_USER', R_ADM]]);
  app = await buildApp([]);
  const admin = `lrr_admin_${SUF}`.toLowerCase();
  adminId = await createUser(admin, R_ADM, PW);
  users[admin] = adminId;
  adminTok = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: admin, password: PW, force: true } })).json().token;
}, 60_000);

afterAll(async () => {
  const ids = Object.values(users);
  await cleanupAll([
    ['reauth', () => removeReauth(reauthAdded)],
    ['reset requests', () => prisma.passwordResetRequest.deleteMany({ where: { userId: { in: ids } } })],
    ['notifications', () => prisma.notification.deleteMany({ where: { OR: [{ targetUserId: { in: Object.keys(users) } }, { forUserId: { in: Object.keys(users) } }] } })],
    ['users', () => deleteUsers(ids)],
    ['roles', () => deleteRoles([R_ADM, R_OP])],
    ['app', async () => { await app?.close(); }],
  ]);
}, 60_000);

describe('a password reset never lifts a lock', () => {
  it('Reset Password on a LOCKED account: 409 before the signature, nothing written; after Unlock it works', async () => {
    const u = await lockedAccount('reset');
    const before = await row(u);
    const sigs = await signatures();
    const res = await authPost(app, `/api/users/${users[u]}/reset-password`, adminTok, { newPassword: TEMP, reason: REASON });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual(LOCKED_ANSWER);
    expect(await row(u)).toEqual(before);
    expect(await signatures()).toBe(sigs);
    expect(await auditFor('PASSWORD_RESET', users[u])).toBeNull();

    expect((await authPost(app, `/api/users/${users[u]}/unlock`, adminTok, { newPassword: TEMP, reason: REASON }, PW)).statusCode).toBe(200);
    const after = await authPost(app, `/api/users/${users[u]}/reset-password`, adminTok, { newPassword: 'LrrTemp#2032kQ', reason: REASON }, PW);
    expect(after.statusCode).toBe(200);
    expect(await auditFor('PASSWORD_RESET', users[u])).not.toBeNull();
  });

  it('approving a forgot-password request for a LOCKED account: 409 before the signature, request stays PENDING; the queue says so; Reject works', async () => {
    const u = await lockedAccount('req');
    const req = await prisma.passwordResetRequest.create({ data: { userId: users[u], status: 'PENDING' } });
    expect(await queueEntry(req.id)).toMatchObject({ accountLocked: true });

    const before = await row(u);
    const sigs = await signatures();
    const approve = await authPost(app, `/api/users/reset-requests/${req.id}/process`, adminTok, { action: 'approve', newPassword: TEMP, notes: 'approve it' });
    expect(approve.statusCode).toBe(409);
    expect(approve.json()).toEqual(LOCKED_ANSWER);
    expect(await prisma.passwordResetRequest.findUniqueOrThrow({ where: { id: req.id } })).toMatchObject({ status: 'PENDING', processedBy: null });
    expect(await row(u)).toEqual(before);
    expect(await signatures()).toBe(sigs);
    expect(await auditFor('PASSWORD_RESET_REQUEST_APPROVED', users[u])).toBeNull();

    // Reject stays possible (signed as usual); the account stays LOCKED.
    const reject = await authPost(app, `/api/users/reset-requests/${req.id}/process`, adminTok, { action: 'reject', notes: 'Locked: use Unlock' }, PW);
    expect(reject.statusCode).toBe(200);
    expect((await prisma.passwordResetRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('REJECTED');
    expect((await row(u)).status).toBe('LOCKED');
  });

  it('the public forgot-password form answers a LOCKED account exactly like any other (reveals nothing) and files the request', async () => {
    const u = await lockedAccount('public');
    const ask = (username: string) => app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { username } });
    const locked = await ask(u);
    const unknown = await ask(`lrr_nobody_${SUF}`);
    expect(locked.statusCode).toBe(200);
    expect(locked.json()).toEqual(unknown.json());
    const filed = await prisma.passwordResetRequest.findFirst({ where: { userId: users[u], status: 'PENDING' } });
    expect(filed).not.toBeNull();
    // ...which the administrator can only reject: the queue flags it.
    expect(await queueEntry(filed!.id)).toMatchObject({ accountLocked: true });
  });

  it('once unlocked, the same kind of request is approvable again and the queue no longer flags it', async () => {
    const u = await lockedAccount('later');
    expect((await authPost(app, `/api/users/${users[u]}/unlock`, adminTok, { newPassword: TEMP, reason: REASON }, PW)).statusCode).toBe(200);
    const req = await prisma.passwordResetRequest.create({ data: { userId: users[u], status: 'PENDING' } });
    expect(await queueEntry(req.id)).toMatchObject({ accountLocked: false });
    const approve = await authPost(app, `/api/users/reset-requests/${req.id}/process`, adminTok, { action: 'approve', newPassword: 'LrrTemp#2033kQ', notes: 'approve it' }, PW);
    expect(approve.statusCode).toBe(200);
    expect((await prisma.passwordResetRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('APPROVED');
  });
});
