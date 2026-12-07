/**
 * AHU ON/OFF + FCR catalog (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md).
 *
 * The load-bearing rule here is the sidebar PRIMARY privilege. Enabling a
 * sidebar item for a role on Roles & Access → Sidebar re-grants that item's
 * primary permission on every role save (configService.updateRoleConfig,
 * primaryPermsForSidebarItem = FEATURE_TO_PERMISSION_MAP[privilegeIds[0]]).
 * If request or approve were listed first, ticking the MENU would silently hand
 * out the right to request / approve — and make it un-revokable while the menu
 * is on. So the first privilege of each group must be the VIEW node.
 */
import { describe, it, expect } from 'vitest';
import { SIDEBAR_PRIVILEGE_MAP } from './sidebar-privilege-map.js';
import { FEATURE_TO_PERMISSION_MAP } from './feature-privileges.js';
import { SIDEBAR_ITEMS } from './sidebar-items.js';
import { PERMISSIONS } from './permissions.js';
import { REAUTH_ACTIONS, ALWAYS_REAUTH_ACTIONS, REPORT_EXPORT_ACTIONS } from './reauth-actions.js';
import { resolveNodePermissions } from './permission-tree.js';
import { AUDIT_ACTIONS } from './audit-actions.js';
import { AUDIT_TEMPLATE_DEFAULTS } from './audit-templates.js';

const GROUPS = [
  { sidebarId: 'ahu-state', prefix: 'ahu_state', view: 'AHU_STATE_VIEW', request: 'AHU_STATE_REQUEST', approve: 'AHU_STATE_APPROVE' },
  { sidebarId: 'fcr', prefix: 'fcr', view: 'FCR_VIEW', request: 'FCR_REQUEST', approve: 'FCR_APPROVE' },
] as const;

describe('AHU ON/OFF + FCR permission catalog', () => {
  for (const g of GROUPS) {
    it(`${g.sidebarId}: is a sidebar item, and enabling its menu grants VIEW only`, () => {
      expect(SIDEBAR_ITEMS.some((s) => s.id === g.sidebarId)).toBe(true);
      const section = SIDEBAR_PRIVILEGE_MAP.find((s) => s.sidebarId === g.sidebarId);
      expect(section?.privilegeIds).toEqual([`${g.prefix}.view`, `${g.prefix}.request`, `${g.prefix}.approve`]);
      expect(FEATURE_TO_PERMISSION_MAP[section!.privilegeIds[0]]).toEqual([g.view]);
    });

    it(`${g.sidebarId}: each toggle grants its own permission; request / approve also grant VIEW, never each other`, () => {
      expect(FEATURE_TO_PERMISSION_MAP[`${g.prefix}.view`]).toEqual([g.view]);
      expect(FEATURE_TO_PERMISSION_MAP[`${g.prefix}.request`]).toEqual([g.request, g.view]);
      expect(FEATURE_TO_PERMISSION_MAP[`${g.prefix}.approve`]).toEqual([g.approve, g.view]);
      for (const p of [g.view, g.request, g.approve]) expect((PERMISSIONS as Record<string, string>)[p]).toBe(p);
    });
  }

  it('the eight re-auth actions exist and are policy-driven (not always-on)', () => {
    for (const a of ['REQUEST_AHU_STATE', 'APPROVE_AHU_STATE', 'REJECT_AHU_STATE', 'REQUEST_FCR', 'APPROVE_FCR', 'REJECT_FCR',
      'EXPORT_AHU_STATE_REQUESTS', 'EXPORT_FCR_REQUESTS']) {
      expect(a in REAUTH_ACTIONS, a).toBe(true);
      expect((ALWAYS_REAUTH_ACTIONS as ReadonlySet<string>).has(a), a).toBe(false);
    }
  });

  it('the two history exports are Reports rows wired into REPORT_EXPORT_ACTIONS', () => {
    expect(REPORT_EXPORT_ACTIONS['AHU State Requests']).toBe('EXPORT_AHU_STATE_REQUESTS');
    expect(REPORT_EXPORT_ACTIONS['FCR Requests']).toBe('EXPORT_FCR_REQUESTS');
    expect(REAUTH_ACTIONS.EXPORT_AHU_STATE_REQUESTS.category).toBe('Reports');
    expect(REAUTH_ACTIONS.EXPORT_FCR_REQUESTS.category).toBe('Reports');
  });

  it('My Tasks (FCR D4): a filter cleaner reaches it through a node granting exactly FILTER_OPERATE; pm.view stays primary', () => {
    const section = SIDEBAR_PRIVILEGE_MAP.find((s) => s.sidebarId === 'my-tasks');
    expect(section?.privilegeIds[0]).toBe('pm.view');
    expect(section?.privilegeIds).toContain('operations.start');
    // Visibility ORs over the grant set: filters.operate also grants ASSET_READ.
    expect(section?.privilegeIds).not.toContain('filters.operate');
    expect(resolveNodePermissions('operations.start')).toEqual(['FILTER_OPERATE']);
  });

  it('the AHU / FCR audit actions exist, each with a template (old names kept for older rows)', () => {
    for (const a of ['AHU_STATE_REQUESTED', 'AHU_STATE_APPROVED', 'AHU_STATE_REQUEST_DONE', 'AHU_STATE_REJECTED', 'AHU_STATE_CHANGED',
      'FCR_REQUESTED', 'FCR_APPROVED', 'FCR_ACKNOWLEDGED', 'FCR_REJECTED', 'FCR_TASK_COMPLETED']) {
      expect((AUDIT_ACTIONS as Record<string, string>)[a], a).toBe(a);
      expect(AUDIT_TEMPLATE_DEFAULTS[a]?.template, a).toBeTruthy();
    }
  });
});
