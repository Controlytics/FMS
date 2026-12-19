/**
 * INJ-06, the part left open on 2026-12-10 (operator "Check both", 2026-12-14; DECISIONS #69).
 *
 * A pg_dump restore loads the archive's audit_trail wholesale, and the live rows the archive lacks are carried
 * back afterwards (`preserveUnbackedAuditRows`). Nothing checked the archive's own audit history: a JSON/BAK
 * restore verifies the rows in its file first (`verifyBackupAuditChain`), a .dump did not, and an archive row
 * with the id of a live row silently REPLACED it. Two checks now run right after the load, before any live row
 * is carried back, while a refusal can still put the database back from the safety dump:
 *
 *  1. The archive's audit history verifies: the Verify Chain walk (`verifyAuditChain`) over the positions the
 *     archive holds. Anything Verify Chain counts against `intact` refuses (informational kinds do not).
 *  2. No audit record this server already has comes back changed: same id, any other column different. The
 *     position is left out: an earlier restore may have renumbered a carried-over row without changing it.
 *     This catches what a recomputed unkeyed chain hides from check 1. A record redacted, or edited by the Super
 *     Admin, after the archive was taken is not counted (WAPT-14, DECISIONS #88): the restore keeps the server's
 *     copy of it (`live-audit-copies.ts`), so nothing changes it.
 *
 * Either refuses with 400 BACKUP_AUDIT_CHAIN_INVALID and the report the Backup page already shows; "Restore
 * anyway" (`force`) skips both and is recorded on the BACKUP_RESTORED row, as for JSON/BAK.
 */
import { prisma } from '../../lib/prisma.js';
import { liftQueryTimeouts, readWithoutQueryTimeouts } from '../../lib/query-timeouts.js';
import { liveAuditCopiesToKeepFromPark } from './live-audit-copies.js';
import { verifyAuditChain, type VerifyChainResult, type ChainAnomaly } from '../../lib/audit-verify.js';
import { assertSafeIdentifier, type BackupChainReport } from './backup.repository.js';

/** Verify Chain kinds that are a broken LINK (rows inserted, deleted or moved); every other counted kind is a row that does not verify. */
const LINK_KINDS = new Set<ChainAnomaly['kind']>(['CHAIN_LINK_MISMATCH', 'CHAIN_POSITION_GAP', 'CHAIN_START_MISSING', 'CHAIN_TAIL_MISSING']);
/** Samples kept in the report, as for JSON/BAK. */
const MAX_SAMPLES = 5;

export interface ChangedAuditRecords {
  count: number;
  /** The first few, in chain order. */
  samples: Array<{ id: string; position: string | null }>;
}

/**
 * Audit records in `<keepSchema>.audit_trail` (the live trail parked before the load) that the restored
 * `public.audit_trail` holds under the same id with different content. Every column both tables have is
 * compared except `id` (the join) and `chain_position`. Read with the database time limits lifted: it joins
 * the whole trail. `keptFromServer`: ids whose server copy the restore keeps (WAPT-14), not counted.
 */
export async function findChangedAuditRecords(keepSchema: string, keptFromServer: string[] = []): Promise<ChangedAuditRecords> {
  assertSafeIdentifier(keepSchema);
  const columnsOf = async (schema: string) => (await prisma.$queryRawUnsafe<Array<{ column_name: string }>>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'audit_trail'`, schema,
  )).map((c) => c.column_name);
  const restored = new Set(await columnsOf('public'));
  const cols = (await columnsOf(keepSchema)).filter((c) => restored.has(c) && c !== 'id' && c !== 'chain_position').sort();
  if (!restored.has('id') || cols.length === 0) return { count: 0, samples: [] };
  for (const c of cols) assertSafeIdentifier(c);
  const tuple = (alias: string) => `(${cols.map((c) => `${alias}."${c}"`).join(', ')})`;
  const rows = await readWithoutQueryTimeouts(prisma.$queryRawUnsafe<Array<{ n: bigint | number; id: string; position: bigint | number | null }>>(
    `SELECT count(*) OVER () AS n, a.id::text AS id, a.chain_position AS position
       FROM "${keepSchema}"."audit_trail" k
       JOIN public.audit_trail a ON a.id = k.id
      WHERE ${tuple('k')} IS DISTINCT FROM ${tuple('a')}
        AND NOT (a.id = ANY($1::uuid[]))
      ORDER BY a.chain_position ASC NULLS FIRST, a.id ASC
      LIMIT ${MAX_SAMPLES}`,
    keptFromServer,
  ));
  return {
    count: rows.length === 0 ? 0 : Number(rows[0].n),
    samples: rows.map((r) => ({ id: r.id, position: r.position == null ? null : String(r.position) })),
  };
}

/** The Backup page's report (the JSON/BAK shape) from a Verify Chain walk and the changed records. Pure. */
export function dumpAuditReport(walk: VerifyChainResult, changed: ChangedAuditRecords): BackupChainReport {
  // Rows with no chain position are counted on their own (`unchainedRows`, WAPT-10), not as checksum failures.
  // A broken signature link (WAPT-45) is counted on its own too: the row's checksum is fine.
  const counted = walk.anomalies.filter((a) => !a.informational && a.kind !== 'UNCHAINED_ROW' && a.kind !== 'SIGNATURE_LINK_INVALID');
  const linkFailures = counted.filter((a) => LINK_KINDS.has(a.kind)).length;
  const signatureLinkFailures = walk.anomalies.filter((a) => a.kind === 'SIGNATURE_LINK_INVALID').length;
  const samples: BackupChainReport['samples'] = [
    ...walk.anomalies.filter((a) => !a.informational).map((a) => ({
      index: a.position, id: a.id, position: a.position < 0 ? null : String(a.position),
      kind: a.kind === 'UNCHAINED_ROW' ? 'unchained' as const : a.kind === 'SIGNATURE_LINK_INVALID' ? 'signature' as const
        : LINK_KINDS.has(a.kind) ? 'link' as const : 'checksum' as const,
    })),
    ...changed.samples.map((s) => ({ index: s.position == null ? -1 : Number(s.position), id: s.id, position: s.position, kind: 'changed' as const })),
  ].slice(0, MAX_SAMPLES);
  return {
    totalRows: walk.totalRowsChecked,
    preChainRows: walk.preChainRows,
    chainedRows: walk.chainedRows,
    checksumFailures: counted.length - linkFailures,
    linkFailures,
    changedRecords: changed.count,
    unchainedRows: walk.unchainedRows,
    signatureLinkFailures,
    editedWithRecord: walk.recordedChanges.edited,
    deletedWithRecord: walk.recordedChanges.deleted,
    samples,
  };
}

/** True when the archive's audit history may be restored without "Restore anyway". Pure. */
export function dumpAuditHistoryOk(walk: VerifyChainResult, changed: ChangedAuditRecords): boolean {
  return walk.intact && changed.count === 0;
}

/**
 * Both checks, on the database as the archive left it (call right after pg_restore, before anything is carried
 * back). The walk stops at the archive's last position: it judges the archive's rows only, as JSON/BAK does,
 * and counts the archive's rows with no chain position (WAPT-10; an archive of only such rows walks nothing).
 */
export async function checkDumpAuditHistory(keepSchema: string): Promise<{ ok: boolean; report: BackupChainReport }> {
  // WAPT-14: the records whose server copy the restore keeps are not "changed" by it. Read with the database limits
  // lifted and Prisma's own transaction limit raised as for the restore's transaction (its default is 5 s, and the
  // park has no index: it is read whole).
  const kept = await prisma.$transaction(async (tx) => {
    await liftQueryTimeouts(tx);
    return liveAuditCopiesToKeepFromPark(tx, keepSchema);
  }, { timeout: 300_000, maxWait: 30_000 });
  const changed = await findChangedAuditRecords(keepSchema, kept.map((k) => k.id));
  const [{ m }] = await prisma.$queryRawUnsafe<Array<{ m: bigint | number | null }>>(
    'SELECT max(chain_position) AS m FROM public.audit_trail',
  );
  const walk = await verifyAuditChain({ toPosition: m == null ? 0 : Number(m), includeUnchained: true });
  return { ok: dumpAuditHistoryOk(walk, changed), report: dumpAuditReport(walk, changed) };
}
