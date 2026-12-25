-- no-transaction: builds lorry_city_road_open with create index concurrently, which PostgreSQL refuses inside a transaction
-- block. Idempotent: the build is if not exists, and an index of the name that is INVALID or not of the definition below is
-- dropped first and built again.
--
-- lorry_city_road_open: a B-tree on (road) of the open rows that name a road.
--
-- Why (viafrei-api #581, #582). /v1/lorry-rules without a point asks for the rules on one road:
--   ... from (... from lorry_long_network_live l union all ... from lorry_city_live v) r where ... and r.road = $2
-- lorry_long_network has its index for that (lorry_long_network_road_open); lorry_city had none, so the read takes every open
-- row of it, 13 498 on 25 December 2026, of which 922 name a road. The index holds those 922 alone.
-- viafrei-api asks in this form from 2.30.0 on. Up to 2.29.0 it asks upper(replace(road, ' ', '')) = $2, which this index cannot serve:
-- those releases read as before, neither faster nor slower.
--
-- The build takes SHARE UPDATE EXCLUSIVE on the table: no reader and no writer of it is blocked.
--
-- Broken off on the way (a killed session, a lock timeout): the migrator's next run applies the file from the top and repairs
-- it. A deployment that compares the schema with the image's BEFORE it runs the migrator sees the leftover first and may stop
-- there; it has to allow this one difference for that run, or somebody drops the leftover by hand:
--   drop index concurrently if exists public.lorry_city_road_open;
--
-- rollback:
--   drop index concurrently if exists public.lorry_city_road_open;
--   delete from schema_migrations where version = 454;

set max_parallel_maintenance_workers = 0;

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.lorry_city_road_open')
   and (not x.indisvalid
        or pg_get_indexdef(x.indexrelid) <> 'CREATE INDEX lorry_city_road_open ON public.lorry_city USING btree (road) WHERE ((closed_at IS NULL) AND (road IS NOT NULL))')
\gexec
create index concurrently if not exists lorry_city_road_open
  on public.lorry_city (road) where closed_at is null and road is not null;
comment on index public.lorry_city_road_open is 'The open rules by road (0454): viafrei-api''s lorry rules on one road.';

do $$
begin
  if not exists (
    select from pg_index x
     where x.indexrelid = to_regclass('public.lorry_city_road_open') and x.indisvalid
       and pg_get_indexdef(x.indexrelid) = 'CREATE INDEX lorry_city_road_open ON public.lorry_city USING btree (road) WHERE ((closed_at IS NULL) AND (road IS NOT NULL))'
  ) then
    raise exception 'public.lorry_city_road_open missing, INVALID or not of its definition after its build';
  end if;
end
$$;
reset lock_timeout;
reset max_parallel_maintenance_workers;
