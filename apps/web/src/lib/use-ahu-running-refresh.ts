import { useEffect } from 'react';
import { refreshAhuRunningCache, AHU_RUNNING_REFRESH_MS } from './ahu-running-cache';

/**
 * Keep the offline copy of which AHUs are ON fresh while there is a network
 * (2026-12-02, operator: "before going offline check the AHUs status ON or OFF;
 * offline also stop all activities when the AHU is ON").
 *
 * Reads `GET /api/ahu-state/running-map` at once when `enabled` turns true (the
 * device came online, or the page opened online) and every 30 s after that,
 * until it turns false. Each read is saved with its time
 * (`lib/ahu-running-cache.ts`), so a device that loses its link holds the
 * states of at most ~30 s before, and its offline popup says when they were
 * saved. Before this the map was read only when the tablet's operations screen
 * opened or came online, on a batch submit and on the RFID / replace actions —
 * and never on a desktop browser, which therefore refused nothing offline.
 *
 * Used ONCE per shell that can work offline: the tablet wrapper (every tablet
 * screen) and the web Filter Operations page. Concurrent reads share one
 * request (`fetchAndStoreAhuRunningMap` is single-flight). A failed read keeps
 * the previous map. The endpoint needs no permission and is one small query.
 */
export function useAhuRunningCacheRefresh(enabled: boolean, intervalMs: number = AHU_RUNNING_REFRESH_MS): void {
  useEffect(() => {
    if (!enabled) return;
    void refreshAhuRunningCache();
    const timer = setInterval(() => { void refreshAhuRunningCache(); }, intervalMs);
    return () => clearInterval(timer);
  }, [enabled, intervalMs]);
}
