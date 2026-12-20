-- no-transaction: builds five indexes with create index concurrently, which
-- PostgreSQL refuses inside a transaction block. Idempotent: each build is if
-- not exists, and an INVALID index of its name (a concurrent build that
-- failed) is dropped first and built again; the analyze setting is set
-- again and the table analysed again.
--
-- The site's API plan gate after the API's 2.17.0 deploy (2026-12-20): every
-- statement the site uses within its exec budget and with no sequential read
-- of a table over 10 000 rows. Production, read only, 2026-12-20 about 16:00
-- UTC, each statement prepared and explained (analyze, buffers) with the
-- arguments the site sends; the API rewrites that use these indexes ship with
-- it (viafrei-api, plan-gate reds of 2.17.0), and each rewrite answered the
-- same rows as the 2.17.0 text on prod in one snapshot.
--
-- 1. weather_warnings_live_from on public.weather_warnings (valid_from) and
--    weather_warnings_live_land (substr(warncell_id, 2, 2)), both where
--    closed_at is null and deleted_at is null. The table holds about 1 000 000
--    versions (3 GB); 4 227 are open, 86 of them in force, and each open row
--    lies on a page of its own (3 569 heap pages for 4 227 rows), because the
--    poll rewrites it. A read of the open warnings took them from
--    weather_warnings_live_cell's bitmap and visited every page:
--      api_map_weather_districts  11-38 ms (gate 17.2 ms against 17)
--      api_national_weather       12.2 ms (gate, against 5)
--      api_map_weather_next       14 ms; rewritten to the earliest start of
--                                 those not begun and the earliest end of
--                                 those in force, it reads one entry and the
--                                 86 in force: 0.07 ms on a copy of the table
--      api_lamp_warnings_state    72 ms for Germany, 35 ms for Bavaria, 11 ms
--                                 for a Land with no warning (gate 21.2 ms
--                                 against 10); rewritten to a union guarded by
--                                 the scope, a Land reads its own warnings on
--                                 the Land index: 0.03 ms (no warning) and
--                                 0.1 ms (Saxony) on the copy.
--    The copy: every open row and 200 000 closed ones of prod, with the
--    columns the statements read and a filler that keeps prod's rows per page.
--    Neither column changes when a poll restates a warning, so restating stays
--    heap-only where it was; closed_at, in the predicate, is already in four
--    indexes' predicates.
--
-- 2. station_equipment_state_inactive on public.station_equipment_state
--    (equipment_id) where state = 'inactive': the lifts and escalators out of
--    service (196 of 3 497). api_affected_lifts read every state row (gate: a
--    sequential read, estimated 14 017 rows: reltuples drifts above the true
--    count, analyze runs at 200 000 changes since 0383); 47.6 -> 39.0 ms by
--    the API's rewrite alone, and the index serves the out-of-service rows. A
--    row's state changes when the lift breaks or is repaired, the only update
--    that is no longer heap-only.
--
-- 3. tmc_locations_junction_road (road_number) and
--    tmc_locations_junction_geom gist (geom), where cid = 58 and tabcd = 1 and
--    tcd = 1 and stcd in (1, 2) and geom is not null (the second also on the
--    motorway pattern): the junction points of api_motorway_meets (gate 6.2 ms
--    against 5), which took a road's points from tmc_locations_road_number and
--    filtered them, then each pair from tmc_locations_motorway_gist. On a copy
--    of prod's tmc_locations: every motorway 8.05 -> 4.77 ms, one road 0.52 ->
--    0.26 ms, same rows. The table is the static location code list.
--
-- 4. station_equipment_state analysed after 20 000 changes, not 0383's 200 000,
--    and analysed now. Every poll rewrites each state row (7.5 updates a
--    second, none heap-only), so the table holds 3 497 rows on 2 414 pages, and
--    vacuum, every 20 000 dead rows (about 45 minutes), extrapolates reltuples
--    from the pages it scanned: on prod, 17.7 hours after the last analyze,
--    reltuples was 14 332 against 3 497 rows, and api_national_accessibility's
--    read of the table was estimated at 14 017 rows, over the plan gate's 10 000
--    for a sequential read. Analysed as often as it is vacuumed, the estimate
--    stays within about one vacuum's drift of the rows. On a copy of prod's rows
--    with prod's 2 414 pages and its reltuples, the statement's estimate went
--    from 14 700 to 3 497 rows after the analyze, under the custom and the
--    generic plan; the read stays whole, as the statement counts every row. The
--    statements reading the table plan again after each analyze, about every 45
--    minutes rather than every 7.4 hours (api_station_facilities: 169 plans in
--    97 918 calls at 0383's rate). The rewrite of unchanged rows is the
--    ingestor's to stop.
--
-- Rows read and written are the same; only access paths and estimates change.
--
-- rollback:
--   drop index concurrently if exists public.weather_warnings_live_from;
--   drop index concurrently if exists public.weather_warnings_live_land;
--   drop index concurrently if exists public.station_equipment_state_inactive;
--   drop index concurrently if exists public.tmc_locations_junction_road;
--   drop index concurrently if exists public.tmc_locations_junction_geom;
--   alter table public.station_equipment_state set (autovacuum_analyze_threshold = 200000);
--   delete from schema_migrations where version = 393;

set lock_timeout = '30s';

select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid in (to_regclass('public.weather_warnings_live_from'), to_regclass('public.weather_warnings_live_land'),
                        to_regclass('public.station_equipment_state_inactive'), to_regclass('public.tmc_locations_junction_road'),
                        to_regclass('public.tmc_locations_junction_geom'))
   and not x.indisvalid
\gexec
create index concurrently if not exists weather_warnings_live_from
  on public.weather_warnings (valid_from)
  where closed_at is null and deleted_at is null;
create index concurrently if not exists weather_warnings_live_land
  on public.weather_warnings (substr(warncell_id, 2, 2))
  where closed_at is null and deleted_at is null;
create index concurrently if not exists station_equipment_state_inactive
  on public.station_equipment_state (equipment_id)
  where state = 'inactive';
create index concurrently if not exists tmc_locations_junction_road
  on public.tmc_locations (road_number)
  where cid = 58 and tabcd = 1 and tcd = 1 and stcd in (1, 2) and geom is not null;
create index concurrently if not exists tmc_locations_junction_geom
  on public.tmc_locations using gist (geom)
  where cid = 58 and tabcd = 1 and tcd = 1 and stcd in (1, 2) and road_number ~ '^A[1-9][0-9]{0,2}$' and geom is not null;
reset lock_timeout;
begin;
set local lock_timeout = '30s';
alter table public.station_equipment_state set (autovacuum_analyze_threshold = 20000);
commit;
analyze public.station_equipment_state;
comment on index public.weather_warnings_live_from is 'The open warnings by start (0393): the earliest start to come and the warnings begun are read here, not on every open warning''s page.';
comment on index public.weather_warnings_live_land is 'The open warnings by the Land of their cell (0393): a Land''s lamp reads its own warnings here.';
comment on index public.station_equipment_state_inactive is 'The lifts and escalators out of service (0393): the affected stations read them here, not every state row.';
comment on index public.tmc_locations_junction_road is 'A motorway''s junction points (0393): the meets of a road start here.';
comment on index public.tmc_locations_junction_geom is 'The motorway junction points by place (0393): the junctions of another motorway near a point are found here.';

do $$
declare
  n text;
begin
  foreach n in array array['public.weather_warnings_live_from', 'public.weather_warnings_live_land', 'public.station_equipment_state_inactive',
                           'public.tmc_locations_junction_road', 'public.tmc_locations_junction_geom'] loop
    if not exists (select from pg_index x where x.indexrelid = to_regclass(n) and x.indisvalid) then
      raise exception '% missing or INVALID after its build', n;
    end if;
  end loop;
end
$$;
