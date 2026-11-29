-- no-transaction: fills stops.search_fold in chunks, one transaction a chunk
-- (CALL outside a transaction block), then builds stops_search_fold_trgm with
-- create index concurrently, which PostgreSQL refuses inside a transaction
-- block. Idempotent: every step is if not exists or create or replace, the
-- fill writes only rows whose stored fold differs from the computed one, and
-- an INVALID index of the name (a concurrent build that failed) is dropped and
-- built again.
--
-- search_fold: a stop's name in its search form, stored (viafrei-api #210,
-- #211, #213). The API's station search reads contract_search_fold(name) of
-- every stop it matches and returns it; stored, it is a column, and its own
-- trigram index serves the substring match on it.
--
-- WHY NOT A STORED GENERATED COLUMN (the shape the API lane asked for).
-- `add column ... generated always as (...) stored` rewrites the whole table and
-- rebuilds every index of it under ACCESS EXCLUSIVE: no departure board, stop
-- search or GTFS roll reads or writes stops until it ends. Production, read
-- only, 2026-11-29: public.stops is 586 230 rows, 107 MB of heap, 382 MB with
-- its 11 indexes; contract_search_fold(name) alone over every row took 10.3 s
-- (EXPLAIN ANALYZE of a count of it, all buffers in cache), before any write
-- or index rebuild. Too long a lock for the table every station read joins.
-- So: a plain nullable column (a catalogue-only change), a trigger that keeps it
-- at write time, and a chunked fill that locks only its chunk's rows.
--
-- ONE EXPRESSION. search_fold is contract_search_fold(name) (0312), the
-- expression contract.stop_place states and stops_contract_search_fold (0313)
-- indexes, so a stored value is what the relation computes today (name is
-- NOT NULL, so is the fold once stored).
--
-- WRITE TIME. stops_search_fold, BEFORE INSERT OR UPDATE OF name, search_fold,
-- sets search_fold from the row's name, so the GTFS loader (which names its
-- columns) needs no release, and a write of search_fold alone is put back to
-- the name's fold. About 17 microseconds a row (the 10.3 s above over 586 230):
-- about 10 s more on a full reload of every stop.
--
-- THE ROWS BEFORE 0359. This file fills them: CALL public.stops_search_fold_fill(5000),
-- chunks of 5 000 rows in primary-key order, each its own transaction under
-- lock_timeout 5s (a chunk takes the row locks of its rows only; a loader
-- writing the same rows in another order can deadlock with it, 40P01: the run
-- fails and the service's boot loop runs the file again, from the top, and the
-- fill skips the rows already filled). About 118 chunks on production, about
-- 10 s of folding plus the writes: tens of seconds, no reader blocked.
-- The index is built after the fill, so the fill's updates do not feed it.
--
-- GRANTS. stops carries table-level grants only (production, 2026-11-29:
-- api_reader SELECT; viafrei the owner's), which cover a new column; no
-- column-level grant exists to repeat. The test holds api_reader to reading it.
--
-- READERS. A reader switches to search_fold after this file has run (the fill is
-- in it, so a migrated database holds no unfilled row).
-- stops_contract_search_fold (the expression index, 0313, 37 MB) is then
-- redundant for the API; it is left in place until no read uses the
-- expression (drop it in its own release, after pg_stat_user_indexes shows
-- no scan).
--
-- rollback:
--   drop index concurrently if exists public.stops_search_fold_trgm;
--   drop trigger if exists stops_search_fold on public.stops;
--   drop procedure if exists public.stops_search_fold_fill(integer);
--   drop function if exists public.stops_fill_search_fold();
--   alter table public.stops drop column if exists search_fold;
--   delete from schema_migrations where version = 359;

begin;
set local lock_timeout = '5s';

alter table public.stops add column if not exists search_fold text;

create or replace function public.stops_fill_search_fold()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
begin
  new.search_fold := public.contract_search_fold(new.name);
  return new;
end
$function$;

drop trigger if exists stops_search_fold on public.stops;
create trigger stops_search_fold before insert or update of name, search_fold on public.stops
  for each row execute function public.stops_fill_search_fold();

-- Stores contract_search_fold(name) of every stop whose stored fold differs,
-- p_batch rows a chunk in primary-key order, one transaction a chunk. CALL it
-- outside a transaction block (it commits).
-- No SET clause: a procedure that carries one cannot commit (every name below is schema-qualified).
create or replace procedure public.stops_search_fold_fill(p_batch integer default 5000)
language plpgsql
as $procedure$
declare
  after_feed smallint := -32768;
  after_id text := '';
  last_feed smallint;
  last_id text;
begin
  if p_batch is null or p_batch < 1 then
    raise exception 'stops_search_fold_fill: p_batch must be at least 1, got %', p_batch;
  end if;
  loop
    perform set_config('lock_timeout', '5s', true);
    with b as (
      select s.gtfs_feed_key, s.id from public.stops s
       where (s.gtfs_feed_key, s.id) > (after_feed, after_id)
       order by s.gtfs_feed_key, s.id
       limit p_batch
    ), u as (
      update public.stops s
         set search_fold = public.contract_search_fold(s.name)
        from b
       where s.gtfs_feed_key = b.gtfs_feed_key and s.id = b.id
         and s.search_fold is distinct from public.contract_search_fold(s.name)
    )
    select b.gtfs_feed_key, b.id into last_feed, last_id from b order by b.gtfs_feed_key desc, b.id desc limit 1;
    exit when last_feed is null;
    after_feed := last_feed;
    after_id := last_id;
    commit;
  end loop;
end
$procedure$;

revoke all on procedure public.stops_search_fold_fill(integer) from public;

comment on column public.stops.search_fold is 'contract_search_fold(name), the stop''s name in its search form (0359): stored by the stops_search_fold trigger at write time and by stops_search_fold_fill; NULL only on a row the fill has not reached. Trigram-indexed by stops_search_fold_trgm for the API''s station search.';
comment on procedure public.stops_search_fold_fill(integer) is 'Stores contract_search_fold(name) into stops.search_fold where it differs, p_batch rows a chunk in primary-key order, one transaction a chunk (0359); CALL it outside a transaction block.';

commit;

-- The rows written before 0359 (and none twice: a filled row is not written).
call public.stops_search_fold_fill(5000);

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';
-- 30 s, as 0346, 0361 and 0362: a concurrent build waits out every transaction older than it, twice.
set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.stops_search_fold_trgm') and not x.indisvalid
\gexec
create index concurrently if not exists stops_search_fold_trgm
  on public.stops using gin (search_fold gin_trgm_ops)
  where deleted_at is null;
reset lock_timeout;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.stops_search_fold_trgm') and x.indisvalid) then
    raise exception 'public.stops_search_fold_trgm missing or INVALID after its build';
  end if;
end
$$;
