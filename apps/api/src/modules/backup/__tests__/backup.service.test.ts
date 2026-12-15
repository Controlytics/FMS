import { describe, it, expect, beforeEach, vi } from 'vitest';
import { gunzipSync, gzipSync } from 'zlib';

const { mockFetchPrisma, mockFetchRaw, mockRestoreFromBackup, mockAuditLog, mockComputeChecksum, mockClearCache, mockRefreshStats } = vi.hoisted(() => ({
  mockFetchPrisma: vi.fn(),
  mockFetchRaw: vi.fn(),
  mockRestoreFromBackup: vi.fn(),
  mockAuditLog: vi.fn(),
  mockComputeChecksum: vi.fn(),
  mockClearCache: vi.fn(),
  mockRefreshStats: vi.fn(async () => true),
}));

// P-6 (2026-12-15): the ANALYZE after a restore runs on the real database in refresh-statistics.test.ts.
vi.mock('../refresh-statistics.js', () => ({ refreshPlannerStatistics: mockRefreshStats }));

// P-1 (2026-12-03): a restore drops the in-process copies of the reference lists.
vi.mock('../../../lib/reference-list-cache.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  clearReferenceListCache: mockClearCache,
}));

// Keep the REAL normalizeBackupKeys / verifyBackupAuditChain: they are pure
// over their arguments (no DB), and `validate()` now calls them to report the
// backup's audit-chain integrity. Stubbing them out would hide that path.
vi.mock('../backup.repository.js', async (importOriginal) => {
  const actual = await importOriginal() as any;
  return {
    ...actual,
    fetchAllTablesPrisma: mockFetchPrisma,
    fetchAllTablesRaw: mockFetchRaw,
    restoreFromBackup: mockRestoreFromBackup,
  };
});

vi.mock('../../../lib/audit.js', () => ({ auditLog: mockAuditLog }));

vi.mock('../backup.helpers.js', async (importOriginal) => {
  const original = await importOriginal() as any;
  return {
    ...original,
    computeBackupChecksum: mockComputeChecksum,
  };
});

import { validate, restore } from '../backup.service.js';

// Audit 2026-09-24 (api #1): unsigned / SQL / CSV files are restorable by SUPER_ADMIN only.
const ctx = { userId: 'admin', userSub: 'sub-1', userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'test', sessionId: 'sess-1' };
const adminCtx = { ...ctx, userRole: 'ADMIN' };

function makeBackup(overrides: Record<string, any> = {}) {
  return {
    metadata: {
      version: '1.0',
      timestamp: '2026-01-01T00:00:00Z',
      generatedBy: 'admin',
      tableCount: 2,
      checksum: 'abc123',
      format: 'json',
      ...overrides,
    },
    data: { roles: [{ name: 'ADMIN' }], users: [{ id: 'u1' }] },
  };
}

describe('backup.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuditLog.mockResolvedValue(undefined);
  });

  describe('validate', () => {
    it('validates a valid JSON backup', async () => {
      const backup = makeBackup();
      const buf = Buffer.from(JSON.stringify(backup));
      mockComputeChecksum.mockReturnValue('abc123');

      const result = await validate(buf);
      expect(result.valid).toBe(true);
      expect(result.checksumValid).toBe(true);
      expect(result.metadata.version).toBe('1.0');
    });

    it('validates a gzip compressed backup', async () => {
      const backup = makeBackup({ format: 'bak' });
      const buf = gzipSync(Buffer.from(JSON.stringify(backup)));
      mockComputeChecksum.mockReturnValue('abc123');

      const result = await validate(buf);
      expect(result.valid).toBe(true);
    });

    it('detects checksum mismatch', async () => {
      const backup = makeBackup();
      const buf = Buffer.from(JSON.stringify(backup));
      mockComputeChecksum.mockReturnValue('wrong-checksum');

      const result = await validate(buf);
      expect(result.checksumValid).toBe(false);
    });

    it('returns table summary with record counts', async () => {
      const backup = makeBackup();
      const buf = Buffer.from(JSON.stringify(backup));
      mockComputeChecksum.mockReturnValue('abc123');

      const result = await validate(buf);
      expect(result.tableSummary.roles).toBe(1);
      expect(result.tableSummary.users).toBe(1);
      expect(result.totalRecords).toBe(2);
    });

    it('json/bak: checksum is a real independent check → checksumSupported true', async () => {
      const backup = makeBackup();
      const buf = Buffer.from(JSON.stringify(backup));
      mockComputeChecksum.mockReturnValue('abc123');
      const result = await validate(buf);
      expect(result.checksumSupported).toBe(true);
      expect(result.checksumValid).toBe(true);
      expect(result.valid).toBe(true);
    });

    it('#low-batch: SQL backup → checksumSupported=false, checksumValid=false, valid=true (no false VALID)', async () => {
      // SQL/CSV synthesize the checksum from the parsed data at import, so a
      // self-comparison always "passes". Report it as not-independently-verifiable
      // instead of a green VALID, but keep valid=true since the file is restorable.
      mockComputeChecksum.mockReturnValue('whatever'); // its own metadata.checksum
      const sql = [
        '-- DigiLog Database Backup',
        'TRUNCATE TABLE "roles" CASCADE;',
        `INSERT INTO "roles" ("name") VALUES ('ADMIN');`,
      ].join('\n');

      const result = await validate(Buffer.from(sql));
      expect(result.metadata.format).toBe('sql');
      expect(result.checksumSupported).toBe(false);
      expect(result.checksumValid).toBe(false);
      expect(result.valid).toBe(true); // parseable ⇒ restorable
    });

    it('rejects invalid JSON', async () => {
      const buf = Buffer.from('not json');
      await expect(validate(buf)).rejects.toThrow();
    });

    it('rejects missing metadata', async () => {
      const buf = Buffer.from(JSON.stringify({ data: {} }));
      await expect(validate(buf)).rejects.toThrow();
    });
  });

  describe('restore', () => {
    it('restores valid backup successfully', async () => {
      const backup = makeBackup();
      const buf = Buffer.from(JSON.stringify(backup));
      mockComputeChecksum.mockReturnValue('abc123');
      mockRestoreFromBackup.mockResolvedValue(undefined);

      const result = await restore(buf, ctx, { reason: 'Unit test restore reason' });
      expect(result.success).toBe(true);
      expect(result.backupVersion).toBe('1.0');
      expect(mockRestoreFromBackup).toHaveBeenCalled();
      // Sequence realignment now happens inside restoreFromBackup's transaction
      // (resyncSequencesAfterRestore), not as a separate service-level call.
      // 2026-12-03: so does the BACKUP_RESTORED row - the service hands the
      // repository the entry and writes no row of its own.
      const { auditEntry } = mockRestoreFromBackup.mock.calls[0][1];
      // INJ-06 (2026-12-10): the repository also hands over what is still missing after its check.
      const missing = ['REQUIRED trigger trg_cache_version_blocks: MISSING from the migrated schema'];
      expect(auditEntry(2, { schemaProblemsRemaining: missing })).toMatchObject({
        action: 'BACKUP_RESTORED', userId: ctx.userId, reason: 'Unit test restore reason',
        afterValue: expect.objectContaining({
          auditRowsPreserved: 2, allSessionsEnded: true, forced: false,
          schemaProtectionsChecked: true, schemaProblemsRemaining: missing,
        }),
      });
      expect(mockAuditLog).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'BACKUP_RESTORED' }));
      // P-1: restoreFromBackup moved the cache counters in its transaction; the in-process copies go too.
      expect(mockClearCache).toHaveBeenCalledTimes(1);
      // P-6 (2026-12-15): then the planner statistics are refreshed, once, after the restore committed.
      expect(mockRefreshStats).toHaveBeenCalledTimes(1);
      expect(mockRefreshStats.mock.invocationCallOrder[0]).toBeGreaterThan(mockRestoreFromBackup.mock.invocationCallOrder[0]);
    });

    it('rejects backup with checksum mismatch', async () => {
      const backup = makeBackup();
      const buf = Buffer.from(JSON.stringify(backup));
      mockComputeChecksum.mockReturnValue('wrong');

      await expect(restore(buf, ctx, { reason: 'Unit test restore reason' })).rejects.toThrow();
      expect(mockRefreshStats).not.toHaveBeenCalled(); // P-6: nothing restored, nothing to refresh
    });

    // Audit 2026-09-24 (api #1): a non-SUPER_ADMIN may restore only a file this
    // server signed. An unsigned (legacy / hand-built) JSON export is refused
    // BEFORE the checksum is even looked at, so a crafted users/roles payload
    // cannot become a SUPER_ADMIN takeover for an ADMIN holding BACKUP_RESTORE.
    it('refuses an unsigned backup for a non-SUPER_ADMIN caller (403 BACKUP_UNSIGNED)', async () => {
      const backup = makeBackup();
      const buf = Buffer.from(JSON.stringify(backup));
      mockComputeChecksum.mockReturnValue('abc123');

      await expect(restore(buf, adminCtx, { reason: 'Unit test restore reason' })).rejects.toMatchObject({ statusCode: 403, code: 'BACKUP_UNSIGNED' });
      expect(mockRestoreFromBackup).not.toHaveBeenCalled();
      expect(mockClearCache).not.toHaveBeenCalled();
    });
  });

  describe('SQL-format restore parsing (string-aware, #audit HIGH)', () => {
    // Regression for the outer-regex data-loss bugs: the old
    // /...VALUES\s*\((.+?)\);/g dropped rows with newlines (`.` can't cross
    // `\n`), truncated rows whose value contained `);`, and re-matched an
    // `INSERT INTO ...` substring living inside a string value.
    it('preserves rows containing newlines, ");", embedded INSERTs, quotes, jsonb', async () => {
      mockRestoreFromBackup.mockResolvedValue(undefined);
      // Note: r2's value contains a REAL newline; r5 has an escaped single quote.
      const sql = [
        '-- DigiLog Database Backup',
        '-- Generated By: admin',
        'BEGIN;',
        'TRUNCATE TABLE "audit_trail" CASCADE;',
        '',
        '-- Table: audit_trail (5 rows)',
        `INSERT INTO "audit_trail" ("id", "reason") VALUES ('r1', 'cleaned filter (A); then redo');`,
        `INSERT INTO "audit_trail" ("id", "reason") VALUES ('r2', 'line one\nline two');`,
        `INSERT INTO "audit_trail" ("id", "note") VALUES ('r3', 'see INSERT INTO "x" ("a") VALUES (1); embedded');`,
        `INSERT INTO "audit_trail" ("id", "meta") VALUES ('r4', '{"a":1,"b":"c);d"}'::jsonb);`,
        `INSERT INTO "audit_trail" ("id", "reason") VALUES ('r5', 'O''Brien said hi');`,
        'COMMIT;',
      ].join('\n');

      await restore(Buffer.from(sql), ctx, { reason: 'Unit test restore reason' });

      const passed = mockRestoreFromBackup.mock.calls[0][0];
      const rows = passed.data.audit_trail as Array<Record<string, any>>;
      expect(rows).toHaveLength(5);
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

      expect(byId.r1.reason).toBe('cleaned filter (A); then redo'); // old regex truncated at "(A);"
      expect(byId.r2.reason).toBe('line one\nline two');            // old regex dropped this row
      expect(byId.r3.note).toBe('see INSERT INTO "x" ("a") VALUES (1); embedded'); // no re-match
      expect(byId.r4.meta).toEqual({ a: 1, b: 'c);d' });            // jsonb with ")" inside
      expect(byId.r5.reason).toBe("O'Brien said hi");               // '' unescaped
    });

    it('seeds empty tables from TRUNCATE and stops cleanly on a truncated tail', async () => {
      mockRestoreFromBackup.mockResolvedValue(undefined);
      const sql = [
        '-- DigiLog Database Backup',
        'TRUNCATE TABLE "roles" CASCADE;',
        `INSERT INTO "roles" ("name") VALUES ('ADMIN');`,
        // Malformed/truncated final statement (no closing paren) — must not throw
        // and must not corrupt already-parsed rows.
        `INSERT INTO "roles" ("name") VALUES ('BROKEN`,
      ].join('\n');

      await restore(Buffer.from(sql), ctx, { reason: 'Unit test restore reason' });

      const passed = mockRestoreFromBackup.mock.calls[0][0];
      expect(passed.data.roles).toEqual([{ name: 'ADMIN' }]);
    });
  });
});
