import { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import { AppError } from '../../lib/errors.js';
import { parseRangeStart, parseRangeEnd, toDateColumnDay } from '../../lib/date-range-guard.js';
import { enumValuesContaining } from '../../lib/enum-search.js';
import { prisma } from '../../lib/prisma.js';
import { cappedCount, cappedTotalPages } from '../../lib/capped-count.js';
import { enforceReauthAlways } from '../../lib/reauth-check.js';
import { readSuperAdminApiEnabledUncached, setSuperAdminApiEnabled, invalidateSuperAdminApiCache } from '../../lib/super-admin-lock.js';
import { auditLog, lockAuditChain, type AuditTx } from '../../lib/audit.js';
import { deletedRowCopy, type RawAuditRow } from '../../lib/audit-redaction.js';
import { requireDataEditReauth, reasonSchemaProps, readChangeReason, auditManualChange, sanitizeSnapshot, refuseRedactedAuditRow } from './manual-change.js';
import { assertAuditRowUnchanged } from '../../lib/audit-recorded-changes.js';
import {
  historyGatePreHandler, assertRetiredFilterHasNoHistory, assertReplacementFilterHasNoHistory,
  assertCycleHasNoHistory, assertPmVisitHasNoHistory,
} from './history-gates.js';
import { sendHistoryLinksError } from '../../lib/history-links.js';
import recordEditRoutes from './record-edit-routes.js';
import { checkPerformer, performerPreHandler, shownPerformer } from './performer.js';
import { computeChecksum } from '../filter-operations/helpers.js';
import { assertSeparation } from '../pm-schedules/pm-separation-guard.js';
import { syncDeviationWithVisit } from '../pm-schedules/pm-deviations.js';
import { pmVisitMonth, pmVisitStatuses } from '../pm-schedules/pm-shared.js';
import { buildContext } from '../../lib/build-context.js';
import { ahuGatePreHandler, ahuIdsOfFilters, lockFiltersAndAssertAhusOffTx } from '../assets/ahu-gate-targets.js';
import { supersedeOrphanedApprovalsTx } from '../stage-approvals/supersede.js';
import { AHU_RUNNING_CODE } from '../ahu-state/ahu-running-gate.js';
import { reconcileFcrForAhus } from '../fcr/fcr-cycle-hooks.js';
import type { FcrActor } from '../fcr/fcr-cycle-hooks.js';
import { NotificationType, PmEntryApprovalStatus, CleaningCycleStatus, FilterEventType, BlockChangeStatus, DeviationStatus, DeviationClosureKind } from '@prisma/client';

/**
 * The in-transaction AHU check (2026-12-02) throws 409 AHU_RUNNING inside writes
 * whose catch turns every other failure into a 400 CREATE_FAILED / DELETE_FAILED.
 * It must reach the client as the 409 the web and tablet show in the AHU popup
 * (isAhuRunningError), exactly as the preHandler's refusal does.
 */
function rethrowAhuRunning(e: unknown): void {
  if (e instanceof AppError && e.code === AHU_RUNNING_CODE) throw e;
}

/**
 * DATE (`@db.Date`) columns take a bare calendar day only (2026-12-02, web §6.6).
 * The console handlers built `new Date(value)` from ANY instant and Prisma
 * truncates a DATE in UTC, so an instant such as 2026-06-20T18:30:00.000Z (local
 * midnight in India) — what an older web bundle still open in a tab sends —
 * saved the PREVIOUS day with no error. Since 2026-12-02 the web sends exactly
 * `yyyy-mm-dd`, and `new Date('yyyy-mm-dd')` is that day at UTC midnight, stored
 * as itself whatever the server's zone. Anything else is refused.
 */
const BARE_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function isCalendarDay(value: string): boolean {
  if (!BARE_DAY_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/**
 * A preHandler that checks a route's DATE fields BEFORE the console signs
 * (`requireDataEditReauth`; D03-09: a refused request costs no password and
 * writes no REAUTH row). Per field, what a blank ('' / null) means:
 *  - 'clears': allowed (the handler clears an optional column);
 *  - 'absent': allowed (a create treats it as not sent and fills a default);
 *  - 'refused': 400 INVALID_VALUE — a required column cannot be emptied.
 */
function dateColumnPreHandler(fields: Record<string, 'clears' | 'absent' | 'refused'>, opts: { blankMessage?: string } = {}) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    for (const [field, blank] of Object.entries(fields)) {
      const value = body[field];
      if (value === undefined) continue;
      if (value === '' || value === null) {
        if (blank === 'refused') {
          return reply.code(400).send({ error: 'INVALID_VALUE', message: opts.blankMessage ?? `${field} cannot be blank` });
        }
        continue;
      }
      if (typeof value !== 'string' || !isCalendarDay(value)) {
        return reply.code(400).send({ error: 'INVALID_VALUE', message: `${field} must be a calendar day (yyyy-mm-dd)` });
      }
    }
  };
}

// Console verification 2026-09-04: an invalid enum value (e.g. a notification
// `type` that is not a NotificationType) used to reach Prisma and come back as
// a 400 whose message was the raw `prisma.notification.create()` invocation
// dump. The dialogs only offer enum values, so this is an API-only surface -
// but the message must still be a clean validation error, not a stack.
const CONSOLE_ENUM_FIELDS: Record<string, Record<string, Record<string, string>>> = {
  cleaningCycle: { status: CleaningCycleStatus },
  filterEvent: { eventType: FilterEventType },
  notification: { type: NotificationType },
  pmScheduleEntry: { approvalStatus: PmEntryApprovalStatus },
  blockChangeRequest: { status: BlockChangeStatus },
  deviation: { status: DeviationStatus, closureKind: DeviationClosureKind },
};
function invalidEnum(model: keyof typeof CONSOLE_ENUM_FIELDS, data: Record<string, unknown>): { error: string; message: string } | null {
  for (const [field, values] of Object.entries(CONSOLE_ENUM_FIELDS[model])) {
    const v = data[field];
    if (v === undefined || v === null) continue;
    if (!(typeof v === 'string' && v in values)) {
      return { error: 'INVALID_VALUE', message: `${field} must be one of: ${Object.keys(values).join(', ')}` };
    }
  }
  return invalidValue(data);
}

/**
 * M50 (QA 2026-10-19): every generic handler builds `data` with `new Date(x)` /
 * `Number(x)` and no check, so a bad date or a non-number reached Prisma as a
 * PrismaClientValidationError (no code) → 500 + SYSTEM_ERROR notification.
 * Called through invalidEnum, which every create/update handler already runs
 * just before its write, so one change covers all of them.
 */
function invalidValue(data: Record<string, unknown>): { error: string; message: string } | null {
  for (const [field, v] of Object.entries(data)) {
    if (v instanceof Date && Number.isNaN(v.getTime())) return { error: 'INVALID_VALUE', message: `${field} must be a valid date-time` };
    if (typeof v === 'number' && !Number.isFinite(v)) return { error: 'INVALID_VALUE', message: `${field} must be a number` };
  }
  if (data.month !== undefined && data.month !== null) {
    const m = data.month as number;
    if (!Number.isInteger(m) || m < 1 || m > 12) return { error: 'INVALID_VALUE', message: 'month must be a whole number from 1 to 12' };
  }
  if (typeof data.toleranceDays === 'number' && (data.toleranceDays < 0 || !Number.isInteger(data.toleranceDays))) {
    return { error: 'INVALID_VALUE', message: 'toleranceDays must be a whole number of 0 or more' };
  }
  return null;
}

/**
 * Super Admin routes — SUPER_ADMIN only, platform management
 * Prefix: /api/super-admin
 *
 * 2026-05-26 (PA-REAUTH-3): every mutation under this module gained a reauth
 * step via `requireDataEditReauth` — identity confirmation on each edit.
 *
 * 2026-08-27 AUDIT-TRAIL RETROFIT: the "no audit trail" era is over. Every
 * PUT / POST / DELETE below now
 *   (a) demands a `_changeReason` of at least 5 characters, and
 *   (b) writes a MANUAL_RECORD_CREATED / _UPDATED / _DELETED row through
 *       `auditManualChange()`, carrying before + after snapshots, the reason,
 *       actor, IP and session.
 * The key is `_changeReason`, not `reason`, because `reason` is a real column
 * on BlockChangeRequest — a shared key would overwrite the record's own field.
 *
 * The audit row is written AFTER the data write for creates/updates (so it can
 * carry the real result) and BEFORE it for deletes (so `beforeValue` survives
 * the row it describes). A failed audit write rolls the whole thing back only
 * where the handler runs in a transaction; see each handler.
 */
/**
 * Where an unretire puts the filter back, and the replacement filter it removes
 * (2026-12-01: shared by the AHU-running gate and the handler, so they cannot
 * disagree). The parent is the one asked for, else the one saved at retirement,
 * else the replacement filter's (the new filter inherited it). Null when the
 * filter is not a retired one.
 */
/** Who an FCR reconcile is recorded as (the Super Admin making the change). */
function fcrActor(req: FastifyRequest): FcrActor {
  const ctx = buildContext(req);
  return { userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId };
}

async function resolveUnretire(id: string, bodyParentId: string | null | undefined) {
  const filter = await prisma.assetInstance.findFirst({ where: { id, status: 'Retired' } });
  if (!filter) return null;
  const customAttrs = (filter.customAttributes as any) ?? {};
  let restoreParentId: string | null = bodyParentId || customAttrs._preRetireParentId || null;
  // The FILTER_RETIRED / FILTER_REPLACED audit rows are left intact — they are
  // the §11 record of what happened, and audit_trail is delete-protected.
  const replacementAudit = await prisma.auditTrail.findFirst({
    where: { action: 'FILTER_REPLACED', targetId: id },
    select: { afterValue: true },
    orderBy: { timestamp: 'desc' },
  });
  const replacedById = ((replacementAudit?.afterValue as any) ?? {}).newFilterId ?? null;
  // Resolve the replacement filter once: it supplies the parent fallback and
  // tells us whether there's anything to clean up — it may already be gone
  // from an earlier unretire.
  let replacementFilterId: string | null = null;
  let replacementParentId: string | null = null;
  if (replacedById) {
    const newFilter = await prisma.assetInstance.findUnique({ where: { id: replacedById }, select: { id: true, parentId: true } });
    if (newFilter) {
      replacementFilterId = newFilter.id;
      replacementParentId = newFilter.parentId;
      if (!restoreParentId && newFilter.parentId) restoreParentId = newFilter.parentId;
    }
  }
  return { filter, customAttrs, restoreParentId, replacementFilterId, replacementParentId };
}

export default async function superAdminRoutes(app: FastifyInstance) {
  // SUPER_ADMIN edits launched from the user-facing pages (RFID Track Record,
  // Filters, Retirement / Replacement lists) - same prefix, same guards.
  await app.register(recordEditRoutes);

  // â”€â”€â”€ PLATFORM STATS â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  app.get('/stats', {
    preHandler: [app.requireRole('SUPER_ADMIN')],
    schema: {
      tags: ['Super Admin'],
      summary: 'Platform-wide statistics',
    },
  }, async () => {
    const [userCount, entityCount] = await Promise.all([
      prisma.user.count(),
      prisma.assetInstance.count({ where: { isActive: true } }),
    ]);
    // devices: 0 retained for response-shape backward compat (UI may still read it).
    return { users: userCount, devices: 0, entities: entityCount };
  });

  // ─── SUPER ADMIN API KILL-SWITCH ──────────────────────────────────
  // Global ON/OFF for "everything the SUPER_ADMIN can do". When OFF, the
  // auth plugin (plugins/auth.ts) freezes every SUPER_ADMIN request except a
  // tiny allowlist that INCLUDES these two endpoints — so the switch can
  // always be read and flipped back ON. Login is public and also unaffected.
  // Enforcement lives in auth.ts; these endpoints just persist/read the flag.

  app.get('/api-lock', {
    preHandler: [app.requireRole('SUPER_ADMIN')],
    schema: {
      tags: ['Super Admin'],
      summary: 'Read the Super Admin API access switch (true = APIs enabled)',
    },
  }, async () => {
    const enabled = await readSuperAdminApiEnabledUncached();
    return { enabled };
  });

  app.put('/api-lock', {
    // requireRole keeps this SUPER_ADMIN-only; enforceReauthAlways forces a
    // password step on every flip (this is a security control — see the
    // "Yes, require password" decision). Both must pass before we persist.
    preHandler: [app.requireRole('SUPER_ADMIN')],
    schema: {
      tags: ['Super Admin'],
      summary: 'Enable/disable Super Admin API access (password required)',
      body: {
        type: 'object',
        required: ['enabled'],
        properties: {
          enabled: { type: 'boolean' },
          _currentPassword: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    const { ok } = await enforceReauthAlways('TOGGLE_SUPER_ADMIN_API_ACCESS', req, reply);
    if (!ok) return; // enforceReauthAlways already sent 401

    const { enabled } = req.body as { enabled: boolean };
    const before = await readSuperAdminApiEnabledUncached();
    // 2026-12-02: the switch and its audit row in ONE transaction (the row was
    // written after the switch had committed, so a failed audit write left the
    // Super Admin API switched with no record). The cache is busted after commit.
    await prisma.$transaction(async (tx) => {
      await setSuperAdminApiEnabled(enabled, req.user.sub, tx);
      await auditLog({
        userId: req.user.username, // username, not uuid (compliance F3)
        userName: req.user.username,
        userRole: req.user.role,
        action: 'SUPER_ADMIN_API_ACCESS_CHANGED',
        targetType: 'config',
        targetId: 'super-admin-api-access',
        beforeValue: { enabled: before },
        afterValue: { enabled },
        signatureMeaning: `Super Admin API access ${enabled ? 'ENABLED' : 'DISABLED'}`,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        sessionId: req.user.sessionId,
      }, tx);
    });
    invalidateSuperAdminApiCache();

    return { enabled };
  });

  // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
  // FILTER DATA MANAGEMENT - SUPER_ADMIN ONLY
  // Edit / create / delete retirement and replacement records, and restore a
  // retired filter. Every operation is audited (2026-08-27 retrofit).
  //
  // Read this before touching anything below:
  //   * a RETIREMENT record IS the filter's AssetInstance row (status Retired)
  //   * a REPLACEMENT record IS an audit_trail row (action FILTER_REPLACED) -
  //     getReplacements() reads straight from it; there is no other table.
  // So editing or deleting a replacement edits or deletes an audit row, which
  // invalidates that row's checksum and every chain link after it. That break
  // is deliberate and stays LOUD (verify-chain keeps reporting it) - the same
  // policy as the 2026-07-01 AUDIT_DELETE decision. A meta-audit row is always
  // written FIRST so the destroyed/edited content survives in beforeValue.
  // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

  // â”€â”€â”€ Edit a retired filter's fields â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  app.put('/filter-data/retirements/:id', {
    // LOG-08 (2026-12-15): a new performer must be a real user, checked before the signature.
    preHandler: [
      app.requireRole('SUPER_ADMIN'),
      performerPreHandler('retiredBy', async (req) => shownPerformer(await prisma.auditTrail.findFirst({
        where: { action: 'FILTER_RETIRED', targetId: (req.params as { id: string }).id },
        orderBy: { timestamp: 'desc' }, select: { userName: true, userId: true },
      }))),
      // Date / performer / remarks rewrite the FILTER_RETIRED row: never a redacted one (WAPT-10).
      refuseRedactedAuditRow(async (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        if (b.retiredAt === undefined && b.retiredBy === undefined && b.remarks === undefined) return null;
        return prisma.auditTrail.findFirst({
          where: { action: 'FILTER_RETIRED', targetId: (req.params as { id: string }).id },
          orderBy: { timestamp: 'desc' }, select: { redactedAt: true },
        });
      }),
      requireDataEditReauth,
    ],
    schema: {
      tags: ['Super Admin'],
      summary: 'Edit retired filter record',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: {
        type: 'object',
        required: ['_changeReason'],
        properties: {
          ...reasonSchemaProps,
          name: { type: 'string' },
          attributes: { type: 'object' },
          filterSet: { type: 'string', enum: ['SET_A', 'SET_B', ''] },
          updatedAt: { type: 'string' },
          // 2026-09-05 (Retirement List page edit): the date, performer and
          // remarks live on the FILTER_RETIRED audit row, not on the asset -
          // changing them rewrites that row; its AUDIT_RECORD_UPDATED record is
          // what Verify Chain checks it against since WAPT-10 (2026-12-16).
          retiredAt: { type: 'string' },
          retiredBy: { type: 'string', maxLength: 100, description: 'Username of the performer' },
          remarks: { type: 'string', maxLength: 2000 },
        },
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const filter = await prisma.assetInstance.findFirst({ where: { id, status: 'Retired' } });
    if (!filter) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Retired filter not found' });
    const beforeDetails = await prisma.filterDetails.findUnique({ where: { assetInstanceId: id }, select: { filterSet: true } });

    // 2026-10-21: EVERY input is validated before the first write, and every
    // write - the FILTER_RETIRED row rewrite, its meta-audit row, the sidecar,
    // the asset row and the MANUAL_RECORD_UPDATED row - commits in ONE
    // transaction. Before, the audit-row rewrite committed on its own and an
    // unparseable `updatedAt` then failed the asset update: the operator got a
    // 400 while a chain-breaking edit of the §11 retirement row had landed.
    const data: any = {};
    if (body.name !== undefined) data.name = body.name;
    if (body.attributes !== undefined) data.attributes = body.attributes;
    if (body.updatedAt !== undefined) {
      const d = new Date(body.updatedAt);
      if (Number.isNaN(d.getTime())) return reply.code(400).send({ error: 'INVALID_VALUE', message: 'updatedAt must be a valid date-time' });
      data.updatedAt = d;
    }

    let retireRow: Awaited<ReturnType<typeof prisma.auditTrail.findFirst>> = null;
    const rowData: any = {};
    if (body.retiredAt !== undefined || body.retiredBy !== undefined || body.remarks !== undefined) {
      // getRetirements() joins the LATEST FILTER_RETIRED row per filter; edit that one.
      retireRow = await prisma.auditTrail.findFirst({ where: { action: 'FILTER_RETIRED', targetId: id }, orderBy: { timestamp: 'desc' } });
      if (!retireRow) return reply.code(404).send({ error: 'NOT_FOUND', message: 'No FILTER_RETIRED audit row for this filter - nothing carries its date, performer or remarks' });
      if (body.retiredAt !== undefined) {
        const d = new Date(body.retiredAt);
        if (Number.isNaN(d.getTime())) return reply.code(400).send({ error: 'INVALID_VALUE', message: 'retiredAt must be a valid date-time' });
        rowData.timestamp = d;
      }
      if (body.retiredBy !== undefined) {
        // LOG-08: the same check as the preHandler (a typed User ID, case ignored);
        // the performer sent back unchanged leaves the row's actor alone.
        const performer = await checkPerformer(body.retiredBy, shownPerformer(retireRow));
        if (!performer.ok) return reply.code(404).send({ error: 'NOT_FOUND', message: performer.message });
        // Username in the actor column, as retire() writes it (compliance F3).
        if (performer.username) { rowData.userId = performer.username; rowData.userName = performer.username; }
      }
      if (body.remarks !== undefined) rowData.afterValue = { ...((retireRow.afterValue as any) ?? {}), remarks: body.remarks?.trim() || null };
      // Only the performer, sent back unchanged (LOG-08): nothing on the row
      // changes, so it is not rewritten and no in-place edit is recorded.
      if (Object.keys(rowData).length === 0) retireRow = null;
    }
    const auditRowEdited = retireRow !== null;

    const actor = req.user as any;
    const updated = await prisma.$transaction(async (tx) => {
      // DB-08 (security audit 2026-12-10): every write that can fail comes
      // BEFORE the audit rows. chain_position comes from a sequence, so an audit
      // row inserted and then rolled back used up its number for good, and
      // verify-chain reported the gap as a deleted row.
      // filterSet now lives on FilterDetails (Step 6) - route to the sidecar.
      if (body.filterSet !== undefined) {
        await tx.filterDetails.upsert({
          where: { assetInstanceId: id },
          update: { filterSet: body.filterSet || null },
          create: { assetInstanceId: id, filterSet: body.filterSet || null },
        });
      }
      const u = Object.keys(data).length > 0
        ? await tx.assetInstance.update({ where: { id }, data })
        : await tx.assetInstance.findUnique({ where: { id } });
      if (retireRow) {
        // The retirement record itself is an audit_trail row. Same contract as
        // the replacement edit below: the audit-chain lock BEFORE the row (F-24
        // order), the row still as read (WAPT-10), the edit, then the meta-audit
        // row holding the values written and replaced; no checksum recompute -
        // Verify Chain checks the row against that record (WAPT-10).
        await lockAuditChain(tx);
        await assertAuditRowUnchanged(tx, retireRow.id, retireRow);
        await tx.auditTrail.update({ where: { id: retireRow.id }, data: rowData });
        await auditLog({
          userId: actor?.username, userName: actor?.username, userRole: actor?.role, // username, not uuid (compliance F3)
          action: 'AUDIT_RECORD_UPDATED', targetType: 'audit_trail', targetId: retireRow.id,
          beforeValue: { timestamp: retireRow.timestamp, userId: retireRow.userId, userName: retireRow.userName, afterValue: retireRow.afterValue, action: retireRow.action },
          afterValue: { timestamp: rowData.timestamp ?? retireRow.timestamp, userId: rowData.userId ?? retireRow.userId, userName: rowData.userName ?? retireRow.userName, afterValue: rowData.afterValue ?? retireRow.afterValue },
          reason,
          signatureMeaning: `Retirement record ${retireRow.id} (filter "${filter.name}") edited in place; this record holds the values written and the values replaced`,
          ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: actor?.sessionId,
        }, tx);
      }
      // filterSet lives on the sidecar, so it is captured separately on both
      // sides - otherwise a filterSet-only edit would audit as a no-op.
      await auditManualChange(req, {
        verb: 'UPDATED', targetType: 'retired_filter', targetId: id, label: 'Retired filter', reason,
        before: { ...filter, filterSet: beforeDetails?.filterSet ?? null },
        after: { ...(u as object), filterSet: body.filterSet !== undefined ? (body.filterSet || null) : (beforeDetails?.filterSet ?? null) },
        ...(auditRowEdited ? { sideEffects: { retirementAuditRowEdited: true } } : {}),
      }, tx);
      return u;
    });
    // Since WAPT-10 (2026-12-16) Verify Chain checks an edited row against its record: never broken.
    return { ...(updated as object), chainBroken: false };
  });

  // The 2026-07-15 removal of these two DELETEs was correct for what they did:
  // they tried to destroy audit_trail rows and could only ever 500. The
  // 2026-08-27 replacements below are different operations -
  //   * retirements DELETE removes the AssetInstance and leaves every audit row
  //     (including FILTER_RETIRED) untouched;
  //   * replacements DELETE goes through the vetted audit hard-delete path,
  //     which disables the trigger for one transaction and writes a meta-audit
  //     row first.

  // --- Create a retirement record (manual / back-dated) ---
  // A retirement record is not a free-standing row - it is an EXISTING filter
  // moved to status Retired plus the FILTER_RETIRED audit row that carries its
  // remarks, performer and date (getRetirements() joins the two, and shows
  // nulls without the audit row). So "create" here means: retire a filter that
  // is currently live, recording a retirement that happened outside the app.
  //
  // Mirrors filter-operations.service.ts retire() exactly - same cycle
  // termination, same _preRetireParentId stash, same relationship teardown - so
  // Unretire can undo it and the filter leaves the hierarchy tree properly.
  // Diverging here would produce half-retired filters that still render in the
  // Block/AHU cascade.
  app.post('/filter-data/retirements', {
    // AHU ON/OFF (2026-12-01): retiring a filter of a running AHU is refused
    // (409 AHU_RUNNING) BEFORE requireDataEditReauth signs.
    // LOG-08 (2026-12-15): "Performed By" must be a real user, checked before the signature.
    preHandler: [app.requireRole('SUPER_ADMIN'), ahuGatePreHandler((req) => ahuIdsOfFilters([(req.body as { filterId?: string }).filterId])), performerPreHandler('performedBy'), requireDataEditReauth],
    schema: {
      tags: ['Super Admin'],
      summary: 'Retire an existing filter manually (back-dated record)',
      body: {
        type: 'object',
        required: ['_changeReason', 'filterId'],
        properties: {
          ...reasonSchemaProps,
          filterId: { type: 'string', format: 'uuid' },
          remarks: { type: 'string', maxLength: 1000 },
          retiredAt: { type: 'string' },
          performedBy: { type: 'string', maxLength: 100 },
        },
      },
    },
  }, async (req, reply) => {
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const filter = await prisma.assetInstance.findUnique({ where: { id: body.filterId } });
    if (!filter) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Filter not found.' });
    if (filter.status === 'Retired') {
      return reply.code(409).send({ error: 'ALREADY_RETIRED', message: `"${filter.name}" is already retired.` });
    }
    const retiredAt = body.retiredAt ? new Date(body.retiredAt) : new Date();
    if (Number.isNaN(retiredAt.getTime())) return reply.code(400).send({ error: 'INVALID', message: 'Retirement date is not a valid date.' });
    const performer = await checkPerformer(body.performedBy);
    if (!performer.ok) return reply.code(404).send({ error: 'NOT_FOUND', message: performer.message });

    const details = await prisma.filterDetails.findUnique({ where: { assetInstanceId: body.filterId }, select: { currentCycleId: true, currentLifecycleState: true } });
    const existingCustom = (filter.customAttributes as any) ?? {};

    await prisma.$transaction(async (tx) => {
      // AHU ON/OFF, repeated in the transaction (2026-12-02): the preHandler refused a
      // running AHU before the signature; an ON approval landing since is caught
      // here. First statement: filter_details rows, then the AHUs, then the audit
      // chain — the lock order of every cycle write.
      await lockFiltersAndAssertAhusOffTx(tx, [body.filterId]);
      if (details?.currentCycleId) {
        await tx.cleaningCycle.updateMany({
          where: { id: details.currentCycleId, status: 'IN_PROGRESS' },
          data: { status: 'TERMINATED', completedAt: retiredAt, terminatedAt: retiredAt, terminationReason: 'RETIRED' },
        });
      }
      await tx.assetInstance.update({
        where: { id: body.filterId },
        data: {
          status: 'Retired',
          isActive: false,
          parentId: null,
          customAttributes: { ...existingCustom, _preRetireParentId: filter.parentId },
        },
      });
      await tx.filterDetails.upsert({
        where: { assetInstanceId: body.filterId },
        update: { currentLifecycleState: 'RETIRED', currentCycleId: null },
        create: { assetInstanceId: body.filterId, currentLifecycleState: 'RETIRED', currentCycleId: null },
      });
      // The ended cycle's still-PENDING stage approvals can never be decided now:
      // closed here, by this write (stage-approvals/supersede.ts, 2026-12-02).
      await supersedeOrphanedApprovalsTx(tx, [body.filterId], buildContext(req));
      await tx.assetRelationship.deleteMany({
        where: { OR: [{ sourceAssetId: body.filterId }, { targetAssetId: body.filterId }] },
      });

      // The FILTER_RETIRED row IS the retirement record's remarks/performer/date
      // half. Written with the same action the workflow emits so the Retirement
      // List, the lifecycle report and the audit page all read it unchanged.
      await auditLog({
        userId: (req.user as any)?.username, // username, not uuid (compliance F3)
        userName: performer.username || (req.user as any)?.username,
        userRole: (req.user as any)?.role,
        action: 'FILTER_RETIRED',
        targetType: 'filter',
        targetId: body.filterId,
        afterValue: { remarks: body.remarks ?? null, filterName: filter.name, manualEntry: true },
        reason,
        timestamp: retiredAt,
        signatureMeaning: `Retirement of "${filter.name}" recorded manually via Filter Data Management`,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        sessionId: (req.user as any)?.sessionId,
      }, tx);
      // Second row: the MANUAL_RECORD_CREATED marker, so the manual origin of
      // this retirement is visible without decoding the FILTER_RETIRED payload.
      await auditManualChange(req, {
        verb: 'CREATED', targetType: 'retired_filter', targetId: body.filterId, label: 'Retirement record', reason,
        after: { filterName: filter.name, remarks: body.remarks ?? null, retiredAt, previousParentId: filter.parentId, previousLifecycleState: details?.currentLifecycleState ?? null },
      }, tx);
    });
    // FCR (2026-12-01; "Qty follows the AHU"): a filter that left an AHU drops out
    // of its open FCR tasks; reconcile after the commit (best-effort, never throws).
    await reconcileFcrForAhus([filter.parentId], fcrActor(req));
    return { success: true };
  });

  // --- Delete a retirement record (= the retired filter asset itself) ---
  // Refuses when the filter has operational history. Cascading here would let
  // one click erase cleaning cycles and filter events, which are the §11
  // evidence the retirement record exists to close out. The 409 names exactly
  // what is attached so the operator can go clear it deliberately.
  // DB-12 (2026-12-12): every kind of history counts (stage approvals, FCR items,
  // block change requests, replacement records too: history-links.ts), and the
  // refusal comes BEFORE the signature (D03-09).
  app.delete('/filter-data/retirements/:id', {
    preHandler: [
      app.requireRole('SUPER_ADMIN'),
      historyGatePreHandler((req) => assertRetiredFilterHasNoHistory((req.params as { id: string }).id)),
      requireDataEditReauth,
    ],
    schema: {
      tags: ['Super Admin'],
      summary: 'Delete a retired filter record (refused when it has history)',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: { type: 'object', required: ['_changeReason'], properties: { ...reasonSchemaProps }, additionalProperties: true },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const filter = await prisma.assetInstance.findFirst({ where: { id, status: 'Retired' } });
    if (!filter) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Retired filter not found' });
    // The history refusal ran before the signature (preHandler) and runs again below.

    // Everything that Postgres will CASCADE away with this row. Verified against
    // information_schema: the inbound FKs to asset_instances.id are
    // asset_identifiers, asset_relationships (x2), entity_assignments and
    // filter_details on CASCADE, plus asset_instances.parent_id and
    // equipment_groups.block_id on RESTRICT (the RESTRICT pair either surfaces
    // as a blocker above or as a 400 from the DB).
    //
    // Identifiers are a BLOCKER (an RFID tag is traceability evidence).
    // Relationships and entity assignments are not - a retired filter has had
    // its relationships torn down by retire() already, and an entity assignment
    // is a visibility grant, not §11 evidence. Blocking on those would make the
    // delete unusable. They are captured here instead, so nothing is destroyed
    // without a record of what it was.
    const [doomedRelationships, doomedAssignments] = await Promise.all([
      prisma.assetRelationship.findMany({
        where: { OR: [{ sourceAssetId: id }, { targetAssetId: id }] },
        select: { id: true, sourceAssetId: true, targetAssetId: true, relationshipType: true },
      }),
      prisma.entityAssignment.findMany({ where: { entityId: id } }),
    ]);

    try {
      await prisma.$transaction(async (tx) => {
        // DB-12: the check again, after locking the filter's row the way every
        // cycle write does first, so history written since the preHandler is seen.
        await tx.$queryRaw`SELECT asset_instance_id FROM filter_details WHERE asset_instance_id = ${id}::uuid FOR UPDATE`;
        await assertRetiredFilterHasNoHistory(id, tx);
        await tx.filterDetails.deleteMany({ where: { assetInstanceId: id } });
        await tx.assetInstance.delete({ where: { id } });
        // DB-08: the audit row LAST - a refused delete (a RESTRICT reference)
        // must not use up a chain position.
        await auditManualChange(req, {
          verb: 'DELETED', targetType: 'retired_filter', targetId: id, label: 'Retired filter', reason,
          before: filter,
          sideEffects: {
            // The FILTER_RETIRED audit row is NOT touched - it is the §11 record
            // that this filter was retired, and it outlives the asset row.
            filterRetiredAuditRowKept: true,
            cascadedRelationships: doomedRelationships,
            cascadedEntityAssignments: doomedAssignments,
          },
        }, tx);
      });
    } catch (e: any) {
      if (sendHistoryLinksError(reply, e)) return reply;
      return reply.code(400).send({ error: 'DELETE_FAILED', message: e instanceof AppError ? e.message : 'Could not delete retired filter.' });
    }
    // FCR (2026-12-01): the place left its AHU at retirement; reconcile that AHU
    // again (idempotent, best-effort) in case the retirement predates the hook.
    await reconcileFcrForAhus([((filter.customAttributes as any) ?? {})._preRetireParentId], fcrActor(req));
    return { success: true };
  });

  // â”€â”€â”€ Unretire a filter (restore to Active) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  app.post('/filter-data/retirements/:id/unretire', {
    // AHU ON/OFF (2026-12-01): restoring a filter INTO a running AHU (it also
    // removes the replacement filter fitted there) is refused (409 AHU_RUNNING)
    // BEFORE requireDataEditReauth signs.
    preHandler: [
      app.requireRole('SUPER_ADMIN'),
      ahuGatePreHandler(async (req) => {
        const t = await resolveUnretire((req.params as { id: string }).id, (req.body as { parentId?: string } | null)?.parentId);
        return t ? [t.restoreParentId, t.replacementParentId] : [];
      }),
      // DB-12 (operator 2026-12-12, "Refuse them"): Unretire deletes the replacement
      // filter, so it is refused while history points to that filter (its cycles,
      // filter events, RFID tag, stage approvals, ...). It used to delete them with it.
      historyGatePreHandler(async (req) => {
        const id = (req.params as { id: string }).id;
        const t = await resolveUnretire(id, (req.body as { parentId?: string } | null)?.parentId);
        if (t) await assertReplacementFilterHasNoHistory(id, t.replacementFilterId);
      }),
      requireDataEditReauth,
    ],
    schema: {
      tags: ['Super Admin'],
      summary: 'Unretire a filter - restore to Active status',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      // `_changeReason` was read (readChangeReason) but never declared, so the
      // schema neither documented it nor bounded it like its siblings (2026-12-01).
      body: {
        type: 'object',
        required: ['_changeReason'],
        properties: {
          ...reasonSchemaProps,
          parentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    // Everything below reads/resolves BEFORE the transaction opens, so a bad
    // input can't leave half the destruction applied.
    const resolved = await resolveUnretire(id, body.parentId);
    if (!resolved) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Retired filter not found' });
    const { filter, customAttrs, restoreParentId, replacementFilterId } = resolved;

    // 2026-09-25 (strict audit A-F4 root cause): the saved parent may have been
    // deactivated since the retirement. Restoring under it re-created the live
    // orphan the audit found (Pre-Filter-21 under a soft-deleted AHU): the row
    // vanished from every AHU-scoped read and the mirror NULLed filters.ahu_id.
    // Refuse, and ask for an active AHU explicitly.
    if (restoreParentId) {
      const parent = await prisma.assetInstance.findUnique({
        where: { id: restoreParentId },
        select: { name: true, isActive: true },
      });
      if (!parent || !parent.isActive) {
        return reply.code(409).send({
          error: 'PARENT_INACTIVE',
          message: `The AHU this filter was under ("${parent?.name ?? restoreParentId}") is deactivated. Pass the id of an active AHU as parentId to restore the filter under it.`,
        });
      }
    }

    // Clean up the saved pre-retirement data from customAttributes
    const cleanedCustom = { ...customAttrs };
    delete cleanedCustom._preRetireParentId;

    // The replacement filter (if any) is about to be deleted. DB-12 (2026-12-12):
    // only a replacement filter with NO history is (the preHandler refused one with
    // cycles, events, a tag, ...; checked again below), so nothing else goes with it.
    const replacementName = replacementFilterId
      ? (await prisma.assetInstance.findUnique({ where: { id: replacementFilterId }, select: { name: true } }))?.name ?? null
      : null;

    try {
      await prisma.$transaction(async (tx) => {
        // AHU ON/OFF, repeated in the transaction (2026-12-02): the preHandler refused a
        // running AHU before the signature; an ON approval landing since is caught
        // here. First statement: filter_details rows, then the AHUs, then the audit
        // chain — the lock order of every cycle write. The AHUs: the one the filter returns to and the one
        // whose replacement filter is removed.
        await lockFiltersAndAssertAhusOffTx(tx, [id, replacementFilterId], [restoreParentId, resolved.replacementParentId]);
        // DB-12: the history check again, under the filter_details locks (a cycle
        // write on the replacement filter takes the same lock first).
        await assertReplacementFilterHasNoHistory(id, replacementFilterId, tx);
        await tx.assetInstance.update({
          where: { id },
          data: {
            status: 'Active',
            isActive: true,
            parentId: restoreParentId,
            customAttributes: cleanedCustom,
          },
        });
        // currentLifecycleState moved to FilterDetails (Step 6).
        await tx.filterDetails.upsert({
          where: { assetInstanceId: id },
          update: { currentLifecycleState: null },
          create: { assetInstanceId: id, currentLifecycleState: null },
        });

        // Restore parent relationship
        if (restoreParentId) {
          await tx.assetRelationship.createMany({
            data: [
              { sourceAssetId: restoreParentId, targetAssetId: id, relationshipType: 'CONTAINS' },
              { sourceAssetId: id, targetAssetId: restoreParentId, relationshipType: 'CONTAINED_IN' },
            ],
            skipDuplicates: true,
          });
        }

        // If this filter was replaced, delete the replacement filter. It has no
        // history (checked above): only its relationships go with it (its
        // filter_details row and entity assignments by foreign-key cascade).
        if (replacementFilterId) {
          await tx.assetRelationship.deleteMany({
            where: { OR: [{ sourceAssetId: replacementFilterId }, { targetAssetId: replacementFilterId }] },
          });
          await tx.assetInstance.delete({ where: { id: replacementFilterId } });
        }
        // DB-08 (security audit 2026-12-10): the audit row LAST, after every write
        // that can fail - an audit row rolled back still uses up its chain position.
        await auditManualChange(req, {
          verb: 'UPDATED', targetType: 'retired_filter', targetId: id, label: 'Retired filter', reason,
          before: filter,
          after: { ...filter, status: 'Active', isActive: true, parentId: restoreParentId, customAttributes: cleanedCustom },
          sideEffects: {
            unretired: true,
            ...(replacementFilterId ? { replacementFilterDeleted: { replacementFilterId, name: replacementName } } : {}),
          },
        }, tx);
      });
    } catch (e) {
      if (sendHistoryLinksError(reply, e)) return reply;
      throw e;
    }

    // FCR (2026-12-01): the replacement filter left the AHU it was in; reconcile
    // that AHU and the one the filter returns to (best-effort, never throws).
    await reconcileFcrForAhus([resolved.replacementParentId, restoreParentId], fcrActor(req));
    return { success: true };
  });

  // â”€â”€â”€ Edit a replacement record â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  app.put('/filter-data/replacements/:id', {
    // LOG-08 (2026-12-15): a new performer must be a real user, checked before the signature.
    preHandler: [
      app.requireRole('SUPER_ADMIN'),
      performerPreHandler('performedBy', async (req) => shownPerformer(await prisma.auditTrail.findFirst({
        where: { id: (req.params as { id: string }).id, action: 'FILTER_REPLACED' }, select: { userName: true, userId: true },
      }))),
      refuseRedactedAuditRow((req) => prisma.auditTrail.findFirst({
        where: { id: (req.params as { id: string }).id, action: 'FILTER_REPLACED' }, select: { redactedAt: true },
      })),
      requireDataEditReauth,
    ],
    schema: {
      tags: ['Super Admin'],
      summary: 'Edit replacement record (an audit row, rewritten in place and checked against the record of the edit)',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: {
        type: 'object',
        required: ['_changeReason'],
        properties: {
          ...reasonSchemaProps,
          remarks: { type: 'string' },
          performedBy: { type: 'string' },
          replacedAt: { type: 'string' },
          oldFilterId: { type: 'string' },
          oldFilterName: { type: 'string' },
          newFilterId: { type: 'string' },
          newFilterName: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const record = await prisma.auditTrail.findFirst({ where: { id, action: 'FILTER_REPLACED' } });
    if (!record) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Replacement record not found' });

    const data: any = {};
    // LOG-08: the same check as the preHandler; the performer sent back unchanged
    // (a record keyed in before the rule may hold a free-text name) stays as it is.
    const performer = await checkPerformer(body.performedBy, shownPerformer(record));
    if (!performer.ok) return reply.code(404).send({ error: 'NOT_FOUND', message: performer.message });
    if (performer.username) data.userName = performer.username;
    if (body.replacedAt !== undefined) data.timestamp = new Date(body.replacedAt);

    // Update fields stored in afterValue JSON. A COPY: mutating
    // `record.afterValue` in place made the meta-audit row below record the
    // edited values as the "before" (2026-10-21) - and that row is the only
    // surviving record of the originals once this row is rewritten.
    const afterVal = { ...((record.afterValue as any) ?? {}) };
    let afterChanged = false;
    for (const key of ['remarks', 'oldFilterId', 'oldFilterName', 'newFilterId', 'newFilterName']) {
      if (body[key] !== undefined) { afterVal[key] = body[key]; afterChanged = true; }
    }
    if (afterChanged) data.afterValue = afterVal;

    // THIS EDITS AN audit_trail ROW IN PLACE.
    //
    // `timestamp`, `userName` and `afterValue` are all inside the hashed
    // canonical payload (hash-chain.ts), so the row's stored checksum stops
    // matching its contents the moment this runs. Before the 2026-08-27
    // retrofit that happened SILENTLY, with no record that anyone had touched
    // the row.
    //
    // We do not recompute: a row's checksum cannot be repaired without
    // recomputing every downstream row, which is exactly the rewrite the
    // tamper-evidence exists to prevent. The meta-audit row below - written in
    // the same transaction, chained - holds the values written and the values
    // replaced, and since WAPT-10 (2026-12-16, DECISIONS #87) Verify Chain and
    // the backup check undo the edit and verify the original against its own
    // checksum: a note, not a break.
    await prisma.$transaction(async (tx) => {
      // DB-08 (security audit 2026-12-10): the edit BEFORE the meta-audit row,
      // so a failed edit uses up no chain position; the chain lock before the
      // audit_trail row (F-24 order), then the row still as read (WAPT-10).
      await lockAuditChain(tx);
      await assertAuditRowUnchanged(tx, id, record);
      await tx.auditTrail.update({ where: { id }, data });
      await auditLog({
        userId: (req.user as any)?.username, // username, not uuid (compliance F3)
        userName: (req.user as any)?.username,
        userRole: (req.user as any)?.role,
        action: 'AUDIT_RECORD_UPDATED',
        targetType: 'audit_trail',
        targetId: id,
        beforeValue: { timestamp: record.timestamp, userName: record.userName, afterValue: record.afterValue, action: record.action },
        afterValue: { timestamp: data.timestamp ?? record.timestamp, userName: data.userName ?? record.userName, afterValue: afterChanged ? afterVal : record.afterValue },
        reason,
        signatureMeaning: `Replacement record ${id} edited in place; this record holds the values written and the values replaced`,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        sessionId: (req.user as any)?.sessionId,
      }, tx);
    });
    // Since WAPT-10 (2026-12-16) Verify Chain checks the row against the record above: not broken.
    return { success: true, chainBroken: false };
  });

  // --- Create a replacement record (manual / back-dated) ---
  // Writes a real FILTER_REPLACED audit row through auditLog(), so it is
  // chain-linked and checksummed correctly at insert - unlike the edit above,
  // this ADDS to the chain rather than invalidating it. `timestamp` carries the
  // date the replacement actually happened; `manualEntry` marks it as keyed in
  // after the fact rather than captured by the workflow.
  app.post('/filter-data/replacements', {
    // LOG-08 (2026-12-15): "Performed By" must be a real user, checked before the signature.
    preHandler: [app.requireRole('SUPER_ADMIN'), performerPreHandler('performedBy'), requireDataEditReauth],
    schema: {
      tags: ['Super Admin'],
      summary: 'Create a replacement record (manual / back-dated)',
      body: {
        type: 'object',
        required: ['_changeReason', 'oldFilterId', 'newFilterId'],
        properties: {
          ...reasonSchemaProps,
          oldFilterId: { type: 'string', format: 'uuid' },
          newFilterId: { type: 'string', format: 'uuid' },
          remarks: { type: 'string', maxLength: 1000 },
          replacedAt: { type: 'string' },
          performedBy: { type: 'string', maxLength: 100 },
        },
      },
    },
  }, async (req, reply) => {
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const [oldFilter, newFilter] = await Promise.all([
      prisma.assetInstance.findUnique({ where: { id: body.oldFilterId }, select: { id: true, name: true } }),
      prisma.assetInstance.findUnique({ where: { id: body.newFilterId }, select: { id: true, name: true } }),
    ]);
    if (!oldFilter) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'The replaced (old) filter was not found.' });
    if (!newFilter) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'The replacement (new) filter was not found.' });
    if (oldFilter.id === newFilter.id) return reply.code(400).send({ error: 'INVALID', message: 'A filter cannot replace itself.' });

    const replacedAt = body.replacedAt ? new Date(body.replacedAt) : new Date();
    if (Number.isNaN(replacedAt.getTime())) return reply.code(400).send({ error: 'INVALID', message: 'Replacement date is not a valid date.' });
    const performer = await checkPerformer(body.performedBy);
    if (!performer.ok) return reply.code(404).send({ error: 'NOT_FOUND', message: performer.message });

    // TWO rows, same as the retirement-create path. The FILTER_REPLACED row is
    // the record itself and carries the BACK-DATED timestamp; a manual entry
    // dated last March would otherwise sort to page 12 of a timestamp-desc audit
    // list and look like nothing happened. The MANUAL_RECORD_CREATED marker is
    // stamped now, so the act of keying it in is visible where the operator
    // expects to see it.
    await prisma.$transaction(async (tx) => {
    await auditLog({
      userId: (req.user as any)?.username, // username, not uuid (compliance F3)
      // getReplacements() renders `performedBy` from userName, so an operator
      // recording someone else's replacement can name them here (a real user
      // since 2026-12-15, LOG-08).
      userName: performer.username || (req.user as any)?.username,
      userRole: (req.user as any)?.role,
      action: 'FILTER_REPLACED',
      targetType: 'filter',
      // targetId IS oldFilterId - the read-side enrichment in audit/routes.ts
      // depends on that, so do not "improve" it to the new filter.
      targetId: oldFilter.id,
      afterValue: {
        oldFilterId: oldFilter.id, oldFilterName: oldFilter.name,
        newFilterId: newFilter.id, newFilterName: newFilter.name,
        remarks: body.remarks ?? null,
        manualEntry: true,
      },
      reason,
      timestamp: replacedAt,
      signatureMeaning: `Replacement of "${oldFilter.name}" with "${newFilter.name}" recorded manually via Filter Data Management`,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      sessionId: (req.user as any)?.sessionId,
    }, tx);
      await auditManualChange(req, {
        verb: 'CREATED', targetType: 'replacement_record', targetId: oldFilter.id, label: 'Replacement record', reason,
        after: {
          oldFilterId: oldFilter.id, oldFilterName: oldFilter.name,
          newFilterId: newFilter.id, newFilterName: newFilter.name,
          remarks: body.remarks ?? null, replacedAt,
        },
      }, tx);
    });
    return { success: true };
  });

  // --- Delete a replacement record (= physically delete its audit row) ---
  // Mirrors DELETE /api/audit/:id: meta-audit row first (keeping the whole row,
  // DB-04; since WAPT-10, 2026-12-16, Verify Chain and the backup check accept
  // the gap against that copy instead of reporting the chain broken),
  // then the immutability trigger disabled for the scope of one transaction
  // (ALTER TABLE takes an ACCESS EXCLUSIVE lock, so no other connection can
  // slip an unguarded delete through the window).
  app.delete('/filter-data/replacements/:id', {
    preHandler: [app.requireRole('SUPER_ADMIN'), requireDataEditReauth],
    schema: {
      tags: ['Super Admin'],
      summary: 'Delete a replacement record (permanently; its record keeps the row whole)',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: { type: 'object', required: ['_changeReason'], properties: { ...reasonSchemaProps }, additionalProperties: true },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const record = await prisma.auditTrail.findFirst({ where: { id, action: 'FILTER_REPLACED' } });
    if (!record) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Replacement record not found' });

    await prisma.$transaction(async (tx) => {
      // DB-04 (security audit 2026-12-10): the record keeps the WHOLE row, from
      // the row locked here (chain lock first, then the row, as /api/audit does).
      await lockAuditChain(tx);
      const locked = (await tx.$queryRaw<RawAuditRow[]>`
        SELECT * FROM audit_trail WHERE id = ${id}::uuid AND action = 'FILTER_REPLACED' FOR UPDATE
      `)[0];
      if (!locked) throw new AppError(404, 'NOT_FOUND', 'Replacement record not found');
      await auditLog({
        userId: (req.user as any)?.username, // username, not uuid (compliance F3)
        userName: (req.user as any)?.username,
        userRole: (req.user as any)?.role,
        action: 'AUDIT_RECORD_DELETED',
        targetType: 'audit_trail',
        targetId: id,
        beforeValue: deletedRowCopy(locked),
        reason,
        signatureMeaning: `Replacement record ${id} PERMANENTLY DELETED; this record keeps it whole`,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        sessionId: (req.user as any)?.sessionId,
      }, tx);
      const triggers = await tx.$queryRawUnsafe<Array<{ tgname: string }>>(
        `SELECT tgname FROM pg_trigger WHERE tgrelid = '"audit_trail"'::regclass AND tgname = 'audit_trail_no_delete'`,
      );
      for (const t of triggers) await tx.$executeRawUnsafe(`ALTER TABLE "audit_trail" DISABLE TRIGGER "${t.tgname}"`);
      await tx.auditTrail.delete({ where: { id } });
      for (const t of triggers) await tx.$executeRawUnsafe(`ALTER TABLE "audit_trail" ENABLE TRIGGER "${t.tgname}"`);
    });
    // A Super Admin's deletion with its whole-row record: accepted by Verify Chain since WAPT-10 (2026-12-16).
    return { success: true, chainBroken: false };
  });

  // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
  // COMPREHENSIVE DATA MANAGEMENT â€” ALL OPERATIONAL DATA
  // Generic list/edit/delete for every data table, no audit trail
  // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

  const dataPreHandler = [app.requireRole('SUPER_ADMIN')];
  // 2026-05-26 PA-REAUTH-3: separate preHandler list for mutations.
  // GETs keep the role-only gate; PUT/DELETE add the reauth step.
  const dataMutationPreHandler = [app.requireRole('SUPER_ADMIN'), requireDataEditReauth];
  // AHU ON/OFF (2026-12-01; lead decision Q3): a cleaning-cycle or filter-event
  // write on a filter of a running AHU (its current filter, or the one an edit
  // moves it to) is refused (409 AHU_RUNNING) BEFORE requireDataEditReauth
  // signs. A cycle's status drives the filter's live state. The console's pure
  // record corrections (retirement / replacement records, …) are not gated.
  // `historyGate` (DB-12): a delete's history refusal, after the AHU check and
  // before the signature.
  const filterRecordPreHandler = (model: 'cleaningCycle' | 'filterEvent', historyGate?: ReturnType<typeof historyGatePreHandler>) => [
    app.requireRole('SUPER_ADMIN'),
    ahuGatePreHandler(async (req) => {
      const id = (req.params as { id?: string } | undefined)?.id;
      const existing = !id ? null
        : model === 'cleaningCycle'
          ? await prisma.cleaningCycle.findUnique({ where: { id }, select: { filterId: true } })
          : await prisma.filterEvent.findUnique({ where: { id }, select: { filterId: true } });
      return ahuIdsOfFilters([existing?.filterId, (req.body as { filterId?: string } | null)?.filterId]);
    }),
    ...(historyGate ? [historyGate] : []),
    requireDataEditReauth,
  ];
  // 2026-08-27: mutations here ARE audited (MANUAL_RECORD_*), so the old
  // "(no audit trail)" suffix that was stamped onto ~20 summaries is gone.
  const dataSchema = (summary: string) => ({
    tags: ['Super Admin - Data Management'],
    summary,
  });
  /** Mutation schema: params + free-form body + the mandatory reason field. */
  const mutationBody = (extra: Record<string, unknown> = {}) => ({
    type: 'object' as const,
    required: ['_changeReason'],
    additionalProperties: true,
    properties: { ...reasonSchemaProps, ...extra },
  });
  const idParam = { type: 'object' as const, required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } };

  /**
   * Build a `where` from the shared list query (2026-08-27).
   *
   * The Filter Data Management tabs mirror the filters their user-facing page
   * offers, and a filter that is applied client-side on top of a server-paginated
   * list is a LIE — it would filter only the 50 rows that happened to come back,
   * so "no results" could mean "none on this page". These endpoints therefore do
   * the filtering themselves.
   *
   * `dateField` differs per model (createdAt / plannedDate / …), so it is passed
   * in rather than guessed. A bare yyyy-mm-dd covers the whole LOCAL day at both
   * ends (lib/date-range-guard.ts): an operator picking "to 5 Aug" means through
   * the end of the 5th, not 00:00 on it, and "from 5 Aug" from local midnight,
   * not UTC midnight (05:30 in India). `dateColumn` marks a `@db.Date` field
   * (plannedDate): each bound is then compared as the local day it falls on —
   * compared as an instant, the console's local midnight of 1 Feb (31 Jan 18:30
   * UTC in India) listed 31 Jan's visits.
   */
  const listWhere = (
    query: any,
    dateField: string,
    extra?: Record<string, unknown>,
    dateColumn = false,
  ): Record<string, unknown> | undefined => {
    const clauses: Record<string, unknown> = {};
    const from = typeof query?.from === 'string' && query.from ? query.from : null;
    const to = typeof query?.to === 'string' && query.to ? query.to : null;
    if (from || to) {
      const start = from ? parseRangeStart(from) : null;
      const end = to ? parseRangeEnd(to) : null;
      // An unparseable bound drops the date filter, as before.
      if ((!from || start) && (!to || end)) {
        const range: Record<string, Date> = {};
        if (start) range.gte = dateColumn ? toDateColumnDay(start) : start;
        if (end) range.lte = dateColumn ? toDateColumnDay(end) : end;
        clauses[dateField] = range;
      }
    }
    for (const [k, v] of Object.entries(extra ?? {})) {
      if (v !== undefined && v !== null && v !== '' && v !== 'ALL' && v !== 'all') clauses[k] = v;
    }
    return Object.keys(clauses).length > 0 ? clauses : undefined;
  };

  /** Querystring shared by the filterable data lists. */
  const listQuery = (extra: Record<string, unknown> = {}) => ({
    type: 'object' as const,
    properties: {
      page: { type: 'integer', minimum: 1, default: 1 },
      limit: { type: 'integer', minimum: 1, default: 25 }, // no page-size cap (operator decision 2026-09-04): callers get the size they ask for
      from: { type: 'string', description: 'Inclusive start of the date range.' },
      to: { type: 'string', description: 'Inclusive end of the date range (a bare date covers the whole day).' },
      ...extra,
    },
  });

  /**
   * Server-side search for a console list (2026-12-02, F-21). The console used
   * to filter only the rows of the page on screen, so a match on page 2 was
   * invisible and "no results" meant "not on this page". Declared per endpoint
   * (`searchQuery`), never on the shared `listQuery`: a box on a tab whose
   * endpoint ignores it would silently do nothing.
   *
   * `orClauses` returns the OR branches for a non-empty, trimmed term; the
   * result is ANDed onto `listWhere`'s range / status filter, never replacing it.
   */
  const searchQuery = { search: { type: 'string', description: 'Free-text search over this list\'s text columns (any case)' } };
  const withSearch = (
    base: Record<string, unknown> | undefined,
    search: unknown,
    orClauses: (term: string) => Record<string, unknown>[],
  ): Record<string, unknown> | undefined => {
    const term = typeof search === 'string' ? search.trim() : '';
    if (!term) return base;
    const match = { OR: orClauses(term) };
    return base ? { AND: [base, match] } : match;
  };
  const textContains = (field: string, term: string) => ({ [field]: { contains: term, mode: 'insensitive' } });
  /** Month labels the console's PM Entries tab shows (and searched in the browser). */
  const PM_MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Helper: paginated list for any Prisma model
  const paginatedList = async (model: any, query: any, orderBy: any = { createdAt: 'desc' }, include?: any, where?: any) => {
    const page = Number(query.page ?? 1);
    const limit = Number(query.limit ?? 25); // no page-size cap (operator decision 2026-09-04): callers get the size they ask for
    const findArgs: any = { orderBy, skip: (page - 1) * limit, take: limit };
    if (include) findArgs.include = include;
    if (where) findArgs.where = where;
    // "10,000+" like every other list over a table that grows (indexing review I-3, 2026-12-03): an exact
    // COUNT(*) over the whole audit trail took 2.6-2.7 s on every call at 7.4 M rows (6.2 M filter events:
    // 1.0-2.6 s). The count is ordered by the list's own date column (P-4, lib/capped-count.ts) - never the
    // uuid primary key.
    const [data, counted] = await Promise.all([
      model.findMany(findArgs),
      cappedCount((take) => model.count({ ...(where ? { where } : {}), orderBy, take })),
    ]);
    return {
      data,
      total: counted.total,
      totalCapped: counted.totalCapped,
      page,
      limit,
      totalPages: cappedTotalPages(counted, page, limit, data.length),
    };
  };

  // Helper: delete one row, reporting the truth. These handlers previously did
  // `.catch(() => null)` and then returned `{ success: true }` unconditionally,
  // so an FK violation, a trigger rejection or a missing row all rendered as a
  // successful deletion in the UI — the operator was told a record was gone
  // while it was still in the database. A genuinely-absent row is the one
  // tolerable case, and it is a 404 (P2025), not a success.
  //
  // 2026-08-27: also reads the row FIRST, as the 404 check, so a missing row
  // never reaches the delete. The audit write shares the delete's transaction:
  // if one fails neither happens, so there can be no unaudited deletion and no
  // audit row for a deletion that did not occur.
  //
  // DB-08 (security audit 2026-12-10): the audit row is written LAST. It used to
  // come first, and chain_position comes from a sequence: a delete refused
  // after it (a PM visit with an execution, a RESTRICT reference) rolled the
  // row back but kept its number used, and verify-chain reported "interior row
  // deletion detected" though nothing was deleted. Its `beforeValue` is the
  // row the delete itself returns - exactly what was removed.
  const REQUEST_MODELS_WITH_NOTIFICATIONS = new Set(['adminRequest', 'blockChangeRequest']);
  const deleteRecord = async (
    modelName: 'notification' | 'adminRequest' | 'blockChangeRequest' | 'pmScheduleEntry' | 'filterEvent',
    id: string,
    label: string,
    targetType: string,
    reason: string,
    req: FastifyRequest,
    reply: FastifyReply,
  ) => {
    const existing = await (prisma as any)[modelName].findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND', message: `${label} not found.` });
    try {
      await prisma.$transaction(async (tx) => {
        // A filter event's delete is AHU-gated (filterRecordPreHandler): the check
        // again, first, in the transaction (2026-12-02; lock order as above).
        if (modelName === 'filterEvent') await lockFiltersAndAssertAhusOffTx(tx, [existing.filterId]);
        // DB-12 (2026-12-12): a PM visit is refused while history points to it
        // (its route refused before the signature); again here, with the visit
        // locked as a PM execution start locks it.
        if (modelName === 'pmScheduleEntry') {
          await tx.$queryRaw`SELECT id FROM pm_schedule_entries WHERE id = ${id}::uuid FOR UPDATE`;
          await assertPmVisitHasNoHistory(id, tx);
        }
        // A request's notifications point at it through metadata.requestId (an
        // admin request's "submitted" notice; a block change's REQUESTED /
        // APPROVED / REJECTED). Deleting the request alone left them asking an
        // admin to act on a request that no longer exists (2026-10-22). They go
        // in this transaction, and the audit row names them, like the
        // cleaning-cycle delete's cascade.
        const linkedNotifications = REQUEST_MODELS_WITH_NOTIFICATIONS.has(modelName)
          ? await tx.notification.findMany({
              where: { metadata: { path: ['requestId'], equals: id } },
              select: { id: true, type: true, title: true, forRole: true, forUserId: true, createdAt: true },
            })
          : null;
        if (linkedNotifications?.length) {
          await tx.notification.deleteMany({ where: { id: { in: linkedNotifications.map((n) => n.id) } } });
        }
        const deleted = await (tx as any)[modelName].delete({ where: { id } });
        // The audit row LAST (DB-08, above).
        await auditManualChange(req, {
          verb: 'DELETED', targetType, targetId: id, label, reason, before: deleted,
          ...(linkedNotifications
            ? { sideEffects: { deletedNotifications: linkedNotifications, deletedNotificationCount: linkedNotifications.length } }
            : {}),
        }, tx);
      });
      return { success: true };
    } catch (e: any) {
      if (sendHistoryLinksError(reply, e)) return reply;
      rethrowAhuRunning(e);
      if (e?.code === 'P2025') {
        return reply.code(404).send({ error: 'NOT_FOUND', message: `${label} not found.` });
      }
      req.log.error({ err: e }, 'Filter Data Management delete failed');
      return reply.code(400).send({ error: 'DELETE_FAILED', message: e instanceof AppError ? e.message : `Could not delete ${label.toLowerCase()}.` });
    }
  };

  // â”€â”€â”€ Cleaning Cycles â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  app.get('/data/cleaning-cycles', {
    preHandler: dataPreHandler,
    schema: { ...dataSchema('List cleaning cycles'), querystring: listQuery({ status: { type: 'string' } }) },
  }, async (req) => {
    const q = req.query as any;
    return paginatedList(
      prisma.cleaningCycle,
      req.query,
      [{ startedAt: 'desc' }],
      undefined,
      listWhere(q, 'startedAt', { status: q.status }),
    );
  });

  app.put('/data/cleaning-cycles/:id', { preHandler: filterRecordPreHandler('cleaningCycle'), schema: { ...dataSchema('Edit cleaning cycle'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const existing = await prisma.cleaningCycle.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND' });
    const body = req.body as any;
    const data: any = {};
    const dateFields = ['startedAt', 'completedAt', 'terminatedAt', 'dryerStartedAt'];
    const stringFields = ['status', 'cycleCode', 'cleaningReasonKey', 'cleaningReasonLabel', 'cleaningJustification', 'terminationReason'];
    const numFields = ['sequenceNumber', 'profileVersion', 'dryerDurationMinutes'];
    const uuidFields = ['filterId', 'profileId', 'cleaningAreaId', 'equipmentGroupId'];
    for (const f of stringFields) { if (body[f] !== undefined) data[f] = body[f]; }
    for (const f of dateFields) { if (body[f] !== undefined) data[f] = body[f] ? new Date(body[f]) : null; }
    for (const f of numFields) { if (body[f] !== undefined) data[f] = body[f] !== null ? Number(body[f]) : null; }
    for (const f of uuidFields) { if (body[f] !== undefined) data[f] = body[f] || null; }
    const badC = invalidEnum('cleaningCycle', data); if (badC) return reply.code(400).send(badC);
    // M27 (2026-09-04): when an edit moves a cycle OUT of IN_PROGRESS and the
    // filter still points at it as its current cycle, clear that pointer the
    // way terminate() does - otherwise the filter stays 'mid-cycle' forever
    // (five deleted filters + one retired one were stranded exactly so). Only
    // this transition; other field edits keep the retrofit's 'no downstream
    // writes' contract. Recorded in the audit row's sideEffects.
    const leavesInProgress = existing.status === 'IN_PROGRESS' && data.status !== undefined && data.status !== 'IN_PROGRESS';
    // 2026-12-02: the audit row joins the transaction (it was written after the
    // commit, so a failed audit left an edited cycle with no record — §11.10(e)).
    const updated = await prisma.$transaction(async (tx) => {
      // AHU ON/OFF, repeated in the transaction (2026-12-02): the preHandler refused a
      // running AHU before the signature; an ON approval landing since is caught
      // here. First statement: filter_details rows, then the AHUs, then the audit
      // chain — the lock order of every cycle write.
      await lockFiltersAndAssertAhusOffTx(tx, [existing.filterId, data.filterId]);
      const u = await tx.cleaningCycle.update({ where: { id }, data });
      let clearedPointer: { assetInstanceId: string; currentLifecycleState: string | null } | null = null;
      if (leavesInProgress) {
        const fd = await tx.filterDetails.findFirst({ where: { currentCycleId: id }, select: { assetInstanceId: true, currentLifecycleState: true } });
        if (fd) {
          await tx.filterDetails.update({ where: { assetInstanceId: fd.assetInstanceId }, data: { currentCycleId: null, currentLifecycleState: null } });
          clearedPointer = fd;
        }
        // The cycle is over: its still-PENDING stage approvals can never be
        // decided now — closed here, by this write (supersede.ts, 2026-12-02).
        await supersedeOrphanedApprovalsTx(tx, [existing.filterId], buildContext(req));
      }
      await auditManualChange(req, { verb: 'UPDATED', targetType: 'cleaning_cycle', targetId: id, label: 'Cleaning cycle', reason, before: existing, after: u,
        ...(clearedPointer ? { sideEffects: { clearedFilterCurrentCycle: clearedPointer } } : {}) }, tx);
      return u;
    });
    return updated;
  });

  // Create a cleaning cycle (manual/back-dated record — no audit trail, mirrors
  // the silent edit above). Requires the real FKs a cycle can't exist without
  // (filter + profile) and fills the remaining NOT-NULL columns with sensible
  // derived defaults so a SUPER_ADMIN only has to supply what they care about.
  app.post('/data/cleaning-cycles', { preHandler: filterRecordPreHandler('cleaningCycle'), schema: { ...dataSchema('Create cleaning cycle'), body: mutationBody() } }, async (req, reply) => {
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const data: any = {};
    const stringFields = ['status', 'cycleCode', 'cleaningReasonKey', 'cleaningReasonLabel', 'cleaningJustification', 'terminationReason'];
    const dateFields = ['startedAt', 'completedAt', 'terminatedAt', 'dryerStartedAt'];
    const numFields = ['sequenceNumber', 'profileVersion', 'dryerDurationMinutes'];
    const uuidFields = ['filterId', 'profileId', 'cleaningAreaId', 'equipmentGroupId'];
    for (const f of stringFields) { if (body[f] !== undefined && body[f] !== '') data[f] = body[f]; }
    for (const f of dateFields) { if (body[f]) data[f] = new Date(body[f]); }
    for (const f of numFields) { if (body[f] !== undefined && body[f] !== '' && body[f] !== null) data[f] = Number(body[f]); }
    for (const f of uuidFields) { if (body[f]) data[f] = body[f]; }
    if (!data.filterId) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'A filter must be selected.' });
    if (!data.profileId) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'A cleaning profile must be selected.' });
    if (!data.cleaningReasonLabel) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'Cleaning reason is required.' });
    if (!data.cleaningReasonKey) data.cleaningReasonKey = String(data.cleaningReasonLabel).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'manual';
    if (data.profileVersion === undefined) {
      const prof = await prisma.filterCleaningProfile.findUnique({ where: { id: data.profileId }, select: { version: true } });
      data.profileVersion = prof?.version ?? 1;
    }
    if (data.sequenceNumber === undefined) {
      data.sequenceNumber = (await prisma.cleaningCycle.count({ where: { filterId: data.filterId } })) + 1;
    }
    if (!data.cycleCode) data.cycleCode = `MANUAL-${data.sequenceNumber}-${Date.now().toString(36).toUpperCase()}`;
    if (!data.startedAt) data.startedAt = new Date();
    data.manualEntry = true;
    const badC = invalidEnum('cleaningCycle', data); if (badC) return reply.code(400).send(badC);
    try {
      const created = await prisma.$transaction(async (tx) => {
        // AHU ON/OFF, repeated in the transaction (2026-12-02; lock order as above).
        await lockFiltersAndAssertAhusOffTx(tx, [data.filterId]);
        const c = await tx.cleaningCycle.create({ data });
        await auditManualChange(req, { verb: 'CREATED', targetType: 'cleaning_cycle', targetId: c.id, label: 'Cleaning cycle', reason, after: c }, tx);
        return c;
      });
      return created;
    } catch (e: any) {
      rethrowAhuRunning(e);
      const msg = String(e?.message ?? '');
      if (e?.code === 'P2002' || msg.includes('unique') || msg.includes('23505') || msg.includes('one_in_progress')) {
        return reply.code(409).send({ error: 'CONFLICT', message: 'Duplicate cycle code, or this filter already has an in-progress cycle. Set status to COMPLETED/TERMINATED or change the cycle code.' });
      }
      return reply.code(400).send({ error: 'CREATE_FAILED', message: e instanceof AppError ? e.message : 'Could not create cleaning cycle.' });
    }
  });

  // Not routed through `deleteRecord` — any FilterDetails pointing at the cycle
  // is cleared with it, and the audit row records that in `_sideEffects`.
  // DB-12 (operator 2026-12-12, "Refuse them"): refused while history points to
  // the cycle - its own filter events (steps) included, which this delete used to
  // remove with it - and its stage approvals. Before the signature, and again in
  // the transaction.
  app.delete('/data/cleaning-cycles/:id', {
    preHandler: filterRecordPreHandler('cleaningCycle', historyGatePreHandler((req) => assertCycleHasNoHistory((req.params as { id: string }).id))),
    schema: { ...dataSchema('Delete cleaning cycle (refused while history points to it)'), params: idParam, body: mutationBody() },
  }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const existing = await prisma.cleaningCycle.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND' });
    const affectedDetails = await prisma.filterDetails.findMany({ where: { currentCycleId: id }, select: { assetInstanceId: true, currentLifecycleState: true } });
    try {
      await prisma.$transaction(async (tx) => {
        // 2026-12-02: the filter_details rows, then the AHU, FIRST — before the
        // audit row below takes the audit-chain lock. This delete used to take the
        // chain lock and only then write filter_details, the reverse of every
        // cycle write (C §8.4). DB-08 (2026-12-10): the audit rows come after
        // every write that can fail, and record the cycle row the delete returned.
        await lockFiltersAndAssertAhusOffTx(tx, [existing.filterId, ...affectedDetails.map((d) => d.assetInstanceId)]);
        // DB-12: the history check again, under the filter_details lock every cycle
        // write takes first (an event or a stage approval written since is seen).
        // With no events and no stage approvals there is nothing else to remove or
        // to close (the 2026-12-02 supersede of its PENDING approvals has nothing to do).
        await assertCycleHasNoHistory(id, tx);
        // Clear currentCycleId/currentLifecycleState on FilterDetails (Step 6).
        await tx.filterDetails.updateMany({ where: { currentCycleId: id }, data: { currentCycleId: null, currentLifecycleState: null } });
        const deleted = await tx.cleaningCycle.delete({ where: { id } });
        await auditManualChange(req, {
          verb: 'DELETED', targetType: 'cleaning_cycle', targetId: id, label: 'Cleaning cycle', reason,
          before: deleted,
          sideEffects: {
            clearedFilterDetails: affectedDetails,
          },
        }, tx);
      });
    } catch (e: any) {
      if (sendHistoryLinksError(reply, e)) return reply;
      rethrowAhuRunning(e);
      req.log.error({ err: e }, 'Filter Data Management cycle delete failed');
      return reply.code(400).send({ error: 'DELETE_FAILED', message: e instanceof AppError ? e.message : 'Could not delete cleaning cycle.' });
    }
    return { success: true };
  });

  // â”€â”€â”€ Filter Events â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  app.get('/data/filter-events', {
    preHandler: dataPreHandler,
    schema: { ...dataSchema('List filter events'), querystring: listQuery({ eventType: { type: 'string' } }) },
  }, async (req) => {
    const q = req.query as any;
    return paginatedList(
      prisma.filterEvent,
      req.query,
      { performedAt: 'desc' },
      undefined,
      listWhere(q, 'performedAt', { eventType: q.eventType }),
    );
  });

  app.put('/data/filter-events/:id', { preHandler: filterRecordPreHandler('filterEvent'), schema: { ...dataSchema('Edit filter event'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const existing = await prisma.filterEvent.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND' });
    const data: any = {};
    // Audit 2026-09-24 (B-F8): `checksum` is an integrity marker, never client-settable (POST was fixed the same day).
    for (const f of ['eventType', 'fromState', 'toState', 'remarks']) {
      if (body[f] !== undefined) data[f] = body[f];
    }
    for (const f of ['filterId', 'cycleId', 'performedBy', 'cleaningAreaId', 'equipmentId', 'blockId']) {
      if (body[f] !== undefined) data[f] = body[f] || null;
    }
    if (body.performedAt !== undefined) data.performedAt = new Date(body.performedAt);
    // 2026-09-05: MERGE onto the stored attributes. The console's cycle dialog
    // sends only `{ instrumentReadings }`, and a straight replace dropped every
    // other key on the event - `action`, `dryerDurationMinutes`,
    // `cleaningReasonKey` - which the Cleaning Record columns read.
    if (body.attributes !== undefined && body.attributes !== null && typeof body.attributes === 'object') {
      data.attributes = { ...((existing.attributes as Record<string, unknown> | null) ?? {}), ...(body.attributes as Record<string, unknown>) };
    }
    const badE = invalidEnum('filterEvent', data); if (badE) return reply.code(400).send(badE);
    // Audit 2026-09-24 (B-F10): write + audit in one tx, like the deletes.
    const updated = await prisma.$transaction(async (tx) => {
      // AHU ON/OFF, repeated in the transaction (2026-12-02; lock order as above).
      await lockFiltersAndAssertAhusOffTx(tx, [existing.filterId, data.filterId]);
      const u = await tx.filterEvent.update({ where: { id }, data });
      await auditManualChange(req, { verb: 'UPDATED', targetType: 'filter_event', targetId: id, label: 'Filter event', reason, before: existing, after: u }, tx);
      return u;
    });
    return updated;
  });

  // Create a filter event (manual record — no audit trail). performedBy, the
  // SHA-256 checksum and the caller IP are stamped server-side; a cycleId, if
  // given, must belong to the same filter (DB trg_filter_event_consistency).
  app.post('/data/filter-events', { preHandler: filterRecordPreHandler('filterEvent'), schema: { ...dataSchema('Create filter event'), body: mutationBody() } }, async (req, reply) => {
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const data: any = {};
    for (const f of ['eventType', 'fromState', 'toState', 'remarks']) { if (body[f] !== undefined && body[f] !== '') data[f] = body[f]; }
    for (const f of ['filterId', 'cycleId', 'cleaningAreaId', 'equipmentId', 'blockId']) { if (body[f]) data[f] = body[f]; }
    if (body.attributes !== undefined) data.attributes = body.attributes;
    if (!data.filterId) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'A filter must be selected.' });
    if (!data.eventType) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'Event type is required.' });
    data.performedBy = body.performedBy || (req.user as any)?.sub;
    data.performedAt = body.performedAt ? new Date(body.performedAt) : new Date();
    data.ipAddress = req.ip || '0.0.0.0';
    // Audit 2026-09-24 (F16): the checksum is server-computed, never taken from the client.
    data.checksum = computeChecksum({ filterId: data.filterId, cycleId: data.cycleId ?? null, eventType: data.eventType, performedBy: data.performedBy, performedAt: data.performedAt.toISOString() });
    data.manualEntry = true;
    const badE = invalidEnum('filterEvent', data); if (badE) return reply.code(400).send(badE);
    try {
      const created = await prisma.$transaction(async (tx) => {
        // AHU ON/OFF, repeated in the transaction (2026-12-02; lock order as above).
        await lockFiltersAndAssertAhusOffTx(tx, [data.filterId]);
        const c = await tx.filterEvent.create({ data });
        await auditManualChange(req, { verb: 'CREATED', targetType: 'filter_event', targetId: c.id, label: 'Filter event', reason, after: c }, tx);
        return c;
      });
      return created;
    } catch (e: any) {
      rethrowAhuRunning(e);
      req.log.error({ err: e }, 'Filter Data Management event create failed');
      return reply.code(400).send({ error: 'CREATE_FAILED', message: e instanceof AppError ? e.message : 'Could not create filter event.' });
    }
  });

  app.delete('/data/filter-events/:id', { preHandler: filterRecordPreHandler('filterEvent'), schema: { ...dataSchema('Delete filter event'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    return deleteRecord('filterEvent', id, 'Filter event', 'filter_event', reason, req, reply);
  });

  // â”€â”€â”€ Audit Trail â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // List is allowed (read-only). PUT + DELETE were removed 2026-05-20
  // (delta-audit Â§C2 / May 16 Â§1.3) â€” they let SUPER_ADMIN rewrite or erase
  // any audit row with no reauth and no audit-of-the-audit, making the
  // hash-chain machinery decorative. Audit records are immutable by 21 CFR
  // Â§11.10(e); the DB-level audit_trail_no_delete trigger and
  // verifyAuditChain are the source of truth, and the data-mgmt UI must not
  // expose escape hatches. If a row must be redacted, do it via the
  // dedicated REDACT path (Wave 4 Â§C1 â€” preserves chain links, NULLs
  // payload, requires reauth + meta-audit).
  app.get('/data/audit-trail', { preHandler: dataPreHandler, schema: dataSchema('List audit trail entries') }, async (req) => {
    // `chainPosition` is a BIGSERIAL (BigInt), which JSON cannot carry: the raw
    // rows made every call a 500 (2026-10-21). sanitizeSnapshot turns it into
    // an exact decimal string - a JS number would round past 2^53.
    return sanitizeSnapshot(await paginatedList(prisma.auditTrail, req.query, { timestamp: 'desc' }));
  });

  // â”€â”€â”€ Notifications â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  app.get('/data/notifications', {
    preHandler: dataPreHandler,
    schema: { ...dataSchema('List notifications'), querystring: listQuery({ type: { type: 'string' }, ...searchQuery }) },
  }, async (req) => {
    const q = req.query as any;
    // Search: the fields the console's Notifications tab searched in the browser
    // (title, message, type, the user it is about), now over every page.
    return paginatedList(
      prisma.notification,
      req.query,
      { createdAt: 'desc' },
      undefined,
      withSearch(listWhere(q, 'createdAt', { type: q.type }), q.search, (term) => {
        const types = enumValuesContaining(Object.values(NotificationType), term);
        return [
          textContains('title', term),
          textContains('message', term),
          textContains('targetUserId', term),
          ...(types.length ? [{ type: { in: types } }] : []),
        ];
      }),
    );
  });

  app.put('/data/notifications/:id', { preHandler: dataMutationPreHandler, schema: { ...dataSchema('Edit notification'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    // Pre-fetch for the audit row's beforeValue. This handler had no read at
    // all before the retrofit, so an edit could not have recorded a "from".
    const existing = await prisma.notification.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND' });
    const body = req.body as any;
    const data: any = {};
    for (const f of ['type', 'title', 'message', 'forUserId', 'forRole', 'targetUserId', 'createdBy']) { if (body[f] !== undefined) data[f] = body[f]; }
    if (body.isRead !== undefined) data.isRead = body.isRead === true || body.isRead === 'true';
    if (body.readAt !== undefined) data.readAt = body.readAt ? new Date(body.readAt) : null;
    // 2026-09-05: the Notifications page SUPER_ADMIN edit may back-date a row.
    if (body.createdAt !== undefined && body.createdAt) {
      const d = new Date(body.createdAt);
      if (Number.isNaN(d.getTime())) return reply.code(400).send({ error: 'INVALID_VALUE', message: 'createdAt must be a valid date-time' });
      data.createdAt = d;
    }
    const badN = invalidEnum('notification', data); if (badN) return reply.code(400).send(badN);
    // 2026-12-02: the change and its audit row in ONE transaction (the row was
    // written after the commit, so a failed audit write left an unrecorded edit).
    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.notification.update({ where: { id }, data });
      await auditManualChange(req, { verb: 'UPDATED', targetType: 'notification', targetId: id, label: 'Notification', reason, before: existing, after: u }, tx);
      return u;
    });
    return updated;
  });

  // Create a notification (manual record — no audit trail).
  app.post('/data/notifications', { preHandler: dataMutationPreHandler, schema: { ...dataSchema('Create notification'), body: mutationBody() } }, async (req, reply) => {
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const data: any = {};
    for (const f of ['type', 'title', 'message', 'forUserId', 'forRole', 'targetUserId', 'createdBy']) { if (body[f] !== undefined && body[f] !== '') data[f] = body[f]; }
    if (body.isRead !== undefined) data.isRead = body.isRead === true || body.isRead === 'true';
    if (body.readAt) data.readAt = new Date(body.readAt);
    if (body.createdAt) data.createdAt = new Date(body.createdAt);
    if (!data.type) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'Type is required.' });
    if (!data.title) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'Title is required.' });
    if (!data.message) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'Message is required.' });
    if (!data.createdBy) data.createdBy = (req.user as any)?.sub;
    data.manualEntry = true;
    const badN = invalidEnum('notification', data); if (badN) return reply.code(400).send(badN);
    try {
      // 2026-12-02: the record and its audit row in ONE transaction (see PUT above).
      const created = await prisma.$transaction(async (tx) => {
        const c = await tx.notification.create({ data });
        await auditManualChange(req, { verb: 'CREATED', targetType: 'notification', targetId: c.id, label: 'Notification', reason, after: c }, tx);
        return c;
      });
      return created;
    } catch (e: any) {
      return reply.code(400).send({ error: 'CREATE_FAILED', message: e instanceof AppError ? e.message : 'Could not create notification.' });
    }
  });

  app.delete('/data/notifications/:id', { preHandler: dataMutationPreHandler, schema: { ...dataSchema('Delete notification'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    return deleteRecord('notification', id, 'Notification', 'notification', reason, req, reply);
  });

  // â”€â”€â”€ Admin Requests â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // ─── Deviations (Deviations page SUPER_ADMIN edit, 2026-09-05) ─────────
  // A deviation is the audit record of an overdue PM task. `acknowledgedBy` /
  // `completedBy` are user ids; the *Name columns are resolved from the user so
  // a picked user cannot be recorded under a different name.
  // DATE columns (scheduled_date / window_start / window_end) checked before the signature (2026-12-02).
  app.put('/data/deviations/:id', { preHandler: [app.requireRole('SUPER_ADMIN'), dateColumnPreHandler({ scheduledDate: 'refused', windowStart: 'clears', windowEnd: 'refused' }, { blankMessage: 'scheduledDate and windowEnd cannot be blank' }), requireDataEditReauth], schema: { ...dataSchema('Edit deviation'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const existing = await prisma.deviation.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND' });
    const body = req.body as any;
    const data: any = {};
    for (const f of ['status', 'closureKind', 'closureReason', 'ahuName']) { if (body[f] !== undefined) data[f] = body[f] || null; }
    if (body.status !== undefined && !body.status) return reply.code(400).send({ error: 'INVALID_VALUE', message: 'status is required' });
    for (const f of ['scheduledDate', 'windowStart', 'windowEnd', 'acknowledgedAt', 'completedAt', 'closedAt']) {
      if (body[f] === undefined) continue;
      if (!body[f]) { data[f] = null; continue; }
      const d = new Date(body[f]);
      if (Number.isNaN(d.getTime())) return reply.code(400).send({ error: 'INVALID_VALUE', message: `${f} must be a valid date-time` });
      data[f] = d;
    }
    if (data.scheduledDate === null || data.windowEnd === null) return reply.code(400).send({ error: 'INVALID_VALUE', message: 'scheduledDate and windowEnd cannot be blank' });
    for (const f of ['overdueDaysAtOpen', 'delayDays']) {
      if (body[f] === undefined) continue;
      if (body[f] === '' || body[f] === null) { if (f === 'delayDays') data[f] = null; continue; }
      const n = Number(body[f]); if (!Number.isFinite(n)) return reply.code(400).send({ error: 'INVALID_VALUE', message: `${f} must be a number` });
      data[f] = Math.trunc(n);
    }
    if (body.passwordVerified !== undefined) data.passwordVerified = body.passwordVerified === true || body.passwordVerified === 'true';
    for (const [idField, nameField] of [['acknowledgedBy', 'acknowledgedByName'], ['completedBy', 'completedByName']] as const) {
      if (body[idField] === undefined) continue;
      if (!body[idField]) { data[idField] = null; data[nameField] = null; continue; }
      const u = await prisma.user.findUnique({ where: { id: body[idField] }, select: { id: true, username: true, fullName: true } });
      if (!u) return reply.code(404).send({ error: 'NOT_FOUND', message: `User for ${idField} not found` });
      data[idField] = u.id; data[nameField] = u.fullName ?? u.username;
    }
    const badD = invalidEnum('deviation', data); if (badD) return reply.code(400).send(badD);
    // 2026-12-02: the change and its audit row in ONE transaction (the row was
    // written after the commit, so a failed audit write left an unrecorded edit).
    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.deviation.update({ where: { id }, data });
      await auditManualChange(req, { verb: 'UPDATED', targetType: 'deviation', targetId: id, label: `Deviation ${existing.deviationNumber}`, reason, before: existing, after: u }, tx);
      return u;
    });
    return updated;
  });

  // ─── Quality Notifications (QNN page SUPER_ADMIN edit, 2026-09-05) ──────
  app.put('/data/quality-notifications/:id', { preHandler: dataMutationPreHandler, schema: { ...dataSchema('Edit quality notification'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const existing = await prisma.qualityNotification.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND' });
    const body = req.body as any;
    const data: any = {};
    if (body.qnn !== undefined) {
      const q = String(body.qnn).trim();
      if (!q) return reply.code(400).send({ error: 'INVALID_VALUE', message: 'qnn cannot be blank' });
      const dupe = await prisma.qualityNotification.findFirst({ where: { qnn: q, id: { not: id } }, select: { id: true } });
      if (dupe) return reply.code(409).send({ error: 'CONFLICT', message: `QNN ${q} already exists on another record` });
      data.qnn = q;
    }
    if (body.action !== undefined) { if (!String(body.action).trim()) return reply.code(400).send({ error: 'INVALID_VALUE', message: 'action cannot be blank' }); data.action = String(body.action).trim(); }
    for (const f of ['ahuName', 'message']) { if (body[f] !== undefined) data[f] = body[f] || null; }
    if (body.createdAt !== undefined && body.createdAt) {
      const d = new Date(body.createdAt);
      if (Number.isNaN(d.getTime())) return reply.code(400).send({ error: 'INVALID_VALUE', message: 'createdAt must be a valid date-time' });
      data.createdAt = d;
    }
    if (body.performedBy !== undefined) {
      if (!body.performedBy) { data.performedBy = null; data.performedByName = null; }
      else {
        const u = await prisma.user.findUnique({ where: { id: body.performedBy }, select: { id: true, username: true, fullName: true } });
        if (!u) return reply.code(404).send({ error: 'NOT_FOUND', message: 'User not found' });
        data.performedBy = u.id; data.performedByName = u.fullName ?? u.username;
      }
    }
    // 2026-12-02: the change and its audit row in ONE transaction (the row was
    // written after the commit, so a failed audit write left an unrecorded edit).
    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.qualityNotification.update({ where: { id }, data });
      await auditManualChange(req, { verb: 'UPDATED', targetType: 'quality_notification', targetId: id, label: `Quality notification ${existing.qnn}`, reason, before: existing, after: u }, tx);
      return u;
    });
    return updated;
  });

  app.get('/data/admin-requests', { preHandler: dataPreHandler, schema: dataSchema('List admin requests') }, async (req) => {
    return paginatedList(prisma.adminRequest, req.query, { requestedAt: 'desc' });
  });

  app.put('/data/admin-requests/:id', { preHandler: dataMutationPreHandler, schema: { ...dataSchema('Edit admin request'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const existing = await prisma.adminRequest.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND' });
    const body = req.body as any;
    const data: any = {};
    for (const f of ['requestType', 'status', 'requesterName', 'requesterEmployeeId', 'requesterEmail', 'remarks', 'adminRemarks', 'processedBy']) {
      if (body[f] !== undefined) data[f] = body[f];
    }
    for (const f of ['requestedAt', 'processedAt']) {
      if (body[f] !== undefined) data[f] = body[f] ? new Date(body[f]) : null;
    }
    if (body.requestData !== undefined) data.requestData = body.requestData;
    const badA = invalidValue(data); if (badA) return reply.code(400).send(badA);
    // 2026-12-02: the change and its audit row in ONE transaction (the row was
    // written after the commit, so a failed audit write left an unrecorded edit).
    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.adminRequest.update({ where: { id }, data });
      await auditManualChange(req, { verb: 'UPDATED', targetType: 'admin_request', targetId: id, label: 'Admin request', reason, before: existing, after: u }, tx);
      return u;
    });
    return updated;
  });

  // Create an admin request (manual record — no audit trail).
  app.post('/data/admin-requests', { preHandler: dataMutationPreHandler, schema: { ...dataSchema('Create admin request'), body: mutationBody() } }, async (req, reply) => {
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const data: any = {};
    for (const f of ['requestType', 'status', 'requesterName', 'requesterEmployeeId', 'requesterEmail', 'remarks', 'adminRemarks', 'processedBy']) { if (body[f] !== undefined && body[f] !== '') data[f] = body[f]; }
    for (const f of ['requestedAt', 'processedAt']) { if (body[f]) data[f] = new Date(body[f]); }
    if (body.requestData !== undefined) data.requestData = body.requestData;
    if (!data.requestType) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'Request type is required.' });
    if (!data.requesterName) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'Requester name is required.' });
    data.manualEntry = true;
    const badA = invalidValue(data); if (badA) return reply.code(400).send(badA);
    try {
      // 2026-12-02: the record and its audit row in ONE transaction (was: audit after the commit).
      const created = await prisma.$transaction(async (tx) => {
        const c = await tx.adminRequest.create({ data });
        await auditManualChange(req, { verb: 'CREATED', targetType: 'admin_request', targetId: c.id, label: 'Admin request', reason, after: c }, tx);
        return c;
      });
      return created;
    } catch (e: any) {
      return reply.code(400).send({ error: 'CREATE_FAILED', message: e instanceof AppError ? e.message : 'Could not create admin request.' });
    }
  });

  app.delete('/data/admin-requests/:id', { preHandler: dataMutationPreHandler, schema: { ...dataSchema('Delete admin request'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    return deleteRecord('adminRequest', id, 'Admin request', 'admin_request', reason, req, reply);
  });

  // â”€â”€â”€ Block Change Requests â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  app.get('/data/block-change-requests', { preHandler: dataPreHandler, schema: dataSchema('List block change requests') }, async (req) => {
    return paginatedList(prisma.blockChangeRequest, req.query);
  });

  app.put('/data/block-change-requests/:id', { preHandler: dataMutationPreHandler, schema: { ...dataSchema('Edit block change request'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    // NB: `reason` below is the operator's justification for making this edit.
    // The record's OWN `reason` column is a separate field and is still edited
    // through `body.reason` — this is exactly why the justification travels as
    // `_changeReason`.
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const existing = await prisma.blockChangeRequest.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND' });
    const body = req.body as any;
    const data: any = {};
    for (const f of ['status', 'reason', 'filterName', 'fromBlockName', 'toBlockName', 'requestedByName', 'processedByName', 'processedComment']) {
      if (body[f] !== undefined) data[f] = body[f];
    }
    for (const f of ['filterId', 'fromBlockId', 'toBlockId', 'requestedBy', 'processedBy']) {
      if (body[f] !== undefined) data[f] = body[f] || null;
    }
    for (const f of ['processedAt', 'createdAt']) {
      if (body[f] !== undefined) data[f] = body[f] ? new Date(body[f]) : null;
    }
    const badB = invalidEnum('blockChangeRequest', data); if (badB) return reply.code(400).send(badB);
    // 2026-12-02: the change and its audit row in ONE transaction (the row was
    // written after the commit, so a failed audit write left an unrecorded edit).
    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.blockChangeRequest.update({ where: { id }, data });
      await auditManualChange(req, { verb: 'UPDATED', targetType: 'block_change_request', targetId: id, label: 'Block change request', reason, before: existing, after: u }, tx);
      return u;
    });
    return updated;
  });

  // Create a block-change request (manual record — no audit trail). Needs the
  // full filter + from/to block identity a request can't exist without; the
  // requester defaults to the acting SUPER_ADMIN when not supplied.
  app.post('/data/block-change-requests', { preHandler: dataMutationPreHandler, schema: { ...dataSchema('Create block change request'), body: mutationBody() } }, async (req, reply) => {
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const data: any = {};
    for (const f of ['status', 'reason', 'filterName', 'fromBlockName', 'toBlockName', 'requestedByName', 'processedByName', 'processedComment']) { if (body[f] !== undefined && body[f] !== '') data[f] = body[f]; }
    for (const f of ['filterId', 'fromBlockId', 'toBlockId', 'requestedBy', 'processedBy']) { if (body[f]) data[f] = body[f]; }
    for (const f of ['processedAt', 'createdAt']) { if (body[f]) data[f] = new Date(body[f]); }
    for (const f of ['filterId', 'filterName', 'fromBlockId', 'fromBlockName', 'toBlockId', 'toBlockName']) {
      if (!data[f]) return reply.code(400).send({ error: 'MISSING_FIELD', message: `${f} is required.` });
    }
    if (!data.requestedBy) data.requestedBy = (req.user as any)?.sub;
    if (!data.requestedByName) data.requestedByName = (req.user as any)?.username ?? 'Manual Entry';
    data.manualEntry = true;
    const badB = invalidEnum('blockChangeRequest', data); if (badB) return reply.code(400).send(badB);
    try {
      // 2026-12-02: the record and its audit row in ONE transaction (was: audit after the commit).
      const created = await prisma.$transaction(async (tx) => {
        const c = await tx.blockChangeRequest.create({ data });
        await auditManualChange(req, { verb: 'CREATED', targetType: 'block_change_request', targetId: c.id, label: 'Block change request', reason, after: c }, tx);
        return c;
      });
      return created;
    } catch (e: any) {
      return reply.code(400).send({ error: 'CREATE_FAILED', message: e instanceof AppError ? e.message : 'Could not create block change request.' });
    }
  });

  app.delete('/data/block-change-requests/:id', { preHandler: dataMutationPreHandler, schema: { ...dataSchema('Delete block change request'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    return deleteRecord('blockChangeRequest', id, 'Block change request', 'block_change_request', reason, req, reply);
  });

  // â”€â”€â”€ PM Schedule Entries â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Flat list of PM schedules (name-resolved via the owning entity) — powers
  // the create-PM-entry schedule picker so a new entry can be attached even
  // when no entries exist yet. Read-only; SUPER_ADMIN.
  app.get('/data/pm-schedules', { preHandler: dataPreHandler, schema: dataSchema('List PM schedules') }, async () => {
    const schedules = await prisma.pmSchedule.findMany({ orderBy: [{ year: 'desc' }, { updatedAt: 'desc' }] });
    const entityIds = [...new Set(schedules.map(s => s.entityId))];
    const entities = await prisma.assetInstance.findMany({ where: { id: { in: entityIds } }, select: { id: true, name: true } });
    const nameById = new Map(entities.map(e => [e.id, e.name]));
    return { data: schedules.map(s => ({ id: s.id, entityId: s.entityId, entityName: nameById.get(s.entityId) ?? null, year: s.year, version: s.version, status: s.status })) };
  });

  app.get('/data/pm-entries', {
    preHandler: dataPreHandler,
    schema: { ...dataSchema('List PM schedule entries'), querystring: listQuery({ approvalStatus: { type: 'string' }, ...searchQuery }) },
  }, async (req) => {
    const q = req.query as any;
    // Search: the fields the console's PM Entries tab searched in the browser
    // (its month label, approval status, submitter, approver, notes).
    const list = await paginatedList(
      prisma.pmScheduleEntry,
      req.query,
      { plannedDate: 'desc' },
      { schedule: true, executions: { orderBy: { createdAt: 'desc' }, take: 1 } },
      withSearch(listWhere(q, 'plannedDate', { approvalStatus: q.approvalStatus }, true), q.search, (term) => {
        const lower = term.toLowerCase();
        const months = PM_MONTH_LABELS.flatMap((label, i) => (label.toLowerCase().includes(lower) ? [i + 1] : []));
        const statuses = enumValuesContaining(Object.values(PmEntryApprovalStatus), term);
        return [
          textContains('submittedByName', term),
          textContains('approvedByName', term),
          textContains('notes', term),
          ...(months.length ? [{ month: { in: months } }] : []),
          ...(statuses.length ? [{ approvalStatus: { in: statuses } }] : []),
        ];
      }),
    );
    // The PM Schedule page's status fields (2026-12-27): neither was sent, so this tab called every past visit Overdue.
    const visits = await pmVisitStatuses(list.data.map((e: any) => ({ ...e, ahuId: e.schedule.entityId })));
    return {
      ...list,
      data: list.data.map(({ executions, ...e }: any) => ({
        ...e, execution: executions[0] ?? null, visitStatus: visits.get(e.id) ?? null,
      })),
    };
  });

  // DATE columns (planned_date / window_start / window_end, all NOT NULL) checked before the signature (2026-12-02).
  app.put('/data/pm-entries/:id', { preHandler: [app.requireRole('SUPER_ADMIN'), dateColumnPreHandler({ plannedDate: 'refused', windowStart: 'refused', windowEnd: 'refused' }), requireDataEditReauth], schema: { ...dataSchema('Edit PM schedule entry'), params: idParam, body: mutationBody() } }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const existing = await prisma.pmScheduleEntry.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND' });
    const data: any = {};
    for (const f of ['month', 'toleranceDays']) { if (body[f] !== undefined) data[f] = Number(body[f]); }
    for (const f of ['approvalStatus', 'approvalRemarks', 'submittedByName', 'approvedByName', 'notes']) { if (body[f] !== undefined) data[f] = body[f]; }
    for (const f of ['plannedDate', 'windowStart', 'windowEnd', 'approvedAt']) { if (body[f] !== undefined) data[f] = body[f] ? new Date(body[f]) : null; }
    // The month label follows a moved planned date, unless this edit changes the month itself.
    if (data.plannedDate instanceof Date && !Number.isNaN(data.plannedDate.getTime())
      && data.plannedDate.getTime() !== existing.plannedDate.getTime()
      && (data.month === undefined || data.month === existing.month || data.month === pmVisitMonth(existing.plannedDate))) {
      data.month = pmVisitMonth(data.plannedDate);
    }
    const badP = invalidEnum('pmScheduleEntry', data); if (badP) return reply.code(400).send(badP);
    // M50 (QA 2026-10-19): the visit-separation rule (two visits must never be
    // satisfiable by one cleaning — CLAUDE.md "PM schedules: many irregular
    // visits") is enforced on every normal PM write path; this console edit
    // skipped it. Same guard, same 409 PM_VISIT_OVERLAP.
    if (data.plannedDate !== undefined || data.toleranceDays !== undefined) {
      const plannedDate = (data.plannedDate ?? existing.plannedDate) as Date | null;
      if (plannedDate) {
        await assertSeparation(existing.scheduleId, {
          plannedDate, toleranceDays: (data.toleranceDays ?? existing.toleranceDays) as number, entryId: id,
        }, 'This visit');
      }
    }
    // 2026-12-02: the change and its audit row in ONE transaction (the row was
    // written after the commit, so a failed audit write left an unrecorded edit).
    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.pmScheduleEntry.update({ where: { id }, data });
      await auditManualChange(req, { verb: 'UPDATED', targetType: 'pm_schedule_entry', targetId: id, label: 'PM entry', reason, before: existing, after: u }, tx);
      return u;
    });
    // Same rule as the PM pages: the visit's deviation follows its new date or
    // window (syncDeviationWithVisit, 2026-10-24).
    if (['plannedDate', 'windowStart', 'windowEnd', 'toleranceDays'].some((f) => data[f] !== undefined)) {
      const ctx = buildContext(req);
      await syncDeviationWithVisit(updated, ctx, { movedBy: ctx.userId });
    }
    return updated;
  });

  // Create a PM schedule entry (manual record — no audit trail). Needs its
  // parent scheduleId (unlike edit); the coverage window defaults to the
  // planned date when not supplied. [scheduleId, month] is unique.
  // DATE columns checked before the signature (2026-12-02); a blank window takes the planned date.
  app.post('/data/pm-entries', { preHandler: [app.requireRole('SUPER_ADMIN'), dateColumnPreHandler({ plannedDate: 'refused', windowStart: 'absent', windowEnd: 'absent' }), requireDataEditReauth], schema: { ...dataSchema('Create PM schedule entry'), body: mutationBody() } }, async (req, reply) => {
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as any;
    const data: any = {};
    for (const f of ['month', 'toleranceDays']) { if (body[f] !== undefined && body[f] !== '' && body[f] !== null) data[f] = Number(body[f]); }
    for (const f of ['approvalStatus', 'approvalRemarks', 'submittedByName', 'approvedByName', 'notes']) { if (body[f] !== undefined && body[f] !== '') data[f] = body[f]; }
    for (const f of ['plannedDate', 'windowStart', 'windowEnd', 'approvedAt']) { if (body[f]) data[f] = new Date(body[f]); }
    if (body.scheduleId) data.scheduleId = body.scheduleId;
    if (!data.scheduleId) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'A PM schedule must be selected.' });
    if (data.month === undefined) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'Month (1–12) is required.' });
    if (!data.plannedDate) return reply.code(400).send({ error: 'MISSING_FIELD', message: 'Planned date is required.' });
    if (!data.windowStart) data.windowStart = data.plannedDate;
    if (!data.windowEnd) data.windowEnd = data.plannedDate;
    data.manualEntry = true;
    const badP = invalidEnum('pmScheduleEntry', data); if (badP) return reply.code(400).send(badP);
    // M50: same separation rule as every other PM write path (409 PM_VISIT_OVERLAP).
    await assertSeparation(data.scheduleId, { plannedDate: data.plannedDate, toleranceDays: data.toleranceDays ?? 0 }, 'This visit');
    try {
      // 2026-12-02: the record and its audit row in ONE transaction (was: audit after the commit).
      const created = await prisma.$transaction(async (tx) => {
        const c = await tx.pmScheduleEntry.create({ data });
        await auditManualChange(req, { verb: 'CREATED', targetType: 'pm_schedule_entry', targetId: c.id, label: 'PM entry', reason, after: c }, tx);
        return c;
      });
      return created;
    } catch (e: any) {
      const msg = String(e?.message ?? '');
      if (e?.code === 'P2002' || msg.includes('unique') || msg.includes('23505')) {
        return reply.code(409).send({ error: 'CONFLICT', message: 'A PM entry for this schedule and month already exists.' });
      }
      return reply.code(400).send({ error: 'CREATE_FAILED', message: e instanceof AppError ? e.message : 'Could not create PM entry.' });
    }
  });

  // DB-12 (operator 2026-12-12, "Refuse them"): refused while history points to
  // the visit (PM execution records, a deviation, cleaning cycles), before the
  // signature; deleteRecord checks again in its transaction.
  app.delete('/data/pm-entries/:id', {
    preHandler: [
      app.requireRole('SUPER_ADMIN'),
      historyGatePreHandler((req) => assertPmVisitHasNoHistory((req.params as { id: string }).id)),
      requireDataEditReauth,
    ],
    schema: { ...dataSchema('Delete PM schedule entry (refused while history points to it)'), params: idParam, body: mutationBody() },
  }, async (req, reply) => {
    const { id } = req.params as any;
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    return deleteRecord('pmScheduleEntry', id, 'PM entry', 'pm_schedule_entry', reason, req, reply);
  });
}
