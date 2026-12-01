import { type FastifyInstance } from 'fastify';
import { buildContext } from '../../lib/build-context.js';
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
    const { ok } = await enforceReauthAlways('REVIEW_REPORT', req, reply);
    if (!ok) return;
    const { id } = req.params as { id: string };
    const b = req.body as any;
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
    const { ok } = await enforceReauthAlways('APPROVE_REPORT', req, reply);
    if (!ok) return;
    const { id } = req.params as { id: string };
    const b = req.body as any;
    const row = await svc.approve(buildContext(req), id, b.action, b.remarks);
    return { id: row.id, status: row.status };
  });
}
