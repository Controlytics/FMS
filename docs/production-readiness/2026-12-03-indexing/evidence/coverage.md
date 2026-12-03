| Module (API prefix) | GET routes in code | Calls swept | Worst first call before | Worst first call after |
|---|---|---|---|---|
| stage-approvals | — | 6 | 55151 ms (2 failed) | 76 ms |
| audit | 3 | 8 | 7764 ms | 5020 ms |
| super-admin (Filter Data Management data API) | — | 9 | 2656 ms | 25 ms |
| filters | 15 | 20 | 2142 ms | 2182 ms |
| pm-schedules | 14 | 10 | 1566 ms | 706 ms |
| assets | 12 | 10 | 1392 ms | 1382 ms |
| hierarchy | 9 | 6 | 724 ms | 579 ms |
| users | 5 | 4 | 196 ms | 104 ms |
| replacement-schedules | 6 | 4 | 58 ms | 56 ms |
| report-reviews | — | 2 | 43 ms | 14 ms |
| equipment-groups | 5 | 1 | 20 ms | 14 ms |
| notifications | 2 | 3 | 18 ms | 16 ms |
| block-change-requests | 2 | 1 | 16 ms | 10 ms |
| ahu-state | 3 | 2 | 16 ms | 11 ms |
| dashboards | — | 1 | 16 ms | 15 ms |
| fcr | 3 | 2 | 15 ms | 10 ms |
| notification-settings | 9 | 2 | 15 ms | 9 ms |
| checklist-profiles | 4 | 1 | 15 ms | 10 ms |
| notification-rules | 3 | 1 | 15 ms | 13 ms |
| roles | 6 | 2 | 14 ms | 11 ms |
| user-groups | 2 | 1 | 13 ms | 13 ms |
| filter-cleaning-profiles | 4 | 1 | 13 ms | 14 ms |
| debug-traces | — | 2 | 11 ms | 9 ms |
| admin-requests | 3 | 1 | 11 ms | 5 ms |
| help | 3 | 1 | 11 ms | 9 ms |
| filter-profiles | 4 | 1 | 7 ms | 6 ms |

Modules with GET routes not swept: auth, backup, config, deployment-check, sync
