# Role matrix of 2026-12-07 (DECISIONS #57)

- `answers.md`: the operator's answers, feature by feature (roles + password), in the order asked.
- `target.py`: the target per role (feature toggles ON, menu items, policy-driven e-signature rows, Admin dashboard
  cards, QNN roles). ONE source.
- `maps.json`: `FEATURE_TO_PERMISSION_MAP`, the sidebar primary permissions, `REAUTH_ACTIONS` and
  `ALWAYS_REAUTH_ACTIONS`, dumped from `packages/shared` (regenerate it if those change).
- `gen_role_matrix.py <install-baseline.json> <migration.sql> [--report]`: edits the baseline and writes the migration
  from `target.py` + `maps.json`, rebuilding `roles.permissions` the way a Roles & Access save does.

`apps/api/prisma/migrations/20261207120000_role_privileges_from_sop_table` and `apps/api/prisma/install-baseline.json`
were produced by it; `apps/api/src/__tests__/install-baseline.test.ts` holds the same matrix.

To refresh `maps.json` after a change in `packages/shared`, run from `packages/shared` a throw-away `.mts` that imports
`FEATURE_TO_PERMISSION_MAP`, `SIDEBAR_PRIVILEGE_MAP` (from `./src/index.ts`), `REAUTH_ACTIONS` and `ALWAYS_REAUTH_ACTIONS`
and prints `{ map, sidebarPrimary, reauth, always }` as JSON (`npx tsx`).
