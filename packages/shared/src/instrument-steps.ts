/**
 * THE operating-limit rule of an equipment-group instrument (operator 2026-12-07, "fix the open things").
 *
 * The list an operator picks a reading from (tablet `genOpts`, desktop `generateReadingOptions`, the
 * Equipment Groups page's "Dropdown values" preview) starts at Operating Min and goes up in steps of the
 * Least Count. So both operating limits must be whole steps of the least count: with a least count of
 * 0.1, an Operating Min of 1.96 lists 1.96, 2.06 … 2.86 — 2.0 and 2.5 can never be picked, and an
 * Operating Max of 2.94 never appears.
 *
 * The API refuses it in `validateInstrument` (before the signature); the Equipment Groups page refuses it
 * on Save. Instrument Min / Max (what the gauge can show) are not stepped and are not checked here.
 */

/** Tolerance on value / leastCount: 2.9 / 0.1 is 28.999999999999996 in floating point. */
const STEP_TOLERANCE = 1e-6;

/** Decimals of a least count: 1 → 0, 0.5 → 1, 0.1 → 1, 0.05 → 2, 1e-7 → 7. */
export function leastCountDecimals(leastCount: number): number {
  if (!Number.isFinite(leastCount) || leastCount <= 0) return 0;
  const str = leastCount.toString();
  if (str.includes('e-')) return parseInt(str.split('e-')[1], 10);
  return str.includes('.') ? str.split('.')[1].length : 0;
}

/** True when `value` is a whole number of `leastCount` steps (0, 0.1, 0.2 … for 0.1). */
export function isWholeStepOfLeastCount(value: number, leastCount: number): boolean {
  if (!Number.isFinite(value) || !Number.isFinite(leastCount) || leastCount <= 0) return false;
  const steps = value / leastCount;
  return Math.abs(steps - Math.round(steps)) < STEP_TOLERANCE;
}

/**
 * Why the operating limits cannot be saved, or null when both are whole steps. A least count that is
 * not above zero is reported by the caller's own check ("Least Count must be > 0"), so it returns null.
 * Example: "Operating Min 1.96 must be a whole step of the Least Count 0.1 (e.g. 1.9 or 2.0)".
 */
export function operatingLimitStepProblem(inst: { operatingMin: number; operatingMax: number; leastCount: number }): string | null {
  const { leastCount } = inst;
  if (!Number.isFinite(leastCount) || leastCount <= 0) return null;
  const decimals = leastCountDecimals(leastCount);
  const fmt = (n: number) => n.toFixed(decimals);
  for (const [label, value] of [['Operating Min', inst.operatingMin], ['Operating Max', inst.operatingMax]] as const) {
    if (isWholeStepOfLeastCount(value, leastCount)) continue;
    const steps = value / leastCount;
    const below = Math.floor(steps) * leastCount;
    const above = Math.ceil(steps) * leastCount;
    return `${label} ${value} must be a whole step of the Least Count ${leastCount} (e.g. ${fmt(below)} or ${fmt(above)})`;
  }
  return null;
}
