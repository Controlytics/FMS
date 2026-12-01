import { apiClient } from './api-client';
import { cacheData, getCachedData, getCachedFilters } from './offline-store';
import { announceAhuRunning, ahuRunningError, type RunningAhu } from './ahu-running-events';

/**
 * Offline mirror of which AHUs are switched ON (2026-12-01, AHU ON/OFF).
 *
 * Online, the server refuses any write to a filter of an ON AHU with 409
 * `AHU_RUNNING`, and the api-client raises the popup. Offline there is no 409:
 * the tablet answers the same question from this cache, refuses the scan, and
 * raises the SAME popup. Nothing is queued for a refused filter.
 *
 * The cache is only ever a copy of `GET /api/ahu-state/running-map`
 * (`{ [ahuId]: 'ON' | 'OFF' }`), refreshed whenever the tablet is online, like
 * `pm-pending-cache.ts`. A filter's AHU is its `parentId` in the cached
 * instance rows (the same rule as the server's gate: `asset_instances.parent_id`),
 * and the AHU's name comes from those rows too.
 *
 * Staleness, and which way it fails:
 *   - an AHU switched ON since the last refresh → not refused offline. The
 *     replay is applied and the server records it (`replayExemptGates:
 *     AHU_RUNNING`), so the record says the gate was skipped; it is never silent.
 *   - an AHU switched OFF since the last refresh → refused until the tablet is
 *     online again and refreshes.
 *   - no map cached at all, or an unknown filter / AHU → not refused. Blocking all
 *     offline cleaning because a cache is missing would stop real work, and every
 *     AHU starts OFF (operator decision D1).
 */

const CACHE_KEY = 'ahu-running-map';
/** Kept for a day, like the other offline gate caches; offline reads ignore expiry anyway. */
const TTL_MS = 24 * 60 * 60 * 1000;

export type AhuRunningMap = Record<string, 'ON' | 'OFF'>;

/** Keep only well-formed entries: a malformed server reply must not refuse anything. */
function cleanMap(raw: unknown): AhuRunningMap {
  const out: AhuRunningMap = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, state] of Object.entries(raw as Record<string, unknown>)) {
    if (state === 'ON' || state === 'OFF') out[id] = state;
  }
  return out;
}

/**
 * Pull the map and store it. Call while ONLINE. Never throws: a failed refresh
 * leaves the previous snapshot in place. Returns the fresh map, or null.
 */
export async function refreshAhuRunningCache(): Promise<AhuRunningMap | null> {
  try {
    const map = cleanMap(await apiClient.get<AhuRunningMap>('/api/ahu-state/running-map'));
    await cacheData(CACHE_KEY, map, TTL_MS);
    return map;
  } catch {
    return null;
  }
}

/** The cached map, or an empty one when nothing has been cached yet. */
export async function getCachedAhuRunningMap(): Promise<AhuRunningMap> {
  try {
    return cleanMap(await getCachedData<AhuRunningMap>(CACHE_KEY));
  } catch {
    return {};
  }
}

interface InstanceRow {
  id?: string;
  name?: string | null;
  parentId?: string | null;
  ahuId?: string | null;
}

/**
 * Pure: the ON AHU above each filter, keyed by filter id. Filters whose AHU is
 * OFF, unknown or missing from the map are left out.
 */
export function runningAhusForFilters(
  filterIds: string[],
  map: AhuRunningMap,
  rows: InstanceRow[],
): Map<string, RunningAhu> {
  const out = new Map<string, RunningAhu>();
  if (filterIds.length === 0 || Object.keys(map).length === 0) return out;
  const byId = new Map<string, InstanceRow>();
  for (const r of rows) if (r?.id) byId.set(r.id, r);
  for (const filterId of filterIds) {
    const row = byId.get(filterId);
    const ahuId = row?.parentId ?? row?.ahuId ?? null;
    if (!ahuId || map[ahuId] !== 'ON') continue;
    out.set(filterId, { id: ahuId, name: byId.get(ahuId)?.name || ahuId });
  }
  return out;
}

/** The ON AHU above each of these filters, from the cache. */
export async function getCachedRunningAhusForFilters(filterIds: string[]): Promise<Map<string, RunningAhu>> {
  if (filterIds.length === 0) return new Map();
  const map = await getCachedAhuRunningMap();
  if (Object.keys(map).length === 0) return new Map();
  let rows: InstanceRow[] = [];
  try { rows = (await getCachedFilters()) as InstanceRow[]; } catch { rows = []; }
  return runningAhusForFilters(filterIds, map, rows);
}

/** The distinct AHUs of a filter → AHU map, in first-seen order. */
export function distinctAhus(byFilter: Map<string, RunningAhu>): RunningAhu[] {
  const seen = new Map<string, RunningAhu>();
  for (const a of byFilter.values()) if (!seen.has(a.id)) seen.set(a.id, a);
  return [...seen.values()];
}

/**
 * The offline refusal: when any of these filters sits under an AHU the cache
 * says is ON, raise the popup and throw the same error shape the server's 409
 * produces (`isAhuRunningError` recognises it). Nothing has been written or
 * queued when it throws. Resolves quietly otherwise.
 */
export async function refuseOfflineIfAhuRunning(filterIds: string[]): Promise<void> {
  const running = await getCachedRunningAhusForFilters(filterIds);
  if (running.size === 0) return;
  const ahus = distinctAhus(running);
  announceAhuRunning({ ahus, offline: true });
  throw ahuRunningError(ahus);
}
