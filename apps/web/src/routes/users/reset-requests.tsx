import { useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';
import { apiClient } from '@/lib/api-client';
import { useReauth } from '@/hooks/use-reauth';
import { ReauthDialog } from '@/components/reauth-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { type PasswordPolicyConfig } from '@digilog/shared';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { generatePassword, DEFAULT_PASSWORD_POLICY } from '../../lib/password-utils';
import { useCopiedFlag } from '@/hooks/use-copied-flag';
import { copyText, COPY_FAILED } from '@/lib/clipboard';
import { useToast } from '@/hooks/use-toast';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import { LoadError, loadFailure } from '@/components/ui/load-error';

interface ResetRequest {
  id: string;
  userId: string;
  userFullName?: string;
  userEmail?: string;
  userDepartment?: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  requestedAt: string;
  processedAt?: string;
  processedBy?: string;
  notes?: string;
  /** 2026-12-02: the account's password is the company directory's — approval is refused. */
  directoryManaged?: boolean;
  /** 2026-12-02: the account is LOCKED — approval is refused (Unlock is the only way out of a lock). */
  accountLocked?: boolean;
  /** WAPT-07 (2026-12-16): the account ranks at or above the signed-in user (another Admin's, for an Admin): the
   *  server refuses both decisions; the Super Admin decides it. */
  outOfReach?: boolean;
}

export function ResetRequestsPage() {
  const { formatDate, formatTime, formatDateTime } = useDatetimeFormat();
  const reauth = useReauth();
  const { data, error: loadError, mutate } = useSWR<{ data: ResetRequest[] }>('/api/users/reset-requests');
  // A failed read is an error with Retry, never "All caught up!" / "No history yet"
  // (2026-12-02, F-07; report B R15).
  const failed = loadFailure(loadError, data);
  const { data: policyData } = useSWR<PasswordPolicyConfig>('/api/config/password-policy/current', { revalidateOnMount: true, dedupingInterval: 5000 });
  const policy = { ...DEFAULT_PASSWORD_POLICY, ...policyData };

  const [selectedRequest, setSelectedRequest] = useState<ResetRequest | null>(null);
  const [actionDialog, setActionDialog] = useState<'approve' | 'reject' | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [notes, setNotes] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [copied, showCopied, resetCopied] = useCopiedFlag(false);
  const { toast } = useToast();
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  const pendingRequests = data?.data.filter(r => r.status === 'PENDING') ?? [];
  const processedRequests = data?.data.filter(r => r.status !== 'PENDING') ?? [];

  const openApproveDialog = (request: ResetRequest) => {
    setSelectedRequest(request);
    setActionDialog('approve');
    const pwd = generatePassword(policy);
    setNewPassword(pwd);
    setNotes('');
    setShowPassword(false);
    resetCopied();
    setError('');
  };

  const openRejectDialog = (request: ResetRequest) => {
    setSelectedRequest(request);
    setActionDialog('reject');
    setNotes('');
    setError('');
  };

  const closeDialog = () => {
    setSelectedRequest(null);
    setActionDialog(null);
    setNewPassword('');
    setNotes('');
    setError('');
  };

  const regeneratePassword = () => {
    const pwd = generatePassword(policy);
    setNewPassword(pwd);
    resetCopied();
  };

  const copyToClipboard = async () => {
    if (await copyText(newPassword)) showCopied(true);
    else toast.errorToast(COPY_FAILED.title, COPY_FAILED.message);
  };

  const handleProcess = async () => {
    if (!selectedRequest || !actionDialog) return;

    setError('');
    setIsProcessing(true);

    const body = {
      action: actionDialog,
      newPassword: actionDialog === 'approve' ? newPassword : undefined,
      // Approval/decision flows require remarks (CLAUDE.md), so both approve and
      // reject carry them; the buttons stay disabled until they are given and the
      // server refuses a decision without them (2026-10-22).
      notes: notes.trim(),
    };

    // No try/catch around this: reauth.execute never throws a request failure —
    // it hands it to onError (a catch here was unreachable; removed 2026-10-22).
    await reauth.execute(
      'PROCESS_RESET_REQUEST',
      async (password?: string) => {
        if (password) {
          await apiClient.postWithReauth(`/api/users/reset-requests/${selectedRequest.id}/process`, body, password);
        } else {
          await apiClient.post(`/api/users/reset-requests/${selectedRequest.id}/process`, body);
        }
      },
      {
        onSuccess: () => {
          setSuccessMessage(
            actionDialog === 'approve'
              ? `Password reset approved for ${selectedRequest.userId}. Make sure to share the temporary password securely.`
              : `Password reset request rejected for ${selectedRequest.userId}.`
          );
          closeDialog();
          mutate();
          setIsProcessing(false);
        },
        onError: (err: any) => {
          setError(err.message || 'Failed to process request');
          setIsProcessing(false);
        },
        // M64: cancelling the password prompt left this dialog wedged on
        // 'Processing…'. Unwind silently — the operator chose to back out.
        onCancel: () => setIsProcessing(false),
      },
    );
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'PENDING':
        return <Badge className="bg-gradient-to-r from-amber-400 to-orange-400 text-white border-0 shadow-sm">Pending</Badge>;
      case 'APPROVED':
        return <Badge className="bg-gradient-to-r from-emerald-400 to-emerald-400 text-white border-0 shadow-sm">Approved</Badge>;
      case 'REJECTED':
        return <Badge className="bg-gradient-to-r from-red-400 to-rose-400 text-white border-0 shadow-sm">Rejected</Badge>;
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  return (
    <div className="space-y-8 animate-fade-in">
      {/* Header */}
      <PageHeader
        title="Password Reset Requests"
        subtitle="Review and process password reset requests from users"
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />}
        actions={
          <Link to="/users">
            <Button variant="outline" className="gap-2">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
              </svg>
              Back to Users
            </Button>
          </Link>
        }
      />

      {/* Success Message */}
      {successMessage && (
        <div className="flex items-center gap-3 rounded-xl bg-emerald-50 border border-emerald-200 p-4">
          <div className="p-2 rounded-xl bg-emerald-100">
            <svg className="w-5 h-5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <p className="text-sm text-emerald-700 flex-1">{successMessage}</p>
          <button
            type="button"
            aria-label="Dismiss message"
            className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-100 transition-colors"
            onClick={() => setSuccessMessage('')}
          >
            <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {/* Pending Requests */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-100 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-amber-100">
              <svg className="w-5 h-5 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <div className="flex items-center gap-3">
              <h2 className="text-lg font-semibold text-slate-800">Pending Requests</h2>
              {pendingRequests.length > 0 && (
                <span className="px-2.5 py-1 text-xs font-bold rounded-full bg-amber-500 text-white">
                  {pendingRequests.length}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="p-6">
          {failed ? (
            <LoadError error={failed} onRetry={() => mutate()} what="the password reset requests" />
          ) : !data ? (
            <div className="text-center py-12 text-sm text-slate-400">Loading requests...</div>
          ) : pendingRequests.length === 0 ? (
            <div className="text-center py-12">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-slate-100 flex items-center justify-center mb-4">
                <svg className="w-8 h-8 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <p className="text-slate-600 font-medium">All caught up!</p>
              <p className="text-sm text-slate-400 mt-1">No pending password reset requests</p>
            </div>
          ) : (
            <div className="space-y-4">
              {pendingRequests.map((request) => (
                <div
                  key={request.id}
                  className="group flex items-center justify-between p-5 rounded-xl bg-slate-50 border border-slate-200 hover:border-amber-200 hover:shadow-sm transition-all duration-200"
                >
                  <div className="flex items-center gap-4">
                    <div className="w-14 h-14 rounded-xl bg-amber-500 flex items-center justify-center">
                      <svg className="w-7 h-7 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                      </svg>
                    </div>
                    <div>
                      <p className="font-semibold text-lg text-slate-800">{request.userFullName || request.userId}</p>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-500 mt-1">
                        <span className="flex items-center gap-1.5">
                          <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                          </svg>
                          <span className="font-mono text-xs bg-slate-100 px-2 py-0.5 rounded">{request.userId}</span>
                        </span>
                        {request.userEmail && (
                          <span className="flex items-center gap-1.5">
                            <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                            </svg>
                            {request.userEmail}
                          </span>
                        )}
                        {request.userDepartment && (
                          <span className="flex items-center gap-1.5">
                            <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                            </svg>
                            {request.userDepartment}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-400 mt-2 flex items-center gap-1.5">
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                        Requested {formatDateTime(request.requestedAt)}
                      </p>
                    </div>
                  </div>
                  {request.outOfReach ? (
                    <span className="self-center text-xs text-slate-500" data-testid={`reset-request-out-of-reach-${request.id}`}>
                      Managed by a higher role: the Super Admin decides this request
                    </span>
                  ) : (
                  <div className="flex items-center gap-3">
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-red-200 text-red-600 hover:bg-red-50 hover:border-red-300"
                      onClick={() => openRejectDialog(request)}
                    >
                      <svg className="w-4 h-4 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                      Reject
                    </Button>
                    {/* 2026-12-02: a company-directory (LDAP) account's password is the
                        directory's — the server refuses the approval (409); reject it.
                        A LOCKED account is refused first (409 ACCOUNT_LOCKED_USE_UNLOCK):
                        a reset would lift the lock, and Unlock is the only way out. */}
                    {request.accountLocked ? (
                      <span className="self-center text-xs text-slate-500">Account locked: reject this request and use Unlock</span>
                    ) : request.directoryManaged ? (
                      <span className="self-center text-xs text-slate-500">Password managed by the company directory: reject this request</span>
                    ) : (
                      <Button
                        size="sm"
                        className="bg-emerald-700 hover:bg-emerald-800"
                        onClick={() => openApproveDialog(request)}
                      >
                        <svg className="w-4 h-4 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                        </svg>
                        Approve & Reset
                      </Button>
                    )}
                  </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Processed Requests History */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-100 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-slate-100">
              <svg className="w-5 h-5 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <h2 className="text-lg font-semibold text-slate-800">Request History</h2>
          </div>
        </div>
        <div className="p-6">
          {failed ? (
            <LoadError compact error={failed} onRetry={() => mutate()} what="the request history" />
          ) : !data ? (
            <div className="text-center py-12 text-sm text-slate-400">Loading history...</div>
          ) : processedRequests.length === 0 ? (
            <div className="text-center py-12">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-slate-100 flex items-center justify-center mb-4">
                <svg className="w-8 h-8 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                </svg>
              </div>
              <p className="text-slate-600 font-medium">No history yet</p>
              <p className="text-sm text-slate-400 mt-1">Processed requests will appear here</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-sm">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">User</th>
                    <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">Status</th>
                    <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">Requested</th>
                    <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">Processed</th>
                    <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">Processed By</th>
                  </tr>
                </thead>
                <tbody>
                  {processedRequests.map((request) => (
                    <tr key={request.id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-4 py-2.5 text-slate-700">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-slate-100 to-slate-200 flex items-center justify-center text-sm font-semibold text-slate-600">
                            {(request.userFullName || request.userId).split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)}
                          </div>
                          <div>
                            <p className="font-medium text-slate-800">{request.userFullName || request.userId}</p>
                            {request.userFullName && <p className="text-xs text-slate-400 font-mono">{request.userId}</p>}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{getStatusBadge(request.status)}</td>
                      <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                        {formatDate(request.requestedAt)}
                        <span className="block text-xs text-slate-400">{formatTime(request.requestedAt)}</span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                        {request.processedAt ? (
                          <>
                            {formatDate(request.processedAt)}
                            <span className="block text-xs text-slate-400">{formatTime(request.processedAt)}</span>
                          </>
                        ) : '-'}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {request.processedBy ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 text-sm text-slate-600">
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                            </svg>
                            {request.processedBy}
                          </span>
                        ) : '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Approve Dialog */}
      <Dialog open={actionDialog === 'approve'} onClose={closeDialog}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-emerald-100">
              <svg className="w-5 h-5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            Approve Password Reset
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-5">
          <div className="flex items-center gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-slate-200 to-slate-300 flex items-center justify-center text-lg font-semibold text-slate-600">
              {(selectedRequest?.userFullName || selectedRequest?.userId || '').split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)}
            </div>
            <div>
              <p className="font-semibold text-slate-800">{selectedRequest?.userFullName || selectedRequest?.userId}</p>
              {selectedRequest?.userFullName && <p className="text-sm text-slate-500 font-mono">{selectedRequest.userId}</p>}
            </div>
          </div>

          {error && (
            <div className="flex items-center gap-3 rounded-xl bg-red-50 border border-red-200 p-4">
              <svg className="w-5 h-5 text-red-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              <p className="text-sm text-red-700">{error}</p>
            </div>
          )}

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label htmlFor="reset-temp-password" className="text-sm font-semibold text-slate-700">Temporary Password</label>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" onClick={regeneratePassword} className="gap-1.5">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                  Regenerate
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={copyToClipboard} className="gap-1.5">
                  {copied ? (
                    <>
                      <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                      </svg>
                      <span className="text-emerald-600">Copied!</span>
                    </>
                  ) : (
                    <>
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                      </svg>
                      Copy
                    </>
                  )}
                </Button>
              </div>
            </div>
            <div className="relative">
              <Input
                id="reset-temp-password"
                value={newPassword}
                readOnly
                type={showPassword ? 'text' : 'password'}
                className="font-mono text-base bg-slate-50 pr-16 h-12 border-slate-200"
              />
              <button
                type="button"
                className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-medium text-slate-500 hover:text-slate-700 transition-colors"
                onClick={() => setShowPassword(!showPassword)}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          <div className="rounded-xl bg-amber-50 border border-amber-200 p-4">
            <div className="flex gap-3">
              <div className="p-2 rounded-lg bg-amber-100 h-fit">
                <svg className="w-4 h-4 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
              </div>
              <div>
                <p className="font-semibold text-amber-800 text-sm">Important</p>
                <p className="text-amber-700 text-sm mt-1">
                  Copy the temporary password before approving. Share it securely with the user. The user must change this password on first login.
                </p>
              </div>
            </div>
          </div>

          {/* THE remarks rule (operator 2026-12-01): a decision remark is at least
              3 characters after trimming, the same rule the API applies. */}
          <RemarksField
            value={notes}
            onChange={setNotes}
            label="Remarks"
            kind="remark"
            singleLine
            placeholder="e.g., Identity verified by phone"
            testId="reset-approve-remarks"
            className="mt-0"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={closeDialog}>Cancel</Button>
          <Button
            className="bg-emerald-700 hover:bg-emerald-800"
            onClick={handleProcess}
            disabled={isProcessing || !newPassword || !isRemarkValid(notes, 'remark')}
          >
            {isProcessing ? (
              <>
                <svg className="w-4 h-4 mr-2 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
                </svg>
                Processing...
              </>
            ) : (
              <>
                <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
                Approve & Reset Password
              </>
            )}
          </Button>
        </DialogFooter>
      </Dialog>

      {/* Reject Dialog */}
      <Dialog open={actionDialog === 'reject'} onClose={closeDialog}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-red-100">
              <svg className="w-5 h-5 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </div>
            Reject Password Reset Request
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-5">
          <div className="flex items-center gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-slate-200 to-slate-300 flex items-center justify-center text-lg font-semibold text-slate-600">
              {(selectedRequest?.userFullName || selectedRequest?.userId || '').split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)}
            </div>
            <div>
              <p className="font-semibold text-slate-800">{selectedRequest?.userFullName || selectedRequest?.userId}</p>
              {selectedRequest?.userFullName && <p className="text-sm text-slate-500 font-mono">{selectedRequest.userId}</p>}
            </div>
          </div>

          {error && (
            <div className="flex items-center gap-3 rounded-xl bg-red-50 border border-red-200 p-4">
              <svg className="w-5 h-5 text-red-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              <p className="text-sm text-red-700">{error}</p>
            </div>
          )}

          <RemarksField
            value={notes}
            onChange={setNotes}
            label="Reason for rejection"
            kind="remark"
            singleLine
            placeholder="e.g., User should contact IT directly"
            testId="reset-reject-reason"
            className="mt-0"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={closeDialog}>Cancel</Button>
          <Button
            variant="destructive"
            onClick={handleProcess}
            disabled={isProcessing || !isRemarkValid(notes, 'remark')}
          >
            {isProcessing ? (
              <>
                <svg className="w-4 h-4 mr-2 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
                </svg>
                Processing...
              </>
            ) : (
              <>
                <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
                Reject Request
              </>
            )}
          </Button>
        </DialogFooter>
      </Dialog>

      {/* Reauth Dialog */}
      <ReauthDialog
        open={reauth.isOpen}
        password={reauth.password}
        error={reauth.error}
        isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword}
        onConfirm={reauth.confirm}
        onCancel={reauth.cancel}
        actionLabel={reauth.pendingActionLabel ?? 'Process Reset Request'}
      />
    </div>
  );
}
