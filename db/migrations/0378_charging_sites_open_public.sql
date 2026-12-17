-- no-transaction: builds charging_sites_open_public with create index
-- concurrently, which PostgreSQL refuses inside a transaction block.
-- Idempotent: the build is if not exists, and an INVALID index of its name (a
-- concurrent build that failed) is dropped first and built again.
--
-- charging_sites_open_public, a B-tree on charging_sites (source_feed, site_id),
-- partial on the sites a public answer counts: not retracted, not closed, of no
-- confidentiality restriction, not private by name, and placed:
--   deleted_at is null and closed_at is null
--   and coalesce(confidentiality, 'noRestriction') = 'noRestriction'
--   and not coalesce(access_private, false)
--   and geom is not null
--
-- The read. The API's national energy read counts, per charging feed, the
-- feed's public sites and the public points at them:
--   select count(*) from charging_sites c
--    where c.source_feed = <feed> and c.deleted_at is null and c.geom is not null
--      and c.closed_at is null and coalesce(c.confidentiality, 'noRestriction') = 'noRestriction'
--      and not coalesce(c.access_private, false)
-- and the same sites again as the semi-join of the point count. Today both
-- read every site of the feed through charging_sites_pkey and test the five
-- conditions on the heap row, so each run reads the whole table twice. Its
-- conditions imply this index's predicate, and each of them is implied by it,
-- so the planner tests none on the heap and answers both from the index alone, in
-- site_id order within the feed (the merge join of the point count keeps its
-- order). No change of the read's text is needed. geom is in the predicate
-- though the column is not null: PostgreSQL 16 keeps the read's
-- geom is not null as a filter, which reads the heap, unless the index's
-- predicate implies it.
--
-- Measured on production, read only, 2026-12-17: the read runs once a minute
-- off the request path (the API's kept read) in 0.5 to 1.1 s, of which the
-- two charging counts are about 0.85 s: 32 feeds, 153 295 and 154 530 shared
-- buffers through charging_sites_pkey (Rows Removed by Filter 175 and 19 per
-- loop). 163 204 of the 168 641 sites satisfy the predicate; the heap is
-- 106 MB and every page is all-visible (relallvisible = relpages), so an
-- index-only scan reads this index's pages alone, about the size of
-- charging_sites_pkey (17 MB) for the whole table, once per count.
--
-- Writes. 3.93 of the 3.97 million updates of charging_sites are heap-only.
-- deleted_at, closed_at and confidentiality are already in other indexes
-- (charging_sites_deleted, charging_sites_withheld_site) and source_feed,
-- site_id in the primary key, geom in charging_sites_geom_gist; access_private is generated from the name and
-- changes only when a name gains or loses a private word. An update that
-- changes none of them, as the loaders' last_seen_at writes do,
-- stays heap-only.
--
-- rollback:
--   drop index concurrently if exists public.charging_sites_open_public;
--   delete from schema_migrations where version = 378;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.charging_sites_open_public')
   and not x.indisvalid
\gexec
create index concurrently if not exists charging_sites_open_public
  on public.charging_sites (source_feed, site_id)
  where deleted_at is null and closed_at is null
    and coalesce(confidentiality, 'noRestriction') = 'noRestriction'
    and not coalesce(access_private, false)
    and geom is not null;
reset lock_timeout;
comment on index public.charging_sites_open_public is 'The public sites of a charging feed, in site_id order: not retracted, not closed, of no confidentiality restriction, not private by name (0378). The national energy read counts a feed''s sites and the points at them from it alone.';
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.charging_sites_open_public') and x.indisvalid) then
    raise exception 'public.charging_sites_open_public missing or INVALID after its build';
  end if;
end
$$;
