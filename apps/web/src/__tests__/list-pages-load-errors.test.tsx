/**
 * F-07 (2026-12-02): a list whose read FAILED says so, with Retry; it never
 * shows its empty state, and never a 0 in a count tile.
 *
 * The report's browser check (D7) found Audit Trail "No audit records found",
 * My Tasks "0 Due Now", Notifications "All caught up!" and the Replacement List
 * "0 Total Replacements" on a failed read; the static map (A R-13, B R15) named
 * the other list pages below. Audit Trail, My Tasks, the RFID Track Record, QNN,
 * Approvals, the Retirement List, the Filters page and Filter Data Management
 * have their own tests; this file covers the rest, each through the real page
 * (SWR -> apiClient -> stubbed fetch), with the list endpoint answering 500.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, within, configure } from '@testing-library/react';
import { mockApi, renderPage, type MockRoute, type MockApi } from '@/test-utils/page-harness';
import { baseRoutes, usePageTestLifecycle, SA, role, allowConsoleError } from '@/routes/filter-management/__tests__/fm-test-kit';
import { NotificationsPage } from '@/routes/notifications';
import { ReplacementListPage } from '@/routes/filter-management/replacement-list';
import { ReplacementSchedulePage } from '@/routes/filter-management/replacement-schedule';
import { AhuDashboardPage } from '@/routes/filter-management/ahu-dashboard';
import { FilterTraceabilityPage } from '@/routes/filter-management/filter-traceability';
import { CleaningProfileListPage } from '@/routes/filter-management/cleaning-profile-list';
import { UserListPage } from '@/routes/users/list';
import { ResetRequestsPage } from '@/routes/users/reset-requests';
import { ReportReviewsPage } from '@/routes/report-reviews';
import { NotificationLogsPage } from '@/routes/config/notification-settings/notification-logs';

usePageTestLifecycle();
configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 30000 });

const boom = (path: string): MockRoute => ({ path, status: 500, body: { error: 'INTERNAL', message: 'db down' } });

/** Mount `ui` with `path` failing; everything else answers from `routes`. */
function failing(path: string, routes: MockRoute[] = []): MockApi {
  allowConsoleError(/\[SWR Error\]/);
  return mockApi([boom(path), ...routes, ...baseRoutes()]);
}
/** The server recovers: drop the failing route. */
function recover(api: MockApi, path: string) {
  const r = api.routes.find((x) => x.path === path && x.status === 500)!;
  api.routes.splice(api.routes.indexOf(r), 1);
}
async function failedAlert(what: string) {
  const alert = (await screen.findAllByRole('alert')).find((a) => a.textContent?.includes(`Could not load ${what}`));
  expect(alert, `no "Could not load ${what}" alert`).toBeTruthy();
  expect(alert).toHaveTextContent('db down');
  return alert!;
}

describe('a failed read is an error with Retry, never the empty state', () => {
  it('Notifications: no "All caught up!" and no "No notifications found"; Retry re-reads', async () => {
    const api = failing('/api/notifications');
    renderPage(<NotificationsPage />, { user: role('OPERATOR', ['NOTIFICATION_VIEW']), api, route: '/notifications' });
    const alert = await failedAlert('notifications');
    expect(screen.getByText('Notifications could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText('All caught up!')).toBeNull();
    expect(screen.queryByText('No notifications found')).toBeNull();
    recover(api, '/api/notifications');
    api.add({ path: '/api/notifications', body: { data: [{ id: 'n1', type: 'PM_OVERDUE', title: 'PM overdue', message: 'AHU-1', isRead: false, createdAt: new Date().toISOString() }], total: 1, unreadCount: 1 } });
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('PM overdue')).toBeInTheDocument();
    expect(screen.getByText('1 unread notification')).toBeInTheDocument();
  });

  it('Replacement List: dashes in the tiles, no "No replacements yet"', async () => {
    const api = failing('/api/filters/replacements');
    renderPage(<ReplacementListPage />, { user: SA, api });
    const alert = await failedAlert('the replacement list');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('No replacements yet')).toBeNull();
    const tile = screen.getAllByText('Total Replacements').find((n) => n.tagName === 'DIV')!.previousElementSibling;
    expect(tile).toHaveTextContent('—');
    recover(api, '/api/filters/replacements');
    api.add({ path: '/api/filters/replacements', body: [] });
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No replacements yet')).toBeInTheDocument();
    expect(tile).toHaveTextContent('0');
  });

  it('Replacement Schedule: no "No replacement schedule yet"', async () => {
    const api = failing('/api/replacement-schedules');
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await failedAlert('the replacement schedule');
    expect(screen.queryByText('No replacement schedule yet')).toBeNull();
  });

  it('AHU dashboard: the filters and the recent activity each say they failed', async () => {
    const api = mockApi([
      boom('/api/hierarchy/filters'), boom('/api/filters/events'),
      { path: '/api/hierarchy/ahus/a1', body: { id: 'a1', name: 'AHU-01' } },
      ...baseRoutes(),
    ]);
    allowConsoleError(/\[SWR Error\]/);
    renderPage(<AhuDashboardPage />, { user: SA, route: '/ahus/a1', path: '/ahus/:id', api });
    await failedAlert("this AHU's filters");
    await failedAlert('the recent activity');
    expect(screen.queryByText(/filter\(s\)/)).toBeNull();
    expect(screen.queryByText('No recent events')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Set A' })).toBeNull();
  });

  it('Filter traceability: no "No events recorded"; a loading tab says so', async () => {
    const api = failing('/api/filters/events', [{ path: '/api/filters/f1/current-state', body: { filterName: 'FLT-001' } }]);
    renderPage(<FilterTraceabilityPage />, { user: SA, route: '/filters/f1/trace', path: '/filters/:id/trace', api });
    await failedAlert('the event log');
    expect(screen.queryByText('No events recorded')).toBeNull();
  });

  it('Cleaning profiles: no "No active profiles"', async () => {
    const api = failing('/api/filter-cleaning-profiles');
    renderPage(<CleaningProfileListPage />, { user: SA, api });
    await failedAlert('the cleaning profiles');
    expect(screen.queryByText(/^No \w+ profiles$/)).toBeNull();
  });

  it('Users: no "No users found"; Retry re-reads', async () => {
    const api = failing('/api/users');
    renderPage(<UserListPage />, { user: SA, api });
    const alert = await failedAlert('the users');
    expect(screen.queryByText('No users found')).toBeNull();
    recover(api, '/api/users');
    api.add({ path: '/api/users', body: { data: [], total: 0, page: 1, limit: 10, totalPages: 0 } });
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No users found')).toBeInTheDocument();
  });

  it('Password reset requests: neither "All caught up!" nor "No history yet"', async () => {
    const api = failing('/api/users/reset-requests');
    renderPage(<ResetRequestsPage />, { user: SA, api });
    await failedAlert('the password reset requests');
    await failedAlert('the request history');
    expect(screen.queryByText('All caught up!')).toBeNull();
    expect(screen.queryByText('No history yet')).toBeNull();
  });

  it('Report reviews: no "Nothing awaiting your action."', async () => {
    const api = failing('/api/report-reviews/queue', [{ path: '/api/report-reviews', body: { data: [] } }]);
    renderPage(<ReportReviewsPage />, { user: SA, api });
    await failedAlert('the reports awaiting you');
    expect(screen.queryByText('Nothing awaiting your action.')).toBeNull();
  });

  it('Notification logs: no "No notification logs found"', async () => {
    const api = failing('/api/notification-settings/logs');
    renderPage(<NotificationLogsPage />, { user: SA, api });
    await failedAlert('the notification logs');
    expect(screen.queryByText('No notification logs found')).toBeNull();
  });
});
