/**
 * notifyAfterCommit (2026-12-04): an in-app notice written after its change has
 * committed is retried on a transient failure, never throws, says whether it was
 * written, and is clipped to its columns.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { createNotification, logError } = vi.hoisted(() => ({ createNotification: vi.fn(), logError: vi.fn() }));
vi.mock('../../modules/notifications/notification.service.js', () => ({ createNotification }));
vi.mock('../logger.js', () => ({ getLogger: () => ({ error: logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }));

import { notifyAfterCommit } from '../notify-after-commit.js';

const NOTICE = { type: 'ACCOUNT_ENABLED' as const, title: 'Account Enabled', message: 'User x enabled.', forRole: 'ADMIN' };

beforeEach(() => { vi.useFakeTimers(); createNotification.mockReset(); logError.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

describe('notifyAfterCommit', () => {
  it('writes the notice once when the insert works', async () => {
    createNotification.mockResolvedValue({});
    await expect(notifyAfterCommit(NOTICE)).resolves.toBe(true);
    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(createNotification).toHaveBeenCalledWith(NOTICE);
    expect(logError).not.toHaveBeenCalled();
  });

  it('retries a transient failure and succeeds', async () => {
    createNotification.mockRejectedValueOnce(new Error('lock timeout')).mockResolvedValueOnce({});
    const p = notifyAfterCommit(NOTICE);
    await vi.advanceTimersByTimeAsync(100);
    await expect(p).resolves.toBe(true);
    expect(createNotification).toHaveBeenCalledTimes(2);
    expect(logError).not.toHaveBeenCalled();
  });

  it('after three failed attempts: false, logged at error level, never thrown', async () => {
    createNotification.mockRejectedValue(new Error('database down'));
    const p = notifyAfterCommit(NOTICE);
    await vi.advanceTimersByTimeAsync(100 + 400);
    await expect(p).resolves.toBe(false);
    expect(createNotification).toHaveBeenCalledTimes(3);
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError.mock.calls[0][0]).toMatchObject({ notificationType: 'ACCOUNT_ENABLED', forRole: 'ADMIN', attempts: 3 });
  });

  it('clips the title and message to their columns (200 / 1000)', async () => {
    createNotification.mockResolvedValue({});
    await notifyAfterCommit({ ...NOTICE, title: 't'.repeat(250), message: 'm'.repeat(1500) });
    const sent = createNotification.mock.calls[0][0];
    expect(sent.title).toHaveLength(200);
    expect(sent.title.endsWith('…')).toBe(true);
    expect(sent.message).toHaveLength(1000);
    expect(sent.message.endsWith('…')).toBe(true);
  });
});
