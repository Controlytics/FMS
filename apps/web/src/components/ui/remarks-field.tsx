/**
 * THE mandatory remarks / reason input (operator 2026-12-01: every remarks and
 * reason field is mandatory on web and tablet). Same rule as the API
 * (`@digilog/shared` remarks.ts): measured after trimming; `remark` >= 3,
 * `changeReason` >= 5, `justification` >= 10.
 *
 * Use it for every new or changed remarks box, and disable the action button with
 * `isRemarkValid(value, kind)` - never a toast-only check. Declared at module
 * scope so the textarea keeps focus across re-renders.
 */
import { useId } from 'react';
import { REMARK_MAX, REMARK_MIN_BY_KIND, isRemarkValid, remarkShortfall, type RemarkKind } from '@digilog/shared';

export { isRemarkValid, remarkShortfall };
export type { RemarkKind };

export interface RemarksFieldProps {
  value: string;
  onChange: (v: string) => void;
  /** Visible label; the red asterisk is added. Default "Remarks". */
  label?: string;
  kind?: RemarkKind;
  placeholder?: string;
  /** Text shown under the box once the minimum is met. */
  hint?: string;
  rows?: number;
  disabled?: boolean;
  danger?: boolean;
  autoFocus?: boolean;
  max?: number;
  className?: string;
  /** Single-line input instead of a textarea (tight rows, e.g. an inline table cell). */
  singleLine?: boolean;
  /** data-testid on the input. */
  testId?: string;
}

export function RemarksField({
  value, onChange, label = 'Remarks', kind = 'remark', placeholder, hint, rows = 2,
  disabled, danger, autoFocus, max = REMARK_MAX, className, singleLine, testId,
}: RemarksFieldProps) {
  const id = useId();
  const short = remarkShortfall(value, kind);
  const touched = value.length > 0;
  const inputClass = `w-full px-3 py-2 border rounded-lg text-[13px] focus:ring-3 focus:outline-none disabled:bg-slate-50 disabled:text-slate-400 ${
    danger || (touched && short > 0)
      ? 'border-red-200 focus:ring-red-500/30 focus:border-red-400'
      : 'border-slate-200 focus:ring-brand-600/15 focus:border-brand-600'
  }`;
  const common = {
    id,
    value,
    disabled,
    autoFocus,
    maxLength: max,
    'aria-required': true as const,
    'aria-invalid': short > 0,
    'data-testid': testId,
    placeholder: placeholder ?? `${label} (required, at least ${REMARK_MIN_BY_KIND[kind]} characters)`,
  };
  return (
    <div className={className ?? 'mt-3'}>
      <label htmlFor={id} className="block text-xs font-bold text-slate-500 mb-1.5">
        {label} <span className="text-red-500">*</span>
      </label>
      {singleLine ? (
        <input {...common} type="text" onChange={e => onChange(e.target.value)} className={inputClass} />
      ) : (
        <textarea {...common} rows={rows} onChange={e => onChange(e.target.value)} className={`${inputClass} resize-none`} />
      )}
      <p className={`text-[11px] mt-1 ${touched && short > 0 ? 'text-red-500' : 'text-slate-400'}`}>
        {short > 0
          ? `${short} more character${short === 1 ? '' : 's'} required`
          : (hint ?? 'Recorded in the audit trail.')}
      </p>
    </div>
  );
}
