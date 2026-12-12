import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    user: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
    // lib/username.ts: the typed User ID's stored spelling (AUTH-03 / DB-11, 2026-12-10).
    $queryRaw: vi.fn(),
    userConfig: { deleteMany: vi.fn() },
    session: { updateMany: vi.fn(), findMany: vi.fn() },
    role: { findUnique: vi.fn() },
    systemConfig: { findUnique: vi.fn() },
    passwordHistory: { findMany: vi.fn(), create: vi.fn() },
    passwordResetRequest: { findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
    $queryRawUnsafe: vi.fn(),
  },
}));

vi.mock('../../../lib/prisma.js', () => ({ prisma: mockPrisma }));
const authCache = vi.hoisted(() => ({ invalidateUserAuthCache: vi.fn(), invalidateSessionAuthCache: vi.fn() }));
vi.mock('../../../plugins/auth.js', () => authCache);

import { userRepository } from '../user.repository.js';

describe('user.repository', () => {
  beforeEach(() => vi.clearAllMocks());

  describe('findMany', () => {
    it('returns paginated users with total', async () => {
      mockPrisma.user.findMany.mockResolvedValue([{ id: 'u1' }]);
      mockPrisma.user.count.mockResolvedValue(1);
      const result = await userRepository.findMany({}, 1, 10);
      expect(result.users).toHaveLength(1);
      expect(result.total).toBe(1);
    });
  });

  describe('findById', () => {
    it('returns user by id', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', username: 'admin' });
      const result = await userRepository.findById('u1');
      expect(result?.id).toBe('u1');
    });

    it('returns null for non-existent user', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(null);
      const result = await userRepository.findById('missing');
      expect(result).toBeNull();
    });
  });

  describe('findByUsername', () => {
    it('returns user by username', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([{ username: 'admin' }]);
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', username: 'admin' });
      const result = await userRepository.findByUsername('admin');
      expect(result?.username).toBe('admin');
    });

    it('a User ID typed in another case finds the stored spelling; none answers null without a read (DB-11)', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([{ username: 'admin' }]);
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', username: 'admin' });
      await userRepository.findByUsername('Admin');
      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({ where: { username: 'admin' } });
      mockPrisma.user.findUnique.mockClear();
      mockPrisma.$queryRaw.mockResolvedValue([]);
      expect(await userRepository.findByUsername('nobody')).toBeNull();
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('findByEmail', () => {
    it('returns user by email', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', email: 'admin@test.com' });
      const result = await userRepository.findByEmail('admin@test.com');
      expect(result?.email).toBe('admin@test.com');
    });
  });

  describe('create', () => {
    it('creates a new user', async () => {
      const userData = {
        username: 'newuser', fullName: 'New User', email: 'new@test.com',
        role: 'OPERATOR', passwordHash: 'hash', status: 'ENABLED',
        forcePasswordChange: true, isTemporaryPassword: true,
        passwordExpiresAt: null, createdBy: 'admin',
      };
      mockPrisma.user.create.mockResolvedValue({ id: 'u2', ...userData });
      const result = await userRepository.create(userData);
      expect(result.username).toBe('newuser');
    });
  });

  // 2026-12-02: the unaudited `update` became `updateAudited` — the change and its
  // audit row in one transaction; the auth cache is evicted only after the commit.
  describe('updateAudited', () => {
    it('updates through the transaction, hands the audit the same tx + the updated row, then evicts the cache', async () => {
      const tx = { user: { update: vi.fn().mockResolvedValue({ id: 'u1', fullName: 'Updated' }) } };
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
      const audit = vi.fn(async () => { expect(authCache.invalidateUserAuthCache).not.toHaveBeenCalled(); });
      const result = await userRepository.updateAudited('u1', { fullName: 'Updated' }, audit);
      expect(result.fullName).toBe('Updated');
      expect(tx.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { fullName: 'Updated' } });
      expect(audit).toHaveBeenCalledWith(tx, { id: 'u1', fullName: 'Updated' });
      expect(authCache.invalidateUserAuthCache).toHaveBeenCalledWith('u1');
    });

    it('a failing audit fails the call and evicts nothing (the transaction rolls back)', async () => {
      const tx = { user: { update: vi.fn().mockResolvedValue({ id: 'u1' }) } };
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
      await expect(userRepository.updateAudited('u1', { status: 'DISABLED' }, async () => { throw new Error('audit down'); })).rejects.toThrow('audit down');
      expect(authCache.invalidateUserAuthCache).not.toHaveBeenCalled();
    });
  });

  describe('countByStatus', () => {
    it('returns status counts', async () => {
      mockPrisma.user.count
        .mockResolvedValueOnce(10) // total
        .mockResolvedValueOnce(7)  // enabled
        .mockResolvedValueOnce(2)  // disabled
        .mockResolvedValueOnce(1)  // locked
        .mockResolvedValueOnce(0); // expired
      const result = await userRepository.countByStatus({});
      expect(result.total).toBe(10);
      expect(result.enabled).toBe(7);
    });
  });

  describe('terminateSessions', () => {
    it('terminates all active sessions', async () => {
      mockPrisma.session.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }, { id: 's3' }]);
      mockPrisma.session.updateMany.mockResolvedValue({ count: 3 });
      const result = await userRepository.terminateSessions('u1', 'admin_action');
      expect(result.count).toBe(3);
      expect(mockPrisma.session.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', isActive: true }, data: { isActive: false, terminationReason: 'admin_action' },
      });
    });

    it('evicts each ended session from the session auth cache (2026-12-02)', async () => {
      mockPrisma.session.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }]);
      mockPrisma.session.updateMany.mockResolvedValue({ count: 2 });
      await userRepository.terminateSessions('u1', 'role_changed');
      expect(authCache.invalidateSessionAuthCache.mock.calls.map((c) => c[0])).toEqual(['s1', 's2']);
    });
  });
});
