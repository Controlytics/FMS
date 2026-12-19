import { useState, useRef, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/page-header';
import { useAuth } from '@/hooks/use-auth';
import { useReauth } from '@/hooks/use-reauth';
import { ReauthDialog } from '@/components/reauth-dialog';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { useBackupFormat } from '@/hooks/use-backup-format';
import { apiUrl } from '@/lib/url-utils';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import {
  LargeBackupError, forgetLargeUpload, getRestoreStatus, goesTheLargeWay, startLargeRestore, uploadLargeBackup,
  waitForRestoreOutcome, type LargeUploadView, type RestoreOutcomeState,
} from '@/lib/large-backup';

/**
 * Audit-chain integrity of the backup's audit_trail rows, as reported by
 * POST /api/backup/validate (and echoed on a restore refusal). Distinct from
 * `checksumValid`, which covers the FILE digest — this covers the 21 CFR §11
 * hash chain INSIDE the file.
 */
interface ChainReport {
  totalRows: number;
  preChainRows: number;
  chainedRows: number;
  checksumFailures: number;
  linkFailures: number;
  /**
   * A .dump restore only (INJ-06, 2026-12-14): audit records in the file that differ from the same record on
   * this server. Absent from a JSON/BAK report. A record redacted, or edited by the Super Admin, after the backup
   * keeps the server's copy and is not counted (WAPT-14, 2026-12-16).
   */
  changedRecords?: number;
  /** WAPT-10 (2026-12-16): audit rows with no chain position - outside the chain, nothing vouches for them. They count. */
  unchainedRows?: number;
  /** WAPT-45 (2026-12-19): signed audit rows that do not point to their own electronic signature. They count. */
  signatureLinkFailures?: number;
  /**
   * WAPT-10: rows a Super Admin edited, and positions a Super Admin deleted, that verify against the record of the
   * change (operator: "dont consider superadmin to part 11"). A note, not a problem: they never block a restore.
   */
  editedWithRecord?: number;
  deletedWithRecord?: number;
  samples?: { index: number; id: string; position: string | null; kind: 'checksum' | 'link' | 'changed' | 'unchained' | 'signature' }[];
}

/** Every problem a chain report holds; any one of them needs the "Restore anyway" acknowledgment. */
function chainProblemCount(r: ChainReport): number {
  return r.checksumFailures + r.linkFailures + (r.changedRecords ?? 0) + (r.unchainedRows ?? 0) + (r.signatureLinkFailures ?? 0);
}

/** The note for changes a Super Admin made with a record (WAPT-10), or null when there are none. */
function recordedChangesNote(r: ChainReport): string | null {
  const edited = r.editedWithRecord ?? 0;
  const deleted = r.deletedWithRecord ?? 0;
  if (edited + deleted === 0) return null;
  const parts = [
    edited > 0 ? `${edited.toLocaleString()} audit record(s) were edited` : null,
    deleted > 0 ? `${deleted.toLocaleString()} were permanently deleted` : null,
  ].filter(Boolean).join(' and ');
  return `${parts} by the Super Admin. Each verifies against the record of that change.`;
}

/** A checked large backup shown in the same "Backup file is valid" card (DECISIONS #91). */
function largeValidation(v: LargeUploadView): ValidationResult {
  const c = v.check!;
  const signed = c.signature.state === 'signed';
  return {
    valid: true,
    metadata: {
      // A plain script records no date of its own; this server's signature says when the backup was made.
      version: 'pg_dump', timestamp: c.createdAt ?? c.signature.signedAt ?? null, generatedBy: c.pgDumpVersion ? `pg_dump ${c.pgDumpVersion}` : 'pg_dump',
      tableCount: c.tableCount, checksum: '',
    },
    tableSummary: {},
    // This server's signature IS an independent check of the whole file (sha256 + HMAC with its key).
    checksumValid: signed,
    checksumSupported: signed,
    totalRecords: null,
    auditChain: null,
  };
}

/** A file size the way a person reads it: MB below 1 GB, then GB. */
function gigabytes(n: number): string {
  if (n < 1024 ** 3) return `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;
  return `${(n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 0 : 1)} GB`;
}

function minutesOf(ms: number): string {
  const m = Math.floor(ms / 60000);
  return m < 1 ? 'less than a minute' : m === 1 ? '1 minute' : `${m} minutes`;
}

interface ValidationResult {
  valid: boolean;
  metadata: {
    version: string;
    timestamp: string | null;
    generatedBy: string;
    tableCount: number | null;
    checksum: string;
    /** json | bak | sql | csv | dump (absent in old answers). */
    format?: string;
  };
  tableSummary: Record<string, number>;
  checksumValid: boolean;
  checksumSupported?: boolean;
  /** null = not counted (a database dump holds no row counts). */
  totalRecords: number | null;
  auditChain?: ChainReport | null;
}

const TABLE_LABELS: Record<string, string> = {
  users: 'Users',
  roles: 'Roles',
  systemConfig: 'System Config',
  auditTrail: 'Audit Trail',
  notifications: 'Notifications',
  passwordHistory: 'Password History',
  sessions: 'Sessions',
  fieldIdConfig: 'Field ID Config',
  userConfigs: 'User Configs',
  roleConfigs: 'Role Configs',
  passwordResetRequests: 'Password Reset Requests',
};

type BackupFormat = 'dump' | 'json' | 'sql' | 'csv' | 'bak';

const FORMAT_OPTIONS: { value: BackupFormat; label: string; description: string; icon: string; ext: string; color: string }[] = [
  {
    value: 'dump',
    label: 'DUMP',
    description: 'Full backup — schema AND data (pg_dump archive). The only format that can rebuild the database from nothing, and the only one pgAdmin\'s Restore accepts. Recommended.',
    icon: 'PG',
    ext: '.dump',
    color: 'from-emerald-500 to-emerald-600',
  },
  {
    value: 'json',
    label: 'JSON',
    description: 'Data only, with checksum verification. Restorable via this application into an already-migrated database.',
    icon: '{ }',
    ext: '.json',
    color: 'from-brand-600 to-brand-700',
  },
  {
    value: 'bak',
    label: 'BAK',
    description: 'Data only, gzip-compressed. Smallest file, restorable via this application.',
    icon: 'BAK',
    ext: '.bak',
    color: 'from-brand-600 to-brand-700',
  },
  {
    value: 'sql',
    label: 'SQL',
    description: 'PostgreSQL INSERT statements. Can be restored via psql or any SQL client.',
    icon: 'SQL',
    ext: '.sql',
    color: 'from-emerald-500 to-emerald-600',
  },
  {
    value: 'csv',
    label: 'CSV (ZIP)',
    description: 'ZIP archive of CSV files, one per table. Ideal for Excel or data analysis.',
    icon: 'CSV',
    ext: '.zip',
    color: 'from-amber-500 to-orange-600',
  },
];

export function BackupRestorePage() {
  // 2026-05-26 permission-leak fix (audit task #12): the route is gated
  // by CONFIG_READ which intentionally allows read-only config viewers.
  // Pre-fix this page exposed Download (full DB dump) and Restore
  // (overwrite every table) buttons to anyone who could reach the
  // route. Backend RBAC stopped the actual write on Restore, but the
  // UI surface contradicted the role intent and a curious operator
  // could trigger BACKUP_EXPORT (which IS suffix-covered by
  // BACKUP_MANAGE per packages/shared/src/types/permissions.ts) by
  // chaining their CONFIG_READ token with a manual API call.
  const { user, logout } = useAuth();
  const perms: string[] = (user?.permissions as string[] | undefined) ?? [];
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const canExport = isSuperAdmin || perms.includes('BACKUP_MANAGE') || perms.includes('BACKUP_EXPORT');
  // BACKUP_RESTORE is intentionally NOT covered by BACKUP_MANAGE suffix
  // expansion (see comment in shared types). Restore requires the
  // explicit perm — destructive enough that a SUPER_ADMIN bypass is
  // the only override.
  const canRestore = isSuperAdmin || perms.includes('BACKUP_RESTORE');
  const reauth = useReauth();
  const { formatDateTime } = useDatetimeFormat();
  // Format selection seeds from the `backup-format` config (a DEFAULT, not a
  // lock — the operator can still pick any format below). `formatTouched` stops
  // the seeding effect from yanking the radio back to the configured value if
  // the config resolves after the operator has already chosen something else.
  const { defaultFormat: configuredFormat, isLoading: formatLoading } = useBackupFormat();
  // Every role that may download sees all five formats, DUMP included, as the approved OQ script TS-01 step 12.1
  // says (operator 2026-12-14, DECISIONS #72, reversing DB-01 part 1 of 2026-12-10, when DUMP was Super Admin only).
  const formatOptions = FORMAT_OPTIONS;
  const startFormat: BackupFormat = configuredFormat;
  // Restore: a role other than Super Admin may restore only a backup this server
  // signed (JSON / BAK); the API refuses every other file for it (backup.service,
  // "Only a backup file produced by this server ..."). Offer only what will work.
  // 2026-12-17 (DECISIONS #91): the Admin may also restore a DUMP (or nightly .sql) that this server SIGNED, of any size.
  const restoreAccept = isSuperAdmin ? '.dump,.json,.bak,.sql,.zip' : '.json,.bak,.dump,.sql';
  const restoreFormatsHint = isSuperAdmin
    ? 'Supported formats: .dump (full restore), .json, .bak, .sql, .zip (CSV)'
    : 'Supported formats: .json, .bak, .dump, .sql (a backup made by this server)';
  const [selectedFormat, setSelectedFormat] = useState<BackupFormat>(startFormat);
  const [formatTouched, setFormatTouched] = useState(false);
  useEffect(() => {
    if (!formatLoading && !formatTouched) setSelectedFormat(startFormat);
  }, [startFormat, formatLoading, formatTouched]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [restoreResult, setRestoreResult] = useState<{ success: boolean; message: string } | null>(null);
  const [error, setError] = useState('');
  // Audit-chain override. `chainBlock` holds a refusal the SERVER raised (the
  // reactive path — a file that validated clean but failed at restore time);
  // `validation.auditChain` is the proactive path, surfaced before the operator
  // commits. `ackForce` is the explicit acknowledgment §11 expects before the
  // integrity check is bypassed — the backend records it as forced=true.
  const [chainBlock, setChainBlock] = useState<{ message: string; report: ChainReport | null } | null>(null);
  const [ackForce, setAckForce] = useState(false);
  // Operator 2026-12-01: a restore carries a reason (>= 5 characters after
  // trimming), recorded on the BACKUP_RESTORED audit row. RESTORE_BACKUP asks the
  // password UP FRONT (PROMPT_UP_FRONT, hooks/use-reauth.ts), so the reason is
  // typed in the confirm dialog BEFORE the prompt opens, and "Restore Database"
  // stays disabled until it meets the rule.
  const [restoreReason, setRestoreReason] = useState('');
  // Large backups (over 100 MB, DECISIONS #91): uploaded in pieces, checked on the server, restored by the server tool
  // with the application stopped. `largeWait` = waiting for the result of a restore this page started.
  const [large, setLarge] = useState<LargeUploadView | null>(null);
  const [largeProgress, setLargeProgress] = useState<{ sent: number; total: number; phase: 'uploading' | 'checking'; step?: string | null } | null>(null);
  const [largeWait, setLargeWait] = useState<{ restoreId: string; state: RestoreOutcomeState | 'server-down'; elapsedMs: number } | null>(null);
  // The server tool refused a restore for audit-trail problems this server did not have (status `refusal`): the kept
  // upload is offered again with "Restore anyway". Reset with every new file.
  const [largeRefusedForAnomalies, setLargeRefusedForAnomalies] = useState(false);
  const largeNeedsForce = large?.check?.sameHistory === false || largeRefusedForAnomalies;
  const largeBlocked = !!large && !isSuperAdmin && large.check?.signature.state !== 'signed';
  const smallBlocked = !large && !isSuperAdmin && !!validation && ['sql', 'csv'].includes(validation.metadata.format ?? '');
  const restoreReasonOk = isRemarkValid(restoreReason, 'changeReason');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // M74: `reauth.execute` returns as soon as the password dialog opens (it does
  // not await the callback and never re-throws), so the busy flags are reset
  // from onSuccess / onError / onCancel - never synchronously after it.
  const handleExport = () => {
    setExporting(true);
    setExportError('');
    const done = () => setExporting(false);
    reauth.execute('EXPORT_BACKUP', async (password?) => {
      const token = sessionStorage.getItem('access_token');
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (password) headers['x-reauth-password'] = password;
      const response = await fetch(apiUrl(`/api/backup/export?format=${selectedFormat}`), { headers });
      if (!response.ok) {
        // Surface the server's actual reason. A bare "Export failed" hid a
        // perfectly diagnosable pg_dump error (the 2026-08-08 `invalid URI
        // query parameter: "schema"`) behind two useless words, and the
        // operator had nothing to act on or report.
        let body: any = null;
        try {
          body = await response.json();
        } catch {
          // Non-JSON body (proxy error page, truncated response) — the status
          // line below is still better than nothing.
        }
        // M74: keep the server's structured code on the thrown error. use-reauth
        // branches on `err.error` - a wrong password (REAUTH_FAILED) must keep
        // the dialog open with "Incorrect password", and a stale reauth config
        // (REAUTH_REQUIRED) must open it. A bare Error lost both.
        throw Object.assign(
          new Error(body?.message || body?.error || `Export failed (HTTP ${response.status})`),
          { error: body?.error, status: response.status },
        );
      }

      const blob = await response.blob();
      const contentDisposition = response.headers.get('Content-Disposition');
      const filenameMatch = contentDisposition?.match(/filename="(.+)"/);
      const fallbackExt = selectedFormat === 'csv' ? '.zip' : `.${selectedFormat}`;
      const filename = filenameMatch?.[1] || `digilog_backup_${new Date().toISOString().replace(/[:.]/g, '-')}${fallbackExt}`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, {
      onSuccess: done,
      onError: (err: any) => { setExportError(err.message || 'Failed to export backup'); done(); },
      onCancel: done,
    });
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setRestoreFile(file);
    setValidation(null);
    setRestoreResult(null);
    setError('');
    // A new file must never inherit the previous file's override state —
    // otherwise an acknowledgment made for one backup silently carries into
    // restoring a different one.
    setChainBlock(null);
    setAckForce(false);
    setRestoreReason('');
    setLarge(null);
    setLargeRefusedForAnomalies(false);

    // Over 100 MB, or a pg_dump script of any size: the same section, the large way (pieces, then the server's
    // check). DECISIONS #91.
    if (await goesTheLargeWay(file)) {
      setValidating(true);
      try {
        const v = await uploadLargeBackup(file, (sent, total, phase, step) => setLargeProgress({ sent, total, phase, step }));
        if (v.state === 'checked' && v.check) {
          setLarge(v);
          setValidation(largeValidation(v));
        } else {
          setError(v.error ?? v.check?.problems.join(' ') ?? 'This file cannot be restored.');
        }
      } catch (err) {
        setError((err as Error).message || 'Failed to upload the backup file');
      } finally {
        setValidating(false);
        setLargeProgress(null);
      }
      return;
    }

    setValidating(true);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const token = sessionStorage.getItem('access_token');
      const response = await fetch(apiUrl('/api/backup/validate'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });

      const result = await response.json();
      if (response.ok) {
        setValidation(result);
      } else {
        setError(result.message || 'Validation failed');
      }
    } catch {
      setError('Failed to validate backup file');
    } finally {
      setValidating(false);
    }
  };

  // The chain report in play: a server refusal takes precedence over the
  // proactive validate-step report (it is the more recent, authoritative word).
  const chainReport: ChainReport | null = chainBlock?.report ?? validation?.auditChain ?? null;
  const chainAnomalies = chainReport ? chainProblemCount(chainReport) : 0;

  const handleRestore = (force = false) => {
    if (!restoreFile) return;
    // Read BEFORE execute: the callback must not depend on dialog state.
    const reason = restoreReason.trim();
    if (!isRemarkValid(reason, 'changeReason')) return;
    setRestoring(true);
    setError('');
    setConfirmRestore(false);
    const done = () => setRestoring(false);
    if (large) {
      // The request only: the server tool restores with the application stopped; the effect below waits for it.
      const uploadId = large.id;
      reauth.execute('RESTORE_BACKUP', async (password?) => {
        try {
          const r = await startLargeRestore(uploadId, reason, force, password);
          // The restore ends every session: the sign-in page says why (cleared again if it is rolled back).
          sessionStorage.setItem('digilog_login_notice', 'restore');
          setLargeWait({ restoreId: r.restoreId, state: 'queued', elapsedMs: 0 });
        } catch (err) {
          const e = err as LargeBackupError;
          throw Object.assign(new Error(e.message), { error: e.code, status: e.status });
        }
      }, {
        onSuccess: done,
        onError: (err: any) => {
          setRestoreResult({ success: false, message: err?.message || 'Restore failed unexpectedly' });
          done();
        },
        onCancel: done,
      });
      return;
    }
    reauth.execute('RESTORE_BACKUP', async (password?) => {
      const formData = new FormData();
      // The text fields go BEFORE the file part: the server reads them from
      // `file.fields`, which holds only the fields that precede the file in the
      // stream (@fastify/multipart req.file()).
      formData.append('reason', reason);
      // The backend has always read this field (backup/routes.ts), but nothing
      // ever sent it — so the documented override was unreachable and an
      // operator hit an unexplained hard failure with no way forward. Only ever
      // sent after an explicit acknowledgment; audited as forced=true.
      if (force) formData.append('force', 'true');
      formData.append('file', restoreFile);

      const token = sessionStorage.getItem('access_token');
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (password) headers['x-reauth-password'] = password;
      const response = await fetch(apiUrl('/api/backup/restore'), {
        method: 'POST',
        headers,
        body: formData,
      });

      const result: any = await response.json().catch(() => ({}));
      if (!response.ok) {
        // M74: a refused restore used to RETURN normally, so the re-auth flow
        // counted it as a success and a wrong password showed "Restore Failed"
        // instead of re-prompting. Throw the server's code: REAUTH_FAILED /
        // REAUTH_REQUIRED keep the password dialog open (no failure banner);
        // anything else reaches onError, which renders the banner.
        if (result.error === 'BACKUP_AUDIT_CHAIN_INVALID') {
          setChainBlock({ message: result.message, report: result.chainReport ?? null });
        }
        throw Object.assign(
          new Error(result.message || `Restore failed (HTTP ${response.status})`),
          { error: result.error, status: response.status },
        );
      }
      setChainBlock(null);
      setRestoreResult({ success: true, message: result.message });
      // A12 (2026-12-03): this session has ended too; the next request signs out
      // and lands on the sign-in page, which shows this notice.
      if (result.success) sessionStorage.setItem('digilog_login_notice', 'restore');

      if (result.success) {
        setRestoreFile(null);
        setValidation(null);
        setChainBlock(null);
        setAckForce(false);
        setRestoreReason('');
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    }, {
      onSuccess: done,
      onError: (err: any) => {
        setRestoreResult({ success: false, message: err?.message || 'Restore failed unexpectedly' });
        done();
      },
      onCancel: done,
    });
  };

  // Wait for the large restore this page started: the application is DOWN meanwhile, then back.
  const waitingFor = largeWait?.restoreId;
  useEffect(() => {
    if (!waitingFor) return;
    const ac = new AbortController();
    waitForRestoreOutcome(waitingFor, (state, elapsedMs) => setLargeWait({ restoreId: waitingFor, state, elapsedMs }), ac.signal)
      .then(async (final) => {
        if (final === 'succeeded') {
          if (restoreFile) forgetLargeUpload(restoreFile);
          setRestoreResult({ success: true, message: 'Database restored successfully' });
          setRestoreFile(null);
          setValidation(null);
          setLarge(null);
          setAckForce(false);
          setRestoreReason('');
          if (fileInputRef.current) fileInputRef.current.value = '';
        } else {
          // Rolled back: every session is still valid, nobody is signed out.
          sessionStorage.removeItem('digilog_login_notice');
          const detail = await getRestoreStatus(waitingFor).catch(() => null);
          if (detail?.refusal === 'AUDIT_ANOMALIES') setLargeRefusedForAnomalies(true);
          setRestoreResult({
            success: false,
            message: detail?.message
              ?? (final === 'rolled-back'
                ? 'The restore did not complete; the database was put back exactly as it was.'
                : 'The restore did not complete. The details are in the restore log on the server.'),
          });
        }
        setLargeWait(null);
      })
      .catch(() => undefined);
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingFor]);

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <PageHeader
        title="Backup & Restore"
        subtitle="Export or restore the entire database"
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" />}
      />

      {/* Create Backup */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-brand-600">
              <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
            </div>
            <div>
              <CardTitle>Create Backup</CardTitle>
              <CardDescription>Download a full backup of all database tables in your preferred format</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Format Selection */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <p className="text-sm font-medium text-slate-700">Select Backup Format</p>
              {/* Surfaces the `backup-format` config on the page it governs, so
                  an operator can see which format is the configured standard
                  and tell a deliberate deviation from an accidental one. */}
              <p className="text-xs text-slate-500">
                Configured default:{' '}
                <span className="font-semibold text-slate-700">
                  {FORMAT_OPTIONS.find(f => f.value === configuredFormat)?.label ?? configuredFormat.toUpperCase()}
                </span>
                {selectedFormat !== configuredFormat && (
                  <span className="ml-2 text-amber-600">(currently overridden for this export)</span>
                )}
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {formatOptions.map((fmt) => (
                <button
                  key={fmt.value}
                  type="button"
                  onClick={() => { setFormatTouched(true); setSelectedFormat(fmt.value); }}
                  className={`relative flex flex-col items-start gap-2 rounded-xl border-2 p-4 text-left transition-all ${
                    selectedFormat === fmt.value
                      ? 'border-blue-500 bg-blue-50/50 shadow-md'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:shadow-sm'
                  }`}
                >
                  {/* Selection indicator */}
                  <div className={`absolute top-3 right-3 w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors ${
                    selectedFormat === fmt.value ? 'border-blue-500 bg-blue-500' : 'border-slate-300'
                  }`}>
                    {selectedFormat === fmt.value && (
                      <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                      </svg>
                    )}
                  </div>
                  {/* Format icon */}
                  <div className={`px-2.5 py-1 rounded-lg bg-gradient-to-r ${fmt.color} text-white text-xs font-bold tracking-wide`}>
                    {fmt.icon}
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-slate-800">{fmt.label}</p>
                    <p className="text-xs text-slate-500 mt-0.5 leading-relaxed pr-4">{fmt.description}</p>
                  </div>
                  <span className="text-[11px] leading-4 font-mono text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded">{fmt.ext}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Download button */}
          <div className="flex items-center gap-4">
            <Button
              onClick={handleExport}
              disabled={exporting || !canExport}
              title={!canExport ? 'BACKUP_MANAGE permission required' : undefined}
              className="gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              {exporting ? 'Generating Backup...' : `Download ${FORMAT_OPTIONS.find(f => f.value === selectedFormat)?.label} Backup`}
            </Button>
            <p className="text-sm text-slate-500">
              Includes all users, roles, configuration, audit trail, templates, and hierarchy data.
            </p>
            {!canExport && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                You do not have permission to download backups. Required: BACKUP_MANAGE.
              </p>
            )}
          </div>
          {exportError && (
            <div className="mt-3 rounded-xl bg-red-50 border border-red-200 p-3 text-sm text-red-700">{exportError}</div>
          )}
        </CardContent>
      </Card>

      {/* Restore from Backup */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-gradient-to-br from-amber-500 to-orange-600">
              <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
              </svg>
            </div>
            <div>
              <CardTitle>Restore from Backup</CardTitle>
              <CardDescription>Upload a backup file to restore the database to a previous state</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* File upload area */}
          <div
            className="border-2 border-dashed border-slate-300 rounded-2xl p-8 text-center hover:border-blue-400 hover:bg-blue-50/30 transition-colors cursor-pointer"
            onClick={() => fileInputRef.current?.click()}
          >
            <input
              ref={fileInputRef}
              type="file"
              // F-06 (QA 2026-10-19): .dump is the default export format and the
              // one the help text below lists first; the picker hid it.
              accept={restoreAccept}
              onChange={handleFileSelect}
              className="hidden"
            />
            <div className="flex flex-col items-center gap-3">
              <div className="p-3 rounded-2xl bg-slate-100">
                <svg className="w-8 h-8 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-700">
                  {restoreFile ? restoreFile.name : 'Click to select backup file'}
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  {restoreFile
                    ? `${(restoreFile.size / 1024).toFixed(1)} KB`
                    : restoreFormatsHint
                  }
                </p>
              </div>
            </div>
          </div>

          {/* Validating indicator */}
          {validating && (
            <div className="flex items-center gap-3 p-4 rounded-xl bg-blue-50 border border-blue-200">
              <svg className="w-5 h-5 text-blue-500 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              <span className="text-sm text-blue-700 font-medium" data-testid="validating-text">
                {!largeProgress ? 'Validating backup file...'
                  : largeProgress.phase === 'uploading'
                    ? `Uploading the backup file: ${Math.floor((largeProgress.sent / largeProgress.total) * 100)}% (${gigabytes(largeProgress.sent)} of ${gigabytes(largeProgress.total)})`
                    : `${largeProgress.step ?? 'Checking the backup file'} on the server...`}
              </span>
            </div>
          )}

          {/* Error */}
          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 p-3 text-sm text-red-700">{error}</div>
          )}

          {/* Validation result. Three states: verified (json/bak checksum OK),
              failed (json/bak checksum mismatch), and not-applicable (SQL/CSV
              carry no independent integrity digest — showing green "VALID" there
              was a false tamper-evidence signal). */}
          {validation && (() => {
            const csState: 'ok' | 'fail' | 'na' =
              validation.checksumSupported === false ? 'na' : validation.checksumValid ? 'ok' : 'fail';
            const box = csState === 'ok' ? 'bg-emerald-50/50 border-emerald-200'
              : csState === 'fail' ? 'bg-red-50/50 border-red-200'
              : 'bg-amber-50/50 border-amber-200';
            return (
            <div className={`rounded-2xl border p-5 space-y-4 ${box}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  {csState === 'ok' ? (
                    <div className="p-2 rounded-xl bg-emerald-100">
                      <svg className="w-5 h-5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                      </svg>
                    </div>
                  ) : csState === 'fail' ? (
                    <div className="p-2 rounded-xl bg-red-100">
                      <svg className="w-5 h-5 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                      </svg>
                    </div>
                  ) : (
                    <div className="p-2 rounded-xl bg-amber-100">
                      <svg className="w-5 h-5 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                      </svg>
                    </div>
                  )}
                  <div>
                    <p className={`font-semibold ${csState === 'ok' ? 'text-emerald-800' : csState === 'fail' ? 'text-red-800' : 'text-amber-800'}`}>
                      {csState === 'ok' ? 'Backup file is valid'
                        : csState === 'fail' ? 'Backup file integrity check failed'
                        : 'Structure valid — integrity not independently verifiable'}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {csState === 'ok' ? 'Checksum verified. File has not been tampered with.'
                        : csState === 'fail' ? 'The file may be corrupted or modified. Do not restore from this file.'
                        : large
                          ? 'This file carries no signature of this server, so whether it was changed cannot be checked.'
                          : 'SQL/CSV backups carry no independent integrity digest, so tampering cannot be detected. Use a .json or .bak backup if you need a verifiable checksum.'}
                    </p>
                  </div>
                </div>
                <Badge className={csState === 'ok'
                  ? 'bg-gradient-to-r from-emerald-400 to-emerald-400 text-white border-0'
                  : csState === 'fail' ? 'bg-gradient-to-r from-red-400 to-rose-400 text-white border-0'
                  : 'bg-gradient-to-r from-amber-400 to-orange-400 text-white border-0'
                }>
                  {csState === 'ok' ? 'VALID' : csState === 'fail' ? 'INVALID' : 'NOT VERIFIED'}
                </Badge>
              </div>

              {/* Metadata */}
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-white/60 rounded-xl p-3 border border-slate-200/50">
                  <p className="text-xs text-slate-500">Backup Date</p>
                  <p className="text-sm font-semibold text-slate-800">{validation.metadata.timestamp ? formatDateTime(validation.metadata.timestamp) : 'Not recorded in the file'}</p>
                </div>
                <div className="bg-white/60 rounded-xl p-3 border border-slate-200/50">
                  <p className="text-xs text-slate-500">Created By</p>
                  <p className="text-sm font-semibold text-slate-800">{validation.metadata.generatedBy}</p>
                </div>
                <div className="bg-white/60 rounded-xl p-3 border border-slate-200/50">
                  <p className="text-xs text-slate-500">Tables</p>
                  <p className="text-sm font-semibold text-slate-800">{validation.metadata.tableCount ?? 'Not recorded in the file'}</p>
                </div>
                <div className="bg-white/60 rounded-xl p-3 border border-slate-200/50">
                  <p className="text-xs text-slate-500">Total Records</p>
                  {/* A database dump (.dump) holds no row counts in its table of contents: say so, never "0" (2026-12-03). */}
                  <p className="text-sm font-semibold text-slate-800">{validation.totalRecords == null ? 'Not counted for a database dump' : validation.totalRecords.toLocaleString()}</p>
                </div>
              </div>

              {/* Table summary - not for a database dump, which stores no counts (an empty box read as an empty file). */}
              {Object.keys(validation.tableSummary).length > 0 && (
              <div className="bg-white/60 rounded-xl border border-slate-200/50 overflow-hidden">
                <div className="px-4 py-2 bg-slate-50/80 border-b border-slate-200/50">
                  <p className="text-xs font-semibold text-slate-600">Record Counts by Table</p>
                </div>
                <div className="grid grid-cols-2 gap-px bg-slate-200/30">
                  {Object.entries(validation.tableSummary).map(([key, count]) => (
                    <div key={key} className="bg-white px-4 py-2 flex items-center justify-between">
                      <span className="text-sm text-slate-600">{TABLE_LABELS[key] || key}</span>
                      <span className="text-sm font-semibold text-slate-800">{count.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              </div>
              )}

              {/* Audit-chain integrity (21 CFR §11). Separate from the file
                  checksum above: this walks the hash chain of the audit_trail
                  rows INSIDE the backup. Shown before the operator commits, so
                  a refusal at restore time is never a surprise. */}
              {(() => {
                const chain = chainBlock?.report ?? validation.auditChain;
                if (!chain) return null;
                const anomalies = chainProblemCount(chain);
                return (
                  <div className={`rounded-xl border overflow-hidden ${anomalies > 0 ? 'border-amber-200' : 'border-slate-200/50'}`}>
                    <div className={`px-4 py-2 border-b flex items-center justify-between ${anomalies > 0 ? 'bg-amber-50 border-amber-200' : 'bg-slate-50/80 border-slate-200/50'}`}>
                      <p className="text-xs font-semibold text-slate-600">Audit Trail Integrity</p>
                      <Badge className={anomalies > 0
                        ? 'bg-gradient-to-r from-amber-400 to-orange-400 text-white border-0'
                        : 'bg-gradient-to-r from-emerald-400 to-emerald-400 text-white border-0'}>
                        {anomalies > 0 ? 'ANOMALIES FOUND' : 'CHAIN INTACT'}
                      </Badge>
                    </div>
                    <div className="bg-white px-4 py-3 space-y-2">
                      <div className="grid grid-cols-3 gap-3">
                        <div>
                          <p className="text-xs text-slate-500">Audit Rows</p>
                          <p className="text-sm font-semibold text-slate-800">{chain.totalRows.toLocaleString()}</p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500">Checksum Mismatches</p>
                          <p className={`text-sm font-semibold ${chain.checksumFailures > 0 ? 'text-amber-700' : 'text-slate-800'}`}>
                            {chain.checksumFailures.toLocaleString()}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500">Broken Links</p>
                          <p className={`text-sm font-semibold ${chain.linkFailures > 0 ? 'text-amber-700' : 'text-slate-800'}`}>
                            {chain.linkFailures.toLocaleString()}
                          </p>
                        </div>
                      </div>
                      {(chain.changedRecords ?? 0) > 0 && (
                        <p className="text-sm text-amber-700">
                          {chain.changedRecords!.toLocaleString()} audit record(s) in this file differ from the same
                          record on this server.
                        </p>
                      )}
                      {(chain.unchainedRows ?? 0) > 0 && (
                        <p className="text-sm text-amber-700" data-testid="chain-unchained-rows">
                          {chain.unchainedRows!.toLocaleString()} audit record(s) in this file have no chain position, so
                          they cannot be verified.
                        </p>
                      )}
                      {(chain.signatureLinkFailures ?? 0) > 0 && (
                        <p className="text-sm text-amber-700" data-testid="chain-signature-links">
                          {chain.signatureLinkFailures!.toLocaleString()} signed audit record(s) in this file do not point to
                          their own electronic signature.
                        </p>
                      )}
                      {recordedChangesNote(chain) && (
                        <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2" data-testid="chain-recorded-changes">
                          {recordedChangesNote(chain)}
                        </p>
                      )}
                      {anomalies > 0 && (
                        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                          These rows cannot be proven intact. That may mean the file was altered — or that
                          the rows already failed verification in the source database when the backup was
                          taken (an audit record changed or deleted without a record of it breaks the chain).
                          Restoring is still permitted, and the override is recorded in the audit trail.
                        </p>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* A large backup (DECISIONS #91): whose signature, and whether its audit trail is this server's. */}
              {large?.check && (
                <div className="rounded-xl border border-slate-200/50 bg-white px-4 py-3 space-y-1 text-sm" data-testid="large-backup-check">
                  <p className="text-slate-700">
                    A large backup ({gigabytes(large.size)}). It is restored on the server: the application stops for everyone
                    from the moment you confirm until the restore ends, then starts again by itself.
                  </p>
                  <p className={large.check.signature.state === 'signed' ? 'text-emerald-700' : 'text-amber-700'}>
                    {large.check.signature.state === 'signed'
                      ? 'Signed by this server.'
                      : `Not signed by this server: ${large.check.signature.reason ?? ''}${isSuperAdmin ? '' : ' Only a Super Admin can restore it.'}`}
                  </p>
                  {large.check.historyNote && (
                    <p className={largeNeedsForce ? 'text-amber-700' : 'text-slate-600'}>{large.check.historyNote}</p>
                  )}
                </div>
              )}

              {/* Restore button — 2026-05-26 gated on BACKUP_RESTORE
                  (explicit, NOT covered by BACKUP_MANAGE suffix). Available when
                  the file isn't a proven-tampered json/bak (csState 'ok' or 'na');
                  SQL/CSV ('na') has no verifiable checksum but restore() skips the
                  check for those formats, so they remain restorable as before. */}
              {/* Small files a role below Super Admin cannot restore (the app's SQL / CSV exports; the API refuses them
                  after the password): said here, before any password. A signed .json / .bak / .dump passes. */}
              {smallBlocked && (
                <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2" data-testid="restore-needs-super-admin">
                  Only a Super Admin can restore this file.
                </p>
              )}
              {csState !== 'fail' && !smallBlocked && (
                <>
                  <Button
                    onClick={() => setConfirmRestore(true)}
                    disabled={restoring || !canRestore || largeBlocked || !!largeWait}
                    title={!canRestore ? 'BACKUP_RESTORE permission required' : largeBlocked ? 'Only a Super Admin can restore a file this server did not sign' : undefined}
                    className="w-full gap-2 bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 shadow-lg disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                    Restore Database from This Backup
                  </Button>
                  {!canRestore && (
                    <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-2">
                      You do not have permission to restore from a backup. Required: BACKUP_RESTORE.
                    </p>
                  )}
                </>
              )}
            </div>
            );
          })()}

          {/* A large restore under way (the application is stopped meanwhile). */}
          {largeWait && (
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 space-y-1" data-testid="large-restore-waiting">
              <p className="font-semibold text-sm text-blue-800">Restore in progress</p>
              <p className="text-sm text-blue-700">
                {largeWait.state === 'server-down'
                  ? 'The application is stopped while the database is restored.'
                  : 'The restore is starting: the application stops in a few seconds.'}{' '}
                It starts again by itself when the restore ends. Keep this page open: it shows the result.
              </p>
              <p className="text-xs text-blue-600">Waiting for {minutesOf(largeWait.elapsedMs)}.</p>
            </div>
          )}

          {/* Restore result */}
          {restoreResult && (
            <div className={`rounded-xl border p-4 flex items-start gap-3 ${restoreResult.success ? 'bg-emerald-50 border-emerald-200' : 'bg-red-50 border-red-200'}`}>
              {restoreResult.success ? (
                <svg className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              ) : (
                <svg className="w-5 h-5 text-red-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              )}
              <div>
                <p className={`font-semibold text-sm ${restoreResult.success ? 'text-emerald-800' : 'text-red-800'}`}>
                  {restoreResult.success ? 'Restore Successful' : 'Restore Failed'}
                </p>
                <p className={`text-sm mt-1 ${restoreResult.success ? 'text-emerald-700' : 'text-red-700'}`}>
                  {restoreResult.message}
                </p>
                {restoreResult.success && (
                  /* A12 (2026-12-03): a restore ends every session, this one included. */
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    <p className="text-xs text-emerald-700" data-testid="restore-signed-out">
                      Everyone has been signed out, including you. Sign in again to continue.
                    </p>
                    <Button size="sm" variant="outline" onClick={() => { void logout(); }}>Sign in again</Button>
                  </div>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Restore Confirmation Dialog */}
      <Dialog open={confirmRestore} onClose={() => setConfirmRestore(false)}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-amber-100">
              <svg className="w-5 h-5 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
            </div>
            Confirm Database Restore
          </DialogTitle>
        </DialogHeader>
        <div className="py-4">
          <div className="flex items-start gap-3 p-4 rounded-xl bg-red-50 border border-red-200">
            <svg className="w-5 h-5 text-red-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <div className="text-sm text-red-700">
              <p className="font-semibold">Warning: This will replace ALL existing data!</p>
              <p className="mt-2">This action will:</p>
              <ul className="list-disc list-inside mt-1 space-y-1">
                <li>Delete all current data from all tables</li>
                <li>Restore data from the backup file</li>
                <li>Terminate all active sessions</li>
                <li>Require you to log in again</li>
                {large && <li>Stop the application for everyone until the restore ends (it starts again by itself)</li>}
              </ul>
              <p className="mt-2 font-semibold">This action cannot be undone. Make sure you have a current backup before proceeding.</p>
            </div>
          </div>
          {validation && (
            <div className="mt-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
              <p className="text-sm text-slate-600">
                Restoring backup from <strong>{validation.metadata.timestamp ? formatDateTime(validation.metadata.timestamp) : 'an unrecorded date'}</strong> created by <strong>{validation.metadata.generatedBy}</strong>
              </p>
              <p className="text-xs text-slate-500 mt-1">{validation.totalRecords == null
                ? (validation.metadata.tableCount == null ? 'A database dump: its tables and records are loaded by the database tool.' : `A database dump of ${validation.metadata.tableCount} tables (record counts are not stored in a dump).`)
                : `${validation.totalRecords.toLocaleString()} total records across ${validation.metadata.tableCount} tables`}</p>
            </div>
          )}

          {/* Audit-chain override acknowledgment. Bypassing the §11 integrity
              check is a deliberate, recorded act — so it needs its own explicit
              consent, not the generic "replace all data" warning above. */}
          {chainAnomalies > 0 && (
            <div className="mt-4 p-4 rounded-xl bg-amber-50 border border-amber-200">
              <p className="text-sm font-semibold text-amber-800">Audit trail integrity could not be verified</p>
              <p className="text-sm text-amber-700 mt-1">
                {chainReport && chainReport.checksumFailures + chainReport.linkFailures > 0 && (
                  <>
                    {(chainReport.checksumFailures + chainReport.linkFailures).toLocaleString()} of {chainReport.totalRows.toLocaleString()} audit
                    rows in this backup do not verify
                    {chainReport.linkFailures > 0
                      ? ` (${chainReport.checksumFailures.toLocaleString()} checksum mismatches, ${chainReport.linkFailures.toLocaleString()} broken chain links)`
                      : ''}
                    .{' '}
                  </>
                )}
                {(chainReport?.changedRecords ?? 0) > 0 && (
                  <>
                    {chainReport!.changedRecords!.toLocaleString()} audit record(s) in this backup differ from the same record
                    on this server (changed here without a recorded redaction or Super Admin edit, or changed in the
                    file).{' '}
                  </>
                )}
                {(chainReport?.unchainedRows ?? 0) > 0 && (
                  <>
                    {chainReport!.unchainedRows!.toLocaleString()} audit record(s) in this backup have no chain position and
                    cannot be verified.{' '}
                  </>
                )}
                {(chainReport?.signatureLinkFailures ?? 0) > 0 && (
                  <>
                    {chainReport!.signatureLinkFailures!.toLocaleString()} signed audit record(s) in this backup do not point
                    to their own electronic signature.{' '}
                  </>
                )}
                Proceeding restores that history as-is and is recorded as an override in the audit trail.
              </p>
              <label className="flex items-start gap-2 mt-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ackForce}
                  onChange={(e) => setAckForce(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-amber-300 text-amber-600 focus:ring-brand-600/15"
                />
                <span className="text-sm text-amber-800">
                  I have reviewed this and accept restoring audit history that cannot be proven intact.
                </span>
              </label>
            </div>
          )}

          {/* A large backup whose audit trail is not this server's (another system, or this trail was replaced). */}
          {largeNeedsForce && (
            <div className="mt-4 p-4 rounded-xl bg-amber-50 border border-amber-200" data-testid="large-history-warning">
              <p className="text-sm font-semibold text-amber-800">
                {largeRefusedForAnomalies ? 'The last attempt found audit-trail problems this server did not have' : "The backup's audit trail is not this server's"}
              </p>
              <p className="text-sm text-amber-700 mt-1">
                {largeRefusedForAnomalies ? 'The restore was put back; the problems are listed in the restore log on the server.' : large?.check?.historyNote}{' '}
                Proceeding is recorded as an override in the audit trail.
              </p>
              <label className="flex items-start gap-2 mt-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ackForce}
                  onChange={(e) => setAckForce(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-amber-300 text-amber-600 focus:ring-brand-600/15"
                />
                <span className="text-sm text-amber-800">
                  I have reviewed this and accept restoring audit history that is not this server's.
                </span>
              </label>
            </div>
          )}

          <RemarksField
            value={restoreReason}
            onChange={setRestoreReason}
            label="Reason for this restore"
            kind="changeReason"
            danger
            placeholder="Why is the database being restored from this backup?"
            hint="Recorded on the restore's audit trail entry."
            testId="restore-reason"
            className="mt-4"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirmRestore(false)}>Cancel</Button>
          <Button
            variant="destructive"
            onClick={() => handleRestore(chainAnomalies > 0 || largeNeedsForce)}
            disabled={restoring || !canRestore || ((chainAnomalies > 0 || largeNeedsForce) && !ackForce) || !restoreReasonOk}
            title={
              !canRestore
                ? 'BACKUP_RESTORE permission required'
                : (chainAnomalies > 0 || largeNeedsForce) && !ackForce
                  ? 'Acknowledge the audit-integrity warning to continue'
                  : !restoreReasonOk
                    ? 'Enter the reason for this restore to continue'
                    : undefined
            }
            className="bg-gradient-to-r from-red-500 to-rose-500 hover:from-red-600 hover:to-rose-600 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {restoring ? 'Restoring...' : chainAnomalies > 0 || largeNeedsForce ? 'Restore Anyway (Override)' : 'Restore Database'}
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
        actionLabel={reauth.pendingActionLabel ?? 'Backup Action'}
      />
    </div>
  );
}
