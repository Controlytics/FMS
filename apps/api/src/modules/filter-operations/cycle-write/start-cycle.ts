/**
 * Filter Operations — startCycle() implementation.
 *
 * Extracted byte-for-byte from filter-operations.service.ts. Creates a new
 * CleaningCycle, snapshots checklist-profile versions for cycle-pinning
 * (Phase A.1), pins the equipment-group version (P1, 2026-05-02), records
 * CYCLE_STARTED, and updates FilterDetails.currentCycleId. No race lock —
 * uses an in-tx recheck against the previously-active cycle to prevent
 * concurrent double-start.
 */
import type { RequestContext } from '../../../types/context.js';
import { prisma } from '../../../lib/prisma.js';
import { auditLog } from '../../../lib/audit.js';
import { typedText } from '../../../lib/typed-text.js';
import { AppError } from '../../../lib/errors.js';
import { findExistingStartByClientOpId } from '../../../lib/idempotency.js';
import { validateOfflinePerformedAt, assertOfflineReplayPayload } from '../../../lib/offline-time-window.js';
import { computeChecksum } from '../helpers.js';
import {
  getFilter,
  resolveFilterProfile,
  validateBlockChange,
  getCleaningReasons,
} from '../filter-resolver.js';
import type { FilterOperationsService } from '../filter-operations.service.js';
import { getPendingEarlierPmTasks, applyPmSkips, MIN_SKIP_REASON } from '../../pm-schedules/pm-pending-tasks.js';
import { resolvePmReasonKeys } from '../../pm-schedules/pm-shared.js';
import { assertFilterOperable } from '../../assets/filter-workflow.js';
import { assertFilterNotRetired } from '../local-context.js';
import { assertAhusNotRunning, assertAhuNotRunningTx } from '../../ahu-state/ahu-running-gate.js';
import { assertFcrStartAllowed } from '../../fcr/fcr-cycle.js';

/** True when this cleaning reason is one of the configured PM reasons. */
async function isPmReasonKey(key: string): Promise<boolean> {
  const keys = await resolvePmReasonKeys();
  // No PM reasons configured => every reason counts as PM (legacy fallback,
  // matching resolvePmReasonKeys' contract used by the deviation sweep).
  return !keys || keys.has(key);
}
// Dynamically imported below (not statically) — replacement-schedule/service.ts
// statically imports FilterOperationsService and instantiates it at module top
// level, so a static import here creates an init-time circular-import cycle
// (start-cycle.ts is itself loaded via filter-operations.service.ts). Mirrors
// the existing `blockChangeService` dynamic import a few lines down.

/**
 * #eqpin (2026-07-04): decide the equipment-group binding + version pin to freeze
 * at cycle START. Pinning the version at start (rather than lazy-binding it at the
 * first instrument-readings submission, as advance() did) stops an admin edit to
 * instrument operating-ranges *mid-cycle* from changing the out-of-range
 * determination for an in-flight cycle — the pin exists precisely so mid-cycle
 * edits don't reach a running cycle (CLAUDE.md P1).
 *
 *   - explicit group supplied  → pin its version (caller has validated it's active).
 *   - no group, block has exactly ONE active group → bind + pin it at start (the
 *     common auto-resolve case that previously drifted).
 *   - no group, block has 0 or >1 active groups → leave unbound; advance() resolves
 *     later exactly as before (no-group → no readings; >1 → ambiguity error).
 *
 * Pure + exported so the pin-capture decision is unit-testable without a DB.
 */
export function resolveStartEquipmentGroupPin(
  explicitGroup: { id: string; version: number } | null,
  blockGroups: Array<{ id: string; version: number }>,
): { equipmentGroupId: string | null; equipmentGroupVersionPin: number | null } {
  if (explicitGroup) {
    return { equipmentGroupId: explicitGroup.id, equipmentGroupVersionPin: explicitGroup.version };
  }
  if (blockGroups.length === 1) {
    return { equipmentGroupId: blockGroups[0].id, equipmentGroupVersionPin: blockGroups[0].version };
  }
  return { equipmentGroupId: null, equipmentGroupVersionPin: null };
}

/** @param data - Validated by Fastify JSON schema before reaching this method */
export async function startCycleImpl(
  service: FilterOperationsService,
  ctx: RequestContext,
  filterId: string,
  data: any,
) {
  const { cleaningReasonKey, cleaningAreaId, equipmentGroupId } = data;
  // offlinePerformedAt: tablet wall-clock timestamp when the operator
  // physically performed the action offline. The tablet IS the source of
  // truth — that's the point of offline operation. But the server validates
  // the value (future-skew, max-staleness, replay-only) so a forged client
  // can't back-date forged audit records (audit 2026-05-04 fix — C2).
  // start-cycle has no prior cycle so cycleStartedAt is omitted.
  // A request presenting the replay grant must look like a replay (2026-09-25).
  assertOfflineReplayPayload(ctx.isOfflineReplay === true, data);
  // Gates skipped because this is a replay — recorded on the CYCLE_STARTED
  // event + audit row, never silent.
  const replayExemptGates: string[] = ctx.isOfflineReplay ? ['REAUTH'] : [];
  const offlineTime = validateOfflinePerformedAt(data.offlinePerformedAt, {
    isReplay: ctx.isOfflineReplay === true,
  });
  // Idempotent replay: if this clientOpId was already used to start a cycle,
  // return current state instead of creating a duplicate cycle. Scoped to
  // CYCLE_STARTED events only (audit §1.10) so replays from non-start ops
  // sharing the same UUID don't accidentally short-circuit a legitimate start.
  const clientOpId: string | null = data.clientOpId ?? null;
  if (clientOpId && await findExistingStartByClientOpId(filterId, clientOpId)) {
    return service.getCurrentState(ctx, filterId);
  }
  // Stored as typed, trimmed (DECISIONS #83).
  const cleaningJustification = typeof data.cleaningJustification === "string" ? typedText(data.cleaningJustification) : data.cleaningJustification;

  const filter = await getFilter(filterId, ctx);

  // Filter creation workflow gate (2026-09-04). This path loads via getFilter()
  // rather than loadLocalContext(), so it needs its own assertion — see the
  // comment in local-context.ts for why the gate is not inside getFilter().
  const { approvalStatus, isActive } = (await prisma.assetInstance.findUnique({
    where: { id: filterId }, select: { approvalStatus: true, isActive: true },
  })) ?? { approvalStatus: null, isActive: null };
  assertFilterOperable(approvalStatus, filter.name);
  // Audit 2026-09-24 (C-F2): no cycle on a retired filter (see local-context.ts).
  assertFilterNotRetired(filter.currentLifecycleState, isActive, filter.name);
  // "AHU is ON" (2026-12-01): refused online (the route asked first, before the
  // signature); an offline replay is applied and records AHU_RUNNING. Checked
  // again in the transaction below, under a share lock on the AHU row.
  await assertAhusNotRunning([filterId], { isOfflineReplay: ctx.isOfflineReplay === true, replayExemptGates });

  const resolvedProfileIdForCycle = await resolveFilterProfile(filter);
  if (!resolvedProfileIdForCycle) throw new AppError(400, 'NO_PROFILE', 'Filter has no assigned profile');

  if (filter.currentCycleId) {
    const activeCycle = await prisma.cleaningCycle.findFirst({
      where: { id: filter.currentCycleId, status: 'IN_PROGRESS' },
    });
    if (activeCycle) throw new AppError(409, 'CYCLE_ACTIVE', 'Filter already has an active cleaning cycle');
  }

  // AHU overdue-replacement gate (2026-07-16). A filter under an AHU with an
  // overdue (MISSED) replacement entry cannot START a new cleaning cycle until it
  // is replaced — it is due to be physically swapped out. Offline replay is EXEMPT
  // (mirrors validateBlockChange): the offline client already gated this at scan
  // time, and re-checking on replay could strand a legitimately-queued start. The
  // online start is authoritative here.
  {
    const { isFilterBlockedForCleaning } = await import('../../replacement-schedule/service.js');
    if (await isFilterBlockedForCleaning(filterId)) {
      if (!ctx.isOfflineReplay) {
        throw new AppError(409, 'AHU_REPLACEMENT_OVERDUE',
          'This filter’s AHU has an overdue replacement. Replace the filter before starting a cleaning cycle.');
      }
      replayExemptGates.push('AHU_REPLACEMENT_OVERDUE');
    }
  }

  // Validate cross-block (must be before cycle creation). Mode-aware (CONFIRM vs
  // APPROVAL) and online-only — validateBlockChange auto-passes offline replays so a
  // queued offline start syncs rather than stranding the rest of the cycle's ops.
  const blockClearance = await validateBlockChange(filterId, cleaningAreaId, ctx, data.acknowledgeBlockChange === true, data.blockChangeReason);
  if (blockClearance.replayExempt) replayExemptGates.push('BLOCK_CHANGE');

  const reasons = await getCleaningReasons(resolvedProfileIdForCycle);
  if (!cleaningReasonKey) {
    throw new AppError(400, 'REASON_REQUIRED', 'Cleaning reason is required');
  }
  const reason = reasons.find((r: any) => r.key === cleaningReasonKey);

  // ── Previous scheduled PM still outstanding? ───────────────────────────────
  //
  // PM tasks stack: an unmet March visit does not stop April's appearing. Left
  // alone, the April cleaning would ALSO silently credit March, because
  // pm-due-tasks.ts gives a closed window no upper bound — a PM recorded as
  // performed on a day nobody performed it. So a PM-reason cleaning on an AHU
  // that still owes an earlier PM is refused until the operator says, per task,
  // why that one was not done.
  //
  // Scope, deliberately narrow:
  //   * only PM-reason cleanings are gated — a breakdown clean neither satisfies
  //     nor is blocked by a PM task;
  //   * offline replay is EXEMPT (like the replacement gate above): the tablet
  //     asked at scan time from its cached pending-task map and the answers ride
  //     in the queued payload, so re-asking on replay would strand the op;
  //   * asked once per AHU, not once per tag — the first item of a 50-tag batch
  //     writes the write-offs, after which nothing is outstanding.
  const pmSkipsRaw = Array.isArray(data.pmSkips) ? data.pmSkips : [];
  let pmSkipsToApply: Array<{ entryId: string; reason: string }> = [];
  let pmPendingForSkips: Awaited<ReturnType<typeof getPendingEarlierPmTasks>> = [];

  if (await isPmReasonKey(cleaningReasonKey)) {
    const pending = await getPendingEarlierPmTasks(filterId);
    if (pending.length > 0) {
      const given = new Map<string, string>();
      for (const s of pmSkipsRaw) {
        if (s && typeof s.entryId === 'string' && typeof s.reason === 'string') {
          given.set(s.entryId, s.reason.trim());
        }
      }
      const unanswered = pending.filter(
        (t) => !given.has(t.entryId) || (given.get(t.entryId) ?? '').length < MIN_SKIP_REASON,
      );
      if (unanswered.length > 0 && !ctx.isOfflineReplay) {
        // 409 carries the full list so the client can render the dialog without
        // a second round trip.
        throw new AppError(
          409,
          'PM_PREVIOUS_TASK_PENDING',
          `An earlier scheduled PM for "${pending[0].ahuName}" was not carried out. ` +
            `Give a reason for each outstanding visit before starting this cleaning.`,
          { pendingPmTasks: pending, minReasonLength: MIN_SKIP_REASON },
        );
      }
      // 2026-09-25: the replay is exempt from being ASKED, but the answers the
      // tablet collected at scan time ride in the payload and must be applied —
      // this whole block used to be skipped on replay, so every offline
      // write-off was silently dropped and the cleaning then credited the
      // missed visit (the exact false record the gate exists to prevent). A
      // visit the tablet could not ask about (newly overdue since its last
      // cache refresh) is recorded as an exempted gate, not written off.
      if (unanswered.length > 0) replayExemptGates.push('MISSED_PM');
      const answered = pending.filter((t) => (given.get(t.entryId) ?? '').length >= MIN_SKIP_REASON);
      pmPendingForSkips = answered;
      pmSkipsToApply = answered.map((t) => ({ entryId: t.entryId, reason: given.get(t.entryId)! }));
    }
  }

  if (!reason) throw new AppError(400, 'INVALID_REASON', `Invalid cleaning reason: ${cleaningReasonKey}`);
  // The FCR reason (D3, 2026-12-01) is for a filter on an open, approved FCR:
  // 400 FCR_TASK_REQUIRED online; a replay starts unlinked, recorded. The item is
  // read again in the transaction, where the cycle is linked to it.
  const fcrStart = await assertFcrStartAllowed(filterId, cleaningReasonKey, { isReplay: ctx.isOfflineReplay === true });
  if (fcrStart?.replayExempt && !replayExemptGates.includes('FCR_TASK_REQUIRED')) replayExemptGates.push('FCR_TASK_REQUIRED');
  if (reason.requiresJustification && (!cleaningJustification || cleaningJustification.length < 10)) {
    throw new AppError(400, 'JUSTIFICATION_REQUIRED', 'Justification required (min 10 characters) for this cleaning reason');
  }
  // Only a reason that requires a justification records one (D03-07, 2026-10-22).
  // A text typed for such a reason and then sent with another one was stored on
  // the cycle and its CYCLE_STARTED event — a justification nobody gave for
  // this start, and possibly below the 10-character minimum.
  const storedJustification = reason.requiresJustification ? cleaningJustification : null;
  const auditReason = [
    storedJustification || null,
    blockClearance.confirmed ? `Block change: ${blockClearance.confirmed.reason}` : null,
  ].filter(Boolean).join(' — ');

  const prevCycleCount = await prisma.cleaningCycle.count({ where: { filterId } });
  const seq = prevCycleCount + 1;
  // The server-local day (a cycle started at 02:00 in India was coded with
  // yesterday's UTC date until 2026-10-24).
  const now = new Date();
  const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  // 2026-05-21: don't slice the filter name. Pre-fix truncated to 10 chars,
  // which collided across filters whose names share a 10-char prefix
  // (e.g. `L1/AHu-01/00` and `L1/AHu-01/02` both truncated to `L1/AHu-01/`),
  // failing start-cycle with "Unique constraint failed on (cycle_code)".
  // cycle_code column is varchar(100); pass the full name and let the
  // column cap us if anyone names a filter longer than ~85 chars.
  const filterNameForCode = (filter.name ?? filterId.slice(0, 8)).replace(/\s+/g, '');
  const cycleCode = `CC-${filterNameForCode}-${String(seq).padStart(3, '0')}-${dateStr}`;

  // Resolve to cleaning profile — could be a FilterProfile ID or a CleaningProfile ID directly
  const fp = await prisma.filterProfile.findUnique({ where: { id: resolvedProfileIdForCycle } });
  const cleaningProfileIdForCycle = fp ? fp.cleaningProfileId : resolvedProfileIdForCycle;
  const cp = await prisma.filterCleaningProfile.findUnique({ where: { id: cleaningProfileIdForCycle } });
  if (cp && cp.status !== 'ACTIVE') {
    throw new AppError(400, 'PROFILE_DISABLED', `Cleaning profile "${cp.name}" is disabled. Contact admin to activate it.`);
  }

  // Phase A.1: snapshot the version of every ChecklistProfile referenced by
  // this pipeline at cycle start. From now on, this cycle resolves checklist
  // questions through these pinned versions — admin edits to a profile mid-cycle
  // will NOT change the questions or required-flags the operator sees.
  // Goes through the service.getProfilePipeline indirection so tests that
  // monkey-patch the spy still intercept.
  const pipelineForPins = await (service as any).getProfilePipeline(resolvedProfileIdForCycle, false);
  const checklistProfileIdsInPipeline: string[] = pipelineForPins
    ? [...new Set(
        pipelineForPins.stages
          .filter((s: any) => s.nodeType === 'CHECKLIST')
          .map((s: any) => s.configuration?.checklistProfileId)
          .filter(Boolean) as string[],
      )]
    : [];
  const checklistVersionPins: Record<string, number> = {};
  if (checklistProfileIdsInPipeline.length > 0) {
    const profilesForPins = await prisma.checklistProfile.findMany({
      where: { id: { in: checklistProfileIdsInPipeline } },
      select: { id: true, version: true },
    });
    for (const p of profilesForPins) {
      checklistVersionPins[p.id] = p.version;
    }
  }

  // Use transaction to prevent race conditions on double-start.
  //
  // Audit 2026-05-04 fix (api-core review C2): the previous in-tx `findUnique`
  // recheck did NOT acquire a row lock — two concurrent start-cycle requests
  // for the same filter could both clear the recheck and both insert. Switch
  // to `SELECT ... FOR UPDATE` so the second caller serializes behind the
  // first's commit and observes the new currentCycleId before its own check.
  // Mirrors the lock pattern used by advance/bypass/terminate via
  // lockAndVerifyFilterState() in ./locking.ts.
  const cycle = await prisma["$transaction"](async (tx) => {
    const lockedRows = await tx.$queryRaw<Array<{ current_cycle_id: string | null }>>`
      SELECT current_cycle_id
      FROM filter_details
      WHERE asset_instance_id = ${filterId}::uuid
      FOR UPDATE
    `;
    const lockedCurrentCycleId = lockedRows[0]?.current_cycle_id ?? null;
    if (lockedCurrentCycleId) {
      const active = await tx.cleaningCycle.findFirst({ where: { id: lockedCurrentCycleId, status: 'IN_PROGRESS' } });
      if (active) throw new AppError(409, 'CYCLE_ACTIVE', 'Filter already has an active cleaning cycle');
    }

    // "AHU is ON", under a SHARE lock on the AHU row: an approval switching the
    // AHU ON takes FOR UPDATE on it, so the two serialise — under the REFUSE
    // policy no cycle can start beside an ON approval (ahu-running-gate.ts).
    await assertAhuNotRunningTx(tx, filterId, { isOfflineReplay: ctx.isOfflineReplay === true, replayExemptGates });
    // The FCR item this cleaning is for, read in this transaction (another
    // cleaning may have just finished the item's part for this filter).
    const fcrLink = fcrStart
      ? await assertFcrStartAllowed(filterId, cleaningReasonKey, { db: tx, isReplay: ctx.isOfflineReplay === true })
      : null;
    if (fcrLink?.replayExempt && !replayExemptGates.includes('FCR_TASK_REQUIRED')) replayExemptGates.push('FCR_TASK_REQUIRED');
    const fcrItemId = fcrLink?.fcrItemId ?? null;

    // Spend the block-change approval under the same lock as the cycle insert.
    // An approval is single-use: before this, hasApproval() only ever READ the
    // row and nothing ever set it EXPIRED, so one approval was a permanent,
    // unlimited licence to clean that filter in that block (and the operator-set
    // `autoExpireHours` did nothing). The tx-aware consume helper was written for
    // exactly this in 2026-05-05 and was never wired up.
    //
    // A 0-row consume means another start took the same approval between
    // validateBlockChange's read and this lock — that caller won the race, so
    // this one is simply not approved.
    if (blockClearance.consumeApproval) {
      const { blockChangeService } = await import('../../block-change-requests/block-change.service.js');
      const consumed = await blockChangeService.consumeApprovalTx(
        tx, blockClearance.consumeApproval.filterId, blockClearance.consumeApproval.toBlockId,
      );
      if (consumed === 0) {
        throw new AppError(409, 'BLOCK_CHANGE_REQUIRED',
          'The block-change approval for this filter has already been used. Request approval again to clean it in this block.');
      }
    }

    // Validate equipment group if provided. P1 (2026-05-02): also capture the
    // group's current version so the cycle pins it at start. Reading validation
    // later reads operating-range from the pinned EquipmentGroupVersion
    // snapshot, NOT the live group, so admin edits to ranges mid-cycle don't
    // reach the in-flight cycle. #eqpin (2026-07-04): also pin the common case
    // where no group was passed but the block has exactly one active group —
    // previously that stayed null and lazy-bound to the LIVE version at the
    // first readings advance, drifting if the group was edited in between.
    let explicitGroup: { id: string; version: number } | null = null;
    if (equipmentGroupId) {
      explicitGroup = await tx.equipmentGroup.findFirst({
        where: { id: equipmentGroupId, isActive: true },
        select: { id: true, version: true },
      });
      if (!explicitGroup) throw new AppError(400, 'INVALID_EQUIPMENT_GROUP', 'Equipment group not found or inactive');
    }
    // Only resolve the block's active groups when we need to (no explicit group +
    // a known block). Matches advance()'s auto-resolve: bind only when EXACTLY one.
    const blockGroups = (!equipmentGroupId && cleaningAreaId)
      ? await tx.equipmentGroup.findMany({
          where: { blockId: cleaningAreaId, isActive: true },
          select: { id: true, version: true },
        })
      : [];
    const { equipmentGroupId: boundEquipmentGroupId, equipmentGroupVersionPin } =
      resolveStartEquipmentGroupPin(explicitGroup, blockGroups);

    // Write off the outstanding earlier PMs inside the SAME transaction as the
    // cycle they are being written off for. If the cycle fails to start, the
    // write-offs roll back with it — a reason recorded against a cleaning that
    // never happened would be a phantom justification, and the tasks would have
    // silently vanished from the operator's list.
    if (pmSkipsToApply.length > 0) {
      await applyPmSkips(pmSkipsToApply, pmPendingForSkips, {
        userSub: ctx.userSub,
        userId: ctx.userId,
        userRole: ctx.userRole,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      }, tx);
    }

    const newCycle = await tx.cleaningCycle.create({
      data: {
        cycleCode, filterId,
        // Pre-existing latent bug caught during P1 verification (2026-05-02):
        // cleaning_cycles.profile_id FKs to filter_cleaning_profiles.id, NOT
        // filter_profiles.id. resolveFilterProfile() can return either depending
        // on whether the filter has a FilterDetails.filter_profile_id binding
        // (returns FilterProfile id) or only a config-based rule (which
        // *might* return a CleaningProfile id directly). Storing the
        // FilterProfile id here triggers the FK violation. cleaningProfileIdForCycle
        // (computed at line 820) already resolves to the CleaningProfile id in both
        // cases — use that. Latent until now because no FilterDetails-bound cycle
        // had ever been started in this DB.
        profileId: cleaningProfileIdForCycle,
        profileVersion: cp?.version ?? 1,
        checklistVersionPins: checklistVersionPins as any,
        sequenceNumber: seq, cleaningReasonKey,
        cleaningReasonLabel: reason.name,
        cleaningJustification: storedJustification ?? null,
        cleaningAreaId: cleaningAreaId ?? null,
        equipmentGroupId: boundEquipmentGroupId, // #eqpin: block's sole group auto-bound at start
        equipmentGroupVersionPin, // P1: version frozen at start (null only when no group resolvable)
        fcrItemId, // FCR task this cleaning is for (2026-12-01), null otherwise
        ...(offlineTime && { startedAt: offlineTime }),
      },
    });

    await tx.filterEvent.create({
      data: {
        filterId, cycleId: newCycle.id, eventType: 'CYCLE_STARTED',
        performedBy: ctx.userSub, cleaningAreaId: cleaningAreaId ?? null,
        attributes: {
          cleaningReasonKey, cleaningReasonLabel: reason.name,
          ...(clientOpId ? { clientOpId } : {}),
          // 2026-12-01: the reason the operator gave for cleaning it in another block (CONFIRM mode).
          ...(blockClearance.confirmed ? { blockChangeReason: blockClearance.confirmed.reason } : {}),
          ...(fcrItemId ? { fcrItemId } : {}),
          // 2026-09-25: which gates this replay skipped (REAUTH, BLOCK_CHANGE,
          // AHU_REPLACEMENT_OVERDUE, MISSED_PM) — visible, not silent.
          ...(replayExemptGates.length ? { replayExemptGates } : {}),
          // 2026-12-14 (LOG-11): the time of this step came from the tablet's queue,
          // so the Cleaning Record can show "Entered late" (lib/late-entry.ts).
          ...(offlineTime ? { __offlineReplay: true } : {}),
        },
        remarks: storedJustification ?? null,
        checksum: computeChecksum({ filterId, cycleId: newCycle.id, eventType: 'CYCLE_STARTED', performedBy: ctx.userSub }),
        ipAddress: ctx.ipAddress, telemetrySnapshot: {},
        ...(offlineTime && { performedAt: offlineTime }),
      },
    });

    // currentCycleId moved to FilterDetails (Step 6).
    // Reset currentLifecycleState too: a prior cycle may have left it in the
    // terminal CLEANING_CYCLE_COMPLETED state (2026-06-02), which would
    // otherwise display until the first advance sets the real first stage.
    await tx.filterDetails.upsert({
      where: { assetInstanceId: filterId },
      update: { currentCycleId: newCycle.id, currentLifecycleState: null },
      create: { assetInstanceId: filterId, currentCycleId: newCycle.id },
    });

    // Audit §1.1 (2026-05-16): audit-write must share the business tx so
    // a partial failure either rolls back the cycle creation OR is
    // re-attempted as a unit. Standalone (post-commit) writes left state
    // changed with no audit record on transient failures — § 11.10(e)
    // violation.
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole, action: 'CYCLE_STARTED',
      targetType: 'cleaning_cycle', targetId: newCycle.id,
      // 2026-05-20 fix: include filterName + cleaningReasonLabel so the
      // audit template "Cleaning cycle started for filter \"{targetName}\"
      // with reason \"{reason}\" by {actor}" renders with real values.
      // Pre-fix afterValue had only {cycleCode, cleaningReasonKey, filterId}
      // — both {targetName} and {reason} placeholders fell through to empty
      // / literal text on the audit-trail page.
      afterValue: {
        cycleCode,
        cleaningReasonKey,
        cleaningReasonLabel: reason.name,
        filterId,
        filterName: filter.name,
        ...(blockClearance.confirmed ? { blockChange: blockClearance.confirmed } : {}),
        ...(fcrItemId ? { fcrItemId } : {}),
        ...(replayExemptGates.length ? { offlineReplay: true, replayExemptGates } : {}),
      },
      // What the operator typed, in the row's own reason column (2026-12-01;
      // recorded nowhere on this row before): the justification, when this
      // cleaning reason asks for one, and the reason for cleaning in another
      // block (CONFIRM mode), labelled, when they gave one.
      ...(auditReason ? { reason: auditReason } : {}),
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
    }, tx);

    return newCycle;
  });

  return cycle;
}
