import { sanitizeStrings } from "../../lib/sanitize.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestContext } from '../../types/context.js';
import { auditLog } from '../../lib/audit.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import { isPasswordExpired } from '../../lib/password-expiry.js';
import { ldapService } from '../ldap/ldap.service.js';
import { signToken, signVerificationToken, verifyToken } from '../../lib/jwt.js';
import { AppError, NotFoundError, ValidationError, ConflictError } from '../../lib/errors.js';
import { GENERATED_PHOTO_NAME } from '../../lib/photo-orphan-sweep.js';
import { assertDepartmentForEdit } from '../../lib/department.js';
import { authRepository } from './auth.repository.js';
import { notifyAfterCommit } from '../../lib/notify-after-commit.js';
import { dispatchNotification } from '../notification-delivery/notification-dispatcher.js';
import { invalidateSessionAuthCache, invalidateUserAuthCache } from '../../plugins/auth.js';
import { getLogger } from '../../lib/logger.js';
import { resolveTabletAccess, tabletLoginAllowed } from '../../lib/tablet-access.js';
import { checkUserPassword, countsTowardLock, assertNotDirectoryManaged, isDirectoryManagedNow, DUMMY_HASH } from './password-check.js';

/**
 * The sign-in answer for a locked account (operator decision 2026-12-02): the same
 * whether failed attempts or an administrator locked it — it used to name failed
 * attempts, wrong after an administrator's Lock. Only after the password is proven
 * (F7), so it discloses nothing to a caller without it.
 */
export const ACCOUNT_LOCKED_MESSAGE = 'Your account is locked. Contact administrator.';

/** Log type 7 — who logged in, who was refused, who was locked out. */
const authLog = getLogger('auth', 'security');

/*
 * A change never commits without its audit row (2026-12-03, the auth half of the
 * 2026-12-02 rule). The lock, the password-expiry flag, a forced logout, a new
 * session, a logout, a profile edit, a password change and a forgot-password
 * request each write their data AND `auditLog(entry, tx)` in ONE transaction
 * (`authRepository.transaction`, the repository writes given its `tx`): they used
 * to commit and then audit on their own, so a failed audit write left a committed
 * change with no §11 record. Inside each transaction the data writes come first
 * and the audit row last (lock order: the row, then the audit chain). The auth
 * caches are evicted only AFTER the commit: evicted inside, a concurrent request
 * could re-read the old row and cache it again for 30 s.
 */

/**
 * Record a failed password verification and apply the account-lockout policy.
 * Shared by login AND the re-authentication surface (reauth-check.ts + /verify)
 * so a reauth password-guessing attack counts toward the SAME lockout as login.
 * Closes the 2026-07-09 security-review gap where a holder of a valid session
 * could grind the password via reauth without the account ever locking.
 *
 * SUPER_ADMIN is EXEMPT from account lockout (and from password expiry) — a
 * deliberate policy decision so the one all-powerful account can never be locked
 * out of the system. Its only online defence is the login rate limit. Returns
 * whether the account is now LOCKED. Emits the ACCOUNT_LOCKED audit + notifications
 * only when the threshold trips; the caller owns its own action-specific audit
 * (LOGIN_FAILED / reauth) for the non-locking case.
 *
 * 2026-12-02 (operator decision, a FIXED rule — not a setting): a lock never
 * expires. It used to read `login-security` (lockoutType TEMPORARY by default,
 * lockoutDurationMinutes) and stamp `lockoutUntil`, after which the next
 * correct password silently re-ENABLED the account. Now the account stays
 * LOCKED until an administrator acts — Unlock, Reset Password, an approved
 * password-reset request or an approved Unlock admin request — and no
 * `lockoutUntil` is written. The column stays (no migration); those admin paths
 * still clear it, and login ignores whatever an older lock left there.
 */
export async function applyFailedPasswordAttempt(
  user: { id: string; username: string; fullName: string | null; role: string; failedLoginAttempts: number },
  ip: string,
  userAgent: string | undefined,
): Promise<{ locked: boolean }> {
  if (user.role === 'SUPER_ADMIN') return { locked: false };

  const passwordPolicy = await authRepository.getPasswordPolicyConfig();
  const maxAttempts = (passwordPolicy.maxFailedAttempts as number) ?? 5;
  const newAttempts = user.failedLoginAttempts + 1;

  if (newAttempts < maxAttempts) {
    await authRepository.updateUser(user.id, { failedLoginAttempts: newAttempts });
    return { locked: false };
  }

  // The attempt is counted on its own commit first, exactly as below the
  // threshold: the lockout keeps counting even when the lock's audit row cannot
  // be written, and the next wrong attempt re-trips the threshold. The LOCK and
  // its ACCOUNT_LOCKED row then commit together (2026-12-03) — a locked account
  // always has the record of why.
  await authRepository.updateUser(user.id, { failedLoginAttempts: newAttempts });
  await authRepository.transaction(async (tx) => {
    await authRepository.updateUser(user.id, { status: 'LOCKED', lockedAt: new Date() }, tx);
    await auditLog({
      userId: user.username, userRole: user.role, action: 'ACCOUNT_LOCKED',
      targetType: 'user', targetId: user.id,
      afterValue: { username: user.username, fullName: user.fullName },
      ipAddress: ip, userAgent,
    }, tx);
  });
  invalidateUserAuthCache(user.id);
  await notifyAfterCommit({
    type: 'ACCOUNT_LOCKED', title: 'Account Locked',
    message: `User ${user.fullName} (${user.username}) has been locked due to multiple failed login attempts.`,
    targetUserId: user.username, forRole: 'ADMIN',
  });
  await notifyAfterCommit({
    type: 'ACCOUNT_LOCKED', title: 'Your Account Has Been Locked',
    message: `Your account has been locked due to multiple failed login attempts. Please contact an administrator.`,
    targetUserId: user.username, forUserId: user.username,
  });
  dispatchNotification({
    eventType: 'USER_LOCKED',
    context: {},
    variables: {
      username: user.username, fullName: user.fullName ?? user.username,
      reason: 'Multiple failed login attempts', failedAttempts: String(newAttempts),
      ipAddress: ip ?? 'N/A', timestamp: new Date().toISOString(),
    },
  }).catch(err => authLog.warn({ err }, 'Account-locked notification dispatch failed'));

  return { locked: true };
}

/**
 * An account status the SYSTEM changes at sign-in, after the password has been
 * proven (2026-12-04): a Super Admin's lock or expired status is lifted (they are
 * exempt from both), and an EXPIRED account signing in with its temporary
 * password is re-enabled (the forced change follows). The change and its audit
 * row commit together, in their own transaction — like PASSWORD_EXPIRED, it
 * stands even when the sign-in is then refused. The actor is the user signing in;
 * the signature meaning says the system made the change.
 */
async function recordLoginStatusChange(
  user: { id: string; username: string; fullName: string | null; role: string },
  ip: string,
  userAgent: string | undefined,
  change: {
    data: Record<string, unknown>;
    action: 'ACCOUNT_AUTO_UNLOCKED' | 'ACCOUNT_EXPIRY_AUTO_CLEARED' | 'ACCOUNT_ENABLED_AT_LOGIN';
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    signatureMeaning: string;
  },
): Promise<void> {
  await authRepository.transaction(async (tx) => {
    await authRepository.updateUser(user.id, change.data, tx);
    await auditLog({
      userId: user.username, userRole: user.role, action: change.action,
      targetType: 'user', targetId: user.id,
      beforeValue: { username: user.username, fullName: user.fullName, ...change.before },
      afterValue: { username: user.username, fullName: user.fullName, ...change.after },
      signatureMeaning: change.signatureMeaning,
      ipAddress: ip, userAgent,
    }, tx);
  });
  invalidateUserAuthCache(user.id);
}

export const authService = {
  async login(username: string, password: string, ip: string, userAgent: string | undefined, force?: boolean, client?: 'web' | 'tablet') {
    let user = await authRepository.findUserByUsername(username);
    if (!user) {
      // Try LDAP auto-provisioning if enabled
      try {
        const ldapConfig = await ldapService.getConfig();
        if (ldapConfig.enabled) {
          const ldapResult = await ldapService.authenticateUser(username, password);
          if (ldapResult) {
            user = await ldapService.provisionUser(username, ldapResult, ldapConfig) as any;
            // LDAP user auto-provisioned
            // Skip to session creation (user is already authenticated via LDAP bind)
          }
        }
      } catch (ldapErr: any) {
        authLog.error({ err: ldapErr }, 'LDAP auto-provision failed');
      }

      if (!user) {
        await verifyPassword(password, DUMMY_HASH);
        // Audit API-1: unified error — do not reveal whether the user exists
        throw new AppError(401, 'INVALID_CREDENTIALS', 'User ID or password is incorrect.');
      }
    }

    // Audit 2026-09-24 (F7): account STATE used to be checked here, BEFORE the
    // password — so any password at all answered 403 ACCOUNT_LOCKED /
    // ACCOUNT_DISABLED / PASSWORD_EXPIRED for a real account and 401 for an
    // unknown one, which is the user-enumeration API-1 set out to close. The
    // state checks now run only after the password has verified (see below):
    // a caller who has proved the password may learn the account's state;
    // nobody else may.

    // The password decision — directory bind for LDAP-sourced users, local hash
    // otherwise — is checkUserPassword (password-check.ts, 2026-12-02), the SAME
    // function every re-authentication uses, so the two can never disagree about
    // whose password counts. Login maps its outcomes exactly as it always has:
    //  - directory refusal → the unified 401, no attempt counted (Audit API-1:
    //    do not distinguish LDAP vs local credential failure);
    //  - directory error (or a failed attribute sync) → 401 LDAP_ERROR;
    //  - SECURITY (audit C1): a sentinel-hash user has NO local password and is
    //    refused unless a bind succeeded THIS request (LDAP off, or a SUPER_ADMIN,
    //    whom the directory branch deliberately excludes) — the sentinel is never
    //    a free pass;
    //  - a wrong local password → the shared lockout policy below.
    const check = await checkUserPassword(user, password);
    if (check.ok && check.via === 'directory') {
      try {
        await ldapService.syncUserAttributes(user.id, check.ldapResult, check.ldapConfig);
      } catch (err: any) {
        authLog.error({ err }, 'LDAP authentication failed');
        throw new AppError(401, 'LDAP_ERROR', 'LDAP authentication failed. Contact administrator.');
      }
    }
    if (!check.ok && check.reason === 'DIRECTORY_ERROR') {
      // (checkUserPassword has already logged the directory's error.)
      throw new AppError(401, 'LDAP_ERROR', 'LDAP authentication failed. Contact administrator.');
    }
    if (!check.ok && (check.reason === 'DIRECTORY_REFUSED' || check.reason === 'NO_LOCAL_PASSWORD')) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'User ID or password is incorrect.');
    }

    const valid = check.ok;
    if (!valid) {
      // Shared lockout policy. SUPER_ADMIN is exempt (applyFailedPasswordAttempt
      // returns locked:false for it), so a SUPER_ADMIN just gets a LOGIN_FAILED and
      // can always retry. All other roles lock after maxFailedAttempts.
      //
      // F7: an account that is ALREADY locked / disabled / expired takes no
      // further attempt bookkeeping and answers the same 401 as a wrong password
      // on a healthy account — re-locking or announcing the lock here would tell
      // a caller without the password that the account exists and what state it
      // is in. A healthy account that crosses the threshold on THIS attempt is
      // told so: that message is the lockout itself, not a disclosure of prior
      // state.
      const { locked } = user.status === 'ENABLED'
        ? await applyFailedPasswordAttempt(user, ip, userAgent)
        : { locked: false };
      if (locked) {
        // ONE sign-in answer for every lock, whatever its cause (operator 2026-12-02);
        // the audit trail tells them apart (ACCOUNT_LOCKED vs ACCOUNT_LOCKED_BY_ADMIN).
        throw new AppError(403, 'ACCOUNT_LOCKED', ACCOUNT_LOCKED_MESSAGE);
      }

      await auditLog({
        userId: user.username, userRole: user.role, action: 'LOGIN_FAILED',
        targetType: 'user', targetId: user.id,
        afterValue: { username: user.username, fullName: user.fullName },
        ipAddress: ip, userAgent,
      });

      // Audit API-1: unified error; Audit API-2: do not expose attemptsRemaining in response
      // (audit log above already records the attempt count server-side for admin review)
      throw new AppError(401, 'INVALID_CREDENTIALS', 'User ID or password is incorrect.');
    }

    // Account status — only now, with the password proven (F7, see above).
    // SUPER_ADMIN is lockout-exempt and auto-unlocks — it can never be locked
    // out of the system. Every other LOCKED account stays locked until an
    // administrator unlocks it (2026-12-02, see applyFailedPasswordAttempt):
    // the old "lockoutUntil has passed → re-ENABLE" branch is gone, so a lock
    // stamped with a lockoutUntil before this change does not lift either.
    // 2026-12-04: each automatic status change below is written with its own audit
    // row in ONE transaction (they used to change the account with no record).
    // Like PASSWORD_EXPIRED below, the change stands even when this sign-in is
    // then refused (tablet access, session conflict), so it is not part of the
    // session's transaction.
    if (user.status === 'LOCKED') {
      if (user.role === 'SUPER_ADMIN') {
        // Auto-unlock SUPER_ADMIN accounts
        await recordLoginStatusChange(user, ip, userAgent, {
          data: { status: 'ENABLED', failedLoginAttempts: 0, lockoutUntil: null, lockedAt: null },
          action: 'ACCOUNT_AUTO_UNLOCKED',
          before: { status: 'LOCKED', failedLoginAttempts: user.failedLoginAttempts, lockedAt: user.lockedAt, lockoutUntil: user.lockoutUntil },
          after: { status: 'ENABLED', failedLoginAttempts: 0, lockedAt: null, lockoutUntil: null },
          signatureMeaning: 'System unlocked the Super Admin account at sign-in (Super Admin accounts are exempt from lockout)',
        });
        user.status = 'ENABLED';
      } else {
        throw new AppError(403, 'ACCOUNT_LOCKED', ACCOUNT_LOCKED_MESSAGE);
      }
    }

    if (user.status === 'DISABLED') {
      throw new AppError(403, 'ACCOUNT_DISABLED', 'Your account has been disabled. Contact administrator.');
    }

    if (user.status === 'EXPIRED') {
      if (user.role === 'SUPER_ADMIN') {
        // Auto-recover SUPER_ADMIN from EXPIRED status
        await recordLoginStatusChange(user, ip, userAgent, {
          data: { status: 'ENABLED', forcePasswordChange: false },
          action: 'ACCOUNT_EXPIRY_AUTO_CLEARED',
          before: { status: 'EXPIRED', forcePasswordChange: user.forcePasswordChange },
          after: { status: 'ENABLED', forcePasswordChange: false },
          signatureMeaning: 'System cleared the expired status of the Super Admin account at sign-in (Super Admin accounts are exempt from password expiry)',
        });
        user.status = 'ENABLED';
        user.forcePasswordChange = false;
      } else if (user.isTemporaryPassword && user.forcePasswordChange) {
        await recordLoginStatusChange(user, ip, userAgent, {
          data: { status: 'ENABLED' },
          action: 'ACCOUNT_ENABLED_AT_LOGIN',
          before: { status: 'EXPIRED', isTemporaryPassword: true, forcePasswordChange: true },
          after: { status: 'ENABLED', isTemporaryPassword: true, forcePasswordChange: true },
          signatureMeaning: 'System enabled the account at sign-in with its temporary password; the user must change it before continuing',
        });
        user.status = 'ENABLED';
      } else {
        throw new AppError(403, "PASSWORD_EXPIRED", "Your password has expired. Contact an administrator to reset your password.");
      }
    }

    // A directory sign-in (2026-12-02, operator decision B): the password belongs
    // to the company directory (password-check.ts isDirectoryManaged), so the
    // app's expiry and forced-change rules do not apply to it — the directory
    // has its own. The stored forcePasswordChange / isTemporaryPassword flags are
    // left as they are (the auth plugin skips its gates for such an account too)
    // and are reported false, so neither the web nor the tablet sends the user
    // to a change-password page that would only refuse them.
    const directorySignIn = check.ok && check.via === 'directory';

    // Check password expiry (derived from passwordChangedAt + live policy,
    // floored at policy save time). SUPER_ADMIN is exempt — same posture as
    // the auto-unlock / auto-recover / lockout-exempt branches above. This
    // weakens 21 CFR Part 11 §11.10(g) for privileged accounts; documented
    // trade-off per user request 2026-05-25. The legacy `passwordExpiresAt`
    // column is a frozen-at-write snapshot and is no longer authoritative.
    const policyRow = user.role === 'SUPER_ADMIN' || directorySignIn
      ? null
      : await authRepository.getPasswordPolicyRow();
    const expiryDays = (policyRow?.configValue as { passwordExpiryDays?: number } | null)?.passwordExpiryDays;
    if (user.role !== 'SUPER_ADMIN' && !directorySignIn
        && isPasswordExpired(user.passwordChangedAt, user.createdAt, expiryDays, policyRow?.updatedAt ?? null)
        && !user.forcePasswordChange) {
      // Its own transaction, not the session's: the flag (with its row) stands
      // even when this sign-in is then refused (tablet access, session conflict).
      await authRepository.transaction(async (tx) => {
        await authRepository.updateUser(user.id, { forcePasswordChange: true }, tx);
        await auditLog({
          userId: user.username, userRole: user.role, action: 'PASSWORD_EXPIRED',
          targetType: 'user', targetId: user.id,
          afterValue: { username: user.username, fullName: user.fullName },
          signatureMeaning: 'System detected expired password at login',
          ipAddress: ip, userAgent,
        }, tx);
      });
      invalidateUserAuthCache(user.id);
      user.forcePasswordChange = true;
    }

    // Tablet access — decided BEFORE the session check (2026-10-13). The tablet
    // used to learn it was refused only AFTER signing in, and its SESSION_CONFLICT
    // auto-retry signs in with force:true — so a role refused on the tablet still
    // ended that user's web session. Checked only after the password has been
    // proven, like the account-state checks above, so it discloses nothing to a
    // caller without the password. Same rule as GET /tablet-access/my-features.
    if (client === 'tablet' && !tabletLoginAllowed(await resolveTabletAccess(user.role))) {
      await auditLog({
        userId: user.username, userRole: user.role, action: 'LOGIN_FAILED',
        targetType: 'user', targetId: user.id,
        afterValue: { username: user.username, fullName: user.fullName, reason: 'TABLET_ACCESS_DENIED' },
        ipAddress: ip, userAgent,
      });
      throw new AppError(403, 'TABLET_ACCESS_DENIED', "You don't have access to log in on the tablet.");
    }

    // Check for existing sessions (same account, different location)
    const existingSessions = await authRepository.findActiveSessions(user.id);
    if (existingSessions.length > 0) {
      if (!force) {
        // Return session conflict — let the user decide
        const oldSession = existingSessions[0];
        const err = new AppError(409, 'SESSION_CONFLICT', 'An active session already exists for this account.');
        // API-14 (security assessment 2026-08-17): the other session's IP address
        // is NOT returned. The timestamps are enough for the legitimate user to
        // recognise their own session ("yes, that was me this morning") and decide
        // whether to force it out; the IP only adds value to someone who is NOT
        // that user — e.g. a credential-stuffer learning where the real account
        // holder works. The full detail (including IP) still reaches the audit
        // trail via the session row and the FORCED_LOGOUT entry, so nothing is
        // lost for an inspector.
        (err as any).activeSession = {
          loginTime: oldSession.createdAt.toISOString(),
          lastActiveAt: oldSession.lastActiveAt.toISOString(),
        };
        throw err;
      }

      // force=true: terminate existing sessions and proceed. Their own
      // transaction with FORCED_LOGOUT, separate from the new session's (as
      // before: the old sessions stay ended if this sign-in then fails).
      const { sessionIds: endedIds } = await authRepository.transaction(async (tx) => {
        const ended = await authRepository.terminateActiveSessions(user.id, 'new_login', tx);
        await auditLog({
          userId: user.username, userRole: user.role, action: 'FORCED_LOGOUT',
          targetType: 'session', targetId: existingSessions.map((s: any) => s.id).join(','),
          afterValue: { username: user.username, fullName: user.fullName },
          signatureMeaning: 'Previous sessions terminated by user on new login',
          ipAddress: ip, userAgent,
        }, tx);
        return ended;
      });
      for (const id of endedIds) invalidateSessionAuthCache(id);
    }

    // Create session: the session, the counter reset / last login and
    // LOGIN_SUCCESS commit together. The token is signed inside, so a signing
    // failure leaves no session behind either.
    const sessionCfg = await authRepository.getSessionConfig();
    const sessionDurationHours = sessionCfg.sessionDurationHours ?? 8;
    const token = await authRepository.transaction(async (tx) => {
      const created = await authRepository.createSession(user.id, ip, userAgent, sessionDurationHours, tx);
      const signed = await signToken({
        sub: user.id, username: user.username, role: user.role, sessionId: created.id,
      }, sessionDurationHours);
      await authRepository.updateUser(user.id, { failedLoginAttempts: 0, lastLogin: new Date(), lockoutUntil: null }, tx);
      await auditLog({
        userId: user.username, userRole: user.role, action: 'LOGIN_SUCCESS',
        targetType: 'user', targetId: user.id,
        afterValue: { username: user.username, fullName: user.fullName },
        signatureMeaning: 'User authenticated with username and password',
        ipAddress: ip, userAgent, sessionId: created.id,
      }, tx);
      return signed;
    });
    invalidateUserAuthCache(user.id);

    // Dispatch USER_LOGIN notification
    dispatchNotification({
      eventType: 'USER_LOGIN',
      context: {},
      variables: {
        username: user.username, fullName: user.fullName ?? user.username,
        role: user.role, ipAddress: ip ?? 'N/A',
        timestamp: new Date().toISOString(),
      },
    }).catch(err => authLog.warn({ err }, 'Login notification dispatch failed'));

    return {
      success: true, token,
      user: {
        id: user.id, username: user.username, fullName: user.fullName, role: user.role,
        forcePasswordChange: directorySignIn ? false : user.forcePasswordChange,
        isTemporaryPassword: directorySignIn ? false : user.isTemporaryPassword,
        directoryManaged: directorySignIn,
      },
      expiresIn: `${sessionDurationHours}h`,
    };
  },

  async logout(sessionId: string, username: string, role: string, ip: string, userAgent: string | undefined, reason: 'manual' | 'idle_timeout' = 'manual') {
    await authRepository.transaction(async (tx) => {
      await authRepository.terminateSession(sessionId, reason, tx);
      await auditLog({
        userId: username, userRole: role, action: 'LOGOUT',
        targetType: 'session', targetId: sessionId,
        afterValue: { username, reason },
        signatureMeaning: reason === 'idle_timeout'
          ? `Session ended by idle auto-logout for "${username}"`
          : `User "${username}" logged out`,
        ipAddress: ip, userAgent, sessionId,
      }, tx);
    });
    invalidateSessionAuthCache(sessionId);
  },

  async beaconLogout(token: string, ip: string, userAgent: string | undefined) {
    let payload: Awaited<ReturnType<typeof verifyToken>>;
    try {
      payload = await verifyToken(token);
    } catch {
      // Token invalid/expired — session is already dead
      return;
    }
    // Only the token check is answered quietly (2026-12-03). The whole body used
    // to sit in that catch, so a failed write or audit was swallowed too; now it
    // reaches the error handler and its log like any other failure.
    const session = await authRepository.findSessionById(payload.sessionId);
    if (!session) return;
    await authRepository.transaction(async (tx) => {
      await authRepository.terminateSession(session.id, 'tab_closed', tx);
      await auditLog({
        userId: payload.username, userRole: payload.role, action: 'LOGOUT',
        targetType: 'session', targetId: payload.sessionId,
        afterValue: { username: payload.username, reason: 'tab_closed' },
        ipAddress: ip, userAgent, sessionId: payload.sessionId,
      }, tx);
    });
    invalidateSessionAuthCache(session.id);
  },

  async getProfile(userId: string) {
    const user = await authRepository.findUserByIdSelect(userId);
    if (!user) return null;
    const permissions = await authRepository.getRolePermissions(user.role);
    // 2026-12-02: a directory account's password is the directory's — the web and
    // tablet hide Change password, and its stale local flags must not send the
    // user to a change-password page (the auth plugin skips those gates too).
    const { authSource, ...profile } = user;
    const directoryManaged = await isDirectoryManagedNow({ role: user.role, authSource });
    return {
      ...profile,
      forcePasswordChange: directoryManaged ? false : profile.forcePasswordChange,
      isTemporaryPassword: directoryManaged ? false : profile.isTemporaryPassword,
      directoryManaged,
      permissions,
    };
  },

  /**
   * Every refusal updateProfile() can give before it writes. D03-09 (2026-12-01):
   * the route runs it BEFORE the UPDATE_PROFILE re-auth gate, so a refused save
   * costs no password; updateProfile() runs it again. Sanitizes its own copy of
   * the input (once) and returns it with the user row.
   */
  async assertCanUpdateProfile(userId: string, dataIn: { fullName?: string; email?: string; department?: string; photoUrl?: string }) {
    // Sanitize text inputs to prevent XSS
    const data = sanitizeStrings(dataIn ?? {}, ['photoUrl']);

    const user = await authRepository.findUserById(userId);
    if (!user) throw new NotFoundError('User not found');

    if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
      throw new ValidationError('Invalid email format');
    }
    if (data.fullName && (data.fullName.length < 2 || data.fullName.length > 100)) {
      throw new ValidationError('Full name must be 2-100 characters');
    }
    // QA Phase 5, P5-04 (2026-10-21): photoUrl was free text - an external URL was
    // stored and then fetched by every viewer's browser wherever the avatar renders
    // (leaks who looked, from where), and a path like ../../win.ini was accepted.
    // The only legitimate value is what POST /api/uploads/photo returns.
    if (data.photoUrl) {
      const prefix = '/uploads/photos/';
      const name = data.photoUrl.startsWith(prefix) ? data.photoUrl.slice(prefix.length) : '';
      if (!GENERATED_PHOTO_NAME.test(name)) {
        throw new ValidationError('Photo must be uploaded through the profile page (use the photo upload).');
      }
    }
    if (data.email && data.email !== user.email) {
      const existing = await authRepository.findUserByEmail(data.email);
      if (existing) throw new ConflictError('Email already in use');
    }
    // Department is mandatory (operator 2026-12-01), the same rule as Edit User:
    // it may be omitted, never blanked, and a save that omits it is refused while
    // the account has none on record (lib/department.ts).
    const department = assertDepartmentForEdit(data.department, user.department,
      'Department is required: your account has none on record. Enter your department to save your profile.');
    return { user, data: { ...data, ...(department !== undefined ? { department } : {}) } };
  },

  async updateProfile(userId: string, dataIn: { fullName?: string; email?: string; department?: string; photoUrl?: string }, ip: string, userAgent: string | undefined, sessionId: string) {
    const { user, data } = await authService.assertCanUpdateProfile(userId, dataIn);

    const beforeValue = { fullName: user.fullName, email: user.email, department: user.department, photoUrl: user.photoUrl };

    const updateData: Record<string, string | null | undefined> = {};
    if (data.fullName !== undefined) updateData.fullName = data.fullName;
    if (data.email !== undefined) updateData.email = data.email;
    if (data.department !== undefined) updateData.department = data.department; // trimmed, never blank (checked above)
    if (data.photoUrl !== undefined) updateData.photoUrl = data.photoUrl || null;

    const updatedUser = await authRepository.transaction(async (tx) => {
      const updated = await authRepository.updateUserProfile(userId, updateData, tx);
      await auditLog({
        userId: user.username, userRole: user.role, action: 'PROFILE_UPDATED',
        targetType: 'user', targetId: user.id,
        beforeValue, afterValue: { ...updateData, username: user.username, fullName: updated.fullName },
        ipAddress: ip, userAgent, sessionId,
      }, tx);
      return updated;
    });
    invalidateUserAuthCache(userId);

    return updatedUser;
  },

  async changePassword(userId: string, currentPassword: string | undefined, newPassword: string, ip: string, userAgent: string | undefined, sessionId: string) {
    const user = await authRepository.findUserById(userId);
    if (!user) throw new NotFoundError('User not found');

    // 2026-12-02 (operator decision B): a directory account's password belongs to
    // the company directory. This wrote a LOCAL hash for it (after an admin
    // unlock / reset gave it a temporary password) that login then ignored, and
    // otherwise compared the current password with the sentinel — always wrong,
    // each try counted toward a lock that no longer lifts. Refused first, before
    // any comparison, so it never counts.
    await assertNotDirectoryManaged(user);

    if (!user.isTemporaryPassword) {
      if (!currentPassword) throw new AppError(400, 'INVALID_PASSWORD', 'Current password is required');
      // The same password decision as login and every re-auth (password-check.ts).
      const check = await checkUserPassword(user, currentPassword);
      if (!check.ok) {
        // A wrong stored password counts toward the SAME lockout as login/reauth,
        // so this endpoint isn't a non-locking brute-force oracle for a session holder.
        const { locked } = countsTowardLock(check)
          ? await applyFailedPasswordAttempt(user, ip, userAgent)
          : { locked: false };
        if (locked) throw new AppError(403, 'ACCOUNT_LOCKED', 'Account locked due to multiple failed attempts. Contact administrator.');
        throw new AppError(400, 'INVALID_PASSWORD', 'Current password is incorrect');
      }
    }

    const policy = await authRepository.getPasswordPolicyConfig();
    const minLength = (policy.minLength as number) ?? 8;
    const maxLength = (policy.maxLength as number) ?? 128;
    if (newPassword.length < minLength) throw new AppError(400, 'POLICY_VIOLATION', `Password must be at least ${minLength} characters`);
    if (newPassword.length > maxLength) throw new AppError(400, 'POLICY_VIOLATION', `Password must be at most ${maxLength} characters`);

    const policyChecks: Array<{ flag: string; regex: RegExp; countKey: string; name: string; defaultMin: number }> = [
      { flag: 'requireUppercase', regex: /[A-Z]/g, countKey: 'minUppercase', name: 'uppercase letter', defaultMin: 1 },
      { flag: 'requireLowercase', regex: /[a-z]/g, countKey: 'minLowercase', name: 'lowercase letter', defaultMin: 1 },
      { flag: 'requireNumbers', regex: /[0-9]/g, countKey: 'minNumbers', name: 'number', defaultMin: 1 },
      { flag: 'requireSpecialChars', regex: /[^A-Za-z0-9]/g, countKey: 'minSpecialChars', name: 'special character', defaultMin: 1 },
    ];
    for (const check of policyChecks) {
      if ((policy as any)[check.flag]) {
        const min = ((policy as any)[check.countKey] as number) ?? check.defaultMin;
        if ((newPassword.match(check.regex) || []).length < min) {
          throw new AppError(400, 'POLICY_VIOLATION', `Password must contain at least ${min} ${check.name}(s)`);
        }
      }
    }
    if (policy.cannotBeUserId !== false && newPassword === user.username) throw new AppError(400, 'POLICY_VIOLATION', 'Password cannot be same as User ID');
    if (policy.cannotContainUserId !== false && newPassword.toLowerCase().includes(user.username.toLowerCase())) throw new AppError(400, 'POLICY_VIOLATION', 'Password cannot contain User ID');

    if (user.isTemporaryPassword) {
      const sameAsTemp = await verifyPassword(newPassword, user.passwordHash);
      if (sameAsTemp) throw new AppError(400, 'POLICY_VIOLATION', 'New password cannot be same as temporary password');
    }

    const reuseCount = (policy.preventReuseCount as number) ?? 12;
    // CS-100 (QA 2026-10-19): the configured count is the whole rule. A hidden
    // 12-month cut-off used to drop older entries, so a user who changes their
    // password yearly could reuse one that was still within the last N — while
    // the refusal text promised "last N". getPasswordHistory already returns the
    // newest N entries only.
    const history = await authRepository.getPasswordHistory(user.id, reuseCount);
    for (const h of history) {
      const reused = await verifyPassword(newPassword, h.passwordHash);
      if (reused) throw new AppError(400, 'POLICY_VIOLATION', `Password cannot match any of your last ${reuseCount} passwords`);
    }

    const newHash = await hashPassword(newPassword);
    const expiryDays = (policy.passwordExpiryDays as number) ?? 90;
    const passwordExpiresAt = expiryDays > 0 ? new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000) : null;

    // The new hash, its history row, ending the other sessions and
    // PASSWORD_CHANGED commit together.
    const { sessionIds: endedIds } = await authRepository.transaction(async (tx) => {
      await authRepository.changePassword(user.id, newHash, passwordExpiresAt, tx);
      // Terminate all other sessions (security: invalidate potentially compromised sessions)
      const ended = await authRepository.terminateOtherSessions(user.id, sessionId, 'password_changed', tx);
      await auditLog({
        userId: user.username, userRole: user.role, action: 'PASSWORD_CHANGED',
        targetType: 'user', targetId: user.id,
        afterValue: { username: user.username, fullName: user.fullName },
        signatureMeaning: 'User changed password',
        ipAddress: ip, userAgent, sessionId,
      }, tx);
      return ended;
    });
    invalidateUserAuthCache(user.id);
    for (const id of endedIds) invalidateSessionAuthCache(id);
  },

  /**
   * POST /api/auth/verify — the standalone re-auth endpoint, which mints a
   * 5-minute verification token rather than signing one named action. The web
   * app does not use it (it sends the password with the action itself, via
   * lib/reauth-check.ts), but it is a live authenticated endpoint and a password
   * comparison here is as much an electronic-signature event as any other.
   *
   * Audited 2026-09-03 — it wrote nothing before. `reauthAction` says
   * VERIFICATION_TOKEN rather than naming an action because the token is not
   * bound to one; that is a property of this endpoint, not missing data.
   */
  async verify(userId: string, password: string, ip: string, userAgent: string | undefined) {
    const user = await authRepository.findUserById(userId);
    if (!user) throw new NotFoundError('User not found');
    // 2026-12-02: the same password decision as login and every re-auth
    // (password-check.ts) — a directory account signs with its directory password.
    const check = await checkUserPassword(user, password);
    if (!check.ok) {
      // A wrong local password counts toward the SAME lockout as login; a
      // directory refusal does not (countsTowardLock says why).
      const { locked } = countsTowardLock(check)
        ? await applyFailedPasswordAttempt(user, ip, userAgent)
        : { locked: false };
      await auditLog({
        userId: user.username, userRole: user.role, action: 'REAUTH_FAILED',
        targetType: 'user', targetId: user.id,
        afterValue: {
          username: user.username, reauthAction: 'VERIFICATION_TOKEN', accountLocked: locked,
          ...(check.reason === 'WRONG_PASSWORD' ? {} : { refusal: check.reason }),
        },
        signatureMeaning: 'Electronic signature attempt FAILED for VERIFICATION_TOKEN',
        ipAddress: ip, userAgent,
      });
      if (locked) throw new AppError(403, 'ACCOUNT_LOCKED', 'Account locked due to multiple failed attempts. Contact administrator.');
      // One answer whatever the reason (no oracle, SEC-08); the reason is on the audit row.
      throw new AppError(401, 'INVALID_PASSWORD', 'Password is incorrect');
    }
    // Successful password proof clears the consecutive-failure streak (guarded
    // so the common already-zero case pays no write).
    if (user.failedLoginAttempts > 0) {
      await authRepository.updateUser(user.id, { failedLoginAttempts: 0 });
    }
    await auditLog({
      userId: user.username, userRole: user.role, action: 'REAUTH_SUCCESS',
      targetType: 'user', targetId: user.id,
      afterValue: { username: user.username, reauthAction: 'VERIFICATION_TOKEN' },
      signatureMeaning: 'Electronic signature applied for VERIFICATION_TOKEN',
      ipAddress: ip, userAgent,
    });
    return await signVerificationToken(user.id);
  },

  async forgotPassword(username: string, ip: string, userAgent: string | undefined) {
    const user = await authRepository.findUserByUsername(username);
    if (!user) return;

    const existingRequest = await authRepository.findPendingResetRequest(user.id);
    if (existingRequest) return 'pending';

    // Audit 2026-09-24: the request that later justifies PASSWORD_RESET_REQUEST_APPROVED
    // had no row of its own — the trail showed an approval of a request that, as far as
    // the trail knew, was never made. Unauthenticated, so the subject is the actor.
    // The request and its row commit together (2026-12-03).
    await authRepository.transaction(async (tx) => {
      await authRepository.createResetRequest(user.id, tx);
      await auditLog({
        userId: user.username, userRole: user.role, action: 'PASSWORD_RESET_REQUESTED',
        targetType: 'user', targetId: user.id,
        afterValue: { username: user.username, fullName: user.fullName },
        ipAddress: ip, userAgent,
      }, tx);
    });

    await notifyAfterCommit({
      type: 'PASSWORD_RESET_REQUEST', title: 'Password Reset Request',
      message: `User ${user.fullName} (${user.username}) has requested a password reset.`,
      targetUserId: user.username, forRole: 'ADMIN',
    });
  },
};
