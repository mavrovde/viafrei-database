-- The tables that feeds still read by the platform write and viafrei-ingestor may not yet: live calls of the SIRI feeds, counts of
-- traffic, the road weather forecast, shared vehicles, and the changes of lifts and escalators. Rights, the guards that exist, and
-- rows in ingestor.target_tables (0427); each feed is still handed over alone (ingestor.take_feed, 0416). No new function, table
-- or view.
--
-- Rights: what the platform's own writer does with the table, and no more.
--   select, insert           delfi_siri_et_calls, vbn_siri_et_calls, traffic_count_ticks, station_equipment_ticks: appended, never changed
--   select, insert, update   traffic_count_latest
--   ... and delete           delfi_siri_et_calls_latest (departed calls go), traffic_count_profiles (cells a month no longer has)
--   select, insert, delete   gbfs_vehicles, road_weather_forecast: replaced whole
-- The rights are on the parent of a table by day; its partitions, today's and later ones, are reached through it, and are made by
-- `partitions ensure` as before. A row trigger of the parent stands on each partition too, a later one's included.
--
-- Guards:
--   <table>_ingestor_owner, ingestor.guard_owner (0416), where the row names its feed.
--   <table>_ingestor_feed, ingestor.guard_feed (0420), once a statement: before an insert into station_equipment_ticks, which
--     names no feed, as street_bay_ticks; and before a delete of live calls, of vehicles and of a month's cells. A delete is judged by
--     its source alone, not by the rows it meets: whichever DELFI feed runs next may remove the departed calls of them all, as the
--     platform's writer does, a source that is not the ingestor's none; every other statement has to name its feed.
--   road_weather_forecast names no feed: source_id is its row in the register, one licence for the table. It takes
--     ingestor.guard_delay_feed (0427), as the delay tables of one licence do: its one feed writes and deletes there, and no
--     other whose facts do not name that feed's licence.
--
-- road_weather_forecast.source_run_id may be null: it is the platform's own run number, and the ingestor has none.
--
-- Corrected in what stands there:
--   gbfs_systems gets closed_at, as every other state table has: a system its publisher ends is closed. Nobody sets it yet, and
--     readers go on asking for admitted.
--   city_traffic_segments and city_traffic_pulls are written with city_traffic_state in one run, and no row of them is closed:
--     readings, not state.
--   parking_facilities_sid: last_seen_at is a column readers answer with.
--   station_equipment_state names the rights on its ticks.
--
-- Left out, for their owner is no feed: delfi_siri_et_stop_pairs (made from the calls by the timetable's own step).
--
-- Locks until the commit: SHARE ROW EXCLUSIVE on the tables that get a trigger and their partitions, so their writers wait and no
-- reader does; at the end a brief ACCESS EXCLUSIVE on road_weather_forecast and gbfs_systems, no row read or written anew. They
-- are taken in the order of the platform's writers, or the two could wait for each other: road_weather_forecast at once in its
-- strongest mode, for its writer reads it before it deletes; gbfs_systems before gbfs_vehicles.
-- lock_timeout ends a wait after 5 s and the migrator tries again. A pull of live calls holds its tables for up to a minute, and
-- fifteen feeds take turns: a run from the command line, which makes one attempt, needs DB_MIGRATE_LOCK_ATTEMPTS=10 (four minutes).
-- Applied again, the file changes nothing.
--
-- Before a rollback the feeds are given back (ingestor.give_feed).
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   delete from ingestor.target_tables where table_name in ('public.delfi_siri_et_calls_latest', 'public.traffic_count_latest');
--   delete from ingestor.target_tables where table_name in ('public.delfi_siri_et_calls', 'public.vbn_siri_et_calls', 'public.traffic_count_ticks',
--     'public.traffic_count_profiles', 'public.gbfs_vehicles', 'public.road_weather_forecast', 'public.station_equipment_ticks');
--   update ingestor.target_tables set writer = 'state', written_with = null where table_name in ('public.city_traffic_segments', 'public.city_traffic_pulls');
--   update ingestor.target_tables set reader_columns = '{}' where table_name = 'public.parking_facilities_sid';
--   update ingestor.target_tables set rights = rights - 'public.station_equipment_ticks' where table_name = 'public.station_equipment_state';
--   drop trigger delfi_siri_et_calls_ingestor_owner on public.delfi_siri_et_calls;
--   drop trigger vbn_siri_et_calls_ingestor_owner on public.vbn_siri_et_calls;
--   drop trigger delfi_siri_et_calls_latest_ingestor_owner on public.delfi_siri_et_calls_latest;
--   drop trigger delfi_siri_et_calls_latest_ingestor_feed on public.delfi_siri_et_calls_latest;
--   drop trigger traffic_count_ticks_ingestor_owner on public.traffic_count_ticks;
--   drop trigger traffic_count_latest_ingestor_owner on public.traffic_count_latest;
--   drop trigger traffic_count_profiles_ingestor_owner on public.traffic_count_profiles;
--   drop trigger traffic_count_profiles_ingestor_feed on public.traffic_count_profiles;
--   drop trigger gbfs_vehicles_ingestor_owner on public.gbfs_vehicles;
--   drop trigger gbfs_vehicles_ingestor_feed on public.gbfs_vehicles;
--   drop trigger station_equipment_ticks_ingestor_feed on public.station_equipment_ticks;
--   drop trigger road_weather_forecast_ingestor_feed on public.road_weather_forecast;
--   revoke all on public.delfi_siri_et_calls, public.vbn_siri_et_calls, public.delfi_siri_et_calls_latest, public.traffic_count_ticks,
--     public.traffic_count_latest, public.traffic_count_profiles, public.gbfs_vehicles, public.road_weather_forecast,
--     public.station_equipment_ticks from viafrei_ingestor;
--   alter table public.gbfs_systems drop column closed_at;
--   delete from public.road_weather_forecast where source_run_id is null;
--   alter table public.road_weather_forecast alter column source_run_id set not null;
--   delete from schema_migrations where version = 450;
--   commit;

set local lock_timeout = '5s';

grant select, insert on public.delfi_siri_et_calls, public.vbn_siri_et_calls, public.traffic_count_ticks, public.station_equipment_ticks to viafrei_ingestor;
grant select, insert, update on public.traffic_count_latest to viafrei_ingestor;
grant select, insert, update, delete on public.delfi_siri_et_calls_latest, public.traffic_count_profiles to viafrei_ingestor;
grant select, insert, delete on public.gbfs_vehicles, public.road_weather_forecast to viafrei_ingestor;

create or replace trigger delfi_siri_et_calls_ingestor_owner before insert or update on public.delfi_siri_et_calls
  for each row execute function ingestor.guard_owner();
create or replace trigger vbn_siri_et_calls_ingestor_owner before insert or update on public.vbn_siri_et_calls
  for each row execute function ingestor.guard_owner();
create or replace trigger delfi_siri_et_calls_latest_ingestor_owner before insert or update on public.delfi_siri_et_calls_latest
  for each row execute function ingestor.guard_owner();
create or replace trigger delfi_siri_et_calls_latest_ingestor_feed before delete on public.delfi_siri_et_calls_latest
  for each statement execute function ingestor.guard_feed();
create or replace trigger traffic_count_ticks_ingestor_owner before insert or update on public.traffic_count_ticks
  for each row execute function ingestor.guard_owner();
create or replace trigger traffic_count_latest_ingestor_owner before insert or update on public.traffic_count_latest
  for each row execute function ingestor.guard_owner();
create or replace trigger traffic_count_profiles_ingestor_owner before insert or update on public.traffic_count_profiles
  for each row execute function ingestor.guard_owner();

create or replace trigger traffic_count_profiles_ingestor_feed before delete on public.traffic_count_profiles
  for each statement execute function ingestor.guard_feed();
create or replace trigger station_equipment_ticks_ingestor_feed before insert on public.station_equipment_ticks
  for each statement execute function ingestor.guard_feed();

insert into ingestor.target_tables
  (table_name, writer, written_with, owner_column, key_columns, unique_columns, reader_columns, not_mapped, rights, licence_id)
values
  ('public.delfi_siri_et_calls', 'readings', null, 'source_feed', '{service_day,journey_ref,stop_ref,visit}', null, '{}', '{observed_at,source_id}',
   '{"public.delfi_siri_et_calls": ["select", "insert"], "public.delfi_siri_et_calls_latest": ["select", "insert", "update", "delete"]}', 'delfi_siri_et'),
  ('public.vbn_siri_et_calls', 'readings', null, 'source_feed', '{service_day,journey_ref,stop_ref,visit}', null, '{}', '{observed_at,source_id}',
   '{"public.vbn_siri_et_calls": ["select", "insert"]}', 'vbn_siri_et'),
  ('public.traffic_count_ticks', 'readings', null, 'source_feed', '{site_id,measure,interval_start}', '{site_id,measure,interval_start,observed_at}', '{}', '{observed_at}',
   '{"public.traffic_count_ticks": ["select", "insert"], "public.traffic_count_latest": ["select", "insert", "update"], "public.traffic_count_sites": ["select"]}', null),
  ('public.traffic_count_profiles', 'readings', null, 'source_feed', '{site_id,month,day_kind,hour}', '{site_id,month,day_kind,hour}', '{}', '{}',
   '{"public.traffic_count_profiles": ["select", "insert", "update", "delete"], "public.traffic_count_sites": ["select"]}', null),
  ('public.gbfs_vehicles', 'readings', 'public.gbfs_stations', 'source_feed', '{system_id,seq}', '{system_id,seq}', '{}', '{observed_at}',
   '{"public.gbfs_vehicles": ["select", "insert", "delete"]}', null),
  ('public.road_weather_forecast', 'readings', null, null, '{station_id,valid_at}', '{station_id,valid_at}', '{}', '{source_id}',
   '{"public.road_weather_forecast": ["select", "insert", "delete"]}', 'dwd_road'),
  ('public.station_equipment_ticks', 'readings', 'public.station_equipment_state', null, '{equipment_id}', '{equipment_id,observed_at}', '{}', '{}',
   '{"public.station_equipment_ticks": ["select", "insert"]}', null)
on conflict (table_name) do nothing;
insert into ingestor.target_tables
  (table_name, writer, written_with, owner_column, key_columns, unique_columns, reader_columns, not_mapped, rights, licence_id)
values
  ('public.delfi_siri_et_calls_latest', 'readings', 'public.delfi_siri_et_calls', 'source_feed', '{stop_ref,service_day,journey_ref,visit}',
   '{stop_ref,service_day,journey_ref,visit,source_feed}', '{}', '{observed_at}', '{"public.delfi_siri_et_calls_latest": ["select", "insert", "update", "delete"]}', 'delfi_siri_et'),
  ('public.traffic_count_latest', 'readings', 'public.traffic_count_ticks', 'source_feed', '{site_id,measure}', '{site_id,measure}', '{}', '{observed_at}',
   '{"public.traffic_count_latest": ["select", "insert", "update"]}', null)
on conflict (table_name) do nothing;

update ingestor.target_tables set writer = 'readings', written_with = 'public.city_traffic_state'
 where table_name in ('public.city_traffic_segments', 'public.city_traffic_pulls') and writer = 'state';
update ingestor.target_tables set reader_columns = '{last_seen_at}'
 where table_name = 'public.parking_facilities_sid' and reader_columns = '{}';
update ingestor.target_tables set rights = rights || '{"public.station_equipment_ticks": ["select", "insert"]}'
 where table_name = 'public.station_equipment_state' and not rights ? 'public.station_equipment_ticks';

-- last, in this order: see Locks
alter table public.road_weather_forecast alter column source_run_id drop not null;
create or replace trigger road_weather_forecast_ingestor_feed before insert or delete on public.road_weather_forecast
  for each statement when (current_user = 'viafrei_ingestor') execute function ingestor.guard_delay_feed('dwd_road_forecast');

alter table public.gbfs_systems add column if not exists closed_at timestamptz;
comment on column public.gbfs_systems.closed_at is 'When its publisher ended the system (0450); null: it goes on. Readers ask for admitted.';
create or replace trigger gbfs_vehicles_ingestor_owner before insert or update on public.gbfs_vehicles
  for each row execute function ingestor.guard_owner();
create or replace trigger gbfs_vehicles_ingestor_feed before delete on public.gbfs_vehicles
  for each statement execute function ingestor.guard_feed();
