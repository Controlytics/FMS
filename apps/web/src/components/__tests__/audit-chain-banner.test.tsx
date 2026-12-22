import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, cleanup, waitFor } from '@testing-library/react';
import { mockApi, renderPage, type TestUser } from '@/test-utils/page-harness';
import { commonConfigRoutes } from '@/routes/users/__tests__/support/page-findings';
import { AuditChainBanner } from '../audit-chain-banner';

/**
 * WAPT-46 (WAPT review 2026-12-15, operator 2026-12-22 "A", DECISIONS #106): the nightly audit trail check warns the
 * Super Admin when the trail is not intact, or has changed since the check. The endpoint is SUPER_ADMIN-only, so no
 * other role may even ask.
 */
const SA: TestUser = { id: 'u-sa', fullName: 'Asha Rao', role: 'SUPER_ADMIN', permissions: [] };
const OP: TestUser = { id: 'u-op', fullName: 'Op One', role: 'OPERATOR', permissions: [] };
const URL = '/api/system-health/audit-chain';
const result = (over: Record<string, unknown> = {}) => ({
  checkedAt: '2026-12-22T02:30:00.000Z', durationSeconds: 12.5, intact: false, problemCount: 3, totalRows: 1451, highestPosition: 23430,
  problems: [
    { kind: 'CHAIN_START_MISSING', label: 'The oldest records are missing', count: 1 },
    { kind: 'PER_ROW_CHECKSUM_MISMATCH', label: 'Records whose content no longer matches their seal', count: 2 },
  ],
  notes: [{ kind: 'EDITED_WITH_RECORD', label: 'Records a Super Admin edited, checked against the record of the edit', count: 4 }],
  firstProblems: [
    { position: 18233, kind: 'CHAIN_START_MISSING', label: 'The oldest records are missing' },
    { position: 20001, kind: 'PER_ROW_CHECKSUM_MISMATCH', label: 'Records whose content no longer matches their seal' },
  ],
  ...over,
});
const route = (body: unknown) => ({ path: URL, body });

afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('audit trail check banner', () => {
  it('PROBLEMS: tells a Super Admin, in red, how many problems, which kinds, where, and that nothing was changed', async () => {
    renderPage(<AuditChainBanner />, { user: SA, api: mockApi([...commonConfigRoutes(), route({ state: 'PROBLEMS', warning: true, running: false, result: result() })]) });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/The audit trail is not intact: the check on .+ found 3 problems\./);
    expect(alert).toHaveTextContent('The oldest records are missing: 1');
    expect(alert).toHaveTextContent('Records whose content no longer matches their seal: 2');
    expect(alert).toHaveTextContent('First at record positions 18233, 20001.');
    expect(alert).toHaveTextContent(/The check changed nothing/);
    expect(alert).toHaveTextContent(/security log/);
    // Notes are not problems and are not shown.
    expect(alert).not.toHaveTextContent(/edited/);
    expect(alert.className).toMatch(/red/);
  });

  it('uses the singular for one problem at one position', async () => {
    const one = result({ problemCount: 1, problems: [{ kind: 'CHAIN_TAIL_MISSING', label: 'The newest records are missing', count: 1 }], firstProblems: [{ position: 5, kind: 'CHAIN_TAIL_MISSING', label: 'The newest records are missing' }] });
    renderPage(<AuditChainBanner />, { user: SA, api: mockApi([...commonConfigRoutes(), route({ state: 'PROBLEMS', warning: true, running: false, result: one })]) });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/found 1 problem\./);
    expect(alert).toHaveTextContent('First at record position 5.');
  });

  it('CHANGED_SINCE_CHECK: amber, says the old result no longer applies and when it is checked again, without repeating it', async () => {
    renderPage(<AuditChainBanner />, { user: SA, api: mockApi([...commonConfigRoutes(), route({ state: 'CHANGED_SINCE_CHECK', warning: true, running: false, result: result() })]) });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The audit trail has changed since its last check.');
    expect(alert).toHaveTextContent(/no longer applies/);
    expect(alert).toHaveTextContent(/02:30, or now with Run now on the Services page/);
    expect(alert).not.toHaveTextContent(/not intact/);
    expect(alert.className).toMatch(/amber/);
  });

  it('shows nothing when the trail was intact, or has not been checked yet', async () => {
    for (const body of [
      { state: 'INTACT', warning: false, running: false, result: result({ intact: true, problemCount: 0, problems: [], firstProblems: [] }) },
      { state: 'NOT_CHECKED', warning: false, running: false, result: null },
    ]) {
      const api = mockApi([...commonConfigRoutes(), route(body)]);
      renderPage(<AuditChainBanner />, { user: SA, api });
      await waitFor(() => expect(api.calls('GET', URL)).toHaveLength(1));
      expect(screen.queryByRole('alert')).toBeNull();
      cleanup();
    }
  });

  it('never asks for another role', async () => {
    const api = mockApi([...commonConfigRoutes(), route({ state: 'PROBLEMS', warning: true, running: false, result: result() })]);
    renderPage(<AuditChainBanner />, { user: OP, api });
    await waitFor(() => expect(api.calls('GET', '/api/auth/me')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(api.calls('GET', URL)).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
