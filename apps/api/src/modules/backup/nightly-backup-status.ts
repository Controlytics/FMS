/**
 * What the last nightly backup and its second copy did, read from the status file the task writes
 * (`<BACKUP_DIR>\LAST-BACKUP-STATUS.txt`, scripts/backup-db.ps1), and whether the Super Admin should be warned
 * (WAPT-48, DECISIONS #108). Read-only: nothing here changes a file or the database.
 *
 * The status file is the approved OQ TS-01 12.12 evidence ("Result OK and the Timestamp of the last backup"), so the
 * task keeps those two lines as they were and adds its copy lines below them. A failed COPY never makes `Result` FAIL.
 *
 * Warnings, most serious first (one at a time):
 *  - BACKUP_FAILED (red): the last nightly backup failed.
 *  - COPY_FAILED (red): a second folder is set and the last copy to it, after it was set, failed.
 *  - BACKUP_STALE (amber): the last nightly backup is more than 36 hours old (the task stopped, or the server was off).
 *  - COPY_MISSING (amber): a second folder has been set for more than 36 hours and no backup since then was copied.
 * Nothing when there is no status file and no second folder (a development PC, or an install before its first run).
 */
import { promises as fs } from 'node:fs';
import { win32 } from 'node:path';
import { prisma } from '../../lib/prisma.js';
import { backupFolder } from '../services/windows-control.js';
import { BACKUP_COPY_CONFIG_KEY } from './backup-copy-folder.js';

export const STATUS_FILE_NAME = 'LAST-BACKUP-STATUS.txt';
/** One missed night (a backup every 24 hours) plus some slack for a server switched on late. */
export const NIGHTLY_BACKUP_STALE_HOURS = 36;

export type CopyState = 'OK' | 'FAILED' | 'NOT_SET' | 'NOT_TRIED' | 'UNKNOWN';

export interface NightlyBackupRun {
  result: 'OK' | 'FAIL' | null;
  at: Date | null;
  file: string | null;
  detail: string | null;
  copy: { state: CopyState; to: string | null; note: string | null };
}

export interface CopyFolderSetting {
  folder: string | null;
  setAt: Date | null;
}

export type NightlyBackupWarning =
  | { kind: 'BACKUP_FAILED' }
  | { kind: 'COPY_FAILED' }
  | { kind: 'BACKUP_STALE'; hours: number }
  | { kind: 'COPY_MISSING'; hours: number };

const dash = (v: string | undefined): string | null => {
  const t = (v ?? '').trim();
  return !t || t === '-' || t === '(none)' ? null : t;
};

/** The status file's `  Key : value` lines; everything else in it is text for people. */
export function parseBackupStatus(text: string): NightlyBackupRun {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s+([A-Za-z][A-Za-z ]*[A-Za-z])\s*:\s?(.*)$/.exec(line);
    if (m && !fields.has(m[1].toLowerCase())) fields.set(m[1].toLowerCase(), m[2].trim());
  }
  const result = (fields.get('result') ?? '').toUpperCase();
  const ts = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(fields.get('timestamp') ?? '');
  // The task writes the server's local time; the API runs on the same server.
  const at = ts ? new Date(+ts[1], +ts[2] - 1, +ts[3], +ts[4], +ts[5], +ts[6]) : null;
  const copyRaw = (fields.get('copy') ?? '').toUpperCase().replace(/\s+/g, '_');
  const state: CopyState = (['OK', 'FAILED', 'NOT_SET', 'NOT_TRIED'] as const).find((s) => s === copyRaw) ?? 'UNKNOWN';
  return {
    result: result === 'OK' ? 'OK' : result === 'FAIL' ? 'FAIL' : null,
    at: at && !Number.isNaN(at.getTime()) ? at : null,
    file: dash(fields.get('file')),
    detail: dash(fields.get('detail')),
    copy: { state, to: dash(fields.get('copy to')), note: dash(fields.get('copy note')) },
  };
}

/** The last run's status, or null when the task has not written one (yet) in this backups folder. */
export async function readNightlyBackupRun(dir: string = backupFolder()): Promise<NightlyBackupRun | null> {
  try {
    return parseBackupStatus(await fs.readFile(win32.join(dir, STATUS_FILE_NAME), 'utf8'));
  } catch {
    return null;
  }
}

export async function readCopyFolderSetting(): Promise<CopyFolderSetting> {
  const row = await prisma.systemConfig.findUnique({ where: { configKey: BACKUP_COPY_CONFIG_KEY } });
  const value = (row?.configValue ?? {}) as { folder?: unknown; setAt?: unknown };
  const folder = typeof value.folder === 'string' && value.folder.trim() ? value.folder.trim() : null;
  const setAt = typeof value.setAt === 'string' ? new Date(value.setAt) : row?.updatedAt ?? null;
  return { folder, setAt: setAt && !Number.isNaN(setAt.getTime()) ? setAt : null };
}

const hoursBetween = (from: Date, to: Date) => Math.floor((to.getTime() - from.getTime()) / 3_600_000);

/** The one warning to show, or null. Pure. */
export function nightlyBackupWarning(run: NightlyBackupRun | null, setting: CopyFolderSetting, now: Date = new Date()): NightlyBackupWarning | null {
  const staleMs = NIGHTLY_BACKUP_STALE_HOURS * 3_600_000;
  if (run?.result === 'FAIL') return { kind: 'BACKUP_FAILED' };
  // A failure to copy to a folder set AFTER that run was a failure to copy somewhere else: not shown.
  const runAfterSetting = !!(run?.at && setting.setAt && run.at.getTime() >= setting.setAt.getTime());
  if (setting.folder && run?.copy.state === 'FAILED' && runAfterSetting) return { kind: 'COPY_FAILED' };
  if (run?.at && now.getTime() - run.at.getTime() > staleMs) return { kind: 'BACKUP_STALE', hours: hoursBetween(run.at, now) };
  if (setting.folder && setting.setAt && now.getTime() - setting.setAt.getTime() > staleMs) {
    const copiedSinceSet = run?.copy.state === 'OK' && runAfterSetting;
    if (!copiedSinceSet) return { kind: 'COPY_MISSING', hours: hoursBetween(setting.setAt, now) };
  }
  return null;
}

/** Everything the page and the dashboard banner show, as JSON. */
export async function nightlyBackupView(now: Date = new Date()) {
  const dir = backupFolder();
  const [run, setting] = await Promise.all([readNightlyBackupRun(dir), readCopyFolderSetting()]);
  return {
    backupFolder: dir,
    copyFolder: setting.folder,
    copyFolderSetAt: setting.setAt?.toISOString() ?? null,
    lastRun: run && {
      result: run.result,
      at: run.at?.toISOString() ?? null,
      file: run.file,
      detail: run.detail,
      copy: run.copy,
    },
    warning: nightlyBackupWarning(run, setting, now),
  };
}

/** Response schema of `nightlyBackupView` (Fastify drops every field a schema does not name). */
export const nightlyBackupViewSchema = {
  type: 'object',
  properties: {
    backupFolder: { type: 'string' },
    copyFolder: { type: 'string', nullable: true },
    copyFolderSetAt: { type: 'string', nullable: true },
    lastRun: {
      type: 'object',
      nullable: true,
      properties: {
        result: { type: 'string', nullable: true },
        at: { type: 'string', nullable: true },
        file: { type: 'string', nullable: true },
        detail: { type: 'string', nullable: true },
        copy: {
          type: 'object',
          properties: {
            state: { type: 'string', enum: ['OK', 'FAILED', 'NOT_SET', 'NOT_TRIED', 'UNKNOWN'] },
            to: { type: 'string', nullable: true },
            note: { type: 'string', nullable: true },
          },
        },
      },
    },
    warning: {
      type: 'object',
      nullable: true,
      properties: {
        kind: { type: 'string', enum: ['BACKUP_FAILED', 'COPY_FAILED', 'BACKUP_STALE', 'COPY_MISSING'] },
        hours: { type: 'integer' },
      },
    },
  },
} as const;
