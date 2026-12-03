import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { passwordChangeSchema, type PasswordChangeInput, type PasswordPolicyConfig } from '@digilog/shared';
import { useAuth, mintOfflineReplayGrant } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { apiClient } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AuthShell, AuthError } from '@/components/auth-shell';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';

// Default password policy
const defaultPolicy: PasswordPolicyConfig = {
  minLength: 8,
  maxLength: 128,
  requireUppercase: true,
  requireLowercase: true,
  requireNumbers: true,
  requireSpecialChars: true,
  minUppercase: 1,
  minLowercase: 1,
  minNumbers: 1,
  minSpecialChars: 1,
  preventReuseCount: 12,
  cannotBeUserId: true,
  cannotContainUserId: true,
  passwordExpiryDays: 90,
  expiryNotificationDays: 0,
  maxFailedAttempts: 5,
  autoLogoutEnabled: true,
  idleTimeoutMinutes: 15,
  warningMinutes: 2,
};

export function ChangePasswordPage() {
  const { user, mutate } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [showPasswords, setShowPasswords] = useState({ current: false, new: false, confirm: false });

  // Fetch password policy. Use the PUBLIC `/current` variant, not the bare
  // `/api/config/password-policy` (which requires UPDATE_PASSWORD_POLICY and
  // 403s for non-admins). A forced-change OPERATOR/SUPERVISOR hit that 403 and
  // silently fell back to `defaultPolicy` — so the requirements shown (and the
  // client-side `isValid` gate) could disagree with the server's real policy,
  // letting them submit a password the backend then rejects. `/current` is
  // readable by any authenticated user and is in the forcePasswordChange
  // allow-list, so it resolves for the temp-password / reset / expiry flow.
  const { data: policyData } = useSWR<PasswordPolicyConfig>('/api/config/password-policy/current');
  const policy = { ...defaultPolicy, ...policyData };

  const { register, handleSubmit, watch, formState: { errors, isSubmitting } } = useForm<PasswordChangeInput>({
    resolver: zodResolver(passwordChangeSchema),
  });

  const newPassword = watch('newPassword', '');

  // Password strength indicators based on policy
  const upperCount = (newPassword.match(/[A-Z]/g) || []).length;
  const lowerCount = (newPassword.match(/[a-z]/g) || []).length;
  const numberCount = (newPassword.match(/[0-9]/g) || []).length;
  const specialCount = (newPassword.match(/[^A-Za-z0-9]/g) || []).length;

  // The server also refuses a password longer than the policy's maximum (auth.service:
  // "Password must be at most N characters"); the page said nothing about it (2026-12-03).
  const maxLength = policy.maxLength ?? 128;
  const tooLong = newPassword.length > maxLength;
  const hasLength = newPassword.length >= policy.minLength && !tooLong;
  const hasUpper = !policy.requireUppercase || upperCount >= policy.minUppercase;
  const hasLower = !policy.requireLowercase || lowerCount >= policy.minLowercase;
  const hasNumber = !policy.requireNumbers || numberCount >= policy.minNumbers;
  const hasSpecial = !policy.requireSpecialChars || specialCount >= policy.minSpecialChars;
  const notUserId = !policy.cannotContainUserId || !user?.username || !newPassword.toLowerCase().includes(user.username.toLowerCase());

  const isValid = hasLength && hasUpper && hasLower && hasNumber && hasSpecial && notUserId;

  const onSubmit = async (data: PasswordChangeInput) => {
    setError('');
    try {
      await apiClient.post('/api/auth/change-password', data);
      // A11 (2026-12-03): the sign-in skipped the offline-replay grant because the
      // change was forced (the server refuses /offline-grant until it is done), and
      // nothing minted it afterwards - offline work queued in this session could
      // not be replayed. Mint it now with the new password, as a sign-in does.
      await mintOfflineReplayGrant(data.newPassword, 'change-password');
      await mutate();
      // 2026-05-20: tablet users routed here by mobile-login.tsx (temp/forced
      // change password flow) need to land back on /m, not the desktop
      // dashboard. mobile-login stashes the hint before navigating us here.
      //
      // 2026-05-21 hardening: when the sessionStorage hint is missing for any
      // reason (lost during navigation race / WebView storage quirk), detect
      // Capacitor and default to /m instead of /. Without this, tablet users
      // landed on the desktop dashboard or were bounced through the Capacitor
      // auto-redirect (main.tsx) back to /m/login — operators saw a "refresh
      // to login" symptom right after submitting their new password.
      const isCapacitor = !!(window as any).Capacitor?.isNativePlatform?.();
      const hint = sessionStorage.getItem('post_change_password_redirect');
      sessionStorage.removeItem('post_change_password_redirect');
      const redirect = hint || (isCapacitor ? '/m' : '/');
      toast.success('Password changed successfully', 'Your password has been updated.');
      navigate(redirect);
    } catch (err: any) {
      const message = err.message || 'Failed to change password';
      setError(message);
      toast.error('Password change failed', message);
    }
  };

  // 2026-12-02: a company-directory (LDAP) account's password is the directory's —
  // the server refuses a change here (409 PASSWORD_MANAGED_BY_DIRECTORY). Say so
  // instead of offering a form, on the web and on the tablet (which routes here).
  if (user?.directoryManaged) {
    const isCapacitor = !!(window as any).Capacitor?.isNativePlatform?.();
    return (
      <AuthShell title="Change password" description="Your password is managed by the company directory.">
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            You sign in to this application with your company directory (network) password. Change it the way your
            company changes that password; this application cannot change it.
          </p>
          <Button type="button" className="h-11 w-full" onClick={() => navigate(isCapacitor ? '/m' : '/')}>
            Back
          </Button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Change password"
      description={user?.isTemporaryPassword
        ? 'You are using a temporary password. Set a new one to continue.'
        : 'Set a new password to continue.'}
    >
        <form onSubmit={handleSubmit(onSubmit)}>
          <div className="space-y-4">
            {user?.username && (
              <p className="text-sm text-slate-500">
                User ID <span className="ml-1 font-mono font-medium text-slate-800">{user.username}</span>
              </p>
            )}
            {error && <AuthError>{error}</AuthError>}
            {/* Only show current password field if NOT using temporary password */}
            {!user?.isTemporaryPassword && (
              <div className="space-y-2">
                <label htmlFor="cp-current" className="block text-sm font-medium text-slate-700">Current Password</label>
                <div className="relative">
                  <Input
                    id="cp-current"
                    className="h-11 pr-16"
                    {...register('currentPassword')}
                    type={showPasswords.current ? 'text' : 'password'}
                    secureField
                  />
                  <button type="button" className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-medium text-slate-500 hover:text-slate-800"
                    aria-label={`${showPasswords.current ? 'Hide' : 'Show'} current password`}
                    onClick={() => setShowPasswords(p => ({ ...p, current: !p.current }))} tabIndex={-1}>
                    {showPasswords.current ? 'Hide' : 'Show'}
                  </button>
                </div>
                {errors.currentPassword && <p className="text-sm text-red-500">{errors.currentPassword.message}</p>}
              </div>
            )}
            <div className="space-y-2">
              <label htmlFor="cp-new" className="block text-sm font-medium text-slate-700">New Password</label>
              <div className="relative">
                <Input
                  id="cp-new"
                  className="h-11 pr-16"
                  {...register('newPassword')}
                  type={showPasswords.new ? 'text' : 'password'}
                  secureField
                />
                <button type="button" className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-medium text-slate-500 hover:text-slate-800"
                  aria-label={`${showPasswords.new ? 'Hide' : 'Show'} new password`}
                  onClick={() => setShowPasswords(p => ({ ...p, new: !p.new }))} tabIndex={-1}>
                  {showPasswords.new ? 'Hide' : 'Show'}
                </button>
              </div>
              {errors.newPassword && <p className="text-sm text-red-500">{errors.newPassword.message}</p>}

              {/* Policy-based strength indicators */}
              <div className="mt-3 p-3 bg-slate-50 rounded-lg border border-slate-200">
                <p className="text-xs font-semibold text-slate-700 mb-2">Password requirements</p>
                <div className="space-y-1 text-xs">
                  <p className={hasLength ? 'text-emerald-700' : tooLong ? 'text-red-500' : 'text-slate-500'}>
                    {hasLength ? '✓' : tooLong ? '✗' : '○'} {policy.minLength} to {maxLength} characters
                  </p>
                  {policy.requireUppercase && (
                    <p className={hasUpper ? 'text-emerald-700' : 'text-slate-500'}>
                      {hasUpper ? '✓' : '○'} At least {policy.minUppercase} uppercase letter{policy.minUppercase > 1 ? 's' : ''}
                    </p>
                  )}
                  {policy.requireLowercase && (
                    <p className={hasLower ? 'text-emerald-700' : 'text-slate-500'}>
                      {hasLower ? '✓' : '○'} At least {policy.minLowercase} lowercase letter{policy.minLowercase > 1 ? 's' : ''}
                    </p>
                  )}
                  {policy.requireNumbers && (
                    <p className={hasNumber ? 'text-emerald-700' : 'text-slate-500'}>
                      {hasNumber ? '✓' : '○'} At least {policy.minNumbers} number{policy.minNumbers > 1 ? 's' : ''}
                    </p>
                  )}
                  {policy.requireSpecialChars && (
                    <p className={hasSpecial ? 'text-emerald-700' : 'text-slate-500'}>
                      {hasSpecial ? '✓' : '○'} At least {policy.minSpecialChars} special character{policy.minSpecialChars > 1 ? 's' : ''}
                    </p>
                  )}
                  {policy.cannotContainUserId && user?.username && (
                    <p className={notUserId ? 'text-emerald-600' : 'text-red-500'}>
                      {notUserId ? '✓' : '✗'} Cannot contain your User ID
                    </p>
                  )}
                </div>
              </div>
            </div>
            <div className="space-y-2">
              <label htmlFor="cp-confirm" className="block text-sm font-medium text-slate-700">Confirm New Password</label>
              <div className="relative">
                <Input
                  id="cp-confirm"
                  className="h-11 pr-16"
                  {...register('confirmPassword')}
                  type={showPasswords.confirm ? 'text' : 'password'}
                  secureField
                />
                <button type="button" className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-medium text-slate-500 hover:text-slate-800"
                  aria-label={`${showPasswords.confirm ? 'Hide' : 'Show'} new password confirmation`}
                  onClick={() => setShowPasswords(p => ({ ...p, confirm: !p.confirm }))} tabIndex={-1}>
                  {showPasswords.confirm ? 'Hide' : 'Show'}
                </button>
              </div>
              {errors.confirmPassword && <p className="text-sm text-red-500">{errors.confirmPassword.message}</p>}
            </div>

            {policy.preventReuseCount > 0 && (
              <p className="text-xs text-slate-500">
                Note: Password cannot match any of your last {policy.preventReuseCount} passwords.
              </p>
            )}
          </div>
          <Button type="submit" className="mt-5 h-11 w-full" disabled={isSubmitting || !isValid}>
            {isSubmitting ? 'Changing…' : 'Change password'}
          </Button>
        </form>
    </AuthShell>
  );
}
