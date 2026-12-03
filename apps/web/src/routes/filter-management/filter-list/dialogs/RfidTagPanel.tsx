import { useEffect, useId, useState } from 'react';
import { themeButton, themeGradientBr } from '@/lib/theme-styles';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import type { FilterRef } from '../types';

type Props = {
  filter: FilterRef;
  tags: any[]; // identifiers for this filter (RFID + other types)
  tagValue: string;
  submitting: boolean;
  /** 2026-10-05: the new tag value waiting for "replace the held tag?" — null when nothing is pending. */
  replaceConfirm: string | null;
  /**
   * Why a tag is assigned, replaced or removed (2026-12-01, D2): mandatory, at
   * least 3 characters, one box for every action on this panel. Recorded in the
   * audit trail and shown on the RFID Track Record.
   */
  reason: string;
  onReasonChange: (v: string) => void;
  onTagValueChange: (v: string) => void;
  onClose: () => void;
  onAssign: () => void;
  onConfirmReplace: () => void;
  onCancelReplace: () => void;
  onUnassign: (identifierId: string) => void;
};

export function RfidTagPanel({
  filter, tags, tagValue, submitting, replaceConfirm, reason, onReasonChange,
  onTagValueChange, onClose, onAssign, onConfirmReplace, onCancelReplace, onUnassign,
}: Props) {
  const rfidTags = tags.filter((t: any) => t.identifierType === 'RFID');
  const otherTags = tags.filter((t: any) => t.identifierType !== 'RFID');
  const heldRfid = rfidTags[0]?.identifierValue as string | undefined;
  const id = useId();
  const reasonOk = isRemarkValid(reason, 'remark');
  const needReason = !reasonOk ? 'Enter a reason of at least 3 characters first' : undefined;
  // The tag waiting for "remove it?" (2026-12-03, A11): Unassign / Remove used to
  // act at once. Same card on the tablet (mobile-wrapper rfid-remove-confirm).
  const [removeConfirm, setRemoveConfirm] = useState<{ id: string; value: string } | null>(null);
  const removeCard = (tag: any) => removeConfirm && removeConfirm.id === tag.id && (
    <div data-testid="rfid-remove-confirm" className="mt-2 rounded-xl border border-red-200 bg-red-50 p-3 space-y-3">
      <div className="text-sm text-red-900">
        Remove tag <span className="font-mono font-semibold">{removeConfirm.value}</span> from{' '}
        <span className="font-semibold">{filter.name}</span>?
      </div>
      <div className="text-[11px] text-red-800">The filter has no tag of this kind until a new one is assigned. Recorded in the RFID Track Record.</div>
      <div className="grid grid-cols-2 gap-2">
        <button onClick={() => setRemoveConfirm(null)} disabled={submitting}
          className="py-2 rounded-xl text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50">
          Cancel
        </button>
        <button onClick={() => { setRemoveConfirm(null); onUnassign(tag.id); }} disabled={submitting || !reasonOk} title={needReason}
          className="py-2 rounded-xl text-sm font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50">
          Remove Tag
        </button>
      </div>
    </div>
  );
  // Escape closes the panel, like the backdrop click and the X (D03-03, 2026-10-22).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="fixed inset-0 bg-black/30 z-40" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}
        className="fixed top-0 right-0 h-full w-[420px] bg-white shadow-2xl z-50 flex flex-col border-l border-slate-200">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center shadow-lg" style={{ ...themeGradientBr, boxShadow: '0 4px 14px -3px color-mix(in srgb, var(--theme-primary) 20%, transparent)' }}>
              <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.141 0" />
              </svg>
            </div>
            <div>
              <h3 id={`${id}-title`} className="text-[15px] font-bold text-slate-800">RFID Tag Management</h3>
              <p className="text-[12px] text-slate-400">{filter.name}</p>
            </div>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg hover:bg-slate-200 text-slate-400 hover:text-slate-600 transition-colors">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* One reason for whatever is done here — assign, replace or remove. */}
          <RemarksField
            value={reason}
            onChange={onReasonChange}
            label="Reason"
            placeholder="Why the tag is assigned, replaced or removed (at least 3 characters)"
            hint="Required to assign, replace or remove a tag. Recorded in the audit trail and the RFID Track Record."
            className="mt-0"
            testId="rfid-reason"
          />

          {/* Current Tags */}
          <div>
            <h4 className="text-xs font-bold text-slate-500 mb-3">Assigned Tags</h4>
            <div className="space-y-2">
              {rfidTags.length === 0 && otherTags.length === 0 && (
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-center">
                  <p className="text-sm text-slate-400">No tags assigned to this filter</p>
                </div>
              )}
              {rfidTags.map((tag: any) => (
                <div key={tag.id}>
                <div className="flex items-center justify-between rounded-xl px-4 py-3" style={{ backgroundColor: 'var(--theme-primary-light)', border: '1px solid var(--theme-primary)' }}>
                  <div className="flex items-center gap-3">
                    <svg className="w-5 h-5 text-theme-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.141 0" />
                    </svg>
                    <div>
                      <div className="text-sm font-bold font-mono" style={{ color: 'var(--theme-primary-dark)' }}>{tag.identifierValue}</div>
                      <div className="text-[11px] text-theme-primary">RFID Tag</div>
                    </div>
                  </div>
                  {removeConfirm?.id !== tag.id && (
                  <button onClick={() => setRemoveConfirm({ id: tag.id, value: tag.identifierValue })} disabled={submitting || !reasonOk} title={needReason}
                    className="px-3 py-1.5 bg-white border border-red-200 text-red-600 text-[11px] font-semibold rounded-lg hover:bg-red-50 disabled:opacity-50 transition-colors">
                    Unassign
                  </button>
                  )}
                </div>
                {removeCard(tag)}
                </div>
              ))}
              {otherTags.map((tag: any) => (
                <div key={tag.id}>
                <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl px-4 py-3">
                  <div className="flex items-center gap-3">
                    <svg className="w-5 h-5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
                    </svg>
                    <div>
                      <div className="text-sm font-medium text-slate-700">{tag.identifierValue}</div>
                      <div className="text-[11px] text-slate-400">{tag.identifierType}{tag.label ? ` — ${tag.label}` : ''}</div>
                    </div>
                  </div>
                  {removeConfirm?.id !== tag.id && (
                  <button onClick={() => setRemoveConfirm({ id: tag.id, value: tag.identifierValue })} disabled={submitting || !reasonOk} title={needReason}
                    className="px-3 py-1.5 bg-white border border-red-200 text-red-600 text-[11px] font-semibold rounded-lg hover:bg-red-50 disabled:opacity-50 transition-colors">
                    Remove
                  </button>
                  )}
                </div>
                {removeCard(tag)}
                </div>
              ))}
            </div>
          </div>

          {/* Assign New Tag */}
          <div className="border-t border-slate-200 pt-5">
            <h4 className="text-xs font-bold text-slate-500 mb-3">Assign New RFID Tag</h4>
            <p className="text-[12px] text-slate-400 mb-3">Scan an RFID tag or enter the tag ID manually.</p>
            <div className="space-y-3">
              <div className="relative">
                <input
                  type="text"
                  value={tagValue}
                  onChange={e => onTagValueChange(e.target.value)}
                  data-rfid="true"
                  aria-label="New RFID tag ID"
                  placeholder="Scan RFID tag or type tag ID..."
                  autoFocus
                  className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm text-slate-800 font-mono bg-white focus:border-[var(--theme-primary)] focus:ring-3 focus:ring-[var(--theme-focus-ring)] outline-none pr-12"
                />
                <div className="absolute right-3 top-1/2 -translate-y-1/2">
                  <svg className="w-5 h-5 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.141 0M1.394 9.393c5.857-5.858 15.355-5.858 21.213 0" />
                  </svg>
                </div>
              </div>
              {replaceConfirm ? (
                /* 2026-10-05: the filter already holds a tag. Confirm the swap here
                   instead of surfacing the server's "already has an identifier" 409.
                   Replace releases the old tag (audited) and binds the new one in a
                   single server transaction. */
                <div data-testid="rfid-replace-confirm" className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-3">
                  <div className="text-sm text-amber-900">
                    <span className="font-semibold">{filter.name}</span> already has tag{' '}
                    <span className="font-mono font-semibold">{heldRfid}</span>. Replace it with{' '}
                    <span className="font-mono font-semibold">{replaceConfirm}</span>?
                  </div>
                  <div className="text-[11px] text-amber-800">The old tag is released and both steps are recorded in the RFID Track Record.</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button onClick={onCancelReplace} disabled={submitting}
                      className="py-2 rounded-xl text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50">
                      Cancel
                    </button>
                    <button onClick={onConfirmReplace} disabled={submitting || !reasonOk} title={needReason}
                      className="py-2 rounded-xl text-sm font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-50">
                      {submitting ? 'Replacing...' : 'Replace Tag'}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={onAssign}
                  disabled={submitting || !tagValue.trim() || !reasonOk}
                  title={needReason}
                  className="w-full py-2.5 text-white rounded-xl text-sm font-semibold disabled:opacity-50 shadow-lg hover:opacity-90 transition-all"
                  style={themeButton}
                >
                  {submitting ? 'Assigning...' : heldRfid ? 'Replace Tag' : 'Assign Tag'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
