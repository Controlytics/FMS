import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { resetEnv, signReauth, cancelReauth, ackMessage, reauthRequired } from './config-test-helpers';
import { renderFdm, modal, field, setField, typeReason, click, row, waitForCalls, openTab } from './fdm-helpers';
import { getDefaultTemplates } from '@digilog/shared';
import type { MockRequest } from '@/test-utils/page-harness';
import { pinTimeZone } from '@/test-utils/pin-time-zone';
import { auditDefaultFromDay } from '../../audit/default-range';

afterEach(resetEnv);

const PM = '/api/super-admin/data/pm-entries';
const AUDIT = '/api/audit';

const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

const PM1 = {
  id: 'pm1', month: 3, plannedDate: '2026-03-10T00:00:00.000Z', windowStart: '2026-03-01T00:00:00.000Z', windowEnd: '2026-03-20T00:00:00.000Z',
  toleranceDays: 0, approvalStatus: 'APPROVED', submittedByName: 'Sup One', approvedByName: 'QA Lead', approvedAt: '2026-02-20T10:00:00.000Z',
  notes: 'annual', manualEntry: true, approvalRemarks: 'ok',
  execution: { status: 'COMPLETED', startedAt: '2026-03-21T08:00:00.000Z', completedAt: '2026-03-21T09:00:00.000Z', isWithinWindow: false },
};
const PM2 = { id: 'pm2', month: 4, plannedDate: '2026-04-10T00:00:00.000Z', approvalStatus: 'REJECTED', execution: { status: 'IN_PROGRESS' } };
const PM3 = { id: 'pm3', month: 5, plannedDate: iso(-20), windowStart: iso(-25), windowEnd: iso(-15), toleranceDays: 5, approvalStatus: 'PENDING' };
const PM4 = { id: 'pm4', month: 6, plannedDate: iso(0), windowStart: iso(-2), windowEnd: iso(2), toleranceDays: 2 };
const PM5 = { id: 'pm5', month: 13, windowStart: iso(30), windowEnd: iso(40), toleranceDays: null };
const PM6 = { id: 'pm6', windowStart: iso(30), windowEnd: iso(40) };

function pmCard(heading: string | RegExp): HTMLElement {
  return screen.getByText(heading, { selector: 'span.text-lg' }).closest('div.group') as HTMLElement;
}

describe('PM Entries tab', () => {
  const routes = (entries: unknown[] = [PM1, PM2, PM3, PM4, PM5, PM6], total?: number) =>
    [{ path: PM, body: { data: entries, ...(total !== undefined ? { total } : {}) } }];

  /** The one card with this status chip, whose heading is the given month. */
  const card = (chip: string, heading: RegExp): HTMLElement => {
    const el = screen.getByText(chip, { selector: 'span.rounded-full' }).closest('div.group') as HTMLElement;
    expect(el.querySelector('span.text-lg')!.textContent).toMatch(heading);
    return el;
  };

  it('a finished visit reads Completed and a written-off one Not Performed, not Overdue (2026-12-27)', async () => {
    const past = { windowStart: '2026-03-01T00:00:00.000Z', windowEnd: '2026-03-20T00:00:00.000Z', approvalStatus: 'APPROVED' };
    renderFdm(routes([
      { id: 'a', month: 12, plannedDate: '2026-03-10T00:00:00.000Z', ...past, visitStatus: 'complete', execution: { status: 'IN_PROGRESS' } },
      { id: 'b', month: 2, plannedDate: '2026-02-10T00:00:00.000Z', ...past, visitStatus: 'not_performed', execution: null },
    ], 2));
    await openTab('PM Entries');
    await screen.findByText('Completed', { selector: 'span.rounded-full' });
    card('Completed', /^Mar/); // moved from December
    card('Not Performed', /^Feb/);
  });

  it('renders entry cards with the same status rules as the PM detail page', async () => {
    const api = renderFdm(routes(undefined, 6));
    await openTab('PM Entries');
    await screen.findByText(/Sup One/);
    const q = api.calls('GET', PM)[0].query;
    expect(q.get('page')).toBe('1');
    expect(q.get('limit')).toBe('20');
    expect(q.has('approvalStatus')).toBe(false);

    const c1 = pmCard(/^Mar/);
    expect(c1).toHaveTextContent('Manual entry');
    expect(c1).toHaveTextContent('Completed');
    // A DATE column: the day only (2026-12-02, A14), no time nobody recorded.
    expect(c1).toHaveTextContent('Planned: 2026-03-10');
    expect(c1).not.toHaveTextContent('Planned: 2026-03-10 00:00');
    expect(c1).toHaveTextContent('Window: 2026-03-01 - 2026-03-20');
    expect(c1).toHaveTextContent('Tolerance: 0 days');
    expect(c1).toHaveTextContent('Started: 2026-03-21 08:00');
    expect(c1).toHaveTextContent('Done: 2026-03-21 09:00');
    expect(c1).toHaveTextContent('Out of window');
    expect(c1).toHaveTextContent('Approval: APPROVED');
    expect(c1).toHaveTextContent('Submitted by: Sup One');
    expect(c1).toHaveTextContent('Approved by: QA Lead');
    expect(c1).toHaveTextContent('Approved at: 2026-02-20 10:00');
    expect(c1).toHaveTextContent('"annual"');
    expect(within(c1).getByText('APPROVED').className).toContain('text-emerald-600');

    const c2 = pmCard(/^Apr/);
    expect(c2).toHaveTextContent('In Progress');
    expect(within(c2).getByText('REJECTED').className).toContain('text-red-600');
    expect(c2).not.toHaveTextContent('Window:');
    expect(c2).not.toHaveTextContent('Started:');

    // The heading is the month of the planned day; the stored label (5, 6) is what these visits were first planned in.
    const monthOf = (v: string) => new RegExp(`^${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(v.slice(5, 7)) - 1]}`);
    const c3 = card('Overdue', monthOf(PM3.plannedDate));
    expect(c3).toHaveTextContent('Overdue');
    expect(within(c3).getByText('PENDING').className).toContain('text-amber-600');
    card('Due', monthOf(PM4.plannedDate));
    const c5 = pmCard('Month 13');
    expect(c5).toHaveTextContent('Scheduled');
    expect(c5).not.toHaveTextContent('Tolerance');
    expect(c5).not.toHaveTextContent('Planned:');
    expect(c5).not.toHaveTextContent('Approval:');
    // Missing month falls back to January.
    expect(pmCard(/^Jan/)).toHaveTextContent('Scheduled');
    expect(api.unmatched).toEqual([]);
  });

  // 2026-12-02 (F-21): the search runs on the server too (month label, status,
  // submitter, approver, notes; apps/api e2e/list-search-server-side.test.ts).
  it('the Approval filter, date range and search go to the server; the page shows its answer as is', async () => {
    const api = renderFdm([{ path: PM, body: (req: MockRequest) => {
      const q = req.query.get('search');
      if (!q) return { data: [PM1, PM2, PM3, PM4, PM5, PM6] };
      return { data: q === 'mar' ? [PM1] : q === 'rejected' ? [PM2] : [] };
    } }]);
    await openTab('PM Entries');
    await screen.findByText(/Sup One/);
    const select = screen.getByText('Approval', { selector: 'span' }).closest('label')!.querySelector('select')!;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['', 'PENDING_REVIEW', 'PENDING_APPROVAL', 'PENDING', 'APPROVED', 'REJECTED']);
    fireEvent.change(select, { target: { value: 'PENDING_REVIEW' } });
    await waitFor(() => expect(api.calls('GET', PM).at(-1)!.query.get('approvalStatus')).toBe('PENDING_REVIEW'));
    // super-admin data lists take bare from/to too (widened the same way).
    fireEvent.change(screen.getByLabelText('Records from date'), { target: { value: '2026-03-01' } });
    await waitFor(() => expect(api.calls('GET', PM).at(-1)!.query.get('from')).toBe(new Date('2026-03-01T00:00:00.000').toISOString()));

    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'mar' } });
    await waitFor(() => {
      const last = api.calls('GET', PM).at(-1)!.query;
      expect(last.get('search')).toBe('mar');
      expect(last.get('approvalStatus')).toBe('PENDING_REVIEW'); // ANDed, not replaced
      expect(last.get('page')).toBe('1');
    });
    await waitFor(() => expect(screen.queryByText(/^Apr/, { selector: 'span.text-lg' })).toBeNull());
    expect(pmCard(/^Mar/)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'rejected' } });
    expect(await screen.findByText(/^Apr/, { selector: 'span.text-lg' })).toBeInTheDocument();
    expect(screen.queryByText(/^Mar/, { selector: 'span.text-lg' })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'nothing' } });
    expect(await screen.findByText('No results found')).toBeInTheDocument();
  });

  it('empty feed', async () => {
    renderFdm(routes([]));
    await openTab('PM Entries');
    expect(await screen.findByText('No PM entries')).toBeInTheDocument();
  });

  it('edit sends the entry columns with numeric month/tolerance and the reason', async () => {
    const api = renderFdm([...routes(), { method: 'PUT', path: `${PM}/pm1`, body: {} }]);
    await openTab('PM Entries');
    await screen.findByText(/Sup One/);
    await click(within(pmCard(/^Mar/)).getByRole('button', { name: /Edit/ }));
    const dlg = modal('Edit PM Entry');
    expect(dlg).toHaveTextContent('Mar 2026');
    expect(field(dlg, 'Month (1-12)').value).toBe('3');
    // The stored DAY in a date box (2026-12-02, A14), sent back as that day.
    expect(field(dlg, 'Planned Date').dataset.value).toBe('2026-03-10');
    expect(field(dlg, 'Tolerance Days').value).toBe('0');
    expect(field(dlg, 'Approval Status').value).toBe('APPROVED');
    expect(field(dlg, 'Approval Remarks').value).toBe('ok');
    expect(dlg).toHaveTextContent('execution status (Completed / In Progress / Overdue / Due) is computed');
    setField(dlg, 'Month (1-12)', '4');
    setField(dlg, 'Tolerance Days', '7');
    setField(dlg, 'Window End', '2026-03-25');
    setField(dlg, 'Notes', '');
    typeReason(dlg, 'Window extended by QA');
    await click(within(dlg).getByRole('button', { name: 'Save Changes' }));
    const [put] = await waitForCalls(api, 'PUT', `${PM}/pm1`, 1);
    expect(put.json).toEqual({
      month: 4, plannedDate: '2026-03-10', windowStart: '2026-03-01', windowEnd: '2026-03-25',
      toleranceDays: 7, approvalStatus: 'APPROVED', approvalRemarks: 'ok', _changeReason: 'Window extended by QA',
    });
    expect(await ackMessage('Updated')).toContain('PM entry updated and audited');
  });

  it('an entry with no planned date and no fields is titled by month alone; blank fields are not sent', async () => {
    const api = renderFdm([...routes(), { method: 'PUT', path: `${PM}/pm6`, body: {} }]);
    await openTab('PM Entries');
    await screen.findByText(/Sup One/);
    await click(within(pmCard(/^Jan/)).getByRole('button', { name: /Edit/ }));
    const dlg = modal('Edit PM Entry');
    expect(field(dlg, 'Month (1-12)').value).toBe('');
    expect(field(dlg, 'Approval Status').value).toBe('');
    typeReason(dlg, 'touch for audit');
    await click(within(dlg).getByRole('button', { name: 'Save Changes' }));
    const [put] = await waitForCalls(api, 'PUT', `${PM}/pm6`, 1);
    expect(put.json).toEqual({ windowStart: expect.any(String), windowEnd: expect.any(String), _changeReason: 'touch for audit' });
  });

  it('delete names the month and hits the pm-entries endpoint', async () => {
    const api = renderFdm([...routes(), { method: 'DELETE', path: `${PM}/pm2`, body: {} }]);
    await openTab('PM Entries');
    await screen.findByText(/Sup One/);
    await click(within(pmCard(/^Apr/)).getByRole('button', { name: /Delete/ }));
    const dlg = modal('Permanent Deletion');
    expect(dlg).toHaveTextContent('Apr entry will be permanently removed');
    // DB-12 (2026-12-12): the confirmation says when the server refuses it.
    expect(within(dlg).getByTestId('confirm-delete-note')).toHaveTextContent(
      'Refused while a cleaning cycle, a deviation or a PM execution record points to this visit.');
    typeReason(dlg, 'Duplicate visit');
    await click(within(dlg).getByRole('button', { name: 'Delete Forever' }));
    const [del] = await waitForCalls(api, 'DELETE', `${PM}/pm2`, 1);
    expect(del.json).toEqual({ _changeReason: 'Duplicate visit' });
    await ackMessage('Deleted');
  });

  it('create picks a PM schedule by AHU name and year; numbers are coerced', async () => {
    const api = renderFdm([
      ...routes(),
      { path: '/api/super-admin/data/pm-schedules', body: { data: [
        { id: 's1', entityName: 'AHU-01', year: 2026, version: 2 },
        { id: 's2', entityId: 'abcdef12-3456', year: 2025 },
      ] } },
      { method: 'POST', path: PM, body: {} },
    ]);
    await openTab('PM Entries');
    await screen.findByText(/Sup One/);
    await click(screen.getByRole('button', { name: 'Create' }));
    const dlg = modal('Create PM Entry');
    await waitFor(() => expect(within(field(dlg, 'PM Schedule') as any).getByRole('option', { name: 'AHU-01 — 2026 (v2)' })).toBeInTheDocument());
    expect(within(field(dlg, 'PM Schedule') as any).getByRole('option', { name: 'Entity abcdef12 — 2025' })).toBeInTheDocument();
    setField(dlg, 'PM Schedule', 's1');
    setField(dlg, 'Month (1-12)', '8');
    setField(dlg, 'Planned Date', '2026-08-15');
    setField(dlg, 'Window Start', '2026-08-10');
    setField(dlg, 'Window End', '2026-08-20');
    setField(dlg, 'Tolerance Days', '5');
    setField(dlg, 'Approval Status', 'APPROVED');
    setField(dlg, 'Approval Remarks', 'pre-approved');
    setField(dlg, 'Notes', 'from paper');
    typeReason(dlg, 'Add missed visit');
    await click(within(dlg).getByRole('button', { name: 'Create Record' }));
    const [post] = await waitForCalls(api, 'POST', PM, 1);
    expect(post.json).toEqual({
      scheduleId: 's1', month: 8, plannedDate: '2026-08-15', windowStart: '2026-08-10',
      windowEnd: '2026-08-20', toleranceDays: 5, approvalStatus: 'APPROVED', approvalRemarks: 'pre-approved',
      notes: 'from paper', _changeReason: 'Add missed visit',
    });
    expect(await ackMessage('Created')).toContain('PM entry added');
  });

  it('with no PM schedules the create dialog asks for a schedule UUID instead', async () => {
    const api = renderFdm([
      ...routes(),
      { path: '/api/super-admin/data/pm-schedules', body: { data: [] } },
      { method: 'POST', path: PM, body: {} },
    ]);
    await openTab('PM Entries');
    await screen.findByText(/Sup One/);
    await click(screen.getByRole('button', { name: 'Create' }));
    const dlg = modal('Create PM Entry');
    await waitFor(() => expect(field(dlg, 'PM Schedule ID')).toHaveAttribute('placeholder', 'No PM schedules exist yet — paste a schedule UUID'));
    setField(dlg, 'PM Schedule ID', 'sched-uuid');
    setField(dlg, 'Month (1-12)', '2');
    setField(dlg, 'Planned Date', '2026-02-01');
    typeReason(dlg, 'Add missed visit');
    await click(within(dlg).getByRole('button', { name: 'Create Record' }));
    const [post] = await waitForCalls(api, 'POST', PM, 1);
    expect(post.json).toEqual({ scheduleId: 'sched-uuid', month: 2, plannedDate: '2026-02-01', _changeReason: 'Add missed visit' });
  });
});

describe('Audit Trail tab', () => {
  const A1 = { id: 'a1', timestamp: '2026-07-05T06:00:00.000Z', action: 'USER_CREATED', userId: 'admin', userName: 'Admin User', userRole: 'ADMIN', targetType: 'USER', targetId: 'abcdef1234567890', signatureMeaning: 'Created' };
  const A2 = { id: 'a2', timestamp: '2026-07-05T07:00:00.000Z', action: 'LOGIN_FAILED', userId: null, targetType: null };
  const A3 = { id: 'a3', timestamp: '2026-07-05T08:00:00.000Z', action: 'CONFIG_UPDATED', userId: 'sa', targetType: 'CONFIG' };
  // The tab reads the audit text templates for its Description column (2026-12-01).
  const routes = (rows: unknown[] = [A1, A2, A3], total?: number) =>
    [{ path: AUDIT, body: { data: rows, ...(total !== undefined ? { total } : {}) } },
      { path: '/api/config/audit-templates/current', body: getDefaultTemplates() }];

  it('lists audit rows like /audit with Success/Fail from the shared rule', async () => {
    const api = renderFdm(routes(undefined, 3));
    await openTab('Audit Trail');
    await screen.findByText('USER_CREATED');
    const q = api.calls('GET', AUDIT)[0].query;
    expect(q.get('page')).toBe('1');
    expect(q.get('limit')).toBe('20');
    expect(q.has('action')).toBe(false);
    const r1 = within(row('USER_CREATED')).getAllByRole('cell').map((c) => c.textContent);
    expect(r1.slice(0, 5)).toEqual(['2026-07-05 06:00', 'USER_CREATED', 'adminADMIN', 'USER(abcdef12)', 'Success']);
    const r2 = within(row('LOGIN_FAILED')).getAllByRole('cell').map((c) => c.textContent);
    expect(r2.slice(0, 5)).toEqual(['2026-07-05 07:00', 'LOGIN_FAILED', '-', '-', 'Fail']);
    const r3 = within(row('CONFIG_UPDATED')).getAllByRole('cell').map((c) => c.textContent);
    expect(r3[3]).toBe('CONFIG');
    // No status/type dropdown on this tab.
    expect(screen.queryByText('Status', { selector: 'span' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create' })).toBeNull();
    expect(api.unmatched).toEqual([]);
  });

  // 2026-12-02: the tab opens on the last 31 days like the Audit Trail page
  // (F-02), and its search runs on the server over the whole range (F-21).
  it('opens on the last 31 days; the date range is sent as startDate/endDate; search goes to the server', async () => {
    const api = renderFdm([
      { path: AUDIT, body: (req: MockRequest) => {
        const q = req.query.get('search');
        return { data: !q ? [A1, A2, A3] : q === 'login' ? [A2] : q === 'admin user' ? [A1] : [] };
      } },
      { path: '/api/config/audit-templates/current', body: getDefaultTemplates() },
    ]);
    await openTab('Audit Trail');
    await screen.findByText('USER_CREATED');
    const opening = api.calls('GET', AUDIT)[0].query;
    expect(opening.get('startDate')).toBe(new Date(`${auditDefaultFromDay()}T00:00:00.000`).toISOString());
    expect(opening.has('endDate')).toBe(false);
    fireEvent.change(screen.getByLabelText('Records from date'), { target: { value: '2026-07-01' } });
    fireEvent.change(screen.getByLabelText('Records to date'), { target: { value: '2026-07-05' } });
    await waitFor(() => {
      const last = api.calls('GET', AUDIT).at(-1)!.query;
      expect(last.get('startDate')).toBe(new Date('2026-07-01T00:00:00.000').toISOString());
      expect(last.get('endDate')).toBe(new Date('2026-07-05T23:59:59.999').toISOString());
      expect(last.has('from')).toBe(false);
    });
    const search = screen.getByPlaceholderText('Search...');
    fireEvent.change(search, { target: { value: 'login' } });
    await waitFor(() => {
      const last = api.calls('GET', AUDIT).at(-1)!.query;
      expect(last.get('search')).toBe('login');
      expect(last.get('startDate')).toBe(new Date('2026-07-01T00:00:00.000').toISOString());
    });
    await waitFor(() => expect(screen.queryByText('USER_CREATED')).toBeNull());
    expect(screen.getByText('LOGIN_FAILED')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'admin user' } });
    expect(await screen.findByText('USER_CREATED')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'qqq' } });
    expect(await screen.findByText('No results found')).toBeInTheDocument();
  });

  it('empty feed', async () => {
    renderFdm(routes([]));
    await openTab('Audit Trail');
    expect(await screen.findByText('No audit records')).toBeInTheDocument();
  });

  it('Edit: only safe fields, chain-break warning, sends `reason` to PUT /api/audit/:id', async () => {
    const api = renderFdm([...routes(), { method: 'PUT', path: `${AUDIT}/a1`, body: {} }]);
    await openTab('Audit Trail');
    await screen.findByText('USER_CREATED');
    await click(within(row('USER_CREATED')).getByRole('button', { name: 'Edit' }));
    const dlg = modal('Edit audit record');
    expect(dlg).toHaveTextContent('rewrites it in place');
    expect(dlg).toHaveTextContent('The checksum, previous checksum and chain position are not editable');
    expect(field(dlg, 'Timestamp').dataset.value).toBe('2026-07-05T06:00');
    expect(field(dlg, 'User Name').value).toBe('Admin User');
    expect(field(dlg, 'Signature Meaning').value).toBe('Created');
    expect(() => field(dlg, 'Checksum')).toThrow();
    const save = within(dlg).getByRole('button', { name: 'Save & break chain' });
    expect(save).toBeDisabled();
    setField(dlg, 'User Role', 'SUPERVISOR');
    setField(dlg, 'Timestamp', '2026-07-05T06:30');
    typeReason(dlg, 'Wrong role captured');
    await click(save);
    const [put] = await waitForCalls(api, 'PUT', `${AUDIT}/a1`, 1);
    expect(put.json).toEqual({
      reason: 'Wrong role captured', timestamp: '2026-07-05T06:30:00.000Z', userName: 'Admin User', userRole: 'SUPERVISOR',
      action: 'USER_CREATED', targetType: 'USER', targetId: 'abcdef1234567890', signatureMeaning: 'Created',
    });
    expect(await ackMessage('Audit record edited')).toContain('the hash chain is now broken at this record');
    expect(screen.queryByRole('heading', { name: 'Edit audit record' })).toBeNull();
  });

  it('a cleared timestamp is not sent; 409 META_AUDIT_IMMUTABLE is shown and the dialog stays', async () => {
    const api = renderFdm([...routes(), { method: 'PUT', path: `${AUDIT}/a2`, status: 409, body: { error: 'META_AUDIT_IMMUTABLE', message: 'A record of an audit change cannot itself be edited' } }]);
    await openTab('Audit Trail');
    await screen.findByText('LOGIN_FAILED');
    await click(within(row('LOGIN_FAILED')).getByRole('button', { name: 'Edit' }));
    const dlg = modal('Edit audit record');
    expect(field(dlg, 'User Name').value).toBe('');
    setField(dlg, 'Timestamp', '');
    typeReason(dlg, 'Try editing meta row');
    await click(within(dlg).getByRole('button', { name: 'Save & break chain' }));
    const [put] = await waitForCalls(api, 'PUT', `${AUDIT}/a2`, 1);
    expect(put.json).not.toHaveProperty('timestamp');
    expect(put.json).toMatchObject({ reason: 'Try editing meta row', action: 'LOGIN_FAILED', userName: '', targetType: '' });
    expect(await ackMessage('Edit failed')).toContain('A record of an audit change cannot itself be edited');
    expect(screen.getByRole('heading', { name: 'Edit audit record' })).toBeInTheDocument();
    await click(within(modal('Edit audit record')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('heading', { name: 'Edit audit record' })).toBeNull();
  });

  it('Edit is signed with UPDATE_AUDIT_RECORD; cancel is silent and re-enables Save', async () => {
    const api = renderFdm([...routes(), { method: 'PUT', path: `${AUDIT}/a1`, body: {} }], { reauth: ['UPDATE_AUDIT_RECORD'] });
    await openTab('Audit Trail');
    await screen.findByText('USER_CREATED');
    await click(within(row('USER_CREATED')).getByRole('button', { name: 'Edit' }));
    let dlg = modal('Edit audit record');
    typeReason(dlg, 'Wrong role captured');
    await click(within(dlg).getByRole('button', { name: 'Save & break chain' }));
    // Gated up front: the password is asked before anything is sent.
    expect(await screen.findByText('Confirm Your Identity')).toBeInTheDocument();
    expect(api.calls('PUT', `${AUDIT}/a1`)).toHaveLength(0);
    await cancelReauth();
    dlg = modal('Edit audit record');
    await waitFor(() => expect(within(dlg).getByRole('button', { name: 'Save & break chain' })).not.toBeDisabled());
    expect(screen.queryByRole('heading', { name: 'Edit failed' })).toBeNull();
    await click(within(dlg).getByRole('button', { name: 'Save & break chain' }));
    await signReauth('pw-audit');
    const [put] = await waitForCalls(api, 'PUT', `${AUDIT}/a1`, 1);
    expect(put.headers['x-reauth-password']).toBe('pw-audit');
    expect(put.json).toMatchObject({ reason: 'Wrong role captured', _currentPassword: 'pw-audit' });
  });

  it('Redact: recommended path, POST /redact with the reason (REDACT_AUDIT_RECORD)', async () => {
    const api = renderFdm([...routes(), reauthRequired('POST', `${AUDIT}/a1/redact`), { method: 'POST', path: `${AUDIT}/a1/redact`, body: {} }]);
    await openTab('Audit Trail');
    await screen.findByText('USER_CREATED');
    await click(within(row('USER_CREATED')).getByRole('button', { name: 'Redact' }));
    const dlg = modal('Redact audit record');
    expect(dlg).toHaveTextContent('the audit chain stays intact — this is the recommended alternative to deleting');
    typeReason(dlg, 'PII in payload');
    await click(within(dlg).getByRole('button', { name: 'Redact record' }));
    await signReauth('pw-red');
    const posts = await waitForCalls(api, 'POST', `${AUDIT}/a1/redact`, 2);
    expect(posts[0].json).toEqual({ reason: 'PII in payload' });
    expect(posts[1].json).toEqual({ reason: 'PII in payload', _currentPassword: 'pw-red' });
    expect(await ackMessage('Redacted')).toContain('Payload masked; hash chain preserved');
  });

  it('Delete: chain-break warning, DELETE with { reason } (DELETE_AUDIT_RECORD), failure reported', async () => {
    const api = renderFdm([
      ...routes(),
      { method: 'DELETE', path: `${AUDIT}/a3`, status: 403, times: 1, body: { error: 'FORBIDDEN', message: 'Super Admin access required' } },
      { method: 'DELETE', path: `${AUDIT}/a3`, body: {} },
    ], { reauth: ['DELETE_AUDIT_RECORD'] });
    await openTab('Audit Trail');
    await screen.findByText('CONFIG_UPDATED');
    await click(within(row('CONFIG_UPDATED')).getByRole('button', { name: 'Delete' }));
    let dlg = modal('Delete audit record');
    expect(dlg).toHaveTextContent('A full copy is kept in a new audit record, and Verify Chain checks the gap against it');
    typeReason(dlg, 'Test data');
    await click(within(dlg).getByRole('button', { name: 'Delete permanently' }));
    await signReauth('pw-x');
    expect(await ackMessage('Failed')).toContain('Super Admin access required');
    dlg = modal('Delete audit record');
    await click(within(dlg).getByRole('button', { name: 'Delete permanently' }));
    await signReauth('pw-y');
    const dels = await waitForCalls(api, 'DELETE', `${AUDIT}/a3`, 2);
    expect(dels[1].json).toEqual({ reason: 'Test data', _currentPassword: 'pw-y' });
    expect(dels[1].headers['x-reauth-password']).toBe('pw-y');
    expect(await ackMessage('Deleted')).toContain('Audit record destroyed; the deletion itself is recorded');
  });

  it('Delete and redact without a signature requirement go straight through', async () => {
    const api = renderFdm([
      ...routes(),
      { method: 'DELETE', path: `${AUDIT}/a1`, body: {} },
      { method: 'POST', path: `${AUDIT}/a2/redact`, body: {} },
    ]);
    await openTab('Audit Trail');
    await screen.findByText('USER_CREATED');
    await click(within(row('USER_CREATED')).getByRole('button', { name: 'Delete' }));
    let dlg = modal('Delete audit record');
    typeReason(dlg, 'Test data');
    await click(within(dlg).getByRole('button', { name: 'Delete permanently' }));
    expect((await waitForCalls(api, 'DELETE', `${AUDIT}/a1`, 1))[0].json).toEqual({ reason: 'Test data' });
    await ackMessage('Deleted');
    await click(within(row('LOGIN_FAILED')).getByRole('button', { name: 'Redact' }));
    dlg = modal('Redact audit record');
    typeReason(dlg, 'Mask payload');
    await click(within(dlg).getByRole('button', { name: 'Redact record' }));
    expect((await waitForCalls(api, 'POST', `${AUDIT}/a2/redact`, 1))[0].json).toEqual({ reason: 'Mask payload' });
    await ackMessage('Redacted');
  });

  // 2026-10-22 (P1 follow-up, 54f23fc): the API refuses to redact a row already
  // redacted (409 ALREADY_REDACTED) or any record of an audit-trail change (409
  // META_AUDIT_IMMUTABLE, the same five actions it refuses to edit), and refuses
  // to edit either. The tab must not offer what the server refuses; Delete stays.
  it('Edit and Redact are not offered on a redacted row or a record of an audit-trail change; Delete stays', async () => {
    const REDACTED = { id: 'a4', timestamp: '2026-07-05T09:00:00.000Z', action: 'FILTER_CREATED', userId: 'sa', targetType: 'FILTER', redactedAt: '2026-07-06T00:00:00.000Z' };
    const META = ['AUDIT_RECORD_UPDATED', 'AUDIT_RECORD_DELETED', 'AUDIT_RECORDS_BULK_DELETED', 'AUDIT_RECORD_REDACTED', 'AUDIT_RECORDS_BULK_REDACTED']
      .map((action, i) => ({ id: `m${i}`, timestamp: `2026-07-05T1${i}:00:00.000Z`, action, userId: 'sa', targetType: 'audit_trail' }));
    const api = renderFdm(routes([A1, REDACTED, ...META]));
    await openTab('Audit Trail');
    await screen.findByText('USER_CREATED');
    for (const action of ['FILTER_CREATED', ...META.map((m) => m.action)]) {
      const r = row(action);
      expect(within(r).queryByRole('button', { name: 'Redact' }), action).toBeNull();
      expect(within(r).queryByRole('button', { name: 'Edit' }), action).toBeNull();
      expect(within(r).getByRole('button', { name: 'Delete' }), action).toBeInTheDocument();
    }
    expect(within(row('USER_CREATED')).getByRole('button', { name: 'Redact' })).toBeInTheDocument();
    expect(within(row('USER_CREATED')).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(api.unmatched).toEqual([]);
  });
});

// 2026-12-02 (A14): planned date and window are DATE columns (UTC midnight). The
// card printed them with formatDateTime ("05:30" in India, the day before in New
// York) and the edit box seeded an instant read in the configured zone.
describe('PM Entries tab — DATE columns west of UTC', () => {
  let restore: () => void = () => {};
  beforeEach(() => { restore = pinTimeZone('America/New_York'); });
  afterEach(() => restore());

  it('New York: the card and the edit box keep the stored day; saving unchanged sends the same day', async () => {
    const api = renderFdm([
      { path: '/api/config/datetime/current', body: { dateFormat: 'MM/DD/YYYY', timeFormat: '24-hour', timezone: 'America/New_York' } },
      { path: PM, body: { data: [PM1] } },
      { method: 'PUT', path: `${PM}/pm1`, body: {} },
    ]);
    await openTab('PM Entries');
    const card = (await screen.findByText('03/10/2026')).closest('div.group') as HTMLElement;
    expect(card).toHaveTextContent('Planned: 03/10/2026');
    expect(card).toHaveTextContent('Window: 03/01/2026 - 03/20/2026');
    expect(card).not.toHaveTextContent('03/09/2026');
    await click(within(card).getByRole('button', { name: /Edit/ }));
    const dlg = modal('Edit PM Entry');
    expect(field(dlg, 'Planned Date').dataset.value).toBe('2026-03-10');
    expect(field(dlg, 'Window Start').dataset.value).toBe('2026-03-01');
    typeReason(dlg, 'Notes only change');
    await click(within(dlg).getByRole('button', { name: 'Save Changes' }));
    const [put] = await waitForCalls(api, 'PUT', `${PM}/pm1`, 1);
    expect(put.json).toMatchObject({ plannedDate: '2026-03-10', windowStart: '2026-03-01', windowEnd: '2026-03-20' });
  });

  it('New York: a 1 January visit is titled with its own year, not the year before', async () => {
    const jan = { ...PM1, id: 'pmj', month: 1, plannedDate: '2027-01-01T00:00:00.000Z', windowStart: '2026-12-25T00:00:00.000Z', windowEnd: '2027-01-08T00:00:00.000Z' };
    renderFdm([
      { path: '/api/config/datetime/current', body: { dateFormat: 'MM/DD/YYYY', timeFormat: '24-hour', timezone: 'America/New_York' } },
      { path: PM, body: { data: [jan] } },
    ]);
    await openTab('PM Entries');
    const card = (await screen.findByText('01/01/2027')).closest('div.group') as HTMLElement;
    await click(within(card).getByRole('button', { name: /Edit/ }));
    const dlg = modal('Edit PM Entry');
    expect(dlg).toHaveTextContent('Jan 2027');
    expect(dlg).not.toHaveTextContent('Jan 2026');
    expect(field(dlg, 'Planned Date').dataset.value).toBe('2027-01-01');
  });
});
