-- The fixed lists behind two contract views become tables (viafrei-api #509,
-- the owner's no-views rule of 2026-12-20): readers are to query tables, and
-- these lists lived only inside view text, where no reader could take them.
--
-- 1. public.source_rules: the licence and display rules that
--    contract_source_rules held as an inline VALUES list (last written by
--    0394), one row per rule, the same eleven rows. A family's rule is the
--    first by priority whose pattern it matches, as before.
-- 2. public.feed_source_links: the feed-to-register links that
--    contract_sources held as its feed_register VALUES list (0342), the same
--    thirteen rows.
-- 3. Both views are written again over the tables, column for column, so
--    every reader keeps identical rows; dropping them is viafrei-api #509's
--    last step, once no reader is left. registered_sources lists no fixed
--    values (a join of ingestor.sources and feed_catalog) and is unchanged.
-- 4. api_reader, the views' one reader besides the owner, may select both
--    tables, as it selects the views.
--
-- No row changes for any reader; the rule set changes from now on by a
-- migration that writes these tables, never by rewriting a view.
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   create or replace view public.contract_source_rules as 0394 wrote it;
--   create or replace view public.contract_sources as 0342 wrote it;
--   drop table public.source_rules, public.feed_source_links;
--   delete from schema_migrations where version = 398;
--   commit;

set local lock_timeout = '5s';

create table public.source_rules (
  priority integer primary key,
  pattern text not null,
  excluded boolean not null,
  audience text,
  display_class text,
  terms_gate text,
  hold_reason text,
  origin_restriction text
);
comment on table public.source_rules is 'The licence and display rule of each source family (0398, from contract_source_rules): a family takes the first rule by priority whose pattern it matches.';

insert into public.source_rules (priority, pattern, excluded, audience, display_class, terms_gate, hold_reason, origin_restriction) values
    (1, '^(afir_chargepool_gmbh_dyn|afir_chargepool_gmbh_stat|afir_enerando_stat|afir_esploro_projects_dyn|afir_esploro_projects_stat|afir_hoba_green_energy_stat|afir_prox_it_dyn|afir_prox_it_stat|afir_rehl_energy_dyn|afir_rehl_energy_stat|afir_smartops_dyn|afir_smartops_stat|afir_solar_bewegt_stat|afir_tiger_energy_project_dyn|afir_tiger_energy_project_stat)$',
        true, 'public', 'withhold', null, 'afir_held', null),
    (2, '^(afir_ahbet_dyn|afir_ahbet_stat|afir_privat_laden_01_dyn|afir_privat_laden_01_stat|afir_enerando_chargepool_stat|afir_eulektro_dyn|afir_eulektro_stat|afir_evry_dyn|afir_evry_stat|afir_privat_laden_02_stat|afir_heinrich_koch_dyn|afir_heinrich_koch_stat|afir_innocept_stat|afir_inselwerke_dyn|afir_inselwerke_stat|afir_ladegmbh_dyn|afir_ladegmbh_stat|afir_ladesonne_dyn|afir_ladesonne_stat|afir_m8mit_dyn|afir_m8mit_stat|afir_midorion_dyn|afir_midorion_stat|afir_parklade_dyn|afir_parklade_stat|afir_privat_laden_03_stat|afir_planungsbuero_jansen_stat|afir_pump_dyn|afir_rmbet_dyn|afir_rmbet_stat|afir_sonnenstrom_dyn|afir_sonnenstrom_stat|afir_stadtwerke_leipzig_dyn|afir_stadtwerke_leipzig_stat|afir_virta_dyn|afir_virta_stat|afir_widu_muehlenbau_stat)$',
        false, 'public', null, null, null, null),
    (3, '^(afir_chargepool_dyn|afir_chargepool_stat|afir_eliso_dyn|afir_eliso_stat|afir_elu_dyn|afir_elu_stat)$', false, 'public', 'consumer_only', null, null, null),
    (4, '^(afir_audi_dyn|afir_audi_stat|afir_chargecloud_dyn|afir_chargecloud_stat|afir_eclearing_dyn|afir_eclearing_stat|afir_ecomovement|afir_ecomovement_dyn|afir_edri_dyn|afir_edri_stat|afir_enbw_dyn|afir_enbw_stat|afir_enerando_dyn|afir_enio_dyn|afir_enio_stat|afir_eround_dyn|afir_eround_stat|afir_evprice_dyn|afir_evprice_stat|afir_ewe_dyn|afir_ewe_stat|afir_gls_dyn|afir_gls_stat|afir_gpjoule_dyn|afir_gpjoule_stat|afir_gridco_dyn|afir_gridco_stat|afir_inergia_dyn|afir_inergia_stat|afir_ladebusiness_dyn|afir_ladebusiness_stat|afir_ladenetz_dyn|afir_ladenetz_stat|afir_lichtblick_dyn|afir_lichtblick_stat|afir_monta_dyn|afir_monta_stat|afir_pump_stat|afir_qwello_dyn|afir_qwello_stat|afir_road_dyn|afir_road_stat|afir_rudnick_stat|afir_smatrics_dyn|afir_smatrics_stat|afir_tcbackend_dyn|afir_tcbackend_stat|afir_tesla_dyn|afir_tesla_stat|afir_vaylens_dyn|afir_vaylens_stat|afir_vw_dyn|afir_vw_stat|afir_wirelane_dyn|afir_wirelane_stat)$', false, 'public', null, null, null, null),
    (5, '^afir_', true, 'public', 'withhold', null, 'afir_unruled', null),
    (10, '(tankerkoenig_hist|truckpark_occ|(^|_)ris_|park_by_lkw_dyn|enerando_stat)', true, null, null, null, null, null),
    (20, '(truckpark_sid|toll_collect_sid)', false, 'public', 'gated', 'sid-terms-1', null, null),
    (30, 'tankerkoenig', false, 'own', 'no_redistribution', null, null, null),
    (40, '(^|_)traffic_bw$', false, 'own', 'consumer_only', null, null, 'bw_rvwd'),
    (50, '(traffic_hamburg|polizei_hamburg)', false, 'own', 'consumer_only', null, null, 'polizei_hamburg'),
    (70, '(eliso|(^|_)elu_|chargepool|park_sh_truck|trucklounge|christophorus|bosch)', false, 'public', 'consumer_only', null, null, null);

create table public.feed_source_links (
  feed_key text primary key,
  source_id text not null
);
comment on table public.feed_source_links is 'The source register row of a catalogue feed whose key is not its register id (0398, from contract_sources).';

insert into public.feed_source_links (feed_key, source_id) values
    ('flix-agencies', 'flix_transit'),
    ('flix-stops', 'flix_transit'),
    ('flix-routes', 'flix_transit'),
    ('flix-trips', 'flix_transit'),
    ('flix-stop-times', 'flix_transit'),
    ('flix-service-dates', 'flix_transit'),
    ('flix-trip-updates', 'flix_transit'),
    ('bochum-baustellen', 'bochum_baustellen'),
    ('rostock-baustellen', 'rostock_baustellen'),
    ('bonn-messorte', 'bonn_messorte'),
    ('norderstedt-baustellen', 'norderstedt_baustellen'),
    ('hannover-routenempfehlungen', 'hannover_routenempfehlungen'),
    ('stuttgart-strategisches-routing', 'stuttgart_strategisches_routing');

create or replace view public.contract_source_rules as
select t.priority, t.pattern, t.excluded, t.audience, t.display_class, t.terms_gate, t.hold_reason, t.origin_restriction
  from public.source_rules t;

create or replace view public.contract_sources as
with feed_register (feed_key, source_id) as (
  select f.feed_key, f.source_id from public.feed_source_links f
)
select c.feed_key                                       as source_ref,
       g.source_id                                      as register_id,
       c.display_name                                   as publisher_name,
       coalesce(c.licence_label, g.licence_label, c.licence_id) as licence_code,
       coalesce(g.attribution_text, c.attribution)      as attribution_text,
       c.offer_url                                      as terms_url,
       c.licence_id = 'toll_collect_sid'
         or c.feed_key ~ '(truckpark_sid|toll_collect_sid)' as acceptance_required,
       coalesce(c.cadence_s, c.declared_cadence_s)      as cadence_s
  from public.feed_catalog c
  left join feed_register l on l.feed_key = c.feed_key
  left join public.source_register g on g.source_id = coalesce(l.source_id, c.licence_id)
union all
select r.source_id, g.source_id, coalesce(r.publisher, r.display_name), coalesce(r.licence_label, g.licence_label),
       coalesce(g.attribution_text, r.attribution), r.licence_url, false, r.cadence_s
  from public.registered_sources r
  left join public.source_register g on g.source_id = r.source_id
 where not exists (select from public.feed_catalog c where c.feed_key = r.source_id)
union all
select g.source_id, g.source_id, g.attribution_text, g.licence_label, g.attribution_text, g.source_url,
       g.source_id = 'toll_collect_sid', null
  from public.source_register g
 where not exists (select from public.feed_catalog c where c.feed_key = g.source_id or c.licence_id = g.source_id)
   and not exists (select from public.registered_sources r where r.source_id = g.source_id)
   and not exists (select from feed_register l where l.source_id = g.source_id and replace(l.feed_key, '-', '_') = g.source_id);

grant select on public.source_rules, public.feed_source_links to api_reader;
