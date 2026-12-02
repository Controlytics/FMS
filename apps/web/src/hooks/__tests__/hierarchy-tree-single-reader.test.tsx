/**
 * F-08 (2026-12-02): `/api/hierarchy/tree` is read through ONE hook.
 *
 * SWR keeps one cache entry per key, whatever fetcher filled it. The Filters
 * page and the RFID Track Record cached the server's bare array under this key,
 * `useHierarchy` cached `{ blocks }`, and the page opened second was served the
 * other shape from the cache: /hierarchy-preview after the Filters page crashed
 * on `data.blocks.length`, the Filters page after the preview on
 * `(blocks ?? []) is not iterable`. Verified in a browser (report D7).
 *
 *  1. Both orders, through the real pages and ONE shared SWR cache.
 *  2. A source guard: no other file reads the key with its own useSWR, and no
 *     file writes data into it by hand (a bare revalidation is fine).
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, configure } from '@testing-library/react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { Routes, Route, useNavigate } from 'react-router-dom';
import { renderPage } from '@/test-utils/page-harness';
import { usePageTestLifecycle, SA } from '@/routes/filter-management/__tests__/fm-test-kit';
import { setupApi } from '@/routes/filter-management/__tests__/filter-list-fixtures';
import { FilterListPage } from '@/routes/filter-management/filter-list';
import { HierarchyPreviewPage } from '@/routes/hierarchy-preview';

usePageTestLifecycle();
configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 30000 });

/** Two real pages under one router and ONE SWR cache, with buttons to move between them. */
function TwoPages() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate('/hierarchy-preview')}>open preview</button>
      <button type="button" onClick={() => navigate('/filter-list')}>open filters</button>
      <Routes>
        <Route path="/filter-list" element={<FilterListPage />} />
        <Route path="/hierarchy-preview" element={<HierarchyPreviewPage />} />
      </Routes>
    </>
  );
}

describe('one /api/hierarchy/tree shape across pages', () => {
  it('Filters page first, then the hierarchy preview: both render from the shared cache', async () => {
    const api = setupApi();
    renderPage(<TwoPages />, { user: SA, api, route: '/filter-list' });
    expect(await screen.findByText('Block Alpha')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'open preview' }));
    // The preview names the endpoint it reads, and lists the same blocks.
    expect(await screen.findByText('GET /api/hierarchy/tree')).toBeInTheDocument();
    expect(await screen.findByText('Block Alpha')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });

  it('the hierarchy preview first, then the Filters page', async () => {
    const api = setupApi();
    renderPage(<TwoPages />, { user: SA, api, route: '/hierarchy-preview' });
    expect(await screen.findByText('Block Alpha')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'open filters' }));
    expect(await screen.findByText('Total Blocks')).toBeInTheDocument();
    expect(screen.getByText('Block Alpha')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────

const SRC = resolve(__dirname, '../..');
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === '__tests__' || name === 'test-utils' || name === 'node_modules') continue;
      out.push(...sourceFiles(p));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

describe('source guard: useHierarchy is the tree\'s only reader', () => {
  const files = sourceFiles(SRC).map((p) => ({ rel: relative(SRC, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') }));

  it('no file but hooks/use-hierarchy.ts passes the tree key to an SWR hook', () => {
    // useSWR( / useSWRImmutable( / useSWR<T>( ... with the key in its first argument.
    const reader = /useSWR\w*\s*(?:<[^>]*>)?\s*\(\s*[^,]*hierarchy\/tree/;
    const offenders = files.filter((f) => f.rel !== 'hooks/use-hierarchy.ts' && reader.test(f.text)).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  it('no file writes data into the tree key by hand (revalidation only)', () => {
    const writer = /mutate\(\s*['"`]\/api\/hierarchy\/tree['"`]\s*,/;
    const offenders = files.filter((f) => writer.test(f.text)).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  it('the two pages that broke now read through the hook', () => {
    const read = (rel: string) => files.find((f) => f.rel === rel)!.text;
    expect(read('routes/filter-management/filter-list.tsx')).toMatch(/useHierarchy\(/);
    expect(read('routes/filter-management/rfid-track-record.tsx')).toMatch(/useHierarchy\(/);
  });
});
