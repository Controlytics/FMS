/**
 * FCR — Filter Cleaning Request (operator 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md § B).
 *
 * A user of a configured request role selects single or many filters or AHUs and
 * asks for them to be cleaned. Since 2026-12-05 (operator: "for fcr also same
 * process" — no step between the request and the work) the request is OPEN at
 * once: every item is a cleaning task in My Tasks straight away, and the
 * configured RECEIVING roles (`fcr-approval.approveRoles`, the key predates the
 * word) are notified; the notification opens FCR → Requests, where each open
 * item has Clean. The stored status of an open request is APPROVED (backups taken
 * since 2026-12-01 hold that code).
 *
 *  - Reject (remarks mandatory, single or bulk; the requester may reject their
 *    own request, operator 2026-12-03) closes an open request, but only before
 *    its cleaning has started (409 FCR_CLEANING_STARTED): a cleaning already done
 *    or running for it must not end in a REJECTED request.
 *  - A request raised before 2026-12-05 and still waiting (PENDING; only from a
 *    restored backup) is opened by ACKNOWLEDGE, the old step (APPROVE from a
 *    tablet built before 2026-12-03); nothing else is acknowledged any more.
 *  - An AHU item covers the AHU's COUNTED filters when the request OPENS
 *    (`covered_filter_ids`, frozen: a filter added later is not part of it, a
 *    FILTER item covers [filterId]).
 *  - Progress and completion follow ONE rule (fcr-cycle.ts): a covered filter is
 *    done when it has a COMPLETED FCR-reason cleaning after the request opened
 *    (fcrOpenedAt: the request time; the acknowledgement time for a request
 *    acknowledged before 2026-12-05).
 *  - Every refusal runs in assertCan* BEFORE the re-auth gate (validate before
 *    sign) and again in the write.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { auditLog } from '../../lib/audit.js';
import { requireRemark } from '../../lib/remarks.js';
import { rangeStartOrThrow, rangeEndOrThrow } from '../../lib/date-range-guard.js';
import { notifyRequestRaised, notifyRequestDecided } from '../../lib/request-notify.js';
import { COUNTED_FILTER_WHERE } from '../assets/filter-workflow.js';
import type { RequestContext } from '../../types/context.js';
import { getFcrApprovalConfig, assertFcrRole, type FcrApprovalConfig } from './fcr-config.js';
import { coveredIdsOf, evaluateFcrItems, fcrOpenedAt, type FcrItemState } from './fcr-cycle.js';

export type FcrItemType = 'FILTER' | 'AHU';
export interface FcrItemInput { type: FcrItemType; filterId?: string; ahuId?: string }
export interface FcrRequestInput { items: FcrItemInput[]; remarks?: string }
/**
 * REJECT closes an open (or waiting) request. ACKNOWLEDGE opens a request still
 * waiting from before 2026-12-05; APPROVE is the same from a tablet built before
 * 2026-12-03.
 */
export interface FcrDecideInput { requestIds: string[]; action: 'ACKNOWLEDGE' | 'APPROVE' | 'REJECT'; remarks?: string }

/**
 * The stored status of an OPEN request: cleaning to do, in My Tasks. The code
 * predates the word (it meant approved, then acknowledged); kept so backups and
 * older tablets read the same rows.
 */
export const FCR_OPEN_STATUS = 'APPROVED';
const isAcknowledge = (action: FcrDecideInput['action']) => action === 'ACKNOWLEDGE' || action === 'APPROVE';
const STATUS_WORDS: Record<string, string> = { PENDING: 'waiting', APPROVED: 'open', COMPLETED: 'done', REJECTED: 'rejected' };
const statusWord = (status: string) => STATUS_WORDS[status] ?? status.toLowerCase();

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
 * the body collapse; a target that already has an OPEN request (open and not
 * yet cleaned, or waiting from before 2026-12-05) is refused, so one filter
 * never carries two tasks for the same cleaning.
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

  // Open = open (or waiting from before 2026-12-05) and not yet done. Same target twice is refused.
  const open = await prisma.fcrItem.findMany({
    where: {
      OR: [{ filterId: { in: filterIds } }, { ahuId: { in: ahuIds } }],
      AND: [{ OR: [{ request: { status: 'PENDING' } }, { request: { status: FCR_OPEN_STATUS }, completedAt: null }] }],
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
  const names = targets.list.map((t) => targetName(t, targets));

  const request = await prisma.$transaction(async (tx) => {
    // request_number (FCR-000001) is the column default, from sequence fcr_seq.
    // Open at once (operator 2026-12-05): what each AHU item covers is frozen now.
    const now = new Date();
    const covered = await countedFiltersOf(targets.list.filter((t) => t.type === 'AHU').map((t) => t.ahuId!), tx);
    // Checked again in the write: an AHU that lost its last counted filter since
    // the check before the signature would give an item that can never complete.
    const emptied = targets.list.filter((t) => t.type === 'AHU' && !(covered.get(t.ahuId!)?.length));
    if (emptied.length) {
      throw new AppError(400, 'FCR_AHU_EMPTY',
        `${emptied.map((t) => targets.ahus.get(t.ahuId!)!.name).join(', ')} ${emptied.length === 1 ? 'has' : 'have'} no approved active filters to clean.`,
        { ahuIds: emptied.map((t) => t.ahuId!) });
    }
    const created = await tx.fcrRequest.create({
      data: {
        requestedBy: ctx.userSub, requestedByName: ctx.userId, requestRemarks: remarks, requestedAt: now,
        // Open: no decision columns (decided_* are written only by a Reject, or
        // by the acknowledgement of a request from before 2026-12-05).
        status: FCR_OPEN_STATUS,
        items: {
          create: targets.list.map((t) => ({
            itemType: t.type,
            filterId: t.type === 'FILTER' ? t.filterId! : null,
            // A FILTER item records its AHU too: after a replacement the place is
            // found by the AHU's filters' lineage (assets/filter-slots.ts).
            ahuId: t.type === 'AHU' ? t.ahuId! : targets.filters.get(t.filterId!)!.ahuId,
            coveredFilterIds: t.type === 'FILTER' ? [t.filterId!] : (covered.get(t.ahuId!) ?? []).map((f) => f.id),
          })),
        },
      },
      include: { items: true },
    });
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      action: 'FCR_REQUESTED', targetType: 'fcr_request', targetId: created.id,
      afterValue: {
        name: created.requestNumber, requestNumber: created.requestNumber, status: created.status, openedAtOnce: true,
        items: created.items.map((i) => ({ itemType: i.itemType, filterId: i.filterId, ahuId: i.ahuId, coveredFilterIds: i.coveredFilterIds })),
        targets: names,
      },
      reason: remarks,
    }, tx);
    return created;
  });

  // The receiving roles: the cleaning is theirs to start (or to reject).
  await notifyRequestRaised({
    module: 'FCR', approverRoles: cfg.approveRoles, createdBy: ctx.userId,
    title: `${request.requestNumber}: filter cleaning requested`,
    // What to do comes before the reason: the message is clipped at 1000 characters.
    message: `${ctx.userId} requested cleaning of ${namesLine(names)}. Open FCR → Requests and clean ${names.length === 1 ? 'it' : 'them'} with the reason FCR (also in My Tasks). Reason: ${remarks}`,
    metadata: { requestId: request.id, requestNumber: request.requestNumber },
  });
  // acknowledgedAtOnce / approvedAtOnce: the names a tablet built before
  // 2026-12-05 reads to say "the cleaning is in My Tasks" — true for every request now.
  return { ...request, openedAtOnce: true, acknowledgedAtOnce: true, approvedAtOnce: true };
}

// ─── Decide ────────────────────────────────────────────────────────────────

type DecideRow = Prisma.FcrRequestGetPayload<{ include: { items: true } }>;

/** The items with an FCR cleaning running for them now (cleaning_cycles.fcr_item_id). */
async function runningFcrItemIds(itemIds: string[], db: Prisma.TransactionClient = prisma): Promise<Set<string>> {
  if (itemIds.length === 0) return new Set();
  const rows = await db.cleaningCycle.findMany({ where: { fcrItemId: { in: itemIds }, status: 'IN_PROGRESS' }, select: { fcrItemId: true } });
  return new Set(rows.map((c) => c.fcrItemId!).filter(Boolean));
}

/**
 * Why an OPEN request's cleaning has started, or null: an FCR cleaning for one of
 * its items is running, an item is complete, or a filter of it is done already.
 * Such a request can no longer be rejected (the work exists; it ends by being
 * finished). ONE rule: the Reject refusal and the list's `cleaningStarted`.
 */
function cleaningStartedWhy(
  r: { status: string; items: Array<{ id: string; completedAt: Date | null }> },
  running: Set<string>,
  states: Map<string, FcrItemState>,
): string | null {
  if (r.status !== FCR_OPEN_STATUS) return null;
  if (r.items.some((i) => running.has(i.id))) return 'a cleaning for it is in progress';
  if (r.items.some((i) => i.completedAt != null || (states.get(i.id)?.done ?? 0) > 0)) return 'filters are already cleaned for it';
  return null;
}

async function cleaningStarted(rows: DecideRow[], db: Prisma.TransactionClient = prisma): Promise<Array<{ requestId: string; requestNumber: string; why: string }>> {
  const open = rows.filter((r) => r.status === FCR_OPEN_STATUS);
  if (open.length === 0) return [];
  const items = open.flatMap((r) => r.items);
  const running = await runningFcrItemIds(items.map((i) => i.id), db);
  const states = await evaluateFcrItems(items, new Map(open.map((r) => [r.id, fcrOpenedAt(r)])), db);
  const out: Array<{ requestId: string; requestNumber: string; why: string }> = [];
  for (const r of open) {
    const why = cleaningStartedWhy(r, running, states);
    if (why) out.push({ requestId: r.id, requestNumber: r.requestNumber, why });
  }
  return out;
}

/** Every refusal of a decision, before the signature and again in the write. */
export async function assertCanDecide(ctx: RequestContext, input: FcrDecideInput) {
  const cfg: FcrApprovalConfig = await getFcrApprovalConfig();
  assertFcrRole(ctx, cfg, 'approve');
  if (!['ACKNOWLEDGE', 'APPROVE', 'REJECT'].includes(input.action)) {
    throw new AppError(400, 'VALIDATION', 'action is REJECT (or ACKNOWLEDGE, for a request waiting from before 5 Dec 2026).');
  }
  const ids = [...new Set(input.requestIds ?? [])];
  if (ids.length === 0) throw new AppError(400, 'VALIDATION', 'Select at least one request.');
  const rows = await prisma.fcrRequest.findMany({ where: { id: { in: ids } }, include: { items: true } });
  if (rows.length !== ids.length) {
    const found = new Set(rows.map((r) => r.id));
    throw new AppError(404, 'NOT_FOUND', 'Request not found.', { requestIds: ids.filter((id) => !found.has(id)) });
  }
  const acknowledge = isAcknowledge(input.action);
  // Reject: an open request, or one still waiting from before 2026-12-05.
  // Acknowledge: only one still waiting (every newer request is open at once).
  const refused = rows.filter((r) => (acknowledge ? r.status !== 'PENDING' : r.status !== 'PENDING' && r.status !== FCR_OPEN_STATUS));
  if (refused.length) {
    const list = refused.map((r) => `${r.requestNumber} (${statusWord(r.status)})`).join(', ');
    throw new AppError(409, 'INVALID_STATUS', acknowledge
      ? `Nothing to acknowledge: ${list}. A request is open for cleaning as soon as it is raised; only one waiting from before 5 Dec 2026 is acknowledged.`
      : `Already done or rejected: ${list}.`);
  }
  // No separation of duties (operator 2026-12-03): the requester may reject their own request.
  const remarks = requireRemark(input.remarks);
  if (acknowledge) {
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
  } else {
    const started = await cleaningStarted(rows);
    if (started.length) {
      throw new AppError(409, 'FCR_CLEANING_STARTED',
        `${started.map((x) => `${x.requestNumber} (${x.why})`).join(', ')}: the cleaning has started, so ${started.length === 1 ? 'it' : 'they'} can no longer be rejected. Finish the cleaning with the reason FCR.`,
        { requests: started });
    }
  }
  return { cfg, rows, remarks };
}

export async function decideRequests(ctx: RequestContext, input: FcrDecideInput) {
  const { rows, remarks } = await assertCanDecide(ctx, input);
  const acknowledge = isAcknowledge(input.action);
  const decided: Array<{ id: string; requestNumber: string; status: string; wasOpen: boolean; requestedBy: string; requestedByName: string }> = [];
  const skipped: Array<{ id: string; requestNumber: string; reason: string }> = [];
  for (const r of rows) {
    const outcome = await prisma.$transaction(async (tx) => {
      const now = new Date();
      // The request row first, FOR UPDATE: a cleaning start reads it under a SHARE lock
      // (fcr-cycle findOpenFcrItemForFilter), so a start in progress commits before the
      // check below, and a start after this waits and then finds the request closed.
      await tx.$queryRaw`SELECT id FROM fcr_requests WHERE id = ${r.id}::uuid FOR UPDATE`;
      // Checked again in the write: a cleaning may have started since the check before the signature.
      if (!acknowledge && (await cleaningStarted([r], tx)).length) return 'started' as const;
      const res = await tx.fcrRequest.updateMany({
        where: { id: r.id, status: r.status },
        data: { status: acknowledge ? FCR_OPEN_STATUS : 'REJECTED', decidedBy: ctx.userSub, decidedByName: ctx.userId, decisionRemarks: remarks, decidedAt: now },
      });
      if (res.count === 0) return 'changed' as const; // decided concurrently
      let coveredByItem: Array<{ itemId: string; coveredFilterIds: string[] }> = [];
      if (acknowledge) {
        const counted = await countedFiltersOf(r.items.filter((i) => i.itemType === 'AHU').map((i) => i.ahuId!), tx);
        coveredByItem = r.items.map((i) => ({ itemId: i.id, coveredFilterIds: i.itemType === 'FILTER' ? [i.filterId!] : (counted.get(i.ahuId!) ?? []).map((f) => f.id) }));
        for (const c of coveredByItem) await tx.fcrItem.update({ where: { id: c.itemId }, data: { coveredFilterIds: c.coveredFilterIds } });
      }
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
        action: acknowledge ? 'FCR_ACKNOWLEDGED' : 'FCR_REJECTED', targetType: 'fcr_request', targetId: r.id,
        beforeValue: { status: r.status },
        afterValue: {
          name: r.requestNumber, requestNumber: r.requestNumber, status: acknowledge ? FCR_OPEN_STATUS : 'REJECTED', requestedByName: r.requestedByName,
          ...(r.requestedBy === ctx.userSub ? { ownRequest: true } : {}),
          ...(acknowledge ? { items: coveredByItem } : {}),
        },
        reason: remarks,
      }, tx);
      return 'done' as const;
    });
    if (outcome === 'done') {
      decided.push({ id: r.id, requestNumber: r.requestNumber, status: acknowledge ? FCR_OPEN_STATUS : 'REJECTED', wasOpen: r.status === FCR_OPEN_STATUS, requestedBy: r.requestedBy, requestedByName: r.requestedByName });
    } else {
      skipped.push({ id: r.id, requestNumber: r.requestNumber, reason: outcome === 'started' ? 'Its cleaning started at the same moment.' : 'Decided by someone else at the same moment.' });
    }
  }
  for (const d of decided) {
    // Your own decision needs no message to yourself.
    if (d.requestedBy === ctx.userSub) continue;
    await notifyRequestDecided({
      module: 'FCR', decision: acknowledge ? 'APPROVED' : 'REJECTED', requesterUsername: d.requestedByName, createdBy: ctx.userId,
      title: `${d.requestNumber}: filter cleaning request ${acknowledge ? 'acknowledged' : 'rejected'}`,
      message: acknowledge
        ? `${ctx.userId} acknowledged your filter cleaning request ${d.requestNumber}. The cleaning tasks are in My Tasks. Remarks: ${remarks}`
        : `${ctx.userId} rejected your filter cleaning request ${d.requestNumber}. ${d.wasOpen ? 'Its cleaning is no longer in My Tasks.' : 'Nothing was added to My Tasks.'} Remarks: ${remarks}`,
      metadata: { requestId: d.id, requestNumber: d.requestNumber },
    });
  }
  return { processed: decided.length, results: decided.map((d) => ({ id: d.id, requestNumber: d.requestNumber, status: d.status })), skipped };
}

// ─── Names + progress (list, tasks) ────────────────────────────────────────

type ItemRow = { id: string; requestId: string; itemType: string; filterId: string | null; ahuId: string | null; coveredFilterIds: unknown; completedAt: Date | null };

/**
 * An AHU sits directly under a block (`blockId`) or under an area, and then its
 * block is the AREA's (`ahus.block_id` is NULL). Reading only `ahu.block` left the
 * FCR page's Block list without those blocks, and empty where every AHU has an area.
 */
const AHU_PLACE_SELECT = {
  area: { select: { name: true, block: { select: { id: true, name: true } } } },
  block: { select: { id: true, name: true } },
} as const;
type NamedNode = { id: string; name: string };
function blockOfAhu(a: { block: NamedNode | null; area: { block: NamedNode | null } | null }) {
  const block = a.block ?? a.area?.block ?? null;
  return { blockId: block?.id ?? null, blockName: block?.name ?? null };
}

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
    ? await prisma.ahu.findMany({ where: { id: { in: [...ahuIds] } }, select: { id: true, name: true, areaId: true, ...AHU_PLACE_SELECT } })
    : [];
  return {
    filter: new Map(filterRows.map((f) => [f.id, f])),
    ahu: new Map(ahuRows.map((a) => [a.id, { id: a.id, name: a.name, areaId: a.areaId, areaName: a.area?.name ?? null, ...blockOfAhu(a) }])),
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
  if (q.status) where.status = q.status; // schema enum: APPROVED (= open) / COMPLETED / REJECTED / PENDING (waiting, before 2026-12-05)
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
  const [states, running] = await Promise.all([
    evaluateFcrItems(allItems, new Map(rows.map((r) => [r.id, fcrOpenedAt(r)]))),
    runningFcrItemIds(allItems.filter((i) => i.completedAt == null).map((i) => i.id)),
  ]);
  const names = await namesFor(allItems, states);
  const items = rows.map((r) => {
    const views = r.items.map((i) => ({ ...itemView(i, names, states.get(i.id)), cleaningRunning: running.has(i.id) }));
    return {
      ...r,
      // When it opened for cleaning (null: waiting from before 2026-12-05, or rejected).
      openedAt: fcrOpenedAt(r),
      // An open request whose cleaning has started can no longer be rejected (the same rule as the refusal).
      cleaningStarted: cleaningStartedWhy(r, running, states) != null,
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
 * 7 days. With a range: tasks of requests that OPENED in it (fcrOpenedAt: the
 * request time; the acknowledgement time before 2026-12-05), open or done.
 */
export async function listTasks(q: { from?: string; to?: string }) {
  const RECENT_DONE_DAYS = 7;
  const range = q.from || q.to
    ? { ...(q.from ? { gte: rangeStartOrThrow(q.from, 'from') } : {}), ...(q.to ? { lte: rangeEndOrThrow(q.to, 'to') } : {}) }
    : null;
  const where: Prisma.FcrItemWhereInput = range
    ? {
      request: {
        status: { in: [FCR_OPEN_STATUS, 'COMPLETED'] },
        // fcrOpenedAt in SQL: decided_at when acknowledged (before 2026-12-05), else requested_at.
        OR: [{ decidedAt: range }, { decidedAt: null, requestedAt: range }],
      },
    }
    : {
      request: { status: { in: [FCR_OPEN_STATUS, 'COMPLETED'] } },
      OR: [{ completedAt: null }, { completedAt: { gte: new Date(Date.now() - RECENT_DONE_DAYS * 86_400_000) } }],
    };
  const items = await prisma.fcrItem.findMany({
    where,
    include: { request: { select: { id: true, requestNumber: true, status: true, requestedByName: true, requestedAt: true, requestRemarks: true, decidedByName: true, decidedAt: true, decisionRemarks: true } } },
    orderBy: [{ completedAt: { sort: 'asc', nulls: 'first' } }, { request: { requestedAt: 'asc' } }],
  });
  const states = await evaluateFcrItems(items, new Map(items.map((i) => [i.requestId, fcrOpenedAt(i.request)])));
  const names = await namesFor(items, states);
  return {
    tasks: items.map((i) => ({
      ...itemView(i, names, states.get(i.id)),
      requestId: i.request.id, requestNumber: i.request.requestNumber,
      requestedByName: i.request.requestedByName, requestedAt: i.request.requestedAt, requestRemarks: i.request.requestRemarks,
      openedAt: fcrOpenedAt(i.request),
      // Only a request acknowledged before 2026-12-05 has these (a newer one opens at once).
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
    select: { id: true, name: true, areaId: true, runningState: true, ...AHU_PLACE_SELECT },
    orderBy: { name: 'asc' },
  });
  const counted = await countedFiltersOf(ahus.map((a) => a.id));
  const open = await prisma.fcrItem.findMany({
    where: { OR: [{ request: { status: 'PENDING' } }, { request: { status: FCR_OPEN_STATUS }, completedAt: null }] },
    include: { request: { select: { status: true, decidedAt: true, requestedAt: true } } },
  });
  // A filter is on an open FCR when an open item holds it: a PENDING item for it
  // (waiting from before 2026-12-05: a FILTER item, or an AHU item for its AHU —
  // not frozen yet, so every counted filter of that AHU), or an open item one of
  // whose places it holds and has not cleaned yet (itself, or as a replacement; the one rule).
  const opened = open.filter((o) => o.request.status === FCR_OPEN_STATUS);
  const states = await evaluateFcrItems(opened, new Map(opened.map((o) => [o.requestId, fcrOpenedAt(o.request)])));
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
      id: a.id, name: a.name, areaId: a.areaId, areaName: a.area?.name ?? null, ...blockOfAhu(a),
      runningState: a.runningState, openFcr: openAhus.has(a.id),
    })),
    filters: ahus.flatMap((a) => (counted.get(a.id) ?? []).map((f) => ({ id: f.id, name: f.name, ahuId: a.id, openFcr: openFilters.has(f.id) }))),
  };
}
