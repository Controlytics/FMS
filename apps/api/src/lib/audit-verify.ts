/**
 * Audit chain verifier — audit 2026-05-04 fix C3.
 *
 * Walks audit_trail in chain_position order and reports any per-row checksum
 * mismatch OR chain-link mismatch. Used by the operator-facing
 * GET /api/audit/verify-chain endpoint and by tests that prove tampering is
 * detected.
 *
 * Pre-chain rows (previous_checksum NULL) are verified by per-row checksum
 * only — they predate the C3 migration and have no chain link.
 *
 * Tamper modes detected:
 *   - row N's per-row checksum doesn't match its current field values
 *     (in-place mutation)
 *   - row N's previous_checksum doesn't match row N-1's checksum (insertion
 *     between N-1 and N, or deletion of N-1)
 *   - row N+1's previous_checksum doesn't match row N's checksum after row N
 *     is mutated (forward propagation — every later row also fails)
 *
 * Tamper modes NOT detected by chain alone (require external counter):
 *   - deletion of the latest row (no successor exists to detect the gap)
 *   - removal of the entire tail. Mitigated by chain_position monotonicity:
 *     verifyChain returns the highest position seen, which an operator can
 *     compare against an out-of-band record (e.g., last known max from a
 *     daily snapshot).
 */
import { prisma } from './prisma.js';
import { verifyAuditChecksum, verifyRedactedRow, getAuditChainKeyedFrom, computeChainedChecksum, computeChecksum } from './hash-chain.js';
import { evidenceFor, rawRowToChecksumRecord } from './audit-redaction.js';
import { describeSignatureLinkProblem, judgeSignatureLink, linkSideOf, signatureLinkProblem } from './signature-link.js';
import {
  loadAuditChangeIndex, newestChangeRecordPosition, verifyRowWithRecords, fillDeletedGap, describeFilledGap,
  type AuditChangeIndex,
} from './audit-recorded-changes.js';

/**
 * 2026-09-04 investigation of the 3,308 "PER_ROW_CHECKSUM_MISMATCH" rows dated
 * 2026-05-11 .. 2026-05-29 (about half of every day's rows, every action type).
 *
 * They are NOT tampering. Until commit 9014b4c (2026-05-29) the writer hashed the
 * V1 form: top-level keys sorted, nested objects in INSERTION order. Postgres
 * JSONB re-orders object keys on storage (by length, then bytes), so a payload
 * with two or more keys comes back in a different order and the V1 hash can
 * never be rebuilt from the database. Proven on real rows: re-hashing with the
 * keys in the order the code wrote them reproduces the stored checksum byte for
 * byte. Rows with 0 or 1 keys are 0 of 2,076 affected; rows with >= 2 keys are
 * almost all affected. The V2 canonical form (sorted at every level) fixed the
 * write path, which is why nothing after the cut-over is affected.
 *
 * What the verifier does with such a row:
 *   - if the payload has few enough keys, it tries every key order and, on a
 *     match, reports LEGACY_V1_KEY_ORDER (proven, informational);
 *   - if it is too large to try every order, LEGACY_V1_KEY_ORDER_UNVERIFIABLE (the
 *     row's FIELDS cannot be verified; its chain LINK still is, so deletions and
 *     insertions around it remain detectable).
 * Neither flips `intact`, and neither is ever applied to a row written after the
 * cut-over or to a keyed (v3) row - those stay PER_ROW_CHECKSUM_MISMATCH.
 */
export const V2_WRITE_CUTOVER = new Date('2026-05-30T00:00:00Z');
const LEGACY_PERMUTATION_KEY_BUDGET = 6; // 6! = 720 hashes, cheap; 7! is not worth it

function countKeys(v: unknown): number {
  if (Array.isArray(v)) return v.reduce<number>((n, x) => n + countKeys(x), 0);
  if (v && typeof v === 'object') { const o = v as Record<string, unknown>; return Object.keys(o).length + Object.values(o).reduce<number>((n, x) => n + countKeys(x), 0); }
  return 0;
}
function hasReorderableKeys(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasReorderableKeys);
  if (v && typeof v === 'object') { const o = v as Record<string, unknown>; return Object.keys(o).length >= 2 || Object.values(o).some(hasReorderableKeys); }
  return false;
}
function* permutations<T>(xs: T[]): Generator<T[]> {
  if (xs.length <= 1) { yield xs.slice(); return; }
  for (let i = 0; i < xs.length; i++) for (const rest of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) yield [xs[i], ...rest];
}
/** Every insertion-order variant of a JSON value (objects at every level). */
function* orderings(v: unknown): Generator<unknown> {
  if (Array.isArray(v)) {
    if (v.length === 0) { yield v; return; }
    const [head, ...tail] = v;
    for (const h of orderings(head)) for (const t of orderings(tail)) yield [h, ...(t as unknown[])];
    return;
  }
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>; const keys = Object.keys(o);
    for (const perm of permutations(keys)) {
      const gens = perm.map(k => [...orderings(o[k])]);
      const idx = new Array(perm.length).fill(0);
      while (true) {
        const out: Record<string, unknown> = {};
        perm.forEach((k, i) => { out[k] = gens[i][idx[i]]; });
        yield out;
        let i = perm.length - 1;
        while (i >= 0 && ++idx[i] >= gens[i].length) { idx[i] = 0; i--; }
        if (i < 0) break;
      }
    }
    return;
  }
  yield v;
}

export type LegacyVerdict = 'PROVEN' | 'UNVERIFIABLE' | null;
/**
 * Pure classifier for a legacy (unkeyed, pre-cut-over) row that failed the
 * per-row check. Returns PROVEN when some insertion order of the payload keys
 * reproduces the stored checksum under the V1 formula, UNVERIFIABLE when the
 * row is in the affected class but too large to prove, null when the row is
 * not in the class - or every order was tried and none matched (a real edit).
 */
export function classifyLegacyKeyOrderRow(row: {
  timestamp: Date | string; checksumVersion?: number | null; checksum: string; previousChecksum?: string | null;
  userId?: string | null; action: string; targetType?: string | null; targetId?: string | null; afterValue?: unknown;
}): LegacyVerdict {
  if (row.checksumVersion != null) return null;
  const ts = row.timestamp instanceof Date ? row.timestamp : new Date(row.timestamp);
  if (!(ts < V2_WRITE_CUTOVER)) return null;
  if (!hasReorderableKeys(row.afterValue)) return null;
  if (countKeys(row.afterValue) > LEGACY_PERMUTATION_KEY_BUDGET) return 'UNVERIFIABLE';
  const iso = ts.toISOString();
  for (const av of orderings(row.afterValue)) {
    const fields: Record<string, unknown> = { timestamp: iso, userId: row.userId ?? undefined, action: row.action, targetType: row.targetType ?? undefined, targetId: row.targetId ?? undefined, afterValue: av };
    if (row.previousChecksum != null) {
      if (computeChainedChecksum(fields, row.previousChecksum) === row.checksum) return 'PROVEN';
    } else if (computeChainedChecksum(fields, null) === row.checksum || computeChecksum(fields) === row.checksum) return 'PROVEN';
  }
  // Every order was tried and none reproduces the checksum: the payload itself
  // differs from what was hashed. That IS a real mismatch - leave it as tampering.
  return null;
}

export interface ChainAnomaly {
  position: number;
  id: string;
  kind: 'PER_ROW_CHECKSUM_MISMATCH' | 'CHAIN_LINK_MISMATCH' | 'CHAIN_POSITION_GAP' | 'KEYED_ERA_DOWNGRADE'
      | 'LEGACY_V1_KEY_ORDER' | 'LEGACY_V1_KEY_ORDER_UNVERIFIABLE'
      // Redacted rows (security assessment P1, 2026-10-22) - see verifyRedactedRow:
      | 'REDACTION_UNRECORDED'            // redacted, but no redaction record names it: unverifiable, never valid
      | 'REDACTED_ROW_MISMATCH'           // a field differs from what its redaction recorded
      | 'REDACTION_RECORD_INVALID'        // its redaction record fails its own checksum
      | 'REDACTION_RECORD_UNTRUSTED'      // its record's checksum does not cover the snapshot (pre-2026-07-04)
      | 'REDACTION_PARTIALLY_VERIFIED'    // pre-2026-10-22 5-field record matched; other fields uncheckable (informational)
      | 'UNCHAINED_ROW'                   // no chain_position: outside the chain, never verified (COUNTED since WAPT-10, 2026-12-16)
      | 'CHAIN_START_MISSING'             // the keyed chain does not start at AUDIT_CHAIN_KEYED_FROM: oldest rows gone (DB-02)
      | 'CHAIN_TAIL_MISSING'              // the trail ends below audit_chain_head: newest rows gone (DB-02)
      // A Super Admin's recorded change, verified against its own record (WAPT-10, DECISIONS #87) - informational:
      | 'EDITED_WITH_RECORD'              // edited in place; the original verifies once the recorded edits are undone
      | 'DELETED_WITH_RECORD'             // deleted; the deletion record's whole copies verify and fit the gap
      // WAPT-45 (DECISIONS #105, lib/signature-link.ts) - counted:
      | 'SIGNATURE_LINK_INVALID';         // a signed row's link names no earlier REAUTH_SUCCESS of the same user / session
  /** true for the LEGACY_* kinds, REDACTION_PARTIALLY_VERIFIED, EDITED_WITH_RECORD and DELETED_WITH_RECORD: reported, but not counted against `intact`. */
  informational?: boolean;
  message: string;
  expected?: string | null;
  actual?: string | null;
}

export interface VerifyChainOptions {
  /** Verify only rows in [fromPosition, toPosition]. Default: full table. */
  fromPosition?: number;
  toPosition?: number;
  /** Stop after N anomalies. Default: no cap - the whole chain is walked (2026-09-04;
   *  the old default of 100 made the endpoint stop at position ~193 and report a
   *  precise-looking number that was a cap). */
  maxAnomalies?: number;
  /** Chain positions read per query (DB-07). Default VERIFY_WINDOW_POSITIONS. */
  windowSize?: number;
  /**
   * Count the rows with no chain position (UNCHAINED_ROW). Default: only on a whole-trail check. The pg_dump
   * restore check (`dump-audit-check.ts`) asks for it on its ranged walk: every row the archive holds is judged.
   */
  includeUnchained?: boolean;
}

/**
 * DB-07 (security audit 2026-12-10): the trail is read in windows of this many
 * chain positions, one query each, and each window is let go once checked. It
 * used to be ONE read of the whole range into memory - about 8 GB of rows at one
 * year of data, enough to take the API down. Each window is a short indexed read
 * (audit_trail_chain_position_idx) and runs under the normal database time
 * limits; nothing is lifted.
 */
export const VERIFY_WINDOW_POSITIONS = 5_000;

/** Rows without a chain position listed one by one; past this, one summary anomaly counts the rest. */
export const UNCHAINED_ROWS_LISTED = 1_000;

export interface VerifyChainResult {
  totalRowsChecked: number;
  preChainRows: number;
  chainedRows: number;
  highestPosition: number | null;
  anomalies: ChainAnomaly[];
  /** Pre-cut-over V1 rows whose payload keys JSONB re-ordered: proven / unprovable. Not tampering. */
  legacyKeyOrderRows: { proven: number; unverifiable: number };
  /** Super Admin changes verified against their own records (WAPT-10): rows edited in place, rows deleted. */
  recordedChanges: { edited: number; deleted: number };
  /** Rows with no chain position (counted against `intact` since WAPT-10); 0 when they were not counted. */
  unchainedRows: number;
  /** No tampering-class anomaly (the LEGACY_* kinds do not count). */
  intact: boolean;
}

interface AuditRow {
  id: string;
  chain_position: bigint | number | null;
  timestamp: Date;
  user_id: string | null;
  user_name: string | null;
  user_role: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  before_value: unknown;
  after_value: unknown;
  reason: string | null;
  ip_address: string | null;
  user_agent: string | null;
  session_id: string | null;
  signature_meaning: string | null;
  /** 2026-09-25: e-signature link (nullable uuid). */
  signature_audit_id?: string | null;
  checksum: string;
  previous_checksum: string | null;
  redacted_at: Date | null;
  redacted_by?: string | null;
  redaction_reason?: string | null;
  checksum_version: number | null;
}

const REDACTION_ANOMALY: Record<string, { kind: ChainAnomaly['kind']; informational?: true; message: (id: string, fields?: string[]) => string }> = {
  PAYLOAD_PRESENT: { kind: 'PER_ROW_CHECKSUM_MISMATCH', message: (id) => `Row ${id} is marked redacted but its payload is present — tampering detected.` },
  NO_RECORD: { kind: 'REDACTION_UNRECORDED', message: (id) => `Row ${id} is marked redacted but no redaction record names it — its fields cannot be verified, so it is not accepted as valid.` },
  MISMATCH: { kind: 'REDACTED_ROW_MISMATCH', message: (id, f) => `Row ${id} differs from what its redaction recorded (${(f ?? []).join(', ')}) — tampering detected.` },
  RECORD_INVALID: { kind: 'REDACTION_RECORD_INVALID', message: (id) => `Row ${id} is redacted, but the record of that redaction fails its own checksum — tampering detected.` },
  RECORD_UNTRUSTED: { kind: 'REDACTION_RECORD_UNTRUSTED', message: (id) => `Row ${id} is redacted, but the record of that redaction predates field-level checksum coverage, so its snapshot is not protected and cannot vouch for the row.` },
  PARTIAL: { kind: 'REDACTION_PARTIALLY_VERIFIED', informational: true, message: (id) => `Row ${id} was redacted before 2026-10-22: its action, time, actor and target match the redaction record; its other fields were not recorded and cannot be verified.` },
};

export async function verifyAuditChain(opts: VerifyChainOptions = {}): Promise<VerifyChainResult> {
  const maxAnomalies = opts.maxAnomalies ?? Number.POSITIVE_INFINITY;
  const legacyKeyOrderRows = { proven: 0, unverifiable: 0 };

  const windowSize = Math.max(1, Math.floor(opts.windowSize ?? VERIFY_WINDOW_POSITIONS));
  const toNumber = (v: bigint | number | null | undefined) => (v == null ? null : Number(v));
  // The walk ends where the trail ended when it started (or at `toPosition`):
  // rows written during a long walk are left for the next one. The last row and
  // the count of positions handed out (audit_chain_head, DB-08 part 2) are read
  // in ONE statement, so a row committed between two reads cannot look missing.
  const head = opts.toPosition != null ? null : (await prisma.$queryRaw<Array<{ m: bigint | null; h: bigint | null }>>`
    SELECT (SELECT max(chain_position) FROM audit_trail) AS m,
           (SELECT last_position FROM audit_chain_head WHERE id = 1) AS h
  `)[0];
  const endPos = opts.toPosition ?? toNumber(head?.m);
  const handedOut = toNumber(head?.h);
  /** The first position at or after `from` that holds a row, within the range (skips a long run of deleted positions). */
  const nextStart = async (from: number): Promise<number | null> => (endPos == null || from > endPos ? null : toNumber((await prisma.$queryRaw<Array<{ m: bigint | null }>>`
    SELECT min(chain_position) AS m FROM audit_trail WHERE chain_position >= ${from} AND chain_position <= ${endPos}
  `)[0]?.m));
  /** One window, in chain order. A NULL chain_position is never read (no row has one since the C3 backfill). */
  const readWindow = (start: number, stop: number) => prisma.$queryRaw<AuditRow[]>`
    SELECT id, chain_position, timestamp, user_id, user_name, user_role, action,
           target_type, target_id, before_value, after_value, reason,
           ip_address, user_agent, session_id, signature_meaning, signature_audit_id,
           checksum, previous_checksum, redacted_at, redacted_by, redaction_reason, checksum_version
    FROM audit_trail
    WHERE chain_position >= ${start}
      AND chain_position <= ${stop}
    ORDER BY chain_position ASC, id ASC
  `;
  /**
   * WAPT-45: rows by id - the signatures a window's signed rows name that are in neither that window nor the one
   * before it (a link across a window edge, or to a row outside the range). A signature is written just before its
   * records (at most 24 positions on the one-year copy), so this is rare; a join on every window cost ~150 ms each.
   */
  const readRowsById = (ids: string[]) => prisma.$queryRaw<AuditRow[]>`
    SELECT id, chain_position, timestamp, user_id, user_name, user_role, action,
           target_type, target_id, before_value, after_value, reason,
           ip_address, user_agent, session_id, signature_meaning, signature_audit_id,
           checksum, previous_checksum, redacted_at, redacted_by, redaction_reason, checksum_version
    FROM audit_trail WHERE id = ANY(${ids}::uuid[])
  `;

  // Every change record - redactions (P1), and since WAPT-10 (2026-12-16) the
  // records of a Super Admin's edits and deletions - is read from the WHOLE
  // table, once, when the first row that needs one is met: a record made later
  // than `toPosition` still vouches for a row inside the range.
  //
  // A walk takes minutes. A row redacted or edited WHILE it runs, in a window
  // not read yet, arrives changed with its record at the head, written after
  // the index was read. So when a window holds a row the index cannot explain,
  // the newest record's position is checked (index-backed, at most once per
  // window) and the index is read again if a newer one exists; otherwise that
  // change would be reported as tampering (found in review of DB-07, 2026-12-10).
  let changeIndex: AuditChangeIndex | null = null;
  let indexedUpTo: bigint | null = null;
  let freshnessCheckedInWindow = false;
  const loadChangeIndex = async () => {
    // Position first: a record written between the two reads is in the index
    // too, and at worst costs one more read later.
    indexedUpTo = await newestChangeRecordPosition();
    changeIndex = await loadAuditChangeIndex();
  };
  /** Read the index if it is not read yet; otherwise read it again if a newer change record exists (once per window). Returns whether it changed. */
  const freshChangeIndex = async (): Promise<boolean> => {
    if (changeIndex == null) { await loadChangeIndex(); return true; }
    if (freshnessCheckedInWindow) return false;
    freshnessCheckedInWindow = true;
    const newest = await newestChangeRecordPosition();
    if (newest != null && (indexedUpTo == null || newest > indexedUpTo)) { await loadChangeIndex(); return true; }
    return false;
  };

  const anomalies: ChainAnomaly[] = [];
  const recordedChanges = { edited: 0, deleted: 0 };
  let totalRowsChecked = 0;
  let preChainRows = 0;
  let chainedRows = 0;
  let priorChecksum: string | null = null;
  let priorPosition: number | null = null;
  let highestPosition: number | null = null;

  // Keyed-era cutover: any row at/after this position MUST be a v3 (keyed) row.
  // This is the OUT-OF-BAND anchor (AUDIT_CHAIN_KEYED_FROM, held in env next to
  // the key — not in the mutable DB). Without checking it, a DB-level actor could
  // relabel a run of the most-recent v3 rows `checksum_version = NULL`, recompute
  // them with the unkeyed SHA formula and self-consistent links, and pass
  // verification — because each downgraded row verifies via the unkeyed path and,
  // being at the tail, has no trailing v3 row whose chain link would break. The
  // per-row HMAC check alone cannot catch that; the cutover position can.
  const keyedFrom = getAuditChainKeyedFrom();

  let start = await nextStart(opts.fromPosition ?? 0);

  // DB-02 (security audit 2026-12-10): the walk takes its first row as the start
  // of the chain, so deleting the OLDEST rows read as intact. On every install
  // the keyed chain starts at AUDIT_CHAIN_KEYED_FROM (1): a check whose range
  // covers that position must find the trail starting there. Positions begin at
  // 1, so a cut-over of 0 means 1. Checked on the first window (WAPT-10): rows
  // a deletion record keeps whole, that fit before the first row, are a recorded
  // deletion, not a missing start.
  const chainStart = keyedFrom == null ? null : Math.max(keyedFrom, 1);
  let startMissing = chainStart != null && start != null && start > chainStart
    && (opts.fromPosition ?? 0) <= chainStart;

  /**
   * A row's own verdict, with a Super Admin's recorded edits undone when the row
   * does not verify as it is (WAPT-10). Returns the anomaly to report, if any.
   */
  const judgeRow = async (row: AuditRow, position: number): Promise<ChainAnomaly | null> => {
    const record = rawRowToChecksumRecord(row);
    const plain = (): ChainAnomaly | null => {
      // A redacted row cannot be recomputed (its payload is gone); it is
      // checked against its redaction record instead.
      if (row.redacted_at != null) {
        const { verdict, mismatchedFields } = verifyRedactedRow(
          record,
          changeIndex ? evidenceFor(changeIndex.redactions, row.id, row.chain_position) : null,
        );
        const a = REDACTION_ANOMALY[verdict];
        return a ? { position, id: row.id, kind: a.kind, ...(a.informational ? { informational: true } : {}), message: a.message(row.id, mismatchedFields) } : null;
      }
      // #audit-3 (2026-07-04): ALL persisted columns feed the expanded checksum
      // (rawRowToChecksumRecord); old rows ignore the extras via the reduced
      // fallback. Keyed-era (v3) rows must verify against the HMAC; legacy rows
      // (NULL) keep using the unkeyed V1/V2 fallback in verifyAuditChecksum.
      return verifyAuditChecksum(record) ? null : { position, id: row.id, kind: 'PER_ROW_CHECKSUM_MISMATCH', message: '' };
    };
    if (row.redacted_at != null && changeIndex == null) await loadChangeIndex();
    let verdict = plain();
    if (verdict == null || verdict.informational) return verdict;

    // It does not verify as it is: a recorded edit (or a redaction made during the walk) may explain it.
    if (await freshChangeIndex()) {
      verdict = plain();
      if (verdict == null || verdict.informational) return verdict;
    }
    const withRecords = verifyRowWithRecords(record, row.id, row.chain_position, changeIndex);
    if (withRecords.editsUndone > 0) {
      if (withRecords.valid) {
        recordedChanges.edited++;
        const partial = withRecords.redactionVerdict === 'PARTIAL';
        return {
          position, id: row.id, kind: 'EDITED_WITH_RECORD', informational: true,
          message: `Row ${row.id} was edited in place with a record (${withRecords.editRecordIds.join(', ')}): it holds exactly what `
            + `the edit${withRecords.editsUndone > 1 ? 's' : ''} wrote, and with ${withRecords.editsUndone > 1 ? 'them' : 'it'} undone the original `
            + `${withRecords.state.redactedAt != null ? `matches its redaction record${partial ? ' (the fields that record holds)' : ''}` : 'matches its own checksum'}.`,
        };
      }
      // Undone, the original still does not verify: report it as the row it was.
      if (withRecords.state.redactedAt != null && withRecords.redactionVerdict) {
        const a = REDACTION_ANOMALY[withRecords.redactionVerdict];
        if (a) return { position, id: row.id, kind: a.kind, message: a.message(row.id, withRecords.mismatchedFields) };
      }
      return legacyOrMismatch(row, withRecords.state, position);
    }
    if (row.redacted_at != null) return verdict;
    return legacyOrMismatch(row, record, position, withRecords.mismatchedFields != null);
  };

  /** A row (or its put-back original) whose checksum fails: a proven legacy key-order row, or tampering. */
  const legacyOrMismatch = (row: AuditRow, subject: ReturnType<typeof rawRowToChecksumRecord>, position: number, editMismatch = false): ChainAnomaly => {
    const legacy = classifyLegacyKeyOrderRow({
      timestamp: subject.timestamp, checksumVersion: row.checksum_version, checksum: row.checksum, previousChecksum: row.previous_checksum,
      userId: subject.userId, action: subject.action, targetType: subject.targetType, targetId: subject.targetId, afterValue: subject.afterValue ?? undefined,
    });
    if (legacy === 'PROVEN') {
      legacyKeyOrderRows.proven++;
      return { position, id: row.id, kind: 'LEGACY_V1_KEY_ORDER', informational: true,
        message: `Row ${row.id} was written before 2026-05-30 with the V1 formula; its stored checksum is reproduced once the payload keys are put back in insertion order (JSONB re-ordered them). Not tampering.` };
    }
    if (legacy === 'UNVERIFIABLE') {
      legacyKeyOrderRows.unverifiable++;
      return { position, id: row.id, kind: 'LEGACY_V1_KEY_ORDER_UNVERIFIABLE', informational: true,
        message: `Row ${row.id} was written before 2026-05-30 with the V1 formula and its payload keys were re-ordered by JSONB; the payload is too large to prove by permutation, so its FIELDS cannot be verified (its chain link still is).` };
    }
    return {
      position, id: row.id, kind: 'PER_ROW_CHECKSUM_MISMATCH',
      message: editMismatch
        ? `Row ${row.id} does not hold what the record of its last edit says was written - it was changed outside the application; tampering detected.`
        : `Row ${row.id} checksum does not match its current field values — in-place tampering detected.`,
    };
  };

  /**
   * WAPT-45: a signed row's link to its signature (lib/signature-link.ts). Judged as stored first, from the window's
   * join; a failing link is judged again with the whole signature row and recorded edits undone on both rows, with
   * one fresher read of the index (a change recorded during the walk), like a row's own verdict.
   */
  const judgeLink = async (row: AuditRow, signatureRow: AuditRow | null, position: number): Promise<ChainAnomaly | null> => {
    if (signatureLinkProblem(linkSideOf(row), signatureRow ? linkSideOf(signatureRow) : null) == null) return null;
    if (changeIndex == null) await loadChangeIndex();
    let problem = judgeSignatureLink(row, signatureRow, changeIndex);
    if (problem != null && await freshChangeIndex()) problem = judgeSignatureLink(row, signatureRow, changeIndex);
    return problem == null ? null : {
      position, id: row.id, kind: 'SIGNATURE_LINK_INVALID',
      message: describeSignatureLinkProblem(problem, row, signatureRow),
      expected: 'an earlier REAUTH_SUCCESS by the same user', actual: row.signature_audit_id ?? null,
    };
  };
  /** WAPT-45: the rows of the window before this one, where a signature named across the window edge usually is. */
  let previousWindowById = new Map<string, AuditRow>();

  /** The deleted rows that fill positions first..last, with one fresher read of the index if the first try fails. */
  const fillGap = async (gap: Parameters<typeof fillDeletedGap>[1]) => {
    if (changeIndex == null) await loadChangeIndex();
    let filled = fillDeletedGap(changeIndex, gap);
    if (filled == null && await freshChangeIndex()) filled = fillDeletedGap(changeIndex, gap);
    return filled;
  };

  walk: while (start != null && endPos != null) {
    const stop = Math.min(start + windowSize - 1, endPos);
    const rows = await readWindow(start, stop);
    totalRowsChecked += rows.length;
    freshnessCheckedInWindow = false;
    // WAPT-45: every signature this window's signed rows name, from this window, the one before, or one read.
    const windowById = new Map<string, AuditRow>();
    for (const r of rows) windowById.set(String(r.id), r);
    const elsewhere = [...new Set(rows.map((r) => r.signature_audit_id).filter((id): id is string =>
      !!id && !windowById.has(id) && !previousWindowById.has(id)))];
    const readById = new Map<string, AuditRow>();
    for (const r of elsewhere.length > 0 ? await readRowsById(elsewhere) : []) readById.set(String(r.id), r);
    const signatureRowOf = (id: string) => windowById.get(id) ?? previousWindowById.get(id) ?? readById.get(id) ?? null;

    if (startMissing && rows.length > 0) {
      startMissing = false;
      const first = rows[0];
      const firstPos = Number(first.chain_position);
      const filled = await fillGap({ first: BigInt(chainStart!), last: BigInt(firstPos - 1), previousChecksum: null, nextPreviousChecksum: first.previous_checksum });
      if (filled) {
        recordedChanges.deleted += filled.length;
        anomalies.push({ position: chainStart!, id: '', kind: 'DELETED_WITH_RECORD', informational: true, message: describeFilledGap(BigInt(chainStart!), BigInt(firstPos - 1), filled) });
      } else {
        anomalies.push({
          position: chainStart!, id: '', kind: 'CHAIN_START_MISSING',
          message: `The keyed audit chain starts at position ${chainStart}, but the first row is at position ${firstPos}: the oldest ${firstPos - chainStart!} position(s) are missing.`,
          expected: String(chainStart), actual: String(firstPos),
        });
      }
      if (anomalies.length >= maxAnomalies) break walk;
    }

    for (const row of rows) {
      const position = row.chain_position == null
        ? -1
        : (typeof row.chain_position === 'bigint' ? Number(row.chain_position) : row.chain_position);
      if (position > (highestPosition ?? -1)) highestPosition = position;

      // Keyed-era downgrade detection (see keyedFrom above).
      if (keyedFrom != null && position >= keyedFrom && row.checksum_version !== 3) {
        anomalies.push({
          position,
          id: row.id,
          kind: 'KEYED_ERA_DOWNGRADE',
          message: `Row ${row.id} at chain_position ${position} is in the keyed era (>= ${keyedFrom}) but is not a v3 keyed row (checksum_version=${row.checksum_version ?? 'NULL'}) — downgrade or tampering detected.`,
          expected: '3',
          actual: String(row.checksum_version ?? 'NULL'),
        });
        if (anomalies.length >= maxAnomalies) break walk;
      }

      // Per-row verification: the checksum, or the redaction record of a
      // redacted row, with a Super Admin's recorded edits undone (WAPT-10).
      const rowAnomaly = await judgeRow(row, position);
      if (rowAnomaly) {
        anomalies.push(rowAnomaly);
        if (anomalies.length >= maxAnomalies) break walk;
      }
      // WAPT-45: a signed row must point at its own signature.
      const linkAnomaly = row.signature_audit_id ? await judgeLink(row, signatureRowOf(row.signature_audit_id), position) : null;
      if (linkAnomaly) {
        anomalies.push(linkAnomaly);
        if (anomalies.length >= maxAnomalies) break walk;
      }

      // Chain link + position gap. The genesis row (first chained row written,
      // possibly bridging the pre-chain era) carries previousChecksum == checksum
      // of the last pre-chain row; we don't have that bridge value tracked
      // separately, so any non-null value is accepted as "valid genesis" iff it
      // is the first chained row met in this walk.
      const linkBroken = row.previous_checksum != null && priorChecksum != null && row.previous_checksum !== priorChecksum;
      const gap = priorPosition != null && position - priorPosition > 1;
      if (row.previous_checksum != null) chainedRows++; else preChainRows++;
      // A gap whose link is broken may be a recorded deletion: the deletion
      // record's whole copies must verify and fit exactly between the two rows.
      const filled = linkBroken && gap
        ? await fillGap({ first: BigInt(priorPosition! + 1), last: BigInt(position - 1), previousChecksum: priorChecksum, nextPreviousChecksum: row.previous_checksum })
        : null;
      if (filled) {
        recordedChanges.deleted += filled.length;
        anomalies.push({ position: priorPosition! + 1, id: '', kind: 'DELETED_WITH_RECORD', informational: true, message: describeFilledGap(BigInt(priorPosition! + 1), BigInt(position - 1), filled) });
        if (anomalies.length >= maxAnomalies) break walk;
      } else {
        if (linkBroken) {
          anomalies.push({
            position,
            id: row.id,
            kind: 'CHAIN_LINK_MISMATCH',
            message: `Row ${row.id} previous_checksum does not match the prior row's checksum — insertion or deletion detected.`,
            expected: priorChecksum,
            actual: row.previous_checksum,
          });
          if (anomalies.length >= maxAnomalies) break walk;
        }
        // Detect chain_position gaps (deletion of an interior row).
        if (gap) {
          anomalies.push({
            position,
            id: row.id,
            kind: 'CHAIN_POSITION_GAP',
            message: `Gap between chain_position ${priorPosition} and ${position} — interior row deletion detected.`,
            expected: String(priorPosition! + 1),
            actual: String(position),
          });
          if (anomalies.length >= maxAnomalies) break walk;
        }
      }

      priorChecksum = row.checksum;
      priorPosition = position;
    }

    previousWindowById = windowById;
    if (stop >= endPos) break;
    start = await nextStart(stop + 1);
  }

  // DB-02: audit_chain_head counts every position handed out by a committed
  // audit write. A trail that ends below it has lost its NEWEST rows, which the
  // walk alone cannot see: no later row is left whose link would break.
  if (opts.toPosition == null && handedOut != null && handedOut > (endPos ?? 0) && anomalies.length < maxAnomalies) {
    const last = endPos ?? 0;
    anomalies.push({
      position: last + 1, id: '', kind: 'CHAIN_TAIL_MISSING',
      message: `The audit trail ends at position ${last}, but positions up to ${handedOut} were written: the newest ${handedOut - last} position(s) are missing.`,
      expected: String(handedOut), actual: String(last),
    });
  }

  // A row with no chain_position is in no window, so it was never verified -
  // and the old single read skipped it too (its WHERE on chain_position drops
  // NULL). The column allows NULL but every write takes a position, so such a
  // row was put there outside the application - or came back from a JSON backup
  // taken before chain positions existed (2026-05-04): jsonb_populate_recordset
  // writes NULL for a column the backup lacks. Reported since DB-07 (2026-12-10);
  // COUNTED against `intact` since WAPT-10 (operator 2026-12-16, DECISIONS #87):
  // a row outside the chain is a row nothing verifies, whatever brought it there.
  let unchainedRows = 0;
  const countUnchained = opts.includeUnchained ?? (opts.fromPosition == null && opts.toPosition == null);
  if (countUnchained) {
    const [{ n }] = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM audit_trail WHERE chain_position IS NULL
    `;
    unchainedRows = Number(n);
    if (unchainedRows > 0 && anomalies.length < maxAnomalies) {
      const listed = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM audit_trail WHERE chain_position IS NULL ORDER BY id LIMIT ${UNCHAINED_ROWS_LISTED}
      `;
      for (const r of listed) {
        anomalies.push({
          position: -1, id: r.id, kind: 'UNCHAINED_ROW',
          message: `Row ${r.id} has no chain position: it is outside the hash chain and cannot be verified.`,
        });
        if (anomalies.length >= maxAnomalies) break;
      }
      if (unchainedRows > listed.length && anomalies.length < maxAnomalies) {
        anomalies.push({
          position: -1, id: '', kind: 'UNCHAINED_ROW',
          message: `${unchainedRows - listed.length} more rows have no chain position (${unchainedRows} in all).`,
        });
      }
    }
  }

  return {
    totalRowsChecked,
    preChainRows,
    chainedRows,
    highestPosition,
    anomalies,
    legacyKeyOrderRows,
    recordedChanges,
    unchainedRows,
    intact: unchainedRows === 0 && anomalies.every(a => a.informational === true),
  };
}
