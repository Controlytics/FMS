/**
 * Super Admin console DATE (`@db.Date`) columns take a bare calendar day only
 * (2026-12-02, web §6.6).
 *
 * PUT /data/deviations/:id (scheduled_date / window_start / window_end) and
 * PUT + POST /data/pm-entries (planned_date / window_start / window_end) built
 * `new Date(value)` from ANY instant, and Prisma truncates a DATE in UTC: an
 * instant such as 2026-06-20T18:30:00.000Z (local midnight in India, what an
 * older web bundle sends) saved the PREVIOUS day with no error. Now anything but
 * a real `yyyy-mm-dd` is refused 400 INVALID_VALUE — BEFORE the console's
 * signature (no REAUTH row; D03-09) — and nothing changes. '' clears an optional
 * column (a deviation's window_start); a required one cannot be emptied.
 * Asserted on the columns' own text (`::text`).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import superAdminRoutes from '../routes.js';
import { FoFixture } from '../../filter-operations/__tests__/support/fo-fixtures.js';

const fx = new FoFixture('SADC');
let app: FastifyInstance;
let sa: { id: string; username: string };
let saH: Record<string, string>;
const deviationIds: string[] = [];
const REASON = 'Console DATE column test';
const INSTANT = '2026-06-20T18:30:00.000Z';

const send = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>) =>
  app.inject({ method, url: `/api/super-admin${url}`, headers: { ...saH, 'x-reauth-password': fx.password }, payload: { _changeReason: REASON, ...payload } });
const signatures = (since: Date) => prisma.auditTrail.count({
  where: { userId: sa.username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
async function deviationDays(id: string) {
  const [r] = await prisma.$queryRaw<Array<{ s: string; ws: string | null; we: string }>>`
    SELECT scheduled_date::text AS s, window_start::text AS ws, window_end::text AS we FROM deviations WHERE id = ${id}::uuid`;
  return r;
}
async function entryDays(id: string) {
  const [r] = await prisma.$queryRaw<Array<{ p: string; ws: string; we: string }>>`
    SELECT planned_date::text AS p, window_start::text AS ws, window_end::text AS we FROM pm_schedule_entries WHERE id = ${id}::uuid`;
  return r;
}
async function newDeviation() {
  const d = await prisma.deviation.create({
    data: {
      pmScheduleEntryId: randomUUID(), ahuId: randomUUID(), ahuName: 'SADC AHU',
      scheduledDate: new Date('2026-06-20'), windowStart: new Date('2026-06-18'), windowEnd: new Date('2026-06-22'), overdueDaysAtOpen: 1,
    },
  });
  deviationIds.push(d.id);
  return d.id;
}

beforeAll(async () => {
  app = await buildApp([{ prefix: '/api/super-admin', plugin: superAdminRoutes }]);
  sa = await fx.user('sa', 'SUPER_ADMIN');
  saH = await fx.login(app, sa.username);
}, 90_000);

afterAll(async () => {
  try {
    await prisma.deviation.deleteMany({ where: { id: { in: deviationIds } } });
    await fx.cleanup();
  } finally { await app?.close(); }
}, 90_000);

describe('PUT /data/deviations/:id', () => {
  it('a bare day is stored as exactly that day', async () => {
    const id = await newDeviation();
    const res = await send('PUT', `/data/deviations/${id}`, { scheduledDate: '2026-06-21', windowStart: '2026-06-19', windowEnd: '2026-06-23' });
    expect(res.statusCode, res.body).toBe(200);
    expect(await deviationDays(id)).toEqual({ s: '2026-06-21', ws: '2026-06-19', we: '2026-06-23' });
  });

  it.each([
    ['an instant', { scheduledDate: INSTANT }],
    ['an instant in an optional column', { windowStart: INSTANT }],
    ['an impossible day', { windowEnd: '2026-02-30' }],
    ['a date with a time', { scheduledDate: '2026-06-21T00:00' }],
    ['a blank REQUIRED column', { windowEnd: '' }],
  ])('%s → 400 INVALID_VALUE before the signature, nothing changes', async (_name, payload) => {
    const id = await newDeviation();
    const since = new Date();
    const res = await send('PUT', `/data/deviations/${id}`, payload);
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error).toBe('INVALID_VALUE');
    expect(await signatures(since)).toBe(0);
    expect(await deviationDays(id)).toEqual({ s: '2026-06-20', ws: '2026-06-18', we: '2026-06-22' });
  });

  it("'' clears the optional window_start", async () => {
    const id = await newDeviation();
    const res = await send('PUT', `/data/deviations/${id}`, { windowStart: '' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await deviationDays(id)).ws).toBeNull();
  });
});

describe('PUT / POST /data/pm-entries', () => {
  let scheduleId = ''; let entryId = '';
  beforeAll(async () => {
    const ahu = await fx.node('AHU', 'SADCAHU');
    ({ scheduleId, entryId } = await fx.overduePm(ahu, sa.id));
  });

  it('PUT: a bare day is stored as that day; an instant / a blank required column → 400, nothing changes', async () => {
    const before = await entryDays(entryId);
    const since = new Date();
    for (const payload of [{ plannedDate: INSTANT }, { windowEnd: '' }, { windowStart: '2026-13-01' }]) {
      const res = await send('PUT', `/data/pm-entries/${entryId}`, payload);
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().error).toBe('INVALID_VALUE');
    }
    expect(await signatures(since)).toBe(0);
    expect(await entryDays(entryId)).toEqual(before);

    const ok = await send('PUT', `/data/pm-entries/${entryId}`, { windowEnd: before.we });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(await entryDays(entryId)).toEqual(before);
  });

  it('POST: an instant → 400 and nothing created; a bare day creates the entry on that day (blank window = the planned day)', async () => {
    const base = (await entryDays(entryId)).p;
    const planned = new Date(new Date(`${base}T00:00:00Z`).getTime() + 150 * 86_400_000).toISOString().slice(0, 10);
    const bad = await send('POST', '/data/pm-entries', { scheduleId, month: Number(planned.slice(5, 7)), plannedDate: `${planned}T18:30:00.000Z`, toleranceDays: 0 });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'INVALID_VALUE']);
    expect(await prisma.pmScheduleEntry.count({ where: { scheduleId } })).toBe(1);

    const ok = await send('POST', '/data/pm-entries', { scheduleId, month: Number(planned.slice(5, 7)), plannedDate: planned, windowStart: '', toleranceDays: 0 });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(await entryDays(ok.json().id)).toEqual({ p: planned, ws: planned, we: planned });
  });
});
