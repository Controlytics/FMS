/**
 * Security audit 2026-12-10 LOG-11, operator decision 2026-12-14:
 *   - "Shorter limit (72 h)": a replayed step may carry a recorded time at most
 *     72 hours back (was 30 days) — lib/offline-time-window.ts;
 *   - "Flag late entries": a cycle with a REPLAYED step that reached the server
 *     4 h or more after its recorded time carries `lateEntryMinutes` on
 *     GET /api/filters/cycles and /cycles/:id — lib/late-entry.ts. The web shows
 *     it as "Entered Late" on the Cleaning Record, its PDF / Excel and the
 *     lifecycle report.
 *
 * Real Fastify + real Prisma on digilog_test_db, through the real routes and the
 * real offline grant. Filters hang off an AHU that is never switched ON.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp, internalErrors, obtainOfflineGrant } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import filterOperationsRoutes from '../routes.js';
import filterEventsRoutes from '../events-routes.js';
import { FoFixture } from './support/fo-fixtures.js';

const fx = new FoFixture('LATE');
let app: FastifyInstance;
let saH: Record<string, string>;
let grant = '';
let AHU = ''; let FP = '';

const HOUR = 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const REMARK = { remarks: 'Late entry test remark' };

const replay = (url: string, payload: Record<string, unknown>) =>
  app.inject({
    method: 'POST', url, headers: { ...saH, 'x-offline-replay-token': grant },
    payload: { clientOpId: randomUUID(), ...payload },
  });
const online = (url: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url, headers: saH, payload: { _currentPassword: fx.password, ...payload } });
const tape = async (id: string) => {
  const res = await app.inject({ method: 'GET', url: `/api/filters/${id}/current-state`, headers: saH });
  expect(res.statusCode).toBe(200);
  return res.json().tapeVersion as number;
};
const cycleRow = async (filterId: string) => {
  const res = await app.inject({ method: 'GET', url: `/api/filters/cycles?filterId=${filterId}`, headers: saH });
  expect(res.statusCode).toBe(200);
  const rows = res.json().data as any[];
  expect(rows).toHaveLength(1);
  return rows[0];
};
const cycleDetail = async (id: string) => {
  const res = await app.inject({ method: 'GET', url: `/api/filters/cycles/${id}`, headers: saH });
  expect(res.statusCode).toBe(200);
  return res.json();
};

beforeAll(async () => {
  app = await buildApp([
    { plugin: filterOperationsRoutes, prefix: '/api/filters' },
    { plugin: filterEventsRoutes, prefix: '/api/filters' },
  ]);
  const sa = await fx.user('sa', 'SUPER_ADMIN');
  const B = await fx.node('BLOCK', 'B');
  AHU = await fx.node('AHU', 'AHU', B);
  ({ filterProfileId: FP } = await fx.pipeline({ name: 'P', stages: ['WASH_IN', 'WASH_OUT', 'STORAGE_IN'] }, sa.id));
  saH = await fx.login(app, sa.username);
  grant = await obtainOfflineGrant(app, saH.authorization.slice(7), fx.password);
}, 60_000);

afterAll(async () => {
  try { await fx.cleanup(); } finally { await app?.close(); }
}, 60_000);

beforeEach(() => { internalErrors.length = 0; });

describe('LOG-11: the offline time limit is 72 hours', () => {
  it('a step recorded 73 h back is refused (400 OFFLINE_TIME_TOO_STALE) and writes nothing', async () => {
    const f = await fx.filter('STALE', AHU, FP);
    const res = await replay(`/api/filters/${f}/start-cycle`, { cleaningReasonKey: 'ROUTINE', offlinePerformedAt: ago(73 * HOUR) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'OFFLINE_TIME_TOO_STALE' });
    expect(res.json().message).toMatch(/more than 72 hours/);
    expect(await prisma.cleaningCycle.count({ where: { filterId: f } })).toBe(0);
  });

  it('a step recorded 71 h back is accepted', async () => {
    const f = await fx.filter('IN72', AHU, FP);
    const res = await replay(`/api/filters/${f}/start-cycle`, { cleaningReasonKey: 'ROUTINE', offlinePerformedAt: ago(71 * HOUR) });
    expect(res.statusCode).toBe(201);
    expect(internalErrors).toEqual([]);
  });
});

describe('LOG-11: a cycle with a replayed step 4 h+ late carries lateEntryMinutes', () => {
  it('start, advance and terminate replayed 5 h late: marked, flagged on the list and the detail', async () => {
    const f = await fx.filter('LATE5', AHU, FP);
    const t0 = Date.now() - 5 * HOUR;
    const s = await replay(`/api/filters/${f}/start-cycle`, { cleaningReasonKey: 'ROUTINE', offlinePerformedAt: new Date(t0).toISOString() });
    expect(s.statusCode).toBe(201);
    const a = await replay(`/api/filters/${f}/advance`, { targetState: 'WASH_IN', tapeVersion: await tape(f), offlinePerformedAt: new Date(t0 + 60_000).toISOString(), ...REMARK });
    expect(a.statusCode).toBe(200);
    const t = await replay(`/api/filters/${f}/terminate-cycle`, { justification: 'stopped on the floor offline', tapeVersion: await tape(f), offlinePerformedAt: new Date(t0 + 120_000).toISOString() });
    expect(t.statusCode).toBe(200);

    // Every replayed step carries a replay marker (the three kinds the rule reads).
    const evs = await prisma.filterEvent.findMany({ where: { filterId: f }, select: { eventType: true, attributes: true } });
    const attrsOf = (type: string) => evs.find((e) => e.eventType === type)!.attributes as any;
    expect(attrsOf('CYCLE_STARTED').__offlineReplay).toBe(true);
    expect(attrsOf('STATE_TRANSITION').__offlineEntry).toBe(true);
    expect(attrsOf('CYCLE_TERMINATED').__offlineReplay).toBe(true);

    // The start reached the server 5 h after its recorded time: the largest delay.
    const row = await cycleRow(f);
    expect(row.lateEntryMinutes).toBeGreaterThanOrEqual(299);
    expect(row.lateEntryMinutes).toBeLessThanOrEqual(301);
    expect((await cycleDetail(row.id)).lateEntryMinutes).toBe(row.lateEntryMinutes);
    expect(internalErrors).toEqual([]);
  });

  it('a replay under 4 h late is not flagged', async () => {
    const f = await fx.filter('LATE3', AHU, FP);
    const s = await replay(`/api/filters/${f}/start-cycle`, { cleaningReasonKey: 'ROUTINE', offlinePerformedAt: ago(3 * HOUR) });
    expect(s.statusCode).toBe(201);
    expect((await cycleRow(f)).lateEntryMinutes).toBeNull();
  });

  it('an online cycle is not flagged, even when a step\'s time is later moved back (Super Admin console edit)', async () => {
    const f = await fx.filter('ONLINE', AHU, FP);
    const s = await online(`/api/filters/${f}/start-cycle`, { cleaningReasonKey: 'ROUTINE' });
    expect(s.statusCode).toBe(201);
    const a = await online(`/api/filters/${f}/advance`, { targetState: 'WASH_IN', tapeVersion: await tape(f), ...REMARK });
    expect(a.statusCode).toBe(200);
    // What PUT /api/super-admin/data/filter-events/:id does to performed_at
    // (super-admin/routes.ts): a new time, no replay marker. A gap of 6 h
    // between created_at and performed_at is NOT an offline entry.
    const ev = await prisma.filterEvent.findFirstOrThrow({ where: { filterId: f, eventType: 'STATE_TRANSITION' } });
    await prisma.filterEvent.update({ where: { id: ev.id }, data: { performedAt: new Date(Date.now() - 6 * HOUR) } });
    const row = await cycleRow(f);
    expect(row.lateEntryMinutes).toBeNull();
    expect((await cycleDetail(row.id)).lateEntryMinutes).toBeNull();
  });
});
