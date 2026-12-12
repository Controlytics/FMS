// Single source of truth for the API base URL. On the desktop browser this is
// '' (same-origin). On the Capacitor tablet it is the runtime address the
// operator set on the Server Address screen (persisted in localStorage, which
// persists across launches in the Android WebView). See EXE-PACKAGING-PLAN §13.
const STORAGE_KEY = 'digilog.serverUrl';

/**
 * FE-01 (security assessment 2026-12-10): the tablet talks to its server over
 * https ONLY. Passwords travel at sign-in and at every signature; over plain http
 * anyone on the network reads them, and anyone holding the tablet could point it
 * at a machine of their own. The APK also refuses cleartext itself
 * (network_security_config.xml), so an http address could never work anyway.
 */
export function isHttpsAddress(value: string | null | undefined): boolean {
  return /^https:\/\/.+/i.test((value ?? '').trim());
}

export function normalizeServerUrl(raw: string): string {
  const t = (raw ?? '').trim().replace(/\/+$/, '');
  if (/^http:\/\//i.test(t)) {
    throw new Error('The tablet connects only over https. Enter the address starting with https://, e.g. https://192.168.1.55:3000');
  }
  if (!isHttpsAddress(t)) {
    throw new Error('Enter a full address, e.g. https://192.168.1.55:3000');
  }
  return t;
}

/** The saved Server Address; an http one saved by an older version is not used (FE-01). */
function storedServerUrl(): string | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored && isHttpsAddress(stored) ? stored : null;
  } catch { return null; /* localStorage unavailable */ }
}

export function getApiBase(): string {
  const stored = storedServerUrl();
  if (stored) return stored;
  // Every source is https-only (FE-01): with none, the tablet opens the Server
  // Address screen (main.tsx) instead of quietly using an http address.
  const w = (window as any).__API_BASE__;
  if (w && isHttpsAddress(w)) return w;
  const env = (import.meta as any).env?.VITE_API_URL;
  if (env && isHttpsAddress(env)) return env;
  return '';
}

export function setApiBase(url: string): string {
  const norm = normalizeServerUrl(url);
  try { localStorage.setItem(STORAGE_KEY, norm); } catch { /* ignore */ }
  (window as any).__API_BASE__ = norm;
  return norm;
}

export function clearApiBase(): void {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  delete (window as any).__API_BASE__;
}

// Call once at boot, before any module reads the base, so synchronous reads of
// window.__API_BASE__ (existing precedent) see the persisted value.
export function initApiBaseFromStorage(): void {
  const stored = storedServerUrl();
  if (stored && !(window as any).__API_BASE__) (window as any).__API_BASE__ = stored;
}
