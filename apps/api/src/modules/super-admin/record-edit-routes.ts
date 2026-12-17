/**
 * SUPER_ADMIN record edits launched from the USER-FACING pages (2026-09-05,
 * operator request): RFID Track Record and the Filters page. Registered inside
 * the super-admin plugin, so everything here is /api/super-admin/filter-data/*
 * and runs under the Filter Data Management console's rules - SUPER_ADMIN role,
 * SUPER_ADMIN_DATA_EDIT re-authentication, a mandatory `_changeReason`, and an
 * audit row per change (see manual-change.ts).
 *
 * Retirement / Replacement / Admin Request / Notification edits reuse the
 * console's existing PUT handlers in routes.ts; only these two records had no
 * write path at all.
 */
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { auditLog, lockAuditChain } from '../../lib/audit.js';
import { buildContext } from '../../lib/build-context.js';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { filterService } from '../assets/services/filter.service.js';
import { identifierService } from '../assets/services/identifier.service.js';
import { lockIdentifierScope } from '../assets/services/identifier-locks.js';
import { instanceService } from '../assets/services/instance.service.js';
import { requireDataEditReauth, reasonSchemaProps, readChangeReason, auditManualChange, sanitizeSnapshot, refuseRedactedAuditRow } from './manual-change.js';
import { assertAuditRowUnchanged } from '../../lib/audit-recorded-changes.js';
import { ahuGatePreHandler, ahuIdsForInstanceWrite, lockFiltersAndAssertAhusOffTx } from '../assets/ahu-gate-targets.js';
import { reconcileFcrForAhus } from '../fcr/fcr-cycle-hooks.js';
import { RFID_EVENT_ACTIONS, decideLiveTag, planRfidEventEdit, type RfidEventRow } from './rfid-event-edit.js';
import { canonicalRfidValue, sameRfidValue } from '../../lib/rfid-canonical.js';

const LIFECYCLE_STATES = ['INSTALLED', 'WASH_IN', 'WASH_OUT', 'DRY_IN', 'DRY_OUT', 'STORAGE_IN', 'STORAGE_OUT', 'IN_USE', 'CLEANING_CYCLE_COMPLETED'] as const;

const idParam = { type: 'object' as const, required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } };

export default async function recordEditRoutes(app: FastifyInstance) {
  const guarded = [app.requireRole('SUPER_ADMIN'), requireDataEditReauth];

  // ── RFID Track Record row ───────────────────────────────────────────────
  app.put('/filter-data/rfid-events/:id', {
    // Never a redacted row (WAPT-10): the edit would put back what the redaction removed.
    preHandler: [
      app.requireRole('SUPER_ADMIN'),
      refuseRedactedAuditRow((req) => prisma.auditTrail.findUnique({ where: { id: (req.params as { id: string }).id }, select: { redactedAt: true } })),
      requireDataEditReauth,
    ],
    schema: {
      tags: ['Super Admin'],
      summary: 'Edit one RFID Track Record row (an audit row, rewritten in place and checked against the record of the edit) and, when it is the tag\'s latest event, the live tag',
      params: idParam,
      body: {
        type: 'object',
        required: ['_changeReason'],
        properties: {
          ...reasonSchemaProps,
          timestamp: { type: 'string' },
          event: { type: 'string', enum: ['ASSIGN', 'REMOVE'] },
          rfidNumber: { type: 'string', minLength: 1, maxLength: 255 },
          filterId: { type: 'string', format: 'uuid' },
          userId: { type: 'string', format: 'uuid' },
          remarks: { type: 'string', maxLength: 2000 },
        },
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as { timestamp?: string; event?: 'ASSIGN' | 'REMOVE'; rfidNumber?: string; filterId?: string; userId?: string; remarks?: string };

    const row = await prisma.auditTrail.findFirst({ where: { id, action: { in: [...RFID_EVENT_ACTIONS] } } });
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND', message: 'RFID track record row not found' });

    let timestamp: Date | undefined;
    if (body.timestamp !== undefined) {
      timestamp = new Date(body.timestamp);
      if (Number.isNaN(timestamp.getTime())) return reply.code(400).send({ error: 'INVALID_VALUE', message: 'timestamp must be a valid date-time' });
    }
    let filterName: string | null | undefined;
    if (body.filterId !== undefined) {
      const f = await prisma.assetInstance.findUnique({ where: { id: body.filterId }, select: { id: true, name: true } });
      if (!f) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Filter not found' });
      filterName = f.name;
    }
    let userId: string | undefined; let userName: string | undefined;
    if (body.userId !== undefined) {
      const u = await prisma.user.findUnique({ where: { id: body.userId }, select: { id: true, username: true } });
      if (!u) return reply.code(404).send({ error: 'NOT_FOUND', message: 'User not found' });
      userId = u.id; userName = u.username;
    }

    const plan = planRfidEventEdit(row as unknown as RfidEventRow, {
      timestamp, event: body.event, rfidNumber: body.rfidNumber, filterId: body.filterId, filterName,
      userId, userName, remarks: body.remarks,
    });

    // "Latest event for this tag number" = no other Assigned/Removed row mentions
    // it, on either side. Only that row describes the tag's present state, so
    // only that row may touch asset_identifiers.
    const latestFor = async (db: Prisma.TransactionClient, value: string) => {
      if (!value) return false;
      const later = await db.auditTrail.count({
        where: {
          id: { not: row.id },
          action: { in: [...RFID_EVENT_ACTIONS] },
          timestamp: { gt: plan.data.timestamp },
          OR: [
            { afterValue: { path: ['identifierValue'], equals: value } },
            { beforeValue: { path: ['identifierValue'], equals: value } },
          ],
        },
      });
      return later === 0;
    };
    const otherNumber = plan.oldValue && plan.oldValue !== plan.newValue ? plan.oldValue : null;

    // D-DB-2 (2026-10-22): the live-tag correction is a write to
    // asset_identifiers like any assign, so it follows the same locking rule
    // (lockIdentifierScope). Its reads used to run before the transaction with
    // no lock, so a tag moved onto a filter while an operator tagged that filter
    // left it with two tags. The filters it can touch are the target and the
    // current holders of either number; those holders are read here only to
    // know what to lock - every decision is re-read under the locks.
    const [heldNew, heldOld] = await Promise.all([
      prisma.assetIdentifier.findUnique({ where: { identifierValue: plan.newValue }, select: { assetId: true } }),
      otherNumber ? prisma.assetIdentifier.findUnique({ where: { identifierValue: otherNumber }, select: { assetId: true } }) : Promise.resolve(null),
    ]);
    const lockedAssets = [plan.newAssetId, heldNew?.assetId, heldOld?.assetId].filter((v): v is string => !!v);

    const u = req.user as any;
    const live = await prisma.$transaction(async (tx) => {
      await lockIdentifierScope(tx, { assetIds: lockedAssets, tagValues: [plan.newValue, plan.oldValue] });

      const latestForNew = await latestFor(tx, plan.newValue);
      const latestForOld = otherNumber ? await latestFor(tx, otherNumber) : latestForNew;
      const existingByNew = await tx.assetIdentifier.findUnique({ where: { identifierValue: plan.newValue }, select: { id: true, assetId: true } });
      const existingByOld = otherNumber
        ? await tx.assetIdentifier.findUnique({ where: { identifierValue: otherNumber }, select: { id: true, assetId: true } })
        : existingByNew;
      // A number bound to a filter outside the lock set between the read above
      // and the lock: refuse rather than write past an unlocked filter.
      for (const held of [existingByNew, existingByOld]) {
        if (held && !lockedAssets.includes(held.assetId)) {
          throw new ConflictError('The tag was assigned elsewhere while this edit was being saved - reload and try again.', 'CONCURRENT_CHANGE');
        }
      }
      const targetOtherTag = plan.newAssetId
        ? await tx.assetIdentifier.findFirst({
            where: { assetId: plan.newAssetId, identifierValue: { notIn: [plan.newValue, plan.oldValue].filter(Boolean) } },
            select: { id: true, identifierValue: true },
          })
        : null;
      const targetFilterName = plan.newAssetId
        ? (await tx.assetInstance.findUnique({ where: { id: plan.newAssetId }, select: { name: true } }))?.name ?? null
        : null;

      // Decide BEFORE writing anything, so a conflict leaves the row untouched.
      const live = decideLiveTag(plan, { latestForNew, latestForOld, existingByNew, existingByOld, targetOtherTag, targetFilterName });

      // Live tag correction. Written directly (no ASSET_IDENTIFIER_* row): the
      // edited row IS the record of this assignment; a fresh Assigned/Removed
      // row would show up as a second, phantom event on the very page being
      // corrected. The meta-audit row below carries `_liveTag` for the trail.
      if (live.kind === 'update') {
        await tx.assetIdentifier.update({ where: { id: live.identifierId }, data: { identifierValue: live.identifierValue, assetId: live.assetId, updatedBy: u?.sub } });
      } else if (live.kind === 'create') {
        await tx.assetIdentifier.create({ data: { assetId: live.assetId, identifierType: 'RFID', identifierValue: live.identifierValue, isPrimary: true, createdBy: u?.sub } });
      } else if (live.kind === 'delete') {
        await tx.assetIdentifier.deleteMany({ where: { id: { in: live.identifierIds } } });
      }

      // DB-08 (security audit 2026-12-10): the audit_trail row is edited and the
      // meta-audit row written LAST, after the tag writes above, which can still
      // be refused (a unique tag number): an audit row rolled back keeps its
      // chain position used, and verify-chain then reports a deletion that never
      // happened. The audit-chain lock before the audit_trail row (F-24 order).
      // The meta-audit row preserves the original values and says, in the chain
      // itself, that this row was rewritten - the chain break is then
      // explained, not hidden.
      await lockAuditChain(tx);
      await assertAuditRowUnchanged(tx, id, row);
      await tx.auditTrail.update({ where: { id }, data: plan.data as any });
      await auditLog({
        userId: u?.username, userName: u?.username, userRole: u?.role, // username, not uuid (compliance F3)
        action: 'AUDIT_RECORD_UPDATED',
        targetType: 'audit_trail',
        targetId: id,
        beforeValue: sanitizeSnapshot({ action: row.action, timestamp: row.timestamp, userId: row.userId, userName: row.userName, reason: row.reason, beforeValue: row.beforeValue, afterValue: row.afterValue }),
        afterValue: sanitizeSnapshot({ ...plan.data, _liveTag: live.kind, _liveTagNote: live.note }),
        reason,
        signatureMeaning: `RFID track record ${id} edited in place from the RFID Track Record page; this record holds the values written and the values replaced`,
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: u?.sessionId,
      }, tx);
      return live;
    });

    // Since WAPT-10 (2026-12-16) Verify Chain checks the row against the record above: not broken.
    return { success: true, chainBroken: false, liveTag: live.kind, liveTagNote: live.note };
  });

  // ── Filters page: every column ──────────────────────────────────────────
  app.put('/filter-data/filters/:id', {
    // AHU ON/OFF (2026-12-01): a filter of a running AHU, or a move INTO one, is
    // refused (409 AHU_RUNNING) BEFORE requireDataEditReauth signs.
    preHandler: [
      app.requireRole('SUPER_ADMIN'),
      ahuGatePreHandler((req) => ahuIdsForInstanceWrite((req.params as { id: string }).id, { moveToAhuId: (req.body as { ahuId?: string } | null)?.ahuId })),
      requireDataEditReauth,
    ],
    schema: {
      tags: ['Super Admin'],
      summary: 'Edit any field of a filter from the Filters page (name, Area/AHU, field values, set, last cleaning date, status, RFID)',
      params: idParam,
      body: {
        type: 'object',
        required: ['_changeReason'],
        properties: {
          ...reasonSchemaProps,
          name: { type: 'string', minLength: 1, maxLength: 255 },
          ahuId: { type: 'string', format: 'uuid' },
          ahuType: { type: 'string' },
          filterType: { type: 'string' },
          micronSize: { type: 'string' },
          filterSize: { type: 'string' },
          lastCleaningDate: { type: 'string' },
          filterSet: { type: 'string', enum: ['A', 'B', ''] },
          lifecycleState: { type: 'string', enum: [...LIFECYCLE_STATES] },
          cleaningReasonKey: { type: 'string' },
          cleaningJustification: { type: 'string' },
          /** '' removes the tag; a value assigns it (replacing any current tag). */
          rfidNumber: { type: 'string', maxLength: 255 },
        },
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as Record<string, any>;
    const ctx = buildContext(req);

    const snapshot = async () => {
      const [typed, inst, details, tags] = await Promise.all([
        prisma.filter.findUnique({ where: { id }, select: { name: true, ahuId: true, status: true, attributes: true, isActive: true } }),
        prisma.assetInstance.findUnique({ where: { id }, select: { parentId: true, status: true, name: true } }),
        prisma.filterDetails.findUnique({ where: { assetInstanceId: id }, select: { filterSet: true, currentLifecycleState: true } }),
        prisma.assetIdentifier.findMany({ where: { assetId: id, identifierType: 'RFID' }, select: { id: true, identifierValue: true } }),
      ]);
      if (!typed || !inst) return null;
      return {
        name: typed.name, ahuId: typed.ahuId, parentId: inst.parentId, status: typed.status, attributes: typed.attributes,
        filterSet: details?.filterSet ?? null, currentLifecycleState: details?.currentLifecycleState ?? null,
        rfid: tags.map(t => t.identifierValue),
      };
    };
    const before = await snapshot();
    if (!before) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Filter not found' });

    // Validate everything that CAN be validated up front, so the later
    // sequential writes (each service owns its own transaction) fail before
    // anything is changed rather than half-way through.
    //
    // 2026-10-21: that included the name / field values only in a comment - the
    // field service's own checks (name required, unique among active filters,
    // configured option lists) ran in step 2, AFTER step 1 had committed the
    // lifecycle move, its stage event and its audit row. Same checks, here.
    const fieldInput: Record<string, unknown> = {};
    for (const k of ['name', 'ahuType', 'filterType', 'micronSize', 'filterSize', 'lastCleaningDate']) {
      if (body[k] !== undefined) fieldInput[k] = body[k];
    }
    if (body.filterSet === 'A' || body.filterSet === 'B') fieldInput.filterSet = body.filterSet;
    if (Object.keys(fieldInput).length > 0) await filterService.validateUpdate(id, fieldInput as any);
    if (body.ahuId !== undefined && body.ahuId !== before.ahuId) {
      const ahu = await prisma.ahu.findFirst({ where: { id: body.ahuId, isActive: true }, select: { id: true } });
      if (!ahu) throw new ValidationError('Target AHU not found or inactive');
    }
    // A-11 (2026-10-21): canonical form, as stored - so the duplicate check and
    // the "already on this filter" comparison below see the same value a scan
    // would, and a lower-case retype of the current tag is not a remove/re-assign.
    const rfidNext: string | undefined = body.rfidNumber !== undefined ? canonicalRfidValue(String(body.rfidNumber)) : undefined;
    if (rfidNext) {
      const holder = await prisma.assetIdentifier.findUnique({ where: { identifierValue: rfidNext }, select: { assetId: true } });
      if (holder && holder.assetId !== id) throw new ConflictError(`Tag ${rfidNext} is live on another filter - remove it there first.`, 'DUPLICATE_IDENTIFIER_VALUE');
    }

    const applied: string[] = [];

    // 1. Lifecycle state - through the same service as the Filters page's own
    //    "Update Status" so the cleaning-profile sequence rule, cycle start /
    //    force-complete and the FILTER_LIFECYCLE audit all behave identically.
    if (body.lifecycleState !== undefined && body.lifecycleState !== before.currentLifecycleState) {
      await instanceService.changeLifecycleState(id, body.lifecycleState, ctx, reason, {
        cleaningReasonKey: body.cleaningReasonKey ?? null,
        cleaningJustification: body.cleaningJustification ?? null,
      });
      applied.push('lifecycleState');
    }

    // 2. Name / field values / set - the typed filter service (validates the
    //    configured option lists, keeps the asset_instances mirror in step).
    if (Object.keys(fieldInput).length > 0) {
      // The validated `_changeReason` rides along so the ASSET_UPDATED row carries
      // the Super Admin's reason in its reason column (2026-12-01).
      await filterService.update(id, fieldInput as any, ctx, { allowInactive: true, reason });
      applied.push(...Object.keys(fieldInput));
    }
    if (body.filterSet === '' && before.filterSet !== null) {
      // AHU ON/OFF, repeated in the write's own transaction (2026-12-02): the
      // preHandler checked before the signature only.
      await prisma.$transaction(async (tx) => {
        await lockFiltersAndAssertAhusOffTx(tx, [id]);
        await tx.filterDetails.update({ where: { assetInstanceId: id }, data: { filterSet: null } });
      });
      applied.push('filterSet');
    }

    // 3. AHU move. `filters.ahu_id` is the source of truth; the reverse-mirror
    //    trigger copies it to asset_instances.parent_id. The CONTAINS /
    //    CONTAINED_IN relationship pair is what the tree and the retire path
    //    use, so it is swapped in the same transaction.
    if (body.ahuId !== undefined && body.ahuId !== before.ahuId) {
      await prisma.$transaction(async (tx) => {
        // AHU ON/OFF, repeated in the transaction (2026-12-02): the AHU it leaves
        // and the AHU it moves into, under locks, before the move is written.
        await lockFiltersAndAssertAhusOffTx(tx, [id], [body.ahuId]);
        await tx.filter.update({ where: { id }, data: { ahuId: body.ahuId, updatedBy: ctx.userId } });
        await tx.assetRelationship.deleteMany({
          where: { OR: [
            { sourceAssetId: id, relationshipType: 'CONTAINED_IN' },
            { targetAssetId: id, relationshipType: 'CONTAINS' },
          ] },
        });
        await tx.assetRelationship.createMany({
          data: [
            { sourceAssetId: body.ahuId, targetAssetId: id, relationshipType: 'CONTAINS', createdBy: ctx.userId },
            { sourceAssetId: id, targetAssetId: body.ahuId, relationshipType: 'CONTAINED_IN', createdBy: ctx.userId },
          ],
          skipDuplicates: true,
        });
      });
      applied.push('ahuId');
    }

    // 4. RFID - through identifierService so the Assigned / Removed audit rows
    //    are written and the RFID Track Record shows the change.
    if (rfidNext !== undefined) {
      const current = await prisma.assetIdentifier.findMany({ where: { assetId: id, identifierType: 'RFID' } });
      const already = current.some(t => sameRfidValue(t.identifierValue, rfidNext));
      if (rfidNext === '' || !already) {
        for (const t of current) await identifierService.delete(t.id, ctx, reason);
        if (rfidNext !== '') {
          await identifierService.create({ assetId: id, identifierType: 'RFID', identifierValue: rfidNext, isPrimary: true }, ctx, { reason });
        }
        applied.push('rfid');
      }
    }

    const after = await snapshot();
    if (!after) throw new NotFoundError('Filter disappeared during edit');
    await auditManualChange(req, {
      verb: 'UPDATED', targetType: 'filter', targetId: id, label: `Filter "${after.name}"`, reason,
      before, after, sideEffects: { applied },
    });
    // FCR (2026-12-01; "Qty follows the AHU"): a filter moved out of an AHU drops
    // out of its open FCR tasks; reconcile both AHUs (best-effort, never throws).
    if (applied.includes('ahuId')) {
      await reconcileFcrForAhus([before.ahuId, after.ahuId], { userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId });
    }
    return { success: true, applied, data: after };
  });

  // ── Stage Approval record (Stage Approvals page, 2026-09-05) ────────────
  // Edits the approval ROW only — who requested it and when, who decided it,
  // when, with what remarks, its status and approver role. It deliberately
  // runs NONE of approve()/reject()'s side effects (no APPROVAL_GRANTED event,
  // no deviation, no lifecycle move, no notification): this is a record
  // correction, not a decision, and a forged decision event would claim a
  // signature nobody gave. The audit row carries before/after and the reason.
  //
  // Note that `status` still drives the live gate: the leave-gate in
  // stage-interlock.ts reads the LATEST approval's status, so flipping a
  // PENDING row to APPROVED releases a parked filter. That is the point of
  // letting a SUPER_ADMIN edit it — and why it is re-auth gated and audited.
  //
  // The stage DETAILS shown on that page (wash / dry times, readings, reason)
  // live on the cycle and its filter_events and are edited through the
  // console's existing `PUT /data/cleaning-cycles/:id` + `PUT /data/filter-events/:id`.
  app.put('/filter-data/stage-approvals/:id', {
    preHandler: guarded,
    schema: {
      tags: ['Super Admin'],
      summary: 'Edit one cleaning-stage approval record (no decision side effects)',
      params: idParam,
      body: {
        type: 'object',
        required: ['_changeReason'],
        properties: {
          ...reasonSchemaProps,
          status: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED'] },
          approverRole: { type: 'string', minLength: 1, maxLength: 50 },
          requestedBy: { type: 'string', format: 'uuid' },
          requestedAt: { type: 'string' },
          // Blank clears the decision (decidedBy, decidedByName, decidedAt).
          decidedBy: { type: 'string' },
          decidedAt: { type: 'string' },
          decisionRemarks: { type: 'string', maxLength: 4000 },
        },
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const reason = readChangeReason(req, reply);
    if (!reason) return;
    const body = req.body as {
      status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUPERSEDED'; approverRole?: string;
      requestedBy?: string; requestedAt?: string; decidedBy?: string; decidedAt?: string; decisionRemarks?: string;
    };

    const existing = await prisma.cleaningStageApproval.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Stage approval not found' });

    const data: Record<string, unknown> = {};
    if (body.status !== undefined) data.status = body.status;
    if (body.approverRole !== undefined) {
      const roleName = body.approverRole.trim();
      const role = await prisma.role.findFirst({ where: { name: roleName }, select: { name: true } });
      if (!role) return reply.code(404).send({ error: 'NOT_FOUND', message: `Role "${roleName}" not found` });
      data.approverRole = role.name;
    }
    for (const f of ['requestedAt', 'decidedAt'] as const) {
      if (body[f] === undefined) continue;
      if (!body[f]) {
        if (f === 'requestedAt') return reply.code(400).send({ error: 'INVALID_VALUE', message: 'requestedAt cannot be blank' });
        data[f] = null;
        continue;
      }
      const d = new Date(body[f] as string);
      if (Number.isNaN(d.getTime())) return reply.code(400).send({ error: 'INVALID_VALUE', message: `${f} must be a valid date-time` });
      data[f] = d;
    }
    if (body.requestedBy !== undefined) {
      const u = await prisma.user.findUnique({ where: { id: body.requestedBy }, select: { id: true, username: true } });
      if (!u) return reply.code(404).send({ error: 'NOT_FOUND', message: 'User for requestedBy not found' });
      data.requestedBy = u.id; data.requestedByName = u.username;
    }
    if (body.decidedBy !== undefined) {
      if (!body.decidedBy) {
        data.decidedBy = null; data.decidedByName = null;
      } else {
        const u = await prisma.user.findUnique({ where: { id: body.decidedBy }, select: { id: true, username: true } });
        if (!u) return reply.code(404).send({ error: 'NOT_FOUND', message: 'User for decidedBy not found' });
        data.decidedBy = u.id; data.decidedByName = u.username;
      }
    }
    if (body.decisionRemarks !== undefined) data.decisionRemarks = body.decisionRemarks.trim() || null;

    if (Object.keys(data).length === 0) {
      return reply.code(400).send({ error: 'NO_CHANGES', message: 'Nothing to change' });
    }

    // A decision needs a decider and a time; a PENDING row has neither. Check
    // the MERGED result so a partial update cannot leave a half-decided row.
    const merged = { ...existing, ...data } as typeof existing;
    if (merged.status === 'PENDING' && (merged.decidedBy || merged.decidedAt)) {
      return reply.code(400).send({ error: 'INVALID_VALUE', message: 'A PENDING approval cannot carry a decided-by / decided-at. Clear them or change the status.' });
    }
    if ((merged.status === 'APPROVED' || merged.status === 'REJECTED') && (!merged.decidedBy || !merged.decidedAt)) {
      return reply.code(400).send({ error: 'INVALID_VALUE', message: `An ${merged.status} approval needs both decided-by and decided-at.` });
    }
    if (merged.status === 'REJECTED' && !(merged.decisionRemarks ?? '').trim()) {
      return reply.code(400).send({ error: 'INVALID_VALUE', message: 'A REJECTED approval needs decision remarks.' });
    }

    const updated = await prisma.$transaction(async (tx) => {
      // The filter's filter_details row first (2026-12-02): every other writer of
      // a filter's approval rows (approve / reject, the writes that close them as
      // SUPERSEDED) locks it before the approval row; this record edit must too,
      // or it could deadlock with one of them.
      await tx.$queryRaw`SELECT 1 FROM filter_details WHERE asset_instance_id = ${existing.filterId}::uuid FOR UPDATE`;
      const u = await tx.cleaningStageApproval.update({ where: { id }, data });
      await auditManualChange(req, {
        verb: 'UPDATED', targetType: 'cleaning_stage_approval', targetId: id,
        label: `Stage approval (${existing.stageKey}) for filter "${(existing.detailsSnapshot as any)?.filterName ?? existing.filterId}"`,
        reason, before: existing, after: u,
      }, tx);
      return u;
    });
    return { success: true, data: sanitizeSnapshot(updated) };
  });
}
