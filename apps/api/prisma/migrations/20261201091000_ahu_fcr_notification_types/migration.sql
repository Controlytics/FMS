-- 2026-12-01 — notification types for AHU ON/OFF + FCR requests
-- (tasks/AHU-ONOFF-AND-FCR-PLAN.md: "In-app notifications to the approvers when a
-- request is raised, and to the requester when it is decided"; lib/request-notify.ts).
-- Without these values every such notification would fail Prisma's enum check and
-- be swallowed by the non-fatal try/catch, exactly as BLOCK_CHANGE_* did until
-- QA-D005 (20261019090000_block_change_notification_types).
-- Additive only; same pattern as that migration.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'AHU_STATE_REQUESTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'AHU_STATE_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'AHU_STATE_REJECTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'FCR_REQUESTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'FCR_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'FCR_REJECTED';
