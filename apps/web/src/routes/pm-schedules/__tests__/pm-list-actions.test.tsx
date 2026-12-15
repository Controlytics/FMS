/**
 * PM Schedules list — New Schedule, Delete schedule, Upload, Template and
 * Export, through the page harness. Coverage campaign 2026-10-21.
 *
 * Business rules exercised:
 *  - New Schedule ADDS one visit (POST /visits) and never touches an existing
 *    one (D-OPS-10, operator decision 2026-10-22);
 *  - `.xls` uploads are refused (`.csv` / `.xlsx` only) — the server's message
 *    reaches the operator;
 *  - an upload widens the date range to show what it imported;
 *  - every export is signed + logged BEFORE the file is produced.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within, configure } from '@testing-library/react';
import { renderPage, type MockRequest, signedInBearer } from '@/test-utils/page-harness';
import { usePageTestLifecycle, passReauth, expectSigned, allowConsoleError } from '../../filter-management/__tests__/fm-test-kit';
import { fakeReport } from '../../cleaning-cycles/__tests__/cycles-fixtures';

let report = fakeReport();
vi.mock('@/lib/pdf-report', () => ({ createReport: vi.fn(async () => report) }));
import { createReport } from '@/lib/pdf-report';
import { PmScheduleListPage } from '../index';
import { pmApi, entry, day, shown, okDialog, rowWith, giveReason, Y, M, MM, WF_OFF, EDITOR, SA, VIEWER, type PmRouteOpts } from './pm-kit';

usePageTestLifecycle();
configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 30000 });
beforeEach(() => { report = fakeReport(); vi.mocked(createReport).mockClear(); });

function open(user: any, o: PmRouteOpts = {}) {
  const api = pmApi(o);
  renderPage(<PmScheduleListPage />, { user, api });
  return api;
}
const reauthReady = (api: ReturnType<typeof pmApi>) =>
  waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
const entryYears = (api: ReturnType<typeof pmApi>) =>
  api.calls('GET', '/api/pm-schedules/entries').filter((r) => !r.query.get('page')).map((r) => r.query.get('year'));
const anchorDownloads = () => (vi.mocked(HTMLAnchorElement.prototype.click).mock.contexts as HTMLAnchorElement[]).map((a) => a.download);

// ─── New Schedule ────────────────────────────────────────────────────────────
const createDlg = () => screen.getByRole('heading', { name: 'New PM Schedule' }).closest('.max-w-md') as HTMLElement;
// 2026-12-01: adding a visit says why (mandatory, >= 3 characters after trimming).
const CREATE_REASON = 'monthly PM due';
/** `reason: null` leaves the reason box as it is. */
function fillCreate(ahuId: string, date: string, tol?: string, reason: string | null = CREATE_REASON) {
  const dlg = createDlg();
  fireEvent.change(within(dlg).getByLabelText('AHU'), { target: { value: ahuId } });
  fireEvent.change(within(dlg).getByLabelText('Date'), { target: { value: date } });
  if (tol !== undefined) fireEvent.change(within(dlg).getByLabelText('Tolerance days'), { target: { value: tol } });
  if (reason !== null) giveReason('pm-create-reason', reason);
}

describe('PM list — New Schedule adds ONE visit (D-OPS-10)', () => {
  /** The server's answer to POST /visits, echoing the approval state it gave the visit. */
  const visitRoute = (approvalStatus = 'APPROVED', extra: Record<string, unknown> = {}) => ({
    method: 'POST', path: '/api/pm-schedules/visits', status: 201,
    body: (req: MockRequest) => ({ scheduleId: 's9', scheduleCreated: false, qnn: 'QN-1', entry: { id: 'n1', ...req.json, approvalStatus }, ...extra }),
  });
  const visits = (api: ReturnType<typeof pmApi>) => api.calls('POST', '/api/pm-schedules/visits');

  it('posts the AHU, date and tolerance to /visits and names the date and status in the toast', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], wf: WF_OFF, extra: [visitRoute('PENDING')] });
    fireEvent.click(await screen.findByRole('button', { name: 'New Schedule' }));
    expect(createDlg()).toHaveTextContent('Adds one PM visit for the selected AHU on the chosen date');
    expect(createDlg()).toHaveTextContent('Existing visits are not changed');
    const add = within(createDlg()).getByRole('button', { name: 'Add visit' });
    expect(add).toBeDisabled();
    expect(within(createDlg()).getByRole('option', { name: 'AHU-02' })).toBeInTheDocument();
    // A reason alone is not enough: the AHU and the date are needed too.
    giveReason('pm-create-reason', CREATE_REASON);
    expect(add).toBeDisabled();
    giveReason('pm-create-reason', '');
    fillCreate('ahu-2', `${Y}-${MM}-25`, '3', null);
    // 2026-12-01: ...and so is the reason: AHU + date alone, or 2 characters after trimming, keep it off.
    expect(add).toBeDisabled();
    giveReason('pm-create-reason', '  ab  ');
    expect(add).toBeDisabled();
    giveReason('pm-create-reason', `  ${CREATE_REASON}  `);
    expect(add).toBeEnabled();
    fireEvent.click(add);
    await okDialog('Visit added', `Visit on ${Y}-${MM}-25 added to AHU-02 — pending approval.`);
    // 2026-12-01: the body carries the reason, trimmed.
    expect(visits(api)[0].json).toEqual({ entityId: 'ahu-2', plannedDate: `${Y}-${MM}-25`, toleranceDays: 3, reason: CREATE_REASON });
    // Nothing else is read or written: no "existing schedule" lookup, no create of a whole schedule, no edit.
    expect(api.calls('GET', /^\/api\/pm-schedules\/ahu-/)).toHaveLength(0);
    expect(api.calls('POST', '/api/pm-schedules')).toHaveLength(0);
    expect(api.calls('PUT', /\/edit$/)).toHaveLength(0);
    expect(screen.queryByRole('heading', { name: 'New PM Schedule' })).toBeNull();
  });

  it('an AHU that already has visits gets a second one — never an "overwrite" of its first visit', async () => {
    const api = open(EDITOR, { entries: [entry('e1'), entry('e2', { plannedDate: day(12) })], extra: [visitRoute('PENDING_REVIEW')] });
    fireEvent.click(await screen.findByRole('button', { name: 'New Schedule' }));
    // Default tolerance (7) is sent when the operator leaves it.
    fillCreate('ahu-1', `${Y}-09-14`);
    fireEvent.click(within(createDlg()).getByRole('button', { name: 'Add visit' }));
    // Workflow ON (the kit default): the visit waits for the configured reviewer.
    await okDialog('Visit added', `Visit on ${Y}-09-14 added to AHU-01 — pending review by MANAGER.`);
    // 2026-12-01: the reason rides along.
    expect(visits(api)[0].json).toEqual({ entityId: 'ahu-1', plannedDate: `${Y}-09-14`, toleranceDays: 7, reason: CREATE_REASON });
    expect(screen.queryByRole('heading', { name: /already exists|awaiting review/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Overwrite' })).toBeNull();
    expect(api.calls('PUT', /\/edit$/)).toHaveLength(0);
  });

  it('a Super Admin with the workflow off: the toast says the visit is approved; a review role left blank is not named', async () => {
    open(SA, { wf: WF_OFF, entries: [entry('e1')], extra: [visitRoute('APPROVED')] });
    fireEvent.click(await screen.findByRole('button', { name: 'New Schedule' }));
    fillCreate('ahu-2', `${Y}-${MM}-25`);
    fireEvent.click(within(createDlg()).getByRole('button', { name: 'Add visit' }));
    await okDialog('Visit added', `Visit on ${Y}-${MM}-25 added to AHU-02 — approved.`);
  });

  it('pending review with no review role configured says just "pending review"', async () => {
    open(EDITOR, { wf: { workflowEnabled: true, reviewRole: '', approvalRole: '' }, entries: [entry('e1')], extra: [visitRoute('PENDING_REVIEW')] });
    fireEvent.click(await screen.findByRole('button', { name: 'New Schedule' }));
    fillCreate('ahu-2', `${Y}-${MM}-25`);
    fireEvent.click(within(createDlg()).getByRole('button', { name: 'Add visit' }));
    await okDialog('Visit added', `Visit on ${Y}-${MM}-25 added to AHU-02 — pending review.`);
  });

  it('a date already scheduled (409 PM_VISIT_EXISTS) or an overlapping one (409 PM_VISIT_OVERLAP) is reported; the dialog stays for a new date', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], extra: [
      { method: 'POST', path: '/api/pm-schedules/visits', status: 409, times: 1, body: { error: 'PM_VISIT_EXISTS', message: `AHU-01 already has a visit on ${Y}-${MM}-15 in the ${Y} schedule.` } },
      { method: 'POST', path: '/api/pm-schedules/visits', status: 409, times: 1, body: { error: 'PM_VISIT_OVERLAP', message: 'This visit cannot be scheduled here.' } },
      { method: 'POST', path: '/api/pm-schedules/visits', status: 500, body: {} },
    ] });
    fireEvent.click(await screen.findByRole('button', { name: 'New Schedule' }));
    fillCreate('ahu-1', `${Y}-${MM}-15`);
    fireEvent.click(within(createDlg()).getByRole('button', { name: 'Add visit' }));
    await okDialog('Error', `AHU-01 already has a visit on ${Y}-${MM}-15`);
    expect(within(createDlg()).getByRole('button', { name: 'Add visit' })).toBeEnabled();
    fillCreate('ahu-1', `${Y}-${MM}-18`);
    fireEvent.click(within(createDlg()).getByRole('button', { name: 'Add visit' }));
    await okDialog('Error', 'This visit cannot be scheduled here.');
    fireEvent.click(within(createDlg()).getByRole('button', { name: 'Add visit' }));
    await okDialog('Error', 'Request failed: 500');
    expect(visits(api)).toHaveLength(3);
  });

  it('with CREATE_PM_SCHEDULE re-auth on, the visit is signed', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], reauthActions: ['CREATE_PM_SCHEDULE'], extra: [visitRoute('PENDING_REVIEW')] });
    await reauthReady(api);
    fireEvent.click(await screen.findByRole('button', { name: 'New Schedule' }));
    fillCreate('ahu-2', `${Y}-${MM}-25`);
    fireEvent.click(within(createDlg()).getByRole('button', { name: 'Add visit' }));
    await passReauth();
    await okDialog('Visit added');
    expectSigned(visits(api)[0]);
  });

  it('no AHUs known: the dialog says how to get one', async () => {
    open(EDITOR, { entries: [entry('e1')], ahus: [] });
    fireEvent.click(await screen.findByRole('button', { name: 'New Schedule' }));
    expect(within(createDlg()).getByText('No AHU instances found. Create an AHU under a Block first.')).toBeInTheDocument();
  });

  it('Cancel and the backdrop close the dialog; a click inside does not', async () => {
    open(EDITOR, { entries: [entry('e1')] });
    fireEvent.click(await screen.findByRole('button', { name: 'New Schedule' }));
    fireEvent.click(within(createDlg()).getByRole('heading', { name: 'New PM Schedule' }));
    expect(screen.getByRole('heading', { name: 'New PM Schedule' })).toBeInTheDocument();
    fireEvent.click(within(createDlg()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('heading', { name: 'New PM Schedule' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New Schedule' }));
    fireEvent.click(createDlg().closest('.fixed') as HTMLElement);
    expect(screen.queryByRole('heading', { name: 'New PM Schedule' })).toBeNull();
  });

  it('without PM_CREATE there is no New Schedule', async () => {
    open(VIEWER, { entries: [entry('e1')] });
    await screen.findAllByRole('link', { name: 'AHU-01' });
    expect(screen.queryByRole('button', { name: 'New Schedule' })).toBeNull();
  });
});

// ─── Delete schedule (Super Admin only) ─────────────────────────────────────
describe('PM list — Delete schedule', () => {
  const delDlg = () => screen.getByRole('heading', { name: 'Delete PM schedule' }).closest('.max-w-md') as HTMLElement;

  it('only a Super Admin gets the per-AHU delete; it DELETEs the schedule and confirms', async () => {
    const api = open(SA, {
      entries: [entry('e1'), entry('e2', { plannedDate: day(12) })],
      extra: [{ method: 'DELETE', path: '/api/pm-schedules/s1', status: 204 }],
    });
    // One delete per AHU group, not per row.
    const btns = await screen.findAllByRole('button', { name: 'Delete schedule for AHU-01' });
    expect(btns).toHaveLength(1);
    fireEvent.click(btns[0]);
    expect(delDlg()).toHaveTextContent('Delete the PM schedule for "AHU-01"? The schedule and all its visits will be removed. Refused while any visit has a PM execution record, a cleaning cycle or a deviation pointing to it, or while a PM execution is in progress.');
    const del = within(delDlg()).getByRole('button', { name: 'Delete schedule' });
    // 2026-12-01: a deletion says why — a change reason, 5+ characters once
    // trimmed, like every other delete (lead decision); 4 are not enough.
    expect(del).toBeDisabled();
    giveReason('pm-delete-reason', '  ab  ');
    expect(del).toBeDisabled();
    giveReason('pm-delete-reason', '  abcd  ');
    expect(del).toBeDisabled();
    expect(delDlg()).toHaveTextContent('1 more character required');
    giveReason('pm-delete-reason', '  duplicate schedule  ');
    expect(del).toBeEnabled();
    fireEvent.click(del);
    await okDialog('Deleted', 'Schedule for "AHU-01" deleted');
    expect(api.calls('DELETE', '/api/pm-schedules/s1')).toHaveLength(1);
    expect(api.calls('DELETE', '/api/pm-schedules/s1')[0].json).toEqual({ reason: 'duplicate schedule' });
    expect(screen.queryByRole('heading', { name: 'Delete PM schedule' })).toBeNull();
  });

  // AZ-10 (operator 2026-12-14, DECISIONS #77): the delete is ALWAYS signed, so it is never in /my-actions. The
  // page sends it, the server answers 401 REAUTH_REQUIRED, the prompt opens and the retry carries the password.
  it('the server asks the password every time: prompt, then the retry carries it and the reason', async () => {
    const api = open(SA, {
      entries: [entry('e1')],
      extra: [
        { method: 'DELETE', path: '/api/pm-schedules/s1', status: 401, times: 1, body: { error: 'REAUTH_REQUIRED', message: 'Re-authentication required', action: 'DELETE_PM_SCHEDULE' } },
        { method: 'DELETE', path: '/api/pm-schedules/s1', status: 204 },
      ],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete schedule for AHU-01' }));
    giveReason('pm-delete-reason', 'duplicate schedule');
    fireEvent.click(within(delDlg()).getByRole('button', { name: 'Delete schedule' }));
    await passReauth();
    await okDialog('Deleted', 'Schedule for "AHU-01" deleted');
    const calls = api.calls('DELETE', '/api/pm-schedules/s1');
    expect(calls).toHaveLength(2);
    expect(calls[1].headers['x-reauth-password']).toBe('Secret@123');
    expect(calls[1].json).toEqual({ reason: 'duplicate schedule', _currentPassword: 'Secret@123' });
  });

  it('a PM in progress blocks the delete with a clear message; other refusals pass through', async () => {
    open(SA, {
      entries: [entry('e1')],
      extra: [
        { method: 'DELETE', path: '/api/pm-schedules/s1', status: 409, times: 1, body: { error: 'IN_PROGRESS', message: 'busy' } },
        { method: 'DELETE', path: '/api/pm-schedules/s1', status: 409, times: 1, body: { error: 'CONFLICT', message: 'An execution is In Progress' } },
        { method: 'DELETE', path: '/api/pm-schedules/s1', status: 500, body: {} },
      ],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete schedule for AHU-01' }));
    giveReason('pm-delete-reason', 'duplicate schedule'); // required since 2026-12-01; kept across the refusals
    fireEvent.click(within(delDlg()).getByRole('button', { name: 'Delete schedule' }));
    await okDialog('Error', 'Cannot delete — "AHU-01" has a PM execution in progress. Wait for it to complete.');
    fireEvent.click(within(delDlg()).getByRole('button', { name: 'Delete schedule' }));
    await okDialog('Error', 'Cannot delete — "AHU-01" has a PM execution in progress.');
    fireEvent.click(within(delDlg()).getByRole('button', { name: 'Delete schedule' }));
    await okDialog('Error', 'Request failed: 500');
  });

  it('DB-12: a schedule whose visits have history is refused (409 HAS_HISTORY); the message is shown as sent', async () => {
    const message = 'The 2026 PM schedule of "AHU-01" cannot be deleted — its visits still have 2 PM execution records. History must not point to a record that no longer exists.';
    open(SA, {
      entries: [entry('e1')],
      extra: [{ method: 'DELETE', path: '/api/pm-schedules/s1', status: 409, body: { error: 'HAS_HISTORY', message, blockers: { pmExecutions: 2 } } }],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete schedule for AHU-01' }));
    giveReason('pm-delete-reason', 'duplicate schedule');
    fireEvent.click(within(delDlg()).getByRole('button', { name: 'Delete schedule' }));
    await okDialog('Error', message);
  });

  it('Cancel and the backdrop close the confirmation with nothing deleted', async () => {
    const api = open(SA, { entries: [entry('e1')] });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete schedule for AHU-01' }));
    fireEvent.click(within(delDlg()).getByRole('heading', { name: 'Delete PM schedule' }));
    fireEvent.click(within(delDlg()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('heading', { name: 'Delete PM schedule' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete schedule for AHU-01' }));
    fireEvent.click(delDlg().closest('.fixed') as HTMLElement);
    expect(screen.queryByRole('heading', { name: 'Delete PM schedule' })).toBeNull();
    expect(api.calls('DELETE', /pm-schedules/)).toHaveLength(0);
  });
});

// ─── Upload ─────────────────────────────────────────────────────────────────
const csv = (name: string, content: string) => {
  const f = new File([content], name, { type: 'text/csv' });
  if (typeof (f as any).text !== 'function') (f as any).text = async () => content;
  return f;
};
const fileInput = () => document.querySelector('input[type="file"]') as HTMLInputElement;
const choose = (f: File) => fireEvent.change(fileInput(), { target: { files: [f] } });
const uploadDlg = () => screen.getByRole('heading', { name: 'Upload PM Schedule' }).closest('.max-w-2xl') as HTMLElement;
// 2026-12-01: an upload says why, BEFORE a file is chosen (choosing uploads at once).
const UPLOAD_REASON = 'annual plan';
const giveUploadReason = (text = UPLOAD_REASON) => giveReason('pm-upload-reason', text);
const OK_UPLOAD = (plannedDates: string[], skipped: any[] = []) => ({
  method: 'POST', path: '/api/pm-schedules/upload',
  body: {
    imported: plannedDates.length, skipped: skipped.length,
    details: { imported: plannedDates.map((d, i) => ({ row: i + 2, ahuName: 'AHU-01', plannedDate: d, scheduleId: 's1', entryId: `n${i}` })), skipped },
  },
});

describe('PM list — Upload', () => {
  it('a CSV with future dates uploads straight away; the result lists errors; the range widens to show it', async () => {
    const api = open(EDITOR, {
      entries: [entry('e1')],
      extra: [OK_UPLOAD([`${Y - 1}-06-01`, `${Y + 1}-02-10`], [{ row: 4, reason: 'Unknown AHU: AHU-99' }])],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    expect(uploadDlg()).toHaveTextContent('CSV or XLSX • max 5 MB • entries go to review by MANAGER, then approval by QA');
    expect(uploadDlg()).toHaveTextContent('Accepts .csv, .xlsx');
    expect(fileInput()).toHaveAttribute('accept', '.csv,.xlsx');
    giveUploadReason(`  ${UPLOAD_REASON}  `);
    choose(csv('pm.csv', `# comment\nahu_name,scheduled_date\nAHU-01,${Y + 1}-02-10\n,\n`));
    expect(await within(uploadDlg()).findByText('Imported (pending review by MANAGER)')).toBeInTheDocument();
    expect(uploadDlg()).toHaveTextContent('Validation result — processed 3 rows');
    expect(uploadDlg()).toHaveTextContent('Row 4 — Unknown AHU: AHU-99');
    const [up] = api.calls('POST', '/api/pm-schedules/upload');
    expect(up.headers.authorization).toBe(signedInBearer());
    expect(up.headers['x-reauth-password']).toBeUndefined();
    // 2026-12-01: the trimmed reason is the first multipart field, ahead of the file (the server reads fields before it).
    expect(Array.from(up.form!.keys())).toEqual(['reason', 'file']);
    expect(up.form!.get('reason')).toBe(UPLOAD_REASON);
    // The table now covers the uploaded span: last year through next year.
    await waitFor(() => expect(entryYears(api)).toEqual(expect.arrayContaining([String(Y - 1), String(Y), String(Y + 1)])));
    expect(screen.getByLabelText('PM schedule from date')).toHaveValue(`${Y - 1}-06-01`);
    expect(screen.getByLabelText('PM schedule to date')).toHaveValue(`${Y + 1}-02-10`);
    // Upload Another resets to the drop zone AND clears the reason: each file is
    // a separate upload and states its own (lead decision 2026-12-01).
    fireEvent.click(within(uploadDlg()).getByRole('button', { name: 'Upload Another' }));
    expect(screen.getByTestId('pm-upload-reason')).toHaveValue('');
    expect(within(uploadDlg()).getByText('Give a reason first')).toBeInTheDocument();
    giveUploadReason('second file: corrected dates');
    expect(within(uploadDlg()).getByText('Drag and drop or click to choose')).toBeInTheDocument();
    fireEvent.click(within(uploadDlg()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('heading', { name: 'Upload PM Schedule' })).toBeNull();
  });

  it('an upload resets a narrowed status tab to All so the new rows are visible', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], extra: [OK_UPLOAD([`${Y}-${MM}-12`])] });
    await screen.findAllByRole('link', { name: 'AHU-01' });
    fireEvent.click(screen.getByRole('button', { name: /^Rejected/ }));
    expect(await screen.findByText('No schedule entries found')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Upload Schedule' }));
    giveUploadReason();
    choose(new File(['x'], 'pm.xlsx'));
    await within(uploadDlg()).findByText('Imported (pending review by MANAGER)');
    fireEvent.click(within(uploadDlg()).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('heading', { name: 'Upload PM Schedule' })).toBeNull();
    // Back on All: the approved row the Rejected tab hid is listed again.
    expect(await screen.findByText(shown(15))).toBeInTheDocument();
    expect(api.calls('POST', '/api/pm-schedules/upload')).toHaveLength(1);
  });

  it('past dates are listed for confirmation first: Cancel uploads nothing, Proceed Anyway uploads', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], extra: [OK_UPLOAD([])] });
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    const content = 'ahu_name,scheduled_date\nAHU-01,2020-01-05\nAHU-02,05/01/2020\nAHU-03,someday\nAHU-04,2999-01-01\n';
    giveUploadReason();
    choose(csv('old.csv', content));
    const warn = (await screen.findByRole('heading', { name: 'Past Dates Detected' })).closest('.max-w-md') as HTMLElement;
    expect(within(warn).getByText('AHU-01').nextSibling).toHaveTextContent('2020-01-05');
    expect(within(warn).getByText('AHU-02').nextSibling).toHaveTextContent('05/01/2020');
    expect(within(warn).queryByText('AHU-03')).toBeNull();
    expect(within(warn).queryByText('AHU-04')).toBeNull();
    fireEvent.click(within(warn).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('heading', { name: 'Past Dates Detected' })).toBeNull();
    expect(api.calls('POST', '/api/pm-schedules/upload')).toHaveLength(0);

    choose(csv('old.csv', content));
    fireEvent.click(await screen.findByRole('button', { name: 'Proceed Anyway' }));
    await within(uploadDlg()).findByText('Imported (pending review by MANAGER)');
    expect(uploadDlg()).toHaveTextContent('All rows passed validation — no errors.');
    expect(api.calls('POST', '/api/pm-schedules/upload')).toHaveLength(1);
    // The reason given before the warning is the one uploaded (2026-12-01).
    expect(api.calls('POST', '/api/pm-schedules/upload')[0].form!.get('reason')).toBe(UPLOAD_REASON);
  });

  it('past-date detection reads every header spelling the template has used', async () => {
    open(EDITOR, { entries: [entry('e1')] });
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    giveUploadReason();
    for (const [head, row] of [
      ['ahuName,scheduledDate', 'AHU-A,2020-02-02'],
      ['AHU,date', 'AHU-B,2020/03/03'],
      ['AHU Name,Scheduled Date', 'AHU-C,04-04-2020'],
    ]) {
      choose(csv(`${head}.csv`, `${head}\n${row}\n`));
      const warn = (await screen.findByRole('heading', { name: 'Past Dates Detected' })).closest('.max-w-md') as HTMLElement;
      expect(warn).toHaveTextContent(row.split(',')[0]);
      expect(warn).toHaveTextContent(row.split(',')[1]);
      fireEvent.click(within(warn).getByRole('button', { name: 'Cancel' }));
    }
  });

  it('a CSV with only a header, or one that cannot be read, goes to the server unchecked', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], extra: [OK_UPLOAD([])] });
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    giveUploadReason();
    choose(csv('h.csv', 'ahu_name,scheduled_date\n'));
    await within(uploadDlg()).findByText('Imported (pending review by MANAGER)');
    fireEvent.click(within(uploadDlg()).getByRole('button', { name: 'Upload Another' }));
    giveUploadReason(); // Upload Another clears it: each file states its own (2026-12-01)
    const broken = csv('b.csv', 'x');
    (broken as any).text = () => Promise.reject(new Error('unreadable'));
    choose(broken);
    await within(uploadDlg()).findByText('Imported (pending review by MANAGER)');
    expect(api.calls('POST', '/api/pm-schedules/upload')).toHaveLength(2);
  });

  it('.xls is refused with the server\'s instruction to save as .xlsx or .csv', async () => {
    open(EDITOR, {
      entries: [entry('e1')],
      extra: [{ method: 'POST', path: '/api/pm-schedules/upload', status: 400, body: { error: 'INVALID_FILE_TYPE', message: 'Old Excel .xls files cannot be read. Save the file as Excel Workbook (.xlsx) or as .csv and upload it again.' } }],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    giveUploadReason();
    // The picker filters .xls out, but drag-and-drop does not: the server is the guard.
    const zone = within(uploadDlg()).getByText('Drag and drop or click to choose').parentElement as HTMLElement;
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'legacy.xls')] } });
    expect(await within(uploadDlg()).findByText(/Old Excel \.xls files cannot be read/)).toBeInTheDocument();
    expect(within(uploadDlg()).queryByText('Imported (pending review by MANAGER)')).toBeNull();
  });

  it('a refusal without a message names the HTTP status', async () => {
    open(EDITOR, { entries: [entry('e1')], extra: [{ method: 'POST', path: '/api/pm-schedules/upload', status: 413, body: {} }] });
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    giveUploadReason();
    choose(new File(['x'], 'big.xlsx'));
    expect(await within(uploadDlg()).findByText('Upload failed (HTTP 413)')).toBeInTheDocument();
  });

  it('drag over / leave / drop drive the drop zone; a drop with no file does nothing; a click opens the picker', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], extra: [OK_UPLOAD([])] });
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    giveUploadReason();
    const zone = within(uploadDlg()).getByText('Drag and drop or click to choose').parentElement as HTMLElement;
    fireEvent.dragOver(zone);
    expect(within(zone).getByText('Drop the file here')).toBeInTheDocument();
    fireEvent.dragLeave(zone);
    expect(within(zone).getByText('Drag and drop or click to choose')).toBeInTheDocument();
    fireEvent.drop(zone, { dataTransfer: { files: [] } });
    expect(api.calls('POST', '/api/pm-schedules/upload')).toHaveLength(0);
    const pick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    fireEvent.click(zone);
    expect(pick).toHaveBeenCalled();
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'pm.xlsx')] } });
    await within(uploadDlg()).findByText('Imported (pending review by MANAGER)');
  });

  it('a Super Admin upload with the workflow off says the rows are approved directly; the upload is signed when its row is on', async () => {
    const api = open(SA, { wf: WF_OFF, entries: [entry('e1')], reauthActions: ['UPLOAD_PM_SCHEDULES'], extra: [OK_UPLOAD([])] });
    await reauthReady(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    expect(uploadDlg()).toHaveTextContent('entries you upload are approved directly');
    giveUploadReason();
    choose(new File(['x'], 'pm.xlsx'));
    await passReauth();
    await within(uploadDlg()).findByText('Imported (approved)');
    expect(api.calls('POST', '/api/pm-schedules/upload')[0].headers['x-reauth-password']).toBe('Secret@123');
  });

  it('cancelling the upload password prompt uploads nothing and leaves the drop zone usable', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], reauthActions: ['UPLOAD_PM_SCHEDULES'] });
    await reauthReady(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    giveUploadReason();
    choose(new File(['x'], 'pm.xlsx'));
    await screen.findByPlaceholderText('Enter your password');
    const box = screen.getByText('Confirm Your Identity').closest('.relative') as HTMLElement;
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel' }));
    // A dismissed prompt is not an error: the drop zone comes back with no message (D-OPS-8).
    expect(await within(uploadDlg()).findByText('Drag and drop or click to choose')).toBeInTheDocument();
    expect(within(uploadDlg()).queryByText(/Cancelled/)).toBeNull();
    expect(api.calls('POST', '/api/pm-schedules/upload')).toHaveLength(0);
  });

  it('a wrong upload password keeps the prompt open (F3 regression: the upload error carries .error)', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], reauthActions: ['UPLOAD_PM_SCHEDULES'], extra: [
      { method: 'POST', path: '/api/pm-schedules/upload', status: 401, times: 1, body: { error: 'REAUTH_FAILED', message: 'Incorrect password' } },
      OK_UPLOAD([]),
    ] });
    await reauthReady(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    giveUploadReason();
    choose(new File(['x'], 'pm.xlsx'));
    await passReauth('wrong');
    expect(await screen.findByText('Incorrect password. Please try again.')).toBeInTheDocument();
    expect(within(uploadDlg()).queryByText('Incorrect password')).toBeNull();
    await passReauth('Secret@123');
    await within(uploadDlg()).findByText('Imported (pending review by MANAGER)');
    const posts = api.calls('POST', '/api/pm-schedules/upload');
    expect(posts.map((p) => p.headers['x-reauth-password'])).toEqual(['wrong', 'Secret@123']);
    expect(posts[1].form?.get('file')).toBeInstanceOf(File);
    // The retry carries the same reason (2026-12-01: read once, before the callback can run twice).
    expect(posts.map((p) => p.form?.get('reason'))).toEqual([UPLOAD_REASON, UPLOAD_REASON]);
  });

  it('a server that demands re-auth the config did not (stale) gets the prompt retroactively', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], extra: [
      { method: 'POST', path: '/api/pm-schedules/upload', status: 401, times: 1, body: { error: 'REAUTH_REQUIRED', message: 'Re-authentication required' } },
      OK_UPLOAD([]),
    ] });
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    giveUploadReason();
    choose(new File(['x'], 'pm.xlsx'));
    await passReauth();
    await within(uploadDlg()).findByText('Imported (pending review by MANAGER)');
    expect(api.calls('POST', '/api/pm-schedules/upload')[1].headers['x-reauth-password']).toBe('Secret@123');
  });

  it('2026-12-01: until a reason is given the drop zone reads "Give a reason first" and no file is uploaded', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], extra: [OK_UPLOAD([])] });
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    const zone = within(uploadDlg()).getByRole('button', { name: /Give a reason first/ });
    expect(zone).toHaveAttribute('aria-disabled', 'true');
    expect(within(uploadDlg()).queryByText('Drag and drop or click to choose')).toBeNull();
    expect(fileInput()).toBeDisabled();
    // Click opens no chooser; a drop and a chosen file send nothing.
    const pick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    fireEvent.click(zone);
    expect(pick).not.toHaveBeenCalled();
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'dropped.xlsx')] } });
    choose(new File(['x'], 'chosen.xlsx'));
    // Two characters after trimming are still not a reason.
    giveUploadReason('  ab  ');
    expect(zone).toHaveTextContent('Give a reason first');
    expect(zone).toHaveAttribute('aria-disabled', 'true');
    choose(new File(['x'], 'short-reason.xlsx'));
    expect(api.calls('POST', '/api/pm-schedules/upload')).toHaveLength(0);
    // A valid reason unlocks the zone, and only the file chosen after it is uploaded.
    giveUploadReason();
    expect(zone).toHaveTextContent('Drag and drop or click to choose');
    expect(zone).not.toHaveAttribute('aria-disabled');
    expect(fileInput()).toBeEnabled();
    choose(new File(['x'], 'pm.xlsx'));
    await within(uploadDlg()).findByText('Imported (pending review by MANAGER)');
    const posts = api.calls('POST', '/api/pm-schedules/upload');
    expect(posts).toHaveLength(1);
    expect((posts[0].form!.get('file') as File).name).toBe('pm.xlsx');
    expect(posts[0].form!.get('reason')).toBe(UPLOAD_REASON);
  });

  it('a viewer gets neither Upload nor Template', async () => {
    open(VIEWER, { entries: [entry('e1')] });
    await screen.findAllByRole('link', { name: 'AHU-01' });
    expect(screen.queryByRole('button', { name: 'Upload Schedule' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Template' })).toBeNull();
  });
});

// ─── Template ───────────────────────────────────────────────────────────────
describe('PM list — Template download', () => {
  it('downloads the CSV template with the session token', async () => {
    const api = open(EDITOR, { entries: [entry('e1')], extra: [{ path: '/api/pm-schedules/template.csv', body: 'ahu_name,scheduled_date' }] });
    fireEvent.click(await screen.findByRole('button', { name: 'Template' }));
    await waitFor(() => expect(anchorDownloads()).toContain('pm-schedule-template.csv'));
    expect(api.calls('GET', '/api/pm-schedules/template.csv')[0].headers.authorization).toBe(signedInBearer());
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });

  it('a failed template download is reported as an error, not left inside the upload dialog', async () => {
    open(EDITOR, { entries: [entry('e1')], extra: [{ path: '/api/pm-schedules/template.csv', status: 500, body: {} }] });
    fireEvent.click(await screen.findByRole('button', { name: 'Upload Schedule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Template' }));
    await okDialog('Template download failed', 'HTTP 500');
    expect(within(uploadDlg()).queryByText(/Failed to download template/)).toBeNull();
  });
});

// ─── Export ─────────────────────────────────────────────────────────────────
const exportAs = async (fmt: 'PDF' | 'Excel') => {
  fireEvent.click(await screen.findByRole('button', { name: /^Export$/ }));
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`Export as ${fmt}`) }));
};

describe('PM list — Export', () => {
  it('PDF: reads every entry of the year, logs the export, then saves a landscape table with the approval trail', async () => {
    const api = open(VIEWER, {
      entries: [
        entry('e1', { reviewedByName: 'mgr1', approvalRemarks: null, reviewRemarks: 'looked fine' }),
        entry('e2', { approvalStatus: 'WEIRD', month: undefined, plannedDate: day(12), toleranceDays: undefined, submittedByName: null, approvedByName: null, ahuName: null }),
      ],
    });
    await screen.findAllByRole('link', { name: 'AHU-01' });
    await exportAs('PDF');
    await waitFor(() => expect(report.save).toHaveBeenCalled());
    expect(vi.mocked(createReport).mock.calls[0][0]).toMatchObject({ reportKey: 'pm-schedule', title: `PM Schedule ${Y}`, subtitle: 'Total: 2 entries', orientation: 'landscape' });
    const [table] = report.tables();
    // 2026-12-01: one "Remarks" column became three — review, approval / rejection, and a written-off visit's reason.
    expect(table.head).toEqual(['S.No', 'AHU', 'Month', 'Planned', 'Tol', 'Status', 'Uploaded By', 'Reviewed By', 'Approved By', 'Review Remarks', 'Approval / Rejection Remarks', 'Not Performed - Reason']);
    const monthAbbr = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][M - 1];
    // 2026-12-01: the review remarks now sit in their own column, not in the approval one.
    expect(table.body[0]).toEqual(['1', 'AHU-01', monthAbbr, shown(15), '5', 'Approved', 'uploader', 'mgr1', 'qa9', 'looked fine', '-', '-']);
    // Missing fields render as dashes / raw values, never "undefined".
    expect(table.body[1]).toEqual(['2', '-', 'Jan', shown(12), '-', 'WEIRD', '-', '-', '-', '-', '-', '-']);
    const [log] = api.calls('POST', '/api/audit/report-export-log');
    expect(log.json).toMatchObject({ reportType: 'PM Schedule', format: 'PDF', recordCount: 2 });
    expect(log.json.filters).toEqual({ Year: String(Y) }); // the export covers whole years
    expect(report.save.mock.calls[0][0]).toMatch(new RegExp(`^pm-schedule-${Y}_.*\\.pdf$`));
  });

  it('2026-12-01: PDF remarks columns split approval from rejection (with its step) and give a written-off visit its reason', async () => {
    open(VIEWER, {
      entries: [
        entry('ok', { reviewedByName: 'mgr1', reviewRemarks: ' dates fit ', approvalRemarks: '  all good  ' }),
        entry('rr', { approvalStatus: 'REJECTED', plannedDate: day(12), approvedByName: null, approvalRemarks: 'wrong date', rejectionStage: 'REVIEW' }),
        entry('rx', { approvalStatus: 'REJECTED', plannedDate: day(13), approvedByName: null, approvalRemarks: 'no slot', rejectionStage: null }),
        entry('wo', { plannedDate: day(14), skippedAt: day(14), skipReason: ' filter missing ', skippedByName: 'op1' }),
      ],
    });
    await screen.findAllByRole('link', { name: 'AHU-01' });
    // On screen: two remarks columns after "Approved By"; a rejection's remarks stay out of "Approval remarks".
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(heads.slice(heads.indexOf('Approved By'), heads.indexOf('Approved By') + 3)).toEqual(['Approved By', 'Review remarks', 'Approval remarks']);
    const okRow = rowWith(shown(15));
    // 2026-12-03 (D6): who reviewed sits in its own column just before "Approved By"; "--" until someone has.
    expect(heads[heads.indexOf('Approved By') - 1]).toBe('Reviewed By');
    expect(within(okRow).getByTestId('pm-reviewed-by')).toHaveTextContent('mgr1');
    expect(within(rowWith(shown(12))).getByTestId('pm-reviewed-by')).toHaveTextContent(/^--$/);
    expect(within(okRow).getByTestId('pm-review-remarks')).toHaveTextContent('dates fit');
    expect(within(okRow).getByTestId('pm-approval-remarks')).toHaveTextContent('all good');
    expect(within(rowWith(shown(12))).getByTestId('pm-approval-remarks')).toHaveTextContent(/^--$/);
    expect(rowWith(shown(14))).toHaveTextContent(/Not performed: filter missing \(op1, /);
    await exportAs('PDF');
    await waitFor(() => expect(report.save).toHaveBeenCalled());
    const [table] = report.tables();
    expect(table.body.map((r: string[]) => r.slice(9))).toEqual([
      ['dates fit', 'all good', '-'],
      // A rejection's remarks are never shown as an approval; the step is named when known.
      ['-', 'Rejected at review: wrong date', '-'],
      ['-', 'Rejected: no slot', '-'],
      ['-', '-', 'filter missing (op1)'],
    ]);
  });

  it('PDF pages past the server page and spans every year of a cross-year range', async () => {
    const api = open(VIEWER, {
      entries: [entry('e1')],
      exportPages: (req: MockRequest) => (req.query.get('page') === '1'
        ? { data: [entry(`y${req.query.get('year')}`)], total: 2_000_000 }
        : { data: [], total: 2_000_000 }),
    });
    await screen.findAllByRole('link', { name: 'AHU-01' });
    fireEvent.change(screen.getByLabelText('PM schedule from date'), { target: { value: `${Y - 1}-12-01` } });
    await exportAs('PDF');
    await waitFor(() => expect(report.save).toHaveBeenCalled());
    const reads = api.calls('GET', '/api/pm-schedules/entries').filter((r) => r.query.get('page')).map((r) => `${r.query.get('year')}:${r.query.get('page')}`);
    expect(reads).toEqual([`${Y - 1}:1`, `${Y - 1}:2`, `${Y}:1`, `${Y}:2`]);
    expect(vi.mocked(createReport).mock.calls[0][0]).toMatchObject({ title: `PM Schedule ${Y - 1}-${Y}`, subtitle: 'Total: 2 entries' });
  });

  it('nothing to export / over the export limit / a failing build are each reported and nothing is saved', async () => {
    open(VIEWER, { entries: [entry('e1'), entry('e2', { plannedDate: day(12) })], exportLimit: { maxRecords: 1, message: 'Too many: {count} > {max}' }, exportPages: () => ({ data: [] }) });
    await screen.findAllByRole('link', { name: 'AHU-01' });
    await exportAs('PDF');
    await okDialog('Nothing to export', `No PM schedule entries for ${Y}`);
    // Excel checks the loaded list against the limit before anything is fetched.
    await exportAs('Excel');
    await okDialog('Export too large', 'Too many: 2 > 1');
    expect(report.save).not.toHaveBeenCalled();
  });

  it('PDF over the export limit is refused after the read, before any report is built', async () => {
    open(VIEWER, { entries: [entry('e1'), entry('e2', { plannedDate: day(12) })], exportLimit: { maxRecords: 1, message: 'Too many: {count} > {max}' } });
    await screen.findAllByRole('link', { name: 'AHU-01' });
    await exportAs('PDF');
    await okDialog('Export too large', 'Too many: 2 > 1');
    expect(createReport).not.toHaveBeenCalled();
  });

  it('a PDF build failure says "Export failed"', async () => {
    open(VIEWER, { entries: [entry('e1')] });
    await screen.findAllByRole('link', { name: 'AHU-01' });
    vi.mocked(createReport).mockRejectedValueOnce(new Error('font missing'));
    await exportAs('PDF');
    await okDialog('Export failed', 'font missing');
  });

  it('with the export row on, cancelling the prompt exports nothing and shows no error', async () => {
    const api = open(VIEWER, { entries: [entry('e1')], reauthActions: ['EXPORT_PM_SCHEDULE'] });
    await reauthReady(api);
    await screen.findAllByRole('link', { name: 'AHU-01' });
    await exportAs('PDF');
    await screen.findByPlaceholderText('Enter your password');
    const box = screen.getByText('Confirm Your Identity').closest('.relative') as HTMLElement;
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByPlaceholderText('Enter your password')).toBeNull());
    expect(report.save).not.toHaveBeenCalled();
    expect(api.calls('POST', '/api/audit/report-export-log')).toHaveLength(0);
    expect(screen.queryByRole('heading', { name: 'Export failed' })).toBeNull();
    // Same for Excel: no workbook is fetched.
    await exportAs('Excel');
    await screen.findByPlaceholderText('Enter your password');
    fireEvent.click(within(screen.getByText('Confirm Your Identity').closest('.relative') as HTMLElement).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByPlaceholderText('Enter your password')).toBeNull());
    expect(api.calls('GET', '/api/pm-schedules/entries/export.xlsx')).toHaveLength(0);
  });

  it('Excel: one signed password covers the log and the workbook GET; one file per year', async () => {
    const api = open(VIEWER, {
      entries: [entry('e1')], reauthActions: ['EXPORT_PM_SCHEDULE'],
      extra: [{ path: '/api/pm-schedules/entries/export.xlsx', body: { xlsx: true } }],
    });
    await reauthReady(api);
    await screen.findAllByRole('link', { name: 'AHU-01' });
    fireEvent.change(screen.getByLabelText('PM schedule from date'), { target: { value: `${Y - 1}-12-01` } });
    await exportAs('Excel');
    await passReauth();
    await waitFor(() => expect(anchorDownloads()).toEqual(expect.arrayContaining([`pm-schedule-${Y - 1}.xlsx`, `pm-schedule-${Y}.xlsx`])));
    const gets = api.calls('GET', '/api/pm-schedules/entries/export.xlsx');
    expect(gets.map((g) => g.query.get('year'))).toEqual([String(Y - 1), String(Y)]);
    for (const g of gets) {
      expect(g.headers['x-reauth-password']).toBe('Secret@123');
      expect(g.headers.authorization).toBe(signedInBearer());
    }
    const [log] = api.calls('POST', '/api/audit/report-export-log');
    expectSigned(log);
    expect(log.json).toMatchObject({ reportType: 'PM Schedule', format: 'Excel' });
    expect(log.json.filters).toEqual({ Year: `${Y - 1}-${Y}` });
  });

  it('an Excel download the server refuses says "Export failed"', async () => {
    allowConsoleError(/\[SWR Error\]/);
    open(VIEWER, { entries: [entry('e1')], extra: [{ path: '/api/pm-schedules/entries/export.xlsx', status: 500, body: {} }] });
    await screen.findAllByRole('link', { name: 'AHU-01' });
    await exportAs('Excel');
    await okDialog('Export failed', 'HTTP 500');
    expect(anchorDownloads()).toHaveLength(0);
  });
});
