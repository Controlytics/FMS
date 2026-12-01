/**
 * SendForReviewButton (coverage campaign 2026-10-21).
 *
 * The feature is switched OFF in code (`SEND_FOR_REVIEW_ENABLED = false`,
 * 2026-06-22): the component must render nothing, never build a snapshot and
 * never fetch the role / user lists it would need for its picker. The dialog
 * and send paths below that flag are unreachable without editing the
 * component, so they are reported as not covered rather than tested.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, screen, fireEvent, waitFor } from '@testing-library/react';
import { renderPage, mockApi, type MockRequest } from '@/test-utils/page-harness';
import { SendForReviewButton, SendForReview } from '../SendForReviewButton';

let consoleError: ReturnType<typeof vi.spyOn>;
let consoleWarn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  consoleError = vi.spyOn(console, 'error');
  consoleWarn = vi.spyOn(console, 'warn');
});
afterEach(() => {
  expect(consoleError).not.toHaveBeenCalled();
  expect(consoleWarn).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SendForReviewButton (feature disabled)', () => {
  it('renders nothing, builds no snapshot and requests nothing', async () => {
    const buildSnapshot = vi.fn(() => ({ title: 'T', sections: [] }));
    const api = mockApi([]);
    const { container } = renderPage(<div data-testid="host"><SendForReviewButton buildSnapshot={buildSnapshot} /></div>, { api });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(container.querySelector('[data-testid="host"]')).toBeEmptyDOMElement();
    expect(buildSnapshot).not.toHaveBeenCalled();
    expect(api.requests).toHaveLength(0);
  });
});

// The dialog behind the flag (2026-12-01). POST /api/report-reviews is gated by
// the SUBMIT_REPORT_REVIEW re-auth row: the send goes through useReauth and the
// page renders the prompt (it used to post directly and get a bare 401), and it
// carries the mandatory reason.
describe('SendForReview (the dialog behind the flag)', () => {
  const SNAP = { reportType: 'audit', title: 'Audit Trail', sections: [{ type: 'kv', rows: [] }] } as any;
  const routes = (actions: string[]) => mockApi([
    { path: '/api/config/action-reauth/my-actions', body: { actions } },
    { path: '/api/roles/active', body: [{ name: 'QA', displayName: 'Quality' }, { name: 'SUPER_ADMIN', displayName: 'Super Admin' }] },
    { path: '/api/users', body: { data: [] } },
    { method: 'POST', path: '/api/report-reviews', body: (req: MockRequest) => ({ id: 'rr1', status: 'PENDING_REVIEW', signed: !!req.json?._currentPassword }) },
  ]);
  const openDialog = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send for Review' }));
    const role = await screen.findByRole('combobox', { name: 'Send to role' });
    await screen.findByRole('option', { name: 'Quality' });
    return role;
  };

  it('Send waits for a role AND a reason of 3+ characters (trimmed)', async () => {
    const api = routes([]);
    renderPage(<SendForReview buildSnapshot={() => SNAP} />, { api, user: { role: 'OPERATOR' } });
    const role = await openDialog();
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    fireEvent.change(role, { target: { value: 'QA' } });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByTestId('send-for-review-reason'), { target: { value: '  ab  ' } });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByTestId('send-for-review-reason'), { target: { value: '  for QA sign-off  ' } });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    await waitFor(() => expect(api.calls('POST', '/api/report-reviews')).toHaveLength(1));
    expect(api.calls('POST', '/api/report-reviews')[0].json).toMatchObject({ assigneeRole: 'QA', reason: 'for QA sign-off', title: 'Audit Trail' });
    expect(await screen.findByText('Sent for review')).toBeInTheDocument();
  });

  it('with SUBMIT_REPORT_REVIEW on, the password is asked first and signs the request; cancelling sends nothing', async () => {
    const api = routes(['SUBMIT_REPORT_REVIEW']);
    renderPage(<SendForReview buildSnapshot={() => SNAP} />, { api, user: { role: 'OPERATOR' } });
    await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions').length).toBeGreaterThan(0));
    const role = await openDialog();
    fireEvent.change(role, { target: { value: 'QA' } });
    fireEvent.change(screen.getByTestId('send-for-review-reason'), { target: { value: 'for QA sign-off' } });

    // Cancel the prompt: nothing is sent and the dialog is usable again.
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Confirm Your Identity')).toBeInTheDocument();
    const box = screen.getByText('Confirm Your Identity').closest('.max-w-lg') as HTMLElement;
    fireEvent.click(Array.from(box.querySelectorAll('button')).find((b) => b.textContent === 'Cancel')!);
    await waitFor(() => expect(screen.queryByText('Confirm Your Identity')).toBeNull());
    expect(api.calls('POST', '/api/report-reviews')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();

    // Sign: the password rides in the header and the body.
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    fireEvent.change(await screen.findByPlaceholderText('Enter your password'), { target: { value: 'Secret@1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));
    await waitFor(() => expect(api.calls('POST', '/api/report-reviews')).toHaveLength(1));
    const post = api.calls('POST', '/api/report-reviews')[0];
    expect(post.headers['x-reauth-password']).toBe('Secret@1');
    expect(post.json).toMatchObject({ reason: 'for QA sign-off', _currentPassword: 'Secret@1' });
    expect(await screen.findByText('Sent for review')).toBeInTheDocument();
  });
});
