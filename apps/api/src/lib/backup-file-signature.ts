/**
 * The FMS signature on a backup FILE (2026-12-17, restoring large backups from the app).
 *
 * A pg_dump archive (`.dump`) or plain pg_dump script (`.sql`) carries no server signature of its own, so until now
 * only the Super Admin could restore one (a backup holds every user, password hash and role: restoring a forged one is
 * an account takeover). Every backup FILE the FMS makes now ends with one trailer line:
 *
 *     \n-- FMS-BACKUP-SIGNATURE v1 {"sha256":"…","signedAt":"…","hmac":"…"}\n
 *
 *  - `sha256` covers every byte BEFORE the trailer (the archive exactly as pg_dump wrote it);
 *  - `hmac` = HMAC-SHA256 with the server's audit-chain key (`AUDIT_CHAIN_KEY`) over `fms-backup-file-v1|sha256|signedAt`
 *    (a different message shape from the JSON / BAK metadata signature, so neither can stand in for the other).
 *
 * The trailer is harmless to the tools that read the file: pg_restore reads a custom archive through its table of
 * contents and ignores bytes after the last block (checked with `pg_restore --list` and a full read, 2026-12-17), and
 * in a plain script it is an SQL comment after "-- PostgreSQL database dump complete".
 *
 * Who relies on it: an ADMIN may restore only a file signed with THIS server's key (or another FMS server's that shares
 * it); any other file stays Super Admin only. A file from another FMS system is "signed" here only when both servers
 * carry the same AUDIT_CHAIN_KEY, which its audit trail needs anyway.
 *
 * Pure (node:crypto + node:fs): the restore helper (scripts/restore-database-helper.mjs) imports it without a database.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, open, stat } from 'node:fs/promises';

export const FILE_SIGNATURE_PREFIX = '-- FMS-BACKUP-SIGNATURE v1 ';
/** The whole trailer is far below this; a longer tail is never parsed. */
const MAX_TRAILER_BYTES = 1024;
const MESSAGE_PREFIX = 'fms-backup-file-v1';

export interface FileSignature {
  sha256: string;
  signedAt: string;
  hmac: string;
}

export type FileSignatureState =
  /** Signed with this server's key; the content is exactly what was signed. */
  | 'signed'
  /** No trailer (or no key on this server, so nothing can be checked). */
  | 'unsigned'
  /** A trailer that does not check out: content changed after signing, or another key. */
  | 'invalid';

export interface FileSignatureCheck {
  state: FileSignatureState;
  /** Why it is not 'signed' (shown to the person restoring; never a secret). */
  reason?: string;
  signedAt?: string;
  /** Bytes before the trailer (the whole file when there is none). */
  contentLength: number;
  /** sha256 of those bytes, when they were read. */
  contentSha256?: string;
}

function macOf(sha256: string, signedAt: string, key: string): string {
  return createHmac('sha256', key).update(`${MESSAGE_PREFIX}|${sha256}|${signedAt}`).digest('hex');
}

function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === 32 && x.length === y.length && timingSafeEqual(x, y);
}

/** The trailer line to append (starts with a newline: an archive or script need not end with one). */
export function trailerFor(sig: FileSignature): Buffer {
  return Buffer.from(`\n${FILE_SIGNATURE_PREFIX}${JSON.stringify(sig)}\n`, 'utf8');
}

/**
 * The trailer at the very END of `tail` (the last bytes of a file whose length is `fileLength`), or null. Anything
 * after the trailer, or a malformed one, means "no signature": a file must END with exactly one trailer.
 */
export function parseTrailer(tail: Buffer, fileLength: number): { sig: FileSignature; contentLength: number } | null {
  const marker = Buffer.from(`\n${FILE_SIGNATURE_PREFIX}`, 'utf8');
  const at = tail.lastIndexOf(marker);
  if (at < 0) return null;
  const line = tail.subarray(at + marker.length);
  if (line.length < 2 || line[line.length - 1] !== 0x0a) return null;
  const json = line.subarray(0, line.length - 1).toString('utf8');
  if (json.includes('\n')) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const { sha256, signedAt, hmac } = parsed as Record<string, unknown>;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (typeof hmac !== 'string' || !/^[0-9a-f]{64}$/.test(hmac)) return null;
  if (typeof signedAt !== 'string' || Number.isNaN(Date.parse(signedAt))) return null;
  return { sig: { sha256, signedAt, hmac }, contentLength: fileLength - (tail.length - at) };
}

async function readTail(path: string, size: number): Promise<Buffer> {
  const n = Math.min(size, MAX_TRAILER_BYTES);
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    await fh.read(buf, 0, n, size - n);
    return buf;
  } finally {
    await fh.close();
  }
}

/** sha256 of the first `length` bytes of a file, streamed (a GB file is never held in memory). */
export function sha256OfFile(path: string, length?: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    if (length === 0) return resolve(hash.digest('hex'));
    const s = createReadStream(path, { highWaterMark: 1024 * 1024, ...(length != null ? { start: 0, end: length - 1 } : {}) });
    s.on('data', (chunk) => hash.update(chunk));
    s.on('error', reject);
    s.on('end', () => resolve(hash.digest('hex')));
  });
}

/** Read the trailer of a file without hashing it (cheap). */
export async function readFileSignature(path: string): Promise<{ sig: FileSignature; contentLength: number } | null> {
  const { size } = await stat(path);
  if (size === 0) return null;
  return parseTrailer(await readTail(path, size), size);
}

/**
 * Sign a backup file in place (append the trailer). Returns null when this server has no audit-chain key (the file
 * stays unsigned: Super Admin only). Refuses a file that already ends with a trailer: signing twice would sign the
 * first trailer as content.
 */
export async function signBackupFile(path: string, key: string | null, now: Date = new Date()): Promise<FileSignature | null> {
  if (!key) return null;
  if (await readFileSignature(path)) throw new Error('The backup file is already signed.');
  const sha256 = await sha256OfFile(path);
  const signedAt = now.toISOString();
  const sig: FileSignature = { sha256, signedAt, hmac: macOf(sha256, signedAt, key) };
  await appendFile(path, trailerFor(sig));
  return sig;
}

/** Check a trailer against content whose sha256 is already known. */
export function checkSignature(
  found: { sig: FileSignature; contentLength: number } | null,
  contentSha256: string | undefined,
  key: string | null,
  fileLength: number,
): FileSignatureCheck {
  if (!found) return { state: 'unsigned', reason: 'The file carries no FMS signature.', contentLength: fileLength, contentSha256 };
  const base = { contentLength: found.contentLength, contentSha256, signedAt: found.sig.signedAt };
  if (!key) return { ...base, state: 'unsigned', reason: 'This server has no audit-chain key, so no signature can be checked.' };
  if (contentSha256 !== found.sig.sha256) {
    return { ...base, state: 'invalid', reason: 'The file was changed after it was signed.' };
  }
  if (!sameHex(macOf(found.sig.sha256, found.sig.signedAt, key), found.sig.hmac)) {
    return { ...base, state: 'invalid', reason: 'The file was not signed by this server (or by a server with the same key).' };
  }
  return { ...base, state: 'signed' };
}

/**
 * Check a backup file's signature: reads the trailer, hashes the bytes before it (streamed) and checks the HMAC with
 * `key`. Never throws on a bad signature; it says why.
 */
export async function checkBackupFileSignature(path: string, key: string | null): Promise<FileSignatureCheck> {
  const { size } = await stat(path);
  const found = size === 0 ? null : parseTrailer(await readTail(path, size), size);
  const contentSha256 = await sha256OfFile(path, found ? found.contentLength : size);
  return checkSignature(found, contentSha256, key, size);
}

/** The same check for a file already in memory (the in-app restore of a small DUMP). */
export function checkBackupBufferSignature(buf: Buffer, key: string | null): FileSignatureCheck {
  const found = parseTrailer(buf.subarray(Math.max(0, buf.length - MAX_TRAILER_BYTES)), buf.length);
  const content = found ? buf.subarray(0, found.contentLength) : buf;
  return checkSignature(found, createHash('sha256').update(content).digest('hex'), key, buf.length);
}
