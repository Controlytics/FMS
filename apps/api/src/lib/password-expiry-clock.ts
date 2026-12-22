/**
 * The password-expiry clock row (operator 2026-12-22, DECISIONS #109): when every user's expiry count
 * last restarted. Read by the three expiry checks (sign-in `auth.service`, every request `plugins/auth`,
 * the nightly notices `password-expiry-sweep`) through `passwordExpiryFloor`; written ONLY by a save of
 * the password policy (`config.service.updateConfig`), inside that save's transaction, before its audit
 * row. The rule itself is `expiryClockAfterSave` (lib/password-expiry.ts): only a LOWERED period (or
 * expiry turned on) restarts the count. No page shows or edits the row, and nothing a client sends
 * reaches it. A restore brings back the row the backup held; a backup from before 2026-12-22 has none,
 * which keeps the policy row's save time until the next save.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma.js';
import { PASSWORD_EXPIRY_CLOCK_KEY, expiryClockAfterSave } from './password-expiry.js';

type Db = Prisma.TransactionClient | typeof prisma;

/** The stored clock value (`{ startedAt }`), or null when the row does not exist. */
export async function readPasswordExpiryClock(db: Db = prisma): Promise<unknown> {
  const row = await db.systemConfig.findUnique({ where: { configKey: PASSWORD_EXPIRY_CLOCK_KEY } });
  return row?.configValue ?? null;
}

/**
 * Call inside the password-policy save's transaction, BEFORE the policy row is written: it locks that row
 * (two saves at once are decided one after the other, each against the value the other committed), compares
 * the period in force with `newValue` and writes the clock row when the rule says so.
 */
export async function recordExpiryClockOnPolicySave(
  tx: Prisma.TransactionClient,
  newValue: unknown,
  updatedBy: string,
): Promise<void> {
  const locked = await tx.$queryRaw<Array<{ config_value: unknown; updated_at: Date }>>`
    SELECT config_value, updated_at FROM system_config WHERE config_key = 'password-policy' FOR UPDATE`;
  const previous = locked[0] ? { value: locked[0].config_value, updatedAt: locked[0].updated_at } : null;
  const next = expiryClockAfterSave({
    previous,
    clockValue: await readPasswordExpiryClock(tx),
    newValue,
    now: new Date(),
  });
  if (!next) return;
  await tx.systemConfig.upsert({
    where: { configKey: PASSWORD_EXPIRY_CLOCK_KEY },
    create: { configKey: PASSWORD_EXPIRY_CLOCK_KEY, configValue: next, configType: 'security', requiresReauth: false, updatedBy },
    update: { configValue: next, updatedAt: new Date(), updatedBy },
  });
}
