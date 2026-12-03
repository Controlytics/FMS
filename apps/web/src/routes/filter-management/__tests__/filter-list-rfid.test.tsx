import { describe, it, expect } from 'vitest';
import { screen, fireEvent, within, waitFor } from '@testing-library/react';
import { usePageTestLifecycle, role, passReauth, expectSigned, reauthOnce } from './fm-test-kit';
import { setupApi, renderFilters, openFiltersTab, row, panel, cancelReauth, waitForReauthConfig, giveReason } from './filter-list-fixtures';

usePageTestLifecycle();

const RFID_ROLE = role('SUPERVISOR', ['ASSET_READ', 'FILTER_RFID_MANAGE']);
const tagInput = () => screen.getByPlaceholderText('Scan RFID tag or type tag ID...');

describe('Filters page — RFID tag panel', () => {
  it('assigns a normalised tag (doubled, lower-case scan collapses) to a filter with no RFID', async () => {
    const api = setupApi({ extra: [{ method: 'POST', path: '/api/assets/identifiers', status: 201, body: { id: 'id9' } }] });
    renderFilters(RFID_ROLE, api);
    await openFiltersTab();
    fireEvent.click(within(row('PF-002')).getByTitle('RFID Tag'));
    const p = panel('RFID Tag Management');
    expect(p).toHaveTextContent('PF-002');
    // a non-RFID identifier is listed with its type + label and a Remove button
    expect(p).toHaveTextContent('QR-2');
    expect(p).toHaveTextContent('QR — door');
    expect(within(p).getByRole('button', { name: 'Remove' })).toBeInTheDocument();
    const assign = within(p).getByRole('button', { name: 'Assign Tag' });
    expect(assign).toBeDisabled();
    fireEvent.change(tagInput(), { target: { value: ' e200cce200cc ' } });
    // 2026-12-01 (D2): the reason is mandatory (>= 3) — Assign waits for it.
    expect(assign).toBeDisabled();
    giveReason(' ok ', p);
    expect(assign).toBeDisabled();
    giveReason('  initial tagging  ', p);
    fireEvent.click(assign);
    expect(await screen.findByText('Tag "E200CC" assigned to PF-002')).toBeInTheDocument();
    expect(api.calls('POST', '/api/assets/identifiers')[0].json).toEqual({ assetId: 'f2', identifierType: 'RFID', identifierValue: 'E200CC', isPrimary: true, reason: 'initial tagging' });
    expect((tagInput() as HTMLInputElement).value).toBe('');
    // the reason is cleared with the tag, so the next action asks again
    expect((within(p).getByLabelText(/^Reason/) as HTMLTextAreaElement).value).toBe('');
  });

  it('re-entering the held tag is refused locally ("Already assigned"), with no request', async () => {
    const api = setupApi();
    renderFilters(RFID_ROLE, api);
    await openFiltersTab();
    fireEvent.click(within(row('PF-001')).getByTitle('RFID Tag'));
    const p = panel('RFID Tag Management');
    expect(within(p).getByText('E200AA')).toBeInTheDocument();
    fireEvent.change(tagInput(), { target: { value: 'e200aa' } });
    giveReason('tag damaged', p);
    fireEvent.click(within(p).getByRole('button', { name: 'Replace Tag' }));
    expect(await screen.findByText('Already assigned')).toBeInTheDocument();
    expect(screen.getByText('Tag "E200AA" is already assigned to PF-001')).toBeInTheDocument();
    expect(api.calls('POST', '/api/assets/identifiers')).toHaveLength(0);
  });

  it('a different tag on a tagged filter asks to replace; Cancel clears; confirm sends replaceExisting', async () => {
    const api = setupApi({ extra: [{ method: 'POST', path: '/api/assets/identifiers', status: 201, body: {} }] });
    renderFilters(RFID_ROLE, api);
    await openFiltersTab();
    fireEvent.click(within(row('PF-001')).getByTitle('RFID Tag'));
    const p = panel('RFID Tag Management');
    fireEvent.change(tagInput(), { target: { value: 'e200dd' } });
    giveReason('tag damaged', p);
    fireEvent.click(within(p).getByRole('button', { name: 'Replace Tag' }));
    const confirm = await screen.findByTestId('rfid-replace-confirm');
    expect(confirm).toHaveTextContent('PF-001 already has tag E200AA. Replace it with E200DD?');
    // editing the value withdraws the pending confirmation
    fireEvent.change(tagInput(), { target: { value: 'e200dd1' } });
    expect(screen.queryByTestId('rfid-replace-confirm')).toBeNull();
    fireEvent.change(tagInput(), { target: { value: 'e200dd' } });
    fireEvent.click(within(p).getByRole('button', { name: 'Replace Tag' }));
    fireEvent.click(within(await screen.findByTestId('rfid-replace-confirm')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('rfid-replace-confirm')).toBeNull();
    expect((tagInput() as HTMLInputElement).value).toBe('');
    expect(api.calls('POST', '/api/assets/identifiers')).toHaveLength(0);

    fireEvent.change(tagInput(), { target: { value: 'e200dd' } });
    fireEvent.click(within(p).getByRole('button', { name: 'Replace Tag' }));
    fireEvent.click(within(await screen.findByTestId('rfid-replace-confirm')).getByRole('button', { name: 'Replace Tag' }));
    expect(await screen.findByText('Tag "E200AA" replaced by "E200DD" on PF-001')).toBeInTheDocument();
    expect(api.calls('POST', '/api/assets/identifiers')[0].json).toEqual({
      assetId: 'f1', identifierType: 'RFID', identifierValue: 'E200DD', isPrimary: true, reason: 'tag damaged', replaceExisting: true,
    });
  });

  it('a refused assign (tag held by another filter) toasts the reason and unlocks the panel', async () => {
    const api = setupApi({ extra: [{ method: 'POST', path: '/api/assets/identifiers', status: 409, body: { error: 'IDENTIFIER_IN_USE', message: 'Tag E200EE is assigned to PF-777' } }] });
    renderFilters(RFID_ROLE, api);
    await openFiltersTab();
    fireEvent.click(within(row('HF-007')).getByTitle('RFID Tag'));
    const p = panel('RFID Tag Management');
    expect(p).toHaveTextContent('No tags assigned to this filter');
    fireEvent.change(tagInput(), { target: { value: 'E200EE' } });
    giveReason('initial tagging', p);
    fireEvent.click(within(p).getByRole('button', { name: 'Assign Tag' }));
    expect(await screen.findByText('Tag E200EE is assigned to PF-777')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(within(panel('RFID Tag Management')).getByRole('button', { name: 'Assign Tag' })).toBeEnabled();
    expect((tagInput() as HTMLInputElement).value).toBe('E200EE');
  });

  it('unassign: DELETE /api/assets/identifiers/:id; failure toasts; signed under re-auth', async () => {
    const api = setupApi({ extra: [
      { method: 'DELETE', path: '/api/assets/identifiers/id1', status: 500, times: 1, body: { error: 'X', message: 'DB unavailable' } },
      reauthOnce('DELETE', '/api/assets/identifiers/id1'),
      { method: 'DELETE', path: '/api/assets/identifiers/id1', status: 204 },
    ] });
    renderFilters(RFID_ROLE, api);
    await openFiltersTab();
    fireEvent.click(within(row('PF-001')).getByTitle('RFID Tag'));
    // 2026-12-01 (D2): Unassign waits for a reason (>= 3), sent in the DELETE body.
    expect(within(panel('RFID Tag Management')).getByRole('button', { name: 'Unassign' })).toBeDisabled();
    giveReason('  tag lost  ', panel('RFID Tag Management'));
    fireEvent.click(within(panel('RFID Tag Management')).getByRole('button', { name: 'Unassign' }));
    fireEvent.click(within(screen.getByTestId('rfid-remove-confirm')).getByRole('button', { name: 'Remove Tag' })); // asks first (A11, 2026-12-03)
    expect(await screen.findByText('DB unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    fireEvent.click(within(panel('RFID Tag Management')).getByRole('button', { name: 'Unassign' }));
    fireEvent.click(within(screen.getByTestId('rfid-remove-confirm')).getByRole('button', { name: 'Remove Tag' })); // asks first (A11, 2026-12-03)
    await passReauth();
    expect(await screen.findByText('Tag unassigned from filter')).toBeInTheDocument();
    const dels = api.calls('DELETE', '/api/assets/identifiers/id1');
    expect(dels).toHaveLength(3);
    expectSigned(dels[2]);
    expect(dels[0].json).toEqual({ reason: 'tag lost' });
    expect(dels[2].json).toMatchObject({ reason: 'tag lost' });
  });

  it('a cancelled assign prompt silently unlocks the panel; the panel closes from its backdrop', async () => {
    const api = setupApi({ base: { reauthActions: ['CREATE_ASSET_IDENTIFIER'] } });
    renderFilters(RFID_ROLE, api);
    await waitForReauthConfig(api);
    await openFiltersTab();
    fireEvent.click(within(row('PF-002')).getByTitle('RFID Tag'));
    fireEvent.change(tagInput(), { target: { value: 'E200FF' } });
    giveReason('initial tagging', panel('RFID Tag Management'));
    fireEvent.click(within(panel('RFID Tag Management')).getByRole('button', { name: 'Assign Tag' }));
    await cancelReauth();
    await waitFor(() => expect(within(panel('RFID Tag Management')).getByRole('button', { name: 'Assign Tag' })).toBeEnabled());
    expect(api.calls('POST', '/api/assets/identifiers')).toHaveLength(0);
    expect(screen.queryByText(/Cancelled/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'OK' })).toBeNull();
    const backdrop = panel('RFID Tag Management').previousElementSibling as HTMLElement;
    fireEvent.click(backdrop);
    expect(screen.queryByRole('heading', { name: 'RFID Tag Management' })).toBeNull();
  });
});
