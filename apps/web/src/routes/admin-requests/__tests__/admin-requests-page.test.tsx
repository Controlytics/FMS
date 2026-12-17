import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup, within, act } from '@testing-library/react';
import { mockApi, renderPage, clearGlobalSwrCache, type MockRequest } from '@/test-utils/page-harness';
import { unlabeledControls, captureConsole, reauthActions, commonConfigRoutes, type ConsoleCapture } from '@/routes/users/__tests__/support/page-findings';
import { expectAllControlsNamed } from '@/components/__tests__/support/a11y';
import { AdminRequestsPage } from '../index';

/**
 * Admin Requests queue, end to end through the real SWR -> apiClient -> fetch
 * path with the real useAuth/useCan/useReauth. Complements the two older
 * suites in this folder (which mock swr) with request-level assertions.
 */

const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const REQS = () => [
  { id: 'r1', requestType: 'CREATE_USER', status: 'PENDING', requesterName: 'alice', requesterEmployeeId: 'E-100', requesterEmail: 'alice@plant.local',
    requestedAt: ago(20_000), remarks: 'New joiner', requestData: { username: '', fullName: 'Alice Smith', email: 'alice@plant.local', department: '', requestedRole: 'OPERATOR' } },
  { id: 'r2', requestType: 'MODIFY_USER', status: 'APPROVED', requesterName: 'bob', requestedAt: ago(5 * MIN),
    processedAt: ago(2 * MIN), processedBy: 'admin1', adminRemarks: 'Done as asked',
    requestData: { username: '101010', modifyField: 'role', currentRole: 'OPERATOR', newValue: 'SUPERVISOR' } },
  { id: 'r3', requestType: 'UNLOCK', status: 'REJECTED', requesterName: 'carol', requestedAt: ago(3 * 60 * MIN),
    processedAt: ago(60 * MIN), requestData: { username: '101011' } },
  { id: 'r4', requestType: 'FORGOT_PASSWORD', status: 'PENDING', requesterName: 'dave', requestedAt: ago(2 * 24 * 60 * MIN), requestData: { username: '101012' } },
  { id: 'r5', requestType: 'TRANSFER_SITE', status: 'ON_HOLD', requesterName: 'erin', requestedAt: ago(10 * MIN), requestData: { site: 'B' } },
  { id: 'r6', requestType: 'MODIFY_USER', status: 'PENDING', requesterName: 'frank', requestedAt: ago(7 * MIN),
    requestData: { username: '101013', modifyField: 'email', newValue: 'f@x.io' } },
];

const APPROVER = { role: 'ADMIN', permissions: ['ADMIN_REQUEST_APPROVE', 'ADMIN_REQUEST_REJECT'] };

// Page flows run several real round trips; under a loaded machine (other
// agents run vitest in parallel) a few take longer than the 5 s default.
vi.setConfig({ testTimeout: 20_000 });

let con: ConsoleCapture;
beforeEach(() => { con = captureConsole(); });
afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); con.restore(); vi.unstubAllGlobals(); });

function routes(list: unknown[], reauth: string[] = []) {
  return [
    ...commonConfigRoutes(),
    reauthActions(reauth),
    { path: '/api/admin-requests', body: { data: list } },
  ];
}

const row = (re: RegExp) => screen.getByRole('button', { name: re });

describe('Admin Requests — queue', () => {
  it('shows a loader first, then counts, type/status labels and relative times', async () => {
    const api = mockApi(routes(REQS()));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    expect(screen.getByText('Loading requests...')).toBeInTheDocument();

    expect(await screen.findByText('alice')).toBeInTheDocument();
    expect(screen.getByText('3 pending')).toBeInTheDocument();
    // stat cards: All 6, Pending 3, Approved 1, Rejected 1
    const cards = ['All Requests', 'Pending', 'Approved', 'Rejected'].map((l) => screen.getAllByText(l)[0].closest('button')!);
    expect(cards.map((c) => within(c).getByText(/^\d+$/).textContent)).toEqual(['6', '3', '1', '1']);

    expect(screen.getByText('just now')).toBeInTheDocument();
    expect(screen.getByText('5m ago')).toBeInTheDocument();
    expect(screen.getByText('3h ago')).toBeInTheDocument();
    expect(screen.getByText('2d ago')).toBeInTheDocument();
    // a request type / status this page does not know is shown raw, not "undefined"
    expect(screen.getByText('TRANSFER_SITE')).toBeInTheDocument();
    expect(screen.getByText('ON_HOLD')).toBeInTheDocument();
    expect(screen.getByText('E-100')).toBeInTheDocument();
    // pending rows say Review, processed rows say View
    expect(row(/Review Create User request from alice/)).toBeInTheDocument();
    expect(row(/View Modify User request from bob/)).toBeInTheDocument();
    // Operator 2026-12-01: requester and admin remarks are columns of the list itself.
    expect(screen.getByRole('columnheader', { name: 'Requester remarks' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Admin remarks' })).toBeInTheDocument();
    expect(within(row(/Create User request from alice/)).getByText('New joiner')).toHaveAttribute('title', 'New joiner');
    expect(within(row(/Modify User request from bob/)).getByText('Done as asked')).toBeInTheDocument();
    expect(within(row(/Forgot Password request from dave/)).getAllByText('-')).toHaveLength(2);
    expect(api.unmatched).toEqual([]);
  });

  it('a request a week old or older shows the configured date, not "Nd ago" (2026-12-01)', async () => {
    const list = [
      { id: 'o1', requestType: 'UNLOCK', status: 'PENDING', requesterName: 'gina', requestedAt: '2026-03-04T10:00:00.000Z', requestData: { username: '101020' } },
      { id: 'o2', requestType: 'UNLOCK', status: 'PENDING', requesterName: 'hari', requestedAt: ago(6 * 24 * 60 * MIN), requestData: { username: '101021' } },
    ];
    const api = mockApi(routes(list));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    await screen.findByText('gina');
    // commonConfigRoutes: DD/MM/YYYY in UTC.
    expect(within(row(/Unlock Account request from gina/)).getByText('04/03/2026')).toBeInTheDocument();
    expect(within(row(/Unlock Account request from hari/)).getByText('6d ago')).toBeInTheDocument();
    expect(screen.queryByText(/^\d{3,}d ago$/)).toBeNull();
    expect(api.unmatched).toEqual([]);
  });

  it('stat cards filter by status, search matches name or employee ID, and Clear filters resets both', async () => {
    const api = mockApi(routes(REQS()));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    await screen.findByText('alice');

    const approvedCard = screen.getAllByText('Approved')[0].closest('button')!;
    fireEvent.click(approvedCard);
    expect(approvedCard).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('bob')).toBeInTheDocument();
    expect(screen.queryByText('alice')).toBeNull();

    fireEvent.click(screen.getAllByText('All Requests')[0].closest('button')!);
    const search = screen.getByPlaceholderText('Search requester or ID…');
    fireEvent.change(search, { target: { value: 'e-100' } });
    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(screen.queryByText('bob')).toBeNull();

    // the × clears the search (its name says so; the glyph is hidden from screen readers)
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(search).toHaveValue('');
    expect(screen.getByText('bob')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'zzz' } });
    fireEvent.click(screen.getAllByText('Rejected')[0].closest('button')!);
    expect(screen.getByText('No matching requests')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(search).toHaveValue('');
    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(screen.getAllByText('All Requests')[0].closest('button')).toHaveAttribute('aria-pressed', 'true');
  });

  it('an empty queue says so and reports everything processed', async () => {
    const api = mockApi(routes([]));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    expect(await screen.findByText('No requests found')).toBeInTheDocument();
    expect(screen.getByText('All requests have been processed')).toBeInTheDocument();
  });

  it('a 403 names the permission problem and offers no Retry', async () => {
    const api = mockApi([...commonConfigRoutes(), reauthActions(), { path: '/api/admin-requests', status: 403, body: { error: 'FORBIDDEN', message: 'Forbidden' } }]);
    renderPage(<AdminRequestsPage />, { user: { role: 'OPERATOR', permissions: [] }, api });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You do not have permission to view admin requests');
    expect(within(alert).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByText('Request list unavailable')).toBeInTheDocument();
  });

  it('a 500 shows the server message and Retry re-reads the queue', async () => {
    const api = mockApi([...commonConfigRoutes(), reauthActions(), { path: '/api/admin-requests', status: 500, body: { error: 'INTERNAL', message: 'db down' } }]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load admin requests');
    expect(alert).toHaveTextContent('db down');
    const before = api.calls('GET', '/api/admin-requests').length;
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.calls('GET', '/api/admin-requests').length).toBeGreaterThan(before));
  });

  it('pages at the configured size (25 here) and the page-size selector re-slices', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      id: `p${i}`, requestType: 'UNLOCK', status: 'PENDING', requesterName: `user${String(i).padStart(2, '0')}`, requestedAt: ago(MIN), requestData: { username: `u${i}` },
    }));
    // first option and limit agree, so the opening size is 25 under either reading
    const api = mockApi([
      { path: '/api/config/pagination/current', body: { limit: 25, count: 3, options: [25, 50, 100] } },
      ...routes(many),
    ]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    expect(await screen.findByText('user00')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('user24')).toBeInTheDocument());
    expect(screen.queryByText('user25')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('user25')).toBeInTheDocument();
    expect(screen.queryByText('user00')).toBeNull();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '50' } });
    expect(await screen.findByText('user00')).toBeInTheDocument();
    expect(screen.getByText('user29')).toBeInTheDocument();
  });
});

describe('Admin Requests — details panel', () => {
  it('renders each request type\'s details and the processed timeline', async () => {
    const api = mockApi(routes(REQS()));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    await screen.findByText('alice');

    // CREATE_USER: blank username -> auto-generated, blank department -> "-"
    fireEvent.click(row(/Create User request from alice/));
    let panel = screen.getByRole('dialog', { name: 'Create User request from alice' });
    expect(within(panel).getByText('(auto-generated)')).toBeInTheDocument();
    expect(within(panel).getByText('Alice Smith')).toBeInTheDocument();
    expect(within(panel).getByText('OPERATOR')).toBeInTheDocument();
    expect(within(panel).getByText('alice@plant.local', { selector: 'div.text-\\[11px\\]' })).toBeInTheDocument();
    expect(within(panel).getByText("Requester's Reason")).toBeInTheDocument();
    expect(within(panel).getByText('New joiner')).toBeInTheDocument();
    expect(panel).toHaveFocus();
    fireEvent.click(within(panel).getByRole('button', { name: 'Close request details' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    // MODIFY_USER role change: current + new role, approved timeline, processed by, admin notes, no actions
    fireEvent.click(row(/Modify User request from bob/));
    panel = screen.getByRole('dialog', { name: 'Modify User request from bob' });
    expect(within(panel).getByText('Current Role')).toBeInTheDocument();
    expect(within(panel).getByText('SUPERVISOR')).toBeInTheDocument();
    expect(within(panel).getAllByText('Approved').length).toBeGreaterThan(0);
    expect(within(panel).getByText('Processed by')).toBeInTheDocument();
    expect(within(panel).getByText('admin1')).toBeInTheDocument();
    expect(within(panel).getByText('Admin Notes')).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(within(panel).queryByPlaceholderText(/Enter notes/)).toBeNull();
    // the backdrop closes it
    fireEvent.click(panel.previousElementSibling as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();

    // UNLOCK rejected: the timeline says Rejected
    fireEvent.click(row(/Unlock Account request from carol/));
    panel = screen.getByRole('dialog', { name: 'Unlock Account request from carol' });
    expect(within(panel).getByText('101011')).toBeInTheDocument();
    expect(within(panel).getAllByText('Rejected').length).toBe(2); // badge + timeline
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    // MODIFY_USER other field: the generic Modify Field / New Value layout
    fireEvent.click(row(/Modify User request from frank/));
    panel = screen.getByRole('dialog', { name: 'Modify User request from frank' });
    expect(within(panel).getByText('Modify Field')).toBeInTheDocument();
    expect(within(panel).getByText('f@x.io')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Tab' }); // not Escape: stays open
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });

    // unknown type: raw JSON, raw label in the panel header
    fireEvent.click(row(/TRANSFER_SITE request from erin/));
    panel = screen.getByRole('dialog', { name: 'TRANSFER_SITE request from erin' });
    expect(panel.querySelector('pre')).toHaveTextContent('"site": "B"');
    expect(within(panel).getByText('ON_HOLD')).toBeInTheDocument();
  });

  it('Approve and Reject stay disabled until the remark has 3+ characters (trimmed); nothing is sent', async () => {
    const api = mockApi(routes(REQS()));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    const approve = screen.getByRole('button', { name: 'Approve' });
    const reject = screen.getByRole('button', { name: 'Reject' });
    // Operator 2026-12-01: no toast-only check — the buttons are disabled.
    expect(approve).toBeDisabled();
    expect(reject).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: '   ' } });
    expect(approve).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: ' ok ' } });
    expect(approve).toBeDisabled();
    expect(reject).toBeDisabled();
    expect(screen.getByText('1 more character required')).toBeInTheDocument();
    fireEvent.click(approve);
    expect(screen.queryByText('Remarks Required')).toBeNull();
    expect(api.calls('POST', '/api/admin-requests/r4/process')).toHaveLength(0);
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: ' ok! ' } });
    expect(approve).toBeEnabled();
    expect(reject).toBeEnabled();
  });

  it('approving a password reset shows the one-time credentials, copies them, and Escape / Done dismiss', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const api = mockApi([
      { method: 'POST', path: '/api/admin-requests/r4/process', body: { username: '101012', temporaryPassword: 'Tmp@4821', message: 'Password reset' } },
      ...routes(REQS()),
    ]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: '  verified by phone  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    const result = await screen.findByRole('dialog', { name: 'Request processed' });
    expect(api.calls('POST', '/api/admin-requests/r4/process')[0].json).toEqual({ action: 'approve', adminRemarks: 'verified by phone' });
    expect(within(result).getByText('Password reset')).toBeInTheDocument();
    expect(within(result).getByText(/Share these credentials/)).toBeInTheDocument();
    expect(within(result).getByText('Tmp@4821')).toBeInTheDocument();
    // Focus moves in the dialog's passive effect. The dialog opens from the server's
    // answer (outside act), so findByRole can resolve on the commit before that effect
    // runs; on a busy CPU React yields first and a bare toHaveFocus() lost the race.
    await waitFor(() => expect(result).toHaveFocus());
    // the panel closed. (The page then calls swr's GLOBAL mutate('/api/admin-requests'),
    // which reaches the app's default cache but not the harness's per-test cache
    // provider, so the re-read itself is not observable here.)
    expect(screen.queryByRole('dialog', { name: /Forgot Password request/ })).toBeNull();

    fireEvent.click(within(result).getByRole('button', { name: 'Copy temporary password' }));
    await waitFor(() => expect(within(result).getByRole('button', { name: 'Copy temporary password' })).toHaveTextContent('Copied'));
    expect(writeText).toHaveBeenCalledWith('Tmp@4821');
    fireEvent.click(within(result).getByRole('button', { name: 'Copy User ID' }));
    await waitFor(() => expect(within(result).getByRole('button', { name: 'Copy User ID' })).toHaveTextContent('Copied'));
    expect(writeText).toHaveBeenCalledWith('101012');
    // The reset after CLIPBOARD_COPY_RESET_MS is covered with fake timers below
    // ("a second copy keeps its Copied…"); waiting the real 2 s here was most of
    // this test's run time.

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Request processed' })).toBeNull();
  });

  // Both copy buttons share one "copied" value. Each copy used to start its own
  // 2 s reset timer and none was ever cleared, so the FIRST copy's timer wiped
  // the SECOND copy's "Copied" early (2026-10-22: seen as a load-only failure).
  // Fake timers go on only once the dialog is open: RTL's async utils wait on a
  // real setTimeout, so nothing below awaits one while the clock is faked.
  const openCredentials = async (extra: unknown[] = [], writeText: (t: string) => Promise<void> = vi.fn(async () => {})) => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const api = mockApi([
      { method: 'POST', path: '/api/admin-requests/r4/process', body: { username: '101012', temporaryPassword: 'Tmp@4821', message: 'Password reset' } },
      ...(extra as any[]),
      ...routes(REQS()),
    ]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'verified by phone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    const result = await screen.findByRole('dialog', { name: 'Request processed' });
    return { api, result };
  };
  const copyBtn = (result: HTMLElement, name: 'Copy User ID' | 'Copy temporary password') => within(result).getByRole('button', { name });
  // the clipboard write resolves in a microtask; the click's "Copied" follows it
  const clickCopy = async (btn: HTMLElement) => { fireEvent.click(btn); await act(async () => {}); };

  it('a second copy keeps its "Copied" for the full delay: the first copy\'s timer does not cut it short', async () => {
    const { result } = await openCredentials();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await clickCopy(copyBtn(result, 'Copy temporary password'));
      expect(copyBtn(result, 'Copy temporary password')).toHaveTextContent(/^Copied$/);
      act(() => { vi.advanceTimersByTime(1_500); });
      await clickCopy(copyBtn(result, 'Copy User ID'));
      expect(copyBtn(result, 'Copy User ID')).toHaveTextContent(/^Copied$/);
      expect(copyBtn(result, 'Copy temporary password')).toHaveTextContent(/^Copy$/);
      // 2.1 s after the first copy, 0.6 s after the second: the second is still confirmed
      act(() => { vi.advanceTimersByTime(600); });
      expect(copyBtn(result, 'Copy User ID')).toHaveTextContent(/^Copied$/);
      // and it reverts exactly CLIPBOARD_COPY_RESET_MS (2 s) after its own copy
      act(() => { vi.advanceTimersByTime(1_399); });
      expect(copyBtn(result, 'Copy User ID')).toHaveTextContent(/^Copied$/);
      act(() => { vi.advanceTimersByTime(1); });
      expect(copyBtn(result, 'Copy User ID')).toHaveTextContent(/^Copy$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refused copy says so: no "Copied", and no unhandled rejection', async () => {
    const { result } = await openCredentials([], vi.fn().mockRejectedValue(new Error('denied')));
    fireEvent.click(copyBtn(result, 'Copy User ID'));
    expect(await screen.findByText('Copy failed')).toBeInTheDocument();
    expect(copyBtn(result, 'Copy User ID')).toHaveTextContent(/^Copy$/);
  });

  it('Escape clears "Copied" like Done: the next request\'s credentials start at "Copy"', async () => {
    const { result } = await openCredentials([
      { method: 'POST', path: '/api/admin-requests/r1/process', body: { username: 'alice01' } },
    ]);
    // Faked only around the copy: its reset timer can then never fire on its own,
    // which is what a second approval inside the 2 s window looks like.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await clickCopy(copyBtn(result, 'Copy User ID'));
      expect(copyBtn(result, 'Copy User ID')).toHaveTextContent(/^Copied$/);
      fireEvent.keyDown(window, { key: 'Escape' });
    } finally {
      vi.useRealTimers(); // the pending reset is dropped, never fired
    }
    expect(screen.queryByRole('dialog', { name: 'Request processed' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /Create User request from alice/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'approved' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    const next = await screen.findByRole('dialog', { name: 'Request processed' });
    expect(within(next).getByText('alice01')).toBeInTheDocument();
    expect(copyBtn(next, 'Copy User ID')).toHaveTextContent(/^Copy$/);
  });

  it('approving a create-user request with only a username still opens the result dialog; Done closes it', async () => {
    const api = mockApi([
      { method: 'POST', path: '/api/admin-requests/r1/process', body: { username: 'alice01' } },
      ...routes(REQS()),
    ]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    fireEvent.click(await screen.findByRole('button', { name: /Create User request from alice/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'ok, approved' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    const result = await screen.findByRole('dialog', { name: 'Request processed' });
    expect(within(result).getByText('Action completed successfully.')).toBeInTheDocument();
    expect(within(result).getByText('alice01')).toBeInTheDocument();
    expect(within(result).queryByText(/Share these credentials/)).toBeNull();
    expect(within(result).queryByRole('button', { name: 'Copy temporary password' })).toBeNull();
    fireEvent.click(within(result).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog', { name: 'Request processed' })).toBeNull();
  });

  // 2026-12-02: an Unlock for a company-directory (LDAP) account issues NO
  // temporary password — the result says how the user signs in, and nothing
  // invites the approver to share a password.
  it('approving an Unlock for a company-directory account shows the server message and no password', async () => {
    const pending = REQS().map((r) => (r.id === 'r3' ? { ...r, status: 'PENDING', processedAt: undefined } : r));
    const msg = 'Account "101011" unlocked. The user signs in with their company directory password.';
    const api = mockApi([
      { method: 'POST', path: '/api/admin-requests/r3/process', body: { username: '101011', actionTaken: true, message: msg } },
      ...routes(pending),
    ]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    fireEvent.click(await screen.findByRole('button', { name: /Unlock Account request from carol/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'verified by phone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    const result = await screen.findByRole('dialog', { name: 'Request processed' });
    expect(within(result).getByText(msg)).toBeInTheDocument();
    expect(within(result).queryByText(/Share these credentials/)).toBeNull();
    expect(within(result).queryByText('Temporary Password')).toBeNull();
    expect(within(result).queryByRole('button', { name: 'Copy temporary password' })).toBeNull();
  });

  it('an approval with no credentials toasts the server message; a rejection names the request type', async () => {
    const api = mockApi([
      { method: 'POST', path: '/api/admin-requests/r6/process', body: (req: MockRequest) => (req.json.action === 'approve' ? { message: 'Email updated' } : {}) },
      ...routes(REQS()),
    ]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    fireEvent.click(await screen.findByRole('button', { name: /Modify User request from frank/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'fine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Request Approved')).toBeInTheDocument();
    expect(screen.getByText('Email updated')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    fireEvent.click(screen.getByRole('button', { name: /Modify User request from frank/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'not allowed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('Request Rejected')).toBeInTheDocument();
    expect(screen.getByText('Modify User request has been rejected.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/admin-requests/r6/process').map((r) => r.json.action)).toEqual(['approve', 'reject']);
  });

  it('a server refusal shows "Action Failed" and re-enables the buttons', async () => {
    const api = mockApi([
      { method: 'POST', path: '/api/admin-requests/r4/process', status: 409, body: { error: 'ALREADY_PROCESSED', message: 'Request already processed' } },
      ...routes(REQS()),
    ]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'not verified' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('Action Failed')).toBeInTheDocument();
    expect(screen.getByText('Request already processed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
  });

  // 2026-12-02: the server refuses to approve a Forgot Password / status change
  // for a LOCKED account (Unlock is the only way out of a lock); the list says so.
  it('a request flagged targetLocked offers Reject only and says to use Unlock', async () => {
    const reqs = REQS().map((r) => (r.id === 'r4' ? { ...r, targetLocked: true } : r));
    const api = mockApi([
      { method: 'POST', path: '/api/admin-requests/r4/process', body: { message: 'Request rejected' } },
      ...routes(reqs),
    ]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    const panel = screen.getByRole('dialog', { name: /Forgot Password request from dave/ });
    expect(within(panel).getByText('Account locked: reject this request and use Unlock')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'Locked: use Unlock' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(api.calls('POST', '/api/admin-requests/r4/process')).toHaveLength(1));
    expect(api.calls('POST', '/api/admin-requests/r4/process')[0].json).toMatchObject({ action: 'reject' });
    // (An unflagged request still offers Approve: "Approve and Reject stay disabled…" above.)
  });

  // WAPT-07 (2026-12-16): approving a request about an account ranked at or above the approver (another Admin's, for
  // an Admin) is refused (403); the list flags it, the page offers Reject only and says who approves it.
  it('a request flagged targetOutOfReach offers Reject only and says the Super Admin approves it', async () => {
    const reqs = REQS().map((r) => (r.id === 'r4' ? { ...r, targetOutOfReach: true, targetLocked: true } : r));
    const api = mockApi(routes(reqs));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    const panel = screen.getByRole('dialog', { name: /Forgot Password request from dave/ });
    expect(within(panel).getByTestId('admin-request-out-of-reach')).toHaveTextContent('Managed by a higher role: the Super Admin approves this request');
    // The rank note wins over the lock note: no approval is possible either way, and the rank one says who can.
    expect(within(panel).queryByText('Account locked: reject this request and use Unlock')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeInTheDocument();
  });

  it('only the actions the role holds are offered', async () => {
    const api = mockApi(routes(REQS()));
    renderPage(<AdminRequestsPage />, { user: { role: 'MANAGER', permissions: ['ADMIN_REQUEST_REJECT'] }, api });
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    expect(await screen.findByRole('button', { name: 'Reject' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('a viewer without approve/reject sees the request but no response box', async () => {
    const api = mockApi(routes(REQS()));
    renderPage(<AdminRequestsPage />, { user: { role: 'AUDITOR', permissions: ['ADMIN_REQUEST_READ'] }, api });
    await screen.findByText('dave');
    await waitFor(() => expect(api.calls('GET', '/api/auth/me').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: /Forgot Password request from dave/ }));
    expect(screen.getByRole('dialog', { name: /Forgot Password request from dave/ })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Enter notes/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });
});

describe('Admin Requests — re-auth (APPROVE_ADMIN_REQUEST)', () => {
  it('prompts for the password, then sends it in header and body', async () => {
    const api = mockApi([
      { method: 'POST', path: '/api/admin-requests/r4/process', body: { message: 'ok' } },
      ...routes(REQS(), ['APPROVE_ADMIN_REQUEST']),
    ]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'checked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Confirm Your Identity')).toBeInTheDocument();
    expect(screen.getByText('Performing "Approve / Reject Admin Request" requires identity verification.', { exact: false })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Processing...' })).toHaveLength(2);
    fireEvent.change(screen.getByPlaceholderText('Enter your password'), { target: { value: 'Secret@1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));
    await waitFor(() => expect(api.calls('POST', '/api/admin-requests/r4/process')).toHaveLength(1));
    const sent = api.calls('POST', '/api/admin-requests/r4/process')[0];
    expect(sent.headers['x-reauth-password']).toBe('Secret@1');
    expect(sent.json).toEqual({ action: 'approve', adminRemarks: 'checked', _currentPassword: 'Secret@1' });
  });

  it('a wrong password keeps the prompt open with an error', async () => {
    const api = mockApi([
      { method: 'POST', path: '/api/admin-requests/r4/process', status: 401, body: { error: 'REAUTH_FAILED', message: 'Invalid password' } },
      ...routes(REQS(), ['APPROVE_ADMIN_REQUEST']),
    ]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'checked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    fireEvent.change(await screen.findByPlaceholderText('Enter your password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));
    expect(await screen.findByText('Incorrect password. Please try again.')).toBeInTheDocument();
    expect(screen.getByText('Confirm Your Identity')).toBeInTheDocument();
  });

  it('cancelling sends nothing and puts the buttons back', async () => {
    const api = mockApi(routes(REQS(), ['APPROVE_ADMIN_REQUEST']));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'checked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    const box = (await screen.findByText('Confirm Your Identity')).closest('.max-w-lg') as HTMLElement;
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Confirm Your Identity')).toBeNull());
    expect(api.calls('POST', '/api/admin-requests/r4/process')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    // AR-1: a dismissed prompt is not a failure (D-OPS-8 pattern)
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText('Action Failed')).toBeNull();
  });

  it('a REAUTH_REQUIRED answer opens the prompt retroactively and the retry carries the password', async () => {
    const api = mockApi([
      { method: 'POST', path: '/api/admin-requests/r4/process', body: { message: 'ok' } },
      ...routes(REQS()),
    ]);
    api.add({ method: 'POST', path: '/api/admin-requests/r4/process', status: 401, times: 1, body: { error: 'REAUTH_REQUIRED', message: 'Re-authentication required' } });
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'checked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    fireEvent.change(await screen.findByPlaceholderText('Enter your password'), { target: { value: 'pw2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));
    await waitFor(() => expect(api.calls('POST', '/api/admin-requests/r4/process')).toHaveLength(2));
    expect(api.calls('POST', '/api/admin-requests/r4/process')[1].headers['x-reauth-password']).toBe('pw2');
    expect(await screen.findByText('Request Approved')).toBeInTheDocument();
  });
});

describe('Admin Requests — Super Admin record edit', () => {
  const SA = { role: 'SUPER_ADMIN', permissions: [] };
  const USERS = { data: [{ id: 'u1', username: 'admin1', fullName: 'Admin One' }, { id: 'u2', username: 'admin2' }] };

  it('the pencil opens the edit dialog (not the review panel) and saves only the changed fields with a reason', async () => {
    const api = mockApi([
      { path: '/api/users', body: USERS },
      { method: 'PUT', path: '/api/super-admin/data/admin-requests/r2', body: { ok: true } },
      ...routes(REQS()),
    ]);
    renderPage(<AdminRequestsPage />, { user: SA, api });
    await screen.findByText('bob');
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Edit record (Super Admin)' })).toHaveLength(6));
    const usersCall = api.calls('GET', '/api/users')[0];
    expect(usersCall.query.get('limit')).toBe('1000000');

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit record (Super Admin)' })[1]);
    const dlg = screen.getByRole('dialog', { name: 'Edit request - bob' });
    expect(screen.queryByRole('dialog', { name: /Modify User request from bob/ })).toBeNull();
    // Processed-by options come from the users list
    const by = within(dlg).getByLabelText('Processed by') as HTMLSelectElement;
    expect(Array.from(by.options).map((o) => o.textContent)).toEqual(['-- nobody --', 'Admin One (admin1)', 'admin2 (admin2)']);
    expect(by.value).toBe('admin1');
    expect((within(dlg).getByLabelText(/^Type/) as HTMLSelectElement).value).toBe('MODIFY_USER');

    fireEvent.change(within(dlg).getByLabelText('Admin remarks'), { target: { value: 'Done as asked (role updated)' } });
    fireEvent.change(within(dlg).getByLabelText(/Reason for this change/), { target: { value: 'clarify the note' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(api.calls('PUT', '/api/super-admin/data/admin-requests/r2')).toHaveLength(1));
    expect(api.calls('PUT', '/api/super-admin/data/admin-requests/r2')[0].json).toEqual({ adminRemarks: 'Done as asked (role updated)', _changeReason: 'clarify the note' });
    expect(await screen.findByText('Request updated')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Edit request - bob' })).toBeNull();
  });

  it('with SUPER_ADMIN_DATA_EDIT re-auth on, the save carries the password; Close dismisses without saving', async () => {
    const api = mockApi([
      { path: '/api/users', body: USERS },
      { method: 'PUT', path: '/api/super-admin/data/admin-requests/r1', body: { ok: true } },
      ...routes(REQS(), ['SUPER_ADMIN_DATA_EDIT']),
    ]);
    renderPage(<AdminRequestsPage />, { user: SA, api });
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Edit record (Super Admin)' })).toHaveLength(6));
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit record (Super Admin)' })[0]);
    let dlg = screen.getByRole('dialog', { name: 'Edit request - alice' });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Edit request - alice' })).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit record (Super Admin)' })[0]);
    dlg = screen.getByRole('dialog', { name: 'Edit request - alice' });
    fireEvent.change(within(dlg).getByLabelText(/^Requester name/), { target: { value: 'Alicia' } });
    fireEvent.change(within(dlg).getByLabelText(/Reason for this change/), { target: { value: 'spelling fix' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save changes' }));
    fireEvent.change(await screen.findByPlaceholderText('Enter your password'), { target: { value: 'SaPw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));
    await waitFor(() => expect(api.calls('PUT', '/api/super-admin/data/admin-requests/r1')).toHaveLength(1));
    const put = api.calls('PUT', '/api/super-admin/data/admin-requests/r1')[0];
    expect(put.headers['x-reauth-password']).toBe('SaPw');
    expect(put.json).toEqual({ requesterName: 'Alicia', _changeReason: 'spelling fix', _currentPassword: 'SaPw' });
  });

  it('a non-Super-Admin never loads the users list and sees no pencil', async () => {
    const api = mockApi(routes(REQS()));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    await screen.findByText('alice');
    await waitFor(() => expect(api.calls('GET', '/api/auth/me').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: 'Edit record (Super Admin)' })).toBeNull();
    expect(api.calls('GET', '/api/users')).toHaveLength(0);
  });
});

describe('Admin Requests — the queue refreshes after a decision (global SWR cache)', () => {
  // The page refreshes with swr's GLOBAL mutate('/api/admin-requests'), which
  // only reaches the default cache, so this render opts into it.
  beforeEach(async () => { await clearGlobalSwrCache(); });
  afterEach(async () => { await clearGlobalSwrCache(); });

  it('after a reject the list is re-read and the pending count drops', async () => {
    let rejected = false;
    const api = mockApi([
      ...commonConfigRoutes(),
      reauthActions(),
      { method: 'POST', path: '/api/admin-requests/r4/process', body: (req: MockRequest) => { rejected = req.json.action === 'reject'; return {}; } },
      { path: '/api/admin-requests', body: () => ({ data: REQS().map((r) => (r.id === 'r4' && rejected ? { ...r, status: 'REJECTED' } : r)) }) },
    ]);
    renderPage(<AdminRequestsPage />, { user: APPROVER, api, globalCache: true });
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    expect(screen.getByText('3 pending')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/Enter notes/), { target: { value: 'identity not verified' } });
    const reads = api.calls('GET', '/api/admin-requests').length;
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(api.calls('POST', '/api/admin-requests/r4/process')).toHaveLength(1));
    await waitFor(() => expect(api.calls('GET', '/api/admin-requests').length).toBeGreaterThan(reads));
    expect(await screen.findByText('2 pending')).toBeInTheDocument();
  });
});

describe('Admin Requests — accessibility + console', () => {
  it('every control is named — search, its clear button, the review panel and its response box — and nothing is logged', async () => {
    const api = mockApi(routes(REQS()));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Search requests by requester or employee ID' }), { target: { value: 'd' } });
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /Forgot Password request from dave/ }));
    await act(async () => {});
    expect(screen.getByLabelText(/^Your Response/)).toHaveAttribute('placeholder', 'Enter notes about your decision (required)...');
    expectAllControlsNamed();
    expect(unlabeledControls()).toEqual({ none: [], placeholderOnly: [] });
    expect(con.errors).toEqual([]);
    expect(con.warnings).toEqual([]);
    expect(api.unmatched).toEqual([]);
  });
});

describe('G-04 (security audit 2026-12-10): a public request says its identity is not verified', () => {
  const LIST = () => [
    { id: 'p1', requestType: 'MODIFY_USER', status: 'PENDING', requesterName: 'Real Employee', requesterEmployeeId: '100601', requestedAt: ago(MIN),
      remarks: 'Promote me', manualEntry: false, requestData: { username: '100601', modifyField: 'role', currentRole: 'OPERATOR', newValue: 'ADMIN' } },
    { id: 'p2', requestType: 'UNLOCK', status: 'PENDING', requesterName: 'Keyed In', requesterEmployeeId: '100602', requestedAt: ago(2 * MIN),
      remarks: 'Phoned the desk', manualEntry: true, requestData: { username: '100602' } },
  ];

  it('the list and the details mark a request from the sign-in page; a Super Admin manual entry is not marked', async () => {
    const api = mockApi(routes(LIST()));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    await screen.findByText('Real Employee');

    const publicRow = row(/Modify User request from Real Employee/);
    expect(publicRow).toHaveAccessibleName('Review Modify User request from Real Employee, identity not verified');
    expect(within(publicRow).getByText('Identity not verified')).toBeInTheDocument();
    const manualRow = row(/Unlock Account request from Keyed In/);
    expect(manualRow).toHaveAccessibleName('Review Unlock Account request from Keyed In');
    expect(within(manualRow).queryByText('Identity not verified')).toBeNull();

    fireEvent.click(publicRow);
    let panel = screen.getByRole('dialog', { name: 'Modify User request from Real Employee' });
    const note = within(panel).getByRole('note');
    expect(note).toHaveTextContent('Identity not verified');
    expect(note).toHaveTextContent('Anyone could have typed this name and employee ID. Confirm with the person before you approve it.');
    fireEvent.click(within(panel).getByRole('button', { name: 'Close request details' }));

    fireEvent.click(manualRow);
    panel = screen.getByRole('dialog', { name: 'Unlock Account request from Keyed In' });
    expect(within(panel).queryByRole('note')).toBeNull();
    expect(con.errors).toEqual([]);
    expect(api.unmatched).toEqual([]);
  });

  it('a request that does not say how it was made is treated as public', async () => {
    const api = mockApi(routes([{ ...LIST()[0], manualEntry: undefined }]));
    renderPage(<AdminRequestsPage />, { user: APPROVER, api });
    await screen.findByText('Real Employee');
    expect(within(row(/Modify User request from Real Employee/)).getByText('Identity not verified')).toBeInTheDocument();
  });
});
