import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, cleanup, waitFor } from '@testing-library/react';
import { mockApi, renderPage, type TestUser } from '@/test-utils/page-harness';
import { commonConfigRoutes } from '@/routes/users/__tests__/support/page-findings';
import { TlsCheckBanner } from '../tls-check-banner';

/**
 * S10 (security audit 2026-12-10; operator 2026-12-14 "Keep switch + warning", DECISIONS #76): while a check of the
 * e-mail or directory server is switched off, the Super Admin is told which, where to switch it on again and why it
 * matters. The endpoint is SUPER_ADMIN-only, so no other role may even ask.
 */
const SA: TestUser = { id: 'u-sa', fullName: 'Asha Rao', role: 'SUPER_ADMIN', permissions: [] };
const ADMIN: TestUser = { id: 'u-ad', fullName: 'Ad Min', role: 'ADMIN', permissions: ['CONFIG_READ', 'CONFIG_UPDATE'] };
const URL = '/api/system-health/tls-checks';
const found = {
  path: URL,
  body: {
    warning: true,
    off: [
      { key: 'email-certificate', label: 'E-mail (SMTP) server: its certificate is not checked', page: 'Notification Settings, E-mail' },
      { key: 'ldap-starttls', label: 'Directory (LDAP) server: the connection is not encrypted (StartTLS off)', page: 'LDAP / Active Directory' },
    ],
  },
};

afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('switched-off server checks banner', () => {
  it('names each switched-off check, the page to switch it on again, and the risk', async () => {
    renderPage(<TlsCheckBanner />, { user: SA, api: mockApi([...commonConfigRoutes(), found]) });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('A server check is switched off:');
    expect(alert).toHaveTextContent('E-mail (SMTP) server: its certificate is not checked, on Notification Settings, E-mail');
    expect(alert).toHaveTextContent('Directory (LDAP) server: the connection is not encrypted (StartTLS off), on LDAP / Active Directory');
    expect(alert).toHaveTextContent(/pretend to be that server and read its password/);
    expect(alert).toHaveTextContent(/Switch it on again unless that server cannot work with it on\./);
    expect(alert.querySelectorAll('li')).toHaveLength(2);
    expect(alert.className).toMatch(/amber/);
  });

  it('shows nothing while every check is on', async () => {
    const api = mockApi([...commonConfigRoutes(), { path: URL, body: { warning: false, off: [] } }]);
    renderPage(<TlsCheckBanner />, { user: SA, api });
    await waitFor(() => expect(api.calls('GET', URL)).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('never asks for another role, an Admin with configuration rights included', async () => {
    const api = mockApi([...commonConfigRoutes(), found]);
    renderPage(<TlsCheckBanner />, { user: ADMIN, api });
    await waitFor(() => expect(api.calls('GET', '/api/auth/me')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(api.calls('GET', URL)).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
