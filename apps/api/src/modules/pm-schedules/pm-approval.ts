/**
 * PM Schedules — entry-level workflow (3-step when enabled, single-step when off).
 *
 * Workflow ON (config pm-schedule-approval.workflowEnabled):
 *   upload → PENDING_REVIEW → (review) PENDING_APPROVAL → (approve) APPROVED
 *   reject at review or approval → REJECTED → (resubmit) → PENDING_REVIEW
 * Workflow OFF (legacy): upload → PENDING → (approve) APPROVED / REJECTED.
 *
 * Every action also mints a QNN (Quality Notification Number) into
 * quality_notifications via pm-workflow.generateQnn().
 */
import type { RequestContext } from '../../types/context.js';
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { requireDecisionRemarks } from '../../lib/decision-remarks.js';
import { requireRemark } from '../../lib/remarks.js';
import { checkPmEnabled, requirePmReason } from './pm-shared.js';
import { getPmWorkflowConfig, assertPmRole, generateQnn, newQnnBatchRef, qnnBatchTag, type QnnAction } from './pm-workflow.js';
import { assertSeparation, assertBatchSeparation } from './pm-separation-guard.js';
import { pmReviewSkippedBySuperAdmin } from './pm-submission.js';
import { superAdminExemptionFields } from '../../lib/super-admin-own-work.js';
import { qnnDay, qnnReason, qnnRemarks, qnnNextStep } from './qnn-message.js';
import { syncDeviationWithVisit } from './pm-deviations.js';
import { settlePmVisits, resolvePmReasonKeys, pmVisitMonth } from './pm-shared.js';
import { getApprovedRecordEditMode, assertApprovedRecordEditable, approvedRecordWorkDoneError } from '../../lib/approved-record-edit.js';

const MS_DAY = 86400000;
function windowsFor(planned: Date, tol: number) {
  return { windowStart: new Date(planned.getTime() - tol * MS_DAY), windowEnd: new Date(planned.getTime() + tol * MS_DAY) };
}

/** Resolve AHU names for a set of entries (each entry carries schedule.entityId). */
async function ahuNameByEntry(entries: { id: string; schedule?: { entityId?: string | null } | null }[]): Promise<Map<string, string>> {
  const entityIds = [...new Set(entries.map((e) => e.schedule?.entityId).filter(Boolean) as string[])];
  const ahus = entityIds.length > 0
    ? await prisma.assetInstance.findMany({ where: { id: { in: entityIds } }, select: { id: true, name: true } })
    : [];
  const nameById = new Map(ahus.map((a) => [a.id, a.name]));
  const out = new Map<string, string>();
  for (const e of entries) out.set(e.id, (e.schedule?.entityId && nameById.get(e.schedule.entityId)) || '?');
  return out;
}

/** `sentence` is the plain-language message (qnn-message.ts); `batchTag` is '' for a single-entry action. */
async function mintQnn(action: QnnAction, entry: any, ahuName: string, ctx: RequestContext, sentence: string, batchTag = '') {
  return generateQnn(action, {
    pmScheduleEntryId: entry.id,
    scheduleId: entry.scheduleId,
    ahuName,
    message: `${sentence}${batchTag}`,
  }, ctx);
}

/**
 * What a PM QNN is about: the visit ("PM visit for CWH/RDU on 08/10/2026"), or
 * its staged date change ("Date change for CWH/RDU PM visit (21/10/2026 to
 * 02/10/2026)") when one is pending.
 */
async function pmSubject(entry: { plannedDate: Date; pendingPlannedDate?: Date | null }, ahuName: string): Promise<string> {
  if (entry.pendingPlannedDate) {
    return `Date change for ${ahuName} PM visit (${await qnnDay(entry.plannedDate)} to ${await qnnDay(entry.pendingPlannedDate)})`;
  }
  return `PM visit for ${ahuName} on ${await qnnDay(entry.plannedDate)}`;
}

/** A rejection: a staged change is dropped and the visit keeps its date. */
async function pmRejected(entry: { plannedDate: Date; pendingPlannedDate?: Date | null }, ahuName: string, step: 'review' | 'approval', remarks: string): Promise<string> {
  const keeps = entry.pendingPlannedDate ? ` The visit stays on ${await qnnDay(entry.plannedDate)}.` : '';
  return `${await pmSubject(entry, ahuName)} rejected at ${step}.${keeps}${qnnReason(remarks)}`;
}

/** List schedule entries with workflow status for the PM Schedules table. */
export async function listEntries(
  _ctx: RequestContext,
  query: { approvalStatus?: string; year?: number; page?: number; limit?: number },
) {
  await checkPmEnabled();
  const page = query.page ?? 1;
  // The PM Schedules page renders a whole year's entries (12 months × AHUs) in one
  // table with no pagination UI, so the default cap must comfortably cover a full
  // year. Raised from 200 → 2000 (2026-06-12): the old cap silently hid entries
  // beyond the first 50/200 in the ALL view.
  const limit = (query.limit ?? 50) /* no page-size cap (operator decision 2026-09-04): callers get the size they ask for */;
  const year = query.year ?? new Date().getFullYear();

  const where: any = { schedule: { status: 'ACTIVE', year } };
  if (query.approvalStatus && query.approvalStatus !== 'ALL') {
    where.approvalStatus = query.approvalStatus;
  }

  const [entries, total] = await Promise.all([
    prisma.pmScheduleEntry.findMany({
      where,
      include: { schedule: true },
      orderBy: { plannedDate: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.pmScheduleEntry.count({ where }),
  ]);

  const entityIds = [...new Set(entries.map((e: any) => e.schedule?.entityId).filter(Boolean))];
  const ahus = entityIds.length > 0
    ? await prisma.assetInstance.findMany({ where: { id: { in: entityIds } }, select: { id: true, name: true } })
    : [];
  const ahuMap = new Map(ahus.map(a => [a.id, a.name]));

  const data = entries.map((e: any) => ({
    id: e.id,
    scheduleId: e.scheduleId,
    ahuId: e.schedule?.entityId,
    ahuName: ahuMap.get(e.schedule?.entityId) ?? '?',
    month: pmVisitMonth(e.plannedDate),
    plannedDate: e.plannedDate,
    toleranceDays: e.toleranceDays,
    windowStart: e.windowStart,
    windowEnd: e.windowEnd,
    approvalStatus: e.approvalStatus,
    approvalRemarks: e.approvalRemarks,
    submittedByName: e.submittedByName,
    reviewedByName: e.reviewedByName,
    reviewedAt: e.reviewedAt,
    reviewRemarks: e.reviewRemarks,
    approvedByName: e.approvedByName,
    approvedAt: e.approvedAt,
    rejectedByName: e.rejectedByName,
    rejectedAt: e.rejectedAt,
    rejectionStage: e.rejectionStage,
    pendingPlannedDate: e.pendingPlannedDate,
    pendingToleranceDays: e.pendingToleranceDays,
    // A visit written off as "Not Performed" (missed-PM gate): who, when, why.
    // Shown on the PM Schedules screen and exports (2026-12-01).
    skippedAt: e.skippedAt,
    skippedByName: e.skippedByName,
    skipReason: e.skipReason,
    // 2026-12-07 (#58): an approved visit edited under REAPPROVE and waiting again ("changed by" = submittedByName).
    editedAfterApproval: e.editedAfterApproval,
  }));

  return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
}

/**
 * Audit 2026-09-24 (C-F9): segregation of duties by USER. Role separation alone
 * is config-borne — with a blank reviewRole/approvalRole any PM_REVIEW /
 * PM_APPROVE holder could sign off their own upload. The uploader may not
 * review or approve their own entries, and the reviewer may not also approve.
 */
function assertNotOwnEntry(
  ctx: RequestContext,
  entries: Array<{ submittedBy: string | null; reviewedBy: string | null }>,
  step: 'review' | 'approve' | 'reject',
) {
  // A-07 (2026-10-21): fail CLOSED. A request with no caller id cannot prove it
  // is a different person, so it is refused rather than waved through.
  if (!ctx.userSub) {
    throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The signing user could not be identified, so separation of duties cannot be verified.');
  }
  const own = entries.some((e) => e.submittedBy === ctx.userSub || (step !== 'review' && e.reviewedBy === ctx.userSub));
  if (own) {
    throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', `You cannot ${step} a PM schedule entry you submitted or reviewed yourself. A different user must sign off.`);
  }
}

/**
 * What a rejection writes. A plain entry becomes REJECTED. A CHANGE to an
 * approved visit (pendingPlannedDate set) is discarded instead, and the visit
 * stays APPROVED on its original date (D2, operator decision 2026-10-21):
 * rejecting a proposed new date must not cancel the scheduled maintenance. The
 * rejection itself is recorded by the caller's audit row and QNN. The review
 * fields described the rejected change, so they are cleared.
 */
function rejectionUpdate(
  entry: { pendingPlannedDate: Date | null },
  stage: 'REVIEW' | 'APPROVAL',
  remarks: string,
  ctx: RequestContext,
) {
  const dropChange = { pendingPlannedDate: null, pendingToleranceDays: null, pendingEditBy: null, pendingEditAt: null };
  if (entry.pendingPlannedDate != null) {
    return {
      approvalStatus: 'APPROVED' as const, ...dropChange,
      reviewedBy: null, reviewedByName: null, reviewedAt: null, reviewRemarks: null,
    };
  }
  return {
    approvalStatus: 'REJECTED' as const, rejectionStage: stage,
    rejectedBy: ctx.userSub, rejectedByName: ctx.userId, rejectedAt: new Date(),
    approvalRemarks: remarks,
    // A rejected entry carries no proposal: a later resubmit + approval must
    // not lay a stale date over the resubmitted one (D11, 2026-10-21).
    ...dropChange,
  };
}

/** Audit fields for a rejection, naming a discarded change and the visit it left standing. */
function rejectionAudit(entry: { pendingPlannedDate: Date | null; pendingToleranceDays: number | null; plannedDate: Date; toleranceDays: number }, stage: 'REVIEW' | 'APPROVAL', remarks: string) {
  return entry.pendingPlannedDate != null
    ? {
      stage, remarks, changeRejected: true,
      rejectedChange: { plannedDate: entry.pendingPlannedDate, toleranceDays: entry.pendingToleranceDays },
      visitKept: { plannedDate: entry.plannedDate, toleranceDays: entry.toleranceDays, approvalStatus: 'APPROVED' },
    }
    : { stage, remarks };
}

/**
 * Review step (workflow ON). action='approve' moves PENDING_REVIEW →
 * PENDING_APPROVAL; action='reject' moves PENDING_REVIEW → REJECTED (stage REVIEW).
 * Gated by the configured reviewRole.
 */
export async function reviewEntries(
  ctx: RequestContext,
  entryIds: string[],
  action: 'approve' | 'reject',
  remarks?: string,
) {
  await checkPmEnabled();
  const cfg = await getPmWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.reviewRole, 'review');
  // A review that sends an entry on needs a reason too, not only a rejection (D03-13).
  remarks = requireDecisionRemarks(remarks);

  const entries = await prisma.pmScheduleEntry.findMany({ where: { id: { in: entryIds } }, include: { schedule: true } });
  if (entries.length === 0) throw new AppError(404, 'NOT_FOUND', 'No entries found');
  assertNotOwnEntry(ctx, entries, 'review');
  const ahuNames = await ahuNameByEntry(entries as any);
  const qnns: string[] = [];

  // Reviewable from PENDING_REVIEW, plus legacy PENDING entries that predate the
  // workflow being enabled (so they enter review instead of being stuck as
  // directly-approvable). Workflow must be ON for PENDING to count as reviewable.
  // ONE predicate, used to size the batch AND to guard the loop, so the "n of N"
  // in the batch tag can never disagree with the rows actually processed.
  const isReviewable = (e: typeof entries[number]) =>
    e.approvalStatus === 'PENDING_REVIEW' || (cfg.workflowEnabled && e.approvalStatus === 'PENDING');
  const batchTotal = entries.filter(isReviewable).length;
  // The AHUs this batch touches, named in the tag so a reader can see which
  // units one bulk action covered without opening every row.
  const batchAhus = [...new Set(entries.filter(isReviewable).map((e) => ahuNames.get(e.id) ?? '?'))];
  const batchRef = batchTotal > 1 ? newQnnBatchRef() : null;

  // Each entry's change and its audit row commit together, one transaction per
  // entry (2026-12-03): the row used to be written after the commit, so a failed
  // audit write left a committed decision with no §11 record. The QNN (its own
  // row + a notification, through the global client) is minted after the commit.
  for (const entry of entries) {
    if (!isReviewable(entry)) continue;
    const ahuName = ahuNames.get(entry.id) ?? '?';
    if (action === 'approve') {
      await prisma.$transaction(async (tx) => {
        await tx.pmScheduleEntry.update({
          where: { id: entry.id },
          data: {
            approvalStatus: 'PENDING_APPROVAL',
            reviewedBy: ctx.userSub, reviewedByName: ctx.userId, reviewedAt: new Date(),
            reviewRemarks: remarks,
          },
        });
        // The typed remarks are the audit row's `reason` (2026-12-01): the detail
        // view shows that column to every role; afterValue keeps its copy.
        await auditLog({ userId: ctx.userId, userRole: ctx.userRole, action: 'PM_SCHEDULE_REVIEWED', targetType: 'pm_schedule_entry', targetId: entry.id, afterValue: { remarks, ahuName }, reason: remarks, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, tx);
      });
      qnns.push(await mintQnn('REVIEW', entry, ahuName, ctx, `${await pmSubject(entry, ahuName)} reviewed. Sent for approval.${qnnRemarks(remarks)}`,
        qnnBatchTag(batchRef, qnns.length + 1, batchTotal, batchAhus)));
    } else {
      await prisma.$transaction(async (tx) => {
        await tx.pmScheduleEntry.update({
          where: { id: entry.id },
          data: rejectionUpdate(entry, 'REVIEW', remarks!.trim(), ctx),
        });
        await auditLog({ userId: ctx.userId, userRole: ctx.userRole, action: 'PM_SCHEDULE_REJECTED', targetType: 'pm_schedule_entry', targetId: entry.id, afterValue: rejectionAudit(entry, 'REVIEW', remarks!.trim()), reason: remarks, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, tx);
      });
      qnns.push(await mintQnn('REJECT', entry, ahuName, ctx, await pmRejected(entry, ahuName, 'review', remarks!),
        qnnBatchTag(batchRef, qnns.length + 1, batchTotal, batchAhus)));
    }
  }
  return { processed: qnns.length, qnns };
}

/** Approve selected entries (final approval). Applies any pending edit. */
export async function approveEntries(ctx: RequestContext, entryIds: string[], comment?: string) {
  await checkPmEnabled();
  const cfg = await getPmWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.approvalRole, 'approve');
  comment = requireDecisionRemarks(comment); // an approval says why too (D03-13)

  const entries = await prisma.pmScheduleEntry.findMany({ where: { id: { in: entryIds } }, include: { schedule: true } });
  if (entries.length === 0) throw new AppError(404, 'NOT_FOUND', 'No entries found');
  assertNotOwnEntry(ctx, entries, 'approve');
  const ahuNames = await ahuNameByEntry(entries as any);

  // Approvable from PENDING_APPROVAL (workflow ON) or legacy PENDING (workflow OFF).
  const results: string[] = [];
  const qnns: string[] = [];
  // Workflow ON: approve ONLY from PENDING_APPROVAL — review must happen first.
  // Workflow OFF (legacy): PENDING is directly approvable. One predicate sizes the
  // batch and guards the loop (see reviewEntries).
  const isApprovable = (e: typeof entries[number]) => cfg.workflowEnabled
    ? e.approvalStatus === 'PENDING_APPROVAL'
    : (e.approvalStatus === 'PENDING_APPROVAL' || e.approvalStatus === 'PENDING');
  const batchTotal = entries.filter(isApprovable).length;
  // The AHUs this batch touches, named in the tag so a reader can see which
  // units one bulk action covered without opening every row.
  const batchAhus = [...new Set(entries.filter(isApprovable).map((e) => ahuNames.get(e.id) ?? '?'))];
  const batchRef = batchTotal > 1 ? newQnnBatchRef() : null;
  const goingLive = (e: typeof entries[number]) => {
    const hasPendingEdit = e.pendingPlannedDate != null;
    return {
      hasPendingEdit,
      plannedDate: hasPendingEdit ? e.pendingPlannedDate! : e.plannedDate,
      toleranceDays: hasPendingEdit && e.pendingToleranceDays != null ? e.pendingToleranceDays : e.toleranceDays,
    };
  };

  // Re-check the separation rule at the moment staged edits go LIVE — for the
  // whole batch, before anything is written (D3, see assertBatchSeparation).
  //
  // editApprovedEntry() already validated each date when it was proposed, but
  // approval happens later and the schedule can move underneath it — another
  // entry added, or another pending edit approved first. Validating only at
  // request time would let two approvals, each fine on its own, combine into
  // an overlap. This is the last point at which it can still be refused.
  await assertBatchSeparation(
    entries.filter((e) => isApprovable(e) && e.pendingPlannedDate != null).map((e) => {
      const live = goingLive(e);
      return { scheduleId: e.scheduleId, entryId: e.id, plannedDate: live.plannedDate, toleranceDays: live.toleranceDays };
    }),
    'This approved change',
  );

  for (const entry of entries) {
    const approvable = isApprovable(entry);
    if (!approvable) {
      results.push(`${entry.id}: not awaiting approval (${entry.approvalStatus})`);
      continue;
    }
    const { hasPendingEdit, plannedDate: newPlannedDate, toleranceDays: newTolerance } = goingLive(entry);
    const { windowStart, windowEnd } = windowsFor(newPlannedDate, newTolerance);

    // The change and its audit row commit together (2026-12-03); the QNN and
    // the deviation follow-up run after the commit, as before.
    await prisma.$transaction(async (tx) => {
      await tx.pmScheduleEntry.update({
        where: { id: entry.id },
        data: {
          approvalStatus: 'APPROVED',
          approvalRemarks: comment,
          approvedBy: ctx.userSub, approvedByName: ctx.userId, approvedAt: new Date(),
          rejectionStage: null, rejectedBy: null, rejectedByName: null, rejectedAt: null,
          editedAfterApproval: false,
          ...(hasPendingEdit ? {
            plannedDate: newPlannedDate, month: pmVisitMonth(newPlannedDate), toleranceDays: newTolerance, windowStart, windowEnd,
            pendingPlannedDate: null, pendingToleranceDays: null, pendingEditBy: null, pendingEditAt: null,
          } : {}),
        },
      });
      await auditLog({ userId: ctx.userId, userRole: ctx.userRole, action: 'PM_SCHEDULE_APPROVED', targetType: 'pm_schedule_entry', targetId: entry.id, afterValue: { comment, hasPendingEdit, ahuName: ahuNames.get(entry.id) ?? '?' }, reason: comment, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, tx);
    });
    const approvedAhu = ahuNames.get(entry.id) ?? '?';
    const approvedNote = hasPendingEdit
      ? `${await pmSubject(entry, approvedAhu)} approved. The visit is now on ${await qnnDay(newPlannedDate)}.`
      : `${await pmSubject(entry, approvedAhu)} approved.`;
    qnns.push(await mintQnn('APPROVE', entry, approvedAhu, ctx, `${approvedNote}${qnnRemarks(comment)}`,
      qnnBatchTag(batchRef, qnns.length + 1, batchTotal, batchAhus)));
    // The approved date change is live: the visit's deviation follows it
    // (syncDeviationWithVisit, 2026-10-24).
    // An approved record edited under REAPPROVE (2026-12-07) is in force again from now: same follow-up.
    if (hasPendingEdit || entry.editedAfterApproval) {
      await syncDeviationWithVisit({ id: entry.id, plannedDate: newPlannedDate, windowStart, windowEnd }, ctx, { movedBy: ctx.userId });
    }
    results.push(`${entry.id}: approved`);
  }
  return { processed: results.length, results, qnns };
}

/** Reject at the approval stage with mandatory remarks. */
export async function rejectEntries(ctx: RequestContext, entryIds: string[], remarks: string) {
  await checkPmEnabled();
  const cfg = await getPmWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.approvalRole, 'approve');
  // THE remarks rule (trimmed, >= 3, <= REMARK_MAX), same as the route's check.
  remarks = requireRemark(remarks);

  const entries = await prisma.pmScheduleEntry.findMany({ where: { id: { in: entryIds } }, include: { schedule: true } });
  if (entries.length === 0) throw new AppError(404, 'NOT_FOUND', 'No entries found');
  assertNotOwnEntry(ctx, entries, 'reject');
  const ahuNames = await ahuNameByEntry(entries as any);
  const qnns: string[] = [];

  // Approval-stage reject: workflow ON → only PENDING_APPROVAL (a PENDING entry
  // hasn't been reviewed yet — it's rejected at the review stage instead).
  // Workflow OFF → legacy PENDING is rejectable here. One predicate sizes the
  // batch and guards the loop (see reviewEntries).
  const isRejectable = (e: typeof entries[number]) => cfg.workflowEnabled
    ? e.approvalStatus === 'PENDING_APPROVAL'
    : (e.approvalStatus === 'PENDING_APPROVAL' || e.approvalStatus === 'PENDING');
  const batchTotal = entries.filter(isRejectable).length;
  // The AHUs this batch touches, named in the tag so a reader can see which
  // units one bulk action covered without opening every row.
  const batchAhus = [...new Set(entries.filter(isRejectable).map((e) => ahuNames.get(e.id) ?? '?'))];
  const batchRef = batchTotal > 1 ? newQnnBatchRef() : null;

  for (const entry of entries) {
    if (!isRejectable(entry)) continue;
    // The change and its audit row commit together (2026-12-03); the QNN after.
    await prisma.$transaction(async (tx) => {
      await tx.pmScheduleEntry.update({
        where: { id: entry.id },
        data: rejectionUpdate(entry, 'APPROVAL', remarks.trim(), ctx),
      });
      await auditLog({ userId: ctx.userId, userRole: ctx.userRole, action: 'PM_SCHEDULE_REJECTED', targetType: 'pm_schedule_entry', targetId: entry.id, afterValue: rejectionAudit(entry, 'APPROVAL', remarks.trim()), reason: remarks, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, tx);
    });
    qnns.push(await mintQnn('REJECT', entry, ahuNames.get(entry.id) ?? '?', ctx,
      await pmRejected(entry, ahuNames.get(entry.id) ?? '?', 'approval', remarks),
      qnnBatchTag(batchRef, qnns.length + 1, batchTotal, batchAhus)));
  }
  // Count what was actually rejected (one QNN each), not what was asked for.
  return { processed: qnns.length, qnns };
}

/** Re-submit a rejected entry with corrected data. Goes back to the start of the flow. */
// D03-09 / F-42 (2026-10-22): the route runs this BEFORE the re-auth gate (a
// refused request costs no password and leaves no REAUTH_* row); the write
// runs it again.
/** The body of a resubmit / edit / reviewer change. `reason` is required (2026-12-01). */
export interface PmEntryChange { plannedDate: string; toleranceDays?: number; reason?: string }

export async function assertCanResubmit(ctx: RequestContext, entryId: string, data: PmEntryChange) {
  await checkPmEnabled();
  const cfg = await getPmWorkflowConfig();
  // A re-submission puts the visit back into the workflow, so it is held to step 1
  // of the separation-of-duties chain like every other door in (upload, POST /,
  // POST /visits, filter re-submit): the configured UPLOAD role (2026-12-01). It
  // was open to anyone holding the route permission. A Super Admin passes
  // (assertPmRole), so its own-work behaviour below is unchanged.
  assertPmRole(ctx.userRole, cfg.uploadRole, 're-submit');
  const entry = await prisma.pmScheduleEntry.findUnique({ where: { id: entryId }, include: { schedule: true } });
  if (!entry) throw new AppError(404, 'NOT_FOUND', 'Entry not found');
  if (entry.approvalStatus !== 'REJECTED') {
    throw new AppError(400, 'INVALID_STATUS', 'Only rejected entries can be re-submitted');
  }

  const planned = new Date(data.plannedDate);
  if (isNaN(planned.getTime())) throw new AppError(400, 'INVALID_DATE', 'Invalid date');
  const tol = data.toleranceDays ?? entry.toleranceDays;
  await assertSeparation(entry.scheduleId, { plannedDate: planned, toleranceDays: tol, entryId: entryId }, 'This visit');
  const reason = requirePmReason(data.reason);
  return { cfg, entry, planned, tol, reason };
}

export async function resubmitEntry(
  ctx: RequestContext,
  entryId: string,
  data: PmEntryChange,
) {
  const { cfg, entry, planned, tol, reason } = await assertCanResubmit(ctx, entryId, data);
  const { windowStart, windowEnd } = windowsFor(planned, tol);
  // A Super Admin's own re-submission is not held (2026-10-24): approved at once,
  // with the same fields a Super Admin's new visit gets (submissionApprovalFields),
  // recorded PM_REVIEW. Everyone else goes back to the start of the flow.
  const saOwn = pmReviewSkippedBySuperAdmin(ctx);
  const nextStatus = saOwn ? 'APPROVED' : cfg.workflowEnabled ? 'PENDING_REVIEW' : 'PENDING';

  // The change and its audit row commit together (2026-12-03); the QNN after.
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.pmScheduleEntry.update({
      where: { id: entryId },
      data: {
        plannedDate: planned, month: pmVisitMonth(planned), toleranceDays: tol, windowStart, windowEnd,
        approvalStatus: nextStatus,
        approvalRemarks: null,
        reviewedBy: null, reviewedByName: null, reviewedAt: null, reviewRemarks: null,
        ...(saOwn
          ? { approvedBy: ctx.userSub, approvedByName: ctx.userId, approvedAt: new Date() }
          : { approvedBy: null, approvedByName: null, approvedAt: null }),
        rejectedBy: null, rejectedByName: null, rejectedAt: null, rejectionStage: null,
        submittedBy: ctx.userSub, submittedByName: ctx.userId,
        // The resubmitted date IS the proposal; a staged edit left by a review
        // reject before D11 was fixed must not be applied over it at approval.
        pendingPlannedDate: null, pendingToleranceDays: null, pendingEditBy: null, pendingEditAt: null,
      },
    });
    await auditLog({ userId: ctx.userId, userRole: ctx.userRole, action: 'PM_SCHEDULE_RESUBMITTED', targetType: 'pm_schedule_entry', targetId: entryId, afterValue: { plannedDate: data.plannedDate, toleranceDays: tol, approvalStatus: nextStatus, ...superAdminExemptionFields(saOwn ? ['PM_REVIEW'] : []) }, reason, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, tx);
    return u;
  });
  const ahuName = (await ahuNameByEntry([entry as any])).get(entry.id) ?? '?';
  const qnn = await mintQnn('RESUBMIT', entry, ahuName, ctx,
    `PM visit for ${ahuName} resubmitted for ${await qnnDay(planned)}.${qnnNextStep(nextStatus, ctx.userRole)}`);
  return { ...updated, qnn };
}

/**
 * Edit an APPROVED visit (operator 2026-12-07, DECISIONS #58: the "editing approved records" setting).
 *  - NOT_EDITABLE: refused (409 APPROVED_RECORD_NOT_EDITABLE);
 *  - REAPPROVE (default): the visit takes the new date / tolerance and goes back through the steps a
 *    NEW visit goes through (workflow on: PENDING_REVIEW, off: PENDING), flagged edited_after_approval;
 *    until approved again it is not in force (PM_ENTRY_IN_FORCE needs APPROVED);
 *  - DIRECT: the approved visit takes the new values at once and stays APPROVED.
 * A Super Admin's own change goes live at once in both editable modes (2026-10-24, recorded PM_REVIEW).
 * Editors are the configured UPLOAD roles. A visit with work done (written off, PM work recorded, any of
 * its filters PM-cleaned for it) cannot be edited (409 APPROVED_RECORD_WORK_DONE).
 * Before 2026-12-07 a change was staged in pending_planned_date for QA alone, the old date staying in
 * force; changes still staged that way are finished by approveEntries / rejectEntries as before.
 * D03-09 / F-42: the route runs this BEFORE the re-auth gate (a refused request costs no password); the
 * write runs it again.
 */
export async function assertCanEditApproved(ctx: RequestContext, entryId: string, data: PmEntryChange) {
  await checkPmEnabled();
  const mode = await getApprovedRecordEditMode();
  assertApprovedRecordEditable(mode);
  const cfg = await getPmWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.uploadRole, 'edit');
  const entry = await prisma.pmScheduleEntry.findUnique({ where: { id: entryId }, include: { schedule: true } });
  if (!entry) throw new AppError(404, 'NOT_FOUND', 'Entry not found');
  if (entry.approvalStatus !== 'APPROVED') {
    throw new AppError(400, 'INVALID_STATUS', 'Only approved entries can be edited (pending changes require approval)');
  }
  if (entry.skippedAt) throw approvedRecordWorkDoneError('the visit was recorded as not performed');
  if (await prisma.pmExecution.count({ where: { scheduleEntryId: entryId } }) > 0) {
    throw approvedRecordWorkDoneError('PM work was recorded for the visit');
  }
  const progress = (await settlePmVisits(
    [{ id: entry.id, ahuId: entry.schedule.entityId, windowStart: entry.windowStart, windowEnd: entry.windowEnd }],
    await resolvePmReasonKeys(),
  )).get(entry.id);
  if (progress && (progress.completedAt || progress.members.some((m) => m.doneAt))) {
    throw approvedRecordWorkDoneError('filters of the visit were already cleaned for it');
  }

  const planned = new Date(data.plannedDate);
  if (isNaN(planned.getTime())) throw new AppError(400, 'INVALID_DATE', 'Invalid date');
  await assertSeparation(
    entry.scheduleId,
    { plannedDate: planned, toleranceDays: data.toleranceDays ?? entry.toleranceDays, entryId },
    'This visit',
  );
  const reason = requirePmReason(data.reason);
  return { mode, cfg, entry, planned, reason };
}

export async function editApprovedEntry(
  ctx: RequestContext,
  entryId: string,
  data: PmEntryChange,
) {
  const { mode, cfg, entry, planned, reason } = await assertCanEditApproved(ctx, entryId, data);
  const tol = data.toleranceDays ?? entry.toleranceDays;
  const { windowStart, windowEnd } = windowsFor(planned, tol);
  const saOwn = pmReviewSkippedBySuperAdmin(ctx);
  // DIRECT, or a Super Admin's own change: the approved visit takes the new values at once.
  const direct = mode === 'DIRECT' || saOwn;
  const nextStatus = direct ? 'APPROVED' : cfg.workflowEnabled ? 'PENDING_REVIEW' : 'PENDING';
  const ahuName = (await ahuNameByEntry([entry as any])).get(entry.id) ?? '?';
  const now = new Date();

  // The change and its audit row commit together (2026-12-03); the QNN and the deviation follow-up after.
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.pmScheduleEntry.update({
      where: { id: entryId },
      data: {
        plannedDate: planned, month: pmVisitMonth(planned), toleranceDays: tol, windowStart, windowEnd,
        pendingPlannedDate: null, pendingToleranceDays: null, pendingEditBy: null, pendingEditAt: null,
        ...(direct
          ? (saOwn ? { approvedBy: ctx.userSub, approvedByName: ctx.userId, approvedAt: now } : {})
          : {
            approvalStatus: nextStatus, approvalRemarks: null,
            reviewedBy: null, reviewedByName: null, reviewedAt: null, reviewRemarks: null,
            approvedBy: null, approvedByName: null, approvedAt: null,
            rejectedBy: null, rejectedByName: null, rejectedAt: null, rejectionStage: null,
            submittedBy: ctx.userSub, submittedByName: ctx.userId,
            editedAfterApproval: true,
          }),
      },
    });
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole, action: 'APPROVED_RECORD_CHANGED',
      targetType: 'pm_schedule_entry', targetId: entryId,
      beforeValue: { plannedDate: entry.plannedDate, toleranceDays: entry.toleranceDays, approvalStatus: 'APPROVED' },
      afterValue: {
        recordType: 'PM visit', name: `${ahuName} PM visit`, ahuName, mode, plannedDate: data.plannedDate, toleranceDays: tol,
        approvalStatus: nextStatus, ...superAdminExemptionFields(saOwn && mode === 'REAPPROVE' ? ['PM_REVIEW'] : []),
      },
      reason, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
    }, tx);
    return u;
  });
  const moved = `${await qnnDay(entry.plannedDate)} to ${await qnnDay(planned)}`;
  const qnn = await mintQnn('EDIT', entry, ahuName, ctx, direct
    ? `Approved PM visit for ${ahuName} changed by ${ctx.userId}: ${moved}. Updated directly.`
    : `Approved PM visit for ${ahuName} changed by ${ctx.userId}: ${moved}.${qnnNextStep(nextStatus, ctx.userRole)}`);
  // Live at once: the visit's deviation follows the new date now (REAPPROVE: when it is approved again).
  if (direct) await syncDeviationWithVisit(updated, ctx, { movedBy: ctx.userId });
  return { ...updated, qnn };
}

/**
 * Reviewer modifies a PENDING_REVIEW entry in place (date/tolerance) before
 * sending it on for approval. Status stays PENDING_REVIEW. Gated by reviewRole.
 */
// D03-09 (2026-12-01): the route used to take the signature FIRST and only then
// run these refusals; it now runs this before the re-auth gate, and the write
// runs it again.
export async function assertCanModifyReview(ctx: RequestContext, entryId: string, data: PmEntryChange) {
  await checkPmEnabled();
  const cfg = await getPmWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.reviewRole, 'review');
  const entry = await prisma.pmScheduleEntry.findUnique({ where: { id: entryId }, include: { schedule: true } });
  if (!entry) throw new AppError(404, 'NOT_FOUND', 'Entry not found');
  if (entry.approvalStatus !== 'PENDING_REVIEW') {
    throw new AppError(400, 'INVALID_STATUS', 'Only entries awaiting review can be modified by the reviewer');
  }
  const planned = new Date(data.plannedDate);
  if (isNaN(planned.getTime())) throw new AppError(400, 'INVALID_DATE', 'Invalid date');
  // An entry under review may be an EDIT of an approved visit: its live columns
  // hold the approved date and the proposal sits in pending* (D10, 2026-10-21).
  // The reviewer adjusts the PROPOSAL. Writing the live columns changed an
  // approved visit with no approval, and the approval then laid the old
  // proposal on top, discarding the reviewer's change.
  const isEdit = entry.pendingPlannedDate != null;
  const tol = data.toleranceDays ?? (isEdit ? entry.pendingToleranceDays ?? entry.toleranceDays : entry.toleranceDays);
  // Audit 2026-09-24 (C-F4): the review-edit was the one single-entry write with
  // no separation check — a reviewer could move a visit onto a sibling's window.
  await assertSeparation(entry.scheduleId, { plannedDate: planned, toleranceDays: tol, entryId }, 'This visit');
  const reason = requirePmReason(data.reason);
  return { entry, planned, isEdit, tol, reason };
}

export async function modifyReviewEntry(
  ctx: RequestContext,
  entryId: string,
  data: PmEntryChange,
) {
  const { entry, planned, isEdit, tol, reason } = await assertCanModifyReview(ctx, entryId, data);
  const { windowStart, windowEnd } = windowsFor(planned, tol);

  // The change and its audit row commit together (2026-12-03); the QNN after.
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.pmScheduleEntry.update({
      where: { id: entryId },
      data: {
        ...(isEdit
          ? { pendingPlannedDate: planned, pendingToleranceDays: tol }
          : { plannedDate: planned, month: pmVisitMonth(planned), toleranceDays: tol, windowStart, windowEnd }),
        // Record the reviewer touched it, but keep it in the review stage.
        reviewedBy: ctx.userSub, reviewedByName: ctx.userId, reviewedAt: new Date(),
      },
    });
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole, action: 'PM_SCHEDULE_REVIEW_MODIFIED', targetType: 'pm_schedule_entry', targetId: entryId,
      beforeValue: isEdit
        ? { pendingPlannedDate: entry.pendingPlannedDate, pendingToleranceDays: entry.pendingToleranceDays }
        : { plannedDate: entry.plannedDate, toleranceDays: entry.toleranceDays },
      afterValue: isEdit
        ? { pendingPlannedDate: data.plannedDate, pendingToleranceDays: tol }
        : { plannedDate: data.plannedDate, toleranceDays: tol },
      reason,
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
    }, tx);
    return u;
  });
  const ahuName = (await ahuNameByEntry([entry as any])).get(entry.id) ?? '?';
  const qnn = await mintQnn('EDIT', entry, ahuName, ctx, isEdit
    ? `Date change for ${ahuName} PM visit changed at review to ${await qnnDay(planned)}.`
    : `PM visit for ${ahuName} changed at review to ${await qnnDay(planned)}.`);
  return { ...updated, qnn };
}

/** Counts per workflow stage for status badges. */
export async function pendingCounts(_ctx: RequestContext) {
  await checkPmEnabled();
  const baseWhere = { schedule: { status: 'ACTIVE' as const } };
  const [pending, pendingReview, pendingApproval, rejected] = await Promise.all([
    prisma.pmScheduleEntry.count({ where: { ...baseWhere, approvalStatus: 'PENDING' } }),
    prisma.pmScheduleEntry.count({ where: { ...baseWhere, approvalStatus: 'PENDING_REVIEW' } }),
    prisma.pmScheduleEntry.count({ where: { ...baseWhere, approvalStatus: 'PENDING_APPROVAL' } }),
    prisma.pmScheduleEntry.count({ where: { ...baseWhere, approvalStatus: 'REJECTED' } }),
  ]);
  // `pending` (legacy + review + approval) kept for the existing badge consumer.
  return { pending: pending + pendingReview + pendingApproval, pendingReview, pendingApproval, rejected };
}
