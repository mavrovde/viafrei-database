-- The ingestor reads two lists it matches its sources against, and the general tables of lifts and escalators can hold what
-- the table of one publisher holds today (issue #269: tables by domain, not by source).
--
-- 1. SELECT for viafrei_ingestor, no other right:
--      tmc_locations   the location codes: a message names its place by code (0439 opened six columns; the names are asked too);
--      db_stations     the stations: a lift is published with the number of its station, and readers find it by the station's eva_no.
--
-- 2. station_equipment and station_equipment_state take the place of db_facilities. It has four facts they had no column for:
--      station_equipment.station_no          the publisher's number of the station;
--      station_equipment.operator            who runs the lift;
--      station_equipment.geom                where it stands;
--      station_equipment_state.resume_at     when it is expected to work again.
--    All may be null, and no row is written here. state_explanation goes into status_description, state_since into status_since. The
--    kind 'other', which no row of db_facilities has, stays refused. Two indexes serve the reads by station and around a point.
--    db_facilities itself stays until its feed has moved and its readers ask the general tables.
--
-- Locks until the commit: a brief ACCESS EXCLUSIVE on station_equipment, then on station_equipment_state, in the order the
-- writers take them. A reader may take them the other way round (a list of the broken lifts starts at the states): if one is caught between the two, PostgreSQL
-- ends one side of the deadlock. That costs at most one failed request, or this file runs again. The indexes are built inside it, over some thousand rows in which both columns are null.
-- lock_timeout ends a wait after 5 s, and the migrator tries again. Applied again, the file changes nothing.
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   alter table public.station_equipment drop column station_no, drop column operator, drop column geom;
--   alter table public.station_equipment_state drop column resume_at;
--   revoke select on public.tmc_locations, public.db_stations from viafrei_ingestor;
--   grant select (cid, geom, lcd, pos_off_lcd, road_number, tabcd) on public.tmc_locations to viafrei_ingestor;
--   delete from schema_migrations where version = 451;
--   commit;

set local lock_timeout = '5s';

grant select on public.tmc_locations, public.db_stations to viafrei_ingestor;

alter table public.station_equipment
  add column if not exists station_no text,
  add column if not exists operator text,
  add column if not exists geom public.geography(Point,4326);
alter table public.station_equipment_state
  add column if not exists resume_at timestamptz;

create index if not exists station_equipment_station_open on public.station_equipment using btree (station_no) where (closed_at is null and station_no is not null);
create index if not exists station_equipment_geom_open on public.station_equipment using gist (geom) where (closed_at is null and geom is not null);

comment on column public.station_equipment.station_no is 'The publisher''s own number of the station, where the source names one (0451).';
comment on column public.station_equipment.operator is 'Who runs the lift or escalator, in the publisher''s words (0451).';
comment on column public.station_equipment.geom is 'Where the lift or escalator stands, where the source says so (0451).';
comment on column public.station_equipment_state.resume_at is 'When the publisher expects it to work again (0451); null: not said.';
