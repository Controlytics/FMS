/**
 * PM Schedules — My Tasks "due now / overdue" computation.
 *
 * Pure read path: pulls every PM schedule entry whose tolerance window
 * contains `now` (active) or whose window closed in the last 30 days
 * (overdue), groups them by AHU, and decorates each AHU with its child
 * filters and per-filter cleaning status. Used by the My Tasks page.
 *
 * Logic and behaviour are intentionally untouched during the module split
 * — this file is a verbatim move of `PmScheduleService.getDueTasks`.
 */
import type { RequestContext } from '../../types/context.js';
import { prisma } from '../../lib/prisma.js';
import { COUNTED_FILTER_WHERE } from '../assets/filter-workflow.js';
import { AppError } from '../../lib/errors.js';
import { rangeStartOrThrow, rangeEndOrThrow, toDateColumnDay } from '../../lib/date-range-guard.js';
import { checkPmEnabled, resolvePmReasonKeys, readPmSettings, PM_ENTRY_IN_FORCE, pmWindowBounds, pmWindowPhase, settlePmVisits, countedAhuFrom } from './pm-shared.js';
import { getDeviationContextForEntries } from './pm-deviations.js';
import type { DueFilterRow, DueFilterStatus, DueOverallStatus, DueTaskRow } from './pm-types.js';

/**
 * The LATEST cycle (by started_at) of each filter, any status: one row per
 * filter that has a cycle, none for a filter never cleaned.
 *
 * 2026-12-02 (F-19): one index probe per filter on cleaning_cycles
 * (filter_id, started_at DESC) (migration 20261202090000), not
 * `DISTINCT ON (filter_id) … ORDER BY filter_id, started_at DESC`, which read and
 * sorted every cycle of every filter (569k rows, an on-disk sort, 948 ms at one
 * year) to keep 3,038. Same row per filter. Exported for the equivalence test.
 */
export async function readLatestCycles(filterIds: string[]): Promise<Array<{ filter_id: string; completed_at: Date | null }>> {
  if (filterIds.length === 0) return [];
  return prisma.$queryRaw<Array<{ filter_id: string; completed_at: Date | null }>>`
    SELECT f.id::text AS filter_id, c.completed_at
    FROM unnest(${filterIds}::uuid[]) AS f(id)
    CROSS JOIN LATERAL (
      SELECT cc.completed_at
      FROM cleaning_cycles cc
      WHERE cc.filter_id = f.id
      ORDER BY cc.started_at DESC
      LIMIT 1
    ) c`;
}

export async function getDueTasks(_ctx: RequestContext, opts?: { from?: string; to?: string }) {
  await checkPmEnabled();

  // Load the PM schedule settings (default tolerance isn't relevant here —
  // only visibility mode and the overdue-section toggle).
  const settings = await readPmSettings();
  const taskVisibility: string = settings.taskVisibility ?? 'GLOBAL';
  const showOverdueSeparately: boolean = settings.showOverdueSeparately ?? true;

  // Only GLOBAL is wired up in v1. PER_USER and ROLE_GATED are config
  // slots that we return a clear 501 for until they're built.
  if (taskVisibility !== 'GLOBAL') {
    throw new AppError(
      501,
      'NOT_IMPLEMENTED',
      `Task visibility mode "${taskVisibility}" is not yet implemented — only GLOBAL is supported in v1`,
    );
  }

  const now = new Date();
  // The window columns are DATE columns, so the default view compares them with
  // TODAY's calendar day (toDateColumnDay), never with `now`: Prisma compares a
  // DATE column with the UTC date of the value, which before 05:30 in India is
  // still yesterday (2026-10-24).
  const today = toDateColumnDay(now);
  // Overdue horizon: don't return entries whose window closed more than
  // 30 days ago — avoids serving years of stale history on every request.
  const overdueHorizon = toDateColumnDay(new Date(now.getTime() - 30 * 86400000));

  // A PM task is only satisfied by a cleaning performed with the PM reason.
  // A clean done with any OTHER reason leaves the task PENDING (it was not the
  // scheduled PM). `null` = no PM reason configured → legacy any-reason fallback.
  // Shared with the deviation sweep so the two surfaces cannot disagree.
  const pmReasonKeys = await resolvePmReasonKeys();

  // Time-period view (My Tasks date filter): when from/to are supplied, fetch
  // entries whose PLANNED date falls in [from, to] regardless of `now` — so the
  // operator can review past/future PM tasks. Each entry's status is still
  // computed relative to `now` (pending / complete / overdue). Without a period
  // we keep the default "due now + recently-overdue" window.
  // planned_date is a DATE column: each bound is the server-local day it falls on
  // (lib/date-range-guard.ts). `to` was local 23:59:59, which west of UTC is the
  // NEXT UTC day, so "to 1 Feb" took in 2 Feb's visits; an unparseable bound was
  // an Invalid Date into Prisma.
  const fromDate = opts?.from ? toDateColumnDay(rangeStartOrThrow(opts.from, 'from')) : null;
  const toDate = opts?.to ? toDateColumnDay(rangeEndOrThrow(opts.to, 'to')) : null;
  const hasPeriod = !!(fromDate || toDate);
  const windowFilter = hasPeriod
    ? { plannedDate: { ...(fromDate ? { gte: fromDate } : {}), ...(toDate ? { lte: toDate } : {}) } }
    : {
        OR: [
          { AND: [{ windowStart: { lte: today } }, { windowEnd: { gte: today } }] },
          { AND: [{ windowEnd: { lt: today } }, { windowEnd: { gte: overdueHorizon } }] },
        ],
      };

  // Fetch candidate entries — visits in force (APPROVED, or approved with a date
  // change awaiting sign-off: PM_ENTRY_IN_FORCE) on ACTIVE schedules.
  const entries = await prisma.pmScheduleEntry.findMany({
    where: {
      schedule: { status: 'ACTIVE' },
      AND: [PM_ENTRY_IN_FORCE],
      ...windowFilter,
    },
    include: { schedule: true },
    orderBy: { plannedDate: 'asc' },
  });

  if (entries.length === 0) {
    return { tasks: [], overdue: [], settings: { showOverdueSeparately } };
  }

  // Deduplicate AHU lookups — multiple entries can share the same AHU.
  // customAttributes.pmFilterSetMode is the per-AHU knob added in the
  // filter-set config UI: BOTH / SET_A / SET_B / DISABLED (default BOTH).
  const ahuIds = Array.from(new Set(entries.map(e => e.schedule.entityId)));
  // Audit 2026-09-24 (A-F7, closed 2026-09-25): a soft-deleted AHU keeps its PM
  // schedule (a record), but its filters are deactivated with it, so every
  // entry produced a task with 0 filters that went DUE → MISSED forever. An
  // inactive AHU produces no task (`if (!ahu) continue` below).
  const ahus = await prisma.assetInstance.findMany({
    where: { id: { in: ahuIds }, isActive: true },
    select: { id: true, name: true, customAttributes: true, parentId: true },
  });
  const ahuById = new Map(ahus.map(a => [a.id, a]));

  // Resolve the AHU → Area → Block hierarchy for the My Tasks block/area
  // filters. Depth VARIES — some AHUs sit directly under a BLOCK (no AREA),
  // others under an AREA under a BLOCK — so walk the full parent chain and
  // classify each ancestor by template kind rather than assuming a fixed depth.
  // (A fixed 2-level walk dropped the block for every directly-parented AHU,
  // which is why some blocks were missing from the filter.) BLOCK entities are
  // always top-level; AREA sits between.
  type Anc = { id: string; name: string; parentId: string | null; kind: string | null };
  const ancestors = new Map<string, Anc>();
  let frontier = ahus.map(a => a.parentId).filter((p): p is string => !!p);
  let guard = 0;
  while (frontier.length && guard++ < 10) {
    const ids = [...new Set(frontier.filter(id => !ancestors.has(id)))];
    if (ids.length === 0) break;
    const rows = await prisma.assetInstance.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, parentId: true, template: { select: { templateKind: true } } },
    });
    for (const r of rows) {
      ancestors.set(r.id, { id: r.id, name: r.name, parentId: r.parentId, kind: r.template?.templateKind ?? null });
    }
    frontier = rows.map(r => r.parentId).filter((p): p is string => !!p);
  }

  const resolveBlockArea = (ahuParentId: string | null) => {
    let block: { id: string; name: string } | null = null;
    let area: { id: string; name: string } | null = null;
    let topmost: Anc | null = null;
    let cur = ahuParentId ? ancestors.get(ahuParentId) : undefined;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      topmost = cur;
      if (cur.kind === 'BLOCK' && !block) block = { id: cur.id, name: cur.name };
      else if (cur.kind === 'AREA' && !area) area = { id: cur.id, name: cur.name };
      cur = cur.parentId ? ancestors.get(cur.parentId) : undefined;
    }
    // Fallback: no explicit BLOCK kind in the chain → treat the topmost ancestor
    // as the block so every task still groups under something.
    if (!block && topmost) block = { id: topmost.id, name: topmost.name };
    return { block, area };
  };

  // Bulk-fetch all child filters for all AHUs in one query.
  // filterSet lives on FilterDetails (Step 6) — include + flatten.
  const allChildFiltersRaw = await prisma.assetInstance.findMany({
    // The one counted-filter predicate (filter-workflow.ts): a filter waiting in
    // the creation workflow is not one of the visit's "y" (D03-05).
    where: { parentId: { in: ahus.map(a => a.id) }, ...COUNTED_FILTER_WHERE },
    // createdAt / approvedAt: the filter's slot (when its place in the AHU began),
    // handed to settlePmVisits below so it does not read these filters again.
    select: { id: true, name: true, parentId: true, createdAt: true, approvedAt: true, inServiceSince: true, filterDetails: { select: { filterSet: true, currentLifecycleState: true } } },
  });
  const allChildFilters = allChildFiltersRaw.map(f => ({
    id: f.id, name: f.name, parentId: f.parentId,
    filterSet: f.filterDetails?.filterSet ?? null,
    currentStage: f.filterDetails?.currentLifecycleState ?? null,
  }));
  const filtersByAhu = new Map<string, typeof allChildFilters>();
  for (const f of allChildFilters) {
    if (!f.parentId) continue;
    if (!filtersByAhu.has(f.parentId)) filtersByAhu.set(f.parentId, []);
    filtersByAhu.get(f.parentId)!.push(f);
  }

  // Fetch only the cycles the two predicates below can match: every IN_PROGRESS
  // cycle (the in-window branch has no lower bound on startedAt) plus any cycle
  // completed on/after the earliest window opened. Everything older can never
  // match either `.find`, so dropping it leaves the result identical. This used
  // to load EVERY cycle of every filter, full width — at one year of production
  // volume (~3,700 cycles per AHU) the result exceeded V8's max string length
  // and the endpoint failed outright (2026-10-17 load test, 400 DATA_CONSTRAINT).
  const filterIds = allChildFilters.map(f => f.id);
  const earliestWindowStart = pmWindowBounds(entries.reduce(
    (min, e) => (e.windowStart < min.windowStart ? e : min),
    entries[0],
  )).opensAt;
  const recentCycles = filterIds.length
    ? await prisma.cleaningCycle.findMany({
        where: {
          filterId: { in: filterIds },
          OR: [{ status: 'IN_PROGRESS' }, { completedAt: { gte: earliestWindowStart } }],
        },
        select: { filterId: true, status: true, cleaningReasonKey: true, startedAt: true, completedAt: true },
        orderBy: [{ filterId: 'asc' }, { startedAt: 'desc' }],
      })
    : [];
  const cyclesByFilter = new Map<string, typeof recentCycles>();
  for (const c of recentCycles) {
    if (!cyclesByFilter.has(c.filterId)) cyclesByFilter.set(c.filterId, []);
    cyclesByFilter.get(c.filterId)!.push(c);
  }
  // `lastCycleCompletedAt` falls back to the filter's LATEST cycle whatever its
  // date, which the bounded fetch above may not hold — one row per filter.
  const latestCycles = await readLatestCycles(filterIds);
  const latestCompletedByFilter = new Map(latestCycles.map(r => [r.filter_id, r.completed_at]));

  // Which filters each visit covers, and which are PM-cleaned for it: THE done
  // rule (settlePmVisits, 2026-10-26), shared with the gate and the sweep. A
  // finished visit keeps its filters; an overdue one takes no new ones.
  // It is handed the AHUs, filters and cycles read above (F-01, 2026-11-17):
  // reading them a second time doubled this endpoint's cost. recentCycles holds
  // every cycle of these filters completed since the earliest window opened,
  // which is all settlePmVisits needs of them; it reads the replaced filters.
  const visits = await settlePmVisits(
    entries.filter(e => ahuById.has(e.schedule.entityId)).map(e => ({ id: e.id, ahuId: e.schedule.entityId, windowStart: e.windowStart, windowEnd: e.windowEnd })),
    pmReasonKeys,
    now,
    {
      counted: new Map(ahus.map(a => [a.id, countedAhuFrom(a, filtersByAhu.get(a.id) ?? [])])),
      filterRows: allChildFiltersRaw.map(f => ({ id: f.id, parentId: f.parentId, createdAt: f.createdAt, approvedAt: f.approvedAt, inServiceSince: f.inServiceSince })),
      cycles: recentCycles,
      cycleFilterIds: filterIds,
    },
  );

  // Build result rows (types live in pm-types.ts)
  const active: DueTaskRow[] = [];
  const overdue: DueTaskRow[] = [];

  for (const entry of entries) {
    const ahu = ahuById.get(entry.schedule.entityId);
    if (!ahu) continue;

    // Read the per-AHU filter-set mode. Default is BOTH (count everything).
    const ahuAttrs = (ahu.customAttributes as any) ?? {};
    const mode: 'BOTH' | 'SET_A' | 'SET_B' | 'DISABLED' = (
      ahuAttrs.pmFilterSetMode === 'SET_A' || ahuAttrs.pmFilterSetMode === 'SET_B' || ahuAttrs.pmFilterSetMode === 'DISABLED'
        ? ahuAttrs.pmFilterSetMode
        : 'BOTH'
    );

    // DISABLED: skip this AHU entirely — the task does not appear in My Tasks
    // or in the Overdue section, even if its window is open.
    if (mode === 'DISABLED') continue;

    let childFilters = filtersByAhu.get(ahu.id) ?? [];

    // SET_A / SET_B: narrow the filter list to that set. Filters with a null
    // filterSet are excluded in this mode — they explicitly belong to no set.
    if (mode === 'SET_A') {
      childFilters = childFilters.filter(f => f.filterSet === 'SET_A');
    } else if (mode === 'SET_B') {
      childFilters = childFilters.filter(f => f.filterSet === 'SET_B');
    }
    // Only the visit's own filters (settlePmVisits — the same counted filters,
    // less any added after it was done or after its window closed).
    const visit = visits.get(entry.id);
    const memberById = new Map((visit?.members ?? []).map(m => [m.id, m]));
    childFilters = childFilters.filter(f => memberById.has(f.id));

    // The window runs from local midnight of its first day to the end of its
    // last day (pmWindowBounds). Comparing with the raw DATE values put both
    // edges at 05:30 in India: the last day read as Overdue from 05:30, and a
    // cleaning before 05:30 on the first day was not credited (2026-10-24).
    const { opensAt, closesAt } = pmWindowBounds(entry);
    const phase = pmWindowPhase(entry, now);
    const inWindow = phase === 'open';
    // An overdue entry's window has already closed, so a clean performed NOW
    // lands AFTER windowEnd. The strict in-window predicate below would miss it
    // and the task could never clear ("Perform (overdue)" stuck at 0/N). For
    // overdue entries we therefore also credit a LATE clean — matching the
    // deviation predicate in pm-deviations.ts (completedAt >= windowStart, which
    // covers in-window AND late cleaning). In-window behaviour is unchanged.
    const windowClosed = phase === 'closed';
    // A visit whose window has not opened yet (a My Tasks period reaching into
    // the future) is upcoming. Nothing done today can be credited to it - the
    // `cleaned` predicate needs completedAt >= windowStart - so it is pending,
    // never overdue. Before 2026-10-23 it fell into the "window closed" branch
    // below and every future visit in the period was listed as Overdue.
    const notYetOpen = phase === 'upcoming';

    const filterStatuses: DueFilterRow[] = childFilters.map(f => {
      const cycles = cyclesByFilter.get(f.id) ?? [];
      // IN_PROGRESS cycle: started during the window (in-window), or — for an
      // overdue task — a catch-up clean started after the window closed. A
      // cleaning running now belongs to the current visit, not an upcoming one.
      const inProgress = !notYetOpen && cycles.find(c =>
        c.status === 'IN_PROGRESS'
        && (!pmReasonKeys || pmReasonKeys.has(c.cleaningReasonKey))
        && (windowClosed ? c.startedAt >= opensAt : c.startedAt < closesAt),
      );
      // The PM cleaning that counts toward this entry (settlePmVisits): with the
      // PM reason, on/after the window opened and — unless the task is already
      // overdue — before it closed (a late clean is exactly what resolves an
      // overdue task). A filter that replaced a cleaned one keeps that cleaning.
      const cleanedAt = memberById.get(f.id)?.doneAt ?? null;

      // A written-off entry is terminal and OUTRANKS the cleaned computation.
      // Without this the later cleaning that prompted the write-off would also
      // satisfy the `cleaned` predicate above (a closed window has no upper
      // bound), and the task would flip from "not performed" to "completed" —
      // asserting maintenance that explicitly did not happen.
      let status: DueFilterStatus = 'pending';
      if (entry.skippedAt) status = 'skipped';
      else if (cleanedAt) status = 'cleaned_in_window';
      else if (inProgress) status = 'in_progress';

      return {
        filterId: f.id,
        filterName: f.name,
        status,
        // Current cleaning lifecycle stage (WASH_IN / WASH_OUT / DRY_IN / …) so
        // the tablet My Tasks view can show which stage each filter is in.
        currentStage: f.currentStage ?? null,
        lastCycleCompletedAt: cleanedAt ?? latestCompletedByFilter.get(f.id) ?? null,
      };
    });

    const cleanedCount = filterStatuses.filter(s => s.status === 'cleaned_in_window').length;
    const inProgressCount = filterStatuses.filter(s => s.status === 'in_progress').length;
    const skippedCount = filterStatuses.filter(s => s.status === 'skipped').length;
    const totalFilters = filterStatuses.length;

    let overallStatus: DueOverallStatus;
    // Written off wins outright. `skippedAt` lives on the ENTRY, so when it is
    // set every filter row under it is 'skipped' — the task is finished
    // business, but as a documented non-performance, never a completion.
    if (skippedCount > 0 && skippedCount === totalFilters) {
      overallStatus = 'not_performed';
    } else if (notYetOpen) {
      overallStatus = 'pending';
    } else if (inWindow) {
      if (totalFilters > 0 && cleanedCount === totalFilters) overallStatus = 'complete';
      else if (cleanedCount + inProgressCount > 0) overallStatus = 'in_progress';
      else overallStatus = 'pending';
    } else {
      // Window already closed (overdue). Late cleans now count (see windowClosed
      // above), so an overdue task CAN reach fully-cleaned. When it does, surface
      // it as a completed task — the operator gets the same "Completed"
      // confirmation a normal task gets, and it drops out of the Overdue section
      // (a 'complete' row routes into `active` below, not `overdue`). A partially
      // (late-)cleaned task stays overdue, but its cleanedCount now reflects the
      // late progress instead of being stuck at 0/N.
      if (totalFilters > 0 && cleanedCount === totalFilters) overallStatus = 'complete';
      else overallStatus = 'overdue';
    }

    const { block, area } = resolveBlockArea(ahu.parentId);

    const row: DueTaskRow = {
      entryId: entry.id,
      ahuId: ahu.id,
      ahuName: ahu.name,
      areaId: area?.id ?? null,
      areaName: area?.name ?? null,
      blockId: block?.id ?? null,
      blockName: block?.name ?? null,
      plannedDate: entry.plannedDate,
      toleranceDays: entry.toleranceDays,
      windowStart: entry.windowStart,
      windowEnd: entry.windowEnd,
      totalFilters,
      cleanedCount,
      overallStatus,
      // Surfaced so the completed view can show WHY, not just that it was
      // cleared — the reason is the entire value of the record.
      skippedAt: entry.skippedAt ?? null,
      skippedByName: entry.skippedByName ?? null,
      skipReason: entry.skipReason ?? null,
      filters: filterStatuses,
    };

    // 'not_performed' routes with the finished work, not the outstanding work —
    // it must clear out of Due/Overdue the moment the reason is given.
    if (overallStatus === 'overdue') overdue.push(row);
    else active.push(row);
  }

  // Read-only join: attach the open deviation (if any) for each entry so My
  // Tasks can render "overdue by N days" + the acknowledged state + the
  // deviation id to acknowledge against. No writes here — the sweep (cron /
  // manual endpoint) is the only thing that creates/mutates deviations.
  const allRows = [...active, ...overdue];
  if (allRows.length) {
    const ctxMap = await getDeviationContextForEntries(allRows.map((r) => r.entryId));
    for (const r of allRows) r.deviation = ctxMap.get(r.entryId) ?? null;
  }

  return {
    tasks: active,
    overdue: showOverdueSeparately ? overdue : [],
    settings: { showOverdueSeparately },
  };
}
