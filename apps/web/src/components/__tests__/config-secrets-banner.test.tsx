import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, cleanup, waitFor } from '@testing-library/react';
import { mockApi, renderPage, type TestUser } from '@/test-utils/page-harness';
import { commonConfigRoutes } from '@/routes/users/__tests__/support/page-findings';
import { ConfigSecretsBanner } from '../config-secrets-banner';

/**
 * DB-10 (security audit 2026-12-10; operator 2026-12-12): the Super Admin is told which stored e-mail, SMS and
 * directory passwords this server cannot read (a backup restored from another server), and where to type them
 * again. The endpoint is SUPER_ADMIN-only, so no other role may even ask.
 */
const SA: TestUser = { id: 'u-sa', fullName: 'Asha Rao', role: 'SUPER_ADMIN', permissions: [] };
const OP: TestUser = { id: 'u-op', fullName: 'Op One', role: 'OPERATOR', permissions: [] };
const URL = '/api/system-health/config-secrets';
const found = {
  path: URL,
  body: {
    keyed: true,
    warning: true,
    unreadable: [
      { configKey: 'notification-email', field: 'password', label: 'E-mail (SMTP) password', page: 'Notification Settings, E-mail' },
      { configKey: 'notification-sms', field: 'httpGatewayHeaders.Authorization', label: 'SMS gateway header "Authorization"', page: 'Notification Settings, SMS' },
      { configKey: 'ldap', field: 'bindPassword', label: 'Directory (LDAP) bind password', page: 'Directory (LDAP)' },
    ],
  },
};

afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('stored passwords banner', () => {
  it('tells a Super Admin which stored passwords cannot be read, where to type each one again, and what stops working', async () => {
    renderPage(<ConfigSecretsBanner />, { user: SA, api: mockApi([...commonConfigRoutes(), found]) });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('3 stored passwords cannot be read on this server. Type them again:');
    expect(alert).toHaveTextContent('E-mail (SMTP) password, on Notification Settings, E-mail');
    expect(alert).toHaveTextContent('SMS gateway header "Authorization", on Notification Settings, SMS');
    expect(alert).toHaveTextContent('Directory (LDAP) bind password, on Directory (LDAP)');
    expect(alert).toHaveTextContent(/restored backup/);
    expect(alert).toHaveTextContent(/counts as empty/);
    expect(alert.className).toMatch(/amber/);
  });

  it('uses the singular for one password', async () => {
    const one = { path: URL, body: { keyed: true, warning: true, unreadable: [found.body.unreadable[2]] } };
    renderPage(<ConfigSecretsBanner />, { user: SA, api: mockApi([...commonConfigRoutes(), one]) });
    expect(await screen.findByRole('alert')).toHaveTextContent('1 stored password cannot be read on this server. Type it again:');
  });

  it('shows nothing when every stored password can be read', async () => {
    const api = mockApi([...commonConfigRoutes(), { path: URL, body: { keyed: true, warning: false, unreadable: [] } }]);
    renderPage(<ConfigSecretsBanner />, { user: SA, api });
    await waitFor(() => expect(api.calls('GET', URL)).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('never asks for another role', async () => {
    const api = mockApi([...commonConfigRoutes(), found]);
    renderPage(<ConfigSecretsBanner />, { user: OP, api });
    await waitFor(() => expect(api.calls('GET', '/api/auth/me')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(api.calls('GET', URL)).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
