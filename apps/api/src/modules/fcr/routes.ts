/**
 * FCR — Filter Cleaning Request routes, prefix /api/fcr (see app.ts and
 * tasks/AHU-ONOFF-AND-FCR-PLAN.md "API contracts").
 *
 * Permissions open the routes (FCR_VIEW / FCR_REQUEST / FCR_APPROVE = reject; the
 * My Tasks feed FILTER_OPERATE, operator decision D4); the `fcr-approval` config
 * decides which ROLES may request and which RECEIVE requests (notified; may
 * reject) (fcr-config.ts). Since 2026-12-05 a request is open at once: no
 * acknowledgement step. Every refusal runs before
 * the re-auth gate (validate before sign), so a refused request costs no
 * password and writes no REAUTH_* row.
 */
import type { FastifyInstance } from 'fastify';
import { buildContext } from '../../lib/build-context.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { enforceReauth } from '../../lib/reauth-check.js';
import { remarkSchemaProp } from '../../lib/remarks.js';
import {
  assertCanRequest, createRequest, assertCanDecide, decideRequests, listRequests, listTasks, getScope, FCR_MAX_ITEMS,
  type FcrRequestInput, type FcrDecideInput, type FcrListQuery,
} from './fcr.service.js';

const REMARKS_PROP = remarkSchemaProp('Why (required, at least 3 characters once trimmed). Recorded as the audit row\'s reason.');
const OPEN_OBJECT = { type: 'object', additionalProperties: true } as const;
const DATE_PARAM = { type: 'string', description: 'yyyy-mm-dd (server-local day) or an ISO instant' } as const;
const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'COMPLETED'] as const;

export default async function fcrRoutes(app: FastifyInstance) {
  app.post('/requests', {
    preHandler: [app.requirePermission('FCR_REQUEST')],
    schema: {
      tags: ['FCR'], summary: 'Raise a filter cleaning request (single or bulk filters / AHUs)',
      description: 'Needs a configured request role (Config → Role Assignments → FCR; 403 FORBIDDEN_ROLE). Remarks are required (400 REMARKS_REQUIRED). '
        + 'A target already on an open request is 409 FCR_ALREADY_OPEN; an AHU with no approved active filters 400 FCR_AHU_EMPTY. '
        + 'All refused before the re-auth gate (REQUEST_FCR). Since 2026-12-05 the request is OPEN at once (stored status APPROVED): '
        + 'each AHU item covers the AHU\'s approved active filters now, the cleaning is in My Tasks, and the receiving roles are notified.',
      body: {
        type: 'object', required: ['items'],
        properties: {
          items: {
            type: 'array', minItems: 1, maxItems: FCR_MAX_ITEMS,
            items: {
              type: 'object', required: ['type'],
              properties: { type: { type: 'string', enum: ['FILTER', 'AHU'] }, filterId: { type: 'string', format: 'uuid' }, ahuId: { type: 'string', format: 'uuid' } },
            },
          },
          remarks: REMARKS_PROP,
        },
      },
      response: { 201: OPEN_OBJECT, ...errorResponses },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const body = req.body as FcrRequestInput;
    await assertCanRequest(ctx, body);
    const { ok } = await enforceReauth('REQUEST_FCR', req, reply); if (!ok) return;
    const created = await createRequest(ctx, body);
    return reply.code(201).send(created);
  });

  app.get('/requests', {
    preHandler: [app.requirePermission('FCR_VIEW')],
    schema: {
      tags: ['FCR'], summary: 'List filter cleaning requests (history, status, period)',
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: [...STATUSES] }, from: DATE_PARAM, to: DATE_PARAM,
          page: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 500 },
        },
      },
      response: { 200: OPEN_OBJECT, ...errorResponses },
    },
  }, async (req) => listRequests(req.query as FcrListQuery));

  app.post('/requests/decide', {
    preHandler: [app.requirePermission('FCR_APPROVE')],
    schema: {
      tags: ['FCR'], summary: 'Reject requests (single or bulk); acknowledge one waiting from before 2026-12-05',
      description: 'Needs a configured receiving role (403 FORBIDDEN_ROLE). The requester may reject their own request. '
        + 'REJECT closes an open request (or one still waiting) before its cleaning starts: a cleaning running for it, or a filter '
        + 'already cleaned for it, is 409 FCR_CLEANING_STARTED. ACKNOWLEDGE (APPROVE from tablets built before 2026-12-03) only opens a '
        + 'request raised before 2026-12-05 and still PENDING; on any other it is 409 INVALID_STATUS. Remarks required (400 REMARKS_REQUIRED). '
        + 'All refused before the re-auth gate (REJECT_FCR / APPROVE_FCR). A request that changed at the same moment is listed in `skipped`.',
      body: {
        type: 'object', required: ['requestIds', 'action'],
        properties: {
          requestIds: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'string', format: 'uuid' } },
          action: { type: 'string', enum: ['ACKNOWLEDGE', 'APPROVE', 'REJECT'] },
          remarks: REMARKS_PROP,
        },
      },
      response: { 200: OPEN_OBJECT, ...errorResponses },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const body = req.body as FcrDecideInput;
    await assertCanDecide(ctx, body);
    const { ok } = await enforceReauth(body.action === 'REJECT' ? 'REJECT_FCR' : 'APPROVE_FCR', req, reply); if (!ok) return;
    return decideRequests(ctx, body);
  });

  // My Tasks (web + tablet): every role that can clean filters (D4). SUPER_ADMIN passes requirePermission.
  app.get('/tasks', {
    preHandler: [app.requirePermission('FILTER_OPERATE')],
    schema: {
      tags: ['FCR'], summary: 'FCR cleaning tasks for My Tasks',
      description: 'No range: every open task plus tasks done in the last 7 days. With from / to: tasks of requests opened in that period '
        + '(raised; acknowledged, for a request from before 2026-12-05), open or done.',
      querystring: { type: 'object', properties: { from: DATE_PARAM, to: DATE_PARAM } },
      response: { 200: OPEN_OBJECT, ...errorResponses },
    },
  }, async (req) => listTasks(req.query as { from?: string; to?: string }));

  // The FCR page dropdowns (contract addition 2026-12-01).
  app.get('/scope', {
    preHandler: [app.requireAnyPermission('FCR_VIEW', 'FCR_REQUEST', 'FCR_APPROVE')],
    schema: {
      tags: ['FCR'], summary: 'AHUs and filters the FCR page can select',
      response: { 200: OPEN_OBJECT, ...errorResponses },
    },
  }, async () => getScope());
}
