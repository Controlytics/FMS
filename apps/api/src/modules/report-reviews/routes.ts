import { randomUUID } from 'node:crypto';
import { type FastifyInstance } from 'fastify';
import { buildContext } from '../../lib/build-context.js';
import { AppError } from '../../lib/errors.js';
import { checkReportCopyTarget, detectReportFormat, withReportCopyUpload, saveReportCopy, auditReportCopy } from '../../lib/report-copy.js';
import { enforceReauth, enforceReauthAlways } from '../../lib/reauth-check.js';
import { remarkSchemaProp } from '../../lib/remarks.js';
import { reportReviewService as svc, hasDecisionRemarks, DECISION_REMARKS_MESSAGE } from './service.js';

/** Remarks / reason fields (2026-12-01): max length only; the minimum is the trimmed check before the signature. */
const REMARKS_PROP = remarkSchemaProp('Why (required, at least 3 characters once trimmed). Recorded as the audit row\'s reason.');

// report_reviews.id is @db.Uuid. Validated in the route schema so a mistyped id is
// a 400 VALIDATION_ERROR, not a Prisma P2023 surfaced as DATA_CONSTRAINT.
const idParams = { type: 'object' as const, required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } };

// Report Review/Approval workflow — prefix /api/report-reviews
export default async function reportReviewRoutes(app: FastifyInstance) {
  // Submit a generated report for review (snapshot + assign to a user or role).
  app.post('/', {
    preHandler: [app.requirePermission('REPORT_REVIEW_SUBMIT')],
    schema: {
      tags: ['Report Reviews'],
      summary: 'Send a generated report for review',
      description: '`reason` is required (2026-12-01: at least 3 characters once trimmed; 400 REMARKS_REQUIRED before the re-auth gate) and recorded as the REPORT_REVIEW_SUBMITTED audit row\'s reason.',
      body: {
        type: 'object',
        required: ['reportType', 'title', 'dataSnapshot'],
        properties: {
          reportType: { type: 'string' },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          dataSnapshot: {},
          assigneeUserId: { type: 'string' },
          assigneeRole: { type: 'string' },
          reason: REMARKS_PROP,
        },
      },
    },
  }, async (req, reply) => {
    // D03-09: input, assignee and reason are checked BEFORE the signature, so a
    // submission that will be refused costs no password; submit() re-runs them.
    svc.assertCanSubmit(req.body as any);
    const { ok: reauthOk } = await enforceReauth('SUBMIT_REPORT_REVIEW', req, reply);
    if (!reauthOk) return;
    const ctx = buildContext(req);
    const row = await svc.submit(ctx, req.body as any);
    return { id: row.id, status: row.status };
  });

  // My actionable queue (items assigned to me / my role at their current stage).
  app.get('/queue', {
    preHandler: [app.requireAnyPermission('REPORT_REVIEW_SUBMIT', 'REPORT_REVIEW', 'REPORT_APPROVE')],
    schema: { tags: ['Report Reviews'], summary: 'Reports awaiting my review or approval' },
  }, async (req) => {
    const ctx = buildContext(req);
    return { data: await svc.queue(ctx) };
  });

  // Broader list — ?status=APPROVED for the archive, ?mine=true for what I submitted.
  app.get('/', {
    preHandler: [app.requireAnyPermission('REPORT_REVIEW_SUBMIT', 'REPORT_REVIEW', 'REPORT_APPROVE')],
    schema: {
      tags: ['Report Reviews'], summary: 'List report reviews',
      querystring: { type: 'object', properties: { status: { type: 'string' }, mine: { type: 'string' } } },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    const q = req.query as { status?: string; mine?: string };
    return { data: await svc.list(ctx, { status: q.status, mine: q.mine === 'true' }) };
  });

  // Full record incl. the data snapshot — used for preview + (re)download.
  app.get('/:id', {
    preHandler: [app.requireAnyPermission('REPORT_REVIEW_SUBMIT', 'REPORT_REVIEW', 'REPORT_APPROVE')],
    schema: { tags: ['Report Reviews'], summary: 'Get a report review (with snapshot)', params: idParams },
  }, async (req) => {
    const { id } = req.params as { id: string };
    return svc.getById(buildContext(req), id);
  });

  // The server copy of a report review the user downloaded (operator 2026-12-08:
  // every downloaded report is kept on the server). The PDF is rendered in the
  // browser from the review's snapshot, so the browser sends the bytes it saved.
  // Same read rule as GET /:id (the parties of THIS report). Folder "Report
  // Reviews" under REPORT_COPY_DIR; the name carries the review's title.
  app.post('/:id/copy', {
    preHandler: [app.requireAnyPermission('REPORT_REVIEW_SUBMIT', 'REPORT_REVIEW', 'REPORT_APPROVE')],
    schema: {
      tags: ['Report Reviews'],
      summary: 'Keep the server copy of a downloaded report review (PDF)',
      description: 'multipart/form-data with the PDF the browser saved. Written to REPORT_COPY_DIR\\Report Reviews\\, never overwritten, never deleted by FMS.',
      consumes: ['multipart/form-data'],
      params: idParams,
    },
  }, async (req) => withReportCopyUpload(req, async ({ readBytes }) => {
    // INJ-02: the review, the folder and the free space are checked before the
    // file is read; a refused upload is drained and dropped, never buffered.
    const { id } = req.params as { id: string };
    const review = await svc.getById(buildContext(req), id);
    const target = {
      reportType: 'Report Reviews', label: review.title, format: 'PDF',
      username: req.user.username, at: new Date(), key: randomUUID(),
    } as const;
    await checkReportCopyTarget(target);
    const bytes = await readBytes();
    if (detectReportFormat(bytes) !== 'PDF') throw new AppError(400, 'REPORT_COPY_FORMAT', 'A report review is downloaded as a PDF; this file is not one.');
    const saved = await saveReportCopy({ ...target, bytes });
    // AZ-06: every download of a review keeps its own copy (DECISIONS #59), and each one is recorded: who, which
    // review at which status, the file and its SHA-256.
    await auditReportCopy(req, {
      reportType: 'Report Reviews', targetId: id, saved, format: 'PDF',
      details: { reviewId: id, reviewTitle: review.title, reviewStatus: review.status },
    });
    return { saved: true, file: saved.file };
  }));

  // Stage 2 — reviewer approves (assigns approver) or rejects. Reauth required.
  app.post('/:id/review', {
    preHandler: [app.requirePermission('REPORT_REVIEW')],
    schema: {
      tags: ['Report Reviews'], summary: 'Review a report (approve → approval stage, or reject)',
      params: idParams,
      body: {
        type: 'object', required: ['action'],
        properties: {
          action: { type: 'string', enum: ['approve', 'reject'] },
          remarks: REMARKS_PROP,
          assigneeUserId: { type: 'string' },
          assigneeRole: { type: 'string' },
          _currentPassword: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    // Remarks first (approve and reject alike): no signature for a decision that will be refused.
    if (!hasDecisionRemarks((req.body as { remarks?: unknown })?.remarks)) {
      return reply.code(400).send({ error: 'VALIDATION', message: DECISION_REMARKS_MESSAGE });
    }
    const { id } = req.params as { id: string };
    const b = req.body as any;
    // AZ-07: status, assignee, separation of duties and the approver to send it to, BEFORE the signature.
    await svc.assertCanReview(buildContext(req), id, b.action, b.remarks, b.assigneeUserId, b.assigneeRole);
    const { ok } = await enforceReauthAlways('REVIEW_REPORT', req, reply);
    if (!ok) return;
    const row = await svc.review(buildContext(req), id, b.action, b.remarks, b.assigneeUserId, b.assigneeRole);
    return { id: row.id, status: row.status };
  });

  // Stage 3 — approver approves (→ APPROVED) or rejects. Reauth required.
  app.post('/:id/approve', {
    preHandler: [app.requirePermission('REPORT_APPROVE')],
    schema: {
      tags: ['Report Reviews'], summary: 'Approve a report (→ APPROVED) or reject',
      params: idParams,
      body: {
        type: 'object', required: ['action'],
        properties: {
          action: { type: 'string', enum: ['approve', 'reject'] },
          remarks: REMARKS_PROP,
          _currentPassword: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    // Remarks first (approve and reject alike): no signature for a decision that will be refused.
    if (!hasDecisionRemarks((req.body as { remarks?: unknown })?.remarks)) {
      return reply.code(400).send({ error: 'VALIDATION', message: DECISION_REMARKS_MESSAGE });
    }
    const { id } = req.params as { id: string };
    const b = req.body as any;
    // AZ-07: status, assignee and separation of duties BEFORE the signature.
    await svc.assertCanApprove(buildContext(req), id, b.remarks);
    const { ok } = await enforceReauthAlways('APPROVE_REPORT', req, reply);
    if (!ok) return;
    const row = await svc.approve(buildContext(req), id, b.action, b.remarks);
    return { id: row.id, status: row.status };
  });
}
