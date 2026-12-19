import { prisma } from '../../lib/prisma.js';
import { liftQueryTimeouts, readWithoutQueryTimeouts, withoutQueryTimeouts } from '../../lib/query-timeouts.js';
import { AppError } from '../../lib/errors.js';
import { userIdClashesInBackup } from './schema-guards.js';
import { readSchemaGuards, assertRestoreKeepsGuards } from './required-schema.js';
import type { BackupData } from './backup.helpers.js';
import { getModuleLogger } from '../../lib/logger.js';
import { bumpAllCacheVersions } from '../../lib/reference-list-cache.js';
import { auditLog, lockAuditChain, type AuditEntry } from '../../lib/audit.js';
import { endAllSessionsAfterRestore } from './end-sessions.js';
import { liveAuditCopiesToKeepFromBackup } from './live-audit-copies.js';

const restoreLog = getModuleLogger('backup');

// ---------------------------------------------------------------------------
// Safe-identifier guard (audit S-14)
// ---------------------------------------------------------------------------

/**
 * Validate any PostgreSQL identifier (table or column name) that gets
 * interpolated into $queryRawUnsafe / $executeRawUnsafe.  Names are sourced
 * from pg_tables and pg_attribute — not user input — so the chance of an
 * unsafe name is near-zero, but guarding here makes the safe-API contract
 * explicit and protects against any future change in how getAllTables() is
 * built.
 *
 * The regex follows PostgreSQL unquoted identifier rules: starts with a
 * letter or underscore, followed by up to 62 letters, digits, or underscores
 * (63 chars total = PG's NAMEDATALEN - 1).
 */
export function assertSafeIdentifier(name: string): void {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(name)) {
    throw new Error(`Refusing to use unsafe SQL identifier: ${JSON.stringify(name)}`);
  }
}

// ---------------------------------------------------------------------------
// Dynamic table discovery
// ---------------------------------------------------------------------------

/**
 * Tables that should not be backed up/restored (Prisma internals, etc.).
 * `cache_versions` (2026-12-03, P-1) is derived state: the change counters of the shared reference-list
 * cache. A restore moves them on itself (bumpAllCacheVersions below); carrying them in a backup would
 * only make every backup taken before 2026-12-03 "incomplete" (BACKUP_INCOMPLETE) for a table that holds
 * no record.
 * `audit_chain_head` (2026-12-10, DB-08 part 2) is derived too: the last audit chain position, which every
 * restore sets from the restored trail (resyncSequencesAfterRestore). Not truncated, not backed up.
 */
const EXCLUDED_TABLES = new Set(['_prisma_migrations', 'cache_versions', 'audit_chain_head']);

/**
 * List every user table in the public schema at call time.
 * Returned in FK-safe insert order (parent tables before children).
 * The reverse of this order is FK-safe for delete/truncate.
 */
export async function getAllTables(): Promise<string[]> {
  const rows = await prisma.$queryRawUnsafe<{ tablename: string }[]>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
  );
  const tables = rows
    .map(r => r.tablename)
    .filter(name => !EXCLUDED_TABLES.has(name));

  const fks = await getForeignKeys(tables);
  return topologicalSort(tables, fks);
}

/** For each table, list the tables it references via foreign keys. */
async function getForeignKeys(tables: string[]): Promise<Record<string, string[]>> {
  const rows = await prisma.$queryRawUnsafe<{ table_name: string; referenced_table: string }[]>(
    `
    SELECT tc.table_name, ccu.table_name AS referenced_table
    FROM information_schema.table_constraints tc
    JOIN information_schema.constraint_column_usage ccu
      ON tc.constraint_name = ccu.constraint_name
     AND tc.table_schema = ccu.table_schema
    WHERE tc.constraint_type = 'FOREIGN KEY'
      AND tc.table_schema = 'public'
    `,
  );
  const tableSet = new Set(tables);
  const deps: Record<string, string[]> = {};
  for (const t of tables) deps[t] = [];
  for (const r of rows) {
    if (r.table_name === r.referenced_table) continue; // self-reference handled separately
    if (!tableSet.has(r.table_name) || !tableSet.has(r.referenced_table)) continue;
    if (!deps[r.table_name].includes(r.referenced_table)) {
      deps[r.table_name].push(r.referenced_table);
    }
  }
  return deps;
}

/** Find nullable self-referencing FK columns (must be NULLed on first insert, set in a second pass). */
async function getSelfRefColumns(tables: string[]): Promise<Record<string, string[]>> {
  const rows = await prisma.$queryRawUnsafe<{ table_name: string; column_name: string; is_nullable: string }[]>(
    `
    SELECT kcu.table_name, kcu.column_name, c.is_nullable
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON tc.constraint_name = kcu.constraint_name
     AND tc.table_schema = kcu.table_schema
    JOIN information_schema.constraint_column_usage ccu
      ON tc.constraint_name = ccu.constraint_name
     AND tc.table_schema = ccu.table_schema
    JOIN information_schema.columns c
      ON c.table_schema = kcu.table_schema
     AND c.table_name = kcu.table_name
     AND c.column_name = kcu.column_name
    WHERE tc.constraint_type = 'FOREIGN KEY'
      AND tc.table_schema = 'public'
      AND tc.table_name = ccu.table_name
    `,
  );
  const tableSet = new Set(tables);
  const result: Record<string, string[]> = {};
  for (const r of rows) {
    if (!tableSet.has(r.table_name)) continue;
    if (r.is_nullable !== 'YES') continue; // non-nullable self-refs can't be NULLed; give up on those
    if (!result[r.table_name]) result[r.table_name] = [];
    if (!result[r.table_name].includes(r.column_name)) {
      result[r.table_name].push(r.column_name);
    }
  }
  return result;
}

/**
 * Kahn's algorithm — returns tables ordered so every table appears AFTER all
 * tables it depends on. Tables in self-referential or cyclic FK groups end up
 * in the trailing block; FK bypass during restore handles those safely.
 */
function topologicalSort(tables: string[], deps: Record<string, string[]>): string[] {
  const remaining = new Set(tables);
  const sorted: string[] = [];

  while (remaining.size > 0) {
    const ready = [...remaining].filter(t => deps[t].every(d => !remaining.has(d)));
    if (ready.length === 0) {
      // Cycle — append whatever is left in stable order
      sorted.push(...[...remaining].sort());
      break;
    }
    ready.sort();
    for (const t of ready) {
      sorted.push(t);
      remaining.delete(t);
    }
  }
  return sorted;
}

// ---------------------------------------------------------------------------
// Fetch all data (raw SQL, snake_case table + column names)
// ---------------------------------------------------------------------------

/**
 * Walk a row object and stringify any BigInt values in place.
 *
 * Audit 2026-05-04 fix C3 added a BIGSERIAL chain_position column on
 * audit_trail; the pg driver returns BIGSERIAL as native BigInt which
 * JSON.stringify (used by every export format + by Fastify's serializer
 * + by computeBackupChecksum) cannot serialize. Stringifying at the
 * source keeps every downstream consumer JSON-clean without scattering
 * replacers across each call site.
 *
 * Stringify is the safest representation: numbers > 2^53 lose precision
 * if cast to Number; strings preserve full bigint width and Postgres
 * accepts the textual form on insert (cast back to bigint by the column).
 */
function stringifyBigInts(rows: Record<string, any>[]): Record<string, any>[] {
  for (const row of rows) {
    for (const k of Object.keys(row)) {
      const v = row[k];
      if (typeof v === 'bigint') row[k] = v.toString();
    }
  }
  return rows;
}

/**
 * Sentinel placed in `password_hash` / `password_history_hashes` columns when
 * a backup is generated through the application-layer export endpoint. The
 * string is intentionally NOT a valid bcrypt hash, so `bcrypt.compare()`
 * will fail for any operator login attempt against a restored row — users
 * must go through password-reset to regain access.
 *
 * The restore path checks for this sentinel and (currently) accepts the
 * row as-is, deferring credential re-issue to the SUPER_ADMIN via the
 * Reset Requests workflow. A future enhancement could auto-create a
 * reset-request row per stripped user during restore.
 */
const PASSWORD_STRIPPED_SENTINEL = '__BACKUP_STRIPPED__';

/**
 * Audit §1.11 (2026-05-16). Strip bcrypt password hashes from `users` row
 * exports before they leave the application boundary. Without this, every
 * application-layer backup (JSON / BAK / SQL / CSV) carried the full
 * bcrypt hash of every operator + admin password — an offline cracker
 * against a leaked backup recovers any credential. § 11.10(d) violation
 * if reproduced.
 *
 * Operators who legitimately need a credential-preserving backup must
 * use `pg_dump` directly with DB-owner privileges — that path is
 * out-of-band and audit-trailed at the OS level.
 */
function stripSensitiveColumns(table: string, rows: Record<string, any>[]): Record<string, any>[] {
  if (table === 'users') {
    for (const row of rows) {
      if ('password_hash' in row) row.password_hash = PASSWORD_STRIPPED_SENTINEL;
    }
    return rows;
  }
  // The `password_history` TABLE is not the `users.password_history_hashes`
  // COLUMN handled above — it's a separate model, and the early `table !==
  // 'users'` return used to let every historic bcrypt hash out in the clear.
  // Cracking those recovers a user's previous passwords, which under a
  // reuse-forbidding policy strongly predict the current one. §11.10(d).
  if (table === 'password_history') {
    for (const row of rows) {
      if ('password_hash' in row) row.password_hash = PASSWORD_STRIPPED_SENTINEL;
    }
    return rows;
  }
  return rows;
}

/**
 * Per-table row cap. Closes the immediate failure mode of May 16 §1.9 /
 * delta-audit C6 — the current backup pipeline loads every table into
 * memory then builds 2-4 copies (JSON.stringify, gzipSync, SQL string
 * concatenation). With a 1.5 GB Node heap that OOMs silently at ~3M
 * audit_trail rows.
 *
 * Until the proper streaming-to-temp-file rewrite lands, this guard
 * fails the export early with a clear error code instead of OOMing
 * mid-stream. Operators with larger DBs must use `pg_dump` directly
 * (out-of-band, OS-level credentials, audited via OS journaling) until
 * the streaming refactor ships.
 *
 * Cap is the per-table row count, NOT total bytes — far easier to
 * compute and a good proxy. Configurable via BACKUP_MAX_ROWS_PER_TABLE
 * env var (default 500k). Set to 0 to disable the guard (NOT recommended
 * in production).
 */
const BACKUP_MAX_ROWS_PER_TABLE = (() => {
  const v = process.env.BACKUP_MAX_ROWS_PER_TABLE;
  if (!v) return 500_000;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : 500_000;
})();

export class BackupTooLargeError extends Error {
  constructor(public readonly table: string, public readonly rowCount: number, public readonly limit: number) {
    super(
      `Backup blocked: table "${table}" has ${rowCount.toLocaleString()} rows ` +
      `(per-table limit ${limit.toLocaleString()}). The current backup pipeline ` +
      `loads everything into memory and will OOM at this size. ` +
      `Use pg_dump out-of-band, or raise BACKUP_MAX_ROWS_PER_TABLE after the ` +
      `streaming refactor lands (May 16 §1.9 / delta-audit C6).`,
    );
    this.name = 'BackupTooLargeError';
  }
}

/**
 * Every ARRAY column in the public schema, mapped table → column → ELEMENT type
 * name (e.g. `notification_rules.event_types` → `NotificationEventType`).
 *
 * The plain-SQL exporter needs this because a JS array reaches `escapeSqlValue`
 * as a plain object and was emitted as `'[...]'::jsonb`. Postgres then refuses
 * the INSERT with SQLSTATE 42804 — `column "event_types" is of type
 * "NotificationEventType"[] but expression is of type jsonb` — which aborts the
 * transaction and rolls the ENTIRE restore back. Knowing the real element type
 * lets us emit `'{...}'::"NotificationEventType"[]` instead.
 *
 * `udt_name` for an array column is the element type prefixed with `_`
 * (PostgreSQL's internal convention), so the leading underscore is stripped.
 * The name is returned unquoted; the caller quotes it, which matters here
 * because the enum types are CamelCase and therefore case-sensitive.
 */
export async function getArrayColumns(): Promise<Record<string, Record<string, string>>> {
  const rows = await prisma.$queryRawUnsafe<Array<{ table_name: string; column_name: string; udt_name: string }>>(
    `SELECT table_name, column_name, udt_name
       FROM information_schema.columns
      WHERE table_schema = 'public' AND data_type = 'ARRAY'`,
  );
  const out: Record<string, Record<string, string>> = {};
  for (const r of rows) {
    const element = r.udt_name.startsWith('_') ? r.udt_name.slice(1) : r.udt_name;
    (out[r.table_name] ??= {})[r.column_name] = element;
  }
  return out;
}

/** Self-referencing FK columns per table — exported for the SQL writer. */
export async function getSelfReferencingColumns(): Promise<Record<string, string[]>> {
  return getSelfRefColumns(await getAllTables());
}

/**
 * Server major version (e.g. 18) — pg_dump must be at least this new.
 *
 * `SHOW server_version` answers in a column NAMED `server_version`. This read
 * `rows[0].v` until 2026-10-21 (D5): always undefined, so '' → 0, which disarmed
 * assertPgDumpVersion (no pg_dump is older than 0) and wrote `serverMajor: 0`
 * into every dump BACKUP_CREATED audit row. An unreadable answer now throws
 * rather than guessing.
 */
export async function getServerMajorVersion(): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<Array<{ server_version?: string }>>(`SHOW server_version`);
  const raw = String(rows[0]?.server_version ?? '');
  // "18.3", "17.6 (Ubuntu 17.6-1.pgdg24.04+1)", "18beta1" → the leading digits
  const match = /^\s*(\d+)/.exec(raw);
  const major = match ? Number(match[1]) : NaN;
  if (!Number.isFinite(major) || major <= 0) {
    throw new Error(`Could not parse PostgreSQL server_version from "${raw}".`);
  }
  return major;
}

/**
 * Empty the public schema so a custom-format archive can be restored into a
 * genuinely clean target.
 *
 * Why not `pg_restore --clean --if-exists`: it provably fails on THIS schema.
 * --clean emits `DROP INDEX IF EXISTS public.quality_notifications_qnn_key`,
 * but that index backs a UNIQUE CONSTRAINT, and PostgreSQL refuses to drop it
 * independently ("...requires it. HINT: You can drop constraint ... instead").
 * Under --single-transaction that one error aborts the whole restore; without
 * it, you get a half-dropped database that reports success. Dropping the schema
 * outright sidesteps the entire dependency-ordering problem.
 *
 * The archive recreates the extensions (ltree, pgcrypto) itself — verified via
 * `pg_restore -l`, which lists both — so dropping them here is safe.
 */
export async function resetPublicSchema(): Promise<void> {
  // One transaction with the database time limits lifted (2026-12-02,
  // lib/query-timeouts.ts): DROP ... CASCADE must lock every table, and a 6 s
  // lock_timeout would fail a restore - and the rollback that reuses this reset -
  // whenever a read is running. Atomic too: no half-reset schema.
  await withoutQueryTimeouts(
    prisma.$executeRawUnsafe(`DROP SCHEMA public CASCADE`),
    prisma.$executeRawUnsafe(`CREATE SCHEMA public`),
  );
}

/**
 * Every schema a .dump restore parks the audit trail in, by name: `digilog_keep_<hex>`
 * (one per run), or the fixed `digilog_keep` versions before 2026-10-22 used.
 */
export async function listParkSchemas(): Promise<string[]> {
  const rows = await prisma.$queryRawUnsafe<Array<{ nspname: string }>>(
    `SELECT nspname::text AS nspname FROM pg_namespace
      WHERE nspname = 'digilog_keep' OR nspname ~ '^digilog_keep_[0-9a-f]+$'
      ORDER BY nspname`,
  );
  return rows.map((r) => r.nspname);
}

/**
 * Drop every park schema except those named in `keep`. Each is a full, mutable,
 * unchained copy of the trail, so none may outlive a successful restore — this
 * run's, an earlier run's once its rows are carried over, and any an older archive
 * carried in with it.
 */
export async function dropParkSchemas(keep: string[] = []): Promise<string[]> {
  const dropped = (await listParkSchemas()).filter((name) => !keep.includes(name));
  for (const name of dropped) {
    assertSafeIdentifier(name);
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
  }
  return dropped;
}

/**
 * Snapshot of which user triggers are currently enabled, so a restore can put
 * them back EXACTLY as it found them rather than blanket-enabling everything
 * (which would silently arm a trigger an operator had deliberately disabled).
 */
export async function getUserTriggerState(): Promise<Array<{ table: string; trigger: string; enabled: boolean }>> {
  const rows = await prisma.$queryRawUnsafe<Array<{ relname: string; tgname: string; tgenabled: string }>>(
    `SELECT c.relname::text AS relname, t.tgname::text AS tgname, t.tgenabled::text AS tgenabled
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE NOT t.tgisinternal AND n.nspname = 'public'`,
  );
  // tgenabled: 'O' = enabled (origin), 'D' = disabled, 'R'/'A' = replica/always.
  return rows.map(r => ({ table: r.relname, trigger: r.tgname, enabled: r.tgenabled !== 'D' }));
}

/**
 * Each public table's columns in ordinal order, flagged when the column is a
 * timestamptz, for the export SELECT below.
 */
async function getExportColumns(): Promise<Record<string, Array<{ name: string; timestamptz: boolean }>>> {
  const rows = await prisma.$queryRawUnsafe<Array<{ table_name: string; column_name: string; data_type: string }>>(
    `SELECT table_name, column_name, data_type
       FROM information_schema.columns
      WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position`,
  );
  const out: Record<string, Array<{ name: string; timestamptz: boolean }>> = {};
  for (const r of rows) {
    (out[r.table_name] ??= []).push({ name: r.column_name, timestamptz: r.data_type === 'timestamp with time zone' });
  }
  return out;
}

/**
 * The export reads a timestamptz as ISO-8601 UTC text, never as a JS Date
 * (D-DB-5, 2026-10-22). A Date holds milliseconds only, so a value written by
 * Postgres itself (`now()`, a column default) lost its last three digits in
 * every JSON / BAK / SQL / CSV backup, and the restore wrote the shortened
 * value back: 1,522 values changed on a round trip of the go-live copy.
 *
 * A value with no finer part than milliseconds is rendered exactly as
 * `Date.toISOString()` rendered it (`…:40.965Z`), so app-written values, the
 * audit checksums computed over that string, and every older backup file are
 * unchanged. Only a value that has microseconds gets six digits (`…:40.188630Z`).
 */
function isoTimestampColumn(column: string): string {
  const c = `"${column}"`;
  return `CASE WHEN ${c} IS NULL THEN NULL`
    + ` WHEN NOT isfinite(${c}) THEN ${c}::text`
    + ` WHEN EXTRACT(MICROSECONDS FROM ${c})::bigint % 1000 = 0`
    + ` THEN to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
    + ` ELSE to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS ${c}`;
}

/** `*` for a table with no timestamptz column; otherwise every column, in order. */
function selectList(columns: Array<{ name: string; timestamptz: boolean }> | undefined): string {
  if (!columns || !columns.some((col) => col.timestamptz)) return '*';
  return columns.map((col) => {
    assertSafeIdentifier(col.name);
    return col.timestamptz ? isoTimestampColumn(col.name) : `"${col.name}"`;
  }).join(', ');
}

export async function fetchAllTablesRaw(): Promise<Record<string, Record<string, any>[]>> {
  const tables = await getAllTables();

  // Pre-flight size guard — fail fast before allocating gigabytes.
  //
  // Every whole-table count and read below runs with the database time limits
  // lifted (2026-12-02, lib/query-timeouts.ts): a full backup is a legitimate long
  // job, bounded by BACKUP_MAX_ROWS_PER_TABLE, and a 30 s statement_timeout would
  // cut a large table's read half-way through an export.
  if (BACKUP_MAX_ROWS_PER_TABLE > 0) {
    for (const table of tables) {
      assertSafeIdentifier(table);
      const countRows = await readWithoutQueryTimeouts(prisma.$queryRawUnsafe<Array<{ c: bigint }>>(
        `SELECT COUNT(*)::bigint AS c FROM "${table}"`,
      ));
      const n = Number(countRows[0]?.c ?? 0n);
      if (n > BACKUP_MAX_ROWS_PER_TABLE) {
        throw new BackupTooLargeError(table, n, BACKUP_MAX_ROWS_PER_TABLE);
      }
    }
  }

  const columns = await getExportColumns();
  const result: Record<string, Record<string, any>[]> = {};
  for (const table of tables) {
    assertSafeIdentifier(table);
    const orderClause = table === 'audit_trail' ? ' ORDER BY id ASC' : '';
    const rows = await readWithoutQueryTimeouts(prisma.$queryRawUnsafe(
      `SELECT ${selectList(columns[table])} FROM "${table}"${orderClause}`,
    )) as Record<string, any>[];
    result[table] = stripSensitiveColumns(table, stringifyBigInts(rows));
  }
  return result;
}

// ---------------------------------------------------------------------------
// Restore — dynamic; truncates everything and inserts in FK-safe topological
// order, with a second pass for nullable self-referencing columns.
// ---------------------------------------------------------------------------

/** Aggregate outcome of a chain walk over a backup's audit_trail rows. */
export interface BackupChainReport {
  totalRows: number;
  preChainRows: number;
  chainedRows: number;
  /** Rows whose stored checksum does not match a recomputation of their own fields. */
  checksumFailures: number;
  /** Rows whose previous_checksum does not point at the preceding row's checksum. */
  linkFailures: number;
  /** First few offenders, for the operator-facing summary. */
  samples: Array<{ index: number; id: string; position: string | null; kind: 'checksum' | 'link' | 'changed' | 'unchained' | 'signature' }>;
  /**
   * Signed rows whose link does not name an earlier REAUTH_SUCCESS of the same user / session (WAPT-45, DECISIONS
   * #105, `lib/signature-link.ts`). A problem. Absent from reports made before it.
   */
  signatureLinkFailures?: number;
  /**
   * Rows with no chain position: outside the chain, verified by nothing. Counted as a problem since WAPT-10
   * (operator 2026-12-16, DECISIONS #87). Absent from reports made before it.
   */
  unchainedRows?: number;
  /** Rows a Super Admin edited in place, verified against the record of the edit (WAPT-10). Not a problem. */
  editedWithRecord?: number;
  /** Rows a Super Admin deleted, whose deletion record keeps them whole and fits the gap (WAPT-10). Not a problem. */
  deletedWithRecord?: number;
  /**
   * pg_dump restore only (INJ-06, 2026-12-14): audit records the archive holds with the id of a record this
   * server already has, but with different content (`dump-audit-check.ts`). A JSON/BAK report leaves it out.
   */
  changedRecords?: number;
}

/**
 * Audit 2026-05-04 fix #7 (api-supporting H5 — restore silently rewrites
 * audit trail). Verify the chain integrity of audit_trail rows in the
 * backup BEFORE installing them. Anomalous backups are refused; the operator
 * can pass `force: true` to override (intentional, audited).
 *
 * Walks EVERY row and returns an aggregate report. It used to throw at the
 * FIRST offender, so the refusal said "row 0" having never looked at the other
 * 17k rows — an operator could not tell one bad row from a wholly forged file,
 * which is exactly the judgement §11 expects them to exercise before overriding.
 *
 * 2026-08-08 field-set fix: this passed only 6 of the 14 fields the writer
 * hashes. `audit.ts` expanded the checksum envelope on 2026-07-04 to cover
 * userName / userRole / beforeValue / reason / ipAddress / userAgent /
 * sessionId / signatureMeaning, and `verifyAuditChecksum` only falls back to
 * the 6-field formula for rows written BEFORE that change. So every row
 * written since verified as "tampered" here — measured on the dev DB, 5487 of
 * 17087 rows failed this path versus 3308 under the full field set: 2179
 * untouched, genuinely valid rows were being reported as forged. `redactedAt`
 * was missing too, so redacted rows took the recompute path instead of the
 * null-payload assertion they require. The field list below MUST stay
 * byte-identical to `expandedFields` in hash-chain.ts.
 */
export async function verifyBackupAuditChain(
  rows: Array<Record<string, any>>,
): Promise<BackupChainReport> {
  const { verifyAuditChecksum } = await import('../../lib/hash-chain.js');
  // A redacted row is verified against its redaction record (security
  // assessment P1, 2026-10-22), and since WAPT-10 (2026-12-16) a row a Super
  // Admin edited or deleted against the record of that change - here, the
  // records inside the same backup. One index, the one Verify Chain uses.
  const { evidenceFor, rawRowToChecksumRecord, toChainPosition } = await import('../../lib/audit-redaction.js');
  const { buildAuditChangeIndex, verifyRowWithRecords, fillDeletedGap } = await import('../../lib/audit-recorded-changes.js');
  const { judgeSignatureLink } = await import('../../lib/signature-link.js');
  const changeIndex = buildAuditChangeIndex(rows);
  // WAPT-45: a signed row's link is checked against the signature rows in the same file.
  const byId = new Map<string, Record<string, any>>();
  for (const r of rows) byId.set(String(r.id), r);
  const report: BackupChainReport = {
    totalRows: rows.length,
    preChainRows: 0,
    chainedRows: 0,
    checksumFailures: 0,
    linkFailures: 0,
    samples: [],
    unchainedRows: 0,
    signatureLinkFailures: 0,
    editedWithRecord: 0,
    deletedWithRecord: 0,
  };
  // Sort by chain_position (NULLs first — pre-chain era) for deterministic walk.
  const sorted = [...rows].sort((a, b) => {
    const ap = a.chain_position == null ? -1 : Number(a.chain_position);
    const bp = b.chain_position == null ? -1 : Number(b.chain_position);
    return ap - bp;
  });
  const addSample = (index: number, row: Record<string, any>, kind: 'checksum' | 'link' | 'unchained' | 'signature') => {
    if (report.samples.length >= 5) return;
    report.samples.push({
      index,
      id: String(row.id),
      position: row.chain_position == null ? null : String(row.chain_position),
      kind,
    });
  };

  let priorChecksum: string | null = null;
  let priorPosition: bigint | null = null;
  for (let i = 0; i < sorted.length; i++) {
    const row = sorted[i];
    const position = toChainPosition(row.chain_position);
    if (position == null) {
      report.unchainedRows!++;
      addSample(i, row, 'unchained');
    }
    let perRowOk = verifyAuditChecksum({
      timestamp: row.timestamp,
      userId: row.user_id ?? null,
      userName: row.user_name ?? null,
      userRole: row.user_role ?? null,
      action: row.action,
      targetType: row.target_type ?? null,
      targetId: row.target_id ?? null,
      beforeValue: row.before_value ?? undefined,
      afterValue: row.after_value ?? undefined,
      reason: row.reason ?? null,
      ipAddress: row.ip_address ?? null,
      userAgent: row.user_agent ?? null,
      sessionId: row.session_id ?? null,
      signatureMeaning: row.signature_meaning ?? null,
      // 2026-09-25: e-signature link is inside the checksum envelope.
      signatureAuditId: row.signature_audit_id ?? null,
      checksum: row.checksum,
      previousChecksum: row.previous_checksum ?? null,
      // Redacted rows can't be recomputed (payloads are NULLed by design); they
      // are checked against their redaction record in this backup instead.
      redactedAt: row.redacted_at ?? null,
      redactedBy: row.redacted_by ?? null,
      redactionReason: row.redaction_reason ?? null,
      chainPosition: row.chain_position ?? null,
      // Route keyed-era rows (v3) to the HMAC path; old backups lack the column
      // (undefined → legacy V1/V2 verify, unchanged).
      checksumVersion: (row as { checksum_version?: number | null }).checksum_version ?? null,
    }, row.redacted_at != null ? evidenceFor(changeIndex.redactions, String(row.id), row.chain_position) : null);
    if (!perRowOk) {
      // A Super Admin's recorded edit (WAPT-10): the original verifies once the edits are undone.
      const withRecords = verifyRowWithRecords(rawRowToChecksumRecord(row), String(row.id), row.chain_position, changeIndex);
      if (withRecords.editsUndone > 0 && withRecords.valid) {
        perRowOk = true;
        report.editedWithRecord!++;
      }
    }
    if (!perRowOk) {
      report.checksumFailures++;
      addSample(i, row, 'checksum');
    }
    if (row.signature_audit_id != null && judgeSignatureLink(row, byId.get(String(row.signature_audit_id)) ?? null, changeIndex) != null) {
      report.signatureLinkFailures!++;
      addSample(i, row, 'signature');
    }
    if (row.previous_checksum != null) {
      report.chainedRows++;
      if (priorChecksum != null && row.previous_checksum !== priorChecksum) {
        // A Super Admin's recorded deletion (WAPT-10): the deletion record's whole copies verify and fit the gap.
        const filled = priorPosition != null && position != null && position - priorPosition > 1n
          ? fillDeletedGap(changeIndex, { first: priorPosition + 1n, last: position - 1n, previousChecksum: priorChecksum, nextPreviousChecksum: row.previous_checksum })
          : null;
        if (filled) {
          report.deletedWithRecord! += filled.length;
        } else {
          report.linkFailures++;
          addSample(i, row, 'link');
        }
      }
    } else {
      report.preChainRows++;
    }
    priorChecksum = row.checksum;
    priorPosition = position;
  }
  return report;
}

/** Problems that stop a restore (without "Restore anyway") and make the Backup page say ANOMALIES FOUND. */
export function chainReportProblemCount(r: BackupChainReport): number {
  return r.checksumFailures + r.linkFailures + (r.changedRecords ?? 0) + (r.unchainedRows ?? 0) + (r.signatureLinkFailures ?? 0);
}

/**
 * Human-readable refusal built from a chain report. Deliberately does NOT say
 * "the backup is tampered or corrupt": the common real cause is that historical
 * rows in the SOURCE database already failed verification at export time (e.g.
 * rows hard-deleted from audit_trail permanently break every downstream link —
 * see the AUDIT_DELETE notes in CLAUDE.md). Stating tampering as fact when the
 * evidence only shows non-verification is misleading in a §11 context.
 */
export function describeChainReport(r: BackupChainReport): string {
  const parts: string[] = [];
  if (r.checksumFailures > 0) {
    parts.push(`${r.checksumFailures} of ${r.totalRows} audit rows do not match their stored checksum`);
  }
  if (r.linkFailures > 0) {
    parts.push(`${r.linkFailures} chain link(s) are broken (rows inserted or deleted)`);
  }
  if ((r.changedRecords ?? 0) > 0) {
    parts.push(`${r.changedRecords} audit record(s) differ from the same record on this server (changed here without a recorded redaction or Super Admin edit, or changed in the file)`);
  }
  if ((r.unchainedRows ?? 0) > 0) {
    parts.push(`${r.unchainedRows} audit record(s) have no place in the hash chain, so nothing verifies them`);
  }
  if ((r.signatureLinkFailures ?? 0) > 0) {
    parts.push(`${r.signatureLinkFailures} signed audit record(s) do not point to their own electronic signature`);
  }
  return (
    `BACKUP_AUDIT_CHAIN_INVALID: ${parts.join('; ')}. `
    + `This means the audit history in this file cannot be proven intact — either it was altered, `
    + `or those rows already failed verification in the source database when the backup was taken. `
    + `Review before proceeding; restoring anyway is permitted and is recorded in the audit trail.`
  );
}

/**
 * Resolves to the number of live audit rows the backup lacked and that were kept (F5).
 *
 * `auditEntry` builds the BACKUP_RESTORED row from that number; the row is
 * written INSIDE the restore's transaction (2026-12-03, "a change never commits
 * without its audit row"). The caller used to write it after the commit, so a
 * failed audit write left a restored database with no record of the restore.
 * Required: there is no restore without its row.
 */
export async function restoreFromBackup(
  backup: BackupData,
  opts: {
    force?: boolean;
    auditEntry: (
      auditRowsPreserved: number,
      details: { schemaProblemsRemaining: string[]; auditRowsKeptFromServer: number; auditRecordsKeptFromServer: string[] },
    ) => AuditEntry;
  },
): Promise<number> {
  if (typeof opts?.auditEntry !== 'function') {
    throw new Error('restoreFromBackup: auditEntry is required (the BACKUP_RESTORED row is written in the restore transaction)');
  }
  // Normalize older camelCase-keyed backups to snake_case
  const data = normalizeBackupKeys(backup.data);
  const dbTables = await getAllTables();
  const dbTableSet = new Set(dbTables);
  const selfRefs = await getSelfRefColumns(dbTables);

  // Audit 2026-05-04 fix #7: verify chain integrity of any audit_trail rows
  // in the backup BEFORE installing them. Without this, a tampered backup
  // file silently overwrites the live audit trail with forged history —
  // and because restore disables the audit_trail immutability triggers
  // (see below), there's no DB-level safeguard.
  if (Array.isArray(data.audit_trail) && data.audit_trail.length > 0 && !opts.force) {
    const report = await verifyBackupAuditChain(data.audit_trail);
    if (chainReportProblemCount(report) > 0) {
      throw {
        statusCode: 400,
        message: describeChainReport(report),
        chainReport: report,
      };
    }
  }

  // Only restore tables that exist in both the backup and the current DB
  const restoreTables = dbTables.filter(t => Array.isArray(data[t]));

  // The TRUNCATE below wipes EVERY table, but only `restoreTables` are
  // repopulated — so a table the backup omits is destroyed and never comes
  // back. Nothing caught this: the chain check above is skipped entirely when
  // `audit_trail` is absent (its `length > 0` guard is false), so a hand-built
  // or cross-version JSON without an `audit_trail` key silently annihilated all
  // 21 CFR history and returned 200. `/validate` reported valid because it only
  // parses what IS present.
  //
  // Refuse rather than guess. `force` is the operator's explicit escape hatch —
  // deliberately narrow, since the whole point is that a routine restore can't
  // quietly destroy records nobody asked it to touch.
  const omitted = dbTables.filter(t => !restoreTables.includes(t) && !EXCLUDED_TABLES.has(t));
  if (omitted.length > 0 && !opts.force) {
    const auditNote = omitted.includes('audit_trail')
      ? ' This includes audit_trail — restoring would destroy the entire 21 CFR history.'
      : '';
    throw new AppError(
      400,
      'BACKUP_INCOMPLETE',
      `Backup omits ${omitted.length} table(s) that exist in this database: ${omitted.join(', ')}. `
      + `Restore truncates every table, so these would be permanently emptied.${auditNote} `
      + `Re-export a full backup, or pass force=true to accept the data loss.`,
    );
  }

  // AUTH-03 / DB-11 (2026-12-10): User IDs are unique whatever their case, and one
  // account per directory entry (users_username_lower_key / users_ldap_dn_lower_key).
  // A backup from before then may hold two that differ only in case; its insert
  // would fail half-way through the transaction. Refused here, before anything
  // is touched, naming the accounts. Not overridable by `force`: the database
  // would refuse those rows anyway.
  const clashes = userIdClashesInBackup(data.users);
  if (clashes.length > 0) {
    throw new AppError(
      400,
      'BACKUP_USER_ID_CLASH',
      `This backup holds accounts that differ only in upper / lower case, or share one directory entry: ${clashes.join('; ')}. `
      + 'This version allows one account per User ID whatever its case. Nothing was restored.',
    );
  }

  return prisma.$transaction(async (tx: any): Promise<number> => {
    // A restore is a legitimate long job (TRUNCATE every table, reinsert, carry
    // over audit rows): the database time limits are lifted for THIS transaction
    // only (2026-12-02, lib/query-timeouts.ts). Prisma's own 300 s still bounds it.
    await liftQueryTimeouts(tx);
    // The audit-chain lock FIRST (2026-12-03), before the TRUNCATE locks
    // audit_trail: this transaction writes the BACKUP_RESTORED row at the end,
    // and taking the chain lock only then (inside auditLog) would wait on any
    // audit writer that holds it while that writer waits on audit_trail - a
    // deadlock Postgres would break by cancelling the restore. One lock order for
    // every transaction that locks audit_trail (lib/audit.ts lockAuditChain).
    // auditLog re-takes it below at no cost.
    await lockAuditChain(tx);
    // INJ-06 (security audit 2026-12-10): read the database protections BEFORE the
    // triggers are disabled below; they are read again before the BACKUP_RESTORED row.
    const guardsBefore = await readSchemaGuards(tx);
    // Disable EVERY user trigger on the tables we're about to rewrite, not just
    // audit_trail's. This used to name audit_trail's two triggers explicitly,
    // which left the asset/filter mirror triggers armed during restore:
    // topologicalSort emits asset_instances before ahus/filters, so restoring
    // asset_instances fired trg_mirror_asset_instance_iud, which upserted rows
    // into ahus/filters — and the plain INSERT for those tables then hit a
    // duplicate key and rolled the whole restore back. Any backup containing a
    // single AHU or filter (i.e. every real one) could not be restored.
    // The mirror's `pg_trigger_depth() > 1` guard does not help: the restore's
    // own INSERT is depth 1.
    //
    // A backup is internally consistent — it carries both asset_instances and
    // the typed tables — so the mirror has nothing to contribute here anyway.
    //
    // Note: `SET session_replication_role = 'replica'` would be the tidier
    // idiom, but it requires superuser/replication and the app's DB role has
    // neither, so it fails with "permission denied to set parameter". User
    // triggers can be toggled by the table owner, which we are.
    for (const t of dbTables) assertSafeIdentifier(t);
    const triggers: { relname: string; tgname: string }[] = await tx.$queryRawUnsafe(
      `SELECT c.relname::text AS relname, t.tgname::text AS tgname
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE NOT t.tgisinternal
          AND n.nspname = 'public'
          AND c.relname = ANY($1::text[])`,
      dbTables,
    );
    for (const t of triggers) {
      await tx.$executeRawUnsafe(`ALTER TABLE "${t.relname}" DISABLE TRIGGER "${t.tgname}"`);
    }

    // #backup-critical fix: the export replaces every users.password_hash with the
    // stripped sentinel (so a leaked backup can't be cracked — §11.10(d)). But the
    // TRUNCATE+reinsert below would write that sentinel over EVERY user's real hash,
    // bricking all login — including SUPER_ADMIN, so the "recover via Reset Requests"
    // path is itself unreachable. Snapshot the CURRENT hashes before truncate and
    // re-apply them to the sentinel rows on reinsert (see the users special-case in
    // the insert loop), so existing users keep their login across a restore.
    // NOTE — do NOT wrap probe queries here in try/catch. A failed statement
    // aborts the whole Postgres transaction (25P02: "current transaction is
    // aborted"); catching the JS error does not un-abort it, so every later
    // statement fails too. That is exactly how this block used to break restore
    // outright: it selected a `users.password_history_hashes` column that has
    // never existed (password history lives in its own table), the catch hid the
    // 42703, and the transaction was already poisoned — so restore ALWAYS failed
    // from the moment that preservation logic was added. Query real columns only.
    const currentUserSecrets = new Map<string, unknown>();
    const cur: any[] = await tx.$queryRawUnsafe(`SELECT id, password_hash FROM "users"`);
    for (const u of cur) currentUserSecrets.set(u.id, u.password_hash);

    // Same story for the password_history TABLE, whose hashes are now stripped
    // on export too: without this, a restore would write sentinels over real
    // history and quietly defeat the password-reuse check.
    const currentPasswordHistory = new Map<string, unknown>();
    const curHist: any[] = await tx.$queryRawUnsafe(`SELECT id, password_hash FROM "password_history"`);
    for (const h of curHist) currentPasswordHistory.set(h.id, h.password_hash);

    // Audit 2026-09-24 (compliance F5, closed 2026-09-25): a restore must never
    // DESTROY audit rows. The TRUNCATE below wipes the live trail and the backup
    // brings back only what it carries — every row written after the backup
    // was taken (or absent from it) was gone for good, with no record that it
    // ever existed. `audit_trail` is the one table whose rows are retained
    // permanently, so the live rows the backup does NOT contain are parked in
    // a temp table here and re-inserted after the load (see below). An id
    // present in the backup is the backup's copy — restore is still a restore.
    //
    // WAPT-14 (operator 2026-12-16, DECISIONS #88): except a record redacted, or
    // edited by the Super Admin, after the backup was taken (live-audit-copies.ts):
    // the server's copy is parked like a row the backup lacks and the backup's copy
    // is not loaded, so the restore never brings the redacted text back or undoes
    // the edit. Decided now, before the trail is emptied, whatever `force` says.
    const keptLive = await liveAuditCopiesToKeepFromBackup(tx, data.audit_trail);
    const keptLiveIds = new Set(keptLive.map((k) => k.id));
    if (keptLive.length > 0) {
      restoreLog.info({ kept: keptLive.slice(0, 100) },
        `Keeping this server's copy of ${keptLive.length} audit record(s) redacted or edited after the backup was taken`);
    }
    const backupAuditIds: string[] = Array.isArray(data.audit_trail)
      ? data.audit_trail.map((r: Record<string, any>) => String(r.id))
          .filter((id: string) => /^[0-9a-f-]{36}$/i.test(id) && !keptLiveIds.has(id))
      : [];
    await tx.$executeRawUnsafe(
      `CREATE TEMP TABLE audit_trail_keep ON COMMIT DROP AS
         SELECT * FROM "audit_trail" WHERE NOT (id = ANY($1::uuid[]))`,
      backupAuditIds,
    );

    // Truncate every DB table in one statement — CASCADE handles all FKs in a single pass
    for (const t of dbTables) assertSafeIdentifier(t);
    await tx.$executeRawUnsafe(
      `TRUNCATE TABLE ${dbTables.map(t => `"${t}"`).join(', ')} CASCADE`,
    );

    // Insert in FK-safe order. Self-referential rows are inserted in two passes:
    //   1) INSERT with the self-ref column(s) NULLed out
    //   2) UPDATE to set the real self-ref values
    for (const table of restoreTables) {
      let rows = data[table];
      if (!rows || rows.length === 0) continue;
      if (table === 'users') {
        // Re-apply the pre-truncate hash for any user whose backup row carries the
        // stripped sentinel and who still exists — otherwise the sentinel stands (a
        // backup-only user that never existed here must reset via the admin workflow).
        rows = rows.map((r: Record<string, any>) => {
          if (r.password_hash === PASSWORD_STRIPPED_SENTINEL && currentUserSecrets.has(r.id)) {
            return { ...r, password_hash: currentUserSecrets.get(r.id) };
          }
          return r;
        });
      } else if (table === 'password_history') {
        // Re-apply the pre-truncate hash for any history row that still exists;
        // a backup-only row keeps the sentinel (it can never match a real
        // password, so it just makes that one reuse check inert).
        rows = rows.map((r: Record<string, any>) => {
          if (r.password_hash === PASSWORD_STRIPPED_SENTINEL && currentPasswordHistory.has(r.id)) {
            return { ...r, password_hash: currentPasswordHistory.get(r.id) };
          }
          return r;
        });
      } else if (table === 'audit_trail' && keptLiveIds.size > 0) {
        // WAPT-14: the server's copy of these comes back from audit_trail_keep instead.
        rows = rows.filter((r: Record<string, any>) => !keptLiveIds.has(String(r.id)));
      }
      const selfRefCols = selfRefs[table] ?? [];
      await insertRows(tx, table, rows, selfRefCols);
      if (selfRefCols.length > 0) {
        await fixupSelfRefs(tx, table, rows, selfRefCols);
      }
    }

    // Warn on backup tables not present in the DB (e.g., migrated-out tables)
    for (const key of Object.keys(data)) {
      if (!dbTableSet.has(key) && !EXCLUDED_TABLES.has(key)) {
        restoreLog.warn({ table: key }, `Skipping unknown table in backup: ${key}`);
      }
    }

    // Bring back the live audit rows the backup did not carry (F5, above).
    // A kept row whose chain_position collides with a restored row (a backup
    // from a different lineage) is renumbered past everything, in its original
    // order; the chain link of such a row was already broken by the restore
    // and stays so — the ROW survives, which is the point. Every other kept
    // row keeps its position. Runs while the immutability triggers are still
    // disabled and before the sequences are realigned.
    const preserved = await preserveUnbackedAuditRows(tx, 'audit_trail_keep');

    // Re-enable every trigger we disabled. (A rollback would restore trigger
    // state anyway, since ALTER TABLE is transactional here.)
    for (const t of triggers) {
      await tx.$executeRawUnsafe(`ALTER TABLE "${t.relname}" ENABLE TRIGGER "${t.tgname}"`);
    }

    // Realign manual sequences with the data we just restored. Without this the
    // sequences keep the TARGET database's values (TRUNCATE doesn't reset them
    // and we don't RESTART IDENTITY), which breaks two things on a
    // restore-onto-a-fresh-install — the primary disaster-recovery path:
    //   - deviation_number / qnn: nextval returns a number already present in
    //     the restored rows, so the next insert trips the unique index.
    //   - audit_trail.chain_position: new rows get positions that sort INTO the
    //     middle of restored history, so the hash-chain walker links the wrong
    //     rows and verification breaks permanently.
    // audit_trail is always in the resync set: the preserved rows exist even
    // when the backup carried no audit_trail at all.
    await resyncSequencesAfterRestore(tx, [...new Set([...restoreTables, 'audit_trail'])]);
    // INJ-06: every trigger disabled above must be back, and nothing else the
    // database had may be gone. A loss throws, and the whole restore rolls back.
    // Before the audit row (DB-08: what can still fail comes before auditLog).
    const schemaProblemsRemaining = assertRestoreKeepsGuards(guardsBefore, await readSchemaGuards(tx));
    if (schemaProblemsRemaining.length > 0) {
      restoreLog.error({ problems: schemaProblemsRemaining },
        'Restoring, but database objects the application relies on are missing (not caused by this restore); see scripts/verify-migrations.required.sql');
    }
    // The BACKUP_RESTORED row, in this transaction (2026-12-03): the restore
    // and its record commit together, or neither does. Written after the
    // restored + preserved rows and the sequence resync, so it chains onto the
    // RESTORED trail (auditLog reads the last row through this tx) and takes the
    // next free chain_position. Triggers are already re-enabled.
    // `preserved` counts the server copies kept for WAPT-14 too (they came back from the
    // keep table): the record names them on their own.
    await auditLog(opts.auditEntry(preserved - keptLive.length, {
      schemaProblemsRemaining,
      auditRowsKeptFromServer: keptLive.length,
      auditRecordsKeptFromServer: keptLive.slice(0, 100).map((k) => k.id),
    }), tx);
    // P-1 (2026-12-03): the triggers that move the reference-list cache counters were disabled above, so
    // the restored data moved nothing. Move them here, in the restore's own transaction (atomic with it,
    // and last, so the counter rows are locked only for the commit). The caller clears the in-process copy.
    // A12 (2026-12-03): the backup brought its own sessions table back; end every
    // session, in this transaction, so no restored or pre-restore token works.
    // Before the counter bump, which stays the LAST statement.
    await endAllSessionsAfterRestore(tx);
    await bumpAllCacheVersions(tx);
    return preserved;
  }, { timeout: 300_000, maxWait: 30_000 });
}

/**
 * Re-insert audit rows parked in `keepTable` (same column set as audit_trail)
 * that are absent from the freshly restored table. Returns how many came back.
 * Shared by the JSON/BAK restore (temp table) and the pg_dump restore
 * (`digilog_keep.audit_trail`, a real schema that survives the public reset).
 *
 * Columns are matched BY NAME across both tables, so a backup taken before a
 * column existed (or after one was dropped) still restores; a column the
 * parked rows have and the restored table lacks is dropped from the insert.
 */
export async function preserveUnbackedAuditRows(tx: any, keepTable: string): Promise<number> {
  const [keepSchema, keepName] = keepTable.includes('.') ? keepTable.split('.') : [null, keepTable];
  assertSafeIdentifier(keepName);
  if (keepSchema) assertSafeIdentifier(keepSchema);
  const keepRef = keepSchema ? `"${keepSchema}"."${keepName}"` : `"${keepName}"`;

  const liveCols: { column_name: string }[] = await tx.$queryRawUnsafe(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'audit_trail'`,
  );
  const keepCols: { column_name: string }[] = keepSchema
    ? await tx.$queryRawUnsafe(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`,
        keepSchema, keepName,
      )
    : await tx.$queryRawUnsafe(
        // A temp table lives in a pg_temp_N schema; match on name + temp-ness.
        `SELECT a.attname AS column_name
           FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relname = $1 AND n.nspname LIKE 'pg_temp%' AND a.attnum > 0 AND NOT a.attisdropped`,
        keepName,
      );
  const live = new Set(liveCols.map(c => c.column_name));
  const cols = keepCols.map(c => c.column_name).filter(c => live.has(c));
  for (const c of cols) assertSafeIdentifier(c);
  if (!cols.includes('id')) return 0;
  const colList = cols.map(c => `"${c}"`).join(', ');

  // Rows the restored table already has (same id) are the backup's copy.
  await tx.$executeRawUnsafe(
    `DELETE FROM ${keepRef} k WHERE EXISTS (SELECT 1 FROM "audit_trail" a WHERE a.id = k.id)`,
  );
  if (cols.includes('chain_position')) {
    // Renumber only colliding positions, past the max of both sets, in order.
    await tx.$executeRawUnsafe(
      `WITH mx AS (
         SELECT GREATEST(
           (SELECT COALESCE(MAX(chain_position), 0) FROM "audit_trail"),
           (SELECT COALESCE(MAX(chain_position), 0) FROM ${keepRef})
         ) AS m
       ), coll AS (
         SELECT k.id, row_number() OVER (ORDER BY k.chain_position) AS rn
           FROM ${keepRef} k
          WHERE EXISTS (SELECT 1 FROM "audit_trail" a WHERE a.chain_position = k.chain_position)
       )
       UPDATE ${keepRef} k SET chain_position = mx.m + coll.rn FROM coll, mx WHERE k.id = coll.id`,
    );
  }
  const countRows: Array<{ n: number }> = await tx.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM ${keepRef}`);
  const n = Number(countRows[0]?.n ?? 0);
  if (n > 0) {
    await tx.$executeRawUnsafe(
      `INSERT INTO "audit_trail" (${colList}) SELECT ${colList} FROM ${keepRef} ORDER BY ${cols.includes('chain_position') ? '"chain_position"' : '"id"'}`,
    );
  }
  return n;
}

/** `"schema"."table"` or `"table"` for a name the caller built; both parts checked. */
function quotedTableRef(table: string): string {
  const [schema, name] = table.includes('.') ? table.split('.') : [null, table];
  assertSafeIdentifier(name);
  if (schema) assertSafeIdentifier(schema);
  return schema ? `"${schema}"."${name}"` : `"${name}"`;
}

/**
 * Remove from a parked copy of the trail every row that a RECORDED hard delete
 * names, so carrying the copy over cannot undo a deletion (operator decision
 * 2026-10-22). The deletions are read from each of `sources` (audit_trail tables):
 * `AUDIT_RECORD_DELETED` names its row in target_id (the audit routes and the
 * Super Admin replacement delete both write it so), `AUDIT_RECORDS_BULK_DELETED`
 * in before_value.records[].id. A source or target that does not exist is skipped.
 * Returns how many rows were removed.
 */
export async function dropRecordedDeletions(tx: any, keepTable: string, sources: string[]): Promise<number> {
  const exists = async (ref: string): Promise<boolean> => {
    const r: Array<{ ok: boolean }> = await tx.$queryRawUnsafe(`SELECT to_regclass($1) IS NOT NULL AS ok`, ref);
    return r[0]?.ok === true;
  };
  const keepRef = quotedTableRef(keepTable);
  if (!(await exists(keepRef))) return 0;
  const refs: string[] = [];
  for (const s of sources) {
    const ref = quotedTableRef(s);
    if (await exists(ref)) refs.push(ref);
  }
  if (refs.length === 0) return 0;
  const named = refs.map((ref) =>
    `SELECT d.target_id AS id FROM ${ref} d WHERE d.action = 'AUDIT_RECORD_DELETED' AND d.target_id IS NOT NULL`
    + ` UNION SELECT r->>'id' FROM ${ref} d CROSS JOIN LATERAL jsonb_array_elements(`
    + `CASE WHEN jsonb_typeof(d.before_value->'records') = 'array' THEN d.before_value->'records' ELSE '[]'::jsonb END) r`
    + ` WHERE d.action = 'AUDIT_RECORDS_BULK_DELETED'`,
  ).join(' UNION ');
  return Number(await tx.$executeRawUnsafe(`DELETE FROM ${keepRef} k WHERE k.id::text IN (${named})`));
}

/**
 * After a self-referential table has been populated (with self-ref columns NULLed),
 * fill in the actual self-ref values. Uses jsonb_populate_recordset so PostgreSQL
 * handles all type coercion (UUID, etc.) from the table's column definitions.
 */
async function fixupSelfRefs(
  tx: any,
  table: string,
  rows: Record<string, any>[],
  selfRefCols: string[],
) {
  // Keep only id + the self-ref columns per row
  const payload = rows
    .filter(r => r['id'] !== undefined && r['id'] !== null)
    .map(r => {
      const out: Record<string, any> = { id: r['id'] };
      for (const col of selfRefCols) {
        if (r[col] !== undefined && r[col] !== null) out[col] = r[col];
      }
      return out;
    })
    .filter(r => selfRefCols.some(c => r[c] !== undefined));

  if (payload.length === 0) return;

  assertSafeIdentifier(table);
  for (const col of selfRefCols) assertSafeIdentifier(col);
  const setClause = selfRefCols.map(c => `"${c}" = s."${c}"`).join(', ');

  const BATCH = 500;
  for (let start = 0; start < payload.length; start += BATCH) {
    const batch = payload.slice(start, start + BATCH);
    const json = JSON.stringify(batch);
    await tx.$executeRawUnsafe(
      `UPDATE "${table}" t
         SET ${setClause}
       FROM jsonb_populate_recordset(null::"${table}", $1::jsonb) s
       WHERE t.id = s.id`,
      json,
    );
  }
}

async function insertRows(
  tx: any,
  table: string,
  rows: Record<string, any>[],
  nullOutColumns: string[] = [],
) {
  if (rows.length === 0) return;

  assertSafeIdentifier(table);

  // Discover actual columns on the target table — skip keys that don't exist
  const colRows: { column_name: string }[] = await tx.$queryRawUnsafe(
    `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`,
    table,
  );
  const dbColSet = new Set(colRows.map(c => c.column_name));
  const nullSet = new Set(nullOutColumns);

  // Strip unknown columns; null out self-refs on the first pass
  const processed = rows.map(row => {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(row)) {
      if (!dbColSet.has(k)) continue;
      out[k] = nullSet.has(k) ? null : v;
    }
    return out;
  });

  // jsonb_populate_recordset handles all type coercion (uuid, timestamptz, enum, jsonb, arrays)
  // via each column's text input function — one query per batch with a single JSON parameter.
  const BATCH = 500;
  for (let start = 0; start < processed.length; start += BATCH) {
    const batch = processed.slice(start, start + BATCH);
    const json = JSON.stringify(batch);
    await tx.$executeRawUnsafe(
      `INSERT INTO "${table}" SELECT * FROM jsonb_populate_recordset(null::"${table}", $1::jsonb)`,
      json,
    );
  }
}

// ---------------------------------------------------------------------------
// Sequence realignment after a restore
// ---------------------------------------------------------------------------

/**
 * Point the manually-managed sequences at the data we just restored.
 *
 * Replaces a long-standing `resetAuditSequence()` no-op whose comment claimed
 * "audit_trail uses UUID primary key, no sequence to reset". The PK is a UUID,
 * but `chain_position` is a BIGSERIAL fed by `audit_trail_chain_position_seq` —
 * so the sequence very much exists. The no-op also had zero callers, meaning
 * nothing has ever realigned sequences after a restore.
 *
 * Four sequences are not owned-and-reset by anything else:
 *   - audit_trail_chain_position_seq → MAX(chain_position), and with it the
 *     audit_chain_head counter that lib/audit.ts takes positions from (DB-08 part 2)
 *   - deviation_number_seq → max numeric suffix of deviations.deviation_number
 *     ('DEV-000042' → 42; the column DEFAULTs to nextval + lpad)
 *   - qnn_seq → max numeric suffix of quality_notifications.qnn
 *     ('QN-2026-000042' → 42; the sequence is global, not per-year)
 *   - fcr_seq → max numeric suffix of fcr_requests.request_number
 *     ('FCR-000042' → 42; 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md). Without
 *     it the first request after a restore reused a restored number and failed
 *     the unique key fcr_requests_request_number_key.
 *
 * `is_called=true` (the 3rd setval arg) means the NEXT nextval returns
 * value + 1. Each falls back to 0 on an empty table so the next value is 1 —
 * setval rejects anything below the sequence minimum.
 *
 * Only tables actually present in the backup are realigned; a sequence whose
 * table wasn't restored keeps its current value.
 */
export async function resyncSequencesAfterRestore(tx: any, restoreTables: string[]): Promise<void> {
  const restored = new Set(restoreTables);

  if (restored.has('audit_trail')) {
    await tx.$executeRawUnsafe(
      `SELECT setval('audit_trail_chain_position_seq', COALESCE((SELECT MAX(chain_position) FROM "audit_trail"), 0) + 1, false)`,
    );
    // DB-08 part 2 (2026-12-10): audit rows take their position from
    // audit_chain_head (lib/audit.ts), so it follows the restored trail too -
    // the BACKUP_RESTORED row written next must link on at MAX + 1.
    await tx.$executeRawUnsafe(
      `INSERT INTO "audit_chain_head" (id, last_position)
       VALUES (1, COALESCE((SELECT MAX(chain_position) FROM "audit_trail"), 0))
       ON CONFLICT (id) DO UPDATE SET last_position = EXCLUDED.last_position`,
    );
  }

  // Suffix parsing tolerates legacy/non-conforming values: the regex guard skips
  // anything that isn't <prefix>-<digits>, so one hand-edited row can't blow up
  // the whole restore (or, worse, coerce to NULL and reset the sequence to 1).
  if (restored.has('deviations')) {
    await tx.$executeRawUnsafe(
      `SELECT setval('deviation_number_seq', COALESCE((
         SELECT MAX(CAST(substring(deviation_number FROM '([0-9]+)$') AS BIGINT))
           FROM "deviations" WHERE deviation_number ~ '[0-9]+$'
       ), 0) + 1, false)`,
    );
  }

  if (restored.has('quality_notifications')) {
    await tx.$executeRawUnsafe(
      `SELECT setval('qnn_seq', COALESCE((
         SELECT MAX(CAST(substring(qnn FROM '([0-9]+)$') AS BIGINT))
           FROM "quality_notifications" WHERE qnn ~ '[0-9]+$'
       ), 0) + 1, false)`,
    );
  }

  if (restored.has('fcr_requests')) {
    await tx.$executeRawUnsafe(
      `SELECT setval('fcr_seq', COALESCE((
         SELECT MAX(CAST(substring(request_number FROM '([0-9]+)$') AS BIGINT))
           FROM "fcr_requests" WHERE request_number ~ '[0-9]+$'
       ), 0) + 1, false)`,
    );
  }
}

// ---------------------------------------------------------------------------
// Backward compat: older backups used Prisma camelCase keys. Convert to snake_case
// so they flow through the raw-SQL restore path unchanged.
// ---------------------------------------------------------------------------

function toSnakeCase(s: string): string {
  const out = s.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
  return out.startsWith('_') ? out.slice(1) : out;
}

export function normalizeBackupKeys(data: Record<string, any[]>): Record<string, any[]> {
  const hasCamelCase = Object.keys(data).some(k => /[A-Z]/.test(k))
    || Object.values(data).some(rows =>
      Array.isArray(rows) && rows.length > 0 && Object.keys(rows[0]).some(k => /[A-Z]/.test(k)),
    );
  if (!hasCamelCase) return data;

  const result: Record<string, any[]> = {};
  for (const [tableKey, rows] of Object.entries(data)) {
    const snakeTable = toSnakeCase(tableKey);
    if (!Array.isArray(rows)) {
      result[snakeTable] = rows;
      continue;
    }
    result[snakeTable] = rows.map(row => {
      const out: Record<string, any> = {};
      for (const [col, val] of Object.entries(row)) {
        out[toSnakeCase(col)] = val;
      }
      return out;
    });
  }
  return result;
}
