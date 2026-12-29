-- Counted vehicles and shared vehicles of any registered feed: three checks that named their
-- feeds go, and a foreign key to the register public.feed_catalog takes their place. A new
-- source of these tables needs no release of this schema any more.
--
--   traffic_count_latest     traffic_count_latest_feed_registered     one feed by name
--   traffic_count_profiles   traffic_count_profiles_feed_registered   one feed by name
--   gbfs_vehicles            gbfs_vehicles_source_known               two feeds by name
--
-- What the checks were for stays: no row without a licence. feed_catalog.licence_id is not
-- null, a source of the ingestor writes its row there, with its credit, before its first
-- read (ingestor.register_source, 0422), and a feed that has rows can no longer be deleted
-- from the register or renamed there. What the key does not ask is whether everybody may see
-- the feed. That is asked where the reader enters: a count hangs on its site and a vehicle
-- on its system, and traffic_count_sites_shown (0423) and gbfs_systems_shown (0429) refuse a
-- site or an admitted system of a feed whose facts do not allow it. And a source writes rows
-- of its own feed alone (0450).
--
-- Nothing a reader sees changes. The cost is one look into the register per inserted row.
--
-- Not here, for they keep no source out: the names the triggers of ingestor.guard_shown and
-- ingestor.guard_shown_kept carry, and ingestor.target_tables.known_feeds. They let in feeds
-- that had rows before facts were asked for; any other feed passes by its facts.
--
-- Locks, until the commit: SHARE ROW EXCLUSIVE on feed_catalog (its writers wait, no reader),
-- then ACCESS EXCLUSIVE on the three tables, for the time it takes to read them once: some
-- ten thousand rows. Past lock_timeout the file fails holding nothing and is run again.
-- It fails, changing nothing, when a row's feed is not in the register. Applied again, it
-- changes nothing.
--
-- On the way back a check refuses to return while a feed it does not name has rows: delete
-- those rows first, or leave the check out.
--
-- rollback:
--   begin; set local lock_timeout = '1500ms';
--   alter table public.traffic_count_latest drop constraint if exists traffic_count_latest_source_feed_fkey, add constraint traffic_count_latest_feed_registered check (source_feed = 'hh_verkehrszaehlung');
--   alter table public.traffic_count_profiles drop constraint if exists traffic_count_profiles_source_feed_fkey, add constraint traffic_count_profiles_feed_registered check (source_feed = 'berlin_verkehrsdetektion');
--   alter table public.gbfs_vehicles drop constraint if exists gbfs_vehicles_source_feed_fkey, add constraint gbfs_vehicles_source_known check (source_feed in ('gbfs_nextbike', 'gbfs_donkey'));
--   delete from schema_migrations where version = 459;
--   commit;

set local lock_timeout = '1500ms';

lock table public.feed_catalog in share row exclusive mode;
lock table public.traffic_count_latest, public.traffic_count_profiles, public.gbfs_vehicles in access exclusive mode;

alter table public.traffic_count_latest
  drop constraint if exists traffic_count_latest_feed_registered,
  drop constraint if exists traffic_count_latest_source_feed_fkey,
  add constraint traffic_count_latest_source_feed_fkey foreign key (source_feed) references public.feed_catalog (feed_key);
alter table public.traffic_count_profiles
  drop constraint if exists traffic_count_profiles_feed_registered,
  drop constraint if exists traffic_count_profiles_source_feed_fkey,
  add constraint traffic_count_profiles_source_feed_fkey foreign key (source_feed) references public.feed_catalog (feed_key);
alter table public.gbfs_vehicles
  drop constraint if exists gbfs_vehicles_source_known,
  drop constraint if exists gbfs_vehicles_source_feed_fkey,
  add constraint gbfs_vehicles_source_feed_fkey foreign key (source_feed) references public.feed_catalog (feed_key);
