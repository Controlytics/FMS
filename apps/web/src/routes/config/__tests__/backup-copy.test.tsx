import { describe, it, expect, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { mockApi, renderPage, type MockRoute } from '@/test-utils/page-harness';
import { BackupCopyPage, type NightlyBackupView } from '../backup-copy';
import { SUPER_ADMIN, commonRoutes, reauthRequired, resetEnv, signReauth, cancelReauth } from './config-test-helpers';

/**
 * Configuration -> Second Backup Copy (WAPT-48, operator 2026-12-22, DECISIONS #108). The folder is typed; every save
 * and Remove asks the password (UPDATE_BACKUP_COPY_FOLDER, always-on: the server answers 401 REAUTH_REQUIRED first);
 * the server's refusal is shown on the page.
 */
afterEach(resetEnv);

const PATH = '/api/backup/copy-folder';
const view = (over: Partial<NightlyBackupView> = {}): NightlyBackupView => ({
  backupFolder: 'C:\\ProgramData\\DigiLog\\backups',
  copyFolder: null,
  copyFolderSetAt: null,
  lastRun: null,
  warning: null,
  ...over,
});

function setup(body: NightlyBackupView, extra: MockRoute[] = []) {
  const api = mockApi([...extra, { path: PATH, body }, ...commonRoutes()]);
  renderPage(<BackupCopyPage />, { user: SUPER_ADMIN, api });
  return api;
}
const box = () => screen.getByLabelText('Folder on the server') as HTMLInputElement;

describe('Second Backup Copy page', () => {
  it('shows the backups folder, that nothing is set, and no run yet', async () => {
    setup(view());
    expect(await screen.findByText('C:\\ProgramData\\DigiLog\\backups')).toBeInTheDocument();
    expect(screen.getByText(/Not set: the backups are on this server only\./)).toBeInTheDocument();
    expect(screen.getByText(/No nightly backup has run on this server yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Remove second copy' })).toBeNull();
  });

  it('a save is answered with the password prompt, then sent again with the password', async () => {
    const api = setup(view(), [
      reauthRequired('PUT', PATH),
      { method: 'PUT', path: PATH, body: { success: true, ...view({ copyFolder: '\\\\files\\fms', copyFolderSetAt: '2026-12-22T09:00:00.000Z' }) } },
    ]);
    await screen.findByText('C:\\ProgramData\\DigiLog\\backups');
    fireEvent.change(box(), { target: { value: '  \\\\files\\fms  ' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    await signReauth('pw-48');
    await waitFor(() => expect(api.calls('PUT', PATH)).toHaveLength(2));
    expect(api.calls('PUT', PATH)[0].json).toEqual({ folder: '\\\\files\\fms' });
    expect(api.calls('PUT', PATH)[1].headers['x-reauth-password']).toBe('pw-48');
    expect(await screen.findByText(/Every nightly backup will also be copied to this folder\./)).toBeInTheDocument();
  });

  it('the server\'s refusal is shown on the page, and the typed text is kept', async () => {
    setup(view(), [
      reauthRequired('PUT', PATH),
      { method: 'PUT', path: PATH, status: 400, body: { error: 'BACKUP_COPY_FOLDER_UNUSABLE', message: 'That folder was not found. Create it first (for the server and administrators only), then save again.' } },
    ]);
    await screen.findByText('C:\\ProgramData\\DigiLog\\backups');
    fireEvent.change(box(), { target: { value: 'E:\\missing' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    await signReauth();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('That folder was not found. Create it first');
    expect(box().value).toBe('E:\\missing');
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled();
  });

  it('cancelling the password frees the button and sends nothing more', async () => {
    const api = setup(view(), [reauthRequired('PUT', PATH)]);
    await screen.findByText('C:\\ProgramData\\DigiLog\\backups');
    fireEvent.change(box(), { target: { value: 'E:\\copy' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    await cancelReauth();
    await waitFor(() => expect(screen.queryByPlaceholderText('Enter your password')).toBeNull());
    expect(api.calls('PUT', PATH)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('with a folder set: shows it, offers Remove (signed, sends an empty folder), and the last run with its copy', async () => {
    const api = setup(view({
      copyFolder: 'E:\\FMS-copy',
      copyFolderSetAt: '2026-12-20T09:00:00.000Z',
      lastRun: {
        result: 'OK', at: '2026-12-22T01:30:05.000Z', file: 'C:\\ProgramData\\DigiLog\\backups\\nightly-x.sql', detail: 'pg_dump OK',
        copy: { state: 'FAILED', to: 'E:\\FMS-copy', note: 'the copy failed: Access is denied.' },
      },
    }), [reauthRequired('PUT', PATH), { method: 'PUT', path: PATH, body: { success: true, ...view() } }]);
    await waitFor(() => expect(box().value).toBe('E:\\FMS-copy'));
    expect(screen.getByText('FAILED')).toBeInTheDocument();
    expect(screen.getByText('the copy failed: Access is denied.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check and save again' })).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove second copy' })); });
    await signReauth();
    await waitFor(() => expect(api.calls('PUT', PATH)).toHaveLength(2));
    expect(api.calls('PUT', PATH)[1].json).toMatchObject({ folder: '' });
    expect(await screen.findByText(/The second backup copy is switched off\./)).toBeInTheDocument();
  });

  it('a run made before the folder was last changed is shown grey with a note, not red', async () => {
    setup(view({
      copyFolder: 'E:\\new-copy',
      copyFolderSetAt: '2026-12-22T09:00:00.000Z',
      lastRun: {
        result: 'OK', at: '2026-12-22T01:30:05.000Z', file: 'x', detail: null,
        copy: { state: 'FAILED', to: 'E:\\old-copy', note: 'the folder was not found or could not be reached' },
      },
    }));
    const failed = await screen.findByText('FAILED');
    expect(failed.closest('dd')?.className).not.toMatch(/red/);
    expect(failed.closest('dd')).toHaveTextContent(/made before the second backup folder was last changed/);
    expect(screen.getByText('Copy to')).toBeInTheDocument();
  });

  it('a run after the change that failed is red, with no note', async () => {
    setup(view({
      copyFolder: 'E:\\copy',
      copyFolderSetAt: '2026-12-20T09:00:00.000Z',
      lastRun: { result: 'OK', at: '2026-12-22T01:30:05.000Z', file: 'x', detail: null, copy: { state: 'FAILED', to: 'E:\\copy', note: 'n' } },
    }));
    const failed = await screen.findByText('FAILED');
    expect(failed.closest('dd')?.className).toMatch(/red/);
    expect(failed.closest('dd')).not.toHaveTextContent(/last changed/);
  });
});
