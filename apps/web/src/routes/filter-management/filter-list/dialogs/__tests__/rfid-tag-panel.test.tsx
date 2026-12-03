import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { useState } from 'react';
import { usePageTestLifecycle } from '../../../__tests__/fm-test-kit';
import { RfidTagPanel } from '../RfidTagPanel';

usePageTestLifecycle();

const FILTER = { id: 'f1', name: 'FLT-001' };
const RFID = { id: 'i1', identifierType: 'RFID', identifierValue: 'E2000017221101441890' };
const BARCODE = { id: 'i2', identifierType: 'BARCODE', identifierValue: 'BC-0001', label: 'Frame sticker' };
const QR = { id: 'i3', identifierType: 'QR', identifierValue: 'QR-77' };

// A reason that meets the rule (≥ 3 once trimmed, 2026-12-01); `initialReason: ''` starts blank.
function Harness({ tags = [] as any[], replaceConfirm = null as string | null, submitting = false, cb = {} as Record<string, any>, initialReason = 'tag damaged' }) {
  const [tagValue, setTagValue] = useState('');
  const [reason, setReason] = useState(initialReason);
  return <RfidTagPanel filter={FILTER} tags={tags} tagValue={tagValue} submitting={submitting} replaceConfirm={replaceConfirm}
    reason={reason} onReasonChange={setReason}
    onTagValueChange={(v) => { setTagValue(v); cb.onTagValueChange?.(v); }}
    onClose={cb.onClose ?? vi.fn()} onAssign={cb.onAssign ?? vi.fn()} onConfirmReplace={cb.onConfirmReplace ?? vi.fn()}
    onCancelReplace={cb.onCancelReplace ?? vi.fn()} onUnassign={cb.onUnassign ?? vi.fn()} />;
}

describe('RfidTagPanel', () => {
  it('no tags: says so; Assign is disabled until a tag value is entered, then calls onAssign', () => {
    const onAssign = vi.fn(); const onTagValueChange = vi.fn();
    render(<Harness cb={{ onAssign, onTagValueChange }} />);
    expect(screen.getByRole('heading', { name: 'RFID Tag Management' })).toBeInTheDocument();
    expect(screen.getByText('FLT-001')).toBeInTheDocument();
    expect(screen.getByText('No tags assigned to this filter')).toBeInTheDocument();
    const input = screen.getByPlaceholderText('Scan RFID tag or type tag ID...');
    expect(input).toHaveAttribute('data-rfid', 'true');
    const assign = screen.getByRole('button', { name: 'Assign Tag' });
    expect(assign).toBeDisabled();
    fireEvent.change(input, { target: { value: '   ' } });
    expect(assign).toBeDisabled();
    fireEvent.change(input, { target: { value: 'E200AAA' } });
    expect(onTagValueChange).toHaveBeenLastCalledWith('E200AAA');
    expect(assign).toBeEnabled();
    fireEvent.click(assign);
    expect(onAssign).toHaveBeenCalledTimes(1);
  });

  it('a held RFID tag and other identifiers are listed with their own remove actions', () => {
    const onUnassign = vi.fn();
    render(<Harness tags={[RFID, BARCODE, QR]} cb={{ onUnassign }} />);
    expect(screen.queryByText('No tags assigned to this filter')).toBeNull();
    expect(screen.getByText('E2000017221101441890')).toBeInTheDocument();
    expect(screen.getByText('RFID Tag')).toBeInTheDocument();
    expect(screen.getByText('BARCODE — Frame sticker')).toBeInTheDocument();
    expect(screen.getByText('QR')).toBeInTheDocument();
    // A11 (2026-12-03): Unassign / Remove ask first; Cancel removes nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Unassign' }));
    expect(onUnassign).not.toHaveBeenCalled();
    let card = screen.getByTestId('rfid-remove-confirm');
    expect(card).toHaveTextContent('Remove tag E2000017221101441890 from FLT-001?');
    expect(screen.queryByRole('button', { name: 'Unassign' })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Remove Tag' }));
    expect(screen.queryByTestId('rfid-remove-confirm')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
    card = screen.getByTestId('rfid-remove-confirm');
    expect(card).toHaveTextContent('Remove tag BC-0001 from FLT-001?');
    fireEvent.click(within(card).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('rfid-remove-confirm')).toBeNull();
    expect(onUnassign.mock.calls).toEqual([['i1']]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
    fireEvent.click(within(screen.getByTestId('rfid-remove-confirm')).getByRole('button', { name: 'Remove Tag' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[1]);
    fireEvent.click(within(screen.getByTestId('rfid-remove-confirm')).getByRole('button', { name: 'Remove Tag' }));
    expect(onUnassign.mock.calls).toEqual([['i1'], ['i2'], ['i3']]);
    // the assign button now reads Replace Tag (the filter already holds one)
    fireEvent.change(screen.getByPlaceholderText('Scan RFID tag or type tag ID...'), { target: { value: 'E200NEW' } });
    expect(screen.getByRole('button', { name: 'Replace Tag' })).toBeEnabled();
  });

  it('replace confirmation names the held tag and the new one; Cancel / Replace reach their callbacks', () => {
    const onConfirmReplace = vi.fn(); const onCancelReplace = vi.fn(); const onAssign = vi.fn();
    render(<Harness tags={[RFID]} replaceConfirm="E200NEW" cb={{ onConfirmReplace, onCancelReplace, onAssign }} />);
    const card = screen.getByTestId('rfid-replace-confirm');
    expect(card).toHaveTextContent('FLT-001 already has tag E2000017221101441890. Replace it with E200NEW?');
    expect(card).toHaveTextContent('The old tag is released and both steps are recorded in the RFID Track Record.');
    // the plain assign button is replaced by the confirm card
    expect(screen.getAllByRole('button', { name: 'Replace Tag' })).toHaveLength(1);
    fireEvent.click(within(card).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Replace Tag' }));
    expect(onCancelReplace).toHaveBeenCalledTimes(1);
    expect(onConfirmReplace).toHaveBeenCalledTimes(1);
    expect(onAssign).not.toHaveBeenCalled();
  });

  it('while submitting: unassign and confirm controls are disabled and say what is happening', () => {
    const { unmount } = render(<Harness tags={[RFID, BARCODE]} replaceConfirm="E200NEW" submitting />);
    expect(screen.getByRole('button', { name: 'Unassign' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    const card = screen.getByTestId('rfid-replace-confirm');
    expect(within(card).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(within(card).getByRole('button', { name: 'Replacing...' })).toBeDisabled();
    unmount();
    render(<Harness submitting />);
    expect(screen.getByRole('button', { name: 'Assigning...' })).toBeDisabled();
  });

  it('backdrop and the X close the panel', () => {
    const onClose = vi.fn();
    const { container } = render(<Harness cb={{ onClose }} />);
    fireEvent.click(container.firstChild as HTMLElement);
    fireEvent.click(screen.getAllByRole('button')[0]);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

// 2026-12-01 (operator, D2): assigning, re-tagging and removing a tag says why —
// at least 3 characters once trimmed, one box for every action on the panel.
describe('RfidTagPanel — the reason gates every action', () => {
  it('blank, spaces and 2 characters keep Assign, Unassign, Remove and Replace disabled; 3 enable them', () => {
    const onUnassign = vi.fn(); const onConfirmReplace = vi.fn();
    render(<Harness tags={[RFID, BARCODE]} replaceConfirm="E200NEW" initialReason="" cb={{ onUnassign, onConfirmReplace }} />);
    const reason = screen.getByLabelText(/^Reason/);
    expect(reason).toHaveAttribute('aria-required', 'true');
    expect(reason).not.toHaveAttribute('data-rfid'); // the RFID guard keeps scans out of it
    const card = screen.getByTestId('rfid-replace-confirm');
    const gated = () => [
      screen.getByRole('button', { name: 'Unassign' }),
      screen.getByRole('button', { name: 'Remove' }),
      within(card).getByRole('button', { name: 'Replace Tag' }),
    ];
    for (const value of ['', '     ', ' ok ']) {
      fireEvent.change(reason, { target: { value } });
      for (const b of gated()) expect(b).toBeDisabled();
    }
    // Cancel never needs a reason.
    expect(within(card).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    fireEvent.change(reason, { target: { value: 'tag lost' } });
    for (const b of gated()) expect(b).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Unassign' }));
    // The confirmation's Remove Tag is gated by the same reason (A11, 2026-12-03).
    const removeCard = screen.getByTestId('rfid-remove-confirm');
    fireEvent.change(reason, { target: { value: ' ok ' } });
    expect(within(removeCard).getByRole('button', { name: 'Remove Tag' })).toBeDisabled();
    expect(within(removeCard).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    fireEvent.change(reason, { target: { value: 'tag lost' } });
    fireEvent.click(within(removeCard).getByRole('button', { name: 'Remove Tag' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Replace Tag' }));
    expect(onUnassign).toHaveBeenCalledWith('i1');
    expect(onConfirmReplace).toHaveBeenCalledTimes(1);
  });

  it('Assign needs both a tag value and the reason', () => {
    render(<Harness initialReason="" />);
    fireEvent.change(screen.getByPlaceholderText('Scan RFID tag or type tag ID...'), { target: { value: 'E200AAA' } });
    const assign = screen.getByRole('button', { name: 'Assign Tag' });
    expect(assign).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'initial tagging' } });
    expect(assign).toBeEnabled();
  });
});
