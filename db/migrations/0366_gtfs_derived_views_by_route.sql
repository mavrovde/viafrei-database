-- gtfs_route_kreise and transit_stop_modes read the timetable route by route,
-- so their refresh no longer hashes all of stop_times against all of trips.
--
-- Production, read only, 2026-11-30 (log_temp_files of the 01:04 Berlin GTFS
-- refresh, 0357's per-step lines; EXPLAIN of each view's query under its build
-- session): both views joined stop_times (30.7 M rows) to trips (1.3 M rows) as
-- one hash join and grouped the result in one hash aggregate.
--  - gtfs_route_kreise (work_mem 27MB): a HashAggregate of (feed, trip, Kreis)
--    over every German stop time, planned at 1.6 M groups in 16 partitions,
--    then a hash join of that with trips, whose hash (feed, id, route_id of
--    1.3 M trips; 5.8 MB for feed 2's 98 519) is ~77 MB: both go to disk. The
--    step wrote ~1 173 MB of temp files in 172 s for a 4.6 MB view.
--  - transit_stop_modes (work_mem 16MB): the same hash join, then a
--    HashAggregate of (feed, stop, route) planned at 22.8 M groups in 256
--    partitions; over 1 074 MB of temp files before the step ended.
-- The work_mem budget (0322: 82 MB over the nodes that hold it at once) is
-- right for what the views hold; what spilled is the shape, a join and a
-- group over every stop time at once.
--
-- The new shapes read the stop times trip by trip through stop_times_pkey (a
-- trip's stop times sit in one or two heap blocks on production), so nothing
-- of stop_times is hashed or sorted as a whole.
--  - gtfs_route_kreise: the live trips in their heap order (OFFSET 0 keeps the
--    planner from walking them through trips_route, which turns the reads of
--    stop_times random), per trip its DISTINCT German Kreise, then the DISTINCT
--    (feed, route, Kreis) of those (tens of thousands, in memory) and
--    array_agg ORDER BY per route: the old array_agg(DISTINCT ... ORDER BY ...)
--    over the same set. A route with none has no row, as before.
--  - transit_stop_modes: only the served CTE changes, to per route the
--    DISTINCT stop ids (bytewise, COLLATE "C", as before) of its trips, kept
--    MATERIALIZED so the stops join runs once over it and never inside the
--    per-route loop; typed, families and the final select are the view's text.
-- Measured on production, read only, 2026-11-30, the full timetable, EXPLAIN
-- (ANALYZE, BUFFERS, TIMING OFF) of each SELECT under its build session:
--  - gtfs_route_kreise: 123.2 s and 208 370 temp blocks before; 81.3 s and
--    none after (a per-route reading of the trips took 202.1 s: random reads).
--  - transit_stop_modes: 130.9 s and 533 072 temp blocks before; 113.2 s and
--    63 548 after: what is left is the materialized served list (7 723), the
--    stops hash (586 230 stops in 16MB) and the families' sort, which every
--    ordered aggregate over 1.2 M (stop, route) rows needs at this budget.
-- The rows are the same: the views'
-- answers are compared row for row with the old texts in
-- test/gtfs-derived-views-0366.db.test.ts.
--
-- A materialized view's query cannot be replaced in place, so each is built
-- next to the live one under a _0366 name with its indexes, then the live one
-- is dropped and the new one renamed in one transaction. contract.stop_place,
-- the one view over transit_stop_modes, is dropped and created again from its
-- own definition. Privileges, comments and owners are carried as they were
-- (what a default privilege gave a new object is revoked first). Readers wait
-- only for the swap, after both builds; lock_timeout bounds the wait for the
-- drop's lock. The builds take only ACCESS SHARE on the timetable tables (the
-- GTFS loader's writes go on) and run under the refreshes' own build sessions,
-- temp_file_limit 6GB included (a superuser setting; 0357 already needs the
-- same of the migrator, whose function carries it), so the deploy holds no
-- more memory or temp than the nightly refresh does. Readers of the live views
-- see the old rows until the commit and the new ones after, never an
-- unpopulated view.
--
-- Plan the deploy off the 01:04 Berlin refresh window. A refresh holds its view
-- for minutes; the drop gives up after 5 s, and the whole migration rolls back
-- (nothing to clean up). The migrator then retries a lock timeout by itself
-- (serve mode: DB_MIGRATE_LOCK_ATTEMPTS 4, DB_MIGRATE_LOCK_PAUSE_S 20), and
-- each attempt builds both views again, about 195 s on production: a collision
-- costs about 13 minutes of builds and pauses, then exit 75 if the refresh
-- still holds a view. gtfs_derived_refresh (0322, 0357) is unchanged: it
-- refreshes the views by name, concurrently, under the same build sessions.
--
-- rollback:
--   build the 0357 texts again the same way: create materialized view
--   public.<view>_old as <the definition of 0293 / 0312> with data, its indexes,
--   then drop view contract.stop_place, drop the two views, rename, create
--   contract.stop_place from its definition, and carry grants and comments;
--   delete from schema_migrations where version = 366;

set local lock_timeout = '5s';

-- 1 the next copies, built and indexed beside the live ones (nobody reads them yet), each under its
-- refresh's build session (0357's gtfs_derived_refresh: its work_mem, serial, no JIT)
set local hash_mem_multiplier = 1;
set local max_parallel_workers_per_gather = 0;
set local jit = off;
set local temp_file_limit = '6GB';
set local work_mem = '27MB';
create materialized view public.gtfs_route_kreise_0366 as
SELECT d.gtfs_feed_key,
    d.route_id,
    array_agg(d.kreis ORDER BY d.kreis) AS kreise
   FROM (SELECT DISTINCT t.gtfs_feed_key, t.route_id, x.kreis
           FROM (SELECT l.gtfs_feed_key, l.id, l.route_id FROM public.trips l WHERE (l.deleted_at IS NULL) OFFSET 0) t
             CROSS JOIN LATERAL (SELECT DISTINCT SUBSTRING(st.stop_id FROM 4 FOR 5) AS kreis
                   FROM public.stop_times st
                  WHERE ((st.gtfs_feed_key = t.gtfs_feed_key) AND (st.trip_id = t.id) AND (st.deleted_at IS NULL) AND (st.stop_id ~~ 'de:_____:%'::text))) x
          WHERE (x.kreis ~ '^\d{5}$'::text)) d
  GROUP BY d.gtfs_feed_key, d.route_id
with data;
create unique index gtfs_route_kreise_0366_key on public.gtfs_route_kreise_0366 using btree (gtfs_feed_key, route_id);

set local work_mem = '16MB';
create materialized view public.transit_stop_modes_0366 as
WITH served AS MATERIALIZED (
         SELECT r.gtfs_feed_key,
            x.stop_id,
            (r.route_id COLLATE "C") AS route_id
           FROM (SELECT DISTINCT t.gtfs_feed_key, t.route_id FROM public.trips t WHERE (t.deleted_at IS NULL)) r
             CROSS JOIN LATERAL (SELECT DISTINCT (st.stop_id COLLATE "C") AS stop_id
                   FROM (public.trips t
                     JOIN public.stop_times st ON (((st.gtfs_feed_key = t.gtfs_feed_key) AND (st.trip_id = t.id) AND (st.deleted_at IS NULL))))
                  WHERE ((t.gtfs_feed_key = r.gtfs_feed_key) AND (t.route_id = r.route_id) AND (t.deleted_at IS NULL))) x
        ), typed AS (
         SELECT v.gtfs_feed_key,
            COALESCE(s.parent_id, s.id) AS root_id,
            s.id AS stop_id,
            s.name,
            s.geom,
                CASE
                    WHEN (r.route_type = 109) THEN 'sbahn'::text
                    WHEN ((r.route_type = 2) OR ((r.route_type >= 100) AND (r.route_type <= 199))) THEN 'rail'::text
                    WHEN ((r.route_type = 1) OR ((r.route_type >= 400) AND (r.route_type <= 405))) THEN 'subway'::text
                    WHEN ((r.route_type = 0) OR ((r.route_type >= 900) AND (r.route_type <= 906))) THEN 'tram'::text
                    WHEN ((r.route_type = ANY (ARRAY[3, 11, 800])) OR ((r.route_type >= 200) AND (r.route_type <= 209)) OR ((r.route_type >= 700) AND (r.route_type <= 716))) THEN 'bus'::text
                    WHEN ((r.route_type = 4) OR ((r.route_type >= 1000) AND (r.route_type <= 1021)) OR (r.route_type = 1200)) THEN 'ferry'::text
                    ELSE 'other'::text
                END AS mode,
            NULLIF(btrim(r.short_name), ''::text) AS line
           FROM ((served v
             JOIN public.stops s ON (((s.gtfs_feed_key = v.gtfs_feed_key) AND (s.id = (v.stop_id COLLATE "C")) AND (s.deleted_at IS NULL))))
             JOIN public.routes r ON (((r.gtfs_feed_key = v.gtfs_feed_key) AND (r.id = (v.route_id COLLATE "C")) AND (r.deleted_at IS NULL))))
        ), families AS (
         SELECT typed.gtfs_feed_key,
            typed.root_id,
            array_agg(DISTINCT typed.mode ORDER BY typed.mode) FILTER (WHERE (typed.mode <> 'other'::text)) AS modes,
            array_agg(DISTINCT typed.line ORDER BY typed.line) FILTER (WHERE (typed.line IS NOT NULL)) AS lines,
            array_agg(DISTINCT typed.stop_id ORDER BY typed.stop_id) AS stop_ids,
            min(typed.name) AS child_name,
            st_centroid(st_collect((typed.geom)::geometry)) AS centre
           FROM typed
          GROUP BY typed.gtfs_feed_key, typed.root_id
        )
 SELECT f.gtfs_feed_key,
    f.root_id,
    COALESCE(p.name, f.child_name) AS name,
    COALESCE(p.geom, (f.centre)::geography) AS geom,
    f.modes,
    COALESCE(f.lines[1:200], '{}'::text[]) AS lines,
    f.stop_ids
   FROM (families f
     LEFT JOIN public.stops p ON (((p.gtfs_feed_key = f.gtfs_feed_key) AND (p.id = f.root_id) AND (p.deleted_at IS NULL))))
  WHERE (f.modes IS NOT NULL)
with data;
create unique index transit_stop_modes_0366_key on public.transit_stop_modes_0366 using btree (gtfs_feed_key, root_id);
create index transit_stop_modes_0366_geom on public.transit_stop_modes_0366 using gist (geom);

-- 2 the swap: contract.stop_place (the one view over transit_stop_modes) is
-- dropped and created again from its own definition, and each object keeps its
-- privileges, its comment and its owner as they were
do $$
declare
  sp_def text := pg_get_viewdef('contract.stop_place'::regclass);
  saved jsonb := '[]'::jsonb;
  o record;
  a record;
begin
  for o in select x.old_name, x.next_name, c.relacl, obj_description(c.oid, 'pg_class') as note, pg_get_userbyid(c.relowner) as owner
             from (values ('public.gtfs_route_kreise', 'public.gtfs_route_kreise_0366'),
                          ('public.transit_stop_modes', 'public.transit_stop_modes_0366'),
                          ('contract.stop_place', 'contract.stop_place')) x(old_name, next_name)
             join pg_class c on c.oid = x.old_name::regclass
  loop
    saved := saved || jsonb_build_object('name', o.old_name, 'acl', coalesce(o.relacl::text[], '{}'), 'note', o.note, 'owner', o.owner);
  end loop;

  drop view contract.stop_place;
  drop materialized view public.gtfs_route_kreise;
  drop materialized view public.transit_stop_modes;
  alter materialized view public.gtfs_route_kreise_0366 rename to gtfs_route_kreise;
  alter index public.gtfs_route_kreise_0366_key rename to gtfs_route_kreise_key;
  alter materialized view public.transit_stop_modes_0366 rename to transit_stop_modes;
  alter index public.transit_stop_modes_0366_key rename to transit_stop_modes_key;
  alter index public.transit_stop_modes_0366_geom rename to transit_stop_modes_geom;
  execute 'create view contract.stop_place as ' || sp_def;

  for o in select e->>'name' as name, e->'acl' as acl, e->>'note' as note, e->>'owner' as owner from jsonb_array_elements(saved) e
  loop
    execute format('alter %s %s owner to %I', case when o.name = 'contract.stop_place' then 'view' else 'materialized view' end, o.name, o.owner);
    -- what a default privilege gave the new object goes, then the old privileges come back one by one
    for a in select case when x.grantee = 0 then 'public' else quote_ident(x.grantee::regrole::text) end as who
               from pg_class c, aclexplode(c.relacl) x where c.oid = o.name::regclass and x.grantee <> c.relowner group by 1
    loop
      execute format('revoke all on %s from %s', o.name, a.who);
    end loop;
    for a in select case when x.grantee = 0 then 'public' else quote_ident(x.grantee::regrole::text) end as who, x.privilege_type as priv, x.is_grantable as opt
               from aclexplode((select array_agg(v::aclitem) from jsonb_array_elements_text(o.acl) v)) x
              where x.grantee <> (select c.relowner from pg_class c where c.oid = o.name::regclass)
    loop
      execute format('grant %s on %s to %s%s', a.priv, o.name, a.who, case when a.opt then ' with grant option' else '' end);
    end loop;
    execute format('comment on %s %s is %L', case when o.name = 'contract.stop_place' then 'view' else 'materialized view' end, o.name, o.note);
  end loop;
end
$$;

-- 3 statistics for the planner's first reads: a populated view is analyzed now,
-- under the name it is read by; an empty one (a database with no timetable yet)
-- has nothing to estimate and is analyzed by its first refresh, as before
do $$
begin
  if exists (select from public.gtfs_route_kreise) then analyze public.gtfs_route_kreise; end if;
  if exists (select from public.transit_stop_modes) then analyze public.transit_stop_modes; end if;
end
$$;
