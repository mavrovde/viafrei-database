-- viafrei-ingestor's 52 AFIR feeds in the charging feed register (AFIR, after 0390 and 0394): one row per feed key,
-- writer 'ingestor', in the role its suffix names. A register row is what lets the ingestor write a feed's sites,
-- points and status ticks (0390's policies) and its runs (0394's); without it every write of the feed is refused.
--
-- Why. 0394 ruled the display of the 52 feeds (15 held, 37 shown) in contract_source_rules, but registered none of
-- them, so the ingestor can write none. The ingestor checks each of its keys against this table before it writes
-- (writer 'ingestor' and the role it writes the key in), and refuses to start a feed that is missing.
--
-- What.
--   - the 30 static feeds (key suffix _stat): role 'site', site_rank 50 to 79 in key order, after every platform
--     site feed (9 to 42) and before bnetza_lsr (90); no twin radius, no end of answering;
--   - the 22 dynamic feeds (key suffix _dyn): role 'status', with the platform AFIR status feeds' usual age limits
--     (stale after 2700 s, a statement up to 1800 s old, frozen after 86400 s unchanged), and points_from the
--     feed's static twin where the register holds one (afir_pump_dyn's twin is the platform's afir_pump_stat);
--   - source_id is the feed key: the ingestor names each source after its key;
--   - a key the register already holds as a platform feed ('app') in the same role is moved to the ingestor and keeps
--     its rank and age limits. None of the 52 is in the register on 2026-12-21; a feed the platform still loads must
--     stop being loaded in the same release, because the platform's loads bypass row-level security;
--   - fail-closed: after the insert and the move, every one of the 52 keys must be an 'ingestor' row in its role.
--     A key held in the other role, or held by a writer that is not 'app', aborts the migration and changes nothing;
--     a person must decide that row.
-- Keys only: no offer, subscription or contract id (they stay in the ingestor's secrets).
--
-- Idempotent: the insert skips a key that is already there, the move touches only 'app' rows, and the check passes
-- again; a second run changes nothing.
--
-- Locks: ROW EXCLUSIVE on the register for some 52 rows; the lock_timeout gives up instead of queueing behind a long
-- read.
--
-- rollback:
--   delete from public.charging_feed_register r where r.writer = 'ingestor' and r.feed_key = any (<the 52 keys below>)
--     and not exists (select 1 from public.charging_sites s where s.source_feed = r.feed_key)
--     and not exists (select 1 from public.charging_points p where p.source_feed = r.feed_key)
--     and not exists (select 1 from public.charging_point_status t where t.source_feed = r.feed_key);
--     (a feed that has written rows keeps its register row; status rows go before their static twins)
--   delete from schema_migrations where version = 395;
set local lock_timeout = '5s';

create temporary table afir_ingestor_keys (feed_key text primary key, role text not null) on commit drop;

insert into afir_ingestor_keys (feed_key, role)
select k, 'site'
  from unnest(array[
    'afir_ahbet_stat', 'afir_privat_laden_01_stat', 'afir_chargepool_gmbh_stat', 'afir_enerando_chargepool_stat',
    'afir_enerando_stat', 'afir_esploro_projects_stat', 'afir_eulektro_stat', 'afir_evry_stat',
    'afir_privat_laden_02_stat', 'afir_heinrich_koch_stat', 'afir_hoba_green_energy_stat', 'afir_innocept_stat',
    'afir_inselwerke_stat', 'afir_ladegmbh_stat', 'afir_ladesonne_stat', 'afir_m8mit_stat', 'afir_midorion_stat',
    'afir_parklade_stat', 'afir_privat_laden_03_stat', 'afir_planungsbuero_jansen_stat', 'afir_prox_it_stat',
    'afir_rehl_energy_stat', 'afir_rmbet_stat', 'afir_smartops_stat', 'afir_solar_bewegt_stat',
    'afir_sonnenstrom_stat', 'afir_stadtwerke_leipzig_stat', 'afir_tiger_energy_project_stat', 'afir_virta_stat',
    'afir_widu_muehlenbau_stat'
  ]::text[]) as k
union all
select k, 'status'
  from unnest(array[
    'afir_ahbet_dyn', 'afir_privat_laden_01_dyn', 'afir_chargepool_gmbh_dyn', 'afir_esploro_projects_dyn',
    'afir_eulektro_dyn', 'afir_evry_dyn', 'afir_heinrich_koch_dyn', 'afir_inselwerke_dyn', 'afir_ladegmbh_dyn',
    'afir_ladesonne_dyn', 'afir_m8mit_dyn', 'afir_midorion_dyn', 'afir_parklade_dyn', 'afir_prox_it_dyn',
    'afir_pump_dyn', 'afir_rehl_energy_dyn', 'afir_rmbet_dyn', 'afir_smartops_dyn', 'afir_sonnenstrom_dyn',
    'afir_stadtwerke_leipzig_dyn', 'afir_tiger_energy_project_dyn', 'afir_virta_dyn'
  ]::text[]) as k;

-- The static feeds first: a status row's points_from references its twin.
insert into public.charging_feed_register (feed_key, source_id, role, site_rank, writer)
select k.feed_key, k.feed_key, 'site', 49 + row_number() over (order by k.feed_key), 'ingestor'
  from afir_ingestor_keys k
 where k.role = 'site'
 order by k.feed_key
on conflict (feed_key) do nothing;

insert into public.charging_feed_register
  (feed_key, source_id, role, stale_after_s, statement_max_age_s, frozen_after_s, points_from, writer)
select k.feed_key, k.feed_key, 'status', 2700, 1800, 86400, twin.feed_key, 'ingestor'
  from afir_ingestor_keys k
  left join public.charging_feed_register twin
    on twin.feed_key = regexp_replace(k.feed_key, '_dyn$', '_stat') and twin.role = 'site'
 where k.role = 'status'
 order by k.feed_key
on conflict (feed_key) do nothing;

-- A platform feed the ingestor takes over, in the same role.
update public.charging_feed_register r
   set writer = 'ingestor'
  from afir_ingestor_keys k
 where r.feed_key = k.feed_key
   and r.role = k.role
   and r.writer = 'app';

do $$
declare
  bad text;
begin
  select string_agg(k.feed_key || coalesce(' (' || r.writer || ', ' || r.role || ')', ' (missing)'), ', ' order by k.feed_key)
    into bad
    from afir_ingestor_keys k
    left join public.charging_feed_register r on r.feed_key = k.feed_key
   where r.feed_key is null or r.writer <> 'ingestor' or r.role <> k.role;
  if bad is not null then
    raise exception '0395: these AFIR keys are not ingestor rows in their role: %', bad
      using hint = 'a register row in the other role, or another writer''s, is a person''s decision; nothing was changed';
  end if;
  if (select count(*) from afir_ingestor_keys) <> 52 then
    raise exception '0395: expected 52 AFIR keys, found %', (select count(*) from afir_ingestor_keys);
  end if;
end
$$;
