import { PrismaClient, type Prisma } from '@prisma/client';
import { getLogger } from './logger.js';
import { appDatabaseUrl, resolveQueryTimeouts, type QueryTimeouts } from './database-url.js';
import { prismaEventTextForLog } from './prisma-error-log.js';

/**
 * Log type 4 — the database channel.
 *
 * Answers "is the DB reachable, and what is slow?". Prisma's own events were
 * previously routed to the console, which in the packaged Windows service meant
 * they landed in a JSON blob nobody reads. They now go to
 * `logs/app/database/` in plain text, and every warning/error is duplicated
 * into `logs/app/error/`.
 */
const dbLog = getLogger('prisma', 'database');

/**
 * Queries slower than this are logged. 500 ms is deliberately generous: this is
 * a fault-finding aid, not a profiler, and a threshold low enough to fire on
 * normal traffic would bury the connection errors that actually matter.
 * Override with SLOW_QUERY_MS.
 */
const SLOW_QUERY_MS = Number(process.env.SLOW_QUERY_MS) > 0
  ? Number(process.env.SLOW_QUERY_MS)
  : 500;

/**
 * Query events are emitted rather than printed so we can apply the threshold —
 * `log: ['query']` would print every single query and drown the channel. In
 * production we do not subscribe to `query` at all.
 */
const logDefinition: Prisma.LogDefinition[] = [
  { level: 'warn', emit: 'event' },
  { level: 'error', emit: 'event' },
  ...(process.env.NODE_ENV === 'production'
    ? []
    : ([{ level: 'query', emit: 'event' }] as Prisma.LogDefinition[])),
];

/**
 * Server-side time limits on this client's connections (F-03, 2026-12-02):
 * statement / lock / idle-in-transaction timeouts, passed as Postgres startup
 * `options` on the URL this client is CONSTRUCTED with. `process.env.DATABASE_URL`
 * is left untouched on purpose - pg_dump / pg_restore, `prisma migrate deploy`,
 * the seed and the restore scripts read it and must not inherit the limits
 * (lib/database-url.ts). DB_QUERY_TIMEOUTS=off turns them off for a process that
 * imports this file but is not the API.
 */
const resolvedTimeouts = resolveQueryTimeouts();
export const QUERY_TIMEOUTS: Readonly<QueryTimeouts> = Object.freeze(resolvedTimeouts.timeouts);
const rawDatabaseUrl = process.env.DATABASE_URL;

export const prisma = new PrismaClient({
  log: logDefinition,
  // Without DATABASE_URL Prisma reports the missing variable itself on first use.
  ...(rawDatabaseUrl ? { datasourceUrl: appDatabaseUrl(rawDatabaseUrl, QUERY_TIMEOUTS) } : {}),
});

prisma.$on('warn' as never, (e: Prisma.LogEvent) => {
  dbLog.warn({ target: e.target }, e.message);
});

prisma.$on('error' as never, (e: Prisma.LogEvent) => {
  // LOG-01: a request error's text carries the values it refused - logged as a summary.
  dbLog.error({ target: e.target }, prismaEventTextForLog(e.message));
});

if (process.env.NODE_ENV !== 'production') {
  prisma.$on('query' as never, (e: Prisma.QueryEvent) => {
    if (e.duration >= SLOW_QUERY_MS) {
      dbLog.warn(
        { durationMs: e.duration, query: e.query, params: e.params },
        `Slow query (${e.duration}ms)`,
      );
    }
  });
}

/**
 * Probe the connection and record the outcome.
 *
 * This is the line an operator looks for when the app "isn't working": it
 * states, at boot, whether the database was reachable and which database it
 * is — a wrong DATABASE_URL and a stopped Postgres service present identically
 * from the UI, and differently here.
 *
 * Returns rather than throws: `/api/health` already reports DB state, and a
 * database that is briefly down during service start (DigiLogDB and DigiLogAPI
 * start together, with only a service dependency ordering them) must not
 * prevent the API from coming up and retrying.
 */
export async function logDatabaseConnection(): Promise<boolean> {
  const startedAt = Date.now();
  if (resolvedTimeouts.ignored.length > 0) {
    dbLog.warn({ ignored: resolvedTimeouts.ignored }, 'Ignored database timeout setting(s) - not a whole number of ms >= 0; the default applies');
  }
  try {
    const rows = await prisma.$queryRaw<
      Array<{ db: string; usr: string; version: string; st?: string; lt?: string; it?: string }>
    >`SELECT current_database() AS db, current_user AS usr, version() AS version,
             current_setting('statement_timeout') AS st, current_setting('lock_timeout') AS lt,
             current_setting('idle_in_transaction_session_timeout') AS it`;
    const info = rows[0];
    dbLog.info(
      {
        database: info?.db,
        user: info?.usr,
        // version() is a long banner; the first three words are the useful part.
        server: info?.version?.split(' ').slice(0, 2).join(' '),
        connectMs: Date.now() - startedAt,
        slowQueryThresholdMs: SLOW_QUERY_MS,
        // What the SERVER applied to this connection (2026-12-02), not what was
        // asked for: proves the limits reached Postgres. '0' = no limit.
        statementTimeout: info?.st,
        lockTimeout: info?.lt,
        idleInTransactionTimeout: info?.it,
      },
      `Database connected (${info?.db})`,
    );
    return true;
  } catch (err) {
    dbLog.error(
      { err, connectMs: Date.now() - startedAt },
      'DATABASE CONNECTION FAILED — check that the DigiLogDB service is running and DATABASE_URL is correct',
    );
    return false;
  }
}

/**
 * Close every connection of the app's client; the next query opens new ones (Prisma connects again by itself), with
 * the same time limits (they are on the URL). Call it after anything that DROPS and recreates the database's types
 * under the running API: a .dump restore empties the public schema and loads the archive, so every enum type comes
 * back under a new internal number, and a statement an open connection prepared before then, with a LIST of an enum as
 * a value, fails with XX000 "cache lookup failed for type N" until that connection closes (2026-12-16: the login
 * notification lookup, `eventTypes: { has }`, failed at every sign-in after an in-app .dump restore, or a refused one,
 * which rolls back the same way, until those connections closed, in practice an API restart).
 *
 * Never throws (it runs in a `finally`, after the restore already happened or failed): a failure is logged at error
 * level, with what to do.
 */
export async function renewDatabaseConnections(why: string): Promise<boolean> {
  try {
    await prisma.$disconnect();
    dbLog.info({ why }, 'Database connections closed; the next query opens new ones');
    return true;
  } catch (err) {
    dbLog.error({ err, why },
      'Could not close the database connections: restart the API service (DigiLogAPI), or searches on a list of values may fail with "cache lookup failed for type"');
    return false;
  }
}

/** Logged on graceful shutdown so an unexpected disconnect is distinguishable. */
export async function disconnectDatabase(): Promise<void> {
  try {
    await prisma.$disconnect();
    dbLog.info('Database disconnected cleanly');
  } catch (err) {
    dbLog.warn({ err }, 'Error while disconnecting from database');
  }
}
