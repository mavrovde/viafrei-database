-- public.city_traffic_state takes a source no migration names, as city_traffic_segments and
-- city_traffic_pulls do since 0423: city traffic comes with a new source by its
-- configuration alone.
--
-- 1. The check that lists the feeds gives way to the trigger city_traffic_state_shown
--    (ingestor.guard_shown_kept, 0423). The feeds the check named pass unless their facts
--    hold them back; a new one passes when its facts let everybody see and use it, without
--    share-alike (42501 otherwise).
-- 2. The ingestor gets SELECT, INSERT and UPDATE and writes its own feed alone
--    (city_traffic_state_ingestor_owner, guard_owner of 0416).
-- 3. A state names its segment by our number. The ingestor writes a state only for a segment
--    of the same feed (city_traffic_state_segment, ingestor.guard_segment).
-- 4. The table gets its row in ingestor.target_tables. last_seen_at is the time of the pull:
--    readers take a state only when it is the observed_at of the feed's row in
--    city_traffic_pulls, so a source writes both with one time.
--
-- The table has no closed_at: a feed its facts hold back writes no more, and its last pull is
-- too old to be answered after 30 minutes. city_traffic_ticks stays as it is.
--
-- Nothing a reader sees changes, and the platform's writer goes on as before: triggers 2 and
-- 3 let every role but the ingestor pass.
--
-- Locks: ACCESS EXCLUSIVE on public.city_traffic_state to the commit; its readers and writers
-- wait. No row is read or rewritten. A lock not given within 5 s ends the file, nothing is
-- changed, and the migrator tries again.
--
-- rollback: first give back each feed of the table the ingestor took (ingestor.give_feed), then:
--   set local lock_timeout = '5s';
--   drop trigger city_traffic_state_segment on public.city_traffic_state;
--   drop trigger city_traffic_state_shown on public.city_traffic_state;
--   drop trigger city_traffic_state_ingestor_owner on public.city_traffic_state;
--   drop function ingestor.guard_segment();
--   revoke all on public.city_traffic_state from viafrei_ingestor;
--   delete from ingestor.target_tables where table_name = 'public.city_traffic_state';
--   add the check city_traffic_state_feed_registered as db/baseline/0293_baseline.sql writes it;
--   delete from schema_migrations where version = 436;
-- The check refuses to come back while a source it does not name has rows in the table.

set local lock_timeout = '5s';

create or replace function ingestor.guard_segment() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_feed text;
begin
  select s.source_feed into v_feed from public.city_traffic_segments s where s.id = new.segment_id;
  if v_feed is distinct from new.source_feed then
    raise exception 'ingestor.guard_segment: %.%: segment % is of %, not of %', tg_table_schema, tg_table_name, new.segment_id, coalesce(v_feed, 'no feed'), new.source_feed
      using errcode = '42501';
  end if;
  return new;
end $$;
comment on function ingestor.guard_segment() is 'Refuses the ingestor a state for a street segment of another feed (0436).';
revoke all on function ingestor.guard_segment() from public;

lock table public.city_traffic_state in access exclusive mode;

do $$
declare v_feeds text;
begin
  select string_agg(quote_literal(m.feed[1]), ', ') into v_feeds
    from pg_constraint k cross join lateral regexp_matches(pg_get_constraintdef(k.oid), '''([^'']+)''::text', 'g') m(feed)
   where k.conrelid = 'public.city_traffic_state'::regclass and k.conname = 'city_traffic_state_feed_registered';
  if v_feeds is null then
    if exists (select 1 from pg_trigger t where t.tgrelid = 'public.city_traffic_state'::regclass and t.tgname = 'city_traffic_state_shown') then return; end if;
    raise exception '0436: public.city_traffic_state has neither the check of its feeds nor the trigger that takes its place';
  end if;
  execute format('create trigger city_traffic_state_shown before insert or update on public.city_traffic_state for each row execute function ingestor.guard_shown_kept(%s)', v_feeds);
  alter table public.city_traffic_state drop constraint city_traffic_state_feed_registered;
end $$;

create or replace trigger city_traffic_state_ingestor_owner before insert or update on public.city_traffic_state
  for each row execute function ingestor.guard_owner();
create or replace trigger city_traffic_state_segment before insert or update on public.city_traffic_state
  for each row when (current_user = 'viafrei_ingestor') execute function ingestor.guard_segment();

grant select, insert, update on public.city_traffic_state to viafrei_ingestor;

insert into ingestor.target_tables
  (table_name, writer, written_with, owner_column, key_columns, unique_columns, reader_columns, not_mapped, rights)
values
  ('public.city_traffic_state', 'readings', null, 'source_feed', '{segment_id}', '{segment_id}', '{last_seen_at}', '{status_since}',
   '{"public.city_traffic_state": ["select", "insert", "update"], "public.city_traffic_segments": ["select"]}')
on conflict (table_name) do nothing;
