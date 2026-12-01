/**
 * Remarks / reasons are mandatory on the cleaning path (operator decisions
 * 2026-12-01, D1: "wherever remarks and reason was there, all should be
 * mandatory ... all these should come in audit trail also").
 *
 *  - every stage write (/advance, /advance-with-checklist, bulk-operate) carries
 *    the operator's remark: blank / spaces / < 3 characters is 400
 *    REMARKS_REQUIRED BEFORE the signature (D03-09: no REAUTH_* row is written);
 *  - an offline replay without one is applied, REMARKS recorded in
 *    replayExemptGates (event + audit row), and only then does the generated
 *    "Dryer started for N minute(s)" text stand in for it;
 *  - the typed text lands in the audit row's own `reason` column: STATE_TRANSITION,
 *    CYCLE_STARTED (justification, block-change reason), BYPASS_DEVIATION,
 *    CYCLE_TERMINATED (+ cycle.terminationReason), FILTER_RETIRED,
 *    FILTER_REPLACED, BLOCK_CHANGE_REQUESTED / _APPROVED;
 *  - /retire and /replace take the trimmed rule (a single space used to pass);
 *  - GET /retirements says Retired vs Replaced and who retired it (full name);
 *  - block change: the request reason and the decision comment are required,
 *    checked before the signature; a CONFIRM-mode acknowledgement carries its
 *    reason on the start (blockChangeReason).
 *
 * The "no REAUTH row" assertions can fail: this file's role is put on the re-auth
 * policy of every action it drives, and the correct password is always sent, so a
 * check that ran AFTER the gate would leave a REAUTH_SUCCESS row behind.
 *
 * Owned fixtures (FoFixture). The cross-block mode is mocked (no shared
 * system_config row is written); the re-auth policy grants are this file's role
 * only and are removed afterwards. Pipelines avoid WASH_OUT / DRY_OUT, so the
 * shared stage-interlock row cannot engage; filters that complete or retire are
 * parented to no AHU, so the AHU-completion gate cannot either.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp, internalErrors, obtainOfflineGrant } from '../../../e2e/test-helper.js';
import { addReauth, removeReauth, type ReauthGrant } from '../../../e2e/support/owned-fixtures.js';
import { prisma } from '../../../lib/prisma.js';
import filterOperationsRoutes from '../routes.js';
import blockChangeRoutes from '../../block-change-requests/routes.js';
import { FoFixture } from './support/fo-fixtures.js';

const bc = vi.hoisted(() => ({ mode: 'CONFIRM' as 'NONE' | 'CONFIRM' | 'APPROVAL' }));
vi.mock('../../block-change-requests/block-change.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../block-change-requests/block-change.service.js')>();
  return { ...actual, blockChangeService: { ...actual.blockChangeService, getMode: async () => bc.mode } };
});

const fx = new FoFixture('FRM');
let app: FastifyInstance;
let OP = '';
let op: { id: string; username: string };
let op2: { id: string; username: string };
let sa: { id: string; username: string };
let opH: Record<string, string>;
let op2H: Record<string, string>;
let saH: Record<string, string>;
let grant = '';
let B1 = ''; let B2 = ''; let AHU1 = '';
let FP = ''; let FP_DRY = ''; let FP_BYP = ''; let FP_CL = ''; let CLQ = '';
let grants: ReauthGrant = [];

const REMARK = 'Washed per SOP-17';
// The password goes in the body AND the header: the block-change body schema is
// additionalProperties:false, so a body-only `_currentPassword` is stripped there.
const post = (url: string, payload: Record<string, unknown>, h = opH) =>
  app.inject({ method: 'POST', url, headers: { ...h, 'x-reauth-password': fx.password }, payload: { _currentPassword: fx.password, ...payload } });
const replay = (url: string, payload: Record<string, unknown>) =>
  app.inject({
    method: 'POST', url, headers: { ...opH, 'x-offline-replay-token': grant },
    payload: { offlinePerformedAt: new Date().toISOString(), clientOpId: randomUUID(), ...payload },
  });
const state = async (id: string, h = opH) => {
  const res = await app.inject({ method: 'GET', url: `/api/filters/${id}/current-state`, headers: h });
  expect(res.statusCode).toBe(200);
  return res.json();
};
const tape = async (id: string) => (await state(id)).tapeVersion as number;
const start = async (id: string, body: Record<string, unknown> = {}) => {
  const res = await post(`/api/filters/${id}/start-cycle`, { cleaningReasonKey: 'ROUTINE', ...body });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string };
};
/** REAUTH_SUCCESS / REAUTH_FAILED rows a user has written since `since`. */
const signatures = (username: string, since: Date) => prisma.auditTrail.count({
  where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
const lastAudit = (action: string, targetId: string) =>
  prisma.auditTrail.findFirst({ where: { action, targetId }, orderBy: { chainPosition: 'desc' } });
const expectRemarksRequired = (res: Awaited<ReturnType<typeof post>>) =>
  expect([res.statusCode, res.json().error]).toEqual([400, 'REMARKS_REQUIRED']);

const BLANKS: Array<[string, Record<string, unknown>]> = [
  ['missing', {}],
  ['empty', { remarks: '' }],
  ['spaces', { remarks: '     ' }],
  ['too short once trimmed', { remarks: '  ab  ' }],
];

beforeAll(async () => {
  app = await buildApp([
    { plugin: filterOperationsRoutes, prefix: '/api/filters' },
    { plugin: blockChangeRoutes, prefix: '/api/block-change-requests' },
  ]);
  sa = await fx.user('sa', 'SUPER_ADMIN');
  OP = await fx.role('OP', [
    'FILTER_OPERATE', 'FILTER_BYPASS', 'FILTER_RETIRE', 'FILTER_REPLACE', 'ASSET_READ',
    'BLOCK_CHANGE_REQUEST', 'BLOCK_CHANGE_APPROVE',
  ]);
  op = await fx.user('op', OP);
  op2 = await fx.user('op2', OP);
  B1 = await fx.node('BLOCK', 'B1');
  B2 = await fx.node('BLOCK', 'B2');
  AHU1 = await fx.node('AHU', 'AHU1', B1);
  ({ filterProfileId: FP } = await fx.pipeline({ name: 'RM', stages: ['WASH_IN', 'STORAGE_IN'] }, sa.id));
  ({ filterProfileId: FP_DRY } = await fx.pipeline({ name: 'RMD', stages: ['DRY_IN', 'STORAGE_IN'] }, sa.id));
  ({ filterProfileId: FP_BYP } = await fx.pipeline({ name: 'RMB', stages: ['WASH_IN', 'STORAGE_IN'], flowMode: 'BYPASS_ENABLED' }, sa.id));
  const cl = await fx.checklist('RMCL', [{ question: 'Clean?' }]);
  CLQ = cl.questionIds[0];
  ({ filterProfileId: FP_CL } = await fx.pipeline({ name: 'RMC', stages: ['WASH_IN', 'STORAGE_IN'], checklistAfter: { 0: cl.id } }, sa.id));
  // This file's role signs every action it drives (see the header).
  grants = await addReauth([
    'START_CLEANING_CYCLE', 'ADVANCE_FILTER_STAGE', 'SUBMIT_CHECKLIST_WITH_SIGNATURE', 'BYPASS_FILTER_STAGE',
    'TERMINATE_CLEANING_CYCLE', 'RETIRE_FILTER', 'REPLACE_FILTER',
    'REQUEST_BLOCK_CHANGE', 'APPROVE_BLOCK_CHANGE', 'REJECT_BLOCK_CHANGE',
  ].map((a) => [a, OP] as [string, string]));
  opH = await fx.login(app, op.username);
  op2H = await fx.login(app, op2.username);
  saH = await fx.login(app, sa.username);
  grant = await obtainOfflineGrant(app, opH.authorization.slice(7), fx.password);
}, 90_000);

afterAll(async () => {
  try {
    await removeReauth(grants);
    await fx.cleanup();
  } finally { await app?.close(); }
}, 90_000);

beforeEach(() => { internalErrors.length = 0; bc.mode = 'CONFIRM'; });

describe('the stage remark is mandatory online, and refused before the signature', () => {
  it.each(BLANKS)('/advance with the remark %s → 400 REMARKS_REQUIRED, no REAUTH row, nothing written', async (_label, extra) => {
    const f = await fx.filter('ADV', null, FP);
    await start(f);
    const since = new Date();
    const res = await post(`/api/filters/${f}/advance`, { targetState: 'WASH_IN', tapeVersion: await tape(f), ...extra });
    expectRemarksRequired(res);
    expect(await signatures(op.username, since)).toBe(0);
    expect(await prisma.filterEvent.count({ where: { filterId: f, eventType: 'STATE_TRANSITION' } })).toBe(0);
    expect((await prisma.filterDetails.findUnique({ where: { assetInstanceId: f } }))!.currentLifecycleState).toBeNull();
  });

  it('/advance-with-checklist with a blank remark → 400 REMARKS_REQUIRED, no REAUTH row', async () => {
    const f = await fx.filter('AWC', null, FP_CL);
    await start(f);
    const since = new Date();
    const res = await post(`/api/filters/${f}/advance-with-checklist`, {
      targetState: 'WASH_IN', answers: { [CLQ]: 'YES' }, tapeVersion: await tape(f), remarks: '   ',
    });
    expectRemarksRequired(res);
    expect(await signatures(op.username, since)).toBe(0);
    expect(await prisma.filterEvent.count({ where: { filterId: f, eventType: { in: ['STATE_TRANSITION', 'CHECKLIST_COMPLETED'] } } })).toBe(0);
  });

  it('bulk-operate: one stage item without a remark refuses the WHOLE batch before the signature', async () => {
    const a = await fx.filter('BLKA', null, FP);
    const b = await fx.filter('BLKB', null, FP);
    await start(a);
    const since = new Date();
    const res = await post('/api/filters/bulk-operate', {
      items: [
        { clientOpId: randomUUID(), filterId: a, kind: 'advance', payload: { targetState: 'WASH_IN', tapeVersion: await tape(a), remarks: REMARK } },
        { clientOpId: randomUUID(), filterId: b, kind: 'start-and-advance', cyclePayload: { cleaningReasonKey: 'ROUTINE' }, advancePayload: { targetState: 'WASH_IN', remarks: ' x ' } },
      ],
    });
    expectRemarksRequired(res);
    expect(await signatures(op.username, since)).toBe(0);
    expect(await prisma.filterEvent.count({ where: { filterId: a, eventType: 'STATE_TRANSITION' } })).toBe(0);
    expect(await prisma.cleaningCycle.count({ where: { filterId: b } })).toBe(0);
  });

  it('bulk-operate: with the one remark on every item, each item records it', async () => {
    const a = await fx.filter('BLKOKA', null, FP);
    const b = await fx.filter('BLKOKB', null, FP);
    await start(a);
    const res = await post('/api/filters/bulk-operate', {
      items: [
        { clientOpId: randomUUID(), filterId: a, kind: 'advance', payload: { targetState: 'WASH_IN', tapeVersion: await tape(a), remarks: REMARK } },
        { clientOpId: randomUUID(), filterId: b, kind: 'start-and-advance', cyclePayload: { cleaningReasonKey: 'ROUTINE' }, advancePayload: { targetState: 'WASH_IN', remarks: REMARK } },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().results.map((r: any) => r.status)).toEqual(['ok', 'ok']);
    for (const f of [a, b]) {
      const ev = await prisma.filterEvent.findFirst({ where: { filterId: f, eventType: 'STATE_TRANSITION' } });
      expect(ev!.remarks).toBe(REMARK);
      expect((await lastAudit('STATE_TRANSITION', f))!.reason).toBe(REMARK);
    }
  });

  it('a valid remark is trimmed, stored on the event and written VERBATIM to the STATE_TRANSITION audit reason (signed)', async () => {
    const f = await fx.filter('OK', null, FP);
    await start(f);
    const res = await post(`/api/filters/${f}/advance`, { targetState: 'WASH_IN', tapeVersion: await tape(f), remarks: `   ${REMARK}   ` });
    expect(res.statusCode).toBe(200);
    const ev = await prisma.filterEvent.findFirst({ where: { filterId: f, eventType: 'STATE_TRANSITION' } });
    expect(ev!.remarks).toBe(REMARK);
    const audit = await lastAudit('STATE_TRANSITION', f);
    expect(audit).toMatchObject({ reason: REMARK, userId: op.username });
    expect(audit!.signatureAuditId).not.toBeNull();
    expect(internalErrors).toEqual([]);
  });

  it('online, the dryer start records the operator\'s remark, not the generated text', async () => {
    const f = await fx.filter('DRYON', null, FP_DRY);
    await start(f);
    const res = await post(`/api/filters/${f}/advance`, {
      targetState: 'DRY_IN', dryerAction: 'SET_DURATION', dryerDurationMinutes: 3, tapeVersion: await tape(f), remarks: 'Dryer loaded',
    });
    expect(res.statusCode).toBe(200);
    const ev = await prisma.filterEvent.findFirst({ where: { filterId: f, eventType: 'STATE_TRANSITION' } });
    expect(ev!.remarks).toBe('Dryer loaded');
  });
});

describe('offline replay is exempt (older tablets queued scans without a remark)', () => {
  it('an advance replayed with no remark is applied; REMARKS is recorded on the event and the audit row', async () => {
    const f = await fx.filter('RPL', null, FP);
    await start(f);
    const res = await replay(`/api/filters/${f}/advance`, { targetState: 'WASH_IN', tapeVersion: await tape(f) });
    expect(res.statusCode).toBe(200);
    const ev = await prisma.filterEvent.findFirst({ where: { filterId: f, eventType: 'STATE_TRANSITION' } });
    expect(ev!.remarks).toBeNull();
    expect((ev!.attributes as any).replayExemptGates).toEqual(['REAUTH', 'REMARKS']);
    const audit = await lastAudit('STATE_TRANSITION', f);
    expect(audit!.afterValue).toMatchObject({ offlineReplay: true, replayExemptGates: ['REAUTH', 'REMARKS'] });
    expect(audit!.reason).toBeNull();
  });

  it('a replayed dryer start with no remark keeps the generated text — the only place it remains', async () => {
    const f = await fx.filter('RPLD', null, FP_DRY);
    await start(f);
    const res = await replay(`/api/filters/${f}/advance`, { targetState: 'DRY_IN', dryerAction: 'SET_DURATION', dryerDurationMinutes: 4, tapeVersion: await tape(f) });
    expect(res.statusCode).toBe(200);
    const ev = await prisma.filterEvent.findFirst({ where: { filterId: f, eventType: 'STATE_TRANSITION' } });
    expect(ev!.remarks).toBe('Dryer started for 4 minute(s)');
    expect((ev!.attributes as any).replayExemptGates).toContain('REMARKS');
    // The generated sentence is not the operator's: it is never the audit reason.
    expect((await lastAudit('STATE_TRANSITION', f))!.reason).toBeNull();
  });

  it('a replay that DID carry a remark records it and exempts nothing for it', async () => {
    const f = await fx.filter('RPLR', null, FP);
    await start(f);
    const res = await replay(`/api/filters/${f}/advance`, { targetState: 'WASH_IN', tapeVersion: await tape(f), remarks: REMARK });
    expect(res.statusCode).toBe(200);
    const ev = await prisma.filterEvent.findFirst({ where: { filterId: f, eventType: 'STATE_TRANSITION' } });
    expect((ev!.attributes as any).replayExemptGates).toEqual(['REAUTH']);
    expect((await lastAudit('STATE_TRANSITION', f))!.reason).toBe(REMARK);
  });
});

describe('the typed text reaches the audit row\'s reason column', () => {
  it('CYCLE_STARTED: the justification a reason asks for', async () => {
    const f = await fx.filter('JUS', null, FP);
    const c = await start(f, { cleaningReasonKey: 'BREAKDOWN', cleaningJustification: '  Motor tripped twice on line 2  ' });
    expect((await lastAudit('CYCLE_STARTED', c.id))!.reason).toBe('Motor tripped twice on line 2');
    // A reason that asks for none records none.
    const g = await fx.filter('NOJUS', null, FP);
    const d = await start(g);
    expect((await lastAudit('CYCLE_STARTED', d.id))!.reason).toBeNull();
  });

  it('BYPASS_DEVIATION: the justification', async () => {
    const f = await fx.filter('BYP', null, FP_BYP);
    await start(f);
    const res = await post(`/api/filters/${f}/bypass`, { targetState: 'WASH_IN', justification: 'Wash line under maintenance', tapeVersion: await tape(f) });
    expect(res.statusCode).toBe(200);
    expect((await lastAudit('BYPASS_DEVIATION', f))!.reason).toBe('Wash line under maintenance');
  });

  it('CYCLE_TERMINATED: the justification, which is also the cycle\'s terminationReason now', async () => {
    const f = await fx.filter('TERM', null, FP);
    const c = await start(f);
    const res = await post(`/api/filters/${f}/terminate-cycle`, { justification: 'Filter dropped, media torn', tapeVersion: await tape(f) });
    expect(res.statusCode).toBe(200);
    expect((await lastAudit('CYCLE_TERMINATED', f))!.reason).toBe('Filter dropped, media torn');
    expect(await prisma.cleaningCycle.findUnique({ where: { id: c.id } })).toMatchObject({
      status: 'TERMINATED', terminationReason: 'Filter dropped, media torn',
    });
  });
});

describe('retire / replace: the trimmed rule, the audit reason, and the Retirement List', () => {
  it.each([['a single space', ' '], ['spaces', '     '], ['two letters', 'ab']])('/retire with %s → 400 REMARKS_REQUIRED, no REAUTH row, not retired', async (_l, remarks) => {
    const f = await fx.filter('RETX', null, FP);
    const since = new Date();
    expectRemarksRequired(await post(`/api/filters/${f}/retire`, { remarks }));
    expectRemarksRequired(await post(`/api/filters/${f}/replace`, { remarks }));
    expect(await signatures(op.username, since)).toBe(0);
    expect((await prisma.assetInstance.findUnique({ where: { id: f } }))!.isActive).toBe(true);
  });

  it('retire records the reason; the list says RETIRED and who (full name), mid-cycle the cycle says RETIRED', async () => {
    const f = await fx.filter('RET', null, FP);
    const c = await start(f);
    expect((await post(`/api/filters/${f}/retire`, { remarks: '  End of service life  ' })).statusCode).toBe(200);
    expect((await lastAudit('FILTER_RETIRED', f))!.reason).toBe('End of service life');
    // The CYCLE_TERMINATED event retire writes carries the remark; the cycle keeps the RETIRED code.
    expect(await prisma.cleaningCycle.findUnique({ where: { id: c.id } })).toMatchObject({ status: 'TERMINATED', terminationReason: 'RETIRED' });
    const term = await prisma.filterEvent.findFirst({ where: { filterId: f, eventType: 'CYCLE_TERMINATED' } });
    expect(term!.remarks).toBe('End of service life');
    const list = await app.inject({ method: 'GET', url: '/api/filters/retirements', headers: opH });
    expect(list.statusCode).toBe(200);
    const row = list.json().find((r: any) => r.id === f);
    expect(row).toMatchObject({
      remarks: 'End of service life', terminationReason: 'RETIRED', retiredBy: op.username, retiredByName: 'FO coverage op',
    });
  });

  it('replace records the reason on both rows; the old filter lists as REPLACED', async () => {
    const f = await fx.filter('REP', null, FP);
    const res = await post(`/api/filters/${f}/replace`, { remarks: 'Pressure drop above limit' });
    expect(res.statusCode).toBe(200);
    fx.filterIds.push(res.json().newFilterId);
    expect((await lastAudit('FILTER_REPLACED', f))!.reason).toBe('Pressure drop above limit');
    expect((await lastAudit('FILTER_RETIRED', f))!.reason).toBe('Pressure drop above limit');
    const row = (await app.inject({ method: 'GET', url: '/api/filters/retirements', headers: opH })).json().find((r: any) => r.id === f);
    expect(row).toMatchObject({ terminationReason: 'REPLACED', retiredByName: 'FO coverage op' });
  });
});

describe('block change: the reason and the decision comment are required, before the signature', () => {
  const body = (extra: Record<string, unknown> = {}) => ({
    filterId: '', filterName: 'F', fromBlockId: B1, fromBlockName: 'B1', toBlockId: B2, toBlockName: 'B2', ...extra,
  });

  it('a request without a reason (or a blank one) → 400 REMARKS_REQUIRED, no REAUTH row, no request', async () => {
    const f = await fx.filter('BCQ', AHU1, FP);
    const since = new Date();
    for (const reason of [undefined, '', '    ', 'no']) {
      expectRemarksRequired(await post('/api/block-change-requests', body({ filterId: f, reason })));
    }
    expect(await signatures(op.username, since)).toBe(0);
    expect(await prisma.blockChangeRequest.count({ where: { filterId: f } })).toBe(0);
  });

  it('a request with a reason audits it; an approval without a comment is refused before the signature; with one it is audited', async () => {
    const f = await fx.filter('BCA', AHU1, FP);
    const created = await post('/api/block-change-requests', body({ filterId: f, reason: '  Home bay closed  ' }));
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    fx.blockChangeIds.push(id);
    expect(created.json().reason).toBe('Home bay closed');
    expect((await lastAudit('BLOCK_CHANGE_REQUESTED', id))!.reason).toBe('Home bay closed');

    const since = new Date();
    for (const comment of [undefined, '   ', 'ok']) {
      const res = await post(`/api/block-change-requests/${id}/approve`, comment === undefined ? {} : { comment }, op2H);
      expectRemarksRequired(res);
    }
    expect(await signatures(op2.username, since)).toBe(0);
    expect((await prisma.blockChangeRequest.findUnique({ where: { id } }))!.status).toBe('PENDING');

    const ok = await post(`/api/block-change-requests/${id}/approve`, { comment: ' Bay 2 is clean ' }, saH);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'APPROVED', processedComment: 'Bay 2 is clean' });
    expect((await lastAudit('BLOCK_CHANGE_APPROVED', id))!.reason).toBe('Bay 2 is clean');
  });

  it('CONFIRM mode: the acknowledgement needs its reason (refused before the signature); with it the start records it', async () => {
    const f = await fx.filter('BCC', AHU1, FP);
    const since = new Date();
    const noReason = await post(`/api/filters/${f}/start-cycle`, { cleaningReasonKey: 'ROUTINE', cleaningAreaId: B2, acknowledgeBlockChange: true, blockChangeReason: '  ' });
    expectRemarksRequired(noReason);
    expect(await signatures(op.username, since)).toBe(0);
    expect(await prisma.cleaningCycle.count({ where: { filterId: f } })).toBe(0);

    const c = await start(f, { cleaningAreaId: B2, acknowledgeBlockChange: true, blockChangeReason: ' Home bay closed for repair ' });
    const ev = await prisma.filterEvent.findFirst({ where: { cycleId: c.id, eventType: 'CYCLE_STARTED' } });
    expect((ev!.attributes as any).blockChangeReason).toBe('Home bay closed for repair');
    const audit = await lastAudit('CYCLE_STARTED', c.id);
    expect(audit!.reason).toBe('Block change: Home bay closed for repair');
    expect(audit!.afterValue).toMatchObject({ blockChange: { toBlockName: expect.any(String), reason: 'Home bay closed for repair' } });
  });

  it('an offline replay of a cross-block start is not asked for the reason (the block check never gates a replay)', async () => {
    const f = await fx.filter('BCR', AHU1, FP);
    const res = await app.inject({
      method: 'POST', url: `/api/filters/${f}/start-cycle`, headers: { ...opH, 'x-offline-replay-token': grant },
      payload: { cleaningReasonKey: 'ROUTINE', cleaningAreaId: B2, acknowledgeBlockChange: true, offlinePerformedAt: new Date().toISOString(), clientOpId: randomUUID() },
    });
    expect(res.statusCode).toBe(201);
    const ev = await prisma.filterEvent.findFirst({ where: { cycleId: res.json().id, eventType: 'CYCLE_STARTED' } });
    expect((ev!.attributes as any).replayExemptGates).toEqual(['REAUTH', 'BLOCK_CHANGE']);
  });
});
