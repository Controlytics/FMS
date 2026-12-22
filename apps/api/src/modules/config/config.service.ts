import type { RequestContext } from '../../types/context.js';
import { auditLog } from '../../lib/audit.js';
import { NotFoundError, ValidationError } from '../../lib/errors.js';
import { configRepository } from './config.repository.js';
import { getActionReauthConfig, getEditableActionReauthConfig, invalidateReauthCache, isReauthRequired } from '../../lib/reauth-check.js';
import { getDefaultTemplates, FEATURE_TO_PERMISSION_MAP, FEATURE_PRIVILEGES, SIDEBAR_PRIVILEGE_MAP, REAUTH_ACTIONS } from '@digilog/shared';

const KNOWN_REAUTH_ACTIONS: ReadonlySet<string> = new Set(Object.keys(REAUTH_ACTIONS));
import { validateUserId } from '../../lib/user-id-validator.js';
import { prisma } from '../../lib/prisma.js';
import { invalidateRolePermsCache } from '../../plugins/rbac.js';
import { assertRoleWithinCallerPrivilege } from '../roles/role.service.js';
import { assertCanManageTarget, hiddenAccountRoles } from '../users/user.service.js';
import { invalidatePasswordPolicyCache } from '../../plugins/auth.js';
import { invalidateSessionLengthCache } from '../../lib/session-length.js';
import { recordExpiryClockOnPolicySave } from '../../lib/password-expiry-clock.js';
import { sanitizeAuditValue } from '../../lib/audit-diff.js';
import { configRegistry } from '../../lib/config-registry.js';
import { getLogger } from '../../lib/logger.js';
import { requireChangeReason } from '../../lib/change-reason.js';

const configLog = getLogger('config', 'application');

/** Drop top-level keys named in `secretKeys` from a config value (for audit snapshots). */
export function redactConfigSecrets(value: any, secretKeys: Set<string>): any {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (!secretKeys.has(k)) out[k] = v;
  return out;
}

/**
 * Reverse-map a role's permission constants to feature privilege booleans.
 * Used to populate the Role Privileges page when role_configs has no data.
 */
function reverseMapPermissions(rolePermissions: string[]): Record<string, boolean> {
  const featurePerms: Record<string, boolean> = {};
  for (const feature of FEATURE_PRIVILEGES) {
    const requiredPerms = FEATURE_TO_PERMISSION_MAP[feature.id];
    if (requiredPerms) {
      // Feature is enabled if ANY of its mapped permissions exist in the role
      featurePerms[feature.id] = requiredPerms.some(p => rolePermissions.includes(p));
    }
  }
  return featurePerms;
}

/**
 * The PRIMARY (first-listed) permission(s) for a sidebar item — the minimal
 * grant that makes the item visible in the sidebar AND its page usable at a
 * baseline level. Backs the "link sidebar ↔ permissions" behaviour (2026-06-15):
 * enabling a menu for a role auto-grants this so the admin no longer has to
 * separately hand-grant the matching feature permission in the Permissions tab.
 * Returns [] for items with no privilege requirement (e.g. dashboard,
 * system-health) — those are always visible regardless of permissions.
 */
function primaryPermsForSidebarItem(sidebarId: string): string[] {
  // 2026-06-30: admin-requests has NO view-only/primary perm — its only perms are the ACTION
  // perms (ADMIN_REQUEST_APPROVE / ADMIN_REQUEST_REJECT). Auto-granting an action perm on
  // menu-enable would make it un-revokable (the "unselect doesn't take effect" bug). So
  // admin-requests opts OUT of sidebar auto-grant; APPROVE/REJECT are granted explicitly per role.
  if (sidebarId === 'admin-requests') return [];
  const section = SIDEBAR_PRIVILEGE_MAP.find(s => s.sidebarId === sidebarId);
  if (!section || section.privilegeIds.length === 0) return [];
  return FEATURE_TO_PERMISSION_MAP[section.privilegeIds[0]] ?? [];
}

/**
 * A copy of a save's body without `_currentPassword`, the signature's transport field. A check that runs BEFORE the
 * re-auth gate (WAPT-36) still sees it in the body; the gate deletes it from the body itself. Only that one key: any
 * other key is judged by the schema exactly as before.
 */
function withoutReauthPassword(data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('_currentPassword' in (data as object))) return data;
  const { _currentPassword: _ignored, ...rest } = data as Record<string, unknown>;
  return rest;
}

export const configService = {
  async getConfig(key: string, schema: any, def?: { defaults?: any }) {
    const config = await configRepository.getSystemConfig(key);
    const parsed = schema.safeParse(config?.configValue ?? {});
    if (!parsed.success) {
      configLog.warn({ configKey: key }, `Validation failed for config '${key}' - falling back to schema defaults`);
      // #low-batch: a corrupt stored value (bad manual edit / older restore /
      // schema tightening) must fall back to the SCHEMA's own defaults, not `{}`.
      // `def` is never actually passed by any caller, so the old `?? {}` meant a
      // bad `password-policy` returned {} → minLength/requireUppercase undefined
      // → password rules silently disabled (fail-OPEN). Re-parse {} to fill the
      // schema's `.default()`s (mirrors getNextUserId below).
      if (def?.defaults) return def.defaults;
      const fallback = schema.safeParse({});
      return fallback.success ? fallback.data : {};
    }
    return parsed.data;
  },

  /**
   * WAPT-36 (DECISIONS #96): the ONE check of a generic config save. The route calls it BEFORE the signature (D03-09)
   * and `updateConfig` runs it again. Reads `data` without changing it (the gate still takes `_currentPassword`).
   */
  async validateConfigUpdate(key: string, data: any, schema: any) {
    // Security fix 2026-05-25: strip the reauth password and any other
    // underscore-prefixed transport fields before validating + persisting.
    // api-client.withReauth() injects `_currentPassword` into the body so
    // the server-side enforceReauth() can verify it. Pre-fix that field
    // survived the schema parse (configs use additionalProperties: true)
    // and got persisted into system_config.config_value as plaintext — a
    // /api/config/cleaning-profile-assignment GET as any CONFIG_READ user
    // would then echo the SUPER_ADMIN's password back. Found in the
    // 5/25 cleaning-profile-assignment update audit.
    const sanitized: Record<string, any> = {};
    if (data && typeof data === 'object') {
      for (const k of Object.keys(data)) {
        if (k.startsWith('_')) continue; // transport-only field
        sanitized[k] = (data as any)[k];
      }
    }
    // Merge incoming fields over the EXISTING config before validating, so a
    // PARTIAL save (a config tab sending only its own fields) preserves the
    // rest. Without this, the Zod schema fills every unsent field with its
    // DEFAULT — e.g. a `{companyName}` branding save would reset logo/theme.
    // Only merge when both sides are plain objects; array-shaped configs are
    // full replacements.
    const existing = await configRepository.getSystemConfig(key);
    const beforeValue = existing?.configValue;
    const isPlainObject = (v: any): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
    const toValidate = isPlainObject(beforeValue) && isPlainObject(sanitized)
      ? { ...beforeValue, ...sanitized }
      : sanitized;
    const parsed = schema.safeParse(toValidate);
    if (!parsed.success) throw new ValidationError('VALIDATION_ERROR', parsed.error.flatten());
    return { value: parsed.data, beforeValue };
  },

  async updateConfig(key: string, data: any, schema: any, configType: string, requiresReauth: boolean, ctx: RequestContext) {
    const { value, beforeValue } = await configService.validateConfigUpdate(key, data, schema);
    const parsed = { data: value };

    const secretKeys = new Set(
      (configRegistry.get(key)?.settings ?? [])
        .filter((s) => s.type === 'secret')
        .map((s) => s.key),
    );
    const auditBefore = sanitizeAuditValue(redactConfigSecrets(beforeValue, secretKeys));
    const auditAfter = sanitizeAuditValue(redactConfigSecrets(parsed.data, secretKeys));

    // The change and its audit row commit together or not at all (2026-12-03).
    try {
      await prisma.$transaction(async (tx) => {
        // DECISIONS #109: only a LOWERED expiry period restarts every user's count. Decided under the
        // policy row's lock, against the value in force, BEFORE the row is written.
        if (key === 'password-policy') await recordExpiryClockOnPolicySave(tx, parsed.data, ctx.userId);
        await configRepository.upsertSystemConfig(key, parsed.data, configType, requiresReauth, ctx.userId, tx);
        await auditLog({
          userId: ctx.userId, userRole: ctx.userRole, action: 'CONFIG_CHANGED',
          targetType: 'config', targetId: key,
          beforeValue: auditBefore as any, afterValue: auditAfter,
          signatureMeaning: `System configuration modified: ${key}`,
          ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
        }, tx);
      });
    } finally {
      // Bust the auth-plugin's policy cache so new passwordExpiryDays takes
      // effect on the next request instead of after up to 60s of TTL lag.
      // Once the transaction has settled: dropped before the commit, a request
      // in between would re-cache the old policy. (On a failure nothing was
      // written, so re-reading costs one query and changes nothing.)
      if (key === 'password-policy') invalidatePasswordPolicyCache();
      // SEC-20: a new session length applies to the very next request (sign-in already read it fresh).
      if (key === 'session') invalidateSessionLengthCache();
    }

    return parsed.data;
  },

  // Role Configuration
  async listRoleConfigs() {
    return configRepository.findAllRoleConfigs();
  },

  async getRoleConfig(role: string) {
    const config = await configRepository.findRoleConfig(role);
    const permissions = (config?.permissions as Record<string, boolean>) ?? {};

    // If role_configs has no feature privileges, reverse-map from roles.permissions
    const hasFeaturePerms = Object.keys(permissions).length > 0;
    if (!hasFeaturePerms) {
      const roleRecord = await prisma.role.findUnique({ where: { name: role }, select: { permissions: true } });
      const rolePerms = (roleRecord?.permissions as string[]) ?? [];
      if (rolePerms.length > 0) {
        const mapped = reverseMapPermissions(rolePerms);
        return {
          role,
          sidebarItems: (config?.sidebarItems as string[]) ?? [],
          homeWidgets: (config?.homeWidgets as string[]) ?? [],
          permissions: mapped,
        };
      }
    }

    return config ?? { role, sidebarItems: [], homeWidgets: [], permissions: {} };
  },

  /**
   * WAPT-36 (DECISIONS #96): every check of a role config save (the role exists, the caller may change it, the caller
   * holds every permission the save would grant) and the permission set it would write. The route calls it BEFORE the
   * signature (D03-09); `updateRoleConfig` runs it again, so the role cannot change in between unnoticed.
   */
  async prepareRoleConfig(role: string, data: { sidebarItems?: string[]; homeWidgets?: string[]; permissions?: Record<string, boolean> }, ctx: RequestContext) {
    // Audit 2026-09-24 (F3): this path rewrites `roles.permissions` from the
    // feature toggles and had NONE of the guards `roleService.update` has —
    // no existence check, no own-role check, no hierarchy check, no
    // "cannot grant what you do not hold". A ROLE_MANAGE holder could grant
    // its own role BACKUP_RESTORE / USER_DELETE / ROLE_MANAGE, or rewrite
    // SUPER_ADMIN's row. Same guard as PUT /api/roles/:name, applied to the
    // EXPANDED permission set (computed below) before anything is written.
    const targetRole = await prisma.role.findFirst({ where: { name: role }, select: { name: true, hierarchyLevel: true, permissions: true } });
    if (!targetRole) throw new NotFoundError('Role not found');
    await assertRoleWithinCallerPrivilege(ctx, {}, {
      name: targetRole.name,
      hierarchyLevel: targetRole.hierarchyLevel,
      permissions: (targetRole.permissions as string[]) ?? [],
    });

    const existing = await configRepository.findRoleConfig(role);

    // D-CFG-1 (2026-10-22): the expanded permission set is computed and checked
    // BEFORE anything is written. The role_configs upsert used to run first, so a
    // save refused by the privilege check below (403) had already stored the
    // toggles as granted, with no audit row — the Permissions tab then showed a
    // grant the role does not hold. Every write now happens after every check.
    let permissionsArray: string[] | null = null;

    // Sync feature privileges + sidebar selections to the role's permissions
    // array. Runs whenever EITHER tab saves so the two stay linked (2026-06-15,
    // user request): enabling a sidebar item for a role now also grants that
    // item's PRIMARY permission, so the menu actually appears without separately
    // hand-granting the matching feature permission. Two sources feed the rebuild:
    //   (1) Feature-privilege toggles (Permissions tab) — granular.
    //   (2) Enabled sidebar items (Sidebar tab) — each grants its primary perm.
    // Permissions NOT covered by any feature toggle are preserved (manual grants).
    if (data.permissions || data.sidebarItems) {
      const allMappedPerms = new Set<string>();
      for (const perms of Object.values(FEATURE_TO_PERMISSION_MAP)) {
        for (const p of perms) allMappedPerms.add(p);
      }

      const currentRole = await prisma.role.findFirst({ where: { name: role }, select: { permissions: true } });
      const currentPerms = (currentRole?.permissions as string[]) || [];

      // Primary permissions implied by the role's effective sidebar selection
      // (the just-saved list, or the existing one on a permissions-only save).
      const effectiveSidebar = (data.sidebarItems ?? (existing?.sidebarItems as string[] | undefined) ?? []);
      const sidebarPerms = effectiveSidebar.flatMap(primaryPermsForSidebarItem);

      let permissionSet: Set<string>;
      if (data.permissions) {
        // Permissions tab save → full rebuild from the toggle map, preserving
        // non-feature perms, then re-add sidebar-implied perms so a permissions
        // save can't strip access the Sidebar tab granted.
        permissionSet = new Set<string>(currentPerms.filter(p => !allMappedPerms.has(p)));
        for (const [featureId, enabled] of Object.entries(data.permissions)) {
          if (enabled && FEATURE_TO_PERMISSION_MAP[featureId]) {
            for (const perm of FEATURE_TO_PERMISSION_MAP[featureId]) permissionSet.add(perm);
          }
        }
      } else {
        // Sidebar-only save → additive. Keep every current permission and just
        // grant the primary perms for the enabled items. (Disabling a menu hides
        // it via the sidebar allow-list; it does NOT revoke the permission, so a
        // sidebar edit can never silently strip access granted elsewhere.)
        permissionSet = new Set<string>(currentPerms);
      }
      for (const perm of sidebarPerms) permissionSet.add(perm);

      permissionsArray = Array.from(permissionSet);
      // F3 (cont.): the guard above checked the caller may touch this role at
      // all; this one checks every permission the expansion is about to grant.
      await assertRoleWithinCallerPrivilege(ctx, { permissions: permissionsArray }, {
        name: targetRole.name,
        hierarchyLevel: targetRole.hierarchyLevel,
        permissions: (targetRole.permissions as string[]) ?? [],
      });
    }
    return { existing, permissionsArray };
  },

  async updateRoleConfig(role: string, data: { sidebarItems?: string[]; homeWidgets?: string[]; permissions?: Record<string, boolean> }, ctx: RequestContext, reasonIn: string) {
    // 2026-12-01: every save carries a reason (route checks it before the
    // signature; checked again here for any other caller).
    const reason = requireChangeReason({ reason: reasonIn });
    const { existing, permissionsArray } = await configService.prepareRoleConfig(role, data, ctx);
    const beforeValue = existing ? { sidebarItems: existing.sidebarItems, homeWidgets: existing.homeWidgets, permissions: existing.permissions } : null;

    // 2026-12-03: every write below (role_configs, roles.permissions, the QNN
    // visible-roles row) and the audit row commit together or not at all.
    let config: Awaited<ReturnType<typeof configRepository.upsertRoleConfig>>;
    try {
      config = await prisma.$transaction(async (tx) => {
        const saved = await configRepository.upsertRoleConfig(role, data, existing, ctx.userId, tx);

        if (permissionsArray) {
          await tx.role.updateMany({
            where: { name: role },
            data: { permissions: permissionsArray },
          });
        }

        // Link the Quality Notifications (QNN) report. Unlike the other reports it
        // has NO feature permission — visibility is governed by its own config
        // `qnn-notifications.visibleRoles`, which ALSO gates the backend QNN data
        // route (canSeeQnn). So granting a permission can't reveal it; the role must
        // be in that list. When a Sidebar save enables the QNN report for a role,
        // add the role to visibleRoles so the report (and its data) are reachable —
        // matching the sidebar↔permission link for every other report. Additive:
        // disabling the menu hides it via the allow-list but does not remove the
        // role here (mirrors the no-revoke permission behaviour above).
        if (data.sidebarItems !== undefined && role !== 'SUPER_ADMIN') {
          const effectiveSidebar = data.sidebarItems ?? [];
          if (effectiveSidebar.includes('quality-notifications')) {
            const row = await configRepository.getSystemConfig('qnn-notifications', tx);
            const val = (row?.configValue as Record<string, unknown> | null) ?? {};
            const roles = Array.isArray(val.visibleRoles) ? (val.visibleRoles as string[]) : ['ADMIN'];
            if (!roles.includes(role)) {
              await configRepository.upsertSystemConfig(
                'qnn-notifications',
                { ...val, visibleRoles: [...roles, role] },
                (row?.configType as string) ?? 'notification',
                row?.requiresReauth ?? false,
                ctx.userId,
                tx,
              );
            }
          }
        }

        await auditLog({
          userId: ctx.userId, userRole: ctx.userRole, action: 'CONFIG_CHANGED',
          targetType: 'role_config', targetId: role,
          beforeValue: beforeValue as any,
          afterValue: { sidebarItems: saved.sidebarItems, homeWidgets: saved.homeWidgets, permissions: saved.permissions },
          reason,
          signatureMeaning: `Role configuration updated for ${role}`,
          ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
        }, tx);
        return saved;
      });
    } finally {
      // Audit 2026-05-04 fix (api-supporting M11): rbac plugin caches role
      // permissions for 5s; invalidate so the new config takes effect on the
      // very next request rather than waiting up to 5s. Once the transaction has
      // settled (2026-12-03): dropped before the commit, a request in between
      // would re-cache the old permissions for the whole TTL.
      if (permissionsArray) invalidateRolePermsCache(role);
    }

    return config;
  },

  // User Configuration
  /**
   * Whose per-user overrides a caller may read or save (AZ-08, security audit 2026-12-10). A Super Admin: anyone.
   * Anyone else: an account the user list hides from them is 404 (as GET /api/users/:id answers), and an account
   * whose role ranks above theirs is 403 (the account-management rule). An unknown id is 404 with `mustExist`
   * (the save), and passes without it (the read answers defaults, as before).
   */
  async assertMayConfigureUser(ctx: Pick<RequestContext, 'userRole'>, userId: string, opts: { mustExist?: boolean } = {}) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (!user) {
      if (opts.mustExist) throw new NotFoundError('User not found');
      return;
    }
    if (ctx.userRole === 'SUPER_ADMIN') return;
    if (hiddenAccountRoles(ctx.userRole).includes(user.role)) throw new NotFoundError('User not found');
    await assertCanManageTarget(ctx.userRole, user.role);
  },

  async getUserConfig(userId: string) {
    const config = await configRepository.findUserConfig(userId);
    return config ?? { userId, sidebarItems: [], homeWidgets: [], permissions: {} };
  },

  // WAPT-35 (DECISIONS #95): menu items and home widgets only. A per-user privilege override was never enforced, so
  // it can no longer be written (a row stored before keeps it, inert: no check and no page reads it).
  async updateUserConfig(userId: string, data: { sidebarItems?: string[]; homeWidgets?: string[] }, ctx: RequestContext, reasonIn: string) {
    // 2026-12-01: every save carries a reason (see updateRoleConfig).
    const reason = requireChangeReason({ reason: reasonIn });
    // D-CFG-2 (2026-10-22): user_configs.user_id has no foreign key, so a save
    // for an id that is no user stored an orphan row and audited a phantom
    // target. Same 404 as the role path's unknown-role check above.
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundError('User not found');
    await configService.assertMayConfigureUser(ctx, userId); // AZ-08: the route checked it before the signature
    const existing = await configRepository.findUserConfig(userId);
    const beforeValue = existing ? { sidebarItems: existing.sidebarItems, homeWidgets: existing.homeWidgets, permissions: existing.permissions } : null;

    // The change and its audit row commit together or not at all (2026-12-03).
    return prisma.$transaction(async (tx) => {
      const config = await configRepository.upsertUserConfig(userId, { sidebarItems: data.sidebarItems, homeWidgets: data.homeWidgets }, existing, ctx.userId, tx);

      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'CONFIG_CHANGED',
        targetType: 'user_config', targetId: userId,
        beforeValue: beforeValue as any,
        afterValue: { sidebarItems: config.sidebarItems, homeWidgets: config.homeWidgets, permissions: config.permissions },
        reason,
        signatureMeaning: `User-specific configuration updated for ${userId}`,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);

      return config;
    });
  },

  async getMyConfig(username: string) {
    const user = await configRepository.findUserByUsername(username);
    if (!user) return { sidebarItems: [], homeWidgets: [], permissions: {} };

    const userConfig = await configRepository.findUserConfig(user.id);
    if (userConfig && ((userConfig.sidebarItems as any[]).length > 0 || Object.keys(userConfig.permissions as any).length > 0)) {
      return userConfig;
    }

    const roleConfig = await configRepository.findRoleConfig(user.role);
    return roleConfig ?? { sidebarItems: [], homeWidgets: [], permissions: {} };
  },

  // Field IDs
  async listFieldIds() {
    return configRepository.findAllFieldIds();
  },

  /** WAPT-36 (DECISIONS #96): the one check of a field label save, run before the signature and again in the save. */
  async validateFieldIdUpdate(fieldId: string, displayName: string) {
    if (!displayName || displayName.trim().length === 0) throw new ValidationError('displayName is required');

    const field = await configRepository.findFieldId(fieldId);
    if (!field) throw new NotFoundError('Field ID not found');
    return field;
  },

  async updateFieldId(fieldId: string, displayName: string, ctx: RequestContext) {
    const field = await configService.validateFieldIdUpdate(fieldId, displayName);

    const beforeValue = { displayName: field.displayName };
    // The change and its audit row commit together or not at all (2026-12-03).
    await prisma.$transaction(async (tx) => {
      await configRepository.updateFieldId(fieldId, displayName, ctx.userId, tx);

      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'CONFIG_CHANGED',
        targetType: 'field_id_config', targetId: fieldId,
        beforeValue, afterValue: { displayName: displayName.trim() },
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });
  },

  // Action Reauth
  async getActionReauth() {
    return getEditableActionReauthConfig(KNOWN_REAUTH_ACTIONS);
  },

  /**
   * WAPT-36 (DECISIONS #96): the one check of an e-signature policy save, run before the signature (D03-09) and again
   * in the save. `_currentPassword` (the signature's transport field, taken by the gate) is not part of the policy.
   */
  async validateActionReauth(data: any, schema: any) {
    const parsed = schema.safeParse(withoutReauthPassword(data));
    if (!parsed.success) throw new ValidationError('VALIDATION_ERROR', parsed.error.flatten());

    // A-02 (2026-10-21): the policy decides which actions need an electronic
    // signature, so it must name real actions and real roles. A typo was stored
    // and simply never matched anything - a gate the operator believed was on.
    const unknownActions = Object.keys(parsed.data).filter((a) => !KNOWN_REAUTH_ACTIONS.has(a));
    const liveRoles = new Set((await prisma.role.findMany({ select: { name: true } })).map((r) => r.name));
    const unknownRoles = [...new Set(Object.values(parsed.data as Record<string, string[]>).flat().filter((r) => !liveRoles.has(r)))];
    if (unknownActions.length || unknownRoles.length) {
      throw new ValidationError(
        `The re-authentication policy names ${[
          unknownActions.length ? `unknown action(s): ${unknownActions.join(', ')}` : '',
          unknownRoles.length ? `unknown role(s): ${unknownRoles.join(', ')}` : '',
        ].filter(Boolean).join('; ')}.`,
        { unknownActions, unknownRoles },
      );
    }
    return parsed.data as Record<string, string[]>;
  },

  async updateActionReauth(data: any, schema: any, ctx: RequestContext) {
    const parsed = { data: await configService.validateActionReauth(data, schema) };

    const existing = await configRepository.getSystemConfig('action-reauth');
    const beforeValue = existing?.configValue;

    // The change and its audit row commit together or not at all (2026-12-03).
    try {
      await prisma.$transaction(async (tx) => {
        await configRepository.upsertSystemConfig('action-reauth', parsed.data, 'security', false, ctx.userId, tx);

        await auditLog({
          userId: ctx.userId, userRole: ctx.userRole, action: 'CONFIG_CHANGED',
          targetType: 'config', targetId: 'action-reauth',
          beforeValue: beforeValue as any, afterValue: parsed.data,
          signatureMeaning: 'Action re-authentication configuration modified',
          ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
        }, tx);
      });
    } finally {
      // Once the transaction has settled: dropped before the commit, a request
      // in between would re-cache the old policy for the cache's lifetime.
      invalidateReauthCache();
    }

    return parsed.data;
  },

  async checkReauth(action: string, role: string) {
    const needed = await isReauthRequired(action, role);
    return { action, required: needed };
  },

  async getMyActions(role: string) {
    const config = await getActionReauthConfig();
    const actions: string[] = [];
    for (const [action, roles] of Object.entries(config)) {
      if (roles.includes(role)) actions.push(action);
    }
    return { actions };
  },

  // Audit Templates
  async getAuditTemplates() {
    const defaults = getDefaultTemplates();
    const config = await configRepository.getSystemConfig('audit-templates');
    const saved = (config?.configValue ?? {}) as Record<string, string>;
    return { ...defaults, ...saved };
  },

  /** WAPT-36 (DECISIONS #96): the one check of an audit template save, run before the signature and again in the save. */
  validateAuditTemplates(data: any, schema: any) {
    const parsed = schema.safeParse(withoutReauthPassword(data));
    if (!parsed.success) throw new ValidationError('VALIDATION_ERROR', parsed.error.flatten());
    return parsed.data as Record<string, string>;
  },

  async updateAuditTemplates(data: any, schema: any, ctx: RequestContext) {
    const parsed = { data: configService.validateAuditTemplates(data, schema) };

    const existing = await configRepository.getSystemConfig('audit-templates');
    const beforeValue = existing?.configValue;

    // The change and its audit row commit together or not at all (2026-12-03).
    await prisma.$transaction(async (tx) => {
      await configRepository.upsertSystemConfig('audit-templates', parsed.data, 'display', false, ctx.userId, tx);

      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'CONFIG_CHANGED',
        targetType: 'config', targetId: 'audit-templates',
        beforeValue: beforeValue as any, afterValue: parsed.data,
        signatureMeaning: 'Audit text templates configuration modified',
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });

    return parsed.data;
  },

  // User ID
  async getNextUserId(schema: any) {
    const config = await configRepository.getSystemConfig('user-id');
    const settings = schema.safeParse(config?.configValue ?? {});
    const cfg = settings.success ? settings.data : schema.parse({});

    if (!cfg.autoGenerate) return { autoGenerate: false, nextId: null };

    // The separator only exists after a prefix (the generated id below omits it
    // without one, as the User ID page's preview does). Subtracting it anyway made
    // a prefix-less id one digit shorter than `length`, which the User ID
    // validator then refused.
    const prefix = cfg.prefix ? cfg.prefix + cfg.prefixSeparator : '';
    const width = Math.max(1, cfg.length - prefix.length);
    let maxNum = BigInt(cfg.startNumber - 1);

    // D-CFG-3: only ids of the generated shape (prefix + exactly `width` digits)
    // count, compared as exact numbers — see configRepository.getMaxUserIdNum.
    const result = await configRepository.getMaxUserIdNum(prefix, width);
    const found = result[0]?.max_num;
    if (found != null && BigInt(found) > maxNum) maxNum = BigInt(found);

    const numStr = String(maxNum + 1n).padStart(width, '0');
    const nextId = `${prefix}${numStr}`;

    return { autoGenerate: true, nextId };
  },

  async validateUserId(userId: string) {
    if (!userId) throw new ValidationError('User ID is required');
    const result = await validateUserId(userId);
    return result.valid ? { valid: true } : { valid: false, errors: result.errors };
  },

};
