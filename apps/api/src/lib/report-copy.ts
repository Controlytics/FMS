import { createHash } from 'node:crypto';
import { mkdir, stat, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyRequest } from 'fastify';
import { AppError } from './errors.js';
import { uploadFormLimitError } from './upload-limits.js';
import { getLogger } from './logger.js';
import { auditLog } from './audit.js';

/**
 * A server copy of every report a user downloads (operator 2026-12-08).
 *
 * Reports are built in the BROWSER (jsPDF / exceljs), so the server never has the
 * file: the browser sends the very bytes it saved, right after saving them, and
 * this writes them under REPORT_COPY_DIR (D:\FMS-reports on an install), in ONE
 * FOLDER PER REPORT TYPE ("a deviation report must not be stored in the lifecycle
 * folder"). Copies are never deleted by FMS (operator: "store all copies").
 *
 * What it does NOT do:
 *  - take a file nobody exported: every copy is tied to the export the user just
 *    signed (the REPORT_GENERATED audit row, `POST /api/audit/report-copy`) or to
 *    an approved report review they may read (`POST /api/report-reviews/:id/copy`);
 *  - take a name from the client: folder and file name are built here from the
 *    audit row / review, the user and the time;
 *  - create the top folder: install / upgrade create D:\FMS-reports and lock it to
 *    SYSTEM + Administrators (scripts/data-folders.ps1). A folder made here would
 *    inherit the drive root's permissions (every Windows user may read), so a
 *    missing top folder is refused and logged instead. Report-type folders made
 *    INSIDE it inherit its lock.
 *
 * If a copy cannot be saved the user still has the file (operator: "allow with a
 * warning"): the browser shows "Server copy not saved" and the reason is logged
 * here at error level (logs/app/error).
 */

const log = getLogger('report-copy', 'services');

/** Bigger than any report the export limit allows (configurable, default 5,000 rows). */
export const REPORT_COPY_MAX_BYTES = 100 * 1024 * 1024;

/** One ticket may carry several files (the PM Schedule's Excel: one file per year). */
export const REPORT_COPY_MAX_PARTS = 20;

export type ReportCopyFormat = 'PDF' | 'Excel';

const EXTENSION: Record<ReportCopyFormat, string> = { PDF: 'pdf', Excel: 'xlsx' };

/** REPORT_COPY_DIR, or null when this server has no report-copy folder configured. */
export function reportCopyRoot(): string | null {
  const dir = process.env.REPORT_COPY_DIR?.trim();
  return dir ? dir : null;
}

/** What the bytes ARE: a PDF starts "%PDF-", an .xlsx is a zip ("PK\x03\x04"). */
export function detectReportFormat(bytes: Buffer): ReportCopyFormat | null {
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'PDF';
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return 'Excel';
  return null;
}

/** Characters Windows refuses in a folder name (control characters are refused too). */
const WINDOWS_NAME_FORBIDDEN = '<>:"/\\|?*';

/** A report type's folder: its own name, minus the characters Windows refuses in one. */
export function reportTypeFolder(reportType: string): string {
  const name = Array.from(reportType, (ch) => (ch.charCodeAt(0) < 0x20 || WINDOWS_NAME_FORBIDDEN.includes(ch) ? '-' : ch))
    .join('').replace(/[. ]+$/, '').trim();
  return name || 'Other reports';
}

/** A piece of a file name: letters, digits, dot, dash, underscore. */
function namePart(text: string, max = 60): string {
  const s = text.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, max);
  return s || 'x';
}

/** The server's LOCAL time, as people read it in the folder: 2026-12-08_14-30-05. */
function localStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/** The file name of a copy. `key` makes it unique (and so write-once) per export. */
export function reportCopyFileName(o: { reportType: string; label?: string; format: ReportCopyFormat; username: string; at: Date; key: string; part?: number }): string {
  const partSuffix = o.part && o.part > 1 ? `_part${o.part}` : '';
  return `${localStamp(o.at)}_${namePart(o.label ?? o.reportType)}_${namePart(o.username, 40)}_${namePart(o.key, 8)}${partSuffix}.${EXTENSION[o.format]}`;
}

/**
 * What the report-copy drive keeps free (INJ-02, security audit 2026-12-10):
 * copies are never deleted, so a copy that would leave less than this is refused
 * (logged at error level; the user keeps the file and sees "Server copy not saved").
 * Whatever else shares the drive (the backups did, 2026-12-08..14) always has room.
 */
export const REPORT_COPY_MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024;

export interface ReportCopyUpload {
  /** The text fields sent BEFORE the file (multipart parses only those). */
  fields: Record<string, string>;
  /**
   * Read the file's bytes, refused past REPORT_COPY_MAX_BYTES. Call it only once
   * the request is known to be allowed: until then nothing is held in memory.
   */
  readBytes(): Promise<Buffer>;
}

/**
 * Open the multipart upload and hand `handle` the fields sent before the file.
 * The file is read only when `handle` calls `readBytes()`; if `handle` refuses
 * (throws) or returns without reading it, the rest of the upload is drained and
 * dropped, never buffered (INJ-02: the whole upload, up to 100 MB, used to be
 * read into memory before the export ticket was looked at, so a fake ticket cost
 * the server the whole file).
 */
export async function withReportCopyUpload<T>(
  req: FastifyRequest,
  handle: (upload: ReportCopyUpload) => Promise<T>,
): Promise<T> {
  let data;
  try {
    data = await req.file({ limits: { fileSize: REPORT_COPY_MAX_BYTES } });
  } catch (err: any) {
    if (err?.code === 'FST_REQ_FILE_TOO_LARGE') throw new AppError(413, 'FILE_TOO_LARGE', 'The report is larger than the server keeps a copy of (100 MB).');
    throw uploadFormLimitError(err) ?? new AppError(400, 'INVALID_REQUEST', 'Send the report as multipart/form-data with the file.');
  }
  if (!data) throw new AppError(400, 'INVALID_REQUEST', 'No file was sent.');
  const file = data.file;
  const fields: Record<string, string> = {};
  for (const [name, field] of Object.entries(data.fields ?? {})) {
    const f = Array.isArray(field) ? field[0] : field;
    if (f && (f as { type?: string }).type === 'field') fields[name] = String((f as { value?: unknown }).value ?? '');
  }
  let read = false;
  const upload: ReportCopyUpload = {
    fields,
    async readBytes() {
      read = true;
      const chunks: Buffer[] = [];
      for await (const chunk of file) chunks.push(chunk);
      // @fastify/multipart TRUNCATES at the limit instead of throwing (uploads/routes.ts).
      if ((file as { truncated?: boolean }).truncated) {
        throw new AppError(413, 'FILE_TOO_LARGE', 'The report is larger than the server keeps a copy of (100 MB).');
      }
      return Buffer.concat(chunks);
    },
  };
  try {
    return await handle(upload);
  } finally {
    if (!read) {
      // Let the request finish without keeping a byte of it. An aborted upload
      // ends the stream with an error, which has nowhere useful to go.
      file.on('error', () => { /* the client went away; nothing was kept */ });
      file.resume();
    }
  }
}

export interface SavedReportCopy {
  /** Relative to REPORT_COPY_DIR: "<Report type>\<file name>". */
  file: string;
  sha256: string;
  bytes: number;
}

/** Which copy: the same values give the same folder and file name. */
export interface ReportCopyTarget {
  /** The report type = the FOLDER the copy goes in. */
  reportType: string;
  /** The name part of the file (default: the report type), e.g. a review's title. */
  label?: string;
  format: ReportCopyFormat;
  username: string;
  at: Date;
  key: string;
  part?: number;
}

/** Free bytes on the drive of `folder`; null when it cannot be measured. */
async function freeBytes(folder: string): Promise<number | null> {
  try {
    const s = await statfs(folder);
    const free = Number(s.bavail) * Number(s.bsize);
    return Number.isFinite(free) ? free : null;
  } catch {
    return null;
  }
}

/**
 * Everything that can refuse a copy WITHOUT its bytes: the folder is configured
 * and exists, this copy is not there yet (write-once), and the drive keeps
 * REPORT_COPY_MIN_FREE_BYTES once `incomingBytes` are written. Called before the
 * file is read (incomingBytes 0) and again by saveReportCopy with the real size.
 * 409 REPORT_COPY_EXISTS; 503 for the folder and the free space, each logged at
 * error level with the reason (the path stays in the log, never in the answer).
 */
export async function checkReportCopyTarget(o: ReportCopyTarget, incomingBytes = 0): Promise<{ root: string; folder: string; name: string; full: string }> {
  const root = reportCopyRoot();
  if (!root) {
    log.error({ reportType: o.reportType, user: o.username }, 'Report copy not saved: REPORT_COPY_DIR is not set in the server configuration');
    throw new AppError(503, 'REPORT_COPY_NOT_CONFIGURED', 'This server has no folder for report copies (REPORT_COPY_DIR).');
  }
  const rootIsFolder = await stat(root).then((s) => s.isDirectory(), () => false);
  if (!rootIsFolder) {
    log.error({ folder: root, reportType: o.reportType, user: o.username }, 'Report copy not saved: the report-copy folder does not exist (it is created and locked by Setup)');
    // The path stays in the server log; the user is told what to do, not where it is.
    throw new AppError(503, 'REPORT_COPY_FOLDER_MISSING', 'The server\'s report-copy folder does not exist. Tell your administrator.');
  }
  const folder = reportTypeFolder(o.reportType);
  const name = reportCopyFileName(o);
  const full = join(root, folder, name);
  if (await stat(full).then(() => true, () => false)) {
    throw new AppError(409, 'REPORT_COPY_EXISTS', 'The server already holds the copy of this download.');
  }
  const free = await freeBytes(root);
  if (free === null) {
    // Not measurable: the copy is still attempted (a full drive then fails the
    // write itself, reported as REPORT_COPY_FAILED).
    log.warn({ folder: root }, 'Free space of the report-copy drive could not be measured');
  } else if (free - incomingBytes < REPORT_COPY_MIN_FREE_BYTES) {
    log.error(
      { folder: root, freeBytes: free, incomingBytes, minFreeBytes: REPORT_COPY_MIN_FREE_BYTES, reportType: o.reportType, user: o.username },
      'Report copy not saved: the report-copy drive is nearly full (the free space is kept for the backups)',
    );
    throw new AppError(503, 'REPORT_COPY_DISK_LOW', 'The server\'s report-copy drive is nearly full. Tell your administrator.');
  }
  return { root, folder, name, full };
}

/**
 * Write one copy. 409 REPORT_COPY_EXISTS when this export's copy is already there
 * (write-once: `wx`); 503 when the folder is not configured, missing, not
 * writable or its drive nearly full — each logged at error level with the reason.
 */
export async function saveReportCopy(o: ReportCopyTarget & { bytes: Buffer }): Promise<SavedReportCopy> {
  const { root, folder, name, full } = await checkReportCopyTarget(o, o.bytes.length);
  const sha256 = createHash('sha256').update(o.bytes).digest('hex');
  try {
    await mkdir(join(root, folder), { recursive: true });
    await writeFile(full, o.bytes, { flag: 'wx' });
  } catch (err: any) {
    if (err?.code === 'EEXIST') throw new AppError(409, 'REPORT_COPY_EXISTS', 'The server already holds the copy of this download.');
    log.error({ err, file: full, reportType: o.reportType, user: o.username }, 'Report copy not saved: the file could not be written');
    throw new AppError(503, 'REPORT_COPY_FAILED', 'The server could not save its copy of the report.');
  }
  log.info({ file: full, sha256, bytes: o.bytes.length, reportType: o.reportType, format: o.format, user: o.username }, 'Report copy saved');
  return { file: `${folder}\\${name}`, sha256, bytes: o.bytes.length };
}

/**
 * The audit row of a saved copy (AZ-06, security audit 2026-12-10): who sent it, for which export (its
 * REPORT_GENERATED row) or report review, the file, its size and the SHA-256 of the bytes kept. The copy is what
 * the BROWSER sent (reports are built there); this row is what lets anyone check later that the file on the server
 * is still those bytes. Written after the file (a row must never name a file that was not written); if it cannot
 * be written the file stays, its SHA-256 is in the services log, and the caller is told 503 REPORT_COPY_NOT_RECORDED.
 */
export async function auditReportCopy(
  req: FastifyRequest,
  o: { reportType: string; targetId: string; saved: SavedReportCopy; format: ReportCopyFormat; details?: Record<string, unknown> },
): Promise<void> {
  try {
    await auditLog({
      userId: req.user.username, userRole: req.user.role,
      action: 'REPORT_COPY_SAVED',
      targetType: o.reportType,
      targetId: o.targetId,
      afterValue: { file: o.saved.file, sha256: o.saved.sha256, bytes: o.saved.bytes, format: o.format, ...(o.details ?? {}) },
      ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
    });
  } catch (err) {
    log.error({ err, file: o.saved.file, sha256: o.saved.sha256, targetId: o.targetId, user: req.user.username }, 'Report copy saved but its audit row was not written');
    throw new AppError(503, 'REPORT_COPY_NOT_RECORDED', 'The server saved its copy of the report but could not record it in the audit trail.');
  }
}
