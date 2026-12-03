import type { ModuleConfigDefinition } from '../../../lib/config-registry.js';

/**
 * FCR (Filter Cleaning Request) — role assignment (2026-12-01,
 * tasks/AHU-ONOFF-AND-FCR-PLAN.md).
 *
 * Same two layers as ahu-state-approval: the FCR_REQUEST / FCR_APPROVE
 * permission opens the page and the route; THIS config names WHICH roles may
 * request and which may ACKNOWLEDGE (operator 2026-12-03: acknowledge, not
 * approve; the requester may acknowledge their own request). The key stays
 * `approveRoles`. An empty list means Super Admin only.
 *
 * Edited on Config → Role Assignments; read by every signed-in user through
 * GET /api/config/fcr-approval/current and by API services with
 * getFcrApprovalConfig() (request-approval-config.ts).
 */
export const fcrApprovalDef: ModuleConfigDefinition = {
  moduleKey: 'fcr-approval',
  moduleName: 'Filter Cleaning Requests (FCR)',
  description: 'Which roles may request cleaning of filters or AHUs (an FCR) and which may acknowledge those requests. Super Admin can always request and acknowledge.',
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
      label: 'Acknowledge Roles',
      description: 'Roles allowed to acknowledge or reject filter cleaning requests (they also need the "Acknowledge / Reject Filter Cleaning Requests" permission). A requester whose role is listed may acknowledge their own request. Empty = Super Admin only.',
      group: 'Workflow',
      default: [],
      dynamicOptionsSource: '/api/roles/active',
      options: [],
    },
  ],
};
