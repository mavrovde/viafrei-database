-- no-transaction: takes fourteen tables one after another and commits after each, so no
-- lock is held while the next one is waited for. Idempotent: a table whose check is gone
-- is passed over, so a run that stopped starts again where it stopped.
--
-- Fourteen more tables take a source no migration names. As in 0423 and 0430, the check
-- that lists a table's sources gives way to a trigger that asks the source's facts, and
-- the ingestor may write the table, for its own feed alone.
--
-- 1. The tables of one licence. Their readers answer or publish every row under the
--    conditions of the sources in it today, so a source of another licence must not come in:
--      share-alike on the database   lorry_ivm, lorry_sevas, parking_facilities_odbl,
--                                    parking_occupancy_odbl, stop_access_odbl
--      share-alike on the results    delfi_service_alerts, parking_facilities_bysa
--      terms the user accepts first  parking_facilities_sid, parking_occupancy_sid
--      answers to consumers alone    lorry_hb
--    A new source passes when it is alike to one that was in the check (ingestor.read_alike):
--      - its licence is of the same family, by the label without its version, and says the
--        same of share-alike, on the results and on the database;
--      - its facts allow no less than the rulings and the register row of that source do:
--        shown, to the same audience, class, terms gate and origin, for the same uses;
--      - no other ruling lies on it.
-- 2. The tables open to everybody: road_weather_stations, station_equipment_state,
--    street_bay_state. A new source needs facts that let everybody see and use it, without
--    share-alike (ingestor.shown_to_all, 0423). The readers of hydrogen_stations go by the
--    rule of each source (0428), so there any source with facts passes.
-- 3. Where a table credits a row by a column of its own (attribution_id, source_id), a new
--    source has to give its own licence there, the id its facts name.
-- 4. A row under a source or credit of today passes as before while its feed has no facts.
--    Once it has, the same rule holds for it (1), and in the tables of 2 it passes until
--    its facts hold it back, as in 0423.
-- 5. An update that closes a row always passes, and facts that no longer fit close the open
--    rows of their source (trigger source_facts_licence). parking_occupancy_odbl,
--    parking_occupancy_sid, station_equipment_state and street_bay_state have no closed_at:
--    such a source writes no more there, and readers drop its rows by their age.
-- 6. Three checks that tie a word to today's sources give way to the form of the word:
--    lorry_ivm_layer, road_weather_stations_position_source, parking_facilities_sid_feed.
-- 7. Each table gets its row in ingestor.target_tables; the ingestor gets SELECT, INSERT and
--    UPDATE (SELECT and INSERT for the two tables of readings) and the trigger
--    <table>_ingestor_owner. No feed changes hands here.
-- 8. A state names its bay or lift by the id alone, and the two come from different feeds.
--    A source of the ingestor cannot speak for another provider's place (feed_catalog.provider),
--    whichever of the two comes first:
--      - it writes a state only for a place of its provider, or for one nobody has registered
--        yet, as today's writers do (trigger <table>_place on station_equipment_state and
--        street_bay_state);
--      - it registers a place, or takes one over, only if no other provider's state is there:
--        the row is refused and the state stays (trigger <table>_state_refused on
--        station_equipment and street_bays). When any other role writes the place, the owner
--        or the platform, the other provider's state goes (trigger <table>_state_dropped).
--    Readings of a car park have no such guard: their statement looks the number up by the
--    feed of the car parks, which the configuration names, and that feed may be another
--    provider's on purpose, as today for the city of Dortmund's car parks.
--
-- Not here, for a source of the ingestor could not be written there yet: gbfs_vehicles is
-- replaced whole and needs DELETE; city_traffic_state, traffic_count_latest and
-- traffic_count_profiles name a row of another table by its number; road_weather_forecast
-- has no column for the feed. db_facilities takes station and equipment numbers of one
-- publisher by their form, and the real-time call tables hold one feed each.
--
-- Nothing a reader sees changes.
--
-- Locks: per table, ACCESS EXCLUSIVE to its commit, for parking_occupancy_sid with its
-- partitions; readers and writers wait. With a state table goes the table of its places,
-- SHARE ROW EXCLUSIVE: its writers wait, its readers do not. No row is read or rewritten. A lock not given within
-- 5 s ends the run at that table: those before it are done, it and those after it are as
-- they were, and the migrator tries again.
--
-- rollback: first give back each feed of these tables the ingestor took
-- (ingestor.give_feed), then for each table T, in a transaction of its own:
--   set local lock_timeout = '5s';
--   drop trigger T_licence on public.T;
--   drop trigger T_place on public.T;                       -- the two of 8
--   drop trigger T_ingestor_owner on public.T;              -- not hydrogen_stations, street_bay_state
--   revoke all on public.T from viafrei_ingestor;           -- not hydrogen_stations, street_bay_state
--   delete from ingestor.target_tables where table_name = 'public.T';  -- not these two either
--   add its check, and those of 6, as db/baseline/0293_baseline.sql writes them;
-- and at the end:
--   revoke usage on sequence public.parking_facilities_odbl_id_seq, public.parking_facilities_bysa_id_seq from viafrei_ingestor;
--   drop trigger source_facts_licence on public.source_facts;
--   drop function ingestor.close_unfit();
--   drop trigger station_equipment_state_refused on public.station_equipment;  -- and _dropped
--   drop trigger street_bays_state_refused on public.street_bays;             -- and _dropped
--   drop function ingestor.settle_state();
--   drop function ingestor.guard_place();
--   drop function ingestor.of_one_provider(text, text);
--   drop function ingestor.guard_licence();
--   drop function ingestor.fits_licence(text, text, text[]);
--   drop function ingestor.read_alike(text, text);
--   drop function ingestor.allows_as_ruled(jsonb, text);
--   drop function ingestor.register_row_of(text);
--   delete from schema_migrations where version = 433;
-- A check refuses to come back while a source it does not name has rows in its table.

set lock_timeout = '5s';

-- The register row a feed or a credit goes by.
create or replace function ingestor.register_row_of(p_key text) returns public.source_register
 language sql stable set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
  select g from public.source_register g
   where g.source_id = coalesce((select l.source_id from public.feed_source_links l where l.feed_key = p_key),
                                (select r.source_id from public.source_register r where r.source_id = p_key),
                                (select c.licence_id from public.feed_catalog c where c.feed_key = p_key))
$$;
revoke all on function ingestor.register_row_of(text) from public;

-- Whether facts allow no less than the ruling and the register row of p_key do. Null facts allow nothing.
create or replace function ingestor.allows_as_ruled(p_facts jsonb, p_key text) returns boolean
 language plpgsql stable set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_ruling public.source_rules;
  v_row public.source_register;
begin
  select * into v_ruling from public.source_rules k where k.priority >= 0 and p_key ~ k.pattern order by k.priority limit 1;
  v_row := ingestor.register_row_of(p_key);
  return coalesce(
         p_facts #> '{display,shown}' = 'true'
     and p_facts #>> '{display,audience}' in ('public', v_ruling.audience)
     and (p_facts #> '{display,class}' = 'null' or p_facts #>> '{display,class}' = v_ruling.display_class)
     and (p_facts #> '{display,terms_gate}' = 'null' or p_facts #>> '{display,terms_gate}' = v_ruling.terms_gate)
     and (p_facts #> '{display,origin_restriction}' = 'null' or p_facts #>> '{display,origin_restriction}' = v_ruling.origin_restriction)
     and (p_facts #> '{licence,no_redistribution}' = 'false' or v_row.no_redistribution)
     and (p_facts #> '{licence,consumer_answers_only}' = 'false' or v_row.consumer_answers_only)
     and p_facts #> '{licence,use_classes}' @> to_jsonb(v_row.use_classes), false);
end $$;
comment on function ingestor.allows_as_ruled(jsonb, text) is 'Whether facts allow no less than the ruling and the register row of a feed or credit do (0433).';
revoke all on function ingestor.allows_as_ruled(jsonb, text) from public;

-- Whether p_source may stand beside p_key in a table whose readers go by p_key.
create or replace function ingestor.read_alike(p_source text, p_key text) returns boolean
 language plpgsql stable set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_facts jsonb;
  v_row public.source_register;
  v_of_key public.source_rules;
  v_own public.source_rules;
  v_version constant text := '[ -]*[0-9].*$';
begin
  select f.facts into v_facts from public.source_facts f where f.source_id = p_source;
  if not ingestor.allows_as_ruled(v_facts, p_key) then return false; end if;
  v_row := ingestor.register_row_of(p_key);
  if not coalesce((v_facts #>> '{licence,share_alike}')::boolean = v_row.share_alike
              and (v_facts #>> '{licence,share_alike_database}')::boolean = v_row.share_alike_database
              and lower(regexp_replace(v_facts #>> '{licence,label}', v_version, '')) = lower(regexp_replace(v_row.licence_label, v_version, '')), false) then
    return false;
  end if;
  select * into v_own from public.source_rules k where k.priority >= 0 and p_source ~ k.pattern order by k.priority limit 1;
  if v_own.priority is null then return true; end if;
  select * into v_of_key from public.source_rules k where k.priority >= 0 and p_key ~ k.pattern order by k.priority limit 1;
  return (v_own.excluded, coalesce(v_own.audience, 'public'), coalesce(v_own.display_class, 'open'), v_own.terms_gate, v_own.origin_restriction)
         is not distinct from (coalesce(v_of_key.excluded, false), coalesce(v_of_key.audience, 'public'), coalesce(v_of_key.display_class, 'open'), v_of_key.terms_gate, v_of_key.origin_restriction);
end $$;
comment on function ingestor.read_alike(text, text) is 'Whether a source''s licence, facts and ruling let it stand beside a source of today in a table read under one licence (0433).';
revoke all on function ingestor.read_alike(text, text) from public;

-- Whether a row of p_source under the credit p_key may stand in a table. p_args are the trigger's: the
-- column that credits a row; "alike", "open" or "ruled"; then the sources of the check it replaced.
create or replace function ingestor.fits_licence(p_source text, p_key text, p_args text[]) returns boolean
 language plpgsql stable set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_facts jsonb;
  v_today constant text[] := p_args[3:];
begin
  select f.facts into v_facts from public.source_facts f where f.source_id = p_source;
  if v_facts is null then return p_key = any (v_today); end if;
  if p_args[1] <> 'source_feed' and v_facts #>> '{licence,id}' is distinct from p_key then return false; end if;
  if p_args[2] = 'ruled' then return true; end if;
  if p_args[2] = 'open' then
    return coalesce(ingestor.shown_to_all(v_facts), false) or p_key = any (v_today) and not ingestor.held_back(v_facts);
  end if;
  return exists (select 1 from unnest(v_today) k where ingestor.read_alike(p_source, k));
end $$;
comment on function ingestor.fits_licence(text, text, text[]) is 'Whether a source may have open rows in a table that is read under one licence, by the arguments of the table''s trigger (0433).';
revoke all on function ingestor.fits_licence(text, text, text[]) from public;

create or replace function ingestor.guard_licence() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_key text;
begin
  if tg_argv[0] = 'attribution_id' then v_key := new.attribution_id;
  elsif tg_argv[0] = 'source_id' then v_key := new.source_id;
  else v_key := new.source_feed; end if;
  if ingestor.fits_licence(new.source_feed, v_key, tg_argv[0:]) then return new; end if;
  if tg_op = 'UPDATE' and to_jsonb(new) ->> 'closed_at' is not null then return new; end if;
  raise exception 'ingestor.guard_licence: %.% is read under one licence, and nothing allows % there (credit %)', tg_table_schema, tg_table_name, new.source_feed, v_key
    using errcode = '42501';
end $$;
comment on function ingestor.guard_licence() is 'Refuses an open row of a source whose facts do not fit the licence a table is read under (0433).';
revoke all on function ingestor.guard_licence() from public;

-- What the guard refuses to a source from now on is not left open either.
create or replace function ingestor.close_unfit() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_table regclass;
  v_args text[];
  v_key text;
begin
  for v_table, v_args in
    select t.tgrelid, (string_to_array(encode(t.tgargs, 'escape'), '\000'))[1:t.tgnargs]
      from pg_trigger t join pg_attribute a on a.attrelid = t.tgrelid and a.attname = 'closed_at' and not a.attisdropped
     where t.tgfoid = 'ingestor.guard_licence()'::regprocedure order by 1
  loop
    for v_key in execute format('select distinct %I from %s where source_feed = $1 and closed_at is null', v_args[1], v_table) using new.source_id loop
      if not ingestor.fits_licence(new.source_id, v_key, v_args) then
        execute format('update %s set closed_at = clock_timestamp(), updated_at = clock_timestamp() where source_feed = $1 and %I = $2 and closed_at is null', v_table, v_args[1]) using new.source_id, v_key;
      end if;
    end loop;
  end loop;
  return null;
end $$;
comment on function ingestor.close_unfit() is 'Closes the open rows of a source whose new facts do not fit the licence a table is read under (0433).';
revoke all on function ingestor.close_unfit() from public;

-- Whether two feeds are one, or of one provider. A feed the catalogue does not name is of none.
create or replace function ingestor.of_one_provider(p_feed text, p_other text) returns boolean
 language sql stable set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
  select p_feed = p_other or exists (select 1 from public.feed_catalog a join public.feed_catalog b on b.provider = a.provider
                                      where a.feed_key = p_feed and b.feed_key = p_other)
$$;
revoke all on function ingestor.of_one_provider(text, text) from public;

create or replace function ingestor.guard_place() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_feed text;
begin
  -- a state and its place that arrive at once wait for each other: ingestor.settle_state holds the other side
  perform pg_advisory_xact_lock_shared(hashtext('ingestor.guard_place'), hashtext(tg_table_name));
  if tg_table_name = 'street_bay_state' then select b.source_feed into v_feed from public.street_bays b where b.bay_id = new.bay_id;
  else select e.source_feed into v_feed from public.station_equipment e where e.equipment_id = new.equipment_id; end if;
  if v_feed is not null and not ingestor.of_one_provider(v_feed, new.source_feed) then
    raise exception 'ingestor.guard_place: %.%: the place belongs to %, which is not of the provider of %', tg_table_schema, tg_table_name, v_feed, new.source_feed
      using errcode = '42501', hint = 'both feeds name the same provider in their configuration when they are of one';
  end if;
  return new;
end $$;
comment on function ingestor.guard_place() is 'Refuses the ingestor a state for a place that a source of another provider registered (0433).';
revoke all on function ingestor.guard_place() from public;

-- tg_argv: the state table, the column of the id, and what becomes of another provider's state: "refuse" the place or "drop" the state.
create or replace function ingestor.settle_state() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_id text := to_jsonb(new) ->> tg_argv[1];
  v_feed text;
begin
  if tg_op = 'UPDATE' and to_jsonb(old) ->> tg_argv[1] = v_id and old.source_feed = new.source_feed then return null; end if;
  perform pg_advisory_xact_lock(hashtext('ingestor.guard_place'), hashtext(tg_argv[0]));
  execute format('select s.source_feed from public.%I s where s.%I = $1 and not ingestor.of_one_provider($2, s.source_feed)', tg_argv[0], tg_argv[1])
    into v_feed using v_id, new.source_feed;
  if v_feed is null then return null; end if;
  if tg_argv[2] = 'refuse' then
    raise exception 'ingestor.settle_state: %.%: % has a state from %, which is not of the provider of %', tg_table_schema, tg_table_name, v_id, v_feed, new.source_feed
      using errcode = '42501', hint = 'both feeds name the same provider in their configuration when they are of one';
  end if;
  execute format('delete from public.%I s where s.%I = $1', tg_argv[0], tg_argv[1]) using v_id;
  return null;
end $$;
comment on function ingestor.settle_state() is 'A place is registered, or changes its feed or id, while a source of another provider has written its state: refused to the ingestor, and for every other writer the state goes (0433).';
revoke all on function ingestor.settle_state() from public;

do $$
declare v_part text; v_table text; v_check text; v_column text; v_mode text; v_sources text;
begin
  for v_table, v_check, v_column, v_mode in values
    ('delfi_service_alerts', 'delfi_service_alerts_licence', 'source_id', 'alike'),
    ('hydrogen_stations', 'hydrogen_stations_licence', 'attribution_id', 'ruled'),
    ('lorry_hb', 'lorry_hb_source', 'source_feed', 'alike'),
    ('lorry_ivm', 'lorry_ivm_source', 'source_feed', 'alike'),
    ('lorry_sevas', 'lorry_sevas_source', 'source_feed', 'alike'),
    ('parking_facilities_bysa', 'parking_facilities_bysa_licence', 'attribution_id', 'alike'),
    ('parking_facilities_odbl', 'parking_facilities_odbl_licence', 'attribution_id', 'alike'),
    ('parking_facilities_sid', 'parking_facilities_sid_licence', 'attribution_id', 'alike'),
    ('parking_occupancy_odbl', 'parking_occupancy_odbl_licence', 'attribution_id', 'alike'),
    ('parking_occupancy_sid', 'parking_occupancy_sid_feed', 'source_feed', 'alike'),
    ('road_weather_stations', 'road_weather_stations_source', 'source_id', 'open'),
    ('station_equipment_state', 'station_equipment_state_source_registered', 'source_feed', 'open'),
    ('stop_access_odbl', 'stop_access_odbl_licence', 'source_feed', 'alike'),
    ('street_bay_state', 'street_bay_state_source_registered', 'source_feed', 'open')
  loop
    select string_agg(quote_literal(m.source[1]), ', ') into v_sources
      from pg_constraint k cross join lateral regexp_matches(pg_get_constraintdef(k.oid), '''([^'']+)''::text', 'g') m(source)
     where k.conrelid = format('public.%I', v_table)::regclass and k.conname = v_check;
    if v_sources is null then
      if exists (select 1 from pg_trigger t where t.tgrelid = format('public.%I', v_table)::regclass and t.tgname = v_table || '_licence') then continue; end if;
      raise exception '0433: public.% has neither the check % nor the trigger that takes its place', v_table, v_check;
    end if;
    set local lock_timeout = '5s';
    execute format('lock table public.%I in access exclusive mode', v_table);
    execute format('grant select, insert%s on public.%I to viafrei_ingestor', case when v_table like 'parking_occupancy%' then '' else ', update' end, v_table);
    execute format('create or replace trigger %I before insert or update on public.%I for each row execute function ingestor.guard_owner()', v_table || '_ingestor_owner', v_table);
    execute format('create or replace trigger %I before insert or update on public.%I for each row execute function ingestor.guard_licence(%L, %L, %s)', v_table || '_licence', v_table, v_column, v_mode, v_sources);
    execute format('alter table public.%I drop constraint %I', v_table, v_check);
    if v_table in ('station_equipment_state', 'street_bay_state') then
      execute format('create or replace trigger %I before insert or update on public.%I for each row when (current_user = ''viafrei_ingestor'') execute function ingestor.guard_place()', v_table || '_place', v_table);
      foreach v_part in array array['refuse', 'drop'] loop
        execute format('create or replace trigger %I after insert or update of %I, source_feed on public.%I for each row when (current_user %s ''viafrei_ingestor'') execute function ingestor.settle_state(%L, %L, %L)',
          case v_table when 'street_bay_state' then 'street_bays' else 'station_equipment' end || '_state_' || case v_part when 'refuse' then 'refused' else 'dropped' end,
          case v_table when 'street_bay_state' then 'bay_id' else 'equipment_id' end,
          case v_table when 'street_bay_state' then 'street_bays' else 'station_equipment' end,
          case v_part when 'refuse' then '=' else '<>' end,
          v_table, case v_table when 'street_bay_state' then 'bay_id' else 'equipment_id' end, v_part);
      end loop;
    end if;
    if v_table = 'lorry_ivm' then
      alter table public.lorry_ivm drop constraint lorry_ivm_layer, add constraint lorry_ivm_layer check (layer in ('restriction', 'priority_route')) not valid;
    elsif v_table = 'road_weather_stations' then
      alter table public.road_weather_stations drop constraint road_weather_stations_position_source,
        add constraint road_weather_stations_position_source check (position_source ~ '^[A-Za-z][A-Za-z0-9_]{1,62}$') not valid;
    elsif v_table = 'parking_facilities_sid' then
      alter table public.parking_facilities_sid drop constraint parking_facilities_sid_feed;
    end if;
    commit;
  end loop;
end $$;

-- the rows of today passed the narrower checks; this reads the tables once and stops nobody
alter table public.lorry_ivm validate constraint lorry_ivm_layer;
alter table public.road_weather_stations validate constraint road_weather_stations_position_source;

grant usage on sequence public.parking_facilities_odbl_id_seq, public.parking_facilities_bysa_id_seq to viafrei_ingestor;

insert into ingestor.target_tables
  (table_name, writer, written_with, owner_column, key_columns, unique_columns, reader_columns, not_mapped, rights)
values
  ('public.delfi_service_alerts', 'state', null, 'source_feed', '{alert_id}', '{source_feed,alert_id}', '{last_seen_at}', '{}', '{"public.delfi_service_alerts": ["select", "insert", "update"]}'),
  ('public.lorry_hb', 'state', null, 'source_feed', '{feature_key}', '{source_feed,feature_key}', '{}', '{}', '{"public.lorry_hb": ["select", "insert", "update"]}'),
  ('public.lorry_ivm', 'state', null, 'source_feed', '{feature_key}', '{source_feed,feature_key}', '{}', '{}', '{"public.lorry_ivm": ["select", "insert", "update"]}'),
  ('public.lorry_sevas', 'state', null, 'source_feed', '{feature_key}', '{source_feed,feature_key}', '{}', '{geom_utm}', '{"public.lorry_sevas": ["select", "insert", "update"]}'),
  ('public.parking_facilities_bysa', 'state', null, 'source_feed', '{external_id}', '{source_feed,external_id}', '{}', '{}', '{"public.parking_facilities_bysa": ["select", "insert", "update"]}'),
  ('public.parking_facilities_odbl', 'state', null, 'source_feed', '{external_id}', '{source_feed,external_id}', '{}', '{}', '{"public.parking_facilities_odbl": ["select", "insert", "update"]}'),
  ('public.parking_facilities_sid', 'state', null, 'source_feed', '{external_id}', '{source_feed,external_id}', '{}', '{}', '{"public.parking_facilities_sid": ["select", "insert", "update"]}'),
  ('public.parking_occupancy_odbl', 'readings', null, 'source_feed', '{facility_id}', '{facility_id,observed_at}', '{}', '{observed_at,implausible_fields}', '{"public.parking_occupancy_odbl": ["select", "insert"], "public.parking_facilities_odbl": ["select"]}'),
  ('public.parking_occupancy_sid', 'readings', null, 'source_feed', '{facility_id}', '{facility_id,observed_at}', '{}', '{observed_at,implausible_fields}', '{"public.parking_occupancy_sid": ["select", "insert"], "public.parking_facilities_sid": ["select"]}'),
  ('public.road_weather_stations', 'state', null, 'source_feed', '{station_id}', '{station_id}', '{last_seen_at}', '{}', '{"public.road_weather_stations": ["select", "insert", "update"]}'),
  ('public.station_equipment_state', 'readings', null, 'source_feed', '{equipment_id}', '{equipment_id}', '{last_seen_at}', '{}', '{"public.station_equipment_state": ["select", "insert", "update"]}'),
  ('public.stop_access_odbl', 'state', null, 'source_feed', '{dhid}', '{source_feed,dhid}', '{last_seen_at}', '{}', '{"public.stop_access_odbl": ["select", "insert", "update"]}')
on conflict (table_name) do nothing;

create or replace trigger source_facts_licence after insert or update on public.source_facts
  for each row execute function ingestor.close_unfit();

reset lock_timeout;
