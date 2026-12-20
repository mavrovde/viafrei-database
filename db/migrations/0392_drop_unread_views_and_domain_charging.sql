-- The views nothing reads, and the second set of charging tables nothing writes, dropped (owner 2026-11-23, widened
-- 2026-12-20: no views; readers query tables; a view goes once its readers have moved).
--
-- How "nothing reads" was established, 2026-12-20:
--   - code: each view's name searched on origin/main of every repository that reaches the database (the main
--     repository's workers, viafrei-api, viafrei-ingestor, viafrei-web, viafrei-live-ingestor, viafrei-infra,
--     viafrei-mcp), their tests included: no hit for any view below;
--   - production, read only: pg_stat_statements (since 2026-11-14) has no statement over any of them by a role that
--     still connects. The four public views below were read only by viafrei_digest (the retired digest),
--     viafrei_mcp (the MCP server before it read the API, #1374) and viafrei_status (the retired status console);
--     none of those roles has had a session since, and no deployment runs as them;
--   - the database: no view, function or policy depends on any of them (pg_depend, function bodies).
--
-- 1. The domain tables' _merged views (14 of the 24): the ingestor's own convention for an ad-hoc read, never read
--    by a statement; the ten still named by a test or a reader elsewhere (road_works, route_recommendations,
--    speed_cameras and the seven transit_*_odbl) stay until those move.
-- 2. public.motorway_summary_live, public.service_alert_lands_live, public.transit_station_live,
--    public.weather_warnings_area_live_de: the retired readers' views.
-- 3. domains.charging_points (0295) and domains.charging_point_status (0296, 45 empty day partitions on production):
--    0 rows each on production, no ingestor source registered for either domain (ingestor.sources), no config that
--    writes them; the ingestor writes the public charging tables instead (0390). With charging_points_merged gone
--    (1.), nothing depends on them. The tick table's partition_retention row goes with it, so the partition maker
--    and the retention stop asking for its days. No partition_archives row names it (the cold store archived none).
--
-- Locks: each drop takes ACCESS EXCLUSIVE on what it drops, which nothing reads; the lock_timeout gives up instead of
-- queueing should a session hold one anyway.
--
-- rollback:
--   irreversible: the views' and tables' definitions are in their creating files (0293 baseline, 0295, 0296,
--   0297-0301 and the files that changed them); a restore re-runs those statements, with no rows to bring back.
--   delete from schema_migrations where version = 392;

set local lock_timeout = '5s';

drop view domains.charging_points_merged;
drop view domains.hydrogen_stations_merged;
drop view domains.parking_facilities_merged;
drop view domains.parking_facilities_bysa_merged;
drop view domains.parking_facilities_odbl_merged;
drop view domains.parking_facilities_sid_merged;
drop view domains.road_context_features_merged;
drop view domains.road_events_merged;
drop view domains.road_weather_stations_merged;
drop view domains.street_bay_state_merged;
drop view domains.street_bays_merged;
drop view domains.weather_warnings_merged;
drop view domains.weather_warnings_en_merged;
drop view domains.webcams_merged;

drop view public.motorway_summary_live;
drop view public.service_alert_lands_live;
drop view public.transit_station_live;
drop view public.weather_warnings_area_live_de;

drop table domains.charging_points;
drop table domains.charging_point_status;
delete from public.partition_retention where schema_name = 'domains' and table_name = 'charging_point_status';
