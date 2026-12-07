"""Target role setup from the operator's answers of 2026-12-07 (answers.md). ONE source for the migration SQL,
the install-baseline edit and the test expectations. Roles: ADMIN, SUPERVISOR, MANAGER, QA, SHIFTOFFICER, OPERATOR.
SUPER_ADMIN is never touched."""

AD, SU, MA, QA, SO, OP = 'ADMIN', 'SUPERVISOR', 'MANAGER', 'QA', 'SHIFTOFFICER', 'OPERATOR'
ROLES = [AD, SU, MA, QA, SO, OP]

# Configurable toggles ON per role; every other configurable toggle is OFF.
ON = {
    AD: ['dashboard.view', 'notifications.view', 'audit.view', 'audit.export',
         'users.view', 'users.create', 'users.edit', 'users.enable_disable', 'users.unlock', 'users.reset_password',
         'admin_requests.approve', 'admin_requests.reject', 'config.view', 'config.edit',
         'backup.export', 'backup.restore'],
    SU: ['dashboard.view', 'notifications.view', 'audit.view', 'audit.export',
         'assets.view', 'filters.create', 'filters.bulk_upload', 'filters.hierarchy_create', 'filters.edit', 'filters.hierarchy_edit',
         'filters.export', 'filters.retire', 'filters.replace', 'filters.status_update', 'filters.rfid_manage',
         'filters.operate', 'filters.bypass', 'filters.events',
         'retirement.view', 'retirement_list.export', 'replacement.view', 'replacement_list.export',
         'replacement_schedule.view', 'replacement_schedule.upload',
         'cycles.view', 'cleaning_record.export', 'lifecycle.export',
         'equipment_groups.view', 'equipment_groups.create', 'equipment_groups.edit',
         'pm.view', 'pm.create', 'pm.upload', 'pm.download_template', 'pm.resubmit', 'pm.execute',
         'pm.edit_entry'],  # 20261207130000 (edit approved records, #58)
    MA: ['dashboard.view', 'notifications.view', 'audit.view', 'audit.export',
         'assets.view', 'filters.review', 'filters.retire', 'filters.status_update', 'filters.export',
         'retirement.view', 'retirement_list.export', 'replacement.view', 'replacement_list.export',
         'replacement_schedule.view', 'replacement_schedule.review',
         'cycles.view', 'cleaning_record.export', 'lifecycle.export',
         'equipment_groups.view', 'equipment_groups.create', 'equipment_groups.edit',
         'pm.view', 'pm.review'],
    QA: ['dashboard.view', 'notifications.view', 'audit.view', 'audit.export',
         'assets.view', 'filters.approve', 'filters.export', 'filters.events',
         'replacement.view', 'replacement_schedule.view', 'replacement_schedule.approve',
         'cycles.view', 'cleaning_record.export', 'lifecycle.export',
         'pm.view', 'pm.approve'],
    SO: ['dashboard.view', 'notifications.view', 'audit.view', 'audit.export',
         'assets.view', 'filters.create', 'filters.bulk_upload', 'filters.hierarchy_create', 'filters.edit', 'filters.hierarchy_edit',
         'filters.export', 'filters.retire', 'filters.replace', 'filters.rfid_manage', 'filters.operate', 'filters.bypass',
         'retirement.view', 'retirement_list.export', 'replacement.view', 'replacement_list.export',
         'replacement_schedule.view', 'replacement_schedule.upload',
         'cycles.view', 'cleaning_record.export', 'lifecycle.export',
         'equipment_groups.view', 'equipment_groups.create', 'equipment_groups.edit',
         'pm.view', 'pm.create', 'pm.edit', 'pm.upload', 'pm.download_template', 'pm.resubmit', 'pm.execute',
         'pm.edit_entry',  # 20261207130000 (edit approved records, #58)
         'stage_approvals.view', 'stage_approvals.decide',
         'ahu_state.view', 'ahu_state.approve', 'fcr.view', 'fcr.approve'],
    OP: ['dashboard.view', 'notifications.view',
         'assets.view', 'filters.replace', 'filters.rfid_manage', 'filters.operate', 'filters.bypass', 'filters.events',
         'replacement.view', 'replacement_schedule.view',
         'cycles.view',  # kept for the tablet Filter Cleaning Record tile (answer 23b); no web menu item
         'pm.view', 'pm.execute',
         'ahu_state.view', 'ahu_state.request', 'fcr.view', 'fcr.request'],
}

SIDEBAR = {
    AD: ['dashboard', 'users', 'admin-requests', 'configuration', 'notifications', 'audit'],
    SU: ['dashboard', 'notifications', 'my-tasks', 'filter-list', 'pm-schedules', 'filter-replacements', 'filter-retirements',
         'equipment-groups', 'cleaning-cycles', 'filter-lifecycle-report', 'quality-notifications', 'rfid-track-record',
         'deviations', 'audit'],
    MA: ['dashboard', 'filter-list', 'pm-schedules', 'filter-replacements', 'filter-retirements', 'equipment-groups',
         'cleaning-cycles', 'filter-lifecycle-report', 'quality-notifications', 'rfid-track-record', 'deviations',
         'notifications', 'audit'],
    QA: ['dashboard', 'notifications', 'audit', 'filter-list', 'pm-schedules', 'filter-replacements', 'cleaning-cycles',
         'filter-lifecycle-report', 'quality-notifications', 'rfid-track-record', 'deviations'],
    SO: ['dashboard', 'notifications', 'my-tasks', 'filter-list', 'pm-schedules', 'filter-replacements', 'filter-retirements',
         'equipment-groups', 'cleaning-cycles', 'filter-lifecycle-report', 'quality-notifications', 'rfid-track-record',
         'deviations', 'stage-approvals', 'fcr', 'ahu-state', 'audit'],
    OP: ['dashboard', 'notifications', 'my-tasks', 'filter-list', 'pm-schedules', 'filter-replacements', 'rfid-track-record',
         'fcr', 'ahu-state'],
}

DASHBOARD_CARDS_ADMIN = ['total_users']   # answer 37b

# Policy-driven re-auth rows SET to exactly these roles (SUPER_ADMIN kept where it is stored). [] = no password.
# Actions not listed here are left as they are (always-on actions are enforced whatever is stored).
REAUTH = {
    # User management (answer 3: yes, Admin)
    'CREATE_USER': [AD], 'ENABLE_USER': [AD], 'DISABLE_USER': [AD], 'UNLOCK_USER': [AD], 'LOCK_USER': [AD],
    'RESET_PASSWORD': [AD], 'PROCESS_RESET_REQUEST': [AD], 'APPROVE_ADMIN_REQUEST': [AD],
    # Backup download (answer 5: yes, Admin)
    'EXPORT_BACKUP': [AD],
    # Filters Upload (answer 8: no)
    'CREATE_FILTER': [], 'BULK_UPLOAD_FILTERS': [], 'RESUBMIT_FILTER': [], 'CREATE_ASSET': [],
    # Edit filters / Block / Area / AHU (answer 40b: yes)
    'EDIT_FILTER': [SU, SO], 'EDIT_HIERARCHY_NODE': [SU, SO], 'UPDATE_ASSET': [SU, SO],
    # Review / approve new filters (answers 9, 10: yes)
    'REVIEW_FILTER': [MA], 'APPROVE_FILTER': [QA], 'REJECT_FILTER': [MA, QA],
    # PM (answers 6b no, 12 no, 13b yes, 14 yes)
    'START_PM_TASK': [], 'UPLOAD_PM_SCHEDULES': [], 'CREATE_PM_SCHEDULE': [], 'UPDATE_PM_SCHEDULE': [],
    # Editing APPROVED records (answer 47, set by 20261207130000, #58): the upload roles sign the edit.
    'EDIT_PM_SCHEDULE': [SU, SO], 'EDIT_REPLACEMENT_ENTRY': [SU, SO],
    'RESUBMIT_PM_ENTRY': [],
    'REVIEW_PM_SCHEDULE': [MA], 'APPROVE_PM_SCHEDULE': [QA], 'REJECT_PM_SCHEDULE': [MA, QA],
    # Replacement schedule (answers 16, 17, 18: yes)
    'UPLOAD_REPLACEMENT_SCHEDULE': [SU, SO], 'RESUBMIT_REPLACEMENT_ENTRY': [SU, SO],
    'REVIEW_REPLACEMENT_SCHEDULE': [MA], 'APPROVE_REPLACEMENT_SCHEDULE': [QA], 'REJECT_REPLACEMENT_SCHEDULE': [MA, QA],
    # Replace / retire (answers 19, 21: yes)
    'REPLACE_FILTER': [SU, SO, OP], 'RETIRE_FILTER': [SU, MA, SO],
    # Equipment groups (answer 22b: yes)
    'CREATE_EQUIPMENT_GROUP': [SU, MA, SO], 'UPDATE_EQUIPMENT_GROUP': [SU, MA, SO],
    # Cleaning (answer 32: no) and terminate / bypass (answer 41: yes)
    'START_CLEANING_CYCLE': [], 'ADVANCE_FILTER_STAGE': [],
    'STAGE_WASH_IN': [], 'STAGE_WASH_OUT': [], 'STAGE_DRY_IN': [], 'STAGE_DRY_OUT': [], 'STAGE_STORAGE_IN': [], 'STAGE_STORAGE_OUT': [],
    'TERMINATE_CLEANING_CYCLE': [SU, SO, OP], 'BYPASS_FILTER_STAGE': [SU, SO, OP],
    # RFID tags (answer 34: no)
    'CREATE_ASSET_IDENTIFIER': [], 'DELETE_ASSET_IDENTIFIER': [],
    # Checklists / profiles removed from the Supervisor (answer 42): nobody of these roles signs them
    'CREATE_CHECKLIST_PROFILE': [], 'UPDATE_CHECKLIST_PROFILE': [], 'CREATE_CLEANING_PROFILE': [], 'UPDATE_CLEANING_PROFILE': [],
    'CREATE_FILTER_PROFILE': [], 'UPDATE_FILTER_PROFILE': [], 'ASSIGN_FILTER_PROFILE': [],
    # AHU / FCR (answer 30: keep)
    'REQUEST_AHU_STATE': [OP], 'APPROVE_AHU_STATE': [SO], 'REJECT_AHU_STATE': [SO],
    'REQUEST_FCR': [OP], 'APPROVE_FCR': [SO], 'REJECT_FCR': [SO],
    # Exports (answers 28, 29: yes, every role that can export)
    'EXPORT_AUDIT_TRAIL': [AD, SU, MA, QA, SO],
    'EXPORT_CLEANING_RECORD': [SU, MA, QA, SO], 'EXPORT_CLEANING_CYCLE_DETAIL': [SU, MA, QA, SO],
    'EXPORT_CLEANING_LIFECYCLE': [SU, MA, QA, SO], 'EXPORT_QUALITY_NOTIFICATIONS': [SU, MA, QA, SO],
    'EXPORT_DEVIATIONS': [SU, MA, QA, SO], 'EXPORT_RFID_TRACK_RECORD': [SU, MA, QA, SO, OP],
    'EXPORT_FILTERS': [SU, MA, QA, SO], 'EXPORT_PM_SCHEDULE': [SU, MA, QA, SO, OP],
    'EXPORT_REPLACEMENT_SCHEDULE': [SU, MA, QA, SO, OP], 'EXPORT_REPLACEMENT_LIST': [SU, MA, SO],
    'EXPORT_RETIREMENT_LIST': [SU, MA, SO], 'EXPORT_AHU_STATE_REQUESTS': [SO, OP], 'EXPORT_FCR_REQUESTS': [SO, OP],
}

# Permissions no toggle grants, removed explicitly (a Roles & Access save cannot revoke them). Answer 42: the
# Supervisor loses checklists / cleaning profiles / filter profiles, so the two leftover cleaning-profile grants go too.
EXTRA_REMOVE = {SU: ['FCP_CREATE', 'FCP_UPDATE']}

# qnn-notifications.visibleRoles = who sees the Quality Notifications page / notices (answer 25; ADMIN was listed).
QNN_VISIBLE = [SU, MA, QA, SO]
