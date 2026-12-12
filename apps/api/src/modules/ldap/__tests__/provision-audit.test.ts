/**
 * 21 CFR §11.10(e) — LDAP auto-provisioning + attribute sync must be audited.
 *
 * Pre-2026-07-15 both wrote NOTHING. With a group→ADMIN role mapping, an unknown
 * directory user logging in silently became an ADMIN with no record of it, while
 * the local user-creation path emitted USER_CREATED. syncUserAttributes could
 * likewise escalate an existing user's role on any login with no trace.
 *
 * 2026-12-03: no longer best-effort. The change and its audit row commit in ONE
 * transaction; a failing audit write leaves no account / no attribute change and
 * the error reaches auth.service.login (which refuses that login). The rollback
 * itself is proved against the real database in
 * e2e/admin-modules-audit-atomic.e2e.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockPrisma, mockAuditLog, mockInvalidateCache } = vi.hoisted(() => ({
  mockPrisma: {
    user: { create: vi.fn(), update: vi.fn(), findUnique: vi.fn() },
    // The writes run inside prisma.$transaction; the mock hands the callback
    // the same client, so calls land on the mocks above.
    $transaction: vi.fn(),
    // AUTH-03 (2026-12-10): the "already has an account" check inside the transaction.
    $queryRaw: vi.fn(),
  },
  mockAuditLog: vi.fn(),
  mockInvalidateCache: vi.fn(),
}));

vi.mock('../../../lib/prisma.js', () => ({ prisma: mockPrisma }));
vi.mock('../../../lib/audit.js', () => ({ auditLog: mockAuditLog }));
vi.mock('../../../plugins/auth.js', () => ({ invalidateUserAuthCache: mockInvalidateCache }));

const { ldapService } = await import('../ldap.service.js');

const ldapResult = {
  success: true as const,
  userDn: 'cn=jdoe,ou=users,dc=corp,dc=local',
  attributes: { fullName: 'J Doe', email: 'jdoe@corp.local', department: 'QA' },
  groups: ['cn=admins,ou=groups,dc=corp,dc=local'],
};

const config: any = {
  enabled: true,
  defaultRole: 'OPERATOR',
  roleMappings: [{ ldapGroup: 'cn=admins,ou=groups,dc=corp,dc=local', role: 'ADMIN' }],
  syncAttributes: true,
};

describe('ldapService.provisionUser — audit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(mockPrisma));
    mockPrisma.user.create.mockResolvedValue({ id: 'u-new', username: 'jdoe', role: 'ADMIN' });
    mockPrisma.$queryRaw.mockResolvedValue([]); // no account on this entry / User ID yet
  });

  it('AUTH-03: an account already on this directory entry or User ID (any case) is refused: no second account, no audit row', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([{ username: 'jdoe' }]);
    await expect(ldapService.provisionUser('JDoe', ldapResult as any, config))
      .rejects.toMatchObject({ statusCode: 409, code: 'LDAP_ACCOUNT_EXISTS' });
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockAuditLog).not.toHaveBeenCalled();
    // The check compares the directory entry and the typed User ID case-insensitively.
    const sql = (mockPrisma.$queryRaw.mock.calls[0][0] as readonly string[]).join('?');
    expect(sql).toMatch(/lower\(ldap_dn\) = lower\(\?\) OR lower\(username\) = lower\(\?\)/);
    expect(mockPrisma.$queryRaw.mock.calls[0].slice(1)).toEqual([ldapResult.userDn, 'JDoe']);
  });

  it('emits USER_CREATED recording the mapped role and directory identity', async () => {
    await ldapService.provisionUser('jdoe', ldapResult as any, config);

    expect(mockAuditLog).toHaveBeenCalledTimes(1);
    const entry = mockAuditLog.mock.calls[0][0];
    // Written through the account's own transaction (the 2nd argument).
    expect(mockAuditLog.mock.calls[0][1]).toBe(mockPrisma);
    expect(entry.action).toBe('USER_CREATED');
    expect(entry.targetId).toBe('u-new');
    // The whole point: the privilege the directory conferred must be on the row.
    expect(entry.afterValue).toMatchObject({
      username: 'jdoe', role: 'ADMIN', authSource: 'ldap',
      ldapDn: 'cn=jdoe,ou=users,dc=corp,dc=local',
    });
    expect(entry.afterValue.ldapGroups).toEqual(ldapResult.groups);
    // §11.10(e) requires attribution; auditLog itself rejects a missing userId.
    expect(entry.userId).toBe('jdoe');
  });

  it('a failing audit write fails the provisioning (no account without its USER_CREATED row)', async () => {
    mockAuditLog.mockRejectedValueOnce(new Error('audit DB down'));

    await expect(ldapService.provisionUser('jdoe', ldapResult as any, config)).rejects.toThrow('audit DB down');
  });
});

describe('ldapService.syncUserAttributes — audit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(mockPrisma));
    mockPrisma.user.update.mockResolvedValue({});
  });

  it('emits USER_UPDATED naming the role escalation when group mapping changes it', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      username: 'jdoe', fullName: 'J Doe', email: 'jdoe@corp.local',
      department: 'QA', role: 'OPERATOR', ldapDn: ldapResult.userDn,
    });

    await ldapService.syncUserAttributes('u-1', ldapResult as any, config);

    expect(mockAuditLog).toHaveBeenCalledTimes(1);
    const entry = mockAuditLog.mock.calls[0][0];
    expect(entry.action).toBe('USER_UPDATED');
    expect(entry.targetId).toBe('u-1');
    expect(entry.beforeValue).toMatchObject({ role: 'OPERATOR' });
    expect(entry.afterValue).toMatchObject({ role: 'ADMIN' });
    expect(entry.signatureMeaning).toContain('OPERATOR');
    expect(entry.signatureMeaning).toContain('ADMIN');
    expect(mockAuditLog.mock.calls[0][1]).toBe(mockPrisma);
    expect(mockInvalidateCache).toHaveBeenCalledWith('u-1');
  });

  it('a failing audit write fails the sync and the auth cache is not dropped', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      username: 'jdoe', fullName: 'J Doe', email: 'jdoe@corp.local',
      department: 'QA', role: 'OPERATOR', ldapDn: ldapResult.userDn,
    });
    mockAuditLog.mockRejectedValueOnce(new Error('audit DB down'));

    await expect(ldapService.syncUserAttributes('u-1', ldapResult as any, config)).rejects.toThrow('audit DB down');
    expect(mockInvalidateCache).not.toHaveBeenCalled();
  });

  it('does not audit when nothing actually changed (runs on EVERY login)', async () => {
    // Already matches the directory, including the mapped role.
    mockPrisma.user.findUnique.mockResolvedValue({
      username: 'jdoe', fullName: 'J Doe', email: 'jdoe@corp.local',
      department: 'QA', role: 'ADMIN', ldapDn: ldapResult.userDn,
    });

    await ldapService.syncUserAttributes('u-1', ldapResult as any, config);

    expect(mockAuditLog).not.toHaveBeenCalled();
  });

  it('does not touch the user or audit when syncAttributes is off', async () => {
    await ldapService.syncUserAttributes('u-1', ldapResult as any, { ...config, syncAttributes: false });

    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockAuditLog).not.toHaveBeenCalled();
  });
});
