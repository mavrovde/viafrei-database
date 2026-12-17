-- More small tables rewritten by every tick, analysed and vacuumed at their own size, as 0333 does for
-- feed_state, budget_state, source_schedule, gbfs_systems and road_event_twins (viafrei-api #338).
--
-- Root cause (0333's): each autoanalyze or autovacuum of a table changes its relcache entry, and every cached plan
-- that reads the table, every connection's named statement, is planned again on its next call. At the defaults
-- (50 rows + 10 % analysed, 50 rows + 20 % vacuumed) a table of a few hundred rows that the workers rewrite in place
-- all day is analysed after about 60 changed rows, which these tables reach every one to ten minutes.
--
-- Production, read only, 2026-12-17: live rows; the changes, autoanalyses and autovacuums since the statistics
-- began; and over a 601 s window at 12:00-12:10 UTC the changed rows a second and the autoanalyses an hour:
--   public.source_hosts         13   4 217 274 upd   46 893 aa  46 903 av   1.5/s  60 aa/h
--   public.autobahn_roads      121   1 860 114 upd   17 927 aa  19 899 av   0.5/s  24 aa/h
--   public.autobahn_sweeps     320   1 430 716 upd    9 594 aa   9 507 av   0.6/s  12 aa/h
--   public.motorway_summary    121   1 082 708 ins + 1 082 708 del, 8 948 aa  10 397 av   0.8/s  12 aa/h
--   public.feed_versions       303     717 595 upd    8 032 aa   6 599 av   0.3/s  12 aa/h
--   public.feed_run_extents    271     658 852 upd    7 780 aa   6 482 av   0.2/s  12 aa/h
--   public.db_station_boards   197     443 671 upd    5 570 aa   5 874 av   0.2/s   6 aa/h
-- In the API's 300 s window of 11:52-11:57 UTC, 1 096 plans of 254 032 calls (8 342 ms planning), 73 named
-- statements planned again; 12 of them read these tables, 252 of the plans (plans of calls):
--   autobahn_roads, autobahn_sweeps   api_motorways 34/113, api_road_situations_stretch 33/92, api_road_situations
--                                     31/79, api_national_roads 4/4, api_state_motorways 4/69, api_road_shapes 1/1
--   feed_versions, feed_run_extents   api_charging_status_liveness 32/150
--   db_station_boards                 api_train_board_stored 32/668
--   motorway_summary                  api_motorway_summary 24/114, api_motorway_exit_summary 19/94,
--                                     api_motorway_exit_held_listing 19/91, api_motorway_exit_held_warnings 19/91
-- source_hosts, the ingest hosts' heartbeats (13 rows, one update a host a few seconds), is read by no API
-- statement; it is the most analysed table of the database (once a minute, the autovacuum naptime), each run a
-- worker of the autovacuum launcher spends for statistics that cannot move.
--
-- The statistics of a table of fixed keys do not move with its updates, so they are taken once in 20 000 changes:
-- at the rates above every 3.7 h (source_hosts) to 28 h (feed_run_extents, db_station_boards). Updated in place
-- (HOT), they are vacuumed after 5 000 dead rows (source_hosts every 56 min, the others every 2.3-7 h), page
-- pruning keeping the chains short between; motorway_summary, its 121 rows deleted and inserted again, is vacuumed
-- after 2 000 dead or inserted rows (every 42 min), as 0333 does for road_event_twins.
-- delfi_siri_et_calls_latest (8 million rows, its own scale factors since 0344) is not one of these.
--
-- rollback:
--   alter table <each table below> reset (autovacuum_vacuum_scale_factor, autovacuum_vacuum_threshold,
--     autovacuum_analyze_scale_factor, autovacuum_analyze_threshold);
--   alter table public.motorway_summary reset (autovacuum_vacuum_insert_scale_factor, autovacuum_vacuum_insert_threshold);
--   delete from schema_migrations where version = 382;

set local lock_timeout = '5s';

alter table public.source_hosts set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 20000
);

alter table public.autobahn_roads set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 20000
);

alter table public.autobahn_sweeps set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 20000
);

alter table public.feed_versions set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 20000
);

alter table public.feed_run_extents set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 20000
);

alter table public.db_station_boards set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 20000
);

alter table public.motorway_summary set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 2000,
  autovacuum_vacuum_insert_scale_factor = 0,
  autovacuum_vacuum_insert_threshold = 2000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 20000
);
