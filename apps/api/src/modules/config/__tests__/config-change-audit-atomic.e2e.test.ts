/**
 * No configuration change commits without its audit row (2026-12-03, the
 * audit-in-transaction sweep; same class as
 * modules/users/__tests__/user-change-audit-atomic.e2e.test.ts).
 *
 * configService (the generic config save and its five route callers, role and
 * per-user sidebar/permission configs, field labels, the re-auth policy, the
 * audit templates), the nine static config routes and the dynamic config route
 * used to commit the change and THEN write CONFIG_CHANGED on its own: an audit
 * write that failed left a committed configuration change with no §11 record.
 * Each now writes the row through the change's own transaction.
 *
 * Against the real database: the CONFIG_CHANGED write is made to fail (the audit
 * module is wrapped; every other call, the re-auth gate's REAUTH_SUCCESS row
 * included, goes to the real auditLog) and the touched rows must be exactly as
 * before; with the audit working, the same call commits with exactly one row.
 *
 * Shared rows: every system_config / field_id_configs row this file writes is
 * snapshotted whole and put back exactly (value AND metadata) in a per-test
 * `finally`; a row that did not exist is deleted again. Everything else is owned
 * (unique role / user / config key / probe def), removed in afterAll.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

const { failOn } = vi.hoisted(() => ({ failOn: new Set<string>() }));
vi.mock('../../../lib/audit.js', async (orig) => {
  const real = await orig<typeof import('../../../lib/audit.js')>();
  return {
    ...real,
    auditLog: (entry: Parameters<typeof real.auditLog>[0], tx?: Parameters<typeof real.auditLog>[1]) =>
      failOn.has(entry.action) ? Promise.reject(new Error(`simulated: the ${entry.action} audit write failed`)) : real.auditLog(entry, tx),
  };
});

import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { actionReauthConfigSchema, auditTemplatesSchema, REAUTH_ACTIONS } from '@digilog/shared';
import { prisma } from '../../../lib/prisma.js';
import { invalidateReauthCache } from '../../../lib/reauth-check.js';
import { configRegistry, type ModuleConfigDefinition } from '../../../lib/config-registry.js';
import { discoverAndRegisterConfigs } from '../../../lib/config-discovery.js';
import { buildApp, internalErrors, authPut } from '../../../e2e/test-helper.js';
import dynamicConfigRoutes from '../dynamic-routes.js';
import { configService } from '../config.service.js';
import { cleanupAll, createRole, createUser, deleteRoles, deleteUsers, login, runSuffix } from '../../../e2e/support/owned-fixtures.js';

const S = runSuffix();
const PW = 'AcaConfig@2026x';
const SA = `aca_sa_${S}`.toLowerCase();
const ROLE = `ACA_R_${S}`;            // <= 20 chars
const PROBE_KEY = `aca-probe-${S.toLowerCase()}`;
const DYN_KEY = `aca-dyn-${S.toLowerCase()}`;
const REASON = 'Atomic audit test reason';
const passthrough = { safeParse: (d: unknown) => ({ success: true, data: d }) };

let app: FastifyInstance;
let tok = '';
let saId = '';
let plainUserId = '';
const ctx = () => ({ userId: SA, userSub: saId, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'aca-session' });
const afterUpdateCalls: unknown[] = [];

const probeDef: ModuleConfigDefinition = {
  moduleKey: DYN_KEY,
  moduleName: 'ACA Probe',
  description: 'Atomic-audit probe def',
  icon: 'flask',
  category: 'aca-test',
  sortOrder: 99_997,
  permissions: { read: 'CONFIG_READ', write: 'CONFIG_UPDATE' },
  requiredRole: 'SUPER_ADMIN',
  requiresReauth: false,
  hasCustomPage: false,
  settings: [{ key: 'name', type: 'string', label: 'Name', maxLength: 40 }],
  hooks: { afterUpdate: async (oldValue, newValue) => { afterUpdateCalls.push({ oldValue, newValue }); } },
};

const configRow = (key: string) => prisma.systemConfig.findUnique({ where: { configKey: key } });
const maxChain = async () => (await prisma.auditTrail.aggregate({ _max: { chainPosition: true } }))._max.chainPosition ?? 0n;
const changedRows = (targetId: string, since: bigint) =>
  prisma.auditTrail.count({ where: { action: 'CONFIG_CHANGED', targetId, chainPosition: { gt: since } } });

/** Run `fn`, then put the system_config row back EXACTLY (absent stays absent). */
async function withConfigRowRestored(key: string, fn: () => Promise<void>) {
  const row = await configRow(key);
  try {
    await fn();
  } finally {
    if (!row) await prisma.systemConfig.deleteMany({ where: { configKey: key } });
    else {
      await prisma.systemConfig.update({
        where: { configKey: key },
        data: {
          configValue: row.configValue as Prisma.InputJsonValue, configType: row.configType,
          requiresReauth: row.requiresReauth, updatedAt: row.updatedAt, updatedBy: row.updatedBy,
        },
      });
    }
    if (key === 'action-reauth') invalidateReauthCache();
  }
}

/** With CONFIG_CHANGED failing, `call` is refused and `snap` reads exactly as before. */
async function expectRolledBack(snap: () => Promise<unknown>, call: () => Promise<unknown>, viaRoute = false) {
  const before = await snap();
  failOn.add('CONFIG_CHANGED');
  try {
    if (viaRoute) {
      const res = (await call()) as { statusCode: number; body: string };
      expect(res.statusCode, res.body).toBe(500);
      expect(internalErrors.map((e) => e.err.message)).toContain('simulated: the CONFIG_CHANGED audit write failed');
      internalErrors.length = 0;
    } else {
      await expect(call()).rejects.toThrow('simulated: the CONFIG_CHANGED audit write failed');
    }
  } finally {
    failOn.delete('CONFIG_CHANGED');
  }
  expect(await snap()).toEqual(before);
}

beforeAll(async () => {
  await createRole(ROLE, []);
  saId = await createUser(SA, 'SUPER_ADMIN', PW);
  plainUserId = await createUser(`aca_u_${S}`.toLowerCase(), 'OPERATOR', PW);
  await discoverAndRegisterConfigs();
  configRegistry.register(probeDef);
  app = await buildApp([{ plugin: dynamicConfigRoutes, prefix: '/api/config' }]);
  tok = await login(app, SA, PW);
}, 60_000);

beforeEach(() => { failOn.clear(); internalErrors.length = 0; });

afterAll(async () => {
  failOn.clear();
  await cleanupAll([
    ['probe rows', () => prisma.systemConfig.deleteMany({ where: { configKey: { in: [PROBE_KEY, DYN_KEY] } } })],
    ['registry', async () => { (configRegistry as unknown as { definitions: Map<string, unknown> }).definitions.delete(DYN_KEY); }],
    ['user configs', () => prisma.userConfig.deleteMany({ where: { userId: plainUserId } })],
    ['app', async () => app?.close()],
    ['users', () => deleteUsers([saId, plainUserId])],
    ['roles (+ role_configs)', () => deleteRoles([ROLE])],
  ]);
}, 60_000);

describe('configService: each save and its CONFIG_CHANGED row commit together', () => {
  it('updateConfig (the generic save behind password-policy, session, datetime, branding, user-id, offline-cache …)', async () => {
    const since = await maxChain();
    const snap = async () => ({ row: await configRow(PROBE_KEY), audit: await changedRows(PROBE_KEY, since) });
    await expectRolledBack(snap, () => configService.updateConfig(PROBE_KEY, { a: 1 }, passthrough, 'aca', false, ctx()));
    expect((await snap()).row).toBeNull();

    await configService.updateConfig(PROBE_KEY, { a: 1 }, passthrough, 'aca', false, ctx());
    expect(await snap()).toMatchObject({ row: { configValue: { a: 1 } }, audit: 1 });
  });

  it('updateRoleConfig (role_configs + roles.permissions + the QNN visible-roles row)', async () => {
    await withConfigRowRestored('qnn-notifications', async () => {
      const since = await maxChain();
      const snap = async () => ({
        roleConfig: await prisma.roleConfig.findUnique({ where: { role: ROLE } }),
        role: await prisma.role.findUniqueOrThrow({ where: { name: ROLE } }),
        qnn: await configRow('qnn-notifications'),
        audit: await changedRows(ROLE, since),
      });
      const data = { sidebarItems: ['users', 'quality-notifications'] };
      await expectRolledBack(snap, () => configService.updateRoleConfig(ROLE, data, ctx(), REASON));
      expect((await snap()).roleConfig).toBeNull();

      await configService.updateRoleConfig(ROLE, data, ctx(), REASON);
      const after = await snap();
      expect(after.roleConfig?.sidebarItems).toEqual(data.sidebarItems);
      expect((after.role.permissions as string[]).length).toBeGreaterThan(0); // the sidebar item's primary permission
      expect(((after.qnn?.configValue as { visibleRoles?: string[] }).visibleRoles)).toContain(ROLE);
      expect(after.audit).toBe(1);
    });
  });

  it('updateUserConfig', async () => {
    const since = await maxChain();
    const snap = async () => ({ row: await prisma.userConfig.findUnique({ where: { userId: plainUserId } }), audit: await changedRows(plainUserId, since) });
    await expectRolledBack(snap, () => configService.updateUserConfig(plainUserId, { sidebarItems: ['users'] }, ctx(), REASON));
    expect((await snap()).row).toBeNull();

    await configService.updateUserConfig(plainUserId, { sidebarItems: ['users'] }, ctx(), REASON);
    expect(await snap()).toMatchObject({ row: { sidebarItems: ['users'] }, audit: 1 });
  });

  it('updateFieldId', async () => {
    const field = await prisma.fieldIdConfig.findFirstOrThrow({ orderBy: { fieldId: 'asc' } });
    try {
      const since = await maxChain();
      const snap = async () => ({ row: await prisma.fieldIdConfig.findUniqueOrThrow({ where: { fieldId: field.fieldId } }), audit: await changedRows(field.fieldId, since) });
      await expectRolledBack(snap, () => configService.updateFieldId(field.fieldId, `ACA ${S}`, ctx()));
      await configService.updateFieldId(field.fieldId, `ACA ${S}`, ctx());
      expect(await snap()).toMatchObject({ row: { displayName: `ACA ${S}` }, audit: 1 });
    } finally {
      await prisma.fieldIdConfig.update({
        where: { fieldId: field.fieldId },
        data: { displayName: field.displayName, updatedBy: field.updatedBy, updatedAt: field.updatedAt },
      });
    }
  });

  it('updateActionReauth', async () => {
    await withConfigRowRestored('action-reauth', async () => {
      // A valid policy: the stored one without any stale action / role (other
      // suites leave grants for roles they deleted), plus one grant for our role.
      const live = new Set((await prisma.role.findMany({ select: { name: true } })).map((r) => r.name));
      const stored = ((await configRow('action-reauth'))?.configValue ?? {}) as Record<string, string[]>;
      const data: Record<string, string[]> = {};
      for (const [action, roles] of Object.entries(stored)) {
        if (!(action in REAUTH_ACTIONS) || !Array.isArray(roles)) continue;
        data[action] = roles.filter((r) => live.has(r));
      }
      data.UPDATE_HELP_ARTICLE = [...(data.UPDATE_HELP_ARTICLE ?? []), ROLE];
      const since = await maxChain();
      const snap = async () => ({ row: await configRow('action-reauth'), audit: await changedRows('action-reauth', since) });
      await expectRolledBack(snap, () => configService.updateActionReauth(data, actionReauthConfigSchema, ctx()));
      await configService.updateActionReauth(data, actionReauthConfigSchema, ctx());
      const after = await snap();
      expect((after.row?.configValue as Record<string, string[]>).UPDATE_HELP_ARTICLE).toContain(ROLE);
      expect(after.audit).toBe(1);
    });
  });

  it('updateAuditTemplates', async () => {
    await withConfigRowRestored('audit-templates', async () => {
      const stored = ((await configRow('audit-templates'))?.configValue ?? {}) as Record<string, string>;
      const data = { ...stored, [`ACA_PROBE_${S}`]: 'probe {user}' };
      const since = await maxChain();
      const snap = async () => ({ row: await configRow('audit-templates'), audit: await changedRows('audit-templates', since) });
      await expectRolledBack(snap, () => configService.updateAuditTemplates(data, auditTemplatesSchema, ctx()));
      await configService.updateAuditTemplates(data, auditTemplatesSchema, ctx());
      expect(await snap()).toMatchObject({ row: { configValue: data }, audit: 1 });
    });
  });
});

describe('static config routes: each save and its CONFIG_CHANGED row commit together', () => {
  // A real change for every key (an identical body could not tell a committed
  // write from a rolled-back one); every row is put back right after.
  const cases: Array<[key: string, body: (stored: any) => Promise<Record<string, unknown>> | Record<string, unknown>]> = [
    ['access-matrix', (v) => ({ ...(v ?? {}), [`aca-${S}`]: ['ADMIN'] })],
    ['cleaning-profile-assignment', (v) => ({ mode: v?.mode ?? 'BY_ENTITY', rules: [...(v?.rules ?? []), { aca: S }] })],
    ['export-options', (v) => ({ ...(v ?? {}), [`ACA_${S}`]: { probe: 'NONE' } })],
    ['pm-schedule-filters', (v) => ({ ...(v ?? {}), [`ACA_${S}`]: true })],
    ['replacement-schedule-filters', (v) => ({ ...(v ?? {}), [`ACA_${S}`]: true })],
    ['report-labels', (v) => ({ ...(v ?? {}), [`aca-${S}`]: { title: 'probe' } })],
    ['report-page-titles', (v) => ({ ...(v ?? {}), acaProbe: S })],
    ['report-signatories', (v) => ({ ...(v ?? {}), [`aca-${S}`]: { label: 'Printed By' } })],
    // Validated against live roles: what the page would send back, plus our role.
    ['tablet-access', async () => {
      const live = new Set((await prisma.role.findMany({ select: { name: true } })).map((r) => r.name));
      const stored = ((await configRow('tablet-access'))?.configValue ?? {}) as Record<string, unknown>;
      return { ...Object.fromEntries(Object.entries(stored).filter(([r]) => live.has(r) && r !== 'SUPER_ADMIN')), [ROLE]: [] };
    }],
  ];

  it.each(cases)('PUT /api/config/%s', async (key, makeBody) => {
    await withConfigRowRestored(key, async () => {
      const body = await makeBody((await configRow(key))?.configValue);
      const since = await maxChain();
      const snap = async () => ({ row: await configRow(key), audit: await changedRows(key, since) });
      await expectRolledBack(snap, () => authPut(app, `/api/config/${key}`, tok, body, PW), true);

      const res = await authPut(app, `/api/config/${key}`, tok, body, PW);
      expect(res.statusCode, res.body).toBe(200);
      expect(await snap()).toMatchObject({ row: { configValue: body }, audit: 1 });
    });
  });
});

describe('dynamic config route: the save and its CONFIG_CHANGED row commit together', () => {
  it('PUT /api/config/dynamic/:key — and afterUpdate runs only after a commit', async () => {
    const since = await maxChain();
    const snap = async () => ({ row: await configRow(DYN_KEY), audit: await changedRows(DYN_KEY, since), hooks: afterUpdateCalls.length });
    await expectRolledBack(snap, () => authPut(app, `/api/config/dynamic/${DYN_KEY}`, tok, { name: 'aca' }, PW), true);
    expect((await snap()).row).toBeNull();

    const res = await authPut(app, `/api/config/dynamic/${DYN_KEY}`, tok, { name: 'aca' }, PW);
    expect(res.statusCode, res.body).toBe(200);
    expect(await snap()).toMatchObject({ row: { configValue: { name: 'aca' } }, audit: 1, hooks: 1 });
  });
});
