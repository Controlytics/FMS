import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react';
import { mockApi, renderPage, clearGlobalSwrCache, type TestUser, type MockRoute } from '@/test-utils/page-harness';
import { commonConfigRoutes } from '@/routes/users/__tests__/support/page-findings';
import { expectAllControlsNamed } from '@/components/__tests__/support/a11y';
import { ServicesPage, taskResultText, durationText, type ServicesData, type WindowsData, type JobStatus } from '../index';

/**
 * Services page (2026-12-04, Super Admin only). The page shows what runs on the
 * server and offers Restart / Stop / Start / Run now; every action is a reason
 * + the password (always: the API answers REAUTH_REQUIRED first) + an audit row.
 */
vi.setConfig({ testTimeout: 20_000 });

const SA: TestUser = { id: 'u-sa', username: 'sa1', fullName: 'Asha Rao', role: 'SUPER_ADMIN', permissions: [] };

const job = (id: string, label: string, over: Partial<JobStatus> = {}): JobStatus => ({
  id, label, description: `${label} description`, scheduleText: 'Every day at 00:10', stopWarning: `${label}: while stopped, nothing is cleaned.`,
  available: true, unavailableReason: null, stopped: null, nextRunAt: '2026-12-05T00:10:00.000Z',
  running: false, lastStartedAt: null, lastFinishedAt: null, lastResult: null, lastError: null, lastDurationMs: null, lastTrigger: null,
  ...over,
});

function coreData(over: { stopped?: boolean } = {}): ServicesData {
  return {
    checkedAt: '2026-12-04T10:00:00.000Z',
    api: { pid: 4242, startedAt: '2026-12-04T08:00:00.000Z', nodeVersion: 'v20.18.0' },
    database: { connected: true, version: '18.1', startedAt: '2026-12-04T07:59:00.000Z' },
    jobs: [
      job('session_sweep', 'Session clean-up (auto logout)', { lastResult: 'OK', lastStartedAt: '2026-12-04T09:55:00.000Z', lastDurationMs: 120, lastTrigger: 'schedule' }),
      job('photo_orphan_sweep', 'Photo clean-up', over.stopped
        ? { stopped: { at: '2026-12-04T09:00:00.000Z', by: 'sa1', reason: 'Disk check' }, nextRunAt: null }
        : {}),
      job('log_retention', 'Log clean-up', { available: false, unavailableReason: 'File logging is off on this server', nextRunAt: null }),
      job('pm_overdue_check', 'PM overdue check', { lastResult: 'FAILED', lastError: 'Failed (code P1001). The services log has the details.', lastStartedAt: '2026-12-04T03:00:00.000Z', lastDurationMs: 30, lastTrigger: 'start-up' }),
    ],
    startupSteps: [
      { id: 'notification_retry_recovery', label: 'Close interrupted notifications', description: 'Closes e-mails left RETRYING.', running: false, lastStartedAt: '2026-12-04T08:00:01.000Z', lastFinishedAt: '2026-12-04T08:00:01.000Z', lastResult: 'OK', lastError: null, lastDurationMs: 12, lastTrigger: 'start-up' },
    ],
  };
}

function windowsData(installed: boolean, backupStopped = false): WindowsData {
  const svc = (key: 'api' | 'database', name: string, label: string) => ({
    key, name, label, installed, state: installed ? 'Running' : null, startMode: installed ? 'Auto' : null, pid: installed ? 7 : null, startedAt: null, restartAvailable: installed,
  });
  const task = (key: string, name: string, label: string, state: string) => ({
    key, name, label, description: `${label} description`, stopWarning: `${label}: NO automatic backup is taken.`,
    installed, state: installed ? state : null, lastRunAt: installed ? '2026-12-04T01:30:00.000Z' : null, lastResult: installed ? 0 : null, nextRunAt: installed ? '2026-12-05T01:30:00.000Z' : null,
  });
  return {
    checkedAt: '2026-12-04T10:00:00.000Z', platformSupported: true, error: null,
    services: [svc('api', 'DigiLogAPI', 'FMS API (web + tablet server)'), svc('database', 'DigiLogDB', 'FMS Database (PostgreSQL)')],
    tasks: [
      task('nightly-backup', 'DigiLog Nightly Backup', 'Nightly database backup', backupStopped ? 'Disabled' : 'Ready'),
      task('certificate-check', 'DigiLog Certificate Check', 'Certificate check', 'Ready'),
    ],
  };
}

function routes(o: { stopped?: boolean; installed?: boolean; backupStopped?: boolean } = {}): MockRoute[] {
  return [
    ...commonConfigRoutes(),
    { path: '/api/config/action-reauth/my-actions', body: { actions: [] } },
    { path: '/api/services', body: coreData({ stopped: o.stopped }) },
    { path: '/api/services/windows', body: windowsData(o.installed ?? true, o.backupStopped) },
  ];
}

async function signWith(password: string) {
  fireEvent.change(await screen.findByPlaceholderText('Enter your password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: /^(Confirm|Verify)/ }));
}

afterEach(async () => { cleanup(); await clearGlobalSwrCache(); sessionStorage.clear(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('Services page', () => {
  it('shows the server, every job with its state, the Windows tasks and the start-up checks', async () => {
    renderPage(<ServicesPage />, { user: SA, api: mockApi(routes()) });
    const sweep = await screen.findByTestId('job-session_sweep');
    expect(sweep).toHaveTextContent('Scheduled');
    expect(sweep).toHaveTextContent('Completed');
    expect(within(screen.getByTestId('job-log_retention')).getByText('Not on this server')).toBeInTheDocument();
    expect(within(screen.getByTestId('job-log_retention')).getByRole('button', { name: 'Stop' })).toBeDisabled();
    expect(screen.getByTestId('job-pm_overdue_check')).toHaveTextContent('Failed (code P1001)');
    expect(screen.getByText(/Process 4242/)).toBeInTheDocument();
    expect(screen.getByText('PostgreSQL 18.1')).toBeInTheDocument();
    expect(await screen.findByTestId('task-nightly-backup')).toHaveTextContent('Succeeded');
    expect(screen.getByTestId('step-notification_retry_recovery')).toHaveTextContent('Completed');
    // installed server: both Restart buttons on
    for (const b of screen.getAllByRole('button', { name: 'Restart' })) expect(b).toBeEnabled();
    expect(screen.queryByTestId('stopped-banner')).toBeNull();
    expectAllControlsNamed();
  });

  it('a red banner names every stopped job and task with its consequence', async () => {
    renderPage(<ServicesPage />, { user: SA, api: mockApi(routes({ stopped: true, backupStopped: true })) });
    const banner = await screen.findByTestId('stopped-banner');
    await waitFor(() => expect(banner).toHaveTextContent('2 jobs are stopped'));
    expect(banner).toHaveTextContent('Photo clean-up: while stopped, nothing is cleaned.');
    expect(banner).toHaveTextContent('Nightly database backup: NO automatic backup is taken.');
    const row = screen.getByTestId('job-photo_orphan_sweep');
    expect(row).toHaveTextContent('Stopped');
    expect(row).toHaveTextContent('By sa1');
    expect(within(row).getByRole('button', { name: 'Start' })).toBeEnabled();
    expect(within(screen.getByTestId('task-nightly-backup')).getByRole('button', { name: 'Run now' })).toBeDisabled();
    // A stopped JOB may still be run once by hand; the dialog says it stays stopped.
    fireEvent.click(within(row).getByRole('button', { name: 'Run now' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('it stays stopped until you start it again');
  });

  it('Stop: reason first (button off until 5 characters), then the password, then the signed request', async () => {
    const api = mockApi([
      { method: 'POST', path: '/api/services/jobs/session_sweep/stop', status: 401, times: 1, body: { error: 'REAUTH_REQUIRED', message: 'This action requires password re-authentication.', action: 'STOP_SCHEDULED_JOB' } },
      { method: 'POST', path: '/api/services/jobs/session_sweep/stop', body: { id: 'session_sweep', stopped: true } },
      ...routes(),
    ]);
    renderPage(<ServicesPage />, { user: SA, api });
    const row = await screen.findByTestId('job-session_sweep');
    fireEvent.click(within(row).getByRole('button', { name: 'Stop' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Stop: Session clean-up (auto logout)');
    expect(dialog).toHaveTextContent('while stopped, nothing is cleaned');
    const confirm = screen.getByTestId('services-confirm');
    fireEvent.change(screen.getByTestId('services-reason'), { target: { value: 'abc' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByTestId('services-reason'), { target: { value: '  Disk maintenance  ' } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await signWith('Pw@12345');
    await waitFor(() => expect(api.calls('POST', '/api/services/jobs/session_sweep/stop')).toHaveLength(2));
    const [unsigned, signed] = api.calls('POST', '/api/services/jobs/session_sweep/stop');
    expect(unsigned.json).toEqual({ reason: 'Disk maintenance' });
    expect(signed.headers['x-reauth-password']).toBe('Pw@12345');
    expect(signed.json).toEqual({ reason: 'Disk maintenance', _currentPassword: 'Pw@12345' });
    await waitFor(() => expect(screen.queryByTestId('services-confirm')).toBeNull());
  });

  it('a refusal is shown with the server\'s message and the dialog stays open', async () => {
    const api = mockApi([
      { method: 'POST', path: '/api/services/windows/database/restart', status: 502, body: { error: 'WINDOWS_COMMAND_FAILED', message: 'Windows refused to start "DigiLog Restart Database": Access is denied.' } },
      ...routes(),
    ]);
    renderPage(<ServicesPage />, { user: SA, api });
    await screen.findByTestId('job-session_sweep');
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Restart' })[1]).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button', { name: 'Restart' })[1]);
    expect(await screen.findByRole('dialog')).toHaveTextContent('The FMS API is stopped first');
    fireEvent.change(screen.getByTestId('services-reason'), { target: { value: 'Database slow' } });
    fireEvent.click(screen.getByTestId('services-confirm'));
    expect(await screen.findByText(/Access is denied/)).toBeInTheDocument();
    expect(screen.getByTestId('services-confirm')).toBeEnabled();
  });

  it('a first run still in progress says Running…, never "not run", and Run now is off', async () => {
    const data = coreData();
    data.jobs[0] = job('session_sweep', 'Session clean-up (auto logout)', { running: true, lastStartedAt: '2026-12-04T09:59:58.000Z', lastTrigger: 'manual' });
    renderPage(<ServicesPage />, { user: SA, api: mockApi([...routes().filter((r) => r.path !== '/api/services'), { path: '/api/services', body: data }]) });
    const row = await screen.findByTestId('job-session_sweep');
    expect(row).toHaveTextContent('Running…');
    expect(row).not.toHaveTextContent('Not run since the API started');
    expect(within(row).getByRole('button', { name: 'Run now' })).toBeDisabled();
  });

  it('on a computer without the FMS services, Restart is off and says why', async () => {
    renderPage(<ServicesPage />, { user: SA, api: mockApi(routes({ installed: false })) });
    await screen.findByText(/Not installed as a Windows service on this computer \(DigiLogAPI\)/);
    for (const b of screen.getAllByRole('button', { name: 'Restart' })) expect(b).toBeDisabled();
    expect(within(screen.getByTestId('task-nightly-backup')).getByText('Not installed')).toBeInTheDocument();
  });
});

describe('Services page helpers', () => {
  it('reads Windows Task Scheduler result codes', () => {
    expect(taskResultText(0)).toBe('Succeeded');
    expect(taskResultText(0x41303)).toBe('Has not run yet');
    expect(taskResultText(1)).toBe('Failed (code 0x1)');
    expect(taskResultText(-2147024891)).toBe('Failed (code 0x80070005)');
    expect(taskResultText(null)).toBe('');
  });
  it('formats durations', () => {
    expect(durationText(120)).toBe('120 ms');
    expect(durationText(2500)).toBe('2.5 s');
    expect(durationText(180_000)).toBe('3 min');
  });
});
