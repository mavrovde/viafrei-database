-- no-transaction: builds stops_contract_area_key with create index
-- concurrently, which PostgreSQL refuses inside a transaction block.
-- Idempotent: the build is if not exists, and an INVALID index of its name (a
-- concurrent build that failed) is dropped first and built again.
--
-- stops_contract_area_key, a B-tree on stops (split_part(id, ':', 2)
-- text_pattern_ops), the district key of a stop id (de:09162:... has 09162),
-- partial on the live stops:
--   deleted_at is null
--
-- The read. The API's station list of a region (an official region key, two
-- digits a Land, five a Kreis) with no position or code tests each station's
-- district key against the key as a prefix:
--   ... and s.area_key ~>=~ <key> and s.area_key ~<~ (<key> || chr(1114111))
--       and s.area_key like <key> || '%' and s.region_code is not null
-- where s.area_key is split_part(s.id, ':', 2). A LIKE with a parameter is no
-- index range, so viafrei-api sends the prefix as the pattern operators' range
-- too, from the release that names this migration; the LIKE stays and still
-- decides. With this index the range reads the region's stops alone.
--
-- Measured on production, read only, 2026-12-17 (generic plan, page of 11):
-- the read takes 426-512 ms, a Seq Scan on stops (3 368 rows of 09162 kept,
-- 592 387 removed, 31 694 shared buffers); pg_stat_statements since
-- 2026-11-14: 30 calls, mean 821 ms, max 2 411 ms. 367 of the 595 755 stops
-- have a district key that is not all digits.
--
-- Writes. id is already indexed (stops_pkey, stops_id_prefix,
-- stops_contract_stop_point), so an update this index sees was already not
-- heap-only. stops is written by the static timetable load.
--
-- rollback:
--   drop index concurrently if exists public.stops_contract_area_key;
--   delete from schema_migrations where version = 380;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.stops_contract_area_key')
   and not x.indisvalid
\gexec
create index concurrently if not exists stops_contract_area_key
  on public.stops ((split_part(id, ':', 2)) text_pattern_ops)
  where deleted_at is null;
reset lock_timeout;
comment on index public.stops_contract_area_key is 'The live stops by the district key of their id, split_part(id, '':'', 2), for prefix ranges (0380). The API''s station list of a region reads the region''s stops from it.';
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.stops_contract_area_key') and x.indisvalid) then
    raise exception 'public.stops_contract_area_key missing or INVALID after its build';
  end if;
end
$$;
