/**
 * AHU Filter Set Configuration catalog (operator 2026-12-16, WAPT-02, DECISIONS #84).
 *
 * The page decides which filters of an AHU count toward PM completion, or switches the AHU's PM duty off. Until
 * 2026-12-16 its save took PM_UPDATE, so every PM editor (the Shift Officer) could change it, with no password under
 * the shipped policy. It now has its own two permissions, held by no role by default (Super Admin only), and a menu
 * item a Super Admin can give to a role later.
 */
import { describe, it, expect } from 'vitest';
import { SIDEBAR_PRIVILEGE_MAP } from './sidebar-privilege-map.js';
import { FEATURE_TO_PERMISSION_MAP } from './feature-privileges.js';
import { SIDEBAR_ITEMS } from './sidebar-items.js';
import { PERMISSIONS } from './permissions.js';
import { REAUTH_ACTIONS, ALWAYS_REAUTH_ACTIONS } from './reauth-actions.js';
import { PERMISSION_TREE, resolveNodeGate } from './permission-tree.js';

describe('AHU Filter Set catalog (WAPT-02)', () => {
  it('is a sidebar item a Super Admin can give to a role, and ticking the menu grants VIEW only', () => {
    expect(SIDEBAR_ITEMS.some((s) => s.id === 'ahu-filter-set')).toBe(true);
    const section = SIDEBAR_PRIVILEGE_MAP.find((s) => s.sidebarId === 'ahu-filter-set');
    expect(section?.privilegeIds).toEqual(['ahu_filter_set.view', 'ahu_filter_set.edit']);
    // configService.updateRoleConfig re-grants the FIRST privilege of a ticked menu item on every role save.
    expect(FEATURE_TO_PERMISSION_MAP[section!.privilegeIds[0]]).toEqual(['AHU_FILTER_SET_VIEW']);
  });

  it('each toggle grants its own permission and no PM permission (visibility ORs over the grant set)', () => {
    expect(FEATURE_TO_PERMISSION_MAP['ahu_filter_set.view']).toEqual(['AHU_FILTER_SET_VIEW']);
    expect(FEATURE_TO_PERMISSION_MAP['ahu_filter_set.edit']).toEqual(['AHU_FILTER_SET_UPDATE', 'AHU_FILTER_SET_VIEW']);
    expect(resolveNodeGate('ahu_filter_set.edit')).toEqual(['AHU_FILTER_SET_UPDATE']);
    for (const p of ['AHU_FILTER_SET_VIEW', 'AHU_FILTER_SET_UPDATE']) expect((PERMISSIONS as Record<string, string>)[p]).toBe(p);
  });

  it('no other toggle hands out the change: only ahu_filter_set.edit grants AHU_FILTER_SET_UPDATE', () => {
    const granting = Object.entries(FEATURE_TO_PERMISSION_MAP)
      .filter(([, perms]) => perms.includes('AHU_FILTER_SET_UPDATE')).map(([id]) => id);
    expect(granting).toEqual(['ahu_filter_set.edit']);
    // PM edit no longer reaches it: pm.edit grants PM_UPDATE, which the route does not take any more.
    expect(FEATURE_TO_PERMISSION_MAP['pm.edit']).not.toContain('AHU_FILTER_SET_UPDATE');
  });

  it('the change is signed every time, by every caller (always-on, OD-01: it changes a rule)', () => {
    expect(REAUTH_ACTIONS.UPDATE_AHU_FILTER_SET.category).toBe('PM Schedules');
    expect(ALWAYS_REAUTH_ACTIONS.has('UPDATE_AHU_FILTER_SET')).toBe(true);
    const node = PERMISSION_TREE.flatMap((g) => g.nodes).find((n) => n.id === 'ahu_filter_set.edit');
    expect(node?.reauthAction).toBe('UPDATE_AHU_FILTER_SET');
  });
});
