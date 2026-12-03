import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { resolvePmReasonKeys, loadCountedFilters, PM_ENTRY_IN_FORCE, settlePmVisits, type CountedAhu } from './pm-shared.js';
import { toDateColumnDay } from '../../lib/date-range-guard.js';
import { formatConfiguredDateColumn } from '../../lib/format-date-column.js';

/**
 * "An earlier scheduled PM for this AHU was never done" — detection and write-off
 * (2026-08-27).
 *
 * PM tasks STACK: an unmet March visit does not stop April's from appearing, and
 * nothing used to stop an operator cleaning for April while March sat unresolved.
 * Worse, the credit rule in pm-due-tasks.ts gives an overdue entry no upper bound
 * (`windowClosed || completedAt <= windowEnd`), so the April cleaning would
 * silently mark March done too — a PM recorded as performed on a day nobody
 * performed it.
 *
 * So: starting a PM cleaning on an AHU that still owes an earlier PM is refused
 * until the operator says, per task, why that one was not done. The reason is
 * stored on the entry (`skipReason` and friends) and on its deviation
 * (`closureKind = SKIPPED`).
 *
 * ## A skipped task is NOT a completed task
 *
 * `skippedAt` is deliberately a separate terminal state. The entry is never
 * marked cleaned, no PmExecution is written, and the UI shows "Not Performed"
 * in amber rather than a green Completed. Writing off a missed PM is a signed
 * statement that scheduled maintenance did NOT happen; recording it as done
 * would be a false record.
 *
 * ## Why this must be stored rather than derived
 *
 * Every other task status in pm-due-tasks.ts is computed at read time from
 * cleaning-cycle timestamps. "Skipped" has no cleaning behind it — it is an
 * operator assertion, and a §11 record needs who / when / why on the row itself.
 */

export interface PendingPmTask {
  entryId: string;
  scheduleId: string;
  ahuId: string;
  ahuName: string;
  plannedDate: Date;
  windowStart: Date;
  windowEnd: Date;
  overdueDays: number;
}

const DAY = 86_400_000;

/**
 * Earlier PM visits for the AHU above `filterId` that are overdue and still
 * unresolved.
 *
 * "Unresolved" means: the window has closed, the entry has not been written off,
 * and the visit is not done. "Done" is settlePmVisits, the SAME rule My Tasks and
 * the sweep use (2026-10-26: the visit's own filters, kept in step with the AHU,
 * each PM-cleaned since the window opened): if they disagreed, the popup would
 * demand a reason for a task the task list showed as complete, or (D4b, before
 * 2026-10-21) stay silent on a part-done visit, so the next cleaning completed
 * it late AND counted for the current visit.
 */
export async function getPendingEarlierPmTasks(
  filterId: string,
  now: Date = new Date(),
): Promise<PendingPmTask[]> {
  const filter = await prisma.assetInstance.findUnique({
    where: { id: filterId },
    select: { id: true, parentId: true },
  });
  if (!filter?.parentId) return [];
  const ahuId = filter.parentId;

  const entries = await readClosedVisits(now, ahuId);
  if (entries.length === 0) return [];

  // The AHU's COUNTED filters — the same resolution My Tasks and the sweep use
  // (D4a, 2026-10-21). DISABLED means the AHU has no PM obligation; SET_A/SET_B
  // means only that set's cleanings count. A PM covers the AHU, and the task is
  // satisfied by cleaning its filters, so credit is looked up across them.
  return (await pendingByAhu(entries, await loadCountedFilters([ahuId]), now)).get(ahuId) ?? [];
}

type ClosedVisit = {
  id: string; scheduleId: string; plannedDate: Date; windowStart: Date; windowEnd: Date;
  schedule: { entityId: string };
};

/**
 * The visits the gate asks about, oldest first: on an ACTIVE schedule, in force
 * (an entry still awaiting review/approval is not yet an obligation; an approved
 * visit whose date change awaits sign-off still is, D2), not written off, and
 * whose window has closed (a DATE column: its last day is before TODAY,
 * pmWindowBounds). One AHU (the gate) or every AHU (the tablet's map).
 *
 * No lower date bound, on purpose (2026-12-02, F-11): a visit missed years ago
 * and never written off is still owed, and a cutoff would stop asking about it
 * — a GMP change nobody approved. What keeps the cost from growing with history
 * is settlePmVisits' bounded read (one row per filter and visit, not every
 * cleaning ever).
 */
function readClosedVisits(now: Date, ahuId?: string): Promise<ClosedVisit[]> {
  return prisma.pmScheduleEntry.findMany({
    where: {
      schedule: { ...(ahuId ? { entityId: ahuId } : {}), status: 'ACTIVE' },
      windowEnd: { lt: toDateColumnDay(now) },
      skippedAt: null,
      AND: [PM_ENTRY_IN_FORCE],
    },
    select: {
      id: true, scheduleId: true, plannedDate: true, windowStart: true, windowEnd: true,
      schedule: { select: { entityId: true } },
    },
    orderBy: { plannedDate: 'asc' },
  });
}

/**
 * THE definition of "pending" — the gate (one AHU) and the tablet's map (every
 * AHU) both answer through it, so the cached answer and the gate cannot
 * disagree (2026-12-02: the map used to call the gate AHU by AHU, ~10 queries
 * each, one after another — 1.7–4.0 s per call, F-10).
 *
 * An AHU is left out when it has no counted filters (none, or none in its
 * SET_A/SET_B set) or is DISABLED (no PM obligation). Its visits are settled in
 * ONE settlePmVisits call with the counted filters handed over, so they are not
 * read twice (F-11). For a CLOSED window a PM cleaning on or after windowStart
 * counts, and the visit is done only when EVERY one of its filters has one (D4b,
 * operator decision 2026-10-21). That upper-boundless rule is exactly what this
 * gate exists to stop being applied silently — but while a visit is genuinely
 * satisfied by real cleanings we must not ask. A visit left with no filters of
 * its own (none were in the AHU when its window closed, or they have all left)
 * is never done, so it is asked about like any unresolved visit: the
 * written-off reason is its only honest close.
 */
async function pendingByAhu(
  entries: ClosedVisit[],
  counted: Map<string, CountedAhu>,
  now: Date,
): Promise<Map<string, PendingPmTask[]>> {
  const out = new Map<string, PendingPmTask[]>();
  const owing = new Map([...counted].filter(([, a]) => a.mode !== 'DISABLED' && a.filters.length > 0));
  const visitsOf = entries.filter((e) => owing.has(e.schedule.entityId));
  if (visitsOf.length === 0) return out;

  const visits = await settlePmVisits(
    visitsOf.map((e) => ({ id: e.id, ahuId: e.schedule.entityId, windowStart: e.windowStart, windowEnd: e.windowEnd })),
    await resolvePmReasonKeys(),
    now,
    { counted: owing },
  );

  for (const e of visitsOf) {
    const visit = visits.get(e.id);
    if (!visit || visit.completedAt) continue;
    const ahuId = e.schedule.entityId;
    const list = out.get(ahuId) ?? [];
    list.push({
      entryId: e.id,
      scheduleId: e.scheduleId,
      ahuId,
      ahuName: owing.get(ahuId)!.ahuName,
      plannedDate: e.plannedDate,
      windowStart: e.windowStart,
      windowEnd: e.windowEnd,
      // Calendar days since the window's last day (1 on the day after it).
      overdueDays: Math.max(0, Math.round((toDateColumnDay(now).getTime() - e.windowEnd.getTime()) / DAY)),
    });
    out.set(ahuId, list);
  }
  return out;
}

export interface PmSkipInput {
  entryId: string;
  reason: string;
}

/** Minimum characters for a write-off reason — this is a §11 justification. */
export const MIN_SKIP_REASON = 5;

/**
 * Write off the named entries with their reasons, and close each one's overdue
 * deviation as SKIPPED.
 *
 * Runs inside the caller's transaction when one is given, so the write-off and
 * the cleaning that prompted it commit or roll back together — a reason recorded
 * for a cleaning that never started would be a phantom justification. Called
 * without one, it opens its own (2026-12-03): the entry, its deviation and the
 * PM_TASK_SKIPPED row used to be three separate commits, so a failed audit write
 * left a written-off visit with no §11 record.
 *
 * Every data write comes first and the audit rows last, so the audit-chain lock
 * (taken by the first auditLog) is never held while waiting for an entry or
 * deviation row (the lock order every audited write uses).
 */
export async function applyPmSkips(
  skips: PmSkipInput[],
  pending: PendingPmTask[],
  actor: { userSub?: string; userId?: string; userRole?: string; ipAddress?: string; userAgent?: string },
  tx?: any,
): Promise<void> {
  // Keyed on "no tx given", never on `tx === prisma`: a unit test whose mocked
  // $transaction hands the mock client itself back as `tx` would recurse forever.
  if (!tx) {
    await prisma.$transaction((t) => applyPmSkips(skips, pending, actor, t));
    return;
  }
  const byId = new Map(pending.map((p) => [p.entryId, p]));
  const now = new Date();
  const written: Array<{ s: PmSkipInput; task: PendingPmTask; reason: string }> = [];

  for (const s of skips) {
    const task = byId.get(s.entryId);
    if (!task) continue; // not pending — nothing to write off
    const reason = s.reason.trim();

    await tx.pmScheduleEntry.update({
      where: { id: s.entryId },
      data: {
        skippedAt: now,
        skippedBy: actor.userSub ?? null,
        skippedByName: actor.userId ?? null,
        skipReason: reason,
      },
    });

    // Close the deviation this entry raised, if the sweep had opened one. Marked
    // SKIPPED, never "completed" — the maintenance did not happen.
    await tx.deviation.updateMany({
      where: { pmScheduleEntryId: s.entryId, status: { not: 'CLOSED' } },
      data: {
        status: 'CLOSED',
        closedAt: now,
        closureKind: 'SKIPPED',
        closureReason: reason,
      },
    });
    written.push({ s, task, reason });
  }

  for (const { s, task, reason } of written) {
    await auditLog({
      userId: actor.userId,
      userRole: actor.userRole,
      action: 'PM_TASK_SKIPPED',
      targetType: 'pm_schedule_entry',
      targetId: s.entryId,
      afterValue: {
        ahuName: task.ahuName,
        plannedDate: task.plannedDate,
        overdueDays: task.overdueDays,
        skipReason: reason,
      },
      reason,
      signatureMeaning:
        `Scheduled PM for "${task.ahuName}" on ${await formatConfiguredDateColumn(task.plannedDate)} ` +
        `was NOT performed; written off with a reason at cleaning start`,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
    }, tx);
  }
}

/**
 * Every AHU that still owes an earlier PM, keyed by AHU id — the tablet's
 * offline cache for the dialog (every tablet asks on every offline → online
 * transition).
 *
 * The same `pendingByAhu` as the gate, so the cached answer and the server's
 * gate can never disagree, which is the whole point of caching it — but in ONE
 * pass over every AHU (2026-12-02, F-10): every closed visit, the counted
 * filters, their slots and the PM completions are read once for all AHUs (about
 * ten queries in all, not about ten per AHU one after another). An AHU with no
 * counted filter (none, or all waiting in the creation workflow) has nothing to
 * clean, so nothing to gate, and is left out as before.
 *
 * The visits of all AHUs settle together, so the slot walk starts at the
 * earliest of their windows rather than each AHU's own. For every replacement
 * the app records itself an earlier `since` changes no answer for a later window
 * (loadFilterSlots: a filter replaced before a window opened has no cleaning in
 * it); My Tasks and the sweep's OPEN half already settle all AHUs this way. The
 * one exception: a Super Admin's MANUAL replacement record (Filter Data
 * Management) linking a filter fitted before this AHU's first window to an older
 * one that was PM-cleaned after it. There the map, like My Tasks today, may
 * credit that cleaning where the gate (one AHU, its own `since`) does not.
 */
export async function getPendingPmTasksMap(
  now: Date = new Date(),
): Promise<Record<string, PendingPmTask[]>> {
  const entries = await readClosedVisits(now);
  const ahuIds = [...new Set(entries.map((e) => e.schedule.entityId))];
  if (ahuIds.length === 0) return {};
  const pending = await pendingByAhu(entries, await loadCountedFilters(ahuIds), now);
  return Object.fromEntries(pending);
}
