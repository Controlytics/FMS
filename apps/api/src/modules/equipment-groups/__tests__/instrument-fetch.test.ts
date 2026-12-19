import { describe, it, expect } from 'vitest';
import {
  fetchReadingObject, isBlockedAddress, typedAddressResult, recordableAddress, TYPED_ADDRESS_FAILED,
  onlyAskedKeys, testTypedAddress, TYPED_ADDRESS_FAILURE_FLOOR_MS, TEST_URL_MAX_KEYS,
} from '../instrument-fetch.js';

// This module had NO test coverage while being one of the few places the server
// fetches an admin-typed URL. It was refactored 2026-08-18 to consume the shared
// guard in lib/ssrf.ts (SAST-01); these lock the externally-visible behaviour so
// a future edit cannot quietly drop the guard.

describe('instrument-fetch — SSRF behaviour', () => {
  it('re-exports isBlockedAddress at module scope (its original home)', () => {
    expect(typeof isBlockedAddress).toBe('function');
    expect(isBlockedAddress('169.254.169.254', 4)).toBe(true);
    expect(isBlockedAddress('192.168.1.53', 4)).toBe(false);
  });

  it('refuses an empty / missing URL without calling out', async () => {
    expect(await fetchReadingObject(undefined)).toEqual({ ok: false, error: 'No URL configured' });
    expect(await fetchReadingObject('  ')).toEqual({ ok: false, error: 'No URL configured' });
  });

  it('refuses a non-http(s) scheme', async () => {
    const r = await fetchReadingObject('file:///etc/passwd');
    expect(r).toEqual({ ok: false, error: 'URL must use http or https' });
  });

  it('refuses the cloud-metadata address', async () => {
    const r = await fetchReadingObject('http://169.254.169.254/latest/meta-data/');
    expect(r).toEqual({ ok: false, error: 'Destination address not allowed' });
  });

  it('refuses loopback (the server proxying into itself)', async () => {
    const r = await fetchReadingObject('http://127.0.0.1:3000/api/users');
    expect(r).toEqual({ ok: false, error: 'Destination address not allowed' });
  });

  it('never throws — callers rely on the result shape', async () => {
    for (const u of ['not a url', 'http://', 'https://nonexistent.invalid/x']) {
      const r = await fetchReadingObject(u);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(typeof r.error).toBe('string');
    }
  });
});

// INJ-04 (security audit 2026-12-10): what the configuration page's TYPED address test may say and record.
describe('instrument-fetch — the typed-address answer (INJ-04)', () => {
  it('the one sentence is exactly "Request failed", as the approved OQ script TS-11 step 5.8 expects (DECISIONS #72)', () => {
    expect(TYPED_ADDRESS_FAILED).toBe('Request failed');
  });

  it('every far-side failure is one sentence; refusals about the address itself or our policy are kept', async () => {
    for (const cause of ['DNS resolution failed', 'Request failed', 'Timed out', 'HTTP 404', 'HTTP 500', 'Response was not valid JSON',
      'Response too large', 'Redirects are not allowed', 'Response missing a reading object']) {
      expect(typedAddressResult({ ok: false, error: cause }), cause).toEqual({ ok: false, error: TYPED_ADDRESS_FAILED });
    }
    for (const refusal of ['No URL configured', 'Invalid URL', 'URL must use http or https', 'No host', 'Destination address not allowed']) {
      expect(typedAddressResult({ ok: false, error: refusal }), refusal).toEqual({ ok: false, error: refusal });
    }
    const ok = { ok: true as const, reading: { air: 6.2 }, fetchedAt: '2026-12-11T00:00:00.000Z' };
    expect(typedAddressResult(ok)).toBe(ok);
  });

  it('the kept refusals are the exact sentences the guard produces (a rename would silently collapse them)', async () => {
    const kept = [
      [undefined, 'No URL configured'], ['not a url', 'Invalid URL'], ['ftp://10.0.0.1/x', 'URL must use http or https'],
      ['http://169.254.169.254/x', 'Destination address not allowed'], ['http://127.0.0.1:3000/', 'Destination address not allowed'],
    ] as const;
    for (const [url, refusal] of kept) {
      const r = await fetchReadingObject(url as string | undefined);
      expect(r, String(url)).toEqual({ ok: false, error: refusal });
      expect(typedAddressResult(r), String(url)).toEqual(r);
    }
  });

  // WAPT-40 (2026-12-19, DECISIONS #101)
  it('WAPT-40: only the asked keys are returned; a failure passes through; at most three keys (three instruments)', () => {
    const ok = { ok: true as const, reading: { air: 6.2, ro: 4.1, bms_setpoint: 21 }, fetchedAt: 'T' };
    expect(onlyAskedKeys(ok, ['air', 'missing'])).toEqual({ ok: true, reading: { air: 6.2 }, fetchedAt: 'T' });
    expect(onlyAskedKeys(ok, [])).toEqual({ ok: true, reading: {}, fetchedAt: 'T' });
    expect(onlyAskedKeys(ok, ['constructor', '__proto__', 'toString'])).toEqual({ ok: true, reading: {}, fetchedAt: 'T' });
    const fail = { ok: false as const, error: TYPED_ADDRESS_FAILED };
    expect(onlyAskedKeys(fail, ['air'])).toBe(fail);
    expect(TEST_URL_MAX_KEYS).toBe(3);
    expect(TYPED_ADDRESS_FAILURE_FLOOR_MS).toBeGreaterThan(5000); // past the fetch timeout, so a silent port fits under it
  });

  it('WAPT-40: a policy refusal answers at once (never waits for the floor)', async () => {
    const t = performance.now();
    const { fetched, answer } = await testTypedAddress('http://127.0.0.1:3000/x', ['air']);
    expect(performance.now() - t).toBeLessThan(TYPED_ADDRESS_FAILURE_FLOOR_MS / 2);
    expect(fetched).toEqual({ ok: false, error: 'Destination address not allowed' });
    expect(answer).toEqual(fetched);
  });

  it('a recorded address carries no user name, password or credential parameter, and fits target_id', () => {
    expect(recordableAddress('http://meter:pw123@10.0.0.9:8080/r?api_key=K1&ch=2')).toBe('http://10.0.0.9:8080/r?api_key=[redacted]&ch=2');
    expect(recordableAddress('  http://10.0.0.9/r?token=abc  ')).toBe('http://10.0.0.9/r?token=[redacted]');
    expect(recordableAddress('http://10.0.0.9/r')).toBe('http://10.0.0.9/r');
    expect(recordableAddress('not a url?password=x')).toBe('not a url?password=[redacted]');
    expect(recordableAddress(`http://10.0.0.9/${'a'.repeat(400)}`)).toHaveLength(255);
  });
});
