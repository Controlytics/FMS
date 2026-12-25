/**
 * The AHU and FCR web pages against the REAL routes (2026-12-01,
 * tasks/AHU-ONOFF-AND-FCR-PLAN.md): every URL and body the pages send
 * (apps/web/src/routes/{ahu-state,fcr}/index.tsx + components/request-workflow.tsx)
 * is accepted, and every field the pages read comes back under that name.
 *
 * The web tests mock these answers; this file is what stops the mocks and the
 * server drifting apart. A field renamed on the server fails HERE, naming it.
 *
 * Owned fixtures (PmFixture); config rows served in-process
 * (installConfigOverrides), the test database's real rows are never written.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import fcrRoutes from '../modules/fcr/routes.js';
import ahuStateRoutes from '../modules/ahu-state/routes.js';
import { PmFixture, installConfigOverrides } from '../modules/pm-schedules/__tests__/pm-fixtures.js';

const fx = new PmFixture('APC');
let app: FastifyInstance;
const tok: Record<string, string> = {};
const u: Record<string, { id: string; username: string; role: string }> = {};
let ahuA = ''; let ahuB = ''; let fB1 = '';
const fcrIds: string[] = [];

/** Today as the page's DateRangeFilter sends it: a bare local yyyy-mm-dd. */
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
/** The query the pages build (requestsQuery): page, limit, then status / from / to. */
const listUrl = (base: string, limit: number, status?: string) =>
  `${base}?page=1&limit=${limit}${status ? `&status=${status}` : ''}&from=${today}&to=${today}`;
const get = (url: string, k: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${tok[k]}` } });
const post = (url: string, k: string, payload: unknown) =>
  app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${tok[k]}` }, payload: payload as any });
const hasKeys = (row: Record<string, unknown>, keys: string[]) => expect(keys.filter((k) => !(k in row)), JSON.stringify(row)).toEqual([]);

beforeAll(async () => {
  app = await buildApp([{ plugin: fcrRoutes, prefix: '/api/fcr' }, { plugin: ahuStateRoutes, prefix: '/api/ahu-state' }]);
  const REQ = await fx.role('REQ', ['AHU_STATE_VIEW', 'AHU_STATE_REQUEST', 'FCR_VIEW', 'FCR_REQUEST']);
  const APR = await fx.role('APR', ['AHU_STATE_VIEW', 'AHU_STATE_APPROVE', 'FCR_VIEW', 'FCR_APPROVE']);
  installConfigOverrides({
    'ahu-state-approval': { requestRoles: [REQ], approveRoles: [APR], midCleaningOnPolicy: 'REFUSE' },
    'fcr-approval': { requestRoles: [REQ], approveRoles: [APR] },
    'action-reauth': {},
  });
  for (const [k, role] of [['req', REQ], ['apr', APR]] as const) {
    u[k] = await fx.user(k, role);
    tok[k] = await fx.login(app, u[k].username);
  }
  const block = await fx.instance('BLOCK', 'BLK');
  const area = await fx.instance('AREA', 'AR', { parentId: block });
  ahuA = await fx.instance('AHU', 'A', { parentId: area });
  ahuB = await fx.instance('AHU', 'B', { parentId: area });
  await fx.filter('FA1', ahuA);
  await fx.filter('FA2', ahuA);
  fB1 = await fx.filter('FB1', ahuB);
}, 120_000);

afterAll(async () => {
  await prisma.fcrItem.deleteMany({ where: { requestId: { in: fcrIds } } });
  await prisma.fcrRequest.deleteMany({ where: { id: { in: fcrIds } } });
  await prisma.ahuStateRequest.deleteMany({ where: { ahuId: { in: [ahuA, ahuB] } } });
  await fx.cleanup(app);
}, 120_000);

describe('AHU page (routes/ahu-state) against /api/ahu-state', () => {
  let requestId = '';

  it('Request ON: the page body is accepted; the answer says whether it was applied at once', async () => {
    const res = await post('/api/ahu-state/requests', 'req', { ahuIds: [ahuA], targetState: 'ON', remarks: 'Production start' });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    hasKeys(body, ['requests', 'appliedAtOnce']);
    expect(body.appliedAtOnce).toBe(false);
    expect(body.requests).toHaveLength(1);
    hasKeys(body.requests[0], ['id', 'status']);
    expect(body.requests[0].status).toBe('PENDING');
    requestId = body.requests[0].id;
  });

  it('AHUs tab: each row carries what the page shows (state, last change, the request under review)', async () => {
    const res = await get('/api/ahu-state/ahus', 'req');
    expect(res.statusCode, res.body).toBe(200);
    const rows = res.json();
    expect(Array.isArray(rows)).toBe(true);
    const a = rows.find((r: any) => r.id === ahuA);
    hasKeys(a, ['id', 'name', 'areaId', 'areaName', 'blockId', 'blockName', 'runningState', 'changedAt', 'changedByName', 'pendingRequest']);
    expect(a.runningState).toBe('OFF');
    expect(a.blockName).toBeTruthy();
    expect(a.areaName).toBeTruthy();
    hasKeys(a.pendingRequest, ['id', 'targetState', 'requestedByName', 'requestedAt']);
    expect(a.pendingRequest.targetState).toBe('ON');
  });

  it('Requests tab: the page query (status + bare-date period) and the export query (limit 500) are accepted', async () => {
    for (const limit of [25, 500]) {
      const res = await get(listUrl('/api/ahu-state/requests', limit, 'PENDING'), 'apr');
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json();
      hasKeys(body, ['items', 'total']);
      const row = body.items.find((r: any) => r.id === requestId);
      expect(row, 'the request raised today is in today\'s period').toBeTruthy();
      hasKeys(row, ['id', 'ahuId', 'ahuName', 'blockName', 'areaName', 'targetState', 'status', 'requestedBy', 'requestedByName',
        'requestRemarks', 'requestedAt', 'decidedByName', 'decisionRemarks', 'decidedAt', 'superAdminExempt']);
      // isOwnRequest compares requestedBy with the signed-in user's id or username.
      expect([u.req.id, u.req.username]).toContain(row.requestedBy);
      expect(row.requestRemarks).toBe('Production start');
    }
    // Every status the page's filter sends (STATUS_OPTIONS), and none for All.
    for (const status of ['PENDING', 'APPROVED', 'REJECTED', undefined]) {
      const res = await get(listUrl('/api/ahu-state/requests', 25, status), 'apr');
      expect(res.statusCode, `${status}: ${res.body}`).toBe(200);
    }
  });

  it('Approve: the page body is accepted; the answer has the counts the toast reads', async () => {
    const res = await post('/api/ahu-state/requests/decide', 'apr', { requestIds: [requestId], action: 'APPROVE', remarks: 'Checked with production' });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    hasKeys(body, ['processed', 'skipped']);
    expect(body.processed).toBe(1);
    expect(body.skipped).toEqual([]);
    const row = (await get(listUrl('/api/ahu-state/requests', 25, 'APPROVED'), 'apr')).json().items.find((r: any) => r.id === requestId);
    expect([row.status, row.decidedByName, row.decisionRemarks]).toEqual(['APPROVED', u.apr.username, 'Checked with production']);
  });

  it('a refusal names the AHU in its message (the page shows message + details names)', async () => {
    const res = await post('/api/ahu-state/requests', 'req', { ahuIds: [ahuA], targetState: 'ON', remarks: 'Again' });
    expect(res.statusCode).toBe(409);
    const { name } = await prisma.assetInstance.findUniqueOrThrow({ where: { id: ahuA }, select: { name: true } });
    expect(res.json().message).toContain(name);
  });
});

describe('FCR page (routes/fcr) against /api/fcr', () => {
  let requestId = '';

  it('scope: AHUs and filters with the fields the dropdowns and tags read', async () => {
    const res = await get('/api/fcr/scope', 'req');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    hasKeys(body, ['ahus', 'filters']);
    const a = body.ahus.find((x: any) => x.id === ahuA);
    hasKeys(a, ['id', 'name', 'areaId', 'areaName', 'blockId', 'blockName', 'runningState', 'openFcr']);
    // The AHU sits under an AREA: its block is the area's (it was null, so the Block list stayed empty).
    expect([a.blockName, a.areaName].every(Boolean), JSON.stringify(a)).toBe(true);
    expect(a.blockId).toBeTruthy();
    const f = body.filters.find((x: any) => x.id === fB1);
    hasKeys(f, ['id', 'name', 'ahuId', 'openFcr']);
    expect([f.ahuId, f.openFcr]).toEqual([ahuB, false]);
  });

  it('Request cleaning: an AHU item and a filter item in one body; the answer carries the number and is open at once (2026-12-05)', async () => {
    const res = await post('/api/fcr/requests', 'req', { items: [{ type: 'AHU', ahuId: ahuA }, { type: 'FILTER', filterId: fB1 }], remarks: 'Visible dust' });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    // status is what the page's toast reads; acknowledgedAtOnce / approvedAtOnce what older tablets read.
    hasKeys(body, ['id', 'requestNumber', 'status', 'openedAtOnce', 'acknowledgedAtOnce', 'approvedAtOnce']);
    expect([body.status, body.openedAtOnce, body.acknowledgedAtOnce, body.approvedAtOnce]).toEqual(['APPROVED', true, true, true]);
    requestId = body.id;
    fcrIds.push(requestId);
    const scope = (await get('/api/fcr/scope', 'req')).json();
    expect(scope.filters.find((x: any) => x.id === fB1).openFcr).toBe(true);
  });

  it('Requests tab: page and export queries accepted; each row and item carries what the page reads', async () => {
    for (const limit of [25, 500]) {
      const res = await get(listUrl('/api/fcr/requests', limit, 'APPROVED'), 'apr');
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json();
      hasKeys(body, ['items', 'total']);
      const row = body.items.find((r: any) => r.id === requestId);
      expect(row).toBeTruthy();
      hasKeys(row, ['id', 'requestNumber', 'status', 'requestedBy', 'requestedByName', 'requestRemarks', 'requestedAt',
        'decidedByName', 'decisionRemarks', 'decidedAt', 'completedAt', 'superAdminExempt', 'openedAt', 'cleaningStarted', 'progress', 'items']);
      expect([u.req.id, u.req.username]).toContain(row.requestedBy);
      expect(row.cleaningStarted).toBe(false);
      expect(row.items).toHaveLength(2);
      // The item's Clean (fcrTaskOf → fcrCleanPath / the tablet's first station) reads the AHU, filter, block and area.
      for (const item of row.items) {
        hasKeys(item, ['id', 'type', 'itemType', 'filterId', 'filterName', 'ahuId', 'ahuName', 'areaId', 'areaName', 'blockId', 'blockName',
          'completedAt', 'progress', 'cleaningRunning', 'filters']);
        expect(item.blockId && item.blockName, 'the item names the block of an AHU under an area').toBeTruthy();
      }
    }
    for (const status of ['PENDING', 'APPROVED', 'COMPLETED', 'REJECTED', undefined]) {
      const res = await get(listUrl('/api/fcr/requests', 25, status), 'apr');
      expect(res.statusCode, `${status}: ${res.body}`).toBe(200);
    }
  });

  it('an open request: each item counts the FILTERS it covers, the request counts ITEMS', async () => {
    const row = (await get(listUrl('/api/fcr/requests', 25, 'APPROVED'), 'apr')).json().items.find((r: any) => r.id === requestId);
    expect(row.status).toBe('APPROVED');
    expect(row.progress).toEqual({ done: 0, total: 2 });
    const byType = Object.fromEntries(row.items.map((i: any) => [i.type, i.progress]));
    expect(byType).toEqual({ AHU: { done: 0, total: 2 }, FILTER: { done: 0, total: 1 } });
  });

  it('FCR_ALREADY_OPEN names what is open in details.open', async () => {
    const res = await post('/api/fcr/requests', 'req', { items: [{ type: 'FILTER', filterId: fB1 }], remarks: 'Again' });
    expect([res.statusCode, res.json().error], res.body).toEqual([409, 'FCR_ALREADY_OPEN']);
    // The names are in the message (details.open carries ids + request numbers only).
    const { name } = await prisma.assetInstance.findUniqueOrThrow({ where: { id: fB1 }, select: { name: true } });
    expect(res.json().message).toContain(name);
    expect(res.json().details.open[0]).toMatchObject({ filterId: fB1, requestNumber: expect.stringMatching(/^FCR-/) });
  });

  it('Reject: the body the page sends is accepted; the answer carries processed + skipped', async () => {
    const res = await post('/api/fcr/requests/decide', 'apr', { requestIds: [requestId], action: 'REJECT', remarks: 'Not needed today' });
    expect(res.statusCode, res.body).toBe(200);
    hasKeys(res.json(), ['processed', 'skipped']);
    expect([res.json().processed, res.json().skipped]).toEqual([1, []]);
    const row = (await get(listUrl('/api/fcr/requests', 25, 'REJECTED'), 'apr')).json().items.find((r: any) => r.id === requestId);
    expect([row.status, row.decidedByName, row.decisionRemarks]).toEqual(['REJECTED', u.apr.username, 'Not needed today']);
  });
});
