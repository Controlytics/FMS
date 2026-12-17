import { type FastifyInstance } from 'fastify';
import { enforceReauthAlways } from '../../../lib/reauth-check.js';
import { buildContext } from '../../../lib/build-context.js';
import { configService } from '../config.service.js';
import { requireChangeReason, changeReasonSchemaProp } from '../../../lib/change-reason.js';
import { AppError } from '../../../lib/errors.js';

export async function rolesConfigRoutes(app: FastifyInstance) {
  app.get('/roles', {
    // AZ-08 (2026-12-10): read on the page that edits it, Config -> Roles & Access (/config/roles), whose route
    // guard and saves are ROLE_MANAGE. Was CONFIG_READ, which let any config reader see it.
    preHandler: [app.requirePermission('ROLE_MANAGE')],
    schema: {
      tags: ['Config'],
      summary: 'List all role configurations',
      description: 'Retrieve configuration (sidebar items, home widgets, permissions) for all roles.',
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              role: { type: 'string' },
              sidebarItems: { type: 'array', items: { type: 'string' } },
              homeWidgets: { type: 'array', items: { type: 'string' } },
              permissions: { type: 'object', additionalProperties: true },
            },
          },
        },
      },
    },
  }, async () => {
    return configService.listRoleConfigs();
  });

  app.get('/roles/:role', {
    // AZ-08 (2026-12-10): read on the page that edits it, Config -> Roles & Access (/config/roles), whose route
    // guard and saves are ROLE_MANAGE. Was CONFIG_READ, which let any config reader see it.
    preHandler: [app.requirePermission('ROLE_MANAGE')],
    schema: {
      tags: ['Config'],
      summary: 'Get role configuration',
      description: 'Retrieve configuration for a specific role. Returns defaults if not yet configured.',
      params: {
        type: 'object',
        required: ['role'],
        properties: { role: { type: 'string', description: 'Role name (e.g. SUPER_ADMIN, ADMIN, OPERATOR)' } },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            role: { type: 'string' },
            sidebarItems: { type: 'array', items: { type: 'string' } },
            homeWidgets: { type: 'array', items: { type: 'string' } },
            permissions: { type: 'object', additionalProperties: true },
          },
        },
      },
    },
  }, async (req) => {
    const { role } = req.params as { role: string };
    return configService.getRoleConfig(role);
  });

  app.put('/roles/:role', {
    preHandler: [app.requirePermission('ROLE_MANAGE')], // M6 (2026-06-30): editing role/user permission+sidebar config is role admin, not generic config
    schema: {
      tags: ['Config'],
      summary: 'Update role configuration',
      description: 'Update sidebar items, home widgets, and permissions for a specific role. Requires ROLE_MANAGE permission.',
      params: {
        type: 'object',
        required: ['role'],
        properties: { role: { type: 'string', description: 'Role name to update' } },
      },
      body: {
        type: 'object',
        properties: {
          sidebarItems: { type: 'array', items: { type: 'string' } },
          homeWidgets: { type: 'array', items: { type: 'string' } },
          permissions: { type: 'object', additionalProperties: { type: 'boolean' } },
          ...changeReasonSchemaProp,
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: { type: 'object', additionalProperties: true },
          },
        },
      },
    },
  }, async (req, reply) => {
    // P4-10 (2026-10-21): a permission change needs a reason - checked BEFORE the
    // re-auth so a refused save does not leave a signature row for nothing.
    // 2026-12-01 (tasks/REMARKS-MANDATORY-PLAN.md): EVERY save needs one — a
    // home-widget-only save included, not only permission / sidebar saves.
    const reason = requireChangeReason(req.body);
    const { role } = req.params as { role: string };
    const { sidebarItems, homeWidgets, permissions } = req.body as {
      sidebarItems?: string[];
      homeWidgets?: string[];
      permissions?: Record<string, boolean>;
    };
    const ctx = buildContext(req);
    // WAPT-36 (DECISIONS #96): the save's own check runs BEFORE the signature (D03-09): a refused save costs no password
    // and writes no REAUTH row. The save runs the same check again.
    await configService.prepareRoleConfig(role, { sidebarItems, homeWidgets, permissions }, ctx);
    const { ok } = await enforceReauthAlways('UPDATE_ROLE_CONFIG', req, reply);
    if (!ok) return;

    const config = await configService.updateRoleConfig(role, { sidebarItems, homeWidgets, permissions }, ctx, reason);
    return { success: true, data: config };
  });

  // User-specific overrides
  app.get('/users/:userId', {
    // AZ-08 (2026-12-10): read on the page that edits it, Config -> Roles & Access (/config/roles), whose route
    // guard and saves are ROLE_MANAGE. Was CONFIG_READ, which let any config reader see it.
    preHandler: [app.requirePermission('ROLE_MANAGE')],
    schema: {
      tags: ['Config'],
      summary: 'Get user-specific configuration',
      description: 'Retrieve sidebar items, home widgets, and permissions configured for a specific user.',
      params: {
        type: 'object',
        required: ['userId'],
        properties: { userId: { type: 'string', format: 'uuid', description: 'User ID' } },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            userId: { type: 'string' },
            sidebarItems: { type: 'array', items: { type: 'string' } },
            homeWidgets: { type: 'array', items: { type: 'string' } },
            permissions: { type: 'object', additionalProperties: true },
          },
        },
      },
    },
  }, async (req) => {
    const { userId } = req.params as { userId: string };
    // AZ-08: a hidden account is 404 (the user list's rule), a higher-ranked one 403.
    await configService.assertMayConfigureUser(buildContext(req), userId);
    return configService.getUserConfig(userId);
  });

  app.put('/users/:userId', {
    preHandler: [app.requirePermission('ROLE_MANAGE')], // M6 (2026-06-30): editing role/user permission+sidebar config is role admin, not generic config
    schema: {
      tags: ['Config'],
      summary: 'Update user-specific configuration',
      description: 'Update sidebar items and home widgets for a specific user (overrides the role\'s menu). Privileges are set per ROLE only: a body carrying `permissions` is 400 PER_USER_PERMISSIONS_NOT_SUPPORTED (WAPT-35, DECISIONS #95; they were stored and never enforced).',
      params: {
        type: 'object',
        required: ['userId'],
        properties: { userId: { type: 'string', format: 'uuid', description: 'User ID' } },
      },
      body: {
        type: 'object',
        properties: {
          sidebarItems: { type: 'array', items: { type: 'string' } },
          homeWidgets: { type: 'array', items: { type: 'string' } },
          permissions: { type: 'object', additionalProperties: { type: 'boolean' } },
          ...changeReasonSchemaProp,
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: { type: 'object', additionalProperties: true },
          },
        },
      },
    },
  }, async (req, reply) => {
    // WAPT-35 (operator 2026-12-17, DECISIONS #95): a per-user privilege override was stored and never enforced (not by
    // the API, not by the web's buttons; no page ever sent one). Refused, before the reason and the signature, so
    // nothing that looks like a revoked privilege can be stored. `permissions` stays in the schema only so the caller
    // gets this answer instead of having the field silently dropped.
    if ((req.body as { permissions?: unknown } | undefined)?.permissions !== undefined) {
      throw new AppError(400, 'PER_USER_PERMISSIONS_NOT_SUPPORTED',
        "Privileges are set per role, not per user. Change the user's role, or that role's privileges.");
    }
    // 2026-12-01: every save of a user's overrides needs a reason (it was asked
    // only when permissions changed) — a sidebar save and "Reset to role
    // default" (an empty sidebar list) included. Checked before the signature.
    const reason = requireChangeReason(req.body);
    // AZ-08 (2026-12-10): whose overrides the caller may save, BEFORE the signature (D03-09).
    await configService.assertMayConfigureUser(buildContext(req), (req.params as { userId: string }).userId, { mustExist: true });
    // OD-01 (2026-10-22): per-user permission overrides are permission changes —
    // always signed, for every caller incl. SUPER_ADMIN.
    const { ok } = await enforceReauthAlways('UPDATE_USER_CONFIG', req, reply);
    if (!ok) return;
    const { userId } = req.params as { userId: string };
    const { sidebarItems, homeWidgets } = req.body as {
      sidebarItems?: string[];
      homeWidgets?: string[];
    };
    const ctx = buildContext(req);
    const config = await configService.updateUserConfig(userId, { sidebarItems, homeWidgets }, ctx, reason);
    return { success: true, data: config };
  });

  app.get('/my-config', {
    schema: {
      tags: ['Config'],
      summary: 'Get current user effective configuration',
      description: 'Retrieve the effective configuration for the authenticated user. Checks user-specific config first, then falls back to role config.',
      response: {
        200: {
          type: 'object',
          properties: {
            sidebarItems: { type: 'array', items: { type: 'string' } },
            homeWidgets: { type: 'array', items: { type: 'string' } },
            permissions: { type: 'object', additionalProperties: true },
          },
        },
      },
    },
  }, async (req) => {
    return configService.getMyConfig(req.user.username);
  });
}
