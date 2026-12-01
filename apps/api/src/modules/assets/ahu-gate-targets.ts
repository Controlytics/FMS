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
import { prisma } from '../../lib/prisma.js';
import { collectDescendantIds } from './helpers/descendant-collector.js';
import { assertAhusNotRunning } from '../ahu-state/ahu-running-gate.js';

/** Refuse (409 AHU_RUNNING, naming every running one) when any of these AHUs is ON. */
export async function assertAhuIdsNotRunning(ahuIds: Array<string | null | undefined>): Promise<void> {
  const ids = [...new Set(ahuIds.filter((v): v is string => typeof v === 'string' && v.length > 0))];
  if (ids.length > 0) await assertAhusNotRunning({ ahuIds: ids });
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

/** Only the ids that are AHUs (typed `ahus` rows), de-duplicated. */
export async function onlyAhuIds(ids: Array<string | null | undefined>): Promise<string[]> {
  const want = [...new Set(ids.filter((v): v is string => typeof v === 'string' && v.length > 0))];
  if (want.length === 0) return [];
  const rows = await prisma.ahu.findMany({ where: { id: { in: want } }, select: { id: true } });
  return rows.map((r) => r.id);
}

/** The AHU each filter sits in (none for a retired / unknown / non-filter id). */
export async function ahuIdsOfFilters(filterIds: Array<string | null | undefined>): Promise<string[]> {
  const want = [...new Set(filterIds.filter((v): v is string => typeof v === 'string' && v.length > 0))];
  if (want.length === 0) return [];
  const rows = await prisma.filter.findMany({ where: { id: { in: want } }, select: { id: true } });
  if (rows.length === 0) return [];
  const inst = await prisma.assetInstance.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: { parentId: true } });
  return onlyAhuIds(inst.map((i) => i.parentId));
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
  opts: { moveToAhuId?: string | null; cascade?: boolean } = {},
): Promise<string[]> {
  if ((await prisma.filter.count({ where: { id } })) > 0) {
    const [own, target] = await Promise.all([ahuIdsOfFilters([id]), onlyAhuIds([opts.moveToAhuId])]);
    return [...new Set([...own, ...target])];
  }
  if (!opts.cascade) return [];
  return onlyAhuIds([id, ...(await collectDescendantIds(id))]);
}

/** Removing a tag: the AHU of the filter that holds it (none when it is not on a filter). */
export async function ahuIdsForIdentifier(identifierId: string): Promise<string[]> {
  const tag = await prisma.assetIdentifier.findUnique({ where: { id: identifierId }, select: { assetId: true } });
  return tag?.assetId ? ahuIdsOfFilters([tag.assetId]) : [];
}
