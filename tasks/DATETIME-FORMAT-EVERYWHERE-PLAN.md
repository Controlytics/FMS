# Date / time format everywhere: web, tablet, messages, reports

Operator request, 2026-12-01: "in application configuration there is date and time format right, what ever
format was there or changed then that format should come in all pages, where date and time was not taking as
per date & time configuration" … "check in the tab application also".

**Status:** DONE 2026-12-01 (see CHANGELOG "2026-12-01 (later)").
(operator chose "commit remarks first"). Date boxes: build a new box in the configured format (operator chose).

## What exists

- **Web hook:** `apps/web/src/hooks/use-datetime-format.ts`, which provides `formatDate`, `formatTime`,
  `formatDateTime`, `formatIfDate` and `formatDayMonth`. It reads the config from
  `/api/config/datetime/current`: dateFormat, timeFormat and timezone.
- **Server:** `apps/api/src/lib/format-datetime.ts`, which provides `formatDateWith(cfg, v)` and
  `formatDateTimeWith(cfg, v)`. It reads `getDatetimeConfig()` once.
- **Earlier sweeps:**
  - 2026-07-02;
  - 2026-09-24, commit `d5ab3b5`. Memory `reference_datetime_formatting.md` lists what was left raw on
    purpose: filenames, wire params, chart month labels, spreadsheet cells echoed back.
- **Input helpers:** `apps/web/src/lib/datetime-input.ts`, which maps stored instants to and from the server
  zone.

## Findings (grep, 2026-12-01)

1. **43 native date inputs** (`type="date" | "datetime-local" | "time"`). They display in the
   DEVICE / BROWSER format; the config cannot reach them:
   - `config/filter-data-management.tsx` (26)
   - `components/super-admin-cycle-edit.tsx` (5)
   - `pm-schedules/index.tsx` (2)
   - `audit/components/audit-filters.tsx` (2)
   - `components/ui/date-range-filter.tsx` (2), which is used by about 10 list pages and the tablet task range
   - one each in `mobile-wrapper.tsx`, `replacement-schedule.tsx`, `CreateHierarchyDialog.tsx`,
     `FilterFieldOptionsSection.tsx`, `debug/index.tsx`, `cleaning-cycles/history.tsx` and
     `super-admin-record-edit.tsx`
2. **Server text with raw ISO dates**, for example `pm-separation.ts:97-118` (PM_VISIT_OVERLAP message).
   Also audit `pm-deviations` values, QNN, notification email / SMS and error messages: inventory these fully.
3. **Web display:** mostly clean. Re-check the screens added since 2026-09-24 and today's new columns
   (Retired By, execution remarks, resubmit dialogs, department, etc.).

## Plan

- **A.** One `DateInput` / `DateTimeInput` / `TimeInput` component (`components/ui/`):
  - shows and accepts the configured dateFormat order and separator, and 12 / 24-hour as configured;
  - offers a calendar popover;
  - is usable by touch at 44 px on the tablet;
  - keeps the SAME value contract as the native input (`yyyy-mm-dd` / local `yyyy-mm-ddThh:mm`), so callers
    and `datetime-input.ts` stay unchanged;
  - keeps min / max clamping, `disabled` and the date-range rule (`checkRangeEdge`).

  Replace all 43 sites, starting with `DateRangeFilter` because it covers most pages.
- **B.** Server-generated user text (errors, QNN, notifications, email / SMS, deviation texts) uses
  `formatDateWith(getDatetimeConfig())`. Wire values and audit JSON values stay ISO (they are data).
- **C.** Sweep every web and tablet screen and every PDF / Excel export (client and server) for dates that
  bypass the hook.
- **D.** Tests: component tests for each format, 12/24 h and the timezone, plus page tests updated for the
  new box. Then a browser check, web plus tablet viewport, with two different configured formats.

## Execution (started 2026-12-01, after commit `e0adbab`)

The remarks job's workers and contract are reused (`tasks/REMARKS-MANDATORY-PLAN.md`, "Execution contract":
hands-off files, no commits, one test DB each, validate-before-sign).

| Worker | Owns |
|---|---|
| AUDIT | NEW `components/ui/date-input.tsx` (DateInput / DateTimeInput / TimeInput) + tests, then `date-range-filter.tsx`, `audit/components/audit-filters.tsx`, `config/filter-data-management.tsx`, `components/super-admin-cycle-edit.tsx`, `components/super-admin-record-edit.tsx`, `debug/index.tsx`, `cleaning-cycles/history.tsx` |
| FILTERS | after AUDIT says the component is ready: `CreateHierarchyDialog.tsx`, `FilterFieldOptionsSection.tsx`, `replacement-schedule.tsx`, `mobile-wrapper.tsx` |
| SCHEDULES | `pm-schedules/index.tsx` date inputs (after the component exists), plus ALL server-generated user text in apps/api (errors, QNN, notifications e-mail / SMS / in-app, deviation texts, audit reason sentences) via `formatDateWith` / `formatDateTimeWith`; wire / JSON values stay ISO. Test DB `digilog_test_db_d` |
| CLEANING | read-and-fix sweep of every OTHER web / tablet screen and every client PDF / Excel export for dates that bypass `useDatetimeFormat` (raw ISO, `toLocale*`, hand-rolled dd/mm). It does not edit the files listed above; findings there go to their owner |

The component contract keeps the native input's VALUE contract (`yyyy-mm-dd`, local `yyyy-mm-ddThh:mm`,
`hh:mm`) and the props `value`, `onChange(value)`, `min`, `max`, `disabled`, `id`, `aria-*` and `required`. Call
sites then change only the element. It displays and parses the configured dateFormat and timeFormat; the
timezone is used only where the existing code already converts. It has a calendar popover, works by touch at
44 px, and is fully keyboard-typable.
