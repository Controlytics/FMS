/**
 * Tablet app: the on-screen keyboard does not open while an RFID reader is
 * plugged in (operator 2026-12-25). Android counts the reader as a keyboard and
 * hides its own; only a tablet setting brings it back, which an app may not
 * change. So when a field is tapped in that situation, say so and open the
 * setting (KeyboardPlugin.java). Renders nothing in a browser.
 */
import { useEffect, useRef, useState } from 'react';

interface Status { hardKeyboard: boolean; onScreenAllowed?: boolean }
interface KeyboardStatusPlugin { status(): Promise<Status>; openSettings(): Promise<void> }

const isNative = () => !!(window as any).Capacitor?.isNativePlatform?.();
// Wrapped in an object: a Capacitor plugin proxy answers `then`, so it must never be returned from a promise.
let loading: Promise<{ plugin: KeyboardStatusPlugin }> | null = null;
const loadPlugin = () => (loading ??= import('@capacitor/core')
  .then((core) => ({ plugin: core.registerPlugin<KeyboardStatusPlugin>('KeyboardStatus') })));

const NOT_TYPED = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'image', 'hidden']);
function takesTyping(el: EventTarget | null): boolean {
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  return el instanceof HTMLInputElement && !el.readOnly && !el.disabled && !NOT_TYPED.has(el.type);
}

export function OnScreenKeyboardNotice() {
  const [status, setStatus] = useState<Status | null>(null);
  const dismissed = useRef(false);

  useEffect(() => {
    if (!isNative()) return;
    let alive = true;
    const check = async () => {
      try {
        const { plugin } = await loadPlugin();
        const s = await plugin.status();
        if (alive) setStatus(s.hardKeyboard && s.onScreenAllowed !== true && !dismissed.current ? s : null);
      } catch (err) {
        console.warn('[keyboard] could not read the keyboard status', err);
      }
    };
    const onFocus = (e: FocusEvent) => { if (takesTyping(e.target)) void check(); };
    // Back from the settings screen, or the reader was unplugged: ask again, but only to take the notice away.
    const onVisible = () => { if (document.visibilityState === 'visible' && takesTyping(document.activeElement)) void check(); else setStatus(null); };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; document.removeEventListener('focusin', onFocus); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  if (!status) return null;
  return (
    <div role="alert" className="fixed inset-x-3 top-3 z-[100] mx-auto max-w-lg rounded-xl border border-amber-300 bg-amber-50 p-3 shadow-lg">
      <p className="text-sm font-semibold text-amber-900">Keyboard not opening?</p>
      <p className="mt-0.5 text-xs text-amber-900">
        The RFID reader is connected, and Android treats it as a keyboard, so it {status.onScreenAllowed === false ? 'hides' : 'may hide'} the
        on-screen one. Open the setting and turn on &quot;Show on-screen keyboard&quot; (some tablets: &quot;Use on-screen keyboard&quot;). It is needed once per tablet.
      </p>
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" onClick={() => { dismissed.current = true; setStatus(null); }}
          className="rounded-lg px-3 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100">Not now</button>
        <button type="button" onClick={() => { loadPlugin().then(({ plugin }) => plugin.openSettings()).catch((err) => console.warn('[keyboard] could not open the settings', err)); }}
          className="rounded-lg bg-brand-600 px-3 py-2 text-xs font-semibold text-white hover:bg-brand-700">Open keyboard setting</button>
      </div>
    </div>
  );
}
