/**
 * Filter Operations (web) — the My Tasks FCR "Clean" link (2026-12-01, D3).
 *
 * `/filters?ahuId=…[&filterId=…]&reason=FCR` opens the page on that AHU (and
 * that filter, for a filter task), says so, keeps the context when a stage is
 * opened (the stage route used to drop the query, so even the existing ?ahuId=
 * link was lost on the first click), and chooses the cleaning reason FCR when the
 * cycle starts — over the PM default. "Show all filters" lists every filter and keeps the task.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within, configure } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { installFakeIndexedDB, openAppDb } from '../hooks/__tests__/fake-indexeddb';

vi.mock('@/lib/connectivity', () => ({
  isOnline: () => true,
  onConnectivityChange: () => () => {},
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
import { usePageTestLifecycle } from './fm-test-kit';
import { setup, settle, OPERATOR, F1, NEW_FILTER_STATE, STAGE_REMARK } from './filter-operations-kit';
import { FilterOperationsPage } from '../filter-operations';
import { AhuRunningDialog } from '@/components/ahu-running-dialog';

configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 30_000 });
usePageTestLifecycle();
beforeEach(async () => { installFakeIndexedDB(); await openAppDb(); });

const F2 = { ...F1, id: 'f2', name: 'F-002' };
const F3 = { ...F1, id: 'f3', name: 'F-003', ahuId: 'h2' };
const REASONS = [
  { key: 'PM', name: 'Preventive Maintenance', isActive: true },
  { key: 'FCR', name: 'FCR – Filter Cleaning Request', isActive: true },
];

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname}{loc.search}</div>;
}

function api(routes: any[] = []) {
  const a = setup({
    state: NEW_FILTER_STATE,
    routes: [
      { path: '/api/filters/reasons', body: { reasons: REASONS } },
      { path: '/api/filters/f2/current-state', body: NEW_FILTER_STATE },
      ...routes,
    ],
  });
  a.routes.unshift({ path: '/api/hierarchy/filters', body: { data: [F1, F2, F3] } });
  return a;
}

describe('the My Tasks FCR link', () => {
  it('names the AHU and the filter, and keeps the context when a stage is opened', async () => {
    const a = api();
    renderPage(<><FilterOperationsPage /><Where /></>, { route: '/filters?ahuId=h1&filterId=f1&reason=FCR', user: OPERATOR, api: a });
    const banner = await screen.findByTestId('ops-task-context');
    await waitFor(() => expect(banner).toHaveTextContent('Filter Cleaning Request (FCR): showing AHU-01 · F-001 — the cleaning reason FCR is chosen when a cycle starts.'));
    fireEvent.click(screen.getByRole('button', { name: /Wash Out/ }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/filters/stage/WASH_OUT?ahuId=h1&filterId=f1&reason=FCR'));
    fireEvent.click(screen.getByRole('button', { name: 'Show all filters' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/filters?ahuId=h1&filterId=f1&reason=FCR&all=1'));
    expect(screen.getByTestId('ops-task-context')).toHaveTextContent('the cleaning reason FCR');
  });

  // Operator 2026-12-25: "click on clean then show all filters, then nothing was showing".
  it('lists the task\'s filters; "Show all filters" lists every one and keeps the reason; back again', async () => {
    renderPage(<><FilterOperationsPage /><Where /></>, { route: '/filters?ahuId=h1&reason=FCR', user: OPERATOR, api: api() });
    const names = () => within(screen.getByTestId('task-filter-list')).queryAllByText(/^F-00\d$/).map((e) => e.textContent);
    await waitFor(() => expect(names()).toEqual(['F-001', 'F-002']));
    fireEvent.click(screen.getByRole('button', { name: 'Show all filters' }));
    await waitFor(() => expect(names().sort()).toEqual(['F-001', 'F-002', 'F-003']));
    fireEvent.change(screen.getByLabelText('Search filters'), { target: { value: '003' } });
    expect(names()).toEqual(['F-003']);
    fireEvent.click(screen.getByRole('button', { name: /Wash Out/ })); // the stage keeps the task
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/filters/stage/WASH_OUT?ahuId=h1&reason=FCR&all=1'));
    fireEvent.click(screen.getByRole('button', { name: 'Show only this task' }));
    await waitFor(() => expect(names()).toEqual(['F-001', 'F-002']));
  });

  it('the existing ?ahuId= link (PM task) keeps its AHU too, and says where it came from', async () => {
    const a = api();
    renderPage(<><FilterOperationsPage /><Where /></>, { route: '/filters?ahuId=h1', user: OPERATOR, api: a });
    const banner = await screen.findByTestId('ops-task-context');
    await waitFor(() => expect(banner).toHaveTextContent('From My Tasks: showing AHU-01'));
    expect(banner).not.toHaveTextContent('FCR');
    fireEvent.click(screen.getByRole('button', { name: /Wash Out/ }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/filters/stage/WASH_OUT?ahuId=h1'));
  });

  it('starting the cycle: the reason FCR is already chosen (over the PM default) and is what is sent', async () => {
    const a = api([
      // The filter is PM-due: without the link the dialog would default to PM.
      { path: '/api/filters/f1/current-state', body: { ...NEW_FILTER_STATE, isPmDue: true, pmReasonKey: 'PM' } },
      { method: 'POST', path: '/api/filters/f1/start-cycle', status: 201, body: { id: 'c9' } },
      { method: 'POST', path: '/api/filters/f1/advance', body: { filterId: 'f1', currentState: 'WASH_OUT', actions: [], tapeVersion: 1 } },
    ]);
    renderPage(<FilterOperationsPage />, {
      route: '/filters/stage/WASH_OUT?ahuId=h1&filterId=f1&reason=FCR', path: '/filters/stage/:stageKey', user: OPERATOR, api: a,
    });
    await waitFor(() => expect(a.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    await waitFor(() => expect(a.calls('GET', '/api/hierarchy/filters').length).toBeGreaterThan(0));
    await waitFor(() => expect(a.calls('GET', '/api/config/ahu-completion-process/current').length).toBeGreaterThan(0));
    fireEvent.change(await screen.findByPlaceholderText('Scan tag or type filter name'), { target: { value: 'F-001' } });
    fireEvent.click(screen.getByRole('button', { name: /Add to Queue/ }));
    await screen.findAllByText('F-001');
    fireEvent.change(screen.getByTestId('stage-remarks'), { target: { value: STAGE_REMARK } });
    fireEvent.click(await screen.findByRole('button', { name: /Submit Selected \(1\)/ }));
    await screen.findByText('Select Cleaning Reason');
    await settle();
    // Chosen without a click: Start is enabled and the FCR reason is the selected one.
    const start = screen.getByRole('button', { name: 'Start & Submit' });
    await waitFor(() => expect(start).toBeEnabled());
    expect(screen.getByRole('button', { name: /FCR – Filter Cleaning Request/ }).className).toContain('border-cyan-500');
    expect(screen.getByRole('button', { name: /Preventive Maintenance/ }).className).not.toContain('border-cyan-500');
    // …and the "defaults to PM" notice is not shown over it.
    expect(screen.queryByText(/PM schedule/)).toBeNull();
    fireEvent.click(start);
    await waitFor(() => expect(a.calls('POST', '/api/filters/f1/start-cycle')).toHaveLength(1));
    expect(a.calls('POST', '/api/filters/f1/start-cycle')[0].json).toMatchObject({ cleaningReasonKey: 'FCR' });
  });

  it('without the link the reason is not preselected (nothing changes for ordinary cleaning)', async () => {
    const a = api();
    renderPage(<FilterOperationsPage />, { route: '/filters/stage/WASH_OUT', path: '/filters/stage/:stageKey', user: OPERATOR, api: a });
    await waitFor(() => expect(a.calls('GET', '/api/hierarchy/filters').length).toBeGreaterThan(0));
    await waitFor(() => expect(a.calls('GET', '/api/config/ahu-completion-process/current').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('ops-task-context')).toBeNull();
    fireEvent.change(await screen.findByPlaceholderText('Scan tag or type filter name'), { target: { value: 'F-001' } });
    fireEvent.click(screen.getByRole('button', { name: /Add to Queue/ }));
    await screen.findAllByText('F-001');
    fireEvent.change(screen.getByTestId('stage-remarks'), { target: { value: STAGE_REMARK } });
    fireEvent.click(await screen.findByRole('button', { name: /Submit Selected \(1\)/ }));
    await screen.findByText('Select Cleaning Reason');
    await settle();
    expect(screen.getByRole('button', { name: 'Start & Submit' })).toBeDisabled();
  });

  it('control: the same PM-due filter WITHOUT the link defaults to PM (so the FCR test above overrides a real default)', async () => {
    const a = api([{ path: '/api/filters/f1/current-state', body: { ...NEW_FILTER_STATE, isPmDue: true, pmReasonKey: 'PM' } }]);
    renderPage(<FilterOperationsPage />, { route: '/filters/stage/WASH_OUT', path: '/filters/stage/:stageKey', user: OPERATOR, api: a });
    await waitFor(() => expect(a.calls('GET', '/api/hierarchy/filters').length).toBeGreaterThan(0));
    await waitFor(() => expect(a.calls('GET', '/api/config/ahu-completion-process/current').length).toBeGreaterThan(0));
    fireEvent.change(await screen.findByPlaceholderText('Scan tag or type filter name'), { target: { value: 'F-001' } });
    fireEvent.click(screen.getByRole('button', { name: /Add to Queue/ }));
    await screen.findAllByText('F-001');
    fireEvent.change(screen.getByTestId('stage-remarks'), { target: { value: STAGE_REMARK } });
    fireEvent.click(await screen.findByRole('button', { name: /Submit Selected \(1\)/ }));
    await screen.findByText('Select Cleaning Reason');
    await settle();
    await waitFor(() => expect(screen.getByRole('button', { name: /Preventive Maintenance/ }).className).toContain('border-cyan-500'));
    expect(screen.getByText(/PM schedule/)).toBeInTheDocument();
  });
});

// 2026-12-01 (lead's decision 4): a submit refused for "AHU is ON" — the popup
// names the AHU, the batch summary names each refused TAG (so the operator can
// take them out), and the other filters are still cleaned. No second modal with
// the same sentence.
describe('AHU is ON on the web operations page', () => {
  const IN_CYCLE = { currentState: 'WASH_IN', currentCycle: { id: 'c1', status: 'IN_PROGRESS' }, actions: [{ type: 'ADVANCE_TO_STAGE', label: 'Advance', params: { targetState: 'WASH_OUT' } }], tapeVersion: 7, blockChangeStatus: 'MATCH' };
  const ON = { error: 'AHU_RUNNING', message: 'AHU is ON — filters are fixed to the AHU in the area now. To do any action, raise a request to switch the AHU OFF.', details: { ahus: [{ id: 'h1', name: 'AHU-01' }] } };

  it('the popup names the AHU; the summary names the tag; the other filter is advanced', async () => {
    const a = api([
      { path: '/api/filters/f1/current-state', body: IN_CYCLE },
      { path: '/api/filters/f2/current-state', body: IN_CYCLE },
      { method: 'POST', path: '/api/filters/f1/advance', status: 409, body: ON },
      { method: 'POST', path: '/api/filters/f2/advance', body: { filterId: 'f2', currentState: 'WASH_OUT', actions: [], tapeVersion: 8 } },
    ]);
    renderPage(<><FilterOperationsPage /><AhuRunningDialog /></>, { route: '/filters/stage/WASH_OUT', path: '/filters/stage/:stageKey', user: OPERATOR, api: a });
    await waitFor(() => expect(a.calls('GET', '/api/hierarchy/filters').length).toBeGreaterThan(0));
    await waitFor(() => expect(a.calls('GET', '/api/config/ahu-completion-process/current').length).toBeGreaterThan(0));
    for (const name of ['F-001', 'F-002']) {
      fireEvent.change(await screen.findByPlaceholderText('Scan tag or type filter name'), { target: { value: name } });
      fireEvent.click(screen.getByRole('button', { name: /Add to Queue/ }));
      await screen.findAllByText(name);
    }
    fireEvent.change(screen.getByTestId('stage-remarks'), { target: { value: STAGE_REMARK } });
    fireEvent.click(await screen.findByRole('button', { name: /Submit Selected \(2\)/ }));
    await waitFor(() => expect(a.calls('POST', '/api/filters/f2/advance')).toHaveLength(1));
    const popup = await screen.findByTestId('ahu-running-dialog');
    expect(popup).toHaveTextContent('AHU-01');
    expect(await screen.findByText(/F-001: AHU-01 is ON — not cleaned/)).toBeInTheDocument();
    // The popup's sentence is shown once (the popup), not again as a page error.
    expect(screen.getAllByText(/filters are fixed to the AHU/)).toHaveLength(1);
  });
});
