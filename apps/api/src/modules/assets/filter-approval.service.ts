/**
 * Filter create/upload → review → approve workflow: the review side.
 *
 * Mirrors pm-approval.ts (reviewEntries / approveEntries / rejectEntries /
 * resubmitEntry) so an operator who knows the PM screens already knows this one.
 * Every action takes an ARRAY of filter ids: a bulk upload creates up to 200
 * filters at once, and "these 198 are fine, those 2 are wrong" has to work.
 *
 * Status flow (statuses reuse PmEntryApprovalStatus — see schema.prisma):
 *
 *   create/upload ─▶ PENDING_REVIEW ─review─▶ PENDING_APPROVAL ─approve─▶ APPROVED
 *                          │                        │
 *                          └────────reject──────────┴──▶ REJECTED ─resubmit─▶ PENDING_REVIEW
 *
 * Only APPROVED filters can be operated (assertFilterOperable).
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { auditLog, type AuditTx } from '../../lib/audit.js';
import { getLogger } from '../../lib/logger.js';
import type { RequestContext } from '../../types/context.js';
import { getFilterWorkflowConfig, assertPmRole, initialApprovalStatus, filterReviewSkippedBySuperAdmin } from './filter-workflow.js';
import { superAdminExemptionFields } from '../../lib/super-admin-own-work.js';
import { mintFilterQnns, filterSubmissionNote } from './filter-qnn.js';
import { qnnReason } from '../pm-schedules/qnn-message.js';
import { requireRemark } from '../../lib/remarks.js';
import { filterService } from './services/filter.service.js';
import { lockFilterAndAssertAhuOffTx } from './ahu-gate-targets.js';
import type { FilterEditFields } from './filter-edit-fields.js';
import { getApprovedRecordEditMode, assertApprovedRecordEditable, approvedRecordWorkDoneError } from '../../lib/approved-record-edit.js';

const approvalLog = getLogger('filter-approval');

/** Filters in the workflow, for the Filters page's review actions. */
export async function listPendingFilters(_ctx: RequestContext, status?: string) {
  const where = status
    ? { approvalStatus: status as any }
    : { approvalStatus: { in: ['PENDING_REVIEW', 'PENDING_APPROVAL', 'REJECTED'] as any } };
  const rows = await prisma.assetInstance.findMany({
    where: { ...where, isActive: true, template: { templateKind: 'FILTER' } },
    select: {
      id: true, name: true, parentId: true, approvalStatus: true,
      submittedByName: true, submittedAt: true,
      reviewedByName: true, reviewedAt: true, reviewRemarks: true,
      approvedByName: true, approvedAt: true, approvalRemarks: true,
      rejectedByName: true, rejectedAt: true, rejectionRemarks: true,
    },
    orderBy: { submittedAt: 'desc' },
  });
  return { data: rows, total: rows.length };
}

/**
 * Load the filters an action is about and refuse the whole call unless every one
 * is in the expected state.
 *
 * All-or-nothing on purpose: a partial success would leave the operator to work
 * out which of 200 rows moved. PM's approveEntries takes the same line.
 */
async function loadInState(filterIds: string[], expected: string[], action: string) {
  if (!filterIds?.length) throw new AppError(400, 'NO_FILTERS', 'Select at least one filter');
  const rows = await prisma.assetInstance.findMany({
    where: { id: { in: filterIds } },
    select: { id: true, name: true, approvalStatus: true, submittedBy: true, reviewedBy: true },
  });
  if (rows.length !== filterIds.length) {
    throw new AppError(404, 'NOT_FOUND', 'One or more filters no longer exist');
  }
  const wrong = rows.filter(r => !expected.includes(r.approvalStatus as string));
  if (wrong.length > 0) {
    throw new AppError(
      409, 'INVALID_STATUS',
      `Cannot ${action}: ${wrong.map(w => `"${w.name}" is ${w.approvalStatus}`).join(', ')}. Expected ${expected.join(' or ')}.`,
      { filters: wrong.map(w => ({ id: w.id, name: w.name, approvalStatus: w.approvalStatus })) },
    );
  }
  return rows;
}

/**
 * Segregation of duties by USER (QA OQ-18 / BR-061, operator decision
 * 2026-10-19 "require a different person"). Same rule as PM
 * (`pm-approval.ts assertNotOwnEntry`) and replacement schedules: the person who
 * created / uploaded a filter may not review, approve or reject it, and the
 * reviewer may not also approve it. Before this, role separation was the only
 * guard, so with one person holding both roles (or a blank reviewRole) the same
 * user could submit and approve. All-or-nothing, like the state check: one own
 * filter in a batch refuses the batch and names it.
 */
function assertNotOwnFilter(
  ctx: RequestContext,
  rows: Array<{ name: string; submittedBy: string | null; reviewedBy: string | null; approvalStatus?: unknown }>,
  step: 'review' | 'approve' | 'reject',
) {
  // A-07 (2026-10-21): fail CLOSED. A request with no caller id cannot prove it
  // is a different person, so it is refused rather than waved through.
  if (!ctx.userSub) {
    throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The signing user could not be identified, so separation of duties cannot be verified.');
  }
  // The reviewer may not also sign the APPROVAL step - approving it, or (since
  // 2026-10-21, A-06) rejecting it there - same rule as PM and replacement.
  const atApproval = (r: { approvalStatus?: unknown }) => step === 'approve' || (step === 'reject' && r.approvalStatus === 'PENDING_APPROVAL');
  const own = rows.filter((r) => r.submittedBy === ctx.userSub || (atApproval(r) && r.reviewedBy === ctx.userSub));
  if (own.length) {
    throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN',
      `You cannot ${step} a filter you created or reviewed yourself (${own.map((r) => `"${r.name}"`).join(', ')}). A different user must sign off.`);
  }
}

async function auditEach(tx: AuditTx, rows: { id: string; name: string }[], ctx: RequestContext, action: string, after: Record<string, unknown>, reason?: string) {
  // One row per filter, not one per batch: an inspector asks "who approved THIS
  // filter", and a batch-level row cannot answer that.
  for (const r of rows) {
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole,
      action, targetType: 'asset_instance', targetId: r.id,
      afterValue: { filterName: r.name, ...after },
      ...(reason ? { reason } : {}),
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    }, tx);
  }
}

/**
 * How many filters one decision transaction covers (2026-12-03, lead decision).
 * 100 rows measured ≈ 0.5–0.7 s on an idle test DB, well inside Prisma's default
 * 5 s interactive-transaction timeout, which every chunk uses.
 */
export const DECISION_CHUNK_SIZE = 100;

/**
 * A review / approval / rejection changes each filter's status and writes that
 * filter's audit row in the SAME transaction (2026-12-03): a decided filter never
 * lacks its §11 record. Before, one updateMany committed the whole batch's status
 * and the rows were written afterwards, one by one, on their own.
 *
 * A batch has no size limit (a bulk upload alone makes up to 200 filters), so it
 * runs in chunks of DECISION_CHUNK_SIZE, one transaction each, in the order the
 * caller listed the filters. The audit-chain lock is then held for one chunk at a
 * time — as it was when every row was its own transaction — instead of for the
 * whole batch, and no batch that used to succeed is refused by a timeout.
 *
 * Partial progress: if a chunk fails, the chunks before it STAY committed (each
 * filter with its row), the failing chunk and every later one are untouched, and
 * the chunk's error is thrown UNCHANGED. That is the answer the caller got before
 * this change too — a failed audit write threw, after the whole batch's status had
 * already committed — and neither version returns a partial result: the decided
 * filters show their new status and their audit rows, and a retry of the same
 * selection is refused 409 INVALID_STATUS naming them (loadInState). The split is
 * logged (warn, so it also lands in the error log). No QNN is minted when a chunk
 * fails, as before.
 */
async function decideInChunks(
  verb: 'review' | 'approve' | 'reject',
  rows: Array<{ id: string; name: string }>,
  filterIds: string[],
  data: Prisma.AssetInstanceUpdateManyMutationInput,
  ctx: RequestContext, action: string, after: Record<string, unknown>, reason: string,
) {
  const position = new Map(filterIds.map((id, i) => [id, i]));
  const ordered = [...rows].sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
  const chunks: Array<typeof ordered> = [];
  for (let i = 0; i < ordered.length; i += DECISION_CHUNK_SIZE) chunks.push(ordered.slice(i, i + DECISION_CHUNK_SIZE));

  let committed = 0;
  for (const [index, chunk] of chunks.entries()) {
    try {
      await prisma.$transaction(async (tx) => {
        await tx.assetInstance.updateMany({ where: { id: { in: chunk.map((r) => r.id) } }, data });
        await auditEach(tx, chunk, ctx, action, after, reason);
      });
    } catch (err) {
      if (chunks.length > 1) {
        approvalLog.warn(
          { verb, chunk: index + 1, chunks: chunks.length, committedFilters: committed, uncommittedFilters: ordered.length - committed, user: ctx.userId },
          `Filter ${verb} stopped at chunk ${index + 1} of ${chunks.length}: ${committed} of ${ordered.length} filters were decided (each with its audit row); the other ${ordered.length - committed} are unchanged`,
        );
      }
      throw err;
    }
    committed += chunk.length;
  }
}

/**
 * Approval/decision flows require remarks (CLAUDE.md): a review or an approval
 * says why as much as a rejection does (2026-10-22; both used to be optional).
 * THE remarks rule since 2026-12-01 (`@digilog/shared` remarks.ts): at least 3
 * characters once trimmed, at most 2000. This file used to accept a single
 * character, which the web dialogs sent and every other decision refused.
 * The routes refuse a short one BEFORE the re-auth gate (400 REMARKS_REQUIRED,
 * `requireRemark`); each decision below runs the same rule again for any other
 * caller of the service.
 */
export { DECISION_REMARKS_MESSAGE, hasDecisionRemarks } from '../../lib/decision-remarks.js';
const requireDecisionRemarks = (remarks: unknown) => requireRemark(remarks, { label: 'Remarks' });
const requireRejectionReason = (remarks: unknown) => requireRemark(remarks, { label: 'Rejection reason' });
/** Resubmitting is an operational action: a reason of at least 3 characters (2026-12-01, D2). */
export const requireResubmitReason = (reason: unknown) => requireRemark(reason, { label: 'Reason for resubmitting' });

/**
 * D03-09 / F-42 (2026-10-22): every refusal a decision can give, with no write.
 * The routes run these BEFORE the re-auth gate (a refused decision costs no
 * password and leaves no REAUTH_* row); each decision runs its own again.
 */
export async function assertCanReview(ctx: RequestContext, filterIds: string[], remarks?: string) {
  const why = requireDecisionRemarks(remarks);
  const cfg = await getFilterWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.reviewRole, 'review', 'filters');
  const rows = await loadInState(filterIds, ['PENDING_REVIEW'], 'review');
  assertNotOwnFilter(ctx, rows, 'review');
  return { why, rows };
}

export async function reviewFilters(ctx: RequestContext, filterIds: string[], remarks?: string) {
  const { why, rows } = await assertCanReview(ctx, filterIds, remarks);

  await decideInChunks('review', rows, filterIds, {
    approvalStatus: 'PENDING_APPROVAL',
    reviewedBy: ctx.userSub ?? null, reviewedByName: ctx.userId ?? null,
    reviewedAt: new Date(), reviewRemarks: why,
  }, ctx, 'FILTER_REVIEWED', { reviewRemarks: why }, why);
  // One QNN per filter, tagged for the approval role (2026-10-24, filter-qnn.ts).
  const qnns = await mintFilterQnns('REVIEW', rows, ctx, 'reviewed. Sent for approval.');
  return { reviewed: rows.length, filters: rows.map(r => r.name), qnns };
}

export async function assertCanApprove(ctx: RequestContext, filterIds: string[], remarks?: string) {
  const why = requireDecisionRemarks(remarks);
  const cfg = await getFilterWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.approvalRole, 'approve', 'filters');
  // PENDING_REVIEW is accepted as well so an approver is not blocked when the
  // workflow was switched on after the filters were created, or when no review
  // role is configured and review is therefore a no-op step.
  // Audit 2026-09-24 (A-F3): the comment above was never enforced — with a
  // reviewRole configured (MANAGER live) QA could approve straight from
  // PENDING_REVIEW, skipping the review and leaving reviewedBy null.
  const approvable = cfg.reviewRole ? ['PENDING_APPROVAL'] : ['PENDING_APPROVAL', 'PENDING_REVIEW'];
  const rows = await loadInState(filterIds, approvable, 'approve');
  assertNotOwnFilter(ctx, rows, 'approve');
  return { why, rows };
}

export async function approveFilters(ctx: RequestContext, filterIds: string[], remarks?: string) {
  const { why, rows } = await assertCanApprove(ctx, filterIds, remarks);

  await decideInChunks('approve', rows, filterIds, {
    approvalStatus: 'APPROVED',
    approvedBy: ctx.userSub ?? null, approvedByName: ctx.userId ?? null,
    approvedAt: new Date(), approvalRemarks: why,
    editedAfterApproval: false, // 2026-12-07: an edited approved filter is approved again
  }, ctx, 'FILTER_APPROVED', { approvalRemarks: why }, why);
  const qnns = await mintFilterQnns('APPROVE', rows, ctx, 'approved. It can now be cleaned.');
  return { approved: rows.length, filters: rows.map(r => r.name), qnns };
}

/**
 * Reject. Each step is rejected by ITS role (operator decision 2026-10-21, A-06,
 * matching PM and replacement schedules): a filter waiting for review is
 * rejected by the review role, one waiting for approval only by the approval
 * role - the reviewer no longer acts at the approval step. With no review role
 * configured the review step is a no-op, so the approval role may reject there.
 *
 * The row SURVIVES as REJECTED rather than being deleted: the rejection reason
 * and attribution are the record of why it was refused, and the uploader
 * corrects that same row (see resubmitFilter). Its name therefore stays taken.
 */
export async function assertCanReject(ctx: RequestContext, filterIds: string[], remarks: string) {
  const why = requireRejectionReason(remarks);
  const cfg = await getFilterWorkflowConfig();
  const rows = await loadInState(filterIds, ['PENDING_REVIEW', 'PENDING_APPROVAL'], 'reject');
  if (ctx.userRole !== 'SUPER_ADMIN') {
    const roleFor = (status: unknown) => (status === 'PENDING_REVIEW' && cfg.reviewRole ? cfg.reviewRole : cfg.approvalRole);
    const notMine = rows.filter((r) => { const role = roleFor(r.approvalStatus); return role && role !== ctx.userRole; });
    if (notMine.length) {
      throw new AppError(403, 'FORBIDDEN_ROLE',
        `You cannot reject ${notMine.map((r) => `"${r.name}"`).join(', ')} at its current step: ${[...new Set(notMine.map((r) => `${r.approvalStatus === 'PENDING_REVIEW' ? 'review' : 'approval'} is decided by role "${roleFor(r.approvalStatus)}"`))].join('; ')}.`);
    }
  }
  assertNotOwnFilter(ctx, rows, 'reject');
  return { why, rows };
}

export async function rejectFilters(ctx: RequestContext, filterIds: string[], remarks: string) {
  const { why, rows } = await assertCanReject(ctx, filterIds, remarks);

  await decideInChunks('reject', rows, filterIds, {
    approvalStatus: 'REJECTED',
    rejectedBy: ctx.userSub ?? null, rejectedByName: ctx.userId ?? null,
    rejectedAt: new Date(), rejectionRemarks: why,
  }, ctx, 'FILTER_REJECTED', { rejectionRemarks: why }, why);
  // The step each filter was rejected at, from the status it had (rows were read before the update).
  const stepOf = new Map(rows.map((r) => [r.id, r.approvalStatus === 'PENDING_REVIEW' ? 'review' : 'approval']));
  const qnns = await mintFilterQnns('REJECT', rows, ctx, (f) => `rejected at ${stepOf.get(f.id)}.${qnnReason(why)}`);
  return { rejected: rows.length, filters: rows.map(r => r.name), qnns };
}

/**
 * Resubmit a rejected filter. Clears every review/approve/reject field and puts
 * it back at the start, exactly as PM's resubmitEntry does — a rejection you can
 * only resubmit unchanged would be a dead end.
 *
 * Edit-and-resubmit in ONE step (operator 2026-12-01): the request may carry the
 * corrected values — the fields of the FILTER_EDIT dialog (name, set, field
 * options, last-cleaning date). They go through filterService.prepareUpdate /
 * applyUpdateTx, the SAME validation and write as PUT /api/hierarchy/filters/:id
 * (never a second write path), and are applied in the SAME transaction as the
 * REJECTED → PENDING_REVIEW flip, under the resubmit's one signature. Values
 * equal to the stored ones are no change; a resubmit with none still works.
 */
export async function assertCanResubmit(ctx: RequestContext, filterId: string, reason: unknown, fields?: FilterEditFields) {
  // The reason first (2026-12-01, D2): it is the cheapest check, and the request
  // used to carry no reason at all, so the FILTER_RESUBMITTED row said nothing.
  const why = requireResubmitReason(reason);
  const rows = await loadInState([filterId], ['REJECTED'], 're-submit');
  const cfg = await getFilterWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.uploadRole, 're-submit', 'filters');
  // The corrections: name, duplicate name, retired / deactivated filter, field
  // values — refused here, before the signature (D03-09).
  const edit = fields ? await filterService.prepareUpdate(filterId, fields) : null;
  return { why, rows, cfg, edit };
}

export async function resubmitFilter(ctx: RequestContext, filterId: string, reason: unknown, fields?: FilterEditFields) {
  const { why, rows, cfg, edit } = await assertCanResubmit(ctx, filterId, reason, fields);
  const changedFields = edit?.changedFields ?? [];
  // A Super Admin's own re-submission is not held for review (2026-10-24): it goes
  // straight to APPROVED, recorded FILTER_REVIEW; everyone else back to review.
  const reviewSkipped = filterReviewSkippedBySuperAdmin(cfg, ctx);
  const nextStatus = reviewSkipped ? initialApprovalStatus(cfg, ctx) : 'PENDING_REVIEW';
  const name = (changedFields.includes('name') && edit?.name) || rows[0].name;

  // ONE transaction: the corrections (and their ASSET_UPDATED row, reason = the
  // typed reason), the status flip and the FILTER_RESUBMITTED row. Any refusal
  // rolls back the corrections with it.
  await prisma.$transaction(async (tx) => {
    // AHU ON/OFF, repeated in the transaction (2026-12-02): the route refused a
    // running AHU before the signature; an ON approval landing since is caught
    // here (with or without carried corrections), before anything is written.
    await lockFilterAndAssertAhuOffTx(tx, filterId);
    if (edit && changedFields.length > 0) {
      await filterService.applyUpdateTx(tx, filterId, edit, ctx, { reason: why });
    }
    // Still REJECTED? A decision taken between the checks above and this write
    // (another tab, a reviewer) must not be overwritten.
    const flipped = await tx.assetInstance.updateMany({
      where: { id: filterId, approvalStatus: 'REJECTED' },
      data: {
        approvalStatus: nextStatus,
        submittedBy: ctx.userSub ?? null, submittedByName: ctx.userId ?? null, submittedAt: new Date(),
        reviewedBy: null, reviewedByName: null, reviewedAt: null, reviewRemarks: null,
        approvedBy: null, approvedByName: null, approvedAt: null, approvalRemarks: null,
        rejectedBy: null, rejectedByName: null, rejectedAt: null, rejectionRemarks: null,
      },
    });
    if (flipped.count !== 1) {
      throw new AppError(409, 'INVALID_STATUS', `Cannot re-submit: "${rows[0].name}" is no longer REJECTED.`);
    }
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole,
      action: 'FILTER_RESUBMITTED', targetType: 'asset_instance', targetId: filterId,
      afterValue: {
        filterName: name, resubmitReason: why,
        ...(changedFields.length > 0 ? { changedFields } : {}),
        ...superAdminExemptionFields(reviewSkipped ? ['FILTER_REVIEW'] : []),
      },
      reason: why,
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    }, tx);
  });
  // The QNN is a notification, not the record: minted after the commit, as before.
  const [qnn] = await mintFilterQnns('RESUBMIT', [{ ...rows[0], name }], ctx, filterSubmissionNote('resubmitted', nextStatus));
  return { resubmitted: name, approvalStatus: nextStatus, qnn, changedFields };
}

/**
 * Edit an APPROVED filter (operator 2026-12-07, DECISIONS #58: the "editing approved records" setting),
 * PUT /api/hierarchy/filters/:id. NOT_EDITABLE: refused (409 APPROVED_RECORD_NOT_EDITABLE). REAPPROVE
 * (default): the edit is applied and the filter goes back through the steps a NEW filter goes through
 * (workflow on: PENDING_REVIEW, so it cannot be cleaned, tagged, retired or replaced until approved
 * again; workflow off or a Super Admin's own edit: stays APPROVED), flagged edited_after_approval. DIRECT:
 * applied, stays APPROVED (the edit as it was before 2026-12-07). Editors are the configured create /
 * upload roles. A filter with a cleaning cycle in progress cannot be edited (409 APPROVED_RECORD_WORK_DONE).
 * Returns null for a filter that is not APPROVED: its edit is unchanged. Runs before the signature
 * (D03-09) and again in the write.
 */
export async function assertCanEditApprovedFilter(ctx: RequestContext, filterId: string) {
  const row = await prisma.assetInstance.findUnique({
    where: { id: filterId },
    select: { id: true, name: true, approvalStatus: true, approvedAt: true, createdAt: true, inServiceSince: true },
  });
  if (!row || row.approvalStatus !== 'APPROVED') return null;
  const mode = await getApprovedRecordEditMode();
  assertApprovedRecordEditable(mode);
  const cfg = await getFilterWorkflowConfig();
  assertPmRole(ctx.userRole, cfg.uploadRole, 'edit', 'filters');
  const details = await prisma.filterDetails.findUnique({ where: { assetInstanceId: filterId }, select: { currentCycleId: true } });
  if (details?.currentCycleId) {
    const active = await prisma.cleaningCycle.findFirst({ where: { id: details.currentCycleId, status: 'IN_PROGRESS' }, select: { cycleCode: true } });
    if (active) throw approvedRecordWorkDoneError(`cleaning cycle ${active.cycleCode} is in progress`);
  }
  return { mode, cfg, row };
}

/** The filter edit of PUT /api/hierarchy/filters/:id, with the approved-record rule above. */
export async function editFilter(ctx: RequestContext, filterId: string, input: FilterEditFields, reason: string) {
  const approved = await assertCanEditApprovedFilter(ctx, filterId);
  const prepared = await filterService.prepareUpdate(filterId, input);
  const nextStatus = approved?.mode === 'REAPPROVE' ? initialApprovalStatus(approved.cfg, ctx) : null;
  const changed = prepared.changedFields.length > 0;
  const reapprove = nextStatus != null && nextStatus !== 'APPROVED' && changed;
  // Every change to an APPROVED filter is recorded as one, in every mode, like a PM visit and a replacement row;
  // a Super Admin's own edit that skipped the review step says so (tier-1 own work, 2026-10-24).
  const reviewSkipped = approved?.mode === 'REAPPROVE' && filterReviewSkippedBySuperAdmin(approved.cfg, ctx);
  const name = (prepared.changedFields.includes('name') && prepared.name) || approved?.row.name || prepared.existing.name;
  const updated = await prisma.$transaction(async (tx) => {
    const f = await filterService.applyUpdateTx(tx, filterId, prepared, ctx, { reason });
    if (reapprove) {
      // Still APPROVED? A decision or another edit between the checks and this write must not be overwritten.
      const flipped = await tx.assetInstance.updateMany({
        where: { id: filterId, approvalStatus: 'APPROVED' },
        data: {
          approvalStatus: nextStatus,
          submittedBy: ctx.userSub ?? null, submittedByName: ctx.userId ?? null, submittedAt: new Date(),
          reviewedBy: null, reviewedByName: null, reviewedAt: null, reviewRemarks: null,
          approvedBy: null, approvedByName: null, approvedAt: null, approvalRemarks: null,
          rejectedBy: null, rejectedByName: null, rejectedAt: null, rejectionRemarks: null,
          editedAfterApproval: true,
          // Its place in the AHU keeps its first time in service: re-approval must not make it a filter added
          // later (assets/filter-slots.ts; operator 2026-12-07 "Keep counting it"). Set once, never moved.
          inServiceSince: approved!.row.inServiceSince ?? approved!.row.approvedAt ?? approved!.row.createdAt,
        },
      });
      if (flipped.count !== 1) throw new AppError(409, 'INVALID_STATUS', `Cannot edit: "${name}" is no longer approved.`);
    }
    if (approved && changed) {
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'APPROVED_RECORD_CHANGED',
        targetType: 'asset_instance', targetId: filterId,
        beforeValue: { approvalStatus: 'APPROVED' },
        afterValue: {
          recordType: 'Filter', filterName: name, name, mode: approved.mode, changedFields: prepared.changedFields,
          approvalStatus: reapprove ? nextStatus : 'APPROVED',
          ...superAdminExemptionFields(reviewSkipped ? ['FILTER_REVIEW'] : []),
        },
        reason, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    }
    return f;
  });
  const qnn = reapprove
    ? (await mintFilterQnns('EDIT', [{ id: filterId, name }], ctx, `approved details changed by ${ctx.userId}. Waiting for review; it cannot be cleaned until approved again.`))[0]
    : undefined;
  return { ...updated, approvalStatus: reapprove ? nextStatus : (approved ? 'APPROVED' : undefined), qnn };
}

/** Counts for the Filters page badges. */
export async function pendingFilterCounts(_ctx: RequestContext) {
  const grouped = await prisma.assetInstance.groupBy({
    by: ['approvalStatus'],
    where: { isActive: true, template: { templateKind: 'FILTER' } },
    _count: { _all: true },
  });
  const out: Record<string, number> = { PENDING_REVIEW: 0, PENDING_APPROVAL: 0, REJECTED: 0, APPROVED: 0 };
  for (const g of grouped) out[g.approvalStatus as string] = g._count._all;
  return out;
}
