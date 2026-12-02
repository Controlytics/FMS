import { useCallback, useEffect, useRef, useState } from 'react';
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { onAhuRunning, type AhuRunningDetail, type RunningAhu } from '@/lib/ahu-running-events';
import { getAhuRunningSnapshot } from '@/lib/ahu-running-cache';
import { onSessionEnded } from '@/lib/session-events';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';

/**
 * The "AHU is ON" popup (2026-12-01, operator: "Show the popup 'AHU is ON,
 * filters fixed to AHU in area now, if you want to do any action please take
 * request for AHU off'").
 *
 * Mounted ONCE in AppLayout and ONCE in the tablet wrapper. It needs no props:
 * it listens for `lib/ahu-running-events.ts`, which the api-client fires on any
 * 409 `AHU_RUNNING` and the tablet fires on an offline refusal. So every page
 * that writes to a filter gets the same popup without wiring it.
 *
 * A batch can be refused for several AHUs, and several refusals can arrive at
 * once (a 50-tag submit): the names MERGE into the open popup instead of
 * stacking popups. Closing it clears the list. A session that ends closes it.
 */
/** The mounted instance's closer (one per shell: AppLayout, or the tablet wrapper — /m is outside AppLayout). */
let closeMounted: (() => boolean) | null = null;

/**
 * Android back (tablet wrapper): closes the popup when it is open and returns
 * true, so the back press does not also leave the view underneath it; false when
 * no popup is open or none is mounted. Same pattern as closeOpenDatePopover.
 */
export function closeAhuRunningDialog(): boolean {
  return closeMounted ? closeMounted() : false;
}

export function AhuRunningDialog() {
  const [detail, setDetail] = useState<AhuRunningDetail | null>(null);
  const openRef = useRef(false);
  openRef.current = detail !== null;
  const { formatDateTime } = useDatetimeFormat();

  // An OFFLINE refusal says when this device saved the AHU states it judged by
  // (2026-12-02): a map saved minutes ago and one saved yesterday are different
  // answers, and the operator must be able to tell. Read from the cache itself,
  // so every offline refusal (use-core, the drying panel, the tablet batch)
  // gets it without passing it along. Date AND time, in the configured format:
  // "saved 10:29" would mislead for a map saved the day before.
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const offlineOpen = detail?.offline === true;
  useEffect(() => {
    if (!offlineOpen) { setSavedAt(null); return; }
    let live = true;
    void getAhuRunningSnapshot().then((snap) => { if (live && snap?.savedAt) setSavedAt(snap.savedAt); });
    return () => { live = false; };
  }, [offlineOpen]);

  useEffect(() => onAhuRunning((next) => {
    setDetail((prev) => {
      if (!prev) return next;
      const seen = new Set(prev.ahus.map((a) => a.id));
      const merged: RunningAhu[] = [...prev.ahus, ...next.ahus.filter((a) => !seen.has(a.id))];
      return { message: prev.message, ahus: merged, offline: prev.offline || next.offline };
    });
  }), []);

  useEffect(() => onSessionEnded(() => setDetail(null)), []);

  const close = useCallback(() => setDetail(null), []);

  // Android back on the tablet (closeAhuRunningDialog below).
  useEffect(() => {
    const closer = () => {
      if (!openRef.current) return false;
      openRef.current = false;
      setDetail(null);
      return true;
    };
    closeMounted = closer;
    return () => { if (closeMounted === closer) closeMounted = null; };
  }, []);

  return (
    <Dialog open={!!detail} onClose={close} priority className="max-w-md">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600" aria-hidden="true">
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </span>
          AHU is ON
        </DialogTitle>
      </DialogHeader>
      {detail && (
        <div className="space-y-3" data-testid="ahu-running-dialog">
          <p className="text-sm text-slate-700">{detail.message}</p>
          {detail.ahus.length > 0 && (
            <div>
              <p className="text-xs font-medium text-slate-500 mb-1.5">
                {detail.ahus.length === 1 ? 'AHU switched ON' : `AHUs switched ON (${detail.ahus.length})`}
              </p>
              <ul className="flex flex-wrap gap-1.5" aria-label="AHUs that are ON">
                {detail.ahus.map((a) => (
                  <li key={a.id} className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800">
                    {a.name}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {detail.offline && (
            <p className="text-xs text-slate-500" data-testid="ahu-running-offline-note">
              {/* "Nothing was queued on this device", not "nothing was recorded"
                  (2026-12-02): a write whose link dropped mid-request may have
                  reached the server, and its message says so. */}
              {savedAt
                ? <>Offline: checked against the AHU status this device saved on {formatDateTime(savedAt)}. Nothing was queued on this device.</>
                : <>Checked against the AHU states this device last received. Nothing was queued on this device.</>}
            </p>
          )}
        </div>
      )}
      <DialogFooter>
        <Button onClick={close} className="min-h-[44px] min-w-[96px]">OK</Button>
      </DialogFooter>
    </Dialog>
  );
}
