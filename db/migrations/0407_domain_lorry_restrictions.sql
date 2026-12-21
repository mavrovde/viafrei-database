-- The lorry restriction domains (viafrei-database#23, for
-- viafrei-ingestor#68):
--   domains.lorry_restrictions        (public.lorry_ivm, the sign layer: DL-DE BY 2.0)
--   domains.lorry_restrictions_odbl   (public.lorry_sevas and public.lorry_ivm's priority network: OpenStreetMap geometry, ODbL)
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
-- Both are state tables. feature_key -> external_id; layer, publisher_id,
-- group_id, road, road_raw, land, street, municipality, district, kind, sign,
-- value, unit, published_text, times, days, one_way, category, direction,
-- length_m, network_state, ordinance, version_date, source_publisher,
-- provider_updated_at under their names; exceptions (text[]) -> a JSON array;
-- geom geography(Geometry) not null -> geom with a not-null check, and the
-- geography GiST index over the open rows the radius read uses. Dropped: raw
-- (no reader reads it; extras holds what a writer keeps), id, source_feed,
-- first_seen_at, updated_at, created_at, source_run_id. The layer-per-feed
-- check of lorry_ivm becomes the source's registration for its domain.
--
-- rollback:
--   drop table domains.lorry_restrictions_odbl, domains.lorry_restrictions;
--   delete from schema_migrations where version = 407;

create table domains.lorry_restrictions (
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
  layer text not null,
  publisher_id text,
  group_id text,
  road text,
  road_raw text,
  land text,
  street text,
  municipality text,
  district text,
  kind text,
  sign text,
  value numeric(8,2),
  unit text,
  published_text text,
  exceptions jsonb not null default '[]'::jsonb,
  times text,
  days text,
  one_way boolean,
  category text,
  direction text,
  length_m numeric(10,1),
  network_state text,
  ordinance text,
  version_date date,
  source_publisher text,
  provider_updated_at timestamptz,
  primary key (id),
  constraint lorry_restrictions_owner_key unique (source_id, feed, external_id),
  constraint lorry_restrictions_geom_present check (geom is not null),
  constraint lorry_restrictions_layer check (layer in ('restriction', 'priority_route')),
  constraint lorry_restrictions_exceptions_array check (jsonb_typeof(exceptions) = 'array')
);

comment on table domains.lorry_restrictions is 'Lorry restrictions and priority networks, one row per feature and source: bans, weight, height and width limits and the routes lorries are led on (the IVM sign layer, DL-DE BY 2.0). OpenStreetMap-based publishers have a table of their own.';

create index lorry_restrictions_match on domains.lorry_restrictions (match_key) where closed_at is null;
create index lorry_restrictions_owner_open on domains.lorry_restrictions (source_id, feed) where closed_at is null;
create index lorry_restrictions_geom on domains.lorry_restrictions using gist (geom);
create index lorry_restrictions_geography_open on domains.lorry_restrictions using gist ((geom::geography)) where closed_at is null;

alter table domains.lorry_restrictions enable row level security;
alter table domains.lorry_restrictions force row level security;
create policy lorry_restrictions_read on domains.lorry_restrictions for select using (true);
create policy lorry_restrictions_own_insert on domains.lorry_restrictions for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'lorry_restrictions'));
create policy lorry_restrictions_own_update on domains.lorry_restrictions for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.lorry_restrictions to viafrei_ingestor;

create table domains.lorry_restrictions_odbl (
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
  layer text not null,
  publisher_id text,
  group_id text,
  road text,
  road_raw text,
  land text,
  street text,
  municipality text,
  district text,
  kind text,
  sign text,
  value numeric(8,2),
  unit text,
  published_text text,
  exceptions jsonb not null default '[]'::jsonb,
  times text,
  days text,
  one_way boolean,
  category text,
  direction text,
  length_m numeric(10,1),
  network_state text,
  ordinance text,
  version_date date,
  source_publisher text,
  provider_updated_at timestamptz,
  primary key (id),
  constraint lorry_restrictions_odbl_owner_key unique (source_id, feed, external_id),
  constraint lorry_restrictions_odbl_geom_present check (geom is not null),
  constraint lorry_restrictions_odbl_layer check (layer in ('restriction', 'priority_route')),
  constraint lorry_restrictions_odbl_exceptions_array check (jsonb_typeof(exceptions) = 'array')
);

comment on table domains.lorry_restrictions_odbl is 'Lorry restrictions and priority networks on OpenStreetMap geometry, published under ODbL (SEVAS NRW, the IVM Rhein-Main priority network), one row per feature and source: a share-alike database of its own, never mixed with domains.lorry_restrictions.';

create index lorry_restrictions_odbl_match on domains.lorry_restrictions_odbl (match_key) where closed_at is null;
create index lorry_restrictions_odbl_owner_open on domains.lorry_restrictions_odbl (source_id, feed) where closed_at is null;
create index lorry_restrictions_odbl_geom on domains.lorry_restrictions_odbl using gist (geom);
create index lorry_restrictions_odbl_geography_open on domains.lorry_restrictions_odbl using gist ((geom::geography)) where closed_at is null;

alter table domains.lorry_restrictions_odbl enable row level security;
alter table domains.lorry_restrictions_odbl force row level security;
create policy lorry_restrictions_odbl_read on domains.lorry_restrictions_odbl for select using (true);
create policy lorry_restrictions_odbl_own_insert on domains.lorry_restrictions_odbl for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'lorry_restrictions_odbl'));
create policy lorry_restrictions_odbl_own_update on domains.lorry_restrictions_odbl for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.lorry_restrictions_odbl to viafrei_ingestor;
