-- api_reader reads the translation cache, and its statements' parameters are
-- never written to the server log.
--
-- viafrei-api takes over two reads the site gets from viafrei_digest today:
--
--   1. The message translations. A police, Land or city traffic message in a
--      page language other than German is read from translation_cache, one
--      statement per answer, by (lang, model, key = any(keys)), exactly as the
--      digest reads it (0225). api_reader gets SELECT on the table and nothing
--      else of it: the cache is still WRITTEN only by viafrei_translate (0225),
--      which the API's background fill connects as, so the read role stays
--      read-only (default_transaction_read_only stays on).
--
--   2. "Use my location" at an object (POST /v1/spot): the nearest station,
--      fuel station, charging site or service area around a PRECISE position.
--      Production logs every statement over its slow threshold
--      (log_min_duration_statement), by default with its bind parameters, so a
--      slow lookup would write the visitor's exact longitude and latitude to
--      the log. The data-steward condition of that read is that no coordinate
--      is ever logged; viafrei_digest has met it since 0193 with the two
--      settings below, and the read may move to api_reader only with them set
--      first. Both are set IN DATABASE, as every api_reader setting is
--      (db/roles/settings.sql carries them). They apply to every statement of
--      the role: the API's other reads keep their statement text in a slow
--      line, only the bound values leave it. log_parameter_max_length is
--      superuser-settable, so the role cannot set it back itself; the
--      _on_error setting is 0 by default and set so a server whose default
--      changes keeps a refused statement's values out of the log too.
--
-- api_reader already reads every relation the spot read touches
-- (fuel_stations, db_stations, station_slugs, charging_sites,
-- energy_page_slugs, energy_page_keys, tmc_locations); nothing else is
-- granted.
--
--   3. The spot read takes a charging site only when it is on the newest
--      charging page list (energy_page_keys of the head generation). The
--      list's only feed index orders by ord, so a probe by site would read
--      every row of the site's feed in the generation; energy_page_keys_item
--      makes it one index probe. The table holds a few generations of about
--      one row per charging site. Measured on production 2026-12-10, read
--      only: 195 800 rows (169 624 with a feed), 150 MB with its two indexes,
--      and no index named energy_page_keys_item exists there, so `if not
--      exists` cannot keep a different definition. At that size the build is
--      a few seconds under the SHARE lock: it delays the list refresh's
--      insert, never a reader, so it stays in this transaction.
--
-- A GRANT and an ALTER ROLE take no lock that blocks a reader of the table.
-- Re-applied, its ledger row deleted, it is a no-op: the grant is idempotent,
-- each setting is set to the value it already holds, and the index exists.
--
-- rollback:
--   begin;
--   drop index if exists public.energy_page_keys_item;
--   revoke select on public.translation_cache from api_reader;
--   DO $$ BEGIN EXECUTE format('ALTER ROLE api_reader IN DATABASE %I RESET log_parameter_max_length', current_database()); END $$;
--   DO $$ BEGIN EXECUTE format('ALTER ROLE api_reader IN DATABASE %I RESET log_parameter_max_length_on_error', current_database()); END $$;
--   delete from schema_migrations where version = 373;
--   commit;
-- Roll the API back first: a release that reads the cache or serves the spot
-- read needs both.

set local lock_timeout = '5s';

grant select on public.translation_cache to api_reader;

DO $$ BEGIN EXECUTE format('ALTER ROLE api_reader IN DATABASE %I SET log_parameter_max_length TO ''0''', current_database()); END $$;
DO $$ BEGIN EXECUTE format('ALTER ROLE api_reader IN DATABASE %I SET log_parameter_max_length_on_error TO ''0''', current_database()); END $$;

create index if not exists energy_page_keys_item on public.energy_page_keys (kind, generation, source_feed, item_id) where source_feed is not null;
