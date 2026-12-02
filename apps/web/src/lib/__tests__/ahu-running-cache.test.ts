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
  fetchAndStoreAhuRunningMap, getAhuRunningSnapshot, readAhuRunningSnapshot, AHU_RUNNING_LINK_DROPPED_MESSAGE,
} from '../ahu-running-cache';
import { onAhuRunning, type AhuRunningDetail, isAhuRunningError } from '../ahu-running-events';
import { cacheData, cacheFilters, getCachedData, setRuntimeOfflineTtlMs } from '../offline-store';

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
  vi.useRealTimers();
  setRuntimeOfflineTtlMs(24 * 60 * 60 * 1000);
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
  it('stores the server map, keeping only ON / OFF entries, WITH the time it was saved (2026-12-02)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T04:59:00.000Z'));
    api.add({ path: '/api/ahu-state/running-map', body: { 'ahu-1': 'ON', 'ahu-2': 'OFF', 'ahu-3': 'MAYBE', 'ahu-4': null } });
    await expect(refreshAhuRunningCache()).resolves.toEqual({ 'ahu-1': 'ON', 'ahu-2': 'OFF' });
    expect(api.calls('GET', '/api/ahu-state/running-map')[0].headers.authorization).toBe('Bearer jwt');
    expect(await getCachedData('ahu-running-map')).toEqual({ map: { 'ahu-1': 'ON', 'ahu-2': 'OFF' }, savedAt: '2026-12-02T04:59:00.000Z' });
    expect(await getCachedAhuRunningMap()).toEqual({ 'ahu-1': 'ON', 'ahu-2': 'OFF' });
    expect(await getAhuRunningSnapshot()).toEqual({ map: { 'ahu-1': 'ON', 'ahu-2': 'OFF' }, savedAt: '2026-12-02T04:59:00.000Z' });
    vi.useRealTimers();
  });

  it('callers that ask at the same moment share ONE request (shell poll + page + full sync)', async () => {
    api.add({ path: '/api/ahu-state/running-map', body: { 'ahu-1': 'ON' } });
    const [a, b, c] = await Promise.all([refreshAhuRunningCache(), refreshAhuRunningCache(), fetchAndStoreAhuRunningMap()]);
    expect(a).toEqual({ 'ahu-1': 'ON' });
    expect(b).toEqual({ 'ahu-1': 'ON' });
    expect(c).toEqual({ 'ahu-1': 'ON' });
    expect(api.calls('GET', '/api/ahu-state/running-map')).toHaveLength(1);
    // Once it has settled, the next call asks again.
    await refreshAhuRunningCache();
    expect(api.calls('GET', '/api/ahu-state/running-map')).toHaveLength(2);
  });

  it('fetchAndStoreAhuRunningMap throws on failure (with the HTTP status), refreshAhuRunningCache does not', async () => {
    api.add({ path: '/api/ahu-state/running-map', status: 503, body: { error: 'SERVICE_UNAVAILABLE', message: 'busy' } });
    await expect(fetchAndStoreAhuRunningMap()).rejects.toMatchObject({ status: 503 });
    await expect(refreshAhuRunningCache()).resolves.toBeNull();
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

  it('linkDroppedMidRequest: the popup and the error say the server may have recorded it (never "nothing was recorded")', async () => {
    const seen: AhuRunningDetail[] = [];
    const off = onAhuRunning((d) => seen.push(d));
    const err: any = await refuseOfflineIfAhuRunning(['f1'], { linkDroppedMidRequest: true }).catch((e) => e);
    off();
    expect(isAhuRunningError(err)).toBe(true);
    expect(err.message).toBe(AHU_RUNNING_LINK_DROPPED_MESSAGE);
    expect(err.message).toMatch(/NOT queued on this device/);
    expect(err.connectionInfo).toEqual({ ahus: [{ id: 'ahu-1', name: 'AHU-01' }], mayBeRecorded: true });
    expect(seen).toEqual([{ message: AHU_RUNNING_LINK_DROPPED_MESSAGE, ahus: [{ id: 'ahu-1', name: 'AHU-01' }], offline: true }]);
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

// B5 item 4 (2026-12-02): an old map is still the answer offline — it never
// "expires" into refusing nothing.
describe('the saved map past its 24 h TTL', () => {
  const refusal = () => refuseOfflineIfAhuRunning(['f1']).then(() => null, (e) => e);

  it('a map saved 3 days ago still refuses offline, and keeps its saved time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-29T08:00:00.000Z'));
    await cacheFilters(ROWS as any);
    api.add({ path: '/api/ahu-state/running-map', body: { 'ahu-1': 'ON' } });
    await refreshAhuRunningCache();
    vi.setSystemTime(new Date('2026-12-02T08:00:00.000Z'));
    conn.online = false;
    expect(isAhuRunningError(await refusal())).toBe(true);
    expect((await getAhuRunningSnapshot())?.savedAt).toBe('2026-11-29T08:00:00.000Z');
  });

  it('…even when a Super Admin lowered the offline cache staleness to 1 h', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T08:00:00.000Z'));
    await cacheFilters(ROWS as any);
    api.add({ path: '/api/ahu-state/running-map', body: { 'ahu-1': 'ON' } });
    await refreshAhuRunningCache();
    setRuntimeOfflineTtlMs(60 * 60 * 1000);
    vi.setSystemTime(new Date('2026-12-02T12:00:00.000Z'));
    conn.online = false;
    expect(isAhuRunningError(await refusal())).toBe(true);
  });

  it('online, an expired map is not used (the server judges a write online)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-29T08:00:00.000Z'));
    api.add({ path: '/api/ahu-state/running-map', body: { 'ahu-1': 'ON' } });
    await refreshAhuRunningCache();
    vi.setSystemTime(new Date('2026-12-02T08:00:00.000Z'));
    expect(await getAhuRunningSnapshot()).toBeNull();
  });

  it('a device that never saved a map refuses nothing (it has nothing to go by)', async () => {
    await cacheFilters(ROWS as any);
    conn.online = false;
    expect(await refusal()).toBeNull();
    expect(await getAhuRunningSnapshot()).toBeNull();
  });
});

describe('the two stored shapes (one reader)', () => {
  it('the 2026-12-01 bare map still refuses offline; its saved time is unknown', async () => {
    await cacheFilters(ROWS as any);
    await cacheData('ahu-running-map', { 'ahu-1': 'ON', 'ahu-2': 'OFF' });
    conn.online = false;
    expect(await getAhuRunningSnapshot()).toEqual({ map: { 'ahu-1': 'ON', 'ahu-2': 'OFF' }, savedAt: null });
    const err = await refuseOfflineIfAhuRunning(['f1']).then(() => null, (e) => e);
    expect(isAhuRunningError(err)).toBe(true);
  });

  it('the 2026-12-02 record refuses offline', async () => {
    await cacheFilters(ROWS as any);
    await cacheData('ahu-running-map', { map: { 'ahu-1': 'ON' }, savedAt: '2026-12-02T04:59:00.000Z' });
    conn.online = false;
    const err = await refuseOfflineIfAhuRunning(['f2']).then(() => null, (e) => e);
    expect(isAhuRunningError(err)).toBe(true);
  });

  it('readAhuRunningSnapshot (pure): malformed rows, a bad time, junk entries', () => {
    expect(readAhuRunningSnapshot(null)).toBeNull();
    expect(readAhuRunningSnapshot(['ON'])).toBeNull();
    expect(readAhuRunningSnapshot('ON')).toBeNull();
    expect(readAhuRunningSnapshot({ map: { a: 'ON', b: 'X' }, savedAt: 'not a date' })).toEqual({ map: { a: 'ON' }, savedAt: null });
    expect(readAhuRunningSnapshot({ map: ['ON'], savedAt: '2026-12-02T04:59:00.000Z' })).toEqual({ map: {}, savedAt: null });
    expect(readAhuRunningSnapshot({})).toEqual({ map: {}, savedAt: null });
  });
});
