/**
 * INJ-05 (security audit 2026-12-10): the instrument URL test (open to the roles
 * that edit equipment groups, Supervisor / Manager / Shift Officer among them)
 * refused `http://127.0.0.1:…` but fetched the same address written as an
 * IPv4-mapped IPv6 literal, `[::ffff:127.0.0.1]` or `[::ffff:7f00:1]`. A canary
 * listening on 127.0.0.1 received both requests. Replayed here: the canary must
 * receive nothing, and each spelling must answer "Destination address not allowed".
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { buildSliceApp, SliceOwner, runTag, type Caller } from '../../assets/__tests__/slice-support.js';

const own = new SliceOwner(runTag('INJ05'));
let app: FastifyInstance;
let sa: { call: Caller };
let canary: http.Server;
let port = 0;
const hits: string[] = [];

beforeAll(async () => {
  app = await buildSliceApp();
  sa = await own.user(app, 'sa', 'SUPER_ADMIN');
  canary = http.createServer((req, res) => {
    hits.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ reading: { leaked: true } }));
  });
  await new Promise<void>((r) => canary.listen(0, '127.0.0.1', () => { port = (canary.address() as AddressInfo).port; r(); }));
}, 60_000);

afterAll(async () => {
  canary?.closeAllConnections();
  await new Promise<void>((r) => (canary ? canary.close(() => r()) : r()));
  await own.cleanup();
  await app?.close();
}, 60_000);

describe('INJ-05: every spelling of loopback is refused by the instrument URL test', () => {
  it('plain, IPv4-mapped (dotted and hex) and IPv4-compatible loopback: refused, and the canary is never reached', async () => {
    const urls = [
      `http://127.0.0.1:${port}/plain`,
      `http://[::ffff:127.0.0.1]:${port}/mapped-dotted`,
      `http://[::ffff:7f00:1]:${port}/mapped-hex`,
      `http://[0:0:0:0:0:ffff:7f00:1]:${port}/mapped-long`,
      `http://[::127.0.0.1]:${port}/compatible`,
      `http://[::ffff:a9fe:a9fe]:${port}/metadata-mapped`,
    ];
    for (const url of urls) {
      const res = await sa.call('POST', '/api/equipment-groups/test-url', { body: { url, keys: [] } });
      expect(res.status, url).toBe(200);
      expect(res.body, url).toEqual({ ok: false, error: 'Destination address not allowed' });
    }
    expect(hits).toEqual([]);
  });
});
