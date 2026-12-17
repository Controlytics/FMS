import { describe, it, expect, beforeEach, vi } from 'vitest';

const {
  mockUserRepo,
  mockAuditLog,
  mockHashPassword,
  mockValidateUserId,
  mockCreateNotification,
  mockDispatch,
} = vi.hoisted(() => ({
  mockUserRepo: {
    findMany: vi.fn(),
    findById: vi.fn(),
    findByIdFull: vi.fn(),
    findByUsername: vi.fn(),
    findByEmail: vi.fn(),
    findByUsernameOrEmail: vi.fn(),
    create: vi.fn(),
    createAudited: vi.fn(),
    updateAudited: vi.fn(),
    clearLock: vi.fn(),
    deleteAudited: vi.fn(),
    findManyByIds: vi.fn(),
    countByStatus: vi.fn(),
    addPasswordHistory: vi.fn(),
    findRole: vi.fn(),
    terminateSessions: vi.fn(),
    getPasswordExpiresAt: vi.fn(),
    unlockUser: vi.fn(),
    resetPassword: vi.fn(),
    findResetRequests: vi.fn(),
    countPendingResetRequests: vi.fn(),
    findResetRequestById: vi.fn(),
    approveResetRequest: vi.fn(),
    rejectResetRequest: vi.fn(),
    findUsersByUsernames: vi.fn(),
  },
  mockAuditLog: vi.fn(),
  mockHashPassword: vi.fn(),
  mockValidateUserId: vi.fn(),
  mockCreateNotification: vi.fn(),
  mockDispatch: vi.fn(),
}));

vi.mock('../user.repository.js', () => ({ userRepository: mockUserRepo }));
vi.mock('../../../lib/audit.js', () => ({ auditLog: mockAuditLog }));
vi.mock('../../../lib/password.js', () => ({ hashPassword: mockHashPassword }));
vi.mock('../../../lib/user-id-validator.js', () => ({ validateUserId: mockValidateUserId }));
vi.mock('../../notifications/notification.service.js', () => ({ createNotification: mockCreateNotification }));
vi.mock('../../notification-delivery/notification-dispatcher.js', () => ({ dispatchNotification: mockDispatch }));

import { userService } from '../user.service.js';

const ctx = { userId: 'admin', userSub: 'sub-1', userRole: 'ADMIN', ipAddress: '127.0.0.1', userAgent: 'test', sessionId: 'sess-1' };
// Role levels by NAME, as the database answers (WAPT-07, 2026-12-16): a peer of the caller's own rank is out of reach, so
// a mock that gave every role one level made every target the caller's peer. Shipped levels; OP / ANY are test roles.
const ROLE_LEVELS: Record<string, number> = { SUPER_ADMIN: 6, ADMIN: 5, SUPERVISOR: 4, QA: 3, OPERATOR: 2, OP: 2, ANY: 2 };
// Any other name (a fixture user with no role field) is a low role, level 1, as the old catch-all mock answered.
const roleByName = (name: string) => Promise.resolve({ name, hierarchyLevel: ROLE_LEVELS[name] ?? 1, isActive: true });
// 2026-12-01: every account change carries a reason (>= 5), decisions remarks (>= 3).
const R = "Test change reason";
const NOTES = "Approved after identity check";

/**
 * 2026-12-02: every account change writes its audit row through the change's own
 * transaction — the repository hands the service's `audit` callback a `tx`.
 * The callback is the last FUNCTION argument: since 2026-12-04 an optional caller
 * transaction (`outer`, an admin-request approval's) may follow it. These
 * stand-ins run that callback with `TXU`, as the real repository does, then
 * answer `row`.
 */
const TXU = { tx: 'user-change' };
const withRow = (row: Record<string, unknown>) => async (...args: any[]) => {
  const audit = [...args].reverse().find((a) => typeof a === 'function');
  if (audit) await audit(TXU, row);
  return row;
};

describe('userService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUserRepo.findRole.mockImplementation(roleByName);
    mockAuditLog.mockResolvedValue(undefined);
    mockCreateNotification.mockResolvedValue(undefined);
    mockDispatch.mockResolvedValue(undefined);
    for (const m of ['updateAudited', 'clearLock', 'unlockUser', 'resetPassword', 'approveResetRequest', 'rejectResetRequest'] as const) {
      mockUserRepo[m].mockImplementation(withRow({ id: '1', username: 'u1', fullName: 'F' }));
    }
  });

  // ── list ──
  describe('list', () => {
    it('returns paginated users', async () => {
      mockUserRepo.findMany.mockResolvedValue({ users: [{ id: '1' }], total: 1 });
      const result = await userService.list({ page: 1, limit: 20 });
      expect(result.data).toHaveLength(1);
      expect(result.totalPages).toBe(1);
    });

    it('passes search and role filters', async () => {
      mockUserRepo.findMany.mockResolvedValue({ users: [], total: 0 });
      // callerRole matters now: the route (routes.ts) always stamps it from the
      // JWT, and an explicit ?role= must be intersected with the caller's
      // hidden-role exclusions rather than replacing them.
      await userService.list({ page: 1, limit: 10, role: 'ADMIN', search: 'john', callerRole: 'SUPER_ADMIN' });
      const where = mockUserRepo.findMany.mock.calls[0][0];
      expect(where.role).toBe('ADMIN');
      expect(where.OR).toBeDefined();
    });

    it('does not let ?role= bypass the SUPER_ADMIN hiding for an ADMIN caller', async () => {
      mockUserRepo.findMany.mockResolvedValue({ users: [], total: 0 });
      await userService.list({ page: 1, limit: 10, role: 'SUPER_ADMIN', callerRole: 'ADMIN' });
      const where = mockUserRepo.findMany.mock.calls[0][0];
      // Previously `where.role = query.role` — asking for the hidden role handed
      // it straight over. It must now match nothing.
      expect(where.role).toEqual({ in: [] });
    });

    it('still hides SUPER_ADMIN from an ADMIN caller when no role filter is given', async () => {
      mockUserRepo.findMany.mockResolvedValue({ users: [], total: 0 });
      await userService.list({ page: 1, limit: 10, callerRole: 'ADMIN' });
      const where = mockUserRepo.findMany.mock.calls[0][0];
      expect(where.role).toEqual({ notIn: ['SUPER_ADMIN'] });
    });

    it('narrows to a permitted role for an ADMIN caller', async () => {
      mockUserRepo.findMany.mockResolvedValue({ users: [], total: 0 });
      await userService.list({ page: 1, limit: 10, role: 'OPERATOR', callerRole: 'ADMIN' });
      const where = mockUserRepo.findMany.mock.calls[0][0];
      expect(where.role).toBe('OPERATOR');
    });

    it('honours ?role= for a SUPER_ADMIN caller (nothing is excluded)', async () => {
      mockUserRepo.findMany.mockResolvedValue({ users: [], total: 0 });
      // Regression: with no exclusions the role filter used to be dropped
      // entirely, so a SUPER_ADMIN filtering by role silently saw everyone.
      await userService.list({ page: 1, limit: 10, role: 'OPERATOR', callerRole: 'SUPER_ADMIN' });
      const where = mockUserRepo.findMany.mock.calls[0][0];
      expect(where.role).toBe('OPERATOR');
    });
  });

  // ── getStats ──
  describe('getStats', () => {
    it('passes empty filter for SUPER_ADMIN', async () => {
      mockUserRepo.countByStatus.mockResolvedValue({ total: 10 });
      await userService.getStats('SUPER_ADMIN');
      expect(mockUserRepo.countByStatus).toHaveBeenCalledWith({});
    });

    it('filters out SUPER_ADMIN users for ADMIN caller', async () => {
      mockUserRepo.countByStatus.mockResolvedValue({ total: 5 });
      await userService.getStats('ADMIN');
      const filter = mockUserRepo.countByStatus.mock.calls[0][0];
      expect(filter.role).toBeDefined();
    });
  });

  // ── getById ──
  describe('getById', () => {
    it('returns user by id', async () => {
      mockUserRepo.findById.mockResolvedValue({ id: '1', username: 'user1' });
      const result = await userService.getById('1');
      expect(result.username).toBe('user1');
    });

    it('throws NotFoundError', async () => {
      mockUserRepo.findById.mockResolvedValue(null);
      await expect(userService.getById('missing')).rejects.toThrow('not found');
    });
  });

  // ── create ──
  describe('create', () => {
    it('creates user with validation', async () => {
      mockValidateUserId.mockResolvedValue({ valid: true, errors: [] });
      mockUserRepo.findRole.mockImplementation(roleByName);
      mockUserRepo.findByUsernameOrEmail.mockResolvedValue(null);
      mockHashPassword.mockResolvedValue('hashed');
      mockUserRepo.getPasswordExpiresAt.mockResolvedValue(new Date());
      // 2026-12-03: user + password history + USER_CREATED in one transaction.
      mockUserRepo.createAudited.mockImplementation(withRow({ id: 'new-1', username: 'EMP001', fullName: 'Test', email: 't@t.com', role: 'OPERATOR', status: 'ENABLED', department: 'QA', createdAt: new Date() }));

      // Creator has higher hierarchy than target role
      const adminCtx = { ...ctx, userRole: 'ADMIN' };
      mockUserRepo.findRole.mockResolvedValueOnce({ name: 'ADMIN', hierarchyLevel: 5, isActive: true });
      mockUserRepo.findRole.mockResolvedValueOnce({ name: 'OPERATOR', hierarchyLevel: 2, isActive: true });

      const result = await userService.create({
        // Password must satisfy the active password-policy systemConfig
        // (minLength is 10 in the seeded dev DB). 'Pass@123' was 8 chars.
        username: 'EMP001', fullName: 'Test', email: 't@t.com', department: 'QA', role: 'OPERATOR', password: 'Test@Pass1234',
      }, adminCtx);

      expect(result.username).toBe('EMP001');
      expect(mockUserRepo.createAudited).toHaveBeenCalledWith(expect.objectContaining({ username: 'EMP001', passwordHash: 'hashed' }), expect.any(Function), undefined);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'USER_CREATED', targetId: 'new-1' }), TXU);
    });

    it('rejects invalid user ID', async () => {
      mockValidateUserId.mockResolvedValue({ valid: false, errors: ['Too short'] });

      await expect(userService.create({ username: 'ab', fullName: 'T', email: 't@t.com', department: 'QA', role: 'OP', password: 'p' }, ctx))
        .rejects.toThrow('Too short');
    });

    it('rejects duplicate username', async () => {
      mockValidateUserId.mockResolvedValue({ valid: true, errors: [] });
      mockUserRepo.findRole.mockResolvedValue({ name: 'ADMIN', hierarchyLevel: 5, isActive: true });
      mockUserRepo.findByUsernameOrEmail.mockResolvedValue({ username: 'dup' });

      await expect(userService.create({ username: 'dup', fullName: 'T', email: 't@t.com', department: 'QA', role: 'ADMIN', password: 'p' }, ctx))
        .rejects.toThrow('User ID "dup" already exists');
    });

    it('rejects duplicate email, naming the email field', async () => {
      mockValidateUserId.mockResolvedValue({ valid: true, errors: [] });
      mockUserRepo.findRole.mockResolvedValue({ name: 'ADMIN', hierarchyLevel: 5, isActive: true });
      mockUserRepo.findByUsernameOrEmail.mockResolvedValue({ username: 'someoneelse', email: 't@t.com' });

      await expect(userService.create({ username: 'newuser', fullName: 'T', email: 't@t.com', department: 'QA', role: 'ADMIN', password: 'p' }, ctx))
        .rejects.toThrow('Email already exists');
    });

    it('rejects creating higher hierarchy role', async () => {
      mockValidateUserId.mockResolvedValue({ valid: true, errors: [] });
      mockUserRepo.findRole.mockResolvedValueOnce({ name: 'ADMIN', hierarchyLevel: 5, isActive: true });
      mockUserRepo.findRole.mockResolvedValueOnce({ name: 'SUPER_ADMIN', hierarchyLevel: 6, isActive: true });
      mockUserRepo.findByUsernameOrEmail.mockResolvedValue(null);

      await expect(userService.create({ username: 'new', fullName: 'T', email: 't@t.com', department: 'QA', role: 'SUPER_ADMIN', password: 'p' }, ctx))
        .rejects.toThrow('Cannot create');
    });
  });

  // ── update ──
  describe('update', () => {
    it('updates user fields', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', fullName: 'Old', email: 'old@t.com', role: 'OP', status: 'ENABLED', department: 'QA', username: 'u1' });
      mockUserRepo.updateAudited.mockImplementation(withRow({ id: '1', fullName: 'New', email: 'old@t.com', role: 'OP', status: 'ENABLED', username: 'u1' }));

      const result = await userService.update('1', { fullName: 'New' }, ctx, R);
      expect(result.fullName).toBe('New');
    });

    it('throws NotFoundError for missing user', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue(null);
      await expect(userService.update('bad', {}, ctx, R)).rejects.toThrow('not found');
    });

    it('normalizes a blank email to null (no @unique collision across no-email users)', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', fullName: 'Old', email: 'old@t.com', role: 'OP', status: 'ENABLED', department: 'QA', username: 'u1' });
      mockUserRepo.updateAudited.mockImplementation(withRow({ id: '1', fullName: 'Old', email: null, role: 'OP', status: 'ENABLED', username: 'u1' }));

      // The reported bug's core: an emailless user's edit form submits an empty
      // email. Update must succeed and store NULL, not '' (which would collide
      // on the @unique index across multiple no-email users).
      await userService.update('1', { email: '' }, ctx, R);
      expect(mockUserRepo.updateAudited).toHaveBeenCalledWith('1', expect.objectContaining({ email: null }), expect.any(Function), undefined);
      // The blank email must NOT trigger the duplicate-email probe.
      expect(mockUserRepo.findByEmail).not.toHaveBeenCalled();
    });
  });

  // ── delete ──
  describe('delete', () => {
    // deleteAudited runs the service's audit callback inside its transaction
    // with the rows it read there (F-17, 2026-12-02); `TX` stands for that tx.
    const TX = { tx: true };
    const runAuditWith = (rows: any[]) => mockUserRepo.deleteAudited.mockImplementation(async (_ids: string[], audit: any) => {
      await audit(TX, rows);
      return rows;
    });

    it('deletes the user and writes USER_DELETED through the delete\'s own transaction', async () => {
      const u2 = { id: '2', username: 'u2', fullName: 'F', email: 'e', role: 'OP', status: 'ENABLED' };
      mockUserRepo.findByIdFull.mockResolvedValue(u2);
      runAuditWith([u2]);

      await userService.delete('2', 'different-user', ctx, R);
      expect(mockUserRepo.deleteAudited).toHaveBeenCalledWith(['2'], expect.any(Function));
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
        action: 'USER_DELETED', targetId: '2', beforeValue: { username: 'u2', fullName: 'F', email: 'e', role: 'OP', status: 'ENABLED' },
      }), TX);
    });

    it('prevents self-deletion', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: 'me' });
      await expect(userService.delete('me', 'me', ctx, R)).rejects.toThrow('own account');
      expect(mockUserRepo.deleteAudited).not.toHaveBeenCalled();
    });

    it('re-checks the row read inside the transaction: a user made SUPER_ADMIN meanwhile is refused, nothing audited', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '2', username: 'u2', role: 'OP' });
      runAuditWith([{ id: '2', username: 'u2', fullName: 'F', email: null, role: 'SUPER_ADMIN', status: 'ENABLED' }]);
      await expect(userService.delete('2', 'other', ctx, R)).rejects.toThrow('Cannot delete SUPER_ADMIN users');
      expect(mockAuditLog).not.toHaveBeenCalled();
    });

    it('a user deleted by someone else before the transaction is 404, nothing audited', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '2', username: 'u2', role: 'OP' });
      runAuditWith([]);
      await expect(userService.delete('2', 'other', ctx, R)).rejects.toThrow('User not found');
      expect(mockAuditLog).not.toHaveBeenCalled();
    });
  });

  // ── bulkDelete ──
  describe('bulkDelete', () => {
    const TX = { tx: true };

    it('deletes multiple users, one BULK_USER_DELETED row each, through the delete\'s own transaction', async () => {
      const rows = [
        { id: '1', username: 'u1', fullName: 'F1', email: null, role: 'OP', status: 'ENABLED' },
        { id: '2', username: 'u2', fullName: 'F2', email: null, role: 'OP', status: 'ENABLED' },
      ];
      mockUserRepo.findManyByIds.mockResolvedValue(rows);
      mockUserRepo.deleteAudited.mockImplementation(async (_ids: string[], audit: any) => { await audit(TX, rows); return rows; });

      const result = await userService.bulkDelete(['1', '2'], 'admin-id', ctx, R);
      expect(result).toEqual({ deletedCount: 2, deletedUsers: [{ id: '1', username: 'u1' }, { id: '2', username: 'u2' }] });
      expect(mockAuditLog).toHaveBeenCalledTimes(2);
      for (const call of mockAuditLog.mock.calls) {
        expect(call[0]).toMatchObject({ action: 'BULK_USER_DELETED' });
        expect(call[1]).toBe(TX);
      }
    });

    it('answers with the rows deleted in the transaction, not the ones read before it', async () => {
      mockUserRepo.findManyByIds.mockResolvedValue([
        { id: '1', username: 'u1', role: 'OP' }, { id: '2', username: 'u2', role: 'OP' },
      ]);
      const inTx = [{ id: '2', username: 'u2', fullName: 'F2', email: null, role: 'OP', status: 'ENABLED' }];
      mockUserRepo.deleteAudited.mockImplementation(async (_ids: string[], audit: any) => { await audit(TX, inTx); return inTx; });
      const result = await userService.bulkDelete(['1', '2'], 'admin-id', ctx, R);
      expect(result).toEqual({ deletedCount: 1, deletedUsers: [{ id: '2', username: 'u2' }] });
      expect(mockAuditLog).toHaveBeenCalledTimes(1);
    });

    it('prevents deleting SUPER_ADMIN users', async () => {
      mockUserRepo.findManyByIds.mockResolvedValue([{ id: '1', username: 'sa', role: 'SUPER_ADMIN', status: 'ENABLED' }]);

      await expect(userService.bulkDelete(['1'], 'admin-id', ctx, R)).rejects.toThrow('SUPER_ADMIN');
    });

    it('prevents deleting own account', async () => {
      await expect(userService.bulkDelete(['me'], 'me', ctx, R)).rejects.toThrow('own account');
    });
  });

  // ── enable/disable ──
  describe('enable', () => {
    it('enables user and creates notification', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', username: 'u1', fullName: 'F', status: 'DISABLED' });
      mockUserRepo.updateAudited.mockImplementation(withRow({}));

      await userService.enable('1', ctx, R);
      expect(mockUserRepo.updateAudited).toHaveBeenCalledWith('1', expect.objectContaining({ status: 'ENABLED' }), expect.any(Function), undefined);
      expect(mockCreateNotification).toHaveBeenCalled();
    });
  });

  describe('disable', () => {
    it('disables user and terminates sessions', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', username: 'u1', fullName: 'F', status: 'ENABLED' });
      mockUserRepo.updateAudited.mockImplementation(withRow({}));
      mockUserRepo.terminateSessions.mockResolvedValue({ count: 1 });

      await userService.disable('1', ctx, R);
      expect(mockUserRepo.terminateSessions).toHaveBeenCalledWith('1', 'account_disabled');
    });
  });

  // 2026-12-02: Unlock is the only way out of a lock.
  describe('enable / disable / edit status refuse a LOCKED account', () => {
    it.each([
      ['enable', () => userService.enable('1', ctx, R)],
      ['disable', () => userService.disable('1', ctx, R)],
      ['update status', () => userService.update('1', { status: 'ENABLED' } as any, ctx, R)],
    ])('%s: 409 ACCOUNT_LOCKED_USE_UNLOCK, nothing written', async (_n, call) => {
      mockUserRepo.findRole.mockImplementation(roleByName);
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', username: 'u1', fullName: 'F', role: 'OP', status: 'LOCKED', failedLoginAttempts: 5 });
      mockUserRepo.findById.mockResolvedValue({ id: '1', username: 'u1', role: 'OP', status: 'LOCKED' });
      await expect(call()).rejects.toMatchObject({ statusCode: 409, code: 'ACCOUNT_LOCKED_USE_UNLOCK', message: 'This account is locked. Use Unlock.' });
      expect(mockUserRepo.updateAudited).not.toHaveBeenCalled();
      expect(mockAuditLog).not.toHaveBeenCalled();
      expect(mockUserRepo.terminateSessions).not.toHaveBeenCalled();
    });
  });

  // 2026-12-02 (operator): an administrator's Lock.
  describe('lock', () => {
    const enabled = { id: '1', username: 'u1', fullName: 'F', role: 'OP', status: 'ENABLED', failedLoginAttempts: 1 };
    beforeEach(() => {
      mockUserRepo.findRole.mockImplementation(roleByName);
    });

    it('locks an ENABLED account: audit in the tx, sessions ended, notified', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue(enabled);
      mockUserRepo.terminateSessions.mockResolvedValue({ count: 1 });
      await userService.lock('1', ctx, '  Shared password  ');
      expect(mockUserRepo.updateAudited).toHaveBeenCalledWith('1', expect.objectContaining({ status: 'LOCKED', lockedAt: expect.any(Date), updatedBy: 'admin' }), expect.any(Function));
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
        action: 'ACCOUNT_LOCKED_BY_ADMIN', targetId: '1', reason: 'Shared password',
        beforeValue: expect.objectContaining({ status: 'ENABLED' }), afterValue: expect.objectContaining({ status: 'LOCKED' }),
      }), TXU);
      expect(mockUserRepo.terminateSessions).toHaveBeenCalledWith('1', 'account_locked');
      expect(mockCreateNotification).toHaveBeenCalledTimes(2);
      expect(mockCreateNotification).toHaveBeenCalledWith(expect.objectContaining({ type: 'ACCOUNT_LOCKED', forUserId: 'u1' }));
      expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'USER_LOCKED' }));
    });

    it.each([
      ['own account', { ...enabled, id: 'sub-1' }, 'sub-1', /own account/],
      ['a Super Admin', { ...enabled, role: 'SUPER_ADMIN' }, '1', /Super Admin account cannot be locked/],
      ['a DISABLED account', { ...enabled, status: 'DISABLED' }, '1', 'Only an enabled account can be locked (this one is DISABLED).'],
      ['a LOCKED account', { ...enabled, status: 'LOCKED' }, '1', 'Only an enabled account can be locked (this one is LOCKED).'],
    ])('refuses %s; nothing written', async (_n, target, id, message) => {
      mockUserRepo.findByIdFull.mockResolvedValue(target);
      await expect(userService.lock(id as string, ctx, R)).rejects.toThrow(message as RegExp | string);
      expect(mockUserRepo.updateAudited).not.toHaveBeenCalled();
      expect(mockUserRepo.terminateSessions).not.toHaveBeenCalled();
      expect(mockCreateNotification).not.toHaveBeenCalled();
    });

    it('refuses an unknown user and a reason that is too short', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue(null);
      await expect(userService.lock('1', ctx, R)).rejects.toThrow('User not found');
      mockUserRepo.findByIdFull.mockResolvedValue(enabled);
      await expect(userService.lock('1', ctx, 'abc')).rejects.toThrow();
      expect(mockUserRepo.updateAudited).not.toHaveBeenCalled();
    });
  });

  // ── unlock ──
  describe('unlock', () => {
    it('unlocks with new temp password', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', username: 'u1', fullName: 'F', status: 'LOCKED', failedLoginAttempts: 5 });
      mockHashPassword.mockResolvedValue('new-hash');
      mockUserRepo.getPasswordExpiresAt.mockResolvedValue(new Date());

      await userService.unlock('1', 'TempPass@1', ctx, R);
      expect(mockUserRepo.unlockUser).toHaveBeenCalled();
    });

    it('terminates the target user\'s active sessions (compromise response)', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', username: 'u1', fullName: 'F', status: 'LOCKED', failedLoginAttempts: 5 });
      mockHashPassword.mockResolvedValue('new-hash');
      mockUserRepo.getPasswordExpiresAt.mockResolvedValue(new Date());
      mockUserRepo.terminateSessions.mockResolvedValue({ count: 2 });

      await userService.unlock('1', 'TempPass@1', ctx, R);
      expect(mockUserRepo.terminateSessions).toHaveBeenCalledWith('1', 'account_unlocked');
    });
  });

  describe('resetPassword', () => {
    it('terminates the target user\'s active sessions (compromise response)', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', username: 'u1', fullName: 'F', status: 'ENABLED' });
      mockHashPassword.mockResolvedValue('new-hash');
      mockUserRepo.getPasswordExpiresAt.mockResolvedValue(new Date());
      mockUserRepo.terminateSessions.mockResolvedValue({ count: 1 });

      await userService.resetPassword('1', 'NewPass@1', ctx, R);
      expect(mockUserRepo.terminateSessions).toHaveBeenCalledWith('1', 'password_reset');
    });

    // 2026-12-02: a reset would lift a lock; Unlock is the only way out of one.
    it('refuses a LOCKED account (409 ACCOUNT_LOCKED_USE_UNLOCK); nothing written', async () => {
      mockUserRepo.findRole.mockImplementation(roleByName);
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', username: 'u1', fullName: 'F', role: 'OP', status: 'LOCKED', failedLoginAttempts: 5 });
      await expect(userService.resetPassword('1', 'NewPass@1', ctx, R)).rejects.toMatchObject({ statusCode: 409, code: 'ACCOUNT_LOCKED_USE_UNLOCK' });
      await expect(userService.assertPasswordSettable('1', 'ADMIN')).rejects.toMatchObject({ statusCode: 409, code: 'ACCOUNT_LOCKED_USE_UNLOCK' });
      expect(mockHashPassword).not.toHaveBeenCalled();
      expect(mockUserRepo.resetPassword).not.toHaveBeenCalled();
      expect(mockUserRepo.terminateSessions).not.toHaveBeenCalled();
    });
  });

  // ── 2026-12-01: department is mandatory (create + every edit) ──
  describe('department is mandatory', () => {
    const user = { id: '1', username: 'u1', fullName: 'F', email: 'e', role: 'OP', status: 'ENABLED', failedLoginAttempts: 0 };
    beforeEach(() => { mockUserRepo.findRole.mockImplementation(roleByName); });

    it.each([[undefined], [''], ['     ']])('create refuses department %j before any lookup', async (department) => {
      await expect(userService.create({ username: 'EMP009', fullName: 'T', department, role: 'OP', password: 'Test@Pass1234' } as any, ctx))
        .rejects.toMatchObject({ statusCode: 400, code: 'DEPARTMENT_REQUIRED' });
      expect(mockUserRepo.findRole).not.toHaveBeenCalled();
      expect(mockUserRepo.createAudited).not.toHaveBeenCalled();
    });

    it('create refuses a department over 50 characters, counted as typed (& is one character, DECISIONS #83)', async () => {
      // 'R&D ' x 13 = 51 after trimming. (12 copies, 47 characters, used to be refused: escaped to 'R&amp;D ' x 12 = 96.)
      await expect(userService.create({ username: 'EMP009', fullName: 'T', department: 'R&D '.repeat(13), role: 'OP', password: 'Test@Pass1234' }, ctx))
        .rejects.toMatchObject({ statusCode: 400, code: 'DEPARTMENT_TOO_LONG' });
    });

    it('update refuses blanking a department', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ ...user, department: 'QA' });
      for (const department of ['', '   ', null]) {
        await expect(userService.update('1', { department }, ctx, R)).rejects.toMatchObject({ statusCode: 400, code: 'DEPARTMENT_REQUIRED' });
      }
      expect(mockUserRepo.updateAudited).not.toHaveBeenCalled();
    });

    it('a role-only edit of a user with NO department on record is refused; supplying one lets it through, stored trimmed', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ ...user, department: null });
      await expect(userService.update('1', { role: 'OP' }, ctx, R))
        .rejects.toMatchObject({ statusCode: 400, code: 'DEPARTMENT_REQUIRED', message: expect.stringContaining('user "u1" has none on record') });
      expect(mockUserRepo.updateAudited).not.toHaveBeenCalled();
      mockUserRepo.updateAudited.mockImplementation(withRow({ id: '1', username: 'u1', fullName: 'F', email: 'e', role: 'OP', status: 'ENABLED' }));
      await userService.update('1', { role: 'OP', department: '  Stores  ' }, ctx, R);
      expect(mockUserRepo.updateAudited).toHaveBeenCalledWith('1', expect.objectContaining({ department: 'Stores' }), expect.any(Function), undefined);
    });

    it('a role-only edit of a user WITH a department on record needs none in the body', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ ...user, department: 'QA' });
      mockUserRepo.updateAudited.mockImplementation(withRow({ id: '1', username: 'u1', fullName: 'F', email: 'e', role: 'OP', status: 'ENABLED' }));
      await userService.update('1', { role: 'OP' }, ctx, R);
      expect(mockUserRepo.updateAudited.mock.calls[0][1]).not.toHaveProperty('department');
    });
  });

  // ── 2026-12-01: the change reason (THE remarks rule) ──
  describe('change reason on account changes', () => {
    const target = { id: '1', username: 'u1', fullName: 'F', email: 'e', role: 'OP', status: 'DISABLED', department: 'QA', failedLoginAttempts: 0 };
    // Caller and target at the same level: the privilege guard lets it through.
    beforeEach(() => { mockUserRepo.findRole.mockImplementation(roleByName); });

    it.each([
      ['enable', () => userService.enable('1', ctx, '   ')],
      ['disable', () => userService.disable('1', ctx, 'abc')],
      ['delete', () => userService.delete('1', 'other', ctx, '')],
      ['bulkDelete', () => userService.bulkDelete(['1'], 'other', ctx, '    x   ')],
      ['update', () => userService.update('1', { fullName: 'N' }, ctx, 'shrt')],
      ['unlock', () => userService.unlock('1', 'TempPass@1', ctx, undefined as unknown as string)],
      ['resetPassword', () => userService.resetPassword('1', 'NewPass@1', ctx, '  ab  ')],
    ])('%s refuses a blank / short reason before touching anything', async (_name, call) => {
      mockUserRepo.findByIdFull.mockResolvedValue(target);
      mockUserRepo.findManyByIds.mockResolvedValue([target]);
      await expect(call()).rejects.toMatchObject({ code: 'REMARKS_REQUIRED', statusCode: 400 });
      expect(mockUserRepo.findByIdFull).not.toHaveBeenCalled();
      expect(mockUserRepo.updateAudited).not.toHaveBeenCalled();
      expect(mockAuditLog).not.toHaveBeenCalled();
    });

    it('enable writes the TRIMMED reason to the audit row', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue(target);
      mockUserRepo.updateAudited.mockImplementation(withRow({}));
      await userService.enable('1', ctx, '  Returned from leave  ');
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'USER_ENABLED', reason: 'Returned from leave' }), TXU);
    });

    it('update keeps `reason` out of the user row and puts it on USER_UPDATED', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ ...target, status: 'ENABLED' });
      mockUserRepo.updateAudited.mockImplementation(withRow({ id: '1', username: 'u1', fullName: 'N', email: 'e', role: 'OP', status: 'ENABLED' }));
      await userService.update('1', { fullName: 'N', reason: 'smuggled' } as any, ctx, 'Name corrected per HR');
      expect(mockUserRepo.updateAudited.mock.calls[0][1]).not.toHaveProperty('reason');
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'USER_UPDATED', reason: 'Name corrected per HR' }), TXU);
    });

    it('processResetRequest refuses remarks under 3 characters and audits the notes on approve', async () => {
      await expect(userService.processResetRequest('req-1', 'approve', 'NewPass@1', 'ok', ctx)).rejects.toMatchObject({ code: 'REMARKS_REQUIRED' });
      expect(mockUserRepo.findResetRequestById).not.toHaveBeenCalled();

      mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-1', userId: 'user-1', status: 'PENDING' });
      mockUserRepo.findById.mockResolvedValue({ id: 'user-1', username: 'u1', role: 'OPERATOR' });
      mockUserRepo.findRole.mockImplementation(roleByName);
      mockHashPassword.mockResolvedValue('hash');
      mockUserRepo.getPasswordExpiresAt.mockResolvedValue(null);
      await userService.processResetRequest('req-1', 'approve', 'NewPass@1', '  Caller verified by phone  ', ctx);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
        action: 'PASSWORD_RESET_REQUEST_APPROVED', reason: 'Caller verified by phone',
      }), TXU);
    });
  });

  // ── processResetRequest ──
  describe('processResetRequest', () => {
    // 2026-12-02: approving would lift a lock — refused; rejecting still works.
    it('approve refuses a LOCKED account (nothing written); reject still works', async () => {
      mockUserRepo.findRole.mockImplementation(roleByName);
      mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-1', userId: 'user-1', status: 'PENDING' });
      mockUserRepo.findById.mockResolvedValue({ id: 'user-1', username: 'u1', role: 'OP' });
      mockUserRepo.findByIdFull.mockResolvedValue({ id: 'user-1', username: 'u1', fullName: 'F', role: 'OP', status: 'LOCKED' });
      await expect(userService.processResetRequest('req-1', 'approve', 'NewPass@1', NOTES, ctx)).rejects.toMatchObject({ statusCode: 409, code: 'ACCOUNT_LOCKED_USE_UNLOCK' });
      await expect(userService.assertResetRequestApprovable('req-1', 'ADMIN')).rejects.toMatchObject({ statusCode: 409, code: 'ACCOUNT_LOCKED_USE_UNLOCK' });
      expect(mockUserRepo.approveResetRequest).not.toHaveBeenCalled();
      expect(mockCreateNotification).not.toHaveBeenCalled();
      const result = await userService.processResetRequest('req-1', 'reject', undefined, NOTES, ctx);
      expect(result.message).toContain('rejected');
      expect(mockUserRepo.rejectResetRequest).toHaveBeenCalled();
    });

    it('approves reset request', async () => {
      mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-1', userId: 'admin', status: 'PENDING' });
      mockUserRepo.findById.mockResolvedValue({ id: 'user-1', username: 'admin' });
      // The account the approval re-checks (assertPasswordSettable): enabled, local.
      mockUserRepo.findByIdFull.mockResolvedValue({ id: 'user-1', username: 'admin', status: 'ENABLED' });
      mockHashPassword.mockResolvedValue('hash');
      mockUserRepo.getPasswordExpiresAt.mockResolvedValue(null);

      const result = await userService.processResetRequest('req-1', 'approve', 'NewPass@1', NOTES, ctx);
      expect(result.message).toContain('approved');
    });

    it('rejects reset request', async () => {
      mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-1', userId: 'admin', status: 'PENDING' });
      mockUserRepo.findById.mockResolvedValue({ id: 'user-1', username: 'admin' });

      const result = await userService.processResetRequest('req-1', 'reject', undefined, 'reason', ctx);
      expect(result.message).toContain('rejected');
    });

    it('throws for already processed request', async () => {
      mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-1', status: 'APPROVED' });

      await expect(userService.processResetRequest('req-1', 'approve', 'pass', NOTES, ctx))
        .rejects.toThrow('already been processed');
    });
  });

  // ── privilege boundary (audit C2 fix) ──
  // A non-SUPER_ADMIN caller must not be able to reset/unlock/disable a user
  // whose role is higher than theirs (the ADMIN -> SUPER_ADMIN takeover).
  describe('privilege boundary (audit C2)', () => {
    const adminCtx = { ...ctx, userRole: 'ADMIN' };
    const levels: Record<string, number> = { ADMIN: 5, SUPER_ADMIN: 6, OPERATOR: 2 };
    const byLevel = (name: string) => Promise.resolve({ name, hierarchyLevel: levels[name], isActive: true });

    beforeEach(() => {
      mockUserRepo.findRole.mockImplementation((n: string) => byLevel(n));
      mockHashPassword.mockResolvedValue('new-hash');
      mockUserRepo.getPasswordExpiresAt.mockResolvedValue(new Date());
      mockUserRepo.updateAudited.mockImplementation(withRow({ id: 'sa', username: 'superadmin' }));
    });

    it('ADMIN cannot resetPassword a SUPER_ADMIN', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: 'sa', username: 'superadmin', fullName: 'SA', role: 'SUPER_ADMIN', status: 'ENABLED' });
      await expect(userService.resetPassword('sa', 'NewPass@1', adminCtx, R)).rejects.toThrow(/Only a higher role can manage this account/);
      expect(mockUserRepo.resetPassword).not.toHaveBeenCalled();
    });

    it('ADMIN cannot unlock a SUPER_ADMIN', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: 'sa', username: 'superadmin', fullName: 'SA', role: 'SUPER_ADMIN', status: 'LOCKED', failedLoginAttempts: 5 });
      await expect(userService.unlock('sa', 'NewPass@1', adminCtx, R)).rejects.toThrow(/Only a higher role can manage this account/);
      expect(mockUserRepo.unlockUser).not.toHaveBeenCalled();
    });

    it('ADMIN cannot disable a SUPER_ADMIN', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: 'sa', username: 'superadmin', fullName: 'SA', role: 'SUPER_ADMIN', status: 'ENABLED' });
      await expect(userService.disable('sa', adminCtx, R)).rejects.toThrow(/Only a higher role can manage this account/);
      expect(mockUserRepo.updateAudited).not.toHaveBeenCalled();
    });

    it('ADMIN CAN resetPassword a lower-level user', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: 'op', username: 'op1', fullName: 'Op', role: 'OPERATOR', status: 'ENABLED' });
      await userService.resetPassword('op', 'NewPass@1', adminCtx, R);
      expect(mockUserRepo.resetPassword).toHaveBeenCalled();
    });

    // The C2 remediation missed processResetRequest — the reset-request approval
    // path also sets an attacker-chosen password on the target. A PENDING request
    // for a SUPER_ADMIN can be created via the public forgot-password flow, so an
    // ADMIN approving it would be a second ADMIN -> SUPER_ADMIN takeover door.
    it('ADMIN cannot approve a reset request for a SUPER_ADMIN', async () => {
      mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-1', userId: 'sa', status: 'PENDING' });
      mockUserRepo.findById.mockResolvedValue({ id: 'sa', username: 'superadmin', role: 'SUPER_ADMIN' });
      await expect(userService.processResetRequest('req-1', 'approve', 'NewPass@1', NOTES, adminCtx)).rejects.toThrow(/Only a higher role can manage this account/);
      expect(mockUserRepo.approveResetRequest).not.toHaveBeenCalled();
    });

    it('ADMIN cannot reject a reset request for a SUPER_ADMIN', async () => {
      mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-1', userId: 'sa', status: 'PENDING' });
      mockUserRepo.findById.mockResolvedValue({ id: 'sa', username: 'superadmin', role: 'SUPER_ADMIN' });
      await expect(userService.processResetRequest('req-1', 'reject', undefined, 'not allowed', adminCtx)).rejects.toThrow(/Only a higher role can manage this account/);
      expect(mockUserRepo.rejectResetRequest).not.toHaveBeenCalled();
    });

    // WAPT-07 (operator 2026-12-16: "only super admin can manage an admin", DECISIONS #86): a PEER of the caller's own
    // rank is out of reach too. One ADMIN resetting another learned the temporary password and could sign as them.
    describe('WAPT-07: an ADMIN cannot manage another ADMIN (or its own account here); the Super Admin can', () => {
      const peer = { id: 'ad2', username: 'admin2', fullName: 'Admin Two', role: 'ADMIN', status: 'ENABLED', department: 'QA', failedLoginAttempts: 0 };
      const OUT = /Only a higher role can manage this account/;
      const saCtx = { ...ctx, userRole: 'SUPER_ADMIN' };

      it('resetPassword, unlock, disable, enable, lock and edit are all refused; nothing is written', async () => {
        mockUserRepo.findByIdFull.mockResolvedValue(peer);
        mockUserRepo.findById.mockResolvedValue(peer);
        await expect(userService.resetPassword('ad2', 'NewPass@1', adminCtx, R)).rejects.toThrow(OUT);
        mockUserRepo.findByIdFull.mockResolvedValue({ ...peer, status: 'LOCKED', failedLoginAttempts: 3 });
        mockUserRepo.findById.mockResolvedValue({ ...peer, status: 'LOCKED' });
        await expect(userService.unlock('ad2', 'NewPass@1', adminCtx, R)).rejects.toThrow(OUT);
        mockUserRepo.findByIdFull.mockResolvedValue(peer);
        mockUserRepo.findById.mockResolvedValue(peer);
        await expect(userService.disable('ad2', adminCtx, R)).rejects.toThrow(OUT);
        await expect(userService.lock('ad2', adminCtx, R)).rejects.toThrow(OUT);
        await expect(userService.update('ad2', { email: 'x@y.test' }, adminCtx, R)).rejects.toThrow(OUT);
        mockUserRepo.findByIdFull.mockResolvedValue({ ...peer, status: 'DISABLED' });
        mockUserRepo.findById.mockResolvedValue({ ...peer, status: 'DISABLED' });
        await expect(userService.enable('ad2', adminCtx, R)).rejects.toThrow(OUT);
        for (const m of ['resetPassword', 'unlockUser', 'updateAudited', 'clearLock'] as const) expect(mockUserRepo[m]).not.toHaveBeenCalled();
        expect(mockAuditLog).not.toHaveBeenCalled();
      });

      it("approving or rejecting another ADMIN's reset request is refused; the pre-sign check says so too", async () => {
        mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-2', userId: 'ad2', status: 'PENDING' });
        mockUserRepo.findById.mockResolvedValue(peer);
        await expect(userService.processResetRequest('req-2', 'approve', 'NewPass@1', NOTES, adminCtx)).rejects.toThrow(OUT);
        await expect(userService.processResetRequest('req-2', 'reject', undefined, 'not mine', adminCtx)).rejects.toThrow(OUT);
        await expect(userService.assertResetRequestReachable('req-2', 'ADMIN')).rejects.toThrow(OUT);
        await expect(userService.assertResetRequestApprovable('req-2', 'ADMIN')).rejects.toThrow(OUT);
        expect(mockUserRepo.approveResetRequest).not.toHaveBeenCalled();
        expect(mockUserRepo.rejectResetRequest).not.toHaveBeenCalled();
      });

      it('the Super Admin still manages an ADMIN (reset password, reset request)', async () => {
        mockUserRepo.findByIdFull.mockResolvedValue(peer);
        mockUserRepo.findById.mockResolvedValue(peer);
        await userService.resetPassword('ad2', 'NewPass@1', saCtx, R);
        expect(mockUserRepo.resetPassword).toHaveBeenCalled();
        mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-2', userId: 'ad2', status: 'PENDING' });
        await expect(userService.assertResetRequestReachable('req-2', 'SUPER_ADMIN')).resolves.toBeUndefined();
      });
    });

    it('ADMIN CAN approve a reset request for a lower-level user', async () => {
      mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-1', userId: 'op', status: 'PENDING' });
      mockUserRepo.findById.mockResolvedValue({ id: 'op', username: 'op1', role: 'OPERATOR' });
      await userService.processResetRequest('req-1', 'approve', 'NewPass@1', NOTES, adminCtx);
      expect(mockUserRepo.approveResetRequest).toHaveBeenCalled();
    });
  });

  // ── password-policy parity on administrator-set credentials ──
  // create() has always called validatePasswordPolicy; unlock/resetPassword/
  // approve did not, so the configured complexity policy was silently bypassed
  // for every admin-set temporary password (the route's minLength 8 is a floor,
  // not the policy). These run the REAL validator against the test DB's policy
  // (minLength 8, all complexity flags on) rather than a mock, so they assert
  // enforcement and not merely that a function was called.
  describe('password policy on admin-set credentials', () => {
    // 8 chars, lowercase only: passes the route's minLength, fails the policy.
    const WEAK = 'weakpass';

    beforeEach(() => {
      mockUserRepo.findRole.mockImplementation(roleByName);
      mockHashPassword.mockResolvedValue('new-hash');
      mockUserRepo.getPasswordExpiresAt.mockResolvedValue(new Date());
    });

    it('unlock rejects a password that violates the policy', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', username: 'u1', fullName: 'F', role: 'OPERATOR', status: 'LOCKED', failedLoginAttempts: 5 });
      await expect(userService.unlock('1', WEAK, ctx, R)).rejects.toThrow(/uppercase letter/);
      expect(mockUserRepo.unlockUser).not.toHaveBeenCalled();
    });

    it('resetPassword rejects a password that violates the policy', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', username: 'u1', fullName: 'F', role: 'OPERATOR', status: 'ENABLED' });
      await expect(userService.resetPassword('1', WEAK, ctx, R)).rejects.toThrow(/uppercase letter/);
      expect(mockUserRepo.resetPassword).not.toHaveBeenCalled();
    });

    it('processResetRequest approve rejects a password that violates the policy', async () => {
      mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-1', userId: 'user-1', status: 'PENDING' });
      mockUserRepo.findById.mockResolvedValue({ id: 'user-1', username: 'u1', role: 'OPERATOR' });
      await expect(userService.processResetRequest('req-1', 'approve', WEAK, NOTES, ctx))
        .rejects.toThrow(/uppercase letter/);
      expect(mockUserRepo.approveResetRequest).not.toHaveBeenCalled();
    });

    it('resetPassword rejects a password containing the target User ID', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', username: 'emp001', fullName: 'F', role: 'OPERATOR', status: 'ENABLED' });
      // Policy-complex but built around the username — the check the bare
      // minLength floor could never make.
      await expect(userService.resetPassword('1', 'Emp001@2026', ctx, R)).rejects.toThrow(/cannot contain User ID/);
      expect(mockUserRepo.resetPassword).not.toHaveBeenCalled();
    });

    it('still accepts a policy-compliant password', async () => {
      mockUserRepo.findByIdFull.mockResolvedValue({ id: '1', username: 'u1', fullName: 'F', role: 'OPERATOR', status: 'ENABLED' });
      await userService.resetPassword('1', 'NewPass@1', ctx, R);
      expect(mockUserRepo.resetPassword).toHaveBeenCalled();
    });
  });

  // ── 2026-12-02: no account change commits without its audit row ──
  // The rollback itself is proven against the real database in
  // user-change-audit-atomic.e2e.test.ts; here: the row goes through the change's
  // own transaction, and a failed audit write fails the call before anything that
  // runs after the commit (ending sessions, notifications).
  describe('audit rows ride the change\'s own transaction', () => {
    const target = { id: '1', username: 'u1', fullName: 'F', email: 'e', role: 'OP', status: 'LOCKED', department: 'QA', failedLoginAttempts: 5, lockedAt: null, lockoutUntil: null };
    // Each call needs the status it accepts: Unlock a LOCKED account, Enable a
    // DISABLED one, Disable / Lock / reset an ENABLED one (2026-12-02).
    const STATUS_FOR: Record<string, string> = { enable: 'DISABLED', disable: 'ENABLED', lock: 'ENABLED', resetPassword: 'ENABLED', 'approve reset request': 'ENABLED' };
    let status = 'LOCKED';
    const arrange = () => {
      mockUserRepo.findRole.mockImplementation(roleByName);
      mockUserRepo.findByIdFull.mockResolvedValue({ ...target, status });
      mockUserRepo.findResetRequestById.mockResolvedValue({ id: 'req-1', userId: '1', status: 'PENDING' });
      mockUserRepo.findById.mockResolvedValue({ id: '1', username: 'u1', role: 'OP' });
      mockHashPassword.mockResolvedValue('h');
      mockUserRepo.getPasswordExpiresAt.mockResolvedValue(null);
      mockUserRepo.terminateSessions.mockResolvedValue({ count: 0 });
    };

    it.each([
      ['enable', 'USER_ENABLED', () => userService.enable('1', ctx, R)],
      ['disable', 'USER_DISABLED', () => userService.disable('1', ctx, R)],
      ['lock', 'ACCOUNT_LOCKED_BY_ADMIN', () => userService.lock('1', ctx, R)],
      ['update', 'USER_UPDATED', () => userService.update('1', { fullName: 'New Name' }, ctx, R)],
      ['unlock', 'ACCOUNT_UNLOCKED', () => userService.unlock('1', 'TempPass@1', ctx, R)],
      ['resetPassword', 'PASSWORD_RESET', () => userService.resetPassword('1', 'NewPass@1', ctx, R)],
      ['approve reset request', 'PASSWORD_RESET_REQUEST_APPROVED', () => userService.processResetRequest('req-1', 'approve', 'NewPass@1', NOTES, ctx)],
      ['reject reset request', 'PASSWORD_RESET_REQUEST_REJECTED', () => userService.processResetRequest('req-1', 'reject', undefined, NOTES, ctx)],
    ])('%s writes %s through the tx; a failed audit write fails it before any after-commit step', async (name, action, call) => {
      status = STATUS_FOR[name] ?? 'LOCKED';
      arrange();
      await call();
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action }), TXU);

      vi.clearAllMocks();
      arrange();
      mockAuditLog.mockRejectedValue(new Error('simulated: the audit write failed'));
      await expect(call()).rejects.toThrow('simulated: the audit write failed');
      expect(mockUserRepo.terminateSessions).not.toHaveBeenCalled();
      expect(mockCreateNotification).not.toHaveBeenCalled();
    });

    // 2026-12-04: an admin-request approval runs these writes inside ITS transaction
    // (InCallerTx). The caller's tx reaches the repository, and nothing that must
    // follow a commit (ending sessions, notices) runs until the caller runs `after`.
    it('inside a caller\'s transaction: the tx reaches the repository and the after-commit steps wait for the caller', async () => {
      status = 'ENABLED';
      arrange();
      const callerTx = { tx: 'approval' } as any;
      const inTx = { tx: callerTx, after: [] as Array<() => Promise<unknown>> };
      await userService.disable('1', ctx, R, inTx);

      expect(mockUserRepo.updateAudited).toHaveBeenCalledWith('1', expect.objectContaining({ status: 'DISABLED' }), expect.any(Function), callerTx);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'USER_DISABLED' }), TXU);
      expect(mockUserRepo.terminateSessions).not.toHaveBeenCalled();
      expect(mockCreateNotification).not.toHaveBeenCalled();
      expect(inTx.after).toHaveLength(1);

      for (const step of inTx.after) await step();
      expect(mockUserRepo.terminateSessions).toHaveBeenCalledWith('1', 'account_disabled');
      expect(mockCreateNotification).toHaveBeenCalledTimes(2);
    });
  });
});
