-- viafrei-api answers city traffic, traffic counts and coach departures from the
-- tables themselves, so its role api_reader may select them:
--
-- 1. public.city_traffic_segments, city_traffic_state and city_traffic_pulls: the
--    street segments, their newest state and the newest pull of each feed. A feed held
--    back keeps its rows here (0423): the reader has to judge the age of
--    city_traffic_pulls.measured_at.
-- 2. public.traffic_count_ticks: the counts by interval. It is partitioned by day, and
--    the right on the parent is the right to read every partition through it, those
--    made later too. The partitions themselves stay closed to the role.
-- 3. domains.transit_stops_odbl, transit_stop_times_odbl, transit_trips_odbl,
--    transit_service_dates_odbl, transit_routes_odbl, transit_agencies_odbl and
--    transit_trip_updates_odbl: the coach timetable and its live updates, an ODbL
--    database. A reader has to state that licence with the rows. It also has to name
--    the sources it answers or ask their facts: nothing here closes the rows of a
--    source its facts hold back, as 0422's and 0423's triggers do for their tables.
--
-- No policy is added. The seven tables of 3 are row-level secured, and the policy
-- <table>_read each has shows every row to every role that may select it. The four of
-- 1 and 2 have no row-level security.
--
-- Grants only: no row, view, policy or index changes. A GRANT takes no lock that
-- blocks a reader or a writer. Run again, it changes nothing.
--
-- rollback:
--   revoke select on public.city_traffic_segments, public.city_traffic_state, public.city_traffic_pulls, public.traffic_count_ticks from api_reader;
--   revoke select on domains.transit_stops_odbl, domains.transit_stop_times_odbl, domains.transit_trips_odbl, domains.transit_service_dates_odbl, domains.transit_routes_odbl, domains.transit_agencies_odbl, domains.transit_trip_updates_odbl from api_reader;
--   delete from schema_migrations where version = 424;

set local lock_timeout = '5s';

grant select on public.city_traffic_segments, public.city_traffic_state, public.city_traffic_pulls to api_reader;
grant select on public.traffic_count_ticks to api_reader;
grant select on domains.transit_stops_odbl, domains.transit_stop_times_odbl, domains.transit_trips_odbl, domains.transit_service_dates_odbl, domains.transit_routes_odbl, domains.transit_agencies_odbl, domains.transit_trip_updates_odbl to api_reader;
