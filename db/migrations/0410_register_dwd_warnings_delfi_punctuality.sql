-- The source register rows of three families viafrei-ingestor writes and
-- publishes to feed_catalog: dwd-warnungen-gemeinden, dwd-cap-en and
-- delfi-punctuality (the data steward's ruling of 2026-12-22). Production,
-- read only, 2026-12-22: none of the three had a source_register row and
-- feed_source_links listed none, so their catalogue licence ids (cc-by-4.0,
-- cc-by-sa) named no register row, use_classes read '{}', and viafrei-api's
-- licence gate refused them as unreviewed for every key. Besides:
--   - both DWD families answered under roads: their keys have a '-' after
--     'dwd', which the weather pattern (20, '^(dwd($|_)|...') does not take,
--     so the catch-all (90) gave them roads;
--   - both DWD families had no terms link: the ingestor writes no offer_url
--     to its catalogue rows (ingestor.register_feed sets no offer_url, so a
--     value written here stays), and contract.source's terms_url is it;
--   - none had a changes statement (it is the register row's).
--
-- 1. public.source_register: one row per family. A register id has no '-'
--    (the table's check), so each is the family's key with '_' for '-', as
--    0342 keyed bochum-baustellen. Every column is COPIED from the register
--    row of the family's old key, not retyped:
--      dwd_warnungen_gemeinden, dwd_cap_en  <- dwd (the row of the old keys
--        dwd_warnings and dwd_warnings_en, whose catalogue licence id is dwd):
--        CC BY 4.0, consumer, non_commercial, commercial, "Quelle: Deutscher
--        Wetterdienst", https://www.dwd.de/copyright, no change marker (the
--        old row states none);
--      delfi_punctuality  <- delfi_rt_tu (the punctuality figures are area
--        aggregates of the trip updates): CC BY-SA, share-alike, consumer and
--        non_commercial only (no commercial), "Echtzeitdaten: DELFI e.V. via
--        Mobilithek, CC BY-SA, bearbeitet", changes statement "bearbeitet",
--        the old row's source page.
--    verified_on and register_version are the ruling's date (2026-12-22), as
--    0404 dated its rows by their ruling.
-- 2. public.feed_source_links: each family's catalogue row links to its row.
-- 3. public.contract_source_domains: '^(dwd-warnungen-gemeinden|dwd-cap-en)$'
--    -> weather at 25, those two keys alone, the way 0343 mapped tripupdates;
--    the view is written again with 0343's rows and the new one. No other
--    source changes domain (the db test compares every source before and
--    after); delfi-punctuality is transit already (60).
-- 4. public.feed_catalog.offer_url of the two DWD families, where it is
--    empty: the dwd register row's source_url (the terms page the old key
--    dwd_warnings links). Two rows, row locks only.
-- A closing check refuses the migration when a copied row does not hold the
-- ruling (a source row missing, a class too many or too few).
--
-- Not done here, and why: the ruling's share-alike link for
-- delfi-punctuality (the CC BY-SA 4.0 licence page). contract.source and
-- viafrei-api's source read write the Impressum, where the share-alike offer
-- is redeemed, for every share-alike source (38 on production); no register
-- column carries a per-source link, so that is a reader's change, not a row.
-- The catalogue's licence label of the DWD families, 'Creative Commons
-- Attribution 4.0' (CC BY 4.0 spelled out, linked by 0400), is the
-- ingestor's: register_feed rewrites it on every start.
--
-- Idempotent: the inserts skip a row already there, the view is replaced, the
-- update takes only an empty link. create or replace view takes an ACCESS
-- EXCLUSIVE lock on the view; readers hold it for one statement, lock_timeout
-- bounds the wait.
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   re-run 0343's create or replace view public.contract_source_domains;
--   delete from public.feed_source_links where feed_key in ('dwd-warnungen-gemeinden', 'dwd-cap-en', 'delfi-punctuality');
--   delete from public.source_register where source_id in ('dwd_warnungen_gemeinden', 'dwd_cap_en', 'delfi_punctuality');
--   update public.feed_catalog set offer_url = null
--    where feed_key in ('dwd-warnungen-gemeinden', 'dwd-cap-en') and published_by = 'ingestor' and offer_url = 'https://www.dwd.de/copyright';
--   delete from schema_migrations where version = 410;
--   commit;

set local lock_timeout = '5s';

insert into public.source_register (source_id, attribution_text, source_url, licence_label, share_alike, share_alike_database, changes_statement, use_classes, consumer_answers_only, no_redistribution, verified_on, register_version)
select n.source_id, g.attribution_text, g.source_url, g.licence_label, g.share_alike, g.share_alike_database, g.changes_statement, g.use_classes,
       g.consumer_answers_only, g.no_redistribution, '2026-12-22'::date, '2026-12-22'::date
  from (values ('dwd_warnungen_gemeinden', 'dwd'), ('dwd_cap_en', 'dwd'), ('delfi_punctuality', 'delfi_rt_tu')) n(source_id, copied_from)
  join public.source_register g on g.source_id = n.copied_from
on conflict (source_id) do nothing;

insert into public.feed_source_links (feed_key, source_id) values
  ('dwd-warnungen-gemeinden', 'dwd_warnungen_gemeinden'),
  ('dwd-cap-en', 'dwd_cap_en'),
  ('delfi-punctuality', 'delfi_punctuality')
on conflict (feed_key) do nothing;

create or replace view public.contract_source_domains as
select t.priority, t.pattern, t.domain
  from (values
    (10, '^viafrei_rules$', 'rules'),
    (15, '^viafrei_watch$', 'service'),
    (20, '^(dwd($|_)|mobilithek_roadweather_)', 'weather'),
    (25, '^(dwd-warnungen-gemeinden|dwd-cap-en)$', 'weather'),
    (30, '(afir|ocpdb|tankerkoenig|h2_stations|hydrogen|emobility|charg|bnetza_lsr)', 'energy'),
    (35, '^h2_mobility$', 'energy'),
    (40, '(park|_pls$|_pr_|truckpark|toll_collect_sid|trk_lkw|reisebus|lieferzonen)', 'parking'),
    (50, '^(geonames|destatis_.*|bkg_.*|osm|osm_streets|ags_.*)$', 'places'),
    (55, '(^db_fasta$|aufzug|lifts|^openstation_|^bfrk_)', 'accessibility'),
    (60, '(delfi|^db_|gtfs|siri|_rt$|^vbb|^vrn|flix|bfrk|haltestellen|lifts|openstation|mvv_|vdv|streckennetz|underground|^vbn_|^gbfs_)', 'transit'),
    (65, '^tripupdates$', 'transit'),
    (90, '.', 'roads')
  ) as t(priority, pattern, domain);

update public.feed_catalog c
   set offer_url = g.source_url
  from public.source_register g
 where g.source_id = 'dwd'
   and c.feed_key in ('dwd-warnungen-gemeinden', 'dwd-cap-en')
   and c.published_by = 'ingestor'
   and coalesce(c.offer_url, '') = '';

do $$
begin
  if (select count(*) from public.source_register g
       where (g.source_id in ('dwd_warnungen_gemeinden', 'dwd_cap_en')
              and g.use_classes = array['consumer', 'non_commercial', 'commercial'] and not g.share_alike
              and g.attribution_text = 'Quelle: Deutscher Wetterdienst' and g.source_url = 'https://www.dwd.de/copyright')
          or (g.source_id = 'delfi_punctuality'
              and g.use_classes = array['consumer', 'non_commercial'] and g.share_alike and g.changes_statement = 'bearbeitet'
              and g.attribution_text = 'Echtzeitdaten: DELFI e.V. via Mobilithek, CC BY-SA, bearbeitet')) <> 3 then
    raise exception '0410: the register rows of dwd-warnungen-gemeinden, dwd-cap-en and delfi-punctuality do not hold the ruling of 2026-12-22';
  end if;
end $$;
