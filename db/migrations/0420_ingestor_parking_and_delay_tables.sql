-- The ingestor writes into six more of the platform's existing tables, a feed at
-- a time, once the feed is handed to it (0416 has the design, the guard and the
-- handover): the car parks, their readings and forecast, the bays' state and
-- ticks, and DELFI's trip delays.
--
-- State tables, SELECT, INSERT and UPDATE (no DELETE: a row it ends is closed):
--   parking_facilities, parking_forecast_profiles, street_bay_state.
-- Readings, SELECT and INSERT alone, appended and never changed; the partitions
-- are reached through their parent and get no grant of their own:
--   parking_occupancy, street_bay_ticks, transit_delays (SELECT since 0397).
-- USAGE on parking_facilities_id_seq; parking_forecast_profiles.id is an
-- identity column, which needs none.
--
-- The trigger <table>_ingestor_owner (0416's ingestor.guard_owner) goes on the
-- four tables with an owner column (source_feed): parking_facilities,
-- parking_forecast_profiles, parking_occupancy, street_bay_state. On
-- parking_occupancy it is created on the parent; PostgreSQL gives it to every
-- partition, today's and a later one's. street_bay_ticks and transit_delays have
-- no source_feed and take no trigger: the database does not check there whose
-- row the ingestor appends. A bay's tick is written by the statement that writes
-- its state, whose row the trigger judges.
--
-- Locks: SHARE ROW EXCLUSIVE on the four tables and on the partitions of
-- parking_occupancy until the commit, so a write to them waits that long; no
-- reader waits, and no row is read or rewritten. lock_timeout ends the wait
-- behind an open write after 5 s, and the migrator tries the file again.
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   drop trigger if exists parking_facilities_ingestor_owner on public.parking_facilities;
--   drop trigger if exists parking_forecast_profiles_ingestor_owner on public.parking_forecast_profiles;
--   drop trigger if exists parking_occupancy_ingestor_owner on public.parking_occupancy;
--   drop trigger if exists street_bay_state_ingestor_owner on public.street_bay_state;
--   revoke select, insert, update on public.parking_facilities, public.parking_forecast_profiles, public.street_bay_state from viafrei_ingestor;
--   revoke select, insert on public.parking_occupancy, public.street_bay_ticks from viafrei_ingestor;
--   revoke insert on public.transit_delays from viafrei_ingestor;
--   revoke usage on sequence public.parking_facilities_id_seq from viafrei_ingestor;
--   delete from schema_migrations where version = 420;
--   commit;
-- A key handed over must be given back first (ingestor.give_feed).

set local lock_timeout = '5s';

grant select, insert, update on public.parking_facilities, public.parking_forecast_profiles, public.street_bay_state to viafrei_ingestor;
grant select, insert on public.parking_occupancy, public.street_bay_ticks to viafrei_ingestor;
grant insert on public.transit_delays to viafrei_ingestor;
grant usage on sequence public.parking_facilities_id_seq to viafrei_ingestor;

create or replace trigger parking_facilities_ingestor_owner before insert or update on public.parking_facilities
  for each row execute function ingestor.guard_owner();
create or replace trigger parking_forecast_profiles_ingestor_owner before insert or update on public.parking_forecast_profiles
  for each row execute function ingestor.guard_owner();
create or replace trigger parking_occupancy_ingestor_owner before insert or update on public.parking_occupancy
  for each row execute function ingestor.guard_owner();
create or replace trigger street_bay_state_ingestor_owner before insert or update on public.street_bay_state
  for each row execute function ingestor.guard_owner();
