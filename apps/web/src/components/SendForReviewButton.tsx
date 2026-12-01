import { useMemo, useState } from 'react';
import { ALL_ROWS } from '@/lib/page-size';
import useSWR from 'swr';
import { useToast } from '@/hooks/use-toast';
import { useReauth } from '@/hooks/use-reauth';
import { ReauthPrompt } from '@/components/reauth-prompt';
import { submitForReview } from '@/lib/report-review';
import type { ReportSnapshot } from '@/lib/pdf-report';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';

interface Role { name: string; displayName: string; }
interface User { id: string; username: string; role?: string; fullName?: string; }

/**
 * "Send for Review" — captures the current report as a snapshot and sends it to
 * a user OR a role for the review/approval workflow. Drop it next to a report's
 * ExportMenu; pass a buildSnapshot() that builds the report and returns
 * report.getSnapshot().
 */
// 2026-06-22: "Send for Review" is HIDDEN across all report pages per request.
// The component renders nothing, which also fixes Export-menu placement on pages
// where it was a bare sibling in a `justify-between` header (the null child drops
// out of the flex row, so the Export button lands on the right instead of being
// stranded in the middle). The review-workflow UI below is retained for easy
// re-enable — flip this flag back to true.
const SEND_FOR_REVIEW_ENABLED = false;

interface SendForReviewProps {
  buildSnapshot: () => Promise<ReportSnapshot | null> | ReportSnapshot | null;
  className?: string;
}

export function SendForReviewButton(props: SendForReviewProps) {
  // Hidden per request (see SEND_FOR_REVIEW_ENABLED). No hooks here, so a hidden
  // button runs none of SendForReview's (no re-auth policy read, no request).
  if (!SEND_FOR_REVIEW_ENABLED) return null;
  return <SendForReview {...props} />;
}

/**
 * The button and its dialog. Exported for its tests (the page wrapper above is
 * switched off). The POST is gated by the SUBMIT_REPORT_REVIEW re-auth row, so it
 * goes through useReauth and renders the prompt (2026-12-01): it used to post
 * directly and get a bare 401 whenever the row was on.
 */
export function SendForReview({ buildSnapshot, className }: SendForReviewProps) {
  const { toast } = useToast();
  const reauth = useReauth();
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<ReportSnapshot | null>(null);
  const [mode, setMode] = useState<'role' | 'user'>('role');
  const [role, setRole] = useState('');
  const [userId, setUserId] = useState('');
  // Why it is sent (required since 2026-12-01; the server refuses a missing or
  // short one before the signature). The audit row's reason.
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const { data: rolesData } = useSWR<Role[]>(open ? '/api/roles/active' : null);
  const { data: usersData } = useSWR<any>(open ? `/api/users?limit=${ALL_ROWS}` : null);
  const roles = useMemo(() => (rolesData ?? []).filter((r) => r.name !== 'SUPER_ADMIN'), [rolesData]);
  const users: User[] = useMemo(() => {
    const raw = Array.isArray(usersData) ? usersData : (usersData?.data ?? usersData?.users ?? []);
    return (raw as User[]).filter((u) => u.username);
  }, [usersData]);

  const start = async () => {
    try {
      const snap = await buildSnapshot();
      if (!snap || !snap.sections?.length) { toast.error('Nothing to send', 'There is no report data to send for review.'); return; }
      setSnapshot(snap); setRole(''); setUserId(''); setReason(''); setMode('role'); setOpen(true);
    } catch (e: any) { toast.error('Failed', e?.message ?? 'Could not prepare the report.'); }
  };

  // What Send waits for (no toast-only checks): an assignee and the reason.
  const ready = !!snapshot && (mode === 'role' ? !!role : !!userId) && isRemarkValid(reason);
  const send = () => {
    if (!snapshot || !ready) return;
    // Captured once: the execute callback runs again after a password prompt.
    const snap = snapshot;
    const assignee = mode === 'role' ? { role } : { userId };
    const why = reason.trim();
    setBusy(true);
    reauth.execute('SUBMIT_REPORT_REVIEW', async (password?: string) => {
      await submitForReview(snap, assignee, why, password);
    }, {
      onSuccess: () => { toast.success('Sent for review', 'The report is now awaiting review.'); setOpen(false); setBusy(false); },
      onError: (e: any) => { toast.error('Failed', e?.message ?? 'Could not send for review.'); setBusy(false); },
      // A dismissed password prompt is not a failure: back to the dialog.
      onCancel: () => setBusy(false),
    });
  };

  return (
    <>
      <button onClick={start} className={className ?? 'flex items-center gap-2 px-4 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-700 hover:bg-slate-50 hover:border-slate-300 transition-colors'}>
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" /></svg>
        Send for Review
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !busy && setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label="Send report for review" className="bg-white rounded-2xl shadow-2xl w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <div className="px-6 py-4 rounded-t-2xl text-white" style={{ background: 'linear-gradient(to right, var(--theme-gradient-from), var(--theme-gradient-to))' }}>
              <h3 className="font-bold">Send report for review</h3>
              <p className="text-white/80 text-[12px] mt-0.5">{snapshot?.title}</p>
            </div>
            <div className="p-6 space-y-4">
              <div className="flex items-center gap-2">
                <button onClick={() => setMode('role')} className={`px-3 py-1.5 rounded-lg text-[12px] font-semibold ${mode === 'role' ? 'text-white bg-cyan-600' : 'text-slate-600 bg-slate-100'}`}>To a role</button>
                <button onClick={() => setMode('user')} className={`px-3 py-1.5 rounded-lg text-[12px] font-semibold ${mode === 'user' ? 'text-white bg-cyan-600' : 'text-slate-600 bg-slate-100'}`}>To a user</button>
              </div>
              {mode === 'role' ? (
                <select aria-label="Send to role" value={role} onChange={(e) => setRole(e.target.value)} className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-700 bg-white focus:outline-none focus:ring-3 focus:ring-brand-600/15">
                  <option value="">Select a role…</option>
                  {roles.map((r) => <option key={r.name} value={r.name}>{r.displayName || r.name}</option>)}
                </select>
              ) : (
                <select aria-label="Send to user" value={userId} onChange={(e) => setUserId(e.target.value)} className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-700 bg-white focus:outline-none focus:ring-3 focus:ring-brand-600/15">
                  <option value="">Select a user…</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.username}{u.role ? ` (${u.role})` : ''}</option>)}
                </select>
              )}
              <RemarksField value={reason} onChange={setReason} label="Reason" disabled={busy}
                placeholder="Why is this report sent for review? (required)" testId="send-for-review-reason" className="" />
            </div>
            <div className="px-6 py-4 bg-slate-50 rounded-b-2xl flex justify-end gap-2">
              <button onClick={() => setOpen(false)} disabled={busy} className="px-4 py-2 rounded-lg text-sm font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
              <button onClick={send} disabled={busy || !ready} className="px-4 py-2 rounded-lg text-sm font-semibold text-white bg-gradient-to-r from-teal-500 to-cyan-600 disabled:opacity-50">{busy ? 'Sending…' : 'Send'}</button>
            </div>
          </div>
        </div>
      )}

      <ReauthPrompt reauth={reauth} actionLabel="Send for Review" />
    </>
  );
}
