// Standalone Filter create — A-01 Tier 2. Writes the typed `filters` table
// directly (source of truth). NO validateParent, NO asset_relationships, NO
// asset-template attributeSchema. The reverse-mirror trigger keeps a legacy
// asset_instances row in sync for un-migrated readers.
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '../../../types/context.js';
import { prisma } from '../../../lib/prisma.js';
import { auditLog } from '../../../lib/audit.js';
import { sanitizeAuditValue } from '../../../lib/audit-diff.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../lib/errors.js';
import { validateAndBuildFilterAttributes, FILTER_ATTRIBUTE_FIELDS, type FilterFieldInput } from './filter-fields.service.js';
import { identifierService } from './identifier.service.js';
import { assertAhuIdsNotRunningTx, lockFilterAndAssertAhuOffTx, onlyAhuIds } from '../ahu-gate-targets.js';
import { getFilterWorkflowConfig, initialApprovalStatus, assertPmRole, filterReviewSkippedBySuperAdmin } from '../filter-workflow.js';
import { superAdminExemptionFields } from '../../../lib/super-admin-own-work.js';
import { mintFilterQnns, filterSubmissionNote } from '../filter-qnn.js';
import { withSystemSentence } from '../master-data-reason.js';

export interface CreateFilterTypedInput extends FilterFieldInput {
  name: string;
  ahuId: string;
  filterSet?: 'A' | 'B';
  filterProfileId?: string;
  rfidTag?: string;
}

/** What filterService.prepareUpdate() read and would write (2026-12-01). */
export interface PreparedFilterUpdate {
  existing: { name: string; attributes: Prisma.JsonValue; isActive: boolean };
  existingDetails: { filterSet: string | null } | null;
  name: string | undefined;
  merged: Record<string, unknown>;
  filterSetEnum: 'SET_A' | 'SET_B' | undefined;
  /** The fields that differ from the stored filter; empty = nothing to write. */
  changedFields: string[];
}

export const filterService = {
  /**
   * create()'s refusals, no write. D03-09 / F-42 (2026-10-22): POST
   * /api/hierarchy/filters runs it BEFORE the re-auth gate; create() runs it again.
   */
  async assertCanCreate(input: CreateFilterTypedInput, ctx: RequestContext) {
    const name = input.name?.trim();
    if (!name) throw new ValidationError('Filter Name is required');

    const ahu = await prisma.ahu.findUnique({ where: { id: input.ahuId }, select: { id: true, isActive: true } });
    if (!ahu) throw new ValidationError('AHU not found');
    // BR-070 (QA 2026-10-19): the generic create path (instance.service
    // validateParent) has refused a deactivated parent since 2026-09-25, but this
    // typed path — the Filters page dialog AND every bulk-upload row — only
    // checked that the AHU existed, so a filter could be hung under a deleted AHU.
    if (ahu.isActive === false) throw new ValidationError('Parent entity is deactivated and cannot receive children');

    // `in: [x]` (LOWER(col) IN (LOWER(x))), never `equals` + insensitive: that is an unescaped ILIKE, where `_` and `%` match anything (2026-12-10).
    const existing = await prisma.filter.findFirst({ where: { name: { in: [name], mode: 'insensitive' }, isActive: true }, select: { id: true } });
    if (existing) throw new ValidationError(`A filter with the name "${name}" already exists`);

    const { attributes, errors } = await validateAndBuildFilterAttributes(input);
    if (errors.length > 0) throw new ValidationError('One or more filter fields are invalid', errors as any);

    // Filter creation workflow (2026-09-04). BOTH filter-creation paths land
    // here — the Filters page dialog via POST /api/hierarchy/filters, and every
    // row of the bulk upload via bulk-upload-filter.service — so this is the one
    // place the status has to be stamped.
    const wf = await getFilterWorkflowConfig();
    if (wf.workflowEnabled) assertPmRole(ctx.userRole, wf.uploadRole, 'create', 'filters');
    return { name, attributes, wf };
  },

  /** `mintQnn: false` — the bulk upload mints its own, batch-tagged QNNs after its loop. */
  async create(input: CreateFilterTypedInput, ctx: RequestContext, opts: { mintQnn?: boolean } = {}) {
    const { name, attributes, wf } = await filterService.assertCanCreate(input, ctx);

    const filterSetEnum: 'SET_A' | 'SET_B' | undefined =
      input.filterSet === 'A' ? 'SET_A' : input.filterSet === 'B' ? 'SET_B' : undefined;
    const approvalStatus = initialApprovalStatus(wf, ctx);

    const filter = await prisma.$transaction(async (tx) => {
      // AHU ON/OFF, repeated in the transaction (2026-12-02): no filter is created
      // under an AHU that went ON after the route's check (the bulk upload's own
      // pre-check skips running AHUs; a row whose AHU goes ON mid-upload fails here).
      await assertAhuIdsNotRunningTx(tx, await onlyAhuIds([input.ahuId], tx));
      const f = await tx.filter.create({
        data: {
          // The typed `filters.id` column has no DB default (it was built for
          // the dual-write that always supplies the id). Generate it here so the
          // filter, its asset_instances mirror, FilterDetails, and RFID all share it.
          id: randomUUID(),
          ahuId: input.ahuId,
          name,
          status: 'Active',
          attributes: attributes as any,
          createdBy: ctx.userId,
        } as any,
      });
      // The reverse-mirror trigger has now created the asset_instances row
      // (same id) within this txn, so the FilterDetails FK resolves.
      await tx.filterDetails.create({
        data: {
          assetInstanceId: f.id,
          ...(filterSetEnum ? { filterSet: filterSetEnum } : {}),
          ...(input.filterProfileId ? { filterProfileId: input.filterProfileId } : {}),
        },
      });

      // 🔴 The approval columns live on asset_instances, and the row above was
      // created by fn_mirror_typed_to_asset_instance — a trigger that knows
      // nothing about this workflow, so it took the column's APPROVED default.
      // Stamp the real status here, inside the same transaction, or every
      // bulk-uploaded filter would arrive already approved.
      //
      // Only written when the workflow is on: an ordinary create must leave the
      // attribution null rather than imply a submission that never happened.
      if (approvalStatus !== 'APPROVED') {
        await tx.assetInstance.update({
          where: { id: f.id },
          data: {
            approvalStatus: approvalStatus as any,
            submittedBy: ctx.userSub ?? null,
            submittedByName: ctx.userId ?? null,
            submittedAt: new Date(),
          },
        });
      }
      // 2026-12-02: the ASSET_CREATED row joins the creating transaction (last,
      // so the audit-chain lock is the last lock taken). It was written after
      // the commit — AND after the RFID tag's own transaction below — so a failed
      // audit, or a refused tag, left a created filter with no record of its
      // creation (§11.10(e)).
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'ASSET_CREATED', targetType: 'asset_instance', targetId: f.id,
        afterValue: {
          name, ahuId: input.ahuId, filterSet: filterSetEnum, kind: 'FILTER',
          // A Super Admin's own filter skipped the review step (2026-10-24) — say so.
          ...superAdminExemptionFields(filterReviewSkippedBySuperAdmin(wf, ctx) ? ['FILTER_REVIEW'] : []),
        },
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
      return f;
    });

    // The tag is its own write with its own audit row (identifierService.create:
    // advisory locks, AHU check, ASSET_IDENTIFIER_CREATED, one transaction). It
    // reads the filter through the shared client, so it cannot run inside the
    // uncommitted transaction above; a refused tag leaves the filter created and
    // recorded, and the refusal is answered.
    if (input.rfidTag) {
      await identifierService.create({ assetId: filter.id, identifierType: 'RFID', identifierValue: input.rfidTag, isPrimary: true }, ctx);
    }

    // A QNN while the filter workflow is on (2026-10-24, filter-qnn.ts).
    if (wf.workflowEnabled && opts.mintQnn !== false) {
      await mintFilterQnns('UPLOAD', [{ id: filter.id, name }], ctx, filterSubmissionNote('created', approvalStatus));
    }

    return filter;
  },

  /**
   * Every input check `update()` makes, with no write. Exposed so a caller that
   * performs OTHER writes before `update()` (the SUPER_ADMIN Filters-page edit,
   * which moves the lifecycle state first) can refuse a bad name or field value
   * before anything commits - and so both paths run the same rule (2026-10-21).
   */
  async validateUpdate(id: string, input: FilterFieldInput & { name?: string }) {
    let name: string | undefined;
    if (input.name !== undefined) {
      name = input.name.trim();
      if (!name) throw new ValidationError('Filter Name is required');
      const dupe = await prisma.filter.findFirst({ where: { name: { in: [name], mode: 'insensitive' }, isActive: true, id: { not: id } }, select: { id: true } });
      if (dupe) throw new ValidationError(`A filter with the name "${name}" already exists`);
    }
    const { attributes, errors } = await validateAndBuildFilterAttributes(input);
    if (errors.length > 0) throw new ValidationError('One or more filter fields are invalid', errors as any);
    return { name, attributes };
  },

  // Typed-direct update (A-01 T2.3). Writes the typed `filters` table + the
  // FilterDetails sidecar; the reverse-mirror trigger keeps asset_instances in
  // sync. No asset-template / attributeSchema. Field-option values are
  // re-validated against the live config and replace the attributes JSON.
  /**
   * update()'s refusals (missing, retired / deactivated, then validateUpdate),
   * no write. D03-09 / F-42 (2026-10-22): PUT /api/hierarchy/filters/:id runs it
   * BEFORE the re-auth gate; update() runs it again.
   */
  async assertCanUpdate(id: string, input: FilterFieldInput & { name?: string }, opts: { allowInactive?: boolean } = {}) {
    const existing = await prisma.filter.findUnique({ where: { id }, select: { name: true, attributes: true, isActive: true } });
    // P4-09 (2026-10-21): a missing filter is 404, not 400.
    if (!existing) throw new NotFoundError('Filter not found');
    // P5-01 (2026-10-21): same rule as instance.service.update - a retired /
    // deactivated filter is a §11 record; restore it before editing. The
    // SUPER_ADMIN record console (audited, mandatory reason) opts out - that
    // console exists to correct records, retired ones included.
    if (!existing.isActive && !opts.allowInactive) {
      throw new ConflictError('This filter is retired or deactivated. Restore it before editing.', 'FILTER_INACTIVE');
    }
    const { name, attributes } = await filterService.validateUpdate(id, input);
    return { existing, name, attributes };
  },

  /**
   * `opts.reason` (2026-12-01, D2): the trimmed reason the caller already
   * validated (PUT /api/hierarchy/filters/:id requires one of at least 5
   * characters, hierarchyService.updateFilter re-checks it). Written to the
   * ASSET_UPDATED row's `reason`. Optional here only because the Super Admin
   * record console calls update() with its own `_changeReason` audit row.
   */
  async update(id: string, input: FilterFieldInput & { name?: string; filterSet?: 'A' | 'B' }, ctx: RequestContext, opts: { allowInactive?: boolean; reason?: string } = {}) {
    const prepared = await filterService.prepareUpdate(id, input, opts);
    // §1.1: the audit row joins the transaction that writes the filter.
    return prisma.$transaction((tx) => filterService.applyUpdateTx(tx, id, prepared, ctx, { reason: opts.reason }));
  },

  /**
   * Every read and refusal of update(), and what it would write, with no
   * write. `changedFields` names what actually differs from the stored filter
   * (a form that re-sends unchanged values changes nothing). 2026-12-01: the
   * edit-and-resubmit of a rejected filter runs this BEFORE its signature and
   * then applies it with applyUpdateTx inside the resubmit's own transaction —
   * the same rule as PUT /api/hierarchy/filters/:id, never a copy.
   */
  async prepareUpdate(id: string, input: FilterFieldInput & { name?: string; filterSet?: 'A' | 'B' }, opts: { allowInactive?: boolean } = {}): Promise<PreparedFilterUpdate> {
    const { existing, name, attributes } = await filterService.assertCanUpdate(id, input, opts);
    const existingDetails = await prisma.filterDetails.findUnique({ where: { assetInstanceId: id }, select: { filterSet: true } });

    // PARTIAL-UPDATE CONTRACT: an ABSENT field means "don't touch"; a field sent
    // EMPTY ('' / null) means "clear it". validateAndBuildFilterAttributes only
    // emits present, non-empty keys, so assigning its output straight onto
    // `data.attributes` wiped every field the caller didn't resend. The edit
    // dialog happens to resend the full set, but any other caller (script,
    // replay, a future partial-update client) silently destroyed regulated data
    // — ahuType / filterType / micronSize / filterSize / lastCleaningDate — and
    // the audit row recorded the wipe as an intentional change. Overlay onto the
    // stored attributes and drop ONLY the fields explicitly sent empty.
    const merged: Record<string, unknown> = { ...((existing.attributes as Record<string, unknown> | null) ?? {}), ...attributes };
    for (const field of FILTER_ATTRIBUTE_FIELDS) {
      if (!(field in input)) continue;
      const raw = (input as Record<string, unknown>)[field];
      // Blank-is-clear mirrors the builder, which treats a blank field as absent.
      if (raw === null || raw === undefined || raw.toString().trim() === '') delete merged[field];
    }

    const filterSetEnum: 'SET_A' | 'SET_B' | undefined =
      input.filterSet === 'A' ? 'SET_A' : input.filterSet === 'B' ? 'SET_B' : undefined;

    const before = (existing.attributes as Record<string, unknown> | null) ?? {};
    const changedFields: string[] = [];
    if (name !== undefined && name !== existing.name) changedFields.push('name');
    if (filterSetEnum && filterSetEnum !== existingDetails?.filterSet) changedFields.push('filterSet');
    for (const k of new Set([...Object.keys(before), ...Object.keys(merged)])) {
      if (JSON.stringify(before[k]) !== JSON.stringify(merged[k])) changedFields.push(k);
    }
    return { existing, existingDetails, name, merged, filterSetEnum, changedFields };
  },

  /** update()'s writes and its ASSET_UPDATED row, inside the caller's transaction. */
  async applyUpdateTx(
    tx: Prisma.TransactionClient,
    id: string,
    p: PreparedFilterUpdate,
    ctx: RequestContext,
    opts: { reason?: string } = {},
  ) {
    // AHU ON/OFF, repeated in the transaction (2026-12-02) — for the edit and for
    // the edit carried by a rejected filter's resubmit, which both run here. The
    // filter_details row is locked first (it may be written below).
    await lockFilterAndAssertAhuOffTx(tx, id);
    const data: Record<string, unknown> = { updatedBy: ctx.userId, attributes: p.merged };
    if (p.name !== undefined) data.name = p.name;
    const f = await tx.filter.update({ where: { id }, data: data as any });
    if (p.filterSetEnum) {
      await tx.filterDetails.upsert({
        where: { assetInstanceId: id },
        create: { assetInstanceId: id, filterSet: p.filterSetEnum },
        update: { filterSet: p.filterSetEnum },
      });
    }

    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole,
      action: 'ASSET_UPDATED', targetType: 'asset_instance', targetId: id,
      beforeValue: sanitizeAuditValue({ name: p.existing.name, filterSet: p.existingDetails?.filterSet, attributes: p.existing.attributes, templateKind: 'FILTER' }),
      // `merged`, not the validated attributes — those hold only the keys this
      // call supplied, so they would under-report the record's post-update state.
      afterValue: sanitizeAuditValue({ name: data.name ?? p.existing.name, filterSet: p.filterSetEnum ?? p.existingDetails?.filterSet, attributes: p.merged, templateKind: 'FILTER' }),
      ...(opts.reason ? { reason: opts.reason } : {}),
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    }, tx);
    return f;
  },

  // Typed-direct soft delete (A-01 T2.3). Sets filters.isActive=false; the
  // reverse-mirror trigger flips asset_instances.isActive=false too. Cascades
  // the RFID identifiers like the legacy instance.service.softDelete does.
  /**
   * softDelete()'s refusals (missing, cycle in progress), no write. D03-09 /
   * F-42 (2026-10-22): DELETE /api/hierarchy/filters/:id runs it BEFORE the
   * always-on delete signature; softDelete() runs it again.
   */
  async assertCanSoftDelete(id: string) {
    const existing = await prisma.filter.findUnique({ where: { id }, select: { id: true, name: true } });
    // D2 (2026-10-21): a missing filter is 404, as in update() since P4-09.
    if (!existing) throw new NotFoundError('Filter not found');

    // A soft-deleted filter is hidden from every operating surface, so nothing
    // can advance or terminate its cycle — deleting mid-cycle stranded the
    // CleaningCycle IN_PROGRESS forever. Refuse instead of auto-terminating:
    // delete carries no remarks, and retire() is the audited, remarked
    // end-of-life path that terminates the cycle with a stamped reason. An
    // unremarked cycle termination is not a §11 record we should manufacture.
    // Gate on the cycle's STATUS, not merely a non-null pointer — a stale
    // pointer at a finished cycle must not block the delete.
    const details = await prisma.filterDetails.findUnique({ where: { assetInstanceId: id }, select: { currentCycleId: true } });
    if (details?.currentCycleId) {
      const activeCycle = await prisma.cleaningCycle.findFirst({
        where: { id: details.currentCycleId, status: 'IN_PROGRESS' },
        select: { cycleCode: true },
      });
      if (activeCycle) {
        throw new ConflictError(
          `Cannot delete "${existing.name}": cleaning cycle ${activeCycle.cycleCode} is still in progress. Complete or terminate the cycle first, or retire the filter instead.`,
          'FILTER_CYCLE_IN_PROGRESS',
        );
      }
    }
    return existing;
  },

  /**
   * `opts.reason` (2026-12-01, D2): the trimmed reason DELETE
   * /api/hierarchy/filters/:id required (at least 5 characters; re-checked by
   * hierarchyService.deleteFilter). It is the ASSET_DELETED row's `reason` and
   * heads each cascaded identifier row's.
   */
  async softDelete(id: string, ctx: RequestContext, opts: { reason?: string } = {}) {
    const existing = await filterService.assertCanSoftDelete(id);
    const cascadeReason = `Cascade: Filter "${existing.name}" deleted`;

    const updated = await prisma.$transaction(async (tx) => {
      // AHU ON/OFF, repeated in the transaction (2026-12-02).
      await lockFilterAndAssertAhuOffTx(tx, id);
      const f = await tx.filter.update({ where: { id }, data: { isActive: false, updatedBy: ctx.userId } as any });

      // The identifier cascade is a physical delete, and the RFID Track Record
      // report (identifier.service.getRfidTrackRecord) is built EXCLUSIVELY from
      // ASSET_IDENTIFIER_CREATED / _DELETED audit rows. Without a _DELETED row per
      // identifier the report shows a dangling ASSIGN, and re-assigning the freed
      // tag yields two consecutive ASSIGNs with no REMOVE between them. Leaving the
      // rows behind also kept the tag bound to a hidden filter, so it could never be
      // re-used on the replacement filter. beforeValue shape MUST match
      // identifier.service.delete()'s — the report reads identifierType +
      // identifierValue + assetId off it.
      const cascadedIdentifiers = await tx.assetIdentifier.findMany({ where: { assetId: id } });
      await tx.assetIdentifier.deleteMany({ where: { assetId: id } });
      // In-tx: the identifier rows are destroyed here, so the audit must commit
      // or roll back with the delete that destroys them.
      for (const ident of cascadedIdentifiers) {
        await auditLog({
          userId: ctx.userId, userRole: ctx.userRole,
          action: 'ASSET_IDENTIFIER_DELETED',
          targetType: 'asset_identifier', targetId: ident.id,
          beforeValue: {
            assetId: ident.assetId,
            identifierType: ident.identifierType,
            identifierValue: ident.identifierValue,
            filterName: existing.name,
          },
          afterValue: { deleted: true },
          reason: opts.reason ? withSystemSentence(opts.reason, cascadeReason) : cascadeReason,
          signatureMeaning: `Identifier "${ident.identifierValue}" removed from "${existing.name}" by cascade delete`,
          ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
        }, tx);
      }
      // The delete's own row joins the same transaction (2026-12-03; it was
      // written after the commit, so a failed audit left a deleted filter with
      // only its identifiers' rows). Still written after those rows, as before.
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'ASSET_DELETED', targetType: 'asset_instance', targetId: id,
        beforeValue: { name: existing.name }, afterValue: { isActive: false, templateKind: 'FILTER' },
        ...(opts.reason ? { reason: opts.reason } : {}),
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
      return f;
    });

    return updated;
  },
};
