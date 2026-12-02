import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';

/**
 * useAhuRunningCacheRefresh (2026-12-02, operator: "before going offline check
 * the AHUs status ON or OFF"): while online, the AHU running map is read at once
 * and every 30 s; offline, never. The read itself (single-flight, saved with its
 * time) is covered in ahu-running-cache.test.ts.
 */
const refresh = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('../ahu-running-cache', () => ({ refreshAhuRunningCache: refresh, AHU_RUNNING_REFRESH_MS: 30_000 }));

import { useAhuRunningCacheRefresh } from '../use-ahu-running-refresh';

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockClear();
});
afterEach(() => vi.useRealTimers());

describe('useAhuRunningCacheRefresh', () => {
  it('online: reads at once, then every 30 s', () => {
    renderHook(() => useAhuRunningCacheRefresh(true));
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(29_999);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    expect(refresh).toHaveBeenCalledTimes(4);
  });

  it('offline: never reads', () => {
    renderHook(() => useAhuRunningCacheRefresh(false));
    vi.advanceTimersByTime(120_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('going offline stops the poll; coming back online reads at once and resumes', () => {
    const { rerender } = renderHook(({ on }) => useAhuRunningCacheRefresh(on), { initialProps: { on: true } });
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender({ on: false });
    vi.advanceTimersByTime(120_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender({ on: true });
    expect(refresh).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(30_000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('unmount stops the poll', () => {
    const { unmount } = renderHook(() => useAhuRunningCacheRefresh(true));
    unmount();
    vi.advanceTimersByTime(120_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('honours a custom interval', () => {
    renderHook(() => useAhuRunningCacheRefresh(true, 5_000));
    vi.advanceTimersByTime(10_000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });
});
