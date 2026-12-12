import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, cleanup, waitFor } from '@testing-library/react';
import { mockApi, renderPage, type TestUser } from '@/test-utils/page-harness';
import { commonConfigRoutes } from '@/routes/users/__tests__/support/page-findings';
import { HistoryReferenceBanner } from '../history-reference-banner';

/**
 * DB-12 (security audit 2026-12-10; operator 2026-12-11): the Super Admin is warned when the daily
 * history link check found history pointing to a record that no longer exists. The endpoint is
 * SUPER_ADMIN-only, so no other role may even ask.
 */
const SA: TestUser = { id: 'u-sa', fullName: 'Asha Rao', role: 'SUPER_ADMIN', permissions: [] };
const OP: TestUser = { id: 'u-op', fullName: 'Op One', role: 'OPERATOR', permissions: [] };
const URL = '/api/system-health/history-references';
const found = {
  path: URL,
  body: {
    result: {
      checkedAt: '2026-12-11T00:15:00.000Z',
      total: 3,
      broken: [
        { id: 'deviations.ahu_id', label: 'Deviations whose AHU no longer exists', count: 2 },
        { id: 'cleaning_cycles.filter_id', label: 'Cleaning cycles whose filter no longer exists', count: 1 },
      ],
    },
    warning: true,
  },
};

afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('history link check banner', () => {
  it('tells a Super Admin how many records point to nothing, which ones, and that nothing was changed', async () => {
    renderPage(<HistoryReferenceBanner />, { user: SA, api: mockApi([...commonConfigRoutes(), found]) });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('3 links in history records point to something that no longer exists.');
    expect(alert).toHaveTextContent('Deviations whose AHU no longer exists: 2');
    expect(alert).toHaveTextContent('Cleaning cycles whose filter no longer exists: 1');
    expect(alert).toHaveTextContent(/Nothing was changed/);
    expect(alert).toHaveTextContent(/error log/);
    expect(alert.className).toMatch(/amber/);
  });

  it('uses the singular for one link', async () => {
    const one = { path: URL, body: { result: { checkedAt: '2026-12-11T00:15:00.000Z', total: 1, broken: [{ id: 'fcr_items.ahu_id', label: 'FCR items whose AHU no longer exists', count: 1 }] }, warning: true } };
    renderPage(<HistoryReferenceBanner />, { user: SA, api: mockApi([...commonConfigRoutes(), one]) });
    expect(await screen.findByRole('alert')).toHaveTextContent('1 link in history records points to something that no longer exists.');
  });

  it('shows nothing when the check found nothing, or has not run yet', async () => {
    for (const body of [
      { result: { checkedAt: '2026-12-11T00:15:00.000Z', total: 0, broken: [] }, warning: false },
      { result: null, warning: false },
    ]) {
      const api = mockApi([...commonConfigRoutes(), { path: URL, body }]);
      renderPage(<HistoryReferenceBanner />, { user: SA, api });
      await waitFor(() => expect(api.calls('GET', URL)).toHaveLength(1));
      expect(screen.queryByRole('alert')).toBeNull();
      cleanup();
    }
  });

  it('never asks for another role', async () => {
    const api = mockApi([...commonConfigRoutes(), found]);
    renderPage(<HistoryReferenceBanner />, { user: OP, api });
    await waitFor(() => expect(api.calls('GET', '/api/auth/me')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(api.calls('GET', URL)).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
