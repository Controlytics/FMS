/**
 * Which AHUs a filter / hierarchy / RFID write touches, for the AHU-running gate
 * (AHU ON/OFF, operator 2026-12-01: "Once the AHU is on, no activity on its
 * filters should be allowed until the AHU is off").
 *
 * The gate itself (`assertAhusNotRunning`, modules/ahu-state) decides ON / OFF
 * and refuses with 409 AHU_RUNNING. This file only answers "which AHUs does this
 * request touch?", once, for every route of the assets / hierarchy / super-admin
 * console, so two routes cannot disagree about it. Everything resolves to AHU
 * ids, so ONE gate call names every running AHU (a move between two running
 * AHUs names both).
 *
 *  - a filter: its AHU (asset_instances.parent_id, the gate's own rule; a
 *    retired filter has none and passes);
 *  - a move: ALSO the AHU it is moved into;
 *  - a delete of an AHU / Area / Block: every AHU in the cascade, because the
 *    cascade deactivates their filters. A rename or status edit of an AHU /
 *    Area / Block is NOT gated: it touches no filter (lead decision Q4);
 *  - a create: the AHU it is created under (lead decision Q1).
 */
import type { FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { collectDescendantIds } from './helpers/descendant-collector.js';
import { assertAhusNotRunning, assertAhuNotRunningTx } from '../ahu-state/ahu-running-gate.js';

/** Refuse (409 AHU_RUNNING, naming every running one) when any of these AHUs is ON. */
export async function assertAhuIdsNotRunning(ahuIds: Array<string | null | undefined>): Promise<void> {
  const ids = [...new Set(ahuIds.filter((v): v is string => typeof v === 'string' && v.length > 0))];
  if (ids.length > 0) await assertAhusNotRunning({ ahuIds: ids });
}

/**
 * The same refusal INSIDE the write's transaction (2026-12-02, known limit "AHU
 * check vs transaction"): locks the AHU rows (id order) until commit, so an ON
 * approval cannot land between this check and the write. The route's check
 * before the signature stays (a refused request asks for no password); this one
 * closes the window between that check and the write. Call it before the
 * transaction's first audit row (lock order: ahu-running-gate.ts).
 */
export async function assertAhuIdsNotRunningTx(
  tx: Prisma.TransactionClient,
  ahuIds: Array<string | null | undefined>,
  opts: { lock?: 'share' | 'update' } = {},
): Promise<void> {
  const ids = [...new Set(ahuIds.filter((v): v is string => typeof v === 'string' && v.length > 0))];
  if (ids.length > 0) await assertAhuNotRunningTx(tx, { ahuIds: ids }, opts);
}

/**
 * A write on one filter that touches its filter_details row: takes the locks in
 * the house order (2026-12-02) — the filter_details row FOR UPDATE first, then
 * the filter's AHU (share), refusing 409 AHU_RUNNING when it is ON. The cycle
 * writes and the stage-approval decisions lock the filter row before the AHU; a
 * write taking them the other way round could deadlock with one of them behind
 * a queued ON approval.
 */
export async function lockFilterAndAssertAhuOffTx(tx: Prisma.TransactionClient, filterId: string): Promise<void> {
  await lockFiltersAndAssertAhusOffTx(tx, [filterId]);
}

/**
 * The same for a write on several filters (the Super Admin console's cycle /
 * event / retirement writes): their filter_details rows FOR UPDATE in id order,
 * then the AHUs they sit in plus `extraAhuIds` (an AHU a filter is restored
 * into), refusing 409 AHU_RUNNING when any is ON. Call it as the FIRST statement
 * of the transaction — before its first audit row.
 */
export async function lockFiltersAndAssertAhusOffTx(
  tx: Prisma.TransactionClient,
  filterIds: Array<string | null | undefined>,
  extraAhuIds: Array<string | null | undefined> = [],
): Promise<void> {
  const ids = [...new Set(filterIds.filter((v): v is string => typeof v === 'string' && v.length > 0))].sort();
  if (ids.length > 0) {
    await tx.$queryRaw`SELECT 1 FROM filter_details WHERE asset_instance_id = ANY(${ids}::uuid[]) ORDER BY asset_instance_id FOR UPDATE`;
  }
  await assertAhuIdsNotRunningTx(tx, [...(await ahuIdsOfFilters(ids, tx)), ...(await onlyAhuIds(extraAhuIds, tx))]);
}

/**
 * A preHandler for the Super Admin console, which signs in a preHandler of its
 * own (`requireDataEditReauth`): placed BEFORE it, a write on a filter of a
 * running AHU is refused with no password asked and no REAUTH row written.
 * Schema validation has run by then, so `req.body` / `req.params` are valid.
 */
export function ahuGatePreHandler(ahuIdsOf: (req: FastifyRequest) => Promise<Array<string | null | undefined>>) {
  return async (req: FastifyRequest): Promise<void> => {
    await assertAhuIdsNotRunning(await ahuIdsOf(req));
  };
}

/**
 * Every resolver below takes an optional `db` (2026-12-02): the write
 * transactions resolve the SAME AHU set through their own `tx` when they repeat
 * the gate inside the transaction (assertAhuNotRunningTx), so the pre-check and
 * the in-transaction check cannot disagree about which AHUs a write touches.
 */
type Db = Prisma.TransactionClient;

/** Only the ids that are AHUs (typed `ahus` rows), de-duplicated. */
export async function onlyAhuIds(ids: Array<string | null | undefined>, db: Db = prisma): Promise<string[]> {
  const want = [...new Set(ids.filter((v): v is string => typeof v === 'string' && v.length > 0))];
  if (want.length === 0) return [];
  const rows = await db.ahu.findMany({ where: { id: { in: want } }, select: { id: true } });
  return rows.map((r) => r.id);
}

/** The AHU each filter sits in (none for a retired / unknown / non-filter id). */
export async function ahuIdsOfFilters(filterIds: Array<string | null | undefined>, db: Db = prisma): Promise<string[]> {
  const want = [...new Set(filterIds.filter((v): v is string => typeof v === 'string' && v.length > 0))];
  if (want.length === 0) return [];
  const rows = await db.filter.findMany({ where: { id: { in: want } }, select: { id: true } });
  if (rows.length === 0) return [];
  const inst = await db.assetInstance.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: { parentId: true } });
  return onlyAhuIds(inst.map((i) => i.parentId), db);
}

/**
 * A write on one asset instance (PUT / PATCH / DELETE /api/assets/instances/:id,
 * the hierarchy filter routes, the Super Admin filter edit).
 *
 * `moveToAhuId`: the AHU a filter is being moved into (instances PUT `parentId`,
 * Super Admin `ahuId`). `cascade`: a delete, which reaches every AHU below a
 * Block / Area / AHU.
 */
export async function ahuIdsForInstanceWrite(
  id: string,
  opts: { moveToAhuId?: string | null; cascade?: boolean; descendantIds?: string[] } = {},
  db: Db = prisma,
): Promise<string[]> {
  if ((await db.filter.count({ where: { id } })) > 0) {
    // Sequential, not Promise.all: on an interactive transaction client the
    // queries run one at a time anyway.
    const own = await ahuIdsOfFilters([id], db);
    const target = await onlyAhuIds([opts.moveToAhuId], db);
    return [...new Set([...own, ...target])];
  }
  if (!opts.cascade) return [];
  // `descendantIds`: the cascade the delete itself will deactivate (assertCanDelete
  // collected it), so the in-transaction check locks exactly those AHUs.
  return onlyAhuIds([id, ...(opts.descendantIds ?? await collectDescendantIds(id))], db);
}

/** Removing a tag: the AHU of the filter that holds it (none when it is not on a filter). */
export async function ahuIdsForIdentifier(identifierId: string, db: Db = prisma): Promise<string[]> {
  const tag = await db.assetIdentifier.findUnique({ where: { id: identifierId }, select: { assetId: true } });
  return tag?.assetId ? ahuIdsOfFilters([tag.assetId], db) : [];
}
