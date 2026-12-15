import type { RequestContext } from '../../../types/context.js';
import { auditLog } from '../../../lib/audit.js';
import { NotFoundError, ValidationError, ConflictError } from '../../../lib/errors.js';
import { instanceRepository } from '../repositories/instance.repository.js';
import { relationshipRepository } from '../repositories/relationship.repository.js';
import { identifierRepository } from '../repositories/identifier.repository.js';
import { templateRepository } from '../repositories/template.repository.js';
import { validateAttributeValues } from '../helpers/attribute-validator.js';
import { hasContainsCycle } from '../helpers/cycle-detection.js';
import { collectDescendantIds } from '../helpers/descendant-collector.js';
import { prisma } from '../../../lib/prisma.js';
import { zipLastCleaned } from '../../../lib/last-cleaned.js';
import { zipFilterAttributes } from '../../../lib/filter-attributes.js';
import { upsertFilterDetails } from '../../../lib/filter-details.js';
// Pure SHA-256 helper (node:crypto only) — used to checksum the synthetic
// CYCLE_COMPLETED event when a manual "Cleaning Cycle Completed" force-completes
// an active cycle. No circular dependency (helpers.ts imports only prisma + crypto).
import { computeChecksum } from '../../filter-operations/helpers.js';
import { getFilterStageRules, classifyMove, moveStartsCycle, INVALID_STAGE_MOVE_MESSAGE } from '../../filter-operations/stage-rules.js';
import { getFilterWorkflowConfig, initialApprovalStatus, assertPmRole, assertFilterOperable, filterReviewSkippedBySuperAdmin } from '../filter-workflow.js';
import { superAdminExemptionFields } from '../../../lib/super-admin-own-work.js';
import { mintFilterQnns, filterSubmissionNote } from '../filter-qnn.js';
import { resolveManualCycleReason, breakActiveCycleTx, startManualCycleTx } from '../../filter-operations/manual-cycle.js';
import { filterInstanceWhere } from '../../filter-operations/filter-resolver.js';
import { validateAndBuildFilterAttributes, FILTER_ATTRIBUTE_FIELDS, type FilterFieldInput } from './filter-fields.service.js';
import { requireRemark } from '../../../lib/remarks.js';
import { requireMasterDataReason, withSystemSentence } from '../master-data-reason.js';
import { assertAhuNotRunningTx } from '../../ahu-state/ahu-running-gate.js';
import { assertAhuIdsNotRunningTx, ahuIdsForInstanceWrite, onlyAhuIds } from '../ahu-gate-targets.js';
import { supersedeOrphanedApprovalsTx } from '../../stage-approvals/supersede.js';
import { recordFcrCycleCompleted } from '../../fcr/fcr-cycle.js';
// uns / device-credential / connectivity provisioning removed with data-ingestion removal.

async function validateParent(parentId: string, childTemplateId: string, childId?: string) {
  const parent = await instanceRepository.findByIdSimple(parentId);
  if (!parent) throw new ValidationError('Parent entity instance not found');
  // Audit 2026-09-24 (A-F4, closed 2026-09-25): a soft-deleted parent is not a
  // parent. Attaching to one hid the child from every tree read and, for a
  // filter, NULLed `filters.ahu_id` through the mirror trigger.
  if ((parent as any).isActive === false) {
    throw new ValidationError('Parent entity is deactivated and cannot receive children');
  }

  if (childId && parentId === childId) {
    throw new ValidationError('Cannot set self as parent');
  }

  const template = await templateRepository.findById(childTemplateId);
  const maxParent = (template as any)?.maxParentConnections ?? 1;
  if (maxParent === 0) {
    throw new ValidationError('This template does not allow parent connections (Number of Parent Connections = 0). Create this entity without a parent.');
  }

  const parentTemplate = await templateRepository.findById(parent.templateId);
  // A-F4: the typed filter path only ever creates filters under an AHU, but this
  // legacy path accepted a Block / Area as the parent, after which the mirror
  // trigger set `filters.ahu_id = NULL` and the filter vanished from every
  // AHU-scoped read (2 live rows). Same rule on every path now.
  if ((template as any)?.templateKind === 'FILTER' && (parentTemplate as any)?.templateKind !== 'AHU') {
    throw new ValidationError('A filter must be placed under an AHU');
  }
  const parentMax = (parentTemplate as any)?.maxConnections ?? 10;
  if (parentMax > 0) {
    // #assets-1 fix: count CONTAINS children only, not every relationship sourced at
    // the parent. countBySourceAsset also counted the parent's own upward CONTAINED_IN
    // link (created for every non-root node), so a parent that itself had a parent
    // started at parentUsed=1 → off-by-one under-allow (9 children on a max of 10).
    const parentUsed = await relationshipRepository.countContainsChildren(parentId);
    if (parentUsed >= parentMax) {
      throw new ValidationError(`Parent entity has reached max connections (${parentUsed}/${parentMax})`);
    }
  }

  return parent;
}

/**
 * QA Phase 5, P5-01 (2026-10-21): a FILTER's `status` is owned by its
 * lifecycle - retire() / replace() write Retired / Replaced together with
 * isActive=false, unretire() writes Active back. The generic edit
 * (PUT /instances/:id) and PATCH /instances/:id/status copied a free-text
 * status verbatim, so `{status:"Active"}` on a retired filter removed it from
 * the Retirement List (which reads status='Retired' AND isActive=false) while
 * it stayed deactivated - a §11 record dropped by an ordinary edit. Both paths
 * now refuse to change a filter's status, and the generic edit refuses a
 * deactivated filter outright (use Restore first). Non-filter kinds are unchanged.
 */
function assertFilterStatusNotEdited(
  existing: { status: string | null; isActive: boolean },
  isFilterKind: boolean,
  nextStatus: string | undefined,
): void {
  if (!isFilterKind) return;
  if (nextStatus !== undefined && nextStatus.trim() !== (existing.status ?? '')) {
    throw new ConflictError(
      "A filter's status is set only by Retire, Replace or Restore - it cannot be edited directly.",
      'FILTER_STATUS_LIFECYCLE_OWNED',
    );
  }
}

/** A status as it is stored and compared: trimmed, never blank (the PATCH /status rule). */
function normalizeStatus(status: unknown): string {
  const s = typeof status === 'string' ? status.trim() : '';
  if (!s) throw new ValidationError('Status is required and must be a non-empty string');
  return s;
}

/** A name as it is stored and checked for duplicates: trimmed, never blank. */
function normalizeName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n) throw new ValidationError('Name is required');
  return n;
}

export const instanceService = {
  async list(query: { search?: string; templateId?: string; status?: string; parentId?: string | null; isActive?: string; page: number; limit?: number }, visibilityFilter?: Record<string, unknown>) {
    const where: Record<string, unknown> = { ...visibilityFilter };
    if (query.search) where.name = { contains: query.search, mode: 'insensitive' };
    if (query.templateId) where.templateId = query.templateId;
    if (query.status) where.status = query.status;
    if (query.parentId !== undefined) where.parentId = query.parentId === 'null' ? null : query.parentId;
    // Default to active entities only; pass isActive=false explicitly to include inactive
    if (query.isActive !== undefined) where.isActive = query.isActive === 'true';
    else where.isActive = true;

    const { instances, total } = await instanceRepository.findMany(where, query.page, query.limit);
    // Attach the authoritative `lastCleanedAt` (same source the web Filters page
    // uses) so the tablet can stop re-deriving it client-side from a truncated
    // cycles list — which left "stage shown but Last Cleaned empty" rows for
    // filters cleaned outside the fetched window or via a cycle-less manual
    // status edit. Non-filter rows (blocks/areas/AHUs) simply get null.
    const enriched = await zipLastCleaned(
      instances as Array<{ id: string; attributes?: any }>,
    );
    // Merge the typed `filters.attributes` (micronSize / filterSize / etc.) onto
    // filter rows — asset_instances.custom_attributes is empty for filters since
    // the A-01 migration, so consumers reading `attributes.micronSize` (e.g. the
    // tablet replacement-task pick-list) got nothing and never matched.
    const withAttrs = await zipFilterAttributes(enriched);
    return {
      data: withAttrs, total, page: query.page, limit: query.limit ?? total,
      totalPages: query.limit ? Math.ceil(total / query.limit) : 1,
    };
  },

  async getTree(filter?: Record<string, unknown>) {
    return instanceRepository.findTree(filter);
  },

  async getById(id: string) {
    const instance = await instanceRepository.findById(id);
    if (!instance) throw new NotFoundError('Entity instance not found');
    return instance;
  },

  /**
   * The checks of create(), run by POST /instances BEFORE the signature (D03-09:
   * an invalid create costs no password) and again by create() itself: one
   * validator, never a copy. Until 2026-12-14 they ran only inside create(),
   * i.e. after the password was taken. Returns the data create() stores.
   */
  async assertCanCreate(rawData: Record<string, any>, ctx: RequestContext) {
    // D9 (2026-10-21): store the name exactly as the duplicate check compares
    // it. The check trimmed, the insert did not, so "  X  " was stored beside
    // an existing "X" and a later "X" no longer matched it.
    const data: Record<string, any> = { ...rawData, name: normalizeName(rawData.name) };
    const template = await templateRepository.findById(data.templateId);
    if (!template) throw new ValidationError('Template not found');

    // Check for duplicate entity name (case-insensitive)
    // `in: [x]` (LOWER(col) IN (LOWER(x))), never `equals` + insensitive: that is an unescaped ILIKE, where `_` and `%` match anything (2026-12-10).
    const existingByName = await prisma.assetInstance.findFirst({
      where: { name: { in: [data.name], mode: 'insensitive' }, isActive: true },
    });
    if (existingByName) throw new ValidationError(`An entity with the name "${data.name}" already exists`);

    const attrSchema = (template as any).attributeSchema as any[] | undefined;
    if (attrSchema && attrSchema.length > 0 && data.attributes) {
      const attrErrors = validateAttributeValues(data.attributes, attrSchema);
      if (attrErrors.length > 0) throw new ValidationError('ATTRIBUTE_VALIDATION_ERROR', attrErrors);
    }

    if (data.parentId) {
      await validateParent(data.parentId, data.templateId);
    }

    // For filter-kind templates, create() also eagerly creates the FilterDetails 1:1 sidecar
    // (Step 6 — keeps cycle-state writes from needing a "row exists?" check downstream).
    const isFilterKind = (template as any).templateKind === 'FILTER';

    // SEC-06 follow-up (2026-12-14, operator "Check it, then fix if real", DECISIONS #67):
    // a FILTER's fields follow the rule of POST /api/hierarchy/filters
    // (validateAndBuildFilterAttributes: Filter Field Options lists, a real calendar
    // date, free-text size stripped of HTML). They were stored as sent here: the FILTER
    // template has no attribute schema, so micronSize "BOGUS-99" (replacement matching
    // reads it) and lastCleaningDate "2026-02-31" went in. Only the fields that rule
    // knows are stored, as on that route.
    if (isFilterKind && data.attributes !== undefined && data.attributes !== null) {
      const { attributes, errors } = await validateAndBuildFilterAttributes(data.attributes as FilterFieldInput);
      if (errors.length > 0) throw new ValidationError('One or more filter fields are invalid', errors as any);
      data.attributes = attributes;
    }

    // Filter creation workflow (2026-09-04). Only FILTER-kind instances enter
    // it: a Block / Area / AHU keeps the column's APPROVED default, because a
    // hierarchy node has no approval workflow and gating one would break the
    // tree. When the workflow is off, `initialApprovalStatus` returns APPROVED
    // and this is a no-op.
    const wf = isFilterKind ? await getFilterWorkflowConfig() : null;
    if (wf?.workflowEnabled) {
      assertPmRole(ctx.userRole, wf.uploadRole, 'create', 'filters');
    }
    return { data, template, isFilterKind, wf };
  },

  async create(rawData: Record<string, any>, ctx: RequestContext) {
    // Re-run here (the route ran them before the signature): one validator.
    const { data, template, isFilterKind, wf } = await instanceService.assertCanCreate(rawData, ctx);
    const approvalStatus = wf ? initialApprovalStatus(wf, ctx) : 'APPROVED';
    const inWorkflow = approvalStatus !== 'APPROVED';

    // Creating a child under a parent is ONE action → ONE audit record. We fold
    // the parent into the single ASSET_CREATED row ("created under <parentKind>
    // <parentName>") instead of emitting a separate ASSET_RELATIONSHIP_CREATED.
    // The CONTAINS/CONTAINED_IN rows are still written in the transaction below;
    // only the redundant second audit row is removed. (A later parent *change*
    // via update() still audits the move as its own relationship event.)
    // Read BEFORE the transaction (2026-12-02): see update().
    const parentEntity = data.parentId ? await instanceRepository.findByIdWithName(data.parentId) : null;

    const { instance } = await prisma.$transaction(async (tx) => {
      // AHU ON/OFF, repeated in the transaction (2026-12-02): the route refused a
      // create under a running AHU before the signature; an ON approval landing
      // since is caught here, under a share lock on the AHU row.
      await assertAhuIdsNotRunningTx(tx, await onlyAhuIds([data.parentId], tx));
      const inst = await tx.assetInstance.create({
        data: {
          name: data.name,
          description: data.description,
          templateId: data.templateId,
          templateVersion: template.version,
          status: data.status,
          attributes: data.attributes as any,
          telemetryConfig: data.telemetryConfig as any,
          customAttributes: data.customAttributes as any,
          parentId: data.parentId ?? null,
          createdBy: ctx.userId,
          approvalStatus: approvalStatus as any,
          // Attribution only when the filter actually enters the workflow, so
          // an ordinary create leaves these null rather than implying a
          // submission that never needed to happen.
          ...(inWorkflow ? {
            submittedBy: ctx.userSub ?? null,
            submittedByName: ctx.userId ?? null,
            submittedAt: new Date(),
          } : {}),
        } as any,
      });

      if (isFilterKind) {
        // Audit 2026-05-05 fix #1 (data loss): the single-filter create
        // dialog (CreateFilterDialog.tsx:826) sends filterSet + filterProfileId
        // but the previous code created an empty FilterDetails sidecar and
        // silently dropped both. Operators picked Set A + a profile in the
        // dialog, hit save, success toast → reopened the filter and both
        // fields were empty. Bulk upload (bulk-upload-filter.service.ts:240)
        // already persisted them; single-create now matches.
        //
        // Validation: filterSet must be 'A' or 'B' if supplied; bad values
        // return 400 from the schema validator before reaching here. If
        // filterProfileId supplied, FK constraint catches a bad UUID.
        //
        // FE/DB enum mismatch: the create dialog (CreateFilterDialog.tsx)
        // and the Zod schema (`createAssetInstanceSchema`) use 'A'/'B' as
        // the wire format, but the Prisma `FilterSetLabel` enum values are
        // `SET_A`/`SET_B`. Bulk upload translates at parse time
        // (bulk-upload-filter.service.ts:114-115); the single-create path
        // was passing the raw 'A' through to Prisma, which threw
        // `PrismaClientValidationError: Invalid value for argument
        // filterSet. Expected FilterSetLabel.` Translate here.
        const filterSetEnum: 'SET_A' | 'SET_B' | undefined =
          data.filterSet === 'A' ? 'SET_A' : data.filterSet === 'B' ? 'SET_B' : undefined;
        await tx.filterDetails.create({
          data: {
            assetInstanceId: inst.id,
            ...(filterSetEnum ? { filterSet: filterSetEnum } : {}),
            ...(data.filterProfileId ? { filterProfileId: data.filterProfileId } : {}),
          },
        });
      }

      let cRel, ciRel;
      if (data.parentId) {
        [cRel, ciRel] = await Promise.all([
          tx.assetRelationship.create({ data: { sourceAssetId: data.parentId, targetAssetId: inst.id, relationshipType: 'CONTAINS', createdBy: ctx.userId } }),
          tx.assetRelationship.create({ data: { sourceAssetId: inst.id, targetAssetId: data.parentId, relationshipType: 'CONTAINED_IN', createdBy: ctx.userId } }),
        ]);
      }

      // 2026-12-02: the ASSET_CREATED row joins the creating transaction (it was
      // written after the commit, so a failed audit left a created record with no
      // record of its creation — §11.10(e)). Last, so the audit-chain lock is the
      // last lock this transaction takes.
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'ASSET_CREATED',
        targetType: 'asset_instance',
        targetId: inst.id,
        afterValue: {
          ...inst,
          templateKind: template.templateKind,
          ...(parentEntity ? { parentName: parentEntity.name, parentKind: parentEntity.template?.templateKind } : {}),
          // A Super Admin's own filter skipped the review step (2026-10-24) — say so.
          ...superAdminExemptionFields(wf && filterReviewSkippedBySuperAdmin(wf, ctx) ? ['FILTER_REVIEW'] : []),
        },
        reason: parentEntity
          ? `${template.templateKind} created under "${parentEntity.name}"`
          : `${template.templateKind} created`,
        signatureMeaning: parentEntity
          ? `${template.templateKind} "${inst.name}" created under "${parentEntity.name}"`
          : `${template.templateKind} "${inst.name}" created`,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);

      return { instance: inst, containsRel: cRel, containedInRel: ciRel };
    });

    // (Auto-provision connectivity block removed with data-ingestion removal.)

    // A filter created here while the filter workflow is on gets its QNN, like the
    // typed path (2026-10-24, filter-qnn.ts). Block / Area / AHU never do (wf null).
    if (wf?.workflowEnabled) {
      await mintFilterQnns('UPLOAD', [{ id: instance.id, name: instance.name }], ctx, filterSubmissionNote('created', approvalStatus));
    }

    return instance;
  },

  /**
   * update()'s record-level refusals (blank status / name, unknown record, a
   * filter's lifecycle-owned status, a retired / deactivated filter), no write.
   * D03-09 / F-42 (2026-12-01): PUT /instances/:id runs it BEFORE the re-auth
   * gate — these used to be refused only after the signature; update() runs it
   * again. Returns the normalised data with the record and its template.
   */
  async assertCanUpdate(id: string, rawData: Record<string, any>) {
    // D4 / D9 (2026-10-21): the lifecycle guard and the duplicate-name check
    // compare TRIMMED values, so the row must store trimmed values too —
    // `{status: " Active "}` on a filter passed the guard, stored " Active ",
    // and from then on the correct "Active" was refused as a status edit.
    // Same rule as PATCH /status (changeStatus): trimmed, never blank.
    const data = { ...rawData };
    if (data.status !== undefined) data.status = normalizeStatus(data.status);
    if (data.name !== undefined) data.name = normalizeName(data.name);

    const existing = await instanceRepository.findByIdSimple(id);
    if (!existing) throw new NotFoundError('Entity instance not found');

    const template = await templateRepository.findById(existing.templateId);
    const isFilterKind = (template as any)?.templateKind === 'FILTER';

    // AZ-01 (security audit 2026-12-10): a FILTER is edited only through
    // PUT /api/hierarchy/filters/:id (and a Super Admin's console edit). This
    // generic door skipped the approved-record rule (DECISIONS #58: an approved
    // filter edited under REAPPROVE goes back for approval and stops being
    // operable), the upload-role check, the cleaning-in-progress refusal and the
    // APPROVED_RECORD_CHANGED row: a Shift Officer renamed an approved filter
    // here and it stayed APPROVED. No screen sends a filter here (the web uses it
    // for Block / Area / AHU only). Refused before the AHU gate and the signature.
    // The filter-only checks below stay for safety but no longer fire.
    if (isFilterKind) {
      throw new ConflictError(
        'A filter is edited from the Filters page (PUT /api/hierarchy/filters/:id), which applies the approval rules. This route edits a Block, Area or AHU.',
        'USE_FILTER_EDIT',
      );
    }

    assertFilterStatusNotEdited(existing, isFilterKind, data.status);
    if (isFilterKind && !existing.isActive) {
      throw new ConflictError(
        'This filter is retired or deactivated. Restore it before editing.',
        'FILTER_INACTIVE',
      );
    }
    return { data, existing, template, isFilterKind };
  },

  async update(id: string, rawData: Record<string, any>, ctx: RequestContext, opts: { reason: unknown }) {
    // 2026-12-01 (D2): an edit to master data says why — at least 5 characters
    // once trimmed. The route refused a short one before the signature; this is
    // the same rule for any other caller. The typed text heads every audit row.
    const why = requireMasterDataReason(opts.reason);
    const { data, existing, template, isFilterKind } = await instanceService.assertCanUpdate(id, rawData);

    if (data.attributes) {
      if (template) {
        const attrSchema = (template as any).attributeSchema as any[] | undefined;
        if (attrSchema && attrSchema.length > 0) {
          const attrErrors = validateAttributeValues(data.attributes, attrSchema);
          if (attrErrors.length > 0) throw new ValidationError('ATTRIBUTE_VALIDATION_ERROR', attrErrors);
        }
      }
      // Audit 2026-09-24 (A-F4, closed 2026-09-25): the FILTER template's
      // attributeSchema is empty, so the check above validated nothing and this
      // legacy PUT wrote any value (`micronSize: "banana"`) straight into
      // `filters.attributes`, which the replacement-schedule matcher reads. Run
      // the SAME master-data validator the typed filter path uses and overlay
      // the validated values; keys outside the five filter fields pass through.
      if (isFilterKind && typeof data.attributes === 'object') {
        const { attributes: validated, errors } = await validateAndBuildFilterAttributes(data.attributes as FilterFieldInput);
        if (errors.length > 0) throw new ValidationError('One or more filter fields are invalid', errors as any);
        const merged: Record<string, unknown> = { ...(data.attributes as Record<string, unknown>) };
        for (const field of FILTER_ATTRIBUTE_FIELDS) {
          if (field in merged) {
            if (field in validated) merged[field] = validated[field];
            else delete merged[field]; // sent blank → clear, mirrors filter.service.update
          }
        }
        data.attributes = merged;
      }
    }

    const beforeValue = {
      name: existing.name, description: existing.description, status: existing.status,
      parentId: existing.parentId, attributes: existing.attributes,
      telemetryConfig: existing.telemetryConfig, customAttributes: existing.customAttributes,
    };

    const parentIdChanging = data.parentId !== undefined && data.parentId !== existing.parentId;

    // A-F4: a filter always belongs to an AHU — detaching it (parentId: null)
    // would NULL `filters.ahu_id` through the mirror and orphan it. Retire or
    // move it instead.
    if (isFilterKind && parentIdChanging && !data.parentId) {
      throw new ValidationError('A filter cannot be detached from its AHU. Move it to another AHU or retire it.');
    }

    if (parentIdChanging && data.parentId) {
      await validateParent(data.parentId, existing.templateId, id);

      const childCount = await relationshipRepository.countContainsChildren(id);
      if (childCount > 0) {
        throw new ValidationError('This entity is already a parent node with children and cannot be connected as a child node');
      }

      const wouldCycle = await hasContainsCycle(data.parentId, id);
      if (wouldCycle) throw new ValidationError('Cannot set parent: would create a cycle in the hierarchy');
    }

    // Check for duplicate entity name on rename (case-insensitive)
    if (data.name !== undefined && data.name.toLowerCase() !== existing.name.toLowerCase()) {
      const existingByName = await prisma.assetInstance.findFirst({
        where: { name: { in: [data.name], mode: 'insensitive' }, isActive: true, id: { not: id } },
      });
      if (existingByName) throw new ValidationError(`An entity with the name "${data.name}" already exists`);
    }

    const updateData: Record<string, unknown> = { updatedBy: ctx.userId };
    for (const key of ['name', 'description', 'status', 'parentId']) {
      if (data[key] !== undefined) updateData[key] = data[key];
    }
    for (const key of ['attributes', 'telemetryConfig', 'customAttributes']) {
      if (data[key] !== undefined) updateData[key] = data[key] as any;
    }

    // FilterDetails write-through for the edit path. Mirrors the create
    // path's A→SET_A / B→SET_B translation. Without this the EditFilterDialog
    // (filter-list.tsx EditFilterDialog) would silently drop filterSet on
    // save — operator picks Set B, hits Save, success toast, reopens dialog
    // and sees the old value. updateAssetInstanceSchema accepts both fields;
    // they're applied here for FILTER-kind templates only.
    const detailsPatch: Record<string, unknown> = {};
    if (isFilterKind) {
      if (data.filterSet !== undefined) {
        detailsPatch.filterSet = data.filterSet === 'A' ? 'SET_A' : data.filterSet === 'B' ? 'SET_B' : null;
      }
      if (data.filterProfileId !== undefined) {
        detailsPatch.filterProfileId = data.filterProfileId ?? null;
      }
    }

    // This record's kind (Block / Area / AHU / Filter), for audit readability,
    // and the parents' names — read BEFORE the transaction (2026-12-02), so the
    // transaction never waits on a second pool connection while it holds the
    // audit-chain lock (C §8.2).
    const selfKind = existing.templateId ? (template as any)?.templateKind : undefined;
    const oldParent = parentIdChanging && existing.parentId ? await instanceRepository.findByIdWithName(existing.parentId) : null;
    const newParent = parentIdChanging && data.parentId ? await instanceRepository.findByIdWithName(data.parentId) : null;
    const instanceChanges = buildInstanceChangeSummary(existing, data, parentIdChanging);

    // 2026-12-02: ONE transaction for the change AND its audit rows. The
    // FilterDetails write and all three audit rows (relationship removed /
    // created, ASSET_UPDATED) used to run after the commit, each on its own — a
    // failure there left a committed edit or move with no record (§11.10(e)).
    // Lock order: the filter's filter_details row, then the AHU rows, then the
    // writes; the audit-chain lock is taken last, by the first auditLog.
    const instance = await prisma.$transaction(async (tx) => {
      if (isFilterKind) await tx.$queryRaw`SELECT 1 FROM filter_details WHERE asset_instance_id = ${id}::uuid FOR UPDATE`;
      // AHU ON/OFF, repeated in the transaction (2026-12-02): the filter's AHU and
      // the AHU it is moved into — the same set the route checked before the
      // signature — under share locks, before anything is written.
      await assertAhuIdsNotRunningTx(tx, await ahuIdsForInstanceWrite(id, { moveToAhuId: data.parentId }, tx));
      const inst = await tx.assetInstance.update({ where: { id }, data: updateData as any });

      let newContains, newContainedIn;
      if (parentIdChanging) {
        if (existing.parentId) {
          await tx.assetRelationship.deleteMany({
            where: {
              OR: [
                { sourceAssetId: existing.parentId, targetAssetId: id, relationshipType: 'CONTAINS' },
                { sourceAssetId: id, targetAssetId: existing.parentId, relationshipType: 'CONTAINED_IN' },
              ],
            },
          });
        }
        if (data.parentId) {
          newContains = await tx.assetRelationship.create({ data: { sourceAssetId: data.parentId, targetAssetId: id, relationshipType: 'CONTAINS', createdBy: ctx.userId } });
          newContainedIn = await tx.assetRelationship.create({ data: { sourceAssetId: id, targetAssetId: data.parentId, relationshipType: 'CONTAINED_IN', createdBy: ctx.userId } });
        }
      }

      if (Object.keys(detailsPatch).length > 0) {
        await upsertFilterDetails(id, detailsPatch as any, tx);
      }

      if (parentIdChanging) {
        if (existing.parentId) {
          await auditLog({
            userId: ctx.userId, userRole: ctx.userRole,
            action: 'ASSET_RELATIONSHIP_DELETED',
            targetType: 'asset_relationship', targetId: id,
            beforeValue: { sourceAssetId: existing.parentId, targetAssetId: id, relationshipType: 'CONTAINS', sourceName: oldParent?.name || existing.parentId, sourceKind: oldParent?.template?.templateKind, name: existing.name, targetKind: selfKind },
            afterValue: { deleted: true },
            reason: withSystemSentence(why, `Parent changed: "${existing.name}" removed from under "${oldParent?.name || existing.parentId}"`),
            signatureMeaning: `"${existing.name}" removed from under parent "${oldParent?.name || existing.parentId}"`,
            ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
          }, tx);
        }

        if (data.parentId && newContains) {
          await auditLog({
            userId: ctx.userId, userRole: ctx.userRole,
            action: 'ASSET_RELATIONSHIP_CREATED',
            targetType: 'asset_relationship', targetId: newContains.id,
            afterValue: { sourceName: newParent?.name || data.parentId, sourceKind: newParent?.template?.templateKind, name: inst.name, targetKind: selfKind, relationshipType: 'CONTAINS', relationship: newContains, inverse: newContainedIn },
            reason: withSystemSentence(why, `Parent changed: "${inst.name}" now placed under "${newParent?.name || data.parentId}"`),
            signatureMeaning: `"${inst.name}" now placed under parent "${newParent?.name || data.parentId}"`,
            ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
          }, tx);
        }
      }

      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'ASSET_UPDATED',
        targetType: 'asset_instance', targetId: id,
        beforeValue, afterValue: { ...inst, templateKind: selfKind },
        reason: withSystemSentence(why, instanceChanges.length > 0 ? instanceChanges.join('; ') : `${selfKind ?? 'Record'} updated`),
        signatureMeaning: `${selfKind ?? 'Record'} "${inst.name}" updated: ${instanceChanges.length > 0 ? instanceChanges.join(', ') : 'updated'}`,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);

      return inst;
    });

    return instance;
  },

  /**
   * changeStatus()'s refusals, no write. D03-09 / F-42 (2026-10-22): the route
   * runs it BEFORE the re-auth gate; changeStatus() runs it again.
   */
  async assertCanChangeStatus(id: string, status: string) {
    status = normalizeStatus(status);
    const existing = await instanceRepository.findByIdSimple(id);
    if (!existing) throw new NotFoundError('Entity instance not found');
    const existingKind = existing.templateId
      ? ((await templateRepository.findById(existing.templateId)) as any)?.templateKind
      : undefined;
    assertFilterStatusNotEdited(existing, existingKind === 'FILTER', status);
    return { status, existing, existingKind };
  },

  async changeStatus(id: string, rawStatus: string, ctx: RequestContext, remarks: unknown) {
    // Remarks are mandatory (2026-12-01; were optional): at least 3 characters
    // once trimmed. The route checked them before the signature; same rule here.
    const why = requireRemark(remarks, { label: 'Remarks' });
    const { status, existing, existingKind } = await instanceService.assertCanChangeStatus(id, rawStatus);
    const kind = existingKind;

    // 2026-12-02: ONE transaction — the AHU check (repeated here: the route ran it
    // before the signature), the change and its audit row. The change used to
    // commit in its own transaction and the audit row after it, so an audit
    // failure left a status change with no record, and an AHU switched ON after
    // the route's check did not stop it. The asset_instances update is mirrored
    // to the typed table by trg_mirror_asset_instance_iud in this same
    // transaction (the repository's dual write opened a transaction of its own).
    const instance = await prisma.$transaction(async (tx) => {
      await assertAhuIdsNotRunningTx(tx, await ahuIdsForInstanceWrite(id, {}, tx));
      const updated = await tx.assetInstance.update({ where: { id }, data: { status, updatedBy: ctx.userId } });
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'ASSET_STATUS_CHANGED',
        targetType: 'asset_instance', targetId: id,
        beforeValue: { status: existing.status },
        afterValue: { status: updated.status, templateKind: kind, remarks: why },
        // The typed text first, then what changed (2026-12-01; was the reverse).
        reason: withSystemSentence(why, `Status: "${existing.status}" → "${updated.status}"`),
        signatureMeaning: `${kind ?? 'Record'} "${updated.name}" status changed from "${existing.status}" to "${updated.status}"`,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
      return updated;
    });

    return instance;
  },

  /**
   * Every refusal a manual lifecycle move can give, with no write: unknown /
   * non-filter id, a filter not through the creation workflow, a forward skip,
   * a missing or invalid cleaning reason. D03-09 / F-42 (2026-10-22): the route
   * runs it BEFORE the always-on UPDATE_FILTER_LIFECYCLE signature;
   * changeLifecycleState() runs it again.
   */
  async assertCanChangeLifecycleState(
    id: string,
    lifecycleState: string,
    cycleOpts: { cleaningReasonKey?: string | null; cleaningJustification?: string | null } = {},
  ) {
    const existing = await instanceRepository.findByIdSimple(id);
    if (!existing) throw new NotFoundError('Entity instance not found');
    // A lifecycle state is a FILTER's (2026-10-22). Same rule as every
    // filter-operations endpoint (filterInstanceWhere): before it, a move to a
    // cleaning stage on an AHU id resolved the default cleaning profile and
    // opened a manual cleaning cycle on the AHU.
    if ((await prisma.assetInstance.count({ where: filterInstanceWhere(id) })) === 0) {
      throw new NotFoundError('Filter not found');
    }
    // Audit 2026-09-24 (F3): a manual status move is still a cleaning write —
    // a filter that has not passed the creation workflow cannot be moved.
    // (The other cycle gates — interlock, checklist, PM — are deliberately
    // NOT applied here: this is the SUPER_ADMIN override path by design.)
    assertFilterOperable((existing as any).approvalStatus, (existing as any).name);
    const beforeState = (existing as any).currentLifecycleState ?? null;
    const newState = lifecycleState.trim();

    // P1 (2026-06-03): manual web moves obey the SAME cleaning-profile sequence
    // the tablet enforces. classifyMove() reuses the shared findReachable() so
    // the rules are identical. Block a forward SKIP (e.g. Dirty → Storage Out).
    // NON_CLEANING operational states (INSTALLED / IN_USE) and COMPLETE carry no
    // sequence rule. Only enforced when the filter resolves to a profile.
    const stageRules = await getFilterStageRules(id);
    if (stageRules.hasProfile && classifyMove(stageRules, newState) === 'SKIP') {
      // Tell the operator which stages this filter CAN move to next so a bulk
      // update doesn't just fail opaquely. Forward stage(s) from the profile
      // sequence + completion are the valid targets from here.
      const humanize = (s: string) => s.split('_').map(w => w.charAt(0) + w.slice(1).toLowerCase()).join(' ');
      const allowed = [...stageRules.immediateNext, 'CLEANING_CYCLE_COMPLETED'].map(humanize);
      throw new ValidationError(`${INVALID_STAGE_MOVE_MESSAGE} Allowed next for this filter: ${allowed.join(', ')}.`);
    }

    // P3 (2026-06-03): does this move start/restart a cleaning cycle? A BACKWARD
    // move with an active cycle breaks it and starts fresh; a cleaning-stage move
    // with no active cycle starts a new cycle. Both need a cleaning reason —
    // validate it against the profile up-front so we fail before the transaction.
    const willStartCycle = stageRules.hasProfile && stageRules.profileId != null && moveStartsCycle(stageRules, newState);
    const resolvedReason = willStartCycle
      // The filter id (2026-12-01, FCR): the FCR reason with no open FCR item is
      // refused here, before the signature (400 FCR_TASK_REQUIRED).
      ? await resolveManualCycleReason(stageRules.profileId as string, cycleOpts, id)
      : null;
    return { existing, beforeState, newState, stageRules, willStartCycle, resolvedReason };
  },

  async changeLifecycleState(
    id: string,
    lifecycleState: string,
    ctx: RequestContext,
    rawRemarks: unknown,
    cycleOpts: { cleaningReasonKey?: string | null; cleaningJustification?: string | null } = {},
  ) {
    // THE remarks rule (2026-12-01): at least 3 characters once trimmed — a lone
    // space used to pass (schema minLength 1). The TRIMMED text is what is stored
    // on the events and written to the audit row (it audited the raw body).
    const remarks = requireRemark(rawRemarks, { label: 'Remarks' });
    const { existing, beforeState, newState, stageRules, willStartCycle, resolvedReason } =
      await instanceService.assertCanChangeLifecycleState(id, lifecycleState, cycleOpts);

    let forceCompletedCycle = false;
    let restartedCycle = false;
    const isCompletion = newState === 'CLEANING_CYCLE_COMPLETED';
    // Single timestamp for the whole change — the manual event's performedAt and
    // any force-completed cycle's completedAt share it so the records agree to
    // the millisecond. The manual STATE_TRANSITION event (written below) is what
    // moves "Last Cleaned" for a manually-staged filter (so a filter shown in a
    // cleaning stage always has a date — see hierarchy.service.zipLastCleaned).
    // It does NOT write the user-editable lastCleaningDate seed — that field is
    // only set from the Create/Edit Filter dialog.
    const changedAt = new Date();

    // Manual status changes are recorded as a STATE_TRANSITION FilterEvent with
    // attributes.manual=true. SYNC RULE (2026-06-03): when the filter has an
    // active in-progress cleaning cycle, the change is attached to THAT cycle
    // (cycleId set) so it lands in the cycle's stage columns on the Cleaning
    // Cycles page — manual Filters-page edits and tablet cleaning now drive the
    // same cycle record. attributes.manual stays true so the audit trail shows
    // the stage was set by a manual override (no checklist/readings enforcement
    // like advance() does) rather than a normal advance. When there is NO active
    // cycle the event keeps cycleId=null and surfaces in the "Manual Status
    // Updates" tab — a queryable, checksum'd record without fabricating a fake
    // cleaning_cycles row (per the 2026-06-02 21 CFR decision). This event's
    // performedAt is what "Last Cleaned" reads (hierarchy.service.zipLastCleaned);
    // it does NOT write the user-editable lastCleaningDate seed.
    await prisma.$transaction(async (tx) => {
      // 2026-12-02: the filter's filter_details row FIRST, then the AHU — the lock
      // order of every cycle write (start-cycle, advance, …) and of the stage-
      // approval decisions. Taken the other way round, this move and a cycle
      // write on the same filter could deadlock behind a queued ON approval.
      await tx.$queryRaw`SELECT 1 FROM filter_details WHERE asset_instance_id = ${id}::uuid FOR UPDATE`;
      // AHU ON/OFF (2026-12-01): the route refused a running AHU before the
      // signature; this re-check holds a SHARE lock on the AHU row until commit,
      // so an ON approval (FOR UPDATE on that row) cannot land while this move
      // starts or completes a cycle — no cycle in progress under an ON AHU.
      await assertAhuNotRunningTx(tx, id);
      // Look up the active in-progress cycle once (all target states need it):
      // it's both the cycle to force-complete on completion AND the cycle the
      // manual stage event attaches to so it shows in the cycle's stage data.
      const fd = await tx.filterDetails.findUnique({ where: { assetInstanceId: id }, select: { currentCycleId: true } });
      const activeCycle = fd?.currentCycleId
        ? await tx.cleaningCycle.findFirst({ where: { id: fd.currentCycleId, status: 'IN_PROGRESS' }, select: { id: true, sequenceNumber: true, fcrItemId: true } })
        : null;

      // 2026-06-09 (per user): a manual update attaches to the filter's MOST RECENT
      // cycle even when it's already completed/terminated — so manual stage edits
      // (e.g. Dry Out → Storage Out done by hand after the cycle's normal stages)
      // populate that SAME cycle's columns instead of becoming a separate record.
      // (break/force-complete logic below still keys off the IN_PROGRESS activeCycle.)
      const recentCycle = activeCycle ?? await tx.cleaningCycle.findFirst({
        where: { filterId: id }, orderBy: { startedAt: 'desc' }, select: { id: true },
      });

      // The cycle the manual STATE_TRANSITION event attaches to (so the target
      // stage populates that cycle's column on the Cleaning Cycles page).
      let eventCycleId: string | null = recentCycle?.id ?? null;

      if (willStartCycle && resolvedReason) {
        // P3: BACKWARD with an active cycle → break (TERMINATED) it first;
        // then (or, with no active cycle, directly) start a fresh manual cycle
        // from the target stage. Maintains full history: Cycle 1 broken,
        // Cycle 2 begins here.
        if (activeCycle) {
          restartedCycle = true;
          await breakActiveCycleTx(tx, {
            filterId: id, cycleId: activeCycle.id, sequenceNumber: activeCycle.sequenceNumber,
            performedBy: ctx.userSub, ipAddress: ctx.ipAddress, at: changedAt,
            reason: `Interrupted by backward manual move to ${newState}`,
          });
        }
        const newCycleId = await startManualCycleTx(tx, {
          filterId: id, filterName: (existing as any).name ?? null, profileId: stageRules.profileId as string,
          reason: resolvedReason, performedBy: ctx.userSub, ipAddress: ctx.ipAddress, at: changedAt,
        });
        eventCycleId = newCycleId;
        await tx.filterDetails.upsert({
          where: { assetInstanceId: id },
          update: { currentCycleId: newCycleId, currentLifecycleState: newState },
          create: { assetInstanceId: id, currentCycleId: newCycleId, currentLifecycleState: newState },
        });
      } else {
        if (isCompletion && activeCycle) {
          // Force-complete (2026-06-02, per user decision): manually setting
          // "Cleaning Cycle Completed" also FINISHES the active in-progress cycle,
          // so the Cleaning Cycles view + the filter status no longer disagree.
          forceCompletedCycle = true;
          await tx.cleaningCycle.update({ where: { id: activeCycle.id }, data: { status: 'COMPLETED', completedAt: changedAt } });
          const completeEvent = {
            filterId: id, cycleId: activeCycle.id, eventType: 'CYCLE_COMPLETED' as const,
            performedBy: ctx.userSub,
            attributes: { sequenceNumber: activeCycle.sequenceNumber, manualForceComplete: true, remarks },
          };
          await tx.filterEvent.create({
            data: { ...completeEvent, performedAt: changedAt, checksum: computeChecksum(completeEvent), ipAddress: ctx.ipAddress, telemetrySnapshot: {} },
          });
          // FCR (2026-12-01, D3): a cycle started for an FCR task counts toward it
          // however it completes — here by hand, like completeCycleTx does for a
          // scanned completion. Nothing for a cycle with no FCR item.
          if (activeCycle.fcrItemId) {
            await recordFcrCycleCompleted(tx, {
              fcrItemId: activeCycle.fcrItemId, cycleId: activeCycle.id, filterId: id, completedAt: changedAt,
              actor: { userId: ctx.userId, userRole: ctx.userRole, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId },
            });
          }
        }

        await tx.filterDetails.upsert({
          where: { assetInstanceId: id },
          update: { currentLifecycleState: newState, ...(isCompletion ? { currentCycleId: null } : {}) },
          create: { assetInstanceId: id, currentLifecycleState: newState },
        });
      }

      // A PENDING stage approval whose cycle this move ended (force-complete, or a
      // cycle broken and restarted) can never be decided now: closed here, by this
      // write (stage-approvals/supersede.ts, 2026-12-02).
      await supersedeOrphanedApprovalsTx(tx, [id], ctx);

      // Record the manual status change as a filter event (all states), attached
      // to the active/new cycle when one exists. performedAt = changedAt is the
      // EXACT date+time, and it's what the "Last Cleaned" derivation reads — so a
      // manual change to ANY cleaning stage moves Last Cleaned and populates that
      // stage's column in Cleaning Cycles.
      const manualEvent = {
        filterId: id, cycleId: eventCycleId, eventType: 'STATE_TRANSITION' as const,
        fromState: beforeState, toState: newState,
        performedBy: ctx.userSub,
        attributes: { manual: true, source: 'MANUAL', remarks },
      };
      await tx.filterEvent.create({
        data: {
          ...manualEvent,
          performedAt: changedAt,
          remarks,
          checksum: computeChecksum(manualEvent),
          ipAddress: ctx.ipAddress,
          telemetrySnapshot: {},
        },
      });

      await tx.assetInstance.update({ where: { id }, data: { updatedBy: ctx.userId } });

      // Audit 2026-09-24 (F8, closed 2026-09-25): the audit row joins the
      // business transaction (§1.1) — it used to be written after the commit,
      // so a failure in between left a moved filter with no record (§11.10(e)).
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'FILTER_LIFECYCLE_STATE_CHANGED',
        targetType: 'asset_instance', targetId: id,
        beforeValue: { currentLifecycleState: beforeState },
        afterValue: {
          currentLifecycleState: newState,
          ...(forceCompletedCycle ? { cycleForceCompleted: true } : {}),
          ...(restartedCycle ? { cycleBrokenAndRestarted: true } : {}),
          ...(resolvedReason ? { newCycleReason: resolvedReason.key } : {}),
          // 2026-12-01: the justification the new cycle was started with (only a
          // reason configured to need one carries it — resolveManualCycleReason).
          ...(resolvedReason?.justification ? { cleaningJustification: resolvedReason.justification } : {}),
          remarks,
        },
        // The typed text first, then what changed (2026-12-01; was the reverse).
        reason: withSystemSentence(remarks, `Lifecycle state: "${beforeState ?? 'None'}" → "${newState}"${forceCompletedCycle ? ' (active cleaning cycle force-completed)' : ''}${restartedCycle ? ' (active cleaning cycle interrupted/broken; new cycle started)' : resolvedReason ? ' (new cleaning cycle started)' : ''}`),
        signatureMeaning: `Filter "${(existing as any)?.name}" lifecycle state manually changed from "${beforeState ?? 'None'}" to "${newState}"${forceCompletedCycle ? ' and its active cleaning cycle was force-completed' : ''}${restartedCycle ? ' — its in-progress cleaning cycle was interrupted (broken) and a new cycle was started' : resolvedReason ? ' — a new cleaning cycle was started' : ''}`,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });

    const instance = await instanceRepository.findByIdSimple(id);
    return instance;
  },

  /**
   * delete()'s refusals (unknown record, a cleaning cycle still in progress
   * anywhere in the cascade), no write. D03-09 / F-42 (2026-12-01): the route
   * runs it BEFORE the always-on delete signature — it used to sign first;
   * delete() runs it again.
   */
  async assertCanDelete(id: string) {
    const existing = await instanceRepository.findByIdSimple(id);
    if (!existing) throw new NotFoundError('Entity instance not found');

    const descendantIds = await collectDescendantIds(id);
    const allIds = [id, ...descendantIds];

    // Names for the cascaded identifiers' audit rows (resolved before the tx so
    // each ASSET_IDENTIFIER_DELETED row is self-describing — targetId is the
    // identifier UUID, which the audit UI cannot resolve to a filter).
    const cascadeAssets = await prisma.assetInstance.findMany({
      where: { id: { in: allIds } },
      select: { id: true, name: true },
    });
    const cascadeNames = new Map(cascadeAssets.map((a) => [a.id, a.name]));

    // M27 (2026-09-04, operator decision: refuse). A soft-deleted filter is hidden
    // from every operating surface, so nothing can advance or terminate its
    // cycle - this path stranded five cycles IN_PROGRESS forever (deleted
    // 2026-06-03 / 06-17). The typed filter path already refuses; this legacy
    // path covers the whole cascade, so deleting an AHU with a filter mid-cycle
    // is refused too. Gate on cycle STATUS, not the pointer, so a stale pointer
    // at a finished cycle never blocks a delete.
    const inProgress = await prisma.cleaningCycle.findMany({
      where: { filterId: { in: allIds }, status: 'IN_PROGRESS' },
      select: { cycleCode: true, filterId: true },
    });
    if (inProgress.length > 0) {
      const list = inProgress.map((c) => `${cascadeNames.get(c.filterId) ?? c.filterId} (${c.cycleCode})`).join(', ');
      throw new ConflictError(
        `Cannot delete: ${inProgress.length} cleaning cycle${inProgress.length === 1 ? ' is' : 's are'} still in progress - ${list}. Complete or terminate the cycle first, or retire the filter.`,
        'FILTER_CYCLE_IN_PROGRESS',
        { cycles: inProgress.map((c) => ({ filterName: cascadeNames.get(c.filterId) ?? null, cycleCode: c.cycleCode })) },
      );
    }
    return { existing, descendantIds, allIds, cascadeNames };
  },

  async delete(id: string, ctx: RequestContext, opts: { reason: unknown }) {
    // 2026-12-01 (D2): a delete says why — at least 5 characters once trimmed.
    // The typed text is the ASSET_DELETED row's reason and heads each cascade row.
    const why = requireMasterDataReason(opts.reason);
    const { existing, descendantIds, allIds, cascadeNames } = await instanceService.assertCanDelete(id);

    // Kind (Block / Area / AHU / Filter) for audit readability.
    const delKind = existing.templateId
      ? ((await templateRepository.findById(existing.templateId)) as any)?.templateKind
      : undefined;

    // All deletes in one atomic transaction
    await prisma.$transaction(async (tx) => {
      // AHU ON/OFF, repeated in the transaction (2026-12-02): every AHU the
      // cascade reaches (a filter: its own AHU), the set the route checked before
      // the signature. FOR UPDATE when the cascade deactivates AHU rows itself
      // (the asset_instances mirror writes them below): two share holders that
      // both go on to update the row would deadlock.
      const touchedAhus = await ahuIdsForInstanceWrite(id, { cascade: true, descendantIds }, tx);
      await assertAhuIdsNotRunningTx(tx, touchedAhus, { lock: touchedAhus.some((a) => allIds.includes(a)) ? 'update' : 'share' });
      await tx.assetInstance.updateMany({ where: { id: { in: allIds } }, data: { isActive: false, updatedBy: ctx.userId } });
      await tx.assetRelationship.deleteMany({ where: { OR: [{ sourceAssetId: { in: allIds } }, { targetAssetId: { in: allIds } }] } });

      // The identifier cascade is a physical delete, and the RFID Track Record
      // report (identifier.service.getRfidTrackRecord) is built EXCLUSIVELY from
      // ASSET_IDENTIFIER_CREATED / _DELETED audit rows. Without a _DELETED row per
      // identifier the report shows a dangling ASSIGN, and re-assigning the freed
      // tag yields two consecutive ASSIGNs with no REMOVE between them.
      // beforeValue shape MUST match identifier.service.delete()'s — the report
      // reads identifierType + identifierValue + assetId off it.
      const cascadedIdentifiers = await tx.assetIdentifier.findMany({
        where: { assetId: { in: allIds } },
      });
      await tx.assetIdentifier.deleteMany({ where: { assetId: { in: allIds } } });
      // Audit 2026-09-24 (A-F7, closed 2026-09-25): equipment groups are
      // CONFIGURATION of a block, not evidence, and they cannot be deleted
      // first by hand (the group service refuses to remove a block's last
      // active group) — so deactivate them with the block. PM schedules and
      // replacement entries are RECORDS and are deliberately left in place;
      // their task readers now ignore inactive AHUs instead.
      const groups = await tx.equipmentGroup.updateMany({
        where: { blockId: { in: allIds }, isActive: true },
        data: { isActive: false },
      });

      // In-tx: the identifier rows are destroyed here, so the audit must commit
      // or roll back with the delete that destroys them. DB-08 (2026-12-10): the
      // audit rows after every write above - an audit row rolled back keeps its
      // chain position used.
      for (const ident of cascadedIdentifiers) {
        await auditLog({
          userId: ctx.userId, userRole: ctx.userRole,
          action: 'ASSET_IDENTIFIER_DELETED',
          targetType: 'asset_identifier', targetId: ident.id,
          beforeValue: {
            assetId: ident.assetId,
            identifierType: ident.identifierType,
            identifierValue: ident.identifierValue,
            filterName: cascadeNames.get(ident.assetId) ?? null,
          },
          afterValue: { deleted: true },
          reason: withSystemSentence(why, `Cascade: ${delKind ?? 'record'} "${existing.name}" deleted`),
          signatureMeaning: `Identifier "${ident.identifierValue}" removed from "${cascadeNames.get(ident.assetId) ?? ident.assetId}" by cascade delete`,
          ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
        }, tx);
      }
      // deviceCredential / connectivityStatus / unsMapping / dataStream cascades
      // removed with data-ingestion removal — tables no longer exist.
      // qrCode / latestTelemetry cascades removed 2026-07-01 — both orphaned
      // tables dropped (QR module gone 2026-06-06; telemetry pipeline gone Phase 7).

      // §1.1: the audit row joins the transaction that deactivates the rows.
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'ASSET_DELETED',
        targetType: 'asset_instance', targetId: id,
        beforeValue: { name: existing.name, status: existing.status, isActive: existing.isActive, templateKind: delKind },
        afterValue: {
          isActive: false, cascadeDeactivated: descendantIds.length, templateKind: delKind,
          ...(groups.count > 0 ? { equipmentGroupsDeactivated: groups.count } : {}),
        },
        reason: why,
        signatureMeaning: `${delKind ?? 'Record'} "${existing.name}" and ${descendantIds.length} under it deactivated`,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });

    return allIds.length;
  },

  async getChildren(id: string) {
    const parent = await instanceRepository.findByIdSimple(id);
    if (!parent) throw new NotFoundError('Entity instance not found');
    return instanceRepository.findChildren(id);
  },
};

function buildInstanceChangeSummary(existing: any, data: Record<string, any>, parentIdChanging: boolean): string[] {
  const changes: string[] = [];
  if (data.name !== undefined && data.name !== existing.name) changes.push(`Name: "${existing.name}" → "${data.name}"`);
  if (data.description !== undefined && data.description !== existing.description) changes.push('Description updated');
  if (data.status !== undefined && data.status !== existing.status) changes.push(`Status: "${existing.status}" → "${data.status}"`);
  if (data.attributes !== undefined) {
    const oldAttrs = (existing.attributes as Record<string, any>) || {};
    const newAttrs = (data.attributes as Record<string, any>) || {};
    const allKeys = new Set([...Object.keys(oldAttrs), ...Object.keys(newAttrs)]);
    const attrDiffs: string[] = [];
    for (const key of allKeys) {
      if (JSON.stringify(oldAttrs[key]) !== JSON.stringify(newAttrs[key])) {
        attrDiffs.push(`${key}: ${JSON.stringify(oldAttrs[key] ?? null)} → ${JSON.stringify(newAttrs[key] ?? null)}`);
      }
    }
    changes.push(attrDiffs.length > 0 ? `Attributes changed: ${attrDiffs.join(', ')}` : 'Attributes updated (no value changes)');
  }
  if (data.telemetryConfig !== undefined) changes.push('Telemetry config updated');
  if (data.customAttributes !== undefined) changes.push('Custom attributes updated');
  if (parentIdChanging) changes.push(`Parent: "${existing.parentId || 'none'}" → "${data.parentId || 'none'}"`);
  return changes;
}
