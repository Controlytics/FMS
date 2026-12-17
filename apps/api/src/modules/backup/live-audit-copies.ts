/**
 * WAPT-14 (operator 2026-12-16, "b"; DECISIONS #88): a restore never undoes a redaction or a Super Admin's recorded
 * edit of an audit record.
 *
 * A backup holds every audit record as it was when the backup was taken. Restoring it put the BACKUP's copy of a
 * record back over the server's, so a record redacted after the backup got its text back, and a record the Super
 * Admin edited after the backup lost the edit while the record of that edit stayed: Verify Chain then reported the
 * row as changed outside the application (WAPT-10, DECISIONS #87). Now the server's copy of such a record is kept.
 *
 * The server's copy wins only when ALL of these hold (anything else restores the backup's copy, as before):
 *   - it is the same chained row: same id, same chain position and same checksum as the backup's copy (a redaction
 *     and an edit keep the checksum; a row of another history is never swapped);
 *   - it verifies with the server's change records (`verifyRowWithRecords`, WAPT-10's rule: undo the recorded edits,
 *     check a redacted row against its redaction record) - a row changed directly in the database does not, and the
 *     restore still puts the backup's copy back over it;
 *   - at least one of the records that vouch for it (its redaction record, an edit record it was undone through) is
 *     NOT in the backup: the change happened after the backup was taken. A change the backup already holds is in the
 *     backup's copy too.
 * Who may make such a change is WAPT-10's rule: an edit record vouches only when the Super Admin (or the system)
 * wrote it, in the chain, unredacted, its checksum covering every column.
 *
 * Both restores use it, regardless of "Restore anyway": JSON / BAK (`restoreFromBackup`) decide before the trail is
 * emptied and park the server's copy instead of loading the backup's; a pg_dump restore decides after the load and
 * puts the parked copy back (`putBackLiveAuditCopies`), and its "no record comes back changed" check (INJ-06) no
 * longer counts these rows, since nothing changes them.
 *
 * Deliberately NOT covered: a record the Super Admin deleted after the backup comes back with the restore (its
 * deletion record, with the whole copy, comes back too, and the chain verifies). Asked separately.
 */
import { buildAuditChangeIndex, verifyRowWithRecords, type AuditChangeIndex } from '../../lib/audit-recorded-changes.js';
import {
  AUDIT_META_ACTIONS, evidenceFor, rawRowToChecksumRecord, toChainPosition, type RawAuditRow,
} from '../../lib/audit-redaction.js';

/** One audit record whose server copy is kept. */
export interface KeptLiveCopy {
  id: string;
  position: string;
  /** The change records, newer than the backup, that vouch for the server's copy. */
  recordIds: string[];
}

/** Something that runs a raw query: the Prisma client or a transaction. */
interface RawQueryRunner {
  $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T>;
}

/** The edit record action: its target is the row it edited. */
const EDIT_RECORD_ACTION = 'AUDIT_RECORD_UPDATED';

/**
 * The change records that vouch for one row as the server holds it: the recorded edits that verifying it undid and,
 * for a redacted row, its redaction record. Null when the row does not verify with them, or nothing changed it.
 */
export function liveCopyRecords(live: RawAuditRow, liveIndex: AuditChangeIndex): string[] | null {
  const id = String(live.id);
  const verdict = verifyRowWithRecords(rawRowToChecksumRecord(live), id, live.chain_position, liveIndex);
  if (!verdict.valid) return null;
  const records = [...verdict.editRecordIds];
  if (live.redacted_at != null) {
    const evidence = evidenceFor(liveIndex.redactions, id, live.chain_position);
    if (evidence) records.push(evidence.metaRowId);
  }
  return records.length > 0 ? records : null;
}

/**
 * The rows whose server copy wins over the backup's (the rule above). `backupHolds` answers whether the backup has a
 * record with this id. Pure.
 */
export function chooseLiveAuditCopies(
  pairs: Iterable<{ live: RawAuditRow; backup: { chain_position?: unknown; checksum?: unknown } }>,
  liveIndex: AuditChangeIndex,
  backupHolds: (recordId: string) => boolean,
): KeptLiveCopy[] {
  const kept: KeptLiveCopy[] = [];
  for (const { live, backup } of pairs) {
    const position = toChainPosition(live.chain_position);
    if (position == null || toChainPosition(backup.chain_position) !== position) continue;
    if (live.checksum == null || String(live.checksum) !== String(backup.checksum)) continue;
    const records = liveCopyRecords(live, liveIndex);
    if (!records) continue;
    const newer = records.filter((r) => !backupHolds(r));
    if (newer.length === 0) continue;
    kept.push({ id: String(live.id), position: String(position), recordIds: newer });
  }
  return kept;
}

/** `"audit_trail"` or `"<schema>"."audit_trail"` for a schema name the caller made. */
function auditTableRef(schema: string | null): string {
  if (schema == null) return '"audit_trail"';
  if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) throw new Error(`Unsafe schema name: ${schema}`);
  return `"${schema}"."audit_trail"`;
}

/** The rows of `table` that a redaction or a recorded edit changed: the only ones whose copy can win. */
async function readChangedRows(db: RawQueryRunner, table: string): Promise<RawAuditRow[]> {
  return db.$queryRawUnsafe<RawAuditRow[]>(
    `SELECT * FROM ${table}
      WHERE chain_position IS NOT NULL
        AND (redacted_at IS NOT NULL
             OR id::text IN (SELECT target_id FROM ${table}
                              WHERE action = $1 AND target_type = 'audit_trail' AND target_id IS NOT NULL))`,
    EDIT_RECORD_ACTION,
  );
}

/** Every change record of `table`, indexed (WAPT-10's index, read through `db`). */
async function readChangeIndex(db: RawQueryRunner, table: string): Promise<AuditChangeIndex> {
  const rows = await db.$queryRawUnsafe<RawAuditRow[]>(
    `SELECT * FROM ${table} WHERE action IN ($1, $2, $3, $4, $5)`,
    ...AUDIT_META_ACTIONS,
  );
  return buildAuditChangeIndex(rows);
}

/**
 * JSON / BAK: the server's audit records (public.audit_trail, read BEFORE the restore empties it) whose copy wins
 * over the one in the backup file. Run inside the restore's transaction. `liveSchema` is for tests only (a scratch
 * copy of a trail); the restore reads the trail itself.
 */
export async function liveAuditCopiesToKeepFromBackup(
  db: RawQueryRunner, backupRows: RawAuditRow[] | undefined, liveSchema: string | null = null,
): Promise<KeptLiveCopy[]> {
  if (!Array.isArray(backupRows) || backupRows.length === 0) return [];
  const table = auditTableRef(liveSchema);
  const changed = await readChangedRows(db, table);
  if (changed.length === 0) return [];
  const backupById = new Map(backupRows.map((r) => [String(r.id), r] as const));
  const pairs = changed.filter((l) => backupById.has(String(l.id))).map((l) => ({ live: l, backup: backupById.get(String(l.id))! }));
  if (pairs.length === 0) return [];
  return chooseLiveAuditCopies(pairs, await readChangeIndex(db, table), (id) => backupById.has(id));
}

/**
 * pg_dump: the parked server trail's records (`<parkSchema>.audit_trail`) whose copy wins over the one the archive
 * loaded into public.audit_trail. Read-only. `archiveSchema` is for tests only (a scratch copy of a trail).
 */
export async function liveAuditCopiesToKeepFromPark(
  db: RawQueryRunner, parkSchema: string, archiveSchema = 'public',
): Promise<KeptLiveCopy[]> {
  const park = auditTableRef(parkSchema);
  const archive = auditTableRef(archiveSchema);
  const changed = await readChangedRows(db, park);
  if (changed.length === 0) return [];
  const loaded = await db.$queryRawUnsafe<Array<{ id: string; chain_position: unknown; checksum: unknown }>>(
    `SELECT id::text AS id, chain_position, checksum FROM ${archive} WHERE id = ANY($1::uuid[])`,
    changed.map((l) => String(l.id)),
  );
  const loadedById = new Map(loaded.map((r) => [String(r.id), r] as const));
  const pairs = changed.filter((l) => loadedById.has(String(l.id))).map((l) => ({ live: l, backup: loadedById.get(String(l.id))! }));
  if (pairs.length === 0) return [];
  // The vouching records are change records: the archive holds one when its trail has that id among them.
  const archiveRecords = new Set((await db.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT id::text AS id FROM ${archive} WHERE action IN ($1, $2, $3, $4, $5)`,
    ...AUDIT_META_ACTIONS,
  )).map((r) => r.id));
  return chooseLiveAuditCopies(pairs, await readChangeIndex(db, park), (id) => archiveRecords.has(id));
}

/**
 * pg_dump, inside the transaction that carries the parked rows back: put the server's copy of `ids` over the copy the
 * archive loaded (same id, position and checksum only). An UPDATE: audit_trail has no UPDATE trigger, and its
 * no-delete trigger is live again after pg_restore. Every column both tables have is copied except id and
 * chain_position. Returns how many rows were put back. Call BEFORE `preserveUnbackedAuditRows`, which empties the park
 * of every row the restored trail holds.
 */
export async function putBackLiveAuditCopies(
  tx: RawQueryRunner & { $executeRawUnsafe: (sql: string, ...values: unknown[]) => Promise<number> },
  parkSchema: string,
  ids: string[],
  archiveSchema = 'public',
): Promise<number> {
  if (ids.length === 0) return 0;
  const park = auditTableRef(parkSchema);
  const archive = auditTableRef(archiveSchema);
  const columnsOf = async (schema: string) => (await tx.$queryRawUnsafe<Array<{ column_name: string }>>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'audit_trail'`, schema,
  )).map((c) => c.column_name);
  const restored = new Set(await columnsOf(archiveSchema));
  const cols = (await columnsOf(parkSchema)).filter((c) => restored.has(c) && c !== 'id' && c !== 'chain_position');
  for (const c of cols) {
    if (!/^[a-z_][a-z0-9_]*$/.test(c)) throw new Error(`Unsafe column name: ${c}`);
  }
  if (cols.length === 0) return 0;
  return Number(await tx.$executeRawUnsafe(
    `UPDATE ${archive} a SET ${cols.map((c) => `"${c}" = k."${c}"`).join(', ')}
       FROM ${park} k
      WHERE a.id = k.id AND a.chain_position = k.chain_position AND a.checksum = k.checksum
        AND a.id = ANY($1::uuid[])`,
    ids,
  ));
}
