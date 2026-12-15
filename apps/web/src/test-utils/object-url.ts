import { vi } from 'vitest';

/**
 * jsdom has no URL.createObjectURL / revokeObjectURL. Pages that show a token-loaded image (S9: profile
 * photos, hooks/use-photo-src.ts) need both. Call in beforeEach; each call returns fresh spies:
 * `made` answers `blob:test/1`, `blob:test/2`, ... unless a test sets its own return value.
 */
export function stubObjectUrls() {
  let n = 0;
  const made = vi.fn((_blob: Blob | MediaSource) => `blob:test/${++n}`);
  const released = vi.fn((_url: string) => undefined);
  Object.defineProperty(URL, 'createObjectURL', { value: made, configurable: true, writable: true });
  Object.defineProperty(URL, 'revokeObjectURL', { value: released, configurable: true, writable: true });
  return { made, released };
}
