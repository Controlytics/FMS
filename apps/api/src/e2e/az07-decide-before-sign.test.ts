/**
 * AZ-07 (security audit 2026-12-10): a decision that will be refused must be refused BEFORE the electronic
 * signature (D03-09 "validate before you sign"). Report reviews, stage approvals and admin requests verified the
 * password (REAUTH_SUCCESS, an electronic signature linked to nothing) and only then refused a decision on the
 * caller's own report or stage, another role's approval, a decided row, a missing or higher-ranked account.
 *
 * Every case sends the CORRECT password with a decision the route refuses, and asserts the refusal code, that the
 * row is untouched, and that this file's user has NO REAUTH_SUCCESS / REAUTH_FAILED row. Report-review and stage
 * decisions are always signed (enforceReauthAlways); the admin-request gate is switched on for this file's role
 * (addReauth), with a positive control proving it is live.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import reportReviewRoutes from '../modules/report-reviews/routes.js';
import stageApprovalRoutes from '../modules/stage-approvals/routes.js';
import adminRequestRoutes from '../modules/admin-requests/routes.js';
import {
  runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, addReauth, removeReauth, cleanupAll, type ReauthGrant,
} from './support/owned-fixtures.js';
import { validUserId } from '../modules/users/__tests__/support/cva-fixtures.js';

const SUF = runSuffix();
const USER = `az07_u_${SUF}`.toLowerCase();
const PW = 'Az07User@2026x';
const ROLE = `AZ07_${SUF}`.slice(0, 20);
const SA_TARGET = `az07_sa_${SUF}`.toLowerCase();
const LOW_TARGET = `az07_lo_${SUF}`.toLowerCase();
// WAPT-07 (2026-12-16): an account of the approver's own rank is out of reach. ROLE ranks 2; LOW_TARGET holds ROLE_LOW
// (1, below it); PEER_TARGET holds ROLE itself (a peer, refused).
const ROLE_LOW = `AZ07L_${SUF}`.slice(0, 20);
const PEER_TARGET = `az07_pe_${SUF}`.toLowerCase();

let app: FastifyInstance;
let tok = '';
let userId = '';
const OTHER = randomUUID(); // someone else (generator / reviewer / performer)
const userIds: string[] = [];
const reviewIds: string[] = [];
const approvalIds: string[] = [];
const requestIds: string[] = [];
let grants: ReauthGrant = [];
let base = 0;

const post = (url: string, payload: Record<string, unknown>, password: string | null = PW) => app.inject({
  method: 'POST', url, payload,
  headers: { authorization: `Bearer ${tok}`, ...(password ? { 'x-reauth-password': password } : {}) },
});
const allSignatures = () => prisma.auditTrail.count({
  where: { userId: USER, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
// Signature rows written by THIS test only (each case stands on its own, also on the old code).
const signatures = async () => (await allSignatures()) - base;
beforeEach(async () => { base = await allSignatures(); });

async function review(data: Record<string, unknown>) {
  const r = await prisma.reportReview.create({
    data: { reportType: 'audit-trail', title: `AZ-07 ${SUF}`, dataSnapshot: {}, generatedBy: OTHER, generatedByName: 'other', ...data } as any,
  });
  reviewIds.push(r.id);
  return r.id;
}
async function approval(data: Record<string, unknown>) {
  const r = await prisma.cleaningStageApproval.create({
    data: {
      cycleId: randomUUID(), filterId: randomUUID(), stageKey: 'WASH_OUT', approverRole: ROLE, rejectToStateKey: 'WASH_IN',
      detailsSnapshot: {}, requestedBy: OTHER, requestedByName: 'other', ...data,
    } as any,
  });
  approvalIds.push(r.id);
  return r.id;
}
async function request(requestType: string, requestData: Record<string, unknown>) {
  const r = await prisma.adminRequest.create({ data: { requestType, requesterName: 'AZ-07', requestData } as any });
  requestIds.push(r.id);
  return r.id;
}

beforeAll(async () => {
  app = await buildApp([
    { prefix: '/api/report-reviews', plugin: reportReviewRoutes },
    { prefix: '/api/stage-approvals', plugin: stageApprovalRoutes },
    { prefix: '/api/admin-requests', plugin: adminRequestRoutes },
  ]);
  await createRole(ROLE, ['REPORT_REVIEW', 'REPORT_APPROVE', 'STAGE_APPROVAL_DECIDE', 'ADMIN_REQUEST_APPROVE', 'USER_READ'], 2);
  await createRole(ROLE_LOW, ['USER_READ'], 1);
  userId = await createUser(USER, ROLE, PW);
  userIds.push(userId, await createUser(SA_TARGET, 'SUPER_ADMIN', 'Az07Target@2026x'), await createUser(LOW_TARGET, ROLE_LOW, 'Az07Low@2026x'),
    await createUser(PEER_TARGET, ROLE, 'Az07Peer@2026x'));
  await prisma.user.updateMany({ where: { username: { in: [LOW_TARGET, PEER_TARGET] } }, data: { status: 'DISABLED' } });
  grants = await addReauth([['APPROVE_ADMIN_REQUEST', ROLE]]);
  tok = await login(app, USER, PW);
}, 60_000);

afterAll(async () => {
  await cleanupAll([
    ['reauth', () => removeReauth(grants)],
    ['report reviews', () => prisma.reportReview.deleteMany({ where: { id: { in: reviewIds } } })],
    ['stage approvals', () => prisma.cleaningStageApproval.deleteMany({ where: { id: { in: approvalIds } } })],
    ['admin requests', () => prisma.adminRequest.deleteMany({ where: { id: { in: requestIds } } })],
    ['users', () => deleteUsers(userIds)],
    ['roles', () => deleteRoles([ROLE, ROLE_LOW])],
    ['app', async () => { await app?.close(); }],
  ]);
}, 60_000);

describe('AZ-07: report reviews refuse before the signature', () => {
  it.each([
    ['the caller generated it', { generatedBy: 'SELF', assigneeRole: ROLE }, 'review', { action: 'reject' }, 403, 'SELF_REVIEW'],
    ['it is assigned to another role', { assigneeRole: 'QA' }, 'review', { action: 'reject' }, 403, 'NOT_ASSIGNEE'],
    ['it is no longer awaiting review', { status: 'APPROVED', assigneeRole: ROLE }, 'review', { action: 'reject' }, 400, 'INVALID_STATUS'],
    ['it is sent on with no approver', { assigneeRole: ROLE }, 'review', { action: 'approve' }, 400, 'ASSIGNEE_REQUIRED'],
    ['the caller reviewed it', { status: 'PENDING_APPROVAL', reviewedBy: 'SELF', assigneeRole: ROLE }, 'approve', { action: 'approve' }, 403, 'SELF_APPROVE'],
    ['it is not awaiting approval', { status: 'PENDING_REVIEW', assigneeRole: ROLE }, 'approve', { action: 'approve' }, 400, 'INVALID_STATUS'],
  ] as const)('%s', async (_l, row, step, body, status, code) => {
    const data: Record<string, unknown> = { ...row };
    for (const k of ['generatedBy', 'reviewedBy']) if (data[k] === 'SELF') data[k] = userId;
    const id = await review(data);
    const before = await prisma.reportReview.findUnique({ where: { id } });
    const res = await post(`/api/report-reviews/${id}/${step}`, { ...body, remarks: 'AZ-07 probe' });
    expect([res.statusCode, res.json().error]).toEqual([status, code]);
    expect(await prisma.reportReview.findUnique({ where: { id } })).toEqual(before);
    expect(await signatures()).toBe(0);
  });

  it('an unknown report is 404 before the signature', async () => {
    const res = await post(`/api/report-reviews/${randomUUID()}/review`, { action: 'reject', remarks: 'AZ-07 probe' });
    expect([res.statusCode, res.json().error]).toEqual([404, 'NOT_FOUND']);
    expect(await signatures()).toBe(0);
  });
});

describe('AZ-07: stage approvals refuse before the signature', () => {
  it.each([
    ['another role decides it', { approverRole: 'QA' }, 'approve', 403, 'WRONG_APPROVER_ROLE'],
    ['the caller performed the stage (approve)', { requestedBy: 'SELF' }, 'approve', 403, 'SELF_APPROVAL_FORBIDDEN'],
    ['the caller performed the stage (reject)', { requestedBy: 'SELF' }, 'reject', 403, 'SELF_APPROVAL_FORBIDDEN'],
    ['it is already decided', { status: 'APPROVED' }, 'reject', 400, 'INVALID_STATUS'],
  ] as const)('%s', async (_l, row, step, status, code) => {
    const data: Record<string, unknown> = { ...row };
    if (data.requestedBy === 'SELF') data.requestedBy = userId;
    const id = await approval(data);
    const before = await prisma.cleaningStageApproval.findUnique({ where: { id } });
    const res = await post(`/api/stage-approvals/${id}/${step}`, { remarks: 'AZ-07 probe' });
    expect([res.statusCode, res.json().error]).toEqual([status, code]);
    expect(await prisma.cleaningStageApproval.findUnique({ where: { id } })).toEqual(before);
    expect(await signatures()).toBe(0);
  });

  it('a bulk decision with nothing it may decide answers per item, without the signature', async () => {
    const other = await approval({ approverRole: 'QA' });
    const own = await approval({ requestedBy: userId });
    const ghost = randomUUID();
    const res = await post('/api/stage-approvals/bulk-decide', { ids: [other, own, ghost], action: 'approve', remarks: 'AZ-07 probe' });
    expect(res.statusCode).toBe(200);
    expect(res.json().results.map((r: { id: string; status: string; error?: { code: string } }) => [r.id, r.status, r.error?.code])).toEqual([
      [other, 'failed', 'WRONG_APPROVER_ROLE'], [own, 'failed', 'SELF_APPROVAL_FORBIDDEN'], [ghost, 'failed', 'NOT_FOUND'],
    ]);
    expect(await prisma.cleaningStageApproval.count({ where: { id: { in: [other, own] }, status: 'PENDING' } })).toBe(2);
    expect(await signatures()).toBe(0);
  });

  it('an unknown approval is 404 before the signature', async () => {
    const res = await post(`/api/stage-approvals/${randomUUID()}/approve`, { remarks: 'AZ-07 probe' });
    expect([res.statusCode, res.json().error]).toEqual([404, 'NOT_FOUND']);
    expect(await signatures()).toBe(0);
  });
});

describe('AZ-07: admin requests refuse before the signature', () => {
  it('the gate is live for this role (positive control: a decidable request asks for the password)', async () => {
    const id = await request('ENABLE_ACCOUNT', { username: LOW_TARGET });
    const res = await post(`/api/admin-requests/${id}/process`, { action: 'approve', adminRemarks: 'AZ-07 control' }, null);
    expect([res.statusCode, res.json().error]).toEqual([401, 'REAUTH_REQUIRED']);
    expect((await prisma.adminRequest.findUnique({ where: { id } }))?.status).toBe('PENDING');
  });

  // '<valid>' = a User ID the live User ID rule accepts, so a CREATE_USER case is refused for its ROLE, not its
  // User ID; the message proves which rule refused it.
  it.each([
    ['Enable a higher-ranked account', 'ENABLE_ACCOUNT', { username: SA_TARGET }, 403, 'FORBIDDEN', /./],
    ['Disable a higher-ranked account', 'DISABLE_ACCOUNT', { username: SA_TARGET }, 403, 'FORBIDDEN', /./],
    ['Unlock a higher-ranked account', 'UNLOCK', { username: SA_TARGET }, 403, 'FORBIDDEN', /./],
    // WAPT-07: an account of the approver's OWN rank is out of reach too (one ADMIN taking over another).
    ['Enable a same-rank account (WAPT-07)', 'ENABLE_ACCOUNT', { username: PEER_TARGET }, 403, 'FORBIDDEN', /Only a higher role/],
    ['Reset the password of a same-rank account (WAPT-07)', 'FORGOT_PASSWORD', { username: PEER_TARGET }, 403, 'FORBIDDEN', /Only a higher role/],
    ['Unlock an account that does not exist', 'UNLOCK', { username: `nobody_${SUF}` }, 404, 'NOT_FOUND', /./],
    ['Reset the password of a higher-ranked account', 'FORGOT_PASSWORD', { username: SA_TARGET }, 403, 'FORBIDDEN', /./],
    ['Reset the password of an account that does not exist', 'FORGOT_PASSWORD', { username: `nobody_${SUF}` }, 404, 'NOT_FOUND', /./],
    ['Create an account with a role above the approver', 'CREATE_USER', { username: '<valid>', fullName: 'AZ07 New', requestedRole: 'SUPER_ADMIN', department: 'QA' }, 403, 'FORBIDDEN', /Cannot create users with role SUPER_ADMIN/],
    ['Create an account with a role that does not exist', 'CREATE_USER', { username: '<valid>', fullName: 'AZ07 New', requestedRole: `NO_ROLE_${SUF}`, department: 'QA' }, 400, 'VALIDATION_ERROR', /does not exist or is inactive/],
    ['Create an account with no role', 'CREATE_USER', { username: '<valid>', fullName: 'AZ07 New', department: 'QA' }, 400, 'VALIDATION_ERROR', /missing requested role/],
    ['Create an account whose User ID is taken', 'CREATE_USER', { username: USER, fullName: 'AZ07 New', requestedRole: ROLE, department: 'QA' }, 400, 'VALIDATION_ERROR', /already taken/],
  ] as const)('%s', async (_l, type, data, status, code, message) => {
    const body: Record<string, unknown> = { ...data };
    if (body.username === '<valid>') body.username = await validUserId();
    const id = await request(type, body);
    const res = await post(`/api/admin-requests/${id}/process`, { action: 'approve', adminRemarks: 'AZ-07 probe' });
    expect([res.statusCode, res.json().error]).toEqual([status, code]);
    expect(res.json().message).toMatch(message);
    expect((await prisma.adminRequest.findUnique({ where: { id } }))?.status).toBe('PENDING');
    expect(await signatures()).toBe(0);
  });

  it('nothing was created or changed by the refused requests', async () => {
    expect(await prisma.user.count({ where: { createdBy: USER } })).toBe(0);
    expect((await prisma.user.findUnique({ where: { username: SA_TARGET } }))?.status).toBe('ENABLED');
    expect((await prisma.user.findUnique({ where: { username: PEER_TARGET } }))?.status).toBe('DISABLED');
  });
});
