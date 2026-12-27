/**
 * Where a PM visit's tolerance window stands — the browser copy of the API's
 * rule (`apps/api/src/modules/pm-schedules/pm-shared.ts` pmWindowPhase); change
 * one and change the other.
 *
 * windowStart / windowEnd are DATE columns and arrive as
 * "yyyy-mm-ddT00:00:00.000Z": whole calendar days, not instants. The window
 * OPENS at local midnight of its first day and CLOSES at local midnight after
 * its last day, so the last day counts in full.
 *
 * 2026-10-24: the PM schedule pages compared `now` with the raw value, which is
 * UTC midnight (05:30 in India), so a visit turned "Overdue" at 05:30 on the
 * last day of its window.
 */
export type PmWindowPhase = 'upcoming' | 'open' | 'closed';

/** Local midnight that starts the calendar day a DATE value names. */
function dayStart(value: string, addDays = 0): Date {
  const [y, m, d] = value.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d + addDays);
}

export function pmWindowPhase(windowStart: string, windowEnd: string, now: Date = new Date()): PmWindowPhase {
  if (now < dayStart(windowStart)) return 'upcoming';
  return now < dayStart(windowEnd, 1) ? 'open' : 'closed';
}

export type PmVisitChip = 'Completed' | 'In Progress' | 'Overdue' | 'Due' | 'Not Performed';

/**
 * The status chip of a visit: ONE rule for the PM Schedule page and the Super
 * Admin's PM Entries (2026-12-27, OQ TS-08 6.4). `visitStatus` is the server's
 * answer by My Tasks' own rule: a Start PM record never completes, so the pages
 * alone called a finished visit Overdue. A written-off visit outranks a later
 * cleaning. null = still to come. Only Overdue and Due offer Start PM.
 */
export function pmVisitChip(entry: {
  visitStatus?: string | null; execution?: { status?: string } | null; windowStart?: string | null; windowEnd?: string | null;
}): PmVisitChip | null {
  const started = entry.execution;
  if (entry.visitStatus === 'not_performed') return 'Not Performed';
  if (entry.visitStatus === 'complete' || started?.status === 'COMPLETED') return 'Completed';
  if (entry.visitStatus === 'in_progress' || started?.status === 'IN_PROGRESS') return 'In Progress';
  if (started || !entry.windowStart || !entry.windowEnd) return null;
  const phase = pmWindowPhase(entry.windowStart, entry.windowEnd);
  return phase === 'closed' ? 'Overdue' : phase === 'open' ? 'Due' : null;
}
