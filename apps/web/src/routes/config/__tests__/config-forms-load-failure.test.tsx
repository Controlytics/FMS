/**
 * Settings forms never show their built-in defaults as if they were the saved
 * settings (2026-12-02).
 *
 * Every page below seeds its form from a GET. Before the answer, or when the read
 * failed, the form held the page's DEFAULTS; on a failed load they were shown as
 * if saved, with Save enabled, and one click wrote them over the real settings.
 * `formLoadGate` (components/ui/load-error.tsx) now:
 *   - shows LoadError + Retry INSTEAD of the form when a read the form needs
 *     failed (no defaults on screen, no Save at all);
 *   - keeps Save disabled until every read the form needs has arrived.
 *
 * Two patterns: a draft copied from the read (useState + useEffect) and a
 * react-hook-form fed by `values: data`. Each page is driven through the real
 * SWR -> apiClient -> fetch path with its settings read answering 500.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, fireEvent, within, configure } from '@testing-library/react';
import { Routes, Route } from 'react-router-dom';
import { mockApi, renderPage, type MockRoute } from '@/test-utils/page-harness';
import { SUPER_ADMIN, commonRoutes, resetEnv } from './config-test-helpers';
import { ExportOptionsPage } from '../export-options';
import { ReportPageTitlesPage } from '../report-page-titles';
import { ReportLabelsPage } from '../report-labels';
import { ReportSignatoriesPage } from '../report-signatories';
import { PaginationConfigPage } from '../pagination';
import { AuditTemplatesConfigPage } from '../audit-templates';
import { AccessMatrixPage } from '../access-matrix';
import { ReplacementScheduleFiltersPage } from '../replacement-schedule-filters';
import { OfflineCacheConfigPage } from '../offline-cache';
import { DatetimeConfigPage } from '../datetime';
import { PasswordPolicyPage } from '../password-policy';
import LdapConfigPage from '../ldap';
import { UserIdConfigPage } from '../user-id';
import { CleaningProfileAssignmentPage } from '../cleaning-profile-assignment';
import { CleaningProfileEditorPage } from '../../filter-management/cleaning-profile-editor';

afterEach(resetEnv);
configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 30_000 });

const ROLES = [{ name: 'ADMIN', displayName: 'Administrator' }, { name: 'SUPER_ADMIN', displayName: 'Super Admin' }];
const boom = (path: string): MockRoute => ({ path, status: 500, body: { error: 'INTERNAL', message: 'settings store down' } });
/** Reads the pages make besides their settings: answered normally. */
const supporting: MockRoute[] = [
  { path: '/api/roles/active', body: ROLES },
  { path: '/api/config/registry/manifest', body: [] },
  { path: '/api/filter-cleaning-profiles', body: { data: [] } },
  { path: '/api/hierarchy/blocks', body: { data: [] } },
  { path: '/api/hierarchy/areas', body: { data: [] } },
  { path: '/api/hierarchy/ahus', body: { data: [] } },
  { path: '/api/hierarchy/filters', body: { data: [] } },
  { path: '/api/checklist-profiles', body: { data: [] } },
  { path: '/api/config/report-labels/current', body: {} },
  // a page's OTHER settings reads answer, so the failing one is the one reported
  { path: '/api/config/pm-schedule-filters', body: {} },
  { path: '/api/config/replacement-schedule-filters', body: {} },
  { path: '/api/config/cleaning-profile-assignment', body: { mode: 'BY_ENTITY', rules: [] } },
  ...commonRoutes(),
];

/** [page, its settings read, what the error names, how to mount it]. */
const PAGES: Array<[string, () => React.ReactElement, string, string, { route?: string; path?: string }?]> = [
  ['Export options', () => <ExportOptionsPage />, '/api/config/export-options', 'the export options'],
  ['Report identity', () => <ReportPageTitlesPage />, '/api/config/report-page-titles', 'the report identity'],
  ['Report labels', () => <ReportLabelsPage />, '/api/config/report-labels/current', 'the report labels'],
  ['Report signatories', () => <ReportSignatoriesPage />, '/api/config/report-signatories', 'the report signatories'],
  ['Pagination', () => <PaginationConfigPage />, '/api/config/pagination', 'the pagination settings'],
  ['Audit templates', () => <AuditTemplatesConfigPage />, '/api/config/audit-templates', 'the audit templates'],
  ['Configuration access', () => <AccessMatrixPage />, '/api/config/access-matrix', 'the configuration access settings'],
  ['Schedule AHU filters (PM)', () => <ReplacementScheduleFiltersPage />, '/api/config/pm-schedule-filters', 'the schedule filter settings'],
  ['Schedule AHU filters (replacement)', () => <ReplacementScheduleFiltersPage />, '/api/config/replacement-schedule-filters', 'the schedule filter settings'],
  ['Offline cache', () => <OfflineCacheConfigPage />, '/api/config/offline-cache', 'the offline cache settings'],
  ['Date / time', () => <DatetimeConfigPage />, '/api/config/datetime', 'the date and time settings'],
  ['Password policy', () => <PasswordPolicyPage />, '/api/config/password-policy', 'the password policy'],
  ['LDAP', () => <LdapConfigPage />, '/api/ldap/config', 'the LDAP settings'],
  ['User ID', () => <UserIdConfigPage />, '/api/config/user-id', 'the user ID settings'],
  ['Cleaning profile assignment', () => <CleaningProfileAssignmentPage />, '/api/config/cleaning-profile-assignment', 'the cleaning profile assignment'],
  ['Cleaning profile assignment (its profiles)', () => <CleaningProfileAssignmentPage />, '/api/filter-cleaning-profiles', 'the cleaning profile assignment'],
  ['Cleaning profile editor', () => <Routes><Route path="/filter-cleaning-profiles/:id/edit" element={<CleaningProfileEditorPage />} /></Routes>,
    '/api/filter-cleaning-profiles/p1', 'the cleaning profile', { route: '/filter-cleaning-profiles/p1/edit' }],
];

const saveButtons = () => screen.queryAllByRole('button', { name: /^(Save( Changes| Configuration| Pipeline| Version)?|Saving)/i });

describe('a settings read that fails shows the error, never the defaults, and offers no Save', () => {
  it.each(PAGES)('%s', async (_name, ui, failing, what, mount) => {
    const api = mockApi([boom(failing), ...supporting]);
    renderPage(ui(), { user: SUPER_ADMIN, api, route: mount?.route ?? '/' });
    const alert = (await screen.findAllByRole('alert')).find((a) => a.textContent?.includes(`Could not load ${what}`));
    expect(alert, `no "Could not load ${what}"`).toBeTruthy();
    expect(alert).toHaveTextContent('settings store down');
    expect(within(alert!).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    // the form (and its defaults) is not on the page; there is nothing to save
    expect(saveButtons().filter((b) => !(b as HTMLButtonElement).disabled)).toEqual([]);
    expect(screen.queryAllByRole('textbox').filter((t) => !(t as HTMLInputElement).disabled)).toEqual([]);
  });
});

describe('Save waits for the saved settings; Retry brings the form back', () => {
  it('draft pattern (User ID: no dirty check guarded it): Save is disabled while the read is pending', async () => {
    let release: (v: Response) => void = () => {};
    const api = mockApi([...supporting]);
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (new URL(url, 'http://localhost').pathname === '/api/config/user-id') {
        return new Promise<Response>((r) => { release = r; });
      }
      return inner(input, init);
    }));
    renderPage(<UserIdConfigPage />, { user: SUPER_ADMIN, api });
    const save = await screen.findByRole('button', { name: 'Save Configuration' });
    expect(save).toBeDisabled();
    release(new Response(JSON.stringify({ format: 'NUMBERS_ONLY', length: 4, prefix: '', prefixSeparator: '-', letterCase: 'UPPERCASE', autoGenerate: false, startNumber: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    expect(await screen.findByRole('button', { name: 'Save Configuration' })).toBeDisabled(); // loaded, unchanged
  });

  it('draft pattern: after a failure, Retry loads the saved settings into the form', async () => {
    const fail = boom('/api/config/export-options');
    const api = mockApi([fail, { path: '/api/config/export-options', body: { ADMIN: { audit: 'PDF' } } }, ...supporting]);
    renderPage(<ExportOptionsPage />, { user: SUPER_ADMIN, api });
    const alert = (await screen.findAllByRole('alert')).find((a) => a.textContent?.includes('Could not load the export options'))!;
    api.routes.splice(api.routes.indexOf(fail), 1);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    const save = await screen.findByRole('button', { name: 'Save Changes' });
    expect(save).toBeDisabled(); // loaded, nothing changed yet
    expect(screen.queryByText('Could not load the export options')).toBeNull();
  });

  it('react-hook-form pattern (date / time): after a failure, Retry brings the form with the saved values', async () => {
    const fail = boom('/api/config/datetime');
    const api = mockApi([fail, { path: '/api/config/datetime', body: { dateFormat: 'MM/DD/YYYY', timeFormat: '24-hour', timezone: 'UTC' } }, ...supporting]);
    renderPage(<DatetimeConfigPage />, { user: SUPER_ADMIN, api });
    const alert = (await screen.findAllByRole('alert')).find((a) => a.textContent?.includes('Could not load the date and time settings'))!;
    expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
    api.routes.splice(api.routes.indexOf(fail), 1);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });
});
