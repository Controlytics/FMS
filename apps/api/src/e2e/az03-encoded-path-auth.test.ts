/**
 * AZ-03 (security audit 2026-12-10): with SERVE_WEB=true (every install) the
 * auth hook let GET/HEAD through for any URL not starting with '/api', but the
 * router DECODES the path before matching. So `/%61pi/...` reached real API
 * routes with no user. The audit's three probes, replayed against the real
 * route modules: each answered without a token (200, 200, 500).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import ahuStateRoutes from '../modules/ahu-state/routes.js';

let app: FastifyInstance;
const serveWebBefore = process.env.SERVE_WEB;

beforeAll(async () => {
  app = await buildApp([{ plugin: ahuStateRoutes, prefix: '/api/ahu-state' }]);
}, 60_000);

afterAll(async () => {
  await app?.close();
});

afterEach(() => {
  if (serveWebBefore === undefined) delete process.env.SERVE_WEB;
  else process.env.SERVE_WEB = serveWebBefore;
});

const AUDIT_PROBES = [
  '/api/config/field-ids/current',
  '/api/ahu-state/running-map',
  '/api/roles/access-matrix',
];

describe('AZ-03: an encoded /api path needs a token like the plain one', () => {
  it('each audit probe, plain and encoded, GET and HEAD, answers 401 without a token', async () => {
    process.env.SERVE_WEB = 'true';
    for (const plain of AUDIT_PROBES) {
      const encoded = plain.replace(/^\/api/, '/%61pi');
      for (const url of [plain, encoded]) {
        for (const method of ['GET', 'HEAD'] as const) {
          const res = await app.inject({ method, url });
          expect(res.statusCode, `${method} ${url}`).toBe(401);
        }
      }
    }
  });

  it('a path that matches no route is still left to the web app (not refused by the auth hook)', async () => {
    process.env.SERVE_WEB = 'true';
    const res = await app.inject({ method: 'GET', url: '/filters/some-page', headers: { accept: 'text/html' } });
    // This harness has no SPA fallback, so Fastify's own 404 answers; the point
    // is that the auth hook did not turn a web navigation into a 401.
    expect(res.statusCode).toBe(404);
  });
});
