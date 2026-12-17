import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';
import { useAuth } from '@/hooks/use-auth';
import { useAccountReach } from '@/hooks/use-account-reach';
import { useCan } from '@/hooks/use-can';
import { useReauth } from '@/hooks/use-reauth';
import { useToast } from '@/hooks/use-toast';
import { useFieldLabels } from '@/hooks/use-field-labels';
import { useRoleColors } from '@/hooks/use-role-colors';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { apiClient } from '@/lib/api-client';
import { ReauthDialog } from '@/components/reauth-dialog';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { usePaginationConfig, usePageSize } from '@/hooks/use-pagination-config';
import type { PasswordPolicyConfig } from '@digilog/shared';
import { generatePassword, DEFAULT_PASSWORD_POLICY } from '../../lib/password-utils';
import { useCopiedFlag } from '@/hooks/use-copied-flag';
import { copyText, COPY_FAILED } from '@/lib/clipboard';

import { UserStatsBar } from './components/user-stats-bar';
import { UserFilters } from './components/user-filters';
import { UserTable } from './components/user-table';
import { UserActionDialog } from './components/user-action-dialog';
import { UserBulkDeleteDialog } from './components/user-bulk-delete-dialog';
import { UserUnlockDialog } from './components/user-unlock-dialog';
import { Pagination } from '@/components/ui/pagination';
import { LoadError, loadFailure } from '@/components/ui/load-error';

type PendingCount = { count: number };

export function UserListPage() {
  const apiBase = `/api`;
  const { user: currentUser } = useAuth();
  const reauth = useReauth();
  const { toast } = useToast();
  const { userLabels } = useFieldLabels();
  const { formatDate, formatTime } = useDatetimeFormat();
  const paginationOptions = usePaginationConfig();
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = usePageSize();
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [actionDialog, setActionDialog] = useState<{ type: string; userId: string; username: string; fullName?: string } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleteDialog, setBulkDeleteDialog] = useState(false);
  const [unlockDialog, setUnlockDialog] = useState<{ userId: string; username: string; directoryManaged: boolean } | null>(null);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [showUnlockPassword, setShowUnlockPassword] = useState(false);
  const [unlockCopied, showUnlockCopied, resetUnlockCopied] = useCopiedFlag(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Debounce search input (300ms)
  useEffect(() => {
    debounceRef.current = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(debounceRef.current);
  }, [search]);

  // Fetch all active roles with dynamic colors
  const { roleColors, rolesData } = useRoleColors();
  // WAPT-07 (2026-12-16): accounts the signed-in user may manage (Super Admin: all; others: a lower rank only).
  const reaches = useAccountReach();

  // Get available roles for filter, excluding SUPER_ADMIN for Admin users
  const availableRoles = useMemo(() => {
    if (!rolesData) return [];
    const hiddenRoles: string[] = [];
    if (currentUser?.role !== 'SUPER_ADMIN') hiddenRoles.push('SUPER_ADMIN');
    return rolesData.filter(r => !hiddenRoles.includes(r.name));
  }, [rolesData, currentUser?.role]);

  // Build query params - filter by role and status on the server
  const params = new URLSearchParams({ page: String(page), limit: String(perPage) });
  if (debouncedSearch) params.set('search', debouncedSearch);
  if (roleFilter) params.set('role', roleFilter);
  if (statusFilter) params.set('status', statusFilter);

  const { data: rawData, error: usersError, isLoading: usersLoading, mutate } = useSWR(`${apiBase}/users?${params}`);
  // A failed read is an error with Retry, never "No users found"; a loading one
  // says so (2026-12-02, F-07; report B R15).
  const usersFailed = loadFailure(usersError, rawData);
  const { data: pendingData } = useSWR<PendingCount>('/api/users/reset-requests/pending');
  const { data: userStatsData, mutate: mutateStats } = useSWR<{ total: number; enabled: number; disabled: number; locked: number; expired: number }>('/api/users/stats');
  const { data: policyData } = useSWR<PasswordPolicyConfig>('/api/config/password-policy/current', { revalidateOnMount: true, dedupingInterval: 5000 });
  const policy = { ...DEFAULT_PASSWORD_POLICY, ...policyData };

  // Server already filters out higher-privilege roles (SUPER_ADMIN/ADMIN) per caller's role
  const isTopAdmin = currentUser?.role === 'SUPER_ADMIN' || currentUser?.role === 'ADMIN';
  const data = rawData ?? null;

  // `reason` is captured here, BEFORE reauth.execute: DELETE_USER is always-on
  // (OD-01), so its callback can run twice and must not read dialog state.
  const handleAction = async (reason: string) => {
    if (!actionDialog) return;
    const actionMap: Record<string, string> = {
      delete: 'DELETE_USER',
      enable: 'ENABLE_USER',
      disable: 'DISABLE_USER',
      // 2026-12-02: an administrator's Lock (POST /api/users/:id/lock).
      lock: 'LOCK_USER',
    };
    const reauthAction = actionMap[actionDialog.type] || actionDialog.type;
    const { userId, type, username } = actionDialog;
    setActionDialog(null);

    const actionLabels: Record<string, string> = {
      delete: 'deleted',
      enable: 'enabled',
      disable: 'disabled',
      lock: 'locked',
    };

    await reauth.execute(reauthAction, async (password?) => {
      if (type === 'delete') {
        if (password) await apiClient.deleteWithReauth(`${apiBase}/users/${userId}`, password, { reason });
        else await apiClient.delete(`${apiBase}/users/${userId}`, { reason });
      } else {
        if (password) await apiClient.postWithReauth(`${apiBase}/users/${userId}/${type}`, { reason }, password);
        else await apiClient.post(`${apiBase}/users/${userId}/${type}`, { reason });
      }
      mutate();
      mutateStats();
      if (type === 'delete') {
        setSelectedIds(prev => {
          const next = new Set(prev);
          next.delete(userId);
          return next;
        });
      }
      toast.success('User updated', `User "${username}" has been ${actionLabels[type] || type} successfully.`);
    }, {
      onError: (err: any) => {
        toast.error('Action failed', err?.message || `Failed to ${type} user "${username}".`);
      },
      // A dismissed password prompt is not an error (U-1, 2026-10-22). Without
      // onCancel, useReauth routes the cancel into onError above.
      onCancel: () => {},
    });
  };

  // Phase 5C: button gating resolves from the PERMISSION_TREE via useCan(<node>). Each
  // node's `gate` is the REAL backend permission, so FE visibility now matches backend
  // enforcement (no drift). Behavior vs the prior checks:
  //  - users.delete   → gate [] (SUPER_ADMIN-only, Phase 3 M3) — same as the old isSuperAdmin gate
  //  - users.edit / enable_disable / unlock → gate [USER_UPDATE]/[USER_ENABLE_DISABLE]/[USER_UNLOCK]
  //    — same as the old isSuperAdmin||perms.includes() checks
  //  - users.create   → gate [USER_CREATE] — NEW: the Create button was previously ungated
  //    (analysis §3.1 gap); it now correctly hides from users without USER_CREATE.
  const can = useCan();
  const canDeleteUsers = can('users.delete');
  const canEditUsers = can('users.edit');
  const canDisableUsers = can('users.enable_disable');
  const canUnlockUsers = can('users.unlock');
  const canCreateUsers = can('users.create');

  // Get filtered user list for display
  const displayedUsers = data?.data ?? [];

  // Bulk selection helpers
  const selectableUsers = displayedUsers.filter((u: any) =>
    u.id !== currentUser?.id && u.role !== 'SUPER_ADMIN'
  );
  const allSelected = selectableUsers.length > 0 && selectableUsers.every((u: any) => selectedIds.has(u.id));
  const someSelected = selectableUsers.some((u: any) => selectedIds.has(u.id));

  const toggleSelectAll = useCallback(() => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(selectableUsers.map((u: any) => u.id)));
    }
  }, [allSelected, selectableUsers]);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleBulkDelete = async (reason: string) => {
    const ids = Array.from(selectedIds);
    setBulkDeleteDialog(false);

    await reauth.execute('BULK_DELETE_USERS', async (password?) => {
      if (password) await apiClient.postWithReauth(`${apiBase}/users/bulk-delete`, { userIds: ids, reason }, password);
      else await apiClient.post(`${apiBase}/users/bulk-delete`, { userIds: ids, reason });
      setSelectedIds(new Set());
      mutate();
      mutateStats();
      toast.success('Users deleted', `${ids.length} user(s) deleted successfully.`);
    }, {
      onError: (err: any) => {
        toast.error('Bulk delete failed', err?.message || 'Failed to delete selected users.');
      },
      onCancel: () => {},
    });
  };

  // Clear selection on page/filter change
  useEffect(() => {
    setSelectedIds(new Set());
  }, [page, search, roleFilter, statusFilter]);

  const handleUnlockOpen = useCallback((userId: string, username: string, directoryManaged: boolean) => {
    // 2026-12-02: a company-directory account is unlocked WITHOUT a temporary
    // password (its password is the directory's) — none is generated or shown.
    const pwd = directoryManaged ? '' : generatePassword(policy);
    setUnlockPassword(pwd);
    setShowUnlockPassword(false);
    resetUnlockCopied();
    setUnlockDialog({ userId, username, directoryManaged });
  }, [policy, resetUnlockCopied]);

  const handleUnlockConfirm = useCallback(async (reason: string) => {
    if (!unlockDialog) return;
    const { userId, username, directoryManaged } = unlockDialog;
    const pwd = unlockPassword;
    // A directory account's unlock sends no password; the server clears the lock only.
    const body = directoryManaged ? { reason } : { newPassword: pwd, reason };
    setUnlockDialog(null);

    // This call site used to pass no options, unlike the other two reauth.execute
    // sites in this file. use-reauth swallows non-reauth errors when onError is
    // absent, so a failed unlock (403, network drop, reauth cancel) looked
    // exactly like success — the admin would hand out a temp password for an
    // account that was still locked.
    await reauth.execute('UNLOCK_USER', async (password?) => {
      if (password) await apiClient.postWithReauth(`/api/users/${userId}/unlock`, body, password);
      else await apiClient.post(`/api/users/${userId}/unlock`, body);
      setUnlockPassword('');
      mutate();
      mutateStats();
      toast.success('Account unlocked', directoryManaged
        ? `User "${username}" signs in with their company directory password.`
        : `User "${username}" can now sign in with the temporary password.`);
    }, {
      onError: (err: any) => {
        toast.error('Unlock failed', err?.message || `Failed to unlock user "${username}".`);
      },
      onCancel: () => {},
    });
  }, [unlockDialog, unlockPassword, reauth, mutate, mutateStats, toast]);

  const handleUnlockCopy = useCallback(async () => {
    if (await copyText(unlockPassword)) showUnlockCopied(true);
    else toast.errorToast(COPY_FAILED.title, COPY_FAILED.message);
  }, [unlockPassword, showUnlockCopied, toast]);

  const handleUnlockRegenerate = useCallback(() => {
    setUnlockPassword(generatePassword(policy));
    resetUnlockCopied();
  }, [policy, resetUnlockCopied]);

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <PageHeader
        title="User Management"
        subtitle="Manage system users and their access permissions"
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />}
        actions={
          <>
          {can('users.reset_password') && (
          <Link to="/users/reset-requests">
            <Button variant="outline" className="gap-2 relative border-amber-200 text-amber-700 hover:bg-amber-50">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
              </svg>
              Password Reset Requests
              {pendingData && pendingData.count > 0 && (
                <span className="absolute -top-2 -right-2 w-6 h-6 flex items-center justify-center text-xs font-bold bg-red-600 text-white rounded-full shadow-xs">
                  {pendingData.count}
                </span>
              )}
            </Button>
          </Link>
          )}
          {canCreateUsers && (
          <Link to="/users/create">
            <Button className="gap-2">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
              </svg>
              Create User
            </Button>
          </Link>
          )}
          </>
        }
      />

      {/* Filters */}
      <UserFilters
        search={search}
        setSearch={setSearch}
        roleFilter={roleFilter}
        setRoleFilter={setRoleFilter}
        statusFilter={statusFilter}
        setStatusFilter={setStatusFilter}
        setPage={setPage}
        availableRoles={availableRoles}
        rolesData={rolesData}
      />

      {/* Stats Summary */}
      {userStatsData && (
        <UserStatsBar stats={userStatsData} />
      )}

      {/* Bulk Selection Toolbar */}
      {canDeleteUsers && selectedIds.size > 0 && (
        <div className="bg-red-50 rounded-xl border border-red-200 p-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-red-100">
              <svg className="w-5 h-5 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <span className="text-sm font-semibold text-red-800">
              {selectedIds.size} user{selectedIds.size !== 1 ? 's' : ''} selected
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSelectedIds(new Set())}
              className="border-red-200 text-red-600 hover:bg-red-50"
            >
              Clear Selection
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => setBulkDeleteDialog(true)}
              className="gap-2"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
              Delete Selected
            </Button>
          </div>
        </div>
      )}

      {/* Table */}
      {usersFailed ? (
        <div className="bg-white border border-slate-200 rounded-xl">
          <LoadError error={usersFailed} onRetry={() => mutate()} what="the users" />
        </div>
      ) : usersLoading && !rawData ? (
        <div className="bg-white border border-slate-200 rounded-xl p-16 text-center text-sm text-slate-400">Loading users...</div>
      ) : (
      <UserTable
        canDeleteUsers={canDeleteUsers}
        canEditUsers={canEditUsers}
        canDisableUsers={canDisableUsers}
        canUnlockUsers={canUnlockUsers}
        displayedUsers={displayedUsers}
        selectedIds={selectedIds}
        toggleSelect={toggleSelect}
        toggleSelectAll={toggleSelectAll}
        allSelected={allSelected}
        someSelected={someSelected}
        currentUser={currentUser}
        roleColors={roleColors}
        rolesData={rolesData}
        formatDate={formatDate}
        formatTime={formatTime}
        userLabels={userLabels}
        onAction={setActionDialog}
        onUnlock={handleUnlockOpen}
        generatePassword={generatePassword}
        policy={policy}
        reaches={reaches}
      />
      )}

      {/* Pagination — always rendered so the rows-per-page selector is available */}
      {data && data.total > 0 && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs">
          <Pagination
            page={page}
            pageSize={perPage}
            totalItems={data.total}
            onPageChange={setPage}
            onPageSizeChange={setPerPage}
            pageSizeOptions={paginationOptions}
          />
        </div>
      )}

      {/* Confirmation Dialog */}
      <UserActionDialog
        actionDialog={actionDialog}
        onClose={() => setActionDialog(null)}
        onConfirm={handleAction}
      />

      {/* Bulk Delete Confirmation Dialog */}
      <UserBulkDeleteDialog
        open={bulkDeleteDialog}
        selectedIds={selectedIds}
        displayedUsers={displayedUsers}
        onClose={() => setBulkDeleteDialog(false)}
        onConfirm={handleBulkDelete}
      />

      {/* Unlock Account Dialog with Temporary Password */}
      <UserUnlockDialog
        unlockDialog={unlockDialog}
        unlockPassword={unlockPassword}
        showUnlockPassword={showUnlockPassword}
        unlockCopied={unlockCopied}
        onClose={() => setUnlockDialog(null)}
        onToggleShowPassword={() => setShowUnlockPassword(!showUnlockPassword)}
        onCopy={handleUnlockCopy}
        onRegenerate={handleUnlockRegenerate}
        onConfirm={handleUnlockConfirm}
        policy={policy}
      />

      {/* Reauth Dialog */}
      <ReauthDialog
        open={reauth.isOpen}
        password={reauth.password}
        error={reauth.error}
        isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword}
        onConfirm={reauth.confirm}
        onCancel={reauth.cancel}
        actionLabel={reauth.pendingActionLabel ?? 'User Action'}
      />
    </div>
  );
}
