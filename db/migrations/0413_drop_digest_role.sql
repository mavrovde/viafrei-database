-- The retired digest's role, viafrei_digest, dropped (owner 2026-12-22: "Drop both", the role and its password
-- plumbing; the mounted secret is the deployment's to remove). The digest service is gone from production and from
-- the main application, and no deployment runs as the role.
--
-- Production, read only, 2026-12-22 (head 409): no session as the role (pg_stat_activity), no membership either way
-- (pg_auth_members), no object owned (pg_shdepend 'o', pg_database, pg_tablespace), no default privilege
-- (pg_default_acl). What it held, all of it in database viafrei: SELECT on 105 relations (102 tables and
-- views, and the materialized views osm_street_tiles, osm_street_tiles_lo and transit_stop_modes) and 5 column grants,
-- USAGE on the schemas public and control, EXECUTE on weather_warning_english(bigint), the two read policies of
-- 0370 (energy_page_key_heads_digest_read, energy_page_keys_digest_read), its IN DATABASE settings (baseline,
-- 0321) and random_page_cost in every database (0353).
--
-- In this database: the two policies go by name; DROP OWNED then revokes every privilege and default privilege
-- the role still holds here. It owns nothing (checked first, in every database of the server; a role that owns
-- anything stops the file, loudly), so DROP OWNED drops no object. The role's IN DATABASE settings here go with
-- the RESET.
--
-- The role itself is the server's, not this database's: it goes once no OTHER database of the server still holds
-- a privilege, a policy or a default privilege of it (pg_shdepend). On production, one database, it goes now. On a
-- server where another database still grants it (a test server, a copy), it stays, with a NOTICE, and that
-- database's own run of this file drops it. A server without the role: nothing to do, a NOTICE.
--
-- Locks: DROP POLICY takes ACCESS EXCLUSIVE on energy_page_keys and energy_page_key_heads for the instant of the
-- drop; the lock_timeout gives up instead of queueing behind a reader (migrate retries a 55P03).
--
-- rollback:
--   irreversible: the role, its grants and settings are the baseline's and those of 0321, 0326, 0328, 0331, 0332,
--   0353, 0354 and 0370; a restore re-creates the role as the baseline does and re-runs their statements.
--   A pin back to an image older than this file (0.28.0 and before; the release notes say it too) needs the role re-created first, before that image's migrate:
--   its db/roles/settings.sql alters viafrei_digest and fails on a server without it. The statement:
--     create role viafrei_digest with nosuperuser inherit nocreaterole nocreatedb login noreplication nobypassrls;
--   delete from schema_migrations where version = 413;

set local lock_timeout = '5s';

DO $$
DECLARE
  r oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'viafrei_digest');
  owned bigint;
  elsewhere bigint;
BEGIN
  IF r IS NULL THEN
    RAISE NOTICE 'viafrei_digest: no such role on this server, nothing to drop';
    RETURN;
  END IF;

  SELECT (SELECT count(*) FROM pg_catalog.pg_shdepend WHERE refclassid = 'pg_catalog.pg_authid'::regclass AND refobjid = r AND deptype = 'o')
       + (SELECT count(*) FROM pg_catalog.pg_database WHERE datdba = r)
       + (SELECT count(*) FROM pg_catalog.pg_tablespace WHERE spcowner = r)
    INTO owned;
  IF owned > 0 THEN
    RAISE EXCEPTION 'viafrei_digest still owns % object(s) on this server; reassign them (REASSIGN OWNED BY viafrei_digest TO <owner>, in each database) before this file runs', owned;
  END IF;

  DROP POLICY IF EXISTS energy_page_key_heads_digest_read ON public.energy_page_key_heads;
  DROP POLICY IF EXISTS energy_page_keys_digest_read ON public.energy_page_keys;
  DROP OWNED BY viafrei_digest;
  EXECUTE format('ALTER ROLE viafrei_digest IN DATABASE %I RESET ALL', current_database());

  SELECT count(*) INTO elsewhere
    FROM pg_catalog.pg_shdepend
   WHERE refclassid = 'pg_catalog.pg_authid'::regclass AND refobjid = r
     AND dbid NOT IN (0, (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()));
  IF elsewhere > 0 THEN
    RAISE NOTICE 'viafrei_digest: kept, % grant(s) or policy(ies) of it in another database of this server; that database''s run of 0413 drops it', elsewhere;
    RETURN;
  END IF;

  DROP ROLE viafrei_digest;
END $$;
