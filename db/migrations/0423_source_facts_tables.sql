-- no-transaction: takes thirteen tables one after another and commits after each, so
-- no lock is held while the next one is waited for. Idempotent: a table whose check
-- is gone is passed over, so a run that stopped starts again where it stopped.
--
-- Thirteen more tables take a source no migration names (#240). As in 0422, the check
-- that lists a table's feeds gives way to a trigger that asks the source's facts, and
-- as in 0416 the ingestor may write the table, for its own feed alone.
--
-- 1. bfrk_stops, bw_detours, gbfs_stations, lorry_city, lorry_long_network,
--    los_lane_sites, los_sites, mvv_bus_load, station_accessibility,
--    station_equipment and traffic_count_sites get 0422's ingestor.guard_shown: the
--    feeds the check named pass as before unless their facts hold them back, every
--    other feed needs facts that let everybody see and use it, and register_source
--    closes the open rows of a source held back.
-- 2. city_traffic_segments and city_traffic_pulls have no closed_at. They get
--    ingestor.guard_shown_kept, the same judgement of a written row. Nothing closes the
--    rows of a feed held back, and none needs to: its writes are refused, so
--    city_traffic_pulls.measured_at stands still, and the one statement that reads
--    these tables, the platform's CITY_TRAFFIC_NEAR_SQL, answers nothing for a feed
--    whose measured_at is older than 1800 s (CITY_TRAFFIC_MAX_AGE_S). The feed is gone
--    from the answers 30 minutes after its last measurement. The views
--    city_traffic_*_live do not judge the age: a new reader has to.
-- 3. viafrei_ingestor gets SELECT, INSERT and UPDATE, never DELETE, and the trigger
--    <table>_ingestor_owner: a row of its transaction's source, which the ingestor
--    publishes (42501 otherwise). city_traffic_pulls names its feed in feed_key, so
--    its trigger runs ingestor.guard_owner_key. No feed changes hands here: that is
--    ingestor.take_feed alone, and the platform's writers go on as they are.
-- 4. station_equipment_stop_place_known named two feeds and goes, as in 0406: whether
--    a source states a stop place is its config's to say.
-- 5. ingestor.shown_to_all, 0422's question whether everybody may see and use a
--    source, also asks for a licence without share-alike, on the results or on the
--    database: these tables, 0422's three too, are credited row by row and published
--    under no licence of their own. The feeds a check named do not need it.
--
-- Not here: the states and readings of another table's rows (city_traffic_state,
-- gbfs_vehicles, los_lane_state, los_state, station_equipment_state, street_bay_state,
-- traffic_count_latest, traffic_count_profiles): a source must not write to the rows
-- of another, and version 1 of the facts pairs no two sources. Nor the tables whose
-- check keeps a licence apart or belongs to one dataset: lorry_ivm and lorry_sevas are
-- ODbL databases published whole, and lorry_hb's readers put one condition on all of it.
--
-- Locks: per table, ACCESS EXCLUSIVE from the first statement on it to its commit; its
-- readers and writers wait. No row is read or rewritten: at most 6 ms per table on a test
-- database, 2026-12-23. A lock not given within 5 s ends the run at that table: those
-- before it are done, it and those after it are as they were, and the migrator tries
-- again.
--
-- rollback: first give back each feed of these tables the ingestor took
-- (ingestor.give_feed), then for each table T of 1 and 2, in a transaction of its own:
--   set local lock_timeout = '5s';
--   drop trigger T_shown on public.T;
--   drop trigger T_ingestor_owner on public.T;
--   revoke select, insert, update on public.T from viafrei_ingestor;
--   add its check as db/baseline/0293_baseline.sql writes it (for station_equipment both checks);
-- and at the end:
--   revoke usage on sequence public.city_traffic_segments_id_seq, public.traffic_count_sites_id_seq from viafrei_ingestor;
--   drop function ingestor.guard_shown_kept();
--   drop function ingestor.guard_owner_key();
--   create or replace ingestor.shown_to_all as 0422 writes it;
--   comment on city_traffic_pulls and city_traffic_segments as 0303 writes it;
--   delete from schema_migrations where version = 423;
-- A check refuses to come back while a feed it does not name has rows in its table:
-- delete those rows first, or leave the check out.

set lock_timeout = '5s';

-- 0422's, and no share-alike. Null without facts.
create or replace function ingestor.shown_to_all(p_facts jsonb) returns boolean
 language sql immutable set search_path to 'pg_catalog', 'pg_temp'
as $$ select p_facts @> '{"display": {"shown": true, "audience": "public", "class": null, "terms_gate": null, "origin_restriction": null},
                          "licence": {"use_classes": ["consumer", "non_commercial", "commercial"], "consumer_answers_only": false, "no_redistribution": false,
                                      "share_alike": false, "share_alike_database": false}}' $$;

-- 0422's guard_shown for a table without closed_at. Its arguments are the feeds the dropped check took.
create or replace function ingestor.guard_shown_kept() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare v_feed text; v_facts jsonb;
begin
  if tg_table_name = 'city_traffic_pulls' then v_feed := new.feed_key; else v_feed := new.source_feed; end if;
  select f.facts into v_facts from public.source_facts f where f.source_id = v_feed;
  if v_feed = any (tg_argv) and not ingestor.held_back(v_facts) then return new; end if;
  if ingestor.shown_to_all(v_facts) then return new; end if;
  raise exception 'ingestor.guard_shown_kept: %.% is shown to everybody, and % has no facts that allow it', tg_table_schema, tg_table_name, v_feed
    using errcode = '42501';
end $$;
comment on function ingestor.guard_shown_kept() is 'ingestor.guard_shown for a table without closed_at (0423). A feed its facts hold back writes no more; its rows stay, so a reader has to judge their age.';
revoke all on function ingestor.guard_shown_kept() from public;

-- 0416's guard_owner for a table whose owner column is feed_key. SECURITY INVOKER: current_user is the writer.
create or replace function ingestor.guard_owner_key() returns trigger
 language plpgsql set search_path to 'pg_catalog', 'pg_temp'
as $$
declare
  v_source text := current_setting('viafrei.source_id', true);
begin
  if current_user <> 'viafrei_ingestor' then return new; end if;
  if tg_op = 'UPDATE' and old.feed_key is distinct from v_source or new.feed_key is distinct from v_source then
    raise exception 'ingestor.guard_owner_key: a row of %.% is not of this transaction''s source', tg_table_schema, tg_table_name using errcode = '42501';
  end if;
  if not ingestor.owns_feed(new.feed_key) then
    raise exception 'ingestor.guard_owner_key: feed_key % is not the ingestor''s', new.feed_key using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function ingestor.guard_owner_key() from public;

do $$
declare v_table text; v_check text; v_shown text; v_owner text; v_feeds text;
begin
  for v_table, v_check, v_shown, v_owner in values
    ('bfrk_stops', 'bfrk_stops_feed', 'guard_shown', 'guard_owner'),
    ('bw_detours', 'bw_detours_source_registered', 'guard_shown', 'guard_owner'),
    ('city_traffic_pulls', 'city_traffic_pulls_feed_registered', 'guard_shown_kept', 'guard_owner_key'),
    ('city_traffic_segments', 'city_traffic_segments_feed_registered', 'guard_shown_kept', 'guard_owner'),
    ('gbfs_stations', 'gbfs_stations_source_known', 'guard_shown', 'guard_owner'),
    ('lorry_city', 'lorry_city_source', 'guard_shown', 'guard_owner'),
    ('lorry_long_network', 'lorry_long_network_source', 'guard_shown', 'guard_owner'),
    ('los_lane_sites', 'los_lane_sites_source_registered', 'guard_shown', 'guard_owner'),
    ('los_sites', 'los_sites_source_registered', 'guard_shown', 'guard_owner'),
    ('mvv_bus_load', 'mvv_bus_load_feed', 'guard_shown', 'guard_owner'),
    ('station_accessibility', 'station_accessibility_source_registered', 'guard_shown', 'guard_owner'),
    ('station_equipment', 'station_equipment_source_registered', 'guard_shown', 'guard_owner'),
    ('traffic_count_sites', 'traffic_count_sites_feed_registered', 'guard_shown', 'guard_owner')
  loop
    select string_agg(quote_literal(m.feed[1]), ', ') into v_feeds
      from pg_constraint k cross join lateral regexp_matches(pg_get_constraintdef(k.oid), '''([^'']+)''::text', 'g') m(feed)
     where k.conrelid = format('public.%I', v_table)::regclass and k.conname = v_check;
    if v_feeds is null then
      if exists (select 1 from pg_trigger t where t.tgrelid = format('public.%I', v_table)::regclass and t.tgname = v_table || '_shown') then continue; end if;
      raise exception '0423: public.% has neither the check % nor the trigger that takes its place', v_table, v_check;
    end if;
    set local lock_timeout = '5s';
    execute format('lock table public.%I in access exclusive mode', v_table);
    execute format('grant select, insert, update on public.%I to viafrei_ingestor', v_table);
    execute format('create or replace trigger %I before insert or update on public.%I for each row execute function ingestor.%I()', v_table || '_ingestor_owner', v_table, v_owner);
    execute format('create or replace trigger %I before insert or update on public.%I for each row execute function ingestor.%I(%s)', v_table || '_shown', v_table, v_shown, v_feeds);
    execute format('alter table public.%I drop constraint %I', v_table, v_check);
    if v_table = 'station_equipment' then
      alter table public.station_equipment drop constraint station_equipment_stop_place_known;
    end if;
    commit;
  end loop;
end $$;

grant usage on sequence public.city_traffic_segments_id_seq, public.traffic_count_sites_id_seq to viafrei_ingestor;
comment on table public.city_traffic_pulls is 'The newest pull of each city traffic-state feed: the freshness clock of every answer. A reading is fresh while measured_at is younger than the read rule''s limit. A feed its facts hold back writes no more, so its measured_at stands still and CITY_TRAFFIC_NEAR_SQL answers nothing for it after 1800 s (0423).';
comment on table public.city_traffic_segments is 'The street segments of the city traffic-state feeds: every segment a feed ever listed, its geometry once, never deleted. A segment with no current reading is simply not in city_traffic_now_live. A feed its facts hold back writes no more and keeps its segments; what hides it is the age of its row in city_traffic_pulls (0423).';

reset lock_timeout;
