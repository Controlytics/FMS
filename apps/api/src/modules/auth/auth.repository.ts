import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { storedUsername } from '../../lib/username.js';
import { readPasswordExpiryClock } from '../../lib/password-expiry-clock.js';
import { invalidateUserAuthCache, invalidateSessionAuthCache } from '../../plugins/auth.js';
import { createHash } from 'node:crypto';

/** The client a write goes through: a transaction's, or the shared one. */
type Tx = Prisma.TransactionClient;

/*
 * A change never commits without its audit row (2026-12-03). Every write below
 * takes an optional `tx`: given one, it writes through that transaction (the
 * caller writes the audit row in the same transaction) and does NOT evict the
 * auth cache — evicted before the commit, a concurrent request could re-read the
 * old row and cache it again for 30 s. The caller evicts AFTER the commit
 * (terminate* return the ended session ids for that). Without `tx` each method
 * behaves exactly as before: its own write, eviction immediately after.
 */
export const authRepository = {
  /** Run `fn` in one database transaction (the change and its audit row). */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return prisma.$transaction(fn);
  },

  /** The account a typed User ID names, whatever its case (AUTH-03, lib/username.ts). */
  async findUserByUsername(username: string) {
    const stored = await storedUsername(prisma, username);
    return stored == null ? null : prisma.user.findUnique({ where: { username: stored } });
  },

  async findUserById(id: string) {
    return prisma.user.findUnique({ where: { id } });
  },

  async findUserByIdSelect(id: string) {
    return prisma.user.findUnique({
      where: { id },
      select: {
        id: true, username: true, fullName: true, email: true, department: true,
        photoUrl: true, role: true, status: true, forcePasswordChange: true,
        isTemporaryPassword: true, lastLogin: true, createdAt: true,
        // 2026-12-02: getProfile derives `directoryManaged` from it (not sent as such).
        authSource: true,
      },
    });
  },

  async getRolePermissions(roleName: string) {
    const role = await prisma.role.findUnique({
      where: { name: roleName },
      select: { permissions: true },
    });
    return (role?.permissions as string[]) || [];
  },

  async findUserByEmail(email: string) {
    return prisma.user.findUnique({ where: { email } });
  },

  async updateUser(id: string, data: Record<string, unknown>, tx?: Tx) {
    const updated = await (tx ?? prisma).user.update({ where: { id }, data: data as any });
    // Bust 30s auth cache so role/status/forcePasswordChange flips take effect
    // immediately. Closes the May 16 audit gap (admin-force-reset + DB-correct
    // but cache serves stale principal for up to 30s window). In a transaction
    // the caller evicts after the commit.
    if (!tx) invalidateUserAuthCache(id);
    return updated;
  },

  /**
   * Count one wrong password and return the new total, in ONE statement
   * (`SET failed_login_attempts = failed_login_attempts + 1 … RETURNING`).
   * AUTH-01 (security audit 2026-12-10): the count used to be read before the
   * slow password check and written back as old + 1, so wrong passwords sent at
   * the same moment overwrote each other — 30 parallel attempts left the
   * account ENABLED with a count of 1.
   */
  async incrementFailedLoginAttempts(id: string): Promise<number> {
    const row = await prisma.user.update({
      where: { id },
      data: { failedLoginAttempts: { increment: 1 } },
      select: { failedLoginAttempts: true },
    });
    invalidateUserAuthCache(id);
    return row.failedLoginAttempts;
  },

  /**
   * Lock the account unless it is locked already; true when THIS call locked
   * it. Conditional so a burst of wrong passwords that all cross the threshold
   * writes one lock, one ACCOUNT_LOCKED row and one set of notices. In a
   * transaction the caller evicts the auth cache after the commit.
   */
  async lockAccountIfNotLocked(id: string, tx: Tx): Promise<boolean> {
    const { count } = await tx.user.updateMany({
      where: { id, status: { not: 'LOCKED' } },
      data: { status: 'LOCKED', lockedAt: new Date() },
    });
    return count === 1;
  },

  async updateUserProfile(id: string, data: Record<string, unknown>, tx?: Tx) {
    const updated = await (tx ?? prisma).user.update({
      where: { id },
      data,
      select: {
        id: true, username: true, fullName: true, email: true, department: true,
        photoUrl: true, role: true,
      },
    });
    if (!tx) invalidateUserAuthCache(id);
    return updated;
  },

  async findActiveSessions(userId: string) {
    return prisma.session.findMany({
      where: { userId, isActive: true, expiresAt: { gt: new Date() } },
    });
  },

  async findActiveSessionsByIp(ipAddress: string, excludeUserId: string) {
    return prisma.session.findMany({
      where: {
        ipAddress,
        isActive: true,
        expiresAt: { gt: new Date() },
        userId: { not: excludeUserId },
      },
      include: { user: { select: { username: true, fullName: true } } },
    });
  },

  async terminateActiveSessions(userId: string, reason: string, tx?: Tx) {
    // Capture the ids first so we can evict them from the 30s sessionAuthCache
    // in plugins/auth — otherwise the killed session keeps passing auth for up
    // to the cache TTL (force-login / single-tab bypass). See
    // feedback_auth_cache_invalidation_gap line 28. In a transaction the caller
    // evicts `sessionIds` after the commit.
    const db = tx ?? prisma;
    const sessions = await db.session.findMany({
      where: { userId, isActive: true },
      select: { id: true },
    });
    const result = await db.session.updateMany({
      where: { userId, isActive: true },
      data: { isActive: false, terminationReason: reason },
    });
    if (!tx) for (const s of sessions) invalidateSessionAuthCache(s.id);
    return { ...result, sessionIds: sessions.map((s) => s.id) };
  },

  async terminateSession(sessionId: string, reason: string, tx?: Tx) {
    const result = await (tx ?? prisma).session.update({
      where: { id: sessionId },
      data: { isActive: false, terminationReason: reason },
    });
    // Self-evict so every terminate path clears its own cache entry (callers
    // like logout() also call this, now redundantly-but-safely). In a
    // transaction the caller evicts after the commit.
    if (!tx) invalidateSessionAuthCache(sessionId);
    return result;
  },

  async findSessionById(sessionId: string) {
    return prisma.session.findFirst({
      where: { id: sessionId, isActive: true },
    });
  },

  async createSession(userId: string, ipAddress: string, userAgent: string | undefined, durationHours: number, tx?: Tx) {
    const sessionToken = createHash('sha256').update(crypto.randomUUID()).digest('hex');
    return (tx ?? prisma).session.create({
      data: {
        userId,
        tokenHash: sessionToken,
        ipAddress,
        userAgent,
        expiresAt: new Date(Date.now() + durationHours * 60 * 60 * 1000),
      },
    });
  },

  async getSessionConfig() {
    const config = await prisma.systemConfig.findUnique({ where: { configKey: 'session' } });
    return (config?.configValue as { sessionDurationHours?: number }) ?? {};
  },

  async getPasswordPolicyConfig() {
    const config = await prisma.systemConfig.findUnique({ where: { configKey: 'password-policy' } });
    return (config?.configValue ?? {
      minLength: 8, maxLength: 128, requireUppercase: true, requireLowercase: true,
      requireNumbers: true, requireSpecialChars: true, minUppercase: 1, minLowercase: 1,
      minNumbers: 1, minSpecialChars: 1, preventReuseCount: 12, cannotBeUserId: true,
      cannotContainUserId: true,
    }) as Record<string, unknown>;
  },

  /** Returns the full SystemConfig row for password-policy, plus the stored
   * expiry clock (`expiryClock`), so the sign-in check can compute the expiry
   * floor with `passwordExpiryFloor(row.updatedAt, row.expiryClock)`
   * (lib/password-expiry.ts, DECISIONS #109). */
  async getPasswordPolicyRow() {
    const row = await prisma.systemConfig.findUnique({ where: { configKey: 'password-policy' } });
    return row ? { ...row, expiryClock: await readPasswordExpiryClock() } : null;
  },

  async getPasswordHistory(userId: string, count: number) {
    return prisma.passwordHistory.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: count,
    });
  },

  async changePassword(userId: string, newHash: string, passwordExpiresAt: Date | null, tx?: Tx) {
    const userData = {
      passwordHash: newHash,
      forcePasswordChange: false,
      isTemporaryPassword: false,
      passwordChangedAt: new Date(),
      passwordExpiresAt,
    };
    if (tx) {
      // The same two writes, in the caller's transaction (a batch $transaction
      // cannot nest in an interactive one). The caller evicts after the commit.
      const user = await tx.user.update({ where: { id: userId }, data: userData });
      const history = await tx.passwordHistory.create({ data: { userId, passwordHash: newHash } });
      return [user, history] as const;
    }
    const result = await prisma.$transaction([
      prisma.user.update({
        where: { id: userId },
        data: userData,
      }),
      prisma.passwordHistory.create({
        data: { userId, passwordHash: newHash },
      }),
    ]);
    invalidateUserAuthCache(userId);
    return result;
  },

  async findPendingResetRequest(userId: string) {
    return prisma.passwordResetRequest.findFirst({
      where: { userId, status: 'PENDING' },
    });
  },

  async createResetRequest(userId: string, tx?: Tx) {
    return (tx ?? prisma).passwordResetRequest.create({
      data: { userId, status: 'PENDING' },
    });
  },

  async terminateOtherSessions(userId: string, excludeSessionId: string, reason: string, tx?: Tx) {
    // Evict the terminated sessions from the auth cache — the whole point of
    // this call (on password change) is to immediately kill potentially-
    // compromised sessions; the 30s cache would otherwise keep them alive.
    // In a transaction the caller evicts `sessionIds` after the commit.
    const db = tx ?? prisma;
    const sessions = await db.session.findMany({
      where: { userId, isActive: true, id: { not: excludeSessionId } },
      select: { id: true },
    });
    const result = await db.session.updateMany({
      where: { userId, isActive: true, id: { not: excludeSessionId } },
      data: { isActive: false, terminationReason: reason },
    });
    if (!tx) for (const s of sessions) invalidateSessionAuthCache(s.id);
    return { ...result, sessionIds: sessions.map((s) => s.id) };
  },
};
