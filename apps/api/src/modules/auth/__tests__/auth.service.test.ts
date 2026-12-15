import { describe, it, expect, beforeEach, vi } from 'vitest';

// ── Hoisted mocks ──────────────────────────────────────────
const {
  mockRepo,
  mockHashPassword,
  mockVerifyPassword,
  mockSignToken,
  mockSignVerificationToken,
  mockVerifyToken,
  mockAuditLog,
  mockCreateNotification,
  mockResolveTabletAccess,
} = vi.hoisted(() => ({
  mockRepo: {
    findUserByUsername: vi.fn(),
    findUserById: vi.fn(),
    findUserByIdSelect: vi.fn(),
    getRolePermissions: vi.fn(),
    findUserByEmail: vi.fn(),
    updateUser: vi.fn(),
    incrementFailedLoginAttempts: vi.fn(),
    lockAccountIfNotLocked: vi.fn(),
    updateUserProfile: vi.fn(),
    findActiveSessions: vi.fn(),
    findActiveSessionsByIp: vi.fn(),
    terminateActiveSessions: vi.fn(),
    terminateSession: vi.fn(),
    findSessionById: vi.fn(),
    createSession: vi.fn(),
    getSessionConfig: vi.fn(),
    getPasswordPolicyConfig: vi.fn(),
    getPasswordPolicyRow: vi.fn(),
    getPasswordHistory: vi.fn(),
    changePassword: vi.fn(),
    findPendingResetRequest: vi.fn(),
    createResetRequest: vi.fn(),
    terminateOtherSessions: vi.fn(),
    transaction: vi.fn(),
  },
  mockHashPassword: vi.fn(),
  mockVerifyPassword: vi.fn(),
  mockSignToken: vi.fn(),
  mockSignVerificationToken: vi.fn(),
  mockVerifyToken: vi.fn(),
  mockAuditLog: vi.fn(),
  mockCreateNotification: vi.fn(),
  mockResolveTabletAccess: vi.fn(),
}));

// 2026-12-03: every change and its audit row commit in ONE transaction
// (`authRepository.transaction`). The fake runs the callback with this marker,
// and each write and its `auditLog` are asserted to receive it.
const TX = { transaction: 'auth-test' };

vi.mock('../auth.repository.js', () => ({ authRepository: mockRepo }));
vi.mock('../../../lib/password.js', () => ({ hashPassword: mockHashPassword, verifyPassword: mockVerifyPassword }));
vi.mock('../../../lib/jwt.js', () => ({ signToken: mockSignToken, signVerificationToken: mockSignVerificationToken, verifyToken: mockVerifyToken }));
vi.mock('../../../lib/audit.js', () => ({ auditLog: mockAuditLog }));
vi.mock('../../notifications/notification.service.js', () => ({ createNotification: mockCreateNotification }));
// The login / lock notifications are fire-and-forget; unmocked they queried the
// real database after the test had moved on (and logged "Engine is not yet
// connected" as the file ended). The sibling coverage tests mock it the same way.
vi.mock('../../notification-delivery/notification-dispatcher.js', async (orig) => ({
  ...(await orig<object>()),
  dispatchNotification: async () => undefined,
}));
vi.mock('../../../lib/tablet-access.js', async () => ({
  ...(await vi.importActual<object>('../../../lib/tablet-access.js')),
  resolveTabletAccess: mockResolveTabletAccess,
}));

import { authService } from '../auth.service.js';

// ── Helpers ─────────────────────────────────────────────────
function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1', username: 'admin', fullName: 'Admin User',
    email: 'admin@test.com', department: 'QA', role: 'ADMIN', status: 'ENABLED',
    passwordHash: '$2b$12$hash', failedLoginAttempts: 0,
    forcePasswordChange: false, isTemporaryPassword: false,
    lockoutUntil: null, lockedAt: null,
    passwordExpiresAt: null, passwordChangedAt: new Date(),
    ...overrides,
  };
}

// ── Tests ───────────────────────────────────────────────────
describe('authService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuditLog.mockResolvedValue(undefined);
    mockCreateNotification.mockResolvedValue(undefined);
    mockRepo.getSessionConfig.mockResolvedValue({ sessionDurationHours: 8 });
    mockRepo.getPasswordPolicyConfig.mockResolvedValue({ maxFailedAttempts: 5 });
    // Default to a long-ago policy save so the grace floor doesn't bind.
    mockRepo.getPasswordPolicyRow.mockResolvedValue({
      configValue: { passwordExpiryDays: 90 },
      updatedAt: new Date(Date.now() - 365 * 86400000),
    });
    mockRepo.transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(TX));
    mockRepo.updateUser.mockResolvedValue({ id: 'user-1' });
    // AUTH-01 (2026-12-10): the count is moved in one statement that returns the
    // new total; the lock is conditional and says whether THIS call made it.
    mockRepo.incrementFailedLoginAttempts.mockResolvedValue(1);
    mockRepo.lockAccountIfNotLocked.mockResolvedValue(true);
    mockRepo.createSession.mockResolvedValue({ id: 'sess-tx' });
    mockRepo.terminateSession.mockResolvedValue({});
    mockRepo.terminateActiveSessions.mockResolvedValue({ count: 0, sessionIds: [] });
    mockRepo.terminateOtherSessions.mockResolvedValue({ count: 0, sessionIds: [] });
    mockRepo.updateUserProfile.mockResolvedValue({ id: 'user-1' });
    mockRepo.changePassword.mockResolvedValue([]);
    mockRepo.createResetRequest.mockResolvedValue({});
  });

  // ── login ──
  describe('login', () => {
    it('returns token on successful login', async () => {
      const user = makeUser();
      mockRepo.findUserByUsername.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(true);
      mockRepo.findActiveSessions.mockResolvedValue([]);
      mockRepo.createSession.mockResolvedValue({ id: 'sess-1' });
      mockSignToken.mockResolvedValue('jwt-token');

      const result = await authService.login('admin', 'pass', '127.0.0.1', 'agent');

      expect(result.success).toBe(true);
      expect(result.token).toBe('jwt-token');
      expect(result.user.username).toBe('admin');
      // The session, the counter reset and LOGIN_SUCCESS share one transaction.
      expect(mockRepo.createSession).toHaveBeenCalledWith(user.id, '127.0.0.1', 'agent', 8, TX);
      expect(mockSignToken).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'sess-1' }), 8);
      expect(mockRepo.updateUser).toHaveBeenCalledWith(user.id, expect.objectContaining({ failedLoginAttempts: 0, lockoutUntil: null }), TX);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'LOGIN_SUCCESS', sessionId: 'sess-1' }), TX);
    });

    it('throws USER_NOT_FOUND when no user matches the username', async () => {
      mockRepo.findUserByUsername.mockResolvedValue(null);
      mockVerifyPassword.mockResolvedValue(false); // dummy hash timing

      // The service unified all login failures into a single generic message
      // (security hardening — prevents user enumeration). Both USER_NOT_FOUND
      // and wrong-password paths surface 401 with the same message.
      await expect(authService.login('nobody', 'pass', '127.0.0.1', undefined))
        .rejects.toThrow('User ID or password is incorrect.');
    });

    it('throws ACCOUNT_DISABLED for disabled user (correct password)', async () => {
      mockRepo.findUserByUsername.mockResolvedValue(makeUser({ status: 'DISABLED' }));
      mockVerifyPassword.mockResolvedValue(true);

      await expect(authService.login('admin', 'pass', '127.0.0.1', undefined))
        .rejects.toThrow('disabled');
    });

    it('throws ACCOUNT_LOCKED for locked user without expired lockout (correct password)', async () => {
      const future = new Date(Date.now() + 60000);
      mockRepo.findUserByUsername.mockResolvedValue(makeUser({ status: 'LOCKED', lockoutUntil: future }));
      mockVerifyPassword.mockResolvedValue(true);

      await expect(authService.login('admin', 'pass', '127.0.0.1', undefined))
        .rejects.toThrow('locked');
    });

    // Audit 2026-09-24 (F7): account state must not be disclosed to a caller
    // who has not proved the password — a wrong password on an EXPIRED account
    // answers exactly like a wrong password on a healthy one, and takes no
    // lockout bookkeeping either. (LOCKED: G-02 below; DISABLED: AUTH-02 below.)
    it.each(['EXPIRED'])('wrong password on a %s account answers INVALID_CREDENTIALS, not the state', async (status) => {
      mockRepo.findUserByUsername.mockResolvedValue(makeUser({ status, lockoutUntil: null }));
      mockVerifyPassword.mockResolvedValue(false);

      await expect(authService.login('admin', 'wrong', '127.0.0.1', undefined))
        .rejects.toThrow('User ID or password is incorrect.');
      expect(mockRepo.updateUser).not.toHaveBeenCalled();
    });

    // G-02 (security audit 2026-12-10): under F7 a LOCKED account answered "incorrect" to a wrong password and
    // "locked" to the right one, which told a guesser when they were right. Every password now gets "locked";
    // a wrong one is still recorded and never counted.
    it.each([
      ['the right password', true],
      ['a wrong password', false],
    ])('a LOCKED account answers 403 ACCOUNT_LOCKED to %s (no password oracle)', async (_label, right) => {
      mockRepo.findUserByUsername.mockResolvedValue(makeUser({ status: 'LOCKED', failedLoginAttempts: 3 }));
      mockVerifyPassword.mockResolvedValue(right);

      await expect(authService.login('admin', 'whatever', '127.0.0.1', undefined))
        .rejects.toMatchObject({ statusCode: 403, code: 'ACCOUNT_LOCKED' });
      expect(mockVerifyPassword).toHaveBeenCalled(); // same work either way
      expect(mockRepo.updateUser).not.toHaveBeenCalled();
      expect(mockRepo.createSession).not.toHaveBeenCalled();
      const failedRows = mockAuditLog.mock.calls.filter((c) => c[0]?.action === 'LOGIN_FAILED');
      expect(failedRows).toHaveLength(right ? 0 : 1);
    });

    // AUTH-02 (security audit 2026-12-10, operator 2026-12-11 "Same answer always"): under F7 a DISABLED account
    // answered "incorrect" to a wrong password and "disabled" to the right one, uncounted: an unlimited oracle.
    it.each([
      ['the right password', true, 'OPERATOR'],
      ['a wrong password', false, 'OPERATOR'],
      ['a wrong password (SUPER_ADMIN too)', false, 'SUPER_ADMIN'],
    ])('a DISABLED account answers 403 ACCOUNT_DISABLED to %s (no password oracle)', async (_label, right, role) => {
      mockRepo.findUserByUsername.mockResolvedValue(makeUser({ status: 'DISABLED', role, failedLoginAttempts: 3 }));
      mockVerifyPassword.mockResolvedValue(right);

      await expect(authService.login('admin', 'whatever', '127.0.0.1', undefined))
        .rejects.toMatchObject({ statusCode: 403, code: 'ACCOUNT_DISABLED' });
      expect(mockVerifyPassword).toHaveBeenCalled(); // same work either way
      expect(mockRepo.updateUser).not.toHaveBeenCalled();
      expect(mockRepo.incrementFailedLoginAttempts).not.toHaveBeenCalled();
      expect(mockRepo.createSession).not.toHaveBeenCalled();
      const failedRows = mockAuditLog.mock.calls.filter((c) => c[0]?.action === 'LOGIN_FAILED');
      expect(failedRows).toHaveLength(right ? 0 : 1);
    });

    it('a LOCKED SUPER_ADMIN still answers INVALID_CREDENTIALS to a wrong password (it unlocks itself on the right one)', async () => {
      mockRepo.findUserByUsername.mockResolvedValue(makeUser({ role: 'SUPER_ADMIN', username: 'superadmin', status: 'LOCKED' }));
      mockVerifyPassword.mockResolvedValue(false);

      await expect(authService.login('superadmin', 'wrong', '127.0.0.1', undefined))
        .rejects.toMatchObject({ statusCode: 401, code: 'INVALID_CREDENTIALS' });
    });

    // 2026-12-02 (operator): a lock never lifts by itself. This used to assert
    // the opposite — a LOCKED account whose lockoutUntil had passed was silently
    // re-ENABLED by the next correct password. Locks written before the change
    // carry such a lockoutUntil; they stay locked too.
    it.each([
      ['an old lockoutUntil that has passed', new Date(Date.now() - 60000)],
      ['no lockoutUntil at all', null],
    ])('a LOCKED account with %s stays locked on the correct password', async (_label, lockoutUntil) => {
      const user = makeUser({ status: 'LOCKED', lockoutUntil, failedLoginAttempts: 5 });
      mockRepo.findUserByUsername.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(true);

      await expect(authService.login('admin', 'pass', '127.0.0.1', undefined))
        .rejects.toMatchObject({ statusCode: 403, code: 'ACCOUNT_LOCKED' });
      expect(mockRepo.updateUser).not.toHaveBeenCalled();
      expect(mockRepo.createSession).not.toHaveBeenCalled();
    });

    it('increments failed attempts on wrong password', async () => {
      const user = makeUser({ failedLoginAttempts: 0 });
      mockRepo.findUserByUsername.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(false);
      mockRepo.updateUser.mockResolvedValue(user);

      await expect(authService.login('admin', 'wrong', '127.0.0.1', undefined))
        .rejects.toThrow('User ID or password is incorrect.');

      // AUTH-01: counted by the atomic increment, never as a value computed from
      // the row read before the password check.
      expect(mockRepo.incrementFailedLoginAttempts).toHaveBeenCalledTimes(1);
      expect(mockRepo.incrementFailedLoginAttempts).toHaveBeenCalledWith(user.id);
      expect(mockRepo.updateUser.mock.calls.some((c) => 'failedLoginAttempts' in (c[1] ?? {}))).toBe(false);
      expect(mockRepo.lockAccountIfNotLocked).not.toHaveBeenCalled();
    });

    it('locks account after max failed attempts', async () => {
      const user = makeUser({ failedLoginAttempts: 4 });
      mockRepo.findUserByUsername.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(false);
      mockRepo.updateUser.mockResolvedValue(user);
      mockRepo.incrementFailedLoginAttempts.mockResolvedValue(5);

      await expect(authService.login('admin', 'wrong', '127.0.0.1', undefined))
        .rejects.toThrow('locked');

      // 2026-12-03: the attempt is counted on its own commit; the LOCK and its
      // ACCOUNT_LOCKED row then commit together.
      expect(mockRepo.incrementFailedLoginAttempts).toHaveBeenCalledWith(user.id);
      expect(mockRepo.lockAccountIfNotLocked).toHaveBeenCalledWith(user.id, TX);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'ACCOUNT_LOCKED' }), TX);
      expect(mockCreateNotification).toHaveBeenCalled();
    });

    // AUTH-01 (2026-12-10): in a burst of wrong passwords several requests cross
    // the threshold; only the one whose conditional lock changed the row writes
    // ACCOUNT_LOCKED and sends the notices. The others answer as any wrong
    // password on an already-locked account (F7).
    it('a request whose lock finds the account already locked writes no lock record and no notice', async () => {
      const user = makeUser({ failedLoginAttempts: 0 });
      mockRepo.findUserByUsername.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(false);
      mockRepo.incrementFailedLoginAttempts.mockResolvedValue(9);
      mockRepo.lockAccountIfNotLocked.mockResolvedValue(false);

      await expect(authService.login('admin', 'wrong', '127.0.0.1', undefined))
        .rejects.toMatchObject({ statusCode: 401 });
      expect(mockRepo.lockAccountIfNotLocked).toHaveBeenCalledWith(user.id, TX);
      expect(mockAuditLog.mock.calls.some((c) => c[0]?.action === 'ACCOUNT_LOCKED')).toBe(false);
      expect(mockCreateNotification).not.toHaveBeenCalled();
    });

    it('a failed ACCOUNT_LOCKED audit write leaves the attempt counted but sends no lock notification', async () => {
      const user = makeUser({ failedLoginAttempts: 4 });
      mockRepo.findUserByUsername.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(false);
      mockAuditLog.mockImplementation(async (entry: { action: string }) => {
        if (entry.action === 'ACCOUNT_LOCKED') throw new Error('audit down');
      });
      mockRepo.incrementFailedLoginAttempts.mockResolvedValue(5);

      await expect(authService.login('admin', 'wrong', '127.0.0.1', undefined)).rejects.toThrow('audit down');
      expect(mockRepo.incrementFailedLoginAttempts).toHaveBeenCalledWith(user.id);
      expect(mockCreateNotification).not.toHaveBeenCalled();
    });

    // SUPER_ADMIN is EXEMPT from lockout and from password expiry (policy: the
    // one all-powerful account can never be locked out of the system).
    it('does NOT lock a SUPER_ADMIN after max failed attempts (exempt)', async () => {
      const user = makeUser({ role: 'SUPER_ADMIN', username: 'superadmin', failedLoginAttempts: 4 });
      mockRepo.findUserByUsername.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(false);
      mockRepo.updateUser.mockResolvedValue(user);

      // Wrong password → generic invalid-credentials, NOT a lockout.
      await expect(authService.login('superadmin', 'wrong', '127.0.0.1', undefined))
        .rejects.toThrow('incorrect');
      // Never marked LOCKED.
      expect(mockRepo.updateUser.mock.calls.some((c) => c[1]?.status === 'LOCKED')).toBe(false);
      expect(mockRepo.incrementFailedLoginAttempts).not.toHaveBeenCalled();
      expect(mockRepo.lockAccountIfNotLocked).not.toHaveBeenCalled();
      expect(mockRepo.transaction).not.toHaveBeenCalled();
    });

    it('auto-unlocks a LOCKED SUPER_ADMIN on login (exempt)', async () => {
      const future = new Date(Date.now() + 60000);
      const user = makeUser({ role: 'SUPER_ADMIN', username: 'superadmin', status: 'LOCKED', lockoutUntil: future });
      mockRepo.findUserByUsername.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(true);
      mockRepo.findActiveSessions.mockResolvedValue([]);
      mockRepo.createSession.mockResolvedValue({ id: 'sess-sa' });
      mockSignToken.mockResolvedValue('sa-token');
      mockRepo.updateUser.mockResolvedValue(user);

      const res: any = await authService.login('superadmin', 'pass', '127.0.0.1', undefined);
      expect(res.token).toBe('sa-token'); // logged in despite the LOCKED status
      // 2026-12-04: the unlock and its ACCOUNT_AUTO_UNLOCKED row share one transaction.
      expect(mockRepo.updateUser).toHaveBeenCalledWith(user.id, expect.objectContaining({ status: 'ENABLED' }), TX);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'ACCOUNT_AUTO_UNLOCKED', targetId: user.id }), TX);
    });

    it('throws SESSION_CONFLICT when session exists and force=false', async () => {
      const user = makeUser();
      mockRepo.findUserByUsername.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(true);
      mockRepo.findActiveSessions.mockResolvedValue([{ id: 'old-sess', ipAddress: '10.0.0.1', createdAt: new Date(), lastActiveAt: new Date() }]);

      await expect(authService.login('admin', 'pass', '127.0.0.1', undefined, false))
        .rejects.toThrow('active session');
    });

    it('terminates existing sessions when force=true', async () => {
      const user = makeUser();
      mockRepo.findUserByUsername.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(true);
      mockRepo.findActiveSessions.mockResolvedValue([{ id: 'old-sess', ipAddress: '10.0.0.1', createdAt: new Date(), lastActiveAt: new Date() }]);
      mockRepo.terminateActiveSessions.mockResolvedValue({ count: 1, sessionIds: ['old-sess'] });
      mockRepo.createSession.mockResolvedValue({ id: 'new-sess' });
      mockSignToken.mockResolvedValue('token');

      const result = await authService.login('admin', 'pass', '127.0.0.1', undefined, true);
      expect(result.success).toBe(true);
      expect(mockRepo.terminateActiveSessions).toHaveBeenCalledWith(user.id, 'new_login', TX);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'FORCED_LOGOUT', targetId: 'old-sess' }), TX);
      // Two transactions: ending the old sessions, then the new session.
      expect(mockRepo.transaction).toHaveBeenCalledTimes(2);
    });

    // 2026-10-13: a tablet login for a role without tablet access is refused
    // BEFORE the session check — it used to sign in with force:true and end the
    // user's web session before the tablet discovered the role was not allowed.
    describe("client: 'tablet'", () => {
      const oldSession = [{ id: 'web-sess', createdAt: new Date(), lastActiveAt: new Date() }];
      beforeEach(() => {
        mockRepo.findUserByUsername.mockResolvedValue(makeUser({ role: 'QA' }));
        mockVerifyPassword.mockResolvedValue(true);
        mockRepo.findActiveSessions.mockResolvedValue(oldSession);
        mockRepo.createSession.mockResolvedValue({ id: 'tab-sess' });
        mockSignToken.mockResolvedValue('token');
      });

      it('refuses a role without tablet login access and leaves the web session alone, even with force', async () => {
        mockResolveTabletAccess.mockResolvedValue({ allowed: [], configured: true });
        await expect(authService.login('admin', 'pass', '127.0.0.1', undefined, true, 'tablet'))
          .rejects.toMatchObject({ statusCode: 403, code: 'TABLET_ACCESS_DENIED' });
        expect(mockRepo.findActiveSessions).not.toHaveBeenCalled();
        expect(mockRepo.terminateActiveSessions).not.toHaveBeenCalled();
        expect(mockRepo.createSession).not.toHaveBeenCalled();
        expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
          action: 'LOGIN_FAILED', afterValue: expect.objectContaining({ reason: 'TABLET_ACCESS_DENIED' }),
        }));
      });

      it('refuses a role whose features do not include login', async () => {
        mockResolveTabletAccess.mockResolvedValue({ allowed: ['filter_status'], configured: true });
        await expect(authService.login('admin', 'pass', '127.0.0.1', undefined, true, 'tablet'))
          .rejects.toMatchObject({ code: 'TABLET_ACCESS_DENIED' });
        expect(mockRepo.terminateActiveSessions).not.toHaveBeenCalled();
      });

      it('does not reveal tablet access to a caller with the wrong password', async () => {
        mockResolveTabletAccess.mockResolvedValue({ allowed: [], configured: true });
        mockVerifyPassword.mockResolvedValue(false);
        await expect(authService.login('admin', 'wrong', '127.0.0.1', undefined, true, 'tablet'))
          .rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
        expect(mockResolveTabletAccess).not.toHaveBeenCalled();
      });

      it('lets an allowed role through (force still ends the old session)', async () => {
        mockResolveTabletAccess.mockResolvedValue({ allowed: ['login', 'logout'], configured: true });
        const res = await authService.login('admin', 'pass', '127.0.0.1', undefined, true, 'tablet');
        expect(res.success).toBe(true);
        expect(mockRepo.terminateActiveSessions).toHaveBeenCalledWith('user-1', 'new_login', TX);
      });

      it('lets everyone through when tablet access was never configured (legacy default-allow)', async () => {
        mockResolveTabletAccess.mockResolvedValue({ allowed: [], configured: false });
        mockRepo.findActiveSessions.mockResolvedValue([]);
        const res = await authService.login('admin', 'pass', '127.0.0.1', undefined, false, 'tablet');
        expect(res.success).toBe(true);
      });

      it('a web login never consults tablet access', async () => {
        mockRepo.findActiveSessions.mockResolvedValue([]);
        const res = await authService.login('admin', 'pass', '127.0.0.1', undefined, false);
        expect(res.success).toBe(true);
        expect(mockResolveTabletAccess).not.toHaveBeenCalled();
      });
    });
  });

  // ── logout ──
  describe('logout', () => {
    it('terminates session and logs audit (default reason manual)', async () => {
      await authService.logout('sess-1', 'admin', 'ADMIN', '127.0.0.1', 'agent');

      expect(mockRepo.terminateSession).toHaveBeenCalledWith('sess-1', 'manual', TX);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
        action: 'LOGOUT', afterValue: expect.objectContaining({ reason: 'manual' }),
      }), TX);
    });

    it('records the idle_timeout reason when passed', async () => {
      await authService.logout('sess-2', 'op', 'OPERATOR', '127.0.0.1', 'agent', 'idle_timeout');

      expect(mockRepo.terminateSession).toHaveBeenCalledWith('sess-2', 'idle_timeout', TX);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
        action: 'LOGOUT', afterValue: expect.objectContaining({ reason: 'idle_timeout' }),
      }), TX);
    });
  });

  // ── beaconLogout ──
  describe('beaconLogout', () => {
    it('terminates session from token', async () => {
      mockVerifyToken.mockResolvedValue({ sub: 'user-1', username: 'admin', role: 'ADMIN', sessionId: 'sess-1' });
      mockRepo.findSessionById.mockResolvedValue({ id: 'sess-1' });

      await authService.beaconLogout('valid-token', '127.0.0.1', 'agent');

      expect(mockRepo.terminateSession).toHaveBeenCalledWith('sess-1', 'tab_closed', TX);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'LOGOUT' }), TX);
    });

    it('does not throw when token is invalid', async () => {
      mockVerifyToken.mockRejectedValue(new Error('expired'));

      await expect(authService.beaconLogout('bad-token', '127.0.0.1', undefined)).resolves.toBeUndefined();
    });

    // 2026-12-03: only the token check is answered quietly; a failed write or
    // audit used to be swallowed by the same catch.
    it('does not swallow a failed write once the token is valid', async () => {
      mockVerifyToken.mockResolvedValue({ sub: 'user-1', username: 'admin', role: 'ADMIN', sessionId: 'sess-1' });
      mockRepo.findSessionById.mockResolvedValue({ id: 'sess-1' });
      mockAuditLog.mockRejectedValue(new Error('audit down'));

      await expect(authService.beaconLogout('valid-token', '127.0.0.1', 'agent')).rejects.toThrow('audit down');
    });
  });

  // ── getProfile ──
  describe('getProfile', () => {
    it('returns user with permissions', async () => {
      mockRepo.findUserByIdSelect.mockResolvedValue({ id: 'u1', username: 'admin', role: 'ADMIN' });
      mockRepo.getRolePermissions.mockResolvedValue(['USER_CREATE', 'USER_READ']);

      const result = await authService.getProfile('u1');
      expect(result).toEqual(expect.objectContaining({ username: 'admin', permissions: ['USER_CREATE', 'USER_READ'] }));
    });

    it('returns null for missing user', async () => {
      mockRepo.findUserByIdSelect.mockResolvedValue(null);
      expect(await authService.getProfile('missing')).toBeNull();
    });
  });

  // ── updateProfile ──
  describe('updateProfile', () => {
    it('updates profile and logs audit', async () => {
      const user = makeUser();
      mockRepo.findUserById.mockResolvedValue(user);
      mockRepo.updateUserProfile.mockResolvedValue({ ...user, fullName: 'New Name' });

      const result = await authService.updateProfile('user-1', { fullName: 'New Name' }, '127.0.0.1', 'agent', 'sess-1');
      expect(result.fullName).toBe('New Name');
      expect(mockRepo.updateUserProfile).toHaveBeenCalledWith('user-1', { fullName: 'New Name' }, TX);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'PROFILE_UPDATED' }), TX);
    });

    it('throws for invalid email', async () => {
      mockRepo.findUserById.mockResolvedValue(makeUser());

      await expect(authService.updateProfile('user-1', { email: 'bad' }, '127.0.0.1', 'agent', 'sess-1'))
        .rejects.toThrow('email');
    });

    it('throws for duplicate email', async () => {
      mockRepo.findUserById.mockResolvedValue(makeUser());
      mockRepo.findUserByEmail.mockResolvedValue({ id: 'other' });

      await expect(authService.updateProfile('user-1', { email: 'taken@test.com' }, '127.0.0.1', 'agent', 'sess-1'))
        .rejects.toThrow('already in use');
    });

    // P5-04 (2026-10-21): only a path the photo upload generated is accepted.
    it('refuses an external or traversal photoUrl, accepts an uploaded one and a clear', async () => {
      const user = makeUser();
      mockRepo.findUserById.mockResolvedValue(user);
      mockRepo.updateUserProfile.mockResolvedValue(user);
      for (const photoUrl of ['https://evil.example/x.png', '../../../../Windows/win.ini', '/uploads/photos/../../.env', '/uploads/photos/not-generated.png']) {
        await expect(authService.updateProfile('user-1', { photoUrl }, '127.0.0.1', 'agent', 'sess-1'), photoUrl)
          .rejects.toThrow('Photo must be uploaded');
      }
      const ok = '/uploads/photos/11111111-2222-3333-4444-555555555555-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png';
      await expect(authService.updateProfile('user-1', { photoUrl: ok }, '127.0.0.1', 'agent', 'sess-1')).resolves.toBeTruthy();
      await expect(authService.updateProfile('user-1', { photoUrl: '' }, '127.0.0.1', 'agent', 'sess-1')).resolves.toBeTruthy();
    });
  });

  // ── changePassword ──
  describe('changePassword', () => {
    it('changes password when current is valid', async () => {
      const user = makeUser();
      mockRepo.findUserById.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(true);
      mockRepo.getPasswordPolicyConfig.mockResolvedValue({ minLength: 8, maxLength: 128, preventReuseCount: 1 });
      mockRepo.getPasswordHistory.mockResolvedValue([]);
      mockHashPassword.mockResolvedValue('new-hash');

      await authService.changePassword('user-1', 'OldPass@1', 'NewPass@123', '127.0.0.1', 'agent', 'sess-1');

      // Hash, history row, the other sessions ended and PASSWORD_CHANGED: one transaction.
      expect(mockRepo.changePassword).toHaveBeenCalledWith('user-1', 'new-hash', expect.any(Date), TX);
      expect(mockRepo.terminateOtherSessions).toHaveBeenCalledWith('user-1', 'sess-1', 'password_changed', TX);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'PASSWORD_CHANGED' }), TX);
    });

    it('rejects when current password is wrong', async () => {
      mockRepo.findUserById.mockResolvedValue(makeUser());
      mockVerifyPassword.mockResolvedValue(false);

      await expect(authService.changePassword('user-1', 'wrong', 'New@1234', '127.0.0.1', 'agent', 'sess-1'))
        .rejects.toThrow('incorrect');
    });

    it('rejects password that matches username', async () => {
      const user = makeUser({ username: 'testuser' });
      mockRepo.findUserById.mockResolvedValue(user);
      mockVerifyPassword.mockResolvedValue(true);
      mockRepo.getPasswordPolicyConfig.mockResolvedValue({ minLength: 8, cannotBeUserId: true });

      await expect(authService.changePassword('user-1', 'old', 'testuser', '127.0.0.1', 'agent', 'sess-1'))
        .rejects.toThrow('User ID');
    });

    it('rejects reused password', async () => {
      mockRepo.findUserById.mockResolvedValue(makeUser());
      mockVerifyPassword.mockImplementation(async (pw: string, hash: string) => {
        if (hash === '$2b$12$hash') return true; // current password
        if (hash === 'old-hash') return true;     // history match
        return false;
      });
      mockRepo.getPasswordPolicyConfig.mockResolvedValue({ minLength: 8, preventReuseCount: 5 });
      // Service filters history to entries created within the last 12 months,
      // so we need a fresh-ish createdAt or the entry gets dropped before
      // the reuse comparison runs.
      mockRepo.getPasswordHistory.mockResolvedValue([
        { passwordHash: 'old-hash', createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      ]);

      await expect(authService.changePassword('user-1', 'Old@1234', 'Reused@123', '127.0.0.1', 'agent', 'sess-1'))
        .rejects.toThrow('last');
    });

    // CS-100 (QA 2026-10-19): "cannot match any of your last N passwords" must
    // hold however old those N passwords are. A hidden 12-month cut-off let a
    // user who changes yearly reuse a password still inside the configured count.
    it('rejects a password reused from within the last N even when it is older than 12 months', async () => {
      mockRepo.findUserById.mockResolvedValue(makeUser());
      mockVerifyPassword.mockImplementation(async (_pw: string, hash: string) => hash === '$2b$12$hash' || hash === 'two-years-old');
      mockRepo.getPasswordPolicyConfig.mockResolvedValue({ minLength: 8, preventReuseCount: 5 });
      mockRepo.getPasswordHistory.mockResolvedValue([
        { passwordHash: 'two-years-old', createdAt: new Date(Date.now() - 2 * 365 * 24 * 60 * 60 * 1000) },
      ]);

      await expect(authService.changePassword('user-1', 'Old@1234', 'Reused@123', '127.0.0.1', 'agent', 'sess-1'))
        .rejects.toThrow('last 5 passwords');
      expect(mockRepo.getPasswordHistory).toHaveBeenCalledWith('user-1', 5);
    });
  });

  // ── verify ──
  describe('verify', () => {
    it('a valid password resolves with no token (AUTH-11, 2026-12-15) and records the signature', async () => {
      mockRepo.findUserById.mockResolvedValue(makeUser());
      mockVerifyPassword.mockResolvedValue(true);

      const result = await authService.verify('user-1', 'pass', '127.0.0.1', 'test-agent');
      expect(result).toBeUndefined();
      expect(mockSignVerificationToken).not.toHaveBeenCalled();
    });

    it('throws for wrong password', async () => {
      mockRepo.findUserById.mockResolvedValue(makeUser());
      mockVerifyPassword.mockResolvedValue(false);

      await expect(authService.verify('user-1', 'wrong', '127.0.0.1', 'test-agent')).rejects.toThrow('incorrect');
    });
  });

  // ── forgotPassword ──
  describe('forgotPassword', () => {
    it('creates reset request and notifies admins', async () => {
      mockRepo.findUserByUsername.mockResolvedValue(makeUser());
      mockRepo.findPendingResetRequest.mockResolvedValue(null);

      await authService.forgotPassword('admin', '127.0.0.1', 'agent');

      expect(mockRepo.createResetRequest).toHaveBeenCalledWith('user-1', TX);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'PASSWORD_RESET_REQUESTED' }), TX);
      expect(mockCreateNotification).toHaveBeenCalled();
    });

    it('returns "pending" when request already exists', async () => {
      mockRepo.findUserByUsername.mockResolvedValue(makeUser());
      mockRepo.findPendingResetRequest.mockResolvedValue({ id: 'req-1' });

      const result = await authService.forgotPassword('admin', '127.0.0.1', 'agent');
      expect(result).toBe('pending');
    });

    it('does nothing for unknown user (no enumeration)', async () => {
      mockRepo.findUserByUsername.mockResolvedValue(null);

      await authService.forgotPassword('nobody', '127.0.0.1', 'agent');
      expect(mockRepo.createResetRequest).not.toHaveBeenCalled();
    });
  });

  describe('changePassword', () => {
    it('a wrong current password counts toward account lockout (not a silent oracle)', async () => {
      mockRepo.findUserById.mockResolvedValue({
        id: 'u1', username: 'op1', fullName: 'Op', role: 'OPERATOR',
        isTemporaryPassword: false, failedLoginAttempts: 0, passwordHash: 'hash',
      });
      mockVerifyPassword.mockResolvedValue(false); // wrong current password
      mockRepo.getPasswordPolicyConfig.mockResolvedValue({ maxFailedAttempts: 5 });

      await expect(authService.changePassword('u1', 'WrongCurrent', 'NewPass@1', '127.0.0.1', 'agent', 'sess-1'))
        .rejects.toThrow(/current password is incorrect/i);
      // The failed attempt was recorded (increment), so repeated guesses eventually lock.
      expect(mockRepo.incrementFailedLoginAttempts).toHaveBeenCalledWith('u1');
    });
  });
});
