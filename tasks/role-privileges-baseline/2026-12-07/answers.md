# 2026-12-07 role / re-auth answers (operator), in order
Scope: everywhere (migration + baseline + dev/test DB); ask about non-table privileges too; password = every role that has the feature; then update SOP + OQ.
1. Basic (login, logout, notifications, own password change): all 6 roles.
2. Audit Trail view (rows "Audit Trail" + "Audit Trail View" = same page): Admin, Supervisor, Manager, QA, Shift Officer (all but Operator).
3. User management: Admin only. Password: yes.
4. Password policies + config pages: Admin only (password always).
5. Backup management: Admin only. Password on download: yes (restore always).
6. My Tasks: Supervisor, Shift Officer, Operator.
6b. My Tasks password (start PM task): no (overdue confirm always).
7. Filters View: Supervisor, Manager, QA, Shift Officer, Operator.
8. Filters Upload (create, bulk upload, create Block/Area/AHU, resubmit): Supervisor, Shift Officer. Password: NO (removes Supervisor's CREATE_FILTER / BULK_UPLOAD_FILTERS / CREATE_ASSET rows).
9. Filters Review: Manager. Password: YES (REVIEW_FILTER + REJECT_FILTER for Manager).
10. Filter Approve: QA. Password: YES (APPROVE_FILTER + REJECT_FILTER for QA).
11. PM View: Supervisor, Manager, QA, Shift Officer, Operator.
12. PM Upload (upload, New Schedule, edit approved visit date, resubmit, template): Supervisor, Shift Officer (both get edit). Password: NO.
13. PM Review: Manager.
13b. PM Review password: YES (REVIEW_PM_SCHEDULE + REJECT_PM_SCHEDULE for Manager).
14. PM Approve: QA. Password: YES (APPROVE_PM_SCHEDULE + REJECT_PM_SCHEDULE for QA; Admin/Supervisor rows removed).
15. Replacement List View (history + schedule tabs): Supervisor, Manager, QA, Shift Officer, Operator.
16. Replacement Upload (upload, resubmit, template): Supervisor, Shift Officer. Password: YES (UPLOAD_REPLACEMENT_SCHEDULE, RESUBMIT_REPLACEMENT_ENTRY).
17. Replacement Review: Manager. Password: YES (REVIEW_REPLACEMENT_SCHEDULE + REJECT_REPLACEMENT_SCHEDULE for Manager).
18. Replacement Approve: QA. Password: YES (APPROVE_REPLACEMENT_SCHEDULE + REJECT_REPLACEMENT_SCHEDULE for QA).
19. Filter Replacement Activity (web + tablet + replacement tasks): Supervisor, Shift Officer, Operator. Password: YES (REPLACE_FILTER for all three).
20. Retirement List View: Supervisor, Manager, Shift Officer (Operator's hidden retirement.view REMOVED).
21. Filter Retirement Activity: Supervisor, Manager, Shift Officer. Password: YES (RETIRE_FILTER for all three).
22. Equipment Groups (add/modify + view): Supervisor, Manager, Shift Officer (QA's hidden equipment_groups.view REMOVED).
22b. Equipment Groups password: YES (CREATE/UPDATE_EQUIPMENT_GROUP for Su, Ma, SO).
23. Filter Cleaning Record (web report): Supervisor, Manager, QA, Shift Officer (Operator hidden privileges removed -> CONFLICT: Operator tablet "Filter Cleaning Record" tile needs CYCLE_READ = cycles.view; asked).
24. Filter Life Cycle report: Supervisor, Manager, QA, Shift Officer (Operator lifecycle.export removed).
25. QNN report: Supervisor, Manager, QA, Shift Officer.
23b. Operator keeps cycles.view (tablet Filter Cleaning Record tile, TS-09 §15); Operator's cleaning_record.export + lifecycle.export removed.
26. RFID Track Record: Supervisor, Manager, QA, Shift Officer, Operator (QA ADDED: menu item).
27. Deviations: Supervisor, Manager, QA, Shift Officer.
28. Report + list exports (cleaning record, cycle detail, lifecycle, QNN, RFID, deviations, filters, PM, replacement list/schedule, retirement list): password YES for every role that can export.
29. Audit Trail export: Admin, Supervisor, Manager, QA, Shift Officer (all but Operator). Password: YES (EXPORT_AUDIT_TRAIL).
29b. EXCEL export for every report / list: Super Admin ONLY; every other role PDF only (export-options setting).
30. AHU/FCR: keep (Operator requests; Shift Officer switches / receives / rejects; web + tablet). Password: YES (keep).
31. Tablet login: Supervisor, Shift Officer, Operator.
32. Cleaning operations (tablet scans, reason, readings, checklists, offline): Supervisor, Shift Officer, Operator. Password: NO (START_CLEANING_CYCLE, ADVANCE_FILTER_STAGE, STAGE_* empty).
33. RFID assign/unassign: Supervisor, Shift Officer, Operator.
34. RFID assign/unassign password: NO (CREATE/DELETE_ASSET_IDENTIFIER emptied).
35. Tablet My Tasks + Filter Status: Supervisor, Shift Officer, Operator.
36. Tablet Replacement Tasks: Supervisor, Shift Officer, Operator (follows Replace, password yes).
37. Dashboard: all roles keep it; ADMIN: no "Filter Cleaning Analytics", and remove the audit trail count + notifications count cards (clarify: admin only?).
37b. Dashboard cards: ADMIN only -> total_users only (no audit_trail, notifications, filter_analytics). Others unchanged.
38. Stage Approvals: Shift Officer only (password always).
39. Update Filter Status (manual): Supervisor AND Manager (password always).
40. Edit Filters + Edit Block/Area/AHU: Supervisor and Shift Officer.
40b. Edit filters / hierarchy password: YES (EDIT_FILTER, EDIT_HIERARCHY_NODE, UPDATE_ASSET for Su, SO).
41. Terminate cleaning cycle (filters.bypass, also API bypass): Supervisor, Shift Officer, Operator. Password: YES (TERMINATE_CLEANING_CYCLE + BYPASS_FILTER_STAGE for the three).
42. Checklists / cleaning profiles / filter profiles: REMOVED from Supervisor (toggles + their re-auth rows).
43. Export Filter list: Supervisor, Manager, QA, Shift Officer.
44. Export Retirement List: Supervisor, Manager, Shift Officer.
45. Export Replacement List (history): Supervisor, Manager, Shift Officer (not QA, Admin, Operator).
46. Deletes (filters, hierarchy, PM visits, equipment groups, notifications): nobody (Super Admin only).
Not asked, kept: filters.events (technical read), block change (setting NONE), dashboards create/manage, version history.
47. CORRECTION (my error: "edit approved visit date" is pm.edit_entry, held by NOBODY; SO's pm.edit = update schedule version / AHU filter-set config).
    Operator: NEW FEATURE - one setting "edit approved records" for PM visits + replacement schedule rows + filters:
      NOT_EDITABLE | EDITABLE (confirm popup "already approved", reason, password; record goes BACK TO PENDING,
      "Approved record details changed by <user id>", Manager review/reject, then QA approve/reject) | DIRECT ("none": updated directly, no popup, no request).
    One setting for all; while pending the record is NOT in force; default EDITABLE; editors = uploader roles (Supervisor, Shift Officer).
    Password on the edit: YES (EDIT_PM_SCHEDULE etc. for Su, SO).
    -> pm.edit_entry ON for Su + SO; pm.edit stays as today (SO only, not asked).
48. Feature plan approved (tasks/EDIT-APPROVED-RECORDS-PLAN.md): filters out of service while pending = yes; block edits when work done = yes; workflow off = follow new-record steps; build it.
49. 2026-12-16 (WAPT-02, DECISIONS #84): "give that only for super admin, and also add that option in sidebar option for
    only superadmin now, if in future if i want then i can able to give to other role users also".
    -> AHU Filter Set (which filter set of each AHU counts toward PM completion) is NO LONGER part of pm.edit (it took
       PM_UPDATE, so the Shift Officer could switch an AHU's PM duty off with no password). Its own toggles
       ahu_filter_set.view / ahu_filter_set.edit (AHU_FILTER_SET_VIEW / AHU_FILTER_SET_UPDATE) and its own menu item
       "AHU Filter Set": held by NO role (Super Admin only). Password: ALWAYS, everyone incl. Super Admin
       (UPDATE_AHU_FILTER_SET, always-on). No migration: nothing to take away from a role, the code change does it.
       A role is given it later on Roles & Access (Permissions: both toggles; Sidebar: the menu item).
