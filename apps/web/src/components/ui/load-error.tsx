import { isNetworkFailure } from '@/lib/network-error';
import { cn } from '@/lib/cn';

/**
 * A list that FAILED to load (2026-12-02, F-07).
 *
 * Pages that never read SWR's `error` rendered their empty state on any failure:
 * the Audit Trail said "No audit records found", My Tasks "0 Due", Notifications
 * "All caught up!", the Replacement List "0 Total Replacements". A network
 * failure showed nothing else at all, a 503 only a short toast, and a 403 not
 * even that (the global SWR handler stays silent for 401 / 403 / offline). An
 * inspector reading "no records" when the read failed is reading a false record.
 *
 * The rule, the one `cleaning-cycles/history.tsx` (M63) already used:
 *   - show this panel when there is an error and NOTHING to show
 *     (`loadFailure(error, data)`); a failed background refresh of a list that
 *     already holds rows keeps showing those rows;
 *   - never the empty state, and never a 0 in a count tile, for a failed read;
 *   - Retry re-runs the request, except for a 403 (retrying cannot grant access).
 */

/** The error to show, or undefined: only when the read failed AND nothing loaded. */
export function loadFailure(error: unknown, data: unknown): Error | undefined {
  // SWR's error is whatever the fetcher threw; api-client always throws an Error.
  return error && data === undefined ? (error as Error) : undefined;
}

/** One SWR read a form depends on (`useSWR`'s data / error / mutate). */
export interface FormFeed {
  data: unknown;
  error?: unknown;
  mutate?: () => unknown;
}

/**
 * The gate of a SETTINGS FORM (2026-12-02). A form seeds its fields from the
 * saved settings; before they arrive, or when the read failed, it holds the
 * page's built-in DEFAULTS. Config pages showed those defaults on a failed load
 * with Save enabled, so one click wrote the defaults over the real settings.
 *
 *   - `failed`: the first feed whose read failed with nothing loaded; render
 *     `<LoadError>` (with `retry`) INSTEAD of the form;
 *   - `ready`: every feed has its data; Save is enabled only when ready (it was
 *     enabled while loading too, the same overwrite one second earlier);
 *   - `retry`: re-reads every feed that has no data.
 */
export function formLoadGate(feeds: FormFeed[]): { failed: Error | undefined; ready: boolean; retry: () => void } {
  const failed = feeds.map((f) => loadFailure(f.error, f.data)).find(Boolean);
  const ready = feeds.every((f) => f.data !== undefined);
  const retry = () => { for (const f of feeds) if (f.data === undefined) f.mutate?.(); };
  return { failed, ready, retry };
}

/**
 * The error of a failed REFRESH: the read failed but rows from an earlier read
 * are still on screen. They stay (they are real records); `StaleDataNotice`
 * says they may be out of date, for a page that polls and must not go quiet.
 */
export function refreshFailure(error: unknown, data: unknown): Error | undefined {
  return error && data !== undefined ? (error as Error) : undefined;
}

/** One sentence for the reader: refused, unreachable, or the server's own message. */
export function describeLoadError(error: unknown): string {
  const e = (error ?? {}) as { status?: unknown; message?: unknown; name?: unknown };
  if (e.status === 403) return 'You do not have permission to view this.';
  if (e.status === 401) return 'Your session has ended. Sign in again to continue.';
  // A request that never reached the server carries no HTTP status
  // (lib/network-error.ts: the same rule the SWR toast and useAuth use).
  if (isNetworkFailure(error) || (typeof e.status !== 'number' && e.name === 'TypeError')) {
    return 'The server could not be reached. Check the connection and try again.';
  }
  const message = typeof e.message === 'string' ? e.message.trim() : '';
  if (message) return message;
  return typeof e.status === 'number'
    ? `The server answered with an error (${e.status}).`
    : 'The server did not answer.';
}

export interface LoadErrorProps {
  /** The failed SWR / fetch error. */
  error: unknown;
  /** Re-run the request (SWR's `mutate`). Omitted, or a 403, = no Retry button. */
  onRetry?: () => void;
  /** What could not be loaded, e.g. "the audit trail" -> "Could not load the audit trail". */
  what?: string;
  /** Inside a table cell or a small panel: less padding. */
  compact?: boolean;
  className?: string;
}

/**
 * A non-blocking notice above a list whose latest refresh failed: the rows shown
 * are the last ones loaded (2026-12-02). Retry as on LoadError (none for a 403).
 */
export function StaleDataNotice({ error, onRetry, what, className }: Omit<LoadErrorProps, 'compact'>) {
  const forbidden = (error as { status?: unknown } | null)?.status === 403;
  return (
    <div role="status" className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-[13px] text-amber-800', className)}>
      <span className="font-semibold">{what ? `Could not refresh ${what}` : 'Could not refresh this list'}</span>
      <span>Showing the last loaded list. {describeLoadError(error)}</span>
      {onRetry && !forbidden && (
        <button type="button" onClick={() => onRetry()}
          className="ml-auto px-3 py-1 rounded-lg text-[12px] font-semibold text-white bg-brand-600 hover:bg-brand-700">
          Retry
        </button>
      )}
    </div>
  );
}

export function LoadError({ error, onRetry, what, compact = false, className }: LoadErrorProps) {
  const forbidden = (error as { status?: unknown } | null)?.status === 403;
  return (
    <div role="alert" className={cn('flex flex-col items-center justify-center gap-2 text-center px-6', compact ? 'py-8' : 'py-16', className)}>
      <span className="text-[14px] font-semibold text-red-700">{what ? `Could not load ${what}` : 'Could not load this data'}</span>
      <span className="text-[13px] text-slate-500 max-w-md">{describeLoadError(error)}</span>
      {onRetry && !forbidden && (
        <button type="button" onClick={() => onRetry()}
          className="mt-2 px-4 py-2 rounded-lg text-[13px] font-semibold text-white bg-brand-600 hover:bg-brand-700">
          Retry
        </button>
      )}
    </div>
  );
}
