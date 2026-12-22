/**
 * Configuration -> Second Backup Copy (WAPT-48, operator 2026-12-22, DECISIONS #108), under /api/backup. SUPER_ADMIN
 * only, read and save, like its page. The save always asks the password (UPDATE_BACKUP_COPY_FOLDER, OD-01): the folder
 * receives the whole database every night.
 *
 * Order of the save: the text is checked BEFORE the password (D03-09: a mistyped path costs no signature), the folder
 * itself only AFTER it (touching a share makes Windows connect to its server with this computer's credentials; see
 * backup-copy-folder.ts). A folder that fails that check is refused after the signature, with nothing saved.
 */
import type { FastifyInstance } from 'fastify';
import { enforceReauthAlways } from '../../lib/reauth-check.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { buildContext } from '../../lib/build-context.js';
import { auditLog } from '../../lib/audit.js';
import { prisma } from '../../lib/prisma.js';
import { AppError, ValidationError } from '../../lib/errors.js';
import { backupFolder } from '../services/windows-control.js';
import {
  BACKUP_COPY_CONFIG_KEY, copyFolderFormProblem, normaliseCopyFolder, probeCopyFolder,
} from './backup-copy-folder.js';
import { nightlyBackupView, nightlyBackupViewSchema } from './nightly-backup-status.js';

/** Two-key advisory lock (its key space never overlaps the audit chain's one-key lock): one save at a time. */
const LOCK_CLASS = 4808;

export default async function copyFolderRoutes(app: FastifyInstance) {
  app.get('/copy-folder', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Backup'],
      summary: 'The second backup folder and the last nightly backup',
      description: 'The folder that receives a copy of every nightly backup (null = none), the backups folder, and what the last nightly run did (from its status file). SUPER_ADMIN only.',
      response: { 200: nightlyBackupViewSchema, ...errorResponses },
    },
  }, async () => nightlyBackupView());

  app.put('/copy-folder', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Backup'],
      summary: 'Set or remove the second backup folder (always signed)',
      description: 'A full folder path on the server (E:\\FMS-backup-copy) or a network share (\\\\fileserver\\fms-backups); an empty text removes it. The path is checked before the password; the folder (exists, not a link, writable, a share only on the private network) after it. SUPER_ADMIN only; the password is asked every time.',
      body: {
        type: 'object', required: ['folder'], additionalProperties: false,
        properties: { folder: { type: 'string', maxLength: 400 }, _currentPassword: { type: 'string' } },
      },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' }, ...nightlyBackupViewSchema.properties } },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const folder = normaliseCopyFolder((req.body as { folder: string }).folder);
    if (folder) {
      const problem = copyFolderFormProblem(folder, backupFolder());
      if (problem) throw new ValidationError(problem);
    }

    const { ok } = await enforceReauthAlways('UPDATE_BACKUP_COPY_FOLDER', req, reply);
    if (!ok) return;

    if (folder) {
      const problem = await probeCopyFolder(folder);
      if (problem) throw new AppError(400, 'BACKUP_COPY_FOLDER_UNUSABLE', problem);
    }

    const ctx = buildContext(req);
    const setAt = new Date();
    const value = { folder: folder || null, setAt: setAt.toISOString() };
    // The change and its audit row commit together (2026-12-03); the audit row last (DB-08).
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_CLASS}::int, hashtext(${BACKUP_COPY_CONFIG_KEY}))`;
      const before = await tx.systemConfig.findUnique({ where: { configKey: BACKUP_COPY_CONFIG_KEY } });
      const beforeFolder = (before?.configValue as { folder?: string | null } | null)?.folder ?? null;
      await tx.systemConfig.upsert({
        where: { configKey: BACKUP_COPY_CONFIG_KEY },
        update: { configValue: value, updatedAt: setAt, updatedBy: ctx.userId },
        create: { configKey: BACKUP_COPY_CONFIG_KEY, configValue: value, configType: 'backup', requiresReauth: true, updatedBy: ctx.userId },
      });
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'CONFIG_CHANGED',
        targetType: 'system_config', targetId: BACKUP_COPY_CONFIG_KEY,
        beforeValue: { folder: beforeFolder }, afterValue: { folder: value.folder },
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });
    return { success: true, ...(await nightlyBackupView()) };
  });
}
