-- Security audit 2026-12-10, DECISIONS #62: AUTH-03 + DB-11.
-- One User ID per spelling whatever its case, and one account per directory
-- (LDAP) entry. Usernames are looked up case-insensitively in the app
-- (lib/username.ts); these indexes keep two spellings, or two accounts on one
-- directory entry, from ever being stored, races included.
-- Expression / partial indexes: schema.prisma cannot express them, so they are
-- migration-only and held by scripts/verify-migrations.required.sql.
-- Safe to run twice (an in-app restore of an older pg_dump archive re-applies
-- them, modules/backup/schema-guards.ts).

-- Backstop: upgrade.ps1 checks this BEFORE its backup and stops, naming the
-- accounts. Reaching here with a clash stops the migration with the same names.
DO $$
DECLARE
  clashes TEXT;
BEGIN
  SELECT string_agg(names, '; ') INTO clashes FROM (
    SELECT 'User IDs ' || string_agg(username, ', ' ORDER BY username) AS names
      FROM users GROUP BY lower(username) HAVING count(*) > 1
    UNION ALL
    SELECT 'one directory entry for ' || string_agg(username, ', ' ORDER BY username)
      FROM users WHERE ldap_dn IS NOT NULL GROUP BY lower(ldap_dn) HAVING count(*) > 1
  ) c;
  IF clashes IS NOT NULL THEN
    RAISE EXCEPTION 'Accounts that differ only in upper / lower case (or share one directory entry) must be resolved first: %', clashes
      USING ERRCODE = 'unique_violation';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "users_username_lower_key" ON "users" (lower("username"));
CREATE UNIQUE INDEX IF NOT EXISTS "users_ldap_dn_lower_key" ON "users" (lower("ldap_dn")) WHERE "ldap_dn" IS NOT NULL;
