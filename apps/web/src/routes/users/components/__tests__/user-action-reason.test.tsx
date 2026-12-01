import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { UserActionDialog } from '../user-action-dialog';
import { UserUnlockDialog } from '../user-unlock-dialog';
import { DEFAULT_PASSWORD_POLICY } from '../../../../lib/password-utils';

/**
 * Operator 2026-12-01: enable / disable / delete / unlock of a user each carry a
 * reason, >= 5 characters after trimming — the same rule the API applies
 * (400 REMARKS_REQUIRED). The confirm button is disabled until the rule is met;
 * there is no toast-only check. The confirm hands the TRIMMED text to the page.
 */

const reasonBox = () => screen.getByLabelText(/^Reason/);

describe.each(['enable', 'disable', 'delete'] as const)('UserActionDialog (%s) — reason rule', (type) => {
  const dialog = { type, userId: 'u1', username: 'jdoe', fullName: 'Jane Doe' };
  const confirmName = type === 'delete' ? 'Delete User' : 'Confirm';

  it('confirm is disabled until a reason of 5+ characters (trimmed) is typed, then sends it trimmed', () => {
    const onConfirm = vi.fn();
    render(<UserActionDialog actionDialog={dialog} onClose={() => {}} onConfirm={onConfirm} />);
    const btn = screen.getByRole('button', { name: confirmName });
    expect(btn).toBeDisabled();
    fireEvent.change(reasonBox(), { target: { value: '     ' } });
    expect(btn).toBeDisabled();
    fireEvent.change(reasonBox(), { target: { value: '  abcd  ' } });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(reasonBox(), { target: { value: '  Shift change  ' } });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onConfirm).toHaveBeenCalledWith('Shift change');
  });
});

describe('UserActionDialog — the reason belongs to one action', () => {
  it('opening for another user clears the box', () => {
    const a = { type: 'disable', userId: 'u1', username: 'jdoe' };
    const b = { type: 'disable', userId: 'u2', username: 'rk' };
    const { rerender } = render(<UserActionDialog actionDialog={a} onClose={() => {}} onConfirm={() => {}} />);
    fireEvent.change(reasonBox(), { target: { value: 'Left the company' } });
    rerender(<UserActionDialog actionDialog={b} onClose={() => {}} onConfirm={() => {}} />);
    expect(reasonBox()).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
  });
});

describe('UserUnlockDialog — reason rule', () => {
  it('Unlock Account is disabled until a 5+ character reason, then confirms with it trimmed', () => {
    const onConfirm = vi.fn();
    render(
      <UserUnlockDialog
        unlockDialog={{ userId: 'u3', username: 'locked1' }}
        unlockPassword="Temp@12345678"
        showUnlockPassword={false}
        unlockCopied={false}
        onClose={() => {}}
        onToggleShowPassword={() => {}}
        onCopy={() => {}}
        onRegenerate={() => {}}
        onConfirm={onConfirm}
        policy={DEFAULT_PASSWORD_POLICY}
      />,
    );
    const btn = screen.getByRole('button', { name: 'Unlock Account' });
    expect(btn).toBeDisabled();
    fireEvent.change(reasonBox(), { target: { value: 'abc' } });
    expect(btn).toBeDisabled();
    fireEvent.change(reasonBox(), { target: { value: ' Identity verified ' } });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onConfirm).toHaveBeenCalledWith('Identity verified');
  });
});
