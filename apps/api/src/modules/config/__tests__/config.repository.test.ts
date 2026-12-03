import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    systemConfig: { findUnique: vi.fn(), upsert: vi.fn() },
    roleConfig: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    userConfig: { findUnique: vi.fn(), upsert: vi.fn() },
    fieldIdConfig: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
    $queryRawUnsafe: vi.fn(),
  },
}));

vi.mock('../../../lib/prisma.js', () => ({ prisma: mockPrisma }));

import { configRepository } from '../config.repository.js';

describe('config.repository', () => {
  beforeEach(() => vi.clearAllMocks());

  // 2026-12-03: every write takes the caller's transaction as an optional last
  // argument, so the change commits with its audit row; omitted = shared client.
  describe('optional transaction client', () => {
    const tx = {
      systemConfig: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockResolvedValue({}) },
      roleConfig: { upsert: vi.fn().mockResolvedValue({}) },
      userConfig: { upsert: vi.fn().mockResolvedValue({}) },
      fieldIdConfig: { update: vi.fn().mockResolvedValue({}) },
    } as any;

    it('runs every write (and getSystemConfig) on the given client, never on the shared one', async () => {
      await configRepository.getSystemConfig('k', tx);
      await configRepository.upsertSystemConfig('k', { a: 1 }, 't', false, 'u', tx);
      await configRepository.upsertRoleConfig('R', { sidebarItems: [] }, null, 'u', tx);
      await configRepository.upsertUserConfig('id', { sidebarItems: [] }, null, 'u', tx);
      await configRepository.updateFieldId('f', ' Name ', 'u', tx);
      expect(tx.systemConfig.findUnique).toHaveBeenCalledTimes(1);
      expect(tx.systemConfig.upsert).toHaveBeenCalledTimes(1);
      expect(tx.roleConfig.upsert).toHaveBeenCalledTimes(1);
      expect(tx.userConfig.upsert).toHaveBeenCalledTimes(1);
      expect(tx.fieldIdConfig.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ displayName: 'Name' }) }));
      for (const fn of [mockPrisma.systemConfig.findUnique, mockPrisma.systemConfig.upsert, mockPrisma.roleConfig.upsert, mockPrisma.userConfig.upsert, mockPrisma.fieldIdConfig.update]) {
        expect(fn).not.toHaveBeenCalled();
      }
    });
  });

  describe('getSystemConfig', () => {
    it('returns config by key', async () => {
      mockPrisma.systemConfig.findUnique.mockResolvedValue({
        configKey: 'password-policy',
        configValue: { minLength: 8 },
      });
      const result = await configRepository.getSystemConfig('password-policy');
      expect(result?.configKey).toBe('password-policy');
    });

    it('returns null for missing config', async () => {
      mockPrisma.systemConfig.findUnique.mockResolvedValue(null);
      const result = await configRepository.getSystemConfig('missing');
      expect(result).toBeNull();
    });
  });

  describe('upsertSystemConfig', () => {
    it('upserts config value', async () => {
      mockPrisma.systemConfig.upsert.mockResolvedValue({
        configKey: 'session',
        configValue: { sessionDuration: 12 },
      });
      const result = await configRepository.upsertSystemConfig('session', { sessionDuration: 12 }, 'security', false, 'admin');
      expect(result.configKey).toBe('session');
    });
  });

  describe('findAllRoleConfigs', () => {
    it('returns all role configs', async () => {
      mockPrisma.roleConfig.findMany.mockResolvedValue([{ role: 'ADMIN' }]);
      const result = await configRepository.findAllRoleConfigs();
      expect(result).toHaveLength(1);
    });
  });

  describe('findRoleConfig', () => {
    it('returns config for specific role', async () => {
      mockPrisma.roleConfig.findUnique.mockResolvedValue({ role: 'ADMIN', sidebarItems: [] });
      const result = await configRepository.findRoleConfig('ADMIN');
      expect(result?.role).toBe('ADMIN');
    });
  });

  describe('findAllFieldIds', () => {
    it('returns all field id configs', async () => {
      mockPrisma.fieldIdConfig.findMany.mockResolvedValue([
        { fieldId: 'username', displayName: 'User ID' },
      ]);
      const result = await configRepository.findAllFieldIds();
      expect(result).toHaveLength(1);
    });
  });

  describe('findFieldId', () => {
    it('returns specific field id config', async () => {
      mockPrisma.fieldIdConfig.findUnique.mockResolvedValue({ fieldId: 'email', displayName: 'Email' });
      const result = await configRepository.findFieldId('email');
      expect(result?.fieldId).toBe('email');
    });
  });

  describe('updateFieldId', () => {
    it('updates field display name', async () => {
      mockPrisma.fieldIdConfig.update.mockResolvedValue({ fieldId: 'email', displayName: 'E-mail Address' });
      const result = await configRepository.updateFieldId('email', 'E-mail Address', 'admin');
      expect(result.displayName).toBe('E-mail Address');
    });
  });

  describe('getMaxUserIdNum', () => {
    it('returns max user id number for prefix', async () => {
      mockPrisma.$queryRawUnsafe.mockResolvedValue([{ max_num: '42' }]);
      const result = await configRepository.getMaxUserIdNum('USR', 3);
      expect(result[0].max_num).toBe('42');
    });

    // D-CFG-3: only the generated shape counts, the prefix is a literal (a '_'
    // or '.' in it is not a wildcard), and the cast cannot overflow.
    it('matches the literal prefix + exactly `width` digits, cast as NUMERIC', async () => {
      mockPrisma.$queryRawUnsafe.mockResolvedValue([{ max_num: null }]);
      await configRepository.getMaxUserIdNum('U.S_R-', 4);
      const [sql, pattern, tail] = mockPrisma.$queryRawUnsafe.mock.calls.at(-1)!;
      expect(sql).toContain('AS NUMERIC');
      expect(sql).not.toContain('AS INTEGER');
      expect(pattern).toBe('^U\\.S_R\\-[0-9]{4}$');
      expect(tail).toBe('[0-9]{4}$');
    });
  });
});
