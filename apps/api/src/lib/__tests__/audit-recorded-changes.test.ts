/**
 * WAPT-10 (operator 2026-12-16, DECISIONS #87): a Super Admin's recorded change to the audit trail is verified
 * against its record (lib/audit-recorded-changes.ts), in Verify Chain AND the backup check (verifyBackupAuditChain).
 *
 * Every row here is built exactly as audit.ts writes one today (the EXPANDED field set, V2), in the snake_case
 * shape the database and a backup file carry. The edits and deletions are applied the way the routes apply them:
 * the row rewritten, its checksum left alone, a chained record holding what was written and what was replaced
 * (or a whole copy of the deleted row, deletedRowCopy). Each "forged twin" is the same change WITHOUT a record,
 * or a record that may not vouch, and must still fail.
 */
import { describe, it, expect, vi } from 'vitest';

// backup.repository.ts and this module reach for the Prisma client at import; nothing here reads the database.
vi.mock('../prisma.js', () => ({ prisma: { $queryRaw: vi.fn(), $queryRawUnsafe: vi.fn(), $executeRawUnsafe: vi.fn(), $transaction: vi.fn() } }));

import { computeChainedChecksumV2, verifyAuditChecksum } from '../hash-chain.js';
import { deletedRowCopy, rawRowToChecksumRecord, redactionSnapshot, type RawAuditRow } from '../audit-redaction.js';
import {
  buildAuditChangeIndex, verifyRowWithRecords, fillDeletedGap, deletedCopyToRawRow, describeFilledGap, assertAuditRowUnchanged,
} from '../audit-recorded-changes.js';
import { verifyBackupAuditChain, chainReportProblemCount } from '../../modules/backup/backup.repository.js';

const TS = '2026-12-16T08:00:00.000Z';

interface Fields {
  timestamp?: string; userId?: string | null; userName?: string | null; userRole?: string | null; action?: string;
  targetType?: string | null; targetId?: string | null; beforeValue?: unknown; afterValue?: unknown; reason?: string | null;
  signatureMeaning?: string | null;
}
const SNAKE: Record<string, string> = {
  timestamp: 'timestamp', userId: 'user_id', userName: 'user_name', userRole: 'user_role', action: 'action',
  targetType: 'target_type', targetId: 'target_id', beforeValue: 'before_value', afterValue: 'after_value',
  reason: 'reason', signatureMeaning: 'signature_meaning',
};

/** A row as audit.ts writes it (V2, every column inside the checksum). */
function mk(position: number | null, prev: string | null, f: Fields = {}, id = `row-${position}`): RawAuditRow {
  const v = {
    timestamp: f.timestamp ?? TS, userId: f.userId ?? 'u1', userName: f.userName ?? 'Operator One', userRole: f.userRole ?? 'OPERATOR',
    action: f.action ?? 'FILTER_RETIRED', targetType: f.targetType ?? 'filter', targetId: f.targetId ?? `t-${position}`,
    beforeValue: f.beforeValue ?? null, afterValue: f.afterValue ?? { remarks: `r${position}` }, reason: f.reason ?? null,
    signatureMeaning: f.signatureMeaning ?? null,
  };
  const checksum = computeChainedChecksumV2({
    timestamp: v.timestamp, userId: v.userId ?? undefined, userName: v.userName ?? undefined, userRole: v.userRole ?? undefined,
    action: v.action, targetType: v.targetType ?? undefined, targetId: v.targetId ?? undefined,
    beforeValue: v.beforeValue ?? undefined, afterValue: v.afterValue ?? undefined, reason: v.reason ?? undefined,
    ipAddress: undefined, userAgent: undefined, sessionId: undefined, signatureMeaning: v.signatureMeaning ?? undefined,
  }, prev);
  return {
    id, chain_position: position == null ? null : String(position), timestamp: v.timestamp,
    user_id: v.userId, user_name: v.userName, user_role: v.userRole, action: v.action, target_type: v.targetType, target_id: v.targetId,
    before_value: v.beforeValue, after_value: v.afterValue, reason: v.reason, ip_address: null, user_agent: null, session_id: null,
    signature_meaning: v.signatureMeaning, signature_audit_id: null, checksum, previous_checksum: prev, checksum_version: null,
    redacted_at: null, redacted_by: null, redaction_reason: null,
  };
}

/** A clean chain at positions 1..n. */
function chain(n: number): RawAuditRow[] {
  const out: RawAuditRow[] = [];
  for (let p = 1; p <= n; p++) out.push(mk(p, out.length ? String(out[out.length - 1].checksum) : null));
  return out;
}

/** The row rewritten in place (its checksum NOT recomputed), as the edit routes do. */
const rewritten = (row: RawAuditRow, patch: Fields): RawAuditRow => {
  const out = { ...row };
  for (const [k, v] of Object.entries(patch)) out[SNAKE[k]] = v;
  return out;
};
/** The chained AUDIT_RECORD_UPDATED of an edit: `before` = the values replaced, `after` = the values written. */
const editRecord = (position: number, target: RawAuditRow, before: Fields, after: Fields, role = 'SUPER_ADMIN', prev: string | null = 'x') => mk(position, prev, {
  action: 'AUDIT_RECORD_UPDATED', userId: 'sa', userName: 'sa', userRole: role, targetType: 'audit_trail', targetId: String(target.id),
  beforeValue: JSON.parse(JSON.stringify(before)), afterValue: JSON.parse(JSON.stringify(after)), reason: 'correction',
}, `edit-${position}`);
/** The chained deletion record keeping each row whole. */
const deletionRecord = (position: number, prev: string | null, rows: RawAuditRow[], role = 'SUPER_ADMIN') => mk(position, prev, {
  action: rows.length === 1 ? 'AUDIT_RECORD_DELETED' : 'AUDIT_RECORDS_BULK_DELETED', userId: 'sa', userName: 'sa', userRole: role,
  targetType: 'audit_trail', targetId: rows.length === 1 ? String(rows[0].id) : null,
  beforeValue: JSON.parse(JSON.stringify(rows.length === 1 ? deletedRowCopy(rows[0]) : { recordCount: rows.length, records: rows.map(deletedRowCopy) })),
  reason: 'test data',
}, `del-${position}`);

const verify = (row: RawAuditRow, others: RawAuditRow[]) =>
  verifyRowWithRecords(rawRowToChecksumRecord(row), String(row.id), row.chain_position, buildAuditChangeIndex(others));

describe('an edited row', () => {
  const [r1] = chain(1);
  const e1 = editRecord(3, r1, { userName: 'Operator One' }, { userName: 'Operator Two' });
  const once = rewritten(r1, { userName: 'Operator Two' });

  it('fails as it is and verifies once the recorded edit is undone', () => {
    expect(verifyAuditChecksum(rawRowToChecksumRecord(once))).toBe(false);
    expect(verify(once, [e1])).toMatchObject({ valid: true, editsUndone: 1, editRecordIds: ['edit-3'] });
  });

  it('undoes several edits newest first, each only for the fields it wrote', () => {
    const e2 = editRecord(5, r1, { reason: null, timestamp: TS }, { reason: 'typo fixed', timestamp: '2026-01-02T00:00:00.000Z' });
    const twice = rewritten(once, { reason: 'typo fixed', timestamp: '2026-01-02T00:00:00.000Z' });
    expect(verify(twice, [e2, e1])).toMatchObject({ valid: true, editsUndone: 2, editRecordIds: ['edit-5', 'edit-3'] });
    // A Date in the column and an ISO string in the record are the same time.
    expect(verify({ ...twice, timestamp: new Date('2026-01-02T00:00:00.000Z') }, [e1, e2]).valid).toBe(true);
  });

  it('forged twin: the same change with no record fails', () => {
    expect(verify(once, []).valid).toBe(false);
  });

  it('forged twin: a field the edit did not write, changed in the database, fails', () => {
    expect(verify({ ...once, target_id: 'forged' }, [e1]).valid).toBe(false);
  });

  it('forged twin: a field the edit wrote, changed again in the database, fails and is named', () => {
    const v = verify(rewritten(r1, { userName: 'Mallory' }), [e1]);
    expect(v).toMatchObject({ valid: false, editsUndone: 0, mismatchedFields: ['userName'] });
  });

  it('a record that does not say what a written field held is no evidence', () => {
    const noBefore = editRecord(3, r1, {}, { userName: 'Operator Two' });
    expect(verify(once, [noBefore])).toMatchObject({ valid: false, mismatchedFields: ['userName'] });
  });

  it('only a record AFTER the row counts (a record cannot predate what it edits)', () => {
    const early = { ...e1, chain_position: '1' };
    const late = mk(9, null, {}, 'row-9');
    const lateEdited = rewritten(late, { userName: 'X' });
    expect(verify(lateEdited, [editRecord(3, late, { userName: 'Operator One' }, { userName: 'X' })]).valid).toBe(false);
    expect(verify(once, [early]).valid).toBe(false);
  });
});

describe('which records may vouch', () => {
  const [r1] = chain(1);
  const once = rewritten(r1, { userName: 'Operator Two' });
  const good = editRecord(3, r1, { userName: 'Operator One' }, { userName: 'Operator Two' });

  it('only a Super Admin (or the system purge) - "dont consider superadmin to part 11"', () => {
    expect(verify(once, [editRecord(3, r1, { userName: 'Operator One' }, { userName: 'Operator Two' }, 'ADMIN')]).valid).toBe(false);
    expect(verify(once, [editRecord(3, r1, { userName: 'Operator One' }, { userName: 'Operator Two' }, 'SYSTEM')]).valid).toBe(true);
  });

  it('never a record outside the chain, a redacted record, or one whose own checksum does not cover every column', () => {
    expect(verify(once, [{ ...good, chain_position: null }]).valid).toBe(false);
    expect(verify(once, [{ ...good, redacted_at: TS }]).valid).toBe(false);
    // Its reason rewritten in the database: the record itself no longer verifies over every column.
    expect(verify(once, [{ ...good, reason: 'rewritten' }]).valid).toBe(false);
    expect(verify(once, [good]).valid).toBe(true);
  });

  it('an edit record of a row of another table is ignored', () => {
    expect(verify(once, [{ ...editRecord(3, r1, { userName: 'Operator One' }, { userName: 'Operator Two' }), target_type: 'user' }]).valid).toBe(false);
  });
});

describe('a redacted row', () => {
  const [r1] = chain(1);
  const REDACTED_AT = new Date('2026-12-16T09:00:00.000Z');
  const redactionRecord = (position: number, of: RawAuditRow) => mk(position, 'x', {
    action: 'AUDIT_RECORD_REDACTED', userId: 'sa', userName: 'sa', userRole: 'SUPER_ADMIN', targetType: 'audit_trail', targetId: String(of.id),
    beforeValue: JSON.parse(JSON.stringify(redactionSnapshot(of, { redactedAt: REDACTED_AT, redactedBy: 'sa-uuid', redactionReason: 'privacy' }))),
    reason: 'privacy',
  }, `red-${position}`);
  const redact = (row: RawAuditRow): RawAuditRow => ({
    ...row, before_value: null, after_value: null, redacted_at: REDACTED_AT, redacted_by: 'sa-uuid', redaction_reason: 'privacy',
  });

  it('edited, then redacted: checked against the redaction record (which holds the edited row)', () => {
    const edited = rewritten(r1, { userName: 'Operator Two' });
    const e = editRecord(3, r1, { userName: 'Operator One' }, { userName: 'Operator Two' });
    const v = verify(redact(edited), [e, redactionRecord(4, edited)]);
    expect(v).toMatchObject({ valid: true, editsUndone: 0, redactionVerdict: 'VERIFIED' });
  });

  it('redacted, then edited: the edits after the redaction are undone first', () => {
    const red = redactionRecord(3, r1);
    const e = editRecord(5, r1, { userName: 'Operator One' }, { userName: 'Operator Two' });
    const now = rewritten(redact(r1), { userName: 'Operator Two' });
    expect(verify(now, [red, e])).toMatchObject({ valid: true, editsUndone: 1, redactionVerdict: 'VERIFIED' });
    // The same change with no record of the edit: the row no longer matches its redaction record.
    expect(verify(now, [red])).toMatchObject({ valid: false, redactionVerdict: 'MISMATCH' });
  });
});

describe('a deleted gap', () => {
  const rows = chain(5);
  const at = (p: number) => rows[p - 1];
  const gap = (first: number, last: number) => ({
    first: BigInt(first), last: BigInt(last),
    previousChecksum: first === 1 ? null : String(at(first - 1).checksum),
    nextPreviousChecksum: String(at(last + 1).previous_checksum),
  });

  it('is filled from the whole copy the deletion record keeps', () => {
    const del = deletionRecord(6, String(at(5).checksum), [at(2)]);
    const filled = fillDeletedGap(buildAuditChangeIndex([del]), gap(2, 2));
    expect(filled?.map((f) => f.row.id)).toEqual(['row-2']);
    expect(describeFilledGap(2n, 2n, filled!)).toBe(
      'Position 2 was permanently deleted with a record: the deletion record del-6 keeps the row whole, and it verifies and fits the chain exactly where it was.');
  });

  it('a bulk deletion fills several positions, the start of the chain included', () => {
    const del = deletionRecord(6, null, [at(1), at(2), at(3)]);
    const index = buildAuditChangeIndex([del]);
    expect(fillDeletedGap(index, gap(2, 3))?.map((f) => f.row.id)).toEqual(['row-2', 'row-3']);
    expect(fillDeletedGap(index, gap(1, 3))?.map((f) => f.row.id)).toEqual(['row-1', 'row-2', 'row-3']);
    expect(describeFilledGap(1n, 3n, fillDeletedGap(index, gap(1, 3))!)).toMatch(/^Positions 1-3 were permanently deleted with a record: .* all 3 rows whole, and they verify/);
  });

  it('forged twins: no record, a copy that was changed, a copy that does not fit, a record by another role', () => {
    expect(fillDeletedGap(buildAuditChangeIndex([]), gap(2, 2))).toBeNull();
    const changedCopy = deletionRecord(6, null, [{ ...at(2), user_id: 'mallory' }]);
    expect(fillDeletedGap(buildAuditChangeIndex([changedCopy]), gap(2, 2))).toBeNull();
    // Row 3's copy in position 2's place: it does not link to row 1.
    const wrongRow = deletionRecord(6, null, [{ ...at(3), chain_position: '2' }]);
    expect(fillDeletedGap(buildAuditChangeIndex([wrongRow]), gap(2, 2))).toBeNull();
    // Only one of two missing positions recorded.
    expect(fillDeletedGap(buildAuditChangeIndex([deletionRecord(6, null, [at(2)])]), gap(2, 3))).toBeNull();
    expect(fillDeletedGap(buildAuditChangeIndex([deletionRecord(6, null, [at(2)], 'ADMIN')]), gap(2, 2))).toBeNull();
  });

  it('an older, partial copy (before DB-04) is no evidence; a copy at or after its record is ignored', () => {
    const partial = mk(6, null, {
      action: 'AUDIT_RECORDS_BULK_DELETED', userRole: 'SUPER_ADMIN', targetType: 'audit_trail',
      beforeValue: { recordCount: 1, records: [{ id: 'row-2', action: 'FILTER_RETIRED', timestamp: TS, userId: 'u1', targetType: 'filter', targetId: 't-2' }] },
    }, 'del-6');
    expect(fillDeletedGap(buildAuditChangeIndex([partial]), gap(2, 2))).toBeNull();
    expect(deletedCopyToRawRow({ id: 'x', checksum: 'c', chainPosition: '2' })).toBeNull();
    const backwards = { ...deletionRecord(6, null, [at(2)]), chain_position: '2' };
    expect(fillDeletedGap(buildAuditChangeIndex([backwards]), gap(2, 2))).toBeNull();
  });

  it('a deleted row that had been edited verifies through its own edit record', () => {
    const edited = rewritten(at(2), { userName: 'Operator Two' });
    const e = editRecord(6, at(2), { userName: 'Operator One' }, { userName: 'Operator Two' });
    const del = deletionRecord(7, null, [edited]);
    expect(fillDeletedGap(buildAuditChangeIndex([e, del]), gap(2, 2))).not.toBeNull();
    expect(fillDeletedGap(buildAuditChangeIndex([del]), gap(2, 2))).toBeNull();
  });

  it('a deleted EDIT record still vouches for its edit, through the copy the deletion record keeps', () => {
    const edited = rewritten(at(1), { userName: 'Operator Two' });
    const e = editRecord(6, at(1), { userName: 'Operator One' }, { userName: 'Operator Two' });
    expect(verify(edited, [deletionRecord(8, null, [e])]).valid).toBe(true);
  });

  it('the copy round-trips to the row it was taken from', () => {
    const back = deletedCopyToRawRow(JSON.parse(JSON.stringify(deletedRowCopy(at(2)))))!;
    expect(verifyAuditChecksum(rawRowToChecksumRecord(back))).toBe(true);
    expect(back).toMatchObject({ id: 'row-2', chain_position: '2', checksum: at(2).checksum, previous_checksum: at(2).previous_checksum });
  });
});

describe('the backup check (verifyBackupAuditChain) - the same rules', () => {
  it('a Super Admin edit and delete with records: no problem, each counted as a note', async () => {
    const rows = chain(4);
    const edited = rewritten(rows[0], { userName: 'Operator Two' });
    // The records are chained after the rows, as auditLog writes them.
    const e = editRecord(5, rows[0], { userName: 'Operator One' }, { userName: 'Operator Two' }, 'SUPER_ADMIN', String(rows[3].checksum));
    const del = deletionRecord(6, String(e.checksum), [rows[2]]);
    const report = await verifyBackupAuditChain([edited, rows[1], rows[3], e, del]);
    expect(report).toMatchObject({ checksumFailures: 0, linkFailures: 0, editedWithRecord: 1, deletedWithRecord: 1, unchainedRows: 0 });
    expect(chainReportProblemCount(report)).toBe(0);
  });

  it('the forged twins are problems: an edit with no record, a deletion with no record', async () => {
    const rows = chain(4);
    const noEditRecord = await verifyBackupAuditChain([rewritten(rows[0], { userName: 'Operator Two' }), ...rows.slice(1)]);
    expect(noEditRecord.checksumFailures).toBe(1);
    const noDeleteRecord = await verifyBackupAuditChain([rows[0], rows[1], rows[3]]);
    expect(noDeleteRecord.linkFailures).toBeGreaterThan(0);
    expect(chainReportProblemCount(noDeleteRecord)).toBeGreaterThan(0);
  });

  it('a row with no chain position counts (it was informational)', async () => {
    const rows = chain(2);
    const report = await verifyBackupAuditChain([...rows, mk(null, null, {}, 'loose')]);
    expect(report.unchainedRows).toBe(1);
    expect(chainReportProblemCount(report)).toBe(1);
    expect(report.samples?.some((s) => s.kind === 'unchained' && s.id === 'loose')).toBe(true);
  });
});

describe('assertAuditRowUnchanged (the edit routes, under the lock)', () => {
  const row = chain(1)[0];
  const read = { ...rawRowToChecksumRecord(row), timestamp: new Date(TS), redactedAt: null } as never;
  const tx = (locked: RawAuditRow | undefined) => ({ $queryRaw: vi.fn(async () => (locked ? [locked] : [])) }) as never;

  it('passes when the row is still what the route read', async () => {
    await expect(assertAuditRowUnchanged(tx(row), 'row-1', read)).resolves.toBeUndefined();
  });

  it('409 CONCURRENT_CHANGE when a field changed, the row was redacted, or it is gone', async () => {
    for (const locked of [{ ...row, reason: 'someone else' }, { ...row, redacted_at: TS }, undefined]) {
      await expect(assertAuditRowUnchanged(tx(locked), 'row-1', read)).rejects.toMatchObject({ statusCode: 409, code: 'CONCURRENT_CHANGE' });
    }
  });
});
