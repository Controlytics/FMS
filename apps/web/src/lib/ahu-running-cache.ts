import { apiClient } from './api-client';
import { cacheData, getCachedData, getCachedFilters } from './offline-store';
import { announceAhuRunning, ahuRunningError, AHU_RUNNING_MESSAGE, type RunningAhu } from './ahu-running-events';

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
 *     AHU starts OFF (operator decision D1). A device that has NEVER been online
 *     with this build therefore cannot refuse anything (it has nothing to go by).
 *
 * 2026-12-02 (operator: "before going offline check the AHUs status ON or OFF;
 * offline also stop all activities when the AHU is ON"): the map is saved WITH
 * the time it was saved (`savedAt`), so the offline popup can say how old the
 * answer is, and it is kept fresh while there is a network — every 30 s in the
 * tablet shell and on the web Filter Operations page
 * (`use-ahu-running-refresh.ts`), on every full offline sync
 * (`offline-sync-service.ts`) and after every queue drain. The last map is used
 * offline however old it is: `getCachedData` applies no expiry while the device
 * is offline, so a tablet offline for more than the 24 h TTL still refuses a
 * filter of an AHU that was ON when the map was saved (it never fails open
 * because the map got old).
 */

const CACHE_KEY = 'ahu-running-map';
/** Kept for a day, like the other offline gate caches; offline reads ignore expiry anyway. */
const TTL_MS = 24 * 60 * 60 * 1000;
/** How often a page that can work offline re-reads the map while online (2026-12-02). */
export const AHU_RUNNING_REFRESH_MS = 30_000;

export type AhuRunningMap = Record<string, 'ON' | 'OFF'>;

/** The cached map and when this device saved it (null for a map saved before 2026-12-02). */
export interface AhuRunningSnapshot {
  map: AhuRunningMap;
  savedAt: string | null;
}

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
 * Pure: the ONE reader of the stored row, for both shapes it can have
 * (2026-12-02). Since 2026-12-02 the row is `{ map, savedAt }`; a device that
 * ran the 2026-12-01 build holds the bare map. Reading the new row through the
 * old path would see no 'ON' entry and refuse nothing (fail open), so every
 * read goes through here. Null when nothing usable is stored.
 */
export function readAhuRunningSnapshot(raw: unknown): AhuRunningSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (row.map && typeof row.map === 'object' && !Array.isArray(row.map) && typeof row.savedAt === 'string') {
    return { map: cleanMap(row.map), savedAt: Number.isNaN(Date.parse(row.savedAt)) ? null : row.savedAt };
  }
  // The 2026-12-01 shape: the map itself, with no time.
  return { map: cleanMap(raw), savedAt: null };
}

/**
 * ONE request at a time (2026-12-02): the shell poll, the operations page, a
 * batch submit and the full sync can all ask within the same second; they share
 * the request in flight instead of each sending one.
 */
let inFlight: Promise<AhuRunningMap> | null = null;

/**
 * Pull the map, store it with the time it was saved, and return it. Call while
 * ONLINE. THROWS when the read or the write fails (the full sync records the
 * failure and notes a server error for its back-off); the previous snapshot
 * stays in place.
 */
export function fetchAndStoreAhuRunningMap(): Promise<AhuRunningMap> {
  if (inFlight) return inFlight;
  const run = (async () => {
    const map = cleanMap(await apiClient.get<AhuRunningMap>('/api/ahu-state/running-map'));
    await cacheData(CACHE_KEY, { map, savedAt: new Date().toISOString() } satisfies AhuRunningSnapshot, TTL_MS);
    return map;
  })();
  inFlight = run;
  const clear = () => { if (inFlight === run) inFlight = null; };
  run.then(clear, clear);
  return run;
}

/**
 * Pull the map and store it. Call while ONLINE. Never throws: a failed refresh
 * leaves the previous snapshot in place (the caller then reads that one, or the
 * server judges). Returns the fresh map, or null.
 */
export async function refreshAhuRunningCache(): Promise<AhuRunningMap | null> {
  try {
    return await fetchAndStoreAhuRunningMap();
  } catch {
    return null;
  }
}

/** The cached map with its saved time, or null when nothing has been cached (or the store cannot be read). */
export async function getAhuRunningSnapshot(): Promise<AhuRunningSnapshot | null> {
  try {
    return readAhuRunningSnapshot(await getCachedData<unknown>(CACHE_KEY));
  } catch {
    return null;
  }
}

/** The cached map, or an empty one when nothing has been cached yet. */
export async function getCachedAhuRunningMap(): Promise<AhuRunningMap> {
  return (await getAhuRunningSnapshot())?.map ?? {};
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
 * The popup text when the refused write began ONLINE and its link dropped
 * mid-request (2026-12-02, use-offline.ts executeOrQueue): the request may have
 * reached the server, which judged it with its own AHU gate. Never "nothing was
 * recorded" — that could hide work the server did record.
 */
export const AHU_RUNNING_LINK_DROPPED_MESSAGE =
  `${AHU_RUNNING_MESSAGE} The connection dropped while this was being sent, so it was NOT queued on this device. `
  + 'If the server received it first, the server decided it with its own AHU check — look at this filter once you are back online.';

/**
 * The offline refusal: when any of these filters sits under an AHU the cache
 * says is ON, raise the popup and throw the same error shape the server's 409
 * produces (`isAhuRunningError` recognises it). Nothing has been written or
 * queued on this device when it throws. Resolves quietly otherwise.
 *
 * `linkDroppedMidRequest` (2026-12-02): the write was sent online and the link
 * dropped — the popup and the error say it may be recorded on the server, and
 * the error carries `connectionInfo.mayBeRecorded: true` for the page's own line.
 */
export async function refuseOfflineIfAhuRunning(
  filterIds: string[],
  opts: { linkDroppedMidRequest?: boolean } = {},
): Promise<void> {
  const running = await getCachedRunningAhusForFilters(filterIds);
  if (running.size === 0) return;
  const ahus = distinctAhus(running);
  if (opts.linkDroppedMidRequest) {
    announceAhuRunning({ ahus, offline: true, message: AHU_RUNNING_LINK_DROPPED_MESSAGE });
    const err = ahuRunningError(ahus, AHU_RUNNING_LINK_DROPPED_MESSAGE);
    throw Object.assign(err, { connectionInfo: { ...err.connectionInfo, mayBeRecorded: true } });
  }
  announceAhuRunning({ ahus, offline: true });
  throw ahuRunningError(ahus);
}
