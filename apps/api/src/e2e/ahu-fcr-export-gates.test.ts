/**
 * AHU ON / OFF + FCR request histories (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md):
 * POST /api/audit/report-export-log accepts 'AHU State Requests' and 'FCR Requests'
 * and gates each on its PAGE's permissions (view, request or approve: whoever
 * sees the page may export what it shows), never on another module's.
 *
 * Throwaway custom roles: custom roles have no action-reauth entry, so a
 * permitted call answers 200 with no password. Real Fastify + auth + Prisma.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, loginAs } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { hashPassword } from '../lib/password.js';
import { invalidateRolePermsCache } from '../plugins/rbac.js';
import { REPORT_EXPORT_ACTIONS } from '@digilog/shared';
import { REPORT_EXPORT_NAMES } from '../modules/audit/routes.js';

const STAMP = Date.now();
const PASSWORD = 'QaAhuFcr@Test2026';
// role name → permissions (role columns are VarChar(20))
const ROLES = {
  [`QAXAHV${STAMP % 1e8}`]: ['AHU_STATE_VIEW'],
  [`QAXAHA${STAMP % 1e8}`]: ['AHU_STATE_APPROVE'],
  [`QAXFCR${STAMP % 1e8}`]: ['FCR_REQUEST'],
  [`QAXOTH${STAMP % 1e8}`]: ['ASSET_READ', 'AUDIT_READ', 'REPORT_EXPORT'],
} as const;
const [AHU_VIEW, AHU_APPROVE, FCR_REQ, OTHER] = Object.keys(ROLES);
const userOf = (roleName: string) => `qa_ahufcr_${roleName.slice(4, 6).toLowerCase()}_${STAMP}`;

let app: FastifyInstance;
const tokens: Record<string, string> = {};

const log = (roleName: string, reportType: string) => app.inject({
  method: 'POST', url: '/api/audit/report-export-log',
  headers: { authorization: `Bearer ${tokens[roleName]}` },
  payload: { reportType, format: 'PDF', recordCount: 0, period: 'All Time' },
});

describe('AHU / FCR request-history export gates', () => {
  beforeAll(async () => {
    app = await buildApp([]);
    const passwordHash = await hashPassword(PASSWORD);
    for (const [name, permissions] of Object.entries(ROLES)) {
      await prisma.role.create({ data: { name, displayName: name, hierarchyLevel: 1, permissions: [...permissions], createdBy: 'qa-ahufcr-test' } });
      await prisma.user.create({
        data: { username: userOf(name), fullName: name, passwordHash, role: name, status: 'ENABLED', forcePasswordChange: false, isTemporaryPassword: false, createdBy: 'qa-ahufcr-test' },
      });
    }
    invalidateRolePermsCache();
    for (const name of Object.keys(ROLES)) tokens[name] = await loginAs(app, userOf(name), PASSWORD);
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({ where: { username: { in: Object.keys(ROLES).map(userOf) } }, select: { id: true } });
    const ids = users.map((u) => u.id);
    await prisma.session.deleteMany({ where: { userId: { in: ids } } });
    await prisma.passwordHistory.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.role.deleteMany({ where: { name: { in: Object.keys(ROLES) } } });
    invalidateRolePermsCache();
    await app?.close();
  });

  // The export-log route signs with REPORT_EXPORT_ACTIONS[name] ?? 'EXPORT_AUDIT_TRAIL':
  // a name without its own row is silently signed as an Audit Trail export.
  it('every report name the route accepts has its own export re-auth row, and no row is unreachable', () => {
    expect([...REPORT_EXPORT_NAMES].sort()).toEqual(Object.keys(REPORT_EXPORT_ACTIONS).sort());
    expect(REPORT_EXPORT_ACTIONS['AHU State Requests']).toBe('EXPORT_AHU_STATE_REQUESTS');
    expect(REPORT_EXPORT_ACTIONS['FCR Requests']).toBe('EXPORT_FCR_REQUESTS');
  });

  it('AHU_STATE_VIEW exports the AHU history, not the FCR one', async () => {
    expect((await log(AHU_VIEW, 'AHU State Requests')).statusCode).toBe(200);
    expect((await log(AHU_VIEW, 'FCR Requests')).statusCode).toBe(403);
  });

  it('an AHU approver (no VIEW constant) still exports the page it works on', async () => {
    expect((await log(AHU_APPROVE, 'AHU State Requests')).statusCode).toBe(200);
  });

  it('an FCR requester exports the FCR history, not the AHU one', async () => {
    expect((await log(FCR_REQ, 'FCR Requests')).statusCode).toBe(200);
    expect((await log(FCR_REQ, 'AHU State Requests')).statusCode).toBe(403);
  });

  it('other modules\' read / export permissions export neither', async () => {
    expect((await log(OTHER, 'AHU State Requests')).statusCode).toBe(403);
    expect((await log(OTHER, 'FCR Requests')).statusCode).toBe(403);
  });

  it('the signed row names the report', async () => {
    await log(AHU_VIEW, 'AHU State Requests');
    const row = await prisma.auditTrail.findFirst({
      where: { userId: userOf(AHU_VIEW), action: 'REPORT_GENERATED', targetType: 'AHU State Requests' },
      orderBy: { chainPosition: 'desc' },
    });
    expect(row).toBeTruthy();
  });
});
