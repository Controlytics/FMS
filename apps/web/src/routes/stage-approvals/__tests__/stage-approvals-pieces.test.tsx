/**
 * SEC-15 (operator 2026-12-14): a bulk decision is sent in pieces of at most MAX_LIST_ITEMS (5,000) ids, the API's
 * limit per request, and the pieces' answers are read as one. The piece size is made 1 here (the shared inPieces is
 * wrapped), so two selected rows show it without rendering 5,001 rows.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, within, configure } from '@testing-library/react';
import { mockApi, renderPage, type MockRequest } from '@/test-utils/page-harness';
import { baseRoutes, usePageTestLifecycle, role } from '../../filter-management/__tests__/fm-test-kit';
import { DT_UTC } from '../../cleaning-cycles/__tests__/cycles-fixtures';

vi.mock('@digilog/shared', async (orig) => {
  const actual = await orig<typeof import('@digilog/shared')>();
  return { ...actual, inPieces: <T,>(items: readonly T[]) => actual.inPieces(items, 1) };
});

import { StageApprovalsPage } from '../index';

usePageTestLifecycle();
configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 30000 });

const AT = '2026-10-20T09:15:00.000Z';
const row = (id: string) => ({
  id, cycleId: `cyc-${id}`, filterId: `f-${id}`, stageKey: 'WASH_OUT', status: 'PENDING', approverRole: 'QA',
  rejectToStateKey: 'WASH_IN', attemptSeq: 1, requestedByName: 'opr1', requestedAt: AT, stageDetails: null,
  detailsSnapshot: { filterName: `FLT-${id}`, block: 'Block A', area: 'Area 1', ahu: 'AHU-1', ahuType: 'Recirculation', micronSize: '5', filterType: 'HEPA', filterDimensions: '610x610', filterSet: 'SET_A' },
});
const DECIDER = role('QA', ['STAGE_APPROVAL_VIEW', 'STAGE_APPROVAL_DECIDE']);

describe('Stage Approvals: a bulk decision goes in pieces (SEC-15)', () => {
  it('one request per piece, and the pieces are read as one answer', async () => {
    const api = mockApi([
      { method: 'POST', path: '/api/stage-approvals/bulk-decide', body: (req: MockRequest) => ({
        results: req.json.ids.map((id: string) => (id === 'b' ? { id, status: 'failed', error: { message: 'stale' } } : { id, status: 'ok' })),
      }) },
      { path: '/api/stage-approvals/queue', body: { data: [row('a'), row('b')] } },
      { path: '/api/stage-approvals', body: { data: [] } },
      { path: '/api/users', body: { data: [] } },
      { path: '/api/roles/active', body: [{ name: 'QA', displayName: 'Quality Assurance', color: 'bg-emerald-600' }] },
      { path: '/api/roles', body: [{ name: 'QA', displayName: 'Quality' }] },
      DT_UTC,
      ...baseRoutes({ reauthActions: [] }),
    ]);
    renderPage(<StageApprovalsPage />, { user: DECIDER, api });
    await screen.findByText('FLT-a');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve Selected (2)' }));
    fireEvent.change(screen.getByPlaceholderText('What was checked (required, applies to all)'), { target: { value: 'checked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve 2' }));

    const h = await screen.findByRole('heading', { name: 'Partially done' });
    expect(h.closest('[role="dialog"]') as HTMLElement).toHaveTextContent('1 approved, 1 failed: FLT-b');
    fireEvent.click(within(h.closest('[role="dialog"]') as HTMLElement).getByRole('button', { name: 'OK' }));

    const posts = api.calls('POST', '/api/stage-approvals/bulk-decide');
    expect(posts.map((p) => p.json)).toEqual([
      { ids: ['a'], action: 'approve', remarks: 'checked' },
      { ids: ['b'], action: 'approve', remarks: 'checked' },
    ]);
  });
});
