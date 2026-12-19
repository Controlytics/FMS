/**
 * Filter Operations Service — Core operations: cycle management, stage advancement, bypass.
 */
import { hidesStepPerformer, withoutPerformer, HIDDEN_TERMINATOR_EVENT } from './hidden-terminator.js';
import type { RequestContext } from '../../types/context.js';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { findInChunks } from '../../lib/in-chunks.js';
import { loadLateEntryMinutes } from '../../lib/late-entry.js';
import { createCountCache } from '../../lib/count-cache.js';
import { cappedCount, cappedTotalPages } from '../../lib/capped-count.js';
import { assertAnswerWithinCap } from './page-row-cap.js';
import { FilterEventType } from '@prisma/client';
import { enumValuesContaining } from '../../lib/enum-search.js';
import { auditLog } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { requireRemark } from '../../lib/remarks.js';
import { assertAhusNotRunning, assertAhuNotRunningTx } from '../ahu-state/ahu-running-gate.js';
import { supersedeOrphanedApprovalsTx } from '../stage-approvals/supersede.js';
import { reconcileFcrForAhus } from '../fcr/fcr-cycle-hooks.js';
import { assertFilterOperable } from '../assets/filter-workflow.js';
import { computeChecksum } from './helpers.js';
import { manualRecordKinds } from './manual-record.js';
import {
  getFilter,
  filterInstanceWhere,
  getFilterHomeBlock,
  validateBlockChange,
  getProfilePipeline,
  getCleaningReasons,
} from './filter-resolver.js';
import { getProfileOrderedStages, getFilterStageRules } from './stage-rules.js';
import { terminateCycleImpl } from './cycle-write/terminate-cycle.js';
import { bypassImpl } from './cycle-write/bypass.js';
import { submitChecklistImpl } from './cycle-write/submit-checklist.js';
import { advanceImpl } from './cycle-write/advance.js';
import { advanceWithChecklistImpl } from './cycle-write/advance-with-checklist.js';
import { startCycleImpl } from './cycle-write/start-cycle.js';
import { getCurrentStateImpl, getBatchStatesImpl } from './current-state.js';
import type { BatchReadCache } from './batch-cache.js';
import { bulkOperate, type BulkOpItem } from './cycle-write/bulk-operate.js';

// Note: the legacy local `assertTapeVersionFresh` was removed in Phase 8.5
// Commit 4. All four write methods now go through the shared
// `executor.assertTapeVersionFresh(ctx, submitted)` guard. The legacy local
// `computeChecksum`, `prettyStageLabel`, `collectChecklistsAfterStage`, and
// `resolveChecklistQuestions` helpers (plus the small per-cycle helpers
// `getFilter` / `getNextStageKeys` / `extractBlocks` / `resolveFilterProfile`)
// were extracted into ./helpers.ts and ./filter-resolver.ts. The 4 write
// methods + getCurrentState + getBatchStates were extracted into
// ./cycle-write/*.ts and ./current-state.ts. This file is now the
// orchestrator class — public surface preserved for routes + tests.

// P-3 (2026-10-22): the events and cycles lists count their rows on every page.
// Unscoped (the Filter Data Management console's whole-table tabs), that COUNT
// covers every row ever written — 6.2 M events at one year, 0.5-2.7 s warm and
// 18 s cold for a page that loads in milliseconds. A list scoped to one filter or
// cycle counts through an index and is cheap, so it is counted fresh every time.
const listCount = createCountCache(60_000);
const DASHBOARD_STATS_TTL_MS = 60_000;
let dashboardStatsSnapshot: { at: number; value: Promise<unknown> } | null = null;
// F-13 (2026-12-02): see computeDashboardStats.
const DASHBOARD_QUERY_CONCURRENCY = 3;
const DASHBOARD_ALL_TIME_TTL_MS = 10 * 60_000;
type DashboardAllTime = { reasonsRaw: any[]; avgDurRaw: any[] };
let dashboardAllTimeSnapshot: { at: number; value: Promise<DashboardAllTime> } | null = null;
const isUnscoped = (where: Record<string, unknown>) => !('filterId' in where) && !('cycleId' in where) && !('id' in where);

/**
 * Run thunks with at most `limit` in flight; results in the tasks' order. The
 * first failure rejects (the others still finish, as with Promise.all). The
 * dashboard aggregates' limiter (F-13, 2026-12-02); exported for its test.
 */
type LimitedResults<T extends readonly (() => Promise<unknown>)[]> = {
  -readonly [K in keyof T]: T[K] extends () => Promise<infer R> ? R : never;
};
export async function runLimited<T extends readonly (() => Promise<unknown>)[]>(tasks: T, limit: number): Promise<LimitedResults<T>> {
  const results: unknown[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), tasks.length) }, worker));
  return results as LimitedResults<T>;
}

export class FilterOperationsService {
  // Public surface preserved: routes call service.getFilterHomeBlock(),
  // service.validateBlockChange(), service.getCleaningReasons(). The
  // implementations live in ./filter-resolver.ts; class methods are thin
  // forwards.
  async getFilterHomeBlock(filterId: string) {
    return getFilterHomeBlock(filterId);
  }

  async validateBlockChange(filterId: string, cleaningAreaId: string | undefined, ctx: RequestContext) {
    return validateBlockChange(filterId, cleaningAreaId, ctx);
  }

  // NOTE: kept as a class method (rather than calling the free function from
  // ./filter-resolver.ts directly) because get-current-state.test.ts monkey-
  // patches it via `(service as any).getProfilePipeline = vi.fn(...)` to
  // verify the L2 cycle-pinned-profile invariant. Removing the indirection
  // would silently bypass the spy.
  protected async getProfilePipeline(profileId: string, requireActive: boolean = false) {
    return getProfilePipeline(profileId, requireActive);
  }

  /**
   * Batch: get current-state for all active filters in the user's org.
   * Returns { states: { [filterId]: stateObject } } for offline caching.
   */
  async getBatchStates(ctx: RequestContext, cleaningAreaId?: string, blockId?: string) {
    return getBatchStatesImpl(this, ctx, cleaningAreaId, blockId);
  }

  // `cache` (M39) is passed ONLY by getBatchStates, which shares one batch-scoped
  // read memo across its fan-out. Route handlers call this with 3 args and get the
  // unmemoised path, identical to pre-M39 behaviour.
  async getCurrentState(ctx: RequestContext, filterId: string, cleaningAreaId?: string, cache?: BatchReadCache) {
    return getCurrentStateImpl(this, ctx, filterId, cleaningAreaId, cache);
  }


  /** @param data - Validated by Fastify JSON schema before reaching this method */
  async submitChecklist(ctx: RequestContext, filterId: string, data: any) {
    return submitChecklistImpl(this, ctx, filterId, data);
  }

  /** @param data - Validated by Fastify JSON schema before reaching this method */
  async startCycle(ctx: RequestContext, filterId: string, data: any) {
    return startCycleImpl(this, ctx, filterId, data);
  }

  /** @param data - Validated by Fastify JSON schema before reaching this method */
  async advance(ctx: RequestContext, filterId: string, data: any) {
    return advanceImpl(this, ctx, filterId, data);
  }

  /**
   * Atomic advance + post-stage checklist in ONE transaction.
   *
   * The bare advance persists the transition before the operator can answer the
   * stage's mandatory checklist, leaving an orphaned §11 record when they close
   * the dialog. This op writes both or neither. See advance-with-checklist.ts.
   *
   * @param data - Validated by Fastify JSON schema before reaching this method
   */
  async advanceWithChecklist(ctx: RequestContext, filterId: string, data: any) {
    return advanceWithChecklistImpl(this, ctx, filterId, data);
  }

  /** @param data - Validated by Fastify JSON schema before reaching this method */
  async bypass(ctx: RequestContext, filterId: string, data: any) {
    return bypassImpl(this, ctx, filterId, data);
  }

  /**
   * Batch: dispatch a list of advance / start-and-advance / submit-checklist
   * ops, one per filter. Each item runs via its own single-op method (own
   * transaction, own audit row, all gates) — a failed item does not affect
   * the others (partial success).
   */
  async bulkOperate(ctx: RequestContext, items: BulkOpItem[]) {
    return bulkOperate(this, ctx, items);
  }

  /**
   * @param query - Validated by Fastify JSON schema before reaching this method
   * @param opts.rowCap - the most rows ONE answer may carry (F-05, 2026-12-02;
   *   page-row-cap.ts). Passed by the GET /api/filters/events route only.
   */
  async getEvents(ctx: RequestContext, query: any, opts: { rowCap?: number } = {}) {
    // Verify filterId belongs to user's org if provided
    if (query.filterId) {
      await getFilter(query.filterId, ctx);
    }

    const page = query.page ?? 1;
    const limit = (query.limit ?? 20) /* any limit, but one ANSWER of the route is capped by opts.rowCap (F-05, 2026-12-02) */;
    const where: any = {};
    if (query.filterId) where.filterId = query.filterId;
    // M89: an AHU has no events of its own; list the events of the filters under it.
    // An AHU with no filters must return nothing, not everything — hence the
    // explicit empty `in` rather than skipping the clause.
    if (query.ahuId && !query.filterId) {
      const kids = await prisma.assetInstance.findMany({ where: { parentId: query.ahuId, isActive: true }, select: { id: true } });
      where.filterId = { in: kids.map(k => k.id) };
    }
    if (query.cycleId) where.cycleId = query.cycleId;
    if (query.eventType) where.eventType = query.eventType;
    if (query.from || query.to) {
      where.performedAt = {};
      if (query.from) where.performedAt.gte = new Date(query.from);
      if (query.to) where.performedAt.lte = new Date(query.to);
    }
    // `search` (2026-12-02, F-21): from / to state contains it (any case), or an
    // event type whose NAME does (Prisma has no `contains` on an enum). The Filter
    // Data Management console searched one page of rows in the browser. Built
    // ABOVE the row cap so its count is narrowed too; AND-ed, never `where.OR`.
    const eventSearch = typeof query.search === 'string' ? query.search.trim() : '';
    if (eventSearch) {
      const types = enumValuesContaining(Object.values(FilterEventType), eventSearch);
      where.AND = [...(where.AND ?? []), {
        OR: [
          { fromState: { contains: eventSearch, mode: 'insensitive' } },
          { toState: { contains: eventSearch, mode: 'insensitive' } },
          ...(types.length ? [{ eventType: { in: types } }] : []),
        ],
      }];
    }

    // F-05 (2026-12-02): refused BEFORE the read is built, on the same filter.
    // orderBy on every bounded count: P-4 (2026-12-03), lib/capped-count.ts - without it Prisma orders the
    // counted subquery by the uuid `id` and Postgres can walk the primary key in random order.
    await assertAnswerWithinCap(opts.rowCap, page, limit, (skip, take) => prisma.filterEvent.count({ where, skip, take, orderBy: { performedAt: 'desc' } }));

    // "10,000+" (operator decision 2026-10-22): the total stops at LIST_TOTAL_CAP.
    const [data, counted] = await Promise.all([
      prisma.filterEvent.findMany({
        where, skip: (page - 1) * limit, take: limit,
        orderBy: { performedAt: 'desc' },
      }),
      cappedCount((take) => isUnscoped(where)
        ? listCount(['events', take, where], () => prisma.filterEvent.count({ where, take, orderBy: { performedAt: 'desc' } }))
        : prisma.filterEvent.count({ where, take, orderBy: { performedAt: 'desc' } })),
    ]);

    // #99: a Super Admin's "cycle terminated" step names no one for other roles (hidden-terminator.ts). Only those
    // steps' performers are looked up, and only for such a viewer.
    let rows: any[] = data;
    if (ctx.userRole !== 'SUPER_ADMIN') {
      const termIds = [...new Set(data.filter((e) => e.eventType === HIDDEN_TERMINATOR_EVENT && e.performedBy).map((e) => e.performedBy as string))];
      if (termIds.length) {
        const roles = new Map((await prisma.user.findMany({ where: { id: { in: termIds } }, select: { id: true, role: true } }))
          .map((u) => [u.id, u.role as string]));
        rows = data.map((e) => (e.performedBy && hidesStepPerformer(ctx.userRole, e.eventType, roles.get(e.performedBy)) ? withoutPerformer(e) : e));
      }
    }

    return { data: rows, ...counted, page, limit, totalPages: cappedTotalPages(counted, page, limit, data.length) };
  }

  /**
   * Manual status-change log for the "Manual Status Updates" tab on the
   * Cleaning Cycles page. Returns STATE_TRANSITION events that were recorded by
   * a manual "Edit Filter Status" action (cycleId IS NULL + attributes.manual =
   * true), enriched with filter + performer names. These are NOT cleaning
   * cycles — per the 21 CFR decision we never fabricate a cycle row — but they
   * carry the exact who/when/from→to so the change is visible alongside cycles.
   */
  async getManualStatusChanges(ctx: RequestContext, query: any) {
    if (query.filterId) {
      await getFilter(query.filterId, ctx);
    }
    const mIds: string[] | undefined = Array.isArray(query.ids) ? query.ids : undefined;
    const page = mIds ? 1 : (query.page ?? 1);
    const limit = mIds ? Math.max(mIds.length, 1) : (query.limit ?? 20) /* no page-size cap (operator decision 2026-09-04): callers get the size they ask for */;
    const where: any = {
      eventType: 'STATE_TRANSITION',
      cycleId: null,
      attributes: { path: ['manual'], equals: true },
    };
    if (mIds) where.id = { in: mIds };
    if (query.filterId) where.filterId = query.filterId;
    if (query.from || query.to) {
      where.performedAt = {};
      if (query.from) where.performedAt.gte = new Date(query.from);
      if (query.to) where.performedAt.lte = new Date(query.to);
    }

    const [data, total] = await Promise.all([
      prisma.filterEvent.findMany({ where, skip: (page - 1) * limit, take: limit, orderBy: { performedAt: 'desc' } }),
      prisma.filterEvent.count({ where }),
    ]);

    const filterIds = [...new Set(data.map((e) => e.filterId))];
    const performerIds = [...new Set(data.map((e) => e.performedBy).filter(Boolean))] as string[];
    const [filters, performers] = await Promise.all([
      filterIds.length ? prisma.assetInstance.findMany({ where: { id: { in: filterIds } }, select: { id: true, name: true } }) : [],
      performerIds.length ? prisma.user.findMany({ where: { id: { in: performerIds } }, select: { id: true, username: true, fullName: true } }) : [],
    ]);
    const fmap = new Map(filters.map((f) => [f.id, f.name]));
    const umap = new Map(performers.map((u) => [u.id, { fullName: u.fullName || u.username, username: u.username }]));

    // 2026-06-10: the cleaning-record view renders manual updates as cycle-style
    // rows, so attach each filter's profile stage order. The client uses it to
    // show "Skipped" for stages the manual from->to jump bypassed (same as a
    // real cycle). Resolved once per unique filter.
    const stagesByFilter = new Map<string, string[]>();
    await Promise.all(filterIds.map(async (fid) => {
      try { const r = await getFilterStageRules(fid); stagesByFilter.set(fid, r.orderedStages ?? []); }
      catch { stagesByFilter.set(fid, []); }
    }));

    const enriched = data.map((e) => {
      const u = e.performedBy ? umap.get(e.performedBy) : null;
      return {
        ...e,
        filterName: fmap.get(e.filterId) ?? null,
        // Show the user ID (login/employee username) as the performer, not the
        // full name (per 2026-06-10 request — username is the unique identifier
        // of record). performedByUsername kept for back-compat consumers.
        performedByName: u?.username ?? null,
        performedByUsername: u?.username ?? null,
        profileStages: stagesByFilter.get(e.filterId) ?? [],
      };
    });
    return { data: enriched, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  /**
   * Unified Filter Cleaning Record: cleaning cycles + manual status updates in a
   * single date-sorted, paginated list (each row tagged `_kind: 'cycle' | 'manual'`).
   * A status/reason filter applies only to cycles (manual edits have neither), so
   * the result is cycles-only in that case. Reuses getCycles / getManualStatusChanges
   * (via their `ids` mode) for enrichment of just the current page.
   */
  /**
   * Resolve the cleaning-record hierarchy/search filters into a set of FILTER
   * asset ids. Returns null when no scope filter is active (caller does not
   * constrain by filterId). Returns [] when a scope is active but matches no
   * filters (caller should short-circuit to an empty result).
   *
   * - block/area/ahu: the most-specific selected node, expanded to ALL of its
   *   descendant FILTER instances via a recursive walk (handles 2- or 3-level
   *   hierarchies — Block→Area→AHU→Filter or Block→AHU→Filter). Not restricted to
   *   active filters, so historical cycles of retired filters still appear.
   * - search: filter name contains (case-insensitive). Intersected with the
   *   hierarchy set when both are present.
   */
  async resolveScopeFilterIds(query: any): Promise<string[] | null> {
    const node: string | null = query.ahuId || query.areaId || query.blockId || null;
    const search = typeof query.search === 'string' ? query.search.trim() : '';
    if (!node && !search) return null;

    let scopeIds: string[] | null = null;
    if (node) {
      const rows = await prisma.$queryRaw<{ id: string }[]>`
        WITH RECURSIVE descendants AS (
          SELECT id, parent_id, template_id FROM asset_instances WHERE parent_id = ${node}::uuid
          UNION ALL
          SELECT ai.id, ai.parent_id, ai.template_id FROM asset_instances ai
          JOIN descendants d ON ai.parent_id = d.id
        )
        SELECT d.id::text AS id FROM descendants d
        JOIN asset_templates t ON t.id = d.template_id
        WHERE t.template_kind = 'FILTER'`;
      scopeIds = rows.map((r) => r.id);
    }
    if (search) {
      const like = `%${search}%`;
      const rows = await prisma.$queryRaw<{ id: string }[]>`
        SELECT ai.id::text AS id FROM asset_instances ai
        JOIN asset_templates t ON t.id = ai.template_id
        WHERE t.template_kind = 'FILTER' AND ai.name ILIKE ${like}`;
      const nameIds = rows.map((r) => r.id);
      scopeIds = scopeIds === null ? nameIds : scopeIds.filter((id) => nameIds.includes(id));
    }
    return scopeIds ?? [];
  }

  async getCleaningRecord(ctx: RequestContext, query: any) {
    if (query.filterId) await getFilter(query.filterId, ctx);
    const page = query.page ?? 1;
    const limit = (query.limit ?? 20) /* no page-size cap (operator decision 2026-09-04): callers get the size they ask for */;
    const fromD = query.from ? new Date(query.from) : null;
    const toD = query.to ? new Date(query.to) : null;

    // Hierarchy/search scope → set of descendant FILTER ids (null = no scope).
    // Folds block/area/ahu + name search into ONE filterId constraint applied to
    // BOTH cycles and manual rows. A single `filterId` (specific-filter dropdown) wins.
    const scopeFilterIds = await this.resolveScopeFilterIds(query);
    if (scopeFilterIds !== null && scopeFilterIds.length === 0) {
      return { data: [], total: 0, page, limit, totalPages: 0 };
    }
    const filterIdConstraint: any = query.filterId
      ? query.filterId
      : (scopeFilterIds !== null ? { in: scopeFilterIds } : undefined);

    if (query.status || query.cleaningReasonKey) {
      // Hierarchy scope (block/area/ahu) is already folded into scopeFilterIds,
      // applied below as the filterIds constraint — getCycles filters on filterId.
      // includeEvents: the cleaning-record table renders per-stage timestamps
      // from each cycle's events (getStageInfo). The "All" path already requests
      // events (line ~287); this status/reason-filtered branch must too, or every
      // stage cell falls through to "Pending" even for COMPLETED cycles.
      const r = await this.getCycles(ctx, { ...query, filterIds: scopeFilterIds ?? undefined, includeEvents: 'true' });
      return { ...r, data: r.data.map((c: any) => ({ ...c, _kind: 'cycle' })) };
    }

    const cycleWhere: any = {};
    if (filterIdConstraint) cycleWhere.filterId = filterIdConstraint;
    if (fromD || toD) { cycleWhere.startedAt = {}; if (fromD) cycleWhere.startedAt.gte = fromD; if (toD) cycleWhere.startedAt.lte = toD; }

    const manualWhere: any = { eventType: 'STATE_TRANSITION', cycleId: null, attributes: { path: ['manual'], equals: true } };
    if (filterIdConstraint) manualWhere.filterId = filterIdConstraint;
    if (fromD || toD) { manualWhere.performedAt = {}; if (fromD) manualWhere.performedAt.gte = fromD; if (toD) manualWhere.performedAt.lte = toD; }

    // The first page*limit rows of the date-merged list can only come from the
    // first page*limit rows of EACH list, so fetch just that many of each and
    // count the totals separately. It used to load every cycle id + every manual
    // change and sort them in Node to show 25 rows: 3.7 s per page at 566k
    // cycles (2026-10-17 load test). Same rows, same order (stable sort, cycles
    // before manual on equal dates, exactly as before).
    const take = page * limit;
    const [cyclesLite, manualLite, cycleTotal, manualTotal] = await Promise.all([
      prisma.cleaningCycle.findMany({ where: cycleWhere, select: { id: true, startedAt: true }, orderBy: { startedAt: 'desc' }, take }),
      prisma.filterEvent.findMany({ where: manualWhere, select: { id: true, performedAt: true }, orderBy: { performedAt: 'desc' }, take }),
      prisma.cleaningCycle.count({ where: cycleWhere }),
      prisma.filterEvent.count({ where: manualWhere }),
    ]);
    const merged = [
      ...cyclesLite.map((c) => ({ id: c.id, kind: 'cycle' as const, date: c.startedAt ? new Date(c.startedAt).getTime() : 0 })),
      ...manualLite.map((m) => ({ id: m.id, kind: 'manual' as const, date: m.performedAt ? new Date(m.performedAt).getTime() : 0 })),
    ].sort((a, b) => b.date - a.date);

    const total = cycleTotal + manualTotal;
    const pageSlice = merged.slice((page - 1) * limit, page * limit);
    const cycleIds = pageSlice.filter((r) => r.kind === 'cycle').map((r) => r.id);
    const manualIds = pageSlice.filter((r) => r.kind === 'manual').map((r) => r.id);

    const [cyclesRes, manualRes] = await Promise.all([
      cycleIds.length ? this.getCycles(ctx, { ids: cycleIds, includeEvents: 'true' }) : Promise.resolve({ data: [] as any[] }),
      manualIds.length ? this.getManualStatusChanges(ctx, { ids: manualIds }) : Promise.resolve({ data: [] as any[] }),
    ]);
    const cycleById = new Map((cyclesRes.data as any[]).map((c) => [c.id, c]));
    const manualById = new Map((manualRes.data as any[]).map((m) => [m.id, m]));

    const data = pageSlice
      .map((r) => {
        const row = r.kind === 'cycle' ? cycleById.get(r.id) : manualById.get(r.id);
        return row ? { ...row, _kind: r.kind } : null;
      })
      .filter(Boolean);

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  /**
   * P-6 (2026-10-22): 21 whole-table aggregates (4.6–6.0 s at one year, all
   * competing for the 9-connection pool), asked for by every dashboard. The
   * answer has no per-user part, so one snapshot serves everyone for 60 s; the
   * promise is shared, so concurrent first requests run the aggregates once. The
   * numbers may lag a write by up to 60 s. A failed computation is not kept.
   */
  async getDashboardStats(ctx: RequestContext) {
    const hit = dashboardStatsSnapshot;
    if (hit && Date.now() - hit.at < DASHBOARD_STATS_TTL_MS) return hit.value;
    const value = this.computeDashboardStats(ctx);
    const entry = { at: Date.now(), value };
    dashboardStatsSnapshot = entry;
    value.catch(() => { if (dashboardStatsSnapshot === entry) dashboardStatsSnapshot = null; });
    return value;
  }

  /**
   * The two ALL-TIME aggregates (top cleaning reasons, average completed-cycle
   * duration): a full scan of cleaning_cycles each (629 ms / 889 ms at one year,
   * D2), for numbers a day's cleanings barely move. Their own single-flight
   * snapshot, kept DASHBOARD_ALL_TIME_TTL_MS (10 min): still all-time, they may
   * lag a write by up to 10 minutes, the rest of the dashboard by 60 s (F-13,
   * 2026-12-02). Run one after the other in ONE limiter slot. A failed
   * computation is not kept.
   */
  private dashboardAllTime(): Promise<DashboardAllTime> {
    const hit = dashboardAllTimeSnapshot;
    if (hit && Date.now() - hit.at < DASHBOARD_ALL_TIME_TTL_MS) return hit.value;
    const value = (async (): Promise<DashboardAllTime> => {
      const reasonsRaw = await prisma.$queryRawUnsafe<any[]>(`
          SELECT cleaning_reason_label as label, COUNT(*)::int as count
          FROM cleaning_cycles
          WHERE COALESCE(cleaning_reason_label, '') <> ''
          GROUP BY cleaning_reason_label ORDER BY count DESC LIMIT 8
        `);
      const avgDurRaw = await prisma.$queryRawUnsafe<any[]>(`
          SELECT COALESCE(AVG(EXTRACT(EPOCH FROM (completed_at - started_at)) / 3600.0), 0)::float as hours
          FROM cleaning_cycles
          WHERE status = 'COMPLETED' AND completed_at IS NOT NULL AND started_at IS NOT NULL
        `);
      return { reasonsRaw, avgDurRaw };
    })();
    const entry = { at: Date.now(), value };
    dashboardAllTimeSnapshot = entry;
    value.catch(() => { if (dashboardAllTimeSnapshot === entry) dashboardAllTimeSnapshot = null; });
    return value;
  }

  private async computeDashboardStats(_ctx: RequestContext) {
    // F-13 (2026-12-02): at most DASHBOARD_QUERY_CONCURRENCY (3) of these run at
    // once. All 15 together (Promise.all, H20 2026-05-20) held most of the
    // 9-connection pool for 1.0-1.9 s at one year on every refresh, while tablets
    // and pages queued behind them. A refresh now takes a little longer and
    // leaves six connections to everyone else. The answers are unchanged.
    const thirtyDaysAgo = new Date(); thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const twelveMonthsAgo = new Date(); twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);
    // Local midnight. It was UTC midnight (05:30 in India), so cycles completed
    // between 00:00 and 05:30 were left out of "completed today" (2026-10-24).
    const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);

    const [
      stageCountsRaw, statusCountsRaw, dailyRaw, monthlyRaw, totalFilters, activeCycles, completedToday,
      // 2026-06-11: extra filter analytics for the dashboard.
      filterSetRaw, filterStatusRaw, allTime, deviations30, completed30, typeRaw, micronRaw,
    ] = await runLimited([
        () => prisma.filterDetails.groupBy({
          by: ['currentLifecycleState'],
          where: { currentLifecycleState: { not: null }, assetInstance: { isActive: true } },
          _count: true,
        }),
        () => prisma.cleaningCycle.groupBy({ by: ['status'], _count: true }),
        () => prisma.$queryRawUnsafe<any[]>(`
          SELECT DATE(started_at) as day, COUNT(*)::int as count
          FROM cleaning_cycles
          WHERE started_at >= $1
          GROUP BY DATE(started_at) ORDER BY day
        `, thirtyDaysAgo),
        () => prisma.$queryRawUnsafe<any[]>(`
          SELECT TO_CHAR(started_at, 'YYYY-MM') as month, COUNT(*)::int as count
          FROM cleaning_cycles
          WHERE started_at >= $1
          GROUP BY TO_CHAR(started_at, 'YYYY-MM') ORDER BY month
        `, twelveMonthsAgo),
        () => prisma.assetInstance.count({
          where: { isActive: true, template: { templateKind: 'FILTER' } },
        }),
        () => prisma.cleaningCycle.count({ where: { status: 'IN_PROGRESS' } }),
        () => prisma.cleaningCycle.count({
          where: { status: 'COMPLETED', completedAt: { gte: startOfToday } },
        }),
        // Filters by Set (A / B / unset)
        () => prisma.filterDetails.groupBy({
          by: ['filterSet'], where: { assetInstance: { isActive: true } }, _count: true,
        }),
        // Filters by lifecycle status (Active / Retired / Replaced)
        () => prisma.assetInstance.groupBy({
          by: ['status'], where: { isActive: true, template: { templateKind: 'FILTER' } }, _count: true,
        }),
        // Top cleaning reasons + average completed-cycle duration (all-time; own snapshot)
        () => this.dashboardAllTime(),
        // Deviations (bypassed stages) in the last 30 days
        () => prisma.filterEvent.count({ where: { eventType: 'BYPASS_DEVIATION', performedAt: { gte: thirtyDaysAgo } } }),
        // Cycles completed in the last 30 days
        () => prisma.cleaningCycle.count({ where: { status: 'COMPLETED', completedAt: { gte: thirtyDaysAgo } } }),
        // Filters by Filter Type
        () => prisma.$queryRawUnsafe<any[]>(`
          SELECT ai.attributes->>'filterType' as label, COUNT(*)::int as count
          FROM asset_instances ai JOIN asset_templates at ON at.id = ai.template_id
          WHERE ai.is_active = true AND at.template_kind = 'FILTER' AND COALESCE(ai.attributes->>'filterType', '') <> ''
          GROUP BY 1 ORDER BY count DESC LIMIT 8
        `),
        // Filters by Micron Size
        () => prisma.$queryRawUnsafe<any[]>(`
          SELECT ai.attributes->>'micronSize' as label, COUNT(*)::int as count
          FROM asset_instances ai JOIN asset_templates at ON at.id = ai.template_id
          WHERE ai.is_active = true AND at.template_kind = 'FILTER' AND COALESCE(ai.attributes->>'micronSize', '') <> ''
          GROUP BY 1 ORDER BY count DESC LIMIT 8
        `),
      ] as const, DASHBOARD_QUERY_CONCURRENCY);
    const { reasonsRaw, avgDurRaw } = allTime;

    const stageCounts: Record<string, number> = {};
    for (const row of stageCountsRaw) {
      if (row.currentLifecycleState) stageCounts[row.currentLifecycleState] = row._count;
    }
    const statusCounts: Record<string, number> = {};
    for (const row of statusCountsRaw) statusCounts[row.status] = row._count;
    const dailyCycles = dailyRaw.map((r: any) => ({ day: r.day, count: r.count }));
    const monthlyCycles = monthlyRaw.map((r: any) => ({ month: r.month, count: r.count }));

    // New breakdowns
    const filterSetCounts: Record<string, number> = {};
    for (const row of filterSetRaw) filterSetCounts[row.filterSet ?? 'UNSET'] = (row as any)._count;
    const filterStatusCounts: Record<string, number> = {};
    for (const row of filterStatusRaw) filterStatusCounts[row.status ?? 'Unknown'] = (row as any)._count;
    const cleaningReasons = reasonsRaw.map((r: any) => ({ label: r.label, count: r.count }));
    const filterTypeCounts = typeRaw.map((r: any) => ({ label: r.label, count: r.count }));
    const micronCounts = micronRaw.map((r: any) => ({ label: r.label, count: r.count }));
    const avgCycleHours = Math.round(((avgDurRaw?.[0]?.hours ?? 0) as number) * 10) / 10;

    return {
      stageCounts, statusCounts, dailyCycles, monthlyCycles, totalFilters, activeCycles, completedToday,
      filterSetCounts, filterStatusCounts, cleaningReasons, filterTypeCounts, micronCounts,
      deviations30, completed30, avgCycleHours,
    };
  }

  /**
   * @param query - Validated by Fastify JSON schema before reaching this method
   * @param opts.rowCap - the most rows ONE answer may carry (F-05, 2026-12-02;
   *   page-row-cap.ts). Passed by the GET /api/filters/cycles route only: the
   *   cleaning record calls this with its own, uncapped, limit; `ids` mode is
   *   already one page of the caller's.
   */
  async getCycles(ctx: RequestContext, query: any, opts: { rowCap?: number } = {}) {
    // Verify filterId belongs to user's org if provided
    if (query.filterId) {
      await getFilter(query.filterId, ctx);
    }

    // `ids` fetch mode (used by getCleaningRecord): return exactly these cycle
    // rows, enriched, without pagination — caller has already paged the merged set.
    const ids: string[] | undefined = Array.isArray(query.ids) ? query.ids : undefined;
    const page = ids ? 1 : (query.page ?? 1);
    const limit = ids ? Math.max(ids.length, 1) : (query.limit ?? 20) /* any limit, but one ANSWER of the /cycles route is capped by opts.rowCap (F-05, 2026-12-02) */;
    const where: any = {};
    if (ids) where.id = { in: ids };
    if (query.filterId) where.filterId = query.filterId;
    else if (query.ahuId) {
      // The cycles of the AHU's filters — the same rule as the events list (M89):
      // an AHU with no filters lists nothing, never everything.
      const kids = await prisma.assetInstance.findMany({ where: { parentId: query.ahuId, isActive: true }, select: { id: true } });
      where.filterId = { in: kids.map(k => k.id) };
    }
    else if (Array.isArray(query.filterIds)) where.filterId = { in: query.filterIds };
    // Effective-status mapping: RETIRED/REPLACED are TERMINATED cycles carrying a
    // terminationReason of that value; plain TERMINATED excludes those (the pills
    // are separate). SQL NOT IN drops NULL rows, so OR-in the null/free-text
    // terminationReasons explicitly.
    if (query.status === 'RETIRED') { where.status = 'TERMINATED'; where.terminationReason = 'RETIRED'; }
    else if (query.status === 'REPLACED') { where.status = 'TERMINATED'; where.terminationReason = 'REPLACED'; }
    else if (query.status === 'TERMINATED') {
      where.status = 'TERMINATED';
      where.OR = [{ terminationReason: null }, { terminationReason: { notIn: ['RETIRED', 'REPLACED'] } }];
    }
    else if (query.status) { where.status = query.status; }
    if (query.cleaningReasonKey) where.cleaningReasonKey = query.cleaningReasonKey;
    if (query.from || query.to) {
      where.startedAt = {};
      if (query.from) where.startedAt.gte = new Date(query.from);
      if (query.to) where.startedAt.lte = new Date(query.to);
    }
    // `search` (2026-12-02, F-21): the cycle code contains it, or the filter's
    // name does (the same name -> filter-id lookup the cleaning record uses,
    // retired filters included). AND-ed: `where.OR` already holds the TERMINATED
    // mapping above. Built ABOVE the row cap so its count is narrowed too. Not in
    // `ids` mode, and not when the cleaning record passes `filterIds`: it has
    // resolved its own `search` into those ids already.
    const cycleSearch = typeof query.search === 'string' ? query.search.trim() : '';
    if (cycleSearch && !ids && !Array.isArray(query.filterIds)) {
      const nameIds = (await this.resolveScopeFilterIds({ search: cycleSearch })) ?? [];
      where.AND = [...(where.AND ?? []), {
        OR: [
          { cycleCode: { contains: cycleSearch, mode: 'insensitive' } },
          ...(nameIds.length ? [{ filterId: { in: nameIds } }] : []),
        ],
      }];
    }

    if (!ids) {
      // orderBy: P-4 (2026-12-03), lib/capped-count.ts - a bounded count must not walk the uuid primary key.
      await assertAnswerWithinCap(opts.rowCap, page, limit, (skip, take) => prisma.cleaningCycle.count({ where, skip, take, orderBy: { startedAt: 'desc' } }));
    }

    const includeEvents = query.includeEvents === 'true' || query.includeEvents === true;
    const eventsInclude: { include?: { events: { orderBy: { performedAt: 'asc' } } } } =
      includeEvents ? { include: { events: { orderBy: { performedAt: 'asc' } } } } : {};
    // Every id list below is as long as the page, and pages have no size cap, so
    // each goes through findInChunks: Postgres binds at most 32,767 values per
    // statement, and a ~32k-cycle page used to fail outright (D-DB-9, 2026-10-22).
    // `ids` mode is chunked too (its ids ARE the page), then put back in the
    // page order; its count is the rows found.
    const [data, total] = ids
      ? await (async () => {
          const rows = await findInChunks(ids, (chunk) => prisma.cleaningCycle.findMany({
            where: { ...where, id: { in: chunk } }, ...eventsInclude,
          }));
          rows.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
          return [rows, rows.length] as const;
        })()
      : await Promise.all([
          prisma.cleaningCycle.findMany({
            where, skip: (page - 1) * limit, take: limit,
            orderBy: { startedAt: 'desc' },
            ...eventsInclude,
          }),
          isUnscoped(where)
            ? listCount(['cycles', where], () => prisma.cleaningCycle.count({ where }))
            : prisma.cleaningCycle.count({ where }),
        ]);

    // Enrich with filter + cleaning area names in a single query
    const allAssetIds = [...new Set([
      ...data.map((c: any) => c.filterId),
      ...data.map((c: any) => c.cleaningAreaId).filter(Boolean) as string[],
    ])];

    // filterSet moved to FilterDetails (Step 6) — include + flatten via the helper.
    const allAssetsRaw = await findInChunks(allAssetIds, (chunk) => prisma.assetInstance.findMany({
      where: { id: { in: chunk } },
      select: { id: true, name: true, filterDetails: { select: { filterSet: true } } },
    }));
    const allAssets = allAssetsRaw.map(a => ({ id: a.id, name: a.name, filterSet: a.filterDetails?.filterSet ?? null }));
    const assetMap = new Map(allAssets.map(a => [a.id, a]));

    // Resolve two performers per cycle so the lifecycle report can name one
    // without the payload carrying every event:
    //
    //   terminal  — who CLOSED the cycle (CYCLE_COMPLETED / CYCLE_TERMINATED)
    //   lastStage — who performed its LAST STAGE (final STATE_TRANSITION)
    //
    // They are the same for 578 of 593 live COMPLETED cycles, because the
    // operator who advances into the final stage triggers the completion in the
    // same request. They diverge on the 14 MANUAL FORCE-COMPLETES, where an
    // admin closed the cycle from Edit Filter Status and the terminal performer
    // is that admin rather than the operator who did the work (2026-09-03
    // operator request: the report's "By" should name the latter).
    //
    // ONE row per cycle, the two latest performers picked in the database (P-5,
    // 2026-10-22). This used to be `cycle_id IN (<every id of the page>)` with
    // three event types, returning every stage event of every cycle. The planner
    // estimates ~63 events per cycle id, so a long IN list made it scan the whole
    // (filter_id, cycle_id, event_type) index or all 6.2 M filter_events: the
    // equipment-groups page's 2,928 in-progress cycles took 16 s, 5,000 recent
    // cycles 22-35 s. Driven from the id array instead, each cycle is two index
    // probes on filter_events_cycle_id_idx (0.3 s and 0.6 s on the same data) —
    // and the whole page is ONE bind parameter, so no bind limit (D-DB-9) either.
    const cycleIds = data.map((c: any) => c.id);
    // #99: the terminal step's TYPE comes from the same LIMIT 1 probe (a LATERAL, still one probe per cycle), so a
    // Super Admin's "terminated" step can be told from a "completed" one without a third subquery.
    const performerRows = cycleIds.length === 0 ? [] : await prisma.$queryRaw<Array<{ cycle_id: string; last_stage_by: string | null; terminal_by: string | null; terminal_type: string | null }>>`
      SELECT c.id::text AS cycle_id,
        (SELECT fe.performed_by::text FROM filter_events fe
          WHERE fe.cycle_id = c.id AND fe.event_type = 'STATE_TRANSITION'
          ORDER BY fe.performed_at DESC, fe.created_at DESC LIMIT 1) AS last_stage_by,
        t.performed_by::text AS terminal_by,
        t.event_type::text AS terminal_type
      FROM unnest(${cycleIds}::uuid[]) AS c(id)
      LEFT JOIN LATERAL (SELECT fe.performed_by, fe.event_type FROM filter_events fe
          WHERE fe.cycle_id = c.id AND fe.event_type IN ('CYCLE_COMPLETED', 'CYCLE_TERMINATED')
          ORDER BY fe.performed_at DESC, fe.created_at DESC LIMIT 1) t ON true`;
    const terminalPerformerByCycle = new Map<string, string>();
    const terminalTypeByCycle = new Map<string, string>();
    const lastStagePerformerByCycle = new Map<string, string>();
    for (const r of performerRows) {
      if (r.last_stage_by) lastStagePerformerByCycle.set(r.cycle_id, r.last_stage_by);
      if (r.terminal_by) terminalPerformerByCycle.set(r.cycle_id, r.terminal_by);
      if (r.terminal_type) terminalTypeByCycle.set(r.cycle_id, r.terminal_type);
    }
    // LOG-11 (2026-12-14): "Entered late" per cycle (lib/late-entry.ts).
    const lateByCycle = await loadLateEntryMinutes(cycleIds);

    // Resolve performedBy UUIDs to user display names (event performers when
    // includeEvents, plus every cycle's terminal-event performer).
    const allPerformerIds = [...new Set([
      ...data.flatMap((c: any) => (c.events ?? []).map((e: any) => e.performedBy).filter(Boolean)),
      ...terminalPerformerByCycle.values(),
      ...lastStagePerformerByCycle.values(),
    ])] as string[];
    const performers = await findInChunks(allPerformerIds, (chunk) => prisma.user.findMany({
      where: { id: { in: chunk } },
      select: { id: true, username: true, fullName: true, role: true },
    }));
    // 2026-05-21: expose both fullName and username so the FE can choose which
    // to render. Mobile cycle view uses the username (operator login id) per
    // operator request; desktop continues to show fullName.
    const userMap = new Map(performers.map(u => [u.id, { fullName: u.fullName || u.username, username: u.username, role: u.role as string }]));
    // #99: a Super Admin's "cycle terminated" step names no one for other roles (hidden-terminator.ts).
    const terminatorHidden = (cycleId: string): boolean => {
      const p = terminalPerformerByCycle.get(cycleId);
      return !!p && hidesStepPerformer(ctx.userRole, terminalTypeByCycle.get(cycleId), userMap.get(p)?.role);
    };

    // P2 (2026-06-03): resolve each cycle's profile stage set so the Cleaning
    // Cycles view can show "NA" for stages the profile doesn't configure (vs "-"
    // for an in-profile stage not yet reached). Batched by distinct profileId.
    const distinctProfileIds = [...new Set(data.map((c: any) => c.profileId).filter(Boolean))] as string[];
    const profileStageMap = new Map<string, string[]>();
    await Promise.all(distinctProfileIds.map(async (pid) => {
      profileStageMap.set(pid, await getProfileOrderedStages(pid));
    }));

    const enriched = data.map(c => ({
      ...c,
      filterName: assetMap.get(c.filterId)?.name ?? null,
      filterSet: assetMap.get(c.filterId)?.filterSet ?? null,
      cleaningAreaName: c.cleaningAreaId ? (assetMap.get(c.cleaningAreaId)?.name ?? null) : null,
      profileStages: c.profileId ? (profileStageMap.get(c.profileId) ?? []) : [],
      // Who closed the cycle (fullName for desktop, username for mobile). Null
      // for still-IN_PROGRESS cycles (no terminal event yet).
      completedByName: (() => { const p = terminalPerformerByCycle.get(c.id); return p && !terminatorHidden(c.id) ? (userMap.get(p)?.fullName ?? null) : null; })(),
      completedByUsername: (() => { const p = terminalPerformerByCycle.get(c.id); return p && !terminatorHidden(c.id) ? (userMap.get(p)?.username ?? null) : null; })(),
      // Who performed the cycle's LAST STAGE. The lifecycle report's "By" column
      // prefers this over completedByUsername; see cycleEndInfo.
      lastStageByUsername: (() => { const p = lastStagePerformerByCycle.get(c.id); return p ? (userMap.get(p)?.username ?? null) : null; })(),
      // The raw performer ids as well. 92% of live filter_events name a user
      // deleted in the 2026-08-19 wipe, so the *Username fields above resolve to
      // null and the report showed nothing at all. The client falls back to the
      // first 8 characters of the id, exactly as the Cleaning Record's
      // getStageInfo does — a stable identifier beats a blank cell. The fields
      // stay honestly named: a username field never carries a uuid.
      lastStageBy: lastStagePerformerByCycle.get(c.id) ?? null,
      completedBy: terminatorHidden(c.id) ? null : (terminalPerformerByCycle.get(c.id) ?? null),
      // #99: true = the cycle was terminated by a Super Admin and this viewer is not one; nobody is named, and the
      // web must not fall back to the retirement / replacement record (cycleEndInfo).
      terminatedByHidden: terminatorHidden(c.id),
      // LOG-11: minutes between a replayed step's recorded time and its arrival,
      // when 4 h or more; null otherwise. The web shows "Entered late".
      lateEntryMinutes: lateByCycle.get(c.id) ?? null,
      ...((c as any).events ? {
        events: (c as any).events.map((e: any) => {
          const u = e.performedBy ? userMap.get(e.performedBy) : null;
          const row = {
            ...e,
            performedByName: u?.username ?? null,
            performedByUsername: u?.username ?? null,
          };
          return hidesStepPerformer(ctx.userRole, e.eventType, u?.role) ? withoutPerformer(row) : row;
        }),
      } : {}),
    }));

    return { data: enriched, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async getCycleById(ctx: RequestContext, id: string) {
    const cycle = await prisma.cleaningCycle.findUnique({
      where: { id },
      include: { events: { orderBy: { performedAt: 'asc' } } },
    });
    if (!cycle) throw new AppError(404, 'NOT_FOUND', 'Cleaning cycle not found');

    // Verify the cycle's filter belongs to user's org
    if (cycle.filterId) {
      await getFilter(cycle.filterId, ctx);
    }

    // Enrich with filter name and AHU (parent) name (filterSet on FilterDetails — Step 6).
    const filterRaw = await prisma.assetInstance.findUnique({
      where: { id: cycle.filterId },
      select: { id: true, name: true, parentId: true, filterDetails: { select: { filterSet: true } } },
    });
    const filter = filterRaw ? { id: filterRaw.id, name: filterRaw.name, parentId: filterRaw.parentId, filterSet: filterRaw.filterDetails?.filterSet ?? null } : null;
    const ahu = filter?.parentId ? await prisma.assetInstance.findUnique({
      where: { id: filter.parentId },
      select: { name: true },
    }) : null;

    // Resolve performedBy UUIDs to user names
    // 2026-05-21: also expose username (operator login id) — mobile cycle view
    // renders that instead of fullName per operator request.
    const performerIds = [...new Set(cycle.events.map(e => e.performedBy).filter(Boolean) as string[])];
    const users = performerIds.length > 0 ? await prisma.user.findMany({
      where: { id: { in: performerIds } },
      select: { id: true, username: true, fullName: true, role: true },
    }) : [];
    const userMap = Object.fromEntries(users.map(u => [u.id, { fullName: u.fullName || u.username, username: u.username, role: u.role as string }]));

    // Resolve checklist question IDs to question text.
    // Phase A.1: prefer the per-event questionsSnapshot (frozen at submit time)
    // when present; fall back to ChecklistProfileVersion lookup via the cycle's
    // pinned versions; last resort fall back to live ChecklistQuestion (for
    // legacy events written before snapshots existed).
    const questionMap = new Map<string, string>();
    const cyclePins = (cycle.checklistVersionPins ?? null) as Record<string, number> | null;

    // First pass: harvest text from per-event snapshots.
    for (const e of cycle.events) {
      if (e.eventType !== 'CHECKLIST_COMPLETED') continue;
      const attrs = (e.attributes as any) ?? {};
      const checklists = Array.isArray(attrs.checklists) ? attrs.checklists : null;
      if (checklists) {
        for (const cl of checklists) {
          for (const q of (cl.questionsSnapshot ?? [])) {
            if (q?.id && q?.question) questionMap.set(q.id, q.question);
          }
        }
      }
    }

    // Second pass: anything still unresolved, try the ChecklistProfileVersion
    // table via the cycle's pinned versions.
    const allAnswerKeys = cycle.events
      .filter(e => e.eventType === 'CHECKLIST_COMPLETED' && (e.attributes as any)?.answers)
      .flatMap(e => Object.keys((e.attributes as any).answers));
    const unresolvedQuestionIds = [...new Set(allAnswerKeys)].filter(qId => !questionMap.has(qId));
    if (unresolvedQuestionIds.length > 0 && cyclePins && Object.keys(cyclePins).length > 0) {
      const versionRows = await prisma.checklistProfileVersion.findMany({
        where: { OR: Object.entries(cyclePins).map(([profileId, versionNumber]) => ({ profileId, versionNumber })) },
      });
      for (const v of versionRows) {
        const snap = (v.snapshot as any) ?? {};
        for (const q of (snap.questions ?? [])) {
          if (q?.id && q?.question) questionMap.set(q.id, q.question);
        }
      }
    }

    // Third pass: live fallback for fully-legacy cycles.
    const stillUnresolved = [...new Set(allAnswerKeys)].filter(qId => !questionMap.has(qId));
    if (stillUnresolved.length > 0) {
      const liveQs = await prisma.checklistQuestion.findMany({
        where: { id: { in: stillUnresolved } },
        select: { id: true, question: true },
      });
      for (const q of liveQs) questionMap.set(q.id, q.question);
    }

    // Who ENDED the cycle, and who performed its LAST STAGE — resolved exactly
    // as getCycles() does (see the block above it), so the list row and this
    // detail can never disagree about the same cycle. Free here: the events are
    // already loaded, so this costs no extra query.
    //
    // Without these the detail surfaces (the Cycle Detail page, the Filter
    // Lifecycle Report's per-cycle section) had NOTHING to name a terminator
    // with, and printed a TERMINATED cycle's end time under the label
    // "Completed" — a false statement about the record in a Part 11 report.
    //
    // Null for a cycle terminated outside the normal flow (DB-direct / legacy)
    // and for one ended by retire/replace, which writes no CYCLE_TERMINATED
    // event at all — the client falls back to the FILTER_RETIRED /
    // FILTER_REPLACED audit performer for those (and that lookup stays on the
    // client on purpose: /api/filters/replacements hides SUPER_ADMIN-performed
    // rows from lower roles, and resolving it here would bypass that rule).
    let terminalPerformer: string | null = null;
    let terminalType: string | null = null;
    let lastStagePerformer: string | null = null;
    for (const e of cycle.events) { // already ordered performedAt asc → last write wins
      if (!e.performedBy) continue;
      if (e.eventType === 'STATE_TRANSITION') lastStagePerformer = e.performedBy;
      else if (e.eventType === 'CYCLE_COMPLETED' || e.eventType === 'CYCLE_TERMINATED') { terminalPerformer = e.performedBy; terminalType = e.eventType; }
    }
    // #99: same rule as getCycles (hidden-terminator.ts).
    const terminatedByHidden = !!terminalPerformer && hidesStepPerformer(ctx.userRole, terminalType, userMap[terminalPerformer]?.role);
    if (terminatedByHidden) terminalPerformer = null;

    const enrichedEvents = cycle.events.map(e => {
      const u = e.performedBy ? userMap[e.performedBy] : null;
      const enriched: any = {
        ...e,
        // Show the user ID (login/employee username) as the performer, not the
        // full name (per 2026-06-10 request — username is the unique identifier
        // of record). performedByUsername kept for back-compat consumers.
        performedByName: u?.username ?? null,
        performedByUsername: u?.username ?? null,
      };
      if (e.eventType === 'CHECKLIST_COMPLETED' && (e.attributes as any)?.answers) {
        const answers = (e.attributes as any).answers;
        enriched.enrichedAnswers = Object.entries(answers).map(([qId, answer]) => ({
          questionId: qId,
          question: questionMap.get(qId) ?? qId,
          answer,
        }));
      }
      return hidesStepPerformer(ctx.userRole, e.eventType, u?.role) ? withoutPerformer(enriched) : enriched;
    });

    // Resolve cleaning area name
    const area = cycle.cleaningAreaId ? await prisma.assetInstance.findUnique({
      where: { id: cycle.cleaningAreaId },
      select: { name: true },
    }) : null;

    // Ordered stage set of this cycle's profile, so the detail view can render
    // stages NOT in the profile as "NA" (matches the Cleaning Record list).
    const profileStages = cycle.profileId ? await getProfileOrderedStages(cycle.profileId) : [];
    // LOG-11 (2026-12-14): same field as the /cycles rows (lib/late-entry.ts).
    const lateEntryMinutes = (await loadLateEntryMinutes([cycle.id])).get(cycle.id) ?? null;

    return {
      ...cycle,
      lateEntryMinutes,
      events: enrichedEvents,
      filterName: filter?.name ?? null,
      filterSet: filter?.filterSet ?? null,
      ahuName: ahu?.name ?? null,
      cleaningAreaName: area?.name ?? null,
      profileStages,
      // Same field names + semantics as the /cycles list rows, so one client
      // helper (cycleEndInfo) reads both. The raw uuids ride along because 92%
      // of live filter_events name a user deleted in the 2026-08-19 wipe, so the
      // *Username fields resolve to null and the client shortens the id instead
      // of printing nothing. A username field never carries a uuid.
      completedByName: terminalPerformer ? (userMap[terminalPerformer]?.fullName ?? null) : null,
      completedByUsername: terminalPerformer ? (userMap[terminalPerformer]?.username ?? null) : null,
      completedBy: terminalPerformer,
      terminatedByHidden,
      lastStageByUsername: lastStagePerformer ? (userMap[lastStagePerformer]?.username ?? null) : null,
      lastStageBy: lastStagePerformer,
    };
  }

  async terminateCycle(ctx: RequestContext, filterId: string, data: { justification: string; clientOpId?: string; tapeVersion?: number }) {
    return terminateCycleImpl(this, ctx, filterId, data);
  }

  /**
   * Retire a filter — sets status to Retired, terminates active cycle, creates audit log.
   */
  /**
   * retire()'s refusals (unknown, not through the creation workflow, already
   * retired), no write. D03-09 / F-42 (2026-10-22): POST /:id/retire runs it
   * BEFORE the re-auth gate; retire() runs it again.
   */
  async assertCanRetire(ctx: RequestContext, filterId: string) {
    const filter = await getFilter(filterId, ctx);

    // 2026-10-08 (operator): a filter still in the creation workflow cannot be
    // retired or replaced — only the web page hid those controls; the tablet
    // and the API accepted them.
    const wf = await prisma.assetInstance.findUnique({ where: { id: filterId }, select: { approvalStatus: true } });
    assertFilterOperable(wf?.approvalStatus, filter.name);

    // Already retired?
    if (filter.currentLifecycleState === 'RETIRED') {
      throw new AppError(400, 'ALREADY_RETIRED', 'Filter is already retired');
    }
    // "AHU is ON" (2026-12-01): its filters are fixed in the AHU, so none is
    // retired until the AHU is switched OFF (409 AHU_RUNNING, before the signature).
    await assertAhusNotRunning([filterId]);
    return filter;
  }

  async retire(ctx: RequestContext, filterId: string, rawRemarks: unknown, terminationReason: string = 'RETIRED') {
    // THE remarks rule (2026-12-01): >= 3 once trimmed. POST /:id/retire checks
    // it before the signature; this covers every other caller.
    const remarks = requireRemark(rawRemarks, { label: 'Remarks' });
    const filter = await this.assertCanRetire(ctx, filterId);

    // Retire the filter, terminate cycle, remove from tree AND write the audit
    // row — all in one transaction (audit 2026-09-24 F8: the FILTER_RETIRED row
    // used to be written after the commit, so a crash in between left a retired
    // filter with no record).
    await prisma.$transaction(async (tx) => {
      await this.retireInTx(tx, ctx, filter, remarks, terminationReason);
    });

    // FCR (2026-12-01, "Qty follows the AHU"): a retired filter's place drops out
    // of its AHU, so an open FCR item whose remaining places are all cleaned — or
    // which has none left — completes now. AFTER the commit (it reads committed
    // rows) and never inside retireInTx, which replace() also runs: there the new
    // filter inherits the place. Best-effort: it logs and never throws.
    await reconcileFcrForAhus([filter.parentId], {
      userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    });

    return { success: true };
  }

  /**
   * The retire write set, inside a caller-owned transaction. Shared by retire()
   * and replace() (audit 2026-09-24 F9: replace() used to retire in ONE
   * transaction and create the replacement in ANOTHER, with a hand-rolled
   * "rollback" that re-activated the old row but left it orphaned from its AHU
   * with its cycle terminated; now the whole replacement is one transaction).
   */
  private async retireInTx(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    filter: { id: string; name: string | null; parentId: string | null; currentCycleId: string | null; currentLifecycleState: string | null },
    remarks: string,
    terminationReason: string,
  ) {
    const filterId = filter.id;

    // 2026-12-02: lock the filter's filter_details row FIRST and work from what
    // it holds NOW. Every cycle write locks this row first, then the AHU row, then
    // writes its audit rows; retire did none of that, so (a) a cycle started
    // between the caller's read and this transaction was left IN_PROGRESS on a
    // retired filter (the stale `filter.currentCycleId` named no cycle), and
    // (b) the AHU check and the approval close below need the same lock order as
    // the cycle writes and approve/reject, or they could deadlock with them.
    const lockedRows = await tx.$queryRaw<Array<{ current_lifecycle_state: string | null; current_cycle_id: string | null }>>`
      SELECT current_lifecycle_state, current_cycle_id
      FROM filter_details
      WHERE asset_instance_id = ${filterId}::uuid
      FOR UPDATE
    `;
    const currentCycleId = lockedRows[0] ? lockedRows[0].current_cycle_id : filter.currentCycleId;
    const currentLifecycleState = lockedRows[0] ? lockedRows[0].current_lifecycle_state : filter.currentLifecycleState;
    if (currentLifecycleState === 'RETIRED') {
      throw new AppError(400, 'ALREADY_RETIRED', 'Filter is already retired');
    }
    // AHU ON/OFF, repeated in the transaction (2026-12-02): retire/replace were
    // refused before the signature only; an ON approval landing since is caught
    // here, under a share lock on the AHU row — read BEFORE the filter leaves it.
    await assertAhuNotRunningTx(tx, filterId);

    // Terminate active cycle if any. Stamp WHY (RETIRED / REPLACED — replace()
    // calls this with 'REPLACED') so the cleaning + lifecycle reports can show
    // the cycle as Retired/Replaced instead of a generic Terminated.
    if (currentCycleId) {
      const terminatedAt = new Date();
      const ended = await tx.cleaningCycle.updateMany({
        where: { id: currentCycleId, status: 'IN_PROGRESS' },
        data: { status: 'TERMINATED', completedAt: terminatedAt, terminatedAt, terminationReason },
      });
      // Audit 2026-09-24 (F2): the cycle's own event log must say it ended and
      // why — retire/replace used to end a cycle with no CYCLE_TERMINATED
      // event at all (20 live cycles). Same shape as terminate-cycle.ts.
      if (ended.count > 0) {
        const eventData = {
          filterId, cycleId: currentCycleId, eventType: 'CYCLE_TERMINATED' as const,
          fromState: currentLifecycleState ?? null,
          performedBy: ctx.userSub,
          attributes: { terminationReason, justification: remarks },
          remarks,
        };
        await tx.filterEvent.create({
          data: { ...eventData, checksum: computeChecksum(eventData), ipAddress: ctx.ipAddress, telemetrySnapshot: {} },
        });
      }
    }

    // Save original parentId in customAttributes so unretire can restore it.
    // Audit 2026-09-24 (F7): read the REAL column inside the tx — the resolved
    // filter never carried customAttributes, so the merge below always started
    // from {} and dropped every other key.
    const row = await tx.assetInstance.findUnique({ where: { id: filterId }, select: { customAttributes: true } });
    const existingCustom = (row?.customAttributes as Record<string, unknown> | null) ?? {};
    await tx.assetInstance.update({
      where: { id: filterId },
      data: {
        status: 'Retired',
        isActive: false,
        parentId: null,
        customAttributes: { ...existingCustom, _preRetireParentId: filter.parentId },
      },
    });
    await tx.filterDetails.upsert({
      where: { assetInstanceId: filterId },
      update: { currentLifecycleState: 'RETIRED', currentCycleId: null },
      create: { assetInstanceId: filterId, currentLifecycleState: 'RETIRED', currentCycleId: null },
    });
    // The ended cycle's still-PENDING stage approvals are closed here, by this
    // write (stage-approvals/supersede.ts, 2026-12-02).
    await supersedeOrphanedApprovalsTx(tx, [filterId], ctx);

    // Remove all relationships (CONTAINS/CONTAINED_IN) so retired filter disappears from tree
    await tx.assetRelationship.deleteMany({
      where: { OR: [{ sourceAssetId: filterId }, { targetAssetId: filterId }] },
    });

    // The RFID tag stays bound to the retired filter ON PURPOSE — see
    // e2e/retire-replace-identifier-invariant.test.ts (2026-07-15): replace()
    // moves the rows after this returns, unretire restores a tagged filter, and
    // the binding is §11 evidence of what was physically installed. The
    // "stranded tag" the 2026-09-24 audit found (a retired filter is hidden from
    // every RFID surface, so its tag could not be reused) is closed on the
    // RE-ASSIGNMENT path instead: identifier.service.create() releases a tag
    // held by a retired / deactivated filter, audited, when it is assigned again.
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole,
      action: 'FILTER_RETIRED',
      targetType: 'filter', targetId: filterId,
      afterValue: { remarks, filterName: filter.name, terminationReason },
      // The typed remark in the row's own reason column (2026-12-01).
      reason: remarks,
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
    }, tx);
  }

  /**
   * Replace a filter — retires old filter, creates new one with incremented suffix.
   */
  /**
   * replace()'s refusals (unknown / non-filter, not approved, the next name taken,
   * already retired), no write. D03-09 / F-42 (2026-10-22): POST /:id/replace runs
   * it BEFORE the re-auth gate; replace() runs it again. Returns what replace()
   * builds on.
   */
  async assertCanReplace(ctx: RequestContext, filterId: string) {
    // filterInstanceWhere: a non-filter id is 'Filter not found' here too, before
    // the name-clash check and well before anything is written.
    const instance = await prisma.assetInstance.findFirst({
      where: filterInstanceWhere(filterId),
    });
    if (!instance) throw new AppError(404, 'NOT_FOUND', 'Filter not found');
    // 2026-10-08 (operator): only an APPROVED filter can be replaced (see retire()).
    assertFilterOperable(instance.approvalStatus, instance.name);

    // Calculate new name: increment suffix
    const oldName = instance.name;
    const match = oldName.match(/-(\d+)$/);
    let newName: string;
    if (match) {
      const num = parseInt(match[1]) + 1;
      newName = oldName.replace(/-\d+$/, '-' + String(num).padStart(2, '0'));
    } else {
      newName = oldName + '-01';
    }

    // Guard (2026-07-08): refuse the replacement when the computed new name is
    // already used by another ACTIVE filter. replace() blindly increments the
    // trailing suffix, so replacing "…/00-00" produces "…/00-01" — which collides
    // when "…/00-01" already exists as its own filter, silently creating two
    // filters with the same name. Per user decision: on collision, do NOT replace.
    // This runs BEFORE retire() so nothing is mutated when we abort. Retired
    // filters keep their names by design, so we only check active FILTER instances.
    const nameClash = await prisma.assetInstance.findFirst({
      where: { name: newName, isActive: true, template: { templateKind: 'FILTER' } },
      select: { id: true },
    });
    if (nameClash) {
      throw new AppError(
        409,
        'DUPLICATE_FILTER_NAME',
        `Cannot replace "${oldName}": a filter named "${newName}" already exists. Rename or retire that filter first.`,
      );
    }

    // Resolve the live filter (cycle pointer, lifecycle state) for the retire
    // half; mirrors retire()'s own guard.
    const resolved = await getFilter(filterId, ctx);
    if (resolved.currentLifecycleState === 'RETIRED') {
      throw new AppError(400, 'ALREADY_RETIRED', 'Filter is already retired');
    }
    // "AHU is ON" (2026-12-01): no replacement of a filter fixed in an ON AHU
    // (409 AHU_RUNNING, before the signature; the replacement-schedule execute
    // reaches here too).
    await assertAhusNotRunning([filterId]);
    return { instance, oldName, newName, resolved };
  }

  async replace(ctx: RequestContext, filterId: string, rawRemarks: unknown) {
    // THE remarks rule (2026-12-01): >= 3 once trimmed. POST /:id/replace checks
    // it before the signature; this covers the replacement-schedule execute too.
    const remarks = requireRemark(rawRemarks, { label: 'Remarks' });
    const { instance, oldName, newName, resolved } = await this.assertCanReplace(ctx, filterId);

    // Snapshot the old filter's FilterDetails BEFORE retire() clears them.
    // We need filterSet + filterProfileId to copy onto the replacement.
    const oldDetails = await prisma.filterDetails.findUnique({
      where: { assetInstanceId: filterId },
      select: { filterSet: true, filterProfileId: true },
    });

    // Audit 2026-09-24 (F8/F9): retire the old filter, create the replacement,
    // move the tags AND write both audit rows in ONE transaction. It used to be
    // two transactions with a hand-rolled rollback that re-activated the old row
    // but left it orphaned from its AHU with its cycle terminated.
    // FilterDetails (filterSet, filterProfileId) live in the sidecar (Step 6).
    let movedTagCount = 0;
    const newFilter = await prisma.$transaction(async (tx) => {
        // Mark its terminated cycle (if any) as REPLACED (not just RETIRED) so
        // reports distinguish a replacement from a retirement.
        await this.retireInTx(tx, ctx, resolved, remarks, 'REPLACED');

        const created = await tx.assetInstance.create({
          data: {
            name: newName,
            templateId: instance.templateId,
            templateVersion: instance.templateVersion,
            parentId: instance.parentId,
            attributes: instance.attributes ?? {},
            status: 'Active',
            isActive: true,
            createdBy: ctx.userId ?? ctx.userSub,
            // Audit 2026-09-24 (F1): the replacement INHERITS the old filter's
            // approval state. It used to take the column default (APPROVED),
            // so replacing a PENDING_REVIEW / REJECTED filter minted an
            // operable one with no review or approval. A replacement of an
            // APPROVED filter stays approved (same specs, physical swap), so
            // day-to-day replacements are unchanged.
            approvalStatus: instance.approvalStatus,
            submittedBy: instance.submittedBy, submittedByName: instance.submittedByName, submittedAt: instance.submittedAt,
            reviewedBy: instance.reviewedBy, reviewedByName: instance.reviewedByName, reviewedAt: instance.reviewedAt, reviewRemarks: instance.reviewRemarks,
            approvedBy: instance.approvedBy, approvedByName: instance.approvedByName, approvedAt: instance.approvedAt, approvalRemarks: instance.approvalRemarks,
            rejectedBy: instance.rejectedBy, rejectedByName: instance.rejectedByName, rejectedAt: instance.rejectedAt, rejectionRemarks: instance.rejectionRemarks,
          },
        });

        // Eager FilterDetails for the new filter, copying old filterSet + filterProfileId.
        await tx.filterDetails.create({
          data: {
            assetInstanceId: created.id,
            filterSet: oldDetails?.filterSet ?? null,
            filterProfileId: oldDetails?.filterProfileId ?? null,
          },
        });

        // Create relationships with parent (same as old filter)
        if (instance.parentId) {
          await tx.assetRelationship.create({
            data: {
              sourceAssetId: instance.parentId,
              targetAssetId: created.id,
              relationshipType: 'CONTAINS',
              createdBy: ctx.userId ?? ctx.userSub,
            },
          });
          await tx.assetRelationship.create({
            data: {
              sourceAssetId: created.id,
              targetAssetId: instance.parentId,
              relationshipType: 'CONTAINED_IN',
              createdBy: ctx.userId ?? ctx.userSub,
            },
          });
        }

        // Carry the physical tag(s) over to the replacement filter. A swapped
        // filter keeps the SAME RFID/QR tag — only the filter ID changes. Since
        // identifier_value is globally unique we MOVE the rows (re-point assetId)
        // rather than copy. retire() above never touches identifiers, so they're
        // still attached to the old filter at this point and re-point cleanly.
        const moved = await tx.assetIdentifier.updateMany({
          where: { assetId: filterId },
          data: { assetId: created.id, updatedBy: ctx.userId ?? ctx.userSub ?? null },
        });
        movedTagCount = moved.count;

        await auditLog({
          userId: ctx.userId, userRole: ctx.userRole,
          action: 'FILTER_REPLACED',
          targetType: 'filter', targetId: filterId,
          afterValue: {
            oldFilterId: filterId,
            oldFilterName: oldName,
            newFilterId: created.id,
            newFilterName: newName,
            identifiersMoved: movedTagCount,
            remarks,
          },
          // The typed remark in the row's own reason column (2026-12-01).
          reason: remarks,
          ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
        }, tx);

        return created;
    });

    return {
      success: true,
      oldFilterId: filterId,
      newFilterId: newFilter.id,
      newFilterName: newName,
      identifiersMoved: movedTagCount,
    };
  }

  /**
   * Resolve Block + AHU scope for the Retirement / Replacement history lists.
   *
   * Both pages carry a Block → AHU cascade filter, so every row needs a
   * `blockId` / `ahuId` (plus names for display). Neither list can derive it
   * client-side:
   *   - a RETIRED filter has `parentId` nulled by `retire()`, its original AHU
   *     surviving only in `customAttributes._preRetireParentId`;
   *   - a REPLACEMENT row is an audit record that stores nothing but the two
   *     filter ids.
   *
   * `candidateIds` is an ORDERED list of possible parent ids per row. The first
   * one that is a real AHU wins — order alone is NOT enough, because legacy data
   * parents some filters DIRECTLY under a Block (live 2026-08-20: 2 of 137
   * replacement rows resolve to Block "CWH" via `parentId`, with the true AHU
   * only in the sibling `_preRetireParentId`). Preferring an id that exists in
   * the typed `ahus` table is what keeps those rows scoped instead of silently
   * dropping out of every block selection.
   *
   * An AHU sits either directly under a Block (`ahu.blockId`) or under an Area
   * (`ahu.areaId` → `area.blockId`) — Area is optional in this hierarchy — so
   * the block is read through both paths.
   */
  private async resolveAhuScopes(
    candidateIdsPerRow: string[][],
  ): Promise<Array<{ ahuId: string | null; ahuName: string | null; blockId: string | null; blockName: string | null }>> {
    const allIds = [...new Set(candidateIdsPerRow.flat())];
    if (allIds.length === 0) {
      return candidateIdsPerRow.map(() => ({ ahuId: null, ahuName: null, blockId: null, blockName: null }));
    }
    const ahus = await prisma.ahu.findMany({
      where: { id: { in: allIds } },
      select: { id: true, name: true, blockId: true, area: { select: { blockId: true } } },
    });
    const ahuById = new Map(ahus.map(a => [a.id, a]));
    const blockIds = [...new Set(
      ahus.map(a => a.blockId ?? a.area?.blockId).filter((b): b is string => !!b),
    )];
    const blocks = blockIds.length > 0
      ? await prisma.block.findMany({ where: { id: { in: blockIds } }, select: { id: true, name: true } })
      : [];
    const blockNameById = new Map(blocks.map(b => [b.id, b.name]));

    return candidateIdsPerRow.map((candidates) => {
      const ahu = candidates.map(id => ahuById.get(id)).find(Boolean);
      if (!ahu) return { ahuId: null, ahuName: null, blockId: null, blockName: null };
      const blockId = ahu.blockId ?? ahu.area?.blockId ?? null;
      return {
        ahuId: ahu.id,
        ahuName: ahu.name,
        blockId,
        blockName: blockId ? blockNameById.get(blockId) ?? null : null,
      };
    });
  }

  /**
   * Get all retired filters.
   *
   * WAPT-37 follow-up (DECISIONS #98, 2026-12-19, operator: "dont show
   * superadmin activities in other role users", then option 1): every retired
   * filter stays in the feed, because the Filter Lifecycle Report builds its
   * list of retired filters (and their cleaning cycles) from it. For a viewer
   * who is not the Super Admin, a filter whose NEWEST retirement record was
   * written by a Super Admin carries `retirementRecordHidden: true` and none of
   * that record (who, when, remarks, reason, manual note). The Retirement List
   * leaves such a filter out; the Lifecycle Report and the cycle detail keep the
   * filter and its cycles but show no "Retired" line. A retirement keyed in by
   * hand in Filter Data Management is the Super Admin's work too (same rule as
   * the Replacement list). A missing role hides it (fails closed).
   */
  async getRetirements(ctx: RequestContext) {
    // filterSet moved to FilterDetails (Step 6) — include + flatten.
    const retirementsRaw = await prisma.assetInstance.findMany({
      where: { status: 'Retired', isActive: false },
      select: {
        id: true, name: true, updatedAt: true, attributes: true,
        parentId: true, customAttributes: true,
        filterDetails: { select: { filterSet: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    const retirements = retirementsRaw.map((r: any) => ({
      ...r,
      filterSet: r.filterDetails?.filterSet ?? null,
    }));

    // Resolve original parent names for display
    const parentIds = retirements
      .map((r: any) => (r.customAttributes as any)?._preRetireParentId)
      .filter(Boolean) as string[];
    const parents = parentIds.length > 0
      ? await prisma.assetInstance.findMany({ where: { id: { in: parentIds } }, select: { id: true, name: true } })
      : [];
    const parentMap = new Map(parents.map(p => [p.id, p.name]));

    // Retirement remarks + performer live in the FILTER_RETIRED audit (the asset
    // row doesn't store them). Join the latest FILTER_RETIRED record per filter.
    const retiredIds = retirements.map((r: any) => r.id);
    const retireAudits = retiredIds.length > 0
      ? await prisma.auditTrail.findMany({
          where: { action: 'FILTER_RETIRED', targetId: { in: retiredIds } },
          select: { id: true, targetId: true, afterValue: true, timestamp: true, userName: true, userId: true, userRole: true },
          orderBy: { timestamp: 'desc' },
        })
      : [];
    const retireByFilter = new Map<string, {
      auditId: string;
      remarks: string | null; retiredBy: string | null; retiredAt: Date;
      terminationReason: 'RETIRED' | 'REPLACED' | null;
      writtenBySuperAdmin: boolean;
    }>();
    const shownRetireRows: Array<{ id: string; afterValue: unknown }> = [];
    for (const a of retireAudits) {
      if (!a.targetId || retireByFilter.has(a.targetId)) continue; // desc order → first seen is the most recent
      const v = (a.afterValue as any) ?? {};
      shownRetireRows.push({ id: a.id, afterValue: a.afterValue });
      retireByFilter.set(a.targetId, {
        auditId: a.id,
        remarks: v.remarks ?? null,
        retiredBy: a.userName ?? a.userId ?? null,
        retiredAt: a.timestamp,
        // 2026-12-01: retire() stamps WHY on the FILTER_RETIRED row — RETIRED, or
        // REPLACED when replace() retired it. The list hard-coded "Retired".
        // Rows that predate the field (or carry anything else) read as null.
        terminationReason: v.terminationReason === 'RETIRED' || v.terminationReason === 'REPLACED' ? v.terminationReason : null,
        writtenBySuperAdmin: a.userRole === 'SUPER_ADMIN',
      });
    }
    // WAPT-37 follow-up (#98): decided on the NEWEST record (the map holds only that one).
    const viewerIsSuperAdmin = ctx.userRole === 'SUPER_ADMIN';
    // LOG-08 (2026-12-15): a retirement keyed in or changed by hand says so.
    const manualKinds = await manualRecordKinds(shownRetireRows);
    // The performer's FULL name (2026-12-01). The audit row's userId is the
    // username; `retiredBy` keeps it (unchanged field), `retiredByName` is the
    // person's name, falling back to the username for a deleted user.
    const performerUsernames = [...new Set([...retireByFilter.values()].map(r => r.retiredBy).filter((u): u is string => !!u))];
    const performerNames = performerUsernames.length > 0
      ? new Map((await prisma.user.findMany({
          where: { username: { in: performerUsernames } },
          select: { username: true, fullName: true },
        })).map(u => [u.username, u.fullName || u.username]))
      : new Map<string, string>();

    // Block / AHU scope for the Retirement List cascade filter. `retire()` nulls
    // parentId, so the pre-retire parent is the primary candidate; the live
    // parentId is kept as a fallback for the handful of rows that still have one.
    const scopes = await this.resolveAhuScopes(
      retirements.map((r: any) => [
        (r.customAttributes as any)?._preRetireParentId,
        r.parentId,
      ].filter(Boolean) as string[]),
    );

    return retirements.map((r: any, i: number) => {
      const preRetireParentId = (r.customAttributes as any)?._preRetireParentId ?? null;
      const found = retireByFilter.get(r.id);
      const scope = scopes[i];
      const identity = {
        id: r.id, name: r.name, updatedAt: r.updatedAt,
        attributes: r.attributes, filterSet: r.filterSet, parentId: r.parentId,
        preRetireParentId,
        ahuId: scope.ahuId, ahuName: scope.ahuName,
        blockId: scope.blockId, blockName: scope.blockName,
        preRetireParentName: preRetireParentId ? parentMap.get(preRetireParentId) ?? null : null,
      };
      if (found?.writtenBySuperAdmin && !viewerIsSuperAdmin) {
        return {
          ...identity,
          remarks: null, retiredBy: null, retiredByName: null, retiredAt: null,
          terminationReason: null, manualRecord: null,
          retirementRecordHidden: true,
        };
      }
      const audit = found;
      return {
        ...identity,
        remarks: audit?.remarks ?? null,
        retiredBy: audit?.retiredBy ?? null,
        retiredByName: audit?.retiredBy ? (performerNames.get(audit.retiredBy) ?? audit.retiredBy) : null,
        retiredAt: audit?.retiredAt ?? r.updatedAt,
        terminationReason: audit?.terminationReason ?? null,
        manualRecord: audit ? (manualKinds.get(audit.auditId) ?? null) : null,
        retirementRecordHidden: false,
      };
    });
  }

  /**
   * Get replacement history from audit trail.
   *
   * Visibility rule (matches `/api/audit` intent but corrects the
   * SUPER_ADMIN-hides-from-self bug):
   *   - SUPER_ADMIN viewer → sees ALL replacements including their own.
   *     (No row to hide from the highest privilege.)
   *   - Lower roles → SUPER_ADMIN-performed replacements hidden, mirroring
   *     the audit-trail leak-prevention policy (audit/routes.ts:73, :200).
   *
   * Bug history: until 2026-05-16 this endpoint applied the SUPER_ADMIN
   * exclusion unconditionally, which made every SUPER_ADMIN replacement
   * invisible to SUPER_ADMIN viewers themselves — the most common operator
   * since `superadmin` is the default login.
   */
  async getReplacements(ctx: RequestContext) {
    const isSuperAdmin = ctx.userRole === 'SUPER_ADMIN';
    const records = await prisma.auditTrail.findMany({
      where: {
        action: 'FILTER_REPLACED',
        ...(isSuperAdmin
          ? {}
          : { OR: [{ userRole: { not: 'SUPER_ADMIN' } }, { userRole: null }] }),
      },
      select: { id: true, userId: true, userName: true, timestamp: true, afterValue: true },
      orderBy: { timestamp: 'desc' },
    });
    // LOG-08 (2026-12-15): a replacement keyed in or changed by hand says so.
    const manualKinds = await manualRecordKinds(records);

    const mapped = records.map(r => {
      const val = r.afterValue as any ?? {};
      return {
        id: r.id,
        oldFilterId: val.oldFilterId ?? null,
        oldFilterName: val.oldFilterName ?? null,
        newFilterId: val.newFilterId ?? null,
        newFilterName: val.newFilterName ?? null,
        remarks: val.remarks ?? null,
        replacedAt: r.timestamp,
        performedBy: r.userName ?? r.userId,
        manualRecord: manualKinds.get(r.id) ?? null,
      };
    });

    // Block / AHU scope for the Replacement List cascade filter. The audit row
    // stores only the two filter ids, so the AHU is looked up off the asset rows:
    // the NEW filter first (it is the one still in service), falling back to the
    // OLD filter — a new filter that was itself later replaced/retired has had its
    // parentId nulled too, leaving only `_preRetireParentId` on either side.
    const filterIds = [...new Set(
      mapped.flatMap(m => [m.newFilterId, m.oldFilterId]).filter((id): id is string => !!id),
    )];
    const instances = filterIds.length > 0
      ? await prisma.assetInstance.findMany({
          where: { id: { in: filterIds } },
          select: { id: true, parentId: true, customAttributes: true },
        })
      : [];
    const instById = new Map(instances.map(i => [i.id, i]));
    const candidatesFor = (m: { newFilterId: string | null; oldFilterId: string | null }): string[] => {
      const out: string[] = [];
      for (const fid of [m.newFilterId, m.oldFilterId]) {
        const inst = fid ? instById.get(fid) : undefined;
        if (!inst) continue;
        if (inst.parentId) out.push(inst.parentId);
        const pre = (inst.customAttributes as any)?._preRetireParentId;
        if (pre) out.push(pre);
      }
      return out;
    };
    const scopes = await this.resolveAhuScopes(mapped.map(candidatesFor));

    return mapped.map((m, i) => ({ ...m, ...scopes[i] }));
  }

  async getCleaningReasons(profileId?: string) {
    return getCleaningReasons(profileId);
  }
}
