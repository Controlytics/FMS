/**
 * Filter Operations — terminateCycle() implementation.
 *
 * Extracted byte-for-byte from filter-operations.service.ts. The orchestrator
 * (FilterOperationsService.terminateCycle) is now a thin forward to this
 * function. Pure module-decomposition move; no behavioral changes.
 */
import type { RequestContext } from '../../../types/context.js';
import { prisma } from '../../../lib/prisma.js';
import { auditLog } from '../../../lib/audit.js';
import { typedText } from '../../../lib/typed-text.js';
import { findExistingByClientOpId, findExistingByClientOpIdInLatestCycle, withClientOpId } from '../../../lib/idempotency.js';
import { validateOfflinePerformedAt, assertOfflineReplayPayload, latestEventAt } from '../../../lib/offline-time-window.js';
import { loadLocalContext, throwIfFailed } from '../local-context.js';
import * as executor from '@digilog/shared';
import { computeChecksum } from '../helpers.js';
import { lockAndVerifyFilterState } from './locking.js';
import type { FilterOperationsService } from '../filter-operations.service.js';
import { assertAhusNotRunning, assertAhuNotRunningTx } from '../../ahu-state/ahu-running-gate.js';
import { supersedeOrphanedApprovalsTx } from '../../stage-approvals/supersede.js';

export async function terminateCycleImpl(
  service: FilterOperationsService,
  ctx: RequestContext,
  filterId: string,
  data: { justification: string; clientOpId?: string; tapeVersion?: number; offlinePerformedAt?: string },
) {
  const clientOpId: string | null = data.clientOpId ?? null;
  // A request presenting the replay grant must look like a replay (2026-09-25).
  assertOfflineReplayPayload(ctx.isOfflineReplay === true, data);
  const replayExemptGates: string[] = ctx.isOfflineReplay ? ['REAUTH'] : [];

  // Stored as typed, trimmed (DECISIONS #83).
  const justification = typeof data.justification === 'string'
    ? typedText(data.justification)
    : '';

  // Phase 8.5 Commit 3: drop pure guards through the shared executor.
  const { ctx: localCtx, filterCurrentCycleId, rawCycle: cycle } = await loadLocalContext(filterId, ctx);

  // Cycle-scoped clientOpId dedup (audit §1.10): a terminate replay on the
  // same cycle returns current state; the same opId from a prior cycle
  // cannot collide. F15 (2026-09-25): runs BEFORE assertCycleActive — the
  // retry of the terminate that ENDED the cycle has no current cycle any more
  // and used to answer NO_CYCLE, so the tablet told the operator their
  // termination "no longer applies" when it had been recorded.
  if (clientOpId) {
    const seen = filterCurrentCycleId
      ? await findExistingByClientOpId(filterId, clientOpId, filterCurrentCycleId)
      : await findExistingByClientOpIdInLatestCycle(filterId, clientOpId);
    if (seen) return service.getCurrentState(ctx, filterId);
  }
  // "AHU is ON" (2026-12-01): refused online (the route asked first, before the
  // signature); an offline replay is applied and records AHU_RUNNING. After the
  // dedup above, so a retried op that was already recorded still answers success.
  await assertAhusNotRunning([filterId], { isOfflineReplay: ctx.isOfflineReplay === true, replayExemptGates });
  throwIfFailed(executor.assertCycleActive(localCtx));

  // Audit 2026-05-04 fix C2 parity: validate offlinePerformedAt with
  // cycle.startedAt floor (terminate inherits the floor from the cycle
  // it's terminating).
  const offlineTime = validateOfflinePerformedAt(data.offlinePerformedAt, {
    isReplay: ctx.isOfflineReplay === true,
    cycleStartedAt: cycle?.startedAt ?? null,
    // C-F10 (2026-09-25): not earlier than the cycle's latest recorded event.
    previousEventAt: latestEventAt(localCtx.events),
  });

  throwIfFailed(executor.assertTapeVersionFresh(localCtx, data.tapeVersion));
  throwIfFailed(
    executor.assertJustificationValid(localCtx, justification, { kind: 'terminate' }),
  );

  // Phase 8.7 follow-up: snapshot the pre-lock state so the in-txn recheck can
  // detect a concurrent operator who advanced the filter or terminated/restarted
  // its cycle between loadLocalContext() and the row lock acquiring.
  const fromState = localCtx.filter.currentLifecycleState;

  await prisma.$transaction(async (tx) => {
    // Phase 8.7 follow-up: SELECT FOR UPDATE row lock — mirrors the advance()
    // pattern. Without this the audit-flagged race
    // (AUDIT-2026-05-02-concurrent-operator.md lines 83-87) lets two
    // concurrent terminate calls both succeed, or lets a terminate win against
    // an in-flight advance that already swapped the cycle.
    await lockAndVerifyFilterState(tx, filterId, fromState, filterCurrentCycleId);

    // AHU ON/OFF, repeated in the transaction (2026-12-02): the pre-check ran
    // before the signature; an ON approval that landed since is caught here, under
    // a share lock on the AHU row (lock order: the filter row above, then the AHU,
    // then the audit chain). Online only: an offline replay is exempt from the
    // gate, and what it skipped was recorded by the pre-check (the replay's event
    // attributes and checksum are fixed before this transaction).
    if (ctx.isOfflineReplay !== true) await assertAhuNotRunningTx(tx, filterId);

    // F-06 fix (2026-05-25 DB audit): TERMINATED cycles should set
    // terminated_at, not just completed_at. Pre-fix, terminated_at stayed
    // NULL for any cycle terminated via the app, which made it impossible
    // to distinguish "completed successfully" from "terminated mid-cycle"
    // in the cleaning_cycles table without joining filter_events. Now both
    // columns are written and the column name matches the cycle status.
    const terminatedAt = new Date();
    // terminationReason = the operator's justification (2026-12-01). It was
    // never set by an operator terminate, so the cycle screen's "Termination
    // reason" box never showed. The column also carries the codes RETIRED /
    // REPLACED (retire / replace mid-cycle); every reader treats only those two
    // values as codes and shows anything else as text, and a justification
    // (>= 10 characters) can never equal either of them.
    await tx.cleaningCycle.update({
      where: { id: filterCurrentCycleId! },
      data: { status: 'TERMINATED', completedAt: terminatedAt, terminatedAt, terminationReason: justification || null },
    });
    // currentCycleId + currentLifecycleState moved to FilterDetails (Step 6).
    await tx.filterDetails.update({
      where: { assetInstanceId: filterId },
      data: { currentCycleId: null, currentLifecycleState: null },
    });
    // The ended cycle's still-PENDING stage approvals can never be decided now:
    // closed here, by this write, in its transaction (stage-approvals/supersede.ts,
    // 2026-12-02).
    await supersedeOrphanedApprovalsTx(tx, [filterId], ctx);
    const eventData = {
      filterId, cycleId: filterCurrentCycleId!, eventType: 'CYCLE_TERMINATED' as const,
      performedBy: ctx.userSub,
      attributes: withClientOpId({
        justification, ...(replayExemptGates.length ? { replayExemptGates } : {}),
        // 2026-12-14 (LOG-11): time from the tablet's queue (lib/late-entry.ts).
        ...(offlineTime ? { __offlineReplay: true } : {}),
      }, clientOpId),
      remarks: justification,
    };
    await tx.filterEvent.create({
      data: {
        ...eventData,
        checksum: computeChecksum(eventData),
        ipAddress: ctx.ipAddress,
        telemetrySnapshot: {},
        ...(offlineTime ? { performedAt: offlineTime } : {}),
      },
    });

    // Audit §1.1 (2026-05-16): audit-write inside business tx.
    await auditLog({
      userId: ctx.userId, userRole: ctx.userRole, action: 'CYCLE_TERMINATED',
      targetType: 'filter', targetId: filterId,
      afterValue: {
        cycleId: filterCurrentCycleId, justification,
        ...(replayExemptGates.length ? { offlineReplay: true, replayExemptGates } : {}),
      },
      // The typed justification in the row's own reason column (2026-12-01).
      ...(justification ? { reason: justification } : {}),
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
    }, tx);
  });

  return service.getCurrentState(ctx, filterId);
}
