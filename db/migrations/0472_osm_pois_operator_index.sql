-- no-transaction: builds osm_pois_operator_fold_trgm with create index concurrently, which PostgreSQL refuses inside a transaction
-- block. Idempotent: the build is if not exists, and an index of the name that is INVALID or not of the definition below is
-- dropped first and built again.
--
-- osm_pois_operator_fold_trgm: a trigram GIN on the operator of the open places that state one, in the search form of a name.
--
-- Why. A place without a name (0469) is known by who runs it: "Sparkasse KölnBonn" for a cash machine. viafrei-api finds a
-- place by its operator in a town and close to a point, in the form its names are searched in: small letters, ß as ss, no
-- marks, every run of other characters one space (places.NameFold, as name_norm is written). No column keeps that form of an
-- operator, and lower(operator) is another text: it holds "kölnbonn", and the search asks for "kolnbonn". The expression here
-- is the one the read asks, letter for letter; another spelling of it would not take the index.
--
-- The build takes SHARE UPDATE EXCLUSIVE on the table: no reader and no writer of it is blocked. It waits for the
-- transactions that are open when it starts, so it does not belong beside an import of OpenStreetMap, a backup or a reindex.
--
-- Broken off on the way (a killed session, a lock timeout): the migrator's next run applies the file from the top and repairs
-- it. A deployment that compares the schema with the image's BEFORE it runs the migrator sees the leftover first and may stop
-- there; it has to allow this one difference for that run, or somebody drops the leftover by hand:
--   drop index concurrently if exists public.osm_pois_operator_fold_trgm;
--
-- rollback:
--   drop index concurrently if exists public.osm_pois_operator_fold_trgm;
--   delete from schema_migrations where version = 472;

set max_parallel_maintenance_workers = 0;

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.osm_pois_operator_fold_trgm')
   and (not x.indisvalid
        or pg_get_indexdef(x.indexrelid) <> 'CREATE INDEX osm_pois_operator_fold_trgm ON public.osm_pois USING gin (btrim(regexp_replace(translate(replace(lower(operator), ''ß''::text, ''ss''::text), ''àáâãäåçèéêëìíîïñòóôõöùúûüýÿāăąćĉċčďēĕėęěĝğġģĥĩīĭįĵķĺļľńņňōŏőŕŗřśŝşšţťũūŭůűųŵŷźżž''::text, ''aaaaaaceeeeiiiinooooouuuuyyaaaccccdeeeeegggghiiiijklllnnnooorrrssssttuuuuuuwyzzz''::text), ''[^[:alnum:]]+''::text, '' ''::text, ''g''::text)) gin_trgm_ops) WHERE ((closed_at IS NULL) AND (operator IS NOT NULL))')
\gexec
create index concurrently if not exists osm_pois_operator_fold_trgm
  on public.osm_pois using gin ((btrim(regexp_replace(translate(replace(lower(operator), 'ß', 'ss'), 'àáâãäåçèéêëìíîïñòóôõöùúûüýÿāăąćĉċčďēĕėęěĝğġģĥĩīĭįĵķĺļľńņňōŏőŕŗřśŝşšţťũūŭůűųŵŷźżž', 'aaaaaaceeeeiiiinooooouuuuyyaaaccccdeeeeegggghiiiijklllnnnooorrrssssttuuuuuuwyzzz'), '[^[:alnum:]]+', ' ', 'g'))) gin_trgm_ops) where closed_at is null and operator is not null;
comment on index public.osm_pois_operator_fold_trgm is 'The operators of the open places in the search form of a name (0472): viafrei-api''s search by operator.';

do $$
begin
  if not exists (
    select from pg_index x
     where x.indexrelid = to_regclass('public.osm_pois_operator_fold_trgm') and x.indisvalid
       and pg_get_indexdef(x.indexrelid) = 'CREATE INDEX osm_pois_operator_fold_trgm ON public.osm_pois USING gin (btrim(regexp_replace(translate(replace(lower(operator), ''ß''::text, ''ss''::text), ''àáâãäåçèéêëìíîïñòóôõöùúûüýÿāăąćĉċčďēĕėęěĝğġģĥĩīĭįĵķĺļľńņňōŏőŕŗřśŝşšţťũūŭůűųŵŷźżž''::text, ''aaaaaaceeeeiiiinooooouuuuyyaaaccccdeeeeegggghiiiijklllnnnooorrrssssttuuuuuuwyzzz''::text), ''[^[:alnum:]]+''::text, '' ''::text, ''g''::text)) gin_trgm_ops) WHERE ((closed_at IS NULL) AND (operator IS NOT NULL))'
  ) then
    raise exception 'public.osm_pois_operator_fold_trgm missing, INVALID or not of its definition after its build';
  end if;
end
$$;
reset lock_timeout;
reset max_parallel_maintenance_workers;
