-- api_reader reads the map streets and the towns' websites.
--
-- viafrei-api serves the site's map streets (the street lines drawn under the
-- marks of the motorway, place and exit maps) and the town website of each
-- place in the cities card along a motorway, as viafrei_digest renders them
-- today. It needs four relations, each granted SELECT whole:
--
--   osm_streets           the OpenStreetMap street lines (ODbL), one row per
--                         way, by class;
--   osm_street_tiles      the high-detail drawing: the open streets of class
--                         2 and up collected per one-kilometre tile (a materialized
--                         view over osm_streets);
--   osm_street_tiles_lo   the low-detail drawing: classes 2 to 4 per ten-kilometre
--                         tile (a materialized view over osm_streets);
--   place_websites        the official website of each Gemeinde, by AGS, from
--                         Wikidata.
--
-- Who may receive these rows through the API (the street drawing is an ODbL
-- extract; the websites come from Wikidata) is the API's own rule per key;
-- this file only lets api_reader read them. No other role gains anything.
--
-- A GRANT takes no lock that blocks a reader or a writer of the table, and
-- REFRESH MATERIALIZED VIEW keeps a view's grants. Re-applied, its ledger row
-- deleted, it is a no-op.
--
-- rollback:
--   revoke select on public.osm_streets, public.osm_street_tiles, public.osm_street_tiles_lo, public.place_websites from api_reader;
--   delete from schema_migrations where version = 371;

set local lock_timeout = '5s';

grant select on public.osm_streets, public.osm_street_tiles, public.osm_street_tiles_lo to api_reader;
grant select on public.place_websites to api_reader;
