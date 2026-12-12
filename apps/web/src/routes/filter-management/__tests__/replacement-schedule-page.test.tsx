import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockApi, renderPage, clearGlobalSwrCache, forgetSignedInUser, type MockRoute, signedInBearer } from '@/test-utils/page-harness';
import { baseRoutes, usePageTestLifecycle, SA, passReauth, expectSigned, continueApprovedEdit, settle, type BaseRouteOpts } from './fm-test-kit';

const pdf = { addTable: vi.fn(), save: vi.fn(), getSnapshot: vi.fn() };
vi.mock('@/lib/pdf-report', () => ({ createReport: vi.fn(async () => pdf) }));
import { createReport } from '@/lib/pdf-report';
import { ReplacementSchedulePage } from '../replacement-schedule';

usePageTestLifecycle();
beforeEach(() => { vi.mocked(createReport).mockClear(); pdf.addTable.mockClear(); pdf.save.mockClear(); });

const ENTRIES = [
  { id: 'e1', slNo: 1, ahuName: 'AHU-1', ahuId: 'a1', filterMicron: '10', filterSize: '610x610', qty: 4, scheduleDate: '2026-11-01T00:00:00Z', toleranceDays: 5, computedStatus: 'DUE', approvalStatus: 'PENDING_REVIEW', submittedByName: 'uploader' },
  { id: 'e2', slNo: 2, ahuName: 'AHU-1', ahuId: 'a1', filterMicron: '10', filterSize: '305x610', qty: 2, scheduleDate: '2026-11-02T00:00:00Z', toleranceDays: 5, computedStatus: 'IN_PROGRESS', approvalStatus: 'PENDING_APPROVAL', submittedByName: 'uploader', reviewedByName: 'mgr' },
  { id: 'e3', slNo: 3, ahuName: 'AHU-1', ahuId: 'a1', filterMicron: '5', filterSize: '', qty: 1, scheduleDate: '2026-11-03T00:00:00Z', toleranceDays: 3, computedStatus: 'COMPLETED', approvalStatus: 'APPROVED', submittedByName: 'uploader', reviewedByName: 'mgr', approvedByName: 'qa1',
    replacements: [{ filterId: 'f1', performedAt: '2026-11-03T06:00:00Z', performedByName: 'opr1' }] },
  { id: 'e4', ahuName: 'AHU-2', ahuId: 'a2', filterMicron: null, filterSize: '[object Object]', qty: 3, scheduleDate: '2026-11-04T00:00:00Z', toleranceDays: 2, computedStatus: 'MISSED', approvalStatus: 'REJECTED', approvalRemarks: 'Wrong quantity', submittedByName: 'uploader' },
  { id: 'e5', ahuName: 'AHU-3', ahuId: null, filterMicron: '3', filterSize: '592x592', qty: 6, scheduleDate: '2026-11-05T00:00:00Z', toleranceDays: 1, approvalStatus: 'PENDING', submittedByName: 'qa1' },
  { id: 'e6', ahuName: 'AHU-2', ahuId: 'a2', filterMicron: '7', filterSize: '500x500', qty: 1, scheduleDate: '2026-11-06T00:00:00Z', toleranceDays: 2, computedStatus: 'PENDING', approvalStatus: 'PENDING_REVIEW', submittedByName: 'mgr' },
];
const SCHEDULES = { data: [{ id: 's1', uploadedByName: 'uploader', createdAt: '2026-10-01T10:00:00Z', entries: ENTRIES }] };

const MANAGER = { role: 'MANAGER', username: 'mgr', permissions: ['REPLACEMENT_SCHEDULE_VIEW', 'REPLACEMENT_SCHEDULE_REVIEW'] };
const QA = { role: 'QA', username: 'qa1', permissions: ['REPLACEMENT_SCHEDULE_VIEW', 'REPLACEMENT_SCHEDULE_APPROVE'] };
const VIEWER = { role: 'OPERATOR', username: 'op', permissions: ['REPLACEMENT_SCHEDULE_VIEW'] };

function setup(extra: MockRoute[] = [], base: BaseRouteOpts = {}, schedules: any = SCHEDULES, filtersEnabled = true) {
  return mockApi([
    ...extra,
    { path: '/api/replacement-schedules', body: schedules },
    { path: '/api/config/replacement-schedule-filters/current', body: { enabled: filtersEnabled } },
    { path: '/api/assets/identifiers', body: { data: [
      { assetId: 'f1', identifierType: 'RFID', identifierValue: 'E2001' },
      { assetId: 'f1', identifierType: 'RFID', identifierValue: 'E2002' },
      { assetId: 'f2', identifierType: 'QR', identifierValue: 'QR-9' },
    ] } },
    { method: 'POST', path: '/api/audit/report-export-log', status: 201, body: { ok: true } },
    ...baseRoutes(base),
  ]);
}

const rowOf = (text: string) => screen.getByText(text).closest('tr')! as HTMLElement;
// A review or an approval asks for remarks first (D03-13, 2026-10-22).
const REMARKS = 'checked on site';
const decisionDialog = () => screen.getByRole('dialog', { name: /^(Review|Approve) (Entry|\d+ Entries)$/ });
const decide = (remarks = REMARKS) => {
  const dlg = decisionDialog();
  fireEvent.change(within(dlg).getByLabelText(/Remarks/), { target: { value: remarks } });
  fireEvent.click(within(dlg).getByRole('button', { name: /^(Send for approval|Approve)$/ }));
};

describe('Replacement Schedule page — table', () => {
  it('shows a loading state, then grouped rows with merged AHU numbering, NA cells and chips', async () => {
    const api = setup();
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    await screen.findByText('610x610');
    expect(screen.getByText('6 scheduled replacement(s)')).toBeInTheDocument();
    expect(screen.getByText(/last upload by uploader/)).toBeInTheDocument();
    // AHU-1 rows sort micron 5 before 10 (numeric) — the first AHU-1 row carries S.No 1 and the merged cells.
    const firstAhu1 = rowOf('AHU-1');
    // SA sees the selection column first; the merged S.No cell follows it
    expect(within(firstAhu1).getAllByRole('cell')[1]).toHaveTextContent(/^1$/);
    expect(firstAhu1).toHaveTextContent('COMPLETED');
    expect(firstAhu1).toHaveTextContent('Approved');
    // blank filterSize and stray "[object Object]" both read NA; null micron reads NA
    expect(within(firstAhu1).getAllByText('NA').length).toBeGreaterThanOrEqual(1);
    const rejected = rowOf('Wrong quantity');
    expect(rejected).toHaveTextContent('Rejected');
    expect(rejected).toHaveTextContent('MISSED');
    // 2026-12-01: the rejection remarks moved from the Actions cell into the new Remarks column.
    expect(within(rejected).getByTestId('replacement-remarks')).toHaveTextContent(/^Rejected: Wrong quantity$/);
    expect(within(rejected).getAllByText('NA')).toHaveLength(2);
    expect(rowOf('592x592')).toHaveTextContent('Pending');
    expect(rowOf('592x592')).toHaveTextContent('PENDING');
    expect(rowOf('305x610')).toHaveTextContent('To Approve');
    expect(rowOf('305x610')).toHaveTextContent('IN PROGRESS');
    expect(rowOf('610x610')).toHaveTextContent('To Review');
    expect(api.unmatched).toEqual([]);
  });

  it('empty schedule: an uploader is told to upload; a viewer is not offered Upload', async () => {
    const api = setup([], {}, { data: [] });
    const { unmount } = renderPage(<ReplacementSchedulePage />, { user: SA, api });
    expect(await screen.findByText('No replacement schedule yet')).toBeInTheDocument();
    expect(screen.getByText('Upload a schedule template to get started.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Upload Schedule/ })).toBeInTheDocument();
    unmount();
    localStorage.clear(); // useAuth caches the previous user; start the second role cold
    const api2 = setup([], {}, { data: [] });
    renderPage(<ReplacementSchedulePage />, { user: VIEWER, api: api2 });
    expect(await screen.findByText('No schedule has been uploaded.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upload Schedule/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Review ✓|Approve/ })).toBeNull();
    // no selection column for a viewer
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('a viewer sees no workflow buttons and no selection column', async () => {
    const api = setup();
    renderPage(<ReplacementSchedulePage />, { user: VIEWER, api });
    await screen.findByText('610x610');
    expect(screen.queryByRole('button', { name: 'Review ✓' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('expanding an AHU lazy-loads its filters with RFID tags, set, NA attributes and each filter\'s replacement status', async () => {
    const api = setup([
      { path: /\/api\/hierarchy\/filters\?ahuId=a1/, body: { data: [
        { id: 'f1', name: 'FLT-A', filterSet: 'SET_A', attributes: { micronSize: '10', filterSize: ' ' }, currentLifecycleState: 'WASH_IN' },
        { id: 'f2', name: 'FLT-B', attributes: null },
      ] } },
      { path: /\/api\/hierarchy\/filters\?ahuId=a2/, body: { data: [] } },
    ]);
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    fireEvent.click(screen.getByRole('button', { name: 'AHU-1' }));
    expect(await screen.findByText('FLT-A')).toBeInTheDocument();
    const fA = rowOf('FLT-A');
    expect(fA).toHaveTextContent('Set A');
    expect(fA).toHaveTextContent('E2001, E2002');
    expect(within(fA).getByText('NA')).toBeInTheDocument();
    // The last column is the REPLACEMENT status for the AHU's approved row (e3),
    // not the cleaning stage (2026-10-24).
    expect(screen.getByRole('columnheader', { name: 'Replacement' })).toBeInTheDocument();
    expect(fA).not.toHaveTextContent('WASH IN');
    const done = within(fA).getByText(/^Completed · /);
    expect(done).toHaveAttribute('title', 'Replaced by opr1');
    expect(fA).not.toHaveTextContent('Micron'); // one approved row: no row label
    const fB = rowOf('FLT-B');
    expect(fB).toHaveTextContent('—');
    expect(within(fB).getByText('Pending')).toBeInTheDocument();
    expect(fB).not.toHaveTextContent('To Be Cleaned');
    fireEvent.click(screen.getByRole('button', { name: 'AHU-2' }));
    expect(await screen.findByText('No filters under this AHU.')).toBeInTheDocument();
    // collapse
    fireEvent.click(screen.getByRole('button', { name: 'AHU-1' }));
    expect(screen.queryByText('FLT-A')).toBeNull();
    // AHU-3 has no ahuId → not expandable
    expect(screen.queryByRole('button', { name: 'AHU-3' })).toBeNull();
  });

  it('an AHU with one schedule row per micron shows a status line per approved row; no approved row says so', async () => {
    const rows = [
      { id: 'r1', ahuName: 'RDU', ahuId: 'rdu', filterMicron: '1', filterSize: '610', qty: 3, scheduleDate: '2026-10-10T00:00:00Z', toleranceDays: 7, computedStatus: 'COMPLETED', approvalStatus: 'APPROVED',
        replacements: [{ filterId: 'g1', performedAt: '2026-10-09T06:00:00Z', performedByName: null }, { filterId: 'g2', performedAt: '2026-10-09T06:00:00Z' }] },
      { id: 'r2', ahuName: 'RDU', ahuId: 'rdu', filterMicron: '15', filterSize: '610', qty: 3, scheduleDate: '2026-10-15T00:00:00Z', toleranceDays: 7, computedStatus: 'IN_PROGRESS', approvalStatus: 'APPROVED',
        replacements: [{ filterId: 'g1', performedAt: '2026-10-14T06:00:00Z', performedByName: 'opr2' }] },
      { id: 'r3', ahuName: 'RDU', ahuId: 'rdu', filterMicron: '30', filterSize: '610', qty: 1, scheduleDate: '2026-12-01T00:00:00Z', toleranceDays: 7, computedStatus: 'PENDING', approvalStatus: 'PENDING_REVIEW' },
      { id: 'r4', ahuName: 'NEW', ahuId: 'new', filterMicron: '1', filterSize: '610', qty: 1, scheduleDate: '2026-12-01T00:00:00Z', toleranceDays: 1, computedStatus: 'PENDING', approvalStatus: 'PENDING_REVIEW' },
    ];
    const api = setup([
      { path: /\/api\/hierarchy\/filters\?ahuId=rdu/, body: { data: [{ id: 'g1', name: 'RDU-1', attributes: {} }, { id: 'g2', name: 'RDU-2', attributes: {} }, { id: 'g3', name: 'RDU-3', attributes: {} }] } },
      { path: /\/api\/hierarchy\/filters\?ahuId=new/, body: { data: [{ id: 'n1', name: 'NEW-1', attributes: {} }] } },
    ], {}, { data: [{ id: 's9', uploadedByName: 'uploader', createdAt: '2026-10-01T10:00:00Z', entries: rows }] });
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    fireEvent.click(await screen.findByRole('button', { name: 'RDU' }));
    expect(await screen.findByText('RDU-1')).toBeInTheDocument();
    const line = (filter: string, micron: string) =>
      within(rowOf(filter)).getByText(new RegExp(`^Micron ${micron} · `)).parentElement as HTMLElement;
    expect(within(line('RDU-1', '1')).getByText(/^Completed · /)).not.toHaveAttribute('title');
    expect(within(line('RDU-1', '15')).getByText(/^Completed · /)).toHaveAttribute('title', 'Replaced by opr2');
    expect(within(line('RDU-2', '1')).getByText(/^Completed · /)).toBeInTheDocument();
    expect(within(line('RDU-2', '15')).getByText('Pending')).toBeInTheDocument();
    expect(within(line('RDU-3', '1')).getByText('Pending')).toBeInTheDocument();
    expect(rowOf('RDU-3')).not.toHaveTextContent('Micron 30'); // a row not yet approved is not a task
    fireEvent.click(screen.getByRole('button', { name: 'NEW' }));
    expect(within(await screen.findByText('NEW-1').then((el) => el.closest('tr')!)).getByText('No approved replacement')).toBeInTheDocument();
  });

  // 2026-10-26: a row covers its micron's filters, kept in step with the AHU.
  // The table shows today's Qty (the uploaded one under it when they differ),
  // the PDF prints today's, and a filter gets a line only for its own rows.
  it('Qty is today\'s (uploaded shown beside it when different); each filter is listed only on the rows it belongs to', async () => {
    const rows = [
      { id: 'q1', ahuName: 'CWH', ahuId: 'cwh', filterMicron: '1', filterSize: '610', qty: 3, currentQty: 4, scheduleDate: '2026-12-01T00:00:00Z', toleranceDays: 7, computedStatus: 'PENDING', approvalStatus: 'APPROVED',
        memberFilterIds: ['m1', 'm2', 'm3', 'm4'], replacements: [] },
      { id: 'q2', ahuName: 'CWH', ahuId: 'cwh', filterMicron: '15', filterSize: '610', qty: 2, currentQty: 2, scheduleDate: '2026-12-02T00:00:00Z', toleranceDays: 7, computedStatus: 'PENDING', approvalStatus: 'APPROVED',
        memberFilterIds: ['x1', 'x2'], replacements: [{ filterId: 'x1', performedAt: '2026-11-20T06:00:00Z' }] },
    ];
    const api = setup([
      { path: /\/api\/hierarchy\/filters\?ahuId=cwh/, body: { data: [
        { id: 'm1', name: 'CWH-M1', attributes: { micronSize: '1' } },
        { id: 'x1', name: 'CWH-X1', attributes: { micronSize: '15' } },
        { id: 'late', name: 'CWH-LATE', attributes: { micronSize: '1' } },
      ] } },
    ], {}, { data: [{ id: 's8', uploadedByName: 'uploader', createdAt: '2026-10-01T10:00:00Z', entries: rows }] });
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    const oneMicron = (await screen.findAllByText('PENDING')).map((el) => el.closest('tr')!)[0] as HTMLElement;
    expect(oneMicron).toHaveTextContent('4');
    expect(within(oneMicron).getByText('(uploaded 3)')).toBeInTheDocument();
    expect(screen.getAllByText(/^\(uploaded /)).toHaveLength(1); // the 15 µm row's Qty did not change

    fireEvent.click(screen.getByRole('button', { name: 'CWH' }));
    expect(await screen.findByText('CWH-M1')).toBeInTheDocument();
    // One row each: no "Micron … ·" prefix, and the other micron's row is not listed.
    expect(within(rowOf('CWH-M1')).getByText('Pending')).toBeInTheDocument();
    expect(within(rowOf('CWH-M1')).queryByText(/^Micron /)).toBeNull();
    expect(within(rowOf('CWH-X1')).getByText(/^Completed · /)).toBeInTheDocument();
    expect(within(rowOf('CWH-X1')).queryByText('Pending')).toBeNull();
    // A filter none of the rows covers (added after its row closed, or another micron).
    expect(within(rowOf('CWH-LATE')).getByText('No approved replacement')).toBeInTheDocument();
    expect(api.unmatched).toEqual([]);
  });

  it('with the per-role filter feature off, AHU names are plain text and identifiers are not fetched', async () => {
    const api = setup([], {}, SCHEDULES, false);
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    await waitFor(() => expect(api.calls('GET', '/api/config/replacement-schedule-filters/current').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: 'AHU-1' })).toBeNull();
    expect(api.calls('GET', '/api/assets/identifiers')).toHaveLength(0);
  });

  it('paginates the combined entry list', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, ahuName: `AHU-${String(i).padStart(2, '0')}`, filterMicron: '1', filterSize: `S${i}`, qty: 1, scheduleDate: '2026-11-01T00:00:00Z', toleranceDays: 1, approvalStatus: 'APPROVED' }));
    // 25 per page = the first configured option (2026-10-22: usePageSize; it used a fixed 25).
    const api = setup([], { pagination: { limit: 100, options: [25, 50, 100] } }, { data: [{ id: 's', uploadedByName: null, createdAt: '2026-10-01T00:00:00Z', entries: many }] });
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('S0');
    expect(screen.getByText(/last upload by —/)).toBeInTheDocument();
    // Ready state before acting: page 1 holds exactly the configured 25 (S0-S24).
    // Until the config is read the hook's fallback is 10 per page, and a Next
    // clicked then lands on S10-S19 (2026-10-22, the fallback-10 rule of 9f47353).
    await screen.findByText('S24');
    expect(screen.queryByText('S25')).toBeNull();
    expect(screen.queryByText('S29')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('S29')).toBeInTheDocument();
    expect(screen.queryByText('S0')).toBeNull();
  });

  it('2026-12-03 (D6): Reviewed by / Approved by show who signed each step and when; "--" until someone has', async () => {
    const api = setup();
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    // e2 (305x610) reviewed by mgr, not yet approved; e1 (610x610) still waiting for review; e3 approved by qa1
    expect(within(rowOf('305x610')).getByTestId('replacement-reviewed-by')).toHaveTextContent('mgr');
    expect(within(rowOf('305x610')).getByTestId('replacement-approved-by')).toHaveTextContent(/^--$/);
    expect(within(rowOf('610x610')).getByTestId('replacement-reviewed-by')).toHaveTextContent(/^--$/);
    expect(screen.getAllByTestId('replacement-approved-by').map((c) => c.textContent)).toContain('qa1');
  });

  it('2026-12-01: a Remarks column between Approval and Actions shows review, approval, rejection (with its step) and execution remarks', async () => {
    const rows = [
      { id: 'k1', ahuName: 'AHU-K', ahuId: 'k', filterMicron: '1', filterSize: 'K1', qty: 1, scheduleDate: '2026-11-01T00:00:00Z', toleranceDays: 1, approvalStatus: 'APPROVED',
        reviewRemarks: ' sizes ok ', approvalRemarks: ' go ahead ',
        executions: [{ oldFilterName: 'FLT-OLD', performedByName: 'opr1', performedAt: '2026-11-01T06:00:00Z', remarks: ' bent frame ' }, { oldFilterName: null, performedByName: null, remarks: null }] },
      { id: 'k2', ahuName: 'AHU-K', ahuId: 'k', filterMicron: '2', filterSize: 'K2', qty: 1, scheduleDate: '2026-11-02T00:00:00Z', toleranceDays: 1, approvalStatus: 'REJECTED',
        reviewRemarks: null, approvalRemarks: 'wrong micron', rejectionStage: 'REVIEW' },
      { id: 'k3', ahuName: 'AHU-K', ahuId: 'k', filterMicron: '3', filterSize: 'K3', qty: 1, scheduleDate: '2026-11-03T00:00:00Z', toleranceDays: 1, approvalStatus: 'PENDING_REVIEW' },
    ];
    const api = setup([], {}, { data: [{ id: 'sk', uploadedByName: 'uploader', createdAt: '2026-10-01T10:00:00Z', entries: rows }] });
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('K1');
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent);
    // 2026-12-03 (D6): Reviewed by / Approved by sit between Approval and Remarks.
    expect(heads.slice(heads.indexOf('Approval'), heads.indexOf('Approval') + 5)).toEqual(['Approval', 'Reviewed by', 'Approved by', 'Remarks', 'Actions']);
    const k1 = within(rowOf('K1')).getByTestId('replacement-remarks');
    expect(k1).toHaveTextContent('Review: sizes ok');
    expect(k1).toHaveTextContent('Approval: go ahead');
    expect(k1).toHaveTextContent(/Replaced: FLT-OLD \(opr1, [^)]+\): bent frame/);
    expect(k1).toHaveTextContent('Replaced: Filter: -'); // an execution with nothing recorded still shows a line
    const k2 = within(rowOf('K2')).getByTestId('replacement-remarks');
    expect(k2).toHaveTextContent(/^Rejected at review: wrong micron$/); // never shown as an approval
    expect(within(rowOf('K3')).getByTestId('replacement-remarks')).toHaveTextContent(/^--$/);
    // The PDF carries the same three remarks columns.
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));
    const body = pdf.addTable.mock.calls[0][0].body as string[][];
    expect(body[0].slice(10, 12)).toEqual(['sizes ok', 'go ahead']);
    expect(body[0][12]).toMatch(/^FLT-OLD \(opr1, [^)]+\): bent frame\nFilter: -$/);
    expect(body[1].slice(10)).toEqual(['-', 'Rejected at review: wrong micron', '-']);
    expect(body[2].slice(10)).toEqual(['-', '-', '-']);
  });
});

describe('Replacement Schedule page — review / approve / reject', () => {
  it('a reviewer reviews one entry: POST /entries/review approve; server-processed count in the toast', async () => {
    const api = setup([{ method: 'POST', path: '/api/replacement-schedules/entries/review', body: { processed: 1 } }]);
    renderPage(<ReplacementSchedulePage />, { user: MANAGER, api });
    await screen.findByText('610x610');
    // the manager's own upload (e6) offers no checkbox — separation of duties
    expect(within(rowOf('500x500')).queryByRole('checkbox')).toBeNull();
    expect(within(rowOf('610x610')).getByRole('checkbox')).toBeInTheDocument();
    // approval-stage rows are not reviewable by a reviewer
    expect(within(rowOf('305x610')).queryByRole('button', { name: 'Approve' })).toBeNull();
    fireEvent.click(within(rowOf('610x610')).getByRole('button', { name: 'Review ✓' }));
    // remarks are required: the confirm stays disabled under 3 characters, Cancel sends nothing
    const dlg = decisionDialog();
    const confirm = within(dlg).getByRole('button', { name: 'Send for approval' });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dlg).getByLabelText(/Remarks/), { target: { value: ' ok ' } });
    expect(confirm).toBeDisabled();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Review Entry' })).toBeNull();
    expect(api.calls('POST', '/api/replacement-schedules/entries/review')).toHaveLength(0);
    fireEvent.click(within(rowOf('610x610')).getByRole('button', { name: 'Review ✓' }));
    decide('  sizes match the drawing  ');
    expect(await screen.findByText('Reviewed')).toBeInTheDocument();
    expect(screen.getByText('1 entry sent for approval')).toBeInTheDocument();
    expect(api.calls('POST', '/api/replacement-schedules/entries/review')[0].json).toEqual({ entryIds: ['e1'], action: 'approve', remarks: 'sizes match the drawing' });
    expect(screen.queryByRole('dialog', { name: 'Review Entry' })).toBeNull();
  });

  it('an approver approves one entry; a refusal is shown and the buttons re-enable', async () => {
    const api = setup([
      { method: 'POST', path: '/api/replacement-schedules/entries/approve', status: 409, times: 1, body: { error: 'SELF_APPROVAL_FORBIDDEN', message: 'You reviewed this entry' } },
      { method: 'POST', path: '/api/replacement-schedules/entries/approve', body: {} },
    ]);
    renderPage(<ReplacementSchedulePage />, { user: QA, api });
    await screen.findByText('305x610');
    const approveBtn = within(rowOf('305x610')).getByRole('button', { name: 'Approve' });
    fireEvent.click(approveBtn);
    decide();
    expect(await screen.findByText('You reviewed this entry')).toBeInTheDocument();
    expect(screen.getByText('Error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(approveBtn).toBeEnabled());
    // the refusal leaves the remarks dialog open with what was typed, for the retry
    expect(within(decisionDialog()).getByLabelText(/Remarks/)).toHaveValue(REMARKS);
    fireEvent.click(within(decisionDialog()).getByRole('button', { name: 'Approve' }));
    // no `processed` in the response -> falls back to the request size
    expect(await screen.findByText('1 entry approved')).toBeInTheDocument();
    expect(api.calls('POST', '/api/replacement-schedules/entries/approve')[1].json).toEqual({ entryIds: ['e2'], comment: REMARKS });
  });

  it('reject at review needs 3+ characters of remarks and posts action=reject with trimmed remarks', async () => {
    const api = setup([{ method: 'POST', path: '/api/replacement-schedules/entries/review', body: { processed: 1 } }]);
    renderPage(<ReplacementSchedulePage />, { user: MANAGER, api });
    await screen.findByText('610x610');
    fireEvent.click(within(rowOf('610x610')).getByRole('button', { name: 'Reject' }));
    const dlg = screen.getByRole('heading', { name: 'Reject Entry' }).parentElement!;
    const confirm = within(dlg).getByRole('button', { name: 'Reject' });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dlg).getByPlaceholderText('Reason for rejection…'), { target: { value: ' no ' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dlg).getByPlaceholderText('Reason for rejection…'), { target: { value: '  wrong date  ' } });
    fireEvent.click(confirm);
    expect(await screen.findByText('1 entry rejected')).toBeInTheDocument();
    expect(api.calls('POST', '/api/replacement-schedules/entries/review')[0].json).toEqual({ entryIds: ['e1'], action: 'reject', remarks: 'wrong date' });
    expect(screen.queryByRole('heading', { name: 'Reject Entry' })).toBeNull();
  });

  it('reject at approval posts to /entries/reject; Cancel closes the dialog without a request', async () => {
    const api = setup([{ method: 'POST', path: '/api/replacement-schedules/entries/reject', body: { processed: 1 } }]);
    renderPage(<ReplacementSchedulePage />, { user: QA, api });
    await screen.findByText('305x610');
    fireEvent.click(within(rowOf('305x610')).getByRole('button', { name: 'Reject' }));
    fireEvent.click(within(screen.getByRole('heading', { name: 'Reject Entry' }).parentElement!).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('heading', { name: 'Reject Entry' })).toBeNull();
    fireEvent.click(within(rowOf('305x610')).getByRole('button', { name: 'Reject' }));
    const dlg = screen.getByRole('heading', { name: 'Reject Entry' }).parentElement!;
    fireEvent.change(within(dlg).getByPlaceholderText('Reason for rejection…'), { target: { value: 'Qty mismatch' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('1 entry rejected')).toBeInTheDocument();
    expect(api.calls('POST', '/api/replacement-schedules/entries/reject')[0].json).toEqual({ entryIds: ['e2'], remarks: 'Qty mismatch' });
  });

  it('a row the viewer uploaded or reviewed offers no Approve / Review, only the note (2026-12-03, SELF_APPROVAL_FORBIDDEN)', async () => {
    const api = setup();
    renderPage(<ReplacementSchedulePage />, { user: QA, api });
    await screen.findByText('592x592');
    // QA uploaded e5: the approval note, no buttons
    expect(within(rowOf('592x592')).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(rowOf('592x592')).toHaveTextContent('You submitted or reviewed this');
    // e2 was uploaded and reviewed by others: Approve offered
    expect(within(rowOf('305x610')).getByRole('button', { name: 'Approve' })).toBeInTheDocument();
  });

  it('the Manager who uploaded a row is not offered its review', async () => {
    const api = setup();
    renderPage(<ReplacementSchedulePage />, { user: MANAGER, api });
    await screen.findByText('500x500');
    expect(within(rowOf('500x500')).queryByRole('button', { name: 'Review ✓' })).toBeNull();
    expect(rowOf('500x500')).toHaveTextContent('You submitted this');
    expect(within(rowOf('610x610')).getByRole('button', { name: 'Review ✓' })).toBeInTheDocument();
  });

  it('bulk: select-all picks only rows waiting on the viewer (never their own); bulk approve + clear', async () => {
    const api = setup([{ method: 'POST', path: '/api/replacement-schedules/entries/approve', body: { processed: 1 } }]);
    renderPage(<ReplacementSchedulePage />, { user: QA, api });
    await screen.findByText('305x610');
    // QA uploaded e5 (PENDING) -> not selectable
    expect(within(rowOf('592x592')).queryByRole('checkbox')).toBeNull();
    const [all] = screen.getAllByRole('checkbox');
    fireEvent.click(all);
    expect(screen.getByText('1 entry selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByText('1 entry selected')).toBeNull();
    fireEvent.click(within(rowOf('305x610')).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve selected (1)' }));
    decide();
    expect(await screen.findByText('1 entry approved')).toBeInTheDocument();
    expect(api.calls('POST', '/api/replacement-schedules/entries/approve')[0].json).toEqual({ entryIds: ['e2'], comment: REMARKS });
    // selection cleared after success
    expect(within(rowOf('305x610')).getByRole('checkbox')).not.toBeChecked();
  });

  // The SUPER_ADMIN bulk flow was ONE test of three server round trips plus a
  // fourth click left in flight at its end: 1.5-3.1 s in loaded runs, 5.15 s in
  // one (2026-10-22), past the 5 s default. One bulk action per test; every
  // assertion of the original is kept, and the trailing Approve click (which had
  // no route and nothing asserted on it) is now a test of its own.
  const renderBulkSa = async (routes: MockRoute[]) => {
    const api = setup(routes);
    renderPage(<ReplacementSchedulePage />, { user: { ...SA, username: 'sa' }, api });
    await screen.findByText('610x610');
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    // e1 + e6 at review, e2 + e5 at approval
    expect(screen.getByText('4 entries selected')).toBeInTheDocument();
    return api;
  };

  it('bulk as SUPER_ADMIN: select-all takes both stages side by side and toggles off again', async () => {
    await renderBulkSa([]);
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    expect(screen.queryByText('4 entries selected')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Review selected/ })).toBeNull();
  });

  it('bulk as SUPER_ADMIN: Review selected sends only the review-stage rows', async () => {
    const api = await renderBulkSa([{ method: 'POST', path: '/api/replacement-schedules/entries/review', body: { processed: 3 } }]);
    fireEvent.click(screen.getByRole('button', { name: 'Review selected (2)' }));
    expect(screen.getByRole('dialog', { name: 'Review 2 Entries' })).toBeInTheDocument();
    decide();
    expect(await screen.findByText('3 entries sent for approval')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(api.calls('POST', '/api/replacement-schedules/entries/review')[0].json.entryIds.sort()).toEqual(['e1', 'e6']);
    expect(api.calls('POST', '/api/replacement-schedules/entries/review')[0].json.remarks).toBe(REMARKS);
    expect(screen.queryByText('4 entries selected')).toBeNull();
    // a finished action re-enables the bulk bar: the next selection can act again
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    expect(screen.getByText('4 entries selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reject (2)' }));
    expect(screen.getByRole('heading', { name: 'Reject 2 Entries' })).toBeInTheDocument();
  });

  it('bulk as SUPER_ADMIN: Reject (n) rejects the approval-stage rows with the remarks', async () => {
    const api = await renderBulkSa([{ method: 'POST', path: '/api/replacement-schedules/entries/reject', body: { processed: 2 } }]);
    fireEvent.click(screen.getByRole('button', { name: 'Reject (2)' }));
    expect(screen.getByRole('heading', { name: 'Reject 2 Entries' })).toBeInTheDocument();
    const dlg = screen.getByRole('heading', { name: 'Reject 2 Entries' }).parentElement!;
    fireEvent.change(within(dlg).getByPlaceholderText('Reason for rejection…'), { target: { value: 'Duplicate rows' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('2 entries rejected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(api.calls('POST', '/api/replacement-schedules/entries/reject')[0].json).toEqual({ entryIds: expect.arrayContaining(['e2', 'e5']), remarks: 'Duplicate rows' });
  });

  it('bulk as SUPER_ADMIN: Reject at review (n) rejects the review-stage rows through /entries/review', async () => {
    const api = await renderBulkSa([{ method: 'POST', path: '/api/replacement-schedules/entries/review', body: { processed: 2 } }]);
    fireEvent.click(screen.getByRole('button', { name: 'Reject at review (2)' }));
    expect(screen.getByRole('heading', { name: 'Reject 2 Entries' })).toBeInTheDocument();
    const dlg = screen.getByRole('heading', { name: 'Reject 2 Entries' }).parentElement!;
    fireEvent.change(within(dlg).getByPlaceholderText('Reason for rejection…'), { target: { value: 'Duplicate rows' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('2 entries rejected')).toBeInTheDocument();
    expect(api.calls('POST', '/api/replacement-schedules/entries/review')[0].json).toEqual({ entryIds: expect.arrayContaining(['e1', 'e6']), action: 'reject', remarks: 'Duplicate rows' });
  });

  it('bulk as SUPER_ADMIN: Approve selected (n) approves the approval-stage rows', async () => {
    const api = await renderBulkSa([{ method: 'POST', path: '/api/replacement-schedules/entries/approve', body: { processed: 2 } }]);
    fireEvent.click(screen.getByRole('button', { name: 'Approve selected (2)' }));
    expect(screen.getByRole('dialog', { name: 'Approve 2 Entries' })).toBeInTheDocument();
    decide();
    expect(await screen.findByText('2 entries approved')).toBeInTheDocument();
    expect(api.calls('POST', '/api/replacement-schedules/entries/approve')[0].json.entryIds.sort()).toEqual(['e2', 'e5']);
    expect(api.calls('POST', '/api/replacement-schedules/entries/approve')[0].json.comment).toBe(REMARKS);
  });

  it('a gated approval prompts for the password and signs; cancelling silently re-enables the buttons', async () => {
    const api = setup([{ method: 'POST', path: '/api/replacement-schedules/entries/approve', body: { processed: 1 } }], { reauthActions: ['APPROVE_REPLACEMENT_SCHEDULE'] });
    renderPage(<ReplacementSchedulePage />, { user: QA, api });
    await screen.findByText('305x610');
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    const approveBtn = within(rowOf('305x610')).getByRole('button', { name: 'Approve' });
    fireEvent.click(approveBtn);
    decide();
    expect(await screen.findByText(/Performing "Approve Replacement Schedule" requires identity verification/)).toBeInTheDocument();
    expect(approveBtn).toBeDisabled();
    const pw = screen.getByPlaceholderText('Enter your password');
    fireEvent.click(within(pw.closest('.max-w-lg') as HTMLElement).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(approveBtn).toBeEnabled());
    // a dismissed prompt is a choice, not a failure: no error dialog
    expect(screen.queryByText(/Cancelled/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'OK' })).toBeNull();
    expect(api.calls('POST', '/api/replacement-schedules/entries/approve')).toHaveLength(0);
    // the remarks dialog is still open with the remarks kept; confirming again asks for the password
    fireEvent.click(within(decisionDialog()).getByRole('button', { name: 'Approve' }));
    await passReauth();
    expect(await screen.findByText('1 entry approved')).toBeInTheDocument();
    expectSigned(api.calls('POST', '/api/replacement-schedules/entries/approve')[0]);
  });

  it('a cancelled review prompt is silent and re-enables the buttons', async () => {
    const api = setup([], { reauthActions: ['REVIEW_REPLACEMENT_SCHEDULE'] });
    renderPage(<ReplacementSchedulePage />, { user: MANAGER, api });
    await screen.findByText('610x610');
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    const reviewBtn = within(rowOf('610x610')).getByRole('button', { name: 'Review ✓' });
    fireEvent.click(reviewBtn);
    decide();
    const pw = await screen.findByPlaceholderText('Enter your password');
    expect(reviewBtn).toBeDisabled();
    fireEvent.click(within(pw.closest('.max-w-lg') as HTMLElement).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(reviewBtn).toBeEnabled());
    expect(screen.queryByText(/Cancelled/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'OK' })).toBeNull();
    expect(api.calls('POST', '/api/replacement-schedules/entries/review')).toHaveLength(0);
  });

  it('a cancelled reject prompt is silent; the reject dialog stays open with the remarks kept', async () => {
    const api = setup([{ method: 'POST', path: '/api/replacement-schedules/entries/reject', body: { processed: 1 } }], { reauthActions: ['REJECT_REPLACEMENT_SCHEDULE'] });
    renderPage(<ReplacementSchedulePage />, { user: QA, api });
    await screen.findByText('305x610');
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(within(rowOf('305x610')).getByRole('button', { name: 'Reject' }));
    const dlg = screen.getByRole('heading', { name: 'Reject Entry' }).parentElement!;
    fireEvent.change(within(dlg).getByPlaceholderText('Reason for rejection…'), { target: { value: 'Qty mismatch' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Reject' }));
    const pw = await screen.findByPlaceholderText('Enter your password');
    fireEvent.click(within(pw.closest('.max-w-lg') as HTMLElement).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByPlaceholderText('Enter your password')).toBeNull());
    expect(screen.queryByText(/Cancelled/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'OK' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Reject Entry' })).toBeInTheDocument();
    expect(within(dlg).getByPlaceholderText('Reason for rejection…')).toHaveValue('Qty mismatch');
    await waitFor(() => expect(within(dlg).getByRole('button', { name: 'Reject' })).toBeEnabled());
    expect(api.calls('POST', '/api/replacement-schedules/entries/reject')).toHaveLength(0);
    // and the retry goes through, signed
    fireEvent.click(within(dlg).getByRole('button', { name: 'Reject' }));
    await passReauth();
    expect(await screen.findByText('1 entry rejected')).toBeInTheDocument();
    expectSigned(api.calls('POST', '/api/replacement-schedules/entries/reject')[0]);
  });

  it('a stale gate: the server answers REAUTH_REQUIRED, the prompt opens and the retry is signed', async () => {
    const api = setup([
      { method: 'POST', path: '/api/replacement-schedules/entries/review', status: 401, times: 1, body: { error: 'REAUTH_REQUIRED', message: 'Re-authentication required' } },
      { method: 'POST', path: '/api/replacement-schedules/entries/review', body: { processed: 1 } },
    ]);
    renderPage(<ReplacementSchedulePage />, { user: MANAGER, api });
    await screen.findByText('610x610');
    fireEvent.click(within(rowOf('610x610')).getByRole('button', { name: 'Review ✓' }));
    decide();
    await passReauth();
    expect(await screen.findByText('1 entry sent for approval')).toBeInTheDocument();
    const calls = api.calls('POST', '/api/replacement-schedules/entries/review');
    expect(calls).toHaveLength(2);
    expect(calls[0].headers['x-reauth-password']).toBeUndefined();
    expectSigned(calls[1]);
  });
});

describe('Replacement Schedule page — export + template', () => {
  it('Excel: logs the export, then downloads the server workbook with the same signature', async () => {
    const api = setup([{ path: '/api/replacement-schedules/export.xlsx', body: { bytes: 1 } }], { reauthActions: ['EXPORT_REPLACEMENT_SCHEDULE'] });
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await passReauth();
    await waitFor(() => expect(api.calls('GET', '/api/replacement-schedules/export.xlsx')).toHaveLength(1));
    const log = api.calls('POST', '/api/audit/report-export-log')[0];
    expect(log.json).toMatchObject({ reportType: 'Replacement Schedule', format: 'Excel', recordCount: 6 });
    expect(log.json.filters).toEqual({}); // the whole schedule: the page has no filters
    expectSigned(log);
    const idxLog = api.requests.indexOf(log);
    const xlsx = api.calls('GET', '/api/replacement-schedules/export.xlsx')[0];
    expect(api.requests.indexOf(xlsx)).toBeGreaterThan(idxLog);
    expect(xlsx.headers['x-reauth-password']).toBe('Secret@123');
    expect(xlsx.headers.authorization).toBe(signedInBearer());
    await waitFor(() => expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled());
    expect(URL.createObjectURL).toHaveBeenCalled();
  });

  it('Excel: a failed workbook download is reported; an oversize export is refused before logging', async () => {
    const api = setup([{ path: '/api/replacement-schedules/export.xlsx', status: 500, body: { error: 'X' } }]);
    const { unmount } = renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    expect(await screen.findByText('HTTP 500')).toBeInTheDocument();
    expect(screen.getByText('Export failed')).toBeInTheDocument();
    unmount();
    const api2 = setup([], { exportLimit: { maxRecords: 5, message: '{count} rows exceed {max}' } });
    renderPage(<ReplacementSchedulePage />, { user: SA, api: api2 });
    await screen.findByText('610x610');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    expect(await screen.findByText('6 rows exceed 5')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    expect(await screen.findByText('6 rows exceed 5')).toBeInTheDocument();
    expect(api2.calls('POST', '/api/audit/report-export-log')).toHaveLength(0);
    expect(createReport).not.toHaveBeenCalled();
  });

  it('PDF: builds the table with approval labels and NA cells, logs, then saves', async () => {
    const api = setup();
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createReport).mock.calls[0][0]).toMatchObject({ reportKey: 'replacement-schedule', title: 'Replacement Schedule', subtitle: 'Total: 6 entries' });
    // 2026-12-01: the "printed at" stamp is a date AND a time (it was the date only).
    const printedAt = vi.mocked(createReport).mock.calls[0][0].formatDateTime('2026-10-21T08:30:00Z');
    expect(printedAt).toMatch(/\d{1,2}:\d{2}/);
    expect(printedAt).toMatch(/2026/);
    const t = pdf.addTable.mock.calls[0][0];
    // 2026-12-01: three remarks columns were added (review, approval / rejection, execution).
    expect(t.head).toEqual(['S.No', 'AHU', 'Micron', 'Filter Dimensions', 'Qty', 'Date', 'Status', 'Uploaded By', 'Reviewed By', 'Approved By', 'Review Remarks', 'Approval / Rejection Remarks', 'Execution Remarks']);
    expect(t.body[0]).toEqual(['1', 'AHU-1', '10', '610x610', '4', expect.any(String), 'To Review', 'uploader', '-', '-', '-', '-', '-']);
    // 2026-12-01: a rejection's remarks are printed as a rejection (no step recorded on e4).
    expect(t.body[3]).toEqual(['4', 'AHU-2', 'NA', 'NA', '3', expect.any(String), 'Rejected', 'uploader', '-', '-', '-', 'Rejected: Wrong quantity', '-']);
    // 2026-12-01: the slice now runs through the three remarks cells (e3 has none).
    expect(t.body[2].slice(7)).toEqual(['uploader', 'mgr', 'qa1', '-', '-', '-']);
    expect(api.calls('POST', '/api/audit/report-export-log')[0].json).toMatchObject({ reportType: 'Replacement Schedule', format: 'PDF', recordCount: 6 });
  });

  it('PDF with nothing scheduled says so; a cancelled prompt is silent', async () => {
    const api = setup([], { reauthActions: ['EXPORT_REPLACEMENT_SCHEDULE'] }, { data: [] });
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('No replacement schedule yet');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    expect(await screen.findByText('No replacement entries')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await screen.findByPlaceholderText('Enter your password');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByPlaceholderText('Enter your password')).toBeNull());
    expect(screen.queryByText('Export failed')).toBeNull();
    expect(api.calls('GET', '/api/replacement-schedules/export.xlsx')).toHaveLength(0);
  });

  it('PDF: a build failure is reported as "Export failed"', async () => {
    const api = setup();
    vi.mocked(createReport).mockRejectedValueOnce(new Error('canvas unavailable'));
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    expect(await screen.findByText('canvas unavailable')).toBeInTheDocument();
  });

  it('Download Template: saves the file; 401 reads "Session expired."; other HTTP and network errors are named', async () => {
    const api = setup([
      { path: '/api/replacement-schedules/template.xlsx', times: 1, body: { bytes: 1 } },
      { path: '/api/replacement-schedules/template.xlsx', times: 1, status: 401, body: { error: 'X' } },
      { path: '/api/replacement-schedules/template.xlsx', times: 1, status: 503, body: { error: 'X' } },
      { path: '/api/replacement-schedules/template.xlsx', body: () => { throw new TypeError('Network down'); } },
    ]);
    // The template is offered only to a role that can upload (2026-12-03).
    renderPage(<ReplacementSchedulePage />, { user: { ...VIEWER, permissions: [...VIEWER.permissions, 'REPLACEMENT_SCHEDULE_UPLOAD'] }, api });
    await screen.findByText('610x610');
    const btn = screen.getByRole('button', { name: /Download Template/ });
    fireEvent.click(btn);
    await waitFor(() => expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1));
    expect(api.calls('GET', '/api/replacement-schedules/template.xlsx')[0].headers.authorization).toBe(signedInBearer());
    fireEvent.click(btn);
    expect(await screen.findByText('Session expired.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    fireEvent.click(btn);
    expect(await screen.findByText('HTTP 503')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    fireEvent.click(btn);
    expect(await screen.findByText('Network down')).toBeInTheDocument();
  });
});

describe('Replacement Schedule page — upload', () => {
  const file = () => new File(['x'], 'schedule.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const formBody = (url: string) => {
    const call = vi.mocked(fetch).mock.calls.find(([u]) => String(u).endsWith(url));
    return call?.[1]?.body as FormData | undefined;
  };
  const PREVIEW = {
    rows: [
      { ahuName: 'AHU-9', filterMicron: '10', filterSize: '610x610', qty: 2, scheduleDate: '2026-12-01', toleranceDays: 5 },
      { ahuName: 'AHU-8', filterMicron: '5', filterSize: '305x305', qty: 1, scheduleDate: 'not-a-date', toleranceDays: 2 },
    ],
    results: [{ row: 2, status: 'ok' }, { row: 3, status: 'ok' }],
  };

  // 2026-12-01: an upload says why; the box appears in the preview when there are no row errors.
  const UPLOAD_REASON = 'annual plan';
  const giveUploadReason = (text = UPLOAD_REASON) =>
    fireEvent.change(screen.getByTestId('replacement-upload-reason'), { target: { value: text } });
  /** Wait for the preview, then give the reason. */
  const readyToUpload = async () => {
    await screen.findByTestId('replacement-upload-reason');
    giveUploadReason();
  };

  async function openAndPick(api: ReturnType<typeof setup>, user: any = SA) {
    renderPage(<ReplacementSchedulePage />, { user, api });
    await screen.findByText('610x610');
    fireEvent.click(screen.getByRole('button', { name: /Upload Schedule/ }));
    expect(screen.getByRole('heading', { name: 'Upload Replacement Schedule' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Schedule file (.xlsx)'), { target: { files: [file()] } });
  }

  it('validate → preview (sorted, merged) → upload → results; toast names the created count', async () => {
    const api = setup([
      { method: 'POST', path: '/api/replacement-schedules/validate', body: PREVIEW },
      { method: 'POST', path: '/api/replacement-schedules', status: 201, body: { created: 2, failed: 0, results: [{ row: 2, status: 'ok' }, { row: 3, status: 'ok' }] } },
    ]);
    await openAndPick(api);
    expect(await screen.findByText('2 row(s) ready — no errors.')).toBeInTheDocument();
    expect((formBody('/api/replacement-schedules/validate') as FormData).get('file')).toBeInstanceOf(File);
    // AHU-8 sorts before AHU-9 in the preview
    const previewRows = screen.getAllByRole('row').filter((r) => /AHU-[89]/.test(r.textContent ?? ''));
    expect(previewRows[0]).toHaveTextContent('AHU-8');
    expect(previewRows[0]).toHaveTextContent('not-a-date');
    giveUploadReason();
    fireEvent.click(screen.getByRole('button', { name: 'Upload 2 row(s)' }));
    expect(await screen.findByText('Schedule uploaded')).toBeInTheDocument();
    expect(screen.getByText('2 entries created')).toBeInTheDocument();
    expect(screen.getByText('Created')).toBeInTheDocument();
    expect(screen.getByText(/All rows passed validation/)).toBeInTheDocument();
    expect(api.calls('POST', '/api/replacement-schedules')[0].headers['x-reauth-password']).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('heading', { name: 'Upload Replacement Schedule' })).toBeNull();
  });

  it('rows already on the schedule are listed as skipped (not errors); Upload counts only the new rows (2026-12-03)', async () => {
    const api = setup([
      { method: 'POST', path: '/api/replacement-schedules/validate', body: { rows: PREVIEW.rows, results: [
        { row: 2, status: 'skipped', ahuName: 'AHU-9', error: 'Already on the schedule for AHU "AHU-9", micron 10, 2026-12-01 - skipped' },
        { row: 3, status: 'success', ahuName: 'AHU-8' },
      ] } },
      { method: 'POST', path: '/api/replacement-schedules', body: { created: 1, failed: 0, skipped: 1, results: [
        { row: 2, status: 'skipped', error: 'Already on the schedule for AHU "AHU-9", micron 10, 2026-12-01 - skipped' }, { row: 3, status: 'success' },
      ] } },
    ]);
    await openAndPick(api);
    expect(await screen.findByText('1 row(s) ready — no errors.')).toBeInTheDocument();
    expect(screen.getByTestId('replacement-upload-skipped')).toHaveTextContent('Row 2: Already on the schedule for AHU "AHU-9"');
    giveUploadReason();
    fireEvent.click(screen.getByRole('button', { name: 'Upload 1 row(s)' }));
    expect(await screen.findByText('1 entry created')).toBeInTheDocument();
    expect(screen.getByText('1 row already scheduled — skipped, nothing changed')).toBeInTheDocument();
    expect(screen.getByText(/All rows passed validation/)).toBeInTheDocument();
  });

  it('a file whose every row is already scheduled offers no Upload', async () => {
    const api = setup([{ method: 'POST', path: '/api/replacement-schedules/validate', body: { rows: PREVIEW.rows, results: [
      { row: 2, status: 'skipped', error: 'Already on the schedule - skipped' }, { row: 3, status: 'skipped', error: 'Same AHU, micron and date as row 2 - skipped' },
    ] } }]);
    await openAndPick(api);
    expect(await screen.findByText('Every row is already on the schedule — nothing to upload.')).toBeInTheDocument();
    giveUploadReason();
    expect(screen.getByRole('button', { name: 'Upload 0 row(s)' })).toBeDisabled();
    expect(api.calls('POST', '/api/replacement-schedules')).toHaveLength(0);
  });

  it('validation errors list each row and keep Upload disabled', async () => {
    const api = setup([{ method: 'POST', path: '/api/replacement-schedules/validate', body: { rows: PREVIEW.rows, results: [
      { row: 2, status: 'ok' }, { row: 3, status: 'error', column: 'Schedule Date', error: 'Invalid date' }, { row: 4, status: 'error', error: 'Unknown AHU' },
    ] } }]);
    await openAndPick(api);
    expect(await screen.findByText(/2 error\(s\) found/)).toBeInTheDocument();
    expect(screen.getByText('Row 3 · Schedule Date: Invalid date')).toBeInTheDocument();
    expect(screen.getByText('Row 4: Unknown AHU')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload 2 row(s)' })).toBeDisabled();
    // 2026-12-01: the reason box is shown here too, so this proves the ROW-ERRORS
    // rule on its own: a valid reason does not enable Upload while rows are in error.
    fireEvent.change(screen.getByTestId('replacement-upload-reason'), { target: { value: 'annual replacement plan' } });
    expect(screen.getByRole('button', { name: 'Upload 2 row(s)' })).toBeDisabled();
    expect(api.calls('POST', '/api/replacement-schedules')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('heading', { name: 'Upload Replacement Schedule' })).toBeNull();
  });

  it('an unreadable file shows the server message; a network failure shows its message; no file = nothing sent', async () => {
    const api = setup([
      { method: 'POST', path: '/api/replacement-schedules/validate', times: 1, status: 400, body: { error: 'BAD_FILE', message: 'Missing column: Qty' } },
      { method: 'POST', path: '/api/replacement-schedules/validate', times: 1, status: 415, body: {} },
      { method: 'POST', path: '/api/replacement-schedules/validate', body: () => { throw new TypeError('Connection reset'); } },
    ]);
    await openAndPick(api);
    expect(await screen.findByText('Missing column: Qty')).toBeInTheDocument();
    const input = screen.getByLabelText('Schedule file (.xlsx)');
    fireEvent.change(input, { target: { files: [file()] } });
    expect(await screen.findByText('Could not read file (HTTP 415)')).toBeInTheDocument();
    fireEvent.change(input, { target: { files: [file()] } });
    expect(await screen.findByText('Connection reset')).toBeInTheDocument();
    fireEvent.change(input, { target: { files: [] } });
    expect(api.calls('POST', '/api/replacement-schedules/validate')).toHaveLength(3);
  });

  it('an upload refused without row results returns to the preview with the message', async () => {
    const api = setup([
      { method: 'POST', path: '/api/replacement-schedules/validate', body: PREVIEW },
      { method: 'POST', path: '/api/replacement-schedules', status: 409, times: 1, body: { error: 'PM_VISIT_OVERLAP', message: 'Overlapping dates for AHU-9' } },
      { method: 'POST', path: '/api/replacement-schedules', status: 500, body: {} },
    ]);
    await openAndPick(api);
    await readyToUpload(); // kept through the refusal for the retry
    fireEvent.click(await screen.findByRole('button', { name: 'Upload 2 row(s)' }));
    expect(await screen.findByText('Overlapping dates for AHU-9')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Upload 2 row(s)' }));
    expect(await screen.findByText('Upload failed (HTTP 500)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload 2 row(s)' })).toBeInTheDocument();
  });

  it('a partially refused upload (row results returned) shows the results without a success toast', async () => {
    const api = setup([
      { method: 'POST', path: '/api/replacement-schedules/validate', body: PREVIEW },
      { method: 'POST', path: '/api/replacement-schedules', status: 400, body: { created: 0, failed: 1, results: [{ row: 2, status: 'error', column: 'AHU Name', value: 'AHU-9', error: 'AHU not found' }, { row: 3, status: 'error' }] } },
    ]);
    await openAndPick(api);
    await readyToUpload();
    fireEvent.click(await screen.findByRole('button', { name: 'Upload 2 row(s)' }));
    expect(await screen.findByText('Rows with errors — fix and re-upload')).toBeInTheDocument();
    expect(screen.getByText(/AHU not found/)).toBeInTheDocument();
    expect(screen.getByText(/Failed/)).toBeInTheDocument();
    expect(screen.queryByText('Schedule uploaded')).toBeNull();
  });

  it('a gated upload sends the password in x-reauth-password; cancelling the prompt returns to the preview', async () => {
    const api = setup([
      { method: 'POST', path: '/api/replacement-schedules/validate', body: PREVIEW },
      { method: 'POST', path: '/api/replacement-schedules', status: 201, body: { created: 1, failed: 0, results: [] } },
    ], { reauthActions: ['UPLOAD_REPLACEMENT_SCHEDULE'] });
    await openAndPick(api);
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    await readyToUpload();
    fireEvent.click(await screen.findByRole('button', { name: 'Upload 2 row(s)' }));
    expect(screen.getByText('Uploading…')).toBeInTheDocument();
    const pw = await screen.findByPlaceholderText('Enter your password');
    fireEvent.click(within(pw.closest('.max-w-lg') as HTMLElement).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('button', { name: 'Upload 2 row(s)' })).toBeInTheDocument();
    expect(api.calls('POST', '/api/replacement-schedules')).toHaveLength(0);
    // The reason survives the dismissed prompt: the retry needs no retyping.
    expect(screen.getByTestId('replacement-upload-reason')).toHaveValue(UPLOAD_REASON);
    fireEvent.click(screen.getByRole('button', { name: 'Upload 2 row(s)' }));
    await passReauth();
    expect(await screen.findByText('1 entry created')).toBeInTheDocument();
    expect(api.calls('POST', '/api/replacement-schedules')[0].headers['x-reauth-password']).toBe('Secret@123');
    expect(api.calls('POST', '/api/replacement-schedules')[0].form!.get('reason')).toBe(UPLOAD_REASON);
  });

  it('closing the dialog with the X keeps nothing; reopening starts at file selection', async () => {

    const api = setup([{ method: 'POST', path: '/api/replacement-schedules/validate', body: PREVIEW }]);
    await openAndPick(api);
    await screen.findByText('2 row(s) ready — no errors.');
    const header = screen.getByRole('heading', { name: 'Upload Replacement Schedule' }).parentElement!.parentElement!;
    fireEvent.click(within(header).getByRole('button'));
    expect(screen.queryByRole('heading', { name: 'Upload Replacement Schedule' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Upload Schedule/ }));
    expect(screen.getByLabelText('Schedule file (.xlsx)')).toBeInTheDocument();
    expect(screen.queryByText('2 row(s) ready — no errors.')).toBeNull();
  });

  // 2026-10-21 (web coverage F3): the page built its upload error with the code
  // on `.code` only, while the re-auth hook reads `.error`, so neither refusal
  // below reached the prompt. Errors now come from apiErrorFromResponse.
  it('a wrong password on the gated upload keeps the prompt open with "Incorrect password"', async () => {
    const api = setup([
      { method: 'POST', path: '/api/replacement-schedules/validate', body: PREVIEW },
      { method: 'POST', path: '/api/replacement-schedules', status: 401, times: 1, body: { error: 'REAUTH_FAILED', message: 'Invalid password' } },
      { method: 'POST', path: '/api/replacement-schedules', status: 201, body: { created: 2, failed: 0, results: [] } },
    ], { reauthActions: ['UPLOAD_REPLACEMENT_SCHEDULE'] });
    await openAndPick(api);
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    await readyToUpload();
    fireEvent.click(await screen.findByRole('button', { name: 'Upload 2 row(s)' }));
    await passReauth('wrong');
    expect(await screen.findByText('Incorrect password. Please try again.')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Enter your password')).toBeInTheDocument();
  });

  it('a stale gate (server says REAUTH_REQUIRED) opens the prompt for the upload', async () => {
    const api = setup([
      { method: 'POST', path: '/api/replacement-schedules/validate', body: PREVIEW },
      { method: 'POST', path: '/api/replacement-schedules', status: 401, times: 1, body: { error: 'REAUTH_REQUIRED', message: 'Re-authentication required' } },
      { method: 'POST', path: '/api/replacement-schedules', status: 201, body: { created: 2, failed: 0, results: [] } },
    ]);
    await openAndPick(api);
    await readyToUpload();
    fireEvent.click(await screen.findByRole('button', { name: 'Upload 2 row(s)' }));
    expect(await screen.findByPlaceholderText('Enter your password')).toBeInTheDocument();
  });

  it('2026-12-01: Upload stays disabled until the reason has 3+ characters (trimmed); the form sends the reason before the file', async () => {
    const api = setup([
      { method: 'POST', path: '/api/replacement-schedules/validate', body: PREVIEW },
      { method: 'POST', path: '/api/replacement-schedules', status: 201, body: { created: 2, failed: 0, results: [{ row: 2, status: 'ok' }, { row: 3, status: 'ok' }] } },
    ]);
    await openAndPick(api);
    await screen.findByText('2 row(s) ready — no errors.');
    const upload = screen.getByRole('button', { name: 'Upload 2 row(s)' });
    expect(screen.getByTestId('replacement-upload-reason')).toHaveValue('');
    expect(screen.getByTestId('replacement-upload-reason')).toHaveAttribute('aria-required', 'true');
    expect(upload).toBeDisabled();
    giveUploadReason('  ab  ');
    expect(upload).toBeDisabled();
    fireEvent.click(upload);
    expect(api.calls('POST', '/api/replacement-schedules')).toHaveLength(0);
    giveUploadReason(`  ${UPLOAD_REASON}  `);
    expect(upload).toBeEnabled();
    fireEvent.click(upload);
    expect(await screen.findByText('2 entries created')).toBeInTheDocument();
    const posts = api.calls('POST', '/api/replacement-schedules');
    expect(posts).toHaveLength(1);
    expect(Array.from(posts[0].form!.keys())).toEqual(['reason', 'file']);
    expect(posts[0].form!.get('reason')).toBe(UPLOAD_REASON);
    expect(posts[0].form!.get('file')).toBeInstanceOf(File);
    // Closing and reopening starts without a reason.
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: /Upload Schedule/ }));
    fireEvent.change(screen.getByLabelText('Schedule file (.xlsx)'), { target: { files: [file()] } });
    expect(await screen.findByTestId('replacement-upload-reason')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Upload 2 row(s)' })).toBeDisabled();
  });
});

// 2026-12-01: a REJECTED entry can be re-submitted from the page (it existed only in the API).
describe('Replacement Schedule page — resubmit a rejected entry', () => {
  const UPLOADER = { role: 'PLANNER', username: 'pl', permissions: ['REPLACEMENT_SCHEDULE_VIEW', 'REPLACEMENT_SCHEDULE_UPLOAD'] };
  const RESUBMIT = '/api/replacement-schedules/entries/e4/resubmit';
  const resubmitDialog = () => screen.getByRole('dialog', { name: 'Resubmit Entry' });
  const saveBtn = () => within(resubmitDialog()).getByRole('button', { name: 'Save & resubmit' });
  const openFor = (text = 'Wrong quantity') => {
    fireEvent.click(within(rowOf(text)).getByRole('button', { name: 'Resubmit' }));
    return resubmitDialog();
  };

  it('is offered only on rejected rows, and only to a role holding REPLACEMENT_SCHEDULE_UPLOAD (the route gate)', async () => {
    const api = setup();
    const { unmount } = renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    expect(screen.getAllByRole('button', { name: 'Resubmit' })).toHaveLength(1);
    expect(within(rowOf('Wrong quantity')).getByRole('button', { name: 'Resubmit' })).toBeEnabled();
    unmount();
    for (const user of [MANAGER, QA, VIEWER]) {
      forgetSignedInUser(); // else the next render starts with the previous role's permissions
      const api2 = setup();
      const r = renderPage(<ReplacementSchedulePage />, { user, api: api2 });
      await screen.findByText('610x610');
      expect(screen.queryByRole('button', { name: 'Resubmit' })).toBeNull();
      r.unmount();
    }
    forgetSignedInUser();
    const api3 = setup();
    renderPage(<ReplacementSchedulePage />, { user: UPLOADER, api: api3 });
    await screen.findByText('610x610');
    expect(screen.getAllByRole('button', { name: 'Resubmit' })).toHaveLength(1);
  });

  it('opens pre-filled (yyyy-mm-dd, tolerance, UPLOADED qty, not the live currentQty) with the rejection shown; Cancel sends nothing', async () => {
    const api = setup([], {}, { data: [{ id: 's1', uploadedByName: 'uploader', createdAt: '2026-10-01T10:00:00Z', entries: [
      { id: 'e4', ahuName: 'AHU-2', ahuId: 'a2', filterMicron: '7', filterSize: '500x500', qty: 3, currentQty: 5, scheduleDate: '2026-11-04T00:00:00Z', toleranceDays: 2,
        approvalStatus: 'REJECTED', approvalRemarks: 'Wrong quantity', rejectionStage: 'APPROVAL', submittedByName: 'uploader' },
    ] }] });
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('500x500');
    const dlg = openFor();
    // The box shows the configured format (2026-12-01); the committed value stays yyyy-mm-dd.
    expect(within(dlg).getByLabelText(/Schedule date/)).toHaveAttribute('data-value', '2026-11-04');
    expect(within(dlg).getByLabelText(/Schedule date/)).toHaveValue('04/11/2026'); // the configured DD/MM/YYYY
    expect(within(dlg).getByLabelText(/Tolerance days/)).toHaveValue(2);
    expect(within(dlg).getByLabelText(/^Qty/)).toHaveValue(3);
    expect(within(dlg).getByLabelText(/Reason/)).toHaveValue('');
    expect(within(dlg).getByTestId('replacement-resubmit-rejection')).toHaveTextContent(/^Rejected at approval: Wrong quantity$/);
    // no unlabelled UI (D03-15): every control in the dialog has an accessible name
    for (const el of Array.from(dlg.querySelectorAll<HTMLElement>('button, input, select, textarea'))) expect(el).toHaveAccessibleName();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Resubmit Entry' })).toBeNull();
    expect(api.calls('POST', RESUBMIT)).toHaveLength(0);
  });

  it('Save & resubmit stays disabled until the reason has 3+ characters and the date, tolerance and qty are valid', async () => {
    const api = setup();
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    const dlg = openFor();
    const reason = within(dlg).getByLabelText(/Reason/);
    expect(saveBtn()).toBeDisabled(); // no reason yet
    fireEvent.change(reason, { target: { value: ' no ' } });
    expect(saveBtn()).toBeDisabled(); // 2 characters once trimmed
    fireEvent.change(reason, { target: { value: 'qty corrected' } });
    expect(saveBtn()).toBeEnabled();
    const date = within(dlg).getByLabelText(/Schedule date/);
    fireEvent.change(date, { target: { value: '' } });
    expect(saveBtn()).toBeDisabled();
    expect(within(dlg).getByText('Pick a schedule date.')).toBeInTheDocument();
    fireEvent.change(date, { target: { value: '2026-12-10' } });
    expect(saveBtn()).toBeEnabled();
    const qty = within(dlg).getByLabelText(/^Qty/);
    fireEvent.change(qty, { target: { value: '0' } });
    expect(saveBtn()).toBeDisabled();
    expect(within(dlg).getByText('Qty must be a whole number, 1 or more.')).toBeInTheDocument();
    fireEvent.change(qty, { target: { value: '4' } });
    const tol = within(dlg).getByLabelText(/Tolerance days/);
    fireEvent.change(tol, { target: { value: '366' } });
    expect(saveBtn()).toBeDisabled();
    expect(within(dlg).getByText('Tolerance must be a whole number from 0 to 365.')).toBeInTheDocument();
    fireEvent.change(tol, { target: { value: '0' } });
    expect(saveBtn()).toBeEnabled();
    expect(within(dlg).queryByTestId('replacement-resubmit-field-errors')).toBeNull();
    // a disabled click sends nothing
    fireEvent.change(reason, { target: { value: '' } });
    fireEvent.click(saveBtn());
    expect(api.calls('POST', RESUBMIT)).toHaveLength(0);
  });

  it('posts the corrected date / tolerance / qty and the trimmed reason; toast, list refetch, dialog closes', async () => {
    // The page refreshes through the global mutate('/api/replacement-schedules'), so this render uses SWR's default cache.
    await clearGlobalSwrCache();
    const api = setup([{ method: 'POST', path: RESUBMIT, body: { id: 'e4', approvalStatus: 'PENDING_REVIEW' } }]);
    const view = renderPage(<ReplacementSchedulePage />, { user: UPLOADER, api, globalCache: true });
    await screen.findByText('610x610');
    const dlg = openFor();
    fireEvent.change(within(dlg).getByLabelText(/Schedule date/), { target: { value: '2026-12-10' } });
    fireEvent.change(within(dlg).getByLabelText(/Tolerance days/), { target: { value: '4' } });
    fireEvent.change(within(dlg).getByLabelText(/^Qty/), { target: { value: '2' } });
    fireEvent.change(within(dlg).getByLabelText(/Reason/), { target: { value: '  quantity per drawing rev B  ' } });
    const listCalls = api.calls('GET', '/api/replacement-schedules').length;
    fireEvent.click(saveBtn());
    expect(await screen.findByText('Entry sent for review')).toBeInTheDocument();
    expect(screen.getByText('Re-submitted')).toBeInTheDocument();
    const calls = api.calls('POST', RESUBMIT);
    expect(calls).toHaveLength(1);
    expect(calls[0].json).toEqual({ scheduleDate: '2026-12-10', toleranceDays: 4, qty: 2, reason: 'quantity per drawing rev B' });
    expect(calls[0].headers['x-reauth-password']).toBeUndefined();
    expect(screen.queryByRole('dialog', { name: 'Resubmit Entry' })).toBeNull();
    await waitFor(() => expect(api.calls('GET', '/api/replacement-schedules').length).toBeGreaterThan(listCalls));
    view.unmount(); // before emptying the shared cache, so no mounted hook re-renders outside act
    await clearGlobalSwrCache();
  });

  it('is signed under its own row, "Resubmit Rejected Replacement Entry" - not the review row (2026-12-03, D5)', async () => {
    const api = setup([{ method: 'POST', path: RESUBMIT, body: { id: 'e4', approvalStatus: 'PENDING_REVIEW' } }], { reauthActions: ['RESUBMIT_REPLACEMENT_ENTRY'] });
    renderPage(<ReplacementSchedulePage />, { user: UPLOADER, api });
    await screen.findByText('610x610');
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    const dlg = openFor();
    fireEvent.change(within(dlg).getByLabelText(/Reason/), { target: { value: 'quantity per drawing rev B' } });
    fireEvent.click(saveBtn());
    expect(await screen.findByText(/Performing "Resubmit Rejected Replacement Entry" requires identity verification/)).toBeInTheDocument();
    await passReauth();
    expect(await screen.findByText('Entry sent for review')).toBeInTheDocument();
    expectSigned(api.calls('POST', RESUBMIT)[0]);
  });

  it('the review row alone no longer asks the uploader for a password on resubmit', async () => {
    const api = setup([{ method: 'POST', path: RESUBMIT, body: { id: 'e4', approvalStatus: 'PENDING_REVIEW' } }], { reauthActions: ['REVIEW_REPLACEMENT_SCHEDULE'] });
    renderPage(<ReplacementSchedulePage />, { user: UPLOADER, api });
    await screen.findByText('610x610');
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    const dlg = openFor();
    fireEvent.change(within(dlg).getByLabelText(/Reason/), { target: { value: 'quantity per drawing rev B' } });
    fireEvent.click(saveBtn());
    expect(await screen.findByText('Entry sent for review')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Enter your password')).toBeNull();
    expect(api.calls('POST', RESUBMIT)[0].headers['x-reauth-password']).toBeUndefined();
  });

  it('an unchanged row is posted as it was (yyyy-mm-dd, numbers); an APPROVED answer (Super Admin own work) says so', async () => {
    const api = setup([{ method: 'POST', path: RESUBMIT, body: { id: 'e4', approvalStatus: 'APPROVED' } }]);
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    const dlg = openFor();
    fireEvent.change(within(dlg).getByLabelText(/Reason/), { target: { value: 'reviewed again' } });
    fireEvent.click(saveBtn());
    expect(await screen.findByText('Entry approved')).toBeInTheDocument();
    expect(api.calls('POST', RESUBMIT)[0].json).toEqual({ scheduleDate: '2026-11-04', toleranceDays: 2, qty: 3, reason: 'reviewed again' });
  });

  it('a refusal is shown, the dialog stays open with what was typed, and the retry goes through', async () => {
    const api = setup([
      { method: 'POST', path: RESUBMIT, status: 400, times: 1, body: { error: 'INVALID_STATUS', message: 'Only rejected entries can be re-submitted' } },
      { method: 'POST', path: RESUBMIT, body: { id: 'e4', approvalStatus: 'PENDING_REVIEW' } },
    ]);
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    const dlg = openFor();
    fireEvent.change(within(dlg).getByLabelText(/Tolerance days/), { target: { value: '7' } });
    fireEvent.change(within(dlg).getByLabelText(/Reason/), { target: { value: 'window widened' } });
    fireEvent.click(saveBtn());
    expect(await screen.findByText('Only rejected entries can be re-submitted')).toBeInTheDocument();
    expect(screen.getByText('Error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(saveBtn()).toBeEnabled());
    expect(within(resubmitDialog()).getByLabelText(/Reason/)).toHaveValue('window widened');
    expect(within(resubmitDialog()).getByLabelText(/Tolerance days/)).toHaveValue(7);
    fireEvent.click(saveBtn());
    expect(await screen.findByText('Entry sent for review')).toBeInTheDocument();
    const calls = api.calls('POST', RESUBMIT);
    expect(calls).toHaveLength(2);
    expect(calls[1].json).toEqual({ scheduleDate: '2026-11-04', toleranceDays: 7, qty: 3, reason: 'window widened' });
  });

  it('gated (RESUBMIT_REPLACEMENT_ENTRY, the action the route enforces since 2026-12-03): a cancelled prompt sends nothing; the retry is signed', async () => {
    const api = setup([{ method: 'POST', path: RESUBMIT, body: { id: 'e4', approvalStatus: 'PENDING_REVIEW' } }], { reauthActions: ['RESUBMIT_REPLACEMENT_ENTRY'] });
    renderPage(<ReplacementSchedulePage />, { user: UPLOADER, api });
    await screen.findByText('610x610');
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    const dlg = openFor();
    fireEvent.change(within(dlg).getByLabelText(/Reason/), { target: { value: 'date moved' } });
    fireEvent.click(saveBtn());
    const pw = await screen.findByPlaceholderText('Enter your password');
    expect(saveBtn()).toBeDisabled();
    fireEvent.click(within(pw.closest('.max-w-lg') as HTMLElement).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(saveBtn()).toBeEnabled());
    expect(screen.queryByText(/Cancelled/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'OK' })).toBeNull();
    expect(api.calls('POST', RESUBMIT)).toHaveLength(0);
    fireEvent.click(saveBtn());
    await passReauth();
    expect(await screen.findByText('Entry sent for review')).toBeInTheDocument();
    const calls = api.calls('POST', RESUBMIT);
    expect(calls).toHaveLength(1);
    expectSigned(calls[0]);
    expect(calls[0].json).toMatchObject({ scheduleDate: '2026-11-04', toleranceDays: 2, qty: 3, reason: 'date moved' });
  });
});

// ─── Editing approved records (2026-12-07, DECISIONS #58) ───
describe('Replacement Schedule page — edit an approved row (#58)', () => {
  const UPLOADER = { role: 'SUPERVISOR', username: 'sup1', permissions: ['REPLACEMENT_SCHEDULE_VIEW', 'REPLACEMENT_SCHEDULE_UPLOAD'] };
  const EDIT = '/api/replacement-schedules/entries/a1/edit';
  const ROWS = { data: [{ id: 's1', uploadedByName: 'uploader', createdAt: '2026-10-01T10:00:00Z', entries: [
    { id: 'a1', ahuName: 'AHU-1', ahuId: 'x1', filterMicron: '10', filterSize: '610x610', qty: 4, currentQty: 4, scheduleDate: '2026-11-04T00:00:00Z', toleranceDays: 2,
      computedStatus: 'PENDING', approvalStatus: 'APPROVED', submittedByName: 'uploader', approvedByName: 'qa1', qtyReplaced: 0, executions: [] },
    { id: 'a2', ahuName: 'AHU-2', ahuId: 'x2', filterMicron: '5', filterSize: '305x610', qty: 2, currentQty: 2, scheduleDate: '2026-11-05T00:00:00Z', toleranceDays: 2,
      computedStatus: 'IN_PROGRESS', approvalStatus: 'APPROVED', submittedByName: 'uploader', approvedByName: 'qa1', qtyReplaced: 1,
      executions: [{ oldFilterName: 'FLT-OLD', performedByName: 'opr1', performedAt: '2026-11-05T06:00:00Z', remarks: 'bent frame' }] },
    { id: 'a3', ahuName: 'AHU-3', ahuId: 'x3', filterMicron: '3', filterSize: '592x592', qty: 1, currentQty: 1, scheduleDate: '2026-11-06T00:00:00Z', toleranceDays: 1,
      computedStatus: 'PENDING', approvalStatus: 'PENDING_REVIEW', submittedByName: '100501', editedAfterApproval: true, qtyReplaced: 0, executions: [] },
  ] }] };
  const editDialog = () => screen.getByRole('dialog', { name: 'Edit Approved Entry' });

  it('offered only on an approved row with nothing replaced, to the upload role; never under NOT_EDITABLE', async () => {
    const api = setup([], {}, ROWS);
    const r = renderPage(<ReplacementSchedulePage />, { user: UPLOADER, api });
    await screen.findByText('610x610');
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1);
    expect(within(rowOf('610x610')).getByRole('button', { name: 'Edit' })).toBeEnabled();
    r.unmount();
    for (const [user, base] of [[QA, {}], [UPLOADER, { approvedRecordEdit: 'NOT_EDITABLE' as const }]] as const) {
      forgetSignedInUser();
      const api2 = setup([], base, ROWS);
      const v = renderPage(<ReplacementSchedulePage />, { user, api: api2 });
      await screen.findByText('610x610');
      await waitFor(() => expect(api2.calls('GET', '/api/config/approved-record-edit/current').length).toBeGreaterThan(0));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull());
      v.unmount();
    }
  });

  it('a row edited after approval and waiting again says who changed it', async () => {
    renderPage(<ReplacementSchedulePage />, { user: UPLOADER, api: setup([], {}, ROWS) });
    await screen.findByText('592x592');
    const notes = screen.getAllByTestId('edited-after-approval');
    expect(notes).toHaveLength(1);
    expect(within(rowOf('592x592')).getByTestId('edited-after-approval')).toHaveTextContent('Approved record details changed by 100501');
  });

  it('"Already approved" first; Cancel sends nothing; Continue opens the dialog pre-filled and PUTs /edit signed as its own row', async () => {
    const api = setup([{ method: 'PUT', path: EDIT, body: { id: 'a1', approvalStatus: 'PENDING_REVIEW' } }], { reauthActions: ['EDIT_REPLACEMENT_ENTRY'] }, ROWS);
    renderPage(<ReplacementSchedulePage />, { user: UPLOADER, api });
    await screen.findByText('610x610');
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(within(rowOf('610x610')).getByRole('button', { name: 'Edit' }));
    const confirm = (await screen.findByTestId('approved-record-edit-confirm')).closest('[role="dialog"]') as HTMLElement;
    expect(confirm).toHaveTextContent('This replacement schedule row is already approved.');
    expect(confirm).toHaveTextContent("Until then it is not on the tablet's Replacement Tasks and no replacement counts for it.");
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('approved-record-edit-confirm')).toBeNull());
    expect(screen.queryByRole('dialog', { name: 'Edit Approved Entry' })).toBeNull();

    fireEvent.click(within(rowOf('610x610')).getByRole('button', { name: 'Edit' }));
    await continueApprovedEdit();
    const dlg = editDialog();
    expect(within(dlg).getByLabelText(/Schedule date/)).toHaveAttribute('data-value', '2026-11-04');
    expect(within(dlg).getByLabelText(/^Qty/)).toHaveValue(4);
    const save = within(dlg).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled(); // no reason yet
    fireEvent.change(within(dlg).getByLabelText(/^Qty/), { target: { value: '5' } });
    fireEvent.change(within(dlg).getByLabelText(/Reason/), { target: { value: '  one more filter fitted  ' } });
    fireEvent.click(save);
    expect(await screen.findByText(/Performing "Edit Approved Replacement Entry" requires identity verification/)).toBeInTheDocument();
    await passReauth();
    expect(await screen.findByText('The row was sent for review. It is not in force until it is approved again.')).toBeInTheDocument();
    const calls = api.calls('PUT', EDIT);
    expect(calls).toHaveLength(1);
    expect(calls[0].json).toMatchObject({ scheduleDate: '2026-11-04', toleranceDays: 2, qty: 5, reason: 'one more filter fitted' });
    expectSigned(calls[0]);
    expect(api.calls('POST', /\/resubmit$/)).toHaveLength(0);
  });

  it('a Super Admin edits with no confirmation; an answer that stays APPROVED says the row was updated', async () => {
    const api = setup([{ method: 'PUT', path: EDIT, body: { id: 'a1', approvalStatus: 'APPROVED' } }], {}, ROWS);
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await screen.findByText('610x610');
    fireEvent.click(within(rowOf('610x610')).getByRole('button', { name: 'Edit' }));
    expect(screen.queryByTestId('approved-record-edit-confirm')).toBeNull();
    const dlg = editDialog();
    fireEvent.change(within(dlg).getByLabelText(/Reason/), { target: { value: 'date moved' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The row was updated.')).toBeInTheDocument();
    expect(api.calls('PUT', EDIT)).toHaveLength(1);
  });

  it('a refusal (work done meanwhile) is shown and the dialog stays for the operator', async () => {
    const api = setup([{ method: 'PUT', path: EDIT, status: 409, body: { error: 'APPROVED_RECORD_WORK_DONE', message: 'This record cannot be edited: work has already been done on it (1 filter replaced).' } }], { approvedRecordEdit: 'DIRECT' }, ROWS);
    renderPage(<ReplacementSchedulePage />, { user: UPLOADER, api });
    await screen.findByText('610x610');
    await waitFor(() => expect(api.calls('GET', '/api/config/approved-record-edit/current').length).toBeGreaterThan(0));
    await settle();
    fireEvent.click(within(rowOf('610x610')).getByRole('button', { name: 'Edit' }));
    expect(screen.queryByTestId('approved-record-edit-confirm')).toBeNull(); // DIRECT: no confirmation
    const dlg = editDialog();
    fireEvent.change(within(dlg).getByLabelText(/Reason/), { target: { value: 'date moved' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/work has already been done on it \(1 filter replaced\)/)).toBeInTheDocument();
    expect(editDialog()).toBeInTheDocument();
  });
});
