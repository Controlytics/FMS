/**
 * The HTTPS server's TLS policy, in one place: app.ts spreads it into its https options, and
 * `__tests__/tls-policy.test.ts` starts a real server with it and tries each kind of client.
 *
 * F-05 (security assessment 2026-08-17): the versions are pinned (TLS 1.2 floor, TLS 1.3 when the client has it)
 * instead of inheriting whatever a Node build or an OpenSSL config defaults to.
 *
 * G-05 (security audit 2026-12-10): the cipher suites are pinned too. Node's default list still allowed, under
 * TLS 1.2, CBC suites (some with a SHA-1 MAC) and suites with no forward secrecy (static RSA key exchange: whoever
 * later gets the server key can decrypt recorded traffic). Left: ECDHE key exchange (forward secret) with an AEAD
 * cipher (AES-GCM, ChaCha20-Poly1305), for an RSA or an ECDSA certificate (a company certificate may be either).
 * Every client FMS has supports these: the tablets' Android WebView, Chrome / Edge, and the TLS built into
 * Windows 10 / Server 2016 and later (Setup's minimum), which curl.exe and PowerShell use in health-probe.ps1.
 * The TLS 1.3 suites are all AEAD with forward secrecy; they are listed so the list says everything.
 */
export const TLS_CIPHERS = [
  // TLS 1.3
  'TLS_AES_128_GCM_SHA256',
  'TLS_AES_256_GCM_SHA384',
  'TLS_CHACHA20_POLY1305_SHA256',
  // TLS 1.2: ECDHE + AEAD only
  'ECDHE-ECDSA-AES128-GCM-SHA256',
  'ECDHE-RSA-AES128-GCM-SHA256',
  'ECDHE-ECDSA-AES256-GCM-SHA384',
  'ECDHE-RSA-AES256-GCM-SHA384',
  'ECDHE-ECDSA-CHACHA20-POLY1305',
  'ECDHE-RSA-CHACHA20-POLY1305',
].join(':');

export const TLS_SERVER_OPTIONS = {
  minVersion: 'TLSv1.2' as const,
  maxVersion: 'TLSv1.3' as const,
  ciphers: TLS_CIPHERS,
  // The server's order, not the client's: a client that also offers something weaker still gets the first match here.
  honorCipherOrder: true,
};
