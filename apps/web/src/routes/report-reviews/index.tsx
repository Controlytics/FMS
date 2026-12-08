import { useMemo, useState } from 'react';
import useSWR from 'swr';
import { apiClient } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { useReauth } from '@/hooks/use-reauth';
import { useCan } from '@/hooks/use-can';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { ReauthDialog } from '@/components/reauth-dialog';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { useAuth } from '@/hooks/use-auth';
import { downloadReview, canDownloadReview, type ReviewSummary } from '@/lib/report-review';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import { LoadError, loadFailure } from '@/components/ui/load-error';

const STATUS_CHIP: Record<string, string> = {
  PENDING_REVIEW: 'bg-sky-50 text-sky-700 border-sky-200',
  PENDING_APPROVAL: 'bg-amber-50 text-amber-700 border-amber-200',
  APPROVED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  REJECTED: 'bg-rose-50 text-rose-700 border-rose-200',
};
const STATUS_LABEL: Record<string, string> = {
  PENDING_REVIEW: 'To Review', PENDING_APPROVAL: 'To Approve', APPROVED: 'Approved', REJECTED: 'Rejected',
};

interface Role { name: string; displayName: string; }

export function ReportReviewsPage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const reauth = useReauth();
  const can = useCan();
  const { formatDateTime } = useDatetimeFormat();
  const [tab, setTab] = useState<'queue' | 'all'>('queue');

  const { data: queueData, error: queueError, mutate: mutateQueue } = useSWR<{ data: ReviewSummary[] }>('/api/report-reviews/queue', { refreshInterval: 30000 });
  const { data: allData, error: allError, mutate: mutateAll } = useSWR<{ data: ReviewSummary[] }>('/api/report-reviews');
  const { data: rolesData } = useSWR<Role[]>('/api/roles/active');
  const roles = useMemo(() => (rolesData ?? []).filter((r) => r.name !== 'SUPER_ADMIN'), [rolesData]);

  const queue = queueData?.data ?? [];
  const all = allData?.data ?? [];

  // Action dialog state.
  const [dlg, setDlg] = useState<{ item: ReviewSummary; action: 'approve' | 'reject' } | null>(null);
  const [remarks, setRemarks] = useState('');
  const [approverRole, setApproverRole] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = () => { mutateQueue(); mutateAll(); };

  const openDlg = (item: ReviewSummary, action: 'approve' | 'reject') => {
    setDlg({ item, action }); setRemarks(''); setApproverRole('');
  };

  // What the confirm button waits for (2026-12-01: no toast-only checks): the
  // remarks (THE remarks rule, >= 3 once trimmed — approve and reject alike) and,
  // when a reviewer sends a report on, the approver role.
  const needsApprover = !!dlg && dlg.item.stage === 'REVIEW' && dlg.action === 'approve';
  const ready = !!dlg && isRemarkValid(remarks) && (!needsApprover || !!approverRole);

  const submit = () => {
    if (!dlg || !ready) return;
    const { item, action } = dlg;
    const isReview = item.stage === 'REVIEW';

    const url = `/api/report-reviews/${item.id}/${isReview ? 'review' : 'approve'}`;
    const body: Record<string, unknown> = { action, remarks: remarks.trim() };
    if (isReview && action === 'approve') body.assigneeRole = approverRole;
    const reauthAction = isReview ? 'REVIEW_REPORT' : 'APPROVE_REPORT';

    setBusy(true);
    reauth.execute(reauthAction, async (pw?: string) => {
      if (pw) await apiClient.postWithReauth(url, body, pw);
      else await apiClient.post(url, body);
    }, {
      onSuccess: () => {
        toast.success('Done', action === 'approve' ? (isReview ? 'Sent for approval' : 'Report approved') : 'Report rejected');
        setDlg(null); setBusy(false); refresh();
      },
      onError: (e: any) => { toast.error('Failed', e?.message ?? 'Action failed'); setBusy(false); },
      // A dismissed password prompt is not a failure (RR-1, 2026-10-22): back to the dialog.
      onCancel: () => setBusy(false),
    });
  };

  const download = async (item: ReviewSummary) => {
    // The re-rendered PDF's "Printed Date & Time" carries the time (2026-12-01).
    try { await downloadReview(item.id, formatDateTime, toast.warning); }
    catch (e: any) { toast.error('Download failed', e?.message ?? 'Could not build PDF'); }
  };

  const Row = ({ r, inQueue }: { r: ReviewSummary; inQueue: boolean }) => {
    // Phase 5C gating: Reject routes through the SAME endpoint as the primary action
    // (/review for REVIEW-stage, /approve for approval-stage), so both buttons share
    // the same stage-dependent gate. The report_reviews.reject tree node (gate
    // ['REPORT_APPROVE']) is NOT used directly — it doesn't model the review-stage
    // reject case and would silently strip Reject from REPORT_REVIEW-only users.
    const canAct = r.stage === 'REVIEW'
      ? can('report_reviews.review')   // /review endpoint — requires REPORT_REVIEW
      : can('report_reviews.approve'); // /approve endpoint — requires REPORT_APPROVE
    return (
      <div className="grid grid-cols-[1.6fr_1fr_1fr_auto] items-center gap-3 px-4 py-3 hover:bg-slate-50">
        <div>
          <div className="text-[14px] font-medium text-slate-800">{r.title}</div>
          <div className="text-[11px] text-slate-400">{r.reportType}{r.subtitle ? ` · ${r.subtitle}` : ''}</div>
        </div>
        <div className="text-[12px] text-slate-600">
          <div>By: <span className="font-mono">{r.generatedByName}</span></div>
          {r.reviewedByName && <div>Reviewed: <span className="font-mono">{r.reviewedByName}</span></div>}
          {r.approvedByName && <div>Approved: <span className="font-mono">{r.approvedByName}</span></div>}
        </div>
        <div>
          <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full border ${STATUS_CHIP[r.status] ?? 'bg-slate-100 text-slate-500 border-slate-200'}`}>
            {inQueue && r.stage ? (r.stage === 'REVIEW' ? 'Review now' : 'Approve now') : (STATUS_LABEL[r.status] ?? r.status)}
          </span>
          {/* Every decision's remarks, on every row (2026-12-01): they were shown
              only on a rejected report, and then only one of the two. */}
          {r.reviewRemarks?.trim() && (
            <div className={`text-[11px] mt-1 break-words ${r.status === 'REJECTED' && r.rejectionStage === 'REVIEW' ? 'text-rose-500' : 'text-slate-500'}`} data-testid="rr-review-remarks">
              <span className="font-semibold">{r.status === 'REJECTED' && r.rejectionStage === 'REVIEW' ? 'Rejected at review:' : 'Review:'}</span> {r.reviewRemarks.trim()}
            </div>
          )}
          {r.approvalRemarks?.trim() && (
            <div className={`text-[11px] mt-1 break-words ${r.status === 'REJECTED' ? 'text-rose-500' : 'text-slate-500'}`} data-testid="rr-approval-remarks">
              <span className="font-semibold">{r.status === 'REJECTED' ? 'Rejected at approval:' : 'Approval:'}</span> {r.approvalRemarks.trim()}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 justify-end">
          {inQueue ? (
            <>
              {canAct && (
                <button onClick={() => openDlg(r, 'approve')} className="px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white bg-emerald-600 hover:bg-emerald-700">
                  {r.stage === 'REVIEW' ? 'Review' : 'Approve'}
                </button>
              )}
              {canAct && (
                <button onClick={() => openDlg(r, 'reject')} className="px-3 py-1.5 rounded-lg text-[12px] font-semibold text-rose-600 border border-rose-200 hover:bg-rose-50">Reject</button>
              )}
            </>
          ) : (
            can('report_reviews.view') && canDownloadReview(user, r) && (
              <button onClick={() => download(r)} className="px-3 py-1.5 rounded-lg text-[12px] font-semibold text-slate-700 border border-slate-200 hover:bg-slate-50">Download PDF</button>
            )
          )}
        </div>
      </div>
    );
  };

  const list = tab === 'queue' ? queue : all;
  // The open tab's read (2026-12-02, F-07): failed = error + Retry; not yet in = loading.
  const listData = tab === 'queue' ? queueData : allData;
  const listFailed = loadFailure(tab === 'queue' ? queueError : allError, listData);

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <PageHeader
        className="mb-5"
        title="Report Reviews"
        subtitle="Reports sent for review/approval. Approved reports carry Printed By / Reviewed By / Approved By when downloaded."
      />

      <div className="flex items-center gap-2 mb-4">
        <button onClick={() => setTab('queue')} className={`px-4 py-2 rounded-lg text-sm font-semibold ${tab === 'queue' ? 'text-white bg-brand-600' : 'text-slate-600 bg-slate-100 hover:bg-slate-200'}`}>
          To Action {queue.length > 0 && <span className="ml-1 px-1.5 rounded-full bg-white/30 text-[11px]">{queue.length}</span>}
        </button>
        <button onClick={() => setTab('all')} className={`px-4 py-2 rounded-lg text-sm font-semibold ${tab === 'all' ? 'text-white bg-brand-600' : 'text-slate-600 bg-slate-100 hover:bg-slate-200'}`}>All Reports</button>
      </div>

      <div className="border border-slate-200 rounded-xl bg-white overflow-hidden divide-y divide-slate-100">
        {/* A failed read is an error with Retry, and a loading one says so: both
            read "Nothing awaiting your action." before (2026-12-02, F-07; B R10/R15). */}
        {listFailed ? (
          <LoadError error={listFailed} onRetry={() => (tab === 'queue' ? mutateQueue() : mutateAll())}
            what={tab === 'queue' ? 'the reports awaiting you' : 'the reports'} />
        ) : !listData ? (
          <div className="text-sm text-slate-400 py-12 text-center">Loading reports...</div>
        ) : list.length === 0 ? (
          <div className="text-sm text-slate-400 py-12 text-center">{tab === 'queue' ? 'Nothing awaiting your action.' : 'No reports yet.'}</div>
        ) : (
          list.map((r) => <Row key={r.id} r={r} inQueue={tab === 'queue'} />)
        )}
      </div>

      {/* Action dialog */}
      {dlg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !busy && setDlg(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="rr-dialog-title" className="bg-white rounded-2xl shadow-2xl w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <div className="px-6 py-4 rounded-t-2xl text-white" style={{ background: 'linear-gradient(to right, var(--theme-gradient-from), var(--theme-gradient-to))' }}>
              <h3 id="rr-dialog-title" className="font-bold">{dlg.action === 'approve' ? (dlg.item.stage === 'REVIEW' ? 'Review report' : 'Approve report') : 'Reject report'}</h3>
              <p className="text-white/80 text-[12px] mt-0.5">{dlg.item.title}</p>
            </div>
            <div className="p-6 space-y-4">
              {dlg.item.stage === 'REVIEW' && dlg.action === 'approve' && (
                <div>
                  <label htmlFor="rr-approver-role" className="text-xs font-semibold text-slate-500">Send to (approver role) <span className="text-red-500">*</span></label>
                  <Select id="rr-approver-role" value={approverRole} onChange={(e) => setApproverRole(e.target.value)}
                    className="mt-1">
                    <option value="">Select a role…</option>
                    {roles.map((r) => <option key={r.name} value={r.name}>{r.displayName || r.name}</option>)}
                  </Select>
                </div>
              )}
              <RemarksField value={remarks} onChange={setRemarks} label="Remarks" rows={3} danger={dlg.action === 'reject'}
                placeholder={dlg.action === 'reject' ? 'Reason for rejection (required)' : 'Reason for approval (required)'}
                testId="rr-remarks" className="" />
            </div>
            <div className="px-6 py-4 bg-slate-50 rounded-b-2xl flex justify-end gap-2">
              <button onClick={() => setDlg(null)} disabled={busy} className="px-4 py-2 rounded-lg text-sm font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
              <button onClick={submit} disabled={busy || !ready}
                className={`px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50 ${dlg.action === 'reject' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}>
                {busy ? 'Working…' : (dlg.action === 'reject' ? 'Reject' : 'Confirm')}
              </button>
            </div>
          </div>
        </div>
      )}

      <ReauthDialog open={reauth.isOpen} password={reauth.password} error={reauth.error} isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword} onConfirm={reauth.confirm} onCancel={() => { reauth.cancel(); setBusy(false); }} />
    </div>
  );
}
