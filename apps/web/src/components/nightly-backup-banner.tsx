import useSWR from 'swr';
import { Link } from 'react-router-dom';
import { useAuth } from '@/hooks/use-auth';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import type { NightlyBackupView } from '@/routes/config/backup-copy';

/**
 * Super Admin warning about the nightly backup and its second copy (WAPT-48, operator 2026-12-22, DECISIONS #108).
 * `GET /api/system-health/nightly-backup` is SUPER_ADMIN-only, like this banner. One warning at a time, the most
 * serious first:
 *  - red: the last nightly backup failed, or its copy to the second backup folder failed;
 *  - amber: the last nightly backup is more than 36 hours old, or a second folder has been set for more than 36 hours
 *    and no backup has been copied there since.
 * Nothing when all is well, and nothing on a server where no backup has run and no second folder is set.
 */
export function NightlyBackupBanner() {
  const { user } = useAuth();
  const { formatDateTime } = useDatetimeFormat();
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const { data } = useSWR<NightlyBackupView>(isSuperAdmin ? '/api/system-health/nightly-backup' : null, {
    revalidateOnFocus: false,
    dedupingInterval: 10 * 60 * 1000,
  });
  if (!isSuperAdmin || !data?.warning) return null;
  const { warning, lastRun } = data;
  const when = lastRun?.at ? formatDateTime(lastRun.at) : null;
  const page = (
    <Link to="/config/backup-copy" className="font-semibold underline underline-offset-2">Configuration &gt; Second Backup Copy</Link>
  );

  if (warning.kind === 'BACKUP_FAILED' || warning.kind === 'COPY_FAILED') {
    const backupFailed = warning.kind === 'BACKUP_FAILED';
    return (
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
        <p className="font-semibold">
          {backupFailed
            ? `The last nightly database backup failed${when ? ` (${when})` : ''}.`
            : `The last nightly backup was not copied to the second backup folder${when ? ` (${when})` : ''}.`}
        </p>
        <p className="mt-1">
          {backupFailed
            ? (lastRun?.detail ?? 'See LAST-BACKUP-STATUS.txt in the backups folder.')
            : (lastRun?.copy.note ?? 'The backup is on this server only.')}
        </p>
        <p className="mt-1">
          {backupFailed
            ? 'Records added since the last good backup cannot be restored if the server fails. Run it again from the Services page once the cause is fixed.'
            : <>The backup itself is fine, but it is on this server only. Details on {page}.</>}
        </p>
      </div>
    );
  }

  return (
    <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      {warning.kind === 'BACKUP_STALE' ? (
        <>
          <p className="font-semibold">{`The last nightly database backup is ${warning.hours ?? 36} hours old${when ? ` (${when})` : ''}.`}</p>
          <p className="mt-1">
            The nightly backup has not run since. Check &quot;Nightly database backup&quot; on the Services page: it may be
            stopped, or the server was switched off at 01:30.
          </p>
        </>
      ) : (
        <>
          <p className="font-semibold">{`No backup has been copied to the second backup folder in the ${warning.hours ?? 36} hours since it was set.`}</p>
          <p className="mt-1">Details on {page}. Run the nightly backup now from the Services page to try it.</p>
        </>
      )}
    </div>
  );
}
