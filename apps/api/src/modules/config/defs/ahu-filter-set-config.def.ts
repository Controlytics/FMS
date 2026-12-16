import type { ModuleConfigDefinition } from '../../../lib/config-registry.js';

/**
 * AHU Filter Set Configuration — per-AHU knob controlling which subset of
 * filters counts toward PM completion in My Tasks.
 *
 * This module has a custom frontend page because the data is per-AHU
 * (dynamic rows), not a single settings form.
 *
 * Modes, stored in AssetInstance.customAttributes.pmFilterSetMode:
 *   BOTH     — all Set A + Set B + unclassified filters count (default)
 *   SET_A    — only filterSet='SET_A' filters count
 *   SET_B    — only filterSet='SET_B' filters count
 *   DISABLED — AHU is hidden from My Tasks entirely
 */
export const ahuFilterSetConfigDef: ModuleConfigDefinition = {
  moduleKey: 'ahu-filter-set-config',
  moduleName: 'AHU Filter Set Configuration',
  description: 'Per-AHU control over which filter set counts toward PM cleaning completion',
  icon: 'layers',
  category: 'filter-management',
  sortOrder: 80,
  // WAPT-02 (operator 2026-12-16, DECISIONS #84): the page's own permissions (were PM_READ / PM_UPDATE, so every PM
  // editor could save it). No role holds them by default. `requiredRole` below keeps only this CONFIGURATION CARD
  // Super Admin's; the page itself is the "AHU Filter Set" menu item, opened by AHU_FILTER_SET_VIEW, and the API
  // routes (pm-schedules/routes.ts /ahu-configs) check the permissions, which a Super Admin may grant to a role.
  permissions: { read: 'AHU_FILTER_SET_VIEW', write: 'AHU_FILTER_SET_UPDATE' },
  requiredRole: 'SUPER_ADMIN',
  requiresReauth: true,
  // Always-on since 2026-12-16 (enforceReauthAlways, OD-01: it changes a rule); was UPDATE_CONFIG_PAGE.
  reauthAction: 'UPDATE_AHU_FILTER_SET',
  hasCustomPage: true,
  customPagePath: '/config/ahu-filter-set-config',
  settings: [],
};
