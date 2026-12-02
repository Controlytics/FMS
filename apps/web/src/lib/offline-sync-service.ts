/**
 * Offline Sync Service — Caches ALL master data needed for offline filter operations.
 * Called once after login while online. Stores everything in IndexedDB.
 *
 * Data cached (in this order):
 * 1. AHU running states (which AHUs are ON — 2026-12-02, first so a hard
 *    failure later in the run cannot skip it)
 * 2. Templates
 * 3. Filter instances (all active, non-retired)
 * 4. Filter states (current-state for each filter — pipeline, cycle, equipment, checklists)
 * 5. Cleaning reasons
 * 6. Equipment groups with instruments
 * 7. Identifier map (RFID/barcode → filterId)
 * 8. PM due tasks
 * 9. Checklist profiles with questions
 * 10. Cleaning profiles (which block has which profile)
 *
 * Load discipline (F-04, production-readiness 2026-11-17, fixed 2026-12-02):
 * the tablet runs this on open, on every return to the foreground and after
 * every queue drain, and before this fix each call was a fresh run — two
 * triggers in the same second downloaded everything twice — and a failed
 * `/batch-states` (e.g. a 503 under load) sent ~3,000 sequential
 * `/current-state` calls from every tablet, exactly when the server was already
 * overloaded. Now:
 *   - ONE run at a time: a second caller joins the run in flight and receives
 *     its progress (it is not ignored — the wrapper's "Syncing…" chip must
 *     still finish);
 *   - after a run that met a server error (HTTP 5xx) the next run waits
 *     (30 s, doubling to at most 5 min; a run with no 5xx resets it). A call
 *     inside that window sends nothing and reports "Sync postponed". Network
 *     errors (no HTTP answer) never start a back-off: they cost the server
 *     nothing, and the reconnect sync must not be postponed by them;
 *   - the per-filter fallback is KEPT (removing it would change what a tablet
 *     can do offline after a failed sync — an operator decision), but only for
 *     filters with NO cached state row (of any age), two at a time, and it
 *     stops at the first 5xx or network error.
 */

import { apiClient } from './api-client';
import { ALL_ROWS } from './page-size';
import { fetchAndStoreAhuRunningMap } from './ahu-running-cache';
import {
  cacheData,
  getCachedFilterStateIds,
  cacheFilters,
  // A-01 coupled-cluster Step 2 (2026-05-29): typed-kind caches populated
  // alongside the legacy mixed `filters` store. New consumers will read
  // from these typed stores; existing carve-out consumers continue with the
  // legacy mixed cache until they migrate (Steps 3-6).
  cacheBlocks,
  cacheAreas,
  cacheAhus,
  cacheFiltersTyped,
  deleteFilterStatesExcept,
  getAllOperations,
  getPendingTombstones,
} from './offline-store';
import { withDerivedPendingChecklist } from './offline-cache';

/** One entry of the cached tag → filter map. */
export type IdentifierMapEntry = { filterId: string; filterName: string; approvalStatus?: string | null };

/**
 * THE identifier → filter map builder (M53, 2026-10-19). Three copies existed
 * (this sync, mobile-operations, mobile-wrapper) and whichever wrote the
 * `identifier-map` cache last won. This copy also dropped `approvalStatus`, so
 * after a full sync the offline not-yet-approved gate saw `undefined` and let
 * the filter through.
 *
 * A tag stays bound to a RETIRED filter on purpose (retire() keeps it, §11
 * evidence), so `/api/assets/identifiers` keeps returning it. A retired or
 * deactivated holder is therefore left out of the map — an offline scan of that
 * tag must read "not found", not resolve to a filter that can no longer be
 * cleaned. `keepFilterIds` names filters that still have unsynced queued work:
 * those keep their entry, so queued work is never stranded.
 */
export function buildIdentifierMap(
  identifiers: any[],
  keepFilterIds?: ReadonlySet<string>,
): Record<string, IdentifierMapEntry> {
  const list = Array.isArray(identifiers) ? identifiers : [];
  const map: Record<string, IdentifierMapEntry> = {};
  for (const ident of list) {
    if (!ident?.identifierValue || !ident.assetId) continue;
    const holderGone = !!ident.asset && (ident.asset.status === 'Retired' || ident.asset.isActive === false);
    if (holderGone && !keepFilterIds?.has(ident.assetId)) continue;
    const entry: IdentifierMapEntry = {
      filterId: ident.assetId,
      filterName: ident.asset?.name || ident.assetId,
      approvalStatus: ident.asset?.approvalStatus ?? null,
    };
    map[ident.identifierValue] = entry;
    map[ident.identifierValue.toUpperCase()] = entry;
    map[ident.identifierValue.toLowerCase()] = entry;
  }
  return map;
}

/**
 * Filters that still have work on this tablet the server has not accepted —
 * any owner (the queue is owner-scoped, but a cache row is shared), any status
 * except `synced`. Their cached read data must survive an eviction: replay and
 * executeOrQueue read `tapeVersion` from `filter-state-<id>`.
 */
export async function filterIdsWithUnsyncedWork(): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const op of await getAllOperations()) {
    if (op.status !== 'synced' && op.filterId) ids.add(op.filterId);
  }
  try {
    for (const t of await getPendingTombstones()) {
      const fid = (t.payload as any)?.filterId;
      if (typeof fid === 'string') ids.add(fid);
    }
  } catch { /* tombstones store unreadable — operations above already protect the queue */ }
  return ids;
}

export interface SyncProgress {
  step: string;
  current: number;
  total: number;
  done: boolean;
  error?: string;
  /** Audit 2026-05-04 fix #2: list of steps that soft-failed (caught
   * exception but advanced anyway). Populated only on the final `done`
   * progress event so the caller can render "Synced with warnings: …"
   * instead of a misleading green check. */
  partialFailures?: string[];
}

type ProgressCallback = (progress: SyncProgress) => void;

const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours (offline data should last a full shift)

async function cacheItem(key: string, data: any) {
  await cacheData(key, data, CACHE_TTL);
}

const SYNC_STEPS = [
  'Syncing AHU status...',
  'Syncing templates...',
  'Syncing filters...',
  'Syncing filter states...',
  'Syncing cleaning reasons...',
  'Syncing equipment groups...',
  'Syncing identifiers...',
  'Syncing PM schedules...',
  'Syncing checklist profiles...',
  'Syncing cleaning profiles...',
] as const;

/** F-04 (2026-12-02): first wait after a run that met a server error; doubles per such run. */
export const SYNC_BACKOFF_BASE_MS = 30_000;
/** F-04 (2026-12-02): the longest wait between runs while the server keeps erroring. */
export const SYNC_BACKOFF_MAX_MS = 5 * 60_000;
/** F-04 (2026-12-02): per-filter `/current-state` requests in flight at once on the fallback path. */
export const STATE_FALLBACK_CONCURRENCY = 2;

/** An HTTP 5xx answer (the api-client puts the status on the error). */
export function isServerError(err: unknown): boolean {
  const status = (err as { status?: unknown } | null | undefined)?.status;
  return typeof status === 'number' && status >= 500;
}

/** A failure with no HTTP answer at all (the request never reached the server, or the link dropped). */
function isNoAnswer(err: unknown): boolean {
  return typeof (err as { status?: unknown } | null | undefined)?.status !== 'number';
}

/** The wait before the next run after `serverErrorRuns` consecutive runs that met a 5xx. */
export function syncBackoffMs(serverErrorRuns: number): number {
  if (serverErrorRuns <= 0) return 0;
  return Math.min(SYNC_BACKOFF_BASE_MS * 2 ** (serverErrorRuns - 1), SYNC_BACKOFF_MAX_MS);
}

/**
 * True when a paged list answer holds FEWER rows than its `total`, i.e. it is
 * one page, not the whole list (F-20, 2026-12-02). A cache that offline code
 * reads as "every row" (checklist-profiles) must never be overwritten by one.
 */
export function isPartialList(res: unknown): boolean {
  const r = res as { data?: unknown; total?: unknown } | null | undefined;
  return Array.isArray(r?.data) && typeof r?.total === 'number' && r.data.length < r.total;
}

/**
 * Runs `worker` over `items`, `concurrency` at a time, in order. A failure
 * counts as a miss; when `stopOn(err)` says so, no further item is started
 * (those already running finish). `skipped` = items never started.
 */
export async function runPaced<T>(
  items: readonly T[],
  worker: (item: T) => Promise<void>,
  concurrency: number,
  stopOn: (err: unknown) => boolean,
): Promise<{ done: number; misses: number; skipped: number; stopped: boolean }> {
  let next = 0;
  let done = 0;
  let misses = 0;
  let stopped = false;
  const lane = async () => {
    while (!stopped && next < items.length) {
      const item = items[next++];
      try {
        await worker(item);
        done++;
      } catch (err) {
        misses++;
        if (stopOn(err)) stopped = true;
      }
    }
  };
  const lanes = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  await Promise.all(Array.from({ length: lanes }, lane));
  return { done, misses, skipped: items.length - next, stopped };
}

interface SyncRun {
  promise: Promise<boolean>;
  listeners: Set<ProgressCallback>;
  last: SyncProgress | null;
  /** The session the run reads as (its requests carry this token). */
  token: string | null;
}

/** The session whose token signs the requests (the api-client reads the same key). */
function currentSessionToken(): string | null {
  try { return sessionStorage.getItem('access_token'); } catch { return null; }
}

/** The run in flight, if any (single-flight, F-04). */
let currentRun: SyncRun | null = null;
/** Consecutive finished runs that met a 5xx, and the time before which no new run starts. */
let serverErrorRuns = 0;
let postponedUntil = 0;
/** The last event of the last finished run — what a postponed call reports. */
let lastFinal: SyncProgress | null = null;

/** Test hook: forget the run in flight and the back-off (module state outlives a test). */
export function __resetOfflineSyncForTest(): void {
  currentRun = null;
  serverErrorRuns = 0;
  postponedUntil = 0;
  lastFinal = null;
}

/**
 * Full sync — fetches and caches ALL data needed for offline operations.
 * Call this after login while online.
 * Returns true if all data was synced successfully.
 *
 * F-04 (2026-12-02): single-flight + back-off (see the file header). A caller
 * that joins a run in flight gets that run's latest progress at once, every
 * later event, and the run's result. A call during the back-off window touches
 * nothing and returns false with ONE event: "Sync postponed …", carrying the
 * last run's `done` / `partialFailures` (the cache still holds what that run
 * left, so the chip keeps saying so).
 *
 * A caller of ANOTHER session (the operator signed out and someone else signed
 * in while a run was in flight) does not join it — some answers depend on the
 * role (cleaning reasons, PM tasks) — it starts its own run once that one ends.
 */
export function syncAllDataForOffline(onProgress?: ProgressCallback): Promise<boolean> {
  if (currentRun) {
    if (currentRun.token !== currentSessionToken()) {
      return currentRun.promise.then(() => syncAllDataForOffline(onProgress), () => syncAllDataForOffline(onProgress));
    }
    if (onProgress) {
      currentRun.listeners.add(onProgress);
      if (currentRun.last) onProgress(currentRun.last);
    }
    return currentRun.promise;
  }
  const waitMs = postponedUntil - Date.now();
  if (waitMs > 0) {
    onProgress?.({
      step: `Sync postponed: the server answered with an error. Next try in ${Math.ceil(waitMs / 1000)} s`,
      current: lastFinal?.current ?? 0,
      total: SYNC_STEPS.length,
      done: lastFinal?.done ?? false,
      error: 'SERVER_BUSY',
      partialFailures: lastFinal?.partialFailures,
    });
    return Promise.resolve(false);
  }
  const run: SyncRun = { promise: Promise.resolve(false), listeners: new Set(), last: null, token: currentSessionToken() };
  if (onProgress) run.listeners.add(onProgress);
  const emit = (p: SyncProgress) => {
    run.last = p;
    for (const listener of [...run.listeners]) listener(p);
  };
  currentRun = run;
  run.promise = runFullSync(emit)
    .then(({ ok, sawServerError }) => {
      if (sawServerError) {
        serverErrorRuns++;
        postponedUntil = Date.now() + syncBackoffMs(serverErrorRuns);
      } else {
        serverErrorRuns = 0;
        postponedUntil = 0;
      }
      lastFinal = run.last;
      return ok;
    })
    .finally(() => { if (currentRun === run) currentRun = null; });
  return run.promise;
}

async function runFullSync(onProgress: ProgressCallback): Promise<{ ok: boolean; sawServerError: boolean }> {
  const steps = SYNC_STEPS;
  let currentStep = 0;
  const total = steps.length;
  // F-04: did any request of this run get a 5xx? Decides the back-off.
  let sawServerError = false;
  const noteError = (err: unknown) => { if (isServerError(err)) sawServerError = true; };
  const get = async <T,>(url: string): Promise<T> => {
    try {
      return await apiClient.get<T>(url);
    } catch (err) {
      noteError(err);
      throw err;
    }
  };
  // Audit 2026-05-04 fix #2 (web-plumbing review C1): track soft failures
  // (caught exceptions on individual sync steps) so the final `done` event
  // can surface them. Previously every per-step `catch { /* skip */ }`
  // silently advanced and the function reported "All data synced" —
  // operators saw a green check while master-data caches were stale.
  const softFailures: string[] = [];
  const recordSoftFailure = (label: string, err: any) => {
    softFailures.push(label);
    console.warn(`[offline-sync] soft failure on "${label}":`, err?.message ?? err);
  };

  const report = (step: string, done = false, error?: string, partialFailures?: string[]) => {
    onProgress({ step, current: currentStep, total, done, error, partialFailures });
  };

  try {
    // 1. Which AHUs are ON (2026-12-02, operator: "before going offline check
    // the AHUs status ON or OFF"). FIRST, because the instances fetch below is
    // the one step that aborts the run, and this map is what refuses work on a
    // filter of an ON AHU once the tablet is offline. Saved with its time
    // (lib/ahu-running-cache.ts). A failure keeps the previous map and is a
    // soft failure: the chip must not say "Data Synced" over a stale map.
    report(steps[currentStep]);
    try {
      await fetchAndStoreAhuRunningMap();
    } catch (err) {
      noteError(err);
      recordSoftFailure('ahu-running-map', err);
    }
    currentStep++;

    // 2. Templates
    // A-01 Wave 5 carve-out (2026-05-29): cannot migrate to /api/hierarchy/*
    // because the 'templates' IDB cache is consumed by mobile-operations.tsx
    // and filter-operations.tsx (both carve-outs) using templateKind
    // discriminators ('BLOCK', 'FILTER', 'AHU', 'AREA') to tell entity kinds
    // apart in a mixed instances array. The hierarchy endpoints only serve
    // one typed kind per endpoint, so they can't rebuild this mixed cache.
    // Unblocked when those two carve-out files migrate off templateId/templateKind.
    report(steps[currentStep]);
    // 2026-09-02: `let` + declared OUTSIDE the try because step 3's fallback
    // path reads it. It is already consumed as `templatesRes?.data ?? []`, so
    // a null here degrades to the templateKind discriminator on the instance
    // projection rather than throwing.
    let templatesRes: any = null;
    try {
      templatesRes = await get<any>('/api/assets/templates');
      await cacheItem('templates', templatesRes?.data ?? []);
    } catch (err) {
      recordSoftFailure('templates', err);
    }
    currentStep++;

    // 3. Filter instances
    // A-01 Wave 5 carve-out (2026-05-29): cannot migrate to /api/hierarchy/filters
    // because CachedFilter (offline-store.ts) requires `templateId` and the
    // hierarchy Filter model dropped that column (D-03 fix, 2026-05-25).
    // filter-operations.tsx also reads `offlineInstances` and uses
    // `f.templateId === blockTemplateId` to discriminate entity kinds in a
    // mixed array — that pattern requires ALL entity kinds in one list.
    // Migration is gated on filter-operations.tsx + mobile-operations.tsx
    // moving off the templateId discriminator and CachedFilter dropping templateId.
    report(steps[currentStep]);
    const instancesRes = await get<any>('/api/assets/instances');
    const instances = instancesRes?.data ?? [];
    await cacheFilters(instances); // stores in 'filters' IndexedDB store
    await cacheItem('instances-raw', instances); // also cache raw for reference

    // A-01 coupled-cluster Step 2 (2026-05-29): silently dual-cache from the
    // typed-hierarchy endpoints. Soft-fail so a hierarchy outage doesn't
    // break the (still-canonical) legacy sync above. When consumers migrate
    // (Steps 3-6) they'll read from these typed stores; until then they're
    // populated-but-unused inventory.
    try {
      const [blocksRes, areasRes, ahusRes, filtersTypedRes] = await Promise.all([
        get<any>('/api/hierarchy/blocks'),
        get<any>('/api/hierarchy/areas'),
        get<any>('/api/hierarchy/ahus'),
        get<any>('/api/hierarchy/filters'),
      ]);
      await Promise.all([
        cacheBlocks(blocksRes?.data ?? []),
        cacheAreas(areasRes?.data ?? []),
        cacheAhus(ahusRes?.data ?? []),
        cacheFiltersTyped(filtersTypedRes?.data ?? []),
      ]);
    } catch (err) {
      recordSoftFailure('typed-hierarchy-caches', err);
    }
    currentStep++;

    // 4. Filter states (batch — single API call for ALL filters)
    report(steps[currentStep]);
    try {
      const batchResult = await get<{ states: Record<string, any>; cachedAt: string }>('/api/filters/batch-states');
      if (batchResult?.states) {
        const stateEntries = Object.entries(batchResult.states);
        for (const [filterId, stateObj] of stateEntries) {
          // Derive pendingChecklist from the tape before caching — the server
          // stopped emitting it post-Phase-8.7, and an empty one makes the
          // offline executor silently skip required checklists. See
          // withDerivedPendingChecklist docblock (offline-cache.ts).
          await cacheItem(`filter-state-${filterId}`, withDerivedPendingChecklist(stateObj));
        }
        // M53 (2026-10-19): /batch-states covers EVERY active, non-retired
        // filter, so a cached row it no longer returns belongs to a filter that
        // was retired, deactivated or deleted — offline it would still scan as
        // cleanable. Evict it, except where the tablet still holds unsynced
        // work for that filter (replay reads tapeVersion from this row).
        // Only on the batch path: the per-filter fallback below is partial by
        // nature, and a partial list must never evict.
        try {
          const keep = new Set<string>(stateEntries.map(([id]) => id));
          for (const id of await filterIdsWithUnsyncedWork()) keep.add(id);
          await deleteFilterStatesExcept(keep);
        } catch (err) {
          recordSoftFailure('filter-states-evict', err);
        }
      }
    } catch (err) {
      // Batch endpoint might not exist — fall back to individual calls.
      // The batch failure itself is a soft failure (degraded path); the
      // per-filter loop tolerates individual misses.
      recordSoftFailure('filter-states-batch', err);
      // Bug fix 2026-05-10: was matching `t.name === 'Filter'` which breaks
      // when admin renames the template or creates a variant. Match by
      // stable `templateKind === 'FILTER'`. Instance API includes
      // `template.templateKind` (instance.repository.ts:16) so we don't
      // even need the templates response — but keep the templateId fallback
      // path in case the instance projection ever drops it.
      const filterTemplateIds = new Set(
        (templatesRes?.data ?? [])
          .filter((t: any) => t.templateKind === 'FILTER')
          .map((t: any) => t.id),
      );
      const filters = instances.filter((i: any) =>
        (i.template?.templateKind === 'FILTER' || filterTemplateIds.has(i.templateId)) && i.isActive !== false && i.status !== 'Retired'
      );
      // F-04 (2026-12-02): only filters with NO cached state row at all,
      // whatever the row's age. A row — even one past the cache time limit —
      // still works offline (offline reads apply no expiry), so asking the
      // server for it again, when the server has just failed the batch read,
      // adds load at the worst moment for no offline gain; it is refreshed on
      // its next scan or by the next successful /batch-states (the operations
      // page re-reads it every 5 min). Judging by age instead would send ~3,000
      // requests from a tablet back after a weekend the first time
      // /batch-states failed. If the cache's keys cannot be read, the cache
      // cannot be written either: nothing is fetched, and that is recorded.
      let haveRow: Set<string> | null = null;
      try {
        haveRow = await getCachedFilterStateIds();
      } catch (err) {
        recordSoftFailure('filter-states-individual (cache unreadable)', err);
      }
      const missing: any[] = haveRow ? filters.filter((f: any) => !haveRow!.has(f.id)) : [];
      // Two at a time, and stop starting new ones at the first 5xx or lost
      // link: a server that is failing is not helped by 3,000 more requests.
      // A 4xx (e.g. a filter deleted since the instances read) is that filter's
      // answer, not the server's state, so the rest continue.
      const paced = await runPaced(
        missing,
        async (f) => {
          const st = await get<any>(`/api/filters/${f.id}/current-state`);
          await cacheItem(`filter-state-${f.id}`, withDerivedPendingChecklist(st));
        },
        STATE_FALLBACK_CONCURRENCY,
        (e) => isServerError(e) || isNoAnswer(e),
      );
      if (paced.misses > 0) {
        recordSoftFailure(`filter-states-individual (${paced.misses} miss${paced.misses === 1 ? '' : 'es'})`, null);
      }
      if (paced.stopped && paced.skipped > 0) {
        recordSoftFailure(`filter-states-individual-stopped (${paced.skipped} not fetched)`, null);
      }
    }
    currentStep++;

    // 5. Cleaning reasons
    // 2026-09-02: `/api/filters/reasons` requires FILTER_OPERATE. Any role
    // without it (SHIFTOFFICER on this deployment) got a 403 here, and because
    // this step was UNGUARDED the exception escaped to the outer catch and
    // aborted the whole sync — steps 5-9 never ran, so equipment groups, the
    // RFID identifier map, PM tasks, checklists and cleaning profiles were
    // never cached, and the tablet header read "Sync failed: Permission denied".
    // A role that cannot clean has no use for cleaning reasons; that is a
    // partial sync, not a failed one.
    report(steps[currentStep]);
    try {
      const reasonsRes = await get<any>('/api/filters/reasons');
      const reasons = (reasonsRes as any)?.reasons ?? reasonsRes ?? [];
      await cacheItem('cleaning-reasons', reasons);
    } catch (err) {
      recordSoftFailure('cleaning-reasons', err);
    }
    currentStep++;

    // 6. Equipment groups (with instruments)
    report(steps[currentStep]);
    try {
      const equipRes = await get<any>('/api/equipment-groups');
      const equipGroups = Array.isArray(equipRes) ? equipRes : equipRes?.data ?? [];
      await cacheItem('equipment-groups', equipGroups);
    } catch (err) {
      recordSoftFailure('equipment-groups', err);
    }
    currentStep++;

    // 7. Identifier map (RFID/barcode → filterId+filterName)
    // A-01 Wave 5 note (2026-05-29): identifiers remain on /api/assets/identifiers.
    // There is no /api/hierarchy/identifiers endpoint — identifiers are a
    // cross-cutting concern (one identifier per asset, independent of typed-table
    // kind). No migration needed here.
    report(steps[currentStep]);
    try {
      const identRes = await get<any[]>('/api/assets/identifiers');
      const identList = Array.isArray(identRes) ? identRes : [];
      // M53: the shared builder — skips retired/deactivated holders (unless
      // they still have queued work) and keeps approvalStatus.
      // A queue-read failure must not cost the whole map (replay never uses it).
      const identMap = buildIdentifierMap(identList, await filterIdsWithUnsyncedWork().catch(() => undefined));
      await cacheItem('identifier-map', identMap);
    } catch (err) {
      // Losing this map means offline RFID scanning cannot resolve a tag, so it
      // is a serious degradation — but it is still a degradation of ONE step,
      // and aborting here also cost steps 7-9. Recorded loudly instead.
      recordSoftFailure('identifier-map', err);
    }
    currentStep++;

    // 8. PM schedules (due tasks)
    report(steps[currentStep]);
    try {
      const pmRes = await get<any>('/api/pm-schedules/due');
      await cacheItem('due-tasks', pmRes);
    } catch (err) {
      // PM endpoint may legitimately 403 for some roles — soft failure, not fatal.
      recordSoftFailure('pm-schedules', err);
    }
    currentStep++;

    // 9. Checklist profiles (with questions)
    report(steps[currentStep]);
    try {
      const checklistRes = await get<any>(`/api/checklist-profiles?limit=${ALL_ROWS}&isActive=true&expand=questions`);
      // F-20 (2026-12-02): offline checklist resolution reads this key as the
      // WHOLE list. Should the server ever answer with one page of it (a page
      // cap), keep the previous full list rather than overwrite it with a part.
      if (isPartialList(checklistRes)) {
        recordSoftFailure(`checklist-profiles (partial list: ${checklistRes.data.length} of ${checklistRes.total})`, null);
      } else {
        await cacheItem('checklist-profiles', checklistRes?.data ?? []);
      }
    } catch (err) {
      recordSoftFailure('checklist-profiles', err);
    }
    currentStep++;

    // 10. Cleaning profiles (with stages and connections)
    report(steps[currentStep]);
    try {
      const profilesRes = await get<any>(`/api/filter-cleaning-profiles?limit=${ALL_ROWS}&status=ACTIVE`);
      const profiles = profilesRes?.data ?? [];
      await cacheItem('cleaning-profiles', profiles);
      // Also cache each profile's full pipeline (stages + connections)
      let perProfileMisses = 0;
      for (const p of profiles) {
        try {
          const fullProfile = await get<any>(`/api/filter-cleaning-profiles/${p.id}`);
          await cacheItem(`cleaning-profile-${p.id}`, fullProfile);
        } catch { perProfileMisses++; }
      }
      if (perProfileMisses > 0) {
        recordSoftFailure(`cleaning-profile-pipelines (${perProfileMisses} miss${perProfileMisses === 1 ? '' : 'es'})`, null);
      }
    } catch (err) {
      recordSoftFailure('cleaning-profiles', err);
    }
    currentStep++;

    // Audit 2026-05-04 fix #2: report partial failures explicitly. The
    // function still returns true if no STEP threw all the way out (the
    // overall sync ran end-to-end), but the caller now sees the list of
    // steps that soft-failed and can surface "Synced with warnings".
    if (softFailures.length > 0) {
      report(`Synced with warnings: ${softFailures.length} step(s) failed`, true, undefined, softFailures);
      return { ok: false, sawServerError };
    }
    report('All data synced', true);
    return { ok: true, sawServerError };
  } catch (err: any) {
    report(
      `Sync failed: ${err?.message || 'Unknown error'}`,
      false,
      err?.message,
      softFailures.length > 0 ? softFailures : undefined,
    );
    return { ok: false, sawServerError };
  }
}
