/**
 * A JSON/BAK restore and its BACKUP_RESTORED row commit together (2026-12-03,
 * "a change never commits without its audit row").
 *
 * The row used to be written by the service AFTER restoreFromBackup had
 * committed: an audit write that failed left a restored database with no record
 * of the restore. restoreFromBackup now writes it in its own transaction, after
 * the restored + preserved audit rows and the sequence resync, before the
 * sessions end and the cache counters move.
 *
 * 🔴 A real restore TRUNCATES every table. It runs here ONLY on a private
 * scratch database, never on digilog_test_db, which every agent shares (an
 * earlier scratch suite was quarantined after it wiped it). The guards, in order:
 *   1. vi.hoisted refuses to start unless DATABASE_URL is digilog_test_db, and
 *      points it at `restore_atomic_<pid>_<random>` only while lib/prisma is
 *      imported; it is put back right after the imports, so nothing else in
 *      the run ever sees the scratch URL.
 *   2. The scratch database is created from the `postgres` maintenance
 *      database, and its schema loaded from a SCHEMA-ONLY pg_dump of
 *      digilog_test_db (read only). No TEMPLATE, no data copied.
 *   3. Before EVERY export / restore, `SELECT current_database()` through the
 *      very Prisma client the repository uses must name the scratch database.
 *   4. afterAll disconnects and drops the scratch database (WITH (FORCE)).
 *
 * The audit module is wrapped: every call goes to the real auditLog (chain lock
 * included) unless its action is in `failOn`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

const S = vi.hoisted(() => {
  const original = process.env.DATABASE_URL ?? '';
  if (!/\/digilog_test_db(\?|$)/.test(original)) {
    throw new Error('restore-audit-atomic: DATABASE_URL is not digilog_test_db - refusing to run.');
  }
  const name = `restore_atomic_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  if (!/^restore_atomic_\d+_[a-z0-9]+$/.test(name)) throw new Error(`restore-audit-atomic: bad scratch name ${name}`);
  const scratch = new URL(original);
  scratch.pathname = `/${name}`;
  const maintenance = new URL(original);
  maintenance.pathname = '/postgres';
  process.env.DATABASE_URL = scratch.toString();
  return { original, name, scratchUrl: scratch.toString(), maintenanceUrl: maintenance.toString() };
});

const { failOn } = vi.hoisted(() => ({ failOn: new Set<string>() }));
vi.mock('../../../lib/audit.js', async (orig) => {
  const real = await orig<typeof import('../../../lib/audit.js')>();
  return {
    ...real,
    auditLog: (entry: Parameters<typeof real.auditLog>[0], tx?: Parameters<typeof real.auditLog>[1]) =>
      failOn.has(entry.action) ? Promise.reject(new Error(`simulated: the ${entry.action} audit write failed`)) : real.auditLog(entry, tx),
  };
});

import { PrismaClient } from '@prisma/client';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { prisma } from '../../../lib/prisma.js';
import { auditLog } from '../../../lib/audit.js';
import { verifyAuditChain } from '../../../lib/audit-verify.js';
import { resolvePgBinary, toLibpqUrl } from '../pg-tools.js';
import { exportJson, restore } from '../backup.service.js';

// Guard 1, second half: the app's client has captured the scratch URL; nobody else may see it.
process.env.DATABASE_URL = S.original;

const run = promisify(execFile);
const REASON = 'Restore audit atomicity test';
const ctx = { userId: 'restore_atomic_sa', userSub: 'ra', userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'ra-session' };

let maintenance: PrismaClient | null = null;
let created = false;
let dumpDir = '';
let userId = '';
let file: Buffer;
let liveSessionId = '';
let postBackupSessionId = '';

/** Guard 3: the client the repository writes through must be on the scratch database. */
async function assertOnScratch(): Promise<void> {
  const rows = await prisma.$queryRawUnsafe<Array<{ db: string }>>('SELECT current_database() AS db');
  if (rows[0]?.db !== S.name) {
    throw new Error(`GUARD: the app's Prisma client is on "${rows[0]?.db}", not the scratch database ${S.name} - refusing.`);
  }
}

/** Every public table: row count + md5 of its rows in a stable order. Plus every user trigger's enabled state. */
async function fingerprint() {
  await assertOnScratch();
  const tables = await prisma.$queryRawUnsafe<Array<{ t: string }>>(
    `SELECT tablename::text AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  );
  const out: Record<string, string> = {};
  for (const { t } of tables) {
    if (!/^[a-z_][a-z0-9_]*$/.test(t)) throw new Error(`unexpected table name ${t}`);
    const [r] = await prisma.$queryRawUnsafe<Array<{ n: number; h: string | null }>>(
      `SELECT COUNT(*)::int AS n, md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM "${t}" x`,
    );
    out[t] = `${r.n}:${r.h ?? ''}`;
  }
  const triggers = await prisma.$queryRawUnsafe<Array<{ k: string; e: string }>>(
    `SELECT c.relname || '.' || t.tgname AS k, t.tgenabled::text AS e
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE NOT t.tgisinternal AND n.nspname = 'public' ORDER BY 1`,
  );
  return { tables: out, triggers };
}

beforeAll(async () => {
  // Guard 2: create the scratch database from the maintenance database, schema only.
  maintenance = new PrismaClient({ datasourceUrl: S.maintenanceUrl });
  await maintenance.$executeRawUnsafe(`CREATE DATABASE "${S.name}"`);
  created = true;
  dumpDir = await mkdtemp(join(tmpdir(), 'restore-atomic-'));
  const dump = join(dumpDir, 'schema.dump');
  await run(await resolvePgBinary('pg_dump'), ['--schema-only', '--format=custom', '--no-owner', '--no-privileges', `--file=${dump}`, `--dbname=${toLibpqUrl(S.original)}`]);
  await run(await resolvePgBinary('pg_restore'), ['--no-owner', '--no-privileges', '--exit-on-error', `--dbname=${toLibpqUrl(S.scratchUrl)}`, dump]);
  await assertOnScratch();

  // What the backup holds: a user, an open session, a short audit chain.
  userId = (await prisma.user.create({
    data: {
      username: 'restore_atomic_user', fullName: 'Before The Backup', passwordHash: 'not-a-login-test',
      role: 'OPERATOR', status: 'ENABLED', createdBy: 'restore-audit-atomic',
    },
  })).id;
  liveSessionId = (await prisma.session.create({
    data: { userId, tokenHash: `ra-${randomUUID()}`, ipAddress: '127.0.0.1', expiresAt: new Date(Date.now() + 3_600_000) },
  })).id;
  for (let i = 0; i < 3; i++) {
    await auditLog({ userId: ctx.userId, userRole: 'SUPER_ADMIN', action: 'USER_UPDATED', targetType: 'user', targetId: userId, afterValue: { step: i } });
  }

  // The backup file, exactly as GET /api/backup/export?format=json sends it.
  await assertOnScratch();
  const { backup } = await exportJson(ctx.userId, ctx as any);
  file = Buffer.from(JSON.stringify(backup, null, 2));

  // After the backup: a changed user, another open session, one more audit row.
  await prisma.user.update({ where: { id: userId }, data: { fullName: 'Changed After The Backup' } });
  postBackupSessionId = (await prisma.session.create({
    data: { userId, tokenHash: `ra-${randomUUID()}`, ipAddress: '127.0.0.1', expiresAt: new Date(Date.now() + 3_600_000) },
  })).id;
  await auditLog({ userId: ctx.userId, userRole: 'SUPER_ADMIN', action: 'USER_UPDATED', targetType: 'user', targetId: userId, afterValue: { step: 'after the backup' } });
}, 180_000);

afterAll(async () => {
  failOn.clear();
  await prisma.$disconnect();
  if (created && maintenance) await maintenance.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${S.name}" WITH (FORCE)`);
  await maintenance?.$disconnect();
  if (dumpDir) await rm(dumpDir, { recursive: true, force: true });
}, 120_000);

describe('a JSON restore commits with its BACKUP_RESTORED row', () => {
  it('runs only on the scratch database', async () => {
    await assertOnScratch();
    expect(process.env.DATABASE_URL).toBe(S.original);
  });

  it('when the BACKUP_RESTORED write fails, the whole restore rolls back: every table and trigger as before', async () => {
    const before = await fingerprint();
    expect(before.tables.audit_trail.startsWith('5:')).toBe(true); // 3 + BACKUP_CREATED + 1 after the backup

    failOn.add('BACKUP_RESTORED');
    try {
      await assertOnScratch();
      await expect(restore(file, ctx as any, { reason: REASON })).rejects.toThrow('simulated: the BACKUP_RESTORED audit write failed');
    } finally {
      failOn.delete('BACKUP_RESTORED');
    }

    expect(await fingerprint()).toEqual(before);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).fullName).toBe('Changed After The Backup');
    const sessions = await prisma.session.findMany({ where: { userId } });
    expect(sessions.map((s) => [s.id, s.isActive]).sort()).toEqual([[liveSessionId, true], [postBackupSessionId, true]].sort());
    expect(await prisma.auditTrail.count({ where: { action: 'BACKUP_RESTORED' } })).toBe(0);
  });

  it('with the audit working: restored, every session ended, exactly one BACKUP_RESTORED row chained onto the restored trail', async () => {
    await assertOnScratch();
    const res = await restore(file, ctx as any, { reason: REASON });
    expect(res.success).toBe(true);

    // The data is the backup's again.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).fullName).toBe('Before The Backup');
    // The session the backup carried came back and was ended; the later one is gone with the restore.
    const sessions = await prisma.session.findMany({ where: { userId } });
    expect(sessions.map((s) => [s.id, s.isActive, s.terminationReason])).toEqual([[liveSessionId, false, 'restore']]);

    // Exactly one row, written last, linked to the row before it.
    const restored = await prisma.auditTrail.findMany({ where: { action: 'BACKUP_RESTORED' } });
    expect(restored).toHaveLength(1);
    const [last, previous] = await prisma.auditTrail.findMany({ orderBy: { chainPosition: 'desc' }, take: 2 });
    expect(last.id).toBe(restored[0].id);
    expect(last.previousChecksum).toBe(previous.checksum);
    expect(last.reason).toBe(REASON);
    // The two rows written after the backup (its own BACKUP_CREATED and one more) were kept.
    expect(last.afterValue).toMatchObject({ auditRowsPreserved: 2, allSessionsEnded: true, forced: false });
    expect(await prisma.auditTrail.count({ where: { action: 'USER_UPDATED', targetId: userId } })).toBe(4);

    // The whole chain verifies after the restore.
    const chain = await verifyAuditChain();
    expect(chain.anomalies).toEqual([]);
    expect(chain.intact).toBe(true);
  });
});
