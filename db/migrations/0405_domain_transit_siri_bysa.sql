-- The SIRI-ET and service alert domains under CC BY-SA (viafrei-database#20,
-- for viafrei-ingestor#73 and #77):
--   domains.transit_estimated_calls_bysa  (public.delfi_siri_et_calls, public.vbn_siri_et_calls, public.delfi_siri_et_calls_latest)
--   domains.transit_service_alerts_bysa   (public.delfi_service_alerts)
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
-- Calls: a tick table, append-only, day-partitioned on observed_at, no default
-- partition; retention 1 day, no archive, as its old twins. external_id is the
-- call (<service_day>|<journey_ref>|<stop_ref>|<visit>, the writer's choice);
-- a writer appends a call only when its content_hash differs from the newest
-- row of that call, which the owner key (source_id, feed, external_id,
-- observed_at) finds by one backward index read: an unchanged call is skipped,
-- never rewritten (the old _latest table rewrote it every minute, 78 % of the
-- WAL). The newest row of a call is what _latest held; no table of its own.
-- Mapping, the same name for every reader column: observed_at, feed_ts,
-- service_day, journey_ref, stop_ref, visit (smallint -> integer), line,
-- category, operator_ref, destination, aimed_arr, expected_arr, aimed_dep,
-- expected_dep, delay_s, platform, recorded, cancelled, journey_cancelled,
-- extra, vehicle_mode, source_run_id. Dropped: source_feed (source_id and feed).
-- Added: content_hash. The board read (stop_ref, aimed_dep) has its index.
--
-- Alerts: a state table. alert_id -> external_id; header, description, cause,
-- effect, url, active_from, active_to, active_periods, placed_by, dedupe_key,
-- message_ref, content_hash, confidentiality, source_publisher,
-- provider_updated_at, last_seen_at under their names; route_ids, line_names,
-- stop_ids, kreise and lands (text[]) -> JSON arrays, the type a writer can
-- write; the open-lands GIN index is kept. Dropped as bookkeeping the domain
-- shape replaces: id, source_feed, first_seen_at, updated_at, created_at.
--
-- rollback:
--   delete from public.partition_retention where schema_name = 'domains' and table_name in ('transit_estimated_calls_bysa');
--   drop table domains.transit_service_alerts_bysa, domains.transit_estimated_calls_bysa;
--   delete from schema_migrations where version = 405;

create table domains.transit_estimated_calls_bysa (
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
  feed_ts timestamptz,
  service_day date not null,
  journey_ref text not null,
  stop_ref text not null,
  visit integer not null,
  line text,
  category text,
  operator_ref text,
  destination text,
  aimed_arr timestamptz,
  expected_arr timestamptz,
  aimed_dep timestamptz,
  expected_dep timestamptz,
  delay_s integer,
  platform text,
  recorded boolean not null default false,
  cancelled boolean not null default false,
  journey_cancelled boolean not null default false,
  extra boolean not null default false,
  vehicle_mode text,
  content_hash text not null,
  source_run_id bigint,
  primary key (id, observed_at),
  constraint transit_estimated_calls_bysa_owner_key unique (source_id, feed, external_id, observed_at),
  constraint transit_estimated_calls_bysa_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint transit_estimated_calls_bysa_visit check (visit >= 1),
  constraint transit_estimated_calls_bysa_delay check (delay_s is null or abs(delay_s) <= 21600),
  constraint transit_estimated_calls_bysa_content_hash_nonempty check (content_hash <> '')
) partition by range (observed_at);

comment on table domains.transit_estimated_calls_bysa is 'SIRI-ET estimated calls published under CC BY-SA (DELFI, VBN), one row per call and change: a writer appends a call only when its content_hash differs from the newest row of that call, so an unchanged call costs no row. Append-only, day-partitioned.';

create index transit_estimated_calls_bysa_match on domains.transit_estimated_calls_bysa (match_key) where closed_at is null;
create index transit_estimated_calls_bysa_owner_open on domains.transit_estimated_calls_bysa (source_id, feed) where closed_at is null;
create index transit_estimated_calls_bysa_geom on domains.transit_estimated_calls_bysa using gist (geom);
create index transit_estimated_calls_bysa_brin on domains.transit_estimated_calls_bysa using brin (observed_at);
create index transit_estimated_calls_bysa_stop_aimed on domains.transit_estimated_calls_bysa (stop_ref, aimed_dep);

alter table domains.transit_estimated_calls_bysa enable row level security;
alter table domains.transit_estimated_calls_bysa force row level security;
create policy transit_estimated_calls_bysa_read on domains.transit_estimated_calls_bysa for select using (true);
create policy transit_estimated_calls_bysa_own_insert on domains.transit_estimated_calls_bysa for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'transit_estimated_calls_bysa'));
grant select, insert on domains.transit_estimated_calls_bysa to viafrei_ingestor;

insert into public.partition_retention (schema_name, table_name, keep_days, archive, reason)
values ('domains', 'transit_estimated_calls_bysa', 1, false, 'as its old twins public.delfi_siri_et_calls and public.vbn_siri_et_calls: today and yesterday, then dropped with no archive; a departure board reads hours, not days');

create table domains.transit_service_alerts_bysa (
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
  header text not null,
  description text,
  cause text,
  effect text,
  url text,
  active_from timestamptz,
  active_to timestamptz,
  active_periods jsonb not null default '[]'::jsonb,
  route_ids jsonb not null default '[]'::jsonb,
  line_names jsonb not null default '[]'::jsonb,
  stop_ids jsonb not null default '[]'::jsonb,
  kreise jsonb not null default '[]'::jsonb,
  lands jsonb not null default '[]'::jsonb,
  placed_by text not null default 'none'::text,
  dedupe_key text not null,
  message_ref text,
  content_hash text not null,
  confidentiality text,
  source_publisher text,
  provider_updated_at timestamptz,
  last_seen_at timestamptz,
  primary key (id),
  constraint transit_service_alerts_bysa_owner_key unique (source_id, feed, external_id),
  constraint transit_service_alerts_bysa_geom_point check (geom is null or GeometryType(geom) = 'POINT'),
  constraint transit_service_alerts_bysa_placed_by check (placed_by in ('stop', 'route', 'network', 'none')),
  constraint transit_service_alerts_bysa_arrays check (jsonb_typeof(active_periods) = 'array' and jsonb_typeof(route_ids) = 'array' and jsonb_typeof(line_names) = 'array' and jsonb_typeof(stop_ids) = 'array' and jsonb_typeof(kreise) = 'array' and jsonb_typeof(lands) = 'array'),
  constraint transit_service_alerts_bysa_content_hash_nonempty check (content_hash <> '')
);

comment on table domains.transit_service_alerts_bysa is 'GTFS-RT and SIRI-SX service alerts published under CC BY-SA (DELFI), one row per alert and source; an alert its publisher withdraws is closed.';

create index transit_service_alerts_bysa_match on domains.transit_service_alerts_bysa (match_key) where closed_at is null;
create index transit_service_alerts_bysa_owner_open on domains.transit_service_alerts_bysa (source_id, feed) where closed_at is null;
create index transit_service_alerts_bysa_geom on domains.transit_service_alerts_bysa using gist (geom);
create index transit_service_alerts_bysa_lands_open on domains.transit_service_alerts_bysa using gin (lands) where closed_at is null;

alter table domains.transit_service_alerts_bysa enable row level security;
alter table domains.transit_service_alerts_bysa force row level security;
create policy transit_service_alerts_bysa_read on domains.transit_service_alerts_bysa for select using (true);
create policy transit_service_alerts_bysa_own_insert on domains.transit_service_alerts_bysa for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'transit_service_alerts_bysa'));
create policy transit_service_alerts_bysa_own_update on domains.transit_service_alerts_bysa for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.transit_service_alerts_bysa to viafrei_ingestor;
