| Endpoint | Before: status · first / repeat | After: status · first / repeat |
|---|---|---|
| `/api/stage-approvals?from=2025-10-17T00:00:00.000Z&to=2026-10-17T23:59:59.999Z` | 400 · 55151 / 49958 ms DATA_CONSTRAINT | 400 · 6 / 5 ms PAGE_TOO_LARGE |
| `/api/audit?page=1&limit=25&startDate=2025-10-17&endDate=2026-10-17&sortBy=userRole&sortOrder=asc` | 200 · 7764 / 7399 ms | 200 · 8 / 5 ms |
| `/api/stage-approvals?from=2026-09-17T00:00:00.000Z&to=2026-10-17T23:59:59.999Z` | 500 · 4571 / 4223 ms INTERNAL_ERROR | 400 · 76 / 6 ms PAGE_TOO_LARGE |
| `/api/audit?page=1&limit=25&startDate=2026-09-17&endDate=2026-10-17&search=WASH` | 200 · 3679 / 156 ms | 200 · 5020 / 110 ms |
| `/api/super-admin/data/audit-trail?page=1&limit=25` | 200 · 2656 / 2714 ms | 200 · 7 / 8 ms |
| `/api/super-admin/data/filter-events?page=1&limit=25` | 200 · 2645 / 980 ms | 200 · 25 / 6 ms |
| `/api/pm-schedules/pending-tasks-map` | 200 · 1566 / 1327 ms | 200 · 706 / 605 ms |
| `/api/filters/cycles?page=1&limit=25&search=WASH&from=2025-10-17T00:00:00.000Z&to=2026-10-17T23:59:59.999Z` | 200 · 1173 / 891 ms | 200 · 13 / 11 ms |
| `/api/filters/dashboard-stats` | 200 · 1108 / 2 ms | 200 · 731 / 2 ms |
| `/api/audit?page=1&limit=25&startDate=2025-10-17&endDate=2026-10-17&search=perf_user_146` | 200 · 933 / 202 ms | 200 · 1454 / 136 ms |
| `/api/pm-schedules/due` | 200 · 898 / 255 ms | 200 · 376 / 250 ms |
| `/api/hierarchy/tree` | 200 · 724 / 31 ms | 200 · 579 / 28 ms |
| `/api/assets/identifiers/track-record?page=1&limit=25` | 200 · 628 / 497 ms | 200 · 493 / 435 ms |
| `/api/filters/manual-status-changes?page=1&limit=25&from=2025-10-17T00:00:00.000Z&to=2026-10-17T23:59:59.999Z` | 200 · 348 / 128 ms | 200 · 230 / 84 ms |
| `/api/super-admin/data/cleaning-cycles?page=1&limit=25` | 200 · 118 / 108 ms | 200 · 24 / 8 ms |
| `/api/audit?page=1&limit=25&startDate=2025-10-17&endDate=2026-10-17&userId=perf_user_146` | 200 · 112 / 8 ms | 200 · 584 / 9 ms |
| `/api/stage-approvals?from=2026-09-17T00:00:00.000Z&page=1&limit=50` | — | 200 · 33 / 22 ms |
| `/api/stage-approvals?from=2025-10-17T00:00:00.000Z&page=1&limit=50` | — | 200 · 21 / 23 ms |
| `/api/stage-approvals?from=2026-09-17T00:00:00.000Z&page=100&limit=50` | — | 200 · 38 / 28 ms |

Same 99 URLs: first-call total 90689 ms -> 16489 ms; calls >= 1 s: 11 -> 4; errors: 2 -> 2.
