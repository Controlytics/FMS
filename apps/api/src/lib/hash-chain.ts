import { createHash, createHmac } from 'node:crypto';
import { isPublishedExampleSecret } from './example-secrets.js';

// ---------------------------------------------------------------------------
// V3 keyed checksum — HMAC-SHA256 (audit finding: unkeyed chain is forgeable)
// ---------------------------------------------------------------------------
//
// V1/V2 hash the audit fields with a plain SHA-256. The checksum and
// previous_checksum live in the same audit_trail table they protect, so a
// DB-level actor (the exact threat the immutability triggers + chain defend
// against — triggers can be disabled) can recompute a fully self-consistent
// forged chain that passes verify-chain. V3 mixes in a secret key
// (AUDIT_CHAIN_KEY, held OUTSIDE the database in the API service's env), so an
// actor with DB write access but no key cannot forge a passing checksum.
//
// Versioning (mirrors the V1→V2 philosophy — never rewrite immutable history):
//   - New rows are stamped audit_trail.checksum_version = 3 and written with
//     the keyed HMAC when AUDIT_CHAIN_KEY is set; when it is unset the writer
//     falls back to V2 (version NULL) so an un-keyed install still works.
//   - The verifier REQUIRES the key + an HMAC match for version-3 rows and does
//     NOT accept the unkeyed V1/V2 formulas for them — otherwise a DB actor
//     could downgrade a row to unkeyed and still pass. Downgrading a stored v3
//     row to unkeyed breaks the FORWARD chain link (the next v3 row's
//     previous_checksum no longer matches), and re-linking the whole forward
//     chain needs the key — so the downgrade attack surfaces on a chain walk.
//   - Legacy rows (version NULL / 1 / 2) keep verifying via the unkeyed V1/V2
//     fallback, so all historical audit history stays valid across the cutover.

let auditChainKey: string | null | undefined; // undefined = not yet resolved

/**
 * The audit-chain HMAC key from `AUDIT_CHAIN_KEY`, or null when unset/blank.
 * Resolved once and cached. When null, the writer stays on unkeyed V2 (no
 * security improvement, but the app still works) and v3 rows cannot be verified.
 */
export function getAuditChainKey(): string | null {
  if (auditChainKey === undefined) {
    const k = process.env.AUDIT_CHAIN_KEY;
    auditChainKey = k && k.trim().length > 0 ? k.trim() : null;
  }
  return auditChainKey;
}

/** Test-only override for the cached key (both to set and to clear). */
export function __setAuditChainKeyForTest(key: string | null | undefined): void {
  auditChainKey = key;
}

let auditChainKeyedFrom: number | null | undefined;

/**
 * The keyed-era start `chain_position` from `AUDIT_CHAIN_KEYED_FROM`, or null
 * when unset. This is the OUT-OF-BAND anchor (it lives where AUDIT_CHAIN_KEY
 * lives — the env, NOT the mutable DB) that makes the keyed chain actually
 * tamper-evident: any row at/after this position MUST be a valid v3 (HMAC) row.
 *
 * Without it, a DB-level actor could relabel a v3 row `checksum_version = NULL`,
 * recompute it with the unkeyed formula, cascade-relink the forward chain
 * unkeyed, and pass verification — no key needed. Enforcing "position >= cutover
 * ⟹ must be v3" catches that downgrade because the downgraded row's version is
 * no longer 3. The operator sets this to the HEAD chain_position captured at the
 * moment AUDIT_CHAIN_KEY is first enabled (verify-chain reports headPosition).
 */
export function getAuditChainKeyedFrom(): number | null {
  if (auditChainKeyedFrom === undefined) {
    const raw = process.env.AUDIT_CHAIN_KEYED_FROM;
    const n = raw != null && raw.trim() !== '' ? Number(raw) : NaN;
    auditChainKeyedFrom = Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  }
  return auditChainKeyedFrom;
}

/**
 * DB-09 (security audit 2026-12-10): why the audit-chain settings cannot protect the trail, or
 * null when they can. A missing key was silent: the writer fell back to the unkeyed chain, which
 * anyone with database access can rewrite and recompute. The API refuses to start in production
 * on any of these (app.ts); the Deployment Check reports the same. Setup writes both settings and
 * an upgrade adds them to an older install (scripts/audit-chain-key.ps1).
 */
export function auditChainKeyProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const key = (env.AUDIT_CHAIN_KEY ?? '').trim();
  if (!key) return 'AUDIT_CHAIN_KEY is not set: the audit trail would be chained with no key, and anyone with database access could rewrite it.';
  if (key.length < 32) return 'AUDIT_CHAIN_KEY is shorter than 32 characters.';
  if (isPublishedExampleSecret(key)) return 'AUDIT_CHAIN_KEY is an example value published in the FMS repository.';
  if (!/^\d+$/.test((env.AUDIT_CHAIN_KEYED_FROM ?? '').trim())) {
    return 'AUDIT_CHAIN_KEYED_FROM is not set to a whole number: the audit trail could not say where its keyed part starts.';
  }
  return null;
}

/** Test-only override for the cached keyed-era boundary. */
export function __setAuditChainKeyedFromForTest(from: number | null | undefined): void {
  auditChainKeyedFrom = from;
}

/** V3 per-row checksum: keyed HMAC-SHA256 over the V2 recursive canonical form. */
export function computeChecksumV3(data: Record<string, unknown>, key: string): string {
  return createHmac('sha256', key).update(canonicalize(data)).digest('hex');
}

/** V3 chained checksum: binds the row to its predecessor under the keyed HMAC. */
export function computeChainedChecksumV3(
  data: Record<string, unknown>,
  previousChecksum: string | null,
  key: string,
): string {
  return computeChecksumV3({ ...data, previousChecksum }, key);
}

/**
 * V1 canonical form: sorts only top-level keys, then JSON.stringify.
 *
 * This is the ORIGINAL formula used by `computeChecksum` / `computeChainedChecksum`
 * since audit fix C3 (2026-05-04). It is preserved as the WRITE-PATH formula
 * so that all historical rows stored in audit_trail remain verifiable via V1.
 *
 * DO NOT change this function — it is the contract for all existing stored checksums.
 * New writes continue to use V1 so the hash chain remains self-consistent over time.
 */
export function computeChecksum(data: Record<string, unknown>): string {
  // Sort keys for deterministic ordering, then stringify fully
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(data).sort()) {
    sorted[key] = data[key];
  }
  const payload = JSON.stringify(sorted);
  return createHash('sha256').update(payload).digest('hex');
}

/**
 * Audit 2026-05-04 fix C3: chain-aware checksum.
 *
 * When `previousChecksum` is supplied, mix it into the SHA256 input so the
 * row binds to its predecessor. Tampering with row N OR removing/inserting
 * any row before N invalidates row N+1's chain link, surfacing during a
 * verifyChain walk.
 *
 * `previousChecksum === null` is the genesis row (first audit ever, or
 * first audit after the C3 migration in pre-chain DBs). It still binds
 * the per-row fields but has no link.
 *
 * Compatible with the legacy single-row `computeChecksum(data)` — pass
 * the same per-row fields, plus `previousChecksum` for chain rows.
 *
 * NOTE: This function uses the V1 canonical form (top-level key sort only).
 * New writes continue to use V1 so all stored checksums remain self-consistent.
 */
export function computeChainedChecksum(
  data: Record<string, unknown>,
  previousChecksum: string | null,
): string {
  return computeChecksum({ ...data, previousChecksum });
}

// ---------------------------------------------------------------------------
// V2 canonicalization — recursive key sort (audit finding V-1, 2026-05-29)
// ---------------------------------------------------------------------------
//
// COMPATIBILITY NOTE (V-1 fix, Option A — versioning approach):
//
// PostgreSQL JSONB normalises nested object key order on storage. When the
// verifier reads back an audit row, nested `afterValue` keys may arrive in a
// different order from what was JSON.stringify'd at write time. The V1
// computeChecksum only sorts TOP-LEVEL keys; nested key order is left to
// JSON.stringify, which preserves insertion order. This means per-row
// verification always fails for any row where `afterValue` (or any other
// nested object field) was stored by PostgreSQL in a different key order than
// the write-time in-memory object.
//
// DESIGN DECISION: we do NOT change the write-path formula (computeChecksum /
// computeChainedChecksum). Changing it would:
//   a) produce different hashes for every new write, breaking chain continuity
//      from the last V1 row to the first V2 row (previous_checksum mismatch), and
//   b) make all historical per-row checksums (which were computed with V1)
//      permanently unverifiable if we only kept V2 in the verifier.
//
// Instead the verifier uses BOTH:
//   1. Try V2 (recursive sort) — the correct form for detecting real tampering.
//   2. Fall back to V1 (top-level sort) — accepts rows where JSONB happened
//      to return keys in the same order as the write-time object (most rows).
//
// Limitation accepted: a historical row where JSONB key order happened to
// differ AND V2 also doesn't match (because it was written with a truly
// different value) will still show as a false-positive mismatch. Brute-force
// permutation in the bug report confirmed stored hashes ARE self-consistent —
// so the V1 fallback will cover all historical rows in practice.
//
// Future new writes: if/when all pre-V2 rows age off or a DB reset is
// performed, the write path can be migrated to computeChainedChecksumV2.
// ---------------------------------------------------------------------------

/**
 * Recursively canonicalize any JSON-serialisable value.
 * Object keys are sorted at every nesting depth; arrays preserve element order.
 * Undefined / function / symbol values emit "null" (mirrors JSON.stringify).
 */
function canonicalize(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalize).join(',') + ']';
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalize((value as Record<string, unknown>)[k])).join(',') + '}';
  }
  // undefined / function / symbol — emit null to mirror JSON.stringify's behavior
  return 'null';
}

/**
 * V2 checksum: recursively sorts all nested object keys before hashing.
 * Matches what PostgreSQL JSONB returns on read-back, eliminating false-positive
 * "tampering" alerts caused by JSONB key-order normalisation (audit finding V-1).
 *
 * Used in the verify path as the primary attempt (V1 is the fallback for old rows).
 * Also the intended NEW WRITE formula — switch audit.ts to call
 * computeChainedChecksumV2 to make future rows fully JSONB-safe on verify.
 */
export function computeChecksumV2(data: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalize(data)).digest('hex');
}

/**
 * V2 chained checksum: like computeChainedChecksum but uses recursive canonicalization.
 *
 * Exported so callers (audit.ts, tests) can opt-in to V2 for new writes.
 * New rows written with this function will verify correctly even after JSONB
 * normalises nested key order on read-back, because the verifier tries V2 first.
 *
 * Migration path: update audit.ts to call computeChainedChecksumV2 (instead of
 * computeChainedChecksum). Old rows will continue to verify via the V1 fallback.
 * Chain link verification is unaffected (previous_checksum stores the raw stored
 * value, not a recomputed hash).
 */
export function computeChainedChecksumV2(
  data: Record<string, unknown>,
  previousChecksum: string | null,
): string {
  return computeChecksumV2({ ...data, previousChecksum });
}

/**
 * Recompute checksum from a stored audit record's fields.
 * Used to verify integrity on read.
 *
 * For chain rows (previousChecksum != null), the chain link is included
 * in the verification. For pre-chain rows, behavior is identical to the
 * pre-C3 implementation.
 *
 * V-1 fix (2026-05-29): tries V2 (recursive canonical form) first, then falls
 * back to V1 (top-level sort) for historical rows. This eliminates false-positive
 * "tampering" alerts caused by PostgreSQL JSONB normalising nested key order on
 * storage.
 *
 * V-2 fix (2026-05-29): for genesis rows (previousChecksum === null), the
 * verifier now calls computeChainedChecksum(baseFields, null) — matching the
 * writer — rather than computeChecksum(baseFields) which omits the
 * previousChecksum key. Pre-chain rows (written before the C3 migration) had
 * previousChecksum set to undefined in the DB; they arrive here with
 * previousChecksum == null AND their stored checksum was computed by the
 * old computeChecksum path, so the V1 fallback handles them correctly.
 */
export interface AuditChecksumRecord {
  timestamp: Date | string;
  userId?: string | null;
  userName?: string | null;
  userRole?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  beforeValue?: unknown;
  afterValue?: unknown;
  reason?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  sessionId?: string | null;
  signatureMeaning?: string | null;
  /** 2026-09-25: e-signature link. Hashed only when present (see audit.ts). */
  signatureAuditId?: string | null;
  checksum: string;
  previousChecksum?: string | null;
  redactedAt?: Date | string | null;
  /** Redaction columns - outside every checksum; checked against the redaction record (P1). */
  redactedBy?: string | null;
  redactionReason?: string | null;
  chainPosition?: bigint | number | string | null;
  checksumVersion?: number | null;
}

/**
 * What a redacted row is checked against (security assessment P1, 2026-10-22).
 *
 * A redacted row's payload is gone, so its checksum can never be recomputed.
 * Its OTHER fields - who, what, when, target, reason, the redaction's own
 * columns - are still on the row, and audit_trail has no UPDATE trigger: a
 * DB-level actor could set redacted_at on any row, null its payload and rewrite
 * the rest, and the old "both payloads NULL" check passed it. The redaction's
 * meta row (AUDIT_RECORD_REDACTED / AUDIT_RECORDS_BULK_REDACTED) is itself
 * hash-chained and records those fields; that record is the evidence.
 */
export interface RedactionEvidence {
  /** The meta row's record of the redacted row (its beforeValue, or one entry of a bulk row's `records`). */
  snapshot: Record<string, unknown>;
  /** The meta row's OWN checksum verifies. */
  recordValid: boolean;
  /** ...over a field set that includes the snapshot (EXPANDED covers beforeValue; REDUCED does not). */
  recordCoversSnapshot: boolean;
  metaRowId: string;
}

export type RedactionVerdict =
  | 'VERIFIED'          // full (v2) record, every field matches
  | 'PARTIAL'           // pre-2026-10-22 5-field record, those fields match; the rest cannot be checked
  | 'PAYLOAD_PRESENT'   // a "redacted" row whose payload came back
  | 'NO_RECORD'         // no redaction record names this row
  | 'RECORD_INVALID'    // the redaction record fails its own checksum
  | 'RECORD_UNTRUSTED'  // the record's checksum does not cover its snapshot (pre-2026-07-04 row)
  | 'MISMATCH';         // a field differs from what the redaction recorded

/** Fields a v2 redaction record holds (snapshot key = record key). */
const REDACTION_FULL_FIELDS = [
  'timestamp', 'userId', 'userName', 'userRole', 'action', 'targetType', 'targetId', 'reason', 'ipAddress',
  'userAgent', 'sessionId', 'signatureMeaning', 'signatureAuditId', 'checksum', 'previousChecksum',
  'chainPosition', 'checksumVersion', 'redactedAt', 'redactedBy', 'redactionReason',
] as const;
/** The five fields the redact handler recorded before 2026-10-22. */
const REDACTION_LEGACY_FIELDS = ['timestamp', 'userId', 'action', 'targetType', 'targetId'] as const;
const REDACTION_TIME_FIELDS = new Set(['timestamp', 'redactedAt']);

function normRedactionField(field: string, v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (REDACTION_TIME_FIELDS.has(field)) {
    const d = v instanceof Date ? v : new Date(String(v));
    return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
  }
  return String(v);
}

/**
 * Verdict for a redacted row against the evidence its redaction record holds.
 * Pure: the caller supplies the evidence (see lib/audit-redaction.ts).
 */
export function verifyRedactedRow(
  record: AuditChecksumRecord,
  evidence: RedactionEvidence | null | undefined,
): { verdict: RedactionVerdict; mismatchedFields?: string[] } {
  if (record.beforeValue != null || record.afterValue != null) return { verdict: 'PAYLOAD_PRESENT' };
  if (!evidence) return { verdict: 'NO_RECORD' };
  if (!evidence.recordValid) return { verdict: 'RECORD_INVALID' };
  // A record written before 2026-07-04 (REDUCED checksum: beforeValue is not
  // covered) cannot vouch for anything - its snapshot is as forgeable as the row.
  // It counts against `intact` (operator decision 2026-10-22): no known database
  // holds one (digilog_db had 0 redacted rows after its 2026-10-07 wipe; every
  // customer install is 1.2.x from 2026-10-14), and passing it would reopen P1.
  if (!evidence.recordCoversSnapshot) return { verdict: 'RECORD_UNTRUSTED' };
  const full = evidence.snapshot.snapshotVersion === 2;
  const fields = full ? REDACTION_FULL_FIELDS : REDACTION_LEGACY_FIELDS;
  const rec = record as unknown as Record<string, unknown>;
  const mismatchedFields = fields.filter((f) => normRedactionField(f, evidence.snapshot[f]) !== normRedactionField(f, rec[f]));
  if (mismatchedFields.length > 0) return { verdict: 'MISMATCH', mismatchedFields };
  return { verdict: full ? 'VERIFIED' : 'PARTIAL' };
}

/**
 * Which field set a NON-redacted row's checksum verifies over: 'EXPANDED' (every
 * persisted column, rows written since 2026-07-04), 'REDUCED' (the original six
 * fields - beforeValue, reason, userName ... are NOT covered), or null (no match).
 */
export function checksumCoverage(record: AuditChecksumRecord): 'EXPANDED' | 'REDUCED' | null {
  const ts = record.timestamp instanceof Date ? record.timestamp.toISOString() : record.timestamp;
  const { expandedFields, reducedFields } = checksumFieldSets(record, ts);
  if (record.checksumVersion === 3) {
    const key = getAuditChainKey();
    if (!key) return null;
    if (matchesStoredChecksumV3(expandedFields, record.checksum, record.previousChecksum, key)) return 'EXPANDED';
    return matchesStoredChecksumV3(reducedFields, record.checksum, record.previousChecksum, key) ? 'REDUCED' : null;
  }
  if (matchesStoredChecksum(expandedFields, record.checksum, record.previousChecksum)) return 'EXPANDED';
  return matchesStoredChecksum(reducedFields, record.checksum, record.previousChecksum) ? 'REDUCED' : null;
}

export function verifyAuditChecksum(record: AuditChecksumRecord, redaction?: RedactionEvidence | null): boolean {
  // Audit 2026-05-20 §C1 fix: redacted rows preserve the original checksum +
  // chain link, but beforeValue + afterValue are NULLed. Recomputing would now
  // fail because the payload no longer matches the original, so a redacted row
  // can't be checksum-verified the normal way.
  //
  // 2026-07-15: this used to `return true` unconditionally - wrong: an attacker
  // who rewrote before/after_value and left the checksum alone kept every chain
  // link intact. It then asserted "both payloads are NULL".
  //
  // 2026-10-22 (security assessment P1): that was still not enough. Only the
  // payload was checked; who / what / when / target / reason were not, so
  // setting redacted_at on ANY row, nulling its payload and rewriting the rest
  // passed - keyed chain or not, since this fires before the V3 path. A
  // redacted row is now valid only when its redaction record (passed in as
  // `redaction`) verifies and matches every field it holds. WITHOUT that
  // evidence it is unverifiable, and unverifiable is never "valid".
  if (record.redactedAt != null) {
    const { verdict } = verifyRedactedRow(record, redaction);
    return verdict === 'VERIFIED' || verdict === 'PARTIAL';
  }
  return checksumCoverage(record) !== null;
}

function checksumFieldSets(record: AuditChecksumRecord, ts: string) {
  // EXPANDED field set (audit finding, 2026-07-04): the per-row checksum now
  // covers EVERY persisted audit column — beforeValue / reason / signatureMeaning
  // (§11.50) / userRole / userName / ipAddress / userAgent / sessionId — not just
  // {timestamp, userId, action, target*, afterValue}. Those columns were outside
  // the tamper-evidence envelope, so a DB-level actor (the exact threat the chain
  // defends against — triggers can be disabled) could rewrite them and verify-chain
  // still passed. New rows are WRITTEN over this set (audit.ts).
  const expandedFields: Record<string, unknown> = {
    timestamp: ts,
    userId: record.userId ?? undefined,
    userName: record.userName ?? undefined,
    userRole: record.userRole ?? undefined,
    action: record.action,
    targetType: record.targetType ?? undefined,
    targetId: record.targetId ?? undefined,
    beforeValue: record.beforeValue ?? undefined,
    afterValue: record.afterValue ?? undefined,
    reason: record.reason ?? undefined,
    ipAddress: record.ipAddress ?? undefined,
    userAgent: record.userAgent ?? undefined,
    sessionId: record.sessionId ?? undefined,
    signatureMeaning: record.signatureMeaning ?? undefined,
    // Present ONLY on signed rows — an always-present key would hash as null
    // and break every row written before the column existed (audit.ts mirrors).
    ...(record.signatureAuditId ? { signatureAuditId: record.signatureAuditId } : {}),
  };
  // REDUCED field set — the original formula. Every row written before the
  // field-coverage expansion verifies via this set (accepted limitation: the extra
  // columns aren't tamper-covered for those historical rows — same versioning
  // philosophy as V1/V2 above, and NO rewrite of immutable historical rows).
  const reducedFields: Record<string, unknown> = {
    timestamp: ts,
    userId: record.userId ?? undefined,
    action: record.action,
    targetType: record.targetType ?? undefined,
    targetId: record.targetId ?? undefined,
    afterValue: record.afterValue ?? undefined,
  };

  // V3 (keyed) rows are matched in checksumCoverage: they REQUIRE the key + an
  // HMAC match and never fall back to the unkeyed V1/V2 formulas - accepting
  // them would let a DB actor downgrade a row to unkeyed and still pass. A
  // missing key makes v3 rows unverifiable (fail loud) rather than "valid".
  return { expandedFields, reducedFields };
}

/** V3 keyed variant of matchesStoredChecksum (chain row, then genesis). */
function matchesStoredChecksumV3(
  fields: Record<string, unknown>,
  checksum: string,
  previousChecksum: string | null | undefined,
  key: string,
): boolean {
  if (previousChecksum != null) {
    return computeChainedChecksumV3(fields, previousChecksum, key) === checksum;
  }
  return computeChainedChecksumV3(fields, null, key) === checksum
      || computeChecksumV3(fields, key) === checksum;
}

/**
 * Does `fields` hash (under any of the accepted formulas) to `checksum`?
 * Chain rows: V2-chained then V1-chained. Genesis/pre-chain rows: V2/V1-chained
 * (previousChecksum key = null) then V2/V1 legacy (no previousChecksum key).
 */
function matchesStoredChecksum(
  fields: Record<string, unknown>,
  checksum: string,
  previousChecksum?: string | null,
): boolean {
  if (previousChecksum != null) {
    return computeChainedChecksumV2(fields, previousChecksum) === checksum
        || computeChainedChecksum(fields, previousChecksum) === checksum;
  }
  return computeChainedChecksumV2(fields, null) === checksum
      || computeChainedChecksum(fields, null) === checksum
      || computeChecksumV2(fields) === checksum
      || computeChecksum(fields) === checksum;
}
