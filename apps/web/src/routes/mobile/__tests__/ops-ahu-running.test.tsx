/**
 * Tablet operations page — "AHU is ON" (2026-12-01, AHU ON/OFF requests).
 *
 * A filter whose AHU is switched ON is not submitted at all: online the tablet
 * re-reads `GET /api/ahu-state/running-map` first (so ONE such filter does not
 * get the whole /bulk-operate refused by the server), offline the cached copy
 * decides (there is no 409 offline). Its row stays in the queue, unticked, and
 * the popup (lib/ahu-running-events.ts) names the AHU. The rest of the batch
 * goes through as before.
 *
 * Same harness and boundary fakes as ops-scan-queue.test.tsx.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { useMobileLifecycle, queuedOps, cachedValue } from './support/mobile-kit';
import { renderOps, scanTag, inQueue, state, adv, bulkOk, bulkItems, submitButton, graph, REASONS, OPS_INSTANCES, F1 } from './support/ops-harness';
import { onAhuRunning, type AhuRunningDetail } from '@/lib/ahu-running-events';

vi.mock('@/lib/connectivity', async () => (await import('./support/fakes')).connectivityModule);
vi.mock('@/lib/sync-engine', async () => (await import('./support/fakes')).syncEngineModule);
vi.mock('@/lib/rfid-bridge', async () => (await import('./support/fakes')).rfidBridgeModule);
vi.mock('../../filter-management/components/drying-filters-panel', () => ({ DryingFiltersPanel: () => null }));

useMobileLifecycle();

let stopListening: (() => void) | null = null;
const listen = () => {
  const seen: AhuRunningDetail[] = [];
  stopListening = onAhuRunning((d) => seen.push(d));
  return seen;
};
afterEach(() => { stopListening?.(); stopListening = null; });

const rowChecked = (name: string) => (screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent?.startsWith(name) === true && el.className.includes('text-sm'))
  .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement).checked;

describe('online', () => {
  it('a filter of an ON AHU is held back, unticked, with the popup; the rest goes in ONE /bulk-operate', async () => {
    const seen = listen();
    const { api } = await renderOps({
      stage: 'WASH_OUT',
      cachedFilters: OPS_INSTANCES,
      // F-004 sits under AHU-02 (h2), which the server says is ON.
      states: { f1: state('WASH_IN', [adv('WASH_OUT')]), f4: state('WASH_IN', [adv('WASH_OUT')]) },
      routes: [
        { path: '/api/ahu-state/running-map', body: { h1: 'OFF', h2: 'ON' } },
        { method: 'POST', path: '/api/filters/bulk-operate', body: bulkOk() },
      ],
    });
    await scanTag('E1'); await inQueue('F-001');
    await scanTag('E4'); await inQueue('F-004');
    fireEvent.click(submitButton());
    await waitFor(() => expect(api.calls('POST', '/api/filters/bulk-operate')).toHaveLength(1));
    expect(bulkItems(api).map((i: any) => i.filterId)).toEqual(['f1']);
    expect(seen).toEqual([expect.objectContaining({ ahus: [{ id: 'h2', name: 'AHU-02' }] })]);
    expect(seen[0].offline).toBeUndefined();
    // The map was re-read for this submit, and the held filter stays, unticked.
    expect(api.calls('GET', '/api/ahu-state/running-map').length).toBeGreaterThan(0);
    expect(await inQueue('F-004')).toBeInTheDocument();
    expect(rowChecked('F-004')).toBe(false);
  });

  it('when every ticked filter is under an ON AHU nothing is sent and the button recovers', async () => {
    const seen = listen();
    const { api } = await renderOps({
      stage: 'WASH_OUT',
      cachedFilters: OPS_INSTANCES,
      states: { f1: state('WASH_IN', [adv('WASH_OUT')]) },
      routes: [{ path: '/api/ahu-state/running-map', body: { h1: 'ON' } }],
    });
    await scanTag('E1'); await inQueue('F-001');
    fireEvent.click(submitButton());
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].ahus).toEqual([{ id: 'h1', name: 'AHU-01' }]);
    expect(api.calls('POST', '/api/filters/bulk-operate')).toHaveLength(0);
    expect(api.calls('POST', /\/start-cycle$/)).toHaveLength(0);
    expect(screen.getByText(/Queue \(1\) · 0 selected/)).toBeInTheDocument();
  });

  it('a running map that cannot be read never blocks: the server judges the batch', async () => {
    const seen = listen();
    const { api } = await renderOps({
      stage: 'WASH_OUT',
      cachedFilters: OPS_INSTANCES,
      states: { f1: state('WASH_IN', [adv('WASH_OUT')]) },
      routes: [
        { path: '/api/ahu-state/running-map', status: 500, body: { error: 'X' } },
        { method: 'POST', path: '/api/filters/bulk-operate', body: bulkOk() },
      ],
    });
    await scanTag('E1'); await inQueue('F-001');
    fireEvent.click(submitButton());
    await waitFor(() => expect(api.calls('POST', '/api/filters/bulk-operate')).toHaveLength(1));
    expect(seen).toEqual([]);
  });
});

describe('offline (no 409 to react to: the cached map decides)', () => {
  it('a filter of an ON AHU is refused from the cache and nothing is queued', async () => {
    const seen = listen();
    await renderOps({
      stage: 'WASH_OUT', online: false, cachedFilters: [...OPS_INSTANCES.filter((r) => r.id !== 'f1'), F1],
      states: { f1: state('WASH_IN', [adv('WASH_OUT')]) },
      cache: {
        'identifier-map': { E1: { filterId: 'f1', filterName: 'F-001' } },
        'ahu-running-map': { h1: 'ON' },
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await scanTag('E1'); await inQueue('F-001');
    fireEvent.click(submitButton());
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toEqual(expect.objectContaining({ ahus: [{ id: 'h1', name: 'AHU-01' }], offline: true }));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(queuedOps()).toEqual([]);
    expect(cachedValue('ahu-running-map')).toEqual({ h1: 'ON' });
  });

  it('an OFF AHU queues as before', async () => {
    const seen = listen();
    await renderOps({
      stage: 'WASH_OUT', online: false, cachedFilters: [...OPS_INSTANCES.filter((r) => r.id !== 'f1'), F1],
      states: { f1: state('WASH_IN', [adv('WASH_OUT')]) },
      cache: {
        'identifier-map': { E1: { filterId: 'f1', filterName: 'F-001' } },
        'ahu-running-map': { h1: 'OFF' },
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await scanTag('E1'); await inQueue('F-001');
    fireEvent.click(submitButton());
    await waitFor(() => expect(queuedOps().map((o: any) => [o.type, o.filterId])).toEqual([['advance', 'f1']]));
    expect(seen).toEqual([]);
  });
});

// My Tasks FCR "Clean" on the tablet (2026-12-01, D3): the wrapper opens the
// station with initialReasonKey 'FCR', and the cycle START chooses the reason FCR
// over the PM default — only when this tablet offers that reason.
describe('initialReasonKey (My Tasks FCR task)', () => {
  const NEW_PM = { currentState: null, currentCycle: null, actions: [], pipelineGraph: graph(['WASH_OUT', 'STORAGE_IN']), isPmDue: true, pmReasonKey: 'PM', homeBlock: { id: 'b1', name: 'North' }, blockChangeStatus: 'MATCH' };
  const FCR = { key: 'FCR', name: 'FCR – Filter Cleaning Request', isActive: true };
  const selected = (name: RegExp) => screen.getByRole('button', { name }).className.includes('border-cyan-500');

  it('FCR is chosen over the PM default, and is what the start sends', async () => {
    const { api } = await renderOps({
      stage: 'WASH_OUT', props: { initialStageKey: 'WASH_OUT', initialReasonKey: 'FCR' }, reasons: [...REASONS, FCR],
      states: { f3: NEW_PM },
      routes: [
        { path: '/api/ahu-state/running-map', body: {} },
        { method: 'POST', path: '/api/filters/f3/start-cycle', status: 201, body: { id: 'c3' } },
      ],
    });
    await scanTag('E3'); await inQueue('F-003');
    fireEvent.click(submitButton());
    expect(await screen.findByText('Cleaning Reason')).toBeInTheDocument();
    await waitFor(() => expect(selected(/FCR – Filter Cleaning Request/)).toBe(true));
    expect(selected(/Preventive Maintenance/)).toBe(false);
    expect(screen.queryByText(/PM schedule/)).toBeNull();
    expect(api.calls('POST', /\/start-cycle$/)).toHaveLength(0); // nothing sent before the operator confirms
  });

  it('without it the PM default stands (unchanged)', async () => {
    await renderOps({
      stage: 'WASH_OUT', props: { initialStageKey: 'WASH_OUT' }, reasons: [...REASONS, FCR],
      states: { f3: NEW_PM }, routes: [{ path: '/api/ahu-state/running-map', body: {} }],
    });
    await scanTag('E3'); await inQueue('F-003');
    fireEvent.click(submitButton());
    expect(await screen.findByText('Cleaning Reason')).toBeInTheDocument();
    await waitFor(() => expect(selected(/Preventive Maintenance/)).toBe(true));
  });

  it('an FCR task on a tablet whose reasons lack FCR falls back to the PM default (an unknown key is never sent)', async () => {
    await renderOps({
      stage: 'WASH_OUT', props: { initialStageKey: 'WASH_OUT', initialReasonKey: 'FCR' }, reasons: REASONS,
      states: { f3: NEW_PM }, routes: [{ path: '/api/ahu-state/running-map', body: {} }],
    });
    await scanTag('E3'); await inQueue('F-003');
    fireEvent.click(submitButton());
    expect(await screen.findByText('Cleaning Reason')).toBeInTheDocument();
    await waitFor(() => expect(selected(/Preventive Maintenance/)).toBe(true));
  });
});
