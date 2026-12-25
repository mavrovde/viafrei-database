-- The low-emission zones are written by viafrei-ingestor (viafrei-ingestor #80, #243): into the tables that are there, feed by
-- feed, once ingestor.take_feed (0416) has handed the feed over. Rights, one row in ingestor.target_tables (0427), and 0416's
-- guard on one more table. No new function, no new table, no change of a row.
--
--   - lez_zones: select, insert, update. No delete: a zone that is gone is closed (closed_at).
--   - lez_zone_versions, its history: select and insert, held since 0421.
--   - lez_zone_overlaps: select, insert, delete. The triggers that stand on lez_zones (lez_zones_overlaps_insert and _update)
--     draw a zone's pairs anew with the rights of whoever writes the zone, so without these every write of a zone's shape,
--     role or end is refused. It is derived and no target of a source, so it has no row of its own in target_tables.
--   - lez_zones_ingestor_owner: ingestor.guard_owner (0416) as on every other table the ingestor shares with the platform. The
--     hand-over alone stops the platform's writer, not the ingestor's: without this trigger an ingestor source could write a
--     feed the platform still writes, or another feed's zones, and nothing in the database would refuse it. The ingestor's own
--     check of its targets asks for the trigger by this name.
--   - The row: a zone is named by zone_id within its feed. last_seen_at is what readers show, so it moves on every sighting.
--     geom_m is the database's own. The history copies role, name and props; the hash is made of these and the shape.
--
-- Locks: a brief SHARE ROW EXCLUSIVE on lez_zones for the trigger; readers go on. Applied again, the file changes nothing.
--
-- Before a rollback the feeds are given back (ingestor.give_feed).
--
-- rollback:
--   drop trigger if exists lez_zones_ingestor_owner on public.lez_zones;
--   revoke all on public.lez_zones, public.lez_zone_overlaps from viafrei_ingestor;
--   delete from ingestor.target_tables where table_name = 'public.lez_zones';
--   delete from schema_migrations where version = 449;

set local lock_timeout = '5s';

grant select, insert, update on public.lez_zones to viafrei_ingestor;
grant select, insert, delete on public.lez_zone_overlaps to viafrei_ingestor;

create or replace trigger lez_zones_ingestor_owner before insert or update on public.lez_zones
  for each row execute function ingestor.guard_owner();

insert into ingestor.target_tables
  (table_name, writer, written_with, owner_column, key_columns, unique_columns, reader_columns, not_mapped, withdrawn_column, rights, licence_id, history)
values
  ('public.lez_zones', 'state', null, 'source_feed', '{zone_id}', '{source_feed,zone_id}', '{last_seen_at}', '{geom_m}', null,
   '{"public.lez_zones": ["select", "insert", "update"], "public.lez_zone_overlaps": ["select", "insert", "delete"]}', null,
   '{"table": "public.lez_zone_versions", "owned": true, "copied": ["role", "name", "props"], "hashed": {"role": "role", "name": "name", "props": "props", "geometry": "geom"}, "point_as_lat_lon": false, "digits": 32, "unhashed": [], "key_as_sent": false}')
on conflict (table_name) do nothing;
