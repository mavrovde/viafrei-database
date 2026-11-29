-- autobahn_events_raw_fields: three payload fields the road readers take from the raw JSON on every read,
-- stored once at write time beside 0330's derived columns.
--
-- Production, read 2026-11-29: of the newest sweep's 3 153 rows, 3 150 hold no payload of their own (raw NULL,
-- raw_hash set; #392's dedup), so a reader that wants isBlocked, averageSpeed or startTimestamp resolves each
-- row's payload through autobahn_raw_resolve, a second read of the partition per row. The motorway read over raw
-- took 169 ms and 24.9 k buffers; the same rows by typed columns took 8.5 ms and 1.6 k buffers. The API's
-- motorway, road and road-status reads (96-121 ms mean on api_reader) take exactly these three fields.
--
-- THE COLUMNS, each the reader's value of the RESOLVED payload (autobahn_raw_resolve), verbatim:
--   is_blocked    boolean  the provider's "isBlocked" string: 'true' -> true, 'false' -> false; NULL when the
--                          payload has none, or a value that is not one of the two (the reader then reads raw, so
--                          no value is lost: coalesce(is_blocked::text, raw->>'isBlocked') is raw->>'isBlocked');
--   average_speed text     "averageSpeed" as the provider wrote it (a string of digits today), NULL when absent;
--   start_ts      text     "startTimestamp" as the provider wrote it, NULL when absent. Kept verbatim, as the
--                          site key and the answer quote it; autobahn_starts_at / derived_starts_at stay the parsed
--                          instant.
-- autobahn_raw_fields(payload) is that one text, for the writer, the backfill and the readers' parity tests.
--
-- WRITE TIME. The writer of autobahn_events (the road ingest worker's insert, which already fills 0330's columns
-- from the full payload of the tick) adds the three from the same payload:
--   insert ... (..., is_blocked, average_speed, start_ts)
--   select ..., f.is_blocked, f.average_speed, f.start_ts ... cross join lateral autobahn_raw_fields(v.payload) f
-- Until it does, a NULL is_blocked means "read raw", the same answer as today's.
--
-- BACKFILL (owner 2026-11-29). Ticks are append-only: no fact of a tick changes, and this file updates no row.
-- autobahn_events_raw_fields_backfill(from, to) fills the three columns of the rows observed in [from, to) whose
-- is_blocked is NULL, from their resolved payload, and returns how many it touched. The operator walks the
-- retained window an hour a call, oldest first, under a statement_timeout and lock_timeout; a row whose payload
-- has no readable isBlocked keeps is_blocked NULL; it is written once (its other two), and a row whose payload
-- gives what it already holds is never written, so a call over an hour already walked returns 0. The update writes
-- only these columns, so autobahn_events_derived_reset (which fires on the columns the values come from) does not
-- fire; each touched row is a new row version, so the walk leaves the partitions' dead tuples to autovacuum (about
-- the table's size again, 556 MB on 2026-11-29, reclaimed by the next vacuum of each partition).
--
-- autobahn_events_reset_derived sets the three NULL too, so a row updated in a column they come from is read from
-- raw again, never stale.
--
-- Online: the columns are nullable with no default, so `add column` changes the catalogue only and rewrites
-- nothing; lock_timeout makes it give up on a writer's lock rather than queue the readers (`migrate` retries
-- 55P03).
--
-- rollback:
--   set lock_timeout = '3s';
--   (autobahn_events_reset_derived: re-create 0330's body, with 0339's set search_path = pg_catalog, public, pg_temp)
--   drop function if exists public.autobahn_events_raw_fields_backfill(timestamptz, timestamptz);
--   drop function if exists public.autobahn_raw_fields(jsonb);
--   alter table public.autobahn_events drop column if exists is_blocked, drop column if exists average_speed,
--     drop column if exists start_ts;
--   delete from schema_migrations where version = 358;

set local lock_timeout = '3s';

alter table public.autobahn_events
  add column if not exists is_blocked boolean,
  add column if not exists average_speed text,
  add column if not exists start_ts text;

COMMENT ON COLUMN public.autobahn_events.is_blocked IS 'The resolved payload''s "isBlocked": ''true'' true, ''false'' false; NULL = absent, another value, or a row not written by a 0358 writer (read raw->>''isBlocked''). Migration 0358.';
COMMENT ON COLUMN public.autobahn_events.average_speed IS 'The resolved payload''s "averageSpeed", verbatim; NULL when absent (or not yet written: is_blocked NULL). Migration 0358.';
COMMENT ON COLUMN public.autobahn_events.start_ts IS 'The resolved payload''s "startTimestamp", verbatim; NULL when absent (or not yet written: is_blocked NULL). derived_starts_at is its parsed instant. Migration 0358.';

-- The three fields of one resolved payload, as the readers read them.
create or replace function public.autobahn_raw_fields(p_raw jsonb, out is_blocked boolean, out average_speed text, out start_ts text)
language sql
immutable parallel safe
as $function$
  select case p_raw->>'isBlocked' when 'true' then true when 'false' then false end,
         p_raw->>'averageSpeed',
         p_raw->>'startTimestamp'
$function$;

COMMENT ON FUNCTION public.autobahn_raw_fields(jsonb) IS 'is_blocked, average_speed, start_ts of one resolved autobahn payload (isBlocked ''true''/''false'' as boolean, else NULL; averageSpeed and startTimestamp verbatim). Migration 0358.';

-- Fills the three of the rows observed in [p_from, p_to) that lack them; returns how many rows it touched.
create or replace function public.autobahn_events_raw_fields_backfill(p_from timestamptz, p_to timestamptz)
returns integer
language sql
volatile
as $function$
  -- Only a row whose stored three differ from its payload's is written: a row without a readable isBlocked
  -- keeps is_blocked NULL, and once its other two are stored a call over its hour again touches nothing, so a
  -- repeated walk counts down to 0 (each payload is resolved once, in c).
  with c as (
    select e.tableoid as t, e.ctid as r, e.observed_at as o, f.is_blocked as b, f.average_speed as s, f.start_ts as ts
      from public.autobahn_events e
      cross join lateral public.autobahn_raw_fields(public.autobahn_raw_resolve(e.raw, e.raw_hash, e.ext_id, e.observed_at)) f
     where e.observed_at >= p_from and e.observed_at < p_to
       and e.is_blocked is null
       and (f.is_blocked, f.average_speed, f.start_ts) is distinct from (e.is_blocked, e.average_speed, e.start_ts)
  ), u as (
    update public.autobahn_events e
       set (is_blocked, average_speed, start_ts) = (c.b, c.s, c.ts)
      from c
     where e.tableoid = c.t and e.ctid = c.r and e.observed_at = c.o
       -- the window again, so the update's scan is pruned to the hour's partition too (a hash join of one
       -- partition with itself); without it every partition is probed per row (measured on the fixture)
       and e.observed_at >= p_from and e.observed_at < p_to
    returning 1
  )
  select count(*)::integer from u
$function$;

COMMENT ON FUNCTION public.autobahn_events_raw_fields_backfill(timestamptz, timestamptz) IS 'Fills is_blocked, average_speed, start_ts of the autobahn_events rows observed in [from, to) whose is_blocked is NULL, from their resolved payload; returns the rows touched. Called by the operator an hour at a time under its own timeouts. Migration 0358.';

revoke all on function public.autobahn_events_raw_fields_backfill(timestamptz, timestamptz) from public;

create or replace function public.autobahn_events_reset_derived()
returns trigger
language plpgsql
-- 0339's pin, which a create or replace would otherwise drop
set search_path = pg_catalog, public, pg_temp
as $function$
begin
  new.derived_starts_at := null;
  new.derived_future := null;
  new.derived_site_key := null;
  new.derived_extent_ends := null;
  new.validity_next_change := null;
  new.states_validity := null;
  new.validity_at_write := null;
  new.is_blocked := null;
  new.average_speed := null;
  new.start_ts := null;
  return new;
end
$function$;
