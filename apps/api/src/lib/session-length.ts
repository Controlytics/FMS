/**
 * The session length: ONE rule and ONE cache (SEC-20, security audit 2026-12-10, DECISIONS #74).
 *
 * The length lives in the `session` settings row (`sessionDurationHours`, 1-24, default 8): a
 * SLIDING expiry, renewed on activity, under the absolute 24 h limit and the 1 h token (refreshed).
 * Idle logout comes from the Password Policy (General & Password Settings), not from here.
 *
 * Before this the row was read in three places with three copies of the rule: sign-in
 * (auth.service), token refresh (auth/routes.ts) and every request (plugins/auth.ts, its own
 * 1-minute cache that a save did not clear). Each passed a stored value through unchecked (the
 * save checks 1-24, a direct database edit or an old backup does not): a non-number made every
 * sign-in fail (the token library refuses "NaNh"), Super Admin included; 0 ended each session the
 * moment it began; 100 was 100 hours of sliding expiry.
 *
 * The setting stays on the old row on purpose: moving it onto General & Password Settings
 * would add a field to a page the approved OQ script TS-01 lists field by field (DECISIONS #72).
 */
import { prisma } from './prisma.js';

export const DEFAULT_SESSION_DURATION_HOURS = 8;
export const MIN_SESSION_DURATION_HOURS = 1;
export const MAX_SESSION_DURATION_HOURS = 24;

/**
 * The hours a stored `session` value gives. Flat (`{ sessionDurationHours }`, how a save stores
 * it) or the older `{ value: { … } }` shape (the idle sweep reads both). A whole or fractional
 * number of hours from 1 to 24; anything else is the default, 8.
 */
export function sessionDurationHoursFrom(raw: unknown): number {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const inner = obj.value && typeof obj.value === 'object' ? (obj.value as Record<string, unknown>) : obj;
  const v = inner.sessionDurationHours;
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < MIN_SESSION_DURATION_HOURS || n > MAX_SESSION_DURATION_HOURS) {
    return DEFAULT_SESSION_DURATION_HOURS;
  }
  return n;
}

const CACHE_TTL_MS = 60_000;
let cache: { hours: number; at: number } | null = null;

/** For every signed-in request: the stored length, read at most once a minute (and again after a save). */
export async function getSessionDurationHours(): Promise<number> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.hours;
  const row = await prisma.systemConfig.findFirst({ where: { configKey: 'session' } });
  const hours = sessionDurationHoursFrom(row?.configValue);
  cache = { hours, at: now };
  return hours;
}

/** Called once a save of the `session` setting has settled (config.service), so it applies at once. */
export function invalidateSessionLengthCache(): void {
  cache = null;
}
