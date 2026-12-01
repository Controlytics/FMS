/**
 * AHU ON/OFF + FCR role configs (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md).
 *
 * Locks the foundation the two modules build on:
 *  - the ONE reader (request-approval-config.ts): empty / absent = Super Admin
 *    only, a single string reads as a one-role list, midCleaningOnPolicy is
 *    FREEZE only when stored exactly so (anything else is the safe REFUSE);
 *  - GET /api/config/{ahu-state-approval,fcr-approval}/current answers EVERY
 *    signed-in role (the pages pick their buttons from it) with exactly that
 *    shape, and needs a login;
 *  - the generated PUT /api/config/dynamic/<key> stays SUPER_ADMIN-only (also in
 *    e2e/config-sa-only-pages.test.ts) and refuses a policy outside REFUSE|FREEZE.
 *
 * App builder / unique-user pattern: backup-format-current.e2e.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import authPlugin from '../../../plugins/auth.js';
import rbacPlugin from '../../../plugins/rbac.js';
import authRoutes from '../../auth/routes.js';
import configRoutes from '../routes.js';
import dynamicConfigRoutes from '../dynamic-routes.js';
import { discoverAndRegisterConfigs } from '../../../lib/config-discovery.js';
import { prisma } from '../../../lib/prisma.js';
import { hashPassword } from '../../../lib/password.js';
import { AppError } from '../../../lib/errors.js';
import { loginAs } from '../../../e2e/test-helper.js';
import {
  parseAhuStateApprovalConfig, parseFcrApprovalConfig, roleMayAct,
  getAhuStateApprovalConfig, getFcrApprovalConfig,
  AHU_STATE_APPROVAL_KEY, FCR_APPROVAL_KEY,
} from '../request-approval-config.js';

const SUFFIX = Date.now().toString(36).slice(-4).toUpperCase();
const SA_USERNAME = `RACSA${SUFFIX}`.slice(0, 16).toUpperCase();
const OP_USERNAME = `RACOP${SUFFIX}`.slice(0, 16).toUpperCase();
const TEST_PASSWORD = 'ReqAppr@Test#771';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: { customOptions: { keywords: ['example'] } } });
  await app.register(cors, { origin: true, credentials: true });
  await app.register(multipart, { limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
  await app.register(authPlugin);
  await app.register(rbacPlugin);
  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof AppError) return reply.code(err.statusCode).send({ error: err.code, message: err.message });
    return reply.code(err.statusCode ?? 500).send({ error: err.message || 'Internal Server Error' });
  });
  await discoverAndRegisterConfigs();
  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(configRoutes, { prefix: '/api/config' });
  await app.register(dynamicConfigRoutes, { prefix: '/api/config' });
  await app.ready();
  return app;
}

async function provision(username: string, role: string) {
  const passwordHash = await hashPassword(TEST_PASSWORD);
  const reset = { passwordHash, role, status: 'ENABLED' as const, forcePasswordChange: false, isTemporaryPassword: false, failedLoginAttempts: 0, lockedAt: null, lockoutUntil: null };
  await prisma.user.upsert({
    where: { username },
    update: reset,
    create: {
      ...reset, username, fullName: `Request Approval Test ${role}`, department: 'QA',
      email: `${username.toLowerCase()}@reqappr-test.local`, createdBy: 'request-approval-config-test',
    },
  });
}

describe('request-approval-config — the one reader (pure)', () => {
  it('absent / empty = no role (Super Admin only) and REFUSE', () => {
    expect(parseAhuStateApprovalConfig({})).toEqual({ requestRoles: [], approveRoles: [], midCleaningOnPolicy: 'REFUSE' });
    expect(parseAhuStateApprovalConfig({ requestRoles: '', approveRoles: null })).toEqual({ requestRoles: [], approveRoles: [], midCleaningOnPolicy: 'REFUSE' });
    expect(parseFcrApprovalConfig({})).toEqual({ requestRoles: [], approveRoles: [] });
  });

  it('trims, de-duplicates and reads a single string as one role', () => {
    expect(parseFcrApprovalConfig({ requestRoles: [' OPERATOR', 'OPERATOR', '', 'QA '], approveRoles: 'MANAGER' }))
      .toEqual({ requestRoles: ['OPERATOR', 'QA'], approveRoles: ['MANAGER'] });
  });

  it('midCleaningOnPolicy is FREEZE only when stored exactly so', () => {
    expect(parseAhuStateApprovalConfig({ midCleaningOnPolicy: 'FREEZE' }).midCleaningOnPolicy).toBe('FREEZE');
    for (const v of ['freeze', 'BOGUS', '', null, 1]) {
      expect(parseAhuStateApprovalConfig({ midCleaningOnPolicy: v }).midCleaningOnPolicy, String(v)).toBe('REFUSE');
    }
  });

  it('roleMayAct: Super Admin always; others only when listed; empty list = Super Admin only', () => {
    const cfg = { requestRoles: ['OPERATOR'], approveRoles: [] };
    expect(roleMayAct(cfg, 'SUPER_ADMIN', 'approve')).toBe(true);
    expect(roleMayAct(cfg, 'OPERATOR', 'request')).toBe(true);
    expect(roleMayAct(cfg, 'OPERATOR', 'approve')).toBe(false);
    expect(roleMayAct(cfg, 'QA', 'request')).toBe(false);
    expect(roleMayAct(cfg, undefined, 'request')).toBe(false);
  });
});

describe('GET /api/config/{ahu-state-approval,fcr-approval}/current', () => {
  let app: FastifyInstance;
  let saHeaders: Record<string, string>;
  let opHeaders: Record<string, string>;
  const original: Record<string, unknown> = {};

  const store = async (key: string, value: Record<string, unknown>) => {
    await prisma.systemConfig.upsert({
      where: { configKey: key },
      update: { configValue: value as any },
      create: { configKey: key, configValue: value as any, configType: 'filter-management' },
    });
  };

  beforeAll(async () => {
    app = await buildApp();
    await provision(SA_USERNAME, 'SUPER_ADMIN');
    await provision(OP_USERNAME, 'OPERATOR');
    saHeaders = { authorization: `Bearer ${await loginAs(app, SA_USERNAME, TEST_PASSWORD)}` };
    opHeaders = { authorization: `Bearer ${await loginAs(app, OP_USERNAME, TEST_PASSWORD)}` };
    for (const key of [AHU_STATE_APPROVAL_KEY, FCR_APPROVAL_KEY]) {
      original[key] = (await prisma.systemConfig.findUnique({ where: { configKey: key } }))?.configValue ?? null;
    }
  }, 60_000);

  afterAll(async () => {
    try {
      for (const key of [AHU_STATE_APPROVAL_KEY, FCR_APPROVAL_KEY]) {
        if (original[key]) await store(key, original[key] as Record<string, unknown>);
        else await prisma.systemConfig.deleteMany({ where: { configKey: key } });
      }
      await prisma.userSession.deleteMany({ where: { user: { username: { in: [SA_USERNAME, OP_USERNAME] } } } });
    } catch { /* best-effort restore — never mask a failure */ }
    try { await app.close(); } catch { /* swallow */ }
  });

  it('discovery seeded both rows with the defaults: no role, REFUSE', async () => {
    // discoverAndRegisterConfigs() creates a missing row from the def defaults.
    expect(await getAhuStateApprovalConfig()).toEqual(
      original[AHU_STATE_APPROVAL_KEY] ? parseAhuStateApprovalConfig(original[AHU_STATE_APPROVAL_KEY] as any) : { requestRoles: [], approveRoles: [], midCleaningOnPolicy: 'REFUSE' },
    );
    const row = await prisma.systemConfig.findUnique({ where: { configKey: FCR_APPROVAL_KEY } });
    expect(row).not.toBeNull();
  });

  it('an OPERATOR reads the stored roles and policy (the pages\' real caller)', async () => {
    await store(AHU_STATE_APPROVAL_KEY, { requestRoles: ['OPERATOR', 'SUPERVISOR'], approveRoles: ['QA'], midCleaningOnPolicy: 'FREEZE' });
    await store(FCR_APPROVAL_KEY, { requestRoles: 'SUPERVISOR', approveRoles: ['QA', 'MANAGER'] });

    const ahu = await app.inject({ method: 'GET', url: '/api/config/ahu-state-approval/current', headers: opHeaders });
    expect(ahu.statusCode).toBe(200);
    expect(ahu.json()).toEqual({ requestRoles: ['OPERATOR', 'SUPERVISOR'], approveRoles: ['QA'], midCleaningOnPolicy: 'FREEZE' });

    const fcr = await app.inject({ method: 'GET', url: '/api/config/fcr-approval/current', headers: opHeaders });
    expect(fcr.statusCode).toBe(200);
    expect(fcr.json()).toEqual({ requestRoles: ['SUPERVISOR'], approveRoles: ['QA', 'MANAGER'] });

    // The services read the same values.
    expect(await getFcrApprovalConfig()).toEqual(fcr.json());
    expect(await getAhuStateApprovalConfig()).toEqual(ahu.json());
  });

  it('an unknown stored policy reads as REFUSE; extra stored keys are not exposed', async () => {
    await store(AHU_STATE_APPROVAL_KEY, { requestRoles: [], approveRoles: [], midCleaningOnPolicy: 'MAYBE', note: 'internal' });
    const res = await app.inject({ method: 'GET', url: '/api/config/ahu-state-approval/current', headers: opHeaders });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ requestRoles: [], approveRoles: [], midCleaningOnPolicy: 'REFUSE' });
  });

  it('requires a login', async () => {
    for (const url of ['/api/config/ahu-state-approval/current', '/api/config/fcr-approval/current']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(401);
    }
  });

  it('the editing route refuses an OPERATOR and refuses a policy outside REFUSE|FREEZE', async () => {
    const opPut = await app.inject({
      method: 'PUT', url: '/api/config/dynamic/ahu-state-approval', headers: opHeaders,
      payload: { requestRoles: ['OPERATOR'], approveRoles: [], midCleaningOnPolicy: 'REFUSE', _currentPassword: TEST_PASSWORD },
    });
    expect(opPut.statusCode).toBe(403);

    const before = (await prisma.systemConfig.findUnique({ where: { configKey: AHU_STATE_APPROVAL_KEY } }))?.configValue;
    const bad = await app.inject({
      method: 'PUT', url: '/api/config/dynamic/ahu-state-approval', headers: saHeaders,
      payload: { requestRoles: [], approveRoles: [], midCleaningOnPolicy: 'BOGUS', _currentPassword: TEST_PASSWORD },
    });
    expect(bad.statusCode).toBe(400);
    expect((await prisma.systemConfig.findUnique({ where: { configKey: AHU_STATE_APPROVAL_KEY } }))?.configValue).toEqual(before);

    const ok = await app.inject({
      method: 'PUT', url: '/api/config/dynamic/ahu-state-approval', headers: saHeaders,
      payload: { requestRoles: ['SUPERVISOR'], approveRoles: ['QA'], midCleaningOnPolicy: 'FREEZE', _currentPassword: TEST_PASSWORD },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    const cur = await app.inject({ method: 'GET', url: '/api/config/ahu-state-approval/current', headers: opHeaders });
    expect(cur.json()).toEqual({ requestRoles: ['SUPERVISOR'], approveRoles: ['QA'], midCleaningOnPolicy: 'FREEZE' });
  });
});
