import { describe, it, expect } from 'vitest';
import { MAX_LIST_ITEMS, inPieces } from './list-limit.js';

describe('SEC-15: the list limit and inPieces', () => {
  it('is 5,000 (the operator decision of 2026-12-14)', () => {
    expect(MAX_LIST_ITEMS).toBe(5000);
  });

  it('cuts a list into consecutive pieces of at most the size, keeping order and every item', () => {
    const ids = Array.from({ length: 12_001 }, (_, i) => `id-${i}`);
    const pieces = inPieces(ids);
    expect(pieces.map((p) => p.length)).toEqual([5000, 5000, 2001]);
    expect(pieces.flat()).toEqual(ids);
  });

  it('a list of exactly the size is one piece; a shorter one is itself', () => {
    expect(inPieces(Array(5000).fill('x'))).toHaveLength(1);
    expect(inPieces(['a', 'b'], 2)).toEqual([['a', 'b']]);
    expect(inPieces(['a', 'b', 'c'], 2)).toEqual([['a', 'b'], ['c']]);
  });

  it('an empty list is one empty piece, so the caller still sends once', () => {
    expect(inPieces([])).toEqual([[]]);
  });

  it('refuses a size that is not a positive whole number', () => {
    expect(() => inPieces([1], 0)).toThrow(RangeError);
    expect(() => inPieces([1], 1.5)).toThrow(RangeError);
  });
});
