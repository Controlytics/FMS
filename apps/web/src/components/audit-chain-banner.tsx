import useSWR from 'swr';
import { useAuth } from '@/hooks/use-auth';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';

interface KindCount { kind: string; label: string; count: number }
interface AuditChainStatus {
  state: 'NOT_CHECKED' | 'INTACT' | 'PROBLEMS' | 'CHANGED_SINCE_CHECK';
  warning: boolean;
  running: boolean;
  result: {
    checkedAt: string;
    durationSeconds: number;
    intact: boolean;
    problemCount: number;
    totalRows: number;
    highestPosition: number | null;
    problems: KindCount[];
    notes: KindCount[];
    firstProblems: Array<{ position: number | null; kind: string; label: string }>;
  } | null;
}

/**
 * Super Admin warning from the nightly audit trail check (WAPT-46, WAPT review 2026-12-15, operator 2026-12-22 "A",
 * DECISIONS #106). `GET /api/system-health/audit-chain` is SUPER_ADMIN-only, like this banner.
 *  - PROBLEMS (red): the trail was not intact at the last check; what was found, in plain words.
 *  - CHANGED_SINCE_CHECK (amber): the newest record the check verified has changed or is gone since (a database
 *    restore, or a change to that record), so the old result is not repeated.
 * Nothing when the trail was intact or has not been checked yet. The web has no Verify Chain button, so the banner
 * names the problems itself.
 */
export function AuditChainBanner() {
  const { user } = useAuth();
  const { formatDateTime } = useDatetimeFormat();
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const { data } = useSWR<AuditChainStatus>(isSuperAdmin ? '/api/system-health/audit-chain' : null, {
    revalidateOnFocus: false,
    dedupingInterval: 60 * 60 * 1000,
  });
  if (!isSuperAdmin || !data?.warning || !data.result) return null;
  const { checkedAt, problemCount, problems, firstProblems } = data.result;

  if (data.state === 'CHANGED_SINCE_CHECK') {
    return (
      <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
        <p className="font-semibold">The audit trail has changed since its last check.</p>
        <p className="mt-1">
          {`The newest record checked on ${formatDateTime(checkedAt)} has changed or is gone, for example after a database restore, so that result no longer applies. `}
          The audit trail is checked again at 02:30, or now with Run now on the Services page.
        </p>
      </div>
    );
  }

  const positions = firstProblems.map((p) => p.position).filter((p): p is number => p != null);
  return (
    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
      <p className="font-semibold">
        {`The audit trail is not intact: the check on ${formatDateTime(checkedAt)} found ${problemCount} problem${problemCount === 1 ? '' : 's'}.`}
      </p>
      <ul className="mt-1 list-disc pl-5">
        {problems.map((p) => (
          <li key={p.kind}>{`${p.label}: ${p.count}`}</li>
        ))}
      </ul>
      {positions.length > 0 && (
        <p className="mt-1">{`First at record position${positions.length === 1 ? '' : 's'} ${positions.join(', ')}.`}</p>
      )}
      <p className="mt-1">
        The check changed nothing. The details are in the server&apos;s security log; ask your FMS support to look at them.
      </p>
    </div>
  );
}
