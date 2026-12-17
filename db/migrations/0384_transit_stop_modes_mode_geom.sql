-- no-transaction: builds four partial GiST indexes with create index
-- concurrently, which PostgreSQL refuses inside a transaction block.
-- Idempotent: each build is if not exists, and an INVALID index of its name (a
-- concurrent build that failed) is dropped first and built again.
--
-- transit_stop_modes_geom_<mode>, a GiST on transit_stop_modes (geom), partial
-- on the stop families one mode serves, for the four modes few families serve:
--   modes @> '{rail}', '{sbahn}', '{subway}', '{tram}'
--
-- The read. viafrei-api's stops near a position (api_stops_near, viafrei-api
-- #338) takes, for each mode it asks (rail, sbahn, subway, tram, bus), the
-- nearest families serving it within a radius, by distance from the GiST:
--   ... where t.modes @> array[m.mode] and st_dwithin(t.geom, <point>, <radius>)
--       order by t.geom <-> <point> limit <n>
-- On the one index over every family the nearest-first walk reads every bus
-- stop nearer than the n-th station of the mode asked and drops it by the
-- filter: 96 % of the families are bus stops. From the release that names
-- this migration the API asks each of the four modes in a branch of its own
-- with the mode as a literal (modes @> '{rail}'), which these indexes answer;
-- the bus and any other mode keep transit_stop_modes_geom. Each branch reads
-- the n nearest families nearest first for the n-th distance, then the
-- families at most that far from the same index, and takes n by the distance
-- and (gtfs_feed_key, root_id): a tie at the n-th place is determined.
--
-- Production, read only, 2026-12-17 21:30 UTC: 499 488 families, 210 MB;
-- bus 480 672, tram 11 144, rail 8 128, subway 3 552, sbahn 2 895, ferry 125.
-- pg_stat_statements, the API's role: api_stops_near 11.1 ms a call against
-- the issue's 8.5 ms; one call at Berlin Alexanderplatz (generic plan) 9.4 ms,
-- 1 367 shared buffers, 195 families dropped by the filter for each mode.
-- The same 499 488 rows copied to a local PostGIS 16-3.4, 60 positions
-- (sampled stop positions and four open-country points) three times each,
-- generic plan: 3.19 ms before, 0.90 ms with these indexes and the API's
-- branches; custom plan 3.33 ms and 2.64 ms.
--
-- Writes. The materialized view is refreshed whole (refresh materialized view
-- concurrently, gtfs derived refresh); the four indexes hold 25 719 entries
-- together, about 5 % of transit_stop_modes_geom's.
--
-- rollback:
--   drop index concurrently if exists public.transit_stop_modes_geom_rail;
--   drop index concurrently if exists public.transit_stop_modes_geom_sbahn;
--   drop index concurrently if exists public.transit_stop_modes_geom_subway;
--   drop index concurrently if exists public.transit_stop_modes_geom_tram;
--   delete from schema_migrations where version = 384;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid in (to_regclass('public.transit_stop_modes_geom_rail'), to_regclass('public.transit_stop_modes_geom_sbahn'),
                        to_regclass('public.transit_stop_modes_geom_subway'), to_regclass('public.transit_stop_modes_geom_tram'))
   and not x.indisvalid
\gexec
create index concurrently if not exists transit_stop_modes_geom_rail
  on public.transit_stop_modes using gist (geom)
  where modes @> '{rail}'::text[];
create index concurrently if not exists transit_stop_modes_geom_sbahn
  on public.transit_stop_modes using gist (geom)
  where modes @> '{sbahn}'::text[];
create index concurrently if not exists transit_stop_modes_geom_subway
  on public.transit_stop_modes using gist (geom)
  where modes @> '{subway}'::text[];
create index concurrently if not exists transit_stop_modes_geom_tram
  on public.transit_stop_modes using gist (geom)
  where modes @> '{tram}'::text[];
reset lock_timeout;
comment on index public.transit_stop_modes_geom_rail is 'The stop families that rail serves, by position (0384): the API''s stops near a position reads its nearest rail stations from it.';
comment on index public.transit_stop_modes_geom_sbahn is 'The stop families that the S-Bahn serves, by position (0384): the API''s stops near a position reads its nearest S-Bahn stations from it.';
comment on index public.transit_stop_modes_geom_subway is 'The stop families that the underground serves, by position (0384): the API''s stops near a position reads its nearest underground stations from it.';
comment on index public.transit_stop_modes_geom_tram is 'The stop families that trams serve, by position (0384): the API''s stops near a position reads its nearest tram stops from it.';
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
declare
  m text;
begin
  foreach m in array array['rail', 'sbahn', 'subway', 'tram'] loop
    if not exists (select from pg_index x where x.indexrelid = to_regclass('public.transit_stop_modes_geom_' || m) and x.indisvalid) then
      raise exception 'public.transit_stop_modes_geom_% missing or INVALID after its build', m;
    end if;
  end loop;
end
$$;
