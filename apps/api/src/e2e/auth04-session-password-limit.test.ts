/**
 * AUTH-04 (security audit 2026-12-10): wrong passwords typed INSIDE a signed-in
 * session end that session after the Password Policy's "Max failed attempts" in a
 * row - a Super Admin's too, who is never locked. Covers the four places a
 * signed-in user types a password: a re-auth gate, /verify, /change-password and
 * /offline-grant. The policy is set to 3 for this file.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { snapshotConfig, restoreConfig, type ConfigSnapshot } from '../modules/notification-delivery/__tests__/cov-fixtures.js';
import {
  runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, addReauth, removeReauth, cleanupAll, type ReauthGrant,
} from './support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `auth04_sa_${SUF}`.toLowerCase();
const SA_PW = 'Auth04Sa@2026x';
const OP = `auth04_op_${SUF}`.toLowerCase();
const OP_PW = 'Auth04Op@2026x';
const OP_ROLE = `AUTH04_${SUF}`;
const LIMIT = 3;
const WRONG = 'Not-The-Password-1!';
const ENDED = 'SESSION_ENDED_PASSWORD_FAILURES';

let app: FastifyInstance;
let saId = '';
let opId = '';
let grants: ReauthGrant = [];
let policySnap: ConfigSnapshot;
let userIdSnap: ConfigSnapshot;

const auth = (token: string, password?: string) => ({ authorization: `Bearer ${token}`, ...(password ? { 'x-reauth-password': password } : {}) });
const verify = (token: string, password: string) => app.inject({ method: 'POST', url: '/api/auth/verify', headers: auth(token), payload: { password } });
const grant = (token: string, password: string) => app.inject({ method: 'POST', url: '/api/auth/offline-grant', headers: auth(token), payload: { _currentPassword: password } });
const changePassword = (token: string, currentPassword: string) => app.inject({
  method: 'POST', url: '/api/auth/change-password', headers: auth(token),
  payload: { currentPassword, newPassword: 'Brand-New-Pass-77!', confirmPassword: 'Brand-New-Pass-77!' },
});
const signedSave = async (token: string, password: string) => {
  const current = (await prisma.systemConfig.findUnique({ where: { configKey: 'user-id' } }))?.configValue ?? {};
  return app.inject({ method: 'PUT', url: '/api/config/user-id', headers: auth(token, password), payload: current as Record<string, unknown> });
};
const me = (token: string) => app.inject({ method: 'GET', url: '/api/auth/me', headers: auth(token) });
const activeSessionId = async (userId: string) => (await prisma.session.findFirst({ where: { userId, isActive: true }, orderBy: { createdAt: 'desc' } }))?.id;
const endRecords = (sessionId: string) => prisma.auditTrail.findMany({ where: { action: 'SESSION_ENDED_PASSWORD_FAILURES', targetId: sessionId } });

beforeAll(async () => {
  policySnap = await snapshotConfig('password-policy');
  userIdSnap = await snapshotConfig('user-id');
  const policy = (policySnap.row?.configValue ?? {}) as Record<string, unknown>;
  await prisma.systemConfig.upsert({
    where: { configKey: 'password-policy' },
    update: { configValue: { ...policy, maxFailedAttempts: LIMIT } as never },
    create: { configKey: 'password-policy', configValue: { maxFailedAttempts: LIMIT } as never, configType: 'security', requiresReauth: true },
  });
  app = await buildApp();
  saId = await createUser(SA, 'SUPER_ADMIN', SA_PW);
  await createRole(OP_ROLE, ['ASSET_READ']);
  opId = await createUser(OP, OP_ROLE, OP_PW);
  grants = await addReauth([['UPDATE_USERID_CONFIG', 'SUPER_ADMIN']]);
});

afterAll(async () => {
  await cleanupAll([
    ['password policy', () => restoreConfig(policySnap)],
    ['user-id config', () => restoreConfig(userIdSnap)],
    ['reauth', () => removeReauth(grants)],
    ['users', () => deleteUsers([saId, opId])],
    ['roles', () => deleteRoles([OP_ROLE])],
    ['app', () => app?.close()],
  ]);
});

describe('AUTH-04: a Super Admin session ends after the policy number of wrong passwords in a row', () => {
  it.each([
    ['a re-auth gate (PUT /api/config/user-id)', (t: string, p: string) => signedSave(t, p), 'REAUTH_FAILED'],
    ['POST /api/auth/verify', verify, 'INVALID_PASSWORD'],
    ['POST /api/auth/offline-grant', grant, 'REAUTH_FAILED'],
    ['POST /api/auth/change-password', changePassword, 'INVALID_PASSWORD'],
  ])('%s', async (_label, call, wrongCode) => {
    const token = await login(app, SA, SA_PW);
    const sessionId = (await activeSessionId(saId))!;
    for (let i = 1; i < LIMIT; i++) {
      const res = await call(token, WRONG);
      expect(res.json().error, res.body).toBe(wrongCode);
    }
    const last = await call(token, WRONG);
    expect(last.statusCode, last.body).toBe(401);
    expect(last.json()).toMatchObject({ error: ENDED, message: expect.stringMatching(/signed out/) });

    // The session is closed, its record written once, and the token no longer works.
    const row = await prisma.session.findUnique({ where: { id: sessionId } });
    expect(row).toMatchObject({ isActive: false, terminationReason: 'password_failures' });
    const records = await endRecords(sessionId);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ userId: SA, userRole: 'SUPER_ADMIN', afterValue: { username: SA, wrongPasswords: LIMIT } });
    expect((await me(token)).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: auth(token) })).statusCode).toBe(401);
    // Even the right password is refused on that session now.
    expect((await verify(token, SA_PW)).statusCode).toBe(401);

    // Not a lockout: the Super Admin signs in again and works.
    expect((await prisma.user.findUnique({ where: { id: saId } }))?.status).toBe('ENABLED');
    const fresh = await login(app, SA, SA_PW);
    expect((await verify(fresh, SA_PW)).statusCode).toBe(200);
  });

  it('a correct password clears the count', async () => {
    const token = await login(app, SA, SA_PW);
    for (let i = 1; i < LIMIT; i++) expect((await verify(token, WRONG)).json().error).toBe('INVALID_PASSWORD');
    expect((await verify(token, SA_PW)).statusCode).toBe(200);
    for (let i = 1; i < LIMIT; i++) expect((await verify(token, WRONG)).json().error).toBe('INVALID_PASSWORD');
    expect((await me(token)).statusCode).toBe(200);
  });

  it('wrong passwords sent at the same moment: exactly one ends the session, the rest answer "session ended"', async () => {
    const token = await login(app, SA, SA_PW);
    const sessionId = (await activeSessionId(saId))!;
    const answers = await Promise.all(Array.from({ length: 10 }, () => verify(token, WRONG)));
    const codes = answers.map((r) => r.json().error);
    expect(codes.filter((c) => c === 'INVALID_PASSWORD')).toHaveLength(LIMIT - 1);
    expect(codes.filter((c) => c === ENDED)).toHaveLength(10 - (LIMIT - 1));
    expect(await endRecords(sessionId)).toHaveLength(1);
    expect((await me(token)).statusCode).toBe(401);
  });
});

describe('AUTH-04: an account that locks keeps the lock answer', () => {
  it('a local non-Super-Admin account reaches its lock at the same count: 403 ACCOUNT_LOCKED, session ended too', async () => {
    const token = await login(app, OP, OP_PW);
    const sessionId = (await activeSessionId(opId))!;
    for (let i = 1; i < LIMIT; i++) expect((await verify(token, WRONG)).json().error).toBe('INVALID_PASSWORD');
    const last = await verify(token, WRONG);
    expect(last.statusCode, last.body).toBe(403);
    expect(last.json().error).toBe('ACCOUNT_LOCKED');
    expect((await prisma.user.findUnique({ where: { id: opId } }))?.status).toBe('LOCKED');
    expect((await prisma.session.findUnique({ where: { id: sessionId } }))?.isActive).toBe(false);
  });
});
