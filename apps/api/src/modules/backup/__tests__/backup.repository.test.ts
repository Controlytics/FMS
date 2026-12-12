import { describe, it, expect, beforeEach, vi } from 'vitest';

// fetchAllTablesRaw discovers tables via pg_tables, then queries each. We
// stub $queryRawUnsafe with two response shapes:
//   1. The pg_tables / information_schema introspection queries return rows
//      describing the schema (table list + FK list).
//   2. Subsequent SELECT * FROM "<table>" queries return [].
// To keep the stub simple and intent-revealing, mockResolvedValueOnce()
// chains the responses in order.
const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    $queryRawUnsafe: vi.fn(),
    $executeRawUnsafe: vi.fn(),
    $transaction: vi.fn(),
  },
}));

vi.mock('../../../lib/prisma.js', () => ({ prisma: mockPrisma }));

import { LIFT_QUERY_TIMEOUTS_SQL } from '../../../lib/query-timeouts.js';
import {
  fetchAllTablesRaw,
  resyncSequencesAfterRestore,
  getAllTables,
  restoreFromBackup,
} from '../backup.repository.js';

beforeEach(() => {
  vi.clearAllMocks();
});

/** The BACKUP_RESTORED entry every restore is given (2026-12-03: written inside its transaction). */
const withAudit = { auditEntry: (auditRowsPreserved: number) => ({ userId: 'u', action: 'BACKUP_RESTORED', afterValue: { auditRowsPreserved } }) };

describe('backup.repository', () => {
  /**
   * Restore TRUNCATEs every table but repopulates only those the backup carries,
   * so an omitted table is destroyed and never comes back. Nothing caught this:
   * the chain check is skipped entirely when audit_trail is absent (its
   * `length > 0` guard is false), so a JSON without an audit_trail key silently
   * annihilated all 21 CFR history and returned 200.
   */
  describe('restoreFromBackup — omitted-table guard', () => {
    // getAllTables() does two introspection queries: pg_tables, then FKs.
    const stubSchema = (tables: string[]) => {
      mockPrisma.$queryRawUnsafe
        .mockResolvedValueOnce(tables.map((t) => ({ tablename: t })))
        .mockResolvedValueOnce([]) // no FKs
        .mockResolvedValueOnce([]); // self-ref columns
    };

    it('refuses a backup that omits audit_trail, naming the §11 consequence', async () => {
      stubSchema(['users', 'audit_trail']);
      await expect(
        restoreFromBackup({ data: { users: [] } } as any, withAudit),
      ).rejects.toMatchObject({ code: 'BACKUP_INCOMPLETE' });
      // Nothing may be truncated when we refuse.
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('names every omitted table so the operator can tell what would be lost', async () => {
      stubSchema(['users', 'audit_trail', 'filters']);
      await expect(restoreFromBackup({ data: { users: [] } } as any, withAudit))
        .rejects.toThrow(/audit_trail.*filters|filters.*audit_trail/s);
    });

    it('force=true is the explicit escape hatch and proceeds', async () => {
      stubSchema(['users', 'audit_trail']);
      mockPrisma.$transaction.mockResolvedValueOnce(undefined);
      await restoreFromBackup({ data: { users: [] } } as any, { force: true, ...withAudit });
      expect(mockPrisma.$transaction).toHaveBeenCalled();
    });

    it('a complete backup restores without the guard firing', async () => {
      stubSchema(['users', 'audit_trail']);
      mockPrisma.$transaction.mockResolvedValueOnce(undefined);
      await restoreFromBackup({ data: { users: [], audit_trail: [] } } as any, withAudit);
      expect(mockPrisma.$transaction).toHaveBeenCalled();
    });

    it('ignores _prisma_migrations — excluded, never restored, must not trip the guard', async () => {
      stubSchema(['users', '_prisma_migrations']);
      mockPrisma.$transaction.mockResolvedValueOnce(undefined);
      await restoreFromBackup({ data: { users: [] } } as any, withAudit);
      expect(mockPrisma.$transaction).toHaveBeenCalled();
    });
  });

  describe('getAllTables', () => {
    it('lists public tables in topological FK order, excluding the excluded set', async () => {
      // pg_tables → 3 tables; FK introspection → users -> roles
      mockPrisma.$queryRawUnsafe
        .mockResolvedValueOnce([
          { tablename: 'roles' },
          { tablename: 'users' },
          { tablename: '_prisma_migrations' }, // EXCLUDED — should be filtered
        ])
        .mockResolvedValueOnce([
          { table_name: 'users', referenced_table: 'roles' },
        ]);

      const tables = await getAllTables();

      expect(tables).not.toContain('_prisma_migrations');
      expect(tables).toContain('roles');
      expect(tables).toContain('users');
      // roles has no deps, users depends on roles → roles must come first
      expect(tables.indexOf('roles')).toBeLessThan(tables.indexOf('users'));
    });
  });

  describe('fetchAllTablesRaw', () => {
    // 2026-12-02 (F-03): each whole-table count and read is a batch transaction
    // [lift the time limits, the statement] (lib/query-timeouts.ts). The fake runs
    // a batch the way Prisma does: every statement, in order, results in order.
    beforeEach(() => {
      mockPrisma.$transaction.mockImplementation(async (arg: unknown) => (Array.isArray(arg) ? Promise.all(arg) : undefined));
    });

    it('runs every whole-table count and read with the database time limits lifted (a long, legitimate job)', async () => {
      mockPrisma.$queryRawUnsafe
        .mockResolvedValueOnce([{ tablename: 'roles' }, { tablename: 'users' }]) // pg_tables
        .mockResolvedValueOnce([])            // foreign-keys
        .mockResolvedValueOnce([{ c: 0n }])  // COUNT(*) "roles"
        .mockResolvedValueOnce([{ c: 0n }])  // COUNT(*) "users"
        .mockResolvedValueOnce([])           // information_schema.columns
        .mockResolvedValueOnce([{ id: 1 }])  // SELECT * FROM "roles"
        .mockResolvedValueOnce([{ id: 2 }]); // SELECT * FROM "users"
      await fetchAllTablesRaw();
      // 2 counts + 2 reads, each its own [lift, statement] batch; the catalog reads are not lifted.
      const batches = mockPrisma.$transaction.mock.calls.filter((c: unknown[]) => Array.isArray(c[0]));
      expect(batches).toHaveLength(4);
      for (const [b] of batches) expect((b as unknown[]).length).toBe(2);
      expect(mockPrisma.$executeRawUnsafe.mock.calls.filter((c: unknown[]) => c[0] === LIFT_QUERY_TIMEOUTS_SQL)).toHaveLength(4);
    });

    it('queries every discovered table via $queryRawUnsafe', async () => {
      mockPrisma.$queryRawUnsafe
        .mockResolvedValueOnce([{ tablename: 'roles' }, { tablename: 'users' }]) // pg_tables
        .mockResolvedValueOnce([])            // foreign-keys (no FKs found)
        .mockResolvedValueOnce([{ c: 0n }])  // COUNT(*) "roles" (pre-flight size guard)
        .mockResolvedValueOnce([{ c: 0n }])  // COUNT(*) "users" (pre-flight size guard)
        .mockResolvedValueOnce([])           // information_schema.columns
        .mockResolvedValueOnce([{ id: 1 }])  // SELECT * FROM "roles"
        .mockResolvedValueOnce([{ id: 2 }]); // SELECT * FROM "users"

      const result = await fetchAllTablesRaw();

      expect(result).toHaveProperty('roles');
      expect(result).toHaveProperty('users');
      // 1 pg_tables + 1 FKs + 2 COUNTs (pre-flight) + 1 columns + 2 SELECTs
      expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledTimes(7);
    });

    it('orders the audit_trail SELECT by id ASC for byte-for-byte reproducible backups', async () => {
      mockPrisma.$queryRawUnsafe
        .mockResolvedValueOnce([{ tablename: 'audit_trail' }, { tablename: 'roles' }]) // pg_tables
        .mockResolvedValueOnce([])            // foreign-keys
        .mockResolvedValueOnce([{ c: 0n }])  // COUNT(*) "audit_trail" (pre-flight size guard)
        .mockResolvedValueOnce([{ c: 0n }])  // COUNT(*) "roles" (pre-flight size guard)
        .mockResolvedValueOnce([])           // information_schema.columns
        .mockResolvedValueOnce([])           // SELECT * FROM "audit_trail"
        .mockResolvedValueOnce([]);          // SELECT * FROM "roles"

      await fetchAllTablesRaw();

      const auditCall = mockPrisma.$queryRawUnsafe.mock.calls.find(
        (call: unknown[]) => typeof call[0] === 'string' && (call[0] as string).includes('audit_trail') && (call[0] as string).startsWith('SELECT *'),
      );
      expect(auditCall).toBeDefined();
      expect(auditCall![0] as string).toContain('ORDER BY id ASC');
    });

    // D-DB-5 (2026-10-22): a Date holds milliseconds only, so a timestamptz is
    // read as ISO text. A table without one is still read with SELECT *.
    it('names every column, in order, for a table with a timestamptz, and reads that column as text', async () => {
      mockPrisma.$queryRawUnsafe
        .mockResolvedValueOnce([{ tablename: 'notifications' }, { tablename: 'roles' }]) // pg_tables
        .mockResolvedValueOnce([])            // foreign-keys
        .mockResolvedValueOnce([{ c: 0n }])  // COUNT(*) "notifications"
        .mockResolvedValueOnce([{ c: 0n }])  // COUNT(*) "roles"
        .mockResolvedValueOnce([             // information_schema.columns, ordinal order
          { table_name: 'notifications', column_name: 'id', data_type: 'uuid' },
          { table_name: 'notifications', column_name: 'created_at', data_type: 'timestamp with time zone' },
          { table_name: 'notifications', column_name: 'title', data_type: 'text' },
          { table_name: 'roles', column_name: 'name', data_type: 'text' },
        ])
        .mockResolvedValueOnce([])           // SELECT … FROM "notifications"
        .mockResolvedValueOnce([]);          // SELECT * FROM "roles"

      await fetchAllTablesRaw();

      const sql = mockPrisma.$queryRawUnsafe.mock.calls.map((c: unknown[]) => c[0] as string);
      const notif = sql.find((q) => q.endsWith('FROM "notifications"') && !q.includes('COUNT('))!;
      expect(notif.startsWith('SELECT "id", CASE WHEN "created_at" IS NULL')).toBe(true);
      expect(notif).toContain(`to_char("created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
      expect(notif).toContain('END AS "created_at", "title" FROM');
      expect(sql).toContain('SELECT * FROM "roles"');
    });

    it('refuses an unsafe column name rather than interpolating it', async () => {
      mockPrisma.$queryRawUnsafe
        .mockResolvedValueOnce([{ tablename: 'notifications' }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ c: 0n }])
        .mockResolvedValueOnce([
          { table_name: 'notifications', column_name: 'x"; DROP TABLE users; --', data_type: 'text' },
          { table_name: 'notifications', column_name: 'created_at', data_type: 'timestamp with time zone' },
        ]);

      await expect(fetchAllTablesRaw()).rejects.toThrow(/unsafe SQL identifier/);
    });
  });

  /**
   * Replaces a test that asserted `resetAuditSequence` "is a no-op: audit_trail
   * PK is a UUID with no sequence to reset". The premise was false — the PK is a
   * UUID, but `chain_position` is a BIGSERIAL with its own sequence — so the
   * test was locking in the bug: nothing realigned sequences after a restore,
   * which collided deviation numbers and broke hash-chain verification.
   */
  describe('resyncSequencesAfterRestore', () => {
    const tx = () => ({ $executeRawUnsafe: vi.fn().mockResolvedValue(undefined) });

    it('realigns all four manual sequences when their tables were restored', async () => {
      const t = tx();
      await resyncSequencesAfterRestore(t, ['audit_trail', 'deviations', 'quality_notifications', 'fcr_requests', 'users']);
      const sql = t.$executeRawUnsafe.mock.calls.map((c: any[]) => c[0] as string).join('\n');
      expect(sql).toContain('audit_trail_chain_position_seq');
      expect(sql).toContain('deviation_number_seq');
      expect(sql).toContain('qnn_seq');
      expect(sql).toContain('fcr_seq');
      expect(sql).toContain('audit_chain_head');
      // four sequences + the audit_chain_head counter (DB-08 part 2)
      expect(t.$executeRawUnsafe).toHaveBeenCalledTimes(5);
    });

    it('parses the numeric suffix of FCR numbers and ignores malformed values (2026-12-01)', async () => {
      const t = tx();
      await resyncSequencesAfterRestore(t, ['fcr_requests']);
      const sql = t.$executeRawUnsafe.mock.calls[0][0] as string;
      // 'FCR-000042' -> 42; MAX+1 with is_called=false -> the next request is FCR-000043.
      expect(sql).toContain("setval('fcr_seq'");
      expect(sql).toContain("substring(request_number FROM '([0-9]+)$')");
      expect(sql).toContain("request_number ~ '[0-9]+$'");
      expect(sql).toMatch(/,\s*false\s*\)/);
    });

    it('skips a sequence whose table was not in the backup', async () => {
      const t = tx();
      await resyncSequencesAfterRestore(t, ['users']);
      expect(t.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    it('derives chain_position from MAX so new rows continue after restored history', async () => {
      const t = tx();
      await resyncSequencesAfterRestore(t, ['audit_trail']);
      const sql = t.$executeRawUnsafe.mock.calls[0][0] as string;
      expect(sql).toContain('MAX(chain_position)');
      // COALESCE(...,0)+1 with is_called=false → next nextval is 1 on an empty
      // table (setval rejects anything below the sequence minimum).
      expect(sql).toContain('COALESCE');
      expect(sql).toMatch(/,\s*false\s*\)/);
    });

    it('sets audit_chain_head to the last position of the restored trail (DB-08 part 2)', async () => {
      const t = tx();
      await resyncSequencesAfterRestore(t, ['audit_trail']);
      const sql = t.$executeRawUnsafe.mock.calls.map((c: any[]) => c[0] as string);
      expect(sql).toHaveLength(2);
      // The next audit row (BACKUP_RESTORED) links on at MAX + 1; the row is re-created if missing.
      expect(sql[1]).toMatch(/INSERT INTO "audit_chain_head" \(id, last_position\)\s+VALUES \(1, COALESCE\(\(SELECT MAX\(chain_position\) FROM "audit_trail"\), 0\)\)\s+ON CONFLICT \(id\) DO UPDATE SET last_position = EXCLUDED\.last_position/);
    });

    it('parses the numeric suffix of deviation numbers and ignores malformed values', async () => {
      const t = tx();
      await resyncSequencesAfterRestore(t, ['deviations']);
      const sql = t.$executeRawUnsafe.mock.calls[0][0] as string;
      // 'DEV-000042' -> 42
      expect(sql).toContain("substring(deviation_number FROM '([0-9]+)$')");
      // A hand-edited row without a numeric suffix must not NULL out the MAX.
      expect(sql).toContain("deviation_number ~ '[0-9]+$'");
    });

    it('parses the numeric suffix of QNNs (sequence is global, not per-year)', async () => {
      const t = tx();
      await resyncSequencesAfterRestore(t, ['quality_notifications']);
      const sql = t.$executeRawUnsafe.mock.calls[0][0] as string;
      expect(sql).toContain("substring(qnn FROM '([0-9]+)$')");
      expect(sql).toContain("qnn ~ '[0-9]+$'");
    });
  });
});
