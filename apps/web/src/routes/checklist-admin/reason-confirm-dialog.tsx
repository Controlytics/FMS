/**
 * A confirm for a checklist write that must say why (operator 2026-12-01: every
 * change to master data carries a reason, >= 5 characters after trimming, and
 * it is recorded on the audit row). Used for delete / activate / deactivate of a
 * checklist and for deleting a question - each of which used to be a bare click
 * or a window.confirm with no reason. The confirm button stays disabled until
 * the reason meets the rule; it hands the TRIMMED text to `onConfirm`.
 *
 * Declared at module scope so the textarea keeps focus across re-renders.
 */
import { useEffect, useState } from 'react';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';

export interface ReasonConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  placeholder?: string;
  danger?: boolean;
  /** True while the write is in flight (or the password prompt is up). */
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}

export function ReasonConfirmDialog({
  open, title, message, confirmLabel, placeholder, danger, busy, onCancel, onConfirm,
}: ReasonConfirmDialogProps) {
  const [reason, setReason] = useState('');
  // A fresh box for every opening.
  useEffect(() => { if (open) setReason(''); }, [open, title]);
  if (!open) return null;
  const ok = isRemarkValid(reason, 'changeReason');
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50" onClick={() => { if (!busy) onCancel(); }}>
      <div role="dialog" aria-modal="true" aria-label={title}
        className="bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="p-6">
          <h2 className="text-base font-bold text-slate-800">{title}</h2>
          <p className="text-sm text-slate-600 mt-1">{message}</p>
          <RemarksField value={reason} onChange={setReason} label="Reason" kind="changeReason" danger={danger}
            placeholder={placeholder} testId="checklist-reason" className="mt-4" />
          <div className="flex gap-3 mt-6">
            <button type="button" onClick={onCancel} disabled={busy}
              className="flex-1 h-10 bg-white border border-slate-300 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-50 transition-colors disabled:opacity-50">
              Cancel
            </button>
            <button type="button" onClick={() => onConfirm(reason.trim())} disabled={busy || !ok}
              className={`flex-1 h-10 text-white rounded-lg text-sm font-semibold disabled:opacity-50 transition-colors shadow-xs ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-brand-600 hover:bg-brand-700'}`}>
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
