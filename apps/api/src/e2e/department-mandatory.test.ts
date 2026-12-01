/**
 * Department is MANDATORY for user accounts (operator 2026-12-01), on creation
 * and on every edit:
 *   - POST /api/users without a department (missing / blank / spaces / over 50) is 400;
 *   - PUT /api/users/:id may omit it but never blank it;
 *   - a PUT that omits it (a role-only change) is 400 DEPARTMENT_REQUIRED while the
 *     user has none on record — refused BEFORE the always-on signature;
 *   - a new-account admin request needs one at SUBMIT, and an old stored request
 *     without one cannot be approved (refused before the signature);
 *   - an approved role change of a user with no department is refused too;
 *   - My Profile (PUT /api/auth/profile) follows the same edit rule, checked
 *     before the UPDATE_PROFILE re-auth gate;
 *   - LDAP just-in-time provisioning is EXEMPT (the directory may not supply one).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import adminRequestRoutes from '../modules/admin-requests/routes.js';
import { ldapService, type LdapConfig } from '../modules/ldap/ldap.service.js';
import { runSuffix, createUser, createRole, login, deleteUsers, deleteRoles, addReauth, removeReauth, cleanupAll, type ReauthGrant } from './support/owned-fixtures.js';
import { validUserId } from '../modules/users/__tests__/support/cva-fixtures.js';

const SUF = runSuffix();
const SA = `dep_sa_${SUF}`.toLowerCase();
const SA_PW = 'DepSa@2026xYz';
const REASON = 'Department rule test';

let app: FastifyInstance;
let saToken = '';
const userIds: string[] = [];
const usernames: string[] = [];
const adminRequestIds: string[] = [];
const PROFILE_ROLE = `DEPP_${SUF}`;
let grants: ReauthGrant = [];

const send = (method: 'POST' | 'PUT', url: string, payload: unknown, password: string | null = SA_PW) =>
  app.inject({
    method, url, payload: payload as any,
    headers: { authorization: `Bearer ${saToken}`, ...(password ? { 'x-reauth-password': password } : {}) },
  });
const signatures = (since: Date) => prisma.auditTrail.count({
  where: { userId: SA, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});

/** A user id the configured User ID rule accepts. */
async function nextUserId(): Promise<string> {
  const id = await validUserId();
  usernames.push(id);
  return id;
}

/** An OPERATOR with NO department on record — an account from before the rule. */
async function legacyUser(tag: string): Promise<{ id: string; username: string }> {
  const username = `dep_${tag}_${runSuffix()}`.toLowerCase();
  const id = await createUser(username, 'OPERATOR', 'DepOp@2026xYz');
  userIds.push(id);
  expect((await prisma.user.findUnique({ where: { id } }))?.department).toBeNull();
  return { id, username };
}

beforeAll(async () => {
  app = await buildApp([{ prefix: '/api/admin-requests', plugin: adminRequestRoutes }]);
  userIds.push(await createUser(SA, 'SUPER_ADMIN', SA_PW));
  saToken = await login(app, SA, SA_PW);
});

afterAll(async () => {
  await cleanupAll([
    ['reauth', () => removeReauth(grants)],
    ['notifications', async () => {
      for (const id of adminRequestIds) await prisma.notification.deleteMany({ where: { metadata: { path: ['requestId'], equals: id } } });
    }],
    ['admin requests', () => prisma.adminRequest.deleteMany({ where: { id: { in: adminRequestIds } } })],
    ['created users', async () => {
      const rows = await prisma.user.findMany({ where: { username: { in: usernames } }, select: { id: true } });
      await deleteUsers(rows.map((r) => r.id));
    }],
    ['users', () => deleteUsers(userIds)],
    ['roles', () => deleteRoles([PROFILE_ROLE])],
    ['app', () => app?.close()],
  ]);
});

describe('POST /api/users: department required', () => {
  it('missing / blank / spaces-only / over 50 characters is 400 and creates nothing; a valid one is stored trimmed', async () => {
    const username = await nextUserId();
    const base = { username, fullName: 'Dep Test', role: 'OPERATOR', password: SA_PW + '1', confirmPassword: SA_PW + '1' };
    for (const department of [undefined, '', '     ', 'x'.repeat(51)]) {
      const since = new Date();
      const res = await send('POST', '/api/users', department === undefined ? base : { ...base, department });
      expect({ department, status: res.statusCode }).toEqual({ department, status: 400 });
      expect(res.json().details?.fieldErrors?.department?.length ?? 0).toBeGreaterThan(0);
      expect(await signatures(since)).toBe(0);
    }
    expect(await prisma.user.findUnique({ where: { username } })).toBeNull();

    const ok = await send('POST', '/api/users', { ...base, department: '  Quality Control  ' });
    expect(ok.statusCode, ok.body).toBe(201);
    expect((await prisma.user.findUnique({ where: { username } }))?.department).toBe('Quality Control');
  });
});

describe('PUT /api/users/:id: department may be omitted, never blanked', () => {
  it('blanking a department is 400 and changes nothing', async () => {
    const { id } = await legacyUser('blank');
    await prisma.user.update({ where: { id }, data: { department: 'Stores' } });
    for (const department of ['', '    ']) {
      const res = await send('PUT', `/api/users/${id}`, { department, reason: REASON });
      expect(res.statusCode, res.body).toBe(400);
    }
    expect((await prisma.user.findUnique({ where: { id } }))?.department).toBe('Stores');
  });

  it('a role-only edit of a user with NO department on record is 400 DEPARTMENT_REQUIRED before the signature; supplying one saves', async () => {
    const { id, username } = await legacyUser('role');
    for (const password of [SA_PW, null]) {
      const since = new Date();
      const res = await send('PUT', `/api/users/${id}`, { role: 'OPERATOR', fullName: 'Renamed', reason: REASON }, password);
      // always-on UPDATE_USER: without a password the answer is still 400, never 401
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().error).toBe('DEPARTMENT_REQUIRED');
      expect(res.json().message).toContain(`user "${username}" has none on record`);
      expect(await signatures(since)).toBe(0);
    }
    expect((await prisma.user.findUnique({ where: { id } }))?.fullName).not.toBe('Renamed');

    const ok = await send('PUT', `/api/users/${id}`, { fullName: 'Renamed', department: '  Packing  ', reason: REASON });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(await prisma.user.findUnique({ where: { id } })).toMatchObject({ fullName: 'Renamed', department: 'Packing' });

    // Now on record: a later edit may omit it.
    const later = await send('PUT', `/api/users/${id}`, { fullName: 'Renamed Again', reason: REASON });
    expect(later.statusCode, later.body).toBe(200);
    expect((await prisma.user.findUnique({ where: { id } }))?.department).toBe('Packing');
  });
});

describe('Admin requests: a new account carries a department', () => {
  const submit = (requestData: Record<string, unknown>) => app.inject({
    method: 'POST', url: '/api/admin-requests',
    payload: { requestType: 'CREATE_USER', requesterName: 'Dep Requester', requesterEmployeeId: `DEPREQ${SUF}`, requestData, remarks: 'New joiner on Monday' },
  });

  it('submit without a department (missing / blank) is 400 DEPARTMENT_REQUIRED and stores nothing; with one it is stored trimmed', async () => {
    const before = await prisma.adminRequest.count({ where: { requesterEmployeeId: `DEPREQ${SUF}` } });
    for (const department of [undefined, '', '   ']) {
      const res = await submit({ username: `depnew${SUF}`.toLowerCase(), fullName: 'New Person', requestedRole: 'OPERATOR', ...(department === undefined ? {} : { department }) });
      expect({ department, status: res.statusCode, error: res.json().error }).toEqual({ department, status: 400, error: 'DEPARTMENT_REQUIRED' });
    }
    expect(await prisma.adminRequest.count({ where: { requesterEmployeeId: `DEPREQ${SUF}` } })).toBe(before);

    const ok = await submit({ username: `depnew${SUF}`.toLowerCase(), fullName: 'New Person', requestedRole: 'OPERATOR', department: '  Dispatch  ' });
    expect(ok.statusCode, ok.body).toBe(201);
    adminRequestIds.push(ok.json().requestId);
    expect(((await prisma.adminRequest.findUnique({ where: { id: ok.json().requestId } }))?.requestData as any)?.department).toBe('Dispatch');
  });

  it('a STORED new-account request without a department cannot be approved; refused before the signature, left PENDING', async () => {
    const username = await nextUserId();
    const r = await prisma.adminRequest.create({
      data: { requestType: 'CREATE_USER', requesterName: 'Old request', requestData: { username, fullName: 'Old Person', requestedRole: 'OPERATOR' }, remarks: 'before the rule', status: 'PENDING' },
    });
    adminRequestIds.push(r.id);
    const since = new Date();
    const res = await send('POST', `/api/admin-requests/${r.id}/process`, { action: 'approve', adminRemarks: 'Looks fine' });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error).toBe('DEPARTMENT_REQUIRED');
    expect(await signatures(since)).toBe(0);
    expect((await prisma.adminRequest.findUnique({ where: { id: r.id } }))?.status).toBe('PENDING');
    expect(await prisma.user.findUnique({ where: { username } })).toBeNull();
  });

  it('approving a role change for a user with no department on record is refused before the signature', async () => {
    const { username } = await legacyUser('mod');
    const r = await prisma.adminRequest.create({
      data: { requestType: 'MODIFY_USER', requesterName: 'Role ask', requestData: { username, modifyField: 'role', newValue: 'SUPERVISOR' }, remarks: 'promotion', status: 'PENDING' },
    });
    adminRequestIds.push(r.id);
    for (const password of [SA_PW, null]) {
      const since = new Date();
      const res = await send('POST', `/api/admin-requests/${r.id}/process`, { action: 'approve', adminRemarks: 'Approved by HR' }, password);
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().error).toBe('DEPARTMENT_REQUIRED');
      expect(await signatures(since)).toBe(0);
    }
    expect((await prisma.user.findUnique({ where: { username } }))?.role).toBe('OPERATOR');
  });
});

describe('LDAP just-in-time provisioning is exempt', () => {
  it('provisions a directory user with NO department (the directory supplied none)', async () => {
    const username = `dep_ldap_${SUF}`.toLowerCase();
    usernames.push(username);
    const config = { defaultRole: 'OPERATOR', roleMappings: [] } as unknown as LdapConfig;
    const user = await ldapService.provisionUser(username, {
      success: true, userDn: `cn=${username},dc=test`, groups: [],
      attributes: { fullName: 'Directory Person', email: '', department: '' },
    } as any, config);
    expect(user).toMatchObject({ username, department: null, authSource: 'ldap' });
  });
});

describe('My Profile (PUT /api/auth/profile): the same edit rule, before the re-auth gate', () => {
  it('an account with NO department: a save that omits it (or blanks it) is 400, unsigned; a valid one saves trimmed', async () => {
    // UPDATE_PROFILE is policy-driven: switched ON for this file's own role, so a
    // department check placed after the gate would write a REAUTH_* row.
    await createRole(PROFILE_ROLE, []);
    grants = await addReauth([['UPDATE_PROFILE', PROFILE_ROLE]]);
    const username = `dep_prof_${SUF}`.toLowerCase();
    const pw = 'DepProf@2026xYz';
    const id = await createUser(username, PROFILE_ROLE, pw, 'Profile Person');
    userIds.push(id);
    const token = await login(app, username, pw);
    const put = (payload: unknown, password: string | null = pw) => app.inject({
      method: 'PUT', url: '/api/auth/profile', payload: payload as any,
      headers: { authorization: `Bearer ${token}`, ...(password ? { 'x-reauth-password': password } : {}) },
    });
    const mySignatures = (since: Date) => prisma.auditTrail.count({
      where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
    });

    for (const body of [{ fullName: 'Profile Renamed' }, { department: '' }, { department: '    ' }, { department: 'x'.repeat(51) }]) {
      const since = new Date();
      const res = await put(body);
      expect({ body, status: res.statusCode }).toEqual({ body, status: 400 });
      expect(['DEPARTMENT_REQUIRED', 'DEPARTMENT_TOO_LONG']).toContain(res.json().error);
      expect(await mySignatures(since)).toBe(0);
    }
    expect((await put({ fullName: 'Profile Renamed' })).json().message).toContain('your account has none on record');
    expect(await prisma.user.findUnique({ where: { id } })).toMatchObject({ fullName: 'Profile Person', department: null });

    // The gate is really on for this role: a VALID save without the password is 401.
    const unsigned = await put({ fullName: 'Profile Renamed', department: 'Microbiology' }, null);
    expect(unsigned.statusCode, unsigned.body).toBe(401);
    expect(unsigned.json().error).toBe('REAUTH_REQUIRED');

    const ok = await put({ fullName: 'Profile Renamed', department: '  Microbiology  ' });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(await prisma.user.findUnique({ where: { id } })).toMatchObject({ fullName: 'Profile Renamed', department: 'Microbiology' });

    // On record now: a later save may omit it, but may not blank it.
    expect((await put({ fullName: 'Profile Again' })).statusCode).toBe(200);
    const blank = await put({ department: '' });
    expect(blank.statusCode).toBe(400);
    expect((await prisma.user.findUnique({ where: { id } }))?.department).toBe('Microbiology');
  });
});
