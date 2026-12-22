/**
 * WAPT-36 (security review 2026-12-15, operator "A" 2026-12-17, DECISIONS #96): a Configuration save that will be
 * REFUSED is refused before the electronic signature is taken (D03-09) — no password spent, no REAUTH_* row.
 *
 * Before the fix the role-config save checked "does the role exist / may you change it / may you grant this" AFTER
 * the password, and the generic settings saves (password policy, session, date & time, branding, offline cache,
 * User ID), the e-signature policy, the audit templates and the field labels validated their values after it.
 *
 * Every case sends the CORRECT password and a request the route refuses, and asserts the refusal code and NO
 * REAUTH_SUCCESS / REAUTH_FAILED row for this file's own user. Nothing is written by any case; the policy-driven
 * gates (branding, offline cache, User ID) are switched on for this file's roles only while it runs.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { actionReauthConfigSchema } from '@digilog/shared';
import { buildApp, internalErrors } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { configService } from '../modules/config/config.service.js';
import {
  runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, addReauth, removeReauth, cleanupAll, type ReauthGrant,
} from './support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `w36_sa_${SUF}`.toLowerCase();
const SA_PW = 'W36SuperAdm@2026x';
const RM = `w36_rm_${SUF}`.toLowerCase();
const RM_PW = 'W36RoleMgr@2026x';
const RM_ROLE = `W36RM_${SUF}`;   // ROLE_MANAGE + CONFIG_UPDATE, rank 5
const LOW_ROLE = `W36LO_${SUF}`;  // rank 1, the role it edits
const REASON = 'WAPT-36 test: refused before the signature';

let app: FastifyInstance;
let saToken = '';
let rmToken = '';
const userIds: string[] = [];
let grants: ReauthGrant = [];

const put = (token: string, password: string, url: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'PUT', url, headers: { authorization: `Bearer ${token}`, 'x-reauth-password': password }, payload });
const signatures = (username: string, since: Date) => prisma.auditTrail.count({
  where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
const configRows = async (keys: string[]) =>
  Object.fromEntries(await Promise.all(keys.map(async (k) =>
    [k, (await prisma.systemConfig.findUnique({ where: { configKey: k } }))?.configValue ?? null] as const)));

/** The refusal comes back with no signature taken and nothing stored. */
async function refusedUnsigned(user: string, token: string, pw: string, url: string, payload: Record<string, unknown>,
  status: number, error: string, keys: string[] = []) {
  const before = await configRows(keys);
  const t0 = new Date(Date.now() - 1000);
  const res = await put(token, pw, url, payload);
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().error).toBe(error);
  expect(await signatures(user, t0)).toBe(0);
  expect(await configRows(keys)).toEqual(before);
  expect(internalErrors).toEqual([]);
  return res.json();
}

beforeAll(async () => {
  await createRole(RM_ROLE, ['ROLE_MANAGE', 'CONFIG_READ', 'CONFIG_UPDATE', 'USER_READ'], 5);
  await createRole(LOW_ROLE, [], 1);
  userIds.push(await createUser(SA, 'SUPER_ADMIN', SA_PW));
  userIds.push(await createUser(RM, RM_ROLE, RM_PW));
  // Policy-driven gates: on for this file's callers, so before the fix they took the password (REAUTH_SUCCESS).
  grants = await addReauth([
    ['UPDATE_BRANDING', 'SUPER_ADMIN'],
    ['UPDATE_OFFLINE_CACHE_CONFIG', 'SUPER_ADMIN'],
    ['UPDATE_USERID_CONFIG', RM_ROLE],
  ]);
  app = await buildApp();
  saToken = await login(app, SA, SA_PW);
  rmToken = await login(app, RM, RM_PW);
}, 60_000);

afterAll(async () => {
  await cleanupAll([
    ['re-auth grants', () => removeReauth(grants)],
    ['app', async () => app?.close()],
    ['users', () => deleteUsers(userIds)],
    ['roles', () => deleteRoles([RM_ROLE, LOW_ROLE])],
  ]);
}, 60_000);

describe('WAPT-36: Roles & Access save checks the role and the privileges before the password', () => {
  it('an unknown role is 404 with no signature', async () => {
    await refusedUnsigned(SA, saToken, SA_PW, `/api/config/roles/W36_NO_SUCH_${SUF}`,
      { sidebarItems: ['users'], reason: REASON }, 404, 'NOT_FOUND');
  });

  it('granting a privilege the caller does not hold is 403 with no signature, and the role is unchanged', async () => {
    const before = await prisma.role.findUnique({ where: { name: LOW_ROLE }, select: { permissions: true } });
    await refusedUnsigned(RM, rmToken, RM_PW, `/api/config/roles/${LOW_ROLE}`,
      { permissions: { 'backup.restore': true }, reason: REASON }, 403, 'FORBIDDEN');
    expect(await prisma.role.findUnique({ where: { name: LOW_ROLE }, select: { permissions: true } })).toEqual(before);
    expect(await prisma.roleConfig.findUnique({ where: { role: LOW_ROLE } })).toBeNull();
  });

  it('a role ranked at or above the caller is refused with no signature', async () => {
    await refusedUnsigned(RM, rmToken, RM_PW, '/api/config/roles/SUPER_ADMIN',
      { sidebarItems: ['users'], reason: REASON }, 403, 'FORBIDDEN');
  });
});

describe('WAPT-36: settings saves check their values before the password', () => {
  it('password policy: an out-of-range value is 400 with no signature (both of its gates)', async () => {
    await refusedUnsigned(SA, saToken, SA_PW, '/api/config/password-policy',
      { maxFailedAttempts: 99 }, 400, 'VALIDATION_ERROR', ['password-policy']);
  });

  it('password policy: a maximum below the minimum is 400 with no signature', async () => {
    await refusedUnsigned(SA, saToken, SA_PW, '/api/config/password-policy',
      { minLength: 12, maxLength: 10 }, 400, 'VALIDATION_ERROR', ['password-policy']);
  });

  it('session: an out-of-range value is 400 with no signature', async () => {
    await refusedUnsigned(SA, saToken, SA_PW, '/api/config/session',
      { sessionDurationHours: 99 }, 400, 'VALIDATION_ERROR', ['session']);
  });

  it('date & time: an unsupported time zone is 400 with no signature', async () => {
    await refusedUnsigned(SA, saToken, SA_PW, '/api/config/datetime',
      { timezone: 'UTC' }, 400, 'VALIDATION_ERROR', ['datetime']);
  });

  it('branding: an empty application name is 400 with no signature', async () => {
    await refusedUnsigned(SA, saToken, SA_PW, '/api/config/branding',
      { appName: '' }, 400, 'VALIDATION_ERROR', ['branding']);
  });

  it('offline cache: an out-of-range value is 400 with no signature', async () => {
    await refusedUnsigned(SA, saToken, SA_PW, '/api/config/offline-cache',
      { cacheStalenessHours: 999 }, 400, 'VALIDATION_ERROR', ['offline-cache']);
  });

  it('User ID: an unknown format is 400 with no signature', async () => {
    await refusedUnsigned(RM, rmToken, RM_PW, '/api/config/user-id',
      { format: 'NOT_A_FORMAT' }, 400, 'VALIDATION_ERROR', ['user-id']);
  });

  it('e-signature policy: an unknown action is 400 with no signature', async () => {
    const body = await refusedUnsigned(SA, saToken, SA_PW, '/api/config/action-reauth',
      { [`W36_NOT_AN_ACTION_${SUF}`]: ['ADMIN'] }, 400, 'VALIDATION_ERROR', ['action-reauth']);
    expect(body.details.unknownActions).toEqual([`W36_NOT_AN_ACTION_${SUF}`]);
  });

  it('e-signature policy: the password sent in the body is not read as a policy row', async () => {
    // The web sends `_currentPassword` in the body too; the check runs before the gate takes it out.
    const res = await put(saToken, SA_PW, '/api/config/action-reauth',
      { _currentPassword: SA_PW, [`W36_NOT_AN_ACTION_${SUF}`]: ['ADMIN'] });
    expect(res.statusCode).toBe(400);
    expect(res.json().details.unknownActions).toEqual([`W36_NOT_AN_ACTION_${SUF}`]);
    await expect(configService.validateActionReauth({ _currentPassword: SA_PW, DELETE_USER: ['ADMIN'] }, actionReauthConfigSchema))
      .resolves.toEqual({ DELETE_USER: ['ADMIN'] });
  });

  it('audit templates: a template that is not text is 400 with no signature', async () => {
    await refusedUnsigned(SA, saToken, SA_PW, '/api/config/audit-templates',
      { USER_CREATED: 123 }, 400, 'VALIDATION_ERROR', ['audit-templates']);
  });

  it('field labels: an unknown field is 404 with no signature', async () => {
    await refusedUnsigned(SA, saToken, SA_PW, `/api/config/field-ids/W36_NO_FIELD_${SUF}`,
      { displayName: 'Ghost' }, 404, 'NOT_FOUND');
  });
});

describe('WAPT-36: a valid save still asks for the password', () => {
  it('a valid password policy save without the password is 401 REAUTH_REQUIRED and stores nothing', async () => {
    const before = await configRows(['password-policy']);
    const res = await app.inject({
      method: 'PUT', url: '/api/config/password-policy',
      headers: { authorization: `Bearer ${saToken}` }, payload: { maxFailedAttempts: 5 },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('REAUTH_REQUIRED');
    expect(await configRows(['password-policy'])).toEqual(before);
  });

  it('a valid role save by the role manager without the password is 401 REAUTH_REQUIRED', async () => {
    const res = await app.inject({
      method: 'PUT', url: `/api/config/roles/${LOW_ROLE}`,
      headers: { authorization: `Bearer ${rmToken}` }, payload: { sidebarItems: ['users'], reason: REASON },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('REAUTH_REQUIRED');
    expect(await prisma.roleConfig.findUnique({ where: { role: LOW_ROLE } })).toBeNull();
  });
});
