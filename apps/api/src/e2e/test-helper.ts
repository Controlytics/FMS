import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import authPlugin from '../plugins/auth.js';
import rbacPlugin from '../plugins/rbac.js';
import authRoutes from '../modules/auth/routes.js';
import userRoutes from '../modules/users/routes.js';
import configRoutes from '../modules/config/routes.js';
import auditRoutes from '../modules/audit/routes.js';
import roleRoutes from '../modules/roles/routes.js';
import assetRoutes from '../modules/assets/index.js';
import notificationRoutes from '../modules/notifications/routes.js';
import notificationDeliveryRoutes from '../modules/notification-delivery/routes.js';
import userGroupRoutes from '../modules/user-groups/routes.js';
import backupRoutes from '../modules/backup/routes.js';
import systemHealthRoutes from '../modules/system-health/routes.js';
import { prisma } from '../lib/prisma.js';
import { buildErrorHandler } from '../lib/error-handler.js';
import { listSizeGuard } from '../lib/list-size-guard.js';
import { MULTIPART_LIMITS } from '../lib/upload-limits.js';

/**
 * Every genuine internal error (the 500 path) a harness app answered, in order.
 * Production would dispatch a SYSTEM_ERROR notification for each. Clear it in a
 * test's setup and assert it is empty after a client error.
 */
export const internalErrors: Array<{ err: Error; method: string; url: string }> = [];

/** Default admin password used in tests */
export const ADMIN_PASSWORD = 'Admin@123';

/**
 * Build a Fastify instance for integration testing.
 * Uses app.inject() — no actual HTTP server is started.
 */
/**
 * `extraRoutes` (QA campaign, 2026-10-19): optional additional route modules to
 * mount, for tests of modules this harness does not register by default
 * (dynamic config, pm-schedules, stage-approvals, …). Omitted = exactly the
 * historical 11-module app, so every existing test is unaffected.
 */
export type ExtraRoute = { plugin: (app: FastifyInstance, opts: any) => Promise<void> | void; prefix: string };

export async function buildApp(extraRoutes: ExtraRoute[] = []): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false, // quiet during tests
    ajv: {
      customOptions: {
        keywords: ['example'],
      },
    },
  });

  await app.register(cors, { origin: true, credentials: true });
  // Same registration as app.ts: the upload limits (lib/upload-limits.ts).
  await app.register(multipart, { limits: { ...MULTIPART_LIMITS } });

  // Plugins
  await app.register(authPlugin);
  await app.register(rbacPlugin);

  // Global error handler: the SAME function app.ts installs (lib/error-handler.ts,
  // A-05). This file used to carry its own copy, which had drifted from
  // production. A genuine internal error is recorded in `internalErrors` (app.ts
  // pages the admins with SYSTEM_ERROR instead), so a test can assert none happened.
  // Must be set before routes so child contexts inherit it.
  app.setErrorHandler(buildErrorHandler({
    log: app.log,
    onInternalError: (err, req) => { internalErrors.push({ err, method: req.method, url: req.url }); },
  }));

  // Same as app.ts: at most 5,000 items in any request list (SEC-15). Before the routes, like there.
  app.addHook('preValidation', listSizeGuard);

  // Health check
  app.get('/api/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));

  // Routes
  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(userRoutes, { prefix: '/api/users' });
  await app.register(configRoutes, { prefix: '/api/config' });
  await app.register(auditRoutes, { prefix: '/api/audit' });
  await app.register(roleRoutes, { prefix: '/api/roles' });
  await app.register(assetRoutes, { prefix: '/api/assets' });
  await app.register(notificationRoutes, { prefix: '/api/notifications' });
  await app.register(notificationDeliveryRoutes, { prefix: '/api/notification-settings' });
  await app.register(userGroupRoutes, { prefix: '/api/user-groups' });
  await app.register(backupRoutes, { prefix: '/api/backup' });
  await app.register(systemHealthRoutes, { prefix: '/api/system-health' });
  for (const r of extraRoutes) await app.register(r.plugin, { prefix: r.prefix });

  await app.ready();
  return app;
}

/**
 * Login as a user and return the JWT token.
 */
export async function loginAs(
  app: FastifyInstance,
  username = 'admin',
  password = ADMIN_PASSWORD,
): Promise<string> {
  // Ensure user can login: clear forcePasswordChange and terminate ALL sessions
  const user = await prisma.user.findUnique({ where: { username } });
  if (user) {
    await prisma.user.update({
      where: { id: user.id },
      data: {
        forcePasswordChange: false,
        isTemporaryPassword: false,
        status: 'ENABLED',
        failedLoginAttempts: 0,
        lockedAt: null,
        lockoutUntil: null,
      },
    });
  }

  // Terminate ALL active sessions for this user (handles parallel test processes)
  await prisma.session.updateMany({
    where: { user: { username }, isActive: true },
    data: { isActive: false, terminationReason: 'test_cleanup' },
  });

  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username, password },
  });

  const body = JSON.parse(res.body);

  // Retry once if SESSION_CONFLICT (race condition with parallel tests)
  if (body.error === 'SESSION_CONFLICT') {
    await prisma.session.updateMany({
      where: { user: { username }, isActive: true },
      data: { isActive: false, terminationReason: 'test_cleanup' },
    });
    const retry = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username, password },
    });
    const retryBody = JSON.parse(retry.body);
    if (!retryBody.token) {
      throw new Error(`Login failed for ${username} (retry): ${retry.body}`);
    }
    return retryBody.token;
  }

  if (!body.token) {
    throw new Error(`Login failed for ${username}: ${res.body}`);
  }
  return body.token;
}

/**
 * Obtain an offline-replay grant token. Used by suites that need to replay
 * via the new HMAC-token mechanism (audit 2026-05-04 fix C1) — replaces the
 * previous bare `x-offline-replay: true` header bypass.
 */
export async function obtainOfflineGrant(
  app: FastifyInstance,
  token: string,
  password = ADMIN_PASSWORD,
): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/offline-grant',
    headers: { authorization: `Bearer ${token}` },
    payload: { _currentPassword: password },
  });
  if (res.statusCode !== 200) {
    throw new Error(`Failed to obtain offline-replay grant: ${res.statusCode} ${res.body}`);
  }
  return JSON.parse(res.body).token;
}

/**
 * Make an authenticated GET request.
 */
export async function authGet(app: FastifyInstance, url: string, token: string) {
  return app.inject({
    method: 'GET',
    url,
    headers: { authorization: `Bearer ${token}` },
  });
}

/**
 * Make an authenticated POST request with optional reauth password.
 */
export async function authPost(
  app: FastifyInstance,
  url: string,
  token: string,
  payload?: unknown,
  reauthPassword?: string,
) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (reauthPassword) {
    headers['x-reauth-password'] = reauthPassword;
  }
  return app.inject({
    method: 'POST',
    url,
    headers,
    payload: payload as Record<string, unknown>,
  });
}

/**
 * Make an authenticated PUT request with optional reauth password.
 */
export async function authPut(
  app: FastifyInstance,
  url: string,
  token: string,
  payload?: unknown,
  reauthPassword?: string,
) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (reauthPassword) {
    headers['x-reauth-password'] = reauthPassword;
  }
  return app.inject({
    method: 'PUT',
    url,
    headers,
    payload: payload as Record<string, unknown>,
  });
}

/**
 * Make an authenticated DELETE request with optional reauth password.
 */
export async function authDelete(
  app: FastifyInstance,
  url: string,
  token: string,
  reauthPassword?: string,
  payload?: unknown,
) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (reauthPassword) {
    headers['x-reauth-password'] = reauthPassword;
  }
  return app.inject({
    method: 'DELETE',
    url,
    headers,
    // Some DELETE routes carry a body (e.g. audit delete requires a `reason`).
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
}
