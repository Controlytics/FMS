/**
 * "AHU is ON" on the Filters page (AHU ON/OFF, 2026-12-01).
 *
 * The server refuses a write to a filter of a running AHU with 409
 * AHU_RUNNING; the api-client opens ONE global popup
 * (components/ahu-running-dialog.tsx, mounted in AppLayout and rendered here
 * beside the page). The page must not add its own toast / inline error with the
 * same sentence, must unlock its form, and a bulk summary names the held filters
 * "AHU is ON" while the popup names the AHUs.
 */
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { AhuRunningDialog } from '@/components/ahu-running-dialog';
import { AHU_RUNNING_MESSAGE } from '@/lib/ahu-running-events';
import { usePageTestLifecycle, role, continueApprovedEdit } from './fm-test-kit';
import { setupApi, renderFilters, openFiltersTab, row, field, panel, card, giveReason } from './filter-list-fixtures';
import type { MockApi, TestUser } from '@/test-utils/page-harness';

usePageTestLifecycle();

const ROLE = role('SUPERVISOR', [
  'ASSET_READ', 'FILTER_RFID_MANAGE', 'FILTER_RETIRE', 'FILTER_REPLACE', 'FILTER_STATUS_UPDATE', 'FILTER_EDIT', 'FILTER_DELETE',
]);
const bulkBar = () => screen.getByText(/filter\(s\) selected/).closest('.rounded-xl') as HTMLElement;

/** The server's refusal, as `assertAhusNotRunning` sends it. */
const running = (...ahus: Array<[id: string, name: string]>) => ({
  status: 409,
  body: { error: 'AHU_RUNNING', message: AHU_RUNNING_MESSAGE, details: { ahus: ahus.map(([id, name]) => ({ id, name })) } },
});

function renderWithPopup(user: TestUser, api: MockApi) {
  const view = renderFilters(user, api);
  render(<AhuRunningDialog />);
  return view;
}

/** The popup is open, names exactly these AHUs, and the sentence is on screen ONCE (no second toast). */
async function expectOnePopup(names: string[]) {
  const popup = await screen.findByTestId('ahu-running-dialog');
  expect(within(popup).getByRole('list', { name: 'AHUs that are ON' }).textContent).toBe(names.join(''));
  expect(screen.getAllByText(AHU_RUNNING_MESSAGE)).toHaveLength(1);
  return popup;
}

describe('Filters page — a write refused with AHU_RUNNING shows the one popup, never a second message', () => {
  it('RFID assign: popup only; the panel unlocks with the tag and the reason kept', async () => {
    const api = setupApi({ extra: [{ method: 'POST', path: '/api/assets/identifiers', ...running(['a1', 'AHU-01']) }] });
    renderWithPopup(ROLE, api);
    await openFiltersTab();
    fireEvent.click(within(row('PF-002')).getByTitle('RFID Tag'));
    const p = panel('RFID Tag Management');
    fireEvent.change(screen.getByPlaceholderText('Scan RFID tag or type tag ID...'), { target: { value: 'E200CC' } });
    giveReason('initial tagging', p);
    fireEvent.click(within(p).getByRole('button', { name: 'Assign Tag' }));
    await expectOnePopup(['AHU-01']);
    expect(screen.queryByText('Failed to assign tag')).toBeNull();
    expect(within(p).getByRole('button', { name: 'Assign Tag' })).toBeEnabled();
    expect((within(p).getByLabelText(/^Reason/) as HTMLTextAreaElement).value).toBe('initial tagging');
  });

  it('retire: popup only (no "Action Failed"); the panel keeps its remarks and unlocks', async () => {
    const api = setupApi({ extra: [{ method: 'POST', path: '/api/filters/f1/retire', ...running(['a1', 'AHU-01']) }] });
    renderWithPopup(ROLE, api);
    await openFiltersTab();
    fireEvent.click(within(row('PF-001')).getByTitle('Retire / Replace'));
    const p = panel('Retire / Replace Filter');
    fireEvent.change(within(p).getByPlaceholderText(/reason for retirement/), { target: { value: 'Damaged' } });
    fireEvent.click(within(p).getByRole('button', { name: 'Retire Filter' }));
    const popup = await expectOnePopup(['AHU-01']);
    expect(screen.queryByText('Action Failed')).toBeNull();
    fireEvent.click(within(popup.closest('[role="dialog"]') as HTMLElement).getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(screen.queryByTestId('ahu-running-dialog')).toBeNull());
    expect(within(panel('Retire / Replace Filter')).getByDisplayValue('Damaged')).toBeInTheDocument();
    expect(within(panel('Retire / Replace Filter')).getByRole('button', { name: 'Retire Filter' })).toBeEnabled();
  });

  it('filter edit: popup only, no inline error; the dialog stays open and unlocked', async () => {
    const api = setupApi({ extra: [{ method: 'PUT', path: '/api/hierarchy/filters/f1', ...running(['a1', 'AHU-01']) }] });
    renderWithPopup(ROLE, api);
    await openFiltersTab();
    fireEvent.click(within(row('PF-001')).getByTitle('Edit Filter'));
    await continueApprovedEdit();
    const dlg = card('Edit Filter');
    giveReason('label misprinted', dlg);
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save Changes' }));
    await expectOnePopup(['AHU-01']);
    // The popup can open a render before the refused save settles (the button reads
    // "Saving..." until then); wait for the settled dialog, never assume it.
    await waitFor(() => expect(within(card('Edit Filter')).getByRole('button', { name: 'Save Changes' })).toBeEnabled());
  });

  it('bulk status: the held filter is listed as "AHU is ON" in the summary; the popup names its AHU', async () => {
    const opt = (state: string, classification: string) => ({ state, classification, allowed: classification !== 'SKIP', isCurrent: classification === 'SAME', startsCycle: false });
    // Moving into a cleaning stage asks for a cleaning reason (the panel's rule).
    const reasons = [{ key: 'PM', name: 'Preventive' }];
    const api = setupApi({ extra: [
      { path: '/api/filters/f1/stage-options', body: { hasProfile: true, options: [opt('WASH_IN', 'SAME'), opt('WASH_OUT', 'FORWARD')], cleaningReasons: reasons } },
      { path: '/api/filters/f2/stage-options', body: { hasProfile: true, options: [opt('WASH_IN', 'SAME'), opt('WASH_OUT', 'FORWARD')], cleaningReasons: reasons } },
      { method: 'PATCH', path: '/api/assets/instances/f1/lifecycle-state', body: {} },
      { method: 'PATCH', path: '/api/assets/instances/f2/lifecycle-state', ...running(['a2', 'AHU-02']) },
    ] });
    renderWithPopup(ROLE, api);
    await openFiltersTab();
    fireEvent.click(within(row('PF-001')).getByRole('checkbox'));
    fireEvent.click(within(row('PF-002')).getByRole('checkbox'));
    fireEvent.click(within(bulkBar()).getByRole('button', { name: 'Update Status' }));
    const p = panel('Bulk Status Update');
    const sel = field('New Status', p);
    await waitFor(() => expect(within(sel).getByRole('option', { name: /^Wash Out/ })).toBeInTheDocument());
    fireEvent.change(sel, { target: { value: 'WASH_OUT' } });
    fireEvent.change(field('Remarks', p), { target: { value: 'Batch move' } });
    fireEvent.change(field('Cleaning Reason', p), { target: { value: 'PM' } });
    fireEvent.click(within(p).getByRole('button', { name: 'Update 2 Filter(s)' }));
    expect(await screen.findByText('Bulk Status Update — 1 updated, 1 skipped')).toBeInTheDocument();
    expect(screen.getByText(/• AHU is ON — PF-002/)).toBeInTheDocument();
    await expectOnePopup(['AHU-02']);
  });

  it('bulk retire on two running AHUs: ONE popup with both names; the summary says "AHU is ON"', async () => {
    const api = setupApi({ extra: [
      { method: 'POST', path: '/api/filters/f1/retire', ...running(['a1', 'AHU-01']) },
      { method: 'POST', path: '/api/filters/f2/retire', ...running(['a2', 'AHU-02']) },
    ] });
    renderWithPopup(ROLE, api);
    await openFiltersTab();
    fireEvent.click(within(row('PF-001')).getByRole('checkbox'));
    fireEvent.click(within(row('PF-002')).getByRole('checkbox'));
    fireEvent.click(within(bulkBar()).getByRole('button', { name: 'Retire' }));
    const p = panel('Bulk Retirement');
    fireEvent.change(within(p).getByPlaceholderText('Enter reason for retirement...'), { target: { value: 'Obsolete' } });
    fireEvent.click(within(p).getByRole('button', { name: 'Retire 2 Filter(s)' }));
    expect(await screen.findByText('2 filter(s) failed — AHU is ON')).toBeInTheDocument();
    expect(screen.getAllByTestId('ahu-running-dialog')).toHaveLength(1);
    await expectOnePopup(['AHU-01', 'AHU-02']);
  });

  it('filter delete (always signed): popup only, no "Delete failed"', async () => {
    const api = setupApi({ extra: [{ method: 'DELETE', path: '/api/hierarchy/filters/f1', ...running(['a1', 'AHU-01']) }] });
    renderWithPopup(ROLE, api);
    await openFiltersTab();
    fireEvent.click(within(row('PF-001')).getByTitle('Delete Filter'));
    const dlg = card(/Delete Filter/);
    giveReason('entered twice by mistake', dlg);
    fireEvent.click(within(dlg).getByRole('button', { name: /^Delete/ }));
    await expectOnePopup(['AHU-01']);
    expect(screen.queryByText('Delete failed')).toBeNull();
  });
});
