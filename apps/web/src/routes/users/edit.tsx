import { useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { updateUserSchema, isDepartmentValid, DEPARTMENT_MAX, type UpdateUserInput, type PasswordPolicyConfig, type RoleData } from '@digilog/shared';
import { useAuth } from '@/hooks/use-auth';
import { useAccountReach } from '@/hooks/use-account-reach';
import { useReauth } from '@/hooks/use-reauth';
import { useToast } from '@/hooks/use-toast';
import { useFieldLabels } from '@/hooks/use-field-labels';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { apiClient } from '@/lib/api-client';
import { ReauthDialog } from '@/components/reauth-dialog';
import useSWR from 'swr';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useCopiedFlag } from '@/hooks/use-copied-flag';
import { copyText, COPY_FAILED } from '@/lib/clipboard';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { generatePassword, DEFAULT_PASSWORD_POLICY } from '../../lib/password-utils';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';

const statusConfig: Record<string, { color: string; bg: string; icon: string }> = {
  ENABLED: { color: 'text-emerald-700', bg: 'bg-gradient-to-r from-emerald-400 to-emerald-400', icon: 'M5 13l4 4L19 7' },
  DISABLED: { color: 'text-red-700', bg: 'bg-gradient-to-r from-red-400 to-rose-400', icon: 'M6 18L18 6M6 6l12 12' },
  LOCKED: { color: 'text-amber-700', bg: 'bg-gradient-to-r from-amber-400 to-orange-400', icon: 'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z' },
  EXPIRED: { color: 'text-slate-700', bg: 'bg-gradient-to-r from-slate-400 to-gray-400', icon: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z' },
};

export function EditUserPage() {
  const { id } = useParams();
  const { user: currentUser } = useAuth();
  const { toast } = useToast();
  const { userLabels } = useFieldLabels();
  const { formatDate, formatTime } = useDatetimeFormat();
  const navigate = useNavigate();
  // 2026-05-26 permission-leak fix (audit task #12): the route is gated
  // by USER_READ (read-only access), but this page exposed:
  //   - "Save Changes" (PUT /api/users/:id, gated USER_UPDATE on BE)
  //   - "Generate Temporary Password" (POST /api/users/:id/reset-password,
  //     gated USER_RESET_PASSWORD on BE)
  // Backend RBAC stopped the actual writes, but the operator saw a
  // fully editable form and a working reset-password dialog before
  // hitting the 403. Now each action is gated to match the BE.
  const perms: string[] = (currentUser?.permissions as string[] | undefined) ?? [];
  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';
  const reaches = useAccountReach();
  const [error, setError] = useState('');
  const [tempPasswordDialog, setTempPasswordDialog] = useState(false);
  const [generatedPassword, setGeneratedPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [copied, showCopied, resetCopied] = useCopiedFlag(false);
  const [isGenerating, setIsGenerating] = useState(false);
  // Operator 2026-12-01: every change to a user says why (recorded on the audit
  // row). Two separate boxes: the edit and the temporary-password reset are two
  // different signed actions with their own reasons.
  const [editReason, setEditReason] = useState('');
  const [resetReason, setResetReason] = useState('');
  const editReasonOk = isRemarkValid(editReason, 'changeReason');
  const resetReasonOk = isRemarkValid(resetReason, 'changeReason');
  const reauth = useReauth();

  // Fetch password policy
  const { data: policyData } = useSWR<PasswordPolicyConfig>('/api/config/password-policy/current', { revalidateOnMount: true, dedupingInterval: 5000 });
  const policy = { ...DEFAULT_PASSWORD_POLICY, ...policyData };

  // Fetch roles that current user can create
  const { data: creatableRolesData } = useSWR<RoleData[]>(
    currentUser?.role ? `/api/roles/${currentUser.role}/creatable` : null,
    { revalidateOnMount: true, dedupingInterval: 0 }
  );
  const creatableRoles = creatableRolesData || [];

  const { data: userData, error: loadError, mutate } = useSWR(id ? `/api/users/${id}` : null);
  // WAPT-07 (2026-12-16, operator: "only super admin can manage an admin"): an account ranked at or above the signed-in
  // user (another Admin's, or an Admin's own) is shown, never changed here. The server refuses it the same way.
  const manageable = !userData || reaches(userData.role);
  const canEdit = (isSuperAdmin || perms.includes('USER_UPDATE')) && manageable;
  const canResetPassword = (isSuperAdmin || perms.includes('USER_RESET_PASSWORD')) && manageable;
  // The role choices: the creatable roles, plus the user's current role when it
  // is not one of them (see the <Select> below for why it is one keyed list).
  const roleOptions: Array<{ name: string; displayName: string }> = [
    ...(userData?.role && !creatableRoles.some((r) => r.name === userData.role)
      ? [{ name: userData.role as string, displayName: (userData.roleDisplayName || userData.role) as string }]
      : []),
    ...creatableRoles,
  ];

  const { register, handleSubmit, watch, formState: { errors, isSubmitting } } = useForm<UpdateUserInput>({
    resolver: zodResolver(updateUserSchema),
    values: userData ? {
      fullName: userData.fullName,
      // Coerce null → '' so the (optional) email field is always a string; the
      // form submits '' for emailless users, which the schema now accepts.
      email: userData.email ?? '',
      department: userData.department ?? '',
      role: userData.role,
      // `status` is deliberately NOT seeded. There is no status input on this
      // form (status changes go through enable/disable/unlock on the list page),
      // and updateUserSchema only accepts ENABLED|DISABLED — so feeding a real
      // LOCKED/EXPIRED user's status in made the resolver reject the form. With
      // no rendered error for that field, Save silently did nothing, for exactly
      // the users most likely to need editing.
    } : undefined,
  });

  // Department is mandatory (operator 2026-12-01): Save stays disabled until it
  // holds 1-50 characters after trimming, the API's rule. A user with NO
  // department on record cannot be saved at all without one (the API refuses even
  // a role-only change, 400 DEPARTMENT_REQUIRED), so the field is then editable
  // for every editor, an Admin included (see the field below).
  const departmentOnRecord = typeof userData?.department === 'string' && userData.department.trim() !== '';
  const departmentOk = isDepartmentValid(watch('department'));

  const onSubmit = async (data: UpdateUserInput) => {
    setError('');
    // Captured BEFORE execute: UPDATE_USER is always-on (OD-01), so the callback
    // runs twice (server 401 REAUTH_REQUIRED, then with the password).
    const reason = editReason.trim();
    if (!isRemarkValid(reason, 'changeReason')) return;
    await reauth.execute('UPDATE_USER', async (password?) => {
      const body = { ...data, reason };
      if (password) await apiClient.putWithReauth(`/api/users/${id}`, body, password);
      else await apiClient.put(`/api/users/${id}`, body);
      toast.success('User updated', 'The user’s details were updated successfully.');
      navigate('/users');
    }, {
      onError: (err: any) => {
        const message = err.message || 'Failed to update user';
        setError(message);
        toast.error('User update failed', message);
      },
      // A dismissed password prompt is not an error (E-1): stay on the form, say nothing.
      onCancel: () => {},
    });
  };

  const handleOpenTempPasswordDialog = () => {
    const newPassword = generatePassword(policy);
    setGeneratedPassword(newPassword);
    setShowPassword(false);
    resetCopied();
    setResetReason('');
    setTempPasswordDialog(true);
  };

  const regeneratePassword = () => {
    const newPassword = generatePassword(policy);
    setGeneratedPassword(newPassword);
    resetCopied();
  };

  const copyToClipboard = async () => {
    if (await copyText(generatedPassword)) showCopied(true);
    else toast.errorToast(COPY_FAILED.title, COPY_FAILED.message);
  };

  // The dialog stays open while the password is being set, so its "Setting
  // Password..." state is seen; success closes it with an acknowledgement, a
  // failure closes it onto the page banner, and a dismissed password prompt comes
  // back to it silently (E-2/E-3, 2026-10-22). It used to close before the
  // request, and a success said nothing at all.
  const handleGenerateTempPassword = () => {
    const reason = resetReason.trim();
    if (!isRemarkValid(reason, 'changeReason')) return;
    setIsGenerating(true);
    reauth.execute('RESET_PASSWORD', async (password?) => {
      if (password) await apiClient.postWithReauth(`/api/users/${id}/reset-password`, { newPassword: generatedPassword, reason }, password);
      else await apiClient.post(`/api/users/${id}/reset-password`, { newPassword: generatedPassword, reason });
    }, {
      onSuccess: () => {
        setTempPasswordDialog(false);
        setGeneratedPassword('');
        setResetReason('');
        setIsGenerating(false);
        mutate();
        toast.success('Password reset', `User "${userData?.username}" must sign in with the temporary password and change it.`);
      },
      onError: (err: any) => {
        setTempPasswordDialog(false);
        setIsGenerating(false);
        setError(err.message || 'Failed to generate temporary password');
      },
      onCancel: () => setIsGenerating(false),
    });
  };

  // M66: a failed fetch (deleted user, 403, server down) used to leave the
  // "Loading user data..." spinner up forever. 403 and 404 raise no toast
  // (swr-config.ts), so the page must say what happened and offer a way out.
  if (!userData && loadError) {
    const status = (loadError as any)?.status;
    const title = status === 404 ? 'User not found'
      : status === 403 ? 'You do not have permission to view this user'
      : 'Could not load this user';
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div role="alert" className="max-w-md w-full rounded-xl border border-red-200 bg-white p-6 text-center space-y-3">
          <div className="text-[15px] font-semibold text-red-700">{title}</div>
          <p className="text-[13px] text-slate-500">{(loadError as any)?.message || 'The server did not return this user.'}</p>
          <div className="flex items-center justify-center gap-2 pt-1">
            {status !== 403 && status !== 404 && (
              <Button variant="outline" onClick={() => mutate()}>Retry</Button>
            )}
            <Button onClick={() => navigate('/users')}>Back to Users</Button>
          </div>
        </div>
      </div>
    );
  }

  if (!userData) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="flex items-center gap-3 text-slate-500">
          <svg className="w-5 h-5 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
          </svg>
          <span>Loading user data...</span>
        </div>
      </div>
    );
  }

  const status = statusConfig[userData.status] || statusConfig.ENABLED;

  // Admin can only edit role and email, not fullName and department — except a
  // missing department, which must be entered before any edit can be saved.
  const isAdmin = currentUser?.role === 'ADMIN';
  const departmentLocked = isAdmin && departmentOnRecord;

  return (
    <div className="space-y-8 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-[#1e3a5f] to-[#3b82f6] flex items-center justify-center text-white text-xl font-bold shadow-lg">
            {userData.fullName.split(' ').map((n: string) => n[0]).join('').toUpperCase().slice(0, 2)}
          </div>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-semibold text-slate-900">{userData.fullName}</h1>
              <Badge className={`${status.bg} text-white border-0 shadow-sm`}>{userData.status}</Badge>
            </div>
            <p className="text-sm text-slate-500 mt-0.5 font-mono">@{userData.username}</p>
          </div>
        </div>
        <Link to="/users">
          <Button variant="outline" className="gap-2">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            Back to Users
          </Button>
        </Link>
      </div>

      {/* Form Card */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <form onSubmit={handleSubmit(onSubmit)}>
          {/* Error Message */}
          {error && (
            <div className="mx-6 mt-6 flex items-center gap-3 rounded-xl bg-red-50 border border-red-200 p-4">
              <div className="p-2 rounded-lg bg-red-100">
                <svg className="w-5 h-5 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <p className="text-sm text-red-700">{error}</p>
            </div>
          )}

          {!manageable && (
            <div className="mx-6 mt-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600" data-testid="account-out-of-reach">
              This account is managed by a higher role: you can view it here, not change it. An Admin account is managed
              by the Super Admin. Your own details: My Profile.
            </div>
          )}

          {/* User Details Section (WAPT-07: read-only when it cannot be saved) */}
          <fieldset disabled={!canEdit} className="contents">
          <div className="p-6 border-b border-slate-100">
            <div className="flex items-center gap-3 mb-6">
              <div className="p-2 rounded-lg bg-slate-100">
                <svg className="w-5 h-5 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                </svg>
              </div>
              <h2 className="text-lg font-semibold text-slate-800">User Information</h2>
            </div>

            <div className="space-y-2 mb-6">
              <label htmlFor="edit-user-id" className="text-sm font-semibold text-slate-500">{userLabels.userId} (read-only)</label>
              <Input
                id="edit-user-id"
                value={userData.username}
                disabled
                className="h-12 bg-slate-50 font-mono"
              />
            </div>

            <div className="grid grid-cols-2 gap-6">
              <div className="space-y-2">
                <label htmlFor="edit-full-name" className="text-sm font-semibold text-slate-700">
                  {userLabels.fullName}
                  {isAdmin && <span className="ml-2 text-xs text-slate-400 font-normal">(User can edit)</span>}
                </label>
                <Input
                  id="edit-full-name"
                  {...register('fullName')}
                  disabled={isAdmin}
                  className={`h-12 ${isAdmin ? 'bg-slate-50 text-slate-500' : ''}`}
                />
                {errors.fullName && (
                  <p className="text-sm text-red-500 flex items-center gap-1">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    {errors.fullName.message}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <label htmlFor="edit-email" className="text-sm font-semibold text-slate-700">{userLabels.email}</label>
                <Input
                  id="edit-email"
                  {...register('email')}
                  type="email"
                  className="h-12"
                />
                {errors.email && (
                  <p className="text-sm text-red-500 flex items-center gap-1">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    {errors.email.message}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-6 mt-6">
              <div className="space-y-2">
                <label htmlFor="edit-department" className="text-sm font-semibold text-slate-700">
                  {userLabels.department} <span className="text-red-500">*</span>
                  {departmentLocked && <span className="ml-2 text-xs text-slate-400 font-normal">(User can edit)</span>}
                </label>
                <Input
                  id="edit-department"
                  {...register('department')}
                  aria-required="true"
                  maxLength={DEPARTMENT_MAX}
                  disabled={departmentLocked}
                  className={`h-12 ${departmentLocked ? 'bg-slate-50 text-slate-500' : ''}`}
                />
                {errors.department ? (
                  <p className="text-sm text-red-500 flex items-center gap-1">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    {errors.department.message}
                  </p>
                ) : !departmentOnRecord && (
                  <p className="text-xs text-amber-700" data-testid="edit-department-missing">
                    This user has no {userLabels.department.toLowerCase()} on record. Enter one to save any change.
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <label htmlFor="edit-role" className="text-sm font-semibold text-slate-700">{userLabels.role}</label>
                <div className="relative group">
                  <div className="absolute left-3 top-1/2 -translate-y-1/2 p-1.5 rounded-lg bg-brand-100 z-10 pointer-events-none">
                    <svg className="w-4 h-4 text-brand-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                    </svg>
                  </div>
                  <Select id="edit-role" {...register('role')} variant="filled" className="pl-12 h-12">
                    {/* Always offer the user's CURRENT role. /creatable is
                        USER_CREATE-gated, so an editor holding only USER_UPDATE
                        gets a 403 and an empty list — the control then rendered
                        completely blank, showing neither the current role nor
                        any option. (The save itself was never broken: RHF
                        submits from its own form state, not the DOM.)
                        ONE keyed list (2026-10-23): the current role used to be a
                        separate unkeyed <option> that was dropped when /creatable
                        arrived (it holds the role), taking the selected element
                        with it, so the browser showed the FIRST role (Admin /
                        Super Admin) for every user, and choosing that role
                        fired no change, so it could not be assigned. */}
                    {roleOptions.map((r) => (
                      <option key={r.name} value={r.name}>{r.displayName}</option>
                    ))}
                  </Select>
                </div>
                {/* AUTH-13 (2026-12-15): say what the server does, so a change here is not a surprise. */}
                {userData?.directoryManaged && (
                  <p className="text-xs text-slate-500">
                    Company directory account: while the directory settings sync attributes, its role is set from its
                    directory groups at each sign-in, so a role chosen here can be replaced at its next sign-in.
                  </p>
                )}
              </div>
            </div>
          </div>
          </fieldset>

                    {/* Account Activity Section */}
          <div className="p-6 bg-slate-50 border-b border-slate-100">
            <div className="flex items-center gap-3 mb-6">
              <div className="p-2 rounded-lg bg-blue-100">
                <svg className="w-5 h-5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <h2 className="text-lg font-semibold text-slate-800">Account Activity</h2>
            </div>

            <div className="grid grid-cols-3 gap-4">
              <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-xs">
                <div className="flex items-center gap-2 text-slate-500 text-sm mb-2">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
                  </svg>
                  Created
                </div>
                <p className="font-semibold text-slate-800">{formatDate(userData.createdAt)}</p>
                <p className="text-xs text-slate-400 mt-1">by {userData.createdBy ?? 'system'}</p>
              </div>
              <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-xs">
                <div className="flex items-center gap-2 text-slate-500 text-sm mb-2">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1" />
                  </svg>
                  Last Login
                </div>
                <p className="font-semibold text-slate-800">
                  {userData.lastLogin ? formatDate(userData.lastLogin) : 'Never'}
                </p>
                {userData.lastLogin && (
                  <p className="text-xs text-slate-400 mt-1">{formatTime(userData.lastLogin)}</p>
                )}
              </div>
              <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-xs">
                <div className="flex items-center gap-2 text-slate-500 text-sm mb-2">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                  </svg>
                  Password Changed
                </div>
                <p className="font-semibold text-slate-800">
                  {userData.passwordChangedAt ? formatDate(userData.passwordChangedAt) : 'Never'}
                </p>
                {userData.passwordChangedAt && (
                  <p className="text-xs text-slate-400 mt-1">{formatTime(userData.passwordChangedAt)}</p>
                )}
              </div>
            </div>
          </div>

          {canEdit && (
            <div className="px-6 pb-2">
              <RemarksField
                value={editReason}
                onChange={setEditReason}
                label="Reason for this change"
                kind="changeReason"
                placeholder="Why is this user being changed?"
                testId="user-edit-reason"
                className="mt-4"
              />
            </div>
          )}

          {/* Footer Actions — 2026-05-26 gated per-button */}
          <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-between">
            {/* 2026-12-02: a company-directory (LDAP) account's password is the
                directory's — the server refuses a reset (409), so none is offered.
                Nor for a LOCKED account (checked first, as the server does): a reset
                would lift the lock, and Unlock is the only way out of one. */}
            {!manageable ? (
              <span className="text-xs text-slate-500">Managed by a higher role</span>
            ) : userData?.status === 'LOCKED' ? (
              <span className="text-xs text-slate-500">Account locked: use Unlock on the Users list</span>
            ) : userData?.directoryManaged ? (
              <span className="text-xs text-slate-500">Password managed by the company directory</span>
            ) : canResetPassword ? (
              <Button
                type="button"
                variant="outline"
                onClick={handleOpenTempPasswordDialog}
                className="gap-2 border-amber-200 text-amber-700 hover:bg-amber-50"
              >
                Generate Temporary Password
              </Button>
            ) : (
              <span className="text-xs text-slate-400">Reset password requires USER_RESET_PASSWORD</span>
            )}
            <div className="flex items-center gap-3">
              <Link to="/users">
                <Button type="button" variant="outline">
                  {canEdit ? 'Cancel' : 'Back'}
                </Button>
              </Link>
              {canEdit && (
                <Button type="submit" disabled={isSubmitting || !editReasonOk || !departmentOk}>
                  {isSubmitting ? 'Saving...' : 'Save Changes'}
                </Button>
              )}
            </div>
          </div>
        </form>
      </div>

      {/* Generate Temporary Password Dialog */}
      <Dialog open={tempPasswordDialog} onClose={() => setTempPasswordDialog(false)}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-amber-100">
              <svg className="w-5 h-5 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
              </svg>
            </div>
            Generate Temporary Password
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-5">
          <div className="flex items-center gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-[#1e3a5f] to-[#3b82f6] flex items-center justify-center text-lg font-semibold text-white">
              {userData.fullName.split(' ').map((n: string) => n[0]).join('').toUpperCase().slice(0, 2)}
            </div>
            <div>
              <p className="font-semibold text-slate-800">{userData.fullName}</p>
              <p className="text-sm text-slate-500 font-mono">@{userData.username}</p>
            </div>
          </div>

          <p className="text-sm text-slate-600">
            A temporary password has been generated. The user must change it on next login.
          </p>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label htmlFor="edit-temp-password" className="text-sm font-semibold text-slate-700">Temporary Password</label>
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
                id="edit-temp-password"
                value={generatedPassword}
                readOnly
                type={showPassword ? 'text' : 'password'}
                className="font-mono text-base bg-slate-50 pr-16 h-12 border-slate-200"
              />
              <button
                type="button"
                className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-medium text-slate-500 hover:text-slate-700 transition-colors"
                onClick={() => setShowPassword(!showPassword)}
                tabIndex={-1}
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
                  Copy the password before confirming. It cannot be retrieved after this dialog closes.
                </p>
              </div>
            </div>
          </div>

          <RemarksField
            value={resetReason}
            onChange={setResetReason}
            label="Reason"
            kind="changeReason"
            placeholder="Why is this password being reset?"
            testId="user-reset-password-reason"
            className="mt-0"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setTempPasswordDialog(false)}>Cancel</Button>
          <Button
            onClick={handleGenerateTempPassword}
            disabled={isGenerating || !resetReasonOk}
            className="bg-amber-700 hover:bg-amber-800"
          >
            {isGenerating ? (
              <>
                <svg className="w-4 h-4 mr-2 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
                </svg>
                Setting Password...
              </>
            ) : (
              <>
                <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
                Confirm & Set Password
              </>
            )}
          </Button>
        </DialogFooter>
      </Dialog>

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
