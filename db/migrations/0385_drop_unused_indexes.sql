-- no-transaction: drops 58 indexes with drop index concurrently, which
-- PostgreSQL refuses inside a transaction block. Idempotent: every drop is if
-- exists, so a database that no longer holds an index is left as it is, and a
-- file stopped part-way is run again from the top.
--
-- Non-unique indexes no statement reads (viafrei-database #144, AC1: every
-- non-unique index has scans over 7 days, or is dropped). 387 MB together on
-- production; every write to their tables maintained them.
--
-- Production, read only, 2026-12-18 about 10:00 UTC: pg_stat_user_indexes,
-- whose counters run since 2026-11-14 (34 days; the restart of 2026-12-15 kept
-- them: 245 indexes show a last scan before it). Each index below is not
-- unique, backs no constraint and no foreign key's leading column, is not on a
-- partition, was built more than 7 days ago, and has had no scan for 7 days or
-- more (last_idx_scan). The current readers were searched before this file:
-- viafrei-api's 383 named statements, the ingestors, the main application's
-- workers and this repository's jobs; no statement of them filters, joins or
-- orders the way one of these indexes serves, or its reader is retired.
--
-- 1. The contract views' expression indexes (13). The API read the contract.*
--    views until it moved to SQL over the base tables; no role has run a
--    statement over contract.* since, and none of the API's statements builds
--    these expressions in a filter. Last scans 2026-11-23 to 2026-11-26.
-- 2. Readers retired with the digest, the old site and the status console
--    (16): last scans 2026-11-16 to 2026-11-29, none since.
-- 3. Never scanned since the counters began (27).
-- 4. The two backfills' walks (2): road_events_entry_records_backfill and
--    road_events_entry_static_backfill have no row left to fill (0 of each on
--    production) and no caller since 2026-11-29. The functions stay; with no
--    row left a call reads nothing either way.
--
-- Kept, though unscanned for 7 days, and why: osm_addresses_postcode and the
-- open_land indexes of osm_addresses, osm_streets and osm_speed_cameras (the
-- OSM loads' monthly close of unseen rows, the API's postcode reads);
-- energy_page_keys_feed and place_website_checks_checked_at (jobs that run
-- less often than weekly); fuel_station_watch_sample_stratum (the fuel sample
-- command); stops_contract_name_order and stops_contract_area_key (0379 and
-- 0380, applied 2026-12-17); road_events_geom_gist, osm_pois_kind,
-- lorry_long_network_road_open, lorry_ivm_geom_open, watches_session (the main
-- application's watch and search code and its tests still name them); the
-- leading-column indexes of foreign keys; the empty geography indexes of
-- parking_facilities_odbl and parking_facilities_sid, which the API's parking
-- reads by position once their feeds load; the access.* and live.* tables'
-- indexes (owned by the API and the live ingestor); the domains.* tables (the
-- platform's generated tables) and the tiger schema (the extension's).
--
-- A concurrent drop takes SHARE UPDATE EXCLUSIVE on the table and waits for
-- the transactions that use the index, then ACCESS EXCLUSIVE on the index alone
-- for a moment: no reader or writer of the table is blocked. Rows read and
-- written are the same; only the plans that never chose these indexes remain.
--
-- rollback:
--   create index concurrently if not exists stops_contract_stop_place on public.stops USING btree (((((gtfs_feed_key)::text || ':'::text) || COALESCE(parent_id, id)))) WHERE (deleted_at IS NULL);
--   create index concurrently if not exists charging_points_contract_site on public.charging_points USING btree ((((source_feed || ':'::text) || site_id))) WHERE (deleted_at IS NULL);
--   create index concurrently if not exists charging_sites_contract_location on public.charging_sites USING gist ((((geom)::geometry(Point,4326))::geography)) WHERE (closed_at IS NULL);
--   create index concurrently if not exists lorry_sevas_contract_geography on public.lorry_sevas USING gist ((((geom)::geometry)::geography)) WHERE (closed_at IS NULL);
--   create index concurrently if not exists lorry_city_contract_geography on public.lorry_city USING gist ((((geom)::geometry)::geography)) WHERE (closed_at IS NULL);
--   create index concurrently if not exists lorry_long_network_contract_geography on public.lorry_long_network USING gist ((((geom)::geometry)::geography)) WHERE (closed_at IS NULL);
--   create index concurrently if not exists lorry_hb_contract_geography on public.lorry_hb USING gist ((((geom)::geometry)::geography)) WHERE (closed_at IS NULL);
--   create index concurrently if not exists lorry_ivm_contract_geography on public.lorry_ivm USING gist ((((geom)::geometry)::geography)) WHERE (closed_at IS NULL);
--   create index concurrently if not exists parking_facilities_contract_id on public.parking_facilities USING btree ((('p:'::text || id)));
--   create index concurrently if not exists parking_facilities_odbl_contract_id on public.parking_facilities_odbl USING btree ((('odbl:'::text || id)));
--   create index concurrently if not exists parking_facilities_sid_contract_id on public.parking_facilities_sid USING btree ((('sid:'::text || id)));
--   create index concurrently if not exists parking_facilities_odbl_contract_location on public.parking_facilities_odbl USING gist ((((st_pointonsurface((geom)::geometry))::geometry(Point,4326))::geography)) WHERE (closed_at IS NULL);
--   create index concurrently if not exists parking_facilities_sid_contract_location on public.parking_facilities_sid USING gist ((((st_pointonsurface((geom)::geometry))::geometry(Point,4326))::geography)) WHERE (closed_at IS NULL);
--   create index concurrently if not exists feed_runs_feed_changed on public.feed_runs USING btree (feed_key, finished_at DESC) WHERE ((finished_at IS NOT NULL) AND (budget_hit IS NULL) AND (((COALESCE(items_inserted, 0) + COALESCE(items_updated, 0)) + COALESCE(items_closed, 0)) > 0));
--   create index concurrently if not exists feed_runs_feed_refused on public.feed_runs USING btree (feed_key, finished_at DESC) INCLUDE (status, budget_hit) WHERE ((finished_at IS NOT NULL) AND (budget_hit IS NOT NULL));
--   create index concurrently if not exists ingest_runs_provider_finished on public.ingest_runs USING btree (provider, finished_at DESC) INCLUDE (status) WHERE (finished_at IS NOT NULL);
--   create index concurrently if not exists ingest_runs_provider_changed on public.ingest_runs USING btree (provider, finished_at DESC) WHERE ((finished_at IS NOT NULL) AND (budget_hit IS NULL) AND (COALESCE(rows, 0) > 0));
--   create index concurrently if not exists ingest_runs_provider_refused on public.ingest_runs USING btree (provider, finished_at DESC) INCLUDE (status, budget_hit) WHERE ((finished_at IS NOT NULL) AND (budget_hit IS NOT NULL));
--   create index concurrently if not exists stops_name_trgm on public.stops USING gin (lower(name) gin_trgm_ops);
--   create index concurrently if not exists ops_requests_pending on public.ops_requests USING btree (requested_at) WHERE (state = 'pending'::text);
--   create index concurrently if not exists ops_requests_target on public.ops_requests USING btree (target, requested_at DESC);
--   create index concurrently if not exists watches_open_by_kind on public.watches USING btree (kind, key) WHERE (stopped_at IS NULL);
--   create index concurrently if not exists watch_events_created on public.watch_events USING btree (created_at);
--   create index concurrently if not exists parking_facilities_odbl_road on public.parking_facilities_odbl USING btree (road, kind) WHERE (closed_at IS NULL);
--   create index concurrently if not exists parking_facilities_bysa_road on public.parking_facilities_bysa USING btree (road, kind) WHERE (closed_at IS NULL);
--   create index concurrently if not exists station_equipment_equipment_no on public.station_equipment USING btree (equipment_no) WHERE (equipment_no IS NOT NULL);
--   create index concurrently if not exists bfrk_stops_geom on public.bfrk_stops USING gist (geom) WHERE (closed_at IS NULL);
--   create index concurrently if not exists stop_access_odbl_geom on public.stop_access_odbl USING gist (geom) WHERE (closed_at IS NULL);
--   create index concurrently if not exists lez_zones_open_geom on public.lez_zones USING gist (geom) WHERE (closed_at IS NULL);
--   create index concurrently if not exists ags_regions_geom_gist on public.ags_regions USING gist (geom) WHERE (geom IS NOT NULL);
--   create index concurrently if not exists ags_regions_name_trgm on public.ags_regions USING gin (name_norm gin_trgm_ops);
--   create index concurrently if not exists alarm_episodes_cleared_at_idx on public.alarm_episodes USING btree (cleared_at) WHERE (cleared_at IS NOT NULL);
--   create index concurrently if not exists changes_budget on control.changes USING btree (budget_key, at DESC);
--   create index concurrently if not exists delfi_service_alerts_open_kreise on public.delfi_service_alerts USING gin (kreise) WHERE (closed_at IS NULL);
--   create index concurrently if not exists fuel_station_watch_due_idx on public.fuel_station_watch USING btree (active, priority, last_polled_at NULLS FIRST);
--   create index concurrently if not exists fuel_stations_detail_stale on public.fuel_stations USING btree (detail_refreshed_at NULLS FIRST);
--   create index concurrently if not exists hh_cameras_open_geom on public.hh_cameras USING gist (geom) WHERE (closed_at IS NULL);
--   create index concurrently if not exists hh_roadwork_versions_observed on public.hh_roadwork_versions USING btree (site_id, observed_at DESC);
--   create index concurrently if not exists lez_zone_versions_observed on public.lez_zone_versions USING btree (source_feed, zone_id, observed_at DESC);
--   create index concurrently if not exists los_lane_sites_site_open on public.los_lane_sites USING btree (site_id) WHERE (closed_at IS NULL);
--   create index concurrently if not exists los_sites_geom_gist on public.los_sites USING gist (geom) WHERE (closed_at IS NULL);
--   create index concurrently if not exists oom_kills_container_killed on public.oom_kills USING btree (container, killed_at DESC);
--   create index concurrently if not exists opendata_roadwork_versions_observed on public.opendata_roadwork_versions USING btree (source_feed, site_id, observed_at DESC);
--   create index concurrently if not exists osm_pois_everyday_geom on public.osm_pois USING gist (geom) WHERE ((closed_at IS NULL) AND (((category || '='::text) || category_value) = ANY (ARRAY['amenity=pharmacy'::text, 'healthcare=pharmacy'::text, 'amenity=hospital'::text, 'amenity=clinic'::text, 'amenity=doctors'::text, 'healthcare=hospital'::text, 'healthcare=clinic'::text, 'healthcare=doctor'::text, 'building=hospital'::text, 'shop=supermarket'::text, 'building=supermarket'::text, 'amenity=atm'::text, 'amenity=bank'::text, 'amenity=police'::text, 'amenity=toilets'::text, 'amenity=post_office'::text])));
--   create index concurrently if not exists osm_pois_place_name on public.osm_pois USING btree (place_norm, name_norm) WHERE ((closed_at IS NULL) AND (place_norm IS NOT NULL));
--   create index concurrently if not exists osm_streets_lo_secondary on public.osm_streets USING gist (geom_lo) WHERE ((closed_at IS NULL) AND (cls <= 4));
--   create index concurrently if not exists osm_streets_lo_trunk on public.osm_streets USING gist (geom_lo) WHERE ((closed_at IS NULL) AND (cls <= 2));
--   create index concurrently if not exists parking_facilities_station on public.parking_facilities USING btree (station_name_norm, kind) WHERE ((station_name_norm IS NOT NULL) AND (closed_at IS NULL) AND (deleted_at IS NULL));
--   create index concurrently if not exists parking_sites_deleted on public.parking_sites USING btree (deleted_at) WHERE (deleted_at IS NOT NULL);
--   create index concurrently if not exists parking_sites_geom_gist on public.parking_sites USING gist (geom);
--   create index concurrently if not exists refusals_budget on control.refusals USING btree (budget_key, at DESC);
--   create index concurrently if not exists refusals_subject on control.refusals USING btree (subject, at DESC) WHERE (subject IS NOT NULL);
--   create index concurrently if not exists road_event_locations_deleted on public.road_event_locations USING btree (deleted_at) WHERE (deleted_at IS NOT NULL);
--   create index concurrently if not exists source_schedule_host on public.source_schedule USING btree (host);
--   create index concurrently if not exists station_accessibility_stop_place on public.station_accessibility USING btree (stop_place_id) WHERE (closed_at IS NULL);
--   create index concurrently if not exists weather_warnings_en_live_base on public.weather_warnings_en USING btree (base_identifier, sent_at DESC) WHERE (closed_at IS NULL);
--   create index concurrently if not exists road_events_entry_records_unfilled on public.road_events USING btree (id) WHERE (entry_records IS NULL);
--   create index concurrently if not exists road_events_entry_static_unfilled on public.road_events USING btree (id) WHERE (entry_static IS NULL);
--   delete from schema_migrations where version = 385;

-- lock_timeout bounds each drop's wait for its locks; a drop that waits longer
-- fails with 55P03 and migrate retries the file, every drop being if exists.
-- Set for this file's session and reset at its end, as no transaction holds a
-- set local here.
set lock_timeout = '5s';

-- 1. the contract views' expression indexes
drop index concurrently if exists public.stops_contract_stop_place;
drop index concurrently if exists public.charging_points_contract_site;
drop index concurrently if exists public.charging_sites_contract_location;
drop index concurrently if exists public.lorry_sevas_contract_geography;
drop index concurrently if exists public.lorry_city_contract_geography;
drop index concurrently if exists public.lorry_long_network_contract_geography;
drop index concurrently if exists public.lorry_hb_contract_geography;
drop index concurrently if exists public.lorry_ivm_contract_geography;
drop index concurrently if exists public.parking_facilities_contract_id;
drop index concurrently if exists public.parking_facilities_odbl_contract_id;
drop index concurrently if exists public.parking_facilities_sid_contract_id;
drop index concurrently if exists public.parking_facilities_odbl_contract_location;
drop index concurrently if exists public.parking_facilities_sid_contract_location;

-- 2. readers retired with the digest, the old site and the status console
drop index concurrently if exists public.feed_runs_feed_changed;
drop index concurrently if exists public.feed_runs_feed_refused;
drop index concurrently if exists public.ingest_runs_provider_finished;
drop index concurrently if exists public.ingest_runs_provider_changed;
drop index concurrently if exists public.ingest_runs_provider_refused;
drop index concurrently if exists public.stops_name_trgm;
drop index concurrently if exists public.ops_requests_pending;
drop index concurrently if exists public.ops_requests_target;
drop index concurrently if exists public.watches_open_by_kind;
drop index concurrently if exists public.watch_events_created;
drop index concurrently if exists public.parking_facilities_odbl_road;
drop index concurrently if exists public.parking_facilities_bysa_road;
drop index concurrently if exists public.station_equipment_equipment_no;
drop index concurrently if exists public.bfrk_stops_geom;
drop index concurrently if exists public.stop_access_odbl_geom;
drop index concurrently if exists public.lez_zones_open_geom;

-- 3. never scanned since the counters began
drop index concurrently if exists public.ags_regions_geom_gist;
drop index concurrently if exists public.ags_regions_name_trgm;
drop index concurrently if exists public.alarm_episodes_cleared_at_idx;
drop index concurrently if exists control.changes_budget;
drop index concurrently if exists public.delfi_service_alerts_open_kreise;
drop index concurrently if exists public.fuel_station_watch_due_idx;
drop index concurrently if exists public.fuel_stations_detail_stale;
drop index concurrently if exists public.hh_cameras_open_geom;
drop index concurrently if exists public.hh_roadwork_versions_observed;
drop index concurrently if exists public.lez_zone_versions_observed;
drop index concurrently if exists public.los_lane_sites_site_open;
drop index concurrently if exists public.los_sites_geom_gist;
drop index concurrently if exists public.oom_kills_container_killed;
drop index concurrently if exists public.opendata_roadwork_versions_observed;
drop index concurrently if exists public.osm_pois_everyday_geom;
drop index concurrently if exists public.osm_pois_place_name;
drop index concurrently if exists public.osm_streets_lo_secondary;
drop index concurrently if exists public.osm_streets_lo_trunk;
drop index concurrently if exists public.parking_facilities_station;
drop index concurrently if exists public.parking_sites_deleted;
drop index concurrently if exists public.parking_sites_geom_gist;
drop index concurrently if exists control.refusals_budget;
drop index concurrently if exists control.refusals_subject;
drop index concurrently if exists public.road_event_locations_deleted;
drop index concurrently if exists public.source_schedule_host;
drop index concurrently if exists public.station_accessibility_stop_place;
drop index concurrently if exists public.weather_warnings_en_live_base;

-- 4. the finished backfills' walks
drop index concurrently if exists public.road_events_entry_records_unfilled;
drop index concurrently if exists public.road_events_entry_static_unfilled;

reset lock_timeout;
