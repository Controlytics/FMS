import { useEffect, useState } from 'react';
import useSWR, { mutate } from 'swr';
import { apiClient } from '@/lib/api-client';
import { useReauth } from '@/hooks/use-reauth';
import { useToast } from '@/hooks/use-toast';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { ReauthPrompt } from '@/components/reauth-prompt';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export type CopyState = 'OK' | 'FAILED' | 'NOT_SET' | 'NOT_TRIED' | 'UNKNOWN';
export interface NightlyBackupView {
  backupFolder: string;
  copyFolder: string | null;
  copyFolderSetAt: string | null;
  lastRun: null | {
    result: 'OK' | 'FAIL' | null;
    at: string | null;
    file: string | null;
    detail: string | null;
    copy: { state: CopyState; to: string | null; note: string | null };
  };
  warning: null | { kind: 'BACKUP_FAILED' | 'COPY_FAILED' | 'BACKUP_STALE' | 'COPY_MISSING'; hours?: number };
}

const KEY = '/api/backup/copy-folder';

const COPY_STATE_TEXT: Record<CopyState, string> = {
  OK: 'Copied and checked',
  FAILED: 'FAILED',
  NOT_SET: 'No second folder was set',
  NOT_TRIED: 'Not tried (the backup failed)',
  UNKNOWN: 'Not recorded (the backup was made before the second copy existed)',
};

/**
 * Configuration -> Second Backup Copy (WAPT-48, operator 2026-12-22, DECISIONS #108). SUPER_ADMIN only (route
 * `RequireRole roles={[]}`, API `requireSuperAdmin`). The folder is TYPED: a browser cannot browse the server's
 * folders. The server checks the text before the password and the folder itself after it; every save (and Remove)
 * asks the password (UPDATE_BACKUP_COPY_FOLDER, always-on) and writes an audit record.
 */
export function BackupCopyPage() {
  const { toast } = useToast();
  const reauth = useReauth();
  const { formatDateTime } = useDatetimeFormat();
  const { data, error: loadError, isLoading } = useSWR<NightlyBackupView>(KEY, { revalidateOnMount: true });
  const [folder, setFolder] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // The box shows the saved folder; a background refresh of the page leaves what is being typed alone.
  const savedFolder = data?.copyFolder;
  useEffect(() => {
    if (savedFolder !== undefined) setFolder(savedFolder ?? '');
  }, [savedFolder]);

  const save = (value: string) => {
    setSaving(true);
    setProblem(null);
    const removing = value.trim() === '';
    reauth.execute(
      'UPDATE_BACKUP_COPY_FOLDER',
      async (password?: string) => {
        const body = { folder: value };
        if (password) await apiClient.putWithReauth(KEY, body, password);
        else await apiClient.put(KEY, body);
      },
      {
        onSuccess: () => {
          setSaving(false);
          void mutate(KEY);
          void mutate('/api/system-health/nightly-backup');
          toast.success('Saved', removing ? 'The second backup copy is switched off.' : 'Every nightly backup will also be copied to this folder.');
        },
        onError: (e: unknown) => {
          setSaving(false);
          setProblem((e as { message?: string })?.message ?? 'The folder was not saved.');
        },
        onCancel: () => setSaving(false),
      },
    );
  };

  const current = data?.copyFolder ?? null;
  const typed = folder.trim();
  const run = data?.lastRun ?? null;
  // The last run's copy belongs to the setting of that night: after a change (or Remove) it says nothing about the
  // folder set now, so it is shown grey with a note, never red (the dashboard banner ignores it the same way).
  const runBeforeChange = !!(run?.at && data?.copyFolderSetAt && new Date(run.at) < new Date(data.copyFolderSetAt));

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title="Second Backup Copy"
        subtitle="A copy of every nightly backup on another drive or a network share"
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 7v8a2 2 0 002 2h6M8 7V5a2 2 0 012-2h4.586a1 1 0 01.707.293l4.414 4.414a1 1 0 01.293.707V15a2 2 0 01-2 2h-2M8 7H6a2 2 0 00-2 2v10a2 2 0 002 2h8a2 2 0 002-2v-2" />}
      />

      {loadError && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {(loadError as { message?: string }).message ?? 'The setting could not be loaded.'}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Second backup folder</CardTitle>
          <CardDescription>
            Every night the server backs the database up to its backups folder and keeps the newest 14 days there. When a
            second folder is set, each backup is also copied there, checked, and kept for 14 days, so a failure of the
            server&apos;s disk does not lose the backups too.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {isLoading && !data ? (
            <p className="text-sm text-slate-500">Loading…</p>
          ) : (
            <>
              <dl className="grid gap-2 text-sm sm:grid-cols-[12rem_1fr]">
                <dt className="font-semibold text-slate-600">Backups folder (this server)</dt>
                <dd className="font-mono break-all text-slate-800">{data?.backupFolder ?? '-'}</dd>
                <dt className="font-semibold text-slate-600">Second folder now</dt>
                <dd className="break-all text-slate-800">
                  {current ? (
                    <>
                      <span className="block font-mono">{current}</span>
                      {data?.copyFolderSetAt && <span className="block text-xs text-slate-500">{`Set on ${formatDateTime(data.copyFolderSetAt)}`}</span>}
                    </>
                  ) : (
                    <span className="text-slate-500">Not set: the backups are on this server only.</span>
                  )}
                </dd>
              </dl>

              <div className="space-y-1.5">
                <label htmlFor="backup-copy-folder" className="text-sm font-semibold text-slate-700">
                  Folder on the server
                </label>
                <Input
                  id="backup-copy-folder"
                  value={folder}
                  onChange={(e) => { setFolder(e.target.value); setProblem(null); }}
                  placeholder="E:\FMS-backup-copy  or  \\fileserver\fms-backups"
                  className="font-mono"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={400}
                />
                <ul className="list-disc space-y-0.5 pl-5 text-xs text-slate-500">
                  <li>Type the path as the server sees it; the browser cannot browse the server&apos;s folders.</li>
                  <li>Use another drive than the backups folder, or a network share (\\server\share). A mapped drive letter does not work.</li>
                  <li>The folder must already exist. Give it to the server and administrators only: each backup holds the whole database.</li>
                  <li>The nightly backup runs as the server itself, so a network share must give the server&apos;s computer account write access.</li>
                  <li>The server checks the folder after your password: it must be reachable and writable, and a share must be on the local network.</li>
                </ul>
              </div>

              {problem && (
                <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                  {problem}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <Button onClick={() => save(typed)} disabled={saving || !typed}>
                  {saving ? 'Saving…' : current && typed === current ? 'Check and save again' : 'Save'}
                </Button>
                {current && (
                  <Button variant="outline" onClick={() => save('')} disabled={saving}>
                    Remove second copy
                  </Button>
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Last nightly backup</CardTitle>
          <CardDescription>From the status file the nightly backup writes in the backups folder.</CardDescription>
        </CardHeader>
        <CardContent>
          {!run ? (
            <p className="text-sm text-slate-500">
              No nightly backup has run on this server yet (no status file in the backups folder).
            </p>
          ) : (
            <dl className="grid gap-2 text-sm sm:grid-cols-[12rem_1fr]">
              <dt className="font-semibold text-slate-600">Backup</dt>
              <dd className={run.result === 'FAIL' ? 'font-semibold text-red-700' : 'text-slate-800'}>
                {run.result === 'OK' ? 'OK' : run.result === 'FAIL' ? 'FAILED' : 'Unknown'}
                {run.at && ` on ${formatDateTime(run.at)}`}
              </dd>
              {run.file && (<><dt className="font-semibold text-slate-600">File</dt><dd className="font-mono break-all text-slate-800">{run.file}</dd></>)}
              {run.result === 'FAIL' && run.detail && (<><dt className="font-semibold text-slate-600">Why</dt><dd className="break-all text-slate-800">{run.detail}</dd></>)}
              <dt className="font-semibold text-slate-600">Second copy</dt>
              <dd className={run.copy.state === 'FAILED' && !runBeforeChange ? 'font-semibold text-red-700' : 'text-slate-800'}>
                {COPY_STATE_TEXT[run.copy.state]}
                {runBeforeChange && (
                  <span className="block text-xs text-slate-500">
                    This backup was made before the second backup folder was last changed; the next nightly backup uses the setting above.
                  </span>
                )}
              </dd>
              {run.copy.to && (<><dt className="font-semibold text-slate-600">Copy to</dt><dd className="font-mono break-all text-slate-800">{run.copy.to}</dd></>)}
              {run.copy.note && run.copy.state !== 'NOT_SET' && (<><dt className="font-semibold text-slate-600">Copy note</dt><dd className="break-all text-slate-800">{run.copy.note}</dd></>)}
            </dl>
          )}
        </CardContent>
      </Card>

      <ReauthPrompt reauth={reauth} actionLabel="Change Second Backup Folder" />
    </div>
  );
}
