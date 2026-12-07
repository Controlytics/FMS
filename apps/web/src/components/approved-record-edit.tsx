/**
 * Editing APPROVED records (operator 2026-12-07, DECISIONS #58): the one setting the filter, PM and
 * replacement pages read, the "already approved" confirmation shown before an edit under REAPPROVE, and the
 * "Approved record details changed by …" label of a record waiting for approval again.
 *
 * The setting is GET /api/config/approved-record-edit/current (every signed-in user); the API applies the same
 * mode on every edit (lib/approved-record-edit.ts), so a stale page can never do more than the server allows.
 */
import useSWR from 'swr';
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';

export type ApprovedRecordEditMode = 'NOT_EDITABLE' | 'REAPPROVE' | 'DIRECT';

/** The mode; REAPPROVE (the default, and the cautious choice: it confirms first) until the answer arrives. */
export function useApprovedRecordEditMode(): ApprovedRecordEditMode {
  const { data } = useSWR<{ mode?: ApprovedRecordEditMode }>('/api/config/approved-record-edit/current', { revalidateOnFocus: false, dedupingInterval: 30_000 });
  const m = data?.mode;
  return m === 'NOT_EDITABLE' || m === 'DIRECT' ? m : 'REAPPROVE';
}

/** Whether an approved record may be offered Edit at all under `mode`. */
export const canEditApprovedRecord = (mode: ApprovedRecordEditMode) => mode !== 'NOT_EDITABLE';

export function ApprovedRecordEditConfirm({ open, what, outOfService, onContinue, onCancel }: {
  open: boolean;
  /** e.g. "This PM visit", "This filter". */
  what: string;
  /** What "not in force" means for this record type, e.g. "It cannot be cleaned, tagged, retired or replaced". */
  outOfService: string;
  onContinue: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog open={open} onClose={onCancel} priority>
      <DialogHeader>
        <DialogTitle>Already approved</DialogTitle>
      </DialogHeader>
      <div className="space-y-2 text-sm text-slate-600" data-testid="approved-record-edit-confirm">
        <p><strong className="text-slate-800">{what} is already approved.</strong></p>
        <p>If you change it, it goes back for review and approval, and it is not in force until it is approved again. {outOfService}.</p>
        <p>Continue to edit it?</p>
      </div>
      <DialogFooter>
        <button type="button" onClick={onCancel}
          className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-600 hover:bg-slate-50">
          Cancel
        </button>
        <button type="button" onClick={onContinue}
          className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-semibold hover:bg-brand-700">
          Continue to edit
        </button>
      </DialogFooter>
    </Dialog>
  );
}

/** "Approved record details changed by 100501", for a record edited after approval and waiting again. */
export function EditedAfterApprovalNote({ by, className = '' }: { by?: string | null; className?: string }) {
  return (
    <span className={`block text-[10px] font-medium text-amber-700 ${className}`} data-testid="edited-after-approval">
      Approved record details changed{by ? ` by ${by}` : ''}
    </span>
  );
}
