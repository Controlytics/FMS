/**
 * PM Schedules — shared helpers used across the split service modules.
 */
import { prisma } from '../../lib/prisma.js';
import { COUNTED_FILTER_WHERE } from '../assets/filter-workflow.js';
import { AppError } from '../../lib/errors.js';
import { requireRemark } from '../../lib/remarks.js';
import type { RemarkKind } from '@digilog/shared';
import { dateColumnDayStart, dateColumnDayEnd } from '../../lib/date-range-guard.js';
import { loadFilterSlots, settleMembers, type SlotFilter } from '../assets/filter-slots.js';

/**
 * The `pm-schedule-settings` value, unwrapped. Every site stores it flat
 * (`{ enabled, ... }`), but a `{ value: {...} }` wrapper is accepted too, so
 * every reader goes through this ONE unwrap. The settings endpoint and the
 * module guard used to read it differently and could answer "enabled" and
 * "disabled" for the same row (D7, 2026-10-21). A missing row is `{}`.
 */
export async function readPmSettings(): Promise<Record<string, any>> {
  const row = await prisma.systemConfig.findUnique({ where: { configKey: 'pm-schedule-settings' } });
  const stored = row?.configValue as any;
  const inner = stored && typeof stored === 'object' && 'value' in stored ? stored.value : stored;
  return inner && typeof inner === 'object' ? inner : {};
}

/** The one "is PM on?" predicate. Off unless explicitly enabled — the def default is off. */
export function isPmEnabled(settings: Record<string, any>): boolean {
  return settings.enabled === true;
}

/**
 * Throws PM_DISABLED (404) if the `pm-schedule-settings` config key is not
 * marked enabled. Every public service entry point calls this first so the
 * module can be cleanly toggled off without leaking partial behaviour.
 */
export async function checkPmEnabled() {
  if (!isPmEnabled(await readPmSettings())) throw new AppError(404, 'PM_DISABLED', 'PM scheduling module is not enabled');
}

/**
 * The reason a PM write asks for (2026-12-01, operator decision D2): upload,
 * resubmit, edit, reviewer change, add visit, delete schedule, start PM task,
 * overdue acknowledge. THE remarks rule (`@digilog/shared` remarks.ts), kind
 * `remark`: trimmed, >= 3, <= REMARK_MAX. Each assertCan* runs it LAST, after
 * its existence and state checks, so the route refuses before the signature
 * (D03-09) and the write runs it again. Returns the trimmed text, which goes
 * verbatim into the audit row's `reason`.
 */
export function requirePmReason(value: unknown, kind: RemarkKind = 'remark'): string {
  return requireRemark(value, { label: 'A reason', kind });
}

/**
 * A PM visit that is an obligation NOW: APPROVED, or an approved visit whose
 * date change is awaiting sign-off. Operator decision 2026-10-21 (D2): the
 * approved date stays in force until the change is approved, and a rejected
 * change leaves the visit approved on its original date. Before that, an edit
 * moved the entry to PENDING_* and every obligation surface (My Tasks, the
 * missed-PM gate, the sweep) silently dropped the visit.
 *
 * `pendingPlannedDate` marks the change: only editApprovedEntry sets it, and
 * only on an APPROVED entry; approve, reject and resubmit all clear it. The
 * status list keeps a REJECTED row with a stale pending date (left by review
 * rejects before D11) out.
 *
 * Use it as `AND: [PM_ENTRY_IN_FORCE]`: it carries an OR of its own, and a
 * spread would overwrite (or be overwritten by) a sibling OR such as My Tasks'
 * window filter.
 */
/**
 * The years a PM schedule may cover (P5R-01, 2026-10-22): one range for
 * POST / (route schema + service) and /visits (the year of `plannedDate`). POST /
 * took any integer, so `year: 1` made an ACTIVE schedule.
 */
export const PM_YEAR_MIN = 2000;
export const PM_YEAR_MAX = 2100;

export function assertPmYear(year: number): void {
  if (!Number.isInteger(year) || year < PM_YEAR_MIN || year > PM_YEAR_MAX) {
    throw new AppError(400, 'VALIDATION_ERROR', `The schedule year must be between ${PM_YEAR_MIN} and ${PM_YEAR_MAX}.`);
  }
}

/**
 * Only a live AHU can carry PM visits (P5R-01, 2026-10-22) — the ONE check for
 * POST / and /visits, and the same candidates the upload resolves AHU names
 * against. POST / never looked the entity up, so a random id got an ACTIVE
 * schedule. 404 NOT_FOUND for an unknown id, a non-AHU or a deactivated AHU.
 */
export async function assertLiveAhu(entityId: string): Promise<{ id: string; name: string }> {
  const ahu = await prisma.assetInstance.findFirst({
    where: { id: entityId, isActive: true, template: { templateKind: 'AHU' } },
    select: { id: true, name: true },
  });
  if (!ahu) throw new AppError(404, 'NOT_FOUND', 'AHU not found');
  return ahu;
}

export const PM_ENTRY_IN_FORCE = {
  OR: [
    { approvalStatus: 'APPROVED' as const },
    { pendingPlannedDate: { not: null }, approvalStatus: { in: ['PENDING', 'PENDING_REVIEW', 'PENDING_APPROVAL'] as ('PENDING' | 'PENDING_REVIEW' | 'PENDING_APPROVAL')[] } },
  ],
};

/** The same rule for an entry already in memory. */
export function isPmEntryInForce(e: { approvalStatus: string; pendingPlannedDate: Date | null }): boolean {
  return e.approvalStatus === 'APPROVED'
    || (e.pendingPlannedDate != null && ['PENDING', 'PENDING_REVIEW', 'PENDING_APPROVAL'].includes(e.approvalStatus));
}

/**
 * A visit's tolerance window as instants. windowStart / windowEnd are DATE
 * columns (whole calendar days): the window OPENS at local midnight of its first
 * day and CLOSES at local midnight after its last day, so the last day counts in
 * full. Compare with `>= opensAt` and `< closesAt`. In a Prisma query on the
 * DATE columns themselves use `toDateColumnDay(now)` instead (today's day).
 */
export function pmWindowBounds(e: { windowStart: Date; windowEnd: Date }): { opensAt: Date; closesAt: Date } {
  return { opensAt: dateColumnDayStart(e.windowStart), closesAt: dateColumnDayEnd(e.windowEnd) };
}

/** Where `now` stands against a visit's window: one rule for My Tasks, executions and the gates. */
export function pmWindowPhase(e: { windowStart: Date; windowEnd: Date }, now: Date): 'upcoming' | 'open' | 'closed' {
  const { opensAt, closesAt } = pmWindowBounds(e);
  if (now < opensAt) return 'upcoming';
  return now < closesAt ? 'open' : 'closed';
}

/**
 * A visit's month label (1-12) IS the month of its planned day (stored at UTC
 * midnight). `month` is a display copy of it: write it with every planned date,
 * and read it from here, because a visit moved before 2026-12-27 still holds the
 * month it was first planned in ("Dec" on a card planned in October).
 */
export function pmVisitMonth(plannedDate: Date): number {
  return plannedDate.getUTCMonth() + 1;
}

export type PmVisitStatus = 'pending' | 'in_progress' | 'complete' | 'overdue' | 'not_performed';

/**
 * A visit's status: ONE rule for My Tasks and the AHU's PM Schedule page
 * (2026-12-27; the page read only PmExecution, which never completes, and
 * called a finished visit Overdue). A written-off visit outranks the cleaning
 * that came later; a late cleaning completes an overdue visit.
 */
export function pmVisitStatus(v: {
  writtenOff: boolean; phase: 'upcoming' | 'open' | 'closed'; total: number; cleaned: number; inProgress: number;
}): PmVisitStatus {
  if (v.writtenOff) return 'not_performed';
  if (v.phase === 'upcoming') return 'pending';
  if (v.total > 0 && v.cleaned === v.total) return 'complete';
  if (v.phase === 'closed') return 'overdue';
  return v.cleaned + v.inProgress > 0 ? 'in_progress' : 'pending';
}

/**
 * Is this cycle a PM cleaning running for the visit now? Started before the
 * window closed or, for an overdue visit, a catch-up started since it opened. A
 * cleaning running now belongs to the current visit, never to an upcoming one.
 */
export function isPmCycleRunningFor(
  c: { status: string; cleaningReasonKey: string; startedAt: Date },
  e: { windowStart: Date; windowEnd: Date },
  pmReasonKeys: Set<string> | null,
  now: Date,
): boolean {
  const phase = pmWindowPhase(e, now);
  if (phase === 'upcoming' || c.status !== 'IN_PROGRESS') return false;
  if (pmReasonKeys && !pmReasonKeys.has(c.cleaningReasonKey)) return false;
  const { opensAt, closesAt } = pmWindowBounds(e);
  return phase === 'closed' ? c.startedAt >= opensAt : c.startedAt < closesAt;
}

export interface CountedAhu {
  ahuId: string;
  ahuName: string;
  mode: 'BOTH' | 'SET_A' | 'SET_B' | 'DISABLED';
  filters: { id: string; name: string }[];
}

/**
 * For the given AHU ids, resolve the per-AHU filter-set mode
 * (customAttributes.pmFilterSetMode) and the CHILD filters that count toward PM
 * completion. Mirrors pm-due-tasks.ts. Shared by the deviation sweep and the
 * missed-PM gate so the two cannot count different filters (D4a, 2026-10-21:
 * the gate used every sibling and ignored the mode).
 */
export async function loadCountedFilters(ahuIds: string[]): Promise<Map<string, CountedAhu>> {
  if (!ahuIds.length) return new Map();
  const [ahus, childRaw] = await Promise.all([
    prisma.assetInstance.findMany({
      where: { id: { in: ahuIds } },
      select: { id: true, name: true, customAttributes: true },
    }),
    prisma.assetInstance.findMany({
      // The one counted-filter predicate (filter-workflow.ts), shared with the AHU gate.
      where: { parentId: { in: ahuIds }, ...COUNTED_FILTER_WHERE },
      select: { id: true, name: true, parentId: true, filterDetails: { select: { filterSet: true } } },
    }),
  ]);
  const byAhu = new Map<string, { id: string; name: string; filterSet: string | null }[]>();
  for (const f of childRaw) {
    if (!f.parentId) continue;
    if (!byAhu.has(f.parentId)) byAhu.set(f.parentId, []);
    byAhu.get(f.parentId)!.push({ id: f.id, name: f.name, filterSet: f.filterDetails?.filterSet ?? null });
  }
  const out = new Map<string, CountedAhu>();
  for (const a of ahus) out.set(a.id, countedAhuFrom(a, byAhu.get(a.id) ?? []));
  return out;
}

/**
 * One AHU's counted filters from rows already loaded: its filter-set mode
 * (customAttributes.pmFilterSetMode, default BOTH) applied to its counted child
 * filters (COUNTED_FILTER_WHERE). The ONE place the mode is applied for
 * loadCountedFilters and for a caller that hands settlePmVisits its own rows.
 * DISABLED keeps every filter; callers skip a DISABLED AHU themselves.
 */
export function countedAhuFrom(
  ahu: { id: string; name: string; customAttributes: unknown },
  children: ReadonlyArray<{ id: string; name: string; filterSet: string | null }>,
): CountedAhu {
  const attrs = (ahu.customAttributes as any) ?? {};
  const mode: CountedAhu['mode'] =
    attrs.pmFilterSetMode === 'SET_A' || attrs.pmFilterSetMode === 'SET_B' || attrs.pmFilterSetMode === 'DISABLED'
      ? attrs.pmFilterSetMode
      : 'BOTH';
  let filters = children;
  if (mode === 'SET_A') filters = filters.filter((f) => f.filterSet === 'SET_A');
  else if (mode === 'SET_B') filters = filters.filter((f) => f.filterSet === 'SET_B');
  return { ahuId: ahu.id, ahuName: ahu.name, mode, filters: filters.map((f) => ({ id: f.id, name: f.name })) };
}

export interface PmVisitMember {
  /** The filter in this place today. */
  id: string;
  name: string;
  /** Its PM cleaning for this visit (the earliest since the window opened, on it or a filter it replaced), or null. */
  doneAt: Date | null;
  /** This filter, then the filters it replaced (newest first). */
  lineage: string[];
}

export interface PmVisitProgress {
  ahu: CountedAhu;
  /** The visit's filters (operator rule 2026-10-26): frozen once it is complete. */
  members: PmVisitMember[];
  /** When the visit was complete; null while it is not. */
  completedAt: Date | null;
}

/**
 * Rows a caller of settlePmVisits already holds, handed over so they are not
 * read twice (F-01, 2026-11-17: My Tasks re-read the AHUs, filters and cycles it
 * had just loaded, which doubled the cost of `/api/pm-schedules/due` and cut the
 * 100-user capacity). They change where the rows come from, never the rule.
 */
export interface PmVisitPreload {
  /** loadCountedFilters' answer for the entries' AHUs, built with countedAhuFrom. */
  counted: Map<string, CountedAhu>;
  /** id / parentId / createdAt / approvedAt of the counted filters (a missing one is read; none given = all read). */
  filterRows?: SlotFilter[];
  /**
   * Cycles of the filters in `cycleFilterIds`: at least every one that completed
   * on or after the earliest window opening among the entries. Any status and any
   * reason; settlePmVisits keeps the PM completions itself.
   */
  cycles?: ReadonlyArray<{ filterId: string; status: string; cleaningReasonKey: string; completedAt: Date | null }>;
  /** The filters whose cycles `cycles` holds in full for that period. Any other filter (a replaced one) is read. */
  cycleFilterIds?: Iterable<string>;
}

/**
 * THE PM "done" rule (2026-10-26) — My Tasks, the missed-PM gate (and so the
 * tablet's cache of it) and the deviation sweep all read it.
 *
 * A visit covers the AHU's counted filters (loadCountedFilters: approved, live,
 * the AHU's filter-set mode), kept in step with the AHU like a replacement row
 * (assets/filter-slots.ts): a filter added later joins a visit that is not done
 * and whose window has not closed; a retired one leaves it; a replacement takes
 * the old filter's place, so the old filter's PM cleaning still counts for that
 * place. A visit is done when every member has a PM cleaning since its window
 * opened (a closed window takes a late one), and a done visit is frozen: a
 * filter added afterwards does not reopen it. Before this a filter added to an
 * AHU turned every finished visit back into "pending" or "overdue", and an
 * overdue visit demanded filters fitted after its window closed.
 *
 * `pmReasonKeys`: resolvePmReasonKeys() (null = any reason counts).
 * `preload`: optional rows the caller already holds (PmVisitPreload).
 */
export async function settlePmVisits(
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

  // The counted filters' own rows: handed over, or read (all of them without a preload).
  const wanted = new Set(filterIds);
  let rows: SlotFilter[] = (preload?.filterRows ?? []).filter((r) => wanted.has(r.id));
  const have = new Set(rows.map((r) => r.id));
  const unreadRows = filterIds.filter((id) => !have.has(id));
  if (unreadRows.length) {
    rows = rows.concat(await prisma.assetInstance.findMany({
      where: { id: { in: unreadRows } },
      select: { id: true, parentId: true, createdAt: true, approvedAt: true, inServiceSince: true },
    }));
  }
  const slots = await loadFilterSlots(rows, since);

  // PM completions on every filter of every slot's lineage: the handed-over
  // cycles cover the current filters (all of them since the earliest window
  // opened), the rest are read.
  //
  // 2026-12-02 (F-11): the read is bounded by VISITS, not by history. It used to
  // fetch every PM completion of the AHU's filters since the earliest window, and
  // the missed-PM gate passes every closed visit since the AHU's first one, so
  // each start read the AHU's whole PM history (≈3.4k rows per AHU per year,
  // growing for ever; the tablet's pending map did it for every AHU). The rule
  // below only ever uses, per filter and visit, the EARLIEST PM completion at or
  // after the window opened (`doneAt`; an open window takes it only when it is
  // before the window closes, and when the earliest is not, no completion is).
  // So exactly that one row is USED per (lineage filter, visit opening) pair —
  // the same `doneAt` for every visit, open or closed, whatever the history
  // holds. HOW it is read changed on 2026-12-03 (I-5, readFirstPmCompletions):
  // one descent per pair cost 39,221 probes / 650-820 ms for the pending map, so
  // with PM reasons each filter's PM completions since its earliest probed
  // opening are read once (~12 rows a filter a year, growing with the PM history
  // the probes reach) INDEX-ONLY from the partial cleaning_cycles_pm_completion_idx,
  // and the earliest per pair is picked in code. That is the shape F-11 moved away
  // from, made cheap by that index: do not put it back to per-pair probes, and do
  // not drop the index (without it the same read took 5.5 s). Deciding "already done" in SQL instead was rejected: done is not
  // monotonic (a visit whose filters all leave, a cycle edited in Filter Data
  // Management, a changed PM reason can undo it), so it would be a second copy
  // of this rule.
  const isPmCompletion = (c: { status: string; cleaningReasonKey: string; completedAt: Date | null }) =>
    c.status === 'COMPLETED' && c.completedAt != null && c.completedAt >= since
    && (!pmReasonKeys || pmReasonKeys.has(c.cleaningReasonKey));
  const held = new Set(preload?.cycleFilterIds ?? []);
  const probes = new Map<string, { filterId: string; opensAt: Date }>();
  for (const e of entries) {
    const ahu = counted.get(e.ahuId);
    if (!ahu) continue;
    const { opensAt } = pmWindowBounds(e);
    for (const f of ahu.filters) {
      for (const id of slots.get(f.id)?.lineage ?? [f.id]) {
        if (!held.has(id)) probes.set(`${id}|${opensAt.getTime()}`, { filterId: id, opensAt });
      }
    }
  }
  const cycles: Array<{ filterId: string; completedAt: Date | null }> = [
    ...(preload?.cycles ?? []).filter((c) => held.has(c.filterId) && isPmCompletion(c)),
    ...await readFirstPmCompletions([...probes.values()], pmReasonKeys),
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
    // An open window takes cleanings inside it; a closed one also a late one.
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

/**
 * For each (filter, window opening) probe: the earliest PM completion of that
 * filter at or after the opening — a COMPLETED cycle, with a PM reason unless
 * `pmReasonKeys` is null (any reason counts). A probe with none returns no row.
 * settlePmVisits' bounded read (2026-12-02, F-11).
 *
 * With PM reason(s) configured (indexing review I-5, 2026-12-03): ONE index range
 * per FILTER, not one descent per probe. The pending map probes every visit of the
 * year for every filter (39,221 probes on the one-year copy, 650-820 ms, ~18 µs
 * each). Instead each filter's PM completions since its EARLIEST probed opening are
 * read once from the partial index cleaning_cycles_pm_completion_idx
 * (filter_id, cleaning_reason_key, completed_at) WHERE status = 'COMPLETED'
 * (migration 20261203200000; 36 k rows / 24 ms for every filter of a year,
 * index-only), and each probe takes the first one at/after its opening (binary
 * search). Same row per probe as the LATERAL below: the same predicate, the earliest
 * match. Locked by e2e/pm-read-equivalence.test.ts.
 *
 * With NO PM reason (any completed cleaning counts, the legacy fallback) a batch
 * read would return every cleaning (~186 a filter a year), so that case keeps the
 * per-probe LATERAL `ORDER BY completed_at LIMIT 1`, served by cleaning_cycles
 * (filter_id, status, completed_at) (migration 20261202090000).
 */
export async function readFirstPmCompletions(
  probes: ReadonlyArray<{ filterId: string; opensAt: Date }>,
  pmReasonKeys: Set<string> | null,
): Promise<Array<{ filterId: string; completedAt: Date }>> {
  if (probes.length === 0) return [];
  if (pmReasonKeys) return readFirstPmCompletionsByFilter(probes, pmReasonKeys);
  return readFirstCompletionsPerProbe(probes);
}

/** First completion at/after each probe's opening, from one read per filter (PM reasons configured). */
async function readFirstPmCompletionsByFilter(
  probes: ReadonlyArray<{ filterId: string; opensAt: Date }>,
  pmReasonKeys: Set<string>,
): Promise<Array<{ filterId: string; completedAt: Date }>> {
  if (pmReasonKeys.size === 0) return []; // no reason can match (as `= ANY('{}')` matched nothing)
  const earliest = new Map<string, Date>();
  for (const p of probes) {
    const seen = earliest.get(p.filterId);
    if (!seen || p.opensAt < seen) earliest.set(p.filterId, p.opensAt);
  }
  const ids = [...earliest.keys()];
  const opens = ids.map((id) => earliest.get(id)!.toISOString());
  const rows = await prisma.$queryRaw<Array<{ filter_id: string; completed_at: Date }>>`
    SELECT cc.filter_id::text AS filter_id, cc.completed_at
    FROM unnest(${ids}::uuid[], ${opens}::timestamptz[]) AS p(filter_id, opens_at)
    JOIN cleaning_cycles cc
      ON cc.filter_id = p.filter_id
     AND cc.status = 'COMPLETED'
     AND cc.cleaning_reason_key = ANY(${[...pmReasonKeys]}::text[])
     AND cc.completed_at >= p.opens_at`;
  const byFilter = new Map<string, number[]>();
  for (const r of rows) {
    const list = byFilter.get(r.filter_id) ?? [];
    list.push(r.completed_at.getTime());
    byFilter.set(r.filter_id, list);
  }
  for (const list of byFilter.values()) list.sort((a, b) => a - b);
  const out: Array<{ filterId: string; completedAt: Date }> = [];
  for (const p of probes) {
    const list = byFilter.get(p.filterId);
    if (!list) continue;
    const t = p.opensAt.getTime();
    let lo = 0;
    let hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] < t) lo = mid + 1; else hi = mid; }
    if (lo < list.length) out.push({ filterId: p.filterId, completedAt: new Date(list[lo]) });
  }
  return out;
}

/** First completion (any reason) at/after each probe's opening, one LATERAL descent per probe. */
async function readFirstCompletionsPerProbe(
  probes: ReadonlyArray<{ filterId: string; opensAt: Date }>,
): Promise<Array<{ filterId: string; completedAt: Date }>> {
  const ids = probes.map((p) => p.filterId);
  const opens = probes.map((p) => p.opensAt.toISOString());
  const rows = await prisma.$queryRaw<Array<{ filter_id: string; completed_at: Date }>>`
    SELECT p.filter_id::text AS filter_id, c.completed_at
    FROM unnest(${ids}::uuid[], ${opens}::timestamptz[]) AS p(filter_id, opens_at)
    CROSS JOIN LATERAL (
      SELECT cc.completed_at
      FROM cleaning_cycles cc
      WHERE cc.filter_id = p.filter_id
        AND cc.status = 'COMPLETED'
        AND cc.completed_at >= p.opens_at
      ORDER BY cc.completed_at ASC
      LIMIT 1
    ) c`;
  return rows.map((r) => ({ filterId: r.filter_id, completedAt: r.completed_at }));
}

/**
 * Resolve the configured PM cleaning-reason key(s) from
 * `system_config['filter-cleaning-reasons']`: any ACTIVE reason whose key or name
 * is "PM" (case-insensitive).
 *
 * Returns `null` when no PM reason is configured — there is then nothing that
 * distinguishes a scheduled PM from any other cleaning, so callers fall back to
 * the legacy "any completed cleaning counts" predicate rather than leaving every
 * PM task and deviation stuck forever. A non-null Set means "only a cleaning
 * performed with one of THESE reasons satisfies a scheduled PM".
 *
 * Single source of truth for both consumers — My Tasks (`pm-due-tasks.ts`) and
 * the overdue-deviation sweep (`pm-deviations.ts`). The two MUST agree: they
 * describe the same fact (did the scheduled PM happen?) on two surfaces, and
 * when they disagree the deviation record and the operator's task list tell an
 * inspector different stories. The sweep previously omitted this filter, so any
 * unrelated cleaning silently suppressed/closed an overdue-PM deviation.
 */
export async function resolvePmReasonKeys(): Promise<Set<string> | null> {
  const cfg = await prisma.systemConfig.findUnique({ where: { configKey: 'filter-cleaning-reasons' } });
  const raw = cfg?.configValue as any;
  const list: any[] = Array.isArray(raw) ? raw : (Array.isArray(raw?.value) ? raw.value : []);
  const keys = new Set<string>(
    list
      .filter((r: any) => r && r.isActive !== false && (
        (typeof r.key === 'string' && r.key.toUpperCase() === 'PM') ||
        (typeof r.name === 'string' && r.name.toUpperCase() === 'PM')
      ))
      .map((r: any) => r.key),
  );
  return keys.size > 0 ? keys : null;
}

/**
 * Each visit's status by the rule My Tasks uses (settlePmVisits + pmVisitStatus),
 * for a page that lists visits: the AHU's PM Schedule page and the Super Admin's
 * PM Entries. No answer (the page then goes by the window alone) for a visit that
 * is not in force, and for an AHU with no PM tasks (not live, or its filter set
 * DISABLED).
 */
export async function pmVisitStatuses(entries: Array<{
  id: string; ahuId: string; windowStart: Date; windowEnd: Date;
  skippedAt: Date | null; approvalStatus: string; pendingPlannedDate: Date | null;
}>): Promise<Map<string, PmVisitStatus>> {
  const out = new Map<string, PmVisitStatus>();
  const inForce = entries.filter(isPmEntryInForce);
  if (inForce.length === 0) return out;
  const now = new Date();
  const keys = await resolvePmReasonKeys();
  const visits = await settlePmVisits(inForce, keys, now);
  const memberIds = [...new Set([...visits.values()].flatMap((v) => v.members.map((m) => m.id)))];
  const running = memberIds.length === 0 ? [] : await prisma.cleaningCycle.findMany({
    where: { filterId: { in: memberIds }, status: 'IN_PROGRESS' },
    select: { filterId: true, status: true, cleaningReasonKey: true, startedAt: true },
  });
  for (const e of inForce) {
    const visit = visits.get(e.id);
    if (!visit || visit.ahu.mode === 'DISABLED') continue;
    out.set(e.id, pmVisitStatus({
      writtenOff: !!e.skippedAt,
      phase: pmWindowPhase(e, now),
      total: visit.members.length,
      cleaned: visit.members.filter((m) => m.doneAt).length,
      inProgress: visit.members.filter((m) => !m.doneAt
        && running.some((c) => c.filterId === m.id && isPmCycleRunningFor(c, e, keys, now))).length,
    }));
  }
  return out;
}
