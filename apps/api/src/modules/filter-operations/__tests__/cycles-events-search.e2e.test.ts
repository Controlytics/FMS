/**
 * `search` on GET /api/filters/cycles and /api/filters/events (2026-12-02, F-21),
 * through the real routes.
 *
 * The Filter Data Management console searched the Cleaning Cycles and Filter
 * Events tabs in the browser, over the ONE page on screen: a match on page 2 was
 * invisible. The routes now take an optional `search`:
 *  - cycles: the cycle code contains it, or the filter's name does (any case;
 *    the cleaning record's own name -> filter-id lookup, retired filters included);
 *  - events: from / to state contains it, or an event type whose name does.
 * It is AND-ed with every other filter (the TERMINATED mapping included), it
 * narrows the F-05 row-cap count too (it is built above the check), and the
 * cleaning record - which reuses getCycles with its own, filter-name-only
 * search - is unchanged.
 *
 * Volume: one filter with CAP + 1 cycles and CAP + 1 events, so the row cap
 * refuses the unsearched answer; FoFixture.cleanup removes everything.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, internalErrors } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import filterEventsRoutes from '../events-routes.js';
import { LIST_ANSWER_ROW_CAP } from '../page-row-cap.js';
import { FoFixture } from './support/fo-fixtures.js';

const fx = new FoFixture('SRCH');
const N = LIST_ANSWER_ROW_CAP + 1;
const MARKED = 7; // cycles / events of the big filter the search matches
let app: FastifyInstance;
let saH: Record<string, string>;
let BIG = '', NAMED = '', namedName = '';
let profileId = '';

beforeAll(async () => {
  app = await buildApp([{ plugin: filterEventsRoutes, prefix: '/api/filters' }]);
  const sa = await fx.user('sa', 'SUPER_ADMIN');
  saH = await fx.login(app, sa.username);
  const block = await fx.node('BLOCK', 'B');
  const ahu = await fx.node('AHU', 'A', block);
  const p = await fx.pipeline({ name: 'SRCH', stages: ['WASH_IN', 'WASH_OUT'] }, sa.id);
  profileId = p.cleaningProfileId;
  BIG = await fx.filter('BIG', ahu, p.filterProfileId);
  NAMED = await fx.filter('NAMEDX', ahu, p.filterProfileId);
  namedName = (await prisma.assetInstance.findUniqueOrThrow({ where: { id: NAMED } })).name;

  const t0 = Date.now() - (N + 100) * 60_000;
  const cycle = (filterId: string, code: string, i: number, over: Record<string, unknown> = {}) => ({
    cycleCode: code, filterId, profileId, profileVersion: 1, sequenceNumber: i + 1,
    status: 'COMPLETED' as const, startedAt: new Date(t0 + i * 60_000), completedAt: new Date(t0 + i * 60_000 + 30_000),
    cleaningReasonKey: 'ROUTINE', cleaningReasonLabel: 'Routine', ...over,
  });
  // The big filter: N cycles, the first MARKED with a code the search finds.
  const big = Array.from({ length: N }, (_, i) => cycle(BIG, i < MARKED ? `ZZQ-${fx.tag}-${i}` : `CC-${fx.tag}-${i}`, i));
  for (let i = 0; i < big.length; i += 2_500) await prisma.cleaningCycle.createMany({ data: big.slice(i, i + 2_500) });
  // The named filter: plain codes (only its NAME matches), and the three TERMINATED shapes.
  await prisma.cleaningCycle.createMany({ data: [
    cycle(NAMED, `NC-${fx.tag}-1`, N + 1),
    cycle(NAMED, `NC-${fx.tag}-2`, N + 2, { status: 'TERMINATED', terminationReason: null, completedAt: null }),
    cycle(NAMED, `NC-${fx.tag}-3`, N + 3, { status: 'TERMINATED', terminationReason: 'RETIRED', completedAt: null }),
  ] });

  const event = (filterId: string, i: number, over: Record<string, unknown> = {}) => ({
    filterId, eventType: 'STATE_TRANSITION' as const, toState: 'WASH_IN', performedBy: sa.id,
    performedAt: new Date(t0 + i * 60_000), checksum: 'x', ipAddress: '127.0.0.1', attributes: {}, ...over,
  });
  const events = Array.from({ length: N }, (_, i) => event(BIG, i, i < MARKED ? { toState: `ZZQSTATE-${fx.tag}` } : {}));
  for (let i = 0; i < events.length; i += 2_500) await prisma.filterEvent.createMany({ data: events.slice(i, i + 2_500) });
  await prisma.filterEvent.createMany({ data: [
    event(NAMED, N + 1, { eventType: 'REMARK_ADDED', toState: null }),
    event(NAMED, N + 2, { eventType: 'REMARK_ADDED', toState: null }),
    event(NAMED, N + 3, { fromState: `FROMQ-${fx.tag}`, toState: 'DRY_IN' }),
  ] });
}, 300_000);

afterAll(async () => {
  try { await fx.cleanup(); } finally { await app?.close(); }
}, 300_000);

const get = async (url: string) => {
  internalErrors.length = 0;
  const res = await app.inject({ method: 'GET', url, headers: saH });
  return { status: res.statusCode, body: res.json() };
};
const q = encodeURIComponent;

describe('GET /api/filters/cycles?search=', () => {
  it('narrows the row-cap count too: over 5,000 rows without it (400), the matches with it (200, limit > 5,000)', async () => {
    const without = await get(`/api/filters/cycles?filterId=${BIG}&limit=${N}`);
    expect([without.status, without.body.error]).toEqual([400, 'PAGE_TOO_LARGE']);
    // any case, every page: the matches are counted and sent whatever the page size
    const r = await get(`/api/filters/cycles?filterId=${BIG}&limit=${N}&search=${q(`zzq-${fx.tag}`.toLowerCase())}`);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(MARKED);
    expect(r.body.data).toHaveLength(MARKED);
    expect(r.body.data.every((c: any) => c.cycleCode.startsWith('ZZQ-'))).toBe(true);
    expect(internalErrors).toEqual([]);
  });

  it('matches the filter NAME as well as the code; with limit=1 the total still counts every match', async () => {
    const r = await get(`/api/filters/cycles?limit=1&search=${q(namedName.toLowerCase())}`);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(3);
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0].filterId).toBe(NAMED);
  });

  it('status=TERMINATED + search keeps BOTH: plain terminated only, not RETIRED, not COMPLETED', async () => {
    const r = await get(`/api/filters/cycles?status=TERMINATED&search=${q(namedName)}`);
    expect(r.status).toBe(200);
    expect(r.body.data.map((c: any) => c.cycleCode)).toEqual([`NC-${fx.tag}-2`]);
    const retired = await get(`/api/filters/cycles?status=RETIRED&search=${q(namedName)}`);
    expect(retired.body.data.map((c: any) => c.cycleCode)).toEqual([`NC-${fx.tag}-3`]);
  });

  it('no match is an empty answer; a blank search is no search', async () => {
    const none = await get(`/api/filters/cycles?filterId=${BIG}&search=${q(`nothing-${fx.tag}`)}`);
    expect([none.status, none.body.total, none.body.data]).toEqual([200, 0, []]);
    const blank = await get(`/api/filters/cycles?filterId=${NAMED}&search=%20%20`);
    expect(blank.body.total).toBe(3);
  });

  it('the cleaning record keeps its own search (filter name only): a cycle code does not match there', async () => {
    const byCode = await get(`/api/filters/cleaning-record?status=COMPLETED&search=${q(`ZZQ-${fx.tag}`)}`);
    expect([byCode.status, byCode.body.total]).toEqual([200, 0]);
    const byName = await get(`/api/filters/cleaning-record?status=COMPLETED&search=${q(namedName)}`);
    expect(byName.body.data.map((c: any) => c.cycleCode)).toEqual([`NC-${fx.tag}-1`]);
  });
});

describe('GET /api/filters/events?search=', () => {
  it('narrows the row-cap count too: 400 without it, the matching states with it (200, limit > 5,000)', async () => {
    const without = await get(`/api/filters/events?filterId=${BIG}&limit=${N}`);
    expect([without.status, without.body.error]).toEqual([400, 'PAGE_TOO_LARGE']);
    const r = await get(`/api/filters/events?filterId=${BIG}&limit=${N}&search=${q(`zzqstate-${fx.tag}`.toLowerCase())}`);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(MARKED);
    expect(r.body.data).toHaveLength(MARKED);
  });

  it('matches an event type by its name, and the FROM state too; AND-ed with the other filters', async () => {
    const byType = await get(`/api/filters/events?filterId=${NAMED}&search=remark`);
    expect(byType.body.data.map((e: any) => e.eventType)).toEqual(['REMARK_ADDED', 'REMARK_ADDED']);
    const byFrom = await get(`/api/filters/events?filterId=${NAMED}&search=${q(`fromq-${fx.tag}`)}`);
    expect(byFrom.body.data).toHaveLength(1);
    expect(byFrom.body.data[0].toState).toBe('DRY_IN');
    // with an eventType filter that excludes the matches: nothing, not everything
    const anded = await get(`/api/filters/events?filterId=${NAMED}&eventType=STATE_TRANSITION&search=remark`);
    expect(anded.body.total).toBe(0);
  });
});
