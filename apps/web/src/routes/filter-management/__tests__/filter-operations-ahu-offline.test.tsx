/**
 * Filter Operations (web) — "AHU is ON" on a desktop browser without a link
 * (2026-12-02, B2 item 3 / B5: "before going offline check the AHUs status ON or
 * OFF; offline also stop all activities when the AHU is ON").
 *
 * Before: nothing on the web ever saved the AHU running map, and this page's
 * batch writes call executeOrQueue directly (only use-core and the drying panel
 * consulted the map, and only while flagged offline) — so a desktop browser
 * that lost its link QUEUED work on a filter of an ON AHU, which the replay then
 * applied (the replay is exempt from the AHU gate).
 * Now: the page saves the map at once while online and every 30 s
 * (lib/use-ahu-running-refresh.ts), and executeOrQueue refuses to queue a write
 * for a filter the saved map says is ON (hooks/use-offline.ts) — offline from the
 * start, or when the link drops mid-request (then the popup says the server may
 * have recorded it).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, configure, act, within } from '@testing-library/react';
import { installFakeIndexedDB, openAppDb, cacheRow, type FakeIdb } from '../hooks/__tests__/fake-indexeddb';

const conn = vi.hoisted(() => ({ online: true, listeners: new Set<(o: boolean) => void>() }));
vi.mock('@/lib/connectivity', () => ({
  isOnline: () => conn.online,
  onConnectivityChange: (cb: (o: boolean) => void) => { conn.listeners.add(cb); return () => { conn.listeners.delete(cb); }; },
  startConnectivityEngine: async () => {},
}));
vi.mock('@/lib/sync-engine', () => ({
  onSyncEvent: () => () => {},
  startAutoSync: () => {},
  stopAutoSync: () => {},
  emitSyncStage: () => {},
  withReplayTimeout: <T,>(p: Promise<T>) => p,
  syncPendingOperations: async () => ({ synced: 0, failed: 0 }),
}));
vi.mock('../components/drying-filters-panel', () => ({ DryingFiltersPanel: () => null }));

import { renderPage } from '@/test-utils/page-harness';
import { usePageTestLifecycle, allowConsoleError } from './fm-test-kit';
import { setup, OPERATOR, NEW_FILTER_STATE, STAGE_REMARK } from './filter-operations-kit';
import { FilterOperationsPage } from '../filter-operations';
import { AhuRunningDialog } from '@/components/ahu-running-dialog';
import { AHU_RUNNING_MESSAGE } from '@/lib/ahu-running-events';
import { AHU_RUNNING_LINK_DROPPED_MESSAGE } from '@/lib/ahu-running-cache';

configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 30_000 });
usePageTestLifecycle();

let idb: FakeIdb;
beforeEach(async () => {
  conn.online = true;
  conn.listeners.clear();
  idb = installFakeIndexedDB();
  await openAppDb();
});

const setOnline = (v: boolean) => { conn.online = v; for (const l of [...conn.listeners]) l(v); };
const savedMap = () => idb.rows('cache').find((r: any) => r.key === 'ahu-running-map')?.data;
const MAP_ROUTE = { path: '/api/ahu-state/running-map', body: { h1: 'ON', h2: 'OFF' } };

describe('Filter Operations (web) keeps the AHU running map for offline use', () => {
  it('online: read at once and saved with its time', async () => {
    const api = setup({ state: NEW_FILTER_STATE, routes: [MAP_ROUTE] });
    renderPage(<FilterOperationsPage />, { route: '/filters', user: OPERATOR, api });
    await waitFor(() => expect(api.calls('GET', '/api/ahu-state/running-map').length).toBeGreaterThan(0));
    await waitFor(() => expect(savedMap()).toEqual({ map: { h1: 'ON', h2: 'OFF' }, savedAt: expect.any(String) }));
  });

  it('offline: never asked; back online: asked at once', async () => {
    conn.online = false;
    const api = setup({ state: NEW_FILTER_STATE, routes: [MAP_ROUTE] });
    renderPage(<FilterOperationsPage />, { route: '/filters', user: OPERATOR, api });
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    expect(api.calls('GET', '/api/ahu-state/running-map')).toHaveLength(0);
    act(() => setOnline(true));
    await waitFor(() => expect(api.calls('GET', '/api/ahu-state/running-map').length).toBeGreaterThan(0));
    await waitFor(() => expect(savedMap()?.map).toEqual({ h1: 'ON', h2: 'OFF' }));
  });
});

describe('Filter Operations (web): a write that cannot reach the server is never queued for a filter of an ON AHU', () => {
  const graph = {
    stages: [
      { id: 'n-start', nodeType: 'START' },
      { id: 'n-WASH_IN', nodeType: 'STAGE', stateKey: 'WASH_IN' },
      { id: 'n-WASH_OUT', nodeType: 'STAGE', stateKey: 'WASH_OUT' },
      { id: 'n-DRY_IN', nodeType: 'STAGE', stateKey: 'DRY_IN' },
      { id: 'n-end', nodeType: 'END' },
    ],
    connections: [
      { fromStageId: 'n-start', toStageId: 'n-WASH_IN' },
      { fromStageId: 'n-WASH_IN', toStageId: 'n-WASH_OUT' },
      { fromStageId: 'n-WASH_OUT', toStageId: 'n-DRY_IN' },
      { fromStageId: 'n-DRY_IN', toStageId: 'n-end' },
    ],
  };
  const AT_WASH_IN = {
    currentState: 'WASH_IN', currentCycle: { id: 'c1', status: 'IN_PROGRESS' }, tapeVersion: 7, blockChangeStatus: 'MATCH',
    actions: [{ type: 'ADVANCE_TO_STAGE', label: 'Advance to WASH_OUT', params: { targetState: 'WASH_OUT' } }],
    pipelineGraph: graph,
  };
  // The legacy instance rows the offline map is read against: F-001 sits under AHU-01 (h1).
  const INSTANCES = {
    path: '/api/assets/instances',
    body: { data: [
      { id: 'f1', name: 'F-001', templateId: 'tpl-f', parentId: 'h1', isActive: true, status: 'Active', attributes: {}, currentLifecycleState: 'WASH_IN', currentCycleId: 'c1', filterSet: null },
      { id: 'h1', name: 'AHU-01', templateId: 'tpl-a', parentId: null, isActive: true, status: 'Active', attributes: {}, currentLifecycleState: null, currentCycleId: null, filterSet: null },
    ] },
  };

  async function openWashOutWithF001(api: ReturnType<typeof setup>) {
    renderPage(<><FilterOperationsPage /><AhuRunningDialog /></>, { route: '/filters/stage/WASH_OUT', path: '/filters/stage/:stageKey', user: OPERATOR, api });
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    await waitFor(() => expect(api.calls('GET', '/api/config/ahu-completion-process/current').length).toBeGreaterThan(0));
    await waitFor(() => expect(api.calls('GET', '/api/hierarchy/filters').length).toBeGreaterThan(0));
    // The offline map is read against the cached instance rows (filter → AHU).
    await waitFor(() => expect(idb.rows('filters').some((r: any) => r.id === 'f1' && r.parentId === 'h1')).toBe(true));
    fireEvent.change(await screen.findByPlaceholderText('Scan tag or type filter name'), { target: { value: 'F-001' } });
    fireEvent.click(screen.getByRole('button', { name: /Add to Queue/ }));
    await screen.findAllByText('F-001');
    fireEvent.change(screen.getByTestId('stage-remarks'), { target: { value: STAGE_REMARK } });
    return screen.findByRole('button', { name: /Submit Selected \(1\)/ });
  }

  it('online, the link drops mid-request: refused from the saved map, NOT queued, and nothing claims it was not recorded', async () => {
    allowConsoleError(/\[SWR Error\]|Failed to fetch/);
    const api = setup({ state: AT_WASH_IN, routes: [MAP_ROUTE, INSTANCES] });
    idb.seed('cache', [cacheRow('filter-state-f1', AT_WASH_IN)]);
    const submit = await openWashOutWithF001(api);
    await waitFor(() => expect(savedMap()?.map).toEqual({ h1: 'ON', h2: 'OFF' }));
    // The link drops while the advance is being sent (the online flag still says online).
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    fireEvent.click(submit);
    const popup = await screen.findByTestId('ahu-running-dialog');
    expect(popup).toHaveTextContent(AHU_RUNNING_LINK_DROPPED_MESSAGE);
    expect(within(popup).getByRole('list', { name: 'AHUs that are ON' })).toHaveTextContent('AHU-01');
    expect(await screen.findByText(/F-001: AHU-01 is ON — not queued \(the connection dropped while sending; check this filter when back online\)/)).toBeInTheDocument();
    expect(screen.queryByText(/is ON — not cleaned/)).toBeNull();
    expect(idb.rows('operations')).toEqual([]);
  });

  it('offline from the start: refused from the saved map, nothing queued, the popup says when the status was saved', async () => {
    allowConsoleError(/\[SWR Error\]|Failed to fetch/);
    conn.online = false;
    const api = setup({ state: AT_WASH_IN, routes: [INSTANCES] });
    idb.seed('cache', [
      cacheRow('filter-state-f1', AT_WASH_IN),
      cacheRow('ahu-running-map', { map: { h1: 'ON' }, savedAt: '2026-12-02T10:29:00.000Z' }),
    ]);
    const submit = await openWashOutWithF001(api);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    fireEvent.click(submit);
    const popup = await screen.findByTestId('ahu-running-dialog');
    expect(popup).toHaveTextContent(AHU_RUNNING_MESSAGE);
    expect(popup).not.toHaveTextContent('connection dropped');
    await waitFor(() => expect(within(popup).getByTestId('ahu-running-offline-note')).toHaveTextContent(/saved on .+\. Nothing was queued on this device\./));
    expect(await screen.findByText(/F-001: AHU-01 is ON — not cleaned/)).toBeInTheDocument();
    expect(idb.rows('operations')).toEqual([]);
    expect(api.calls('GET', '/api/ahu-state/running-map')).toHaveLength(0);
  });

  it('an OFF AHU queues as before', async () => {
    allowConsoleError(/\[SWR Error\]|Failed to fetch/);
    conn.online = false;
    const api = setup({ state: AT_WASH_IN, routes: [INSTANCES] });
    idb.seed('cache', [
      cacheRow('filter-state-f1', AT_WASH_IN),
      cacheRow('ahu-running-map', { map: { h1: 'OFF' }, savedAt: '2026-12-02T10:29:00.000Z' }),
    ]);
    const submit = await openWashOutWithF001(api);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    fireEvent.click(submit);
    await waitFor(() => expect(idb.rows('operations').map((o: any) => [o.type, o.filterId, o.payload?.targetState])).toEqual([['advance', 'f1', 'WASH_OUT']]));
    expect(screen.queryByTestId('ahu-running-dialog')).toBeNull();
  });
});
