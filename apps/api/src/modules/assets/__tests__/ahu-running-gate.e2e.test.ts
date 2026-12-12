/**
 * AHU ON/OFF (operator 2026-12-01): "Once the AHU is on, no activity on its
 * filters should be allowed until the AHU is off."
 *
 * Every filter write of the assets / hierarchy / RFID / Super Admin console /
 * replacement-schedule-execute routes, with the filter's AHU ON:
 *   - 409 AHU_RUNNING, naming the running AHU(s), BEFORE the electronic
 *     signature (D03-09): the CORRECT password is sent, and no REAUTH_SUCCESS /
 *     REAUTH_FAILED row may be written for the caller;
 *   - nothing changes;
 * and the same request with the AHU OFF goes through.
 *
 * Policy-driven signatures are switched on for this file's own role (MG), so a
 * refusal that came AFTER the gate would have written a REAUTH row. The
 * always-on ones (lifecycle, deletes, the Super Admin console) sign for
 * everyone, Super Admin included.
 *
 * Lead decisions 2026-12-01: create under a running AHU is refused (bulk upload:
 * per row, the rest is created); review / approve / reject stay open; the Super
 * Admin console's cleaning-cycle and filter-event writes are gated, its pure
 * record corrections are not; an AHU / Area / Block rename or status edit is
 * not gated, its DELETE is (the cascade reaches filters).
 *
 * The race window between this check (before the signature) and the write is
 * closed since 2026-12-02: every one of these writes repeats the check inside its
 * transaction under a lock on the AHU row (assertAhuNotRunningTx). That half is
 * covered by ahu-state/__tests__/ahu-gate-in-transaction.e2e.test.ts. (Until
 * then only the manual lifecycle move re-checked; the window was an accepted
 * limit, lead decision 2026-12-01.)
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../../../lib/prisma.js';
import { buildApp } from '../../../e2e/test-helper.js';
import hierarchyRoutes from '../../hierarchy/routes.js';
import superAdminRoutes from '../../super-admin/routes.js';
import replacementScheduleRoutes from '../../replacement-schedule/routes.js';
import { SliceOwner, runTag, PASSWORD, type Caller } from './slice-support.js';

const own = new SliceOwner(runTag('AHUG'));
let app: FastifyInstance;
type U = { id: string; username: string; call: Caller };
let sa: U, mg: U;
let blockId: string, ahuTpl: string, filterTpl: string;
/** ON for the refusal half of each test, OFF for the "allowed" half. */
let ahuRun: string;
/** Always OFF. */
let ahuIdle: string;
let cpId: string, fpId: string;
let scheduleId: string | null = null;

const R = '/api/super-admin';
const MESSAGE = 'AHU is ON — filters are fixed to the AHU in the area now. To do any action, raise a request to switch the AHU OFF.';

/** REAUTH rows this user wrote since `since`. */
const signatures = (username: string, since: Date) => prisma.auditTrail.count({
  where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});

async function setRunning(ahuId: string, state: 'ON' | 'OFF') {
  await prisma.$executeRaw`UPDATE ahus SET running_state = ${state} WHERE id = ${ahuId}::uuid`;
}

/** 409 AHU_RUNNING naming exactly these AHUs, with nothing signed. */
async function refusedRunning(who: U, res: { status: number; body: any }, since: Date, ahuIds: string[]) {
  expect(res.status, JSON.stringify(res.body)).toBe(409);
  expect(res.body.error).toBe('AHU_RUNNING');
  expect(res.body.message).toBe(MESSAGE);
  expect((res.body.details?.ahus ?? []).map((a: any) => a.id).sort()).toEqual([...ahuIds].sort());
  expect(await signatures(who.username, since)).toBe(0);
}

/** ON → refused unsigned, then OFF → `allowed` status. */
async function gated(who: U, send: () => Promise<{ status: number; body: any }>, allowed: number, ahuIds = [ahuRun]) {
  for (const a of ahuIds) await setRunning(a, 'ON');
  const since = new Date();
  await refusedRunning(who, await send(), since, ahuIds);
  for (const a of ahuIds) await setRunning(a, 'OFF');
  const ok = await send();
  expect(ok.status, JSON.stringify(ok.body)).toBe(allowed);
  return ok;
}

const parentOf = async (id: string) => (await prisma.assetInstance.findUnique({ where: { id }, select: { parentId: true } }))?.parentId ?? null;

beforeAll(async () => {
  app = await buildApp([
    { plugin: hierarchyRoutes, prefix: '/api/hierarchy' },
    { plugin: superAdminRoutes, prefix: '/api/super-admin' },
    { plugin: replacementScheduleRoutes, prefix: '/api/replacement-schedules' },
  ]);
  sa = await own.user(app, 'sa', 'SUPER_ADMIN');
  const mgRole = await own.role('MG', [
    'ASSET_READ', 'ASSET_VIEW', 'ASSET_CREATE', 'ASSET_UPDATE', 'ASSET_DELETE', 'FILTER_CREATE', 'FILTER_EDIT', 'FILTER_DELETE',
    'FILTER_HIERARCHY_EDIT', 'FILTER_HIERARCHY_DELETE', 'FILTER_STATUS_UPDATE', 'FILTER_RFID_MANAGE', 'FILTER_BULK_UPLOAD',
    'ASSET_IDENTIFIER_CREATE', 'ASSET_IDENTIFIER_DELETE', 'FILTER_REPLACE',
  ]);
  mg = await own.user(app, 'mg', mgRole);
  await own.reauth([
    'UPDATE_ASSET', 'EDIT_FILTER', 'EDIT_HIERARCHY_NODE', 'RESUBMIT_FILTER', 'CREATE_ASSET', 'CREATE_FILTER',
    'BULK_UPLOAD_FILTERS', 'CREATE_ASSET_IDENTIFIER', 'DELETE_ASSET_IDENTIFIER', 'REPLACE_FILTER',
  ], mgRole);
  filterTpl = await own.template('FILTER', { isActive: true });
  blockId = await own.instance('BLOCK', await own.template('BLOCK', { isActive: true }));
  ahuTpl = await own.template('AHU', { isActive: true });
  ahuRun = await own.instance('AHU-RUN', ahuTpl, blockId);
  ahuIdle = await own.instance('AHU-IDLE', ahuTpl, blockId);
  // ARCHIVED: never another suite's fallback default profile.
  cpId = (await own.cleaningProfile('CP', ['WASH_IN', 'WASH_OUT'], sa.id, { status: 'ARCHIVED' })).id;
  fpId = await own.filterProfile('FP', cpId);
}, 60_000);

afterAll(async () => {
  await setRunning(ahuRun, 'OFF').catch(() => undefined);
  if (scheduleId) {
    const entryIds = (await prisma.replacementScheduleEntry.findMany({ where: { scheduleId }, select: { id: true } })).map((e) => e.id);
    await prisma.qualityNotification.deleteMany({ where: { scheduleId } }).catch(() => undefined);
    await prisma.replacementExecution.deleteMany({ where: { entryId: { in: entryIds } } }).catch(() => undefined);
    await prisma.replacementScheduleEntry.deleteMany({ where: { scheduleId } }).catch(() => undefined);
    await prisma.replacementSchedule.delete({ where: { id: scheduleId } }).catch(() => undefined);
  }
  // A replacement / bulk upload creates filters named by the operator or the
  // system, not with this file's tag: bring them under the tag so cleanup() takes them.
  const strays = await prisma.assetInstance.findMany({
    where: { parentId: { in: [ahuRun, ahuIdle].filter(Boolean) }, NOT: { name: { startsWith: own.tag } } },
    select: { id: true },
  });
  for (const s of strays) await prisma.assetInstance.update({ where: { id: s.id }, data: { name: own.n(`STRAY-${s.id.slice(0, 8)}`) } });
  await own.cleanup();
  await app?.close();
}, 60_000);

describe('setup', () => {
  it('a typed filter sits under its AHU in asset_instances (the gate reads parent_id)', async () => {
    const f = await own.filter('SETUP', ahuRun);
    expect(await parentOf(f)).toBe(ahuRun);
  });
});

describe('RFID tags', () => {
  it('assign is refused on a filter of a running AHU, before the signature; OFF assigns', async () => {
    const f = await own.filter('TAG-A', ahuRun);
    const body = { assetId: f, identifierType: 'RFID', identifierValue: own.n('E1'), reason: 'tag fitted on site' };
    await gated(mg, () => mg.call('POST', '/api/assets/identifiers', { body, pw: PASSWORD }), 201);
    expect(await prisma.assetIdentifier.count({ where: { assetId: f } })).toBe(1);
  });

  it('a re-tag (replaceExisting) is refused the same way; the old tag stays', async () => {
    const f = await own.filter('TAG-R', ahuRun);
    const old = await prisma.assetIdentifier.create({ data: { assetId: f, identifierType: 'RFID', identifierValue: own.n('E2'), isPrimary: true } as any });
    await setRunning(ahuRun, 'ON');
    const since = new Date();
    const res = await mg.call('POST', '/api/assets/identifiers', {
      body: { assetId: f, identifierType: 'RFID', identifierValue: own.n('E3'), replaceExisting: true, reason: 'tag damaged' }, pw: PASSWORD,
    });
    await refusedRunning(mg, res, since, [ahuRun]);
    await setRunning(ahuRun, 'OFF');
    expect((await prisma.assetIdentifier.findMany({ where: { assetId: f } })).map((t) => t.id)).toEqual([old.id]);
  });

  it('unassign is refused; the tag stays; OFF removes it', async () => {
    const f = await own.filter('TAG-U', ahuRun);
    const tag = await prisma.assetIdentifier.create({ data: { assetId: f, identifierType: 'RFID', identifierValue: own.n('E4'), isPrimary: true } as any });
    await setRunning(ahuRun, 'ON');
    const since = new Date();
    await refusedRunning(mg, await mg.call('DELETE', `/api/assets/identifiers/${tag.id}`, { body: { reason: 'tag removed' }, pw: PASSWORD }), since, [ahuRun]);
    expect(await prisma.assetIdentifier.count({ where: { id: tag.id } })).toBe(1);
    await setRunning(ahuRun, 'OFF');
    const ok = await mg.call('DELETE', `/api/assets/identifiers/${tag.id}`, { body: { reason: 'tag removed' }, pw: PASSWORD });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
});

describe('/api/assets/instances', () => {
  // AZ-01 (security audit 2026-12-10): a FILTER is no longer edited or moved on
  // this generic route (409 USE_FILTER_EDIT, ON or OFF, before the AHU check and
  // the signature). Its edit is gated under /api/hierarchy/filters below; a move
  // is the Super Admin console's (gated under "Super Admin console" below).
  it('PUT (edit or move) a filter is refused as USE_FILTER_EDIT, ON or OFF, unsigned; nothing changes', async () => {
    const f = await own.filter('ED', ahuRun);
    for (const state of ['ON', 'OFF'] as const) {
      await setRunning(ahuRun, state);
      const since = new Date();
      for (const body of [{ name: own.n('ED-2'), reason: 'name per site list' }, { parentId: ahuIdle, reason: 'moved to the right AHU' }]) {
        const res = await mg.call('PUT', `/api/assets/instances/${f}`, { body, pw: PASSWORD });
        expect(res.status, JSON.stringify(res.body)).toBe(409);
        expect(res.body.error).toBe('USE_FILTER_EDIT');
      }
      expect(await signatures(mg.username, since)).toBe(0);
    }
    await setRunning(ahuRun, 'OFF');
    expect((await prisma.assetInstance.findUnique({ where: { id: f } }))!.name).toBe(own.n('ED'));
    expect(await parentOf(f)).toBe(ahuRun);
  });

  it('an AHU rename is NOT gated (it touches no filter)', async () => {
    const a = await own.instance('AHU-RN', ahuTpl, blockId);
    await setRunning(a, 'ON');
    const res = await mg.call('PUT', `/api/assets/instances/${a}`, { body: { name: own.n('AHU-RN2'), reason: 'renamed per drawing' }, pw: PASSWORD });
    await setRunning(a, 'OFF');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it('PATCH status on a filter of a running AHU is refused; OFF records it', async () => {
    const f = await own.filter('ST', ahuRun);
    await gated(mg, () => mg.call('PATCH', `/api/assets/instances/${f}/status`, { body: { status: 'Active', remarks: 'status confirmed' }, pw: PASSWORD }), 200);
  });

  it('PATCH lifecycle-state (always signed) is refused; nothing is written; OFF moves it', async () => {
    const f = await own.filter('LC', ahuRun, { filterProfileId: fpId });
    const body = { lifecycleState: 'WASH_IN', remarks: 'hand wash started', cleaningReasonKey: 'BD', cleaningJustification: 'gasket leak found on inspection' };
    await setRunning(ahuRun, 'ON');
    const since = new Date();
    await refusedRunning(sa, await sa.call('PATCH', `/api/assets/instances/${f}/lifecycle-state`, { body, pw: PASSWORD }), since, [ahuRun]);
    expect(await prisma.filterEvent.count({ where: { filterId: f } })).toBe(0);
    expect(await prisma.cleaningCycle.count({ where: { filterId: f } })).toBe(0);
    await setRunning(ahuRun, 'OFF');
    const ok = await sa.call('PATCH', `/api/assets/instances/${f}/lifecycle-state`, { body, pw: PASSWORD });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('DELETE a filter of a running AHU is refused; OFF deletes it', async () => {
    const f = await own.filter('DEL', ahuRun);
    await gated(sa, () => sa.call('DELETE', `/api/assets/instances/${f}`, { body: { reason: 'entered twice by mistake' }, pw: PASSWORD }), 200);
    expect((await prisma.assetInstance.findUnique({ where: { id: f } }))!.isActive).toBe(false);
  });

  it('DELETE of a running AHU, and of an Area / Block above one, is refused (the cascade reaches its filters)', async () => {
    const blk = await own.instance('BLK2', await own.template('BLOCK', { isActive: true }));
    const area = await own.instance('AREA2', await own.template('AREA', { isActive: true }), blk);
    const a = await own.instance('AHU2', ahuTpl, area);
    await own.filter('UNDER', a);
    await setRunning(a, 'ON');
    for (const target of [a, area, blk]) {
      const since = new Date();
      await refusedRunning(sa, await sa.call('DELETE', `/api/assets/instances/${target}`, { body: { reason: 'structure no longer used' }, pw: PASSWORD }), since, [a]);
      expect((await prisma.assetInstance.findUnique({ where: { id: target } }))!.isActive).toBe(true);
    }
    await setRunning(a, 'OFF');
    const ok = await sa.call('DELETE', `/api/assets/instances/${blk}`, { body: { reason: 'structure no longer used' }, pw: PASSWORD });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('POST (create) a filter under a running AHU is refused; OFF creates it', async () => {
    await gated(mg, () => mg.call('POST', '/api/assets/instances', {
      body: { name: own.n('NEW-I'), templateId: filterTpl, parentId: ahuRun, attributes: {} }, pw: PASSWORD,
    }), 201);
  });

  it('resubmit of a rejected filter of a running AHU is refused; OFF resubmits', async () => {
    const f = await own.filter('RS', ahuRun, { filterSet: 'SET_A' });
    await prisma.assetInstance.update({
      where: { id: f },
      data: { approvalStatus: 'REJECTED', submittedBy: mg.id, submittedByName: mg.username, rejectedBy: sa.id, rejectedByName: sa.username, rejectedAt: new Date(), rejectionRemarks: 'wrong name' },
    });
    await gated(mg, () => mg.call('POST', `/api/assets/instances/${f}/resubmit`, { body: { reason: 'checked again, values are right' }, pw: PASSWORD }), 200);
    expect((await prisma.assetInstance.findUnique({ where: { id: f } }))!.approvalStatus).toBe('PENDING_REVIEW');
  });

  it('a filter of an OFF AHU is not held because ANOTHER AHU is running', async () => {
    const f = await own.filter('OTHER', ahuIdle);
    await setRunning(ahuRun, 'ON');
    const res = await mg.call('PUT', `/api/hierarchy/filters/${f}`, { body: { name: own.n('OTHER-2'), reason: 'name per site list' }, pw: PASSWORD });
    await setRunning(ahuRun, 'OFF');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
});

describe('bulk upload: refused per row, the rest is created', () => {
  async function xlsx(rows: Array<[name: string, ahu: string]>): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Filters');
    ws.addRow(['name', 'ahu', 'filterSet']);
    for (const [name, ahu] of rows) ws.addRow([name, ahu, 'A']);
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
  function multipart(file: Buffer, fields: Record<string, string>) {
    const B = '----ahugatetest';
    const parts: Buffer[] = [];
    for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    parts.push(Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="file"; filename="f.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`));
    parts.push(file, Buffer.from('\r\n'), Buffer.from(`--${B}--\r\n`));
    return { body: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${B}` } };
  }

  it('the preview and the upload report each row into a running AHU; the rows for an idle AHU are created', async () => {
    const runName = own.n('AHU-RUN');
    const idleName = own.n('AHU-IDLE');
    const file = await xlsx([[own.n('BU-1'), runName], [own.n('BU-2'), idleName], [own.n('BU-3'), runName]]);
    await setRunning(ahuRun, 'ON');
    try {
      const preview = await mg.call('POST', '/api/assets/instances/bulk-upload-filters/validate', multipart(file, { blockId }));
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      const prevErrs = preview.body.results.filter((r: any) => r.status === 'error');
      expect(prevErrs.map((r: any) => [r.row, r.column, r.value])).toEqual([[2, 'ahu', runName], [4, 'ahu', runName]]);
      expect(prevErrs[0].error).toBe(MESSAGE);

      const res = await mg.call('POST', '/api/assets/instances/bulk-upload-filters', { ...multipart(file, { blockId }), pw: PASSWORD });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.created).toBe(1);
      expect(res.body.results.filter((r: any) => r.status === 'error').map((r: any) => [r.row, r.error])).toEqual([[2, MESSAGE], [4, MESSAGE]]);
      expect(await prisma.assetInstance.count({ where: { name: own.n('BU-2'), parentId: ahuIdle, isActive: true } })).toBe(1);
      expect(await prisma.assetInstance.count({ where: { name: { in: [own.n('BU-1'), own.n('BU-3')] } } })).toBe(0);
    } finally {
      await setRunning(ahuRun, 'OFF');
    }
  });

  it('an upload scoped to a running AHU refuses every row', async () => {
    const file = await xlsx([[own.n('BU-A1'), ''], [own.n('BU-A2'), '']]);
    await setRunning(ahuRun, 'ON');
    try {
      const res = await mg.call('POST', '/api/assets/instances/bulk-upload-filters', { ...multipart(file, { ahuId: ahuRun }), pw: PASSWORD });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.created).toBe(0);
      expect(res.body.results.map((r: any) => [r.row, r.status, r.error])).toEqual([[2, 'error', MESSAGE], [3, 'error', MESSAGE]]);
    } finally {
      await setRunning(ahuRun, 'OFF');
    }
  });
});

describe('/api/hierarchy/filters', () => {
  it('create under a running AHU is refused; OFF creates', async () => {
    await gated(mg, () => mg.call('POST', '/api/hierarchy/filters', { body: { name: own.n('H-NEW'), ahuId: ahuRun, filterSet: 'A' }, pw: PASSWORD }), 201);
  });

  it('edit is refused; OFF saves', async () => {
    const f = await own.filter('H-ED', ahuRun);
    await gated(mg, () => mg.call('PUT', `/api/hierarchy/filters/${f}`, { body: { name: own.n('H-ED2'), reason: 'name per site list' }, pw: PASSWORD }), 200);
  });

  it('delete is refused; OFF deletes', async () => {
    const f = await own.filter('H-DEL', ahuRun);
    await gated(sa, () => sa.call('DELETE', `/api/hierarchy/filters/${f}`, { body: { reason: 'entered twice by mistake' }, pw: PASSWORD }), 200);
  });
});

describe('POST /api/replacement-schedules/entries/:id/execute', () => {
  it('replacing a filter of a running AHU is refused before the signature; nothing is replaced; OFF replaces it', async () => {
    const day = (n: number) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n); return d; };
    const f = await own.filter('RPL', ahuRun, {}, { attributes: { micronSize: '10' }, createdAt: day(-400) });
    scheduleId = (await prisma.replacementSchedule.create({ data: { fileName: `${own.tag}.xlsx`, status: 'ACTIVE', uploadedBy: sa.id, uploadedByName: sa.username } })).id;
    const entryId = (await prisma.replacementScheduleEntry.create({
      data: {
        scheduleId, slNo: 1, ahuId: ahuRun, ahuName: own.n('AHU-RUN'), filterMicron: '10', filterSize: '610x610x150', qty: 1,
        scheduleDate: day(0), toleranceDays: 3, windowStart: day(-3), windowEnd: day(3),
        status: 'PENDING', approvalStatus: 'APPROVED', submittedBy: sa.id, submittedByName: sa.username,
      } as any,
    })).id;
    await setRunning(ahuRun, 'ON');
    const since = new Date();
    const res = await mg.call('POST', `/api/replacement-schedules/entries/${entryId}/execute`, { body: { oldFilterId: f, remarks: 'media torn' }, pw: PASSWORD });
    await refusedRunning(mg, res, since, [ahuRun]);
    expect(await prisma.replacementExecution.count({ where: { entryId } })).toBe(0);
    expect((await prisma.assetInstance.findUnique({ where: { id: f } }))!.status).toBe('Active');
    await setRunning(ahuRun, 'OFF');
    const ok = await mg.call('POST', `/api/replacement-schedules/entries/${entryId}/execute`, { body: { oldFilterId: f, remarks: 'media torn' }, pw: PASSWORD });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
});

describe('Super Admin console (always signed, SUPER_ADMIN_DATA_EDIT)', () => {
  const why = { _changeReason: 'correcting the record' };

  it('filter edit is refused; a move INTO a running AHU is refused; OFF saves', async () => {
    const f = await own.filter('SA-ED', ahuRun);
    await gated(sa, () => sa.call('PUT', `${R}/filter-data/filters/${f}`, { body: { ...why, name: own.n('SA-ED2') }, pw: PASSWORD }), 200);
    const g = await own.filter('SA-MV', ahuIdle);
    await gated(sa, () => sa.call('PUT', `${R}/filter-data/filters/${g}`, { body: { ...why, ahuId: ahuRun }, pw: PASSWORD }), 200);
    expect(await parentOf(g)).toBe(ahuRun);
    // Back out of ahuRun into ahuIdle, both ON: one refusal names both (moved
    // here from the generic instances PUT, which no longer moves a filter).
    await setRunning(ahuRun, 'ON'); await setRunning(ahuIdle, 'ON');
    const since = new Date();
    const res = await sa.call('PUT', `${R}/filter-data/filters/${g}`, { body: { ...why, ahuId: ahuIdle }, pw: PASSWORD });
    await setRunning(ahuRun, 'OFF'); await setRunning(ahuIdle, 'OFF');
    await refusedRunning(sa, res, since, [ahuRun, ahuIdle]);
    expect(await parentOf(g)).toBe(ahuRun);
  });

  it('retiring a live filter is refused; OFF retires it', async () => {
    const f = await own.filter('SA-RET', ahuRun);
    await gated(sa, () => sa.call('POST', `${R}/filter-data/retirements`, { body: { ...why, filterId: f, remarks: 'media torn' }, pw: PASSWORD }), 200);
    expect((await prisma.assetInstance.findUnique({ where: { id: f } }))!.status).toBe('Retired');
  });

  it('unretiring into a running AHU is refused; OFF restores it', async () => {
    const f = await own.filter('SA-UNR', ahuIdle);
    await prisma.assetInstance.update({
      where: { id: f },
      data: { status: 'Retired', isActive: false, parentId: null, customAttributes: { _preRetireParentId: ahuRun } },
    });
    await gated(sa, () => sa.call('POST', `${R}/filter-data/retirements/${f}/unretire`, { body: why, pw: PASSWORD }), 200);
    expect(await parentOf(f)).toBe(ahuRun);
  });

  it('cleaning-cycle create / edit / delete on a filter of a running AHU is refused; OFF writes', async () => {
    const f = await own.filter('SA-CY', ahuRun, { filterProfileId: fpId });
    const created = await gated(sa, () => sa.call('POST', `${R}/data/cleaning-cycles`, {
      body: { ...why, filterId: f, profileId: cpId, status: 'COMPLETED', cleaningReasonKey: 'BD', cleaningReasonLabel: 'Breakdown', startedAt: '2026-11-01T08:00:00.000Z', completedAt: '2026-11-01T12:00:00.000Z' }, pw: PASSWORD,
    }), 200);
    const cycleId = created.body.id as string;
    own.cycleIds.push(cycleId);
    await gated(sa, () => sa.call('PUT', `${R}/data/cleaning-cycles/${cycleId}`, { body: { ...why, cleaningJustification: 'typo fixed' }, pw: PASSWORD }), 200);
    await gated(sa, () => sa.call('DELETE', `${R}/data/cleaning-cycles/${cycleId}`, { body: why, pw: PASSWORD }), 200);
  });

  it('filter-event create / edit / delete on a filter of a running AHU is refused; OFF writes', async () => {
    const f = await own.filter('SA-EV', ahuRun);
    const created = await gated(sa, () => sa.call('POST', `${R}/data/filter-events`, {
      body: { ...why, filterId: f, eventType: 'STATE_TRANSITION', fromState: 'INSTALLED', toState: 'WASH_IN' }, pw: PASSWORD,
    }), 200);
    const eventId = created.body.id as string;
    await gated(sa, () => sa.call('PUT', `${R}/data/filter-events/${eventId}`, { body: { ...why, remarks: 'typo fixed' }, pw: PASSWORD }), 200);
    await gated(sa, () => sa.call('DELETE', `${R}/data/filter-events/${eventId}`, { body: why, pw: PASSWORD }), 200);
  });
});
