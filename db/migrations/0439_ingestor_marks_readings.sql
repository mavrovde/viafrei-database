-- The ingestor can hide a reading its publisher restricts later, and gets two small things
-- that wait for a release.
--
-- 1. public.charging_point_status and public.parking_occupancy: UPDATE on the column
--    confidentiality alone, for rows of the transaction's own source. A reading is still
--    never changed or deleted: the mark says who may see it. On charging_point_status
--    row-level security asks for the own source and a register row the ingestor writes, as
--    0390 does for its inserts; on parking_occupancy the trigger
--    parking_occupancy_ingestor_owner (0420) does. The newest readings
--    (charging_point_status_newest, _newest_delta) follow by their triggers.
--    An update fires public.charging_status_runs_recompute(), SECURITY DEFINER since 0390.
--    It kept its keys in a temporary table it made only if none was there, so a role that
--    may make temporary tables could put its own in place, with a trigger that then ran with the
--    owner's rights. It is written again with its keys in arrays and every relation named
--    with its schema; what it writes is the same. The five other SECURITY DEFINER trigger
--    functions of the table use no temporary table and find public before pg_temp.
--    All six lose EXECUTE for PUBLIC: a trigger fires without it, and with it any role could
--    hang such a function on a table of its own and have it write rows it made up. So do the
--    last four trigger functions that PUBLIC could execute, which this update does not reach:
--    feed_versions_bump, feed_versions_forget, ops_requests_source_guard and
--    runtime_config_source_bounds.
-- 2. public.tmc_locations: SELECT on the six columns that say which motorway a point is
--    on. It is reference data, and the ingestor writes none of it.
-- 3. public.parking_facilities.managed: whether the operator says a rest area is a managed
--    one, with services; null where he says nothing. No row has a value until a source
--    maps it.
--
-- Nothing a reader sees changes by this file.
--
-- Locks, until the commit: ACCESS EXCLUSIVE on charging_point_status (the policy) and on
-- parking_facilities (a column without a default: no row is read or rewritten), so their
-- readers wait for these few statements. lock_timeout ends the wait behind an open
-- statement after 5 s, and the migrator tries the file again. Run again, the file changes nothing.
--
-- rollback: first an ingestor whose configs do not map managed; then in one transaction:
--   set local lock_timeout = '5s';
--   drop policy charging_point_status_ingestor_mark on public.charging_point_status;
--   revoke update (confidentiality) on public.charging_point_status, public.parking_occupancy from viafrei_ingestor;
--   revoke select (cid, tabcd, lcd, road_number, pos_off_lcd, geom) on public.tmc_locations from viafrei_ingestor;
--   alter table public.parking_facilities drop column managed;
-- (The function without the temporary table and the ten revokes stay: nothing needs the old ones.)
--   delete from schema_migrations where version = 439;
-- The marks written meanwhile stay, and what they hide stays hidden.

set local lock_timeout = '5s';

drop policy if exists charging_point_status_ingestor_mark on public.charging_point_status;
create policy charging_point_status_ingestor_mark on public.charging_point_status for update to viafrei_ingestor
  using (source_feed = current_setting('viafrei.source_id', true)
         and exists (select 1 from public.charging_feed_register r where r.feed_key = charging_point_status.source_feed and r.writer = 'ingestor'))
  with check (source_feed = current_setting('viafrei.source_id', true)
              and exists (select 1 from public.charging_feed_register r where r.feed_key = charging_point_status.source_feed and r.writer = 'ingestor'));
grant update (confidentiality) on public.charging_point_status, public.parking_occupancy to viafrei_ingestor;

create or replace function public.charging_status_runs_recompute() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_at timestamptz[];
  v_feed text[];
  v_run bigint[];
begin
  select array_agg(o.observed_at), array_agg(o.source_feed), array_agg(o.source_run_id) into v_at, v_feed, v_run
    from (select distinct x.observed_at, x.source_feed, x.source_run_id from old_ticks x) o;
  if tg_op = 'UPDATE' then
    select v_at || array_agg(n.observed_at), v_feed || array_agg(n.source_feed), v_run || array_agg(n.source_run_id) into v_at, v_feed, v_run
      from (select distinct x.observed_at, x.source_feed, x.source_run_id from new_ticks x) n;
  end if;
  delete from public.charging_status_runs s
   using unnest(v_at, v_feed, v_run) k(observed_at, source_feed, source_run_id)
   where s.observed_at = k.observed_at and s.source_feed = k.source_feed and s.source_run_id is not distinct from k.source_run_id;
  insert into public.charging_status_runs (observed_at, source_feed, source_run_id, is_delta, stated_at, ticks)
  select t.observed_at, t.source_feed, t.source_run_id, d.is_delta,
         max(least(coalesce(case when d.is_delta then t.last_updated else t.feed_ts end, t.observed_at), t.observed_at)),
         count(*)::int
    from (select distinct u.observed_at, u.source_feed, u.source_run_id from unnest(v_at, v_feed, v_run) u(observed_at, source_feed, source_run_id)) k
    join public.charging_point_status t
      on t.observed_at = k.observed_at and t.source_feed = k.source_feed and t.source_run_id is not distinct from k.source_run_id
   cross join lateral (select coalesce(lower(btrim(t.exchange_protocol)) = 'deltapull', false) as is_delta) d
   where coalesce(t.confidentiality, 'noRestriction') = 'noRestriction'
   group by t.observed_at, t.source_feed, t.source_run_id, d.is_delta;
  return null;
end
$$;
revoke execute on function public.charging_status_runs_note(), public.charging_status_runs_recompute(),
  public.charging_point_status_newest_note(), public.charging_point_status_newest_restate(),
  public.charging_point_status_newest_delta_note(), public.charging_point_status_newest_delta_restate(),
  public.feed_versions_bump(), public.feed_versions_forget(), public.ops_requests_source_guard(), public.runtime_config_source_bounds() from public;

grant select (cid, tabcd, lcd, road_number, pos_off_lcd, geom) on public.tmc_locations to viafrei_ingestor;

alter table public.parking_facilities add column if not exists managed boolean;
comment on column public.parking_facilities.managed is 'Whether the operator says this rest area is a managed one, with services; null where he says nothing (0439).';
