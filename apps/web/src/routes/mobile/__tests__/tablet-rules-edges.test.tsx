/**
 * Edges of the small tablet rule modules not reached by tablet-rules.test.ts,
 * plus the login card for a different user whose name the server did not send.
 */
import { describe, it, expect } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { mockApi, renderPage } from '@/test-utils/page-harness';
import { profileIdForTask } from '../task-first-stage';
import { interlockBannerTitle, interlockBannerDetail, interlockRefusalLine } from '../stage-interlock-notice';
import { MobileLoginPage } from '../mobile-login';
import { useMobileLifecycle, mobileRoutes, flush } from './support/mobile-kit';

useMobileLifecycle();

describe('task-first-stage — BY_BLOCK', () => {
  it('no rule for the AHU, its area or its block → null (the operator picks the station)', () => {
    expect(profileIdForTask({ ahuId: 'h', areaId: 'a', blockId: 'b' }, { mode: 'BY_BLOCK', rules: [{ matchValue: 'other', profileId: 'p' }] })).toBeNull();
    expect(profileIdForTask({ ahuId: null, areaId: null, blockId: null }, { mode: 'BY_BLOCK', rules: [{ matchValue: 'x', profileId: 'p' }] })).toBeNull();
    expect(profileIdForTask({ blockId: 'b' }, { mode: 'BY_BLOCK', rules: [{ matchValue: 'b', profileId: null }] })).toBeNull();
  });
});

describe('stage-interlock wording — fallbacks', () => {
  it('with no stage key or approver role the sentences still read', () => {
    expect(interlockBannerTitle({ stageKey: null, status: 'PENDING' })).toMatch(/awaiting approval$/);
    expect(interlockBannerTitle({ stageKey: 'DRY_OUT', status: 'REJECTED' })).toBe('Dry Out approval rejected');
    expect(interlockBannerDetail({ status: 'PENDING', approverRole: null })).toBe('An approver must verify and approve before this filter can continue.');
    expect(interlockBannerDetail({ status: 'REJECTED', approverRole: 'QA' })).toBe('Rejected — the filter has been sent back for re-cleaning.');
    expect(interlockRefusalLine('F-9', { stageKey: null, status: 'PENDING', approverRole: null })).toMatch(/is awaiting approval from an approver before this filter can continue\.$/);
  });
});

describe('tablet login — a refusal code the server does not send', () => {
  // DIFFERENT_USER_SESSION_CONFLICT was never sent by the server; its card was
  // removed 2026-12-03 (A14). Should one ever arrive it is an ordinary refusal.
  it('DIFFERENT_USER_SESSION_CONFLICT shows its message and no conflict card', async () => {
    const api = mockApi([
      { method: 'POST', path: '/api/auth/login', status: 409, body: { error: 'DIFFERENT_USER_SESSION_CONFLICT', message: 'busy', activeSession: {} } },
      ...mobileRoutes(),
    ]);
    renderPage(<MobileLoginPage />, { route: '/m/login', api });
    fireEvent.change(screen.getByLabelText('User ID'), { target: { value: 'op1' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));
    expect(await screen.findByText('busy')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await flush();
  });
});
