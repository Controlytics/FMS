import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockApi, renderPage, type MockRoute } from '@/test-utils/page-harness';
import { baseRoutes, usePageTestLifecycle, SA, role, passReauth, expectSigned, allowConsoleError, type BaseRouteOpts } from './fm-test-kit';

const pdf = { addTable: vi.fn(), save: vi.fn() };
vi.mock('@/lib/pdf-report', () => ({ createReport: vi.fn(async () => pdf) }));
vi.mock('@/lib/excel-export', () => ({ exportToExcel: vi.fn() }));
import { createReport } from '@/lib/pdf-report';
import { exportToExcel } from '@/lib/excel-export';
import { QualityNotificationsPage } from '../quality-notifications';

usePageTestLifecycle();
beforeEach(() => { vi.mocked(createReport).mockClear(); vi.mocked(exportToExcel).mockClear(); pdf.addTable.mockClear(); pdf.save.mockClear(); });

const ROWS = [
  { id: 'q1', qnn: 'QN-2026-000131', action: 'APPROVE', ahuName: 'AHU-1', message: 'Approved — AHU-1 (month 10)', performedBy: 'u1', performedByName: 'qa1', createdAt: '2026-10-01T09:00:00Z' },
  { id: 'q2', qnn: 'QN-2026-000132', action: 'LEGACY_X', ahuName: null, message: null, performedBy: null, performedByName: null, createdAt: '2026-10-02T09:00:00Z' },
];
const resp = (data: any[], total = data.length) => ({ data, total, page: 1, limit: 25, totalPages: Math.max(1, Math.ceil(total / 25)) });

function setup(extra: MockRoute[] = [], base: BaseRouteOpts = {}, rows: any = resp(ROWS), visible = true) {
  return mockApi([
    ...extra,
    { path: '/api/pm-schedules/qnn/visible', body: { visible } },
    { path: '/api/pm-schedules/qnn', body: rows },
    { path: '/api/users', body: { data: [{ id: 'u1', username: 'qa1', fullName: 'QA One' }, { id: 'u2', username: 'qa2', fullName: 'QA Two' }] } },
    { method: 'POST', path: '/api/audit/report-export-log', status: 201, body: {} },
    ...baseRoutes(base),
  ]);
}
const lastList = (api: ReturnType<typeof setup>) => api.calls('GET', '/api/pm-schedules/qnn').at(-1)!;

describe('Quality Notifications page', () => {
  it('a role the server hides QNN from sees Access Denied', async () => {
    const api = setup([], {}, resp(ROWS), false);
    renderPage(<QualityNotificationsPage />, { user: role('OPERATOR'), api });
    expect(await screen.findByText('Access Denied')).toBeInTheDocument();
    expect(screen.getByText("You don't have permission to view Quality Notifications.")).toBeInTheDocument();
  });

  it('lists notifications with dashes for empty AHU / message / performer; no edit column for non-SA', async () => {
    const api = setup();
    renderPage(<QualityNotificationsPage />, { user: role('QA', ['PM_READ']), api });
    expect(await screen.findByText('QN-2026-000131')).toBeInTheDocument();
    const r1 = screen.getByText('QN-2026-000131').closest('tr')!;
    // Plain language (2026-10-24): the action is a word, and a message stored in
    // the old short-code form is shown reworded (lib/qnn-message.ts).
    expect(r1).toHaveTextContent('Approved');
    expect(r1).toHaveTextContent('PM visit for AHU-1 in October approved.');
    expect(r1).not.toHaveTextContent('(month 10)');
    expect(r1).toHaveTextContent('qa1');
    const r2 = screen.getByText('QN-2026-000132').closest('tr')!;
    expect(within(r2).getAllByText('—')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: /Edit record/ })).toBeNull();
    expect(api.calls('GET', '/api/users')).toHaveLength(0);
    expect(api.unmatched).toEqual([]);
  });

  it('empty: says so and offers no export or pager', async () => {
    const api = setup([], {}, resp([], 0));
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    expect(await screen.findByText('No Quality Notifications found for these filters.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Export/ })).toBeNull();
    expect(screen.queryByText(/Showing/)).toBeNull();
  });

  it('date range is sent as bare from / to dates; changing it resets to page 1', async () => {
    const api = setup([], {}, resp(ROWS, 60));
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    await screen.findByText('QN-2026-000131');
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(lastList(api).query.get('page')).toBe('2'));
    fireEvent.change(screen.getByLabelText('Quality notifications from date'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('Quality notifications to date'), { target: { value: '2026-10-03' } });
    // a bare date: the API reads it as the server's whole local day (d195f84); a
    // client-made T23:59:59 dropped the last 999 ms of the end day
    await waitFor(() => expect(lastList(api).query.get('to')).toBe('2026-10-03'));
    expect(lastList(api).query.get('from')).toBe('2026-10-01');
    expect(lastList(api).query.get('page')).toBe('1');
  });

  it('rows-per-page change re-queries with the new limit', async () => {
    const api = setup([], {}, resp(ROWS, 60));
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    await screen.findByText('QN-2026-000131');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '50' } });
    await waitFor(() => expect(lastList(api).query.get('limit')).toBe('50'));
  });

  it('Excel: reads every page (200 at a time), logs first, then builds the sheet', async () => {
    const api = setup();
    vi.mocked(exportToExcel).mockImplementation(async () => {
      expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(1);
    });
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    await screen.findByText('QN-2026-000131');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledTimes(1));
    expect(api.calls('GET', '/api/pm-schedules/qnn').some((r) => r.query.get('limit') === '200' && r.query.get('page') === '1')).toBe(true);
    expect(api.calls('POST', '/api/audit/report-export-log')[0].json).toEqual({ reportType: 'Quality Notifications', format: 'Excel', recordCount: 2, filters: {} });
    const arg = vi.mocked(exportToExcel).mock.calls[0][0];
    expect(arg.sheetName).toBe('QNN');
    // The local-time stamp of lib/download-name.ts, as the PDF (2026-12-01).
    expect(arg.filename).toMatch(/^quality-notifications_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/);
    expect(arg.head).toEqual(['S.No', 'QNN', 'Action', 'AHU', 'Message', 'By', 'Date & Time']);
    expect(arg.rows[0].slice(0, 6)).toEqual(['1', 'QN-2026-000131', 'Approved', 'AHU-1', 'PM visit for AHU-1 in October approved.', 'qa1']);
    expect(arg.rows[1].slice(0, 6)).toEqual(['2', 'QN-2026-000132', 'LEGACY_X', '-', '-', '-']);
  });

  it('PDF: portrait report whose subtitle names the period; dates narrow it', async () => {
    const api = setup();
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    await screen.findByText('QN-2026-000131');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createReport).mock.calls[0][0]).toMatchObject({ reportKey: 'quality-notifications', orientation: 'portrait', subtitle: 'Period: All Time  |  Total: 2 notification(s)' });
    expect(pdf.addTable.mock.calls[0][0]).toMatchObject({ fontSize: 9 });
    fireEvent.change(screen.getByLabelText('Quality notifications from date'), { target: { value: '2026-10-01' } });
    await waitFor(() => expect(lastList(api).query.get('from')).toBe('2026-10-01'));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(2));
    // Whole days in the configured format (default DD/MM/YYYY), no time: it
    // printed "01/10/2026 05:30 AM", UTC midnight in India (2026-12-01).
    expect(vi.mocked(createReport).mock.calls[1][0].subtitle).toMatch(/^Period: 01\/10\/2026 to Now {2}\| {2}Total: 2/);
    fireEvent.change(screen.getByLabelText('Quality notifications from date'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Quality notifications to date'), { target: { value: '2026-10-04' } });
    await waitFor(() => expect(lastList(api).query.get('to')).toBe('2026-10-04'));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(3));
    expect(vi.mocked(createReport).mock.calls[2][0].subtitle).toMatch(/^Period: Start to 04\/10\/2026 {2}\| {2}Total: 2/);
  });

  it('oversize exports are refused in both formats; a PDF build failure is reported', async () => {
    const api = setup([], { exportLimit: { maxRecords: 1, message: 'Max {max}' } });
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    await screen.findByText('QN-2026-000131');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    expect(await screen.findByText('Max 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    expect(await screen.findByText('Max 1')).toBeInTheDocument();
    expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(0);
  });

  it('a PDF build failure is reported, and a gated export is signed', async () => {
    const api = setup([], { reauthActions: ['EXPORT_QUALITY_NOTIFICATIONS'] });
    vi.mocked(createReport).mockRejectedValueOnce(new Error('jsPDF failed'));
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    await screen.findByText('QN-2026-000131');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    expect(await screen.findByText('jsPDF failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await passReauth();
    await waitFor(() => expect(exportToExcel).toHaveBeenCalled());
    expectSigned(api.calls('POST', '/api/audit/report-export-log')[0]);
  });

  it('SUPER_ADMIN edit: an unknown legacy action stays selectable; PUT sends only the change + reason and refetches', async () => {
    const api = setup([{ method: 'PUT', path: '/api/super-admin/data/quality-notifications/q2', body: { ok: true } }]);
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    await screen.findByText('QN-2026-000132');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit record (Super Admin)' })[1]);
    const dlg = await screen.findByRole('dialog', { name: 'Edit QN-2026-000132' });
    const action = within(dlg).getByLabelText(/^Action/) as HTMLSelectElement;
    expect(within(action).getAllByRole('option').map((o) => o.textContent)).toEqual(['LEGACY_X', 'UPLOAD', 'REVIEW', 'APPROVE', 'REJECT', 'RESUBMIT']);
    fireEvent.change(action, { target: { value: 'REVIEW' } });
    // with a known action the legacy value drops out of the list
    expect(within(action).getAllByRole('option').map((o) => o.textContent)).toEqual(['UPLOAD', 'REVIEW', 'APPROVE', 'REJECT', 'RESUBMIT']);
    await waitFor(() => expect(within(dlg).getByRole('option', { name: 'QA Two (qa2)' })).toBeInTheDocument());
    fireEvent.change(within(dlg).getByLabelText(/^By/), { target: { value: 'u2' } });
    fireEvent.change(within(dlg).getByLabelText(/Reason for this change/), { target: { value: 'Wrong action recorded' } });
    const listReads = api.calls('GET', '/api/pm-schedules/qnn').length;
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Quality notification updated')).toBeInTheDocument();
    expect(api.calls('PUT', '/api/super-admin/data/quality-notifications/q2')[0].json).toEqual({ action: 'REVIEW', performedBy: 'u2', _changeReason: 'Wrong action recorded' });
    await waitFor(() => expect(api.calls('GET', '/api/pm-schedules/qnn').length).toBeGreaterThan(listReads));
  });
});

describe('Quality Notifications page — configured page size (D6)', () => {
  it('uses the configured Pagination default on a cold load, not the pre-load fallback', async () => {
    const api = setup([], { pagination: { limit: 50, options: [25, 50, 100] } });
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    await screen.findByText('QN-2026-000131');
    await waitFor(() => expect(lastList(api).query.get('limit')).toBe('50'));
    expect(screen.getByRole('combobox')).toHaveValue('50');
  });

  it('a size the operator picks sticks', async () => {
    const api = setup([], { pagination: { limit: 50, options: [25, 50, 100] } }, resp(ROWS, 120));
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    await screen.findByText('QN-2026-000131');
    await waitFor(() => expect(lastList(api).query.get('limit')).toBe('50'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '100' } });
    await waitFor(() => expect(lastList(api).query.get('limit')).toBe('100'));
  });
});

describe('Quality Notifications — every row exported, failed reads shown (2026-12-02, F-21 / F-07)', () => {
  const MANY = Array.from({ length: 230 }, (_, i) => ({ ...ROWS[0], id: `m${i}`, qnn: `QN-2026-${String(i).padStart(6, '0')}` }));
  const paged = (req: { query: URLSearchParams }) => {
    const limit = Number(req.query.get('limit'));
    const pg = Number(req.query.get('page'));
    return { data: MANY.slice((pg - 1) * limit, pg * limit), total: MANY.length, page: pg, limit, totalPages: Math.ceil(MANY.length / limit) };
  };

  it('a selection larger than one page is read in full; the document says how many it holds', async () => {
    const api = setup([], {}, paged);
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    await screen.findByText('QN-2026-000000');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));
    const reads = api.calls('GET', '/api/pm-schedules/qnn').filter((r) => ['200', '230'].includes(r.query.get('limit')!));
    // a probe for the exact total, then one read of every row (the QNN list
    // orders by createdAt alone, so OFFSET pages could repeat or skip tied rows)
    expect(reads.map((r) => [r.query.get('page'), r.query.get('limit')])).toEqual([['1', '200'], ['1', '230']]);
    expect(pdf.addTable.mock.calls[0][0].body).toHaveLength(230);
    expect(pdf.addTable.mock.calls[0][0].body[229][0]).toBe('230');
    expect(vi.mocked(createReport).mock.calls[0][0].subtitle).toBe('Period: All Time  |  Total: 230 notification(s)');
  });

  it('over the export limit it is refused on the first page\'s total', async () => {
    const api = setup([], { exportLimit: { maxRecords: 100, message: 'Max {max}, asked {count}' } }, paged);
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    await screen.findByText('QN-2026-000000');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    expect(await screen.findByText('Max 100, asked 230')).toBeInTheDocument();
    expect(api.calls('GET', '/api/pm-schedules/qnn').filter((r) => r.query.get('limit') === '200')).toHaveLength(1);
    expect(exportToExcel).not.toHaveBeenCalled();
  });

  it('a failed list read shows the error and Retry, never "No Quality Notifications found"', async () => {
    allowConsoleError(/\[SWR Error\]/);
    const fail: MockRoute = { path: '/api/pm-schedules/qnn', status: 503, body: { error: 'SERVICE_BUSY', message: 'Busy' } };
    const api = setup([fail]);
    renderPage(<QualityNotificationsPage />, { user: SA, api });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the quality notifications');
    expect(screen.queryByText('No Quality Notifications found for these filters.')).toBeNull();
    api.routes.splice(api.routes.indexOf(fail), 1);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('QN-2026-000131')).toBeInTheDocument();
  });
});
