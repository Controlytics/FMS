/**
 * WAPT-14 (operator 2026-12-16, "b"; DECISIONS #88): a restore never undoes a redaction or a Super Admin's recorded
 * edit of an audit record. The rule and its SQL (live-audit-copies.ts), on digilog_test_db with REAL changes:
 *   - this file writes its own rows, takes the "backup" (the rows as an export reads them, and a scratch copy for the
 *     pg_dump form), then redacts one row, bulk-redacts two and edits one through the real /api/audit routes as its
 *     own Super Admin;
 *   - the "server" trail is a scratch copy taken after those changes, where two more rows are changed: one in the
 *     database with no record, one with an edit record written by an ADMIN (WAPT-10: only the Super Admin's vouch).
 * No restore runs here (a real one would empty the shared test database); the restore wiring is in
 * backup-restore-unit.test.ts. The scratch schemas are dropped after; the audit rows stay (they are permanent).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../../../lib/prisma.js';
import { auditLog } from '../../../lib/audit.js';
import { buildAuditChangeIndex, verifyRowWithRecords } from '../../../lib/audit-recorded-changes.js';
import { AUDIT_META_ACTIONS, rawRowToChecksumRecord, type RawAuditRow } from '../../../lib/audit-redaction.js';
import { buildApp, authPost, authPut } from '../../../e2e/test-helper.js';
import { runSuffix, createUser, deleteUsers, login } from '../../../e2e/support/owned-fixtures.js';
import {
  chooseLiveAuditCopies, liveAuditCopiesToKeepFromBackup, liveAuditCopiesToKeepFromPark, putBackLiveAuditCopies,
} from '../live-audit-copies.js';

const SFX = runSuffix().toLowerCase().replace(/[^a-z0-9_]/g, '');
const PW = 'W14@Restore2026x';
const SA = `w14_sa_${SFX}`;
const REASON = 'WAPT-14 restore keeps the server copy';
/** Scratch trails: the backup as it was taken, a second copy of it for the put-back, and the server after the changes. */
const BACKUP = `w14_backup_${SFX}`;
const BACKUP2 = `w14_backup2_${SFX}`;
const SERVER = `w14_server_${SFX}`;
const TAGS = ['redacted', 'edited', 'bulkA', 'bulkB', 'forged', 'adminEdited', 'plain'] as const;
type Tag = typeof TAGS[number];

let app: FastifyInstance;
let tok = '';
const userIds: string[] = [];
const id = {} as Record<Tag, string>;
const record = { redaction: '', bulkRedaction: '', edit: '', adminEdit: '' };
/** The rows as a JSON backup file holds them (bigint as text, dates as ISO text). */
let backupFileRows: RawAuditRow[] = [];

const ids = () => TAGS.map((t) => id[t]);
const asBackupFile = (rows: RawAuditRow[]): RawAuditRow[] =>
  JSON.parse(JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
const rowsOf = (schema: string, which: string[]) => prisma.$queryRawUnsafe<RawAuditRow[]>(
  `SELECT * FROM "${schema}"."audit_trail" WHERE id = ANY($1::uuid[]) ORDER BY chain_position`, which,
);
const keptIds = (kept: Array<{ id: string }>) => kept.map((k) => k.id).sort();
const expectedKept = () => [id.redacted, id.edited, id.bulkA, id.bulkB].sort();

beforeAll(async () => {
  userIds.push(await createUser(SA, 'SUPER_ADMIN', PW));
  app = await buildApp();
  tok = await login(app, SA, PW);
  // This file's rows, back to back (one transaction holds the chain lock).
  await prisma.$transaction(async (tx) => {
    for (const t of TAGS) {
      id[t] = await auditLog({
        userId: SA, userName: SA, userRole: 'OPERATOR', action: 'W14_FIXTURE', targetType: 'probe', targetId: `${SFX}-${t}`,
        afterValue: { tag: t, note: 'text a redaction removes' }, reason: 'fixture',
      } as never, tx as never);
    }
  });
  // The backup, taken now: as a file, and as a scratch trail (the pg_dump form).
  backupFileRows = asBackupFile(await prisma.$queryRawUnsafe<RawAuditRow[]>('SELECT * FROM audit_trail WHERE id = ANY($1::uuid[])', ids()));
  for (const s of [BACKUP, BACKUP2]) {
    await prisma.$executeRawUnsafe(`CREATE SCHEMA "${s}"`);
    await prisma.$executeRawUnsafe(`CREATE TABLE "${s}"."audit_trail" AS SELECT * FROM public.audit_trail WHERE id = ANY($1::uuid[])`, ids());
  }

  // After the backup: the Super Admin's changes, through the real routes.
  expect((await authPost(app, `/api/audit/${id.redacted}/redact`, tok, { reason: REASON }, PW)).statusCode).toBe(200);
  expect((await authPost(app, '/api/audit/bulk-redact', tok, { ids: [id.bulkA, id.bulkB], reason: REASON }, PW)).statusCode).toBe(200);
  const edit = await authPut(app, `/api/audit/${id.edited}`, tok, { reason: REASON, targetId: 'corrected' }, PW);
  expect(edit.statusCode, edit.body).toBe(200);
  // An "edit" by an ADMIN: a record the rule must not trust (WAPT-10 trusts the Super Admin's and the system's only).
  record.adminEdit = await auditLog({
    userId: SA, userName: SA, userRole: 'ADMIN', action: 'AUDIT_RECORD_UPDATED', targetType: 'audit_trail', targetId: id.adminEdited,
    beforeValue: { reason: 'fixture' }, afterValue: { reason: 'changed by an admin' }, reason: REASON,
  } as never);
  const one = async (action: string, extra = '') => (await prisma.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT id::text AS id FROM audit_trail WHERE action = $1 ${extra} ORDER BY chain_position DESC LIMIT 1`, action,
  ))[0].id;
  record.redaction = await one('AUDIT_RECORD_REDACTED', `AND target_id = '${id.redacted}'`);
  record.bulkRedaction = await one('AUDIT_RECORDS_BULK_REDACTED', `AND before_value::text LIKE '%${id.bulkA}%'`);
  record.edit = await one('AUDIT_RECORD_UPDATED', `AND target_id = '${id.edited}' AND user_role = 'SUPER_ADMIN'`);

  // The server trail after the changes: this file's rows and every change record written since the backup.
  const [{ from }] = await prisma.$queryRawUnsafe<Array<{ from: bigint }>>('SELECT min(chain_position) AS from FROM audit_trail WHERE id = ANY($1::uuid[])', ids());
  await prisma.$executeRawUnsafe(`CREATE SCHEMA "${SERVER}"`);
  await prisma.$executeRawUnsafe(
    `CREATE TABLE "${SERVER}"."audit_trail" AS SELECT * FROM public.audit_trail
      WHERE id = ANY($1::uuid[]) OR (chain_position >= $2 AND action IN ($3, $4, $5, $6, $7))`,
    ids(), from, ...AUDIT_META_ACTIONS,
  );
  // Two changes on the server copy only: one in the database with no record, one the ADMIN record describes.
  await prisma.$executeRawUnsafe(`UPDATE "${SERVER}"."audit_trail" SET reason = 'forged in the database' WHERE id = $1::uuid`, id.forged);
  await prisma.$executeRawUnsafe(`UPDATE "${SERVER}"."audit_trail" SET reason = 'changed by an admin' WHERE id = $1::uuid`, id.adminEdited);
}, 120_000);

afterAll(async () => {
  for (const s of [BACKUP, BACKUP2, SERVER]) await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${s}" CASCADE`);
  await deleteUsers(userIds);
  await app?.close();
});

describe('which server copies a restore keeps', () => {
  it('the fixture: the changes are real and the server rows still verify with their records', async () => {
    const server = await rowsOf(SERVER, ids());
    const byId = new Map(server.map((r) => [String(r.id), r]));
    expect(byId.get(id.redacted)!.redacted_at).not.toBeNull();
    expect(byId.get(id.bulkA)!.redacted_at).not.toBeNull();
    expect(byId.get(id.edited)!.target_id).toBe('corrected');
    const index = buildAuditChangeIndex(await prisma.$queryRawUnsafe<RawAuditRow[]>(`SELECT * FROM "${SERVER}"."audit_trail"`));
    const valid = (t: Tag) => verifyRowWithRecords(rawRowToChecksumRecord(byId.get(id[t])!), id[t], byId.get(id[t])!.chain_position, index).valid;
    expect(TAGS.filter(valid)).toEqual(['redacted', 'edited', 'bulkA', 'bulkB', 'plain']);
  });

  it('a .dump restore (archive = the backup): the redacted and Super-Admin-edited rows, nothing else', async () => {
    const kept = await liveAuditCopiesToKeepFromPark(prisma, SERVER, BACKUP);
    expect(keptIds(kept)).toEqual(expectedKept());
    const by = new Map(kept.map((k) => [k.id, k.recordIds]));
    expect(by.get(id.redacted)).toEqual([record.redaction]);
    expect(by.get(id.bulkA)).toEqual([record.bulkRedaction]);
    expect(by.get(id.bulkB)).toEqual([record.bulkRedaction]);
    expect(by.get(id.edited)).toEqual([record.edit]);
  });

  it('a JSON / BAK restore (the backup file\'s rows): the same rows', async () => {
    expect(keptIds(await liveAuditCopiesToKeepFromBackup(prisma, backupFileRows, SERVER))).toEqual(expectedKept());
    // the restore's own call reads the live trail, where the Super Admin's changes really are
    expect(keptIds(await liveAuditCopiesToKeepFromBackup(prisma, backupFileRows))).toEqual(expectedKept());
  });

  it('a backup taken AFTER the changes keeps nothing: it holds them already', async () => {
    const after = asBackupFile(await prisma.$queryRawUnsafe<RawAuditRow[]>(`SELECT * FROM "${SERVER}"."audit_trail"`));
    expect(await liveAuditCopiesToKeepFromBackup(prisma, after, SERVER)).toEqual([]);
    expect(await liveAuditCopiesToKeepFromBackup(prisma, [], SERVER)).toEqual([]);
    expect(await liveAuditCopiesToKeepFromBackup(prisma, undefined, SERVER)).toEqual([]);
  });

  it('the other way round (an archive NEWER than the server) keeps nothing: the archive\'s copy wins', async () => {
    expect(await liveAuditCopiesToKeepFromPark(prisma, BACKUP, SERVER)).toEqual([]);
  });

  it('a copy that is not the same chained row (other position or checksum) is never kept', () => {
    const index = buildAuditChangeIndex([]);
    const live = { id: id.plain, chain_position: 10n, checksum: 'abc' };
    expect(chooseLiveAuditCopies([{ live, backup: { chain_position: '11', checksum: 'abc' } }], index, () => false)).toEqual([]);
    expect(chooseLiveAuditCopies([{ live, backup: { chain_position: '10', checksum: 'abd' } }], index, () => false)).toEqual([]);
    expect(chooseLiveAuditCopies([{ live: { ...live, chain_position: null }, backup: { chain_position: null, checksum: 'abc' } }], index, () => false)).toEqual([]);
  });
});

describe('putting the server copies back (.dump)', () => {
  it('before: the backup\'s copy of the edited row fails Verify Chain\'s rule once the edit record is carried over (the WAPT-10 break this closes)', async () => {
    const index = buildAuditChangeIndex(await prisma.$queryRawUnsafe<RawAuditRow[]>(`SELECT * FROM "${SERVER}"."audit_trail"`));
    const [old] = await rowsOf(BACKUP2, [id.edited]);
    expect(verifyRowWithRecords(rawRowToChecksumRecord(old), id.edited, old.chain_position, index).valid).toBe(false);
  });

  it('puts back exactly the kept rows, every column but id and position, and the result verifies', async () => {
    const kept = await liveAuditCopiesToKeepFromPark(prisma, SERVER, BACKUP2);
    const n = await prisma.$transaction((tx) => putBackLiveAuditCopies(tx, SERVER, kept.map((k) => k.id), BACKUP2));
    expect(n).toBe(4);
    const restored = new Map((await rowsOf(BACKUP2, ids())).map((r) => [String(r.id), r]));
    const server = new Map((await rowsOf(SERVER, ids())).map((r) => [String(r.id), r]));
    for (const t of ['redacted', 'edited', 'bulkA', 'bulkB'] as const) expect(restored.get(id[t])).toEqual(server.get(id[t]));
    expect(restored.get(id.redacted)!.after_value).toBeNull();
    expect(restored.get(id.edited)!.target_id).toBe('corrected');
    // the rows the rule does not keep are the backup's copy: the database change and the ADMIN's change are undone
    expect(restored.get(id.forged)!.reason).toBe('fixture');
    expect(restored.get(id.adminEdited)!.reason).toBe('fixture');
    // the restored trail plus the carried-over change records: every row verifies
    const index = buildAuditChangeIndex(await prisma.$queryRawUnsafe<RawAuditRow[]>(`SELECT * FROM "${SERVER}"."audit_trail"`));
    for (const t of TAGS) {
      const r = restored.get(id[t])!;
      expect(verifyRowWithRecords(rawRowToChecksumRecord(r), id[t], r.chain_position, index).valid, t).toBe(true);
    }
    // the restore's next step carries the change records over (preserveUnbackedAuditRows); then nothing is left to keep
    await prisma.$executeRawUnsafe(
      `INSERT INTO "${BACKUP2}"."audit_trail" SELECT * FROM "${SERVER}"."audit_trail" k
        WHERE NOT EXISTS (SELECT 1 FROM "${BACKUP2}"."audit_trail" a WHERE a.id = k.id)`,
    );
    expect(await liveAuditCopiesToKeepFromPark(prisma, SERVER, BACKUP2)).toEqual([]);
  });

  it('an empty list writes nothing; an unsafe schema name is refused', async () => {
    expect(await prisma.$transaction((tx) => putBackLiveAuditCopies(tx, SERVER, [], BACKUP2))).toBe(0);
    await expect(liveAuditCopiesToKeepFromPark(prisma, 'x"; DROP TABLE audit_trail; --', BACKUP2)).rejects.toThrow(/Unsafe schema name/);
  });
});
