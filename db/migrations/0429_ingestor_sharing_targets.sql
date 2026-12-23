-- The ingestor may write a sharing system whole: to gbfs_stations (0423) come gbfs_systems,
-- without whose admitted row no reader shows a station, and gbfs_station_status.
--
-- gbfs_systems: SELECT, INSERT, UPDATE, with 0416's guard on its owner. The check that named
--   the two publishers goes, as 0423 let go the one of gbfs_stations: the trigger
--   gbfs_systems_shown takes these two and any feed whose facts let everybody see and use
--   it. It asks for an admitted row alone, so a source held back later can still withdraw
--   its system; its stations are closed by register_source at once (0422) and its rule
--   hides it (0428), withdrawn or not. The licence checks stay: only a system under CC0 1.0, stated or by GBFS 3.x, is
--   admitted; any other is stored with admitted = false and shown by nobody.
-- gbfs_station_status: SELECT and INSERT, for a count is never changed. It names no feed,
--   so its guard asks whose the system is: the source writes the system first.
-- Both get a row in ingestor.target_tables; a source of gbfs_stations writes them with it.
--
-- The readers call every station here a bike station. A system of cars has to stay
-- admitted = false until they can tell the two apart.
--
-- Not made targets: parking_facilities_odbl and parking_occupancy_odbl. Their readers and
-- the published export name one database as the origin of every row.
--
-- Nothing a reader sees changes.
--
-- Locks: ACCESS EXCLUSIVE on gbfs_systems (about a hundred rows, none read), SHARE ROW
-- EXCLUSIVE on gbfs_station_status and its partitions, taken first, both until the commit. lock_timeout ends a wait after
-- 5 s and the migrator tries again.
--
-- rollback: give back each feed the ingestor writes there, then in one transaction:
--   set local lock_timeout = '5s';
--   delete from ingestor.target_tables where table_name in ('public.gbfs_systems', 'public.gbfs_station_status');
--   drop trigger gbfs_station_status_ingestor_feed on public.gbfs_station_status;
--   drop function ingestor.guard_station_status();
--   drop trigger gbfs_systems_ingestor_owner on public.gbfs_systems;
--   drop trigger gbfs_systems_shown on public.gbfs_systems;
--   revoke all on public.gbfs_systems, public.gbfs_station_status from viafrei_ingestor;
--   add the check gbfs_systems_publisher_known as db/baseline/0293_baseline.sql writes it;
--   delete from schema_migrations where version = 429;
-- The check refuses to come back while a system of another publisher has a row.

set local lock_timeout = '5s';

-- the many partitions first, so that readers of gbfs_systems do not wait for them
lock table public.gbfs_station_status in share row exclusive mode;
lock table public.gbfs_systems in access exclusive mode;

do $$
declare v_feeds text;
begin
  select string_agg(quote_literal(m.feed[1]), ', ') into v_feeds
    from pg_constraint k cross join lateral regexp_matches(pg_get_constraintdef(k.oid), '''([^'']+)''::text', 'g') m(feed)
   where k.conrelid = 'public.gbfs_systems'::regclass and k.conname = 'gbfs_systems_publisher_known';
  if v_feeds is null then
    if exists (select 1 from pg_trigger t where t.tgrelid = 'public.gbfs_systems'::regclass and t.tgname = 'gbfs_systems_shown') then return; end if;
    raise exception '0429: public.gbfs_systems has neither the check gbfs_systems_publisher_known nor the trigger that takes its place';
  end if;
  execute format('create trigger gbfs_systems_shown before insert or update on public.gbfs_systems for each row when (new.admitted) execute function ingestor.guard_shown_kept(%s)', v_feeds);
  alter table public.gbfs_systems drop constraint gbfs_systems_publisher_known;
end $$;

create or replace trigger gbfs_systems_ingestor_owner before insert or update on public.gbfs_systems
  for each row execute function ingestor.guard_owner();

-- A count belongs to its system, and that has to be the transaction's source's. SECURITY INVOKER, as guard_owner.
create or replace function ingestor.guard_station_status() returns trigger
 language plpgsql set search_path to 'pg_catalog', 'pg_temp'
as $$
declare
  v_source text := current_setting('viafrei.source_id', true);
  v_owner text;
begin
  if current_user <> 'viafrei_ingestor' then return new; end if;
  select y.source_feed into v_owner from public.gbfs_systems y where y.system_id = new.system_id;
  if v_owner is distinct from v_source or v_owner is null then
    raise exception 'ingestor.guard_station_status: system % is of %, not of this transaction''s source', new.system_id, coalesce(v_owner, 'nobody') using errcode = '42501';
  end if;
  if not ingestor.owns_feed(v_source) then
    raise exception 'ingestor.guard_station_status: feed_key % is not the ingestor''s', v_source using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function ingestor.guard_station_status() from public;

create or replace trigger gbfs_station_status_ingestor_feed before insert or update on public.gbfs_station_status
  for each row when (current_user = 'viafrei_ingestor') execute function ingestor.guard_station_status();

grant select, insert, update on public.gbfs_systems to viafrei_ingestor;
grant select, insert on public.gbfs_station_status to viafrei_ingestor;

insert into ingestor.target_tables
  (table_name, writer, written_with, owner_column, key_columns, unique_columns, reader_columns, not_mapped, rights)
values
  ('public.gbfs_systems', 'state', 'public.gbfs_stations', 'source_feed', '{system_id}', '{system_id}', '{status_seen_at,vehicles_seen_at}', '{}', '{"public.gbfs_systems": ["select", "insert", "update"]}'),
  ('public.gbfs_station_status', 'readings', 'public.gbfs_stations', null, '{system_id,station_id}', '{system_id,station_id,observed_at}', '{}', '{}', '{"public.gbfs_station_status": ["select", "insert"]}')
on conflict (table_name) do nothing;
