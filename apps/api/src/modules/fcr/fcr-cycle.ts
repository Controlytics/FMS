/**
 * FCR ↔ cleaning cycle (operator decision D3, 2026-12-01): only an FCR-reason
 * cleaning completes an FCR task, and the FCR reason may be chosen only for a
 * filter that has an OPEN FCR item (request status APPROVED = open).
 *
 * Since 2026-12-05 a request is open the moment it is raised (no acknowledgement
 * step): cleanings count from fcrOpenedAt() — the request time, or for a request
 * acknowledged before that day its acknowledgement time.
 *
 * ONE progress rule (evaluateFcrItems), used by the start gate, the completion
 * hook, the retirement reconcile, the My Tasks feed, the request list and the
 * FCR page. An item covers PLACES: the filters frozen when the request opened
 * (covered_filter_ids). Filters then come and go by the operator's "Qty follows
 * the AHU" rule (assets/filter-slots.ts, decision 2026-12-01 — reused, never
 * copied):
 *  - REPLACED: the filter now in the place (FILTER_REPLACED links, loadFilterSlots
 *    lineage) inherits it; an FCR cleaning of any filter of that lineage after
 *    the request opened does the place;
 *  - RETIRED with no replacement, or DELETED: the place drops out of the item —
 *    not required, not counted;
 *  - an item is complete when every remaining place is done; one whose places
 *    have ALL dropped out completes too (audited as completed by retirement);
 *  - a request is COMPLETED when every item is.
 *
 * filter-operations calls the hooks in fcr-cycle-hooks.ts (CLEANING's call sites).
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { auditLog } from '../../lib/audit.js';
import { getLogger } from '../../lib/logger.js';
import { COUNTED_FILTER_WHERE } from '../assets/filter-workflow.js';
import { loadFilterSlots } from '../assets/filter-slots.js';

export const FCR_REASON_KEY = 'FCR';

const log = getLogger('fcr', 'application');

/** A transaction client, or the root client (assignable to it). */
type Db = Prisma.TransactionClient;

/**
 * When a request opened for cleaning: an FCR cleaning counts at or after it.
 * A request raised since 2026-12-05 is open at once (its request time); one
 * acknowledged before that day opened at its acknowledgement (decidedAt). Null
 * when it has nothing to clean: waiting (PENDING, a request from before
 * 2026-12-05 not acknowledged yet) or REJECTED. The ONE rule — every progress
 * map, the start gate and My Tasks read it (never decidedAt alone: a request
 * raised since 2026-12-05 has none until it is rejected).
 */
export function fcrOpenedAt(r: { status: string; decidedAt: Date | null; requestedAt: Date }): Date | null {
  if (r.status !== 'APPROVED' && r.status !== 'COMPLETED') return null;
  return r.decidedAt ?? r.requestedAt;
}

/** The covered filter ids of an item, as frozen when the request opened (jsonb array of uuids). */
export function coveredIdsOf(item: { coveredFilterIds: unknown }): string[] {
  return Array.isArray(item.coveredFilterIds) ? (item.coveredFilterIds as unknown[]).map(String) : [];
}

/** filterId → completion times of its COMPLETED FCR-reason cycles at or after `since`, ascending. */
async function fcrCleaningsSince(filterIds: string[], since: Date, db: Db): Promise<Map<string, Date[]>> {
  const out = new Map<string, Date[]>();
  if (filterIds.length === 0) return out;
  const rows = await db.cleaningCycle.findMany({
    where: { filterId: { in: filterIds }, status: 'COMPLETED', cleaningReasonKey: FCR_REASON_KEY, completedAt: { gte: since } },
    select: { filterId: true, completedAt: true },
    orderBy: { completedAt: 'asc' },
  });
  for (const r of rows) if (r.completedAt) out.set(r.filterId, [...(out.get(r.filterId) ?? []), r.completedAt]);
  return out;
}

// ─── The one evaluation ────────────────────────────────────────────────────

export interface FcrItemLike {
  id: string;
  requestId: string;
  itemType: string;
  filterId: string | null;
  ahuId: string | null;
  coveredFilterIds: unknown;
  completedAt: Date | null;
}

export interface FcrPlace {
  /** The filter covered when the request opened. */
  placeId: string;
  /** The counted filter holding the place today (itself, or its replacement); null = dropped out. */
  holderId: string | null;
  /** When the place was done: the first FCR cleaning of its lineage after the request opened. */
  doneAt: Date | null;
}

export interface FcrItemState {
  places: FcrPlace[];
  /** Places still required (a holder exists). */
  required: number;
  /** Required places done. */
  done: number;
  /** Every required place done (also when none is left). */
  complete: boolean;
  /** Every place dropped out (retired / deleted). */
  allDropped: boolean;
}

/**
 * The AHUs an item's places are looked up in. An AHU item: its AHU (a filter
 * moved out leaves the place, as it would leave a PM visit). A FILTER item was
 * raised for THAT filter: its AHU at request time (where a replacement of it
 * lives) and the AHU it is in today (a move does not cancel the request).
 */
async function ahusOfItems(items: FcrItemLike[], db: Db): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const filterIds = [...new Set(items.filter((i) => i.itemType === 'FILTER' && i.filterId).map((i) => i.filterId!))];
  const rows = filterIds.length
    ? await db.assetInstance.findMany({ where: { id: { in: filterIds } }, select: { id: true, parentId: true, customAttributes: true } })
    : [];
  const now = new Map(rows.map((r) => [r.id, r.parentId]));
  const preRetire = new Map(rows.map((r) => [r.id, ((r.customAttributes as Record<string, unknown> | null)?._preRetireParentId as string | undefined) ?? null]));
  for (const i of items) {
    const list = i.itemType === 'FILTER' && i.filterId
      ? [i.ahuId ?? preRetire.get(i.filterId) ?? null, now.get(i.filterId) ?? null]
      : [i.ahuId];
    out.set(i.id, [...new Set(list.filter((a): a is string => !!a))]);
  }
  return out;
}

/**
 * The state of each item: who holds each of its places today, which are done,
 * how many are still required. `openedAt`: requestId → when the request opened
 * (fcrOpenedAt; a cleaning counts at or after it; null = nothing to clean). Reads through `db` so a cycle completed in
 * the caller's transaction counts; the slot links come from committed rows.
 */
export async function evaluateFcrItems(
  items: FcrItemLike[],
  openedAt: Map<string, Date | null>,
  db: Db = prisma,
): Promise<Map<string, FcrItemState>> {
  const out = new Map<string, FcrItemState>();
  const live = items.filter((i) => openedAt.get(i.requestId));
  for (const i of items) if (!openedAt.get(i.requestId)) out.set(i.id, { places: [], required: 0, done: 0, complete: false, allDropped: false });
  if (live.length === 0) return out;

  const ahusOf = await ahusOfItems(live, db);
  const ahuIds = [...new Set([...ahusOf.values()].flat())];
  const counted = ahuIds.length
    ? await db.assetInstance.findMany({
      where: { parentId: { in: ahuIds }, ...COUNTED_FILTER_WHERE },
      select: { id: true, parentId: true, createdAt: true, approvedAt: true, inServiceSince: true },
    })
    : [];
  const since = new Date(Math.min(...live.map((i) => openedAt.get(i.requestId)!.getTime())));
  // THE slot rule (filter-slots.ts): each counted filter's lineage, newest first.
  const slots = await loadFilterSlots(counted, since);
  const byAhu = new Map<string, Array<{ id: string; lineage: string[] }>>();
  for (const f of counted) byAhu.set(f.parentId!, [...(byAhu.get(f.parentId!) ?? []), { id: f.id, lineage: slots.get(f.id)?.lineage ?? [f.id] }]);

  // Every filter whose cleaning can do a place: the holder's lineage down to the place.
  const segments = new Map<string, string[]>(); // `${itemId}:${placeId}` → filter ids
  const holders = new Map<string, string | null>();
  for (const i of live) {
    const inAhu = (ahusOf.get(i.id) ?? []).flatMap((a) => byAhu.get(a) ?? []);
    for (const placeId of coveredIdsOf(i)) {
      const holder = inAhu.find((f) => f.lineage.includes(placeId));
      const key = `${i.id}:${placeId}`;
      holders.set(key, holder?.id ?? null);
      if (holder) segments.set(key, holder.lineage.slice(0, holder.lineage.indexOf(placeId) + 1));
    }
  }
  const cleanings = await fcrCleaningsSince([...new Set([...segments.values()].flat())], since, db);

  for (const i of live) {
    const from = openedAt.get(i.requestId)!;
    const places: FcrPlace[] = coveredIdsOf(i).map((placeId) => {
      const key = `${i.id}:${placeId}`;
      let doneAt: Date | null = null;
      for (const fid of segments.get(key) ?? []) {
        const first = (cleanings.get(fid) ?? []).find((t) => t >= from);
        if (first && (!doneAt || first < doneAt)) doneAt = first;
      }
      return { placeId, holderId: holders.get(key) ?? null, doneAt: holders.get(key) ? doneAt : null };
    });
    const requiredPlaces = places.filter((p) => p.holderId);
    const done = requiredPlaces.filter((p) => p.doneAt).length;
    out.set(i.id, {
      places, required: requiredPlaces.length, done,
      complete: places.length > 0 && done === requiredPlaces.length,
      allDropped: places.length > 0 && requiredPlaces.length === 0,
    });
  }
  return out;
}

// ─── Open items ────────────────────────────────────────────────────────────

/**
 * Open (approved, not completed) items that can hold a place of these AHUs:
 * items stored on them (AHU items; FILTER items record their AHU), FILTER items
 * for `filterIds`, and items whose frozen set holds one of `coveringFilterIds`.
 */
async function openItemsFor(where: { ahuIds?: string[]; filterIds?: string[]; coveringFilterIds?: string[] }, db: Db) {
  const or: Prisma.FcrItemWhereInput[] = [];
  if (where.ahuIds?.length) or.push({ ahuId: { in: where.ahuIds } });
  if (where.filterIds?.length) or.push({ itemType: 'FILTER', filterId: { in: where.filterIds } });
  for (const f of where.coveringFilterIds ?? []) or.push({ coveredFilterIds: { array_contains: [f] } });
  if (or.length === 0) return [];
  const items = await db.fcrItem.findMany({
    where: { completedAt: null, request: { status: 'APPROVED' }, OR: or },
    include: { request: { select: { id: true, requestNumber: true, status: true, decidedAt: true, requestedAt: true } } },
  });
  return items
    .map((i) => ({ ...i, openedAt: fcrOpenedAt(i.request) }))
    .filter((i): i is typeof i & { openedAt: Date } => i.openedAt != null)
    .sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime());
}

/**
 * The OPEN item a cleaning of `filterId` with the FCR reason is performed FOR:
 * its request open (APPROVED), the item not completed, and the filter holding one of
 * its places that is not done yet (itself, or as the replacement of the covered
 * filter). Oldest opened first. null when there is none (the caller refuses:
 * 400 FCR_TASK_REQUIRED online, an unlinked start recorded as replay-exempt on
 * offline replay).
 *
 * `lock` (a start's own transaction, 2026-12-05): the found item's request row is
 * read again under a SHARE lock. A Reject takes FOR UPDATE on that row before it
 * checks whether the cleaning started (fcr.service decideRequests), so the two
 * serialise: a start waits for a Reject in progress and then sees the request
 * closed; a Reject waits for a start in progress and then sees its running cycle.
 * Without it both could commit: a running FCR cycle linked to a rejected request.
 * Lock order: filter_details -> AHU row -> fcr_requests -> the audit chain (a
 * Reject takes no filter or AHU lock).
 */
export async function findOpenFcrItemForFilter(
  filterId: string,
  db: Db = prisma,
  opts: { lock?: boolean } = {},
): Promise<{ itemId: string; requestId: string; requestNumber: string } | null> {
  const f = await db.assetInstance.findUnique({ where: { id: filterId }, select: { parentId: true } });
  // Requests found closed under the lock: looked past on the next read.
  const closed = new Set<string>();
  for (let attempt = 0; attempt < 3; attempt++) {
    const items = (await openItemsFor({ ahuIds: f?.parentId ? [f.parentId] : [], filterIds: [filterId], coveringFilterIds: [filterId] }, db))
      .filter((i) => !closed.has(i.requestId));
    if (items.length === 0) return null;
    const states = await evaluateFcrItems(items, new Map(items.map((i) => [i.requestId, i.openedAt])), db);
    const item = items.find((i) => states.get(i.id)?.places.some((p) => p.holderId === filterId && !p.doneAt));
    if (!item) return null;
    const found = { itemId: item.id, requestId: item.requestId, requestNumber: item.request.requestNumber };
    if (!opts.lock) return found;
    const [row] = await db.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM fcr_requests WHERE id = ${item.requestId}::uuid FOR SHARE`;
    if (row?.status === 'APPROVED') return found;
    closed.add(item.requestId); // rejected (or completed) meanwhile: no longer open
  }
  return null;
}

/** The refusal message of a start with the FCR reason and no open item. */
export const FCR_TASK_REQUIRED_MESSAGE =
  'This filter has no open filter cleaning request (FCR) waiting for it. The FCR reason can be used only for a filter on an open FCR: raise one on the FCR page, or choose another cleaning reason.';

/**
 * The throwing form of findOpenFcrItemForFilter: not the FCR reason → null;
 * FCR → { fcrItemId }; none → 400 FCR_TASK_REQUIRED, or { fcrItemId: null,
 * replayExempt } on offline replay.
 */
export async function assertFcrStartAllowed(
  filterId: string,
  reasonKey: string | null | undefined,
  opts: { db?: Db; isReplay?: boolean } = {},
): Promise<{ fcrItemId: string | null; replayExempt?: true } | null> {
  if (reasonKey !== FCR_REASON_KEY) return null;
  // In the start's own transaction (opts.db) the request row is locked: see findOpenFcrItemForFilter.
  const open = await findOpenFcrItemForFilter(filterId, opts.db ?? prisma, { lock: opts.db !== undefined });
  if (open) return { fcrItemId: open.itemId };
  if (opts.isReplay) return { fcrItemId: null, replayExempt: true };
  throw new AppError(400, 'FCR_TASK_REQUIRED', FCR_TASK_REQUIRED_MESSAGE);
}

// ─── Completion ────────────────────────────────────────────────────────────

export interface FcrActor { userId: string; userRole: string; ipAddress?: string; userAgent?: string; sessionId?: string }

/**
 * Stamp every given open item the evaluation finds complete, then its request
 * when all its items are; one FCR_TASK_COMPLETED audit row per item. Conditional
 * updates make it idempotent: an item completed already is left alone.
 */
async function completeFinishedItems(
  items: Awaited<ReturnType<typeof openItemsFor>>,
  db: Db,
  at: Date,
  actor: FcrActor,
  cause: { cycleId?: string },
): Promise<number> {
  if (items.length === 0) return 0;
  const states = await evaluateFcrItems(items, new Map(items.map((i) => [i.requestId, i.openedAt])), db);
  let completed = 0;
  for (const item of items) {
    const st = states.get(item.id);
    if (!st?.complete) continue;
    const res = await db.fcrItem.updateMany({ where: { id: item.id, completedAt: null }, data: { completedAt: at } });
    if (res.count === 0) continue; // completed concurrently
    completed++;
    const remaining = await db.fcrItem.count({ where: { requestId: item.requestId, completedAt: null } });
    let requestCompleted = false;
    if (remaining === 0) {
      const r = await db.fcrRequest.updateMany({ where: { id: item.requestId, status: 'APPROVED' }, data: { status: 'COMPLETED', completedAt: at } });
      requestCompleted = r.count > 0;
    }
    const dropped = st.places.filter((p) => !p.holderId).map((p) => p.placeId);
    const what = item.itemType === 'AHU' ? `AHU task (${st.required} of ${st.places.length} filter${st.places.length === 1 ? '' : 's'} required)` : 'filter task';
    const how = st.allDropped
      ? 'completed by retirement: every filter it covered was retired or deleted without a replacement'
      : dropped.length
        ? `completed: its remaining filters are cleaned (${dropped.length} retired or deleted, not required)`
        : 'completed by an FCR cleaning';
    await auditLog({
      userId: actor.userId, userRole: actor.userRole, ipAddress: actor.ipAddress, userAgent: actor.userAgent, sessionId: actor.sessionId,
      action: 'FCR_TASK_COMPLETED', targetType: 'fcr_item', targetId: item.id,
      afterValue: {
        // {targetName} in the template: the request number (the item is named in `reason`).
        name: item.request.requestNumber,
        requestId: item.requestId, requestNumber: item.request.requestNumber, itemType: item.itemType,
        filterId: item.filterId, ahuId: item.ahuId, coveredFilterIds: coveredIdsOf(item),
        places: st.places.map((p) => ({ placeId: p.placeId, holderId: p.holderId, doneAt: p.doneAt?.toISOString() ?? null })),
        notRequiredFilterIds: dropped, completedByRetirement: st.allDropped,
        ...(cause.cycleId ? { completedByCycleId: cause.cycleId } : {}),
        requestCompleted,
      },
      reason: `${item.request.requestNumber}: ${what} ${how}${requestCompleted ? ' — request completed' : ''}`,
    }, db);
  }
  return completed;
}

export interface FcrCompletionArgs {
  fcrItemId: string;
  cycleId: string;
  filterId: string;
  /** When the cleaning completed: the operator's offline instant on a replay. */
  completedAt: Date;
  actor: FcrActor;
}

/**
 * A cleaning cycle linked to an FCR item has COMPLETED (called by
 * completeCycleTx inside its transaction). Every open item that can hold the
 * filter (by its AHU, or by its id) is re-evaluated by the one rule: one FCR
 * cleaning counts for each open task holding that place. Idempotent: an item
 * already completed is not open, so nothing is written twice or thrown.
 */
export async function recordFcrCycleCompleted(tx: Db, args: FcrCompletionArgs): Promise<void> {
  if (!args.fcrItemId) return;
  const f = await tx.assetInstance.findUnique({ where: { id: args.filterId }, select: { parentId: true } });
  const items = await openItemsFor({ ahuIds: f?.parentId ? [f.parentId] : [], filterIds: [args.filterId], coveringFilterIds: [args.filterId] }, tx);
  await completeFinishedItems(items, tx, args.completedAt, args.actor, { cycleId: args.cycleId });
}

/**
 * A filter left its AHU without a replacement (retired, deleted): its places
 * drop out, so an open item whose remaining places are all done — or which has
 * none left — completes now (audited "completed by retirement"). Call AFTER the
 * write has COMMITTED (it reads committed rows), from retire, delete and the
 * end of replace. Best-effort: logged, never thrown — the retirement is the
 * record; the next FCR cleaning or reconcile completes anything missed.
 */
export async function reconcileFcrForAhus(ahuIds: Array<string | null | undefined>, actor: FcrActor): Promise<number> {
  const ids = [...new Set(ahuIds.filter((a): a is string => !!a))];
  if (ids.length === 0) return 0;
  try {
    return await prisma.$transaction(async (tx) => {
      // FILTER items follow a MOVED filter, so one on these AHUs may be stored on
      // another AHU: also find the FILTER items of every filter that is, or was
      // (retired: `_preRetireParentId`), in them.
      const filters = await tx.assetInstance.findMany({
        where: { OR: [{ parentId: { in: ids } }, ...ids.map((a) => ({ customAttributes: { path: ['_preRetireParentId'], equals: a } }))] },
        select: { id: true },
      });
      const items = await openItemsFor({ ahuIds: ids, filterIds: filters.map((f) => f.id) }, tx);
      return completeFinishedItems(items, tx, new Date(), actor, {});
    });
  } catch (err) {
    log.error({ err, ahuIds: ids }, 'FCR reconcile after a filter left its AHU failed');
    return 0;
  }
}
