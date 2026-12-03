/**
 * No deviation change commits without its audit row (2026-12-03, same class as
 * users/__tests__/user-change-audit-atomic.e2e.test.ts).
 *
 * The overdue sweep (open, close as written off, close as completed), a visit's
 * date change carried onto its deviation (moved, reopened, closed as rescheduled,
 * note moved) and the operator's acknowledgement used to commit the deviation
 * write and THEN write the audit row on its own — in the sweep, after the
 * notification. An audit write (or a notification) that failed left a changed
 * deviation with no §11 record. Each now writes the row through the change's own
 * transaction; the notification and its "notified" guard follow the commit.
 *
 * The audit write is made to fail for ONE deviation (the audit module is wrapped;
 * every other call goes to the real auditLog). The sweep runs over the whole
 * shared test database, so the failure is keyed to this file's own rows and each
 * case is made discriminating by its second run: had the failed run committed
 * the deviation without its row, the working run would find nothing left to do
 * and write NO audit row — each case asserts exactly one.
 *
 * Own users, hierarchy and schedules (pm-fixtures.ts); PM config served in-process.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';

type Entry = { action: string; targetId?: string; afterValue?: unknown };
const { failOn } = vi.hoisted(() => ({ failOn: new Map<string, (e: Entry) => boolean>() }));
vi.mock('../../../lib/audit.js', async (orig) => {
  const real = await orig<typeof import('../../../lib/audit.js')>();
  return {
    ...real,
    auditLog: (entry: Parameters<typeof real.auditLog>[0], tx?: Parameters<typeof real.auditLog>[1]) =>
      failOn.get(entry.action)?.(entry)
        ? Promise.reject(new Error(`simulated: the ${entry.action} audit write failed`))
        : real.auditLog(entry, tx),
  };
});

import { prisma } from '../../../lib/prisma.js';
import { toDateColumnDay } from '../../../lib/date-range-guard.js';
import type { RequestContext } from '../../../types/context.js';
import { sweepOverdueDeviations, syncDeviationWithVisit, acknowledgeDeviation, dayDiff } from '../pm-deviations.js';
import { PmFixture, installConfigOverrides, defaultPmConfig, iso, DAY, type ConfigOverrides } from './pm-fixtures.js';

const fx = new PmFixture('PDA');
let cfg: ConfigOverrides;
let notifyRole = '';
const T = toDateColumnDay(new Date()); // today's local calendar day, as a DATE value
const day = (offset: number) => new Date(T.getTime() + offset * DAY);
const u: Record<string, { id: string; username: string }> = {};
let ctx: RequestContext;
const ahuIds: string[] = [];

/** One AHU (long-fitted filter) with one APPROVED visit, window T-18..T-12 (overdue). */
async function overdueVisit(key: string) {
  const ahuId = await fx.instance('AHU', key);
  ahuIds.push(ahuId);
  const filterId = await fx.filter(`${key}-f1`, ahuId);
  const planned = day(-15);
  const s = await fx.schedule(ahuId, planned.getUTCFullYear(), u.sa.id, [{ plannedDate: planned, toleranceDays: 3 }]);
  return { ahuId, filterId, entryId: s.entryIds[0], planned, ahuName: `${fx.tag}-${key}` };
}

/** The deviation the sweep would have opened for that visit (same date and window). */
function deviationFor(v: Awaited<ReturnType<typeof overdueVisit>>, data: Record<string, unknown> = {}) {
  return prisma.deviation.create({
    data: {
      pmScheduleEntryId: v.entryId, ahuId: v.ahuId, ahuName: v.ahuName, filterIds: [v.filterId], filterCount: 1,
      scheduledDate: v.planned, windowStart: day(-18), windowEnd: day(-12), overdueDaysAtOpen: 15, status: 'OPEN',
      ...data,
    },
  });
}

const deviationOf = (entryId: string) => prisma.deviation.findUnique({ where: { pmScheduleEntryId: entryId } });
const auditRows = (action: string, targetId: string) => prisma.auditTrail.count({ where: { action, targetId } });
const notificationsAbout = (type: string, deviationId: string) =>
  prisma.notification.count({ where: { type: type as any, metadata: { path: ['deviationId'], equals: deviationId } } });

/**
 * The global sweep as this file's user; a deviation it opened on rows that are
 * not this file's is removed again (same rule as pm-deviation-rescheduled.test.ts).
 */
async function sweep(): Promise<void> {
  const before = new Date(Date.now() - 1000);
  try {
    await sweepOverdueDeviations(ctx);
  } finally {
    const opened = await prisma.auditTrail.findMany({
      where: { action: 'DEVIATION_OPENED', userId: u.sa.username, timestamp: { gte: before } },
      select: { targetId: true },
    });
    const ids = opened.map((a) => a.targetId).filter((id): id is string => !!id);
    if (ids.length) await prisma.deviation.deleteMany({ where: { id: { in: ids }, ahuId: { notIn: ahuIds } } });
  }
}

beforeAll(async () => {
  notifyRole = await fx.role('NOTE', ['DASHBOARD_VIEW']);
  cfg = installConfigOverrides(defaultPmConfig(notifyRole));
  u.sa = await fx.user('sa', 'SUPER_ADMIN');
  ctx = { userId: u.sa.username, userSub: u.sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'pda-suite' };
}, 60_000);

afterEach(() => { failOn.clear(); });

afterAll(async () => {
  cfg?.passthrough('pm-schedule-settings');
  await fx.cleanup();
}, 60_000);

// Sweep cases first: the follow-the-visit and acknowledge fixtures are created
// after them, so no sweep ever touches those.
describe('the overdue sweep: each deviation write and its audit row commit together', () => {
  it('OPEN: a failed DEVIATION_OPENED write leaves no deviation and no notification', async () => {
    const v = await overdueVisit('SWO');
    failOn.set('DEVIATION_OPENED', (e) => (e.afterValue as { ahuName?: string } | undefined)?.ahuName === v.ahuName);
    await expect(sweep()).rejects.toThrow('simulated: the DEVIATION_OPENED audit write failed');
    failOn.clear();
    expect(await deviationOf(v.entryId)).toBeNull();
    expect(await prisma.notification.count({ where: { type: 'PM_OVERDUE', metadata: { path: ['pmScheduleEntryId'], equals: v.entryId } } })).toBe(0);

    await sweep();
    const dev = await deviationOf(v.entryId);
    expect(dev).toMatchObject({ status: 'OPEN' });
    expect(dev!.notifiedAt).not.toBeNull();
    expect(await auditRows('DEVIATION_OPENED', dev!.id)).toBe(1);
    expect(await notificationsAbout('PM_OVERDUE', dev!.id)).toBe(1);
  });

  it('CLOSE, written off: a failed DEVIATION_CLOSED write leaves it open', async () => {
    const v = await overdueVisit('SWS');
    await prisma.pmScheduleEntry.update({
      where: { id: v.entryId },
      data: { skippedAt: new Date(), skippedBy: u.sa.id, skippedByName: u.sa.username, skipReason: 'Plant shutdown' },
    });
    const dev = await deviationFor(v);
    failOn.set('DEVIATION_CLOSED', (e) => e.targetId === dev.id);
    await expect(sweep()).rejects.toThrow('simulated: the DEVIATION_CLOSED audit write failed');
    failOn.clear();
    expect(await deviationOf(v.entryId)).toEqual(dev);

    await sweep();
    expect(await deviationOf(v.entryId)).toMatchObject({ status: 'CLOSED', closureKind: 'SKIPPED', closureReason: 'Plant shutdown' });
    expect(await auditRows('DEVIATION_CLOSED', dev.id)).toBe(1);
  });

  it('CLOSE, completed: a failed DEVIATION_CLOSED write leaves it open and sends no completion notice', async () => {
    const v = await overdueVisit('SWC');
    const done = day(-10);
    const cycleId = await fx.cycle(v.filterId, u.sa.id, { status: 'COMPLETED', reason: 'PM', startedAt: new Date(done.getTime() - 3_600_000), completedAt: done });
    await fx.cycleCompletedEvent(v.filterId, cycleId, u.sa.id, done);
    const dev = await deviationFor(v);
    failOn.set('DEVIATION_CLOSED', (e) => e.targetId === dev.id);
    await expect(sweep()).rejects.toThrow('simulated: the DEVIATION_CLOSED audit write failed');
    failOn.clear();
    expect(await deviationOf(v.entryId)).toEqual(dev);
    expect(await notificationsAbout('PM_OVERDUE_COMPLETED', dev.id)).toBe(0);

    await sweep();
    const closed = await deviationOf(v.entryId);
    expect(closed).toMatchObject({ status: 'CLOSED', completedBy: u.sa.id, delayDays: dayDiff(done, v.planned) });
    expect(closed!.completionNotifiedAt).not.toBeNull();
    expect(await auditRows('DEVIATION_CLOSED', dev.id)).toBe(1);
    expect(await notificationsAbout('PM_OVERDUE_COMPLETED', dev.id)).toBe(1);
  });
});

describe("a visit's date change carried onto its deviation commits with its audit row", () => {
  const past = { plannedDate: day(-30), windowStart: day(-33), windowEnd: day(-27) };
  const future = { plannedDate: day(20), windowStart: day(17), windowEnd: day(23) };

  async function failing(action: string, devId: string, call: () => Promise<unknown>) {
    failOn.set(action, (e) => e.targetId === devId);
    try {
      await expect(call()).rejects.toThrow(`simulated: the ${action} audit write failed`);
    } finally {
      failOn.clear();
    }
  }

  it('moved to another past date (still overdue)', async () => {
    const v = await overdueVisit('MOV');
    const dev = await deviationFor(v);
    await failing('DEVIATION_UPDATED', dev.id, () => syncDeviationWithVisit({ id: v.entryId, ...past }, ctx, { movedBy: u.sa.username }));
    expect(await deviationOf(v.entryId)).toEqual(dev);

    expect(await syncDeviationWithVisit({ id: v.entryId, ...past }, ctx, { movedBy: u.sa.username })).toBe('updated');
    const after = await deviationOf(v.entryId);
    expect(after!.status).toBe('OPEN');
    expect(iso(after!.scheduledDate)).toBe(iso(past.plannedDate));
    expect(await auditRows('DEVIATION_UPDATED', dev.id)).toBe(1);
  });

  it('reopened: one closed as rescheduled is owed again (notification only after the commit)', async () => {
    const v = await overdueVisit('ROP');
    const dev = await deviationFor(v, { status: 'CLOSED', closedAt: new Date(), closureKind: 'RESCHEDULED', closureReason: 'Moved earlier' });
    await failing('DEVIATION_UPDATED', dev.id, () => syncDeviationWithVisit({ id: v.entryId, ...past }, ctx));
    expect(await deviationOf(v.entryId)).toEqual(dev);
    expect(await notificationsAbout('PM_OVERDUE', dev.id)).toBe(0);

    expect(await syncDeviationWithVisit({ id: v.entryId, ...past }, ctx)).toBe('reopened');
    const after = await deviationOf(v.entryId);
    expect(after).toMatchObject({ status: 'OPEN', closureKind: null, closureReason: null });
    expect(after!.notifiedAt).not.toBeNull();
    expect(await auditRows('DEVIATION_UPDATED', dev.id)).toBe(1);
    expect(await notificationsAbout('PM_OVERDUE', dev.id)).toBe(1);
  });

  it('moved to a future date: closed as rescheduled', async () => {
    const v = await overdueVisit('RSC');
    const dev = await deviationFor(v);
    await failing('DEVIATION_CLOSED', dev.id, () => syncDeviationWithVisit({ id: v.entryId, ...future }, ctx, { movedBy: u.sa.username }));
    expect(await deviationOf(v.entryId)).toEqual(dev);

    expect(await syncDeviationWithVisit({ id: v.entryId, ...future }, ctx, { movedBy: u.sa.username })).toBe('closed');
    expect(await deviationOf(v.entryId)).toMatchObject({ status: 'CLOSED', closureKind: 'RESCHEDULED' });
    expect(await auditRows('DEVIATION_CLOSED', dev.id)).toBe(1);
  });

  it('closed as rescheduled and moved again: the note follows', async () => {
    const v = await overdueVisit('NTE');
    const dev = await deviationFor(v, { status: 'CLOSED', closedAt: new Date(), closureKind: 'RESCHEDULED', closureReason: 'old note' });
    await failing('DEVIATION_UPDATED', dev.id, () => syncDeviationWithVisit({ id: v.entryId, ...future }, ctx));
    expect(await deviationOf(v.entryId)).toEqual(dev);

    expect(await syncDeviationWithVisit({ id: v.entryId, ...future }, ctx)).toBe('updated');
    const after = await deviationOf(v.entryId);
    expect(after).toMatchObject({ status: 'CLOSED', closureKind: 'RESCHEDULED' });
    expect(after!.closureReason).toMatch(/^Moved from /);
    expect(await auditRows('DEVIATION_UPDATED', dev.id)).toBe(1);
  });
});

describe("the operator's acknowledgement commits with its audit row", () => {
  it('acknowledge', async () => {
    const v = await overdueVisit('ACK');
    const dev = await deviationFor(v);
    failOn.set('ACKNOWLEDGE_PM_OVERDUE', () => true);
    await expect(acknowledgeDeviation(ctx, dev.id, 'Shutdown overran')).rejects.toThrow(/simulated/);
    failOn.clear();
    expect(await deviationOf(v.entryId)).toEqual(dev);

    await acknowledgeDeviation(ctx, dev.id, 'Shutdown overran');
    expect(await deviationOf(v.entryId)).toMatchObject({ status: 'ACKNOWLEDGED', acknowledgedBy: u.sa.id, passwordVerified: true });
    expect(await auditRows('ACKNOWLEDGE_PM_OVERDUE', dev.id)).toBe(1);
  });
});
