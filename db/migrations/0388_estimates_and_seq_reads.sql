-- no-transaction: builds two indexes with create index concurrently, which
-- PostgreSQL refuses inside a transaction block. Idempotent: each statistics
-- object and each build is if not exists, and an INVALID index of its name (a
-- concurrent build that failed) is dropped first and built again.
--
-- viafrei-database #144, AC5 (row estimates within 10x of actual in the plans
-- of the top 50 statements) and AC2 (no statement reads a table over 10 000
-- rows sequentially).
--
-- 1. Statistics on two pairs of columns whose values go together.
--    Production, read only, 2026-12-18 about 11:30 UTC: the 49 most costly
--    statements (pg_stat_statements, 60 s, by plan + execution time) each
--    prepared as the API's role, executed eight times and the ninth explained
--    (analyze, buffers). Most nodes estimated more than 10x away from their
--    rows read a parameter the API passes as (select $n): its value is not
--    known when the plan is made, and no statistics change that (a follow-up
--    for the API). Two kinds of estimate are made from constants and are off
--    because the planner multiplies the share of each column as if the
--    columns were independent:
--      gazetteer_places  kind = 'district' and source_id = 'bkg_gvisys':
--                        21 estimated, 400 rows (19x); kind = 'city' and
--                        source_id = 'bkg_gvisys' and admin_code ~ '^[0-9]{8}$':
--                        2 221 estimated, 10 956 rows. The pair is in about
--                        thirty of the API's statements (towns, districts,
--                        stations, speed cameras, the national transit page).
--      osm_pois          category = 'highway' and category_value =
--                        'motorway_junction': 34 estimated, 8 692 rows (255x),
--                        the predicate of osm_pois_junction_geom
--                        (api_nearby_junctions_osm: 1 estimated, 144 read).
--    On a copy of the two tables' columns (2026-12-18, every row), before and
--    after create statistics and analyze: the districts 22 -> 494 (400 rows),
--    the towns 2 221 -> 8 774 (10 956), the junctions 38 -> 8 021 (8 692),
--    the car parks 18 817 -> 51 731 (49 430). Each object holds the most
--    common pairs (mcv) and how far one column decides the other
--    (dependencies); analyze builds them.
--
-- 2. Two indexes for reads that walked a whole table (pg_stat_user_tables and
--    pg_stat_statements over the same 75 and 120 s, then each statement
--    explained):
--    - runs_running on ingestor.runs (source_id, started_at) where status =
--      'running': the ingestor's sweep of abandoned runs (where source_id = $1
--      and status = 'running' and started_at < ...) read all 50 943 rows for
--      the source that holds 93 % of them (runs_source_started serves the
--      source, then every one of its runs is filtered), once or twice a
--      minute. Only runs in progress are in the index (none or a few); the
--      update that ends a run changes status, so it is no longer heap-only:
--      one index entry per run, about one a minute.
--    - fuel_price_latest_observed on public.fuel_price_latest (observed_at)
--      where deleted_at is null and price is not null: the API's fuel summary
--      (api_fuel_summary) read all 33 512 rows for the prices of the last
--      window; it takes the window from the index. Every price update sets
--      observed_at, so those updates are no longer heap-only (150 157 updates
--      in 34 days, 75 % heap-only before; the table is 33 512 rows). The
--      summary's newest-per-grade part and the fuel board still read the whole
--      table: they aggregate every station before they apply the window, which
--      the statements can change (a follow-up for the API), and this index
--      serves them once they read by window.
--
-- Rows read and written are the same; only estimates and access paths change.
--
-- rollback:
--   drop statistics if exists public.gazetteer_places_kind_source;
--   drop statistics if exists public.osm_pois_category_value;
--   drop index concurrently if exists ingestor.runs_running;
--   drop index concurrently if exists public.fuel_price_latest_observed;
--   delete from schema_migrations where version = 388;

set lock_timeout = '30s';

create statistics if not exists public.gazetteer_places_kind_source (mcv, dependencies)
  on kind, source_id from public.gazetteer_places;
create statistics if not exists public.osm_pois_category_value (mcv, dependencies)
  on category, category_value from public.osm_pois;
analyze public.gazetteer_places;
analyze public.osm_pois;
comment on statistics public.gazetteer_places_kind_source is 'Which kinds each source holds (0388): a filter on both is estimated from their pairs, not as if independent.';
comment on statistics public.osm_pois_category_value is 'Which values each OSM category holds (0388): a filter on both is estimated from their pairs, not as if independent.';

select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid in (to_regclass('ingestor.runs_running'), to_regclass('public.fuel_price_latest_observed'))
   and not x.indisvalid
\gexec
create index concurrently if not exists runs_running
  on ingestor.runs (source_id, started_at)
  where status = 'running';
create index concurrently if not exists fuel_price_latest_observed
  on public.fuel_price_latest (observed_at)
  where deleted_at is null and price is not null;
reset lock_timeout;
comment on index ingestor.runs_running is 'The runs in progress per source (0388): the sweep of abandoned runs reads them here, not the whole ledger.';
comment on index public.fuel_price_latest_observed is 'The current prices by observation time (0388): a read of the last window takes its range here.';

do $$
declare
  n text;
begin
  foreach n in array array['ingestor.runs_running', 'public.fuel_price_latest_observed'] loop
    if not exists (select from pg_index x where x.indexrelid = to_regclass(n) and x.indisvalid) then
      raise exception '% missing or INVALID after its build', n;
    end if;
  end loop;
  foreach n in array array['gazetteer_places_kind_source', 'osm_pois_category_value'] loop
    if not exists (select from pg_statistic_ext s where s.stxname = n and s.stxnamespace = 'public'::regnamespace) then
      raise exception 'statistics public.% missing after its creation', n;
    end if;
  end loop;
end
$$;
