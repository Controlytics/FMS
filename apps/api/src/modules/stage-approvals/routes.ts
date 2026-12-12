import { type FastifyInstance } from 'fastify';
import { buildContext } from '../../lib/build-context.js';
import { enforceReauthAlways } from '../../lib/reauth-check.js';
import { refuseWithoutDecisionRemarks } from '../../lib/decision-remarks.js';
import { remarkSchemaProp, requireRemark } from '../../lib/remarks.js';
import { stageApprovalService as svc } from './service.js';

/** Decision remarks (2026-12-01): max length only; the minimum is the trimmed check before the signature. */
const REMARKS_PROP = remarkSchemaProp('Why (required, at least 3 characters once trimmed). Recorded as the audit row\'s reason.');

// An approval id is a uuid (2026-10-22): a malformed one answers 400
// VALIDATION_ERROR at the schema edge instead of reaching Prisma.
const ID_PARAMS = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

// Cleaning Stage Interlock — approver side. Prefix /api/stage-approvals
export default async function stageApprovalRoutes(app: FastifyInstance) {
  // My actionable queue — PENDING approvals routed to my role.
  app.get('/queue', {
    preHandler: [app.requirePermission('STAGE_APPROVAL_VIEW')],
    schema: { tags: ['Stage Approvals'], summary: 'Cleaning stages awaiting my approval' },
  }, async (req) => {
    return { data: await svc.queue(buildContext(req)) };
  });

  // Broader list — ?status=APPROVED|REJECTED|PENDING.
  // FILTER_OPERATE is accepted so any operating role can see the status of the
  // stage-approval requests IT raised (svc.list scopes non-SA to
  // approverRole=role OR requestedBy=self). Without it, operating roles that
  // lack STAGE_APPROVAL_VIEW (e.g. SUPERVISOR on live) got a 403 and the tablet
  // Approvals screen was empty even for their own requests.
  app.get('/', {
    preHandler: [app.requireAnyPermission('STAGE_APPROVAL_VIEW', 'FILTER_OPERATE')],
    schema: {
      tags: ['Stage Approvals'], summary: 'List stage approvals',
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          from: { type: 'string', format: 'date-time', description: 'Keep PENDING rows plus rows requested on/after this instant (2026-10-17)' },
          // Paged since 2026-12-03 (indexing review I-1): send page and/or limit to get one page with a
          // "10,000+" total. Without them the answer is every matching row, refused past 5,000 (PAGE_TOO_LARGE).
          page: { type: 'integer', minimum: 1 },
          limit: { type: 'integer', minimum: 1 },
        },
      },
    },
  }, async (req) => {
    const q = req.query as { status?: string; from?: string; page?: number; limit?: number };
    return svc.list(buildContext(req), { status: q.status, from: q.from, page: q.page, limit: q.limit });
  });

  // Full record incl. the frozen details snapshot.
  app.get('/:id', {
    preHandler: [app.requirePermission('STAGE_APPROVAL_VIEW')],
    schema: { tags: ['Stage Approvals'], summary: 'Get a stage approval (with snapshot)', params: ID_PARAMS },
  }, async (req) => {
    const { id } = req.params as { id: string };
    return svc.getById(id);
  });

  // Approve — releases the operator. Reauth password = the digital signature.
  app.post('/:id/approve', {
    preHandler: [app.requirePermission('STAGE_APPROVAL_DECIDE')],
    schema: {
      tags: ['Stage Approvals'], summary: 'Approve a cleaning stage (release the operator)', params: ID_PARAMS,
      body: {
        type: 'object',
        properties: { remarks: REMARKS_PROP, _currentPassword: { type: 'string' } },
      },
    },
  }, async (req, reply) => {
    // An approval says why too, checked before the signature (D03-13).
    if (refuseWithoutDecisionRemarks((req.body as { remarks?: unknown } | undefined)?.remarks, reply)) return;
    // Every refusal approve() can give before its transaction, before the signature (AZ-07, 2026-12-10): unknown,
    // not pending, wrong role, the performer's own stage, AHU ON (2026-12-01), filter no longer at the gate, the
    // AHU-completion interlock of a completing approval.
    await svc.assertCanDecide(buildContext(req), (req.params as { id: string }).id, 'approve');
    const { ok } = await enforceReauthAlways('APPROVE_CLEANING_STAGE', req, reply);
    if (!ok) return;
    const { id } = req.params as { id: string };
    const b = req.body as { remarks?: string };
    const row = await svc.approve(buildContext(req), id, b.remarks);
    return { id: row.id, status: row.status };
  });

  // Reject — moves the filter back; remarks mandatory. Reauth = digital signature.
  app.post('/:id/reject', {
    preHandler: [app.requirePermission('STAGE_APPROVAL_DECIDE')],
    schema: {
      tags: ['Stage Approvals'], summary: 'Reject a cleaning stage (send the filter back)', params: ID_PARAMS,
      body: {
        type: 'object', required: ['remarks'],
        properties: { remarks: REMARKS_PROP, _currentPassword: { type: 'string' } },
      },
    },
  }, async (req, reply) => {
    // Remarks BEFORE the always-on signature (D03-09, 2026-12-01): this route
    // used to verify the password, write REAUTH_SUCCESS and only then refuse a
    // blank reason. Same answer the service always gave a reject (400
    // REMARKS_REQUIRED), the same rule (trimmed, >= 3, <= REMARK_MAX).
    requireRemark((req.body as { remarks?: unknown } | undefined)?.remarks);
    // Every refusal reject() can give before its transaction, before the signature (AZ-07, 2026-12-10).
    await svc.assertCanDecide(buildContext(req), (req.params as { id: string }).id, 'reject');
    const { ok } = await enforceReauthAlways('REJECT_CLEANING_STAGE', req, reply);
    if (!ok) return;
    const { id } = req.params as { id: string };
    const b = req.body as { remarks?: string };
    const row = await svc.reject(buildContext(req), id, b.remarks);
    return { id: row.id, status: row.status };
  });

  // Bulk approve/reject — ONE request + ONE signature covers the whole selection,
  // instead of N sequential POSTs. Loops the existing approve/reject per id
  // (own tx + own audit e-signature each); PARTIAL SUCCESS. Reauth-always
  // enforced once for the batch, exactly as the single routes.
  app.post('/bulk-decide', {
    preHandler: [app.requirePermission('STAGE_APPROVAL_DECIDE')],
    schema: {
      tags: ['Stage Approvals'], summary: 'Batch approve/reject cleaning stages (partial success)',
      body: {
        type: 'object', required: ['ids', 'action'],
        properties: {
          ids: { type: 'array', minItems: 1, items: { type: 'string', format: 'uuid' } },
          action: { type: 'string', enum: ['approve', 'reject'] },
          remarks: REMARKS_PROP,
          _currentPassword: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    const b = req.body as { ids: string[]; action: 'approve' | 'reject'; remarks?: string };
    // Remarks are mandatory for approve AND reject, checked before the signature
    // so a short-remarks batch fails fast instead of burning it and then failing
    // every item inside bulkDecide. A reject answers what reject() answers (400
    // REMARKS_REQUIRED); an approval 400 VALIDATION (D03-13).
    if (b.action === 'reject') requireRemark(b.remarks);
    else if (refuseWithoutDecisionRemarks(b.remarks, reply)) return;
    // Partial success, as every other per-item refusal: an item whose AHU is ON
    // fails AHU_RUNNING inside bulkDecide; the whole batch is refused before the
    // signature only when every item is on an ON AHU (2026-12-01).
    await svc.assertAhusOffForDecision(b.ids, 'all');
    // AZ-07 (2026-12-10): when not one item can be decided (unknown, already decided, another role's, the caller's
    // own stage, ...), the per-item answers go back WITHOUT the signature: it could decide nothing.
    const precheck = await svc.precheckBulk(buildContext(req), b.ids, b.action);
    if (precheck.every((r) => r.status === 'failed')) return { results: precheck };
    const { ok } = await enforceReauthAlways(
      b.action === 'approve' ? 'APPROVE_CLEANING_STAGE' : 'REJECT_CLEANING_STAGE', req, reply);
    if (!ok) return;
    return svc.bulkDecide(buildContext(req), b.ids, b.action, b.remarks);
  });
}
