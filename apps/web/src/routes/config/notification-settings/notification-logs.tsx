import { useReauth, isReauthCancelled } from '@/hooks/use-reauth';
import { useToast } from '@/hooks/use-toast';
import { ReauthPrompt } from '@/components/reauth-prompt';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';
import { apiClient } from '@/lib/api-client';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { PageHeader } from '@/components/ui/page-header';
import { Pagination } from '@/components/ui/pagination';
import { useDatetimeFormat } from '../../../hooks/use-datetime-format';
import { usePaginationConfig } from '../../../hooks/use-pagination-config';
import { LoadError, loadFailure } from '@/components/ui/load-error';

interface LogEntry {
  id: string;
  channel: string;
  recipient: string;
  subject: string | null;
  message: string;
  status: string;
  retryCount: number;
  errorMessage: string | null;
  triggeredBy: string | null;
  createdAt: string;
  sentAt: string | null;
}

const STATUS_COLORS: Record<string, string> = {
  SENT: 'bg-green-100 text-green-700',
  DELIVERED: 'bg-green-100 text-green-700',
  PENDING: 'bg-yellow-100 text-yellow-700',
  RETRYING: 'bg-orange-100 text-orange-700',
  FAILED: 'bg-red-100 text-red-700',
};

const CHANNEL_COLORS: Record<string, string> = {
  EMAIL: 'bg-blue-100 text-blue-700',
  SMS: 'bg-purple-100 text-purple-700',
};

export function NotificationLogsPage() {
  const { formatDateTime } = useDatetimeFormat();
  const paginationOptions = usePaginationConfig();
  const [page, setPage] = useState(1);
  const { toast } = useToast();
  const reauth = useReauth();
  // Derived, not seeded: useState(paginationOptions[0]) captured the pre-load
  // fallback (10) on a cold load and never took the configured size (D6). A
  // size the operator picks is kept in perPageChoice.
  const [perPageChoice, setPerPage] = useState<number | null>(null);
  const perPage = perPageChoice ?? paginationOptions[0] ?? 10;
  const [channel, setChannel] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const queryParams = new URLSearchParams({ page: String(page), limit: String(perPage) });
  if (channel) queryParams.set('channel', channel);
  if (status) queryParams.set('status', status);
  if (search) queryParams.set('search', search);

  const { data, error: logsError, mutate } = useSWR(`/api/notification-settings/logs?${queryParams}`);
  // A failed read is an error with Retry, never "No notification logs found" (2026-12-02, F-07).
  const logsFailed = loadFailure(logsError, data);
  const { data: stats } = useSWR('/api/notification-settings/logs/stats');

  const logs: LogEntry[] = data?.data ?? [];
  const total = data?.total ?? 0;

  const handleDelete = async (id: string) => {
    try {
      // DELETE_NOTIFICATION_LOG is a configurable re-auth row (2026-09-24).
      await reauth.executeWithResult('DELETE_NOTIFICATION_LOG', (pw) => pw
        ? apiClient.deleteWithReauth(`/api/notification-settings/logs/${id}`, pw)
        : apiClient.delete(`/api/notification-settings/logs/${id}`));
      mutate();
    } catch (e: any) {
      // Audit 2026-09-24 (web F5): only a cancel is silent; a 403/404/500 is reported.
      if (!isReauthCancelled(e)) toast.error('Delete Failed', e?.message ?? 'The delivery log entry could not be deleted.');
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <ReauthPrompt reauth={reauth} />
      {/* Header */}
      <PageHeader
        title="Notification Logs"
        subtitle="View email and SMS delivery history"
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />}
        back={
          <Link to="/config" aria-label="Back to configuration" className="p-2 rounded-xl hover:bg-slate-100 transition-colors">
            <svg className="w-5 h-5 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </Link>
        }
      />

      {/* Stats */}
      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4 text-center">
            <div className="text-2xl font-bold text-slate-800">{stats.total}</div>
            <div className="text-xs text-slate-500">Total</div>
          </div>
          <div className="bg-white rounded-xl border border-green-200 p-4 text-center">
            <div className="text-2xl font-bold text-green-600">{stats.email?.sent ?? 0}</div>
            <div className="text-xs text-slate-500">Emails Sent</div>
          </div>
          <div className="bg-white rounded-xl border border-red-200 p-4 text-center">
            <div className="text-2xl font-bold text-red-600">{stats.email?.failed ?? 0}</div>
            <div className="text-xs text-slate-500">Emails Failed</div>
          </div>
          <div className="bg-white rounded-xl border border-green-200 p-4 text-center">
            <div className="text-2xl font-bold text-green-600">{stats.sms?.sent ?? 0}</div>
            <div className="text-xs text-slate-500">SMS Sent</div>
          </div>
          <div className="bg-white rounded-xl border border-red-200 p-4 text-center">
            <div className="text-2xl font-bold text-red-600">{stats.sms?.failed ?? 0}</div>
            <div className="text-xs text-slate-500">SMS Failed</div>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
        <div className="flex flex-wrap gap-3 items-end">
          <div className="flex-1 min-w-[200px]">
            <label className="block text-xs font-medium text-slate-600 mb-1">Search</label>
            <Input
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              placeholder="Search by recipient or subject..."
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Channel</label>
            <Select
              value={channel}
              onChange={(e) => { setChannel(e.target.value); setPage(1); }}
              className="w-auto"
            >
              <option value="">All</option>
              <option value="EMAIL">Email</option>
              <option value="SMS">SMS</option>
            </Select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Status</label>
            <Select
              value={status}
              onChange={(e) => { setStatus(e.target.value); setPage(1); }}
              className="w-auto"
            >
              <option value="">All</option>
              <option value="SENT">Sent</option>
              <option value="FAILED">Failed</option>
              <option value="PENDING">Pending</option>
              <option value="RETRYING">Retrying</option>
            </Select>
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">Channel</th>
                <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">Recipient</th>
                <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">Subject</th>
                <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">Status</th>
                <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">Triggered By</th>
                <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">Time</th>
                <th className="h-10 px-4 text-right text-xs font-semibold text-slate-600 whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody>
              {logsFailed ? (
                <tr><td colSpan={7}><LoadError compact error={logsFailed} onRetry={() => mutate()} what="the notification logs" /></td></tr>
              ) : !data ? (
                <tr><td colSpan={7} className="text-center py-12 text-slate-400">Loading notification logs...</td></tr>
              ) : logs.length === 0 && (
                <tr><td colSpan={7} className="text-center py-12 text-slate-400">No notification logs found</td></tr>
              )}
              {logs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50 cursor-pointer" onClick={() => setExpandedId(expandedId === log.id ? null : log.id)}>
                  <td className="px-4 py-2.5">
                    <span className={`px-2 py-1 rounded-full text-xs font-medium ${CHANNEL_COLORS[log.channel] ?? 'bg-slate-100 text-slate-600'}`}>{log.channel}</span>
                  </td>
                  <td className="px-4 py-2.5 text-slate-700 max-w-[200px] truncate">{log.recipient}</td>
                  <td className="px-4 py-2.5 text-slate-600 max-w-[200px] truncate">{log.subject ?? '-'}</td>
                  <td className="px-4 py-2.5">
                    <span className={`px-2 py-1 rounded-full text-xs font-medium ${STATUS_COLORS[log.status] ?? 'bg-slate-100'}`}>{log.status}</span>
                    {log.retryCount > 0 && <span className="ml-1 text-xs text-slate-400">(retry {log.retryCount})</span>}
                  </td>
                  <td className="px-4 py-2.5 text-slate-500 text-xs">{log.triggeredBy ?? '-'}</td>
                  <td className="px-4 py-2.5 text-slate-500 text-xs">{formatDateTime(log.createdAt)}</td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    <button
                      onClick={(e) => { e.stopPropagation(); handleDelete(log.id); }}
                      className="text-red-500 hover:text-red-700 text-xs"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
              {logs.map((log) => expandedId === log.id && (
                <tr key={`${log.id}-detail`} className="bg-slate-50">
                  <td colSpan={7} className="px-6 py-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                      <div>
                        <strong className="text-slate-600">Message:</strong>
                        <div className="mt-1 p-3 bg-white rounded-lg border text-slate-700 max-h-40 overflow-y-auto text-xs" style={{ whiteSpace: 'pre-wrap' }}>{log.message || ''}</div>
                      </div>
                      {log.errorMessage && (
                        <div>
                          <strong className="text-red-600">Error:</strong>
                          <div className="mt-1 p-3 bg-red-50 rounded-lg border border-red-200 text-red-700 text-xs">{log.errorMessage}</div>
                        </div>
                      )}
                      {log.sentAt && (
                        <div><strong className="text-slate-600">Sent At:</strong> <span className="text-slate-700">{formatDateTime(log.sentAt)}</span></div>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {total > 0 && (
          <Pagination
            page={page}
            pageSize={perPage}
            totalItems={total}
            onPageChange={setPage}
            onPageSizeChange={setPerPage}
            pageSizeOptions={paginationOptions}
            className="border-t border-slate-200"
          />
        )}
      </div>
    </div>
  );
}
