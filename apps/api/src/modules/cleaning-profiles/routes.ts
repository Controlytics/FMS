/**
 * Cleaning Profile Routes — CRUD + validate + toggle status for filter cleaning profiles.
 */
import type { FastifyInstance } from 'fastify';
import { CleaningProfileService } from './cleaning-profile.service.js';
import { buildContext } from '../../lib/build-context.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { enforceReauth } from '../../lib/reauth-check.js';
import { requireRemark, remarkSchemaProp } from '../../lib/remarks.js';
import { reasonFromRequest } from '../../lib/change-reason.js';
import { PipelineNodeType } from '@prisma/client';

/**
 * 2026-12-01 (tasks/REMARKS-MANDATORY-PLAN.md, Phase 4): every change to a
 * cleaning profile — create, save (new version), activate / deactivate,
 * archive — carries a typed reason (change reason, >= 5 after trimming).
 * Checked before the re-auth gate (D03-09) and recorded on the audit row.
 */
const REASON_PROP = { reason: remarkSchemaProp('Why the cleaning profile is changed (at least 5 characters). Recorded on the audit row.') };
const requireProfileReason = (value: unknown): string => requireRemark(value, { kind: 'changeReason' });
const bodyReason = (body: unknown): unknown => (body as { reason?: unknown } | null | undefined)?.reason;

// M15 (QA 2026-10-19): an unknown nodeType reached Prisma as a
// PrismaClientValidationError (no code) -> 500 + SYSTEM_ERROR, and PUT accepted a
// blank name. The allowed list IS the database enum, so the two cannot disagree.
const NODE_TYPES = Object.values(PipelineNodeType);

export default async function cleaningProfileRoutes(app: FastifyInstance) {
  const service = new CleaningProfileService();

  // GET / — List cleaning profiles
  app.get('/', {
    // FILTER_OPERATE is a READ alternate for the same reason it was added to
    // checklist-profiles on 2026-07-10: the offline sync engine GETs this, and
    // operating roles hold FILTER_OPERATE but NONE of FCP_READ / CP_TOGGLE /
    // VERSION_HISTORY_VIEW (verified against the live roles). Without it every
    // OPERATOR/SUPERVISOR sync 403'd here and reported "Synced with warnings",
    // every time. That fix landed on /checklist-profiles + /stage-approvals and
    // missed this sibling. Sync calls BOTH the list and the per-id detail
    // (offline-sync-service.ts:243,250) — hence both, and ONLY these two. The
    // /versions routes stay VERSION_HISTORY_VIEW-gated: sync never reads them
    // and operating roles have no business in version history.
    preHandler: [app.requireAnyPermission('FCP_READ', 'CP_TOGGLE', 'VERSION_HISTORY_VIEW', 'FILTER_OPERATE')],
    schema: {
      tags: ['Cleaning Profiles'],
      summary: 'List cleaning profiles',
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'integer', default: 1 },
          limit: { type: 'integer', default: 20 },
          status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'] },
          // Audit M88 (2026-09-04): name search is server-side — the list is
          // paginated, so filtering in the browser only searched the current page.
          search: { type: 'string', maxLength: 255 },
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            data: { type: 'array', items: { type: 'object', additionalProperties: true } },
            total: { type: 'integer' },
            page: { type: 'integer' },
            limit: { type: 'integer' },
            totalPages: { type: 'integer' },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    return service.list(ctx, req.query as any);
  });

  // GET /:id — Get cleaning profile with stages and connections
  app.get('/:id', {
    // FILTER_OPERATE is a READ alternate for the same reason it was added to
    // checklist-profiles on 2026-07-10: the offline sync engine GETs this, and
    // operating roles hold FILTER_OPERATE but NONE of FCP_READ / CP_TOGGLE /
    // VERSION_HISTORY_VIEW (verified against the live roles). Without it every
    // OPERATOR/SUPERVISOR sync 403'd here and reported "Synced with warnings",
    // every time. That fix landed on /checklist-profiles + /stage-approvals and
    // missed this sibling. Sync calls BOTH the list and the per-id detail
    // (offline-sync-service.ts:243,250) — hence both, and ONLY these two. The
    // /versions routes stay VERSION_HISTORY_VIEW-gated: sync never reads them
    // and operating roles have no business in version history.
    preHandler: [app.requireAnyPermission('FCP_READ', 'CP_TOGGLE', 'VERSION_HISTORY_VIEW', 'FILTER_OPERATE')],
    schema: {
      tags: ['Cleaning Profiles'],
      summary: 'Get cleaning profile detail',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
      },
      response: {
        200: { type: 'object', additionalProperties: true },
        ...errorResponses,
      },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    const { id } = req.params as { id: string };
    return service.getById(ctx, id);
  });

  // POST / — Create cleaning profile
  app.post('/', {
    preHandler: [app.requirePermission('CP_PAGE_CREATE')],
    schema: {
      tags: ['Cleaning Profiles'],
      summary: 'Create cleaning profile',
      body: {
        type: 'object',
        required: ['name', 'stages'],
        properties: {
          ...REASON_PROP,
          name: { type: 'string', minLength: 1, maxLength: 255 },
          description: { type: 'string' },
          flowMode: { type: 'string', enum: ['STRICT', 'BYPASS_ENABLED'] },
          alarmOnForwardSkip: { type: 'boolean' },
          alarmOnBackwardJump: { type: 'boolean' },
          alarmOnOutOfSequence: { type: 'boolean' },
          cleaningReasons: { type: 'array', nullable: true },
          stages: {
            type: 'array',
            minItems: 2,
            items: {
              type: 'object',
              required: ['nodeType'],
              properties: {
                stateKey: { type: 'string', nullable: true },
                nodeType: { type: 'string', enum: NODE_TYPES },
                configuration: { type: 'object' },
                positionX: { type: 'number' },
                positionY: { type: 'number' },
                sortOrder: { type: 'integer' },
              },
            },
          },
          connections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                fromIndex: { type: 'integer' },
                toIndex: { type: 'integer' },
                fromStageId: { type: 'string' },
                toStageId: { type: 'string' },
                label: { type: 'string' },
              },
            },
          },
        },
      },
      response: {
        201: { type: 'object', additionalProperties: true },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    // D03-09 / F-42: every refusal BEFORE the signature (no password spent).
    const reason = requireProfileReason(bodyReason(req.body));
    await service.assertCanCreate(req.body);
    const { ok } = await enforceReauth('CREATE_CLEANING_PROFILE', req, reply);
    if (!ok) return;
    const ctx = buildContext(req);
    const result = await service.create(ctx, req.body, reason);
    return reply.code(201).send(result);
  });

  // PUT /:id — Update (creates new version)
  app.put('/:id', {
    preHandler: [app.requirePermission('CP_PAGE_EDIT')],
    schema: {
      tags: ['Cleaning Profiles'],
      summary: 'Update cleaning profile (new version)',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
      },
      body: {
        type: 'object',
        properties: {
          ...REASON_PROP,
          name: { type: 'string', minLength: 1, maxLength: 255 },
          description: { type: 'string' },
          flowMode: { type: 'string', enum: ['STRICT', 'BYPASS_ENABLED'] },
          alarmOnForwardSkip: { type: 'boolean' },
          alarmOnBackwardJump: { type: 'boolean' },
          alarmOnOutOfSequence: { type: 'boolean' },
          cleaningReasons: { type: 'array', nullable: true },
          // Audit M15 (2026-09-04): PUT used to accept bare arrays, so a malformed
          // stage reached the service untyped. Same item shape as POST.
          stages: {
            type: 'array',
            minItems: 2,
            items: {
              type: 'object',
              required: ['nodeType'],
              properties: {
                stateKey: { type: 'string', nullable: true },
                nodeType: { type: 'string', enum: NODE_TYPES },
                configuration: { type: 'object' },
                positionX: { type: 'number' },
                positionY: { type: 'number' },
                sortOrder: { type: 'integer' },
              },
            },
          },
          connections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                fromIndex: { type: 'integer' },
                toIndex: { type: 'integer' },
                fromStageId: { type: 'string' },
                toStageId: { type: 'string' },
                label: { type: 'string' },
              },
            },
          },
        },
      },
      response: {
        200: { type: 'object', additionalProperties: true },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const { id } = req.params as { id: string };
    // D03-09 / F-42: every refusal BEFORE the signature (no password spent).
    const reason = requireProfileReason(bodyReason(req.body));
    await service.assertCanUpdate(ctx, id, req.body as any);
    const { ok } = await enforceReauth('UPDATE_CLEANING_PROFILE', req, reply);
    if (!ok) return;
    return service.update(ctx, id, req.body, reason);
  });

  // PATCH /:id/toggle-status — Toggle active/inactive
  app.patch('/:id/toggle-status', {
    preHandler: [app.requirePermission('CP_PAGE_EDIT')],
    schema: {
      tags: ['Cleaning Profiles'],
      summary: 'Toggle cleaning profile active/inactive',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
      },
      body: { type: 'object', additionalProperties: true },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' }, status: { type: 'string' } } },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const { id } = req.params as { id: string };
    // D03-09 / F-42: every refusal BEFORE the signature (no password spent).
    const reason = requireProfileReason(bodyReason(req.body));
    await service.assertCanToggle(ctx, id);
    const { ok: reauthOk } = await enforceReauth('UPDATE_CLEANING_PROFILE', req, reply);
    if (!reauthOk) return;
    return service.toggleStatus(ctx, id, reason);
  });

  // DELETE /:id — Archive
  app.delete('/:id', {
    preHandler: [app.requirePermission('CP_PAGE_DELETE')],
    schema: {
      tags: ['Cleaning Profiles'],
      summary: 'Archive cleaning profile',
      description: 'Requires a reason (>= 5 characters) in the body or as `?reason=`.',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
      },
      querystring: { type: 'object', properties: { ...REASON_PROP } },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' } } },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const { id } = req.params as { id: string };
    // D03-09 / F-42: every refusal BEFORE the signature (no password spent).
    const reason = requireProfileReason(reasonFromRequest(req));
    await service.assertCanArchive(ctx, id);
    const { ok } = await enforceReauth('DELETE_CLEANING_PROFILE', req, reply);
    if (!ok) return;
    return service.archive(ctx, id, reason);
  });

  // Audit 2026-05-09 fix: removed 3 orphan endpoints that had no FE caller:
  //
  //   - POST /:id/validate    — FE validates client-side; service method
  //                             validatePipeline() stays as the internal
  //                             helper called by create + update at lines
  //                             88, 152.
  //   - GET  /:id/assigned-assets — no UI rendered the asset list. Removed
  //                             with the unused service method.
  //   - POST /:id/assign-assets   — no UI surfaced bulk-assign. Asset →
  //                             filter-profile binding happens through the
  //                             FilterProfile.cleaningProfileId field set
  //                             at filter-profile create time. Removed with
  //                             the unused service method.
  //
  // Dead routes are still attack surface (auth-only but unmaintained).
  // Keeping them would require equivalent reauth review on every audit
  // pass even though no operator can reach them.

  // GET /:id/versions — List all versions in this profile's lineage (Phase A.2)
  app.get('/:id/versions', {
    preHandler: [app.requireAnyPermission('FCP_READ', 'CP_TOGGLE', 'VERSION_HISTORY_VIEW')],
    schema: {
      tags: ['Cleaning Profiles'],
      summary: 'List all historical versions of this cleaning profile lineage',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            lineageId: { type: 'string', format: 'uuid' },
            versions: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    const { id } = req.params as { id: string };
    return service.getVersions(ctx, id);
  });

  // GET /:id/versions/:versionNumber — Frozen snapshot of a specific version (Phase A.2)
  app.get('/:id/versions/:versionNumber', {
    preHandler: [app.requireAnyPermission('FCP_READ', 'CP_TOGGLE', 'VERSION_HISTORY_VIEW')],
    schema: {
      tags: ['Cleaning Profiles'],
      summary: 'Fetch a specific historical version (frozen snapshot)',
      params: {
        type: 'object',
        required: ['id', 'versionNumber'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          versionNumber: { type: 'integer', minimum: 1 },
        },
      },
      response: {
        200: { type: 'object', additionalProperties: true },
        ...errorResponses,
      },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    const { id, versionNumber } = req.params as { id: string; versionNumber: number };
    return service.getVersion(ctx, id, Number(versionNumber));
  });

  // POST /:id/validate route removed (audit 2026-05-09 cleanup).
  // The internal validatePipeline() helper is still called by create + update.
}
