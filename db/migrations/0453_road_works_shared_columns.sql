-- domains.road_works gets the four columns that hh_roadworks and opendata_roadworks have, readers use, and it lacks: the first
-- step of the move of the city road works into the table of their domain (issue #269).
--
--   road_number          the road, where the publisher names its number (opendata_roadworks.road_number);
--   cause                why the work is done, apart from what it does to the traffic (hh_roadworks.cause; its scope is description);
--   source_publisher     who publishes the source;
--   provider_updated_at  when the publisher last changed the work: readers show it as its date.
--
-- Everything else has its place: site_id is external_id, detail_text and scope are description, released is answerable, starts_on and ends_on are
-- starts_at and ends_at with day_precision, props is extras. hotspot and planned_layer, which no reader asks for, go into extras.
--
-- All four may be null; no row, right, index or view changes. The readers and the feeds move later, each on its own.
--
-- Locks until the commit: a brief ACCESS EXCLUSIVE on domains.road_works; no row is written anew. lock_timeout ends the wait after 5 s, and the
-- migrator tries again. Applied again, the file changes nothing.
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   alter table domains.road_works drop column road_number, drop column cause, drop column source_publisher, drop column provider_updated_at;
--   delete from schema_migrations where version = 453;
--   commit;

set local lock_timeout = '5s';

alter table domains.road_works
  add column if not exists road_number text,
  add column if not exists cause text,
  add column if not exists source_publisher text,
  add column if not exists provider_updated_at timestamptz;

comment on column domains.road_works.road_number is 'The number of the road, where the publisher names it (0453).';
comment on column domains.road_works.cause is 'Why the work is done, in the publisher''s words, where they are apart from the description (0453).';
comment on column domains.road_works.source_publisher is 'Who publishes the source (0453).';
comment on column domains.road_works.provider_updated_at is 'When the publisher last changed the work, where it says so (0453).';
