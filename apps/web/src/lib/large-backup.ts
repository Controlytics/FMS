/**
 * Large backups (over 100 MB) through the same "Restore from Backup" section (operator 2026-12-17, DECISIONS #91).
 *
 * The page never holds the file: it sends it in 16 MB pieces (each with its sha256, which the server checks), and a
 * piece that fails is sent again. Selecting the same file again after a reload or a lost connection continues where it
 * stopped (the upload id is remembered for that file name + size + date). Then the server checks the file in the
 * background and the page polls. The restore itself runs on the server with the application stopped; the page that
 * started it waits on a public, id-keyed outcome (every session ends with the restore).
 *
 * API: apps/api/src/modules/backup/large-backup.routes.ts.
 */
import { apiUrl } from '@/lib/url-utils';

/** A file above this goes the large way (the in-app upload limit). */
export const LARGE_BACKUP_THRESHOLD = 100 * 1024 * 1024;

export interface LargeBackupCheck {
  format: 'dump' | 'sql';
  sizeBytes: number;
  contentSha256: string | null;
  signature: { state: 'signed' | 'unsigned' | 'invalid'; reason?: string; signedAt?: string };
  createdAt: string | null;
  pgDumpVersion: string | null;
  tableCount: number | null;
  sameHistory: boolean | null;
  historyNote: string;
  auditTip: { position: string; id: string } | null;
  problems: string[];
}

export interface LargeUploadView {
  id: string;
  fileName: string;
  size: number;
  chunkSize: number;
  chunkCount: number;
  receivedCount: number;
  missing: number[];
  state: 'uploading' | 'checking' | 'checked' | 'refused';
  check: LargeBackupCheck | null;
  error: string | null;
  checkedAt: string | null;
  /** What the server's check is doing now ("Checking the file", "Checking this server's audit trail"). */
  checkStep: string | null;
}

export type RestoreOutcomeState = 'queued' | 'running' | 'succeeded' | 'failed' | 'rolled-back';

export class LargeBackupError extends Error {
  constructor(message: string, public code?: string, public status?: number) { super(message); }
}

const RESUME_KEY = 'digilog.largeBackupUpload';

/**
 * A plain pg_dump script (the nightly backup's .sql) of ANY size goes the large way too: the in-app restore of up to
 * 100 MB reads the app's own formats, never a pg_dump script.
 */
export async function isPgDumpScript(file: File): Promise<boolean> {
  try {
    const head = new TextDecoder().decode(await readBlob(file.slice(0, 256)));
    return /^--\r?\n-- PostgreSQL database dump\r?\n/.test(head);
  } catch { return false; }
}

/** Whether `file` is restored the large way (DECISIONS #91). */
export async function goesTheLargeWay(file: File): Promise<boolean> {
  return file.size > LARGE_BACKUP_THRESHOLD || isPgDumpScript(file);
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = sessionStorage.getItem('access_token');
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra };
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(apiUrl(path), { ...init, headers: { ...authHeaders(), ...(init.headers as Record<string, string> ?? {}) } });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new LargeBackupError(body.message || `Request failed (HTTP ${res.status})`, body.error, res.status);
  return body as T;
}

function fileKey(f: File): string {
  return `${f.name}|${f.size}|${f.lastModified}`;
}

function remembered(f: File): string | null {
  try {
    const r = JSON.parse(localStorage.getItem(RESUME_KEY) ?? 'null');
    return r && r.key === fileKey(f) ? String(r.id) : null;
  } catch { return null; }
}
function remember(f: File, id: string | null): void {
  try {
    if (id) localStorage.setItem(RESUME_KEY, JSON.stringify({ key: fileKey(f), id }));
    else localStorage.removeItem(RESUME_KEY);
  } catch { /* storage refused: the upload simply starts over next time */ }
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A piece of the file as bytes (FileReader where Blob.arrayBuffer is missing: older WebViews, jsdom). */
function readBlob(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as ArrayBuffer);
    r.onerror = () => reject(r.error ?? new Error('The file could not be read.'));
    r.readAsArrayBuffer(blob);
  });
}

/** Send one piece, retrying a lost link / a server hiccup / a damaged piece up to 5 times. */
async function sendPiece(id: string, index: number, blob: Blob, signal?: AbortSignal): Promise<void> {
  const buf = await readBlob(blob);
  const sha = await sha256Hex(buf);
  for (let attempt = 1; ; attempt++) {
    if (signal?.aborted) throw new LargeBackupError('The upload was cancelled.', 'CANCELLED');
    try {
      await call(`/api/backup/large-uploads/${id}/chunks/${index}`, {
        method: 'PUT', body: buf, signal,
        headers: { 'Content-Type': 'application/octet-stream', 'x-chunk-sha256': sha },
      });
      return;
    } catch (err) {
      const e = err as LargeBackupError;
      if (signal?.aborted) throw new LargeBackupError('The upload was cancelled.', 'CANCELLED');
      const retryable = e.status == null || e.status >= 500 || e.status === 429 || e.code === 'CHUNK_CHECKSUM_MISMATCH';
      if (!retryable || attempt >= 5) throw e;
      await sleep(1000 * attempt);
    }
  }
}

/**
 * Upload `file` and wait for the server's check. `onProgress(sentBytes, totalBytes, phase)`.
 * Resolves with the checked upload (state 'checked' or 'refused').
 */
export async function uploadLargeBackup(
  file: File,
  onProgress: (sent: number, total: number, phase: 'uploading' | 'checking', step?: string | null) => void,
  signal?: AbortSignal,
): Promise<LargeUploadView> {
  let view: LargeUploadView | null = null;
  const prior = remembered(file);
  if (prior) {
    view = await call<LargeUploadView>(`/api/backup/large-uploads/${prior}`).catch(() => null);
  }
  if (!view) {
    view = await call<LargeUploadView>('/api/backup/large-uploads', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: file.name, size: file.size }),
    });
  }
  remember(file, view.id);
  const { id, chunkSize, chunkCount } = view;
  if (view.state === 'uploading') {
    const missing = new Set(view.missing);
    let sent = (chunkCount - missing.size) * chunkSize;
    onProgress(Math.min(sent, file.size), file.size, 'uploading');
    for (let i = 0; i < chunkCount; i++) {
      if (!missing.has(i)) continue;
      const start = i * chunkSize;
      const end = Math.min(file.size, start + chunkSize);
      await sendPiece(id, i, file.slice(start, end), signal);
      sent += end - start;
      onProgress(Math.min(sent, file.size), file.size, 'uploading');
    }
    view = await call<LargeUploadView>(`/api/backup/large-uploads/${id}/complete`, { method: 'POST' });
  }
  while (view.state === 'checking' || view.state === 'uploading') {
    onProgress(file.size, file.size, 'checking', view.checkStep);
    if (signal?.aborted) throw new LargeBackupError('The upload was cancelled.', 'CANCELLED');
    await sleep(3000);
    view = await call<LargeUploadView>(`/api/backup/large-uploads/${id}`);
  }
  return view;
}

export async function cancelLargeUpload(file: File, id: string): Promise<void> {
  remember(file, null);
  await call(`/api/backup/large-uploads/${id}`, { method: 'DELETE' }).catch(() => undefined);
}

/** Start the restore. `password` = the always-on signature (asked up front, like the in-app restore). */
export async function startLargeRestore(
  uploadId: string, reason: string, force: boolean, password?: string,
): Promise<{ restoreId: string; message: string }> {
  return call(`/api/backup/large-uploads/${uploadId}/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(password ? { 'x-reauth-password': password } : {}) },
    body: JSON.stringify({ reason, force }),
  });
}

/** Progress / result of a restore with its message (needs a session: after a rolled-back restore it is still valid). */
export async function getRestoreStatus(restoreId: string): Promise<{ state: RestoreOutcomeState; message?: string; refusal?: string } | null> {
  return call(`/api/backup/large-restores/${restoreId}`);
}

/** Forget the resume note of a file once it was restored. */
export function forgetLargeUpload(file: File): void { remember(file, null); }

/**
 * Wait for the restore to end. The API is DOWN meanwhile: a failed request is "not back yet", never an error.
 * Resolves with the final state.
 */
export async function waitForRestoreOutcome(
  restoreId: string, onTick: (state: RestoreOutcomeState | 'server-down', elapsedMs: number) => void, signal?: AbortSignal,
): Promise<RestoreOutcomeState> {
  const t0 = Date.now();
  for (;;) {
    if (signal?.aborted) throw new LargeBackupError('Stopped waiting.', 'CANCELLED');
    let state: RestoreOutcomeState | 'server-down' = 'server-down';
    try {
      const res = await fetch(apiUrl(`/api/backup/restore-outcome/${restoreId}`), { signal });
      if (res.ok) state = (await res.json()).state as RestoreOutcomeState;
    } catch { /* the application is stopped */ }
    onTick(state, Date.now() - t0);
    if (state === 'succeeded' || state === 'failed' || state === 'rolled-back') return state;
    await sleep(5000);
  }
}
