/**
 * AHU ON / OFF page (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md), on the real
 * SWR config, useCan (PERMISSION_TREE), useReauth + ReauthDialog, with the API
 * mocked at fetch to the plan's contract.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react';
import { mockApi, renderPage, clearGlobalSwrCache, type MockRequest, type MockRoute, type TestUser } from '@/test-utils/page-harness';
import { usePageTestLifecycle, baseRoutes, SA, role, passReauth, expectSigned, reauthOnce, type BaseRouteOpts } from '@/routes/filter-management/__tests__/fm-test-kit';

const pdf = { addTable: vi.fn(), save: vi.fn(), getSnapshot: vi.fn() };
vi.mock('@/lib/pdf-report', () => ({ createReport: vi.fn(async () => pdf) }));
vi.mock('@/lib/excel-export', () => ({ exportToExcel: vi.fn() }));
import { createReport } from '@/lib/pdf-report';
import { exportToExcel } from '@/lib/excel-export';
import { AhuStatePage, ahuRequestReportRows, AHU_REQUEST_REPORT_COLS, type AhuStateRequest } from '../index';

usePageTestLifecycle();
beforeEach(() => { vi.mocked(createReport).mockClear(); vi.mocked(exportToExcel).mockReset(); pdf.addTable.mockClear(); pdf.save.mockClear(); });

const AHUS = [
  { id: 'a1', name: 'AHU-01', blockId: 'b1', blockName: 'Block A', areaId: 'r1', areaName: 'Area 1', runningState: 'OFF', changedAt: '2026-11-30T05:00:00.000Z', changedByName: 'qa1', pendingRequest: null },
  { id: 'a2', name: 'AHU-02', blockId: 'b1', blockName: 'Block A', areaId: 'r1', areaName: 'Area 1', runningState: 'ON', changedAt: null, changedByName: null, pendingRequest: null },
  { id: 'a3', name: 'AHU-03', blockId: 'b2', blockName: 'Block B', areaId: 'r2', areaName: 'Area 2', runningState: 'OFF', changedAt: null, changedByName: null,
    pendingRequest: { id: 'q9', targetState: 'ON', requestedByName: 'op2', requestedAt: '2026-12-01T04:00:00.000Z' } },
];
const REQ = (o: Partial<AhuStateRequest>): AhuStateRequest => ({
  id: 'q1', ahuId: 'a1', ahuName: 'AHU-01', blockName: 'Block A', areaName: 'Area 1', targetState: 'ON', status: 'PENDING',
  requestedBy: 'u-other', requestedByName: 'op1', requestRemarks: 'start of shift', requestedAt: '2026-12-01T03:00:00.000Z', ...o,
});
const REQUESTS = [
  REQ({ id: 'q1' }),
  REQ({ id: 'q2', ahuId: 'a2', ahuName: 'AHU-02', targetState: 'OFF', requestRemarks: 'maintenance' }),
  REQ({ id: 'q3', ahuId: 'a3', ahuName: 'AHU-03', requestedBy: 'u-test', requestedByName: 'tester', requestRemarks: 'mine' }),
];
const APPROVED = [REQ({ id: 'q4', status: 'APPROVED', decidedByName: 'qa1', decidedAt: '2026-12-01T05:00:00.000Z', decisionRemarks: 'ok go' })];

function setup(o: { cfg?: { requestRoles?: string[]; approveRoles?: string[] }; base?: BaseRouteOpts; extra?: MockRoute[] } = {}) {
  return mockApi([
    ...(o.extra ?? []),
    { path: '/api/config/ahu-state-approval/current', body: o.cfg ?? { requestRoles: ['OPERATOR'], approveRoles: ['QA'] } },
    { path: '/api/ahu-state/ahus', body: AHUS },
    { path: '/api/ahu-state/requests', body: (req: MockRequest) => {
      const s = req.query.get('status');
      const items = s === 'PENDING' ? REQUESTS : s === 'APPROVED' ? APPROVED : s ? [] : [...REQUESTS, ...APPROVED];
      return { items, total: items.length };
    } },
    { method: 'POST', path: '/api/ahu-state/requests', status: 201, body: { batchId: 'b', requests: [] } },
    { method: 'POST', path: '/api/ahu-state/requests/decide', body: { decided: 2 } },
    ...baseRoutes(o.base),
  ]);
}
const render = (user: TestUser, api = setup()) => renderPage(<AhuStatePage />, { user, api });
const REQUESTER = role('OPERATOR', ['AHU_STATE_VIEW', 'AHU_STATE_REQUEST']);
const APPROVER = role('QA', ['AHU_STATE_VIEW', 'AHU_STATE_APPROVE']);
const typeRemarks = (text: string) => fireEvent.change(screen.getByTestId('workflow-remarks'), { target: { value: text } });
const openRequests = () => fireEvent.click(screen.getByRole('tab', { name: 'Requests' }));
/** The AHU's name in its table row (the AHU dropdown lists the same names). */
const cell = (name: string) => screen.getByText(name, { selector: 'td div' });
const findCell = (name: string) => screen.findByText(name, { selector: 'td div' });

describe('AHU page — AHUs tab', () => {
  it('lists each AHU with its state, last change and the request waiting; Block narrows the list', async () => {
    render(REQUESTER);
    const row1 = (await findCell('AHU-01')).closest('tr')!;
    expect(within(row1).getByText('OFF')).toBeInTheDocument();
    expect(within(row1).getByText('by qa1')).toBeInTheDocument();
    const row2 = cell('AHU-02').closest('tr')!;
    expect(within(row2).getByText('ON')).toBeInTheDocument();
    expect(within(row2).getByText('Never changed')).toBeInTheDocument();
    expect(within(cell('AHU-03').closest('tr')!).getByText('Waiting: ON')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Block'), { target: { value: 'b2' } });
    expect(screen.queryByText('AHU-01', { selector: 'td div' })).not.toBeInTheDocument();
    expect(cell('AHU-03')).toBeInTheDocument();
    // The Area list follows the block.
    expect(within(screen.getByLabelText('Area')).getAllByRole('option').map((o) => o.textContent)).toEqual(['All areas', 'Area 2']);
  });

  it('permission + configured request role: Request buttons, disabled until an AHU is selected', async () => {
    render(REQUESTER);
    expect(await screen.findByRole('button', { name: 'Request ON' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Request OFF' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Select AHU-01'));
    expect(screen.getByRole('button', { name: 'Request ON' })).toBeEnabled();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it('the permission without a configured request role: no buttons, no checkboxes', async () => {
    const api = setup({ cfg: { requestRoles: ['MANAGER'], approveRoles: [] } });
    render(REQUESTER, api);
    await findCell('AHU-01');
    await waitFor(() => expect(api.calls('GET', '/api/config/ahu-state-approval/current').length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Request ON' })).not.toBeInTheDocument());
    expect(screen.queryByLabelText('Select AHU-01')).not.toBeInTheDocument();
  });

  it('a role on the list but without the permission sees no Request buttons', async () => {
    const api = setup();
    render(role('OPERATOR', ['AHU_STATE_VIEW']), api);
    await findCell('AHU-01');
    await waitFor(() => expect(api.calls('GET', '/api/config/ahu-state-approval/current').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: 'Request ON' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Select AHU-01')).not.toBeInTheDocument();
  });

  it('an empty request role list = Super Admin only', async () => {
    const api = setup({ cfg: { requestRoles: [], approveRoles: [] } });
    render(REQUESTER, api);
    await findCell('AHU-01');
    await waitFor(() => expect(api.calls('GET', '/api/config/ahu-state-approval/current').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: 'Request ON' })).not.toBeInTheDocument();
  });

  it('Request ON: sends only the eligible AHUs, names the rest, needs remarks, signs with REQUEST_AHU_STATE', async () => {
    const api = setup({ base: { reauthActions: ['REQUEST_AHU_STATE'] } });
    render(REQUESTER, api);
    fireEvent.click(await screen.findByLabelText('Select all AHUs shown'));
    fireEvent.click(screen.getByRole('button', { name: 'Request ON' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(within(dialog).getByRole('list', { name: 'AHUs to request' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['AHU-01']);
    expect(within(dialog).getByText(/Left out: AHU-02 \(already ON\); AHU-03 \(a request is already waiting\)/)).toBeInTheDocument();

    const confirm = within(dialog).getByRole('button', { name: 'Request ON' });
    expect(confirm).toBeDisabled();
    typeRemarks('  ');
    expect(confirm).toBeDisabled();
    typeRemarks('Production start, batch 42');
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await passReauth();

    await waitFor(() => expect(api.calls('POST', '/api/ahu-state/requests')).toHaveLength(1));
    const req = api.calls('POST', '/api/ahu-state/requests')[0];
    expect(req.json).toMatchObject({ ahuIds: ['a1'], targetState: 'ON', remarks: 'Production start, batch 42' });
    expectSigned(req);
    expect(await screen.findByText(/1 AHU requested ON/)).toBeInTheDocument();
    expect(api.unmatched).toEqual([]);
  });

  it('a refusal is shown with the AHUs the server names', async () => {
    const api = setup({ extra: [{ method: 'POST', path: '/api/ahu-state/requests', status: 409,
      body: { error: 'AHU_CLEANING_IN_PROGRESS', message: 'A filter of this AHU is being cleaned.', details: { ahus: [{ id: 'a1', name: 'AHU-01' }] } } }] });
    render(REQUESTER, api);
    fireEvent.click(await screen.findByLabelText('Select AHU-01'));
    fireEvent.click(screen.getByRole('button', { name: 'Request ON' }));
    typeRemarks('Production start');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Request ON' }));
    expect(await screen.findByText('A filter of this AHU is being cleaned. (AHU-01)')).toBeInTheDocument();
    // The dialog stays open with the typed remarks so the operator can retry or cancel.
    expect(screen.getByTestId('workflow-remarks')).toHaveValue('Production start');
  });
});

describe('AHU page — Requests tab', () => {
  it('switch role: each other user\'s waiting request has a Switch ON / Switch OFF button as it asks; their own has none', async () => {
    render({ ...APPROVER, id: 'u-test' });
    openRequests();
    const own = (await screen.findByText('mine')).closest('tr')!;
    expect(within(own).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(own).queryByRole('button', { name: /^Switch/ })).not.toBeInTheDocument();
    expect(within(own).getByText('Your request. Another user switches it.')).toBeInTheDocument();
    const other = screen.getByText('start of shift').closest('tr')!;
    expect(within(other).getByRole('button', { name: 'Switch ON' })).toBeInTheDocument();
    expect(within(other).getByText('Waiting')).toBeInTheDocument();
    const off = screen.getByText('maintenance').closest('tr')!;
    expect(within(off).getByRole('button', { name: 'Switch OFF' })).toBeInTheDocument();
    // No approval wording anywhere on the tab.
    expect(screen.queryByRole('button', { name: /Approve/ })).not.toBeInTheDocument();
  });

  it('single Switch ON: the dialog says what will happen, sends SWITCH, signed', async () => {
    const api = setup({ extra: [reauthOnce('POST', '/api/ahu-state/requests/decide')] });
    render(APPROVER, api);
    openRequests();
    const row = (await screen.findByText('start of shift')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Switch ON' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Each AHU switches to the requested state now.')).toBeInTheDocument();
    expect(within(within(dialog).getByRole('list', { name: 'AHUs to switch' })).getAllByRole('listitem').map((li) => li.textContent))
      .toEqual(['AHU-01: switch ON (requested by op1)']);
    typeRemarks('AHU started at the panel');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Switch ON' }));
    await passReauth();
    await waitFor(() => expect(api.calls('POST', '/api/ahu-state/requests/decide')).toHaveLength(2));
    const signed = api.calls('POST', '/api/ahu-state/requests/decide')[1];
    expect(signed.json).toMatchObject({ requestIds: ['q1'], action: 'SWITCH', remarks: 'AHU started at the panel' });
    expectSigned(signed);
  });

  it('bulk switch: every selected id in one signed call with the remarks', async () => {
    const api = setup({ extra: [reauthOnce('POST', '/api/ahu-state/requests/decide')] });
    render(APPROVER, api);
    openRequests();
    await screen.findByText('maintenance');
    fireEvent.click(screen.getByLabelText('Select all requests you can switch or reject'));
    fireEvent.click(screen.getByRole('button', { name: 'Switch selected (2)' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(2);
    typeRemarks('Checked with production');
    // One ON and one OFF request: the button says just "Switch".
    fireEvent.click(within(dialog).getByRole('button', { name: 'Switch' }));
    await passReauth();
    await waitFor(() => expect(api.calls('POST', '/api/ahu-state/requests/decide')).toHaveLength(2));
    const signed = api.calls('POST', '/api/ahu-state/requests/decide')[1];
    expect(signed.json).toMatchObject({ requestIds: ['q1', 'q2'], action: 'SWITCH', remarks: 'Checked with production' });
    expectSigned(signed);
  });

  it('single reject asks for a rejection reason and sends REJECT', async () => {
    const api = setup();
    render(APPROVER, api);
    openRequests();
    const row = (await screen.findByText('maintenance')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Rejection reason')).toBeInTheDocument();
    typeRemarks('Not during batch');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(api.calls('POST', '/api/ahu-state/requests/decide')).toHaveLength(1));
    expect(api.calls('POST', '/api/ahu-state/requests/decide')[0].json).toEqual({ requestIds: ['q2'], action: 'REJECT', remarks: 'Not during batch' });
  });

  it('partial success: the decided ones are confirmed and each skipped one is named with its reason', async () => {
    const api = setup({ extra: [{ method: 'POST', path: '/api/ahu-state/requests/decide', body: {
      processed: 1, results: [{ id: 'q1', status: 'APPROVED' }],
      skipped: [{ id: 'q2', ahuName: 'AHU-02', code: 'AHU_CLEANING_IN_PROGRESS', message: 'A filter of this AHU is being cleaned.' }],
    } }] });
    render(APPROVER, api);
    openRequests();
    await screen.findByText('maintenance');
    fireEvent.click(screen.getByLabelText('Select all requests you can switch or reject'));
    fireEvent.click(screen.getByRole('button', { name: 'Switch selected (2)' }));
    typeRemarks('Checked with production');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Switch' }));
    expect(await screen.findByText('1 AHU switched as requested.')).toBeInTheDocument();
    expect(screen.getByText('1 not done')).toBeInTheDocument();
    expect(screen.getByText('AHU-02: A filter of this AHU is being cleaned.')).toBeInTheDocument();
  });

  it('a requester (not a switch role) sees the list but no Switch / Reject controls', async () => {
    render(REQUESTER);
    openRequests();
    await screen.findByText('maintenance');
    expect(screen.queryByRole('button', { name: /^Switch/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('status and period are sent to the server; a switched request reads Done with who, when and the remarks', async () => {
    const api = setup();
    render(APPROVER, api);
    openRequests();
    await screen.findByText('maintenance');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('ok go')).toBeInTheDocument();
    expect(within(screen.getByText('ok go').closest('tr')!).getByText('Done')).toBeInTheDocument();
    expect(api.calls('GET', /^\/api\/ahu-state\/requests\?.*status=APPROVED/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(api.calls('GET', /^\/api\/ahu-state\/requests\?page=1&limit=\d+$/).length).toBeGreaterThan(0));
    const from = screen.getByLabelText('Requests from date');
    fireEvent.change(from, { target: { value: '2026-11-01' } });
    fireEvent.blur(from);
    await waitFor(() => expect(api.calls('GET', /^\/api\/ahu-state\/requests\?.*from=2026-11-01/).length).toBeGreaterThan(0));
  });

  it('export: every page is loaded, the export is logged as "AHU State Requests" before the file, remarks in full', async () => {
    const api = setup({ extra: [{ method: 'POST', path: '/api/audit/report-export-log', status: 201, body: { ok: true } }] });
    vi.mocked(exportToExcel).mockImplementation(async () => {
      expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(1);
    });
    render(SA, api);
    openRequests();
    await screen.findByText('maintenance');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledTimes(1));
    expect(api.calls('POST', '/api/audit/report-export-log')[0].json).toMatchObject({
      reportType: 'AHU State Requests', format: 'Excel', recordCount: 3, period: 'All Time', filters: { Status: 'Waiting' },
    });
    const arg = vi.mocked(exportToExcel).mock.calls[0][0];
    expect(arg.head).toEqual(['S.No', 'AHU', 'Block / Area', 'Requested', 'Status', 'Requested By', 'Requested On', 'Request Remarks', 'Switched / Rejected By', 'Switched / Rejected On', 'Switch / Rejection Remarks']);
    expect(arg.rows.map((r) => r[7])).toEqual(['start of shift', 'maintenance', 'mine']);
    expect(arg.filename).toMatch(/^ahu-state-requests_/);

    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as PDF/ }));
    await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createReport).mock.calls[0][0]).toMatchObject({ reportKey: 'ahu-state-requests', title: 'AHU ON / OFF Requests', orientation: 'landscape' });
    expect(pdf.save.mock.calls[0][0]).toMatch(/^ahu-state-requests_.*\.pdf$/);
  });

  it('export over the limit is refused with the configured message and nothing is logged', async () => {
    const api = setup({ base: { exportLimit: { maxRecords: 2, message: 'Max {max}, you asked {count}' } } });
    render(SA, api);
    openRequests();
    await screen.findByText('maintenance');
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/ }));
    expect(await screen.findByText('Max 2, you asked 3')).toBeInTheDocument();
    expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(0);
    expect(exportToExcel).not.toHaveBeenCalled();
  });
});

describe('AHU page — Super Admin and refresh', () => {
  it('a Super Admin\'s own request is switched at once, and the page says so', async () => {
    const api = setup({
      cfg: { requestRoles: [], approveRoles: [] },
      extra: [{ method: 'POST', path: '/api/ahu-state/requests', status: 201,
        body: { batchId: 'b', requests: [{ id: 'q', ahuId: 'a1', status: 'APPROVED', superAdminExempt: true }] } }],
    });
    render(SA, api);
    fireEvent.click(await screen.findByLabelText('Select AHU-01'));
    fireEvent.click(screen.getByRole('button', { name: 'Request ON' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/at once: your own request is switched without waiting for anyone/)).toBeInTheDocument();
    typeRemarks('Start of production');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Request ON' }));
    expect(await screen.findByText("1 AHU switched ON at once (Super Admin's own request).")).toBeInTheDocument();
    expect(screen.queryByText(/when the request is carried out/)).not.toBeInTheDocument();
  });

  // The page refreshes through swr's GLOBAL mutate, which reaches only the
  // default cache; these renders opt into it. Unmount BEFORE clearing it, or the
  // clear re-renders a mounted page outside act().
  const unmountAndClear = async () => { cleanup(); await clearGlobalSwrCache(); };

  it('after a request the AHU list is read again and shows the request waiting', async () => {
    await clearGlobalSwrCache();
    let sent = false;
    const api = setup({ extra: [
      { method: 'POST', path: '/api/ahu-state/requests', status: 201, body: () => { sent = true; return { batchId: 'b', requests: [{ id: 'qn', status: 'PENDING' }] }; } },
      { path: '/api/ahu-state/ahus', body: () => AHUS.map((a) => (a.id === 'a1' && sent
        ? { ...a, pendingRequest: { id: 'qn', targetState: 'ON', requestedByName: 'tester', requestedAt: '2026-12-01T06:00:00.000Z' } } : a)) },
    ] });
    renderPage(<AhuStatePage />, { user: { ...REQUESTER }, api, globalCache: true });
    fireEvent.click(await screen.findByLabelText('Select AHU-01'));
    fireEvent.click(screen.getByRole('button', { name: 'Request ON' }));
    typeRemarks('Production start');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Request ON' }));
    expect(await within(cell('AHU-01').closest('tr')!).findByText('Waiting: ON')).toBeInTheDocument();
    await unmountAndClear();
  });

  it('after a switch the requests list is read again and the switched request leaves Waiting', async () => {
    await clearGlobalSwrCache();
    let decided = false;
    const api = setup({ extra: [
      { method: 'POST', path: '/api/ahu-state/requests/decide', body: () => { decided = true; return { decided: 1 }; } },
      { path: '/api/ahu-state/requests', body: () => { const items = REQUESTS.filter((r) => !(decided && r.id === 'q2')); return { items, total: items.length }; } },
    ] });
    renderPage(<AhuStatePage />, { user: { ...APPROVER }, api, globalCache: true });
    openRequests();
    const row = (await screen.findByText('maintenance')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Switch OFF' }));
    typeRemarks('Checked');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Switch OFF' }));
    await waitFor(() => expect(screen.queryByText('maintenance')).not.toBeInTheDocument());
    expect(screen.getByText('start of shift')).toBeInTheDocument();
    await unmountAndClear();
  });
});

describe('AHU page — opening on the Requests tab (a request notification, 2026-12-05)', () => {
  it('?tab=requests in the address opens the Requests tab with the waiting requests', async () => {
    window.history.pushState({}, '', '/ahu-state?tab=requests');
    try {
      render(APPROVER);
      expect(await screen.findByText('start of shift')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Requests' })).toHaveAttribute('aria-selected', 'true');
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('initialTab (the tablet) opens the Requests tab; without it the page opens on AHUs', async () => {
    renderPage(<AhuStatePage initialTab="requests" />, { user: APPROVER, api: setup() });
    expect(await screen.findByText('start of shift')).toBeInTheDocument();
    cleanup();
    render(APPROVER);
    expect(await findCell('AHU-01')).toBeInTheDocument();
    expect(screen.queryByText('start of shift')).not.toBeInTheDocument();
  });
});

describe('AHU page — tablet Android back (overlayBackRef, as Stage Approvals)', () => {
  const backRef = () => ({ current: null as (() => boolean) | null });

  it('closes the request dialog first; with nothing open it lets the wrapper go Home', async () => {
    const ref = backRef();
    renderPage(<AhuStatePage overlayBackRef={ref} />, { user: REQUESTER, api: setup() });
    fireEvent.click(await screen.findByLabelText('Select AHU-01'));
    fireEvent.click(screen.getByRole('button', { name: 'Request ON' }));
    await screen.findByRole('dialog');
    let closed = false;
    act(() => { closed = ref.current!(); });
    expect(closed).toBe(true);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    act(() => { closed = ref.current!(); });
    expect(closed).toBe(false);
  });

  it('closes the password prompt before the dialog, and the request can be sent again', async () => {
    const ref = backRef();
    const api = setup({ base: { reauthActions: ['REQUEST_AHU_STATE'] } });
    renderPage(<AhuStatePage overlayBackRef={ref} />, { user: REQUESTER, api });
    fireEvent.click(await screen.findByLabelText('Select AHU-01'));
    fireEvent.click(screen.getByRole('button', { name: 'Request ON' }));
    typeRemarks('Production start');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Request ON' }));
    await screen.findByPlaceholderText('Enter your password');
    act(() => { expect(ref.current!()).toBe(true); });
    await waitFor(() => expect(screen.queryByPlaceholderText('Enter your password')).not.toBeInTheDocument());
    // The request dialog is still there, not stuck on "Working…".
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Request ON' })).toBeEnabled();
    expect(api.calls('POST', '/api/ahu-state/requests')).toHaveLength(0);
  });

  it('on the Requests tab it closes the decision dialog; unmounting clears the hook', async () => {
    const ref = backRef();
    const { unmount } = renderPage(<AhuStatePage overlayBackRef={ref} />, { user: APPROVER, api: setup() });
    openRequests();
    const row = (await screen.findByText('maintenance')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Reject' }));
    await screen.findByRole('dialog');
    act(() => { expect(ref.current!()).toBe(true); });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    unmount();
    expect(ref.current).toBeNull();
  });
});

describe('ahuRequestReportRows', () => {
  it('one row per request in column order, status as its label, blanks as "-"', () => {
    const rows = ahuRequestReportRows([REQ({ requestRemarks: '  long remark kept whole  ' }), APPROVED[0]], (s) => `<${s}>`);
    expect(rows[0]).toHaveLength(AHU_REQUEST_REPORT_COLS.length);
    expect(rows[0]).toEqual(['1', 'AHU-01', 'Block A / Area 1', 'ON', 'Waiting', 'op1', '<2026-12-01T03:00:00.000Z>', 'long remark kept whole', '-', '-', '-']);
    expect(rows[1].slice(4)).toEqual(['Done', 'op1', '<2026-12-01T03:00:00.000Z>', 'start of shift', 'qa1', '<2026-12-01T05:00:00.000Z>', 'ok go']);
  });
});
