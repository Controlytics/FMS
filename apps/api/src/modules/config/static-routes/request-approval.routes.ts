import { type FastifyInstance } from 'fastify';
import { getAhuStateApprovalConfig, getFcrApprovalConfig } from '../request-approval-config.js';
import { getApprovedRecordEditMode } from '../../../lib/approved-record-edit.js';

/**
 * AHU ON/OFF + FCR role configs — runtime reads for every signed-in user
 * (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md).
 *
 *   GET /ahu-state-approval/current → { requestRoles, approveRoles, midCleaningOnPolicy }
 *   GET /fcr-approval/current       → { requestRoles, approveRoles }
 *
 * The AHU and FCR pages (and the tablet) decide which buttons to show from
 * these, for every role, so an admin gate is not appropriate — the generated
 * GET/PUT /api/config/dynamic/<key> stay SUPER_ADMIN-only for editing (defs:
 * requiredRole SUPER_ADMIN, hasCustomPage false). Role names carry nothing
 * secret. Values come from request-approval-config.ts, the same reader the API
 * services use; an empty list means Super Admin only.
 */
const roleArray = { type: 'array', items: { type: 'string' } } as const;

export async function requestApprovalConfigRoutes(app: FastifyInstance) {
  app.get('/ahu-state-approval/current', {
    schema: {
      tags: ['Config'],
      summary: 'Get the AHU ON/OFF request roles and policy (all signed-in users)',
      description: 'Which roles may request and approve AHU ON/OFF changes (empty = Super Admin only) and the mid-cleaning ON policy (REFUSE | FREEZE).',
      response: {
        200: {
          type: 'object',
          properties: {
            requestRoles: roleArray,
            approveRoles: roleArray,
            midCleaningOnPolicy: { type: 'string', enum: ['REFUSE', 'FREEZE'] },
          },
        },
      },
    },
  }, async () => getAhuStateApprovalConfig());

  app.get('/fcr-approval/current', {
    schema: {
      tags: ['Config'],
      summary: 'Get the FCR request roles (all signed-in users)',
      description: 'Which roles may raise and approve filter cleaning requests (empty = Super Admin only).',
      response: {
        200: {
          type: 'object',
          properties: { requestRoles: roleArray, approveRoles: roleArray },
        },
      },
    },
  }, async () => getFcrApprovalConfig());

  // 2026-12-07 (DECISIONS #58): the filter, PM and replacement pages decide whether an approved record
  // offers Edit, and whether to confirm "already approved" first, from this.
  app.get('/approved-record-edit/current', {
    schema: {
      tags: ['Config'],
      summary: 'Get the editing-approved-records mode (all signed-in users)',
      description: 'NOT_EDITABLE | REAPPROVE (default: the edit goes back for review and approval) | DIRECT.',
      response: { 200: { type: 'object', properties: { mode: { type: 'string', enum: ['NOT_EDITABLE', 'REAPPROVE', 'DIRECT'] } } } },
    },
  }, async () => ({ mode: await getApprovedRecordEditMode() }));
}
