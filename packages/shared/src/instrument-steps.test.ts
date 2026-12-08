import { describe, expect, it } from 'vitest';
import { isWholeStepOfLeastCount, leastCountDecimals, operatingLimitStepProblem } from './instrument-steps.js';

describe('leastCountDecimals', () => {
  it.each([
    [1, 0], [5, 0], [0.5, 1], [0.1, 1], [0.05, 2], [0.01, 2], [1e-7, 7],
  ])('%s has %s decimals', (lc, n) => expect(leastCountDecimals(lc)).toBe(n));

  it('is 0 for a least count that is not above zero or not a number', () => {
    expect(leastCountDecimals(0)).toBe(0);
    expect(leastCountDecimals(-0.1)).toBe(0);
    expect(leastCountDecimals(Number.NaN)).toBe(0);
  });
});

describe('isWholeStepOfLeastCount', () => {
  it('accepts whole steps, including the floating-point ones (2.9 / 0.1 = 28.999…)', () => {
    for (const [v, lc] of [[2, 0.1], [2.9, 0.1], [0.5, 0.1], [1.4, 0.1], [0, 0.1], [50, 1], [52.5, 0.5], [1.96, 0.01], [2.94, 0.01], [-1.5, 0.5]]) {
      expect(isWholeStepOfLeastCount(v, lc), `${v} @ ${lc}`).toBe(true);
    }
  });

  it('refuses values between steps', () => {
    for (const [v, lc] of [[1.96, 0.1], [2.94, 0.1], [0.49, 0.1], [1.47, 0.1], [50.2, 0.5], [2.5, 1]]) {
      expect(isWholeStepOfLeastCount(v, lc), `${v} @ ${lc}`).toBe(false);
    }
  });

  it('refuses a least count that is not above zero, and values that are not numbers', () => {
    expect(isWholeStepOfLeastCount(2, 0)).toBe(false);
    expect(isWholeStepOfLeastCount(2, -0.1)).toBe(false);
    expect(isWholeStepOfLeastCount(Number.NaN, 0.1)).toBe(false);
    expect(isWholeStepOfLeastCount(2, Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe('operatingLimitStepProblem', () => {
  it('is null for whole-step limits (the SOP example and the page defaults)', () => {
    expect(operatingLimitStepProblem({ operatingMin: 2, operatingMax: 2.9, leastCount: 0.1 })).toBeNull();
    expect(operatingLimitStepProblem({ operatingMin: 0.5, operatingMax: 1.4, leastCount: 0.1 })).toBeNull();
    expect(operatingLimitStepProblem({ operatingMin: 0, operatingMax: 100, leastCount: 0.5 })).toBeNull();
    expect(operatingLimitStepProblem({ operatingMin: 1.96, operatingMax: 2.94, leastCount: 0.01 })).toBeNull();
  });

  it('names Operating Min with the steps either side of it', () => {
    expect(operatingLimitStepProblem({ operatingMin: 1.96, operatingMax: 2.9, leastCount: 0.1 }))
      .toBe('Operating Min 1.96 must be a whole step of the Least Count 0.1 (e.g. 1.9 or 2.0)');
  });

  it('names Operating Max when only the maximum is off-step', () => {
    expect(operatingLimitStepProblem({ operatingMin: 2, operatingMax: 2.94, leastCount: 0.1 }))
      .toBe('Operating Max 2.94 must be a whole step of the Least Count 0.1 (e.g. 2.9 or 3.0)');
  });

  it('reports Operating Min first when both are off-step', () => {
    expect(operatingLimitStepProblem({ operatingMin: 50.2, operatingMax: 54.7, leastCount: 0.5 }))
      .toBe('Operating Min 50.2 must be a whole step of the Least Count 0.5 (e.g. 50.0 or 50.5)');
  });

  it('leaves a least count that is not above zero to the caller\'s own check', () => {
    expect(operatingLimitStepProblem({ operatingMin: 1.96, operatingMax: 2.94, leastCount: 0 })).toBeNull();
    expect(operatingLimitStepProblem({ operatingMin: 1.96, operatingMax: 2.94, leastCount: Number.NaN })).toBeNull();
  });
});
