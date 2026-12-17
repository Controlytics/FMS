import { type FastifyInstance } from 'fastify';
import { enforceReauthAlways } from '../../../lib/reauth-check.js';
import { auditTemplatesSchema } from '@digilog/shared';
import { errorResponses } from '../../../lib/error-schemas.js';
import { buildContext } from '../../../lib/build-context.js';
import { configService } from '../config.service.js';

export async function auditTemplatesRoutes(app: FastifyInstance) {
  app.get('/audit-templates', {
    // AZ-08 (security audit 2026-12-10): its page is SUPER_ADMIN-only, so is this read (the write already was).
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Config'],
      summary: 'Get audit text templates',
      description: 'Retrieve the full audit text templates configuration. Returns saved templates merged with defaults.',
      response: { 200: { type: 'object', additionalProperties: true } },
    },
  }, async () => {
    return configService.getAuditTemplates();
  });

  app.put('/audit-templates', {
    // SUPER_ADMIN only (D03-15, 2026-10-22): edited only on a SUPER_ADMIN-only
    // page; CONFIG_UPDATE let ADMIN save it by calling the API directly.
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Config'],
      summary: 'Update audit text templates',
      description: 'Save custom audit text templates. Pass an object mapping action keys to template strings.',
      body: { type: 'object', additionalProperties: true },
      response: {
        200: {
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
    // 2026-09-03: gated. This write was CONFIG_UPDATE-only and took no
    // signature at all. enforceReauthAlways, not enforceReauth: the action is
    // newly registered, so it is absent from system_config['action-reauth'] and
    // the config-driven check would gate nobody — the "toggle that does
    // nothing" shape. This decides how every 21 CFR §11 audit row is rendered to an inspector.
    // WAPT-36 (DECISIONS #96): the save's own check runs BEFORE the signature (D03-09): a refused save costs no password
    // and writes no REAUTH row. The save runs the same check again.
    configService.validateAuditTemplates(req.body, auditTemplatesSchema);
    const { ok } = await enforceReauthAlways('UPDATE_AUDIT_TEMPLATES', req, reply);
    if (!ok) return;

    const ctx = buildContext(req);
    const data = await configService.updateAuditTemplates(req.body, auditTemplatesSchema, ctx);
    return { success: true, data };
  });

  app.get('/audit-templates/current', {
    schema: {
      tags: ['Config'],
      summary: 'Get effective audit text templates',
      description: 'Retrieve the effective audit text templates (saved merged with defaults). Available to all authenticated users for rendering audit trail descriptions.',
      response: { 200: { type: 'object', additionalProperties: true } },
    },
  }, async () => {
    return configService.getAuditTemplates();
  });
}
