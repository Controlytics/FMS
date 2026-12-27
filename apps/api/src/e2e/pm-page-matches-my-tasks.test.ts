/**
 * The AHU's PM Schedule page says what My Tasks says (2026-12-27, approved OQ
 * steps TS-08 6.4 and TS-05 6.2).
 *  - Status: `GET /api/pm-schedules/:entityId` answers `visitStatus` by My Tasks'
 *    own rule. The page read only PmExecution, which nothing ever completes, so a
 *    finished visit read "Overdue" with a Start PM button.
 *  - Month: the label follows the planned day. A visit moved from December to
 *    October still said "Dec", on every path that moves a date.
 *
 * Real Prisma on digilog_test_db; PM config is served in-process (pm-fixtures).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import pmScheduleRoutes from '../modules/pm-schedules/routes.js';
import superAdminRoutes from '../modules/super-admin/routes.js';
import { getDueTasks } from '../modules/pm-schedules/pm-due-tasks.js';
import type { RequestContext } from '../types/context.js';
import { PmFixture, installConfigOverrides, defaultPmConfig, utcDay, DAY } from '../modules/pm-schedules/__tests__/pm-fixtures.js';

const fx = new PmFixture('PMPAGE');
const T = utcDay(0);
const at = (d: number) => new Date(T.getTime() + d * DAY);
const YEAR = 2026;
let app: FastifyInstance;
let blockId = '';
let sa: { id: string; username: string };
let token = '';

const ctx = (): RequestContext => ({ userId: sa.username, userSub: sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', sessionId: 'pmpage-suite' });
const send = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload: { ...payload, _currentPassword: fx.password } } : {}) });
const page = async (ahuId: string) => {
  const res = await send('GET', `/api/pm-schedules/${ahuId}?year=${YEAR}`);
  expect(res.statusCode).toBe(200);
  return res.json().entries as any[];
};
const myTask = async (entryId: string) => {
  const due = await getDueTasks(ctx());
  return ([...due.tasks, ...due.overdue].find((r: any) => r.entryId === entryId) as any)?.overallStatus;
};
const clean = (filterId: string, completedAt: Date) =>
  fx.cycle(filterId, sa.id, { status: 'COMPLETED', startedAt: new Date(completedAt.getTime() - 3_600_000), completedAt });

beforeAll(async () => {
  app = await buildApp([
    { plugin: pmScheduleRoutes, prefix: '/api/pm-schedules' },
    { plugin: superAdminRoutes, prefix: '/api/super-admin' },
  ]);
  const note = await fx.role('NOTE', ['DASHBOARD_VIEW']);
  installConfigOverrides(defaultPmConfig(note));
  sa = await fx.user('sa', 'SUPER_ADMIN');
  token = await fx.login(app, sa.username);
  blockId = await fx.instance('BLOCK', 'BLOCK');
}, 120_000);

afterAll(async () => { await fx.cleanup(app); }, 120_000);

describe('the page and My Tasks give the same status', () => {
  /** One AHU with two filters and one visit `planned` days from today, +-5 days. */
  async function visit(name: string, planned: number, extra: Record<string, unknown> = {}) {
    const ahu = await fx.instance('AHU', name, { parentId: blockId });
    const f1 = await fx.filter(`${name}-1`, ahu);
    const f2 = await fx.filter(`${name}-2`, ahu);
    const { entryIds: [id] } = await fx.schedule(ahu, YEAR, sa.id, [{ plannedDate: at(planned), toleranceDays: 5, extra }]);
    return { ahu, f1, f2, id };
  }
  const startPm = (v: { id: string; ahu: string }) => prisma.pmExecution.create({
    data: { scheduleEntryId: v.id, entityId: v.ahu, startedAt: new Date(), status: 'IN_PROGRESS' },
  });
  const expectBoth = async (v: { ahu: string; id: string }, status: string) => {
    expect(await myTask(v.id)).toBe(status);
    expect((await page(v.ahu))[0]).toMatchObject({ id: v.id, visitStatus: status });
    expect(await consoleRow(v.id)).toMatchObject({ visitStatus: status });
  };
  /** The visit on the Super Admin's PM Entries tab. */
  const consoleRow = async (id: string) => {
    const res = await send('GET', '/api/super-admin/data/pm-entries?limit=5000');
    expect(res.statusCode).toBe(200);
    return res.json().data.find((e: any) => e.id === id);
  };

  it('overdue, every filter cleaned late: complete, also after Start PM (its record never completes)', async () => {
    const v = await visit('LATE', -15);
    await expectBoth(v, 'overdue');
    await clean(v.f1, at(-12));
    await expectBoth(v, 'overdue'); // one of two filters is not the visit
    await clean(v.f2, at(-2));
    await expectBoth(v, 'complete');
    await startPm(v);
    const started = { visitStatus: 'complete', execution: { status: 'IN_PROGRESS' } };
    expect((await page(v.ahu))[0]).toMatchObject(started);
    expect(await consoleRow(v.id)).toMatchObject(started);
  });

  it('open: pending, in progress once a PM cleaning runs, complete when both are done; another reason does not count', async () => {
    const v = await visit('OPEN', 0);
    await expectBoth(v, 'pending');
    await fx.cycle(v.f1, sa.id, { status: 'IN_PROGRESS', reason: 'BREAKDOWN', startedAt: new Date(Date.now() - 60_000) });
    await expectBoth(v, 'pending');
    await fx.cycle(v.f2, sa.id, { status: 'IN_PROGRESS', startedAt: new Date(Date.now() - 60_000) });
    await expectBoth(v, 'in_progress');
    await prisma.cleaningCycle.updateMany({ where: { filterId: { in: [v.f1, v.f2] } }, data: { status: 'TERMINATED' } });
    await clean(v.f1, new Date(Date.now() - 60_000));
    await clean(v.f2, new Date(Date.now() - 60_000));
    await expectBoth(v, 'complete');
  });

  it('written off with a reason, then cleaned: not performed, never complete', async () => {
    const v = await visit('SKIP', -15, { skippedAt: new Date(), skippedBy: sa.id, skippedByName: sa.username, skipReason: 'AHU was down' });
    await clean(v.f1, at(-1));
    await clean(v.f2, at(-1));
    await expectBoth(v, 'not_performed');
  });

  it('an AHU with no filters is never complete; a visit not yet approved and an AHU without PM tasks get no answer', async () => {
    const bare = await fx.instance('AHU', 'BARE', { parentId: blockId });
    await fx.schedule(bare, YEAR, sa.id, [{ plannedDate: at(-15), toleranceDays: 5 }]);
    expect((await page(bare))[0].visitStatus).toBe('overdue');

    const waiting = await visit('WAIT', -15);
    await prisma.pmScheduleEntry.update({ where: { id: waiting.id }, data: { approvalStatus: 'PENDING_REVIEW' } });
    expect((await page(waiting.ahu))[0].visitStatus).toBeNull();

    const off = await visit('OFF', -15);
    await prisma.assetInstance.update({ where: { id: off.ahu }, data: { customAttributes: { pmFilterSetMode: 'DISABLED' } } });
    expect(await myTask(off.id)).toBeUndefined();
    expect((await page(off.ahu))[0].visitStatus).toBeNull();
  });
});

describe('the month follows the planned day', () => {
  const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
  async function moved(name: string, approvalStatus: string) {
    const ahu = await fx.instance('AHU', name, { parentId: blockId });
    const { scheduleId, entryIds } = await fx.schedule(ahu, YEAR, sa.id, [
      { plannedDate: day('2026-12-10'), toleranceDays: 1, approvalStatus },
      { plannedDate: day('2026-11-05'), toleranceDays: 1 },
    ]);
    return { ahu, scheduleId, id: entryIds[0] };
  }
  const stored = async (id: string) => (await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id } })).month;

  it.each([
    ['editing an approved visit', 'APPROVED', 'PUT', (id: string) => `/api/pm-schedules/entries/${id}/edit`],
    ['resubmitting a rejected one', 'REJECTED', 'POST', (id: string) => `/api/pm-schedules/entries/${id}/resubmit`],
    ['the reviewer changing it', 'PENDING_REVIEW', 'PUT', (id: string) => `/api/pm-schedules/entries/${id}/review-edit`],
  ] as const)('%s: Dec to Oct is stored, shown and sorted as Oct', async (_what, status, method, url) => {
    const v = await moved(`MOVE-${status}`, status);
    const res = await send(method, url(v.id), { plannedDate: '2026-10-08', toleranceDays: 1, reason: 'date moved' });
    expect(res.statusCode, res.body).toBe(200);
    expect(await stored(v.id)).toBe(10);
    expect((await page(v.ahu)).map((e) => e.month)).toEqual([10, 11]);
  });

  it('a console edit of the date moves the month too', async () => {
    const v = await moved('CONSOLE', 'APPROVED');
    const res = await send('PUT', `/api/super-admin/data/pm-entries/${v.id}`, {
      month: 12, plannedDate: '2026-10-08', windowStart: '2026-10-07', windowEnd: '2026-10-09', _changeReason: 'date moved',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await stored(v.id)).toBe(10);
  });

  it('a visit moved before the fix (still stored as 12) reads as Oct everywhere, and saving the schedule back is accepted', async () => {
    const v = await moved('OLD', 'APPROVED');
    await prisma.pmScheduleEntry.update({
      where: { id: v.id }, data: { plannedDate: day('2026-10-08'), windowStart: day('2026-10-07'), windowEnd: day('2026-10-09') },
    });
    const entries = await page(v.ahu);
    expect(entries.map((e) => e.month)).toEqual([10, 11]);
    const list = (await send('GET', `/api/pm-schedules/entries?year=${YEAR}&limit=200`)).json();
    expect((list.data ?? list.entries).find((e: any) => e.id === v.id).month).toBe(10);
    const back = await send('PUT', `/api/pm-schedules/${v.scheduleId}`, {
      reason: 'saved back',
      entries: entries.map((e) => ({ id: e.id, month: e.month, plannedDate: e.plannedDate.slice(0, 10), toleranceDays: e.toleranceDays })),
    });
    expect(back.statusCode, back.body).toBe(200);
  });
});
