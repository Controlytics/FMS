/**
 * AHU ON/OFF requests (operator 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md § A),
 * end to end through the routes.
 *
 *  - Roles: the `ahu-state-approval` config names who may request / approve; a
 *    role not named is 403 FORBIDDEN_ROLE; an empty list = Super Admin only.
 *  - Every refusal comes BEFORE the signature (no REAUTH_* row; this file's
 *    roles are on the re-auth policy of the three actions).
 *  - Remarks mandatory; already in that state; already pending; one pending per AHU.
 *  - Approve flips ahus.running_state (AHU_STATE_CHANGED with the remarks as
 *    reason); reject changes nothing; nobody decides their own request.
 *  - D2: REFUSE refuses ON (request AND approval) while a filter of the AHU is in
 *    a cleaning cycle; FREEZE allows it.
 *  - A Super Admin's own request is applied at once, recorded as
 *    superAdminExemptGates ['AHU_STATE_APPROVAL']; REFUSE still applies to it.
 *  - GET /ahus (state + pending), GET /requests (status / AHU / period), and the
 *    running map, which every signed-in user may read.
 *
 * The config is mocked at its one reader (no shared system_config row is
 * written). Owned fixtures; the fixture deletes the AHUs' requests before the AHUs (RESTRICT since DB-13).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, internalErrors } from '../../../e2e/test-helper.js';
import { addReauth, removeReauth, type ReauthGrant } from '../../../e2e/support/owned-fixtures.js';
import { prisma } from '../../../lib/prisma.js';
import { toDateColumnDay } from '../../../lib/date-range-guard.js';
import ahuStateRoutes from '../routes.js';
import filterOperationsRoutes from '../../filter-operations/routes.js';
import { FoFixture } from '../../filter-operations/__tests__/support/fo-fixtures.js';

const cfg = vi.hoisted(() => ({ value: { requestRoles: [] as string[], approveRoles: [] as string[], midCleaningOnPolicy: 'REFUSE' as 'REFUSE' | 'FREEZE' } }));
vi.mock('../../config/request-approval-config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config/request-approval-config.js')>();
  return { ...actual, getAhuStateApprovalConfig: async () => ({ ...cfg.value }) };
});

const fx = new FoFixture('AHS');
let app: FastifyInstance;
let REQ = ''; let APR = ''; let NOBODY = ''; let OPS = '';
let req1: { id: string; username: string };
let req2: { id: string; username: string };
let apr: { id: string; username: string };
let sa: { id: string; username: string };
let none: { id: string; username: string };
let ops: { id: string; username: string };
let opsH: Record<string, string>;
let reqH: Record<string, string>; let req2H: Record<string, string>; let aprH: Record<string, string>; let saH: Record<string, string>; let noneH: Record<string, string>;
let B1 = ''; let B2 = ''; let CP = ''; let FP = '';
let grants: ReauthGrant = [];

const post = (url: string, payload: Record<string, unknown>, h: Record<string, string>) =>
  app.inject({ method: 'POST', url, headers: { ...h, 'x-reauth-password': fx.password }, payload: { _currentPassword: fx.password, ...payload } });
const get = (url: string, h: Record<string, string>) => app.inject({ method: 'GET', url, headers: h });
const signatures = (username: string, since: Date) => prisma.auditTrail.count({
  where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
const ahuRow = (id: string) => prisma.ahu.findUnique({ where: { id }, select: { name: true, runningState: true, runningStateChangedByName: true, runningStateChangedAt: true } });
const ahu = async (label: string, block = B1) => {
  const id = await fx.node('AHU', label, block);
  return { id, name: (await ahuRow(id))!.name };
};
/** Pass OMIT as the remarks to send none at all. */
const OMIT = Symbol('omit');
const request = (ahuIds: string[], targetState: 'ON' | 'OFF', h = reqH, remarks: unknown = 'Area handed over to production') =>
  post('/api/ahu-state/requests', { ahuIds, targetState, ...(remarks === OMIT ? {} : { remarks }) }, h);
const decide = (requestIds: string[], action: 'SWITCH' | 'APPROVE' | 'REJECT', h = aprH, remarks: unknown = 'Checked with production') =>
  post('/api/ahu-state/requests/decide', { requestIds, action, ...(remarks === OMIT ? {} : { remarks }) }, h);
const expectCode = (res: { statusCode: number; json: () => any; body: string }, status: number, code: string) =>
  expect([res.statusCode, res.json().error], res.body).toEqual([status, code]);

beforeAll(async () => {
  app = await buildApp([{ plugin: ahuStateRoutes, prefix: '/api/ahu-state' }, { plugin: filterOperationsRoutes, prefix: '/api/filters' }]);
  REQ = await fx.role('REQ', ['AHU_STATE_VIEW', 'AHU_STATE_REQUEST']);
  APR = await fx.role('APR', ['AHU_STATE_VIEW', 'AHU_STATE_APPROVE', 'AHU_STATE_REQUEST']);
  NOBODY = await fx.role('NOB', ['ASSET_READ']);
  OPS = await fx.role('OPS', ['FILTER_OPERATE', 'ASSET_READ']);
  req1 = await fx.user('req1', REQ);
  req2 = await fx.user('req2', REQ);
  apr = await fx.user('apr', APR);
  sa = await fx.user('sa', 'SUPER_ADMIN');
  none = await fx.user('none', NOBODY);
  ops = await fx.user('ops', OPS);
  B1 = await fx.node('BLOCK', 'B1');
  B2 = await fx.node('BLOCK', 'B2');
  ({ cleaningProfileId: CP, filterProfileId: FP } = await fx.pipeline({ name: 'AS', stages: ['WASH_IN', 'STORAGE_IN'] }, sa.id));
  grants = await addReauth(['REQUEST_AHU_STATE', 'APPROVE_AHU_STATE', 'REJECT_AHU_STATE'].flatMap((a) => [[a, REQ], [a, APR]] as Array<[string, string]>));
  reqH = await fx.login(app, req1.username);
  req2H = await fx.login(app, req2.username);
  aprH = await fx.login(app, apr.username);
  saH = await fx.login(app, sa.username);
  noneH = await fx.login(app, none.username);
  opsH = await fx.login(app, ops.username);
}, 90_000);

afterAll(async () => {
  try {
    await removeReauth(grants);
    await fx.cleanup();
  } finally { await app?.close(); }
}, 90_000);

beforeEach(() => {
  internalErrors.length = 0;
  cfg.value = { requestRoles: [REQ, APR], approveRoles: [APR], midCleaningOnPolicy: 'REFUSE' };
});
afterEach(() => { expect(internalErrors).toEqual([]); });

describe('raising a request', () => {
  it('a valid request: one PENDING row per AHU sharing a batch, audited with the remarks as reason, the switch role told', async () => {
    const a = await ahu('RQ1'); const b = await ahu('RQ2');
    const res = await request([a.id, b.id, a.id], 'ON');
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body.appliedAtOnce).toBe(false);
    expect(body.requests).toHaveLength(2);
    expect(body.requests.map((r: any) => [r.ahuName, r.targetState, r.status]).sort()).toEqual([[a.name, 'ON', 'PENDING'], [b.name, 'ON', 'PENDING']].sort());
    const rows = await prisma.ahuStateRequest.findMany({ where: { batchId: body.batchId } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.requestedBy === req1.id && r.requestedByName === req1.username && r.requestRemarks === 'Area handed over to production')).toBe(true);
    const audit = await prisma.auditTrail.findFirst({ where: { action: 'AHU_STATE_REQUESTED', targetId: rows[0].id } });
    expect(audit!.reason).toBe('Area handed over to production');
    expect((audit!.afterValue as any).name).toBeTruthy();
    // Nothing switched yet.
    expect((await ahuRow(a.id))!.runningState).toBe('OFF');
    const notice = await prisma.notification.findFirst({ where: { forRole: APR, type: 'AHU_STATE_REQUESTED', createdBy: req1.username }, orderBy: { createdAt: 'desc' } });
    // The switch role is told to open the request and switch the AHU — no "approval" (2026-12-05).
    expect(notice!.title).toBe('AHU ON request to switch (2 AHUs)');
    expect(notice!.message).toContain('to be switched ON. Open AHU → Requests to switch them. Reason: Area handed over to production');
    expect(`${notice!.title} ${notice!.message}`).not.toMatch(/approv/i);
  });

  it.each([
    ['missing', OMIT],
    ['empty', ''],
    ['spaces', '    '],
    ['too short once trimmed', ' ab '],
  ])('remarks %s → 400 REMARKS_REQUIRED before the signature', async (_l, remarks) => {
    const a = await ahu('RQR');
    const since = new Date();
    expectCode(await request([a.id], 'ON', reqH, remarks), 400, 'REMARKS_REQUIRED');
    expect(await signatures(req1.username, since)).toBe(0);
    expect(await prisma.ahuStateRequest.count({ where: { ahuId: a.id } })).toBe(0);
  });

  it('a role not configured to request → 403 FORBIDDEN_ROLE; empty list = Super Admin only', async () => {
    const a = await ahu('RQF');
    cfg.value.requestRoles = [APR];
    const since = new Date();
    expectCode(await request([a.id], 'ON'), 403, 'FORBIDDEN_ROLE');
    cfg.value.requestRoles = [];
    const res = await request([a.id], 'ON');
    expectCode(res, 403, 'FORBIDDEN_ROLE');
    expect(res.json().message).toMatch(/Only Super Admin/);
    expect(await signatures(req1.username, since)).toBe(0);
    // No permission at all → 403 from the permission gate.
    expect((await request([a.id], 'ON', noneH)).statusCode).toBe(403);
  });

  it('already in that state → 409 AHU_ALREADY_IN_STATE; already pending → 409 AHU_REQUEST_PENDING; unknown → 400', async () => {
    const a = await ahu('RQS');
    const since = new Date();
    expectCode(await request([a.id], 'OFF'), 409, 'AHU_ALREADY_IN_STATE');
    expect((await request([a.id], 'ON')).statusCode).toBe(201);
    const since2 = new Date();
    const dup = await request([a.id], 'ON', req2H);
    expectCode(dup, 409, 'AHU_REQUEST_PENDING');
    expect(dup.json().message).toContain(a.name);
    expect(await signatures(req2.username, since2)).toBe(0);
    expectCode(await request(['00000000-0000-4000-8000-000000000000'], 'ON'), 400, 'AHU_TARGET_INVALID');
    expect(await signatures(req1.username, since)).toBe(1); // only the one accepted request signed
  });
});

describe('deciding', () => {
  it('switch: the AHU switches, AHU_STATE_REQUEST_DONE + AHU_STATE_CHANGED carry the remarks, the requester is told', async () => {
    const a = await ahu('DA');
    const id = (await request([a.id], 'ON')).json().requests[0].id;
    const res = await decide([id], 'SWITCH');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ processed: 1, results: [{ id, status: 'APPROVED', targetState: 'ON' }], skipped: [] });
    const row = await ahuRow(a.id);
    expect([row!.runningState, row!.runningStateChangedByName]).toEqual(['ON', apr.username]);
    const r = await prisma.ahuStateRequest.findUnique({ where: { id } });
    expect([r!.status, r!.decidedBy, r!.decisionRemarks]).toEqual(['APPROVED', apr.id, 'Checked with production']);
    const changed = await prisma.auditTrail.findFirst({ where: { action: 'AHU_STATE_CHANGED', targetId: a.id }, orderBy: { chainPosition: 'desc' } });
    expect(changed!.reason).toBe('Checked with production');
    expect(changed!.afterValue).toMatchObject({ name: a.name, status: 'ON', requestId: id });
    expect(changed!.beforeValue).toEqual({ runningState: 'OFF' });
    const done = await prisma.auditTrail.findFirst({ where: { action: 'AHU_STATE_REQUEST_DONE', targetId: id } });
    expect([done!.reason, (done!.afterValue as any).targetState]).toEqual(['Checked with production', 'ON']);
    // The old approval record is no longer written (it stays for the rows written before 2026-12-05).
    expect(await prisma.auditTrail.count({ where: { action: 'AHU_STATE_APPROVED', targetId: id } })).toBe(0);
    // The stored notification type is kept (database enum); its text says switched, not approved.
    const told = await prisma.notification.findFirst({ where: { forUserId: req1.username, type: 'AHU_STATE_APPROVED' }, orderBy: { createdAt: 'desc' } });
    expect(told!.title).toBe('AHU ON/OFF request done (1 AHU)');
    expect(told!.message).toContain(`${apr.username} switched: ${a.name} → ON.`);
    expect(`${told!.title} ${told!.message}`).not.toMatch(/approv/i);
    // And back OFF through another request.
    const off = (await request([a.id], 'OFF')).json().requests[0].id;
    expect((await decide([off], 'SWITCH')).statusCode).toBe(200);
    expect((await ahuRow(a.id))!.runningState).toBe('OFF');
  });

  it('reject: nothing changes; the decision is final (409 INVALID_STATUS)', async () => {
    const a = await ahu('DR');
    const id = (await request([a.id], 'ON')).json().requests[0].id;
    const res = await decide([id], 'REJECT');
    expect(res.statusCode, res.body).toBe(200);
    expect((await ahuRow(a.id))!.runningState).toBe('OFF');
    expect((await prisma.ahuStateRequest.findUnique({ where: { id } }))!.status).toBe('REJECTED');
    expect(await prisma.auditTrail.count({ where: { action: 'AHU_STATE_REJECTED', targetId: id } })).toBe(1);
    expect(await prisma.auditTrail.count({ where: { action: 'AHU_STATE_CHANGED', targetId: a.id } })).toBe(0);
    const since = new Date();
    expectCode(await decide([id], 'SWITCH'), 409, 'INVALID_STATUS');
    expect(await signatures(apr.username, since)).toBe(0);
    // A new request may be raised after a decision.
    expect((await request([a.id], 'ON')).statusCode).toBe(201);
  });

  it('nobody switches their own request; a role not on the switch list is refused; remarks required — all before the signature', async () => {
    const a = await ahu('DS');
    const own = (await request([a.id], 'ON', aprH)).json().requests[0].id;
    const since = new Date();
    expectCode(await decide([own], 'SWITCH', aprH), 403, 'SELF_APPROVAL_FORBIDDEN');
    expectCode(await decide([own], 'REJECT', aprH), 403, 'SELF_APPROVAL_FORBIDDEN');
    expect(await signatures(apr.username, since)).toBe(0);
    // req1 has no AHU_STATE_APPROVE permission → 403 at the permission gate.
    expect((await decide([own], 'SWITCH', reqH)).statusCode).toBe(403);
    const b = await ahu('DS2');
    const other = (await request([b.id], 'ON')).json().requests[0].id;
    cfg.value.approveRoles = [];
    expectCode(await decide([other], 'SWITCH'), 403, 'FORBIDDEN_ROLE');
    cfg.value.approveRoles = [APR];
    expectCode(await decide([other], 'SWITCH', aprH, '  '), 400, 'REMARKS_REQUIRED');
    expect(await signatures(apr.username, since)).toBe(0);
    // A Super Admin may decide another user's request.
    expect((await decide([other], 'SWITCH', saH)).statusCode).toBe(200);
  });

  it('APPROVE (what an APK built before 2026-12-05 sends) still switches, recorded the same way; an unknown action is 400', async () => {
    const a = await ahu('DAL');
    const id = (await request([a.id], 'ON')).json().requests[0].id;
    const res = await decide([id], 'APPROVE');
    expect(res.statusCode, res.body).toBe(200);
    expect((await ahuRow(a.id))!.runningState).toBe('ON');
    expect(await prisma.auditTrail.count({ where: { action: 'AHU_STATE_REQUEST_DONE', targetId: id } })).toBe(1);
    const b = await ahu('DAL2');
    const other = (await request([b.id], 'ON')).json().requests[0].id;
    const since = new Date();
    expect((await post('/api/ahu-state/requests/decide', { requestIds: [other], action: 'DONE', remarks: 'x y z' }, aprH)).statusCode).toBe(400);
    expect(await signatures(apr.username, since)).toBe(0);
  });

  it('bulk: several requests switched at once', async () => {
    const a = await ahu('DB1'); const b = await ahu('DB2');
    const ids = (await request([a.id, b.id], 'ON')).json().requests.map((r: any) => r.id);
    const res = await decide(ids, 'SWITCH');
    expect(res.json()).toMatchObject({ processed: 2, skipped: [] });
    expect((await ahuRow(a.id))!.runningState).toBe('ON');
    expect((await ahuRow(b.id))!.runningState).toBe('ON');
    expectCode(await decide(['00000000-0000-4000-8000-000000000000'], 'SWITCH'), 404, 'NOT_FOUND');
  });
});

describe('D2: ON while a filter of the AHU is being cleaned', () => {
  it('REFUSE: the request is refused before the signature, naming the AHU and the filter', async () => {
    const a = await ahu('PR');
    const f = await fx.filter('PRF', a.id, FP);
    await fx.rawCycle(f, CP, { status: 'IN_PROGRESS', completedAt: null });
    const since = new Date();
    const res = await request([a.id], 'ON');
    expectCode(res, 409, 'AHU_CLEANING_IN_PROGRESS');
    expect(res.json().message).toContain(a.name);
    // The message names the setting as Role Assignments shows it (group label → option label),
    // never a label that appears nowhere on screen (it quoted "Refuse ON while a filter is being cleaned").
    expect(res.json().message).toContain('ON while a filter is being cleaned: "Refuse ON"');
    expect(await signatures(req1.username, since)).toBe(0);
    // OFF is never refused for it (the AHU is OFF already, so only check the policy did not block a request for another AHU).
    const b = await ahu('PR2');
    expect((await request([b.id], 'ON')).statusCode).toBe(201);
  });

  it('REFUSE: an ON request raised before the cleaning started is refused when switched', async () => {
    const a = await ahu('PA');
    const f = await fx.filter('PAF', a.id, FP);
    const id = (await request([a.id], 'ON')).json().requests[0].id;
    await fx.rawCycle(f, CP, { status: 'IN_PROGRESS', completedAt: null });
    const since = new Date();
    expectCode(await decide([id], 'SWITCH'), 409, 'AHU_CLEANING_IN_PROGRESS');
    expect(await signatures(apr.username, since)).toBe(0);
    expect((await prisma.ahuStateRequest.findUnique({ where: { id } }))!.status).toBe('PENDING');
    expect((await ahuRow(a.id))!.runningState).toBe('OFF');
    // Reject is still allowed.
    expect((await decide([id], 'REJECT')).statusCode).toBe(200);
  });

  it('FREEZE: the AHU goes ON with the cleaning in progress (the cleaning then waits, see the gate suite)', async () => {
    cfg.value.midCleaningOnPolicy = 'FREEZE';
    const a = await ahu('PF');
    const f = await fx.filter('PFF', a.id, FP);
    await fx.rawCycle(f, CP, { status: 'IN_PROGRESS', completedAt: null });
    const id = (await request([a.id], 'ON')).json().requests[0].id;
    expect((await decide([id], 'SWITCH')).statusCode).toBe(200);
    expect((await ahuRow(a.id))!.runningState).toBe('ON');
  });
});

describe("a Super Admin's own request", () => {
  it('is applied at once and recorded as superAdminExemptGates AHU_STATE_APPROVAL', async () => {
    const a = await ahu('SA');
    const res = await request([a.id], 'ON', saH);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ appliedAtOnce: true, requests: [{ status: 'APPROVED' }] });
    const id = res.json().requests[0].id;
    const r = await prisma.ahuStateRequest.findUnique({ where: { id } });
    expect([r!.status, r!.superAdminExempt, r!.decidedBy]).toEqual(['APPROVED', true, sa.id]);
    expect((await ahuRow(a.id))!.runningState).toBe('ON');
    for (const action of ['AHU_STATE_REQUESTED', 'AHU_STATE_REQUEST_DONE']) {
      const row = await prisma.auditTrail.findFirst({ where: { action, targetId: id } });
      expect((row!.afterValue as any).superAdminExemptGates).toEqual(['AHU_STATE_APPROVAL']);
    }
    const changed = await prisma.auditTrail.findFirst({ where: { action: 'AHU_STATE_CHANGED', targetId: a.id } });
    expect((changed!.afterValue as any).superAdminExemptGates).toEqual(['AHU_STATE_APPROVAL']);
    // No approver was asked.
    expect(await prisma.notification.count({ where: { type: 'AHU_STATE_REQUESTED', createdBy: sa.username } })).toBe(0);
  });

  it('still meets the data-integrity refusals (REFUSE with a cleaning in progress)', async () => {
    const a = await ahu('SAR');
    const f = await fx.filter('SARF', a.id, FP);
    await fx.rawCycle(f, CP, { status: 'IN_PROGRESS', completedAt: null });
    expectCode(await request([a.id], 'ON', saH), 409, 'AHU_CLEANING_IN_PROGRESS');
    expect((await ahuRow(a.id))!.runningState).toBe('OFF');
  });
});

describe('reads', () => {
  it('GET /ahus: state + pending request, scoped by block; GET /requests by status / AHU; the running map for anyone signed in', async () => {
    const a = await ahu('RD1', B2); const b = await ahu('RD2', B2);
    const id = (await request([a.id], 'ON')).json().requests[0].id;
    const list = await get(`/api/ahu-state/ahus?blockId=${B2}`, reqH);
    expect(list.statusCode).toBe(200);
    const rows = list.json() as any[];
    expect(rows.map((r) => r.id).sort()).toEqual([a.id, b.id].sort());
    const ra = rows.find((r) => r.id === a.id);
    expect(ra).toMatchObject({ runningState: 'OFF', blockId: B2, pendingRequest: { id, targetState: 'ON', requestedByName: req1.username } });
    expect(rows.find((r) => r.id === b.id).pendingRequest).toBeNull();

    const pending = await get(`/api/ahu-state/requests?status=PENDING&ahuId=${a.id}`, reqH);
    expect(pending.json()).toMatchObject({ total: 1, items: [{ id, ahuName: a.name, status: 'PENDING', currentState: 'OFF' }] });
    // The server's LOCAL calendar day (a bare yyyy-mm-dd is the local day, lib/date-range-guard.ts). The UTC date
    // (toISOString) is the previous day between local midnight and 05:30 in India, and the range then missed the
    // request made a moment ago (failed in a run just after midnight, 2026-12-03).
    const today = toDateColumnDay(new Date()).toISOString().slice(0, 10);
    expect((await get(`/api/ahu-state/requests?ahuId=${a.id}&from=${today}&to=${today}`, reqH)).json().total).toBe(1);
    expectCode(await get(`/api/ahu-state/requests?from=nonsense`, reqH), 400, 'INVALID_DATE');
    expect((await get('/api/ahu-state/requests', noneH)).statusCode).toBe(403);
    expect((await get('/api/ahu-state/ahus', noneH)).statusCode).toBe(403);

    await prisma.ahu.update({ where: { id: b.id }, data: { runningState: 'ON' } });
    const map = await get('/api/ahu-state/running-map', noneH);
    expect(map.statusCode).toBe(200);
    expect(map.json()[a.id]).toBe('OFF');
    expect(map.json()[b.id]).toBe('ON');
  });
});

// REFUSE's invariant under concurrency (lead's item 3): a cycle START and the
// approval of an ON request for the same AHU, sent at the same moment, never
// BOTH succeed — the start holds a SHARE lock on the AHU row, the approval a
// FOR UPDATE one (ahu-running-gate.ts / ahu-state.service.ts). The calls are
// fired together; the database decides the order, so either may win, and the
// test asserts only what must hold every time: exactly one wins, the loser says
// why, and no AHU ends ON with a cycle in progress under it. It does not force a
// particular interleaving, so it shows the invariant, not which lock fired.
describe('REFUSE under concurrency: start vs ON approval', () => {
  it('exactly one of the two wins, every round', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < 6; round++) {
      const a = await ahu(`RACE${round}`);
      const f = await fx.filter(`RACEF${round}`, a.id, FP);
      const reqId = (await request([a.id], 'ON')).json().requests[0].id;
      const [st, dec] = await Promise.all([
        app.inject({ method: 'POST', url: `/api/filters/${f}/start-cycle`, headers: opsH, payload: { cleaningReasonKey: 'ROUTINE' } }),
        decide([reqId], 'SWITCH'),
      ]);
      const startWon = st.statusCode === 201;
      const approveWon = dec.statusCode === 200;
      expect([startWon, approveWon].filter(Boolean), `round ${round}: start ${st.statusCode} ${st.body} / decide ${dec.statusCode} ${dec.body}`).toHaveLength(1);
      if (startWon) expectCode(dec, 409, 'AHU_CLEANING_IN_PROGRESS');
      else expectCode(st, 409, 'AHU_RUNNING');
      const state = (await ahuRow(a.id))!.runningState;
      const inProgress = await prisma.cleaningCycle.count({ where: { filterId: f, status: 'IN_PROGRESS' } });
      expect(state === 'ON' && inProgress > 0).toBe(false);
      outcomes.push(startWon ? 'start' : 'approve');
    }
    // Which side won is the database's call; recorded for the report, not asserted.
    expect(outcomes).toHaveLength(6);
  });
});

describe('DB-13: deleting an AHU row never erases its requests', () => {
  it('a hard delete of an AHU that has a request is refused, and the request stays', async () => {
    const a = await ahu('DEL');
    const res = await request([a.id], 'ON');
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().requests[0].id;
    // The app only deactivates AHUs; this is the database-level delete the finding was about,
    // straight on ahus and through the asset_instances mirror trigger.
    await expect(prisma.ahu.delete({ where: { id: a.id } })).rejects.toThrow(/ahu_state_requests_ahu_id_fkey/);
    await expect(prisma.assetInstance.delete({ where: { id: a.id } })).rejects.toThrow(/ahu_state_requests_ahu_id_fkey/);
    expect(await prisma.ahuStateRequest.findUnique({ where: { id } })).not.toBeNull();
    expect(await prisma.ahu.findUnique({ where: { id: a.id } })).not.toBeNull();
  });
});
