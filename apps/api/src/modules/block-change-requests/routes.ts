import type { FastifyInstance } from 'fastify';
import { blockChangeService } from './block-change.service.js';
import { buildContext } from '../../lib/build-context.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { enforceReauth } from '../../lib/reauth-check.js';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { requireRemark, remarkSchemaProp } from '../../lib/remarks.js';

/** Block-change reasons and decision comments have always been capped at 500. */
const BLOCK_CHANGE_TEXT_MAX = 500;

/**
 * Verify the current user is allowed to approve/reject block change requests
 * according to the `block-change-approval.approvalRole` config setting.
 *
 * SUPER_ADMIN can always approve, even if the configured role points to a role
 * that was later deleted — this prevents the approval flow from locking up.
 * If no role is configured (empty string), the permission gate alone is used,
 * which is the sensible fail-open default.
 */
async function assertApprovalRoleAllowed(userRole: string | undefined): Promise<void> {
  if (userRole === 'SUPER_ADMIN') return;
  const cfg = await prisma.systemConfig.findUnique({ where: { configKey: 'block-change-approval' } });
  const configured = (cfg?.configValue as any)?.approvalRole as string | undefined;
  if (!configured || configured.trim() === '') return; // no role configured → permission check alone
  if (userRole !== configured) {
    throw new AppError(
      403,
      'FORBIDDEN_ROLE',
      `Only users with role "${configured}" can approve block change requests`
    );
  }
}

export default async function blockChangeRoutes(app: FastifyInstance) {
  app.post('/', {
    preHandler: [app.requirePermission('BLOCK_CHANGE_REQUEST')],
    schema: {
      tags: ['Block Change Requests'],
      summary: 'Submit a block change request',
      body: {
        type: 'object',
        required: ['filterId', 'filterName', 'fromBlockId', 'fromBlockName', 'toBlockId', 'toBlockName'],
        properties: {
          filterId: { type: 'string', format: 'uuid' },
          filterName: { type: 'string' },
          fromBlockId: { type: 'string', format: 'uuid' },
          fromBlockName: { type: 'string' },
          toBlockId: { type: 'string', format: 'uuid' },
          toBlockName: { type: 'string' },
          // Required in every mode (2026-12-01), >= 3 once trimmed — checked
          // below before the signature; the schema carries only the cap.
          reason: remarkSchemaProp('Why the filter must be cleaned in this block (required)', BLOCK_CHANGE_TEXT_MAX),
        },
        // Defense-in-depth: with this unset, Fastify/AJV passes unknown keys
        // straight through to req.body. The service builds its Prisma row from
        // named fields, so a forged `status`/`manualEntry` is already inert —
        // this makes it a 400 instead of a silent strip.
        additionalProperties: false,
      },
      response: { 201: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    // D03-09 (2026-12-01): the reason before the signature. The service checks again.
    requireRemark((req.body as { reason?: unknown }).reason, { label: 'Reason', max: BLOCK_CHANGE_TEXT_MAX });
    const { ok: reauthOk } = await enforceReauth('REQUEST_BLOCK_CHANGE', req, reply);
    if (!reauthOk) return;
    const ctx = buildContext(req);
    const result = await blockChangeService.create(ctx, req.body as any);
    return reply.code(201).send(result);
  });

  app.get('/', {
    // Allow both requesters and approvers to list block change requests.
    //
    // Pre-fix this handler hand-rolled the permission check inline with a
    // dynamic prisma import, a fresh DB query per request, and no
    // SUPER_ADMIN/`_MANAGE`/`_VIEW` fallback logic. The canonical
    // `app.requireAnyPermission` decorator (rbac.ts:109) already handles:
    //   - SUPER_ADMIN short-circuit
    //   - `_VIEW` → `_READ` and `*_MANAGE` parent-permission fallback
    //   - The cached `getRolePerms()` lookup (5s TTL, no per-request query)
    // Switching to the decorator matches the rest of the codebase and drops
    // the duplicate logic.
    preHandler: [app.requireAnyPermission('BLOCK_CHANGE_REQUEST', 'BLOCK_CHANGE_APPROVE')],
    schema: {
      tags: ['Block Change Requests'],
      summary: 'List block change requests',
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'ALL'] },
          mine: { type: 'string', enum: ['true', 'false'] },
          page: { type: 'integer', default: 1 },
          limit: { type: 'integer', default: 20 },
          // 2026-12-02 (F-21): undeclared params passed through and were silently
          // ignored, so the console's date range did nothing. All optional.
          from: { type: 'string', description: 'Requested on or after (a bare yyyy-mm-dd = the local day from 00:00)' },
          to: { type: 'string', description: 'Requested on or before (a bare yyyy-mm-dd = the whole local day)' },
          search: { type: 'string', description: 'Filter, from/to block or requester contains this (any case), or a status whose name contains it' },
        },
      },
      // `statusCounts`: every status counted in the same mine / range / search
      // scope (not the status tab) - the Approvals page tiles.
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    const query = req.query as any;
    return blockChangeService.list(ctx, { ...query, mine: query.mine === 'true' });
  });

  app.get('/pending-count', {
    preHandler: [app.requirePermission('BLOCK_CHANGE_APPROVE')],
    schema: {
      tags: ['Block Change Requests'],
      summary: 'Count pending requests',
      response: { 200: { type: 'object', properties: { count: { type: 'integer' } } } },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    const count = await blockChangeService.pendingCount(ctx);
    return { count };
  });

  app.post('/:id/approve', {
    preHandler: [app.requirePermission('BLOCK_CHANGE_APPROVE')],
    schema: {
      tags: ['Block Change Requests'],
      summary: 'Approve a block change request',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      // The comment is required (2026-12-01): approval/decision flows require remarks.
      body: { type: 'object', properties: { comment: remarkSchemaProp('Decision remarks (required, >= 3 characters once trimmed)', BLOCK_CHANGE_TEXT_MAX) } },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    // D03-09 (2026-12-01): the remarks run BEFORE the signature — a decision
    // that will be refused for having none costs no password and writes no
    // REAUTH_* row. It used to sign first. (The approver-role check stays after
    // the signature, as before.)
    const { comment } = (req.body as any) ?? {};
    requireRemark(comment, { label: 'Remarks', max: BLOCK_CHANGE_TEXT_MAX });
    const { ok } = await enforceReauth('APPROVE_BLOCK_CHANGE', req, reply);
    if (!ok) return;
    const ctx = buildContext(req);
    await assertApprovalRoleAllowed(ctx.userRole);
    const { id } = req.params as { id: string };
    return blockChangeService.process(ctx, id, 'approve', comment);
  });

  app.post('/:id/reject', {
    preHandler: [app.requirePermission('BLOCK_CHANGE_APPROVE')],
    schema: {
      tags: ['Block Change Requests'],
      summary: 'Reject a block change request',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      // The comment is required (2026-12-01): approval/decision flows require remarks.
      body: { type: 'object', properties: { comment: remarkSchemaProp('Decision remarks (required, >= 3 characters once trimmed)', BLOCK_CHANGE_TEXT_MAX) } },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    // D03-09 (2026-12-01): the remarks before the signature (role check after, as before).
    const { comment } = (req.body as any) ?? {};
    requireRemark(comment, { label: 'Remarks', max: BLOCK_CHANGE_TEXT_MAX });
    const { ok } = await enforceReauth('REJECT_BLOCK_CHANGE', req, reply);
    if (!ok) return;
    const ctx = buildContext(req);
    await assertApprovalRoleAllowed(ctx.userRole);
    const { id } = req.params as { id: string };
    return blockChangeService.process(ctx, id, 'reject', comment);
  });
}
