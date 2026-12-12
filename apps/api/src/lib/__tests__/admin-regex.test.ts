import { describe, it, expect } from 'vitest';
import { testAdminRegex, adminPatternProblem, USER_ID_PATTERN_TIMEOUT_MS, SMS_PATTERN_TIMEOUT_MS } from '../admin-regex.js';
import { readCappedBody } from '../read-capped.js';

/**
 * INJ-07 (security audit 2026-12-10): administrator-typed regular expressions run
 * with a time limit (node:vm), so one pattern cannot stop the API's only event loop.
 * Every catastrophic input below would run for hours without the limit; none is
 * ever run outside it in this file.
 */
describe('INJ-07: testAdminRegex', () => {
  it('answers match / no-match like RegExp.test, and invalid for a pattern that does not compile', () => {
    expect(testAdminRegex('^[A-Z]{2}\\d{4}$', 'AB1234', 50)).toBe('match');
    expect(testAdminRegex('^[A-Z]{2}\\d{4}$', 'AB12', 50)).toBe('no-match');
    expect(testAdminRegex('"status"\\s*:\\s*"success"', '{"status" : "success"}', 50)).toBe('match');
    expect(testAdminRegex('[A-Z', 'A', 50)).toBe('invalid');
    expect(testAdminRegex('(?<', 'A', 50)).toBe('invalid');
  });

  it('stops a nested-quantifier pattern at the limit (40 characters would take hours)', () => {
    const t = Date.now();
    expect(testAdminRegex('^(a+)+$', 'a'.repeat(40) + 'b', 50)).toBe('timeout');
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('stops a pattern with no nesting at all whose repeated parts backtrack (a shape check alone misses it)', () => {
    const t = Date.now();
    expect(testAdminRegex('^' + '\\d*'.repeat(12) + '$', '1'.repeat(50) + 'x', 50)).toBe('timeout');
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('the shared context still works after a timeout', () => {
    expect(testAdminRegex('^(\\w+\\s?)*$', 'abcdefghij'.repeat(4) + '!', 50)).toBe('timeout');
    expect(testAdminRegex('^ok$', 'ok', 50)).toBe('match');
    expect(testAdminRegex('^ok$', 'no', 50)).toBe('no-match');
  });

  it('frees the event loop right after the limit: a timer due now fires within the limit plus a margin', async () => {
    const start = Date.now();
    const fired = new Promise<number>((resolve) => setTimeout(() => resolve(Date.now() - start), 0));
    expect(testAdminRegex('^(a+)+$', 'a'.repeat(40) + 'b', 50)).toBe('timeout');
    expect(await fired).toBeLessThan(1000);
  });

  it('the pattern and the text are data, never code: quotes, parentheses and script fragments are only a pattern', () => {
    const attempts = [`'); globalThis.__pwned = 1; ('`, '`${globalThis.__pwned = 1}`', ') || (globalThis.__pwned = 1', '\\'];
    for (const p of attempts) {
      expect(['match', 'no-match', 'invalid']).toContain(testAdminRegex(p, p, 50));
      expect(['match', 'no-match', 'invalid']).toContain(testAdminRegex('.*', p, 50));
    }
    expect((globalThis as Record<string, unknown>).__pwned).toBeUndefined();
  });

  it('the limits are short: a real pattern takes microseconds', () => {
    expect(USER_ID_PATTERN_TIMEOUT_MS).toBe(50);
    expect(SMS_PATTERN_TIMEOUT_MS).toBe(100);
  });
});

describe('INJ-07: adminPatternProblem (the check on save)', () => {
  it('passes ordinary User ID and gateway patterns', () => {
    for (const p of ['^[A-Z]{2}\\d{4}$', '^[A-Za-z0-9._-]{3,20}$', '^(EMP|CON)-\\d{3,6}$', '^' + '\\d*'.repeat(4) + '$']) {
      expect(adminPatternProblem(p, 50, USER_ID_PATTERN_TIMEOUT_MS)).toBeNull();
    }
    for (const p of ['"status"\\s*:\\s*"success"', 'success|SUCCESS|Sent', '.*success.*', '^\\{.*"ok"\\s*:\\s*true.*\\}$']) {
      expect(adminPatternProblem(p, 1024, SMS_PATTERN_TIMEOUT_MS)).toBeNull();
    }
  });

  it('refuses a catastrophic pattern (timeout) and one that does not compile (invalid)', () => {
    expect(adminPatternProblem('^(a+)+$', 50, USER_ID_PATTERN_TIMEOUT_MS)).toBe('timeout');
    expect(adminPatternProblem('^(\\w+\\s?)*$', 50, USER_ID_PATTERN_TIMEOUT_MS)).toBe('timeout');
    expect(adminPatternProblem('^' + '\\d*'.repeat(12) + '$', 50, USER_ID_PATTERN_TIMEOUT_MS)).toBe('timeout');
    expect(adminPatternProblem('(a+)+$', 1024, SMS_PATTERN_TIMEOUT_MS)).toBe('timeout');
    expect(adminPatternProblem('[A-Z', 50, USER_ID_PATTERN_TIMEOUT_MS)).toBe('invalid');
  });
});

/** A Response whose body is produced on demand, counting the chunks pulled. */
function streamedResponse(chunk: Uint8Array, chunks: number) {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= chunks) { controller.close(); return; }
      pulled++;
      controller.enqueue(chunk);
    },
    cancel() { cancelled = true; },
  });
  return { res: new Response(body), pulled: () => pulled, cancelled: () => cancelled };
}

describe('INJ-07: readCappedBody', () => {
  it('a body within the cap comes back whole', async () => {
    const r = await readCappedBody(new Response('{"ok":true}'), 1024);
    expect(r).toEqual({ text: '{"ok":true}', truncated: false });
  });

  it('a 1 MiB body is cut at the cap, the rest is cancelled, not downloaded', async () => {
    const s = streamedResponse(new Uint8Array(16 * 1024).fill(0x61), 64); // 64 x 16 KiB = 1 MiB
    const r = await readCappedBody(s.res, 64 * 1024);
    expect(r.truncated).toBe(true);
    expect(r.text).toBe('a'.repeat(64 * 1024));
    expect(s.cancelled()).toBe(true);
    expect(s.pulled()).toBeLessThan(10);
  });

  it('exactly at the cap is not truncated', async () => {
    const s = streamedResponse(new Uint8Array(1024).fill(0x62), 4);
    expect(await readCappedBody(s.res, 4096)).toEqual({ text: 'b'.repeat(4096), truncated: false });
  });

  it('a response with no stream is cut the same way', async () => {
    const res = { body: null, text: async () => 'x'.repeat(5000) } as unknown as Response;
    expect(await readCappedBody(res, 4096)).toEqual({ text: 'x'.repeat(4096), truncated: true });
  });
});
