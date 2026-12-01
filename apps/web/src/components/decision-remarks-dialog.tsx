import { useEffect, useId, useState, type ReactNode } from 'react';
import { REMARK_MIN } from '@digilog/shared';
import { RemarksField, isRemarkValid, type RemarkKind } from '@/components/ui/remarks-field';

/**
 * Approval / decision flows require remarks (CLAUDE.md). A review or an approval
 * says why as much as a rejection does (D03-13, 2026-10-22): this is the dialog
 * the PM schedule and Replacement Schedule review / approve buttons ask in.
 *
 * Since 2026-12-01 (operator: every remarks / reason field is mandatory) it is
 * also the "say why" prompt for actions that had no reason before (start a PM
 * task, …): `label`, `kind`, `description` and `placeholder` adapt it. The rule
 * is THE remarks rule (`RemarksField` / `@digilog/shared` remarks.ts): measured
 * after trimming, so the confirm button stays disabled until it is met — the
 * server refuses the same thing before the signature. Escape and Cancel close
 * it without a request.
 */
export const DECISION_REMARKS_MIN = REMARK_MIN;

export function DecisionRemarksDialog({
  title, confirmLabel, busy, onConfirm, onCancel,
  label = 'Remarks', kind = 'remark', description, placeholder = 'What was checked…', danger,
}: {
  title: string;
  confirmLabel: string;
  busy?: boolean;
  /** Receives the TRIMMED text. */
  onConfirm: (remarks: string) => void;
  onCancel: () => void;
  /** The box's visible label (red asterisk added). Default "Remarks". */
  label?: string;
  kind?: RemarkKind;
  /** A line under the title saying what the action does. */
  description?: ReactNode;
  placeholder?: string;
  /** A red confirm button (a rejection, a deletion). */
  danger?: boolean;
}) {
  const id = useId();
  const [remarks, setRemarks] = useState('');
  const ready = isRemarkValid(remarks, kind);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  return (
    <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center z-[56] p-4">
      <div role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}
        className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-5 shadow-2xl">
        <h3 id={`${id}-title`} className="text-lg font-bold text-slate-800 mb-1">{title}</h3>
        {description && <p className="text-sm text-slate-500 mb-1">{description}</p>}
        <RemarksField value={remarks} onChange={setRemarks} label={label} kind={kind} rows={3} autoFocus
          placeholder={placeholder} disabled={busy} className="mt-2" />
        <div className="flex gap-2 mt-3">
          <button type="button" onClick={onCancel} disabled={busy}
            className="flex-1 py-2 bg-slate-100 text-slate-600 rounded-lg text-sm font-medium hover:bg-slate-200 disabled:opacity-50">Cancel</button>
          <button type="button" onClick={() => onConfirm(remarks.trim())} disabled={busy || !ready}
            className={`flex-1 py-2 text-white rounded-lg text-sm font-semibold disabled:opacity-50 ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-brand-600 hover:bg-brand-700'}`}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
