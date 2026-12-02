/**
 * Tablet operations page — F-20 (production-readiness 2026-11-17, fixed
 * 2026-12-02). The page refreshes two offline lists while online:
 * `checklist-profiles` (offline checklist resolution reads it as EVERY active
 * profile) and `active-profiles`. It asked without a limit, so the API answered
 * its default page (50 / 20) and the page OVERWROTE the full list the offline
 * sync stores — above 50 checklist profiles an offline checklist could miss.
 * Now both are read whole (the full sync's own query) and a one-page answer
 * never replaces a cached list.
 *
 * Same harness and boundary fakes as ops-views.test.tsx.
 */
import { describe, it, expect, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { useMobileLifecycle, cachedValue, flush } from './support/mobile-kit';
import { renderOps } from './support/ops-harness';
import { ALL_ROWS } from '@/lib/page-size';

vi.mock('@/lib/connectivity', async () => (await import('./support/fakes')).connectivityModule);
vi.mock('@/lib/sync-engine', async () => (await import('./support/fakes')).syncEngineModule);
vi.mock('@/lib/rfid-bridge', async () => (await import('./support/fakes')).rfidBridgeModule);
vi.mock('../../filter-management/components/drying-filters-panel', () => ({ DryingFiltersPanel: () => null }));

useMobileLifecycle();

const CL = (id: string) => ({ id, name: `Checklist ${id}`, isActive: true, version: 1, questions: [] });
const CP = (id: string) => ({ id, name: `Profile ${id}`, stages: [], connections: [] });

describe('F-20: the offline checklist / cleaning-profile lists', () => {
  it('are read WHOLE, with the same query the offline sync uses', async () => {
    const { api } = await renderOps();
    await waitFor(() => expect(api.calls('GET', '/api/checklist-profiles').length).toBeGreaterThan(0));
    await waitFor(() => expect(api.calls('GET', '/api/filter-cleaning-profiles').length).toBeGreaterThan(0));
    const checklistQuery = api.calls('GET', '/api/checklist-profiles')[0].query;
    expect(checklistQuery.get('limit')).toBe(String(ALL_ROWS));
    expect(checklistQuery.get('isActive')).toBe('true');
    expect(checklistQuery.get('expand')).toBe('questions');
    const profileQuery = api.calls('GET', '/api/filter-cleaning-profiles')[0].query;
    expect(profileQuery.get('limit')).toBe(String(ALL_ROWS));
    expect(profileQuery.get('status')).toBe('ACTIVE');
    expect(profileQuery.get('expand')).toBe('stages,connections');
  });

  it('a one-page answer (fewer rows than total) never overwrites the cached full lists; each profile row is still cached', async () => {
    const { api } = await renderOps({
      cache: {
        'checklist-profiles': [CL('cl1'), CL('cl2'), CL('cl3')],
        'active-profiles': [CP('p1'), CP('p2')],
      },
      routes: [
        { path: '/api/checklist-profiles', body: { data: [CL('cl1')], total: 3, page: 1, limit: 50 } },
        { path: '/api/filter-cleaning-profiles', body: { data: [CP('p1')], total: 2, page: 1, limit: 20 } },
      ],
    });
    await waitFor(() => expect(api.calls('GET', '/api/checklist-profiles').length).toBeGreaterThan(0));
    await waitFor(() => expect(cachedValue('active-profile-p1')).toEqual(CP('p1')));
    await flush(50);
    expect(cachedValue('checklist-profiles')).toEqual([CL('cl1'), CL('cl2'), CL('cl3')]);
    expect(cachedValue('active-profiles')).toEqual([CP('p1'), CP('p2')]);
  });

  it('a whole answer (rows = total) replaces the cached lists', async () => {
    await renderOps({
      cache: { 'checklist-profiles': [CL('old')], 'active-profiles': [CP('old')] },
      routes: [
        { path: '/api/checklist-profiles', body: { data: [CL('cl1'), CL('cl2')], total: 2 } },
        { path: '/api/filter-cleaning-profiles', body: { data: [CP('p1')], total: 1 } },
      ],
    });
    await waitFor(() => expect(cachedValue('checklist-profiles')).toEqual([CL('cl1'), CL('cl2')]));
    await waitFor(() => expect(cachedValue('active-profiles')).toEqual([CP('p1')]));
  });
});
