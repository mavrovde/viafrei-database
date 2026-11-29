-- gtfs_derived_refresh logs the temp files of each refresh step and analyzes
-- the view it refreshed; gazetteer_places is analyzed after 2 % of its rows
-- changed instead of 10 %.
--
-- Production, read 2026-11-28 and 2026-11-29 (pg_stat_statements since
-- 2026-11-14): "select gtfs_derived_refresh($1)" is the largest temp writer of
-- the database, 22.9 M temp blocks (~175 GB) over 66 calls, 125 s mean. The
-- statement has one row for the three views because the view is a parameter,
-- so no counter says which view or which step spills. The plan of
-- transit_stop_modes' query under its build session (work_mem 16MB, serial)
-- names the likely steps: a hash join of stop_times (32 M rows) with trips
-- (1.7 M rows, a hash far above 16 MB, so both sides go to batches on disk)
-- and a HashAggregate of (gtfs_feed_key, stop_id, route_id) planned at 27.6 M
-- groups and 256-512 partitions. After it the concurrent refresh's diff of the
-- old and new copy (508 k rows, a FULL JOIN on the row image) sorts both sides.
-- Which of these writes the ~2.7 GB is to be read, not guessed:
--
-- 1 log_temp_files = 0 for the function's own run (a SET clause, restored when
--   it returns; the function is SECURITY DEFINER and its owner may set it).
--   Every temp file a refresh writes is logged with its size when it is
--   removed. Before and after the refresh the function logs one line,
--   "gtfs_derived_refresh: <view> start" and "... done in <ms> ms", so the
--   temp-file lines of the same backend between them are that view's. A
--   temp-file line with a "SQL statement" context naming the diff
--   ("CREATE TEMP TABLE ... FULL JOIN") is the concurrent diff; one without is
--   the view's own query. That is the step-level figure the rewrite needs, on
--   the next GTFS load, with no extra read of production.
-- 2 ANALYZE of the refreshed view, inside the same call. A concurrent refresh
--   changes the view row by row, so its statistics wait for autoanalyze:
--   gtfs_route_kreise held 2 633 changed rows of 27 793 since 2026-11-25, under
--   autoanalyze's threshold of 50 + 10 %. The analyze takes SHARE UPDATE
--   EXCLUSIVE, which no reader conflicts with, and the refresh's EXCLUSIVE
--   lock is already held to the end of the call.
-- 3 gazetteer_places: autovacuum_analyze_scale_factor 0.02. The gazetteer load
--   closes and inserts places in batches (27 040 rows changed of 390 076 since
--   its last autoanalyze of 2026-11-24, under the default threshold of 39 k);
--   at 2 % the next autoanalyze comes after about 7 800 changed rows. Only the
--   analyze trigger moves: the table's vacuum parameters stay the server's.
--
-- The return line keeps its text and adds the analyze, so the caller's log
-- line ("step") reads as before with "; analyzed" at its end. Settings, grants,
-- owner and the one-view-per-call contract are 0322's, unchanged.
--
-- rollback:
--   create or replace function public.gtfs_derived_refresh(p_view text) returns text
--     language plpgsql security definer
--     set search_path to 'public', 'pg_temp' set max_parallel_workers_per_gather to '0'
--     set hash_mem_multiplier to '1' set jit to 'off' set temp_file_limit to '6GB' set work_mem to '16MB'
--     as <0322's body>;
--   alter function public.gtfs_derived_refresh(text) reset log_temp_files;
--   alter table public.gazetteer_places reset (autovacuum_analyze_scale_factor);
--   delete from schema_migrations where version = 357;

set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.gtfs_derived_refresh(p_view text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    SET max_parallel_workers_per_gather TO '0'
    SET hash_mem_multiplier TO '1'
    SET jit TO 'off'
    SET temp_file_limit TO '6GB'
    SET work_mem TO '16MB'
    SET log_temp_files TO '0'
    AS $$
declare
  mem text;
  started timestamptz;
  line text;
begin
  mem := case p_view
           when 'gtfs_untimed_trips' then '82MB'
           when 'gtfs_route_kreise' then '27MB'
           when 'transit_stop_modes' then '16MB'
         end;
  if mem is null then
    raise exception 'gtfs_derived_refresh: % is not one of gtfs_untimed_trips, gtfs_route_kreise, transit_stop_modes', coalesce(p_view, 'NULL')
      using errcode = '22023';
  end if;
  perform set_config('work_mem', mem, true);
  started := clock_timestamp();
  raise log 'gtfs_derived_refresh: % start', p_view;
  execute format('refresh materialized view concurrently public.%I', p_view);
  line := format('refresh materialized view concurrently public.%s (work_mem %s, hash_mem_multiplier %s, max_parallel_workers_per_gather %s, jit %s, temp_file_limit %s)',
                 p_view, current_setting('work_mem'), current_setting('hash_mem_multiplier'),
                 current_setting('max_parallel_workers_per_gather'), current_setting('jit'), current_setting('temp_file_limit'));
  execute format('analyze public.%I', p_view);
  raise log 'gtfs_derived_refresh: % done in % ms', p_view, round(extract(epoch from clock_timestamp() - started) * 1000);
  return line || '; analyzed';
end $$;

COMMENT ON FUNCTION public.gtfs_derived_refresh(text) IS 'Refreshes ONE of gtfs_untimed_trips, gtfs_route_kreise, transit_stop_modes by a concurrent refresh under its build session (serial, hash_mem_multiplier 1, jit off, temp_file_limit 6GB, work_mem 82/27/16 MB), then analyzes it. Every temp file of the call is logged (log_temp_files 0) between a "<view> start" and a "<view> done" log line. One view per call, each in its own transaction, in that order, after a committed GTFS load; the caller bounds it with statement_timeout (600s). Migrations 0322, 0357.';

ALTER TABLE public.gazetteer_places SET (autovacuum_analyze_scale_factor = 0.02);
