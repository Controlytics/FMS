/**
 * An HTTP(S) request that connects to exactly the address the SSRF guard checked (SEC-14, security audit 2026-12-10;
 * operator 2026-12-14: "Fix, no new package").
 *
 * `checkOutboundUrl` (lib/ssrf.ts) resolves an administrator-typed name and refuses loopback / link-local / metadata.
 * The global `fetch` then resolved the name AGAIN to connect, so a DNS server that answered an allowed address to the
 * check and 127.0.0.1 to the connection (DNS rebinding) reached a refused address. LDAP and SMTP connect to the
 * checked address since 2026-10-22 (SEC-08); this is the same for HTTP: the checked addresses are handed to Node's
 * `http` / `https` as the connection's `lookup`, so there is no second resolution. The typed name is kept as the
 * request's host: it is the `Host` header and, for https, the TLS server name the certificate is verified against
 * (verification stays on, Node's default).
 *
 * Built on node:http / node:https because the global fetch cannot be given a connection lookup without the `undici`
 * package. It behaves like that fetch where the callers can see it:
 *  - a WHATWG `Response` (status, headers, body stream; gzip / deflate / br bodies decoded);
 *  - the body and headers normalised by `new Request()` (a URLSearchParams body gets its content type);
 *  - a network or TLS failure is `TypeError('fetch failed')` with the detail only in `cause`: the address, port or
 *    certificate text never reaches a message a test endpoint could return (SEC-08: no port-scan oracle);
 *  - an abort rejects with the signal's reason (`hardenedFetch`: a `TimeoutError`; none given: an `AbortError`);
 *  - `redirect: 'error'` (default) refuses any redirect status; `'manual'` hands it back to be refused on its status.
 * A redirect is never followed. No connection pooling (`agent: false`): a pooled socket must not outlive its check.
 */
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { Readable, pipeline } from 'node:stream';
import zlib from 'node:zlib';

export type CheckedAddress = { address: string; family: number };

export type PinnedInit = {
  method?: string;
  headers?: HeadersInit;
  body?: BodyInit | null;
  signal?: AbortSignal;
  redirect?: 'error' | 'manual';
};

/** The statuses fetch treats as redirects (WHATWG Fetch "redirect status"). */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Statuses whose response has no body (a Response refuses one). */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function fetchFailed(cause: unknown): TypeError {
  return new TypeError('fetch failed', { cause });
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('This operation was aborted', 'AbortError');
}

/** The response body as fetch would hand it over: decoded when the server compressed it. */
function decodedBody(res: http.IncomingMessage): Readable {
  const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
  const decoder = encoding === 'gzip' || encoding === 'x-gzip' ? zlib.createGunzip()
    : encoding === 'deflate' ? zlib.createInflate()
    : encoding === 'br' ? zlib.createBrotliDecompress()
    : null;
  // pipeline, not pipe: a connection error must reach the decoded stream, or the reader would wait for ever.
  return decoder ? pipeline(res, decoder, () => { /* the error is on the decoded stream */ }) : res;
}

export async function pinnedFetch(url: URL, init: PinnedInit, addresses: readonly CheckedAddress[]): Promise<Response> {
  if (addresses.length === 0) throw fetchFailed(new Error('No checked address to connect to'));
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw fetchFailed(new Error('URL must use http or https'));
  const { signal } = init;
  if (signal?.aborted) throw abortReason(signal);

  // fetch's own normalisation of the body and headers.
  const request = new Request(url, { method: init.method ?? 'GET', headers: init.headers, body: init.body ?? null });
  const body = request.body ? Buffer.from(await request.arrayBuffer()) : null;
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => { headers[key] = value; });
  headers.accept ??= '*/*';
  headers['user-agent'] ??= 'node';
  headers['accept-encoding'] ??= 'gzip, deflate, br';
  if (body) headers['content-length'] = String(body.length);

  // The connection's only answer: the checked addresses. Node asks with `all: true` when it may try several.
  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (options?.all) (callback as (err: null, list: CheckedAddress[]) => void)(null, addresses.map((a) => ({ address: a.address, family: a.family })));
    else callback(null, addresses[0].address, addresses[0].family);
  };

  const transport = url.protocol === 'https:' ? https : http;
  const hostname = url.hostname.replace(/^\[(.*)\]$/, '$1');

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(signal?.aborted ? abortReason(signal) : fetchFailed(err));
    };

    const req = transport.request({
      protocol: url.protocol,
      hostname,
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      method: request.method,
      headers,
      lookup,
      agent: false,
      signal,
    });

    req.on('error', fail);
    req.on('response', (res) => {
      const status = res.statusCode ?? 0;
      if (REDIRECT_STATUSES.has(status) && init.redirect !== 'manual') {
        res.resume();
        req.destroy();
        fail(new Error('unexpected redirect'));
        return;
      }
      if (status < 200 || status > 599) {
        res.resume();
        req.destroy();
        fail(new Error(`Unexpected HTTP status ${status}`));
        return;
      }
      const responseHeaders = new Headers();
      for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) responseHeaders.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
      const noBody = NULL_BODY_STATUSES.has(status) || request.method === 'HEAD';
      if (noBody) res.resume();
      settled = true;
      resolve(new Response(
        noBody ? null : (Readable.toWeb(decodedBody(res)) as unknown as ReadableStream<Uint8Array>),
        { status, statusText: res.statusMessage ?? '', headers: responseHeaders },
      ));
    });

    req.end(body ?? undefined);
  });
}
