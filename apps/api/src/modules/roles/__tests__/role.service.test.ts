import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockRoleRepo, mockAuditLog, mockTx, mockInvalidate, order } = vi.hoisted(() => ({
  // 2026-12-03: writes run in prisma.$transaction; the callback gets this stand-in.
  mockTx: { __tx: true },
  mockInvalidate: vi.fn(),
  order: [] as string[],
  mockRoleRepo: {
    findAll: vi.fn(),
    findActive: vi.fn(),
    findActiveWithAccess: vi.fn(),
    findByName: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    countUsersByRole: vi.fn(),
    findCreatableRoles: vi.fn(),
  },
  mockAuditLog: vi.fn(),
}));

vi.mock('../role.repository.js', () => ({ roleRepository: mockRoleRepo }));
vi.mock('../../../lib/audit.js', () => ({ auditLog: mockAuditLog }));
vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    $transaction: async (fn: (tx: unknown) => unknown) => {
      order.push('tx:begin');
      try { return await fn(mockTx); } finally { order.push('tx:end'); }
    },
  },
}));
vi.mock('../../../plugins/rbac.js', () => ({ invalidateRolePermsCache: (n: string) => { order.push('invalidate'); mockInvalidate(n); } }));

import { roleService } from '../role.service.js';

const ctx = { userId: 'admin', userSub: 'sub-1', userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'test', sessionId: 'sess-1' };
// 2026-12-01: role create / update / delete carry a reason (>= 5).
const R = "Test change reason";

describe('roleService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
    mockAuditLog.mockResolvedValue(undefined);
  });

  // 2026-12-03: the write and its audit row share ONE transaction, and the
  // role-perms cache is dropped only once that transaction has settled.
  describe('audit in the change\'s transaction', () => {
    it('create: repository write and ROLE_CREATED both on the transaction', async () => {
      mockRoleRepo.findByName.mockResolvedValue(null);
      mockRoleRepo.create.mockResolvedValue({ name: 'TX_ROLE' });
      await roleService.create({ name: 'TX_ROLE', displayName: 'Tx', hierarchyLevel: 1 }, ctx, R);
      expect(mockRoleRepo.create.mock.calls[0][1]).toBe(mockTx);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'ROLE_CREATED' }), mockTx);
    });

    it('update: on the transaction, cache dropped after it ends', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'CUSTOM', isSystem: false });
      mockRoleRepo.update.mockResolvedValue({ name: 'CUSTOM' });
      await roleService.update('CUSTOM', { color: '#111' }, ctx, R);
      expect(mockRoleRepo.update.mock.calls[0][2]).toBe(mockTx);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'ROLE_UPDATED' }), mockTx);
      expect(order).toEqual(['tx:begin', 'tx:end', 'invalidate']);
      expect(mockInvalidate).toHaveBeenCalledWith('CUSTOM');
    });

    it('update: a failed audit write fails the call; the cache is still dropped after the transaction', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'CUSTOM', isSystem: false });
      mockRoleRepo.update.mockResolvedValue({ name: 'CUSTOM' });
      mockAuditLog.mockRejectedValueOnce(new Error('audit down'));
      await expect(roleService.update('CUSTOM', { color: '#111' }, ctx, R)).rejects.toThrow('audit down');
      expect(order).toEqual(['tx:begin', 'tx:end', 'invalidate']);
    });

    it('delete: on the transaction, cache dropped after it ends', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'OLD_ROLE', displayName: 'Old', hierarchyLevel: 1, permissions: [] });
      mockRoleRepo.countUsersByRole.mockResolvedValue(0);
      mockRoleRepo.delete.mockResolvedValue({});
      await roleService.delete('OLD_ROLE', ctx, R);
      expect(mockRoleRepo.delete).toHaveBeenCalledWith('OLD_ROLE', mockTx);
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'ROLE_DELETED' }), mockTx);
      expect(order).toEqual(['tx:begin', 'tx:end', 'invalidate']);
    });
  });

  describe('listAll', () => {
    it('returns all roles', async () => {
      mockRoleRepo.findAll.mockResolvedValue([{ name: 'ADMIN' }, { name: 'OPERATOR' }]);
      const result = await roleService.listAll();
      expect(result).toHaveLength(2);
    });
  });

  describe('listActive', () => {
    it('returns active roles', async () => {
      mockRoleRepo.findActive.mockResolvedValue([{ name: 'ADMIN' }]);
      const result = await roleService.listActive();
      expect(result).toHaveLength(1);
    });
  });

  // SUPER_ADMIN must be invisible to every non-SA caller (and anonymous callers,
  // callerRole=undefined) across all role listings; a SUPER_ADMIN caller still sees it.
  describe('SUPER_ADMIN hiding by caller role', () => {
    const withSA = () => [{ name: 'SUPER_ADMIN' }, { name: 'ADMIN' }, { name: 'OPERATOR' }];

    it('listAll hides SUPER_ADMIN from a non-SA caller', async () => {
      mockRoleRepo.findAll.mockResolvedValue(withSA());
      const result = await roleService.listAll('ADMIN');
      expect(result.map((r: any) => r.name)).not.toContain('SUPER_ADMIN');
      expect(result).toHaveLength(2);
    });

    it('listAll hides SUPER_ADMIN from an anonymous caller (undefined role)', async () => {
      mockRoleRepo.findAll.mockResolvedValue(withSA());
      const result = await roleService.listAll(undefined);
      expect(result.map((r: any) => r.name)).not.toContain('SUPER_ADMIN');
    });

    it('listAll keeps SUPER_ADMIN for a SUPER_ADMIN caller', async () => {
      mockRoleRepo.findAll.mockResolvedValue(withSA());
      const result = await roleService.listAll('SUPER_ADMIN');
      expect(result.map((r: any) => r.name)).toContain('SUPER_ADMIN');
      expect(result).toHaveLength(3);
    });

    it('listActive hides SUPER_ADMIN from a non-SA caller but keeps it for SA', async () => {
      mockRoleRepo.findActive.mockResolvedValue(withSA());
      expect((await roleService.listActive('OPERATOR')).map((r: any) => r.name)).not.toContain('SUPER_ADMIN');
      expect((await roleService.listActive('SUPER_ADMIN')).map((r: any) => r.name)).toContain('SUPER_ADMIN');
    });

    it('getAccessMatrix hides SUPER_ADMIN from a non-SA caller but keeps it for SA', async () => {
      mockRoleRepo.findActiveWithAccess.mockResolvedValue(withSA());
      const nonSa = await roleService.getAccessMatrix('SUPERVISOR');
      expect(nonSa.roles.map((r: any) => r.name)).not.toContain('SUPER_ADMIN');
      const sa = await roleService.getAccessMatrix('SUPER_ADMIN');
      expect(sa.roles.map((r: any) => r.name)).toContain('SUPER_ADMIN');
    });
  });

  describe('getByName', () => {
    it('returns role by name', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'ADMIN', displayName: 'Administrator' });
      const result = await roleService.getByName('ADMIN');
      expect(result.displayName).toBe('Administrator');
    });

    it('throws NotFoundError', async () => {
      mockRoleRepo.findByName.mockResolvedValue(null);
      await expect(roleService.getByName('MISSING')).rejects.toThrow('not found');
    });
  });

  describe('create', () => {
    it('creates a new role', async () => {
      mockRoleRepo.findByName.mockResolvedValue(null);
      mockRoleRepo.create.mockResolvedValue({ name: 'CUSTOM_ROLE', displayName: 'Custom' });

      const result = await roleService.create({
        name: 'CUSTOM_ROLE', displayName: 'Custom', hierarchyLevel: 3, permissions: [], color: '#ff0000',
      }, ctx, R);

      expect(result.success).toBe(true);
      // 2nd argument: the change's own transaction (2026-12-03).
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'ROLE_CREATED' }), mockTx);
    });

    it('rejects duplicate role name', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'EXISTS' });

      await expect(roleService.create({
        name: 'EXISTS', displayName: 'Dup', hierarchyLevel: 1,
      }, ctx, R)).rejects.toThrow('already exists');
    });

    it('rejects invalid name format', async () => {
      await expect(roleService.create({
        name: 'lowercase', displayName: 'Bad', hierarchyLevel: 1,
      }, ctx, R)).rejects.toThrow();
    });

    // 2026-10-21: audit_trail.user_role is VarChar(20); a longer role name made
    // every login of its users fail the audit insert (400 DATA_CONSTRAINT).
    it('rejects a role name longer than 20 characters, accepts exactly 20', async () => {
      mockRoleRepo.findByName.mockResolvedValue(null);
      mockRoleRepo.create.mockResolvedValue({ name: 'A'.repeat(20), displayName: 'Twenty' });
      await expect(roleService.create({
        name: 'QUALITY_ASSURANCE_LEAD', displayName: 'Too long', hierarchyLevel: 1,
      }, ctx, R)).rejects.toThrow();
      const ok = await roleService.create({ name: 'A'.repeat(20), displayName: 'Twenty', hierarchyLevel: 1 }, ctx, R);
      expect(ok.success).toBe(true);
    });
  });

  describe('update', () => {
    it('updates non-system role fully', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'CUSTOM', isSystem: false });
      mockRoleRepo.update.mockResolvedValue({ name: 'CUSTOM', displayName: 'Updated' });

      const result = await roleService.update('CUSTOM', { displayName: 'Updated', hierarchyLevel: 4 }, ctx, R);
      expect(result.success).toBe(true);
    });

    it('restricts system role updates to allowed fields', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'ADMIN', isSystem: true });
      mockRoleRepo.update.mockResolvedValue({ name: 'ADMIN', color: '#000' });

      await roleService.update('ADMIN', { color: '#000', hierarchyLevel: 10 }, ctx, R);

      // hierarchyLevel should NOT be in the update call for system roles
      const updateCall = mockRoleRepo.update.mock.calls[0];
      expect(updateCall[1]).not.toHaveProperty('hierarchyLevel');
    });

    it('throws NotFoundError', async () => {
      mockRoleRepo.findByName.mockResolvedValue(null);
      await expect(roleService.update('MISSING', {}, ctx, R)).rejects.toThrow('not found');
    });
  });

  describe('delete', () => {
    it('deletes role with no assigned users', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'OLD_ROLE', displayName: 'Old', hierarchyLevel: 1, permissions: [] });
      mockRoleRepo.countUsersByRole.mockResolvedValue(0);
      mockRoleRepo.delete.mockResolvedValue({});

      const result = await roleService.delete('OLD_ROLE', ctx, R);
      expect(result.success).toBe(true);
    });

    it('rejects deletion when role has users', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'BUSY_ROLE' });
      mockRoleRepo.countUsersByRole.mockResolvedValue(5);

      await expect(roleService.delete('BUSY_ROLE', ctx, R)).rejects.toThrow('assigned users');
    });

    it('throws NotFoundError', async () => {
      mockRoleRepo.findByName.mockResolvedValue(null);
      await expect(roleService.delete('NOPE', ctx, R)).rejects.toThrow('not found');
    });

    // C-08 (QA 2026-10-19): a system role with users must be refused as a
    // SYSTEM role, not as "has assigned users" (which implies it could be deleted
    // once emptied).
    it('refuses a system role with users as SYSTEM_ROLE', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'OPERATOR', isSystem: true, hierarchyLevel: 2, permissions: [] });
      mockRoleRepo.countUsersByRole.mockResolvedValue(12);
      await expect(roleService.delete('OPERATOR', ctx, R)).rejects.toMatchObject({ code: 'SYSTEM_ROLE' });
    });
  });

  // 2026-12-01: every role write carries a reason (>= 5), audited verbatim.
  describe('change reason', () => {
    it.each([
      ['create', () => roleService.create({ name: 'R_X', displayName: 'X', hierarchyLevel: 1 }, ctx, '    ')],
      ['update', () => roleService.update('CUSTOM', { color: '#000' }, ctx, 'abcd')],
      ['delete', () => roleService.delete('OLD_ROLE', ctx, '')],
    ])('%s refuses a blank / short reason before any lookup', async (_n, call) => {
      await expect(call()).rejects.toMatchObject({ code: 'REASON_REQUIRED', statusCode: 400 });
      expect(mockRoleRepo.findByName).not.toHaveBeenCalled();
      expect(mockAuditLog).not.toHaveBeenCalled();
    });

    it('records the trimmed reason on ROLE_DELETED', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'OLD_ROLE', displayName: 'Old', hierarchyLevel: 1, permissions: [] });
      mockRoleRepo.countUsersByRole.mockResolvedValue(0);
      mockRoleRepo.delete.mockResolvedValue({});
      await roleService.delete('OLD_ROLE', ctx, '  Role merged into QA  ');
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'ROLE_DELETED', reason: 'Role merged into QA' }), mockTx);
    });
  });

  // A non-SUPER_ADMIN ROLE_MANAGE holder must not be able to escalate privilege
  // via role create/update (grant unheld perms, raise hierarchy, edit own/higher role).
  describe('privilege boundary (role escalation)', () => {
    const adminCtx = { ...ctx, userRole: 'ADMIN' };
    // caller ADMIN holds a modest permission set at hierarchyLevel 5.
    const ADMIN_ROLE = { name: 'ADMIN', hierarchyLevel: 5, isSystem: true, permissions: ['USER_READ', 'USER_CREATE', 'ROLE_MANAGE'] };
    const byName: Record<string, any> = {
      ADMIN: ADMIN_ROLE,
      SUPER_ADMIN: { name: 'SUPER_ADMIN', hierarchyLevel: 6, isSystem: true, permissions: ['BACKUP_RESTORE'] },
      OPERATOR: { name: 'OPERATOR', hierarchyLevel: 1, isSystem: true, permissions: ['USER_READ', 'AUDIT_READ'] },
    };

    it('ADMIN cannot self-grant a permission its own role does not hold', async () => {
      mockRoleRepo.findByName.mockImplementation((n: string) => Promise.resolve(byName[n] ?? null));
      // Editing its own ADMIN role is blocked first (own role), so target a lower role
      // and try to grant BACKUP_RESTORE which ADMIN does not hold.
      await expect(roleService.update('OPERATOR', { permissions: ['USER_READ', 'BACKUP_RESTORE'] }, adminCtx, R))
        .rejects.toThrow(/cannot grant permissions/i);
      expect(mockRoleRepo.update).not.toHaveBeenCalled();
    });

    it('ADMIN cannot modify its own role', async () => {
      mockRoleRepo.findByName.mockImplementation((n: string) => Promise.resolve(byName[n] ?? null));
      await expect(roleService.update('ADMIN', { color: '#123456' }, adminCtx, R))
        .rejects.toThrow(/your own role/i);
      expect(mockRoleRepo.update).not.toHaveBeenCalled();
    });

    it('ADMIN cannot modify a role at or above its hierarchy level', async () => {
      mockRoleRepo.findByName.mockImplementation((n: string) => Promise.resolve(byName[n] ?? null));
      await expect(roleService.update('SUPER_ADMIN', { permissions: ['USER_READ'] }, adminCtx, R))
        .rejects.toThrow(/at or above your own hierarchy level/i);
      expect(mockRoleRepo.update).not.toHaveBeenCalled();
    });

    it('ADMIN cannot create a role at or above its hierarchy level', async () => {
      mockRoleRepo.findByName.mockImplementation((n: string) => Promise.resolve(n === 'NEW_ROLE' ? null : byName[n] ?? null));
      await expect(roleService.create({ name: 'NEW_ROLE', displayName: 'New', hierarchyLevel: 5, permissions: ['USER_READ'] }, adminCtx, R))
        .rejects.toThrow(/at or above your own/i);
      expect(mockRoleRepo.create).not.toHaveBeenCalled();
    });

    it('ADMIN CAN edit a lower role, keeping its grandfathered permissions', async () => {
      mockRoleRepo.findByName.mockImplementation((n: string) => Promise.resolve(byName[n] ?? null));
      mockRoleRepo.update.mockResolvedValue({ name: 'OPERATOR', color: '#abcabc' });
      // AUDIT_READ is already on OPERATOR (grandfathered) and ADMIN lacks it — must NOT block a color edit.
      await roleService.update('OPERATOR', { color: '#abcabc', permissions: ['USER_READ', 'AUDIT_READ'] }, adminCtx, R);
      expect(mockRoleRepo.update).toHaveBeenCalled();
    });
  });

  describe('getAllPermissions', () => {
    it('returns permissions list', async () => {
      const result = await roleService.getAllPermissions();
      expect(result.permissions).toBeInstanceOf(Array);
      expect(result.permissions.length).toBeGreaterThan(0);
      expect(result.permissions[0]).toHaveProperty('key');
      expect(result.permissions[0]).toHaveProperty('category');
    });
  });

  describe('getCreatableRoles', () => {
    it('returns roles at or below hierarchy level', async () => {
      mockRoleRepo.findByName.mockResolvedValue({ name: 'ADMIN', hierarchyLevel: 5 });
      mockRoleRepo.findCreatableRoles.mockResolvedValue([{ name: 'OPERATOR' }, { name: 'SHIFTOFFICER' }]);

      const result = await roleService.getCreatableRoles('ADMIN');
      expect(result).toHaveLength(2);
      // findCreatableRoles takes (hierarchyLevel, includeSuperAdmin). The
      // service passes false for ADMIN; only SUPER_ADMIN gets true.
      expect(mockRoleRepo.findCreatableRoles).toHaveBeenCalledWith(5, false);
    });

    it('throws NotFoundError for unknown role', async () => {
      mockRoleRepo.findByName.mockResolvedValue(null);
      await expect(roleService.getCreatableRoles('MISSING')).rejects.toThrow('not found');
    });
  });
});
