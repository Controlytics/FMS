import useSWR from 'swr';
import { useAuth } from '@/hooks/use-auth';

interface TlsCheckStatus {
  warning: boolean;
  off: { key: string; label: string; page: string }[];
}

/**
 * Super Admin warning while a check of the e-mail or directory (LDAP) server is switched off (S10, security audit
 * 2026-12-10; operator 2026-12-14 "Keep switch + warning", DECISIONS #76). The switches stay, for an internal server
 * whose certificate cannot be checked; while one is off, anyone on the network could pretend to be that server and
 * read its password. `GET /api/system-health/tls-checks` is SUPER_ADMIN-only, like this banner, and sends names only.
 */
export function TlsCheckBanner() {
  const { user } = useAuth();
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const { data } = useSWR<TlsCheckStatus>(isSuperAdmin ? '/api/system-health/tls-checks' : null, {
    revalidateOnFocus: false,
  });
  if (!isSuperAdmin || !data?.warning || data.off.length === 0) return null;

  return (
    <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      <p className="font-semibold">A server check is switched off:</p>
      <ul className="mt-1 list-disc pl-5">
        {data.off.map((o) => (
          <li key={o.key}>{`${o.label}, on ${o.page}`}</li>
        ))}
      </ul>
      <p className="mt-1">
        While it is off, anyone on the network could pretend to be that server and read its password. Switch it on
        again unless that server cannot work with it on.
      </p>
    </div>
  );
}
