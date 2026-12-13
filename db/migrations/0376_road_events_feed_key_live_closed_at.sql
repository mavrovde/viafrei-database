-- no-transaction: rebuilds road_events_feed_key_live with drop/create index
-- concurrently, which PostgreSQL refuses inside a transaction block. Idempotent:
-- an index of the name that is INVALID or not of the definition below is
-- dropped, then the build is if not exists; run again, it keeps the index.
--
-- road_events_feed_key_live (0375) was btree (feed_key) where deleted_at is
-- null. It is now btree (feed_key, closed_at) where deleted_at is null: the
-- same rows, closed_at added as the second key column.
--
-- Why. 0375's index holds the same key as road_events_open_feed (0317) with a
-- wider predicate, and that predicate shares no clause with road_events_open's
-- closed_at is null. A generic plan of the national road read (the open live
-- rows of a list of feeds, in force at a clock parameter) therefore ANDs it
-- with a BitmapOr of road_events_open on overall_start (overall_start is null,
-- overall_start <= the clock), whose selectivity a generic plan can only
-- guess. The custom plan reads road_events_open_feed alone. Over a planted
-- field (195 000 messages, 150 000 of them closed history) the generic plan
-- read 25 048 + 21 730 index entries to return 3 112 rows, 5.1 ms on that
-- node, where road_events_open_feed alone reads 3 112 entries in 2.8-3.0 ms.
-- With closed_at in the key, closed_at is null becomes an index condition of
-- this index. That clause is also road_events_open's predicate, so the
-- planner no longer ANDs the two, and road_events_open_feed, which is smaller,
-- wins. The generic plan then runs the custom plan's scans again.
--
-- What it still serves: the BEMaS scheduler's held publication time,
--   select max(feed_ts) as t from road_events_live where feed_key = $1::text
-- reads one feed's live rows, open or closed, through the leading feed_key.
--
-- HOT. A sighting rewrites feed_ts and last_seen_at, never closed_at, so it
-- stays a heap-only update. Closing a row sets closed_at, which several
-- partial indexes of the table (road_events_open_feed among them) already
-- name in their predicate, so that update was never heap-only.
--
-- The window. Between the drop and the end of the build the held publication
-- time reads by a sequential scan, as it did before 0375. The build reads the
-- heap twice under SHARE UPDATE EXCLUSIVE, which blocks no writer.
--
-- Drop, then build, by choice. Building a second index under another name and
-- renaming it into place would close that window, but it adds a half-applied
-- state of its own (the second index left behind, valid or not, beside the
-- old one or in its place) that every re-run must sort out. The window costs
-- a few sequential scans of one scheduler read that runs a few times an hour,
-- the plan it had before 0375; the build itself takes seconds.
--
-- rollback: back to 0375's definition
--   drop index concurrently if exists public.road_events_feed_key_live;
--   create index concurrently road_events_feed_key_live on public.road_events (feed_key) where deleted_at is null;
--   delete from schema_migrations where version = 376;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.road_events_feed_key_live')
   and (not x.indisvalid
        or pg_get_indexdef(x.indexrelid) <> 'CREATE INDEX road_events_feed_key_live ON public.road_events USING btree (feed_key, closed_at) WHERE (deleted_at IS NULL)')
\gexec
create index concurrently if not exists road_events_feed_key_live
  on public.road_events (feed_key, closed_at)
  where deleted_at is null;
reset lock_timeout;
comment on index public.road_events_feed_key_live is 'The live rows of one feed, open or closed: the BEMaS scheduler''s held publication time, max(feed_ts) of road_events_live for a feed_key (0375). closed_at is its second key column (0376), so a read of the open rows takes it as an index condition and a generic plan does not AND it with road_events_open. feed_ts is not in it: the loader rewrites it on every sighting, and an index on it would end the heap-only updates.';
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (
    select from pg_index x
     where x.indexrelid = to_regclass('public.road_events_feed_key_live') and x.indisvalid
       and pg_get_indexdef(x.indexrelid) = 'CREATE INDEX road_events_feed_key_live ON public.road_events USING btree (feed_key, closed_at) WHERE (deleted_at IS NULL)'
  ) then
    raise exception 'public.road_events_feed_key_live missing, INVALID or not of its definition after its build';
  end if;
end
$$;
