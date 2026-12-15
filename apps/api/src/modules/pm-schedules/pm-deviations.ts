/**
 * PM Schedules — Overdue-task deviation workflow (2026-06-03).
 *
 * The `deviations` row is the single state machine: OPEN → ACKNOWLEDGED → CLOSED.
 * `sweepOverdueDeviations()` does BOTH halves and is idempotent by construction:
 *   - OPEN:  every APPROVED, not written-off PM entry past its tolerance window whose counted
 *            filters aren't all cleaned → insert ONE deviation (UNIQUE
 *            pm_schedule_entry_id → no daily duplicates). Overdue notification
 *            fires only on first insert, guarded by `notified_at`.
 *   - CLOSE: any OPEN/ACKNOWLEDGED deviation whose visit has SINCE been done
 *            → record completion + fire the completion notification once,
 *            guarded by `completion_notified_at`.
 *
 * "Done" is settlePmVisits (pm-shared.ts, 2026-10-26), the rule My Tasks and the
 * missed-PM gate use: the visit's own filters, kept in step with the AHU (a
 * replacement takes the old filter's place, a retired filter leaves). The close
 * used to require every filter id frozen on the deviation at open, so one
 * replaced or retired filter left the deviation open for ever.
 *
 * "Cleaned" predicate = a COMPLETED CleaningCycle, performed with the configured
 * PM reason, with completedAt >= windowStart (covers in-window AND late cleaning
 * — a late cleaning is exactly what resolves an overdue task). The PM-reason half
 * matters: a deviation records that a SCHEDULED PM was missed, so only the
 * scheduled PM can resolve it. An unrelated clean (breakdown, test) must not
 * suppress or close it — that would assert the PM happened when it did not. This
 * MUST match My Tasks (`pm-due-tasks.ts`), which applies the same predicate; both
 * read it from `resolvePmReasonKeys()` in pm-shared.ts. Notifications are driven
 * off deviation transitions; the cleaning cycle-write paths are never touched.
 *
 * Trigger: daily cron (`pm_overdue_check`) + manual admin endpoint. NOT from the
 * read path `GET /due` (no side effects in a GET).
 */
import type { RequestContext } from '../../types/context.js';
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { notifyAfterCommit } from '../../lib/notify-after-commit.js';
// scheduledDate / plannedDate are DATE columns: their own calendar day in every zone (2026-12-02).
import { formatConfiguredDateColumn } from '../../lib/format-date-column.js';
import { checkPmEnabled, requirePmReason, resolvePmReasonKeys, readPmSettings, settlePmVisits, PM_ENTRY_IN_FORCE, pmWindowBounds, pmWindowPhase, type CountedAhu, type PmVisitProgress } from './pm-shared.js';
import { toDateColumnDay, dateColumnDayStart, rangeStartOrThrow, rangeEndOrThrow } from '../../lib/date-range-guard.js';

const DAY = 86400000;
// Don't auto-open deviations for entries whose window closed more than this many
// days ago — avoids a flood of ancient deviations on the first ever sweep.
const OPEN_HORIZON_DAYS = 90;

/**
 * Whole calendar days from the DATE-column day `from` (a scheduled date) to the
 * server-local day `to` falls on, floored at 0. Exported for tests.
 *
 * 2026-10-24: it subtracted the raw instants, and `from` is UTC midnight (05:30
 * in India), so before 05:30 every count was one day short — the 03:00 sweep
 * recorded "overdue by 14 days" on the 15th day.
 */
export function dayDiff(to: Date, from: Date): number {
  return Math.max(0, Math.floor((toDateColumnDay(to).getTime() - from.getTime()) / DAY));
}

/** The AHU as one visit sees it: only the visit's own filters (settlePmVisits). */
function visitAhu(visit: PmVisitProgress): CountedAhu {
  return { ...visit.ahu, filters: visit.members.map((m) => ({ id: m.id, name: m.name })) };
}

/** Read the configurable overdue-notification role list (default ["ADMIN"]). */
async function readNotifyRoles(): Promise<string[]> {
  const roles = (await readPmSettings()).overdueNotificationRoles;
  return Array.isArray(roles) && roles.length ? roles.map(String) : ['ADMIN'];
}

/**
 * Latest COMPLETED cycle completedAt per filter, only on/after `since`, and only
 * for cleanings performed with a PM reason. `pmReasonKeys` null = no PM reason
 * configured → any reason counts (legacy fallback, see resolvePmReasonKeys).
 */
async function latestCleanMap(filterIds: string[], since: Date, pmReasonKeys: Set<string> | null): Promise<Map<string, Date>> {
  if (!filterIds.length) return new Map();
  const rows = await prisma.cleaningCycle.groupBy({
    by: ['filterId'],
    where: {
      filterId: { in: filterIds }, status: 'COMPLETED', completedAt: { gte: since },
      ...(pmReasonKeys ? { cleaningReasonKey: { in: [...pmReasonKeys] } } : {}),
    },
    _max: { completedAt: true },
  });
  const m = new Map<string, Date>();
  for (const r of rows) if (r._max.completedAt) m.set(r.filterId, r._max.completedAt);
  return m;
}

/**
 * Resolve who performed the most recent overdue PM cleaning (CYCLE_COMPLETED
 * event). Scoped to the same PM-reason set as `latestCleanMap` so the recorded
 * performer is the one who did the PM, not whoever last did an unrelated clean.
 * The reason lives on the cycle, so filter through the event's cycle relation.
 */
async function latestCompleter(filterIds: string[], since: Date, pmReasonKeys: Set<string> | null): Promise<{ id: string; name: string } | null> {
  if (!filterIds.length) return null;
  const ev = await prisma.filterEvent.findFirst({
    where: {
      filterId: { in: filterIds }, eventType: 'CYCLE_COMPLETED', performedAt: { gte: since },
      ...(pmReasonKeys ? { cycle: { cleaningReasonKey: { in: [...pmReasonKeys] } } } : {}),
    },
    orderBy: { performedAt: 'desc' },
    select: { performedBy: true },
  });
  if (!ev?.performedBy) return null;
  const u = await prisma.user.findUnique({ where: { id: ev.performedBy }, select: { id: true, username: true, fullName: true } });
  // Show the user ID (username), not the full name, as the deviation performer.
  return u ? { id: u.id, name: u.username } : { id: ev.performedBy, name: ev.performedBy };
}

/** Returns whether every notice was written (2026-12-04): `notifiedAt` is stamped only then. */
async function notifyOverdue(dev: any, ahu: CountedAhu, roles: string[], now: Date): Promise<boolean> {
  const overdueDays = dayDiff(now, dev.scheduledDate);
  const title = `AHU ${ahu.ahuName} cleaning overdue`;
  const message =
    `${ahu.ahuName} filters are overdue by ${overdueDays} day(s) — ${ahu.filters.length} filter(s) pending. ` +
    `Please complete cleaning. Scheduled ${await formatConfiguredDateColumn(dev.scheduledDate)}.`;
  const metadata = {
    deviationId: dev.id, deviationNumber: dev.deviationNumber, kind: 'PM_OVERDUE',
    ahuId: ahu.ahuId, ahuName: ahu.ahuName, pmScheduleEntryId: dev.pmScheduleEntryId,
    overdueDays, filterCount: ahu.filters.length,
  };
  let all = true;
  for (const role of roles) {
    if (!(await notifyAfterCommit({ type: 'PM_OVERDUE', title, message, forRole: role, metadata }))) all = false;
  }
  return all;
}

/** Returns whether every notice was written: `completionNotifiedAt` is stamped only then. */
async function notifyCompletion(dev: any, byName: string | null, delayDays: number, roles: string[]): Promise<boolean> {
  const who = byName ?? 'An operator';
  const title = `Overdue cleaning completed — ${dev.ahuName}`;
  const message =
    `${who} completed overdue cleaning for ${dev.ahuName} filters ` +
    `(was overdue by ${dev.overdueDaysAtOpen} day(s); resolved with ${delayDays}-day delay).`;
  const metadata = {
    deviationId: dev.id, deviationNumber: dev.deviationNumber, kind: 'PM_OVERDUE_COMPLETED',
    ahuId: dev.ahuId, ahuName: dev.ahuName, completedByName: byName, delayDays,
    previousOverdueDays: dev.overdueDaysAtOpen,
  };
  let all = true;
  for (const role of roles) {
    if (!(await notifyAfterCommit({ type: 'PM_OVERDUE_COMPLETED', title, message, forRole: role, metadata }))) all = false;
  }
  return all;
}

/**
 * Handle a UNIQUE(pm_schedule_entry_id) collision on deviation create.
 *
 * While the existing row is OPEN/ACKNOWLEDGED the collision IS the intended
 * idempotency — the entry is already on record as overdue and the daily sweep
 * must not duplicate it. Returns false; nothing to do.
 *
 * A CLOSED row is a different situation: the entry went overdue, was resolved,
 * and has since gone overdue AGAIN (its window moved via editApprovedEntry /
 * resubmitEntry). One deviation row per entry means this SECOND occurrence
 * cannot be recorded, and the bare `continue` this replaces dropped it in total
 * silence — no deviation, no notification, no audit row. A §11 deviation that
 * goes missing without a trace is worse than a loud failure, so make it loud:
 * audit it, notify the same roles the open path notifies, and count it in the
 * sweep result.
 *
 * Deliberately NOT done here:
 *  - reopening the closed row — that would overwrite the first occurrence's
 *    completion record (completedAt / delayDays / closedAt) with the second's,
 *    destroying regulated data to make room for it;
 *  - throwing — that would abort the sweep for every OTHER entry and skip the
 *    CLOSE half entirely, turning one unrecordable deviation into many.
 * Recording both occurrences properly needs `@@unique([pmScheduleEntryId,
 * windowEnd])` plus a fix to getDeviationContextForEntries (which keys a Map by
 * pmScheduleEntryId and would silently last-write-win with two rows per entry).
 * Until then the operator gets a loud, audited signal to handle it manually.
 */
async function recordBlockedDeviation(
  entry: { id: string; plannedDate: Date },
  ahu: CountedAhu,
  roles: string[],
  now: Date,
  ctx?: RequestContext,
  /** The entry's deviation, when the caller has just read it (the sweep's one read, 2026-12-02). */
  known?: NonNullable<Awaited<ReturnType<typeof prisma.deviation.findUnique>>>,
): Promise<boolean> {
  const existing = known ?? await prisma.deviation.findUnique({ where: { pmScheduleEntryId: entry.id } });
  if (!existing || existing.status !== 'CLOSED') return false; // still open → genuine idempotent skip
  const overdueDays = dayDiff(now, entry.plannedDate);
  const title = `PM deviation could NOT be opened — ${ahu.ahuName}`;
  const message =
    `${ahu.ahuName} is overdue again by ${overdueDays} day(s) — ${ahu.filters.length} filter(s) pending — but ` +
    `deviation ${existing.deviationNumber} for this PM task is already CLOSED and only one deviation per task ` +
    `can be recorded. This re-occurrence is NOT captured as a deviation record — review and handle it manually.`;
  const metadata = {
    kind: 'PM_DEVIATION_BLOCKED', ahuId: ahu.ahuId, ahuName: ahu.ahuName,
    pmScheduleEntryId: entry.id, existingDeviationId: existing.id,
    existingDeviationNumber: existing.deviationNumber, overdueDays, filterCount: ahu.filters.length,
  };
  for (const role of roles) {
    await notifyAfterCommit({ type: 'PM_OVERDUE', title, message, forRole: role, metadata });
  }
  await auditLog({
    userId: ctx?.userId, userRole: ctx?.userRole ?? 'SYSTEM', // username, not uuid (compliance F3)
    action: 'DEVIATION_OPEN_BLOCKED', targetType: 'deviation', targetId: existing.id,
    beforeValue: { existingDeviationNumber: existing.deviationNumber, existingStatus: existing.status },
    afterValue: { ahuName: ahu.ahuName, pmScheduleEntryId: entry.id, overdueDays, filterCount: ahu.filters.length },
    reason:
      `PM task for ${ahu.ahuName} is overdue again by ${overdueDays} day(s), but deviation ` +
      `${existing.deviationNumber} for this task is already CLOSED — a second deviation cannot be recorded`,
    signatureMeaning:
      `Overdue-PM deviation for AHU "${ahu.ahuName}" could NOT be opened: closed deviation ` +
      `${existing.deviationNumber} already occupies this PM task — re-occurrence requires manual review`,
    ipAddress: ctx?.ipAddress ?? '127.0.0.1', userAgent: ctx?.userAgent, sessionId: ctx?.sessionId,
  });
  return true;
}

/**
 * Idempotent open+close sweep. Safe to call from cron or on-demand any number of
 * times. `ctx` is optional: absent for the daily job and the Services page's
 * Run now (open/close audit then attributes to the system actor; the Run now
 * itself is a signed SCHEDULED_JOB_RUN_REQUESTED row). The API's manual
 * trigger (POST /deviations/sweep) was removed 2026-12-14 (AZ-10, DECISIONS #77).
 *
 * `blocked` counts re-overdue entries whose deviation could not be recorded
 * because a CLOSED deviation already occupies the task — see
 * recordBlockedDeviation. Non-zero means an operator must intervene.
 *
 * One sweep at a time in this process (2026-12-02, C §6 "Overlap"): a call made
 * while one runs waits for it, then runs on what is there then. The cron's own
 * in-flight guard (app.ts runSweep) only stops a tick overlapping the previous
 * tick; the manual POST /deviations/sweep (removed 2026-12-14) went around it, and two CLOSE halves
 * at once both closed the same deviation — two DEVIATION_CLOSED rows and two
 * completion notifications (its update is unconditional and the
 * completionNotifiedAt read was stale). Waiting, not refusing: the manual run
 * still happens, on the state after the other one, and the cron logs no error.
 */
let sweepTail: Promise<unknown> = Promise.resolve();

export function sweepOverdueDeviations(ctx?: RequestContext): Promise<{ opened: number; closed: number; blocked: number }> {
  const run = sweepTail.then(() => sweepOnce(ctx));
  sweepTail = run.catch(() => undefined); // a failed sweep must not stop the next one
  return run;
}

async function sweepOnce(ctx?: RequestContext): Promise<{ opened: number; closed: number; blocked: number }> {
  await checkPmEnabled();
  const now = new Date();
  const roles = await readNotifyRoles();
  // Only a clean done with the PM reason satisfies a scheduled PM — shared with
  // My Tasks so the deviation record and the operator's task list agree.
  const pmReasonKeys = await resolvePmReasonKeys();
  let opened = 0;
  let closed = 0;
  let blocked = 0;

  // ── OPEN ──────────────────────────────────────────────────────────────
  // windowEnd is a DATE column: a window is closed once its last day is before
  // TODAY (pmWindowBounds). `lt: now` compared it with the UTC date of the 03:00
  // run, i.e. yesterday in India, so every deviation opened a day late.
  const today = toDateColumnDay(now);
  const horizon = toDateColumnDay(new Date(now.getTime() - OPEN_HORIZON_DAYS * DAY));
  const candidates = await prisma.pmScheduleEntry.findMany({
    // `skippedAt: null` (D1, 2026-10-21): a visit written off as NOT performed is
    // finished business. Without it the sweep opened a deviation for it, and a
    // later cleaning then closed that deviation as "completed late"; when the
    // write-off had already closed one, every sweep raised a daily
    // DEVIATION_OPEN_BLOCKED alarm instead. The missed-PM gate has always had it.
    where: { schedule: { status: 'ACTIVE' }, AND: [PM_ENTRY_IN_FORCE], skippedAt: null, windowEnd: { lt: today, gte: horizon } },
    include: { schedule: true },
  });
  const visits = await settlePmVisits(
    candidates.map((e) => ({ id: e.id, ahuId: e.schedule.entityId, windowStart: e.windowStart, windowEnd: e.windowEnd })),
    pmReasonKeys,
    now,
  );
  // The candidates' existing deviations, in ONE read (2026-12-02). The sweep used
  // to try a create for every overdue visit and lean on the UNIQUE
  // pm_schedule_entry_id (P2002) to skip the ones already on record — the usual
  // case, an OPEN deviation. Prisma logs every failed statement at ERROR, so each
  // sweep (every boot since F-25, and 03:00) wrote one "Unique constraint failed"
  // block per still-open deviation into logs/app/error, the "what broke?" file.
  // A visit gets a create only when it has no row; the P2002 catch below stays
  // for the real race (a row created between this read and the create) and takes
  // the same branches. A change another writer makes to a deviation while the
  // sweep runs is seen by the next sweep, as before.
  const existingByEntry = new Map(
    (candidates.length
      ? await prisma.deviation.findMany({ where: { pmScheduleEntryId: { in: candidates.map((c) => c.id) } } })
      : []
    ).map((d) => [d.pmScheduleEntryId, d]),
  );
  /**
   * A visit that already has a deviation: idempotent while it is open; one
   * closed as RESCHEDULED follows the visit to its new date and reopens
   * (syncDeviationWithVisit); any other closed one is a silently-unrecordable §11
   * record, made loud (recordBlockedDeviation).
   */
  const onExisting = async (
    entry: (typeof candidates)[number],
    ahu: CountedAhu,
    existing: NonNullable<Awaited<ReturnType<typeof prisma.deviation.findUnique>>>,
  ) => {
    if (existing.status !== 'CLOSED') return;
    if (existing.closureKind === 'RESCHEDULED') {
      if (await syncDeviationWithVisit(entry, ctx, { now, known: existing, roles }) === 'reopened') opened++;
      return;
    }
    if (await recordBlockedDeviation(entry, ahu, roles, now, ctx, existing)) blocked++;
  };
  for (const entry of candidates) {
    const visit = visits.get(entry.id);
    if (!visit || visit.ahu.mode === 'DISABLED' || visit.ahu.filters.length === 0) continue;
    if (visit.completedAt) continue; // PM-cleaned → not an open deviation
    const ahu = visitAhu(visit);
    const filterIds = ahu.filters.map((f) => f.id);
    const known = existingByEntry.get(entry.id);
    if (known) { await onExisting(entry, ahu, known); continue; }
    try {
      // The deviation and its DEVIATION_OPENED row commit together (2026-12-03):
      // the row used to be written after the notification, so a failed audit
      // write (or a failed notification) left an open deviation with no §11
      // record. A P2002 aborts this transaction and reaches the catch below as
      // before. The notification and its notifiedAt guard follow the commit.
      const dev = await prisma.$transaction(async (tx) => {
        const created = await tx.deviation.create({
          data: {
            pmScheduleEntryId: entry.id,
            ahuId: ahu.ahuId, ahuName: ahu.ahuName,
            filterIds, filterCount: filterIds.length,
            scheduledDate: entry.plannedDate, windowStart: entry.windowStart, windowEnd: entry.windowEnd,
            overdueDaysAtOpen: dayDiff(now, entry.plannedDate), status: 'OPEN',
          },
        });
        await auditLog({
          userId: ctx?.userId, userRole: ctx?.userRole ?? 'SYSTEM', // username, not uuid (compliance F3)
          action: 'DEVIATION_OPENED', targetType: 'deviation', targetId: created.id,
          afterValue: { deviationNumber: created.deviationNumber, ahuName: ahu.ahuName, overdueDays: created.overdueDaysAtOpen, filterCount: filterIds.length },
          reason: `PM task for ${ahu.ahuName} overdue by ${created.overdueDaysAtOpen} day(s) — deviation ${created.deviationNumber} opened`,
          signatureMeaning: `Deviation ${created.deviationNumber} auto-opened for overdue AHU "${ahu.ahuName}" cleaning`,
          ipAddress: ctx?.ipAddress ?? '127.0.0.1', userAgent: ctx?.userAgent, sessionId: ctx?.sessionId,
        }, tx);
        return created;
      });
      opened++;
      if (await notifyOverdue(dev, ahu, roles, now)) {
        await prisma.deviation.update({ where: { id: dev.id }, data: { notifiedAt: new Date() } });
      }
    } catch (e: any) {
      if (e?.code === 'P2002') {
        // Created since the read above (another writer): the same branches, on a fresh read.
        const existing = await prisma.deviation.findUnique({ where: { pmScheduleEntryId: entry.id } });
        if (existing) await onExisting(entry, ahu, existing);
        continue;
      }
      throw e;
    }
  }

  // ── CLOSE ─────────────────────────────────────────────────────────────
  const open = await prisma.deviation.findMany({ where: { status: { in: ['OPEN', 'ACKNOWLEDGED'] } } });
  // A deviation whose visit has been written off closes as NOT performed, never
  // as completed — even when a later cleaning satisfies the completion test
  // below. The write-off normally closes its own deviation (applyPmSkips); this
  // catches rows it never reached, e.g. ones the OPEN half created before D1.
  const openEntries = new Map(
    (await prisma.pmScheduleEntry.findMany({
      where: { id: { in: open.map((d) => d.pmScheduleEntryId) } },
      select: { id: true, plannedDate: true, windowStart: true, windowEnd: true, skippedAt: true, skipReason: true, schedule: { select: { entityId: true } } },
    })).map((e) => [e.id, e]),
  );
  const writtenOff = new Map(
    [...openEntries.values()].filter((e) => e.skippedAt != null).map((e) => [e.id, e.skipReason]),
  );
  // Done = the visit's rule (settlePmVisits), for every open deviation's visit in
  // ONE call (2026-12-02, F-25): it was one call per deviation, ~7 queries each,
  // growing with the backlog. Settling them all up front gives the same answers:
  // the loop below writes only deviations, notifications and DEVIATION_* audit
  // rows, none of which the rule reads, and the visit (the entry's own window) is
  // what it settles, not the deviation's copy of it.
  const toSettle = [...openEntries.values()].filter((e) => e.skippedAt == null);
  const closeVisits = await settlePmVisits(
    toSettle.map((e) => ({ id: e.id, ahuId: e.schedule.entityId, windowStart: e.windowStart, windowEnd: e.windowEnd })),
    pmReasonKeys,
    now,
  );
  for (let dev of open) {
    if (writtenOff.has(dev.pmScheduleEntryId)) {
      const closureReason = writtenOff.get(dev.pmScheduleEntryId) ?? null;
      // The close and its audit row commit together (2026-12-03).
      await prisma.$transaction(async (tx) => {
        await tx.deviation.update({
          where: { id: dev.id },
          data: { status: 'CLOSED', closedAt: now, closureKind: 'SKIPPED', closureReason },
        });
        await auditLog({
          userId: ctx?.userId, userRole: ctx?.userRole ?? 'SYSTEM', // username, not uuid (compliance F3)
          action: 'DEVIATION_CLOSED', targetType: 'deviation', targetId: dev.id,
          beforeValue: { status: dev.status },
          afterValue: { deviationNumber: dev.deviationNumber, closureKind: 'SKIPPED', closureReason },
          reason: `PM task for ${dev.ahuName} was written off as not performed — deviation ${dev.deviationNumber} closed as SKIPPED`,
          signatureMeaning: `Deviation ${dev.deviationNumber} closed: the scheduled PM for AHU "${dev.ahuName}" was written off as NOT performed`,
          ipAddress: ctx?.ipAddress ?? '127.0.0.1', userAgent: ctx?.userAgent, sessionId: ctx?.sessionId,
        }, tx);
      });
      closed++;
      continue;
    }
    // A visit whose date changed: the deviation follows it (closed RESCHEDULED
    // when no longer overdue, moved to the new date when still overdue). Checked
    // before the completion test so a visit moved past a cleaning is not also
    // recorded as completed late (the write paths normally do this themselves).
    const movedEntry = openEntries.get(dev.pmScheduleEntryId);
    if (movedEntry) {
      const sync = await syncDeviationWithVisit(movedEntry, ctx, { now, known: dev, roles });
      if (sync === 'closed') { closed++; continue; }
      if (sync === 'updated') {
        const fresh = await prisma.deviation.findUnique({ where: { id: dev.id } });
        if (!fresh || fresh.status === 'CLOSED') continue;
        dev = fresh; // the completion test below reads the new window
      }
    }
    // Local midnight of the window's first day (dateColumnDayStart), not 05:30.
    const since = dateColumnDayStart(dev.windowStart ?? dev.scheduledDate);
    // Done = the visit's rule (settlePmVisits). A deviation whose visit no longer
    // exists (the reference is soft) falls back to the filters it was opened for.
    const entry = openEntries.get(dev.pmScheduleEntryId);
    let filterIds: string[];
    let latestAt: Date;
    if (entry) {
      const visit = closeVisits.get(entry.id);
      if (!visit?.completedAt) continue; // not done yet (a visit with no filters of its own closes only by write-off)
      // Settled with the others, a lineage may reach further back than this
      // visit alone would walk; those filters were replaced before its window
      // opened, so latestCompleter (events since the window opened) never picks them.
      filterIds = [...new Set(visit.members.flatMap((m) => m.lineage))];
      latestAt = visit.completedAt;
    } else {
      filterIds = Array.isArray(dev.filterIds) ? (dev.filterIds as string[]) : [];
      if (!filterIds.length) continue;
      const cleaned = await latestCleanMap(filterIds, since, pmReasonKeys);
      if (!filterIds.every((id) => cleaned.has(id))) continue; // not all PM-cleaned yet
      latestAt = [...cleaned.values()].reduce((a, b) => (b > a ? b : a));
    }
    let completedBy = dev.acknowledgedBy ?? null;
    let completedByName = dev.acknowledgedByName ?? null;
    if (!completedBy) {
      const perf = await latestCompleter(filterIds, since, pmReasonKeys);
      completedBy = perf?.id ?? null;
      completedByName = perf?.name ?? null;
    }
    const delayDays = dayDiff(latestAt, dev.scheduledDate);
    // The close and its audit row commit together (2026-12-03); the completion
    // notification and its completionNotifiedAt guard follow the commit (the row
    // used to be written after the notification, so a failed notification left a
    // closed deviation with no §11 record).
    const closing = dev;
    await prisma.$transaction(async (tx) => {
      await tx.deviation.update({
        where: { id: closing.id },
        data: { status: 'CLOSED', completedBy, completedByName, completedAt: latestAt, delayDays, closedAt: now },
      });
      await auditLog({
        userId: ctx?.userId, userRole: ctx?.userRole ?? 'SYSTEM', // username, not uuid (compliance F3)
        action: 'DEVIATION_CLOSED', targetType: 'deviation', targetId: closing.id,
        afterValue: { deviationNumber: closing.deviationNumber, completedByName, delayDays, completedAt: latestAt.toISOString() },
        reason: `Overdue cleaning for ${closing.ahuName} completed — deviation ${closing.deviationNumber} closed (${delayDays}-day delay)`,
        signatureMeaning: `Deviation ${closing.deviationNumber} auto-closed: overdue AHU "${closing.ahuName}" cleaning completed by ${completedByName ?? 'operator'}`,
        ipAddress: ctx?.ipAddress ?? '127.0.0.1', userAgent: ctx?.userAgent, sessionId: ctx?.sessionId,
      }, tx);
    });
    closed++;
    if (!dev.completionNotifiedAt) {
      if (await notifyCompletion(dev, completedByName, delayDays, roles)) {
        await prisma.deviation.update({ where: { id: dev.id }, data: { completionNotifiedAt: new Date() } });
      }
    }
  }

  return { opened, closed, blocked };
}

export type DeviationSync = 'none' | 'closed' | 'reopened' | 'updated';

type DeviationRow = Awaited<ReturnType<typeof prisma.deviation.findUnique>>;

const isoDay = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * Keep a visit's deviation in step with the visit's date (operator decisions
 * 2026-10-24: "Close as Rescheduled", then "Update the same deviation"). One
 * deviation per visit (UNIQUE pm_schedule_entry_id), and it follows the visit:
 *
 *  - moved to a date whose window has NOT closed → no longer overdue: an open
 *    deviation closes RESCHEDULED ("Moved from <its date> to <new> by <who>");
 *    one already closed that way gets its note moved to the latest date;
 *  - moved to a date whose window HAS closed (still, or again, overdue) → the
 *    deviation takes the new date, window and overdue count; one closed as
 *    RESCHEDULED REOPENS (the visit is owed again) and the overdue roles are
 *    told. Before this, the second miss could not be recorded at all: the sweep
 *    raised DEVIATION_OPEN_BLOCKED every day (CWH/RDU, moved 8 Oct → 21 Oct →
 *    2 Oct). The earlier dates stay in the audit trail (DEVIATION_UPDATED rows,
 *    before/after), never on the row.
 *
 * A deviation closed because the PM was done late, or written off as not
 * performed, is never touched: those are records of what happened.
 *
 * Called after each write that puts a new date or tolerance live
 * (approveEntries, a Super Admin's editApprovedEntry, the Super Admin console)
 * and by both halves of the sweep, which catch any change those did not reach.
 */
export async function syncDeviationWithVisit(
  entry: { id: string; plannedDate: Date; windowStart: Date; windowEnd: Date },
  ctx?: RequestContext,
  opts: {
    /** Who put the new date live, named in the closure note. The sweep does not know, so it passes none. */
    movedBy?: string;
    now?: Date;
    known?: NonNullable<DeviationRow>;
    roles?: string[];
  } = {},
): Promise<DeviationSync> {
  const now = opts.now ?? new Date();
  const dev = opts.known ?? await prisma.deviation.findUnique({ where: { pmScheduleEntryId: entry.id } });
  if (!dev) return 'none';
  const isOpen = dev.status !== 'CLOSED';
  const wasRescheduled = dev.status === 'CLOSED' && dev.closureKind === 'RESCHEDULED';
  if (!isOpen && !wasRescheduled) return 'none'; // done late / written off: a record, never reopened
  const sameVisit = dev.scheduledDate.getTime() === entry.plannedDate.getTime()
    && (dev.windowStart?.getTime() ?? null) === entry.windowStart.getTime()
    && dev.windowEnd.getTime() === entry.windowEnd.getTime();
  const overdue = pmWindowPhase(entry, now) === 'closed';
  const actor = {
    userId: ctx?.userId, userRole: ctx?.userRole ?? 'SYSTEM', // username, not uuid (compliance F3)
    ipAddress: ctx?.ipAddress ?? '127.0.0.1', userAgent: ctx?.userAgent, sessionId: ctx?.sessionId,
  };
  const before = {
    status: dev.status, scheduledDate: isoDay(dev.scheduledDate), windowStart: isoDay(dev.windowStart),
    windowEnd: isoDay(dev.windowEnd), overdueDaysAtOpen: dev.overdueDaysAtOpen,
    closureKind: dev.closureKind, closureReason: dev.closureReason,
  };
  const to = await formatConfiguredDateColumn(entry.plannedDate);

  // Each write below and its audit row commit together (2026-12-03): the row was
  // written after the update committed, so a failed audit write left a moved,
  // reopened or closed deviation with no §11 record. A write that matches no row
  // (count 0) writes no audit row. Notifications follow the commit.
  if (overdue) {
    if (isOpen && sameVisit) return 'none';
    const overdueDaysAtOpen = dayDiff(now, entry.plannedDate);
    const after = { status: wasRescheduled ? 'OPEN' : dev.status, scheduledDate: isoDay(entry.plannedDate), windowStart: isoDay(entry.windowStart), windowEnd: isoDay(entry.windowEnd), overdueDaysAtOpen };
    const what = wasRescheduled ? 'reopened' : 'moved';
    const written = await prisma.$transaction(async (tx) => {
      // Conditional on the state read: a date change and the sweep must not both write it.
      const res = await tx.deviation.updateMany({
        where: { id: dev.id, status: dev.status, scheduledDate: dev.scheduledDate },
        data: {
          scheduledDate: entry.plannedDate, windowStart: entry.windowStart, windowEnd: entry.windowEnd, overdueDaysAtOpen,
          ...(wasRescheduled ? { status: 'OPEN' as const, closedAt: null, closureKind: null, closureReason: null } : {}),
        },
      });
      if (res.count === 0) return false;
      await auditLog({
        ...actor, action: 'DEVIATION_UPDATED', targetType: 'deviation', targetId: dev.id,
        beforeValue: before,
        afterValue: { deviationNumber: dev.deviationNumber, ahuName: dev.ahuName, ...after, ...(opts.movedBy ? { movedBy: opts.movedBy } : {}) },
        reason: `PM task for ${dev.ahuName} now scheduled ${to} and overdue by ${overdueDaysAtOpen} day(s) — deviation ${dev.deviationNumber} ${what} to that date`,
        signatureMeaning: `Deviation ${dev.deviationNumber} ${what}: the scheduled PM for AHU "${dev.ahuName}" was moved to ${to}, whose window has closed`,
      }, tx);
      return true;
    });
    if (!written) return 'none';
    if (wasRescheduled) {
      const filterIds = Array.isArray(dev.filterIds) ? (dev.filterIds as string[]) : [];
      const roles = opts.roles ?? await readNotifyRoles();
      const notified = await notifyOverdue(
        { ...dev, scheduledDate: entry.plannedDate },
        { ahuId: dev.ahuId, ahuName: dev.ahuName, filters: filterIds.map((id) => ({ id })) } as unknown as CountedAhu,
        roles, now,
      );
      if (notified) await prisma.deviation.update({ where: { id: dev.id }, data: { notifiedAt: new Date() } });
    }
    return wasRescheduled ? 'reopened' : 'updated';
  }

  // Not overdue on the new date.
  const from = await formatConfiguredDateColumn(dev.scheduledDate);
  const by = opts.movedBy ? ` by ${opts.movedBy}` : '';
  // "Moved", not "Rescheduled": the Deviations PDF wraps this at 15mm and
  // "Rescheduled" (15.3mm at 7.5pt) would split mid-word.
  const closureReason = `Moved from ${from} to ${to}${by}`;
  if (isOpen) {
    const written = await prisma.$transaction(async (tx) => {
      const res = await tx.deviation.updateMany({
        where: { id: dev.id, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
        data: { status: 'CLOSED', closedAt: now, closureKind: 'RESCHEDULED', closureReason },
      });
      if (res.count === 0) return false;
      await auditLog({
        ...actor, action: 'DEVIATION_CLOSED', targetType: 'deviation', targetId: dev.id,
        beforeValue: { status: dev.status, scheduledDate: isoDay(dev.scheduledDate) },
        afterValue: { deviationNumber: dev.deviationNumber, closureKind: 'RESCHEDULED', closureReason, rescheduledTo: isoDay(entry.plannedDate) },
        reason: `PM task for ${dev.ahuName} was rescheduled from ${from} to ${to} — deviation ${dev.deviationNumber} closed as RESCHEDULED`,
        signatureMeaning: `Deviation ${dev.deviationNumber} closed: the scheduled PM for AHU "${dev.ahuName}" was moved to ${to}; no PM was performed for ${from}`,
      }, tx);
      return true;
    });
    return written ? 'closed' : 'none';
  }
  // Already closed as rescheduled and moved again to a date still ahead: the
  // note follows the latest date.
  if (closureReason === dev.closureReason) return 'none';
  const written = await prisma.$transaction(async (tx) => {
    const res = await tx.deviation.updateMany({
      where: { id: dev.id, status: 'CLOSED', closureKind: 'RESCHEDULED' },
      data: { closureReason },
    });
    if (res.count === 0) return false;
    await auditLog({
      ...actor, action: 'DEVIATION_UPDATED', targetType: 'deviation', targetId: dev.id,
      beforeValue: { closureReason: dev.closureReason },
      afterValue: { deviationNumber: dev.deviationNumber, ahuName: dev.ahuName, closureReason, rescheduledTo: isoDay(entry.plannedDate) },
      reason: `PM task for ${dev.ahuName} rescheduled again to ${to} — deviation ${dev.deviationNumber} note updated`,
      signatureMeaning: `Deviation ${dev.deviationNumber} (closed, rescheduled): the PM for AHU "${dev.ahuName}" is now scheduled ${to}`,
    }, tx);
    return true;
  });
  return written ? 'updated' : 'none';
}

/** Operator confirms (with password, enforced at the route) an overdue task before cleaning. */
// D03-09 / F-42 (2026-10-22): the route runs this BEFORE the re-auth gate (a
// refused request costs no password and leaves no REAUTH_* row); the write
// runs it again.
export async function assertCanAcknowledgeDeviation(id: string, reasonInput: unknown) {
  const dev = await prisma.deviation.findUnique({ where: { id } });
  if (!dev) throw new AppError(404, 'NOT_FOUND', 'Deviation not found');
  if (dev.status === 'CLOSED') throw new AppError(409, 'CONFLICT', 'Deviation is already closed');
  // Why the overdue task is being done now (2026-12-01, D2). The deviation has
  // no column for it: it is the ACKNOWLEDGE_PM_OVERDUE audit row's `reason`.
  return { dev, reason: requirePmReason(reasonInput) };
}

export async function acknowledgeDeviation(ctx: RequestContext, id: string, reasonInput: unknown) {
  const { dev, reason } = await assertCanAcknowledgeDeviation(id, reasonInput);
  // The acknowledgement and its audit row commit together (2026-12-03).
  return prisma.$transaction(async (tx) => {
    const updated = await tx.deviation.update({
      where: { id },
      data: {
        status: 'ACKNOWLEDGED',
        acknowledgedBy: ctx.userSub, acknowledgedByName: ctx.userId, acknowledgedAt: new Date(),
        passwordVerified: true, assignedUserId: dev.assignedUserId ?? ctx.userSub,
      },
    });
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole, // username, not uuid (compliance F3)
      action: 'ACKNOWLEDGE_PM_OVERDUE', targetType: 'deviation', targetId: id,
      beforeValue: { status: dev.status },
      afterValue: { status: 'ACKNOWLEDGED', passwordVerified: true, overdueDays: dev.overdueDaysAtOpen },
      // The operator's typed reason first, verbatim; the system sentence it used
      // to be is kept after it (2026-12-01, remarks plan rule 2).
      reason: `${reason} — Acknowledged overdue cleaning for ${dev.ahuName} (overdue by ${dev.overdueDaysAtOpen} day(s)) — password re-verified before completion`,
      signatureMeaning: `${ctx.userId} confirmed and authorized overdue cleaning for AHU "${dev.ahuName}" (deviation ${dev.deviationNumber})`,
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    }, tx);
    return updated;
  });
}

/** Paginated deviation list for the Deviations page (rows are self-describing). */
export async function listDeviations(query: any) {
  const page = Math.max(1, Number(query.page ?? 1));
  const limit = Math.max(1, Number(query.limit ?? 50)); // no page-size cap (operator decision 2026-09-04)
  const where: any = {};
  if (query.status && query.status !== 'ALL') where.status = query.status;
  if (query.ahuId) where.ahuId = query.ahuId;
  // From / To = the SCHEDULED day (a DATE column), whole local days at both ends
  // (2026-12-03: the page's From / To used to scope only the export, so the list
  // on screen ignored them). toDateColumnDay: Prisma compares a DATE column with
  // the UTC date of the value.
  if (query.from || query.to) {
    where.scheduledDate = {
      ...(query.from ? { gte: toDateColumnDay(rangeStartOrThrow(String(query.from), 'from')) } : {}),
      ...(query.to ? { lte: toDateColumnDay(rangeEndOrThrow(String(query.to), 'to')) } : {}),
    };
  }
  const [data, total, openCount] = await Promise.all([
    prisma.deviation.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
    prisma.deviation.count({ where }),
    prisma.deviation.count({ where: { status: { in: ['OPEN', 'ACKNOWLEDGED'] } } }),
  ]);
  // Live overdue-days (now − scheduledDate) for still-open rows.
  const now = new Date();
  const enriched = data.map((d) => ({
    ...d,
    liveOverdueDays: d.status === 'CLOSED' ? (d.delayDays ?? d.overdueDaysAtOpen) : dayDiff(now, d.scheduledDate),
  }));
  return { data: enriched, total, openCount, page, limit, totalPages: Math.ceil(total / limit) };
}

/**
 * Read-only deviation context keyed by pmScheduleEntryId, for the My Tasks /due
 * join. Lets the FE render "overdue by N days" + acknowledged state + the
 * deviation id to acknowledge against. NO writes here.
 */
export async function getDeviationContextForEntries(entryIds: string[]) {
  if (!entryIds.length) return new Map<string, any>();
  const devs = await prisma.deviation.findMany({
    where: { pmScheduleEntryId: { in: entryIds } },
    select: {
      id: true, deviationNumber: true, pmScheduleEntryId: true, status: true,
      scheduledDate: true, overdueDaysAtOpen: true, acknowledgedAt: true, acknowledgedByName: true,
      passwordVerified: true, completedAt: true, delayDays: true,
    },
  });
  const now = new Date();
  const m = new Map<string, any>();
  for (const d of devs) {
    m.set(d.pmScheduleEntryId, {
      deviationId: d.id, deviationNumber: d.deviationNumber, status: d.status,
      overdueDays: d.status === 'CLOSED' ? (d.delayDays ?? d.overdueDaysAtOpen) : dayDiff(now, d.scheduledDate),
      acknowledged: d.status !== 'OPEN' && d.passwordVerified,
      acknowledgedByName: d.acknowledgedByName,
    });
  }
  return m;
}
