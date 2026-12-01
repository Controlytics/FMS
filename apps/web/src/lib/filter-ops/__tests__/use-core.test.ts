import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

/**
 * Tests for useFilterOperationsCore — the headless hook that owns dialog
 * state + executeOrQueue orchestration for the cleaning-cycle workflow.
 *
 * Day 1 baseline asserts (commit `98b6b6c`):
 *   1. advance() that produces no checklist gate leaves dialogState idle.
 *   2. advance() that produces a checklist gate dispatches open_checklist.
 *   3. submitChecklist() with empty remainingBatch closes the dialog.
 *   4. submitChecklist() with remainingBatch pops the next pending filter
 *      (D1 batch fix: pre-fix the loop dropped subsequent filters silently).
 *   5. REAUTH errors PROPAGATE — the hook does not swallow (D6 contract).
 *   6. OFFLINE_CACHE_RECOMPUTE_FAILED PROPAGATES (D3b contract).
 *
 * Day 3 additions (this commit):
 *   7. advance() forwards the full payload — cleaningAreaId, equipmentGroupId,
 *      instrumentReadings, dryerAction, dryerDurationMinutes.
 *   8. advance() offline calls recomputeAndCacheFilterState with
 *      cycleStarted=false so the cache row reflects the new stage.
 *   9. advance() forwards the reauth password to executeOrQueue.
 *  10. startAndAdvance() posts via 'start-and-advance' op type.
 *  11. startAndAdvance() offline calls recomputeAndCacheFilterState with
 *      cycleStarted=true so the cache row gets the cycle stub.
 *  12. startAndAdvance() dispatches open_checklist when the post-advance
 *      tape carries a SUBMIT_CHECKLIST action.
 *  13. submitChecklist() offline clears pendingChecklist + re-derives tape on
 *      the cache row (21 CFR — without this the next gate sees the stale
 *      pending payload and refuses to advance).
 *  14. submitChecklist() offline cache-clear failure is swallowed and does
 *      NOT cause the hook to throw OFFLINE_CACHE_RECOMPUTE_FAILED (matches
 *      legacy try/catch behaviour at mobile-operations.tsx:1397-1415).
 */

// ── Hoisted mocks ─────────────────────────────────────────────────────────
const {
  mockExecuteOrQueue,
  mockResolvePending,
  mockFindNext,
  mockGetCurrentActions,
  mockRecomputeCache,
  mockAppendCompletion,
  mockGetCachedData,
  mockCacheData,
  mockClearCycle,
  mockResolveForTarget,
  mockCacheServerState,
  mockRefuseAhuRunning,
  onlineRef,
} = vi.hoisted(() => ({
  mockExecuteOrQueue: vi.fn(),
  mockResolvePending: vi.fn(),
  mockFindNext: vi.fn(),
  mockGetCurrentActions: vi.fn(),
  mockRecomputeCache: vi.fn(),
  mockAppendCompletion: vi.fn(),
  mockGetCachedData: vi.fn(),
  mockCacheData: vi.fn(),
  mockClearCycle: vi.fn(),
  mockResolveForTarget: vi.fn(),
  mockCacheServerState: vi.fn(),
  // "AHU is ON" offline check (2026-12-01): resolves (no AHU ON) unless a test says otherwise.
  mockRefuseAhuRunning: vi.fn(),
  // Dialog-first deferral is online-only. Default false → every pre-2026-07-16
  // test below exercises the legacy advance-then-dialog path unchanged.
  onlineRef: { current: false },
}));

vi.mock('../../../hooks/use-offline', () => ({
  useOffline: () => ({ executeOrQueue: mockExecuteOrQueue, online: onlineRef.current }),
}));

vi.mock('../resolve-pending-checklist', () => ({
  resolvePendingChecklistDialog: mockResolvePending,
  resolveChecklistForTargetStage: mockResolveForTarget,
}));

vi.mock('../next-pending-checklist', () => ({
  findNextPendingChecklist: mockFindNext,
}));

vi.mock('@/lib/action-tape', () => ({
  getCurrentActions: mockGetCurrentActions,
}));

vi.mock('@/lib/offline-cache', () => ({
  recomputeAndCacheFilterState: mockRecomputeCache,
  appendChecklistCompletion: mockAppendCompletion,
  cacheServerStateResponse: mockCacheServerState,
}));

vi.mock('@/lib/offline-store', () => ({
  getCachedData: mockGetCachedData,
  cacheData: mockCacheData,
  clearOfflineCycleId: mockClearCycle,
  OFFLINE_TTL_MS: 86_400_000,
}));

vi.mock('@/lib/ahu-running-cache', () => ({
  refuseOfflineIfAhuRunning: mockRefuseAhuRunning,
}));

import { useFilterOperationsCore } from '../use-core';
import { ahuRunningError } from '@/lib/ahu-running-events';

describe('useFilterOperationsCore — Day 1 baseline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteOrQueue.mockResolvedValue({ executed: true, result: { actions: [] } });
    mockResolvePending.mockResolvedValue(null);
    mockFindNext.mockResolvedValue(null);
    mockRecomputeCache.mockResolvedValue(undefined);
    mockAppendCompletion.mockResolvedValue(undefined);
    mockGetCachedData.mockResolvedValue({});
    mockCacheData.mockResolvedValue(undefined);
    mockGetCurrentActions.mockResolvedValue([]);
    mockResolveForTarget.mockResolvedValue([]);
    mockCacheServerState.mockResolvedValue(undefined);
    onlineRef.current = false;
  });

  it('starts with dialogState.kind === "none"', () => {
    const { result } = renderHook(() => useFilterOperationsCore());
    expect(result.current.dialogState.kind).toBe('none');
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('advance() with no pending checklist leaves dialogState idle', async () => {
    mockResolvePending.mockResolvedValue(null);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_IN',
      });
    });

    expect(result.current.dialogState.kind).toBe('none');
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance',
      'f1',
      'F-1',
      expect.objectContaining({ targetState: 'WASH_IN' }),
      'WASH_IN',
      undefined,
    );
  });

  it('advance() with a pending checklist dispatches open_checklist', async () => {
    mockResolvePending.mockResolvedValue([
      { id: 'cl1', questions: [{ id: 'q1', text: 'OK?', type: 'YES_NO' }] },
    ]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_OUT',
      });
    });

    expect(result.current.dialogState.kind).toBe('awaiting_checklist');
    if (result.current.dialogState.kind === 'awaiting_checklist') {
      expect(result.current.dialogState.filterId).toBe('f1');
      expect(result.current.dialogState.filterName).toBe('F-1');
      expect(result.current.dialogState.checklists).toHaveLength(1);
    }
  });

  it('submitChecklist() with empty remainingBatch closes the dialog', async () => {
    mockResolvePending.mockResolvedValueOnce([{ id: 'cl1', questions: [] }]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_OUT',
      });
    });
    expect(result.current.dialogState.kind).toBe('awaiting_checklist');

    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f1',
        filterName: 'F-1',
        answers: { q1: 'YES' },
      });
    });
    expect(result.current.dialogState.kind).toBe('none');
  });

  it('submitChecklist() walks remainingBatch and opens dialog for next pending filter (D1 batch fix)', async () => {
    mockResolvePending.mockResolvedValueOnce([{ id: 'cl-f1', questions: [] }]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_OUT',
        batchRemainder: [
          { filterId: 'f2', filterName: 'F-2' },
          { filterId: 'f3', filterName: 'F-3' },
        ],
      });
    });
    expect(result.current.dialogState.kind).toBe('awaiting_checklist');

    mockFindNext.mockResolvedValueOnce({
      item: { filterId: 'f2', filterName: 'F-2' },
      checklists: [{ id: 'cl-f2', questions: [] }],
      remaining: [{ filterId: 'f3', filterName: 'F-3' }],
    });

    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f1',
        filterName: 'F-1',
        answers: { q1: 'YES' },
      });
    });

    expect(result.current.dialogState.kind).toBe('awaiting_checklist');
    if (result.current.dialogState.kind === 'awaiting_checklist') {
      expect(result.current.dialogState.filterId).toBe('f2');
      expect(result.current.dialogState.remainingBatch).toEqual([
        { filterId: 'f3', filterName: 'F-3' },
      ]);
    }
  });

  it('submitChecklist() closes when findNextPendingChecklist returns null even with non-empty remainder', async () => {
    mockResolvePending.mockResolvedValueOnce([{ id: 'cl-f1', questions: [] }]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_OUT',
        batchRemainder: [{ filterId: 'f2', filterName: 'F-2' }],
      });
    });
    expect(result.current.dialogState.kind).toBe('awaiting_checklist');

    mockFindNext.mockResolvedValueOnce(null);

    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f1',
        filterName: 'F-1',
        answers: {},
      });
    });
    expect(result.current.dialogState.kind).toBe('none');
  });

  it('advance() propagates REAUTH_REQUIRED (does NOT swallow into error state — D6 contract)', async () => {
    mockExecuteOrQueue.mockRejectedValueOnce({ error: 'REAUTH_REQUIRED', message: 'reauth' });

    const { result } = renderHook(() => useFilterOperationsCore());
    let thrown: unknown = null;
    await act(async () => {
      try {
        await result.current.advance({
          filterId: 'f1',
          filterName: 'F-1',
          targetState: 'WASH_IN',
        });
      } catch (e) {
        thrown = e;
      }
    });
    expect(thrown).toMatchObject({ error: 'REAUTH_REQUIRED' });
    expect(result.current.error).toBeNull();
  });

  it('advance() propagates REAUTH_FAILED', async () => {
    mockExecuteOrQueue.mockRejectedValueOnce({ error: 'REAUTH_FAILED', message: 'bad password' });

    const { result } = renderHook(() => useFilterOperationsCore());
    let thrown: unknown = null;
    await act(async () => {
      try {
        await result.current.advance({
          filterId: 'f1',
          filterName: 'F-1',
          targetState: 'WASH_IN',
        });
      } catch (e) {
        thrown = e;
      }
    });
    expect(thrown).toMatchObject({ error: 'REAUTH_FAILED' });
  });

  it('advance() propagates OFFLINE_CACHE_RECOMPUTE_FAILED (D3b contract)', async () => {
    const err = new Error('IDB write failed') as Error & { code?: string };
    err.code = 'OFFLINE_CACHE_RECOMPUTE_FAILED';
    mockExecuteOrQueue.mockRejectedValueOnce(err);

    const { result } = renderHook(() => useFilterOperationsCore());
    let thrown: unknown = null;
    await act(async () => {
      try {
        await result.current.advance({
          filterId: 'f1',
          filterName: 'F-1',
          targetState: 'WASH_IN',
        });
      } catch (e) {
        thrown = e;
      }
    });
    expect(thrown).toMatchObject({ code: 'OFFLINE_CACHE_RECOMPUTE_FAILED' });
  });

  it('advance() sets error state for generic non-special errors', async () => {
    mockExecuteOrQueue.mockRejectedValueOnce(new Error('Network timeout'));

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      try {
        await result.current.advance({
          filterId: 'f1',
          filterName: 'F-1',
          targetState: 'WASH_IN',
        });
      } catch {
        /* generic errors don't throw — they go to error state */
      }
    });
    expect(result.current.error).toBe('Network timeout');
  });

  it('clearError() resets the error state', async () => {
    mockExecuteOrQueue.mockRejectedValueOnce(new Error('boom'));

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      try {
        await result.current.advance({
          filterId: 'f1',
          filterName: 'F-1',
          targetState: 'WASH_IN',
        });
      } catch { /* */ }
    });
    expect(result.current.error).toBe('boom');

    act(() => result.current.clearError());
    expect(result.current.error).toBeNull();
  });
});

describe('useFilterOperationsCore — Day 3 extended handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteOrQueue.mockResolvedValue({ executed: true, result: { actions: [] } });
    mockResolvePending.mockResolvedValue(null);
    mockFindNext.mockResolvedValue(null);
    mockRecomputeCache.mockResolvedValue(undefined);
    mockAppendCompletion.mockResolvedValue(undefined);
    mockGetCachedData.mockResolvedValue({});
    mockCacheData.mockResolvedValue(undefined);
    mockGetCurrentActions.mockResolvedValue([]);
    mockResolveForTarget.mockResolvedValue([]);
    mockCacheServerState.mockResolvedValue(undefined);
    onlineRef.current = false;
  });

  it('advance() forwards the full payload (cleaningAreaId, equipmentGroupId, instrumentReadings, dryerAction)', async () => {
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'DRY_IN',
        cleaningAreaId: 'block-a',
        equipmentGroupId: 'eg-1',
        instrumentReadings: { 'inst-1': 25 },
        dryerAction: 'SUBMIT_READINGS',
        dryerDurationMinutes: 15,
        remarks: 'custom',
      });
    });

    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance',
      'f1',
      'F-1',
      expect.objectContaining({
        targetState: 'DRY_IN',
        cleaningAreaId: 'block-a',
        equipmentGroupId: 'eg-1',
        instrumentReadings: { 'inst-1': 25 },
        dryerAction: 'SUBMIT_READINGS',
        dryerDurationMinutes: 15,
        remarks: 'custom',
      }),
      'DRY_IN',
      undefined,
    );
  });

  it('advance() strips undefined keys from payload', async () => {
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_IN',
        // No cleaningAreaId / equipmentGroupId / etc.
      });
    });

    const sentPayload = mockExecuteOrQueue.mock.calls[0][3];
    expect(sentPayload).not.toHaveProperty('cleaningAreaId');
    expect(sentPayload).not.toHaveProperty('equipmentGroupId');
    expect(sentPayload).not.toHaveProperty('instrumentReadings');
    expect(sentPayload).not.toHaveProperty('dryerAction');
    expect(sentPayload).toHaveProperty('targetState', 'WASH_IN');
    // No generated remark any more (2026-12-01: stage remarks are mandatory and
    // the operator's own; the server refuses a stage write without one).
    expect(sentPayload).not.toHaveProperty('remarks');
  });

  it('advance() forwards reauth password', async () => {
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_IN',
        password: 'p@ss',
      });
    });

    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance',
      'f1',
      'F-1',
      expect.any(Object),
      'WASH_IN',
      'p@ss',
    );
  });

  it('advance() offline (executed=false) calls recomputeAndCacheFilterState with cycleStarted=false', async () => {
    mockExecuteOrQueue.mockResolvedValueOnce({ executed: false, result: undefined });

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_IN',
        cleaningAreaId: 'block-a',
      });
    });

    expect(mockRecomputeCache).toHaveBeenCalledWith('f1', 'WASH_IN', false, 'block-a');
  });

  it('advance() online (executed=true) does NOT call recomputeAndCacheFilterState', async () => {
    mockExecuteOrQueue.mockResolvedValueOnce({ executed: true, result: { actions: [] } });

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_IN',
      });
    });

    expect(mockRecomputeCache).not.toHaveBeenCalled();
  });

  it('startAndAdvance() posts via "start-and-advance" op type with compound payload', async () => {
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.startAndAdvance({
        filterId: 'f1',
        filterName: 'F-1',
        cyclePayload: { cleaningReasonKey: 'PERIODIC' },
        advancePayload: { targetState: 'WASH_IN' },
        targetState: 'WASH_IN',
        cleaningAreaId: 'block-a',
        password: 'p@ss',
      });
    });

    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'start-and-advance',
      'f1',
      'F-1',
      {
        cyclePayload: { cleaningReasonKey: 'PERIODIC' },
        advancePayload: { targetState: 'WASH_IN' },
      },
      'WASH_IN',
      'p@ss',
    );
  });

  it('startAndAdvance() offline calls recomputeAndCacheFilterState with cycleStarted=true', async () => {
    mockExecuteOrQueue.mockResolvedValueOnce({ executed: false, result: undefined });

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.startAndAdvance({
        filterId: 'f1',
        filterName: 'F-1',
        cyclePayload: {},
        advancePayload: {},
        targetState: 'WASH_IN',
        cleaningAreaId: 'block-a',
      });
    });

    expect(mockRecomputeCache).toHaveBeenCalledWith('f1', 'WASH_IN', true, 'block-a');
  });

  it('startAndAdvance() dispatches open_checklist when post-advance tape carries SUBMIT_CHECKLIST', async () => {
    mockResolvePending.mockResolvedValueOnce([
      { id: 'cl-f1', questions: [{ id: 'q1', text: 'OK?' }] },
    ]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.startAndAdvance({
        filterId: 'f1',
        filterName: 'F-1',
        cyclePayload: {},
        advancePayload: {},
        targetState: 'WASH_IN',
      });
    });

    expect(result.current.dialogState.kind).toBe('awaiting_checklist');
  });

  it('startAndAdvance() propagates REAUTH_REQUIRED', async () => {
    mockExecuteOrQueue.mockRejectedValueOnce({ error: 'REAUTH_REQUIRED', message: 'reauth' });

    const { result } = renderHook(() => useFilterOperationsCore());
    let thrown: unknown = null;
    await act(async () => {
      try {
        await result.current.startAndAdvance({
          filterId: 'f1',
          filterName: 'F-1',
          cyclePayload: {},
          advancePayload: {},
          targetState: 'WASH_IN',
        });
      } catch (e) { thrown = e; }
    });
    expect(thrown).toMatchObject({ error: 'REAUTH_REQUIRED' });
  });

  it('submitChecklist() offline clears pendingChecklist and re-derives nextAllowedStages + actions on cache row', async () => {
    mockResolvePending.mockResolvedValueOnce([{ id: 'cl-f1', questions: [] }]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_OUT',
      });
    });

    mockExecuteOrQueue.mockResolvedValueOnce({ executed: false });
    mockGetCachedData.mockResolvedValueOnce({ existing: 'data', pendingChecklist: [{ id: 'cl' }] });
    mockGetCurrentActions.mockResolvedValueOnce([
      { type: 'ADVANCE_TO_STAGE', params: { targetState: 'DRY_IN' } },
      { type: 'SET_DRYER_DURATION', params: { targetState: 'DRY_IN' } },
    ]);

    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f1',
        filterName: 'F-1',
        answers: { q1: 'YES' },
      });
    });

    // First cacheData call: cleared pendingChecklist
    expect(mockCacheData).toHaveBeenNthCalledWith(
      1,
      'filter-state-f1',
      expect.objectContaining({ pendingChecklist: [] }),
      expect.any(Number),
    );

    // Second cacheData call: nextAllowedStages + actions re-derived from tape
    expect(mockCacheData).toHaveBeenNthCalledWith(
      2,
      'filter-state-f1',
      expect.objectContaining({
        pendingChecklist: [],
        nextAllowedStages: ['DRY_IN', 'DRY_IN'],
        actions: expect.any(Array),
      }),
      expect.any(Number),
    );
  });

  it('submitChecklist() offline completes the cycle when the tape carries COMPLETE_CYCLE (terminal checklist)', async () => {
    mockResolvePending.mockResolvedValueOnce([{ id: 'cl-f1', questions: [] }]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'STORAGE_OUT' });
    });

    mockExecuteOrQueue.mockResolvedValueOnce({ executed: false });
    mockGetCachedData.mockResolvedValueOnce({ existing: 'data', currentState: 'STORAGE_OUT', currentCycle: { id: 'cyc-1' }, pendingChecklist: [{ id: 'cl' }] });
    // Terminal checklist → after clearing the gate the executor emits COMPLETE_CYCLE.
    mockGetCurrentActions.mockResolvedValueOnce([
      { type: 'COMPLETE_CYCLE', params: {} },
      { type: 'TERMINATE_CYCLE', params: {} },
    ]);

    await act(async () => {
      await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' } });
    });

    // Second cacheData call clears the cycle (currentState/currentCycle nulled)
    // so a re-scan starts a fresh cycle — no "in-cycle but no next stage" gate.
    expect(mockCacheData).toHaveBeenNthCalledWith(
      2,
      'filter-state-f1',
      expect.objectContaining({ currentState: null, currentCycle: null, nextAllowedStages: [], actions: [] }),
      expect.any(Number),
    );
    // And the offline cycle id is cleared on the filter row.
    expect(mockClearCycle).toHaveBeenCalledWith('f1');
  });

  it('submitChecklist() offline cache-clear failure is swallowed — does NOT throw OFFLINE_CACHE_RECOMPUTE_FAILED', async () => {
    mockResolvePending.mockResolvedValueOnce([{ id: 'cl-f1', questions: [] }]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_OUT',
      });
    });

    mockExecuteOrQueue.mockResolvedValueOnce({ executed: false });
    mockGetCachedData.mockRejectedValueOnce(new Error('IDB unavailable'));

    let thrown: unknown = null;
    await act(async () => {
      try {
        await result.current.submitChecklist({
          filterId: 'f1',
          filterName: 'F-1',
          answers: {},
        });
      } catch (e) { thrown = e; }
    });

    expect(thrown).toBeNull();
    // Dialog still closes despite the cache-clear failure.
    expect(result.current.dialogState.kind).toBe('none');
  });

  it('submitChecklist() calls appendChecklistCompletion for each profile in the dialog (Tier 1 log — 21 CFR)', async () => {
    // Open a checklist dialog with 2 profiles
    mockResolvePending.mockResolvedValueOnce([
      { checklistProfileId: 'p1', questions: [] },
      { checklistProfileId: 'p2', questions: [] },
    ]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_OUT',
      });
    });

    mockExecuteOrQueue.mockResolvedValueOnce({ executed: true });
    // Cache row says currentState=WASH_OUT, cycleId=cyc-1
    mockGetCachedData.mockResolvedValueOnce({
      currentState: 'WASH_OUT',
      currentCycle: { id: 'cyc-1' },
    });

    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f1',
        filterName: 'F-1',
        answers: { q1: 'YES' },
      });
    });

    expect(mockAppendCompletion).toHaveBeenCalledTimes(2);
    expect(mockAppendCompletion).toHaveBeenNthCalledWith(1, 'f1', expect.objectContaining({
      checklistProfileId: 'p1',
      afterStage: 'WASH_OUT',
      cycleId: 'cyc-1',
      completedAt: expect.any(String),
    }));
    expect(mockAppendCompletion).toHaveBeenNthCalledWith(2, 'f1', expect.objectContaining({
      checklistProfileId: 'p2',
      afterStage: 'WASH_OUT',
      cycleId: 'cyc-1',
    }));
  });

  it('submitChecklist() skips appendChecklistCompletion when cache row has no currentState (defensive)', async () => {
    mockResolvePending.mockResolvedValueOnce([{ checklistProfileId: 'p1', questions: [] }]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_OUT',
      });
    });

    mockExecuteOrQueue.mockResolvedValueOnce({ executed: true });
    mockGetCachedData.mockResolvedValueOnce({}); // no currentState

    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f1',
        filterName: 'F-1',
        answers: {},
      });
    });

    expect(mockAppendCompletion).not.toHaveBeenCalled();
  });

  // START is a position (2026-10-22): a cycle that is started but has not
  // entered its first stage answers the checklist(s) between START and the
  // first stage. The server records that answer with afterStage null; the
  // tablet's offline log must too, or the START checklist is offered again
  // offline forever (local-context synthesizes it from this log only).
  it('submitChecklist() at START (cycle started, no stage yet) logs the completion with afterStage null', async () => {
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      result.current.dispatch({ type: 'open_checklist', filterId: 'f1', filterName: 'F-1', checklists: [{ checklistProfileId: 'cl-start', questions: [] }] as any });
    });

    mockExecuteOrQueue.mockResolvedValueOnce({ executed: false });
    mockGetCachedData.mockResolvedValueOnce({ currentState: null, currentCycle: { id: 'cyc-9' } });

    await act(async () => {
      await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' } });
    });

    expect(mockAppendCompletion).toHaveBeenCalledTimes(1);
    expect(mockAppendCompletion).toHaveBeenCalledWith('f1', expect.objectContaining({
      checklistProfileId: 'cl-start',
      afterStage: null,
      cycleId: 'cyc-9',
    }));
  });

  it('submitChecklist() swallows appendChecklistCompletion failures (best-effort log)', async () => {
    mockResolvePending.mockResolvedValueOnce([{ checklistProfileId: 'p1', questions: [] }]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_OUT',
      });
    });

    mockExecuteOrQueue.mockResolvedValueOnce({ executed: true });
    mockGetCachedData.mockResolvedValueOnce({
      currentState: 'WASH_OUT',
      currentCycle: { id: 'cyc-1' },
    });
    mockAppendCompletion.mockRejectedValueOnce(new Error('IDB write failed'));

    let thrown: unknown = null;
    await act(async () => {
      try {
        await result.current.submitChecklist({
          filterId: 'f1',
          filterName: 'F-1',
          answers: {},
        });
      } catch (e) { thrown = e; }
    });

    expect(thrown).toBeNull();
    expect(result.current.dialogState.kind).toBe('none');
  });

  it('submitChecklist() online (executed=true) DOES rewrite the cache row (clear pendingChecklist + re-derive tape)', async () => {
    // 2026-05-20: online submitChecklist MUST clear pendingChecklist and
    // re-derive nextAllowedStages/actions so the batch-DRY_IN replay loop
    // doesn't re-open the same checklist dialog forever. Pre-fix this branch
    // was gated on `!executed` and the cache stayed stale. See use-core.ts
    // L432-462 comment block.
    mockResolvePending.mockResolvedValueOnce([{ checklistProfileId: 'p1', questions: [] }]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1',
        filterName: 'F-1',
        targetState: 'WASH_OUT',
      });
    });

    mockCacheData.mockClear();
    mockExecuteOrQueue.mockResolvedValueOnce({ executed: true });
    mockGetCachedData.mockResolvedValueOnce({
      currentState: 'WASH_OUT',
      currentCycle: { id: 'cyc-1' },
    });

    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f1',
        filterName: 'F-1',
        answers: {},
      });
    });

    // Two writes: (1) clear pendingChecklist, (2) re-derived tape +
    // nextAllowedStages on top of the cleared row.
    expect(mockCacheData).toHaveBeenCalled();
    const writes = mockCacheData.mock.calls.map((c: any[]) => c[1]);
    expect(writes.some((w: any) => Array.isArray(w?.pendingChecklist) && w.pendingChecklist.length === 0)).toBe(true);
  });
});

/**
 * Dialog-first atomic advance+checklist (2026-07-16).
 *
 * The defect: `advance()` wrote the stage transition, THEN the dialog rendered.
 * Close is client-only and makes no API call, so an operator who closed the
 * dialog left a checksummed filter_events row + hash-chained audit_trail row
 * asserting a stage entry whose mandatory checklist was never answered — a
 * 21 CFR §11 record of an event whose required attestation does not exist.
 * Reproduced server-side in
 * apps/api/src/modules/filter-operations/__tests__/terminal-checklist-advance-persistence.test.ts.
 *
 * The fix inverts the order: resolve the target stage's checklist FIRST, render
 * the dialog, write NOTHING, and on submit dispatch ONE atomic
 * `advance-with-checklist` op. These tests pin the reorder without a device
 * (step 6, tablet verification, is operator-only).
 *
 * Scope gate — deferral is online + single-filter + non-dryer only. Batch
 * continuations drive their own dialog cascade (deferring trips assertOpenable)
 * and offline needs the combined queue entry; both keep the legacy path until
 * those land. Every test above runs with onlineRef.current = false, which is
 * exactly why they still assert the pre-fix behaviour unchanged.
 */
describe('useFilterOperationsCore — dialog-first atomic advance+checklist', () => {
  const CHECKLIST = [
    { checklistProfileId: 'cp1', questions: [{ id: 'q1', question: 'Inspected?', questionType: 'YES_NO' }] },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteOrQueue.mockResolvedValue({ executed: true, result: { actions: [] } });
    mockResolvePending.mockResolvedValue(null);
    mockFindNext.mockResolvedValue(null);
    mockRecomputeCache.mockResolvedValue(undefined);
    mockAppendCompletion.mockResolvedValue(undefined);
    mockGetCachedData.mockResolvedValue({});
    mockCacheData.mockResolvedValue(undefined);
    mockGetCurrentActions.mockResolvedValue([]);
    mockResolveForTarget.mockResolvedValue([]);
    mockCacheServerState.mockResolvedValue(undefined);
    onlineRef.current = true;
  });

  // THE bug, in one assertion: the write must not happen.
  it('writes NOTHING when the target stage has a checklist — opens the dialog instead', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    let outcome: any;
    await act(async () => {
      outcome = await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'S2' });
    });

    // Pre-fix this was 1 — the advance committed before the dialog rendered.
    expect(mockExecuteOrQueue).not.toHaveBeenCalled();
    expect(outcome.deferred).toBe(true);
    expect(outcome.executed).toBe(false);
    expect(outcome.dialogOpened).toBe(true);
    expect(result.current.dialogState.kind).toBe('awaiting_checklist');
  });

  it('parks the advance intent on the dialog', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1', filterName: 'F-1', targetState: 'S2',
        cleaningAreaId: 'blk1', remarks: 'r',
      });
    });

    expect(result.current.dialogState.kind).toBe('awaiting_checklist');
    if (result.current.dialogState.kind === 'awaiting_checklist') {
      const d = result.current.dialogState.deferredAdvance;
      expect(d?.targetState).toBe('S2');
      expect(d?.payload).toMatchObject({ targetState: 'S2', cleaningAreaId: 'blk1', remarks: 'r' });
    }
  });

  // Close is a client-only no-op — with the advance parked (never written), that
  // is now literally true. Pre-fix the transition was already on record.
  it('discards the parked advance on close — still zero writes', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'S2' });
    });
    act(() => { result.current.dispatch({ type: 'close' }); });

    expect(result.current.dialogState.kind).toBe('none');
    expect(mockExecuteOrQueue).not.toHaveBeenCalled();
  });

  it('submits the parked advance and the answers as ONE atomic op', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1', filterName: 'F-1', targetState: 'S2', cleaningAreaId: 'blk1',
      });
    });
    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' }, password: 'pw',
      });
    });

    // ONE call, not an advance followed by a submit-checklist.
    expect(mockExecuteOrQueue).toHaveBeenCalledTimes(1);
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance-with-checklist',
      'f1',
      'F-1',
      expect.objectContaining({ targetState: 'S2', cleaningAreaId: 'blk1', answers: { q1: 'YES' } }),
      'S2',
      'pw',
    );
    expect(result.current.dialogState.kind).toBe('none');
  });

  it('caches the server snapshot after the combined op — the cache row still held the pre-advance stage', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    const snapshot = { currentState: null, tapeVersion: 9, actions: [] };
    mockExecuteOrQueue.mockResolvedValue({ executed: true, result: snapshot });

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'S2' });
    });
    await act(async () => {
      await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' } });
    });

    expect(mockCacheServerState).toHaveBeenCalledWith('f1', snapshot);
  });

  // The network dropped between opening the dialog and submitting. executeOrQueue
  // falls through to the IDB queue, so the local cache must be reconciled to the
  // stage the queued op will land on.
  it('recomputes the cache for the target stage when the combined op queues', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    mockExecuteOrQueue.mockResolvedValue({ executed: false });

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1', filterName: 'F-1', targetState: 'S2', cleaningAreaId: 'blk1',
      });
    });
    await act(async () => {
      await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' } });
    });

    expect(mockCacheServerState).not.toHaveBeenCalled();
    expect(mockRecomputeCache).toHaveBeenCalledWith('f1', 'S2', false, 'blk1');
  });

  // afterStage feeds appendChecklistCompletion (and the server's §11 record via
  // the op). The cache row holds the PRE-advance stage, so reading it here would
  // log the attestation against a stage the checklist does not belong to.
  it('logs the checklist completion against the TARGET stage, not the cached pre-advance stage', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    mockGetCachedData.mockResolvedValue({ currentState: 'S1', currentCycle: { id: 'cyc1' } });

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'S2' });
    });
    await act(async () => {
      await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' } });
    });

    expect(mockAppendCompletion).toHaveBeenCalledWith(
      'f1',
      expect.objectContaining({ checklistProfileId: 'cp1', afterStage: 'S2' }),
    );
  });

  it('advances plainly when the target stage has no checklist', async () => {
    mockResolveForTarget.mockResolvedValue([]);

    const { result } = renderHook(() => useFilterOperationsCore());
    let outcome: any;
    await act(async () => {
      outcome = await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'S2' });
    });

    expect(outcome.deferred).toBe(false);
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance', 'f1', 'F-1', expect.objectContaining({ targetState: 'S2' }), 'S2', undefined,
    );
  });

  // ── Scope gates: everything below must keep the legacy path ──────────────

  it('does NOT defer a dryer SET_DURATION — it never leaves DRY_IN, so the post-DRY_IN checklist must not pop', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1', filterName: 'F-1', targetState: 'DRY_IN',
        dryerAction: 'SET_DURATION', dryerDurationMinutes: 30,
      });
    });

    expect(mockResolveForTarget).not.toHaveBeenCalled();
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance', 'f1', 'F-1', expect.objectContaining({ dryerAction: 'SET_DURATION' }), 'DRY_IN', undefined,
    );
  });

  // 2026-10-22 (shared advanceMustCarryChecklist + callCompletesStageWork): a
  // FINAL Dry In completes on its readings, so the checklist after it rides on
  // SUBMIT_READINGS — asked first, then ONE advance-with-checklist carrying the
  // readings and the answers. A mid-pipeline Dry In's readings never carry it.
  const FINAL_DRY_IN = { stageLookup: { DRY_IN: { nextStages: [], leadsToEnd: true, pendingChecklistProfileIds: ['cp1'] } } };
  const readings = { targetState: 'DRY_IN', dryerAction: 'SUBMIT_READINGS' as const, equipmentGroupId: 'g1', instrumentReadings: { t1: 70 } };

  it('DOES defer the readings of a FINAL Dry In that a checklist follows; they ride with the answers in ONE call', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    mockGetCachedData.mockResolvedValue(FINAL_DRY_IN);
    const { result } = renderHook(() => useFilterOperationsCore());
    let outcome: any;
    await act(async () => { outcome = await result.current.advance({ filterId: 'f1', filterName: 'F-1', ...readings }); });
    expect(mockExecuteOrQueue).not.toHaveBeenCalled(); // nothing written before the answers
    expect(outcome).toMatchObject({ deferred: true, dialogOpened: true });
    expect(mockResolveForTarget).toHaveBeenCalledWith('f1', 'DRY_IN', true);
    await act(async () => { await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' } }); });
    expect(mockExecuteOrQueue).toHaveBeenCalledTimes(1);
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance-with-checklist', 'f1', 'F-1',
      expect.objectContaining({ targetState: 'DRY_IN', dryerAction: 'SUBMIT_READINGS', equipmentGroupId: 'g1', instrumentReadings: { t1: 70 }, answers: { q1: 'YES' } }),
      'DRY_IN', undefined,
    );
  });

  it('does NOT defer the readings of a Dry In that is not final, or whose checklist is disabled', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    for (const row of [
      { stageLookup: { DRY_IN: { nextStages: ['DRY_OUT'], leadsToEnd: false, pendingChecklistProfileIds: ['cp1'] } } },
      { ...FINAL_DRY_IN, disabledChecklistProfileIds: ['cp1'] },
      {},
    ]) {
      mockExecuteOrQueue.mockClear(); mockResolveForTarget.mockClear();
      mockGetCachedData.mockResolvedValue(row);
      const { result } = renderHook(() => useFilterOperationsCore());
      await act(async () => { await result.current.advance({ filterId: 'f1', filterName: 'F-1', ...readings }); });
      expect(mockResolveForTarget).not.toHaveBeenCalled();
      expect(mockExecuteOrQueue).toHaveBeenCalledWith('advance', 'f1', 'F-1', expect.objectContaining({ dryerAction: 'SUBMIT_READINGS' }), 'DRY_IN', undefined);
    }
  });

  it('does NOT defer a FINAL Dry In\'s dryer START (SET_DURATION finishes no stage work)', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    mockGetCachedData.mockResolvedValue(FINAL_DRY_IN);
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'DRY_IN', dryerAction: 'SET_DURATION', dryerDurationMinutes: 30 });
    });
    expect(mockResolveForTarget).not.toHaveBeenCalled();
    expect(mockExecuteOrQueue).toHaveBeenCalledWith('advance', 'f1', 'F-1', expect.objectContaining({ dryerAction: 'SET_DURATION' }), 'DRY_IN', undefined);
  });

  it('does NOT defer a batch continuation (would trip assertOpenable)', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1', filterName: 'F-1', targetState: 'S2',
        batchRemainder: [{ filterId: 'f2', filterName: 'F-2' }],
      });
    });

    expect(mockResolveForTarget).not.toHaveBeenCalled();
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance', 'f1', 'F-1', expect.anything(), 'S2', undefined,
    );
  });

  it('does NOT defer when the caller opts out (allowDefer:false — caller has follow-on batch work)', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1', filterName: 'F-1', targetState: 'S2', allowDefer: false,
      });
    });

    expect(mockResolveForTarget).not.toHaveBeenCalled();
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance', 'f1', 'F-1', expect.anything(), 'S2', undefined,
    );
  });

  // Offline is the tablet's normal mode and the surface the defect was reported
  // on. The resolve is cache-first (the tablet caches checklist-profiles via SWR
  // + the offline sync) and the combined op queues as ONE entry.
  it('defers OFFLINE too and queues ONE combined op', async () => {
    onlineRef.current = false;
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    mockExecuteOrQueue.mockResolvedValue({ executed: false });

    const { result } = renderHook(() => useFilterOperationsCore());
    let outcome: any;
    await act(async () => {
      outcome = await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'S2' });
    });
    expect(outcome.deferred).toBe(true);
    expect(mockExecuteOrQueue).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' } });
    });

    // ONE queue entry — not an advance row followed by a submit-checklist row,
    // which would replay as two transactions and re-open the orphan window on
    // sync if the checklist half failed.
    expect(mockExecuteOrQueue).toHaveBeenCalledTimes(1);
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance-with-checklist', 'f1', 'F-1',
      expect.objectContaining({ targetState: 'S2', answers: { q1: 'YES' } }),
      'S2', undefined,
    );
  });

  // Fail SOFT, not silent: an unresolvable checklist offline (profiles never
  // synced / stale cache) falls back to the legacy path rather than skipping the
  // gate. The server re-validates the queued advance on replay regardless.
  it('falls back to the legacy path when the checklist cannot be resolved offline', async () => {
    onlineRef.current = false;
    mockResolveForTarget.mockResolvedValue([]); // cache miss — cannot render the dialog
    mockExecuteOrQueue.mockResolvedValue({ executed: false });

    const { result } = renderHook(() => useFilterOperationsCore());
    let outcome: any;
    await act(async () => {
      outcome = await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'S2' });
    });

    expect(outcome.deferred).toBe(false);
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance', 'f1', 'F-1', expect.anything(), 'S2', undefined,
    );
  });

  // A stale intent leaking onto a different filter's submit would advance the
  // WRONG filter. It can't: the intent lives on the dialog state, and this
  // guard also checks the id.
  it('ignores a parked intent belonging to a different filter', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'S2' });
    });
    mockExecuteOrQueue.mockClear();

    await act(async () => {
      await result.current.submitChecklist({ filterId: 'f-other', filterName: 'F-OTHER', answers: {} });
    });

    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'submit-checklist', 'f-other', 'F-OTHER', expect.anything(), undefined, undefined,
    );
  });
});

/**
 * Batch dialog-first (2026-07-16, step 5).
 *
 * ONE checklist dialog covers N filters, so only the PRIMARY filter has dialog
 * state. Members 2..N carry their parked advance through the explicit
 * `deferredAdvance` arg — without it they would submit a bare checklist against
 * a stage their filter never entered, which is the orphan bug wearing a
 * different hat.
 *
 * The batch page code (mobile-operations.tsx handleSubmitQueue) does the
 * partitioning + parking; these pin the hook contract it depends on.
 */
describe('useFilterOperationsCore — batch parked advances', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteOrQueue.mockResolvedValue({ executed: true, result: { actions: [] } });
    mockResolvePending.mockResolvedValue(null);
    mockFindNext.mockResolvedValue(null);
    mockRecomputeCache.mockResolvedValue(undefined);
    mockAppendCompletion.mockResolvedValue(undefined);
    mockGetCachedData.mockResolvedValue({});
    mockCacheData.mockResolvedValue(undefined);
    mockGetCurrentActions.mockResolvedValue([]);
    mockResolveForTarget.mockResolvedValue([]);
    mockCacheServerState.mockResolvedValue(undefined);
    onlineRef.current = true;
  });

  // The batch member with no dialog state of its own.
  it('sends an explicit parked advance as one atomic op even with no dialog open', async () => {
    const { result } = renderHook(() => useFilterOperationsCore());
    expect(result.current.dialogState.kind).toBe('none');

    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f2',
        filterName: 'F-2',
        answers: { q1: 'YES' },
        deferredAdvance: { targetState: 'S2', payload: { targetState: 'S2', cleaningAreaId: 'blk1' } },
      });
    });

    expect(mockExecuteOrQueue).toHaveBeenCalledTimes(1);
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance-with-checklist',
      'f2',
      'F-2',
      expect.objectContaining({ targetState: 'S2', cleaningAreaId: 'blk1', answers: { q1: 'YES' } }),
      'S2',
      undefined,
    );
  });

  it('logs each batch member\'s completion against ITS target stage', async () => {
    mockGetCachedData.mockResolvedValue({ currentState: 'S1', currentCycle: { id: 'cyc2' } });
    mockResolvePending.mockResolvedValueOnce([{ checklistProfileId: 'cp1', questions: [] }]);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f2',
        filterName: 'F-2',
        answers: { q1: 'YES' },
        deferredAdvance: { targetState: 'S2', payload: { targetState: 'S2' } },
      });
    });

    // The cache row still says S1 (the advance is in-flight in the same op).
    const calls = mockAppendCompletion.mock.calls;
    for (const c of calls) {
      expect(c[1]).toMatchObject({ afterStage: 'S2' });
    }
  });

  // The explicit arg must win: during a batch the dialog belongs to the PRIMARY,
  // so falling back to the dialog lookup for member 2..N would attach the
  // primary's advance to the wrong filter.
  it('prefers the explicit parked advance over the open dialog\'s intent', async () => {
    mockResolveForTarget.mockResolvedValue([
      { checklistProfileId: 'cp1', questions: [{ id: 'q1', question: 'ok?', questionType: 'YES_NO' }] },
    ]);

    const { result } = renderHook(() => useFilterOperationsCore());
    // Primary parks an advance to S2 and owns the dialog.
    await act(async () => {
      await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'S2' });
    });
    mockExecuteOrQueue.mockClear();

    // Member 2 submits with its OWN parked advance while f1's dialog is open.
    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f2',
        filterName: 'F-2',
        answers: { q1: 'YES' },
        deferredAdvance: { targetState: 'S9', payload: { targetState: 'S9' } },
      });
    });

    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'advance-with-checklist',
      'f2',
      'F-2',
      expect.objectContaining({ targetState: 'S9' }),
      'S9',
      undefined,
    );
  });
});

/**
 * Dialog-first CYCLE START (2026-07-16) — the last orphan.
 *
 * `startAndAdvance` committed the cycle AND the entry into its first stage
 * before a mandatory WASH_IN-style checklist rendered, so Close stranded a stage
 * entry with no attestation. This is the INVISIBLE variant of the reported bug —
 * the next advance throws CHECKLIST_PENDING and drags the operator back, so it
 * self-corrects in practice — but it is the same §11 class.
 *
 * The submit dispatches `start-and-advance-with-checklist`: start, then the
 * ATOMIC advance+checklist. Start remains a separate request (as it already was);
 * a started cycle that never entered a stage records no attestation-less
 * transition, so it is a different (pre-existing) gap.
 */
describe('useFilterOperationsCore — dialog-first cycle start', () => {
  const CHECKLIST = [
    { checklistProfileId: 'cp1', questions: [{ id: 'q1', question: 'Inspected?', questionType: 'YES_NO' }] },
  ];
  const CYCLE = { cleaningReasonKey: 'ROUTINE' };
  const ADV = { targetState: 'WASH_IN', cleaningAreaId: 'blk1' };

  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteOrQueue.mockResolvedValue({ executed: true, result: { actions: [] } });
    mockResolvePending.mockResolvedValue(null);
    mockFindNext.mockResolvedValue(null);
    mockRecomputeCache.mockResolvedValue(undefined);
    mockAppendCompletion.mockResolvedValue(undefined);
    mockGetCachedData.mockResolvedValue({});
    mockCacheData.mockResolvedValue(undefined);
    mockGetCurrentActions.mockResolvedValue([]);
    mockResolveForTarget.mockResolvedValue([]);
    mockCacheServerState.mockResolvedValue(undefined);
    onlineRef.current = true;
  });

  it('writes NOTHING — not even the cycle start — when the first stage has a checklist', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    let outcome: any;
    await act(async () => {
      outcome = await result.current.startAndAdvance({
        filterId: 'f1', filterName: 'F-1',
        cyclePayload: CYCLE, advancePayload: ADV,
        targetState: 'WASH_IN', cleaningAreaId: 'blk1',
      });
    });

    expect(mockExecuteOrQueue).not.toHaveBeenCalled();
    expect(outcome.deferred).toBe(true);
    expect(result.current.dialogState.kind).toBe('awaiting_checklist');
  });

  it('parks the cyclePayload — that is what routes the submit to the compound op', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.startAndAdvance({
        filterId: 'f1', filterName: 'F-1',
        cyclePayload: CYCLE, advancePayload: ADV,
        targetState: 'WASH_IN',
      });
    });

    if (result.current.dialogState.kind === 'awaiting_checklist') {
      expect(result.current.dialogState.deferredAdvance?.cyclePayload).toEqual(CYCLE);
    }
  });

  it('submits start + atomic advance+checklist as ONE compound op', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.startAndAdvance({
        filterId: 'f1', filterName: 'F-1',
        cyclePayload: CYCLE, advancePayload: ADV,
        targetState: 'WASH_IN',
      });
    });
    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' }, password: 'pw',
      });
    });

    expect(mockExecuteOrQueue).toHaveBeenCalledTimes(1);
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'start-and-advance-with-checklist',
      'f1',
      'F-1',
      expect.objectContaining({
        cyclePayload: CYCLE,
        advancePayload: expect.objectContaining({ targetState: 'WASH_IN', answers: { q1: 'YES' } }),
      }),
      'WASH_IN',
      'pw',
    );
  });

  // 2026-10-01: the missed-PM 409 arrives on THIS submit when the first stage
  // has a checklist (the whole start is parked on the dialog). The page asks the
  // operator and re-submits; the answers must ride on the START half.
  it('a refused start (missed PM) is re-thrown for the page to answer, and the retry carries the answers on the start', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    const refusal: any = new Error('An earlier scheduled PM was not carried out.');
    refusal.code = 'PM_PREVIOUS_TASK_PENDING';
    refusal.connectionInfo = { pendingPmTasks: [{ entryId: 'e1' }], minReasonLength: 5 };
    mockExecuteOrQueue.mockRejectedValueOnce(refusal);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.startAndAdvance({
        filterId: 'f1', filterName: 'F-1',
        cyclePayload: CYCLE, advancePayload: ADV,
        targetState: 'WASH_IN',
      });
    });

    let thrown: any = null;
    await act(async () => {
      try {
        await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' } });
      } catch (e) { thrown = e; }
    });
    expect(thrown?.code).toBe('PM_PREVIOUS_TASK_PENDING');
    // A question for the operator, not an error parked in the hook's state…
    expect(result.current.error).toBeNull();
    // …and the dialog (with the parked start) is still there for the retry.
    expect(result.current.dialogState.kind).toBe('awaiting_checklist');

    const pmSkips = [{ entryId: 'e1', reason: 'line was down' }];
    await act(async () => {
      await result.current.submitChecklist({
        filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' }, extraCycleFields: { pmSkips },
      });
    });

    expect(mockExecuteOrQueue).toHaveBeenCalledTimes(2);
    expect(mockExecuteOrQueue).toHaveBeenLastCalledWith(
      'start-and-advance-with-checklist',
      'f1',
      'F-1',
      expect.objectContaining({
        cyclePayload: { ...CYCLE, pmSkips },
        advancePayload: expect.objectContaining({ targetState: 'WASH_IN', answers: { q1: 'YES' } }),
      }),
      'WASH_IN',
      undefined,
    );
  });

  // cycleStarted=true or the next offline scan sees no cycle in progress and
  // offers to start a SECOND one.
  it('recomputes the cache WITH the cycle stub when the compound op queues', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    mockExecuteOrQueue.mockResolvedValue({ executed: false });

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.startAndAdvance({
        filterId: 'f1', filterName: 'F-1',
        cyclePayload: CYCLE, advancePayload: ADV,
        targetState: 'WASH_IN', cleaningAreaId: 'blk1',
      });
    });
    await act(async () => {
      await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' } });
    });

    expect(mockRecomputeCache).toHaveBeenCalledWith('f1', 'WASH_IN', true, 'blk1');
  });

  // The reason dialog is OPEN when the no-equipment cycle-start path calls
  // startAndAdvance. open_checklist from awaiting_reason used to throw
  // assertOpenable — a crash, not a cosmetic miss.
  it('opens the checklist directly over the reason dialog without tripping assertOpenable', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    act(() => {
      result.current.dispatch({ type: 'open_reason', filterId: 'f1', filterName: 'F-1', stage: 'WASH_IN' });
    });
    expect(result.current.dialogState.kind).toBe('awaiting_reason');

    await act(async () => {
      await result.current.startAndAdvance({
        filterId: 'f1', filterName: 'F-1',
        cyclePayload: CYCLE, advancePayload: ADV,
        targetState: 'WASH_IN',
      });
    });

    expect(result.current.dialogState.kind).toBe('awaiting_checklist');
  });

  it('does NOT defer a batch continuation', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);

    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.startAndAdvance({
        filterId: 'f1', filterName: 'F-1',
        cyclePayload: CYCLE, advancePayload: ADV,
        targetState: 'WASH_IN',
        skipChecklistDispatch: true,
      });
    });

    expect(mockResolveForTarget).not.toHaveBeenCalled();
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'start-and-advance', 'f1', 'F-1', expect.anything(), 'WASH_IN', undefined,
    );
  });

  it('starts+advances plainly when the first stage has no checklist', async () => {
    mockResolveForTarget.mockResolvedValue([]);

    const { result } = renderHook(() => useFilterOperationsCore());
    let outcome: any;
    await act(async () => {
      outcome = await result.current.startAndAdvance({
        filterId: 'f1', filterName: 'F-1',
        cyclePayload: CYCLE, advancePayload: ADV,
        targetState: 'WASH_IN',
      });
    });

    expect(outcome.deferred).toBe(false);
    expect(mockExecuteOrQueue).toHaveBeenCalledWith(
      'start-and-advance', 'f1', 'F-1', expect.anything(), 'WASH_IN', undefined,
    );
  });
});

describe('useFilterOperationsCore — queued SET_DURATION writes the dryer timing BEFORE the tape recompute (2026-10-06)', () => {
  // The executor offers SET_DRYER_DURATION in place whenever the cache row says
  // "at DRY_IN, no dryer start". recomputeAndCacheFilterState derives the cached
  // tape from that row, so the dryer fields must be on it first — otherwise the
  // next offline Dry Out scan reads "set the duration" and is refused.
  const DRYER = { targetState: 'DRY_IN', dryerAction: 'SET_DURATION', dryerDurationMinutes: 30 };

  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteOrQueue.mockResolvedValue({ executed: false, result: undefined });
    mockResolvePending.mockResolvedValue(null);
    mockFindNext.mockResolvedValue(null);
    mockRecomputeCache.mockResolvedValue(undefined);
    mockAppendCompletion.mockResolvedValue(undefined);
    mockGetCachedData.mockResolvedValue({ currentCycle: { id: 'cyc-1', status: 'IN_PROGRESS' } });
    mockCacheData.mockResolvedValue(undefined);
    mockGetCurrentActions.mockResolvedValue([]);
    mockResolveForTarget.mockResolvedValue([]);
    mockCacheServerState.mockResolvedValue(undefined);
    onlineRef.current = false;
  });

  function dryerWrite() {
    return mockCacheData.mock.calls.find(
      ([key, row]) => key === 'filter-state-f1' && row?.currentCycle?.dryerDurationMinutes === 30,
    );
  }

  it('advance() queued offline: dryer fields land on the row, and before recomputeAndCacheFilterState', async () => {
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1', filterName: 'F-1', targetState: 'DRY_IN', cleaningAreaId: 'blk1',
        dryerAction: 'SET_DURATION', dryerDurationMinutes: 30,
      });
    });
    const write = dryerWrite();
    expect(write).toBeDefined();
    expect(write![1].currentState).toBe('DRY_IN');
    expect(write![1].currentCycle).toMatchObject({ id: 'cyc-1', status: 'IN_PROGRESS', dryerDurationMinutes: 30, cleaningAreaId: 'blk1' });
    expect(typeof write![1].currentCycle.dryerStartedAt).toBe('string');
    const writeOrder = mockCacheData.mock.invocationCallOrder[mockCacheData.mock.calls.indexOf(write!)];
    expect(writeOrder).toBeLessThan(mockRecomputeCache.mock.invocationCallOrder[0]);
  });

  it('startAndAdvance() queued offline for a Dry-In-first profile: same write, with a cycle stub when the row has none', async () => {
    mockGetCachedData.mockResolvedValue({});
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.startAndAdvance({
        filterId: 'f1', filterName: 'F-1',
        cyclePayload: { cleaningReasonKey: 'ROUTINE' }, advancePayload: DRYER,
        targetState: 'DRY_IN', cleaningAreaId: 'blk1',
      });
    });
    const write = dryerWrite();
    expect(write).toBeDefined();
    expect(String(write![1].currentCycle.id)).toMatch(/^offline-/);
    expect(mockRecomputeCache).toHaveBeenCalledWith('f1', 'DRY_IN', true, 'blk1');
    const writeOrder = mockCacheData.mock.invocationCallOrder[mockCacheData.mock.calls.indexOf(write!)];
    expect(writeOrder).toBeLessThan(mockRecomputeCache.mock.invocationCallOrder[0]);
  });

  it('submitChecklist() for a parked Dry-In-first start, queued offline: the compound payload carries the duration and the row is written first', async () => {
    onlineRef.current = true; // dialog-first resolves the checklist
    mockResolveForTarget.mockResolvedValue([{ checklistProfileId: 'cp1', questions: [{ id: 'q1', question: 'Ok?', questionType: 'YES_NO' }] }]);
    mockGetCachedData.mockResolvedValue({});
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.startAndAdvance({
        filterId: 'f1', filterName: 'F-1',
        cyclePayload: { cleaningReasonKey: 'ROUTINE' }, advancePayload: DRYER,
        targetState: 'DRY_IN', cleaningAreaId: 'blk1',
      });
    });
    expect(result.current.dialogState.kind).toBe('awaiting_checklist');
    await act(async () => {
      await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' } });
    });
    const call = mockExecuteOrQueue.mock.calls.find(([type]) => type === 'start-and-advance-with-checklist');
    expect(call).toBeDefined();
    expect(call![3].advancePayload).toMatchObject({ dryerAction: 'SET_DURATION', dryerDurationMinutes: 30 });
    const write = dryerWrite();
    expect(write).toBeDefined();
    const writeOrder = mockCacheData.mock.invocationCallOrder[mockCacheData.mock.calls.indexOf(write!)];
    expect(writeOrder).toBeLessThan(mockRecomputeCache.mock.invocationCallOrder[0]);
  });

  it('a plain advance (no dryer action) writes no dryer timing', async () => {
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'WASH_OUT' });
    });
    expect(dryerWrite()).toBeUndefined();
  });

  it('an EXECUTED (online) SET_DURATION leaves the row to the server snapshot', async () => {
    mockExecuteOrQueue.mockResolvedValue({ executed: true, result: { actions: [] } });
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1', filterName: 'F-1', targetState: 'DRY_IN',
        dryerAction: 'SET_DURATION', dryerDurationMinutes: 30,
      });
    });
    expect(dryerWrite()).toBeUndefined();
  });

  it.each([[0], [-5], ['abc'], [undefined]])('a queued SET_DURATION with an invalid duration (%s) writes no dryer timing', async (minutes) => {
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({
        filterId: 'f1', filterName: 'F-1', targetState: 'DRY_IN',
        dryerAction: 'SET_DURATION', dryerDurationMinutes: minutes as any,
      });
    });
    expect(mockCacheData.mock.calls.some(([, row]) => row?.currentCycle?.dryerStartedAt)).toBe(false);
    expect(mockRecomputeCache).toHaveBeenCalledWith('f1', 'DRY_IN', false, null);
  });

  it('with no cached row and no block given, the dryer write keeps the cycle’s own block (or null)', async () => {
    mockGetCachedData.mockResolvedValueOnce(null);
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'DRY_IN', dryerAction: 'SET_DURATION', dryerDurationMinutes: 30 });
    });
    expect(dryerWrite()![1].currentCycle).toMatchObject({ status: 'IN_PROGRESS', cleaningAreaId: null });
    expect(dryerWrite()![1].currentCycle.id).toBeUndefined(); // an advance never invents a cycle id

    mockCacheData.mockClear();
    mockGetCachedData.mockResolvedValueOnce({ currentCycle: { id: 'cyc-1', cleaningAreaId: 'blk-own' } });
    await act(async () => {
      await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'DRY_IN', dryerAction: 'SET_DURATION', dryerDurationMinutes: 30 });
    });
    expect(dryerWrite()![1].currentCycle).toMatchObject({ id: 'cyc-1', cleaningAreaId: 'blk-own' });
  });

  it('an IndexedDB failure while mirroring the dryer start does not fail the queued op', async () => {
    mockGetCachedData.mockRejectedValueOnce(new Error('IDB closed'));
    const { result } = renderHook(() => useFilterOperationsCore());
    let outcome: any;
    await act(async () => {
      outcome = await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'DRY_IN', dryerAction: 'SET_DURATION', dryerDurationMinutes: 30 });
    });
    expect(outcome).toMatchObject({ executed: false, deferred: false });
    expect(mockRecomputeCache).toHaveBeenCalledWith('f1', 'DRY_IN', false, null);
    expect(result.current.error).toBeNull();
  });
});

describe('useFilterOperationsCore — page veto, batch walk and error messages (coverage campaign 2026-10-21)', () => {
  const CHECKLIST = [{ checklistProfileId: 'cp1', questions: [{ id: 'q1', question: 'Ok?', questionType: 'YES_NO' }] }];
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteOrQueue.mockResolvedValue({ executed: true, result: { actions: [] } });
    mockResolvePending.mockResolvedValue(null);
    mockFindNext.mockResolvedValue(null);
    mockRecomputeCache.mockResolvedValue(undefined);
    mockAppendCompletion.mockResolvedValue(undefined);
    mockGetCachedData.mockResolvedValue({});
    mockCacheData.mockResolvedValue(undefined);
    mockGetCurrentActions.mockResolvedValue([]);
    mockResolveForTarget.mockResolvedValue([]);
    mockCacheServerState.mockResolvedValue(undefined);
    onlineRef.current = true;
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('advance(): the page veto (AHU pre-flight) can block a deferred checklist — nothing is written, no dialog', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    const veto = vi.fn(async () => 'blocked' as const);
    const { result } = renderHook(() => useFilterOperationsCore({ onBeforeDeferredChecklist: veto }));
    let outcome: any;
    await act(async () => { outcome = await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'STORAGE_OUT' }); });
    expect(veto).toHaveBeenCalledWith('f1', 'STORAGE_OUT');
    expect(outcome).toEqual({ executed: false, deferred: true, dialogOpened: false, blocked: true });
    expect(mockExecuteOrQueue).not.toHaveBeenCalled();
    expect(result.current.dialogState.kind).toBe('none');
  });

  it('advance(): a veto that throws is logged and treated as "proceed" — the dialog still opens', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    const { result } = renderHook(() => useFilterOperationsCore({ onBeforeDeferredChecklist: async () => { throw new Error('AHU check 500'); } }));
    let outcome: any;
    await act(async () => { outcome = await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'STORAGE_OUT' }); });
    expect(consoleError).toHaveBeenCalledWith('[filter-ops] onBeforeDeferredChecklist failed; proceeding', expect.any(Error));
    expect(outcome).toMatchObject({ deferred: true, dialogOpened: true });
    expect(result.current.dialogState.kind).toBe('awaiting_checklist');
  });

  it('advance(): the LATEST veto closure is used, not the first render’s', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    const first = vi.fn(async () => 'proceed' as const);
    const latest = vi.fn(async () => 'blocked' as const);
    const { result, rerender } = renderHook((p: { veto: () => Promise<'proceed' | 'blocked'> }) => useFilterOperationsCore({ onBeforeDeferredChecklist: p.veto }), { initialProps: { veto: first as () => Promise<'proceed' | 'blocked'> } });
    rerender({ veto: latest });
    let outcome: any;
    await act(async () => { outcome = await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'STORAGE_OUT' }); });
    expect(first).not.toHaveBeenCalled();
    expect(outcome.blocked).toBe(true);
  });

  it('startAndAdvance(): the veto blocks the deferred start too — not even the start is written', async () => {
    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    const { result } = renderHook(() => useFilterOperationsCore({ onBeforeDeferredChecklist: async () => 'blocked' }));
    let outcome: any;
    await act(async () => {
      outcome = await result.current.startAndAdvance({ filterId: 'f1', filterName: 'F-1', cyclePayload: { cleaningReasonKey: 'ROUTINE' }, advancePayload: { targetState: 'WASH_IN' }, targetState: 'WASH_IN' });
    });
    expect(outcome).toEqual({ executed: false, deferred: true, dialogOpened: false, blocked: true });
    expect(mockExecuteOrQueue).not.toHaveBeenCalled();
  });

  it('advance(): a clean filter in a batch walks on to the next filter that has a checklist', async () => {
    const next = { item: { filterId: 'f2', filterName: 'F-2' }, checklists: CHECKLIST, remaining: [{ filterId: 'f3', filterName: 'F-3' }] };
    mockFindNext.mockResolvedValue(next);
    const remainder = [{ filterId: 'f2', filterName: 'F-2' }, { filterId: 'f3', filterName: 'F-3' }];
    const { result } = renderHook(() => useFilterOperationsCore());
    let outcome: any;
    await act(async () => { outcome = await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'WASH_IN', batchRemainder: remainder as any }); });
    expect(mockFindNext).toHaveBeenCalledWith(remainder, mockResolvePending);
    expect(outcome.dialogOpened).toBe(true);
    const d = result.current.dialogState;
    expect(d.kind).toBe('awaiting_checklist');
    if (d.kind === 'awaiting_checklist') {
      expect(d.filterId).toBe('f2');
      expect(d.remainingBatch).toEqual([{ filterId: 'f3', filterName: 'F-3' }]);
    }
  });

  it('advance(): a batch with no further checklist leaves the dialog closed', async () => {
    const { result } = renderHook(() => useFilterOperationsCore());
    let outcome: any;
    await act(async () => { outcome = await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'WASH_IN', batchRemainder: [{ filterId: 'f2', filterName: 'F-2' }] as any }); });
    expect(outcome.dialogOpened).toBe(false);
    expect(result.current.dialogState.kind).toBe('none');
  });

  it('advance(): an executed op with no result body hands the resolver no server tape', async () => {
    onlineRef.current = false;
    mockExecuteOrQueue.mockResolvedValue({ executed: true, result: undefined });
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => { await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'WASH_IN' }); });
    expect(mockResolvePending).toHaveBeenCalledWith('f1', null);
  });

  it.each([
    ['advance', 'Advance failed'],
    ['startAndAdvance', 'Start-and-advance failed'],
  ] as const)('%s(): an error without a message shows "%s" and is re-thrown', async (fn, fallback) => {
    onlineRef.current = false;
    const refusal = { code: 'X' };
    mockExecuteOrQueue.mockRejectedValue(refusal);
    const { result } = renderHook(() => useFilterOperationsCore());
    const run = () => (fn === 'advance'
      ? result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'WASH_IN' })
      : result.current.startAndAdvance({ filterId: 'f1', filterName: 'F-1', cyclePayload: {}, advancePayload: { targetState: 'WASH_IN' }, targetState: 'WASH_IN' }));
    await act(async () => { await expect(run()).rejects.toBe(refusal); });
    expect(result.current.error).toBe(fallback);
    expect(result.current.isLoading).toBe(false);
  });

  it('startAndAdvance(): a server refusal shows its message and is re-thrown (never painted as "queued")', async () => {
    onlineRef.current = false;
    mockExecuteOrQueue.mockRejectedValue(new Error('JUSTIFICATION_REQUIRED'));
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await expect(result.current.startAndAdvance({ filterId: 'f1', filterName: 'F-1', cyclePayload: {}, advancePayload: { targetState: 'WASH_IN' }, targetState: 'WASH_IN' })).rejects.toThrow('JUSTIFICATION_REQUIRED');
    });
    expect(result.current.error).toBe('JUSTIFICATION_REQUIRED');
  });

  it('startAndAdvance(): OFFLINE_CACHE_RECOMPUTE_FAILED propagates without being turned into page error text', async () => {
    onlineRef.current = false;
    mockExecuteOrQueue.mockResolvedValue({ executed: false });
    const err = Object.assign(new Error('recompute'), { code: 'OFFLINE_CACHE_RECOMPUTE_FAILED' });
    mockRecomputeCache.mockRejectedValue(err);
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await expect(result.current.startAndAdvance({ filterId: 'f1', filterName: 'F-1', cyclePayload: {}, advancePayload: { targetState: 'WASH_IN' }, targetState: 'WASH_IN' })).rejects.toBe(err);
    });
    expect(result.current.error).toBeNull();
  });

  it('submitChecklist(): a refusal shows its message (or the fallback) and is re-thrown', async () => {
    mockExecuteOrQueue.mockRejectedValueOnce(new Error('CHECKLIST_SCHEMA_DRIFT')).mockRejectedValueOnce({});
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => {
      await expect(result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: {} })).rejects.toThrow('CHECKLIST_SCHEMA_DRIFT');
    });
    expect(result.current.error).toBe('CHECKLIST_SCHEMA_DRIFT');
    await act(async () => {
      await expect(result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: {} })).rejects.toEqual({});
    });
    expect(result.current.error).toBe('Checklist submission failed');
  });

  it('submitChecklist(): the operator’s Set A/B choice rides on the plain submit and on the combined op', async () => {
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => { await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' }, filterSet: 'SET_A' } as any); });
    expect(mockExecuteOrQueue).toHaveBeenLastCalledWith('submit-checklist', 'f1', 'F-1', { answers: { q1: 'YES' }, expectedProfileVersions: {}, filterSet: 'SET_A' }, undefined, undefined);

    mockResolveForTarget.mockResolvedValue(CHECKLIST);
    await act(async () => { await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'STORAGE_OUT' }); });
    await act(async () => { await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: { q1: 'YES' }, filterSet: 'SET_B' } as any); });
    const combined = mockExecuteOrQueue.mock.calls.find(([type]) => type === 'advance-with-checklist');
    expect(combined![3]).toMatchObject({ targetState: 'STORAGE_OUT', answers: { q1: 'YES' }, filterSet: 'SET_B' });
  });

  it('submitChecklist(): a missing cache row is treated as empty when clearing pendingChecklist', async () => {
    mockGetCachedData.mockResolvedValue(null);
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => { await result.current.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: {} }); });
    expect(mockCacheData).toHaveBeenCalledWith('filter-state-f1', expect.objectContaining({ pendingChecklist: [] }), 86_400_000);
  });
});

// 2026-12-01: "AHU is ON". Offline there is no 409, so every write the hook
// makes is checked against the cached running map first (lib/ahu-running-cache.ts):
// refused → nothing resolved, written or queued, and no page error text (the
// popup says it). Online the server decides; the cache is not consulted.
describe('useFilterOperationsCore — AHU is ON (offline refusal)', () => {
  const REFUSAL = ahuRunningError([{ id: 'ahu-1', name: 'AHU-01' }]);
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteOrQueue.mockResolvedValue({ executed: false, result: undefined });
    mockResolvePending.mockResolvedValue(null);
    mockRecomputeCache.mockResolvedValue(undefined);
    mockGetCachedData.mockResolvedValue({});
    mockCacheData.mockResolvedValue(undefined);
    mockGetCurrentActions.mockResolvedValue([]);
    mockResolveForTarget.mockResolvedValue([]);
    mockRefuseAhuRunning.mockRejectedValue(REFUSAL);
    onlineRef.current = false;
  });

  it.each([
    ['advance', (h: any) => h.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'WASH_IN' })],
    ['startAndAdvance', (h: any) => h.startAndAdvance({ filterId: 'f1', filterName: 'F-1', targetState: 'WASH_IN', cyclePayload: { cleaningReasonKey: 'PM' }, advancePayload: {} })],
    ['startWithStartChecklist', (h: any) => h.startWithStartChecklist({ filterId: 'f1', filterName: 'F-1', cyclePayload: { cleaningReasonKey: 'PM' }, checklistPayload: { answers: {} }, checklistProfileIds: ['cl-1'] })],
    ['submitChecklist', (h: any) => h.submitChecklist({ filterId: 'f1', filterName: 'F-1', answers: {} })],
  ])('%s: refused before anything is queued, with no page error text', async (_name, call) => {
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => { await expect(call(result.current)).rejects.toBe(REFUSAL); });
    expect(mockRefuseAhuRunning).toHaveBeenCalledWith(['f1']);
    expect(mockExecuteOrQueue).not.toHaveBeenCalled();
    expect(mockRecomputeCache).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it('online the cache is not consulted: the server answers (409 AHU_RUNNING raises the popup itself)', async () => {
    onlineRef.current = true;
    mockExecuteOrQueue.mockResolvedValue({ executed: true, result: { actions: [] } });
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => { await result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'WASH_IN' }); });
    expect(mockRefuseAhuRunning).not.toHaveBeenCalled();
    expect(mockExecuteOrQueue).toHaveBeenCalledTimes(1);
  });

  it('a server refusal online is not turned into page error text either', async () => {
    onlineRef.current = true;
    mockExecuteOrQueue.mockRejectedValue(REFUSAL);
    const { result } = renderHook(() => useFilterOperationsCore());
    await act(async () => { await expect(result.current.advance({ filterId: 'f1', filterName: 'F-1', targetState: 'WASH_IN' })).rejects.toBe(REFUSAL); });
    expect(result.current.error).toBeNull();
  });
});
