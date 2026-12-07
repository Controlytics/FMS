/**
 * Replacement Schedule — entry-level 3-step workflow, reusing the PM workflow
 * config (pm-schedule-approval) for the enable toggle + role gates, and the
 * shared QNN generator. Mirrors pm-schedules/pm-approval.ts but operates on
 * replacementScheduleEntry. `approvalStatus` is independent of `status` (the
 * DUE/IN_PROGRESS/COMPLETED execution lifecycle); only APPROVED entries appear
 * as due replacement tasks.
 */
import type { RequestContext } from '../../types/context.js';
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { requireDecisionRemarks } from '../../lib/decision-remarks.js';
import { requireRemark } from '../../lib/remarks.js';
import { getReplacementWorkflowConfig, assertPmRole, generateQnn, newQnnBatchRef, qnnBatchTag, type QnnAction } from '../pm-schedules/pm-workflow.js';
import { qnnDay, qnnReason, qnnRemarks, qnnNextStep, qnnCount } from '../pm-schedules/qnn-message.js';
import { isSuperAdminOwnWork, superAdminExemptionFields } from '../../lib/super-admin-own-work.js';
import { getApprovedRecordEditMode, assertApprovedRecordEditable, approvedRecordWorkDoneError } from '../../lib/approved-record-edit.js';

const MS_DAY = 86400000;
const windowsFor = (planned: Date, tol: number) => ({
  windowStart: new Date(planned.getTime() - tol * MS_DAY),
  windowEnd: new Date(planned.getTime() + tol * MS_DAY),
});

/**
 * Human-readable descriptor for a single replacement-schedule entry, e.g.
 * "AHU: AHU-12 · Size: 610x610 · Micron: 10µ · Qty: 4". Fed into each audit
 * row's `afterValue.name` so the audit-trail summary renders which AHU/filter
 * was reviewed/approved/rejected (the shared `{targetName}` placeholder resolves
 * from `after.name`) instead of an empty `""`. Each value is titled ("AHU:",
 * "Size:", …) so the one-line summary is self-explanatory — otherwise the four
 * values run together with no way to tell the dimension from the micron.
 */
export const entryLabel = (e: { ahuName: string; filterSize?: string | null; filterMicron?: string | null; qty: number }): string =>
  `AHU: ${e.ahuName}${e.filterSize ? ` · Size: ${e.filterSize}` : ''}${e.filterMicron ? ` · Micron: ${e.filterMicron}µ` : ''} · Qty: ${e.qty}`;

/** Structured entry detail merged into `afterValue` for the audit drill-down panel. */
const entryDetail = (e: any) => ({
  name: entryLabel(e),
  ahuName: e.ahuName,
  filterSize: e.filterSize ?? null,
  filterMicron: e.filterMicron ?? null,
  qty: e.qty,
});

/**
 * "Filter replacement for CWH/RDU (3 filters, 15 micron, size 610x610x150, due
 * 15/10/2026) <what happened>" — the plain-language QNN message (qnn-message.ts).
 * `entry` is the row as it now stands, so a resubmit / review edit names the new date.
 */
async function mintQnn(action: QnnAction, entry: any, ctx: RequestContext, happened: string, batchTag = '') {
  // Tagged for the REPLACEMENT workflow's roles, not PM's (2026-10-24).
  const cfg = await getReplacementWorkflowConfig();
  const spec = [
    qnnCount(entry.qty, 'filter'),
    entry.filterMicron ? `${entry.filterMicron} micron` : null,
    entry.filterSize ? `size ${entry.filterSize}` : null,
    entry.scheduleDate ? `due ${await qnnDay(entry.scheduleDate)}` : null,
  ].filter(Boolean).join(', ');
  return generateQnn(action, {
    pmScheduleEntryId: entry.id, // soft uuid column; holds the replacement entry id
    scheduleId: entry.scheduleId,
    ahuName: entry.ahuName,
    subject: 'Replacement Schedule',
    route: { reviewRole: cfg.reviewRole, approvalRole: cfg.approvalRole },
    message: `Filter replacement for ${entry.ahuName} (${spec}) ${happened}${batchTag}`,
  }, ctx);
}

/**
 * Segregation of duties by USER (2026-10-08, mirrors PM's assertNotOwnEntry,
 * audit 2026-09-24 C-F9): the uploader may not review or approve their own
 * entries, and the reviewer may not also approve or reject at approval. Checked
 * over the whole batch BEFORE any write, so one own entry refuses the call.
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
    throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', `You cannot ${step} a replacement schedule entry you uploaded or reviewed yourself. A different user must sign off.`);
  }
}

/** Batch reference + AHU list for a bulk action (one QNN per entry, tagged "n of N"). */
function batchFor(rows: Array<{ ahuName: string }>) {
  return { ref: rows.length > 1 ? newQnnBatchRef() : null, total: rows.length, ahus: [...new Set(rows.map((r) => r.ahuName))] };
}

/** Review step: approve → PENDING_APPROVAL, reject → REJECTED (stage REVIEW). */
export async function reviewEntries(ctx: RequestContext, entryIds: string[], action: 'approve' | 'reject', remarks?: string) {
  const cfg = await getReplacementWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.reviewRole, 'review', 'replacement schedules');
  // A review that sends an entry on needs a reason too, not only a rejection (D03-13).
  remarks = requireDecisionRemarks(remarks);
  const entries = await prisma.replacementScheduleEntry.findMany({ where: { id: { in: entryIds } } });
  if (entries.length === 0) throw new AppError(404, 'NOT_FOUND', 'No entries found');
  const actionable = entries.filter((e) => e.approvalStatus === 'PENDING_REVIEW');
  assertNotOwnEntry(ctx, actionable, 'review');
  const batch = batchFor(actionable);
  const qnns: string[] = [];
  // Each entry's change and its audit row commit together, one transaction per
  // entry (2026-12-03): the row used to be written after the commit, so a failed
  // audit write left a committed decision with no §11 record. The QNN (its own
  // row + a notification, through the global client) is minted after the commit.
  for (const entry of actionable) {
    if (action === 'approve') {
      await prisma.$transaction(async (tx) => {
        await tx.replacementScheduleEntry.update({
          where: { id: entry.id },
          data: { approvalStatus: 'PENDING_APPROVAL', reviewedBy: ctx.userSub, reviewedByName: ctx.userId, reviewedAt: new Date(), reviewRemarks: remarks },
        });
        // The typed remarks are the audit row's `reason` (2026-12-01); afterValue keeps its copy.
        await auditLog({ userId: ctx.userId, userRole: ctx.userRole, action: 'REPLACEMENT_SCHEDULE_REVIEWED', targetType: 'replacement_schedule_entry', targetId: entry.id, afterValue: { ...entryDetail(entry), remarks }, reason: remarks, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, tx);
      });
      qnns.push(await mintQnn('REVIEW', entry, ctx, `reviewed. Sent for approval.${qnnRemarks(remarks)}`, qnnBatchTag(batch.ref, qnns.length + 1, batch.total, batch.ahus)));
    } else {
      await prisma.$transaction(async (tx) => {
        await tx.replacementScheduleEntry.update({
          where: { id: entry.id },
          data: { approvalStatus: 'REJECTED', rejectionStage: 'REVIEW', rejectedBy: ctx.userSub, rejectedByName: ctx.userId, rejectedAt: new Date(), approvalRemarks: remarks!.trim() },
        });
        await auditLog({ userId: ctx.userId, userRole: ctx.userRole, action: 'REPLACEMENT_SCHEDULE_REJECTED', targetType: 'replacement_schedule_entry', targetId: entry.id, afterValue: { ...entryDetail(entry), stage: 'REVIEW', remarks: remarks!.trim() }, reason: remarks, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, tx);
      });
      qnns.push(await mintQnn('REJECT', entry, ctx, `rejected at review.${qnnReason(remarks)}`, qnnBatchTag(batch.ref, qnns.length + 1, batch.total, batch.ahus)));
    }
  }
  return { processed: qnns.length, qnns };
}

/** Final approval: PENDING_APPROVAL (or legacy PENDING) → APPROVED. */
export async function approveEntries(ctx: RequestContext, entryIds: string[], comment?: string) {
  const cfg = await getReplacementWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.approvalRole, 'approve', 'replacement schedules');
  comment = requireDecisionRemarks(comment); // an approval says why too (D03-13)
  const entries = await prisma.replacementScheduleEntry.findMany({ where: { id: { in: entryIds } } });
  if (entries.length === 0) throw new AppError(404, 'NOT_FOUND', 'No entries found');
  const actionable = entries.filter((e) => e.approvalStatus === 'PENDING_APPROVAL' || e.approvalStatus === 'PENDING');
  assertNotOwnEntry(ctx, actionable, 'approve');
  const batch = batchFor(actionable);
  const qnns: string[] = [];
  for (const entry of actionable) {
    // The change and its audit row commit together (2026-12-03); the QNN after.
    await prisma.$transaction(async (tx) => {
      await tx.replacementScheduleEntry.update({
        where: { id: entry.id },
        data: { approvalStatus: 'APPROVED', approvalRemarks: comment, approvedBy: ctx.userSub, approvedByName: ctx.userId, approvedAt: new Date(), rejectionStage: null, rejectedBy: null, rejectedByName: null, rejectedAt: null, editedAfterApproval: false },
      });
      await auditLog({ userId: ctx.userId, userRole: ctx.userRole, action: 'REPLACEMENT_SCHEDULE_APPROVED', targetType: 'replacement_schedule_entry', targetId: entry.id, afterValue: { ...entryDetail(entry), comment }, reason: comment, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, tx);
    });
    qnns.push(await mintQnn('APPROVE', entry, ctx, `approved.${qnnRemarks(comment)}`, qnnBatchTag(batch.ref, qnns.length + 1, batch.total, batch.ahus)));
  }
  return { processed: qnns.length, qnns };
}

/** Reject at the approval stage. */
export async function rejectEntries(ctx: RequestContext, entryIds: string[], remarks: string) {
  const cfg = await getReplacementWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.approvalRole, 'approve', 'replacement schedules');
  // THE remarks rule (trimmed, >= 3, <= REMARK_MAX), same as the route's check.
  remarks = requireRemark(remarks);
  const entries = await prisma.replacementScheduleEntry.findMany({ where: { id: { in: entryIds } } });
  if (entries.length === 0) throw new AppError(404, 'NOT_FOUND', 'No entries found');
  const actionable = entries.filter((e) => e.approvalStatus === 'PENDING_APPROVAL' || e.approvalStatus === 'PENDING');
  assertNotOwnEntry(ctx, actionable, 'reject');
  const batch = batchFor(actionable);
  const qnns: string[] = [];
  for (const entry of actionable) {
    // The change and its audit row commit together (2026-12-03); the QNN after.
    await prisma.$transaction(async (tx) => {
      await tx.replacementScheduleEntry.update({
        where: { id: entry.id },
        data: { approvalStatus: 'REJECTED', rejectionStage: 'APPROVAL', rejectedBy: ctx.userSub, rejectedByName: ctx.userId, rejectedAt: new Date(), approvalRemarks: remarks.trim() },
      });
      await auditLog({ userId: ctx.userId, userRole: ctx.userRole, action: 'REPLACEMENT_SCHEDULE_REJECTED', targetType: 'replacement_schedule_entry', targetId: entry.id, afterValue: { ...entryDetail(entry), stage: 'APPROVAL', remarks: remarks.trim() }, reason: remarks, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, tx);
    });
    qnns.push(await mintQnn('REJECT', entry, ctx, `rejected at approval.${qnnReason(remarks)}`, qnnBatchTag(batch.ref, qnns.length + 1, batch.total, batch.ahus)));
  }
  return { processed: qnns.length, qnns };
}

/** The body of a replacement resubmit / reviewer change. `reason` is required (2026-12-01, D2). */
export interface ReplacementEntryChange { scheduleDate: string; toleranceDays?: number; qty?: number; reason?: string }

/** THE remarks rule, kind `remark`, for the reason a resubmit / reviewer change asks for. */
const requireReason = (v: unknown) => requireRemark(v, { label: 'A reason' });

/**
 * Every refusal of a resubmit, run by the route BEFORE the re-auth gate
 * (D03-09, 2026-12-01: the route used to sign first) and again by the write.
 * The reason is checked last, after the entry, status and date.
 */
export async function assertCanResubmit(ctx: RequestContext, entryId: string, data: ReplacementEntryChange) {
  // Step 1 of the separation-of-duties chain, as the upload applies it: the
  // configured UPLOAD role (2026-12-01). A re-submission puts the row back into
  // the workflow, and it was open to anyone holding REPLACEMENT_SCHEDULE_UPLOAD.
  // A Super Admin passes (assertPmRole), so its own-work behaviour is unchanged.
  const cfg = await getReplacementWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.uploadRole, 're-submit', 'replacement schedules');
  const entry = await prisma.replacementScheduleEntry.findUnique({ where: { id: entryId } });
  if (!entry) throw new AppError(404, 'NOT_FOUND', 'Entry not found');
  if (entry.approvalStatus !== 'REJECTED') throw new AppError(400, 'INVALID_STATUS', 'Only rejected entries can be re-submitted');
  const planned = new Date(`${data.scheduleDate}T00:00:00Z`);
  if (isNaN(planned.getTime())) throw new AppError(400, 'INVALID_DATE', 'Invalid date');
  return { entry, planned, reason: requireReason(data.reason) };
}

/** Re-submit a rejected entry (corrected date/tolerance/qty) → back to PENDING_REVIEW. */
export async function resubmitEntry(ctx: RequestContext, entryId: string, data: ReplacementEntryChange) {
  const cfg = await getReplacementWorkflowConfig();
  const { entry, planned, reason } = await assertCanResubmit(ctx, entryId, data);
  const tol = data.toleranceDays ?? entry.toleranceDays;
  const { windowStart, windowEnd } = windowsFor(planned, tol);
  // A Super Admin's own re-submission is not held (2026-10-24): APPROVED like
  // workflow OFF, recorded REPLACEMENT_REVIEW.
  const reviewSkipped = cfg.workflowEnabled && isSuperAdminOwnWork(ctx);
  // The change and its audit row commit together (2026-12-03); the QNN after.
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.replacementScheduleEntry.update({
      where: { id: entryId },
      data: {
        scheduleDate: planned, toleranceDays: tol, windowStart, windowEnd, ...(data.qty != null ? { qty: data.qty } : {}),
        approvalStatus: cfg.workflowEnabled && !reviewSkipped ? 'PENDING_REVIEW' : 'APPROVED',
        approvalRemarks: null, reviewedBy: null, reviewedByName: null, reviewedAt: null, reviewRemarks: null,
        approvedBy: null, approvedByName: null, approvedAt: null, rejectedBy: null, rejectedByName: null, rejectedAt: null, rejectionStage: null,
        submittedBy: ctx.userSub, submittedByName: ctx.userId,
      },
    });
    await auditLog({ userId: ctx.userId, userRole: ctx.userRole, action: 'REPLACEMENT_SCHEDULE_RESUBMITTED', targetType: 'replacement_schedule_entry', targetId: entryId, afterValue: { ...entryDetail(entry), scheduleDate: data.scheduleDate, toleranceDays: tol, ...superAdminExemptionFields(reviewSkipped ? ['REPLACEMENT_REVIEW'] : []) }, reason, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, tx);
    return u;
  });
  const qnn = await mintQnn('RESUBMIT', updated, ctx, `resubmitted.${qnnNextStep(updated.approvalStatus, ctx.userRole)}`);
  return { ...updated, qnn };
}

/**
 * Edit an APPROVED row (operator 2026-12-07, DECISIONS #58: the "editing approved records" setting).
 * NOT_EDITABLE: refused. REAPPROVE (default): the row takes the new date / tolerance / qty and goes back
 * through the steps a NEW row goes through (workflow on: PENDING_REVIEW; off: approved at once), flagged
 * edited_after_approval, and is not in force (tasks, credit, cleaning block) until approved again. DIRECT:
 * updated at once, stays APPROVED. A Super Admin's own change is not held. Editors are the configured
 * UPLOAD roles. A row with a filter already replaced for it cannot be edited (409 APPROVED_RECORD_WORK_DONE).
 * The route runs this before the re-auth gate (D03-09); the write runs it again.
 */
export async function assertCanEditApproved(ctx: RequestContext, entryId: string, data: ReplacementEntryChange) {
  const mode = await getApprovedRecordEditMode();
  assertApprovedRecordEditable(mode);
  const cfg = await getReplacementWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.uploadRole, 'edit', 'replacement schedules');
  const entry = await prisma.replacementScheduleEntry.findUnique({ where: { id: entryId } });
  if (!entry) throw new AppError(404, 'NOT_FOUND', 'Entry not found');
  if (entry.approvalStatus !== 'APPROVED') throw new AppError(400, 'INVALID_STATUS', 'Only approved entries can be edited');
  if (entry.qtyReplaced > 0 || await prisma.replacementExecution.count({ where: { entryId } }) > 0) {
    throw approvedRecordWorkDoneError('filters were already replaced for this row');
  }
  const planned = new Date(`${data.scheduleDate}T00:00:00Z`);
  if (isNaN(planned.getTime())) throw new AppError(400, 'INVALID_DATE', 'Invalid date');
  return { mode, cfg, entry, planned, reason: requireReason(data.reason) };
}

export async function editApprovedEntry(ctx: RequestContext, entryId: string, data: ReplacementEntryChange) {
  const { mode, cfg, entry, planned, reason } = await assertCanEditApproved(ctx, entryId, data);
  const tol = data.toleranceDays ?? entry.toleranceDays;
  const { windowStart, windowEnd } = windowsFor(planned, tol);
  const saOwn = isSuperAdminOwnWork(ctx);
  // DIRECT, a Super Admin's own change, or the workflow off (a new row is approved at once then).
  const direct = mode === 'DIRECT' || saOwn || !cfg.workflowEnabled;
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.replacementScheduleEntry.update({
      where: { id: entryId },
      data: {
        scheduleDate: planned, toleranceDays: tol, windowStart, windowEnd, ...(data.qty != null ? { qty: data.qty } : {}),
        ...(direct ? {} : {
          approvalStatus: 'PENDING_REVIEW', approvalRemarks: null,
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
      targetType: 'replacement_schedule_entry', targetId: entryId,
      beforeValue: { ...entryDetail(entry), scheduleDate: entry.scheduleDate, toleranceDays: entry.toleranceDays, qty: entry.qty, approvalStatus: 'APPROVED' },
      afterValue: {
        ...entryDetail(entry), recordType: 'Replacement schedule row', mode, scheduleDate: data.scheduleDate, toleranceDays: tol,
        qty: data.qty ?? entry.qty, approvalStatus: u.approvalStatus,
        ...superAdminExemptionFields(saOwn && mode === 'REAPPROVE' && cfg.workflowEnabled ? ['REPLACEMENT_REVIEW'] : []),
      },
      reason, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
    }, tx);
    return u;
  });
  const qnn = await mintQnn('EDIT', updated, ctx, direct
    ? `approved row changed by ${ctx.userId}: updated directly.`
    : `approved row changed by ${ctx.userId}.${qnnNextStep(updated.approvalStatus, ctx.userRole)}`);
  return { ...updated, qnn };
}

/** Every refusal of a reviewer change, before the re-auth gate and again in the write (see assertCanResubmit). */
export async function assertCanModifyReview(ctx: RequestContext, entryId: string, data: ReplacementEntryChange) {
  const cfg = await getReplacementWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.reviewRole, 'review', 'replacement schedules');
  const entry = await prisma.replacementScheduleEntry.findUnique({ where: { id: entryId } });
  if (!entry) throw new AppError(404, 'NOT_FOUND', 'Entry not found');
  if (entry.approvalStatus !== 'PENDING_REVIEW') throw new AppError(400, 'INVALID_STATUS', 'Only entries awaiting review can be modified by the reviewer');
  const planned = new Date(`${data.scheduleDate}T00:00:00Z`);
  if (isNaN(planned.getTime())) throw new AppError(400, 'INVALID_DATE', 'Invalid date');
  return { entry, planned, reason: requireReason(data.reason) };
}

/** Reviewer modifies a PENDING_REVIEW entry in place (stays in review). */
export async function modifyReviewEntry(ctx: RequestContext, entryId: string, data: ReplacementEntryChange) {
  const { entry, planned, reason } = await assertCanModifyReview(ctx, entryId, data);
  const tol = data.toleranceDays ?? entry.toleranceDays;
  const { windowStart, windowEnd } = windowsFor(planned, tol);
  // The change and its audit row commit together (2026-12-03); the QNN after.
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.replacementScheduleEntry.update({
      where: { id: entryId },
      data: { scheduleDate: planned, toleranceDays: tol, windowStart, windowEnd, ...(data.qty != null ? { qty: data.qty } : {}), reviewedBy: ctx.userSub, reviewedByName: ctx.userId, reviewedAt: new Date() },
    });
    await auditLog({ userId: ctx.userId, userRole: ctx.userRole, action: 'REPLACEMENT_SCHEDULE_REVIEW_MODIFIED', targetType: 'replacement_schedule_entry', targetId: entryId, afterValue: { ...entryDetail(entry), scheduleDate: data.scheduleDate, toleranceDays: tol }, reason, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, tx);
    return u;
  });
  const qnn = await mintQnn('EDIT', updated, ctx, 'changed at review.');
  return { ...updated, qnn };
}
