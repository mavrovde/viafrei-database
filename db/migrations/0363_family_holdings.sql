-- family_holdings: which source families hold rows of which answer dataset, kept by the loaders (viafrei-api #169).
--
-- The API credits an answer only with the families holding rows of the dataset it read (viafrei-api 659ac83). It
-- learns them today by its own read, `api_feeding`: `select distinct` over the dataset's rows every 10 minutes.
-- On the parity database that read seq-scanned 18 relations in 103 ms, and the cost grows with every tick
-- partition and with every dataset added (the issue asks for every answering view). This migration moves that
-- question to the moment the answer changes: when a loader has written.
--
--   control.family_holdings_datasets  one row per dataset: the relations its answers read (`reads`, base tables:
--                                     a write to one of them may change the families) and `families`, the
--                                     query naming each row's family and the text its source rule is matched
--                                     with, and `checked_at`, the instant the dataset was last recounted (set
--                                     even when it holds no family). The eight queries are the API's
--                                     datasetRows of 2026-11-29, verbatim in their filters; lorry's five tables
--                                     and road_events are read as skip scans over a source_feed index (one probe
--                                     per family; the same rows as `select distinct`), measured on prod:
--                                     fuel 10.6 ms, zones 0.3, lorry 53.8 -> skip scan 0.7 per table, speed_cameras
--                                     3.0, warnings 0.1, alerts 3.8, sharing 16.1, events 104.7 (road_events 104.1
--                                     -> skip scan over the new index; autobahn sweeps 12.3);
--   control.family_holdings           one row per (dataset, family) that holds rows NOW, with `ruled` (the API
--                                     matches contract_source_rules against it, as api_feeding does) and
--                                     `checked_at`, the instant the dataset's families were last counted;
--   control.family_holdings_refresh(tables)
--                                     recounts every dataset that reads any of `tables` (schema-qualified
--                                     names; all datasets when NULL, an empty list refused), each under its own transaction-scoped advisory lock, and replaces
--                                     its rows. It runs in the CALLER's transaction: a reader sees the old set
--                                     or the new one, never a dataset without rows. SECURITY DEFINER, so a
--                                     loader needs EXECUTE only, not SELECT on every dataset's tables.
--
-- Who calls it: viafrei-ingestor after each written run, with the table it wrote, in a transaction of its own,
-- and the live-ingestor the same way. No dataset reads a domains.* table today, so those calls recount 0 datasets
-- until one does. After this file's fill, the only writers that change a dataset are the main app's loaders and
-- its retention (which deletes rows, so a family can stop holding without any load); calling the refresh from them
-- is a follow-up in the main app. A dataset nobody refreshes keeps its last set, and the API reads
-- family_holdings_datasets.checked_at as the age of its data. The API reads:
--
--   select h.dataset, h.source_ref, h.checked_at from control.family_holdings h
--    where not coalesce((select k.excluded from contract_source_rules k where h.ruled ~ k.pattern
--                         order by k.priority limit 1), false)
--    order by 1, 2;
--
-- The migration fills every dataset once, at the end.
--
-- rollback:
--   drop function if exists control.family_holdings_refresh(text[]);
--   drop table if exists control.family_holdings;
--   drop table if exists control.family_holdings_datasets;
--   delete from schema_migrations where version = 363;

set local lock_timeout = '5s';

create table if not exists control.family_holdings_datasets (
    dataset  text primary key check (dataset ~ '^[a-z][a-z0-9_]{0,31}$'),
    reads    regclass[] not null check (cardinality(reads) > 0 and array_position(reads, null) is null),
    families text not null check (btrim(families) <> ''),
    checked_at timestamptz
);

-- The road_events family scan reads one index entry per family (35 on prod) instead of every open row (88 457 rows,
-- 104 ms on prod 2026-11-29); the lorry tables use their (source_feed, feature_key) keys the same way.
create index if not exists road_events_source_feed_live on public.road_events (source_feed) where deleted_at is null;

create table if not exists control.family_holdings (
    dataset    text not null references control.family_holdings_datasets (dataset) on delete cascade,
    source_ref text not null check (btrim(source_ref) <> ''),
    ruled      text,
    checked_at timestamptz not null,
    primary key (dataset, source_ref)
);

revoke all on table control.family_holdings_datasets from public;
revoke all on table control.family_holdings from public;

comment on table control.family_holdings_datasets is 'Per answer dataset of viafrei-api: the base tables its answers read (reads) and the query naming each row''s family and the text its source rule is matched with (families). family_holdings_refresh runs it (0363, viafrei-api #169).';
comment on table control.family_holdings is 'Per answer dataset, the source families holding rows of it, as family_holdings_refresh last counted them (checked_at). ruled: the text contract_source_rules is matched with, NULL where the dataset applies no rule (0363, viafrei-api #169).';

insert into control.family_holdings_datasets (dataset, reads, families) values
  ('fuel', array['public.fuel_stations']::regclass[],
   $q$select coalesce(f.source_feed, f.source), coalesce(f.source_feed, f.source, '') from public.fuel_stations f where f.deleted_at is null and f.geom is not null$q$),
  ('zones', array['public.lez_zones']::regclass[],
   $q$select z.source_feed, z.source_feed from public.lez_zones_live z$q$),
  ('lorry', array['public.lorry_long_network', 'public.lorry_sevas', 'public.lorry_ivm', 'public.lorry_hb', 'public.lorry_city']::regclass[],
   $q$select f.s, f.s from (with recursive f(s) as (
  select (select t.source_feed from public.lorry_long_network t where t.source_feed is not null and t.closed_at is null order by t.source_feed limit 1)
  union all
  select (select t.source_feed from public.lorry_long_network t where t.source_feed > f.s and t.closed_at is null order by t.source_feed limit 1)
  from f where f.s is not null)
select s from f where s is not null) f
  union all
select f.s, f.s from (with recursive f(s) as (
  select (select t.source_feed from public.lorry_sevas t where t.source_feed is not null and t.closed_at is null order by t.source_feed limit 1)
  union all
  select (select t.source_feed from public.lorry_sevas t where t.source_feed > f.s and t.closed_at is null order by t.source_feed limit 1)
  from f where f.s is not null)
select s from f where s is not null) f
  union all
select f.s, f.s from (with recursive f(s) as (
  select (select t.source_feed from public.lorry_ivm t where t.source_feed is not null and t.closed_at is null order by t.source_feed limit 1)
  union all
  select (select t.source_feed from public.lorry_ivm t where t.source_feed > f.s and t.closed_at is null order by t.source_feed limit 1)
  from f where f.s is not null)
select s from f where s is not null) f
  union all
select f.s, f.s from (with recursive f(s) as (
  select (select t.source_feed from public.lorry_hb t where t.source_feed is not null and t.closed_at is null order by t.source_feed limit 1)
  union all
  select (select t.source_feed from public.lorry_hb t where t.source_feed > f.s and t.closed_at is null order by t.source_feed limit 1)
  from f where f.s is not null)
select s from f where s is not null) f
  union all
select f.s, f.s from (with recursive f(s) as (
  select (select t.source_feed from public.lorry_city t where t.source_feed is not null and t.closed_at is null order by t.source_feed limit 1)
  union all
  select (select t.source_feed from public.lorry_city t where t.source_feed > f.s and t.closed_at is null order by t.source_feed limit 1)
  from f where f.s is not null)
select s from f where s is not null) f$q$),
  ('speed_cameras', array['public.speed_enforcement', 'public.osm_speed_cameras']::regclass[],
   $q$select s.source_feed, s.source_feed from public.speed_enforcement s where s.closed_at is null
  union all select o.source_id, o.source_id from public.osm_speed_cameras o where o.closed_at is null$q$),
  ('warnings', array['public.weather_warnings']::regclass[],
   $q$select f.s, null::text from (with recursive f(s) as (
  select (select w.source_feed from public.weather_warnings w where w.deleted_at is null and w.valid_from is not null order by w.source_feed limit 1)
  union all
  select (select w.source_feed from public.weather_warnings w where w.source_feed > f.s and w.deleted_at is null and w.valid_from is not null order by w.source_feed limit 1)
  from f where f.s is not null)
select s from f where s is not null) f$q$),
  ('alerts', array['public.delfi_service_alerts']::regclass[],
   $q$select a.source_feed, a.source_feed from public.delfi_service_alerts a where a.closed_at is null$q$),
  ('sharing', array['public.gbfs_stations', 'public.gbfs_vehicles', 'public.gbfs_systems']::regclass[],
   $q$select s.source_feed, s.source_feed from public.gbfs_stations s join public.gbfs_systems y using (system_id)
  where s.closed_at is null and y.admitted and s.geom is not null
  union all
  select v.source_feed, v.source_feed from public.gbfs_vehicles v join public.gbfs_systems y using (system_id)
  where y.admitted and v.geom is not null$q$),
  ('events', array['public.autobahn_events', 'public.autobahn_sweeps', 'public.road_events']::regclass[],
   $q$select e.source, e.source from public.autobahn_events e
  join public.autobahn_sweeps s on s.road = e.road and s.kind = e.kind and s.observed_at = e.observed_at
  where s.observed_at > now() - interval '1 day' and s.kind = any(array['warning', 'roadworks', 'closure', 'closure_entry_exit'])
  union all
  select f.s, f.s from (with recursive f(s) as (
  select (select t.source_feed from public.road_events t where t.source_feed is not null and t.deleted_at is null order by t.source_feed limit 1)
  union all
  select (select t.source_feed from public.road_events t where t.source_feed > f.s and t.deleted_at is null order by t.source_feed limit 1)
  from f where f.s is not null)
select s from f where s is not null) f$q$)
on conflict (dataset) do update set reads = excluded.reads, families = excluded.families;

create or replace function control.family_holdings_refresh(p_tables text[] default null) returns integer
    language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  d record;
  n integer := 0;
  wrote oid[];
begin
  -- Each name is a SCHEMA-QUALIFIED relation (the search path is pinned): a name that is none is refused, because a
  -- loader naming its table wrong would otherwise refresh nothing, silently.
  -- An empty list is a caller's bug (it names no table it wrote), never a request to recount nothing or everything.
  if p_tables is not null and cardinality(p_tables) = 0 then
    raise exception 'family_holdings_refresh: an empty table list names no written relation (NULL recounts every dataset)' using errcode = '22023';
  end if;
  if p_tables is not null then
    select array_agg(to_regclass(t)::oid) into wrote from unnest(p_tables) t;
    if array_position(wrote, null) is not null then
      raise exception 'family_holdings_refresh: not a schema-qualified relation among %', p_tables using errcode = '42P01';
    end if;
  end if;
  for d in
    select h.dataset, h.families from control.family_holdings_datasets h
     where p_tables is null or h.reads::oid[] && wrote
     order by h.dataset
  loop
    -- Two loaders refreshing one dataset at once take turns; the second recounts after the first committed.
    perform pg_advisory_xact_lock(hashtext('control.family_holdings'), hashtext(d.dataset));
    delete from control.family_holdings h where h.dataset = d.dataset;
    execute format(
      'insert into control.family_holdings (dataset, source_ref, ruled, checked_at)
       select distinct on (r.family) %L, r.family, r.ruled, clock_timestamp()
         from (%s) r(family, ruled)
        where r.family is not null and btrim(r.family) <> %L
        order by r.family, r.ruled', d.dataset, d.families, '');
    update control.family_holdings_datasets h set checked_at = clock_timestamp() where h.dataset = d.dataset;
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function control.family_holdings_refresh(text[]) from public;
grant execute on function control.family_holdings_refresh(text[]) to viafrei_ingestor, viafrei_live_ingestor;
grant usage on schema control to viafrei_ingestor, viafrei_live_ingestor;
grant select on table control.family_holdings to api_reader;
-- The API reads each dataset's checked_at (a dataset holding no family still says when it was counted); the
-- query text and the reads stay the loaders' and this file's.
grant select (dataset, checked_at) on table control.family_holdings_datasets to api_reader;

comment on function control.family_holdings_refresh(text[]) is 'Recount the source families of every answer dataset that reads any of the given relations (every dataset when NULL) and replace their rows of control.family_holdings, in the caller''s transaction; returns the number of datasets recounted. Called by each loader after it wrote (0363, viafrei-api #169).';

select control.family_holdings_refresh(null);
