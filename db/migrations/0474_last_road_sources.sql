-- What the last lists of road messages need before the ingestor can read them.
--
-- 1. public.road_event_twins, the pairs of works that two lists of one publisher hold under
--    different numbers: SELECT, INSERT and DELETE for viafrei_ingestor, and a row of
--    ingestor.target_tables that says so. Until now the platform alone wrote them. A pair that
--    stays is not touched and one that no longer holds is deleted, so there is no UPDATE.
--    Row-level security holds the role to pairs of its own feeds, in a transaction that names a source
--    of its own, as it does for every row it writes:
--      insert  both rows of the pair are there, and the feed of each is the ingestor's;
--      delete  no row of the pair is of a feed that is not the ingestor's. A pair whose rows are gone
--              may be deleted, for the table has no foreign key.
--    The pairs of all lists of one origin are judged together, so a transaction may write the pairs of another
--    source than its own. Which rows are a pair is the writer's to say; the database knows no rule.
--    Every reader goes on reading every row, and the platform, which owns the table, writes as before.
-- 2. ingestor.target_tables.known_feeds of public.road_events gets two feeds of the platform whose
--    licence is for display to a person alone, as that of others in the list is:
--      routing_bab  a feed of this table since long before 0427, whose list was empty whenever it was
--                   looked at. So it had no row when 0427 wrote the list from the rows there were;
--      autobahn     its messages stand in public.autobahn_events, and the ingestor writes them here.
--    Both pass ingestor.guard_shown unless their facts hold them back, as the others do; without
--    this their first row would be refused (42501). The switch readers_ask_rule stays off. What
--    a reader may do with a row is in the source's facts: the API asks them, the three old views do not.
--
-- Nothing a reader sees changes by this file: no row of a reader's table is written, and neither
-- feed is the ingestor's before ingestor.take_feed.
--
-- Locks, until the commit: ACCESS EXCLUSIVE on road_event_twins, some dozen rows, none of them
-- read, and one row of ingestor.target_tables, which only the ingestor reads.
-- While it waits behind an open statement every later reader of the table waits too: lock_timeout ends that
-- after 200 ms, and the migrator tries the file again. Run again, the file changes nothing.
--
-- rollback: first no source of the ingestor writes pairs, and neither feed is the ingestor's; then
--   begin; set local lock_timeout = '200ms';
--   update ingestor.target_tables set known_feeds = array_remove(array_remove(known_feeds, 'routing_bab'), 'autobahn') where table_name = 'public.road_events';
--   delete from ingestor.target_tables where table_name = 'public.road_event_twins';
--   revoke select, insert, delete on public.road_event_twins from viafrei_ingestor;
--   alter table public.road_event_twins disable row level security;
--   drop policy road_event_twins_read on public.road_event_twins;
--   drop policy road_event_twins_ingestor_insert on public.road_event_twins;
--   drop policy road_event_twins_ingestor_delete on public.road_event_twins;
--   delete from schema_migrations where version = 474;
--   commit;
-- The comment on known_feeds stays as this file writes it.

set local lock_timeout = '200ms';

update ingestor.target_tables
   set known_feeds = array(select distinct f from unnest(known_feeds || array['autobahn', 'routing_bab']) f order by f)
 where table_name = 'public.road_events' and not known_feeds @> array['autobahn', 'routing_bab'];
comment on column ingestor.target_tables.known_feeds is 'Feeds that pass ingestor.guard_shown unless their facts hold them back: those that had rows here before the table asked for facts (0427, 0438), and those a migration names (0474).';

insert into ingestor.target_tables
  (table_name, writer, written_with, owner_column, key_columns, unique_columns, reader_columns, not_mapped, rights)
values
  ('public.road_event_twins', 'events', 'public.road_events', null, '{twin_id}', '{twin_id}', '{}', '{linked_at}', '{"public.road_event_twins": ["select", "insert", "delete"], "public.road_events": ["select"]}')
on conflict (table_name) do nothing;

alter table public.road_event_twins enable row level security;
drop policy if exists road_event_twins_read on public.road_event_twins;
create policy road_event_twins_read on public.road_event_twins for select using (true);
drop policy if exists road_event_twins_ingestor_insert on public.road_event_twins;
create policy road_event_twins_ingestor_insert on public.road_event_twins for insert to viafrei_ingestor
  with check (ingestor.owns_feed(current_setting('viafrei.source_id', true))
              and exists (select 1 from public.road_events e where e.id = road_event_twins.twin_id and ingestor.owns_feed(e.feed_key))
              and exists (select 1 from public.road_events e where e.id = road_event_twins.origin_id and ingestor.owns_feed(e.feed_key)));
drop policy if exists road_event_twins_ingestor_delete on public.road_event_twins;
create policy road_event_twins_ingestor_delete on public.road_event_twins for delete to viafrei_ingestor
  using (ingestor.owns_feed(current_setting('viafrei.source_id', true))
         and not exists (select 1 from public.road_events e where e.id in (road_event_twins.twin_id, road_event_twins.origin_id) and not ingestor.owns_feed(e.feed_key)));
grant select, insert, delete on public.road_event_twins to viafrei_ingestor;
