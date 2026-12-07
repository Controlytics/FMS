/**
 * AHU ON/OFF requests (operator 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md § A).
 *
 * A user of a configured request role asks for one or many AHUs to go ON or OFF
 * (remarks mandatory). A user of a configured switch role ("approveRoles", the key
 * kept) opens the request and SWITCHES the AHU as asked, or rejects it (remarks
 * mandatory, single or bulk). There is no separate approval (operator 2026-12-05:
 * "i dont need like approve"): switching flips `ahus.running_state`; reject changes
 * nothing. The stored status of a switched request stays `APPROVED` (no schema
 * change); its audit row is AHU_STATE_REQUEST_DONE since 2026-12-05
 * (AHU_STATE_APPROVED before). While an AHU is ON its filters are fixed in it:
 * every write to them is refused by ahu-running-gate.ts (409 AHU_RUNNING).
 *
 *  - Every AHU starts OFF (D1).
 *  - ON while a filter of the AHU is in a cleaning cycle (D2, Super Admin setting
 *    `ahu-state-approval.midCleaningOnPolicy`):
 *      REFUSE (default) — the ON request, and its switch, are refused;
 *      FREEZE           — the AHU goes ON and that cleaning waits, frozen by the
 *                         gate, until the AHU is OFF again.
 *  - Roles: the `ahu-state-approval` config names which roles may request and
 *    which may switch; an empty list means Super Admin only; a Super Admin
 *    always may (config/request-approval-config.ts, the one reader).
 *  - A Super Admin's own request is applied at once (operator rule 2026-10-24,
 *    "SA own work not held"), recorded as superAdminExemptGates ['AHU_STATE_APPROVAL'].
 *    Its data-integrity refusals (already in that state, already pending, the
 *    REFUSE policy) still apply.
 *  - Nobody switches or rejects their own request (403 SELF_APPROVAL_FORBIDDEN),
 *    Super Admin included: another user carries it out.
 *  - One PENDING request per AHU (partial unique index; 409 AHU_REQUEST_PENDING).
 *  - Every refusal runs in assertCan* BEFORE the re-auth gate (validate before
 *    sign) and again in the write, where the AHU rows are locked FOR UPDATE.
 */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { auditLog } from '../../lib/audit.js';
import { requireRemark } from '../../lib/remarks.js';
import { rangeStartOrThrow, rangeEndOrThrow } from '../../lib/date-range-guard.js';
import { isSuperAdminOwnWork, superAdminExemptionFields } from '../../lib/super-admin-own-work.js';
import { notifyRequestRaised, notifyRequestDecided } from '../../lib/request-notify.js';
import {
  getAhuStateApprovalConfig, roleMayAct, type AhuStateApprovalConfig,
} from '../config/request-approval-config.js';
import type { RequestContext } from '../../types/context.js';

export type AhuRunningState = 'ON' | 'OFF';
export interface AhuStateRequestInput { ahuIds: string[]; targetState: AhuRunningState; remarks?: string }
/** SWITCH = carry the request out (the AHU switches); APPROVE = the same, sent by an APK built before 2026-12-05. */
export interface AhuStateDecideInput { requestIds: string[]; action: 'SWITCH' | 'APPROVE' | 'REJECT'; remarks?: string }
export interface AhuStateListQuery { status?: string; from?: string; to?: string; ahuId?: string; page?: number; limit?: number }

/** AHUs one request may name, and requests one decision may take. */
export const AHU_STATE_MAX_ITEMS = 500;
const NAMES_IN_MESSAGE = 10;

type Db = Prisma.TransactionClient;

function namesLine(names: string[]): string {
  return `${names.slice(0, NAMES_IN_MESSAGE).join(', ')}${names.length > NAMES_IN_MESSAGE ? ` and ${names.length - NAMES_IN_MESSAGE} more` : ''}`;
}

const stateWord = (s: string) => (s === 'ON' ? 'ON' : 'OFF');
/** A request's stored status in words: a switched request is stored APPROVED (key kept) but reads "done". */
const statusWord = (s: string) => (s === 'APPROVED' ? 'done' : s === 'REJECTED' ? 'rejected' : s.toLowerCase());

// ─── Roles ─────────────────────────────────────────────────────────────────

/** 403 FORBIDDEN_ROLE unless the caller's role is configured for `step` (Super Admin always may). */
export function assertAhuStateRole(ctx: Pick<RequestContext, 'userRole'>, cfg: AhuStateApprovalConfig, step: 'request' | 'approve'): void {
  if (roleMayAct(cfg, ctx.userRole, step)) return;
  const allowed = step === 'request' ? cfg.requestRoles : cfg.approveRoles;
  const who = allowed.length ? allowed.map((r) => `"${r}"`).join(' or ') : 'Super Admin';
  const verb = step === 'request' ? 'request an AHU ON or OFF' : 'switch AHUs on ON/OFF requests or reject them';
  throw new AppError(403, 'FORBIDDEN_ROLE', `Only ${who} can ${verb} (Config → Role Assignments → AHU ON/OFF Requests).`);
}

// ─── Cleaning in progress (the REFUSE policy) ──────────────────────────────

/**
 * AHU id → the names of its filters with a cleaning cycle IN PROGRESS. Read
 * through `db` so the write re-checks under its lock. Every child counts, not
 * only the "counted" filters: any cycle in progress is cleaning in progress.
 */
export async function cyclesInProgressUnder(ahuIds: readonly string[], db: Db = prisma): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (ahuIds.length === 0) return out;
  const children = await db.assetInstance.findMany({
    where: { parentId: { in: [...ahuIds] } },
    select: { id: true, name: true, parentId: true },
  });
  if (children.length === 0) return out;
  const byId = new Map(children.map((c) => [c.id, c]));
  const cycles = await db.cleaningCycle.findMany({
    where: { status: 'IN_PROGRESS', filterId: { in: children.map((c) => c.id) } },
    select: { filterId: true },
  });
  for (const c of cycles) {
    const f = byId.get(c.filterId);
    if (!f?.parentId) continue;
    const list = out.get(f.parentId) ?? [];
    if (!list.includes(f.name)) list.push(f.name);
    out.set(f.parentId, list);
  }
  return out;
}

function cleaningInProgressError(busy: Array<{ name: string; filters: string[] }>): AppError {
  const lines = busy.map((b) => `${b.name} (${namesLine(b.filters)})`);
  return new AppError(409, 'AHU_CLEANING_IN_PROGRESS',
    `A filter of ${busy.length === 1 ? 'this AHU is' : 'these AHUs is'} being cleaned, so it cannot be switched ON: ${lines.slice(0, NAMES_IN_MESSAGE).join('; ')}${lines.length > NAMES_IN_MESSAGE ? ` and ${lines.length - NAMES_IN_MESSAGE} more` : ''}. `
    // Names the setting as the Role Assignments card shows it ("ON while a filter is being cleaned" → "Refuse ON").
    + 'Finish or terminate the cleaning first (Config → Role Assignments → AHU ON/OFF Requests → ON while a filter is being cleaned: "Refuse ON").',
    { ahus: busy.map((b) => ({ name: b.name, filters: b.filters })) });
}

/** Under REFUSE, 409 AHU_CLEANING_IN_PROGRESS when any of these AHUs has a filter mid-cycle. */
async function assertPolicyAllowsOn(
  cfg: AhuStateApprovalConfig,
  ahus: Array<{ id: string; name: string }>,
  db: Db = prisma,
): Promise<void> {
  if (cfg.midCleaningOnPolicy !== 'REFUSE' || ahus.length === 0) return;
  const busyMap = await cyclesInProgressUnder(ahus.map((a) => a.id), db);
  const busy = ahus.filter((a) => busyMap.has(a.id)).map((a) => ({ name: a.name, filters: busyMap.get(a.id)! }));
  if (busy.length) throw cleaningInProgressError(busy);
}

// ─── Read: AHUs with their state ───────────────────────────────────────────

export async function listAhus(q: { blockId?: string; areaId?: string }) {
  const where: Prisma.AhuWhereInput = { isActive: true };
  if (q.areaId) where.areaId = q.areaId;
  if (q.blockId) where.OR = [{ blockId: q.blockId }, { area: { blockId: q.blockId } }];
  const ahus = await prisma.ahu.findMany({
    where,
    select: {
      id: true, name: true, areaId: true, blockId: true, runningState: true, runningStateChangedAt: true, runningStateChangedByName: true,
      area: { select: { name: true, blockId: true, block: { select: { id: true, name: true } } } },
      block: { select: { id: true, name: true } },
    },
    orderBy: { name: 'asc' },
  });
  const pending = ahus.length
    ? await prisma.ahuStateRequest.findMany({
        where: { ahuId: { in: ahus.map((a) => a.id) }, status: 'PENDING' },
        select: { id: true, ahuId: true, targetState: true, requestedByName: true, requestedAt: true },
      })
    : [];
  const pendingByAhu = new Map(pending.map((p) => [p.ahuId, p]));
  return ahus.map((a) => {
    const block = a.block ?? a.area?.block ?? null;
    const p = pendingByAhu.get(a.id);
    return {
      id: a.id, name: a.name,
      areaId: a.areaId, areaName: a.area?.name ?? null,
      blockId: block?.id ?? a.blockId ?? a.area?.blockId ?? null, blockName: block?.name ?? null,
      runningState: a.runningState, changedAt: a.runningStateChangedAt, changedByName: a.runningStateChangedByName,
      pendingRequest: p ? { id: p.id, targetState: p.targetState, requestedByName: p.requestedByName, requestedAt: p.requestedAt } : null,
    };
  });
}

/** `{ [ahuId]: 'ON' | 'OFF' }` for every AHU — the tablet's offline map (lib/ahu-running-cache.ts). */
export async function runningMap(): Promise<Record<string, AhuRunningState>> {
  const rows = await prisma.ahu.findMany({ select: { id: true, runningState: true } });
  const out: Record<string, AhuRunningState> = {};
  for (const r of rows) out[r.id] = r.runningState === 'ON' ? 'ON' : 'OFF';
  return out;
}

// ─── Request ───────────────────────────────────────────────────────────────

/** Every refusal of a new request, before the signature and again in the write. */
export async function assertCanRequest(ctx: RequestContext, input: AhuStateRequestInput) {
  const cfg = await getAhuStateApprovalConfig();
  assertAhuStateRole(ctx, cfg, 'request');
  if (input.targetState !== 'ON' && input.targetState !== 'OFF') {
    throw new AppError(400, 'VALIDATION', 'targetState must be "ON" or "OFF".');
  }
  const ids = [...new Set((input.ahuIds ?? []).filter((x) => typeof x === 'string' && x))];
  if (ids.length === 0) throw new AppError(400, 'VALIDATION', 'Select at least one AHU.');
  if (ids.length > AHU_STATE_MAX_ITEMS) throw new AppError(400, 'VALIDATION', `A request can name at most ${AHU_STATE_MAX_ITEMS} AHUs.`);

  const ahus = await prisma.ahu.findMany({ where: { id: { in: ids }, isActive: true }, select: { id: true, name: true, runningState: true }, orderBy: { name: 'asc' } });
  if (ahus.length !== ids.length) {
    const found = new Set(ahus.map((a) => a.id));
    throw new AppError(400, 'AHU_TARGET_INVALID', `${ids.length - ahus.length} selected AHU(s) cannot be requested: not found or deactivated.`, { ahuIds: ids.filter((id) => !found.has(id)) });
  }
  const already = ahus.filter((a) => a.runningState === input.targetState);
  if (already.length) {
    throw new AppError(409, 'AHU_ALREADY_IN_STATE', `Already ${stateWord(input.targetState)}: ${namesLine(already.map((a) => a.name))}.`, { ahuIds: already.map((a) => a.id) });
  }
  const pending = await prisma.ahuStateRequest.findMany({ where: { ahuId: { in: ids }, status: 'PENDING' }, select: { ahuId: true, targetState: true } });
  if (pending.length) {
    const nameOf = new Map(ahus.map((a) => [a.id, a.name]));
    throw new AppError(409, 'AHU_REQUEST_PENDING',
      `A request is already waiting for: ${namesLine(pending.map((p) => `${nameOf.get(p.ahuId) ?? p.ahuId} (${stateWord(p.targetState)})`))}. Switch it or reject it first.`,
      { ahuIds: pending.map((p) => p.ahuId) });
  }
  if (input.targetState === 'ON') await assertPolicyAllowsOn(cfg, ahus);
  const remarks = requireRemark(input.remarks);
  return { cfg, ahus, remarks };
}

/** Lock the AHU rows (FOR UPDATE) in id order, so two writers on the same AHUs queue instead of deadlocking. */
async function lockAhus(tx: Db, ahuIds: readonly string[]) {
  const sorted = [...new Set(ahuIds)].sort();
  if (sorted.length === 0) return [];
  return tx.$queryRaw<Array<{ id: string; name: string; running_state: string; is_active: boolean }>>`
    SELECT id, name, running_state, is_active FROM ahus WHERE id = ANY(${sorted}::uuid[]) ORDER BY id FOR UPDATE
  `;
}

/** Switch one AHU and write AHU_STATE_CHANGED, inside the caller's transaction (rows already locked). */
async function applyState(
  tx: Db,
  ctx: RequestContext,
  ahu: { id: string; name: string },
  from: string,
  to: AhuRunningState,
  extra: { requestId: string; batchId: string; remarks: string; exempt: Record<string, unknown> },
) {
  const now = new Date();
  await tx.ahu.update({
    where: { id: ahu.id },
    data: { runningState: to, runningStateChangedAt: now, runningStateChangedBy: ctx.userSub || null, runningStateChangedByName: ctx.userId },
  });
  await auditLog({
    userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    action: 'AHU_STATE_CHANGED', targetType: 'ahu', targetId: ahu.id,
    beforeValue: { runningState: from },
    afterValue: { name: ahu.name, status: to, runningState: to, requestId: extra.requestId, batchId: extra.batchId, ...extra.exempt },
    reason: extra.remarks,
  }, tx);
}

export async function createRequests(ctx: RequestContext, input: AhuStateRequestInput) {
  const { cfg, ahus, remarks } = await assertCanRequest(ctx, input);
  const saOwn = isSuperAdminOwnWork(ctx);
  const exempt = superAdminExemptionFields(saOwn ? ['AHU_STATE_APPROVAL'] : []);
  const batchId = randomUUID();
  const target = input.targetState;

  let created: Array<{ id: string; ahuId: string; status: string }>;
  try {
    created = await prisma.$transaction(async (tx) => {
      // Re-check under the AHU row locks: state, pending and (for ON) the policy.
      const locked = await lockAhus(tx, ahus.map((a) => a.id));
      const lockedById = new Map(locked.map((l) => [l.id, l]));
      const gone = ahus.filter((a) => !lockedById.get(a.id)?.is_active);
      if (gone.length) throw new AppError(400, 'AHU_TARGET_INVALID', `Deactivated since the page loaded: ${namesLine(gone.map((a) => a.name))}.`);
      const already = ahus.filter((a) => lockedById.get(a.id)!.running_state === target);
      if (already.length) throw new AppError(409, 'AHU_ALREADY_IN_STATE', `Already ${stateWord(target)}: ${namesLine(already.map((a) => a.name))}.`, { ahuIds: already.map((a) => a.id) });
      if (target === 'ON') await assertPolicyAllowsOn(cfg, ahus, tx);

      const now = new Date();
      const rows: Array<{ id: string; ahuId: string; status: string }> = [];
      for (const a of ahus) {
        const req = await tx.ahuStateRequest.create({
          data: {
            batchId, ahuId: a.id, targetState: target,
            status: saOwn ? 'APPROVED' : 'PENDING',
            requestedBy: ctx.userSub, requestedByName: ctx.userId, requestRemarks: remarks, requestedAt: now,
            ...(saOwn ? { decidedBy: ctx.userSub, decidedByName: ctx.userId, decidedAt: now, superAdminExempt: true } : {}),
          },
          select: { id: true, ahuId: true, status: true },
        });
        rows.push(req);
        const from = lockedById.get(a.id)!.running_state;
        await auditLog({
          userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
          action: 'AHU_STATE_REQUESTED', targetType: 'ahu_state_request', targetId: req.id,
          afterValue: { name: a.name, ahuId: a.id, batchId, targetState: target, currentState: from, status: req.status, ...exempt },
          reason: remarks,
        }, tx);
        if (saOwn) {
          await auditLog({
            userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
            action: 'AHU_STATE_REQUEST_DONE', targetType: 'ahu_state_request', targetId: req.id,
            beforeValue: { status: 'PENDING' },
            afterValue: { name: a.name, ahuId: a.id, batchId, targetState: target, status: 'APPROVED', ...exempt },
            reason: `${remarks} — switched at once (a Super Admin's own request)`,
          }, tx);
          await applyState(tx, ctx, a, from, target, { requestId: req.id, batchId, remarks, exempt });
        }
      }
      return rows;
    });
  } catch (err) {
    // The partial unique index (one PENDING request per AHU) caught a request
    // raised for the same AHU at the same moment.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new AppError(409, 'AHU_REQUEST_PENDING', 'A request for one of these AHUs was raised at the same moment and is waiting to be switched. Refresh the page.');
    }
    throw err;
  }

  if (!saOwn) {
    const names = ahus.map((a) => a.name);
    await notifyRequestRaised({
      module: 'AHU_STATE', approverRoles: cfg.approveRoles, createdBy: ctx.userId,
      title: `AHU ${stateWord(target)} request to switch (${names.length} AHU${names.length === 1 ? '' : 's'})`,
      // The instruction comes before the reason: a long reason is clipped at 1000 characters.
      message: `${ctx.userId} requested ${namesLine(names)} to be switched ${stateWord(target)}. Open AHU → Requests to switch ${names.length === 1 ? 'it' : 'them'}. Reason: ${remarks}`,
      metadata: { batchId, targetState: target, requestIds: created.map((c) => c.id) },
    });
  }
  const nameOf = new Map(ahus.map((a) => [a.id, a.name]));
  return {
    batchId,
    appliedAtOnce: saOwn,
    requests: created.map((c) => ({ id: c.id, ahuId: c.ahuId, ahuName: nameOf.get(c.ahuId) ?? null, targetState: target, status: c.status })),
  };
}

// ─── List requests ─────────────────────────────────────────────────────────

export async function listRequests(q: AhuStateListQuery) {
  const where: Prisma.AhuStateRequestWhereInput = {};
  if (q.status) where.status = q.status; // schema enum: PENDING / APPROVED / REJECTED
  if (q.ahuId) where.ahuId = q.ahuId;
  if (q.from || q.to) {
    where.requestedAt = {
      ...(q.from ? { gte: rangeStartOrThrow(q.from, 'from') } : {}),
      ...(q.to ? { lte: rangeEndOrThrow(q.to, 'to') } : {}),
    };
  }
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 500);
  const page = Math.max(Number(q.page) || 1, 1);
  const [total, rows] = await Promise.all([
    prisma.ahuStateRequest.count({ where }),
    prisma.ahuStateRequest.findMany({
      where,
      include: {
        ahu: {
          select: {
            name: true, areaId: true, blockId: true, runningState: true,
            area: { select: { name: true, block: { select: { id: true, name: true } } } },
            block: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: [{ requestedAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  const items = rows.map(({ ahu, ...r }) => {
    const block = ahu.block ?? ahu.area?.block ?? null;
    return {
      ...r,
      ahuName: ahu.name, areaId: ahu.areaId, areaName: ahu.area?.name ?? null,
      blockId: block?.id ?? ahu.blockId ?? null, blockName: block?.name ?? null,
      currentState: ahu.runningState,
    };
  });
  return { items, total, page, limit };
}

// ─── Decide ────────────────────────────────────────────────────────────────

/** Every refusal of a decision, before the signature and again in the write. */
export async function assertCanDecide(ctx: RequestContext, input: AhuStateDecideInput) {
  const cfg = await getAhuStateApprovalConfig();
  assertAhuStateRole(ctx, cfg, 'approve');
  if (input.action !== 'SWITCH' && input.action !== 'APPROVE' && input.action !== 'REJECT') throw new AppError(400, 'VALIDATION', 'action must be "SWITCH" or "REJECT".');
  const ids = [...new Set((input.requestIds ?? []).filter((x) => typeof x === 'string' && x))];
  if (ids.length === 0) throw new AppError(400, 'VALIDATION', 'Select at least one request.');
  if (ids.length > AHU_STATE_MAX_ITEMS) throw new AppError(400, 'VALIDATION', `At most ${AHU_STATE_MAX_ITEMS} requests can be decided at once.`);
  const rows = await prisma.ahuStateRequest.findMany({
    where: { id: { in: ids } },
    include: { ahu: { select: { id: true, name: true, isActive: true, runningState: true } } },
  });
  if (rows.length !== ids.length) {
    const found = new Set(rows.map((r) => r.id));
    throw new AppError(404, 'NOT_FOUND', 'Request not found.', { requestIds: ids.filter((id) => !found.has(id)) });
  }
  const notPending = rows.filter((r) => r.status !== 'PENDING');
  if (notPending.length) {
    throw new AppError(409, 'INVALID_STATUS', `Already done or rejected: ${namesLine(notPending.map((r) => `${r.ahu.name} (${statusWord(r.status)})`))}.`);
  }
  // Separation of duties, fail closed: an unidentified caller cannot prove it is someone else.
  if (!ctx.userSub) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The signing user could not be identified, so separation of duties cannot be verified.');
  const own = rows.filter((r) => r.requestedBy === ctx.userSub);
  if (own.length) {
    throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', `You cannot switch or reject your own request (${namesLine(own.map((r) => r.ahu.name))}). A different user must carry it out.`);
  }
  const remarks = requireRemark(input.remarks);
  if (input.action !== 'REJECT') {
    const gone = rows.filter((r) => !r.ahu.isActive);
    if (gone.length) {
      throw new AppError(409, 'AHU_TARGET_INVALID', `Deactivated since the request: ${namesLine(gone.map((r) => r.ahu.name))}. Reject the request instead.`);
    }
    const already = rows.filter((r) => r.ahu.runningState === r.targetState);
    if (already.length) {
      throw new AppError(409, 'AHU_ALREADY_IN_STATE', `Already ${namesLine(already.map((r) => `${r.ahu.name} ${stateWord(r.targetState)}`))}. Reject the request instead.`);
    }
    await assertPolicyAllowsOn(cfg, rows.filter((r) => r.targetState === 'ON').map((r) => r.ahu));
  }
  return { cfg, rows, remarks };
}

export async function decideRequests(ctx: RequestContext, input: AhuStateDecideInput) {
  const { cfg, rows, remarks } = await assertCanDecide(ctx, input);
  // SWITCH (or APPROVE from an older APK) carries the request out; REJECT changes nothing.
  const doSwitch = input.action !== 'REJECT';
  const decided: Array<{ id: string; ahuId: string; ahuName: string; targetState: string; status: string; requestedByName: string }> = [];
  const skipped: Array<{ id: string; ahuName: string; code: string; message: string }> = [];

  // One transaction per request, as the FCR decisions: one AHU that changed under
  // the decision (its state, or a cleaning started under FREEZE→REFUSE) is
  // reported and skipped; the others are still decided.
  for (const r of rows) {
    try {
      const ok = await prisma.$transaction(async (tx) => {
        const [locked] = await lockAhus(tx, [r.ahuId]);
        const now = new Date();
        const res = await tx.ahuStateRequest.updateMany({
          where: { id: r.id, status: 'PENDING' },
          data: { status: doSwitch ? 'APPROVED' : 'REJECTED', decidedBy: ctx.userSub, decidedByName: ctx.userId, decisionRemarks: remarks, decidedAt: now },
        });
        if (res.count === 0) return false; // decided concurrently
        if (doSwitch) {
          if (!locked?.is_active) throw new AppError(409, 'AHU_TARGET_INVALID', `${r.ahu.name} was deactivated since the request.`);
          if (locked.running_state === r.targetState) throw new AppError(409, 'AHU_ALREADY_IN_STATE', `${r.ahu.name} is already ${stateWord(r.targetState)}.`);
          if (r.targetState === 'ON') await assertPolicyAllowsOn(cfg, [{ id: r.ahuId, name: r.ahu.name }], tx);
        }
        await auditLog({
          userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
          action: doSwitch ? 'AHU_STATE_REQUEST_DONE' : 'AHU_STATE_REJECTED', targetType: 'ahu_state_request', targetId: r.id,
          beforeValue: { status: 'PENDING' },
          afterValue: { name: r.ahu.name, ahuId: r.ahuId, batchId: r.batchId, targetState: r.targetState, status: doSwitch ? 'APPROVED' : 'REJECTED', requestedByName: r.requestedByName },
          reason: remarks,
        }, tx);
        if (doSwitch) {
          await applyState(tx, ctx, { id: r.ahuId, name: r.ahu.name }, locked.running_state, r.targetState as AhuRunningState, { requestId: r.id, batchId: r.batchId, remarks, exempt: {} });
        }
        return true;
      });
      if (ok) decided.push({ id: r.id, ahuId: r.ahuId, ahuName: r.ahu.name, targetState: r.targetState, status: doSwitch ? 'APPROVED' : 'REJECTED', requestedByName: r.requestedByName });
      else skipped.push({ id: r.id, ahuName: r.ahu.name, code: 'INVALID_STATUS', message: 'Switched or rejected by someone else at the same moment.' });
    } catch (err) {
      if (!(err instanceof AppError) || rows.length === 1) throw err;
      skipped.push({ id: r.id, ahuName: r.ahu.name, code: err.code, message: err.message });
    }
  }

  // Requester notices: one per requester and decision, naming its AHUs.
  const byRequester = new Map<string, typeof decided>();
  for (const d of decided) byRequester.set(d.requestedByName, [...(byRequester.get(d.requestedByName) ?? []), d]);
  for (const [requester, list] of byRequester) {
    const lines = list.map((d) => `${d.ahuName} → ${stateWord(d.targetState)}`);
    await notifyRequestDecided({
      module: 'AHU_STATE', decision: doSwitch ? 'APPROVED' : 'REJECTED', requesterUsername: requester, createdBy: ctx.userId,
      title: `AHU ON/OFF request ${doSwitch ? 'done' : 'rejected'} (${list.length} AHU${list.length === 1 ? '' : 's'})`,
      message: doSwitch
        ? `${ctx.userId} switched: ${namesLine(lines)}. Remarks: ${remarks}`
        : `${ctx.userId} rejected: ${namesLine(lines)}. Nothing changed. Remarks: ${remarks}`,
      metadata: { requestIds: list.map((d) => d.id) },
    });
  }
  return {
    processed: decided.length,
    results: decided.map((d) => ({ id: d.id, ahuId: d.ahuId, ahuName: d.ahuName, targetState: d.targetState, status: d.status })),
    skipped,
  };
}
