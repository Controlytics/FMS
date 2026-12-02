/**
 * The `/api/health` database probe, on a connection of its own (F-03, 2026-12-02).
 *
 * It used the app's pool. With the pool saturated (the 2026-11-17 pool flood) the
 * probe waited for a connection up to pool_timeout (10 s) or answered 503, while
 * a tablet gives up at 5 s (apps/web/src/lib/connectivity.ts) and switches every
 * operator to offline mode. This client has one connection and short limits
 * (lib/database-url.ts HEALTH_DB_PARAMS), so the answer comes within ~2 s whatever
 * the main pool is doing.
 *
 * TRUTHFUL by construction: every probe runs `SELECT 1` against the database.
 * Probes that arrive while one is in flight share it (single-flight - 100 clients
 * polling every 15 s need not queue on one connection); nothing is cached across
 * time, so a database that has gone down is reported down on the next probe.
 *
 * Created on first use, so a process that never serves /api/health (tests,
 * scripts) never starts a second query engine.
 */
import { PrismaClient } from '@prisma/client';
import { getLogger } from './logger.js';
import { healthDatabaseUrl } from './database-url.js';

const dbLog = getLogger('health', 'database');

let client: PrismaClient | null = null;
let inFlight: Promise<boolean> | null = null;
/** Last outcome, to log only the CHANGES (down / back up), not every 15 s poll. */
let lastUp: boolean | null = null;

function healthClient(): PrismaClient {
  if (!client) {
    const raw = process.env.DATABASE_URL;
    // No query-event logging: a probe every few seconds per client is not a slow query worth a line.
    // Without DATABASE_URL Prisma reports the missing variable itself (the probe then answers false).
    client = raw ? new PrismaClient({ datasourceUrl: healthDatabaseUrl(raw) }) : new PrismaClient();
  }
  return client;
}

/** true = the database answered `SELECT 1`; false = it did not (within the probe's limits). */
export function probeDatabase(): Promise<boolean> {
  if (inFlight) return inFlight;
  const startedAt = Date.now();
  inFlight = healthClient().$queryRaw`SELECT 1`
    .then(() => {
      if (lastUp === false) dbLog.info({ probeMs: Date.now() - startedAt }, 'Health probe: the database answers again');
      lastUp = true;
      return true;
    }, (err: unknown) => {
      if (lastUp !== false) {
        dbLog.warn({ probeMs: Date.now() - startedAt, err: lastLine(err) }, 'Health probe: the database did not answer - /api/health reports 503');
      }
      lastUp = false;
      return false;
    })
    .finally(() => { inFlight = null; });
  return inFlight;
}

/** The useful line of a Prisma error (its first lines name the call site, never sent anywhere but the log). */
function lastLine(err: unknown): string {
  const lines = String((err as { message?: unknown })?.message ?? err).split('\n').map((l) => l.trim()).filter(Boolean);
  return lines[lines.length - 1] ?? 'unknown error';
}

/** Close the probe's connection on shutdown (no-op when it was never opened). */
export async function disconnectHealthDatabase(): Promise<void> {
  const c = client;
  client = null;
  if (!c) return;
  try { await c.$disconnect(); } catch (err) { dbLog.warn({ err }, 'Error while disconnecting the health-probe connection'); }
}
