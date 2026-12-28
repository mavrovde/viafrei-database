/** 0336: the platform relations api_reader reads, shared by its tests. */
/** The relations the 50 contract views read (pg_depend of their rules), granted to api_reader by 0336. */
export const API_READER_BASE: readonly string[] = [
  "control.data_status",
  "domains.train_board_departures",
  ...[
    "ags_regions", "autobahn_events", "autobahn_roads", "autobahn_sweeps", "charging_point_status", "charging_points", "charging_sites",
    "contract_source_domains", "contract_source_rules", "contract_sources", "db_facilities", "db_stations", "delfi_service_alerts",
    "delfi_siri_et_calls_latest", "delfi_siri_et_stop_pairs", "driving_rule_facts", "driving_rule_topics", "feed_checks", "feeds", "fuel_prices",
    "fuel_products", "fuel_stations", "gazetteer_places", "gbfs_station_status", "gbfs_stations", "gbfs_systems", "gbfs_vehicles",
    "gtfs_service_dates", "hh_cameras", "hydrogen_stations", "lez_feed_places", "lez_list_entries", "lez_zone_overlaps", "lez_zones_live",
    "licence_texts", "lorry_city_live", "lorry_hb_live", "lorry_ivm_live", "lorry_long_network_live", "lorry_sevas_live",
    "message_coverage_sources", "osm_addresses", "osm_pois", "osm_speed_cameras", "parking_facilities", "parking_facilities_bysa",
    "parking_facilities_odbl", "parking_facilities_sid", "parking_occupancy", "parking_occupancy_odbl", "parking_occupancy_sid",
    "road_event_ticks", "road_events", "routes", "source_register", "source_register_notes", "source_terms", "source_terms_texts",
    "speed_enforcement", "station_equipment", "station_equipment_state", "station_index_live", "stop_times", "stops", "street_bay_state",
    "street_bays", "tmc_locations", "transit_delays", "transit_delays_live", "transit_punctuality_area_live", "transit_stop_modes", "trips",
    "weather_warnings",
  ].map((t) => `public.${t}`),
].sort((a, b) => a.localeCompare(b));

/** The relations 0345 grants api_reader beside 0336's, read by viafrei_mcp for the answers viafrei-api reproduces; its seventh, a view, went with 0452. */
export const API_READER_0345: readonly string[] = [
  "gtfs_untimed_trips", "road_weather_forecast", "road_weather_stations", "vbb_transit_delays", "vbn_transit_delays", "vrn_transit_delays",
].map((t) => `public.${t}`);

/** The base tables 0347 grants api_reader SELECT on, behind the answers of the MCP change list viafrei-api carries. */
export const API_READER_0347: readonly string[] = [
  "autobahn_jam_hours", "bfrk_stops", "bw_detours", "charging_site_twin_claims", "charging_site_twin_pairs", "charging_status_runs",
  "connect_transit_delays", "db_station_boards", "db_station_numbers", "delfi_siri_et_calls", "fuel_price_latest",
  "gtfs_route_kreise", "gtfs_stale_trips", "hh_roadworks", "los_lane_sites", "los_lane_state", "los_sites", "los_state", "motorway_summary", "mvv_bus_load",
  "opendata_roadworks", "osm_boundary_de", "parking_forecast_profiles", "road_context_features", "road_event_locations", "road_event_twins",
  "station_accessibility", "station_metro_osm", "station_slugs", "stop_access_odbl", "traffic_count_latest", "traffic_count_profiles", "traffic_count_sites",
].map((t) => `public.${t}`);

/** The run ledgers 0347 grants api_reader by column: only the columns the API's statements read, never a run's error, raw path or worker fields. */
export const API_READER_0347_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  "public.feed_runs": ["id", "feed_key", "status", "started_at", "finished_at", "items_seen", "exchange_protocol", "jumped", "etag", "last_modified"],
  "public.ingest_runs": ["provider", "status", "started_at", "note"],
};

/** The relations 0350 grants api_reader: the charging feed register, the energy page slugs, and the run extents and versions the charging freshness read takes. */
export const API_READER_0350: readonly string[] = ["charging_feed_register", "energy_page_slugs", "feed_run_extents", "feed_versions"].map((t) => `public.${t}`);

/** The relation 0354 grants api_reader: the newest tick of each charging point and feed, which the charging read near a point probes once a point. */
export const API_READER_0354: readonly string[] = ["charging_point_status_newest"].map((t) => `public.${t}`);

/** The relation 0363 grants api_reader whole: the source families holding rows of each answer dataset (its datasets table only by column, dataset and checked_at). */
export const API_READER_0363: readonly string[] = ["control.family_holdings"];

/** The relation 0367 grants api_reader: the newest deltaPull tick of each charging point and feed, the charging read's answer when the newest tick lies outside the snapshot window. */
export const API_READER_0367: readonly string[] = ["charging_point_status_newest_delta"].map((t) => `public.${t}`);

/** The relations 0370 grants api_reader, for the site's page catalogue: the place slugs whole, the two energy page key tables only through their row-level security (charging rows only). */
export const API_READER_0370: readonly string[] = ["energy_page_key_heads", "energy_page_keys", "place_slugs"].map((t) => `public.${t}`);

/** The relations 0371 grants api_reader whole: the map streets (the street lines and their two tile drawings) and the towns' websites. */
export const API_READER_0371: readonly string[] = ["osm_street_tiles", "osm_street_tiles_lo", "osm_streets", "place_websites"].map((t) => `public.${t}`);

/** 0373: the translation cache the API reads for the provider messages in the site's languages. */
export const API_READER_0373: readonly string[] = ["public.translation_cache"];

/** 0396: the DWD warnings the ingestor writes (viafrei-ingestor#190), German and English, which the API reads in place of the public tables. */
export const API_READER_0396: readonly string[] = ["domains.weather_warnings", "domains.weather_warnings_en"];

/** 0397: the punctuality of every area, which the ingestor's derive unit keeps for the API's area read (viafrei-api #507). */
export const API_READER_0397: readonly string[] = ["domains.transit_punctuality"];

/** 0398: the source rules and the feed-to-register links, the fixed lists contract_source_rules and contract_sources now read (viafrei-api #509). */
export const API_READER_0398: readonly string[] = ["public.feed_source_links", "public.source_rules"];

/** 0402: each known family's resolved source rule, which the API joins by name instead of matching the rules' patterns (viafrei-api #63). */
export const API_READER_0402: readonly string[] = ["public.source_family_rules"];

/** 0412: the city roadworks the ingestor writes, which the API reads around a position, and the source catalogue (which source is on, its cadence). */
export const API_READER_0412: readonly string[] = ["domains.road_works", "public.feed_catalog"];
/** 0415: the SEVAS lorry rules, whole, for the place read's planar distance (geom_utm). */
export const API_READER_0415: readonly string[] = ["public.lorry_sevas"];

/** 0424: city traffic, the traffic counts and the coach timetable (ODbL), whole. */
export const API_READER_0424: readonly string[] = [
  ...["city_traffic_pulls", "city_traffic_segments", "city_traffic_state", "traffic_count_ticks"].map((t) => `public.${t}`),
  ...["agencies", "routes", "service_dates", "stop_times", "stops", "trip_updates", "trips"].map((t) => `domains.transit_${t}_odbl`),
];

/** 0435: the lorry rules of the cities, Bremen, the IVM and the long lorries, whole; the reader leaves the closed rows out. */
export const API_READER_0435: readonly string[] = ["public.lorry_city", "public.lorry_hb", "public.lorry_ivm", "public.lorry_long_network"];

/** 0437: the answers the API's processes keep for each other. */
export const API_READER_0437: readonly string[] = ["live.kept_answers"];

/** 0456: the former page addresses, only through row-level security (0457: the four kinds it names). */
export const API_READER_0456: readonly string[] = ["public.energy_page_slug_history"];

/** Every relation outside contract that api_reader reads: 0336's, 0345's, 0347's, 0350's, 0354's, 0363's, 0367's, 0370's, 0371's, 0373's, 0396's, 0397's, 0398's, 0402's, 0412's, 0415's, 0424's, 0435's, 0437's and 0456's. */
export const API_READER_RELATIONS: readonly string[] = [...API_READER_BASE, ...API_READER_0345, ...API_READER_0347, ...API_READER_0350, ...API_READER_0354, ...API_READER_0363, ...API_READER_0367, ...API_READER_0370, ...API_READER_0371, ...API_READER_0373, ...API_READER_0396, ...API_READER_0397, ...API_READER_0398, ...API_READER_0402, ...API_READER_0412, ...API_READER_0415, ...API_READER_0424, ...API_READER_0435, ...API_READER_0437, ...API_READER_0456].sort((a, b) => a.localeCompare(b));
