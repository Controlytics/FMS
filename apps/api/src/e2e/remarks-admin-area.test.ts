/**
 * THE remarks rule, ADMIN area (operator 2026-12-01, tasks/REMARKS-MANDATORY-PLAN.md):
 * users, roles, role / user config, admin requests, password-reset requests,
 * backup restore, notification delete and the master data (cleaning profiles,
 * checklist profiles, equipment groups).
 *
 * For every changed route:
 *   - a missing / blank / spaces-only / too-short reason is refused 400 BEFORE the
 *     signature — no REAUTH_SUCCESS / REAUTH_FAILED row (D03-09). Policy-driven
 *     gates are switched ON for this file's own role (addReauth), and the correct
 *     password is sent, so a check placed after the gate WOULD write a row.
 *     Always-on actions are also sent with NO password: 400, never 401.
 *   - a valid reason lands, trimmed and verbatim, in audit_trail.reason.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import adminRequestRoutes from '../modules/admin-requests/routes.js';
import cleaningProfileRoutes from '../modules/cleaning-profiles/routes.js';
import checklistProfileRoutes from '../modules/checklist-profiles/routes.js';
import equipmentGroupRoutes from '../modules/equipment-groups/routes.js';
import {
  runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, addReauth, removeReauth, cleanupAll,
  createHierarchy, deleteHierarchy, createCleaningProfile, type ReauthGrant,
} from './support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `rmk_sa_${SUF}`.toLowerCase();
const SA_PW = 'RmkSa@2026xY';
const MGR = `rmk_mg_${SUF}`.toLowerCase();
const MGR_PW = 'RmkMg@2026xY';
const MGR_ROLE = `RMK_${SUF}`;
const VALID = '  Reason typed by the test  ';
const TRIMMED = VALID.trim();

let app: FastifyInstance;
let saToken = '';
let mgrToken = '';
let mgrId = ''; // users.id: cleaning_profiles.created_by is a uuid
const userIds: string[] = [];
const roleNames: string[] = [MGR_ROLE];
const adminRequestIds: string[] = [];
const notificationIds: string[] = [];
const resetRequestIds: string[] = [];
const checklistIds: string[] = [];
const cleaningProfileIds: string[] = [];
const groupIds: string[] = [];
let hierarchy: Awaited<ReturnType<typeof createHierarchy>> | undefined;
let grants: ReauthGrant = [];

type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const send = (token: string, password: string | null, method: Method, url: string, payload?: unknown) =>
  app.inject({
    method, url,
    headers: { authorization: `Bearer ${token}`, ...(password ? { 'x-reauth-password': password } : {}) },
    ...(payload !== undefined ? { payload: payload as any } : {}),
  });
const signatures = (username: string, since: Date) => prisma.auditTrail.count({
  where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
const lastAudit = (action: string, targetId: string) => prisma.auditTrail.findFirst({
  where: { action, targetId }, orderBy: { chainPosition: 'desc' }, select: { reason: true, afterValue: true },
});

/** Change-reason refusals: missing, blank, spaces only, 4 characters. */
const BAD_CHANGE = [undefined, '', '      ', 'abcd'];
/** Decision-remark refusals: missing, blank, spaces only, 2 characters. */
const BAD_REMARK = [undefined, '', '     ', 'ok'];

/**
 * Sends each bad value with the CORRECT password (policy row on for this role,
 * always-on for SA) and expects 400 `code` with no signature row.
 */
async function refusesEach(
  as: 'sa' | 'mgr', method: Method, url: string, build: (reason: unknown) => unknown, code: string, bad = BAD_CHANGE,
) {
  const [token, pw, user] = as === 'sa' ? [saToken, SA_PW, SA] : [mgrToken, MGR_PW, MGR];
  for (const r of bad) {
    const since = new Date();
    const res = await send(token, pw, method, url, build(r));
    expect({ r, status: res.statusCode, error: res.json().error }, res.body).toEqual({ r, status: 400, error: code });
    expect(await signatures(user, since)).toBe(0);
  }
}

/** An always-on action refused for its reason answers 400, never 401 REAUTH_REQUIRED. */
async function refusedBeforeAlwaysOnGate(method: Method, url: string, payload: unknown, code: string) {
  const since = new Date();
  const res = await send(saToken, null, method, url, payload);
  expect(res.statusCode, res.body).toBe(400);
  expect(res.json().error).toBe(code);
  expect(await signatures(SA, since)).toBe(0);
}

const withReason = (extra: Record<string, unknown>) => (r: unknown) => (r === undefined ? { ...extra } : { ...extra, reason: r });

beforeAll(async () => {
  app = await buildApp([
    { prefix: '/api/admin-requests', plugin: adminRequestRoutes },
    { prefix: '/api/filter-cleaning-profiles', plugin: cleaningProfileRoutes },
    { prefix: '/api/checklist-profiles', plugin: checklistProfileRoutes },
    { prefix: '/api/equipment-groups', plugin: equipmentGroupRoutes },
  ]);
  userIds.push(await createUser(SA, 'SUPER_ADMIN', SA_PW));
  await createRole(MGR_ROLE, [
    'USER_READ', 'USER_UPDATE', 'USER_ENABLE_DISABLE', 'USER_UNLOCK', 'USER_RESET_PASSWORD',
    'ADMIN_REQUEST_APPROVE', 'ADMIN_REQUEST_REJECT', 'NOTIFICATION_DELETE',
    'CP_PAGE_CREATE', 'CP_PAGE_EDIT', 'CP_PAGE_DELETE', 'FCP_READ',
    'CHECKLIST_CREATE', 'CHECKLIST_EDIT', 'CHECKLIST_DELETE',
    'EG_CREATE', 'EG_EDIT', 'EG_DELETE', 'EG_VIEW',
  ]);
  await prisma.role.update({ where: { name: MGR_ROLE }, data: { hierarchyLevel: 5 } });
  mgrId = await createUser(MGR, MGR_ROLE, MGR_PW);
  userIds.push(mgrId);
  grants = await addReauth([
    'ENABLE_USER', 'DISABLE_USER', 'UNLOCK_USER', 'RESET_PASSWORD', 'PROCESS_RESET_REQUEST',
    'APPROVE_ADMIN_REQUEST', 'DELETE_NOTIFICATION', 'BULK_DELETE_NOTIFICATIONS',
    'CREATE_CLEANING_PROFILE', 'UPDATE_CLEANING_PROFILE', 'DELETE_CLEANING_PROFILE',
    'CREATE_CHECKLIST_PROFILE', 'UPDATE_CHECKLIST_PROFILE', 'DELETE_CHECKLIST_PROFILE',
    'CREATE_EQUIPMENT_GROUP', 'UPDATE_EQUIPMENT_GROUP', 'DELETE_EQUIPMENT_GROUP',
  ].map((a) => [a, MGR_ROLE] as [string, string]));
  saToken = await login(app, SA, SA_PW);
  mgrToken = await login(app, MGR, MGR_PW);
  hierarchy = await createHierarchy(`RMK${SUF}`);
});

afterAll(async () => {
  await cleanupAll([
    ['reauth', () => removeReauth(grants)],
    ['equipment groups', async () => {
      await prisma.equipmentGroupVersion.deleteMany({ where: { groupId: { in: groupIds } } });
      await prisma.equipmentGroupInstrument.deleteMany({ where: { groupId: { in: groupIds } } });
      await prisma.equipmentGroup.deleteMany({ where: { id: { in: groupIds } } });
    }],
    ['checklists', () => prisma.checklistProfile.deleteMany({ where: { id: { in: checklistIds } } })],
    ['cleaning profiles', () => prisma.filterCleaningProfile.deleteMany({ where: { id: { in: cleaningProfileIds } } })],
    ['hierarchy', () => deleteHierarchy(hierarchy)],
    ['notifications', async () => {
      await prisma.notification.deleteMany({ where: { id: { in: notificationIds } } });
      // The SUPER_ADMIN notice each submitted admin request raises.
      for (const id of adminRequestIds) await prisma.notification.deleteMany({ where: { metadata: { path: ['requestId'], equals: id } } });
    }],
    ['reset requests', () => prisma.passwordResetRequest.deleteMany({ where: { id: { in: resetRequestIds } } })],
    ['admin requests', () => prisma.adminRequest.deleteMany({ where: { id: { in: adminRequestIds } } })],
    ['role configs', () => prisma.roleConfig.deleteMany({ where: { role: { in: roleNames } } })],
    ['user configs', () => prisma.userConfig.deleteMany({ where: { userId: { in: userIds } } })],
    ['users', () => deleteUsers(userIds)],
    ['roles', () => deleteRoles(roleNames)],
    ['app', () => app?.close()],
  ]);
});

const newOperator = async (tag: string, status: 'ENABLED' | 'DISABLED' | 'LOCKED' = 'ENABLED') => {
  const id = await createUser(`rmk_${tag}_${runSuffix()}`.toLowerCase(), 'OPERATOR', 'RmkOp@2026xY');
  userIds.push(id);
  // Department is mandatory on every edit since 2026-12-01.
  await prisma.user.update({ where: { id }, data: { department: 'Operations', ...(status !== 'ENABLED' ? { status } : {}) } });
  return id;
};

// ─── Users ─────────────────────────────────────────────────────────────

describe('Users: every account change needs a reason (>= 5), before the signature', () => {
  it('the policy rows really gate this file\'s role: a VALID reason without the password is 401', async () => {
    // Without this, "no REAUTH_* row" below would pass even if the reason were
    // checked after the gate (a gate that never fires writes no row either).
    const id = await newOperator('gate', 'DISABLED');
    for (const [method, url, body, action] of [
      ['POST', `/api/users/${id}/enable`, { reason: VALID }, 'ENABLE_USER'],
      ['POST', '/api/notifications/bulk-delete', { ids: [id], reason: VALID }, 'BULK_DELETE_NOTIFICATIONS'],
      ['PATCH', `/api/filter-cleaning-profiles/${id}/toggle-status`, { reason: VALID }, 'UPDATE_CLEANING_PROFILE'],
      ['POST', '/api/checklist-profiles', { name: `RMK gate ${SUF}`, reason: VALID }, 'CREATE_CHECKLIST_PROFILE'],
    ] as const) {
      const res = await send(mgrToken, null, method, url, body);
      if (action === 'UPDATE_CLEANING_PROFILE') {
        // An unknown profile is refused (404) before the gate — D03-09 — which is
        // itself proof the reason check (before it) passed.
        expect(res.statusCode, res.body).toBe(404);
        continue;
      }
      expect({ status: res.statusCode, error: res.json().error, action: res.json().action }).toEqual({ status: 401, error: 'REAUTH_REQUIRED', action });
    }
  });

  it('enable / disable / unlock / reset-password refuse a bad reason unsigned (policy row on)', async () => {
    const id = await newOperator('pol', 'DISABLED');
    await refusesEach('mgr', 'POST', `/api/users/${id}/enable`, withReason({}), 'REMARKS_REQUIRED');
    await refusesEach('mgr', 'POST', `/api/users/${id}/disable`, withReason({}), 'REMARKS_REQUIRED');
    await refusesEach('mgr', 'POST', `/api/users/${id}/unlock`, withReason({ newPassword: 'Unlock@2026xY' }), 'REMARKS_REQUIRED');
    await refusesEach('mgr', 'POST', `/api/users/${id}/reset-password`, withReason({ newPassword: 'Reset@2026xY' }), 'REMARKS_REQUIRED');
    expect((await prisma.user.findUnique({ where: { id } }))?.status).toBe('DISABLED');
  });

  it('edit / delete / bulk delete (always-on) refuse a bad reason with or without a password', async () => {
    const id = await newOperator('ao');
    await refusesEach('sa', 'PUT', `/api/users/${id}`, withReason({ fullName: 'Changed' }), 'REMARKS_REQUIRED');
    await refusesEach('sa', 'DELETE', `/api/users/${id}`, withReason({}), 'REMARKS_REQUIRED');
    await refusesEach('sa', 'POST', '/api/users/bulk-delete', withReason({ userIds: [id] }), 'REMARKS_REQUIRED');
    await refusedBeforeAlwaysOnGate('PUT', `/api/users/${id}`, { fullName: 'Changed' }, 'REMARKS_REQUIRED');
    await refusedBeforeAlwaysOnGate('DELETE', `/api/users/${id}`, { reason: 'abc' }, 'REMARKS_REQUIRED');
    await refusedBeforeAlwaysOnGate('POST', '/api/users/bulk-delete', { userIds: [id], reason: '    ' }, 'REMARKS_REQUIRED');
    expect(await prisma.user.findUnique({ where: { id } })).not.toBeNull();
  });

  it('a valid reason is written, trimmed, to each audit row', async () => {
    const id = await newOperator('ok', 'DISABLED');
    expect((await send(mgrToken, MGR_PW, 'POST', `/api/users/${id}/enable`, { reason: VALID })).statusCode).toBe(200);
    expect((await lastAudit('USER_ENABLED', id))?.reason).toBe(TRIMMED);
    expect((await send(mgrToken, MGR_PW, 'POST', `/api/users/${id}/disable`, { reason: VALID })).statusCode).toBe(200);
    expect((await lastAudit('USER_DISABLED', id))?.reason).toBe(TRIMMED);
    await prisma.user.update({ where: { id }, data: { status: 'LOCKED' } });
    expect((await send(mgrToken, MGR_PW, 'POST', `/api/users/${id}/unlock`, { newPassword: 'Unlock@2026xY', reason: VALID })).statusCode).toBe(200);
    expect((await lastAudit('ACCOUNT_UNLOCKED', id))?.reason).toBe(TRIMMED);
    expect((await send(mgrToken, MGR_PW, 'POST', `/api/users/${id}/reset-password`, { newPassword: 'Reset@2026xYz', reason: VALID })).statusCode).toBe(200);
    expect((await lastAudit('PASSWORD_RESET', id))?.reason).toBe(TRIMMED);
    const put = await send(saToken, SA_PW, 'PUT', `/api/users/${id}`, { fullName: 'Rmk Renamed', reason: VALID });
    expect(put.statusCode, put.body).toBe(200);
    expect((await lastAudit('USER_UPDATED', id))?.reason).toBe(TRIMMED);
    const del = await send(saToken, SA_PW, 'DELETE', `/api/users/${id}?reason=${encodeURIComponent('Left the company')}`);
    expect(del.statusCode, del.body).toBe(200);
    expect((await lastAudit('USER_DELETED', id))?.reason).toBe('Left the company');
  });

  it('bulk delete records the reason on every row', async () => {
    const a = await newOperator('b1');
    const b = await newOperator('b2');
    const res = await send(saToken, SA_PW, 'POST', '/api/users/bulk-delete', { userIds: [a, b], reason: VALID });
    expect(res.statusCode, res.body).toBe(200);
    expect((await lastAudit('BULK_USER_DELETED', a))?.reason).toBe(TRIMMED);
    expect((await lastAudit('BULK_USER_DELETED', b))?.reason).toBe(TRIMMED);
  });
});

describe('Password-reset requests: decision remarks >= 3, audited', () => {
  it('refuses short remarks unsigned and writes the notes to the approval row', async () => {
    const id = await newOperator('rr');
    const reqRow = await prisma.passwordResetRequest.create({ data: { userId: id, status: 'PENDING' } });
    resetRequestIds.push(reqRow.id);
    await refusesEach('mgr', 'POST', `/api/users/reset-requests/${reqRow.id}/process`,
      (r) => ({ action: 'approve', newPassword: 'Approve@2026xY', ...(r === undefined ? {} : { notes: r }) }), 'REMARKS_REQUIRED', BAD_REMARK);
    const ok = await send(mgrToken, MGR_PW, 'POST', `/api/users/reset-requests/${reqRow.id}/process`,
      { action: 'approve', newPassword: 'Approve@2026xY', notes: '  Caller verified  ' });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await lastAudit('PASSWORD_RESET_REQUEST_APPROVED', id))?.reason).toBe('Caller verified');
  });
});

// ─── Roles + role / user config ─────────────────────────────────────────

describe('Roles: create / every edit / delete need a reason (>= 5)', () => {
  it('refuses a bad reason with or without the password; nothing written', async () => {
    const name = `RMKC_${runSuffix()}`;
    roleNames.push(name);
    await refusesEach('sa', 'POST', '/api/roles', withReason({ name, displayName: name, hierarchyLevel: 1, permissions: [] }), 'REASON_REQUIRED');
    await refusedBeforeAlwaysOnGate('POST', '/api/roles', { name, displayName: name, hierarchyLevel: 1 }, 'REASON_REQUIRED');
    expect(await prisma.role.findUnique({ where: { name } })).toBeNull();

    const existing = `RMKE_${runSuffix()}`;
    roleNames.push(existing);
    await createRole(existing, []);
    // A colour-only edit needs one too now (it used to pass without).
    await refusesEach('sa', 'PUT', `/api/roles/${existing}`, withReason({ color: '#123456' }), 'REASON_REQUIRED');
    await refusedBeforeAlwaysOnGate('PUT', `/api/roles/${existing}`, { color: '#123456' }, 'REASON_REQUIRED');
    await refusesEach('sa', 'DELETE', `/api/roles/${existing}`, withReason({}), 'REASON_REQUIRED');
    await refusedBeforeAlwaysOnGate('DELETE', `/api/roles/${existing}`, {}, 'REASON_REQUIRED');
    // Role config: a home-widget-only save needs one too.
    await refusesEach('sa', 'PUT', `/api/config/roles/${existing}`, withReason({ homeWidgets: ['w'] }), 'REASON_REQUIRED');
    await refusedBeforeAlwaysOnGate('PUT', `/api/config/roles/${existing}`, { homeWidgets: ['w'] }, 'REASON_REQUIRED');
    // Per-user overrides: the sidebar "Reset to role default" is an empty list.
    const uid = await newOperator('ucfg');
    await refusesEach('sa', 'PUT', `/api/config/users/${uid}`, withReason({ sidebarItems: [] }), 'REASON_REQUIRED');
    await refusedBeforeAlwaysOnGate('PUT', `/api/config/users/${uid}`, { sidebarItems: [] }, 'REASON_REQUIRED');
    expect(await prisma.role.findUnique({ where: { name: existing } })).not.toBeNull();
  });

  it('writes the reason to ROLE_CREATED / ROLE_UPDATED / CONFIG_CHANGED / ROLE_DELETED', async () => {
    const name = `RMKV_${runSuffix()}`;
    roleNames.push(name);
    const c = await send(saToken, SA_PW, 'POST', '/api/roles', { name, displayName: name, hierarchyLevel: 1, permissions: [], reason: VALID });
    expect(c.statusCode, c.body).toBe(200);
    expect((await lastAudit('ROLE_CREATED', name))?.reason).toBe(TRIMMED);
    const u = await send(saToken, SA_PW, 'PUT', `/api/roles/${name}`, { color: '#abcdef', reason: 'Colour aligned with QA' });
    expect(u.statusCode, u.body).toBe(200);
    expect((await lastAudit('ROLE_UPDATED', name))?.reason).toBe('Colour aligned with QA');
    const rc = await send(saToken, SA_PW, 'PUT', `/api/config/roles/${name}`, { homeWidgets: ['w1'], reason: 'Dashboard tidy-up' });
    expect(rc.statusCode, rc.body).toBe(200);
    expect((await lastAudit('CONFIG_CHANGED', name))?.reason).toBe('Dashboard tidy-up');
    const uid = await newOperator('ucfg2');
    const uc = await send(saToken, SA_PW, 'PUT', `/api/config/users/${uid}`, { sidebarItems: [], reason: 'Reset to role default' });
    expect(uc.statusCode, uc.body).toBe(200);
    expect((await lastAudit('CONFIG_CHANGED', uid))?.reason).toBe('Reset to role default');
    const d = await send(saToken, SA_PW, 'DELETE', `/api/roles/${name}`, { reason: VALID });
    expect(d.statusCode, d.body).toBe(200);
    expect((await lastAudit('ROLE_DELETED', name))?.reason).toBe(TRIMMED);
  });
});

// ─── Admin requests ─────────────────────────────────────────────────────

describe('Admin requests: requester remarks and decision remarks >= 3 on the server', () => {
  it('submit (public) refuses missing / short remarks and writes nothing', async () => {
    const employee = `rmk_req_${SUF}`.toLowerCase();
    for (const r of BAD_REMARK) {
      const res = await app.inject({
        method: 'POST', url: '/api/admin-requests',
        payload: { requestType: 'UNLOCK', requesterName: 'Rmk', requesterEmployeeId: employee, requestData: { username: employee }, ...(r === undefined ? {} : { remarks: r }) },
      });
      expect({ r, status: res.statusCode, error: res.json().error }).toEqual({ r, status: 400, error: 'REMARKS_REQUIRED' });
    }
    expect(await prisma.adminRequest.count({ where: { requesterEmployeeId: employee } })).toBe(0);
  });

  it('submit writes the typed remarks FIRST in the audit reason, the system sentence after', async () => {
    const employee = `rmk_req2_${SUF}`.toLowerCase();
    const res = await app.inject({
      method: 'POST', url: '/api/admin-requests',
      payload: { requestType: 'UNLOCK', requesterName: 'Rmk', requesterEmployeeId: employee, requestData: { username: employee }, remarks: '  Locked out after leave  ' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().requestId as string;
    adminRequestIds.push(id);
    expect((await prisma.adminRequest.findUnique({ where: { id } }))?.remarks).toBe('Locked out after leave');
    const row = await lastAudit('ADMIN_REQUEST_SUBMITTED', id);
    expect(row?.reason?.startsWith('Locked out after leave — Unlock Account request for')).toBe(true);
    expect((row?.afterValue as any)?.remarks).toBe('Locked out after leave');
  });

  it('process refuses decision remarks under 3 characters unsigned; an approval audits them first and passes them to the account change', async () => {
    const target = await newOperator('ar', 'DISABLED');
    const username = (await prisma.user.findUnique({ where: { id: target } }))!.username;
    const r = await prisma.adminRequest.create({
      data: { requestType: 'ENABLE_ACCOUNT', requesterName: 'Rmk', requesterEmployeeId: username, requestData: { username }, remarks: 'please enable', status: 'PENDING' },
    });
    adminRequestIds.push(r.id);
    await refusesEach('mgr', 'POST', `/api/admin-requests/${r.id}/process`,
      (x) => ({ action: 'approve', ...(x === undefined ? {} : { adminRemarks: x }) }), 'REMARKS_REQUIRED', BAD_REMARK);
    expect((await prisma.adminRequest.findUnique({ where: { id: r.id } }))?.status).toBe('PENDING');

    const ok = await send(mgrToken, MGR_PW, 'POST', `/api/admin-requests/${r.id}/process`, { action: 'approve', adminRemarks: '  Verified with HR  ' });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await lastAudit('ADMIN_REQUEST_APPROVED', r.id))?.reason?.startsWith('Verified with HR — Enable Account request for')).toBe(true);
    // The account change the approval made carries a reason naming the request.
    expect((await lastAudit('USER_ENABLED', target))?.reason).toBe(`Verified with HR — Approved admin request (Enable Account) ${r.id}`);
  });
});

// ─── Notifications ──────────────────────────────────────────────────────

describe('Notification delete (single + bulk): reason >= 5, audited', () => {
  const newNotification = async () => {
    const n = await prisma.notification.create({ data: { type: 'USER_CREATED', title: `RMK ${SUF}`, message: 'remarks test', forUserId: MGR } });
    notificationIds.push(n.id);
    return n.id;
  };

  it('refuses a bad reason unsigned (policy rows on)', async () => {
    const id = await newNotification();
    await refusesEach('mgr', 'DELETE', `/api/notifications/${id}`, withReason({}), 'REMARKS_REQUIRED');
    await refusesEach('mgr', 'POST', '/api/notifications/bulk-delete', withReason({ ids: [id] }), 'REMARKS_REQUIRED');
    expect(await prisma.notification.findUnique({ where: { id } })).not.toBeNull();
  });

  it('writes the reason to NOTIFICATION_DELETED and NOTIFICATIONS_BULK_DELETED', async () => {
    const one = await newNotification();
    const del = await send(mgrToken, MGR_PW, 'DELETE', `/api/notifications/${one}`, { reason: VALID });
    expect(del.statusCode, del.body).toBe(200);
    expect((await lastAudit('NOTIFICATION_DELETED', one))?.reason).toBe(TRIMMED);

    const two = await newNotification();
    const since = new Date();
    const bulk = await send(mgrToken, MGR_PW, 'POST', '/api/notifications/bulk-delete', { ids: [two], reason: 'Duplicate alerts' });
    expect(bulk.statusCode, bulk.body).toBe(200);
    const row = await prisma.auditTrail.findFirst({ where: { action: 'NOTIFICATIONS_BULK_DELETED', userId: MGR, timestamp: { gte: since } } });
    expect(row?.reason).toBe('Duplicate alerts');
  });
});

// ─── Backup restore ─────────────────────────────────────────────────────

describe('Backup restore: reason >= 5 in the form, before the always-on signature', () => {
  const upload = (reason: string | undefined) => {
    const b = `----rmk${SUF}`;
    const parts = [
      ...(reason === undefined ? [] : [`--${b}`, 'Content-Disposition: form-data; name="reason"', '', reason]),
      `--${b}`, 'Content-Disposition: form-data; name="file"; filename="b.json"', 'Content-Type: application/json', '', '{}',
      `--${b}--`, '',
    ];
    return { body: Buffer.from(parts.join('\r\n')), contentType: `multipart/form-data; boundary=${b}` };
  };

  it.each([[undefined], [''], ['      '], ['abcd']])('reason %j: 400 REMARKS_REQUIRED with or without the password, no signature', async (reason) => {
    for (const pw of [SA_PW, null]) {
      const since = new Date();
      const mp = upload(reason);
      const res = await app.inject({
        method: 'POST', url: '/api/backup/restore',
        headers: { authorization: `Bearer ${saToken}`, 'content-type': mp.contentType, ...(pw ? { 'x-reauth-password': pw } : {}) },
        payload: mp.body,
      });
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().error).toBe('REMARKS_REQUIRED');
      expect(await signatures(SA, since)).toBe(0);
    }
  });
});

// ─── Master data ────────────────────────────────────────────────────────

const INSTRUMENTS = [1, 2, 3].map((i) => ({
  instrumentId: `RMK-I${i}`, uom: 'bar', instrumentMin: 0, instrumentMax: 10, operatingMin: 1, operatingMax: 9, leastCount: 0.1,
}));

describe('Cleaning profiles: create / save / toggle / archive need a reason (>= 5)', () => {
  it('refuses a bad reason unsigned (policy rows on)', async () => {
    const id = await createCleaningProfile(`RMK CP ${SUF}`, mgrId);
    cleaningProfileIds.push(id);
    await refusesEach('mgr', 'POST', '/api/filter-cleaning-profiles', withReason({ name: 'x', stages: [{ nodeType: 'START' }, { nodeType: 'END' }] }), 'REMARKS_REQUIRED');
    await refusesEach('mgr', 'PUT', `/api/filter-cleaning-profiles/${id}`, withReason({ name: 'renamed' }), 'REMARKS_REQUIRED');
    await refusesEach('mgr', 'PATCH', `/api/filter-cleaning-profiles/${id}/toggle-status`, withReason({ toggle: true }), 'REMARKS_REQUIRED');
    await refusesEach('mgr', 'DELETE', `/api/filter-cleaning-profiles/${id}`, withReason({}), 'REMARKS_REQUIRED');
    expect((await prisma.filterCleaningProfile.findUnique({ where: { id } }))?.status).toBe('ACTIVE');
  });

  it('writes the reason to DEACTIVATED and ARCHIVED', async () => {
    const id = await createCleaningProfile(`RMK CP2 ${SUF}`, mgrId);
    cleaningProfileIds.push(id);
    const t = await send(mgrToken, MGR_PW, 'PATCH', `/api/filter-cleaning-profiles/${id}/toggle-status`, { toggle: true, reason: VALID });
    expect(t.statusCode, t.body).toBe(200);
    expect((await lastAudit('DEACTIVATED', id))?.reason).toBe(TRIMMED);
    const id2 = await createCleaningProfile(`RMK CP3 ${SUF}`, mgrId);
    cleaningProfileIds.push(id2);
    const a = await send(mgrToken, MGR_PW, 'DELETE', `/api/filter-cleaning-profiles/${id2}?reason=${encodeURIComponent('Superseded by v4')}`);
    expect(a.statusCode, a.body).toBe(200);
    expect((await lastAudit('ARCHIVED', id2))?.reason).toBe('Superseded by v4');
  });
});

describe('Checklist profiles: profile and question writes need a reason (>= 5); reorder does not', () => {
  it('refuses a bad reason unsigned, then records a valid one on the audit row and the version notes', async () => {
    await refusesEach('mgr', 'POST', '/api/checklist-profiles', withReason({ name: `RMK CL ${SUF}` }), 'REMARKS_REQUIRED');

    const c = await send(mgrToken, MGR_PW, 'POST', '/api/checklist-profiles', { name: `RMK CL ${SUF}`, reason: VALID });
    expect(c.statusCode, c.body).toBe(201);
    const id = c.json().id as string;
    checklistIds.push(id);
    expect((await lastAudit('CREATED', id))?.reason).toBe(TRIMMED);

    await refusesEach('mgr', 'PUT', `/api/checklist-profiles/${id}`, withReason({ description: 'd' }), 'REMARKS_REQUIRED');
    await refusesEach('mgr', 'POST', `/api/checklist-profiles/${id}/questions`, withReason({ question: 'Q?' }), 'REMARKS_REQUIRED');

    const u = await send(mgrToken, MGR_PW, 'PUT', `/api/checklist-profiles/${id}`, { description: 'd', reason: 'Wording per SOP rev 3' });
    expect(u.statusCode, u.body).toBe(200);
    expect((await lastAudit('UPDATED', id))?.reason).toBe('Wording per SOP rev 3');
    const v1 = await prisma.checklistProfileVersion.findFirst({ where: { profileId: id, versionNumber: 1 } });
    expect(v1?.changeNotes).toBe('Wording per SOP rev 3 — profile metadata updated');

    const q = await send(mgrToken, MGR_PW, 'POST', `/api/checklist-profiles/${id}/questions`, { question: 'Hoses clean?', reason: 'New SOP check' });
    expect(q.statusCode, q.body).toBe(201);
    const qid = q.json().id as string;
    await refusesEach('mgr', 'PUT', `/api/checklist-profiles/${id}/questions/${qid}`, withReason({ question: 'Hoses clean now?' }), 'REMARKS_REQUIRED');
    await refusesEach('mgr', 'DELETE', `/api/checklist-profiles/${id}/questions/${qid}`, withReason({}), 'REMARKS_REQUIRED');

    // Reorder: one request per up/down click — no reason required (accepted when sent).
    const ro = await send(mgrToken, MGR_PW, 'PUT', `/api/checklist-profiles/${id}/reorder`, { questionIds: [qid] });
    expect(ro.statusCode, ro.body).toBe(200);

    const dq = await send(mgrToken, MGR_PW, 'DELETE', `/api/checklist-profiles/${id}/questions/${qid}`, { reason: 'Duplicate question' });
    expect(dq.statusCode, dq.body).toBe(200);
    expect((await lastAudit('CHECKLIST_QUESTION_DELETED', id))?.reason).toBe('Duplicate question');

    await refusesEach('mgr', 'DELETE', `/api/checklist-profiles/${id}`, withReason({}), 'REMARKS_REQUIRED');
    const d = await send(mgrToken, MGR_PW, 'DELETE', `/api/checklist-profiles/${id}`, { reason: 'Created by mistake' });
    expect(d.statusCode, d.body).toBe(200);
    expect((await lastAudit('DELETED', id))?.reason).toBe('Created by mistake');
  });
});

describe('Equipment groups: create / update / delete need a reason (>= 5)', () => {
  it('refuses a bad reason unsigned, then audits a valid one and uses it as the version notes', async () => {
    const blockId = hierarchy!.blockId;
    await refusesEach('mgr', 'POST', '/api/equipment-groups', withReason({ name: `RMK EG ${SUF}`, blockId, instruments: INSTRUMENTS }), 'REMARKS_REQUIRED');

    const c = await send(mgrToken, MGR_PW, 'POST', '/api/equipment-groups', { name: `RMK EG ${SUF}`, blockId, instruments: INSTRUMENTS, reason: VALID });
    expect(c.statusCode, c.body).toBe(201);
    const id = c.json().id as string;
    groupIds.push(id);
    expect((await lastAudit('EQUIPMENT_GROUP_CREATED', id))?.reason).toBe(TRIMMED);

    await refusesEach('mgr', 'PUT', `/api/equipment-groups/${id}`, withReason({ instruments: INSTRUMENTS }), 'REMARKS_REQUIRED');
    const u = await send(mgrToken, MGR_PW, 'PUT', `/api/equipment-groups/${id}`, { instruments: INSTRUMENTS, reason: 'Gauge recalibrated' });
    expect(u.statusCode, u.body).toBe(200);
    expect((await lastAudit('EQUIPMENT_GROUP_UPDATED', id))?.reason).toBe('Gauge recalibrated');
    expect((await prisma.equipmentGroupVersion.findFirst({ where: { groupId: id }, orderBy: { versionNumber: 'desc' } }))?.changeNotes).toBe('Gauge recalibrated');

    await refusesEach('mgr', 'DELETE', `/api/equipment-groups/${id}`, withReason({}), 'REMARKS_REQUIRED');
    const d = await send(mgrToken, MGR_PW, 'DELETE', `/api/equipment-groups/${id}`, { reason: 'Instrument set retired' });
    expect(d.statusCode, d.body).toBe(200);
    expect((await lastAudit('EQUIPMENT_GROUP_DELETED', id))?.reason).toBe('Instrument set retired');
  });
});
