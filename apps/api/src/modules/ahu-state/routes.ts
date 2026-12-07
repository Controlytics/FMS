/**
 * AHU ON/OFF routes, prefix /api/ahu-state (tasks/AHU-ONOFF-AND-FCR-PLAN.md "API contracts").
 *
 * Permissions open the routes (AHU_STATE_VIEW / AHU_STATE_REQUEST /
 * AHU_STATE_APPROVE); the `ahu-state-approval` config decides which ROLES may
 * request and which switch the AHU on a request (ahu-state.service.ts; no separate
 * approval since 2026-12-05). Every refusal runs before the
 * re-auth gate (validate before sign), so a refused request costs no password
 * and writes no REAUTH_* row. The running map is open to every signed-in user:
 * the tablet's offline gate needs it whatever the role.
 */
import type { FastifyInstance } from 'fastify';
import { buildContext } from '../../lib/build-context.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { enforceReauth } from '../../lib/reauth-check.js';
import { remarkSchemaProp } from '../../lib/remarks.js';
import {
  listAhus, runningMap, assertCanRequest, createRequests, listRequests, assertCanDecide, decideRequests, AHU_STATE_MAX_ITEMS,
  type AhuStateRequestInput, type AhuStateDecideInput, type AhuStateListQuery,
} from './ahu-state.service.js';

const REMARKS_PROP = remarkSchemaProp('Why (required, at least 3 characters once trimmed). Recorded as the audit row\'s reason.');
const OPEN_OBJECT = { type: 'object', additionalProperties: true } as const;
const DATE_PARAM = { type: 'string', description: 'yyyy-mm-dd (server-local day) or an ISO instant' } as const;
const UUID = { type: 'string', format: 'uuid' } as const;
// The page itself: any of the three (request and switch also grant VIEW on Roles & Access).
const PAGE_PERMS = ['AHU_STATE_VIEW', 'AHU_STATE_REQUEST', 'AHU_STATE_APPROVE'] as const;

export default async function ahuStateRoutes(app: FastifyInstance) {
  app.get('/ahus', {
    preHandler: [app.requireAnyPermission(...PAGE_PERMS)],
    schema: {
      tags: ['AHU ON/OFF'], summary: 'Active AHUs with their running state and any pending request',
      querystring: { type: 'object', properties: { blockId: UUID, areaId: UUID } },
      response: { 200: { type: 'array', items: OPEN_OBJECT }, ...errorResponses },
    },
  }, async (req) => listAhus(req.query as { blockId?: string; areaId?: string }));

  // The tablet's offline map. Any signed-in user (no permission): every role
  // that can clean must be refused offline the same way the server refuses it.
  app.get('/running-map', {
    schema: {
      tags: ['AHU ON/OFF'], summary: '{ [ahuId]: "ON" | "OFF" } for every AHU (offline cache)',
      response: { 200: { type: 'object', additionalProperties: { type: 'string', enum: ['ON', 'OFF'] } }, ...errorResponses },
    },
  }, async () => runningMap());

  app.post('/requests', {
    preHandler: [app.requirePermission('AHU_STATE_REQUEST')],
    schema: {
      tags: ['AHU ON/OFF'], summary: 'Request one or many AHUs ON or OFF',
      description: 'Needs a configured request role (Config → Role Assignments → AHU ON/OFF Requests; 403 FORBIDDEN_ROLE). Remarks required (400 REMARKS_REQUIRED). '
        + 'An AHU already in that state is 409 AHU_ALREADY_IN_STATE; one with a request waiting 409 AHU_REQUEST_PENDING; ON while a filter of the AHU is being cleaned '
        + 'is 409 AHU_CLEANING_IN_PROGRESS under the REFUSE policy. All refused before the re-auth gate (REQUEST_AHU_STATE). A Super Admin\'s own request is applied at once.',
      body: {
        type: 'object', required: ['ahuIds', 'targetState'],
        properties: {
          ahuIds: { type: 'array', minItems: 1, maxItems: AHU_STATE_MAX_ITEMS, items: UUID },
          targetState: { type: 'string', enum: ['ON', 'OFF'] },
          remarks: REMARKS_PROP,
        },
      },
      response: { 201: OPEN_OBJECT, ...errorResponses },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const body = req.body as AhuStateRequestInput;
    await assertCanRequest(ctx, body);
    const { ok } = await enforceReauth('REQUEST_AHU_STATE', req, reply); if (!ok) return;
    return reply.code(201).send(await createRequests(ctx, body));
  });

  app.get('/requests', {
    preHandler: [app.requireAnyPermission(...PAGE_PERMS)],
    schema: {
      tags: ['AHU ON/OFF'], summary: 'AHU ON/OFF requests (queue, status, history by period)',
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED'] }, from: DATE_PARAM, to: DATE_PARAM, ahuId: UUID,
          page: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 500 },
        },
      },
      response: { 200: OPEN_OBJECT, ...errorResponses },
    },
  }, async (req) => listRequests(req.query as AhuStateListQuery));

  app.post('/requests/decide', {
    preHandler: [app.requirePermission('AHU_STATE_APPROVE')],
    schema: {
      tags: ['AHU ON/OFF'], summary: 'Switch the AHUs of ON/OFF requests, or reject the requests (single or bulk)',
      description: 'SWITCH carries the request out: the AHU switches to the requested state (no separate approval, operator 2026-12-05). APPROVE is '
        + 'the same action, still accepted from APKs built before then. REJECT changes nothing. Needs a configured switch role ("approveRoles"; 403 '
        + 'FORBIDDEN_ROLE). Nobody switches or rejects their own request (403 SELF_APPROVAL_FORBIDDEN). Only PENDING requests (409 INVALID_STATUS). '
        + 'Remarks required. Switching ON re-checks the policy (409 AHU_CLEANING_IN_PROGRESS under REFUSE). All refused before the re-auth gate '
        + '(APPROVE_AHU_STATE / REJECT_AHU_STATE). In a bulk call a request whose AHU changed meanwhile is skipped and listed in `skipped`; the others are done.',
      body: {
        type: 'object', required: ['requestIds', 'action'],
        properties: {
          requestIds: { type: 'array', minItems: 1, maxItems: AHU_STATE_MAX_ITEMS, items: UUID },
          action: { type: 'string', enum: ['SWITCH', 'APPROVE', 'REJECT'] },
          remarks: REMARKS_PROP,
        },
      },
      response: { 200: OPEN_OBJECT, ...errorResponses },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const body = req.body as AhuStateDecideInput;
    await assertCanDecide(ctx, body);
    const { ok } = await enforceReauth(body.action === 'REJECT' ? 'REJECT_AHU_STATE' : 'APPROVE_AHU_STATE', req, reply); if (!ok) return;
    return decideRequests(ctx, body);
  });
}
