-- P-1 (perf audit 2026-12-03, docs/production-readiness/2026-12-03-audit/README.md): change counters for
-- the shared reference-list cache (apps/api/src/lib/reference-list-cache.ts). Purely additive: one table,
-- two functions, ten triggers. No existing row, column, index or trigger is touched.

-- CreateTable
CREATE TABLE "cache_versions" (
    "domain" TEXT NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "cache_versions_pkey" PRIMARY KEY ("domain")
);

-- Every write to a table the cached lists read bumps its domain's counter IN THE SAME TRANSACTION, at
-- COMMIT, ONCE per transaction:
--   * `cache_version_mark(domain)` runs in the trigger's WHEN clause, i.e. immediately after each row
--     change. The first call in a transaction remembers the domain in a transaction-local setting and
--     answers true; later calls answer false, so at most ONE deferred event per domain is queued however
--     many rows the transaction writes (a 10,000-row insert queues one). A ROLLBACK TO SAVEPOINT undoes
--     both the setting and the queued event, so the next write queues again.
--   * the trigger is DEFERRABLE INITIALLY DEFERRED, so `cache_version_bump` runs at COMMIT, after every
--     other statement: the counter row is the LAST lock a writer takes and is held only for the commit.
--     An immediate trigger would lock it at the first row change, before the audit-chain lock, and a
--     transaction that audits first and writes after would take the two in the other order (deadlock).
--   * a rolled-back transaction bumps nothing; a committed one makes its data and its new version visible
--     together.
-- A restore disables every user trigger; the restore paths bump the counters themselves.

-- One row per domain; the cache reads them by primary key on every poll.
INSERT INTO "cache_versions" ("domain", "version") VALUES ('assets', 0), ('cycles', 0)
ON CONFLICT ("domain") DO NOTHING;

CREATE OR REPLACE FUNCTION cache_version_mark(p_domain text) RETURNS boolean
LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  IF current_setting('digilog.cache_bump_' || p_domain, true) = '1' THEN
    RETURN false;
  END IF;
  PERFORM set_config('digilog.cache_bump_' || p_domain, '1', true);
  RETURN true;
END
$$;

CREATE OR REPLACE FUNCTION cache_version_bump() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE cache_versions SET version = version + 1 WHERE domain = TG_ARGV[0];
  RETURN NULL;
END
$$;

-- assets: hierarchy, filters, templates, RFID tags.
CREATE CONSTRAINT TRIGGER trg_cache_version_asset_instances AFTER INSERT OR UPDATE OR DELETE ON asset_instances
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark('assets')) EXECUTE FUNCTION cache_version_bump('assets');
CREATE CONSTRAINT TRIGGER trg_cache_version_asset_templates AFTER INSERT OR UPDATE OR DELETE ON asset_templates
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark('assets')) EXECUTE FUNCTION cache_version_bump('assets');
CREATE CONSTRAINT TRIGGER trg_cache_version_asset_identifiers AFTER INSERT OR UPDATE OR DELETE ON asset_identifiers
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark('assets')) EXECUTE FUNCTION cache_version_bump('assets');
CREATE CONSTRAINT TRIGGER trg_cache_version_filters AFTER INSERT OR UPDATE OR DELETE ON filters
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark('assets')) EXECUTE FUNCTION cache_version_bump('assets');
CREATE CONSTRAINT TRIGGER trg_cache_version_blocks AFTER INSERT OR UPDATE OR DELETE ON blocks
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark('assets')) EXECUTE FUNCTION cache_version_bump('assets');
CREATE CONSTRAINT TRIGGER trg_cache_version_areas AFTER INSERT OR UPDATE OR DELETE ON areas
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark('assets')) EXECUTE FUNCTION cache_version_bump('assets');
CREATE CONSTRAINT TRIGGER trg_cache_version_ahus AFTER INSERT OR UPDATE OR DELETE ON ahus
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark('assets')) EXECUTE FUNCTION cache_version_bump('assets');

-- cycles: what every stage scan writes.
CREATE CONSTRAINT TRIGGER trg_cache_version_filter_details AFTER INSERT OR UPDATE OR DELETE ON filter_details
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark('cycles')) EXECUTE FUNCTION cache_version_bump('cycles');
CREATE CONSTRAINT TRIGGER trg_cache_version_filter_events AFTER INSERT OR UPDATE OR DELETE ON filter_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark('cycles')) EXECUTE FUNCTION cache_version_bump('cycles');
CREATE CONSTRAINT TRIGGER trg_cache_version_cleaning_cycles AFTER INSERT OR UPDATE OR DELETE ON cleaning_cycles
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (cache_version_mark('cycles')) EXECUTE FUNCTION cache_version_bump('cycles');
