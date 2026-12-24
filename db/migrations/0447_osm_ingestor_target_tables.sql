-- The OpenStreetMap tables are described to viafrei-ingestor like every other table it writes (viafrei-ingestor #246): it
-- holds the rights since 0403 and 0446, and its code is to name no table. Five rows in ingestor.target_tables (0427), data only.
--
--   - owner_column is land. A row belongs to the Land whose extract carries it, not to a feed: two extracts overlap (Berlin lies
--     in Brandenburg's), and one source reads one Land. Which Land a source writes is in its config.
--   - No guard of the owner stands on these tables, as before: ingestor.guard_owner compares the owner with the transaction's
--     source, and a Land is none.
--   - reader_columns is empty. Readers show extract_date, the day of the file a row last changed with; moving it on every
--     sighting would write every row anew at each full read. How far a Land has been read is in osm_replication_state.
--   - source_id is a constant of each table (its default and its check), so no source maps it. licence_id is the register row it names.
--   - osm_replication_state is written with the others, in one transaction, and is no target of its own.
--
-- Locks: none but the rows'. Applied again, the file changes nothing.
--
-- rollback:
--   delete from ingestor.target_tables where table_name in
--     ('public.osm_replication_state', 'public.osm_addresses', 'public.osm_pois', 'public.osm_streets', 'public.osm_speed_cameras');
--   delete from schema_migrations where version = 447;
insert into ingestor.target_tables
  (table_name, writer, written_with, owner_column, key_columns, unique_columns, reader_columns, not_mapped, rights, licence_id)
values
  ('public.osm_addresses', 'state', null, 'land', '{osm_type,osm_id}', '{osm_type,osm_id}', '{}', '{source_id}', '{"public.osm_addresses": ["select", "insert", "update"]}', 'osm'),
  ('public.osm_pois', 'state', null, 'land', '{osm_type,osm_id}', '{osm_type,osm_id}', '{}', '{source_id}', '{"public.osm_pois": ["select", "insert", "update"]}', 'osm'),
  ('public.osm_streets', 'state', null, 'land', '{osm_type,osm_id}', '{osm_type,osm_id}', '{}', '{source_id}', '{"public.osm_streets": ["select", "insert", "update"]}', 'osm_streets'),
  ('public.osm_speed_cameras', 'state', null, 'land', '{osm_type,osm_id}', '{osm_type,osm_id}', '{}', '{source_id}', '{"public.osm_speed_cameras": ["select", "insert", "update"]}', 'osm_speed_cameras'),
  ('public.osm_replication_state', 'state', 'public.osm_addresses', 'land', '{land}', '{land}', '{}', '{}', '{"public.osm_replication_state": ["select", "insert", "update"]}', null)
on conflict (table_name) do nothing;
