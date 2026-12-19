import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { mockApi, renderPage, type MockApi } from '@/test-utils/page-harness';
import { baseRoutes, usePageTestLifecycle, SA, role, passReauth, expectSigned, allowConsoleError } from './fm-test-kit';

const pdf = { addTable: vi.fn(), save: vi.fn() };
vi.mock('@/lib/pdf-report', () => ({ createReport: vi.fn(async () => pdf) }));
vi.mock('@/lib/excel-export', () => ({ exportToExcel: vi.fn() }));
import { createReport } from '@/lib/pdf-report';
import { exportToExcel } from '@/lib/excel-export';
import { RetirementListPage } from '../retirement-list';

usePageTestLifecycle();
beforeEach(() => { vi.mocked(createReport).mockClear(); vi.mocked(exportToExcel).mockClear(); pdf.addTable.mockClear(); pdf.save.mockClear(); });

const now = new Date().toISOString();
const ROWS = [
  { id: 'r1', name: 'FLT-001', filterSet: 'SET_A', ahuName: 'AHU-1', ahuId: 'a1', blockName: 'Block A', blockId: 'b1', retiredAt: now, updatedAt: now, retiredBy: 'opr1', remarks: 'Torn media' },
  { id: 'r2', name: 'FLT-002', filterSet: 'SET_B', ahuName: 'AHU-2', ahuId: 'a2', blockId: 'b2', updatedAt: '2020-01-02T00:00:00Z', retiredBy: null, remarks: null },
  { id: 'r3', name: null, filterSet: 'OTHER', ahuName: null, updatedAt: null },
];
const HIER = [
  { path: '/api/hierarchy/blocks', body: { data: [{ id: 'b1', name: 'Block A' }, { id: 'b2', name: 'Block B' }] } },
  { path: '/api/hierarchy/ahus', body: { data: [{ id: 'a1', name: 'AHU-1', parentId: 'b1' }, { id: 'a2', name: 'AHU-2', parentId: 'b2' }] } },
  { path: '/api/hierarchy/areas', body: { data: [] } },
];

function setup(rows: any[] = ROWS, extra: any[] = [], base = {}) {
  const api = mockApi([
    ...extra,
    { path: '/api/filters/retirements', body: rows },
    { path: '/api/users', body: { data: [{ id: 'u1', username: 'opr1', fullName: 'Operator One' }] } },
    { method: 'POST', path: '/api/audit/report-export-log', status: 201, body: { ok: true } },
    ...HIER, ...baseRoutes(base),
  ]);
  return api;
}

describe('Retirement List page', () => {
  it('lists retirements with set labels, block/AHU and remarks; stat tiles count by date', async () => {
    const api = setup();
    renderPage(<RetirementListPage />, { user: SA, api });
    expect(await screen.findByText('FLT-001')).toBeInTheDocument();
    expect(screen.getByText('FLT-002')).toBeInTheDocument();
    expect(screen.getByText('Set A')).toBeInTheDocument();
    expect(screen.getByText('Set B')).toBeInTheDocument();
    expect(screen.getByText('OTHER')).toBeInTheDocument();
    expect(screen.getByRole('table')).toHaveTextContent('Block A');
    // 2026-12-01: who retired it is its own column (it was a hover title), and
    // the remarks are shown in full; Status reads Retired / Replaced from the row.
    const r1 = screen.getByText('FLT-001').closest('tr')!;
    expect(within(r1).getByTestId('retired-by')).toHaveTextContent('opr1');
    expect(within(r1).getByText('Torn media')).toHaveClass('whitespace-pre-wrap');
    expect(within(r1).getByText('Retired')).toBeInTheDocument();
    expect(within(screen.getByText('FLT-002').closest('tr')!).getByTestId('retired-by')).toHaveTextContent('-');
    // r1 is today; r2 is old; r3 has no date.
    const total = screen.getByText('Total Retired').closest('div')!.parentElement!;
    expect(total).toHaveTextContent('3');
    expect(screen.getByText('Today').closest('div')!.parentElement!).toHaveTextContent('1');
    expect(api.unmatched).toEqual([]);
  });

  it('empty list reads "No retired filters yet" and hides Export', async () => {
    const api = setup([]);
    renderPage(<RetirementListPage />, { user: SA, api });
    expect(await screen.findByText('No retired filters yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Export/ })).toBeNull();
  });

  it('search narrows the list and reads "No matching retirements" when nothing matches', async () => {
    const api = setup();
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    const search = screen.getByPlaceholderText(/Search filter, AHU/);
    fireEvent.change(search, { target: { value: 'torn' } });
    expect(screen.getByText('FLT-001')).toBeInTheDocument();
    expect(screen.queryByText('FLT-002')).toBeNull();
    fireEvent.change(search, { target: { value: 'zzz-nothing' } });
    expect(screen.getByText('No matching retirements')).toBeInTheDocument();
  });

  it('Block scope filters rows by the server-resolved blockId', async () => {
    const api = setup();
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    await waitFor(() => expect(screen.getByRole('option', { name: 'Block B' })).toBeInTheDocument());
    const [blockSel] = screen.getAllByRole('combobox');
    fireEvent.change(blockSel, { target: { value: 'b2' } });
    expect(screen.queryByText('FLT-001')).toBeNull();
    expect(screen.getByText('FLT-002')).toBeInTheDocument();
  });

  it('Export is hidden for a role without RETIREMENT_LIST_EXPORT, and there is no SA edit column', async () => {
    const api = setup();
    renderPage(<RetirementListPage />, { user: role('OPERATOR', ['RETIREMENT_LIST_VIEW']), api });
    await screen.findByText('FLT-001');
    expect(screen.queryByRole('button', { name: /Export/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Edit record/ })).toBeNull();
    expect(api.calls('GET', '/api/users')).toHaveLength(0);
  });

  it('Excel export logs the download BEFORE building the file, with the right rows', async () => {
    const api = setup();
    vi.mocked(exportToExcel).mockImplementation(async () => {
      expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(1);
    });
    renderPage(<RetirementListPage />, { user: role('QA', ['RETIREMENT_LIST_VIEW', 'RETIREMENT_LIST_EXPORT']), api });
    await screen.findByText('FLT-001');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledTimes(1));
    expect(api.calls('POST', '/api/audit/report-export-log')[0].json).toEqual({ reportType: 'Retirement List', format: 'Excel', recordCount: 3, filters: {} });
    const arg = vi.mocked(exportToExcel).mock.calls[0][0];
    expect(arg.filename).toBe('retirement-list');
    // 2026-12-01: AHU / Block and Status columns; remarks in full.
    expect(arg.head).toEqual(['S.No', 'AHU / Block', 'Filter', 'Set', 'Retired On', 'Retired By', 'Status', 'Remarks']);
    expect(arg.rows[0]).toEqual(['1', 'AHU-1 / Block A', 'FLT-001', 'Set A', expect.any(String), 'opr1', 'Retired', 'Torn media']);
    expect(arg.rows[1].slice(0, 4)).toEqual(['2', 'AHU-2', 'FLT-002', 'Set B']);
    expect(arg.rows[1].slice(5)).toEqual(['-', 'Retired', '-']);
    expect(arg.rows[2]).toEqual(['3', '-', '-', 'OTHER', '-', '-', 'Retired', '-']);
  });

  it('PDF export: table body + subtitle reflect the search, logged then saved', async () => {
    const api = setup();
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    fireEvent.change(screen.getByPlaceholderText(/Search filter, AHU/), { target: { value: 'FLT-00' } });
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createReport).mock.calls[0][0]).toMatchObject({ reportKey: 'retirement-list', subtitle: 'Total: 2 retired filters (filtered by "FLT-00")' });
    // "Printed Date & Time" carries the time, in the configured format (2026-12-01; it was date only).
    expect(vi.mocked(createReport).mock.calls[0][0].formatDateTime('2026-10-15T10:00:00.000Z')).toMatch(/^15\/10\/2026 \d{2}:\d{2}/);
    expect(pdf.addTable.mock.calls[0][0].body).toHaveLength(2);
    expect(api.calls('POST', '/api/audit/report-export-log')[0].json).toMatchObject({ format: 'PDF', recordCount: 2 });
  });

  // 2026-10-22: the audit record of an export names every filter that produced
  // it (here the Block scope and the search, by name), not only the row count.
  it('the export record states the Block scope and the search that produced the file', async () => {
    const api = setup();
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    await waitFor(() => expect(screen.getByRole('option', { name: 'Block B' })).toBeInTheDocument());
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'b2' } });
    fireEvent.change(screen.getByPlaceholderText(/Search filter, AHU/), { target: { value: 'FLT-00' } });
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));
    expect(api.calls('POST', '/api/audit/report-export-log')[0].json).toEqual({
      reportType: 'Retirement List', format: 'PDF', recordCount: 1, search: 'FLT-00',
      filters: { Block: 'Block B', Search: 'FLT-00' },
    });
  });

  it('export over the configured limit is refused with the configured message and logs nothing', async () => {
    const api = setup(ROWS, [], { exportLimit: { maxRecords: 2, message: 'Too many: {count} > {max}' } });
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    expect(await screen.findByText('Too many: 3 > 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(screen.getAllByText('Export too large').length).toBeGreaterThanOrEqual(1));
    expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(0);
    expect(exportToExcel).not.toHaveBeenCalled();
  });

  it('a gated export asks for the password and signs the export-log write', async () => {
    const api = setup(ROWS, [], { reauthActions: ['EXPORT_RETIREMENT_LIST'] });
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    // wait for the my-actions read so the gate is known up front
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await passReauth();
    await waitFor(() => expect(exportToExcel).toHaveBeenCalled());
    expectSigned(api.calls('POST', '/api/audit/report-export-log')[0]);
  });

  it('a cancelled password prompt exports nothing and shows no error', async () => {
    const api = setup(ROWS, [], { reauthActions: ['EXPORT_RETIREMENT_LIST'] });
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await screen.findByPlaceholderText('Enter your password');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByPlaceholderText('Enter your password')).toBeNull());
    expect(pdf.save).not.toHaveBeenCalled();
    expect(screen.queryByText('Export failed')).toBeNull();
  });

  // 2026-10-21 (web coverage F2): the fail-open path is for an UNREACHABLE
  // server only. A re-auth that locks the account, or any other refusal, must
  // not still produce an unaudited file.
  it('a re-auth that locks the account produces no file', async () => {
    const api = setup(ROWS, [{ method: 'POST', path: '/api/audit/report-export-log', status: 403, body: { error: 'ACCOUNT_LOCKED', message: 'Account locked due to multiple failed attempts. Contact administrator.' } }], { reauthActions: ['EXPORT_RETIREMENT_LIST'] });
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await passReauth('wrong-5th-time');
    await waitFor(() => expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(1));
    expect(await screen.findByText(/Account locked/)).toBeInTheDocument();
    expect(exportToExcel).not.toHaveBeenCalled();
  });

  it('a refused export log (403, no export permission) produces no file', async () => {
    const api = setup(ROWS, [{ method: 'POST', path: '/api/audit/report-export-log', status: 403, body: { error: 'FORBIDDEN', message: 'Missing permission: REPORT_EXPORT' } }]);
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    expect(await screen.findByText('Export failed')).toBeInTheDocument();
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(screen.queryByText('Not recorded in audit trail')).toBeNull();
  });

  it('control: an unreachable server (offline) still produces the file, with the audit warning', async () => {
    const api = setup(ROWS, [{ method: 'POST', path: '/api/audit/report-export-log', body: () => { throw new TypeError('Failed to fetch'); } }]);
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Not recorded in audit trail')).toBeInTheDocument();
  });

  it('a PDF build failure is reported as "Export failed"', async () => {
    const api = setup();
    vi.mocked(createReport).mockRejectedValueOnce(new Error('font missing'));
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    expect(await screen.findByText('font missing')).toBeInTheDocument();
    expect(screen.getByText('Export failed')).toBeInTheDocument();
  });

  it('SUPER_ADMIN edits a retirement: PUT carries only changed fields + reason; success toasts', async () => {
    const api = setup(ROWS, [{ method: 'PUT', path: '/api/super-admin/filter-data/retirements/r1', body: { ok: true } }]);
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit record (Super Admin)' })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Edit retirement - FLT-001' });
    expect(within(dialog).getByText(/rewrites that row in place/)).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'Operator One (opr1)' })).toBeInTheDocument());
    fireEvent.change(within(dialog).getByLabelText(/Remarks/), { target: { value: 'Torn media, frame bent' } });
    fireEvent.change(within(dialog).getByLabelText(/Reason for this change/), { target: { value: 'Typo in remarks' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Retirement record updated')).toBeInTheDocument();
    expect(api.calls('PUT', '/api/super-admin/filter-data/retirements/r1')[0].json).toEqual({ remarks: 'Torn media, frame bent', _changeReason: 'Typo in remarks' });
    expect(screen.queryByRole('dialog', { name: /Edit retirement/ })).toBeNull();
  });

  it('SUPER_ADMIN edit: a blank "Retired by" is not sent; a server refusal stays in the dialog', async () => {
    const api = setup(ROWS, [{ method: 'PUT', path: '/api/super-admin/filter-data/retirements/r1', status: 409, body: { error: 'CONFLICT', message: 'Filter name already in use' } }]);
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-001');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit record (Super Admin)' })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Edit retirement - FLT-001' });
    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'Operator One (opr1)' })).toBeInTheDocument());
    fireEvent.change(within(dialog).getByLabelText(/Retired by/), { target: { value: '' } });
    fireEvent.change(within(dialog).getByLabelText(/^Filter/), { target: { value: 'FLT-009' } });
    fireEvent.change(within(dialog).getByLabelText(/Reason for this change/), { target: { value: 'Rename filter' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('Filter name already in use')).toBeInTheDocument();
    expect(api.calls('PUT', '/api/super-admin/filter-data/retirements/r1')[0].json).toEqual({ name: 'FLT-009', _changeReason: 'Rename filter' });
  });

  it('SUPER_ADMIN edit under re-auth: retried PUT is signed', async () => {
    const api = setup(ROWS, [{ method: 'PUT', path: '/api/super-admin/filter-data/retirements/r2', body: { ok: true } }], { reauthActions: ['SUPER_ADMIN_DATA_EDIT'] });
    renderPage(<RetirementListPage />, { user: SA, api });
    await screen.findByText('FLT-002');
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit record (Super Admin)' })[1]);
    const dialog = await screen.findByRole('dialog', { name: 'Edit retirement - FLT-002' });
    fireEvent.change(within(dialog).getByLabelText(/^Set/), { target: { value: 'SET_A' } });
    fireEvent.change(within(dialog).getByLabelText(/Reason for this change/), { target: { value: 'Wrong set recorded' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await passReauth();
    expect(await screen.findByText('Retirement record updated')).toBeInTheDocument();
    expectSigned(api.calls('PUT', '/api/super-admin/filter-data/retirements/r2')[0]);
  });

  // F-07 (2026-12-02): besides the toast, the page itself says the read failed,
  // with Retry - never "0 Total Retired" / "No retired filters yet".
  it('a failed list load shows the error with Retry, dashes the tiles, never the empty state', async () => {
    allowConsoleError(/\[SWR Error\]/);
    const fail = { path: '/api/filters/retirements', status: 500, body: { error: 'INTERNAL', message: 'DB down' } };
    const api = setup(ROWS, [fail]);
    renderPage(<RetirementListPage />, { user: SA, api });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the retirement list');
    expect(within(alert).getByText('DB down')).toBeInTheDocument();
    expect(screen.queryByText('No retired filters yet')).toBeNull();
    const total = screen.getAllByText('Total Retired').find((n) => n.tagName === 'DIV')!.previousElementSibling;
    expect(total).toHaveTextContent('—');
    api.routes.splice(api.routes.indexOf(fail), 1);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('Could not load the retirement list')).toBeNull());
    expect(total).not.toHaveTextContent('—');
  });
});

// LOG-08 (2026-12-15): a record keyed in or changed by hand says so INSIDE the
// Retired By cell (screen, PDF, Excel). The approved OQ column list stays as it is.
describe('Retirement List page - LOG-08 manual note', () => {
  const MANUAL = [
    { ...ROWS[0], id: 'm1', name: 'FLT-M1', manualRecord: 'ENTERED' },
    { ...ROWS[0], id: 'm2', name: 'FLT-M2', manualRecord: 'CHANGED' },
    { ...ROWS[0], id: 'm3', name: 'FLT-M3', manualRecord: null },
  ];
  const cell = (name: string) => within(screen.getByText(name).closest('tr')!).getByTestId('retired-by');

  it('shows the note under the performer, and in the Excel and PDF cell; the columns are unchanged', async () => {
    const api = setup(MANUAL);
    renderPage(<RetirementListPage />, { user: role('QA', ['RETIREMENT_LIST_VIEW', 'RETIREMENT_LIST_EXPORT']), api });
    await screen.findByText('FLT-M1');
    expect(cell('FLT-M1')).toHaveTextContent(/^opr1Entered manually$/);
    expect(cell('FLT-M2')).toHaveTextContent(/^opr1Changed manually$/);
    expect(cell('FLT-M3')).toHaveTextContent(/^opr1$/);
    expect(within(cell('FLT-M3')).queryByTestId('manual-record-note')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledTimes(1));
    const arg = vi.mocked(exportToExcel).mock.calls[0][0];
    expect(arg.head).toEqual(['S.No', 'AHU / Block', 'Filter', 'Set', 'Retired On', 'Retired By', 'Status', 'Remarks']);
    expect(arg.rows.map((r) => r[5])).toEqual(['opr1 (entered manually)', 'opr1 (changed manually)', 'opr1']);

    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));
    expect(pdf.addTable.mock.calls[0][0].body.map((r: string[]) => r[5])).toEqual(['opr1 (entered manually)', 'opr1 (changed manually)', 'opr1']);
  });
});

// WAPT-37 follow-up (DECISIONS #98): for a role other than the Super Admin, the feed lists a filter a Super Admin
// retired without its record (`retirementRecordHidden: true`). The Retirement List leaves it out everywhere.
describe('Retirement List page: a Super Admin\'s retirement (#98)', () => {
  const HIDDEN = { id: 'h1', name: 'FLT-SA', filterSet: 'SET_A', ahuName: 'AHU-1', ahuId: 'a1', blockName: 'Block A', blockId: 'b1',
    updatedAt: now, retiredAt: null, retiredBy: null, retiredByName: null, remarks: null, terminationReason: null, manualRecord: null,
    retirementRecordHidden: true };

  it('is not listed, not counted in the tiles and not exported', async () => {
    const api = setup([...ROWS, HIDDEN]);
    vi.mocked(exportToExcel).mockImplementation(async () => {});
    renderPage(<RetirementListPage />, { user: role('QA', ['RETIREMENT_LIST_VIEW', 'RETIREMENT_LIST_EXPORT']), api });
    await screen.findByText('FLT-001');
    expect(screen.queryByText('FLT-SA')).toBeNull();
    expect(screen.getByText('Total Retired').closest('div')!.parentElement!).toHaveTextContent('3');
    expect(screen.getByText('Today').closest('div')!.parentElement!).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledTimes(1));
    expect(api.calls('POST', '/api/audit/report-export-log')[0].json).toMatchObject({ recordCount: 3 });
    expect(vi.mocked(exportToExcel).mock.calls[0][0].rows.map((r) => r[2])).toEqual(['FLT-001', 'FLT-002', '-']);
  });

  it('a feed of only such filters reads "No retired filters yet"', async () => {
    const api = setup([HIDDEN]);
    renderPage(<RetirementListPage />, { user: role('QA', ['RETIREMENT_LIST_VIEW']), api });
    expect(await screen.findByText('No retired filters yet')).toBeInTheDocument();
    expect(screen.queryByText('FLT-SA')).toBeNull();
  });
});
