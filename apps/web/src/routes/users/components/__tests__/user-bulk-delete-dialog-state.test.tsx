import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { UserBulkDeleteDialog } from '../user-bulk-delete-dialog';

/**
 * The bulk-delete confirm dialog's own contract. (Its dead "Deleting..." state
 * was removed 2026-10-22: the Users list closes this dialog as the delete
 * starts and never set the `bulkDeleting` prop.)
 *
 * Operator 2026-12-01: the delete carries a reason (>= 5 characters after
 * trimming, the API's rule); the confirm button stays disabled until it does.
 */

const users = [
  { id: 'u1', username: 'jdoe', fullName: 'Jane Doe' },
  { id: 'u2', username: 'rk', fullName: 'Ravi Kumar' },
];

const reasonBox = () => screen.getByLabelText(/^Reason/);

describe('UserBulkDeleteDialog — confirm button', () => {
  it('singular label for one user, only the selected users are listed, and confirm fires once with the trimmed reason', () => {
    const onConfirm = vi.fn();
    render(<UserBulkDeleteDialog open selectedIds={new Set(['u1'])} displayedUsers={users} onClose={() => {}} onConfirm={onConfirm} />);
    expect(screen.getAllByText('Delete 1 User')).toHaveLength(2); // title + button
    expect(screen.getByText('@jdoe')).toBeInTheDocument();
    expect(screen.queryByText('@rk')).toBeNull();
    fireEvent.change(reasonBox(), { target: { value: '  Left the company  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete 1 User' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith('Left the company');
  });

  it('plural label for several users; Cancel calls onClose, not onConfirm', () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(<UserBulkDeleteDialog open selectedIds={new Set(['u1', 'u2'])} displayedUsers={users} onClose={onClose} onConfirm={onConfirm} />);
    fireEvent.change(reasonBox(), { target: { value: 'Duplicate accounts' } });
    expect(screen.getByRole('button', { name: 'Delete 2 Users' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('the delete stays disabled with no reason, a blank one, or one under 5 characters', () => {
    const onConfirm = vi.fn();
    render(<UserBulkDeleteDialog open selectedIds={new Set(['u1'])} displayedUsers={users} onClose={() => {}} onConfirm={onConfirm} />);
    const btn = screen.getByRole('button', { name: 'Delete 1 User' });
    expect(btn).toBeDisabled();
    fireEvent.change(reasonBox(), { target: { value: '       ' } });
    expect(btn).toBeDisabled();
    fireEvent.change(reasonBox(), { target: { value: ' abcd ' } });
    expect(btn).toBeDisabled();
    expect(screen.getByText('1 more character required')).toBeInTheDocument();
    fireEvent.click(btn);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(reasonBox(), { target: { value: 'abcde' } });
    expect(btn).toBeEnabled();
  });

  it('closing the dialog clears the reason for the next delete', () => {
    const { rerender } = render(<UserBulkDeleteDialog open selectedIds={new Set(['u1'])} displayedUsers={users} onClose={() => {}} onConfirm={() => {}} />);
    fireEvent.change(reasonBox(), { target: { value: 'Duplicate accounts' } });
    rerender(<UserBulkDeleteDialog open={false} selectedIds={new Set(['u1'])} displayedUsers={users} onClose={() => {}} onConfirm={() => {}} />);
    rerender(<UserBulkDeleteDialog open selectedIds={new Set(['u1'])} displayedUsers={users} onClose={() => {}} onConfirm={() => {}} />);
    expect(reasonBox()).toHaveValue('');
  });
});
