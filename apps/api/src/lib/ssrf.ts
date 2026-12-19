/**
 * Shared SSRF guard for outbound calls to admin-configured URLs.
 *
 * Security assessment 2026-08-17, finding SAST-01: the instrument auto-fetch
 * blocked SSRF properly, but the SMS/email notification channels — which also
 * call admin-typed URLs — did not reuse that protection. One hardened path and
 * one unhardened path is the classic way a guard rots: the next person copies
 * whichever they find first. This module is the single implementation; callers
 * differ only in method/headers/body.
 *
 * Threat model: an admin (or anyone who can reach an admin-config endpoint) sets
 * a URL the SERVER will fetch. Without a guard that URL can point at loopback,
 * at link-local 169.254.169.254 (cloud metadata), or be redirected there — using
 * the server as a proxy into things the network otherwise protects.
 *
 * Policy (matches the original instrument-fetch rules deliberately):
 *   - scheme allowlist: http/https only
 *   - DNS-resolve the host and reject if ANY resolved address is blocked, which
 *     closes DNS-rebinding-by-multiple-A-records
 *   - block loopback, link-local (incl. cloud metadata), unspecified/this-network
 *   - ALLOW private LAN (10/8, 172.16/12, 192.168/16): cleanroom instruments and
 *     on-prem SMS gateways legitimately live there
 *   - never follow redirects (a 302 to 169.254.169.254 is the classic bypass)
 *   - hard timeout
 *   - connect to the CHECKED address, never a second resolution of the name (SEC-14, 2026-12-14: the global fetch
 *     resolved the name again, so a DNS server answering differently the second time reached a refused address)
 */
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { pinnedFetch, type PinnedInit } from './pinned-fetch.js';
import { fetchWithWholeReplyTimeout } from './whole-reply-timeout.js';

export const DEFAULT_TIMEOUT_MS = 5000;

/**
 * The refused destinations, judged by Node's own address parser (INJ-05,
 * security audit 2026-12-10). The earlier hand-written check looked for a dot to
 * decide "IPv4" and compared IPv6 by its text, so two spellings of loopback got
 * through:
 *  - `http://[::ffff:127.0.0.1]/` — the URL parser rewrites the host as
 *    `[::ffff:7f00:1]` (no dot), which was judged as IPv6 and allowed; a canary
 *    on 127.0.0.1 received the request;
 *  - `0:0:0:0:0:0:0:1` typed as an LDAP / SMTP host — DNS returns an IP literal
 *    unchanged, and only the text `::1` was refused.
 * A BlockList compares parsed addresses, and an IPv4 rule also matches every
 * IPv4-mapped IPv6 spelling of it (`::ffff:a.b.c.d`, `::ffff:7f00:1`), so the
 * mapped form of a private LAN address stays allowed like the address itself.
 */
const BLOCKED = new BlockList();
BLOCKED.addSubnet('127.0.0.0', 8, 'ipv4');   // loopback
BLOCKED.addSubnet('0.0.0.0', 8, 'ipv4');     // "this network" / unspecified
BLOCKED.addSubnet('169.254.0.0', 16, 'ipv4'); // link-local, incl. 169.254.169.254 metadata
BLOCKED.addSubnet('::', 96, 'ipv6');         // ::, ::1 and the deprecated IPv4-compatible ::a.b.c.d
BLOCKED.addSubnet('fe80::', 10, 'ipv6');     // link-local fe80::/10

/**
 * True for addresses we refuse to connect to even when an admin typed the URL:
 * loopback, link-local (covers the 169.254.169.254 metadata endpoint), and the
 * unspecified/this-network address, in any spelling. Private LAN ranges are
 * allowed. Anything that does not parse as an IP address is refused. `family`
 * is kept for the callers' signature; the address's own form decides.
 */
export function isBlockedAddress(ip: string, _family?: number): boolean {
  const address = String(ip ?? '').split('%')[0]; // drop an IPv6 zone id (fe80::1%eth0)
  const version = isIP(address);
  if (version === 0) return true; // unparseable → block
  try {
    return BLOCKED.check(address, version === 4 ? 'ipv4' : 'ipv6');
  } catch {
    return true;
  }
}

/** A passed check carries the addresses it checked: connect to those (lib/pinned-fetch.ts), never resolve again. */
export type UrlCheck = { ok: true; url: URL; addresses: { address: string; family: number }[] } | { ok: false; error: string };
export type HostCheck =
  | { ok: true; addresses: { address: string; family: number }[] }
  | { ok: false; error: string };

/**
 * Resolve a host and refuse a blocked destination. Never throws.
 *
 * The destination half of `checkOutboundUrl`, for admin-typed addresses that are
 * NOT http(s) — the LDAP server (SEC-08, 2026-10-22) and, the other such socket,
 * the SMTP host. Same policy: refuse if ANY resolved address is blocked, allow
 * the private LAN. Takes `URL.hostname` as is; an IPv6 literal's brackets are
 * stripped before it is resolved.
 */
export async function checkOutboundHost(hostname: string | null | undefined): Promise<HostCheck> {
  const host = (hostname ?? '').trim().replace(/^\[(.*)\]$/, '$1');
  if (!host) return { ok: false, error: 'No host' };

  let addrs: { address: string; family: number }[];
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    return { ok: false, error: 'DNS resolution failed' };
  }
  if (addrs.length === 0 || addrs.some((a) => isBlockedAddress(a.address, a.family))) {
    return { ok: false, error: 'Destination address not allowed' };
  }
  return { ok: true, addresses: addrs };
}

/** Validate scheme + resolved destination. Never throws. */
export async function checkOutboundUrl(rawUrl: string | null | undefined): Promise<UrlCheck> {
  if (!rawUrl || !rawUrl.trim()) return { ok: false, error: 'No URL configured' };

  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'Invalid URL' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'URL must use http or https' };
  }

  const dest = await checkOutboundHost(url.hostname);
  if (!dest.ok) return dest;
  return { ok: true, url, addresses: dest.addresses };
}

/**
 * `fetch` with the SSRF guard applied: destination checked, the connection made to
 * the checked address (SEC-14), redirects refused, hard timeout. Throws a plain
 * Error when the destination is not allowed so callers that already have
 * try/catch error reporting surface it normally.
 */
export async function hardenedFetch(
  rawUrl: string,
  init: Pick<PinnedInit, 'method' | 'headers' | 'body'> = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  const check = await checkOutboundUrl(rawUrl);
  if (!check.ok) throw new Error(`Blocked outbound request: ${check.error}`);

  // WAPT-41 (DECISIONS #102): the limit covers the whole reply, body included (it used to stop at the headers).
  return fetchWithWholeReplyTimeout((signal) => pinnedFetch(check.url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    redirect: 'error', // a redirect aborts the call (SSRF defense)
    signal,
  }, check.addresses), timeoutMs);
}
