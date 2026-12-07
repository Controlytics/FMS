import type { ModuleConfigDefinition } from '../../../lib/config-registry.js';

/**
 * AHU ON/OFF requests — role assignment (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md).
 *
 * 2026-12-05: there is no approval step any more; the "approve" role receives the
 * request and SWITCHES the AHU (keys kept: approveRoles, AHU_STATE_APPROVE).
 *
 * Two layers, as for block change: the PERMISSION (AHU_STATE_REQUEST /
 * AHU_STATE_APPROVE, granted per role on Roles & Access) opens the page and the
 * route; THIS config names WHICH roles may request and which may approve. An
 * empty list means Super Admin only (a Super Admin always passes).
 *
 * Edited on Config → Role Assignments (hasCustomPage: false keeps the generated
 * SUPER_ADMIN-only GET/PUT /api/config/dynamic/ahu-state-approval that page
 * uses). Every signed-in user reads it through
 * GET /api/config/ahu-state-approval/current (static-routes/request-approval.routes.ts);
 * API services read it with getAhuStateApprovalConfig() (request-approval-config.ts).
 */
export const ahuStateApprovalDef: ModuleConfigDefinition = {
  moduleKey: 'ahu-state-approval',
  moduleName: 'AHU ON/OFF Requests',
  description: 'Which roles may request an AHU to go ON or OFF and which receive those requests and switch the AHU, and what happens when an AHU is asked to go ON while one of its filters is being cleaned. Super Admin can always request and switch.',
  icon: 'power',
  category: 'filter-management',
  sortOrder: 64,
  permissions: { read: 'CONFIG_READ', write: 'CONFIG_UPDATE' },
  requiredRole: 'SUPER_ADMIN',
  requiresReauth: true,
  reauthAction: 'UPDATE_CONFIG_PAGE',
  hasCustomPage: false,
  settings: [
    {
      key: 'requestRoles',
      type: 'multiselect',
      label: 'Request Roles',
      description: 'Roles allowed to request an AHU ON or OFF (they also need the "Request AHU ON/OFF" permission). Empty = Super Admin only.',
      group: 'Workflow',
      default: [],
      dynamicOptionsSource: '/api/roles/active',
      options: [],
    },
    {
      key: 'approveRoles',
      type: 'multiselect',
      label: 'Switch Roles',
      description: 'Roles that receive AHU ON/OFF requests and switch the AHU as asked, or reject the request (they also need the "Switch AHU ON/OFF on Requests / Reject" permission). Nobody switches their own request. Empty = Super Admin only.',
      group: 'Workflow',
      default: [],
      dynamicOptionsSource: '/api/roles/active',
      options: [],
    },
    {
      key: 'midCleaningOnPolicy',
      type: 'select',
      label: 'ON While a Filter Is Being Cleaned',
      description: 'REFUSE = an ON request, and switching it ON, is refused while any filter of the AHU has a cleaning cycle in progress. FREEZE = the AHU goes ON and that cleaning cannot continue until the AHU is OFF again.',
      group: 'Policy',
      default: 'REFUSE',
      options: [
        { value: 'REFUSE', label: 'Refuse ON while a filter is being cleaned' },
        { value: 'FREEZE', label: 'Allow ON; the cleaning waits until the AHU is OFF' },
      ],
    },
  ],
};
