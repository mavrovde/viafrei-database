-- no-transaction: builds opendata_roadworks_beside_traffic_anchor with create
-- index concurrently, which PostgreSQL refuses inside a transaction block.
-- Idempotent: the build is if not exists, and an INVALID index of the name (a
-- concurrent build that failed) is dropped first and built again.
--
-- opendata_roadworks_beside_traffic_anchor: a GiST on (anchor) of the open,
-- answerable rows that do not affect traffic: temporary no-stopping zones, the
-- cities' permits and works beside the carriageway. It is the twin of
-- opendata_roadworks_answerable_anchor, which holds the rows that do affect
-- traffic. viafrei-api's read of what lies near a point starts with a box:
--   where closed_at is null and answerable and not affects_traffic
--     and anchor && st_expand(<point>, <degrees>)
--     and st_dwithin(anchor::geography, <point>::geography, <metres>)
-- anchor is a geometry, so the box is what enters the index; st_dwithin over
-- anchor::geography alone does not. Without the index the read filters every
-- open row: production, read only, 2026-12-22, 13 298 rows and 8 916 buffers
-- for one point.
--
-- Size: about 1 MB for 6 474 rows, as its twin. The build reads the 63 MB table
-- under SHARE UPDATE EXCLUSIVE, which blocks no reader and no writer.
--
-- Writes: a restatement of a row changes none of the index's columns, so an
-- update that was heap-only stays so; an insert or any other update of a row
-- that does not affect traffic takes one entry more.
--
-- rollback:
--   drop index concurrently if exists public.opendata_roadworks_beside_traffic_anchor;
--   delete from schema_migrations where version = 419;

set max_parallel_maintenance_workers = 0;

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.opendata_roadworks_beside_traffic_anchor') and not x.indisvalid
\gexec
create index concurrently if not exists opendata_roadworks_beside_traffic_anchor
  on public.opendata_roadworks using gist (anchor)
  where closed_at is null and answerable and not affects_traffic;
reset lock_timeout;
comment on index public.opendata_roadworks_beside_traffic_anchor is 'viafrei-api''s no-stopping zones, permits and works beside the road near a point (0419): the open, answerable rows that do not affect traffic.';
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.opendata_roadworks_beside_traffic_anchor') and x.indisvalid) then
    raise exception 'public.opendata_roadworks_beside_traffic_anchor missing or INVALID after its build';
  end if;
end
$$;
