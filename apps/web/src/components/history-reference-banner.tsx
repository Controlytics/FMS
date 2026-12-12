import useSWR from 'swr';
import { useAuth } from '@/hooks/use-auth';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';

interface HistoryReferenceStatus {
  result: { checkedAt: string; total: number; broken: { id: string; label: string; count: number }[] } | null;
  warning: boolean;
}

/**
 * Super Admin warning when the daily history link check (DB-12, security audit 2026-12-10; operator
 * 2026-12-11 "Daily check + warning") found history that points to a filter, AHU, cleaning cycle or PM
 * visit that no longer exists. `GET /api/system-health/history-references` is SUPER_ADMIN-only, like
 * this banner. The check changes nothing; the banner says what was found and where the detail is.
 */
export function HistoryReferenceBanner() {
  const { user } = useAuth();
  const { formatDateTime } = useDatetimeFormat();
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const { data } = useSWR<HistoryReferenceStatus>(isSuperAdmin ? '/api/system-health/history-references' : null, {
    revalidateOnFocus: false,
    dedupingInterval: 60 * 60 * 1000,
  });
  if (!isSuperAdmin || !data?.warning || !data.result) return null;

  const { total, broken, checkedAt } = data.result;
  return (
    <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      <p className="font-semibold">
        {/* `total` counts broken LINKS: one record missing both its AHU and its PM visit counts twice. */}
        {`${total} link${total === 1 ? '' : 's'} in history records point${total === 1 ? 's' : ''} to something that no longer exists.`}
      </p>
      <ul className="mt-1 list-disc pl-5">
        {broken.map((b) => (
          <li key={b.id}>{`${b.label}: ${b.count}`}</li>
        ))}
      </ul>
      <p className="mt-1">
        {`Found by the daily history link check on ${formatDateTime(checkedAt)}. Nothing was changed. `}
        The details are in the server&apos;s error log; ask your FMS support to look at them.
      </p>
    </div>
  );
}
