/**
 * THE remarks rule on the filter / hierarchy / RFID routes (operator 2026-12-01:
 * "wherever remarks and reason was there, all should be mandatory ... all these
 * should come in audit trail also").
 *
 * For every route this file's area changed:
 *   - a missing, all-spaces or too-short remark is 400 REMARKS_REQUIRED, refused
 *     BEFORE the electronic signature (D03-09): the CORRECT password is sent and
 *     no REAUTH_SUCCESS / REAUTH_FAILED row may be written for this file's user;
 *   - a valid remark is signed, and its TRIMMED text heads the action's
 *     audit_trail.reason (any system sentence follows after " — ").
 *
 * Policy-driven gates are switched on for this file's own role only, so a
 * refusal that came AFTER the gate would have written a REAUTH row.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../../../lib/prisma.js';
import { buildSliceApp, SliceOwner, runTag, PASSWORD, auditFor, type Caller } from './slice-support.js';

const own = new SliceOwner(runTag('CVRM'));
let app: FastifyInstance;
type U = { id: string; username: string; call: Caller };
let sa: U, mgr: U;
let blockId: string, ahuId: string, ahu2Id: string, ahuTpl: string;
let cpId: string, fpId: string;

/** REAUTH rows this user wrote since `since`. */
const signatures = (username: string, since: Date) => prisma.auditTrail.count({
  where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});

/** The three ways a remark is not given: absent, only spaces, too short (after trimming). */
function badRemarks(min: number): Array<[string, unknown]> {
  return [['missing', undefined], ['spaces', '      '], ['too short', ` ${'x'.repeat(min - 1)} `]];
}

/** Refused 400 REMARKS_REQUIRED, with nothing signed. */
async function refusedUnsigned(who: U, res: { status: number; body: any }, since: Date) {
  expect(res.status, JSON.stringify(res.body)).toBe(400);
  expect(res.body.error).toBe('REMARKS_REQUIRED');
  expect(await signatures(who.username, since)).toBe(0);
}

beforeAll(async () => {
  app = await buildSliceApp();
  sa = await own.user(app, 'sa', 'SUPER_ADMIN');
  const mgrRole = await own.role('MG', [
    'ASSET_READ', 'ASSET_VIEW', 'ASSET_CREATE', 'ASSET_UPDATE', 'ASSET_DELETE', 'FILTER_CREATE', 'FILTER_EDIT', 'FILTER_DELETE',
    'FILTER_HIERARCHY_EDIT', 'FILTER_HIERARCHY_DELETE', 'FILTER_REVIEW', 'FILTER_APPROVE', 'FILTER_STATUS_UPDATE', 'FILTER_RFID_MANAGE',
    'ASSET_IDENTIFIER_CREATE', 'ASSET_IDENTIFIER_DELETE',
  ]);
  mgr = await own.user(app, 'mg', mgrRole);
  await own.reauth([
    'UPDATE_ASSET', 'EDIT_FILTER', 'EDIT_HIERARCHY_NODE', 'REVIEW_FILTER', 'APPROVE_FILTER', 'REJECT_FILTER',
    'RESUBMIT_FILTER', 'CREATE_ASSET_IDENTIFIER', 'DELETE_ASSET_IDENTIFIER',
  ], mgrRole);
  await own.template('FILTER', { isActive: true });
  blockId = await own.instance('BLOCK', await own.template('BLOCK'));
  ahuTpl = await own.template('AHU');
  ahuId = await own.instance('AHU', ahuTpl, blockId);
  ahu2Id = await own.instance('AHU2', ahuTpl, blockId);
  // ARCHIVED: the manual lifecycle path does not need an ACTIVE profile, and an
  // ACTIVE one would become every other suite's fallback default.
  cpId = (await own.cleaningProfile('CP', ['WASH_IN', 'WASH_OUT'], sa.id, { status: 'ARCHIVED' })).id;
  fpId = await own.filterProfile('FP', cpId);
}, 60_000);

afterAll(async () => {
  await own.cleanup();
  await app?.close();
}, 60_000);

describe('PATCH /instances/:id/status — remarks mandatory (were optional)', () => {
  it('refuses missing / spaces / short remarks before the signature', async () => {
    for (const [, remarks] of badRemarks(3)) {
      const since = new Date();
      const res = await mgr.call('PATCH', `/api/assets/instances/${ahuId}/status`, { body: { status: 'Spare', ...(remarks !== undefined ? { remarks } : {}) }, pw: PASSWORD });
      await refusedUnsigned(mgr, res, since);
    }
    expect((await prisma.assetInstance.findUnique({ where: { id: ahuId } }))!.status).toBe('Active');
  });

  it('a valid remark is signed and heads the ASSET_STATUS_CHANGED reason', async () => {
    const res = await mgr.call('PATCH', `/api/assets/instances/${ahu2Id}/status`, { body: { status: 'Spare', remarks: '  pump swapped out  ' }, pw: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [row] = await auditFor(ahu2Id, 'ASSET_STATUS_CHANGED');
    expect(row.reason).toBe('pump swapped out — Status: "Active" → "Spare"');
    expect(row.afterValue).toMatchObject({ remarks: 'pump swapped out' });
    expect(row.signatureAuditId).toBeTruthy();
  });
});

describe('PATCH /instances/:id/lifecycle-state — remarks ≥ 3 after trimming (a lone space passed)', () => {
  it('refuses missing / spaces / short remarks before the always-on signature', async () => {
    const f = await own.filter('LC-BAD', ahuId, { filterProfileId: fpId });
    for (const [, remarks] of badRemarks(3)) {
      const since = new Date();
      const res = await sa.call('PATCH', `/api/assets/instances/${f}/lifecycle-state`, { body: { lifecycleState: 'INSTALLED', ...(remarks !== undefined ? { remarks } : {}) }, pw: PASSWORD });
      await refusedUnsigned(sa, res, since);
    }
    expect(await prisma.filterEvent.count({ where: { filterId: f } })).toBe(0);
  });

  it('stores and audits the TRIMMED text first; the cycle justification lands in the afterValue', async () => {
    const f = await own.filter('LC-OK', ahuId, { filterProfileId: fpId });
    const res = await sa.call('PATCH', `/api/assets/instances/${f}/lifecycle-state`, {
      body: { lifecycleState: 'WASH_IN', remarks: '  hand wash started  ', cleaningReasonKey: 'BD', cleaningJustification: ' gasket leak found on inspection ' },
      pw: PASSWORD,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [row] = await auditFor(f, 'FILTER_LIFECYCLE_STATE_CHANGED');
    expect(row.reason).toBe('hand wash started — Lifecycle state: "None" → "WASH_IN" (new cleaning cycle started)');
    expect(row.afterValue).toMatchObject({ remarks: 'hand wash started', cleaningJustification: 'gasket leak found on inspection', newCycleReason: 'BD' });
    const ev = await prisma.filterEvent.findFirst({ where: { filterId: f, eventType: 'STATE_TRANSITION' } });
    expect(ev!.remarks).toBe('hand wash started');
  });
});

describe('filter review / approve / reject — remarks ≥ 3 (1–2 characters used to pass)', () => {
  it('a 2-character remark is refused on every decision before the signature, even for a filter that exists', async () => {
    const f = await own.filter('DEC', ahuId);
    await prisma.assetInstance.update({ where: { id: f }, data: { approvalStatus: 'PENDING_REVIEW', submittedBy: sa.id, submittedByName: sa.username, submittedAt: new Date() } });
    for (const kind of ['review', 'approve', 'reject']) {
      for (const [, remarks] of badRemarks(3)) {
        const since = new Date();
        const res = await mgr.call('POST', `/api/assets/instances/${kind}`, { body: { filterIds: [f], ...(remarks !== undefined ? { remarks } : {}) }, pw: PASSWORD });
        await refusedUnsigned(mgr, res, since);
      }
    }
    expect((await prisma.assetInstance.findUnique({ where: { id: f } }))!.approvalStatus).toBe('PENDING_REVIEW');
  });

  it('remarks over 2000 characters are refused by the schema before the signature', async () => {
    const since = new Date();
    const res = await mgr.call('POST', '/api/assets/instances/review', { body: { filterIds: [randomUUID()], remarks: 'x'.repeat(2001) }, pw: PASSWORD });
    expect(res.status).toBe(400);
    expect(await signatures(mgr.username, since)).toBe(0);
  });

  it('a valid review is signed and its trimmed remark is the FILTER_REVIEWED reason', async () => {
    const f = await own.filter('DEC-OK', ahuId);
    await prisma.assetInstance.update({ where: { id: f }, data: { approvalStatus: 'PENDING_REVIEW', submittedBy: sa.id, submittedByName: sa.username, submittedAt: new Date() } });
    const res = await mgr.call('POST', '/api/assets/instances/review', { body: { filterIds: [f], remarks: '  sizes checked  ' }, pw: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await auditFor(f, 'FILTER_REVIEWED'))[0].reason).toBe('sizes checked');
  });
});

describe('POST /instances/:id/resubmit — NEW reason (the body used to be empty)', () => {
  it('refuses missing / spaces / short reasons before the signature', async () => {
    const f = await own.filter('RS-BAD', ahuId);
    await prisma.assetInstance.update({ where: { id: f }, data: { approvalStatus: 'REJECTED', rejectionRemarks: 'wrong size' } });
    for (const [, reason] of badRemarks(3)) {
      const since = new Date();
      const res = await mgr.call('POST', `/api/assets/instances/${f}/resubmit`, { body: reason !== undefined ? { reason } : {}, pw: PASSWORD });
      await refusedUnsigned(mgr, res, since);
    }
    // No body at all (an older client): the same 400, not a schema error.
    const since = new Date();
    const bare = await mgr.call('POST', `/api/assets/instances/${f}/resubmit`, { pw: PASSWORD });
    await refusedUnsigned(mgr, bare, since);
    expect((await prisma.assetInstance.findUnique({ where: { id: f } }))!.approvalStatus).toBe('REJECTED');
  });

  it('a valid reason is signed and is the FILTER_RESUBMITTED reason', async () => {
    const f = await own.filter('RS-OK', ahuId);
    await prisma.assetInstance.update({ where: { id: f }, data: { approvalStatus: 'REJECTED', rejectionRemarks: 'wrong size' } });
    const res = await mgr.call('POST', `/api/assets/instances/${f}/resubmit`, { body: { reason: '  micron size corrected  ' }, pw: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [row] = await auditFor(f, 'FILTER_RESUBMITTED');
    expect(row.reason).toBe('micron size corrected');
    expect(row.afterValue).toMatchObject({ resubmitReason: 'micron size corrected' });
    expect(row.signatureAuditId).toBeTruthy();
  });
});

describe('PUT / DELETE /instances/:id (Block / Area / AHU) — NEW change reason ≥ 5', () => {
  it('an edit without a 5-character reason is refused before the signature', async () => {
    for (const [, reason] of badRemarks(5)) {
      const since = new Date();
      const res = await mgr.call('PUT', `/api/assets/instances/${ahuId}`, { body: { name: own.n('AHU-X'), ...(reason !== undefined ? { reason } : {}) }, pw: PASSWORD });
      await refusedUnsigned(mgr, res, since);
    }
    expect((await prisma.assetInstance.findUnique({ where: { id: ahuId } }))!.name).toBe(own.n('AHU'));
  });

  it('a valid edit reason heads the ASSET_UPDATED reason, before the change summary', async () => {
    const res = await mgr.call('PUT', `/api/assets/instances/${ahu2Id}`, { body: { name: own.n('AHU2-R'), reason: '  site renumbering  ' }, pw: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [row] = await auditFor(ahu2Id, 'ASSET_UPDATED');
    expect(row.reason).toBe(`site renumbering — Name: "${own.n('AHU2')}" → "${own.n('AHU2-R')}"`);
  });

  it('a delete without a reason is refused before the always-on signature (it used to sign first)', async () => {
    const victim = await own.instance('AHU-DEL', ahuTpl, blockId);
    for (const [, reason] of badRemarks(5)) {
      const since = new Date();
      const res = await sa.call('DELETE', `/api/assets/instances/${victim}`, { body: reason !== undefined ? { reason } : {}, pw: PASSWORD });
      await refusedUnsigned(sa, res, since);
    }
    // An unknown record is refused before the signature too (it signed first).
    const since = new Date();
    const missing = await sa.call('DELETE', `/api/assets/instances/${randomUUID()}`, { body: { reason: 'cleanup of test data' }, pw: PASSWORD });
    expect(missing.status).toBe(404);
    expect(await signatures(sa.username, since)).toBe(0);
    expect((await prisma.assetInstance.findUnique({ where: { id: victim } }))!.isActive).toBe(true);
  });

  it('a valid ?reason= delete is signed and the text is the ASSET_DELETED reason', async () => {
    const victim = await own.instance('AHU-DEL2', ahuTpl, blockId);
    const res = await sa.call('DELETE', `/api/assets/instances/${victim}?reason=${encodeURIComponent('  duplicate AHU entry  ')}`, { pw: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [row] = await auditFor(victim, 'ASSET_DELETED');
    expect(row.reason).toBe('duplicate AHU entry');
    expect(row.signatureAuditId).toBeTruthy();
  });
});

describe('PUT / DELETE /api/hierarchy/filters/:id — NEW change reason ≥ 5', () => {
  it('an edit without a 5-character reason is refused before the signature (the key is not stripped by the schema)', async () => {
    const f = await own.filter('HF-BAD', ahuId);
    for (const [, reason] of badRemarks(5)) {
      const since = new Date();
      const res = await mgr.call('PUT', `/api/hierarchy/filters/${f}`, { body: { name: own.n('HF-BAD2'), ...(reason !== undefined ? { reason } : {}) }, pw: PASSWORD });
      await refusedUnsigned(mgr, res, since);
    }
  });

  it('a valid edit reason is the ASSET_UPDATED reason and is never written as a filter field', async () => {
    const f = await own.filter('HF-OK', ahuId);
    const res = await mgr.call('PUT', `/api/hierarchy/filters/${f}`, { body: { name: own.n('HF-OK2'), reason: '  label misprinted  ' }, pw: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [row] = await auditFor(f, 'ASSET_UPDATED');
    expect(row.reason).toBe('label misprinted');
    const stored = await prisma.filter.findUnique({ where: { id: f } });
    expect(stored!.name).toBe(own.n('HF-OK2'));
    expect(JSON.stringify(stored!.attributes ?? {})).not.toContain('label misprinted');
  });

  it('a delete without a reason is refused before the always-on signature; a valid body reason is audited on the delete and its tag cascade', async () => {
    const f = await own.filter('HF-DEL', ahuId);
    const tag = `${own.tag}-HFDEL`;
    await prisma.assetIdentifier.create({ data: { assetId: f, identifierType: 'RFID', identifierValue: tag, createdBy: sa.id } });
    for (const [, reason] of badRemarks(5)) {
      const since = new Date();
      const res = await sa.call('DELETE', `/api/hierarchy/filters/${f}`, { body: reason !== undefined ? { reason } : {}, pw: PASSWORD });
      await refusedUnsigned(sa, res, since);
    }
    const res = await sa.call('DELETE', `/api/hierarchy/filters/${f}`, { body: { reason: '  created in error  ' }, pw: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await auditFor(f, 'ASSET_DELETED'))[0].reason).toBe('created in error');
    const cascade = await prisma.auditTrail.findFirst({
      where: { action: 'ASSET_IDENTIFIER_DELETED', beforeValue: { path: ['identifierValue'], equals: tag } },
      orderBy: { chainPosition: 'desc' },
    });
    expect(cascade!.reason).toBe(`created in error — Cascade: Filter "${own.n('HF-DEL')}" deleted`);
  });
});

describe('RFID assign / unassign — NEW assign reason, unassign reason now mandatory', () => {
  it('an assign without a reason is refused before the signature', async () => {
    const f = await own.filter('RF-BAD', ahuId);
    for (const [, reason] of badRemarks(3)) {
      const since = new Date();
      const res = await mgr.call('POST', '/api/assets/identifiers', {
        body: { assetId: f, identifierType: 'RFID', identifierValue: `${own.tag}BAD`, ...(reason !== undefined ? { reason } : {}) }, pw: PASSWORD,
      });
      await refusedUnsigned(mgr, res, since);
    }
    expect(await prisma.assetIdentifier.count({ where: { assetId: f } })).toBe(0);
  });

  it('assign, re-tag and unassign record the typed reason (the re-tag puts it before the system sentence)', async () => {
    const f = await own.filter('RF-OK', ahuId);
    const t1 = `${own.tag}T1`;
    const t2 = `${own.tag}T2`;
    const a = await mgr.call('POST', '/api/assets/identifiers', { body: { assetId: f, identifierType: 'RFID', identifierValue: t1, reason: '  initial tagging  ' }, pw: PASSWORD });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect((await auditFor(a.body.data.id, 'ASSET_IDENTIFIER_CREATED'))[0].reason).toBe('initial tagging');

    const r = await mgr.call('POST', '/api/assets/identifiers', { body: { assetId: f, identifierType: 'RFID', identifierValue: t2, replaceExisting: true, reason: 'tag damaged' }, pw: PASSWORD });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await auditFor(a.body.data.id, 'ASSET_IDENTIFIER_DELETED'))[0].reason).toBe(`tag damaged — Replaced by tag ${t2} on "${own.n('RF-OK')}"`);
    expect((await auditFor(r.body.data.id, 'ASSET_IDENTIFIER_CREATED'))[0].reason).toBe('tag damaged');

    // Unassign: refused before the signature without a reason (it signed first).
    for (const [, reason] of badRemarks(3)) {
      const since = new Date();
      const res = await mgr.call('DELETE', `/api/assets/identifiers/${r.body.data.id}`, { body: reason !== undefined ? { reason } : {}, pw: PASSWORD });
      await refusedUnsigned(mgr, res, since);
    }
    const since = new Date();
    const unknown = await mgr.call('DELETE', `/api/assets/identifiers/${randomUUID()}`, { body: { reason: 'tag lost' }, pw: PASSWORD });
    expect(unknown.status).toBe(404);
    expect(await signatures(mgr.username, since)).toBe(0);

    const d = await mgr.call('DELETE', `/api/assets/identifiers/${r.body.data.id}?reason=${encodeURIComponent(' tag lost ')}`, { pw: PASSWORD });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const [del] = await auditFor(r.body.data.id, 'ASSET_IDENTIFIER_DELETED');
    expect(del.reason).toBe('tag lost');
    expect(del.signatureAuditId).toBeTruthy();
  });
});

// D03-09 / F-42 (found while doing this change): two refusals on these routes
// came only AFTER the signature, so a refused request cost a password and left
// a REAUTH_SUCCESS row with nothing signed behind it.
describe('D03-09: refused before the signature even with a valid reason', () => {
  it('PUT /instances/:id on an unknown record is 404, and a filter\'s status edit is 409, with nothing signed', async () => {
    let since = new Date();
    const missing = await mgr.call('PUT', `/api/assets/instances/${randomUUID()}`, { body: { name: 'x', reason: 'site renumbering' }, pw: PASSWORD });
    expect(missing.status, JSON.stringify(missing.body)).toBe(404);
    expect(await signatures(mgr.username, since)).toBe(0);
    const f = await own.filter('PUT-STATUS', ahuId);
    since = new Date();
    const owned = await mgr.call('PUT', `/api/assets/instances/${f}`, { body: { status: 'Retired', reason: 'site renumbering' }, pw: PASSWORD });
    expect(owned.status, JSON.stringify(owned.body)).toBe(409);
    // AZ-01 (2026-12-10): this route no longer takes a filter at all.
    expect(owned.body.error).toBe('USE_FILTER_EDIT');
    expect(await signatures(mgr.username, since)).toBe(0);
  });

  it('POST /identifiers for an unknown entity or a filter still in review is refused with nothing signed', async () => {
    let since = new Date();
    const ghost = await mgr.call('POST', '/api/assets/identifiers', { body: { assetId: randomUUID(), identifierType: 'RFID', identifierValue: `${own.tag}GH`, reason: 'initial tagging' }, pw: PASSWORD });
    expect(ghost.status).toBe(400);
    expect(ghost.body).toMatchObject({ error: 'VALIDATION_ERROR', message: 'Entity instance not found' });
    expect(await signatures(mgr.username, since)).toBe(0);
    const pending = await own.filter('RF-PEND', ahuId);
    await prisma.assetInstance.update({ where: { id: pending }, data: { approvalStatus: 'PENDING_REVIEW' } });
    since = new Date();
    const res = await mgr.call('POST', '/api/assets/identifiers', { body: { assetId: pending, identifierType: 'RFID', identifierValue: `${own.tag}PD`, reason: 'initial tagging' }, pw: PASSWORD });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('FILTER_NOT_APPROVED');
    expect(await signatures(mgr.username, since)).toBe(0);
  });
});
