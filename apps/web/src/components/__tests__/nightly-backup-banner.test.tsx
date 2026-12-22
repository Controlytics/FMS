import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, cleanup, waitFor } from '@testing-library/react';
import { mockApi, renderPage, type TestUser } from '@/test-utils/page-harness';
import { commonConfigRoutes } from '@/routes/users/__tests__/support/page-findings';
import { NightlyBackupBanner } from '../nightly-backup-banner';
import type { NightlyBackupView } from '@/routes/config/backup-copy';

/**
 * WAPT-48 (operator 2026-12-22, DECISIONS #108): the Super Admin is told when the nightly backup failed or is old, and
 * when its copy to the second backup folder failed or never happened. The endpoint is SUPER_ADMIN-only.
 */
const SA: TestUser = { id: 'u-sa', fullName: 'Asha Rao', role: 'SUPER_ADMIN', permissions: [] };
const ADMIN: TestUser = { id: 'u-ad', fullName: 'Ad Min', role: 'ADMIN', permissions: ['BACKUP_MANAGE'] };
const URL = '/api/system-health/nightly-backup';
const body = (over: Partial<NightlyBackupView> = {}): NightlyBackupView => ({
  backupFolder: 'C:\\ProgramData\\DigiLog\\backups', copyFolder: 'E:\\copy', copyFolderSetAt: '2026-12-20T09:00:00.000Z',
  lastRun: { result: 'OK', at: '2026-12-22T01:30:05.000Z', file: 'x', detail: 'pg_dump OK', copy: { state: 'OK', to: 'E:\\copy\\x', note: 'copied' } },
  warning: null, ...over,
});
const show = (b: NightlyBackupView, user: TestUser = SA) => {
  const api = mockApi([...commonConfigRoutes(), { path: URL, body: b }]);
  renderPage(<NightlyBackupBanner />, { user, api });
  return api;
};

afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('nightly backup banner', () => {
  it('BACKUP_FAILED: red, with the reason', async () => {
    show(body({ warning: { kind: 'BACKUP_FAILED' }, lastRun: { result: 'FAIL', at: '2026-12-22T01:30:05.000Z', file: null, detail: 'pg_dump exited 1', copy: { state: 'NOT_TRIED', to: null, note: 'no backup was made' } } }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/The last nightly database backup failed/);
    expect(alert).toHaveTextContent('pg_dump exited 1');
    expect(alert.className).toMatch(/red/);
  });

  it('COPY_FAILED: red, says the backup is fine but on this server only, links to the page', async () => {
    show(body({ warning: { kind: 'COPY_FAILED' }, lastRun: { result: 'OK', at: '2026-12-22T01:30:05.000Z', file: 'x', detail: null, copy: { state: 'FAILED', to: 'E:\\copy', note: 'the copy failed: Access is denied.' } } }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/was not copied to the second backup folder/);
    expect(alert).toHaveTextContent('the copy failed: Access is denied.');
    expect(alert).toHaveTextContent(/The backup itself is fine, but it is on this server only/);
    expect(screen.getByRole('link', { name: /Second Backup Copy/ })).toHaveAttribute('href', '/config/backup-copy');
    expect(alert.className).toMatch(/red/);
  });

  it('BACKUP_STALE and COPY_MISSING: amber, with the hours', async () => {
    show(body({ warning: { kind: 'BACKUP_STALE', hours: 50 } }));
    let alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/The last nightly database backup is 50 hours old/);
    expect(alert.className).toMatch(/amber/);
    cleanup();
    show(body({ warning: { kind: 'COPY_MISSING', hours: 40 } }));
    alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No backup has been copied to the second backup folder in the 40 hours since it was set.');
    expect(alert.className).toMatch(/amber/);
  });

  it('shows nothing when all is well', async () => {
    const api = show(body());
    await waitFor(() => expect(api.calls('GET', URL)).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('never asks for another role, even one that manages backups', async () => {
    const api = show(body({ warning: { kind: 'BACKUP_FAILED' } }), ADMIN);
    await waitFor(() => expect(api.calls('GET', '/api/auth/me')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(api.calls('GET', URL)).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
