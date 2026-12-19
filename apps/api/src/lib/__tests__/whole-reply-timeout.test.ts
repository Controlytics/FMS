/**
 * WAPT-41 + WAPT-42 (2026-12-19, DECISIONS #102): one time limit for the WHOLE outbound reply, body included, and
 * capped reply reading. Real sockets: a local server that answers the headers and then stalls its body, one that never
 * answers, and ordinary ones. `hardenedFetch` and the instrument fetch refuse loopback, so their checks use this PC's
 * LAN address (skipped without one, like the equipment-group e2e tests).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import { fetchWithWholeReplyTimeout } from '../whole-reply-timeout.js';
import { readCappedBody, readCappedJson, REPLY_MAX_BYTES } from '../read-capped.js';
import { hardenedFetch } from '../ssrf.js';
import { fetchReadingObject } from '../../modules/equipment-groups/instrument-fetch.js';

const lanIp = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

let server: http.Server;
let local = '';
let lan = '';
const open = new Set<http.ServerResponse>();

beforeAll(async () => {
  server = http.createServer((req, res) => {
    open.add(res);
    res.on('close', () => open.delete(res));
    switch (req.url) {
      case '/ok': res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"a":1}'); return;
      case '/empty204': res.writeHead(204); res.end(); return;
      case '/big': res.writeHead(200, { 'content-type': 'application/json' }); res.end(`{"x":"${'y'.repeat(REPLY_MAX_BYTES)}"}`); return;
      case '/notjson': res.writeHead(200); res.end('<html>502</html>'); return;
      // the WAPT-41 case: the status line and a first piece at once, then nothing more
      case '/stall-body': res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"status":"queued"'); return;
      case '/never': return; // no headers at all
      default: res.writeHead(404); res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, lanIp ?? '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  // A server bound to the LAN address is reached by global fetch on that address too.
  local = `http://${lanIp ?? '127.0.0.1'}:${port}`;
  lan = lanIp ? `http://${lanIp}:${port}` : '';
});
afterAll(async () => {
  for (const res of open) res.destroy();
  await new Promise<void>((r) => server.close(() => r()));
});

const viaFetch = (path: string, ms: number) => fetchWithWholeReplyTimeout((signal) => fetch(`${local}${path}`, { signal }), ms);
async function elapsed<T>(work: () => Promise<T>): Promise<{ ms: number; value?: T; error?: any }> {
  const t = performance.now();
  try { const value = await work(); return { ms: performance.now() - t, value }; } catch (error) { return { ms: performance.now() - t, error }; }
}

describe('fetchWithWholeReplyTimeout (WAPT-41/42)', () => {
  it('a body that stalls after the headers fails at the limit, it no longer waits for ever', async () => {
    const r = await elapsed(async () => (await viaFetch('/stall-body', 400)).text());
    expect(r.error?.name).toBe('TimeoutError');
    expect(r.error?.message).toBe('The operation was aborted due to timeout');
    expect(r.ms).toBeGreaterThanOrEqual(380);
    expect(r.ms).toBeLessThan(3_000);
  });

  it('no headers at all fails at the limit too', async () => {
    const r = await elapsed(() => viaFetch('/never', 400));
    expect(r.error?.name).toBe('TimeoutError');
    expect(r.ms).toBeLessThan(3_000);
  });

  it('a normal reply is whole, keeps status and headers, and is not cut afterwards', async () => {
    const res = await viaFetch('/ok', 400);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(await res.json()).toEqual({ a: 1 });
    await new Promise((r) => setTimeout(r, 600)); // past the limit: nothing fires on a finished reply
    const missing = await viaFetch('/nothing-here', 400);
    expect(missing.status).toBe(404);
    expect(missing.ok).toBe(false);
    expect(await missing.text()).toBe('');
  });

  it('a transport that ignores the abort and answers after the limit still fails at once (never a hung body)', async () => {
    let cancelled = false;
    const late = () => new Promise<Response>((resolve) => setTimeout(() => resolve(new Response(new ReadableStream<Uint8Array>({
      pull(c) { c.enqueue(new TextEncoder().encode('{"late":true}')); c.close(); },
      cancel() { cancelled = true; },
    }))), 300));
    const r = await elapsed(async () => (await fetchWithWholeReplyTimeout(() => late(), 100)).text());
    expect(r.error?.name).toBe('TimeoutError');
    expect(r.ms).toBeLessThan(2_000);
    expect(cancelled).toBe(true);
  }, 5_000);

  it('a reply with no body is returned as it is', async () => {
    const res = await viaFetch('/empty204', 400);
    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
  });
});

describe('capped reply reading (WAPT-41/42)', () => {
  it('readCappedJson parses a small reply, refuses a reply over the cap, and keeps JSON.parse\'s own error', async () => {
    expect(await readCappedJson(await viaFetch('/ok', 2_000))).toEqual({ a: 1 });
    await expect(readCappedJson(await viaFetch('/big', 2_000))).rejects.toThrow(`The reply was longer than ${REPLY_MAX_BYTES} bytes`);
    await expect(readCappedJson(await viaFetch('/notjson', 2_000))).rejects.toThrow(SyntaxError);
  });

  it('readCappedBody: a body cut by the limit throws, or with keepPartialOnError returns what arrived', async () => {
    await expect(readCappedBody(await viaFetch('/stall-body', 400), 1024)).rejects.toMatchObject({ name: 'TimeoutError' });
    const partial = await readCappedBody(await viaFetch('/stall-body', 400), 1024, { keepPartialOnError: true });
    expect(partial).toEqual({ text: '{"status":"queued"', truncated: true, interrupted: true });
    expect(await readCappedBody(await viaFetch('/ok', 2_000), 1024, { keepPartialOnError: true })).toEqual({ text: '{"a":1}', truncated: false });
  });
});

describe.skipIf(!lanIp)('through the real guard on this PC\'s LAN address', () => {
  it('hardenedFetch (e-mail token, SMS gateway): the limit now covers the body', async () => {
    const res = await hardenedFetch(`${lan}/stall-body`, {}, 500);
    expect(res.status).toBe(200); // the headers came in time
    const r = await elapsed(() => res.text());
    expect(r.error?.name).toBe('TimeoutError');
    expect(r.ms).toBeLessThan(3_000);
    expect(await (await hardenedFetch(`${lan}/ok`, {}, 500)).json()).toEqual({ a: 1 });
  });

  it('the instrument fetch (its own timer) gives up on a stalled body as "Timed out"', async () => {
    const r = await elapsed(() => fetchReadingObject(`${lan}/stall-body`));
    expect(r.value).toEqual({ ok: false, error: 'Timed out' });
    expect(r.ms).toBeLessThan(8_000);
  }, 15_000);
});
