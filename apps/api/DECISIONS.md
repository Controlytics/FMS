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

## 50. The Services page: restart only the API and the database; every job can be stopped; every action signed (2026-12-04)
**Decision:** A Super Admin page (`/services`, `GET/POST /api/services/*`) shows the API process, the database, the 5 background jobs + 3 start-up steps (`lib/background-jobs.ts`, one registry) and the FMS Windows services and scheduled tasks. Actions: RESTART the API or the database (nothing else is restartable), STOP / START / RUN NOW any of the 5 jobs, and disable / enable / run the two Windows tasks. A restart goes through an on-demand SYSTEM scheduled task (`DigiLog Restart API` / `DigiLog Restart Database`, `scripts/register-restart-tasks.ps1`), because the API cannot restart the process that answers the request. A stopped job is kept in `system_config` `background-jobs` and read at every run, so it stays stopped across restarts. Every action needs a reason (checked before the signature) and an always-on signature (`RESTART_SERVICE`, `STOP_` / `START_` / `RUN_SCHEDULED_JOB` in `ALWAYS_REAUTH_ACTIONS`); its audit row and the Windows command are one transaction. Windows is reached through a fixed allow-list of names (`execFile`, no user text). SUPER_ADMIN only, outside the permission tree and the sidebar list (no role can be granted it).
**Rationale:** Operator 2026-12-04: "services page ... show the services status running or not and add start or stop option". Answers to the questions asked: "Restart only" for the API and the database (a stop button for either would take the page that could start it again off the air), "All 5" jobs stoppable. A stopped background job is a §11-relevant change (no password expiry sweep, no overdue PM sweep), hence the always-on signature and the persistent, audited state.
**Trade-offs:** A stopped job is easy to forget: the page shows a red banner while anything is stopped, but nothing else warns. The restart task only exists on installed servers (registered by install / upgrade, removed by uninstall); on a dev PC the restart answers 409 SERVICE_CONTROL_UNAVAILABLE. A restart drops every open request and tablet poll for the seconds it takes.

## 51. Setup asks for the database accounts and the HTTPS certificate; a refused certificate never stops the install (2026-12-04)
**Decision:** A fresh install asks, in the wizard: the database administrator's NAME and password (PostgreSQL superuser; not stored anywhere), the password of the FMS database account `digilog` (kept in `digilog.env`, must differ), the superadmin password (unchanged), optional server NAMES (written into `digilog-addresses.ini` with the LAN IP, so the FMS certificate, `ALLOWED_ORIGINS` and the company-certificate check all cover them), and the HTTPS certificate: the FMS's own, a `.pfx/.p12`, a certificate (`.crt/.cer/.pem/.der`) + key, or a `.p7b/.p7c` + key, each with optional intermediate and root files and a password. Passwords travel only in environment variables (`AddSetupScriptSecret`) that `install.ps1` reads and deletes before any child process starts; psql gets the account password over stdin with statement logging off. The certificate is applied by `set-certificate.ps1 -Yes` only after FMS answers on its own certificate. A certificate that cannot be used (wrong password, no key, names not matching, chain incomplete, …) is a WARNING: FMS keeps its own certificate and Setup says why and how to change it later (Start menu > Change SSL certificate). The wizard pages apply the same rules as the scripts (`installer/setup-rules.iss`, checked against `address-config.ps1` by `installer/test/test-run-setup-script.ps1`). On an upgrade none of these pages is shown.
**Rationale:** Operator 2026-12-04: "in exe only every thing should install ... database super user credentials should be asked ... ssl certificate selection should come in exe ... pfx, crt, key and whatever formats". Answers: "Admin + app account" (both passwords typed), "Continue on built-in" (a bad certificate must not leave a half-installed server). Database name DFMS = `dfms` (PostgreSQL folds names to lower case). Applying the certificate after the health check reuses the exact path the Start menu uses (one checker, one rollback) instead of a second, install-time copy.
**Trade-offs:** The administrator password is not stored, so IT must keep it (Setup says so); losing it means database maintenance needs a password reset through `pg_hba.conf`. Typed passwords are printable ASCII without spaces (they cross a pwfile, stdin and a URL). The live switch (restart on the new certificate, rollback) is verified by tests against a fake API and by the format matrix, not yet by a real Setup run on a clean machine.

## 52. An AHU ON/OFF request is SWITCHED by the user who receives it, not approved (2026-12-05)
**Decision:** The second step of an AHU ON/OFF request is no longer "approve". A user of the configured switch role (`ahu-state-approval.approveRoles`, labelled "Switch Roles") opens the request, from the AHU page's Requests tab or straight from its notification, and clicks **Switch ON** or **Switch OFF** as the request asks; the AHU switches at once. **Reject** stays (reason mandatory), so a request that should not be carried out does not block its AHU for ever (one pending request per AHU). Unchanged: remarks + signature, separation of duties (the requester never switches their own request), the REFUSE / FREEZE policy, "already ON/OFF", a Super Admin's own request switching at once. The stored keys stay (status `APPROVED` read as "Done", `approveRoles`, `AHU_STATE_APPROVE`, `APPROVE_AHU_STATE`, the `AHU_STATE_APPROVED` notification type): only labels change. The decide body takes `SWITCH` (and `APPROVE`, what tablets built before today send). New rows are audited `AHU_STATE_REQUEST_DONE`; `AHU_STATE_APPROVED` stays for the rows written before (21 CFR §11). A request notification opens AHU → Requests (`lib/notification-links.ts`).
**Rationale:** Operator 2026-12-05: "i dont need like approve, once request is received user will open that request and proceed with action". The approval already switched the AHU, so the change is the meaning of the step and its words, not new logic. Defaults stated to the operator (they said "go" without choosing): Reject kept, buttons "Switch ON / Switch OFF"; separation of duties kept because the operator described "other role user" receiving the request. Same pattern as the FCR acknowledgement (12-03): keys kept, labels and audit action new.
**Trade-offs:** Tablets show the old "Approve" button until the APK is rebuilt (the old button still works: the server accepts `APPROVE`). Reports and the audit trail now mix "approved" (rows before 2026-12-05) and "carried out" (after) for the same step. The OQ / SOP documents that describe an AHU approval need the same wording change (done 2026-12-06: OQ TS-06..TS-10 and the SOP; the APK with the new words was built the same day, see #54).

## 53. A filter cleaning request (FCR) is open the moment it is raised: no acknowledge step (2026-12-05)
**Decision:** A raised FCR is stored open (`APPROVED`), what each AHU item covers is frozen in the create transaction, its cleaning is in My Tasks at once and the receiving roles (`fcr-approval.approveRoles`, labelled Receiving Roles) are notified; the notification opens FCR → Requests, where each open item has Clean. The cleaning counts from the request time: `fcrOpenedAt` (`decidedAt ?? requestedAt`) is the one rule for the start gate, progress, completion and My Tasks, and no decision columns are written at create. **Reject** stays (reason mandatory, the requester may reject their own) but only until the cleaning starts (409 `FCR_CLEANING_STARTED`: a running FCR cycle or a cleaned filter); a Reject and a start at the same moment serialise on the request row (Reject `FOR UPDATE`, start `FOR SHARE`), so a running FCR cycle never sits on a rejected request. A Super Admin's request is no longer a special case. A request still PENDING from before 2026-12-05 is opened by "Open for cleaning" (ACKNOWLEDGE / APPROVE, re-auth `APPROVE_FCR`, audit `FCR_ACKNOWLEDGED`); there is no boot step that converts them. Keys kept: `approveRoles`, `FCR_APPROVE`, `APPROVE_FCR`, the `FCR_APPROVED` notification type.
**Rationale:** Operator 2026-12-05: "for fcr also same process" (after #52), then chose "No step: straight to My Tasks" over a "receive" click. The acknowledgement (12-03) was already a formality the requester could do on their own request; the cleaning itself is the signed, audited work. Reject before cleaning starts keeps a wrong request from staying in My Tasks; after a filter is cleaned, rejecting would leave a half-done request whose cleanings are already in the record. Legacy PENDING rows: none on any local database, they can only arrive from a backup, and a boot conversion would be bypassed by the next restore, so the page handles them.
**Trade-offs:** Tablets built before today show "Acknowledge" on open requests (now refused, 409) and cannot reject one until the APK is rebuilt; requesting and cleaning still work. Reports and the audit trail mix "acknowledged" (12-03..12-04) and plain raised requests. The OQ / SOP documents that describe an FCR acknowledgement need updating (done 2026-12-06: OQ TS-06..TS-10 and the SOP; new APK the same day).

## 54. AHU ON/OFF and FCR: the Operator raises the requests, the Shift Officer acts on them (2026-12-06)
**Decision:** Migration `20261206090000_ahu_fcr_operator_requests_shiftofficer_acts` and `prisma/install-baseline.json` set, for the roles OPERATOR and SHIFTOFFICER only: AHU ON/OFF Request roles = OPERATOR, Switch roles = SHIFTOFFICER (`midCleaningOnPolicy` kept, REFUSE when missing); FCR Request roles = OPERATOR, Receive roles = SHIFTOFFICER (both lists set exactly). OPERATOR gets View + Request for AHU and FCR and loses FCR Receive / Reject (`FCR_APPROVE`, `fcr.approve`); SHIFTOFFICER gets View + Switch for AHU and View + Receive for FCR and loses FCR Request (`FCR_REQUEST`, `fcr.request`). `roles.permissions` and the `role_configs` toggles change together (a Roles & Access save rebuilds the one from the other). Both roles get the AHU and FCR menu items and, where they have a tablet list, the `ahu_state` and `fcr` tablet tiles. The e-signature policy asks the Operator for the password on `REQUEST_AHU_STATE` / `REQUEST_FCR` and the Shift Officer on `APPROVE_AHU_STATE` / `REJECT_AHU_STATE` / `APPROVE_FCR` / `REJECT_FCR`; the role that no longer performs an action leaves its row. The baseline is edited to match the migration, not re-exported: the dev database differs from it in unrelated ways (EXPORT_* re-auth for every role, branding version, cleaning reasons). The export allowlist moved to `prisma/install-baseline-allowlist.ts` and gained `fcr-approval` + `ahu-state-approval` (and lost the removed `guest-cleaning-requests`); `install-baseline.test.ts` now fails when the baseline ships a setting the export would drop.
**Rationale:** Operator 2026-12-06: "for now ahu and fcr request will sent by operator and shift officer will take next action, as per that update configuration selection". Answers: "Migration + baseline", "Yes, remove them" (privileges follow the roles), "Web and tablet" (AHU tile too), "Yes, like FCR" (AHU actions ask for the password). The OQ scripts (TS-06..TS-10) and the SOP were written against exactly this setup. fcr-approval was hand-added to the baseline on 2026-12-03 without being on the export allowlist, so the documented re-export would have shipped fresh installs with no FCR roles.
**Trade-offs:** **Not add-only, unlike 20261203160000:** on every installed server, at its next upgrade, it REPLACES the AHU / FCR role lists and TAKES privileges (Shift Officer: FCR request; Operator: FCR receive / reject), whatever that site's Super Admin had chosen; other roles are not touched. Like 20261203160000 it writes no audit-trail row (a migration has no signed-in actor); the change is recorded here, in the CHANGELOG and in git. A signed-in user gets it at the next sign-in (auth cache). A site that wants a different split changes it afterwards on Role Assignments + Roles & Access, which is audited.

## 55. A notification addressed to a role reaches every user of that role (2026-12-06)
**Decision:** The one visibility rule (`modules/notifications/visibility.ts`: `addressedToWhere` + `isVisible`, used by the list, the unread count, mark-all-read, bulk read / unread / delete and the per-row check) shows a user other than ADMIN / SUPER_ADMIN the rows addressed to their username OR to their role (`forRole = user's role`). A missing username still matches nothing. ADMIN and SUPER_ADMIN unchanged; gated types (QNN) unchanged.
**Rationale:** Every workflow that notifies "the approver / receiving role" writes ONE `forRole` row (AHU ON/OFF + FCR requests, stage interlock, PM overdue / review, report review, block change), but the rule let only ADMIN / SUPER_ADMIN see role rows, so those notices reached nobody in a non-admin role. Found 2026-12-06 by the browser check of #54: the Shift Officer never received the Operator's AHU / FCR requests, and the OQ steps "Notifications → Open request" could not pass. Widening the rule fixes every sender at once; fanning each sender out to one row per user would have meant six senders and a user list read at send time.
**Trade-offs:** A role row has one `isRead` flag: when one user of the role marks it read (or deletes it, with NOTIFICATION_DELETE), it is read (or gone) for the role's other users too, as ADMIN role rows always were. Users now see older role notices that had been hidden (demo Shift Officer: 27 → 47 unread).

## 56. The Supervisor replaces filters, on the web and on the tablet (2026-12-07)
**Decision:** Migration `20261207090000_supervisor_replace_filters` and `prisma/install-baseline.json` give the SUPERVISOR role "Replace Filters": `FILTER_REPLACE` (+ `ASSET_READ`, already held) in `roles.permissions` and `filters.replace = true` in `role_configs` (the two change together). Nothing else changes: the Supervisor was already asked for the password on `REPLACE_FILTER`, and the Shift Officer and the Operator already replace. The SOP privilege table now gives web "Filter Replacement Activity" to Supervisor, Shift Officer and Operator, and "Replacement List View" to QA too (no app change: QA already sees that page, where it approves the replacement schedule rows); OQ TS-10 rows 18 / 22 follow, TS-02 gained the Supervisor's web replacement step (6.4) and TS-02 / TS-03 lost their "the Supervisor role has Replace Filters" precondition.
**Rationale:** Operator 2026-12-07, answering the check of the SOP privilege table against the OQ scripts: "Both replace, web + tablet" and "QA keeps it, fix the table". The table (from the Design Specification) gives the Supervisor and the Shift Officer tablet "Replacement Filters" but the web "Filter Replacement Activity" to the Operator only. FMS has ONE privilege for both (one permission, one toggle, one route gate `FILTER_REPLACE`), so "tablet yes, web no" cannot be configured; as installed the Shift Officer replaced on both and the Supervisor on neither, and TS-10 rows 22 / 40 failed for one of them whichever way a tester read them.
**Trade-offs:** Add-only for SUPERVISOR, but on every installed server, at its next upgrade, it re-grants Replace Filters to the Supervisor even where a Super Admin had taken it away. Like #54 it writes no audit-trail row (a migration has no signed-in actor). Three cells of the SOP table now differ from the Design Specification, stated in the SOP's privileges section. A tablet-only replace privilege (the table as written) was offered and not chosen. Not changed and reported: the Operator can open the Retirement List by typing its address (`retirement.view` on, no menu item), which SOP / TS-10 row 23 say it cannot.

## 57. Role privileges and e-signatures set feature by feature from the SOP privilege table (2026-12-07)
**Decision:** Data migration `20261207120000_role_privileges_from_sop_table` and `prisma/install-baseline.json`, generated from ONE target (feature toggles ON per role, menu items, policy-driven e-signature rows), set for ADMIN, SUPERVISOR, MANAGER, QA, SHIFTOFFICER and OPERATOR exactly what the operator answered for every row of the SOP table (web + tablet) and every privilege the table does not list. `roles.permissions` is rebuilt as a Roles & Access save rebuilds it (non-toggle permissions kept, toggle permissions follow the toggles + menu items); the Supervisor's two leftover cleaning-profile grants (`FCP_CREATE`, `FCP_UPDATE`) are removed explicitly. Main changes: Audit Trail view + export for every role but the Operator; the Supervisor gains Edit Filters / Block / Area / AHU and the list exports and loses checklists / cleaning / filter profiles; the Manager gains Update Filter Status, Filter / Retirement / Replacement list exports; QA gains the RFID Track Record and the Filter list export and loses its hidden equipment-group view; the Operator loses its hidden Retirement List view and report exports (keeps View Cleaning Cycles for the tablet Filter Cleaning Record tile). E-signature = every role that has the feature: user management, backup download, filter review / approve / reject, PM review / approve / reject, replacement upload / resubmit / review / approve / reject, replace, retire, equipment groups, edit filters / hierarchy, terminate / bypass, AHU / FCR and every report / list export; NO password on filter create / upload / resubmit, PM upload / New Schedule / resubmit, RFID assign / remove, cleaning start and stage scans, PM task start. The Admin dashboard shows Total Users only; Quality Notifications are seen by Supervisor, Manager, QA and Shift Officer (ADMIN removed); every role exports PDF only (Excel is the Super Admin's).
**Rationale:** Operator 2026-12-07: "refer to the Role Privileges table in the SOP and ask me which permissions are required for each feature for each role ... and for each feature ask whether reauthentication is required". The installed setup had drifted from the table (hidden privileges without menu items, e-signature rows naming roles that cannot perform the action, signatures that differed between roles doing the same action). Answers, in order: `tasks/role-privileges-baseline/2026-12-07/answers.md`, summarised in CHANGELOG 2026-12-07.
**Trade-offs:** NOT add-only: on every installed server, at its next upgrade, it replaces the six roles' toggles, menu items, the listed e-signature rows, the Admin dashboard cards, the QNN roles and the export formats, whatever that site's Super Admin had chosen; SUPER_ADMIN is never touched. Many actions now ask a password of roles that were never asked (exports especially: one more step on every download). Not asked and left as they were: the configuration-page access list (`access-matrix`), configuration / help / block-change e-signature rows, `filters.events`, deletes (Super Admin only). "Terminate cleaning cycle" has no web or tablet screen (Super Admin console / API only), so its answer has no visible effect today. Editing an APPROVED PM visit (`pm.edit_entry`, `EDIT_PM_SCHEDULE`) is left to the "edit approved records" feature (tasks/EDIT-APPROVED-RECORDS-PLAN.md). Like #54 the migration writes no audit-trail row.

## 58. Editing APPROVED records: one setting, Not editable / Editable with re-approval / Editable directly (2026-12-07)
**Decision:** One setting, `approved-record-edit` → `mode` (Configuration → Role Assignments, card "Editing Approved Records", Super Admin), covers approved FILTERS, PM schedule VISITS and replacement schedule ROWS:
- `NOT_EDITABLE`: no Edit on an approved record; the API refuses 409 `APPROVED_RECORD_NOT_EDITABLE` before the signature, for every role including the Super Admin (its Filter Data Management console is not this path).
- `REAPPROVE` (install default and migration default): the page first asks "Already approved … Continue to edit?", then the edit form with a mandatory reason, then the password. The record takes the new values, goes back to the FIRST step a NEW record of its type takes (workflow on → Pending review; workflow off → a PM visit waits for approval, a filter or replacement row is approved at once, so it stays approved), is marked `edited_after_approval` ("Approved record details changed by <user id>", the editor in `submittedByName`) and is audited `APPROVED_RECORD_CHANGED` (before / after, reason, signed). It is NOT in force until approved again by OTHER people through the normal review + approval (segregation of duties unchanged; approval clears the marker): a filter cannot be cleaned, tagged, retired or replaced (`assertFilterOperable`, unchanged) but STILL COUNTS for its AHU (operator 2026-12-07, "Keep counting it": `COUNTED_FILTER_WHERE` = approved OR `edited_after_approval`, so the other filters' work never completes a PM visit, replacement row, FCR item or the AHU check without it; the AHU check skips its cycle details instead of throwing; migration `20261207140000_filter_in_service_since` keeps its first time in service, `in_service_since`, which the slot rule uses before `approved_at`, so re-approval never makes it a filter added later); a PM visit leaves My Tasks, the missed-PM check and the sweep (`PM_ENTRY_IN_FORCE`, unchanged); a replacement row leaves the tablet tasks, the credit and the cleaning block (`approvalStatus: 'APPROVED'` everywhere). A Super Admin's own edit goes live at once (Super Admin own work, operator decision 2026-10-24), recorded `superAdminExemptGates` `PM_REVIEW` / `REPLACEMENT_REVIEW` / `FILTER_REVIEW`; a filter edit that changes nothing stays approved.
- `DIRECT`: updated at once, stays approved; still signed and audited. Every change to an approved record writes `APPROVED_RECORD_CHANGED` in every mode (a filter also keeps its ordinary `ASSET_UPDATED` row with before / after).
- Never editable, whatever the mode (409 `APPROVED_RECORD_WORK_DONE` "This record cannot be edited: work has already been done on it (…)", before the signature): a filter with a cleaning cycle in progress (an AHU that is ON is refused by the existing `AHU_RUNNING` gate); a PM visit written off, executed or with any member filter cleaned in its window (`settlePmVisits`); a replacement row with `qtyReplaced > 0` or any execution.
- Editors: the configured UPLOAD roles of each workflow (`filter-approval` / `pm-schedule-approval` / `replacement-schedule-approval` `uploadRole`; blank = any role with the route's permission) plus the route permission: `FILTER_EDIT`/`ASSET_UPDATE` (`PUT /api/hierarchy/filters/:id`), `PM_EDIT_ENTRY` (`PUT /api/pm-schedules/entries/:id/edit`), `REPLACEMENT_SCHEDULE_UPLOAD` (NEW `PUT /api/replacement-schedules/entries/:id/edit`). Password rows: `EDIT_FILTER`, `EDIT_PM_SCHEDULE`, NEW `EDIT_REPLACEMENT_ENTRY` (re-auth 140→141). Migration `20261207130000_edit_approved_records`: the three `edited_after_approval` columns, the setting row (REAPPROVE, only where missing), `pm.edit_entry` + `PM_EDIT_ENTRY` for SUPERVISOR and SHIFTOFFICER (deferred from #57), and both password rows set to [SUPERVISOR, SHIFTOFFICER] (existing roles only; SUPER_ADMIN kept where stored).
**Rationale:** Operator 2026-12-07: "approved records should not be editable, this should give as configuration like options: Not editable, editable, none. If editable … it should send request again like 'Approved record details changed by <user id>', and manager review or reject and next QA approve or reject … first show like this is already approved and confirm … enter reason for change … if none then without any popup or request it will directly updated". Answers: all three record types; one setting; pending = not in force; default Editable with re-approval; editors = upload roles; password on the edit; filters out of service while pending; block edits when work has been done; workflow off = the steps of a new record. Plan + answers: `tasks/EDIT-APPROVED-RECORDS-PLAN.md`.
**Trade-offs:** Under the default REAPPROVE, a PM visit's date change no longer keeps the old date in force while it waits (the 2026-08 `pendingPlannedDate` staging, QA only); changes staged before this migration still finish the old way (`approveEntries` honours `pendingPlannedDate`). A filter edit takes the filter out of service until two other people approve it; an approved filter used to be edited directly. Replacement rows gained an edit they never had. The replacement edit uses the UPLOAD permission, not a new `replacement_schedule.edit_entry` privilege as the plan first proposed: the operator's answer was "the upload roles", and a separate toggle would have been one more privilege to keep equal to upload on every role. The marker is set only under REAPPROVE (DIRECT leaves the record approved, so there is nothing to wait for; the audit row carries the change). Exports do not print the marker. Because an edited filter keeps counting while it cannot be cleaned, its AHU's open PM visit / replacement row / FCR item / AHU completion wait for the re-approval, and a PM visit can go overdue meanwhile (the operator's choice over recording work done without that filter). Its cleaning and replacement are refused (`FILTER_NOT_APPROVED`) where My Tasks or the tablet list it. Guard: `pm-schedules/__tests__/edited-filter-still-counted.e2e.test.ts` (fails on the old rule).

## 59. Backups in D:\FMS-backups (7 days), a server copy of every downloaded report in D:\FMS-reports (2026-12-08)
> **Backups half reversed 2026-12-14 (#72):** the approved OQ script TS-01 12.12 says C:\ProgramData\DigiLog\backups,
> 14 days; the app does that again. The report copies in D:\FMS-reports are unchanged.
**Decision:**
- A fresh install keeps the database backups in `D:\FMS-backups` and report copies in `D:\FMS-reports` (`BACKUP_DIR` / `REPORT_COPY_DIR` in `digilog.env`, `scripts/data-folders.ps1`). Setup (`DigiLog.iss` `InitializeSetup`) and `install.ps1` STOP a fresh install when D: is missing or is not a local fixed disk (the backup task and the API run as SYSTEM, which sees no mapped drive). An upgrade adds the keys and falls back to `<DataRoot>\backups` / `<DataRoot>\reports` with a WARN. Both folders are locked to SYSTEM + Administrators (`Protect-DigilogPath`, `(OI)(CI)`), and uninstall never removes them.
- Nightly backups: the newest **7 dates that have a backup** are kept (`backup-retention.ps1`); the 8th day's backup removes the oldest day's file, only after the new dump was written and checked. `pre-upgrade-*` / `pre-restore-*` are never pruned. `LAST-BACKUP-STATUS.txt` ("FMS database backup", Result OK / FAIL, Timestamp, File, Size, Detail) is rewritten on every run.
- Report copies: the browser saves the file, then sends the SAME Blob to the server (`downloadReportFile`, `lib/report-copy.ts` web + API). `POST /api/audit/report-copy` takes it only against the export the user just signed: the `REPORT_GENERATED` row id (`exportId`, now returned by `/report-export-log`), same user and session, at most 15 minutes old, bytes of the format that row signed. The server picks the folder (the report type) and the file name; write-once; copies are never deleted. A failed copy never takes the user's file: the page warns "Server copy not saved" and the API logs the reason (paths in the log only, never in the answer).
**Rationale:** Operator 2026-12-08: "change path as D:FMS-backups and whatever reports are downloaded then one backup copy should save in D:FMS-reports"; "7 days, if 8th day comes remove last old file"; copy failure "Allow with a warning"; "reports should save in each type of report folder only … store all copies not only 7 days"; a status text file in the backups folder, OK or FAIL.
**Trade-offs:**
- **Review copies are unbound.** A report-review download writes no audit row, so `POST /api/report-reviews/:id/copy` has no ticket: any party to the review may send any PDF (≤100 MB) for it, as often as they like, and each is kept. Tying it would mean an audit row (and so an e-signature decision) per review download, which the operator has not been asked. No rate limit was added (only three exist, by operator decision).
- **Tablet APKs built before this change send no copy** (the web bundle is inside the APK); a new APK is needed. An offline download never gets a copy (there is no export row to bind it to; the offline warning says so).
- Both folders open for Windows administrators only — including `LAST-BACKUP-STATUS.txt`.
- A copy that failed is not retried; the error log is the record. D: filling up stops copies and backups alike; nothing deletes report copies.

## 60. Security audit: four HIGH findings fixed (AUTH-01, DB-01 part 1, AZ-01, AZ-02) (2026-12-10)
**Decision:**
- **AUTH-01, the 3-strike lock:** a failed login is ONE atomic increment (`authRepository.incrementFailedLoginAttempts`), and the lock is a conditional update (`lockAccountIfNotLocked`: only while the account is not already LOCKED). Wrong passwords sent in parallel lock the account at the configured count. Exactly one of them writes `ACCOUNT_LOCKED` and the notices. Before this, the count was read, increased and written back, so parallel requests read the same count: in the audit, 30 wrong passwords sent at once left the account open with 1 strike. Guard: `e2e/auth01-parallel-lockout.test.ts`.
- **DB-01 part 1, the full dump** (REVERSED 2026-12-14, #72: the approved OQ script TS-01 12.1 offers the Admin DUMP; accepted risk): `GET /api/backup/export?format=dump` (pg_dump, which holds the stored password hashes) is SUPER_ADMIN only. Anyone else gets 403 `BACKUP_DUMP_SUPER_ADMIN_ONLY` before the signature (`backupService.assertCanExportDump`). The Backup page offers the DUMP card only to a Super Admin. When the configured default is dump, everyone else starts on JSON. Its Restore box offers another role only `.json` / `.bak`, the only files the server lets it restore (a pre-existing rule the hint did not show). JSON / BAK / SQL / CSV already put `__BACKUP_STRIPPED__` in place of every stored hash; an e2e test now holds that.
- **AZ-01, the generic filter edit:** `PUT /api/assets/instances/:id` refuses a FILTER with 409 `USE_FILTER_EDIT`. The refusal comes before the AHU check and the signature, for every role. A filter is edited through `PUT /api/hierarchy/filters/:id`, which applies the approved-record rule (#58), the upload role, the cleaning-in-progress refusal and `APPROVED_RECORD_CHANGED`. Before this, a Supervisor or Shift Officer could rename an approved filter through the generic route, and it stayed APPROVED. No screen sends a filter there: the web uses that route for Block / Area / AHU only, and the tablet runs the same code.
- **AZ-02, the PM schedule new version:** `PUT /api/pm-schedules/:id` now only ADDS visits and removes visits with no evidence.
  - A date already on the schedule must be sent exactly as stored (month, tolerance, notes), whatever its status. Otherwise 409 `PM_VISIT_CHANGE_NOT_ALLOWED`, before the signature.
  - A new date needs the upload role and enters the approval workflow (`submissionApprovalFields`).
  - Only the ACTIVE version can be replaced (409 `PM_SCHEDULE_NOT_ACTIVE`; from an archived id it used to create a second version).
  - The check runs again inside the transaction, on the visit rows locked `FOR UPDATE` (the upload-role check included), and stored visits are written back from the locked row.
  - The audit row lists the added and removed visits, and `moved`: the deviation numbers, execution count and cleaning-cycle count re-pointed to the new version (present only when something moved).
  - Evidence that blocks a removal now also covers a visit approved and then edited (`editedAfterApproval`) and a visit with a deviation.
  - A carried visit's deviation and cleaning-cycle link move to the new version, like its executions. A deviation left on the archived visit made the next sweep open a SECOND deviation for the same visit (found while fixing AZ-02; guard in `e2e/pm-schedules-crud-routes.test.ts`).

**Rationale:** Operator 2026-12-10: "go ahead and fix 2, 3, 5 and 6". These are four of the six HIGH findings in `docs/production-readiness/2026-12-10-security-audit/00-AUDIT-REPORT.md`. G-01 (LAN lockout) and LOG-11 (back-dated cleaning) wait on operator decisions.

**Trade-offs:**
- **The Admin role loses the dump format.** #57 / the install baseline give ADMIN `BACKUP_EXPORT`; an Admin now gets JSON / BAK / SQL / CSV only. A dump for pgAdmin needs a Super Admin. A fresh install's default format is already JSON.
- **Moving a filter to another AHU is Super Admin only** (Filter Data Management console). The typed filter edit has no AHU field, and the generic route no longer takes filters.
- **The PM PUT cannot change a visit at all.** Use Edit for an approved visit, Resubmit for a rejected one, and the reviewer's Modify for one awaiting review. A visit awaiting approval (PENDING / PENDING_APPROVAL) is approved or rejected first. No screen used this route.
- **Still open:**
  - DB-01 part 2: SMTP / LDAP / SMS / OAuth settings in `system_config` are still in an Admin's JSON / BAK / SQL / CSV backup.
  - SEC-06, per-kind part: the generic route still accepts any of `ASSET_UPDATE` / `FILTER_EDIT` / `FILTER_HIERARCHY_EDIT` for a Block, Area or AHU.
  - A race that predates this change: the PM writers take no row locks. An approval, or Add a visit, that commits in the same instant as a schedule PUT can land on the archived version.

## 61. Security audit: nine MEDIUM findings fixed, one by operator decision (group 1) (2026-12-10)
**Decision:**
- **AZ-03, an encoded path skipped sign-in:** the auth hook also judges the route the router MATCHED (`routeOptions.url`), not only the raw URL. The router decodes the path, so `GET /%61pi/ahu-state/running-map` IS `/api/ahu-state/running-map`. Its raw URL does not start with `/api`, though, so every GET without a route-level permission answered with no user. Guard: `e2e/az03-encoded-path-auth.test.ts`.
- **INJ-05, IPv4-mapped IPv6 passed the outbound guard:** `lib/ssrf.ts` judges a destination with Node's `net.BlockList`, whose IPv4 rules also match the mapped form (`::ffff:127.0.0.1`, `::ffff:7f00:1`). This covers the HTTP guard (instruments, SMS, OAuth) and the LDAP / SMTP host check. The long form `0:0:0:0:0:0:0:1` is refused too. Guards: `lib/ssrf.test.ts`, `equipment-groups/__tests__/ssrf-mapped-loopback.e2e.test.ts`.
- **INJ-02, the report copy read its file before the ticket:** `POST /api/audit/report-copy` and `POST /api/report-reviews/:id/copy` read the form fields first, then check the export ticket / review, and read the file only after that (`withReportCopyUpload`). A refused upload is drained, never held in memory. The copy drive keeps 2 GB free for the backups: past that, 503 `REPORT_COPY_DISK_LOW` (`REPORT_COPY_MIN_FREE_BYTES`). The user still gets their file, with the "Server copy not saved" warning (#59).
- **FE-02, the e-mail / SMS settings API was open to CONFIG_*:** nine routes under `/api/notification-settings` are SUPER_ADMIN only, like their pages: `GET` / `PUT /email`, `POST /email/test`, the three `GET /email/oauth2/*` steps a signed-in user calls, `GET` / `PUT /sms` and `POST /sms/test`. Before this, an Admin could read the SMS gateway URL and template (gateways put their key there), or point SMTP at its own host, where `/email/test` then delivered the stored password. Templates and delivery logs keep CONFIG_*, because the Notification Rules page uses them.
- **G-04 part 1, public requests look verified:** a request sent from the sign-in page without signing in shows "Identity not verified" in the Admin Requests list and in its details. The admins' notification says so too. Only `manualEntry === true` (typed in by an administrator) counts as verified, and an unknown value is treated as public.
- **DB-04, the record of a deletion:** every deletion record keeps a FULL copy of each deleted row (`deletedRowCopy`, `lib/audit-redaction.ts`, `copyVersion: 2`): every column, the checksum, previous checksum, chain position and the redaction columns included. The copy is read from the row LOCKED in the transaction (chain lock, then `FOR UPDATE`). This applies to `DELETE /api/audit/:id`, `POST /api/audit/bulk-delete` and the console's replacement-record delete. **Operator decision 2026-12-10: "Super Admin deletes everything".** The refusal half of DB-04 was NOT built: a Super Admin may also delete the record of an earlier change to the audit trail. The copy inside it survives, nested in the new deletion record.
- **DB-05, the exact audit count:** `GET /api/audit?exactTotal=true` is for SUPER_ADMIN and roles with `AUDIT_EXPORT` (403 `EXACT_TOTAL_EXPORT_ONLY`; the capped list stays open to every reader). The exact count now runs under the normal 30 s statement limit; it used to lift the limit.
- **DB-07, verify-chain read the whole trail at once:** the verifier reads 5,000 chain positions per query (`VERIFY_WINDOW_POSITIONS`), jumps over runs of deleted positions, and keeps no window once checked. It runs under the normal limits. On the one-year copy (`digilog_perf`, read only): 7,407,660 rows in 268 s, peak 323 MB, intact. The old single read was about 8 GB. Guard: `lib/__tests__/audit-chain-walk.coverage.test.ts` "DB-07".
  - A row redacted WHILE the walk runs (it takes minutes) sits in a window not read yet, with its record at the head, written after the redaction records were read. The walk then reads the newest record's position (index-backed, about 1 ms) and reads the records again when a newer one exists; without that it reported the redaction as unrecorded tampering (found in review; the old single read was safe because it read the records after the rows).
  - Found while doing this: a row with NO chain position (the column allows NULL) was never verified, by the old read or the new one. The app always takes the sequence, but a JSON backup from before chain positions (2026-05-04) restores its rows without one (`jsonb_populate_recordset` writes NULL for a missing column), and a database-level actor could insert one. A whole-trail check now reports each as `UNCHAINED_ROW` (up to 1,000 listed, then one summary), **informational: it does not flip `intact`**, because a restored old backup is not tampering. Whether it should count is an open operator decision. Ranged checks (the restore script's) never report it. Neither `digilog_test_db` nor the one-year copy has any such row.
- **DB-08 part 1, a refused write used up a chain position:** `chain_position` comes from a sequence, and an audit row rolled back keeps its number used. verify-chain then reported "interior row deletion detected", though nothing was deleted. Every write that can still fail now comes BEFORE its audit row, at 16 sites:
  - the console: retirement edit / delete, unretire, replacement edit, generic delete, cleaning-cycle delete;
  - the RFID Track Record edit and the Audit Trail edit (`PUT /api/audit/:id`);
  - two dashboard deletes, the notification log and template deletes, and two user-group deletes;
  - the RFID tag assign and the Block / Area / AHU delete.

  An edit of an `audit_trail` row takes the chain lock first, then edits the row, then writes its record (F-24 order). The record of a console delete is the row the delete returned. Guards: `lib/__tests__/audit-row-last.test.ts` (syntax tree of every non-test file) and `e2e/db08-refused-delete-no-chain-gap.test.ts`.

**Rationale:** Operator 2026-12-10: "start with medium things one by one", then "fix". These are group 1 (no decision needed) of the MEDIUM findings in `docs/production-readiness/2026-12-10-security-audit/00-AUDIT-REPORT.md`. DB-04's refusal half was an operator decision.

**Trade-offs / accepted risks:**
- **DB-04:** a deletion record can itself be deleted (operator decision). A payload copied into a deletion record cannot be redacted, because records of audit changes are never redacted. To remove sensitive data, redact the row first, then delete it. The guest-request purge keeps its short record (#48).
- **DB-05:** an exporter's exact count over a very long range can answer 503 `QUERY_TIMEOUT`. Narrow the date range.
- **DB-07:** the anomaly list has no cap by default, so memory grows with the number of anomalies (not rows). A changed or lost `AUDIT_CHAIN_KEY` on a keyed chain would make every v3 row one.
- **DB-08:** kept on purpose (the guard's allowlist):
  - the four audit-row deletes: their record must link to the row it deletes, or deleting the newest row would look like an unused number. Nothing references `audit_trail`, and the rows are locked first, so they cannot be refused for dependants;
  - the pipeline bypass and stage approval: their audit rows record the order of events.

  A failure at COMMIT, or in the pipeline after those rows, can still use up a number. Numbers already used on existing databases stay as gaps. Only gap-free positions assigned under the chain lock (DB-08 part 2, an open operator decision) close it fully. The verifier was deliberately NOT taught to excuse a gap whose neighbours still link: deleting the newest row leaves exactly that shape.
- **FE-02:** an Admin no longer sees or edits the e-mail and SMS settings.
- **INJ-02:** a VALID ticket can still send up to 100 MB per file part, held in memory.
- **G-04 part 1** is a label only. Part 2 (requests that change a role need a signed-in requester) waits on the operator, with the other group 2 findings.

## 62. Security audit: the remaining MEDIUM findings (group 2) (2026-12-10)
**Decision (operator answers 2026-12-10):**
- **G-03, the public user lookup:** 10 requests a minute per address (`USER_LOOKUP_RATE_LIMIT`, `modules/admin-requests/routes.ts`, keyed by `rateLimitKeyGenerator`). It is the FOURTH rate limit, beside login (100), `/verify` (50) and `/change-password` (50); `lib/__tests__/rate-limit-policy.test.ts` holds four.
- **DB-08 part 2, chain positions without gaps:** an audit row takes its position from the one-row `audit_chain_head` (`next_audit_chain_position()`, in the caller's transaction: `auditLog` and the column default), so a rolled-back audit row gives its number back. Every restore sets the head from the restored trail (`resyncSequencesAfterRestore`); the table is not backed up (`EXCLUDED_TABLES`). Migration `20261210090000_audit_chain_head_and_no_truncate`, model `AuditChainHead` (65 → 66).
- **DB-02, emptying the audit trail:** trigger `audit_trail_no_truncate` refuses TRUNCATE, as `audit_trail_no_delete` refuses DELETE (same migration; restores disable it for their own transaction). verify-chain also reports `CHAIN_START_MISSING` (a keyed chain must start at `AUDIT_CHAIN_KEYED_FROM`) and `CHAIN_TAIL_MISSING` (the trail ends below `audit_chain_head`), so a trail cut at either end no longer verifies. The SQL backup script raises the counter; the restore helper runs both checks.
- **AUTH-03 + DB-11, User IDs that differ only in case:** one rule, `lib/username.ts`: `lower(username) = lower(typed)`, the exact spelling first, nothing when two accounts match. Login, forgot password, admin requests, the public lookup and user create all use it. Unique index `users_username_lower_key` and partial `users_ldap_dn_lower_key` (migration `20261210091000_username_case_insensitive`; it RAISEs naming any clash, and `upgrade.ps1` checks for clashes before its backup, so an upgrade stops before it changes anything). LDAP just-in-time provisioning refuses a second account for one directory entry (409 `LDAP_ACCOUNT_EXISTS`, the login answers 401). A JSON/BAK restore refuses a backup holding clashing IDs before it touches anything (400 `BACKUP_USER_ID_CLASH`, not overridable by `force`); a pg_dump restore re-applies this round's guards (`backup/schema-guards.ts`).
  - Found on the way: six lookups used `equals` + `mode: 'insensitive'`, which Prisma sends as an UNESCAPED `ILIKE`, so `_` and `%` in a name matched any character. One of them could release ANOTHER retired filter's RFID tag. Now `in: [x]` (exact).
- **DB-06, very large audit / debug-trace pages:** no cap (operator: "send in pieces, no cap"). A page above 1,000 rows is read and sent in pieces of 1,000 (`lib/page-pieces.ts`): the first piece and the count are read before any byte goes out, so a failure there is a normal 503; the rest follow by Prisma cursor on `id` under the list's own sort (`[column, chain_position, id]`). One row schema serves both deliveries. Checked on a quiet test database: the pieces equal one read for all 24 sort / direction / offset cases, NULL users and roles included.
- **INF-01 / INF-02 / INF-03, Setup trusts no folder it did not make** (`scripts/secure-paths.ps1`, `install.ps1`, `upgrade.ps1`, `data-folders.ps1`, `set-certificate.ps1`):
  - Any Windows user may create a folder under `C:\ProgramData` or at the root of `D:\` before FMS is installed, and stays its OWNER, who can always give themselves access again. The lock now refuses a junction or symbolic link at or inside the path BEFORE any icacls call (`icacls /T` follows them), then makes Administrators the owner, then sets the permissions. No `/C`: a file that cannot be changed is a failure.
  - A FIRST install (no `config\digilog.env`) refuses a data root that holds a link, or any file in `config`, `db`, `certs` or `custom-cert` ("already holds files FMS did not make"; nothing is changed), then takes the whole data root over: owner Administrators, everything inside reset to inherit, and the root back to what Setup's `[Dirs]` gives it (`C:\ProgramData`'s own entries plus SERVICE modify). Its `config` lock and its two `D:\` folders are REQUIRED: a failure stops Setup.
  - The program folder, when it is outside Program Files, is locked: SYSTEM and Administrators full, Users read and run (`Protect-DigilogProgramFolder`). Under Program Files Windows already protects it.
  - The database folder (the files and PostgreSQL's own log) is locked after provisioning and before the service starts; every upgrade locks `config`, both private keys, `db` and the program folder again (warnings, never a stop).
  - The certificate tool locks `custom-cert` itself (owner first) and names its work folder `<time>-<8 random hex>`, which nobody can create in advance.
- **FE-01, the tablet's server address:** https only. `normalizeServerUrl` refuses `http://` ("The tablet connects only over https"); `getApiBase` ignores an http address from ANY source (saved, window, baked), so the tablet opens the Server Address screen instead of falling through to http; the network search only searches from and checks https addresses. The APK refuses cleartext itself (`network_security_config.xml`, `usesCleartextTraffic="false"`) and allows no http content inside the app (`MIXED_CONTENT_NEVER_ALLOW`, `allowMixedContent: false`). The tablet login shows the server it signs in to ("Server: https://…").
- **INF-04, the tablet app is a RELEASE build:** until now every APK was a debug build signed with this PC's Android debug key: debuggable, so with brief USB access `adb run-as` read the signed-in session and the offline queue. Now:
  - `assembleRelease`, `debuggable false`, signed with a NEW FMS release key kept OUTSIDE the repo and outside OneDrive (`%USERPROFILE%\fms-signing`: `fms-release.jks` + `fms-release.properties`, locked to this account, Administrators and SYSTEM; or the file named by `FMS_SIGNING_PROPERTIES`). A release build without the key stops with a clear message (`app/build.gradle`).
  - `allowBackup="false"`, `fullBackupContent="false"` and `data_extraction_rules.xml` (Android 12+ device-to-device transfer and cloud backup exclude everything).
  - WebView debugging (chrome://inspect) is OFF, also in a debug build, unless a developer sets `FMS_WEBVIEW_DEBUG=1` for `npx cap copy`.
  - `scripts/build-apk.ps1` builds the general APK (refuses a baked `VITE_API_URL`, vite build, cap copy, Gradle outside OneDrive) and `scripts/apk-checks.ps1` checks the BUILT file: not debuggable, no backup, no transfer, no cleartext, no mixed content, no WebView debugging, a verifying signature that is not the debug key. `build-site-apk.ps1` builds release too, refuses a base APK that fails those checks, and requires the site APK to carry the base APK's key.
  - Release key SHA-256 (certificate, public): `0c477238f9d60e5d6e0269ea3ea19998c7bef294e44bd5f8370e11523fba36a4`.

**Rationale:** Operator 2026-12-10: "fix remaining medium groups also", with the answers above (G-03 10/min; DB-06 send in pieces, no cap; DB-08 part 2 yes; tablet "Both": one release APK with the server-address fix, the one-time reinstall per tablet scheduled by the operator). DB-02, AUTH-03 / DB-11 and INF-01/02/03 needed no decision.

**Trade-offs / accepted risks:**
- **G-10** (operator): the 4-character password minimum stays.
- **G-04 part 2** (operator): a request from the sign-in page that changes a role is only LABELLED "Identity not verified" (#61); no signed-in requester is required.
- **DB-03** (operator): a separate project, later.
- **G-03:** users behind one shared address (one NAT) share the 10 lookups a minute.
- **DB-06:** a page is not a snapshot. A hard delete of the row a piece ended on (only a Super Admin deletes audit rows) ends the page early: the rows after it are not sent, though the total counts them. A failure part-way through leaves the client an incomplete JSON answer; the failure is logged (`database` channel).
- **AUTH-03:** an older pg_dump archive restores an older schema (without these indexes); `schema-guards.ts` re-applies them and a clash there is reported. Whether an archive from an older version should be refused outright is an open operator decision.
- **INF-01/02/03:**
  - NOT proven on this PC (the session is not elevated): the owner change itself, and PostgreSQL (running as SYSTEM) starting on a locked `db\`. Prove both on the first elevated install (the laptop).
  - **INF-01(c):** a planted `C:\ProgramData\DigiLog\config\digilog.env` sent Setup down the UPGRADE path, which trusts the existing folder. **Closed by #63** (an HKLM install record).
  - Hard links are not detected. Extra files planted in the program folder are not removed by an upgrade. `logs\` and `uploads\` (INF-08) are not locked. `icacls /T` over a large program folder is slow (only outside Program Files).
- **FE-01** was half fixed here. Another https server with a certificate the tablet trusts (system, user-installed or built-in authority) still received the passwords. **#63:** a SITE APK now trusts only its site; the general APK is unchanged.
- **INF-04:**
  - The FIRST release APK cannot install over the debug-signed app. Each tablet, Granules included: wait for "Data Synced", uninstall, install the new APK, enter the Server Address again. Work not yet synced is LOST by the uninstall. Site APKs must be rebuilt from the release base.
  - **Back up `%USERPROFILE%\fms-signing` (key + password) somewhere only trusted people can open.** Lose it and no installed tablet can ever be updated again.
  - Not chosen, could be offered: APK signature scheme v3 key rotation (`apksigner rotate`) lets the new key update the old app without an uninstall, on Android 9+ only (the app supports Android 7+), and keeps the debug key in the lineage.
  - Developers: http live reload in the WebView no longer works (cleartext refused); WebView debugging needs `FMS_WEBVIEW_DEBUG=1` at `cap copy`, never for a tablet.

## 63. Security audit: INF-01(c) and the second half of FE-01 closed (2026-12-10)
**Decision (operator 2026-12-10, "fix the open ones also"; FE-01 answer "Site APK trusts only its site"):**
- **INF-01(c), a planted settings file no longer makes Setup upgrade.** A kept `config\digilog.env` counts as FMS's own only when Windows records that FMS was installed with that data root, in a place only an Administrator can write: `HKLM\SOFTWARE\Controlytics\FMS`, value `DataRoot` (64-bit view), or, for an install made before this record existed, Setup's own uninstall entry (`…\Uninstall\{8F3B2C71-1A4D-4E9A-9C2B-DIGILOG000001}_is1`, 64- or 32-bit view). One rule twice: `Test-DigilogInstallRecord` (`scripts/secure-paths.ps1`) and `FmsInstallRecordedFor` (`installer/setup-rules.iss`), held equal by `installer/test/test-run-setup-script.ps1`.
  - Setup refuses in `PrepareToInstall`, FIRST (before the incomplete-install marker, the VC++ runtime and any copy): "The folder … holds FMS settings, but Windows has no record that FMS was ever installed on this computer … If FMS was never installed here, delete the folder … If it was, delete nothing and contact Controlytics support."
  - `upgrade.ps1` refuses before it reads `digilog.env` and before it registers any service (it registers DigiLogDB / DigiLogAPI when they are missing, which is how the planted file became code running as SYSTEM), dry run included.
  - `install.ps1` refuses a `digilog.env` it did not write (one planted while Setup copies), on its OWN record only: Setup's uninstall entry exists from the middle of a first install on.
  - The record is written when a first install COMPLETES and on every upgrade (a failure is a WARN: the uninstall entry still finds that install). Uninstall keeps it, like the data root, so Setup over kept data is still an upgrade.
- **Found while testing INF-01: the lock kept a permission set by hand.** `icacls /inheritance:r` + `/grant:r` replaces only the entries of the accounts it names, so an entry the folder's maker had added ("Everyone: read" on a pre-created `D:\FMS-backups`) survived every lock. Every lock now goes through ONE helper, `Set-DigilogLockedAcl`, in an order that keeps the path closed at every moment: (1) `/inheritance:r /grant:r` on the path FIRST; (2) every other entry set on the path itself (another account, or any deny) removed and the result read back; (3) for a folder, its CONTENTS `/reset /T`, so they inherit only the locked folder's entries. Never `/reset` on the path itself: a reset turns inheritance back on, and for that moment a locked `digilog.env`, `db\` or private key would carry its parent's "Users: read" (a first version did; caught in review the same day). Removing the other explicit entries takes nothing FMS needs: DigiLogDB (`pg_ctl register` without `-U`) and DigiLogAPI (WinSW without `<serviceaccount>`) run as LocalSystem, and the one other grant FMS makes (SERVICE modify, `install.ps1`) is on the data ROOT, never on a locked path. `Protect-DigilogPath`, `Protect-DigilogProgramFolder` and the certificate tool's `Protect-Folder` use it; a test holds every `/inheritance:r` in `scripts\*.ps1` inside it.
- **FE-01 second half, a site APK trusts only its site.** `scripts/build-site-apk.ps1` swaps `apps/android/site-apk/network_security_config.xml` (one trust anchor, `@raw/rootca`; no `system`, no `user`; https only) into the build beside the site's authority, and puts both general files back in `finally`. `scripts/apk-checks.ps1 -SiteOnlyTrust` checks the BUILT file: one trust list naming exactly raw/rootca. A PUBLIC authority is refused (`scripts/is-public-root.mjs`: a public root matched by public key against Node's list of public roots, which is close to Android's, or an authority issued directly by one, matched by its issuer's name): with one, the APK would accept every server that authority certifies, not only the site. `scripts/build-apk.ps1` refuses to build the general APK while a site's authority or the site-only network rules are still in the Android project (a site build killed mid-Gradle): Setup.exe would ship one site's trust to every customer.
  - Found on the way: the site build's proof looked for `res/raw/rootca.pem`, a name a RELEASE build shortens (`res/Kx.pem`), so every site build since INF-04 failed at the proof. Both files are now found through each APK's resource table (`RootCaFile`, `NscFile` from the checker). Gradle's copy of a site APK is deleted whether the build passed or not.

**Rationale:** INF-01(c) let any Windows user on the server turn a file they created into code running as SYSTEM at the next Setup. FE-01's second half let any https server certified by an authority the tablet trusts (Android's public list, or one installed on the tablet) collect the passwords typed at sign-in and at every signature.

**Trade-offs / accepted risks:**
- **INF-01(c):**
  - An install from before this change that was UNINSTALLED with its data kept has neither the record nor the uninstall entry: Setup over that data root is refused. Support adds the record by hand after checking the folder is FMS's own: `reg add "HKLM\SOFTWARE\Controlytics\FMS" /v DataRoot /t REG_SZ /d "C:\ProgramData\DigiLog" /f /reg:64`.
  - A data root deleted BY HAND leaves the record: a later planted `digilog.env` at that path would be trusted. Delete the key too (`reg delete "HKLM\SOFTWARE\Controlytics\FMS" /f /reg:64`). The `Remove-FMS-Completely.bat` wipe tool (kept outside the repo, in the operator's Downloads) removes it since 2026-12-10.
  - A handle opened on the folder BEFORE the lock keeps the access it was opened with (Windows checks permissions at open time). Hard links are still not detected. `logs\` and `uploads\` (INF-08, LOW) are still not locked. A first install can still pick up OTHER files planted in `config\` while Setup copies (only `digilog.env` is checked there).
  - NOT proven elevated on this PC: the owner change, the record write in HKLM, and Setup's refusal screen. Prove on the first elevated install (the laptop).
- **FE-01:**
  - Only SITE APKs trust only their site. The general `DigiLog-FilterOps.apk` (and Setup.exe, which bundles it) still trusts Android's public authorities and a user-installed one, by design: it is the APK for a site whose server certificate comes from a public authority or whose authority is installed on each tablet.
  - A site whose authority changes (a fresh install, expiry, IT moving the server to another authority) needs a new site APK; until it is installed, its tablets cannot reach the server.
  - An authority two or more levels below a public root (issued by a public INTERMEDIATE) is not recognised as public: Node ships roots only.
  - Not tried on a tablet: that Android refuses a server certified by another authority is the platform's documented behaviour for these rules, and the built file was read back (one trust anchor, the site's).
  - **Granules:** its server is reported to serve a public GlobalSign certificate (`*.granulesindia.com`), while `FMS-Granules.apk` carries the site's own "FMS Granules CA". A site-only Granules APK built from that CA would refuse the GlobalSign server, and a GlobalSign root is refused by the build. Operator decision: serve the FMS Granules CA certificate, or use the general APK there.
  - Existing site APKs (`dist\site-apks\FMS-DevPC.apk`, `FMS-Granules.apk`) were built before this change: they still trust `system` + `user`. Rebuild them to get the protection.

## 64. Security audit: the LOW findings that need no decision (2026-12-11)
**Decision (operator 2026-12-11, "start fixing"):** the 21 LOW findings with no open question, fixed one at a time, each with a test that fails on the old code. The operator decides the rest later: AUTH-02 (its Enable part), INF-05, INF-06, INF-07, INF-10, DB-10, DB-12, G-09, LOG-05's rows for unknown User IDs, and FE-06's second half.
- **Logs (LOG-02, LOG-01).**
  - LOG-02: a log line escapes control characters (C0 except TAB, DEL, C1, U+2028/2029) in values, JSON values, message lines, an error's message + stack and the label (`lib/log-format.ts`). The login route logs at most 100 characters of the typed User ID.
  - LOG-01: Prisma's own error text is never logged, because it can hold the values a request sent (confirmed live: a refused value was copied into `[prisma]` lines). The logger's `err` serializer (`lib/prisma-error-log.ts`, ONE place for every module) prints the class, P-code, `prisma.x.y()`, source location, argument name, database code, meta NAMES and the real stack frames, also for an error CAUSED by a Prisma error. Initialization errors keep their text (host, account). The `[prisma]` error event goes through the same summary. `REDACT_PATHS` gains `_currentPassword`, the settings secrets (OAuth client secret, LDAP bind password, Twilio / Vonage secrets, the SMS gateway URL / body / headers) and the offline-replay token header, at three depths. The SYSTEM_ERROR e-mail / SMS carries the class, a plain code, the route pattern and the request id, never the message (`lib/system-error-notice.ts`; the template variable names are unchanged, so saved templates still work).
- **Sign-in and sessions (G-02, AUTH-04, LOG-05).**
  - G-02: a LOCKED account (not a Super Admin) answers 403 ACCOUNT_LOCKED to every password, right or wrong, after the check. A wrong one writes LOGIN_FAILED, is never counted and starts no directory sync. DISABLED and EXPIRED keep the 401 (F7 is reversed for LOCKED only).
  - AUTH-04: the four password checks made INSIDE a session (the re-auth gates, `/verify`, `/change-password`, `/offline-grant`) go through `lib/session-password-guard.ts`. After the Password Policy's `maxFailedAttempts` wrong stored passwords in a row, the SESSION ends: the row is closed (`termination_reason 'password_failures'`), `SESSION_ENDED_PASSWORD_FAILURES` is audited in the same transaction, the answer is 401 `SESSION_ENDED_PASSWORD_FAILURES`, and web and tablet go back to sign-in. A Super Admin too. It is NOT a lockout (S6 unchanged). A directory refusal or outage never counts. A correct password clears the count. No fifth rate limit: the operator's "only four limits" decision stands, and the counter covers `/offline-grant`.
  - LOG-05: a directory account's refused or failed sign-in writes LOGIN_FAILED with `reason` DIRECTORY_REFUSED / DIRECTORY_ERROR / NO_LOCAL_PASSWORD, and so does a LOCKED account's refused password of any kind. Nothing is counted. A wrong local password keeps its row as before.
- **Who may see and decide what (AZ-05, AZ-07, AZ-08, AZ-06).**
  - AZ-05: the password-reset request list and its count hide the accounts the caller may not see (`hiddenAccountRoles`). A Super Admin's forgot-password notice goes to Super Admins only.
  - AZ-07: the decide routes (report review / approve, stage approve / reject, single and bulk, admin requests) run their "may you decide this one" checks BEFORE the signature (D03-09). A bulk call where no item can be decided asks for no password.
  - AZ-08: a SUPER_ADMIN-only page is SUPER_ADMIN-only on the API for its reads too: access matrix, audit templates, cleaning-profile assignment, export options, report identity + signatories, PM / replacement schedule filters, pagination, export limit, backup format. **Exception:** the Roles & Access reads (`roles`, `roles/:role`, `users/:userId`, `action-reauth`) stay on `ROLE_MANAGE`, because that permission grants the page and its saves. `users/:userId` answers 404 for an account the caller may not see and 403 for a higher rank, on read and on save, the save before the signature (`assertMayConfigureUser`). The Configuration index reads `access-matrix/my-modules` (the full matrix is SUPER_ADMIN only now).
  - AZ-06: every saved report copy writes `REPORT_COPY_SAVED` (file, sha256, bytes, format), bound to the export's REPORT_GENERATED row or to the review. The copy is the bytes the browser sent, attested by that row (#59). An audit failure keeps the file, logs its sha256 and answers 503 `REPORT_COPY_NOT_RECORDED`; the browser says "Server copy not recorded".
- **Settings that reach the network (INJ-03, INJ-04, INJ-07).**
  - INJ-03: an SMS gateway answer is judged into a safe sentence (status code + which pattern matched). The gateway's reply goes only to the services log, never to the answer or the delivery log.
  - INJ-04: an instrument URL test is audited (`INSTRUMENT_URL_TESTED`: who, the address without user / password / credential parameters, success) and answers ONE sentence for every failure at the far side (since 2026-12-14, #72, exactly "Request failed", as the approved OQ script TS-11 5.8 expects). The cause goes to the services log. The live reading fetch (stored address) keeps its causes.
  - INJ-07: every administrator-typed regular expression (User ID format, SMS success pattern) runs in `node:vm` with a timeout (`lib/admin-regex.ts`: 50 ms User ID, 100 ms SMS). A length cap alone was not enough (29 characters of `(a+)+` take 2 s). A User ID over 50 characters is refused first. A save checks its pattern BEFORE the signature. At send time a slow or invalid success pattern is SKIPPED and the default check decides; it is never a failure (a failure retries, which sends a duplicate SMS). An SMS reply is read up to 64 KiB (`lib/read-capped.ts`). `{message}` is encoded for the body's Content-Type; a message holding `$&` no longer puts the placeholder back. `{phone}` is not encoded (it is E.164-checked, and `%2B` would break gateways).
- **Secrets and start-up (INF-12, DB-09).**
  - INF-12: a secret equal to an example published in the repository (`lib/example-secrets.ts`, sha256 of each) is FATAL in production for the JWT, verification and offline-replay secrets. The Deployment Check reports every one, plus the audit chain key.
  - DB-09: in production or staging the API refuses to start without a usable `AUDIT_CHAIN_KEY` + `AUDIT_CHAIN_KEYED_FROM` (`auditChainKeyProblem`, `lib/hash-chain.ts`: missing, shorter than 32 characters, a published example, or a start position that is not a whole number). Development only warns. An upgrade adds a missing key (`scripts/audit-chain-key.ps1`, step 5d2 of `upgrade.ps1`): 48 random bytes, and KEYED_FROM = the position the next audit row will get, read after the migration while the API is stopped. It never changes a key that is there, and it stops before any database change on a key shorter than 32 characters.
- **What is served and kept on the server (G-05, G-06, INF-08, INF-09, INJ-06).**
  - G-05: HTTPS offers TLS 1.2 to 1.3 with ECDHE key exchange and AEAD ciphers only (`lib/tls-policy.ts`). Windows curl, PowerShell (the Server 2016 path) and OpenSSL curl still connect.
  - G-06: no source maps are built or served: vite and workbox build none, the static options refuse any `.map` path (`%2Emap` included), the installer staging leaves them out, and the APK check refuses them.
  - INF-08: install and upgrade lock `logs\` and `uploads\`. `/uploads/` serves images only (jpg, jpeg, png, gif, webp); `.html`, `.svg` and `.js` were served before. This closes the INF-08 notes in #62 and #63.
  - INF-09: the certificate folder is locked before the first key is generated, and again after a new authority (`Protect-DigilogCertFolder`). Users keep read on the folder and on `rootCA.pem` only, for the tablet-certificate shortcut.
  - INJ-06: every restore path checks the database protections before it changes anything and again after the load (`modules/backup/required-schema.ts`: the drift guard's own `verify-migrations.required.sql` plus the protection function bodies, read with `pg_catalog` first so an archive's own objects cannot answer). A protection lost or changed, or an extra trigger or rule on `audit_trail` / `audit_chain_head`, refuses the restore (400 `RESTORE_REMOVES_PROTECTIONS`) and puts the database back. Anything else is recorded on BACKUP_RESTORED. **Found and fixed:** since 2026-10-22, `restore-database.ps1`'s failure handler threw on an `else` after a `foreach`, so every failed restore that had moved the database back cleanly left the API stopped and Disabled, with no FAIL line. A parser test now reads every shipped PowerShell script.
- **The tablet (FE-05, FE-06).**
  - FE-05: the offline-replay grant is dropped through ONE function (`apps/web/src/lib/offline-replay-grant.ts`) on every sign-out, including the forced one (a 401), which used to leave the localStorage copy, and at every sign-in. The server already refused a grant from another session.
  - FE-06: queued offline work is owned by the signed-in SESSION, read from its token (`readSessionUserIdentity`, `lib/local-context.ts`), never from the cached profile alone. Nothing is queued without a signed-in session (`OFFLINE_SIGNED_OUT`: "this step was NOT recorded. Sign in again, then repeat it."). The same identity decides what the badge counts and what a drain sends. This closes a second path the audit did not name: neither sign-in cleared the cached profile, so until `/me` answered after an app killed without signing out, a new user's work was stamped as the previous user's, and the previous user's held work drained under the new user's token. The token's expiry is ignored on purpose (an offline shift outlives the 1 h token).

**Rationale:** each finding was LOW on its own, but several touched §11 records directly: who performed queued work (FE-06), whether a report copy is the file that was downloaded (AZ-06), whether a restore can quietly remove the audit protections (INJ-06), and whether the audit trail is keyed at all (DB-09). The others removed ways to read data or slow the server through the logs, the error notices and administrator settings.

**Trade-offs / accepted risks:**
- **AUTH-04, a behaviour change to tell the operator:** a Super Admin who types the wrong signature password `maxFailedAttempts` times in a row is signed out (not locked). The count is kept in memory per session, so an API restart resets it (Restart is itself an always-on signed action).
- **LOG-05:** directory LOGIN_FAILED rows are not capped. They are bounded by the 100/min sign-in limit per address, like a Super Admin's wrong passwords. Unknown User IDs still write no row (operator decision pending).
- **LOG-01, left as is:** the 503 database-fault `detail` (the last line of a timeout / lock / connection message; it holds no request values) and the development-only slow-query parameters (installs run with NODE_ENV=production).
- **DB-09:** a published example key copied by hand into an installed server's `digilog.env` is not replaced by the upgrade (Setup never writes one). The API then refuses to start after the upgrade, and its message says why. After an upgrade that adds a key, back up `digilog.env`: the key is needed to verify the audit records written from then on. Setup.exe must be rebuilt to carry the upgrade step.
- **INJ-06, open (reported, not fixed):** the pg_dump restore path has no audit-chain gate. An archive row carrying a live row's id replaces it. **Fixed 2026-12-14, #69.**
- **FE-06, second half (operator):** a queued row with no owner (queued before 2026-09-02, or while no profile was cached) still drains under whoever signs in. That was decided on 2026-09-02, because holding work no one can claim loses it for certain. No such row can be created now. Holding them and asking "was this yours?" on the tablet is the operator's call.
- **G-06:** `DigiLog-FilterOps.apk` must be rebuilt; the copy in the repository still holds source maps.
- **AZ-08:** a role holding `ROLE_MANAGE` still reads the role and per-user configuration it may change. That is by design: it is the Roles & Access page's own permission.

## 65. Security audit: the LOW decisions; history deletes refused; stored passwords scrambled (2026-12-11 .. 2026-12-12)
**Decision (operator answers 2026-12-11, then 2026-12-12 "Refuse them" and "Yes, build it"):**
- **AUTH-02, "Same answer always":** a DISABLED account, of any role, answers 403 ACCOUNT_DISABLED to every password, right or wrong, after the check (like LOCKED since G-02). A wrong one writes LOGIN_FAILED and is never counted; a directory account is not synced. Enable is unchanged: the user keeps their own password.
- **INF-05, check code:** every Setup.exe, APK and site APK build writes `<file>.sha256` beside the file, after any signing. Send it separately; the customer compares it with `Get-FileHash`. A code-signing certificate is for the operator to decide later (`-Sign` already works with one).
- **DB-12, "Daily check + warning":** `lib/history-reference-check.ts`, a sixth background job (00:15, and once at start): it counts history rows whose filter, AHU, cleaning cycle or PM visit no longer exists. It changes nothing; it logs a warning and the Super Admin dashboard shows the result (`GET /api/system-health/history-references`). User references, quality notifications and audit target ids are not checked: a missing row there is normal.
- **DB-12 deletes, "Refuse them":** the five Super Admin deletes that left history pointing to nothing, or destroyed it with the record, are refused with 409 `HAS_HISTORY` naming each kind of linked record (`blockers`): PM schedule delete, Filter Data Management PM visit delete, cleaning-cycle delete, Unretire (it deletes the replacement filter) and retired-filter delete. ONE list, `lib/history-links.ts`: every reference the daily check watches plus the foreign-key links (RFID tag, child record, a cycle's steps, a visit's execution records), so the refusal and the check cannot disagree. Each delete refuses BEFORE the signature (D03-09) and checks again inside its transaction after its locks. The Audit Trail delete is not affected (#61, "Super Admin deletes everything").
- **R1, operator report 2026-12-12:** saving the Password Policy answered "Password is required" to the correct password. That PUT runs two gates in one request (the policy's `enforceReauth`, then the always-on `enforceReauthAlways`). The live policy row named ADMIN only, so for a Super Admin the first gate took `_currentPassword` out of the body and returned, and the second found nothing. Fixed in `lib/reauth-check.ts`: the password taken from the body is kept for the later gates of the SAME request (a WeakMap on the request, never put back on the body). The page also sends the header now (`putWithReauth`). Only the static config PUT (password policy, session, date/time) has two gates in one request.
- **DB-10, "Yes, build it":** the e-mail password, the OAuth2 client secret and tokens, the Twilio / Vonage secrets, every SMS gateway header value and the directory (LDAP) bind password are stored SCRAMBLED in `system_config` (`lib/config-secrets.ts`):
  - AES-256-GCM (Node's crypto, no new package). The key is derived (HKDF-SHA256) from `CONFIG_SECRET_KEY` in `digilog.env`, never in the database, so a backup or a copy of the database alone does not give the passwords. The settings row and field are bound in, so a value moved into another field does not open.
  - Setup writes the key (48 random bytes); an upgrade, or a reinstall over a kept `digilog.env`, adds it when missing and never changes it, and stops before any change on one shorter than 32 characters (`scripts/config-secret-key.ps1`). Production refuses to start without a usable key; development warns and stores as typed.
  - ONE boundary: every write of the three rows seals (`sealConfigSecrets`), every use opens (`openConfigSecrets`), every page read masks (`maskConfigSecrets`): set = ****, unreadable = empty. `config-secrets-boundary.test.ts` holds the list of places.
  - Passwords still stored as typed (an older install, a restored older backup) are scrambled at API start (start-up step `config_secret_scramble`) and right after every restore, with one `CONFIG_SECRETS_SCRAMBLED` row by `system` naming the fields, never a value. Nothing to do = nothing written.
  - A value that does not open (a backup restored on another server) counts as EMPTY everywhere, and the Super Admin dashboard names each one and its page (`GET /api/system-health/config-secrets`, `ConfigSecretsBanner`).
- **Kept as they are, or later (operator):** INF-06 (firewall rule on every network type), INF-10 (the install authority), G-09 (development keys in OneDrive) stay; INF-07 (services as LocalSystem) is a separate project for a later Setup, tested on a spare PC first; LOG-05: an unknown User ID stays in the 7-day security log only, no audit row; FE-06: queued work with no owner keeps syncing under the signed-in user (the 2026-09-02 decision).

**Rationale:** AUTH-02 closed the last password oracle at sign-in. The refused deletes keep history readable: a record that history points to may not disappear, and the operator rejected deleting the history with it. DB-10 was DB-01 part 2 (HIGH): every backup and every database copy carried the passwords FMS uses to reach the mail server, the SMS gateway and the directory.

**Trade-offs / accepted risks:**
- **Refused deletes, tell the operator:** a cleaning cycle with any step cannot be deleted; Unretire is refused once the replacement filter was tagged, cleaned or appears in records; a PM schedule delete is refused once any visit was performed. The way out is the per-record correction, not deletion.
- **DB-12, open:** a cycle start that links a PM visit, and the deviation sweep, do not lock the visit row, so a link created in the instant between the delete's second check and its commit is not seen. The daily check reports it.
- **DB-10:** the key is a single point of loss. A server rebuilt without its `digilog.env` needs every e-mail, SMS and directory password typed again (the dashboard says which). Back up `digilog.env` with the backups, separately from them. Saving a settings page without typing an unreadable password again stores it empty (it was unusable anyway). The SMS gateway URL and body template can hold an API key too; they are not on the approved list and stay as typed (still hidden from the log files). The OAuth2 access token is scrambled too (beyond the list: it is a live credential for an hour). A value typed by hand starting with `enc:v1:` would be taken as scrambled.
- **DB-10, going back to an older version:** an upgrade has no automatic rollback. Its documented way back is "restore the pre-upgrade backup AND reinstall the previous version"; that backup is taken before the new API first starts, so its passwords are still as typed and the older version reads them. Reinstalling an older version WITHOUT restoring that backup leaves it reading the scrambled text as the password: e-mail, SMS and directory sign-in fail until each password is typed again in the older version. An older version cannot be taught the new format.
- **DB-10, this development PC:** `apps/api/.env` has no `CONFIG_SECRET_KEY`, so digilog_db keeps its passwords as typed until one is added (the next API start then scrambles them and writes one audit row).
- Setup.exe and the APKs must be rebuilt to carry these changes.

## 66. Security audit: G-01 kept as it is; LOG-11 offline time limit 72 h + "Entered Late" (2026-12-14)
**Decision (operator answers 2026-12-14, asked one finding at a time):**
- **G-01, "Keep as is":** three wrong passwords still lock any account but Super Admin until an administrator unlocks it (DECISIONS #46 unchanged). No per-address counting, no short automatic lock first. What already narrows it: the public user lookup is limited to 10 a minute per address (G-03, #62), the sign-in to 100 a minute per address, and parallel wrong passwords count one each (AUTH-01, #60).
- **LOG-11, "Shorter limit (72 h)" + "Flag late entries":**
  - A replayed step's recorded time (`offlinePerformedAt`) may be at most **72 hours** back (was 30 days): 400 `OFFLINE_TIME_TOO_STALE`, "This step was done more than 72 hours before it reached the server, so it cannot be recorded. Enter it again." (`lib/offline-time-window.ts`, `MAX_OFFLINE_STALENESS_HOURS`). Server only, no new tablet app: the tablet shows "<filter>: <message>", keeps the step for up to 5 sync attempts, then marks it failed.
  - A cycle with a REPLAYED step that reached the server **4 hours or more** after its recorded time carries `lateEntryMinutes` (the largest such delay) on `GET /api/filters/cycles` and `/cycles/:id` (`lib/late-entry.ts`, `LATE_ENTRY_THRESHOLD_HOURS`). The web shows it on the Cleaning Record (since 2026-12-14, #72: a line INSIDE Stage Remarks, never a column, as the approved OQ scripts list the columns; amber on screen, in the Excel and the PDF's second table), in the Filter Lifecycle report's remarks ("Entered late: 5 h 10 min after the recorded time"), on the cycle detail page (+ its PDF table and Excel row), as a column of Filter Traceability's Cycle History, and on the tablet's cycle cards. Nothing is refused.
  - "Replayed" is read from a marker written only when the server took the client's time: `__offlineReplay` (start, complete, terminate; new, additive), `__offlineEntry` (advance, bypass; since 2026-07-10), `offlinePerformedAt` (checklist). `created_at - performed_at` alone is NOT the signal: the Super Admin console edits a step's time, and a manual status change / manual cycle store a chosen time.
- **Also fixed (found while testing):** a manual status update row on the Cleaning Record had no Dry By cell, so its status badge sat under "Dry By" and every later cell one column left. One cell per column now; the page test checks every row against the header.

**Rationale:** the operator: "when ever user do a action take that time only right, when system is online again sync when action happened time only". Genuine offline work keeps the time it was done. The audit's concern is a time sent on purpose outside the app (any signed-in operator can mint a replay grant while online), or a wrong tablet clock: 72 h caps how far back such a time can go, and the flag shows every late arrival inside it.

**Trade-offs / accepted risks:**
- **G-01:** an unauthenticated person on the plant network can still lock operators and QA approvers, at up to about 33 accounts a minute per address; each needs an administrator's Unlock (and, for a local account, a new temporary password). The account list comes from the rate-limited lookup or from knowing the employee IDs.
- **LOG-11:** inside 72 h a back-dated step is still accepted, flagged only from 4 h late. The flag is shown, not enforced: a late PM cleaning still completes its PM visit (option "No PM credit for late entries" was not chosen), and the replay still skips the gates it skips today (recorded in `replayExemptGates`). Work queued on a tablet that stayed offline more than 72 h is refused and must be entered again. Replays recorded before 2026-07-10 (advance / bypass) or before 2026-12-14 (start / complete / terminate) carry no marker and are not flagged. 4 h is a constant, not a setting.
- The 72 h limit is server-only: it works with the tablet app already installed. The tablet's Filter Cleaning Record cards show "Entered late: …" too (same helper), but only from the next APK build. Setup.exe must be rebuilt to carry the change.

## 67. Security audit: SEC-06 closed, the generic asset routes check the record's kind (2026-12-14)
**Decision (operator 2026-12-14, "Fix it", asked one finding at a time):** `POST` / `PUT` / `DELETE /api/assets/instances` serve every kind of record, so their preHandler accepts both the filter permissions and the Block / Area / AHU permissions. The permission must now match the RECORD's kind (`assets/kind-permission.ts`, `assertKindPermission`):
- a FILTER: `ASSET_*` or `FILTER_CREATE` / `FILTER_EDIT` / `FILTER_DELETE`;
- every other kind (Block, Area, AHU and any kind an administrator adds): `ASSET_*` or `FILTER_HIERARCHY_CREATE` / `_EDIT` / `_DELETE`.

**Why:** before this, "Delete Filters" alone could delete a whole AHU, and every filter under it, through the API; "Create Filters" could create a Block; "Edit Filters" could rename or move an AHU; the Block / Area / AHU permissions could create or delete a filter. The web never offered any of this (each button follows its own toggle), so it was an API-only hole. With the roles of 2026-12-14 it changed nothing: Supervisor and Shift Officer hold both create / edit sets, only Super Admin holds either delete. It would have opened the moment a Super Admin split the two sets for a role.

**How:**
- Run BEFORE the AHU gate and the signature (D03-09): a refused caller gets 403 `FORBIDDEN` "Insufficient permissions" (the rbac decorators' answer; outside production `details.requiredPermissions`), no password prompt, no `REAUTH_*` row, and learns nothing about the record (the delete check runs before `assertCanDelete`, which names cycles in progress).
- On PUT it runs AFTER `assertCanUpdate`, so a filter is still 409 `USE_FILTER_EDIT` (AZ-01) for every role.
- An unknown template / record is not checked here: the route's own 400 / 404 answers.
- SUPER_ADMIN passes; rules through `getRolePerms` + `hasEffectivePermission`, like `requireAnyPermission`.
- "Every other kind", never a fixed list: template kinds are an administrator-editable lookup.
- `ASSET_*` stays an alternative on both sides, as on the typed filter routes (`hierarchy/routes.ts`). Only Super Admin holds it.
- Unchanged on purpose: the preHandler unions and the re-auth action arrays (the always-on guard test reads them), and a Block / Area / AHU delete still deactivates the filters below it with only "Delete Block / Area / AHU" (the web's button always has).
- The typed filter routes (`/api/hierarchy/filters`) needed nothing: they read the filters table, so a Block / Area / AHU id there is 404.

**Guard:** `assets/__tests__/instances.e2e.test.ts` "SEC-06" (create, edit, delete; one role per permission, each with its signature rows configured). All three fail on the old code (401 `REAUTH_REQUIRED` instead of 403).

**Found, then fixed (operator: "Check it, then fix if real", 2026-12-14):** a filter created through the generic POST had its field values checked only against the template's attribute rules, and the FILTER template has none, so every value was stored as sent. Tested on the test database: micron size "BOGUS-99", AHU type "not-a-type" and cleaning date "2026-02-31" were all stored, 201. Now `instanceService.assertCanCreate` (new; the create checks, run by the route BEFORE the signature, D03-09, and again by `create()`) applies `validateAndBuildFilterAttributes` to a FILTER's attributes, the same rule as `POST /api/hierarchy/filters`: off-list values are refused (400 "One or more filter fields are invalid", per field), and only the fields that rule knows are stored. The create checks (template, duplicate name, attributes, parent, workflow upload role) used to run only after the password was taken; they now run before it. Guard: `instances.e2e.test.ts` "a filter's fields follow the Filters page rule" (old code: 401, then 201 with the values stored).

## 110. WAPT-49: the data folder itself is locked; a first install looks at all of it, twice (2026-12-22)

**Operator 2026-12-22:** "yes build the data folder lock fix" (option A: lock the data folder against creating files,
check the whole folder on a first install, apply the lock at upgrade; option B, the WAPT-27 procedure alone, declined).

**Before:** the data root (`C:\ProgramData\DigiLog`) kept `C:\ProgramData`'s own entries, where every local user may
create files and folders, plus Setup's `Permissions: service-modify` (every Windows service may change it): before and
after an install, anyone on the server could add files to it and to every folder in it without a lock of its own. A
first install looked for files only in `config\`, `db\`, `certs\`, `custom-cert\`, once, before any lock; a file
planted elsewhere (a "backup", a photo, a log) or just after that look stayed, owned by Administrators after the
take-over like FMS's own files. It is the planting step of WAPT-27 and WAPT-28.

- **The data root itself** (`Protect-DigilogDataRoot`, `scripts/secure-paths.ps1`): SYSTEM + Administrators full
  control, inherited; Users may LIST the folder itself only (`(RX)`, no inheritance, no create), like `certs\`. Nothing
  FMS runs needs more: the database, the API and every scheduled task run as SYSTEM, Setup and the Start-menu tools as
  Administrator. The folders with a lock of their own (`config\`, `db\`, `logs\`, `uploads\`, `backups\`, `certs\`,
  `custom-cert\` once used) keep it; a folder that inherits loses the open entries with the data root's (tested: a
  locked child is byte-for-byte unchanged).
- **Setup** (`installer/DigiLog.iss` `[Dirs]`): no `Permissions:` on the data root any more.
- **A first install** (`install.ps1` step 0e): (1) links refused; (2) `Find-DigilogForeignItem`: nothing in the
  WHOLE data root but what Setup made (its empty folders and its own `logs\install-<yyyymmdd>-<hhnnss>.log`), and
  nothing owned by another Windows account (only Administrators, SYSTEM or the account running Setup); (3) the data root
  ITSELF is locked (owner + entries, nothing inside touched); (4) links + (2) again: what appeared between the first
  look and the lock, after which no other user can add anything ("something was put into … while Setup was running …
  Make sure no one else is signed in"); (5) only then Administrators own everything in it and it all inherits the
  locked data root (`-Contents`: `setowner /T`, contents `/reset /T`). The owner test matters: a folder another user made
  stays theirs after any lock, and its owner can give itself access again and put a link in it before a `/T` follows one.
- **A folder OUTSIDE the data root** that already holds files on a first install (`D:\FMS-reports` keeps the report
  copies of an earlier install, never deleted) is not refused: kept, locked, and Setup WARNs how many files it held.
- **Every upgrade** locks the data root itself (no `-Contents`: nothing in it is reset, taken over or deleted). The
  Granules server gets it with its next Setup. Files someone put into the open parts before that upgrade stay
  (owned by whoever made them); none is used by FMS.
- **Not covered:** a file handle opened before the lock (it keeps the access it was opened with). The WAPT-27 rule stays (no other Windows user signed in during a first install). The race itself (a user
  polling during Setup) needs a test machine: this PC runs the tests without administrator rights, so they exercise
  everything up to the owner change for real (refusals, Setup's own log allowed, the check of another account's
  items, the permissions a locked data root leaves on what inherits) and the order of the steps by reading the scripts.

**Guards:** `lib/__tests__/setup-folder-locks.test.ts` (3 new tests + the static order; they fail with Users create
put back on the data root or any `.log` allowed).

**Follow-up, same day: a first install creates its database again.** PostgreSQL's `initdb` and `pg_ctl` run as the
account running Setup and drop the Administrators group from their own token before they touch a file. Measured with
the PostgreSQL 18 tools on this PC: with `logs\` locked to SYSTEM + Administrators, `pg_ctl` "could not start server"
(it writes its start log `logs\postgres.log` there); with `db\` inheriting the locked data root, `initdb` "Permission
denied". Both work when the folder also names the account. The `logs\` half was not new: INF-08 (2026-12-12, #61) locks
`logs\` in step 1, before provisioning, so **every first install from 2026-12-12 to this fix stopped at "start
cluster"** (none ran: Granules was installed 2026-12-08 and only upgraded; upgrades create no database). The `db\`
half came with this decision. Fix: `Open-DigilogFolderForProvisioning` (`secure-paths.ps1`) gives `db\` and `logs\`
SYSTEM, Administrators and THE SETUP ACCOUNT's own entry (never Users; links refused) right before
`provision-db.ps1`; step 3b locks `db\` as before and now `logs\` again, which removes that entry. The data root itself
is locked meanwhile, so no one else gets in. Test: real `initdb` refused in a folder as locked before, the database made
after (when PostgreSQL is on the machine; a file write into `logs\` otherwise), no Users / Everyone entry; the static
order step 1 lock → open → provisioning → 3b lock.

## 109. The password expiry count restarts only when the period is LOWERED (2026-12-22)

**Operator 2026-12-22:** asked why a 1-day expiry set at Granules the day before had not expired yet; told how the count
works and that ANY save of General & Password Settings restarted it; answered "yes build the fix" (restart only when the
period is lowered).

**Before:** every expiry check floored each user's count at the password-policy row's own `updated_at` (the 2026-05-25
grace: lowering 120 -> 1 had expired everyone, Super Admin included, at once). But `updated_at` moves on EVERY save of the
page, so saving another field (minimum length, idle timeout) or the same period again gave every user a fresh full
period: re-saving the page kept passwords from ever expiring (21 CFR 11.300(b), periodic revision).

- **The floor lives in its own settings row**, `system_config` `password-expiry-clock` = `{ startedAt }`
  (`PASSWORD_EXPIRY_CLOCK_KEY`, `lib/password-expiry.ts`). One rule, `passwordExpiryFloor(policy.updatedAt, clock)`,
  for the three checks: sign-in (`auth.service`, through `authRepository.getPasswordPolicyRow` which now carries
  `expiryClock`), every request (`plugins/auth.ts`, its 60 s cache) and the nightly notices (`password-expiry-sweep.ts`).
- **Written only by the policy save** (`config.service.updateConfig` -> `lib/password-expiry-clock.ts`
  `recordExpiryClockOnPolicySave`), in its transaction, BEFORE the policy row and the audit row, under a `FOR UPDATE`
  lock on the policy row (two saves at once are decided one after the other). Rule `expiryClockAfterSave`:
  - the period is LOWERED, or expiry turned ON (from 0, or no policy at all): the count restarts at the save;
  - otherwise, with no clock row yet (a server saved before this change): the previous save time is written down,
    so this save moves no one;
  - otherwise nothing (raised, turned off, same value, another setting).
  A stored policy without `passwordExpiryDays` counts as the page default, 90.
- **Nothing a client sends reaches it:** the policy schema drops unknown keys, no page or dynamic route serves the
  row (404), it is not on the install-baseline allowlist. The CONFIG_CHANGED record of the save is unchanged: a restart
  is exactly a save whose before / after shows the period lowered.
- **Upgrade:** a server with no clock row keeps the policy row's save time until its first save, which writes that
  time down (unless it lowers the period). Nobody expires or is postponed by the upgrade. A restore brings back the row
  the backup held; a backup from before this change has none (same as an upgrade).
- **Considered, not done:** restarting only below the period in force at the LAST restart.
  It would close "91 -> 90" but not "lower, then raise back", and it would take the grace away from a real lowering after
  a raise (30 -> 90, then 90 -> 60 would expire at once a password changed 70 days ago). Any grace on lowering can be
  used to postpone expiry; every use is a recorded lowering of the period.
- **Page:** a second help line under Password Expiry Period: "Lowering the period (or turning it on) gives every user
  the new number of days from the moment you save. Raising it, or saving other settings, does not restart anyone's
  count."
- **Test setup** (`vitest.global-setup.ts`): the shared test operator RB0001 gets `passwordChangedAt = now`, and the
  clock row `startedAt = now`, at every run: the test DB's saves no longer push the floor forward, so a frozen floor
  would expire older test accounts 90 days on.
- **Checked on a throwaway copy in a browser:** another field saved -> the clock row written with the previous save
  time (2026-10-23), the same again -> unchanged, 360 -> 30 -> restarted at the save, 30 -> 60 and -> 360 -> unchanged;
  each save's 401 was the designed REAUTH_REQUIRED step; layout aligned.

**Approved OQ documents (#72):** TS-01 10.20 says "Make no other save on General & Password Settings until the original
values are restored (each save restarts the expiry period)". The bracketed reason now describes the old behaviour; the
instruction stays harmless and every expected result of 10.20-10.23 stays true (the 1-day setting is a lowering, or
0 -> 1, so it restarts the count; 10.23 raises it back without a restart, and a stored forced change is kept). Told to
the operator before commit.

**Guards:** `lib/__tests__/password-expiry.test.ts` (the rule), `e2e/password-expiry-clock.test.ts` (the real save
route, sign-in and per-request checks; fails with the old floor), `e2e/password-expiry-sweep.test.ts`,
`auth-routes.coverage.test.ts`.

## 108. WAPT-48: a second copy of every nightly backup, in a folder the Super Admin sets in the app (2026-12-22)

**Finding (WAPT-48):** the backups are on the same disk as the database, unsigned or unencrypted plain SQL, and an
uninstall leaves them. A failure of that disk loses the database and every backup together.

**Operator 2026-12-22:** option "A" of three (A: an optional second backup folder, a nightly copy and a dashboard warning;
B: A + encryption; C: a written procedure only), then "give that file path selection in application in superadmin
configurations": the folder is chosen on a Super Admin Configuration page, not in a Start menu tool. I had advised
against the in-app page (a Super Admin sign-in could point every backup, password hashes included, at any network
address); it is built with the limits below.

- **Configuration -> Second Backup Copy** (`/config/backup-copy`, `routes/config/backup-copy.tsx`, a Super Admin card).
  `GET`/`PUT /api/backup/copy-folder` (`backup/copy-folder.routes.ts`): SUPER_ADMIN only, read and save. The setting is
  `system_config` `backup-copy-folder` = `{ folder, setAt }`; an empty folder removes it (signed and recorded too).
- **The path is typed.** A browser cannot browse the server's folders. The page lists the rules beside the box.
- **Checked in two steps.** The TEXT before the password (`copyFolderFormProblem`, `backup/backup-copy-folder.ts`): a full
  path (`X:\...` or `\\host\share\...`), at most 200 characters, no `.` / `..` part, no device path, stream or forbidden
  character, not the backups' drive letter or share, not a share on this server (localhost, 127.x, ::1, its name). A
  refusal is 400 `VALIDATION_ERROR` with no signature row (D03-09). The FOLDER after the password (`probeCopyFolder`):
  a share's name must resolve only to private addresses (10/8, 172.16/12, 192.168/16, fc00::/7) other than this server's;
  the folder must exist, not be a link and take a test file written, read back and removed; 20 s limit. 400
  `BACKUP_COPY_FOLDER_UNUSABLE`. **Deliberately after the signature:** looking at a share connects to it with the server's
  computer account (an SMB sign-in), so an unsigned request must never make the server reach out. The folder is never
  created (it would inherit the drive's permissions, like `REPORT_COPY_DIR`).
- **Always-on password** `UPDATE_BACKUP_COPY_FOLDER` ("Change Second Backup Folder", category Backup; 143 actions, the
  always-on set 41). The change and its `CONFIG_CHANGED` record (`system_config` / `backup-copy-folder`, before / after
  folder) commit together, behind a two-key advisory lock (never the audit chain's one-key lock), audit row last.
- **The nightly task copies** (`scripts/backup-copy.ps1`, dot-sourced by `backup-db.ps1`, staged by
  `build-installer.ps1`): after the backup, it reads the folder from the database (psql, hex so any letter survives),
  repeats the text check (`Get-DigilogCopyFolderProblem`, held equal to the app's by `backup-copy-script.test.ts`; a value
  put into the database another way is not trusted), copies to `<name>.partial`, compares SHA-256, renames, keeps the
  newest 14 days of `nightly-*.sql` there (the same rule as the backups folder) and removes its own `.partial` files older
  than 12 h. Nothing else in that folder is touched.
- **A failed copy never fails the backup.** `Result` stays the backup's (the approved OQ script TS-01 12.12 checks it);
  the status file gains `Copy` (OK / FAILED / NOT SET / NOT TRIED), `Copy to` and `Copy note` lines, `backup.log` a
  `copy=` field, and the exit code is unchanged.
- **The Super Admin is told** (`GET /api/system-health/nightly-backup`, `backup/nightly-backup-status.ts`, dashboard
  `NightlyBackupBanner`), most serious first: the last backup failed (red); its copy failed, for a run after the folder
  was last set (red); the last backup is more than 36 h old (amber); a folder set more than 36 h ago has no good copy
  since (amber). Nothing on a server with no status file and no folder. The page shows the last run, grey with a note when
  it was made before the setting last changed.
- **The status file and `backup.log` are written UTF-8 without a byte order mark** (were ASCII): an accented folder name
  read "?". Plain English text is byte for byte what it was.
- **Accepted limits (told to the operator):** a share must give the SERVER's computer account (`DOMAIN\NAME$`) write
  access, the task runs as SYSTEM, and a mapped drive letter does not exist for it; two partitions of one physical disk
  have different letters and pass the check; a restore brings back the folder the backup held; the copies are not
  encrypted (B declined); an uninstall still keeps the backups (by design).
- **Found while building, fixed:** `@(Select-DigilogStaleNightlyBackups ...)` nests the list the rule returns with the
  unary comma (one item holding every name), so the copy folder's clean-up deleted nothing; called bare, as `backup-db.ps1`
  does. No other caller of a comma-returning helper wraps it.
- **Checked for real** on throwaway copies (a database clone, a `subst` drive for the backups, an API on :3911 with its
  own web build): the page refuses the backups' drive before the password, saves an accented folder after it (one
  `REAUTH_SUCCESS`, one linked `CONFIG_CHANGED`); the real `backup-db.ps1` copied the backup (same SHA-256), and a missing
  folder, the backups' drive and a `..` path written straight into the database each gave Copy FAILED with Result OK and
  exit 0, creating nothing; the dashboard showed the red warning after a real failed copy, its link opened the page; an
  Admin got no card, "Access Denied" and 403 from both routes. No console errors, no unexpected HTTP errors.

**Approved OQ documents (#72):** TS-01 12.12 (one `nightly-*.sql` per day for 14 days in `C:\ProgramData\DigiLog\backups`,
`LAST-BACKUP-STATUS.txt` showing Result OK and the Timestamp) stays true: the backups folder, its retention and those two
lines are unchanged.

**Guards:** `backup-copy-folder.test.ts`, `nightly-backup-status.test.ts`, `backup-copy-script.test.ts` (the real
PowerShell), `wapt48-backup-copy-folder.test.ts`, `windows-scripts.test.ts` (staging list), `always-reauth-actions.test.ts`,
web `backup-copy.test.tsx`, `nightly-backup-banner.test.tsx`, `config-index-page.test.tsx`.

## 107. WAPT-47: the permanent delete of audit records is Super Admin only; no role can be given it (2026-12-22)

**Operator 2026-12-22:** "audit row should not be there for any role except super admin", read as the "Delete Audit
Record (permanent)" row of Roles & Access (the WAPT-47 finding being discussed). It supersedes the 2026-07-01 decision
that made the delete a grantable toggle. Viewing and exporting the Audit Trail are unchanged.

**Before:** `DELETE /api/audit/:id` and `POST /api/audit/bulk-delete` took `AUDIT_DELETE`, granted by the `audit.delete`
toggle. Only a Super Admin could give it to a role (a role manager cannot grant what it does not hold), and the install
baseline gave it to no role; digilog_db had no role or user holding it and no deletion record. But a site could tick it, and
then another role could destroy audit rows. Since WAPT-10 (#87) such a deletion reads as a broken chain, and its record is
SUPER_ADMIN-only to read, so the deleter could not see what it did.

- **Both routes check the ROLE** (`requireSuperAdmin()`, like redact and the audit edit), not a permission. So an
  `AUDIT_DELETE` left in a role's permissions on an older server grants nothing. `updateRoleConfig` never revokes a
  permission no toggle maps, so a permission check would have left such a grant working.
- **`audit.delete` stays in the tree, enforced-only** (gate `[]`, grant set `[]`, `DELETE_AUDIT_RECORD` always-on as
  before). The web's `can('audit.delete')` is therefore true for the Super Admin only. It left `CONFIGURABLE_PRIVILEGE_ORDER`
  and the frozen snapshot (94 role toggles). The `AUDIT_DELETE` constant is removed (113), so the Roles page no longer
  offers it.
- **No migration.** Role and user saves ignore a privilege key they do not know, so the `"audit.delete": false` keys
  already in `role_configs` break nothing; an `AUDIT_DELETE` string left in `roles.permissions` is inert. The install
  baseline lost its six `"audit.delete": false` keys (the exporter drops unknown keys too).
- **The visibility scope on the delete lookups is gone:** it existed only for a non-SA holder; the Super Admin reads
  every row.
- **Kept:** a deletion record written by another role (possible from 2026-07-01 to 2026-12-22) still does not vouch for
  its gap (`RECORDED_CHANGE_ROLES` unchanged); the nightly audit trail check (#106) reports it as a problem.
- **The delete dialog** no longer says "a deletion by anyone else is reported as a broken chain" (nobody else can delete).
- **Not done:** the annex's other suggestions (a second person's approval; a notice to every Super Admin on each delete).
- **Found in the browser check, fixed:** the Roles & Access "Enabled" card counted every `true` value in the stored map,
  so a role whose map still holds `"audit.delete": true` read one too many (17 / 94 for 16). It counts the role toggles
  only now (`permissions-tab.tsx`; `role-access-permissions.test.tsx` fails on the old count). No such key on this PC.
- **Also:** the role matrix generator's snapshot (`tasks/role-privileges-baseline/2026-12-07/maps.json`) lost `audit.delete`,
  so a rerun no longer puts the key back into the install baseline (rerun on a copy: no `audit.delete`).
- **Checked on a copy of the demo database** with the grant planted back on ADMIN (`AUDIT_DELETE` + `"audit.delete": true`):
  no toggle row; the Admin sees no selection, Delete Permanently or Redact, and both delete calls answer 403 with no
  signature row and nothing deleted; the Super Admin still deletes; a signed save of ADMIN through the page succeeds (the
  inert leftovers stay stored). No customer document (SOP, signed DS, Test Case 7, Role privileges) names the toggle.

**Approved OQ documents (#72):** none mentions the toggle or the delete. TS-02, TS-04, TS-05 and TS-06 say audit records
are read-only for Supervisor, Manager, QA and Shift Officer ("no Edit, Redact or Delete buttons"), which stays true.

**Guards:** `wapt10-recorded-changes.test.ts` (another role, its role still holding `AUDIT_DELETE`: 403 single and bulk,
nothing deleted; a planted deletion record by another role: broken chain), `audit-routes.coverage.test.ts` (the Super
Admin deletes; the leftover grant is refused before the signature), `audit-trail-destructive.test.tsx` (that Admin sees no
selection and no Delete Permanently), `legacy-maps-derived.test.ts` (94).

## 106. WAPT-46: the audit trail is checked every night, and the Super Admin is told when it is not intact (2026-12-22)

**Operator 2026-12-22: "A"** (of A nightly whole-trail check / B nightly new records + weekly whole trail / C accept and
check by procedure). Re-verified first: nothing checked the live audit trail. `GET /api/audit/verify-chain` has callers
only in the .dump restore check, the large-backup check and the restore tool, and **no button in the web app** (the
"Verify Chain" an operator would click does not exist; the API docs page is off on a customer server). So C was not
possible as a procedure, and a record changed or removed at database level stayed unseen until something walked the
trail. (I told the operator on 2026-12-22 that a Super Admin "clicks Verify Chain"; that was wrong and was corrected
before the build.)

- **The job** `audit_chain_check` ("Audit trail check", `lib/nightly-chain-check.ts`): daily at 02:30 (after the 01:30
  nightly backup, before the 03:00 PM check), on the Services page with Stop / Start / Run now like the other six. It
  walks the WHOLE trail through the one shared walk (`checkWholeChain`), read-only. Measured: ~15 s for the 256,174 rows
  of the test database, 0.2 s for the 1,451 rows of dev, 340 s for the 7,407,660 rows of the one-year copy (the WAPT-45
  walk of its whole trail, 2026-12-19, in explicit ranges: that copy predates `audit_chain_head`).
  While it walks, the API keeps answering: the walk runs in the API process, and each 5,000-record batch it checks holds
  other requests briefly. Measured on the test database (normal query limits on): longest hold 0.33 s, 99% under 0.18 s,
  2 holds over 0.2 s in 14.5 s. It depends on the batch, not on the trail's size, so a one-year trail sees the same short
  holds for about 6 minutes. Not changed (a pause inside `verifyAuditChain`'s loop would shorten them).
- **Intact = the Verify Chain rule exactly** (`chainCheckIntact`): no counted anomaly AND no row without a chain
  position. `checkWholeChain`'s own `intact` leaves unchained rows out (the restore tool counts them itself), so the job
  adds them; the test compares the job's verdict with `GET /api/audit/verify-chain` on the same trail. Notes (a Super
  Admin's recorded edit / deletion, LEGACY_*, a partially verified redaction) never warn.
- **The result is kept** in system_config `audit-chain-check` (counts per kind, the first 20 problem positions, the
  newest record checked: position, id, checksum). It is shown only while that newest record is still the same; if it
  changed or is gone (a restore by any path, or a change to that record) the state is `CHANGED_SINCE_CHECK` and the old
  verdict is not repeated. The row travels in backups; this rule keeps a restored copy honest without a hook in every
  restore path. A failed run keeps the last result.
- **Restores:** both in-app restores (`restore`, `restoreDump`) run inside `whileAuditTrailIsReplaced`; a check that
  starts during one is refused (`RESTORE_RUNNING`) and one that overlapped one is thrown away (`RESTORE_DURING_CHECK`).
  The server restore tool runs with the API stopped, so it cannot overlap.
- **At start** it runs only when due (no result, `CHANGED_SINCE_CHECK`, or older than 24 h): a server off at 02:30, and
  the API start after the server restore tool. Not at every start: minutes of reading at a year of data.
- **Who is told:** `GET /api/system-health/audit-chain` (SUPER_ADMIN only, every field in the response schema) feeds a
  dashboard banner (`components/audit-chain-banner.tsx`): red for `PROBLEMS` (counts by kind in plain words, the first
  positions), amber for `CHANGED_SINCE_CHECK`, nothing for `INTACT` / `NOT_CHECKED`. The banner warns for as long as
  the trail is not intact (operator not asked separately: the default offered; "only new breaks" was the other option).
  One in-app notification to the Super Admins (type `SYSTEM_ERROR`: no new enum value, no migration) when a NEW set of
  problems appears (`isNewBreak`, a fingerprint of the problems), not every night for the same break. An error line in
  the security log on every run that is not intact.
- **It changes no record**: it writes only its own result row (no audit row; like the history link check, a check is
  not a change). No permission, re-auth or audit-action count changes. No OQ step uses Verify Chain or the Services
  page (approved documents searched: "Integrity" appears only in TS-01 12.6, the backup file check, and TS-05).
- **This PC:** the dev trail is not intact (`CHAIN_START_MISSING`: the trail was wiped on 2026-10-07, positions before
  18233 gone), so the red banner shows here, truthfully. Granules' trail is not on this PC: after the next upgrade the
  start-up run gives the first result there.
- **Not done:** nothing is kept outside the database (WAPT-11, operator-accepted 2026-12-16, no change). Someone with
  database write access can edit the kept result row; the next night's check overwrites it with what it finds. Rows
  removed from the END of the trail with `audit_chain_head` set back are still not seen as a problem (WAPT-11).
- **Guards:** `e2e/wapt46-nightly-chain-check.test.ts` (the report's retest: a record of the test changed in the
  database is reported, one notice, the banner state; the same verdict as Verify Chain; `CHANGED_SINCE_CHECK`; due at
  start; restores), `components/__tests__/audit-chain-banner.test.tsx`, the Services job list.

## 105. WAPT-45: Verify Chain checks that every signed record points to its own electronic signature (2026-12-19)

**Operator 2026-12-19: "check the signature link in Verify Chain" (option B).** Re-verified on today's code: every
audit row written inside a signed request carries `signature_audit_id` = the `REAUTH_SUCCESS` row of that password
entry (2026-09-25, `lib/request-store.ts`), and that link is inside the signed row's checksum. But no row's own `id`
is inside its checksum, and nothing ever looked at the link: someone with database access could swap the ids of two
signature rows (no foreign key, no UPDATE trigger) and a signed record pointed at another person's signature, every
checksum still verifying, no key needed.

- **The rule** (`lib/signature-link.ts`, ONE for every checker): the link must name an existing `REAUTH_SUCCESS` row,
  EARLIER in the chain, by the SAME user (`user_id`), and in the same session when both rows recorded one. A broken
  link is the counted anomaly `SIGNATURE_LINK_INVALID` (Verify Chain answers ANOMALIES / `intact: false`).
  - "Earlier" is the chain position, never the time: Filter Data Management records are back-dated on purpose and the
    audit Edit may change a time.
  - A Super Admin's recorded edits (WAPT-10, #87) are undone first, on both rows: the retirement / replacement edit
    writes the performer into `user_id` (114 such rows on the test database), the audit Edit may change `action`. A
    signature a Super Admin deleted with a record is read from the record's whole copy.
  - Session: only when BOTH rows hold one. Some modules leave it off the record (26 of 199 signed rows on dev: PM
    review / approval, filter retirement, equipment groups, filter create).
- **Where:** Verify Chain (`verifyAuditChain`, so also the restore tool's `checkWholeChain` and the .dump restore
  check) and the JSON / BAK backup check (`verifyBackupAuditChain`, against the file's own rows). The Backup page counts
  it as a problem (`signatureLinkFailures`, "N signed audit record(s) ... do not point to their own electronic
  signature"), never as a checksum mismatch; the API and web problem counts stay equal.
- **Cost:** a signature is written just before its records (at most 24 positions apart on the one-year copy), so the
  walk finds it in the window it already holds or the one before; only a link across a window edge or out of the range
  is read by id. A join on every window cost ~150 ms each (+3-4 minutes on the one-year copy) and was dropped.
  Measured on 1,000,000 positions of the one-year copy: 44 s against 42-43 s before.
- **New records carry their session (second commit, same day):** `auditLog()` puts the request's session on a row the
  signed-in user writes without one (the auth hook stores `username` + `sessionId` in `lib/request-store.ts`). Only the
  requester's OWN rows (a row under another name never takes it), never over a session the caller named, and nothing
  outside a request (cron, start-up). Resolved once, before the checksum fields and the INSERT. Older rows keep their
  NULL; the rule above skips the session check when either side has none. Guard: `e2e/wapt45-session-on-audit-rows.test.ts`.
- **No change to any checksum formula**, so no stored row changes. Option C (the row id inside the checksum of new
  rows, a new formula version) was not taken: the swap already shows as a link to another user or a later signature.
- **Measured before shipping, nothing falsely flagged:** dev 199 links, the test database 39,281 (the 114 performer
  edits verify once undone), the one-year copy 1,019,251.
- **Guards:** `e2e/audit-chain.test.ts` (the report's retest: two signature ids swapped on real rows, both signed
  records reported, put back after; a link to a non-signature / to no row; a signature deleted by a Super Admin with a
  record still vouches), `e2e/super-admin-filter-data-records.test.ts` (a recorded performer edit is not reported),
  `lib/__tests__/signature-link.test.ts`, `modules/backup/__tests__/backup-chain.test.ts`,
  `modules/backup/__tests__/dump-audit-check.test.ts`, the Backup page test. A new writer that links a row to its
  signature must link it to the signer's own, earlier `REAUTH_SUCCESS`.

## 104. WAPT-44: the audit-chain key stays in digilog.env; what the keyed chain protects against, stated (2026-12-19)

**Operator 2026-12-19: "A" (accept, write the limit down; no code change).** Re-verified on today's scripts: Setup writes
`AUDIT_CHAIN_KEY` (+ `AUDIT_CHAIN_KEYED_FROM`) into `config\digilog.env` beside `DATABASE_URL` (the app role's
password). The config folder is locked to SYSTEM + Administrators (`Set-DigilogLockedAcl`), and both FMS services run
as LocalSystem (WAPT-25, moved by the operator to a separate project).

**What the keyed audit chain (V3, HMAC) protects against:** someone who can change the database but cannot read the
server's settings file: a database login other than the PostgreSQL superuser, or a copy of the database or of a
backup taken off the server. They cannot re-seal a row they change, insert or delete; Verify Chain reports it.

**What it does NOT protect against:** the server PC's own Windows Administrators and anything running as SYSTEM, which
includes code that gets to run inside the FMS API or the database service, and the PostgreSQL superuser (the database
service runs as SYSTEM and can read files). They can read the key, rewrite a range of the trail, re-seal every later
row and set `audit_chain_head`; Verify Chain then reports the chain intact. Against them the audit trail rests on who
is trusted with the server, not on cryptography. (The same holds for the newest rows, WAPT-11, accepted 2026-12-16.)

- **Why no change:** on one Windows PC no storage of the key (a separate file, Windows DPAPI, the TPM) keeps it from a
  local Administrator, who can always run code as the account that reads it; and while the API runs as SYSTEM a
  separated key protects almost nothing. Options offered and not taken: B, DPAPI storage (only defeats a copied file;
  touches Setup, upgrade, nightly backup signing, the restore tool); C, a signed record of the trail's last position
  kept off the server (the real fix for this and WAPT-11; a new feature).
- **For the validation documents:** the sentence above ("does NOT protect against …") is the residual risk the review
  asks to be stated there. QA writes it; the approved OQ documents are not edited (#72).
- **Never** describe the keyed chain as tamper-proof against the server's administrators.

## 103. WAPT-43: the tablet's batch scan has the same 5,000-item limit as every other list (2026-12-19)

**Operator 2026-12-19: "C".** Re-verified on today's code: `POST /api/filters/bulk-operate` took any number of items
(the 200 cap was removed with every other cap on 2026-09-04, operator "remove all the limits") and SEC-15 kept it out
of the 5,000-item list limit (#71, 2026-12-14). Each item is its own transaction and audit row, run one after another,
so one request with a huge list kept the server busy until every item was done; one password signs the whole batch
(by design: one scan of a cart, every row linked to that signature). It needs cleaning permission and the sender's
password. Not measured: the load test used 50 tags per batch.

- **The exemption is removed** (`lib/list-size-guard.ts` `LIST_LIMIT_EXEMPT_ROUTES` now holds only
  `POST /api/report-reviews`): 5,001 items answer 400 `TOO_MANY_ITEMS` ("\"items\" has 5,001 items. At most 5,000 …")
  before validation, permission and the password; no `REAUTH_*` row, nothing written. Exactly 5,000 pass. No per-route
  `maxItems` (the one global rule, #71).
- **No tablet change:** the tablet sends a whole batch in one request, and a real batch is a cart (50-100 tags), far
  below 5,000. Options offered and not taken: keep it uncapped (A); 1,000 with the tablet sending pieces (B, needs a
  new APK).
- **Unchanged:** a report sent for review (`dataSnapshot`, one stored record, bounded by the 10 MB body limit and the
  export limit; operator 2026-12-14).
- **Guards:** `e2e/sec15-list-limit.test.ts` (5,001 refused before the signature with nothing written, 5,000 reach the
  route's own validation; fails with the exemption back), `lib/__tests__/list-size-guard.test.ts`.

## 102. WAPT-41 + WAPT-42: one time limit for the whole outbound reply, and every reply capped (2026-12-19)

**Operator 2026-12-19: "B".** Re-verified on today's code:
- **WAPT-41:** `hardenedFetch` (`lib/ssrf.ts`) cleared its 5 s timer as soon as the headers arrived; reading the body
  had no limit. Its callers: the e-mail OAuth2 token request (Microsoft, Google, custom token URL; `email-channel.ts`),
  the OAuth2 callback's code exchange (`notification-delivery/routes.ts`) and the SMS HTTP gateway (`sms-channel.ts`;
  its reply was already capped at 64 KB, INJ-07, but not timed). A server that sent the status line and then stalled
  its body held the send, and its retry, for as long as it liked. Shown with a local server: the old `hardenedFetch`
  was still waiting when vitest's 30 s test limit ended it.
- **WAPT-42:** Twilio and Vonage (`sendViaTwilio` / `sendViaVonage`) called the global `fetch` with no time limit at
  all and read a reply of any size (`res.json()`).

- **One timer for the whole reply:** `lib/whole-reply-timeout.ts` `fetchWithWholeReplyTimeout(start, ms)` runs from the
  request until the body has been read to the end (or the reader stops reading). At the limit it aborts the request
  AND errors the returned body with a `TimeoutError` ("The operation was aborted due to timeout", the wording of Node's
  own `AbortSignal.timeout`), so `text()` / `json()` / `readCappedBody` reject instead of waiting, whatever the
  transport does with the abort; a transport that ignores the abort and answers after the limit is refused at once
  (its body cancelled). `hardenedFetch` uses it (5 s, unchanged); Twilio and Vonage use it with
  `SMS_PROVIDER_TIMEOUT_MS` = 10 s (the report's figure; fixed public hosts, so no SSRF guard, as its annex says).
- **Every reply capped:** `lib/read-capped.ts` `REPLY_MAX_BYTES` = 64 KB and `readCappedJson` (a reply over the cap is
  refused, never parsed in part; not JSON = JSON.parse's own error, the sentence `res.json()` gave). The three token
  requests, the callback and both SMS providers read through it; a token error reply puts at most 500 characters of
  itself into the message (was the whole body).
- **A slow or oversized reply is a failed delivery, like any other (D3):** logged in the delivery log and retried. E-mail
  token: the one fixed sentence "OAuth2 token request failed: could not reach the token endpoint." (the cause is in the
  services log). OAuth2 callback page: the error sentence, nothing saved. Twilio / Vonage: "SMS request failed
  (twilio): The operation was aborted due to timeout" or "... The reply was longer than 65536 bytes".
- **Twilio, operator 2026-12-19 ("treat Twilio accepted as sent"):** Twilio's 2xx means it has queued the message, so a
  2xx whose body breaks off part-way (the limit, a dropped connection) is a SENT message, its id taken from the part
  that arrived when it is there; failing it would retry it and send a second SMS. A refusal (non-2xx) cut part-way =
  "Twilio error: <status>". A WHOLE reply is judged as before: not JSON, or over 64 KB, = a failure (a proxy's or a
  Wi-Fi sign-in page, not Twilio's answer). Vonage is not changed: its accept/refuse is in the body.
- **The SMS HTTP gateway too:** a 2xx reply whose body the limit cuts is judged on what arrived
  (`readCappedBody(…, { keepPartialOnError: true })`), like a too-long one (INJ-07). Its status line already said whether
  the gateway took the message, and failing an accepted SMS would retry it and send it twice. A failure text in the
  part that arrived, or a non-2xx status, still fails.
- **Found on the way:** the instrument fetch (`fetchReadingObject`, its own 5 s timer; the annex's PASS) does give up on
  a stalled body at 5 s, but called it "Request failed", not "Timed out": the body fails as a broken connection, not
  an AbortError. It now asks its own signal (`controller.signal.aborted`). The typed-address test answers "Request
  failed" for both anyway (#101); the live reading's error now says "Timed out" for a slow instrument.
- **Changed on purpose:** `hardenedFetch`'s timeout rejects as a `TimeoutError` (was a bare `AbortError`); no caller reads
  the name. A reply whose body is never read keeps its timer until the limit and is then aborted (every caller reads
  its body).
- **Limits (accepted):** the name lookup of `checkOutboundUrl` runs before the timer starts, as before. A cut or
  oversized e-mail token reply reads "could not reach the token endpoint" (the log has the exact cause).
- **Guards:** `lib/__tests__/whole-reply-timeout.test.ts` (real sockets: a stalled body, no headers, normal replies, the
  capped readers, `hardenedFetch` and the instrument fetch on this PC's LAN address); `ssrf.mutation.test.ts` (the
  headers alone do not stop the timer); `pinned-fetch.test.ts` (`TimeoutError`); `sms-channel.test.ts` (exactly 10 s:
  not aborted at 9,999 ms, failed at 10,000; the cap; a cut reply; Twilio's cut 2xx = sent; the gateway judged on
  its part); `email-channel.test.ts`; `notification-settings-routes.test.ts`
  (the callback). Every new test fails on the old code; the old callback SAVED a 70 KB token reply.

## 101. WAPT-40: the instrument URL test takes the same time for every failure and returns only the asked keys (2026-12-19)

**Operator 2026-12-19: "C".** Re-verified on today's code: after INJ-04 (#60-#61) every far-side failure of the
Equipment Groups "Get Latest Values" test already read "Request failed", but (1) a closed port answered at once, a
silent one after the 5 s timeout, a web server that is not an instrument in a few ms, so the TIME still mapped the
plant LAN; (2) a success returned EVERY finite number of ANY JSON reply. The report's "return only pass / fail" was
not possible: the page fills each "Latest value" from the values, and approved OQ steps check exactly that
(TS-02 14.15-14.16, TS-04 13.14-13.15, TS-06 19.13-19.14, TS-11 5.6-5.10; #72).

- **One place** (`equipment-groups/instrument-fetch.ts` `testTypedAddress`, called by the service's `testUrl`):
  - every far-side failure (`TYPED_ADDRESS_FAILED`) answers no sooner than `TYPED_ADDRESS_FAILURE_FLOOR_MS` = the
    fetch timeout + 250 ms (5.25 s), like the LDAP test (SEC-08). A refusal about the address itself / our policy
    (no URL, not http(s), loopback / link-local) stays instant: it tells nothing about the LAN, and TS-02 14.17 expects
    the loopback refusal. TS-11 5.8 (cable pulled: an error "within a few seconds") still holds;
  - `onlyAskedKeys`: only the values of the keys in the request come back. `POST /api/equipment-groups/test-url` now
    requires `keys` (at most 3 = the group's three instruments, each at most 255 characters; 400 otherwise, before
    anything is fetched or recorded). The page sends its instruments' non-empty response keys; what it shows is
    unchanged ("6.2 bar", `Key "…" not in response`, "No key set").
- **Audit:** `INSTRUMENT_URL_TESTED` also records `askedKeys`; `keys` is now the number of values returned to the
  caller (was: every numeric value of the reply). The template reads only `success`, so old and new rows read the same.
- **Unchanged:** the live fetch during cleaning (`getReadings` / `POST /fetch-readings`): it reads only the STORED
  address, set under a signature, and keeps its causes. Checked: its body takes only `filterId` / `groupId` /
  `stageKey`, and the address comes from the group's row or pinned version, never from the caller.
- **Limits (accepted):** the floor counts from before the name lookup and the 5 s fetch timer from after it, so for a
  typed host NAME whose lookup takes longer than 250 ms a silent port answers up to (lookup time - 250 ms) later than a
  closed one (an IP address, the usual probe, has no lookup); whether the address answered a JSON object at all (ok, none of the asked keys) is in the answer, as before; a key name can still
  be guessed, three per click, each click recorded. A caller sending no `keys` gets 400; the only caller is the web
  Equipment Groups page (the tablet reads the groups, never this test: `mobile-operations.tsx`).
- **Guards:** `equipment-groups.e2e.test.ts` (asked keys only, the keys rule, a closed port / a silent port / a web
  server answer within 750 ms of each other and no sooner than the floor, a policy refusal at once; all 3 fail on the
  old route + service), `instrument-fetch.test.ts`, the page test (the keys sent). The failure loops of the e2e and
  defects tests now run in parallel (each failure takes ~5 s).

## 100. WAPT-39: the dashboard list follows the same assignment rule as opening one (2026-12-19)

**Operator 2026-12-19: "B".** The finding (detail and widget data ignore the assignment scoping) was not reproduced:
both have refused an unassigned dashboard with 404 since 2026-03-21, and `dashboards.coverage.test.ts` already proved
it. The real gap was the other way: the LIST showed every active dashboard (titles, descriptions) to a user with no
assignment at all, while opening any of them answered 404.

- **One rule** (`dashboards/routes.ts` `visibleDashboardWhere`) for the list, `GET /:id` and `GET /:id/data/:widgetId`:
  SUPER_ADMIN / ADMIN see every active dashboard; anyone else only the active dashboards assigned to their account or
  their role. No assignment = none listed, none opened. A missing role matches no ROLE assignment.
- **Not changed:** create / edit / delete / widgets / layout / assign keep their own permissions
  (`DASHBOARD_CREATE` / `_MANAGE` / `_ASSIGN`), with no assignment check. A creator who is not Super Admin / Admin
  does not see their new dashboard until it is assigned to them or their role (opening it was already refused).
- **Impact today:** none. No page uses `/api/dashboards` (the module is parked, see the file header); the dev
  database has 0 dashboards.
- **Guards:** `dashboards.coverage.test.ts`: no assignment lists nothing and opens nothing (detail + widget data);
  every listed dashboard opens and an unlisted one answers 404 (the old "sees every active dashboard" test is replaced).

## 99. WAPT-37 follow-up: a Super Admin's "cycle terminated" step names no one for other roles (2026-12-19)

**Operator 2026-12-19: "hide the Super Admin's name on cycle terminated"**, after being told (correcting what was said
before #98) that a retirement or replacement of a filter with a running cycle writes a `CYCLE_TERMINATED` step on that
cycle (since 2026-09-24), which named the Super Admin in the Cleaning Record, the cycle detail and the Lifecycle Report.

- **The rule** (`filter-operations/hidden-terminator.ts`, ONE place): for a viewer who is not the Super Admin, a
  `CYCLE_TERMINATED` step whose performer's account has the Super Admin role is sent with `performedBy`,
  `performedByName`, `performedByUsername` and `ipAddress` all null and `performerHidden: true`; the cycle it ended has
  `completedBy` / `completedByName` / `completedByUsername` null and `terminatedByHidden: true`. The user id goes too:
  the web prints its first 8 characters when the name is missing. A missing viewer role hides it (fails closed).
- **Applied in the three reads that send a step's performer:** `getCycles` (cycle list; also the Cleaning Record, the
  Lifecycle Report and the tablet), `getCycleById`, `getEvents` (Filter Traceability, AHU dashboard). The terminal
  step's type now comes from the same LIMIT 1 probe (a LATERAL; P-5 kept: on the one-year copy 3,000 cycles took
  155-180 ms before, 156-198 ms after).
- **Kept:** the step, its time and its remarks (the reason: the operator said "name"); every cycle field but the
  performer. **Not covered** (the operator asked about "cycle terminated" only): a Super Admin's `CYCLE_COMPLETED`
  (manual force-complete) and a Super Admin's stage steps, still named.
- **Whose role:** the performer's CURRENT `users.role` (`filter_events` has no role column; #97 / #98 use the role
  stored with the audit row). A performer whose account no longer exists is shown as before (id prefix).
- **The web** never falls back for such a cycle: `cycleEndInfo` skips the retirement / replacement record when
  `terminatedByHidden` is set. Without that, a later retirement by someone else would have been printed as "Terminated
  by" (the new timeline test fails on the old helper with exactly that). Every page prints "-" / "—" when all
  performer fields are empty.
- **Other records of the same act:** the `CYCLE_TERMINATED` / `FILTER_RETIRED` / `FILTER_REPLACED` audit rows are
  already hidden from other roles by the Audit Trail rule; a termination sends no notification.
- **Dev database (read only):** 0 terminations by a Super Admin, so nothing changes there today.
- **Guards:** `coverage-read-routes.e2e.test.ts` "#99" (a real Super Admin retirement of a filter with a running cycle,
  a manual termination, an operator's termination, a Super Admin's force-complete, a caller with no role; the three
  answers never contain the Super Admin's id or User ID; all 5 fail on the old code); web `cleaning-cycle-report.test.ts`
  (no fallback when hidden) and `timeline-page.test.tsx` (no name, no id, the reason shown).

## 98. WAPT-37 follow-up: the Retirement List hides a Super Admin's retirement from other roles (2026-12-19)

**Operator 2026-12-19: "a"** (hide those rows completely for other roles, as the Replacement list does), **then "1"**
after being told the same feed builds the Filter Lifecycle Report: keep the filter and its cleaning cycles there,
leave out only the Super Admin's retirement line. Follows #97 ("dont show superadmin activities in other role users").

- **One feed, three readers.** `GET /api/filters/retirements` lists every retired filter. The Retirement List shows
  them, the Filter Lifecycle Report builds its list of retired filters (and so their cycles) from it, and the cycle
  detail names who retired the filter for a cycle that a retirement ended with no step of its own. Dropping the row
  from the feed would have removed the operators' cleaning cycles of that filter from other roles' Lifecycle Report.
- **The rule** (`getRetirements`): decided on the filter's NEWEST `FILTER_RETIRED` row (the one the feed already uses).
  When its `user_role` is `SUPER_ADMIN` and the viewer is not, the row keeps the filter (id, name, set, AHU, Block,
  pre-retire parent) and sends `retirementRecordHidden: true` with `retiredBy`, `retiredByName`, `retiredAt`,
  `remarks`, `terminationReason` and `manualRecord` all null: nothing of the Super Admin's record leaves the server.
  A row with no role (system) stays shown; a filter retired again by another role after a Super Admin is shown with
  that role's record; a missing viewer role hides it (fails closed). The Super Admin sees every row unchanged.
- **The web** has ONE check, `isHiddenRetirement` (`apps/web/src/lib/manual-record.ts`): the Retirement List leaves
  such a row out (list, tiles, PDF / Excel, record count); the Lifecycle Report keeps the filter and its cycles and
  shows no "Retired" line (screen, PDF, Excel); the cycle detail names no one from it.
- **A retirement keyed in by hand** in Filter Data Management is the Super Admin's work (its row carries the Super
  Admin's role, whoever it names as performer), so it is hidden too, as hand-entered replacements already were. So the
  LOG-08 "Entered manually" note (#78) on a retirement now reaches only the Super Admin. A workflow retirement the
  Super Admin later EDITED keeps its original role and stays shown, with "Changed manually".
- **Not changed (cleaning records stay as they are, operator's earlier choice):** since 2026-09-24 a retirement or
  replacement that ends a running cycle writes a `CYCLE_TERMINATED` step on that cycle (performer + reason). The
  cleaning-cycle feeds read it, so the Cleaning Record, the cycle detail and the Lifecycle Report still show
  "Terminated by" the Super Admin (and the reason) for such a cycle. That was already so for a Super Admin's
  replacements. Asked separately: the operator chose to hide the name the same day, #99 (the reason stays).
- **OQ:** the Retirement List steps (TS-02 10.x, TS-04 10.x, TS-06 12.x) use the role's own retirement; none needs a
  Super Admin row.
- **Dev database (2026-12-19, read only):** 27 retired filters; the newest record of 7 is a Super Admin's, so an
  operator's list shows 20 and those 7 reach the reports with no record field; the Super Admin sees 27.
- **Guards:** `coverage-read-routes.e2e.test.ts` "#98" (6 tests, all fail on the old code); `super-admin-filter-data-
  records.test.ts` LOG-08 (a hand-entered retirement); web `retirement-list-page`, `filter-lifecycle-page`,
  `timeline-page` "#98" (the hidden row carries a name on purpose: the pages' own rule; 5 tests fail on the old pages).

## 97. WAPT-37: the RFID Track Record hides the Super Admin's rows from other roles (2026-12-19)

**Operator 2026-12-19: "dont show superadmin activities in other role users".** Found in the WAPT review of 2026-12-15
(WAPT-37, B-08). The Audit Trail page, Debug Traces and the Replacement list never show another role what a Super Admin
did. The RFID Track Record (`GET /api/assets/identifiers/track-record`) reads the same audit rows
(`ASSET_IDENTIFIER_CREATED` / `_DELETED`) with raw SQL and skipped that rule: every role that can open it saw the tags
a Super Admin assigned or removed, with the Super Admin's User ID and reason.

- **One rule, two forms.** `lib/audit-visibility.ts` gains `auditVisibilitySql(role, alias)`, the raw-SQL twin of
  `auditVisibilityScope` (no Super Admin rows; rows with no role, i.e. system actions, stay visible; none of the
  console actions). `audit-visibility-sql.test.ts` runs both on the same rows of the test database and requires the
  same result. A new raw-SQL reader of `audit_trail` that a non-Super Admin can open uses it.
- **Applied inside the shared part of the query** (`ev`), so the total, the page and the export agree. The role comes
  from the session (`req.user.role`); a missing role hides the rows (fails closed).
- **A Super Admin still sees every row**, and the Super Admin's own edit of a track-record row is unchanged.
- **Side effect (explained with option A on 2026-12-17; the operator's answer above chose that behaviour):** a tag a
  Super Admin assigned has no Assigned row for other roles; the tag itself still shows on the filter. A search by the
  Super Admin's User ID finds nothing for them. At a site where the Super Admin assigned the tags, other roles may see
  a short or empty page (and no "Export as PDF" button, which shows only when a record is listed) until a normal role
  has assigned or removed a tag; the OQ report steps need such a tag first.
- **OQ:** the approved steps (TS-02 13.x, TS-04 12.x, TS-05 9.x, TS-06 18.x, TS-08 9.x) open, filter and export the
  page as that role; none needs a Super Admin row. Their "all events shall be listed" now means all the events that
  role may see, as on the Audit Trail page.
- **Not changed here (asked separately):** other pages that still show a Super Admin's work to other roles, e.g. the
  Retirement list (`retiredBy` from the `FILTER_RETIRED` row; the Replacement list already hides such rows). The
  Retirement list was done the same day: #98.
- **Guards:** `identifiers-templates.e2e.test.ts` "WAPT-37" (Operator-like, RFID and Admin roles see exactly the Super
  Admin's list without the Super Admin's 8 rows; a system row stays; count and page agree; fails on the old code with
  12 rows instead of 4); `rfid-track-record-paging.test.ts` (the rule sits inside `ev`; paging holds for both views);
  `audit-visibility-sql.test.ts`.

## 96. WAPT-36: every Configuration save checks the request before the password (2026-12-17)

**Operator 2026-12-17: "A".** Found in the WAPT review of 2026-12-15 (WAPT-36, B-07): three Configuration saves took
the electronic signature BEFORE their own checks, against D03-09, so a request that was going to be refused still
cost a password and wrote a `REAUTH_*` row. The code check found the same order in six more saves; all are fixed.

- **Roles & Access save** (`PUT /api/config/roles/:role`): the role exists, the caller may change it, and the caller
  holds every permission the save would grant. All of this now runs in `configService.prepareRoleConfig`, which the
  route calls BEFORE `UPDATE_ROLE_CONFIG`. `updateRoleConfig` runs it again.
- **Generic settings saves**: password policy (BEFORE both of its gates), session, date & time, pagination, export
  limit, backup format, branding, offline cache and User ID. They use `configService.validateConfigUpdate`, the same
  strip / merge-over-stored / schema check `updateConfig` runs.
- **E-signature policy** (`validateActionReauth`: schema plus known actions and roles), **audit templates**
  (`validateAuditTemplates`) and **field labels** (`validateFieldIdUpdate`: label given, field exists).
- **The check reads the body without changing it.** The re-auth gate still takes `_currentPassword`. The policy and
  template checks ignore that one key, so the body password the web sends is never read as a policy row.
- **Not changed:** the saves that had no check after the signature (access matrix, export options, the schedule
  filters, report page titles, report signatories, cleaning-profile assignment). No message text changed.
- **OQ:** TS-01 step 10.15 expects the page's own message with no identity prompt; the server now agrees.
- **Guards:**
  - `e2e/wapt36-config-validate-before-sign.test.ts` (16 tests; 13 fail on the old code);
  - `config.test.ts` field-label case, which had pinned the old order ("401 before the 404").

## 95. WAPT-35: privileges are set per role only; a per-user privilege override is refused (2026-12-17)

**Operator 2026-12-17: "A".** Found in the WAPT review of 2026-12-15 (WAPT-35, B-06). `PUT /api/config/users/:userId`
stored a `permissions` map ("this user loses / gains privilege X") that nothing ever read for a decision: not the
API's permission checks (`rbac.ts`, `/me` returns the ROLE's permissions), not the web's buttons (`useCan`), not the
sidebar. No page sent one either: for a single user the Roles & Access page offers only the Sidebar tab (menu items).
A stored override would only have looked like a restriction that did not exist.

- The route answers 400 `PER_USER_PERMISSIONS_NOT_SUPPORTED` ("Privileges are set per role, not per user. Change the
  user's role, or that role's privileges.") whenever the body carries `permissions` (even `{}`), before the reason, the
  rank check and the signature: no REAUTH row, nothing stored. `configService.updateUserConfig` takes menu items and
  home widgets only.
- Not changed: per-user MENU items and home widgets (they only show or hide; the role still decides what the user may
  open). A row stored before keeps its `permissions` (inert; digilog_db had none on 2026-12-17). The read endpoints keep
  the field in their answer.
- OQ: no step sets a per-user privilege. No message an OQ step quotes changed.
- Guard: `role-user-config.coverage.test.ts` "a save carrying per-user privileges is refused before the signature"
  (fails on the old code: 200).

## 94. WAPT-33: a request from the sign-in page may not ask for a Super Admin account (2026-12-17)

**Operator 2026-12-17: "A".** Found in the WAPT review of 2026-12-15 (WAPT-33, A-11; 2026-12-10 G-04 rest). The
sign-in page's "Contact Admin" form never offers the Super Admin role (`contact-admin.tsx` filters it out), but
`POST /api/admin-requests` (public) stored a hand-made CREATE_USER request with `requestedRole: SUPER_ADMIN`. Only a
Super Admin could approve it (anyone else is refused at approval, `userService.assertCanCreate`, AZ-07), so the risk
was an approval by mistake.

- `adminRequestService.create`: a CREATE_USER request whose `requestedRole` is `SUPER_ADMIN` (any case, trimmed) is
  400 `VALIDATION_ERROR` "This role cannot be requested here", before anything is written (no request, no
  `ADMIN_REQUEST_SUBMITTED` row). Same rule as a role CHANGE to Super Admin (`validateRoleChangeRequest`).
- Not changed: an ADMIN account may still be requested (the report also suggested refusing it; operator chose the
  Super Admin only). A request stored before this rule is still refused at approval to anyone below SUPER_ADMIN.
- OQ: no step requests a Super Admin account. No message an OQ step quotes changed.
- Guard: `admin-requests.coverage.test.ts` "CREATE_USER may not ask for the Super Admin role" (fails on the old code: 201).

## 93. WAPT-77: an installed server finds the PostgreSQL tools in its own folder (2026-12-17)

**Operator 2026-12-17: "Yes, add FMS's folder".** Found in the WAPT review of 2026-12-15 (WAPT-77, with WAPT-50).
`modules/backup/pg-tools.ts` looked for pg_dump / pg_restore only in `PG_BIN_DIR` (which nothing sets) and in
`C:\Program Files\PostgreSQL\18..15\bin`, then fell back to the bare name (PATH). An installed server carries its own
tools in `{app}\pgsql\bin`, the same version as its database, and may have no separate PostgreSQL: there the Admin's
DUMP download (approved OQ TS-01 12.1) and the check of a large backup (#91) could not find them.

- `candidateBinDirs`: after `PG_BIN_DIR`, `{app}\pgsql\bin`, only when the API runs as `{app}\runtime\node.exe` (an
  installed server). A development PC's node lives elsewhere: its order is unchanged. On an install the bundled tool
  is found by its full path before any PATH lookup (WAPT-50, for these two tools).
- OQ: TS-01 12.1 stays true (and can now work on a server with no separate PostgreSQL). No message changed.
- Guard: `pg-tools-spawn.test.ts` "an FMS install looks in its own pgsql\bin first".

## 92. WAPT-23: checking a .bak file unpacks at most what the server can read, off the event loop (2026-12-17)

**Operator 2026-12-17: "A".** `POST /api/backup/validate` (no password, Admin + Super Admin; approved OQ TS-01 12.6)
unpacked a .bak with `gunzipSync` up to 2 GB: a 100 MB crafted file froze the single API process for everyone
(tablets included) and could exhaust its memory.

- The .bak cap is now `buffer.constants.MAX_STRING_LENGTH` (536,870,888 on this Node): a .bak that unpacks past it
  could never be read anyway (`.toString` fails), so no backup that restores today is refused. The unpack runs in
  zlib's thread pool (`gunzip`, promisified), so the API keeps answering meanwhile; reading the JSON afterwards is still
  on the main thread (a few seconds near the cap).
- The CSV zip's declared-size cap stays 2 GB: each entry is decoded on its own, so a large zip that works today keeps
  working.
- Operator asked: the cap never stops a restore half-way. A .bak over it is refused while the file is checked, before
  anything changes; a restore is one transaction.
- OQ: TS-01 12.5 / 12.6 messages unchanged; no password added to the check.

## 91. A backup over 100 MB is restored from the Backup page, by the Admin or the Super Admin (2026-12-17)

**Operator 2026-12-17:** restore GB backups "inside application level"; "dont give as seperate option, what ever
restore option was there now, from there only i able to restore the backup file as a admin or super admin"; "untill
restoration is done app should down, after complete automatically app should restart"; "same app backup file can
upload in the another system fms application also"; then "proceed". Asked and answered the same day: an Admin
restores a SIGNED dump of ANY size ("Yes, any size"), knowing approved OQ TS-01 12.2's "(JSON or BAK)" list becomes
incomplete (the step still passes).

- **Same section, same words.** Up to 100 MB nothing changes (TS-01 12.1-12.9). Above, the page uploads the file in
  16 MB pieces (each with its sha256, resumable; `apps/web/src/lib/large-backup.ts`), the server checks it in the
  background (`modules/backup/large-backup.ts`): a pg_dump file read to the end, the FMS tables present, no psql
  command outside its data, whose signature, whether its audit trail is this server's, and the CURRENT chain verified
  while the application still runs. The same "Backup file is valid" card, Confirm Database Restore dialog, reason and
  password follow; then "Restore in progress", and the same "Restore Successful" / signed-out result.
- **The application is DOWN from the confirm to the end and starts again by itself**, success or rollback.
  `POST /api/backup/large-uploads/:id/restore` (always signed, RESTORE_BACKUP, OD-01) writes `BACKUP_RESTORE_REQUESTED`
  (new audit action + template) and a one-time request file in `<BACKUP_DIR>\restore-requests`, and starts the new
  on-demand SYSTEM task "DigiLog Restore Database" (`register-restart-tasks.ps1`; no time limit, `-NonInteractive`).
  It runs `restore-database.ps1 -FromApp`: stops the API first, checks the request against the database (helper
  `verify-request`: the REAUTH_SUCCESS row, the request row, the user, the role still allowed) and the file (size,
  sha256, signature for anyone but the Super Admin), restores asking nothing, writes
  `<BACKUP_DIR>\restore-status\<restoreId>.json` BEFORE it starts the API again. The page waits on the public,
  id-keyed `GET /api/backup/restore-outcome/:id` (state only: every session ended with the restore).
- **Signed backups.** Every backup FILE the FMS makes ends with one trailer line
  (`lib/backup-file-signature.ts`: sha256 of the content + HMAC with `AUDIT_CHAIN_KEY`): the DUMP download, the nightly
  backup (`backup-db.ps1`), the restore tool's safety backup. pg_restore and psql read past it (checked). An Admin may
  restore only a file signed with THIS server's key (in the large way, and now a small DUMP too); any other file stays
  Super Admin only (the 2026-09-24 rule: a backup carries every user and password hash).
- **A pg_dump script of ANY size goes this way** (a young site's nightly .sql is under 100 MB): the in-app restore of
  up to 100 MB reads the app's own formats and never read a real pg_dump script. Uploads nobody restored are removed
  after 24 h by the nightly clean-up (`photo_orphan_sweep`, 00:10) and when a new upload starts, never one a waiting
  request names.
- **Another FMS system's backup:** restorable when both servers share `AUDIT_CHAIN_KEY` + `AUDIT_CHAIN_KEYED_FROM`
  (the audit trail needs it anyway); its history is never this server's, so "Restore anyway" is asked up front.
- **Found and fixed in the server tool (both modes):** it had neither #88 (it brought back the backup's copy of a
  record redacted or Super-Admin-edited after it) nor #69 (records coming back changed): helper `keep-live-copies`,
  the app's own functions, before the carry-over; a changed record counts as a new anomaly. **WAPT-28:** psql is
  locked with the helper's own random `\restrict` key before the backup streams in and never unlocked; the file's own
  pair is dropped (a file could unlock itself with its own key; checked on PG 18: a locked `\!` stops the load).
- **The page never dead-ends.** A restore the tool refuses for audit-trail problems this server did not have (new chain
  anomalies or records coming back changed) writes `refusal: AUDIT_ANOMALIES` into its status: the page then offers
  "Restore anyway" on the kept upload. A request still "queued" after 3 minutes (the task never took it) reads as failed,
  nothing changed; the tool closes expired requests before it takes a live one. An Admin is told before any password
  that the app's own SQL / CSV export needs a Super Admin.
- **WAPT-22 changes (operator: tell).** WAPT-22 (a crafted .dump plants database objects) was accepted on 2026-12-16
  because a .dump restore was Super Admin only. Now an Admin restores a SIGNED dump, and with a shared
  `AUDIT_CHAIN_KEY` a dump made on another FMS server counts as signed here: whoever controls that other server's
  database can hand this one a crafted, signed dump through an Admin. The psql lock (WAPT-28) and the INJ-06
  protection check still apply; the rest of WAPT-22 (objects a dump may create) does not get better.
- **Drills (tool test mode, a copy of the test database, 240,000 audit rows, 2026-12-17):** a custom archive and a
  plain .sql restored through `-FromApp` (request checked against the database, the app's saved chain check used,
  post-backup rows carried over, BACKUP_RESTORED as the signer, status before start); a record redacted after the
  backup kept; a file changed after its check refused with nothing changed; a failure after the load rolled back; a
  signed .sql carrying `\! echo PWNED > marker` refused by the lock (psql exit 3), the marker never written, nothing
  changed. Browser: the Admin flow on a throwaway API (upload of a 134 MB signed .sql, card, dialog, password, the
  refusal on a PC with no restore task); only the expected 409 in the console.
- **Not proven yet:** the real Windows task, the service stop and the automatic restart need a Setup build and a
  rehearsal on a throwaway install (the development PC has no FMS services).
- Downtime measured on the one-year copy (7.7 GB): about 70 minutes (safety copy 10, load 35, counts 3, chain 22);
  the check of the current chain (about 22 min / year) runs before, with the application up.
- Not covered: a power cut during the restore leaves the application stopped until `-RollBackInterrupted` (as for the
  tool run by hand); the page then reads the restore as failed (a "running" state older than 3 minutes is reported as
  interrupted).
- No permission, sidebar item, config def or migration added. Audit actions 122 -> 123, templates 187 -> 188.

## 90. WAPT-21: profile-photo uploads, at most 30 an hour per signed-in account (2026-12-16)

**Operator 2026-12-16: "b"** (of: A keep only the newest unused photo per user, B an upload limit, C no change). Found
in the WAPT review of 2026-12-15 (local, not in git), WAPT-21: `POST /api/uploads/photo` needs no permission (by
design: anyone sets their own photo on My Profile) and had no limit. Each upload writes up to 5 MB
(`MAX_UPLOAD_FILE_SIZE`), and nothing removes it until the nightly sweep (00:10, `lib/photo-orphan-sweep.ts`) deletes
unused photos older than 24 h. One signed-in account with a script could fill the data drive the database and backups
share. A 30/hour limit existed until 2026-10-10, when the operator kept only the password limits.

- **The limit:** 30 uploads an hour (`PHOTO_UPLOAD_RATE_LIMIT`, `modules/uploads/routes.ts`), counted per signed-in
  ACCOUNT (`signedInUserRateLimitKey`, `lib/rate-limit-key.ts`: `user:<id>`; the address bucket only when there is no
  user, which a signed-in route never reaches). Not per address: at a plant several people share one PC, and one
  account must not get a new budget from another address. The 31st upload in the hour answers 429
  `TOO_MANY_REQUESTS` "Too many photo uploads. Try again in <time>.", shown by My Profile where upload errors already
  appear. It is refused before the body is read: no file written. An unsigned request is 401 first and never counted.
  Every attempt counts, a refused file type too.
- **Order:** the route-level hook of `@fastify/rate-limit` runs after the global sign-in hook (`plugins/auth.ts`,
  `fastify-plugin`), so the account is known when the key is taken. Proven with the plugin registered BEFORE the
  sign-in plugin, as in `app.ts`.
- **Policy:** this is the FIFTH route rate limit (login 100/min, `/verify` 50/min, `/change-password` 50/min, the
  public user lookup 10/min, G-03, and this). Still no app-wide limit (`global: false`).
- **What it does not do:** it slows a flood, it does not cap disk use. A file stays until the sweep after it is 24 h
  old, so up to about 48 h: at worst one account can hold about 30 x 48 x 5 MB, roughly 7 GB, and several accounts
  multiply that. Keeping only the newest unused photo per user at upload (option A) is what would cap it; not done
  (operator chose B).
- **Unchanged:** no count (no permission, re-auth action, menu item, setting or audit action), no migration; the
  shared test harness (`e2e/test-helper.ts`) registers no rate limiter, so other tests that upload photos are unaffected.
- **OQ:** no approved step uploads a profile photo (the 91 local copies, decoded, case ignored: 0 hits for "photo",
  "profile picture" or "avatar"). #72 holds. Granules gets this only with a new Setup.
- Also fixed: the route's comment still said `/uploads/photos/` was public (it needs a sign-in since S9, #75).
- Guards: `e2e/wapt21-photo-upload-rate-limit.test.ts` (30 x 200, the 31st 429 with its message and no file, the same
  account from another address 429, another account on the same address 200, unsigned 401 every time; keying by
  address fails two of them), `lib/__tests__/rate-limit-policy.test.ts` (exactly five route limits, the photo one per
  account), `uploads/__tests__/photo-route-gate.test.ts`; web `profile-page.test.tsx` (the 429 message shows, Upload
  stays usable, nothing saved).

## 89. WAPT-20: the e-signature (Action Re-auth) policy is read and saved by the Super Admin only (2026-12-16)

**Operator 2026-12-16: "make it super admin only"** (after asking "only super admin configure that setting right"; the
answer was: in practice yes, but nothing locked it). Found in the WAPT review of 2026-12-15 (local, not in git),
WAPT-20: the policy that decides which role is asked for its password on which action was read and saved through
`GET` / `PUT /api/config/action-reauth`, gated on `ROLE_MANAGE` ("Manage Roles"). That toggle is configurable, so a
Super Admin can tick it for another role, and its save had no rank check: such a role could untick the password on
its own rows, or on the Super Admin's. The always-on actions (OD-01, 40 rows) were never affected (`enforceReauthAlways`
ignores the policy), and the save itself always took a password (`UPDATE_REAUTH_CONFIG`, always-on).

- **API:** `GET` and `PUT /api/config/action-reauth` are `requireSuperAdmin()` (were `requirePermission('ROLE_MANAGE')`).
  The refusal comes before the always-on signature: a refused role writes no `REAUTH_*` row and nothing else (tested).
  `GET /action-reauth/my-actions` and `/action-reauth/check` stay open to every signed-in user: every page reads them.
  This was the policy's only writer (the dynamic settings routes skip it: its def is `hasCustomPage`).
- **Web:** Config → Roles & Access shows its Re-auth tab to the Super Admin ROLE only (`canEditSignaturePolicy`,
  `role-access.tsx`); a "Manage Roles" holder keeps Roles, Permissions and Sidebar, and the page subtitle drops
  "re-authentication" for it. The standalone page `/config/action-reauth` was already Super Admin only.
- **Who loses anything:** nobody today. Only SUPER_ADMIN holds `ROLE_MANAGE` on digilog_db and in the fresh-install
  baseline, and migration `20261207120000` (#57) sets `roles.manage` off for all six roles at an upgrade. A role a
  Super Admin gives "Manage Roles" later can still manage roles, permissions and menus, but not the policy.
- **Found in the page check, fixed (older than this change):** the Sidebar tab read the user list (`GET /api/users`,
  `USER_READ`) on every visit. "Manage Roles" grants only `ROLE_MANAGE`, so a role given it without "View Users" got a
  403 there (console only, the global handler shows no 403 toast) and a "Configure by User" picker reading "No users
  found". The list is now read only when the viewer may (`useCan('users.view')`), and the picker says "Listing users
  needs the "View Users" permission." (`sidebar-tab.tsx`).
- **Unchanged:** every count (no permission, re-auth action, sidebar item, config def or audit action added or
  removed), no migration, the stored policy, `UPDATE_REAUTH_CONFIG` always-on.
- **OQ:** no approved step opens the Re-auth tab or saves the policy. Two reasons: no OQ role can open Roles & Access
  at all (`roles.manage` is off for all six roles, #57, and only SUPER_ADMIN holds `ROLE_MANAGE` in the baseline), and
  the 91 local copies, read with XML entities decoded and case ignored, never name "Role(s) & / and Access", a Re-auth
  tab, an e-signature policy or a re-authentication page (0 hits; TS-06..TS-09 only quote what "Action Re-auth asks" a
  role for, which this does not change). #72 holds. Granules gets this only with a new Setup.
- The Configuration index card for Roles & Access ("… and re-authentication") needed no change: it sits in the Super
  Admin Settings section, which no other role sees (`EXPLICIT_GRANT_KEYS` is empty, `config/index.tsx`).
- Guards: `config-service-paths.coverage.test.ts` (a ROLE_MANAGE holder: 403 on read and save even with its password,
  no audit row, `my-actions` / `check` still 200), `az08-config-reads.test.ts` (moved to the Super Admin only list),
  `static-routes.coverage.test.ts`, `od01-always-reauth.test.ts`; web `role-access-reauth.test.tsx` "is the Super Admin
  only", `role-access-sidebar.test.tsx` (no user list without View Users), `od01-always-reauth-prompt.test.tsx`. Page
  check on a throwaway copy (Super Admin and a "Manage Roles" holder): tabs aligned, no failed request from the page.

## 88. WAPT-14: a restore never undoes a redaction or a Super Admin's recorded edit of an audit record (2026-12-16)

**Operator 2026-12-16: "b"**, the choice offered as "A restore never undoes a redaction or a Super Admin's recorded edit.
For those records, the current (redacted or edited) copy is kept; everything else restores as today." Found in the WAPT
review of 2026-12-15 (local, not in git), WAPT-14: an audit row held by both the backup and the server was taken from
the BACKUP, so restoring an older backup brought a redacted payload back and reversed an audit edit. With #87 it also
broke the chain: the old row came back while the edit's record, which the backup lacks, was carried over, and the row no
longer held what its record says was written. Making the restore Super Admin only (the review's other remedy) was not
possible: the approved OQ TS-01 12.2 to 12.9 has the Admin restore a JSON / BAK backup (#72).

- **The rule (`modules/backup/live-audit-copies.ts`):** the server's copy of an audit row is kept, and the backup's
  is not loaded, when all of these hold:
  - it is the same chained row on both sides: same id, same chain position, same stored checksum;
  - the server's copy verifies with its records under #87's rules (`verifyRowWithRecords`), so only a record in the
    chain, unredacted, EXPANDED and written by `SUPER_ADMIN` or `SYSTEM` vouches for an edit; a redaction record
    vouches as in the 2026-10-22 P1 rule;
  - at least one of those records (an edit or the redaction) is NOT in the backup, i.e. the change was made after the
    backup was taken.
  Everything else restores from the backup as before. A row changed in the database with no record, or "edited" under
  a record written by another role, comes back from the backup. "Restore anyway" changes nothing here.
- **JSON / BAK (`restoreFromBackup`):** decided after the chain lock, before the trail is emptied; the kept rows are
  parked with the rows the backup lacks and are not inserted from the file. **.dump (`restoreDump`):** after the load,
  in the carry-over transaction, the kept rows are copied back from the park over the archive's copy (every column but
  id and position, matched on id + position + checksum) before anything else is carried over; a count that does not
  match fails the restore, which rolls back to the safety dump.
- **Recorded:** `BACKUP_RESTORED` gains `auditRowsKeptFromServer` (count) and `auditRecordsKeptFromServer` (the first
  100 ids); for JSON / BAK `auditRowsPreserved` no longer counts them (they are not rows the backup lacked). Logged in the
  backup module channel ("Keeping this server's copy of N audit record(s) ...").
- **Changes #69 (INJ-06):** the .dump check no longer counts a record whose server copy the restore keeps as "changed".
  Before, an archive taken before any legitimate redaction or Super Admin edit was refused (400
  `BACKUP_AUDIT_CHAIN_INVALID`, changed records) and needed "Restore anyway". Any other changed record still refuses;
  its reason now reads "changed here without a recorded redaction or Super Admin edit, or changed in the file" (was
  "redacted or edited here after the backup was taken, ..."), on the refusal and on the Backup page.
- **Not covered: deletions.** A row the Super Admin deleted after the backup comes back with the backup. Measured on the
  copy, JSON and .dump: the row is back and verifies, its deletion record is carried over, Verify Chain stays intact and
  no longer counts that deletion. Asked separately; the 2026-10-22 rule "a restore must not undo a deletion" covers only
  rows an earlier failed restore parked.
- **Not covered yet: the server tool** (`scripts/restore-database.ps1`, Start menu "Restore database from backup"). Its
  carry-over keeps only the rows the backup lacks (`preserveUnbackedAuditRows`), so a restore run from the server still
  brings back the backup's copy of a record redacted or edited after it, and it has no #69 changed-record check either.
  Found 2026-12-17; closed with the in-app restore of large backups, which runs through that tool.
- **Time:** on the one-year copy (`digilog_perf`, 7,407,660 audit rows) the two reads take about 4.4 s on the live
  trail (JSON / BAK, inside its 300 s transaction) and about 7.1 s on a park (no index, read whole). The .dump check's
  own read transaction was given the restore's limits (`timeout: 300_000, maxWait: 30_000`): Prisma's 5 s default
  would have failed every .dump restore of a site that size.
- **OQ:** TS-01 12.2 to 12.9 stay true (the Admin's JSON / BAK restore, CHAIN INTACT on validate, "Restore Successful").
  No OQ step quotes the changed refusal reason: none of the 91 local copies of the OQ documents holds it (the approved
  files themselves are OneDrive online-only and were not opened); TS-01 12.6 quotes only "CHAIN INTACT".
- Guards: `modules/backup/__tests__/live-audit-copies.test.ts` (real redactions, a bulk redaction and a Super Admin edit
  through the routes; a database change and an ADMIN record that must not be kept; both directions; the put-back and
  the chain after it), the WAPT-14 tests of `backup-restore-unit.test.ts` (order and recording, JSON and .dump, a
  put-back mismatch rolls back) and `dump-audit-check.test.ts` (kept records are not counted, others still refuse).
  Proven end to end on a copy of digilog_db through the API: a JSON restore and a .dump restore of older backups kept
  the redactions and edits, brought back a row changed in the database, and Verify Chain said intact after each. No
  migration; no permission, re-auth action, route or config def added. Granules gets it only with a new Setup.

## 87. WAPT-10: a Super Admin's recorded edit or delete of an audit record verifies against its record; a row with no chain position counts (2026-12-16)

**Operator 2026-12-16: "dont consider superadmin to part 11"**, then three choices: **"Intact, with a note"**, **"Yes,
deletes too"**, **"Yes, include it"**. Found in the WAPT review of 2026-12-15 (local, not in git), WAPT-10: (a) a row with
no `chain_position` was reported `UNCHAINED_ROW` as INFORMATIONAL, so Verify Chain still said intact; (b) a redaction
record with no chain position was accepted as evidence, and tried first. The operator also asked that the Super Admin's
own record changes stop reading as a broken chain in Verify Chain and in the backup check: "if i redact and edit that
record then im doing backup it will broke right, but it should not broke". Those changes are the audit Edit
(`PUT /api/audit/:id`), the Filter Data Management replacement and retirement edits, the RFID Track Record edit (each
rewrites an audit row in place and keeps its old checksum) and the permanent delete, single and bulk (a hole in the chain).

- **(b) closed:** `evidenceFor` (`lib/audit-redaction.ts`) drops a redaction record with no chain position.
- **(a) closed in code only (operator: no database change):** a row with no chain position counts against `intact`
  (`unchainedRows` in the Verify Chain answer, the backup report and the .dump restore check; `chainReportProblemCount`
  drives the restore gate). A whole-trail check reads them, a check narrowed by `fromPosition` / `toPosition` does not
  (`includeUnchained`); the .dump check always does. `chain_position` stays nullable: the NOT NULL migration the review
  recommends was not taken.
- **A recorded change is evidence (`lib/audit-recorded-changes.ts`).** An edit's chained `AUDIT_RECORD_UPDATED` holds
  the fields it wrote (`afterValue`) and their old values (`beforeValue`). The edits of a row are undone newest first,
  each only for the fields it wrote and only after checking the row still holds what it wrote; the original must then
  verify against the row's own stored checksum. A redacted row is checked against its redaction record after the edits
  made since the redaction are undone. A deleted position is filled from the whole copy its deletion record keeps
  (DB-04, `deletedRowCopy`, `copyVersion: 2`); the copies must verify and link into the chain exactly where the rows
  were, the row after the gap and the start of the chain included. Verify Chain reports them as informational
  `EDITED_WITH_RECORD` / `DELETED_WITH_RECORD` and counts them (`recordedChanges: { edited, deleted }`); the backup
  check counts `editedWithRecord` / `deletedWithRecord`, and the backup page says CHAIN INTACT with a note naming them.
  The audit list / detail `integrityValid` use the same rule.
- **Who may vouch:** a change record in the chain, unredacted, whose own checksum covers every column (EXPANDED; keyed
  v3 on an install), written by `SUPER_ADMIN` or `SYSTEM` (`RECORDED_CHANGE_ROLES`; SYSTEM is the one-time guest purge,
  #48). `AUDIT_DELETE` can be granted to another role: that role's deletions still read as a broken chain (the
  operator's exemption is the Super Admin's). A deletion record also vouches for the change records it deleted,
  through their copies.
- **Still tampering:** a change made in the database with no record, a field changed again after its recorded edit, a
  deletion with no record (trigger disabled), and any change whose record may not vouch. An older record that does not
  hold what this needs (a deletion before DB-04 kept six fields) is no evidence: that change still reads as broken.
- **The writers, tightened:** every edit locks its row after the chain lock and refuses 409 `CONCURRENT_CHANGE` when
  the row changed since it was read (`assertAuditRowUnchanged`), so the record holds exactly what was replaced. The
  Filter Data Management replacement edit, the retirement edit of its date / performer / remarks and the RFID Track
  Record edit refuse a REDACTED row with 409 `REDACTED` before the signature (`refuseRedactedAuditRow`; the audit Edit
  already did; a retired filter's own fields still save). The one-time guest purge (#48) now takes the chain lock and
  keeps each deleted row whole (it kept six fields). Edits answer `chainBroken: false`; signature meanings, dialog
  warnings and descriptions say what happens now.
- **Limit, unchanged:** on an UNKEYED chain anyone with database access can recompute every checksum, these records
  included. Every install is keyed (#64).
- **Risk:** a database holding rows with no chain position (old restores of pre-chain JSON backups) now shows
  ANOMALIES FOUND, and its backups need the restore acknowledgement. digilog_db and digilog_test_db have none; the
  Granules server (installed fresh after 2026-12-03) was not checked.
- **OQ:** TS-01 12.6 "Audit Trail Integrity CHAIN INTACT" stays true; no other step of the 20 approved documents quotes
  a changed text.
- Guards: `lib/__tests__/audit-recorded-changes.test.ts` (trust rules, newest-first undo, forged twins, gaps, the backup
  check, `assertAuditRowUnchanged`), `e2e/wapt10-recorded-changes.test.ts` (through the routes: edit, single and bulk
  delete, another role's delete, database changes), the WAPT-10 blocks of `super-admin-filter-data-records` and
  `super-admin-record-edit`, `audit-routes.coverage` (`integrityValid`), `dump-audit-check.test.ts`,
  `audit-verify-mutation.test.ts`, and the web `backup-page` tests. The old code has neither recorded-change kind, so
  they fail on it. No migration; no permission, re-auth action, route or config def added. Granules gets it only with a
  new Setup.

## 86. WAPT-07: an account is managed only by a HIGHER rank; an Admin account by the Super Admin (2026-12-16)

**Operator 2026-12-16: "only super admin can manage an admin".** Found in the WAPT review of 2026-12-15 (local, not in
git): the rank check on account management (`assertCanManageTarget`, audit C2 2026-07) refused only a HIGHER rank
(`target > caller`), so one ADMIN could manage another: reset its password and read the temporary password (then sign
in and sign as that Admin), unlock, enable, disable, lock or edit it, approve its Forgot Password / Unlock / Enable /
Disable / Modify requests, decide its reset requests, and read or change its per-user overrides.

- **One rule, `canManageAccount` (`packages/shared/src/account-management.ts`)**: the Super Admin manages every account;
  anyone else only an account whose role ranks strictly BELOW its own (`targetLevel < callerLevel`), and nothing when a
  rank is unknown. The same rule role management already used (`role.service.ts`). `assertCanManageTarget` calls it, so
  every existing caller changes at once: user edit, enable / disable, lock, unlock, reset password, reset-request
  approve AND reject, the admin-request approvals (FORGOT_PASSWORD / UNLOCK / ENABLE_ACCOUNT / DISABLE_ACCOUNT through
  `loadManageableTarget`, MODIFY_USER through `assertCanUpdate`) and the per-user overrides (`assertMayConfigureUser`,
  read and save). Its missing-role refusals are unchanged. Message: "Only a higher role can manage this account: an
  Admin account is managed by the Super Admin" (403).
- **Before the signature (D03-09)**: every refusal above already ran before the password, except a reset-request
  REJECT, which met the rank check only after it. The route now calls `assertResetRequestReachable` first for a reject
  too. Tested with the password sent and each action's re-auth switched on for ADMIN: no `REAUTH_*` row, nothing changed.
- **An Admin's OWN account** is of its own rank, so it is out of reach through Users too (edit, disable, reset). My
  Profile (`PUT /api/auth/profile`: name, e-mail, department, photo) is unchanged. The own-role rule ("Cannot change
  your own role") now only answers a Super Admin.
- **The lists say so**: `GET /api/users/reset-requests` carries `outOfReach` per row; `GET /api/admin-requests` marks a
  PENDING account request `targetOutOfReach` (computed for the caller, `accountReachFor`). The web (`useAccountReach`,
  the same shared rule with the ranks of `/api/roles/active`) shows View in place of Edit and no account action on such
  a row, a read-only edit page, no Approve / Reject on such a reset request, no Approve on such an admin request
  (Reject stays: rejecting changes no account), and a note in place of a peer's overrides on Roles & Access. An unknown
  rank hides nothing: the server decides.
- **Not changed (operator's call, asked)**: who may CREATE or PROMOTE to a role (`create()` / role assignment keep
  `>`): an Admin can still create an ADMIN account, or reset a lower account and then raise it to ADMIN. Nor the
  pending counts / notices, which still count requests an Admin cannot decide. Rejecting a peer's ADMIN REQUEST is
  allowed, rejecting a peer's RESET request is refused (that check was already there, C2).
- **Shipped ranks**: SUPER_ADMIN 6, ADMIN 5, SUPERVISOR 4, QA 3, MANAGER / SHIFTOFFICER / OPERATOR 1. Only ADMIN and
  SUPER_ADMIN hold user-management permissions there, so the only change in practice is Admin over Admin. A role given
  user rights later manages only roles BELOW it (a level-1 role manages no level-1 account).
- **OQ**: TS-01 names no role for its test user, but steps 6-9, 13 and 18 pass only if that user is not an Admin (or
  the step is done by the Super Admin), and 17.4's locked test Admin is unlocked only by the Super Admin now.
- Guards: `e2e/wapt07-same-rank-accounts.test.ts` (fails on the old code: 5 of 8), `account-management.test.ts`,
  `user.service.test.ts` WAPT-07 block, the web `user-list-page` / `user-edit-page` / `reset-requests-page` /
  `admin-requests-page` / `role-access-sidebar` WAPT-07 tests (fail on the old pages). No migration; no permission,
  re-auth action, sidebar item or config def added (web hooks 31 -> 32, `use-account-reach.ts`).
  Granules gets it only with a new Setup.

## 85. WAPT-06: notification rules, user groups, delivery logs and the template list are Super Admin only on the API too (2026-12-16)

**Operator 2026-12-16: "super admin only".** Found in the WAPT review of 2026-12-15 (local, not in git): the Notification
Rules and Notification Logs pages are Super Admin only in the web (`main.tsx` `RequireRole roles={['SUPER_ADMIN']}`,
Configuration card in `superAdminCards`), but their API took `CONFIG_READ` / `CONFIG_UPDATE`, which the ADMIN role holds.
So an ADMIN could, through the API alone, change or switch off every notification rule (who is told about a locked
account, an overdue PM, a failed backup), add or remove members of the user groups those rules send to, read every
delivery log (recipients' e-mail addresses and phone numbers, message text) and delete log rows. The rule against this
was already written down ("a page that is SUPER_ADMIN-only in the UI is SUPER_ADMIN-only on the API", 2026-10-22 and
AZ-08) and these modules had been missed.

- **19 routes now `requireSuperAdmin()`**: all 8 of `/api/notification-rules`, all 7 of `/api/user-groups`, and on
  `/api/notification-settings` the delivery logs (`GET /logs`, `GET /logs/stats`, `DELETE /logs/:id`) and the template
  list (`GET /templates`). Every route of those three modules is now Super Admin only, except the e-mail OAuth2
  callback (`GET /email/oauth2/code`), which has no signed-in user and checks its own state. The refusal comes BEFORE
  any password check: a refused role writes no `REAUTH_*` row (tested with the role named on the policy row).
- **The rule's Test button is signed**: `POST /api/notification-rules/:id/test` sends real messages to the rule's
  real recipients and asked for nothing. It now takes the rule's own Action Re-auth row, `MANAGE_NOTIFICATION_RULES`
  (policy-driven, like saving a rule), after the 404 (D03-09). The page goes through `reauth.executeWithResult`
  (a bare post would have turned a ticked row into a 401 toast). Out of the box that row names no role, so nothing
  changes until a Super Admin ticks it.
- **Configuration Access grid**: `notification-rules`, `notification-logs`, `notification-email`, `notification-sms`
  hidden (`HIDDEN_MODULE_KEYS`, `access-matrix.tsx`). Their cards are Super Admin only and their APIs now too, so a
  grant there opened nothing (the shipped install baseline grants ADMIN all four; digilog_db rules + logs). The stored
  grants stay, inert, as with `datetime`.
- **Unchanged**: the hiding of SUPER_ADMIN members in the group member list (now unreachable for anyone else),
  every count (no permission, re-auth action, sidebar item or config def added or removed), no migration. The
  Notifications bell (`/api/notifications`, every user's own) is a different module and untouched.
- **Noted, not fixed (no risk today)**: (a) several of these handlers look the record up AFTER the password check
  (rule PUT / DELETE / toggle, group PUT / DELETE / add / remove member, log DELETE), against D03-09; with the shipped
  policy nobody is asked a password there, and only a Super Admin reaches them now. (b) The rule test send writes no
  audit row, unlike the e-mail / SMS tests (SEC-03).
- OQ: no approved step (TS-01..11 + Protocol) uses Notification Rules, user groups or the delivery logs; the Admin's
  steps use the Notifications bell. #72 holds. Granules gets this only with a new Setup.

## 84. WAPT-02: the AHU Filter Set mode is Super Admin only, with a password every time (2026-12-16)

**Operator 2026-12-16: "give that only for super admin, and also add that option in sidebar option for only superadmin
now, if in future if i want then i can able to give to other role users also".** Found in the WAPT review of
2026-12-15 (`docs/production-readiness/2026-12-15-wapt-review/`, local, not in git) and shown live on a throwaway copy:
a Shift Officer, with no Configuration menu, typed `/config/ahu-filter-set-config`, set an AHU to "Disabled (skip PM)"
and saved with NO password. That AHU's overdue PM disappeared from My Tasks. The page took PM_READ / ASSET_VIEW to open,
`PUT /api/pm-schedules/ahu-configs/:ahuId` took PM_UPDATE (held by the Shift Officer through `pm.edit`), and its
signature was the policy-driven `UPDATE_CONFIG_PAGE`, which the shipped policy asks of ADMIN and SUPERVISOR only. The
mode decides which filters a PM visit counts, so it changes whether PM work is owed: a rule, not a page setting.

- **Own permissions**, held by no role in the shipped set-up (no migration: nobody has anything taken away by data,
  the code no longer accepts PM_* for it; Super Admin bypasses as always): `AHU_FILTER_SET_VIEW` (the page, the list
  `GET /api/pm-schedules/ahu-configs`, which accepts either permission) and `AHU_FILTER_SET_UPDATE` (the change).
  Permission constants 112 -> 114.
- **Own toggles and menu item**, so a Super Admin can give it to a role later on Roles & Access: tree group
  `ahu-filter-set` with `ahu_filter_set.view` (grants VIEW only; first, so ticking the menu item re-grants just the view)
  and `ahu_filter_set.edit` (grants UPDATE + VIEW, gate UPDATE, re-auth `UPDATE_AHU_FILTER_SET`). Feature privileges
  93 -> 95, sidebar items 29 -> 30 ("AHU Filter Set", after PM Schedules). No role's `sidebarItems` is backfilled (as
  AHU / FCR): a role sees the item only with the permission AND the item ticked. `pm.edit` no longer reaches it
  (`ahu-filter-set-catalog.test.ts`: only `ahu_filter_set.edit` grants the UPDATE permission).
  Checked 2026-12-16 (read-only): every shipped role (install baseline), and every role on digilog_db, stores an
  explicit menu list, none holding the item or the permissions, so no routine save adds them. One edge: a NEW custom
  role has no stored list, so its first Sidebar save starts with every item ticked (existing design) and would give it
  View of this page with every other page's; untick it there. Change is never granted that way.
- **Password every time, everyone, Super Admin included**: new re-auth action `UPDATE_AHU_FILTER_SET`
  (`enforceReauthAlways`, OD-01: it changes a rule), in `ALWAYS_REAUTH_ACTIONS`. Re-auth actions 141 -> 142, always-on
  39 -> 40. The page goes through `useReauth` unchanged: the change goes out unsigned, the server answers 401, the
  prompt asks once and the call runs again. `UPDATE_CONFIG_PAGE` no longer covers it.
- **The web**: the route is gated on the two new permissions (a typed URL is Access Denied for every shipped role but
  Super Admin), the dropdowns on `useCan('ahu_filter_set.edit')` (they also lit for CONFIG_UPDATE, which the server
  never accepted), the Configuration card stays Super Admin only (`requiredRole`), and the page is hidden from the
  Configuration Access matrix (a grant there would do nothing; the stored SUPERVISOR entry stays, inert).
- **Found while there, fixed**: the save took ANY asset id; a block, area or filter id got a `pmFilterSetMode` and an
  audit row naming it an AHU. It now finds only an ACTIVE AHU (`assertCanUpdateAhuFilterSetMode`, before the signature),
  else 404.
- **Menu highlight (web, found in the browser check)**: an item lit when the page address STARTED with its own, so
  Configuration (`/config`) lit together with Equipment Groups (`/config/equipment-groups`, already so) and the new
  item. Now only the visible item with the longest matching address is current (`sidebar.tsx` `activeHref`).
- **Not changed (still open, WAPT-02 part 3)**: a mode change still applies at once to visits already open, so it can
  settle an open deviation. Freezing the counted set per visit is a separate decision.
- OQ: no approved step uses this page, lists a role's whole menu, or names its permissions (checked read-only, TS-01..11
  + Protocol), so #72 holds. The fix reaches Granules only with a new Setup.
- Record: `tasks/role-privileges-baseline/2026-12-07/answers.md` item 49; `maps.json` regenerated (it also lacked
  `DELETE_PM_SCHEDULE` in the always-on list since 2026-12-14).

## 83. Text is stored exactly as typed; S16 closed without widening the HTML cleaner (2026-12-15)

**Operator 2026-12-15: "Save exactly as typed".** Found while checking S16 (the audit's "sanitisation is opt-in"
item, which suggested cleaning more text fields): the cleaner the API already ran on 11 kinds of text,
`lib/sanitize.ts` `stripHtml` / `sanitizeStrings` (sanitize-html with `disallowedTagsMode: 'recursiveEscape'`), did not
remove markup, it turned `&`, `<` and `>` into `&amp;`, `&lt;` and `&gt;` before saving. Effects:

- a cleaning stage remark "dp > 2 mm OK" was saved, and shown in the Cleaning Record, its PDF and Excel, as
  "dp &gt; 2 mm OK": a GMP record that does not say what the operator wrote (also bypass / terminate / start
  justifications, admin-request remarks, replacement execution remarks);
- a user's or a requester's name or department "R&D" showed "R&amp;D", and an e-mail showed it escaped twice;
- a replacement-schedule upload row for an AHU named "AHU 1&2" was refused ("No AHU named "AHU 1&amp;2"");
- an equipment group's gateway Reading URL with a query (`?a=1&b=2`) was saved as `?a=1&amp;b=2`, so the gateway
  was asked for a parameter `amp;b`;
- a name inside its length limit could overflow its column once escaped (VAPT-5's 500).

It protected nothing: every place that shows stored text treats it as text. React escapes on render (the web has no
`dangerouslySetInnerHTML` / `innerHTML`), PDFs and Excel files hold text, and e-mail templates escape each value in HTML
mode (`notification-delivery/template-engine.ts` `resolveTemplate`; the subject through `safeSubject`). The 2026-07-04
audit had already reverted a wider rollout for this reason, and `sanitize.test.ts` pinned the mangling as "lossy, known".

- `lib/typed-text.ts` (`typedText`, `trimStrings`) replaces it at all 11 call sites: the text is trimmed and kept as
  typed. `trimStrings` keeps the old shape (nested objects, arrays, skipped keys such as passwords) and now leaves a
  Date or other class instance as it is.
- The stage remark's "markup only, nothing readable survives" refusal is gone with it: it could not happen under
  `recursiveEscape` either.
- `sanitize-html` (and its types) is removed from `apps/api/package.json`; `typed-text.test.ts` fails if API source
  imports it or `lib/sanitize` again. **Escape at output, never at input**: a new place that puts stored text into HTML
  calls `escapeHtml` there.
- S16 is therefore closed by NOT widening the cleaner (doing so would have spread the defect to more records).
- Records saved before this change keep their escaped text: none on digilog_db (checked users, filter events, cycles,
  admin requests, equipment groups, replacement rows and executions, audit trail). **Installed servers (Granules) were
  NOT checked**; on the next visit, count read-only with `to_jsonb(row)::text ~ '&(amp|lt|gt);'` per table.
- **Operator 2026-12-15: "yes correct the Granules rows at next upgrade".** Done ONCE, at the upgrade that carries
  this change, by the system (`lib/typed-text-restore.ts`, start-up step `typed_text_restore`):
  - which rows: user full name + department; equipment group name + Reading URL and the instruments' description,
    serial number, instrument ID, unit, response key (the old cleaner escaped the whole saved group, instruments
    included); PENDING admin requests' requester name + requested department (an approval copies them into the new
    account, `newAccountFrom`, so a request made before the upgrade would bring the escaped text back). Records
    stay as saved: filter events, cycles, remarks, replacement rows and executions, decided requests, filter
    attributes (approved records, #58), the audit trail, old version snapshots.
  - how: migration `20261215100000_typed_text_restore_marker` (data only) leaves the marker
    `pending-fix:typed-text-restore` ONLY when such text exists; the step, at API start, decodes in ONE pass
    (`&amp;` `&lt;` `&gt;` only: the cleaner decoded every entity first and escaped just those three, quotes never;
    measured before the package was removed), takes a version snapshot of each changed equipment group first
    (Phase A.4), removes the marker and writes ONE `TYPED_TEXT_RESTORED` audit row (`system`, every value before
    and after, LAST), all in one transaction. Nothing found = marker removed, nothing written. New audit action +
    template (audit actions 121 -> 122, templates 186 -> 187).
  - once, never at every start: text is saved as typed now, so a later "&amp;" may be what someone typed. Without the
    marker nothing happens, so restoring a backup taken before the upgrade brings its escaped text back and it is NOT
    corrected again (as the guest purge, #48). Text a directory (LDAP) sign-in wrote never went through the cleaner;
    a directory name holding a literal "&amp;" would be decoded too (none expected).
  - A Super Admin can see it on the Services page (start-up steps) and in the Audit Trail.
- No OQ step types `&`, `<` or `>` into any of these fields (all 12 approved documents searched); the change can only
  make a typed value read back as typed.

Guards: `lib/__tests__/typed-text.test.ts` (as typed, trimmed, skipped keys, Date kept, no sanitize-html import),
`coverage-advance-bypass.e2e.test.ts` (a final stage remark "final <i>stage</i>: dp > 2 & OK" stored exactly),
`replacement-schedule/__tests__/upload.coverage.test.ts` (an AHU named "... & <B>" is found by the upload),
`e2e/error-leak-prisma.test.ts` (the 90-character VAPT-5 name full of & < > is stored exactly; a name over the limit
is refused by validation with no Prisma internals; `lib/__tests__/error-handler.test.ts` still pins P2000 →
VALUE_TOO_LONG), `auth-routes.coverage.test.ts` (a 99-character profile name with < and & is stored as typed),
`admin-requests.coverage.test.ts`, `coverage-start-cycle.e2e.test.ts`, `workflow-tasks.coverage.test.ts`,
`users/__tests__/user.service.test.ts` (the department limit counts "&" as one character). The e-mail body stays
escaped at output: `notification-dispatcher.test.ts` (a value `Tank "A&B" <north>` reaches the body as
`&quot;A&amp;B&quot; &lt;north&gt;` and the title escaped) and `delivery-service.test.ts` (`<script>` in a value →
`&lt;script&gt;` in the body). Every e-mail body is a template resolved in `html` mode (the rule dispatcher, or the
fixed test message); the web has no HTML sink (`dangerouslySetInnerHTML`, `innerHTML`, `srcdoc`, `DOMParser`,
`createContextualFragment`, jsPDF `.html(`: none). The one-time restore: `lib/__tests__/typed-text-restore.test.ts`
(the measured stored -> typed pairs, one pass, the exact inverse of the old escaping, nothing else touched) and
`e2e/typed-text-restore.test.ts` (with the marker: user, pending request, group + instrument restored, a version
snapshot holding the old text, one audit row, marker gone; a second run and a run without the marker change
nothing, so a literal "&amp;" typed after the upgrade stays; a decided request keeps its text).

## 82. Security audit: the remaining INFO findings (LOG-10, DB-13, DB-14, INF-13, G-07; AUTH-08 and FE-09 closed without a change) (2026-12-15)

**Operator 2026-12-15: "skip P-7 and LOG-09, continue other fixes".** P-7 (compressed API answers, needs the new
package `@fastify/compress`) and LOG-09 (automatic alerts, a new feature) are NOT done, by that decision. No change
below touches anything an OQ step does or reads (no message, page, column, menu, folder or format list).

- **LOG-10** the audit-action registry keeps entries nothing writes (21 CFR §11 never-delete policy), so reading it
  suggested coverage that does not exist (for example a refused request, 403, is only a security-log line, never an
  audit row). `NOT_EMITTED_AUDIT_ACTIONS` (`packages/shared/src/types/audit-actions.ts`) now names exactly the 34
  entries no code writes, with what is written instead where there is something (idle sign-out = LOGOUT, a role
  change = USER_UPDATED, a report download = REPORT_GENERATED). Nothing is removed or renamed.
- **DB-14** (lock order) was already fixed by DB-08 (#60/#61, 2026-12-10): both places the audit cited (the Filter
  Data Management retirement edit and generic delete) now write their rows first and the audit row last. The only
  transactions that still take the audit-chain lock early lock nothing after it but audit_trail rows (redact, edit,
  delete, the record edits; the F-24 order), plus the restore, which takes it first on purpose before its TRUNCATE.
  New guard: the exact list of `lockAuditChain` call sites; a new one fails until it is reviewed.
- **DB-13** `ahu_state_requests.ahu_id` is `ON DELETE RESTRICT` (was CASCADE; migration
  `20261215090000_ahu_state_requests_restrict`, `schema.prisma`). A hard delete of an AHU row, straight or through the
  asset_instances mirror trigger, can no longer erase its signed ON/OFF requests; it is refused. The app never
  hard-deletes a Block, Area or AHU (it deactivates them; the two console hard deletes remove filters only), so nothing
  the app does is refused. Restore empties tables with `TRUNCATE ... CASCADE`, which ON DELETE rules do not affect. The
  migration is safe to run twice: an in-app restore of a pg_dump archive taken before 2026-12-15 brings the CASCADE rule
  back (and an older `_prisma_migrations`) until the next upgrade re-applies it; harmless meanwhile, as no app path
  hard-deletes an AHU. Deliberately NOT added to `verify-migrations.required.sql` / the restore's protection check:
  that would refuse such an archive at restore. The test fixture now deletes an AHU's requests before the AHU.
  Applied to digilog_db + digilog_test_db; drift guard PASS (307 objects). Reaches customers with the next Setup.
- **INF-13** install secrets no longer outlive the child that needs them. `apply-schema.ps1` runs in its caller's
  process (provision-db, upgrade, restore-database), so `DATABASE_URL` (with the app database password),
  `INITIAL_ADMIN_PASSWORD` (the superadmin password typed in Setup) and `SEED_INSTALL_BASELINE` stayed set for every
  later child of Setup (WinSW, netsh, openssl, schtasks). They are now put back as they were in its `finally` (removed
  on an install). `upgrade.ps1` drops `PGPASSWORD` right after each of its four psql / pg_dump calls (it stayed set
  for node, schtasks and the database restart, which waits with `pg_isready` and needs none), and its throwaway seed
  password comes from the CSPRNG instead of `Get-Random`. Checked that nothing after `apply-schema.ps1` read the
  leftover value (every restore helper call after it sets its own; install.ps1 starts no node child that reads it).
  NOT rehearsed on a real upgrade (needs the next Setup rehearsal); the apply-schema part was run for real in the test.
- **G-07** a `.env` other than the configured settings file is named by the deployment check (`GET
  /api/deployment-check`, Super Admin; sub-check `stray_env_files`, WARN, the file names only, never their values):
  in the API folder, next to the Prisma schema, or in the working folder when it is not the file the API was told to
  read. Setup already never ships one: the installer build generates the Prisma client in a `git archive` clean room
  (the client records no .env path) and refuses any `.env` in the payload, and the service names its file
  (`DOTENV_CONFIG_PATH` = digilog.env); both are now locked by tests. The audit's Swagger-on observation was this dev
  tree (`apps/api/.env` recorded in the dev-generated client).
- **AUTH-08** closed by measurement, no change. 30 wrong sign-ins each, interleaved, in-process with LDAP off:
  known User ID median 555 ms (p90 629, max 634), unknown 533 ms (p90 608, max 623). The ranges overlap; bcrypt is
  most of both. The audit rated it "only worth fixing after AUTH-05", and the user lookup returns whether an account
  exists (with its real name and role) by operator decision, rate-limited 10/min since G-03: existence is disclosed
  more cheaply by design. A fixed minimum answer time was considered and not added (it slows every refused sign-in
  and closes nothing the lookup leaves open). Residuals recorded, not fixed: forgot-password returns at once for an
  unknown User ID (a known one writes a request, its audit row and a notification); with LDAP on, an unknown User ID
  makes a directory round trip.
- **FE-09** closed by S9 (#75), no change: the tablet loads no image cross-origin any more. Profile photos come
  through the token as a `blob:` address, the branding logo is stored inline (`data:`, checked on digilog_db), the
  default logo and checklist captures are the page's own. Helmet's CORP `same-origin` therefore blocks nothing.
- **INF-15 not done here**: a CSP inside the APK and a ServerScan limited to the API port change the WebView and the
  tablet's server discovery; they need a device check with a rebuilt APK. Kept for the next APK build with the operator.

Guards: `lib/__tests__/audit-actions-not-emitted.test.ts` (LOG-10, both directions; fails on a listed action that is
written and on an unlisted one that is not), `lib/__tests__/audit-chain-lock-sites.test.ts` (DB-14),
`ahu-state/__tests__/ahu-state.e2e.test.ts` "DB-13" (a direct and a mirrored hard delete are refused, the request
stays; fails with CASCADE), `lib/__tests__/windows-scripts.test.ts` "INF-13" (apply-schema run for real: the children
get the values, the caller has none afterwards and keeps one it had; fails on the old script; every PGPASSWORD span
holds one psql / pg_dump and every such call has one; no Get-Random) and "G-07" (clean-room generate, payload refusal,
DOTENV_CONFIG_PATH), `deployment-check/__tests__/deployment-check-branches.test.ts` "G-07" (real files: none, two
strays, another working folder, the development .env that IS the settings file).

## 81. Security audit: seven INFO findings closed (AUTH-09, AUTH-10, AUTH-11, AUTH-12, AUTH-13, AZ-09, INJ-09) (2026-12-15)

**Operator 2026-12-15: "fix everything what ever not impact on documents".** None of these changes anything an OQ
step does or reads; each closes a door nothing uses today, so a future change cannot open it by accident. P-5 was
closed the same day by re-measuring (no change: the largest name look-up of an audit page piece, 1,000 cycle ids on
the one-year copy, took 212 ms on the primary-key index).

- **AUTH-09** `ldapService.authenticateUser` refuses an empty password itself, before reading the settings or opening
  a connection. An LDAP bind with an empty password is an anonymous bind that many directories accept (RFC 4513
  5.1.2), so it would have passed for any account; every caller refused it first, this one did not.
- **AUTH-10** the offline replay grant is checked with `algorithms: ['HS256']`, the method it is signed with (as
  `lib/jwt.ts` does for the session token). Before, any HMAC method with the same secret passed.
- **AUTH-11** `POST /api/auth/verify` no longer mints a verification token: it answers `{ success: true }`. Nothing
  ever accepted the token; the endpoint stays because the tablet's sign-once stage prompt uses it to check a password
  in the dialog (it reads only whether the call succeeded). Its audit row, lock counting and rate limit are unchanged.
  No web or tablet build ever read the token (no commit in the history of apps/web, apps/android or packages names
  it), so APKs already in the field are unaffected. The settings row `ldap` has one writer, `ldapService.saveConfig`,
  reached only from the checked save route (restore brings back a backup's row as it was).
  `signVerificationToken` / `verifyVerificationToken` and `VERIFICATION_TOKEN_SECRET` are kept: the secret is written
  into every installed env file and checked at boot, and removing it is installer work with nothing to gain.
- **AUTH-12** `temporaryPassword` (the answer of an approved password-reset request) joins the log redaction list, at
  every level. `_currentPassword` was already there (LOG-01).
- **AUTH-13** directory (LDAP) settings: the save's body schema lists the settings (`ldap/ldap-config-input.ts`;
  Fastify DROPS any other key, so nothing foreign is stored; the page's own requests are unaffected), and every role
  a save names (each group mapping and the default role) must be an ACTIVE role and not Super Admin, checked before
  the signature: 400 `UNKNOWN_ROLE` / `LDAP_ROLE_NOT_ALLOWED`, naming the mapping. The directory never gave Super
  Admin (`mapGroupsToRole` skips it), so such a mapping only looked as if it worked. The LDAP page no longer offers
  Super Admin and shows a stored role it does not offer as "<role> (not available)". The user edit page tells, under
  Role, that a directory account's role is set from its groups at each sign-in while the settings sync attributes
  (the server re-applies it then; unchanged). **A site whose stored settings name Super Admin or a switched-off role
  cannot save the LDAP page until that row is changed** (the page shows which).
- **AZ-09** a block-change decision with no caller id is refused (403 `SELF_APPROVAL_FORBIDDEN`), like the PM,
  replacement and filter workflows: it cannot prove the decider is not the requester. Unreachable from the routes
  (every session has an id).
- **INJ-09** the e-mail OAuth2 return address comes from one helper (`notification-delivery/oauth-redirect-uri.ts`)
  on Fastify's `req.host` / `req.protocol`: a forwarded host or scheme counts only from a proxy the server trusts
  (`TRUST_PROXY`, none by default), otherwise the request's own Host and connection. **Also fixed with it:** without
  a forwarded header the old code always wrote `http://`, though the server answers only HTTPS; the address the
  e-mail settings page showed for the Microsoft / Google app registration, and sent to them, was therefore one they
  would not return to on a direct HTTPS install. The page box, the consent link and the token exchange read the one
  helper, so the three still match exactly.

Guards: `offline-replay-token.test.ts` "AUTH-10" (an HS512 grant with the right secret is refused; fails without the
pin), `logger-redaction.test.ts` (`temporaryPassword` at three levels), `ldap-service.coverage.test.ts` "AUTH-09"
(no connection, no settings read), `block-change-requests/__tests__/service-branches.test.ts` "AZ-09",
`notification-delivery/__tests__/oauth-redirect-uri.test.ts` (real Fastify with and without a trusted proxy),
`e2e/notification-settings-routes.test.ts` (a forwarded host from an untrusted sender is ignored on all three routes),
`e2e/auth.test.ts` + `auth/__tests__/auth-routes.coverage.test.ts` + `auth.service.test.ts` (AUTH-11: `{ success:
true }`, no token minted), `ldap/__tests__/ldap-routes.coverage.test.ts` "AUTH-13" (four refusals before the signature:
nothing stored, no signature row; an inactive role; a foreign key dropped) and the web `ldap-page.test.tsx` /
`user-edit-page.test.tsx` "AUTH-13".

## 80. Security audit: P-6 closed, an in-app restore refreshes the planner statistics (2026-12-15)

**Operator 2026-12-15: "fix everything what ever not impact on documents".** No OQ step is affected: the restore
asks, answers and records exactly what it did; it only takes a few seconds longer. The finding: after an in-app
restore (JSON / BAK / SQL through `restore()`, pg_dump archive through `restoreDump()`) Postgres still planned
queries from the statistics of the database that was there before, until autovacuum's analyze reached each table, so
the first searches after a large restore could choose a full scan. `upgrade.ps1` and `restore-database.ps1` already ran
ANALYZE; the in-app restore did not.

- **One database-wide ANALYZE at the end of every in-app restore that happened** (`modules/backup/refresh-statistics.ts`
  `refreshPlannerStatistics`), after the BACKUP_RESTORED row, the session end and the password scrambling, with the
  app's time limits lifted for its own transaction (`withoutQueryTimeouts`). It changes no row and writes no audit
  record. A refusal or a rolled-back restore does not run it.
- **A failure never fails the restore** (it has already happened): logged as a warning, autovacuum catches up later.
- Measured 2026-12-15: 12 s on the one-year performance copy (12 GB, 66 tables). ANALYZE reads a sample per table,
  so the time grows far slower than the data. Neither the web page nor the server puts a time limit on the request.

Guards: `backup/__tests__/refresh-statistics.test.ts` (real test database: runs through the app's own client and
`audit_trail`'s `last_analyze` moves; a failure returns false), `backup-restore-unit.test.ts` and
`backup.service.test.ts` (called once, after the restore's audit row; never after a refusal or a failed load).

## 79. Security audit: FE-07 closed, a sign-out drops the page's data (2026-12-15)

**Operator 2026-12-15: "fix everything what ever not impact on documents".** No OQ step is affected (signing in and
out look and behave the same; only what the page keeps in memory changed). The finding (INFO): signing out moves to the
sign-in page WITHOUT reloading it, so every server answer the page held in memory (SWR) reached the next user of the
tab: until each page fetched again, they saw the previous user's notifications count, My Tasks, and the list of
actions that ask a password (`/api/config/action-reauth/my-actions`, which `useReauth` reads to decide whether to
prompt). Only a 401 sign-out reloaded the page. The server always decided every permission and signature.

- **Every sign-out and every sign-in clears it** (`apps/web/src/lib/page-data-cache.ts` `clearPageDataCache`, one
  call on the caller's cache, `useSWRConfig().mutate`): `useAuth().logout` (Sign out button, idle sign-out),
  `useAuth().login`, and the tablet's own sign-in page (`mobile-login.tsx`, which does not use `useAuth().login`).
  Nothing refetches at that moment; the pages that follow fetch on mount. Branding, mounted above the router, falls
  back to its stored copy while its data is empty (checked in a browser: the logo stays).
- **Kept on purpose:** the tablet's offline reference copies (IndexedDB: filters, tags, checklists, profiles) are site
  data the next operator needs offline; clearing them would stop offline scanning until a full sync. The tablet also
  writes `my-reauth-actions` into that store, but nothing has ever read it back (its 2026-04-25 commit: "useReauth hook
  is online-only"); left untouched (offline store, protected).

Guards: `hooks/__tests__/use-auth.test.tsx` "FE-07" (sign-out and sign-in; both fail with the two calls removed) and
`routes/mobile/__tests__/mobile-login-session-conflict.test.tsx` "FE-07". Checked in a real browser on a throwaway API
(copy of the demo database, port 3911, dropped after): Super Admin signs out through the menu, the Manager who signs in
next sees only their own notification count from the first moment (27, never the Super Admin's 86); tablet Logout then
a second operator; no console or HTTP errors.

## 78. Security audit: LOG-08 closed, hand-entered retirements and replacements say so (2026-12-15)

**Operator 2026-12-15: "continue LOG-08", "fix everything what ever not impact on documents"; the 2026-12-14 OQ answer
for this kind of change was "No new column, note in an existing cell".** The finding (INFO): a retirement or
replacement keyed in on Filter Data Management carries a performer name and a time the Super Admin chose, and the lists
showed it like any other record. The fact that it was keyed in by hand lived only on `MANUAL_RECORD_*` audit rows, which
are Super Admin only (2026-08-27 rule).

- **The lists say it, never who.** `GET /api/filters/retirements` and `/replacements` carry `manualRecord` per row:
  `ENTERED` (the record is a Filter Data Management entry, `afterValue.manualEntry: true`), `CHANGED` (an
  `AUDIT_RECORD_UPDATED` row targets it: edited on Filter Data Management or the Audit Trail), else `null`
  (`filter-operations/manual-record.ts`). The web shows "Entered manually" / "Changed manually" INSIDE the existing
  performer cell (Retired By, Performed By), and "(entered manually)" after the name in the PDF and Excel cell, the Filter
  Lifecycle Report's "by" lines and a cycle's "Terminated by" (`apps/web/src/lib/manual-record.ts`). No column, title,
  menu or message an approved OQ step quotes changed (checked against TS-01..TS-11 and the Protocol: the column lists
  are the same; testers never key in a manual record, so every row they see has no note).
- **This partly reverses the 2026-08-27 rule** that the "manual" fact is Super Admin only: lower roles now learn THAT a
  record was keyed in or changed by hand. They still never see by whom, the reason or the before / after values (those
  stay on the Super Admin only rows). A manual replacement stays invisible to lower roles, as before (rows by a Super
  Admin are hidden from them, `getReplacements`); a workflow replacement a Super Admin edited stays visible and now reads
  "Changed manually".
- **The performer must be a real user.** The console's "Performed By" was free text (a manual retirement accepted any
  name; edits looked the name up but only after the password). Now the four doors (`POST` / `PUT
  /api/super-admin/filter-data/retirements[/:id]`, `.../replacements[/:id]`) check it BEFORE the signature
  (`super-admin/performer.ts`, D03-09): an unknown name answers 404 `NOT_FOUND` `User "…" not found`, a typed User ID in
  another case is stored in the account's own spelling (`lib/username.ts`), blank = the signed-in Super Admin. The
  record's CURRENT performer sent back unchanged is accepted, so an older free-text record can still have its remark or
  date edited. The console's three performer boxes are user lists (username values; an older non-user name stays
  selectable as "(not a user)"); the Retirement / Replacement List edit dialogs already were, and send the performer
  only when it changed. **Not covered:** the Audit Trail editor (`PUT /api/audit/:id`) stays a general editor of any
  audit row and can still set any `userName` on these two record types; such a record reads "Changed manually".
- **A retirement edit that changes only an unchanged performer** no longer rewrites the `FILTER_RETIRED` row (it used to
  overwrite `user_id` with the same name, breaking the chain for nothing): `chainBroken: false`, no
  `AUDIT_RECORD_UPDATED` row.

Not changed: the other console checks of these four routes (filter not found, a bad date) still run after the password
(pre-existing). Filter events and cleaning cycles have their own `manualEntry` column, not shown to lower roles either
(related, not in this finding). Guards: `e2e/super-admin-filter-data-records.test.ts` "LOG-08" (6 tests), the web
`lib/__tests__/manual-record.test.ts`, the Retirement / Replacement List, Filter Lifecycle Report, cycle detail and
console tests. The `CHANGED` look-up reads every `AUDIT_RECORD_UPDATED` target on each list call, through the
`target_type` index: 0.23 ms on the one-year performance copy.
Checked in a real browser on a throwaway API (copy of the demo database, port 3911, dropped after): the console picker,
404 before the password, the note inside its cell (one line) for Super Admin and Manager, no Super Admin name in a
Manager's row, the lifecycle report lines, no console errors.

## 77. Security audit: AZ-10 closed, four writes that asked no password (2026-12-14)

**Operator 2026-12-14, asked three questions: "Remove the 2 API commands", "Super Admin only + same row", "Always ask
the password".** The finding (INFO): four writes were gated and audited but could not take a signature. No OQ step
names any of them (checked against the approved TS-01..TS-11 and Protocol text: templates there are upload
templates; no sweep, notification-template or PM-schedule-delete step).

- **The two sweep commands are gone:** `POST /api/users/password-expiry-sweep` (any `CONFIG_UPDATE` holder) and
  `POST /api/pm-schedules/deviations/sweep` (any `PM_UPDATE` holder). They asked no password, no web page called them,
  and they ran a job even while the Super Admin had STOPPED it. The same sweeps still run daily and from the Services
  page's Run now (Super Admin, always-on password, audited, runs a stopped job once on purpose). Both answer 404 now.
  `sweepOverdueDeviations(ctx?)` keeps its optional caller: no production caller passes one today (the daily job and
  Run now write the system actor), only tests do.
- **Message templates: Super Admin only + the rules' password row.** `POST/PUT/DELETE
  /api/notification-settings/templates*` took `CONFIG_UPDATE` (an Admin could change the wording of every outgoing
  e-mail / SMS) while their page (Notification Rules) is Super Admin only. Now `requireSuperAdmin()` + `enforceReauth(
  'MANAGE_NOTIFICATION_RULES')`, policy-driven like the rules on the same page. Checked BEFORE the password (D03-09):
  the schema, an unknown id (404), and a taken name (409 `A template named "…" already exists.`, on create and on a
  rename; the unique index still decides two saves at once, and its old answer named a "concurrent change"). The list
  stays on `CONFIG_READ`. The row's label is now "Create / Edit / Delete Notification Rule or Template" (no approved
  document quotes it). **Today that row names nobody** on this PC and in the install baseline, so template writes ask
  no password until a Super Admin ticks Super Admin on it (Action Re-auth page). Left as the policy says (operator's
  choice of a switchable row); when ticked, the web asks up front like every switchable row.
- **PM schedule delete is ALWAYS signed** (`DELETE_PM_SCHEDULE` joins `ALWAYS_REAUTH_ACTIONS`, `enforceReauthAlways`).
  It destroys a whole schedule, is Super Admin only, and its policy row named ADMIN and SUPERVISOR (install baseline),
  who cannot delete: nobody who could was ever asked. Its stored roles are left alone (always-on rows ignore them; the
  policy pages show "Always required"). History (409 `HAS_HISTORY`, DB-12) and an execution in progress are still
  refused before the password. The web page needed no change: it sends the delete, the server answers 401
  `REAUTH_REQUIRED`, the prompt opens, the retry carries the password.

Checked in a real browser on a throwaway API (copy of the demo database, port 3911, dropped after), with the template
row naming Super Admin: create and delete a template each asked the password; a taken name was refused with its
message and wrote no signature row; a PM schedule with a deviation was refused with no password asked; one with no
history went 401 → prompt → deleted, its `DELETED` row linked to the one `REAUTH_SUCCESS`; the password dialog sits
above the delete dialog (z 60 / 50) and takes a real click; the Module Guide no longer names the removed endpoint.
Console: only the browser's own lines for the expected 401 / 409s. Guards: `e2e/od01-always-reauth.test.ts` (new
`DELETE_PM_SCHEDULE` case; fails 3/3 with the old gate), `e2e/notification-settings-routes.test.ts` templates block
(Super Admin only, password, checks before it), `e2e/pm-schedules-due-tasks.test.ts` + `users-routes.coverage.test.ts`
(both commands 404), web `notification-rules-fixes.test.tsx` (+3), `pm-list-actions.test.tsx` (+1),
`always-reauth-actions.test.ts` (list = call sites).

## 76. Security audit: S10, switched-off server checks are kept and warned about (2026-12-14)

**Operator 2026-12-14, asked: "Keep switch + warning".** The Super Admin may switch off the certificate check of the
e-mail (SMTP) server and of the directory (LDAP) server, for an internal server whose certificate cannot be checked.
While one is off, anyone on the network could pretend to be that server and read its password (LDAP: every user's
sign-in password too). Before: Super Admin only (FE-02), password, audited (`tlsRejectUnauthorized` and `startTls` are
in both audit allowlists), but nothing said it was off. No OQ step names the e-mail or directory settings.

- **Kept:** the switches. The connections' rule is unchanged: off only when stored `false` (`?? true`).
- **Warning:** `GET /api/system-health/tls-checks` (SUPER_ADMIN, names only) + dashboard banner
  (`components/tls-check-banner.tsx`, next to the stored-passwords one) for as long as any is off: the e-mail
  certificate check, the directory certificate check, and StartTLS off on an ldap:// address (no TLS at all; added
  beyond the question because the connection's own test already treats it as the same loosening). One pure rule,
  `lib/tls-check-status.ts`, fed by the readers the connections use (`getEmailConfig`, `ldapService.getConfig`): no
  new reader of those rows (`config-secrets-boundary.test.ts` unchanged and green).
- **The pages can switch them on again.** The e-mail page had no control: a stored `false` was invisible there and
  every save kept it (react-hook-form sends unregistered keys). Now "Verify the mail server's certificate" (default on;
  a save writes it out). The LDAP page had no StartTLS control: now "Encrypt ldap:// connections (StartTLS)". Each
  shows an amber note while off. The LDAP page's built-in default said `tlsRejectUnauthorized: false` (the server's is
  `true`); harmless (the read always carries the stored value, Save waits for it) but corrected.

Checked in a real browser on a throwaway API (copy of the demo database, port 3911, dropped after): banner names both
switched-off checks, the e-mail box unticked with its note, the LDAP StartTLS box unticked with its note, controls
aligned, no console error, no failed request. Guards: `e2e/s10-tls-checks.test.ts` (6: none when on or not stored,
both certificate checks named, StartTLS only on ldap://, a save through the LDAP page and through the e-mail page
(its own cache clear) shows at once and clears, Admin
with CONFIG rights 403 / no sign-in 401, no stored value in the answer), `lib/__tests__/tls-check-status.test.ts` (4),
web `tls-check-banner.test.tsx` (3), `email-settings.test.tsx` (+2), `ldap-page.test.tsx` (+3). API touch points 108
files 1,472 passed; web config / dashboard / components / guards 126 files 1,610 passed; both type checks clean.

## 75. Security audit: S9 closed, a profile photo needs a sign-in (2026-12-14)

**Operator 2026-12-14: "fix all safe ones one by one".** `/uploads/photos/` was in `PUBLIC_GET_PATHS`: anyone with a
photo's address (a log, a shared screenshot, browser history) fetched it with no sign-in; the random name was its only
protection. No OQ step mentions a profile photo (checked in all 12 OQ texts).

- **API:** `/uploads/photos/` left `PUBLIC_GET_PATHS` (`plugins/auth.ts`). `/uploads/branding/` stays public: the
  sign-in page shows the logo before anyone signs in. Any signed-in role may read a photo (the header shows your own;
  nothing shows anyone else's).
- **Web:** an `<img>` cannot send the token, so the two places that show a photo (header, both avatars; My Profile,
  card + photo field) go through ONE hook, `hooks/use-photo-src.ts`: fetch with the token, show from a `blob:` address,
  release it on change / unmount; a photo that cannot be loaded shows the initials (no message). Not through
  api-client, whose 401 handling signs the user out. The token goes only to `/uploads/photos/...` paths (the only kind
  a save accepts); an older absolute address is used as it is.
- **CSP:** `img-src 'self' data: blob:` (was `'self' data:`), else the served app blocks the photo.

Checked in a real browser against a throwaway API serving the built app (copy of the demo database, port 3911,
dropped after): the photo shows in all three places from `blob:` (real 40×40 image), no CSP violation, no console
error, no failed request; the same address without a token answers 401. Guards: `e2e/s9-photos-need-sign-in.test.ts`
(7: no token / wrong token / encoded path 401, signed-in 200, branding public, preflight answered before the sign-in
check, CSP; the two no-token cases fail on the old rule), web `header.test.tsx` (+3) and `profile-page.test.tsx`.
API touch points 26 files 372 passed; web components / profile / hooks / guards / lib 171 files 2,697 passed; both
type checks clean.

## 74. Security audit: SEC-20, one rule for the session length (2026-12-14)

**Operator 2026-12-14: "fix all safe ones one by one" + "which are disturb oq dont change that".** The finding asks for
one source for session settings. Idle logout already reads the Password Policy (General & Password Settings, since
2026-10-19). The session length (`sessionDurationHours`, a sliding expiry, 1-24 h, default 8) is still on the old
`session` row, with no page.

- **Not done: moving the length onto General & Password Settings.** That adds a field to a page the approved OQ
  TS-01 lists field by field (#72). It stays on the `session` row (`PUT /api/config/session`, re-auth).
- **Done: ONE rule and ONE cache** (`lib/session-length.ts`). The row was read in three places with three copies of
  the rule: sign-in, token refresh, and every request (with its own 1-minute cache that a save did not clear). None
  checked the stored value (the save does, a database edit or an old backup does not). Measured on the old code:
  - a non-number made EVERY sign-in fail, Super Admin included (the token library refuses "NaNh");
  - 0 ended each session the moment it began;
  - after a save, each new session's first renewal still used the old length for up to a minute (8 h after a save of 5).
- `sessionDurationHoursFrom` (flat or older `{ value }` shape; a number 1-24, else 8) is the one rule.
  `getSessionDurationHours` (refresh + every request) is cached 1 minute and cleared by a save of `session`
  (`config.service`); sign-in reads the row fresh through the same rule.

No screen, message or OQ step changes. Guards: `e2e/sec20-session-length.test.ts` (5; the non-number, 0 and
request-renewal cases fail on the old code), `lib/__tests__/session-length.test.ts` (4). Auth, plugin and config test
files: 38 files, 589 passed.

## 73. Security audit: SEC-16 closed, one upload carries one file and at most 10 form fields (2026-12-14)

**Operator 2026-12-14: "fix all safe ones one by one"** (the items that change no approved OQ step). Only the file size
and `files: 1` were set on the multipart parser; busboy's defaults let one signed-in request carry up to 1,000 parts
(the plugin's own cap) of up to 1 MB each, all held in memory. The pages send one file and at most four short fields.

- **`MULTIPART_LIMITS`** (`lib/upload-limits.ts`, used by both registrations, app.ts and the e2e helper): `files` 1,
  `fields` 10, `parts` 11, `fieldSize` 16 KB, `headerPairs` 20, `fileSize` `MAX_FILE_SIZE`. A route's own
  `req.file({ limits: { fileSize } })` (backup, report copy: 100 MB) is deep-merged over them.
- **One refusal, 413 `UPLOAD_FORM_TOO_LARGE`** ("An upload carries one file and at most 10 form fields."), from
  `uploadFormLimitError`: the global error handler and the five upload routes that catch every error (photo, PM upload,
  report copy, filter upload, replacement). On the old code 11 fields were simply accepted; only past the plugin's
  1,000-part cap did a limit error appear, and then the photo and PM uploads answered 500 and the report copy "send
  multipart".
- **A field over 16 KB is cut by busboy, not refused.** That can never become a different VALID value: the only free
  text is a reason, checked at most 2,000 characters after reading, and 16 KB holds at least 4,096 characters even of
  4-byte UTF-8; every other field is an id, a number or a fixed word, checked exactly. A test holds the arithmetic.
- A second FILE: the routes that read every part (filter bulk upload, replacement upload) refuse it as above; the
  `req.file()` routes stop at the first file and never read the second (nothing of it is held), as before.

No OQ step quotes any of this (no step sends more than one file or extra fields). Guards: `e2e/sec16-upload-form-limits.test.ts`
(11: every upload route at 11 fields, the read-every-part routes at two files, four fields + a file still accepted; the 7
limit cases fail on the old registration), `lib/__tests__/upload-limits.test.ts` (limits, the reason arithmetic, the
mapping). Every test file that sends an upload: 74 files, 1,020 passed / 3 skipped.

## 72. The app follows the approved OQ documents (2026-12-14)

**Operator 2026-12-14:** "check the updated oq documents also those are already approved move everything as per that
also"; then "dont update documents now, becuase those are already approved documents by Granules QA team and other
departments". The OQ set in `oq_updated/Updated_02-12-2026/` (Protocol + TestCase01..11, saved 8..10 Dec) is approved
by Granules QA and other departments and is NOT changed. Every app change made since then was checked against it; where
one contradicts an approved step, the app follows the document. Asked one conflict at a time:

- **TS-01 12.1, the Admin's backup formats ("Offer DUMP to Admin again").** Every role with the backup download
  permission is offered DUMP, JSON, BAK, SQL and CSV (ZIP) again, and a DUMP default stays DUMP. Reverses DB-01 part 1
  (#60): `assertCanExportDump` and 403 `BACKUP_DUMP_SUPER_ADMIN_ONLY` are gone. **Accepted risk:** a pg_dump archive
  carries every stored password hash (the Super Admin's included); an Admin who downloads one can try to crack them
  offline. Restoring a dump stays Super Admin only; every other format still strips the hashes.
- **TS-11 5.8, the gateway with its cable pulled ("One message: Request failed").** A typed instrument address that
  fails at the far side answers exactly `Request failed` (`TYPED_ADDRESS_FAILED`, `instrument-fetch.ts`), one of the
  step's own examples, and each "Latest value" box shows it instead of a reading, as the step says (the boxes said
  "Not read" since 2026-12-11). Still ONE answer for every far-side failure (timeout, refused, wrong port, not JSON), so
  INJ-04's protection against mapping the plant network stays; the cause stays in the services log. "Destination
  address not allowed" and 'Key "…" not in response' are unchanged.
- **TS-02 13.13, TS-04 12.12 / 12.15, TS-05 9.11, the Cleaning Record ("No new column, note in Stage Remarks").** The
  screen, the Excel and the PDF keep exactly the approved columns (… Status, Justification, Termination Reason, Stage
  Remarks, View) and the PDF table title "Justification, termination reason and stage remarks (by S.No above)". A
  cycle entered late (LOG-11, #66) shows "Entered late: 5 h 10 min after the recorded time" INSIDE its Stage Remarks
  cell: its own amber line on screen, after the remarks ("; ") in the PDF / Excel / report review
  (`cycleStageRemarksWithLateEntry`, `lib/cleaning-cycle-report.ts`). The `lateEntry` column label of the Cleaning Record
  is removed. The cycle detail page, the Lifecycle report's Details, Filter Traceability and the tablet cycle cards keep
  their notes (no approved step lists those exactly). The Dry By cell fix of #66 stays.
- **TS-01 12.12, the nightly backups ("Back to ProgramData, 14 days").** `<data root>\backups`
  (C:\ProgramData\DigiLog\backups) and the newest 14 days that have a backup (`RetainDays` 14 in backup-db,
  register-backup-task, install, upgrade; the Services page says so). Reverses the backups half of #59. An upgrade moves
  a `BACKUP_DIR` still on the former default `D:\FMS-backups` (any case, trailing `\`) to the data root and says the
  backups already there stay; a folder the operator chose stays (`Set-DigilogDataFolders`, `data-folders.ps1`). Report
  copies stay in `D:\FMS-reports`, so a fresh install still needs a local D: (Setup's message now names only them).
  `uninstall.ps1 -PurgeData` keeps the backups folder now that it is inside the data root (the "uninstall never
  removes backups" rule of #59). The restore tool finishes an interrupted restore whose state file is in the former
  folder. The day-count rule of #59 stays (a server that was off keeps its last 14 backups); on a server that runs
  every day it is the 14 files the step checks. 12.12's precondition (15 days of running) counts from the upgrade.

**Checked and NOT in conflict (no change):** the 72 h offline limit (no step tests an offline age), the tablet login
refusal text (TS-10 row 45, word for word), the lock / disabled / wrong-password messages, AUTH-04 (no step types three
wrong signature passwords in one session except TS-01 17.4, whose lock answer stands), "Identity not verified" on Admin
Requests (an extra line; TS-01 13.3 / 13.4 still hold), the "Server:" line on the tablet sign-in (extra), SEC-06 (no role
loses a right), the SEC-15 list limit.

Guards: `history-page.test.tsx` "OQ: exactly the approved columns" / "OQ TS-04 12.15", `instrument-fetch.test.ts`
(exactly "Request failed"), `equipment-groups-page.test.tsx` (each box shows it), `backup-page.test.tsx` (an Admin is
offered all five), `e2e/backup-routes.test.ts` (an Admin downloads a real dump, signed, BACKUP_CREATED),
`windows-scripts.test.ts` (14 days everywhere, no D: default, and `Set-DigilogDataFolders` run for real moves the former
folder; that case fails on the committed script). **Setup.exe and the APK must be rebuilt to carry these.**

## 71. Security audit: SEC-15 closed, at most 5,000 items in one list of one request (2026-12-14)

**Asked one at a time; operator's answers: "Limit to 5,000 per request", then "Don't count the report table".** Bulk
routes took any number of ids, so one request could hold a whole table's worth and make the server do it all inside
one transaction (and one password).

- **One global check, before validation, permission and password:** `lib/list-size-guard.ts` `listSizeGuard`, a
  `preValidation` hook registered in `app.ts` (and in the e2e helper). It walks the parsed JSON body (iteratively, so a
  deeply nested body cannot overflow the stack) and answers 400 `TOO_MANY_ITEMS` for the first array above 5,000
  items, naming it: `"ids" has 5,001 items. At most 5,000 are accepted in one request: send the rest in another.`,
  `details { field, items, max }` (a nested list is named like `roles[1].permissions`). No `REAUTH_*` row, no audit
  row, nothing written.
- **Two routes are exempt, by operator decision, and only by name** (`LIST_LIMIT_EXEMPT_ROUTES`): `POST
  /api/filters/bulk-operate` (the tablet's batch scan, unlimited since 2026-09-04) and `POST /api/report-reviews` (a
  report sent for review carries its whole table, up to the export limit of 15,000). Never add one without the operator.
  **2026-12-19 (WAPT-43, #103): bulk-operate is no longer exempt; only `POST /api/report-reviews` is.**
- **The pages send in pieces of 5,000, with ONE password:** `MAX_LIST_ITEMS` + `inPieces()` in `@digilog/shared`.
  Stage Approvals bulk decide, PM approve / review / reject, Replacement schedule review / approve / reject loop over the
  pieces inside the one re-auth callback (results merged). Each piece is its own request, so a big decision writes one
  `REAUTH_SUCCESS` row per piece: one password, one signature row per request.

Guards: `lib/__tests__/list-size-guard.test.ts` (8), `e2e/sec15-list-limit.test.ts` (9 bulk routes refused at 5,001
with no signature row; exactly 5,000 accepted; both exemptions), `packages/shared` `list-limit.test.ts`,
`stage-approvals-pieces.test.tsx` (two pieces, one merged result; fails on the committed page). 60 affected API files,
1,372 tests green.

## 70. Security audit: SEC-14 closed, an HTTP call to an administrator-typed address connects to the checked address (2026-12-14)

**Asked one at a time; operator's answer: "Fix, no new package".** `checkOutboundUrl` resolved the typed name and
refused loopback / link-local / metadata, then the global `fetch` resolved the name AGAIN to connect. A DNS server that
answered an allowed address first and 127.0.0.1 second (DNS rebinding) made FMS call a refused address, e.g. its own
API. LDAP and SMTP already connect to the checked address (SEC-08, 2026-10-22).

- **`lib/pinned-fetch.ts` `pinnedFetch(url, init, addresses)`**: node:http / node:https, the checked addresses handed to
  the connection as its `lookup` (no second resolution), the typed name kept as the `Host` header and the TLS server
  name (the certificate is still verified against it), `agent: false` (no pooled socket outlives its check), no
  redirect followed. It answers like fetch where the callers can see it: a WHATWG `Response` (gzip / deflate / br
  decoded), the body normalised by `new Request()`, `TypeError('fetch failed')` with the detail only in `cause` (no
  address or certificate text in a message, SEC-08), an abort rejects with an `AbortError`.
- `checkOutboundUrl` now also returns the addresses it checked. `hardenedFetch` (SMS HTTP gateway, the e-mail OAuth2
  token calls and the OAuth2 callback) and the instrument reading fetch (`instrument-fetch.ts`, which called plain
  `fetch` after the check) both go through `pinnedFetch`.
- No new dependency: the global fetch can only be given a connection lookup through the `undici` package.

**Trade-offs / accepted:** a request goes to the first checked address only when Node does not ask for all of them
(it does with automatic family selection, the default). No connection reuse between calls (a few ms per call; these are
single calls). Default request headers are fetch's (`accept: */*`, `user-agent: node`, `accept-encoding`).

Guards: `lib/__tests__/pinned-fetch.test.ts` (10, real sockets on this PC's LAN address with names real DNS cannot
resolve: reaches the checked address, one DNS answer, Host kept, body / form / gzip, redirect refused, timeout,
"fetch failed" only, TLS server name + certificate verified, the instrument path; 8 fail on the committed code),
`ssrf.mutation.test.ts` + `ssrf-fetch.coverage.test.ts` (the call carries the checked addresses). The channel and
route tests hand the pinned call to their stubbed fetch. 108 files, 1508 tests green (lib, notification delivery,
equipment groups incl. the real LAN instrument e2e, LDAP, the two e-mail / SMS route files).

## 69. Security audit: INJ-06 closed, a .dump restore checks the audit history it brings (2026-12-14)

**Asked one at a time; operator's answer: "Check both".** INJ-06's open part (DECISIONS #64, "reported, not fixed"):
a pg_dump restore loaded the archive's `audit_trail` without any check, unlike a JSON/BAK restore
(`verifyBackupAuditChain`, 400 `BACKUP_AUDIT_CHAIN_INVALID` unless "Restore anyway"). And an archive row with the id
of a live row REPLACED it unchecked (`preserveUnbackedAuditRows` carries back only the live rows the archive lacks).

- **Two checks, right after `pg_restore` and before any live row is carried back** (`modules/backup/dump-audit-check.ts`,
  `checkDumpAuditHistory`), so a refusal still rolls back to the safety dump:
  1. the archive's audit history verifies: the Verify Chain walk (`verifyAuditChain`) up to the archive's last
     position; anything Verify Chain counts against `intact` refuses, informational kinds do not;
  2. no audit record this server already has comes back changed: same id, any other column different
     (`findChangedAuditRecords`, the parked live trail against the loaded one). The chain position is not compared:
     an earlier restore may have renumbered a carried-over row without changing it. This catches what a recomputed
     UNKEYED chain hides from check 1.
- **Refusal = the Backup page's chain refusal:** 400 `BACKUP_AUDIT_CHAIN_INVALID` + `chainReport` (now with
  `changedRecords`), after the database is put back. "Restore anyway" (`force`, which the route now passes to the
  dump path too) skips both checks and is recorded: `forced: true` and "audit-history verification BYPASSED" on the
  BACKUP_RESTORED row. A checked restore records `auditHistoryChecked.rowsVerified`.
- A check that cannot run (an archive without a usable `audit_trail`) is a failed restore like any other:
  RESTORE_FAILED, rolled back, its raw text only in the server log.

**Trade-offs / accepted:**
- The check runs AFTER the load (a .dump cannot be read row by row before it): a refused restore loads the archive,
  then restores the safety dump, so it costs about two restores of time, plus one Verify Chain walk (minutes at one
  year of data). Anything other users write during that window is lost by the rollback, as with any failed restore.
- A database whose own chain is already broken (an audit record deleted with Delete Permanently, the 2026-12-03 guest
  purge) produces .dump files that are refused until "Restore anyway", as its JSON/BAK files already were.
- A record redacted or edited (Super Admin audit edit) after the backup was taken counts as changed: restoring that
  file would bring the old version back, so it is the operator's call ("Restore anyway").

Guards: `modules/backup/__tests__/dump-audit-check.test.ts` (8: the comparison's real SQL on digilog_test_db in a
scratch schema, and the decision), `backup-restore-unit.test.ts` (refusal, rollback, force, a failed check;
44), `backup-routes-mapping.test.ts` (force reaches the dump path; the refusal's answer; 29), web
`backup-page.test.tsx` (changed records need the acknowledgment; 38). On the committed code 8 of them fail.

## 68. Security audit: SEC-05 closed, an uploaded Excel file is limited to 50 MB unpacked (2026-12-14)

**Asked one at a time; operator's answer: "Fix, 50 MB limit".** SEC-05 (security assessment 2026-10-22, P2; still open
in the 2026-12-10 audit §3.6): the filter bulk upload, the PM schedule upload and the replacement schedule upload open
the whole .xlsx with ExcelJS 4.4.0 (`xlsx.load` -> JSZip.loadAsync -> every part unpacked in full). Only the PACKED
file was limited (5 MB). A crafted 5 MB file can unpack to about 5 GB and stall the one API process.

**Measured before choosing the number (2026-12-14):** two real upload files unpack to 3-4x; a 100,000-row filter
upload with every column filled is 5.5 MB packed / 49.1 MB unpacked, a 100,000-row PM upload 1.9 / 18.1 MB. So 50 MB
holds about 100,000 filters or 276,000 PM visits, more than the 5 MB packed limit already lets through: only a crafted
file is refused.

- **One way in:** `lib/xlsx-guard.ts` `loadUploadedWorkbook` is the only way an uploaded workbook is opened (the three
  readers: `bulk-upload-filter.service.ts`, `pm-schedules/routes.ts` `parseUploadRows`, `replacement-schedule/service.ts`).
  Never `new ExcelJS.Workbook().xlsx.load(upload)` directly. (Our own exports and templates write workbooks; they do not
  read uploads.)
- **Measured, not believed:** `checkXlsxUnpacked` reads the zip's central directory the way JSZip does (every record while
  the signature repeats, even past the declared count) and unpacks each part with Node's zlib under `maxOutputLength`,
  so it stops at the limit and the oversized buffer is never built. The sizes the file declares are not used. Several
  records pointing at one packed part are each counted (JSZip keeps one per name): stricter, never looser.
- **Unmeasurable = refused:** zip64, several disks, data before the archive, encryption, a method other than store /
  deflate, a damaged deflate stream: 400 `INVALID_XLSX` ("This file could not be read as an Excel workbook ...").
  Over the limit: 413 `FILE_TOO_LARGE_UNPACKED` ("This Excel file is too large when opened (more than 50 MB). Split it
  into smaller files and upload each one."). Bytes with no zip end record at all (not an Excel file) pass to the reader,
  which answers them as before (PM: 400 `PARSE_ERROR`; filter / replacement: the row error "Invalid .xlsx file").
- **Before the signature (D03-09):** the filter upload route checks before `enforceReauth` (it parses only after the
  signature); the PM upload and the replacement validate / upload already parse before it. The readers' catch-alls pass
  the limit's refusal through with its own code instead of turning it into "Invalid .xlsx file".
- **Cost:** a legitimate file is unpacked once more by the check (a 5,000-row workbook: well under a second).

Guards: `lib/__tests__/xlsx-guard.test.ts` (15: a real workbook measured exactly as JSZip unpacks it; a 60 MB bomb that
JSZip itself opens; the limit's edge; sizes that lie; overlapping records; records past the declared count; every
unmeasurable shape; not-a-zip), `e2e/sec05-xlsx-unpacked-limit.test.ts` (all five upload routes: 413 with the right
password attached, no REAUTH row, no audit row, no internal error; on the old code the filter upload answered 200 after
taking the password and unpacking all 60 MB). Shared fixture: `lib/__tests__/zip-fixture.ts`.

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

## 111. A rejected wash starts again from Wash In; one replacement row without a file; the on-screen keyboard (2026-12-25)

Operator 2026-12-25: "if shift officer reject any filter request after washout it should start from wash in again, if
rejected at dryout, then it should start from dry in again"; "add single replacement schedule creation"; no on-screen
keyboard once the reader is connected.

- **Wash Out reject:** the filter waits at the position BEFORE Wash In (`stateAfterReject`, stage-approvals/service.ts):
  the stage the cycle last really entered Wash In from, checked against the pipeline; `null` = START (cycle still
  running, first stage to come). The rejection event keeps `toState: WASH_IN`, and so do the texts the OQ scripts quote.
  Every existing path (tape, readings, checklists, offline replay, older APKs) then asks for Wash In as a real entry.
  Until that scan the filter reads "To Be Cleaned". Rejected alternative: stay at Wash In with a "redo" flag, which every
  client would have to learn. **Dry Out reject** unchanged: at Dry In, dryer cleared.
- **New Schedule (replacement):** `POST /api/replacement-schedules/entries` runs the upload's own row rules
  (`processRows`), never a copy. Audit action `CREATED` (target `replacement_schedule_entry`). Both writes lock the AHU
  rows and re-check duplicates in the transaction (409 `REPLACEMENT_ROW_EXISTS`).
- **Keyboard:** Android hides its keyboard while a hardware one is attached; the setting that allows both cannot be
  changed by an app. `KeyboardPlugin.java` + `components/on-screen-keyboard-notice.tsx` explain it and open the setting.
