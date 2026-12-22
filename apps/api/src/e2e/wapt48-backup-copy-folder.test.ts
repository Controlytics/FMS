/**
 * WAPT-48 (WAPT review 2026-12-15, operator 2026-12-22: "give that file path selection in application in superadmin
 * configurations", DECISIONS #108): the second backup folder, set on Configuration -> Second Backup Copy.
 *  - SUPER_ADMIN only, read and save; another role holding every backup permission gets 403.
 *  - The save always asks the password (UPDATE_BACKUP_COPY_FOLDER, Super Admin included).
 *  - A mistyped path is refused BEFORE the password (no signature row); the folder itself is checked AFTER it.
 *  - The change and its CONFIG_CHANGED record (before / after) are written together; Remove is signed and recorded too.
 *  - GET /api/system-health/nightly-backup reads the nightly task's status file and names the one warning.
 * BACKUP_DIR is pointed at a drive letter this PC has not (Q:) for the saves, so a temporary folder on C: counts as
 * "another drive"; for the status reads it is a temporary folder holding a status file.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp, authGet } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { BACKUP_COPY_CONFIG_KEY } from '../modules/backup/backup-copy-folder.js';
import { runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, cleanupAll } from './support/owned-fixtures.js';

const S = runSuffix();
const ROLE = `W48_${S}`;
const PW = 'Wapt48Check@2026x';
const SA_NAME = `w48_sa_${S}`.toLowerCase();
const ADMIN_NAME = `w48_admin_${S}`.toLowerCase();
let app: FastifyInstance;
let saToken: string;
let adminToken: string;
const userIds: string[] = [];
const startedAt = new Date();
let storedBefore: { configValue: unknown; configType: string } | null = null;
const priorBackupDir = process.env.BACKUP_DIR;
let root: string;
let goodFolder: string;

const put = (token: string, folder: string, password?: string) => app.inject({
  method: 'PUT', url: '/api/backup/copy-folder',
  headers: { authorization: `Bearer ${token}`, ...(password ? { 'x-reauth-password': password } : {}) },
  payload: { folder },
});
const signatures = () => prisma.auditTrail.count({
  where: { userId: SA_NAME, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] }, timestamp: { gte: startedAt } },
});
const changes = () => prisma.auditTrail.findMany({
  where: { userId: SA_NAME, action: 'CONFIG_CHANGED', targetId: BACKUP_COPY_CONFIG_KEY, timestamp: { gte: startedAt } },
  orderBy: { chainPosition: 'asc' },
});
const stored = async () => (await prisma.systemConfig.findUnique({ where: { configKey: BACKUP_COPY_CONFIG_KEY } }))?.configValue as { folder: string | null; setAt: string } | undefined;

beforeAll(async () => {
  const row = await prisma.systemConfig.findUnique({ where: { configKey: BACKUP_COPY_CONFIG_KEY } });
  storedBefore = row ? { configValue: row.configValue, configType: row.configType } : null;
  await prisma.systemConfig.deleteMany({ where: { configKey: BACKUP_COPY_CONFIG_KEY } });
  root = mkdtempSync(join(tmpdir(), 'w48-e2e-'));
  goodFolder = join(root, 'second-copy');
  mkdirSync(goodFolder);
  process.env.BACKUP_DIR = 'Q:\\fms-w48-backups';
  await createRole(ROLE, ['BACKUP_MANAGE', 'BACKUP_EXPORT', 'BACKUP_RESTORE', 'CONFIG_READ', 'CONFIG_UPDATE']);
  userIds.push(await createUser(SA_NAME, 'SUPER_ADMIN', PW, 'Wapt48 SA'));
  userIds.push(await createUser(ADMIN_NAME, ROLE, PW, 'Wapt48 Admin'));
  app = await buildApp();
  saToken = await login(app, SA_NAME, PW);
  adminToken = await login(app, ADMIN_NAME, PW);
});

afterAll(async () => {
  await cleanupAll([
    ['env', async () => { if (priorBackupDir === undefined) delete process.env.BACKUP_DIR; else process.env.BACKUP_DIR = priorBackupDir; }],
    ['setting', async () => {
      await prisma.systemConfig.deleteMany({ where: { configKey: BACKUP_COPY_CONFIG_KEY } });
      if (storedBefore) {
        await prisma.systemConfig.create({ data: { configKey: BACKUP_COPY_CONFIG_KEY, configValue: storedBefore.configValue as object, configType: storedBefore.configType } });
      }
    }],
    ['folders', async () => rmSync(root, { recursive: true, force: true })],
    ['users', () => deleteUsers(userIds)],
    ['roles', () => deleteRoles([ROLE])],
    ['app', () => app?.close()],
  ]);
});

describe('WAPT-48: who may read and set the second backup folder', () => {
  it('another role, even holding every backup and configuration permission, gets 403 on both', async () => {
    expect((await authGet(app, '/api/backup/copy-folder', adminToken)).statusCode).toBe(403);
    expect((await put(adminToken, goodFolder, PW)).statusCode).toBe(403);
    expect((await authGet(app, '/api/system-health/nightly-backup', adminToken)).statusCode).toBe(403);
    expect(await stored()).toBeUndefined();
  });

  it('the Super Admin reads it: nothing set, the backups folder named', async () => {
    const res = await authGet(app, '/api/backup/copy-folder', saToken);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ backupFolder: 'Q:\\fms-w48-backups', copyFolder: null, lastRun: null, warning: null });
  });
});

describe('WAPT-48: the save', () => {
  it('a mistyped path or one on the backups drive is refused BEFORE the password: no signature row', async () => {
    const before = await signatures();
    for (const [folder, why] of [
      ['backups-copy', /full path/],
      ['Q:\\other-folder', /same drive as the backups \(Q:\)/],
      ['\\\\localhost\\fms', /on this server/],
      ['E:\\copy\\..\\x', /"\." or "\.\."/],
    ] as const) {
      const res = await put(saToken, folder, PW);
      expect(res.statusCode, folder).toBe(400);
      expect(res.json().message, folder).toMatch(why);
    }
    expect(await signatures()).toBe(before);
    expect(await stored()).toBeUndefined();
  });

  it('a good path without the password is answered REAUTH_REQUIRED (always asked, Super Admin included)', async () => {
    const res = await put(saToken, goodFolder);
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('REAUTH_REQUIRED');
    expect(await stored()).toBeUndefined();
  });

  it('a folder that does not exist is refused AFTER the password, nothing saved, and it is not created', async () => {
    const missing = join(root, 'missing');
    const before = await signatures();
    const res = await put(saToken, missing, PW);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'BACKUP_COPY_FOLDER_UNUSABLE' });
    expect(res.json().message).toMatch(/not found\. Create it first/);
    expect(await signatures()).toBe(before + 1); // the signature was given; the folder was the problem
    expect(await stored()).toBeUndefined();
    expect((await changes()).length).toBe(0);
    expect(readdirSync(root)).not.toContain('missing');
  });

  it('a good folder is saved with its record (before: none), and the check leaves nothing in it', async () => {
    const res = await put(saToken, `${goodFolder}\\`, PW);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ success: true, copyFolder: goodFolder, backupFolder: 'Q:\\fms-w48-backups' });
    expect((await stored())?.folder).toBe(goodFolder);
    const rows = await changes();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userRole: 'SUPER_ADMIN', targetType: 'system_config', beforeValue: { folder: null }, afterValue: { folder: goodFolder } });
    expect(rows[0].signatureAuditId).toBeTruthy();
    expect(readdirSync(goodFolder)).toEqual([]);
  });

  it('Remove is signed and recorded too', async () => {
    expect((await put(saToken, '')).statusCode).toBe(401);
    const res = await put(saToken, '', PW);
    expect(res.statusCode).toBe(200);
    expect(res.json().copyFolder).toBeNull();
    expect((await stored())?.folder).toBeNull();
    const rows = await changes();
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ beforeValue: { folder: goodFolder }, afterValue: { folder: null } });
  });
});

describe('WAPT-48: the nightly backup status the dashboard reads', () => {
  const writeStatus = (dir: string, lines: { result: string; at: Date; copy: string; note: string }) => {
    const p = (n: number) => String(n).padStart(2, '0');
    const t = lines.at;
    const ts = `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}`;
    writeFileSync(join(dir, 'LAST-BACKUP-STATUS.txt'), [
      'FMS database backup',
      `  Result    : ${lines.result}`,
      `  Timestamp : ${ts}`,
      `  File      : ${dir}\\nightly-x-20261222-013000.sql`,
      '  Size      : 10 KB',
      '  Detail    : pg_dump OK, signed',
      `  Copy      : ${lines.copy}`,
      '  Copy to   : -',
      `  Copy note : ${lines.note}`,
      '',
    ].join('\r\n'), 'ascii');
  };

  it('a failed copy to the folder set now is the red warning; a good copy clears it', async () => {
    const dir = join(root, 'status');
    mkdirSync(dir);
    process.env.BACKUP_DIR = dir;
    try {
      const setAt = new Date(Date.now() - 2 * 3_600_000);
      await prisma.systemConfig.upsert({
        where: { configKey: BACKUP_COPY_CONFIG_KEY },
        update: { configValue: { folder: 'E:\\copy', setAt: setAt.toISOString() } },
        create: { configKey: BACKUP_COPY_CONFIG_KEY, configValue: { folder: 'E:\\copy', setAt: setAt.toISOString() }, configType: 'backup' },
      });
      writeStatus(dir, { result: 'OK', at: new Date(Date.now() - 3_600_000), copy: 'FAILED', note: 'the copy failed: Access is denied.' });
      let res = await authGet(app, '/api/system-health/nightly-backup', saToken);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        backupFolder: dir, copyFolder: 'E:\\copy',
        lastRun: { result: 'OK', copy: { state: 'FAILED', note: 'the copy failed: Access is denied.' } },
        warning: { kind: 'COPY_FAILED' },
      });

      writeStatus(dir, { result: 'OK', at: new Date(Date.now() - 3_600_000), copy: 'OK', note: 'copied and checked (SHA-256)' });
      res = await authGet(app, '/api/system-health/nightly-backup', saToken);
      expect(res.json().warning).toBeNull();

      writeStatus(dir, { result: 'FAIL', at: new Date(Date.now() - 3_600_000), copy: 'NOT TRIED', note: 'no backup was made' });
      res = await authGet(app, '/api/system-health/nightly-backup', saToken);
      expect(res.json().warning).toEqual({ kind: 'BACKUP_FAILED' });
    } finally {
      process.env.BACKUP_DIR = 'Q:\\fms-w48-backups';
    }
  });
});
