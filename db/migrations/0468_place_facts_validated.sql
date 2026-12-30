-- The checks of 0462 to 0467 are validated: the rows from before them are read once against them. Apart from
-- those files, so that nobody waits for that read.
--
-- Locks: SHARE UPDATE EXCLUSIVE on each table until the commit; no reader and no writer of rows waits for it. It
-- does not go beside a VACUUM, an ANALYZE or a REINDEX of one of the tables: past lock_timeout the file fails and is run
-- again. An autovacuum gives way. public.osm_pois is read last, for it is by far the largest.
--
-- rollback: nothing to take back; a validated check does what one that is not does.
--   delete from schema_migrations where version = 468;

set local lock_timeout = '5s';

alter table public.parking_facilities
  validate constraint parking_facilities_wheelchair_known, validate constraint parking_facilities_facts_form, validate constraint parking_facilities_facts_not_blank;
alter table public.parking_facilities_bysa
  validate constraint parking_facilities_bysa_wheelchair_known, validate constraint parking_facilities_bysa_facts_form, validate constraint parking_facilities_bysa_facts_not_blank;
alter table public.parking_facilities_odbl
  validate constraint parking_facilities_odbl_wheelchair_known, validate constraint parking_facilities_odbl_facts_form, validate constraint parking_facilities_odbl_facts_not_blank;
alter table public.parking_facilities_sid
  validate constraint parking_facilities_sid_wheelchair_known, validate constraint parking_facilities_sid_facts_form, validate constraint parking_facilities_sid_facts_not_blank;
alter table public.charging_sites
  validate constraint charging_sites_wheelchair_known, validate constraint charging_sites_facts_form, validate constraint charging_sites_facts_not_blank;
alter table public.osm_pois
  validate constraint osm_pois_name_unless_car_park, validate constraint osm_pois_wheelchair_known, validate constraint osm_pois_facts_form, validate constraint osm_pois_facts_not_blank;
