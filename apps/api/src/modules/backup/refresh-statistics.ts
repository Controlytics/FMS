/**
 * P-6 (security audit 2026-12-10, closed 2026-12-15): refresh the planner statistics after an in-app restore.
 *
 * A restore replaces most of the database's rows. Until autovacuum's analyze reaches each table, Postgres plans
 * queries from the counts of the database that was there before: the first searches after a large restore can
 * choose a full scan where an index would do. The two scripts already do this (`upgrade.ps1`,
 * `restore-database.ps1`); the in-app JSON / BAK / SQL / pg_dump restores did not.
 *
 * One database-wide ANALYZE, with the app's time limits lifted for its own transaction (12 s on the one-year
 * 12 GB performance copy, 2026-12-15; ANALYZE reads a sample per table, not every row). It changes no row and
 * writes no audit record. The restore has already happened when this runs, so a failure is logged and reported
 * as `false`, never thrown: autovacuum refreshes the statistics later in any case.
 */
import { prisma } from '../../lib/prisma.js';
import { withoutQueryTimeouts } from '../../lib/query-timeouts.js';
import { getModuleLogger } from '../../lib/logger.js';

const backupLog = getModuleLogger('backup');

export const ANALYZE_SQL = 'ANALYZE';

/** Returns whether the statistics were refreshed. Never throws. */
export async function refreshPlannerStatistics(): Promise<boolean> {
  const started = Date.now();
  try {
    await withoutQueryTimeouts(prisma.$executeRawUnsafe(ANALYZE_SQL));
    backupLog.info({ ms: Date.now() - started }, 'Planner statistics refreshed after the restore (ANALYZE)');
    return true;
  } catch (err) {
    backupLog.warn({ err }, 'Restored, but ANALYZE failed; autovacuum refreshes the planner statistics later');
    return false;
  }
}
