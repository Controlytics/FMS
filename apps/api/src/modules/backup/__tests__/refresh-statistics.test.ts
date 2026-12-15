/**
 * P-6 (security audit 2026-12-10, closed 2026-12-15): the ANALYZE an in-app restore runs at its end.
 * Runs on the real test database through the app's own client (its time limits, its account), so it proves
 * the statement is allowed there and refreshes the statistics. The restore paths themselves are checked in
 * backup-restore-unit.test.ts and backup.service.test.ts (called once, after the restore, never after a refusal).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { prisma } from '../../../lib/prisma.js';
import { refreshPlannerStatistics, ANALYZE_SQL } from '../refresh-statistics.js';

afterEach(() => { vi.restoreAllMocks(); });

describe('refreshPlannerStatistics', () => {
  it('runs ANALYZE through the app client and the planner statistics are new', async () => {
    const [{ now }] = await prisma.$queryRawUnsafe<Array<{ now: Date }>>('SELECT now() AS now');
    expect(await refreshPlannerStatistics()).toBe(true);
    // The statistics collector reports with a short delay; wait for audit_trail's last_analyze to move.
    let last: Date | null = null;
    for (let i = 0; i < 50 && !(last && last >= now); i++) {
      const [row] = await prisma.$queryRawUnsafe<Array<{ last: Date | null }>>(
        "SELECT greatest(last_analyze, last_autoanalyze) AS last FROM pg_stat_user_tables WHERE relname = 'audit_trail'");
      last = row?.last ?? null;
      if (!(last && last >= now)) await new Promise((r) => setTimeout(r, 100));
    }
    expect(last).not.toBeNull();
    expect(last!.getTime()).toBeGreaterThanOrEqual(now.getTime());
  });

  it('a failure is reported as false and never thrown: the restore has already happened', async () => {
    const tx = vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('canceling statement due to user request'));
    expect(await refreshPlannerStatistics()).toBe(false);
    expect(tx).toHaveBeenCalledTimes(1);
  });

  it('is one database-wide statement', () => {
    expect(ANALYZE_SQL).toBe('ANALYZE');
  });
});
