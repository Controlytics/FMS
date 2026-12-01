/**
 * A reader burst typed into the stage REMARKS box goes to the scan instead
 * (2026-12-01).
 *
 * Why: the stage remark became mandatory (operator decision D1), so the remarks
 * box is always on screen next to the scan field. Operators type the remark and
 * then hold the tag to the reader — with the remarks box still focused. A UKB
 * reader types the tag as keystrokes into whatever has focus. The global guard
 * (`hooks/use-rfid-guard.ts`) blocks a burst from a non-RFID field only from its
 * THIRD fast key on, and never moves focus, so the tag was lost silently and its
 * first two characters stayed in the remark ("Routine washE2").
 *
 * What this does, only for keys whose target is inside `boxRef`:
 *   - a run of keys each within SPEED_MS of the previous one is watched; from its
 *     third key it is a burst — the box is put back to what it held before the
 *     run (the two leaked characters go), and every further key of the burst is
 *     swallowed here, before the global guard sees it;
 *   - the burst ends on Enter (the reader's terminator) or after END_MS of quiet;
 *     then a run that looks like a tag (>= MIN_TAG characters) is handed to
 *     `onScan` — the same path as typing into the scan field — and anything
 *     shorter is put back into the box as typed (a very fast typist, not a
 *     reader: nothing they typed is lost, which the guard alone did not manage).
 *
 * Window CAPTURE phase on purpose: it runs before the guard's document-capture
 * listener, which calls stopImmediatePropagation on a burst. Same thresholds as
 * the guard (80 ms, 3 keys).
 */
import { useEffect, useRef, type RefObject } from 'react';

export const SCAN_BURST_SPEED_MS = 80;
export const SCAN_BURST_MIN_KEYS = 3;
export const SCAN_BURST_END_MS = 150;
export const SCAN_BURST_MIN_TAG = 6;
/** A reader's Enter that arrives just after the burst was already closed. */
const LATE_ENTER_MS = 200;

export interface ScanBurstRedirectOptions {
  /** Wrapper around the remarks input(s). */
  boxRef: RefObject<HTMLElement | null>;
  /** The remark's current value (read when a run starts). */
  getRemark: () => string;
  setRemark: (value: string) => void;
  /** Receives the scanned text, exactly like the scan field's onChange. */
  onScan: (tag: string) => void;
  enabled?: boolean;
}

export function useScanBurstRedirect({ boxRef, getRemark, setRemark, onScan, enabled = true }: ScanBurstRedirectOptions): void {
  // Latest callbacks without re-binding the listener on every render.
  const cb = useRef({ getRemark, setRemark, onScan });
  cb.current = { getRemark, setRemark, onScan };

  useEffect(() => {
    if (!enabled) return;
    let lastAt = 0;
    let runKeys = 0;
    let chars = '';
    let snapshot = '';
    let inBurst = false;
    let endTimer: ReturnType<typeof setTimeout> | null = null;
    let closedAt = 0;

    const reset = () => {
      if (endTimer) clearTimeout(endTimer);
      endTimer = null;
      runKeys = 0; chars = ''; inBurst = false;
    };
    const finish = () => {
      const text = chars;
      const before = snapshot;
      reset();
      closedAt = Date.now();
      if (text.length >= SCAN_BURST_MIN_TAG) cb.current.onScan(text);
      else cb.current.setRemark(before + text);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const box = boxRef.current;
      const target = e.target as Node | null;
      if (!box || !target || !box.contains(target)) return;
      const now = Date.now();

      if (e.key === 'Enter') {
        if (inBurst || (closedAt && now - closedAt < LATE_ENTER_MS)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (inBurst) finish();
          closedAt = 0;
        }
        return;
      }
      if (!e.key || e.key.length !== 1) return;

      if (runKeys === 0 || now - lastAt > SCAN_BURST_SPEED_MS) {
        // A new run: remember the box as it is before its first key lands.
        if (inBurst) finish();
        reset();
        snapshot = cb.current.getRemark();
      }
      lastAt = now;
      runKeys += 1;
      chars += e.key;
      if (!inBurst && runKeys >= SCAN_BURST_MIN_KEYS) {
        inBurst = true;
        // The first keys of the run already landed in the box: take them back.
        cb.current.setRemark(snapshot);
      }
      if (inBurst) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (endTimer) clearTimeout(endTimer);
        endTimer = setTimeout(finish, SCAN_BURST_END_MS);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (endTimer) clearTimeout(endTimer);
    };
  }, [enabled, boxRef]);
}
