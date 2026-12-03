/**
 * FCR — Filter Cleaning Request (operator 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md § B).
 *
 * A user of a configured request role selects single or many filters or AHUs and
 * asks for them to be cleaned. A user of a configured ACKNOWLEDGE role
 * acknowledges or rejects (remarks mandatory, single or bulk). On
 * acknowledgement every item becomes a cleaning task in My Tasks; reject adds
 * nothing.
 *
 * Acknowledge, not approve (operator 2026-12-03): the requester may acknowledge
 * or reject their OWN request, as a separate step with its own signature; there
 * is no separation of duties. The stored status code stays APPROVED (it means
 * acknowledged): backups taken since 2026-12-01 hold it. The decide body takes
 * action ACKNOWLEDGE, and APPROVE from a tablet built before this change.
 *
 *  - An AHU item covers the AHU's COUNTED filters at the moment of
 *    acknowledgement (`covered_filter_ids`, frozen: a filter added later is not
 *    part of it, a FILTER item covers [filterId]).
 *  - Progress and completion follow ONE rule (fcr-cycle.ts): a covered filter is
 *    done when it has a COMPLETED FCR-reason cleaning after the acknowledgement.
 *  - A Super Admin's own request is acknowledged at once (operator rule
 *    2026-10-24, "SA own work not held"), recorded as superAdminExemptGates
 *    ['FCR_ACKNOWLEDGEMENT'] (rows before 2026-12-03 say 'FCR_APPROVAL').
 *  - Every refusal runs in assertCan* BEFORE the re-auth gate (validate before
 *    sign) and again in the write.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { auditLog } from '../../lib/audit.js';
import { requireRemark } from '../../lib/remarks.js';
import { rangeStartOrThrow, rangeEndOrThrow } from '../../lib/date-range-guard.js';
import { isSuperAdminOwnWork, superAdminExemptionFields } from '../../lib/super-admin-own-work.js';
import { notifyRequestRaised, notifyRequestDecided } from '../../lib/request-notify.js';
import { COUNTED_FILTER_WHERE } from '../assets/filter-workflow.js';
import type { RequestContext } from '../../types/context.js';
import { getFcrApprovalConfig, assertFcrRole, type FcrApprovalConfig } from './fcr-config.js';
import { coveredIdsOf, evaluateFcrItems, type FcrItemState } from './fcr-cycle.js';

export type FcrItemType = 'FILTER' | 'AHU';
export interface FcrItemInput { type: FcrItemType; filterId?: string; ahuId?: string }
export interface FcrRequestInput { items: FcrItemInput[]; remarks?: string }
/** ACKNOWLEDGE; APPROVE is the same decision from a tablet built before 2026-12-03. */
export interface FcrDecideInput { requestIds: string[]; action: 'ACKNOWLEDGE' | 'APPROVE' | 'REJECT'; remarks?: string }

/** The stored status of an acknowledged request (the code predates the word). */
export const FCR_ACKNOWLEDGED_STATUS = 'APPROVED';
const isAcknowledge = (action: FcrDecideInput['action']) => action === 'ACKNOWLEDGE' || action === 'APPROVE';
const statusWord = (status: string) => (status === FCR_ACKNOWLEDGED_STATUS ? 'acknowledged' : status.toLowerCase());

/** Requests and items a request can carry at once. */
export const FCR_MAX_ITEMS = 500;
const NAMES_IN_MESSAGE = 10;

// ─── Targets ───────────────────────────────────────────────────────────────

interface FilterTarget { id: string; name: string; ahuId: string | null }
interface AhuTarget { id: string; name: string; countedFilterIds: string[] }

/** The counted filters of each AHU (the one predicate, assets/filter-workflow.ts), sorted by name. */
async function countedFiltersOf(ahuIds: string[], db: Prisma.TransactionClient = prisma): Promise<Map<string, Array<{ id: string; name: string }>>> {
  const out = new Map<string, Array<{ id: string; name: string }>>();
  if (ahuIds.length === 0) return out;
  const rows = await db.assetInstance.findMany({
    where: { parentId: { in: ahuIds }, ...COUNTED_FILTER_WHERE },
    select: { id: true, name: true, parentId: true },
    orderBy: { name: 'asc' },
  });
  for (const r of rows) {
    const list = out.get(r.parentId!) ?? [];
    list.push({ id: r.id, name: r.name });
    out.set(r.parentId!, list);
  }
  return out;
}

const itemKey = (i: { type?: string; itemType?: string; filterId?: string | null; ahuId?: string | null }) =>
  ((i.type ?? i.itemType) === 'AHU' ? `AHU:${i.ahuId}` : `FILTER:${i.filterId}`);

/**
 * Validate and resolve what a request names: each FILTER a counted filter, each
 * AHU an active AHU with at least one counted filter (an AHU task with nothing to
 * clean could never be completed, nor honestly be called done). Duplicates in
 * the body collapse; a target that already has an OPEN request (pending, or
 * approved and not yet cleaned) is refused, so one filter never carries two
 * tasks for the same cleaning.
 */
async function resolveTargets(items: FcrItemInput[]) {
  const unique = new Map<string, FcrItemInput>();
  for (const i of items ?? []) {
    if (i?.type === 'FILTER' && i.filterId) unique.set(itemKey(i), { type: 'FILTER', filterId: i.filterId });
    else if (i?.type === 'AHU' && i.ahuId) unique.set(itemKey(i), { type: 'AHU', ahuId: i.ahuId });
    else throw new AppError(400, 'VALIDATION', 'Each item is { type: "FILTER", filterId } or { type: "AHU", ahuId }.');
  }
  const list = [...unique.values()];
  if (list.length === 0) throw new AppError(400, 'VALIDATION', 'Select at least one filter or AHU.');
  if (list.length > FCR_MAX_ITEMS) throw new AppError(400, 'VALIDATION', `A request can name at most ${FCR_MAX_ITEMS} filters or AHUs.`);

  const filterIds = list.filter((i) => i.type === 'FILTER').map((i) => i.filterId!);
  const ahuIds = list.filter((i) => i.type === 'AHU').map((i) => i.ahuId!);

  const filterRows = filterIds.length
    ? await prisma.assetInstance.findMany({ where: { id: { in: filterIds }, ...COUNTED_FILTER_WHERE }, select: { id: true, name: true, parentId: true } })
    : [];
  const filters = new Map<string, FilterTarget>(filterRows.map((f) => [f.id, { id: f.id, name: f.name, ahuId: f.parentId }]));
  const badFilters = filterIds.filter((id) => !filters.has(id));
  if (badFilters.length) {
    throw new AppError(400, 'FCR_TARGET_INVALID',
      `${badFilters.length} selected filter(s) cannot be requested: not found, retired, deactivated or not approved yet.`, { filterIds: badFilters });
  }

  const ahuRows = ahuIds.length ? await prisma.ahu.findMany({ where: { id: { in: ahuIds }, isActive: true }, select: { id: true, name: true } }) : [];
  const counted = await countedFiltersOf(ahuIds);
  const ahus = new Map<string, AhuTarget>(ahuRows.map((a) => [a.id, { id: a.id, name: a.name, countedFilterIds: (counted.get(a.id) ?? []).map((f) => f.id) }]));
  const badAhus = ahuIds.filter((id) => !ahus.has(id));
  if (badAhus.length) throw new AppError(400, 'FCR_TARGET_INVALID', `${badAhus.length} selected AHU(s) cannot be requested: not found or deactivated.`, { ahuIds: badAhus });
  const empty = [...ahus.values()].filter((a) => a.countedFilterIds.length === 0);
  if (empty.length) {
    throw new AppError(400, 'FCR_AHU_EMPTY', `${empty.map((a) => a.name).join(', ')} ${empty.length === 1 ? 'has' : 'have'} no approved active filters to clean.`, { ahuIds: empty.map((a) => a.id) });
  }

  // Open = pending, or acknowledged and not yet done. Same target twice is refused.
  const open = await prisma.fcrItem.findMany({
    where: {
      OR: [{ filterId: { in: filterIds } }, { ahuId: { in: ahuIds } }],
      AND: [{ OR: [{ request: { status: 'PENDING' } }, { request: { status: FCR_ACKNOWLEDGED_STATUS }, completedAt: null }] }],
    },
    select: { itemType: true, filterId: true, ahuId: true, request: { select: { requestNumber: true } } },
  });
  const clash = open.filter((o) => unique.has(itemKey(o)));
  if (clash.length) {
    const names = clash.map((o) => (o.itemType === 'AHU' ? ahus.get(o.ahuId!)?.name : filters.get(o.filterId!)?.name) ?? '?');
    throw new AppError(409, 'FCR_ALREADY_OPEN',
      `Already requested and not yet cleaned: ${names.slice(0, NAMES_IN_MESSAGE).join(', ')}${names.length > NAMES_IN_MESSAGE ? ` and ${names.length - NAMES_IN_MESSAGE} more` : ''} (${[...new Set(clash.map((o) => o.request.requestNumber))].join(', ')}).`,
      {
        // One element per clashing target: { type, filterId, ahuId, name, requestNumber } (the FCR page names them).
        open: clash.map((o, i) => ({ type: o.itemType, filterId: o.itemType === 'FILTER' ? o.filterId : null, ahuId: o.itemType === 'AHU' ? o.ahuId : null, name: names[i], requestNumber: o.request.requestNumber })),
      });
  }
  return { list, filters, ahus };
}

const targetName = (t: FcrItemInput, r: Awaited<ReturnType<typeof resolveTargets>>) =>
  (t.type === 'AHU' ? `AHU ${r.ahus.get(t.ahuId!)!.name}` : r.filters.get(t.filterId!)!.name);

function namesLine(names: string[]): string {
  return `${names.slice(0, NAMES_IN_MESSAGE).join(', ')}${names.length > NAMES_IN_MESSAGE ? ` and ${names.length - NAMES_IN_MESSAGE} more` : ''}`;
}

// ─── Request ───────────────────────────────────────────────────────────────

/** Every refusal of a new request, before the signature and again in the write. */
export async function assertCanRequest(ctx: RequestContext, input: FcrRequestInput) {
  const cfg = await getFcrApprovalConfig();
  assertFcrRole(ctx, cfg, 'request');
  const targets = await resolveTargets(input.items);
  const remarks = requireRemark(input.remarks);
  return { cfg, targets, remarks };
}

export async function createRequest(ctx: RequestContext, input: FcrRequestInput) {
  const { cfg, targets, remarks } = await assertCanRequest(ctx, input);
  const saOwn = isSuperAdminOwnWork(ctx);
  const names = targets.list.map((t) => targetName(t, targets));

  const request = await prisma.$transaction(async (tx) => {
    // request_number (FCR-000001) is the column default, from sequence fcr_seq.
    const now = new Date();
    // A Super Admin's own request is acknowledged now, so its AHU items are frozen now.
    const covered = saOwn ? await countedFiltersOf(targets.list.filter((t) => t.type === 'AHU').map((t) => t.ahuId!), tx) : null;
    const created = await tx.fcrRequest.create({
      data: {
        requestedBy: ctx.userSub, requestedByName: ctx.userId, requestRemarks: remarks, requestedAt: now,
        status: saOwn ? FCR_ACKNOWLEDGED_STATUS : 'PENDING',
        ...(saOwn ? { decidedBy: ctx.userSub, decidedByName: ctx.userId, decidedAt: now, superAdminExempt: true } : {}),
        items: {
          create: targets.list.map((t) => ({
            itemType: t.type,
            filterId: t.type === 'FILTER' ? t.filterId! : null,
            // A FILTER item records its AHU too: after a replacement the place is
            // found by the AHU's filters' lineage (assets/filter-slots.ts).
            ahuId: t.type === 'AHU' ? t.ahuId! : targets.filters.get(t.filterId!)!.ahuId,
            coveredFilterIds: !saOwn ? [] : t.type === 'FILTER' ? [t.filterId!] : (covered!.get(t.ahuId!) ?? []).map((f) => f.id),
          })),
        },
      },
      include: { items: true },
    });
    const exempt = superAdminExemptionFields(saOwn ? ['FCR_ACKNOWLEDGEMENT'] : []);
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      action: 'FCR_REQUESTED', targetType: 'fcr_request', targetId: created.id,
      afterValue: { name: created.requestNumber, requestNumber: created.requestNumber, status: created.status, items: created.items.map((i) => ({ itemType: i.itemType, filterId: i.filterId, ahuId: i.ahuId })), targets: names, ...exempt },
      reason: remarks,
    }, tx);
    if (saOwn) {
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
        action: 'FCR_ACKNOWLEDGED', targetType: 'fcr_request', targetId: created.id,
        afterValue: { name: created.requestNumber, requestNumber: created.requestNumber, status: FCR_ACKNOWLEDGED_STATUS, items: created.items.map((i) => ({ itemType: i.itemType, filterId: i.filterId, ahuId: i.ahuId, coveredFilterIds: i.coveredFilterIds })), ...exempt },
        reason: `${remarks} — acknowledged at once (a Super Admin's own request)`,
      }, tx);
    }
    return created;
  });

  if (!saOwn) {
    await notifyRequestRaised({
      module: 'FCR', approverRoles: cfg.approveRoles, createdBy: ctx.userId,
      title: `${request.requestNumber}: filter cleaning request needs acknowledgement`,
      message: `${ctx.userId} requested cleaning of ${namesLine(names)}. Reason: ${remarks}`,
      metadata: { requestId: request.id, requestNumber: request.requestNumber },
    });
  }
  // approvedAtOnce: the name a tablet built before 2026-12-03 reads.
  return { ...request, acknowledgedAtOnce: saOwn, approvedAtOnce: saOwn };
}

// ─── Decide ────────────────────────────────────────────────────────────────

/** Every refusal of a decision, before the signature and again in the write. */
export async function assertCanDecide(ctx: RequestContext, input: FcrDecideInput) {
  const cfg: FcrApprovalConfig = await getFcrApprovalConfig();
  assertFcrRole(ctx, cfg, 'approve');
  if (!['ACKNOWLEDGE', 'APPROVE', 'REJECT'].includes(input.action)) throw new AppError(400, 'VALIDATION', 'action is ACKNOWLEDGE or REJECT.');
  const ids = [...new Set(input.requestIds ?? [])];
  if (ids.length === 0) throw new AppError(400, 'VALIDATION', 'Select at least one request.');
  const rows = await prisma.fcrRequest.findMany({ where: { id: { in: ids } }, include: { items: true } });
  if (rows.length !== ids.length) {
    const found = new Set(rows.map((r) => r.id));
    throw new AppError(404, 'NOT_FOUND', 'Request not found.', { requestIds: ids.filter((id) => !found.has(id)) });
  }
  const notPending = rows.filter((r) => r.status !== 'PENDING');
  if (notPending.length) {
    throw new AppError(409, 'INVALID_STATUS', `Already acknowledged or rejected: ${notPending.map((r) => `${r.requestNumber} (${statusWord(r.status)})`).join(', ')}.`);
  }
  // No separation of duties (operator 2026-12-03): the requester may acknowledge or reject their own request.
  const remarks = requireRemark(input.remarks);
  if (isAcknowledge(input.action)) {
    // What each item will cover, checked now: a target that has gone since the request cannot be acknowledged.
    const ahuIds = rows.flatMap((r) => r.items.filter((i) => i.itemType === 'AHU').map((i) => i.ahuId!));
    const filterIds = rows.flatMap((r) => r.items.filter((i) => i.itemType === 'FILTER').map((i) => i.filterId!));
    const counted = await countedFiltersOf(ahuIds);
    const liveFilters = new Set((filterIds.length
      ? await prisma.assetInstance.findMany({ where: { id: { in: filterIds }, ...COUNTED_FILTER_WHERE }, select: { id: true } })
      : []).map((f) => f.id));
    const gone = rows.filter((r) => r.items.some((i) => (i.itemType === 'AHU' ? !(counted.get(i.ahuId!)?.length) : !liveFilters.has(i.filterId!))));
    if (gone.length) {
      throw new AppError(409, 'FCR_TARGET_INVALID',
        `${gone.map((r) => r.requestNumber).join(', ')}: a filter has been retired, deactivated or unapproved, or an AHU has no approved active filters left, since the request. It cannot be acknowledged: reject it and raise a new one.`);
    }
  }
  return { cfg, rows, remarks };
}

export async function decideRequests(ctx: RequestContext, input: FcrDecideInput) {
  const { rows, remarks } = await assertCanDecide(ctx, input);
  const acknowledge = isAcknowledge(input.action);
  const decided: Array<{ id: string; requestNumber: string; status: string; requestedBy: string; requestedByName: string }> = [];
  for (const r of rows) {
    const ok = await prisma.$transaction(async (tx) => {
      const now = new Date();
      const res = await tx.fcrRequest.updateMany({
        where: { id: r.id, status: 'PENDING' },
        data: { status: acknowledge ? FCR_ACKNOWLEDGED_STATUS : 'REJECTED', decidedBy: ctx.userSub, decidedByName: ctx.userId, decisionRemarks: remarks, decidedAt: now },
      });
      if (res.count === 0) return false; // decided concurrently
      let coveredByItem: Array<{ itemId: string; coveredFilterIds: string[] }> = [];
      if (acknowledge) {
        const counted = await countedFiltersOf(r.items.filter((i) => i.itemType === 'AHU').map((i) => i.ahuId!), tx);
        coveredByItem = r.items.map((i) => ({ itemId: i.id, coveredFilterIds: i.itemType === 'FILTER' ? [i.filterId!] : (counted.get(i.ahuId!) ?? []).map((f) => f.id) }));
        for (const c of coveredByItem) await tx.fcrItem.update({ where: { id: c.itemId }, data: { coveredFilterIds: c.coveredFilterIds } });
      }
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
        action: acknowledge ? 'FCR_ACKNOWLEDGED' : 'FCR_REJECTED', targetType: 'fcr_request', targetId: r.id,
        beforeValue: { status: 'PENDING' },
        afterValue: {
          name: r.requestNumber, requestNumber: r.requestNumber, status: acknowledge ? FCR_ACKNOWLEDGED_STATUS : 'REJECTED', requestedByName: r.requestedByName,
          ...(r.requestedBy === ctx.userSub ? { ownRequest: true } : {}),
          ...(acknowledge ? { items: coveredByItem } : {}),
        },
        reason: remarks,
      }, tx);
      return true;
    });
    if (ok) decided.push({ id: r.id, requestNumber: r.requestNumber, status: acknowledge ? FCR_ACKNOWLEDGED_STATUS : 'REJECTED', requestedBy: r.requestedBy, requestedByName: r.requestedByName });
  }
  for (const d of decided) {
    // Your own decision needs no message to yourself.
    if (d.requestedBy === ctx.userSub) continue;
    await notifyRequestDecided({
      module: 'FCR', decision: acknowledge ? 'APPROVED' : 'REJECTED', requesterUsername: d.requestedByName, createdBy: ctx.userId,
      title: `${d.requestNumber}: filter cleaning request ${acknowledge ? 'acknowledged' : 'rejected'}`,
      message: acknowledge
        ? `${ctx.userId} acknowledged your filter cleaning request ${d.requestNumber}. The cleaning tasks are in My Tasks. Remarks: ${remarks}`
        : `${ctx.userId} rejected your filter cleaning request ${d.requestNumber}. Nothing was added to My Tasks. Remarks: ${remarks}`,
      metadata: { requestId: d.id, requestNumber: d.requestNumber },
    });
  }
  return { processed: decided.length, results: decided.map((d) => ({ id: d.id, requestNumber: d.requestNumber, status: d.status })) };
}

// ─── Names + progress (list, tasks) ────────────────────────────────────────

type ItemRow = { id: string; requestId: string; itemType: string; filterId: string | null; ahuId: string | null; coveredFilterIds: unknown; completedAt: Date | null };

/** Names of every filter / AHU an item set refers to (covered places and their holders), with each AHU's area and block. */
async function namesFor(items: ItemRow[], states: Map<string, FcrItemState>) {
  const filterIds = new Set<string>();
  const ahuIds = new Set<string>();
  for (const i of items) {
    if (i.filterId) filterIds.add(i.filterId);
    if (i.ahuId) ahuIds.add(i.ahuId);
    for (const f of coveredIdsOf(i)) filterIds.add(f);
    for (const p of states.get(i.id)?.places ?? []) if (p.holderId) filterIds.add(p.holderId);
  }
  const filterRows = filterIds.size
    ? await prisma.assetInstance.findMany({ where: { id: { in: [...filterIds] } }, select: { id: true, name: true, parentId: true } })
    : [];
  for (const f of filterRows) if (f.parentId) ahuIds.add(f.parentId);
  const ahuRows = ahuIds.size
    ? await prisma.ahu.findMany({ where: { id: { in: [...ahuIds] } }, select: { id: true, name: true, areaId: true, blockId: true, area: { select: { name: true } }, block: { select: { name: true } } } })
    : [];
  return {
    filter: new Map(filterRows.map((f) => [f.id, f])),
    ahu: new Map(ahuRows.map((a) => [a.id, { id: a.id, name: a.name, areaId: a.areaId, areaName: a.area?.name ?? null, blockId: a.blockId, blockName: a.block?.name ?? null }])),
  };
}

/**
 * One item as the client sees it. Per place (THE rule, fcr-cycle.ts
 * evaluateFcrItems): the filter holding it today — a replacement is named with
 * the filter it replaced — done or to clean; a place whose filter was retired or
 * deleted without a replacement is "retired", not required and not counted.
 * Progress = places done / places still required.
 */
function itemView(i: ItemRow, names: Awaited<ReturnType<typeof namesFor>>, state: FcrItemState | undefined) {
  const filter = i.filterId ? names.filter.get(i.filterId) : undefined;
  const ahuId = i.ahuId ?? filter?.parentId ?? null;
  const ahu = ahuId ? names.ahu.get(ahuId) : undefined;
  const covered = coveredIdsOf(i);
  const filters = (state?.places ?? []).map((p) => {
    const shownId = p.holderId ?? p.placeId;
    const replaced = p.holderId != null && p.holderId !== p.placeId;
    return {
      filterId: shownId,
      filterName: names.filter.get(shownId)?.name ?? shownId,
      done: p.doneAt != null,
      cleanedAt: p.doneAt,
      retired: p.holderId == null,
      replacedFromId: replaced ? p.placeId : null,
      replacedFromName: replaced ? (names.filter.get(p.placeId)?.name ?? p.placeId) : null,
    };
  });
  return {
    // `type` is the request body's name for it (FCR page contract); `itemType` the column's.
    id: i.id, type: i.itemType, itemType: i.itemType, filterId: i.filterId, filterName: filter?.name ?? null,
    ahuId, ahuName: ahu?.name ?? null, areaId: ahu?.areaId ?? null, areaName: ahu?.areaName ?? null, blockId: ahu?.blockId ?? null, blockName: ahu?.blockName ?? null,
    coveredFilterIds: covered, completedAt: i.completedAt,
    progress: { done: state?.done ?? 0, total: state?.required ?? 0 },
    filters,
  };
}

// ─── List requests ─────────────────────────────────────────────────────────

export interface FcrListQuery { status?: string; from?: string; to?: string; page?: number; limit?: number }

export async function listRequests(q: FcrListQuery) {
  const where: Prisma.FcrRequestWhereInput = {};
  if (q.status) where.status = q.status; // schema enum: PENDING / APPROVED (= acknowledged) / REJECTED / COMPLETED
  if (q.from || q.to) {
    where.requestedAt = {
      ...(q.from ? { gte: rangeStartOrThrow(q.from, 'from') } : {}),
      ...(q.to ? { lte: rangeEndOrThrow(q.to, 'to') } : {}),
    };
  }
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 500);
  const page = Math.max(Number(q.page) || 1, 1);
  const [total, rows] = await Promise.all([
    prisma.fcrRequest.count({ where }),
    prisma.fcrRequest.findMany({ where, include: { items: true }, orderBy: { requestedAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
  ]);
  const allItems = rows.flatMap((r) => r.items);
  const states = await evaluateFcrItems(allItems, new Map(rows.map((r) => [r.id, r.status === FCR_ACKNOWLEDGED_STATUS || r.status === 'COMPLETED' ? r.decidedAt : null])));
  const names = await namesFor(allItems, states);
  const items = rows.map((r) => {
    const views = r.items.map((i) => itemView(i, names, states.get(i.id)));
    return {
      ...r,
      items: views,
      // Items done / items in the request (a request is COMPLETED when every item is).
      progress: { done: r.items.filter((i) => i.completedAt != null).length, total: r.items.length },
    };
  });
  return { items, total, page, limit };
}

// ─── My Tasks feed ─────────────────────────────────────────────────────────

/**
 * The FCR tasks for My Tasks (operator decision D4: every FILTER_OPERATE holder
 * and Super Admin). With no range: every OPEN task, plus tasks done in the last
 * 7 days. With a range: tasks acknowledged in it, open or done.
 */
export async function listTasks(q: { from?: string; to?: string }) {
  const RECENT_DONE_DAYS = 7;
  const where: Prisma.FcrItemWhereInput = q.from || q.to
    ? {
      request: {
        status: { in: [FCR_ACKNOWLEDGED_STATUS, 'COMPLETED'] },
        decidedAt: {
          ...(q.from ? { gte: rangeStartOrThrow(q.from, 'from') } : {}),
          ...(q.to ? { lte: rangeEndOrThrow(q.to, 'to') } : {}),
        },
      },
    }
    : {
      request: { status: { in: [FCR_ACKNOWLEDGED_STATUS, 'COMPLETED'] } },
      OR: [{ completedAt: null }, { completedAt: { gte: new Date(Date.now() - RECENT_DONE_DAYS * 86_400_000) } }],
    };
  const items = await prisma.fcrItem.findMany({
    where,
    include: { request: { select: { id: true, requestNumber: true, requestedByName: true, requestRemarks: true, decidedByName: true, decidedAt: true, decisionRemarks: true } } },
    orderBy: [{ completedAt: { sort: 'asc', nulls: 'first' } }, { request: { decidedAt: 'asc' } }],
  });
  const states = await evaluateFcrItems(items, new Map(items.map((i) => [i.requestId, i.request.decidedAt])));
  const names = await namesFor(items, states);
  return {
    tasks: items.map((i) => ({
      ...itemView(i, names, states.get(i.id)),
      requestId: i.request.id, requestNumber: i.request.requestNumber,
      requestedByName: i.request.requestedByName, requestRemarks: i.request.requestRemarks,
      acknowledgedByName: i.request.decidedByName, acknowledgedAt: i.request.decidedAt,
      // The names a tablet built before 2026-12-03 reads.
      approvedByName: i.request.decidedByName, approvedAt: i.request.decidedAt, decisionRemarks: i.request.decisionRemarks,
      // Done when stamped, or when the rule says so already (e.g. its last filters
      // were retired and no reconcile has stamped it yet).
      status: i.completedAt || states.get(i.id)?.complete ? 'done' as const : 'open' as const,
    })),
  };
}

// ─── Scope (FCR page dropdowns) ────────────────────────────────────────────

/**
 * Everything the FCR page can select (contract addition 2026-12-01): active AHUs
 * with area / block / running state, and their counted filters, each flagged
 * when it already has an open request. Served here so the page does not depend
 * on /api/hierarchy (ASSET_VIEW).
 */
export async function getScope() {
  const ahus = await prisma.ahu.findMany({
    where: { isActive: true },
    select: { id: true, name: true, areaId: true, blockId: true, runningState: true, area: { select: { name: true } }, block: { select: { name: true } } },
    orderBy: { name: 'asc' },
  });
  const counted = await countedFiltersOf(ahus.map((a) => a.id));
  const open = await prisma.fcrItem.findMany({
    where: { OR: [{ request: { status: 'PENDING' } }, { request: { status: FCR_ACKNOWLEDGED_STATUS }, completedAt: null }] },
    include: { request: { select: { status: true, decidedAt: true } } },
  });
  // A filter is on an open FCR when an open item holds it: a PENDING item for it
  // (a FILTER item, or an AHU item for its AHU — frozen only at acknowledgement, so
  // every counted filter of that AHU), or an acknowledged item one of whose places it holds
  // and has not cleaned yet (itself, or as a replacement; the one rule).
  const approved = open.filter((o) => o.request.status === FCR_ACKNOWLEDGED_STATUS);
  const states = await evaluateFcrItems(approved, new Map(approved.map((o) => [o.requestId, o.request.decidedAt])));
  const openFilters = new Set<string>();
  const openAhus = new Set<string>();
  for (const o of open) {
    if (o.itemType === 'AHU' && o.ahuId) openAhus.add(o.ahuId);
    if (o.request.status === 'PENDING') {
      if (o.itemType === 'AHU' && o.ahuId) for (const f of counted.get(o.ahuId) ?? []) openFilters.add(f.id);
      else if (o.filterId) openFilters.add(o.filterId);
    } else {
      for (const p of states.get(o.id)?.places ?? []) if (p.holderId && !p.doneAt) openFilters.add(p.holderId);
    }
  }
  return {
    ahus: ahus.map((a) => ({
      id: a.id, name: a.name, areaId: a.areaId, areaName: a.area?.name ?? null, blockId: a.blockId, blockName: a.block?.name ?? null,
      runningState: a.runningState, openFcr: openAhus.has(a.id),
    })),
    filters: ahus.flatMap((a) => (counted.get(a.id) ?? []).map((f) => ({ id: f.id, name: f.name, ahuId: a.id, openFcr: openFilters.has(f.id) }))),
  };
}
