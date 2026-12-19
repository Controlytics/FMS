/**
 * Instrument auto-fetch (2026-06-13, Phase 2) — SSRF-hardened outbound fetch of
 * a single instrument reading from an admin-configured URL.
 *
 * The backend makes the outbound HTTP call (server-proxied) so URLs/secrets stay
 * off the client and the value can be audited. Because we fetch admin-typed URLs,
 * every call is hardened: scheme allowlist, DNS-resolved destination check that
 * blocks loopback / link-local (incl. cloud-metadata 169.254.169.254) /
 * unspecified addresses, no redirect-follow, a short timeout, and a response-size
 * cap. Private LAN ranges (10/8, 172.16/12, 192.168/16) are intentionally
 * ALLOWED — cleanroom instruments live on the local network.
 *
 * Contract (D2): the instrument endpoint returns `{ "value": <number> }` already
 * in the instrument's UoM. The client owns the 1-min + 1-min retry loop; each
 * call here is one quick attempt.
 */
// SAST-01: the SSRF policy now lives in lib/ssrf.ts so the notification
// channels share ONE implementation with this one. Re-exported below because
// this module was its original home.
import { checkOutboundUrl, isBlockedAddress } from '../../lib/ssrf.js';
import { pinnedFetch } from '../../lib/pinned-fetch.js';
import { redactUrlSecrets } from '../../lib/logger.js';
import { readCappedBody } from '../../lib/read-capped.js';
export { isBlockedAddress };

const TIMEOUT_MS = 5000;
const MAX_BYTES = 64 * 1024; // 64 KiB — a reading payload is tiny; anything bigger is suspect.
// The statuses fetch treats as redirects (WHATWG Fetch "redirect status").
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type ReadingObjectResult =
  /** The flat reading object, e.g. { 'ch2_pressure(bar)': 2.4, 'ch1_pressure(bar)': 0.9 } (the site gateway's keys). */
  | { ok: true; reading: Record<string, number>; fetchedAt: string }
  | { ok: false; error: string };

/**
 * SSRF-hardened GET that returns parsed JSON. Never throws.
 */
async function fetchJsonHardened(rawUrl: string | null | undefined): Promise<{ ok: true; body: any } | { ok: false; error: string }> {
  if (!rawUrl || !rawUrl.trim()) return { ok: false, error: 'No URL configured' };

  const check = await checkOutboundUrl(rawUrl);
  if (!check.ok) return { ok: false, error: check.error };
  const url = check.url;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    // SEC-14: to the address the check resolved, never a second lookup of the name.
    const res = await pinnedFetch(url, {
      method: 'GET',
      // A redirect is never followed (SSRF defense). 'manual' hands the 3xx
      // back so it is refused on its STATUS. With 'error', Node's fetch threw a
      // generic `TypeError('fetch failed')` (no code; 'unexpected redirect' only
      // in cause.message), so the refusal surfaced as "Request failed" (D1).
      redirect: 'manual',
      signal: controller.signal,
      headers: { accept: 'application/json' },
    }, check.addresses);
    if (REDIRECT_STATUSES.has(res.status)) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      return { ok: false, error: 'Redirects are not allowed' };
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };

    const lenHeader = res.headers.get('content-length');
    if (lenHeader && Number(lenHeader) > MAX_BYTES) return { ok: false, error: 'Response too large' };

    // A reading must be whole JSON: a body over the cap is refused (lib/read-capped.ts).
    const { text, truncated } = await readCappedBody(res, MAX_BYTES);
    if (truncated) return { ok: false, error: 'Response too large' };

    try {
      return { ok: true, body: JSON.parse(text) };
    } catch {
      return { ok: false, error: 'Response was not valid JSON' };
    }
  } catch (e: any) {
    // 2026-12-19 (found with WAPT-41, DECISIONS #102): when the time runs out after the headers, the body fails as a
    // broken connection, not an AbortError, so the live fetch said "Request failed" for a reply that was too slow.
    // Whether OUR timer fired is the signal's to say.
    if (e?.name === 'AbortError' || controller.signal.aborted) return { ok: false, error: 'Timed out' };
    return { ok: false, error: 'Request failed' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch the group's reading endpoint and return its flat reading object. The
 * instrument values live under a `reading` object, e.g.
 *   { "reading": { "ch2_pressure(bar)": 2.4, "ch1_pressure(bar)": 0.9, "ch3_temp(degC)": 52 } }
 * Falls back to top-level keys when there's no `reading` wrapper. Only finite
 * numeric values are kept. Never throws.
 */
export async function fetchReadingObject(rawUrl: string | null | undefined): Promise<ReadingObjectResult> {
  const res = await fetchJsonHardened(rawUrl);
  if (!res.ok) return { ok: false, error: res.error };
  const body = res.body;
  const raw = (body && typeof body === 'object' && body.reading && typeof body.reading === 'object') ? body.reading : body;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Response missing a reading object' };
  }
  const reading: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && Number.isFinite(v)) reading[k] = v;
  }
  return { ok: true, reading, fetchedAt: new Date().toISOString() };
}

/**
 * INJ-04 (security audit 2026-12-10). The configuration page's "Get Latest Values" fetches an address the user
 * TYPES (Supervisor / Manager / Shift Officer can), and its answer told a closed port ("Request failed") from a
 * filtered one ("Timed out"), a name that does not exist ("DNS resolution failed") from a web server that is not an
 * instrument ("HTTP 404", "Response was not valid JSON"): a map of the plant LAN, one click at a time. The typed
 * address now gets ONE sentence for every failure on the far side. Kept as they are: the refusals that describe the
 * address itself or OUR policy (no address, not a URL, not http(s), a loopback / link-local destination), which tell
 * nothing about the LAN. The real cause goes to the server's services log with the address.
 * The live fetch during cleaning (`getReadings`) keeps its causes: it reads only the STORED address, set under a
 * signature, so it is not a probe, and the operator needs the cause there.
 * The ONE sentence is "Request failed" (operator 2026-12-14, DECISIONS #72): the approved OQ script TS-11 step 5.8
 * (gateway cable pulled) expects an error such as "Timed out" or "Request failed". It is still the same answer for
 * every far-side failure, so it tells nothing about the LAN. Was "Could not get readings from this address. The
 * cause is in the server's services log." (2026-12-11 to 2026-12-14).
 */
export const TYPED_ADDRESS_FAILED = 'Request failed';
const POLICY_REFUSALS = new Set(['No URL configured', 'Invalid URL', 'URL must use http or https', 'No host', 'Destination address not allowed']);

export function typedAddressResult(r: ReadingObjectResult): ReadingObjectResult {
  if (r.ok || POLICY_REFUSALS.has(r.error)) return r;
  return { ok: false, error: TYPED_ADDRESS_FAILED };
}

/**
 * WAPT-40 (2026-12-19, operator "C", DECISIONS #101): what INJ-04 left of the typed-address test.
 *  1. TIME. The one sentence still mapped the LAN by its timing: a closed port failed at once, a filtered one after the
 *     5 s timeout, a web server that is not an instrument in a few ms. Every far-side failure now takes the same time,
 *     TYPED_ADDRESS_FAILURE_FLOOR_MS (the timeout + a margin), like the LDAP test (SEC-08). The refusals about the
 *     address itself / our policy stay instant: they tell nothing about the LAN (TS-02 14.17 expects the loopback one).
 *  2. VALUES. Every finite number of ANY JSON reply came back. Now only the values of the keys the page asks for (its
 *     instruments' response keys, at most TEST_URL_MAX_KEYS); the page shows only those, so the approved OQ steps
 *     (TS-02 14.15-14.16, TS-04 13.14-13.15, TS-06 19.13-19.14, TS-11 5.6-5.10) read the same.
 * Not covered: the floor counts from before the name lookup, the 5 s fetch timer from after it, so for a typed host NAME
 * whose lookup takes longer than 250 ms a silent port answers up to (lookup time - 250 ms) later than a closed one (an
 * IP address, the usual probe, has no lookup); whether the address answered a JSON object at all (ok, no asked key) is
 * in the answer, as before. The live fetch during cleaning (`getReadings`) is unchanged.
 */
export const TYPED_ADDRESS_FAILURE_FLOOR_MS = TIMEOUT_MS + 250;
/** An equipment group has exactly three instruments, one response key each. */
export const TEST_URL_MAX_KEYS = 3;

/** Only the asked keys' values; a key the reply does not hold is simply absent (the page says "not in response"). */
export function onlyAskedKeys(r: ReadingObjectResult, keys: readonly string[]): ReadingObjectResult {
  if (!r.ok) return r;
  const reading: Record<string, number> = {};
  for (const k of keys) if (Object.prototype.hasOwnProperty.call(r.reading, k)) reading[k] = r.reading[k];
  return { ok: true, reading, fetchedAt: r.fetchedAt };
}

/**
 * The configuration page's "Get Latest Values" on a TYPED address: `fetched` is the real outcome (for the services
 * log), `answer` what the caller may see, never sooner than the floor when it is the far-side failure.
 */
export async function testTypedAddress(rawUrl: string, keys: readonly string[]): Promise<{ fetched: ReadingObjectResult; answer: ReadingObjectResult }> {
  const startedAt = performance.now();
  const fetched = await fetchReadingObject(rawUrl);
  const answer = onlyAskedKeys(typedAddressResult(fetched), keys);
  if (!answer.ok && answer.error === TYPED_ADDRESS_FAILED) {
    const wait = TYPED_ADDRESS_FAILURE_FLOOR_MS - (performance.now() - startedAt);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return { fetched, answer };
}

/** A typed address as it may be recorded: no user name / password, no credential parameter value, at most 255 characters. */
export function recordableAddress(raw: string): string {
  let text = (raw ?? '').trim();
  try {
    const u = new URL(text);
    if (u.username || u.password) { u.username = ''; u.password = ''; }
    text = u.toString();
  } catch { /* not a URL: recorded as typed (it was refused before any request) */ }
  return redactUrlSecrets(text).slice(0, 255);
}
