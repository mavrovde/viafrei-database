-- no-transaction: builds station_equipment_state_feed_seen with create index
-- concurrently, which PostgreSQL refuses inside a transaction block. Idempotent:
-- the build is if not exists, and an INVALID index of the name (a concurrent
-- build that failed) is dropped first and built again. A database that already
-- holds the index keeps it as it is.
--
-- station_equipment_state_feed_seen: a B-tree on (source_feed, last_seen_at desc)
-- for the feed clock of the station equipment reads (main app #1376): the digest's
-- station card and the station-lift analysis ask, per matched feed,
--   (select max(x.last_seen_at) from station_equipment_state x where x.source_feed = $feed)
-- With only the primary key (equipment_id), each feed's clock is a scan of the
-- whole table. Production, read only, 2026-11-29: 3 489 rows (3 160 of
-- openstation_siri_fm, 264 and 65 of the two KVB feeds) in a 19 MB heap; the three
-- clocks read 7 242 buffers in 3.8 ms, a sequential scan per feed. Over the index
-- each clock is the first entry of its feed, a top-1 index read. The answers are the
-- same: max() over the feed's rows is the first row of the feed in the index's order
-- (last_seen_at is NOT NULL).
--
-- rollback:
--   drop index concurrently if exists public.station_equipment_state_feed_seen;
--   delete from schema_migrations where version = 361;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.station_equipment_state_feed_seen') and not x.indisvalid
\gexec
create index concurrently if not exists station_equipment_state_feed_seen
  on public.station_equipment_state (source_feed, last_seen_at desc);
reset lock_timeout;
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.station_equipment_state_feed_seen') and x.indisvalid) then
    raise exception 'public.station_equipment_state_feed_seen missing or INVALID after its build';
  end if;
end
$$;
