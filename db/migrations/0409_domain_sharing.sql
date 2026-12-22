-- The sharing domains, GBFS (viafrei-database#25, for viafrei-ingestor#66):
--   domains.sharing_systems   (public.gbfs_systems)
--   domains.sharing_stations  (public.gbfs_stations)
--   domains.sharing_vehicles  (public.gbfs_vehicles)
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
-- All three are state tables. sharing_vehicles keeps NO history. A row is a
-- slot, not a vehicle: seq is the vehicle's position in the system's feed
-- (GBFS rotates vehicle ids, so no column names a vehicle across runs). Each
-- run upserts the slot with whatever vehicle stands in it now and closes a
-- slot the feed no longer fills; as its old twin, which was replaced on every
-- run.
-- sharing_systems: system_id -> external_id; name, operator, gbfs_version,
-- license_id, admitted, refused_reason, licence_basis, licence_read_at, ttl_s,
-- status_seen_at, vehicles_seen_at, source_publisher, provider_updated_at,
-- last_seen_at under their names, and the licence checks kept. publisher and
-- its source_is_publisher check become the source's registration.
-- sharing_stations: external_id = <system_id>:<station_id> (checked);
-- system_id, station_id, name, capacity, is_virtual; the point is required.
-- sharing_vehicles: external_id = <system_id>:<seq> (checked); system_id, seq,
-- form_factor, propulsion, range_m; the point is required; observed_at is the
-- system column.
-- Dropped as bookkeeping: source_feed, first_seen_at, updated_at, created_at,
-- source_run_id.
--
-- rollback:
--   drop table domains.sharing_vehicles, domains.sharing_stations, domains.sharing_systems;
--   delete from schema_migrations where version = 409;

create table domains.sharing_systems (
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
  name text,
  operator text,
  gbfs_version text,
  license_id text,
  admitted boolean not null,
  refused_reason text,
  licence_basis text,
  licence_read_at timestamptz not null,
  ttl_s integer,
  status_seen_at timestamptz,
  vehicles_seen_at timestamptz,
  source_publisher text,
  provider_updated_at timestamptz,
  last_seen_at timestamptz,
  primary key (id),
  constraint sharing_systems_owner_key unique (source_id, feed, external_id),
  constraint sharing_systems_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint sharing_systems_admitted_licence check (not admitted or coalesce(license_id = 'CC0-1.0', false) or (license_id is null and licence_basis = 'gbfs_3_default' and coalesce(gbfs_version ~ '^3\.[0-9]{1,2}$', false))),
  constraint sharing_systems_basis_iff_admitted check (admitted = (licence_basis is not null)),
  constraint sharing_systems_licence_basis_known check (licence_basis is null or licence_basis in ('stated', 'gbfs_3_default')),
  constraint sharing_systems_refusal_reasoned check (admitted or refused_reason is not null),
  constraint sharing_systems_ttl check (ttl_s is null or ttl_s >= 0)
);

comment on table domains.sharing_systems is 'Bike and scooter sharing systems (GBFS: nextbike, Donkey Republic), one row per system and source, with the licence that admits or refuses it.';

create index sharing_systems_match on domains.sharing_systems (match_key) where closed_at is null;
create index sharing_systems_owner_open on domains.sharing_systems (source_id, feed) where closed_at is null;
create index sharing_systems_geom on domains.sharing_systems using gist (geom);

alter table domains.sharing_systems enable row level security;
alter table domains.sharing_systems force row level security;
create policy sharing_systems_read on domains.sharing_systems for select using (true);
create policy sharing_systems_own_insert on domains.sharing_systems for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'sharing_systems'));
create policy sharing_systems_own_update on domains.sharing_systems for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.sharing_systems to viafrei_ingestor;

create table domains.sharing_stations (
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
  system_id text not null,
  station_id text not null,
  name text,
  capacity integer,
  is_virtual boolean,
  source_publisher text,
  provider_updated_at timestamptz,
  last_seen_at timestamptz,
  primary key (id),
  constraint sharing_stations_owner_key unique (source_id, feed, external_id),
  constraint sharing_stations_geom_point check (geom is not null and GeometryType(geom) = 'POINT'),
  constraint sharing_stations_capacity check (capacity is null or capacity >= 0),
  constraint sharing_stations_external_id check (external_id = system_id || ':' || station_id)
);

comment on table domains.sharing_stations is 'Docking stations of a system of domains.sharing_systems, one row per station and source; external_id is <system_id>:<station_id>.';

create index sharing_stations_match on domains.sharing_stations (match_key) where closed_at is null;
create index sharing_stations_owner_open on domains.sharing_stations (source_id, feed) where closed_at is null;
create index sharing_stations_geom on domains.sharing_stations using gist (geom);
create index sharing_stations_system_open on domains.sharing_stations (system_id) where closed_at is null;

alter table domains.sharing_stations enable row level security;
alter table domains.sharing_stations force row level security;
create policy sharing_stations_read on domains.sharing_stations for select using (true);
create policy sharing_stations_own_insert on domains.sharing_stations for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'sharing_stations'));
create policy sharing_stations_own_update on domains.sharing_stations for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.sharing_stations to viafrei_ingestor;

create table domains.sharing_vehicles (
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
  system_id text not null,
  seq integer not null,
  form_factor text,
  propulsion text,
  range_m integer,
  source_publisher text,
  provider_updated_at timestamptz,
  primary key (id),
  constraint sharing_vehicles_owner_key unique (source_id, feed, external_id),
  constraint sharing_vehicles_geom_point check (geom is not null and GeometryType(geom) = 'POINT'),
  constraint sharing_vehicles_range check (range_m is null or range_m >= 0),
  constraint sharing_vehicles_seq check (seq >= 0),
  constraint sharing_vehicles_external_id check (external_id = system_id || ':' || seq::text)
);

comment on table domains.sharing_vehicles is 'Free-floating vehicles of a system of domains.sharing_systems where they stand now, one row per slot (seq, the position in the system''s feed, not a vehicle: GBFS rotates vehicle ids) and source, holding the vehicle in that slot now; no history is kept, a slot the feed no longer fills is closed. external_id is <system_id>:<seq>.';

create index sharing_vehicles_match on domains.sharing_vehicles (match_key) where closed_at is null;
create index sharing_vehicles_owner_open on domains.sharing_vehicles (source_id, feed) where closed_at is null;
create index sharing_vehicles_geom on domains.sharing_vehicles using gist (geom);
create index sharing_vehicles_system_open on domains.sharing_vehicles (system_id) where closed_at is null;

alter table domains.sharing_vehicles enable row level security;
alter table domains.sharing_vehicles force row level security;
create policy sharing_vehicles_read on domains.sharing_vehicles for select using (true);
create policy sharing_vehicles_own_insert on domains.sharing_vehicles for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'sharing_vehicles'));
create policy sharing_vehicles_own_update on domains.sharing_vehicles for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.sharing_vehicles to viafrei_ingestor;
