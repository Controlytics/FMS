/**
 * FROZEN copy of the PM "done" read path as it stood at 05fb59f (2026-12-01),
 * kept ONLY as the oracle for pm-read-equivalence.e2e.test.ts (2026-12-02).
 *
 * The 2026-12-02 rewrite (F-10 / F-11 / F-25 / F-19) changed WHERE the rows come
 * from (bounded first-completion probes, one bulk pass for the pending map, one
 * settle for the sweep's close half, a LATERAL latest-cycle read) and nothing in
 * the rule. This file is the old code, verbatim apart from the renamed exports
 * and imports (plus `?? []` where a preload field became optional on
 * 2026-12-02), so the test can run old and new against the same rows and demand
 * identical answers. Never import it from product code; never "fix" it — a
 * change here would make the comparison prove nothing.
 *
 * Not a test file (no `.test.ts` suffix); `__tests__/` is excluded from coverage.
 */
import { prisma } from '../../../lib/prisma.js';
import { COUNTED_FILTER_WHERE } from '../../assets/filter-workflow.js';
import { toDateColumnDay } from '../../../lib/date-range-guard.js';
import { loadFilterSlots, settleMembers, type SlotFilter } from '../../assets/filter-slots.js';
import {
  loadCountedFilters, resolvePmReasonKeys, PM_ENTRY_IN_FORCE, pmWindowBounds,
  type PmVisitProgress, type PmVisitPreload,
} from '../pm-shared.js';
import type { PendingPmTask } from '../pm-pending-tasks.js';

const DAY = 86_400_000;

/** settlePmVisits at 05fb59f. */
export async function refSettlePmVisits(
  entries: Array<{ id: string; ahuId: string; windowStart: Date; windowEnd: Date }>,
  pmReasonKeys: Set<string> | null,
  now: Date = new Date(),
  preload?: PmVisitPreload,
): Promise<Map<string, PmVisitProgress>> {
  const out = new Map<string, PmVisitProgress>();
  if (entries.length === 0) return out;
  const counted = preload?.counted ?? await loadCountedFilters([...new Set(entries.map((e) => e.ahuId))]);
  const filterIds = [...counted.values()].flatMap((a) => a.filters.map((f) => f.id));
  const since = entries.reduce((min, e) => {
    const { opensAt } = pmWindowBounds(e);
    return opensAt < min ? opensAt : min;
  }, pmWindowBounds(entries[0]).opensAt);

  const wanted = new Set(filterIds);
  let rows: SlotFilter[] = preload ? (preload.filterRows ?? []).filter((r) => wanted.has(r.id)) : [];
  const have = new Set(rows.map((r) => r.id));
  const unreadRows = filterIds.filter((id) => !have.has(id));
  if (unreadRows.length) {
    rows = rows.concat(await prisma.assetInstance.findMany({
      where: { id: { in: unreadRows } },
      select: { id: true, parentId: true, createdAt: true, approvedAt: true },
    }));
  }
  const slots = await loadFilterSlots(rows, since);

  const isPmCompletion = (c: { status: string; cleaningReasonKey: string; completedAt: Date | null }) =>
    c.status === 'COMPLETED' && c.completedAt != null && c.completedAt >= since
    && (!pmReasonKeys || pmReasonKeys.has(c.cleaningReasonKey));
  const held = new Set(preload?.cycleFilterIds ?? []);
  const lineageIds = [...new Set([...slots.values()].flatMap((s) => s.lineage))];
  const unreadCycles = lineageIds.filter((id) => !held.has(id));
  const cycles: Array<{ filterId: string; completedAt: Date | null }> = [
    ...(preload ? (preload.cycles ?? []).filter((c) => held.has(c.filterId) && isPmCompletion(c)) : []),
    ...(unreadCycles.length
      ? await prisma.cleaningCycle.findMany({
          where: {
            filterId: { in: unreadCycles }, status: 'COMPLETED', completedAt: { gte: since },
            ...(pmReasonKeys ? { cleaningReasonKey: { in: [...pmReasonKeys] } } : {}),
          },
          select: { filterId: true, completedAt: true },
        })
      : []),
  ];
  const completionsByFilter = new Map<string, Date[]>();
  for (const c of cycles) {
    if (!c.completedAt) continue;
    const list = completionsByFilter.get(c.filterId) ?? [];
    list.push(c.completedAt);
    completionsByFilter.set(c.filterId, list);
  }

  for (const e of entries) {
    const ahu = counted.get(e.ahuId);
    if (!ahu) continue;
    const { opensAt, closesAt } = pmWindowBounds(e);
    const windowClosed = now >= closesAt;
    const candidates = ahu.filters.map((f) => {
      const slot = slots.get(f.id) ?? { joinedAt: new Date(0), lineage: [f.id] };
      let doneAt: Date | null = null;
      for (const id of slot.lineage) {
        for (const at of completionsByFilter.get(id) ?? []) {
          if (at >= opensAt && (windowClosed || at < closesAt) && (!doneAt || at < doneAt)) doneAt = at;
        }
      }
      return { id: f.id, name: f.name, joinedAt: slot.joinedAt, doneAt, lineage: slot.lineage };
    });
    const { members, completedAt } = settleMembers(candidates, closesAt);
    out.set(e.id, {
      ahu,
      members: members.map(({ id, name, doneAt, lineage }) => ({ id, name, doneAt, lineage })),
      completedAt,
    });
  }
  return out;
}

/** getPendingEarlierPmTasks at 05fb59f. */
export async function refGetPendingEarlierPmTasks(filterId: string, now: Date = new Date()): Promise<PendingPmTask[]> {
  const filter = await prisma.assetInstance.findUnique({ where: { id: filterId }, select: { id: true, parentId: true } });
  if (!filter?.parentId) return [];
  const ahuId = filter.parentId;
  const entries = await prisma.pmScheduleEntry.findMany({
    where: {
      schedule: { entityId: ahuId, status: 'ACTIVE' },
      windowEnd: { lt: toDateColumnDay(now) },
      skippedAt: null,
      AND: [PM_ENTRY_IN_FORCE],
    },
    select: {
      id: true, scheduleId: true, plannedDate: true, windowStart: true, windowEnd: true,
      schedule: { select: { entityId: true } },
    },
    orderBy: { plannedDate: 'asc' },
  });
  if (entries.length === 0) return [];
  const counted = (await loadCountedFilters([ahuId])).get(ahuId);
  if (!counted || counted.mode === 'DISABLED') return [];
  if (counted.filters.length === 0) return [];
  const visits = await refSettlePmVisits(
    entries.map((e) => ({ id: e.id, ahuId, windowStart: e.windowStart, windowEnd: e.windowEnd })),
    await resolvePmReasonKeys(),
    now,
  );
  const pending: PendingPmTask[] = [];
  for (const e of entries) {
    const visit = visits.get(e.id);
    if (!visit || visit.completedAt) continue;
    pending.push({
      entryId: e.id, scheduleId: e.scheduleId, ahuId, ahuName: counted.ahuName,
      plannedDate: e.plannedDate, windowStart: e.windowStart, windowEnd: e.windowEnd,
      overdueDays: Math.max(0, Math.round((toDateColumnDay(now).getTime() - e.windowEnd.getTime()) / DAY)),
    });
  }
  return pending;
}

/** getPendingPmTasksMap at 05fb59f (AHU by AHU). */
export async function refGetPendingPmTasksMap(now: Date = new Date()): Promise<Record<string, PendingPmTask[]>> {
  const overdueEntries = await prisma.pmScheduleEntry.findMany({
    where: { schedule: { status: 'ACTIVE' }, AND: [PM_ENTRY_IN_FORCE], windowEnd: { lt: toDateColumnDay(now) }, skippedAt: null },
    select: { schedule: { select: { entityId: true } } },
  });
  const ahuIds = [...new Set(overdueEntries.map((e) => e.schedule.entityId))];
  if (ahuIds.length === 0) return {};
  const probes = await prisma.assetInstance.findMany({
    where: { parentId: { in: ahuIds }, ...COUNTED_FILTER_WHERE },
    select: { id: true, parentId: true },
  });
  const probeByAhu = new Map<string, string>();
  for (const p of probes) if (p.parentId && !probeByAhu.has(p.parentId)) probeByAhu.set(p.parentId, p.id);
  const out: Record<string, PendingPmTask[]> = {};
  for (const ahuId of ahuIds) {
    const probe = probeByAhu.get(ahuId);
    if (!probe) continue;
    const pending = await refGetPendingEarlierPmTasks(probe, now);
    if (pending.length > 0) out[ahuId] = pending;
  }
  return out;
}

/** pm-due-tasks' "latest cycle per filter" statement at 05fb59f. */
export async function refLatestCycles(filterIds: string[]): Promise<Array<{ filter_id: string; completed_at: Date | null }>> {
  if (!filterIds.length) return [];
  return prisma.$queryRaw<Array<{ filter_id: string; completed_at: Date | null }>>`
    SELECT DISTINCT ON (filter_id) filter_id, completed_at
    FROM cleaning_cycles
    WHERE filter_id = ANY(${filterIds}::uuid[])
    ORDER BY filter_id, started_at DESC`;
}
