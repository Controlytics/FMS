import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { Routes, Route } from 'react-router-dom';
import { mockApi, renderPage, type MockRoute, type TestUser } from '@/test-utils/page-harness';
import { unlabeledControls, captureConsole, reauthActions, commonConfigRoutes, type ConsoleCapture } from './support/page-findings';
import { holdRequests } from '@/routes/auth/__tests__/support';
import { expectAllControlsNamed } from '@/components/__tests__/support/a11y';
import { EditUserPage } from '../edit';

/**
 * Edit User through the real data path (SWR -> apiClient -> fetch), real
 * react-hook-form + zod, real useReauth. The load-failure states are covered by
 * edit-load-error.test.tsx; this file covers the loaded page.
 */

const CREATABLE = [
  { name: 'OPERATOR', displayName: 'Operator', color: 'bg-blue-600' },
  { name: 'QA', displayName: 'Quality Assurance', color: 'bg-emerald-600' },
];
const USER = {
  id: 'u-1', username: 'jdoe', fullName: 'Jane Doe', email: 'jane@x.io', department: 'QC',
  role: 'OPERATOR', status: 'ENABLED', createdAt: '2026-01-02T03:04:00.000Z', createdBy: 'root',
  lastLogin: '2026-10-15T10:30:00.000Z', passwordChangedAt: null,
};
const SA: TestUser = { id: 'u-test', role: 'SUPER_ADMIN', permissions: [] };
// The ranks, as /api/roles/active answers them (the shipped levels). WAPT-07: the page compares them.
const ACTIVE_ROLES = [
  ['SUPER_ADMIN', 6], ['ADMIN', 5], ['SUPERVISOR', 4], ['QA', 3], ['MANAGER', 1], ['SHIFTOFFICER', 1], ['OPERATOR', 1],
].map(([name, hierarchyLevel]) => ({ name, displayName: name, hierarchyLevel, color: 'bg-slate-600' }));

function routes(opts: { user?: Record<string, unknown>; reauth?: string[]; extra?: MockRoute[]; creatable?: unknown[] } = {}): MockRoute[] {
  return [
    ...(opts.extra ?? []),
    ...commonConfigRoutes(),
    reauthActions(opts.reauth ?? []),
    { path: '/api/config/password-policy/current', body: { minLength: 16 } },
    { path: /^\/api\/roles\/[A-Z_]+\/creatable$/, body: opts.creatable ?? CREATABLE },
    { path: '/api/config/field-ids/current', body: [] },
    { path: '/api/users/u-1', body: { ...USER, ...(opts.user ?? {}) } },
    { path: '/api/roles/active', body: ACTIVE_ROLES },
  ];
}

function open(api: ReturnType<typeof mockApi>, user: TestUser = SA) {
  // Descendant routes, so a navigate('/users') visibly lands on the list.
  return renderPage(
    <Routes>
      <Route path="/users/:id" element={<EditUserPage />} />
      <Route path="/users" element={<p>users-list-page</p>} />
    </Routes>,
    { route: '/users/u-1', user, api },
  );
}

const byValue = (v: string) => screen.getByDisplayValue(v) as HTMLInputElement;
const tempPassword = () => (document.querySelector('input[readonly]') as HTMLInputElement).value;

// Page flows run several real round trips; under a loaded machine (other
// agents run vitest in parallel) a few take longer than the 5 s default.
vi.setConfig({ testTimeout: 20_000 });

let con: ConsoleCapture;
beforeEach(() => { con = captureConsole(); });
afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); con.restore(); vi.unstubAllGlobals(); });

// Operator 2026-12-01: every user edit / password reset carries a reason (>= 5, trimmed).
const EDIT_REASON = 'Moved to the QA team';
const RESET_REASON = 'User forgot the password';
const giveEditReason = (text = EDIT_REASON) => fireEvent.change(screen.getByTestId('user-edit-reason'), { target: { value: text } });
const giveResetReason = (text = RESET_REASON) => fireEvent.change(screen.getByTestId('user-reset-password-reason'), { target: { value: text } });

describe('Edit User — loaded page', () => {
  it('shows the user, read-only User ID, form values and account activity', async () => {
    const api = mockApi(routes());
    open(api);
    expect(await screen.findByRole('heading', { name: 'Jane Doe' })).toBeInTheDocument();
    expect(screen.getByText('JD')).toBeInTheDocument();
    expect(screen.getByText('@jdoe')).toBeInTheDocument();
    expect(screen.getByText('ENABLED')).toBeInTheDocument();
    expect(byValue('jdoe')).toBeDisabled();
    await waitFor(() => expect(byValue('Jane Doe')).toBeEnabled());
    expect(byValue('jane@x.io')).toBeInTheDocument();
    expect(byValue('QC')).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: 'Quality Assurance' })).toBeInTheDocument();
    expect(screen.getByText('by root')).toBeInTheDocument();
    // password never changed
    expect(screen.getByText('Password Changed').parentElement).toHaveTextContent('Never');
    expect(screen.getByText('Last Login').parentElement).not.toHaveTextContent('Never');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Generate Temporary Password/ })).toBeInTheDocument();
    expect(api.unmatched).toEqual([]);
  });

  // AUTH-13 (2026-12-15): a directory account's role follows its directory groups at each sign-in (when the directory
  // settings sync attributes); the page says so under Role. A local account carries no such note.
  it('AUTH-13: a directory account says its role follows the directory; a local one does not', async () => {
    const NOTE = /its role is set from its directory groups at each sign-in/;
    const dir = mockApi(routes({ user: { directoryManaged: true } }));
    const first = open(dir);
    expect(await screen.findByRole('heading', { name: 'Jane Doe' })).toBeInTheDocument();
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    first.unmount();
    const local = mockApi(routes());
    open(local);
    expect(await screen.findByRole('heading', { name: 'Jane Doe' })).toBeInTheDocument();
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it('keeps the user\'s current role selectable when it is not a creatable role, and falls back for an odd status', async () => {
    const api = mockApi(routes({ user: { role: 'SHIFT_OFFICER', roleDisplayName: 'Shift Officer', status: 'SUSPENDED', createdBy: null, lastLogin: null, passwordChangedAt: '2026-09-01T08:00:00.000Z' } }));
    open(api);
    expect(await screen.findByRole('option', { name: 'Shift Officer' })).toBeInTheDocument();
    await waitFor(() => expect((screen.getByRole('option', { name: 'Shift Officer' }) as HTMLOptionElement).selected).toBe(true));
    expect(screen.getByText('SUSPENDED')).toBeInTheDocument();
    expect(screen.getByText('by system')).toBeInTheDocument();
    expect(screen.getByText('Last Login').parentElement).toHaveTextContent('Never');
    expect(screen.getByText('Password Changed').parentElement).not.toHaveTextContent('Never');
  });

  // 2026-10-23: the role list arriving AFTER the user (as it does against the real
  // server) dropped the separately-rendered current-role option, so the control
  // showed the FIRST role for every user, and picking that role changed nothing.
  it('shows the user\'s real role when the role list arrives after the user, and the first role can be chosen', async () => {
    const creatable = [
      { name: 'ADMIN', displayName: 'Admin', color: 'bg-purple-600' },
      { name: 'OPERATOR', displayName: 'Operator', color: 'bg-blue-600' },
    ];
    const api = mockApi(routes({ creatable, extra: [{ method: 'PUT', path: '/api/users/u-1', body: { ok: true } }] }));
    const hold = holdRequests(/\/api\/roles\/[A-Z_]+\/creatable$/);
    open(api);
    await waitFor(() => expect(byValue('Jane Doe')).toBeInTheDocument());
    await waitFor(() => expect(hold.held()).toBe(1));
    hold.release();
    expect(await screen.findByRole('option', { name: 'Admin' })).toBeInTheDocument();
    const role = document.getElementById('edit-role') as HTMLSelectElement;
    await waitFor(() => expect(role.value).toBe('OPERATOR'));
    expect((screen.getByRole('option', { name: 'Operator' }) as HTMLOptionElement).selected).toBe(true);
    // The first role in the list is a real choice, not what is already shown.
    fireEvent.change(role, { target: { value: 'ADMIN' } });
    giveEditReason();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.calls('PUT', '/api/users/u-1')).toHaveLength(1));
    expect(api.calls('PUT', '/api/users/u-1')[0].json).toMatchObject({ role: 'ADMIN' });
  });

  it('with an empty creatable list (403 for a USER_UPDATE-only editor) still shows the current role by its code', async () => {
    const api = mockApi(routes({ creatable: [] }));
    open(api, { role: 'MANAGER', permissions: ['USER_READ', 'USER_UPDATE'] });
    expect(await screen.findByRole('option', { name: 'OPERATOR' })).toBeInTheDocument();
  });
});

describe('Edit User — load refused by the server', () => {
  it('a 403 names the permission problem, offers no Retry, and Back to Users leaves', async () => {
    const api = mockApi([
      ...commonConfigRoutes(), reauthActions(),
      { path: '/api/config/password-policy/current', body: {} },
      { path: /^\/api\/roles\/[A-Z_]+\/creatable$/, body: [] },
      { path: '/api/config/field-ids/current', body: [] },
      { path: '/api/users/u-1', status: 403, body: { error: 'FORBIDDEN', message: 'Missing permission USER_READ' } },
    ]);
    open(api, { role: 'OPERATOR', permissions: [] });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You do not have permission to view this user');
    expect(alert).toHaveTextContent('Missing permission USER_READ');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Users' }));
    expect(await screen.findByText('users-list-page')).toBeInTheDocument();
  });
});

describe('Edit User — save', () => {
  it('PUTs the edited fields (no status) and returns to /users', async () => {
    const api = mockApi(routes({ extra: [{ method: 'PUT', path: '/api/users/u-1', body: { ok: true } }] }));
    open(api);
    await screen.findByRole('option', { name: 'Quality Assurance' });
    await waitFor(() => expect(byValue('Jane Doe')).toBeInTheDocument());
    fireEvent.change(byValue('jane@x.io'), { target: { value: 'jane.doe@x.io' } });
    fireEvent.change(byValue('QC'), { target: { value: 'QA Lab' } });
    fireEvent.change(screen.getByDisplayValue('Operator'), { target: { value: 'QA' } });
    // Save waits for a reason: none, blank or under 5 characters keeps it disabled.
    const save = screen.getByRole('button', { name: 'Save Changes' });
    expect(save).toBeDisabled();
    giveEditReason('    ');
    expect(save).toBeDisabled();
    giveEditReason('abcd');
    expect(save).toBeDisabled();
    giveEditReason('  ' + EDIT_REASON + '  ');
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(api.calls('PUT', '/api/users/u-1')).toHaveLength(1));
    expect(api.calls('PUT', '/api/users/u-1')[0].json).toEqual({ fullName: 'Jane Doe', email: 'jane.doe@x.io', department: 'QA Lab', role: 'QA', reason: EDIT_REASON });
    expect(await screen.findByText('The user’s details were updated successfully.')).toBeInTheDocument();
    // React Router 7 runs navigate() in a transition, which commits AFTER the toast's
    // urgent update: on a busy CPU the toast can be on screen while /users is not yet.
    expect(await screen.findByText('users-list-page')).toBeInTheDocument();
  });

  it('an emailless user saves with email "" (schema accepts it)', async () => {
    const api = mockApi(routes({ user: { email: null }, extra: [{ method: 'PUT', path: '/api/users/u-1', body: { ok: true } }] }));
    open(api);
    await waitFor(() => expect(byValue('Jane Doe')).toBeInTheDocument());
    giveEditReason();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.calls('PUT', '/api/users/u-1')).toHaveLength(1));
    expect(api.calls('PUT', '/api/users/u-1')[0].json).toMatchObject({ email: '', department: 'QC' });
  });

  // Operator 2026-12-01: department is mandatory on every edit.
  it('a user with NO department on record: Save stays disabled until one is entered, and the PUT carries it trimmed', async () => {
    const api = mockApi(routes({ user: { department: null }, extra: [{ method: 'PUT', path: '/api/users/u-1', body: { ok: true } }] }));
    open(api);
    await waitFor(() => expect(byValue('Jane Doe')).toBeInTheDocument());
    expect(screen.getByTestId('edit-department-missing')).toHaveTextContent('has no department on record');
    giveEditReason();
    const save = screen.getByRole('button', { name: 'Save Changes' });
    expect(save).toBeDisabled();
    const dept = document.getElementById('edit-department') as HTMLInputElement;
    expect(dept).toHaveAttribute('aria-required', 'true');
    fireEvent.change(dept, { target: { value: '    ' } });
    expect(save).toBeDisabled();
    fireEvent.change(dept, { target: { value: '  Stores  ' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(api.calls('PUT', '/api/users/u-1')).toHaveLength(1));
    expect(api.calls('PUT', '/api/users/u-1')[0].json).toMatchObject({ department: 'Stores' });
  });

  it('blanking a department on record disables Save', async () => {
    const api = mockApi(routes());
    open(api);
    await waitFor(() => expect(byValue('QC')).toBeEnabled());
    giveEditReason();
    const save = screen.getByRole('button', { name: 'Save Changes' });
    expect(save).toBeEnabled();
    fireEvent.change(byValue('QC'), { target: { value: '' } });
    expect(save).toBeDisabled();
    expect(api.calls('PUT', '/api/users/u-1')).toHaveLength(0);
  });

  it('client-side validation refuses a bad email and an empty name, sending nothing', async () => {
    const api = mockApi(routes());
    open(api);
    await waitFor(() => expect(byValue('Jane Doe')).toBeInTheDocument());
    fireEvent.change(byValue('jane@x.io'), { target: { value: 'a@b' } });
    fireEvent.change(byValue('Jane Doe'), { target: { value: '' } });
    giveEditReason();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Invalid email address')).toBeInTheDocument();
    expect(screen.getByText(/at least 1 character/)).toBeInTheDocument();
    expect(api.calls('PUT', '/api/users/u-1')).toHaveLength(0);
  });

  it('a server refusal is shown in the banner and an error dialog; the page stays', async () => {
    const api = mockApi(routes({ extra: [{ method: 'PUT', path: '/api/users/u-1', status: 409, body: { error: 'EMAIL_TAKEN', message: 'Email already in use' } }] }));
    open(api);
    await waitFor(() => expect(byValue('Jane Doe')).toBeInTheDocument());
    giveEditReason();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('User update failed')).toBeInTheDocument();
    expect(screen.getAllByText('Email already in use')).toHaveLength(2);
    expect(screen.queryByText('users-list-page')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Jane Doe' })).toBeInTheDocument();
  });

  it('UPDATE_USER under re-auth: prompt, then PUT carries the password', async () => {
    const api = mockApi(routes({ reauth: ['UPDATE_USER'], extra: [{ method: 'PUT', path: '/api/users/u-1', body: { ok: true } }] }));
    open(api);
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    await waitFor(() => expect(byValue('Jane Doe')).toBeInTheDocument());
    giveEditReason();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Confirm Your Identity')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Enter your password'), { target: { value: 'sig' } });
    fireEvent.click(screen.getByRole('button', { name: /^(Confirm|Verify)/ }));
    await waitFor(() => expect(api.calls('PUT', '/api/users/u-1')).toHaveLength(1));
    const put = api.calls('PUT', '/api/users/u-1')[0];
    expect(put.headers['x-reauth-password']).toBe('sig');
    expect(put.json).toMatchObject({ fullName: 'Jane Doe', reason: EDIT_REASON, _currentPassword: 'sig' });
    expect(await screen.findByText('users-list-page')).toBeInTheDocument();
  });

  it('cancelling the UPDATE_USER prompt saves nothing and stays on the page', async () => {
    const api = mockApi(routes({ reauth: ['UPDATE_USER'] }));
    open(api);
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    await waitFor(() => expect(byValue('Jane Doe')).toBeInTheDocument());
    giveEditReason();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await screen.findByText('Confirm Your Identity');
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).slice(-1)[0]);
    await waitFor(() => expect(screen.queryByText('Confirm Your Identity')).toBeNull());
    expect(api.calls('PUT', '/api/users/u-1')).toHaveLength(0);
    expect(screen.queryByText('users-list-page')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Jane Doe' })).toBeInTheDocument();
    // E-1: a dismissed prompt is not an error — no dialog, no banner (D-OPS-8 pattern)
    expect(screen.queryByText('User update failed')).toBeNull();
    expect(screen.queryByText(/Cancelled/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  });
});

// WAPT-07 (operator 2026-12-16: "only super admin can manage an admin"): an account ranked at or above the signed-in
// user is shown, never changed here; the server refuses it the same way (403, before the signature).
describe('Edit User — an account out of reach (WAPT-07)', () => {
  const ADMIN: TestUser = { id: 'u-adm', role: 'ADMIN', permissions: ['USER_READ', 'USER_UPDATE', 'USER_RESET_PASSWORD'] };

  it("an ADMIN opening another ADMIN's account: a note, read-only fields, no Save, no temporary password", async () => {
    const api = mockApi(routes({ user: { role: 'ADMIN' } }));
    open(api, ADMIN);
    expect(await screen.findByTestId('account-out-of-reach')).toHaveTextContent('managed by a higher role');
    expect(byValue('jane@x.io')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Generate Temporary Password/ })).toBeNull();
    expect(screen.getByText('Managed by a higher role')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Reason for this change')).toBeNull();
    expect(api.unmatched).toEqual([]);
    expect(con.errors).toEqual([]);
  });

  it('the same ADMIN opening a SUPERVISOR account edits it as before', async () => {
    const api = mockApi(routes({ user: { role: 'SUPERVISOR' } }));
    open(api, ADMIN);
    expect(await screen.findByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Generate Temporary Password/ })).toBeInTheDocument();
    expect(screen.queryByTestId('account-out-of-reach')).toBeNull();
  });

  it('the Super Admin edits an ADMIN account', async () => {
    const api = mockApi(routes({ user: { role: 'ADMIN' } }));
    open(api);
    expect(await screen.findByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
    expect(screen.queryByTestId('account-out-of-reach')).toBeNull();
  });

  it("a rank the page does not know (a role missing from the list) keeps the buttons: the server decides", async () => {
    const api = mockApi(routes({ user: { role: 'CUSTOM_GONE' } }));
    open(api, ADMIN);
    expect(await screen.findByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
    expect(screen.queryByTestId('account-out-of-reach')).toBeNull();
  });
});

describe('Edit User — permissions', () => {
  it('USER_READ only: no Save, "Back" instead of Cancel, and the reset button is replaced by a note', async () => {
    const api = mockApi(routes());
    open(api, { role: 'QA', permissions: ['USER_READ'] });
    expect(await screen.findByRole('heading', { name: 'Jane Doe' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Reset password requires USER_RESET_PASSWORD')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Generate Temporary Password/ })).toBeNull();
  });

  // 2026-12-02: a company-directory (LDAP) account's password is the directory's;
  // the server refuses a reset (409), so the page offers none — even to a SUPER_ADMIN.
  it('a company-directory account: no Generate Temporary Password, a note instead', async () => {
    const api = mockApi(routes({ user: { directoryManaged: true } }));
    open(api);
    expect(await screen.findByRole('heading', { name: 'Jane Doe' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Password managed by the company directory')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Generate Temporary Password/ })).toBeNull();
    expect(api.calls('POST', '/api/users/u-1/reset-password')).toHaveLength(0);
  });

  // 2026-12-02: a reset would lift a lock — the server refuses it (409) and only
  // Unlock lets a locked account back in; checked before the directory note.
  it('a LOCKED account: no Generate Temporary Password, points to Unlock', async () => {
    const api = mockApi(routes({ user: { status: 'LOCKED', directoryManaged: true } }));
    open(api);
    expect(await screen.findByRole('heading', { name: 'Jane Doe' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Account locked: use Unlock on the Users list')).toBeInTheDocument());
    expect(screen.queryByText('Password managed by the company directory')).toBeNull();
    expect(screen.queryByRole('button', { name: /Generate Temporary Password/ })).toBeNull();
    expect(api.calls('POST', '/api/users/u-1/reset-password')).toHaveLength(0);
  });

  it('ADMIN may change email/role but not the user-owned name and department', async () => {
    const api = mockApi(routes());
    open(api, { role: 'ADMIN', permissions: ['USER_READ', 'USER_UPDATE', 'USER_RESET_PASSWORD'] });
    await waitFor(() => expect(byValue('Jane Doe')).toBeDisabled());
    expect(byValue('QC')).toBeDisabled();
    expect(byValue('jane@x.io')).toBeEnabled();
    expect(screen.getAllByText('(User can edit)')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Generate Temporary Password/ })).toBeInTheDocument();
  });

  it('ADMIN editing a user with NO department on record gets the field (the API would refuse the save without it)', async () => {
    const api = mockApi(routes({ user: { department: null }, extra: [{ method: 'PUT', path: '/api/users/u-1', body: { ok: true } }] }));
    open(api, { role: 'ADMIN', permissions: ['USER_READ', 'USER_UPDATE'] });
    await waitFor(() => expect(byValue('Jane Doe')).toBeDisabled());
    const dept = document.getElementById('edit-department') as HTMLInputElement;
    expect(dept).toBeEnabled();
    expect(screen.getAllByText('(User can edit)')).toHaveLength(1); // name only
    giveEditReason();
    const save = screen.getByRole('button', { name: 'Save Changes' });
    expect(save).toBeDisabled();
    fireEvent.change(dept, { target: { value: 'Production' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(api.calls('PUT', '/api/users/u-1')).toHaveLength(1));
    expect(api.calls('PUT', '/api/users/u-1')[0].json).toMatchObject({ department: 'Production' });
  });
});

describe('Edit User — temporary password', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true });
  });

  async function openDialog(api: ReturnType<typeof mockApi>) {
    open(api);
    await screen.findByRole('heading', { name: 'Jane Doe' });
    await waitFor(() => expect(api.calls('GET', '/api/config/password-policy/current').length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 20));
    fireEvent.click(screen.getByRole('button', { name: /Generate Temporary Password/ }));
    await screen.findByText(/A temporary password has been generated/);
    // The reset carries its own reason; Confirm waits for it.
    expect(screen.getByRole('button', { name: /Confirm & Set Password/ })).toBeDisabled();
    giveResetReason('abc');
    expect(screen.getByRole('button', { name: /Confirm & Set Password/ })).toBeDisabled();
    giveResetReason();
    expect(screen.getByRole('button', { name: /Confirm & Set Password/ })).toBeEnabled();
  }

  it('generates a policy-length password; show/hide, copy, regenerate, cancel', async () => {
    const api = mockApi(routes());
    await openDialog(api);
    expect(tempPassword()).toHaveLength(16);
    const input = document.querySelector('input[readonly]') as HTMLInputElement;
    expect(input.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(input.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(input.type).toBe('password');

    const first = tempPassword();
    fireEvent.click(screen.getByRole('button', { name: /Copy/ }));
    expect(await screen.findByText('Copied!')).toBeInTheDocument();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(first);
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    await waitFor(() => expect(tempPassword()).not.toBe(first));
    expect(screen.queryByText('Copied!')).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).slice(-1)[0]);
    await waitFor(() => expect(screen.queryByText(/A temporary password has been generated/)).toBeNull());
    expect(api.calls('POST', '/api/users/u-1/reset-password')).toHaveLength(0);
  });

  it('Escape closes the temporary-password dialog without setting anything', async () => {
    const api = mockApi(routes());
    await openDialog(api);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText(/A temporary password has been generated/)).toBeNull());
    expect(api.calls('POST', '/api/users/u-1/reset-password')).toHaveLength(0);
    expect(screen.getByRole('heading', { name: 'Jane Doe' })).toBeInTheDocument();
  });

  it('copy falls back to execCommand when the clipboard API is refused; Copied! resets', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('no')) }, configurable: true });
    const exec = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true });
    const api = mockApi(routes());
    await openDialog(api);
    fireEvent.click(screen.getByRole('button', { name: /Copy/ }));
    expect(await screen.findByText('Copied!')).toBeInTheDocument();
    expect(exec).toHaveBeenCalledWith('copy');
    await waitFor(() => expect(screen.queryByText('Copied!')).toBeNull(), { timeout: 3000 });
  });

  it('Confirm & Set Password shows "Setting Password..." while it runs, POSTs the shown password, closes and confirms (E-2)', async () => {
    const api = mockApi(routes({ extra: [{ method: 'POST', path: '/api/users/u-1/reset-password', body: { ok: true } }] }));
    await openDialog(api);
    const pw = tempPassword();
    const hold = holdRequests(/\/api\/users\/u-1\/reset-password/);
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Set Password/ }));
    // E-2: the in-flight state is visible (the dialog used to close before it rendered)
    expect(await screen.findByRole('button', { name: /Setting Password/ })).toBeDisabled();
    hold.release();
    await waitFor(() => expect(api.calls('POST', '/api/users/u-1/reset-password')).toHaveLength(1));
    expect(api.calls('POST', '/api/users/u-1/reset-password')[0].json).toEqual({ newPassword: pw, reason: RESET_REASON });
    await waitFor(() => expect(screen.queryByText(/A temporary password has been generated/)).toBeNull());
    // E-2: a successful reset is acknowledged, like unlock on the Users list
    expect(await screen.findByText('Password reset')).toBeInTheDocument();
    expect(screen.getByText('User "jdoe" must sign in with the temporary password and change it.')).toBeInTheDocument();
    // the user is re-read so the activity panel reflects the change
    await waitFor(() => expect(api.calls('GET', '/api/users/u-1').length).toBeGreaterThan(1));
  });

  it('cancelling the RESET_PASSWORD prompt is silent and returns to the dialog (E-3)', async () => {
    const api = mockApi(routes({ reauth: ['RESET_PASSWORD'] }));
    await openDialog(api);
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    const pw = tempPassword();
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Set Password/ }));
    await screen.findByPlaceholderText('Enter your password');
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).slice(-1)[0]);
    await waitFor(() => expect(screen.queryByPlaceholderText('Enter your password')).toBeNull());
    expect(api.calls('POST', '/api/users/u-1/reset-password')).toHaveLength(0);
    expect(screen.queryByText(/Cancelled/)).toBeNull();
    // still on the temporary-password dialog, same password, ready to confirm again
    expect(screen.getByText(/A temporary password has been generated/)).toBeInTheDocument();
    expect(tempPassword()).toBe(pw);
    expect(screen.getByRole('button', { name: /Confirm & Set Password/ })).toBeEnabled();
  });

  it('a refused reset is reported in the page banner', async () => {
    const api = mockApi(routes({ extra: [{ method: 'POST', path: '/api/users/u-1/reset-password', status: 400, body: { error: 'PASSWORD_REUSED', message: 'Password was used recently' } }] }));
    await openDialog(api);
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Set Password/ }));
    expect(await screen.findByText('Password was used recently')).toBeInTheDocument();
  });

  it('RESET_PASSWORD under re-auth sends newPassword plus the signature', async () => {
    const api = mockApi(routes({ reauth: ['RESET_PASSWORD'], extra: [{ method: 'POST', path: '/api/users/u-1/reset-password', body: { ok: true } }] }));
    await waitFor(() => true);
    await openDialog(api);
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    const pw = tempPassword();
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Set Password/ }));
    fireEvent.change(await screen.findByPlaceholderText('Enter your password'), { target: { value: 'adm' } });
    fireEvent.click(screen.getByRole('button', { name: /^(Confirm|Verify)/ }));
    await waitFor(() => expect(api.calls('POST', '/api/users/u-1/reset-password')).toHaveLength(1));
    const sent = api.calls('POST', '/api/users/u-1/reset-password')[0];
    expect(sent.json).toEqual({ newPassword: pw, reason: RESET_REASON, _currentPassword: 'adm' });
    expect(sent.headers['x-reauth-password']).toBe('adm');
  });
});

describe('Edit User — accessibility + console', () => {
  it('every control is named by its label — form and temporary-password dialog — and the page logs nothing', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true });
    const api = mockApi(routes());
    open(api);
    await waitFor(() => expect(byValue('Jane Doe')).toBeInTheDocument());
    expect(screen.getByLabelText(/^User ID/)).toHaveValue('jdoe');
    expect(screen.getByLabelText(/^Full Name/)).toHaveValue('Jane Doe');
    expect(screen.getByLabelText(/^Email/)).toHaveValue('jane@x.io');
    expect(screen.getByLabelText(/^Department/)).toHaveValue('QC');
    expect(screen.getByLabelText(/^Role/)).toHaveAttribute('name', 'role');
    expectAllControlsNamed();
    expect(unlabeledControls()).toEqual({ none: [], placeholderOnly: [] });
    fireEvent.click(screen.getByRole('button', { name: /Generate Temporary Password/ }));
    await screen.findByText(/A temporary password has been generated/);
    expect(screen.getByLabelText('Temporary Password')).toHaveAttribute('readonly');
    expectAllControlsNamed();
    expect(unlabeledControls()).toEqual({ none: [], placeholderOnly: [] });
    expect(con.errors).toEqual([]);
    expect(con.warnings).toEqual([]);
    expect(api.unmatched).toEqual([]);
  });
});
