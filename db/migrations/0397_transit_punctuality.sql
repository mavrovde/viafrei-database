-- The punctuality of every area, kept by a writer once a minute instead of
-- aggregated by viafrei-api per request (viafrei-api #507): the API's area
-- punctuality read re-aggregated every DELFI Trip Updates tick of its Land's
-- trailing 30 minutes on each call, so its cost followed the service day
-- (Land 05: 8 495 ticks, 50 ms at 03:00 UTC; 88 105 ticks, 330 ms at 06:13).
--
-- domains.transit_punctuality is a state table in the domain shape of
-- domains.speed_cameras (the system columns, the owner key, the owner-open
-- index, row-level security with the own-insert and own-update policies and
-- the same grants; no _merged view since 0392). viafrei-ingestor's derive unit
-- writes it: one run computes the API's punctuality definition for all
-- sixteen Länder at one instant, for the window it answers (current: the
-- 30 minutes to the instant) and the window before (previous: 60 to 30
-- minutes before), and upserts one row per window and area: Germany ('all',
-- de), each Land, each kreisfreie Stadt ('city') and each Kreis. An area the
-- run no longer lists is closed (closed_at), as any owner's read closes what
-- it did not list.
--
-- The writer contract:
--   * external_id is <time_window>:<area_code>, held equal to the two columns;
--   * every row of one run carries the run's instant in snapshot_at (the
--     instant the windows end at), set by the writer, never a default; the
--     API judges freshness by it and answers no figures from a snapshot older
--     than its setting;
--   * the figures are the definition's, unfiltered: the API keeps the
--     contract rule's visibility and the "observed anything" filter at read.
--
-- viafrei_ingestor reads what the definition reads: public.transit_delays,
-- public.gtfs_untimed_trips and public.gazetteer_places. api_reader selects
-- the table; no other reader is granted it.
--
-- rollback:
--   revoke select on public.transit_delays, public.gtfs_untimed_trips, public.gazetteer_places from viafrei_ingestor;
--   drop table domains.transit_punctuality;
--   delete from schema_migrations where version = 397;

create table domains.transit_punctuality (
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
  time_window text not null,
  area_level text not null,
  area_code text not null,
  area_name text,
  trips_observed integer not null,
  trips_late integer not null,
  trips_skipped_stop integer not null,
  trips_untimed integer not null,
  median_worst_delay_s integer,
  stops_seen integer not null,
  newest_at timestamptz,
  source_ref text not null,
  snapshot_at timestamptz not null,
  primary key (id),
  constraint transit_punctuality_owner_key unique (source_id, feed, external_id),
  constraint transit_punctuality_window check (time_window in ('current', 'previous')),
  constraint transit_punctuality_level check (area_level in ('all', 'land', 'city', 'kreis')),
  constraint transit_punctuality_level_area check (
    area_level = 'all' and area_code = 'de'
    or area_level = 'land' and area_code ~ '^[0-9]{2}$'
    or area_level in ('city', 'kreis') and area_code ~ '^[0-9]{5}$'),
  constraint transit_punctuality_external_id check (external_id = time_window || ':' || area_code),
  constraint transit_punctuality_name_nonempty check (area_name is null or btrim(area_name) <> ''),
  constraint transit_punctuality_counts check (trips_observed >= 0 and trips_late >= 0 and trips_late <= trips_observed
                                               and trips_skipped_stop >= 0 and trips_untimed >= 0 and stops_seen >= 0),
  constraint transit_punctuality_source_ref_nonempty check (source_ref <> ''),
  constraint transit_punctuality_geom_none check (geom is null)
);

comment on table domains.transit_punctuality is 'The punctuality of every area (Germany, each Land, kreisfreie Stadt and Kreis), for the window the API answers and the one before, as viafrei-api''s definition computes it from the DELFI Trip Updates ticks at one instant (snapshot_at); written once a minute by viafrei-ingestor''s derive unit (viafrei-api #507).';
comment on column domains.transit_punctuality.time_window is 'current: the 30 minutes to snapshot_at; previous: from 60 to 30 minutes before it.';
comment on column domains.transit_punctuality.area_level is 'all (Germany), land, city (a kreisfreie Stadt) or kreis.';
comment on column domains.transit_punctuality.area_code is 'de, the two-digit Land key or the five-digit Kreis key.';
comment on column domains.transit_punctuality.area_name is 'The city''s or district''s name (BKG gazetteer); null for Germany and a Land.';
comment on column domains.transit_punctuality.trips_observed is 'The timed trips observed in the window (not untimed).';
comment on column domains.transit_punctuality.trips_late is 'Of those, the trips more than five minutes late at a stop.';
comment on column domains.transit_punctuality.trips_skipped_stop is 'The trips that skip a stop.';
comment on column domains.transit_punctuality.trips_untimed is 'The trips the timetable runs untimed.';
comment on column domains.transit_punctuality.median_worst_delay_s is 'The median of the trips'' worst delays, in seconds.';
comment on column domains.transit_punctuality.stops_seen is 'The stops with a tick in the window.';
comment on column domains.transit_punctuality.newest_at is 'The newest tick of the window.';
comment on column domains.transit_punctuality.source_ref is 'The family the figures are read under (tripupdates).';
comment on column domains.transit_punctuality.snapshot_at is 'The run''s instant: the end of the current window, the same on every row of one run.';

create index transit_punctuality_match on domains.transit_punctuality (match_key) where closed_at is null;
create index transit_punctuality_owner_open on domains.transit_punctuality (source_id, feed) where closed_at is null;
create index transit_punctuality_geom on domains.transit_punctuality using gist (geom);
-- The API's read: one area's row of one window, and the newest snapshot.
create index transit_punctuality_area_open on domains.transit_punctuality (area_code, time_window) where closed_at is null;
create index transit_punctuality_snapshot_open on domains.transit_punctuality (snapshot_at desc) where closed_at is null;

alter table domains.transit_punctuality enable row level security;
alter table domains.transit_punctuality force row level security;
create policy transit_punctuality_read on domains.transit_punctuality for select using (true);
create policy transit_punctuality_own_insert on domains.transit_punctuality for insert to viafrei_ingestor
  with check (source_id = current_setting('viafrei.source_id', true)
              and exists (select 1 from ingestor.sources s where s.id = source_id and s.domain = 'transit_punctuality'));
create policy transit_punctuality_own_update on domains.transit_punctuality for update to viafrei_ingestor
  using (source_id = current_setting('viafrei.source_id', true))
  with check (source_id = current_setting('viafrei.source_id', true));
grant select, insert, update on domains.transit_punctuality to viafrei_ingestor;
grant select on domains.transit_punctuality to api_reader;

-- transit_delays is written every few seconds: the grant waits at most 30 s for its lock, then fails the run.
set local lock_timeout = '30s';
grant select on public.transit_delays, public.gtfs_untimed_trips, public.gazetteer_places to viafrei_ingestor;
