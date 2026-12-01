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
const pages = vi.hoisted(() => ({ ahu: null as any, fcr: null as any }));
vi.mock('../../ahu-state', () => ({ AhuStatePage: ({ overlayBackRef }: any) => { pages.ahu = overlayBackRef; return <div>AHU web page</div>; } }));
vi.mock('../../fcr', () => ({ FcrPage: ({ overlayBackRef }: any) => { pages.fcr = overlayBackRef; return <div>FCR web page</div>; } }));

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
  it('AHU opens the WEB AHU page; Android back returns Home', async () => {
    renderWrapper({ user: withPerms('AHU_STATE_REQUEST') });
    fireEvent.click(await screen.findByRole('button', { name: /^AHU\b/ }));
    expect(await screen.findByText('AHU web page')).toBeInTheDocument();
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

  it('FCR opens the WEB FCR page', async () => {
    renderWrapper({ user: withPerms('FCR_REQUEST') });
    fireEvent.click(await screen.findByRole('button', { name: /^FCR\b/ }));
    expect(await screen.findByText('FCR web page')).toBeInTheDocument();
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
    expect(wrapper).toMatch(/<AhuStatePage overlayBackRef=\{ahuStateBack\} \/>/);
    expect(wrapper).toMatch(/<FcrPage overlayBackRef=\{fcrBack\} \/>/);
    for (const page of ['../../ahu-state/index.tsx', '../../fcr/index.tsx']) {
      expect(readFileSync(resolve(__dirname, page), 'utf8'), page).toMatch(/usePublishBack\(overlayBackRef,/);
    }
  });

  it('the wrapper renders the web pages and makes no AHU-state / FCR-request call of its own', () => {
    expect(wrapper).toMatch(/import \{ AhuStatePage \} from '\.\.\/ahu-state'/);
    expect(wrapper).toMatch(/import \{ FcrPage \} from '\.\.\/fcr'/);
    expect(wrapper).toMatch(/<AhuStatePage\b/);
    expect(wrapper).toMatch(/<FcrPage\b/);
    expect(wrapper).not.toMatch(/\/api\/ahu-state/);
    expect(wrapper).not.toMatch(/\/api\/fcr\/requests/);
  });
});
