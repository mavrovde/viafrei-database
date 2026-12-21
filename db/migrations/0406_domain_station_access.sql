-- The station equipment and stop accessibility domains (viafrei-database#21,
-- for viafrei-ingestor#76):
--   domains.station_equipment         (public.station_equipment)
--   domains.station_equipment_state   (public.station_equipment_state)
--   domains.stop_accessibility        (public.station_accessibility, public.bfrk_stops)
--   domains.stop_accessibility_odbl   (public.stop_access_odbl)
--
-- Each table is in the domain shape of domains.speed_cameras: the system
-- columns, the owner key, the match, owner-open and gist indexes, row-level
-- security enabled and forced with the read and own-insert policies (and the
-- own-update policy on a state table), and the ingestor's grants (select,
-- insert, update on a state table; select, insert on a tick table). No _merged
-- view: no new view is made (owner ruling, readers query the tables; 0392
-- dropped the unread ones). No reader is granted anything. The old tables and
-- their data are not touched; switching the readers is part of each ingestor
-- cutover.
--
-- All four are state tables; none is a tick (public.station_equipment_ticks is
-- not in this issue and gets no twin here).
--
-- station_equipment: equipment_id -> external_id; kind, equipment_no,
-- stop_place_id, eva_no, station_name, description, info_url,
-- wheelchair_passable, source_publisher, provider_updated_at, last_seen_at
-- under their names; its eva, stop place and DHID indexes over the open rows.
-- The source_registered and stop_place_known checks named source feeds; a
-- source is registered for its domain now (ingestor.sources).
-- station_equipment_state: equipment_id -> external_id (the equipment's);
-- status, state, status_description, status_since, feed_ts, known_equipment,
-- source_publisher, provider_updated_at, last_seen_at; the inactive and
-- feed-seen indexes.
-- stop_accessibility: one table for the NeTEx assessments (element_kind
-- stop_place or quay, element_id -> external_id) and the stop surveys
-- (element_kind stop, dhid -> external_id and dhid). Every column of both under
-- its name, except bfrk_stops.name -> station_name; eva_nos (text[]) -> a JSON
-- array; platform_height_cm smallint -> integer; the counts are nullable (a
-- NeTEx row has none) and checked as before. The old checks kept, with
-- stop as a third element kind.
-- stop_accessibility_odbl: dhid -> external_id and dhid; every column under its
-- name, source_stop_ids (text[]) -> a JSON array.
-- Dropped as bookkeeping the domain shape replaces: source_feed, first_seen_at,
-- updated_at, created_at, source_run_id; the geography point -> geom.
--
-- rollback:
--   drop table domains.stop_accessibility_odbl, domains.stop_accessibility, domains.station_equipment_state, domains.station_equipment;
--   delete from schema_migrations where version = 406;

create table domains.station_equipment (
  id bigint generated always as identity,
  source_id text not null check (source_id ~ '^[a-z][a-z0-9_-]{2,62}$'),
  feed text not null default 'default',
  external_id text not null check (external_id <> ''),
  match_key text,
  observed_at timestamptz not null default clock_timestamp(),
  first_seen_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  geom geometry(Geometry, 4326),
  extras jsonb not null default '{}'::jsonb,
  kind text not null,
  equipment_no text,
  stop_place_id text,
  eva_no text,
  station_name text,
  description text,
  info_url text,
  wheelchair_passable boolean,
  source_publisher text,
  provider_updated_at timestamptz,
  last_seen_at timestamptz,
  primary key (id),
  constraint station_equipment_owner_key unique (source_id, feed, external_id),
  constraint station_equipment_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint station_equipment_kind_known check (kind in ('elevator', 'escalator', 'travelator')),
  constraint station_equipment_eva_digits check (eva_no is null or eva_no ~ '^[0-9]{6,8}$')
);

comment on table domains.station_equipment is 'Lifts, escalators and travelators at stations, one row per equipment and source (OpenStation NeTEx, KVB).';

create index station_equipment_match on domains.station_equipment (match_key) where closed_at is null;
create index station_equipment_owner_open on domains.station_equipment (source_id, feed) where closed_at is null;
create index station_equipment_geom on domains.station_equipment using gist (geom);
create index station_equipment_eva_open on domains.station_equipment (eva_no) where closed_at is null;
create index station_equipment_stop_place_open on domains.station_equipment (stop_place_id) where closed_at is null and stop_place_id is not null;
create index station_equipment_dhid_open on domains.station_equipment (substring(stop_place_id, '^(?:dhid:)?([a-z]{2}:[0-9]{5}:[0-9]+)')) where closed_at is null;

alter table domains.station_equipment enable row level security;
alter table domains.station_equipment force row level security;
create policy station_equipment_read on domains.station_equipment for select using (true);
create policy station_equipment_own_insert on domains.station_equipment for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'station_equipment'));
create policy station_equipment_own_update on domains.station_equipment for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.station_equipment to viafrei_ingestor;

create table domains.station_equipment_state (
  id bigint generated always as identity,
  source_id text not null check (source_id ~ '^[a-z][a-z0-9_-]{2,62}$'),
  feed text not null default 'default',
  external_id text not null check (external_id <> ''),
  match_key text,
  observed_at timestamptz not null default clock_timestamp(),
  first_seen_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  geom geometry(Geometry, 4326),
  extras jsonb not null default '{}'::jsonb,
  status text not null,
  state text not null,
  status_description text,
  status_since timestamptz not null,
  feed_ts timestamptz,
  known_equipment boolean not null,
  source_publisher text,
  provider_updated_at timestamptz,
  last_seen_at timestamptz,
  primary key (id),
  constraint station_equipment_state_owner_key unique (source_id, feed, external_id),
  constraint station_equipment_state_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint station_equipment_state_known check (state in ('active', 'inactive', 'unknown'))
);

comment on table domains.station_equipment_state is 'The current state of an equipment of domains.station_equipment, one row per equipment and source (OpenStation SIRI-FM, KVB): active, inactive or unknown, and since when.';

create index station_equipment_state_match on domains.station_equipment_state (match_key) where closed_at is null;
create index station_equipment_state_owner_open on domains.station_equipment_state (source_id, feed) where closed_at is null;
create index station_equipment_state_geom on domains.station_equipment_state using gist (geom);
create index station_equipment_state_inactive_open on domains.station_equipment_state (external_id) where state = 'inactive' and closed_at is null;
create index station_equipment_state_feed_seen on domains.station_equipment_state (source_id, feed, last_seen_at desc);

alter table domains.station_equipment_state enable row level security;
alter table domains.station_equipment_state force row level security;
create policy station_equipment_state_read on domains.station_equipment_state for select using (true);
create policy station_equipment_state_own_insert on domains.station_equipment_state for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'station_equipment_state'));
create policy station_equipment_state_own_update on domains.station_equipment_state for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.station_equipment_state to viafrei_ingestor;

create table domains.stop_accessibility (
  id bigint generated always as identity,
  source_id text not null check (source_id ~ '^[a-z][a-z0-9_-]{2,62}$'),
  feed text not null default 'default',
  external_id text not null check (external_id <> ''),
  match_key text,
  observed_at timestamptz not null default clock_timestamp(),
  first_seen_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  geom geometry(Geometry, 4326),
  extras jsonb not null default '{}'::jsonb,
  element_kind text not null,
  stop_place_id text,
  dhid text,
  stop_ref text,
  eva_no text,
  eva_nos jsonb not null default '[]'::jsonb,
  station_name text,
  municipality text,
  quay_type text,
  quay_name text,
  plate_code text,
  parent_quay_id text,
  platform_height_raw text,
  platform_height_cm integer,
  has_assessment boolean,
  mobility_impaired_access text,
  step_free_access text,
  wheelchair_access text,
  lift_free_access text,
  escalator_free_access text,
  stair_free_access text,
  ramp_free_access text,
  tactile_guidance text,
  audible_signals text,
  visual_signs text,
  guide_dog_access text,
  level_access_into_vehicle text,
  validated boolean,
  collected_by text,
  platforms integer,
  platforms_height_known integer,
  platform_height_min_cm numeric(5,1),
  platform_height_max_cm numeric(5,1),
  platforms_guidance integer,
  platforms_level_boarding integer,
  platforms_ramp_boarding integer,
  platforms_limited_boarding integer,
  platforms_no_step_free integer,
  lifts integer,
  lift_door_min_cm integer,
  lift_cabin_min_width_cm integer,
  lift_cabin_min_length_cm integer,
  ramps integer,
  ramp_max_slope_pct numeric(5,2),
  stairs integer,
  escalators integer,
  entrances integer,
  entrances_lift integer,
  step_free text,
  publisher_note text,
  source_publisher text,
  provider_updated_at timestamptz,
  last_seen_at timestamptz,
  primary key (id),
  constraint stop_accessibility_owner_key unique (source_id, feed, external_id),
  constraint stop_accessibility_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint stop_accessibility_kind_known check (element_kind in ('stop_place', 'quay', 'stop')),
  constraint stop_accessibility_eva_digits check (eva_no is null or eva_no ~ '^[0-9]{6,8}$'),
  constraint stop_accessibility_eva_nos_array check (jsonb_typeof(eva_nos) = 'array'),
  constraint stop_accessibility_height_credible check (platform_height_cm is null or platform_height_cm between 1 and 200),
  constraint stop_accessibility_quay_fields check (element_kind = 'quay' or (quay_type is null and plate_code is null and parent_quay_id is null and platform_height_raw is null)),
  constraint stop_accessibility_counts check (coalesce(platforms, 0) >= 0 and coalesce(platforms_height_known, 0) between 0 and coalesce(platforms, 0) and coalesce(platforms_guidance, 0) between 0 and coalesce(platforms, 0) and coalesce(lifts, 0) >= 0 and coalesce(ramps, 0) >= 0 and coalesce(stairs, 0) >= 0 and coalesce(escalators, 0) >= 0),
  constraint stop_accessibility_boarding check (coalesce(platforms_level_boarding, 0) >= 0 and coalesce(platforms_ramp_boarding, 0) >= 0 and coalesce(platforms_limited_boarding, 0) >= 0 and coalesce(platforms_no_step_free, 0) >= 0 and coalesce(platforms_level_boarding, 0) + coalesce(platforms_ramp_boarding, 0) + coalesce(platforms_limited_boarding, 0) + coalesce(platforms_no_step_free, 0) <= coalesce(platforms, 0)),
  constraint stop_accessibility_entrances check (coalesce(entrances, 0) >= 0 and coalesce(entrances_lift, 0) between 0 and coalesce(entrances, 0)),
  constraint stop_accessibility_step_free check (step_free is null or step_free in ('yes', 'partial'))
);

comment on table domains.stop_accessibility is 'Accessibility of stops, stop places and quays, one row per element and source: the OpenStation NeTEx assessments (stop_place, quay) and the BFRK, Dresden, Muenster and VBB stop surveys (stop).';

create index stop_accessibility_match on domains.stop_accessibility (match_key) where closed_at is null;
create index stop_accessibility_owner_open on domains.stop_accessibility (source_id, feed) where closed_at is null;
create index stop_accessibility_geom on domains.stop_accessibility using gist (geom);
create index stop_accessibility_dhid_open on domains.stop_accessibility (dhid) where closed_at is null;
create index stop_accessibility_stop_place_open on domains.stop_accessibility (stop_place_id) where closed_at is null and stop_place_id is not null;

alter table domains.stop_accessibility enable row level security;
alter table domains.stop_accessibility force row level security;
create policy stop_accessibility_read on domains.stop_accessibility for select using (true);
create policy stop_accessibility_own_insert on domains.stop_accessibility for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'stop_accessibility'));
create policy stop_accessibility_own_update on domains.stop_accessibility for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.stop_accessibility to viafrei_ingestor;

create table domains.stop_accessibility_odbl (
  id bigint generated always as identity,
  source_id text not null check (source_id ~ '^[a-z][a-z0-9_-]{2,62}$'),
  feed text not null default 'default',
  external_id text not null check (external_id <> ''),
  match_key text,
  observed_at timestamptz not null default clock_timestamp(),
  first_seen_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  geom geometry(Geometry, 4326),
  extras jsonb not null default '{}'::jsonb,
  dhid text not null,
  source_stop_ids jsonb not null default '[]'::jsonb,
  name text not null,
  quays integer not null default 0,
  quays_rail integer not null default 0,
  quays_height_known integer not null default 0,
  quay_height_min_cm numeric(6,1),
  quay_height_max_cm numeric(6,1),
  quays_high_kerb integer not null default 0,
  quays_tactile integer not null default 0,
  quays_portable_ramp integer not null default 0,
  quays_platform_lift integer not null default 0,
  lifts integer not null default 0,
  lift_cabin_min_width_cm integer,
  lift_cabin_min_length_cm integer,
  ramps integer not null default 0,
  ramp_max_slope_pct numeric(5,1),
  stairs integer not null default 0,
  escalators integer not null default 0,
  published_at timestamptz,
  source_publisher text,
  provider_updated_at timestamptz,
  last_seen_at timestamptz,
  primary key (id),
  constraint stop_accessibility_odbl_owner_key unique (source_id, feed, external_id),
  constraint stop_accessibility_odbl_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint stop_accessibility_odbl_source_stop_ids_array check (jsonb_typeof(source_stop_ids) = 'array'),
  constraint stop_accessibility_odbl_counts check (quays >= 0 and quays_rail between 0 and quays and quays_height_known between 0 and quays and quays_high_kerb between 0 and quays and quays_tactile between 0 and quays and quays_portable_ramp between 0 and quays and quays_platform_lift between 0 and quays and lifts >= 0 and ramps >= 0 and stairs >= 0 and escalators >= 0)
);

comment on table domains.stop_accessibility_odbl is 'Accessibility of stops published under ODbL (VDV 462, TU Chemnitz), one row per stop and source: a share-alike database of its own, never mixed with domains.stop_accessibility.';

create index stop_accessibility_odbl_match on domains.stop_accessibility_odbl (match_key) where closed_at is null;
create index stop_accessibility_odbl_owner_open on domains.stop_accessibility_odbl (source_id, feed) where closed_at is null;
create index stop_accessibility_odbl_geom on domains.stop_accessibility_odbl using gist (geom);
create index stop_accessibility_odbl_dhid_open on domains.stop_accessibility_odbl (dhid) where closed_at is null;

alter table domains.stop_accessibility_odbl enable row level security;
alter table domains.stop_accessibility_odbl force row level security;
create policy stop_accessibility_odbl_read on domains.stop_accessibility_odbl for select using (true);
create policy stop_accessibility_odbl_own_insert on domains.stop_accessibility_odbl for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'stop_accessibility_odbl'));
create policy stop_accessibility_odbl_own_update on domains.stop_accessibility_odbl for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.stop_accessibility_odbl to viafrei_ingestor;
