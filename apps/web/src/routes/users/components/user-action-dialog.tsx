import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';

interface ActionDialogData {
  type: string;
  userId: string;
  username: string;
  fullName?: string;
}

interface UserActionDialogProps {
  actionDialog: ActionDialogData | null;
  onClose: () => void;
  /** Receives the TRIMMED reason (operator 2026-12-01: every user change says why). */
  onConfirm: (reason: string) => void;
}

export function UserActionDialog({ actionDialog, onClose, onConfirm }: UserActionDialogProps) {
  // The reason belongs to ONE action on ONE user: a fresh box every time the
  // dialog opens for another user or action.
  const [reason, setReason] = useState('');
  useEffect(() => { setReason(''); }, [actionDialog?.userId, actionDialog?.type]);
  const reasonOk = isRemarkValid(reason, 'changeReason');
  // 2026-12-02: 'lock' (an administrator's Lock) is a red, destructive action like Disable / Delete.
  const type = actionDialog?.type;
  const danger = type === 'delete' || type === 'disable' || type === 'lock';
  return (
    <Dialog open={!!actionDialog} onClose={onClose}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-3">
          <div className={`p-2 rounded-lg ${danger ? 'bg-red-100' : 'bg-emerald-100'}`}>
            <svg className={`w-5 h-5 ${danger ? 'text-red-600' : 'text-emerald-600'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              {actionDialog?.type === 'enable' && (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              )}
              {actionDialog?.type === 'disable' && (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
              )}
              {type === 'lock' && (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              )}
              {actionDialog?.type === 'delete' && (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              )}
            </svg>
          </div>
          {type === 'enable' ? 'Enable' :
           type === 'delete' ? 'Delete' :
           type === 'lock' ? 'Lock' : 'Disable'} User
        </DialogTitle>
      </DialogHeader>
      <div className="py-4">
        <p className="text-slate-600">
          Are you sure you want to {actionDialog?.type} user <strong className="text-slate-800">{actionDialog?.fullName || actionDialog?.username}</strong>?
        </p>
        {actionDialog?.type === 'disable' && (
          <div className="mt-4 flex items-start gap-3 p-4 rounded-xl bg-red-50 border border-red-200">
            <svg className="w-5 h-5 text-red-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <p className="text-sm text-red-700">
              This will terminate all active sessions for this user. They will not be able to log in until re-enabled.
            </p>
          </div>
        )}
        {type === 'lock' && (
          <div className="mt-4 flex items-start gap-3 p-4 rounded-xl bg-red-50 border border-red-200">
            <svg className="w-5 h-5 text-red-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <p className="text-sm text-red-700">
              This ends all of the user's active sessions at once. They cannot sign in until an administrator unlocks the account.
            </p>
          </div>
        )}
        {actionDialog?.type === 'delete' && (
          <div className="mt-4 flex items-start gap-3 p-4 rounded-xl bg-red-50 border border-red-200">
            <svg className="w-5 h-5 text-red-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <div className="text-sm text-red-700">
              {/* Says what user.repository.delete() actually does: tx.user.delete —
                  a physical row delete (authorized design), cascading to sessions,
                  password history and assignments, plus an explicit userConfig
                  wipe. The previous copy promised "disabled" and "data retained",
                  i.e. the opposite in both directions — misleading consent on an
                  irreversible §11 action. Fix the copy, not the behaviour. */}
              <p className="font-semibold">Warning: This permanently deletes the account!</p>
              <p className="mt-1">The user record is erased from the database — along with their sessions, password history, personal settings and assignments. This is a deletion, not a disable, and it cannot be undone.</p>
              <p className="mt-1">Only the audit trail entry survives, recording the User ID, full name, email, role and status at the time of deletion. To keep the account and merely block access, use Disable instead.</p>
            </div>
          </div>
        )}
        <RemarksField
          value={reason}
          onChange={setReason}
          label="Reason"
          kind="changeReason"
          danger={danger}
          placeholder={`Why is this user being ${type === 'enable' ? 'enabled' : type === 'delete' ? 'deleted' : type === 'lock' ? 'locked' : 'disabled'}?`}
          testId="user-action-reason"
          className="mt-4"
        />
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button
          variant={danger ? 'destructive' : 'default'}
          onClick={() => onConfirm(reason.trim())}
          disabled={!reasonOk}
          className={danger ? '' : 'bg-emerald-700 hover:bg-emerald-800'}
        >
          {actionDialog?.type === 'enable' && (
            <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          )}
          {actionDialog?.type === 'disable' && (
            <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
            </svg>
          )}
          {actionDialog?.type === 'delete' && (
            <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          )}
          {type === 'lock' && (
            <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
            </svg>
          )}
          {type === 'delete' ? 'Delete User' : type === 'lock' ? 'Lock Account' : 'Confirm'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
