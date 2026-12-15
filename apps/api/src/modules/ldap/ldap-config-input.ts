/**
 * The directory (LDAP) settings a save may carry (AUTH-13, security audit 2026-12-10, fixed 2026-12-15).
 *
 * The body schema was `additionalProperties: true`, so any key reached the stored settings, and a group -> role
 * mapping (or the default role) could name a role that does not exist or is switched off; the user it provisioned
 * then had no permissions at all. Now:
 *   - the schema lists the settings (Fastify drops any other key rather than store it),
 *   - every role a save names must be an ACTIVE role, checked before the signature (D03-09),
 *   - Super Admin is refused: the directory never gives it (`mapGroupsToRole` skips it), so such a mapping only
 *     looked as if it worked.
 */
import { AppError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

const text = (max: number) => ({ type: 'string', maxLength: max });

export const LDAP_CONFIG_BODY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean' },
    serverUrl: text(500),
    bindDN: text(1000),
    bindPassword: text(500),
    searchBase: text(1000),
    searchFilter: text(1000),
    usernameAttribute: text(200),
    emailAttribute: text(200),
    fullNameAttribute: text(200),
    departmentAttribute: text(200),
    groupAttribute: text(200),
    tlsRejectUnauthorized: { type: 'boolean' },
    startTls: { type: 'boolean' },
    connectionTimeout: { type: 'number' },
    roleMappings: {
      type: 'array',
      maxItems: 500,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ldapGroup', 'role'],
        properties: { ldapGroup: text(1000), role: text(100) },
      },
    },
    defaultRole: text(100),
    defaultOrganizationId: { type: ['string', 'null'] },
    syncAttributes: { type: 'boolean' },
    _currentPassword: { type: 'string' },
  },
} as const;

/** Refuses (400) a save that names a role the directory cannot give. Reads nothing when no role is named. */
export async function assertLdapRolesUsable(body: { defaultRole?: unknown; roleMappings?: unknown }): Promise<void> {
  const named: Array<{ role: string; where: string }> = [];
  if (typeof body.defaultRole === 'string') named.push({ role: body.defaultRole, where: 'Default role' });
  if (Array.isArray(body.roleMappings)) {
    body.roleMappings.forEach((m: { ldapGroup?: string; role?: string }, i: number) => {
      named.push({ role: String(m?.role ?? ''), where: `Mapping ${i + 1}${m?.ldapGroup ? ` (${m.ldapGroup})` : ''}` });
    });
  }
  if (named.length === 0) return;
  const sa = named.find((n) => n.role === 'SUPER_ADMIN');
  if (sa) {
    throw new AppError(400, 'LDAP_ROLE_NOT_ALLOWED', `${sa.where}: a directory group cannot give the Super Admin role. Choose another role.`);
  }
  const active = new Set((await prisma.role.findMany({ where: { isActive: true }, select: { name: true } })).map((r) => r.name));
  const unknown = named.find((n) => !active.has(n.role));
  if (unknown) {
    throw new AppError(400, 'UNKNOWN_ROLE', `${unknown.where}: role "${unknown.role}" does not exist or is not active. Choose an active role.`);
  }
}
