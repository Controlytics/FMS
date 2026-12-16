import { describe, it, expect } from 'vitest';
import { SIDEBAR_PRIVILEGE_MAP, FEATURE_TO_PERMISSION_MAP } from '@digilog/shared';
import { isSidebarItemVisible } from './sidebar-visibility';

// The exact legacy logic from sidebar.tsx's hasPermissionForItem (pre-5B), reproduced
// here as the oracle. 5B must match it for every (item, perms) pair.
function legacyVisible(itemId: string, userPerms: string[]): boolean {
  if (userPerms.length === 0) return false;
  const section = SIDEBAR_PRIVILEGE_MAP.find(s => s.sidebarId === itemId);
  if (!section || section.privilegeIds.length === 0) return true;
  return section.privilegeIds.some(privId => {
    const requiredPerms = FEATURE_TO_PERMISSION_MAP[privId];
    if (!requiredPerms) return false;
    return requiredPerms.some(p => userPerms.includes(p));
  });
}

// Representative permission sets covering the meaningful branches.
const PERM_SETS: Record<string, string[]> = {
  empty: [],
  viewerish: ['AUDIT_READ', 'ASSET_VIEW', 'ASSET_READ', 'DASHBOARD_VIEW'],
  operatorish: ['ASSET_VIEW', 'ASSET_READ', 'FILTER_OPERATE', 'CHECKLIST_SUBMIT', 'CYCLE_READ', 'PM_READ', 'EVENT_READ'],
  adminish: ['USER_READ', 'CONFIG_READ', 'CONFIG_UPDATE', 'ROLE_MANAGE', 'ASSET_VIEW', 'ASSET_READ', 'AUDIT_READ', 'NOTIFICATION_VIEW', 'PM_READ', 'CYCLE_READ', 'FILTER_OPERATE'],
  onlyUserRead: ['USER_READ'],
  unrelated: ['SOME_FAKE_PERM'],
};

// All sidebar ids that exist in the privilege map + a couple known NOT in it
// (must default to visible in both old and new — e.g. report-reviews, system-health).
const ALL_ITEM_IDS = [
  ...SIDEBAR_PRIVILEGE_MAP.map(s => s.sidebarId),
  'report-reviews', // intentionally absent from the privilege map
];

describe('5B sidebar visibility — tree-based matches legacy SIDEBAR_PRIVILEGE_MAP exactly', () => {
  for (const itemId of ALL_ITEM_IDS) {
    for (const [setName, perms] of Object.entries(PERM_SETS)) {
      it(`item="${itemId}" perms="${setName}" → new === legacy`, () => {
        expect(isSidebarItemVisible(itemId, perms)).toBe(legacyVisible(itemId, perms));
      });
    }
  }

  it('empty perms always hides (both)', () => {
    expect(isSidebarItemVisible('users', [])).toBe(false);
  });

  it('an item with no tree group / no visibility privileges is visible (e.g. report-reviews)', () => {
    expect(isSidebarItemVisible('report-reviews', ['ASSET_READ'])).toBe(true);
  });
});

// 2026-10-01 — Retirement List / Replacement List have their own View permission.
describe('list pages follow their own View permission', () => {
  it('Retirement List: shown with RETIREMENT_LIST_VIEW, hidden with only the asset read perms', () => {
    expect(isSidebarItemVisible('filter-retirements', ['RETIREMENT_LIST_VIEW'])).toBe(true);
    expect(isSidebarItemVisible('filter-retirements', ['ASSET_VIEW', 'ASSET_READ'])).toBe(false);
    expect(isSidebarItemVisible('filter-retirements', ['REPLACEMENT_LIST_VIEW'])).toBe(false);
  });

  it('Replacement List: shown with REPLACEMENT_LIST_VIEW or any schedule permission', () => {
    expect(isSidebarItemVisible('filter-replacements', ['REPLACEMENT_LIST_VIEW'])).toBe(true);
    expect(isSidebarItemVisible('filter-replacements', ['REPLACEMENT_SCHEDULE_VIEW'])).toBe(true);
    expect(isSidebarItemVisible('filter-replacements', ['ASSET_VIEW', 'ASSET_READ'])).toBe(false);
    expect(isSidebarItemVisible('filter-replacements', ['RETIREMENT_LIST_VIEW'])).toBe(false);
  });

  it('the Filters page itself is unaffected (still ASSET_VIEW / ASSET_READ)', () => {
    expect(isSidebarItemVisible('filter-list', ['ASSET_VIEW', 'ASSET_READ'])).toBe(true);
  });
});

// 2026-12-01 (FCR D4): FCR cleaning tasks go to every role that cleans filters, so
// My Tasks must show for a FILTER_OPERATE holder with no PM permission. It is
// reached through the enforced-only 'operations.start' node (grants exactly
// FILTER_OPERATE), NOT 'filters.operate', whose grant set also carries ASSET_READ.
// (The legacy oracle above resolves ids through FEATURE_TO_PERMISSION_MAP, which
// has no entry for an enforced-only node, so these cases are asserted directly.)
describe('My Tasks visibility — PM holders and filter cleaners (FCR)', () => {
  it('shown with FILTER_OPERATE alone', () => {
    expect(isSidebarItemVisible('my-tasks', ['FILTER_OPERATE'])).toBe(true);
  });
  it('still shown for PM holders', () => {
    expect(isSidebarItemVisible('my-tasks', ['PM_READ'])).toBe(true);
    expect(isSidebarItemVisible('my-tasks', ['PM_EXECUTE'])).toBe(true);
  });
  it('NOT shown for a role that only reads filters (ASSET_READ / ASSET_VIEW)', () => {
    expect(isSidebarItemVisible('my-tasks', ['ASSET_VIEW', 'ASSET_READ'])).toBe(false);
    expect(isSidebarItemVisible('my-tasks', ['FILTER_BYPASS', 'EVENT_READ'])).toBe(false);
  });
});

// AHU ON/OFF + FCR pages (2026-12-01): any of view / request / approve; nothing else.
describe('AHU / FCR visibility', () => {
  for (const [item, perms] of [['ahu-state', ['AHU_STATE_VIEW', 'AHU_STATE_REQUEST', 'AHU_STATE_APPROVE']], ['fcr', ['FCR_VIEW', 'FCR_REQUEST', 'FCR_APPROVE']]] as const) {
    it(`${item}: shown with each of its own permissions, hidden otherwise`, () => {
      for (const p of perms) expect(isSidebarItemVisible(item, [p]), p).toBe(true);
      expect(isSidebarItemVisible(item, ['ASSET_VIEW', 'ASSET_READ', 'FILTER_OPERATE', 'PM_READ'])).toBe(false);
    });
  }
});

// AHU Filter Set page (WAPT-02, 2026-12-16): its own two permissions, no role holds them by default (Super Admin
// only). The roles that could change it before (PM_UPDATE: the Shift Officer) must not see the menu item.
describe('AHU Filter Set visibility', () => {
  it('shown with each of its own permissions', () => {
    expect(isSidebarItemVisible('ahu-filter-set', ['AHU_FILTER_SET_VIEW'])).toBe(true);
    expect(isSidebarItemVisible('ahu-filter-set', ['AHU_FILTER_SET_UPDATE'])).toBe(true);
  });
  it('hidden for every PM / config permission it used to take (the Shift Officer keeps PM, not this page)', () => {
    expect(isSidebarItemVisible('ahu-filter-set', ['PM_READ', 'PM_UPDATE', 'PM_EDIT_ENTRY', 'ASSET_VIEW', 'CONFIG_READ', 'CONFIG_UPDATE'])).toBe(false);
  });
  it('is a role-configurable menu item, so a Super Admin can give it to a role later', async () => {
    const { SIDEBAR_ITEMS } = await import('@digilog/shared');
    const { SUPER_ADMIN_ONLY_SIDEBAR_ITEMS } = await import('./sidebar-visibility');
    expect(SIDEBAR_ITEMS.some((s) => s.id === 'ahu-filter-set')).toBe(true);
    expect(SUPER_ADMIN_ONLY_SIDEBAR_ITEMS.has('ahu-filter-set')).toBe(false);
  });
});

// Services page (2026-12-04): SUPER_ADMIN only. The callers (sidebar, Home) let
// SUPER_ADMIN through first, so this helper must say "no" for every other role,
// whatever it holds — and the item must stay out of the role-configurable list.
describe('SUPER_ADMIN-only items', () => {
  it('"services" is never visible through permissions', async () => {
    const { PERMISSIONS, SIDEBAR_ITEMS } = await import('@digilog/shared');
    const { SUPER_ADMIN_ONLY_SIDEBAR_ITEMS } = await import('./sidebar-visibility');
    expect([...SUPER_ADMIN_ONLY_SIDEBAR_ITEMS]).toEqual(['services']);
    expect(isSidebarItemVisible('services', Object.values(PERMISSIONS) as string[])).toBe(false);
    expect((SIDEBAR_ITEMS as readonly { id: string }[]).map((i) => i.id)).not.toContain('services');
  });
  it('the Home page shows it to a Super Admin only, sidebar override or not', async () => {
    const { viewerCanSeeModule, canRoleSeeModule } = await import('../../routes/home/viewer-access');
    const admin = { role: 'ADMIN', permissions: ['CONFIG_READ', 'CONFIG_UPDATE'], sidebarItems: ['services'], qnnVisible: false };
    expect(viewerCanSeeModule('services', admin)).toBe(false);
    expect(viewerCanSeeModule('services', { ...admin, role: 'SUPER_ADMIN' })).toBe(true);
    expect(canRoleSeeModule('services', { name: 'ADMIN', displayName: 'Admin', hierarchyLevel: 2, color: '', permissions: ['CONFIG_READ'], sidebarItems: [] })).toBe(false);
  });
});
