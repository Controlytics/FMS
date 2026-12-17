/**
 * The two DESTRUCTIVE restore paths, with the database fully mocked (coverage
 * campaign 2026-10-21). These replace the real scratch-database suite, which was
 * quarantined after it wiped digilog_test_db: nothing in this file can reach a
 * database — lib/prisma, pg-tools and the audit writer are all fakes.
 *
 *   - restoreFromBackup: the statement sequence inside its transaction
 *     (trigger disable/enable, credential carry-over, audit-row parking,
 *     TRUNCATE, two-pass self-reference insert, sequence resync);
 *   - preserveUnbackedAuditRows: both keep-table forms and its guards;
 *   - restoreDump: safety dump first, rollback from it, the two failure codes,
 *     and that the safety copy survives only when the rollback failed.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';

const m = vi.hoisted(() => ({
  prisma: { $queryRawUnsafe: vi.fn(), $executeRawUnsafe: vi.fn(), $transaction: vi.fn() },
  runPgDump: vi.fn(),
  runPgRestore: vi.fn(),
  auditLog: vi.fn(async () => 'audit-row-id'),
  clearReferenceListCache: vi.fn(),
  readSchemaGuards: vi.fn(),
  realReadSchemaGuards: undefined as unknown as (tx?: unknown) => Promise<unknown>,
  checkDumpAuditHistory: vi.fn(),
  refreshPlannerStatistics: vi.fn(async () => true),
  liveFromBackup: vi.fn(),
  liveFromPark: vi.fn(),
  putBack: vi.fn(),
  renewConnections: vi.fn(async () => true),
}));
// 2026-12-16: after a .dump load (or its rollback) the app's connections are renewed (lib/prisma.ts renewDatabaseConnections).
vi.mock('../../../lib/prisma.js', () => ({ prisma: m.prisma, renewDatabaseConnections: m.renewConnections }));
// P-1 (2026-12-03): a restore must drop the in-process copies of the reference lists.
vi.mock('../../../lib/reference-list-cache.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  clearReferenceListCache: m.clearReferenceListCache,
}));
// The real lockAuditChain (it runs on the fake transaction client); auditLog is the recording fake.
vi.mock('../../../lib/audit.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLog: m.auditLog,
}));
vi.mock('../pg-tools.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runPgDump: m.runPgDump,
  runPgRestore: m.runPgRestore,
}));
// INJ-06 (2026-12-10): the JSON restore runs the REAL readSchemaGuards on its fake transaction (the
// fake answers its queries); the pg_dump restore reads in a transaction of its own, which the fake
// prisma does not run, so wireDump replaces the reading with a recording fake. The comparison that
// decides is always the real one.
vi.mock('../required-schema.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../required-schema.js')>();
  m.realReadSchemaGuards = real.readSchemaGuards as (tx?: unknown) => Promise<unknown>;
  return { ...real, readSchemaGuards: m.readSchemaGuards };
});

// INJ-06, rest (2026-12-14): the archive's audit-history check reads the real database (its SQL and the decision
// are tested in dump-audit-check.test.ts); here a recording fake answers OK or a refusal.
vi.mock('../dump-audit-check.js', () => ({ checkDumpAuditHistory: m.checkDumpAuditHistory }));
// P-6 (2026-12-15): the ANALYZE after a restore runs on the real database (refresh-statistics.test.ts); here a recording fake.
vi.mock('../refresh-statistics.js', () => ({ refreshPlannerStatistics: m.refreshPlannerStatistics }));
// WAPT-14 (2026-12-16): which server copies a restore keeps is decided on the real database (its rule and SQL are
// tested in live-audit-copies.test.ts); here recording fakes, none kept by default.
vi.mock('../live-audit-copies.js', () => ({
  liveAuditCopiesToKeepFromBackup: m.liveFromBackup,
  liveAuditCopiesToKeepFromPark: m.liveFromPark,
  putBackLiveAuditCopies: m.putBack,
}));

import { restoreFromBackup, preserveUnbackedAuditRows } from '../backup.repository.js';
import { REQUIRED_SCHEMA_QUERY, type SchemaGuardState } from '../required-schema.js';
import { restoreDump } from '../backup.service.js';
import { AUDIT_CHAIN_GUARD_STATEMENTS, USER_INDEX_STATEMENTS } from '../schema-guards.js';
import { PgToolError } from '../pg-tools.js';
import { LIFT_QUERY_TIMEOUTS_SQL } from '../../../lib/query-timeouts.js';
import { BUMP_ALL_CACHE_VERSIONS_SQL } from '../../../lib/reference-list-cache.js';
import { END_ALL_SESSIONS_SQL } from '../end-sessions.js';

/**
 * Prisma's $transaction: an ARRAY is a batch - since 2026-12-02 the long restore
 * statements run as [lift the time limits, statement] (lib/query-timeouts.ts) - and
 * runs every statement in order; a FUNCTION is the interactive form.
 */
const batchOr = (interactive: (fn: any, o?: unknown) => unknown) =>
  async (arg: unknown, o?: unknown) => (Array.isArray(arg) ? Promise.all(arg) : interactive(arg, o));
/**
 * A statement that runs only when awaited - like a PrismaPromise. A batch's
 * statements are BUILT before the batch (the lift is built last, inside
 * withoutQueryTimeouts) but RUN in array order, lift first; a lazy fake records
 * the order they run in.
 */
const lazy = <T>(run: () => Promise<T>) => ({ then: (res: (v: T) => unknown, rej: (e: unknown) => unknown) => run().then(res, rej) });
/** How a lift shows in a recorded statement order. */
const LIFT = 'LIFT TIME LIMITS';
/** How the reference-list cache counter move (P-1, 2026-12-03) shows in a recorded statement order. */
const BUMP = 'MOVE CACHE COUNTERS';
/** How the audit-chain advisory lock (lib/audit.ts lockAuditChain) shows in a recorded statement order. */
const CHAIN_LOCK = 'TAKE THE CHAIN LOCK';
/** The BACKUP_RESTORED entry a restore is given (2026-12-03: written inside its transaction). */
const restoredEntry = (auditRowsPreserved: number) => ({ userId: 'cov-sa', action: 'BACKUP_RESTORED', afterValue: { auditRowsPreserved } });
const withAudit = { auditEntry: restoredEntry };
const note = (sql: string) => (sql === LIFT_QUERY_TIMEOUTS_SQL ? LIFT : sql === BUMP_ALL_CACHE_VERSIONS_SQL ? BUMP : sql);

const SENTINEL = '__BACKUP_STRIPPED__';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TABLES = ['users', 'password_history', 'asset_instances', 'audit_trail', 'deviations'];

/** A fake catalog + a transaction client that records every statement. */
function wire(opts: { keepCount?: number; keepCols?: string[]; dbCols?: Record<string, string[]>; guardRows?: string[][] } = {}) {
  const log: Array<{ kind: 'q' | 'x'; sql: string; args: unknown[] }> = [];
  /** INJ-06: each reading of the protections answers the next list of problem lines (none by default). */
  const guardRows = [...(opts.guardRows ?? [])];
  const dbCols = opts.dbCols ?? {
    users: ['id', 'username', 'password_hash'],
    password_history: ['id', 'user_id', 'password_hash'],
    asset_instances: ['id', 'name', 'parent_id'],
    audit_trail: ['id', 'action', 'chain_position'],
    deviations: ['id', 'deviation_number'],
  };
  m.prisma.$queryRawUnsafe.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM pg_tables')) return TABLES.map(tablename => ({ tablename }));
    if (sql.includes('key_column_usage')) return [{ table_name: 'asset_instances', column_name: 'parent_id', is_nullable: 'YES' }, { table_name: 'users', column_name: 'manager_id', is_nullable: 'NO' }];
    if (sql.includes("constraint_type = 'FOREIGN KEY'")) return [{ table_name: 'password_history', referenced_table: 'users' }];
    throw new Error(`unexpected catalog query: ${sql}`);
  });
  const tx = {
    $queryRawUnsafe: vi.fn(async (sql: string, ...args: unknown[]) => {
      log.push({ kind: 'q', sql, args });
      // INJ-06: the four statements of readSchemaGuards (before the pg_trigger case: its query reads pg_trigger too).
      if (sql.includes("current_setting('search_path')")) return [{ prev: '"public"' }];
      if (sql.includes("set_config('search_path'")) return [{ set_config: String(args[0]) }];
      if (sql === REQUIRED_SCHEMA_QUERY) return (guardRows.shift() ?? []).map(line => ({ '?column?': line }));
      if (sql.includes('pg_catalog.md5(')) return [{ name: 'block_audit_trail_delete', body: 'b1' }];
      if (sql.includes('FROM pg_trigger')) return [
        { relname: 'audit_trail', tgname: 'audit_trail_no_delete' },
        { relname: 'asset_instances', tgname: 'trg_mirror_asset_instance_iud' },
      ];
      if (sql.startsWith('SELECT id, password_hash FROM "users"')) return [{ id: 'u-live', password_hash: '$2b$live-user' }];
      if (sql.startsWith('SELECT id, password_hash FROM "password_history"')) return [{ id: 'h-live', password_hash: '$2b$live-hist' }];
      if (sql.includes("table_schema='public' AND table_name=$1")) return (dbCols[args[0] as string] ?? []).map(column_name => ({ column_name }));
      if (sql.includes("table_name = 'audit_trail'")) return dbCols.audit_trail.map(column_name => ({ column_name }));
      if (sql.includes('pg_temp%')) return (opts.keepCols ?? dbCols.audit_trail).map(column_name => ({ column_name }));
      if (sql.includes('table_schema = $1 AND table_name = $2')) return (opts.keepCols ?? dbCols.audit_trail).map(column_name => ({ column_name }));
      if (sql.includes('COUNT(*)::int AS n')) return [{ n: opts.keepCount ?? 2 }];
      throw new Error(`unexpected tx query: ${sql}`);
    }),
    $executeRawUnsafe: vi.fn(async (sql: string, ...args: unknown[]) => { log.push({ kind: 'x', sql, args }); return 0; }),
    // lockAuditChain's tagged-template call
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...args: unknown[]) => {
      const sql = strings.join('?');
      log.push({ kind: 'x', sql: sql.includes('pg_advisory_xact_lock') ? CHAIN_LOCK : sql, args });
      return 0;
    }),
  };
  // The audit writer records into the same order, with the client it was given.
  m.auditLog.mockImplementation(async (entry: { action: string }, client?: unknown) => {
    log.push({ kind: 'x', sql: `AUDIT ${entry.action}`, args: [entry, client] });
    return 'audit-row-id';
  });
  m.prisma.$transaction.mockImplementation(batchOr(async (fn: (t: unknown) => unknown, o?: unknown) => { log.push({ kind: 'x', sql: `TX ${JSON.stringify(o)}`, args: [] }); return fn(tx); }));
  const idx = (pred: (s: string) => boolean) => log.findIndex(e => pred(e.sql));
  const all = (pred: (s: string) => boolean) => log.filter(e => pred(e.sql));
  return { log, tx, idx, all };
}

const assets = Array.from({ length: 501 }, (_, i) => ({ id: uuid(1000 + i), name: `A${i}`, parent_id: i === 0 ? null : uuid(1000) }));
function fullBackup(extra: Record<string, any[]> = {}) {
  return {
    metadata: { version: '1.0.0', timestamp: '2026-01-01T00:00:00Z', generatedBy: 'cov', tableCount: 5, checksum: 'x' },
    data: {
      users: [
        { id: 'u-live', username: 'live', password_hash: SENTINEL, not_a_column: 'dropped' },
        { id: 'u-gone', username: 'gone', password_hash: SENTINEL },
        { id: 'u-plain', username: 'plain', password_hash: '$2b$from-backup' },
      ],
      password_history: [
        { id: 'h-live', user_id: 'u-live', password_hash: SENTINEL },
        { id: 'h-gone', user_id: 'u-live', password_hash: SENTINEL },
      ],
      asset_instances: assets,
      // ids in a backup that are not uuids are never used in the ANY($1::uuid[]) filter
      audit_trail: [],
      deviations: [{ id: 'd1', deviation_number: 'DEV-000042' }],
      ...extra,
    },
  } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps implementations: start every test from a batch-aware transaction.
  m.prisma.$transaction.mockImplementation(batchOr(async () => undefined));
  m.prisma.$executeRawUnsafe.mockImplementation(async () => 0);
  m.auditLog.mockImplementation(async () => 'audit-row-id');
  m.readSchemaGuards.mockImplementation((tx?: unknown) => m.realReadSchemaGuards(tx));
  m.liveFromBackup.mockImplementation(async () => []);
  m.liveFromPark.mockImplementation(async () => []);
  m.putBack.mockImplementation(async () => 0);
});

describe('restoreFromBackup — inside the transaction', () => {
  it('runs the full, ordered statement sequence and returns the preserved-row count', async () => {
    const w = wire({ keepCount: 3 });
    const preserved = await restoreFromBackup(fullBackup({ retired_table: [{ id: 1 }] }), { force: true, ...withAudit });
    expect(preserved).toBe(3);

    expect(w.log[0].sql).toBe('TX {"timeout":300000,"maxWait":30000}');
    // 2026-12-02 (F-03): the first statement lifts the database time limits for this transaction only.
    expect(w.log[1].sql).toBe(LIFT_QUERY_TIMEOUTS_SQL);
    // 2026-12-03: then the audit-chain lock, before anything locks audit_trail (the TRUNCATE): the
    // transaction writes its BACKUP_RESTORED row at the end, and one lock order (chain, then table)
    // keeps it from deadlocking with an audit writer.
    expect(w.log[2].sql).toBe(CHAIN_LOCK);
    expect(w.all(s => s === CHAIN_LOCK)).toHaveLength(1);
    expect(w.idx(s => s.includes('DISABLE TRIGGER'))).toBeGreaterThan(2);
    // 1) every user trigger on the restored tables is disabled, then re-enabled
    const disables = w.all(s => s.includes('DISABLE TRIGGER')).map(e => e.sql);
    const enables = w.all(s => s.includes('ENABLE TRIGGER') && !s.includes('DISABLE')).map(e => e.sql);
    expect(disables).toEqual(['ALTER TABLE "audit_trail" DISABLE TRIGGER "audit_trail_no_delete"', 'ALTER TABLE "asset_instances" DISABLE TRIGGER "trg_mirror_asset_instance_iud"']);
    expect(enables).toEqual(disables.map(s => s.replace('DISABLE', 'ENABLE')));
    const truncateAt = w.idx(s => s.startsWith('TRUNCATE TABLE'));
    expect(w.idx(s => s.includes('DISABLE TRIGGER'))).toBeLessThan(truncateAt);
    expect(w.idx(s => s.includes(' ENABLE TRIGGER'))).toBeGreaterThan(w.idx(s => s.startsWith('INSERT INTO "audit_trail"')));

    // 2) live audit rows are parked before the wipe, excluding the backup's own ids
    const park = w.log[w.idx(s => s.includes('CREATE TEMP TABLE audit_trail_keep'))];
    expect(park.args).toEqual([[]]);
    expect(w.idx(s => s.includes('CREATE TEMP TABLE audit_trail_keep'))).toBeLessThan(truncateAt);

    // 3) one TRUNCATE naming every table
    // FK-safe topological order, alphabetical within a layer
    expect(w.log[truncateAt].sql).toBe(`TRUNCATE TABLE ${['asset_instances', 'audit_trail', 'deviations', 'users', 'password_history'].map(t => `"${t}"`).join(', ')} CASCADE`);

    // 4) credentials: live hash re-applied only where the id still exists; unknown columns stripped
    const userInsert = JSON.parse(w.all(s => s.startsWith('INSERT INTO "users"'))[0].args[0] as string);
    expect(userInsert).toEqual([
      { id: 'u-live', username: 'live', password_hash: '$2b$live-user' },
      { id: 'u-gone', username: 'gone', password_hash: SENTINEL },
      { id: 'u-plain', username: 'plain', password_hash: '$2b$from-backup' },
    ]);
    const histInsert = JSON.parse(w.all(s => s.startsWith('INSERT INTO "password_history"'))[0].args[0] as string);
    expect(histInsert.map((h: any) => h.password_hash)).toEqual(['$2b$live-hist', SENTINEL]);

    // 5) self-references: NULL on insert (in 500-row batches), patched after
    const assetInserts = w.all(s => s.startsWith('INSERT INTO "asset_instances"'));
    expect(assetInserts).toHaveLength(2);
    const firstBatch = JSON.parse(assetInserts[0].args[0] as string);
    expect(firstBatch).toHaveLength(500);
    expect(firstBatch.every((r: any) => r.parent_id === null)).toBe(true);
    const fixups = w.all(s => s.startsWith('UPDATE "asset_instances" t'));
    expect(fixups).toHaveLength(1); // 500 children fit one batch; the root has no parent and is skipped
    expect(fixups[0].sql).toContain('SET "parent_id" = s."parent_id"');
    const patched = JSON.parse(fixups[0].args[0] as string);
    expect(patched).toHaveLength(500);
    expect(patched[0]).toEqual({ id: uuid(1001), parent_id: uuid(1000) });
    // empty tables are not inserted at all
    expect(w.all(s => s.startsWith('INSERT INTO "audit_trail" SELECT * FROM jsonb'))).toHaveLength(0);
    // a table only the backup knows is skipped, not created
    expect(w.all(s => s.includes('retired_table'))).toHaveLength(0);

    // 6) parked rows come back, then sequences are realigned (audit_trail always)
    expect(w.idx(s => s.startsWith('INSERT INTO "audit_trail" ("id", "action", "chain_position") SELECT'))).toBeGreaterThan(-1);
    const setvals = w.all(s => s.includes('setval')).map(e => e.sql);
    expect(setvals.some(s => s.includes("'audit_trail_chain_position_seq'"))).toBe(true);
    expect(setvals.some(s => s.includes("'deviation_number_seq'"))).toBe(true);
    expect(setvals.some(s => s.includes("'qnn_seq'"))).toBe(false); // quality_notifications not restored

    // 7) P-1 (2026-12-03): the triggers that move the reference-list cache counters were disabled, so the
    // restore moves them itself - inside its own transaction, as its LAST statement (the counter rows are
    // then locked only for the commit).
    expect(w.log[w.log.length - 1].sql).toBe(BUMP_ALL_CACHE_VERSIONS_SQL);
    expect(w.all(s => s === BUMP_ALL_CACHE_VERSIONS_SQL)).toHaveLength(1);
    // 8) A12 (2026-12-03): every session ends inside the same transaction, just before the bump.
    expect(w.log[w.log.length - 2].sql).toBe(END_ALL_SESSIONS_SQL);
    expect(w.all(s => s === END_ALL_SESSIONS_SQL)).toHaveLength(1);
    // 9) 2026-12-03: the BACKUP_RESTORED row is written in the SAME transaction (through its client),
    // after the last sequence resync and before the sessions end - built from the preserved-row count.
    const auditAt = w.idx(s => s === 'AUDIT BACKUP_RESTORED');
    expect(auditAt).toBe(w.log.length - 3);
    expect(w.all(s => s.startsWith('AUDIT '))).toHaveLength(1);
    const lastSetval = w.log.map(e => e.sql).findLastIndex(s => s.includes('setval'));
    expect(auditAt).toBeGreaterThan(lastSetval);
    expect(w.log[auditAt].args).toEqual([restoredEntry(3), w.tx]);
  });

  it('a failed BACKUP_RESTORED write fails the restore inside its transaction: no session end, no counter move after it', async () => {
    const w = wire();
    m.auditLog.mockImplementation(async (entry: { action: string }) => {
      w.log.push({ kind: 'x', sql: `AUDIT ${entry.action}`, args: [] });
      throw new Error('audit write failed');
    });
    await expect(restoreFromBackup(fullBackup(), { force: true, ...withAudit })).rejects.toThrow('audit write failed');
    // The error propagated out of the transaction callback (so Prisma rolls the whole restore back):
    // nothing ran after the failed write.
    expect(w.log.at(-1)!.sql).toBe('AUDIT BACKUP_RESTORED');
    expect(w.all(s => s === END_ALL_SESSIONS_SQL)).toHaveLength(0);
    expect(w.all(s => s === BUMP_ALL_CACHE_VERSIONS_SQL)).toHaveLength(0);
  });

  it('refuses to run without the BACKUP_RESTORED entry, before reading anything', async () => {
    const w = wire();
    await expect(restoreFromBackup(fullBackup(), { force: true } as any)).rejects.toThrow(/auditEntry is required/);
    expect(m.prisma.$queryRawUnsafe).not.toHaveBeenCalled();
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
    expect(w.log).toEqual([]);
  });

  it('passes only well-formed uuids from the backup into the audit parking filter', async () => {
    const w = wire();
    await restoreFromBackup(fullBackup({ audit_trail: [{ id: uuid(7), action: 'A' }, { id: 'not-a-uuid', action: 'B' }, { id: 42, action: 'C' }] }), { force: true, ...withAudit });
    expect(w.log[w.idx(s => s.includes('CREATE TEMP TABLE audit_trail_keep'))].args).toEqual([[uuid(7)]]);
  });

  // WAPT-14 (operator 2026-12-16, DECISIONS #88): a record redacted, or edited by the Super Admin, after the backup
  // was taken keeps the server's copy. Decided before the trail is emptied, whatever `force` says; that copy is parked
  // like a row the backup lacks, and the backup's copy is never loaded.
  it('WAPT-14: a record whose server copy is kept is parked from the server and not loaded from the backup', async () => {
    const w = wire({ keepCount: 3 });
    const order: string[] = [];
    m.liveFromBackup.mockImplementation(async (client: unknown, rows: unknown) => {
      order.push('decide');
      expect(client).toBe(w.tx);
      expect(rows).toEqual([{ id: uuid(7), action: 'REDACTED_HERE' }, { id: uuid(8), action: 'A' }]);
      w.log.push({ kind: 'q', sql: 'DECIDE KEPT COPIES', args: [] });
      return [{ id: uuid(7), position: '7', recordIds: ['r-1'] }];
    });
    const auditEntry = vi.fn(restoredEntry);
    await restoreFromBackup(fullBackup({ audit_trail: [{ id: uuid(7), action: 'REDACTED_HERE' }, { id: uuid(8), action: 'A' }] }), { force: true, auditEntry });
    expect(order).toEqual(['decide']);
    // decided after the chain lock, before the trail is parked and emptied
    const decided = w.idx(s => s === 'DECIDE KEPT COPIES');
    expect(decided).toBeGreaterThan(w.idx(s => s === CHAIN_LOCK));
    expect(decided).toBeLessThan(w.idx(s => s.includes('CREATE TEMP TABLE audit_trail_keep')));
    expect(decided).toBeLessThan(w.idx(s => s.startsWith('TRUNCATE')));
    // the kept record is NOT in the "backup has it" list, so the server's copy is parked ...
    expect(w.log[w.idx(s => s.includes('CREATE TEMP TABLE audit_trail_keep'))].args).toEqual([[uuid(8)]]);
    // ... and the backup's copy of it is not inserted
    const inserted = w.all(s => s.startsWith('INSERT INTO "audit_trail" SELECT * FROM jsonb')).flatMap(e => JSON.parse(e.args[0] as string));
    expect(inserted).toEqual([{ id: uuid(8), action: 'A' }]);
    // the record names it on its own: 3 rows came back from the park, 1 of them the kept copy
    expect(auditEntry).toHaveBeenCalledWith(2, { schemaProblemsRemaining: [], auditRowsKeptFromServer: 1, auditRecordsKeptFromServer: [uuid(7)] });
  });

  it('WAPT-14: nothing kept leaves the backup\'s rows and the park filter as before', async () => {
    const w = wire();
    await restoreFromBackup(fullBackup({ audit_trail: [{ id: uuid(7), action: 'A' }] }), { force: true, ...withAudit });
    expect(m.liveFromBackup).toHaveBeenCalledTimes(1);
    expect(w.log[w.idx(s => s.includes('CREATE TEMP TABLE audit_trail_keep'))].args).toEqual([[uuid(7)]]);
    const inserted = w.all(s => s.startsWith('INSERT INTO "audit_trail" SELECT * FROM jsonb')).flatMap(e => JSON.parse(e.args[0] as string));
    expect(inserted).toEqual([{ id: uuid(7), action: 'A' }]);
  });

  it('resyncs audit_trail even when the backup carried no audit table', async () => {
    const w = wire();
    const b = fullBackup();
    delete b.data.audit_trail;
    await restoreFromBackup(b, { force: true, ...withAudit });
    expect(w.all(s => s.includes("'audit_trail_chain_position_seq'"))).toHaveLength(1);
  });

  // INJ-06 (security audit 2026-12-10): the protections are read before the restore touches anything
  // and again before its audit row; a loss rolls the whole transaction back.
  it('INJ-06: reads the protections after the chain lock and before any trigger is disabled, again after the resync and before the BACKUP_RESTORED row', async () => {
    const w = wire();
    const auditEntry = vi.fn(restoredEntry);
    await restoreFromBackup(fullBackup(), { force: true, auditEntry });
    const reads = w.log.map((e, i) => (e.sql === REQUIRED_SCHEMA_QUERY ? i : -1)).filter(i => i >= 0);
    expect(reads).toHaveLength(2);
    expect(reads[0]).toBeGreaterThan(w.idx(s => s === CHAIN_LOCK));
    expect(reads[0]).toBeLessThan(w.idx(s => s.includes('DISABLE TRIGGER')));
    expect(reads[1]).toBeGreaterThan(w.log.map(e => e.sql).findLastIndex(s => s.includes(' ENABLE TRIGGER') && !s.includes('DISABLE')));
    expect(reads[1]).toBeGreaterThan(w.log.map(e => e.sql).findLastIndex(s => s.includes('setval')));
    expect(reads[1]).toBeLessThan(w.idx(s => s === 'AUDIT BACKUP_RESTORED'));
    // pg_catalog first for each reading, and the search path put back after it
    const paths = w.all(s => s.includes("set_config('search_path'")).map(e => e.args[0]);
    expect(paths).toEqual(['pg_catalog, public', '"public"', 'pg_catalog, public', '"public"']);
    expect(auditEntry).toHaveBeenCalledWith(2, { schemaProblemsRemaining: [], auditRowsKeptFromServer: 0, auditRecordsKeptFromServer: [] });
  });

  it('INJ-06: a protection lost by the end (a trigger left disabled) refuses the restore before its audit row; nothing after it runs', async () => {
    const w = wire({ guardRows: [[], ['REQUIRED trigger audit_trail_no_delete: present but DISABLED (tgenabled=D)']] });
    const err = await restoreFromBackup(fullBackup(), { force: true, ...withAudit }).catch(e => e);
    expect(err).toMatchObject({ statusCode: 400, code: 'RESTORE_REMOVES_PROTECTIONS' });
    expect(err.message).toContain('REQUIRED trigger audit_trail_no_delete: present but DISABLED (tgenabled=D)');
    expect(w.all(s => s.startsWith('AUDIT '))).toHaveLength(0);
    expect(w.all(s => s === END_ALL_SESSIONS_SQL)).toHaveLength(0);
    expect(w.all(s => s === BUMP_ALL_CACHE_VERSIONS_SQL)).toHaveLength(0);
  });

  it('INJ-06: what the database already lacked is recorded on the row, never refused', async () => {
    const pre = ['REQUIRED trigger trg_cache_version_blocks: MISSING from the migrated schema'];
    wire({ guardRows: [pre, pre] });
    const auditEntry = vi.fn(restoredEntry);
    await restoreFromBackup(fullBackup(), { force: true, auditEntry });
    expect(auditEntry).toHaveBeenCalledWith(2, { schemaProblemsRemaining: pre, auditRowsKeptFromServer: 0, auditRecordsKeptFromServer: [] });
  });
});

describe('restoreFromBackup — before the transaction', () => {
  it('names omitted tables without the §11 warning when audit_trail is present, and never opens a transaction', async () => {
    wire();
    const b = fullBackup();
    delete b.data.deviations;
    const err = await restoreFromBackup(b, withAudit).catch(e => e);
    expect(err).toMatchObject({ statusCode: 400, code: 'BACKUP_INCOMPLETE' });
    expect(err.message).toBe(
      'Backup omits 1 table(s) that exist in this database: deviations. Restore truncates every table, so these would be permanently emptied. '
      + 'Re-export a full backup, or pass force=true to accept the data loss.',
    );
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  // AUTH-03 / DB-11 (2026-12-10): the live schema refuses two User IDs that differ
  // only in case, so such a backup is refused before anything is touched.
  it('a backup with two User IDs differing only in case, or two accounts on one directory entry, is refused up front, naming them', async () => {
    wire();
    const b = fullBackup();
    b.data.users.push(
      { id: 'u-live-upper', username: 'LIVE', password_hash: SENTINEL },
      { id: 'u-dn-a', username: 'dna', password_hash: SENTINEL, ldap_dn: 'CN=Shared,DC=corp' },
      { id: 'u-dn-b', username: 'dnb', password_hash: SENTINEL, ldap_dn: 'cn=shared,dc=corp' },
    );
    const err = await restoreFromBackup(b, { ...withAudit, force: true }).catch(e => e);
    expect(err).toMatchObject({ statusCode: 400, code: 'BACKUP_USER_ID_CLASH' });
    expect(err.message).toBe(
      'This backup holds accounts that differ only in upper / lower case, or share one directory entry: '
      + 'User IDs LIVE, live; one directory entry for dna, dnb. '
      + 'This version allows one account per User ID whatever its case. Nothing was restored.',
    );
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('tables in an FK cycle are restored after every acyclic table, in name order', async () => {
    const { getAllTables } = await import('../backup.repository.js');
    m.prisma.$queryRawUnsafe.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM pg_tables')) return ['zeta', 'cyc_b', 'cyc_a', 'alpha', '_prisma_migrations'].map(tablename => ({ tablename }));
      return [
        { table_name: 'cyc_a', referenced_table: 'cyc_b' },
        { table_name: 'cyc_b', referenced_table: 'cyc_a' },
        { table_name: 'zeta', referenced_table: 'alpha' },
        { table_name: 'alpha', referenced_table: 'alpha' },       // self-reference: ignored here
        { table_name: 'zeta', referenced_table: 'not_listed' },   // outside the set: ignored
      ];
    });
    expect(await getAllTables()).toEqual(['alpha', 'zeta', 'cyc_a', 'cyc_b']);
  });
});

describe('buildSqlScript (the .sql export) over a fake catalog', () => {
  it('writes self-references NULL, patches them after every row exists, and casts enum arrays', async () => {
    const { buildSqlScript } = await import('../backup.service.js');
    const rows: Record<string, any[]> = {
      asset_instances: [
        { id: 'p1', name: "O'Block", parent_id: null },
        { id: 'c1', name: 'Area', parent_id: 'p1' },
      ],
      notification_rules: [{ id: 'r1', event_types: ['DEVICE_ONLINE', 'DEVICE_OFFLINE'] }],
      empty_table: [],
    };
    m.prisma.$queryRawUnsafe.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM pg_tables')) return Object.keys(rows).map(tablename => ({ tablename }));
      if (sql.includes('key_column_usage')) return [{ table_name: 'asset_instances', column_name: 'parent_id', is_nullable: 'YES' }];
      if (sql.includes("constraint_type = 'FOREIGN KEY'")) return [];
      if (sql.includes("data_type = 'ARRAY'")) return [{ table_name: 'notification_rules', column_name: 'event_types', udt_name: '_NotificationEventType' }];
      if (sql.includes('ORDER BY table_name, ordinal_position')) return []; // no timestamptz columns: SELECT *
      const count = /COUNT\(\*\)::bigint AS c FROM "(\w+)"/.exec(sql);
      if (count) return [{ c: BigInt(rows[count[1]].length) }];
      const select = /^SELECT \* FROM "(\w+)"/.exec(sql);
      if (select) return rows[select[1]].map(r => ({ ...r }));
      throw new Error(`unexpected: ${sql}`);
    });
    const { sqlContent, totalRecords } = await buildSqlScript('cov-user');
    expect(totalRecords).toBe(3);
    expect(sqlContent).toContain('-- Generated By: cov-user');
    expect(sqlContent).toContain('-- Table: empty_table (0 rows)');
    expect(sqlContent).toContain(`INSERT INTO "asset_instances" ("id", "name", "parent_id") VALUES ('c1', 'Area', NULL);`);
    expect(sqlContent).toContain(`INSERT INTO "asset_instances" ("id", "name", "parent_id") VALUES ('p1', 'O''Block', NULL);`);
    expect(sqlContent).toContain('-- Self-referencing FKs, applied once every row exists (1 rows).');
    expect(sqlContent).toContain(`UPDATE "asset_instances" SET "parent_id" = 'p1' WHERE "id" = 'c1';`);
    expect(sqlContent).toContain(`'{"DEVICE_ONLINE","DEVICE_OFFLINE"}'::"NotificationEventType"[]`);
    // the fix-ups run after every data row (a quoted table name), inside the one transaction
    expect(sqlContent.indexOf('UPDATE "asset_instances"')).toBeGreaterThan(sqlContent.lastIndexOf('INSERT INTO "'));
    // DB-08 part 2: then the audit chain numbering is raised to the loaded trail, never lowered,
    // before the triggers are re-armed.
    const headAt = sqlContent.indexOf('INSERT INTO audit_chain_head');
    expect(headAt).toBeGreaterThan(sqlContent.lastIndexOf('INSERT INTO "'));
    expect(sqlContent).toContain('GREATEST(audit_chain_head.last_position, EXCLUDED.last_position)');
    expect(sqlContent.lastIndexOf('ENABLE TRIGGER')).toBeGreaterThan(headAt);
    expect(sqlContent.indexOf('BEGIN;')).toBeLessThan(sqlContent.indexOf('TRUNCATE'));
    expect(sqlContent.trimEnd().endsWith('COMMIT;')).toBe(true);
  });
});

describe('preserveUnbackedAuditRows', () => {
  it('a schema-qualified keep table is read through information_schema, renumbers collisions, inserts by position', async () => {
    const w = wire({ keepCount: 5 });
    const n = await preserveUnbackedAuditRows(w.tx, 'digilog_keep.audit_trail');
    expect(n).toBe(5);
    const colQuery = w.log.find(e => e.sql.includes('table_schema = $1 AND table_name = $2'))!;
    expect(colQuery.args).toEqual(['digilog_keep', 'audit_trail']);
    expect(w.log.find(e => e.sql.startsWith('DELETE FROM'))!.sql).toBe('DELETE FROM "digilog_keep"."audit_trail" k WHERE EXISTS (SELECT 1 FROM "audit_trail" a WHERE a.id = k.id)');
    expect(w.log.some(e => e.sql.includes('UPDATE "digilog_keep"."audit_trail" k SET chain_position = mx.m + coll.rn'))).toBe(true);
    expect(w.log.at(-1)!.sql).toBe('INSERT INTO "audit_trail" ("id", "action", "chain_position") SELECT "id", "action", "chain_position" FROM "digilog_keep"."audit_trail" ORDER BY "chain_position"');
  });

  it('without a chain_position column it skips renumbering and orders by id', async () => {
    const w = wire({ dbCols: { audit_trail: ['id', 'action'] } as any, keepCols: ['id', 'action', 'dropped_col'] });
    await preserveUnbackedAuditRows(w.tx, 'audit_trail_keep');
    expect(w.log.some(e => e.sql.includes('SET chain_position'))).toBe(false);
    // a column the live table no longer has is left out of the copy
    expect(w.log.at(-1)!.sql).toBe('INSERT INTO "audit_trail" ("id", "action") SELECT "id", "action" FROM "audit_trail_keep" ORDER BY "id"');
  });

  it('copies nothing when no rows remain, or when the keep table has no id column', async () => {
    let w = wire({ keepCount: 0 });
    expect(await preserveUnbackedAuditRows(w.tx, 'audit_trail_keep')).toBe(0);
    expect(w.log.some(e => e.sql.startsWith('INSERT INTO "audit_trail"'))).toBe(false);
    w = wire({ keepCols: ['action'] });
    expect(await preserveUnbackedAuditRows(w.tx, 'audit_trail_keep')).toBe(0);
    expect(w.tx.$executeRawUnsafe).not.toHaveBeenCalled();
  });

  it('refuses an unsafe keep-table name before running any SQL', async () => {
    const w = wire();
    await expect(preserveUnbackedAuditRows(w.tx, 'evil;drop.audit_trail')).rejects.toThrow(/^Refusing to use unsafe SQL identifier: "evil;drop"$/);
    await expect(preserveUnbackedAuditRows(w.tx, 'audit trail')).rejects.toThrow(/unsafe SQL identifier/);
    expect(w.tx.$queryRawUnsafe).not.toHaveBeenCalled();
  });
});

describe('restoreDump (pg_dump archive restore)', () => {
  /** How a reading of the protections (INJ-06) shows in the recorded order. */
  const READ_GUARDS = 'READ PROTECTIONS';
  /** How the archive's audit-history check (INJ-06, rest) shows in the recorded order. */
  const CHECK_HISTORY = 'CHECK AUDIT HISTORY';
  /** How renewing the app's database connections (2026-12-16) shows in the recorded order. */
  const RENEW = 'RENEW CONNECTIONS';
  const CLEAN_HISTORY = { totalRows: 12, preChainRows: 0, chainedRows: 12, checksumFailures: 0, linkFailures: 0, changedRecords: 0, samples: [] };
  const CLEAN: SchemaGuardState = { problems: [], bodies: { block_audit_trail_delete: 'b1' } };
  const sa = { userId: 'cov-sa', userSub: 's', userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'sess' } as any;
  const archive = Buffer.concat([Buffer.from('PGDMP'), Buffer.alloc(64)]);
  let order: string[];
  /** The schema this run parked the live audit trail in (read back from its CREATE SCHEMA). */
  let park: string;
  /** The park schemas in the fake database, kept up to date by the DDL the code runs. */
  let schemas: Set<string>;
  const parkedBy = (sql: string) => /^CREATE SCHEMA (digilog_keep_[0-9a-f]+)$/.exec(sql)?.[1];
  /** Applies a statement's effect on the park schemas. */
  function track(sql: string) {
    park = parkedBy(sql) ?? park;
    if (parkedBy(sql)) schemas.add(parkedBy(sql)!);
    const ren = /^ALTER SCHEMA "(\w+)" RENAME TO (\w+)$/.exec(sql);
    if (ren) { schemas.delete(ren[1]); schemas.add(ren[2]); }
    const drop = /^DROP SCHEMA IF EXISTS "?(\w+)"? CASCADE$/.exec(sql);
    if (drop) schemas.delete(drop[1]);
  }

  /** SHOW server_version, the keep-schema DDL and the reset all go through $executeRawUnsafe / $queryRawUnsafe. */
  function wireDump(opts: { restoreFails?: number; rollbackFails?: boolean; dumpFails?: boolean; preserveFails?: boolean; liveParks?: string[]; archiveParks?: string[]; guardReadings?: SchemaGuardState[]; auditHistory?: { ok: boolean; report: unknown } } = {}) {
    order = [];
    park = '';
    // INJ-06, rest: the archive's audit history, checked against this run's park (OK by default).
    m.checkDumpAuditHistory.mockImplementation(async (keep: string) => {
      order.push(`${CHECK_HISTORY} ${keep === park ? 'park' : keep}`);
      return opts.auditHistory ?? { ok: true, report: { ...CLEAN_HISTORY } };
    });
    // INJ-06: each reading of the protections (before, after) answers the next state given (clean by default).
    const readings = [...(opts.guardReadings ?? [])];
    m.readSchemaGuards.mockImplementation(async () => { order.push(READ_GUARDS); return readings.shift() ?? CLEAN; });
    m.renewConnections.mockImplementation(async () => { order.push(RENEW); return true; });
    schemas = new Set(opts.liveParks ?? []);
    let restoreCalls = 0;
    m.prisma.$queryRawUnsafe.mockImplementation(async (sql: string) => {
      if (sql === 'SHOW server_version') return [{ server_version: '18.3' }];
      if (sql.includes('FROM pg_namespace')) return [...schemas].sort().map(nspname => ({ nspname }));
      throw new Error(`unexpected: ${sql}`);
    });
    m.prisma.$executeRawUnsafe.mockImplementation((sql: string) => lazy(async () => { order.push(note(sql)); track(sql); return 0; }));
    m.runPgDump.mockImplementation(async (path: string) => {
      order.push(`pg_dump ${path.endsWith('pre-restore-safety.dump') ? 'safety' : path}`);
      if (opts.dumpFails) throw new PgToolError('PG_TOOL_NOT_FOUND', 'pg_dump.exe was not found.', null, '');
    });
    m.runPgRestore.mockImplementation(async (path: string) => {
      restoreCalls++;
      const which = path.endsWith('pre-restore-safety.dump') ? 'safety' : path.endsWith('upload.dump') ? 'upload' : path;
      order.push(`pg_restore ${which}`);
      if (which === 'upload' && opts.restoreFails) throw new PgToolError('PG_TOOL_FAILED', 'pg_restore: error: could not execute query', 1, '');
      if (which === 'safety' && opts.rollbackFails) throw new PgToolError('PG_TOOL_FAILED', 'pg_restore: error: connection lost', 1, '');
      // a loaded archive brings its own park schemas with it
      if (which === 'upload') for (const p of opts.archiveParks ?? []) schemas.add(p);
      return { stderr: '' };
    });
    m.prisma.$transaction.mockImplementation(batchOr(async () => {
      order.push('preserve audit rows');
      // a Prisma failure: its text embeds source paths and must never reach the client
      if (opts.preserveFails) throw new Error('Invalid `tx.$executeRawUnsafe()` invocation in C:/app/backup.repository.ts:772');
      return 7;
    }));
    return () => restoreCalls;
  }

  it('is refused for anyone but a Super Admin, before anything is touched', async () => {
    wireDump();
    await expect(restoreDump(archive, { ...sa, userRole: 'ADMIN' }, { reason: 'Unit test restore reason' })).rejects.toMatchObject({ statusCode: 403, code: 'BACKUP_UNSIGNED' });
    expect(m.runPgDump).not.toHaveBeenCalled();
    expect(m.prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    expect(m.clearReferenceListCache).not.toHaveBeenCalled(); // nothing was touched
  });

  it('success: safety dump → park the audit trail → reset → load → bring rows back → drop the park → audit', async () => {
    wireDump();
    const res = await restoreDump(archive, sa, { reason: 'Unit test restore reason' });
    expect(res).toMatchObject({ success: true, message: 'Database restored successfully from pg_dump archive.', backupVersion: 'pg_dump' });
    expect(park).toMatch(/^digilog_keep_[0-9a-f]{16}$/);
    // 2026-12-02 (F-03): the trail copy and the schema reset each run in one
    // transaction with the database time limits lifted.
    expect(order).toEqual([
      // INJ-06: the protections are read before anything is touched ...
      READ_GUARDS,
      'pg_dump safety',
      `CREATE SCHEMA ${park}`,
      LIFT,
      `CREATE TABLE ${park}.audit_trail AS SELECT * FROM public.audit_trail`,
      LIFT,
      'DROP SCHEMA public CASCADE',
      'CREATE SCHEMA public',
      'pg_restore upload',
      // 2026-12-16: the schema's types were made again under new numbers: the app's connections are renewed first thing.
      RENEW,
      // INJ-06, rest (2026-12-14): the archive's audit history, against this run's park, before any live row comes back.
      `${CHECK_HISTORY} park`,
      'preserve audit rows',
      // ... and again after the load, while a refusal can still roll back to the safety dump.
      READ_GUARDS,
      `DROP SCHEMA IF EXISTS "${park}" CASCADE`,
      // A12 (2026-12-03): every session ends right after the load.
      END_ALL_SESSIONS_SQL,
      // P-1 (2026-12-03): pg_restore ran with triggers disabled, so the cache counters are moved after the
      // load (and the in-process copies cleared), before the BACKUP_RESTORED row.
      BUMP,
    ]);
    expect(m.clearReferenceListCache).toHaveBeenCalledTimes(1);
    // D5: the server major comes from SHOW server_version's own column
    expect(m.runPgDump.mock.calls[0][1]).toEqual({ serverMajor: 18 });
    expect(m.auditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: 'BACKUP_RESTORED', userId: 'cov-sa',
      afterValue: expect.objectContaining({ format: 'dump', bytes: archive.length, auditRowsPreserved: 7, schemaProtectionsChecked: true, schemaProblemsRemaining: [],
        forced: false, auditHistoryChecked: { rowsVerified: 12 } }),
      signatureMeaning: 'Database restored from pg_dump archive by administrator (full schema + data)',
    }));
    // P-6 (2026-12-15): the planner statistics are refreshed once, after the BACKUP_RESTORED row.
    expect(m.refreshPlannerStatistics).toHaveBeenCalledTimes(1);
    expect(m.refreshPlannerStatistics.mock.invocationCallOrder[0]).toBeGreaterThan(m.auditLog.mock.invocationCallOrder[0]);
    // the temp dir (archive + safety dump) is removed
    const uploadPath = m.runPgRestore.mock.calls[0][0] as string;
    expect(existsSync(dirname(uploadPath))).toBe(false);
  });

  describe('INJ-06, rest (2026-12-14): the archive\'s audit history', () => {
    const BAD = { totalRows: 40, preChainRows: 0, chainedRows: 40, checksumFailures: 1, linkFailures: 2, changedRecords: 3,
      samples: [{ index: 9, id: 'row-9', position: '9', kind: 'checksum' }] };

    it('a history that does not verify, or changes a record this server has, is rolled back: 400 with the report, nothing carried, nothing audited', async () => {
      wireDump({ auditHistory: { ok: false, report: BAD } });
      const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
      // The shape the route answers as 400 BACKUP_AUDIT_CHAIN_INVALID + chainReport (the Backup page's "Restore anyway").
      expect(err).toMatchObject({ statusCode: 400, chainReport: BAD });
      expect(err.code).toBeUndefined();
      expect(err.message).toBe(
        'BACKUP_AUDIT_CHAIN_INVALID: 1 of 40 audit rows do not match their stored checksum; 2 chain link(s) are broken (rows inserted or deleted); '
        + '3 audit record(s) differ from the same record on this server (changed here without a recorded redaction or Super Admin edit, or changed in the file). '
        + 'This means the audit history in this file cannot be proven intact — either it was altered, or those rows already failed verification in the source database when the backup was taken. '
        + 'Review before proceeding; restoring anyway is permitted and is recorded in the audit trail. The database was rolled back to its pre-restore state.',
      );
      const at = order.indexOf(`${CHECK_HISTORY} park`);
      expect(order.slice(at - 2)).toEqual([
        'pg_restore upload', RENEW, `${CHECK_HISTORY} park`,
        LIFT, 'DROP SCHEMA public CASCADE', 'CREATE SCHEMA public', 'pg_restore safety', RENEW,
        `DROP SCHEMA IF EXISTS "${park}" CASCADE`,
      ]);
      expect(order).not.toContain('preserve audit rows');
      expect(order).not.toContain(BUMP);
      expect(m.auditLog).not.toHaveBeenCalled();
      expect(m.refreshPlannerStatistics).not.toHaveBeenCalled(); // P-6: only after a restore that happened
    });

    it('"Restore anyway" (force) skips the check and says so on the BACKUP_RESTORED row', async () => {
      wireDump({ auditHistory: { ok: false, report: BAD } });
      const res = await restoreDump(archive, sa, { reason: 'Unit test restore reason', force: true });
      expect(res.success).toBe(true);
      expect(m.checkDumpAuditHistory).not.toHaveBeenCalled();
      const row = (m.auditLog.mock.calls as unknown as Array<[{ afterValue: Record<string, unknown>; signatureMeaning: string }]>)[0][0];
      expect(row.afterValue).toMatchObject({ format: 'dump', forced: true });
      expect(row.afterValue).not.toHaveProperty('auditHistoryChecked');
      expect(row.signatureMeaning).toBe('Database restored from pg_dump archive by administrator (full schema + data; audit-history verification BYPASSED)');
    });

    it('a refusal whose rollback fails is RESTORE_FAILED_NO_ROLLBACK, naming the refusal and the safety copy', async () => {
      wireDump({ auditHistory: { ok: false, report: BAD }, rollbackFails: true });
      const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
      expect(err.code).toBe('RESTORE_FAILED_NO_ROLLBACK');
      expect(err.message).toMatch(/^BACKUP_AUDIT_CHAIN_INVALID: 1 of 40 audit rows .* CRITICAL: the rollback ALSO failed/);
      await rm(err.keepDir, { recursive: true, force: true });
    });

    it('a check that cannot run is a failed restore like any other: rolled back, its raw text kept out of the answer', async () => {
      wireDump();
      m.checkDumpAuditHistory.mockRejectedValueOnce(new Error('relation "audit_trail" does not exist at C:/app/dump-audit-check.ts:40'));
      const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
      expect(err).toMatchObject({ code: 'RESTORE_FAILED' });
      expect(err.message).toBe('An internal error stopped the restore (details are in the server log). The database was rolled back to its pre-restore state.');
      expect(order).not.toContain('preserve audit rows');
    });
  });

  it('a failed load is rolled back from the safety dump → RESTORE_FAILED, temp dir removed, nothing audited', async () => {
    wireDump({ restoreFails: 1 });
    const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
    expect(err).toMatchObject({ code: 'RESTORE_FAILED' });
    expect(err.message).toBe('pg_restore: error: could not execute query The database was rolled back to its pre-restore state.');
    expect(m.refreshPlannerStatistics).not.toHaveBeenCalled();
    // ...then the parked audit trail is dropped (D-DB-10). The connections are renewed after the failed load too
    // (the schema was emptied) and after the rollback's load (2026-12-16).
    expect(order.slice(-5, -1)).toEqual(['DROP SCHEMA public CASCADE', 'CREATE SCHEMA public', 'pg_restore safety', RENEW]);
    expect(order.slice(order.indexOf('pg_restore upload'), order.indexOf('pg_restore upload') + 2)).toEqual(['pg_restore upload', RENEW]);
    expect(m.renewConnections).toHaveBeenCalledTimes(2);
    expect(m.auditLog).not.toHaveBeenCalled();
    // Rolled back from the safety dump, with triggers off too: the in-process copies are dropped anyway,
    // and the counters are NOT moved (only a successful load moves them).
    expect(m.clearReferenceListCache).toHaveBeenCalledTimes(1);
    expect(order).not.toContain(BUMP);
    expect(existsSync(dirname(m.runPgRestore.mock.calls[0][0] as string))).toBe(false);
  });

  it('a failure while bringing audit rows back is also rolled back — and its raw text never reaches the client', async () => {
    wireDump({ preserveFails: true });
    const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
    expect(err).toMatchObject({ code: 'RESTORE_FAILED' });
    expect(err.message).toBe('An internal error stopped the restore (details are in the server log). The database was rolled back to its pre-restore state.');
    expect(err.message).not.toMatch(/Invalid `|backup\.repository\.ts/);
    expect(order.slice(-3)).toEqual(['pg_restore safety', RENEW, `DROP SCHEMA IF EXISTS "${park}" CASCADE`]);
  });

  // BR-100 hole (2026-10-22): the park was always `digilog_keep`, and pg_restore
  // --clean drops every object the archive holds before loading it. An archive
  // that itself carried a digilog_keep (a dump taken during an in-app restore, or
  // after a failed one before D-DB-10) dropped the parked LIVE trail and loaded its
  // own stale copy, so the rows written after the backup were silently lost
  // (reproduced on digilog_restore_perf: 0 of 6 came back, restore "successful").
  it('an archive carrying a park schema cannot replace this run\'s: the park is unique per run, the rows come back from it, every park is dropped after', async () => {
    wireDump({ archiveParks: ['digilog_keep', 'digilog_keep_0123456789abcdef'] });
    const keepQueries: unknown[][] = [];
    const tx = {
      $queryRawUnsafe: vi.fn(async (q: string, ...args: unknown[]) => {
        if (q.includes('table_schema = $1')) { keepQueries.push(args); return [{ column_name: 'id' }, { column_name: 'chain_position' }]; }
        if (q.includes("table_name = 'audit_trail'")) return [{ column_name: 'id' }, { column_name: 'chain_position' }];
        if (q.includes('COUNT(*)')) return [{ n: 3 }];
        if (q.includes('GROUP BY lower(username)')) return []; // the user-index clash check (schema-guards.ts)
        throw new Error(`unexpected tx query: ${q}`);
      }),
      $executeRawUnsafe: vi.fn(async () => 0),
    };
    m.prisma.$transaction.mockImplementation(batchOr(async (fn: (t: unknown) => unknown) => { order.push('preserve audit rows'); return fn(tx); }));
    await restoreDump(archive, sa, { reason: 'Unit test restore reason' });
    const first = park;
    // the rows are brought back from THIS run's park, which no archive can name
    expect(keepQueries).toEqual([[first, 'audit_trail']]);
    // the archive's parks are untrusted: dropped, never carried over
    expect(order.slice(order.indexOf('preserve audit rows') + 1).sort()).toEqual([
      READ_GUARDS, // INJ-06: the reading after the load
      `DROP SCHEMA IF EXISTS "${first}" CASCADE`,
      'DROP SCHEMA IF EXISTS "digilog_keep" CASCADE',
      'DROP SCHEMA IF EXISTS "digilog_keep_0123456789abcdef" CASCADE',
      END_ALL_SESSIONS_SQL, // A12: every session ends after a successful load
      BUMP, // P-1: the cache counters move after a successful load
    ].sort());
    expect(schemas.size).toBe(0);
    wireDump();
    await restoreDump(archive, sa, { reason: 'Unit test restore reason' });
    expect(park).not.toBe(first);
  });

  // Operator decision 2026-10-22: a park schema already in the LIVE database is a
  // recovery copy an earlier failed restore left (RESTORE_FAILED_NO_ROLLBACK says
  // the trail is kept there). It is trusted: its rows come back like live rows the
  // backup lacks, and it is dropped only once they have. Before this, the next
  // successful restore dropped it unread.
  /** A carry-over transaction: records which park each step reads; one recorded deletion per earlier park. */
  const tracingTx = (keepQueries: unknown[][], deletionChecks: string[] = []) => ({
    $queryRawUnsafe: vi.fn(async (q: string, ...args: unknown[]) => {
      if (q.includes('table_schema = $1')) { keepQueries.push(args); return [{ column_name: 'id' }, { column_name: 'chain_position' }]; }
      if (q.includes("table_name = 'audit_trail'")) return [{ column_name: 'id' }, { column_name: 'chain_position' }];
      if (q.includes('COUNT(*)')) return [{ n: 2 }];
      if (q.includes('to_regclass')) return [{ ok: true }];
      if (q.includes('GROUP BY lower(username)')) return []; // the user-index clash check (schema-guards.ts)
      throw new Error(`unexpected tx query: ${q}`);
    }),
    $executeRawUnsafe: vi.fn(async (q: string) => {
      if (q.includes("'AUDIT_RECORD_DELETED'")) { deletionChecks.push(q); return 1; }
      return 0;
    }),
  });

  it('a park an earlier failed restore left is carried over: renamed out of any archive\'s reach, its rows brought back, dropped only after', async () => {
    wireDump({ liveParks: ['digilog_keep', 'digilog_keep_00000000000000aa'], archiveParks: ['digilog_keep'] });
    const keepQueries: unknown[][] = [];
    const deletionChecks: string[] = [];
    m.prisma.$transaction.mockImplementation(batchOr(async (fn: (t: unknown) => unknown) => { order.push('preserve audit rows'); return fn(tracingTx(keepQueries, deletionChecks)); }));
    await restoreDump(archive, sa, { reason: 'Unit test restore reason' });

    // renamed after the safety dump and before anything destructive, to names no archive holds
    const renames = order.map(s => /^ALTER SCHEMA "(\w+)" RENAME TO (digilog_keep_[0-9a-f]{16})$/.exec(s)).filter(Boolean) as RegExpExecArray[];
    expect(renames.map(r => r[1])).toEqual(['digilog_keep', 'digilog_keep_00000000000000aa']);
    const renamedTo = renames.map(r => r[2]);
    expect(order.indexOf('pg_dump safety')).toBeLessThan(order.indexOf(renames[0][0]));
    expect(order.indexOf(renames[1][0])).toBeLessThan(order.indexOf('DROP SCHEMA public CASCADE'));
    // this run's park first, then each earlier one
    expect(keepQueries).toEqual([[park, 'audit_trail'], [renamedTo[0], 'audit_trail'], [renamedTo[1], 'audit_trail']]);
    // a row a recorded hard delete names is removed from each EARLIER park before it
    // is carried (never from this run's park), checked against the restored trail and every earlier park
    expect(deletionChecks.map(q => /^DELETE FROM "(\w+)"\."audit_trail"/.exec(q)?.[1])).toEqual(renamedTo);
    for (const q of deletionChecks) {
      expect(q).toContain('FROM "audit_trail" d');
      for (const r of renamedTo) expect(q).toContain(`FROM "${r}"."audit_trail" d`);
    }
    // every park is gone once the rows are back - the archive's digilog_keep included
    expect(order.indexOf('preserve audit rows')).toBeLessThan(order.indexOf(`DROP SCHEMA IF EXISTS "${renamedTo[0]}" CASCADE`));
    expect(schemas.size).toBe(0);
    expect(m.auditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: 'BACKUP_RESTORED',
      afterValue: expect.objectContaining({ auditRowsPreserved: 6, auditRowsFromEarlierFailedRestore: 4, auditRowsSkippedAsDeleted: 2 }),
    }));
  });

  // WAPT-14 (operator 2026-12-16, DECISIONS #88): a record redacted, or edited by the Super Admin, after the archive was
  // taken gets the server's copy back from the park, inside the carry-over transaction and BEFORE the carry-over empties
  // the park of every row the restored trail holds. "Restore anyway" or not.
  it('WAPT-14: the server copies kept are put back from this run\'s park before the carry-over, and named on the record', async () => {
    wireDump();
    const steps: string[] = [];
    const keepQueries: unknown[][] = [];
    const tx = tracingTx(keepQueries);
    tx.$queryRawUnsafe.mockImplementation(async (q: string, ...args: unknown[]) => {
      if (q.includes('table_schema = $1')) { steps.push('carry over'); keepQueries.push(args); return [{ column_name: 'id' }, { column_name: 'chain_position' }]; }
      if (q.includes("table_name = 'audit_trail'")) return [{ column_name: 'id' }, { column_name: 'chain_position' }];
      if (q.includes('COUNT(*)')) return [{ n: 2 }];
      if (q.includes('GROUP BY lower(username)')) return [];
      throw new Error(`unexpected tx query: ${q}`);
    });
    m.prisma.$transaction.mockImplementation(batchOr(async (fn: (t: unknown) => unknown) => { order.push('preserve audit rows'); return fn(tx); }));
    m.liveFromPark.mockImplementation(async (client: unknown, schema: string) => {
      expect(client).toBe(tx);
      steps.push(`decide ${schema === park ? 'park' : schema}`);
      return [{ id: uuid(9), position: '9', recordIds: ['r-1'] }];
    });
    m.putBack.mockImplementation(async (client: unknown, schema: string, ids: string[]) => {
      expect(client).toBe(tx);
      steps.push(`put back ${schema === park ? 'park' : schema} ${ids.join(',')}`);
      return ids.length;
    });
    await restoreDump(archive, sa, { reason: 'Unit test restore reason', force: true });
    expect(steps).toEqual(['decide park', `put back park ${uuid(9)}`, 'carry over']);
    expect(m.auditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: 'BACKUP_RESTORED',
      afterValue: expect.objectContaining({ forced: true, auditRowsKeptFromServer: 1, auditRecordsKeptFromServer: [uuid(9)] }),
    }));
  });

  it('WAPT-14: a copy that cannot be put back fails the restore, which is rolled back', async () => {
    wireDump();
    m.prisma.$transaction.mockImplementation(batchOr(async (fn: (t: unknown) => unknown) => { order.push('preserve audit rows'); return fn(tracingTx([])); }));
    m.liveFromPark.mockImplementation(async () => [{ id: uuid(9), position: '9', recordIds: ['r-1'] }]);
    m.putBack.mockImplementation(async () => 0);
    const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
    expect(err).toMatchObject({ code: 'RESTORE_FAILED' });
    expect(err.message).toContain('The database was rolled back to its pre-restore state.');
    expect(m.auditLog).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'BACKUP_RESTORED' }));
  });

  it('when that carry-over fails, the earlier park is kept and the error names it; the archive\'s park and this run\'s are dropped', async () => {
    wireDump({ liveParks: ['digilog_keep_00000000000000aa'], archiveParks: ['digilog_keep'], preserveFails: true });
    const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
    expect(err).toMatchObject({ code: 'RESTORE_FAILED' });
    const renamedTo = [...schemas];
    expect(renamedTo).toHaveLength(1);
    expect(renamedTo[0]).toMatch(/^digilog_keep_[0-9a-f]{16}$/);
    expect(renamedTo[0]).not.toBe('digilog_keep_00000000000000aa');
    expect(err.message).toBe(
      'An internal error stopped the restore (details are in the server log). The database was rolled back to its pre-restore state.'
      + ` The audit rows an earlier failed restore kept are still in schema ${renamedTo[0]} (was digilog_keep_00000000000000aa); they were not carried over.`,
    );
  });

  // D1 (2026-10-21): the parked audit rows come back ABOVE the archive's
  // sequence value; without a resync the next audit row reused a taken
  // chain_position and verify-chain reported the chain broken.
  it('realigns audit_trail_chain_position_seq in the same transaction that brings the audit rows back', async () => {
    wireDump();
    const sql: string[] = [];
    const tx = {
      $queryRawUnsafe: vi.fn(async (q: string) => {
        if (q.includes("table_name = 'audit_trail'") || q.includes('table_schema = $1')) return [{ column_name: 'id' }, { column_name: 'chain_position' }];
        if (q.includes('COUNT(*)')) return [{ n: 2 }];
        if (q.includes('GROUP BY lower(username)')) return []; // the user-index clash check (schema-guards.ts)
        throw new Error(`unexpected tx query: ${q}`);
      }),
      $executeRawUnsafe: vi.fn(async (q: string) => { sql.push(q); return 0; }),
    };
    m.prisma.$transaction.mockImplementation(batchOr(async (fn: (t: unknown) => unknown) => fn(tx)));
    const res = await restoreDump(archive, sa, { reason: 'Unit test restore reason' });
    expect(res.success).toBe(true);
    // The carry-over transaction lifts the database time limits first (2026-12-02).
    expect(sql[0]).toBe(LIFT_QUERY_TIMEOUTS_SQL);
    const insertAt = sql.findIndex(s => s.startsWith('INSERT INTO "audit_trail"'));
    const setvalAt = sql.findIndex(s => s.includes("setval('audit_trail_chain_position_seq'"));
    expect(insertAt).toBeGreaterThan(-1);
    expect(setvalAt).toBeGreaterThan(insertAt);
    expect(sql[setvalAt]).toContain('COALESCE((SELECT MAX(chain_position) FROM "audit_trail"), 0) + 1, false');
    expect(m.auditLog).toHaveBeenCalledWith(expect.objectContaining({ afterValue: expect.objectContaining({ auditRowsPreserved: 2 }) }));
    // 2026-12-10 (DECISIONS #62): an archive from before the security fixes lacks the
    // counter, its function, the TRUNCATE guard and the User ID indexes. They are put
    // back first in the same transaction, before any audit row comes back.
    const guardIdx = [...AUDIT_CHAIN_GUARD_STATEMENTS, ...USER_INDEX_STATEMENTS].map((g) => sql.indexOf(g));
    expect(guardIdx.every((i) => i > 0)).toBe(true);
    expect(Math.max(...guardIdx)).toBeLessThan(insertAt);
    const headAt = sql.findIndex(s => s.startsWith('INSERT INTO "audit_chain_head"'));
    expect(headAt).toBeGreaterThan(Math.max(...guardIdx));
  });

  it('when the rollback fails too → RESTORE_FAILED_NO_ROLLBACK, and the safety copy is KEPT on disk', async () => {
    wireDump({ restoreFails: 1, rollbackFails: true });
    const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
    expect(err.code).toBe('RESTORE_FAILED_NO_ROLLBACK');
    const safety = m.runPgDump.mock.calls[0][0] as string;
    expect(err.message).toBe(
      `pg_restore: error: could not execute query CRITICAL: the rollback ALSO failed (pg_restore: error: connection lost). The database may be empty. A safety copy was written to ${safety} — do not delete it. The audit trail as it was before the restore is also kept in schema ${park}.`,
    );
    expect(err.keepDir).toBe(dirname(safety));
    expect(existsSync(err.keepDir)).toBe(true);
    await rm(err.keepDir, { recursive: true, force: true });
  });

  // D-DB-10 (2026-10-22): the parked copy of the audit trail (schema digilog_keep)
  // was dropped only on success. After a failed restore it stayed in the database:
  // a full, mutable, unchained copy of audit_trail that every later backup carried.
  it('a failed load drops the parked audit trail (digilog_keep) after the rollback', async () => {
    wireDump({ restoreFails: 1 });
    const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
    expect(err).toMatchObject({ code: 'RESTORE_FAILED' });
    expect(order.slice(-5)).toEqual([
      'DROP SCHEMA public CASCADE', 'CREATE SCHEMA public', 'pg_restore safety', RENEW,
      `DROP SCHEMA IF EXISTS "${park}" CASCADE`,
    ]);
  });

  it('a failure while parking the audit trail drops the half-built digilog_keep and touches nothing else', async () => {
    wireDump();
    m.prisma.$executeRawUnsafe.mockImplementation((sql: string) => lazy(async () => {
      order.push(note(sql));
      track(sql);
      if (sql.startsWith(`CREATE TABLE ${park}.audit_trail`)) throw new Error('could not extend file: No space left on device');
      return 0;
    }));
    await expect(restoreDump(archive, sa, { reason: 'Unit test restore reason' })).rejects.toThrow('No space left on device');
    expect(order).toEqual([
      READ_GUARDS,
      'pg_dump safety',
      `CREATE SCHEMA ${park}`,
      LIFT,
      `CREATE TABLE ${park}.audit_trail AS SELECT * FROM public.audit_trail`,
      `DROP SCHEMA IF EXISTS "${park}" CASCADE`,
    ]);
    expect(m.runPgRestore).not.toHaveBeenCalled();
    expect(m.renewConnections).not.toHaveBeenCalled(); // the schema was never touched
  });

  it('when the rollback fails too, the parked audit trail is KEPT with the safety dump (it may be the only other copy)', async () => {
    wireDump({ restoreFails: 1, rollbackFails: true });
    const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
    expect(err.code).toBe('RESTORE_FAILED_NO_ROLLBACK');
    // the connections are renewed even when the rollback's load fails (the schema was emptied again)
    expect(order.slice(-2)).toEqual(['pg_restore safety', RENEW]);
    expect(err.message.endsWith(`The audit trail as it was before the restore is also kept in schema ${park}.`)).toBe(true);
    await rm(err.keepDir, { recursive: true, force: true });
  });

  // INJ-06 (security audit 2026-12-10): the archive runs as the database owner.
  it('INJ-06: an archive that removed an audit protection is refused and rolled back from the safety dump; nothing audited', async () => {
    const LOST = 'REQUIRED trigger audit_trail_no_delete: MISSING from the migrated schema';
    wireDump({ guardReadings: [CLEAN, { problems: [LOST], bodies: CLEAN.bodies }] });
    const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
    expect(err).toMatchObject({ code: 'RESTORE_FAILED' });
    // The operator is told what the archive would have removed (an AppError's text, never Prisma's).
    expect(err.message).toBe(`The restore was stopped: it would remove database protections the audit trail and records rely on (${LOST}). The database was rolled back to its pre-restore state.`);
    expect(order[0]).toBe(READ_GUARDS);
    const second = order.lastIndexOf(READ_GUARDS);
    expect(second).toBeGreaterThan(order.indexOf('preserve audit rows'));
    expect(order.slice(second + 1, second + 6)).toEqual([LIFT, 'DROP SCHEMA public CASCADE', 'CREATE SCHEMA public', 'pg_restore safety', RENEW]);
    expect(order.at(-1)).toBe(`DROP SCHEMA IF EXISTS "${park}" CASCADE`);
    expect(m.auditLog).not.toHaveBeenCalled();
    expect(order).not.toContain(BUMP);
    expect(order).not.toContain(END_ALL_SESSIONS_SQL);
  });

  it('INJ-06: what the database already lacked is recorded on BACKUP_RESTORED, not refused', async () => {
    const pre: SchemaGuardState = { problems: ['REQUIRED trigger trg_cache_version_blocks: MISSING from the migrated schema'], bodies: CLEAN.bodies };
    wireDump({ guardReadings: [pre, pre] });
    await restoreDump(archive, sa, { reason: 'Unit test restore reason' });
    const row = (m.auditLog.mock.calls[0] as any[])[0];
    expect(row.afterValue).toMatchObject({ schemaProtectionsChecked: true, schemaProblemsRemaining: pre.problems });
    expect(row.afterValue).not.toHaveProperty('userIndexesNotRecreated');
  });

  it('INJ-06: the User ID indexes skipped on purpose (restored accounts clash) do not refuse the restore; the row names the accounts', async () => {
    const MISSING_IDX = 'REQUIRED index users_username_lower_key: MISSING from the migrated schema';
    wireDump({ guardReadings: [CLEAN, { problems: [MISSING_IDX], bodies: CLEAN.bodies }] });
    const tx = {
      $queryRawUnsafe: vi.fn(async (q: string) => {
        if (q.includes('GROUP BY lower(username)')) return [{ names: 'User IDs Ann, ann' }]; // schema-guards.ts clash check
        if (q.includes('table_schema = $1') || q.includes("table_name = 'audit_trail'")) return [{ column_name: 'id' }, { column_name: 'chain_position' }];
        if (q.includes('COUNT(*)')) return [{ n: 0 }];
        throw new Error(`unexpected tx query: ${q}`);
      }),
      $executeRawUnsafe: vi.fn(async () => 0),
    };
    m.prisma.$transaction.mockImplementation(batchOr(async (fn: (t: unknown) => unknown) => { order.push('preserve audit rows'); return fn(tx); }));
    await restoreDump(archive, sa, { reason: 'Unit test restore reason' });
    expect((m.auditLog.mock.calls[0] as any[])[0].afterValue).toMatchObject({
      schemaProblemsRemaining: [MISSING_IDX], userIndexesNotRecreated: ['User IDs Ann, ann'],
    });
  });

  it('a pg_dump that cannot run stops before anything destructive; the temp dir is removed', async () => {
    wireDump({ dumpFails: true });
    const err = await restoreDump(archive, sa, { reason: 'Unit test restore reason' }).catch(e => e);
    expect(err).toBeInstanceOf(PgToolError);
    expect(order).toEqual([READ_GUARDS, 'pg_dump safety']);
    expect(m.runPgRestore).not.toHaveBeenCalled();
    expect(existsSync(dirname(m.runPgDump.mock.calls[0][0] as string))).toBe(false);
  });
});

// D5 (2026-10-21): `SHOW server_version` answers in a column NAMED server_version;
// reading `.v` gave '' → 0, which disarmed the pg_dump version gate and wrote
// serverMajor: 0 into every dump BACKUP_CREATED audit row.
describe('getServerMajorVersion', () => {
  it.each([
    ['18.3', 18],
    ['17.6 (Ubuntu 17.6-1.pgdg24.04+1)', 17],
    ['18beta1', 18],
  ])('reads %s as major %i', async (raw, major) => {
    const { getServerMajorVersion } = await import('../backup.repository.js');
    m.prisma.$queryRawUnsafe.mockResolvedValueOnce([{ server_version: raw }]);
    expect(await getServerMajorVersion()).toBe(major);
    expect(m.prisma.$queryRawUnsafe).toHaveBeenLastCalledWith('SHOW server_version');
  });

  it.each([[[{ server_version: 'unknown' }]], [[]], [[{ v: '18.3' }]]])('refuses an unreadable answer (%j) instead of guessing 0', async (rows) => {
    const { getServerMajorVersion } = await import('../backup.repository.js');
    m.prisma.$queryRawUnsafe.mockResolvedValueOnce(rows);
    await expect(getServerMajorVersion()).rejects.toThrow(/^Could not parse PostgreSQL server_version from/);
  });
});

// D10 (2026-10-21): a pg_dump that failed left its digilog-backup-* directory —
// and whatever partial archive pg_dump had written — behind in %TEMP%.
describe('exportDump temp directory', () => {
  const sa = { userId: 'cov-sa', userSub: 's', userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'sess' } as any;
  const newBackupDirs = async (before: Set<string>) => {
    const { readdir } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    return (await readdir(tmpdir())).filter(n => n.startsWith('digilog-backup-') && !before.has(n));
  };
  const snapshot = async () => {
    const { readdir } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    return new Set((await readdir(tmpdir())).filter(n => n.startsWith('digilog-backup-')));
  };

  it('is removed when pg_dump fails, and the error still reaches the caller', async () => {
    const { exportDump } = await import('../backup.service.js');
    m.prisma.$queryRawUnsafe.mockResolvedValue([{ server_version: '18.3' }]);
    m.runPgDump.mockImplementationOnce(async (path: string) => {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(path, 'PGDMP partial'); // a half-written archive
      throw new PgToolError('PG_TOOL_TIMEOUT', 'pg_dump exceeded the 30 minute time limit and was terminated.', null, '');
    });
    const before = await snapshot();
    await expect(exportDump('cov-sa', sa)).rejects.toMatchObject({ code: 'PG_TOOL_TIMEOUT' });
    expect(await newBackupDirs(before)).toEqual([]);
    expect(m.auditLog).not.toHaveBeenCalled();
  });

  it('is kept on success (the route streams from it and cleans up afterwards)', async () => {
    const { exportDump } = await import('../backup.service.js');
    m.prisma.$queryRawUnsafe.mockResolvedValue([{ server_version: '18.3' }]);
    m.runPgDump.mockImplementationOnce(async (path: string) => {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(path, 'PGDMP full');
    });
    const out = await exportDump('cov-sa', sa);
    expect(existsSync(out.filePath)).toBe(true);
    // DECISIONS #91: the archive is signed (one trailer line after it) when the server has an audit-chain key.
    const { readFileSignature } = await import('../../../lib/backup-file-signature.js');
    const sig = await readFileSignature(out.filePath);
    const { size } = await (await import('node:fs/promises')).stat(out.filePath);
    expect(sig ? sig.contentLength : size).toBe(10);
    expect(m.auditLog).toHaveBeenCalledWith(expect.objectContaining({
      afterValue: expect.objectContaining({ format: 'dump', bytes: size, serverMajor: 18, signed: !!sig }),
    }));
    await out.cleanup();
    expect(existsSync(dirname(out.filePath))).toBe(false);
  });
});
