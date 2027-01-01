-- no-transaction: builds osm_pois_named_geom with create index concurrently, which PostgreSQL refuses inside a transaction
-- block. Idempotent: the build is if not exists, and an index of the name that is INVALID or not of the definition below is
-- dropped first and built again.
--
-- osm_pois_named_geom: a GiST on (geom) of the open places that have a name.
--
-- Why. From 0469 on a place may have no name, and most of those an import can add have none: cash machines, letter boxes,
-- playgrounds. Two reads of viafrei-api look around a point for places with a name alone: the search by name within a radius,
-- and the count of what stands around a landmark, up to 60 times for one question. osm_pois_geom holds every place, so both
-- would pass all those without a name, two of three in a town. This index holds none of them.
-- It has to be there before the first such places are written; until then it holds what osm_pois_geom does.
--
-- The build takes SHARE UPDATE EXCLUSIVE on the table: no reader and no writer of it is blocked. It waits for the
-- transactions that are open when it starts, so it does not belong beside an import of OpenStreetMap, a backup or a reindex.
--
-- Broken off on the way (a killed session, a lock timeout): the migrator's next run applies the file from the top and repairs
-- it. A deployment that compares the schema with the image's BEFORE it runs the migrator sees the leftover first and may stop
-- there; it has to allow this one difference for that run, or somebody drops the leftover by hand:
--   drop index concurrently if exists public.osm_pois_named_geom;
--
-- rollback:
--   drop index concurrently if exists public.osm_pois_named_geom;
--   delete from schema_migrations where version = 471;

set max_parallel_maintenance_workers = 0;

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.osm_pois_named_geom')
   and (not x.indisvalid
        or pg_get_indexdef(x.indexrelid) <> 'CREATE INDEX osm_pois_named_geom ON public.osm_pois USING gist (geom) WHERE ((closed_at IS NULL) AND (name IS NOT NULL))')
\gexec
create index concurrently if not exists osm_pois_named_geom
  on public.osm_pois using gist (geom) where closed_at is null and name is not null;
comment on index public.osm_pois_named_geom is 'The open places that have a name, by position (0471): viafrei-api''s search by name around a point.';

do $$
begin
  if not exists (
    select from pg_index x
     where x.indexrelid = to_regclass('public.osm_pois_named_geom') and x.indisvalid
       and pg_get_indexdef(x.indexrelid) = 'CREATE INDEX osm_pois_named_geom ON public.osm_pois USING gist (geom) WHERE ((closed_at IS NULL) AND (name IS NOT NULL))'
  ) then
    raise exception 'public.osm_pois_named_geom missing, INVALID or not of its definition after its build';
  end if;
end
$$;
reset lock_timeout;
reset max_parallel_maintenance_workers;
