-- A new kind of place needs no migration. public.road_context_features and
-- domains.road_context_features listed the ten kinds of today in a check; it now asks
-- for the form of a kind alone. The rule on variants stays as it is for the ten kinds it
-- names; a variant of any other kind has a form and no list.
--
-- Nothing a reader sees changes: today's readers ask for the kinds they know by name. A
-- new kind is shown by a reader that takes its names, in the reader's language, from
-- the facts of the row's own source (0428).
--
-- Locks: ACCESS EXCLUSIVE on both tables until the commit; no row is read, for the
-- checks are added NOT VALID and 0426 validates them. Every row passes: the new checks
-- take all the old ones took. lock_timeout ends a wait after 5 s and the migrator tries
-- again.
--
-- rollback: in one transaction:
--   set local lock_timeout = '5s';
--   alter table public.road_context_features drop constraint road_context_kind_known, drop constraint road_context_variant_known;
--   alter table domains.road_context_features drop constraint road_context_features_kind, drop constraint road_context_features_variant;
--   add the first two as db/baseline/0293_baseline.sql writes them, the other two as 0301 does;
--   comment on column public.road_context_features.kind is null;
--   delete from schema_migrations where version = 425;
-- The old checks refuse to come back while a table holds a row of a new kind.

set local lock_timeout = '5s';

alter table public.road_context_features
  drop constraint if exists road_context_kind_known,
  drop constraint if exists road_context_variant_known,
  add constraint road_context_kind_known check (kind ~ '^[a-z][a-z0-9_]{1,62}$') not valid,
  add constraint road_context_variant_known check (
         (kind = 'border_crossing' and variant in ('motorway', 'federal', 'state', 'district', 'ferry', 'other'))
      or (kind = 'traffic_signal' and variant in ('acoustic', 'plain'))
      or (kind = 'winter_service' and variant in ('priority_1', 'priority_2', 'priority_3', 'unranked'))
      or (kind = 'pedestrian_zone_access' and variant in ('pedestrian_zone', 'no_motor_vehicles', 'no_entry', 'no_cycling', 'sign_not_listed'))
      or (kind = 'detour' and variant in ('motor_vehicles', 'lorries', 'cars', 'cycles', 'all_traffic', 'other'))
      or (kind = 'loading_zone' and variant in ('load_deliver', 'load_deliver_work', 'alternating', 'other'))
      or (kind = 'coach_parking' and variant in ('parking', 'stop_only'))
      or (kind = 'motorway_detour' and variant = 'signed')
      or (kind = 'street_parking' and variant in ('ticket', 'disc', 'unmanaged', 'disabled', 'ev_charging', 'loading', 'sharing', 'disabled_personal', 'restricted_stopping', 'no_stopping', 'unresolved', 'other'))
      or (kind = 'signal_installation' and variant in ('junction', 'pedestrian_crossing', 'other'))
      or (kind not in ('border_crossing', 'traffic_signal', 'winter_service', 'pedestrian_zone_access', 'detour', 'loading_zone', 'coach_parking', 'motorway_detour', 'street_parking', 'signal_installation')
          and variant ~ '^[a-z][a-z0-9_]{1,62}$')) not valid;

alter table domains.road_context_features
  drop constraint if exists road_context_features_kind,
  drop constraint if exists road_context_features_variant,
  add constraint road_context_features_kind check (kind ~ '^[a-z][a-z0-9_]{1,62}$') not valid,
  add constraint road_context_features_variant check (
         (kind = 'border_crossing' and variant in ('motorway', 'federal', 'state', 'district', 'ferry', 'other'))
      or (kind = 'traffic_signal' and variant in ('acoustic', 'plain'))
      or (kind = 'winter_service' and variant in ('priority_1', 'priority_2', 'priority_3', 'unranked'))
      or (kind = 'pedestrian_zone_access' and variant in ('pedestrian_zone', 'no_motor_vehicles', 'no_entry', 'no_cycling', 'sign_not_listed'))
      or (kind = 'detour' and variant in ('motor_vehicles', 'lorries', 'cars', 'cycles', 'all_traffic', 'other'))
      or (kind = 'loading_zone' and variant in ('load_deliver', 'load_deliver_work', 'alternating', 'other'))
      or (kind = 'coach_parking' and variant in ('parking', 'stop_only'))
      or (kind = 'motorway_detour' and variant = 'signed')
      or (kind = 'street_parking' and variant in ('ticket', 'disc', 'unmanaged', 'disabled', 'ev_charging', 'loading', 'sharing', 'disabled_personal', 'restricted_stopping', 'no_stopping', 'unresolved', 'other'))
      or (kind = 'signal_installation' and variant in ('junction', 'pedestrian_crossing', 'other'))
      or (kind not in ('border_crossing', 'traffic_signal', 'winter_service', 'pedestrian_zone_access', 'detour', 'loading_zone', 'coach_parking', 'motorway_detour', 'street_parking', 'signal_installation')
          and variant ~ '^[a-z][a-z0-9_]{1,62}$')) not valid;

comment on column public.road_context_features.kind is 'What the place is: a word of a fixed form, no list (0425). A reader shows the kinds it knows, and another one by the names the facts of its source give it (public.source_facts, facts.kinds).';
