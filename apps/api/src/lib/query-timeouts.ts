/**
 * Lifting the app's database time limits for ONE legitimate long job
 * (F-03, 2026-12-02). The limits themselves: lib/database-url.ts.
 *
 * Always transaction-local (`set_config(name, '0', true)` = SET LOCAL). A session
 * `SET` on a pooled connection would stick to that connection and the next,
 * unrelated request on it would run with no limit at all.
 *
 * Jobs that lift (each is bounded some other way):
 *   - backup export (per-table count + read, bounded by BACKUP_MAX_ROWS_PER_TABLE)
 *     and both restores (their 300 s transactions, the park copy, the schema reset).
 * Never lifted: the Audit Trail search, its capped count and (since 2026-12-10,
 * DB-05) its exact `exactTotal` count. Cutting those off is what the limit is for.
 * verify-chain no longer lifts either (DB-07, 2026-12-10): it reads the trail in
 * short windows (lib/audit-verify.ts), each well inside the limit.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma.js';

/** One statement; SET LOCAL cannot be sent as several statements through Prisma's prepared protocol. */
export const LIFT_QUERY_TIMEOUTS_SQL =
  "SELECT set_config('statement_timeout', '0', true), set_config('lock_timeout', '0', true), "
  + "set_config('idle_in_transaction_session_timeout', '0', true)";

/** Lift the limits for the rest of the CALLER's interactive transaction. Call it first. */
export async function liftQueryTimeouts(tx: { $executeRawUnsafe: (sql: string) => Promise<number> }): Promise<void> {
  await tx.$executeRawUnsafe(LIFT_QUERY_TIMEOUTS_SQL);
}

/**
 * Run these statements, in order, in one transaction with the limits lifted, and
 * return their results. A batch transaction: Prisma puts no time limit of its own
 * on it (unlike an interactive one), and each statement runs exactly as before -
 * the only change is that a DDL pair (DROP + CREATE SCHEMA) is now atomic.
 * The queries must come from the app client (`prisma` in lib/prisma.ts).
 */
export async function withoutQueryTimeouts<T extends readonly Prisma.PrismaPromise<unknown>[]>(
  ...queries: T
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const results = await prisma.$transaction([prisma.$executeRawUnsafe(LIFT_QUERY_TIMEOUTS_SQL), ...queries]);
  return results.slice(1) as { -readonly [K in keyof T]: Awaited<T[K]> };
}

/** One read with the limits lifted. */
export async function readWithoutQueryTimeouts<T>(query: Prisma.PrismaPromise<T>): Promise<T> {
  const [result] = await withoutQueryTimeouts(query);
  return result as T;
}
