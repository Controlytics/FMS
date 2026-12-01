import type { ModuleConfigDefinition } from '../../../lib/config-registry.js';

/**
 * FCR (Filter Cleaning Request) — role assignment (2026-12-01,
 * tasks/AHU-ONOFF-AND-FCR-PLAN.md).
 *
 * Same two layers as ahu-state-approval: the FCR_REQUEST / FCR_APPROVE
 * permission opens the page and the route; THIS config names WHICH roles may
 * request and which may approve. An empty list means Super Admin only.
 *
 * Edited on Config → Role Assignments; read by every signed-in user through
 * GET /api/config/fcr-approval/current and by API services with
 * getFcrApprovalConfig() (request-approval-config.ts).
 */
export const fcrApprovalDef: ModuleConfigDefinition = {
  moduleKey: 'fcr-approval',
  moduleName: 'Filter Cleaning Requests (FCR)',
  description: 'Which roles may request cleaning of filters or AHUs (an FCR) and which may approve those requests. Super Admin can always request and approve.',
  icon: 'clipboard-check',
  category: 'filter-management',
  sortOrder: 65,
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
      description: 'Roles allowed to raise a filter cleaning request (they also need the "Request Filter Cleaning (FCR)" permission). Empty = Super Admin only.',
      group: 'Workflow',
      default: [],
      dynamicOptionsSource: '/api/roles/active',
      options: [],
    },
    {
      key: 'approveRoles',
      type: 'multiselect',
      label: 'Approve Roles',
      description: 'Roles allowed to approve or reject filter cleaning requests (they also need the "Approve / Reject Filter Cleaning Requests" permission). Nobody decides their own request. Empty = Super Admin only.',
      group: 'Workflow',
      default: [],
      dynamicOptionsSource: '/api/roles/active',
      options: [],
    },
  ],
};
