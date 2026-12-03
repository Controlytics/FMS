/**
 * The 2026-12-02 PM read rewrite answers EXACTLY as the code it replaced.
 *
 * What changed (production-readiness report 2026-11-17):
 *  - F-11  settlePmVisits uses, per (lineage filter, visit), only the earliest PM
 *          completion at/after the window opened, instead of every PM completion
 *          since the earliest window (the missed-PM gate passed the AHU's whole
 *          history). Since 2026-12-03 (I-5) readFirstPmCompletions READS each
 *          filter's PM completions since its earliest opening once (index-only,
 *          partial cleaning_cycles_pm_completion_idx) and picks per pair in code —
 *          the last test of 'readFirstPmCompletions' below locks it to the per-pair
 *          SQL, probe for probe;
 *  - F-10  GET /pending-tasks-map settles every AHU in one pass instead of calling
 *          the gate AHU by AHU;
 *  - F-25  the deviation sweep's close half settles every open deviation's visit in
 *          one call instead of one call each;
 *  - F-19  My Tasks' "latest cycle per filter" is a LATERAL probe per filter, not a
 *          DISTINCT ON over every cycle.
 * Each is a change in WHERE rows come from, never in the rule. This file runs the
 * frozen 05fb59f code (pm-schedules/__tests__/pm-reference-05fb59f.ts) and the
 * current code on the same rows and demands identical answers — and asserts the
 * expected answer per case, so a fixture that proves nothing cannot pass.
 *
 * Cases: done, not done, done late, written off, a replaced filter (its place
 * keeps the old filter's cleaning), a retired filter (leaves the visit), a filter
 * added after the visit was done (frozen), a visit with no members, a pending date
 * change (in force) and a visit awaiting review (not), SET_A and DISABLED modes, a
 * filter-less AHU, a non-PM cleaning with and without a configured PM reason,
 * three years of visits on one AHU, AHUs whose first visits differ (the bulk map's
 * earlier `since`), open and future windows.
 *
 * Also here: two sweeps started together close a deviation once (C §6 overlap).
 *
 * Real Prisma on the test DB; PM config is served in-process (pm-fixtures).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../lib/prisma.js';
import { FilterOperationsService } from '../modules/filter-operations/filter-operations.service.js';
import { getPendingEarlierPmTasks, getPendingPmTasksMap } from '../modules/pm-schedules/pm-pending-tasks.js';
import { sweepOverdueDeviations } from '../modules/pm-schedules/pm-deviations.js';
import {
  settlePmVisits, loadCountedFilters, resolvePmReasonKeys, readFirstPmCompletions, pmWindowBounds,
  type PmVisitPreload,
} from '../modules/pm-schedules/pm-shared.js';
import { readLatestCycles } from '../modules/pm-schedules/pm-due-tasks.js';
import {
  refSettlePmVisits, refGetPendingEarlierPmTasks, refGetPendingPmTasksMap, refLatestCycles,
} from '../modules/pm-schedules/__tests__/pm-reference-05fb59f.js';
import {
  PmFixture, installConfigOverrides, defaultPmConfig, utcDay, DAY, type ConfigOverrides,
} from '../modules/pm-schedules/__tests__/pm-fixtures.js';
import type { RequestContext } from '../types/context.js';

const fx = new PmFixture('PMEQ');
const T = utcDay(0);
const at = (d: number, h = 0) => new Date(T.getTime() + d * DAY + h * 3_600_000);
const NOW = new Date();
let sa: { id: string; username: string };
let blockId = '';
let cfg: ConfigOverrides;
const svc = new FilterOperationsService();
const ctx = (): RequestContext => ({ userId: sa.username, userSub: sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', sessionId: 'pmeq-suite' });

interface Case { ahuId: string; filters: string[]; entries: string[] }
const C: Record<string, Case> = {};

async function ahu(key: string, mode?: string) {
  const id = await fx.instance('AHU', key, { parentId: blockId, ...(mode ? { customAttributes: { pmFilterSetMode: mode } } : {}) });
  C[key] = { ahuId: id, filters: [], entries: [] };
  return id;
}
async function filter(key: string, name: string, opts: Parameters<PmFixture['filter']>[2] = {}) {
  const id = await fx.filter(name, C[key].ahuId, opts);
  C[key].filters.push(id);
  return id;
}
async function visits(key: string, rows: Array<{ d: number; tol?: number; approvalStatus?: string; extra?: Record<string, unknown> }>) {
  const s = await fx.schedule(C[key].ahuId, 2026, sa.id, rows.map((r) => ({
    plannedDate: at(r.d), toleranceDays: r.tol ?? 5, approvalStatus: r.approvalStatus, extra: r.extra,
  })));
  C[key].entries.push(...s.entryIds);
  return s.entryIds;
}
const clean = (filterId: string, completedAt: Date, reason = 'PM') =>
  fx.cycle(filterId, sa.id, { status: 'COMPLETED', reason, startedAt: new Date(completedAt.getTime() - 3_600_000), completedAt });
async function replace(key: string, filterId: string) {
  const r = await svc.replace(ctx(), filterId, 'media torn') as any;
  fx.instanceIds.push(r.newFilterId);
  fx.filterIds.push(r.newFilterId);
  C[key].filters.push(r.newFilterId);
  return r.newFilterId as string;
}

/** Plain, order-independent form of a settle result. */
function plain(m: Map<string, any>) {
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
}
const sortedMap = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)));
const ours = () => Object.values(C);

beforeAll(async () => {
  const note = await fx.role('NOTE', ['DASHBOARD_VIEW']);
  cfg = installConfigOverrides(defaultPmConfig(note));
  sa = await fx.user('sa', 'SUPER_ADMIN');
  blockId = await fx.instance('BLOCK', 'BLOCK');

  // done in the window
  await ahu('DONE');
  { const [f1, f2] = [await filter('DONE', 'd1'), await filter('DONE', 'd2')];
    await visits('DONE', [{ d: -40 }]); await clean(f1, at(-41)); await clean(f2, at(-39)); }
  // not done: one of two filters cleaned
  await ahu('NOTDONE');
  { const f1 = await filter('NOTDONE', 'n1'); await filter('NOTDONE', 'n2');
    await visits('NOTDONE', [{ d: -40 }]); await clean(f1, at(-41)); }
  // done late (a closed window takes a late cleaning)
  await ahu('LATE');
  { const f1 = await filter('LATE', 'l1'); await visits('LATE', [{ d: -40 }]); await clean(f1, at(-20)); }
  // written off
  await ahu('SKIPPED');
  { await filter('SKIPPED', 's1');
    await visits('SKIPPED', [{ d: -40, extra: { skippedAt: at(-30), skippedByName: 'x', skipReason: 'not done' } }]); }
  // a replacement takes the old filter's place; a later visit is owed by the place
  await ahu('REPL');
  { const f1 = await filter('REPL', 'r1'); const f2 = await filter('REPL', 'r2');
    await visits('REPL', [{ d: -30 }, { d: -10, tol: 2 }]);
    await clean(f1, at(-31)); await clean(f2, at(-29));
    await replace('REPL', f1); }
  // a retired filter leaves the visit
  await ahu('RETIRED');
  { const f1 = await filter('RETIRED', 't1'); const f2 = await filter('RETIRED', 't2');
    await visits('RETIRED', [{ d: -40 }]); await clean(f1, at(-40));
    await svc.retire(ctx(), f2, 'end of life'); }
  // an approved visit whose date change awaits sign-off is in force; one awaiting review is not
  await ahu('PENDCHG');
  { await filter('PENDCHG', 'p1');
    await visits('PENDCHG', [
      { d: -40, approvalStatus: 'PENDING_APPROVAL', extra: { pendingPlannedDate: at(-5) } },
      { d: -60, approvalStatus: 'PENDING_REVIEW' },
    ]); }
  // SET_A: only the SET_A filter counts
  await ahu('SETA', 'SET_A');
  { const fa = await filter('SETA', 'a1', { filterSet: 'SET_A' }); await filter('SETA', 'b1', { filterSet: 'SET_B' });
    await visits('SETA', [{ d: -40 }]); await clean(fa, at(-40)); }
  // DISABLED: no PM obligation
  await ahu('DISABLED', 'DISABLED');
  { await filter('DISABLED', 'x1'); await visits('DISABLED', [{ d: -40 }]); }
  // an AHU with no filters at all
  await ahu('EMPTY');
  await visits('EMPTY', [{ d: -40 }]);
  // a visit with no members (its only filter arrived after the window closed)
  await ahu('NOMEMBER');
  { await visits('NOMEMBER', [{ d: -40 }]); const f = await filter('NOMEMBER', 'm1', { installedAt: new Date() }); await clean(f, at(-1)); }
  // done, then a filter added: frozen
  await ahu('ADDED');
  { const f1 = await filter('ADDED', 'ad1'); await visits('ADDED', [{ d: -40 }]); await clean(f1, at(-40));
    await filter('ADDED', 'ad2', { installedAt: new Date() }); }
  // a non-PM cleaning (done only when no PM reason is configured)
  await ahu('NONPM');
  { const f1 = await filter('NONPM', 'np1'); await visits('NONPM', [{ d: -40 }]); await clean(f1, at(-40), 'BREAKDOWN'); }
  // three years of visits on one AHU: the oldest first visit of the suite
  await ahu('MULTI');
  { const f1 = await filter('MULTI', 'mu1', { installedAt: at(-900) }); const f2 = await filter('MULTI', 'mu2', { installedAt: at(-900) });
    await visits('MULTI', [{ d: -760 }, { d: -400 }, { d: -40 }]);
    await clean(f1, at(-760)); await clean(f2, at(-758)); await clean(f1, at(-395)); await clean(f2, at(-38)); }
  // a later first visit, and a replacement fitted (back-dated) between the suite's
  // earliest window and this AHU's: the bulk map walks its lineage, the gate does not
  await ahu('SINCE');
  { const old = await filter('SINCE', 'si1'); await clean(old, at(-130));
    const fresh = await replace('SINCE', old);
    // Fitted at -100 days: the filter AND its AHU → filter link (otherwise it
    // reads as moved in today, after both windows closed).
    await prisma.assetInstance.update({ where: { id: fresh }, data: { createdAt: at(-100) } });
    await prisma.assetRelationship.updateMany({ where: { targetAssetId: fresh }, data: { createdAt: at(-100) } });
    await visits('SINCE', [{ d: -60 }, { d: -20, tol: 2 }]);
    await clean(fresh, at(-58)); }
  // open and future windows (for settlePmVisits; the gate never sees them)
  await ahu('OPEN');
  { const f1 = await filter('OPEN', 'o1'); await filter('OPEN', 'o2');
    await visits('OPEN', [{ d: 0 }, { d: 20 }]); await clean(f1, at(-2)); }
}, 180_000);

afterAll(async () => { await fx.cleanup(); }, 120_000);

/** The pending entry ids per case — what both implementations must say. */
const EXPECTED: Record<string, (c: Case) => string[]> = {
  DONE: () => [],
  NOTDONE: (c) => [c.entries[0]],
  LATE: () => [],
  SKIPPED: () => [],
  REPL: (c) => [c.entries[1]],
  RETIRED: () => [],
  PENDCHG: (c) => [c.entries[0]],
  SETA: () => [],
  DISABLED: () => [],
  EMPTY: () => [],
  NOMEMBER: (c) => [c.entries[0]],
  ADDED: () => [],
  NONPM: (c) => [c.entries[0]],
  MULTI: (c) => [c.entries[2]],
  SINCE: (c) => [c.entries[1]],
  OPEN: () => [],
};

describe('missed-PM gate (getPendingEarlierPmTasks): the same answer as 05fb59f for every filter', () => {
  it('every case, every current filter', async () => {
    for (const [key, c] of Object.entries(C)) {
      for (const f of c.filters) {
        const now = await getPendingEarlierPmTasks(f, NOW);
        expect(now, `${key} / ${f}`).toEqual(await refGetPendingEarlierPmTasks(f, NOW));
        const live = await prisma.assetInstance.findUnique({ where: { id: f }, select: { isActive: true, status: true } });
        if (live?.isActive && live.status !== 'Retired' && key !== 'DISABLED') {
          expect(now.map((p) => p.entryId), `${key} pending`).toEqual(EXPECTED[key](c));
        }
      }
    }
  });
});

describe('pending map (GET /pending-tasks-map): one pass, the same map as the AHU-by-AHU original', () => {
  it('equal to the original over the whole database, and holds exactly the cases that owe a visit', async () => {
    const now = await getPendingPmTasksMap(NOW);
    expect(sortedMap(now)).toEqual(sortedMap(await refGetPendingPmTasksMap(NOW)));
    for (const [key, c] of Object.entries(C)) {
      expect((now[c.ahuId] ?? []).map((p) => p.entryId), key).toEqual(EXPECTED[key](c));
    }
    expect(now[C.DISABLED.ahuId]).toBeUndefined();
    expect(now[C.EMPTY.ahuId]).toBeUndefined();
  });

  it('with no PM reason configured any cleaning counts — still equal to the original', async () => {
    cfg.missing('filter-cleaning-reasons');
    try {
      const now = await getPendingPmTasksMap(NOW);
      expect(sortedMap(now)).toEqual(sortedMap(await refGetPendingPmTasksMap(NOW)));
      expect(now[C.NONPM.ahuId]).toBeUndefined(); // the BREAKDOWN cleaning now satisfies it
      for (const f of C.NONPM.filters) expect(await getPendingEarlierPmTasks(f, NOW)).toEqual(await refGetPendingEarlierPmTasks(f, NOW));
    } finally {
      cfg.set('filter-cleaning-reasons', defaultPmConfig('x')['filter-cleaning-reasons']);
    }
  });
});

describe('settlePmVisits (My Tasks, the sweep, the gate): the bounded read gives the same visits', () => {
  async function allEntries() {
    const rows = await prisma.pmScheduleEntry.findMany({
      where: { schedule: { entityId: { in: ours().map((c) => c.ahuId) } } },
      select: { id: true, windowStart: true, windowEnd: true, schedule: { select: { entityId: true } } },
    });
    return rows.map((e) => ({ id: e.id, ahuId: e.schedule.entityId, windowStart: e.windowStart, windowEnd: e.windowEnd }));
  }

  it('without a preload, at several moments, with and without PM reasons', async () => {
    const entries = await allEntries();
    for (const keys of [await resolvePmReasonKeys(), null]) {
      for (const now of [NOW, at(-35, 12), at(-9, 12), at(30)]) {
        expect(plain(await settlePmVisits(entries, keys, now))).toEqual(plain(await refSettlePmVisits(entries, keys, now)));
      }
    }
  });

  it('with My Tasks\' preload (current filters\' cycles handed over, replaced ones read)', async () => {
    const entries = await allEntries();
    const counted = await loadCountedFilters(ours().map((c) => c.ahuId));
    const ids = [...counted.values()].flatMap((a) => a.filters.map((f) => f.id));
    const since = entries.reduce((m, e) => { const o = pmWindowBounds(e).opensAt; return o < m ? o : m; }, pmWindowBounds(entries[0]).opensAt);
    const preload: PmVisitPreload = {
      counted,
      filterRows: await prisma.assetInstance.findMany({ where: { id: { in: ids } }, select: { id: true, parentId: true, createdAt: true, approvedAt: true } }),
      cycles: await prisma.cleaningCycle.findMany({
        where: { filterId: { in: ids }, OR: [{ status: 'IN_PROGRESS' }, { completedAt: { gte: since } }] },
        select: { filterId: true, status: true, cleaningReasonKey: true, completedAt: true },
      }),
      cycleFilterIds: ids,
    };
    const keys = await resolvePmReasonKeys();
    expect(plain(await settlePmVisits(entries, keys, NOW, preload))).toEqual(plain(await refSettlePmVisits(entries, keys, NOW, preload)));
  });

  it('the sweep\'s one settle for every open visit equals one settle per visit (done time and members)', async () => {
    const entries = (await allEntries()).filter((e) => pmWindowBounds(e).closesAt <= NOW);
    const keys = await resolvePmReasonKeys();
    const batch = await settlePmVisits(entries, keys, NOW);
    for (const e of entries) {
      const one = (await refSettlePmVisits([e], keys, NOW)).get(e.id);
      const all = batch.get(e.id);
      expect(all?.completedAt ?? null, e.id).toEqual(one?.completedAt ?? null);
      expect(all?.members.map((m) => [m.id, m.doneAt]), e.id).toEqual(one?.members.map((m) => [m.id, m.doneAt]));
      // An earlier `since` may walk a lineage further back; it never drops a link.
      for (const m of one?.members ?? []) {
        expect(all!.members.find((x) => x.id === m.id)!.lineage.slice(0, m.lineage.length)).toEqual(m.lineage);
      }
    }
  });
});

describe('readFirstPmCompletions', () => {
  it('per probe, the earliest PM completion at/after the opening; none → no row; null keys → any reason', async () => {
    const [np] = C.NONPM.filters;
    const [mu1] = C.MULTI.filters;
    const pm = new Set(['PM']);
    expect(await readFirstPmCompletions([{ filterId: mu1, opensAt: at(-500) }], pm)).toEqual([{ filterId: mu1, completedAt: at(-395) }]);
    expect(await readFirstPmCompletions([{ filterId: mu1, opensAt: at(-395) }], pm)).toEqual([{ filterId: mu1, completedAt: at(-395) }]);
    expect(await readFirstPmCompletions([{ filterId: mu1, opensAt: at(-394) }], pm)).toEqual([]);
    expect(await readFirstPmCompletions([{ filterId: np, opensAt: at(-45) }], pm)).toEqual([]);
    expect(await readFirstPmCompletions([{ filterId: np, opensAt: at(-45) }], null)).toEqual([{ filterId: np, completedAt: at(-40) }]);
    expect(await readFirstPmCompletions([], pm)).toEqual([]);
  });

  // I-5 (2026-12-03): with PM reasons it reads each filter's completions once (partial index
  // cleaning_cycles_pm_completion_idx) and picks per probe in code. The answer must be the per-probe LATERAL's,
  // probe for probe: every fixture filter x openings before, at, between and after its cleanings, duplicates and
  // several filters in one call, with one reason, two reasons and a reason nobody used.
  it('the one-read-per-filter path answers exactly like the per-probe LATERAL it replaced', async () => {
    const lateral = async (probes: Array<{ filterId: string; opensAt: Date }>, keys: string[]) => {
      if (probes.length === 0) return [];
      const rows = await prisma.$queryRaw<Array<{ filter_id: string; completed_at: Date }>>`
        SELECT p.filter_id::text AS filter_id, c.completed_at
        FROM unnest(${probes.map((p) => p.filterId)}::uuid[], ${probes.map((p) => p.opensAt.toISOString())}::timestamptz[]) AS p(filter_id, opens_at)
        CROSS JOIN LATERAL (
          SELECT cc.completed_at FROM cleaning_cycles cc
          WHERE cc.filter_id = p.filter_id AND cc.status = 'COMPLETED' AND cc.completed_at >= p.opens_at
            AND cc.cleaning_reason_key = ANY(${keys}::text[])
          ORDER BY cc.completed_at ASC LIMIT 1
        ) c`;
      return rows.map((r) => ({ filterId: r.filter_id, completedAt: r.completed_at }));
    };
    const filterIds = Object.values(C).flatMap((c: any) => c.filters ?? []) as string[];
    expect(filterIds.length).toBeGreaterThan(5);
    const cycles = await prisma.cleaningCycle.findMany({ where: { filterId: { in: filterIds } }, select: { filterId: true, completedAt: true } });
    const offsets = [-1, 0, 1]; // ms around each cleaning: before, exactly at, just after
    const probes: Array<{ filterId: string; opensAt: Date }> = [];
    for (const id of filterIds) {
      for (const day of [-1200, -800, -500, -400, -395, -394, -200, -45, -40, -10, 0, 30]) probes.push({ filterId: id, opensAt: at(day) });
    }
    for (const c of cycles) {
      if (!c.completedAt) continue;
      for (const o of offsets) probes.push({ filterId: c.filterId, opensAt: new Date(c.completedAt.getTime() + o) });
    }
    probes.push(...probes.slice(0, 20)); // duplicates
    const key = (r: { filterId: string; completedAt: Date }) => `${r.filterId}|${r.completedAt.toISOString()}`;
    for (const keys of [['PM'], ['PM', 'FILTER'], ['NOBODY_USES_THIS']]) {
      const got = await readFirstPmCompletions(probes, new Set(keys));
      const want = await lateral(probes, keys);
      expect(got.map(key).sort()).toEqual(want.map(key).sort()); // the same row for every probe (duplicates included)
    }
    expect((await readFirstPmCompletions(probes, new Set(['PM']))).length).toBeGreaterThan(0); // the fixture proves something
  });
});

describe('My Tasks\' latest cycle per filter (F-19)', () => {
  it('the LATERAL probe returns the same row per filter as DISTINCT ON', async () => {
    const ids = [...new Set([...ours().flatMap((c) => c.filters), ...fx.filterIds])];
    const byId = (rows: Array<{ filter_id: string; completed_at: Date | null }>) =>
      [...rows].sort((a, b) => a.filter_id.localeCompare(b.filter_id));
    const now = await readLatestCycles(ids);
    expect(byId(now)).toEqual(byId(await refLatestCycles(ids)));
    expect(now.find((r) => r.filter_id === C.MULTI.filters[1])?.completed_at).toEqual(at(-38));
    expect(await readLatestCycles([])).toEqual([]);
  });
});

describe('two sweeps at once (cron + the manual button)', () => {
  it('close a deviation ONCE: one DEVIATION_CLOSED row, one completion notification', async () => {
    const a = await ahu('SWEEP');
    const f = await filter('SWEEP', 'sw1');
    const [entryId] = await visits('SWEEP', [{ d: -15 }]);
    await sweepOverdueDeviations(ctx());
    const dev = await prisma.deviation.findUnique({ where: { pmScheduleEntryId: entryId } });
    expect(dev).toMatchObject({ status: 'OPEN', ahuId: a });

    await clean(f, at(-1));
    await Promise.all([sweepOverdueDeviations(ctx()), sweepOverdueDeviations(ctx()), sweepOverdueDeviations()]);

    expect(await prisma.deviation.findUnique({ where: { id: dev!.id } })).toMatchObject({ status: 'CLOSED' });
    expect(await prisma.auditTrail.count({ where: { action: 'DEVIATION_CLOSED', targetId: dev!.id } })).toBe(1);
    expect(await prisma.notification.count({
      where: { type: 'PM_OVERDUE_COMPLETED', metadata: { path: ['deviationId'], equals: dev!.id } },
    })).toBe(1);
  });

  it('a failed sweep does not stop the next one', async () => {
    cfg.set('pm-schedule-settings', { enabled: false });
    try {
      await expect(sweepOverdueDeviations(ctx())).rejects.toMatchObject({ code: 'PM_DISABLED' });
    } finally {
      cfg.set('pm-schedule-settings', defaultPmConfig(fx.roleName('NOTE'))['pm-schedule-settings']);
    }
    await expect(sweepOverdueDeviations(ctx())).resolves.toMatchObject({ blocked: 0 });
  });
});

describe('the sweep\'s OPEN half asks the database before it creates (no P2002 in the error log)', () => {
  // 2026-12-02: it tried a create for every overdue visit and let UNIQUE
  // pm_schedule_entry_id (P2002) skip those already on record; Prisma logs each
  // failed statement at ERROR, so every sweep (every boot, and 03:00) wrote one
  // "Unique constraint failed" block per still-open deviation into logs/app/error.
  let capturing = false;
  let uniqueErrors = 0;
  let deviationInserts = 0;
  prisma.$on('error' as never, (e: { message: string }) => { if (capturing && /Unique constraint/.test(e.message)) uniqueErrors++; });
  prisma.$on('query' as never, (e: { query: string }) => { if (capturing && /INSERT INTO "public"\."deviations"/.test(e.query)) deviationInserts++; });
  async function watched<T>(fn: () => Promise<T>) {
    uniqueErrors = 0; deviationInserts = 0; capturing = true;
    try { return await fn(); } finally { capturing = false; }
  }

  it('a sweep over visits that already have open deviations creates nothing, logs no error, and changes nothing', async () => {
    await ahu('NOERR');
    await filter('NOERR', 'ne1');
    const ids = await visits('NOERR', [{ d: -15 }, { d: -40 }, { d: -70 }]);
    const first = await watched(() => sweepOverdueDeviations(ctx()));
    expect(first.opened).toBeGreaterThanOrEqual(3);
    expect(deviationInserts).toBeGreaterThanOrEqual(3);
    const before = await prisma.deviation.findMany({ where: { pmScheduleEntryId: { in: ids } }, orderBy: { pmScheduleEntryId: 'asc' } });
    expect(before.map((d) => d.status)).toEqual(['OPEN', 'OPEN', 'OPEN']);
    const auditsBefore = await prisma.auditTrail.count({ where: { targetId: { in: before.map((d) => d.id) } } });

    const second = await watched(() => sweepOverdueDeviations(ctx()));
    expect(uniqueErrors).toBe(0);
    expect(deviationInserts).toBe(0);
    expect(second.opened).toBe(0); // (closed / blocked count the whole database; ours are checked below)
    expect(await prisma.deviation.findMany({ where: { pmScheduleEntryId: { in: ids } }, orderBy: { pmScheduleEntryId: 'asc' } })).toEqual(before);
    expect(await prisma.auditTrail.count({ where: { targetId: { in: before.map((d) => d.id) } } })).toBe(auditsBefore);
  });

  it('a visit overdue again whose deviation is CLOSED is still reported (blocked, audited), without a failing create', async () => {
    const [entryId] = C.NOERR.entries;
    const dev = await prisma.deviation.findUniqueOrThrow({ where: { pmScheduleEntryId: entryId } });
    await prisma.deviation.update({ where: { id: dev.id }, data: { status: 'CLOSED', closedAt: new Date(), completedAt: at(-2) } });
    const r = await watched(() => sweepOverdueDeviations(ctx()));
    expect(uniqueErrors).toBe(0);
    expect(deviationInserts).toBe(0);
    expect(r.opened).toBe(0);
    expect(r.blocked).toBeGreaterThanOrEqual(1);
    expect(await prisma.auditTrail.count({ where: { action: 'DEVIATION_OPEN_BLOCKED', targetId: dev.id } })).toBe(1);
  });
});
