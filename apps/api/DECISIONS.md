# Backend Architecture Decisions

## 1. Role as Enum Column (not separate table)
**Decision:** Store role as a Prisma enum on the `users` table rather than a separate `roles` table with join.
**Rationale:** Phase 1 has 6 fixed roles. This simplifies queries, avoids JOINs on every auth check, and roles are checked on nearly every request. A roles table would add complexity without benefit at this stage. Can be migrated to a table in later phases if custom roles are needed.

## 2. Template-Based Entity Architecture (not hardcoded hierarchy)
**Decision:** Entities are created from configurable templates (blueprints) rather than hardcoded Block > Area > Module > Instrument hierarchy tables.
**Rationale:** The requirements doc specifies flexible entity types (CCTV cameras, clean rooms, reactors, etc.) that vary per deployment. Templates define attribute schemas (with 9 data types and numeric constraints), telemetry schemas, expected identifiers, expected relationships, and status lifecycles. Instances are created from templates and validated against their schema. This supports unlimited entity types without schema changes.

## 3. JWT + DB Sessions (not stateless JWT only)
**Decision:** Issue JWT tokens but also create a `sessions` record in the database.
**Rationale:** 21 CFR Part 11 requires the ability to immediately invalidate sessions (e.g., when admin disables a user, on logout, concurrent session prevention). Pure stateless JWT cannot support instant invalidation. The session DB check on every request adds a small overhead but is essential for compliance.

## 4. SHA-256 Checksum (not full hash chain)
**Decision:** Each audit record gets a SHA-256 checksum of its key fields. Not a chained hash (where each hash includes the previous).
**Rationale:** Full hash chaining requires sequential writes and breaks under concurrent audit logging. The checksum still provides tamper evidence for individual records. The Phase 1 spec references both approaches; we chose individual checksums for reliability under concurrent load. Hash chaining can be added as a background verification job later.

## 5. SUPER_ADMIN Audit Exemption
**Decision:** The audit logger plugin checks `userRole === 'SUPER_ADMIN'` and skips logging entirely.
**Rationale:** Per the business requirements, SUPER_ADMIN is the system owner whose actions are intentionally not recorded. This is a core compliance design choice from the spec documents.

## 6. Password Policy as System Config (not code)
**Decision:** Password policy rules (min length, uppercase count, history depth, etc.) are stored in the `system_config` table and loaded at runtime.
**Rationale:** 21 CFR Part 11 requires configurable password policies that admins can adjust without code changes. Storing in DB with a Zod schema for validation ensures policies are always valid while remaining configurable via the UI.

## 7. Prisma ORM with JSONB for Flexible Schemas
**Decision:** Use Prisma for all database operations. Asset template schemas and instance attribute values stored as JSONB columns.
**Rationale:** Prisma provides type-safe queries, migrations, and seeding. JSONB columns allow each template to define its own attribute schema without requiring database migrations per template. Validation happens at the API layer using the template's attributeSchema definition. This gives flexibility while keeping the database schema stable.

## 8. Fastify over Express
**Decision:** Fastify 5 as the HTTP framework.
**Rationale:** Per the Phase 1 tech stack doc. Fastify provides built-in schema validation, plugin system, better performance than Express, and first-class TypeScript support. The plugin architecture cleanly separates auth, audit, and RBAC concerns.

## 9. Dynamic Roles via Database (not hardcoded enum)
**Decision:** Roles are stored in a `roles` table with dynamic properties (name, displayName, color, hierarchyLevel, permissions). Role validation uses `z.string()` instead of `z.enum()`.
**Rationale:** Custom roles (e.g., "QA", "ENGINEER") need to be created by SUPER_ADMIN without code changes. Hardcoded Zod enums and `CREATABLE_ROLES` were replaced with dynamic DB lookups that check role existence and hierarchy level at runtime.

## 10. Action Re-authentication with In-Memory Cache
**Decision:** Re-authentication config (`action-reauth`) is loaded from DB with a 10-second in-memory cache. Cache is invalidated on config update.
**Rationale:** Re-auth checks happen on every sensitive mutation. Hitting the DB on every request would be expensive. A short TTL cache provides good performance while ensuring config changes take effect quickly.

## 11. Configurable Audit Text Templates
**Decision:** Audit trail action descriptions are stored as configurable templates in `system_config`, with defaults defined in the shared package.
**Rationale:** Different organizations may want different wording for audit entries. Templates use a placeholder system (`{actor}`, `{targetUser}`, etc.) that gets replaced at display time. Defaults are always available as fallback.

## 12. Configurable Pagination
**Decision:** Per-page record count options are stored in `system_config` as a 3-element tuple, configurable by SUPER_ADMIN.
**Rationale:** Different deployments may have different data volumes. A single centralized config (rather than per-page hardcoded values) ensures consistency across all paginated views.

## 13. Bidirectional Relationships with Auto-Inverse
**Decision:** When creating an entity relationship (e.g., A CONTAINS B), the API automatically creates the inverse (B CONTAINED_IN A). Deleting either side deletes both.
**Rationale:** Bidirectional relationships are essential for navigating the entity hierarchy from either direction. Auto-inverse creation prevents orphaned one-way relationships. The INVERSE_RELATIONSHIP_MAP in the shared package defines all inverse pairs: CONTAINS<->CONTAINED_IN, FEEDS<->FED_BY, DEPENDS_ON<->DEPENDED_ON_BY, BACKS_UP<->BACKED_UP_BY, MONITORS<->MONITORED_BY, CONNECTED_TO<->CONNECTED_TO (symmetric).

## 14. CONTAINS Cycle Detection
**Decision:** Before creating a CONTAINS relationship from A to B, the API walks the parent chain from A to detect if B is already an ancestor of A.
**Rationale:** Circular containment (A contains B contains A) would create infinite loops in the tree view and break the parent-child hierarchy. The `hasContainsCycle()` helper performs an iterative ancestor walk via DB queries, returning true if a cycle is detected. The API returns 400 if a cycle would be created.

## 15. Template Versioning with Snapshots
**Decision:** Each template update creates an AssetTemplateVersion record containing a full JSON snapshot of the template at that point in time.
**Rationale:** Entity instances record which template version they were created from (`templateVersion` field). When a template is updated, existing instances should still reference the schema they were created against. Full snapshots avoid complex diff/migration logic and allow viewing the exact template definition at any point in history.

## 16. Paginated API Responses
**Decision:** List endpoints return `{ data: [], total, page, limit, totalPages }`. Tree endpoints return plain arrays.
**Rationale:** Pagination is essential for large datasets. The consistent wrapper format makes it easy for the frontend to handle pagination state. Tree endpoints return flat arrays because they return the full hierarchy (no pagination needed) and the frontend builds the tree structure client-side.

## 17. requirePermission vs requireRole for Authorization
**Decision:** Entity routes use `requirePermission` (checks `role.permissions` JSON array in DB). Other routes may use `requireRole` (checks role name string).
**Rationale:** Permission-based checks are more granular and support custom roles. A role named "QA" can have `ASSET_CREATE` permission without needing to be listed in a hardcoded role-name allow list. `requirePermission` fetches the role from DB on each request and checks the `permissions` JSON array. `requireRole` is a simpler name-based check used where role identity matters (e.g., SUPER_ADMIN bypass logic). Both are Fastify decorators registered by the rbac plugin.

## 18. Reauth Enforcement on All Mutations
**Decision:** All entity mutation endpoints call `enforceReauth()` from `src/lib/reauth-check.ts` after permission checks. Read endpoints do not require reauth. This includes templates (CREATE/UPDATE/DELETE_ASSET_TEMPLATE), instances (CREATE/UPDATE/DELETE_ASSET), relationships (CREATE/DELETE_ASSET_RELATIONSHIP), and identifiers (CREATE/DELETE_ASSET_IDENTIFIER) — 10 reauth actions total.
**Rationale:** Re-authentication adds a second verification step before destructive or sensitive operations. The reauth config is action-based and can be enabled/disabled per action by admins. The `enforceReauth` function checks the in-memory cache (10s TTL) to determine if the action requires reauth, and validates the provided password if so.

## 19. Cascade Soft-Delete for Entity Instances
**Decision:** Deleting an entity instance soft-deletes (sets `isActive: false`) all descendant instances by recursively collecting child IDs via `collectDescendantIds()`.
**Rationale:** Hard-deleting parent entities while leaving orphaned children would create an inconsistent hierarchy. Soft-delete preserves data for audit purposes while removing items from active views. The recursive helper walks the `parentId` tree to collect all descendants before performing a batch update.

## 20. Entity Creation from Any Template (no isActive filter)
**Decision:** `POST /instances` checks only that the template exists, not that it's active. Entities can be created from active or inactive templates.
**Rationale:** The `isActive` flag on templates controls whether the template blueprint itself is editable/visible in template management, not whether entities can be instantiated from it. An inactive template may still have a valid schema that users need to create entities against. The frontend shows all templates in the Add Entity wizard, so the API must accept them. Filtering would cause confusing 400 errors.

## 21. Dual Hierarchy: parentId vs CONTAINS Relationships
**Decision:** The entity system maintains two independent hierarchies: `parentId` (direct field on AssetInstance) and CONTAINS relationships (in AssetRelationship table). The sidebar tree uses `parentId`, while the diagram tree uses CONTAINS relationships.
**Rationale:** `parentId` provides a simple, fast single-parent hierarchy for the sidebar navigation tree. CONTAINS relationships provide a richer, many-to-many containment model visible in the Relationships tab diagram. Both serve different UI purposes. The "Unlink from Parent" action sets `parentId=null`, while "Remove from Tree" in the diagram deletes the CONTAINS relationship.

## 24. Per-cycle EquipmentGroup version pinning (P1 — 2026-05-02)
**Decision:** `CleaningCycle.equipmentGroupVersionPin` (nullable Int) is set at cycle-start (or first lazy-bind during reading-submit) to the live group's `version`. Reading validation reads operating-range from the pinned `EquipmentGroupVersion.snapshot`, NOT the live row. Legacy cycles with a NULL pin fall back to the live row.
**Rationale:** Without this, admin edits to operating ranges between cycle-start and reading-submit would silently change the rules a cycle is held to — audit replay couldn't reproduce why a reading was accepted or rejected. Pinning makes the validation byte-correct against the rules in effect at cycle start. Mirrors the Phase A.1 ChecklistProfile cycle-pinning pattern. Tablet/offline app continues to consume live ranges in the short term (slight UX inconsistency); next APK cycle will pick up the Slice B contract documented in `future/offline-version-sync-contract.md` so the tablet sends `expectedGroupVersion`, server returns 409 SCHEMA_DRIFT on mismatch, and the tablet self-heals — same shape as A.1.

## 23. FilterProfile applicable-templates: join table over JSONB array (Step 4 — 2026-05-02)
**Decision:** `FilterProfile.applicableTemplates` is a proper join table (`FilterProfileApplicableTemplate`) with cascade FKs to `AssetTemplate`, NOT a JSONB array. AssetTemplate delete is blocked with `409 IN_USE` if any FilterProfile still binds it; the cascade FK is the safety net for hard deletes (super-admin / backup-restore), not the user-facing path.
**Rationale:** The previous JSONB array carried no FK enforcement — deleting a template left orphan UUIDs in every JSON array, the JOIN-via-IN silently dropped them, and there was no audit trail. The join table makes orphan refs structurally impossible. Block-with-409 over silent cascade matches the existing FilterProfile-delete guard against FilterDetails references and gives the operator a chance to see what they'd break before committing. Wire shape preserved: API responses still carry `applicableTemplates: string[]` via a flatten helper, so the FE didn't need to change. `allowedBlocks` stays JSONB because it's a conditional field (only used when `blockRestriction = SPECIFIC_BLOCKS`).

## 22. Dual Connection Limits (maxParentConnections + maxConnections)
**Decision:** Entity templates have two independent connection limit fields: `maxParentConnections` (limits CONTAINS parent relationships) and `maxConnections` (limits total relationships of all types).
**Rationale:** Parent connection limits control the tree hierarchy structure (0=no parents, 1=single parent, N=multiple). Total connection limits cap the overall number of relationships an entity can have, preventing unbounded growth. Both are enforced independently: `maxParentConnections` is checked only for CONTAINS relationships, while `maxConnections` is checked for all relationship types. A value of 0 means "not allowed" for parent connections but "unlimited" for total connections.

## 23. Connection Info in API Responses
**Decision:** POST /relationships success responses include `connectionInfo` with `{ source: { used, allowed, remaining }, target: { used, allowed, remaining } }`. Error responses include `connectionInfo` identifying which entity hit its limit.
**Rationale:** The frontend needs connection status data to display meaningful toast notifications ("3/10 connections used, 7 remaining") without making additional API calls. Including this in the response avoids an N+1 problem where the UI would need to fetch template limits and count relationships separately after each operation.

## 24. User-Facing "Entity" Terminology (Code Retains "Asset")
**Decision:** All user-facing text (UI labels, API Swagger docs, error messages, audit descriptions) uses "Entity" terminology, while code identifiers (Prisma models, variable names, permission constants, file paths) retain "Asset" naming.
**Rationale:** Renaming code identifiers would require a database migration (table/column renames), Prisma schema changes, and extensive refactoring across all files with no functional benefit. The user-facing rename from "Asset" to "Entity" better matches the domain vocabulary without the risk and effort of a full codebase rename. This is a common pattern in long-lived codebases where the domain language evolves.

> **⚠️ SUPERSEDED CLUSTER (retained as historical decision-records — the features are GONE):** Decisions **§25, §27–§30, §33–§35, §37** below document subsystems that have since been **removed**: TimescaleDB + the data-ingestion/telemetry/connectivity pipeline (Phase 7, 2026-06-11..17 — `digilog_tsdb` + hypertables dropped, `data-ingestion`/`uns`/`connectivity`/`queries` modules deleted) and the rule-chain + alarm subsystems (2026-05-17). §26's queue survives (graphile-worker now runs notification/PM/session-sweep jobs, not ingestion). §31/§32/§36/§38 are unaffected and still live (their rule-chain/alarm/connectivity *examples* are historical). The rationale below is kept for the "why"; do not treat these as current architecture.

## 25. TimescaleDB for Time-Series Data (not plain PostgreSQL tables)
**Decision:** Convert high-volume tables to TimescaleDB hypertables (7 hypertables total) with automatic time partitioning.
**Rationale:** Time-series data (telemetry readings, alarms, events) grows unboundedly. TimescaleDB provides automatic partitioning by time (7-day chunks), compression, and retention policies without application code changes. Queries filtering by time range benefit from chunk pruning. The `digilog_tsdb` database runs alongside `digilog_db` on the same PostgreSQL instance.

## 26. Out-of-process queue for Ingestion (not inline)
**Decision:** Use an out-of-process job queue for the ingestion pipeline rather than processing data inline in the HTTP handler. Originally BullMQ + Redis; **swapped to graphile-worker on Postgres in Phase 2 of the windows-friendly-rewrite (commit `7832af1`, 2026-04-29)** to drop the Redis/Memurai dependency on Windows.
**Rationale:** Data ingestion from IoT devices can burst to high volumes. Queueing decouples HTTP acceptance (fast 202 response) from processing (pipeline stages). Both queue backends provide job persistence, retry with backoff, dead letter queue, and rate limiting. graphile-worker uses PG `LISTEN/NOTIFY` for instant dispatch, `SELECT … FOR UPDATE SKIP LOCKED` for concurrency, and `pg_advisory_lock` for cron leader election — all native PG18 features, no extensions. `addJob()` runs in the caller's PG transaction, so jobs don't fire if the business txn rolls back (a feature BullMQ never offered). Two workers: ingestion (processes payloads) and maintenance (DLQ cleanup, connectivity staleness checks).

## 27. Sandboxed VM for Rule Chain Scripts (not eval/Function)
**Decision:** Execute user-defined rule chain scripts (77 node types total across 8 categories) in Node.js `vm.runInNewContext()` with a 1-second timeout and restricted global scope (no `process`, `require`, `global`, `Buffer`, `setTimeout`).
**Rationale:** Rule chain "script" nodes allow users to write custom transformation/filtering logic. Running untrusted code requires isolation to prevent: infinite loops (1s timeout), file system access (no `require`/`process`), memory exhaustion (restricted scope), and global state pollution (new context per execution). The VM sandbox is lightweight compared to worker threads or child processes.

## 28. Sub-Chain Delegation with Depth Tracking (not unlimited nesting)
**Decision:** Rule chains can delegate to other chains via "delegate-chain" nodes. A `depth` counter tracks nesting level and prevents infinite recursion (max depth configurable).
**Rationale:** Complex rule logic benefits from composition — a "temperature alarm" chain can delegate to a "notification" chain. Without depth tracking, circular delegation (chain A -> chain B -> chain A) would cause stack overflow. The depth counter increments on each delegation and rejects execution when the limit is reached.

## 29. Atomic SQL for Telemetry Upsert (not Prisma upsert)
**Decision:** Use raw SQL `INSERT ... ON CONFLICT (entityId, key) DO UPDATE SET value = EXCLUDED.value WHERE ...` for telemetry updates instead of Prisma's `upsert()`.
**Rationale:** Prisma's upsert performs a SELECT then INSERT/UPDATE in two separate statements, creating a race condition window where concurrent updates to the same entity+key can conflict. The atomic SQL approach handles the conflict in a single statement, ensuring exactly one row exists per entity+key combination. This is critical for high-frequency telemetry data from multiple devices.

## 30. Alarm Deduplication (not create-on-every-trigger)
**Decision:** When the rule engine generates an alarm, the system first checks if an ACTIVE alarm of the same type already exists for the entity. Only creates a new alarm if none exists.
**Rationale:** Without deduplication, a continuously-out-of-range sensor would create hundreds of alarm records per minute. Deduplication ensures one active alarm per type per entity. The alarm is only created when transitioning from "no alarm" to "alarm state". Clearing happens when the value returns to range or via manual acknowledgement/clear.

## 31. Absolute Session Timeout (24h hard limit)
**Decision:** Sessions have both a sliding window (configurable idle timeout) and an absolute 24-hour hard timeout. The absolute timeout cannot be extended by activity.
**Rationale:** 21 CFR Part 11 requires that sessions cannot remain active indefinitely. The sliding window handles idle users (e.g., 15 minutes of inactivity). The absolute timeout ensures that even continuously active sessions expire after 24 hours, forcing re-authentication. This prevents "forever sessions" from shared workstations.

## 32. Permission-Based Route Authorization (migrated from role-based)
**Decision:** All routes (including rule chains, data ingestion, debug traces, help articles, UNS) use `requirePermission()` instead of `requireRole()`. Each route checks specific permission constants from the role's `permissions` JSON array.
**Rationale:** Role-based checks (`requireRole('SUPER_ADMIN', 'ADMIN')`) are inflexible — adding a new role requires code changes to every route. Permission-based checks allow any role to have any permission combination. A custom "QA Engineer" role can have `RULE_CHAIN_MANAGE` permission without being listed in hardcoded role name arrays. This was migrated across all modules for consistency.

## 33. MANUALLY_CLEARED Alarm Status (separate from CLEARED)
**Decision:** Alarms have 4 statuses: ACTIVE, ACKNOWLEDGED, CLEARED, MANUALLY_CLEARED. MANUALLY_CLEARED is used when a user clears an alarm that hasn't auto-cleared.
**Rationale:** Regulatory environments require distinguishing between alarms that cleared naturally (sensor returned to range -> CLEARED) and alarms cleared by operator action (MANUALLY_CLEARED). The `clearDetails` JSON field stores the user, timestamp, and reason for manual clears. This distinction is important for root cause analysis and compliance audits.

## 34. Connectivity Tracker with Atomic SQL Upsert
**Decision:** Device connectivity tracking (firstConnectedAt, lastConnectedAt, lastSourceIp) uses atomic SQL `INSERT ... ON CONFLICT ... DO UPDATE` rather than Prisma upsert.
**Rationale:** Same rationale as telemetry upsert (Decision 29). Multiple devices connecting concurrently could cause race conditions with Prisma's two-step upsert. The atomic SQL approach ensures consistent state for device credential records, especially important for `firstConnectedAt` which should never be overwritten once set.

## 35. Default Chain Builder (auto-create from template alarm rules)
**Decision:** When an entity template has alarm rules defined, the system auto-generates a default rule chain with dual create-alarm/clear-alarm paths per alarm rule.
**Rationale:** Users shouldn't need to manually build rule chains for standard alarm scenarios. The default chain builder creates a chain with: input -> filter (check key match) -> threshold check -> create-alarm node (if violated) / clear-alarm node (if normal). This covers 90% of use cases. Users can customize by editing the auto-generated chain in the visual editor.

## 36. Static Routes Before Parameterized Routes (Fastify route ordering)
**Decision:** All static path routes (e.g., `/stats`, `/tree`, `/search`) must be registered before parameterized routes (e.g., `/:id`, `/:entityId`) in the same route prefix.
**Rationale:** Fastify matches routes in registration order. A parameterized route like `/:id` will capture any string, including "stats", causing validation errors when "stats" is parsed as a UUID. Discovered during system validation (BUG-V003, BUG-V004): `/api/connectivity/stats` was captured by `/:entityId` and `/api/alarms/stats` was captured by `/:id`. Fix: Reorder route registrations so static paths come first.

## 37. Rule Chain Save with Temp ID Remapping
**Decision:** The rule chain save endpoint (POST /:id/save) accepts temporary node IDs in the payload (e.g., "t1", "t2") and remaps them to real UUIDs via a `nodeIdMap` during atomic creation.
**Rationale:** The frontend rule chain editor doesn't know the server-assigned UUIDs before saving. Using temp IDs in the save payload allows the backend to create nodes first, build a mapping, then use it to resolve connection references and `firstRuleNodeId`. This avoids requiring a two-step create-then-connect flow.

## 38. Multi-Select Event Types for Notification Rules
**Decision:** Changed notification rules from single `eventType` (enum) to `eventTypes` (enum array). Both fields are maintained: `eventType` = first element (backward compat), `eventTypes` = full array.
**Rationale:** Users need a single rule to trigger on multiple event types (e.g., all alarm events). Storing as PostgreSQL enum array with Prisma `NotificationEventType[]` allows efficient `has` queries. The dispatcher uses `eventTypes: { has: eventType }` to match. Frontend uses a grouped checkbox dropdown component (`MultiSelectEventTypes`).

## 39. Force IPv4 for SMTP Connections (historical — was an EC2 era fix)
**Decision:** Added `family: 4` to all nodemailer `createTransport()` options (both OAuth2 and basic auth) via `as any` type cast.
**Rationale:** Originally added because EC2 instances in ap-south-1 could not reach IPv6 addresses — when `smtp.office365.com` resolved to IPv6 first (e.g., `2603:1036:30d:401::2:587`), connections failed with `ENETUNREACH`. The setting still applies in the current Windows-local-only deployment (EC2 was retired in commit `251be95`); IPv4 SMTP is universally reachable so the cast remains a safe defensive default. The `as any` cast is needed because nodemailer's TypeScript types don't expose the `family` option from Node.js `net.connect`.

## 40. Strip Computed Fields on Notification Rule Update
**Decision:** The PUT handler for notification rules destructures and removes `eventTypeMeta`, `eventTypesMeta`, `createdAt`, `updatedAt`, `createdBy`, and `id` before passing data to Prisma `update()`. Empty string values for UUID fields (`emailTemplateId`, `smsTemplateId`) are converted to `null`.
**Rationale:** The frontend sends the full rule object (including server-computed fields from the list endpoint) back when updating. Prisma rejects unknown fields. Empty strings for optional UUID columns cause PostgreSQL UUID parse errors.

## 41. Config Registry Pattern (2026-03-12)
**Decision:** Implemented self-registering config module architecture instead of hardcoded routes per config.
**Rationale:** With 23+ config modules, adding new ones required touching multiple files (routes, service, frontend routing). The registry pattern allows adding a new config by creating a single definition file.
**Trade-offs:** Slightly more complex startup (auto-discovery), but zero-touch addition of new config modules.

## 42. Completion at the call that finishes the last stage's work (2026-10-22)
**Decision:** A cleaning cycle completes at the call that FINISHES its last stage's work, not at the entry into it. Entering the last stage completes the cycle only when nothing enabled follows it. With a checklist after it, the checklist completes it and is carried on the entry (A-01, 409 `CHECKLIST_REQUIRED` for a bare entry online). A final Dry In completes on its readings (`SUBMIT_READINGS`, shared `callCompletesStageWork`), with that checklist riding on the readings call. A final QA-gated stage completes on its approval (`stage-approvals` `approve()`): the CYCLE_COMPLETED event and audit row are the approver's, in the approval's transaction, under its signature, and the AHU-completion gate uses the operator's filter-set choice frozen on the approval. A bypass into the last stage follows the same rules — one decision, `cycle-write/stage-entry.ts` `decideStageEntry`, used by advance and bypass; one write set, `cycle-write/complete-cycle.ts`, used by advance, submit-checklist, bypass and approve. Checklists between START and the first stage are asked after start-cycle and gate the first entry.
**Rationale:** Operator decision 2026-10-22 ("any stage anywhere and checklist also"). The old rule completed a final Dry In at dryer start (no readings), refused a final gated stage outright (422 `INTERLOCK_TERMINAL_STAGE`), never asked a checklist placed before the first stage, and left a bypass into the last stage stranded. The pipeline shape matrix (`filter-operations/__tests__/pipeline-shape-matrix.e2e.test.ts`) drove every shape through the real routes and found 44 of 84 runs failing; it is now the permanent regression guard.
**Trade-offs:** The clients must carry the checklist on the readings call at a final Dry In and on a bypass into a final stage, and must ask the START checklist; until they do, those flows are refused online with a named error rather than completing without the record. Offline replays from older clients are applied and the skipped gate is recorded (`TERMINAL_CHECKLIST`, `START_CHECKLIST`, `INTERLOCK_TERMINAL`).

## 43. A redacted audit row is verified against the record of its redaction (2026-10-22)
**Decision:** The redaction meta row (`AUDIT_RECORD_REDACTED` / `AUDIT_RECORDS_BULK_REDACTED`, hash-chained like any row) records every non-payload column of the row it redacts plus who redacted it, when and why (`redactionSnapshot`, `snapshotVersion: 2`, `lib/audit-redaction.ts`). A redacted row is valid only when it matches that record (`verifyRedactedRow`, `lib/hash-chain.ts`), in verify-chain, in the audit list / detail `integrityValid` and at the backup restore gate (evidence from the backup's own rows). No record → `REDACTION_UNRECORDED`, a mismatch → `REDACTED_ROW_MISMATCH`; both count against `intact`. Records from 2026-07-04 to 2026-10-22 hold five fields, which are enforced; the rest is informational (`REDACTION_PARTIALLY_VERIFIED`). Records older than 2026-07-04 count against `intact` (`REDACTION_RECORD_UNTRUSTED`). No row that records a change to the audit trail may be redacted: the same five actions the edit refusal uses (`AUDIT_META_ACTIONS`; 409 `META_AUDIT_IMMUTABLE`, single and bulk). Redact locks its rows (`SELECT … FOR UPDATE`), so two simultaneous redactions of one row cannot both succeed.
**Rationale:** Security assessment P1. Redaction kept the checksum and nulled the payload, and `audit_trail` has no UPDATE trigger, so a DB-level actor could mark any row redacted, rewrite who / what / when, and pass verify-chain. The meta row was already chained and written in the redaction's transaction; making it the evidence needed no DDL and no change to any checksum formula, so every existing row still verifies. Pre-2026-07-04 records are not covered by their own checksum (REDUCED field set), so passing them would reopen P1; no known database holds one (digilog_db had 0 redacted rows after its 2026-10-07 wipe; every customer install is 1.2.x from 2026-10-14). Refusing redaction of every audit-change record follows the rule the edit refusal already applied: the record of a change to the audit trail must not itself be rewritable. An `AUDIT_RECORD_DELETED` row's `beforeValue` is the only surviving copy of the deleted row, and a redaction record is the only evidence for the row it masked.
**Trade-offs:** Effective against a DB-level forger only on a KEYED chain (`AUDIT_CHAIN_KEY` + `AUDIT_CHAIN_KEYED_FROM`, v3 rows); on an unkeyed (V1/V2) chain anyone with database access can still recompute every checksum forward, the record included. A redacted row restored or exported without its record is reported as unrecorded. Content inside an audit-change record can no longer be masked; the only way left to remove it is the hard delete (`AUDIT_DELETE`), which breaks the chain visibly.

## 44. One answer of the two heavy lists carries at most 5,000 rows (2026-12-02; reverses 2026-09-04 for these two routes only)
**Decision:** `GET /api/filters/cycles` and `GET /api/filters/events` refuse 400 `PAGE_TOO_LARGE` (`details.maxRows`) only when the page would really send more than 5,000 rows, i.e. min(limit, matching − offset) > 5,000, checked before the read with a bounded count on the same filter (`count({ where, skip: offset, take: 5001 })`, `modules/filter-operations/page-row-cap.ts`). A large `limit` over few matching rows still works, normal pages (10–100) never run the check, and there is still no schema maximum. Nothing else is capped: the cleaning record (which calls `getCycles` internally), users, profiles and PM entries keep `ALL_ROWS`, and `getCycles` `ids` mode is exempt. The time half of the decision is the API's 30 s `statement_timeout` (`lib/database-url.ts`).
**Rationale:** Operator decision B1 of the 2026-11-17 performance report (F-05). `cycles?limit=1000000&includeEvents=true` over 30 days of one-year data built a 424 MB answer in 57–69 s and took the API to 2.5 GB; one such request can stall every tablet. A schema maximum was rejected because on 2026-09-04 it turned the tablet's `limit=200` into a 400.
**Trade-offs:** Tablet APKs built before 2026-10-23 ask `limit=1000000` and are refused once more than 5,000 cycles match — they need the current APK. A caller that genuinely needs everything must page.

## 45. Database time limits live on the API's own connections only (2026-12-02)
**Decision:** The PrismaClient is built with `options=-c statement_timeout=30000 -c lock_timeout=6000 -c idle_in_transaction_session_timeout=60000` added in memory (`lib/database-url.ts`); `process.env.DATABASE_URL` and the env file are never changed. Long legitimate jobs lift them for their own transaction with SET LOCAL (`lib/query-timeouts.ts`). `/api/health` uses a separate one-connection client with a 2 s limit (`lib/health-db.ts`). Timeouts, lock waits and an unreachable database answer 503 (`QUERY_TIMEOUT`, `SERVICE_BUSY`, `DATABASE_UNAVAILABLE`) without the SYSTEM_ERROR page.
**Rationale:** F-02/F-03/F-16: 12 unbounded Audit Trail searches held the 9-connection pool for ~90 s and `/api/health` failed, which sends every tablet offline; a database outage answered 500 after 10–17 s. Putting the limits in `DATABASE_URL` would also bind `prisma migrate deploy`, pg_dump/pg_restore and the restore scripts, which must run unbounded. 6 s for locks is just above Prisma's 5 s interactive-transaction limit, so no audited write that succeeds today fails earlier.
**Trade-offs:** A legitimate statement over 30 s is cut (the slowest measured at one year was the audit exact count, 6.3 s, which is lifted). Every `PrismaClientInitializationError` maps to 503 because Prisma 6.19 gives it no code, so a wrong password or database name also answers 503; the cause is in the warn log and the boot line.

## 46. A locked account never unlocks by itself (2026-12-02)
**Decision:** A LOCKED account (any role except SUPER_ADMIN) stays locked until an administrator UNLOCKS it (the Users page, or an approved Unlock admin request). Since the same day's follow-up (operator: "admin should unlock, not enable"), Enable, Disable, a status edit, Reset Password and approving a reset / FORGOT_PASSWORD request refuse a LOCKED account (409 `ACCOUNT_LOCKED_USE_UNLOCK`, before the signature), and an administrator may LOCK an ENABLED account (`POST /api/users/:id/lock`, same permission as Unlock, re-auth `LOCK_USER`, audit `ACCOUNT_LOCKED_BY_ADMIN` with the reason). One login message for both causes: "Your account is locked. Contact administrator." The `login-security` setting (TEMPORARY/PERMANENT + duration) is removed. Directory (LDAP) accounts (`isDirectoryManaged`: `authSource ldap`, not SUPER_ADMIN, LDAP on) are verified against the directory by the one password check (`modules/auth/password-check.ts`) for login, re-auth, `/verify`, offline-grant and change-password; a directory refusal never counts toward the app's lock. The app does not manage their password: change-password and every admin reset path answer 409 `PASSWORD_MANAGED_BY_DIRECTORY`, Unlock clears the lock without a temporary password, and password expiry / the forced change do not apply.
**Rationale:** Operator requirement 2026-12-02 ("once an account is locked out, until admin enables that user it should not unlock automatically"), chosen as a fixed rule so no one can switch auto-unlock back on. The setting had no web page, so it was reachable only through the API. Not counting directory refusals: `ldapService.authenticateUser` answers the same for a wrong password and for a directory outage, so counting it would permanently lock every directory user who tried to sign during an outage; login never counted them either, and the directory's own lockout policy guards that password.
**Trade-offs:** More admin work after lockouts; accounts locked under the old timer stay locked. SUPER_ADMIN remains lockout-exempt (its only brake is the three rate limits).

## 47. The four tablet reference lists are served from one shared, versioned copy (2026-12-03)
**Decision:** `GET /api/assets/instances` (no search), `/api/assets/identifiers` (no filter), `/api/hierarchy/tree` and `/api/hierarchy/filters` (no `ahuId`) answer from ONE in-process copy of their serialised body per query (`lib/reference-list-cache.ts`), rebuilt only when the data behind it changes. "Changes" is two counters in `cache_versions` (`assets`, `cycles`), moved by constraint triggers on the 10 tables those lists read (migration `20261203090000_reference_list_cache_versions`): once per transaction (a WHEN-clause marker in a transaction-local setting), at COMMIT (DEFERRABLE INITIALLY DEFERRED), never on rollback. The handler reads the counters BEFORE building, serialises with the route's own response serializer and sends the same bytes to every caller; concurrent callers of one version share one build. Restores (which disable the triggers) move the counters and clear the copy; `cache_versions` is excluded from JSON/SQL backups. A missing or unreadable counter = served uncached, never stale. `REFERENCE_LIST_CACHE=off` switches it off.
**Rationale:** P-1 of the 2026-12-03 audit: in the failed 100-user run these four answers were ~2/3 of the 1.9 GB served, rebuilt for every tablet on every 30–60 s poll on the API's one Node thread. MEASURED on the one-year copy (operator, in-process): instances 848 → 15 ms, identifiers 158 → 10 ms, tree 483 → 15 ms, filters 390 → 14 ms; 20 simultaneous instances polls 6.8 s / 19.5 s of CPU → 0.3 s / 0.5 s; bodies byte-identical. A TTL would hand a tablet stale cycle state just after its own scan; a counter moved in the writing transaction has no stale window. Commit-time because an immediate trigger would lock the counter row before the audit-chain lock and deadlock against an audit-first, write-after path (`reference-list-cache-triggers.test.ts` drives that interleaving).
**Trade-offs:** During a burst of scans the `cycles` counter moves on every scan, so instances / tree / filters are rebuilt about once per scan (the saving is between scans; identifiers follow only `assets`). One extra primary-key read per poll, and up to ~10 MB of copies in memory (bounded: 24 entries / 96 MB). A table added to these lists must get its trigger and an entry in `CACHE_DOMAIN_TABLES`. Searches and per-AHU / per-asset queries stay uncached. The Prisma client on this dev PC was not regenerated (the running dev API holds the engine file); the code reads the counters with raw SQL, so it does not need the generated model.

## 48. The guest filter cleaning request is removed, its audit records included (2026-12-03)
**Decision:** The whole "Guest filter cleaning request" feature is gone: the login-page and tablet-login link, the public `/guest-request` page, the `/api/guest` module (and its public-path entry), the `guest-cleaning-requests` setting (definition, Role Assignments card, install baseline), the `GUEST_CLEANING_REQUEST` notification type and the `GUEST_CLEANING_REQUEST_SUBMITTED` audit action + template. Migration `20261203120000_remove_guest_cleaning_request` deletes its notifications and setting and drops the enum value. Its audit records are deleted too, ONCE: the migration leaves the marker `pending-purge:guest-cleaning-request-audit` only when such records exist, and the API at its next start (`modules/audit/purge-removed-guest-records.ts`, a `runSweep` boot step) writes one chained `AUDIT_RECORDS_BULK_DELETED` record by `system` (count, every deleted id, the reason), disables the delete-protection trigger for that transaction only, deletes them, re-enables it and removes the marker. No marker = no-op.
**Rationale:** Operator 2026-12-03: "remove entire concept of guest filter cleaning request from application, code wise, in application, api wise, database tables all the related data should be deleted" — asked whether that includes the audit records, the operator chose "Delete audit records too" after being told it breaks the tamper-evident chain at those positions on every server. The deletion goes through the app's own rule for physically deleting audit records (POST /api/audit/bulk-delete: the record of the deletion first, chained, same transaction), which plain SQL cannot compute, hence the marker + boot step instead of a DELETE in the migration. One-time (marker) so a later restore of an older backup is not purged again behind anyone's back.
**Trade-offs:** `GET /api/audit/verify-chain` reports the chain broken at those positions, permanently (on dev digilog_db there were 0 such records; the test DB had 36, from tests). This departs from the "keep unemitted audit actions" rule: the action and its template are removed because no record of it remains; a backup restored from before the removal brings its rows back, shown with the raw action name. "Filter Cleaning Requests (FCR)" (signed-in, 2026-12-01) is a different feature and is untouched.

## 49. An admin-request approval is one transaction; a notice after a commit never fails the change (2026-12-04)
**Decision:** Approving an admin request runs the claim (`updateMany … WHERE status = 'PENDING'`), the account change with its own audit row and `ADMIN_REQUEST_APPROVED` in ONE interactive transaction (30 s timeout). The userService writes join it through `InCallerTx` and queue what follows a commit (ending sessions, auth-cache eviction, notices) to run after it; a failure there is logged at error level and named in the answer, never turned into an error. Password-reset request decisions claim their row first the same way. Every in-app notice written after a commit goes through `lib/notify-after-commit.ts` (clipped to its columns, two retries, error log, never throws). The three status changes a sign-in makes get audit actions (`ACCOUNT_AUTO_UNLOCKED`, `ACCOUNT_EXPIRY_AUTO_CLEARED`, `ACCOUNT_ENABLED_AT_LOGIN`); the e-mail OAuth2 callback is attributed to the administrator who started the connection (`oauth2PendingBy`).
**Rationale:** Operator 2026-12-04 "fix everything": the four items the 2026-12-03 audit sweep left open. The claim's row lock is what serialises two simultaneous approvals, so it can live inside the transaction: the second approver waits on the row, then matches nothing. No intermediate claim status (schema change) was needed. A follow-up after the commit cannot undo the approval, and the answer carries the temporary password, which exists nowhere else.
**Trade-offs:** The request row is held for the length of the action (bcrypt hash, policy checks); a second approver waits up to the 6 s lock timeout, then gets 503 SERVICE_BUSY. A notice is still lost if the process dies between the commit and its insert (an outbox table would fix it; not built). An OAuth2 connection started before this change must be started again.

## Phase 2 Decisions

- **Pipeline as graph, not linear list**: Chose directed graph (stages + connections) over linear array to support future branching, parallel paths, and conditional flows
- **Checklist as pipeline node, not stage property**: Checklists are first-class CHECKLIST nodes in the graph, not attached to stages. This allows placing checklists between any stages, or multiple checklists in sequence
- **Versioning via create-new + archive-old**: Updating a cleaning profile creates a new version and archives the old one, preserving historical data for completed cycles. **Phase A.2 (2026-05-01)** added `lineageId UUID` to `FilterCleaningProfile` so version chains survive renames; `list()` groups by `distinct: ['lineageId']` (was `['name']`); endpoints `GET /:id/versions` and `/:id/versions/:n` expose history. Did NOT introduce a sidecar `*Version` table — the rowful approach is simpler and equivalent. Contrast with **Phase A.1 ChecklistProfile** which mutates in place and uses a sidecar `ChecklistProfileVersion` snapshot table. **Phase A.3 (2026-05-01)** extended the sidecar pattern to `FilterProfile`: live row mutates in place + version-bumped, OUTGOING state archived into `FilterProfileVersion` snapshot rows. Endpoints `GET /api/filter-profiles/:id/versions` and `/:id/versions/:n`. Per-block override is explicitly out of scope — FilterProfile is uniform across blocks. No cycle-side pin map needed because cycles already pin `cleaning_cycles.profileId` to a FilterCleaningProfile row at start. **Phase A.4 (2026-05-02)** extended the sidecar pattern to `EquipmentGroup` as a composite — `EquipmentGroupVersion.snapshot` carries the parent group plus all 3 instruments (ordered by sortOrder) in one row, because `update()` mutates them as a unit. Audit replay of submitted readings is already byte-exact via the immutable `FilterEvent.attributes.instrumentReadings` snapshot, so A.4 versioning is for admin-edit history only — no cycle-pinning of group versions. Cleaning reasons (config def values) were considered for A.4 but need no code: `CleaningCycle.cleaningReasonKey` + `cleaningReasonLabel` columns are written at cycle start and act as the per-cycle pin. **Two patterns coexist intentionally**: rowful-immutable for entities that are already designed to archive (FilterCleaningProfile, AssetTemplate); sidecar for entities that mutate in place (ChecklistProfile, FilterProfile, EquipmentGroup).
- **Events as immutable log**: filter_events table is append-only with SHA-256 checksums for 21 CFR Part 11 compliance
- **Auto-complete on last stage**: Cycle auto-completes when the last STAGE node leads to END, eliminating a separate "end cycle" step. Refined 2026-10-22 — completion happens at the call that finishes the last stage's WORK (decision 42)
- **Server-side checklist enforcement**: advance() checks for pending checklists and blocks if not completed, preventing API-level bypass
- **Organization scoping**: All filter queries use `orgWhere(ctx)` to scope data to the current organization
- **Equipment groups for AHU dashboard**: Filters grouped by equipment for operational overview
- **Retirement/replacement workflow**: Filters can be retired with reason tracking and replaced with new filters preserving traceability
- **Bulk upload**: CSV-based bulk filter import with validation and error reporting

---

## Phase 3 Update (2026-04-07)

**RFID & Offline Operations:**
- RFID Scanner Android app (`rfid_scan_app/`) for KC-series UHF readers
- RFID keyboard guard prevents UKB tag input leaking into random fields
- Offline cleaning operations via IndexedDB queue + sync engine
- Cached identifier→filter map for offline RFID lookup
- "Data Synced" indicator in mobile header
- One identifier per entity (backend-enforced)
- Responsive layout with collapsible sidebar
- Error popups replace inline banners
- User creation auto-assigns org for admins
- `/api/roles/active` public endpoint for contact-admin page

See `CHANGELOG.md` for full details.
