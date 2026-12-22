/**
 * WAPT-10 (operator 2026-12-16, DECISIONS #87: "dont consider superadmin to part 11"), end to end through the real
 * routes and the real Verify Chain walk on digilog_test_db:
 *   - a Super Admin's audit-record edit and permanent delete (single and bulk) are notes, the chain stays intact;
 *   - another role can no longer delete (WAPT-47, 403 even with AUDIT_DELETE left in its role), and a deletion
 *     record by another role (written while that was allowed) still reads as a broken chain;
 *   - a change made in the database, with no record, still reads as tampering;
 *   - GET /api/audit/verify-chain sends the new fields (its response schema would otherwise drop them).
 *
 * Every walk is narrowed to this file's own rows (written back to back in the single fork), so the rest of the
 * shared test trail does not count. Owns its users + role; the audit rows stay (audit rows are permanent).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../lib/prisma.js';
import { auditLog, lockAuditChain } from '../lib/audit.js';
import { verifyAuditChain } from '../lib/audit-verify.js';
import { deletedRowCopy, type RawAuditRow } from '../lib/audit-redaction.js';
import { buildApp, authGet, authPost, authPut, authDelete } from './test-helper.js';
import { runSuffix, createRole, createUser, deleteUsers, deleteRoles, login } from './support/owned-fixtures.js';

const SFX = runSuffix();
const PW = 'W10@Chain2026x';
const MARK = `w10_mark_${SFX}`.toLowerCase();
const R_DEL = `W10DEL${SFX}`.slice(0, 20); // AUDIT_READ + the removed AUDIT_DELETE (an older server's grant), not a Super Admin

let app: FastifyInstance;
let saTok = '';
let delTok = '';
const userIds: string[] = [];
let rows: Array<{ id: string; pos: number }> = [];

const positionOf = async (id: string) => Number((await prisma.auditTrail.findUniqueOrThrow({ where: { id } })).chainPosition);
/** The walk over rows i..j of this file (inclusive), by their positions taken before any change. */
const walk = (i: number, j: number) => verifyAuditChain({ fromPosition: rows[i].pos, toPosition: rows[j].pos });
const kinds = (r: Awaited<ReturnType<typeof walk>>) => r.anomalies.map((a) => [a.kind, a.informational ?? false]);
const DEL_USER = `w10_del_${SFX}`.toLowerCase();

/**
 * What DELETE /api/audit/:id wrote while AUDIT_DELETE could be granted to another role (2026-07-01 → 2026-12-22,
 * WAPT-47): the record of the deletion by THAT role, keeping the whole row, then the row deleted. The route no longer
 * lets another role do it, but such records can sit in an older trail and must not vouch for their gap.
 */
async function plantDeletionBy(role: string, id: string) {
  await prisma.$transaction(async (tx) => {
    await lockAuditChain(tx);
    const locked = (await tx.$queryRaw<RawAuditRow[]>`SELECT * FROM audit_trail WHERE id = ${id}::uuid FOR UPDATE`)[0];
    await auditLog({
      userId: DEL_USER, userRole: role, action: 'AUDIT_RECORD_DELETED', targetType: 'audit_trail', targetId: id,
      beforeValue: deletedRowCopy(locked), reason: 'Deleted by a non Super Admin',
      signatureMeaning: `Audit record ${id} PERMANENTLY DELETED; this record keeps it whole`,
    } as never, tx);
    await tx.$executeRawUnsafe('ALTER TABLE "audit_trail" DISABLE TRIGGER "audit_trail_no_delete"');
    await tx.auditTrail.delete({ where: { id } });
    await tx.$executeRawUnsafe('ALTER TABLE "audit_trail" ENABLE TRIGGER "audit_trail_no_delete"');
  });
}

beforeAll(async () => {
  await createRole(R_DEL, ['AUDIT_READ', 'AUDIT_DELETE']);
  const sa = `w10_sa_${SFX}`.toLowerCase();
  const del = DEL_USER;
  userIds.push(await createUser(sa, 'SUPER_ADMIN', PW), await createUser(del, R_DEL, PW));
  app = await buildApp();
  saTok = await login(app, sa, PW);
  delTok = await login(app, del, PW);
  // Ten rows back to back, written after the logins so nothing lands between them.
  for (let i = 0; i < 10; i++) {
    const id = await auditLog({ userId: MARK, userRole: 'OPERATOR', action: 'W10_FIXTURE', targetType: 'probe', targetId: `t${i}`, afterValue: { i } } as never);
    rows.push({ id, pos: await positionOf(id) });
  }
  for (let i = 1; i < rows.length; i++) expect(rows[i].pos).toBe(rows[i - 1].pos + 1);
  expect((await walk(0, 9)).intact).toBe(true);
});

afterAll(async () => {
  await deleteUsers(userIds);
  await deleteRoles([R_DEL]);
  await app?.close();
});

describe('a Super Admin change with its record is a note, not a break', () => {
  it('an edit (PUT /api/audit/:id): EDITED_WITH_RECORD, intact', async () => {
    const res = await authPut(app, `/api/audit/${rows[1].id}`, saTok, { reason: 'Correct the target', targetId: 'corrected' }, PW);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, chainBroken: false });
    const w = await walk(0, 2);
    expect(kinds(w)).toEqual([['EDITED_WITH_RECORD', true]]);
    expect(w.recordedChanges).toEqual({ edited: 1, deleted: 0 });
    expect(w.intact).toBe(true);
  });

  it('a single delete: DELETED_WITH_RECORD, intact; the API answer carries the new fields', async () => {
    const res = await authDelete(app, `/api/audit/${rows[3].id}`, saTok, PW, { reason: 'Duplicate test entry' });
    expect(res.statusCode).toBe(200);
    const w = await walk(2, 4);
    expect(kinds(w)).toEqual([['DELETED_WITH_RECORD', true]]);
    expect(w.recordedChanges).toEqual({ edited: 0, deleted: 1 });
    expect(w.intact).toBe(true);
    const api = await authGet(app, `/api/audit/verify-chain?fromPosition=${rows[2].pos}&toPosition=${rows[4].pos}`, saTok);
    expect(api.statusCode).toBe(200);
    expect(api.json()).toMatchObject({ intact: true, recordedChanges: { edited: 0, deleted: 1 }, unchainedRows: 0 });
  });

  it('a bulk delete of two neighbours: one note for both positions, intact', async () => {
    const res = await authPost(app, '/api/audit/bulk-delete', saTok, { ids: [rows[5].id, rows[6].id], reason: 'Bulk test cleanup' }, PW);
    expect(res.statusCode).toBe(200);
    const w = await walk(4, 7);
    expect(kinds(w)).toEqual([['DELETED_WITH_RECORD', true]]);
    expect(w.recordedChanges.deleted).toBe(2);
    expect(w.intact).toBe(true);
  });
});

describe('everything else still reads as broken', () => {
  it('WAPT-47: another role, even one still holding AUDIT_DELETE, is refused (403) and deletes nothing', async () => {
    const one = await authDelete(app, `/api/audit/${rows[8].id}`, delTok, PW, { reason: 'Deleted by a non Super Admin' });
    expect(one.statusCode).toBe(403);
    const bulk = await authPost(app, '/api/audit/bulk-delete', delTok, { ids: [rows[8].id], reason: 'Deleted by a non Super Admin' }, PW);
    expect(bulk.statusCode).toBe(403);
    expect(await prisma.auditTrail.count({ where: { id: rows[8].id } })).toBe(1);
    expect(await prisma.auditTrail.count({ where: { userId: DEL_USER, action: { in: ['AUDIT_RECORD_DELETED', 'AUDIT_RECORDS_BULK_DELETED'] } } })).toBe(0);
    expect((await walk(7, 9)).intact).toBe(true);
  });

  it('a deletion record written by another role (an older server allowed it): a broken chain', async () => {
    await plantDeletionBy(R_DEL, rows[8].id);
    const w = await walk(7, 9);
    expect(w.intact).toBe(false);
    expect(w.anomalies.some((a) => (a.kind === 'CHAIN_LINK_MISMATCH' || a.kind === 'CHAIN_POSITION_GAP') && !a.informational)).toBe(true);
    expect(w.recordedChanges.deleted).toBe(0);
  });

  it('an edited row changed again in the database: tampering, named', async () => {
    await prisma.$executeRaw`UPDATE audit_trail SET target_id = 'changed in the database' WHERE id = ${rows[1].id}::uuid`;
    const w = await walk(0, 2);
    expect(kinds(w)).toEqual([['PER_ROW_CHECKSUM_MISMATCH', false]]);
    expect(w.anomalies[0].message).toMatch(/does not hold what the record of its last edit says was written/);
    expect(w.intact).toBe(false);
    await prisma.$executeRaw`UPDATE audit_trail SET target_id = 'corrected' WHERE id = ${rows[1].id}::uuid`;
    expect((await walk(0, 2)).intact).toBe(true);
  });

  it('a row changed in the database with no record at all: tampering', async () => {
    await prisma.$executeRaw`UPDATE audit_trail SET reason = 'forged' WHERE id = ${rows[0].id}::uuid`;
    const w = await walk(0, 0);
    expect(kinds(w)).toEqual([['PER_ROW_CHECKSUM_MISMATCH', false]]);
    await prisma.$executeRaw`UPDATE audit_trail SET reason = NULL WHERE id = ${rows[0].id}::uuid`;
    expect((await walk(0, 0)).intact).toBe(true);
  });
});
