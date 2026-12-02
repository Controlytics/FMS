/**
 * F-05 page cap (operator decision 2026-12-02), through the real routes:
 * GET /api/filters/cycles and /api/filters/events refuse with 400 PAGE_TOO_LARGE
 * ONLY when one answer would carry more than 5,000 rows. A big `limit` over few
 * matching rows still works (a tablet APK built before 2026-10-23 asks
 * limit=1000000), a normal page is untouched, and the cleaning record - which
 * reuses getCycles internally with the caller's limit - is not capped at all.
 *
 * Volume: one filter of this file's own with CAP + 1 cycles and CAP + 1 events
 * (createMany); FoFixture.cleanup removes them.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, internalErrors } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import filterEventsRoutes from '../events-routes.js';
import { LIST_ANSWER_ROW_CAP } from '../page-row-cap.js';
import { FoFixture } from './support/fo-fixtures.js';

const fx = new FoFixture('PRC');
const N = LIST_ANSWER_ROW_CAP + 1;
let app: FastifyInstance;
let saH: Record<string, string>;
let FILTER = '';

beforeAll(async () => {
  app = await buildApp([{ plugin: filterEventsRoutes, prefix: '/api/filters' }]);
  const sa = await fx.user('sa', 'SUPER_ADMIN');
  saH = await fx.login(app, sa.username);
  const block = await fx.node('BLOCK', 'B');
  const ahu = await fx.node('AHU', 'A', block);
  const { filterProfileId, cleaningProfileId } = await fx.pipeline({ name: 'CAP', stages: ['WASH_IN', 'WASH_OUT'] }, sa.id);
  FILTER = await fx.filter('F', ahu, filterProfileId);

  const t0 = Date.now() - N * 60_000;
  const cycles = Array.from({ length: N }, (_, i) => ({
    cycleCode: `CC-${fx.tag}-${i}`, filterId: FILTER, profileId: cleaningProfileId, profileVersion: 1, sequenceNumber: i + 1,
    status: 'COMPLETED' as const, startedAt: new Date(t0 + i * 60_000), completedAt: new Date(t0 + i * 60_000 + 30_000),
    cleaningReasonKey: 'ROUTINE', cleaningReasonLabel: 'Routine',
  }));
  for (let i = 0; i < cycles.length; i += 2_500) await prisma.cleaningCycle.createMany({ data: cycles.slice(i, i + 2_500) });
  const events = Array.from({ length: N }, (_, i) => ({
    filterId: FILTER, eventType: 'STATE_TRANSITION' as const, toState: 'WASH_IN', performedBy: sa.id,
    performedAt: new Date(t0 + i * 60_000), checksum: 'x', ipAddress: '127.0.0.1', attributes: {},
  }));
  for (let i = 0; i < events.length; i += 2_500) await prisma.filterEvent.createMany({ data: events.slice(i, i + 2_500) });
}, 300_000);

afterAll(async () => {
  try { await fx.cleanup(); } finally { await app?.close(); }
}, 300_000);

const get = async (url: string) => {
  internalErrors.length = 0;
  const res = await app.inject({ method: 'GET', url, headers: saH });
  return { status: res.statusCode, body: res.json() };
};

describe.each([
  ['cycles', '/api/filters/cycles'],
  ['events', '/api/filters/events'],
])('GET %s', (_name, path) => {
  it(`refuses one answer of ${N} rows with 400 PAGE_TOO_LARGE, telling the user what to do`, async () => {
    for (const limit of [N, 1_000_000]) {
      const r = await get(`${path}?filterId=${FILTER}&limit=${limit}`);
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('PAGE_TOO_LARGE');
      expect(r.body.message).toMatch(/smaller page/);
      expect(r.body.message).toMatch(/tablet/);
    }
    expect(internalErrors).toEqual([]);
  });

  it('answers a big limit whose page holds 5,000 rows or fewer (offset counted, not the total)', async () => {
    // Page 2 with limit 5,001 starts at offset 5,001: nothing is left to send.
    const last = await get(`${path}?filterId=${FILTER}&limit=${N}&page=2`);
    expect(last.status).toBe(200);
    expect(last.body.data).toHaveLength(0);
    // A limit over the cap whose page holds ~4,000 rows (a date range) is answered.
    const tail = await get(`${path}?filterId=${FILTER}&limit=${LIST_ANSWER_ROW_CAP + 500}&page=1&from=${new Date(Date.now() - 4_000 * 60_000).toISOString()}`);
    expect(tail.status).toBe(200);
    expect(tail.body.data.length).toBeLessThanOrEqual(LIST_ANSWER_ROW_CAP);
  });

  it('answers exactly 5,000 rows (the cap itself) and a normal page as before', async () => {
    const full = await get(`${path}?filterId=${FILTER}&limit=${LIST_ANSWER_ROW_CAP}`);
    expect([full.status, full.body.data.length]).toEqual([200, LIST_ANSWER_ROW_CAP]);
    const normal = await get(`${path}?filterId=${FILTER}&limit=20&page=3`);
    expect([normal.status, normal.body.data.length]).toEqual([200, 20]);
  });
});

it('GET /api/filters/cycles: a huge limit over few matching rows still works (an old tablet on a small site)', async () => {
  const r = await get(`/api/filters/cycles?filterId=${FILTER}&status=IN_PROGRESS&limit=1000000`);
  expect([r.status, r.body.total, r.body.data]).toEqual([200, 0, []]);
});

it('GET /api/filters/events: a huge limit over few matching rows still works', async () => {
  const r = await get(`/api/filters/events?filterId=${FILTER}&eventType=CYCLE_COMPLETED&limit=1000000`);
  expect([r.status, r.body.data]).toEqual([200, []]);
});

it('the cleaning record is NOT capped: it reuses getCycles with its own limit', async () => {
  const r = await get(`/api/filters/cleaning-record?filterId=${FILTER}&status=COMPLETED&limit=1000000`);
  expect(r.status).toBe(200);
  expect(r.body.data).toHaveLength(N);
  expect(r.body.total).toBe(N);
}, 120_000);
