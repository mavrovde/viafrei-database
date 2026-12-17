-- no-transaction: builds stops_contract_name_order with create index
-- concurrently, which PostgreSQL refuses inside a transaction block.
-- Idempotent: the build is if not exists, and an INVALID index of its name (a
-- concurrent build that failed) is dropped first and built again.
--
-- stops_contract_name_order, a B-tree on stops (name, stop place id), the stop
-- place id being the contract's key gtfs_feed_key::text || ':' || id (the
-- expression of stops_contract_stop_point, 0313), partial on the live stops:
--   deleted_at is null
--
-- The read. The API's station list with no text, position or code (every
-- station, or a Land's railway stations) pages the stations in name order:
--   select ... from (<the station keys: stops join feeds, deleted_at is null,
--                     the station rows>) s
--    where s.source_ref = any(<families>) ...
--    order by s.name, s.stop_place_id
--    limit <page>
-- With no index in that order, every run reads all live stops and sorts them
-- for the page's top rows. With it, the page is the index's first entries in
-- order, the feeds' and the station filters tested on each as it is read.
-- viafrei-api orders that read by name and key from the release that names
-- this migration (it led with a distance that is null for every row with no
-- position, which no index can serve).
--
-- Measured on production, read only, 2026-12-17 (generic plan, page of 11):
-- the read takes 775-1049 ms, a Seq Scan on stops (546 403 rows kept, 49 352
-- removed, 25 096 shared buffers) and a top-N heapsort; pg_stat_statements
-- since 2026-11-14: 56 calls, mean 1 010 ms, max 5 090 ms. stops is 195 MB,
-- 595 755 rows; the two-column stops_contract_stop_point is 44 MB.
--
-- Writes. name and id are already indexed (stops_name_trgm and
-- stops_contract_search_fold over name; stops_pkey, stops_id_prefix and
-- stops_contract_stop_point over id), so an update this index sees was
-- already not heap-only. stops is written by the static timetable load.
--
-- rollback:
--   drop index concurrently if exists public.stops_contract_name_order;
--   delete from schema_migrations where version = 379;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.stops_contract_name_order')
   and not x.indisvalid
\gexec
create index concurrently if not exists stops_contract_name_order
  on public.stops (name, (gtfs_feed_key::text || ':' || id))
  where deleted_at is null;
reset lock_timeout;
comment on index public.stops_contract_name_order is 'The live stops in name and stop place id order (0379). The API''s station list with no text, position or code reads its page from it in order.';
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.stops_contract_name_order') and x.indisvalid) then
    raise exception 'public.stops_contract_name_order missing or INVALID after its build';
  end if;
end
$$;
