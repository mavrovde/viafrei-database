-- no-transaction: builds station_accessibility_source_feed with create index
-- concurrently, which PostgreSQL refuses inside a transaction block. Idempotent:
-- the build is if not exists, and an index of the name that is INVALID or not of
-- the definition below is dropped first and built again.
--
-- station_accessibility_source_feed: a B-tree on (source_feed) of every row.
--
-- Why (viafrei-api #566). The API's register asks which sources have rows here:
--   ... where s.source_ref in (select r.source_feed from station_accessibility r)
-- source_feed is in no index, so the read takes the whole table, some 28 600 wide
-- rows, for one name. From this index it reads the names alone: PostgreSQL stores a
-- repeated name once for many rows, so the index is a small part of the table.
-- The read has no condition on closed_at, so an index of the open rows alone could
-- not serve it; and it asks for no other column, so there is none to cover.
--
-- Writes. source_feed does not change from one pull to the next, so an update that
-- was heap-only stays so; every other write adds one short entry here.
--
-- The build takes SHARE UPDATE EXCLUSIVE on the table: no reader and no writer of it
-- is blocked.
--
-- Broken off on the way (a killed session, a lock timeout): the migrator's next run
-- applies the file from the top and repairs it. A deployment that compares the schema
-- with the image's BEFORE it runs the migrator sees the extra index first and may stop
-- there; it has to allow this one difference for that run, or somebody drops the
-- leftover by hand:
--   drop index concurrently if exists public.station_accessibility_source_feed;
--
-- rollback:
--   drop index concurrently if exists public.station_accessibility_source_feed;
--   delete from schema_migrations where version = 448;

set max_parallel_maintenance_workers = 0;

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.station_accessibility_source_feed')
   and (not x.indisvalid
        or pg_get_indexdef(x.indexrelid) <> 'CREATE INDEX station_accessibility_source_feed ON public.station_accessibility USING btree (source_feed)')
\gexec
create index concurrently if not exists station_accessibility_source_feed
  on public.station_accessibility (source_feed);
comment on index public.station_accessibility_source_feed is 'The rows by source (0448): viafrei-api''s register, which sources have rows here.';

do $$
begin
  if not exists (
    select from pg_index x
     where x.indexrelid = to_regclass('public.station_accessibility_source_feed') and x.indisvalid
       and pg_get_indexdef(x.indexrelid) = 'CREATE INDEX station_accessibility_source_feed ON public.station_accessibility USING btree (source_feed)'
  ) then
    raise exception 'public.station_accessibility_source_feed missing, INVALID or not of its definition after its build';
  end if;
end
$$;
reset lock_timeout;
reset max_parallel_maintenance_workers;
