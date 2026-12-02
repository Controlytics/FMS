/**
 * Tablet shell — the AHU running map is saved before the tablet goes offline
 * (2026-12-02, operator: "before going offline check the AHUs status ON or OFF;
 * offline also stop all activities when the AHU is ON").
 *
 * The shell (every tablet screen, not only the operations station) reads
 * `GET /api/ahu-state/running-map` at once while online and every 30 s after
 * (the 30 s cadence itself: lib/__tests__/use-ahu-running-refresh.test.tsx),
 * saves it WITH the time, and reads it again after every queue drain (the drain
 * ends with the cache's LRU eviction). Offline it never asks.
 *
 * Same boundary fakes as wrapper-shell.test.tsx; the full offline sync is faked
 * there, so every read counted here is the shell's own.
 */
import { describe, it, expect, vi } from 'vitest';
import { waitFor, act } from '@testing-library/react';
import { useMobileLifecycle, flush, cachedValue } from './support/mobile-kit';
import { renderWrapper } from './support/wrapper-harness';
import { setOnline, emitSync } from './support/fakes';

vi.mock('@/lib/connectivity', async () => (await import('./support/fakes')).connectivityModule);
vi.mock('@/lib/sync-engine', async () => (await import('./support/fakes')).syncEngineModule);
vi.mock('@/lib/sync-since', async () => (await import('./support/fakes')).syncSinceModule);
vi.mock('@/lib/offline-sync-service', async (orig) => ({ ...(await orig() as any), syncAllDataForOffline: (await import('./support/fakes')).fakeSyncAllDataForOffline }));
vi.mock('@capacitor/app', async () => (await import('./support/fakes')).capacitorAppModule);
vi.mock('../mobile-operations', () => ({ MobileOperationsPage: () => <div data-testid="ops">ops</div> }));

useMobileLifecycle();

const mapReads = (api: any) => api.calls('GET', '/api/ahu-state/running-map').length;

describe('the shell keeps the AHU running map for offline use', () => {
  it('online, on the home screen: read at once and saved with its time', async () => {
    const { api } = renderWrapper({ ahuRunningMap: { h1: 'ON', h2: 'OFF' } });
    await waitFor(() => expect(mapReads(api)).toBeGreaterThan(0));
    await waitFor(() => expect(cachedValue('ahu-running-map')).toEqual({ map: { h1: 'ON', h2: 'OFF' }, savedAt: expect.any(String) }));
    expect(Number.isNaN(Date.parse(cachedValue('ahu-running-map').savedAt))).toBe(false);
  });

  it('read again after every queue drain (the drain may evict the saved map), even one that synced nothing', async () => {
    const { api } = renderWrapper({ ahuRunningMap: { h1: 'ON' } });
    await waitFor(() => expect(mapReads(api)).toBeGreaterThan(0));
    await flush(50);
    const before = mapReads(api);
    act(() => emitSync({ type: 'complete', synced: 0, total: 1 }));
    await waitFor(() => expect(mapReads(api)).toBe(before + 1));
  });

  // (A queue-drain 'complete' event is itself proof the server answered:
  // useOffline flips to online on it, and the map is then read — as above.)
  it('offline: never asked', async () => {
    const { api } = renderWrapper({ online: false });
    await flush(150);
    expect(mapReads(api)).toBe(0);
  });

  it('coming back online reads it at once', async () => {
    const { api } = renderWrapper({ online: false, ahuRunningMap: { h1: 'OFF' } });
    await flush(50);
    expect(mapReads(api)).toBe(0);
    act(() => setOnline(true));
    await waitFor(() => expect(mapReads(api)).toBeGreaterThan(0));
    await waitFor(() => expect(cachedValue('ahu-running-map')?.map).toEqual({ h1: 'OFF' }));
  });

  it('a role the tablet is not enabled for reads nothing', async () => {
    const { api } = renderWrapper({ tabletAccess: { configured: true, allowed: [] } });
    await waitFor(() => expect(api.calls('GET', '/api/config/tablet-access/my-features').length).toBeGreaterThan(0));
    await flush(100);
    // At most the one read before the access answer arrived (nothing is held back until it is known).
    expect(mapReads(api)).toBeLessThanOrEqual(1);
    const settled = mapReads(api);
    act(() => emitSync({ type: 'complete', synced: 0, total: 1 }));
    await flush(50);
    expect(mapReads(api)).toBe(settled);
  });
});
