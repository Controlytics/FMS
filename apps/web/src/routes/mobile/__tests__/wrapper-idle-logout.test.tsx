/**
 * Tablet idle logout (2026-12-03, D2, operator decision): the Password Policy's
 * Auto Logout applies on the tablet as on the web, but ONLINE only. Offline the
 * tablet never signs the operator out (their queued work could not be replayed
 * by anyone else), and the idle clock restarts when the link comes back.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { useMobileLifecycle, flush, currentPath } from './support/mobile-kit';
import { renderWrapper } from './support/wrapper-harness';
import { setOnline } from './support/fakes';

vi.mock('@/lib/connectivity', async () => (await import('./support/fakes')).connectivityModule);
vi.mock('@/lib/sync-engine', async () => (await import('./support/fakes')).syncEngineModule);
vi.mock('@/lib/sync-since', async () => (await import('./support/fakes')).syncSinceModule);
vi.mock('@/lib/offline-sync-service', async (orig) => ({ ...(await orig() as any), syncAllDataForOffline: (await import('./support/fakes')).fakeSyncAllDataForOffline }));
vi.mock('@capacitor/app', async () => (await import('./support/fakes')).capacitorAppModule);
vi.mock('../mobile-operations', () => ({ MobileOperationsPage: () => <div data-testid="ops">ops</div> }));
vi.mock('../../stage-approvals', () => ({ StageApprovalsPage: () => <div>Stage approvals web page</div> }));

useMobileLifecycle();

// idle 1.2 s, warning 0.6 s: the warning opens ~0.6 s after the last activity.
const fastPolicy = { path: '/api/config/password-policy/current', body: { autoLogoutEnabled: true, idleTimeoutMinutes: 0.02, warningMinutes: 0.01 } };
const warning = () => screen.queryByRole('heading', { name: /Session Timeout Warning/ });

describe('tablet idle logout (online only)', () => {
  it('online: warns, then signs out as idle_timeout and opens the sign-in page', async () => {
    const { api } = renderWrapper({ routes: [fastPolicy] });
    expect(await screen.findByRole('heading', { name: /Session Timeout Warning/ }, { timeout: 3000 })).toBeInTheDocument();
    await waitFor(() => expect(api.calls('POST', '/api/auth/logout')).toHaveLength(1), { timeout: 3000 });
    expect(api.calls('POST', '/api/auth/logout')[0].json).toEqual({ reason: 'idle_timeout' });
    await waitFor(() => expect(currentPath()).toBe('/m/login'));
    await flush();
  });

  it('"Continue Session" keeps the operator signed in', async () => {
    const { api } = renderWrapper({ routes: [fastPolicy] });
    await screen.findByRole('heading', { name: /Session Timeout Warning/ }, { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: 'Continue Session' }));
    await waitFor(() => expect(warning()).toBeNull());
    expect(api.calls('POST', '/api/auth/logout')).toHaveLength(0);
    await flush();
  });

  it('offline: never warns and never signs out; back online the clock starts again', async () => {
    const { api } = renderWrapper({ routes: [fastPolicy], online: false });
    await act(async () => { await new Promise((r) => setTimeout(r, 1500)); });
    expect(warning()).toBeNull();
    expect(api.calls('POST', '/api/auth/logout')).toHaveLength(0);
    await act(async () => { setOnline(true); });
    // Restarted at reconnection: no instant logout for the 1.5 s spent offline.
    expect(warning()).toBeNull();
    expect(api.calls('POST', '/api/auth/logout')).toHaveLength(0);
    expect(await screen.findByRole('heading', { name: /Session Timeout Warning/ }, { timeout: 3000 })).toBeInTheDocument();
    await flush();
  });

  it('auto logout switched off in the policy: no warning online', async () => {
    const { api } = renderWrapper({ routes: [{ ...fastPolicy, body: { ...fastPolicy.body, autoLogoutEnabled: false } }] });
    await act(async () => { await new Promise((r) => setTimeout(r, 1500)); });
    expect(warning()).toBeNull();
    expect(api.calls('POST', '/api/auth/logout')).toHaveLength(0);
    await flush();
  });
});
