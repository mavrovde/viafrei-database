-- The tables over 100 000 rows that take updates or deletes are vacuumed before their dead rows reach 5 %, and four
-- tables rewritten in place leave room on their pages for heap-only updates (viafrei-database #144, AC4: dead rows
-- under 5 % on every table over 100 000 rows; What 2: fillfactor for upsert tables so updates stay HOT).
--
-- Production, read only, 2026-12-18 about 10:15 UTC (pg_stat_user_tables): at the cluster's default
-- autovacuum_vacuum_scale_factor 0.2 a table is vacuumed at 50 rows + 20 % dead, so between two vacuums its dead share
-- climbs to about 17 %. Over 5 % at the reading: road_event_locations 14.3 %, charging_point_status_newest_delta
-- 9.5 %, error_events 8.0 %, stops 7.9 %, weather_warnings 6.4 %, ingest_runs 6.2 %, road_events 6.1 %,
-- charging_point_status_newest 5.8 %, energy_page_slugs 5.1 %; transit_stop_modes 4.9 % and trips 4.5 % on their way
-- up. stop_times, at its own 0.1 (35 M rows), may reach 9 %.
--
-- Vacuum. Every such table without a vacuum setting of its own, and stop_times, is vacuumed after 1 000 + 4 % dead
-- rows: at most 4.6 % of a table of 155 000 rows (road_events), under 4.1 % of the larger ones. The analyse
-- thresholds are not touched, and neither are the tables 0333, 0344, 0382 and 0383 set from their measured rates
-- (each already vacuumed under 5 %), nor the platform's domains.* tables.
--
-- Each vacuum updates the table's pg_class row, which makes every cached plan over it plan again once (0383's root
-- cause); a lower threshold means more of those. The most read of these tables, road_events, was already vacuumed
-- 1 752 times in 34 days (about every 28 minutes, its updates come in bursts); the heap-only updates below leave
-- fewer dead rows to reach the threshold.
--
-- Fillfactor (pg_stat_user_tables since 2026-11-14: updates, heap-only share, share moved to a new page):
--   trips             61.7 M upd, 20 % HOT, 79 % new page  the timetable load's upsert rewrites every trip; of the
--                                                          columns it sets only route_id is indexed, and it rarely
--                                                          changes
--   stops              0.7 M upd, 17 % HOT, 80 % new page  the same load's upsert of stops
--   weather_warnings  35.5 M upd, 53 % HOT, 46 % new page  update sets last_seen_at and updated_at, neither indexed
--   road_events       47.4 M upd, 63 % HOT, 25 % new page  the event upsert, indexed columns mostly unchanged
-- An update can stay heap-only only when its page has room for the new version; a full page sends it to another page
-- and every index gets an entry. trips and stops take fillfactor 70, weather_warnings and road_events 80. The setting
-- governs the pages written from now on; the tables reach it as their rows are rewritten, with no rewrite here.
--
-- Rows read and written are the same; only when autovacuum runs and where new row versions land change.
--
-- rollback:
--   alter table <each table below> reset (autovacuum_vacuum_scale_factor, autovacuum_vacuum_threshold);
--   alter materialized view public.transit_stop_modes reset (autovacuum_vacuum_scale_factor, autovacuum_vacuum_threshold);
--   alter table public.stop_times set (autovacuum_vacuum_scale_factor = 0.1);
--   alter table public.stop_times reset (autovacuum_vacuum_threshold);
--   alter table public.trips reset (fillfactor); alter table public.stops reset (fillfactor);
--   alter table public.weather_warnings reset (fillfactor); alter table public.road_events reset (fillfactor);
--   delete from schema_migrations where version = 387;

set local lock_timeout = '5s';

alter table public.trips set (fillfactor = 70, autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.stops set (fillfactor = 70, autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.weather_warnings set (fillfactor = 80, autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.road_events set (fillfactor = 80, autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);

alter table public.stop_times set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.road_weather_forecast set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.charging_point_status_newest set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.charging_point_status_newest_delta set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.translation_cache set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.road_event_locations set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter materialized view public.transit_stop_modes set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.error_events set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.ingest_runs set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.autobahn_jam_hours set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.charging_status_runs set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.energy_page_slugs set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
alter table public.lorry_sevas set (autovacuum_vacuum_scale_factor = 0.04, autovacuum_vacuum_threshold = 1000);
