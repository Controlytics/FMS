/**
 * Report Review service — 3-stage review/approval workflow for ad-hoc PDF
 * exports. "Send for Review" snapshots the rendered report data; a reviewer then
 * an approver act on it; once APPROVED the snapshot can be re-downloaded with
 * Printed By / Reviewed By / Approved By signatures.
 */
import type { RequestContext } from '../../types/context.js';
import { prisma } from '../../lib/prisma.js';
import { auditLog, type AuditTx } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { REMARK_MIN } from '@digilog/shared';
import { requireRemark } from '../../lib/remarks.js';
import { notifyAfterCommit } from '../../lib/notify-after-commit.js';
import { getLogger } from '../../lib/logger.js';

const reportReviewLog = getLogger('report-reviews', 'application');

/**
 * Approval/decision flows require remarks (CLAUDE.md): an approve says why as
 * much as a reject does (2026-10-22; approve remarks used to be optional). ONE
 * rule — the routes check it before the re-auth gate (400 VALIDATION, so no
 * signature is spent on a decision that will be refused) and the service checks
 * it again for any other caller. The minimum is THE remarks rule's (REMARK_MIN).
 */
export const DECISION_REMARKS_MESSAGE = `Remarks are required to approve or reject a report (at least ${REMARK_MIN} characters).`;
export function hasDecisionRemarks(remarks: unknown): remarks is string {
  return typeof remarks === 'string' && remarks.trim().length >= REMARK_MIN;
}

/**
 * "Send for review" says why (2026-12-01, D2): THE remarks rule, kind `remark`.
 * The route checks it before the SUBMIT_REPORT_REVIEW gate; submit() checks it
 * again. ReportReview has no column for it: it is the REPORT_REVIEW_SUBMITTED
 * audit row's `reason` and is quoted in the assignee's notification.
 */
export function requireSubmitReason(value: unknown): string {
  return requireRemark(value, { label: 'A reason' });
}

type NotifyType = 'REPORT_REVIEW_REQUESTED' | 'REPORT_REVIEW_APPROVED' | 'REPORT_REVIEW_REJECTED';

// Notify the current-stage assignee (a specific user OR a role). forUserId holds
// the username, so a UUID assignee is resolved to one. Best-effort — a failed
// notification never breaks the workflow.
async function notifyAssignee(row: { id: string; reportType: string; assigneeUserId: string | null; assigneeRole: string | null }, type: NotifyType, title: string, message: string, createdBy: string) {
  try {
    // notifications.message is varchar(1000); a 500-character title plus a
    // 2000-character reason would fail the insert and lose the notification.
    const base = { type, title: title.slice(0, 200), message: message.length > 1000 ? `${message.slice(0, 999)}…` : message, metadata: { reportReviewId: row.id, reportType: row.reportType }, createdBy };
    if (row.assigneeUserId) {
      const u = await prisma.user.findUnique({ where: { id: row.assigneeUserId }, select: { username: true } });
      if (u) await notifyAfterCommit({ ...base, forUserId: u.username });
    } else if (row.assigneeRole) {
      await notifyAfterCommit({ ...base, forRole: row.assigneeRole });
    }
  } catch (e) { reportReviewLog.error({ err: e }, 'Report review: notifying the assignee failed'); }
}

async function notifySubmitter(row: { id: string; reportType: string; generatedByName: string }, type: NotifyType, title: string, message: string, createdBy: string) {
  try {
    await notifyAfterCommit({ type, title, message, forUserId: row.generatedByName, metadata: { reportReviewId: row.id, reportType: row.reportType }, createdBy });
  } catch (e) { reportReviewLog.error({ err: e }, 'Report review: notifying the submitter failed'); }
}

export interface SubmitInput {
  reportType: string;
  title: string;
  subtitle?: string;
  dataSnapshot: unknown;
  assigneeUserId?: string;
  assigneeRole?: string;
  /** Why it is sent for review (2026-12-01): required. */
  reason?: string;
}

function requireOneAssignee(userId?: string, role?: string) {
  const u = (userId ?? '').trim();
  const r = (role ?? '').trim();
  if (!u && !r) throw new AppError(400, 'ASSIGNEE_REQUIRED', 'Choose a user or a role to send this to.');
  return { assigneeUserId: u || null, assigneeRole: u ? null : (r || null) };
}

// #reports-1 fix: the review/approve actions previously checked only `status`, so ANY
// REPORT_REVIEW / REPORT_APPROVE holder could act on a report assigned to someone else.
// Enforce that the caller is the assigned party (or SUPER_ADMIN, who may act as any
// assignee). The separation-of-duties checks in review()/approve() are separate and
// apply to everyone — they are the two-person 21 CFR §11 control and are NOT bypassed.
function assertIsAssignee(ctx: RequestContext, row: { assigneeUserId: string | null; assigneeRole: string | null }) {
  if (ctx.userRole === 'SUPER_ADMIN') return;
  const matchesUser = !!row.assigneeUserId && row.assigneeUserId === ctx.userSub;
  const matchesRole = !!row.assigneeRole && row.assigneeRole === ctx.userRole;
  if (!matchesUser && !matchesRole) {
    throw new AppError(403, 'NOT_ASSIGNEE', 'This report is not assigned to you or your role.');
  }
}

export interface ReportReviewParties {
  generatedBy: string | null;
  assigneeUserId: string | null;
  assigneeRole: string | null;
  reviewedBy: string | null;
  approvedBy: string | null;
  rejectedBy: string | null;
}

/**
 * #reports-2 fix: `getById` returns the full `dataSnapshot` (the entire rendered
 * report payload). It's reached by ANY `REPORT_REVIEW_SUBMIT`/`REPORT_REVIEW`/
 * `REPORT_APPROVE` holder, so without scoping a submit-only user could read the
 * snapshot of a report they have no part in. A caller may view a report only if
 * they are SUPER_ADMIN or a party to THIS report:
 *   - its generator, or
 *   - the current-stage assignee (matched by user id OR by role — a role
 *     assignee must preview before acting), or
 *   - a past actor (reviewer / approver / rejecter).
 * Pure + exported so it can be unit-tested without a DB.
 */
export function canViewReportReview(
  ctx: Pick<RequestContext, 'userSub' | 'userRole'>,
  row: ReportReviewParties,
): boolean {
  if (ctx.userRole === 'SUPER_ADMIN') return true;
  if (row.generatedBy && row.generatedBy === ctx.userSub) return true;
  if (row.reviewedBy && row.reviewedBy === ctx.userSub) return true;
  if (row.approvedBy && row.approvedBy === ctx.userSub) return true;
  if (row.rejectedBy && row.rejectedBy === ctx.userSub) return true;
  if (row.assigneeUserId && row.assigneeUserId === ctx.userSub) return true;
  if (row.assigneeRole && row.assigneeRole === ctx.userRole) return true;
  return false;
}

export const reportReviewService = {
  /**
   * Every refusal of a submission (input, assignee, reason — the reason last),
   * run by the route BEFORE the SUBMIT_REPORT_REVIEW signature (D03-09,
   * 2026-12-01: the input and assignee checks used to run after it) and again
   * by submit().
   */
  assertCanSubmit(input: SubmitInput) {
    if (!input.reportType || !input.title || input.dataSnapshot == null) {
      throw new AppError(400, 'INVALID_INPUT', 'reportType, title and dataSnapshot are required.');
    }
    const assignee = requireOneAssignee(input.assigneeUserId, input.assigneeRole);
    return { assignee, reason: requireSubmitReason(input.reason) };
  },

  async submit(ctx: RequestContext, input: SubmitInput) {
    const { assignee, reason } = this.assertCanSubmit(input);
    // The row and its signature audit row commit together (2026-10-21): when the
    // audit write failed, the report used to stay behind - PENDING_REVIEW, in
    // every queue, with no record of who submitted it - while the caller saw 400.
    const row = await prisma.$transaction(async (tx) => {
      const created = await tx.reportReview.create({
        data: {
          reportType: input.reportType,
          title: input.title.slice(0, 500),
          subtitle: input.subtitle?.slice(0, 1000) ?? null,
          dataSnapshot: input.dataSnapshot as any,
          status: 'PENDING_REVIEW',
          generatedBy: ctx.userSub,
          generatedByName: ctx.userId,
          ...assignee,
        },
      });
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'REPORT_REVIEW_SUBMITTED',
        targetType: 'report_review', targetId: created.id,
        afterValue: { reportType: created.reportType, title: created.title, assignee },
        reason,
        signatureMeaning: signatureFor(created.title, 'submitted for review'),
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
      return created;
    });
    await notifyAssignee(row, 'REPORT_REVIEW_REQUESTED', 'Report awaiting your review', `"${row.title}" was sent to you for review by ${ctx.userId}. Reason: ${reason}`, ctx.userId);
    return row;
  },

  /** Items the current user can act on right now (assigned to them or their role
   *  at the report's current pending stage). */
  async queue(ctx: RequestContext) {
    const rows = await prisma.reportReview.findMany({
      where: {
        status: { in: ['PENDING_REVIEW', 'PENDING_APPROVAL'] },
        OR: [{ assigneeUserId: ctx.userSub }, { assigneeRole: ctx.userRole }],
      },
      orderBy: { createdAt: 'desc' },
      select: SUMMARY_SELECT,
    });
    return rows.map((r) => ({ ...r, stage: r.status === 'PENDING_REVIEW' ? 'REVIEW' : 'APPROVE' }));
  },

  /** Broader list — for tracking what I submitted, and the approved archive. */
  async list(ctx: RequestContext, opts: { status?: string; mine?: boolean }) {
    const where: Record<string, unknown> = {};
    if (opts.status) where.status = opts.status;
    if (opts.mine) where.generatedBy = ctx.userSub;
    const rows = await prisma.reportReview.findMany({ where, orderBy: { createdAt: 'desc' }, select: SUMMARY_SELECT });
    return rows;
  },

  async getById(ctx: RequestContext, id: string) {
    const row = await prisma.reportReview.findUnique({ where: { id } });
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Report not found.');
    // #reports-2: scope the snapshot read to parties involved in THIS report.
    // 403 (not 404) is fine here — list()/the archive board already expose every
    // report's id + title to any perm-holder, so hiding existence adds nothing.
    if (!canViewReportReview(ctx, row)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have access to this report.');
    }
    return row;
  },

  /**
   * Apply a decision ONLY if the row is still in the status we checked.
   *
   * The status guards above are a check-then-act: they read the row, then issue
   * an UNCONDITIONAL update. Two assignees deciding within the same moment both
   * pass the guard and both writes land — so a report could end up carrying
   * rejectedBy/rejectedAt/rejectionStage AND approvedBy/approvedAt, status
   * APPROVED, and still be downloadable with full signature lines. In the
   * flagship §11 e-signature workflow, "rejected and approved at once" is not a
   * state that may exist.
   *
   * Moving the predicate into the WHERE makes the transition atomic: Postgres
   * serialises the two UPDATEs on the row, and the loser matches zero rows.
   * updateMany doesn't return the row, so re-read it for the audit/notify step —
   * safe, because the status is now terminal for this transition.
   */
  async decideIfStill(id: string, expected: 'PENDING_REVIEW' | 'PENDING_APPROVAL', data: Record<string, unknown>, client: ReviewClient = prisma) {
    const { count } = await client.reportReview.updateMany({
      where: { id, status: expected as any },
      data: data as any,
    });
    if (count === 0) {
      throw new AppError(409, 'CONCURRENT_DECISION',
        'Someone else decided this report while you were deciding. Reload to see the current status.');
    }
    const row = await client.reportReview.findUnique({ where: { id } });
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Report review not found');
    return row;
  },

  /**
   * Apply a decision AND write its signature audit row in ONE transaction
   * (2026-10-21). They used to be two commits: when the audit insert failed
   * (a long title overflowed signature_meaning) the decision stayed applied -
   * REJECTED / APPROVED with no record of who signed it - while the caller got
   * an error and a retry hit INVALID_STATUS.
   */
  async decideAndSign(
    ctx: RequestContext, id: string, expected: 'PENDING_REVIEW' | 'PENDING_APPROVAL',
    data: Record<string, unknown>, action: string, meaning: string,
    /** The decider's typed remarks: the audit row's `reason` (2026-12-01). */
    reason: string,
  ) {
    return prisma.$transaction(async (tx) => {
      const updated = await this.decideIfStill(id, expected, data, tx);
      await this.audit(ctx, updated, action, meaning, tx, reason);
      return updated;
    });
  },

  /**
   * Every refusal a review decision can give (AZ-07, security audit 2026-12-10). The route runs it BEFORE the
   * always-on signature (D03-09: a decision that will be refused costs no password and leaves no REAUTH_* row);
   * review() runs the same function again (the conditional update in decideIfStill still settles a race).
   */
  async assertCanReview(ctx: RequestContext, id: string, action: 'approve' | 'reject', remarks: string | undefined, nextUserId?: string, nextRole?: string) {
    const row = await prisma.reportReview.findUnique({ where: { id } });
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Report not found.');
    if (row.status !== 'PENDING_REVIEW') throw new AppError(400, 'INVALID_STATUS', 'This report is not awaiting review.');
    assertIsAssignee(ctx, row);
    // Separation of duties: the reviewer must not be the report's generator.
    if (ctx.userSub === row.generatedBy) {
      throw new AppError(403, 'SELF_REVIEW', 'You cannot review a report you generated (separation of duties).');
    }
    if (!hasDecisionRemarks(remarks)) throw new AppError(400, 'REMARKS_REQUIRED', DECISION_REMARKS_MESSAGE);
    // Sending it on for approval needs the approver (a user or a role).
    const assignee = action === 'approve' ? requireOneAssignee(nextUserId, nextRole) : null;
    return { row, remarks: remarks as string, assignee };
  },

  /** Stage 2 — reviewer approves (→ PENDING_APPROVAL, assigns the approver) or rejects. */
  async review(ctx: RequestContext, id: string, action: 'approve' | 'reject', remarksIn: string | undefined, nextUserId?: string, nextRole?: string) {
    const { row, remarks, assignee } = await this.assertCanReview(ctx, id, action, remarksIn, nextUserId, nextRole);

    if (action === 'reject') {
      const updated = await this.decideAndSign(ctx, id, 'PENDING_REVIEW', {
        status: 'REJECTED', rejectionStage: 'REVIEW', rejectedBy: ctx.userSub, rejectedByName: ctx.userId, rejectedAt: new Date(),
        reviewRemarks: remarks.trim(), assigneeUserId: null, assigneeRole: null,
      }, 'REPORT_REVIEW_REJECTED', signatureFor(row.title, 'rejected at review'), remarks.trim());
      await notifySubmitter(updated, 'REPORT_REVIEW_REJECTED', 'Report rejected at review', `"${row.title}" was rejected at review by ${ctx.userId}.`, ctx.userId);
      return updated;
    }
    // approve → move to approval stage, assign approver
    const updated = await this.decideAndSign(ctx, id, 'PENDING_REVIEW', {
      status: 'PENDING_APPROVAL', reviewedBy: ctx.userSub, reviewedByName: ctx.userId, reviewedAt: new Date(),
      reviewRemarks: remarks.trim(), ...assignee,
    }, 'REPORT_REVIEW_REVIEWED', signatureFor(row.title, 'reviewed (sent for approval)'), remarks.trim());
    await notifyAssignee(updated, 'REPORT_REVIEW_REQUESTED', 'Report awaiting your approval', `"${row.title}" was reviewed by ${ctx.userId} and needs your approval.`, ctx.userId);
    return updated;
  },

  /** Every refusal an approval decision can give, before the signature and again in approve() (AZ-07). */
  async assertCanApprove(ctx: RequestContext, id: string, remarks: string | undefined) {
    const row = await prisma.reportReview.findUnique({ where: { id } });
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Report not found.');
    if (row.status !== 'PENDING_APPROVAL') throw new AppError(400, 'INVALID_STATUS', 'This report is not awaiting approval.');
    assertIsAssignee(ctx, row);
    // Separation of duties: the approver must be neither the generator nor the reviewer.
    if (ctx.userSub === row.generatedBy || ctx.userSub === row.reviewedBy) {
      throw new AppError(403, 'SELF_APPROVE', 'You cannot approve a report you generated or reviewed (separation of duties).');
    }
    if (!hasDecisionRemarks(remarks)) throw new AppError(400, 'REMARKS_REQUIRED', DECISION_REMARKS_MESSAGE);
    return { row, remarks: remarks as string };
  },

  /** Stage 3 — approver approves (→ APPROVED) or rejects. */
  async approve(ctx: RequestContext, id: string, action: 'approve' | 'reject', remarksIn: string | undefined) {
    const { row, remarks } = await this.assertCanApprove(ctx, id, remarksIn);

    if (action === 'reject') {
      const updated = await this.decideAndSign(ctx, id, 'PENDING_APPROVAL', {
        status: 'REJECTED', rejectionStage: 'APPROVAL', rejectedBy: ctx.userSub, rejectedByName: ctx.userId, rejectedAt: new Date(),
        approvalRemarks: remarks.trim(), assigneeUserId: null, assigneeRole: null,
      }, 'REPORT_REVIEW_REJECTED', signatureFor(row.title, 'rejected at approval'), remarks.trim());
      await notifySubmitter(updated, 'REPORT_REVIEW_REJECTED', 'Report rejected at approval', `"${row.title}" was rejected at approval by ${ctx.userId}.`, ctx.userId);
      return updated;
    }
    const updated = await this.decideAndSign(ctx, id, 'PENDING_APPROVAL', {
      status: 'APPROVED', approvedBy: ctx.userSub, approvedByName: ctx.userId, approvedAt: new Date(),
      approvalRemarks: remarks.trim(), assigneeUserId: null, assigneeRole: null,
    }, 'REPORT_REVIEW_APPROVED', signatureFor(row.title, 'approved'), remarks.trim());
    await notifySubmitter(updated, 'REPORT_REVIEW_APPROVED', 'Report approved', `"${row.title}" was approved by ${ctx.userId}.`, ctx.userId);
    return updated;
  },

  async audit(ctx: RequestContext, row: { id: string; status: string; title?: string; reviewRemarks?: string | null; approvalRemarks?: string | null }, action: string, meaning: string, tx?: AuditTx, reason?: string) {
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole, action,
      targetType: 'report_review', targetId: row.id,
      // Audit 2026-09-24: the decider's remarks were persisted on the row but absent from the signature record.
      afterValue: { status: row.status, title: row.title ?? null, reviewRemarks: row.reviewRemarks ?? null, approvalRemarks: row.approvalRemarks ?? null },
      reason,
      signatureMeaning: meaning, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    }, tx);
  },
};

/** The client `decideIfStill` writes through: the global one or a transaction's. */
type ReviewClient = Pick<typeof prisma, 'reportReview'>;

/**
 * audit_trail.signature_meaning is varchar(255) and a report title may be 500
 * characters, so the title is shortened INSIDE the signature text only (the full
 * title stays in the row and in the audit row's afterValue). 200 leaves room for
 * the longest wording - `Report "…" rejected at approval` is 30 characters.
 */
const MAX_TITLE_IN_SIGNATURE = 200;
export function signatureFor(title: string, what: string): string {
  const t = title.length > MAX_TITLE_IN_SIGNATURE ? `${title.slice(0, MAX_TITLE_IN_SIGNATURE - 1)}…` : title;
  return `Report "${t}" ${what}`;
}

const SUMMARY_SELECT = {
  id: true, reportType: true, title: true, subtitle: true, status: true,
  generatedByName: true, generatedAt: true, assigneeUserId: true, assigneeRole: true,
  reviewedByName: true, reviewedAt: true, approvedByName: true, approvedAt: true,
  rejectionStage: true, rejectedByName: true, rejectedAt: true, reviewRemarks: true, approvalRemarks: true,
  createdAt: true,
} as const;
