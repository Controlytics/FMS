/**
 * PM Schedules — top-level schedule CRUD: get-by-entity, create, update
 * (versioning), delete (with in-progress guard), and version history.
 */
import type { RequestContext } from '../../types/context.js';
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import type { Prisma } from '@prisma/client';
import { assertNoHistoryLinks, HISTORY_LINKS_REASON } from '../../lib/history-links.js';
import {
  checkPmEnabled, isPmEntryInForce, assertLiveAhu, assertPmYear, requirePmReason,
  pmVisitMonth, pmVisitStatuses,
} from './pm-shared.js';
import { assertSetSeparation } from './pm-separation-guard.js';
import { getPmWorkflowConfig, assertPmRole } from './pm-workflow.js';
import { nextScheduleVersion } from './pm-schedule-version.js';
import { submissionApprovalFields, pmReviewSkippedBySuperAdmin } from './pm-submission.js';
import { superAdminExemptionFields } from '../../lib/super-admin-own-work.js';
import { getDatetimeConfig } from '../../lib/format-datetime.js';
import { formatDateColumnWith } from '../../lib/format-date-column.js';

export async function getByEntity(_ctx: RequestContext, entityId: string, year?: number) {
  await checkPmEnabled();
  const targetYear = year ?? new Date().getFullYear();

  const schedule = await prisma.pmSchedule.findFirst({
    where: { entityId, year: targetYear, status: 'ACTIVE' },
    include: {
      entries: {
        orderBy: { plannedDate: 'asc' },
        include: { executions: { orderBy: { createdAt: 'desc' }, take: 1 } },
      },
    },
    orderBy: { version: 'desc' },
  });

  if (!schedule) return null;
  const statuses = await pmVisitStatuses(schedule.entries.map((e) => ({ ...e, ahuId: entityId })));

  return {
    ...schedule,
    entries: schedule.entries.map(e => ({
      ...e,
      month: pmVisitMonth(e.plannedDate),
      visitStatus: statuses.get(e.id) ?? null,
      execution: e.executions[0] ?? null,
    })),
  };
}

/** A visit's calendar day (plannedDate is stored at UTC midnight). */
const dayKey = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

// D03-09 / F-42 (2026-10-22): the route runs this BEFORE the re-auth gate (a
// refused request costs no password and leaves no REAUTH_* row); the write
// runs it again.
export async function assertCanCreate(ctx: RequestContext, data: any) {
  await checkPmEnabled();
  const { entityId, year, entries } = data;

  // Step 1 of the SoD chain, as on the upload and Add a visit (2026-10-22):
  // creating visits is "upload". Without it any PM_CREATE holder could submit
  // visits the configured upload role is meant to own. A no-op when no upload
  // role is configured.
  const wf = await getPmWorkflowConfig();
  assertPmRole(ctx.userRole, wf.uploadRole, 'upload');

  // The same rules as /visits (P5R-01): a live AHU, a year in range.
  await assertLiveAhu(entityId);
  assertPmYear(year);

  // Check for existing active schedule
  const existing = await prisma.pmSchedule.findFirst({
    where: { entityId, year, status: 'ACTIVE' },
  });
  if (existing) throw new AppError(409, 'CONFLICT', `Active PM schedule already exists for year ${year}`);

  // Two visits to one AHU must never be satisfiable by a single cleaning.
  // Checked before the write, on the whole proposed set — a schedule created
  // with overlapping visits would generate two tasks one cleaning could close.
  await assertSetSeparation(
    entries.map((e: any) => ({
      ref: e.plannedDate,
      plannedDate: new Date(e.plannedDate),
      toleranceDays: e.toleranceDays ?? 0,
    })),
    `The ${year} schedule`,
  );
  // Creating visits says why, as the upload and /visits do (2026-12-01): every
  // door that creates visits applies the same rules. Checked last, before the
  // signature; the audit row's reason.
  return { wf, reason: requirePmReason(data?.reason) };
}

export async function create(ctx: RequestContext, data: any) {
  const { wf, reason } = await assertCanCreate(ctx, data);
  const { entityId, year, entries } = data;

  // The entries enter the approval workflow exactly as uploaded rows do
  // (D-OPS-10, 2026-10-22). They used to take the column default — PENDING with
  // no submitter — so with the 3-step workflow ON they skipped Review, and the
  // submitter needed for segregation of duties was never recorded.
  const approvalFields = submissionApprovalFields(ctx, wf);

  // The schedule and its audit row commit together (2026-12-03): the row used to
  // be written after the commit, so a failed audit write left a created
  // schedule with no §11 record.
  try {
    return await prisma.$transaction(async (tx) => {
      // Next version, not the column default 1 (pm-schedule-version.ts): an AHU-year
      // holding only ARCHIVED versions collided with v1. A concurrent create still
      // loses on the unique index — reported as the same 409 as an ACTIVE duplicate.
      const version = await nextScheduleVersion(tx, entityId, year);
      const schedule = await tx.pmSchedule.create({
        data: {
          entityId,
          year,
          version,
          status: 'ACTIVE',
          createdBy: ctx.userSub,
          entries: {
            create: entries.map((e: any) => ({
              month: e.month,
              plannedDate: new Date(e.plannedDate),
              toleranceDays: e.toleranceDays ?? 0,
              windowStart: new Date(new Date(e.plannedDate).getTime() - (e.toleranceDays ?? 0) * 86400000),
              windowEnd: new Date(new Date(e.plannedDate).getTime() + (e.toleranceDays ?? 0) * 86400000),
              notes: e.notes ?? null,
              ...approvalFields,
            })),
          },
        },
        include: { entries: { orderBy: { month: 'asc' } } },
      });
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'CREATED',
        targetType: 'pm_schedule', targetId: schedule.id,
        afterValue: { entityId, year, entryCount: entries.length, ...superAdminExemptionFields(pmReviewSkippedBySuperAdmin(ctx) ? ['PM_REVIEW'] : []) },
        reason,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
      }, tx);
      return schedule;
    });
  } catch (e: any) {
    if (e?.code === 'P2002') throw new AppError(409, 'CONFLICT', `Active PM schedule already exists for year ${year}`);
    throw e;
  }
}

type StoredVisit = {
  id: string; month: number; plannedDate: Date; toleranceDays: number; notes: string | null;
  approvalStatus: string; pendingPlannedDate: Date | null; skippedAt: Date | null; editedAfterApproval: boolean;
  executions: { id: string }[];
};

/** The body states a stored visit exactly: the same month, tolerance and notes (null / undefined / '' alike). */
function sameVisit(stored: StoredVisit, incoming: any): boolean {
  // The reads give the month of the planned day; a visit moved before 2026-12-27 still stores its first one.
  return (stored.month === incoming.month || pmVisitMonth(stored.plannedDate) === incoming.month)
    && stored.toleranceDays === (incoming.toleranceDays ?? 0)
    && (stored.notes ?? '') === (incoming.notes ?? '');
}

/** What to call a stored visit in a refusal, in the configured Date/Time format. */
async function visitDates(visits: StoredVisit[]): Promise<string> {
  const dtCfg = await getDatetimeConfig();
  return visits.map((e) => formatDateColumnWith(dtCfg, e.plannedDate)).join(', ');
}

/**
 * What PUT /:id may do to the visits (AZ-02, security audit 2026-12-10). The
 * route archives the schedule and recreates it; it is not a way to change a
 * visit. A PM_UPDATE holder used it to give an APPROVED visit another tolerance
 * (resent without one, it got a zero-day window) and the visit stayed APPROVED,
 * with an audit row that said only "version 1 → 2". Every visit change has its
 * own door with its own rules: Edit (approved, DECISIONS #58), Resubmit
 * (rejected), the reviewer's Modify (awaiting review); a visit awaiting approval
 * is approved or rejected first. So:
 *   - a date already on the schedule must arrive EXACTLY as stored, whatever its
 *     status (409 PM_VISIT_CHANGE_NOT_ALLOWED);
 *   - a date left out is removed only when the visit has no evidence: in force,
 *     written off, executed, approved before (edited after approval) or with a
 *     deviation on record (409 PM_ENTRY_HAS_EVIDENCE);
 *   - a new date is a new submission (upload role, the approval workflow).
 * No screen sends this route (the web adds visits through POST /visits).
 */
async function planVisits<T extends StoredVisit>(stored: T[], withDeviation: Set<string>, entries: any[]) {
  const byDay = new Map(stored.map((e) => [dayKey(e.plannedDate), e]));
  const incomingDays = new Set(entries.map((e: any) => dayKey(e.plannedDate)));

  // Audit 2026-09-24 (C-F7): a visit with evidence cannot be silently dropped by
  // leaving it out of the body.
  const dropped = stored.filter((e) => !incomingDays.has(dayKey(e.plannedDate))
    && (isPmEntryInForce(e) || e.skippedAt || e.executions.length > 0 || e.editedAfterApproval || withDeviation.has(e.id)));
  if (dropped.length > 0) {
    throw new AppError(409, 'PM_ENTRY_HAS_EVIDENCE',
      `${dropped.length} visit(s) with an approval, write-off, execution or deviation would be removed (${await visitDates(dropped)}). Remove them individually instead.`);
  }

  const changed = entries
    .map((e: any) => ({ e, s: byDay.get(dayKey(e.plannedDate)) }))
    .filter(({ e, s }) => s && !sameVisit(s, e))
    .map(({ s }) => s!);
  if (changed.length > 0) {
    throw new AppError(409, 'PM_VISIT_CHANGE_NOT_ALLOWED',
      `${changed.length} visit(s) already on the schedule would change (${await visitDates(changed)}). `
      + 'A new schedule version only adds visits and removes ones with no approval or record. Change a visit on its own: '
      + 'Edit an approved visit, Resubmit a rejected one, or Modify one awaiting review; a visit awaiting approval is approved or rejected first.');
  }

  const added = entries.filter((e: any) => !byDay.has(dayKey(e.plannedDate)));
  const removed = stored.filter((e) => !incomingDays.has(dayKey(e.plannedDate)));
  return { byDay, added, removed };
}

const visitSummary = (e: { plannedDate: Date | string; toleranceDays?: number | null; approvalStatus?: string }) => ({
  plannedDate: dayKey(e.plannedDate), toleranceDays: e.toleranceDays ?? 0, ...(e.approvalStatus ? { approvalStatus: e.approvalStatus } : {}),
});

const visitsWithDeviation = async (db: Pick<typeof prisma, 'deviation'>, ids: string[]) => new Set(
  ids.length === 0 ? [] : (await db.deviation.findMany({ where: { pmScheduleEntryId: { in: ids } }, select: { pmScheduleEntryId: true } }))
    .map((d) => d.pmScheduleEntryId),
);

// D03-09 / F-42 (2026-10-22): the route runs this BEFORE the re-auth gate (a
// refused request costs no password and leaves no REAUTH_* row); the write
// runs it again, on the locked rows.
export async function assertCanUpdate(ctx: RequestContext, id: string, data: any) {
  await checkPmEnabled();

  // Validate BEFORE any write: this is archive-then-recreate, so a late throw
  // would leave the old version ARCHIVED with no ACTIVE replacement and
  // silently stop PM task generation for the AHU/year.
  const entries = data.entries;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Schedule must have at least one entry');
  }

  const existing = await prisma.pmSchedule.findUnique({
    where: { id },
    include: { entries: { include: { executions: { select: { id: true } } } } },
  });
  if (!existing) throw new AppError(404, 'NOT_FOUND', 'PM schedule not found');
  // A new version is made from the ACTIVE one only (2026-12-10). From an
  // archived id this created version+1 beside the active one (a 500 on the
  // unique key) or brought a replaced schedule back as ACTIVE.
  if (existing.status !== 'ACTIVE') {
    throw new AppError(409, 'PM_SCHEDULE_NOT_ACTIVE', 'Only the active version of a PM schedule can be replaced by a new version.');
  }

  const { added } = await planVisits(existing.entries, await visitsWithDeviation(prisma, existing.entries.map((e) => e.id)), entries);

  // A new date is a new submission: step 1 of the SoD chain, as on create, the
  // upload and Add a visit. A no-op when no upload role is configured.
  const wf = await getPmWorkflowConfig();
  if (added.length > 0) assertPmRole(ctx.userRole, wf.uploadRole, 'upload');

  // Same separation check as create, on the whole proposed set: throwing after
  // the archive would leave the AHU with no ACTIVE schedule.
  await assertSetSeparation(
    entries.map((e: any) => ({
      ref: e.plannedDate,
      plannedDate: new Date(e.plannedDate),
      toleranceDays: e.toleranceDays ?? 0,
    })),
    `The ${existing.year} schedule`,
  );
  // A new version of the visits says why (2026-12-01), like every visit write.
  return { existing, wf, reason: requirePmReason(data?.reason) };
}

export async function update(ctx: RequestContext, id: string, data: any) {
  const { wf, reason } = await assertCanUpdate(ctx, id, data);
  const entries = data.entries;

  // Archive + recreate atomically — a failure must not strand the schedule
  // with no ACTIVE version. The audit row joins the same transaction
  // (2026-12-03): it was written after the commit, so a failed audit write left
  // a new schedule version with no §11 record.
  return prisma.$transaction(async (tx) => {
    // Only from ACTIVE, and only once: a second PUT or a delete since the check loses here.
    const archived = await tx.pmSchedule.updateMany({ where: { id, status: 'ACTIVE' }, data: { status: 'ARCHIVED' } });
    if (archived.count !== 1) {
      throw new AppError(409, 'PM_SCHEDULE_NOT_ACTIVE', 'Only the active version of a PM schedule can be replaced by a new version.');
    }
    // The visits are decided on LOCKED rows (2026-12-10): the check above read
    // them before the signature, and an approval, edit or write-off committed
    // since then must be carried forward, never overwritten with the old read.
    await tx.$queryRaw`SELECT id FROM pm_schedule_entries WHERE schedule_id = ${id}::uuid ORDER BY id FOR UPDATE`;
    const existing = await tx.pmSchedule.findUnique({
      where: { id },
      include: { entries: { include: { executions: { select: { id: true } } } } },
    });
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'PM schedule not found');
    const { byDay, added, removed } = await planVisits(
      existing.entries, await visitsWithDeviation(tx, existing.entries.map((e) => e.id)), entries,
    );
    // The role check before the signature read the visits unlocked: a visit
    // deleted since then makes its date a NEW one here, so check it again.
    if (added.length > 0) assertPmRole(ctx.userRole, wf.uploadRole, 'upload');
    const approvalFields = submissionApprovalFields(ctx, wf);

    // A stored visit is written back from the LOCKED row, never from the body,
    // so the comparison above can never let a value drift.
    const carried = (e: (typeof existing.entries)[number]) => ({
      month: pmVisitMonth(e.plannedDate), plannedDate: e.plannedDate, toleranceDays: e.toleranceDays,
      windowStart: e.windowStart, windowEnd: e.windowEnd, notes: e.notes,
      approvalStatus: e.approvalStatus, approvalRemarks: e.approvalRemarks,
      approvedBy: e.approvedBy, approvedByName: e.approvedByName, approvedAt: e.approvedAt,
      // A date change awaiting sign-off travels with its visit (D2): dropped, the
      // carried PENDING_* status would describe no change and the approved visit
      // would fall out of every obligation surface.
      pendingPlannedDate: e.pendingPlannedDate, pendingToleranceDays: e.pendingToleranceDays,
      pendingEditBy: e.pendingEditBy, pendingEditAt: e.pendingEditAt,
      submittedBy: e.submittedBy, submittedByName: e.submittedByName,
      reviewedBy: e.reviewedBy, reviewedByName: e.reviewedByName, reviewedAt: e.reviewedAt, reviewRemarks: e.reviewRemarks,
      rejectedBy: e.rejectedBy, rejectedByName: e.rejectedByName, rejectedAt: e.rejectedAt, rejectionStage: e.rejectionStage,
      skippedAt: e.skippedAt, skippedBy: e.skippedBy, skippedByName: e.skippedByName, skipReason: e.skipReason,
      lateReason: e.lateReason, lateReasonBy: e.lateReasonBy, lateReasonAt: e.lateReasonAt,
      manualEntry: e.manualEntry,
      // 2026-12-07 (#58): an approved visit edited under REAPPROVE keeps its "changed by" marker.
      editedAfterApproval: e.editedAfterApproval,
    });
    // A new date enters the approval workflow like every other new visit (D-OPS-10).
    const fresh = (e: any) => ({
      month: e.month,
      plannedDate: new Date(e.plannedDate),
      toleranceDays: e.toleranceDays ?? 0,
      windowStart: new Date(new Date(e.plannedDate).getTime() - (e.toleranceDays ?? 0) * 86400000),
      windowEnd: new Date(new Date(e.plannedDate).getTime() + (e.toleranceDays ?? 0) * 86400000),
      notes: e.notes ?? null,
      ...approvalFields,
    });

    const created = await tx.pmSchedule.create({
      data: {
        entityId: existing.entityId,
        year: existing.year,
        version: existing.version + 1,
        status: 'ACTIVE',
        createdBy: ctx.userSub,
        entries: {
          create: entries.map((e: any) => {
            const stored = byDay.get(dayKey(e.plannedDate));
            return stored ? carried(stored) : fresh(e);
          }),
        },
      },
      include: { entries: { orderBy: { month: 'asc' } } },
    });
    // Everything that names a carried visit follows it to the new version. Not
    // only its executions: its deviation is found by the visit's id (the sweep,
    // My Tasks, the missed-PM gate), so one left on the archived row made the
    // next sweep open a SECOND deviation for the same visit (2026-12-10); a
    // cleaning cycle's PM link the same. Quality notifications stay: history.
    // What moved is named on the schedule's audit row below: the move itself
    // changes no deviation's content, but its link is part of the record.
    const keptIds = [...byDay.values()].map((v) => v.id);
    const movedDeviations = keptIds.length === 0 ? [] : await tx.deviation.findMany({
      where: { pmScheduleEntryId: { in: keptIds } },
      select: { deviationNumber: true },
      orderBy: { deviationNumber: 'asc' },
    });
    let movedExecutions = 0;
    let movedCycles = 0;
    for (const ne of created.entries) {
      const old = byDay.get(dayKey(ne.plannedDate));
      if (!old) continue;
      if (old.executions.length > 0) {
        movedExecutions += (await tx.pmExecution.updateMany({ where: { scheduleEntryId: old.id }, data: { scheduleEntryId: ne.id } })).count;
      }
      await tx.deviation.updateMany({ where: { pmScheduleEntryId: old.id }, data: { pmScheduleEntryId: ne.id } });
      movedCycles += (await tx.cleaningCycle.updateMany({ where: { pmScheduleEntryId: old.id }, data: { pmScheduleEntryId: ne.id } })).count;
    }
    const moved = movedDeviations.length + movedExecutions + movedCycles === 0 ? {} : {
      moved: {
        deviations: movedDeviations.map((d) => d.deviationNumber),
        executions: movedExecutions,
        cleaningCycles: movedCycles,
      },
    };
    // What changed, visit by visit (2026-12-10): the row used to hold only the
    // version numbers, so a changed visit was invisible in the audit trail.
    const addedRows = created.entries.filter((ne) => !byDay.has(dayKey(ne.plannedDate)));
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole, action: 'UPDATED',
      targetType: 'pm_schedule', targetId: created.id,
      beforeValue: { version: existing.version, removed: removed.map(visitSummary) },
      afterValue: {
        version: created.version,
        added: addedRows.map(visitSummary),
        unchanged: created.entries.length - addedRows.length,
        ...moved,
        ...superAdminExemptionFields(added.length > 0 && pmReviewSkippedBySuperAdmin(ctx) ? ['PM_REVIEW'] : []),
      },
      reason,
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
    }, tx);
    return created;
  });
}

// D03-09 / F-42 (2026-10-22): the route runs this BEFORE the re-auth gate (a
// refused request costs no password and leaves no REAUTH_* row); the write
// runs it again.
export async function assertCanRemove(id: string, reason: unknown) {
  await checkPmEnabled();
  const existing = await prisma.pmSchedule.findUnique({
    where: { id },
    include: { entries: { include: { executions: true } } },
  });
  if (!existing) throw new AppError(404, 'NOT_FOUND', 'PM schedule not found');

  // Check if any executions are in progress
  const inProgress = existing.entries.some(e => e.executions.some(ex => ex.status === 'IN_PROGRESS'));
  if (inProgress) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Cannot delete: schedule has executions in progress');
  }
  // DB-12 (operator 2026-12-12, "Refuse them"): refused while history points to
  // one of its visits - a PM execution record, a deviation, a cleaning cycle. The
  // delete used to remove the execution records with it and leave the rest
  // pointing to nothing.
  await assertNoScheduleHistory(existing);
  // A deletion says why (2026-12-01, D2): a change reason (>= 5), like every
  // other delete (users, roles, filters, master data). The audit row's `reason`.
  return { existing, reason: requirePmReason(reason, 'changeReason') };
}

async function assertNoScheduleHistory(
  schedule: { id: string; entityId: string; year: number },
  db?: Prisma.TransactionClient,
) {
  const visitIds = (await (db ?? prisma).pmScheduleEntry.findMany({ where: { scheduleId: schedule.id }, select: { id: true } }))
    .map((e) => e.id);
  await assertNoHistoryLinks('pm_schedule_entries', visitIds, async (linked) => {
    const ahu = await (db ?? prisma).assetInstance.findUnique({ where: { id: schedule.entityId }, select: { name: true } });
    return `The ${schedule.year} PM schedule of "${ahu?.name ?? schedule.entityId}" cannot be deleted — its visits still have `
      + `${linked}. ${HISTORY_LINKS_REASON}`;
  }, db);
}

export async function remove(ctx: RequestContext, id: string, reasonInput: unknown) {
  const { existing, reason } = await assertCanRemove(id, reasonInput);

  // Delete entries, then schedule — and the audit row in the same
  // transaction (2026-12-03): it was written after the commit, so a failed audit
  // write left a deleted schedule with no §11 record.
  await prisma.$transaction(async (tx) => {
    // DB-12: the history check again, with the visits locked (as the schedule edit
    // and a PM execution start lock them), so an execution started since the check
    // above is seen. A visit with execution records is refused, never emptied.
    await tx.$queryRaw`SELECT id FROM pm_schedule_entries WHERE schedule_id = ${id}::uuid ORDER BY id FOR UPDATE`;
    await assertNoScheduleHistory(existing, tx);
    await tx.pmScheduleEntry.deleteMany({ where: { scheduleId: id } });
    await tx.pmSchedule.delete({ where: { id } });
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole, action: 'DELETED',
      targetType: 'pm_schedule', targetId: id,
      beforeValue: { entityId: existing.entityId, year: existing.year, version: existing.version },
      reason,
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
    }, tx);
  });

  return { success: true };
}

export async function getHistory(_ctx: RequestContext, entityId: string) {
  await checkPmEnabled();
  return prisma.pmSchedule.findMany({
    where: { entityId },
    orderBy: [{ year: 'desc' }, { version: 'desc' }],
    select: { id: true, year: true, version: true, status: true, createdAt: true },
  });
}
