import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockPrisma, mockInvalidate } = vi.hoisted(() => ({
  mockPrisma: {
    role: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    roleConfig: { deleteMany: vi.fn() },
    user: { count: vi.fn() },
    $transaction: vi.fn(),
  },
  mockInvalidate: vi.fn(),
}));

vi.mock('../../../lib/prisma.js', () => ({ prisma: mockPrisma }));
vi.mock('../../../plugins/rbac.js', () => ({ invalidateRolePermsCache: mockInvalidate }));

import { roleRepository } from '../role.repository.js';

describe('role.repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(mockPrisma));
  });

  // 2026-12-03: create / update / delete take the caller's transaction as an
  // optional last argument. With one, the CALLER drops the role-perms cache after
  // its commit, so the repository must not drop it before.
  describe('optional transaction client', () => {
    const tx = () => ({
      role: { create: vi.fn().mockResolvedValue({ name: 'R' }), update: vi.fn().mockResolvedValue({ name: 'R' }), delete: vi.fn().mockResolvedValue({ name: 'R' }) },
      roleConfig: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
    }) as any;

    it('create runs on the given client', async () => {
      const db = tx();
      await roleRepository.create({ name: 'R', displayName: 'R', hierarchyLevel: 1, permissions: [], color: '#000', createdBy: 'u' }, db);
      expect(db.role.create).toHaveBeenCalledTimes(1);
      expect(mockPrisma.role.create).not.toHaveBeenCalled();
    });

    it('update: on the given client, no cache drop; default path drops it', async () => {
      const db = tx();
      await roleRepository.update('R', { color: '#111' }, db);
      expect(db.role.update).toHaveBeenCalledTimes(1);
      expect(mockPrisma.role.update).not.toHaveBeenCalled();
      expect(mockInvalidate).not.toHaveBeenCalled();

      mockPrisma.role.update.mockResolvedValue({ name: 'R' });
      await roleRepository.update('R', { color: '#111' });
      expect(mockInvalidate).toHaveBeenCalledWith('R');
    });

    it('delete: on the given client (no transaction of its own), no cache drop; default path opens one and drops it', async () => {
      const db = tx();
      await roleRepository.delete('R', db);
      expect(db.roleConfig.deleteMany).toHaveBeenCalledWith({ where: { role: 'R' } });
      expect(db.role.delete).toHaveBeenCalledWith({ where: { name: 'R' } });
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockInvalidate).not.toHaveBeenCalled();

      mockPrisma.role.delete.mockResolvedValue({ name: 'R' });
      await roleRepository.delete('R');
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockPrisma.roleConfig.deleteMany).toHaveBeenCalledWith({ where: { role: 'R' } });
      expect(mockInvalidate).toHaveBeenCalledWith('R');
    });
  });

  describe('findAll', () => {
    it('returns all roles ordered by hierarchy', async () => {
      mockPrisma.role.findMany.mockResolvedValue([
        { name: 'SUPER_ADMIN', hierarchyLevel: 6 },
        { name: 'SHIFTOFFICER', hierarchyLevel: 1 },
      ]);
      const result = await roleRepository.findAll();
      expect(result).toHaveLength(2);
    });
  });

  describe('findActive', () => {
    it('returns only active roles', async () => {
      mockPrisma.role.findMany.mockResolvedValue([{ name: 'ADMIN', isActive: true }]);
      const result = await roleRepository.findActive();
      expect(result).toHaveLength(1);
    });
  });

  describe('findByName', () => {
    it('returns role by name', async () => {
      mockPrisma.role.findUnique.mockResolvedValue({ name: 'ADMIN' });
      const result = await roleRepository.findByName('ADMIN');
      expect(result?.name).toBe('ADMIN');
    });
  });

  describe('create', () => {
    it('creates a new role', async () => {
      mockPrisma.role.create.mockResolvedValue({ name: 'INSPECTOR', hierarchyLevel: 3 });
      const result = await roleRepository.create({
        name: 'INSPECTOR', displayName: 'Inspector', hierarchyLevel: 3,
        permissions: ['ASSET_VIEW'], color: '#FF0000', createdBy: 'admin',
      });
      expect(result.name).toBe('INSPECTOR');
    });
  });

  describe('update', () => {
    it('updates role data', async () => {
      mockPrisma.role.update.mockResolvedValue({ name: 'ADMIN', displayName: 'Updated Admin' });
      const result = await roleRepository.update('ADMIN', { displayName: 'Updated Admin' });
      expect(result.displayName).toBe('Updated Admin');
    });
  });

  describe('countUsersByRole', () => {
    it('returns count of users with given role', async () => {
      mockPrisma.user.count.mockResolvedValue(5);
      const result = await roleRepository.countUsersByRole('ADMIN');
      expect(result).toBe(5);
    });
  });

  describe('findCreatableRoles', () => {
    it('returns roles at or below given hierarchy level', async () => {
      mockPrisma.role.findMany.mockResolvedValue([
        { name: 'OPERATOR', hierarchyLevel: 2 },
        { name: 'SHIFTOFFICER', hierarchyLevel: 1 },
      ]);
      const result = await roleRepository.findCreatableRoles(3);
      expect(result).toHaveLength(2);
    });
  });
});
