/**
 * DB-08 part 2 + DB-02 (security audit 2026-12-10, DECISIONS #62), on the real
 * database.
 *
 * Part 2: an audit row written inside a transaction that then fails must give
 * its chain position back. Positions came from a sequence, which never rolls
 * back, so the failed write left a gap that verify-chain reports as a deleted
 * row. They now come from next_audit_chain_position() (the one-row counter
 * audit_chain_head), in the caller's transaction.
 *
 * DB-02: TRUNCATE fires no DELETE trigger, so audit_trail_no_delete never saw
 * it; audit_trail_no_truncate refuses it.
 *
 * Every write that must not stay is made inside a transaction this file rolls
 * back itself (the shared test database's trail is permanent).
 */
import { describe, it, expect } from 'vitest';
import { prisma } from '../lib/prisma.js';
import { auditLog } from '../lib/audit.js';
import { verifyAuditChain } from '../lib/audit-verify.js';

const ROLLBACK = 'db08p2: roll this transaction back';

async function lastRow(): Promise<bigint> {
  const [r] = await prisma.$queryRaw<Array<{ m: bigint | null }>>`SELECT max(chain_position) AS m FROM audit_trail`;
  return BigInt(r.m ?? 0);
}
async function head(): Promise<bigint> {
  const [r] = await prisma.$queryRaw<Array<{ p: bigint }>>`SELECT last_position AS p FROM audit_chain_head WHERE id = 1`;
  return BigInt(r.p);
}
const probe = (n: string) => ({ userId: 'system', userName: 'system', action: 'DB08P2_PROBE', targetType: 'probe', targetId: n });

describe('DB-08 part 2: a rolled-back audit write leaves no gap in the chain', () => {
  it('the next committed row takes the position the rolled-back one used', async () => {
    const before = await lastRow();
    const failed = await prisma.$transaction(async (tx) => {
      await auditLog(probe('rolled-back'), tx);
      throw new Error(ROLLBACK);
    }).catch((e: Error) => e.message);
    expect(failed).toBe(ROLLBACK);
    expect(await prisma.auditTrail.count({ where: { action: 'DB08P2_PROBE', targetId: 'rolled-back' } })).toBe(0);

    const id = await auditLog(probe('committed'));
    const row = await prisma.auditTrail.findUniqueOrThrow({ where: { id } });
    expect(row.chainPosition).toBe(before + 1n);
    expect(await head()).toBe(before + 1n);
    const res = await verifyAuditChain({ fromPosition: Number(before), toPosition: Number(before + 1n) });
    expect(res.anomalies.filter((a) => a.kind === 'CHAIN_POSITION_GAP' || a.kind === 'CHAIN_LINK_MISMATCH')).toEqual([]);
  });

  it('a row inserted without auditLog takes its position from the same counter (the column default)', async () => {
    const before = await head();
    const seen = await prisma.$transaction(async (tx) => {
      const r = await tx.auditTrail.create({ data: { action: 'DB08P2_PROBE', targetType: 'probe', targetId: 'default', checksum: 'x' } });
      const [h] = await tx.$queryRaw<Array<{ p: bigint }>>`SELECT last_position AS p FROM audit_chain_head WHERE id = 1`;
      throw Object.assign(new Error(ROLLBACK), { seen: { position: r.chainPosition, head: BigInt(h.p) } });
    }).catch((e: Error & { seen?: { position: bigint | null; head: bigint } }) => e.seen);
    expect(seen).toEqual({ position: before + 1n, head: before + 1n });
    expect(await head()).toBe(before); // rolled back with the row
  });
});

describe('DB-02: the audit trail cannot be emptied with TRUNCATE', () => {
  it('TRUNCATE audit_trail is refused by the database', async () => {
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('TRUNCATE TABLE audit_trail');
      throw new Error(ROLLBACK); // reached only if the TRUNCATE went through: never keep it
    }).catch((e: Error) => e.message);
    expect(outcome).toMatch(/audit_trail cannot be emptied \(TRUNCATE\)/);
  });
});
