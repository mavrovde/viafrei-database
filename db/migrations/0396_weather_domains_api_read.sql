-- no-transaction: builds four indexes with create index concurrently, which
-- PostgreSQL refuses inside a transaction block. Idempotent: each build is if
-- not exists, an INVALID index of its name (a concurrent build that failed)
-- is dropped first and built again, and the grant is a grant.
--
-- viafrei-api reads the DWD warnings from the ingestor's tables
-- (viafrei-ingestor#190: sources dwd-warnungen-gemeinden and dwd-cap-en write
-- domains.weather_warnings and domains.weather_warnings_en), no longer from
-- public.weather_warnings and public.weather_warnings_en_live. This file gives
-- the API's role those two tables and the open warnings the access paths the
-- API's statements take on the public table today, so a statement switched
-- over keeps its plan:
--
-- 1. api_reader may select domains.weather_warnings and
--    domains.weather_warnings_en (it has USAGE on schema domains since 0336).
--    Both tables are row-level secured with a read policy for every role
--    (0300); api_reader writes nothing.
--
-- 2. Four indexes, each the twin of one on public.weather_warnings. The
--    domain has no deleted_at: a row not deleted there is any row here, and
--    an open one is closed_at is null.
--      weather_warnings_area_desc (area_desc)          0337's (where deleted_at is null): a cell by its
--                                                      name, read over every version, closed ones too
--                                                      (viafrei-api's api_weather_cell_named), so whole
--    and, on the open warnings:
--      weather_warnings_live_geom gist (geom)          0294's on (area::geometry), the warnings at a point
--      weather_warnings_live_from (valid_from)         0393's, the next change and the warnings begun
--      weather_warnings_live_land (substr(warncell_id, 2, 2))  0393's, a Land's lamp
--    weather_warnings_live_cell (0300) already twins its public namesake;
--    weather_warnings_owner_open (source_id, feed) serves the families' read
--    as weather_warnings_live_key does, and the English join reads
--    weather_warnings_en_live_sent (0300).
--    The domain's whole-table gist on geom (0300, weather_warnings_geom) holds
--    every version ever written (the table keeps them all, as the public one
--    holds about 1 000 000); the open rows' gist holds the few thousand open.
--
-- Rows read and written are unchanged; only who may read and the access paths
-- change. Concurrent builds take no lock that blocks the ingestor's writes.
--
-- rollback:
--   drop index concurrently if exists domains.weather_warnings_area_desc;
--   drop index concurrently if exists domains.weather_warnings_live_geom;
--   drop index concurrently if exists domains.weather_warnings_live_from;
--   drop index concurrently if exists domains.weather_warnings_live_land;
--   revoke select on domains.weather_warnings, domains.weather_warnings_en from api_reader;
--   delete from schema_migrations where version = 396;

begin;
set local lock_timeout = '30s';
grant select on domains.weather_warnings, domains.weather_warnings_en to api_reader;
commit;

set lock_timeout = '30s';

select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid in (to_regclass('domains.weather_warnings_area_desc'), to_regclass('domains.weather_warnings_live_geom'),
                        to_regclass('domains.weather_warnings_live_from'), to_regclass('domains.weather_warnings_live_land'))
   and not x.indisvalid
\gexec
create index concurrently if not exists weather_warnings_area_desc
  on domains.weather_warnings (area_desc);
create index concurrently if not exists weather_warnings_live_geom
  on domains.weather_warnings using gist (geom)
  where closed_at is null;
create index concurrently if not exists weather_warnings_live_from
  on domains.weather_warnings (valid_from)
  where closed_at is null;
create index concurrently if not exists weather_warnings_live_land
  on domains.weather_warnings (substr(warncell_id, 2, 2))
  where closed_at is null;
reset lock_timeout;
comment on index domains.weather_warnings_area_desc is 'Every warning version by area name (0396, the twin of public.weather_warnings_area_desc): a warn cell by its name.';
comment on index domains.weather_warnings_live_geom is 'The open warnings'' areas (0396, the twin of public.weather_warnings_live_area_geom): the warnings at a point.';
comment on index domains.weather_warnings_live_from is 'The open warnings by start (0396, the twin of public.weather_warnings_live_from): the next change and the warnings begun.';
comment on index domains.weather_warnings_live_land is 'The open warnings by the Land of their cell (0396, the twin of public.weather_warnings_live_land): a Land''s lamp.';

do $$
declare
  n text;
begin
  foreach n in array array['domains.weather_warnings_area_desc', 'domains.weather_warnings_live_geom', 'domains.weather_warnings_live_from',
                           'domains.weather_warnings_live_land'] loop
    if not exists (select from pg_index x where x.indexrelid = to_regclass(n) and x.indisvalid) then
      raise exception '% missing or INVALID after its build', n;
    end if;
  end loop;
end
$$;
