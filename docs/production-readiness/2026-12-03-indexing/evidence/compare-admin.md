| Endpoint | Before: status · first / repeat | After: status · first / repeat |
|---|---|---|
| `/api/audit?page=1&limit=25&startDate=2026-09-17&endDate=2026-10-17&sortBy=action&sortOrder=asc` | 200 · 693 / 769 ms | 200 · 12 / 11 ms |

Same 25 URLs: first-call total 1052 ms -> 344 ms; calls >= 1 s: 0 -> 0; errors: 17 -> 17.
