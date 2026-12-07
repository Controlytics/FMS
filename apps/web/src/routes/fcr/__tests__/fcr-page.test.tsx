/**
 * FCR page (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md), on the real SWR
 * config, useCan (PERMISSION_TREE), useReauth + ReauthDialog, with the API
 * mocked at fetch to the plan's contract (incl. the GET /api/fcr/scope addition).
 *
 * Since 2026-12-05 a request is OPEN at once (stored APPROVED): the Requests
 * list shows Open / Done / Rejected, each open item has Clean, Reject works
 * until the cleaning starts, and a request still waiting from before that day
 * (PENDING) is opened with "Open for cleaning".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { mockApi, renderPage, clearGlobalSwrCache, type MockRequest, type MockRoute, type TestUser } from '@/test-utils/page-harness';
import { usePageTestLifecycle, baseRoutes, SA, role, passReauth, expectSigned, reauthOnce, type BaseRouteOpts } from '@/routes/filter-management/__tests__/fm-test-kit';

const pdf = { addTable: vi.fn(), save: vi.fn(), getSnapshot: vi.fn() };
vi.mock('@/lib/pdf-report', () => ({ createReport: vi.fn(async () => pdf) }));
vi.mock('@/lib/excel-export', () => ({ exportToExcel: vi.fn() }));
import { createReport } from '@/lib/pdf-report';
import { exportToExcel } from '@/lib/excel-export';
import {
  FcrPage, buildFcrItems, fcrItemLabel, fcrProgressText, fcrRequestReportRows, fcrStatusLabel, fcrCleaningLabel, fcrTaskOf, fcrItemCleanable,
  FCR_REQUEST_REPORT_COLS, type FcrRequest,
} from '../index';

usePageTestLifecycle();
beforeEach(() => { vi.mocked(createReport).mockClear(); vi.mocked(exportToExcel).mockReset(); pdf.addTable.mockClear(); pdf.save.mockClear(); });

const SCOPE = {
  ahus: [
    { id: 'a1', name: 'AHU-01', blockId: 'b1', blockName: 'Block A', areaId: 'r1', areaName: 'Area 1', runningState: 'OFF' },
    { id: 'a2', name: 'AHU-02', blockId: 'b1', blockName: 'Block A', areaId: 'r1', areaName: 'Area 1', runningState: 'ON' },
    { id: 'a3', name: 'AHU-03', blockId: 'b2', blockName: 'Block B', areaId: 'r2', areaName: 'Area 2', runningState: 'OFF' },
    { id: 'a4', name: 'AHU-04', blockId: 'b3', blockName: 'Block C', areaId: null, areaName: null, runningState: 'OFF', openFcr: true },
    { id: 'a5', name: 'AHU-05', blockId: 'b3', blockName: 'Block C', areaId: null, areaName: null, runningState: 'OFF', openFcr: false },
  ],
  filters: [
    { id: 'f1', name: 'F-101', ahuId: 'a1', openFcr: false },
    { id: 'f2', name: 'F-102', ahuId: 'a1', openFcr: false },
    { id: 'f3', name: 'F-201', ahuId: 'a2', openFcr: true },
    { id: 'f4', name: 'F-202', ahuId: 'a2', openFcr: false },
    { id: 'f5', name: 'F-301', ahuId: 'a3', openFcr: false },
    { id: 'f6', name: 'F-401', ahuId: 'a4', openFcr: true },
  ],
};
/** An OPEN request (stored APPROVED), as the server answers since 2026-12-05: no decision, opened at the request time. */
const RQ = (o: Partial<FcrRequest>): FcrRequest => ({
  id: 'r1', requestNumber: 'FCR-000001', status: 'APPROVED', requestedBy: 'u-other', requestedByName: 'op1',
  requestRemarks: 'visible dust', requestedAt: '2026-12-01T03:00:00.000Z', openedAt: '2026-12-01T03:00:00.000Z', cleaningStarted: false,
  progress: { done: 0, total: 2 },
  items: [
    { id: 'i1', type: 'AHU', itemType: 'AHU', ahuId: 'a1', ahuName: 'AHU-01', blockId: 'b1', blockName: 'Block A', areaId: 'r1', areaName: 'Area 1',
      filterId: null, filterName: null, coveredFilterIds: ['f1', 'f2'], progress: { done: 0, total: 2 } },
    { id: 'i2', type: 'FILTER', itemType: 'FILTER', filterId: 'f4', filterName: 'F-202', ahuId: 'a2', ahuName: 'AHU-02', blockId: 'b1', blockName: 'Block A',
      coveredFilterIds: ['f4'], progress: { done: 0, total: 1 } },
  ],
  ...o,
});
const OPEN = [
  RQ({}),
  RQ({ id: 'r2', requestNumber: 'FCR-000002', requestRemarks: 'after leak', progress: { done: 0, total: 1 },
    items: [{ id: 'i3', type: 'FILTER', filterId: 'f5', filterName: 'F-301', ahuId: 'a3', ahuName: 'AHU-03', coveredFilterIds: ['f5'], progress: { done: 0, total: 1 } }] }),
  RQ({ id: 'r3', requestNumber: 'FCR-000003', requestedBy: 'u-test', requestedByName: 'tester', requestRemarks: 'mine' }),
];
/** Open, its cleaning started (one item running, one done); acknowledged before 2026-12-05 (decided*). */
const STARTED = [RQ({ id: 'r4', requestNumber: 'FCR-000004', requestRemarks: 'after shutdown', cleaningStarted: true, progress: { done: 1, total: 2 },
  decidedByName: 'qa1', decidedAt: '2026-12-01T05:00:00.000Z', decisionRemarks: 'go ahead',
  items: [
    { id: 'i4', type: 'AHU', ahuId: 'a1', ahuName: 'AHU-01', coveredFilterIds: ['f1', 'f2', 'f9'], progress: { done: 2, total: 3 }, cleaningRunning: true },
    { id: 'i5', type: 'FILTER', filterId: 'f5', filterName: 'F-301', ahuId: 'a3', ahuName: 'AHU-03', coveredFilterIds: ['f5'], progress: { done: 1, total: 1 }, completedAt: '2026-12-01T09:00:00.000Z' },
  ] })];
/** Raised before 2026-12-05 and still waiting for the acknowledgement it was raised under. */
const WAITING = [RQ({ id: 'r5', requestNumber: 'FCR-000005', status: 'PENDING', openedAt: null, requestRemarks: 'raised last week', progress: { done: 0, total: 1 },
  items: [{ id: 'i6', type: 'FILTER', filterId: 'f2', filterName: 'F-102', ahuId: 'a1', ahuName: 'AHU-01', coveredFilterIds: [], progress: { done: 0, total: 0 } }] })];

function setup(o: { cfg?: { requestRoles?: string[]; approveRoles?: string[] }; base?: BaseRouteOpts; extra?: MockRoute[] } = {}) {
  return mockApi([
    ...(o.extra ?? []),
    { path: '/api/config/fcr-approval/current', body: o.cfg ?? { requestRoles: ['OPERATOR'], approveRoles: ['QA'] } },
    { path: '/api/fcr/scope', body: SCOPE },
    { path: '/api/fcr/requests', body: (req: MockRequest) => {
      const s = req.query.get('status');
      const items = s === 'APPROVED' ? [...OPEN, ...STARTED] : s === 'PENDING' ? WAITING : s ? [] : [...OPEN, ...STARTED, ...WAITING];
      return { items, total: items.length };
    } },
    { method: 'POST', path: '/api/fcr/requests', status: 201, body: { id: 'rx', requestNumber: 'FCR-000009', status: 'APPROVED' } },
    { method: 'POST', path: '/api/fcr/requests/decide', body: { processed: 2, skipped: [] } },
    ...baseRoutes(o.base),
  ]);
}
const render = (user: TestUser, api = setup()) => renderPage(<FcrPage />, { user, api });
const REQUESTER = role('OPERATOR', ['FCR_VIEW', 'FCR_REQUEST']);
const APPROVER = role('QA', ['FCR_VIEW', 'FCR_APPROVE']);
/** A receiving role that also cleans filters (FILTER_OPERATE): Clean shows on open items. */
const RECEIVER_OPERATOR = role('QA', ['FCR_VIEW', 'FCR_APPROVE', 'FILTER_OPERATE']);
const typeRemarks = (text: string) => fireEvent.change(screen.getByTestId('workflow-remarks'), { target: { value: text } });
const openRequests = () => fireEvent.click(screen.getByRole('tab', { name: 'Requests' }));
const cell = (name: string) => screen.getByText(name, { selector: 'td span' });
const findCell = (name: string) => screen.findByText(name, { selector: 'td span' });
const showFilters = () => fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
const rowOf = async (remarks: string) => (await screen.findByText(remarks)).closest('tr')!;
/** Where the router is: Clean navigates (web). */
function Where() {
  const loc = useLocation();
  return <output data-testid="where">{loc.pathname + loc.search}</output>;
}

describe('FCR page — Request cleaning', () => {
  it('AHUs with their location and filter count; the dropdowns cascade Block -> Area -> AHU -> Filter', async () => {
    render(REQUESTER);
    const r1 = (await findCell('AHU-01')).closest('tr')!;
    expect(within(r1).getByText('Block A / Area 1')).toBeInTheDocument();
    expect(within(r1).getByText('2')).toBeInTheDocument();
    expect(within(cell('AHU-02').closest('tr')!).getByText('AHU ON')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Block'), { target: { value: 'b2' } });
    expect(screen.queryByText('AHU-01', { selector: 'td span' })).not.toBeInTheDocument();
    const filterOptions = () => within(screen.getByLabelText('Filter')).getAllByRole('option').map((o) => o.textContent);
    expect(filterOptions()).toEqual(['All filters', 'F-301']);

    fireEvent.change(screen.getByLabelText('Block'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('AHU'), { target: { value: 'a1' } });
    expect(filterOptions()).toEqual(['All filters', 'F-101', 'F-102']);
    // Picking a filter switches the list to filters.
    fireEvent.change(screen.getByLabelText('Filter'), { target: { value: 'f2' } });
    expect(await findCell('F-102')).toBeInTheDocument();
    expect(screen.queryByText('F-101', { selector: 'td span' })).not.toBeInTheDocument();
  });

  it('a filter of a selected AHU is covered by it; a filter with an open FCR is tagged and not selectable', async () => {
    render(REQUESTER);
    fireEvent.click(await screen.findByLabelText('Select AHU-01'));
    showFilters();
    const f101 = (await findCell('F-101')).closest('tr')!;
    expect(within(f101).getByText('Covered by its AHU')).toBeInTheDocument();
    expect(within(f101).getByRole('checkbox')).toBeDisabled();
    const f201 = cell('F-201').closest('tr')!;
    expect(within(f201).getByText('Requested')).toBeInTheDocument();
    expect(within(f201).getByRole('checkbox')).toBeDisabled();
    // Select-all takes only the selectable filters.
    fireEvent.click(screen.getByLabelText('Select all filters shown'));
    expect(screen.getByText('1 AHU, 2 filters selected')).toBeInTheDocument();
  });

  it('an AHU with its own open request, or with no filters, is tagged and not selectable', async () => {
    render(REQUESTER);
    await findCell('AHU-01');
    fireEvent.change(screen.getByLabelText('Block'), { target: { value: 'b3' } });
    const a4 = cell('AHU-04').closest('tr')!;
    expect(within(a4).getByText('Requested')).toBeInTheDocument();
    expect(within(a4).getByRole('checkbox')).toBeDisabled();
    const a5 = cell('AHU-05').closest('tr')!;
    expect(within(a5).getByText('No filters')).toBeInTheDocument();
    expect(within(a5).getByRole('checkbox')).toBeDisabled();
    // Select-all skips both; nothing selectable here.
    expect(screen.getByLabelText('Select all AHUs shown')).not.toBeChecked();
  });

  it('FCR_ALREADY_OPEN: the server message (which names them) is shown as is', async () => {
    const api = setup({ extra: [{ method: 'POST', path: '/api/fcr/requests', status: 409,
      body: { error: 'FCR_ALREADY_OPEN', message: 'Already requested and not yet cleaned: F-301 (FCR-000002).',
        details: { open: [{ type: 'FILTER', filterId: 'f5', ahuId: null, name: 'F-301', requestNumber: 'FCR-000002' }] } } }] });
    render(REQUESTER, api);
    fireEvent.click(await screen.findByLabelText('Select AHU-03'));
    fireEvent.click(screen.getByRole('button', { name: 'Request cleaning' }));
    typeRemarks('Visible dust');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Request cleaning' }));
    // The message already names F-301, so details.open adds nothing (no "(F-301)" twice).
    expect(await screen.findByText('Already requested and not yet cleaned: F-301 (FCR-000002).')).toBeInTheDocument();
  });

  it('Request cleaning: AHUs + filters in one call, remarks mandatory, signed with REQUEST_FCR', async () => {
    const api = setup({ base: { reauthActions: ['REQUEST_FCR'] } });
    render(REQUESTER, api);
    fireEvent.click(await screen.findByLabelText('Select AHU-01'));
    showFilters();
    fireEvent.click(await screen.findByLabelText('Select F-202'));
    fireEvent.click(screen.getByRole('button', { name: 'Request cleaning' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(within(dialog).getByRole('list', { name: 'Items to request' })).getAllByRole('listitem').map((li) => li.textContent))
      .toEqual(['AHU-01: whole AHU (2 filters)', 'F-202 (AHU-02)']);
    const confirm = within(dialog).getByRole('button', { name: 'Request cleaning' });
    expect(confirm).toBeDisabled();
    typeRemarks('Visible dust on grilles');
    fireEvent.click(confirm);
    await passReauth();

    await waitFor(() => expect(api.calls('POST', '/api/fcr/requests')).toHaveLength(1));
    const req = api.calls('POST', '/api/fcr/requests')[0];
    expect(req.json).toMatchObject({ items: [{ type: 'AHU', ahuId: 'a1' }, { type: 'FILTER', filterId: 'f4' }], remarks: 'Visible dust on grilles' });
    expectSigned(req);
    expect(await screen.findByText('FCR-000009 sent')).toBeInTheDocument();
    expect(api.unmatched).toEqual([]);
  });

  it('a filter picked before its AHU is left out of the request and named in the dialog', async () => {
    const api = setup();
    render(REQUESTER, api);
    await findCell('AHU-01');
    showFilters();
    fireEvent.click(await screen.findByLabelText('Select F-101'));
    fireEvent.click(screen.getByRole('button', { name: 'AHUs' }));
    fireEvent.click(screen.getByLabelText('Select AHU-01'));
    fireEvent.click(screen.getByRole('button', { name: 'Request cleaning' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Left out: F-101 (covered by its AHU).')).toBeInTheDocument();
    typeRemarks('Whole AHU instead');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Request cleaning' }));
    await waitFor(() => expect(api.calls('POST', '/api/fcr/requests')).toHaveLength(1));
    expect(api.calls('POST', '/api/fcr/requests')[0].json.items).toEqual([{ type: 'AHU', ahuId: 'a1' }]);
  });

  it('Request cleaning needs the permission AND a configured request role', async () => {
    const api = setup({ cfg: { requestRoles: ['MANAGER'], approveRoles: [] } });
    render(REQUESTER, api);
    await findCell('AHU-01');
    await waitFor(() => expect(api.calls('GET', '/api/config/fcr-approval/current').length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Request cleaning' })).not.toBeInTheDocument());
    expect(screen.queryByLabelText('Select AHU-01')).not.toBeInTheDocument();
  });

  it('Super Admin may always request', async () => {
    render(SA, setup({ cfg: { requestRoles: [], approveRoles: [] } }));
    expect(await screen.findByRole('button', { name: 'Request cleaning' })).toBeDisabled();
  });
});

describe('FCR page — Requests', () => {
  it('opens on ALL requests: an open request shows Open + Reject; a started one "Cleaning started" (no Reject); a waiting one "Open for cleaning"', async () => {
    const api = setup();
    render({ ...APPROVER, id: 'u-test' }, api);
    openRequests();
    expect(await screen.findByText('visible dust')).toBeInTheDocument();
    expect(api.calls('GET', '/api/fcr/requests').every((c) => !c.query.get('status'))).toBe(true);

    const r1 = await rowOf('visible dust');
    expect(within(r1).getByText('AHU-01 (whole AHU)')).toBeInTheDocument();
    expect(within(r1).getByText('F-202 (AHU-02)')).toBeInTheDocument();
    expect(within(r1).getByTestId('fcr-status')).toHaveTextContent('Open');
    expect(within(r1).getByTestId('fcr-cleaning')).toHaveTextContent('Not done');
    expect(within(r1).getByRole('progressbar', { name: '0 / 3 filters cleaned' })).toBeInTheDocument();
    expect(within(r1).getByTestId('fcr-decision')).toHaveTextContent('-');
    expect(within(r1).getByRole('button', { name: 'Reject' })).toBeInTheDocument();
    expect(within(r1).queryByRole('button', { name: 'Open for cleaning' })).not.toBeInTheDocument();
    // This reader does not clean filters (no FILTER_OPERATE): no Clean.
    expect(within(r1).queryByRole('button', { name: /^Clean / })).not.toBeInTheDocument();

    const own = await rowOf('mine');
    expect(within(own).getByRole('button', { name: 'Reject' })).toBeInTheDocument();
    expect(within(own).getByText('Your request')).toBeInTheDocument();

    const r4 = await rowOf('after shutdown');
    expect(within(r4).getByTestId('fcr-status')).toHaveTextContent('Open');
    expect(within(r4).getByText('Cleaning started')).toBeInTheDocument();
    expect(within(r4).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
    expect(within(r4).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(r4).getByText('cleaning in progress')).toBeInTheDocument();
    expect(within(r4).getByRole('progressbar', { name: '3 / 4 filters cleaned' })).toBeInTheDocument();
    expect(within(r4).getByText('1 of 2 items done')).toBeInTheDocument();
    expect(within(r4).getByText('2 / 3')).toBeInTheDocument(); // the AHU item, still open
    expect(within(r4).getByText('done')).toBeInTheDocument(); // the filter item
    // Acknowledged before 2026-12-05: the decision column says so.
    expect(within(r4).getByTestId('fcr-decision')).toHaveTextContent('Acknowledged by qa1');

    const r5 = await rowOf('raised last week');
    expect(within(r5).getByTestId('fcr-status')).toHaveTextContent('Waiting (raised before 5 Dec 2026)');
    expect(within(r5).getByTestId('fcr-cleaning')).toHaveTextContent('Not started (waiting)');
    expect(within(r5).queryByRole('progressbar')).not.toBeInTheDocument();
    expect(within(r5).getByRole('button', { name: 'Open for cleaning' })).toBeInTheDocument();
    expect(within(r5).getByRole('button', { name: 'Reject' })).toBeInTheDocument();

    // The status filter: Open = the stored APPROVED.
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(api.calls('GET', '/api/fcr/requests').some((c) => c.query.get('status') === 'APPROVED')).toBe(true));
    await waitFor(() => expect(screen.queryByText('raised last week')).not.toBeInTheDocument());
    expect(screen.getByText('after shutdown')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cleaning done' }));
    await waitFor(() => expect(api.calls('GET', '/api/fcr/requests').some((c) => c.query.get('status') === 'COMPLETED')).toBe(true));
    expect(await screen.findByText('No requests match this selection.')).toBeInTheDocument();
  });

  it('Clean (a reader who cleans filters): each open item opens Filter Operations on its AHU / filter with the reason FCR; none on a done item or a waiting request', async () => {
    renderPage(<><FcrPage /><Where /></>, { user: RECEIVER_OPERATOR, api: setup() });
    openRequests();
    const r1 = await rowOf('visible dust');
    fireEvent.click(within(r1).getByRole('button', { name: 'Clean AHU-01 (whole AHU)' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/filters?ahuId=a1&reason=FCR'));
    fireEvent.click(within(await rowOf('visible dust')).getByRole('button', { name: 'Clean F-202 (AHU-02)' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/filters?ahuId=a2&filterId=f4&reason=FCR'));

    const r4 = await rowOf('after shutdown');
    // The AHU item still has a filter to clean (another is running); the filter item is done.
    expect(within(r4).getByRole('button', { name: 'Clean AHU-01 (whole AHU)' })).toBeInTheDocument();
    expect(within(r4).queryByRole('button', { name: 'Clean F-301 (AHU-03)' })).not.toBeInTheDocument();
    expect(within(await rowOf('raised last week')).queryByRole('button', { name: /^Clean / })).not.toBeInTheDocument();
  });

  it('Clean on the tablet (onCleanItem): the item handed over as a My Tasks task, no navigation', async () => {
    const onCleanItem = vi.fn();
    renderPage(<><FcrPage onCleanItem={onCleanItem} /><Where /></>, { user: RECEIVER_OPERATOR, api: setup() });
    openRequests();
    fireEvent.click(within(await rowOf('visible dust')).getByRole('button', { name: 'Clean AHU-01 (whole AHU)' }));
    expect(onCleanItem).toHaveBeenCalledTimes(1);
    expect(onCleanItem.mock.calls[0][0]).toMatchObject({
      id: 'i1', itemType: 'AHU', ahuId: 'a1', ahuName: 'AHU-01', areaId: 'r1', blockId: 'b1', filterId: null,
      requestId: 'r1', requestNumber: 'FCR-000001', requestedAt: '2026-12-01T03:00:00.000Z', status: 'open', progress: { done: 0, total: 2 },
    });
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/);
  });

  it('bulk reject: every request still rejectable (not the started one), the rejection reason, signed on the retry', async () => {
    const api = setup({ extra: [reauthOnce('POST', '/api/fcr/requests/decide')] });
    render(APPROVER, api);
    openRequests();
    await screen.findByText('after leak');
    fireEvent.click(screen.getByLabelText('Select all requests you can reject'));
    fireEvent.click(screen.getByRole('button', { name: 'Reject (4)' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Reject 4 requests')).toBeInTheDocument();
    expect(within(within(dialog).getByRole('list', { name: 'Requests to reject' })).getAllByRole('listitem')).toHaveLength(4);
    typeRemarks('Cleaned last week');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await passReauth();
    await waitFor(() => expect(api.calls('POST', '/api/fcr/requests/decide')).toHaveLength(2));
    const signed = api.calls('POST', '/api/fcr/requests/decide')[1];
    expect(signed.json).toMatchObject({ requestIds: ['r1', 'r2', 'r3', 'r5'], action: 'REJECT', remarks: 'Cleaned last week' });
    expectSigned(signed);
    expect(await screen.findByText('2 requests rejected. Their cleaning is no longer in My Tasks.')).toBeInTheDocument();
  });

  it('a request waiting from before 2026-12-05: "Open for cleaning" sends ACKNOWLEDGE, signed with APPROVE_FCR', async () => {
    const api = setup({
      base: { reauthActions: ['APPROVE_FCR'] },
      extra: [{ method: 'POST', path: '/api/fcr/requests/decide', body: { processed: 1, skipped: [] } }],
    });
    render(APPROVER, api);
    openRequests();
    fireEvent.click(within(await rowOf('raised last week')).getByRole('button', { name: 'Open for cleaning' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Open 1 request for cleaning')).toBeInTheDocument();
    expect(within(dialog).getByText(/Raised before 5 Dec 2026/)).toBeInTheDocument();
    typeRemarks('Clean it this shift');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open for cleaning' }));
    await passReauth();
    await waitFor(() => expect(api.calls('POST', '/api/fcr/requests/decide')).toHaveLength(1));
    const req = api.calls('POST', '/api/fcr/requests/decide')[0];
    expect(req.json).toMatchObject({ requestIds: ['r5'], action: 'ACKNOWLEDGE', remarks: 'Clean it this shift' });
    expectSigned(req);
    expect(await screen.findByText('1 request opened. The cleaning is now in My Tasks.')).toBeInTheDocument();
  });

  it('a refused rejection (its cleaning started meanwhile) shows the server message and reads the list again', async () => {
    const message = 'FCR-000001 cannot be rejected: a cleaning for it is in progress.';
    const api = setup({ extra: [{ method: 'POST', path: '/api/fcr/requests/decide', status: 409, body: { error: 'FCR_CLEANING_STARTED', message } }] });
    // The page refreshes through the global SWR cache (refreshAll).
    await clearGlobalSwrCache();
    renderPage(<FcrPage />, { user: { ...APPROVER }, api, globalCache: true });
    openRequests();
    fireEvent.click(within(await rowOf('visible dust')).getByRole('button', { name: 'Reject' }));
    typeRemarks('Not needed today');
    const reads = api.calls('GET', '/api/fcr/requests').length;
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/fcr/requests').length).toBeGreaterThan(reads));
    cleanup();
    await clearGlobalSwrCache();
  });

  it('export: logged as "FCR Requests" before the file; every item named in full; Status Open / Waiting', async () => {
    const api = setup({ extra: [{ method: 'POST', path: '/api/audit/report-export-log', status: 201, body: { ok: true } }] });
    vi.mocked(exportToExcel).mockImplementation(async () => {
      expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(1);
    });
    render(SA, api);
    openRequests();
    await screen.findByText('raised last week');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledTimes(1));
    expect(api.calls('POST', '/api/audit/report-export-log')[0].json).toMatchObject({ reportType: 'FCR Requests', format: 'Excel', recordCount: 5, filters: { Status: 'All' } });
    const arg = vi.mocked(exportToExcel).mock.calls[0][0];
    expect(arg.head).toEqual(['S.No', 'FCR No.', 'AHUs / Filters', 'Cleaning', 'Status', 'Requested By', 'Requested On', 'Request Remarks',
      'Decided By', 'Decided On', 'Decision Remarks']);
    expect(arg.rows[0].slice(1, 5)).toEqual(['FCR-000001', 'AHU-01 (whole AHU); F-202 (AHU-02)', 'Not done, 0 / 3 filters, 0 / 2 items', 'Open']);
    expect(arg.rows[0][8]).toBe('-');
    expect(arg.rows[3].slice(1, 5)).toEqual(['FCR-000004', 'AHU-01 (whole AHU); F-301 (AHU-03)', 'Not done, 3 / 4 filters, 1 / 2 items', 'Open']);
    expect(arg.rows[3][8]).toBe('qa1');
    expect(arg.rows[4].slice(1, 5)).toEqual(['FCR-000005', 'F-102 (AHU-01)', 'Not started (waiting)', 'Waiting (raised before 5 Dec 2026)']);

    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createReport).mock.calls[0][0]).toMatchObject({ reportKey: 'fcr-requests', title: 'Filter Cleaning Requests (FCR)' });
  });
});

describe('FCR page — opening on the Requests tab (a request notification, 2026-12-05)', () => {
  it('?tab=requests in the address opens the Requests tab', async () => {
    window.history.pushState({}, '', '/fcr?tab=requests');
    try {
      render(APPROVER);
      expect(await screen.findByText('after leak')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Requests' })).toHaveAttribute('aria-selected', 'true');
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('initialTab (the tablet) opens the Requests tab; without it the page opens on Request cleaning', async () => {
    renderPage(<FcrPage initialTab="requests" />, { user: APPROVER, api: setup() });
    expect(await screen.findByText('after leak')).toBeInTheDocument();
    cleanup();
    render(REQUESTER);
    expect(await findCell('AHU-01')).toBeInTheDocument();
    expect(screen.queryByText('after leak')).not.toBeInTheDocument();
  });
});

describe('FCR page — open at once, and refresh', () => {
  it('the dialog and the answer say the cleaning goes to My Tasks at once', async () => {
    render(REQUESTER);
    fireEvent.click(await screen.findByLabelText('Select AHU-03'));
    fireEvent.click(screen.getByRole('button', { name: 'Request cleaning' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('The cleaning goes to My Tasks at once, and the receiving roles are notified.')).toBeInTheDocument();
    typeRemarks('Post shutdown clean');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Request cleaning' }));
    expect(await screen.findByText('1 item requested. The cleaning is in My Tasks now.')).toBeInTheDocument();
  });

  // Global SWR cache: see the AHU page test. Unmount before clearing it.
  const unmountAndClear = async () => { cleanup(); await clearGlobalSwrCache(); };

  it('after a request the scope is read again, so the filter shows its open FCR', async () => {
    await clearGlobalSwrCache();
    let sent = false;
    const api = setup({ extra: [
      { method: 'POST', path: '/api/fcr/requests', status: 201, body: () => { sent = true; return { id: 'rx', requestNumber: 'FCR-000011', status: 'APPROVED' }; } },
      { path: '/api/fcr/scope', body: () => ({ ...SCOPE, filters: SCOPE.filters.map((f) => (f.id === 'f5' && sent ? { ...f, openFcr: true } : f)) }) },
    ] });
    renderPage(<FcrPage />, { user: { ...REQUESTER }, api, globalCache: true });
    await findCell('AHU-01');
    showFilters();
    fireEvent.click(await screen.findByLabelText('Select F-301'));
    fireEvent.click(screen.getByRole('button', { name: 'Request cleaning' }));
    typeRemarks('Visible dust');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Request cleaning' }));
    expect(await within(cell('F-301').closest('tr')!).findByText('Requested')).toBeInTheDocument();
    await unmountAndClear();
  });

  it('after a rejection the requests list is read again (REJECT sent with the reason)', async () => {
    await clearGlobalSwrCache();
    let decided = false;
    const api = setup({ extra: [
      { method: 'POST', path: '/api/fcr/requests/decide', body: () => { decided = true; return { processed: 1, skipped: [] }; } },
      { path: '/api/fcr/requests', body: () => { const items = OPEN.filter((r) => !(decided && r.id === 'r2')); return { items, total: items.length }; } },
    ] });
    renderPage(<FcrPage />, { user: { ...APPROVER }, api, globalCache: true });
    openRequests();
    fireEvent.click(within(await rowOf('after leak')).getByRole('button', { name: 'Reject' }));
    typeRemarks('Cleaned yesterday');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(screen.queryByText('after leak')).not.toBeInTheDocument());
    expect(api.calls('POST', '/api/fcr/requests/decide')[0].json).toMatchObject({ requestIds: ['r2'], action: 'REJECT', remarks: 'Cleaned yesterday' });
    expect(screen.getByText('visible dust')).toBeInTheDocument();
    await unmountAndClear();
  });
});

describe('FCR page — tablet Android back (overlayBackRef, as Stage Approvals)', () => {
  const backRef = () => ({ current: null as (() => boolean) | null });

  it('closes the request dialog first; with nothing open it lets the wrapper go Home', async () => {
    const ref = backRef();
    renderPage(<FcrPage overlayBackRef={ref} />, { user: REQUESTER, api: setup() });
    fireEvent.click(await screen.findByLabelText('Select AHU-03'));
    fireEvent.click(screen.getByRole('button', { name: 'Request cleaning' }));
    await screen.findByRole('dialog');
    let closed = false;
    act(() => { closed = ref.current!(); });
    expect(closed).toBe(true);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    act(() => { closed = ref.current!(); });
    expect(closed).toBe(false);
  });

  it('closes the password prompt before the dialog; nothing is sent', async () => {
    const ref = backRef();
    const api = setup({ base: { reauthActions: ['REQUEST_FCR'] } });
    renderPage(<FcrPage overlayBackRef={ref} />, { user: REQUESTER, api });
    fireEvent.click(await screen.findByLabelText('Select AHU-03'));
    fireEvent.click(screen.getByRole('button', { name: 'Request cleaning' }));
    typeRemarks('Visible dust');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Request cleaning' }));
    await screen.findByPlaceholderText('Enter your password');
    act(() => { expect(ref.current!()).toBe(true); });
    await waitFor(() => expect(screen.queryByPlaceholderText('Enter your password')).not.toBeInTheDocument());
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Request cleaning' })).toBeEnabled();
    expect(api.calls('POST', '/api/fcr/requests')).toHaveLength(0);
  });

  it('on the Requests tab it closes the decision dialog; unmounting clears the hook', async () => {
    const ref = backRef();
    const { unmount } = renderPage(<FcrPage overlayBackRef={ref} />, { user: APPROVER, api: setup() });
    openRequests();
    fireEvent.click(within(await rowOf('after leak')).getByRole('button', { name: 'Reject' }));
    await screen.findByRole('dialog');
    act(() => { expect(ref.current!()).toBe(true); });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    unmount();
    expect(ref.current).toBeNull();
  });
});

describe('FCR helpers', () => {
  it('status in words (2026-12-05): APPROVED is the stored code of an OPEN request; PENDING only waits from before that day', () => {
    expect(['PENDING', 'APPROVED', 'COMPLETED', 'REJECTED', undefined].map(fcrStatusLabel))
      .toEqual(['Waiting (raised before 5 Dec 2026)', 'Open', 'Done', 'Rejected', '-']);
    const items = [{ id: 'a', type: 'AHU' as const, progress: { done: 4, total: 4 } }];
    expect(fcrCleaningLabel(RQ({ status: 'COMPLETED', progress: { done: 1, total: 1 }, items }))).toBe('Done, 4 / 4 filters');
    expect(fcrCleaningLabel(RQ({ status: 'APPROVED', progress: { done: 0, total: 1 }, items: [{ id: 'a', type: 'AHU', progress: { done: 1, total: 4 } }] }))).toBe('Not done, 1 / 4 filters');
    expect(fcrCleaningLabel(RQ({ status: 'PENDING' }))).toBe('Not started (waiting)');
    expect(fcrCleaningLabel(RQ({ status: 'REJECTED' }))).toBe('-');
  });

  it('fcrItemCleanable: only an item of an OPEN request with filters left to clean', () => {
    const item = { id: 'a', type: 'AHU' as const, ahuId: 'a1', progress: { done: 1, total: 2 } };
    expect(fcrItemCleanable({ status: 'APPROVED' }, item)).toBe(true);
    expect(fcrItemCleanable({ status: 'APPROVED' }, { ...item, progress: { done: 2, total: 2 } })).toBe(false);
    expect(fcrItemCleanable({ status: 'APPROVED' }, { ...item, completedAt: '2026-12-05T10:00:00.000Z' })).toBe(false);
    expect(fcrItemCleanable({ status: 'APPROVED' }, { ...item, progress: undefined })).toBe(false);
    for (const status of ['PENDING', 'COMPLETED', 'REJECTED'] as const) expect(fcrItemCleanable({ status }, item), status).toBe(false);
  });

  it('fcrTaskOf: a filter item as the My Tasks task (what Clean opens)', () => {
    const r = RQ({});
    expect(fcrTaskOf(r, r.items![1])).toMatchObject({
      id: 'i2', itemType: 'FILTER', filterId: 'f4', filterName: 'F-202', ahuId: 'a2', ahuName: 'AHU-02', blockId: 'b1',
      requestId: 'r1', requestNumber: 'FCR-000001', requestedByName: 'op1', requestRemarks: 'visible dust',
      approvedByName: null, approvedAt: null, completedAt: null, status: 'open', progress: { done: 0, total: 1 }, filters: [],
    });
  });

  it('buildFcrItems: AHUs first, then filters not covered and not already open', () => {
    const plan = buildFcrItems(['a1', 'a4', 'a5'], ['f1', 'f3', 'f5', 'f6', 'missing'], SCOPE.filters, SCOPE.ahus as any);
    expect(plan.ahusAlreadyOpen.map((a) => a.id)).toEqual(['a4']);
    expect(plan.ahusEmpty.map((a) => a.id)).toEqual(['a5']);
    expect(plan.items).toEqual([{ type: 'AHU', ahuId: 'a1' }, { type: 'FILTER', filterId: 'f5' }]);
    expect(plan.coveredByAhu.map((f) => f.id)).toEqual(['f1', 'f6']);
    expect(plan.alreadyOpen.map((f) => f.id)).toEqual(['f3']);
  });

  it('labels, progress and report rows', () => {
    expect(fcrItemLabel({ id: 'x', itemType: 'FILTER', filterId: 'f', filterName: 'F-1' })).toBe('F-1');
    expect(fcrItemLabel({ id: 'x', ahuId: 'a', ahuName: 'AHU-9' })).toBe('AHU-9 (whole AHU)');
    expect(fcrProgressText(RQ({ status: 'REJECTED', progress: { done: 0, total: 2 } }))).toBe('-');
    expect(fcrProgressText(RQ({ status: 'COMPLETED', progress: { done: 2, total: 2 },
      items: [{ id: 'a', type: 'AHU', progress: { done: 4, total: 4 } }, { id: 'b', type: 'FILTER', progress: { done: 1, total: 1 } }] }))).toBe('5 / 5 filters, 2 / 2 items');
    expect(fcrProgressText(RQ({ status: 'APPROVED', progress: { done: 0, total: 1 }, items: [{ id: 'a', type: 'AHU', progress: { done: 1, total: 4 } }] }))).toBe('1 / 4 filters');
    expect(fcrProgressText(RQ({ status: 'APPROVED', progress: { done: 1, total: 3 }, items: [] }))).toBe('1 / 3 items');
    const rows = fcrRequestReportRows([RQ({ requestRemarks: '  kept whole  ' })], (s) => `<${s}>`);
    expect(rows[0]).toHaveLength(FCR_REQUEST_REPORT_COLS.length);
    expect(rows[0][4]).toBe('Open');
    expect(rows[0][7]).toBe('kept whole');
  });
});
