/**
 * F-05 (operator decision 2026-12-02): the rule of the 5,000-row answer cap on
 * GET /api/filters/cycles and /api/filters/events - refuse only when ONE answer
 * would really send more than the cap, i.e. min(limit, matching - offset) > cap.
 * The routes are exercised end to end in page-row-cap.e2e.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import { assertAnswerWithinCap, LIST_ANSWER_ROW_CAP } from '../page-row-cap.js';

/** countWindow over `matching` rows, like Prisma's count({ where, skip, take }). */
const window = (matching: number) => vi.fn(async (skip: number, take: number) => Math.max(0, Math.min(take, matching - skip)));

describe('assertAnswerWithinCap', () => {
  it('the cap is 5,000 rows', () => { expect(LIST_ANSWER_ROW_CAP).toBe(5_000); });

  it('a normal page never runs the probe (no extra query on every list call)', async () => {
    for (const limit of [10, 20, 100, 5_000]) {
      const count = window(1_000_000);
      await expect(assertAnswerWithinCap(5_000, 1, limit, count)).resolves.toBeUndefined();
      expect(count).not.toHaveBeenCalled();
    }
  });

  it('no cap given (internal callers such as the cleaning record): nothing is checked', async () => {
    const count = window(1_000_000);
    await expect(assertAnswerWithinCap(undefined, 1, 1_000_000, count)).resolves.toBeUndefined();
    expect(count).not.toHaveBeenCalled();
  });

  it('a big limit over few matching rows still works (an old tablet on a small site)', async () => {
    await expect(assertAnswerWithinCap(5_000, 1, 1_000_000, window(4_999))).resolves.toBeUndefined();
    await expect(assertAnswerWithinCap(5_000, 1, 1_000_000, window(5_000))).resolves.toBeUndefined();
  });

  it('refuses when the answer would carry 5,001 rows or more, naming the way out', async () => {
    const err = await assertAnswerWithinCap(5_000, 1, 1_000_000, window(5_001)).catch((e) => e);
    expect(err).toMatchObject({ statusCode: 400, code: 'PAGE_TOO_LARGE', details: { maxRows: 5_000 } });
    expect(err.message).toContain('Ask for a smaller page');
    expect(err.message).toContain('install the current FMS app');
  });

  it('counts only from the page\'s offset, at most cap + 1 rows (bounded, never the full total)', async () => {
    const count = window(13_000);
    // page 2 of 6,000 = rows 6,000..11,999: 6,000 rows -> refused.
    await expect(assertAnswerWithinCap(5_000, 2, 6_000, count)).rejects.toMatchObject({ code: 'PAGE_TOO_LARGE' });
    expect(count).toHaveBeenCalledWith(6_000, 5_001);
    // page 3 of 6,000 = rows 12,000..12,999: 1,000 rows -> fine.
    await expect(assertAnswerWithinCap(5_000, 3, 6_000, window(13_000))).resolves.toBeUndefined();
  });
});
