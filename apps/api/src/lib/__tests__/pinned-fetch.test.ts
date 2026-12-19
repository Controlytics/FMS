/**
 * SEC-14 (security audit 2026-12-10; operator 2026-12-14 "Fix, no new package"): hardenedFetch and the instrument
 * fetch connect to the address the SSRF guard CHECKED, never to a second resolution of the name.
 *
 * Real sockets on this machine's LAN address (the guard refuses loopback). Only the guard's resolver
 * (`node:dns/promises`) is replaced, answering for `*.pin.invalid` names that real DNS can never resolve (`.invalid`
 * is reserved). A request that reaches the server therefore went to the checked address. On the code before SEC-14
 * the "reaches" tests fail: the global fetch resolved the name again itself (ENOTFOUND).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: dns.lookup, default: { lookup: dns.lookup } }));

import { hardenedFetch } from '../ssrf.js';
import { fetchReadingObject } from '../../modules/equipment-groups/instrument-fetch.js';

const lanIp = Object.values(os.networkInterfaces()).flat()
  .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

type Hit = { path: string; method: string; host: string; contentType: string; body: string };
const hits: Hit[] = [];
let server: http.Server;
let base = '';
let port = 0;

function hitsOn(p: string) { return hits.filter((h) => h.path === p).length; }

/** Each name answers the LAN address to the guard's first question and loopback to every later one: a rebinding DNS. */
function rebindingAnswers() {
  dns.lookup.mockReset();
  dns.lookup.mockImplementation(async (host: string) => {
    if (host.startsWith('loop.')) return [{ address: '127.0.0.1', family: 4 }];
    const first = dns.lookup.mock.calls.filter((c) => c[0] === host).length === 1;
    return first ? [{ address: lanIp, family: 4 }] : [{ address: '127.0.0.1', family: 4 }];
  });
}

describe.skipIf(!lanIp)('SEC-14: the connection goes to the checked address', () => {
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const p = (req.url ?? '').split('?')[0];
        hits.push({ path: p, method: req.method ?? '', host: String(req.headers.host ?? ''), contentType: String(req.headers['content-type'] ?? ''), body: Buffer.concat(chunks).toString('utf8') });
        if (p === '/hello') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('pong'); return; }
        if (p === '/form') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ got: Buffer.concat(chunks).toString('utf8') })); return; }
        if (p === '/gzip') { res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' }); res.end(zlib.gzipSync(JSON.stringify({ zipped: true }))); return; }
        if (p === '/redirect') { res.writeHead(302, { location: '/hello' }); res.end(); return; }
        if (p === '/reading') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ reading: { 'ch1_pressure(bar)': 2.4 } })); return; }
        if (p === '/hang') return; // never answers
        res.writeHead(404); res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '0.0.0.0', () => r()));
    port = (server.address() as AddressInfo).port;
    base = `pin.invalid:${port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => { rebindingAnswers(); hits.length = 0; });

  it('hardenedFetch reaches the server at the checked address, asks DNS once, and keeps the typed name as Host', async () => {
    const res = await hardenedFetch(`http://gw.${base}/hello?x=1`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('pong');
    expect(hits).toEqual([expect.objectContaining({ path: '/hello', method: 'GET', host: `gw.${base}` })]);
    // One answer, the checked one: the later "127.0.0.1" answer was never asked for.
    expect(dns.lookup).toHaveBeenCalledTimes(1);
  });

  it('a name whose check fails never connects', async () => {
    await expect(hardenedFetch(`http://loop.${base}/hello`)).rejects.toThrow('Blocked outbound request: Destination address not allowed');
    expect(hits).toHaveLength(0);
  });

  it('sends the method, headers and body as fetch would (an OAuth token form)', async () => {
    const res = await hardenedFetch(`http://oauth.${base}/form`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials&scope=a~b',
    });
    expect(await res.json()).toEqual({ got: 'grant_type=client_credentials&scope=a~b' });
    expect(hits[0]).toMatchObject({ method: 'POST', contentType: 'application/x-www-form-urlencoded' });
  });

  it('a URLSearchParams body gets its content type, like fetch', async () => {
    await hardenedFetch(`http://sms.${base}/form`, { method: 'POST', body: new URLSearchParams({ to: '+91 98', msg: 'a&b' }) });
    expect(hits[0].contentType).toBe('application/x-www-form-urlencoded;charset=UTF-8');
    expect(hits[0].body).toBe('to=%2B91+98&msg=a%26b');
  });

  it('decodes a gzip reply', async () => {
    const res = await hardenedFetch(`http://gz.${base}/gzip`);
    expect(await res.json()).toEqual({ zipped: true });
  });

  it('refuses a redirect, and its target is never asked', async () => {
    const err = await hardenedFetch(`http://rd.${base}/redirect`).catch((e) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect(err.message).toBe('fetch failed');
    expect(hitsOn('/hello')).toBe(0);
  });

  // 2026-12-19 (WAPT-41, DECISIONS #102): the limit covers the whole reply and fails as a TimeoutError (was a bare
  // AbortError; nothing reads the name, the callers log it or turn it into their own sentence).
  it('times out with a TimeoutError', async () => {
    const t = performance.now();
    const err = await hardenedFetch(`http://slow.${base}/hang`, {}, 300).catch((e) => e);
    expect(err?.name).toBe('TimeoutError');
    expect(performance.now() - t).toBeLessThan(3_000);
  });

  it('a refused connection says only "fetch failed" (no address or port in the message)', async () => {
    const closed = http.createServer();
    await new Promise<void>((r) => closed.listen(0, '0.0.0.0', () => r()));
    const deadPort = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    const err = await hardenedFetch(`http://dead.pin.invalid:${deadPort}/x`).catch((e) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect(err.message).toBe('fetch failed');
    expect(err.cause?.code).toBe('ECONNREFUSED');
  });

  it('the instrument reading fetch goes to the checked address too', async () => {
    const r = await fetchReadingObject(`http://inst.${base}/reading`);
    expect(r).toMatchObject({ ok: true, reading: { 'ch1_pressure(bar)': 2.4 } });
    expect(dns.lookup).toHaveBeenCalledTimes(1);
  });

  describe('https', () => {
    let tlsServer: https.Server | null = null;
    let tlsPort = 0;
    let dir = '';
    const serverNames: string[] = [];

    beforeAll(async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec14-'));
      try {
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=other.example',
          '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
      } catch { return; } // no openssl: the https case is skipped below
      tlsServer = https.createServer({
        key: fs.readFileSync(path.join(dir, 'k.pem')),
        cert: fs.readFileSync(path.join(dir, 'c.pem')),
        SNICallback: (name, cb) => { serverNames.push(name); cb(null, undefined as never); },
      }, (_req, res) => { res.end('secret'); });
      await new Promise<void>((r) => tlsServer!.listen(0, '0.0.0.0', () => r()));
      tlsPort = (tlsServer.address() as AddressInfo).port;
    });

    afterAll(async () => {
      if (tlsServer) await new Promise<void>((r) => tlsServer!.close(() => r()));
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('sends the typed name as the TLS server name and still verifies the certificate', async (ctx) => {
      if (!tlsServer) ctx.skip();
      const err = await hardenedFetch(`https://tls.pin.invalid:${tlsPort}/`).catch((e) => e);
      expect(err).toBeInstanceOf(TypeError);
      expect(err.message).toBe('fetch failed');
      // A self-signed certificate for another name: refused, never read.
      expect(String(err.cause?.code)).toMatch(/SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|DEPTH_ZERO/);
      expect(serverNames).toEqual(['tls.pin.invalid']);
    });
  });
});
