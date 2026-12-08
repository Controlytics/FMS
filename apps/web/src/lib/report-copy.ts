import { apiUrl } from './url-utils';

/**
 * The server keeps a copy of every report a user downloads (operator 2026-12-08):
 * REPORT_COPY_DIR\<report type>\ on the server (D:\FMS-reports on an install),
 * never deleted.
 *
 * Reports are built here, in the browser, so the browser sends the server the
 * SAME bytes it saved for the user: one Blob, downloaded and uploaded. A failed
 * copy never takes the file away from the user (operator: "allow with a warning"):
 * it shows "Server copy not saved" and the server logs why.
 *
 * Every report save takes a `ServerCopy` as a REQUIRED argument (`report.save`,
 * `exportToExcel`, `downloadReportFile`), so a new export that forgets the copy
 * does not compile.
 */
export interface ServerCopy {
  /** Send the file the user just saved to the server's copy folder. Never throws. */
  keepCopy: (file: Blob, part?: number) => Promise<void>;
}

type Warn = (title: string, message: string) => void;

const COPY_NOT_SAVED = 'Server copy not saved';

function token(): string {
  return sessionStorage.getItem('access_token') ?? '';
}

/** POST the file; resolves to the server's refusal text, or null when it was kept. */
async function postCopy(path: string, fields: Record<string, string>, file: Blob, fileName: string): Promise<string | null> {
  try {
    const form = new FormData();
    // Fields BEFORE the file: the server parses only the fields that precede it.
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append('file', file, fileName);
    const res = await fetch(apiUrl(path), { method: 'POST', headers: { Authorization: `Bearer ${token()}` }, body: form });
    if (res.ok) return null;
    const body = await res.json().catch(() => ({}));
    return body?.message ?? `The server answered ${res.status}.`;
  } catch (e: any) {
    return e?.message ? `The server could not be reached (${e.message}).` : 'The server could not be reached.';
  }
}

/**
 * The copy of a signed report export: `exportId` is the REPORT_GENERATED row the
 * export just wrote (`POST /api/audit/report-export-log`). No exportId = the
 * export could not be recorded (offline tablet): the "Not recorded in audit trail"
 * warning already said the server has no record, so nothing more is shown.
 */
export function exportCopy(exportId: string | undefined, warn: Warn): ServerCopy {
  return {
    keepCopy: async (file, part) => {
      if (!exportId) return;
      const fields: Record<string, string> = { exportId };
      if (part && part > 1) fields.part = String(part);
      const refusal = await postCopy('/api/audit/report-copy', fields, file, 'report');
      if (refusal) warn(COPY_NOT_SAVED, `You have the file, but the server did not keep its copy: ${refusal}`);
    },
  };
}

/** The copy of a downloaded report review (`POST /api/report-reviews/:id/copy`). */
export function reviewCopy(reviewId: string, warn: Warn): ServerCopy {
  return {
    keepCopy: async (file) => {
      const refusal = await postCopy(`/api/report-reviews/${encodeURIComponent(reviewId)}/copy`, {}, file, 'review.pdf');
      if (refusal) warn(COPY_NOT_SAVED, `You have the file, but the server did not keep its copy: ${refusal}`);
    },
  };
}

/** Save a Blob as a file on the user's device (the browser's download). */
export function saveBlobAs(file: Blob, fileName: string): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked later, not at once: some browsers (and the tablet's WebView) read the
  // URL after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * The user's download AND the server's copy of the same bytes. The file is saved
 * first; the copy follows and only ever warns.
 */
export async function downloadReportFile(file: Blob, fileName: string, copy: ServerCopy, part?: number): Promise<void> {
  saveBlobAs(file, fileName);
  await copy.keepCopy(file, part);
}
