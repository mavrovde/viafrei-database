-- Every place of public.osm_pois may have no name, not a car park alone (0462). A cash machine, a letter box or a
-- playground seldom has one, and people use it all the same: what it is called then (its kind with its bank, operator or
-- brand, or that nothing more is known) is for the reader to say.
--
-- name stays empty for such a row: the operator is not a name and is never written there. The check
-- osm_pois_name_unless_car_park goes, and osm_pois_name_whole_or_empty asks for the form alone: name and name_norm are
-- both set or both empty. osm_pois_name_not_blank stays. A reader that takes a name for granted has to change before the
-- first such row is written; this file writes none.
--
-- No index and no column. The indexes over name_norm hold an entry for a row without a name, but no words of it: they
-- grow with such rows and find none of them.
--
-- Locks: ACCESS EXCLUSIVE on osm_pois alone, until the commit, for changes of the catalogue: the check is added
-- NOT VALID (0470 validates it), no row is read or written. While the file waits for the lock, every reader that comes
-- after it waits too, so it waits 200 ms at most, then fails holding nothing. The deploy and serve run it again; a run
-- from the command line makes one attempt and needs DB_MIGRATE_LOCK_ATTEMPTS=10. An autovacuum of the table gives way
-- to it (deadlock_timeout). What must not run beside it: an import of OpenStreetMap, a backup, a reindex.
-- Applied again, it changes nothing but the check, which 0470 then has to validate anew.
--
-- rollback: 0470 first. In this order, or a Land is lost:
-- 1. The configuration goes back to places with a name only, and is in use. A program that still writes another place
-- without a name is refused, and with that row the whole Land it is writing.
-- 2. The places without a name are deleted, but for car parks: they can be millions, so in portions, each its own
-- transaction (the statement below again and again, until it deletes none), then VACUUM. In one piece it would be one long
-- transaction and leave the table bloated.
-- 3. The check of 0462 comes back, and is validated in a transaction of its own.
-- The deleted places come back with the next FULL read of each Land alone, which can be weeks away.
--   begin;
--   delete from public.osm_pois where id in (select id from public.osm_pois where name is null and not (category = 'amenity' and category_value = 'parking') limit 50000);
--   commit;
--   vacuum (analyze) public.osm_pois;
--   begin; set local lock_timeout = '200ms';
--   alter table public.osm_pois drop constraint if exists osm_pois_name_whole_or_empty, drop constraint if exists osm_pois_name_unless_car_park, add constraint osm_pois_name_unless_car_park check ((name is not null and name_norm is not null) or (name is null and name_norm is null and category = 'amenity' and category_value = 'parking')) not valid;
--   comment on column public.osm_pois.name is 'The name as mapped. Empty for a car park without a name and for nothing else; what such a place is called is for the reader to say.';
--   comment on column contract.poi.name is 'The name as mapped. Can be empty from 0462 on, for a car park (amenity, parking) alone: a reader has to expect it.';
--   comment on table public.osm_pois is 'Points of interest from OpenStreetMap: offices, shops, amenities, clinics, hotels, leisure and industrial sites, each with a name but for car parks, which may have none (0462). ODbL 1.0, share-alike: this table and osm_addresses are the ODbL side of the boundary and nothing joins either to a table carrying another licence. A lexical check over the workers'' statements enforces it.';
--   delete from schema_migrations where version = 469;
--   commit;
--   alter table public.osm_pois validate constraint osm_pois_name_unless_car_park;

set local lock_timeout = '200ms';
set local deadlock_timeout = '50ms';

alter table public.osm_pois
  drop constraint if exists osm_pois_name_unless_car_park,
  drop constraint if exists osm_pois_name_whole_or_empty,
  add constraint osm_pois_name_whole_or_empty check ((name is null) = (name_norm is null)) not valid;

comment on column public.osm_pois.name is 'The name as mapped. Empty for a place without a name of its own, whatever its kind; the operator or the brand is never written here, and what such a place is called is for the reader to say.';
comment on column contract.poi.name is 'The name as mapped. Can be empty for a place of any kind from 0469 on (from 0462 on for a car park): a reader has to expect it.';
comment on table public.osm_pois is 'Points of interest from OpenStreetMap: offices, shops, amenities, clinics, hotels, leisure and industrial sites, with or without a name of their own (0469). ODbL 1.0, share-alike: this table and osm_addresses are the ODbL side of the boundary and nothing joins either to a table carrying another licence. A lexical check over the workers'' statements enforces it.';
