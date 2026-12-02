/**
 * Tablet shell — My Tasks when the read FAILS, and DATE columns in every zone
 * (2026-12-02).
 *
 * The web My Tasks rule (A3 / F-07, components/ui/load-error.tsx), now on the
 * tablet copy: a failed read is an error with Retry, never "Nothing due right
 * now" and never a 0 in the toggles; a failed 30 s refresh keeps the tasks and
 * says they may be out of date. Offline, the cached list is shown exactly as
 * before — an offline read is not a load failure.
 *
 * A14: a PM visit's planned date and window end, and a replacement row's window
 * end, are DATE columns (UTC midnight). In a zone west of UTC they named the day
 * before; they now show their own calendar day.
 *
 * Same boundary fakes as wrapper-tasks.test.tsx.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { mutate as globalMutate } from 'swr';
import { clearGlobalSwrCache } from '@/test-utils/page-harness';
import { useMobileLifecycle, flush, seedCache, allowConsoleError } from './support/mobile-kit';
import { renderWrapper } from './support/wrapper-harness';

vi.mock('@/lib/connectivity', async () => (await import('./support/fakes')).connectivityModule);
vi.mock('@/lib/sync-engine', async () => (await import('./support/fakes')).syncEngineModule);
vi.mock('@/lib/sync-since', async () => (await import('./support/fakes')).syncSinceModule);
vi.mock('@/lib/offline-sync-service', async (orig) => ({ ...(await orig() as any), syncAllDataForOffline: (await import('./support/fakes')).fakeSyncAllDataForOffline }));
vi.mock('@capacitor/app', async () => (await import('./support/fakes')).capacitorAppModule);
vi.mock('../mobile-operations', () => ({ MobileOperationsPage: () => <div data-testid="ops">ops</div> }));

useMobileLifecycle();

const T1 = { entryId: 'e1', ahuId: 'h1', ahuName: 'AHU-01', blockId: 'b1', blockName: 'North', overallStatus: 'pending',
  plannedDate: '2026-10-21T00:00:00.000Z', cleanedCount: 0, totalFilters: 1, filters: [] };
const O1 = { entryId: 'o1', ahuId: 'h3', ahuName: 'AHU-03', blockId: 'b2', blockName: 'South', overallStatus: 'overdue',
  windowEnd: '2026-10-10T00:00:00.000Z', cleanedCount: 0, totalFilters: 2, filters: [] };
const DUE = { tasks: [T1], overdue: [O1] };
const BUSY = { status: 503, body: { error: 'SERVICE_BUSY', message: 'Busy, try again' } };

async function openTasks(o: Parameters<typeof renderWrapper>[0] = {}) {
  const view = renderWrapper({ due: DUE, ...o });
  fireEvent.click(await screen.findByRole('button', { name: /My Tasks/ }));
  await screen.findByRole('heading', { name: 'My Tasks' });
  return view;
}
const toggle = (label: string) => screen.getAllByRole('button').find((b) => b.firstElementChild?.textContent === label)!;
const ahuNames = () => screen.queryAllByRole('heading', { level: 3 }).map((h) => h.textContent).filter((t) => /^AHU-/.test(t ?? ''));

describe('My Tasks (tablet) — a failed load', () => {
  it('shows the error with Retry: never "Nothing due right now", never a 0 in the toggles; Retry loads the tasks', async () => {
    allowConsoleError(/\[SWR Error\]/);
    const { api } = await openTasks({ routes: [{ path: '/api/pm-schedules/due', ...BUSY, times: 1 }] });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the PM tasks');
    expect(alert).toHaveTextContent('Busy, try again');
    expect(screen.queryByText('Nothing due right now')).toBeNull();
    for (const label of ['All', 'Pending', 'Completed', 'Overdue']) expect(toggle(label)).toHaveTextContent(`${label}—`);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(ahuNames()).toEqual(['AHU-01', 'AHU-03']));
    expect(screen.queryByText('Could not load the PM tasks')).toBeNull();
    expect(toggle('All')).toHaveTextContent('All2');
    expect(api.calls('GET', '/api/pm-schedules/due').length).toBeGreaterThanOrEqual(2);
  });

  it('a lost link says the server could not be reached', async () => {
    allowConsoleError(/\[SWR Error\]|Failed to fetch/);
    await openTasks({ routes: [{ path: '/api/pm-schedules/due', body: () => { throw new TypeError('Failed to fetch'); } }] });
    expect(await screen.findByRole('alert')).toHaveTextContent('The server could not be reached');
    expect(screen.queryByText('Nothing due right now')).toBeNull();
  });

  it('PM switched off is configuration, not a failure: its notice, no error, no empty state', async () => {
    allowConsoleError(/\[SWR Error\]/);
    await openTasks({ routes: [{ path: '/api/pm-schedules/due', status: 400, body: { error: 'PM_DISABLED', message: 'PM scheduling module is not enabled' } }] });
    expect(await screen.findByText(/Preventive Maintenance scheduling is disabled/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Nothing due right now')).toBeNull();
  });

  it('online with the cached list from an earlier read: the rows stay, marked as possibly out of date', async () => {
    allowConsoleError(/\[SWR Error\]/);
    await seedCache({ 'due-tasks': { tasks: [T1], overdue: [] } });
    await openTasks({ routes: [{ path: '/api/pm-schedules/due', ...BUSY }] });
    const notice = (await screen.findByText('Could not refresh the PM tasks')).closest('[role="status"]') as HTMLElement;
    expect(notice).toHaveTextContent('Showing the last loaded list. Busy, try again');
    expect(ahuNames()).toEqual(['AHU-01']);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('My Tasks (tablet) — a failed refresh', () => {
  it('keeps the tasks and their counts, shows a "could not refresh" notice; Retry re-reads', async () => {
    allowConsoleError(/\[SWR Error\]/);
    await clearGlobalSwrCache();
    const { api } = await openTasks({ globalCache: true });
    await waitFor(() => expect(ahuNames()).toEqual(['AHU-01', 'AHU-03']));
    const fail = { path: '/api/pm-schedules/due', ...BUSY };
    api.add(fail);
    await act(async () => { await globalMutate('/api/pm-schedules/due'); });
    const notice = (await screen.findByText('Could not refresh the PM tasks')).closest('[role="status"]') as HTMLElement;
    expect(notice).toHaveTextContent('Busy, try again');
    expect(ahuNames()).toEqual(['AHU-01', 'AHU-03']);
    expect(toggle('All')).toHaveTextContent('All2');
    expect(screen.queryByRole('alert')).toBeNull();
    api.routes.splice(api.routes.indexOf(fail), 1);
    fireEvent.click(within(notice).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('Could not refresh the PM tasks')).toBeNull());
    expect(ahuNames()).toEqual(['AHU-01', 'AHU-03']);
  });
});

describe('My Tasks (tablet) — offline is unchanged', () => {
  it('the cached list and the connection notice; no error, no stale notice', async () => {
    await seedCache({ 'due-tasks': { tasks: [T1], overdue: [O1] } });
    await openTasks({ online: false });
    expect(await screen.findByText('My Tasks requires an internet connection.')).toBeInTheDocument();
    await waitFor(() => expect(ahuNames()).toEqual(['AHU-01', 'AHU-03']));
    expect(toggle('All')).toHaveTextContent('All2');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Could not (load|refresh)/)).toBeNull();
  });

  it('offline with nothing cached: still only the connection notice (and the empty state), as before', async () => {
    await openTasks({ online: false });
    expect(await screen.findByText('My Tasks requires an internet connection.')).toBeInTheDocument();
    expect(screen.getByText('Nothing due right now')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// A14: DATE columns on their own calendar day, whatever the zone.
const zoneNow = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
let restoreZone: (() => void) | null = null;
function pinZone(tz: string) {
  const prevEnv = process.env.TZ;
  const prevZone = zoneNow();
  process.env.TZ = tz;
  restoreZone = () => {
    if (prevEnv === undefined) delete process.env.TZ; else process.env.TZ = prevEnv;
    if (zoneNow() !== prevZone) process.env.TZ = prevZone;
  };
}
afterEach(() => { restoreZone?.(); restoreZone = null; });

describe('DATE columns in New York (A14)', () => {
  const NY = { path: '/api/config/datetime/current', body: { dateFormat: 'DD-MMM-YYYY', timeFormat: '24-hour', timezone: 'America/New_York' } };

  it('a PM visit planned on 21 Oct shows 21 Oct, an overdue window closing 10 Oct shows 10 Oct', async () => {
    pinZone('America/New_York');
    await openTasks({ routes: [NY] });
    const card = (await screen.findByRole('heading', { name: 'AHU-01' })).closest('div.bg-white') as HTMLElement;
    // The configured format is in force (not the first-paint default) …
    await waitFor(() => expect(card).toHaveTextContent('21-Oct-2026 • 0/1 cleaned'));
    expect(card).not.toHaveTextContent('20-Oct-2026');
    const overdue = screen.getByRole('heading', { name: 'AHU-03' }).closest('div.bg-white') as HTMLElement;
    expect(overdue).toHaveTextContent('Window closed 10-Oct-2026');
    expect(overdue).not.toHaveTextContent('09-Oct-2026');
  });

  it('a replacement task due by 05 Nov shows 05 Nov', async () => {
    pinZone('America/New_York');
    renderWrapper({
      routes: [NY],
      replTasks: [{ id: 'r1', ahuId: 'h1', ahuName: 'AHU-01', computedStatus: 'DUE', filterMicron: '0.3', filterSize: '610x610',
        windowEnd: '2026-11-05T00:00:00.000Z', qty: 2, qtyRemaining: 2, replaced: 0, total: 2 }],
    });
    const tile = await screen.findByRole('button', { name: /Replacement Tasks/ });
    await waitFor(() => expect(tile).toHaveTextContent('1'));
    fireEvent.click(tile);
    await screen.findByRole('heading', { name: 'Replacement Tasks' });
    await waitFor(() => expect(document.body.textContent).toContain('due by 05-Nov-2026'));
    expect(document.body.textContent).not.toContain('04-Nov-2026');
    await flush(30);
  });
});
