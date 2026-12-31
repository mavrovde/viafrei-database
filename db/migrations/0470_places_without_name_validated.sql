-- The check of 0469 is validated: the rows from before it are read once against it. Apart from that file, so that
-- nobody waits for that read.
--
-- Locks: SHARE UPDATE EXCLUSIVE on public.osm_pois until the commit; no reader and no writer of rows waits for it. It
-- does not go beside a VACUUM, an ANALYZE or a REINDEX of the table: past lock_timeout the file fails and is run again.
-- An autovacuum gives way.
--
-- rollback: nothing to take back; a validated check does what one that is not does.
--   delete from schema_migrations where version = 470;

set local lock_timeout = '5s';

alter table public.osm_pois validate constraint osm_pois_name_whole_or_empty;
