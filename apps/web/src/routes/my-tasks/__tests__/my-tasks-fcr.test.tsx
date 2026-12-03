/**
 * My Tasks — FCR (Filter Cleaning Request) tasks, 2026-12-01
 * (tasks/AHU-ONOFF-AND-FCR-PLAN.md § B, operator decisions D3 / D4).
 *
 *  - FCR tasks are shown to every role that can clean filters (FILTER_OPERATE)
 *    and Super Admin; PM tasks to PM roles. Each list is read only by a role
 *    that may see it, so an FCR-only operator never calls the PM feed (403).
 *  - Each task shows its request, per-filter progress and Open / Done.
 *  - "Clean" opens the operations page on the AHU (and filter) with reason FCR.
 *  - The period, search, block / area and status filters apply to FCR tasks too.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, within, configure, waitFor } from '@testing-library/react';
import { mockApi, renderPage, type MockRoute } from '@/test-utils/page-harness';
import { baseRoutes, usePageTestLifecycle, role, SA, allowConsoleError } from '../../filter-management/__tests__/fm-test-kit';
import { DT_UTC, LocationProbe } from '../../cleaning-cycles/__tests__/cycles-fixtures';
import { MyTasksPage } from '../index';

usePageTestLifecycle();
configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 30000 });

const fcrTask = (id: string, over: Record<string, any> = {}) => ({
  id, itemType: 'AHU', filterId: null, filterName: null,
  ahuId: `ahu-${id}`, ahuName: `AHU-${id}`, areaId: 'ar1', areaName: 'Area 1', blockId: 'b1', blockName: 'Block A',
  requestId: `rq-${id}`, requestNumber: `FCR-0000${id}`, requestedByName: 'req1', requestRemarks: 'dust after shutdown',
  approvedByName: 'qa1', approvedAt: '2026-10-01T06:00:00.000Z', decisionRemarks: 'ok', completedAt: null,
  status: 'open', progress: { done: 1, total: 2 },
  filters: [
    { filterId: `f-${id}-1`, filterName: `F-${id}-1`, done: true, cleanedAt: '2026-10-02T06:00:00.000Z' },
    { filterId: `f-${id}-2`, filterName: `F-${id}-2`, done: false, cleanedAt: null },
  ],
  ...over,
});
const FCR_TASKS = [
  fcrTask('11'),
  fcrTask('12', {
    itemType: 'FILTER', filterId: 'f-12-9', filterName: 'F-12-9', ahuId: 'ahu-12', ahuName: 'AHU-12',
    areaId: 'ar2', areaName: 'Area 2', blockId: 'b2', blockName: 'Block B', progress: { done: 0, total: 1 },
    filters: [{ filterId: 'f-12-9', filterName: 'F-12-9', done: false, cleanedAt: null }],
  }),
  fcrTask('13', { status: 'done', completedAt: '2026-10-03T06:00:00.000Z', progress: { done: 2, total: 2 },
    filters: [
      { filterId: 'f-13-1', filterName: 'F-13-1', done: true, cleanedAt: '2026-10-02T06:00:00.000Z' },
      { filterId: 'f-13-2', filterName: 'F-13-2', done: true, cleanedAt: '2026-10-03T06:00:00.000Z' },
    ] }),
];

const CLEANER = role('OPERATOR', ['FILTER_OPERATE']);
const PM_ONLY = role('MANAGER', ['PM_READ', 'PM_EXECUTE']);

const fcrRoute = (tasks: any[] = FCR_TASKS): MockRoute => ({ path: '/api/fcr/tasks', body: { tasks } });
const dueRoute: MockRoute = { path: '/api/pm-schedules/due', body: { tasks: [], overdue: [], settings: { showOverdueSeparately: true } } };

function open(user: any, routes: MockRoute[]) {
  const api = mockApi([
    ...routes,
    { path: '/api/hierarchy/blocks', body: { data: [{ id: 'b1', name: 'Block A' }, { id: 'b2', name: 'Block B' }] } },
    { path: '/api/hierarchy/areas', body: { data: [{ id: 'ar1', name: 'Area 1', blockId: 'b1' }, { id: 'ar2', name: 'Area 2', blockId: 'b2' }] } },
    DT_UTC, ...baseRoutes(),
  ]);
  renderPage(<><MyTasksPage /><LocationProbe /></>, { user, api, route: '/my-tasks' });
  return api;
}
const cardOf = (title: string) => screen.getByRole('heading', { name: title }).closest('[data-testid="fcr-task-card"]') as HTMLElement;
const shownCount = () => screen.getByText(/^Showing/, { selector: 'div.mt-3' }).textContent;

describe('My Tasks — FCR tasks', () => {
  it('a FILTER_OPERATE operator sees the FCR tasks and never calls the PM feed or the hierarchy (no PM tiles)', async () => {
    const api = open(CLEANER, [fcrRoute()]);
    expect(await screen.findByRole('heading', { name: 'Filter cleaning requests (FCR)' })).toBeInTheDocument();
    expect(screen.getByText('(2 open · 1 done; clean with the FCR reason)')).toBeInTheDocument();
    expect(screen.getAllByTestId('fcr-task-card')).toHaveLength(3);
    expect(api.calls('GET', '/api/pm-schedules/due')).toHaveLength(0);
    expect(api.calls('GET', '/api/hierarchy/blocks')).toHaveLength(0);
    expect(screen.queryByText('Due Now')).toBeNull();
    expect(shownCount()).toBe('Showing 3 of 3 tasks');
    // Block / Area options come from the tasks themselves.
    expect([...(screen.getByLabelText('Block') as HTMLSelectElement).options].map((o) => o.text)).toEqual(['All blocks', 'Block A', 'Block B']);
    expect(api.unmatched).toEqual([]);
  });

  it('each card shows the request, its progress and status; the filters expand with done / to clean', async () => {
    open(CLEANER, [fcrRoute()]);
    await screen.findByRole('heading', { name: 'AHU-11' });
    const ahu = cardOf('AHU-11');
    expect(ahu).toHaveTextContent('AHU task');
    expect(within(ahu).getByTestId('fcr-task-status')).toHaveTextContent('Open');
    expect(ahu).toHaveTextContent('FCR-000011');
    expect(ahu).toHaveTextContent('Acknowledged by qa1 on 2026-10-01');
    expect(within(ahu).getByTestId('fcr-task-progress')).toHaveTextContent('1 of 2 filters cleaned');
    expect(ahu).toHaveTextContent('Reason: dust after shutdown · requested by req1');
    expect(within(ahu).queryAllByTestId('fcr-task-filter')).toHaveLength(0);
    fireEvent.click(within(ahu).getByRole('button', { name: 'Show filters of AHU-11' }));
    expect(within(ahu).getAllByTestId('fcr-task-filter').map((li) => li.textContent)).toEqual(['F-11-1· Done', 'F-11-2· To clean']);

    // A filter task names the filter, under its AHU.
    const filter = cardOf('F-12-9');
    expect(filter).toHaveTextContent('Filter task');
    expect(filter).toHaveTextContent('Block B/Area 2/AHU-12');
    expect(within(filter).getByTestId('fcr-task-progress')).toHaveTextContent('0 of 1 filter cleaned');

    // A done task: green, Completed, no Clean.
    const done = cardOf('AHU-13');
    expect(within(done).getByTestId('fcr-task-status')).toHaveTextContent('Done');
    expect(within(done).getByText('Completed')).toBeInTheDocument();
    expect(within(done).queryByRole('button', { name: 'Clean' })).toBeNull();
  });

  it('Clean opens the operations page on the AHU (and the filter) with reason FCR', async () => {
    open(CLEANER, [fcrRoute()]);
    await screen.findByRole('heading', { name: 'AHU-11' });
    fireEvent.click(within(cardOf('F-12-9')).getByRole('button', { name: 'Clean' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/filters?ahuId=ahu-12&filterId=f-12-9&reason=FCR');
  });

  it('an AHU task Clean opens the AHU with reason FCR', async () => {
    open(CLEANER, [fcrRoute()]);
    await screen.findByRole('heading', { name: 'AHU-11' });
    fireEvent.click(within(cardOf('AHU-11')).getByRole('button', { name: 'Clean' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/filters?ahuId=ahu-11&reason=FCR');
  });

  it('a PM-only role sees no FCR section and never calls the FCR feed', async () => {
    const api = open(PM_ONLY, [dueRoute, fcrRoute()]);
    expect(await screen.findByText('Nothing due right now')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Filter cleaning requests (FCR)' })).toBeNull();
    expect(api.calls('GET', '/api/fcr/tasks')).toHaveLength(0);
  });

  it('a Super Admin reads both feeds', async () => {
    const api = open(SA, [dueRoute, fcrRoute()]);
    expect(await screen.findByRole('heading', { name: 'Filter cleaning requests (FCR)' })).toBeInTheDocument();
    expect(screen.getByText('Due Now')).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/pm-schedules/due')).toHaveLength(1));
    expect(api.calls('GET', '/api/fcr/tasks')).toHaveLength(1);
  });

  it('search, block and status filters narrow the FCR tasks; the period is sent to the server', async () => {
    const api = open(CLEANER, [fcrRoute()]);
    await screen.findByRole('heading', { name: 'AHU-11' });
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'f-12' } });
    expect(screen.getAllByTestId('fcr-task-card')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'F-12-9' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: '' } });

    fireEvent.change(screen.getByLabelText('Block'), { target: { value: 'b1' } });
    expect(screen.getAllByTestId('fcr-task-card').map((c) => within(c).getByRole('heading').textContent)).toEqual(['AHU-11', 'AHU-13']);
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'complete' } });
    expect(screen.getAllByTestId('fcr-task-card').map((c) => within(c).getByRole('heading').textContent)).toEqual(['AHU-13']);
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'pending' } });
    expect(screen.getAllByTestId('fcr-task-card').map((c) => within(c).getByRole('heading').textContent)).toEqual(['AHU-11']);
    // PM-only statuses show no FCR task.
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'overdue' } });
    expect(screen.queryAllByTestId('fcr-task-card')).toHaveLength(0);
    expect(screen.getByText('No matching tasks')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Tasks from date'), { target: { value: '2026-10-01' } });
    await waitFor(() => expect(api.calls('GET', '/api/fcr/tasks').some((c) => c.url.includes('from=2026-10-01'))).toBe(true));
  });

  it('a feed failure is shown, not read as "nothing due"', async () => {
    allowConsoleError(/\[SWR Error\] database down/);
    open(CLEANER, [{ path: '/api/fcr/tasks', status: 500, body: { error: 'BOOM', message: 'database down' } }]);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the filter cleaning request tasks');
    expect(alert).toHaveTextContent('database down');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('Nothing due right now')).toBeNull();
  });
});
