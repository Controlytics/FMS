/**
 * FcrTaskCard — the ONE FCR task card (web My Tasks + tablet My Tasks, 2026-12-01).
 * The page behaviour is in routes/my-tasks/__tests__/my-tasks-fcr.test.tsx; this
 * pins what the tablet relies on: the Clean button only with onClean AND
 * canClean, "View only" without the permission, retired filters named, and every
 * control labelled.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { mockApi, renderPage } from '@/test-utils/page-harness';
import { baseRoutes, usePageTestLifecycle, SA } from '../../routes/filter-management/__tests__/fm-test-kit';
import { DT_UTC } from '../../routes/cleaning-cycles/__tests__/cycles-fixtures';
import type { ReactElement } from 'react';
import { FcrTaskCard, fcrCleanPath, type FcrTask } from '../fcr-task-card';

usePageTestLifecycle();

const TASK: FcrTask = {
  id: 'i1', itemType: 'AHU', filterId: null, filterName: null, ahuId: 'a1', ahuName: 'AHU-7', areaId: 'ar', areaName: 'Area 1',
  blockId: 'b', blockName: 'Block A', requestId: 'r1', requestNumber: 'FCR-000007', requestedByName: 'req', requestRemarks: 'visible dust',
  approvedByName: 'qa', approvedAt: '2026-10-01T06:00:00.000Z', completedAt: null, status: 'open', progress: { done: 0, total: 2 },
  filters: [
    { filterId: 'f1', filterName: 'F-1', done: false, cleanedAt: null },
    { filterId: 'f2', filterName: 'F-2', done: false, cleanedAt: null, retired: true },
    { filterId: 'f3n', filterName: 'F-3-R1', done: true, cleanedAt: '2026-10-02T06:00:00.000Z', replacedFromId: 'f3', replacedFromName: 'F-3' },
  ],
};
// Waits for the configured date format to arrive (the card formats with it), so no update lands after the test.
async function render(el: ReactElement) {
  const r = renderPage(el, { user: SA, api: mockApi([DT_UTC, ...baseRoutes()]) });
  expect(await screen.findByText('Acknowledged by qa on 2026-10-01')).toBeInTheDocument();
  return r;
}

describe('FcrTaskCard', () => {
  it('Clean calls onClean with the task; without the permission the card says View only; without onClean nothing', async () => {
    const onClean = vi.fn();
    const { unmount } = await render(<FcrTaskCard task={TASK} onClean={onClean} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clean' }));
    expect(onClean).toHaveBeenCalledWith(TASK);
    unmount();
    const r2 = await render(<FcrTaskCard task={TASK} onClean={onClean} canClean={false} />);
    expect(screen.queryByRole('button', { name: 'Clean' })).toBeNull();
    expect(screen.getByText('View only')).toBeInTheDocument();
    r2.unmount();
    await render(<FcrTaskCard task={TASK} />);
    expect(screen.queryByRole('button', { name: 'Clean' })).toBeNull();
    expect(screen.queryByText('View only')).toBeNull();
  });

  it('a retired place reads "Retired — not required"; a replacement names the filter it replaced; every control has a name', async () => {
    await render(<FcrTaskCard task={TASK} onClean={() => {}} defaultExpanded />);
    const card = screen.getByTestId('fcr-task-card');
    expect(within(card).getAllByTestId('fcr-task-filter').map((li) => li.textContent)).toEqual(['F-1· To clean', 'F-2· Retired — not required', 'F-3-R1(replaced F-3)· Done']);
    for (const el of Array.from(card.querySelectorAll<HTMLElement>('button'))) expect(el).toHaveAccessibleName();
    expect(screen.getByRole('button', { name: 'Hide filters of AHU-7' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('a request opened at once (2026-12-05) has no acknowledgement: the card says when it was requested', async () => {
    const open: FcrTask = { ...TASK, approvedByName: null, approvedAt: null, requestedAt: '2026-12-05T06:00:00.000Z' };
    renderPage(<FcrTaskCard task={open} onClean={() => {}} />, { user: SA, api: mockApi([DT_UTC, ...baseRoutes()]) });
    expect(await screen.findByText('Requested on 2026-12-05')).toBeInTheDocument();
    expect(screen.queryByText(/Acknowledged/)).toBeNull();
  });
});

describe('fcrCleanPath (web Clean: My Tasks and the FCR page)', () => {
  it('Filter Operations on the AHU, the filter too for a filter task, with the reason FCR', () => {
    expect(fcrCleanPath({ itemType: 'AHU', ahuId: 'a1', filterId: null })).toBe('/filters?ahuId=a1&reason=FCR');
    expect(fcrCleanPath({ itemType: 'FILTER', ahuId: 'a2', filterId: 'f4' })).toBe('/filters?ahuId=a2&filterId=f4&reason=FCR');
    // An AHU task never narrows to a filter; a missing AHU still keeps the reason.
    expect(fcrCleanPath({ itemType: 'AHU', ahuId: 'a1', filterId: 'f9' })).toBe('/filters?ahuId=a1&reason=FCR');
    expect(fcrCleanPath({ itemType: 'FILTER', ahuId: null, filterId: 'f4' })).toBe('/filters?filterId=f4&reason=FCR');
  });
});
