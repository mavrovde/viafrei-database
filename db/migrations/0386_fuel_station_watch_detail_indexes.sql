-- no-transaction: builds two indexes with create index concurrently, which
-- PostgreSQL refuses inside a transaction block. Idempotent: each build is if
-- not exists, and an INVALID index of its name (a concurrent build that failed)
-- is dropped first and built again.
--
-- fuel_station_watch_detail_attempted, btree (detail_attempted_at), and
-- fuel_station_watch_active_asked, btree (asked_at) where active, on
-- public.fuel_station_watch (viafrei-database #144, AC2: no statement reads a
-- table over 10 000 rows sequentially).
--
-- The read. The fuel detail scheduler picks the stations asked about lately
-- whose details are stale:
--   select w.station_id, ..., (select max(detail_attempted_at) from fuel_station_watch) as last_attempt_at
--     from fuel_station_watch w join fuel_stations s on s.id = w.station_id
--    where w.active and w.asked_at > now() - make_interval(secs => $3) and ...
--    order by w.asked_at desc, s.detail_refreshed_at nulls first, w.station_id limit $2
-- Production, read only, 2026-12-18 about 10:30 UTC: 10 851 watched stations,
-- every one active, 115 asked about in the last day; both the max() and the
-- filter read the whole table, two sequential scans a call (349 buffers each),
-- 11.3 ms a call. The max() reads the newest entry of the first index; the
-- filter reads the range of the day's asks from the second.
--
-- Writes. The scheduler's update sets detail_attempted_at and the live
-- ingestor's upsert sets asked_at: those updates are no longer heap-only. The
-- table is 2.8 MB; its updates run a few times a minute.
--
-- rollback:
--   drop index concurrently if exists public.fuel_station_watch_detail_attempted;
--   drop index concurrently if exists public.fuel_station_watch_active_asked;
--   delete from schema_migrations where version = 386;

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid in (to_regclass('public.fuel_station_watch_detail_attempted'), to_regclass('public.fuel_station_watch_active_asked'))
   and not x.indisvalid
\gexec
create index concurrently if not exists fuel_station_watch_detail_attempted
  on public.fuel_station_watch (detail_attempted_at);
create index concurrently if not exists fuel_station_watch_active_asked
  on public.fuel_station_watch (asked_at)
  where active;
reset lock_timeout;
comment on index public.fuel_station_watch_detail_attempted is 'The newest detail attempt of the watched fuel stations (0386): the fuel detail scheduler reads its max() from it.';
comment on index public.fuel_station_watch_active_asked is 'The active watched fuel stations by their last ask (0386): the fuel detail scheduler reads the recently asked from it.';

do $$
declare
  n text;
begin
  foreach n in array array['fuel_station_watch_detail_attempted', 'fuel_station_watch_active_asked'] loop
    if not exists (select from pg_index x where x.indexrelid = to_regclass('public.' || n) and x.indisvalid) then
      raise exception 'public.% missing or INVALID after its build', n;
    end if;
  end loop;
end
$$;
