-- Eight more tables the workers rewrite all day, analysed and vacuumed at thresholds set from their measured change
-- rates, as 0333 and 0382 do for smaller ones (viafrei-api #338).
--
-- Root cause (0333's): each autoanalyze or autovacuum of a table changes its relcache entry, and every cached plan
-- that reads the table, every connection's named statement, is planned again on its next call. At the defaults
-- (50 rows + 10 % analysed, 50 rows + 20 % vacuumed, inserts vacuumed after 1 000 + 20 %) these tables are analysed
-- or vacuumed every one to ten minutes; delfi_siri_et_calls_latest, at its own 2 % since before 0344, every few
-- minutes too.
--
-- Production, read only, 2026-12-17 20:32-20:40 UTC (463 s, the API pod 65 min old): live rows; inserted, updated
-- and deleted rows a second; the share of updates that were heap-only; autoanalyses and autovacuums in the window:
--   public.gbfs_vehicles                12 336   79 ins + 79 del/s                 6 aa  6 av  (every vehicle replaced
--                                                                                               about every 2.5 min)
--   public.delfi_siri_et_calls_latest 6 517 530  78 ins + 203 upd + 272 del/s, 100 % HOT  1 aa  1 av
--   public.db_facilities                 3 806    8.2 upd/s,  29 % HOT                 1 aa  1 av
--   public.station_equipment_state       3 495    7.5 upd/s,   0 % HOT                 1 aa  1 av
--   public.los_state                     2 137    4.3 upd/s,  88 % HOT                 1 aa  1 av
--   public.parking_facilities            6 209    1.6 upd/s, 100 % HOT                 1 aa
--   public.street_bay_state                424    0.05 upd/s, 100 % HOT                1 aa
--   public.gbfs_stations                 8 266    6.5 M updates and 4 157 autoanalyses since the statistics began
-- In the API's 1 778 s window of 19:58-20:28 UTC (pg_stat_statements, the API's role, top level) the statements
-- reading them planned again (plans of calls):
--   delfi_siri_et_calls_latest  5 aa   api_stop_boards_calls 142/18 495, api_board_calls 128/13 186,
--                                      api_board_arrivals 130/6 123 (20.4 s of the window's 58.5 s planning)
--   parking_facilities          7 aa   api_parking_near 73/57 622, api_parking_next_near 74/57 623,
--                                      api_parking_corridor 63/906, api_parking_road 62/436, api_parking_road_scope
--                                      62/408, api_parking_next_road 64/1 342 (16.3 s)
--   db_facilities               6 aa,
--   station_equipment_state            api_station_facilities 169/97 918 (4.5 s)
--   gbfs_vehicles              17 aa,
--   gbfs_stations               5 aa   api_sharing_vehicles_near 291/12 229, api_sharing_stations_near 101/12 298
--   los_state                          api_motorway_measured 10/76 in a 270 s window
--   street_bay_state                   api_bays_near 16/2 338, api_charging_bays 16/4 071 in a 270 s window
--
-- The thresholds, from those rates (analyse after changed rows: inserted, updated and deleted; vacuum after dead rows):
--   * delfi_siri_et_calls_latest: analysed after 2 000 000 changes, about once an hour at the 553 a second above,
--     vacuumed after 1 000 000 dead rows, about once an hour at 272 deletes a second (its updates are heap-only and
--     pruned in place), at most 15 % of the table; its fillfactor 50 (0344) stays, inserts keep the default (1 000 +
--     20 %, every four to five hours). The statistics of a table of the day's calls that turns over in a day move
--     slowly; a time past the histogram's end is read from the index (get_actual_variable_range).
--   * gbfs_vehicles, every row deleted and inserted again: analysed after 2 000 000 changes (about three hours), a
--     vehicle population whose distribution is the same before and after a replacement; vacuumed after 50 000 dead
--     or 50 000 inserted rows (about ten minutes), at most about four times its live rows dead in between.
--   * db_facilities, station_equipment_state, updated in place at several rows a second, most of them not heap-only:
--     analysed after 200 000 changes (about 6.8 and 7.4 hours) and vacuumed after 20 000 dead rows (40 min to a few
--     hours); their keys are fixed, so their statistics do not move with the updates.
--   * los_state, parking_facilities, gbfs_stations, street_bay_state: 0333's 20 000 changes and 5 000 dead rows.
--     los_state is read by api_motorway_measured through last_seen_at >= $2, a column no index covers, so its
--     histogram must follow the clock: at 4.3 updates a second it is analysed about every 78 minutes. gbfs_stations
--     changes at 2.4 or more a second (analysed within about 2.3 hours). street_bay_state changes about 0.05 a second
--     and is analysed about every 4.6 days; no statement filters on its statistics' moving columns.
-- Readers see the same rows; only the plans' cache keeps.
--
-- rollback:
--   alter table <each table below> reset (autovacuum_vacuum_scale_factor, autovacuum_vacuum_threshold,
--     autovacuum_analyze_scale_factor, autovacuum_analyze_threshold);
--   alter table public.gbfs_vehicles reset (autovacuum_vacuum_insert_scale_factor, autovacuum_vacuum_insert_threshold);
--   alter table public.delfi_siri_et_calls_latest set (autovacuum_vacuum_scale_factor = 0.02,
--     autovacuum_analyze_scale_factor = 0.02);
--   delete from schema_migrations where version = 383;

set local lock_timeout = '5s';

alter table public.delfi_siri_et_calls_latest set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 1000000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 2000000
);

alter table public.gbfs_vehicles set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 50000,
  autovacuum_vacuum_insert_scale_factor = 0,
  autovacuum_vacuum_insert_threshold = 50000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 2000000
);

alter table public.db_facilities set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 20000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 200000
);

alter table public.station_equipment_state set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 20000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 200000
);

alter table public.los_state set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 20000
);

alter table public.parking_facilities set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 20000
);

alter table public.gbfs_stations set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 20000
);

alter table public.street_bay_state set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 20000
);
