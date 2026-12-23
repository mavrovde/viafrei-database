-- The ingestor may write the measured level of service: to the sites and lanes (0423) come
-- their present state, los_state and los_lane_state, and its history, los_ticks.
--
-- los_state, los_lane_state: SELECT, INSERT, UPDATE, with 0416's guard on the owner. Each
--   named its one feed in a check; as 0423 has it, that check goes and the trigger
--   <table>_shown takes this feed and any whose facts let everybody see and use it. A feed
--   held back later writes no more, and readers drop a state by the age of last_seen_at.
-- los_ticks: SELECT and INSERT. It names no feed and holds sites and lanes under one
--   column, so its guard asks whose the state row of that id is: a source writes the state
--   before the tick. An id is a site's or a lane's: a state is refused under the id of
--   another source's state in the other table (los_state_id, los_lane_state_id).
-- The state and the sites come from different feeds, so no guard asks for the site's owner.
-- Each table gets a row in ingestor.target_tables.
--
-- A row whose confidentiality is not noRestriction is stored; every reader leaves it out.
--
-- Nothing a reader sees changes.
--
-- Locks: ACCESS EXCLUSIVE on the two state tables, no row read, and SHARE ROW EXCLUSIVE on
-- los_ticks and its partitions, taken first, until the commit. lock_timeout ends a wait after 5 s and
-- the migrator tries again.
--
-- rollback: give back each feed the ingestor writes there, then in one transaction:
--   set local lock_timeout = '5s';
--   delete from ingestor.target_tables where table_name in ('public.los_state', 'public.los_lane_state', 'public.los_ticks');
--   drop trigger los_ticks_ingestor_feed on public.los_ticks;
--   drop function ingestor.guard_los_tick();
--   drop trigger los_state_id on public.los_state;
--   drop trigger los_lane_state_id on public.los_lane_state;
--   drop function ingestor.guard_los_id();
--   drop trigger los_state_ingestor_owner on public.los_state;
--   drop trigger los_state_shown on public.los_state;
--   drop trigger los_lane_state_ingestor_owner on public.los_lane_state;
--   drop trigger los_lane_state_shown on public.los_lane_state;
--   revoke all on public.los_state, public.los_lane_state, public.los_ticks from viafrei_ingestor;
--   add the checks los_state_source_registered and los_lane_state_source_registered as db/baseline/0293_baseline.sql writes them;
--   delete from schema_migrations where version = 430;
-- A check refuses to come back while a feed it does not name has rows in its table.

set local lock_timeout = '5s';

-- the many partitions first, so that readers of the states do not wait for them
lock table public.los_ticks in share row exclusive mode;
lock table public.los_state, public.los_lane_state in access exclusive mode;

do $$
declare v_table text; v_check text; v_feeds text;
begin
  for v_table, v_check in values ('los_state', 'los_state_source_registered'), ('los_lane_state', 'los_lane_state_source_registered') loop
    select string_agg(quote_literal(m.feed[1]), ', ') into v_feeds
      from pg_constraint k cross join lateral regexp_matches(pg_get_constraintdef(k.oid), '''([^'']+)''::text', 'g') m(feed)
     where k.conrelid = format('public.%I', v_table)::regclass and k.conname = v_check;
    if v_feeds is null then
      if exists (select 1 from pg_trigger t where t.tgrelid = format('public.%I', v_table)::regclass and t.tgname = v_table || '_shown') then continue; end if;
      raise exception '0430: public.% has neither the check % nor the trigger that takes its place', v_table, v_check;
    end if;
    execute format('create trigger %I before insert or update on public.%I for each row execute function ingestor.guard_shown_kept(%s)', v_table || '_shown', v_table, v_feeds);
    execute format('alter table public.%I drop constraint %I', v_table, v_check);
  end loop;
end $$;

create or replace trigger los_state_ingestor_owner before insert or update on public.los_state
  for each row execute function ingestor.guard_owner();
create or replace trigger los_lane_state_ingestor_owner before insert or update on public.los_lane_state
  for each row execute function ingestor.guard_owner();

-- A tick belongs to the state of its site or lane, and that has to be the transaction's source's. SECURITY INVOKER, as guard_owner.
create or replace function ingestor.guard_los_tick() returns trigger
 language plpgsql set search_path to 'pg_catalog', 'pg_temp'
as $$
declare
  v_source text := current_setting('viafrei.source_id', true);
  v_owners text[];
begin
  if current_user <> 'viafrei_ingestor' then return new; end if;
  v_owners := array(select s.source_feed from public.los_state s where s.site_id = new.site_id
                    union select l.source_feed from public.los_lane_state l where l.lane_id = new.site_id);
  if v_owners is distinct from array[v_source] then
    raise exception 'ingestor.guard_los_tick: the state of % is not of this transaction''s source alone', new.site_id using errcode = '42501';
  end if;
  if not ingestor.owns_feed(v_source) then
    raise exception 'ingestor.guard_los_tick: feed_key % is not the ingestor''s', v_source using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function ingestor.guard_los_tick() from public;

create or replace trigger los_ticks_ingestor_feed before insert or update on public.los_ticks
  for each row when (current_user = 'viafrei_ingestor') execute function ingestor.guard_los_tick();

-- los_ticks holds sites and lanes under one column, so an id another source has in the other table is taken.
create or replace function ingestor.guard_los_id() returns trigger
 language plpgsql set search_path to 'pg_catalog', 'pg_temp'
as $$
declare v_id text; v_owner text;
begin
  if tg_table_name = 'los_state' then
    v_id := new.site_id;
    select l.source_feed into v_owner from public.los_lane_state l where l.lane_id = v_id;
  else
    v_id := new.lane_id;
    select s.source_feed into v_owner from public.los_state s where s.site_id = v_id;
  end if;
  if v_owner <> new.source_feed then
    raise exception 'ingestor.guard_los_id: % is an id of %', v_id, v_owner using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function ingestor.guard_los_id() from public;
create or replace trigger los_state_id before insert or update on public.los_state
  for each row when (current_user = 'viafrei_ingestor') execute function ingestor.guard_los_id();
create or replace trigger los_lane_state_id before insert or update on public.los_lane_state
  for each row when (current_user = 'viafrei_ingestor') execute function ingestor.guard_los_id();

grant select, insert, update on public.los_state, public.los_lane_state to viafrei_ingestor;
grant select, insert on public.los_ticks to viafrei_ingestor;

insert into ingestor.target_tables
  (table_name, writer, written_with, owner_column, key_columns, unique_columns, reader_columns, not_mapped, rights)
values
  ('public.los_state', 'readings', null, 'source_feed', '{site_id}', '{site_id}', '{measured_at,last_seen_at}', '{}', '{"public.los_state": ["select", "insert", "update"], "public.los_ticks": ["select", "insert"]}'),
  ('public.los_lane_state', 'readings', null, 'source_feed', '{lane_id}', '{lane_id}', '{measured_at,last_seen_at}', '{}', '{"public.los_lane_state": ["select", "insert", "update"], "public.los_ticks": ["select", "insert"]}'),
  ('public.los_ticks', 'readings', 'public.los_state', null, '{site_id}', '{site_id,observed_at}', '{}', '{}', '{"public.los_ticks": ["select", "insert"]}')
on conflict (table_name) do nothing;
