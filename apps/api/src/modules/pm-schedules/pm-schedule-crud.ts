/**
 * PM Schedules — top-level schedule CRUD: get-by-entity, create, update
 * (versioning), delete (with in-progress guard), and version history.
 */
import type { RequestContext } from '../../types/context.js';
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { checkPmEnabled, isPmEntryInForce, assertLiveAhu, assertPmYear, requirePmReason } from './pm-shared.js';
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
        orderBy: { month: 'asc' },
        include: { executions: { orderBy: { createdAt: 'desc' }, take: 1 } },
      },
    },
    orderBy: { version: 'desc' },
  });

  if (!schedule) return null;

  return {
    ...schedule,
    entries: schedule.entries.map(e => ({
      ...e,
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

// D03-09 / F-42 (2026-10-22): the route runs this BEFORE the re-auth gate (a
// refused request costs no password and leaves no REAUTH_* row); the write
// runs it again.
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

  // Audit 2026-09-24 (C-F7): this is archive-then-recreate, and the recreated
  // entries used to start from column defaults — dropping APPROVED status, the
  // QA attribution, missed-PM write-offs (§11 statements) and stranding
  // PmExecution rows on the ARCHIVED schedule. Every incoming row that lands on
  // the same planned date as an existing visit now CARRIES that visit's record
  // forward, and a visit with evidence (approval, write-off or an execution)
  // cannot be silently dropped by leaving it out of the body.
  const incomingDays = new Set(entries.map((e: any) => dayKey(e.plannedDate)));
  const dropped = existing.entries.filter((e) =>
    !incomingDays.has(dayKey(e.plannedDate))
    && (isPmEntryInForce(e) || e.skippedAt || e.executions.length > 0));
  if (dropped.length > 0) {
    // The dates in the configured Date/Time format (2026-12-01; dayKey is only the comparison key).
    const dtCfg = await getDatetimeConfig();
    throw new AppError(409, 'PM_ENTRY_HAS_EVIDENCE',
      `${dropped.length} visit(s) with an approval, write-off or execution would be removed (${dropped.map((e) => formatDateColumnWith(dtCfg, e.plannedDate)).join(', ')}). Remove them individually instead.`);
  }

  // Same separation check as create, and for the same reason the entry-count
  // check above runs here: this is archive-then-recreate, so throwing after the
  // archive would leave the AHU with no ACTIVE schedule and silently stop task
  // generation. Validate the whole proposed set first.
  await assertSetSeparation(
    entries.map((e: any) => ({
      ref: e.plannedDate,
      plannedDate: new Date(e.plannedDate),
      toleranceDays: e.toleranceDays ?? 0,
    })),
    `The ${existing.year} schedule`,
  );
  // A new version of the visits says why (2026-12-01), like every visit write.
  return { existing, reason: requirePmReason(data?.reason) };
}

export async function update(ctx: RequestContext, id: string, data: any) {
  const { existing, reason } = await assertCanUpdate(ctx, id, data);
  const entries = data.entries;
  const existingByDay = new Map(existing.entries.map((e) => [dayKey(e.plannedDate), e]));
  const carry = (e: (typeof existing.entries)[number] | undefined) => e ? {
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
  } : {};

  // Archive + recreate atomically — a failure must not strand the schedule
  // with no ACTIVE version. The audit row joins the same transaction
  // (2026-12-03): it was written after the commit, so a failed audit write left
  // a new schedule version with no §11 record.
  return prisma.$transaction(async (tx) => {
    await tx.pmSchedule.update({ where: { id }, data: { status: 'ARCHIVED' } });
    const created = await tx.pmSchedule.create({
      data: {
        entityId: existing.entityId,
        year: existing.year,
        version: existing.version + 1,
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
            ...carry(existingByDay.get(dayKey(e.plannedDate))),
          })),
        },
      },
      include: { entries: { orderBy: { month: 'asc' } } },
    });
    // Re-point execution evidence at the carried-forward entries (same planned date).
    for (const ne of created.entries) {
      const old = existingByDay.get(dayKey(ne.plannedDate));
      if (old && old.executions.length > 0) {
        await tx.pmExecution.updateMany({ where: { scheduleEntryId: old.id }, data: { scheduleEntryId: ne.id } });
      }
    }
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole, action: 'UPDATED',
      targetType: 'pm_schedule', targetId: created.id,
      beforeValue: { version: existing.version },
      afterValue: { version: created.version },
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
  // A deletion says why (2026-12-01, D2): a change reason (>= 5), like every
  // other delete (users, roles, filters, master data). The audit row's `reason`.
  return { existing, reason: requirePmReason(reason, 'changeReason') };
}

export async function remove(ctx: RequestContext, id: string, reasonInput: unknown) {
  const { existing, reason } = await assertCanRemove(id, reasonInput);

  // Delete executions, entries, then schedule — and the audit row in the same
  // transaction (2026-12-03): it was written after the commit, so a failed audit
  // write left a deleted schedule with no §11 record.
  await prisma.$transaction(async (tx) => {
    await tx.pmExecution.deleteMany({ where: { scheduleEntryId: { in: existing.entries.map(e => e.id) } } });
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
