import { useEffect, useRef, useState } from 'react';
import useSWR, { mutate } from 'swr';
import { useCan } from '@/hooks/use-can';
import { useReauth } from '@/hooks/use-reauth';
import { ReauthDialog } from '@/components/reauth-dialog';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { useToast } from '@/hooks/use-toast';
import { api } from '@/lib/api-client';
import { useCopiedFlag } from '@/hooks/use-copied-flag';
import { copyText, COPY_FAILED } from '@/lib/clipboard';
import { Pagination } from '@/components/ui/pagination';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { ALL_ROWS } from '@/lib/page-size';
import { SuperAdminRecordEditDialog, SuperAdminEditButton, useIsSuperAdmin, userOptions, type EditFieldSpec } from '@/components/super-admin-record-edit';
import { usePageSize } from '@/hooks/use-pagination-config';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';

/** The decision remark: >= 3 characters after trimming, at most 500 — the API's
 *  rule on POST /api/admin-requests/:id/process (operator 2026-12-01). */
const ADMIN_REMARKS_MAX = 500;

const TYPE_CFG: Record<string, { label: string; bg: string; text: string; border: string; icon: string }> = {
  CREATE_USER: { label: 'Create User', bg: 'bg-blue-50', text: 'text-blue-700', border: 'border-blue-200', icon: '+' },
  MODIFY_USER: { label: 'Modify User', bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200', icon: '~' },
  UNLOCK: { label: 'Unlock Account', bg: 'bg-red-50', text: 'text-red-700', border: 'border-red-200', icon: '!' },
  FORGOT_PASSWORD: { label: 'Forgot Password', bg: 'bg-purple-50', text: 'text-purple-700', border: 'border-purple-200', icon: '?' },
  // OQ-19: Contact Admin has always submitted these two (contact-admin.tsx) and
  // the server executes them (admin-request.service.ts), but this map lacked
  // them - so the queue showed the raw code, the details panel dumped JSON and
  // the approval toast read "undefined request has been approved".
  ENABLE_ACCOUNT: { label: 'Enable Account', bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200', icon: '+' },
  DISABLE_ACCOUNT: { label: 'Disable Account', bg: 'bg-slate-100', text: 'text-slate-700', border: 'border-slate-300', icon: '-' },
};

/** Readable request-type name; never "undefined" for a type this page does not know. */
const typeLabel = (requestType: string | undefined) => TYPE_CFG[requestType ?? '']?.label ?? requestType ?? 'Admin';

const STATUS_CFG: Record<string, { label: string; bg: string; text: string; border: string; dot: string }> = {
  PENDING: { label: 'Pending', bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200', dot: 'bg-amber-400 animate-pulse' },
  APPROVED: { label: 'Approved', bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200', dot: 'bg-emerald-400' },
  REJECTED: { label: 'Rejected', bg: 'bg-red-50', text: 'text-red-700', border: 'border-red-200', dot: 'bg-red-400' },
};

// Full static class strings (no interpolation) so Tailwind's scanner keeps them.
const STAT_ACCENTS: Record<string, { iconBg: string; ring: string }> = {
  cyan: { iconBg: 'bg-cyan-50 text-cyan-600', ring: 'border-cyan-300 ring-2 ring-cyan-100' },
  amber: { iconBg: 'bg-amber-50 text-amber-600', ring: 'border-amber-300 ring-2 ring-amber-100' },
  emerald: { iconBg: 'bg-emerald-50 text-emerald-600', ring: 'border-emerald-300 ring-2 ring-emerald-100' },
  rose: { iconBg: 'bg-rose-50 text-rose-600', ring: 'border-rose-300 ring-2 ring-rose-100' },
};

const ICON = {
  inbox: <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0l-2.5 5a2 2 0 01-1.8 1.1H8.3a2 2 0 01-1.8-1.1L4 13m16 0h-4.5l-1 2h-5l-1-2H4" /></svg>,
  clock: <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
  check: <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
  x: <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
};

const STAT_CARDS: { key: string; countKey: 'all' | 'PENDING' | 'APPROVED' | 'REJECTED'; label: string; accent: string; icon: React.ReactNode }[] = [
  { key: '', countKey: 'all', label: 'All Requests', accent: 'cyan', icon: ICON.inbox },
  { key: 'PENDING', countKey: 'PENDING', label: 'Pending', accent: 'amber', icon: ICON.clock },
  { key: 'APPROVED', countKey: 'APPROVED', label: 'Approved', accent: 'emerald', icon: ICON.check },
  { key: 'REJECTED', countKey: 'REJECTED', label: 'Rejected', accent: 'rose', icon: ICON.x },
];

/**
 * G-04 (security audit 2026-12-10): a request sent from the sign-in page is
 * PUBLIC. Nobody signed in to send it, so the name and employee ID on it were
 * typed by whoever sent it and may be someone else's. Only a Super Admin's
 * manual entry (Filter Data Management) is not public. Unknown = not verified.
 */
export function isUnverifiedRequest(req: { manualEntry?: boolean | null }): boolean {
  return req.manualEntry !== true;
}

function UnverifiedIdentityBadge() {
  return (
    <span
      title="Sent from the sign-in page without signing in. The name and employee ID were typed by the sender."
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap"
    >
      Identity not verified
    </span>
  );
}

export function AdminRequestsPage() {
  const can = useCan();
  const canApprove = can('admin_requests.approve');
  const canReject = can('admin_requests.reject');
  const { formatDate, formatDateTime } = useDatetimeFormat();
  const { toast } = useToast();
  const reauth = useReauth();
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [selectedRequest, setSelectedRequest] = useState<any>(null);
  const [adminRemarks, setAdminRemarks] = useState('');
  const [processing, setProcessing] = useState(false);
  const [approvalResult, setApprovalResult] = useState<{ username?: string; temporaryPassword?: string; message?: string; requestType?: string } | null>(null);
  const [copied, showCopied, resetCopied] = useCopiedFlag<string>('');

  // SUPER_ADMIN edit of any column (2026-09-05) - same endpoint and rules as
  // the Filter Data Management console's Admin Requests tab.
  const isSuperAdmin = useIsSuperAdmin();
  const [editReq, setEditReq] = useState<any>(null);
  const { data: usersData } = useSWR<any>(isSuperAdmin ? `/api/users?page=1&limit=${ALL_ROWS}` : null);
  const adminRequestFields: EditFieldSpec[] = [
    { key: 'requestType', label: 'Type', type: 'select', required: true, options: Object.entries(TYPE_CFG).map(([value, c]) => ({ value, label: c.label })) },
    { key: 'status', label: 'Status', type: 'select', required: true, options: Object.entries(STATUS_CFG).map(([value, c]) => ({ value, label: c.label })) },
    { key: 'requesterName', label: 'Requester name', type: 'text', required: true },
    { key: 'requesterEmployeeId', label: 'Employee ID', type: 'text' },
    { key: 'requesterEmail', label: 'Email', type: 'text' },
    { key: 'requestedAt', label: 'Submitted at', type: 'datetime', required: true },
    { key: 'processedAt', label: 'Processed at', type: 'datetime' },
    { key: 'processedBy', label: 'Processed by', type: 'select', options: userOptions((usersData as any)?.data ?? [], 'username'), emptyOption: '-- nobody --' },
    { key: 'remarks', label: 'Requester remarks', type: 'textarea' },
    { key: 'adminRemarks', label: 'Admin remarks', type: 'textarea' },
  ];
  const saveAdminRequest = async (changed: Record<string, any>, reason: string, password?: string) => {
    const body: Record<string, any> = { ...changed, _changeReason: reason };
    const url = `/api/super-admin/data/admin-requests/${editReq.id}`;
    return password ? api.putWithReauth<any>(url, body, password) : api.put<any>(url, body);
  };

  // A11y (M83): both overlays below are hand-rolled rather than the shared
  // `ui/dialog` (the slide-over is a right-edge panel, the result dialog has its
  // own gradient chrome), so they must bring their own Escape handling + focus
  // move — same pattern as components/ui/message-dialog.tsx. Without this a
  // keyboard user could open neither, and could not dismiss what they opened.
  const panelRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  // Escape closes the topmost overlay: the result dialog sits above the panel.
  useEffect(() => {
    if (!selectedRequest && !approvalResult) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (approvalResult) { setApprovalResult(null); resetCopied(); }
      else setSelectedRequest(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedRequest, approvalResult, resetCopied]);

  // Move focus into each overlay when it opens so keyboard/AT users land inside
  // it (and so Escape reaches the handler above without a stray focus target).
  useEffect(() => { if (selectedRequest) panelRef.current?.focus(); }, [selectedRequest]);
  useEffect(() => { if (approvalResult) resultRef.current?.focus(); }, [approvalResult]);

  // Fetch the full set once and filter client-side. Server-side ?status= would
  // zero out the other buckets, making the status counts wrong while a filter
  // is active — so counts + filtering both run off the same full list here.
  const { data, error, isLoading, mutate: reload } = useSWR('/api/admin-requests', { refreshInterval: 15000 });
  // M82: a failed fetch used to fall through to "No requests found", telling an
  // approver the queue was empty when it had not been read at all. SWR keeps
  // the last good data on a later error, so only a fetch with NOTHING to show
  // gets the error panel. A 403 toast is suppressed globally (swr-config.ts),
  // so this panel is the only place the operator learns why.
  const loadFailed = !!error && !data;
  const loadForbidden = loadFailed && (error as any)?.status === 403;
  const allRequests: any[] = data?.data ?? [];
  const counts = {
    all: allRequests.length,
    PENDING: allRequests.filter((r) => r.status === 'PENDING').length,
    APPROVED: allRequests.filter((r) => r.status === 'APPROVED').length,
    REJECTED: allRequests.filter((r) => r.status === 'REJECTED').length,
  };
  const pendingCount = counts.PENDING;
  const q = search.trim().toLowerCase();
  const requests = allRequests.filter((r) =>
    (!statusFilter || r.status === statusFilter) &&
    (!q || (r.requesterName ?? '').toLowerCase().includes(q) || (r.requesterEmployeeId ?? '').toLowerCase().includes(q)));

  // Pagination — slice the filtered rows.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize();
  useEffect(() => { setPage(1); }, [statusFilter, search]);
  const totalPages = Math.max(1, Math.ceil(requests.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedRequests = requests.slice((safePage - 1) * pageSize, safePage * pageSize);

  const remarksOk = isRemarkValid(adminRemarks, 'remark', ADMIN_REMARKS_MAX);

  const handleProcess = (action: 'approve' | 'reject') => {
    if (!selectedRequest) return;
    // The buttons are disabled until the remark meets the rule (no toast-only
    // check). Read BEFORE execute: approving a role change is always-on (OD-01),
    // so the callback can run twice.
    const remarks = adminRemarks.trim();
    if (!isRemarkValid(remarks, 'remark', ADMIN_REMARKS_MAX)) return;
    setProcessing(true);
    let response: any = null;
    const reqType = selectedRequest.requestType;
    // M1 (audit 2026-05-04): APPROVE_ADMIN_REQUEST replaces the previous
    // CREATE_USER reauth action so password-reset / unlock / modify-user
    // approvals don't get logged under a misleading "create user" key.
    reauth.execute(
      'APPROVE_ADMIN_REQUEST',
      async (password?: string) => {
        const body = { action, adminRemarks: remarks };
        if (password) {
          response = await api.postWithReauth(`/api/admin-requests/${selectedRequest.id}/process`, body, password);
        } else {
          response = await api.post(`/api/admin-requests/${selectedRequest.id}/process`, body);
        }
      },
      {
        onSuccess: () => {
          // The server answers "No action taken - already enabled" (actionTaken
          // false) for a request that had nothing to do. That is not an approval
          // that changed anything, so it must not open the green "Request
          // Approved" credentials dialog. Enable/Disable return a username but
          // no credentials, so they get a toast, not a credentials dialog.
          const noCredTypes = ['ENABLE_ACCOUNT', 'DISABLE_ACCOUNT'];
          const hasCreds = action === 'approve' && response?.actionTaken !== false
            && (response?.temporaryPassword || (response?.username && !noCredTypes.includes(reqType)));
          if (action === 'approve' && response?.actionTaken === false) {
            toast.warning('No action taken', response?.message ?? `${typeLabel(reqType)} request closed without a change.`);
          } else if (hasCreds) {
            setApprovalResult({
              username: response.username,
              temporaryPassword: response.temporaryPassword,
              message: response.message,
              requestType: reqType,
            });
          } else {
            toast.success(
              action === 'approve' ? 'Request Approved' : 'Request Rejected',
              response?.message && action === 'approve'
                ? response.message
                : `${typeLabel(reqType)} request has been ${action === 'approve' ? 'approved' : 'rejected'}.`,
            );
          }
          setSelectedRequest(null);
          setAdminRemarks('');
          setProcessing(false);
          mutate('/api/admin-requests');
        },
        onError: (err: any) => {
          toast.error('Action Failed', err.message ?? 'Something went wrong');
          setProcessing(false);
        },
        // A dismissed password prompt is not a failure (AR-1, 2026-10-22).
        onCancel: () => setProcessing(false),
      },
    );
  };

  const copyToClipboard = async (text: string, key: string) => {
    if (await copyText(text)) showCopied(key);
    else toast.errorToast(COPY_FAILED.title, COPY_FAILED.message);
  };

  const timeAgo = (date: string) => {
    const ms = Date.now() - new Date(date).getTime();
    const mins = Math.floor(ms / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    // A week or older: the configured date, as the Notifications page does
    // (2026-12-01). "214d ago" was the only date an old request showed.
    if (days < 7) return `${days}d ago`;
    return formatDate(date);
  };

  const renderRequestDetails = (req: any) => {
    const rd = req.requestData ?? {};
    const fields: [string, string][] = [];
    switch (req.requestType) {
      case 'CREATE_USER':
        fields.push(['User ID', rd.username || '(auto-generated)'], ['Full Name', rd.fullName], ['Email', rd.email], ['Department', rd.department || '-'], ['Requested Role', rd.requestedRole]);
        break;
      case 'MODIFY_USER':
        // Role-only requests (2026-10-01) carry the server-stamped currentRole;
        // older requests for other fields keep the generic layout.
        if (rd.modifyField === 'role') {
          fields.push(['User ID', rd.username], ['Current Role', rd.currentRole ?? '-'], ['New Role', rd.newValue]);
        } else {
          fields.push(['User ID', rd.username], ['Modify Field', rd.modifyField], ['New Value', rd.newValue]);
        }
        break;
      case 'UNLOCK':
      case 'FORGOT_PASSWORD':
        fields.push(['User ID', rd.username]);
        break;
      case 'ENABLE_ACCOUNT':
      case 'DISABLE_ACCOUNT':
        // The requester's reason is the request's own `remarks` column;
        // requestData only carries the target account.
        fields.push(
          ['User ID', rd.username || '-'],
          ['Requested action', req.requestType === 'ENABLE_ACCOUNT' ? 'Enable the account' : 'Disable the account'],
          ['Reason', req.remarks || '-'],
        );
        break;
      default:
        return <pre className="text-xs text-slate-500 bg-slate-50 rounded-lg p-3">{JSON.stringify(rd, null, 2)}</pre>;
    }
    return (
      <div className="grid grid-cols-2 gap-3">
        {fields.map(([label, value]) => (
          <div key={label} className="space-y-0.5">
            <div className="text-xs text-slate-500 font-medium">{label}</div>
            <div className="text-[13px] font-medium text-slate-800">{value}</div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-6 pt-5 pb-4 border-b border-slate-100 bg-white shrink-0 space-y-4">
        <PageHeader
          title="Admin Requests"
          subtitle={loadFailed ? 'Request list unavailable' : pendingCount > 0 ? (
            <><span className="text-amber-600 font-semibold">{pendingCount} pending</span> request{pendingCount !== 1 ? 's' : ''} awaiting review</>
          ) : 'All requests have been processed'}
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />}
          actions={
            /* Search */
            <div className="relative w-72 max-w-full">
              <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" />
              </svg>
              <Input
                aria-label="Search requests by requester or employee ID"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search requester or ID…"
                className="pl-9 pr-8"
              />
              {search && (
                <button type="button" aria-label="Clear search" onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-300 hover:text-slate-500 text-lg leading-none"><span aria-hidden="true">×</span></button>
              )}
            </div>
          }
        />

        {/* Stat / filter cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {STAT_CARDS.map((c) => {
            const active = statusFilter === c.key;
            const a = STAT_ACCENTS[c.accent];
            return (
              // aria-pressed carries the active state that is otherwise only
              // conveyed by the accent ring.
              <button key={c.key} onClick={() => setStatusFilter(c.key)} aria-pressed={active}
                className={`flex items-center gap-3 p-3.5 rounded-xl border bg-white text-left transition-all ${active ? `${a.ring} shadow-sm` : 'border-slate-200 hover:border-slate-300 hover:shadow-sm'}`}>
                <span className={`grid place-items-center w-10 h-10 rounded-lg shrink-0 ${a.iconBg}`}>{c.icon}</span>
                <div className="min-w-0">
                  <div className="text-xl font-semibold text-slate-900 tabular-nums leading-none">{counts[c.countKey]}</div>
                  <div className="text-xs font-medium text-slate-500 mt-1 truncate">{c.label}</div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto">
        {loadFailed ? (
          <div role="alert" className="flex flex-col items-center justify-center py-20 gap-2 text-center px-6">
            <span className="text-[14px] font-semibold text-red-700">
              {loadForbidden ? 'You do not have permission to view admin requests' : 'Could not load admin requests'}
            </span>
            <span className="text-[13px] text-slate-500 max-w-md">
              {loadForbidden
                ? 'Your role is not allowed to read this queue. Ask an administrator to grant access.'
                : ((error as any)?.message || 'The server did not answer, so the queue could not be read.')}
            </span>
            {!loadForbidden && (
              <button onClick={() => reload()} className="mt-2 px-4 py-2 rounded-lg text-[13px] font-semibold text-white bg-brand-600 hover:bg-brand-700">
                Retry
              </button>
            )}
          </div>
        ) : isLoading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3">
            <div className="w-8 h-8 border-2 border-brand-600 border-t-transparent rounded-full animate-spin" />
            <span className="text-[13px] text-slate-400">Loading requests...</span>
          </div>
        ) : requests.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3">
            <svg className="w-14 h-14 text-slate-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
            </svg>
            {allRequests.length === 0 ? (
              <>
                <span className="text-slate-400 font-medium text-[14px]">No requests found</span>
                <span className="text-[13px] text-slate-300">Requests will appear when users submit them</span>
              </>
            ) : (
              <>
                <span className="text-slate-400 font-medium text-[14px]">No matching requests</span>
                <span className="text-[13px] text-slate-300">Try a different filter or search term</span>
                <button onClick={() => { setStatusFilter(''); setSearch(''); }}
                  className="mt-1 text-[12px] font-semibold text-brand-600 hover:text-brand-700">Clear filters</button>
              </>
            )}
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10">
              <tr className="bg-slate-50">
                {['Requester', 'Type', 'Status', 'Requester remarks', 'Admin remarks', 'Submitted', 'Time', ''].map((h, i) => (
                  // The last header is the empty action column — it labels no
                  // column of data, so it gets no scope (an unscoped empty th is
                  // announced as a stray column header by screen readers).
                  <th key={i} scope={h ? 'col' : undefined} className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap bg-slate-50">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="bg-white">
              {pagedRequests.map((req: any) => {
                const tc = TYPE_CFG[req.requestType] ?? { label: req.requestType, bg: 'bg-slate-50', text: 'text-slate-600', border: 'border-slate-200', icon: '?' };
                const sc = STATUS_CFG[req.status] ?? { label: req.status, bg: 'bg-slate-50', text: 'text-slate-600', border: 'border-slate-200', dot: 'bg-slate-400' };
                const isPending = req.status === 'PENDING';

                const openRequest = () => { setSelectedRequest(req); setAdminRemarks(''); setProcessing(false); };

                return (
                  // M83: the row is the ONLY way to open a request, so it must be
                  // reachable and activatable by keyboard — pre-fix it was
                  // `onClick`-only, which locked keyboard/AT users out of the
                  // approval queue entirely. role=button + tabIndex + Enter/Space
                  // is the standard non-native-control pattern.
                  <tr key={req.id} className={`hover:bg-slate-50 transition-colors group cursor-pointer focus:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-600/15 ${isPending ? 'bg-amber-50/20' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${isPending ? 'Review' : 'View'} ${tc.label} request from ${req.requesterName}${isUnverifiedRequest(req) ? ', identity not verified' : ''}`}
                    onClick={openRequest}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault(); // Space would otherwise scroll the table
                        openRequest();
                      }
                    }}>
                    <td className="px-4 py-2.5 text-slate-700">
                      <div className="flex items-center gap-3">
                        <span className="grid place-items-center w-9 h-9 rounded-full bg-brand-100 text-brand-700 font-semibold text-[13px] shrink-0">
                          {(req.requesterName ?? '?')[0].toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <div className="text-[13px] font-semibold text-slate-800 truncate">{req.requesterName}</div>
                          {req.requesterEmployeeId && <div className="text-[11px] text-slate-400">{req.requesterEmployeeId}</div>}
                          {isUnverifiedRequest(req) && <div className="mt-0.5"><UnverifiedIdentityBadge /></div>}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      <span className={`inline-flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full border font-bold ${tc.bg} ${tc.text} ${tc.border}`}>
                        <span className="grid place-items-center w-4 h-4 rounded-full bg-white/70 text-[11px] leading-none">{tc.icon}</span>
                        {tc.label}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      <span className={`inline-flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full border font-bold ${sc.bg} ${sc.text} ${sc.border}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${sc.dot}`} />
                        {sc.label}
                      </span>
                    </td>
                    {/* Operator 2026-12-01: the remarks are on the list itself, not only
                        in the review panel. Long text is cut on screen; the full text is
                        the cell's title and is in the panel. */}
                    <td className="px-4 py-2.5 text-[13px] text-slate-600 max-w-[220px]">
                      <span className="block truncate" title={req.remarks || undefined}>{req.remarks || '-'}</span>
                    </td>
                    <td className="px-4 py-2.5 text-[13px] text-slate-600 max-w-[220px]">
                      <span className="block truncate" title={req.adminRemarks || undefined}>{req.adminRemarks || '-'}</span>
                    </td>
                    <td className="px-4 py-2.5 text-[13px] text-slate-700 whitespace-nowrap tabular-nums">{formatDateTime(req.requestedAt)}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap">{timeAgo(req.requestedAt)}</td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <span className="inline-flex items-center gap-2">
                        {isSuperAdmin && (
                          // stopPropagation: the row itself opens the review panel.
                          <SuperAdminEditButton onClick={(e) => { e.stopPropagation(); setEditReq(req); }} />
                        )}
                        <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-brand-600 opacity-60 group-hover:opacity-100 transition-opacity">
                          {isPending ? 'Review' : 'View'}
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                        </span>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination footer */}
      {!isLoading && requests.length > 0 && (
        <Pagination
          className="border-t border-slate-200 bg-slate-50/60 shrink-0"
          page={safePage}
          pageSize={pageSize}
          totalItems={requests.length}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      )}

      {/* Slide-over panel */}
      {selectedRequest && (
        <>
          <div className="fixed inset-0 bg-black/30 z-40 transition-opacity" onClick={() => setSelectedRequest(null)} />
          <div
            ref={panelRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={`${TYPE_CFG[selectedRequest.requestType]?.label ?? selectedRequest.requestType} request from ${selectedRequest.requesterName}`}
            className="fixed top-0 right-0 h-full w-[480px] bg-white shadow-2xl z-50 flex flex-col border-l border-slate-200 focus:outline-none"
          >
            {/* Panel header */}
            <div className="px-6 py-4 border-b border-slate-100">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2.5">
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center text-sm font-bold ${TYPE_CFG[selectedRequest.requestType]?.bg ?? 'bg-slate-50'} ${TYPE_CFG[selectedRequest.requestType]?.text ?? 'text-slate-600'}`}>
                    {TYPE_CFG[selectedRequest.requestType]?.icon ?? '?'}
                  </div>
                  <div>
                    <h3 className="text-[15px] font-bold text-slate-800">
                      {TYPE_CFG[selectedRequest.requestType]?.label ?? selectedRequest.requestType}
                    </h3>
                    <p className="text-[11px] text-slate-400">{timeAgo(selectedRequest.requestedAt)}</p>
                  </div>
                </div>
                <button onClick={() => setSelectedRequest(null)} aria-label="Close request details" className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-600 transition-colors">
                  <svg aria-hidden="true" className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              {/* Status badge */}
              <span className={`inline-flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full border font-bold ${STATUS_CFG[selectedRequest.status]?.bg ?? ''} ${STATUS_CFG[selectedRequest.status]?.text ?? ''} ${STATUS_CFG[selectedRequest.status]?.border ?? ''}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${STATUS_CFG[selectedRequest.status]?.dot ?? ''}`} />
                {STATUS_CFG[selectedRequest.status]?.label ?? selectedRequest.status}
              </span>
            </div>

            {/* Panel body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {/* Requester */}
              <div>
                <h4 className="text-xs font-bold text-slate-500 mb-2">Requester</h4>
                <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <div className="w-10 h-10 rounded-full bg-brand-100 flex items-center justify-center text-brand-700 font-semibold text-sm">
                    {(selectedRequest.requesterName ?? '?')[0].toUpperCase()}
                  </div>
                  <div>
                    <div className="text-[13px] font-semibold text-slate-800">{selectedRequest.requesterName}</div>
                    {selectedRequest.requesterEmployeeId && <div className="text-[11px] text-slate-400">{selectedRequest.requesterEmployeeId}</div>}
                    {selectedRequest.requesterEmail && <div className="text-[11px] text-slate-400">{selectedRequest.requesterEmail}</div>}
                  </div>
                </div>
                {isUnverifiedRequest(selectedRequest) && (
                  <div role="note" className="mt-2 p-3 rounded-xl bg-amber-50 border border-amber-200 text-[12px] text-amber-800">
                    <div className="font-bold">Identity not verified</div>
                    <p className="mt-0.5">
                      This request was sent from the sign-in page without signing in. Anyone could have typed this name and employee ID.
                      Confirm with the person before you approve it.
                    </p>
                  </div>
                )}
              </div>

              {/* Request data */}
              <div>
                <h4 className="text-xs font-bold text-slate-500 mb-2">Details</h4>
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-100">
                  {renderRequestDetails(selectedRequest)}
                </div>
              </div>

              {/* Timestamps */}
              <div>
                <h4 className="text-xs font-bold text-slate-500 mb-2">Timeline</h4>
                <div className="space-y-2">
                  <div className="flex items-center gap-3 text-[13px]">
                    <div className="w-2 h-2 rounded-full bg-blue-400" />
                    <span className="text-slate-500">Submitted</span>
                    <span className="text-slate-700 font-medium ml-auto tabular-nums">{formatDateTime(selectedRequest.requestedAt)}</span>
                  </div>
                  {selectedRequest.processedAt && (
                    <div className="flex items-center gap-3 text-[13px]">
                      <div className={`w-2 h-2 rounded-full ${selectedRequest.status === 'APPROVED' ? 'bg-emerald-400' : 'bg-red-400'}`} />
                      <span className="text-slate-500">{selectedRequest.status === 'APPROVED' ? 'Approved' : 'Rejected'}</span>
                      <span className="text-slate-700 font-medium ml-auto tabular-nums">{formatDateTime(selectedRequest.processedAt)}</span>
                    </div>
                  )}
                  {selectedRequest.processedBy && (
                    <div className="flex items-center gap-3 text-[13px]">
                      <div className="w-2 h-2 rounded-full bg-slate-300" />
                      <span className="text-slate-500">Processed by</span>
                      <span className="text-slate-700 font-medium ml-auto">{selectedRequest.processedBy}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Requester remarks */}
              {selectedRequest.remarks && (
                <div>
                  <h4 className="text-xs font-bold text-slate-500 mb-2">Requester's Reason</h4>
                  <p className="text-[13px] text-slate-600 p-3 rounded-xl bg-slate-50 border border-slate-100 italic">{selectedRequest.remarks}</p>
                </div>
              )}

              {/* Admin remarks (processed) */}
              {selectedRequest.adminRemarks && (
                <div>
                  <h4 className="text-xs font-bold text-slate-500 mb-2">Admin Notes</h4>
                  <p className="text-[13px] text-slate-600 p-3 rounded-xl bg-slate-50 border border-slate-100">{selectedRequest.adminRemarks}</p>
                </div>
              )}

              {/* Admin response textarea */}
              {(canApprove || canReject) && selectedRequest.status === 'PENDING' && (
                <RemarksField
                  value={adminRemarks}
                  onChange={setAdminRemarks}
                  label="Your Response"
                  kind="remark"
                  max={ADMIN_REMARKS_MAX}
                  rows={3}
                  placeholder="Enter notes about your decision (required)..."
                  testId="admin-request-response"
                  className="mt-0"
                />
              )}
            </div>

            {/* Footer actions */}
            {(canApprove || canReject) && selectedRequest.status === 'PENDING' && (
              <div className="px-6 py-4 border-t border-slate-100 bg-white flex items-center gap-3">
                {canReject && (
                  <button onClick={() => handleProcess('reject')} disabled={processing || !remarksOk}
                    className="flex-1 px-4 py-2.5 rounded-xl text-[13px] font-semibold text-white bg-red-600 hover:bg-red-700 transition-colors disabled:opacity-50 shadow-sm">
                    {processing ? 'Processing...' : 'Reject'}
                  </button>
                )}
                {/* 2026-12-02: a Forgot Password or status change for a LOCKED
                    account cannot be approved (409 ACCOUNT_LOCKED_USE_UNLOCK —
                    Unlock is the only way out of a lock); the list says so. */}
                {/* WAPT-07 (2026-12-16): a request about an account ranked at or above the signed-in user (another
                    Admin's, for an Admin) cannot be approved by them (403); the Super Admin decides it. */}
                {canApprove && selectedRequest.targetOutOfReach ? (
                  <span className="flex-1 self-center text-xs text-slate-500" data-testid="admin-request-out-of-reach">Managed by a higher role: the Super Admin approves this request</span>
                ) : canApprove && selectedRequest.targetLocked ? (
                  <span className="flex-1 self-center text-xs text-slate-500">Account locked: reject this request and use Unlock</span>
                ) : canApprove && (
                  <button onClick={() => handleProcess('approve')} disabled={processing || !remarksOk}
                    className="flex-1 px-4 py-2.5 rounded-xl text-[13px] font-semibold text-white bg-emerald-600 hover:bg-emerald-700 transition-colors disabled:opacity-50 shadow-sm">
                    {processing ? 'Processing...' : 'Approve'}
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      )}

      <ReauthDialog
        open={reauth.isOpen}
        password={reauth.password}
        error={reauth.error}
        isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword}
        onConfirm={reauth.confirm}
        onCancel={() => { reauth.cancel(); setProcessing(false); }}
        actionLabel={reauth.pendingActionLabel ?? 'Process Request'}
      />

      {editReq && (
        <SuperAdminRecordEditDialog
          open
          title={`Edit request - ${editReq.requesterName ?? ''}`}
          fields={adminRequestFields}
          initial={{
            requestType: editReq.requestType ?? '', status: editReq.status ?? '', requesterName: editReq.requesterName ?? '',
            requesterEmployeeId: editReq.requesterEmployeeId ?? '', requesterEmail: editReq.requesterEmail ?? '',
            requestedAt: editReq.requestedAt ?? '', processedAt: editReq.processedAt ?? '', processedBy: editReq.processedBy ?? '',
            remarks: editReq.remarks ?? '', adminRemarks: editReq.adminRemarks ?? '',
          }}
          onSave={saveAdminRequest}
          onSaved={() => { toast.success('Request updated', 'Recorded in the audit trail'); mutate('/api/admin-requests'); mutate('/api/admin-requests/pending-count'); }}
          onClose={() => setEditReq(null)}
        />
      )}

      {/* Approval result dialog — shows temporary password/username for admin to share */}
      {approvalResult && (
        <>
          <div className="fixed inset-0 bg-black/50 z-[55]" />
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
            <div
              ref={resultRef}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-label="Request processed"
              className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden focus:outline-none"
            >
              <div className="px-6 py-5 bg-gradient-to-br from-emerald-500 to-emerald-600 text-white">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-white/20 flex items-center justify-center">
                    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                    </svg>
                  </div>
                  <div>
                    <h3 className="text-lg font-bold">Request Approved</h3>
                    <p className="text-[12px] text-white/80">{approvalResult.message ?? 'Action completed successfully.'}</p>
                  </div>
                </div>
              </div>
              <div className="p-6 space-y-4">
                {approvalResult.temporaryPassword && (
                  <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-[12px] text-amber-800">
                    <strong>Share these credentials with the user.</strong> They won't be shown again. The user must change the password on first login.
                  </div>
                )}
                {approvalResult.username && (
                  <div>
                    <label className="text-xs font-bold text-slate-500">User ID</label>
                    <div className="mt-1 flex items-center gap-2">
                      <code className="flex-1 px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-[13px] text-slate-800 font-mono">{approvalResult.username}</code>
                      <button
                        onClick={() => copyToClipboard(approvalResult.username!, 'username')}
                        // Both copy buttons render the bare word "Copy" — without
                        // a label they are indistinguishable out of visual context.
                        aria-label="Copy User ID"
                        className="px-3 py-2.5 rounded-lg text-[12px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
                      >
                        {copied === 'username' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                )}
                {approvalResult.temporaryPassword && (
                  <div>
                    <label className="text-xs font-bold text-slate-500">Temporary Password</label>
                    <div className="mt-1 flex items-center gap-2">
                      <code className="flex-1 px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-[13px] text-slate-800 font-mono">{approvalResult.temporaryPassword}</code>
                      <button
                        onClick={() => copyToClipboard(approvalResult.temporaryPassword!, 'password')}
                        aria-label="Copy temporary password"
                        className="px-3 py-2.5 rounded-lg text-[12px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
                      >
                        {copied === 'password' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <div className="px-6 py-4 border-t border-slate-100 flex justify-end">
                <button
                  onClick={() => { setApprovalResult(null); resetCopied(); }}
                  className="px-5 py-2 rounded-lg text-[13px] font-semibold text-white bg-brand-600 hover:bg-brand-700 transition-colors"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
