import { type FastifyInstance } from 'fastify';
import { ldapService } from './ldap.service.js';
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { maskSecrets } from '../../lib/mask-secrets.js';
import { enforceReauthAlways } from '../../lib/reauth-check.js';
import { LDAP_CONFIG_BODY_SCHEMA, assertLdapRolesUsable } from './ldap-config-input.js';

// Audit allowlist — see lib/mask-secrets.ts. This was `{ ...body,
// bindPassword: '********' }`: a denylist that happens to be complete only
// because bindPassword is currently the shape's single secret. The PUT body is
// `additionalProperties: true`, so it would leak any secret field added later.
// `roleMappings` is safe and worth keeping legible — it is the privilege-
// granting part of this config, so an inspector needs to see what changed.
const LDAP_AUDIT_SAFE_KEYS = [
  'enabled', 'serverUrl', 'bindDN', 'searchBase', 'searchFilter',
  'usernameAttribute', 'emailAttribute', 'fullNameAttribute',
  'departmentAttribute', 'groupAttribute', 'tlsRejectUnauthorized', 'startTls',
  'connectionTimeout', 'roleMappings', 'ldapGroup', 'role',
  'defaultRole', 'defaultOrganizationId', 'syncAttributes',
];

export default async function ldapRoutes(app: FastifyInstance) {
  // GET /api/ldap/config
  app.get('/config', {
    // SUPER_ADMIN only, read and write (D03-15, 2026-10-22): the group -> role
    // mapping lets whoever edits it map their own directory group into any role.
    preHandler: [app.requireSuperAdmin()],
    schema: { tags: ['LDAP'], summary: 'Get LDAP configuration' },
  }, async () => {
    const config = await ldapService.getConfig();
    return { ...config, bindPassword: config.bindPassword ? '********' : '' };
  });

  // PUT /api/ldap/config
  app.put('/config', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['LDAP'],
      summary: 'Update LDAP configuration',
      // AUTH-13 (2026-12-15): the settings only; any other key is dropped, never stored.
      body: LDAP_CONFIG_BODY_SCHEMA,
    },
  }, async (req, reply) => {
    // AUTH-13: every role the save names must be an active role, not Super Admin. Before the signature (D03-09).
    await assertLdapRolesUsable(req.body as Record<string, unknown>);
    // Audit 2026-05-04 fix #5 (web-routes review H2): LDAP bind credentials
    // and base-DN are the source-of-trust for every login flow. Tampering
    // with them can redirect every login to an attacker-controlled
    // directory.
    // OD-01 (2026-10-22): the group -> role mapping is a role rule — always signed.
    const { ok } = await enforceReauthAlways('UPDATE_LDAP_CONFIG', req, reply);
    if (!ok) return;
    const body = req.body as Record<string, any>;
    // Audit 2026-09-24: beforeValue was never written for this security-critical config.
    const before = await ldapService.getConfig();
    // The save and its audit row commit together or not at all (2026-12-03).
    // saveConfig only writes the stored row: no directory connection in this tx.
    await prisma.$transaction(async (tx) => {
      await ldapService.saveConfig(body, req.user.username, tx);

      await auditLog({
        userId: req.user.username,
        userRole: req.user.role,
        action: 'LDAP_CONFIG_UPDATED',
        targetType: 'system_config',
        targetId: 'ldap',
        beforeValue: maskSecrets(before as unknown as Record<string, unknown>, LDAP_AUDIT_SAFE_KEYS),
        afterValue: maskSecrets(body, LDAP_AUDIT_SAFE_KEYS),
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        sessionId: req.user.sessionId,
      }, tx);
    });

    return { success: true, message: 'LDAP configuration updated' };
  });

  // POST /api/ldap/test-connection
  app.post('/test-connection', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['LDAP'],
      summary: 'Test LDAP connection',
      body: { type: 'object', additionalProperties: true },
    },
  }, async (req) => {
    const body = req.body as Record<string, any>;
    const hasConfig = body && Object.keys(body).length > 0;
    return ldapService.testConnection(hasConfig ? body : undefined);
  });

  // GET /api/ldap/status
  app.get('/status', {
    preHandler: [app.requireSuperAdmin()],
    schema: { tags: ['LDAP'], summary: 'Get LDAP status' },
  }, async () => {
    const config = await ldapService.getConfig();
    return { enabled: config.enabled, serverUrl: config.serverUrl || null };
  });
}
