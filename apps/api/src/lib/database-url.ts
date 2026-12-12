/**
 * Server-side time limits for the APP's own database connections (F-03,
 * production-readiness delta 2026-11-17; added 2026-12-02).
 *
 * Before this, nothing bounded a query: no statement_timeout, lock_timeout or
 * idle_in_transaction_session_timeout anywhere. A handful of Audit Trail searches
 * with no date range held pool connections for ~90 s, `/api/health` (same pool)
 * answered in 10 s or 503, and every tablet's 5 s probe gave up and went offline.
 *
 * The limits travel in the `options` parameter of the URL the app's PrismaClient
 * is CONSTRUCTED with (lib/prisma.ts). They are deliberately NOT put into
 * `process.env.DATABASE_URL` or the installed digilog.env:
 *   - backup/pg-tools.ts hands DATABASE_URL to pg_dump / pg_restore, and
 *     `options` is a libpq parameter it keeps - a 30 s limit would cut a dump;
 *   - `prisma migrate deploy`, the seed, verify-migrations.ps1 and the restore
 *     scripts read DATABASE_URL and must run unbounded.
 * A process that imports lib/prisma.ts but is not the API (the restore helper,
 * perf scripts, the vitest suite) switches them off with DB_QUERY_TIMEOUTS=off.
 *
 * A long in-app job lifts them for its own transaction only (lib/query-timeouts.ts).
 *
 * Pure: no Prisma import, so it is unit-tested without a database.
 */

export interface QueryTimeouts {
  /** statement_timeout, ms. 0 = none. */
  statementMs: number;
  /** lock_timeout, ms. 0 = none. */
  lockMs: number;
  /** idle_in_transaction_session_timeout, ms. 0 = none. */
  idleInTransactionMs: number;
}

/**
 * Why these numbers (2026-12-02):
 *
 * statement 30 s - the slowest LEGITIMATE single statement measured at one year of
 *   data is the audit exactTotal count (6.3 s; under the limit since 2026-12-10, DB-05); PM due
 *   1.6-2.3 s, dashboard 1.0-1.9 s, pending-tasks-map 4 s in total. 30 s is ~5x the
 *   worst, so no normal page is cut, while the unbounded Audit Trail searches
 *   (37-100 s) end with a clear refusal instead of holding a connection.
 *
 * lock 6 s - this ALSO cancels a wait on the audit-chain advisory lock
 *   (pg_advisory_xact_lock, lib/audit.ts). Prisma's interactive-transaction timeout
 *   is 5 s, so a transaction still waiting for the lock at 5 s has already failed
 *   (P2028 -> 503); 6 s only frees the connection Postgres was still holding for it.
 *   Shorter than 5 s would fail audited writes under a burst that today succeed.
 *
 * idle-in-transaction 60 s - every app transaction is bounded by Prisma's 5 s
 *   (backup: 300 s, lifted), so a live transaction never sits idle this long. It
 *   reclaims a connection a dead or stuck client left open inside a transaction.
 */
export const DEFAULT_QUERY_TIMEOUTS: Readonly<QueryTimeouts> = Object.freeze({
  statementMs: 30_000,
  lockMs: 6_000,
  idleInTransactionMs: 60_000,
});

/** No limits at all (DB_QUERY_TIMEOUTS=off). */
export const NO_QUERY_TIMEOUTS: Readonly<QueryTimeouts> = Object.freeze({ statementMs: 0, lockMs: 0, idleInTransactionMs: 0 });

const ENV_KEYS = {
  statementMs: 'DB_STATEMENT_TIMEOUT_MS',
  lockMs: 'DB_LOCK_TIMEOUT_MS',
  idleInTransactionMs: 'DB_IDLE_IN_TRANSACTION_TIMEOUT_MS',
} as const;

export interface ResolvedQueryTimeouts {
  timeouts: QueryTimeouts;
  /** Env values that were not a whole number >= 0 and fell back to the default (logged at boot). */
  ignored: string[];
}

/**
 * The limits from the environment.
 *   DB_QUERY_TIMEOUTS=off|false|0      -> all three off (scripts, the test suite)
 *   DB_STATEMENT_TIMEOUT_MS etc.       -> one limit, ms; 0 = that limit off
 * Anything else falls back to the default and is reported, never guessed at.
 */
export function resolveQueryTimeouts(env: NodeJS.ProcessEnv = process.env): ResolvedQueryTimeouts {
  const master = (env.DB_QUERY_TIMEOUTS ?? '').trim().toLowerCase();
  if (master === 'off' || master === 'false' || master === '0') return { timeouts: { ...NO_QUERY_TIMEOUTS }, ignored: [] };
  const ignored: string[] = [];
  const timeouts = { ...DEFAULT_QUERY_TIMEOUTS };
  for (const key of Object.keys(ENV_KEYS) as Array<keyof QueryTimeouts>) {
    const raw = env[ENV_KEYS[key]];
    if (raw === undefined || raw.trim() === '') continue;
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0) timeouts[key] = n;
    else ignored.push(`${ENV_KEYS[key]}=${raw}`);
  }
  return { timeouts, ignored };
}

/** The Postgres startup options for the limits ('' when every limit is off). */
export function timeoutStartupOptions(t: QueryTimeouts): string {
  const parts: string[] = [];
  if (t.statementMs > 0) parts.push(`-c statement_timeout=${t.statementMs}`);
  if (t.lockMs > 0) parts.push(`-c lock_timeout=${t.lockMs}`);
  if (t.idleInTransactionMs > 0) parts.push(`-c idle_in_transaction_session_timeout=${t.idleInTransactionMs}`);
  return parts.join(' ');
}

/** A query-string value as Prisma's engine reads it (form encoding: `+` is a space). */
function decodeParam(v: string): string {
  try { return decodeURIComponent(v.replace(/\+/g, ' ')); } catch { return v; }
}

/**
 * Set query parameters on a postgres URL, replacing any of the same name.
 *
 * Only the query string is rewritten, by hand: re-serialising through `new URL`
 * would re-encode the user/password part, and URLSearchParams writes spaces as
 * `+`. Values are written with encodeURIComponent (`%20`), which Prisma reads
 * (verified 2026-12-02: `SHOW statement_timeout` through such a URL).
 * A value of `null` removes the parameter.
 */
export function setUrlParams(raw: string, params: Record<string, string | null>): string {
  const hashAt = raw.indexOf('#');
  const body = hashAt === -1 ? raw : raw.slice(0, hashAt);
  const qAt = body.indexOf('?');
  const base = qAt === -1 ? body : body.slice(0, qAt);
  const names = new Set(Object.keys(params).map((k) => k.toLowerCase()));
  const kept = (qAt === -1 ? [] : body.slice(qAt + 1).split('&'))
    .filter((pair) => pair && !names.has(decodeParam(pair.split('=')[0] ?? '').toLowerCase()));
  for (const [k, v] of Object.entries(params)) {
    if (v !== null) kept.push(`${k}=${encodeURIComponent(v)}`);
  }
  return kept.length ? `${base}?${kept.join('&')}` : base;
}

/** The value of one query parameter, decoded, or undefined. */
export function getUrlParam(raw: string, name: string): string | undefined {
  const qAt = raw.indexOf('?');
  if (qAt === -1) return undefined;
  for (const pair of raw.slice(qAt + 1).split('#')[0].split('&')) {
    const [k, ...rest] = pair.split('=');
    if (decodeParam(k ?? '').toLowerCase() === name.toLowerCase()) return decodeParam(rest.join('='));
  }
  return undefined;
}

/**
 * The URL the API's PrismaClient connects with: DATABASE_URL plus the limits.
 * An `options` value already in DATABASE_URL is KEPT and placed after ours, so an
 * operator's own `-c` setting wins (Postgres applies startup options in order).
 */
export function appDatabaseUrl(raw: string, t: QueryTimeouts): string {
  const ours = timeoutStartupOptions(t);
  if (!ours) return raw;
  const theirs = getUrlParam(raw, 'options');
  return setUrlParams(raw, { options: theirs ? `${ours} ${theirs}` : ours });
}

/**
 * The health probe's own connection (2026-12-02). `/api/health` used the app's
 * pool, so a saturated pool made it wait up to pool_timeout (10 s) while tablets
 * give up at 5 s (apps/web/src/lib/connectivity.ts) and go offline. One
 * connection of its own, short limits everywhere, so it answers within ~2 s
 * whatever state the database or the main pool is in:
 *   connection_limit=1 - probes are single-flight (lib/health-db.ts), one is enough;
 *   pool_timeout=2, connect_timeout=2 (s) - a refused / unreachable database is
 *     reported in about 2 s (a refused localhost port takes ~2 s on Windows anyway);
 *   statement_timeout=2000 ms - a `SELECT 1` that cannot finish in 2 s is "down".
 * Any of those already in DATABASE_URL (the installed pool size) is overridden.
 */
export const HEALTH_DB_PARAMS = Object.freeze({
  connection_limit: '1',
  pool_timeout: '2',
  connect_timeout: '2',
  statementTimeoutMs: 2_000,
});

export function healthDatabaseUrl(raw: string): string {
  const theirs = getUrlParam(raw, 'options');
  const ours = `-c statement_timeout=${HEALTH_DB_PARAMS.statementTimeoutMs}`;
  return setUrlParams(raw, {
    connection_limit: HEALTH_DB_PARAMS.connection_limit,
    pool_timeout: HEALTH_DB_PARAMS.pool_timeout,
    connect_timeout: HEALTH_DB_PARAMS.connect_timeout,
    // The probe's own limit goes LAST so nothing in DATABASE_URL can lift it.
    options: theirs ? `${theirs} ${ours}` : ours,
  });
}
