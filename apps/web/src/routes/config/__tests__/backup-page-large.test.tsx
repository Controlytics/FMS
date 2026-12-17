/**
 * Backup & Restore: a file over 100 MB goes the large way through the SAME "Restore from Backup" section
 * (operator 2026-12-17, DECISIONS #91). The upload / check / restore calls are the lib's (`@/lib/large-backup`,
 * tested on its own); here the page: same card ("Backup file is valid"), same dialog and reason, same password,
 * then "Restore in progress" while the application is stopped, and the same result ("Restore Successful",
 * "Database restored successfully", signed out) or a rolled-back failure.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, act, configure } from '@testing-library/react';
import { mockApi, renderPage } from '@/test-utils/page-harness';
import { BackupRestorePage } from '../backup';
import { SUPER_ADMIN, commonRoutes, resetEnv, signReauth } from './config-test-helpers';

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const lib = vi.hoisted(() => ({
  upload: vi.fn(), start: vi.fn(), wait: vi.fn(), status: vi.fn(), forget: vi.fn(),
}));
vi.mock('@/lib/large-backup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/large-backup')>()),
  uploadLargeBackup: lib.upload,
  startLargeRestore: lib.start,
  waitForRestoreOutcome: lib.wait,
  getRestoreStatus: lib.status,
  forgetLargeUpload: lib.forget,
}));

afterEach(() => { vi.clearAllMocks(); resetEnv(); sessionStorage.clear(); });

const ADMIN = { role: 'ADMIN', permissions: ['BACKUP_RESTORE', 'BACKUP_EXPORT'] };
const GB = 1024 ** 3;

function check(over: Record<string, unknown> = {}) {
  return {
    format: 'dump', sizeBytes: 3 * GB, contentSha256: 'a'.repeat(64), signature: { state: 'signed', signedAt: '2026-12-17T01:30:00Z' },
    createdAt: '2026-12-17T01:30:00Z', pgDumpVersion: '18.3', tableCount: 62, sameHistory: true,
    historyNote: "The backup's audit trail is part of this server's.", auditTip: { position: '9', id: 'x' }, problems: [], ...over,
  };
}
function view(over: Record<string, unknown> = {}, checkOver: Record<string, unknown> = {}) {
  return {
    id: '11111111-2222-4333-8444-555555555555', fileName: 'big.dump', size: 3 * GB, chunkSize: 16 * 1024 * 1024, chunkCount: 192,
    receivedCount: 192, missing: [], state: 'checked', check: check(checkOver), error: null, checkedAt: '2026-12-17T10:00:00Z', checkStep: null, ...over,
  };
}

function setup(user = SUPER_ADMIN) {
  const api = mockApi([
    { path: '/api/config/backup-format/current', body: { defaultFormat: 'dump' } },
    ...commonRoutes({ reauth: ['RESTORE_BACKUP'] }),
  ]);
  const page = renderPage(<BackupRestorePage />, { user, api });
  return { api, container: page.container };
}

async function pickLarge(container: HTMLElement, size = 3 * GB) {
  const file = new File(['x'], 'big.dump', { type: 'application/octet-stream' });
  Object.defineProperty(file, 'size', { value: size });
  await act(async () => {
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
  });
  return file;
}

async function confirmWithReason(reason = 'Move the plant data to the new server') {
  fireEvent.click(await screen.findByRole('button', { name: /Restore Database from This Backup/ }));
  await screen.findByRole('heading', { name: /Confirm Database Restore/ });
  fireEvent.change(screen.getByTestId('restore-reason'), { target: { value: reason } });
}

describe('Backup - a backup over 100 MB', () => {
  it('uploads through the lib (never /validate), shows progress, then the same "Backup file is valid" card', async () => {
    let report: ((sent: number, total: number, phase: string, step?: string) => void) | undefined;
    let finish: ((v: unknown) => void) | undefined;
    lib.upload.mockImplementation((_f: File, onProgress: typeof report) => { report = onProgress; return new Promise((r) => { finish = r; }); });
    const { api, container } = setup();
    await pickLarge(container);
    await act(async () => { report!(1.5 * GB, 3 * GB, 'uploading'); });
    expect(screen.getByTestId('validating-text')).toHaveTextContent('Uploading the backup file: 50% (1.5 GB of 3.0 GB)');
    await act(async () => { report!(3 * GB, 3 * GB, 'checking', "Checking this server's audit trail"); });
    expect(screen.getByTestId('validating-text')).toHaveTextContent("Checking this server's audit trail on the server...");
    await act(async () => { finish!(view()); });
    expect(await screen.findByText('Backup file is valid')).toBeInTheDocument();
    expect(screen.getByTestId('large-backup-check')).toHaveTextContent('Signed by this server.');
    expect(screen.getByTestId('large-backup-check')).toHaveTextContent('the application stops for everyone');
    expect(api.calls('POST', '/api/backup/validate')).toHaveLength(0);
  });

  it('a file the check refused shows why and offers no restore', async () => {
    lib.upload.mockResolvedValue(view({ state: 'refused' }, { problems: ['Files over 100 MB must be a DUMP backup (the DUMP download of the Backup page, or the nightly backup).'] }));
    const { container } = setup();
    await pickLarge(container);
    expect(await screen.findByText(/Files over 100 MB must be a DUMP backup/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Restore Database from This Backup/ })).toBeNull();
  });

  it('an Admin is told an unsigned file needs a Super Admin, and cannot start it', async () => {
    lib.upload.mockResolvedValue(view({}, { signature: { state: 'unsigned', reason: 'The file carries no FMS signature.' } }));
    const { container } = setup(ADMIN);
    await pickLarge(container);
    expect(await screen.findByTestId('large-backup-check')).toHaveTextContent('Not signed by this server: The file carries no FMS signature. Only a Super Admin can restore it.');
    expect(screen.getByRole('button', { name: /Restore Database from This Backup/ })).toBeDisabled();
  });

  it('the Admin may pick a .dump / .sql now (a backup made by this server)', () => {
    const { container } = setup(ADMIN);
    expect(container.querySelector('input[type="file"]')!.getAttribute('accept')).toBe('.json,.bak,.dump,.sql');
  });

  it('another history: "Restore Anyway (Override)" only after the acknowledgement, sent as force', async () => {
    lib.upload.mockResolvedValue(view({}, { sameHistory: false, historyNote: "The backup's audit trail is not part of this server's." }));
    lib.start.mockResolvedValue({ restoreId: 'r-1', message: 'starts' });
    lib.wait.mockReturnValue(new Promise(() => {}));
    const { container } = setup();
    await pickLarge(container);
    await confirmWithReason();
    expect(screen.getByTestId('large-history-warning')).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'Restore Anyway (Override)' });
    expect(btn).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => { fireEvent.click(btn); });
    await signReauth();
    await waitFor(() => expect(lib.start).toHaveBeenCalledWith(view().id, 'Move the plant data to the new server', true, 'Secret@123'));
  });

  it('restored: "Restore in progress" while the application is down, then the same success as today, signed out', async () => {
    lib.upload.mockResolvedValue(view());
    lib.start.mockResolvedValue({ restoreId: 'r-2', message: 'starts' });
    let tick: ((s: string, ms: number) => void) | undefined;
    let end: ((s: string) => void) | undefined;
    lib.wait.mockImplementation((_id: string, onTick: typeof tick) => { tick = onTick; return new Promise((r) => { end = r; }); });
    const { container } = setup();
    await pickLarge(container);
    await confirmWithReason();
    expect(screen.getByText(/Stop the application for everyone until the restore ends/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restore Database' })); });
    await signReauth();
    await waitFor(() => expect(lib.start).toHaveBeenCalledWith(view().id, 'Move the plant data to the new server', false, 'Secret@123'));
    expect(await screen.findByTestId('large-restore-waiting')).toHaveTextContent('Restore in progress');
    expect(sessionStorage.getItem('digilog_login_notice')).toBe('restore');
    await act(async () => { tick!('server-down', 5 * 60000); });
    expect(screen.getByTestId('large-restore-waiting')).toHaveTextContent('The application is stopped while the database is restored.');
    expect(screen.getByTestId('large-restore-waiting')).toHaveTextContent('Waiting for 5 minutes.');
    await act(async () => { end!('succeeded'); });
    expect(await screen.findByText('Restore Successful')).toBeInTheDocument();
    expect(screen.getByText('Database restored successfully')).toBeInTheDocument();
    expect(screen.getByTestId('restore-signed-out')).toHaveTextContent('Everyone has been signed out, including you. Sign in again to continue.');
    expect(screen.queryByTestId('large-restore-waiting')).toBeNull();
    expect(lib.forget).toHaveBeenCalled();
  });

  it('refused for audit-trail problems: the kept upload offers "Restore anyway", sent as force', async () => {
    lib.upload.mockResolvedValue(view());
    lib.start.mockResolvedValueOnce({ restoreId: 'r-4', message: 'starts' }).mockResolvedValueOnce({ restoreId: 'r-5', message: 'starts' });
    lib.wait.mockResolvedValueOnce('rolled-back').mockReturnValueOnce(new Promise(() => {}));
    lib.status.mockResolvedValue({ state: 'rolled-back', refusal: 'AUDIT_ANOMALIES', message: 'The restored audit trail shows problems this server did not have.' });
    const { container } = setup();
    await pickLarge(container);
    await confirmWithReason();
    expect(screen.queryByTestId('large-history-warning')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restore Database' })); });
    await signReauth();
    expect(await screen.findByText('Restore Failed')).toBeInTheDocument();
    await confirmWithReason();
    expect(screen.getByTestId('large-history-warning')).toHaveTextContent('The last attempt found audit-trail problems this server did not have');
    const btn = screen.getByRole('button', { name: 'Restore Anyway (Override)' });
    expect(btn).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => { fireEvent.click(btn); });
    await signReauth();
    await waitFor(() => expect(lib.start).toHaveBeenLastCalledWith(view().id, 'Move the plant data to the new server', true, 'Secret@123'));
  });

  it('rolled back: "Restore Failed" with the server\'s reason; nobody was signed out', async () => {
    lib.upload.mockResolvedValue(view());
    lib.start.mockResolvedValue({ restoreId: 'r-3', message: 'starts' });
    lib.wait.mockResolvedValue('rolled-back');
    lib.status.mockResolvedValue({ state: 'rolled-back', message: 'New audit-chain anomalies. The database was put back exactly as it was.' });
    const { container } = setup();
    await pickLarge(container);
    await confirmWithReason();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restore Database' })); });
    await signReauth();
    expect(await screen.findByText('Restore Failed')).toBeInTheDocument();
    expect(screen.getByText('New audit-chain anomalies. The database was put back exactly as it was.')).toBeInTheDocument();
    expect(sessionStorage.getItem('digilog_login_notice')).toBeNull();
  });
});
