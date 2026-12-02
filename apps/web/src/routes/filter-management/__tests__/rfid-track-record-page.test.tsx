import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockApi, renderPage, type MockRoute } from '@/test-utils/page-harness';
import { baseRoutes, usePageTestLifecycle, SA, role, passReauth, expectSigned, allowConsoleError, type BaseRouteOpts } from './fm-test-kit';

const pdf = { addTable: vi.fn(), save: vi.fn() };
vi.mock('@/lib/pdf-report', () => ({ createReport: vi.fn(async () => pdf) }));
vi.mock('@/lib/excel-export', () => ({ exportToExcel: vi.fn() }));
import { createReport } from '@/lib/pdf-report';
import { exportToExcel } from '@/lib/excel-export';
import { RfidTrackRecordPage } from '../rfid-track-record';

usePageTestLifecycle();
beforeEach(() => { vi.mocked(createReport).mockClear(); vi.mocked(exportToExcel).mockClear(); pdf.addTable.mockClear(); pdf.save.mockClear(); });

const ROWS = [
  { id: 'ev1', timestamp: '2026-10-01T09:00:00Z', event: 'ASSIGN', rfidNumber: 'E2000017', filterId: 'f1', filterName: 'FLT-001', ahuId: 'a1', ahuName: 'AHU-1', userId: 'u1', user: 'opr1', reason: null },
  { id: 'ev2', timestamp: '2026-10-02T09:00:00Z', event: 'REMOVE', rfidNumber: 'E2000018', filterId: null, filterName: null, ahuId: null, ahuName: null, userId: null, user: null, reason: 'Tag damaged' },
];
const page = (data: any[], total = data.length, totalPages = 1) => ({ data, total, page: 1, limit: 50, totalPages });
const TREE = [
  { id: 'b1', name: 'Block A', areas: [{ id: 'ar1', name: 'Area 1', ahus: [{ id: 'a1', name: 'AHU-1', filters: [{ id: 'f1', name: 'FLT-001' }, { id: 'f2', name: 'FLT-002' }] }] }],
    ahus: [{ id: 'a2', name: 'AHU-2', filters: [{ id: 'f3', name: 'FLT-003' }] }] },
  { id: 'b2', name: 'Block B' },
];

function setup(extra: MockRoute[] = [], base: BaseRouteOpts = {}, rows: any = page(ROWS)) {
  return mockApi([
    ...extra,
    { path: '/api/assets/identifiers/track-record', body: rows },
    { path: '/api/hierarchy/tree', body: TREE },
    { path: '/api/users', body: { data: [{ id: 'u1', username: 'opr1', fullName: 'Operator One' }, { id: 'u2', username: 'opr2' }] } },
    { path: '/api/assets/identifiers', body: [{ identifierType: 'RFID', identifierValue: 'E2000017' }, { identifierType: 'QR', identifierValue: 'Q1' }] },
    { method: 'POST', path: '/api/audit/report-export-log', status: 201, body: {} },
    // The page opens on the configured Pagination `limit` (2026-10-22; it was a fixed 50).
    ...baseRoutes({ pagination: { limit: 50, options: [10, 25, 50] }, ...base }),
  ]);
}
const lastList = (api: ReturnType<typeof setup>) => api.calls('GET', '/api/assets/identifiers/track-record').at(-1)!;

describe('RFID Track Record page', () => {
  it('lists assign/remove events with dashes for missing values and a record footer', async () => {
    const api = setup();
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    expect(await screen.findByText('E2000017')).toBeInTheDocument();
    const assigned = screen.getByText('E2000017').closest('tr')!;
    expect(within(assigned).getByText('Assigned')).toBeInTheDocument();
    expect(assigned).toHaveTextContent('FLT-001');
    expect(assigned).toHaveTextContent('opr1');
    const removed = screen.getByText('E2000018').closest('tr')!;
    expect(within(removed).getByText('Removed')).toBeInTheDocument();
    expect(within(removed).getAllByText('—')).toHaveLength(3);
    expect(removed).toHaveTextContent('Tag damaged');
    expect(screen.getByText('Page 1 / 1')).toBeInTheDocument();
    expect(lastList(api).query.get('page')).toBe('1');
    await waitFor(() => expect(lastList(api).query.get('limit')).toBe('50'));
    expect(api.unmatched).toEqual([]);
  });

  it('reads its page size from the configured Pagination limit, not a fixed size', async () => {
    const api = setup([], { pagination: { limit: 100, options: [25, 50, 100] } });
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    expect(await screen.findByText('E2000017')).toBeInTheDocument();
    await waitFor(() => expect(lastList(api).query.get('limit')).toBe('100'));
  });

  it('empty: says so, offers no export and no pager', async () => {
    const api = setup([], {}, page([], 0));
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    expect(await screen.findByText('No RFID activity found for these filters.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Export/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  });

  it('every text filter and the date range go to the server and reset to page 1', async () => {
    const api = setup([], {}, page(ROWS, 120, 3));
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    await screen.findByText('E2000017');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(lastList(api).query.get('page')).toBe('2'));
    await screen.findByText('Page 2 / 3');
    expect(within(screen.getByText('E2000017').closest('tr')!).getAllByRole('cell')[0]).toHaveTextContent(/^51$/);
    fireEvent.change(screen.getByPlaceholderText('e.g. CA000…'), { target: { value: 'E200' } });
    await waitFor(() => expect(lastList(api).query.get('rfid')).toBe('E200'));
    expect(lastList(api).query.get('page')).toBe('1');
    fireEvent.change(screen.getByPlaceholderText('Filter name'), { target: { value: 'FLT' } });
    fireEvent.change(screen.getByPlaceholderText('AHU name'), { target: { value: 'AHU-1' } });
    fireEvent.change(screen.getByPlaceholderText('User'), { target: { value: 'opr' } });
    fireEvent.change(screen.getByLabelText('RFID track record from date'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('RFID track record to date'), { target: { value: '2026-10-05' } });
    // a bare date: the API reads it as the server's whole local day (d195f84); a
    // client-made T23:59:59 dropped the last 999 ms of the end day
    await waitFor(() => expect(lastList(api).query.get('to')).toBe('2026-10-05'));
    const q = lastList(api).query;
    expect(Object.fromEntries(q)).toEqual({ from: '2026-10-01', to: '2026-10-05', rfid: 'E200', filterName: 'FLT', ahu: 'AHU-1', user: 'opr', page: '1', limit: '50' });
    // An inverted range is refused by the control and never sent.
    const before = api.calls('GET', '/api/assets/identifiers/track-record').length;
    fireEvent.change(screen.getByLabelText('RFID track record from date'), { target: { value: '2026-10-09' } });
    // The app's DateInput (2026-12-01): the refused text stays until blur, the held value does not change.
    expect(screen.getByLabelText('RFID track record from date')).toHaveAttribute('data-value', '2026-10-01');
    expect(api.calls('GET', '/api/assets/identifiers/track-record')).toHaveLength(before);
  });

  it('pager: Previous/Next stop at the ends and the count line follows the page', async () => {
    const api = setup([], {}, page(ROWS, 60, 2));
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    await screen.findByText('E2000017');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByText(/Showing/)).toHaveTextContent('Showing 1 - 50 of 60');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Page 2 / 2');
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(screen.getByText(/Showing/)).toHaveTextContent('Showing 51 - 60 of 60');
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await screen.findByText('Page 1 / 2');
  });

  it('Export is shown for FILTER_RFID_MANAGE or ASSET_VIEW holders and hidden otherwise', async () => {
    const api = setup();
    const { unmount } = renderPage(<RfidTrackRecordPage />, { user: role('SUPERVISOR', ['FILTER_RFID_MANAGE']), api });
    await screen.findByText('E2000017');
    expect(screen.getByRole('button', { name: /^Export$/ })).toBeInTheDocument();
    // a non-SA has no edit column and the SA reference lists are never fetched
    expect(screen.queryByRole('button', { name: /Edit record/ })).toBeNull();
    expect(api.calls('GET', '/api/hierarchy/tree')).toHaveLength(0);
    expect(api.calls('GET', '/api/users')).toHaveLength(0);
    unmount();
    localStorage.clear(); // useAuth caches the previous user; start the second role cold
    const api2 = setup();
    renderPage(<RfidTrackRecordPage />, { user: role('QA', ['AUDIT_READ']), api: api2 });
    await screen.findByText('E2000017');
    await waitFor(() => expect(api2.calls('GET', '/api/auth/me').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: /^Export$/ })).toBeNull();
  });

  it('Excel: reads every page with the current filters (open end pinned to the export start), logs, then builds the sheet', async () => {
    const api = setup();
    vi.mocked(exportToExcel).mockImplementation(async () => {
      expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(1);
    });
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    await screen.findByText('E2000017');
    fireEvent.change(screen.getByPlaceholderText('e.g. CA000…'), { target: { value: 'E2' } });
    await waitFor(() => expect(lastList(api).query.get('rfid')).toBe('E2'));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledTimes(1));
    const exportRead = api.calls('GET', '/api/assets/identifiers/track-record').find((r) => r.query.get('limit') === '200')!;
    expect(exportRead.query.get('rfid')).toBe('E2');
    expect(exportRead.query.get('page')).toBe('1');
    // No To on the page: the export pins it to the moment it started (an ISO
    // instant), so rows written while it pages cannot shift between pages.
    expect(exportRead.query.get('to')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(api.calls('POST', '/api/audit/report-export-log')[0].json).toEqual({ reportType: 'RFID Track Record', format: 'Excel', recordCount: 2, filters: { RFID: 'E2' } });
    const arg = vi.mocked(exportToExcel).mock.calls[0][0];
    expect(arg.head).toEqual(['S.No', 'Date & Time', 'Event', 'RFID Number', 'Filter', 'AHU', 'User', 'Reason']);
    // The local-time stamp of lib/download-name.ts, as the PDF (2026-12-01).
    expect(arg.filename).toMatch(/^rfid-track-record_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/);
    expect(arg.rows[0]).toEqual(['1', expect.any(String), 'Assigned', 'E2000017', 'FLT-001', 'AHU-1', 'opr1', '-']);
    expect(arg.rows[1]).toEqual(['2', expect.any(String), 'Removed', 'E2000018', '-', '-', '-', 'Tag damaged']);
  });

  it('PDF: portrait 9pt table; subtitle names the period ("All Time", or the chosen dates)', async () => {
    const api = setup();
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    await screen.findByText('E2000017');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createReport).mock.calls[0][0]).toMatchObject({ reportKey: 'rfid-track-record', orientation: 'portrait', subtitle: 'Period: All Time  |  Total: 2 event(s)' });
    expect(pdf.addTable.mock.calls[0][0]).toMatchObject({ fontSize: 9 });
    expect(pdf.addTable.mock.calls[0][0].body).toHaveLength(2);
    expect(api.calls('POST', '/api/audit/report-export-log')[0].json).toMatchObject({ format: 'PDF', recordCount: 2 });

    fireEvent.change(screen.getByLabelText('RFID track record to date'), { target: { value: '2026-10-05' } });
    await waitFor(() => expect(lastList(api).query.get('to')).toBe('2026-10-05'));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(2));
    // A whole day in the configured format (default DD/MM/YYYY), no time: the
    // query bounds whole local days. It printed "05/10/2026 11:59 PM" (2026-12-01).
    expect(vi.mocked(createReport).mock.calls[1][0].subtitle).toBe('Period: Start to 05/10/2026  |  Total: 2 event(s)');

    fireEvent.change(screen.getByLabelText('RFID track record from date'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('RFID track record to date'), { target: { value: '' } });
    await waitFor(() => expect(lastList(api).query.get('to')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(3));
    expect(vi.mocked(createReport).mock.calls[2][0].subtitle).toBe('Period: 01/10/2026 to Now  |  Total: 2 event(s)');
  });

  it('both formats refuse an export over the configured limit, logging nothing', async () => {
    const api = setup([], { exportLimit: { maxRecords: 1, message: 'Limit {max}, got {count}' } });
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    await screen.findByText('E2000017');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    expect(await screen.findByText('Limit 1, got 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    expect(await screen.findByText('Limit 1, got 2')).toBeInTheDocument();
    expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(0);
    expect(createReport).not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
  });

  it('a failed export read is reported; a gated export is signed', async () => {
    const api = setup([{ path: /track-record\?.*limit=200/, status: 500, times: 1, body: { error: 'X', message: 'Query timed out' } }], { reauthActions: ['EXPORT_RFID_TRACK_RECORD'] });
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    await screen.findByText('E2000017');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    expect(await screen.findByText('Query timed out')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await passReauth();
    await waitFor(() => expect(pdf.save).toHaveBeenCalled());
    expectSigned(api.calls('POST', '/api/audit/report-export-log')[0]);
  });

  it('SUPER_ADMIN edit: AHU narrows the filter list and clears the filter; PUT drops the picker aid and blanks', async () => {
    const api = setup([{ method: 'PUT', path: '/api/super-admin/filter-data/rfid-events/ev1', body: { liveTagNote: 'Live tag E2000017 moved to FLT-003' } }]);
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    await screen.findByText('E2000017');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit record (Super Admin)' })[0]);
    const dlg = await screen.findByRole('dialog', { name: 'Edit RFID record' });
    expect(within(dlg).getByText(/permanently breaks the audit hash chain/)).toBeInTheDocument();
    await waitFor(() => expect(within(dlg).getByRole('option', { name: 'Block A / AHU-2' })).toBeInTheDocument());
    expect(within(dlg).getByRole('option', { name: 'Block A / Area 1 / AHU-1' })).toBeInTheDocument();
    const filterSel = within(dlg).getByLabelText('Filter') as HTMLSelectElement;
    expect(filterSel.value).toBe('f1');
    expect(within(filterSel).getAllByRole('option').map((o) => o.textContent)).toEqual(['-- keep current --', 'FLT-001', 'FLT-002']);
    fireEvent.change(within(dlg).getByLabelText('AHU'), { target: { value: 'a2' } });
    expect(filterSel.value).toBe('');
    expect(within(filterSel).getAllByRole('option').map((o) => o.textContent)).toEqual(['-- keep current --', 'FLT-003']);
    fireEvent.change(filterSel, { target: { value: 'f3' } });
    fireEvent.change(within(dlg).getByLabelText('User'), { target: { value: '' } });
    fireEvent.change(within(dlg).getByLabelText('Remarks'), { target: { value: 'Re-tagged on wrong filter' } });
    fireEvent.change(within(dlg).getByLabelText(/Reason for this change/), { target: { value: 'Correct filter' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Live tag E2000017 moved to FLT-003')).toBeInTheDocument();
    expect(api.calls('PUT', '/api/super-admin/filter-data/rfid-events/ev1')[0].json).toEqual({ filterId: 'f3', remarks: 'Re-tagged on wrong filter', _changeReason: 'Correct filter' });
  });

  it('SUPER_ADMIN edit without a live-tag note falls back to the audit-trail message', async () => {
    const api = setup([{ method: 'PUT', path: '/api/super-admin/filter-data/rfid-events/ev2', body: {} }]);
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    await screen.findByText('E2000018');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit record (Super Admin)' })[1]);
    const dlg = await screen.findByRole('dialog', { name: 'Edit RFID record' });
    fireEvent.change(within(dlg).getByLabelText(/^Event/), { target: { value: 'ASSIGN' } });
    fireEvent.change(within(dlg).getByLabelText(/Reason for this change/), { target: { value: 'Event recorded wrong' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('RFID record updated')).toBeInTheDocument();
    expect(screen.getByText('Recorded in the audit trail')).toBeInTheDocument();
    expect(api.calls('PUT', '/api/super-admin/filter-data/rfid-events/ev2')[0].json).toEqual({ event: 'ASSIGN', _changeReason: 'Event recorded wrong' });
  });
});

describe('RFID Track Record — every row exported, failed reads shown (2026-12-02, F-21 / F-07)', () => {
  /** 450 events, served 200 at a time like the API (exact total on every page). */
  const MANY = Array.from({ length: 450 }, (_, i) => ({ ...ROWS[0], id: `m${i}`, rfidNumber: `E3${String(i).padStart(6, '0')}` }));
  const paged = (req: { query: URLSearchParams }) => {
    const limit = Number(req.query.get('limit'));
    const pg = Number(req.query.get('page'));
    return page(MANY.slice((pg - 1) * limit, pg * limit), MANY.length, Math.ceil(MANY.length / limit));
  };

  it('a selection larger than one page is read in full (a probe for the total, then one read); S.No runs on', async () => {
    const api = setup([], {}, paged);
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    await screen.findByText('E3000000');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledTimes(1));
    const reads = api.calls('GET', '/api/assets/identifiers/track-record').filter((r) => ['200', '450'].includes(r.query.get('limit')!));
    // a probe of 200 gives the exact total, then ONE read of all 450: no OFFSET
    // paging, so rows tied on the sort key can never repeat or go missing
    expect(reads.map((r) => [r.query.get('page'), r.query.get('limit')])).toEqual([['1', '200'], ['1', '450']]);
    // both reads of one export ask for the same pinned end
    expect(new Set(reads.map((r) => r.query.get('to'))).size).toBe(1);
    const rows = vi.mocked(exportToExcel).mock.calls[0][0].rows;
    expect(rows).toHaveLength(450);
    expect(rows[449][0]).toBe('450');
    expect(rows[449][3]).toBe('E3000449');
    expect(api.calls('POST', '/api/audit/report-export-log')[0].json.recordCount).toBe(450);

    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createReport).mock.calls[0][0].subtitle).toBe('Period: All Time  |  Total: 450 event(s)');
    expect(pdf.addTable.mock.calls[0][0].body).toHaveLength(450);
  });

  it('over the export limit it is refused on the first page\'s total, before reading the rest', async () => {
    const api = setup([], { exportLimit: { maxRecords: 300, message: 'Limit {max}, got {count}' } }, paged);
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    await screen.findByText('E3000000');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    expect(await screen.findByText('Limit 300, got 450')).toBeInTheDocument();
    expect(api.calls('GET', '/api/assets/identifiers/track-record').filter((r) => r.query.get('limit') === '200')).toHaveLength(1);
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(0);
  });

  it('a failed list read shows the error and Retry, never "No RFID activity found"', async () => {
    allowConsoleError(/\[SWR Error\]/);
    const fail: MockRoute = { path: '/api/assets/identifiers/track-record', status: 500, body: { error: 'X', message: 'Query timed out' } };
    const api = setup([fail]);
    renderPage(<RfidTrackRecordPage />, { user: SA, api });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the RFID track record');
    expect(alert).toHaveTextContent('Query timed out');
    expect(screen.queryByText('No RFID activity found for these filters.')).toBeNull();
    api.routes.splice(api.routes.indexOf(fail), 1);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('E2000017')).toBeInTheDocument();
  });
});
