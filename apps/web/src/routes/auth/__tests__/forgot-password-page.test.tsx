import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { Routes, Route } from 'react-router-dom';
import { mockApi, renderPage, type MockRoute } from '@/test-utils/page-harness';
import { unlabeledControls, captureConsole, type ConsoleCapture } from '@/routes/users/__tests__/support/page-findings';
import { expectAllControlsNamed } from '@/components/__tests__/support/a11y';
import { brandingRoute, holdRequests, LocationProbe } from './support';
import { ForgotPasswordPage } from '../forgot-password';

let con: ConsoleCapture;
beforeEach(() => { con = captureConsole(); });
afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); con.restore(); vi.unstubAllGlobals(); });

function render(ui: React.ReactElement, at: string, routes: MockRoute[] = []) {
  const api = mockApi([brandingRoute(), ...routes]);
  renderPage(<><Routes><Route path={at} element={ui} /><Route path="*" element={null} /></Routes><LocationProbe /></>, { route: at, api });
  return api;
}

describe('Forgot password (signed out)', () => {
  it('refuses a blank / whitespace User ID without calling the server', async () => {
    const api = render(<ForgotPasswordPage />, '/forgot-password');
    expect(await screen.findByText('Enter your user ID. Your administrator will issue a temporary password.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText('Please enter your User ID')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('User ID'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(screen.getByText('Please enter your User ID')).toBeInTheDocument();
    expect(api.calls('POST', '/api/auth/forgot-password')).toHaveLength(0);
  });

  it('sends the trimmed User ID, shows the neutral confirmation, and "Back to sign in" goes to /login', async () => {
    const api = render(<ForgotPasswordPage />, '/forgot-password', [
      { method: 'POST', path: '/api/auth/forgot-password', body: { success: true } },
    ]);
    fireEvent.change(await screen.findByLabelText('User ID'), { target: { value: '  jdoe01 ' } });
    const hold = holdRequests(/forgot-password/);
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByRole('button', { name: 'Sending…' })).toBeDisabled();
    hold.release();
    expect(await screen.findByText('Request sent')).toBeInTheDocument();
    // does not reveal whether the account exists
    expect(screen.getByText(/If that user ID exists, your administrator has been notified/)).toBeInTheDocument();
    expect(api.calls('POST', '/api/auth/forgot-password')[0].json).toEqual({ username: 'jdoe01' });

    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'));
  });

  it('a server refusal is shown and the form stays usable', async () => {
    render(<ForgotPasswordPage />, '/forgot-password', [
      { method: 'POST', path: '/api/auth/forgot-password', status: 400, body: { error: 'X', message: 'Too many requests for this account' } },
    ]);
    fireEvent.change(await screen.findByLabelText('User ID'), { target: { value: 'jdoe01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText('Too many requests for this account')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send request' })).toBeEnabled();
  });

  it('a refusal with no message gets the generic retry text', async () => {
    render(<ForgotPasswordPage />, '/forgot-password', [
      { method: 'POST', path: '/api/auth/forgot-password', status: 500, body: { error: 'X', message: '' } },
    ]);
    fireEvent.change(await screen.findByLabelText('User ID'), { target: { value: 'jdoe01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText('Failed to submit request. Please try again.')).toBeInTheDocument();
  });

  it('the "Back to sign in" link above the heading points at /login; every control is named; nothing logged', async () => {
    const api = render(<ForgotPasswordPage />, '/forgot-password');
    expect(await screen.findByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
    expectAllControlsNamed();
    expect(unlabeledControls()).toEqual({ none: [], placeholderOnly: [] });
    expect(con.errors).toEqual([]);
    expect(con.warnings).toEqual([]);
    expect(api.unmatched).toEqual([]);
  });
});
