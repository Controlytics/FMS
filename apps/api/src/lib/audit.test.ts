import { describe, it, expect, beforeEach, vi } from 'vitest';

// Audit 2026-05-04 fix C3: rewrote auditLog() to use a Postgres advisory
// lock + raw SQL inside $transaction so the row chains to its predecessor.
// Mocks reflect the new shape — tx.$queryRaw (lock + prior-row read) and
// tx.$executeRaw (insert).

const { mockTxQueryRaw, mockTxExecuteRaw, mockTransaction, mockComputeChainedChecksum, mockComputeChecksum } = vi.hoisted(() => {
  return {
    mockTxQueryRaw: vi.fn(),
    mockTxExecuteRaw: vi.fn(),
    mockTransaction: vi.fn(),
    mockComputeChainedChecksum: vi.fn(),
    mockComputeChecksum: vi.fn(),
  };
});

vi.mock('./prisma.js', () => ({
  prisma: {
    $transaction: mockTransaction,
  },
}));

vi.mock('./hash-chain.js', () => ({
  // V-1 write-path migration (audit 2026-05-29): audit.ts now calls V2.
  // The mock variable name is unchanged for assertion-call-site stability.
  computeChainedChecksumV2: mockComputeChainedChecksum,
  computeChecksum: mockComputeChecksum,
  computeChainedChecksumV3: vi.fn(() => 'hmac-chained'),
  // Default: no AUDIT_CHAIN_KEY → audit.ts stays on the V2 (unkeyed) path, so
  // these tests exercise the unchanged legacy write. A dedicated case below
  // overrides this to assert the keyed (v3) path.
  getAuditChainKey: vi.fn(() => null),
}));

import { auditLog } from './audit.js';

beforeEach(() => {
  vi.clearAllMocks();
  mockComputeChainedChecksum.mockReturnValue('sha256-chained');
  mockComputeChecksum.mockReturnValue('sha256-perrow');
  // Default: no prior chain row → previousChecksum stays null. The position
  // read (DB-08 part 2, next_audit_chain_position()) answers 7.
  mockTxQueryRaw.mockImplementation(async (strings: TemplateStringsArray) =>
    (strings.join('?').includes('next_audit_chain_position') ? [{ p: 7n }] : []));
  mockTxExecuteRaw.mockResolvedValue(1);
  // Wire $transaction(callback) → callback({ $queryRaw, $executeRaw })
  mockTransaction.mockImplementation(async (cb: (tx: any) => Promise<any>) =>
    cb({ $queryRaw: mockTxQueryRaw, $executeRaw: mockTxExecuteRaw }));
});

describe('auditLog — C3 chain', () => {
  it('writes a genesis row when audit_trail is empty (previousChecksum=null)', async () => {
    mockTxQueryRaw.mockResolvedValueOnce([]); // prior chain row read returns nothing
    await auditLog({
      userId: 'admin',
      userRole: 'ADMIN',
      action: 'USER_CREATED',
      targetType: 'user',
      targetId: 'u1',
      afterValue: { username: 'newuser' },
      ipAddress: '127.0.0.1',
    });

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    // executeRaw once (advisory lock); queryRaw three times (select prior row,
    // the next chain position (DB-08 part 2), then the INSERT ... RETURNING id —
    // 2026-09-25, auditLog returns the row id).
    expect(mockTxExecuteRaw).toHaveBeenCalledTimes(1);
    expect(mockTxQueryRaw).toHaveBeenCalledTimes(3);
    expect(mockComputeChainedChecksum).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin',
        action: 'USER_CREATED',
        targetType: 'user',
        targetId: 'u1',
      }),
      null,
    );
  });

  it('chains to the prior checksum when one exists', async () => {
    mockTxQueryRaw.mockResolvedValueOnce([{ checksum: 'prior-sha-abc' }]);
    await auditLog({
      userId: 'test-user',
      action: 'LOGOUT',
      targetType: 'session',
      targetId: 's1',
    });
    expect(mockComputeChainedChecksum).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'LOGOUT' }),
      'prior-sha-abc',
    );
  });

  it('handles entries without afterValue', async () => {
    await auditLog({ userId: 'test-user', action: 'LOGOUT', targetType: 'session', targetId: 's1' });
    expect(mockComputeChainedChecksum).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'LOGOUT',
        afterValue: undefined,
      }),
      null,
    );
  });

  it('deep clones afterValue before stringifying for insert', async () => {
    const afterValue = { nested: { key: 'value' } };
    await auditLog({ userId: 'test-user', action: 'TEST', afterValue });
    const checksumCall = mockComputeChainedChecksum.mock.calls[0][0] as Record<string, unknown>;
    // The cloned value reaches the checksum input; original object reference
    // is not used (no mutation aliasing).
    expect(checksumCall.afterValue).toEqual(afterValue);
    expect(checksumCall.afterValue).not.toBe(afterValue);
  });

  it('passes signatureMeaning through to the insert', async () => {
    await auditLog({
      userId: 'test-user',
      action: 'PASSWORD_CHANGED',
      signatureMeaning: 'User changed password',
    });
    // signatureMeaning is in the INSERT template (a $queryRaw since 2026-09-25,
    // INSERT ... RETURNING id). Tagged-template arguments come through as a Sql
    // template object; vitest captures them as `[strings, ...values]`.
    expect(mockTxExecuteRaw).toHaveBeenCalledTimes(1);
    expect(mockTxQueryRaw).toHaveBeenCalledTimes(3);
    // The 3rd queryRaw call is the INSERT — its values array should contain
    // the signatureMeaning string.
    const insertCall = mockTxQueryRaw.mock.calls[2];
    const valuesContain = JSON.stringify(insertCall, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)).includes('User changed password');
    expect(valuesContain).toBe(true);
  });

  it('writes the chain position next_audit_chain_position() handed out (DB-08 part 2)', async () => {
    await auditLog({ userId: 'test-user', action: 'LOGOUT', targetType: 'session', targetId: 's1' });
    const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join('?');
    const calls = mockTxQueryRaw.mock.calls as unknown[][];
    const positionAt = calls.findIndex((c) => sqlOf(c).includes('next_audit_chain_position'));
    const insertAt = calls.findIndex((c) => sqlOf(c).includes('INSERT INTO audit_trail'));
    expect(positionAt).toBeGreaterThanOrEqual(0);
    expect(insertAt).toBeGreaterThan(positionAt);
    const insert = calls[insertAt];
    // The INSERT names chain_position first and its first value is the position.
    expect(sqlOf(insert)).toMatch(/INSERT INTO audit_trail \(\s*chain_position,/);
    expect(insert[1]).toBe(7n);
  });
});
