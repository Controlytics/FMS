/**
 * One User ID per spelling, whatever its case (AUTH-03 + DB-11, security audit
 * 2026-12-10, DECISIONS #62).
 *
 * Usernames were compared exactly, so `JDOE` was not `jdoe`: an administrator
 * could create a look-alike account, and with LDAP on, signing in as `JDOE` when
 * `jdoe` was DISABLED or LOCKED created a second, ENABLED account. Every lookup
 * of a name a person TYPED (login, forgot password, admin requests, the public
 * employee lookup, the create-duplicate check) goes through here, and the unique
 * index `users_username_lower_key` (migration 20261210091000) keeps two
 * spellings from ever being stored.
 *
 * The stored spelling is never changed: `audit_trail.user_id` holds it, and
 * rewriting it would break every historic attribution. A name read back from a
 * stored row (an event's performer, a notification's user) is still matched
 * exactly.
 *
 * `lower(username) = lower($1)`, never Prisma's `equals` + `mode: 'insensitive'`:
 * that is an unescaped ILIKE, where `_` and `%` match any character.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

type Db = Pick<PrismaClient, '$queryRaw'> | Pick<Prisma.TransactionClient, '$queryRaw'>;

/**
 * The stored spelling of the User ID `typed`: the exact match, else the ONE
 * account whose name differs only in case. null when there is none - or when
 * several differ only in case (possible only on a database the 2026-12-10
 * upgrade could not index; upgrade.ps1 refuses to run on one), so a typed name
 * never picks one of two accounts at random.
 */
export async function storedUsername(db: Db, typed: string): Promise<string | null> {
  if (!typed) return null;
  const rows = await (db as Pick<PrismaClient, '$queryRaw'>).$queryRaw<Array<{ username: string }>>`
    SELECT username FROM users WHERE lower(username) = lower(${typed})
    ORDER BY (username = ${typed}) DESC, username
    LIMIT 2
  `;
  if (rows.length === 0) return null;
  if (rows[0].username === typed) return typed;
  return rows.length === 1 ? rows[0].username : null;
}
