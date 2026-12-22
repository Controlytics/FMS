/**
 * Compute whether a user's password is expired under the live policy.
 *
 * Replaces direct reads of `users.password_expires_at`. That column is a
 * frozen snapshot baked in at password-change / create / unlock / reset
 * time — when an admin lowers `passwordExpiryDays` later, no existing
 * user's stored value moves, so the policy change has no effect.
 * Deriving from `passwordChangedAt` + the live policy makes policy edits
 * apply to everyone, but on a fresh clock (see the expiry floor below).
 *
 * `passwordExpiryDays === 0` (or absent) means "no expiry" — matches the
 * `changePassword` semantics: `expiryDays > 0 ? ... : null`.
 *
 * Falls back to `createdAt` when `passwordChangedAt` is null (legacy
 * users created before the column was populated).
 *
 * **Policy-change grace period (the expiry floor).** The anchor is floored
 * at the time the expiry count last restarted. Lowering the policy (e.g.
 * 120 → 1 day) therefore grants every user a fresh `days`-long window
 * from the moment the admin clicked Save, rather than instantly expiring
 * everyone whose last password change is older than the new window.
 * Without this floor, dropping the policy from 120 to 1 mass-locks
 * everyone including superadmin the moment the policy is saved — the
 * exact bug reported on 2026-05-25.
 *
 * **The count restarts ONLY when the period is lowered (operator 2026-12-22,
 * DECISIONS #109).** Until then the floor was the policy row's own save time,
 * so EVERY save of General & Password Settings (another field, or the same
 * value again) restarted every user's count, and re-saving the page postponed
 * expiry for ever. The floor now lives in its own settings row,
 * `password-expiry-clock` = `{ startedAt }`, written only by the policy save
 * (`lib/password-expiry-clock.ts`, rule `expiryClockAfterSave` below). A server
 * with no such row yet (not saved since the change) keeps the policy row's save
 * time, so an upgrade expires no one.
 */
const DAY_MS = 86_400_000;

/** The settings row that holds the expiry floor (DECISIONS #109). Server-written only; not on any page. */
export const PASSWORD_EXPIRY_CLOCK_KEY = 'password-expiry-clock';

/** The page's default period (`passwordPolicySchema`), used only when a stored policy lacks the field. */
export const DEFAULT_PASSWORD_EXPIRY_DAYS = 90;

/** The `startedAt` of a stored clock value, or null when there is none or it is not a date. */
export function expiryClockStartedAt(clockValue: unknown): Date | null {
  if (!clockValue || typeof clockValue !== 'object' || Array.isArray(clockValue)) return null;
  const raw = (clockValue as { startedAt?: unknown }).startedAt;
  if (typeof raw !== 'string') return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * THE expiry floor, for the sign-in check, the per-request check and the nightly
 * notices alike: the clock row's `startedAt`; without one, the policy row's save
 * time (the rule before 2026-12-22, kept until the first save writes the row).
 */
export function passwordExpiryFloor(policyUpdatedAt: Date | null | undefined, clockValue: unknown): Date | null {
  return expiryClockStartedAt(clockValue) ?? policyUpdatedAt ?? null;
}

function storedExpiryDays(value: unknown): number {
  const raw = value && typeof value === 'object' ? (value as { passwordExpiryDays?: unknown }).passwordExpiryDays : undefined;
  const days = Number(raw ?? DEFAULT_PASSWORD_EXPIRY_DAYS);
  return Number.isFinite(days) ? days : DEFAULT_PASSWORD_EXPIRY_DAYS;
}

/**
 * What a save of the password policy writes into the clock row (null = leave it):
 *   - the save LOWERS the period, or turns expiry on (from 0, or when there was no
 *     policy at all): the count restarts at the save, everyone gets the new period
 *     from now (the 2026-05-25 grace);
 *   - otherwise, when there is no clock row yet: the floor in force until now (the
 *     previous save time) is written down, so this save moves no one;
 *   - otherwise nothing: raising the period, turning it off or saving other
 *     settings leaves every count where it is.
 * `previous` is the policy row as it was before this save, read under its lock.
 */
export function expiryClockAfterSave(input: {
  previous: { value: unknown; updatedAt: Date } | null;
  clockValue: unknown;
  newValue: unknown;
  now: Date;
}): { startedAt: string } | null {
  const { previous, clockValue, newValue, now } = input;
  const before = previous ? storedExpiryDays(previous.value) : 0;
  const after = storedExpiryDays(newValue);
  const lowered = after > 0 && (before <= 0 || after < before);
  if (lowered) return { startedAt: now.toISOString() };
  if (expiryClockStartedAt(clockValue) === null) return { startedAt: (previous?.updatedAt ?? now).toISOString() };
  return null;
}

/**
 * The effective expiry anchor: the later of the user's password-change time
 * (falling back to createdAt for legacy users) and the expiry floor
 * (`passwordExpiryFloor`). The floor is the grace-period guard documented above —
 * lowering the policy grants everyone a fresh window rather than mass-expiring.
 * Returns null only when there is no usable timestamp at all.
 */
function expiryAnchor(
  passwordChangedAt: Date | null,
  createdAt: Date,
  expiryFloor: Date | null,
): Date | null {
  const passwordAnchor = passwordChangedAt ?? createdAt;
  if (!passwordAnchor) return null;
  return expiryFloor && expiryFloor.getTime() > passwordAnchor.getTime()
    ? expiryFloor
    : passwordAnchor;
}

export function isPasswordExpired(
  passwordChangedAt: Date | null,
  createdAt: Date,
  passwordExpiryDays: number | undefined | null,
  expiryFloor: Date | null,
): boolean {
  if (!passwordExpiryDays || passwordExpiryDays <= 0) return false;
  const anchor = expiryAnchor(passwordChangedAt, createdAt, expiryFloor);
  if (!anchor) return false;
  const expiresAt = anchor.getTime() + passwordExpiryDays * DAY_MS;
  return expiresAt < Date.now();
}

/**
 * Whole days from now until the password expires, using the SAME anchor as
 * `isPasswordExpired` so warnings and the login block agree exactly.
 *
 * Rounds UP (`Math.ceil`) so a password 4 days 14 hours out reads as "5 days".
 * Returns:
 *   - `null` when expiry is disabled (`passwordExpiryDays <= 0`) or no anchor.
 *   - `>= 1` when the password is not yet expired.
 *   - `<= 0` when already expired (use `isPasswordExpired` for the authoritative
 *     expired check — this mirrors it: expiresAt < now ⇒ ceil((<0)/DAY) <= 0).
 */
export function daysUntilPasswordExpiry(
  passwordChangedAt: Date | null,
  createdAt: Date,
  passwordExpiryDays: number | undefined | null,
  expiryFloor: Date | null,
): number | null {
  if (!passwordExpiryDays || passwordExpiryDays <= 0) return null;
  const anchor = expiryAnchor(passwordChangedAt, createdAt, expiryFloor);
  if (!anchor) return null;
  const expiresAt = anchor.getTime() + passwordExpiryDays * DAY_MS;
  return Math.ceil((expiresAt - Date.now()) / DAY_MS);
}
