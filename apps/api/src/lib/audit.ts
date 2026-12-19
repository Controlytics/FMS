import { Prisma } from '@prisma/client';
import { prisma } from './prisma.js';
// V-1 write-path migration (audit 2026-05-29): use V2 recursive canonicalizer
// so new audit rows hash with JSONB-safe canonical form (nested keys sorted
// recursively, not just top-level). Verifier tries V2 first, falls back to V1
// for historical rows. See lib/hash-chain.ts for the full versioning story.
import { computeChainedChecksumV2, computeChainedChecksumV3, getAuditChainKey } from './hash-chain.js';
import { getRequestStore } from './request-store.js';
/**
 * The next audit chain position (DB-08 part 2, security audit 2026-12-10).
 *
 * Positions used to come from the sequence `audit_trail_chain_position_seq`. A
 * sequence never rolls back, so an audited transaction that failed AFTER its
 * audit row (a refused delete, a failure at commit) used a number no row has,
 * and verify-chain reported it as a deleted row - a permanent false tamper
 * report. The position now comes from the SQL function
 * `next_audit_chain_position()` (migration 20261210090000), which bumps the
 * one-row table `audit_chain_head` in the caller's transaction: a rollback gives
 * the number back. A row deleted later still leaves a gap, as before. The same
 * function is the column's default, so there is one source of positions.
 *
 * Call ONLY with the audit-chain lock held (auditLog takes it first).
 */
async function nextChainPosition(tx: Pick<AuditTx, '$queryRaw'>): Promise<bigint> {
  const [row] = await tx.$queryRaw<Array<{ p: bigint }>>`SELECT next_audit_chain_position() AS p`;
  return BigInt(row.p);
}

export interface AuditEntry {
  userId?: string;
  userName?: string;
  userRole?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  beforeValue?: unknown;
  afterValue?: unknown;
  reason?: string;
  ipAddress?: string;
  userAgent?: string;
  sessionId?: string;
  signatureMeaning?: string;
  /**
   * Explicit event time for BACK-DATED manual records (Config → Filter Data
   * Management). Omit for everything else — the default is `new Date()`.
   *
   * Chain-safe: the same value is written to the row AND fed to the checksum
   * (`baseFields.timestamp`), and the hash chain is ordered by
   * `chain_position` (from audit_chain_head), not by time — so a row dated in the past
   * still links to the row physically before it. Do NOT use this to disguise
   * when an action was taken; it exists so a manually-entered record of a
   * real-world event carries that event's date.
   */
  timestamp?: Date | string;
  /**
   * id of the REAUTH_SUCCESS audit row (the electronic signature) this row was
   * written under. Normally NOT passed: `auditLog` reads it from the per-request
   * store the re-auth gate filled (lib/request-store.ts). Pass it explicitly
   * only when writing on behalf of a request from outside its async context.
   * Covered by the row checksum, so the link cannot be rewritten unnoticed.
   */
  signatureAuditId?: string;
}

/**
 * Actions that are emitted by background system processes (no human or
 * authenticated principal). NULL `userId` is allowed for these. Every other
 * action must carry a userId, enforced at runtime by `auditLog`.
 *
 * Delta-audit 2026-05-20 §C5 / May 16 §1.6 fix. Pre-fix the userId was
 * optional with no app-layer check; any state-changing action could be
 * recorded with no user attribution, violating § 11.10(e).
 *
 * If a new system-emitted action needs to skip the userId check, add it
 * here AND document why. Default is "userId required."
 */
const SYSTEM_AUDIT_ACTIONS = new Set<string>([
  'SYSTEM_BOOT',
  'SYSTEM_HEALTH_CHECK',
  'SYSTEM_SHUTDOWN',
  'MOSQUITTO_ACL_REFRESH',     // internal route fired by mqtt service refresh
  'PIPELINE_TRACE',             // ingestion stage traces
  'NOTIFICATION_DISPATCH',      // worker-emitted delivery audit
  'BACKUP_RETENTION_PRUNE',     // retention sweep
  'DLQ_OVERFLOW',               // dead-letter overflow
  'DEVIATION_OPENED',           // PM overdue sweep — auto-opens a deviation (no user when cron-fired)
  'DEVIATION_CLOSED',           // PM overdue sweep — auto-closes when filters cleaned (no user when cron-fired)
  'DEVIATION_OPEN_BLOCKED',     // PM overdue sweep — re-overdue task whose deviation row is already CLOSED (no user when cron-fired)
  'DEVIATION_UPDATED',          // PM overdue sweep — a deviation follows its visit's new date (no user when cron-fired)
  'STAGE_APPROVAL_SUPERSEDED',  // boot clean-up of approvals whose cycle ended (stage-approvals/supersede.ts, 2026-12-02); no user principal. The online close keeps the writer's identity.
]);

/**
 * Prisma transaction-client type. Anything that satisfies the Prisma
 * `Prisma.TransactionClient` interface — i.e., the `tx` parameter inside
 * a `prisma.$transaction(async (tx) => { ... })` callback — can be passed
 * to `auditLog` so the audit write joins the caller's transaction.
 */
export type AuditTx = Prisma.TransactionClient;

// Audit 2026-05-04 fix C3: Postgres advisory lock id used to serialize
// audit-trail writes so the hash chain stays monotonic across concurrent
// writers. The numeric id is arbitrary but must be stable. 7421151037n
// (= "AUDITCHN" if you squint at base32) — chosen for traceability + zero
// chance of collision with application-domain advisory locks.
const AUDIT_CHAIN_LOCK_ID = 7421151037n;

/**
 * Take the audit-chain lock in the caller's transaction (held until it commits or
 * rolls back). Re-entrant: auditLog() taking it again later in the same
 * transaction costs nothing.
 *
 * Exported 2026-12-02 (F-24) so a transaction that must lock audit_trail ROWS
 * takes the chain lock FIRST - the one lock order every audit-trail change uses.
 * Redact used to lock its rows (FOR UPDATE + UPDATE) and only then wait for the
 * chain lock inside auditLog, while hard delete holds the chain lock and then
 * needs `ALTER TABLE audit_trail` - opposite orders, so the two could deadlock.
 * The key lives here only.
 *
 * $executeRaw because pg_advisory_xact_lock returns void; $queryRaw expects rows
 * and Prisma's deserializer rejects the 'void' column type. A wait longer than
 * lock_timeout (lib/database-url.ts) is cancelled (55P03 -> 503 SERVICE_BUSY).
 */
export async function lockAuditChain(tx: Pick<AuditTx, '$executeRaw'>): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${AUDIT_CHAIN_LOCK_ID})`;
}

/**
 * audit_trail.signature_meaning is varchar(255), and many meanings quote a name
 * the user typed (AHU, filter, checklist, report title: up to 255 characters
 * each). An over-long meaning failed the INSERT and with it the audited action
 * (report reviews, 2026-10-21). Shortened from the MIDDLE, so the subject at the
 * start and the act at the end ("... approved") both survive; the full names
 * stay in the before/after values.
 */
export const SIGNATURE_MEANING_MAX = 255;
export function boundSignatureMeaning(meaning: string | undefined): string | undefined {
  if (meaning == null || meaning.length <= SIGNATURE_MEANING_MAX) return meaning ?? undefined;
  const keep = SIGNATURE_MEANING_MAX - 1; // one character for the ellipsis
  const head = Math.ceil(keep * 0.6);
  return `${meaning.slice(0, head)}…${meaning.slice(meaning.length - (keep - head))}`;
}

/**
 * Standalone audit logging function. Writes a chained audit row.
 *
 * Two modes:
 *   - **Standalone** (no `tx` arg) — opens its own `prisma.$transaction`
 *     and writes inside it. Use this only for ad-hoc / read-side audits
 *     where there's no business transaction to share.
 *   - **Transactional** (audit §1.1, 2026-05-16) — pass the caller's
 *     `tx` from inside `prisma.$transaction(async (tx) => { ... })`. The
 *     audit write joins the same transaction; if the business mutation
 *     rolls back, the audit row rolls back too. **This is the only mode
 *     that satisfies § 11.10(e) for mutation paths** — without it, a
 *     transient failure between the business commit and the standalone
 *     audit commit leaves state changed with no audit record.
 *
 * In both modes:
 *   1. `pg_advisory_xact_lock(AUDIT_CHAIN_LOCK_ID)` — serializes audit
 *      writes across all backends. Released on commit/rollback automatically.
 *      Re-entrant: acquiring the same lock twice from the same tx is a
 *      no-op (Postgres tracks per-tx hold count).
 *   2. SELECT the prior chain row's checksum (highest chain_position).
 *   3. Compute this row's checksum INCLUDING previousChecksum.
 *   4. INSERT the new row with both checksum + previous_checksum.
 *
 * Pre-chain rows (written before the C3 migration) carry previous_checksum
 * NULL. The first row written AFTER the migration becomes the chain
 * genesis — its previous_checksum is the checksum of the most recent
 * pre-chain row IF one exists, or NULL otherwise. That single bridge step
 * means a deletion of the last pre-chain row is detectable too.
 */
/** Returns the new row's id (used by the re-auth gate to publish the signature id). */
export async function auditLog(entry: AuditEntry, tx?: AuditTx): Promise<string> {
  // 21 CFR §11.10(e): every state-changing action must identify the
  // individual responsible. Reject calls that omit userId unless the
  // action is on the explicit system allow-list.
  if (!entry.userId && !SYSTEM_AUDIT_ACTIONS.has(entry.action)) {
    throw new Error(
      `audit.userId required for action='${entry.action}'. ` +
      `If this is a system-emitted action with no user principal, add it to ` +
      `SYSTEM_AUDIT_ACTIONS in apps/api/src/lib/audit.ts and document why.`,
    );
  }
  // Bounded once, before it is hashed or stored, so the checksum covers exactly
  // what is written (both the checksum payload and writeAuditRow read `entry`).
  entry = { ...entry, signatureMeaning: boundSignatureMeaning(entry.signatureMeaning) };
  // Back-dated manual records pass an explicit timestamp; everything else is
  // stamped now. One variable feeds BOTH the checksum payload and the INSERT,
  // so the two can never disagree.
  const timestamp = entry.timestamp ? new Date(entry.timestamp) : new Date();
  if (Number.isNaN(timestamp.getTime())) {
    throw new Error(`audit.timestamp is not a valid date for action='${entry.action}'`);
  }
  // WAPT-45 (2026-12-19, DECISIONS #105): a row the signed-in user writes in their own request records that request's
  // session when the caller left it off (PM review / approval, retirement, equipment groups ... did), so the row's
  // link to its signature can be held to the session as well. Only the requester's OWN rows (a row under another
  // name never takes this session) and never over a session the caller named. Resolved here, once, before both the
  // checksum fields and the INSERT read it.
  if (entry.sessionId == null) {
    const store = getRequestStore();
    if (store?.sessionId && store.username && entry.userId === store.username) entry = { ...entry, sessionId: store.sessionId };
  }
  const afterValueClean = entry.afterValue ? JSON.parse(JSON.stringify(entry.afterValue)) : undefined;
  const beforeValueClean = entry.beforeValue ? JSON.parse(JSON.stringify(entry.beforeValue)) : undefined;
  // Checksum field set (expanded 2026-07-04): cover EVERY persisted audit column so
  // beforeValue / reason / signatureMeaning (§11.50) / userRole / userName / ip /
  // agent / session are all inside the tamper-evidence envelope. Keys + values MUST
  // stay byte-identical to `expandedFields` in hash-chain.ts:verifyAuditChecksum.
  // Old rows keep verifying via that function's reduced fallback (no rewrite).
  const baseFields = {
    timestamp: timestamp.toISOString(),
    userId: entry.userId ?? undefined,
    userName: entry.userName ?? undefined,
    userRole: entry.userRole ?? undefined,
    action: entry.action,
    targetType: entry.targetType ?? undefined,
    targetId: entry.targetId ?? undefined,
    beforeValue: beforeValueClean,
    afterValue: afterValueClean,
    reason: entry.reason ?? undefined,
    ipAddress: entry.ipAddress ?? undefined,
    userAgent: entry.userAgent ?? undefined,
    sessionId: entry.sessionId ?? undefined,
    signatureMeaning: entry.signatureMeaning ?? undefined,
  } as Record<string, unknown>;

  // Electronic-signature link (2026-09-25). Included in the checksum ONLY when
  // present: every key in baseFields is hashed (undefined canonicalises to
  // null), so an always-present key would change the hash of every row and
  // invalidate the whole existing chain. Absent key = unsigned row = today's
  // formula, byte for byte. hash-chain.ts:verifyAuditChecksum mirrors this.
  const signatureAuditId = entry.signatureAuditId ?? getRequestStore()?.reauthAuditId;
  if (signatureAuditId) baseFields.signatureAuditId = signatureAuditId;

  if (tx) {
    // Transactional mode — write inside caller's tx.
    return writeAuditRow(tx, entry, timestamp, baseFields, beforeValueClean, afterValueClean, signatureAuditId ?? null);
  }
  // Standalone mode — open our own tx.
  return prisma.$transaction(async (txInner) => {
    return writeAuditRow(txInner, entry, timestamp, baseFields, beforeValueClean, afterValueClean, signatureAuditId ?? null);
  });

  // (operation-tracer per-action debug trace removed with data-ingestion removal.
  // To be re-implemented against filter_events / pm_executions in the
  // repurposed TraceSource framework — see runbook Section 14.)
}

async function writeAuditRow(
  tx: AuditTx,
  entry: AuditEntry,
  timestamp: Date,
  baseFields: Record<string, unknown>,
  beforeValueClean: unknown,
  afterValueClean: unknown,
  signatureAuditId: string | null,
): Promise<string> {
  // Acquire the advisory lock. Released automatically on tx commit/rollback.
  await lockAuditChain(tx);

  // Read the latest chain row's checksum to link this row to it.
  // Must stay `IS NOT NULL ... DESC`, never `DESC NULLS LAST`: the
  // chain_position index is ascending, so a backward scan yields NULLS FIRST
  // and `NULLS LAST` forced a full-table sort on EVERY audited write while the
  // chain lock was held — 1.4 s at 7.4M rows, past Prisma's 5 s transaction
  // timeout under load, so logins failed (2026-10-17 load test). Same row:
  // chain_position is BIGSERIAL and never NULL after the C3 backfill.
  const prior = await tx.$queryRaw<Array<{ checksum: string | null }>>`
    SELECT checksum
    FROM audit_trail
    WHERE chain_position IS NOT NULL
    ORDER BY chain_position DESC
    LIMIT 1
  `;
  const previousChecksum: string | null = prior[0]?.checksum ?? null;

  // Keyed (V3, HMAC) checksum when AUDIT_CHAIN_KEY is configured, else the
  // unkeyed V2 fallback so an un-keyed install still writes a valid chain.
  // checksum_version = 3 marks keyed rows; NULL marks legacy V2/V1 rows so the
  // verifier picks the right formula and never accepts unkeyed for a v3 row.
  const chainKey = getAuditChainKey();
  const checksum = chainKey
    ? computeChainedChecksumV3(baseFields, previousChecksum, chainKey)
    : computeChainedChecksumV2(baseFields, previousChecksum);
  const checksumVersion: number | null = chainKey ? 3 : null;

  // DB-08 part 2: the position comes from audit_chain_head in THIS transaction,
  // never from the column's sequence default (see nextChainPosition).
  const chainPosition = await nextChainPosition(tx);

  // Insert via raw SQL so we can write the new chain columns without
  // depending on a regenerated Prisma client (the dev server may be
  // holding the engine DLL when migration runs).
  const inserted = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO audit_trail (
      chain_position,
      timestamp, user_id, user_name, user_role, action,
      target_type, target_id, before_value, after_value,
      reason, ip_address, user_agent, session_id,
      checksum, previous_checksum, signature_meaning, checksum_version,
      signature_audit_id
    ) VALUES (
      ${chainPosition},
      ${timestamp},
      ${entry.userId ?? null},
      ${entry.userName ?? null},
      ${entry.userRole ?? null},
      ${entry.action},
      ${entry.targetType ?? null},
      ${entry.targetId ?? null},
      ${beforeValueClean ? JSON.stringify(beforeValueClean) : null}::jsonb,
      ${afterValueClean ? JSON.stringify(afterValueClean) : null}::jsonb,
      ${entry.reason ?? null},
      ${entry.ipAddress ?? null},
      ${entry.userAgent ?? null},
      ${entry.sessionId ?? null},
      ${checksum},
      ${previousChecksum},
      ${entry.signatureMeaning ?? null},
      ${checksumVersion},
      ${signatureAuditId}::uuid
    )
    RETURNING id
  `;
  return inserted[0]?.id ?? '';
}
