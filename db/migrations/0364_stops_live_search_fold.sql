-- stops_live carries stops.search_fold, the column 0359 added to stops.
--
-- stops_live was created as `select * ... where deleted_at is null`; PostgreSQL expands the star once, at
-- creation, so the view kept the eleven columns stops had then. After 0359 stops has twelve and the view
-- eleven: a reader of stops_live cannot read the search fold that 0359 built for it (found in the 0.9.1
-- release round). The view is recreated with the same eleven columns in the same order and search_fold
-- appended, so `create or replace view` keeps its grants (viafrei_digest, viafrei_mcp: SELECT) and 0303's
-- comment, and the rows it returns are the same.
--
-- Written in the baseline's shape (CREATE ... AS, WHERE on its own line), so the filter view's mutants are planted
-- here, the definition a migrated database carries (scripts/mutants-schema-behaviour.ts).
--
-- test/live-views-columns.db.test.ts holds every view to it: a view whose columns are the first columns of a
-- relation it reads, but not all of them, is a star that a later column passed by, unless it is named there
-- as a deliberate projection.
--
-- rollback:
--   create or replace cannot drop a column: drop view public.stops_live and re-create 0293's definition, its
--   grants and 0303's comment;
--   delete from schema_migrations where version = 364;

set local lock_timeout = '5s';

CREATE OR REPLACE VIEW public.stops_live AS
 SELECT deleted_at, deleted_run_id, gtfs_feed_key, location_type, id, name, parent_id, platform_code, deleted_reason,
    geom, extras, search_fold
   FROM public.stops
  WHERE (deleted_at IS NULL);
