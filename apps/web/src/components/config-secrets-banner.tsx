import useSWR from 'swr';
import { useAuth } from '@/hooks/use-auth';

interface ConfigSecretsStatus {
  keyed: boolean;
  warning: boolean;
  unreadable: { configKey: string; field: string; label: string; page: string }[];
}

/**
 * Super Admin warning when a stored e-mail, SMS or directory (LDAP) password cannot be read on this server
 * (DB-10, security audit 2026-12-10; operator 2026-12-12): the passwords are stored scrambled with the server's
 * own key, so after a backup from another server is restored here they no longer open. Each counts as empty
 * until it is typed again. `GET /api/system-health/config-secrets` is SUPER_ADMIN-only, like this banner, and
 * sends names only, never a value.
 */
export function ConfigSecretsBanner() {
  const { user } = useAuth();
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const { data } = useSWR<ConfigSecretsStatus>(isSuperAdmin ? '/api/system-health/config-secrets' : null, {
    revalidateOnFocus: false,
  });
  if (!isSuperAdmin || !data?.warning || data.unreadable.length === 0) return null;

  const n = data.unreadable.length;
  return (
    <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      <p className="font-semibold">{`${n} stored password${n === 1 ? '' : 's'} cannot be read on this server. Type ${n === 1 ? 'it' : 'them'} again:`}</p>
      <ul className="mt-1 list-disc pl-5">
        {data.unreadable.map((u) => (
          <li key={`${u.configKey}.${u.field}`}>{`${u.label}, on ${u.page}`}</li>
        ))}
      </ul>
      <p className="mt-1">
        They were saved on another server (a restored backup) or with another key. Until then each one counts as
        empty: e-mail, SMS or directory sign-in that needs it does not work.
      </p>
    </div>
  );
}
