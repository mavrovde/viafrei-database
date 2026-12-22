-- viafrei-api reads the city roadworks viafrei-ingestor writes
-- (domains.road_works: bochum-baustellen, rostock-baustellen and
-- norderstedt-baustellen today) around a position, beside the older city
-- stores it reads already (public.hh_roadworks, public.opendata_roadworks).
-- Production, read only, 2026-12-22: 1 026 rows, 462 open, and no role but
-- the ingestor may select them.
--
-- 1. api_reader may select domains.road_works (it has USAGE on schema
--    domains since 0336). The table is row-level secured with a read policy
--    for every role (road_works_read); api_reader writes nothing.
-- 2. api_reader may select public.feed_catalog, the whole table, as it reads
--    every base table (owner's order of 2026-11-23: table-level SELECT, no
--    column grants). The reader needs feed_key and enabled (a source its owner
--    switches off keeps the rows it left open, and the API answers none of
--    them) and cadence_s (the freshness of a source). The catalogue holds no
--    secret: subscription_var is the name of a variable, not its value.
--
-- No index: the read takes road_works_geom (the works in the box around the
-- position) and feed_catalog_pkey. Production, around Bochum at 20 km: 138
-- rows in 15 ms.
--
-- Grants only: no row, view, policy or index changes. Idempotent.
--
-- rollback:
--   revoke select on domains.road_works from api_reader;
--   revoke select on public.feed_catalog from api_reader;
--   delete from schema_migrations where version = 412;

set local lock_timeout = '5s';

grant select on domains.road_works to api_reader;
grant select on public.feed_catalog to api_reader;
