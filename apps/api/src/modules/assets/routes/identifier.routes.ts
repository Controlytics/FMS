import type { FastifyInstance } from 'fastify';
import { enforceReauth } from '../../../lib/reauth-check.js';
import { buildContext } from '../../../lib/build-context.js';
import { errorResponses } from '../../../lib/error-schemas.js';
import { createAssetIdentifierSchema } from '@digilog/shared';
import { identifierService, requireIdentifierReason } from '../services/identifier.service.js';
import { remarkSchemaProp } from '../../../lib/remarks.js';
import { reasonFromRequest } from '../master-data-reason.js';
import { assertAhuIdsNotRunning, ahuIdsForIdentifier, ahuIdsOfFilters } from '../ahu-gate-targets.js';
import { sendReferenceList } from '../../../lib/reference-list-cache.js';

export default async function identifierRoutes(app: FastifyInstance) {

  // 18. GET /identifiers — List identifiers
  app.get('/identifiers', {
    preHandler: [app.requirePermission('ASSET_VIEW')],
    schema: {
      tags: ['Entity Identifiers'],
      summary: 'List entity identifiers',
      description: 'List identifiers with optional filter by entity ID and type.',
      querystring: {
        type: 'object',
        properties: {
          assetId: { type: 'string', format: 'uuid', description: 'Filter by entity ID' },
          type: { type: 'string', description: 'Filter by identifier type' },
        },
      },
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              assetId: { type: 'string' },
              identifierType: { type: 'string' },
              identifierValue: { type: 'string' },
              label: { type: 'string' },
              isPrimary: { type: 'boolean' },
              createdAt: { type: 'string' },
              asset: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, approvalStatus: { type: 'string', nullable: true }, status: { type: 'string', nullable: true }, isActive: { type: 'boolean', nullable: true } } },
            },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const { assetId, type } = req.query as { assetId?: string; type?: string };
    if (assetId || type) return identifierService.list({ assetId, type });
    // P-1 (perf audit 2026-12-03): the whole list (every tablet's tag -> filter map, polled every 30-60 s)
    // is answered from one shared copy until a tag or an asset changes (lib/reference-list-cache.ts; it
    // reads asset_identifiers + asset_instances, both on the 'assets' counter).
    return sendReferenceList(reply, {
      list: 'assets/identifiers',
      key: '',
      domains: ['assets'],
      build: () => identifierService.list({}),
    });
  });

  // 18b. GET /identifiers/track-record — RFID Track Record report (P4)
  app.get('/identifiers/track-record', {
    preHandler: [app.requireAnyPermission('ASSET_VIEW', 'FILTER_RFID_MANAGE')],
    schema: {
      tags: ['Entity Identifiers'],
      summary: 'RFID Track Record — full assign/remove lifecycle history',
      querystring: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'ISO date — start of range' },
          to: { type: 'string', description: 'ISO date — end of range' },
          rfid: { type: 'string', description: 'Filter by RFID number (substring)' },
          filterName: { type: 'string', description: 'Filter by filter name (substring)' },
          ahu: { type: 'string', description: 'Filter by AHU name (substring)' },
          user: { type: 'string', description: 'Filter by user (substring)' },
          page: { type: 'integer', minimum: 1 },
          // 2026-07-03: RFID identifier list uncapped per user request (was 500);
          // 2026-09-04: no maximum at all.
          limit: { type: 'integer', minimum: 1 },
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
    // WAPT-37 (DECISIONS #97): a non-Super Admin does not see the Super Admin's rows.
    return identifierService.getRfidTrackRecord(req.query as any, req.user?.role);
  });

  // 19. GET /identifiers/lookup/:value — Lookup asset by identifier value
  app.get('/identifiers/lookup/:value', {
    preHandler: [app.requirePermission('ASSET_VIEW')],
    schema: {
      tags: ['Entity Identifiers'],
      summary: 'Lookup entity by identifier value',
      description: 'Find an entity by scanning or entering an identifier value (QR, barcode, RFID, etc.).',
      params: {
        type: 'object',
        required: ['value'],
        properties: { value: { type: 'string', description: 'The identifier value to look up' } },
      },
      response: {
        200: { type: 'object', additionalProperties: true },
        ...errorResponses,
      },
    },
  }, async (req) => {
    const { value } = req.params as { value: string };
    return identifierService.lookupByValue(value);
  });

  // 20. POST /identifiers — Create identifier
  app.post('/identifiers', {
    preHandler: [app.requireAnyPermission('ASSET_IDENTIFIER_CREATE', 'FILTER_RFID_MANAGE')],
    schema: {
      tags: ['Entity Identifiers'],
      summary: 'Create entity identifier',
      description: 'Attach a physical identifier (QR, barcode, RFID, NFC, manual) to an entity. An entity holds one identifier: a second one is refused (409 ENTITY_HAS_IDENTIFIER) unless `replaceExisting` is true, in which case the current identifier is released (audited) in the same transaction.',
      body: {
        type: 'object',
        required: ['assetId', 'identifierType', 'identifierValue'],
        properties: {
          assetId: { type: 'string', format: 'uuid' },
          identifierType: { type: 'string' },
          identifierValue: { type: 'string' },
          label: { type: 'string' },
          isPrimary: { type: 'boolean' },
          replaceExisting: { type: 'boolean' },
          // 2026-12-01 (D2): why the tag is assigned / re-tagged (at least 3
          // characters once trimmed). Recorded on the ASSET_IDENTIFIER_CREATED
          // row (and heads a released tag's row), so the RFID Track Record shows it.
          reason: remarkSchemaProp('Why the tag is assigned (required, at least 3 characters). Recorded on the audit row.'),
        },
      },
      response: {
        201: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: { type: 'object', additionalProperties: true },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    // D03-09 / F-42: validate BEFORE the signature — a refused body costs no password.
    const reason = requireIdentifierReason((req.body as { reason?: unknown } | null)?.reason);
    const parsed = createAssetIdentifierSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }
    // 2026-12-01: an empty RFID value, an unknown entity and a filter still in
    // the creation workflow are refused before the signature too (they were
    // refused only after it). The tag conflicts stay inside create()'s locked
    // transaction, where they are race-safe.
    await identifierService.assertCanAssign(parsed.data);
    // AHU ON/OFF (2026-12-01): a filter of a running AHU is refused (409 AHU_RUNNING) before the signature.
    await assertAhuIdsNotRunning(await ahuIdsOfFilters([parsed.data.assetId]));

    const { ok } = await enforceReauth('CREATE_ASSET_IDENTIFIER', req, reply);
    if (!ok) return;

    const identifier = await identifierService.create(parsed.data, buildContext(req), { reason });
    return reply.code(201).send({ success: true, data: identifier });
  });

  // 21. DELETE /identifiers/:id — Delete identifier
  app.delete('/identifiers/:id', {
    preHandler: [app.requireAnyPermission('ASSET_IDENTIFIER_DELETE', 'FILTER_RFID_MANAGE')],
    schema: {
      tags: ['Entity Identifiers'],
      summary: 'Delete entity identifier',
      description: 'Remove a physical identifier from an entity.',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
      },
      // P4: the removal reason (body or query) is captured into the audit
      // trail so the RFID Track Record report can show why a tag was removed.
      // REQUIRED since 2026-12-01 (was optional): at least 3 characters once
      // trimmed, checked by requireRemark (AJV would count spaces).
      querystring: {
        type: 'object',
        properties: { reason: remarkSchemaProp('Why the tag is removed (or send it in the body).') },
      },
      // nullable (D3, 2026-10-21): Fastify validates an ABSENT body as null, so
      // a plain DELETE with only `?reason=` was refused "body must be object".
      // The web client's `{}` / `{ reason }` bodies validate exactly as before.
      body: {
        type: 'object',
        nullable: true,
        properties: { reason: remarkSchemaProp('Why the tag is removed (required, at least 3 characters). Recorded on the audit row.') },
        additionalProperties: true,
      },
      response: {
        200: {
          type: 'object',
          properties: { success: { type: 'boolean' } },
        },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    // D03-09 / F-42 (2026-12-01): the reason and an unknown tag are refused
    // BEFORE the signature — this route used to sign first.
    const reason = requireIdentifierReason(reasonFromRequest(req));
    await identifierService.assertExists(id);
    // AHU ON/OFF (2026-12-01): a filter of a running AHU is refused (409 AHU_RUNNING) before the signature.
    await assertAhuIdsNotRunning(await ahuIdsForIdentifier(id));
    const { ok } = await enforceReauth('DELETE_ASSET_IDENTIFIER', req, reply);
    if (!ok) return;

    await identifierService.delete(id, buildContext(req), reason);
    return { success: true };
  });
}
