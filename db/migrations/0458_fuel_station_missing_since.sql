-- When a filling station was first reported missing: public.fuel_station_watch.missing_since,
-- and the rights with which the live ingestor's role viafrei_live_ingestor records that and
-- withdraws the station.
--
-- A station counts as withdrawn only after its source said twice, some time apart, that it does
-- not list it. Nothing held the first word: last_error and last_polled_at are overwritten by the
-- next poll. missing_since holds it; null means not reported missing. What counts as a word, how
-- far apart the two must be, and that a sighting clears both, are the writer's rules, not the
-- database's.
--
-- What viafrei_live_ingestor could do before (0315): read both tables; insert a watch row with
-- station_id, tier, refresh_interval_s, reason, priority and asked_at; update the asking and
-- polling columns of the watch row and the source's own columns of the station. So it can already
-- create a missing watch row. It gets, column by column and no more:
--   fuel_station_watch   insert and update of missing_since: insert too, so that the first word
--                        about a station without a watch row is one statement
--   fuel_stations        update of deleted_at, deleted_reason and deleted_run_id; no insert: a
--                        station is never new and withdrawn at once
-- It still deletes no row of either. No other role gets anything: viafrei_mcp and viafrei_status
-- read the watch table whole, so they can read the new column; api_reader has no right on that
-- table and needs none, it reads deleted_at. Neither table has row-level security, so there is
-- no policy to add.
--
-- Locks: ACCESS EXCLUSIVE on fuel_station_watch for the moment it takes to add a column without a
-- default, no row is written; past lock_timeout the file fails holding nothing and is run again.
-- Applied again, it changes nothing.
--
-- The way back loses the first words recorded until then. Withdrawn stations stay withdrawn.
--
-- rollback:
--   begin; set local lock_timeout = '1500ms';
--   revoke update (deleted_at, deleted_reason, deleted_run_id) on public.fuel_stations from viafrei_live_ingestor;
--   alter table public.fuel_station_watch drop column if exists missing_since;
--   delete from schema_migrations where version = 458;
--   commit;

set local lock_timeout = '1500ms';

alter table public.fuel_station_watch add column if not exists missing_since timestamptz;

comment on column public.fuel_station_watch.missing_since is 'When the source first said that it does not list this station, with no sighting since; null = not reported missing. Written by the live ingestor, which withdraws the station (fuel_stations.deleted_at) only after a second such word some time later (0458).';

grant insert (missing_since), update (missing_since) on public.fuel_station_watch to viafrei_live_ingestor;
grant update (deleted_at, deleted_reason, deleted_run_id) on public.fuel_stations to viafrei_live_ingestor;
