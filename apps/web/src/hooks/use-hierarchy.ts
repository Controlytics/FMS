import { useMemo } from 'react';
import useSWR from 'swr';
import { apiClient } from '@/lib/api-client';

/**
 * Wave 3 (asset-removal) — frontend read hook for the new typed-table
 * hierarchy endpoints landed in Wave 2.
 *
 * Hits `GET /api/hierarchy/tree` and returns the nested
 * Block → Area → AHU → Filter structure. Existing pages still read from
 * the legacy AssetInstance routes; this hook is the bridge for new pages
 * that want to consume the typed-table read path directly.
 */

export type HierarchyFilter = {
  id: string;
  name: string;
  status: string;
  currentLifecycleState: string | null;
};

export type HierarchyAhu = {
  id: string;
  name: string;
  status: string;
  areaId?: string | null;
  blockId?: string | null;
  filters: HierarchyFilter[];
};

export type HierarchyArea = {
  id: string;
  name: string;
  status: string;
  ahus: HierarchyAhu[];
};

export type HierarchyBlock = {
  id: string;
  name: string;
  status: string;
  areas: HierarchyArea[];
  /** A-01 T2.2: AHUs parented directly by the block (no area level). */
  ahus: HierarchyAhu[];
};

/**
 * Audit 2026-09-24: `GET /api/hierarchy/tree` returns a BARE ARRAY of blocks
 * (see the route's response schema), never `{ blocks }`. The hook used to
 * declare `{ blocks: HierarchyBlock[] }`, so every consumer reading
 * `data.blocks` got undefined and the preview page crashed on `.length`.
 * The hook now normalises to this envelope so callers keep one shape.
 */
export type HierarchyTree = {
  blocks: HierarchyBlock[];
};

/** The tree's SWR key. Read it through `useHierarchy` only (see below). */
export const HIERARCHY_TREE_KEY = '/api/hierarchy/tree';

/** The server's answer (a bare array of blocks; a `{ blocks }` envelope is tolerated) as `{ blocks }`, every missing level `[]`. */
export function normaliseHierarchyTree(raw: unknown): HierarchyTree {
  const blocks: HierarchyBlock[] = Array.isArray(raw)
    ? raw
    : ((raw as { blocks?: HierarchyBlock[] } | null | undefined)?.blocks ?? []);
  return {
    blocks: blocks.map((b) => ({
      ...b,
      areas: (b.areas ?? []).map((a) => ({
        ...a,
        ahus: (a.ahus ?? []).map((h) => ({ ...h, filters: h.filters ?? [] })),
      })),
      ahus: (b.ahus ?? []).map((h) => ({ ...h, filters: h.filters ?? [] })),
    })),
  };
}

export interface UseHierarchyOptions {
  /** false = no request (a page that needs the tree for a Super Admin only). Default true. */
  enabled?: boolean;
  /** Poll period in ms (the Filters page refreshes every 30 s). Default: no polling. */
  refreshInterval?: number;
  /** Default false, as before; the Filters page keeps its focus refresh. */
  revalidateOnFocus?: boolean;
}

/**
 * The ONE reader of `/api/hierarchy/tree` (2026-12-02, F-08).
 *
 * SWR keeps one cache entry per key, whatever fetcher filled it. The Filters
 * page and the RFID Track Record cached the server's bare array under this key
 * while this hook cached `{ blocks }`, so opening /hierarchy-preview after the
 * Filters page crashed on `data.blocks.length`, and the reverse crashed the
 * Filters page on `(blocks ?? []) is not iterable` (the shape is served from the
 * cache first). Now:
 *   - the cache holds the server's own answer, unchanged (what the global
 *     fetcher would store too), and the `{ blocks }` shape is built at READ time;
 *   - every page reads the tree through this hook (guarded by
 *     `hooks/__tests__/hierarchy-tree-single-reader.test.ts`).
 * A bare `mutate('/api/hierarchy/tree')` (revalidate) stays safe; never write
 * data into this key by hand.
 */
export function useHierarchy(opts: UseHierarchyOptions = {}) {
  const { enabled = true, refreshInterval, revalidateOnFocus = false } = opts;
  const { data: raw, error, isLoading, mutate } = useSWR<unknown>(
    enabled ? HIERARCHY_TREE_KEY : null,
    // Explicit fetcher (rather than relying on the global SWRConfig
    // default) so this hook is self-contained and unambiguous about
    // going through apiClient — same auth/hard-cutoff/error-mapping
    // path every other authenticated read in the app uses. An empty body
    // is an empty tree (stored as the server's own shape, an array).
    async (url: string) => (await apiClient.get<unknown>(url)) ?? [],
    {
      revalidateOnFocus,
      dedupingInterval: 5000,
      ...(refreshInterval ? { refreshInterval } : {}),
    },
  );
  const data = useMemo(() => (raw === undefined ? undefined : normaliseHierarchyTree(raw)), [raw]);

  return { data, error, isLoading, mutate };
}
