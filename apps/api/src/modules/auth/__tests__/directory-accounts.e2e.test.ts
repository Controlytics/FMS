/**
 * Company-directory (LDAP) accounts end to end (2026-12-02, operator decision B).
 *
 * ONE rule, password-check.ts isDirectoryManaged: authSource 'ldap', not
 * SUPER_ADMIN, LDAP on. Such an account's password belongs to the directory, so
 * the app never stores, resets, expires or forces a change of it:
 *  - login / GET /api/auth/me report `directoryManaged` and never send it to a
 *    change-password page; the auth plugin skips its expiry + forced-change gates;
 *  - change-password, Reset Password, an approved reset request and an approved
 *    Forgot Password admin request are refused (409 PASSWORD_MANAGED_BY_DIRECTORY),
 *    the admin ones BEFORE the signature;
 *  - Unlock (and an approved Unlock admin request) clears the lock and nothing
 *    else — no temporary password, no forced change;
 *  - LDAP switched off → the same account is a local one again.
 * No directory exists here: the two ldapService calls are spied (restored after
 * each test); everything else — routes, plugin, DB, audit — is real.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, authGet, authPost, internalErrors } from '../../../e2e/test-helper.js';
import adminRequestRoutes from '../../admin-requests/routes.js';
import { prisma } from '../../../lib/prisma.js';
import { invalidateUserAuthCache } from '../../../plugins/auth.js';
import { ldapService } from '../../ldap/ldap.service.js';
import { cleanupAll, runSuffix, createUser, deleteUsers, deleteRoles } from '../../../e2e/support/owned-fixtures.js';
import { makeRole, auditFor } from '../../users/__tests__/support/cva-fixtures.js';

const S = runSuffix();
const lc = (s: string) => s.toLowerCase();
const PW = 'CvaDir@2026x';
const DIRPW = 'Directory#Pass2031';
const R_OP = `CVA_DO_${S}`;
const R_ADM = `CVA_DA_${S}`;
/** Holds the unlock / reset permissions but sits BELOW R_ADM in the hierarchy. */
const R_LOW = `CVA_DL_${S}`;
const SENTINEL = 'LDAP_EXTERNAL_AUTH';
const LONG_AGO = new Date(Date.now() - 400 * 86_400_000);

let app: FastifyInstance;
const users: Record<string, string> = {};
const requestIds: string[] = [];
let adminTok = '';
let approverTok = '';

const bound = (username: string) => ({ success: true, userDn: `cn=${username}`, attributes: { fullName: '', email: '', department: '' }, groups: [] });
function directory(enabled = true) {
  vi.spyOn(ldapService, 'getConfig').mockResolvedValue({ enabled, syncAttributes: false, roleMappings: [], defaultRole: 'OPERATOR' } as any);
  return vi.spyOn(ldapService, 'authenticateUser')
    .mockImplementation(async (username: string, password: string) => (password === DIRPW ? bound(username) : null) as any);
}

async function mk(tag: string, role: string, extra: Record<string, unknown> = {}) {
  const username = lc(`cva_da_${tag}_${S}`);
  users[username] = await createUser(username, role, PW, `Dir ${tag}`);
  if (Object.keys(extra).length) await prisma.user.update({ where: { username }, data: extra as any });
  return username;
}
/** An LDAP account: sentinel hash, no local password. */
const mkLdap = (tag: string, extra: Record<string, unknown> = {}) => mk(tag, R_OP, { authSource: 'ldap', passwordHash: SENTINEL, ...extra });

const loginReq = (username: string, password: string) =>
  app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password, force: true } });
const row = (username: string) => prisma.user.findUnique({ where: { username } });

describe('company-directory accounts', () => {
  beforeAll(async () => {
    await makeRole(R_OP, 2, ['USER_READ']);
    await makeRole(R_ADM, 5, ['USER_READ', 'USER_UNLOCK', 'USER_RESET_PASSWORD']);
    await makeRole(R_LOW, 1, ['USER_READ', 'USER_UNLOCK', 'USER_RESET_PASSWORD']);
    app = await buildApp([{ plugin: adminRequestRoutes, prefix: '/api/admin-requests' }]);
    const admin = await mk('admin', R_ADM);
    adminTok = (await loginReq(admin, PW)).json().token;
    const approver = await mk('approver', 'SUPER_ADMIN');
    approverTok = (await loginReq(approver, PW)).json().token;
  }, 60_000);

  afterEach(() => { vi.restoreAllMocks(); internalErrors.length = 0; });

  afterAll(async () => {
    const ids = Object.values(users);
    await cleanupAll([
      ['admin requests', () => prisma.adminRequest.deleteMany({ where: { id: { in: requestIds } } })],
      ['reset requests', () => prisma.passwordResetRequest.deleteMany({ where: { userId: { in: ids } } })],
      ['notifications', () => prisma.notification.deleteMany({ where: { OR: [{ targetUserId: { in: Object.keys(users) } }, { forUserId: { in: Object.keys(users) } }] } })],
      ['users', () => deleteUsers(ids)],
      ['roles', () => deleteRoles([R_OP, R_ADM, R_LOW])],
      ['app', async () => { await app?.close(); }],
    ]);
  }, 60_000);

  describe('sign-in, /me and the auth plugin', () => {
    it('a directory sign-in is never sent to change its password: flags reported false, no expiry, gates skipped', async () => {
      directory();
      // Old local flags (an earlier admin reset) and a password "changed" 400 days ago.
      const u = await mkLdap('signin', { forcePasswordChange: true, isTemporaryPassword: true, passwordChangedAt: LONG_AGO, createdAt: LONG_AGO });
      const res = await loginReq(u, DIRPW);
      expect(res.statusCode).toBe(200);
      expect(res.json().user).toMatchObject({ forcePasswordChange: false, isTemporaryPassword: false, directoryManaged: true });
      expect(await auditFor('PASSWORD_EXPIRED', users[u])).toBeNull();
      // Nothing written: the stored flags stay as they were (the gates skip them).
      expect(await row(u)).toMatchObject({ forcePasswordChange: true, isTemporaryPassword: true });

      const tok = res.json().token;
      const me = await authGet(app, '/api/auth/me', tok);
      expect(me.json()).toMatchObject({ directoryManaged: true, forcePasswordChange: false, isTemporaryPassword: false });
      expect(me.json()).not.toHaveProperty('authSource');
      // A route outside the forced-change allow-list answers normally.
      const list = await authGet(app, `/api/users?search=${u}`, tok);
      expect(list.statusCode).toBe(200);
    });

    it('LDAP switched off: the same kind of account is a local one — its stored password, the expiry and forced-change gates apply', async () => {
      directory(false);
      const u = await mk('ldoff', R_OP, { authSource: 'ldap', forcePasswordChange: true, isTemporaryPassword: true });
      const res = await loginReq(u, PW);
      expect(res.statusCode).toBe(200);
      expect(res.json().user).toMatchObject({ forcePasswordChange: true, directoryManaged: false });
      const tok = res.json().token;
      expect((await authGet(app, '/api/auth/me', tok)).json()).toMatchObject({ directoryManaged: false, forcePasswordChange: true });
      const blocked = await authGet(app, `/api/users?search=${u}`, tok);
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json().error).toBe('FORCE_PASSWORD_CHANGE');
      // ...and its password can be changed here.
      const NEW = 'CvaDirNew#2031q';
      const change = await authPost(app, '/api/auth/change-password', tok, { newPassword: NEW, confirmPassword: NEW });
      expect(change.statusCode).toBe(200);
    });

    it('a SUPER_ADMIN marked ldap is never a directory account', async () => {
      directory();
      const u = await mk('sa', 'SUPER_ADMIN', { authSource: 'ldap' });
      const res = await loginReq(u, PW);
      expect(res.json().user.directoryManaged).toBe(false);
      expect((await authGet(app, '/api/auth/me', res.json().token)).json().directoryManaged).toBe(false);
    });
  });

  describe('change-password', () => {
    it('is refused for a directory account (409), before any comparison: nothing counted, nothing written', async () => {
      directory();
      const u = await mkLdap('cp');
      const tok = (await loginReq(u, DIRPW)).json().token;
      for (const body of [
        { currentPassword: 'Nope@12345', newPassword: 'CvaDirNew#2031q', confirmPassword: 'CvaDirNew#2031q' },
        { currentPassword: DIRPW, newPassword: 'CvaDirNew#2031q', confirmPassword: 'CvaDirNew#2031q' },
      ]) {
        const res = await authPost(app, '/api/auth/change-password', tok, body);
        expect(res.statusCode).toBe(409);
        expect(res.json()).toEqual({ error: 'PASSWORD_MANAGED_BY_DIRECTORY', message: 'This password is managed by the company directory. Change or reset it there.' });
      }
      expect(await row(u)).toMatchObject({ passwordHash: SENTINEL, failedLoginAttempts: 0 });
      expect(await prisma.passwordHistory.count({ where: { userId: users[u] } })).toBe(0);
    });
  });

  describe('administrator actions (users/)', () => {
    it('Unlock clears a directory account\'s lock without a temporary password or a forced change, and audits it', async () => {
      directory();
      const lockedAt = new Date(Date.now() - 3_600_000);
      const u = await mkLdap('unlock', { status: 'LOCKED', failedLoginAttempts: 5, lockedAt });
      invalidateUserAuthCache(users[u]);
      const res = await authPost(app, `/api/users/${users[u]}/unlock`, adminTok, { reason: 'Locked at shift start' }, PW);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true, directoryManaged: true, message: 'Account unlocked. The user signs in with their company directory password.' });
      expect(await row(u)).toMatchObject({
        status: 'ENABLED', failedLoginAttempts: 0, lockedAt: null, lockoutUntil: null,
        passwordHash: SENTINEL, forcePasswordChange: false, isTemporaryPassword: false,
      });
      const audit = await auditFor('ACCOUNT_UNLOCKED', users[u]);
      expect(audit).toMatchObject({ reason: 'Locked at shift start', signatureMeaning: 'User account unlocked by administrator (company-directory account: password unchanged)' });
      expect(audit?.beforeValue).toMatchObject({ status: 'LOCKED', failedLoginAttempts: 5 });
      expect(audit?.afterValue).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 0, passwordManagedBy: 'company directory' });
      // And the user signs straight back in with the directory password.
      expect((await loginReq(u, DIRPW)).json().user).toMatchObject({ forcePasswordChange: false, directoryManaged: true });
    });

    it('a local account still needs a temporary password to unlock — refused before the signature, still LOCKED', async () => {
      directory();
      const u = await mk('unlocklocal', R_OP, { status: 'LOCKED', failedLoginAttempts: 5 });
      const res = await authPost(app, `/api/users/${users[u]}/unlock`, adminTok, { reason: 'Locked at shift start' });
      expect(res.statusCode).toBe(400);
      expect(res.json().message).toBe('A temporary password is required to unlock this account');
      expect((await row(u))?.status).toBe('LOCKED');
      const ok = await authPost(app, `/api/users/${users[u]}/unlock`, adminTok, { newPassword: 'CvaTemp#2031kQ', reason: 'Locked at shift start' }, PW);
      expect(ok.json()).toMatchObject({ success: true, directoryManaged: false });
      expect(await row(u)).toMatchObject({ status: 'ENABLED', isTemporaryPassword: true, forcePasswordChange: true });
    });

    it('Reset Password is refused for a directory account (409) before the signature; a local one is reset', async () => {
      directory();
      const u = await mkLdap('reset');
      const res = await authPost(app, `/api/users/${users[u]}/reset-password`, adminTok, { newPassword: 'CvaTemp#2031kQ', reason: 'Forgot the password' });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('PASSWORD_MANAGED_BY_DIRECTORY');
      expect((await row(u))?.passwordHash).toBe(SENTINEL);
      expect(await auditFor('PASSWORD_RESET', users[u])).toBeNull();

      directory(false); // LDAP off: the same account is local again and can be reset
      const off = await authPost(app, `/api/users/${users[u]}/reset-password`, adminTok, { newPassword: 'CvaTemp#2031kQ', reason: 'Forgot the password' }, PW);
      expect(off.statusCode).toBe(200);
    });

    it('approving a password-reset request for a directory account is refused (409); it stays PENDING', async () => {
      directory();
      const u = await mkLdap('resetreq');
      const req = await prisma.passwordResetRequest.create({ data: { userId: users[u], status: 'PENDING' } });
      const res = await authPost(app, `/api/users/reset-requests/${req.id}/process`, adminTok, { action: 'approve', newPassword: 'CvaTemp#2031kQ', notes: 'approve it' }, PW);
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('PASSWORD_MANAGED_BY_DIRECTORY');
      expect((await prisma.passwordResetRequest.findUnique({ where: { id: req.id } }))?.status).toBe('PENDING');
      expect((await row(u))?.passwordHash).toBe(SENTINEL);
      // The queue the page reads says so, so it offers Reject only.
      const list = await authGet(app, '/api/users/reset-requests', adminTok);
      const mine = (list.json().data as Array<{ id: string; directoryManaged: boolean }>).find((r) => r.id === req.id);
      expect(mine?.directoryManaged).toBe(true);
    });

    it('an account above the caller answers 403 first — never a 400 / 409 that would describe it', async () => {
      directory();
      const low = await mk('low', R_LOW);
      const lowTok = (await loginReq(low, PW)).json().token;
      const above = await mk('above', R_ADM, { authSource: 'ldap', passwordHash: SENTINEL, status: 'LOCKED' });
      for (const [url, body] of [
        [`/api/users/${users[above]}/reset-password`, { newPassword: 'CvaTemp#2031kQ', reason: 'Forgot the password' }],
        [`/api/users/${users[above]}/unlock`, { reason: 'Locked at shift start' }],
      ] as const) {
        const res = await authPost(app, url, lowTok, body);
        expect(res.statusCode, url).toBe(403);
      }
      expect((await row(above))?.status).toBe('LOCKED');
    });

    it('the users list says which rows are directory accounts', async () => {
      directory();
      const d = await mkLdap('list');
      const l = await mk('listlocal', R_OP);
      const res = await authGet(app, `/api/users?search=cva_da_list`, adminTok);
      const byName = Object.fromEntries((res.json().data as Array<{ username: string; directoryManaged: boolean }>).map((r) => [r.username, r.directoryManaged]));
      expect(byName[d]).toBe(true);
      expect(byName[l]).toBe(false);
      expect(JSON.stringify(res.json())).not.toContain('authSource');
      // The detail the edit page reads says it too.
      const detail = await authGet(app, `/api/users/${users[d]}`, adminTok);
      expect(detail.json()).toMatchObject({ username: d, directoryManaged: true });
      expect(detail.json()).not.toHaveProperty('authSource');
      expect((await authGet(app, `/api/users/${users[l]}`, adminTok)).json().directoryManaged).toBe(false);
    });
  });

  describe('admin requests (reset / unlock branches)', () => {
    const submit = async (requestType: string, username: string) => {
      const r = await prisma.adminRequest.create({ data: { requestType, requesterName: 'Dir test', requestData: { username }, remarks: 'dir test' } as any });
      requestIds.push(r.id);
      return r.id;
    };

    it('an approved Unlock request unlocks a directory account with NO temporary password', async () => {
      directory();
      const u = await mkLdap('arunlock', { status: 'LOCKED', failedLoginAttempts: 5, lockedAt: new Date() });
      const id = await submit('UNLOCK', u);
      const res = await authPost(app, `/api/admin-requests/${id}/process`, approverTok, { action: 'approve', adminRemarks: 'approve it' }, PW);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ actionTaken: true, message: expect.stringMatching(/company directory password/) });
      expect(res.json()).not.toHaveProperty('temporaryPassword');
      expect(await row(u)).toMatchObject({ status: 'ENABLED', failedLoginAttempts: 0, passwordHash: SENTINEL, forcePasswordChange: false });
    });

    it('an approved Forgot Password request for a directory account is refused (409) before the signature', async () => {
      directory();
      const u = await mkLdap('arforgot');
      const id = await submit('FORGOT_PASSWORD', u);
      const res = await authPost(app, `/api/admin-requests/${id}/process`, approverTok, { action: 'approve', adminRemarks: 'approve it' });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('PASSWORD_MANAGED_BY_DIRECTORY');
      expect((await prisma.adminRequest.findUnique({ where: { id } }))?.status).toBe('PENDING');
      expect((await row(u))?.passwordHash).toBe(SENTINEL);
    });
  });
});
