-- no-transaction: builds charging_points_provider_point_id with create index
-- concurrently, which PostgreSQL refuses inside a transaction block. Idempotent:
-- the build is if not exists, and an INVALID index of the name (a concurrent
-- build that failed) is dropped first and built again.
--
-- charging_points_provider_point_id: a B-tree on (provider_point_id) of the
-- points not deleted, for viafrei-api's charging status twins: the other feeds
-- that publish a point under the same provider id (a UUID). Today that lateral
-- joins each status pair's master feed and probes
-- charging_points_provider_point (source_feed, provider_point_id) once per
-- pair; the API's next statement probes by the id alone, once per point, and
-- keeps the rows of the pairs' master feeds:
--   select h.source_feed
--     from charging_points h
--    where h.provider_point_id = p.provider_point_id
--      and h.source_feed <> p.source_feed
--      and h.deleted_at is null and h.closed_at is null
--      and coalesce(h.confidentiality, 'noRestriction') = 'noRestriction'
-- (source_feed, provider_point_id) cannot be entered by its second column, so
-- that probe has no index today. The estimate from production's statistics of
-- 2026-12-22 is about 2 490 buffers for the twin lookup of a page now and about
-- 800 with the new statement and this index; the API measures it after both.
--
-- Size: charging_points_provider_point is about 12 MB after its rebuild (0391)
-- for the same rows with a feed name more; this one about 12 to 15 MB. The
-- build reads the table once (467 k rows, 2026-12-20) under SHARE UPDATE
-- EXCLUSIVE, which blocks no reader and no writer.
--
-- Writes: provider_point_id and deleted_at almost never change value, so an
-- update stays heap-only as before (0389); an insert or a non-HOT update takes
-- one entry more. Rows read and written are the same.
--
-- rollback:
--   drop index concurrently if exists public.charging_points_provider_point_id;
--   delete from schema_migrations where version = 414;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.charging_points_provider_point_id') and not x.indisvalid
\gexec
create index concurrently if not exists charging_points_provider_point_id
  on public.charging_points (provider_point_id)
  where provider_point_id is not null and deleted_at is null;
reset lock_timeout;
comment on index public.charging_points_provider_point_id is 'viafrei-api''s charging status twins (0414): a point''s other feeds by its provider id alone, the deleted points left out.';
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.charging_points_provider_point_id') and x.indisvalid) then
    raise exception 'public.charging_points_provider_point_id missing or INVALID after its build';
  end if;
end
$$;
