-- The existing tables the ingestor may write are described here, in the form it reads,
-- so that its code lists none of them; and it may write four more, the road events.
--
-- 1. ingestor.target_tables: one row per table of schema public the ingestor writes. No
--    existing table can hold this: the catalogue knows a table's columns, keys and
--    rights, not which column names the owner, which a reader answers with, or how the
--    platform's history of the table is written. Rows are written by migrations alone;
--    test/ingestor-target-tables-0427.db.test.ts holds each against the catalogue, so
--    that a wrong row stops the release and not a run.
-- 2. road_events, road_event_locations, road_event_ticks, road_event_record_types: the
--    rights to write them as the platform's own loader does, for a feed handed over by
--    ingestor.take_feed.
--      road_events, road_event_record_types: SELECT, INSERT, UPDATE;
--      road_event_ticks: SELECT, INSERT, for a tick is never changed. A tick is of an event,
--      by (source_id, publication_id), and that has to be the source's: the event is
--      written before its tick;
--      road_event_locations: SELECT, INSERT. The loader deletes an event's stretches and
--      writes them again when its version moves; the ingestor gets no DELETE and calls
--      ingestor.clear_event_locations(ids) instead, which deletes those of its own
--      source's events alone.
--    The triggers <table>_ingestor_owner refuse (42501) a row that is not of the
--    transaction's source or whose feed was not handed over. road_events is unique by
--    (source_id, publication_id) and two feeds may carry one event: an upsert has to
--    leave the other feed's row alone (where road_events.feed_key = excluded.feed_key).
-- 3. connect_transit_delays, vbb_transit_delays, vrn_transit_delays: SELECT and INSERT.
--    These and transit_delays each hold one feed, and readers go by that feed's rules, never
--    by the source of a row. ingestor.guard_delay_feed takes that feed, or a source whose
--    facts name it as their licence and allow no less than its ruling and register row do,
--    and on whom no other ruling lies; without facts none. On transit_delays it takes the place of 0420's guard, which asked
--    no facts.
-- 4. road_events and road_context_features name no feed in a check, and a reader that
--    does not ask the facts may show a new source there. The trigger <table>_shown, 0422's
--    ingestor.guard_shown, asks the facts of a row the ingestor writes. The feeds with a
--    row in the table when this file first runs pass unless their facts hold them back;
--    every other one needs facts that let everybody see and use it, without share-alike.
--    register_source closes the open rows of a source held back.
--
-- The new triggers on the road events and delays and <table>_shown are made with WHEN (current_user =
-- 'viafrei_ingestor'): the platform's writers never run them.
--
-- Locks: SHARE ROW EXCLUSIVE on the nine tables, and on the partitions of the five that
-- have them, until the commit, so a write to them waits that long; no reader waits. The
-- feeds of the two tables of 4 are read before the first of these locks. lock_timeout ends the wait behind an open
-- write after 5 s, and the migrator tries the file again.
--
-- rollback: first put an ingestor that reads ingestor.target_tables back to a release that
-- does not, and give back each road event and delay feed it took (ingestor.give_feed), then
-- in one transaction:
--   set local lock_timeout = '5s';
--   drop trigger road_events_shown on public.road_events;
--   drop trigger road_context_features_shown on public.road_context_features;
--   drop trigger road_events_ingestor_owner on public.road_events;
--   drop trigger road_events_ingestor_feed on public.road_events;
--   drop trigger road_event_locations_ingestor_owner on public.road_event_locations;
--   drop trigger road_event_ticks_ingestor_owner on public.road_event_ticks;
--   drop trigger road_event_record_types_ingestor_owner on public.road_event_record_types;
--   drop trigger connect_transit_delays_ingestor_feed on public.connect_transit_delays;
--   drop trigger vbb_transit_delays_ingestor_feed on public.vbb_transit_delays;
--   drop trigger vrn_transit_delays_ingestor_feed on public.vrn_transit_delays;
--   create or replace trigger transit_delays_ingestor_feed before insert on public.transit_delays for each statement execute function ingestor.guard_feed();
--   revoke all on public.road_events, public.road_event_locations, public.road_event_ticks, public.road_event_record_types, public.connect_transit_delays, public.vbb_transit_delays, public.vrn_transit_delays from viafrei_ingestor;
--   drop function ingestor.guard_event_location();
--   drop function ingestor.guard_event_tick();
--   drop function ingestor.guard_delay_feed();
--   drop function ingestor.clear_event_locations(bigint[]);
--   drop table ingestor.target_tables;
--   delete from schema_migrations where version = 427;

set local lock_timeout = '5s';

create table if not exists ingestor.target_tables (
  table_name text primary key check (table_name ~ '^public\.[a-z][a-z0-9_]+$'),
  writer text not null check (writer in ('state', 'readings', 'delays', 'charging', 'events')),
  written_with text references ingestor.target_tables (table_name),
  owner_column text,
  key_columns text[],
  unique_columns text[],
  reader_columns text[] not null,
  not_mapped text[] not null,
  withdrawn_column text,
  rights jsonb not null check (jsonb_typeof(rights) = 'object'),
  licence_id text,
  history jsonb check (jsonb_typeof(history) = 'object')
);
comment on table ingestor.target_tables is 'The tables of schema public the ingestor may write, and how (0427). Written by migrations alone.';
comment on column ingestor.target_tables.writer is 'The way of writing: state (one row per place, closed when gone), readings, delays, charging, events.';
comment on column ingestor.target_tables.written_with is 'The table whose source writes this one in the same run; null: a source may name it as its target.';
comment on column ingestor.target_tables.owner_column is 'The column that names the row''s feed; null: the table has none, and the guard asks the transaction''s source.';
comment on column ingestor.target_tables.key_columns is 'What names a row within its feed.';
comment on column ingestor.target_tables.unique_columns is 'The unique key an insert meets; without the owner column in it, the key is unique over all feeds. Null: the table has none.';
comment on column ingestor.target_tables.reader_columns is 'Columns that say when a row was seen and that a reader answers with: they move on every sighting, the others when the row changes.';
comment on column ingestor.target_tables.not_mapped is 'Columns no source may map: the database''s own, or another writer''s.';
comment on column ingestor.target_tables.withdrawn_column is 'A row with it set was withdrawn by hand: it is not open, and no read closes it.';
comment on column ingestor.target_tables.rights is 'What viafrei_ingestor needs, by table: the table itself and those its statement reads or fills beside it.';
comment on column ingestor.target_tables.licence_id is 'The one licence a table without a column for it holds.';
comment on column ingestor.target_tables.history is 'The platform''s history of the table: table; owned, whether it names the feed; copied, the columns it copies; hashed, each member of the hashed content and its column (geometry goes in as GeoJSON with its srid, or with point_as_lat_lon as lat and lon); digits of the hash; unhashed, members of props left out; key_as_sent, whether the key is made before a text is redacted.';

insert into ingestor.target_tables
  (table_name, writer, written_with, owner_column, key_columns, unique_columns, reader_columns, not_mapped, withdrawn_column, rights, licence_id, history)
values
  ('public.bfrk_stops', 'state', null, 'source_feed', '{dhid}', '{source_feed,dhid}', '{}', '{}', null, '{"public.bfrk_stops": ["select", "insert", "update"]}', null, null),
  ('public.bw_detours', 'state', null, 'source_feed', '{version_date,sheet_row}', '{version_date,sheet_row}', '{}', '{}', null, '{"public.bw_detours": ["select", "insert", "update"]}', null, null),
  ('public.charging_sites', 'charging', null, 'source_feed', '{site_id}', '{source_feed,site_id}', '{}', '{deleted_at,deleted_reason,deleted_run_id,road,point_count,operator_tokens,street_key,house_key,access_private}', 'deleted_at', '{"public.charging_sites": ["select", "insert", "update"]}', null, null),
  ('public.city_traffic_pulls', 'state', null, 'feed_key', '{feed_key}', '{feed_key}', '{}', '{}', null, '{"public.city_traffic_pulls": ["select", "insert", "update"]}', null, null),
  ('public.city_traffic_segments', 'state', null, 'source_feed', '{segment_key}', '{source_feed,segment_key}', '{}', '{}', null, '{"public.city_traffic_segments": ["select", "insert", "update"]}', null, null),
  ('public.connect_transit_delays', 'delays', null, null, null, null, '{}', '{}', null, '{"public.connect_transit_delays": ["select", "insert"]}', 'mobilithek_connect_gtfs_rt', null),
  ('public.gbfs_stations', 'state', null, 'source_feed', '{system_id,station_id}', '{system_id,station_id}', '{}', '{}', null, '{"public.gbfs_stations": ["select", "insert", "update"]}', null, null),
  ('public.hh_cameras', 'state', null, 'source_feed', '{camera_id}', '{camera_id}', '{last_seen_at}', '{}', null, '{"public.hh_cameras": ["select", "insert", "update"]}', null, null),
  ('public.hh_roadworks', 'state', null, 'source_feed', '{site_id}', '{site_id}', '{}', '{}', null, '{"public.hh_roadworks": ["select", "insert", "update"]}', null, '{"table": "public.hh_roadwork_versions", "owned": false, "copied": ["provider_updated_at", "released", "starts_on", "ends_on", "props"], "hashed": {"props": "props"}, "point_as_lat_lon": true, "digits": 64, "unhashed": [], "key_as_sent": false}'),
  ('public.hydrogen_stations', 'state', null, 'source_feed', '{external_id}', '{source_feed,external_id}', '{last_seen_at}', '{}', null, '{"public.hydrogen_stations": ["select", "insert", "update"]}', null, null),
  ('public.lorry_city', 'state', null, 'source_feed', '{feature_key}', '{source_feed,feature_key}', '{}', '{}', null, '{"public.lorry_city": ["select", "insert", "update"]}', null, null),
  ('public.lorry_long_network', 'state', null, 'source_feed', '{feature_key}', '{source_feed,feature_key}', '{}', '{}', null, '{"public.lorry_long_network": ["select", "insert", "update"]}', null, null),
  ('public.los_lane_sites', 'state', null, 'source_feed', '{lane_id}', '{lane_id}', '{}', '{}', null, '{"public.los_lane_sites": ["select", "insert", "update"]}', null, null),
  ('public.los_sites', 'state', null, 'source_feed', '{site_id}', '{site_id}', '{}', '{}', null, '{"public.los_sites": ["select", "insert", "update"]}', null, null),
  ('public.mvv_bus_load', 'state', null, 'source_feed', '{day_type,dhid,line,direction,dep_time}', '{day_type,dhid,line,direction,dep_time}', '{}', '{}', null, '{"public.mvv_bus_load": ["select", "insert", "update"]}', null, null),
  ('public.opendata_roadworks', 'state', null, 'source_feed', '{site_id}', '{source_feed,site_id}', '{}', '{}', null, '{"public.opendata_roadworks": ["select", "insert", "update"]}', null, '{"table": "public.opendata_roadwork_versions", "owned": true, "copied": ["provider_updated_at", "starts_at", "ends_at", "props"], "hashed": {"kind": "kind", "props": "props", "geometry": "geom"}, "point_as_lat_lon": false, "digits": 32, "unhashed": ["not_answered_reason"], "key_as_sent": false}'),
  ('public.parking_facilities', 'state', null, 'source_feed', '{external_id}', '{source_feed,external_id}', '{}', '{deleted_at,deleted_reason,deleted_run_id,station_ref,station_name,station_name_norm}', 'deleted_at', '{"public.parking_facilities": ["select", "insert", "update"]}', null, null),
  ('public.parking_forecast_profiles', 'readings', null, 'source_feed', '{facility_id}', '{source_feed,source_version,facility_name,day_type,band_start}', '{}', '{deleted_at,deleted_reason,deleted_run_id,superseded_at}', null, '{"public.parking_forecast_profiles": ["select", "insert", "update"], "public.parking_facilities": ["select"]}', null, null),
  ('public.parking_occupancy', 'readings', null, 'source_feed', '{facility_id}', '{facility_id,observed_at}', '{}', '{observed_at,implausible_fields}', null, '{"public.parking_occupancy": ["select", "insert"], "public.parking_facilities": ["select"]}', null, null),
  ('public.road_context_features', 'state', null, 'source_feed', '{feature_id}', '{source_feed,feature_id}', '{last_seen_at}', '{}', null, '{"public.road_context_features": ["select", "insert", "update"]}', null, '{"table": "public.road_context_feature_versions", "owned": true, "copied": ["props"], "hashed": {"kind": "kind", "name": "name", "ref": "ref", "variant": "variant", "detail": "detail_text", "answerable": "answerable", "props": "props", "geometry": "geom"}, "point_as_lat_lon": false, "digits": 32, "unhashed": [], "key_as_sent": true}'),
  ('public.road_events', 'events', null, 'feed_key', '{source_id,publication_id}', '{source_id,publication_id}', '{last_seen_at}', '{deleted_at,deleted_reason,deleted_run_id,suspended,entry_static,entry_records,land_code}', 'deleted_at', '{"public.road_events": ["select", "insert", "update"]}', null, null),
  ('public.speed_enforcement', 'state', null, 'source_feed', '{external_id}', '{source_feed,external_id}', '{}', '{}', null, '{"public.speed_enforcement": ["select", "insert", "update"]}', null, null),
  ('public.station_accessibility', 'state', null, 'source_feed', '{element_id}', '{element_id}', '{}', '{}', null, '{"public.station_accessibility": ["select", "insert", "update"]}', null, null),
  ('public.station_equipment', 'state', null, 'source_feed', '{equipment_id}', '{equipment_id}', '{last_seen_at}', '{}', null, '{"public.station_equipment": ["select", "insert", "update"]}', null, null),
  ('public.street_bay_state', 'readings', null, 'source_feed', '{bay_id}', '{bay_id}', '{}', '{}', null, '{"public.street_bay_state": ["select", "insert", "update"], "public.street_bay_ticks": ["select", "insert"]}', null, null),
  ('public.street_bays', 'state', null, 'source_feed', '{bay_id}', '{bay_id}', '{}', '{}', null, '{"public.street_bays": ["select", "insert", "update"]}', null, null),
  ('public.traffic_count_sites', 'state', null, 'source_feed', '{site_key}', '{source_feed,site_key}', '{}', '{}', null, '{"public.traffic_count_sites": ["select", "insert", "update"]}', null, null),
  ('public.transit_delays', 'delays', null, null, null, null, '{}', '{}', null, '{"public.transit_delays": ["select", "insert"]}', 'delfi_rt_tu', null),
  ('public.vbb_transit_delays', 'delays', null, null, null, null, '{}', '{}', null, '{"public.vbb_transit_delays": ["select", "insert"]}', 'vbb_rt', null),
  ('public.vrn_transit_delays', 'delays', null, null, null, null, '{}', '{}', null, '{"public.vrn_transit_delays": ["select", "insert"]}', 'vrn_rt', null),
  ('public.charging_feed_register', 'charging', 'public.charging_sites', 'feed_key', '{feed_key}', '{feed_key}', '{}', '{}', null, '{"public.charging_feed_register": ["select"]}', null, null),
  ('public.charging_point_status', 'charging', 'public.charging_sites', 'source_feed', '{evse_id}', '{evse_id,observed_at}', '{}', '{}', null, '{"public.charging_point_status": ["select", "insert"]}', null, null),
  ('public.charging_points', 'charging', 'public.charging_sites', 'source_feed', '{point_key}', '{source_feed,point_key}', '{}', '{deleted_at,deleted_reason,deleted_run_id}', 'deleted_at', '{"public.charging_points": ["select", "insert", "update"]}', null, null),
  ('public.road_event_locations', 'events', 'public.road_events', 'source_feed', '{road_event_id,seq}', '{road_event_id,seq}', '{}', '{deleted_at,deleted_reason,deleted_run_id}', 'deleted_at', '{"public.road_event_locations": ["select", "insert"]}', null, null),
  ('public.road_event_record_types', 'events', 'public.road_events', 'feed_key', '{record_type}', '{feed_key,record_type}', '{}', '{}', null, '{"public.road_event_record_types": ["select", "insert", "update"]}', null, null),
  ('public.road_event_ticks', 'events', 'public.road_events', 'feed_key', '{source_id,publication_id}', '{source_id,publication_id,observed_at}', '{}', '{}', null, '{"public.road_event_ticks": ["select", "insert"]}', null, null),
  ('public.street_bay_ticks', 'readings', 'public.street_bay_state', null, '{bay_id}', '{bay_id,observed_at}', '{}', '{}', null, '{"public.street_bay_ticks": ["select", "insert"]}', null, null)
on conflict (table_name) do nothing;

grant select on ingestor.target_tables to viafrei_ingestor;

-- The feeds of 4, read before anything is locked; the triggers at the end name them.
do $$
declare v_table text; v_feeds text;
begin
  foreach v_table in array array['road_events', 'road_context_features'] loop
    execute format('select string_agg(quote_literal(f.feed), '', '' order by f.feed) from (select distinct source_feed as feed from public.%I where source_feed is not null) f', v_table) into v_feeds;
    perform set_config('vf0427.' || v_table, coalesce(v_feeds, ''), true);
  end loop;
end $$;

grant select, insert, update on public.road_events, public.road_event_record_types to viafrei_ingestor;
grant select, insert on public.road_event_locations, public.road_event_ticks to viafrei_ingestor;
grant select, insert on public.connect_transit_delays, public.vbb_transit_delays, public.vrn_transit_delays to viafrei_ingestor;

create or replace trigger road_events_ingestor_owner before insert or update on public.road_events
  for each row when (current_user = 'viafrei_ingestor') execute function ingestor.guard_owner_key();
-- the facts are asked by source_feed, so it has to be the same feed
create or replace trigger road_events_ingestor_feed before insert or update on public.road_events
  for each row when (current_user = 'viafrei_ingestor') execute function ingestor.guard_owner();
create or replace trigger road_event_record_types_ingestor_owner before insert or update on public.road_event_record_types
  for each row when (current_user = 'viafrei_ingestor') execute function ingestor.guard_owner_key();

-- A stretch belongs to its event: both have to be the transaction's source's. SECURITY INVOKER, as guard_owner.
create or replace function ingestor.guard_event_location() returns trigger
 language plpgsql set search_path to 'pg_catalog', 'pg_temp'
as $$
declare
  v_source text := current_setting('viafrei.source_id', true);
  v_owner text;
begin
  if current_user <> 'viafrei_ingestor' then return new; end if;
  select e.feed_key into v_owner from public.road_events e where e.id = new.road_event_id;
  if v_owner is distinct from v_source or new.source_feed is distinct from v_source then
    raise exception 'ingestor.guard_event_location: event % is of %, not of this transaction''s source', new.road_event_id, coalesce(v_owner, 'nobody') using errcode = '42501';
  end if;
  if not ingestor.owns_feed(v_source) then
    raise exception 'ingestor.guard_event_location: feed_key % is not the ingestor''s', v_source using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function ingestor.guard_event_location() from public;

-- A tick is read by its event, whatever feed it names: the event has to be the transaction's source's too. SECURITY INVOKER, as guard_owner.
create or replace function ingestor.guard_event_tick() returns trigger
 language plpgsql set search_path to 'pg_catalog', 'pg_temp'
as $$
declare
  v_source text := current_setting('viafrei.source_id', true);
  v_owner text;
begin
  if current_user <> 'viafrei_ingestor' then return new; end if;
  select e.feed_key into v_owner from public.road_events e where e.source_id = new.source_id and e.publication_id = new.publication_id;
  if v_owner is distinct from v_source or new.feed_key is distinct from v_source then
    raise exception 'ingestor.guard_event_tick: event %/% is of %, not of this transaction''s source', new.source_id, new.publication_id, coalesce(v_owner, 'nobody') using errcode = '42501';
  end if;
  if not ingestor.owns_feed(v_source) then
    raise exception 'ingestor.guard_event_tick: feed_key % is not the ingestor''s', v_source using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function ingestor.guard_event_tick() from public;

create or replace trigger road_event_ticks_ingestor_owner before insert or update on public.road_event_ticks
  for each row when (current_user = 'viafrei_ingestor') execute function ingestor.guard_event_tick();

create or replace trigger road_event_locations_ingestor_owner before insert or update on public.road_event_locations
  for each row when (current_user = 'viafrei_ingestor') execute function ingestor.guard_event_location();

-- Deletes the stretches of these events, before they are written again; returns how many. An event of another feed refuses the call.
create or replace function ingestor.clear_event_locations(p_events bigint[]) returns bigint
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_source text := current_setting('viafrei.source_id', true);
  v_other bigint;
  v_n bigint;
begin
  if not ingestor.owns_feed(v_source) then
    raise exception 'ingestor.clear_event_locations: feed_key % is not the ingestor''s', coalesce(v_source, 'null') using errcode = '42501';
  end if;
  select min(e.id) into v_other from public.road_events e where e.id = any (p_events) and e.feed_key <> v_source;
  if v_other is not null then
    raise exception 'ingestor.clear_event_locations: event % is not of this transaction''s source', v_other using errcode = '42501';
  end if;
  delete from public.road_event_locations l where l.road_event_id = any (p_events);
  get diagnostics v_n = row_count;
  return v_n;
end $$;
comment on function ingestor.clear_event_locations(bigint[]) is 'Deletes the stretches of road events of the transaction''s source, for the ingestor, which may not delete itself (0427).';
revoke all on function ingestor.clear_event_locations(bigint[]) from public;
grant execute on function ingestor.clear_event_locations(bigint[]) to viafrei_ingestor;

-- The readers of a delay table go by the one feed it holds, its argument, and never ask the row's own source. So another
-- source may write there only while its facts name that feed as their licence and hold back nothing readers would give:
-- each fact is compared with the feed's own ruling and register row. A fact that is missing refuses, and so does a ruling
-- on the source (0 or above; those below come from the facts) that is not the feed's.
create or replace function ingestor.guard_delay_feed() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_source text := current_setting('viafrei.source_id', true);
  v_feed constant text := tg_argv[0];
  v_facts jsonb;
  v_ruling public.source_rules;
  v_row public.source_register;
begin
  if not ingestor.owns_feed(v_source) then
    raise exception 'ingestor.guard_delay_feed: feed_key % is not the ingestor''s', v_source using errcode = '42501';
  end if;
  select f.facts into v_facts from public.source_facts f where f.source_id = v_source;
  if ingestor.held_back(v_facts) and v_source = v_feed then
    raise exception 'ingestor.guard_delay_feed: % is held back', v_source using errcode = '42501';
  end if;
  if v_source = v_feed then return null; end if;

  select * into v_ruling from public.source_rules k where v_feed ~ k.pattern order by k.priority limit 1;
  select * into v_row from public.source_register g where g.source_id = coalesce((select l.source_id from public.feed_source_links l where l.feed_key = v_feed), v_feed);
  if not coalesce(
           v_facts #>> '{licence,id}' = v_feed
       and v_facts #> '{display,shown}' = 'true'
       and v_facts #>> '{display,audience}' in ('public', v_ruling.audience)
       and (v_facts #> '{display,class}' = 'null' or v_facts #>> '{display,class}' = v_ruling.display_class)
       and (v_facts #> '{display,terms_gate}' = 'null' or v_facts #>> '{display,terms_gate}' = v_ruling.terms_gate)
       and (v_facts #> '{display,origin_restriction}' = 'null' or v_facts #>> '{display,origin_restriction}' = v_ruling.origin_restriction)
       and (v_facts #> '{licence,no_redistribution}' = 'false' or v_row.no_redistribution)
       and (v_facts #> '{licence,consumer_answers_only}' = 'false' or v_row.consumer_answers_only)
       and (select (k.excluded, coalesce(k.audience, 'public'), coalesce(k.display_class, 'open'), k.terms_gate, k.origin_restriction)
                   is not distinct from (coalesce(v_ruling.excluded, false), coalesce(v_ruling.audience, 'public'), coalesce(v_ruling.display_class, 'open'), v_ruling.terms_gate, v_ruling.origin_restriction)
              from public.source_rules k where k.priority >= 0 and v_source ~ k.pattern order by k.priority limit 1) is not false
       and v_facts #> '{licence,use_classes}' @> to_jsonb(v_row.use_classes), false) then
    raise exception 'ingestor.guard_delay_feed: %.% is read by the rules of %, and the facts of % allow less or name another licence', tg_table_schema, tg_table_name, v_feed, v_source using errcode = '42501';
  end if;
  return null;
end $$;
revoke all on function ingestor.guard_delay_feed() from public;

do $$
declare v_table text; v_feed text;
begin
  for v_table, v_feed in select split_part(x.table_name, '.', 2), x.licence_id from ingestor.target_tables x where x.writer = 'delays' order by 1 loop
    execute format('create or replace trigger %I before insert on public.%I for each statement when (current_user = ''viafrei_ingestor'') execute function ingestor.guard_delay_feed(%L)', v_table || '_ingestor_feed', v_table, v_feed);
  end loop;
  -- made once: a second run would let the feeds that came since pass without facts
  foreach v_table in array array['road_context_features', 'road_events'] loop
    if exists (select 1 from pg_trigger t where t.tgrelid = format('public.%I', v_table)::regclass and t.tgname = v_table || '_shown') then continue; end if;
    execute format('create trigger %I before insert or update on public.%I for each row when (current_user = ''viafrei_ingestor'') execute function ingestor.guard_shown(%s)', v_table || '_shown', v_table, current_setting('vf0427.' || v_table));
  end loop;
end $$;
