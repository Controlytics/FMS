import { trimStrings } from "../../lib/typed-text.js";
import type { RequestContext } from '../../types/context.js';
import { auditLog } from '../../lib/audit.js';
import { hashPassword } from '../../lib/password.js';
import { validatePasswordPolicy } from '../../lib/password-validator.js';
import { validateUserId } from '../../lib/user-id-validator.js';
import { AppError, NotFoundError, ValidationError, ConflictError, ForbiddenError } from '../../lib/errors.js';
import { checkDepartment, assertDepartmentForEdit } from '../../lib/department.js';
import { userRepository, type UserTx } from './user.repository.js';
import { notifyAfterCommit } from '../../lib/notify-after-commit.js';
import { dispatchNotification } from '../notification-delivery/notification-dispatcher.js';
// Drop the per-user auth cache on every mutation so a role/status/password
// change takes effect immediately instead of after the 30s TTL (audit M-7).
import { invalidateUserAuthCache } from '../../plugins/auth.js';
import { getLogger } from '../../lib/logger.js';
import { requireRemark } from '../../lib/remarks.js';
import { ldapService } from '../ldap/ldap.service.js';
import { isDirectoryManaged, isDirectoryManagedNow, assertNotDirectoryManaged } from '../auth/password-check.js';
import { canManageAccount, ACCOUNT_OUT_OF_REACH_MESSAGE } from '@digilog/shared';
import { prisma } from '../../lib/prisma.js';

const userLog = getLogger('users', 'application');

/**
 * Operator 2026-12-01 (tasks/REMARKS-MANDATORY-PLAN.md): a change to an
 * existing account carries a typed reason (change reason, >= 5 characters after
 * trimming). The routes check it before the re-auth gate; every write checks it
 * again here and records the trimmed text in the audit row's `reason` column.
 * Internal callers (an approved admin request) pass a composed reason naming
 * the request and the approver's remarks.
 */
const changeReason = (reason: unknown): string => requireRemark(reason, { kind: 'changeReason' });

// Department is MANDATORY (operator 2026-12-01): one rule for Edit User and My
// Profile, in lib/department.ts. LDAP just-in-time provisioning is exempt.

/**
 * Privilege-boundary guard for user-mutating operations (audit C2 fix; WAPT-07, operator 2026-12-16: "only super admin
 * can manage an admin", DECISIONS #86). ONE rule, `canManageAccount` (@digilog/shared): a SUPER_ADMIN manages everyone;
 * anyone else manages only a target whose role ranks strictly BELOW their own. Until 2026-12-16 only a HIGHER rank was
 * refused, so an ADMIN could edit, disable, lock, unlock or reset another ADMIN (a reset shows the temporary password to
 * the one who made it). Fails CLOSED if a role can't be resolved.
 *
 * Exported 2026-09-02 for admin-requests. Its callers there must run it BEFORE
 * deciding whether an account-state request is a no-op — the check otherwise
 * lives inside unlock/enable/disable, and a guard that returns early would skip
 * it, letting an ADMIN learn a SUPER_ADMIN's account state from the
 * "already enabled" message.
 */
export async function assertCanManageTarget(callerRole: string, targetRoleName: string) {
  if (callerRole === 'SUPER_ADMIN') return; // top of the hierarchy — can manage anyone
  const caller = await userRepository.findRole(callerRole);
  if (!caller) throw new ForbiddenError('Your role is not recognized');
  const target = await userRepository.findRole(targetRoleName);
  if (!target) throw new ForbiddenError('Target user role is not recognized');
  if (!canManageAccount(callerRole, caller.hierarchyLevel, target.hierarchyLevel)) {
    throw new ForbiddenError(ACCOUNT_OUT_OF_REACH_MESSAGE);
  }
}

/**
 * The same rule without throwing, for a list that marks the rows its caller may not act on (password reset
 * requests, admin requests). Reads every role's level ONCE. An unknown role is out of reach (as above).
 */
export async function accountReachFor(callerRole: string): Promise<(targetRoleName: string | null | undefined) => boolean> {
  if (callerRole === 'SUPER_ADMIN') return () => true;
  const roles = await prisma.role.findMany({ select: { name: true, hierarchyLevel: true } });
  const level = new Map(roles.map((r) => [r.name, r.hierarchyLevel]));
  const callerLevel = level.get(callerRole);
  return (targetRoleName) => canManageAccount(callerRole, callerLevel, targetRoleName ? level.get(targetRoleName) : undefined);
}

/**
 * The ONE rule for which accounts a caller may see (D-AUTH-3, 2026-10-22):
 * SUPER_ADMIN sees everyone, ADMIN sees all but SUPER_ADMIN, every other role
 * (and an anonymous caller) sees neither SUPER_ADMIN nor ADMIN accounts. The
 * list, the detail route and the stats tiles all read it — stats used to filter
 * only for ADMIN, so any other USER_READ role counted the accounts its list hid.
 */
export function hiddenAccountRoles(callerRole?: string): string[] {
  if (callerRole === 'SUPER_ADMIN') return [];
  if (callerRole === 'ADMIN') return ['SUPER_ADMIN'];
  return ['SUPER_ADMIN', 'ADMIN'];
}

/**
 * The delete rules, as pure checks on the rows (2026-12-02). Each runs before
 * the signature (D03-09) and again on the rows read inside the delete's own
 * transaction, so a role changed to SUPER_ADMIN in between is still refused.
 */
function assertDeletable(existing: { role: string } | null, id: string, callerSub: string): void {
  if (!existing) throw new NotFoundError('User not found');
  if (id === callerSub) throw new ValidationError('Cannot delete your own account');
  if (existing.role === 'SUPER_ADMIN') throw new ForbiddenError('Cannot delete SUPER_ADMIN users');
}

function assertBulkDeletable(users: Array<{ role: string; username: string }>): void {
  if (users.length === 0) throw new NotFoundError('No users found with the provided IDs');
  const superAdmins = users.filter((u) => u.role === 'SUPER_ADMIN');
  if (superAdmins.length > 0) {
    throw new ForbiddenError(`Cannot delete SUPER_ADMIN users: ${superAdmins.map((u) => u.username).join(', ')}`);
  }
}

/**
 * Unlock is the ONLY way out of a lock (operator decision 2026-12-02).
 *
 * Enable, Disable and an edit of the status all refuse a LOCKED account
 * (409 ACCOUNT_LOCKED_USE_UNLOCK), checked before the signature. Enable (or an
 * edit to ENABLED) used to let a locked person back in — at first flipping only
 * the status, so the first wrong password locked them again; earlier on
 * 2026-12-02 it also cleared the counters (`lockResetOnEnable`, now removed:
 * nothing reaches it). Disable turned a lock into "disabled", which Enable then
 * lifted. Unlock clears the lock and issues a temporary password (or, for a
 * company-directory account, clears it only).
 *
 * The same holds for a password reset (operator, later on 2026-12-02: "refuse
 * them too"): an administrator's Reset Password, approving a forgot-password
 * request, and approving an admin-request Forgot Password all set a temporary
 * password AND turned the account back on, so each was a second Unlock under
 * another name. Each refuses a LOCKED account, before the signature; a request
 * stays pending and can still be rejected.
 */
export const LOCKED_USE_UNLOCK_CODE = 'ACCOUNT_LOCKED_USE_UNLOCK';
export function assertNotLocked(user: { status: string }): void {
  if (user.status === 'LOCKED') throw new AppError(409, LOCKED_USE_UNLOCK_CODE, 'This account is locked. Use Unlock.');
}

/**
 * Run an account write inside the CALLER's transaction (2026-12-04): an approved
 * admin request commits the account change, its audit row, the request's new
 * status and the approval's audit row together, or none of them. The write
 * joins `tx`; what normally follows the commit (ending sessions, evicting the
 * auth cache, notices) is queued on `after` for the caller to run once it has
 * committed — running it earlier would end sessions, or announce a change, that
 * a rollback then undoes.
 */
export interface InCallerTx {
  tx: UserTx;
  after: Array<() => Promise<unknown>>;
}

/** Now, or after the caller's commit when the write is part of the caller's transaction. */
async function afterCommit(inTx: InCallerTx | undefined, step: () => Promise<unknown>): Promise<void> {
  if (inTx) inTx.after.push(step);
  else await step();
}

export const userService = {
  async list(query: { page: number; limit?: number; role?: string; status?: string; search?: string; callerRole?: string }) {
    const where: Record<string, unknown> = {};
    if (query.role) where.role = query.role;
    if (query.status) where.status = query.status;
    if (query.search) {
      where.OR = [
        { username: { contains: query.search, mode: 'insensitive' } },
        { fullName: { contains: query.search, mode: 'insensitive' } },
        { email: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    // Hide higher-privilege accounts from the caller's list view
    const excludedRoles = hiddenAccountRoles(query.callerRole);
    if (excludedRoles.length > 0) {
      // An explicit ?role= must NARROW the visible set, never replace the
      // exclusion — `where.role = query.role` let a caller ask for exactly the
      // accounts this filter exists to hide (?role=SUPER_ADMIN as ADMIN).
      // Intersect instead: a request for an excluded role now matches nothing.
      where.role = query.role
        ? (excludedRoles.includes(query.role) ? { in: [] } : query.role)
        : { notIn: excludedRoles };
    } else if (query.role) {
      where.role = query.role;
    }
    const { users, total } = await userRepository.findMany(where, query.page, query.limit);
    // 2026-12-02: each row says whether its password belongs to the company
    // directory, so the page offers Unlock without a temporary password and no
    // Reset Password for it. The LDAP config is read only when a row needs it.
    const ldapConfig = users.some((u) => u.authSource === 'ldap') ? await ldapService.getConfig() : { enabled: false };
    const data = users.map(({ authSource, ...u }) => ({ ...u, directoryManaged: isDirectoryManaged({ role: u.role, authSource }, ldapConfig) }));
    return { data, total, page: query.page, limit: query.limit ?? total, totalPages: query.limit ? Math.ceil(total / query.limit) : 1 };
  },

  async getStats(callerRole: string) {
    const hidden = hiddenAccountRoles(callerRole);
    const roleFilter: Record<string, unknown> = hidden.length > 0 ? { role: { notIn: hidden } } : {};
    return userRepository.countByStatus(roleFilter);
  },

  async getById(id: string, callerRole?: string) {
    const user = await userRepository.findById(id);
    // Audit 2026-09-24 (F12): the list hides SUPER_ADMIN (and ADMIN from
    // non-ADMIN) but the detail route returned any account by uuid — the same
    // exclusion applies, as a 404.
    if (!user) throw new NotFoundError('User not found');
    // callerRole undefined = an internal caller, not a request: no exclusion.
    if (callerRole !== undefined && hiddenAccountRoles(callerRole).includes(user.role)) {
      throw new NotFoundError('User not found');
    }
    // 2026-12-02: whether its password belongs to the company directory (the
    // edit page's reset is refused for such an account).
    const { authSource, ...detail } = user;
    return { ...detail, directoryManaged: await isDirectoryManagedNow({ role: user.role, authSource }) };
  },

  /**
   * Every refusal create() can give before it writes anything. D03-09 / F-42
   * (2026-10-22): the route runs this BEFORE the re-auth gate, so an invalid User
   * ID, role, duplicate or weak password costs no password and leaves no
   * "signature applied for CREATE_USER" row with no USER_CREATED. create() calls
   * it again — the same rules, so a request that raced past the first check is
   * still refused.
   */
  async assertCanCreate(data: {
    username: string; fullName: string; email?: string; department?: string;
    role: string; password: string; status?: string;
  }, ctx: RequestContext) {
    data = trimStrings(data, ['password', 'email']);
    // Email is optional. Store NULL (not '') when omitted so the @unique index
    // doesn't collide across multiple no-email users (Postgres treats NULLs as
    // distinct). '' is never stored, so the uniqueness probe below can pass ''
    // safely — it matches no one.
    const email = (data.email ?? '').trim() || null;

    // Department is mandatory (2026-12-01).
    checkDepartment(data.department);

    // Validate User ID against configuration
    const userIdValidation = await validateUserId(data.username);
    if (!userIdValidation.valid) {
      throw new ValidationError(userIdValidation.errors.join('. '));
    }

    // Check role hierarchy
    const creatorRole = await userRepository.findRole(ctx.userRole);
    if (!creatorRole) throw new ForbiddenError('Your role is not recognized');
    const targetRole = await userRepository.findRole(data.role);
    if (!targetRole || !targetRole.isActive) throw new ValidationError(`Role ${data.role} does not exist or is inactive`);
    if (targetRole.hierarchyLevel > creatorRole.hierarchyLevel) throw new ForbiddenError(`Cannot create users with role ${data.role}`);

    // Check uniqueness (email probed only when provided — see note above)
    const existing = await userRepository.findByUsernameOrEmail(data.username, email ?? '');
    if (existing) {
      // Name the field as the form labels it: the `username` column IS the User ID
      // (Full Name is a separate field), so "username already exists" read as if
      // the person's name were taken.
      // A User ID that differs only in case is the same User ID (DB-11, 2026-12-10).
      throw new ConflictError(existing.username.toLowerCase() === data.username.toLowerCase()
        ? `User ID "${existing.username}" already exists`
        : 'Email already exists');
    }

    // Validate password complexity against active policy
    await validatePasswordPolicy(data.password, data.username);
  },

  async create(data: {
    username: string; fullName: string; email?: string; department?: string;
    role: string; password: string; status?: string;
  }, ctx: RequestContext, inTx?: InCallerTx) {
    // assertCanCreate trims its own copy (given the RAW data).
    await userService.assertCanCreate(data, ctx);
    // Text fields are stored as typed, trimmed (DECISIONS #83).
    data = trimStrings(data, ['password', 'email']);
    const email = (data.email ?? '').trim() || null;

    const passwordHash = await hashPassword(data.password);
    const passwordExpiresAt = await userRepository.getPasswordExpiresAt();

    // The user, its first password-history row and USER_CREATED commit together
    // (2026-12-03): no account exists without the record of its creation. The
    // notification and the dispatch below run after the commit, as before.
    const user = await userRepository.createAudited({
      username: data.username,
      fullName: data.fullName,
      email,
      department: checkDepartment(data.department),
      role: data.role,
      passwordHash,
      status: data.status ?? 'ENABLED',
      forcePasswordChange: true,
      isTemporaryPassword: true,
      passwordExpiresAt,
      createdBy: ctx.userId,
    }, (tx, created) => auditLog({
      userId: ctx.userId, userRole: ctx.userRole,
      action: 'USER_CREATED',
      targetType: 'user',
      targetId: created.id,
      afterValue: { username: data.username, fullName: data.fullName, email: data.email, department: created.department, role: data.role, status: data.status },
      signatureMeaning: 'New user account created by administrator',
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    }, tx), inTx?.tx);

    await afterCommit(inTx, async () => {
      await notifyAfterCommit({
        type: 'USER_CREATED',
        title: 'New User Created',
        message: `User ${data.fullName} (${data.username}) has been created with role ${data.role}.`,
        targetUserId: data.username,
        forRole: 'ADMIN',
        metadata: { userId: user.id, role: data.role },
        createdBy: ctx.userId,
      });

      // Dispatch USER_CREATED notification
      dispatchNotification({
        eventType: 'USER_CREATED',
        context: {},
        variables: {
          username: data.username, fullName: data.fullName ?? data.username,
          email: data.email ?? 'N/A', role: data.role,
          createdBy: ctx.userId ?? 'system',
          timestamp: new Date().toISOString(),
        },
      }).catch(err => userLog.warn({ err }, 'User-created notification dispatch failed'));
    });

    return {
      id: user.id, username: user.username, fullName: user.fullName,
      email: user.email, department: user.department, role: user.role,
      status: user.status, createdAt: user.createdAt,
    };
  },

  /**
   * Every refusal update() can give before it writes (existence, privilege
   * boundary, own-role change, assignable role, duplicate email). D03-09 / F-42:
   * the route runs it BEFORE the re-auth gate; update() runs it again. Returns
   * the existing row.
   */
  async assertCanUpdate(id: string, data: Record<string, any>, ctx: RequestContext) {
    data = trimStrings(data, ['password', 'passwordHash', 'email']);
    const existing = await userRepository.findByIdFull(id);
    if (!existing) throw new NotFoundError('User not found');
    // Privilege boundary: can't manage a target above your own role (audit C2).
    await assertCanManageTarget(ctx.userRole, (existing as any).role);

    // A locked account leaves its lock only through Unlock (2026-12-02): an edit
    // may change its name, email, role…, never its status.
    if (data.status !== undefined) assertNotLocked(existing);

    // Cannot change own role (prevent self-escalation)
    if (existing.id === ctx.userSub && data.role && data.role !== existing.role) {
      throw new ForbiddenError('Cannot change your own role');
    }

    if (data.role) {
      const creatorRole = await userRepository.findRole(ctx.userRole);
      const targetRole = await userRepository.findRole(data.role);
      if (!creatorRole || !targetRole || !targetRole.isActive || targetRole.hierarchyLevel > creatorRole.hierarchyLevel) {
        throw new ForbiddenError(`Cannot assign role ${data.role}`);
      }
    }

    // Normalize email: store NULL (not '') when blank, so the @unique index
    // doesn't collide across multiple no-email users (mirrors create()). Only
    // touch it when the caller actually sent an email field.
    if ('email' in data) {
      data.email = (data.email ?? '').trim() || null;
    }

    if (data.email && data.email !== existing.email) {
      const dup = await userRepository.findByEmail(data.email);
      if (dup) throw new ConflictError('Email already exists');
    }

    // Department (2026-12-01): checked last, so every other refusal keeps its own
    // answer. A sent department may not be blank; an edit that omits it (a
    // role-only change) is refused while the account has none on record, so an
    // old account gets one on its next edit.
    assertDepartmentForEdit(data.department, existing.department,
      `Department is required: user "${existing.username}" has none on record. Enter a department with this change (Edit User page).`);
    return existing;
  },

  async update(id: string, data: Record<string, any>, ctx: RequestContext, reason: string, inTx?: InCallerTx) {
    const why = changeReason(reason);
    // Never let a stray `reason` key reach the user row (Prisma has no such column).
    const { reason: _r, ...fields } = data;
    // assertCanUpdate trims its own copy (given the raw fields); the write below uses one trimmed copy.
    const existing = await userService.assertCanUpdate(id, fields, ctx);
    // Text fields are stored as typed, trimmed (DECISIONS #83).
    data = trimStrings(fields, ['password', 'passwordHash', 'email']);
    // Normalize email: store NULL (not '') when blank (mirrors assertCanUpdate).
    if ('email' in data) {
      data.email = (data.email ?? '').trim() || null;
    }
    // Stored trimmed (assertCanUpdate already refused a blank one).
    if (data.department !== undefined) data.department = checkDepartment(data.department);

    const beforeValue = {
      fullName: existing.fullName, email: existing.email, department: existing.department, role: existing.role, status: existing.status,
    };

    // Never let a password reach the (immutable) audit trail. trimStrings
    // skips these keys; it does not remove them.
    const { password: _pw, passwordHash: _ph, ...auditData } = data;
    // 2026-12-02: the change and its USER_UPDATED row commit together (the row
    // used to be written after the commit, on its own). Sessions and the auth
    // cache are dealt with after the commit, as before.
    const user = await userRepository.updateAudited(id, {
      ...data,
      role: data.role as any,
      status: data.status as any,
      updatedBy: ctx.userId,
    }, (tx, updated) => auditLog({
      userId: ctx.userId, userRole: ctx.userRole,
      action: 'USER_UPDATED',
      targetType: 'user',
      targetId: id,
      beforeValue,
      afterValue: { ...auditData, username: updated.username, fullName: updated.fullName },
      reason: why,
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    }, tx), inTx?.tx);

    await afterCommit(inTx, async () => {
      // If role changed, invalidate all active sessions so user gets fresh JWT on re-login.
      // Through terminateSessions (2026-12-02), which also evicts them from the 30 s
      // session auth cache — the bare updateMany here left a role-changed session
      // working, with its new role, until the cache entry aged out.
      if (data.role && data.role !== existing.role) {
        await userRepository.terminateSessions(id, 'role_changed');
      }

      // If status changed to non-ENABLED, also invalidate sessions
      if (data.status && data.status !== 'ENABLED' && data.status !== existing.status) {
        await userRepository.terminateSessions(id, 'account_disabled');
      }

      // Take role/status/password change effect immediately (not after the 30s cache TTL).
      invalidateUserAuthCache(id);
    });

    return { id: user.id, username: user.username, fullName: user.fullName, email: user.email, role: user.role, status: user.status };
  },

  /**
   * The single-delete rules (D03-09, 2026-12-02): the route runs this BEFORE the
   * always-on signature, so an unknown user, the caller's own account or a
   * SUPER_ADMIN costs no password; delete() runs it again, and once more on the
   * row read inside the delete's transaction.
   */
  async assertCanDelete(id: string, callerSub: string) {
    assertDeletable(await userRepository.findByIdFull(id), id, callerSub);
  },

  async delete(id: string, callerSub: string, ctx: RequestContext, reason: string) {
    const why = changeReason(reason);
    await userService.assertCanDelete(id, callerSub);

    // F-17 (2026-12-02): the audit row and the delete are ONE transaction — the
    // row is written before the user goes (its beforeValue) and rolled back with
    // a delete that fails. It used to commit on its own first.
    await userRepository.deleteAudited([id], async (tx, users) => {
      const existing = users[0] ?? null;
      assertDeletable(existing, id, callerSub);
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'USER_DELETED',
        targetType: 'user',
        targetId: id,
        beforeValue: { username: existing!.username, fullName: existing!.fullName, email: existing!.email, role: existing!.role, status: existing!.status },
        afterValue: { deleted: true },
        reason: why,
        signatureMeaning: 'User account permanently deleted by administrator',
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });
  },

  /** The bulk-delete rules — before the signature (D03-09), again in bulkDelete() and on the rows read in its transaction. */
  async assertCanBulkDelete(userIds: string[], callerSub: string) {
    if (userIds.includes(callerSub)) throw new ValidationError('Cannot delete your own account');
    assertBulkDeletable(await userRepository.findManyByIds(userIds));
  },

  async bulkDelete(userIds: string[], callerSub: string, ctx: RequestContext, reason: string) {
    const why = changeReason(reason);
    await userService.assertCanBulkDelete(userIds, callerSub);

    // F-17 (2026-12-02): every BULK_USER_DELETED row and the delete commit or roll
    // back together. They used to be N standalone audit transactions committed
    // BEFORE the delete — a failed delete left N records of deletions that never
    // happened. The rows audited, deleted and answered are the ones read inside
    // the transaction.
    const deleted = await userRepository.deleteAudited(userIds, async (tx, users) => {
      assertBulkDeletable(users);
      for (const user of users) {
        await auditLog({
          userId: ctx.userId, userRole: ctx.userRole,
          action: 'BULK_USER_DELETED',
          targetType: 'user',
          targetId: user.id,
          beforeValue: { username: user.username, fullName: user.fullName, role: user.role, status: user.status },
          afterValue: { deleted: true },
          reason: why,
          signatureMeaning: 'User account permanently deleted via bulk delete by administrator',
          ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
        }, tx);
      }
    });
    return { deletedCount: deleted.length, deletedUsers: deleted.map((u) => ({ id: u.id, username: u.username })) };
  },

  /**
   * Every refusal Enable / Disable can give from the request alone (existence,
   * hierarchy, a LOCKED account — Unlock is its only way out, 2026-12-02). The
   * routes run it BEFORE the ENABLE_USER / DISABLE_USER signature (D03-09);
   * enable() / disable() run it again. Returns the row.
   */
  async assertCanEnableDisable(id: string, callerRole: string) {
    const user = await userRepository.findByIdFull(id);
    if (!user) throw new NotFoundError('User not found');
    await assertCanManageTarget(callerRole, (user as any).role);
    assertNotLocked(user);
    return user;
  },

  async enable(id: string, ctx: RequestContext, reason: string, inTx?: InCallerTx) {
    const why = changeReason(reason);
    const user = await userService.assertCanEnableDisable(id, ctx.userRole);

    // 2026-12-02: the change and its USER_ENABLED row commit together.
    await userRepository.updateAudited(id, { status: 'ENABLED', updatedBy: ctx.userId }, (tx) => auditLog({
      userId: ctx.userId, userRole: ctx.userRole, action: 'USER_ENABLED',
      targetType: 'user', targetId: id,
      beforeValue: { username: user.username, fullName: user.fullName, status: user.status },
      afterValue: { username: user.username, status: 'ENABLED' },
      reason: why,
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    }, tx), inTx?.tx);

    await afterCommit(inTx, async () => {
      invalidateUserAuthCache(id);

      await notifyAfterCommit({
        type: 'ACCOUNT_ENABLED', title: 'Account Enabled',
        message: `User ${user.fullName} (${user.username}) has been enabled.`,
        targetUserId: user.username, forRole: 'ADMIN', createdBy: ctx.userId,
      });
      await notifyAfterCommit({
        type: 'ACCOUNT_ENABLED', title: 'Your Account Has Been Enabled',
        message: `Your account has been enabled by ${ctx.userId}. You can now log in.`,
        targetUserId: user.username, forUserId: user.username, createdBy: ctx.userId,
      });
    });
  },

  async disable(id: string, ctx: RequestContext, reason: string, inTx?: InCallerTx) {
    const why = changeReason(reason);
    const user = await userService.assertCanEnableDisable(id, ctx.userRole);

    // 2026-12-02: the change and its USER_DISABLED row commit together; the
    // sessions are ended after the commit, as before.
    await userRepository.updateAudited(id, { status: 'DISABLED', updatedBy: ctx.userId }, (tx) => auditLog({
      userId: ctx.userId, userRole: ctx.userRole, action: 'USER_DISABLED',
      targetType: 'user', targetId: id,
      beforeValue: { username: user.username, fullName: user.fullName, status: user.status },
      afterValue: { username: user.username, status: 'DISABLED' },
      reason: why,
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    }, tx), inTx?.tx);

    await afterCommit(inTx, async () => {
      await userRepository.terminateSessions(id, 'account_disabled');
      invalidateUserAuthCache(id); // revoke access immediately, not after the 30s TTL

      await notifyAfterCommit({
        type: 'ACCOUNT_DISABLED', title: 'Account Disabled',
        message: `User ${user.fullName} (${user.username}) has been disabled.`,
        targetUserId: user.username, forRole: 'ADMIN', createdBy: ctx.userId,
      });
      await notifyAfterCommit({
        type: 'ACCOUNT_DISABLED', title: 'Your Account Has Been Disabled',
        message: `Your account has been disabled. Please contact an administrator.`,
        targetUserId: user.username, forUserId: user.username, createdBy: ctx.userId,
      });
    });
  },

  /**
   * Every refusal Lock can give from the request alone (operator 2026-12-02):
   * an ENABLED account only, never a SUPER_ADMIN (lockout-exempt — a lock would
   * lift at its next sign-in anyway), never your own account, and the hierarchy
   * guard first. The route runs it BEFORE the LOCK_USER signature (D03-09);
   * lock() runs it again. Returns the row.
   */
  async assertCanLock(id: string, callerSub: string, callerRole: string) {
    const user = await userRepository.findByIdFull(id);
    if (!user) throw new NotFoundError('User not found');
    if (id === callerSub) throw new ValidationError('You cannot lock your own account');
    if (user.role === 'SUPER_ADMIN') throw new ForbiddenError('A Super Admin account cannot be locked');
    await assertCanManageTarget(callerRole, user.role);
    if (user.status !== 'ENABLED') {
      throw new AppError(409, 'ACCOUNT_NOT_LOCKABLE', `Only an enabled account can be locked (this one is ${user.status}).`);
    }
    return user;
  },

  /**
   * An administrator locks an account (operator 2026-12-02). It stays LOCKED
   * until an administrator unlocks it, like a lock from failed attempts — the
   * sign-in answer is the same ("Your account is locked. Contact
   * administrator."); the audit trail tells them apart (ACCOUNT_LOCKED_BY_ADMIN
   * with the reason, vs ACCOUNT_LOCKED). The change and its audit row commit
   * together; the sessions end and the auth cache is evicted after the commit,
   * then the usual lock notifications go out.
   */
  async lock(id: string, ctx: RequestContext, reason: string) {
    const why = changeReason(reason);
    const user = await userService.assertCanLock(id, ctx.userSub, ctx.userRole);

    await userRepository.updateAudited(id, { status: 'LOCKED', lockedAt: new Date(), updatedBy: ctx.userId }, (tx) => auditLog({
      userId: ctx.userId, userRole: ctx.userRole, action: 'ACCOUNT_LOCKED_BY_ADMIN',
      targetType: 'user', targetId: id,
      beforeValue: { username: user.username, fullName: user.fullName, status: user.status },
      afterValue: { username: user.username, fullName: user.fullName, status: 'LOCKED' },
      reason: why,
      signatureMeaning: 'User account locked by administrator',
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    }, tx));
    await userRepository.terminateSessions(id, 'account_locked');
    invalidateUserAuthCache(id); // revoke access immediately, not after the 30s TTL

    await notifyAfterCommit({
      type: 'ACCOUNT_LOCKED', title: 'Account Locked',
      message: `User ${user.fullName} (${user.username}) has been locked by ${ctx.userId}.`,
      targetUserId: user.username, forRole: 'ADMIN', createdBy: ctx.userId,
    });
    await notifyAfterCommit({
      type: 'ACCOUNT_LOCKED', title: 'Your Account Has Been Locked',
      message: 'Your account has been locked by an administrator. Please contact an administrator.',
      targetUserId: user.username, forUserId: user.username, createdBy: ctx.userId,
    });
    dispatchNotification({
      eventType: 'USER_LOCKED',
      context: {},
      variables: {
        username: user.username, fullName: user.fullName ?? user.username,
        // Not a failed-attempts lock: the counter is not the cause, so it is not reported.
        reason: `Locked by administrator ${ctx.userId}: ${why}`, failedAttempts: 'N/A',
        ipAddress: ctx.ipAddress ?? 'N/A', timestamp: new Date().toISOString(),
      },
    }).catch(err => userLog.warn({ err }, 'Account-locked notification dispatch failed'));
  },

  /**
   * Every refusal unlock() can give from the request alone, run by the route
   * BEFORE the UNLOCK_USER signature (D03-09) and again by unlock(). A company-
   * directory account (2026-12-02) needs no temporary password — its password
   * belongs to the directory — so one is required only for the other accounts.
   * With `callerRole` (the route) the hierarchy guard runs FIRST, so a caller
   * cannot learn anything about an account above them from a 400 / 409.
   */
  async assertCanUnlock(id: string, newPassword: string | undefined, callerRole?: string): Promise<{ directoryManaged: boolean }> {
    const user = await userRepository.findByIdFull(id);
    if (!user) throw new NotFoundError('User not found');
    if (callerRole !== undefined) await assertCanManageTarget(callerRole, user.role);
    if (await isDirectoryManagedNow(user)) return { directoryManaged: true };
    if (!newPassword) throw new ValidationError('A temporary password is required to unlock this account');
    // Administrator-set temporary passwords are held to the same configured
    // complexity policy as create()/self-service change. The route's minLength 8
    // is not the policy — it's a floor. (History reuse is deliberately not checked
    // here: the target is forced to change this password at next login anyway.)
    await validatePasswordPolicy(newPassword, user.username);
    return { directoryManaged: false };
  },

  /**
   * Refuse to set a company-directory account's password (2026-12-02, operator
   * decision B: 409 PASSWORD_MANAGED_BY_DIRECTORY) — run by the reset routes
   * BEFORE their signature (D03-09) and again by the writes. With `callerRole`
   * the hierarchy guard runs first (no 409 about an account above the caller).
   */
  async assertPasswordSettable(id: string, callerRole?: string) {
    const user = await userRepository.findByIdFull(id);
    if (!user) throw new NotFoundError('User not found');
    if (callerRole !== undefined) await assertCanManageTarget(callerRole, user.role);
    // A LOCKED account leaves its lock only through Unlock (2026-12-02), checked
    // before the directory rule: Unlock is what the administrator can do next.
    assertNotLocked(user);
    await assertNotDirectoryManaged(user);
  },

  /**
   * WAPT-07 (2026-12-16): a reset request is decided (approve OR reject) only by someone who may manage its account,
   * checked BEFORE the signature (D03-09); the reject used to find it out only after the password.
   */
  async assertResetRequestReachable(requestId: string, callerRole: string) {
    const resetRequest = await userRepository.findResetRequestById(requestId);
    if (!resetRequest) throw new NotFoundError('Reset request not found');
    const user = await userRepository.findById(resetRequest.userId);
    if (!user) throw new NotFoundError('User not found');
    await assertCanManageTarget(callerRole, (user as any).role);
  },

  async assertResetRequestApprovable(requestId: string, callerRole?: string) {
    const resetRequest = await userRepository.findResetRequestById(requestId);
    if (!resetRequest) throw new NotFoundError('Reset request not found');
    await userService.assertPasswordSettable(resetRequest.userId, callerRole);
  },

  async unlock(id: string, newPassword: string | undefined, ctx: RequestContext, reason: string, inTx?: InCallerTx): Promise<{ directoryManaged: boolean }> {
    const why = changeReason(reason);
    const user = await userRepository.findByIdFull(id);
    if (!user) throw new NotFoundError('User not found');
    await assertCanManageTarget(ctx.userRole, (user as any).role);

    // A company-directory account (2026-12-02, operator decision B): the lock is
    // cleared and nothing else. Its password belongs to the directory, so no
    // local temporary password is issued and no change is forced — that hash
    // was ignored at sign-in while LDAP is on, and the forced change it came
    // with could never be completed.
    // 2026-12-02: on both paths the change and its ACCOUNT_UNLOCKED row commit
    // together (the row used to be written after the commit, on its own); the
    // sessions and the auth cache are dealt with after the commit, as before.
    if ((await userService.assertCanUnlock(id, newPassword)).directoryManaged) {
      await userRepository.clearLock(id, ctx.userId, (tx) => auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'ACCOUNT_UNLOCKED',
        targetType: 'user', targetId: id,
        beforeValue: { username: user.username, fullName: user.fullName, status: user.status, failedLoginAttempts: user.failedLoginAttempts, lockedAt: user.lockedAt, lockoutUntil: user.lockoutUntil },
        afterValue: { username: user.username, fullName: user.fullName, status: 'ENABLED', failedLoginAttempts: 0, lockedAt: null, lockoutUntil: null, passwordManagedBy: 'company directory' },
        reason: why,
        signatureMeaning: 'User account unlocked by administrator (company-directory account: password unchanged)',
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx), inTx?.tx);
      // Same compromise-response as below: no session survives an unlock.
      await afterCommit(inTx, async () => {
          await userRepository.terminateSessions(id, 'account_unlocked');
          invalidateUserAuthCache(id);
        });
        return { directoryManaged: true };
      }
      // assertCanUnlock above refused a missing temporary password and held it to
      // the configured policy.
      const newHash = await hashPassword(newPassword as string);
      const passwordExpiresAt = await userRepository.getPasswordExpiresAt();

      await userRepository.unlockUser(id, newHash, passwordExpiresAt, ctx.userId, (tx) => auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'ACCOUNT_UNLOCKED',
        targetType: 'user', targetId: id,
        beforeValue: { username: user.username, fullName: user.fullName, status: user.status, failedLoginAttempts: user.failedLoginAttempts },
        afterValue: { username: user.username, fullName: user.fullName, status: 'ENABLED', failedLoginAttempts: 0, forcePasswordChange: true, isTemporaryPassword: true },
        reason: why,
        signatureMeaning: 'User account unlocked by administrator with temporary password',
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx), inTx?.tx);
      // Compromise-response: evict any live sessions/JWTs held for this user so a
      // stolen session can't survive the reset (mirrors disable()).
      await afterCommit(inTx, async () => {
        await userRepository.terminateSessions(id, 'account_unlocked');
        invalidateUserAuthCache(id);
      });
      return { directoryManaged: false };
    },

    async resetPassword(id: string, newPassword: string, ctx: RequestContext, reason: string, inTx?: InCallerTx) {
      const why = changeReason(reason);
      const user = await userRepository.findByIdFull(id);
      if (!user) throw new NotFoundError('User not found');
      await assertCanManageTarget(ctx.userRole, (user as any).role);
      // Unlock is the only way out of a lock (2026-12-02): a reset would lift it.
      assertNotLocked(user);
      // A company-directory account's password is the directory's (2026-12-02).
      await assertNotDirectoryManaged(user);
      // Same policy parity as unlock()/create() — see note in unlock().
      await validatePasswordPolicy(newPassword, user.username);

      const newHash = await hashPassword(newPassword);
      const passwordExpiresAt = await userRepository.getPasswordExpiresAt();

      // 2026-12-02: the reset and its PASSWORD_RESET row commit together.
      await userRepository.resetPassword(id, newHash, passwordExpiresAt, ctx.userId, (tx) => auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'PASSWORD_RESET',
        targetType: 'user', targetId: id,
        beforeValue: { username: user.username, fullName: user.fullName, status: user.status },
        afterValue: { status: 'ENABLED', forcePasswordChange: true, isTemporaryPassword: true },
        reason: why,
        signatureMeaning: 'Administrator reset user password',
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx), inTx?.tx);
      // Compromise-response: evict any live sessions/JWTs held for this user so a
      // stolen session can't survive the reset (mirrors disable()).
      await afterCommit(inTx, async () => {
        await userRepository.terminateSessions(id, 'password_reset');
        invalidateUserAuthCache(id);
    });
  },

  /**
   * AZ-05 (security audit 2026-12-10): the list and its count apply `hiddenAccountRoles`, like every other read of
   * an account. Anyone can file a forgot-password request in a SUPER_ADMIN's name without signing in, and the
   * ADMIN list then showed that account's name, e-mail and department. A request whose account is gone is kept
   * (there is no identity left to show).
   */
  async listResetRequests(callerRole?: string) {
    const hidden = hiddenAccountRoles(callerRole);
    const allRequests = await userRepository.findResetRequests();
    // PasswordResetRequest.userId is a UUID FK to User.id. Previously this
    // looked the IDs up via findUsersByUsernames(), which always missed —
    // so the API returned the UUID in the `userId` field and the operator UI
    // showed the raw UUID instead of the employee/user ID.
    const userIds = [...new Set(allRequests.map((r: any) => r.userId))] as string[];
    const users = userIds.length > 0 ? await userRepository.findUsersByIds(userIds) : [];
    const userMap = new Map(users.map((u: any) => [u.id, u]));
    const requests = allRequests.filter((r: any) => !hidden.includes((userMap.get(r.userId) as any)?.role));
    // 2026-12-02: say which requests are for a company-directory account (their
    // approval is refused); the LDAP config is read only when one could be.
    const ldapConfig = users.some((u: any) => u.authSource === 'ldap') ? await ldapService.getConfig() : { enabled: false };
    // WAPT-07 (2026-12-16): a request for an account the caller may not manage (a peer ADMIN's, for an ADMIN) is
    // refused, approve AND reject; the page says so instead of offering both. Same rule as the decision's own check.
    const canReach = callerRole ? await accountReachFor(callerRole) : () => true;

    return {
      data: requests.map((request: any) => {
        const user = userMap.get(request.userId) as any;
        return {
          ...request,
          // Surface the username (employee ID) as `userId` for display.
          // The PasswordResetRequest's own `id` is used to address the
          // request on the process endpoint, so we don't need to expose the
          // user UUID to the operator UI.
          userId: user?.username ?? request.userId,
          userFullName: user?.fullName ?? user?.username ?? request.userId,
          userEmail: user?.email ?? '',
          userDepartment: user?.department ?? '',
          directoryManaged: user ? isDirectoryManaged(user, ldapConfig) : false,
          // 2026-12-02: a LOCKED account's request cannot be approved (Unlock is
          // the only way out of a lock); the page offers Reject and says so.
          accountLocked: user?.status === 'LOCKED',
          outOfReach: user ? !canReach(user.role) : false,
        };
      }),
    };
  },

  async getPendingResetRequestCount(callerRole?: string) {
    return { count: await userRepository.countPendingResetRequests(hiddenAccountRoles(callerRole)) };
  },

  async processResetRequest(id: string, action: 'approve' | 'reject', newPassword: string | undefined, notesIn: string | undefined, ctx: RequestContext) {
    // Decision remarks (THE remarks rule, >= 3 after trimming), checked again for
    // any caller other than the route; the trimmed text is stored and audited.
    const notes = requireRemark(notesIn, { kind: 'remark' });
    const resetRequest = await userRepository.findResetRequestById(id);
    if (!resetRequest) throw new NotFoundError('Reset request not found');
    if (resetRequest.status !== 'PENDING') throw new ValidationError('Reset request has already been processed');

    // PasswordResetRequest.userId is a UUID FK to User.id. The previous code
    // passed that UUID to findByUsername(), which always missed → approve
    // always returned 404 ("User not found"). It also wrote that UUID into
    // notification.targetUserId / forUserId columns (both VarChar(50)
    // expecting username), which both
    //   (a) leaked a UUID into the admin-facing notification message, and
    //   (b) prevented the recipient from ever seeing the notification —
    //       the in-app visibility filter (notification.service.ts:30)
    //       requires forUserId === currentUsername, and a UUID never
    //       matches.
    // Resolve to the User row by id, then propagate user.username
    // everywhere downstream.
    const user = await userRepository.findById(resetRequest.userId);
    if (!user) throw new NotFoundError('User not found');
    // Same hierarchy guard as resetPassword/unlock/update/disable/enable: an
    // approval sets an attacker-chosen password on the target, so a lower-privilege
    // caller must not be able to process (approve OR reject) a reset request for a
    // higher-privilege user (e.g. ADMIN taking over a SUPER_ADMIN account).
    await assertCanManageTarget(ctx.userRole, (user as any).role);

    if (action === 'approve') {
      // A company-directory account's password is the directory's (2026-12-02):
      // approving would write a local hash nobody signs in with. Reject instead.
      await userService.assertPasswordSettable(user.id);
      if (!newPassword) throw new ValidationError('New password is required');
      // Was a bare `length < 8` check, which ignored the configured policy —
      // same parity fix as unlock()/resetPassword().
      await validatePasswordPolicy(newPassword, user.username);

      const newHash = await hashPassword(newPassword);
      const passwordExpiresAt = await userRepository.getPasswordExpiresAt();

      // 2026-12-02: the approval and its audit row commit together.
      await userRepository.approveResetRequest(id, user.id, newHash, passwordExpiresAt, ctx.userId, notes, (tx) => auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'PASSWORD_RESET_REQUEST_APPROVED',
        targetType: 'user', targetId: user.id,
        // 2026-12-01: the approver's remarks were stored on the request but never
        // reached the audit trail.
        afterValue: { requestId: id, username: user.username, notes },
        reason: notes,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx));
      // 2026-12-04: the same compromise-response as resetPassword() (and the admin
      // request's Forgot Password approval, which goes through it): no session
      // survives a new password, and the 30 s auth cache does not keep the old flags.
      await userRepository.terminateSessions(user.id, 'password_reset');
      invalidateUserAuthCache(user.id);

      await notifyAfterCommit({
        type: 'PASSWORD_RESET_APPROVED', title: 'Password Reset Approved',
        message: `Password reset request for ${user.username} has been approved.`,
        targetUserId: user.username, forRole: 'ADMIN', createdBy: ctx.userId,
      });
      await notifyAfterCommit({
        type: 'PASSWORD_RESET_APPROVED', title: 'Password Reset Approved',
        message: `Your password reset request has been approved. Please login with your new temporary password.`,
        targetUserId: user.username, forUserId: user.username, createdBy: ctx.userId,
      });

      return { message: 'Password reset approved and new password set.' };
    } else {
      // 2026-12-02: the decision and its audit row commit together.
      await userRepository.rejectResetRequest(id, ctx.userId, notes, (tx) => auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'PASSWORD_RESET_REQUEST_REJECTED',
        targetType: 'password_reset_request', targetId: id,
        afterValue: { username: user.username, notes },
        reason: notes,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx));

      await notifyAfterCommit({
        type: 'PASSWORD_RESET_REJECTED', title: 'Password Reset Rejected',
        message: `Your password reset request has been rejected. Please contact an administrator.`,
        targetUserId: user.username, forUserId: user.username, createdBy: ctx.userId,
      });

      return { message: 'Password reset request rejected.' };
    }
  },
};
