import { useState } from 'react';
import useSWR from 'swr';
import { useAuth } from '../../hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { useCan } from '@/hooks/use-can';
import { useBlockChangeApproval } from '@/hooks/use-block-change-approval';
import { ReauthDialog } from '@/components/reauth-dialog';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import { usePageSize } from '@/hooks/use-pagination-config';
import { LoadError, loadFailure } from '@/components/ui/load-error';

const STATUS_CONFIG: Record<string, { label: string; bg: string; text: string; dot: string }> = {
  PENDING: { label: 'Pending', bg: 'bg-amber-50', text: 'text-amber-700', dot: 'bg-amber-500' },
  APPROVED: { label: 'Approved', bg: 'bg-emerald-50', text: 'text-emerald-700', dot: 'bg-emerald-500' },
  REJECTED: { label: 'Rejected', bg: 'bg-red-50', text: 'text-red-700', dot: 'bg-red-500' },
  EXPIRED: { label: 'Used', bg: 'bg-slate-100', text: 'text-slate-500', dot: 'bg-slate-400' },
};

export function ApprovalsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const can = useCan();
  // Audit 2026-05-04 follow-up: approve/reject flow extracted to a shared
  // hook so this page and mobile-wrapper.tsx don't drift again.
  const { process: processBlockChange, reauth } = useBlockChangeApproval();
  const { formatDate, formatTime } = useDatetimeFormat();
  const [filter, setFilter] = useState('PENDING');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize();
  const [processComment, setProcessComment] = useState('');
  const [processingId, setProcessingId] = useState<string | null>(null);

  // SUPER_ADMIN mirrors the backend permission bypass (apps/api/src/plugins/rbac.ts:22).
  // Without this clause, a super admin landing here would see "your requests" mode
  // (mine=true, no pending count, no approve/reject buttons) because the seed file
  // doesn't list BLOCK_CHANGE_APPROVE in the permissions array — even though the
  // backend lets them through unconditionally.
  const isApprover = user?.role === 'SUPER_ADMIN' || user?.permissions?.includes('BLOCK_CHANGE_APPROVE');
  const swrKey = `/api/block-change-requests?page=${page}&limit=${pageSize}&status=${filter}${!isApprover ? '&mine=true' : ''}`;
  const { data, error, isLoading, mutate: reload } = useSWR(swrKey);
  const { data: pendingData } = useSWR(isApprover ? '/api/block-change-requests/pending-count' : null);
  // A failed read is an error with Retry, never "No pending requests" (2026-12-02, F-07).
  const failed = loadFailure(error, data);

  // Decision remarks are required (>= 3 once trimmed, max 500 — the API's rule).
  const commentOk = (id: string) => processingId === id && isRemarkValid(processComment, 'remark', 500);

  const handleProcess = (id: string, action: 'approve' | 'reject') => {
    if (!commentOk(id)) return;
    setProcessingId(id);
    processBlockChange(id, action, processComment, {
      mutateKeys: isApprover
        ? [swrKey, '/api/block-change-requests/pending-count']
        : [swrKey],
      onSuccess: () => {
        setProcessComment('');
        setProcessingId(null);
        toast.success(`Request ${action === 'approve' ? 'approved' : 'rejected'}`);
      },
      onError: (e: any) => {
        toast.error('Error', e.message || `Failed to ${action}`);
        setProcessingId(null);
      },
      // A dismissed password prompt is not an error (AP-1, 2026-10-22).
      onCancel: () => setProcessingId(null),
    });
  };

  const requests = data?.data ?? [];
  const pendingCount = pendingData?.count ?? 0;
  // The tiles are real totals (2026-12-02, F-21): the list answers with a count
  // per status in this page's scope (yours, for a requester; all, for an
  // approver), whichever status tab is open. They counted the rows of the page
  // on screen, so "Approved" read 0 on the Pending tab, and "Total" was the
  // open tab's total. A dash, never a 0, until the counts arrive.
  const counts: Record<string, number> | undefined = data?.statusCounts;
  const tile = (key: 'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED') => (counts ? (counts[key] ?? 0) : '—');

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <PageHeader
        title="Approvals"
        subtitle={isApprover ? 'Review and process block change requests' : 'Track your block change requests'}
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />}
        actions={isApprover && pendingCount > 0 && (
          <div className="px-4 py-2 bg-amber-50 border border-amber-200 rounded-xl text-amber-700 text-sm font-semibold">
            {pendingCount} pending request{pendingCount !== 1 ? 's' : ''}
          </div>
        )}
      />

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard
          label="Total Requests"
          value={tile('ALL')}
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />}
        />
        <StatCard
          label="Pending"
          value={tile('PENDING')}
          iconBg="bg-amber-50"
          iconColor="text-amber-600"
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />}
        />
        <StatCard
          label="Approved"
          value={tile('APPROVED')}
          iconBg="bg-emerald-50"
          iconColor="text-emerald-600"
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />}
        />
        <StatCard
          label="Rejected"
          value={tile('REJECTED')}
          iconBg="bg-red-50"
          iconColor="text-red-500"
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />}
        />
      </div>

      {/* Filter Tabs */}
      <div className="flex gap-1 bg-slate-100 rounded-xl p-1 w-fit">
        {[
          { key: 'PENDING', label: 'Pending' },
          { key: 'APPROVED', label: 'Approved' },
          { key: 'REJECTED', label: 'Rejected' },
          { key: 'ALL', label: 'All' },
        ].map(f => (
          <button key={f.key} onClick={() => { setFilter(f.key); setPage(1); }}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${filter === f.key
              ? 'bg-white shadow-xs text-brand-700' : 'text-slate-500 hover:text-slate-700'}`}>
            {f.label}
          </button>
        ))}
      </div>

      {/* Requests List */}
      {failed ? (
        <div className="bg-white border border-slate-200 rounded-xl">
          <LoadError error={failed} onRetry={() => reload()} what="the block change requests" />
        </div>
      ) : isLoading ? (
        <div className="flex justify-center py-20">
          <div className="w-8 h-8 border-3 border-brand-600 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : requests.length === 0 ? (
        <div className="text-center py-20">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-slate-100 flex items-center justify-center">
            <svg className="w-8 h-8 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          </div>
          <p className="text-slate-500 font-medium">No {filter !== 'ALL' ? filter.toLowerCase() : ''} requests</p>
        </div>
      ) : (
        <div className="space-y-3">
          {requests.map((r: any) => {
            const sc = STATUS_CONFIG[r.status] ?? STATUS_CONFIG.PENDING;
            return (
              <div key={r.id} className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs hover:border-slate-300 transition-colors">
                <div className={`h-1 ${r.status === 'PENDING' ? 'bg-gradient-to-r from-amber-400 to-orange-400' : r.status === 'APPROVED' ? 'bg-gradient-to-r from-emerald-400 to-green-500' : r.status === 'REJECTED' ? 'bg-gradient-to-r from-red-400 to-rose-500' : 'bg-gradient-to-r from-slate-300 to-slate-400'}`} />
                <div className="p-5">
                  <div className="flex items-start justify-between">
                    <div className="flex-1">
                      <div className="flex items-center gap-3 mb-2">
                        <h3 className="text-base font-bold text-slate-800">{r.filterName}</h3>
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-semibold rounded-full ${sc.bg} ${sc.text}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${sc.dot}`} />
                          {sc.label}
                        </span>
                      </div>
                      <div className="flex items-center gap-4 text-sm text-slate-500">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-slate-700">{r.fromBlockName}</span>
                          <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" /></svg>
                          <span className="font-medium text-brand-700">{r.toBlockName}</span>
                        </div>
                      </div>
                      {r.reason && <p className="text-sm text-slate-400 mt-2">Reason: {r.reason}</p>}
                      <div className="flex items-center gap-4 mt-2 text-xs text-slate-400">
                        <span>By: {r.requestedByName}</span>
                        <span>{formatDate(new Date(r.createdAt))} {formatTime(new Date(r.createdAt))}</span>
                        {r.processedByName && <span>Processed by: {r.processedByName}</span>}
                        {r.processedComment && <span>Comment: {r.processedComment}</span>}
                      </div>
                    </div>

                    {/* Actions for approver — both nodes share gate ['BLOCK_CHANGE_APPROVE'] */}
                    {can('block_change.approve') && r.status === 'PENDING' && (
                      <div className="flex items-center gap-2 ml-4 shrink-0">
                        <RemarksField
                          singleLine
                          // Names the request, so each row's box is told apart (a11y).
                          label={`Comment for ${r.filterName}`}
                          kind="remark"
                          max={500}
                          className="w-56"
                          testId={`block-change-comment-${r.id}`}
                          placeholder="Comment (required)"
                          hint="Required. Recorded in the audit trail."
                          value={processingId === r.id ? processComment : ''}
                          onChange={v => { if (processingId !== r.id) setProcessingId(r.id); setProcessComment(v); }}
                        />
                        <button onClick={() => handleProcess(r.id, 'approve')}
                          disabled={!commentOk(r.id)}
                          className="h-8 px-4 bg-emerald-600 text-white text-xs font-semibold rounded-lg hover:bg-emerald-700 transition-colors disabled:opacity-50">
                          Approve
                        </button>
                        <button onClick={() => handleProcess(r.id, 'reject')}
                          disabled={!commentOk(r.id)}
                          className="h-8 px-4 bg-red-600 text-white text-xs font-semibold rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50">
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {(data?.total ?? 0) > 0 && (
        <div className="bg-white rounded-xl border border-slate-200">
          <Pagination page={page} pageSize={pageSize} totalItems={data?.total ?? 0} onPageChange={setPage} onPageSizeChange={setPageSize} />
        </div>
      )}

      <ReauthDialog
        open={reauth.isOpen}
        password={reauth.password}
        error={reauth.error}
        isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword}
        onConfirm={reauth.confirm}
        onCancel={() => { reauth.cancel(); setProcessingId(null); }}
        actionLabel={reauth.pendingActionLabel ?? 'Process Block Change'}
      />
    </div>
  );
}
