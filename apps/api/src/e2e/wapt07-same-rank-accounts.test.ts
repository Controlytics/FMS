/**
 * WAPT-07 (WAPT review 2026-12-15; operator 2026-12-16: "only super admin can manage an admin"; DECISIONS #86).
 *
 * An ADMIN could reset another ADMIN's password (and learn the temporary password), unlock, enable, disable, lock
 * or edit that account, decide its reset / admin requests and change its per-user overrides: the rank check
 * refused only a HIGHER rank. Now a caller other than the Super Admin manages only accounts ranked strictly BELOW
 * its own (`canManageAccount`, @digilog/shared), the rule role management already used.
 *
 * Every refusal is checked with the password SENT and the action's re-auth switched on for ADMIN: it must answer
 * 403 before the signature (D03-09), so no REAUTH_* row is written and nothing changes. Positive controls: the same
 * ADMIN still manages a SUPERVISOR (level 4) account, and the Super Admin still manages an ADMIN.
 *
 * Owns every user, request and re-auth grant it creates (prefix `w07`).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, authGet, authPost, authPut } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import adminRequestRoutes from '../modules/admin-requests/routes.js';
import {
  cleanupAll, runSuffix, createUser, createRole, login, deleteUsers, deleteRoles, addReauth, removeReauth, type ReauthGrant,
} from './support/owned-fixtures.js';

const S = runSuffix();
const lc = (s: string) => s.toLowerCase();
const PW = 'W07User@2026x';
const NEW_PW = 'W07Temp#2027y';
const REASON = 'WAPT-07 probe of the rank rule';
const OUT = 'Only a higher role can manage this account: an Admin account is managed by the Super Admin';

const U = {
  SA: lc(`w07_sa_${S}`),
  ADM: lc(`w07_ad_${S}`),       // the caller: an ADMIN
  PEER: lc(`w07_pe_${S}`),      // another ADMIN, ENABLED
  PEER_D: lc(`w07_pd_${S}`),    // another ADMIN, DISABLED
  PEER_L: lc(`w07_pl_${S}`),    // another ADMIN, LOCKED
  LOW: lc(`w07_lo_${S}`),       // a SUPERVISOR (level 4): within reach
  RM: lc(`w07_rm_${S}`),        // the overrides caller: R_RM, level 5 with ROLE_MANAGE (the test DB's ADMIN lacks it)
  RM_PEER: lc(`w07_rp_${S}`),   // another R_RM account
};
const R_RM = `W07_RM_${S}`.slice(0, 20);

let app: FastifyInstance;
let saTok = '', admTok = '', rmTok = '';
const ids: Record<keyof typeof U, string> = { SA: '', ADM: '', PEER: '', PEER_D: '', PEER_L: '', LOW: '', RM: '', RM_PEER: '' };
const resetRequestIds: string[] = [];
const adminRequestIds: string[] = [];
let grants: ReauthGrant = [];

const signatures = () => prisma.auditTrail.count({ where: { userId: U.ADM, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } });
const snapshot = (id: string) => prisma.user.findUnique({
  where: { id }, select: { fullName: true, status: true, passwordHash: true, failedLoginAttempts: true },
});
const resetRequest = async (userId: string) => {
  const id = (await prisma.passwordResetRequest.create({ data: { userId } })).id;
  resetRequestIds.push(id);
  return id;
};
const adminRequest = async (requestType: string, username: string) => {
  const r = await prisma.adminRequest.create({ data: { requestType, requesterName: 'WAPT-07', requestData: { username } } as any });
  adminRequestIds.push(r.id);
  return r.id;
};

beforeAll(async () => {
  app = await buildApp([{ prefix: '/api/admin-requests', plugin: adminRequestRoutes }]);
  ids.SA = await createUser(U.SA, 'SUPER_ADMIN', PW);
  ids.ADM = await createUser(U.ADM, 'ADMIN', PW);
  ids.PEER = await createUser(U.PEER, 'ADMIN', PW);
  ids.PEER_D = await createUser(U.PEER_D, 'ADMIN', PW);
  ids.PEER_L = await createUser(U.PEER_L, 'ADMIN', PW);
  ids.LOW = await createUser(U.LOW, 'SUPERVISOR', PW);
  await createRole(R_RM, ['ROLE_MANAGE', 'CONFIG_READ', 'USER_READ'], 5);
  ids.RM = await createUser(U.RM, R_RM, PW);
  ids.RM_PEER = await createUser(U.RM_PEER, R_RM, PW);
  // An edit needs a department on record (department is mandatory, 2026-12-01).
  await prisma.user.updateMany({ where: { id: { in: Object.values(ids) } }, data: { department: 'QA' } });
  await prisma.user.update({ where: { id: ids.PEER_D }, data: { status: 'DISABLED' } });
  await prisma.user.update({ where: { id: ids.PEER_L }, data: { status: 'LOCKED', failedLoginAttempts: 5 } });
  // The policy-driven actions are switched on for ADMIN, so a gate that ran before the rank check would write a row.
  // UPDATE_USER and UPDATE_USER_CONFIG are always-on (OD-01).
  grants = await addReauth(['ENABLE_USER', 'DISABLE_USER', 'LOCK_USER', 'UNLOCK_USER', 'RESET_PASSWORD',
    'PROCESS_RESET_REQUEST', 'APPROVE_ADMIN_REQUEST'].map((a) => [a, 'ADMIN'] as [string, string]));
  saTok = await login(app, U.SA, PW);
  admTok = await login(app, U.ADM, PW);
  rmTok = await login(app, U.RM, PW);
}, 60_000);

afterAll(async () => {
  await cleanupAll([
    ['re-auth', () => removeReauth(grants)],
    ['reset requests', () => prisma.passwordResetRequest.deleteMany({ where: { id: { in: resetRequestIds } } })],
    ['admin requests', () => prisma.adminRequest.deleteMany({ where: { id: { in: adminRequestIds } } })],
    ['user configs', () => prisma.userConfig.deleteMany({ where: { userId: { in: Object.values(ids) } } })],
    ['users', () => deleteUsers(Object.values(ids))],
    ['roles', () => deleteRoles([R_RM])],
    ['app', async () => { await app?.close(); }],
  ]);
});

describe('WAPT-07: an ADMIN cannot manage another ADMIN account', () => {
  it('positive control: the gates are live for ADMIN on an account it may manage (a SUPERVISOR)', async () => {
    const calls: Array<[string, () => Promise<any>]> = [
      ['UPDATE_USER', () => authPut(app, `/api/users/${ids.LOW}`, admTok, { reason: REASON, fullName: 'Nope' })],
      ['DISABLE_USER', () => authPost(app, `/api/users/${ids.LOW}/disable`, admTok, { reason: REASON })],
      ['LOCK_USER', () => authPost(app, `/api/users/${ids.LOW}/lock`, admTok, { reason: REASON })],
      ['RESET_PASSWORD', () => authPost(app, `/api/users/${ids.LOW}/reset-password`, admTok, { reason: REASON, newPassword: NEW_PW })],
      ['UPDATE_USER_CONFIG', () => authPut(app, `/api/config/users/${ids.LOW}`, rmTok, { sidebarItems: ['home'], reason: REASON })],
    ];
    for (const [action, call] of calls) {
      const res = await call();
      expect([action, res.statusCode, res.json().error]).toEqual([action, 401, 'REAUTH_REQUIRED']);
    }
  });

  it('every account change on a peer ADMIN is refused before the signature, and nothing changes', async () => {
    const before = await signatures();
    const snaps = { PEER: await snapshot(ids.PEER), PEER_D: await snapshot(ids.PEER_D), PEER_L: await snapshot(ids.PEER_L) };
    const calls: Array<[string, () => Promise<any>]> = [
      ['edit', () => authPut(app, `/api/users/${ids.PEER}`, admTok, { reason: REASON, fullName: 'Taken over' }, PW)],
      ['disable', () => authPost(app, `/api/users/${ids.PEER}/disable`, admTok, { reason: REASON }, PW)],
      ['lock', () => authPost(app, `/api/users/${ids.PEER}/lock`, admTok, { reason: REASON }, PW)],
      ['reset password', () => authPost(app, `/api/users/${ids.PEER}/reset-password`, admTok, { reason: REASON, newPassword: NEW_PW }, PW)],
      ['enable', () => authPost(app, `/api/users/${ids.PEER_D}/enable`, admTok, { reason: REASON }, PW)],
      ['unlock', () => authPost(app, `/api/users/${ids.PEER_L}/unlock`, admTok, { reason: REASON, newPassword: NEW_PW }, PW)],
    ];
    for (const [label, call] of calls) {
      const res = await call();
      expect([label, res.statusCode, res.json().message]).toEqual([label, 403, OUT]);
    }
    expect(await signatures()).toBe(before);
    expect(await snapshot(ids.PEER)).toEqual(snaps.PEER);
    expect(await snapshot(ids.PEER_D)).toEqual(snaps.PEER_D);
    expect(await snapshot(ids.PEER_L)).toEqual(snaps.PEER_L);
  });

  it("per-user overrides (Roles & Access): a same-rank account is refused, read and save, before the signature", async () => {
    const before = await prisma.auditTrail.count({ where: { userId: U.RM, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } });
    for (const [label, call] of [
      ['read', () => authGet(app, `/api/config/users/${ids.RM_PEER}`, rmTok)],
      ['save', () => authPut(app, `/api/config/users/${ids.RM_PEER}`, rmTok, { sidebarItems: ['home'], reason: REASON }, PW)],
    ] as const) {
      const res = await call();
      expect([label, res.statusCode, res.json().message]).toEqual([label, 403, OUT]);
    }
    expect(await prisma.auditTrail.count({ where: { userId: U.RM, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } })).toBe(before);
    expect(await prisma.userConfig.findUnique({ where: { userId: ids.RM_PEER } })).toBeNull();
    // A lower-ranked account is still read.
    expect((await authGet(app, `/api/config/users/${ids.LOW}`, rmTok)).statusCode).toBe(200);
  });

  it("its OWN account too: an ADMIN's account is managed by the Super Admin (My Profile is a separate page)", async () => {
    const before = await signatures();
    const res = await authPut(app, `/api/users/${ids.ADM}`, admTok, { reason: REASON, fullName: 'Self edit' }, PW);
    expect([res.statusCode, res.json().message]).toEqual([403, OUT]);
    expect(await signatures()).toBe(before);
  });

  it("a peer ADMIN's reset request: listed as out of reach; approve AND reject refused before the signature", async () => {
    const req = await resetRequest(ids.PEER);
    const low = await resetRequest(ids.LOW);
    const listed = (await authGet(app, '/api/users/reset-requests', admTok)).json().data;
    expect(listed.find((r: any) => r.id === req)).toMatchObject({ outOfReach: true });
    expect(listed.find((r: any) => r.id === low)).toMatchObject({ outOfReach: false });
    // The Super Admin's list never marks one.
    const saList = (await authGet(app, '/api/users/reset-requests', saTok)).json().data;
    expect(saList.find((r: any) => r.id === req)).toMatchObject({ outOfReach: false });

    const before = await signatures();
    const hash = (await snapshot(ids.PEER))!.passwordHash;
    for (const body of [
      { action: 'approve', newPassword: NEW_PW, notes: 'approve a peer' },
      { action: 'reject', notes: 'reject a peer' },
    ]) {
      const res = await authPost(app, `/api/users/reset-requests/${req}/process`, admTok, body, PW);
      expect([body.action, res.statusCode, res.json().message]).toEqual([body.action, 403, OUT]);
    }
    expect(await signatures()).toBe(before);
    expect((await prisma.passwordResetRequest.findUnique({ where: { id: req } }))?.status).toBe('PENDING');
    expect((await snapshot(ids.PEER))!.passwordHash).toBe(hash);
  });

  it("a peer ADMIN's admin requests: listed as out of reach, approval refused before the signature", async () => {
    const reqs = {
      forgot: await adminRequest('FORGOT_PASSWORD', U.PEER),
      enable: await adminRequest('ENABLE_ACCOUNT', U.PEER_D),
      unlock: await adminRequest('UNLOCK', U.PEER_L),
      disable: await adminRequest('DISABLE_ACCOUNT', U.PEER),
      low: await adminRequest('FORGOT_PASSWORD', U.LOW),
    };
    const listed = (await authGet(app, '/api/admin-requests?status=PENDING', admTok)).json().data;
    for (const id of [reqs.forgot, reqs.enable, reqs.unlock, reqs.disable]) {
      expect(listed.find((r: any) => r.id === id)).toMatchObject({ targetOutOfReach: true });
    }
    expect(listed.find((r: any) => r.id === reqs.low)?.targetOutOfReach).toBeUndefined();
    const saList = (await authGet(app, '/api/admin-requests?status=PENDING', saTok)).json().data;
    expect(saList.find((r: any) => r.id === reqs.forgot)?.targetOutOfReach).toBeUndefined();

    const before = await signatures();
    for (const id of [reqs.forgot, reqs.enable, reqs.unlock, reqs.disable]) {
      const res = await authPost(app, `/api/admin-requests/${id}/process`, admTok, { action: 'approve', adminRemarks: 'WAPT-07 probe' }, PW);
      expect([id, res.statusCode, res.json().message]).toEqual([id, 403, OUT]);
      expect((await prisma.adminRequest.findUnique({ where: { id } }))?.status).toBe('PENDING');
    }
    expect(await signatures()).toBe(before);
    expect((await snapshot(ids.PEER_D))!.status).toBe('DISABLED');
    expect((await snapshot(ids.PEER_L))!.status).toBe('LOCKED');
  });

  it('the ADMIN still manages a SUPERVISOR, signed', async () => {
    const res = await authPut(app, `/api/users/${ids.LOW}`, admTok, { reason: REASON, fullName: 'Within reach' }, PW);
    expect(res.statusCode).toBe(200);
    expect((await snapshot(ids.LOW))!.fullName).toBe('Within reach');
  });

  it('the Super Admin still manages an ADMIN, signed', async () => {
    const res = await authPut(app, `/api/users/${ids.PEER}`, saTok, { reason: REASON, fullName: 'Edited by the Super Admin' }, PW);
    expect(res.statusCode).toBe(200);
    expect((await snapshot(ids.PEER))!.fullName).toBe('Edited by the Super Admin');
    const unlock = await authPost(app, `/api/users/${ids.PEER_L}/unlock`, saTok, { reason: REASON, newPassword: NEW_PW }, PW);
    expect(unlock.statusCode).toBe(200);
    expect((await snapshot(ids.PEER_L))!.status).not.toBe('LOCKED');
  });
});
