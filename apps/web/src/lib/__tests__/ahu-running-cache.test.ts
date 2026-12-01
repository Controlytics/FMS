import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mockApi, type MockApi } from '@/test-utils/page-harness';
import { installFakeIndexedDB } from '@/routes/filter-management/hooks/__tests__/fake-indexeddb';

/**
 * ahu-running-cache.ts — the tablet's offline answer to "is this filter's AHU
 * switched ON?" (2026-12-01). Real apiClient over a stubbed fetch, real
 * offline-store on an in-memory IndexedDB; connectivity mocked because
 * offline-store consults it for cache expiry.
 */
const conn = vi.hoisted(() => ({ online: true }));
vi.mock('../connectivity', () => ({ isOnline: () => conn.online, onConnectivityChange: () => () => {} }));

import {
  refreshAhuRunningCache, getCachedAhuRunningMap, getCachedRunningAhusForFilters,
  runningAhusForFilters, distinctAhus, refuseOfflineIfAhuRunning,
} from '../ahu-running-cache';
import { onAhuRunning, type AhuRunningDetail, isAhuRunningError } from '../ahu-running-events';
import { cacheFilters, getCachedData } from '../offline-store';

const row = (id: string, name: string, parentId: string | null) => ({
  id, name, templateId: 't', filterSet: null, currentLifecycleState: null, currentCycleId: null,
  attributes: {}, parentId, isActive: true, status: 'Active',
});
const ROWS = [
  row('ahu-1', 'AHU-01', null), row('ahu-2', 'AHU-02', null),
  row('f1', 'F1', 'ahu-1'), row('f2', 'F2', 'ahu-1'), row('f3', 'F3', 'ahu-2'), row('f4', 'F4', null),
];

let api: MockApi;
beforeEach(() => {
  installFakeIndexedDB();
  conn.online = true;
  sessionStorage.setItem('access_token', 'jwt');
  api = mockApi();
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('runningAhusForFilters (pure)', () => {
  it('maps each filter of an ON AHU to that AHU, by parentId, with its name', () => {
    const m = runningAhusForFilters(['f1', 'f2', 'f3', 'f4', 'unknown'], { 'ahu-1': 'ON', 'ahu-2': 'OFF' }, ROWS);
    expect([...m.entries()]).toEqual([['f1', { id: 'ahu-1', name: 'AHU-01' }], ['f2', { id: 'ahu-1', name: 'AHU-01' }]]);
    expect(distinctAhus(m)).toEqual([{ id: 'ahu-1', name: 'AHU-01' }]);
  });

  it('reads ahuId when a row carries it instead of parentId; an AHU missing from the rows is named by id', () => {
    const m = runningAhusForFilters(['x'], { 'ahu-9': 'ON' }, [{ id: 'x', ahuId: 'ahu-9' }]);
    expect(m.get('x')).toEqual({ id: 'ahu-9', name: 'ahu-9' });
  });

  it('an empty map or empty list refuses nothing (every AHU starts OFF; a missing cache never blocks)', () => {
    expect(runningAhusForFilters(['f1'], {}, ROWS).size).toBe(0);
    expect(runningAhusForFilters([], { 'ahu-1': 'ON' }, ROWS).size).toBe(0);
  });
});

describe('refreshAhuRunningCache', () => {
  it('stores the server map, keeping only ON / OFF entries', async () => {
    api.add({ path: '/api/ahu-state/running-map', body: { 'ahu-1': 'ON', 'ahu-2': 'OFF', 'ahu-3': 'MAYBE', 'ahu-4': null } });
    await expect(refreshAhuRunningCache()).resolves.toEqual({ 'ahu-1': 'ON', 'ahu-2': 'OFF' });
    expect(api.calls('GET', '/api/ahu-state/running-map')[0].headers.authorization).toBe('Bearer jwt');
    expect(await getCachedData('ahu-running-map')).toEqual({ 'ahu-1': 'ON', 'ahu-2': 'OFF' });
    expect(await getCachedAhuRunningMap()).toEqual({ 'ahu-1': 'ON', 'ahu-2': 'OFF' });
  });

  it('a failed refresh never throws, returns null and keeps the previous snapshot', async () => {
    api.add({ path: '/api/ahu-state/running-map', times: 1, body: { 'ahu-1': 'ON' } });
    await refreshAhuRunningCache();
    api.add({ path: '/api/ahu-state/running-map', status: 500, body: { error: 'X' } });
    await expect(refreshAhuRunningCache()).resolves.toBeNull();
    expect(await getCachedAhuRunningMap()).toEqual({ 'ahu-1': 'ON' });
  });

  it('a non-object body is stored as an empty map', async () => {
    api.add({ path: '/api/ahu-state/running-map', body: ['ON'] });
    await expect(refreshAhuRunningCache()).resolves.toEqual({});
  });
});

describe('offline refusal from the cache', () => {
  beforeEach(async () => {
    await cacheFilters(ROWS as any);
    api.add({ path: '/api/ahu-state/running-map', body: { 'ahu-1': 'ON', 'ahu-2': 'OFF' } });
    await refreshAhuRunningCache();
    conn.online = false;
  });

  it('getCachedRunningAhusForFilters resolves from cached rows with no network', async () => {
    const before = api.requests.length;
    const m = await getCachedRunningAhusForFilters(['f1', 'f3']);
    expect([...m.keys()]).toEqual(['f1']);
    expect(api.requests.length).toBe(before);
  });

  it('refuseOfflineIfAhuRunning throws the AHU_RUNNING error and raises the popup once per call', async () => {
    const seen: AhuRunningDetail[] = [];
    const off = onAhuRunning((d) => seen.push(d));
    const err: any = await refuseOfflineIfAhuRunning(['f1', 'f2', 'f3']).catch((e) => e);
    expect(isAhuRunningError(err)).toBe(true);
    expect(err.status).toBe(409);
    expect(err.connectionInfo).toEqual({ ahus: [{ id: 'ahu-1', name: 'AHU-01' }] });
    expect(seen).toEqual([{ message: err.message, ahus: [{ id: 'ahu-1', name: 'AHU-01' }], offline: true }]);
    off();
  });

  it('resolves quietly for filters of OFF AHUs, unparented filters and unknown ids', async () => {
    const seen: AhuRunningDetail[] = [];
    const off = onAhuRunning((d) => seen.push(d));
    await expect(refuseOfflineIfAhuRunning(['f3', 'f4', 'nope'])).resolves.toBeUndefined();
    await expect(refuseOfflineIfAhuRunning([])).resolves.toBeUndefined();
    expect(seen).toEqual([]);
    off();
  });
});
