/**
 * SEC-15 (operator 2026-12-14): the list-size walk. The routes are covered end to end by e2e/sec15-list-limit.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { findOversizedList, isListLimitExempt, MAX_LIST_ITEMS, LIST_LIMIT_EXEMPT_ROUTES } from '../list-size-guard.js';

describe('findOversizedList', () => {
  it('the limit is the shared 5,000; only a report sent for review is exempt (operator decisions; bulk-operate limited since WAPT-43)', () => {
    expect(MAX_LIST_ITEMS).toBe(5000);
    expect([...LIST_LIMIT_EXEMPT_ROUTES]).toEqual(['POST /api/report-reviews']);
  });

  it('an exemption is for its method and route only, with or without a trailing slash', () => {
    expect(isListLimitExempt('POST', '/api/report-reviews')).toBe(true);
    expect(isListLimitExempt('post', '/api/report-reviews/')).toBe(true);
    expect(isListLimitExempt('POST', '/api/filters/bulk-operate')).toBe(false); // WAPT-43 (operator 2026-12-19, #103)
    expect(isListLimitExempt('PUT', '/api/report-reviews')).toBe(false);
    expect(isListLimitExempt('POST', '/api/report-reviews/:id/review')).toBe(false);
    expect(isListLimitExempt('POST', '/api/filters/:id/advance')).toBe(false);
    expect(isListLimitExempt('POST', undefined)).toBe(false);
    expect(isListLimitExempt('GET', '/')).toBe(false);
  });

  it('finds a top-level list over the limit, by name', () => {
    expect(findOversizedList({ ids: Array(5001).fill('x') })).toEqual({ field: 'ids', items: 5001 });
  });

  it('a list of exactly the limit, or bodies without lists, pass', () => {
    expect(findOversizedList({ ids: Array(5000).fill('x') })).toBeNull();
    expect(findOversizedList({ a: 1, b: 'x', c: null, d: { e: true } })).toBeNull();
  });

  it('a bare list as the body is named "(body)"', () => {
    expect(findOversizedList(Array(6).fill(1), 5)).toEqual({ field: '(body)', items: 6 });
  });

  it('finds a list at any depth, through objects and lists, with its path', () => {
    const body = { roles: [{ name: 'A', permissions: ['x'] }, { name: 'B', permissions: Array(4).fill('p') }] };
    expect(findOversizedList(body, 3)).toEqual({ field: 'roles[1].permissions', items: 4 });
  });

  it('a very deep body does not overflow the stack (the walk is iterative)', () => {
    let deep: any = { leaf: Array(3).fill(0) };
    for (let i = 0; i < 100_000; i++) deep = { n: deep };
    expect(findOversizedList(deep, 2)?.items).toBe(3);
  });

  it('non-JSON bodies are not walked (null, text, a Buffer)', () => {
    expect(findOversizedList(null)).toBeNull();
    expect(findOversizedList('a,b,c')).toBeNull();
    expect(findOversizedList(Buffer.alloc(10_000))).toBeNull();
    expect(findOversizedList({ file: Buffer.alloc(10_000) })).toBeNull();
  });
});
