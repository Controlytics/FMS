# Editing approved records — plan (operator request 2026-12-07)

**Status:** BUILT 2026-12-07 (DECISIONS #58, migration `20261207130000_edit_approved_records`), API + web tested; not
committed yet. One change from the plan below: the replacement-row edit uses the UPLOAD permission
(`REPLACEMENT_SCHEDULE_UPLOAD`, the same gate as Resubmit), not a new `replacement_schedule.edit_entry` privilege, because
the operator's answer was "the upload roles". Browser check on a throwaway copy done (26/27; the one miss was a wrong
expectation: a pending filter never offers Edit). Review finding, decided 2026-12-07 ("Keep counting it"): a filter
waiting for re-approval still counts for its AHU's PM visits / replacement rows / FCR / AHU check, and keeps its first
time in service (migration `20261207140000_filter_in_service_since`). Still to do: SOP + OQ text, APK rebuild.

## What the operator asked
> "approved records should not be editable, this should give as configuration like options: Not editable, editable,
> none. If editable they can edit that one and submit, then it should send request again like 'Approved record details
> changed by <user id>', and manager review or reject and next QA approve or reject. Whenever a user edits an approved
> record, first show 'this is already approved' and confirm; once the user continues he can edit and enter a reason for
> change. None: without any popup or request it is directly updated."

Answers given (2026-12-07): covers **PM schedule visits, replacement schedule rows and filters**; **one setting for all**;
while the change waits, the record **goes back to pending** (not in force); install default **Editable (re-approval)**;
editors are the **upload roles** (Supervisor, Shift Officer); the edit is **signed with the password**.

## The setting (one, for all three record types)
`approved-record-edit` → `mode`:

| Mode | Edit button on an approved record | What a save does |
|---|---|---|
| `NOT_EDITABLE` | hidden; the API refuses (409 `APPROVED_RECORD_NOT_EDITABLE`) | — |
| `REAPPROVE` (default) | shown | popup "This record is already approved…" → Continue → edit form + **Reason for change** (≥ 5) → password → the record takes the new values and goes back to **Pending review** ("Approved record details changed by 100501"); Manager reviews (or rejects), then QA approves (or rejects) — the normal workflow |
| `DIRECT` | shown | no popup, no request: the approved record is updated at once (still signed with the password and audited, before / after values) |

Edited on Configuration → Role Assignments (Super Admin), next to the filter / PM / replacement workflows.

## Per record type
| | Filter | PM visit | Replacement row |
|---|---|---|---|
| Who may edit | role with Edit Filters (`filters.edit`) | upload roles of `pm-schedule-approval` + `pm.edit_entry` | upload roles of `replacement-schedule-approval` + new `replacement_schedule.edit_entry` |
| Password row | `EDIT_FILTER` | `EDIT_PM_SCHEDULE` | new `EDIT_REPLACEMENT_ENTRY` |
| While pending (`REAPPROVE`) | not in force: cannot be cleaned, tagged, retired or replaced | not in force: leaves My Tasks, the missed-PM check and the overdue sweep | not in force: leaves the tablet Replacement Tasks, the replacement credit and the cleaning block |
| Refused (before the password) | a cleaning cycle in progress; AHU ON (existing gate) | visit already completed / written off | any replacement already done for the row |

Reject → the record is **Rejected** with the new values; the editor corrects and **Resubmits** (existing flow). Segregation of
duties as today: the editor never reviews or approves their own change. Every step is audited (who, when, reason,
before / after) and the reviewers are notified.

## Existing behaviour that changes
- **PM visits** today: an approved visit's date change goes to QA only and the old date stays in force
  (`pendingPlannedDate`, `PM_ENTRY_IN_FORCE`). Under `REAPPROVE` it follows the new flow above. Changes already waiting
  in a database finish the old way.
- **Filters** today: an approved filter is edited directly (= `DIRECT`). Under the default `REAPPROVE` an edit takes the
  filter out of service until approved again.
- **Replacement rows**: no edit of an approved row exists today; it is new.

## Work (when approved)
1. Config def + registry + baseline + Role Assignments card (12-touchpoint config rule), migration for the new privilege
   / re-auth rows (`pm.edit_entry` + `EDIT_PM_SCHEDULE` for Supervisor and Shift Officer, deferred from 20261207120000).
2. API: one shared guard (mode, editor role, refusals) + per type: filters (`filterService` update path), PM (`/entries/:id/edit`),
   replacement rows (new route); status reset, markers, audit actions + templates, notifications.
3. Web: confirm popup, reason field, Edit on approved rows (PM detail, replacement schedule), filter edit dialog; labels
   "Approved record details changed by …"; tablet unaffected except what follows from "not in force".
4. Tests: API e2e per type × mode, SoD, refusals, in-force effects (My Tasks, missed-PM, replacement credit, cleaning gate),
   web page tests; full suites; browser check.
5. Docs: DECISIONS, CHANGELOG, CLAUDE.md; SOP + OQ (with the role-matrix changes of 2026-12-07).

## Operator answers to the plan (2026-12-07)
- Filters edited under `REAPPROVE` go out of service until approved again: **yes**.
- Block edits of records with work already done (filter mid-cleaning / AHU ON; PM visit done or written off; replacement
  row with any filter replaced): **yes**, message "This record cannot be edited: work has already been done on it".
- Workflow switched off for a record type: the edited record follows the same steps as a NEW record of that type.
- **Build it** after the running API suite finishes; then SOP + OQ for the 2026-12-07 role matrix and this feature.
