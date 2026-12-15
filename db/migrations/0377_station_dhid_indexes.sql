-- no-transaction: builds db_stations_dhid and station_equipment_dhid_open with
-- create index concurrently, which PostgreSQL refuses inside a transaction
-- block. Idempotent: each build is if not exists, and an INVALID index of
-- either name (a concurrent build that failed) is dropped first and built again.
--
-- Two expression B-trees on the DHID a stop reference names, the expression
-- the API's station facilities read derives it with:
--   substring(<ref>, '^(?:dhid:)?([a-z]{2}:[0-9]{5}:[0-9]+)')
-- - db_stations_dhid on db_stations, of ifopt;
-- - station_equipment_dhid_open on station_equipment, of stop_place_id,
--   partial on closed_at is null (the read takes the open units only).
--
-- The read. It looks up the station's register rows and its open equipment
-- units by the DHIDs of the station's stop family (k), today as
--   <ref> like any(array(select '%' || k.d || '%' from k))
--   and exists (select 1 from k where substring(case when strpos(<ref>, k.d) > 0
--                                    then <ref> end, '<the pattern>') = k.d)
-- which no index answers: both tables are read by a sequential scan on every
-- call. With these indexes the read keeps the same rows by
--   substring(<ref>, '<the pattern>') = any(array(select k.d from k))
-- an index condition of each. An expression index is used only by a query
-- that names the identical expression (the same function, column and pattern
-- literal), so the read's text has to change to that form; until it does,
-- the indexes are only kept up to date.
--
-- Same rows: the DHID test of the read today is that the ref's DHID equals
-- one of k, and a ref whose DHID is d contains d, so the like and strpos
-- guards add nothing to it; a ref with no DHID (null) is left out by both.
--
-- Measured on production, read only, 2026-12-15, for one station of two
-- DHIDs: the sequential scans of today's text took 3.9 ms (station_equipment,
-- 420 buffers) and 4.8 ms (db_stations, 970 buffers). The equality form
-- without an index is slower still, 28 ms and 53 ms (the pattern is matched
-- on every row), so the read's new text must not run before this file has
-- applied. The equality is selective: every DHID of db_stations names one
-- row, and an open equipment DHID names 2.6 units on average, 29 at most, so
-- through the index each lookup reads a few buffers, as the ifopt B-tree
-- (db_stations_contract_ifopt) does for an equality on ifopt: 9 buffers,
-- under 0.1 ms.
--
-- Writes. ifopt and stop_place_id are each already a key of an index
-- (db_stations_contract_ifopt, station_equipment_stop_place_open), and
-- closed_at already in station_equipment's partial predicates, so an update
-- that was heap-only stays heap-only. The loaders write both tables in
-- batches a few times a day; each non-HOT write adds one entry here. Both
-- indexes are about the size of those existing ones (under 1 MB).
--
-- No partial on db_stations: an index of ifopt is not null would need the
-- planner to prove that from = any(<array of an InitPlan>), which it does not.
--
-- rollback:
--   drop index concurrently if exists public.db_stations_dhid;
--   drop index concurrently if exists public.station_equipment_dhid_open;
--   delete from schema_migrations where version = 377;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid in (to_regclass('public.db_stations_dhid'), to_regclass('public.station_equipment_dhid_open'))
   and not x.indisvalid
\gexec
create index concurrently if not exists db_stations_dhid
  on public.db_stations (substring(ifopt, '^(?:dhid:)?([a-z]{2}:[0-9]{5}:[0-9]+)'));
create index concurrently if not exists station_equipment_dhid_open
  on public.station_equipment (substring(stop_place_id, '^(?:dhid:)?([a-z]{2}:[0-9]{5}:[0-9]+)'))
  where closed_at is null;
reset lock_timeout;
comment on index public.db_stations_dhid is 'The register station of a DHID: substring(ifopt, ''^(?:dhid:)?([a-z]{2}:[0-9]{5}:[0-9]+)''), the expression the station facilities read derives a ref''s DHID with (0377). A query uses it only with that exact expression.';
comment on index public.station_equipment_dhid_open is 'The open equipment units of a DHID: substring(stop_place_id, ''^(?:dhid:)?([a-z]{2}:[0-9]{5}:[0-9]+)'') where closed_at is null, the expression the station facilities read derives a ref''s DHID with (0377). A query uses it only with that exact expression.';
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.db_stations_dhid') and x.indisvalid) then
    raise exception 'public.db_stations_dhid missing or INVALID after its build';
  end if;
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.station_equipment_dhid_open') and x.indisvalid) then
    raise exception 'public.station_equipment_dhid_open missing or INVALID after its build';
  end if;
end
$$;
