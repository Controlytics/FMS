import { prisma } from '../../lib/prisma.js';
import { storedUsername } from '../../lib/username.js';
import { ConflictError, ValidationError } from '../../lib/errors.js';
import { invalidateUserAuthCache, invalidateSessionAuthCache } from '../../plugins/auth.js';

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
export type UserTx = Tx;

/**
 * Run `body` in the CALLER's transaction when one is given, else in a
 * transaction of its own (2026-12-04: an admin-request approval writes the
 * account change, its audit row and the decision with its audit row in ONE
 * transaction). With a caller's transaction the helpers below evict nothing
 * from the auth cache: the row is not committed yet, and evicting now would let
 * a request cache the OLD row again for 30 s. The caller evicts after its commit.
 */
function inTransaction<T>(outer: Tx | undefined, body: (tx: Tx) => Promise<T>): Promise<T> {
  return outer ? body(outer) : prisma.$transaction(body);
}

/**
 * Take a PENDING password-reset request for this decision, or refuse (2026-12-04).
 * The update holds the request row until commit, so the second of two
 * simultaneous decisions waits here and then matches nothing. The status itself
 * is set by the caller's own update.
 */
async function claimPendingResetRequest(tx: Tx, requestId: string) {
  const { count } = await tx.passwordResetRequest.updateMany({
    where: { id: requestId, status: 'PENDING' },
    data: { status: 'PENDING' },
  });
  if (count === 0) throw new ValidationError('Reset request has already been processed');
}

/** What a user delete records about each user (its audit beforeValue), read inside the delete's transaction. */
const DELETABLE_USER_SELECT = { id: true, username: true, fullName: true, email: true, role: true, status: true } as const;
export type DeletableUser = { id: string; username: string; fullName: string; email: string | null; role: string; status: string };

/** What create / createAudited take: one shape, one row mapping. */
type NewUserData = {
  username: string;
  fullName: string;
  email?: string | null;
  department?: string;
  role: string;
  passwordHash: string;
  status: string;
  forcePasswordChange: boolean;
  isTemporaryPassword: boolean;
  passwordExpiresAt: Date | null;
  createdBy: string;
};
const newUserRow = (data: NewUserData) => ({
  username: data.username,
  fullName: data.fullName,
  email: data.email,
  department: data.department,
  role: data.role as any,
  passwordHash: data.passwordHash,
  status: data.status as any,
  forcePasswordChange: data.forcePasswordChange,
  isTemporaryPassword: data.isTemporaryPassword,
  passwordChangedAt: new Date(),
  passwordExpiresAt: data.passwordExpiresAt,
  createdBy: data.createdBy,
});

/**
 * Remove every row that holds an ON DELETE RESTRICT foreign key to the users
 * being deleted, so `user.delete` can proceed. Without this a user who ever
 * authored content gets a Prisma P2003 ("Foreign key constraint failed") and
 * the Users page surfaces a generic delete error.
 *
 *  - `user_configs` — sidebar/permission overrides for the user.
 *  - `report_*` — the Reports feature was removed from the app (2026-06-08) but
 *    its tables linger with RESTRICT FKs (created_by / generated_by / user_id).
 *    Any user who authored a report template (or signed/generated a report)
 *    could not be deleted. These rows are vestigial; clear them. Children
 *    (versions, signatures) cascade from their parents, but we also delete the
 *    user-owned children directly in case the parent was authored by someone else.
 */
async function clearUserDeleteBlockers(tx: Tx, ids: string[]): Promise<void> {
  await tx.userConfig.deleteMany({ where: { userId: { in: ids } } });
  // (reportSignature/reportInstance/reportTemplateVersion/reportTemplate cascade
  // cleanup removed 2026-07-04 with the orphaned reports module + its tables.)
}

export const userRepository = {
  async findMany(where: Record<string, unknown>, page: number, limit?: number) {
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where: where as any,
        select: {
          id: true, username: true, fullName: true, email: true, department: true,
          role: true, status: true, lastLogin: true, createdAt: true, createdBy: true,
          // 2026-12-02: list() derives `directoryManaged` from it.
          authSource: true,
        },
        orderBy: { createdAt: 'desc' },
        ...(limit ? { skip: (page - 1) * limit, take: limit } : {}),
      }),
      prisma.user.count({ where: where as any }),
    ]);
    return { users, total };
  },

  async findById(id: string) {
    return prisma.user.findUnique({
      where: { id },
      select: {
        id: true, username: true, fullName: true, email: true, department: true,
        role: true, status: true, failedLoginAttempts: true, forcePasswordChange: true,
        isTemporaryPassword: true, lastLogin: true, passwordChangedAt: true,
        createdAt: true, updatedAt: true, createdBy: true, updatedBy: true,
        // 2026-12-02: getById derives `directoryManaged` from it.
        authSource: true,
      },
    });
  },

  async findByIdFull(id: string) {
    return prisma.user.findUnique({ where: { id } });
  },

  /** The account a typed User ID names, whatever its case (AUTH-03 / DB-11, lib/username.ts). */
  async findByUsername(username: string) {
    const stored = await storedUsername(prisma, username);
    return stored == null ? null : prisma.user.findUnique({ where: { username: stored } });
  },

  async findByEmail(email: string) {
    return prisma.user.findUnique({ where: { email } });
  },

  /** The create-duplicate check: the User ID whatever its case (DB-11), or the email exactly. */
  async findByUsernameOrEmail(username: string, email: string) {
    const stored = await storedUsername(prisma, username);
    return prisma.user.findFirst({
      where: { OR: [...(stored != null ? [{ username: stored }] : []), { email }] },
    });
  },

  async create(data: NewUserData) {
    return prisma.user.create({ data: newUserRow(data) });
  },

  /**
   * Create a user, its first password-history row and its audit row in ONE
   * transaction (2026-12-03, same pattern as updateAudited). userService.create
   * used to commit the user, then the password history, then write USER_CREATED
   * on its own: an audit write that failed left an account nobody recorded
   * creating (§11.10(e)). `audit` writes through `tx` after both rows (its
   * afterValue needs the created row); if it throws, nothing is created.
   */
  async createAudited(data: NewUserData, audit: (tx: Tx, created: { id: string; username: string; fullName: string; email: string | null; department: string | null; role: string; status: string; createdAt: Date }) => Promise<unknown>, outer?: Tx) {
    return inTransaction(outer, async (tx) => {
      const row = await tx.user.create({ data: newUserRow(data) });
      await tx.passwordHistory.create({ data: { userId: row.id, passwordHash: data.passwordHash } });
      await audit(tx, row);
      return row;
    });
  },

  /**
   * Change a user row and write its audit row in ONE transaction (2026-12-02,
   * same class as F-17 / deleteAudited). Edit, Enable and Disable used to commit
   * the change first and write the audit row afterwards, on its own: an audit
   * write that then failed left a committed account change with no §11 record.
   * `audit` writes through `tx` after the update (its afterValue needs the
   * updated row); if it throws, the change rolls back. The auth-cache eviction
   * runs after the commit, as before. (Replaces the unaudited `update`.)
   */
  async updateAudited(id: string, data: Record<string, unknown>, audit: (tx: Tx, updated: { username: string; fullName: string; email: string | null; role: string; status: string; id: string }) => Promise<unknown>, outer?: Tx) {
    const updated = await inTransaction(outer, async (tx) => {
      const row = await tx.user.update({ where: { id }, data: data as any });
      await audit(tx, row);
      return row;
    });
    if (!outer) invalidateUserAuthCache(id);
    return updated;
  },

  /**
   * Delete users and write their audit rows in ONE transaction (F-17, 2026-12-02).
   *
   * Before this the audit rows were committed one by one, BEFORE and outside the
   * delete's transaction: a delete that then failed left the trail recording
   * deletions that never happened (§11 integrity). Now:
   *  - the rows are read inside the transaction and handed to `audit`, which
   *    writes the audit rows through `tx` (their beforeValue needs the rows, so it
   *    runs before they go) and may throw to refuse;
   *  - the delete must remove exactly those rows — a count that differs (another
   *    request deleted one meanwhile) throws 409 USER_DELETE_CONFLICT;
   *  - any failure rolls the whole transaction back, audit rows included.
   * Returns the deleted rows. Their user AND session auth-cache entries are
   * evicted after commit (the sessions go with the user by cascade; until now a
   * deleted user's session stayed in the 30 s session cache).
   */
  async deleteAudited(ids: string[], audit: (tx: Tx, users: DeletableUser[]) => Promise<void>): Promise<DeletableUser[]> {
    const { users, sessionIds } = await prisma.$transaction(async (tx) => {
      const users = await tx.user.findMany({ where: { id: { in: ids } }, select: DELETABLE_USER_SELECT });
      await audit(tx, users);
      const gone = users.map((u) => u.id);
      const sessions = await tx.session.findMany({ where: { userId: { in: gone }, isActive: true }, select: { id: true } });
      await clearUserDeleteBlockers(tx, gone);
      const { count } = await tx.user.deleteMany({ where: { id: { in: gone } } });
      if (count !== gone.length) {
        throw new ConflictError('A user was changed or deleted by another request while this delete ran. Nothing was deleted; reload and try again.', 'USER_DELETE_CONFLICT');
      }
      return { users, sessionIds: sessions.map((s) => s.id) };
    });
    for (const u of users) invalidateUserAuthCache(u.id);
    for (const id of sessionIds) invalidateSessionAuthCache(id);
    return users;
  },

  async findManyByIds(ids: string[]) {
    return prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, username: true, fullName: true, role: true, status: true },
    });
  },

  async countByStatus(roleFilter: Record<string, unknown>) {
    const [total, enabled, disabled, locked, expired] = await Promise.all([
      prisma.user.count({ where: { ...roleFilter } }),
      prisma.user.count({ where: { status: 'ENABLED' as any, ...roleFilter } }),
      prisma.user.count({ where: { status: 'DISABLED' as any, ...roleFilter } }),
      prisma.user.count({ where: { status: 'LOCKED' as any, ...roleFilter } }),
      prisma.user.count({ where: { status: 'EXPIRED' as any, ...roleFilter } }),
    ]);
    return { total, enabled, disabled, locked, expired };
  },

  async addPasswordHistory(userId: string, passwordHash: string) {
    return prisma.passwordHistory.create({ data: { userId, passwordHash } });
  },

  async findRole(name: string) {
    return prisma.role.findUnique({ where: { name } });
  },

  async terminateSessions(userId: string, reason: string) {
    // 2026-12-02: evict the ended sessions from the 30 s session auth cache, as
    // authRepository.terminateActiveSessions does. Without it a session ended by a
    // disable / unlock / password reset / role change kept passing auth from the
    // cache for up to 30 s (and its cache entry was never removed).
    const sessions = await prisma.session.findMany({ where: { userId, isActive: true }, select: { id: true } });
    const result = await prisma.session.updateMany({
      where: { userId, isActive: true },
      data: { isActive: false, terminationReason: reason },
    });
    for (const s of sessions) invalidateSessionAuthCache(s.id);
    return result;
  },

  async getPasswordExpiresAt(): Promise<Date | null> {
    const config = await prisma.systemConfig.findUnique({ where: { configKey: 'password-policy' } });
    const policy = config?.configValue as { passwordExpiryDays?: number } | null;
    const days = policy?.passwordExpiryDays ?? 90;
    if (days <= 0) return null;
    return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  },

  /**
   * Unlock a company-directory account (2026-12-02): the lock is cleared and
   * nothing else — its password belongs to the directory, so no local temporary
   * password is issued and no change is forced (cf. unlockUser). Audited in the
   * same transaction (see updateAudited).
   */
  async clearLock(id: string, updatedBy: string, audit: (tx: Tx) => Promise<unknown>, outer?: Tx) {
    const updated = await inTransaction(outer, async (tx) => {
      const row = await tx.user.update({
        where: { id },
        data: { status: 'ENABLED', failedLoginAttempts: 0, lockedAt: null, lockoutUntil: null, updatedBy },
      });
      await audit(tx);
      return row;
    });
    if (!outer) invalidateUserAuthCache(id);
    return updated;
  },

  /**
   * Unlock with a temporary password — the row, its password-history entry and
   * the audit row (`audit`, written through `tx`) commit together or not at all
   * (2026-12-02: the audit row used to be written after the commit, on its own).
   */
  async unlockUser(id: string, newHash: string, passwordExpiresAt: Date | null, updatedBy: string, audit: (tx: Tx) => Promise<unknown>, outer?: Tx) {
    const result = await inTransaction(outer, async (tx) => {
      const row = await tx.user.update({
        where: { id },
        data: {
          status: 'ENABLED',
          failedLoginAttempts: 0,
          lockedAt: null,
          lockoutUntil: null,
          passwordHash: newHash,
          forcePasswordChange: true,
          isTemporaryPassword: true,
          passwordChangedAt: new Date(),
          passwordExpiresAt,
          updatedBy,
        },
      });
      await tx.passwordHistory.create({ data: { userId: id, passwordHash: newHash } });
      await audit(tx);
      return row;
    });
    if (!outer) invalidateUserAuthCache(id);
    return result;
  },

  /** Administrator password reset — row, history entry and audit row in ONE transaction (as unlockUser). */
  async resetPassword(id: string, newHash: string, passwordExpiresAt: Date | null, updatedBy: string, audit: (tx: Tx) => Promise<unknown>, outer?: Tx) {
    const result = await inTransaction(outer, async (tx) => {
      const row = await tx.user.update({
        where: { id },
        data: {
          passwordHash: newHash,
          forcePasswordChange: true,
          isTemporaryPassword: true,
          failedLoginAttempts: 0,
          lockedAt: null,
          lockoutUntil: null,
          status: 'ENABLED',
          passwordChangedAt: new Date(),
          passwordExpiresAt,
          updatedBy,
        },
      });
      await tx.passwordHistory.create({ data: { userId: id, passwordHash: newHash } });
      await audit(tx);
      return row;
    });
    if (!outer) invalidateUserAuthCache(id);
    return result;
  },

  // Password Reset Requests
  async findResetRequests() {
    return prisma.passwordResetRequest.findMany({ orderBy: { requestedAt: 'desc' } });
  },

  /** Pending requests, leaving out those whose account has one of `excludedRoles` (AZ-05). */
  async countPendingResetRequests(excludedRoles: string[] = []) {
    if (excludedRoles.length === 0) return prisma.passwordResetRequest.count({ where: { status: 'PENDING' } });
    const hiddenIds = (await prisma.user.findMany({ where: { role: { in: excludedRoles } }, select: { id: true } })).map((u) => u.id);
    return prisma.passwordResetRequest.count({ where: { status: 'PENDING', userId: { notIn: hiddenIds } } });
  },

  async findResetRequestById(id: string) {
    return prisma.passwordResetRequest.findUnique({ where: { id } });
  },

  /** Approve a reset request — row, history, request and audit row in ONE transaction (2026-12-02, as unlockUser). */
  async approveResetRequest(requestId: string, userId: string, newHash: string, passwordExpiresAt: Date | null, processedBy: string, notes: string | undefined, audit: (tx: Tx) => Promise<unknown>) {
    const result = await prisma.$transaction(async (tx) => {
      // CLAIM the request first (2026-12-04): the PENDING check in the service is
      // a check-then-act, so two administrators approving one request at the same
      // moment both set a password (the one read out first then failed at
      // sign-in) and wrote two approval rows.
      await claimPendingResetRequest(tx, requestId);
      const row = await tx.user.update({
        where: { id: userId },
        data: {
          passwordHash: newHash,
          forcePasswordChange: true,
          isTemporaryPassword: true,
          failedLoginAttempts: 0,
          lockedAt: null,
          lockoutUntil: null,
          status: 'ENABLED',
          passwordChangedAt: new Date(),
          passwordExpiresAt,
          updatedBy: processedBy,
        },
      });
      await tx.passwordHistory.create({ data: { userId, passwordHash: newHash } });
      await tx.passwordResetRequest.update({
        where: { id: requestId },
        data: { status: 'APPROVED', processedAt: new Date(), processedBy, notes },
      });
      await audit(tx);
      return row;
    });
    invalidateUserAuthCache(userId);
    return result;
  },

  /** Reject a reset request — the decision and its audit row in ONE transaction (2026-12-02). */
  async rejectResetRequest(requestId: string, processedBy: string, notes: string | undefined, audit: (tx: Tx) => Promise<unknown>) {
    return prisma.$transaction(async (tx) => {
      await claimPendingResetRequest(tx, requestId); // as approveResetRequest
      const row = await tx.passwordResetRequest.update({
        where: { id: requestId },
        data: { status: 'REJECTED', processedAt: new Date(), processedBy, notes },
      });
      await audit(tx);
      return row;
    });
  },

  async findUsersByUsernames(usernames: string[]) {
    return prisma.user.findMany({
      where: { username: { in: usernames } },
      select: { username: true, fullName: true, email: true, department: true },
    });
  },

  async findUsersByIds(ids: string[]) {
    return prisma.user.findMany({
      where: { id: { in: ids } },
      // role + authSource (2026-12-02): listResetRequests derives `directoryManaged`;
      // status: its `accountLocked`.
      select: { id: true, username: true, fullName: true, email: true, department: true, role: true, authSource: true, status: true },
    });
  },
};
