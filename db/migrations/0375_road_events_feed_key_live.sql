-- no-transaction: builds road_events_feed_key_live with create index
-- concurrently, which PostgreSQL refuses inside a transaction block. Idempotent:
-- the build is if not exists, and an INVALID index of the name (a concurrent
-- build that failed) is dropped first and built again.
--
-- road_events_feed_key_live: a B-tree on road_events (feed_key), partial on
-- deleted_at is null, the predicate of road_events_live. It serves the BEMaS
-- scheduler's held publication time, which reads every live row of one feed,
-- open or closed:
--   select max(feed_ts) as t from road_events_live where feed_key = $1::text
-- road_events_open_feed (0317) also leads with feed_key, but it is partial on
-- closed_at is null as well, so it cannot answer a read that counts closed
-- rows; road_events_source_feed_live holds the same values under source_feed,
-- a column the read does not name. The plan was a sequential scan of the
-- whole table for one feed's rows.
--
-- Production, read only, 2026-12-13 (pg_stat_statements since 2026-11-14):
-- 2 620 calls, 212.6 ms mean, 23 698 buffers a call. EXPLAIN (ANALYZE,
-- BUFFERS) for the BEMaS feed: a sequential scan that removed 137 405 rows to
-- keep 896, 25 674 buffers, 320.5 ms. Those 896 rows lie on 666 heap pages,
-- so through this index the read touches about 670 buffers.
--
-- feed_ts is left out of the index on purpose. The loader rewrites feed_ts on
-- every sighting of a row (it is the publication instant of the pull, one
-- value per feed among the open rows), so an index holding feed_ts would make
-- every one of those updates a non-HOT one, with a new entry in each of the
-- table's indexes: 40.96 M updates since the reset, 26.13 M of them HOT
-- (63.8 %). feed_key and deleted_at do not change on a sighting, so the
-- updates stay heap-only. The rows are the same: the read's text is unchanged.
--
-- Size: the same entries as road_events_source_feed_live (138 296 live rows,
-- one value per feed), 3.3 MB on production. The build reads the 201 MB heap
-- once under SHARE UPDATE EXCLUSIVE, which blocks no writer.
--
-- rollback:
--   drop index concurrently if exists public.road_events_feed_key_live;
--   delete from schema_migrations where version = 375;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.road_events_feed_key_live') and not x.indisvalid
\gexec
create index concurrently if not exists road_events_feed_key_live
  on public.road_events (feed_key)
  where deleted_at is null;
reset lock_timeout;
comment on index public.road_events_feed_key_live is 'The live rows of one feed, open or closed: the BEMaS scheduler''s held publication time, max(feed_ts) of road_events_live for a feed_key (0375). feed_ts is not in it: the loader rewrites it on every sighting, and an index on it would end the heap-only updates.';
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.road_events_feed_key_live') and x.indisvalid) then
    raise exception 'public.road_events_feed_key_live missing or INVALID after its build';
  end if;
end
$$;
