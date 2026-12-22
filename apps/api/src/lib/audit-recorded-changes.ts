/**
 * WAPT-10 (operator 2026-12-16, DECISIONS #87): a Super Admin's recorded change to the audit trail is verified
 * against its own record, not reported as a broken chain.
 *
 * Operator: "dont consider superadmin to part 11". Editing an audit record (Audit Trail Edit, the Filter Data
 * Management replacement / retirement / RFID Track Record edits) rewrites the row in place and keeps its old
 * checksum, and a permanent delete leaves a hole: both used to read as tampering in Verify Chain and in the backup
 * check, by design. They are still recorded, chained, in the same transaction:
 *   - an edit by an AUDIT_RECORD_UPDATED row: `afterValue` = the fields it wrote, `beforeValue` = their old values;
 *   - a delete by AUDIT_RECORD_DELETED / AUDIT_RECORDS_BULK_DELETED holding a whole copy of each row (DB-04,
 *     `deletedRowCopy`, `copyVersion: 2`).
 * This module turns those records into evidence:
 *   - an edited row is put back the way it was - newest edit first, ONLY the fields that edit wrote, and only after
 *     checking the row still holds what the edit wrote - and the original must verify against the row's own stored
 *     checksum. A field changed outside the application (no record) still fails: it is either not undone (the
 *     checksum then fails) or it no longer holds what the edit wrote (the check before the undo fails);
 *   - a deleted position is filled from the copies, which must verify and must link into the chain exactly where
 *     the rows were, the row after the gap included.
 * A change record is trusted only when it is in the chain (a chain position), unredacted, and its own checksum covers
 * every column (EXPANDED; keyed v3 on an install). An edit or deletion record must also have been written by the Super
 * Admin - the operator's exemption is the Super Admin's - or by the system for the one-time purge the operator decided
 * (DECISIONS #48). Another role's deletion record (AUDIT_DELETE could be granted until 2026-12-22, WAPT-47) still
 * reads as broken. A
 * deletion record also vouches for the change records it deleted, through their copies. Redaction evidence stays in `audit-redaction.ts`; this index carries it too, so one read of
 * the change records serves every check.
 *
 * Limit, unchanged: on an UNKEYED chain anyone with database access can recompute every checksum, these records
 * included. The protection is the keyed chain (AUDIT_CHAIN_KEY), which every install has.
 */
import { prisma } from './prisma.js';
import { checksumCoverage, verifyRedactedRow, type AuditChecksumRecord, type RedactionVerdict } from './hash-chain.js';
import {
  AUDIT_META_ACTIONS, buildRedactionIndex, evidenceFor, rawRowToChecksumRecord, toChainPosition,
  type IndexedEvidence, type RawAuditRow, type RedactionIndex,
} from './audit-redaction.js';
import { ConflictError } from './errors.js';
import type { AuditTx } from './audit.js';

const EDIT_RECORD_ACTION = 'AUDIT_RECORD_UPDATED';
const DELETE_RECORD_ACTION = 'AUDIT_RECORD_DELETED';
const BULK_DELETE_RECORD_ACTION = 'AUDIT_RECORDS_BULK_DELETED';

/** Every column an edit may change: the keys an edit record's before / after values are read by. Others are ignored. */
export const EDITABLE_AUDIT_FIELDS = [
  'timestamp', 'userId', 'userName', 'userRole', 'action', 'targetType', 'targetId',
  'beforeValue', 'afterValue', 'reason', 'signatureMeaning',
] as const;
type EditableField = (typeof EDITABLE_AUDIT_FIELDS)[number];
const EDITABLE = new Set<string>(EDITABLE_AUDIT_FIELDS);

/** Whose recorded edits and deletions are accepted (operator 2026-12-16: "dont consider superadmin to part 11"). */
export const RECORDED_CHANGE_ROLES: ReadonlySet<string> = new Set(['SUPER_ADMIN', 'SYSTEM']);

const isMetaAction = (action: unknown) => typeof action === 'string' && (AUDIT_META_ACTIONS as readonly string[]).includes(action);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** One recorded edit of one row. */
export interface RecordedEdit { recordId: string; position: bigint; before: Record<string, unknown>; after: Record<string, unknown> }
/** One deleted row, as its deletion record keeps it (snake_case, the shape of a database / backup row). */
export interface DeletedRowEntry { recordId: string; recordPosition: bigint; row: RawAuditRow }

export interface AuditChangeIndex {
  redactions: RedactionIndex;
  /** Recorded edits, by the id of the row edited. */
  edits: Map<string, RecordedEdit[]>;
  /** Deleted rows, by their chain position (text). */
  deletedByPosition: Map<string, DeletedRowEntry[]>;
}

/** A change record that may vouch for anything: in the chain, unredacted, its own checksum covering every column. */
function trustedChangeRecord(row: RawAuditRow): boolean {
  return toChainPosition(row.chain_position) != null && row.redacted_at == null
    && checksumCoverage(rawRowToChecksumRecord(row)) === 'EXPANDED';
}

/** A deletion record's whole-row copy (`deletedRowCopy`, copyVersion 2) as a raw row; null for an older, partial copy. */
export function deletedCopyToRawRow(copy: unknown): RawAuditRow | null {
  if (!isObject(copy) || copy.copyVersion !== 2 || typeof copy.id !== 'string' || typeof copy.checksum !== 'string') return null;
  if (toChainPosition(copy.chainPosition) == null) return null;
  return {
    id: copy.id,
    chain_position: copy.chainPosition,
    timestamp: copy.timestamp,
    user_id: copy.userId ?? null,
    user_name: copy.userName ?? null,
    user_role: copy.userRole ?? null,
    action: copy.action,
    target_type: copy.targetType ?? null,
    target_id: copy.targetId ?? null,
    before_value: copy.beforeValue ?? null,
    after_value: copy.afterValue ?? null,
    reason: copy.reason ?? null,
    ip_address: copy.ipAddress ?? null,
    user_agent: copy.userAgent ?? null,
    session_id: copy.sessionId ?? null,
    signature_meaning: copy.signatureMeaning ?? null,
    signature_audit_id: copy.signatureAuditId ?? null,
    checksum: copy.checksum,
    previous_checksum: copy.previousChecksum ?? null,
    checksum_version: copy.checksumVersion ?? null,
    redacted_at: copy.redactedAt ?? null,
    redacted_by: copy.redactedBy ?? null,
    redaction_reason: copy.redactionReason ?? null,
  };
}

/**
 * Index every change record among `rows` (a whole table, a backup's rows, or only the change records: rows of any
 * other action are ignored). The copies a trusted deletion record keeps are indexed by position, and a copy that is
 * itself a change record (a deleted edit or deletion record) is indexed as one.
 */
export function buildAuditChangeIndex(rows: Iterable<RawAuditRow>): AuditChangeIndex {
  const changeRows: RawAuditRow[] = [];
  const edits = new Map<string, RecordedEdit[]>();
  const deletedByPosition = new Map<string, DeletedRowEntry[]>();
  const queue: RawAuditRow[] = [];
  for (const r of rows) if (isMetaAction(r.action)) queue.push(r);
  const seen = new Set<string>();
  while (queue.length > 0) {
    const r = queue.pop()!;
    const key = `${String(r.id)}|${String(r.chain_position)}|${String(r.checksum)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    changeRows.push(r);
    if (!trustedChangeRecord(r) || !RECORDED_CHANGE_ROLES.has(String(r.user_role))) continue;
    const position = toChainPosition(r.chain_position)!;
    const before = r.before_value;
    if (r.action === EDIT_RECORD_ACTION) {
      if (r.target_type !== 'audit_trail' || typeof r.target_id !== 'string' || !isObject(before) || !isObject(r.after_value)) continue;
      const list = edits.get(r.target_id) ?? [];
      list.push({ recordId: String(r.id), position, before, after: r.after_value });
      edits.set(r.target_id, list);
    } else if (r.action === DELETE_RECORD_ACTION || r.action === BULK_DELETE_RECORD_ACTION) {
      const copies = r.action === DELETE_RECORD_ACTION ? [before] : (isObject(before) && Array.isArray(before.records) ? before.records : []);
      for (const copy of copies) {
        const row = deletedCopyToRawRow(copy);
        if (!row) continue;
        const deletedAt = toChainPosition(row.chain_position)!;
        if (deletedAt >= position) continue; // a record cannot predate what it deletes
        const list = deletedByPosition.get(String(deletedAt)) ?? [];
        list.push({ recordId: String(r.id), recordPosition: position, row });
        deletedByPosition.set(String(deletedAt), list);
        if (isMetaAction(row.action)) queue.push(row);
      }
    }
  }
  return { redactions: buildRedactionIndex(changeRows), edits, deletedByPosition };
}

/** The five change-record actions, in the order the two reads below pass them (as parameters, like the walk's reads). */
const [A1, A2, A3, A4, A5] = AUDIT_META_ACTIONS;

/** Every change record in the table, indexed. Read WITHOUT the audit visibility scope: only verdicts leave here. */
export async function loadAuditChangeIndex(): Promise<AuditChangeIndex> {
  const rows = await prisma.$queryRaw<RawAuditRow[]>`
    SELECT id, chain_position, timestamp, user_id, user_name, user_role, action,
           target_type, target_id, before_value, after_value, reason,
           ip_address, user_agent, session_id, signature_meaning, signature_audit_id,
           checksum, previous_checksum, redacted_at, redacted_by, redaction_reason, checksum_version
    FROM audit_trail
    WHERE action IN (${A1}, ${A2}, ${A3}, ${A4}, ${A5})
  `;
  return buildAuditChangeIndex(rows);
}

/**
 * The position of the newest change record, to tell whether an index is still complete. ONE index probe per action
 * (`audit_trail_action_chain_position_idx`): `max(chain_position) ... WHERE action IN (...)` made PostgreSQL walk the
 * chain_position index backwards and test every row's action, the whole trail when there are few change records:
 * over 30 s at 7.4 M rows, past the API's statement limit, so Verify Chain / the backup check failed on a one-year
 * site (found 2026-12-17; this form: 16 ms there).
 */
export async function newestChangeRecordPosition(): Promise<bigint | null> {
  const [{ m }] = await prisma.$queryRaw<Array<{ m: bigint | null }>>`
    SELECT max(m) AS m FROM (
      SELECT (SELECT max(chain_position) FROM audit_trail WHERE action = ${A1}) AS m
      UNION ALL SELECT (SELECT max(chain_position) FROM audit_trail WHERE action = ${A2})
      UNION ALL SELECT (SELECT max(chain_position) FROM audit_trail WHERE action = ${A3})
      UNION ALL SELECT (SELECT max(chain_position) FROM audit_trail WHERE action = ${A4})
      UNION ALL SELECT (SELECT max(chain_position) FROM audit_trail WHERE action = ${A5})
    ) q
  `;
  return m == null ? null : BigInt(m);
}

// --- comparing a column with a recorded value -------------------------------------------------------------------

function stable(v: unknown): string {
  if (v === undefined || v === null) return 'null';
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

function sameRecordedValue(field: EditableField, a: unknown, b: unknown): boolean {
  if (field === 'timestamp') {
    const t = (v: unknown) => {
      if (v == null) return null;
      const d = v instanceof Date ? v : new Date(String(v));
      return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
    };
    return t(a) === t(b);
  }
  return stable(a) === stable(b);
}

// --- one row --------------------------------------------------------------------------------------------------------

export interface UndoneEdits {
  /** The row as it was before the recorded edits that came after it (and after its redaction, when it has one). */
  state: AuditChecksumRecord;
  /** How many recorded edits were undone. */
  editsUndone: number;
  /** The ids of those edit records, newest first. */
  editRecordIds: string[];
  /** The row does not hold what a recorded edit wrote (changed outside the application): nothing vouches for it. */
  mismatch?: { recordId: string; fields: string[] };
  /** The redaction record the state is checked against, when the row is redacted. */
  redaction: IndexedEvidence | null;
}

/**
 * Undo the recorded edits of one row, newest first. Each edit is undone only for the fields it wrote, and only when
 * the row still holds exactly what it wrote. A redacted row is put back to the moment of its redaction (the edits
 * after it); the redaction record, which holds every column then, vouches for the rest.
 */
export function undoRecordedEdits(
  record: AuditChecksumRecord, rowId: string, rowPosition: unknown, index: AuditChangeIndex | null,
): UndoneEdits {
  const redaction = record.redactedAt != null && index ? evidenceFor(index.redactions, rowId, rowPosition) : null;
  const position = toChainPosition(rowPosition);
  const base = { state: record, editsUndone: 0, editRecordIds: [] as string[], redaction };
  if (!index || position == null) return base;
  const floor = redaction?.metaPosition ?? position;
  const edits = (index.edits.get(rowId) ?? []).filter((e) => e.position > floor).sort((a, b) => (a.position < b.position ? 1 : -1));
  if (edits.length === 0) return base;
  const state: Record<string, unknown> = { ...record };
  for (const edit of edits) {
    const written = Object.keys(edit.after).filter((k): k is EditableField => EDITABLE.has(k));
    const unrecorded = written.filter((k) => !hasOwn(edit.before, k));
    if (unrecorded.length > 0) return { ...base, mismatch: { recordId: edit.recordId, fields: unrecorded } };
    const differs = written.filter((k) => !sameRecordedValue(k, state[k], edit.after[k]));
    if (differs.length > 0) return { ...base, mismatch: { recordId: edit.recordId, fields: differs } };
    for (const k of written) state[k] = edit.before[k];
  }
  return { state: state as unknown as AuditChecksumRecord, editsUndone: edits.length, editRecordIds: edits.map((e) => e.recordId), redaction };
}

export interface RowWithRecordsVerdict {
  valid: boolean;
  editsUndone: number;
  editRecordIds: string[];
  /** For a redacted row: the verdict of its (put back) state against its redaction record. */
  redactionVerdict?: RedactionVerdict;
  mismatchedFields?: string[];
  /** The state the verdict is about (the row itself when no edit was undone). */
  state: AuditChecksumRecord;
}

/** Whether a row verifies once its recorded edits are undone - against its checksum, or its redaction record. */
export function verifyRowWithRecords(
  record: AuditChecksumRecord, rowId: string, rowPosition: unknown, index: AuditChangeIndex | null,
): RowWithRecordsVerdict {
  const undone = undoRecordedEdits(record, rowId, rowPosition, index);
  if (undone.mismatch) {
    return { valid: false, editsUndone: 0, editRecordIds: [], mismatchedFields: undone.mismatch.fields, state: record };
  }
  const { state } = undone;
  if (state.redactedAt != null) {
    const { verdict, mismatchedFields } = verifyRedactedRow(state, undone.redaction);
    return { valid: verdict === 'VERIFIED' || verdict === 'PARTIAL', editsUndone: undone.editsUndone, editRecordIds: undone.editRecordIds, redactionVerdict: verdict, mismatchedFields, state };
  }
  return { valid: checksumCoverage(state) !== null, editsUndone: undone.editsUndone, editRecordIds: undone.editRecordIds, state };
}

// --- a deleted gap ----------------------------------------------------------------------------------------------------

/**
 * The deleted rows that fill positions `first`..`last` (inclusive): each one verifies (its own recorded edits and
 * redaction included) and links to the one before it - the first to `previousChecksum`, unless that is null (the
 * start of the chain, where nothing precedes it) - and the row after the gap links to the last. Null when any
 * position has no copy that fits.
 */
export function fillDeletedGap(index: AuditChangeIndex | null, gap: {
  first: bigint; last: bigint; previousChecksum: string | null; nextPreviousChecksum: string | null;
}): DeletedRowEntry[] | null {
  if (!index || gap.first > gap.last || gap.nextPreviousChecksum == null) return null;
  const filled: DeletedRowEntry[] = [];
  let prev = gap.previousChecksum;
  for (let p = gap.first; p <= gap.last; p++) {
    const fits = (index.deletedByPosition.get(String(p)) ?? []).find((c) =>
      (prev == null || c.row.previous_checksum === prev)
      && verifyRowWithRecords(rawRowToChecksumRecord(c.row), String(c.row.id), c.row.chain_position, index).valid);
    if (!fits) return null;
    filled.push(fits);
    prev = String(fits.row.checksum);
  }
  return prev === gap.nextPreviousChecksum ? filled : null;
}

/** Plain words for a filled gap, for Verify Chain's note. */
export function describeFilledGap(first: bigint, last: bigint, filled: DeletedRowEntry[]): string {
  const where = first === last ? `Position ${first}` : `Positions ${first}-${last}`;
  const records = [...new Set(filled.map((f) => f.recordId))];
  return `${where} ${first === last ? 'was' : 'were'} permanently deleted with a record: the deletion record${records.length > 1 ? 's' : ''} `
    + `${records.join(', ')} keep${records.length > 1 ? '' : 's'} ${filled.length === 1 ? 'the row' : `all ${filled.length} rows`} whole, `
    + `and ${filled.length === 1 ? 'it verifies and fits' : 'they verify and fit'} the chain exactly where ${filled.length === 1 ? 'it was' : 'they were'}.`;
}

// --- the edit routes ---------------------------------------------------------------------------------------------------

/**
 * Inside an audit-record edit's transaction, after `lockAuditChain(tx)`: the row, LOCKED, must still be what the
 * route read before the transaction - its record of the old values is built from that read. Two edits of one row
 * close together would otherwise record stale "before" values (and the second would write over the first from a
 * stale base). 409 CONCURRENT_CHANGE, nothing written.
 */
export async function assertAuditRowUnchanged(
  tx: Pick<AuditTx, '$queryRaw'>,
  id: string,
  readBefore: { timestamp: Date; userId: string | null; userName: string | null; userRole: string | null; action: string;
    targetType: string | null; targetId: string | null; beforeValue: unknown; afterValue: unknown; reason: string | null;
    signatureMeaning: string | null; redactedAt: Date | null },
): Promise<void> {
  const [locked] = await tx.$queryRaw<RawAuditRow[]>`SELECT * FROM audit_trail WHERE id = ${id}::uuid FOR UPDATE`;
  const now = locked ? rawRowToChecksumRecord(locked) : null;
  const same = now != null
    && EDITABLE_AUDIT_FIELDS.every((k) => sameRecordedValue(k, (now as unknown as Record<string, unknown>)[k], (readBefore as Record<string, unknown>)[k]))
    && (now.redactedAt == null) === (readBefore.redactedAt == null);
  if (!same) throw new ConflictError('This audit record was changed while the edit was being saved - reload and try again.', 'CONCURRENT_CHANGE');
}
