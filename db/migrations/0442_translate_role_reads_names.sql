-- The role viafrei_translate can do all of a translation by itself, and nothing more: until now
-- its caller read the names for it, and the platform cleaned its table.
--
-- 1. SELECT on what tells a name in a message from a word to translate, open rows alone being
--    of use: osm_addresses (street, geom, closed_at) and gazetteer_places (name, name_norm,
--    kind, geom, closed_at). Which street or place is near decides what is left as it
--    is; no value of these tables is stored or handed on as an answer.
-- 2. DELETE on translation_cache, to remove translations nobody has read for a time. How long that
--    is, is the caller's setting (last_used_at, indexed); the right itself knows no age. The table holds derived
--    texts alone: what is deleted too early is translated again.
--
-- Its other rights stay as they are, and so do its time limits (a statement 2 s), so a
-- large clean-up goes in parts. Its connection limit is a deploy-time setting from this
-- release on, VF_DB_ROLE_CONNLIMIT_TRANSLATE, and stays at 4 while that is unset.
--
-- Nothing a reader sees changes by this file. Rights are added, none is taken.
-- Locks: none that a reader or a writer waits for. Run again, the file changes nothing.
--
-- rollback:
--   revoke select (street, geom, closed_at) on public.osm_addresses from viafrei_translate;
--   revoke select (name, name_norm, kind, geom, closed_at) on public.gazetteer_places from viafrei_translate;
--   revoke delete on public.translation_cache from viafrei_translate;
--   delete from schema_migrations where version = 442;

set local lock_timeout = '5s';

grant select (street, geom, closed_at) on public.osm_addresses to viafrei_translate;
grant select (name, name_norm, kind, geom, closed_at) on public.gazetteer_places to viafrei_translate;
grant delete on public.translation_cache to viafrei_translate;
