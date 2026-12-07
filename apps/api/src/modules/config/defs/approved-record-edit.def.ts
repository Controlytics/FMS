import type { ModuleConfigDefinition } from '../../../lib/config-registry.js';

/**
 * Editing APPROVED records (operator 2026-12-07, DECISIONS #58, tasks/EDIT-APPROVED-RECORDS-PLAN.md).
 *
 * ONE setting for the three approved record types: filters, PM schedule visits and replacement
 * schedule rows.
 *   NOT_EDITABLE  an approved record cannot be edited (Edit hidden; the API answers 409
 *                 APPROVED_RECORD_NOT_EDITABLE before the signature);
 *   REAPPROVE     (default) the edit is confirmed ("already approved"), carries a reason and the
 *                 password, and sends the record back through the same steps a NEW record of that
 *                 type goes through (workflow on: Manager review, then QA approval); until it is
 *                 approved again the record is not in force; it is flagged edited_after_approval;
 *   DIRECT        the approved record is updated at once (no popup, no request), still signed and
 *                 audited.
 * In every mode a record with work already done on it (a filter mid-cleaning, a PM visit done or
 * written off, a replacement row with a filter replaced) cannot be edited (409 APPROVED_RECORD_WORK_DONE).
 *
 * Edited on Config → Role Assignments (hasCustomPage: false keeps the generated SUPER_ADMIN-only
 * GET/PUT /api/config/dynamic/approved-record-edit that page uses). Every signed-in user reads it
 * through GET /api/config/approved-record-edit/current (static-routes/request-approval.routes.ts);
 * services read it with getApprovedRecordEditMode() (lib/approved-record-edit.ts).
 */
export const approvedRecordEditDef: ModuleConfigDefinition = {
  moduleKey: 'approved-record-edit',
  moduleName: 'Editing Approved Records',
  description: 'Whether an approved filter, PM schedule visit or replacement schedule row can be edited, and whether the edit goes through review and approval again.',
  icon: 'clipboard-check',
  category: 'filter-management',
  sortOrder: 64,
  permissions: { read: 'CONFIG_READ', write: 'CONFIG_UPDATE' },
  requiredRole: 'SUPER_ADMIN',
  requiresReauth: true,
  reauthAction: 'UPDATE_CONFIG_PAGE',
  hasCustomPage: false,
  settings: [
    {
      key: 'mode',
      type: 'select',
      label: 'Editing Approved Records',
      description: 'NOT_EDITABLE = approved records cannot be edited. REAPPROVE = an edit goes back for review and approval and the record is not in force until approved again. DIRECT = the approved record is updated at once. A record with work already done on it can never be edited.',
      group: 'Policy',
      default: 'REAPPROVE',
      options: [
        { value: 'NOT_EDITABLE', label: 'Not editable' },
        { value: 'REAPPROVE', label: 'Editable, sent for review and approval again' },
        { value: 'DIRECT', label: 'Editable, updated directly (no request)' },
      ],
    },
  ],
};
