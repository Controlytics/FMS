/**
 * G-05 (security audit 2026-12-10): under TLS 1.2 the API accepted CBC suites (some with a SHA-1 MAC) and suites
 * with no forward secrecy, because app.ts pinned the TLS versions but not the cipher list. A real HTTPS server is
 * started here with the exact options app.ts uses (lib/tls-policy.ts) and each kind of client tries to connect.
 * Certificates are made at test time with openssl (skipped when it is not on PATH).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import https from 'node:https';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import { TLS_SERVER_OPTIONS, TLS_CIPHERS } from '../tls-policy.js';

const hasOpenssl = spawnSync('openssl', ['version'], { windowsHide: true }).status === 0;

type Result = { ok: true; protocol: string | null; cipher: string } | { ok: false; error: string };

function connect(port: number, opts: tls.ConnectionOptions): Promise<Result> {
  return new Promise((done) => {
    const s = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false, servername: 'localhost', ...opts }, () => {
      const r: Result = { ok: true, protocol: s.getProtocol(), cipher: s.getCipher().name };
      s.end();
      done(r);
    });
    s.setTimeout(5000, () => { s.destroy(); done({ ok: false, error: 'timeout' }); });
    s.on('error', (e) => done({ ok: false, error: e.message }));
  });
}

function startServer(key: Buffer, cert: Buffer): Promise<https.Server> {
  return new Promise((ok) => {
    const server = https.createServer({ key, cert, ...TLS_SERVER_OPTIONS }, (_req, res) => res.end('ok'));
    server.listen(0, '127.0.0.1', () => ok(server));
  });
}

describe('G-05: the TLS policy is ECDHE + AEAD only', () => {
  it('the list holds only ECDHE + AEAD suites for TLS 1.2, plus the TLS 1.3 suites', () => {
    for (const c of TLS_CIPHERS.split(':')) {
      expect(c, c).toMatch(/^(TLS_(AES_(128|256)_GCM_SHA(256|384)|CHACHA20_POLY1305_SHA256)|ECDHE-(RSA|ECDSA)-(AES(128|256)-GCM-SHA(256|384)|CHACHA20-POLY1305))$/);
    }
    expect(TLS_SERVER_OPTIONS).toMatchObject({ minVersion: 'TLSv1.2', maxVersion: 'TLSv1.3', honorCipherOrder: true });
  });

  it('app.ts uses it for the API\'s HTTPS server', () => {
    const app = readFileSync(resolve(__dirname, '../../app.ts'), 'utf8');
    const block = app.slice(app.indexOf('const httpsOptions = '), app.indexOf(': null;'));
    expect(block).toContain('...TLS_SERVER_OPTIONS,');
    expect(block).not.toMatch(/minVersion|maxVersion|ciphers/); // one definition
  });
});

describe.skipIf(!hasOpenssl)('G-05: a real HTTPS server with the policy', () => {
  let dir: string;
  let rsa: https.Server;
  let ec: https.Server;
  const port = (s: https.Server) => (s.address() as AddressInfo).port;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fms-tls-'));
    const run = (args: string[]) => execFileSync('openssl', args, { cwd: dir, windowsHide: true, stdio: 'pipe' });
    run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'rsa.key', '-out', 'rsa.crt', '-days', '1', '-subj', '/CN=localhost']);
    run(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', 'ec.key', '-out', 'ec.crt', '-days', '1', '-subj', '/CN=localhost']);
    rsa = await startServer(readFileSync(join(dir, 'rsa.key')), readFileSync(join(dir, 'rsa.crt')));
    ec = await startServer(readFileSync(join(dir, 'ec.key')), readFileSync(join(dir, 'ec.crt')));
  }, 60_000);
  afterAll(async () => {
    await Promise.all([rsa, ec].filter(Boolean).map((s) => new Promise((ok) => s.close(ok))));
    rmSync(dir, { recursive: true, force: true });
  });

  it('a TLS 1.3 client gets TLS 1.3', async () => {
    const r = await connect(port(rsa), {});
    expect(r).toMatchObject({ ok: true, protocol: 'TLSv1.3' });
  });

  it.each(['ECDHE-RSA-AES128-GCM-SHA256', 'ECDHE-RSA-AES256-GCM-SHA384', 'ECDHE-RSA-CHACHA20-POLY1305'])(
    'TLS 1.2 + %s (RSA certificate) connects', async (cipher) => {
      expect(await connect(port(rsa), { maxVersion: 'TLSv1.2', ciphers: cipher })).toEqual({ ok: true, protocol: 'TLSv1.2', cipher });
    },
  );

  it.each([
    ['ECDHE-RSA-AES128-SHA256', 'CBC'],
    ['ECDHE-RSA-AES256-SHA384', 'CBC'],
    ['ECDHE-RSA-AES128-SHA', 'CBC with a SHA-1 MAC'],
    ['AES128-GCM-SHA256', 'no forward secrecy (static RSA key exchange)'],
    ['AES256-GCM-SHA384', 'no forward secrecy (static RSA key exchange)'],
    ['AES128-SHA', 'no forward secrecy, CBC, SHA-1'],
  ])('TLS 1.2 + %s (%s) is refused', async (cipher) => {
    const r = await connect(port(rsa), { maxVersion: 'TLSv1.2', ciphers: cipher });
    expect(r.ok, JSON.stringify(r)).toBe(false);
  });

  it('a client that offers a weak suite first still gets ECDHE + AEAD (the server picks)', async () => {
    const r = await connect(port(rsa), { maxVersion: 'TLSv1.2', ciphers: 'AES128-SHA:ECDHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-GCM-SHA384' });
    expect(r).toEqual({ ok: true, protocol: 'TLSv1.2', cipher: 'ECDHE-RSA-AES256-GCM-SHA384' });
  });

  it('TLS 1.1 is refused (F-05 floor)', async () => {
    const r = await connect(port(rsa), { minVersion: 'TLSv1.1', maxVersion: 'TLSv1.1', ciphers: 'DEFAULT:@SECLEVEL=0' });
    expect(r.ok).toBe(false);
  });

  it('an ECDSA certificate (a company certificate may be one) works with ECDHE-ECDSA + AEAD only', async () => {
    expect(await connect(port(ec), { maxVersion: 'TLSv1.2', ciphers: 'ECDHE-ECDSA-AES128-GCM-SHA256' }))
      .toEqual({ ok: true, protocol: 'TLSv1.2', cipher: 'ECDHE-ECDSA-AES128-GCM-SHA256' });
    expect(await connect(port(ec), {})).toMatchObject({ ok: true, protocol: 'TLSv1.3' });
    expect((await connect(port(ec), { maxVersion: 'TLSv1.2', ciphers: 'ECDHE-ECDSA-AES128-SHA256' })).ok).toBe(false);
  });
});
