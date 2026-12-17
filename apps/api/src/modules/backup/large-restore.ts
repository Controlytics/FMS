/**
 * Restoring a large backup from the app (operator 2026-12-17, DECISIONS #91): the app's last step before the server
 * tool takes over.
 *
 * The API cannot restore a large backup itself: the restore replaces the database under it and the application must be
 * DOWN from the moment the restore starts until it ends (operator). So, after the always-on signature (RESTORE_BACKUP,
 * OD-01), it writes a BACKUP_RESTORE_REQUESTED audit row and a one-time REQUEST file in <BACKUP_DIR>\restore-requests
 * (a folder only administrators and SYSTEM can write), and starts the on-demand SYSTEM task "DigiLog Restore Database"
 * (scripts/register-restart-tasks.ps1). That task runs scripts/restore-database.ps1 -RequestDir: it stops the API,
 * re-checks the request against the database (the REAUTH_SUCCESS row of this signature, the request row, the file's
 * size and checksum, the role and, for anyone but the Super Admin, the file's FMS signature), restores, and starts the
 * API again whatever happened. Its progress and result are written to <BACKUP_DIR>\restore-status\<restoreId>.json.
 *
 * Same pattern as the Services page's Restart: the audit row and the task start share one transaction, so a refused
 * start leaves no "requested" row behind; the task waits a few seconds before it stops the API, so the row commits first.
 */
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '../../lib/errors.js';
import { auditLog } from '../../lib/audit.js';
import { getRequestStore } from '../../lib/request-store.js';
import { getModuleLogger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import type { RequestContext } from '../../types/context.js';
import { FMS_RESTORE_TASK, queryWindows, runScheduledTask, taskState } from '../services/windows-control.js';
import { backupDataDir, largeUploadDataPath, preChainPath, type LargeBackupCheck, type LargeUpload } from './large-backup.js';

const log = getModuleLogger('backup');

export const RESTORE_TASK_NAME = FMS_RESTORE_TASK;
/** The tool refuses a request older than this (it is started at once; a stale file is not a request). */
export const RESTORE_REQUEST_TTL_MS = 15 * 60 * 1000;
export const restoreRequestsDir = (): string => join(backupDataDir(), 'restore-requests');
export const restoreStatusDir = (): string => join(backupDataDir(), 'restore-status');

export interface RestoreRequestFile {
  version: 1;
  restoreId: string;
  uploadId: string;
  /** The name the file had on the person's computer (shown in the result). */
  fileName: string;
  file: string;
  /** The current chain, verified by the app while it ran (the check of the upload); the tool then skips that walk. */
  preChainFile?: string;
  format: 'dump' | 'sql';
  sizeBytes: number;
  contentSha256: string | null;
  signature: LargeBackupCheck['signature']['state'];
  sameHistory: boolean | null;
  reason: string;
  /** "Restore anyway": audit-trail anomalies after the load are accepted and recorded (forced). */
  force: boolean;
  username: string;
  userSub: string;
  userRole: string;
  /** The REAUTH_SUCCESS row of this signature; the tool checks it in the database. */
  signatureAuditId: string;
  /** The BACKUP_RESTORE_REQUESTED row. */
  requestAuditId: string;
  requestedAt: string;
  expiresAt: string;
}

export type RestoreState = 'queued' | 'running' | 'succeeded' | 'failed' | 'rolled-back';

export interface RestoreStatusFile {
  restoreId: string;
  state: RestoreState;
  step?: string;
  message?: string;
  requestedAt?: string;
  requestedBy?: string;
  startedAt?: string;
  finishedAt?: string;
  /** Why it was refused, when the page can do something about it: AUDIT_ANOMALIES = offer "Restore anyway". */
  refusal?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const statusPath = (id: string) => join(restoreStatusDir(), `${id}.json`);

/**
 * The tool stops the API within seconds of taking a request and writes the final state BEFORE it starts the API
 * again. So an API that is running and reads "running" older than this is reading a restore that was cut off (a power
 * cut, a killed task): it is reported as failed, never as running forever.
 */
const RUNNING_WHILE_API_UP_MS = 3 * 60 * 1000;

/** The status as the running API must present it (see RUNNING_WHILE_API_UP_MS). */
export function presentStatus(s: RestoreStatusFile, now = Date.now()): RestoreStatusFile {
  if (s.state === 'queued') {
    // The task starts within seconds and marks the request "running" as it takes it. A request still queued after a
    // few minutes was never taken (the task did not start, or died before it could): nothing was changed.
    const at = Date.parse(s.requestedAt ?? '');
    if (Number.isFinite(at) && now - at < RUNNING_WHILE_API_UP_MS) return s;
    return { ...s, state: 'failed', step: 'not started', message: 'The restore task did not start; nothing was changed.' };
  }
  if (s.state !== 'running') return s;
  const at = Date.parse(s.startedAt ?? s.requestedAt ?? '');
  if (Number.isFinite(at) && now - at < RUNNING_WHILE_API_UP_MS) return s;
  return {
    ...s, state: 'failed', step: 'interrupted',
    message: 'The restore was interrupted before it finished. If the application was started again by hand, run '
      + 'restore-database.ps1 -RollBackInterrupted on the server to make sure the previous data is back.',
  };
}

export async function readRestoreStatus(restoreId: string): Promise<RestoreStatusFile | null> {
  if (!UUID_RE.test(restoreId)) return null;
  try {
    // The tool writes UTF-8 without a byte-order mark; strip one anyway (a file edited by hand).
    const raw = (await readFile(statusPath(restoreId), 'utf8')).replace(/^﻿/, '');
    return presentStatus(JSON.parse(raw) as RestoreStatusFile);
  } catch { return null; }
}

async function writeStatus(s: RestoreStatusFile): Promise<void> {
  await mkdir(restoreStatusDir(), { recursive: true });
  const tmp = `${statusPath(s.restoreId)}.tmp`;
  await writeFile(tmp, JSON.stringify(s), 'utf8');
  await rename(tmp, statusPath(s.restoreId));
}

/** A restore not yet finished (a request waiting, or one the tool is running). */
async function restoreUnderway(): Promise<boolean> {
  try {
    for (const n of (await readdir(restoreRequestsDir())).filter((x) => x.endsWith('.json'))) {
      // A request older than its lifetime is refused by the tool anyway; it must not block every later restore.
      const { mtimeMs } = await stat(join(restoreRequestsDir(), n));
      if (Date.now() - mtimeMs < RESTORE_REQUEST_TTL_MS) return true;
    }
  } catch { /* no folder: nothing waiting */ }
  try {
    for (const n of (await readdir(restoreStatusDir())).filter((x) => x.endsWith('.json'))) {
      // readRestoreStatus already reads a stale "running" as failed; a request the task never picked up is not
      // "underway" forever either.
      const s = await readRestoreStatus(n.slice(0, -5));
      if (s?.state === 'running') return true;
      if (s?.state === 'queued' && Date.now() - Date.parse(s.requestedAt ?? '') < RESTORE_REQUEST_TTL_MS) return true;
    }
  } catch { /* no folder */ }
  return false;
}

/**
 * Everything that can refuse, BEFORE the signature (D03-09): an invalid request costs no password and writes no
 * REAUTH_* row.
 */
export async function assertLargeRestoreAllowed(
  upload: LargeUpload & { check: LargeBackupCheck }, ctx: RequestContext, opts: { force: boolean },
): Promise<void> {
  if (ctx.userRole !== 'SUPER_ADMIN' && upload.check.signature.state !== 'signed') {
    throw new AppError(403, 'BACKUP_UNSIGNED',
      'Only a backup file signed by this server (a DUMP download or nightly backup of this FMS) can be restored by your role. Other files require a Super Admin.');
  }
  if (upload.check.sameHistory === false && !opts.force) {
    throw new AppError(409, 'BACKUP_DIFFERENT_HISTORY', upload.check.historyNote);
  }
  if (await restoreUnderway()) {
    throw new AppError(409, 'RESTORE_IN_PROGRESS', 'A restore is already under way.');
  }
  const w = await queryWindows({ services: ['DigiLogAPI'], tasks: [RESTORE_TASK_NAME] });
  if (!taskState(w, RESTORE_TASK_NAME).installed) {
    throw new AppError(409, 'SERVICE_CONTROL_UNAVAILABLE',
      `This backup is restored by the FMS server's restore task ("${RESTORE_TASK_NAME}"), which is missing on this computer. It is installed by FMS Setup.`);
  }
}

/** After the signature: record the request, write the request file and start the task. */
export async function requestLargeRestore(
  upload: LargeUpload & { check: LargeBackupCheck }, ctx: RequestContext, opts: { reason: string; force: boolean },
): Promise<{ restoreId: string }> {
  const signatureAuditId = getRequestStore()?.reauthAuditId;
  if (!signatureAuditId) throw new AppError(500, 'SIGNATURE_MISSING', 'The signature of this request was not recorded.');
  const restoreId = randomUUID();
  const now = new Date();
  await mkdir(restoreRequestsDir(), { recursive: true });
  const requestPath = join(restoreRequestsDir(), `${restoreId}.json`);
  const hasPreChain = await access(preChainPath(upload.id)).then(() => true, () => false);
  try {
    await prisma.$transaction(async (tx) => {
      const requestAuditId = await auditLog({
        userId: ctx.userId,
        userRole: ctx.userRole,
        action: 'BACKUP_RESTORE_REQUESTED',
        targetType: 'system',
        targetId: 'database_restore',
        afterValue: {
          restoreId, fileName: upload.fileName, format: upload.check.format, sizeBytes: upload.check.sizeBytes,
          contentSha256: upload.check.contentSha256, signature: upload.check.signature.state,
          sameHistory: upload.check.sameHistory, forced: opts.force, restoreTask: RESTORE_TASK_NAME,
        },
        reason: opts.reason,
        signatureMeaning: 'Large database restore requested (the application stops until it ends)',
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        sessionId: ctx.sessionId,
      }, tx);
      const request: RestoreRequestFile = {
        version: 1, restoreId, uploadId: upload.id, fileName: upload.fileName, file: largeUploadDataPath(upload.id), format: upload.check.format,
        sizeBytes: upload.check.sizeBytes, contentSha256: upload.check.contentSha256, signature: upload.check.signature.state,
        sameHistory: upload.check.sameHistory, reason: opts.reason, force: opts.force,
        username: ctx.userId, userSub: ctx.userSub, userRole: ctx.userRole,
        signatureAuditId, requestAuditId, requestedAt: now.toISOString(),
        ...(hasPreChain ? { preChainFile: preChainPath(upload.id) } : {}),
        expiresAt: new Date(now.getTime() + RESTORE_REQUEST_TTL_MS).toISOString(),
      };
      await writeFile(requestPath, JSON.stringify(request), { encoding: 'utf8', flag: 'wx' });
      await writeStatus({ restoreId, state: 'queued', requestedAt: request.requestedAt, requestedBy: ctx.userId });
      // Inside the transaction: a refused start rolls the row back. The task waits before it stops the API.
      await runScheduledTask(RESTORE_TASK_NAME);
    });
  } catch (err) {
    await rm(requestPath, { force: true }).catch(() => {});
    await rm(statusPath(restoreId), { force: true }).catch(() => {});
    throw err;
  }
  log.warn({ restoreId, uploadId: upload.id, by: ctx.userId, sizeBytes: upload.check.sizeBytes }, 'Large database restore requested: the application stops in a few seconds');
  return { restoreId };
}
