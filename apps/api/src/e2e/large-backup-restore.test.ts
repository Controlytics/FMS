/**
 * Large backups through the same "Restore from Backup" section (operator 2026-12-17, DECISIONS #91): the app's half.
 *
 * Upload in pieces (each checked), the background check of a REAL pg_dump archive of the test database (complete,
 * FMS tables, FMS signature, same audit history, the current chain verified while the app runs), and the restore
 * request: every refusal before the password, the BACKUP_RESTORE_REQUESTED row linked to the signature, the request
 * file the server tool takes, and the public outcome by restore id. The Windows task is not started here (the tool
 * itself is covered by scripts/restore-database.ps1's test mode and the windows-scripts guards).
 *
 * Small files: the 100 MB threshold and the 16 MB piece size are lowered through the module's test seam.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const win = vi.hoisted(() => ({ installed: true, started: [] as string[] }));
vi.mock('../modules/services/windows-control.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../modules/services/windows-control.js')>();
  return {
    ...real,
    queryWindows: vi.fn(async () => ({
      platformSupported: true, services: {}, error: null,
      tasks: win.installed ? { [real.FMS_RESTORE_TASK]: { installed: true, state: 'Ready', lastRunAt: null, lastResult: null, nextRunAt: null } } : {},
    })),
    runScheduledTask: vi.fn(async (name: string) => { win.started.push(name); }),
  };
});

import authPlugin from '../plugins/auth.js';
import rbacPlugin from '../plugins/rbac.js';
import authRoutes from '../modules/auth/routes.js';
import largeBackupRoutes from '../modules/backup/large-backup.routes.js';
import { __setLargeBackupSizesForTest, largeUploadDataPath, preChainPath } from '../modules/backup/large-backup.js';
import { restoreRequestsDir, presentStatus } from '../modules/backup/large-restore.js';
import { runPgDump } from '../modules/backup/pg-tools.js';
import { getServerMajorVersion } from '../modules/backup/backup.repository.js';
import { signBackupFile } from '../lib/backup-file-signature.js';
import { __setAuditChainKeyForTest, getAuditChainKey } from '../lib/hash-chain.js';
import { buildErrorHandler } from '../lib/error-handler.js';
import { prisma } from '../lib/prisma.js';
import { runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, cleanupAll } from './support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `lbr_sa_${SUF}`.toLowerCase();
const AD = `lbr_ad_${SUF}`.toLowerCase();
const OP = `lbr_op_${SUF}`.toLowerCase();
const ROLE_RESTORE = `LBR_RESTORE_${SUF}`;
const PW = 'LargeRestore@2026x';
const KEY = 'large-backup-restore-test-key-'.padEnd(64, 'k');
const CHUNK = 64 * 1024;

let app: FastifyInstance;
let dir: string;
let dumpSigned: Buffer;
let dumpUnsigned: Buffer;
const userIds: string[] = [];
const tok: Record<string, string> = {};
let priorKey: string | null;
const priorBackupDir = process.env.BACKUP_DIR;

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const api = (method: string, url: string, token: string, payload?: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: method as any, url, headers: { authorization: `Bearer ${token}`, ...headers }, ...(payload !== undefined ? { payload: payload as any } : {}) });

/** Upload `file` in pieces (out of order), complete it and wait for the check. */
async function uploadAndCheck(token: string, file: Buffer, name = 'backup.dump') {
  const start = await api('POST', '/api/backup/large-uploads', token, { fileName: name, size: file.length });
  expect(start.statusCode, start.body).toBe(201);
  const up = start.json();
  const order = [...Array(up.chunkCount).keys()].reverse();
  for (const i of order) {
    const piece = file.subarray(i * up.chunkSize, Math.min(file.length, (i + 1) * up.chunkSize));
    const r = await api('PUT', `/api/backup/large-uploads/${up.id}/chunks/${i}`, token, piece,
      { 'content-type': 'application/octet-stream', 'x-chunk-sha256': sha(piece) });
    expect(r.statusCode, r.body).toBe(200);
  }
  const done = await api('POST', `/api/backup/large-uploads/${up.id}/complete`, token);
  expect(done.statusCode, done.body).toBe(200);
  let v = done.json();
  for (let i = 0; i < 600 && (v.state === 'checking' || v.state === 'uploading'); i++) {
    await new Promise((r) => setTimeout(r, 200));
    v = (await api('GET', `/api/backup/large-uploads/${up.id}`, token)).json();
  }
  return v;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fms-large-restore-'));
  process.env.BACKUP_DIR = dir;
  priorKey = getAuditChainKey();
  __setAuditChainKeyForTest(KEY);
  __setLargeBackupSizesForTest({ chunkBytes: CHUNK });

  app = Fastify({ logger: false, ajv: { customOptions: { keywords: ['example'] } } });
  await app.register(authPlugin);
  await app.register(rbacPlugin);
  app.setErrorHandler(buildErrorHandler({ log: app.log }));
  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(largeBackupRoutes, { prefix: '/api/backup' });
  await app.ready();

  await createRole(ROLE_RESTORE, ['BACKUP_RESTORE'], 3);
  for (const [name, role] of [[SA, 'SUPER_ADMIN'], [AD, ROLE_RESTORE], [OP, 'OPERATOR']] as const) {
    userIds.push(await createUser(name, role, PW));
    tok[name] = await login(app, name, PW);
  }

  // A REAL pg_dump archive of this (test) database, unsigned and signed.
  const plain = join(dir, 'plain.dump');
  await runPgDump(plain, { serverMajor: await getServerMajorVersion() });
  dumpUnsigned = await readFile(plain);
  await signBackupFile(plain, KEY);
  dumpSigned = await readFile(plain);
}, 300_000);

afterAll(async () => {
  __setLargeBackupSizesForTest(null);
  __setAuditChainKeyForTest(priorKey);
  if (priorBackupDir === undefined) delete process.env.BACKUP_DIR; else process.env.BACKUP_DIR = priorBackupDir;
  await cleanupAll([
    ['users', () => deleteUsers(userIds)],
    ['roles', () => deleteRoles([ROLE_RESTORE])],
    ['dir', () => rm(dir, { recursive: true, force: true })],
    ['app', () => app?.close()],
  ]);
});

describe('large backup: upload and check', () => {
  it('only a role allowed to restore may upload', async () => {
    const r = await api('POST', '/api/backup/large-uploads', tok[OP], { fileName: 'x.dump', size: 5000 });
    expect(r.statusCode).toBe(403);
  });

  it('an empty file is refused (any other size is taken: a small nightly pg_dump .sql comes this way too)', async () => {
    const r = await api('POST', '/api/backup/large-uploads', tok[SA], { fileName: 'x.dump', size: 0 });
    expect(r.statusCode).toBe(400);
  });

  it('a damaged piece is refused and can be sent again; a piece of the wrong length is refused', async () => {
    const start = await api('POST', '/api/backup/large-uploads', tok[SA], { fileName: 'b.dump', size: dumpSigned.length });
    const up = start.json();
    const piece = dumpSigned.subarray(0, CHUNK);
    const bad = await api('PUT', `/api/backup/large-uploads/${up.id}/chunks/0`, tok[SA], piece,
      { 'content-type': 'application/octet-stream', 'x-chunk-sha256': '0'.repeat(64) });
    expect(bad.json()).toMatchObject({ error: 'CHUNK_CHECKSUM_MISMATCH' });
    const short = await api('PUT', `/api/backup/large-uploads/${up.id}/chunks/0`, tok[SA], piece.subarray(1),
      { 'content-type': 'application/octet-stream', 'x-chunk-sha256': sha(piece.subarray(1)) });
    expect(short.json()).toMatchObject({ error: 'BAD_CHUNK' });
    const incomplete = await api('POST', `/api/backup/large-uploads/${up.id}/complete`, tok[SA]);
    expect(incomplete.json()).toMatchObject({ error: 'UPLOAD_INCOMPLETE' });
    // Somebody else cannot see or add to it.
    expect((await api('GET', `/api/backup/large-uploads/${up.id}`, tok[AD])).statusCode).toBe(404);
    expect((await api('DELETE', `/api/backup/large-uploads/${up.id}`, tok[SA])).statusCode).toBe(204);
  });

  it('a signed pg_dump archive of this server: restorable, signed, same history, the current chain verified', async () => {
    const v = await uploadAndCheck(tok[SA], dumpSigned);
    expect(v.state, JSON.stringify(v)).toBe('checked');
    expect(v.check).toMatchObject({
      format: 'dump', sizeBytes: dumpSigned.length, contentSha256: sha(dumpUnsigned),
      signature: { state: 'signed' }, sameHistory: true, problems: [],
    });
    // The whole file arrived byte for byte.
    expect((await readFile(largeUploadDataPath(v.id))).equals(dumpSigned)).toBe(true);
    const pre = JSON.parse(await readFile(preChainPath(v.id), 'utf8'));
    expect(pre).toMatchObject({ ok: true, windows: expect.any(Number) });
  }, 300_000);

  it('a file that is not a pg_dump backup is refused by the check', async () => {
    const v = await uploadAndCheck(tok[SA], Buffer.from('{"not":"a dump"}'.padEnd(5000, ' ')), 'x.json');
    expect(v.state).toBe('refused');
    expect(v.check.problems.join(' ')).toMatch(/must be a DUMP backup/);
  }, 60_000);

  it('a plain script with a psql command outside its data is refused (WAPT-28)', async () => {
    const script = Buffer.from([
      '--', '-- PostgreSQL database dump', '--', '\\restrict abc', 'SET x = 1;',
      '\\! calc.exe', 'COPY public.users (id) FROM stdin;', '\\.', '-- PostgreSQL database dump complete', '\\unrestrict abc', '',
    ].join('\n').padEnd(3000, ' '));
    const v = await uploadAndCheck(tok[SA], script, 'x.sql');
    expect(v.state).toBe('refused');
    expect(v.check.problems.join(' ')).toMatch(/psql commands .*line 6: \\! calc\.exe/);
  }, 60_000);
});

describe('large backup: the restore request', () => {
  it('an Admin is refused an unsigned file BEFORE the password (no REAUTH row)', async () => {
    const v = await uploadAndCheck(tok[AD], dumpUnsigned);
    expect(v.check.signature.state).toBe('unsigned');
    const before = await prisma.auditTrail.count({ where: { userId: AD, action: { startsWith: 'REAUTH_' } } });
    const r = await api('POST', `/api/backup/large-uploads/${v.id}/restore`, tok[AD], { reason: 'Large restore test' }, { 'x-reauth-password': PW });
    expect(r.json()).toMatchObject({ error: 'BACKUP_UNSIGNED' });
    expect(await prisma.auditTrail.count({ where: { userId: AD, action: { startsWith: 'REAUTH_' } } })).toBe(before);
    await api('DELETE', `/api/backup/large-uploads/${v.id}`, tok[AD]);
  }, 300_000);

  it('no restore task on this computer: refused before the password', async () => {
    const v = await uploadAndCheck(tok[SA], dumpSigned);
    win.installed = false;
    try {
      const r = await api('POST', `/api/backup/large-uploads/${v.id}/restore`, tok[SA], { reason: 'Large restore test' }, { 'x-reauth-password': PW });
      expect(r.json()).toMatchObject({ error: 'SERVICE_CONTROL_UNAVAILABLE' });
    } finally { win.installed = true; }
  }, 300_000);

  it('a file of another history needs "Restore anyway", asked before the password', async () => {
    const v = await uploadAndCheck(tok[SA], dumpSigned);
    const metaFile = join(dir, 'large-uploads', `${v.id}.json`);
    const meta = JSON.parse(await readFile(metaFile, 'utf8'));
    meta.check.sameHistory = false;
    meta.check.historyNote = 'another history (test)';
    await writeFile(metaFile, JSON.stringify(meta));
    const r = await api('POST', `/api/backup/large-uploads/${v.id}/restore`, tok[SA], { reason: 'Large restore test' }, { 'x-reauth-password': PW });
    expect(r.json()).toMatchObject({ error: 'BACKUP_DIFFERENT_HISTORY' });
  }, 300_000);

  it('a file signed by ANOTHER FMS (other key): an Admin is refused before the password; the Super Admin is not', async () => {
    const other = join(dir, 'other-server.dump');
    await writeFile(other, dumpUnsigned);
    await signBackupFile(other, 'another-fms-server-key-'.padEnd(64, 'o'));
    const otherFile = await readFile(other);

    const ad = await uploadAndCheck(tok[AD], otherFile);
    expect(ad.state, JSON.stringify(ad)).toBe('checked');
    expect(ad.check.signature.state).toBe('invalid');
    expect(ad.check.contentSha256).toBe(sha(dumpUnsigned));
    const before = await prisma.auditTrail.count({ where: { userId: AD, action: { startsWith: 'REAUTH_' } } });
    const refused = await api('POST', `/api/backup/large-uploads/${ad.id}/restore`, tok[AD], { reason: 'Large restore test' }, { 'x-reauth-password': PW });
    expect(refused.json()).toMatchObject({ error: 'BACKUP_UNSIGNED' });
    expect(await prisma.auditTrail.count({ where: { userId: AD, action: { startsWith: 'REAUTH_' } } })).toBe(before);
    await api('DELETE', `/api/backup/large-uploads/${ad.id}`, tok[AD]);

    // The Super Admin passes the signature rule; with no task installed it stops at the NEXT check, so nothing is
    // requested here (the full request is the Admin's test below).
    const sa = await uploadAndCheck(tok[SA], otherFile);
    expect(sa.check.signature.state).toBe('invalid');
    win.installed = false;
    try {
      const r = await api('POST', `/api/backup/large-uploads/${sa.id}/restore`, tok[SA], { reason: 'Large restore test' }, { 'x-reauth-password': PW });
      expect(r.json()).toMatchObject({ error: 'SERVICE_CONTROL_UNAVAILABLE' });
    } finally { win.installed = true; }
    await api('DELETE', `/api/backup/large-uploads/${sa.id}`, tok[SA]);
  }, 300_000);

  it('signed by the Admin: request row linked to the signature, request file for the tool, task started, public outcome', async () => {
    win.started.length = 0;
    const v = await uploadAndCheck(tok[AD], dumpSigned);
    expect(v.check.signature.state).toBe('signed');
    const noPw = await api('POST', `/api/backup/large-uploads/${v.id}/restore`, tok[AD], { reason: 'Large restore test' });
    expect(noPw.statusCode).toBe(401);
    const r = await api('POST', `/api/backup/large-uploads/${v.id}/restore`, tok[AD], { reason: 'Large restore test', force: false }, { 'x-reauth-password': PW });
    expect(r.statusCode, r.body).toBe(202);
    const { restoreId } = r.json();
    expect(win.started).toEqual(['DigiLog Restore Database']);

    const files = await readdir(restoreRequestsDir());
    expect(files).toEqual([`${restoreId}.json`]);
    const req = JSON.parse(await readFile(join(restoreRequestsDir(), files[0]), 'utf8'));
    expect(req).toMatchObject({
      version: 1, restoreId, uploadId: v.id, file: largeUploadDataPath(v.id), sizeBytes: dumpSigned.length,
      contentSha256: sha(dumpUnsigned), signature: 'signed', force: false, username: AD, userRole: ROLE_RESTORE,
      preChainFile: preChainPath(v.id), reason: 'Large restore test',
    });
    const requested = await prisma.auditTrail.findUnique({ where: { id: req.requestAuditId } });
    expect(requested).toMatchObject({ action: 'BACKUP_RESTORE_REQUESTED', userId: AD, signatureAuditId: req.signatureAuditId, reason: 'Large restore test' });
    expect((requested!.afterValue as any).restoreId).toBe(restoreId);
    const signature = await prisma.auditTrail.findUnique({ where: { id: req.signatureAuditId } });
    expect(signature).toMatchObject({ action: 'REAUTH_SUCCESS', userId: AD });
    expect((signature!.afterValue as any).reauthAction).toBe('RESTORE_BACKUP');

    // No sign-in needed for the outcome (every session ends with the restore); only the state.
    const out = await app.inject({ method: 'GET', url: `/api/backup/restore-outcome/${restoreId}` });
    expect(out.statusCode).toBe(200);
    expect(out.json()).toEqual({ state: 'queued', finishedAt: null });

    // A second restore while this one waits: refused before the password.
    const again = await api('POST', `/api/backup/large-uploads/${v.id}/restore`, tok[AD], { reason: 'Large restore test' }, { 'x-reauth-password': PW });
    expect(again.json()).toMatchObject({ error: 'RESTORE_IN_PROGRESS' });
    await rm(join(restoreRequestsDir(), files[0]), { force: true });
  }, 300_000);
});

describe('restore status as the running API reads it', () => {
  it('"running" for longer than a few minutes is a restore that was cut off', () => {
    const now = Date.parse('2026-12-17T10:00:00Z');
    expect(presentStatus({ restoreId: 'x', state: 'running', startedAt: '2026-12-17T09:59:00Z' }, now).state).toBe('running');
    const old = presentStatus({ restoreId: 'x', state: 'running', startedAt: '2026-12-17T09:00:00Z' }, now);
    expect(old).toMatchObject({ state: 'failed', step: 'interrupted' });
    expect(presentStatus({ restoreId: 'x', state: 'succeeded', startedAt: '2026-12-17T09:00:00Z' }, now).state).toBe('succeeded');
  });

  it('"queued" for longer than a few minutes is a request the task never took: failed, nothing changed', () => {
    const now = Date.parse('2026-12-17T10:00:00Z');
    expect(presentStatus({ restoreId: 'x', state: 'queued', requestedAt: '2026-12-17T09:59:30Z' }, now).state).toBe('queued');
    expect(presentStatus({ restoreId: 'x', state: 'queued', requestedAt: '2026-12-17T09:50:00Z' }, now))
      .toMatchObject({ state: 'failed', step: 'not started', message: 'The restore task did not start; nothing was changed.' });
  });
});
