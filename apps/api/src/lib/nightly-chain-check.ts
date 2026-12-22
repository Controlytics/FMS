/**
 * WAPT-46 (WAPT review 2026-12-15, operator 2026-12-22 "A", DECISIONS #106): the audit trail is checked on its own,
 * every night, and the Super Admin is told when it is not intact.
 *
 * Before this, nothing checked the live audit trail: `GET /api/audit/verify-chain` has no button in the web app and
 * the API docs page is off on a customer server, so a record changed or removed at the database level stayed unseen
 * until someone thought to look. This job walks the WHOLE trail through the one shared walk (`checkWholeChain`,
 * lib/whole-chain-check.ts) and keeps the result.
 *
 * Rules:
 *  - "Intact" is the Verify Chain rule exactly: no counted anomaly AND no row without a chain position
 *    (`chainCheckIntact`; `checkWholeChain`'s own `intact` leaves the unchained rows out, because the restore tool
 *    counts them itself). Notes (a Super Admin's recorded edit / deletion, LEGACY_*, a partially verified
 *    redaction) never raise the warning.
 *  - The result is kept in system_config `audit-chain-check` with the newest record it checked (position, id,
 *    checksum). A result is shown only while that record is still the same: after a restore, or if that record was
 *    changed or removed, the dashboard says the trail changed since the check instead of repeating the old verdict.
 *    The row travels in backups; the same rule keeps a restored copy honest.
 *  - A run that fails (a statement or lock limit, a restore) keeps the previous result. A walk that overlapped an
 *    in-app restore (`whileAuditTrailIsReplaced`, wrapped around both restore entry points) is thrown away. The
 *    server restore tool runs with the API stopped, so it cannot overlap; the start-up run below covers it.
 *  - One in-app notification to the Super Admins when a NEW break appears (not again each night for the same
 *    break), type SYSTEM_ERROR (no new enum value, no migration). The security log gets an error line on every run
 *    that is not intact.
 *  - It changes no record: only its own result row.
 */
import { createHash } from 'node:crypto';
import { prisma } from './prisma.js';
import { getLogger } from './logger.js';
import { AppError } from './errors.js';
import { checkWholeChain, type WholeChainCheck } from './whole-chain-check.js';
import { notifyAfterCommit } from './notify-after-commit.js';

export const AUDIT_CHAIN_CHECK_CONFIG_KEY = 'audit-chain-check';

/** The nightly check also runs at start when its last result is older than this (a server off at night). */
export const CHAIN_CHECK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** At most this many problem positions are kept with the result (the counts per kind are always complete). */
const KEPT_PROBLEM_POSITIONS = 20;

const servicesLog = getLogger('audit-chain-check', 'services');
const securityLog = getLogger('audit-chain-check', 'security');

/** Plain words for each counted kind (the dashboard shows them). Kinds not listed show their code. */
export const CHAIN_PROBLEM_LABELS: Readonly<Record<string, string>> = {
  PER_ROW_CHECKSUM_MISMATCH: 'Records whose content no longer matches their seal',
  CHAIN_LINK_MISMATCH: 'Records whose link to the record before them is broken',
  CHAIN_POSITION_GAP: 'Records missing from the middle of the chain',
  KEYED_ERA_DOWNGRADE: 'Records sealed without the server key where the key is required',
  REDACTION_UNRECORDED: 'Redacted records with no record of their redaction',
  REDACTED_ROW_MISMATCH: 'Redacted records that differ from the record of their redaction',
  REDACTION_RECORD_INVALID: 'Redaction records that fail their own seal',
  REDACTION_RECORD_UNTRUSTED: 'Redacted records whose redaction record cannot be trusted (written before 2026-07-04)',
  UNCHAINED_ROW: 'Records outside the chain (no chain position)',
  CHAIN_START_MISSING: 'The oldest records are missing',
  CHAIN_TAIL_MISSING: 'The newest records are missing',
  SIGNATURE_LINK_INVALID: 'Signed records that do not point to their own signature',
  EDITED_WITH_RECORD: 'Records a Super Admin edited, checked against the record of the edit',
  DELETED_WITH_RECORD: 'Records a Super Admin deleted, checked against the record of the deletion',
  REDACTION_PARTIALLY_VERIFIED: 'Redacted records checked against an older, shorter redaction record',
  LEGACY_V1_KEY_ORDER: 'Old (version 1) records verified after re-ordering their fields',
  LEGACY_V1_KEY_ORDER_UNVERIFIABLE: 'Old (version 1) records whose field order cannot be re-checked',
};
export const chainProblemLabel = (kind: string): string => CHAIN_PROBLEM_LABELS[kind] ?? kind;

export interface StoredChainCheck {
  version: 1;
  checkedAt: string;
  durationSeconds: number;
  intact: boolean;
  /** Counted anomalies + rows with no chain position. */
  problemCount: number;
  totalRows: number;
  /** The newest record the walk checked; the result describes the trail up to it. */
  highestPosition: number | null;
  headId: string | null;
  headChecksum: string | null;
  problems: Array<{ kind: string; count: number }>;
  notes: Array<{ kind: string; count: number }>;
  firstProblems: Array<{ position: number | null; kind: string }>;
  /** Identifies this set of problems, so the same break is notified once. Null when intact. */
  fingerprint: string | null;
}

export type ChainCheckState = 'NOT_CHECKED' | 'INTACT' | 'PROBLEMS' | 'CHANGED_SINCE_CHECK';

const isCounted = (a: { kind: string; informational: boolean }) => !a.informational && !a.kind.startsWith('LEGACY_');

/** The Verify Chain rule (lib/audit-verify.ts: `unchainedRows === 0 && every anomaly informational`). */
export function chainCheckIntact(r: Pick<WholeChainCheck, 'tamperingCount' | 'nullPositionRows'>): boolean {
  return r.tamperingCount === 0 && r.nullPositionRows === 0;
}

/** What is kept of one walk (pure, so the rule is tested without a database). */
export function summariseChainCheck(
  r: WholeChainCheck,
  head: { id: string; checksum: string } | null,
  checkedAt: Date,
): StoredChainCheck {
  const problems: Array<{ kind: string; count: number }> = [];
  const notes: Array<{ kind: string; count: number }> = [];
  for (const [kind, count] of Object.entries(r.anomaliesByKind)) {
    // A kind is counted or not as a whole (audit-verify.ts marks it per kind), so the first listed one decides.
    const sample = r.anomalies.find((a) => a.kind === kind);
    const counted = sample ? isCounted(sample) : !kind.startsWith('LEGACY_');
    (counted ? problems : notes).push({ kind, count });
  }
  if (r.nullPositionRows > 0) problems.push({ kind: 'UNCHAINED_ROW', count: r.nullPositionRows });
  problems.sort((a, b) => a.kind.localeCompare(b.kind));
  notes.sort((a, b) => a.kind.localeCompare(b.kind));
  const countedListed = r.anomalies.filter(isCounted);
  const firstProblems = countedListed
    .map((a) => ({ position: a.position == null ? null : Number(a.position), kind: a.kind }))
    .sort((a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER))
    .slice(0, KEPT_PROBLEM_POSITIONS);
  const intact = chainCheckIntact(r);
  const fingerprint = intact ? null : createHash('sha256').update(JSON.stringify({
    problems,
    listed: countedListed.map((a) => `${a.position ?? ''}:${a.id}:${a.kind}`).sort(),
  })).digest('hex');
  return {
    version: 1,
    checkedAt: checkedAt.toISOString(),
    durationSeconds: r.seconds,
    intact,
    problemCount: r.tamperingCount + r.nullPositionRows,
    totalRows: r.totalRows,
    highestPosition: r.highestPosition,
    headId: head?.id ?? null,
    headChecksum: head?.checksum ?? null,
    problems,
    notes,
    firstProblems,
    fingerprint,
  };
}

/** Tell the Super Admins? Only when the trail is not intact and this set of problems was not the last one kept. */
export function isNewBreak(current: StoredChainCheck, previous: StoredChainCheck | null): boolean {
  if (current.intact) return false;
  return !previous || previous.intact || previous.fingerprint !== current.fingerprint;
}

// ── In-app restores ─────────────────────────────────────────────────────────────────────────────────────────────
let replacing = 0;
let replaceGeneration = 0;

/**
 * Wraps an in-app restore (JSON / BAK and .dump, modules/backup/backup.service.ts). A check that starts during one is
 * refused, and a check that overlapped one is thrown away: its windows may have read the old trail and the new one.
 */
export async function whileAuditTrailIsReplaced<T>(fn: () => Promise<T>): Promise<T> {
  replacing++;
  replaceGeneration++;
  try {
    return await fn();
  } finally {
    replacing--;
    replaceGeneration++;
  }
}

// ── Stored result ───────────────────────────────────────────────────────────────────────────────────────────────
function parseStored(v: unknown): StoredChainCheck | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Partial<StoredChainCheck>;
  if (o.version !== 1 || typeof o.checkedAt !== 'string' || typeof o.intact !== 'boolean') return null;
  return o as StoredChainCheck;
}

export async function readStoredChainCheck(): Promise<StoredChainCheck | null> {
  const row = await prisma.systemConfig.findUnique({ where: { configKey: AUDIT_CHAIN_CHECK_CONFIG_KEY } });
  return parseStored(row?.configValue);
}

async function saveChainCheck(result: StoredChainCheck): Promise<void> {
  await prisma.systemConfig.upsert({
    where: { configKey: AUDIT_CHAIN_CHECK_CONFIG_KEY },
    create: { configKey: AUDIT_CHAIN_CHECK_CONFIG_KEY, configValue: result as object, configType: 'system', requiresReauth: false, updatedBy: 'system' },
    update: { configValue: result as object, updatedBy: 'system', updatedAt: new Date() },
  });
}

async function readRowAt(position: number): Promise<{ id: string; checksum: string } | null> {
  const rows = await prisma.$queryRaw<Array<{ id: string; checksum: string }>>`
    SELECT id::text AS id, checksum FROM audit_trail WHERE chain_position = ${BigInt(position)}`;
  return rows[0] ?? null;
}

/** Is the stored result still about this trail (its newest checked record unchanged)? */
async function stillDescribesTrail(stored: StoredChainCheck): Promise<boolean> {
  if (stored.highestPosition == null || stored.headId == null) return true; // nothing was checked
  const row = await readRowAt(stored.highestPosition);
  return !!row && row.id === stored.headId && row.checksum === stored.headChecksum;
}

export interface ChainCheckStatus {
  state: ChainCheckState;
  /** True for PROBLEMS and CHANGED_SINCE_CHECK: the dashboard shows a banner. */
  warning: boolean;
  result: StoredChainCheck | null;
}

export async function chainCheckStatus(): Promise<ChainCheckStatus> {
  const result = await readStoredChainCheck();
  if (!result) return { state: 'NOT_CHECKED', warning: false, result: null };
  if (!(await stillDescribesTrail(result))) return { state: 'CHANGED_SINCE_CHECK', warning: true, result };
  return result.intact
    ? { state: 'INTACT', warning: false, result }
    : { state: 'PROBLEMS', warning: true, result };
}

/** At start: run when there is no result, it no longer describes the trail, or it is more than a day old. */
export async function chainCheckDueAtStart(now = new Date()): Promise<boolean> {
  const { state, result } = await chainCheckStatus();
  if (state === 'NOT_CHECKED' || state === 'CHANGED_SINCE_CHECK' || !result) return true;
  const age = now.getTime() - Date.parse(result.checkedAt);
  return !(age >= 0 && age <= CHAIN_CHECK_MAX_AGE_MS);
}

// ── The job ─────────────────────────────────────────────────────────────────────────────────────────────────────
export async function runNightlyChainCheck(): Promise<{ intact: boolean; problemCount: number; totalRows: number; seconds: number; notified: boolean }> {
  if (replacing > 0) {
    throw new AppError(409, 'RESTORE_RUNNING', 'A database restore is running, so the audit trail was not checked. It is checked again at the next run.');
  }
  const generation = replaceGeneration;
  const walk = await checkWholeChain();
  if (replacing > 0 || generation !== replaceGeneration) {
    throw new AppError(409, 'RESTORE_DURING_CHECK', 'A database restore ran during the check, so its result was not kept. Run the check again.');
  }
  const head = walk.highestPosition == null ? null : await readRowAt(walk.highestPosition);
  const result = summariseChainCheck(walk, head, new Date());
  const previous = await readStoredChainCheck().catch(() => null);
  await saveChainCheck(result);

  let notified = false;
  if (result.intact) {
    servicesLog.info({ totalRows: result.totalRows, highestPosition: result.highestPosition, seconds: result.durationSeconds, notes: result.notes },
      `Audit trail check: intact (${result.totalRows} records, up to position ${result.highestPosition ?? 'none'}).`);
  } else {
    securityLog.error({ problemCount: result.problemCount, problems: result.problems, firstProblems: result.firstProblems, highestPosition: result.highestPosition },
      `Audit trail check: NOT intact. ${result.problemCount} problem(s): ${result.problems.map((p) => `${p.kind}=${p.count}`).join(', ')}.`);
    if (isNewBreak(result, previous)) {
      notified = await notifyAfterCommit({
        type: 'SYSTEM_ERROR',
        forRole: 'SUPER_ADMIN',
        title: 'The audit trail check found a problem',
        message: `The audit trail check found ${result.problemCount} problem${result.problemCount === 1 ? '' : 's'} in the audit trail: `
          + `${result.problems.map((p) => `${chainProblemLabel(p.kind)} (${p.count})`).join('; ')}. `
          + 'The dashboard shows the details. Ask your FMS support to look at them.',
        metadata: { source: 'audit_chain_check', problemCount: result.problemCount, problems: result.problems, firstProblems: result.firstProblems },
        createdBy: 'system',
      });
    }
  }
  return { intact: result.intact, problemCount: result.problemCount, totalRows: result.totalRows, seconds: result.durationSeconds, notified };
}
