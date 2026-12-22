-- The ingestor writes into seven of the platform's existing tables, a feed at a
-- time, once the feed is handed to it (the existing-table target of
-- viafrei-ingestor): hh_roadworks, hh_cameras, speed_enforcement,
-- road_context_features, opendata_roadworks, hydrogen_stations, street_bays.
--
-- What it gets, per table: SELECT, INSERT and UPDATE (no DELETE: a row it ends
-- is closed, closed_at), USAGE on the id sequence where the table has one, and
-- the trigger <table>_ingestor_owner (BEFORE INSERT OR UPDATE, FOR EACH ROW):
-- ingestor.guard_owner refuses (42501) a row whose source_feed is not the
-- transaction's source (viafrei.source_id), an update of another source's row,
-- and a row of a feed the ingestor does not own. It returns at its first line
-- for every role but viafrei_ingestor, so the platform's own writes, the API's
-- and every other role pass untouched, at the cost of one plpgsql call per
-- written row: 13.5 % of a plain insert of 20 000 rows into street_bays on a
-- test database, 2026-12-22.
-- No row-level security: the readers' access stays as it is.
--
-- Ownership: feed_catalog.published_by = 'ingestor'. ingestor.owns_feed answers
-- it for the trigger (SECURITY DEFINER: the ingestor does not read feed_catalog).
-- ingestor.take_feed(key) hands a key to the ingestor and returns the publisher
-- it had; ingestor.give_feed(key, publisher) is the way back. Both set
-- charging_feed_register.writer with it, and refuse (55006) while the side that
-- gives the key up has an open run. A run a killed process left open does not
-- count, each side by its own sign of life:
--   * source_schedule: the platform marks a running source every minute
--     (heartbeat_at); without a mark for ten minutes it is dead;
--   * ingest_runs has no mark: a run open for more than 6 hours is dead (the
--     platform's longest finished run of the last 60 days took 3 h 20 min;
--     production holds a row 'running' since 2026-11-19);
--   * ingestor.runs: a live run holds a lease, and source_state.next_due_at is the
--     lease's end while it runs; once that is past, the run is dead.
-- The platform records a run under the key it schedules, and some feeds run under
-- another one (a sweep that reads many offers, a source that writes two feeds).
-- Such a feed has no source_schedule row of its own, and an open run would go
-- unseen. So take_feed(key) refuses (22023) a feed without that row, and
-- take_feed(key, runs_under) names the key: it must be in source_schedule, and
-- its open run counts as the feed's. Naming the feed's own key states that the
-- platform no longer schedules it.
-- A sweep starts again a second or more after its last cycle, so a call by hand
-- meets an open run most of the time, and the platform keeps no mark of which feed
-- a cycle reads. Switch the feed off on the platform first, so that no later cycle
-- reads it, then wait for the gap between two cycles, five minutes at the most
-- (each try holds its lock on the feed's row only while it runs):
--   do $$
--   declare
--     give_up constant timestamptz := clock_timestamp() + interval '5 minutes';
--     was text;
--   begin
--     loop
--       begin
--         was := ingestor.take_feed('<feed_key>', '<runs_under>');
--         raise notice 'taken; give_feed takes back: %', was;
--         return;
--       exception when sqlstate '55006' then
--         if clock_timestamp() > give_up then raise; end if;
--       end;
--       perform pg_sleep(0.5);
--     end loop;
--   end $$;
-- Known limit: when a run dies and one started by hand finishes after it,
-- next_due_at is the next due time again, and give_feed refuses until then, not
-- for good. No EXECUTE for PUBLIC: only the functions' owner (the migrating
-- administrator) and a superuser run them.
--
-- A takeover starts the source afresh in ingestor.source_state, since the
-- platform wrote the table in the meantime. Cleared: last_success_at (null makes
-- the next run a first run, which compares the keys and closes nothing), etag and
-- last_modified (a 304 or the same bytes would count as a success and skip that
-- comparison), cursor (a resumed read is not a full one), and
-- consecutive_failures to 0 (failures of the earlier ownership would lengthen the
-- first backoff). Kept: limit_usage and next_due_at (the provider's limits, its
-- Retry-After and the interval since the last request hold whoever owns the key),
-- and last_run_id, last_status, last_error_at, last_error_class: they describe a
-- run whose row is still there, decide nothing, and last_run_id keeps that row
-- from the retention.
--
-- Order: the platform's release 2.6.104 is live before the first take_feed. An
-- older one writes published_by of every key it lists back at each boot, which
-- would take a handed key back and leave the ingestor's writes refused.
--
-- street_bays_source_registered takes the four bay sources new to the table.
--
-- The SQL is the contract viafrei-ingestor's tests run on
-- (test/support/existing-table.sql there), statement for statement but
-- for take_feed: here it also clears cursor and consecutive_failures, and takes
-- the key the platform runs the feed under.
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   drop trigger if exists hh_roadworks_ingestor_owner on public.hh_roadworks;
--   drop trigger if exists hh_cameras_ingestor_owner on public.hh_cameras;
--   drop trigger if exists speed_enforcement_ingestor_owner on public.speed_enforcement;
--   drop trigger if exists road_context_features_ingestor_owner on public.road_context_features;
--   drop trigger if exists opendata_roadworks_ingestor_owner on public.opendata_roadworks;
--   drop trigger if exists hydrogen_stations_ingestor_owner on public.hydrogen_stations;
--   drop trigger if exists street_bays_ingestor_owner on public.street_bays;
--   revoke select, insert, update on public.hh_roadworks, public.hh_cameras, public.speed_enforcement, public.road_context_features, public.opendata_roadworks, public.hydrogen_stations, public.street_bays from viafrei_ingestor;
--   revoke usage on sequence public.speed_enforcement_id_seq, public.hydrogen_stations_id_seq from viafrei_ingestor;
--   drop function ingestor.take_feed(text, text), ingestor.give_feed(text, text), ingestor.guard_owner(), ingestor.owns_feed(text);
--   alter table public.street_bays drop constraint street_bays_source_registered,
--     add constraint street_bays_source_registered check (source_feed in ('dortmund_parksensoren_bays', 'frankfurt_behindertenparkplaetze'));
--   delete from schema_migrations where version = 416;
--   commit;
-- A key handed over must be given back first (give_feed), and the bay rows of
-- the four new sources deleted, or the narrower check refuses them.

set local lock_timeout = '5s';

create or replace function ingestor.owns_feed(p_feed_key text) returns boolean
 language sql stable security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$ select exists (select 1 from public.feed_catalog c where c.feed_key = p_feed_key and c.published_by = 'ingestor') $$;
revoke all on function ingestor.owns_feed(text) from public;
grant execute on function ingestor.owns_feed(text) to viafrei_ingestor;

-- BEFORE INSERT OR UPDATE, FOR EACH ROW, on every target table, whose owner column is source_feed. It acts for
-- the ingestor's role only, so the platform's writer is not touched. SECURITY INVOKER: current_user is the writer.
create or replace function ingestor.guard_owner() returns trigger
 language plpgsql set search_path to 'pg_catalog', 'pg_temp'
as $$
declare
  v_source text := current_setting('viafrei.source_id', true);
begin
  if current_user <> 'viafrei_ingestor' then return new; end if;
  if tg_op = 'UPDATE' and old.source_feed is distinct from v_source then
    raise exception 'ingestor.guard_owner: a row of %.% belongs to %, not to this transaction''s source', tg_table_schema, tg_table_name, old.source_feed
      using errcode = '42501';
  end if;
  if new.source_feed is distinct from v_source then
    raise exception 'ingestor.guard_owner: a row for %.% names %, not this transaction''s source', tg_table_schema, tg_table_name, new.source_feed
      using errcode = '42501';
  end if;
  if not ingestor.owns_feed(new.source_feed) then
    raise exception 'ingestor.guard_owner: feed_key % is not the ingestor''s', new.source_feed using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function ingestor.guard_owner() from public;

-- Hand a key of the platform to the ingestor; returns the publisher it had, the value give_feed takes back.
-- p_runs_under: the key the platform runs the feed under, where it is not the feed's own.
create or replace function ingestor.take_feed(p_feed_key text, p_runs_under text default null) returns text
 language plpgsql set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare v_publisher text;
begin
  select c.published_by into v_publisher from public.feed_catalog c where c.feed_key = p_feed_key for update;
  if not found then
    raise exception 'ingestor.take_feed: no feed_key %', p_feed_key using errcode = 'P0002';
  end if;
  if v_publisher is not distinct from 'ingestor' then
    raise exception 'ingestor.take_feed: feed_key % is the ingestor''s already', p_feed_key using errcode = '55000';
  end if;
  if p_runs_under is distinct from p_feed_key
     and not exists (select 1 from public.source_schedule s where s.source_key = coalesce(p_runs_under, p_feed_key)) then
    raise exception 'ingestor.take_feed: the platform schedules no source %, so an open run of feed_key % cannot be seen', coalesce(p_runs_under, p_feed_key), p_feed_key
      using errcode = '22023', hint = 'name the key it runs under: take_feed(feed_key, runs_under); its own key when the platform no longer runs it';
  end if;
  if exists (select 1 from public.source_schedule s
              where s.source_key in (p_feed_key, p_runs_under) and s.running_since is not null
                and greatest(s.running_since, s.heartbeat_at) > clock_timestamp() - interval '10 minutes')
     or exists (select 1 from public.ingest_runs r
                 where r.provider in (p_feed_key, p_runs_under) and r.status = 'running'
                   and r.started_at > clock_timestamp() - interval '6 hours') then
    raise exception 'ingestor.take_feed: the platform has an open run of feed_key %', p_feed_key using errcode = '55006';
  end if;
  update public.feed_catalog set published_by = 'ingestor', updated_at = clock_timestamp() where feed_key = p_feed_key;
  update public.charging_feed_register set writer = 'ingestor' where feed_key = p_feed_key;
  -- the next run is a first run again: read in full, keys compared, nothing closed
  update ingestor.source_state set last_success_at = null, etag = null, last_modified = null, cursor = null,
         consecutive_failures = 0, updated_at = clock_timestamp()
   where source_id = p_feed_key;
  return v_publisher;
end $$;
revoke all on function ingestor.take_feed(text, text) from public;

-- The way back: the key is the platform's again, under the publisher take_feed returned.
create or replace function ingestor.give_feed(p_feed_key text, p_publisher text) returns void
 language plpgsql set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare v_publisher text;
begin
  if coalesce(btrim(p_publisher), '') in ('', 'ingestor') then
    raise exception 'ingestor.give_feed: name the publisher feed_key % goes back to', p_feed_key using errcode = '22023';
  end if;
  select c.published_by into v_publisher from public.feed_catalog c where c.feed_key = p_feed_key for update;
  if not found then
    raise exception 'ingestor.give_feed: no feed_key %', p_feed_key using errcode = 'P0002';
  end if;
  if v_publisher is distinct from 'ingestor' then
    raise exception 'ingestor.give_feed: feed_key % is not the ingestor''s', p_feed_key using errcode = '55000';
  end if;
  if exists (select 1 from ingestor.runs r
              join ingestor.source_state s on s.source_id = r.source_id
              where r.source_id = p_feed_key and r.status = 'running'
                and s.next_due_at > clock_timestamp()) then
    raise exception 'ingestor.give_feed: the ingestor has an open run of feed_key %', p_feed_key using errcode = '55006';
  end if;
  update public.feed_catalog set published_by = p_publisher, updated_at = clock_timestamp() where feed_key = p_feed_key;
  update public.charging_feed_register set writer = 'app' where feed_key = p_feed_key;
end $$;
revoke all on function ingestor.give_feed(text, text) from public;

-- Per table: the grants and the trigger, always named <table>_ingestor_owner. No DELETE, no row-level security.
do $$
declare t text;
begin
  foreach t in array array['hh_roadworks', 'hh_cameras', 'speed_enforcement', 'road_context_features', 'opendata_roadworks', 'hydrogen_stations', 'street_bays'] loop
    execute format('grant select, insert, update on public.%I to viafrei_ingestor', t);
    execute format('create or replace trigger %I before insert or update on public.%I for each row execute function ingestor.guard_owner()', t || '_ingestor_owner', t);
  end loop;
end $$;
grant usage on sequence public.speed_enforcement_id_seq, public.hydrogen_stations_id_seq to viafrei_ingestor;

-- street_bays names its feeds in a check: the four sources new to the table join it.
alter table public.street_bays drop constraint street_bays_source_registered;
alter table public.street_bays add constraint street_bays_source_registered check (source_feed in
  ('dortmund_parksensoren_bays', 'frankfurt_behindertenparkplaetze', 'hh-behindertenstellplaetze', 'koeln-behindertenparkplaetze', 'neuss-behindertenparkplaetze', 'ulm-behindertenparkplaetze'));
