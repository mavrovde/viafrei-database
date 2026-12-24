-- no-transaction: builds road_context_features_feed_kind_open with create index
-- concurrently and drops road_context_features_feed_open with drop index
-- concurrently, which PostgreSQL refuses inside a transaction block. Idempotent:
-- the build is if not exists, an index of the new name that is INVALID or not of
-- the definition below is dropped first and built again, the drop is if exists.
--
-- road_context_features_feed_open, a B-tree on (source_feed) of the open rows,
-- becomes road_context_features_feed_kind_open: the same rows, kind added as the
-- second key column. One index before, one after.
--
-- Why (viafrei-api #566). The API's register asks which kinds of places each
-- source has open rows of:
--   select distinct source_feed, kind from road_context_features
--    where closed_at is null and kind in ('border_crossing', 'motorway_detour')
-- kind is in no index, so the read scans the whole table, 27 870 rows with their
-- geometries, for a handful of pairs. With kind in the key it reads the index
-- alone.
--
-- Who read the old one: the loaders, by one source's open rows
--   ... where source_feed = $1 and closed_at is null
-- and ingestor.close_refused, by the sources of the open rows. Both ask for
-- source_feed first or alone, so both enter the new index the same way. An entry
-- is longer by the kind; the pairs repeat, so PostgreSQL stores each of them once
-- for many rows and the index stays a fraction of the table.
--
-- Writes. closed_at was in the old predicate already, and the kind of a row does
-- not change from one pull to the next, so an update that was heap-only stays so;
-- every other write keeps one entry, as before.
--
-- Built first, dropped after: at no moment is a loader's read without an index.
-- The check between the two ends the file with the old index still in place when
-- the new one is not whole. Build and drop take SHARE UPDATE EXCLUSIVE on the
-- table: no reader and no writer of it is blocked. The drop then takes ACCESS
-- EXCLUSIVE on the old index alone, once nobody uses it.
--
-- Broken off on the way (a killed session, a lock timeout): the migrator goes by its
-- ledger, which has no row for the file yet, and does not look at indexes, so its next
-- run applies the file from the top and repairs it: an INVALID new index is dropped and
-- built again, an old one left half dropped is dropped.
-- A deployment that compares the schema with the image's BEFORE it runs the migrator
-- sees the extra index first and may stop there. It has to allow this one difference
-- for that run, or somebody drops the leftover by hand:
--   drop index concurrently if exists public.road_context_features_feed_kind_open;
--
-- rollback:
--   create index concurrently if not exists road_context_features_feed_open on public.road_context_features using btree (source_feed) where closed_at is null;
--   drop index concurrently if exists public.road_context_features_feed_kind_open;
--   delete from schema_migrations where version = 444;

set max_parallel_maintenance_workers = 0;

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.road_context_features_feed_kind_open')
   and (not x.indisvalid
        or pg_get_indexdef(x.indexrelid) <> 'CREATE INDEX road_context_features_feed_kind_open ON public.road_context_features USING btree (source_feed, kind) WHERE (closed_at IS NULL)')
\gexec
create index concurrently if not exists road_context_features_feed_kind_open
  on public.road_context_features (source_feed, kind)
  where closed_at is null;
comment on index public.road_context_features_feed_kind_open is 'The open rows by source and kind (0444): a loader''s read of one source''s open rows, and viafrei-api''s register, which kinds each source has open rows of.';

do $$
begin
  if not exists (
    select from pg_index x
     where x.indexrelid = to_regclass('public.road_context_features_feed_kind_open') and x.indisvalid
       and pg_get_indexdef(x.indexrelid) = 'CREATE INDEX road_context_features_feed_kind_open ON public.road_context_features USING btree (source_feed, kind) WHERE (closed_at IS NULL)'
  ) then
    raise exception 'public.road_context_features_feed_kind_open missing, INVALID or not of its definition after its build';
  end if;
end
$$;

drop index concurrently if exists public.road_context_features_feed_open;
reset lock_timeout;
reset max_parallel_maintenance_workers;
