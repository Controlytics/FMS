/**
 * Large backups (over 100 MB) through the SAME "Restore from Backup" section (operator 2026-12-17, DECISIONS #91).
 *
 * The in-app restore reads a whole upload into memory, so it stops at 100 MB. A larger file is a pg_dump backup (the
 * in-app DUMP download, or the nightly backup's .sql) and is restored by the server tool (scripts/restore-database.ps1)
 * that already restores any size. This module is the app's half before that tool runs:
 *
 *  1. UPLOAD in pieces of 16 MB, written straight to disk at their place (never held whole in memory), resumable: a
 *     piece that did not arrive is sent again. One large upload at a time on the server.
 *  2. CHECK, in the background, once every piece is in: it is a pg_dump file and complete (pg_restore reads a custom
 *     archive to the end; a plain script must end with "dump complete"), it holds the FMS tables, it carries no psql
 *     command outside its data (WAPT-28), whose server signed it (lib/backup-file-signature.ts: an Admin may restore
 *     only a file signed with this server's key), and whether its audit trail is part of this server's (a file from
 *     another system never links: "Restore anyway" is offered up front).
 *
 * Nothing here changes the database. Uploads live in <BACKUP_DIR>\large-uploads (the backups folder, locked to the
 * administrators by Setup) and are removed after 24 h unless a restore uses them.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from '../../lib/errors.js';
import { getAuditChainKey } from '../../lib/hash-chain.js';
import { checkBackupFileSignature, readFileSignature, type FileSignatureState } from '../../lib/backup-file-signature.js';
import { getModuleLogger } from '../../lib/logger.js';
import { checkWholeChain } from '../../lib/whole-chain-check.js';
import { prisma } from '../../lib/prisma.js';
import { parsePgRestoreList, resolvePgBinary } from './pg-tools.js';
import type { RequestContext } from '../../types/context.js';

const log = getModuleLogger('backup');

/** A file above this goes the large way (same number as the in-app upload limit, BACKUP_MAX_FILE_SIZE). */
export const LARGE_BACKUP_THRESHOLD = 100 * 1024 * 1024;
export const LARGE_BACKUP_CHUNK_BYTES = 16 * 1024 * 1024;
// Test seam (like __setAuditChainKeyForTest): the tests use small pieces instead of 16 MB ones.
let chunkBytes = LARGE_BACKUP_CHUNK_BYTES;
export function __setLargeBackupSizesForTest(sizes: { chunkBytes?: number } | null): void {
  chunkBytes = sizes?.chunkBytes ?? LARGE_BACKUP_CHUNK_BYTES;
}
/** Room kept free on the drive besides the file itself. */
const FREE_SPACE_MARGIN = 2 * 1024 * 1024 * 1024;
/** An upload nobody restored is removed after this. */
export const LARGE_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
/** The tables every FMS database backup carries data for (the server tool checks the same three). */
const REQUIRED_TABLES = ['public.audit_trail', 'public._prisma_migrations', 'public.users'];

/** The backups folder: BACKUP_DIR from digilog.env on an installed server; a temp folder on a development PC. */
export function backupDataDir(): string {
  return process.env.BACKUP_DIR?.trim() || join(tmpdir(), 'digilog-backups');
}
export const largeUploadsDir = (): string => join(backupDataDir(), 'large-uploads');

export type LargeUploadState = 'uploading' | 'checking' | 'checked' | 'refused';

export interface LargeBackupCheck {
  format: 'dump' | 'sql';
  sizeBytes: number;
  /** sha256 of the bytes before the signature trailer (the whole file when unsigned). */
  contentSha256: string | null;
  signature: { state: FileSignatureState; reason?: string; signedAt?: string };
  createdAt: string | null;
  pgDumpVersion: string | null;
  tableCount: number | null;
  /** true = its audit trail is part of this server's; false = it is not (needs "Restore anyway"); null = no audit rows. */
  sameHistory: boolean | null;
  historyNote: string;
  auditTip: { position: string; id: string } | null;
  /** Why it cannot be restored (empty = restorable). */
  problems: string[];
}

export interface LargeUpload {
  id: string;
  fileName: string;
  size: number;
  chunkSize: number;
  chunkCount: number;
  received: number[];
  createdAt: string;
  createdBy: string;
  createdByRole: string;
  /** The last time a piece arrived or the check moved on. */
  updatedAt?: string;
  state: LargeUploadState;
  checkStartedAt?: string;
  /** What the background check is doing now (shown on the page). */
  checkStep?: string;
  checkedAt?: string;
  check?: LargeBackupCheck;
  /** Set when the check could not run at all (an error, not a refusal). */
  error?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const dataPath = (id: string) => join(largeUploadsDir(), `${id}.part`);
const metaPath = (id: string) => join(largeUploadsDir(), `${id}.json`);
/** The current chain, verified while the application still ran (the restore tool reads it: -FromApp). */
export const preChainPath = (id: string) => join(largeUploadsDir(), `${id}.prechain.json`);
export const largeUploadDataPath = dataPath;

// One writer at a time per upload: pieces may arrive together, and each updates the same record.
const locks = new Map<string, Promise<unknown>>();
async function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  locks.set(id, run);
  try { return await run; } finally { if (locks.get(id) === run) locks.delete(id); }
}

async function saveMeta(m: LargeUpload): Promise<void> {
  m.updatedAt = new Date().toISOString();
  const tmp = `${metaPath(m.id)}.tmp`;
  await writeFile(tmp, JSON.stringify(m), 'utf8');
  await rename(tmp, metaPath(m.id));
}

export async function readLargeUpload(id: string): Promise<LargeUpload | null> {
  if (!UUID_RE.test(id)) return null;
  try { return JSON.parse(await readFile(metaPath(id), 'utf8')) as LargeUpload; } catch { return null; }
}

async function loadOwned(id: string, ctx: RequestContext): Promise<LargeUpload> {
  const m = await readLargeUpload(id);
  if (!m) throw new AppError(404, 'UPLOAD_NOT_FOUND', 'This upload no longer exists. Select the file again.');
  // Only the person who started it may add to it, look at it or restore it.
  if (m.createdBy !== ctx.userId) throw new AppError(404, 'UPLOAD_NOT_FOUND', 'This upload no longer exists. Select the file again.');
  return m;
}

/** Public view of an upload (what the page shows). */
export function uploadView(m: LargeUpload) {
  return {
    id: m.id, fileName: m.fileName, size: m.size, chunkSize: m.chunkSize, chunkCount: m.chunkCount,
    // Every missing piece (a few thousand numbers at most): the page resumes from it.
    receivedCount: m.received.length, missing: missingChunks(m), state: m.state,
    check: m.check ?? null, error: m.error ?? null, checkedAt: m.checkedAt ?? null, checkStep: m.checkStep ?? null,
  };
}

function missingChunks(m: LargeUpload): number[] {
  const have = new Set(m.received);
  const out: number[] = [];
  for (let i = 0; i < m.chunkCount; i++) if (!have.has(i)) out.push(i);
  return out;
}

/** The uploads a waiting restore request names: never removed under it. */
async function uploadsInRequests(): Promise<Set<string>> {
  const ids = new Set<string>();
  const dir = join(backupDataDir(), 'restore-requests');
  let names: string[] = [];
  try { names = await readdir(dir); } catch { return ids; }
  for (const n of names.filter((x) => x.endsWith('.json') || x.endsWith('.taken'))) {
    try { ids.add(String(JSON.parse(await readFile(join(dir, n), 'utf8')).uploadId)); } catch { /* unreadable: the tool refuses it */ }
  }
  return ids;
}

/**
 * Removes uploads older than the TTL that no restore request names (and their half-written files). Run by the nightly
 * clean-up job (photo_orphan_sweep) and whenever a new large upload starts. Never throws.
 */
export async function sweepLargeUploads(now = Date.now()): Promise<number> {
  let removed = 0;
  let names: string[] = [];
  try { names = await readdir(largeUploadsDir()); } catch { return 0; }
  const keep = await uploadsInRequests();
  for (const n of names.filter((x) => x.endsWith('.json'))) {
    const id = n.slice(0, -5);
    if (keep.has(id)) continue;
    const m = await readLargeUpload(id);
    // The last thing that happened to it: an upload checked an hour ago is not removed because it began yesterday.
    const at = m ? Math.max(Date.parse(m.createdAt), Date.parse(m.checkedAt ?? '') || 0) : 0;
    if (m && now - at < LARGE_UPLOAD_TTL_MS) continue;
    await rm(dataPath(id), { force: true }).catch(() => {});
    await rm(preChainPath(id), { force: true }).catch(() => {});
    await rm(metaPath(id), { force: true }).catch(() => {});
    removed++;
  }
  return removed;
}

/** Another person's upload blocks a new one only while it is really under way (sending or being checked, lately). */
const ACTIVE_UPLOAD_MS = 30 * 60 * 1000;

/**
 * Start a large upload. The caller's own earlier uploads are replaced. Another person's upload blocks a new one only
 * while it is sending or being checked and was active in the last 30 minutes: an upload left lying (checked, refused
 * or abandoned) never blocks anyone; the nightly clean-up removes it after 24 h. Free space is checked either way.
 */
export async function startLargeUpload(input: { fileName: string; size: number }, ctx: RequestContext): Promise<LargeUpload> {
  // Any size: the page sends a file over 100 MB this way, and a pg_dump script of any size (the in-app restore of
  // up to 100 MB reads the app's own formats, never a nightly pg_dump .sql).
  if (!Number.isSafeInteger(input.size) || input.size < 1) {
    throw new AppError(400, 'EMPTY_FILE', 'The file is empty.');
  }
  await mkdir(largeUploadsDir(), { recursive: true });
  await sweepLargeUploads();
  for (const n of (await readdir(largeUploadsDir())).filter((x) => x.endsWith('.json'))) {
    const other = await readLargeUpload(n.slice(0, -5));
    if (!other) continue;
    if (other.createdBy !== ctx.userId) {
      const lately = Date.now() - Date.parse(other.updatedAt ?? other.createdAt) < ACTIVE_UPLOAD_MS;
      if ((other.state === 'uploading' || other.state === 'checking') && lately) {
        throw new AppError(409, 'LARGE_UPLOAD_IN_PROGRESS',
          `${other.createdBy} is uploading a large backup (${other.fileName}). One upload at a time: try again later.`);
      }
      continue;
    }
    await rm(dataPath(other.id), { force: true });
    await rm(preChainPath(other.id), { force: true });
    await rm(metaPath(other.id), { force: true });
  }
  const fs = await statfs(largeUploadsDir());
  const free = Number(fs.bavail) * Number(fs.bsize);
  if (free < input.size + FREE_SPACE_MARGIN) {
    throw new AppError(507, 'INSUFFICIENT_STORAGE',
      `Not enough free space for this file on the server: ${gb(free)} free, ${gb(input.size + FREE_SPACE_MARGIN)} needed.`);
  }
  const m: LargeUpload = {
    id: randomUUID(),
    fileName: String(input.fileName ?? '').slice(0, 200),
    size: input.size,
    chunkSize: chunkBytes,
    chunkCount: Math.ceil(input.size / chunkBytes),
    received: [],
    createdAt: new Date().toISOString(),
    createdBy: ctx.userId,
    createdByRole: ctx.userRole,
    state: 'uploading',
  };
  const fh = await open(dataPath(m.id), 'w');
  await fh.close();
  await saveMeta(m);
  log.info({ uploadId: m.id, size: m.size, user: ctx.userId }, 'Large backup upload started');
  return m;
}

function gb(n: number): string {
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** Write one piece at its place. A piece already received is accepted again (a retry after a lost answer). */
export async function writeLargeUploadChunk(
  id: string, index: number, body: Buffer, sha256: string | undefined, ctx: RequestContext,
): Promise<LargeUpload> {
  return withLock(id, async () => {
    const m = await loadOwned(id, ctx);
    if (m.state !== 'uploading') throw new AppError(409, 'UPLOAD_COMPLETE', 'This upload is already complete.');
    if (!Number.isInteger(index) || index < 0 || index >= m.chunkCount) {
      throw new AppError(400, 'BAD_CHUNK', `Piece ${index} does not exist (the file has ${m.chunkCount}).`);
    }
    const expected = index < m.chunkCount - 1 ? m.chunkSize : m.size - index * m.chunkSize;
    if (body.length !== expected) {
      throw new AppError(400, 'BAD_CHUNK', `Piece ${index} must be ${expected} bytes, ${body.length} arrived.`);
    }
    if (!sha256 || createHash('sha256').update(body).digest('hex') !== sha256.toLowerCase()) {
      throw new AppError(400, 'CHUNK_CHECKSUM_MISMATCH', `Piece ${index} arrived damaged. It is sent again.`);
    }
    const fh = await open(dataPath(id), 'r+');
    try { await fh.write(body, 0, body.length, index * m.chunkSize); } finally { await fh.close(); }
    if (!m.received.includes(index)) m.received.push(index);
    await saveMeta(m);
    return m;
  });
}

export async function getLargeUpload(id: string, ctx: RequestContext): Promise<LargeUpload> {
  return loadOwned(id, ctx);
}

export async function cancelLargeUpload(id: string, ctx: RequestContext): Promise<void> {
  await withLock(id, async () => {
    const m = await loadOwned(id, ctx);
    if (m.state === 'checking') throw new AppError(409, 'UPLOAD_CHECKING', 'The file is being checked; cancel it when the check ends.');
    await rm(dataPath(id), { force: true });
    await rm(preChainPath(id), { force: true });
    await rm(metaPath(id), { force: true });
  });
}

/** Every piece is in: start the check in the background and answer at once (the page polls). */
export async function completeLargeUpload(id: string, ctx: RequestContext): Promise<LargeUpload> {
  const m = await withLock(id, async () => {
    const cur = await loadOwned(id, ctx);
    if (cur.state !== 'uploading') return cur;
    const missing = missingChunks(cur);
    if (missing.length) {
      throw new AppError(409, 'UPLOAD_INCOMPLETE', `${missing.length} piece(s) have not arrived yet.`, { missing: missing.slice(0, 50) });
    }
    const { size } = await stat(dataPath(id));
    if (size !== cur.size) throw new AppError(409, 'UPLOAD_INCOMPLETE', `The file on the server is ${size} bytes, ${cur.size} expected.`);
    cur.state = 'checking';
    cur.checkStartedAt = new Date().toISOString();
    await saveMeta(cur);
    return cur;
  });
  if (m.state === 'checking' && !m.check) {
    void runCheckInBackground(id);
  }
  return m;
}

async function setStep(id: string, step: string): Promise<void> {
  await withLock(id, async () => {
    const m = await readLargeUpload(id);
    if (m) { m.checkStep = step; await saveMeta(m); }
  });
}

async function runCheckInBackground(id: string): Promise<void> {
  const started = Date.now();
  let check: LargeBackupCheck | undefined;
  let error: string | undefined;
  try {
    await setStep(id, 'Checking the file');
    check = await checkLargeBackupFile(dataPath(id));
    if (check.problems.length === 0) {
      // The CURRENT chain, while the application still runs: the restore compares the restored chain with it, and
      // would otherwise walk it with the application stopped (about 20 min per year of data). DECISIONS #91.
      await setStep(id, "Checking this server's audit trail");
      const pre = await checkWholeChain();
      await writeFile(preChainPath(id), JSON.stringify({ ok: true, checkedAt: new Date().toISOString(), ...pre }), 'utf8');
    }
  } catch (err) {
    error = 'The file could not be checked. The details are in the server log.';
    log.error({ err, uploadId: id }, 'Large backup check failed');
  }
  await withLock(id, async () => {
    const m = await readLargeUpload(id);
    if (!m) return;
    m.check = check;
    m.error = error;
    m.state = check && check.problems.length === 0 ? 'checked' : 'refused';
    m.checkedAt = new Date().toISOString();
    await saveMeta(m);
  });
  log.info({ uploadId: id, seconds: Math.round((Date.now() - started) / 1000), problems: check?.problems }, 'Large backup checked');
}

// ---------------------------------------------------------------------------------------------- the check itself

type Tip = { position: bigint; id: string; checksum: string };

/** One COPY row of audit_trail (text format: tab separated, \N = NULL); keeps the highest chain position. */
function trackTip(cols: string[], line: string, tip: Tip | null): Tip | null {
  const v = line.split('\t');
  const p = v[cols.indexOf('chain_position')];
  if (p == null || p === '\\N') return tip;
  const pos = BigInt(p);
  if (tip && pos <= tip.position) return tip;
  return { position: pos, id: v[cols.indexOf('id')], checksum: v[cols.indexOf('checksum')] };
}

const COPY_RE = /^COPY ([^ (]+) \((.*)\) FROM stdin;$/;

/** Read a plain pg_dump script once: header, end marker, data tables, psql commands, the audit tip. */
async function walkPlainScript(path: string, contentLength: number) {
  const seen = {
    header: false, complete: false, version: null as string | null, createdAt: null as string | null,
    copyTargets: new Set<string>(), commands: [] as string[], tip: null as Tip | null,
  };
  if (contentLength === 0) return seen;
  const rl = createInterface({ input: createReadStream(path, { start: 0, end: contentLength - 1, highWaterMark: 1024 * 1024 }), crlfDelay: Infinity });
  let n = 0;
  let copy: { table: string; cols: string[] } | null = null;
  let restricted = 0;
  for await (const raw of rl) {
    n++;
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (copy) {
      if (line === '\\.') { copy = null; continue; }
      if (copy.table === 'public.audit_trail') seen.tip = trackTip(copy.cols, line, seen.tip);
      continue;
    }
    if (n <= 5 && line === '-- PostgreSQL database dump') seen.header = true;
    if (line === '-- PostgreSQL database dump complete') seen.complete = true;
    const ver = /^-- Dumped from database version (\S+)/.exec(line);
    if (ver) seen.version = ver[1];
    const c = COPY_RE.exec(line);
    if (c) {
      seen.copyTargets.add(c[1]);
      copy = { table: c[1], cols: c[2].split(',').map((s) => s.trim().replace(/^"|"$/g, '')) };
      continue;
    }
    if (line.startsWith('\\')) {
      // PostgreSQL 18 writes exactly one \restrict <key> before the SQL and the matching \unrestrict at the end. Any
      // other psql command could run a program on the server (\!) when the file is loaded (WAPT-28).
      const r = /^\\(restrict|unrestrict) \S+$/.exec(line);
      if (r && restricted < 2) { restricted++; continue; }
      if (seen.commands.length < 5) seen.commands.push(`line ${n}: ${line.slice(0, 40)}`);
    }
  }
  return seen;
}

/** Run pg_restore and hand each line of its output to `onLine`; resolves with its exit code. */
async function pgRestoreLines(args: string[], onLine?: (line: string) => void): Promise<{ code: number; stderr: string }> {
  const bin = await resolvePgBinary('pg_restore');
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { if (stderr.length < 16_384) stderr += String(d); });
    child.on('error', (err) => reject(new AppError(503, 'PG_TOOL_NOT_FOUND', `pg_restore could not be started: ${err.message}`)));
    if (onLine) {
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
      rl.on('line', (l) => onLine(l.endsWith('\r') ? l.slice(0, -1) : l));
    } else {
      child.stdout.resume();
    }
    child.on('close', (code) => resolve({ code: code ?? -1, stderr }));
  });
}

async function readCustomArchive(path: string) {
  const listing: string[] = [];
  const list = await pgRestoreLines(['--list', path], (l) => listing.push(l));
  if (list.code !== 0) return { ok: false as const, problem: 'pg_restore cannot read this file as a pg_dump archive.' };
  const summary = parsePgRestoreList(listing.join('\n'));
  const dataTables = new Set<string>();
  for (const l of listing) {
    const m = /^\d+; \d+ \d+ TABLE DATA (\S+) (\S+) /.exec(l);
    if (m) dataTables.add(`${m[1]}.${m[2]}`);
  }
  // A truncated or damaged archive is refused here, before anything stops (the server tool reads it the same way).
  const full = await pgRestoreLines(['-f', process.platform === 'win32' ? 'NUL' : '/dev/null', path]);
  if (full.code !== 0) return { ok: false as const, problem: 'The archive is damaged or incomplete: pg_restore could not read it to the end.' };
  let cols: string[] | null = null;
  let tip: Tip | null = null;
  await pgRestoreLines(['--data-only', '--table=audit_trail', '-f', '-', path], (l) => {
    if (cols) {
      if (l === '\\.') { cols = null; return; }
      tip = trackTip(cols, l, tip);
      return;
    }
    const c = COPY_RE.exec(l);
    if (c && /(^|\.)audit_trail$/.test(c[1])) cols = c[2].split(',').map((s) => s.trim().replace(/^"|"$/g, ''));
  });
  return { ok: true as const, summary, dataTables, tip: tip as Tip | null };
}

async function historyOf(tip: Tip | null): Promise<{ sameHistory: boolean | null; note: string }> {
  if (!tip) return { sameHistory: null, note: 'The backup holds no audit records.' };
  const rows = await prisma.$queryRawUnsafe<{ checksum: string }[]>(
    'SELECT checksum FROM audit_trail WHERE id = $1::uuid AND chain_position = $2', tip.id, tip.position);
  if (rows[0]?.checksum === tip.checksum) {
    return { sameHistory: true, note: "The backup's audit trail is part of this server's." };
  }
  return {
    sameHistory: false,
    note: "The backup's audit trail is not part of this server's: it comes from another system, or this server's trail "
      + 'changed since. Its records will not link to the ones written here, so restoring it needs "Restore anyway".',
  };
}

/** Check a large backup file. Throws only when it cannot run (a refusal is a problem in the result). */
export async function checkLargeBackupFile(path: string): Promise<LargeBackupCheck> {
  const { size } = await stat(path);
  const head = Buffer.alloc(64);
  const fh = await open(path, 'r');
  try { await fh.read(head, 0, 64, 0); } finally { await fh.close(); }
  const problems: string[] = [];
  const sig = await checkBackupFileSignature(path, getAuditChainKey());
  const contentLength = sig.contentLength;
  const base = {
    sizeBytes: size, contentSha256: sig.contentSha256 ?? null,
    signature: { state: sig.state, ...(sig.reason ? { reason: sig.reason } : {}), ...(sig.signedAt ? { signedAt: sig.signedAt } : {}) },
  };

  if (head.subarray(0, 5).toString('latin1') === 'PGDMP') {
    const a = await readCustomArchive(path);
    if (!a.ok) {
      return { format: 'dump', ...base, createdAt: null, pgDumpVersion: null, tableCount: null, sameHistory: null, historyNote: '', auditTip: null, problems: [a.problem] };
    }
    for (const t of REQUIRED_TABLES) if (!a.dataTables.has(t)) problems.push(`The backup has no data for ${t}: it is not a full FMS database backup.`);
    const h = await historyOf(a.tip);
    return {
      format: 'dump', ...base, createdAt: a.summary.createdAt, pgDumpVersion: a.summary.pgDumpVersion, tableCount: a.summary.tableCount,
      sameHistory: h.sameHistory, historyNote: h.note, auditTip: a.tip ? { position: a.tip.position.toString(), id: a.tip.id } : null, problems,
    };
  }

  const text = head.toString('utf8');
  if (!text.startsWith('--')) {
    return {
      format: 'sql', ...base, createdAt: null, pgDumpVersion: null, tableCount: null, sameHistory: null, historyNote: '', auditTip: null,
      problems: ['Files over 100 MB must be a DUMP backup (the DUMP download of the Backup page, or the nightly backup).'],
    };
  }
  const s = await walkPlainScript(path, contentLength);
  if (!s.header) problems.push('Files over 100 MB must be a DUMP backup (the DUMP download of the Backup page, or the nightly backup).');
  else {
    if (!s.complete) problems.push('The backup is incomplete: it does not end with "PostgreSQL database dump complete" (the file was cut short).');
    for (const t of REQUIRED_TABLES) if (!s.copyTargets.has(t)) problems.push(`The backup has no data for ${t}: it is not a full FMS database backup.`);
    if (s.commands.length) problems.push(`The backup contains psql commands that a database backup never has (${s.commands.join('; ')}).`);
  }
  const h = problems.length ? { sameHistory: null, note: '' } : await historyOf(s.tip);
  return {
    format: 'sql', ...base, createdAt: null, pgDumpVersion: s.version, tableCount: s.copyTargets.size,
    sameHistory: h.sameHistory, historyNote: h.note, auditTip: s.tip ? { position: s.tip.position.toString(), id: s.tip.id } : null, problems,
  };
}

/** For the restore: the upload, checked and restorable, of this user. */
export async function checkedUploadFor(id: string, ctx: RequestContext): Promise<LargeUpload & { check: LargeBackupCheck }> {
  const m = await loadOwned(id, ctx);
  if (m.state === 'uploading') throw new AppError(409, 'UPLOAD_INCOMPLETE', 'The file has not finished uploading.');
  if (m.state === 'checking') throw new AppError(409, 'UPLOAD_CHECKING', 'The file is still being checked.');
  if (!m.check || m.state === 'refused') {
    throw new AppError(409, 'BACKUP_NOT_RESTORABLE', m.error ?? m.check?.problems.join(' ') ?? 'This file cannot be restored.');
  }
  // The file must still be the one that was checked.
  const sig = await readFileSignature(dataPath(id)).catch(() => null);
  const { size } = await stat(dataPath(id));
  if (size !== m.check.sizeBytes || (m.check.signature.state === 'signed' && !sig)) {
    throw new AppError(409, 'UPLOAD_CHANGED', 'The uploaded file changed after it was checked. Select it again.');
  }
  return m as LargeUpload & { check: LargeBackupCheck };
}
