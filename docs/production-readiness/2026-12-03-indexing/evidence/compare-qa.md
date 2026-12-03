| Endpoint | Before: status · first / repeat | After: status · first / repeat |
|---|---|---|
| `/api/audit?page=1&limit=200&startDate=2025-10-17&endDate=2026-10-17&exactTotal=true` | 200 · 3854 / 26 ms | 200 · 5489 / 35 ms |
| `/api/pm-schedules/entries/export.xlsx` | 200 · 2832 / 2524 ms | 200 · 750 / 585 ms |
| `/api/audit?page=1&limit=25&startDate=2025-10-17&endDate=2026-10-17&search=perf_user_146` | 200 · 967 / 147 ms | 200 · 431 / 139 ms |
| `/api/pm-schedules/due` | 200 · 853 / 317 ms | 200 · 978 / 304 ms |
| `/api/filters/dashboard-stats` | 200 · 814 / 4 ms | 200 · 2 / 2 ms |
| `/api/audit?page=1&limit=25&startDate=2026-09-17&endDate=2026-10-17&sortBy=action&sortOrder=asc` | 200 · 746 / 774 ms | 200 · 16 / 11 ms |
| `/api/filters/cycles?page=1&limit=200&from=2025-10-17T00:00:00.000Z&to=2026-10-17T23:59:59.999Z` | 200 · 544 / 39 ms | 200 · 100 / 49 ms |
| `/api/filters/cleaning-record?page=100&limit=200&from=2025-10-17T00:00:00.000Z&to=2026-10-17T23:59:59.999Z` | 200 · 486 / 537 ms | 200 · 605 / 581 ms |
| `/api/filters/cleaning-record?page=1&limit=200&from=2025-10-17T00:00:00.000Z&to=2026-10-17T23:59:59.999Z` | 200 · 338 / 283 ms | 200 · 602 / 259 ms |
| `/api/notifications?page=1&limit=25&startDate=2025-10-17&endDate=2026-10-17` | 200 · 124 / 22 ms | 200 · 19 / 9 ms |

Same 25 URLs: first-call total 14632 ms -> 11901 ms; calls >= 1 s: 3 -> 2; errors: 4 -> 4.
