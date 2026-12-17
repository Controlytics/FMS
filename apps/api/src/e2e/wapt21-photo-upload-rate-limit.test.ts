/**
 * WAPT-21 (2026-12-16, operator "b", DECISIONS #90): POST /api/uploads/photo answers at most 30
 * uploads an hour per signed-in ACCOUNT, and the 31st gets 429 with a message the Profile page shows.
 * Before, any signed-in user could upload without limit (5 MB each, kept until the nightly sweep
 * removes unused photos older than 24 h), so one account could fill the server's data drive.
 *
 * Counted per account, not per address: people share PCs at a plant (one address, many users), and
 * one account must not get a fresh budget from another address.
 *
 * The shared test harness (test-helper.ts) does not register @fastify/rate-limit, so this file builds
 * the app the way app.ts does, in the same order: the plugin with `global: false` and
 * `rateLimitKeyGenerator` FIRST, then multipart, the real sign-in plugin, rbac and error handler, then
 * the routes. That order is what proves the route's limit hook runs after the global sign-in hook
 * (so `req.user` is known when the key is taken).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import { readdirSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import authPlugin from '../plugins/auth.js';
import rbacPlugin from '../plugins/rbac.js';
import authRoutes from '../modules/auth/routes.js';
import uploadRoutes, { PHOTO_UPLOAD_RATE_LIMIT } from '../modules/uploads/routes.js';
import { buildErrorHandler } from '../lib/error-handler.js';
import { rateLimitKeyGenerator } from '../lib/rate-limit-key.js';
import { MULTIPART_LIMITS } from '../lib/upload-limits.js';
import { UPLOADS_ROOT } from '../lib/uploads-dir.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from './support/owned-fixtures.js';

const SUF = runSuffix();
const A = `w21_a_${SUF}`.toLowerCase();
const B = `w21_b_${SUF}`.toLowerCase();
const PW = 'Wapt21Photo@2026x';
const PHOTOS = path.join(UPLOADS_ROOT, 'photos');

// A real 1x1 PNG: the route checks the content against the declared type.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const BOUNDARY = `----wapt21${SUF}`;
const BODY = Buffer.concat([
  Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="me.png"\r\nContent-Type: image/png\r\n\r\n`),
  PNG,
  Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
]);

let app: FastifyInstance;
const userIds: string[] = [];
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};

const upload = (token: string | null, remoteAddress: string) => app.inject({
  method: 'POST',
  url: '/api/uploads/photo',
  remoteAddress,
  headers: {
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
  },
  payload: BODY,
});

/** This user's photo files on disk (the route names them `<userId>-<uuid>.<ext>`). */
const filesOf = (userId: string) => readdirSync(PHOTOS).filter((f) => f.startsWith(`${userId}-`));

beforeAll(async () => {
  app = Fastify({ logger: false, ajv: { customOptions: { keywords: ['example'] } } });
  await app.register(rateLimit, { global: false, keyGenerator: rateLimitKeyGenerator });
  await app.register(multipart, { limits: { ...MULTIPART_LIMITS } });
  await app.register(authPlugin);
  await app.register(rbacPlugin);
  app.setErrorHandler(buildErrorHandler({ log: app.log }));
  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(uploadRoutes, { prefix: '/api/uploads' });
  await app.ready();

  // Any signed-in role may set its own photo; two OPERATOR accounts.
  for (const name of [A, B]) {
    const id = await createUser(name, 'OPERATOR', PW);
    userIds.push(id);
    ids[name] = id;
    tokens[name] = await login(app, name, PW);
  }
});

afterAll(async () => {
  await cleanupAll([
    ['photos', async () => {
      for (const id of userIds) {
        for (const f of filesOf(id)) await unlink(path.join(PHOTOS, f)).catch(() => undefined);
      }
    }],
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

describe('WAPT-21: the profile-photo upload is limited per signed-in account', () => {
  it('is 30 an hour', () => {
    expect(PHOTO_UPLOAD_RATE_LIMIT).toEqual({ max: 30, timeWindow: '1 hour' });
  });

  it('an unsigned request is 401 every time and never reaches the limit', async () => {
    for (let i = 0; i < PHOTO_UPLOAD_RATE_LIMIT.max + 1; i++) {
      const res = await upload(null, '10.21.0.9');
      expect(res.statusCode, res.body).toBe(401);
    }
  });

  it('answers 30 uploads of one account, refuses the 31st with 429 and a readable message, and writes no file for it', async () => {
    for (let i = 0; i < PHOTO_UPLOAD_RATE_LIMIT.max; i++) {
      const res = await upload(tokens[A], '10.21.0.1');
      expect(res.statusCode, `upload ${i + 1}: ${res.body}`).toBe(200);
    }
    expect(filesOf(ids[A])).toHaveLength(PHOTO_UPLOAD_RATE_LIMIT.max);

    const refused = await upload(tokens[A], '10.21.0.1');
    expect(refused.statusCode).toBe(429);
    const body = refused.json();
    expect(body.error).toBe('TOO_MANY_REQUESTS');
    // The Profile page prints `message` under the photo.
    expect(body.message).toMatch(/^Too many photo uploads\. Try again in .+\.$/);
    expect(filesOf(ids[A])).toHaveLength(PHOTO_UPLOAD_RATE_LIMIT.max);
  });

  it('the same account from another address is still refused (the budget is the account\'s)', async () => {
    const res = await upload(tokens[A], '10.21.0.77');
    expect(res.statusCode).toBe(429);
  });

  it('another account on the SAME address keeps its own budget (a shared PC)', async () => {
    const res = await upload(tokens[B], '10.21.0.1');
    expect(res.statusCode, res.body).toBe(200);
    expect(filesOf(ids[B])).toHaveLength(1);
  });
});
