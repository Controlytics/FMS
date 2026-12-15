import type { ScopedMutator } from 'swr';

/**
 * Drop every server answer the page holds in memory (FE-07, security audit
 * 2026-12-10; DECISIONS #79).
 *
 * Signing out moves to the sign-in page without reloading it, so the data
 * cache (SWR) used to survive into the NEXT user's session in the same tab:
 * until each page fetched again, that user saw the previous user's copies, e.g.
 * their notifications, My Tasks, or the list of actions that ask for a
 * password (`/api/config/action-reauth/my-actions`, which `useReauth` reads to
 * decide whether to prompt). The server always decided; the screen did not.
 *
 * Called at every sign-out (`useAuth().logout`, the Sign out button and the idle
 * sign-out) and at every sign-in (web and tablet), with the mutator of the
 * cache the caller sits under (`useSWRConfig().mutate`). A 401 sign-out reloads
 * the page (`api-client.ts`), which drops it anyway.
 *
 * Nothing refetches here: the pages that follow fetch on mount. A hook mounted
 * above the router keeps working: branding falls back to its stored copy while
 * its data is empty. The tablet's offline reference copies (IndexedDB: filters,
 * tags, checklists) are site data the next operator needs offline and are NOT
 * touched.
 */
export function clearPageDataCache(mutate: ScopedMutator): Promise<unknown> {
  return mutate(() => true, undefined, { revalidate: false });
}
