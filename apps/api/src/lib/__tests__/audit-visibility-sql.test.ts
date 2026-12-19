/**
 * WAPT-37 (DECISIONS #97, 2026-12-19): the raw-SQL form of the audit visibility
 * rule (`auditVisibilitySql`) must hide EXACTLY what the Prisma form
 * (`auditVisibilityScope`, used by the Audit Trail page and Debug Traces) hides.
 * Both are run here against the same rows of digilog_test_db.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma.js';
import { auditLog } from '../audit.js';
import { auditVisibilityScope, auditVisibilitySql } from '../audit-visibility.js';

const target = `wapt37-${randomUUID()}`;
const ids: Record<string, string> = {};

beforeAll(async () => {
  const rows: Array<[key: string, action: string, userRole: string | undefined]> = [
    ['saAssign', 'ASSET_IDENTIFIER_CREATED', 'SUPER_ADMIN'],
    ['opAssign', 'ASSET_IDENTIFIER_CREATED', 'OPERATOR'],
    ['systemRemove', 'ASSET_IDENTIFIER_DELETED', undefined],
    ['otherRole', 'ASSET_IDENTIFIER_DELETED', 'X'],
    ['opManual', 'MANUAL_RECORD_CREATED', 'OPERATOR'],
    ['systemGrant', 'GRANT_OFFLINE_REPLAY', undefined],
  ];
  for (const [key, action, userRole] of rows) {
    ids[key] = await auditLog({ userId: 'wapt37-test', userRole, action, targetType: 'wapt37', targetId: target });
  }
}, 30_000);

async function viaPrisma(role: string | undefined): Promise<string[]> {
  const scope = auditVisibilityScope(role);
  const rows = await prisma.auditTrail.findMany({
    where: { AND: [{ targetId: target }, ...(scope ? [scope] : [])] },
    select: { id: true },
  });
  return rows.map((r) => r.id).sort();
}

async function viaSql(role: string | undefined): Promise<string[]> {
  const scope = auditVisibilitySql(role, 'a');
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT a.id FROM audit_trail a WHERE a.target_id = ${target} ${scope ? Prisma.sql`AND ${scope}` : Prisma.empty}`;
  return rows.map((r) => r.id).sort();
}

describe('auditVisibilitySql', () => {
  it('hides nothing from the Super Admin', async () => {
    expect(auditVisibilitySql('SUPER_ADMIN', 'a')).toBeNull();
    expect(await viaSql('SUPER_ADMIN')).toEqual(Object.values(ids).sort());
  });

  it.each(['ADMIN', 'MANAGER', 'QA', 'SUPERVISOR', 'SHIFTOFFICER', 'OPERATOR', undefined])(
    'hides from %s exactly what the Prisma rule hides: Super Admin rows and the console actions, never system rows',
    async (role) => {
      const sql = await viaSql(role);
      expect(sql).toEqual(await viaPrisma(role));
      expect(sql).toEqual([ids.opAssign, ids.systemRemove, ids.otherRole].sort());
    },
  );

  it('accepts only a plain table alias', () => {
    expect(() => auditVisibilitySql('OPERATOR', 'a; DROP TABLE users')).toThrow(/invalid table alias/);
    expect(() => auditVisibilitySql('OPERATOR', 'audit_trail')).not.toThrow();
  });
});
