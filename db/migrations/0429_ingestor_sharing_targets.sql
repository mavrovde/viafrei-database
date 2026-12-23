-- The ingestor may write a sharing system whole: to gbfs_stations (0423) come gbfs_systems,
-- without whose admitted row no reader shows a station, and gbfs_station_status.
--
-- gbfs_systems: SELECT, INSERT, UPDATE, with 0416's guard on its owner. The check that named
--   the two publishers goes, as 0423 let go the one of gbfs_stations: the trigger
--   gbfs_systems_shown takes these two and any feed whose facts let everybody see and use
--   it. The licence checks stay: only a system under CC0 1.0, stated or by GBFS 3.x, is
--   admitted; any other is stored with admitted = false and shown by nobody.
-- gbfs_station_status: SELECT and INSERT, for a count is never changed. It names no feed,
--   so 0420's guard asks whether the transaction's source is a feed handed over.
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
-- EXCLUSIVE on gbfs_station_status, both until the commit. lock_timeout ends a wait after
-- 5 s and the migrator tries again.
--
-- rollback: give back each feed the ingestor writes there, then in one transaction:
--   set local lock_timeout = '5s';
--   delete from ingestor.target_tables where table_name in ('public.gbfs_systems', 'public.gbfs_station_status');
--   drop trigger gbfs_station_status_ingestor_feed on public.gbfs_station_status;
--   drop trigger gbfs_systems_ingestor_owner on public.gbfs_systems;
--   drop trigger gbfs_systems_shown on public.gbfs_systems;
--   revoke all on public.gbfs_systems, public.gbfs_station_status from viafrei_ingestor;
--   add the check gbfs_systems_publisher_known as db/baseline/0293_baseline.sql writes it;
--   delete from schema_migrations where version = 429;
-- The check refuses to come back while a system of another publisher has a row.

set local lock_timeout = '5s';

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
  execute format('create trigger gbfs_systems_shown before insert or update on public.gbfs_systems for each row execute function ingestor.guard_shown_kept(%s)', v_feeds);
  alter table public.gbfs_systems drop constraint gbfs_systems_publisher_known;
end $$;

create or replace trigger gbfs_systems_ingestor_owner before insert or update on public.gbfs_systems
  for each row execute function ingestor.guard_owner();
create or replace trigger gbfs_station_status_ingestor_feed before insert on public.gbfs_station_status
  for each statement execute function ingestor.guard_feed();

grant select, insert, update on public.gbfs_systems to viafrei_ingestor;
grant select, insert on public.gbfs_station_status to viafrei_ingestor;

insert into ingestor.target_tables
  (table_name, writer, written_with, owner_column, key_columns, unique_columns, reader_columns, not_mapped, rights)
values
  ('public.gbfs_systems', 'state', 'public.gbfs_stations', 'source_feed', '{system_id}', '{system_id}', '{status_seen_at,vehicles_seen_at}', '{}', '{"public.gbfs_systems": ["select", "insert", "update"]}'),
  ('public.gbfs_station_status', 'readings', 'public.gbfs_stations', null, '{system_id,station_id}', '{system_id,station_id,observed_at}', '{}', '{}', '{"public.gbfs_station_status": ["select", "insert"]}')
on conflict (table_name) do nothing;
