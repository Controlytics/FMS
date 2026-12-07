/**
 * Tablet shell — the AHU and FCR home tiles (2026-12-01, AHU ON/OFF + FCR).
 *
 * The "AHU is ON" popup tells an operator to raise a request to switch the AHU
 * OFF, so the tablet must reach the AHU page; the FCR page likewise. Lead
 * decision: two home tiles that render the WEB pages themselves (AhuStatePage,
 * FcrPage), the way Stage Approvals renders StageApprovalsPage — never a tablet
 * copy. Each tile needs its tablet feature (`ahu_state` / `fcr`) AND one of the
 * page's permissions (view, request or approve); SUPER_ADMIN bypasses both.
 * Online-only: the states, queues and signatures are server state.
 *
 * The two pages are stubs here (their own suites test them); this file proves
 * the wrapper opens THEM, and only for a user who may.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useMobileLifecycle, flush, OPERATOR, SA } from './support/mobile-kit';
import { renderWrapper } from './support/wrapper-harness';
import { setOnline, back } from './support/fakes';

vi.mock('@/lib/connectivity', async () => (await import('./support/fakes')).connectivityModule);
vi.mock('@/lib/sync-engine', async () => (await import('./support/fakes')).syncEngineModule);
vi.mock('@/lib/sync-since', async () => (await import('./support/fakes')).syncSinceModule);
vi.mock('@/lib/offline-sync-service', async (orig) => ({ ...(await orig() as any), syncAllDataForOffline: (await import('./support/fakes')).fakeSyncAllDataForOffline }));
vi.mock('@capacitor/app', async () => (await import('./support/fakes')).capacitorAppModule);
vi.mock('../mobile-operations', () => ({ MobileOperationsPage: () => <div data-testid="ops" /> }));
// The stubs keep the Android-back hook the wrapper hands them (like Stage Approvals).
const pages = vi.hoisted(() => ({ ahu: null as any, fcr: null as any, ahuTab: undefined as string | undefined, fcrTab: undefined as string | undefined, fcrClean: null as any }));
vi.mock('../../ahu-state', () => ({ AhuStatePage: ({ overlayBackRef, initialTab }: any) => { pages.ahu = overlayBackRef; pages.ahuTab = initialTab; return <div>AHU web page</div>; } }));
vi.mock('../../fcr', () => ({ FcrPage: ({ overlayBackRef, initialTab, onCleanItem }: any) => { pages.fcr = overlayBackRef; pages.fcrTab = initialTab; pages.fcrClean = onCleanItem; return <div>FCR web page</div>; } }));

useMobileLifecycle();

const tile = (name: 'AHU' | 'FCR') => screen.queryByRole('button', { name: new RegExp(`^${name}\\b`) });
const withPerms = (...perms: string[]) => ({ ...OPERATOR, permissions: [...OPERATOR.permissions!, ...perms] });
const pressBack = async () => { await waitFor(() => expect(back.handler).toBeTypeOf('function')); await act(async () => { back.handler!(); }); };

describe('AHU and FCR tiles — who sees them', () => {
  it('an operator with neither page permission sees neither tile', async () => {
    renderWrapper();
    await screen.findByText('Scan stations');
    expect(tile('AHU')).toBeNull();
    expect(tile('FCR')).toBeNull();
    await flush();
  });

  it('a view, request or approve permission each shows its tile', async () => {
    for (const [perm, shows] of [
      ['AHU_STATE_VIEW', 'AHU'], ['AHU_STATE_REQUEST', 'AHU'], ['AHU_STATE_APPROVE', 'AHU'],
      ['FCR_VIEW', 'FCR'], ['FCR_REQUEST', 'FCR'], ['FCR_APPROVE', 'FCR'],
    ] as const) {
      const view = renderWrapper({ user: withPerms(perm) });
      await screen.findByText('Scan stations');
      expect(tile(shows), perm).not.toBeNull();
      expect(tile(shows === 'AHU' ? 'FCR' : 'AHU'), perm).toBeNull();
      await flush();
      view.unmount();
    }
  });

  it('a configured tablet allowlist without the feature hides the tile despite the permission; with it, shows', async () => {
    let view = renderWrapper({ user: withPerms('AHU_STATE_VIEW', 'FCR_VIEW'), tabletAccess: { configured: true, allowed: ['login', 'fcr'] } });
    await screen.findByText('Scan stations');
    await waitFor(() => expect(tile('AHU')).toBeNull());
    expect(tile('FCR')).not.toBeNull();
    await flush();
    view.unmount();
    view = renderWrapper({ user: withPerms('AHU_STATE_VIEW', 'FCR_VIEW'), tabletAccess: { configured: true, allowed: ['login', 'ahu_state'] } });
    await screen.findByText('Scan stations');
    await waitFor(() => expect(tile('FCR')).toBeNull());
    expect(tile('AHU')).not.toBeNull();
    await flush();
  });

  it('SUPER_ADMIN sees both', async () => {
    renderWrapper({ user: SA });
    await screen.findByText('Scan stations');
    expect(tile('AHU')).not.toBeNull();
    expect(tile('FCR')).not.toBeNull();
    await flush();
  });
});

describe('AHU and FCR tiles — what they open', () => {
  it('AHU opens the WEB AHU page on its AHUs tab; Android back returns Home', async () => {
    renderWrapper({ user: withPerms('AHU_STATE_REQUEST') });
    fireEvent.click(await screen.findByRole('button', { name: /^AHU\b/ }));
    expect(await screen.findByText('AHU web page')).toBeInTheDocument();
    expect(pages.ahuTab).toBe('ahus');
    await pressBack();
    expect(await screen.findByText('Scan stations')).toBeInTheDocument();
    await flush();
  });

  it('on either page Android back first lets the page close its own prompt / dialog, then returns Home', async () => {
    for (const [name, key] of [['AHU', 'ahu'], ['FCR', 'fcr']] as const) {
      const view = renderWrapper({ user: withPerms('AHU_STATE_VIEW', 'FCR_VIEW') });
      fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}\\b`) }));
      expect(await screen.findByText(`${name} web page`)).toBeInTheDocument();
      expect(pages[key]).toBeTruthy();
      pages[key].current = () => true; // a dialog was open and closed
      await pressBack();
      expect(screen.getByText(`${name} web page`)).toBeInTheDocument();
      pages[key].current = () => false; // nothing open
      await pressBack();
      expect(await screen.findByText('Scan stations')).toBeInTheDocument();
      await flush();
      view.unmount();
    }
  });

  it('tapping an AHU ON/OFF request notification opens the AHU page on its Requests tab and marks it read (2026-12-05)', async () => {
    const N = [
      { id: 'n1', type: 'AHU_STATE_REQUESTED', title: 'AHU ON request to switch (1 AHU)', message: 'op1 requested AHU-01 to be switched ON.', isRead: false, createdAt: '2026-12-05T06:00:00.000Z' },
      { id: 'n2', type: 'GENERAL', title: 'Heads up', message: 'Shift change', isRead: false, createdAt: '2026-12-05T05:00:00.000Z' },
    ];
    const { api } = renderWrapper({
      user: withPerms('AHU_STATE_VIEW', 'AHU_STATE_APPROVE'),
      notifications: { data: N, unreadCount: 2 },
      routes: [{ method: 'PUT', path: '/api/notifications/n1/read', body: {} }, { method: 'PUT', path: '/api/notifications/n2/read', body: {} }],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications' }));
    // Another notification only marks itself read and stays on the list.
    fireEvent.click(await screen.findByText('Heads up'));
    await waitFor(() => expect(api.calls('PUT', '/api/notifications/n2/read')).toHaveLength(1));
    expect(screen.queryByText('AHU web page')).toBeNull();
    fireEvent.click(screen.getByText('AHU ON request to switch (1 AHU)'));
    expect(await screen.findByText('AHU web page')).toBeInTheDocument();
    expect(pages.ahuTab).toBe('requests');
    await waitFor(() => expect(api.calls('PUT', '/api/notifications/n1/read')).toHaveLength(1));
    await flush();
  });

  it('without an AHU permission the request notification only marks itself read', async () => {
    const N = [{ id: 'n1', type: 'AHU_STATE_REQUESTED', title: 'AHU ON request to switch (1 AHU)', message: 'x', isRead: false, createdAt: '2026-12-05T06:00:00.000Z' }];
    const { api } = renderWrapper({ notifications: { data: N, unreadCount: 1 }, routes: [{ method: 'PUT', path: '/api/notifications/n1/read', body: {} }] });
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications' }));
    fireEvent.click(await screen.findByText('AHU ON request to switch (1 AHU)'));
    await waitFor(() => expect(api.calls('PUT', '/api/notifications/n1/read')).toHaveLength(1));
    expect(screen.queryByText('AHU web page')).toBeNull();
    expect(screen.getByText('AHU ON request to switch (1 AHU)')).toBeInTheDocument();
    await flush();
  });

  it('FCR opens the WEB FCR page on Request cleaning, with the tablet Clean handed to it', async () => {
    renderWrapper({ user: withPerms('FCR_REQUEST') });
    fireEvent.click(await screen.findByRole('button', { name: /^FCR\b/ }));
    expect(await screen.findByText('FCR web page')).toBeInTheDocument();
    expect(pages.fcrTab).toBe('request');
    expect(pages.fcrClean).toBeTypeOf('function');
    await flush();
  });

  it('tapping an FCR request notification opens the FCR page on its Requests tab and marks it read (2026-12-05)', async () => {
    const N = [{ id: 'n1', type: 'FCR_REQUESTED', title: 'FCR-000001: filter cleaning requested', message: 'op1 requested cleaning of AHU-01.', isRead: false, createdAt: '2026-12-05T06:00:00.000Z' }];
    const { api } = renderWrapper({
      user: withPerms('FCR_VIEW', 'FCR_APPROVE'),
      notifications: { data: N, unreadCount: 1 },
      routes: [{ method: 'PUT', path: '/api/notifications/n1/read', body: {} }],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications' }));
    fireEvent.click(await screen.findByText('FCR-000001: filter cleaning requested'));
    expect(await screen.findByText('FCR web page')).toBeInTheDocument();
    expect(pages.fcrTab).toBe('requests');
    await waitFor(() => expect(api.calls('PUT', '/api/notifications/n1/read')).toHaveLength(1));
    await flush();
  });

  it('Clean on the FCR page leaves it for the operations screen with the reason FCR (the same handler as My Tasks)', async () => {
    renderWrapper({ user: withPerms('FCR_VIEW', 'FILTER_OPERATE') });
    fireEvent.click(await screen.findByRole('button', { name: /^FCR\b/ }));
    expect(await screen.findByText('FCR web page')).toBeInTheDocument();
    await act(async () => {
      pages.fcrClean({ id: 'i2', itemType: 'FILTER', filterId: 'f4', filterName: 'F-202', ahuId: 'a2', ahuName: 'AHU-02', requestId: 'r1', requestNumber: 'FCR-000001',
        requestedByName: 'op1', requestRemarks: 'dust', status: 'open', progress: { done: 0, total: 1 }, filters: [] });
    });
    await waitFor(() => expect(screen.queryByText('FCR web page')).toBeNull());
    expect(await screen.findByText(/Ready to clean F-202 for FCR-000001/)).toBeInTheDocument();
    expect(screen.getByText(/Use the cleaning reason "FCR"/)).toBeInTheDocument();
    await flush();
  });

  it('offline the tiles are greyed and say they need a connection; going offline on the page says so too', async () => {
    renderWrapper({ user: withPerms('AHU_STATE_VIEW', 'FCR_VIEW') });
    fireEvent.click(await screen.findByRole('button', { name: /^AHU\b/ }));
    expect(await screen.findByText('AHU web page')).toBeInTheDocument();
    act(() => setOnline(false));
    expect(await screen.findByText('The AHU page needs a connection')).toBeInTheDocument();
    expect(screen.queryByText('AHU web page')).toBeNull();
    await pressBack();
    await screen.findByText('Scan stations');
    expect(tile('AHU')).toBeNull(); // no longer a button
    expect(tile('FCR')).toBeNull();
    expect(screen.getAllByText('offline — needs connection').length).toBeGreaterThanOrEqual(2);
    await flush();
  });
});

describe('one implementation (source-level, like stage-approvals-single-implementation)', () => {
  const wrapper = readFileSync(resolve(__dirname, '../mobile-wrapper.tsx'), 'utf8');
  it('the wrapper hands each page its Android back-button hook, and the pages publish it', () => {
    expect(wrapper).toMatch(/<AhuStatePage key=\{ahuTab\} initialTab=\{ahuTab\} overlayBackRef=\{ahuStateBack\} \/>/);
    expect(wrapper).toMatch(/<FcrPage key=\{fcrTab\} initialTab=\{fcrTab\} overlayBackRef=\{fcrBack\} onCleanItem=\{cleanFcrTask\} \/>/);
    for (const page of ['../../ahu-state/index.tsx', '../../fcr/index.tsx']) {
      expect(readFileSync(resolve(__dirname, page), 'utf8'), page).toMatch(/usePublishBack\(overlayBackRef,/);
    }
  });

  it('the wrapper renders the web pages and makes no AHU-state / FCR-request call of its own', () => {
    expect(wrapper).toMatch(/import \{ AhuStatePage, type AhuStateTab \} from '\.\.\/ahu-state'/);
    expect(wrapper).toMatch(/import \{ FcrPage, type FcrTab \} from '\.\.\/fcr'/);
    expect(wrapper).toMatch(/<AhuStatePage\b/);
    expect(wrapper).toMatch(/<FcrPage\b/);
    expect(wrapper).not.toMatch(/\/api\/ahu-state/);
    expect(wrapper).not.toMatch(/\/api\/fcr\/requests/);
  });
});
