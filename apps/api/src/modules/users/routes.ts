import { type FastifyInstance } from 'fastify';
import { createUserSchema, updateUserSchema, resetPasswordSchema, userQuerySchema, bulkDeleteUsersSchema, PASSWORD_LENGTH_FLOOR } from '@digilog/shared';
import { enforceReauth, enforceReauthAlways } from '../../lib/reauth-check.js';
import { buildContext } from '../../lib/build-context.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { requireRemark, remarkSchemaProp } from '../../lib/remarks.js';
import { reasonFromRequest } from '../../lib/change-reason.js';
import { userService } from './user.service.js';
import { sweepPasswordExpiryNotifications } from '../auth/password-expiry-sweep.js';

/**
 * Operator 2026-12-01 (tasks/REMARKS-MANDATORY-PLAN.md, Phase 4): every change
 * to an existing account — edit / role change, delete, bulk delete, enable,
 * disable, unlock, reset password — carries a typed reason (change reason, >= 5
 * characters after trimming). Checked BEFORE the re-auth gate (D03-09: an
 * invalid request costs no password and writes no REAUTH_* row); the service
 * checks it again and writes it to the audit row's `reason` column.
 */
const REASON_PROP = { reason: remarkSchemaProp('Why the account is being changed (at least 5 characters). Recorded on the audit row.') };
const requireUserChangeReason = (value: unknown): string => requireRemark(value, { kind: 'changeReason' });
const bodyReason = (body: unknown): unknown => (body as { reason?: unknown } | null | undefined)?.reason;

export default async function userRoutes(app: FastifyInstance) {
  // POST /api/users — Create user
  app.post('/', {
    preHandler: [app.requirePermission('USER_CREATE')],
    schema: {
      tags: ['Users'],
      summary: 'Create user',
      description: 'Create a new user. Requires SUPER_ADMIN or ADMIN role.',
      body: {
        type: 'object',
        required: ['username', 'fullName', 'role', 'password', 'confirmPassword'],
        properties: {
          username: { type: 'string', description: 'Must match User ID config' },
          fullName: { type: 'string' },
          // Email is optional; createUserSchema (Zod) enforces the format when a
          // non-empty value is supplied. No `format: 'email'` here so '' passes
          // the Fastify layer.
          email: { type: 'string' },
          department: { type: 'string', description: 'Required (operator 2026-12-01): non-blank after trimming, max 50.' },
          role: { type: 'string', description: 'Role name (dynamic, from roles management)' },
          password: { type: 'string', minLength: PASSWORD_LENGTH_FLOOR }, // the policy's minLength is the real rule
          confirmPassword: { type: 'string' },
          status: { type: 'string', enum: ['ENABLED', 'DISABLED'] },
        },
      },
      response: {
        201: {
          type: 'object',
          properties: {
            id: { type: 'string' }, username: { type: 'string' }, fullName: { type: 'string' },
            email: { type: 'string' }, department: { type: 'string', nullable: true },
            role: { type: 'string' }, status: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    // D03-09 / F-42: validate BEFORE the signature — an invalid body or User ID
    // costs no password and writes no REAUTH_* row. `_currentPassword` is not
    // part of the schema, so parsing first is safe (zod strips unknown keys).
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }
    await userService.assertCanCreate(parsed.data, buildContext(req));

    const { ok } = await enforceReauth('CREATE_USER', req, reply);
    if (!ok) return;

    const result = await userService.create(parsed.data, buildContext(req));
    return reply.code(201).send(result);
  });

  // GET /api/users/stats — User count stats by status
  app.get('/stats', {
    preHandler: [app.requirePermission('USER_READ')],
    schema: {
      tags: ['Users'],
      summary: 'Get user statistics',
      description: 'Returns user counts grouped by status. SUPER_ADMIN sees all users, ADMIN sees all except SUPER_ADMIN.',
      response: {
        200: {
          type: 'object',
          properties: {
            total: { type: 'integer' }, enabled: { type: 'integer' },
            disabled: { type: 'integer' }, locked: { type: 'integer' }, expired: { type: 'integer' },
          },
        },
      },
    },
  }, async (req) => {
    return userService.getStats(req.user.role);
  });

  // POST /api/users/bulk-delete — Requires SUPER_ADMIN
  app.post('/bulk-delete', {
    preHandler: [app.requireSuperAdmin()], // M3 (2026-06-30): delete is SUPER_ADMIN-only (matches UI); was USER_DELETE
    schema: {
      tags: ['Users'],
      summary: 'Bulk delete users',
      description: 'Permanently delete multiple users and all related data. Requires SUPER_ADMIN.',
      body: {
        type: 'object',
        required: ['userIds'],
        properties: {
          userIds: { type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1 },
          ...REASON_PROP,
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' }, deletedCount: { type: 'integer' },
            deletedUsers: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, username: { type: 'string' } } } },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    // D03-09 / F-42: validate BEFORE the signature — a refused body costs no password.
    const parsed = bulkDeleteUsersSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }
    const reason = requireUserChangeReason(bodyReason(req.body));
    // 2026-12-02 (D03-09): own account / nothing found / a SUPER_ADMIN target are
    // refused before the signature too — the same check bulkDelete() re-runs.
    await userService.assertCanBulkDelete(parsed.data.userIds, req.user.sub);

    const { ok } = await enforceReauthAlways('BULK_DELETE_USERS', req, reply);
    if (!ok) return;

    const result = await userService.bulkDelete(parsed.data.userIds, req.user.sub, buildContext(req), reason);
    return { success: true, ...result };
  });

  // GET /api/users/reset-requests — List password reset requests
  app.get('/reset-requests', {
    preHandler: [app.requirePermission('USER_RESET_PASSWORD')],
    schema: {
      tags: ['Users'], summary: 'List password reset requests', description: 'Get all password reset requests (pending and processed). Requests for accounts the caller may not see (hiddenAccountRoles: an ADMIN never sees a SUPER_ADMIN\'s) are left out (AZ-05, 2026-12-11).',
      response: {
        200: {
          type: 'object',
          properties: {
            data: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' }, userId: { type: 'string' },
                  status: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED'] },
                  processedBy: { type: 'string', nullable: true }, notes: { type: 'string', nullable: true },
                  requestedAt: { type: 'string', format: 'date-time' }, processedAt: { type: 'string', format: 'date-time', nullable: true },
                  userFullName: { type: 'string' }, userEmail: { type: 'string' }, userDepartment: { type: 'string' },
                  directoryManaged: { type: 'boolean', description: 'The account\'s password belongs to the company directory: approving is refused (409), reject instead (2026-12-02).' },
                  accountLocked: { type: 'boolean', description: 'The account is LOCKED: approving is refused (409 ACCOUNT_LOCKED_USE_UNLOCK), reject and use Unlock instead (2026-12-02).' },
                },
              },
            },
          },
        },
      },
    },
  }, async (req) => {
    return userService.listResetRequests(req.user.role);
  });

  // GET /api/users/reset-requests/pending — Get count of pending reset requests
  app.get('/reset-requests/pending', {
    preHandler: [app.requirePermission('USER_RESET_PASSWORD')],
    schema: {
      tags: ['Users'], summary: 'Pending reset request count', description: 'Get count of pending password reset requests',
      response: { 200: { type: 'object', properties: { count: { type: 'integer' } } } },
    },
  }, async (req) => {
    return userService.getPendingResetRequestCount(req.user.role);
  });

  // POST /api/users/reset-requests/:id/process — Process a password reset request
  app.post('/reset-requests/:id/process', {
    preHandler: [app.requirePermission('USER_RESET_PASSWORD')],
    schema: {
      tags: ['Users'], summary: 'Process reset request', description: 'Approve or reject a password reset request. Approving is refused (409, before the signature, the request stays pending) for a LOCKED account (ACCOUNT_LOCKED_USE_UNLOCK: reject it and use Unlock) and for a company-directory account (PASSWORD_MANAGED_BY_DIRECTORY).',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      body: {
        type: 'object', required: ['action'],
        properties: {
          action: { type: 'string', enum: ['approve', 'reject'] },
          newPassword: { type: 'string', description: 'Required when approving' },
          notes: remarkSchemaProp('Decision remarks (required, at least 3 characters). Recorded on the audit row.'),
        },
      },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' } } }, ...errorResponses },
    },
  }, async (req, reply) => {
    // Approval/decision flows require remarks (CLAUDE.md): an approve and a reject
    // both say why (2026-10-22; notes used to be optional). Checked BEFORE the
    // re-auth gate, so no signature is spent on a decision that will be refused.
    // 2026-12-01 (THE remarks rule): at least 3 characters after trimming —
    // a lone space or "ok" passed before. Written to the audit row's `reason`.
    const notes = requireRemark((req.body as { notes?: unknown })?.notes, { kind: 'remark' });

    const { id } = req.params as { id: string };
    const body = req.body as { action: 'approve' | 'reject'; newPassword?: string; notes?: string };
    if (!body.action || !['approve', 'reject'].includes(body.action)) {
      return reply.code(400).send({ error: 'VALIDATION', message: 'Invalid action. Must be "approve" or "reject".' });
    }
    // 2026-12-02: approving a reset for a LOCKED account (409 ACCOUNT_LOCKED_USE_UNLOCK)
    // or a company-directory account (409 PASSWORD_MANAGED_BY_DIRECTORY) is refused
    // before the signature; the request stays pending and can be rejected.
    if (body.action === 'approve') await userService.assertResetRequestApprovable(id, req.user.role);

    const { ok } = await enforceReauth('PROCESS_RESET_REQUEST', req, reply);
    if (!ok) return;

    const result = await userService.processResetRequest(id, body.action, body.newPassword, notes, buildContext(req));
    return { success: true, ...result };
  });

  // GET /api/users — List users
  app.get('/', {
    preHandler: [app.requirePermission('USER_READ')],
    schema: {
      tags: ['Users'],
      summary: 'List users',
      description: 'Paginated user list with search and filters. Requires SUPER_ADMIN or ADMIN role.',
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'integer', default: 1 }, limit: { type: 'integer' },
          role: { type: 'string' },
          status: { type: 'string', enum: ['ENABLED', 'DISABLED', 'LOCKED', 'EXPIRED'] },
          search: { type: 'string', description: 'Search by username, name, or email' },
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            data: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' }, username: { type: 'string' }, fullName: { type: 'string' },
                  email: { type: 'string' }, department: { type: 'string', nullable: true },
                  role: { type: 'string' }, status: { type: 'string' },
                  lastLogin: { type: 'string', format: 'date-time', nullable: true },
                  createdAt: { type: 'string', format: 'date-time' }, createdBy: { type: 'string', nullable: true },
                  directoryManaged: { type: 'boolean', description: 'The password belongs to the company directory (LDAP account, LDAP on, not SUPER_ADMIN): unlock needs no temporary password, reset is refused (2026-12-02).' },
                },
              },
            },
            total: { type: 'integer' }, page: { type: 'integer' }, limit: { type: 'integer' }, totalPages: { type: 'integer' },
          },
        },
      },
    },
  }, async (req) => {
    const query = userQuerySchema.parse(req.query);
    return userService.list({ ...query, callerRole: req.user.role });
  });

  // GET /api/users/:id — Get user detail
  app.get('/:id', {
    preHandler: [app.requirePermission('USER_READ')],
    schema: {
      tags: ['Users'],
      summary: 'Get user by ID',
      description: 'Get full user details',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      response: {
        200: {
          type: 'object',
          properties: {
            id: { type: 'string' }, username: { type: 'string' }, fullName: { type: 'string' },
            email: { type: 'string' }, department: { type: 'string', nullable: true },
            role: { type: 'string' }, status: { type: 'string' },
            failedLoginAttempts: { type: 'integer' }, forcePasswordChange: { type: 'boolean' },
            isTemporaryPassword: { type: 'boolean' },
            lastLogin: { type: 'string', format: 'date-time', nullable: true },
            passwordChangedAt: { type: 'string', format: 'date-time', nullable: true },
            createdAt: { type: 'string', format: 'date-time' }, updatedAt: { type: 'string', format: 'date-time' },
            createdBy: { type: 'string', nullable: true }, updatedBy: { type: 'string', nullable: true },
            directoryManaged: { type: 'boolean', description: 'The password belongs to the company directory (LDAP account, LDAP on, not SUPER_ADMIN): reset is refused (2026-12-02).' },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req) => {
    const { id } = req.params as { id: string };
    return userService.getById(id, req.user.role);
  });

  // PUT /api/users/:id — Update user
  app.put('/:id', {
    preHandler: [app.requirePermission('USER_UPDATE')],
    schema: {
      tags: ['Users'],
      summary: 'Update user',
      description: 'Update user properties and role',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      body: {
        type: 'object',
        properties: {
          // Email is optional — no `format: 'email'` (so '' passes the Fastify
          // layer) and nullable (an emailless user's edit form submits ''/null).
          // Format is enforced by updateUserSchema (Zod) only when non-empty.
          fullName: { type: 'string' }, email: { type: ['string', 'null'] },
          department: { type: 'string', description: 'May be omitted, never blanked. Required when the user has no department on record (400 DEPARTMENT_REQUIRED).' }, role: { type: 'string' },
          status: { type: 'string', enum: ['ENABLED', 'DISABLED'] },
          ...REASON_PROP,
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            id: { type: 'string' }, username: { type: 'string' }, fullName: { type: 'string' },
            email: { type: 'string' }, role: { type: 'string' }, status: { type: 'string' },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    // D03-09 / F-42: validate BEFORE the signature — a refused body costs no password.
    const parsed = updateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }
    // Read from the raw body: zod strips `reason` from parsed.data, which is
    // spread into the user row and must never carry it.
    const reason = requireUserChangeReason(bodyReason(req.body));
    await userService.assertCanUpdate(id, { ...parsed.data }, buildContext(req));

    // OD-01 (2026-10-22): an edit can change the user's role — always signed.
    const { ok } = await enforceReauthAlways('UPDATE_USER', req, reply);
    if (!ok) return;

    return userService.update(id, parsed.data, buildContext(req), reason);
  });

  // DELETE /api/users/:id — Requires SUPER_ADMIN
  app.delete('/:id', {
    preHandler: [app.requireSuperAdmin()], // M3 (2026-06-30): delete is SUPER_ADMIN-only (matches UI); was USER_DELETE
    schema: {
      tags: ['Users'],
      summary: 'Delete user',
      description: 'Permanently delete a user and all related data. Requires SUPER_ADMIN and a reason (>= 5 characters) in the body or as `?reason=`.',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      querystring: { type: 'object', properties: { ...REASON_PROP } },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' } } }, ...errorResponses },
    },
  }, async (req, reply) => {
    const reason = requireUserChangeReason(reasonFromRequest(req));
    const { id } = req.params as { id: string };
    // 2026-12-02 (D03-09): an unknown user, the caller's own account or a
    // SUPER_ADMIN is refused before the signature — the same check delete() re-runs.
    await userService.assertCanDelete(id, req.user.sub);
    const { ok } = await enforceReauthAlways('DELETE_USER', req, reply);
    if (!ok) return;

    await userService.delete(id, req.user.sub, buildContext(req), reason);
    return { success: true };
  });

  // POST /api/users/:id/enable
  app.post('/:id/enable', {
    preHandler: [app.requirePermission('USER_ENABLE_DISABLE')],
    schema: {
      tags: ['Users'], summary: 'Enable user', description: 'Re-enable a disabled user account. Requires a reason (>= 5 characters). A LOCKED account is refused (409 ACCOUNT_LOCKED_USE_UNLOCK): Unlock is the only way out of a lock.',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' } } }, ...errorResponses },
    },
  }, async (req, reply) => {
    const reason = requireUserChangeReason(bodyReason(req.body));
    const { id } = req.params as { id: string };
    // 2026-12-02 (D03-09): unknown, above the caller, or LOCKED (409
    // ACCOUNT_LOCKED_USE_UNLOCK — Unlock is the only way out of a lock) is
    // refused before the signature.
    await userService.assertCanEnableDisable(id, req.user.role);
    const { ok } = await enforceReauth('ENABLE_USER', req, reply);
    if (!ok) return;
    await userService.enable(id, buildContext(req), reason);
    return { success: true };
  });

  // POST /api/users/:id/disable
  app.post('/:id/disable', {
    preHandler: [app.requirePermission('USER_ENABLE_DISABLE')],
    schema: {
      tags: ['Users'], summary: 'Disable user', description: 'Disable a user account and terminate all active sessions. Requires a reason (>= 5 characters). A LOCKED account is refused (409 ACCOUNT_LOCKED_USE_UNLOCK): Unlock is the only way out of a lock.',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' } } }, ...errorResponses },
    },
  }, async (req, reply) => {
    const reason = requireUserChangeReason(bodyReason(req.body));
    const { id } = req.params as { id: string };
    // 2026-12-02 (D03-09): as Enable — a LOCKED account is refused (409) before the signature.
    await userService.assertCanEnableDisable(id, req.user.role);
    const { ok } = await enforceReauth('DISABLE_USER', req, reply);
    if (!ok) return;
    await userService.disable(id, buildContext(req), reason);
    return { success: true };
  });

  // POST /api/users/:id/lock — an administrator locks an account (2026-12-02).
  app.post('/:id/lock', {
    // The "Lock / Unlock Accounts" toggle (users.unlock): no separate permission.
    preHandler: [app.requirePermission('USER_UNLOCK')],
    schema: {
      tags: ['Users'], summary: 'Lock user',
      description: 'Lock an ENABLED user account (never a Super Admin, never your own). It stays locked until an administrator unlocks it; its sessions end at once. Requires a reason (>= 5 characters). Signed per the LOCK_USER row of the re-auth policy.',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      body: { type: 'object', properties: { ...REASON_PROP } },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' } } }, ...errorResponses },
    },
  }, async (req, reply) => {
    const reason = requireUserChangeReason(bodyReason(req.body));
    const { id } = req.params as { id: string };
    // D03-09: every refusal (unknown, own account, Super Admin, above the caller,
    // not ENABLED) before the signature.
    await userService.assertCanLock(id, req.user.sub, req.user.role);
    const { ok } = await enforceReauth('LOCK_USER', req, reply);
    if (!ok) return;
    await userService.lock(id, buildContext(req), reason);
    return { success: true, message: 'Account locked. It stays locked until an administrator unlocks it.' };
  });

  // POST /api/users/:id/unlock
  app.post('/:id/unlock', {
    preHandler: [app.requirePermission('USER_UNLOCK')],
    schema: {
      tags: ['Users'], summary: 'Unlock user',
      description: 'Unlock a locked user account with a temporary password. User must change password on next login. A company-directory (LDAP) account is unlocked WITHOUT one — its password belongs to the directory — and `newPassword` is then ignored (2026-12-02).',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      body: { type: 'object', properties: { newPassword: { type: 'string', minLength: PASSWORD_LENGTH_FLOOR, description: 'Temporary password. Required unless the account is a company-directory account.' }, ...REASON_PROP } },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' }, directoryManaged: { type: 'boolean' } } }, ...errorResponses },
    },
  }, async (req, reply) => {
    const reason = requireUserChangeReason(bodyReason(req.body));
    const { id } = req.params as { id: string };
    const { newPassword } = (req.body ?? {}) as { newPassword?: string };
    // D03-09: a missing / weak temporary password is refused before the signature.
    await userService.assertCanUnlock(id, newPassword, req.user.role);
    const { ok } = await enforceReauth('UNLOCK_USER', req, reply);
    if (!ok) return;
    const { directoryManaged } = await userService.unlock(id, newPassword, buildContext(req), reason);
    return directoryManaged
      ? { success: true, directoryManaged, message: 'Account unlocked. The user signs in with their company directory password.' }
      : { success: true, directoryManaged, message: 'Account unlocked with temporary password. User must change password on next login.' };
  });

  // POST /api/users/:id/reset-password
  app.post('/:id/reset-password', {
    preHandler: [app.requirePermission('USER_RESET_PASSWORD')],
    schema: {
      tags: ['Users'], summary: 'Reset password', description: 'Admin-initiated password reset. Sets temporary password. A LOCKED account is refused (409 ACCOUNT_LOCKED_USE_UNLOCK, before the signature): Unlock is the only way out of a lock.',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      body: { type: 'object', required: ['newPassword'], properties: { newPassword: { type: 'string', minLength: PASSWORD_LENGTH_FLOOR }, ...REASON_PROP } },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' } } }, ...errorResponses },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    // D03-09 / F-42: validate BEFORE the signature — a refused body costs no password.
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }
    const reason = requireUserChangeReason(bodyReason(req.body));
    // 2026-12-02: a LOCKED account (409 ACCOUNT_LOCKED_USE_UNLOCK — Unlock is the
    // only way out of a lock) and a company-directory account's password (409
    // PASSWORD_MANAGED_BY_DIRECTORY) are refused here, before the signature.
    await userService.assertPasswordSettable(id, req.user.role);
    const { ok } = await enforceReauth('RESET_PASSWORD', req, reply);
    if (!ok) return;
    await userService.resetPassword(id, parsed.data.newPassword, buildContext(req), reason);
    return { success: true, message: 'Password reset successfully. User must change on next login.' };
  });

  // POST /api/users/password-expiry-sweep — run the password-expiry notification
  // sweep now (on-demand; the daily 00:00 cron already runs with the API).
  // Gated by CONFIG_UPDATE — the same permission that governs the password policy.
  app.post('/password-expiry-sweep', {
    preHandler: [app.requirePermission('CONFIG_UPDATE')],
    schema: {
      tags: ['Users'],
      summary: 'Run the password-expiry notification sweep now',
      description: 'Warns users whose passwords are nearing expiry and sends a one-time expiry notice. Idempotent.',
      response: {
        200: { type: 'object', properties: { warned: { type: 'integer' }, expired: { type: 'integer' } }, additionalProperties: false },
        ...errorResponses,
      },
    },
  }, async () => {
    return sweepPasswordExpiryNotifications();
  });
}
