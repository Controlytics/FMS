/**
 * S9 (security audit, DECISIONS #75, 2026-12-14): a profile photo needs a sign-in.
 *
 * `/uploads/photos/` was in PUBLIC_GET_PATHS, so anyone with a photo's address fetched it with no
 * sign-in: the random file name was its only protection. Photos are shown only to signed-in users
 * (header + My Profile), which now load them with the token (web hooks/use-photo-src.ts).
 * `/uploads/branding/` stays public: the sign-in page shows the logo before anyone signs in.
 *
 * The uploads folder is served exactly as app.ts serves it (uploadsStaticOptions), from a temp folder.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import cors from '@fastify/cors';
import authPlugin from '../plugins/auth.js';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './test-helper.js';
import { uploadsStaticOptions } from '../lib/web-static-options.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from './support/owned-fixtures.js';

const SUF = runSuffix();
const OP = `s9_op_${SUF}`.toLowerCase();
const OP_PW = 'S9Operator@2026x';

let app: FastifyInstance;
let dir = '';
let token = '';
const userIds: string[] = [];
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PHOTO = '11111111-2222-3333-4444-555555555555-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png';

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fms-s9-'));
  mkdirSync(join(dir, 'photos'));
  mkdirSync(join(dir, 'branding'));
  writeFileSync(join(dir, 'photos', PHOTO), PNG);
  writeFileSync(join(dir, 'branding', 'logo.png'), PNG);
  app = await buildApp([{ prefix: '', plugin: async (inst) => { await inst.register(fastifyStatic, uploadsStaticOptions(dir)); } }]);
  userIds.push(await createUser(OP, 'OPERATOR', OP_PW)); // any signed-in role
  token = await login(app, OP, OP_PW);
});

afterAll(async () => {
  await cleanupAll([
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
    ['folder', async () => { if (dir) rmSync(dir, { recursive: true, force: true }); }],
  ]);
});

describe('S9: profile photos need a sign-in; the logo does not', () => {
  it('no token: 401, and the photo is not sent', async () => {
    for (const method of ['GET', 'HEAD'] as const) {
      const res = await app.inject({ method, url: `/uploads/photos/${PHOTO}` });
      expect(res.statusCode, `${method} ${res.body}`).toBe(401);
      expect(res.rawPayload.includes(PNG)).toBe(false);
    }
  });

  it('a wrong token: 401', async () => {
    const res = await app.inject({ url: `/uploads/photos/${PHOTO}`, headers: { authorization: 'Bearer not-a-token' } });
    expect(res.statusCode).toBe(401);
  });

  it('an encoded path (/%75ploads/...) is judged as /uploads/... (AZ-03): 401 without a token', async () => {
    const res = await app.inject({ url: `/%75ploads/photos/${PHOTO}` });
    expect(res.statusCode, res.body).toBe(401);
    expect(res.rawPayload.includes(PNG)).toBe(false);
  });

  it('signed in (any role): the photo is sent as an image', async () => {
    const res = await app.inject({ url: `/uploads/photos/${PHOTO}`, headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toMatch(/^image\/png/);
    expect(Buffer.compare(res.rawPayload, PNG)).toBe(0);
  });

  it('the branding logo stays public (the sign-in page shows it before anyone signs in)', async () => {
    const res = await app.inject({ url: '/uploads/branding/logo.png' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toMatch(/^image\/png/);
  });

  it('another origin (dev browser, a page loaded elsewhere) can still ask: the preflight is answered before the sign-in check', async () => {
    // app.ts registers CORS before the sign-in plugin; the browser's OPTIONS check carries no token.
    const src = readFileSync(resolve(__dirname, '../app.ts'), 'utf8');
    expect(src.indexOf('await app.register(cors, {')).toBeGreaterThan(0);
    expect(src.indexOf('await app.register(cors, {')).toBeLessThan(src.indexOf('await app.register(authPlugin);'));
    const mini = Fastify();
    await mini.register(cors, { origin: ['http://localhost:5175'], methods: ['GET', 'HEAD', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization', 'x-reauth-password'] });
    await mini.register(authPlugin);
    await mini.register(fastifyStatic, uploadsStaticOptions(dir));
    await mini.ready();
    try {
      const pre = await mini.inject({
        method: 'OPTIONS', url: `/uploads/photos/${PHOTO}`,
        headers: { origin: 'http://localhost:5175', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' },
      });
      expect(pre.statusCode, pre.body).toBe(204);
      expect(pre.headers['access-control-allow-origin']).toBe('http://localhost:5175');
      expect(String(pre.headers['access-control-allow-headers'])).toMatch(/authorization/i);
      expect((await mini.inject({ url: `/uploads/photos/${PHOTO}`, headers: { origin: 'http://localhost:5175' } })).statusCode).toBe(401);
    } finally {
      await mini.close();
    }
  });

  it('the served app lets the page show the photo it loaded (CSP img-src includes blob:)', () => {
    const src = readFileSync(resolve(__dirname, '../app.ts'), 'utf8');
    expect(src).toContain(`imgSrc: ["'self'", "data:", "blob:"],`);
  });
});
