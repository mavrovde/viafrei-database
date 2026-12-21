-- viafrei-ingestor keeps the OpenStreetMap geocoding tables current (going home 2b, viafrei-ingestor #120): its
-- osm-replication unit applies Geofabrik's daily diffs per Land to public.osm_addresses and public.osm_pois and
-- advances public.osm_replication_state, and its speed-camera reload writes public.osm_speed_cameras. Until now
-- only the platform's role wrote them (osm-load, osm-refresh).
--
-- What.
--   - SELECT, INSERT and UPDATE on osm_addresses, osm_pois and osm_replication_state to viafrei_ingestor. A diff
--     upserts an object and closes a deleted one (closed_at), so no DELETE: a row is never removed, it is closed.
--     The identity columns (id) need no sequence grant: an identity is numbered by its table, not by a privilege.
--   - SELECT, INSERT, UPDATE and DELETE on osm_speed_cameras to viafrei_ingestor: the reload replaces a small
--     set (about 5,200 rows) in one transaction.
--   - Nothing else: no column, no table of another domain, no grant to any other role.
--
-- ODbL: these tables are inside the share-alike boundary (0046 DECISION 2 keeps osm_replication_state outside it).
-- A grant moves no data across it: the writer changes, the tables and their readers do not.
grant select, insert, update on public.osm_addresses, public.osm_pois, public.osm_replication_state to viafrei_ingestor;
grant select, insert, update, delete on public.osm_speed_cameras to viafrei_ingestor;
