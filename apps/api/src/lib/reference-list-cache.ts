/**
 * reference-list-cache.ts: one shared, versioned copy of the big reference lists that every tablet polls
 * (P-1, perf audit 2026-12-03, `docs/production-readiness/2026-12-03-audit/README.md`).
 *
 * `GET /api/assets/instances` (2.2 MB at go-live size, polled every 30 s by every tablet),
 * `/api/assets/identifiers` (1.1 MB, 30–60 s), `/api/hierarchy/tree` (2.3 MB) and `/api/hierarchy/filters`
 * were rebuilt and re-serialised for EVERY caller on EVERY poll, on the API's one Node thread. In the failed
 * 100-user run those four were ~2/3 of the bytes served. Between scans the answers are identical, so this
 * module builds an answer ONCE per data version and hands the same bytes to every caller until the data
 * behind it changes.
 *
 * Correctness rests on the change counters in `cache_versions` (migration 20261203090000):
 *   - a commit-time trigger on every table these lists read bumps its domain's counter IN THE SAME
 *     TRANSACTION as the write, once per transaction (`cache_version_mark` / `cache_version_bump`), so a
 *     committed change and its new version become visible together: no stale window, no TTL;
 *   - the counter is read BEFORE the data, so a cached answer is never older than the version it is filed
 *     under (a write that commits between the two reads files newer data under the older version, and the
 *     next poll, reading the newer version, rebuilds);
 *   - the bump runs at COMMIT (deferred), after every other lock the transaction takes, so it cannot invert
 *     the lock order (filter_details → AHU → approvals → audit chain) into a deadlock;
 *   - a restore disables the triggers, so every restore path bumps the counters itself
 *     (`bumpAllCacheVersions`) and clears this cache (`clearReferenceListCache`).
 *
 * The cached body is produced by the route's own response serializer (`reply.serialize`), so it is byte for
 * byte what the uncached route sends (the response schema strips the same fields). The tablet's offline
 * cache stores these answers: it must not see any difference.
 *
 * Anything this module cannot vouch for is served uncached, never stale: a missing / unreadable counter
 * (e.g. a database restored from a dump older than the migration), a domain row that is absent, or
 * `REFERENCE_LIST_CACHE=off`.
 */
import type { FastifyReply } from 'fastify';
import { prisma } from './prisma.js';
import { getLogger } from './logger.js';

const log = getLogger('reference-list-cache', 'database');

/** A change counter in `cache_versions`. */
export type CacheDomain = 'assets' | 'cycles';

/**
 * Every table each domain's trigger watches. Kept equal to the triggers of migration 20261203090000 by
 * `src/__tests__/reference-list-cache-triggers.test.ts` (it reads the catalog). A list served from this cache
 * must read ONLY tables listed under the domains it names, or a change to the missing table is not seen.
 */
export const CACHE_DOMAIN_TABLES: Readonly<Record<CacheDomain, readonly string[]>> = {
  // Master data: hierarchy, filters, templates, RFID tags. Changes rarely (create / edit / move / retire /
  // tag assign / AHU ON-OFF).
  assets: ['asset_instances', 'asset_templates', 'asset_identifiers', 'filters', 'blocks', 'areas', 'ahus'],
  // Cleaning state: every stage scan writes these.
  cycles: ['filter_details', 'filter_events', 'cleaning_cycles'],
};

/** At most this many answers, and this many bytes, are kept (least recently used goes first). */
const MAX_ENTRIES = 24;
const MAX_BYTES = 96 * 1024 * 1024;

interface Entry { version: string; body: string }
interface Flight { version: string; promise: Promise<string> }

const entries = new Map<string, Entry>(); // Map order = least recently used first
const inflight = new Map<string, Flight>();
let totalBytes = 0;
/** Moves on every clear; a build that started before a clear is not stored after it. */
let epoch = 0;

const stats = { hits: 0, builds: 0, joined: 0, uncached: 0 };
let lastWarnAt = 0;

function cacheEnabled(): boolean {
  return (process.env.REFERENCE_LIST_CACHE ?? '').toLowerCase() !== 'off';
}

/**
 * The version an answer built NOW would carry: `assets=12,cycles=345`. `null` = do not cache (a counter
 * is missing or unreadable): the caller then serves the list uncached.
 */
async function readVersion(domains: readonly CacheDomain[]): Promise<string | null> {
  try {
    // Raw SQL, constant text, the domains as a bound parameter. (Not the CacheVersion delegate: a unit test
    // that mocks lib/prisma without this table must fall through to "uncached", not break.)
    const rows = await prisma.$queryRawUnsafe<Array<{ domain: string; version: bigint }>>(
      'SELECT domain, version FROM cache_versions WHERE domain = ANY($1::text[])',
      [...domains],
    );
    if (!Array.isArray(rows)) return null;
    const byDomain = new Map(rows.map((r) => [r.domain, String(r.version)]));
    if (domains.some((d) => !byDomain.has(d))) {
      warnRateLimited('a cache_versions row is missing; serving uncached', { domains });
      return null;
    }
    return domains.map((d) => `${d}=${byDomain.get(d)}`).join(',');
  } catch (err) {
    // Not swallowed: the list is then built uncached, exactly as before this cache existed, and a broken
    // database fails that build with its own (mapped) error. Logged, at most once a minute.
    warnRateLimited('cache_versions unreadable; serving uncached', { err: (err as Error)?.message });
    return null;
  }
}

function warnRateLimited(msg: string, fields: Record<string, unknown>): void {
  const now = Date.now();
  if (now - lastWarnAt < 60_000) return;
  lastWarnAt = now;
  log.warn(fields, `[reference-list-cache] ${msg}`);
}

function sendBody(reply: FastifyReply, body: string): FastifyReply {
  // The same content type Fastify's own JSON serialisation sets. A string payload with a JSON content type
  // is sent as is (no second serialisation); onSend hooks still run.
  return reply.type('application/json; charset=utf-8').send(body);
}

function store(key: string, version: string, body: string): void {
  const old = entries.get(key);
  if (old) { totalBytes -= old.body.length; entries.delete(key); }
  if (body.length > MAX_BYTES) return;
  entries.set(key, { version, body });
  totalBytes += body.length;
  for (const [k, e] of entries) {
    if (entries.size <= MAX_ENTRIES && totalBytes <= MAX_BYTES) break;
    entries.delete(k);
    totalBytes -= e.body.length;
  }
}

/** A stable key for a query: keys sorted, `undefined` dropped. */
export function canonicalCacheKey(parts: Record<string, unknown>): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v as object).sort()
        .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
        .map((k) => [k, norm((v as Record<string, unknown>)[k])]));
    }
    return v;
  };
  return JSON.stringify(norm(parts));
}

export interface ReferenceListSpec {
  /** The list, e.g. `assets/instances`. With `key`, names one cached answer. */
  list: string;
  /** Everything that changes the answer for this route (query, visibility scope): `canonicalCacheKey`. */
  key: string;
  /** The counters that cover EVERY table `build` reads. */
  domains: readonly CacheDomain[];
  /** Builds the answer exactly as the uncached route would return it. */
  build: () => Promise<unknown>;
}

/**
 * Sends the list's answer, from the shared copy when the data has not changed since it was built.
 * Use from a route handler: `return sendReferenceList(reply, {...})`.
 */
export async function sendReferenceList(reply: FastifyReply, spec: ReferenceListSpec): Promise<FastifyReply> {
  const version = cacheEnabled() ? await readVersion(spec.domains) : null;
  if (version === null) {
    stats.uncached++;
    return reply.send(await spec.build());
  }
  const key = `${spec.list}|${spec.key}`;
  const hit = entries.get(key);
  if (hit && hit.version === version) {
    stats.hits++;
    entries.delete(key); entries.set(key, hit); // most recently used
    return sendBody(reply, hit.body);
  }
  let flight = inflight.get(key);
  if (flight && flight.version === version) {
    stats.joined++;
  } else {
    stats.builds++;
    const startedEpoch = epoch;
    // The route's serializer for 200: byte-identical to what the uncached route sends.
    const promise = spec.build().then((payload) => reply.serialize(payload) as string);
    const mine: Flight = { version, promise };
    flight = mine;
    inflight.set(key, mine);
    promise.then(
      (body) => { if (epoch === startedEpoch) store(key, version, body); },
      () => { /* a failed build is never stored; every caller waiting on it gets the error below */ },
    ).finally(() => { if (inflight.get(key) === mine) inflight.delete(key); });
  }
  return sendBody(reply, await flight.promise);
}

/** Forget every cached answer (after a restore, or in a test). */
export function clearReferenceListCache(): void {
  epoch++;
  entries.clear();
  inflight.clear();
  totalBytes = 0;
}

/**
 * Moves every counter on. Restore paths call it: a restore disables the triggers, so its writes bump
 * nothing by themselves. Pass the restore's own transaction to make the move atomic with it. Never
 * throws for a missing table (a dump restored from before the migration has none); the in-process
 * cache is cleared by the caller either way.
 */
export async function bumpAllCacheVersions(tx: { $executeRawUnsafe: (sql: string) => Promise<unknown> } = prisma): Promise<void> {
  await tx.$executeRawUnsafe(BUMP_ALL_CACHE_VERSIONS_SQL);
}

/** The one statement `bumpAllCacheVersions` runs (exported for the restore tests' step recorders). */
export const BUMP_ALL_CACHE_VERSIONS_SQL = `DO $$ BEGIN
  IF to_regclass('public.cache_versions') IS NOT NULL THEN
    INSERT INTO cache_versions (domain, version) VALUES ('assets', 1), ('cycles', 1)
    ON CONFLICT (domain) DO UPDATE SET version = cache_versions.version + 1;
  END IF;
END $$`;

/** Counters for tests and diagnostics. */
export function referenceListCacheStats(): { hits: number; builds: number; joined: number; uncached: number; entries: number; bytes: number } {
  return { ...stats, entries: entries.size, bytes: totalBytes };
}
