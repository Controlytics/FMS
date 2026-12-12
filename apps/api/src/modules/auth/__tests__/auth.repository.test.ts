import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    session: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    systemConfig: { findUnique: vi.fn() },
    passwordHistory: { findMany: vi.fn(), create: vi.fn() },
    passwordResetRequest: { findFirst: vi.fn(), create: vi.fn() },
    role: { findUnique: vi.fn() },
    $transaction: vi.fn(),
    // lib/username.ts: the typed User ID's stored spelling (AUTH-03, 2026-12-10).
    $queryRaw: vi.fn(),
  },
}));

vi.mock('../../../lib/prisma.js', () => ({ prisma: mockPrisma }));

const { mockInvalidateSession } = vi.hoisted(() => ({ mockInvalidateSession: vi.fn() }));
const { mockInvalidateUser } = vi.hoisted(() => ({ mockInvalidateUser: vi.fn() }));
vi.mock('../../../plugins/auth.js', () => ({
  invalidateUserAuthCache: mockInvalidateUser,
  invalidateSessionAuthCache: mockInvalidateSession,
}));

/** A transaction client: the same shape, its own spies, so a write through it is told apart. */
const makeTx = () => ({
  user: { update: vi.fn() },
  session: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  passwordHistory: { create: vi.fn() },
  passwordResetRequest: { create: vi.fn() },
});

import { authRepository } from '../auth.repository.js';

describe('auth.repository', () => {
  beforeEach(() => vi.clearAllMocks());

  describe('findUserByUsername', () => {
    it('queries user by username', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([{ username: 'admin' }]);
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', username: 'admin' });
      const result = await authRepository.findUserByUsername('admin');
      expect(result?.username).toBe('admin');
    });

    it('a User ID typed in another case finds the stored spelling (AUTH-03)', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([{ username: 'admin' }]);
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', username: 'admin' });
      await authRepository.findUserByUsername('ADMIN');
      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({ where: { username: 'admin' } });
    });

    it('returns null when user not found', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([]);
      mockPrisma.user.findUnique.mockResolvedValue(null);
      const result = await authRepository.findUserByUsername('missing');
      expect(result).toBeNull();
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('findUserById', () => {
    it('queries user by id', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1' });
      const result = await authRepository.findUserById('u1');
      expect(result?.id).toBe('u1');
    });
  });

  describe('updateUser', () => {
    it('updates user data', async () => {
      mockPrisma.user.update.mockResolvedValue({ id: 'u1', status: 'DISABLED' });
      const result = await authRepository.updateUser('u1', { status: 'DISABLED' });
      expect(result.status).toBe('DISABLED');
    });
  });

  describe('createSession', () => {
    it('creates a new session', async () => {
      mockPrisma.session.create.mockResolvedValue({ id: 's1', userId: 'u1' });
      const result = await authRepository.createSession('u1', '127.0.0.1', 'test-agent', 8);
      expect(result.id).toBe('s1');
    });
  });

  describe('terminateActiveSessions', () => {
    it('deactivates all user sessions AND evicts each from the auth cache', async () => {
      mockPrisma.session.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }]);
      mockPrisma.session.updateMany.mockResolvedValue({ count: 2 });
      const result = await authRepository.terminateActiveSessions('u1', 'logout');
      expect(result.count).toBe(2);
      // The fix: terminated sessions must be evicted from sessionAuthCache so
      // they can't keep passing auth for the 30s cache TTL.
      expect(mockInvalidateSession).toHaveBeenCalledWith('s1');
      expect(mockInvalidateSession).toHaveBeenCalledWith('s2');
    });
  });

  describe('terminateSession', () => {
    it('deactivates a single session and evicts it from the auth cache', async () => {
      mockPrisma.session.update.mockResolvedValue({ id: 's1', isActive: false });
      const result = await authRepository.terminateSession('s1', 'logout');
      expect(result.isActive).toBe(false);
      expect(mockInvalidateSession).toHaveBeenCalledWith('s1');
    });
  });

  describe('terminateOtherSessions', () => {
    it('deactivates other sessions and evicts them from the auth cache', async () => {
      mockPrisma.session.findMany.mockResolvedValue([{ id: 's2' }]);
      mockPrisma.session.updateMany.mockResolvedValue({ count: 1 });
      const result = await authRepository.terminateOtherSessions('u1', 's1', 'password_changed');
      expect(result.count).toBe(1);
      expect(mockInvalidateSession).toHaveBeenCalledWith('s2');
      expect(mockInvalidateSession).not.toHaveBeenCalledWith('s1');
    });
  });

  describe('findActiveSessions', () => {
    it('returns active sessions for user', async () => {
      mockPrisma.session.findMany.mockResolvedValue([{ id: 's1' }]);
      const result = await authRepository.findActiveSessions('u1');
      expect(result).toHaveLength(1);
    });
  });

  // getLoginSecurityConfig removed 2026-12-02: a lock lasts until an admin
  // unlocks the account, so nothing reads the `login-security` row any more.
  it('no longer offers a login-security reader', () => {
    expect('getLoginSecurityConfig' in authRepository).toBe(false);
  });

  describe('getSessionConfig', () => {
    it('returns session config', async () => {
      mockPrisma.systemConfig.findUnique.mockResolvedValue({
        configValue: { sessionDuration: 8, idleTimeout: 15 },
      });
      const result = await authRepository.getSessionConfig();
      expect(result.sessionDuration).toBe(8);
    });
  });

  describe('getPasswordHistory', () => {
    it('returns recent password hashes', async () => {
      mockPrisma.passwordHistory.findMany.mockResolvedValue([
        { passwordHash: 'hash1' },
        { passwordHash: 'hash2' },
      ]);
      const result = await authRepository.getPasswordHistory('u1', 5);
      expect(result).toHaveLength(2);
    });
  });

  describe('changePassword', () => {
    it('updates password and adds to history in transaction', async () => {
      const updated = { id: 'u1' };
      const history = { id: 'ph1' };
      mockPrisma.$transaction.mockResolvedValue([updated, history]);
      const result = await authRepository.changePassword('u1', 'newhash', new Date());
      expect(result).toHaveLength(2);
    });
  });

  describe('findPendingResetRequest', () => {
    it('finds pending reset request by username', async () => {
      mockPrisma.passwordResetRequest.findFirst.mockResolvedValue({ id: 'r1', status: 'PENDING' });
      const result = await authRepository.findPendingResetRequest('admin');
      expect(result?.status).toBe('PENDING');
    });
  });

  describe('createResetRequest', () => {
    it('creates a new reset request', async () => {
      mockPrisma.passwordResetRequest.create.mockResolvedValue({ id: 'r1' });
      const result = await authRepository.createResetRequest('admin');
      expect(result.id).toBe('r1');
    });
  });

  // 2026-12-03: a change and its audit row commit in ONE transaction. Given a `tx`,
  // each write goes through it and the auth cache is NOT evicted (the caller evicts
  // after the commit); without one, the behaviour above is unchanged.
  describe('inside a transaction (tx given)', () => {
    it('transaction() runs the callback in one prisma transaction', async () => {
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (fn: (t: unknown) => unknown) => fn(tx));
      await expect(authRepository.transaction(async (t) => t === (tx as unknown))).resolves.toBe(true);
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('updateUser / updateUserProfile write through tx and leave the cache to the caller', async () => {
      const tx = makeTx();
      tx.user.update.mockResolvedValue({ id: 'u1' });
      await authRepository.updateUser('u1', { status: 'LOCKED' }, tx as any);
      await authRepository.updateUserProfile('u1', { fullName: 'X Y' }, tx as any);
      expect(tx.user.update).toHaveBeenCalledTimes(2);
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
      expect(mockInvalidateUser).not.toHaveBeenCalled();
    });

    it('without tx, updateUser still evicts at once', async () => {
      mockPrisma.user.update.mockResolvedValue({ id: 'u1' });
      await authRepository.updateUser('u1', { status: 'DISABLED' });
      expect(mockInvalidateUser).toHaveBeenCalledWith('u1');
    });

    it('terminateActiveSessions / terminateOtherSessions return the ended ids and evict nothing', async () => {
      const tx = makeTx();
      tx.session.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }]);
      tx.session.updateMany.mockResolvedValue({ count: 2 });
      await expect(authRepository.terminateActiveSessions('u1', 'new_login', tx as any)).resolves.toEqual({ count: 2, sessionIds: ['s1', 's2'] });
      await expect(authRepository.terminateOtherSessions('u1', 's0', 'password_changed', tx as any)).resolves.toEqual({ count: 2, sessionIds: ['s1', 's2'] });
      expect(tx.session.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1', isActive: true }, data: { isActive: false, terminationReason: 'new_login' } });
      expect(tx.session.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', isActive: true, id: { not: 's0' } }, data: { isActive: false, terminationReason: 'password_changed' },
      });
      expect(mockPrisma.session.updateMany).not.toHaveBeenCalled();
      expect(mockInvalidateSession).not.toHaveBeenCalled();
    });

    it('without tx, terminateActiveSessions also reports the ids it evicted', async () => {
      mockPrisma.session.findMany.mockResolvedValue([{ id: 's1' }]);
      mockPrisma.session.updateMany.mockResolvedValue({ count: 1 });
      await expect(authRepository.terminateActiveSessions('u1', 'logout')).resolves.toEqual({ count: 1, sessionIds: ['s1'] });
      expect(mockInvalidateSession).toHaveBeenCalledWith('s1');
    });

    it('terminateSession / createSession / createResetRequest write through tx', async () => {
      const tx = makeTx();
      tx.session.update.mockResolvedValue({ id: 's1', isActive: false });
      tx.session.create.mockResolvedValue({ id: 's2' });
      tx.passwordResetRequest.create.mockResolvedValue({ id: 'r1' });
      await authRepository.terminateSession('s1', 'manual', tx as any);
      await expect(authRepository.createSession('u1', '127.0.0.1', 'ua', 8, tx as any)).resolves.toEqual({ id: 's2' });
      await authRepository.createResetRequest('u1', tx as any);
      expect(tx.session.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { isActive: false, terminationReason: 'manual' } });
      expect(tx.session.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'u1', ipAddress: '127.0.0.1', userAgent: 'ua', tokenHash: expect.any(String) }) });
      expect(tx.passwordResetRequest.create).toHaveBeenCalledWith({ data: { userId: 'u1', status: 'PENDING' } });
      expect(mockPrisma.session.update).not.toHaveBeenCalled();
      expect(mockPrisma.session.create).not.toHaveBeenCalled();
      expect(mockPrisma.passwordResetRequest.create).not.toHaveBeenCalled();
      expect(mockInvalidateSession).not.toHaveBeenCalled();
    });

    it('changePassword writes the hash and its history row through tx, no batch transaction', async () => {
      const tx = makeTx();
      tx.user.update.mockResolvedValue({ id: 'u1' });
      tx.passwordHistory.create.mockResolvedValue({ id: 'ph1' });
      const expires = new Date();
      await expect(authRepository.changePassword('u1', 'newhash', expires, tx as any)).resolves.toEqual([{ id: 'u1' }, { id: 'ph1' }]);
      expect(tx.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: expect.objectContaining({ passwordHash: 'newhash', forcePasswordChange: false, isTemporaryPassword: false, passwordExpiresAt: expires }),
      });
      expect(tx.passwordHistory.create).toHaveBeenCalledWith({ data: { userId: 'u1', passwordHash: 'newhash' } });
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockInvalidateUser).not.toHaveBeenCalled();
    });
  });
});
