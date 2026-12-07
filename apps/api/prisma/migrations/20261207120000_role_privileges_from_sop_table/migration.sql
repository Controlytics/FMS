-- 2026-12-07 -- Role privileges and e-signatures set feature by feature from the SOP privilege table
-- (operator decision 2026-12-07, DECISIONS #57). The operator answered, for every row of the SOP table (web and
-- tablet) and every privilege the table does not list, which roles have it and whether a password (electronic
-- signature) is asked; "password = every role that has the feature". Generated from one target file together with
-- prisma/install-baseline.json, so the two cannot disagree (scratch cfg1207/gen_role_matrix.py).
--
-- DATA migration only: no table, column, index or enum changes. NOT add-only: for the six roles ADMIN,
-- SUPERVISOR, MANAGER, QA, SHIFTOFFICER and OPERATOR it SETS the feature toggles, the menu items, the policy-driven
-- e-signature rows listed below, the Admin dashboard cards and the export formats (PDF only; Excel stays a Super
-- Admin's) on every database it runs on, installed servers included at their next upgrade, whatever a Super Admin
-- had chosen there. roles.permissions is rebuilt the way a Roles & Access save rebuilds it: the permissions no
-- toggle grants are kept, every toggle-granted permission follows the toggles and the menu items. SUPER_ADMIN is
-- never touched (a SUPER_ADMIN entry already on an e-signature row stays). Always-on e-signatures are not listed:
-- they are enforced whatever is stored. Like 20261206090000 it writes no audit-trail row. Idempotent: every
-- statement skips a row that already holds the value. A signed-in user gets the change at the next sign-in.

-- 1. roles.permissions -------------------------------------------------------------------------------------
WITH n AS (
  SELECT r.id, (
    SELECT COALESCE(jsonb_agg(p ORDER BY p), '[]'::jsonb) FROM (
      SELECT DISTINCT p FROM (
        SELECT e.p FROM jsonb_array_elements_text(r."permissions") AS e(p)
        WHERE e.p NOT IN (SELECT jsonb_array_elements_text('["ADMIN_REQUEST_APPROVE", "ADMIN_REQUEST_REJECT", "AHU_STATE_APPROVE", "AHU_STATE_REQUEST", "AHU_STATE_VIEW", "ASSET_IDENTIFIER_CREATE", "ASSET_IDENTIFIER_DELETE", "ASSET_READ", "ASSET_VIEW", "AUDIT_DELETE", "AUDIT_EXPORT", "AUDIT_READ", "BACKUP_EXPORT", "BACKUP_RESTORE", "BLOCK_CHANGE_APPROVE", "BLOCK_CHANGE_REQUEST", "CHECKLIST_CREATE", "CHECKLIST_DELETE", "CHECKLIST_EDIT", "CONFIG_READ", "CONFIG_UPDATE", "CP_PAGE_CREATE", "CP_PAGE_DELETE", "CP_PAGE_EDIT", "CYCLE_READ", "DASHBOARD_ASSIGN", "DASHBOARD_CREATE", "DASHBOARD_MANAGE", "DASHBOARD_VIEW", "EG_CREATE", "EG_DELETE", "EG_EDIT", "EG_VIEW", "EVENT_READ", "FCP_READ", "FCR_APPROVE", "FCR_REQUEST", "FCR_VIEW", "FIELD_ID_UPDATE", "FILTER_APPROVE", "FILTER_BULK_UPLOAD", "FILTER_BYPASS", "FILTER_CREATE", "FILTER_DELETE", "FILTER_EDIT", "FILTER_HIERARCHY_CREATE", "FILTER_HIERARCHY_DELETE", "FILTER_HIERARCHY_EDIT", "FILTER_LIST_EXPORT", "FILTER_OPERATE", "FILTER_REPLACE", "FILTER_RETIRE", "FILTER_REVIEW", "FILTER_RFID_MANAGE", "FILTER_STATUS_UPDATE", "FP_ASSIGN", "FP_CREATE", "FP_DELETE", "FP_READ", "FP_UPDATE", "MANAGE_DEBUG_TRACE", "NOTIFICATION_DELETE", "NOTIFICATION_VIEW", "PM_APPROVE", "PM_CREATE", "PM_DELETE", "PM_DOWNLOAD_TEMPLATE", "PM_EDIT_ENTRY", "PM_EXECUTE", "PM_READ", "PM_RESUBMIT", "PM_REVIEW", "PM_UPDATE", "PM_UPLOAD", "READ_DEBUG_TRACE", "REPLACEMENT_LIST_EXPORT", "REPLACEMENT_LIST_VIEW", "REPLACEMENT_SCHEDULE_APPROVE", "REPLACEMENT_SCHEDULE_REVIEW", "REPLACEMENT_SCHEDULE_UPLOAD", "REPLACEMENT_SCHEDULE_VIEW", "REPORT_EXPORT", "REPORT_GENERATE", "RETIREMENT_LIST_EXPORT", "RETIREMENT_LIST_VIEW", "ROLE_MANAGE", "STAGE_APPROVAL_DECIDE", "STAGE_APPROVAL_VIEW", "USER_CREATE", "USER_DELETE", "USER_ENABLE_DISABLE", "USER_READ", "USER_RESET_PASSWORD", "USER_UNLOCK", "USER_UPDATE", "VERSION_HISTORY_VIEW"]'::jsonb))
        UNION ALL SELECT jsonb_array_elements_text('["ADMIN_REQUEST_APPROVE", "ADMIN_REQUEST_REJECT", "AUDIT_EXPORT", "AUDIT_READ", "BACKUP_EXPORT", "BACKUP_RESTORE", "CONFIG_READ", "CONFIG_UPDATE", "DASHBOARD_VIEW", "NOTIFICATION_VIEW", "USER_CREATE", "USER_ENABLE_DISABLE", "USER_READ", "USER_RESET_PASSWORD", "USER_UNLOCK", "USER_UPDATE"]'::jsonb)
      ) s
    ) d
  ) AS perms
  FROM "roles" r WHERE r."name" = 'ADMIN' AND jsonb_typeof(r."permissions") = 'array'
)
UPDATE "roles" r SET "permissions" = n.perms FROM n WHERE r.id = n.id AND r."permissions" IS DISTINCT FROM n.perms;

WITH n AS (
  SELECT r.id, (
    SELECT COALESCE(jsonb_agg(p ORDER BY p), '[]'::jsonb) FROM (
      SELECT DISTINCT p FROM (
        SELECT e.p FROM jsonb_array_elements_text(r."permissions") AS e(p)
        WHERE e.p NOT IN (SELECT jsonb_array_elements_text('["ADMIN_REQUEST_APPROVE", "ADMIN_REQUEST_REJECT", "AHU_STATE_APPROVE", "AHU_STATE_REQUEST", "AHU_STATE_VIEW", "ASSET_IDENTIFIER_CREATE", "ASSET_IDENTIFIER_DELETE", "ASSET_READ", "ASSET_VIEW", "AUDIT_DELETE", "AUDIT_EXPORT", "AUDIT_READ", "BACKUP_EXPORT", "BACKUP_RESTORE", "BLOCK_CHANGE_APPROVE", "BLOCK_CHANGE_REQUEST", "CHECKLIST_CREATE", "CHECKLIST_DELETE", "CHECKLIST_EDIT", "CONFIG_READ", "CONFIG_UPDATE", "CP_PAGE_CREATE", "CP_PAGE_DELETE", "CP_PAGE_EDIT", "CYCLE_READ", "DASHBOARD_ASSIGN", "DASHBOARD_CREATE", "DASHBOARD_MANAGE", "DASHBOARD_VIEW", "EG_CREATE", "EG_DELETE", "EG_EDIT", "EG_VIEW", "EVENT_READ", "FCP_CREATE", "FCP_READ", "FCP_UPDATE", "FCR_APPROVE", "FCR_REQUEST", "FCR_VIEW", "FIELD_ID_UPDATE", "FILTER_APPROVE", "FILTER_BULK_UPLOAD", "FILTER_BYPASS", "FILTER_CREATE", "FILTER_DELETE", "FILTER_EDIT", "FILTER_HIERARCHY_CREATE", "FILTER_HIERARCHY_DELETE", "FILTER_HIERARCHY_EDIT", "FILTER_LIST_EXPORT", "FILTER_OPERATE", "FILTER_REPLACE", "FILTER_RETIRE", "FILTER_REVIEW", "FILTER_RFID_MANAGE", "FILTER_STATUS_UPDATE", "FP_ASSIGN", "FP_CREATE", "FP_DELETE", "FP_READ", "FP_UPDATE", "MANAGE_DEBUG_TRACE", "NOTIFICATION_DELETE", "NOTIFICATION_VIEW", "PM_APPROVE", "PM_CREATE", "PM_DELETE", "PM_DOWNLOAD_TEMPLATE", "PM_EDIT_ENTRY", "PM_EXECUTE", "PM_READ", "PM_RESUBMIT", "PM_REVIEW", "PM_UPDATE", "PM_UPLOAD", "READ_DEBUG_TRACE", "REPLACEMENT_LIST_EXPORT", "REPLACEMENT_LIST_VIEW", "REPLACEMENT_SCHEDULE_APPROVE", "REPLACEMENT_SCHEDULE_REVIEW", "REPLACEMENT_SCHEDULE_UPLOAD", "REPLACEMENT_SCHEDULE_VIEW", "REPORT_EXPORT", "REPORT_GENERATE", "RETIREMENT_LIST_EXPORT", "RETIREMENT_LIST_VIEW", "ROLE_MANAGE", "STAGE_APPROVAL_DECIDE", "STAGE_APPROVAL_VIEW", "USER_CREATE", "USER_DELETE", "USER_ENABLE_DISABLE", "USER_READ", "USER_RESET_PASSWORD", "USER_UNLOCK", "USER_UPDATE", "VERSION_HISTORY_VIEW"]'::jsonb))
        UNION ALL SELECT jsonb_array_elements_text('["ASSET_IDENTIFIER_CREATE", "ASSET_IDENTIFIER_DELETE", "ASSET_READ", "ASSET_VIEW", "AUDIT_EXPORT", "AUDIT_READ", "CYCLE_READ", "DASHBOARD_VIEW", "EG_CREATE", "EG_EDIT", "EG_VIEW", "EVENT_READ", "FILTER_BULK_UPLOAD", "FILTER_BYPASS", "FILTER_CREATE", "FILTER_EDIT", "FILTER_HIERARCHY_CREATE", "FILTER_HIERARCHY_EDIT", "FILTER_LIST_EXPORT", "FILTER_OPERATE", "FILTER_REPLACE", "FILTER_RETIRE", "FILTER_RFID_MANAGE", "FILTER_STATUS_UPDATE", "NOTIFICATION_VIEW", "PM_CREATE", "PM_DOWNLOAD_TEMPLATE", "PM_EXECUTE", "PM_READ", "PM_RESUBMIT", "PM_UPLOAD", "REPLACEMENT_LIST_EXPORT", "REPLACEMENT_LIST_VIEW", "REPLACEMENT_SCHEDULE_UPLOAD", "REPLACEMENT_SCHEDULE_VIEW", "REPORT_EXPORT", "REPORT_GENERATE", "RETIREMENT_LIST_EXPORT", "RETIREMENT_LIST_VIEW"]'::jsonb)
      ) s
    ) d
  ) AS perms
  FROM "roles" r WHERE r."name" = 'SUPERVISOR' AND jsonb_typeof(r."permissions") = 'array'
)
UPDATE "roles" r SET "permissions" = n.perms FROM n WHERE r.id = n.id AND r."permissions" IS DISTINCT FROM n.perms;

WITH n AS (
  SELECT r.id, (
    SELECT COALESCE(jsonb_agg(p ORDER BY p), '[]'::jsonb) FROM (
      SELECT DISTINCT p FROM (
        SELECT e.p FROM jsonb_array_elements_text(r."permissions") AS e(p)
        WHERE e.p NOT IN (SELECT jsonb_array_elements_text('["ADMIN_REQUEST_APPROVE", "ADMIN_REQUEST_REJECT", "AHU_STATE_APPROVE", "AHU_STATE_REQUEST", "AHU_STATE_VIEW", "ASSET_IDENTIFIER_CREATE", "ASSET_IDENTIFIER_DELETE", "ASSET_READ", "ASSET_VIEW", "AUDIT_DELETE", "AUDIT_EXPORT", "AUDIT_READ", "BACKUP_EXPORT", "BACKUP_RESTORE", "BLOCK_CHANGE_APPROVE", "BLOCK_CHANGE_REQUEST", "CHECKLIST_CREATE", "CHECKLIST_DELETE", "CHECKLIST_EDIT", "CONFIG_READ", "CONFIG_UPDATE", "CP_PAGE_CREATE", "CP_PAGE_DELETE", "CP_PAGE_EDIT", "CYCLE_READ", "DASHBOARD_ASSIGN", "DASHBOARD_CREATE", "DASHBOARD_MANAGE", "DASHBOARD_VIEW", "EG_CREATE", "EG_DELETE", "EG_EDIT", "EG_VIEW", "EVENT_READ", "FCP_READ", "FCR_APPROVE", "FCR_REQUEST", "FCR_VIEW", "FIELD_ID_UPDATE", "FILTER_APPROVE", "FILTER_BULK_UPLOAD", "FILTER_BYPASS", "FILTER_CREATE", "FILTER_DELETE", "FILTER_EDIT", "FILTER_HIERARCHY_CREATE", "FILTER_HIERARCHY_DELETE", "FILTER_HIERARCHY_EDIT", "FILTER_LIST_EXPORT", "FILTER_OPERATE", "FILTER_REPLACE", "FILTER_RETIRE", "FILTER_REVIEW", "FILTER_RFID_MANAGE", "FILTER_STATUS_UPDATE", "FP_ASSIGN", "FP_CREATE", "FP_DELETE", "FP_READ", "FP_UPDATE", "MANAGE_DEBUG_TRACE", "NOTIFICATION_DELETE", "NOTIFICATION_VIEW", "PM_APPROVE", "PM_CREATE", "PM_DELETE", "PM_DOWNLOAD_TEMPLATE", "PM_EDIT_ENTRY", "PM_EXECUTE", "PM_READ", "PM_RESUBMIT", "PM_REVIEW", "PM_UPDATE", "PM_UPLOAD", "READ_DEBUG_TRACE", "REPLACEMENT_LIST_EXPORT", "REPLACEMENT_LIST_VIEW", "REPLACEMENT_SCHEDULE_APPROVE", "REPLACEMENT_SCHEDULE_REVIEW", "REPLACEMENT_SCHEDULE_UPLOAD", "REPLACEMENT_SCHEDULE_VIEW", "REPORT_EXPORT", "REPORT_GENERATE", "RETIREMENT_LIST_EXPORT", "RETIREMENT_LIST_VIEW", "ROLE_MANAGE", "STAGE_APPROVAL_DECIDE", "STAGE_APPROVAL_VIEW", "USER_CREATE", "USER_DELETE", "USER_ENABLE_DISABLE", "USER_READ", "USER_RESET_PASSWORD", "USER_UNLOCK", "USER_UPDATE", "VERSION_HISTORY_VIEW"]'::jsonb))
        UNION ALL SELECT jsonb_array_elements_text('["ASSET_READ", "ASSET_VIEW", "AUDIT_EXPORT", "AUDIT_READ", "CYCLE_READ", "DASHBOARD_VIEW", "EG_CREATE", "EG_EDIT", "EG_VIEW", "FILTER_LIST_EXPORT", "FILTER_RETIRE", "FILTER_REVIEW", "FILTER_STATUS_UPDATE", "NOTIFICATION_VIEW", "PM_READ", "PM_REVIEW", "REPLACEMENT_LIST_EXPORT", "REPLACEMENT_LIST_VIEW", "REPLACEMENT_SCHEDULE_REVIEW", "REPLACEMENT_SCHEDULE_VIEW", "REPORT_EXPORT", "REPORT_GENERATE", "RETIREMENT_LIST_EXPORT", "RETIREMENT_LIST_VIEW"]'::jsonb)
      ) s
    ) d
  ) AS perms
  FROM "roles" r WHERE r."name" = 'MANAGER' AND jsonb_typeof(r."permissions") = 'array'
)
UPDATE "roles" r SET "permissions" = n.perms FROM n WHERE r.id = n.id AND r."permissions" IS DISTINCT FROM n.perms;

WITH n AS (
  SELECT r.id, (
    SELECT COALESCE(jsonb_agg(p ORDER BY p), '[]'::jsonb) FROM (
      SELECT DISTINCT p FROM (
        SELECT e.p FROM jsonb_array_elements_text(r."permissions") AS e(p)
        WHERE e.p NOT IN (SELECT jsonb_array_elements_text('["ADMIN_REQUEST_APPROVE", "ADMIN_REQUEST_REJECT", "AHU_STATE_APPROVE", "AHU_STATE_REQUEST", "AHU_STATE_VIEW", "ASSET_IDENTIFIER_CREATE", "ASSET_IDENTIFIER_DELETE", "ASSET_READ", "ASSET_VIEW", "AUDIT_DELETE", "AUDIT_EXPORT", "AUDIT_READ", "BACKUP_EXPORT", "BACKUP_RESTORE", "BLOCK_CHANGE_APPROVE", "BLOCK_CHANGE_REQUEST", "CHECKLIST_CREATE", "CHECKLIST_DELETE", "CHECKLIST_EDIT", "CONFIG_READ", "CONFIG_UPDATE", "CP_PAGE_CREATE", "CP_PAGE_DELETE", "CP_PAGE_EDIT", "CYCLE_READ", "DASHBOARD_ASSIGN", "DASHBOARD_CREATE", "DASHBOARD_MANAGE", "DASHBOARD_VIEW", "EG_CREATE", "EG_DELETE", "EG_EDIT", "EG_VIEW", "EVENT_READ", "FCP_READ", "FCR_APPROVE", "FCR_REQUEST", "FCR_VIEW", "FIELD_ID_UPDATE", "FILTER_APPROVE", "FILTER_BULK_UPLOAD", "FILTER_BYPASS", "FILTER_CREATE", "FILTER_DELETE", "FILTER_EDIT", "FILTER_HIERARCHY_CREATE", "FILTER_HIERARCHY_DELETE", "FILTER_HIERARCHY_EDIT", "FILTER_LIST_EXPORT", "FILTER_OPERATE", "FILTER_REPLACE", "FILTER_RETIRE", "FILTER_REVIEW", "FILTER_RFID_MANAGE", "FILTER_STATUS_UPDATE", "FP_ASSIGN", "FP_CREATE", "FP_DELETE", "FP_READ", "FP_UPDATE", "MANAGE_DEBUG_TRACE", "NOTIFICATION_DELETE", "NOTIFICATION_VIEW", "PM_APPROVE", "PM_CREATE", "PM_DELETE", "PM_DOWNLOAD_TEMPLATE", "PM_EDIT_ENTRY", "PM_EXECUTE", "PM_READ", "PM_RESUBMIT", "PM_REVIEW", "PM_UPDATE", "PM_UPLOAD", "READ_DEBUG_TRACE", "REPLACEMENT_LIST_EXPORT", "REPLACEMENT_LIST_VIEW", "REPLACEMENT_SCHEDULE_APPROVE", "REPLACEMENT_SCHEDULE_REVIEW", "REPLACEMENT_SCHEDULE_UPLOAD", "REPLACEMENT_SCHEDULE_VIEW", "REPORT_EXPORT", "REPORT_GENERATE", "RETIREMENT_LIST_EXPORT", "RETIREMENT_LIST_VIEW", "ROLE_MANAGE", "STAGE_APPROVAL_DECIDE", "STAGE_APPROVAL_VIEW", "USER_CREATE", "USER_DELETE", "USER_ENABLE_DISABLE", "USER_READ", "USER_RESET_PASSWORD", "USER_UNLOCK", "USER_UPDATE", "VERSION_HISTORY_VIEW"]'::jsonb))
        UNION ALL SELECT jsonb_array_elements_text('["ASSET_READ", "ASSET_VIEW", "AUDIT_EXPORT", "AUDIT_READ", "CYCLE_READ", "DASHBOARD_VIEW", "EVENT_READ", "FILTER_APPROVE", "FILTER_LIST_EXPORT", "NOTIFICATION_VIEW", "PM_APPROVE", "PM_READ", "REPLACEMENT_LIST_VIEW", "REPLACEMENT_SCHEDULE_APPROVE", "REPLACEMENT_SCHEDULE_VIEW", "REPORT_EXPORT", "REPORT_GENERATE"]'::jsonb)
      ) s
    ) d
  ) AS perms
  FROM "roles" r WHERE r."name" = 'QA' AND jsonb_typeof(r."permissions") = 'array'
)
UPDATE "roles" r SET "permissions" = n.perms FROM n WHERE r.id = n.id AND r."permissions" IS DISTINCT FROM n.perms;

WITH n AS (
  SELECT r.id, (
    SELECT COALESCE(jsonb_agg(p ORDER BY p), '[]'::jsonb) FROM (
      SELECT DISTINCT p FROM (
        SELECT e.p FROM jsonb_array_elements_text(r."permissions") AS e(p)
        WHERE e.p NOT IN (SELECT jsonb_array_elements_text('["ADMIN_REQUEST_APPROVE", "ADMIN_REQUEST_REJECT", "AHU_STATE_APPROVE", "AHU_STATE_REQUEST", "AHU_STATE_VIEW", "ASSET_IDENTIFIER_CREATE", "ASSET_IDENTIFIER_DELETE", "ASSET_READ", "ASSET_VIEW", "AUDIT_DELETE", "AUDIT_EXPORT", "AUDIT_READ", "BACKUP_EXPORT", "BACKUP_RESTORE", "BLOCK_CHANGE_APPROVE", "BLOCK_CHANGE_REQUEST", "CHECKLIST_CREATE", "CHECKLIST_DELETE", "CHECKLIST_EDIT", "CONFIG_READ", "CONFIG_UPDATE", "CP_PAGE_CREATE", "CP_PAGE_DELETE", "CP_PAGE_EDIT", "CYCLE_READ", "DASHBOARD_ASSIGN", "DASHBOARD_CREATE", "DASHBOARD_MANAGE", "DASHBOARD_VIEW", "EG_CREATE", "EG_DELETE", "EG_EDIT", "EG_VIEW", "EVENT_READ", "FCP_READ", "FCR_APPROVE", "FCR_REQUEST", "FCR_VIEW", "FIELD_ID_UPDATE", "FILTER_APPROVE", "FILTER_BULK_UPLOAD", "FILTER_BYPASS", "FILTER_CREATE", "FILTER_DELETE", "FILTER_EDIT", "FILTER_HIERARCHY_CREATE", "FILTER_HIERARCHY_DELETE", "FILTER_HIERARCHY_EDIT", "FILTER_LIST_EXPORT", "FILTER_OPERATE", "FILTER_REPLACE", "FILTER_RETIRE", "FILTER_REVIEW", "FILTER_RFID_MANAGE", "FILTER_STATUS_UPDATE", "FP_ASSIGN", "FP_CREATE", "FP_DELETE", "FP_READ", "FP_UPDATE", "MANAGE_DEBUG_TRACE", "NOTIFICATION_DELETE", "NOTIFICATION_VIEW", "PM_APPROVE", "PM_CREATE", "PM_DELETE", "PM_DOWNLOAD_TEMPLATE", "PM_EDIT_ENTRY", "PM_EXECUTE", "PM_READ", "PM_RESUBMIT", "PM_REVIEW", "PM_UPDATE", "PM_UPLOAD", "READ_DEBUG_TRACE", "REPLACEMENT_LIST_EXPORT", "REPLACEMENT_LIST_VIEW", "REPLACEMENT_SCHEDULE_APPROVE", "REPLACEMENT_SCHEDULE_REVIEW", "REPLACEMENT_SCHEDULE_UPLOAD", "REPLACEMENT_SCHEDULE_VIEW", "REPORT_EXPORT", "REPORT_GENERATE", "RETIREMENT_LIST_EXPORT", "RETIREMENT_LIST_VIEW", "ROLE_MANAGE", "STAGE_APPROVAL_DECIDE", "STAGE_APPROVAL_VIEW", "USER_CREATE", "USER_DELETE", "USER_ENABLE_DISABLE", "USER_READ", "USER_RESET_PASSWORD", "USER_UNLOCK", "USER_UPDATE", "VERSION_HISTORY_VIEW"]'::jsonb))
        UNION ALL SELECT jsonb_array_elements_text('["AHU_STATE_APPROVE", "AHU_STATE_VIEW", "ASSET_IDENTIFIER_CREATE", "ASSET_IDENTIFIER_DELETE", "ASSET_READ", "ASSET_VIEW", "AUDIT_EXPORT", "AUDIT_READ", "CYCLE_READ", "DASHBOARD_VIEW", "EG_CREATE", "EG_EDIT", "EG_VIEW", "FCR_APPROVE", "FCR_VIEW", "FILTER_BULK_UPLOAD", "FILTER_BYPASS", "FILTER_CREATE", "FILTER_EDIT", "FILTER_HIERARCHY_CREATE", "FILTER_HIERARCHY_EDIT", "FILTER_LIST_EXPORT", "FILTER_OPERATE", "FILTER_REPLACE", "FILTER_RETIRE", "FILTER_RFID_MANAGE", "NOTIFICATION_VIEW", "PM_CREATE", "PM_DOWNLOAD_TEMPLATE", "PM_EXECUTE", "PM_READ", "PM_RESUBMIT", "PM_UPDATE", "PM_UPLOAD", "REPLACEMENT_LIST_EXPORT", "REPLACEMENT_LIST_VIEW", "REPLACEMENT_SCHEDULE_UPLOAD", "REPLACEMENT_SCHEDULE_VIEW", "REPORT_EXPORT", "REPORT_GENERATE", "RETIREMENT_LIST_EXPORT", "RETIREMENT_LIST_VIEW", "STAGE_APPROVAL_DECIDE", "STAGE_APPROVAL_VIEW"]'::jsonb)
      ) s
    ) d
  ) AS perms
  FROM "roles" r WHERE r."name" = 'SHIFTOFFICER' AND jsonb_typeof(r."permissions") = 'array'
)
UPDATE "roles" r SET "permissions" = n.perms FROM n WHERE r.id = n.id AND r."permissions" IS DISTINCT FROM n.perms;

WITH n AS (
  SELECT r.id, (
    SELECT COALESCE(jsonb_agg(p ORDER BY p), '[]'::jsonb) FROM (
      SELECT DISTINCT p FROM (
        SELECT e.p FROM jsonb_array_elements_text(r."permissions") AS e(p)
        WHERE e.p NOT IN (SELECT jsonb_array_elements_text('["ADMIN_REQUEST_APPROVE", "ADMIN_REQUEST_REJECT", "AHU_STATE_APPROVE", "AHU_STATE_REQUEST", "AHU_STATE_VIEW", "ASSET_IDENTIFIER_CREATE", "ASSET_IDENTIFIER_DELETE", "ASSET_READ", "ASSET_VIEW", "AUDIT_DELETE", "AUDIT_EXPORT", "AUDIT_READ", "BACKUP_EXPORT", "BACKUP_RESTORE", "BLOCK_CHANGE_APPROVE", "BLOCK_CHANGE_REQUEST", "CHECKLIST_CREATE", "CHECKLIST_DELETE", "CHECKLIST_EDIT", "CONFIG_READ", "CONFIG_UPDATE", "CP_PAGE_CREATE", "CP_PAGE_DELETE", "CP_PAGE_EDIT", "CYCLE_READ", "DASHBOARD_ASSIGN", "DASHBOARD_CREATE", "DASHBOARD_MANAGE", "DASHBOARD_VIEW", "EG_CREATE", "EG_DELETE", "EG_EDIT", "EG_VIEW", "EVENT_READ", "FCP_READ", "FCR_APPROVE", "FCR_REQUEST", "FCR_VIEW", "FIELD_ID_UPDATE", "FILTER_APPROVE", "FILTER_BULK_UPLOAD", "FILTER_BYPASS", "FILTER_CREATE", "FILTER_DELETE", "FILTER_EDIT", "FILTER_HIERARCHY_CREATE", "FILTER_HIERARCHY_DELETE", "FILTER_HIERARCHY_EDIT", "FILTER_LIST_EXPORT", "FILTER_OPERATE", "FILTER_REPLACE", "FILTER_RETIRE", "FILTER_REVIEW", "FILTER_RFID_MANAGE", "FILTER_STATUS_UPDATE", "FP_ASSIGN", "FP_CREATE", "FP_DELETE", "FP_READ", "FP_UPDATE", "MANAGE_DEBUG_TRACE", "NOTIFICATION_DELETE", "NOTIFICATION_VIEW", "PM_APPROVE", "PM_CREATE", "PM_DELETE", "PM_DOWNLOAD_TEMPLATE", "PM_EDIT_ENTRY", "PM_EXECUTE", "PM_READ", "PM_RESUBMIT", "PM_REVIEW", "PM_UPDATE", "PM_UPLOAD", "READ_DEBUG_TRACE", "REPLACEMENT_LIST_EXPORT", "REPLACEMENT_LIST_VIEW", "REPLACEMENT_SCHEDULE_APPROVE", "REPLACEMENT_SCHEDULE_REVIEW", "REPLACEMENT_SCHEDULE_UPLOAD", "REPLACEMENT_SCHEDULE_VIEW", "REPORT_EXPORT", "REPORT_GENERATE", "RETIREMENT_LIST_EXPORT", "RETIREMENT_LIST_VIEW", "ROLE_MANAGE", "STAGE_APPROVAL_DECIDE", "STAGE_APPROVAL_VIEW", "USER_CREATE", "USER_DELETE", "USER_ENABLE_DISABLE", "USER_READ", "USER_RESET_PASSWORD", "USER_UNLOCK", "USER_UPDATE", "VERSION_HISTORY_VIEW"]'::jsonb))
        UNION ALL SELECT jsonb_array_elements_text('["AHU_STATE_REQUEST", "AHU_STATE_VIEW", "ASSET_IDENTIFIER_CREATE", "ASSET_IDENTIFIER_DELETE", "ASSET_READ", "ASSET_VIEW", "CYCLE_READ", "DASHBOARD_VIEW", "EVENT_READ", "FCR_REQUEST", "FCR_VIEW", "FILTER_BYPASS", "FILTER_OPERATE", "FILTER_REPLACE", "FILTER_RFID_MANAGE", "NOTIFICATION_VIEW", "PM_EXECUTE", "PM_READ", "REPLACEMENT_LIST_VIEW", "REPLACEMENT_SCHEDULE_VIEW"]'::jsonb)
      ) s
    ) d
  ) AS perms
  FROM "roles" r WHERE r."name" = 'OPERATOR' AND jsonb_typeof(r."permissions") = 'array'
)
UPDATE "roles" r SET "permissions" = n.perms FROM n WHERE r.id = n.id AND r."permissions" IS DISTINCT FROM n.perms;

-- 2. role_configs: every feature toggle (true / false) and the menu items -----------------------------------
UPDATE "role_configs" rc SET "permissions" = rc."permissions" || '{"admin_requests.approve": true, "admin_requests.reject": true, "ahu_state.approve": false, "ahu_state.request": false, "ahu_state.view": false, "assets.view": false, "audit.delete": false, "audit.export": true, "audit.view": true, "backup.export": true, "backup.restore": true, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": false, "config.edit": true, "config.field_ids": false, "config.view": true, "cycles.view": false, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": false, "equipment_groups.delete": false, "equipment_groups.edit": false, "equipment_groups.view": false, "fcr.approve": false, "fcr.request": false, "fcr.view": false, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": false, "filters.bulk_upload": false, "filters.bypass": false, "filters.create": false, "filters.delete": false, "filters.edit": false, "filters.events": false, "filters.export": false, "filters.hierarchy_create": false, "filters.hierarchy_delete": false, "filters.hierarchy_edit": false, "filters.operate": false, "filters.replace": false, "filters.retire": false, "filters.review": false, "filters.rfid_manage": false, "filters.status_update": false, "lifecycle.export": false, "notifications.delete": false, "notifications.view": true, "pm.approve": false, "pm.create": false, "pm.delete": false, "pm.download_template": false, "pm.edit": false, "pm.edit_entry": false, "pm.execute": false, "pm.resubmit": false, "pm.review": false, "pm.upload": false, "pm.view": false, "replacement.view": false, "replacement_list.export": false, "replacement_schedule.approve": false, "replacement_schedule.review": false, "replacement_schedule.upload": false, "replacement_schedule.view": false, "retirement.view": false, "retirement_list.export": false, "roles.manage": false, "stage_approvals.decide": false, "stage_approvals.view": false, "users.create": true, "users.delete": false, "users.edit": true, "users.enable_disable": true, "users.reset_password": true, "users.unlock": true, "users.view": true, "version_history.view": false}'::jsonb
WHERE rc."role" = 'ADMIN' AND jsonb_typeof(rc."permissions") = 'object' AND NOT rc."permissions" @> '{"admin_requests.approve": true, "admin_requests.reject": true, "ahu_state.approve": false, "ahu_state.request": false, "ahu_state.view": false, "assets.view": false, "audit.delete": false, "audit.export": true, "audit.view": true, "backup.export": true, "backup.restore": true, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": false, "config.edit": true, "config.field_ids": false, "config.view": true, "cycles.view": false, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": false, "equipment_groups.delete": false, "equipment_groups.edit": false, "equipment_groups.view": false, "fcr.approve": false, "fcr.request": false, "fcr.view": false, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": false, "filters.bulk_upload": false, "filters.bypass": false, "filters.create": false, "filters.delete": false, "filters.edit": false, "filters.events": false, "filters.export": false, "filters.hierarchy_create": false, "filters.hierarchy_delete": false, "filters.hierarchy_edit": false, "filters.operate": false, "filters.replace": false, "filters.retire": false, "filters.review": false, "filters.rfid_manage": false, "filters.status_update": false, "lifecycle.export": false, "notifications.delete": false, "notifications.view": true, "pm.approve": false, "pm.create": false, "pm.delete": false, "pm.download_template": false, "pm.edit": false, "pm.edit_entry": false, "pm.execute": false, "pm.resubmit": false, "pm.review": false, "pm.upload": false, "pm.view": false, "replacement.view": false, "replacement_list.export": false, "replacement_schedule.approve": false, "replacement_schedule.review": false, "replacement_schedule.upload": false, "replacement_schedule.view": false, "retirement.view": false, "retirement_list.export": false, "roles.manage": false, "stage_approvals.decide": false, "stage_approvals.view": false, "users.create": true, "users.delete": false, "users.edit": true, "users.enable_disable": true, "users.reset_password": true, "users.unlock": true, "users.view": true, "version_history.view": false}'::jsonb;
UPDATE "role_configs" rc SET "sidebar_items" = '["dashboard", "users", "admin-requests", "configuration", "notifications", "audit"]'::jsonb
WHERE rc."role" = 'ADMIN' AND rc."sidebar_items" IS DISTINCT FROM '["dashboard", "users", "admin-requests", "configuration", "notifications", "audit"]'::jsonb;

UPDATE "role_configs" rc SET "permissions" = rc."permissions" || '{"admin_requests.approve": false, "admin_requests.reject": false, "ahu_state.approve": false, "ahu_state.request": false, "ahu_state.view": false, "assets.view": true, "audit.delete": false, "audit.export": true, "audit.view": true, "backup.export": false, "backup.restore": false, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": true, "config.edit": false, "config.field_ids": false, "config.view": false, "cycles.view": true, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": true, "equipment_groups.delete": false, "equipment_groups.edit": true, "equipment_groups.view": true, "fcr.approve": false, "fcr.request": false, "fcr.view": false, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": false, "filters.bulk_upload": true, "filters.bypass": true, "filters.create": true, "filters.delete": false, "filters.edit": true, "filters.events": true, "filters.export": true, "filters.hierarchy_create": true, "filters.hierarchy_delete": false, "filters.hierarchy_edit": true, "filters.operate": true, "filters.replace": true, "filters.retire": true, "filters.review": false, "filters.rfid_manage": true, "filters.status_update": true, "lifecycle.export": true, "notifications.delete": false, "notifications.view": true, "pm.approve": false, "pm.create": true, "pm.delete": false, "pm.download_template": true, "pm.edit": false, "pm.edit_entry": false, "pm.execute": true, "pm.resubmit": true, "pm.review": false, "pm.upload": true, "pm.view": true, "replacement.view": true, "replacement_list.export": true, "replacement_schedule.approve": false, "replacement_schedule.review": false, "replacement_schedule.upload": true, "replacement_schedule.view": true, "retirement.view": true, "retirement_list.export": true, "roles.manage": false, "stage_approvals.decide": false, "stage_approvals.view": false, "users.create": false, "users.delete": false, "users.edit": false, "users.enable_disable": false, "users.reset_password": false, "users.unlock": false, "users.view": false, "version_history.view": false}'::jsonb
WHERE rc."role" = 'SUPERVISOR' AND jsonb_typeof(rc."permissions") = 'object' AND NOT rc."permissions" @> '{"admin_requests.approve": false, "admin_requests.reject": false, "ahu_state.approve": false, "ahu_state.request": false, "ahu_state.view": false, "assets.view": true, "audit.delete": false, "audit.export": true, "audit.view": true, "backup.export": false, "backup.restore": false, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": true, "config.edit": false, "config.field_ids": false, "config.view": false, "cycles.view": true, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": true, "equipment_groups.delete": false, "equipment_groups.edit": true, "equipment_groups.view": true, "fcr.approve": false, "fcr.request": false, "fcr.view": false, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": false, "filters.bulk_upload": true, "filters.bypass": true, "filters.create": true, "filters.delete": false, "filters.edit": true, "filters.events": true, "filters.export": true, "filters.hierarchy_create": true, "filters.hierarchy_delete": false, "filters.hierarchy_edit": true, "filters.operate": true, "filters.replace": true, "filters.retire": true, "filters.review": false, "filters.rfid_manage": true, "filters.status_update": true, "lifecycle.export": true, "notifications.delete": false, "notifications.view": true, "pm.approve": false, "pm.create": true, "pm.delete": false, "pm.download_template": true, "pm.edit": false, "pm.edit_entry": false, "pm.execute": true, "pm.resubmit": true, "pm.review": false, "pm.upload": true, "pm.view": true, "replacement.view": true, "replacement_list.export": true, "replacement_schedule.approve": false, "replacement_schedule.review": false, "replacement_schedule.upload": true, "replacement_schedule.view": true, "retirement.view": true, "retirement_list.export": true, "roles.manage": false, "stage_approvals.decide": false, "stage_approvals.view": false, "users.create": false, "users.delete": false, "users.edit": false, "users.enable_disable": false, "users.reset_password": false, "users.unlock": false, "users.view": false, "version_history.view": false}'::jsonb;
UPDATE "role_configs" rc SET "sidebar_items" = '["dashboard", "notifications", "my-tasks", "filter-list", "pm-schedules", "filter-replacements", "filter-retirements", "equipment-groups", "cleaning-cycles", "filter-lifecycle-report", "quality-notifications", "rfid-track-record", "deviations", "audit"]'::jsonb
WHERE rc."role" = 'SUPERVISOR' AND rc."sidebar_items" IS DISTINCT FROM '["dashboard", "notifications", "my-tasks", "filter-list", "pm-schedules", "filter-replacements", "filter-retirements", "equipment-groups", "cleaning-cycles", "filter-lifecycle-report", "quality-notifications", "rfid-track-record", "deviations", "audit"]'::jsonb;

UPDATE "role_configs" rc SET "permissions" = rc."permissions" || '{"admin_requests.approve": false, "admin_requests.reject": false, "ahu_state.approve": false, "ahu_state.request": false, "ahu_state.view": false, "assets.view": true, "audit.delete": false, "audit.export": true, "audit.view": true, "backup.export": false, "backup.restore": false, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": true, "config.edit": false, "config.field_ids": false, "config.view": false, "cycles.view": true, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": true, "equipment_groups.delete": false, "equipment_groups.edit": true, "equipment_groups.view": true, "fcr.approve": false, "fcr.request": false, "fcr.view": false, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": false, "filters.bulk_upload": false, "filters.bypass": false, "filters.create": false, "filters.delete": false, "filters.edit": false, "filters.events": false, "filters.export": true, "filters.hierarchy_create": false, "filters.hierarchy_delete": false, "filters.hierarchy_edit": false, "filters.operate": false, "filters.replace": false, "filters.retire": true, "filters.review": true, "filters.rfid_manage": false, "filters.status_update": true, "lifecycle.export": true, "notifications.delete": false, "notifications.view": true, "pm.approve": false, "pm.create": false, "pm.delete": false, "pm.download_template": false, "pm.edit": false, "pm.edit_entry": false, "pm.execute": false, "pm.resubmit": false, "pm.review": true, "pm.upload": false, "pm.view": true, "replacement.view": true, "replacement_list.export": true, "replacement_schedule.approve": false, "replacement_schedule.review": true, "replacement_schedule.upload": false, "replacement_schedule.view": true, "retirement.view": true, "retirement_list.export": true, "roles.manage": false, "stage_approvals.decide": false, "stage_approvals.view": false, "users.create": false, "users.delete": false, "users.edit": false, "users.enable_disable": false, "users.reset_password": false, "users.unlock": false, "users.view": false, "version_history.view": false}'::jsonb
WHERE rc."role" = 'MANAGER' AND jsonb_typeof(rc."permissions") = 'object' AND NOT rc."permissions" @> '{"admin_requests.approve": false, "admin_requests.reject": false, "ahu_state.approve": false, "ahu_state.request": false, "ahu_state.view": false, "assets.view": true, "audit.delete": false, "audit.export": true, "audit.view": true, "backup.export": false, "backup.restore": false, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": true, "config.edit": false, "config.field_ids": false, "config.view": false, "cycles.view": true, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": true, "equipment_groups.delete": false, "equipment_groups.edit": true, "equipment_groups.view": true, "fcr.approve": false, "fcr.request": false, "fcr.view": false, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": false, "filters.bulk_upload": false, "filters.bypass": false, "filters.create": false, "filters.delete": false, "filters.edit": false, "filters.events": false, "filters.export": true, "filters.hierarchy_create": false, "filters.hierarchy_delete": false, "filters.hierarchy_edit": false, "filters.operate": false, "filters.replace": false, "filters.retire": true, "filters.review": true, "filters.rfid_manage": false, "filters.status_update": true, "lifecycle.export": true, "notifications.delete": false, "notifications.view": true, "pm.approve": false, "pm.create": false, "pm.delete": false, "pm.download_template": false, "pm.edit": false, "pm.edit_entry": false, "pm.execute": false, "pm.resubmit": false, "pm.review": true, "pm.upload": false, "pm.view": true, "replacement.view": true, "replacement_list.export": true, "replacement_schedule.approve": false, "replacement_schedule.review": true, "replacement_schedule.upload": false, "replacement_schedule.view": true, "retirement.view": true, "retirement_list.export": true, "roles.manage": false, "stage_approvals.decide": false, "stage_approvals.view": false, "users.create": false, "users.delete": false, "users.edit": false, "users.enable_disable": false, "users.reset_password": false, "users.unlock": false, "users.view": false, "version_history.view": false}'::jsonb;
UPDATE "role_configs" rc SET "sidebar_items" = '["dashboard", "filter-list", "pm-schedules", "filter-replacements", "filter-retirements", "equipment-groups", "cleaning-cycles", "filter-lifecycle-report", "quality-notifications", "rfid-track-record", "deviations", "notifications", "audit"]'::jsonb
WHERE rc."role" = 'MANAGER' AND rc."sidebar_items" IS DISTINCT FROM '["dashboard", "filter-list", "pm-schedules", "filter-replacements", "filter-retirements", "equipment-groups", "cleaning-cycles", "filter-lifecycle-report", "quality-notifications", "rfid-track-record", "deviations", "notifications", "audit"]'::jsonb;

UPDATE "role_configs" rc SET "permissions" = rc."permissions" || '{"admin_requests.approve": false, "admin_requests.reject": false, "ahu_state.approve": false, "ahu_state.request": false, "ahu_state.view": false, "assets.view": true, "audit.delete": false, "audit.export": true, "audit.view": true, "backup.export": false, "backup.restore": false, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": true, "config.edit": false, "config.field_ids": false, "config.view": false, "cycles.view": true, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": false, "equipment_groups.delete": false, "equipment_groups.edit": false, "equipment_groups.view": false, "fcr.approve": false, "fcr.request": false, "fcr.view": false, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": true, "filters.bulk_upload": false, "filters.bypass": false, "filters.create": false, "filters.delete": false, "filters.edit": false, "filters.events": true, "filters.export": true, "filters.hierarchy_create": false, "filters.hierarchy_delete": false, "filters.hierarchy_edit": false, "filters.operate": false, "filters.replace": false, "filters.retire": false, "filters.review": false, "filters.rfid_manage": false, "filters.status_update": false, "lifecycle.export": true, "notifications.delete": false, "notifications.view": true, "pm.approve": true, "pm.create": false, "pm.delete": false, "pm.download_template": false, "pm.edit": false, "pm.edit_entry": false, "pm.execute": false, "pm.resubmit": false, "pm.review": false, "pm.upload": false, "pm.view": true, "replacement.view": true, "replacement_list.export": false, "replacement_schedule.approve": true, "replacement_schedule.review": false, "replacement_schedule.upload": false, "replacement_schedule.view": true, "retirement.view": false, "retirement_list.export": false, "roles.manage": false, "stage_approvals.decide": false, "stage_approvals.view": false, "users.create": false, "users.delete": false, "users.edit": false, "users.enable_disable": false, "users.reset_password": false, "users.unlock": false, "users.view": false, "version_history.view": false}'::jsonb
WHERE rc."role" = 'QA' AND jsonb_typeof(rc."permissions") = 'object' AND NOT rc."permissions" @> '{"admin_requests.approve": false, "admin_requests.reject": false, "ahu_state.approve": false, "ahu_state.request": false, "ahu_state.view": false, "assets.view": true, "audit.delete": false, "audit.export": true, "audit.view": true, "backup.export": false, "backup.restore": false, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": true, "config.edit": false, "config.field_ids": false, "config.view": false, "cycles.view": true, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": false, "equipment_groups.delete": false, "equipment_groups.edit": false, "equipment_groups.view": false, "fcr.approve": false, "fcr.request": false, "fcr.view": false, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": true, "filters.bulk_upload": false, "filters.bypass": false, "filters.create": false, "filters.delete": false, "filters.edit": false, "filters.events": true, "filters.export": true, "filters.hierarchy_create": false, "filters.hierarchy_delete": false, "filters.hierarchy_edit": false, "filters.operate": false, "filters.replace": false, "filters.retire": false, "filters.review": false, "filters.rfid_manage": false, "filters.status_update": false, "lifecycle.export": true, "notifications.delete": false, "notifications.view": true, "pm.approve": true, "pm.create": false, "pm.delete": false, "pm.download_template": false, "pm.edit": false, "pm.edit_entry": false, "pm.execute": false, "pm.resubmit": false, "pm.review": false, "pm.upload": false, "pm.view": true, "replacement.view": true, "replacement_list.export": false, "replacement_schedule.approve": true, "replacement_schedule.review": false, "replacement_schedule.upload": false, "replacement_schedule.view": true, "retirement.view": false, "retirement_list.export": false, "roles.manage": false, "stage_approvals.decide": false, "stage_approvals.view": false, "users.create": false, "users.delete": false, "users.edit": false, "users.enable_disable": false, "users.reset_password": false, "users.unlock": false, "users.view": false, "version_history.view": false}'::jsonb;
UPDATE "role_configs" rc SET "sidebar_items" = '["dashboard", "notifications", "audit", "filter-list", "pm-schedules", "filter-replacements", "cleaning-cycles", "filter-lifecycle-report", "quality-notifications", "rfid-track-record", "deviations"]'::jsonb
WHERE rc."role" = 'QA' AND rc."sidebar_items" IS DISTINCT FROM '["dashboard", "notifications", "audit", "filter-list", "pm-schedules", "filter-replacements", "cleaning-cycles", "filter-lifecycle-report", "quality-notifications", "rfid-track-record", "deviations"]'::jsonb;

UPDATE "role_configs" rc SET "permissions" = rc."permissions" || '{"admin_requests.approve": false, "admin_requests.reject": false, "ahu_state.approve": true, "ahu_state.request": false, "ahu_state.view": true, "assets.view": true, "audit.delete": false, "audit.export": true, "audit.view": true, "backup.export": false, "backup.restore": false, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": true, "config.edit": false, "config.field_ids": false, "config.view": false, "cycles.view": true, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": true, "equipment_groups.delete": false, "equipment_groups.edit": true, "equipment_groups.view": true, "fcr.approve": true, "fcr.request": false, "fcr.view": true, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": false, "filters.bulk_upload": true, "filters.bypass": true, "filters.create": true, "filters.delete": false, "filters.edit": true, "filters.events": false, "filters.export": true, "filters.hierarchy_create": true, "filters.hierarchy_delete": false, "filters.hierarchy_edit": true, "filters.operate": true, "filters.replace": true, "filters.retire": true, "filters.review": false, "filters.rfid_manage": true, "filters.status_update": false, "lifecycle.export": true, "notifications.delete": false, "notifications.view": true, "pm.approve": false, "pm.create": true, "pm.delete": false, "pm.download_template": true, "pm.edit": true, "pm.edit_entry": false, "pm.execute": true, "pm.resubmit": true, "pm.review": false, "pm.upload": true, "pm.view": true, "replacement.view": true, "replacement_list.export": true, "replacement_schedule.approve": false, "replacement_schedule.review": false, "replacement_schedule.upload": true, "replacement_schedule.view": true, "retirement.view": true, "retirement_list.export": true, "roles.manage": false, "stage_approvals.decide": true, "stage_approvals.view": true, "users.create": false, "users.delete": false, "users.edit": false, "users.enable_disable": false, "users.reset_password": false, "users.unlock": false, "users.view": false, "version_history.view": false}'::jsonb
WHERE rc."role" = 'SHIFTOFFICER' AND jsonb_typeof(rc."permissions") = 'object' AND NOT rc."permissions" @> '{"admin_requests.approve": false, "admin_requests.reject": false, "ahu_state.approve": true, "ahu_state.request": false, "ahu_state.view": true, "assets.view": true, "audit.delete": false, "audit.export": true, "audit.view": true, "backup.export": false, "backup.restore": false, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": true, "config.edit": false, "config.field_ids": false, "config.view": false, "cycles.view": true, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": true, "equipment_groups.delete": false, "equipment_groups.edit": true, "equipment_groups.view": true, "fcr.approve": true, "fcr.request": false, "fcr.view": true, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": false, "filters.bulk_upload": true, "filters.bypass": true, "filters.create": true, "filters.delete": false, "filters.edit": true, "filters.events": false, "filters.export": true, "filters.hierarchy_create": true, "filters.hierarchy_delete": false, "filters.hierarchy_edit": true, "filters.operate": true, "filters.replace": true, "filters.retire": true, "filters.review": false, "filters.rfid_manage": true, "filters.status_update": false, "lifecycle.export": true, "notifications.delete": false, "notifications.view": true, "pm.approve": false, "pm.create": true, "pm.delete": false, "pm.download_template": true, "pm.edit": true, "pm.edit_entry": false, "pm.execute": true, "pm.resubmit": true, "pm.review": false, "pm.upload": true, "pm.view": true, "replacement.view": true, "replacement_list.export": true, "replacement_schedule.approve": false, "replacement_schedule.review": false, "replacement_schedule.upload": true, "replacement_schedule.view": true, "retirement.view": true, "retirement_list.export": true, "roles.manage": false, "stage_approvals.decide": true, "stage_approvals.view": true, "users.create": false, "users.delete": false, "users.edit": false, "users.enable_disable": false, "users.reset_password": false, "users.unlock": false, "users.view": false, "version_history.view": false}'::jsonb;
UPDATE "role_configs" rc SET "sidebar_items" = '["dashboard", "notifications", "my-tasks", "filter-list", "pm-schedules", "filter-replacements", "filter-retirements", "equipment-groups", "cleaning-cycles", "filter-lifecycle-report", "quality-notifications", "rfid-track-record", "deviations", "stage-approvals", "fcr", "ahu-state", "audit"]'::jsonb
WHERE rc."role" = 'SHIFTOFFICER' AND rc."sidebar_items" IS DISTINCT FROM '["dashboard", "notifications", "my-tasks", "filter-list", "pm-schedules", "filter-replacements", "filter-retirements", "equipment-groups", "cleaning-cycles", "filter-lifecycle-report", "quality-notifications", "rfid-track-record", "deviations", "stage-approvals", "fcr", "ahu-state", "audit"]'::jsonb;

UPDATE "role_configs" rc SET "permissions" = rc."permissions" || '{"admin_requests.approve": false, "admin_requests.reject": false, "ahu_state.approve": false, "ahu_state.request": true, "ahu_state.view": true, "assets.view": true, "audit.delete": false, "audit.export": false, "audit.view": false, "backup.export": false, "backup.restore": false, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": false, "config.edit": false, "config.field_ids": false, "config.view": false, "cycles.view": true, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": false, "equipment_groups.delete": false, "equipment_groups.edit": false, "equipment_groups.view": false, "fcr.approve": false, "fcr.request": true, "fcr.view": true, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": false, "filters.bulk_upload": false, "filters.bypass": true, "filters.create": false, "filters.delete": false, "filters.edit": false, "filters.events": true, "filters.export": false, "filters.hierarchy_create": false, "filters.hierarchy_delete": false, "filters.hierarchy_edit": false, "filters.operate": true, "filters.replace": true, "filters.retire": false, "filters.review": false, "filters.rfid_manage": true, "filters.status_update": false, "lifecycle.export": false, "notifications.delete": false, "notifications.view": true, "pm.approve": false, "pm.create": false, "pm.delete": false, "pm.download_template": false, "pm.edit": false, "pm.edit_entry": false, "pm.execute": true, "pm.resubmit": false, "pm.review": false, "pm.upload": false, "pm.view": true, "replacement.view": true, "replacement_list.export": false, "replacement_schedule.approve": false, "replacement_schedule.review": false, "replacement_schedule.upload": false, "replacement_schedule.view": true, "retirement.view": false, "retirement_list.export": false, "roles.manage": false, "stage_approvals.decide": false, "stage_approvals.view": false, "users.create": false, "users.delete": false, "users.edit": false, "users.enable_disable": false, "users.reset_password": false, "users.unlock": false, "users.view": false, "version_history.view": false}'::jsonb
WHERE rc."role" = 'OPERATOR' AND jsonb_typeof(rc."permissions") = 'object' AND NOT rc."permissions" @> '{"admin_requests.approve": false, "admin_requests.reject": false, "ahu_state.approve": false, "ahu_state.request": true, "ahu_state.view": true, "assets.view": true, "audit.delete": false, "audit.export": false, "audit.view": false, "backup.export": false, "backup.restore": false, "block_change.approve": false, "block_change.request": false, "checklists.create": false, "checklists.delete": false, "checklists.edit": false, "cleaning_profiles.create": false, "cleaning_profiles.delete": false, "cleaning_profiles.edit": false, "cleaning_profiles.view": false, "cleaning_record.export": false, "config.edit": false, "config.field_ids": false, "config.view": false, "cycles.view": true, "dashboard.assign": false, "dashboard.create": false, "dashboard.manage": false, "dashboard.view": true, "debug.manage": false, "debug.view": false, "equipment_groups.create": false, "equipment_groups.delete": false, "equipment_groups.edit": false, "equipment_groups.view": false, "fcr.approve": false, "fcr.request": true, "fcr.view": true, "filter_profiles.assign": false, "filter_profiles.create": false, "filter_profiles.delete": false, "filter_profiles.edit": false, "filter_profiles.view": false, "filters.approve": false, "filters.bulk_upload": false, "filters.bypass": true, "filters.create": false, "filters.delete": false, "filters.edit": false, "filters.events": true, "filters.export": false, "filters.hierarchy_create": false, "filters.hierarchy_delete": false, "filters.hierarchy_edit": false, "filters.operate": true, "filters.replace": true, "filters.retire": false, "filters.review": false, "filters.rfid_manage": true, "filters.status_update": false, "lifecycle.export": false, "notifications.delete": false, "notifications.view": true, "pm.approve": false, "pm.create": false, "pm.delete": false, "pm.download_template": false, "pm.edit": false, "pm.edit_entry": false, "pm.execute": true, "pm.resubmit": false, "pm.review": false, "pm.upload": false, "pm.view": true, "replacement.view": true, "replacement_list.export": false, "replacement_schedule.approve": false, "replacement_schedule.review": false, "replacement_schedule.upload": false, "replacement_schedule.view": true, "retirement.view": false, "retirement_list.export": false, "roles.manage": false, "stage_approvals.decide": false, "stage_approvals.view": false, "users.create": false, "users.delete": false, "users.edit": false, "users.enable_disable": false, "users.reset_password": false, "users.unlock": false, "users.view": false, "version_history.view": false}'::jsonb;
UPDATE "role_configs" rc SET "sidebar_items" = '["dashboard", "notifications", "my-tasks", "filter-list", "pm-schedules", "filter-replacements", "rfid-track-record", "fcr", "ahu-state"]'::jsonb
WHERE rc."role" = 'OPERATOR' AND rc."sidebar_items" IS DISTINCT FROM '["dashboard", "notifications", "my-tasks", "filter-list", "pm-schedules", "filter-replacements", "rfid-track-record", "fcr", "ahu-state"]'::jsonb;

-- 3. action-reauth: the policy-driven e-signature rows the operator answered (SUPER_ADMIN kept where stored) --
--    Only roles that exist on this server are written (the policy save refuses an unknown role: a site that
--    deleted a role, or a dev / test database seeded with fewer roles, must not be left unable to save it).
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{CREATE_USER}',
  (CASE WHEN COALESCE("config_value"->'CREATE_USER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'CREATE_USER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'CREATE_USER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{ENABLE_USER}',
  (CASE WHEN COALESCE("config_value"->'ENABLE_USER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'ENABLE_USER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'ENABLE_USER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{DISABLE_USER}',
  (CASE WHEN COALESCE("config_value"->'DISABLE_USER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'DISABLE_USER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'DISABLE_USER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{UNLOCK_USER}',
  (CASE WHEN COALESCE("config_value"->'UNLOCK_USER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'UNLOCK_USER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'UNLOCK_USER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{LOCK_USER}',
  (CASE WHEN COALESCE("config_value"->'LOCK_USER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'LOCK_USER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'LOCK_USER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{RESET_PASSWORD}',
  (CASE WHEN COALESCE("config_value"->'RESET_PASSWORD', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'RESET_PASSWORD' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'RESET_PASSWORD', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{PROCESS_RESET_REQUEST}',
  (CASE WHEN COALESCE("config_value"->'PROCESS_RESET_REQUEST', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'PROCESS_RESET_REQUEST' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'PROCESS_RESET_REQUEST', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{APPROVE_ADMIN_REQUEST}',
  (CASE WHEN COALESCE("config_value"->'APPROVE_ADMIN_REQUEST', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'APPROVE_ADMIN_REQUEST' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'APPROVE_ADMIN_REQUEST', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_BACKUP}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_BACKUP', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_BACKUP' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_BACKUP', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{CREATE_FILTER}',
  (CASE WHEN COALESCE("config_value"->'CREATE_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'CREATE_FILTER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'CREATE_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{BULK_UPLOAD_FILTERS}',
  (CASE WHEN COALESCE("config_value"->'BULK_UPLOAD_FILTERS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'BULK_UPLOAD_FILTERS' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'BULK_UPLOAD_FILTERS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{RESUBMIT_FILTER}',
  (CASE WHEN COALESCE("config_value"->'RESUBMIT_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'RESUBMIT_FILTER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'RESUBMIT_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{CREATE_ASSET}',
  (CASE WHEN COALESCE("config_value"->'CREATE_ASSET', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'CREATE_ASSET' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'CREATE_ASSET', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EDIT_FILTER}',
  (CASE WHEN COALESCE("config_value"->'EDIT_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EDIT_FILTER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EDIT_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EDIT_HIERARCHY_NODE}',
  (CASE WHEN COALESCE("config_value"->'EDIT_HIERARCHY_NODE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EDIT_HIERARCHY_NODE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EDIT_HIERARCHY_NODE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{UPDATE_ASSET}',
  (CASE WHEN COALESCE("config_value"->'UPDATE_ASSET', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'UPDATE_ASSET' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'UPDATE_ASSET', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{REVIEW_FILTER}',
  (CASE WHEN COALESCE("config_value"->'REVIEW_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'REVIEW_FILTER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'REVIEW_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{APPROVE_FILTER}',
  (CASE WHEN COALESCE("config_value"->'APPROVE_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'APPROVE_FILTER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'APPROVE_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{REJECT_FILTER}',
  (CASE WHEN COALESCE("config_value"->'REJECT_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER", "QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'REJECT_FILTER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'REJECT_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER", "QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{START_PM_TASK}',
  (CASE WHEN COALESCE("config_value"->'START_PM_TASK', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'START_PM_TASK' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'START_PM_TASK', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{UPLOAD_PM_SCHEDULES}',
  (CASE WHEN COALESCE("config_value"->'UPLOAD_PM_SCHEDULES', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'UPLOAD_PM_SCHEDULES' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'UPLOAD_PM_SCHEDULES', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{CREATE_PM_SCHEDULE}',
  (CASE WHEN COALESCE("config_value"->'CREATE_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'CREATE_PM_SCHEDULE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'CREATE_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{UPDATE_PM_SCHEDULE}',
  (CASE WHEN COALESCE("config_value"->'UPDATE_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'UPDATE_PM_SCHEDULE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'UPDATE_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{RESUBMIT_PM_ENTRY}',
  (CASE WHEN COALESCE("config_value"->'RESUBMIT_PM_ENTRY', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'RESUBMIT_PM_ENTRY' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'RESUBMIT_PM_ENTRY', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{REVIEW_PM_SCHEDULE}',
  (CASE WHEN COALESCE("config_value"->'REVIEW_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'REVIEW_PM_SCHEDULE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'REVIEW_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{APPROVE_PM_SCHEDULE}',
  (CASE WHEN COALESCE("config_value"->'APPROVE_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'APPROVE_PM_SCHEDULE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'APPROVE_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{REJECT_PM_SCHEDULE}',
  (CASE WHEN COALESCE("config_value"->'REJECT_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER", "QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'REJECT_PM_SCHEDULE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'REJECT_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER", "QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{UPLOAD_REPLACEMENT_SCHEDULE}',
  (CASE WHEN COALESCE("config_value"->'UPLOAD_REPLACEMENT_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'UPLOAD_REPLACEMENT_SCHEDULE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'UPLOAD_REPLACEMENT_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{RESUBMIT_REPLACEMENT_ENTRY}',
  (CASE WHEN COALESCE("config_value"->'RESUBMIT_REPLACEMENT_ENTRY', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'RESUBMIT_REPLACEMENT_ENTRY' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'RESUBMIT_REPLACEMENT_ENTRY', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{REVIEW_REPLACEMENT_SCHEDULE}',
  (CASE WHEN COALESCE("config_value"->'REVIEW_REPLACEMENT_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'REVIEW_REPLACEMENT_SCHEDULE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'REVIEW_REPLACEMENT_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{APPROVE_REPLACEMENT_SCHEDULE}',
  (CASE WHEN COALESCE("config_value"->'APPROVE_REPLACEMENT_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'APPROVE_REPLACEMENT_SCHEDULE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'APPROVE_REPLACEMENT_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{REJECT_REPLACEMENT_SCHEDULE}',
  (CASE WHEN COALESCE("config_value"->'REJECT_REPLACEMENT_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER", "QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'REJECT_REPLACEMENT_SCHEDULE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'REJECT_REPLACEMENT_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["MANAGER", "QA"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{REPLACE_FILTER}',
  (CASE WHEN COALESCE("config_value"->'REPLACE_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'REPLACE_FILTER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'REPLACE_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{RETIRE_FILTER}',
  (CASE WHEN COALESCE("config_value"->'RETIRE_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'RETIRE_FILTER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'RETIRE_FILTER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{CREATE_EQUIPMENT_GROUP}',
  (CASE WHEN COALESCE("config_value"->'CREATE_EQUIPMENT_GROUP', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'CREATE_EQUIPMENT_GROUP' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'CREATE_EQUIPMENT_GROUP', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{UPDATE_EQUIPMENT_GROUP}',
  (CASE WHEN COALESCE("config_value"->'UPDATE_EQUIPMENT_GROUP', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'UPDATE_EQUIPMENT_GROUP' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'UPDATE_EQUIPMENT_GROUP', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{START_CLEANING_CYCLE}',
  (CASE WHEN COALESCE("config_value"->'START_CLEANING_CYCLE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'START_CLEANING_CYCLE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'START_CLEANING_CYCLE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{ADVANCE_FILTER_STAGE}',
  (CASE WHEN COALESCE("config_value"->'ADVANCE_FILTER_STAGE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'ADVANCE_FILTER_STAGE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'ADVANCE_FILTER_STAGE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{STAGE_WASH_IN}',
  (CASE WHEN COALESCE("config_value"->'STAGE_WASH_IN', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'STAGE_WASH_IN' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'STAGE_WASH_IN', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{STAGE_WASH_OUT}',
  (CASE WHEN COALESCE("config_value"->'STAGE_WASH_OUT', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'STAGE_WASH_OUT' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'STAGE_WASH_OUT', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{STAGE_DRY_IN}',
  (CASE WHEN COALESCE("config_value"->'STAGE_DRY_IN', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'STAGE_DRY_IN' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'STAGE_DRY_IN', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{STAGE_DRY_OUT}',
  (CASE WHEN COALESCE("config_value"->'STAGE_DRY_OUT', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'STAGE_DRY_OUT' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'STAGE_DRY_OUT', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{STAGE_STORAGE_IN}',
  (CASE WHEN COALESCE("config_value"->'STAGE_STORAGE_IN', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'STAGE_STORAGE_IN' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'STAGE_STORAGE_IN', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{STAGE_STORAGE_OUT}',
  (CASE WHEN COALESCE("config_value"->'STAGE_STORAGE_OUT', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'STAGE_STORAGE_OUT' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'STAGE_STORAGE_OUT', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{TERMINATE_CLEANING_CYCLE}',
  (CASE WHEN COALESCE("config_value"->'TERMINATE_CLEANING_CYCLE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'TERMINATE_CLEANING_CYCLE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'TERMINATE_CLEANING_CYCLE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{BYPASS_FILTER_STAGE}',
  (CASE WHEN COALESCE("config_value"->'BYPASS_FILTER_STAGE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'BYPASS_FILTER_STAGE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'BYPASS_FILTER_STAGE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{CREATE_ASSET_IDENTIFIER}',
  (CASE WHEN COALESCE("config_value"->'CREATE_ASSET_IDENTIFIER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'CREATE_ASSET_IDENTIFIER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'CREATE_ASSET_IDENTIFIER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{DELETE_ASSET_IDENTIFIER}',
  (CASE WHEN COALESCE("config_value"->'DELETE_ASSET_IDENTIFIER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'DELETE_ASSET_IDENTIFIER' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'DELETE_ASSET_IDENTIFIER', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{CREATE_CHECKLIST_PROFILE}',
  (CASE WHEN COALESCE("config_value"->'CREATE_CHECKLIST_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'CREATE_CHECKLIST_PROFILE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'CREATE_CHECKLIST_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{UPDATE_CHECKLIST_PROFILE}',
  (CASE WHEN COALESCE("config_value"->'UPDATE_CHECKLIST_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'UPDATE_CHECKLIST_PROFILE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'UPDATE_CHECKLIST_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{CREATE_CLEANING_PROFILE}',
  (CASE WHEN COALESCE("config_value"->'CREATE_CLEANING_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'CREATE_CLEANING_PROFILE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'CREATE_CLEANING_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{UPDATE_CLEANING_PROFILE}',
  (CASE WHEN COALESCE("config_value"->'UPDATE_CLEANING_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'UPDATE_CLEANING_PROFILE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'UPDATE_CLEANING_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{CREATE_FILTER_PROFILE}',
  (CASE WHEN COALESCE("config_value"->'CREATE_FILTER_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'CREATE_FILTER_PROFILE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'CREATE_FILTER_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{UPDATE_FILTER_PROFILE}',
  (CASE WHEN COALESCE("config_value"->'UPDATE_FILTER_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'UPDATE_FILTER_PROFILE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'UPDATE_FILTER_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{ASSIGN_FILTER_PROFILE}',
  (CASE WHEN COALESCE("config_value"->'ASSIGN_FILTER_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'ASSIGN_FILTER_PROFILE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'ASSIGN_FILTER_PROFILE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('[]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{REQUEST_AHU_STATE}',
  (CASE WHEN COALESCE("config_value"->'REQUEST_AHU_STATE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'REQUEST_AHU_STATE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'REQUEST_AHU_STATE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{APPROVE_AHU_STATE}',
  (CASE WHEN COALESCE("config_value"->'APPROVE_AHU_STATE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'APPROVE_AHU_STATE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'APPROVE_AHU_STATE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{REJECT_AHU_STATE}',
  (CASE WHEN COALESCE("config_value"->'REJECT_AHU_STATE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'REJECT_AHU_STATE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'REJECT_AHU_STATE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{REQUEST_FCR}',
  (CASE WHEN COALESCE("config_value"->'REQUEST_FCR', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'REQUEST_FCR' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'REQUEST_FCR', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{APPROVE_FCR}',
  (CASE WHEN COALESCE("config_value"->'APPROVE_FCR', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'APPROVE_FCR' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'APPROVE_FCR', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{REJECT_FCR}',
  (CASE WHEN COALESCE("config_value"->'REJECT_FCR', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'REJECT_FCR' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'REJECT_FCR', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_AUDIT_TRAIL}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_AUDIT_TRAIL', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN", "SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_AUDIT_TRAIL' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_AUDIT_TRAIL', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["ADMIN", "SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_CLEANING_RECORD}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_CLEANING_RECORD', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_CLEANING_RECORD' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_CLEANING_RECORD', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_CLEANING_CYCLE_DETAIL}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_CLEANING_CYCLE_DETAIL', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_CLEANING_CYCLE_DETAIL' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_CLEANING_CYCLE_DETAIL', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_CLEANING_LIFECYCLE}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_CLEANING_LIFECYCLE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_CLEANING_LIFECYCLE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_CLEANING_LIFECYCLE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_QUALITY_NOTIFICATIONS}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_QUALITY_NOTIFICATIONS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_QUALITY_NOTIFICATIONS' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_QUALITY_NOTIFICATIONS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_DEVIATIONS}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_DEVIATIONS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_DEVIATIONS' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_DEVIATIONS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_RFID_TRACK_RECORD}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_RFID_TRACK_RECORD', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_RFID_TRACK_RECORD' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_RFID_TRACK_RECORD', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_FILTERS}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_FILTERS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_FILTERS' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_FILTERS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_PM_SCHEDULE}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_PM_SCHEDULE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_PM_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_REPLACEMENT_SCHEDULE}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_REPLACEMENT_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_REPLACEMENT_SCHEDULE' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_REPLACEMENT_SCHEDULE', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_REPLACEMENT_LIST}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_REPLACEMENT_LIST', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_REPLACEMENT_LIST' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_REPLACEMENT_LIST', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_RETIREMENT_LIST}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_RETIREMENT_LIST', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_RETIREMENT_LIST' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_RETIREMENT_LIST', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_AHU_STATE_REQUESTS}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_AHU_STATE_REQUESTS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_AHU_STATE_REQUESTS' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_AHU_STATE_REQUESTS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{EXPORT_FCR_REQUESTS}',
  (CASE WHEN COALESCE("config_value"->'EXPORT_FCR_REQUESTS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'EXPORT_FCR_REQUESTS' IS DISTINCT FROM
  (CASE WHEN COALESCE("config_value"->'EXPORT_FCR_REQUESTS', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SHIFTOFFICER", "OPERATOR"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);

-- 4. Admin dashboard: Total Users only (no audit-trail / notifications counts, no Filter Cleaning Analytics) --
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{roles,ADMIN}', '["total_users"]'::jsonb, true)
WHERE "config_key" = 'dashboard-cards' AND jsonb_typeof("config_value"->'roles') = 'object'
  AND "config_value"->'roles'->'ADMIN' IS DISTINCT FROM '["total_users"]'::jsonb;

-- 5. Export formats: PDF only on every export surface for the six roles (Excel is a Super Admin's only) ------
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{ADMIN}', COALESCE("config_value"->'ADMIN', '{}'::jsonb) || '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb, true)
WHERE "config_key" = 'export-options' AND jsonb_typeof("config_value") = 'object'
  AND NOT COALESCE("config_value"->'ADMIN', '{}'::jsonb) @> '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb;
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{SUPERVISOR}', COALESCE("config_value"->'SUPERVISOR', '{}'::jsonb) || '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb, true)
WHERE "config_key" = 'export-options' AND jsonb_typeof("config_value") = 'object'
  AND NOT COALESCE("config_value"->'SUPERVISOR', '{}'::jsonb) @> '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb;
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{MANAGER}', COALESCE("config_value"->'MANAGER', '{}'::jsonb) || '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb, true)
WHERE "config_key" = 'export-options' AND jsonb_typeof("config_value") = 'object'
  AND NOT COALESCE("config_value"->'MANAGER', '{}'::jsonb) @> '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb;
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{QA}', COALESCE("config_value"->'QA', '{}'::jsonb) || '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb, true)
WHERE "config_key" = 'export-options' AND jsonb_typeof("config_value") = 'object'
  AND NOT COALESCE("config_value"->'QA', '{}'::jsonb) @> '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb;
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{SHIFTOFFICER}', COALESCE("config_value"->'SHIFTOFFICER', '{}'::jsonb) || '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb, true)
WHERE "config_key" = 'export-options' AND jsonb_typeof("config_value") = 'object'
  AND NOT COALESCE("config_value"->'SHIFTOFFICER', '{}'::jsonb) @> '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb;
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{OPERATOR}', COALESCE("config_value"->'OPERATOR', '{}'::jsonb) || '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb, true)
WHERE "config_key" = 'export-options' AND jsonb_typeof("config_value") = 'object'
  AND NOT COALESCE("config_value"->'OPERATOR', '{}'::jsonb) @> '{"ahu-state": "PDF", "audit": "PDF", "cleaning-detail": "PDF", "cleaning-record": "PDF", "deviations": "PDF", "fcr": "PDF", "filters": "PDF", "lifecycle": "PDF", "pm": "PDF", "qnn": "PDF", "replacement": "PDF", "replacement-list": "PDF", "retirement-list": "PDF", "rfid-track-record": "PDF"}'::jsonb;

-- 6. Quality Notifications: seen by Supervisor, Manager, QA and Shift Officer (ADMIN removed) ------------------
UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{visibleRoles}', COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
WHERE "config_key" = 'qnn-notifications' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'visibleRoles' IS DISTINCT FROM COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "MANAGER", "QA", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
