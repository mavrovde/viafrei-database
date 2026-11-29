-- no-transaction: builds osm_pois_bigrams_gin with create index concurrently,
-- which PostgreSQL refuses inside a transaction block. Idempotent: the function
-- is create or replace, the build is if not exists, and an INVALID index of the
-- name (a concurrent build that failed) is dropped first and built again.
--
-- viafrei-api #196: the API's POI name match ranks candidates by the bigrams
-- they share with the query, over the name and the brand together.
--   contract_bigrams(a, b): the distinct two-character substrings of a and of b,
--     one sorted array (array_agg distinct sorts). A NULL argument adds nothing,
--     a string of fewer than two characters adds nothing, so two such arguments
--     give '{}' and never NULL. Characters, not bytes: 'öl' is one bigram.
--   osm_pois_bigrams_gin: gin (contract_bigrams(name_norm, lower(brand))) over
--     the open POIs (closed_at is null), so a reader's
--       contract_bigrams(name_norm, lower(brand)) && $1::text[]
--     with "closed_at is null" in its WHERE is a bitmap index scan.
--
-- Production, read only, 2026-11-29: 2 039 317 open POIs (433 MB heap); name_norm
-- is NOT NULL, brand is NULL on 1 864 298 of them, 1 594 names are one letter long.
-- A 1 % sample has 16.1 bigrams a row (about 32.8 million entries in all) over only
-- 1 098 distinct keys. A 10 % sample (203 947 rows) built serially on a laptop
-- under load in 7.8 s to 6.6 MB, so the full build is about 66 MB and 80 s of one
-- core; GIN's posting lists compress well over so few keys. The build holds a
-- SHARE UPDATE EXCLUSIVE lock, which writes pass.
--
-- rollback:
--   drop index concurrently if exists public.osm_pois_bigrams_gin;
--   drop function if exists public.contract_bigrams(text, text);
--   delete from schema_migrations where version = 362;

set lock_timeout = '5s';
create or replace function public.contract_bigrams(a text, b text) returns text[]
  language sql immutable parallel safe
  as $$ select coalesce(array_agg(distinct substr(t, i, 2)), '{}'::text[]) from unnest(array[a, b]) t, generate_series(1, length(t) - 1) i $$;
comment on function public.contract_bigrams(text, text) is
  'The distinct two-character substrings of a and of b, one sorted array; a NULL or a string of fewer than two characters adds none, so the answer is never NULL. viafrei-api #196, indexed by osm_pois_bigrams_gin.';

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.osm_pois_bigrams_gin') and not x.indisvalid
\gexec
create index concurrently if not exists osm_pois_bigrams_gin
  on public.osm_pois using gin (public.contract_bigrams(name_norm, lower(brand)))
  where closed_at is null;
reset lock_timeout;
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.osm_pois_bigrams_gin') and x.indisvalid) then
    raise exception 'public.osm_pois_bigrams_gin missing or INVALID after its build';
  end if;
end
$$;
