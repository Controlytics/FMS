CREATE EXTENSION IF NOT EXISTS ltree;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
-- pg_trgm (2026-12-03): the Audit Trail search's trigram indexes (migration 20261203170000). Trusted, so the
-- migration also creates it as the app role; listed here so a superuser install has it before migrate.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
