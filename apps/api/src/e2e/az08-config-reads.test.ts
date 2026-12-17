/**
 * AZ-08 (security audit 2026-12-10): a config read follows the page that shows it.
 *
 *  - The lists edited on SUPER_ADMIN-only pages are SUPER_ADMIN-only (they were CONFIG_READ, so every ADMIN read
 *    them: the full re-auth policy, the configuration access matrix, report identity, signatories, ...).
 *  - The Roles & Access reads (roles, roles/:role, users/:userId) follow ROLE_MANAGE, the guard of that page and of
 *    its saves. The full re-auth policy (action-reauth) is SUPER_ADMIN only since WAPT-20 (2026-12-16, #89): its Re-auth
 *    tab is shown to the Super Admin only.
 *  - users/:userId, read or saved by anyone but a Super Admin: an account the user list hides is 404, a
 *    higher-ranked one 403; the save refuses BEFORE its always-on signature (no REAUTH_* row).
 *  - Every read the app needs for every role (`*\/current`, `/resolved`, `/my-*`, `/check`) stays open.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { buildApp, authGet, authPut } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import {
  runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, cleanupAll,
} from './support/owned-fixtures.js';

const SUF = runSuffix();
const PW = 'Az08User@2026x';
const R_READER = `AZ08_RD_${SUF}`.slice(0, 20);
const R_RM = `AZ08_RM_${SUF}`.slice(0, 20);
const R_HIGH = `AZ08_HI_${SUF}`.slice(0, 20);
const R_PLAIN = `AZ08_PL_${SUF}`.slice(0, 20);
const U = (t: string) => `az08_${t}_${SUF}`.toLowerCase();

let app: FastifyInstance;
const tok: Record<'sa' | 'reader' | 'rm' | 'plain', string> = { sa: '', reader: '', rm: '', plain: '' };
const id: Record<'sa' | 'peer' | 'high' | 'admin' | 'low', string> = { sa: '', peer: '', high: '', admin: '', low: '' };
const userIds: string[] = [];

/** Reads edited on SUPER_ADMIN-only pages. */
const SA_ONLY = [
  '/api/config/access-matrix', '/api/config/audit-templates', '/api/config/cleaning-profile-assignment',
  '/api/config/export-options', '/api/config/report-page-titles', '/api/config/report-signatories',
  '/api/config/pm-schedule-filters', '/api/config/replacement-schedule-filters',
  '/api/config/pagination', '/api/config/export-limit', '/api/config/backup-format',
  // WAPT-20 (2026-12-16): was a ROLE_MANAGE read (below).
  '/api/config/action-reauth',
];
/** Reads of Config -> Roles & Access (ROLE_MANAGE). */
const roleManageReads = () => [
  '/api/config/roles', `/api/config/roles/${R_RM}`, `/api/config/users/${id.low}`,
];
/** Reads every signed-in role needs. */
const OPEN = [
  'ahu-completion-process', 'ahu-state-approval', 'approved-record-edit', 'audit-templates', 'backup-format',
  'block-change-approval', 'cleaning-profile-assignment', 'dashboard-cards', 'datetime', 'export-limit',
  'export-options', 'fcr-approval', 'field-ids', 'offline-cache', 'pagination', 'password-policy',
  'pm-schedule-filters', 'replacement-schedule-filters', 'report-labels', 'report-page-titles',
].map((k) => `/api/config/${k}/current`).concat([
  '/api/config/report-signatories/resolved', '/api/config/access-matrix/my-modules', '/api/config/my-config',
  '/api/config/action-reauth/my-actions', '/api/config/action-reauth/check?action=UPDATE_USER',
  '/api/config/tablet-access/my-features',
]);

const signatures = (username: string) => prisma.auditTrail.count({
  where: { userId: username, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
const statusOf = async (url: string, token: string) => [url, (await authGet(app, url, token)).statusCode];

beforeAll(async () => {
  app = await buildApp();
  await createRole(R_READER, ['CONFIG_READ', 'CONFIG_UPDATE']);
  await createRole(R_RM, ['ROLE_MANAGE', 'CONFIG_READ']);
  await createRole(R_HIGH, []);
  await prisma.role.update({ where: { name: R_HIGH }, data: { hierarchyLevel: 3 } }); // above R_RM
  // WAPT-07 (2026-12-16): a peer of the same rank is out of reach, so R_RM ranks 2, above R_PLAIN (1, the allowed
  // target `low`) and below R_HIGH (3). `peer` (also R_RM) is now a REFUSED target.
  await prisma.role.update({ where: { name: R_RM }, data: { hierarchyLevel: 2 } });
  await createRole(R_PLAIN, []);
  userIds.push(id.sa = await createUser(U('sa'), 'SUPER_ADMIN', PW));
  userIds.push(await createUser(U('rd'), R_READER, PW));
  userIds.push(await createUser(U('rm'), R_RM, PW));
  userIds.push(id.low = await createUser(U('pl'), R_PLAIN, PW));
  userIds.push(id.peer = await createUser(U('peer'), R_RM, PW));
  userIds.push(id.high = await createUser(U('high'), R_HIGH, PW));
  userIds.push(id.admin = await createUser(U('adm'), 'ADMIN', PW));
  tok.sa = await login(app, U('sa'), PW);
  tok.reader = await login(app, U('rd'), PW);
  tok.rm = await login(app, U('rm'), PW);
  tok.plain = await login(app, U('pl'), PW);
}, 60_000);

afterAll(async () => {
  await cleanupAll([
    ['user configs', () => prisma.userConfig.deleteMany({ where: { userId: { in: userIds } } })],
    ['users', () => deleteUsers(userIds)],
    ['roles', () => deleteRoles([R_READER, R_RM, R_HIGH, R_PLAIN])],
    ['app', async () => { await app?.close(); }],
  ]);
}, 60_000);

describe('AZ-08: config reads follow their page', () => {
  it('a config reader (CONFIG_READ, the ADMIN shape) is refused every SUPER_ADMIN-page and Roles & Access read', async () => {
    const urls = [...SA_ONLY, ...roleManageReads()];
    const got = await Promise.all(urls.map((u) => statusOf(u, tok.reader)));
    expect(got).toEqual(urls.map((u) => [u, 403]));
  });

  it('a Super Admin reads all of them', async () => {
    const urls = [...SA_ONLY, ...roleManageReads(), `/api/config/users/${id.sa}`];
    const got = await Promise.all(urls.map((u) => statusOf(u, tok.sa)));
    expect(got).toEqual(urls.map((u) => [u, 200]));
  });

  it('a ROLE_MANAGE holder reads Roles & Access, and none of the SUPER_ADMIN-page reads', async () => {
    const rm = roleManageReads();
    expect(await Promise.all(rm.map((u) => statusOf(u, tok.rm)))).toEqual(rm.map((u) => [u, 200]));
    expect(await Promise.all(SA_ONLY.map((u) => statusOf(u, tok.rm)))).toEqual(SA_ONLY.map((u) => [u, 403]));
  });

  it("a user's overrides: hidden accounts are 404 and higher-ranked ones 403 for a ROLE_MANAGE holder", async () => {
    const answer = async (uid: string) => {
      const r = await authGet(app, `/api/config/users/${uid}`, tok.rm);
      return [r.statusCode, r.json().error];
    };
    expect(await answer(id.sa)).toEqual([404, 'NOT_FOUND']);
    expect(await answer(id.admin)).toEqual([404, 'NOT_FOUND']);
    expect(await answer(id.high)).toEqual([403, 'FORBIDDEN']);
    // WAPT-07: a peer of the same rank too.
    expect(await answer(id.peer)).toEqual([403, 'FORBIDDEN']);
    // An unknown id still answers the defaults (nothing to hide).
    expect((await authGet(app, `/api/config/users/${randomUUID()}`, tok.rm)).statusCode).toBe(200);
  });

  it("saving a refused user's overrides costs no signature, and writes nothing", async () => {
    const body = { sidebarItems: ['home'], reason: 'AZ-08 probe of the save' };
    const before = await signatures(U('rm'));
    for (const [uid, status, code] of [
      [id.sa, 404, 'NOT_FOUND'], [id.admin, 404, 'NOT_FOUND'], [id.high, 403, 'FORBIDDEN'], [id.peer, 403, 'FORBIDDEN'],
      [randomUUID(), 404, 'NOT_FOUND'],
    ] as const) {
      const res = await authPut(app, `/api/config/users/${uid}`, tok.rm, body, PW);
      expect([uid, res.statusCode, res.json().error]).toEqual([uid, status, code]);
    }
    expect(await signatures(U('rm'))).toBe(before);
    expect(await prisma.userConfig.count({ where: { userId: { in: [id.sa, id.admin, id.high, id.peer] } } })).toBe(0);
  });

  it('the save is live for an allowed target (positive control: signed, stored)', async () => {
    const before = await signatures(U('rm'));
    const res = await authPut(app, `/api/config/users/${id.low}`, tok.rm, { sidebarItems: ['home'], reason: 'AZ-08 control save' }, PW);
    expect(res.statusCode).toBe(200);
    expect(await signatures(U('rm'))).toBe(before + 1);
    expect((await prisma.userConfig.findUnique({ where: { userId: id.low } }))?.sidebarItems).toEqual(['home']);
  });

  it('every read the app needs for every role stays open to a role with no permissions', async () => {
    const got = await Promise.all(OPEN.map((u) => statusOf(u, tok.plain)));
    expect(got).toEqual(OPEN.map((u) => [u, 200]));
  });
});
