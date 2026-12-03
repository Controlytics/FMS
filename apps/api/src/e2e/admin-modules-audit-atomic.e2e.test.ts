/**
 * No admin-module change commits without its audit row (2026-12-03, the
 * audit-in-transaction sweep; same class as
 * modules/users/__tests__/user-change-audit-atomic.e2e.test.ts).
 *
 * Dashboards, notification rules, the e-mail / SMS settings, help articles, user
 * groups, the LDAP settings and LDAP just-in-time provisioning / attribute sync
 * used to commit the change and THEN write the audit row on its own: an audit
 * write that failed left a committed change with no §11 record. Each now writes
 * the row through the change's own transaction.
 *
 * Against the real database, through the real routes: the audit write for one
 * action is made to fail (the audit module is wrapped; every other call, the
 * re-auth gate's REAUTH_SUCCESS row included, goes to the real auditLog), and the
 * touched rows must be exactly as before; with the audit working, the same call
 * commits with exactly one audit row.
 *
 * Owns: its SUPER_ADMIN user, every dashboard / rule / help article / group /
 * LDAP-provisioned user it creates (unique names). The shared `notification-email`,
 * `notification-sms` and `ldap` system_config rows are snapshotted and put back
 * exactly (value AND metadata) after each test that writes them.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

const { failOn } = vi.hoisted(() => ({ failOn: new Set<string>() }));
vi.mock('../lib/audit.js', async (orig) => {
  const real = await orig<typeof import('../lib/audit.js')>();
  return {
    ...real,
    auditLog: (entry: Parameters<typeof real.auditLog>[0], tx?: Parameters<typeof real.auditLog>[1]) =>
      failOn.has(entry.action) ? Promise.reject(new Error(`simulated: the ${entry.action} audit write failed`)) : real.auditLog(entry, tx),
  };
});

import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { buildApp, internalErrors, authPost, authPut, authDelete } from './test-helper.js';
import dashboardRoutes from '../modules/dashboards/routes.js';
import notificationRulesRoutes from '../modules/notification-rules/routes.js';
import helpRoutes from '../modules/help/routes.js';
import ldapRoutes from '../modules/ldap/routes.js';
import { ldapService } from '../modules/ldap/ldap.service.js';
import { invalidateNotificationConfigCache } from '../modules/notification-delivery/config-loader.js';
import { cleanupAll, createUser, deleteUsers, login, runSuffix } from './support/owned-fixtures.js';

const S = runSuffix();
const PW = 'AamAudit@2026x';
const SA = `aam_sa_${S}`.toLowerCase();
let app: FastifyInstance;
let tok = '';
let saId = '';

const owned = {
  dashboards: [] as string[], rules: [] as string[], help: [] as string[], groups: [] as string[], users: [] as string[],
};

const auditCount = (action: string, targetId: string) => prisma.auditTrail.count({ where: { action, targetId } });

/**
 * With the audit write for `action` failing, `call` is refused (500) and
 * `snap` reads exactly as it did before.
 */
async function expectRolledBack(action: string, snap: () => Promise<unknown>, call: () => Promise<{ statusCode: number; body: string }>) {
  const before = await snap();
  failOn.add(action);
  try {
    const res = await call();
    expect(res.statusCode, res.body).toBe(500);
  } finally {
    failOn.delete(action);
  }
  expect(await snap()).toEqual(before);
  expect(internalErrors.map((e) => e.err.message)).toContain(`simulated: the ${action} audit write failed`);
  internalErrors.length = 0;
}

/** Run `fn`, then put the system_config row back EXACTLY (absent stays absent). */
async function withConfigRowRestored(key: string, fn: () => Promise<void>) {
  const row = await prisma.systemConfig.findUnique({ where: { configKey: key } });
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
    invalidateNotificationConfigCache();
  }
}
const configRow = (key: string) => prisma.systemConfig.findUnique({ where: { configKey: key } });
const maxChain = async () => (await prisma.auditTrail.aggregate({ _max: { chainPosition: true } }))._max.chainPosition ?? 0n;

beforeAll(async () => {
  saId = await createUser(SA, 'SUPER_ADMIN', PW);
  owned.users.push(saId);
  app = await buildApp([
    { plugin: dashboardRoutes, prefix: '/api/dashboards' },
    { plugin: notificationRulesRoutes, prefix: '/api/notification-rules' },
    { plugin: helpRoutes, prefix: '/api/help' },
    { plugin: ldapRoutes, prefix: '/api/ldap' },
  ]);
  tok = await login(app, SA, PW);
}, 60_000);

beforeEach(() => { failOn.clear(); internalErrors.length = 0; });

afterAll(async () => {
  failOn.clear();
  await cleanupAll([
    ['dashboards', async () => {
      await prisma.dashboardAssignment.deleteMany({ where: { dashboardId: { in: owned.dashboards } } });
      await prisma.dashboardWidget.deleteMany({ where: { dashboardId: { in: owned.dashboards } } });
      await prisma.dashboard.deleteMany({ where: { id: { in: owned.dashboards } } });
    }],
    ['notification rules', async () => {
      const mine = await prisma.notificationRule.findMany({ where: { name: { startsWith: `aam-rule-${S}` } }, select: { id: true } });
      const ids = [...new Set([...owned.rules, ...mine.map((r) => r.id)])];
      await prisma.notificationRuleRecipient.deleteMany({ where: { ruleId: { in: ids } } });
      await prisma.notificationRule.deleteMany({ where: { id: { in: ids } } });
    }],
    ['help articles', async () => {
      const mine = await prisma.helpArticle.findMany({ where: { key: { startsWith: `aam-${S}-` } }, select: { id: true } });
      const ids = mine.map((m) => m.id);
      await prisma.helpArticleVersion.deleteMany({ where: { helpArticleId: { in: ids } } });
      await prisma.helpArticle.deleteMany({ where: { id: { in: ids } } });
    }],
    ['user groups', () => prisma.userGroup.deleteMany({ where: { name: { startsWith: `aam-grp-${S}` } } })],
    ['app', async () => app?.close()],
    ['users', async () => {
      const ldapUsers = await prisma.user.findMany({ where: { username: { startsWith: `aamldap${S}`.toLowerCase() } }, select: { id: true } });
      await deleteUsers([...owned.users, ...ldapUsers.map((u) => u.id)]);
    }],
  ]);
}, 60_000);

describe('dashboards: each change and its audit row commit together', () => {
  let dashId = '';
  let widgetId = '';

  it('create, including un-setting the previous default', async () => {
    // An owned default dashboard: a refused isDefault create must not un-set it.
    const prior = await prisma.dashboard.create({ data: { title: `aam-dflt-${S}`, isDefault: true, createdBy: saId } });
    owned.dashboards.push(prior.id);
    const title = `aam-dash-${S}`;
    const snap = async () => ({
      mine: await prisma.dashboard.count({ where: { title } }),
      priorIsDefault: (await prisma.dashboard.findUniqueOrThrow({ where: { id: prior.id } })).isDefault,
    });
    await expectRolledBack('DASHBOARD_CREATED', snap, () => authPost(app, '/api/dashboards', tok, { title, isDefault: true }));
    expect((await snap()).priorIsDefault).toBe(true);

    const res = await authPost(app, '/api/dashboards', tok, { title });
    expect(res.statusCode, res.body).toBe(201);
    dashId = res.json().id;
    owned.dashboards.push(dashId);
    expect(await auditCount('DASHBOARD_CREATED', dashId)).toBe(1);
  });

  it('update', async () => {
    const snap = async () => ({ row: await prisma.dashboard.findUniqueOrThrow({ where: { id: dashId } }), audit: await auditCount('DASHBOARD_UPDATED', dashId) });
    await expectRolledBack('DASHBOARD_UPDATED', snap, () => authPut(app, `/api/dashboards/${dashId}`, tok, { title: `aam-dash-${S}-renamed` }));
    const res = await authPut(app, `/api/dashboards/${dashId}`, tok, { title: `aam-dash-${S}-renamed` });
    expect(res.statusCode, res.body).toBe(200);
    expect((await prisma.dashboard.findUniqueOrThrow({ where: { id: dashId } })).title).toBe(`aam-dash-${S}-renamed`);
    expect(await auditCount('DASHBOARD_UPDATED', dashId)).toBe(1);
  });

  it('add a widget', async () => {
    const snap = async () => prisma.dashboardWidget.count({ where: { dashboardId: dashId } });
    await expectRolledBack('DASHBOARD_WIDGET_CREATED', snap, () => authPost(app, `/api/dashboards/${dashId}/widgets`, tok, { widgetType: 'gauge', title: 'aam widget' }));
    const res = await authPost(app, `/api/dashboards/${dashId}/widgets`, tok, { widgetType: 'gauge', title: 'aam widget' });
    expect(res.statusCode, res.body).toBe(201);
    widgetId = res.json().id;
    expect(await snap()).toBe(1);
    expect(await auditCount('DASHBOARD_WIDGET_CREATED', widgetId)).toBe(1);
  });

  it('update a widget', async () => {
    const snap = async () => prisma.dashboardWidget.findUniqueOrThrow({ where: { id: widgetId } });
    await expectRolledBack('DASHBOARD_WIDGET_UPDATED', snap, () => authPut(app, `/api/dashboards/${dashId}/widgets/${widgetId}`, tok, { title: 'aam widget 2' }));
    const res = await authPut(app, `/api/dashboards/${dashId}/widgets/${widgetId}`, tok, { title: 'aam widget 2' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await snap()).title).toBe('aam widget 2');
    expect(await auditCount('DASHBOARD_WIDGET_UPDATED', widgetId)).toBe(1);
  });

  it('assign', async () => {
    const snap = async () => ({ n: await prisma.dashboardAssignment.count({ where: { dashboardId: dashId } }), audit: await auditCount('DASHBOARD_ASSIGNED', dashId) });
    await expectRolledBack('DASHBOARD_ASSIGNED', snap, () => authPost(app, `/api/dashboards/${dashId}/assign`, tok, { assigneeType: 'USER', userId: saId }));
    const res = await authPost(app, `/api/dashboards/${dashId}/assign`, tok, { assigneeType: 'USER', userId: saId });
    expect(res.statusCode, res.body).toBe(201);
    expect(await snap()).toEqual({ n: 1, audit: 1 });
  });

  it('delete (soft)', async () => {
    const snap = async () => ({ row: await prisma.dashboard.findUniqueOrThrow({ where: { id: dashId } }), audit: await auditCount('DASHBOARD_DELETED', dashId) });
    await expectRolledBack('DASHBOARD_DELETED', snap, () => authDelete(app, `/api/dashboards/${dashId}`, tok));
    const res = await authDelete(app, `/api/dashboards/${dashId}`, tok);
    expect(res.statusCode, res.body).toBe(200);
    expect(await snap()).toMatchObject({ row: { isActive: false }, audit: 1 });
  });
});

describe('notification rules: each change and its audit row commit together', () => {
  const name = `aam-rule-${S}`;
  let ruleId = '';
  const rule = () => prisma.notificationRule.findUniqueOrThrow({ where: { id: ruleId }, include: { recipients: true } });

  it('create', async () => {
    // SYSTEM_ERROR, inactive, no channel: the rule never fires while it exists.
    const body = { name, eventTypes: ['SYSTEM_ERROR'], isActive: false, inAppEnabled: false, recipients: [{ recipientType: 'ROLE', roleValue: 'ADMIN' }] };
    const snap = async () => prisma.notificationRule.count({ where: { name } });
    await expectRolledBack('NOTIFICATION_RULE_CREATED', snap, () => authPost(app, '/api/notification-rules', tok, body, PW));
    expect(await prisma.notificationRuleRecipient.count({ where: { rule: { name } } })).toBe(0);
    const res = await authPost(app, '/api/notification-rules', tok, body, PW);
    expect(res.statusCode, res.body).toBe(200);
    ruleId = res.json().id;
    owned.rules.push(ruleId);
    expect((await rule()).recipients).toHaveLength(1);
    expect(await auditCount('NOTIFICATION_RULE_CREATED', ruleId)).toBe(1);
  });

  it('update (rule + recipients)', async () => {
    const body = { name: `${name}-renamed`, recipients: [] };
    const snap = async () => ({ rule: await rule(), audit: await auditCount('NOTIFICATION_RULE_UPDATED', ruleId) });
    await expectRolledBack('NOTIFICATION_RULE_UPDATED', snap, () => authPut(app, `/api/notification-rules/${ruleId}`, tok, body, PW));
    const res = await authPut(app, `/api/notification-rules/${ruleId}`, tok, body, PW);
    expect(res.statusCode, res.body).toBe(200);
    expect(await snap()).toMatchObject({ rule: { name: `${name}-renamed`, recipients: [] }, audit: 1 });
  });

  it('toggle', async () => {
    const snap = async () => ({ rule: await rule(), audit: await auditCount('NOTIFICATION_RULE_UPDATED', ruleId) });
    await expectRolledBack('NOTIFICATION_RULE_UPDATED', snap, () => authPut(app, `/api/notification-rules/${ruleId}/toggle`, tok, undefined, PW));
    expect((await rule()).isActive).toBe(false);
    const res = await authPut(app, `/api/notification-rules/${ruleId}/toggle`, tok, undefined, PW);
    expect(res.statusCode, res.body).toBe(200);
    expect(await snap()).toMatchObject({ rule: { isActive: true }, audit: 2 });
  });

  it('delete', async () => {
    const snap = async () => ({ n: await prisma.notificationRule.count({ where: { id: ruleId } }), audit: await auditCount('NOTIFICATION_RULE_DELETED', ruleId) });
    await expectRolledBack('NOTIFICATION_RULE_DELETED', snap, () => authDelete(app, `/api/notification-rules/${ruleId}`, tok, PW));
    const res = await authDelete(app, `/api/notification-rules/${ruleId}`, tok, PW);
    expect(res.statusCode, res.body).toBe(200);
    expect(await snap()).toEqual({ n: 0, audit: 1 });
  });
});

describe('notification settings: a save and its audit row commit together', () => {
  it.each([
    ['email', 'notification-email', 'UPDATE_EMAIL_CONFIG', { fromName: `aam-${S}` }],
    ['sms', 'notification-sms', 'UPDATE_SMS_CONFIG', { senderId: `aam${S}` }],
  ] as const)('%s', async (path, key, action, body) => {
    await withConfigRowRestored(key, async () => {
      const marker = await maxChain();
      const snap = async () => ({
        row: await configRow(key),
        audit: await prisma.auditTrail.count({ where: { action, targetId: key, chainPosition: { gt: marker } } }),
      });
      await expectRolledBack(action, snap, () => authPut(app, `/api/notification-settings/${path}`, tok, body, PW));
      const res = await authPut(app, `/api/notification-settings/${path}`, tok, body, PW);
      expect(res.statusCode, res.body).toBe(200);
      const after = await snap();
      expect(after.row?.configValue).toMatchObject(body);
      expect(after.audit).toBe(1);
    });
  });
});

describe('help articles: each change and its audit row commit together', () => {
  const key = `aam-${S}-a`;
  let id = '';
  const article = () => prisma.helpArticle.findUniqueOrThrow({ where: { id } });
  const versions = () => prisma.helpArticleVersion.count({ where: { helpArticleId: id } });

  it('create (article + first version)', async () => {
    const body = { key, title: 'Aam article', content: 'Body', category: 'Aam' };
    const snap = async () => ({
      n: await prisma.helpArticle.count({ where: { key } }),
      v: await prisma.helpArticleVersion.count({ where: { helpArticle: { key } } }),
    });
    await expectRolledBack('HELP_ARTICLE_CREATED', snap, () => authPost(app, '/api/help', tok, body, PW));
    const res = await authPost(app, '/api/help', tok, body, PW);
    expect(res.statusCode, res.body).toBe(201);
    id = res.json().id;
    owned.help.push(id);
    expect(await versions()).toBe(1);
    expect(await auditCount('HELP_ARTICLE_CREATED', id)).toBe(1);
  });

  it('update (article + new version)', async () => {
    const snap = async () => ({ a: await article(), v: await versions() });
    await expectRolledBack('HELP_ARTICLE_UPDATED', snap, () => authPut(app, `/api/help/${id}`, tok, { title: 'Aam article 2' }, PW));
    const res = await authPut(app, `/api/help/${id}`, tok, { title: 'Aam article 2' }, PW);
    expect(res.statusCode, res.body).toBe(200);
    expect(await snap()).toMatchObject({ a: { title: 'Aam article 2', currentVersion: 2 }, v: 2 });
    expect(await auditCount('HELP_ARTICLE_UPDATED', id)).toBe(1);
  });

  it('delete (soft)', async () => {
    const snap = async () => ({ a: await article(), audit: await auditCount('HELP_ARTICLE_DELETED', id) });
    await expectRolledBack('HELP_ARTICLE_DELETED', snap, () => authDelete(app, `/api/help/${id}`, tok, PW));
    const res = await authDelete(app, `/api/help/${id}`, tok, PW);
    expect(res.statusCode, res.body).toBe(200);
    expect(await snap()).toMatchObject({ a: { isActive: false }, audit: 1 });
  });
});

describe('user groups: each change and its audit row commit together', () => {
  const name = `aam-grp-${S}`;
  let id = '';
  const group = () => prisma.userGroup.findUniqueOrThrow({ where: { id } });

  it('create', async () => {
    const snap = async () => prisma.userGroup.count({ where: { name } });
    await expectRolledBack('USER_GROUP_CREATED', snap, () => authPost(app, '/api/user-groups', tok, { name }, PW));
    const res = await authPost(app, '/api/user-groups', tok, { name }, PW);
    expect(res.statusCode, res.body).toBe(200);
    id = res.json().id;
    owned.groups.push(id);
    expect(await auditCount('USER_GROUP_CREATED', id)).toBe(1);
  });

  it('update', async () => {
    const snap = async () => ({ g: await group(), audit: await auditCount('USER_GROUP_UPDATED', id) });
    await expectRolledBack('USER_GROUP_UPDATED', snap, () => authPut(app, `/api/user-groups/${id}`, tok, { name: `${name}-2` }, PW));
    const res = await authPut(app, `/api/user-groups/${id}`, tok, { name: `${name}-2` }, PW);
    expect(res.statusCode, res.body).toBe(200);
    expect(await snap()).toMatchObject({ g: { name: `${name}-2` }, audit: 1 });
  });

  it('add members', async () => {
    const snap = async () => ({ n: await prisma.userGroupMember.count({ where: { groupId: id } }), audit: await auditCount('USER_GROUP_MEMBERS_ADDED', id) });
    await expectRolledBack('USER_GROUP_MEMBERS_ADDED', snap, () => authPost(app, `/api/user-groups/${id}/members`, tok, { userIds: [saId] }, PW));
    const res = await authPost(app, `/api/user-groups/${id}/members`, tok, { userIds: [saId] }, PW);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ success: true, added: 1 });
    expect(await snap()).toEqual({ n: 1, audit: 1 });
  });
});

describe('LDAP: the settings save and its audit row commit together', () => {
  it('PUT /api/ldap/config', async () => {
    await withConfigRowRestored('ldap', async () => {
      // This file never enables LDAP (an enabled row would send unknown-user
      // logins of every suite to a directory bind).
      expect(((await configRow('ldap'))?.configValue as Record<string, unknown> | undefined)?.enabled ?? false).toBe(false);
      const body = { searchBase: `ou=aam${S},dc=test` };
      const marker = await maxChain();
      const snap = async () => ({
        row: await configRow('ldap'),
        audit: await prisma.auditTrail.count({ where: { action: 'LDAP_CONFIG_UPDATED', chainPosition: { gt: marker } } }),
      });
      await expectRolledBack('LDAP_CONFIG_UPDATED', snap, () => authPut(app, '/api/ldap/config', tok, body, PW));
      const res = await authPut(app, '/api/ldap/config', tok, body, PW);
      expect(res.statusCode, res.body).toBe(200);
      const after = await snap();
      expect(after.row?.configValue).toMatchObject({ searchBase: body.searchBase });
      expect((after.row?.configValue as Record<string, unknown>).enabled ?? false).toBe(false);
      expect(after.audit).toBe(1);
    });
  });
});

describe('LDAP provisioning + attribute sync: no account change without its audit row', () => {
  const uname = `aamldap${S}`.toLowerCase();
  const cfg = { enabled: true, roleMappings: [{ ldapGroup: 'QA', role: 'SUPERVISOR' }], defaultRole: 'OPERATOR', syncAttributes: true } as any;
  const result = (groups: string[], email = '') =>
    ({ success: true as const, userDn: 'cn=aam,ou=users,dc=test', attributes: { fullName: 'Aam Ldap', email, department: 'QA' }, groups });

  it('provisionUser: a failed USER_CREATED leaves no account; a working one writes exactly one row', async () => {
    failOn.add('USER_CREATED');
    await expect(ldapService.provisionUser(uname, result(['CN=QA,OU=Groups,DC=test']) as any, cfg)).rejects.toThrow('simulated: the USER_CREATED audit write failed');
    failOn.delete('USER_CREATED');
    expect(await prisma.user.findUnique({ where: { username: uname } })).toBeNull();

    const u = await ldapService.provisionUser(uname, result(['CN=QA,OU=Groups,DC=test']) as any, cfg);
    owned.users.push(u.id);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({ role: 'SUPERVISOR', authSource: 'ldap' });
    expect(await auditCount('USER_CREATED', u.id)).toBe(1);
  });

  it('syncUserAttributes: a failed USER_UPDATED leaves the account (role included) as it was', async () => {
    const id = (await prisma.user.findUniqueOrThrow({ where: { username: uname } })).id;
    const snap = async () => ({ user: await prisma.user.findUniqueOrThrow({ where: { id } }), audit: await auditCount('USER_UPDATED', id) });
    const before = await snap();
    failOn.add('USER_UPDATED');
    // No QA group any more -> the mapping would demote SUPERVISOR to OPERATOR.
    await expect(ldapService.syncUserAttributes(id, result([], 'aam@test.local') as any, cfg)).rejects.toThrow('simulated: the USER_UPDATED audit write failed');
    failOn.delete('USER_UPDATED');
    expect(await snap()).toEqual(before);

    await ldapService.syncUserAttributes(id, result([], 'aam@test.local') as any, cfg);
    expect(await snap()).toMatchObject({ user: { role: 'OPERATOR', email: 'aam@test.local' }, audit: 1 });
  });
});
