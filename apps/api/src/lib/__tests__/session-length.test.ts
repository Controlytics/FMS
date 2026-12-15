/**
 * SEC-20 (DECISIONS #74): the one session-length rule and its cache.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { findFirst } = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock('../prisma.js', () => ({ prisma: { systemConfig: { findFirst } } }));

import {
  sessionDurationHoursFrom, getSessionDurationHours, invalidateSessionLengthCache, DEFAULT_SESSION_DURATION_HOURS,
} from '../session-length.js';

describe('sessionDurationHoursFrom', () => {
  it('reads the stored hours, flat (how a save stores it) or in the older { value } shape', () => {
    expect(sessionDurationHoursFrom({ sessionDurationHours: 3 })).toBe(3);
    expect(sessionDurationHoursFrom({ value: { sessionDurationHours: 5 } })).toBe(5);
    expect(sessionDurationHoursFrom({ sessionDurationHours: 1.5 })).toBe(1.5);
    expect(sessionDurationHoursFrom({ sessionDurationHours: '6' })).toBe(6);
    expect(sessionDurationHoursFrom({ sessionDurationHours: 1 })).toBe(1);
    expect(sessionDurationHoursFrom({ sessionDurationHours: 24 })).toBe(24);
  });

  it('anything outside 1-24 or not a number is the default, 8', () => {
    for (const raw of [
      null, undefined, {}, 'x', 7,
      { sessionDurationHours: 'abc' }, // made every sign-in fail ("NaNh")
      { sessionDurationHours: 0 },     // ended each session the moment it began
      { sessionDurationHours: -2 },
      { sessionDurationHours: 100 },   // 100 hours of sliding expiry
      { sessionDurationHours: 24.5 },
      { sessionDurationHours: '' },
      { sessionDurationHours: null },
      { sessionDurationHours: Number.NaN },
      { sessionDurationHours: Number.POSITIVE_INFINITY },
      { value: { sessionDurationHours: 'abc' } },
    ]) {
      expect(sessionDurationHoursFrom(raw), JSON.stringify(raw)).toBe(DEFAULT_SESSION_DURATION_HOURS);
    }
    expect(DEFAULT_SESSION_DURATION_HOURS).toBe(8);
  });
});

describe('getSessionDurationHours', () => {
  beforeEach(() => { invalidateSessionLengthCache(); findFirst.mockReset(); });

  it('reads the `session` row once a minute, through the same rule', async () => {
    findFirst.mockResolvedValue({ configValue: { sessionDurationHours: 4 } });
    expect(await getSessionDurationHours()).toBe(4);
    expect(await getSessionDurationHours()).toBe(4);
    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(findFirst).toHaveBeenCalledWith({ where: { configKey: 'session' } });

    findFirst.mockResolvedValue({ configValue: { sessionDurationHours: 'abc' } });
    invalidateSessionLengthCache();
    expect(await getSessionDurationHours()).toBe(8);

    findFirst.mockResolvedValue(null);
    invalidateSessionLengthCache();
    expect(await getSessionDurationHours()).toBe(8);
  });

  it('a save (invalidateSessionLengthCache) applies on the next read, not a minute later', async () => {
    findFirst.mockResolvedValue({ configValue: { sessionDurationHours: 8 } });
    expect(await getSessionDurationHours()).toBe(8);
    findFirst.mockResolvedValue({ configValue: { sessionDurationHours: 2 } });
    expect(await getSessionDurationHours()).toBe(8); // still the cached value
    invalidateSessionLengthCache();
    expect(await getSessionDurationHours()).toBe(2);
  });
});
