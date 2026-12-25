/**
 * connectivity.ts — single source of truth for "are we online?"
 *
 * Why not navigator.onLine alone? On Capacitor Android WebViews navigator.onLine
 * routinely lies — it stays "false" after WiFi reconnects until a user interaction,
 * or stays "true" when the device is on a captive portal that has no actual
 * server reachability. This module fans out three signals:
 *
 *   1. Capacitor Network plugin — true OS-level connectivity events on tablet
 *   2. navigator.onLine + window online/offline events — fallback on web
 *   3. /api/health probe every 15s + on visibilitychange — verifies our server
 *      is actually reachable, not just "the device says it has network"
 *
 * Callers subscribe via onConnectivityChange(cb) and read isOnline() for sync state.
 */

import {
  CONNECTIVITY_PROBE_TIMEOUT_MS,
  CONNECTIVITY_POLL_INTERVAL_MS,
} from './timing-constants';
import { getApiBase } from './api-base';
import { maybeDiscoverServer, rememberServerId, resetDiscoveryBackoff } from './server-discovery';

let cachedOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
const listeners = new Set<(online: boolean) => void>();

function notify(next: boolean) {
  if (next === cachedOnline) return;
  cachedOnline = next;
  for (const cb of listeners) cb(next);
}

/** Current best-effort online status. Synchronous read; updated by background probes. */
export function isOnline(): boolean {
  return cachedOnline;
}

/**
 * Subscribe to connectivity changes. Returns an unsubscribe function.
 * The callback is NOT invoked immediately with the current state — call isOnline()
 * for the initial value if you need it on mount.
 */
export function onConnectivityChange(cb: (online: boolean) => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/**
 * Internal: probe the server with a short timeout. Used by the periodic poll
 * and by the visibilitychange handler.
 */
async function probeServer(): Promise<boolean> {
  const baseUrl = getApiBase();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONNECTIVITY_PROBE_TIMEOUT_MS);
  try {
    const r = await fetch(`${baseUrl}/api/health`, { method: 'GET', signal: controller.signal });
    // Apply the < 500 rule via the helper so a Vite dev-proxy 500 (or any
    // reverse-proxy "upstream unreachable" response) does NOT mark contact.
    // Without this, the hard-cutoff would never trip in dev because the
    // 15s probe would keep resetting the timer on every Vite proxy error.
    const { markServerContactFromResponse } = await import('./server-contact');
    markServerContactFromResponse(r);
    if (r.ok) {
      // Remember which install this is, so the tablet can find the SAME server
      // again after a DHCP address change (server-discovery.ts).
      try { rememberServerId((await r.json())?.serverId); } catch { /* non-JSON body: nothing to remember */ }
    }
    return r.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The device says "no network": ask OUR server before showing offline (2026-12-25).
 * The plugin's `connected` means Android has confirmed INTERNET access
 * (NET_CAPABILITY_VALIDATED), so on a plant Wi-Fi without internet it is false on
 * every event, and plugging in the RFID reader pauses / resumes the app, which
 * sends one. The app went offline for up to a poll while its server answered.
 * With the network really gone (`connectionType: 'none'`, or the browser's
 * `offline`) the probe fails at once and offline shows at once.
 */
let checkingDown = false;
let checkDownAgain = false;
async function onDeviceSaysDown(): Promise<void> {
  if (checkingDown) { checkDownAgain = true; return; }
  checkingDown = true;
  try {
    do {
      checkDownAgain = false;
      const ups = upSignals;
      const reachable = await probeServer();
      if (reachable) notify(true);
      else if (ups === upSignals) notify(false); // nothing said "up" while we asked
    } while (checkDownAgain);
  } finally {
    checkingDown = false;
  }
}
/** Counts every "up" signal (device or probe), so a late failed probe cannot undo a newer one. */
let upSignals = 0;
function deviceSaysUp() { upSignals += 1; notify(true); }

/**
 * On a network, but Android has not confirmed internet: the plant Wi-Fi's normal
 * state, never a reason to go offline (one slow probe would flash it); the poll's
 * two failures decide that. While offline it is a reason to look again at once.
 */
let checkingLan = false;
async function deviceSaysOnLan(): Promise<void> {
  upSignals += 1; // the network is back: a failed check of an earlier loss is out of date
  if (cachedOnline || checkingLan) return;
  checkingLan = true;
  try {
    if (await probeServer()) deviceSaysUp();
  } finally {
    checkingLan = false;
  }
}

function onNetworkStatus(s: { connected: boolean; connectionType?: string }): Promise<void> {
  if (s.connected) { deviceSaysUp(); return Promise.resolve(); }
  return s.connectionType && s.connectionType !== 'none' ? deviceSaysOnLan() : onDeviceSaysDown();
}

let started = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let visListener: (() => void) | null = null;
let onlineListener: (() => void) | null = null;
let offlineListener: (() => void) | null = null;
let capUnsub: (() => void) | null = null;

/**
 * Start the connectivity engine. Idempotent — call as many times as you want.
 * Should be invoked once at app boot (e.g. inside useOffline()'s mount effect).
 */
export async function startConnectivityEngine(): Promise<void> {
  if (started) return;
  started = true;

  // 1. Capacitor Network plugin (tablet) — try to load it dynamically so the
  // bundle still works on plain web builds where the plugin doesn't exist.
  try {
    const mod = await import('@capacitor/network');
    await onNetworkStatus(await mod.Network.getStatus());
    const handler = await mod.Network.addListener('networkStatusChange', (s) => {
      void onNetworkStatus(s);
    });
    capUnsub = () => { try { (handler as any)?.remove?.(); } catch { /* ignore */ } };
  } catch {
    // Plugin not available (web build) — fall back to navigator.onLine
  }

  // 2. Browser online/offline events — works on web; benign on Capacitor too
  if (typeof window !== 'undefined') {
    onlineListener = deviceSaysUp;
    offlineListener = () => { void onDeviceSaysDown(); };
    window.addEventListener('online', onlineListener);
    window.addEventListener('offline', offlineListener);
  }

  // 3. Periodic /api/health probe — the truth-teller. notify() dedupes so this
  // is cheap even at 15s cadence.
  //
  // 2026-06-09: debounce the OFFLINE flip. A single failed probe (a transient
  // timeout, a momentarily slow HTTPS response on the tablet, one dropped
  // packet) used to flip the whole UI to "offline" and then recover on the next
  // 15s poll — the flapping operators reported. Now a successful probe restores
  // online immediately, but it takes PROBE_FAILURES_BEFORE_OFFLINE consecutive
  // failures (~30s of genuine unreachability) before we declare offline.
  const PROBE_FAILURES_BEFORE_OFFLINE = 2;
  let consecutiveProbeFailures = 0;
  const tick = async () => {
    const reachable = await probeServer();
    if (reachable) {
      consecutiveProbeFailures = 0;
      resetDiscoveryBackoff();
      deviceSaysUp();
    } else {
      consecutiveProbeFailures += 1;
      if (consecutiveProbeFailures >= PROBE_FAILURES_BEFORE_OFFLINE) notify(false);
      // else: keep the current state — don't flap offline on one transient miss.

      // 2026-10-10: the server may have moved (DHCP). Tablet-only, backed off,
      // and a no-op until enough failures — see server-discovery.ts. A found
      // server is re-probed at once so the app comes back online without
      // waiting for the next poll.
      maybeDiscoverServer(consecutiveProbeFailures).then(
        (moved) => { if (moved) void tick(); },
        (err) => console.warn('[server-discovery] scan failed:', err?.message ?? err),
      );
    }
  };
  await tick();
  pollTimer = setInterval(tick, CONNECTIVITY_POLL_INTERVAL_MS);

  // 4. Re-probe immediately when the tab/app becomes visible again — covers
  // the common "operator unlocks the tablet" case where Capacitor's network
  // event may have missed a transition.
  if (typeof document !== 'undefined') {
    visListener = () => { if (document.visibilityState === 'visible') tick(); };
    document.addEventListener('visibilitychange', visListener);
  }
}
