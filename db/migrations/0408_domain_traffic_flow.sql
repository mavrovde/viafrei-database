-- The traffic flow and count domains (viafrei-database#24, for
-- viafrei-ingestor#67, #69 and #70):
--   domains.traffic_sites           (public.los_sites, public.los_lane_sites, public.traffic_count_sites)
--   domains.traffic_state           (public.los_state, public.los_lane_state)
--   domains.traffic_count_ticks     (public.traffic_count_ticks, public.traffic_count_latest)
--   domains.traffic_count_profiles  (public.traffic_count_profiles)
--   domains.bus_load                (public.mvv_bus_load)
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
-- One site and one state table serve LOS and counts: traffic_sites.kind is los
-- (a section, site_id -> external_id), los_lane (lane_id -> external_id,
-- site_id -> parent_site_id, lane) or count (site_key -> external_id,
-- location_key, section_key, scope, name, direction, vehicles_stream,
-- heavy_stream); section, carriageway, road, road_rule, version and
-- confidentiality under their names, and the old checks kept per kind.
-- traffic_state: los or los_lane, site or lane id -> external_id, site_id ->
-- parent_site_id for a lane; status, measured_at, status_since, confidentiality.
-- traffic_count_ticks: a tick table, append-only, day-partitioned, retention
-- 14 days then the cold store, keyed as its old twin (0172 of the main app:
-- partitioned on observed_at, the pull that first carried the count, unique on
-- site, measure, interval_start and observed_at). observed_at is therefore the
-- pull, never the interval: a late or backfilled count of an interval older
-- than every partition lands in the partition of the pull that carried it, and
-- a corrected count of an interval, carried by a later pull, is a second row
-- beside the first (the old row stays), never a conflict skipped.
-- external_id = <site_id>:<measure>:<interval_start in epoch seconds>
-- (checked), so the owner key (source_id, feed, external_id, observed_at) is
-- the old unique key; a replay of the same pull is a no-op, and an unchanged
-- count read again by a later pull is skipped by the writer's held-already
-- probe against the newest row of the interval, as the old loader did. The
-- newest count of a site and measure (what traffic_count_latest held), and the
-- newest correction of an interval, are the first row of the (site_id,
-- measure, interval_start desc, observed_at desc) index. site_id is the
-- external_id of the site (was the bigint id of traffic_count_sites); measure,
-- interval_start, interval_end, vehicles, result_time, source_run_id under
-- their names.
-- traffic_count_profiles: not named by the issue, but read by readers, so it
-- moves here: site_id (text, the site's external_id), month, day_kind, hour,
-- vehicles, heavy, speed_kmh, days under their names (smallint -> integer).
-- bus_load: external_id = the writer's key of day type, stop, line, direction
-- and departure; day_type, dhid, line, direction, dep_time, load_class,
-- file_rows, release_year under their names (smallint -> integer).
-- Dropped everywhere as bookkeeping the domain shape replaces: id, source_feed,
-- first_seen_at, updated_at, created_at, source_run_id on state tables.
--
-- rollback:
--   delete from public.partition_retention where schema_name = 'domains' and table_name in ('traffic_count_ticks');
--   drop table domains.bus_load, domains.traffic_count_profiles, domains.traffic_count_ticks, domains.traffic_state, domains.traffic_sites;
--   delete from schema_migrations where version = 408;

create table domains.traffic_sites (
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
  parent_site_id text,
  lane integer,
  section text,
  carriageway text,
  direction text,
  road text,
  road_rule text,
  version text,
  confidentiality text,
  location_key text,
  section_key text,
  scope text,
  name text,
  vehicles_stream text,
  heavy_stream text,
  source_publisher text,
  provider_updated_at timestamptz,
  last_seen_at timestamptz,
  primary key (id),
  constraint traffic_sites_owner_key unique (source_id, feed, external_id),
  constraint traffic_sites_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint traffic_sites_kind check (kind in ('los', 'los_lane', 'count')),
  constraint traffic_sites_lane_fields check ((kind = 'los_lane') = (lane is not null and parent_site_id is not null)),
  constraint traffic_sites_lane_range check (lane is null or lane between 1 and 99),
  constraint traffic_sites_carriageway_known check (carriageway is null or carriageway in ('hfb', 'entry', 'exit', 'other')),
  constraint traffic_sites_road_shape check (road is null or road ~ '^A[1-9][0-9]{0,2}$'),
  constraint traffic_sites_rule_known check (road_rule is null or road_rule in ('single', 'id', 'nearest', 'none', 'unplaced')),
  constraint traffic_sites_scope check (scope is null or scope in ('both', 'one')),
  constraint traffic_sites_count_stream check (kind <> 'count' or vehicles_stream is not null or heavy_stream is not null)
);

comment on table domains.traffic_sites is 'Traffic measuring sites, one row per site and source: the NRW level-of-service sections (los) and their lanes (los_lane), and the counting sites of Hamburg, Berlin and Bonn (count).';

create index traffic_sites_match on domains.traffic_sites (match_key) where closed_at is null;
create index traffic_sites_owner_open on domains.traffic_sites (source_id, feed) where closed_at is null;
create index traffic_sites_geom on domains.traffic_sites using gist (geom);
create index traffic_sites_parent_open on domains.traffic_sites (parent_site_id) where closed_at is null and parent_site_id is not null;

alter table domains.traffic_sites enable row level security;
alter table domains.traffic_sites force row level security;
create policy traffic_sites_read on domains.traffic_sites for select using (true);
create policy traffic_sites_own_insert on domains.traffic_sites for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'traffic_sites'));
create policy traffic_sites_own_update on domains.traffic_sites for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.traffic_sites to viafrei_ingestor;

create table domains.traffic_state (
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
  parent_site_id text,
  status text not null,
  measured_at timestamptz,
  status_since timestamptz not null,
  confidentiality text,
  source_publisher text,
  provider_updated_at timestamptz,
  last_seen_at timestamptz,
  primary key (id),
  constraint traffic_state_owner_key unique (source_id, feed, external_id),
  constraint traffic_state_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint traffic_state_kind check (kind in ('los', 'los_lane')),
  constraint traffic_state_lane_parent check ((kind = 'los_lane') = (parent_site_id is not null))
);

comment on table domains.traffic_state is 'The current level of service of a site of domains.traffic_sites (a section or a lane), one row per site and source, and since when it holds.';

create index traffic_state_match on domains.traffic_state (match_key) where closed_at is null;
create index traffic_state_owner_open on domains.traffic_state (source_id, feed) where closed_at is null;
create index traffic_state_geom on domains.traffic_state using gist (geom);

alter table domains.traffic_state enable row level security;
alter table domains.traffic_state force row level security;
create policy traffic_state_read on domains.traffic_state for select using (true);
create policy traffic_state_own_insert on domains.traffic_state for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'traffic_state'));
create policy traffic_state_own_update on domains.traffic_state for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.traffic_state to viafrei_ingestor;

create table domains.traffic_count_ticks (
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
  site_id text not null,
  measure text not null,
  interval_start timestamptz not null,
  interval_end timestamptz not null,
  vehicles integer not null,
  result_time timestamptz not null,
  source_run_id bigint,
  primary key (id, observed_at),
  constraint traffic_count_ticks_owner_key unique (source_id, feed, external_id, observed_at),
  constraint traffic_count_ticks_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint traffic_count_ticks_measure check (measure in ('vehicles', 'heavy')),
  constraint traffic_count_ticks_interval check (interval_end > interval_start),
  constraint traffic_count_ticks_count check (vehicles >= 0),
  constraint traffic_count_ticks_key check (external_id = site_id || ':' || measure || ':' || floor(extract(epoch from interval_start))::bigint::text)
) partition by range (observed_at);

comment on table domains.traffic_count_ticks is 'Vehicle counts of a site of domains.traffic_sites, one row per site, measure, counting interval and pull: observed_at is the pull that first carried the count (the partition key, as the old twin), so a late or backfilled interval lands in the pull''s partition and a corrected count is a second row beside the first; the newest count of a site, and the newest correction of an interval, is the first row of its index. Append-only, day-partitioned.';

create index traffic_count_ticks_match on domains.traffic_count_ticks (match_key) where closed_at is null;
create index traffic_count_ticks_owner_open on domains.traffic_count_ticks (source_id, feed) where closed_at is null;
create index traffic_count_ticks_geom on domains.traffic_count_ticks using gist (geom);
create index traffic_count_ticks_brin on domains.traffic_count_ticks using brin (observed_at);
create index traffic_count_ticks_site on domains.traffic_count_ticks (site_id, measure, interval_start desc, observed_at desc);

alter table domains.traffic_count_ticks enable row level security;
alter table domains.traffic_count_ticks force row level security;
create policy traffic_count_ticks_read on domains.traffic_count_ticks for select using (true);
create policy traffic_count_ticks_own_insert on domains.traffic_count_ticks for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'traffic_count_ticks'));
grant select, insert on domains.traffic_count_ticks to viafrei_ingestor;

insert into public.partition_retention (schema_name, table_name, keep_days, archive, reason)
values ('domains', 'traffic_count_ticks', 14, true, 'as its old twin public.traffic_count_ticks: 14 days, then the cold store');

create table domains.traffic_count_profiles (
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
  site_id text not null,
  month date not null,
  day_kind text not null,
  hour integer not null,
  vehicles integer not null,
  heavy integer,
  speed_kmh numeric(5,1),
  days integer not null,
  source_publisher text,
  provider_updated_at timestamptz,
  primary key (id),
  constraint traffic_count_profiles_owner_key unique (source_id, feed, external_id),
  constraint traffic_count_profiles_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint traffic_count_profiles_counts check (vehicles >= 0 and (heavy is null or heavy >= 0) and (speed_kmh is null or speed_kmh >= 0)),
  constraint traffic_count_profiles_day_kind check (day_kind in ('workday', 'saturday', 'sunday_holiday')),
  constraint traffic_count_profiles_days check (days >= 3),
  constraint traffic_count_profiles_hour check (hour between 0 and 23),
  constraint traffic_count_profiles_month check (extract(day from month) = 1)
);

comment on table domains.traffic_count_profiles is 'The typical hourly counts of a site of domains.traffic_sites by month and kind of day (Berlin), one row per site, month, kind of day and hour and source.';

create index traffic_count_profiles_match on domains.traffic_count_profiles (match_key) where closed_at is null;
create index traffic_count_profiles_owner_open on domains.traffic_count_profiles (source_id, feed) where closed_at is null;
create index traffic_count_profiles_geom on domains.traffic_count_profiles using gist (geom);
create index traffic_count_profiles_site_open on domains.traffic_count_profiles (site_id, month, day_kind, hour) where closed_at is null;

alter table domains.traffic_count_profiles enable row level security;
alter table domains.traffic_count_profiles force row level security;
create policy traffic_count_profiles_read on domains.traffic_count_profiles for select using (true);
create policy traffic_count_profiles_own_insert on domains.traffic_count_profiles for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'traffic_count_profiles'));
create policy traffic_count_profiles_own_update on domains.traffic_count_profiles for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.traffic_count_profiles to viafrei_ingestor;

create table domains.bus_load (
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
  day_type text not null,
  dhid text not null,
  line text not null,
  direction integer not null,
  dep_time text not null,
  load_class integer not null,
  file_rows integer not null,
  release_year integer,
  source_publisher text,
  provider_updated_at timestamptz,
  last_seen_at timestamptz,
  primary key (id),
  constraint bus_load_owner_key unique (source_id, feed, external_id),
  constraint bus_load_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint bus_load_class check (load_class between 1 and 4),
  constraint bus_load_day check (day_type in ('MFS', 'MFF', 'Sa', 'So')),
  constraint bus_load_rows check (file_rows >= 1),
  constraint bus_load_time check (dep_time ~ '^[0-2][0-9]:[0-5][0-9]$')
);

comment on table domains.bus_load is 'The expected load of a bus departure (MVV), one row per day type, stop, line, direction and departure time and source: a load class from 1 (seats free) to 4 (full).';

create index bus_load_match on domains.bus_load (match_key) where closed_at is null;
create index bus_load_owner_open on domains.bus_load (source_id, feed) where closed_at is null;
create index bus_load_geom on domains.bus_load using gist (geom);
create index bus_load_stop_open on domains.bus_load (dhid, day_type, line) where closed_at is null;

alter table domains.bus_load enable row level security;
alter table domains.bus_load force row level security;
create policy bus_load_read on domains.bus_load for select using (true);
create policy bus_load_own_insert on domains.bus_load for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'bus_load'));
create policy bus_load_own_update on domains.bus_load for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.bus_load to viafrei_ingestor;
