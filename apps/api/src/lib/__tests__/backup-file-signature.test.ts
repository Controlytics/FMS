import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, appendFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  signBackupFile, checkBackupFileSignature, checkBackupBufferSignature, readFileSignature, FILE_SIGNATURE_PREFIX,
} from '../backup-file-signature.js';

const KEY = 'k'.repeat(64);
const OTHER = 'o'.repeat(64);
let dir: string;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'fms-sig-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function file(content: Buffer, name = 'b.dump'): Promise<string> {
  const p = join(dir, name);
  await writeFile(p, content);
  return p;
}

describe('backup file signature (2026-12-17)', () => {
  it('a signed file checks out; the content before the trailer is exactly the original', async () => {
    const original = Buffer.concat([Buffer.from('PGDMP'), randomBytes(200_000)]);
    const p = await file(original);
    const sig = await signBackupFile(p, KEY, new Date('2026-12-17T10:00:00.000Z'));
    expect(sig).toMatchObject({ sha256: sha(original), signedAt: '2026-12-17T10:00:00.000Z' });
    const all = await readFile(p);
    expect(all.subarray(0, original.length).equals(original)).toBe(true);
    expect(all.subarray(original.length).toString('utf8')).toMatch(new RegExp(`^\\n${FILE_SIGNATURE_PREFIX}\\{.*\\}\\n$`));
    const check = await checkBackupFileSignature(p, KEY);
    expect(check).toMatchObject({ state: 'signed', contentLength: original.length, contentSha256: sha(original), signedAt: sig!.signedAt });
    expect(checkBackupBufferSignature(all, KEY)).toMatchObject({ state: 'signed', contentLength: original.length });
  });

  it('a plain script ending without a newline, or containing the marker text earlier, still signs and checks', async () => {
    const original = Buffer.from(`-- PostgreSQL database dump\nSELECT '\\n${FILE_SIGNATURE_PREFIX}{}';\n-- PostgreSQL database dump complete`);
    const p = await file(original, 'n.sql');
    await signBackupFile(p, KEY);
    expect(await checkBackupFileSignature(p, KEY)).toMatchObject({ state: 'signed', contentLength: original.length });
  });

  it('one changed byte, another key, or bytes after the trailer: not signed', async () => {
    const original = randomBytes(50_000);
    const p = await file(original);
    await signBackupFile(p, KEY);
    const signed = await readFile(p);

    const tampered = Buffer.from(signed); tampered[1000] ^= 0xff;
    const t = await file(tampered, 't.dump');
    expect(await checkBackupFileSignature(t, KEY)).toMatchObject({ state: 'invalid', reason: 'The file was changed after it was signed.' });

    expect(await checkBackupFileSignature(p, OTHER)).toMatchObject({ state: 'invalid', reason: expect.stringMatching(/not signed by this server/) });

    const j = await file(signed, 'j.dump');
    await appendFile(j, 'extra');
    expect(await checkBackupFileSignature(j, KEY)).toMatchObject({ state: 'unsigned', contentLength: signed.length + 5 });
  });

  it('a forged trailer (right sha256, made-up hmac) does not pass', async () => {
    const original = randomBytes(1000);
    const p = await file(original);
    await appendFile(p, `\n${FILE_SIGNATURE_PREFIX}${JSON.stringify({ sha256: sha(original), signedAt: new Date().toISOString(), hmac: 'a'.repeat(64) })}\n`);
    expect(await checkBackupFileSignature(p, KEY)).toMatchObject({ state: 'invalid' });
  });

  it('no key on this server: nothing is signed or checked (the file stays as it was)', async () => {
    const original = randomBytes(1000);
    const p = await file(original);
    expect(await signBackupFile(p, null)).toBeNull();
    expect((await stat(p)).size).toBe(original.length);
    expect(await checkBackupFileSignature(p, null)).toMatchObject({ state: 'unsigned' });
    await signBackupFile(p, KEY);
    expect(await checkBackupFileSignature(p, null)).toMatchObject({ state: 'unsigned', reason: expect.stringMatching(/no audit-chain key/) });
  });

  it('an unsigned file reads as unsigned; a file is never signed twice', async () => {
    const p = await file(Buffer.from('-- PostgreSQL database dump\n'));
    expect(await readFileSignature(p)).toBeNull();
    expect(await checkBackupFileSignature(p, KEY)).toMatchObject({ state: 'unsigned', reason: 'The file carries no FMS signature.' });
    await signBackupFile(p, KEY);
    await expect(signBackupFile(p, KEY)).rejects.toThrow('already signed');
  });

  it('an empty file is unsigned', async () => {
    const p = await file(Buffer.alloc(0));
    expect(await checkBackupFileSignature(p, KEY)).toMatchObject({ state: 'unsigned', contentLength: 0 });
  });
});
