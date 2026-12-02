/** lib/paged-export.ts (2026-12-02, F-21): an export reads every row, and refuses on the first read's total. */
import { describe, it, expect, vi } from 'vitest';
import { readAllForExport, pinOpenEnd, EXPORT_READ_PAGE_SIZE } from '../paged-export';

/** A server holding `n` rows, paging like the APIs do (exact total on every page). */
function server(n: number, opts: { total?: boolean } = {}) {
  const rows = Array.from({ length: n }, (_, i) => i + 1);
  return vi.fn(async (page: number, size: number) => ({
    data: rows.slice((page - 1) * size, page * size),
    ...(opts.total === false ? {} : { total: n }),
  }));
}

describe('readAllForExport', () => {
  it('a first small read for the total, then ONE read of every row (no page-after-page OFFSET)', async () => {
    const fetchPage = server(450);
    const r = await readAllForExport(fetchPage, 10_000);
    expect(r).toEqual({ tooLarge: false, rows: Array.from({ length: 450 }, (_, i) => i + 1), total: 450 });
    expect(fetchPage.mock.calls).toEqual([[1, EXPORT_READ_PAGE_SIZE], [1, 450]]);
  });

  it('ties in the sort key cannot repeat or skip a row: only page 1 is ever asked for', async () => {
    // A server whose order of tied rows differs on every call (what Postgres may
    // do for ORDER BY created_at with equal values): with OFFSET paging the
    // second page could repeat a row of the first and never return another.
    const tied = ['a', 'b', 'c', 'd', 'e'];
    let call = 0;
    const fetchPage = vi.fn(async (page: number, size: number) => {
      const order = call++ % 2 === 0 ? tied : [...tied].reverse();
      return { data: order.slice((page - 1) * size, page * size), total: tied.length };
    });
    const r = await readAllForExport(fetchPage, 100, 2);
    expect(r.tooLarge === false && [...r.rows].sort()).toEqual(tied);
    expect(new Set(r.tooLarge === false ? r.rows : []).size).toBe(5);
    expect(fetchPage.mock.calls.every(([page]) => page === 1)).toBe(true);
  });

  it('everything on the first read: no second read', async () => {
    const fetchPage = server(150);
    const r = await readAllForExport(fetchPage, 10_000);
    expect(r.tooLarge === false && r.rows.length).toBe(150);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    const exact = server(EXPORT_READ_PAGE_SIZE);
    await readAllForExport(exact, 10_000);
    expect(exact).toHaveBeenCalledTimes(1);
  });

  it('refuses on the first read\'s total when it is over the limit, reading nothing more', async () => {
    const fetchPage = server(20_000);
    expect(await readAllForExport(fetchPage, 10_000)).toEqual({ tooLarge: true, total: 20_000 });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('exactly the limit is allowed', async () => {
    const r = await readAllForExport(server(10), 10, 4);
    expect(r).toEqual({ tooLarge: false, rows: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], total: 10 });
  });

  it('a short first page is everything the server has, whatever its total said (rows deleted meanwhile)', async () => {
    const fetchPage = vi.fn(async () => ({ data: [1, 2], total: 10 }));
    expect(await readAllForExport(fetchPage, 100, 4)).toEqual({ tooLarge: false, rows: [1, 2], total: 10 });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('a server that sends no total: pages until a short page, and stops once past the limit', async () => {
    const all = server(7, { total: false });
    expect(await readAllForExport(all, 100, 3)).toEqual({ tooLarge: false, rows: [1, 2, 3, 4, 5, 6, 7], total: 7 });
    expect(all.mock.calls).toEqual([[1, 3], [2, 3], [3, 3]]);

    const big = server(50, { total: false });
    expect(await readAllForExport(big, 5, 3)).toEqual({ tooLarge: true, total: 6 });
    expect(big).toHaveBeenCalledTimes(2);

    expect(await readAllForExport(server(10, { total: false }), 2, 3)).toEqual({ tooLarge: true, total: 3 });
  });

  it('an empty selection is an empty export; a missing body is an empty page', async () => {
    expect(await readAllForExport(server(0), 10)).toEqual({ tooLarge: false, rows: [], total: 0 });
    expect(await readAllForExport(async () => undefined, 10)).toEqual({ tooLarge: false, rows: [], total: 0 });
    expect(await readAllForExport(vi.fn().mockResolvedValueOnce({ data: [1, 2], total: 3 }).mockResolvedValueOnce(null), 10, 2))
      .toEqual({ tooLarge: false, rows: [], total: 3 });
  });

  it('a failed read fails the export (the caller reports it)', async () => {
    const fetchPage = vi.fn(async (_page: number, size: number) => { if (size > 2) throw new Error('Query timed out'); return { data: [1, 2], total: 4 }; });
    await expect(readAllForExport(fetchPage, 100, 2)).rejects.toThrow('Query timed out');
  });
});

describe('pinOpenEnd', () => {
  const now = new Date('2026-12-02T06:30:00.000Z');
  it('keeps a To the page set', () => {
    expect(pinOpenEnd('2026-11-30', '', now)).toBe('2026-11-30');
  });
  it('pins an open end to the moment the export started', () => {
    expect(pinOpenEnd('', '', now)).toBe('2026-12-02T06:30:00.000Z');
    expect(pinOpenEnd('', '2026-11-01', now)).toBe('2026-12-02T06:30:00.000Z');
  });
  it('leaves it open when From starts after that moment (pinning would invert the range)', () => {
    expect(pinOpenEnd('', '2099-01-01', now)).toBe('');
    expect(pinOpenEnd('', '2099-01-01T08:00:00.000Z', now)).toBe('');
    // an unreadable From is the server's to refuse; the end is still pinned
    expect(pinOpenEnd('', 'not-a-date', now)).toBe('2026-12-02T06:30:00.000Z');
  });
});
