import { Dialog, DialogHeader, DialogTitle, DialogFooter } from './ui/dialog';
import { Button } from './ui/button';

/**
 * Idle-logout settings from the Password Policy (`/api/config/password-policy/current`,
 * public): ONE reading for the web layout and the tablet shell (2026-12-03, D2).
 */
export function sessionConfigFromPolicy(policy: any): { autoLogoutEnabled: boolean; idleTimeoutMinutes: number; warningMinutes: number } | null {
  if (!policy) return null;
  return {
    autoLogoutEnabled: policy.autoLogoutEnabled ?? true,
    idleTimeoutMinutes: policy.idleTimeoutMinutes ?? 15,
    warningMinutes: policy.warningMinutes ?? 2,
  };
}

/**
 * The "Session Timeout Warning" dialog of hooks/use-session.ts: ONE component for
 * the web layout (app-layout) and the tablet shell (mobile-wrapper), 2026-12-03 (D2).
 */
export function SessionTimeoutDialog({ showWarning, countdown, continueSession, onLogoutNow }: {
  showWarning: boolean;
  countdown: number;
  continueSession: () => void;
  onLogoutNow: () => void;
}) {
  return (
      <Dialog open={showWarning} onClose={continueSession}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-amber-100 text-amber-600">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            Session Timeout Warning
          </DialogTitle>
        </DialogHeader>
        <div className="py-4">
          <p className="text-sm text-slate-600">
            Your session will expire due to inactivity in
          </p>
          <div className="mt-3 flex items-center justify-center">
            <div className="px-6 py-3 rounded-2xl bg-red-50 border border-red-100">
              <span className="text-4xl font-bold text-red-600">{countdown}</span>
              <span className="text-sm text-red-500 ml-2">seconds</span>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onLogoutNow}>
            <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
            </svg>
            Logout Now
          </Button>
          <Button onClick={continueSession}>
            <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            Continue Session
          </Button>
        </DialogFooter>
      </Dialog>
  );
}
