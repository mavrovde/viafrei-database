-- data_status_families: a status row in control.data_status for every loaded source family that the ledgers
-- carry under another key (viafrei-api #154).
--
-- control.data_status (the baseline view over control.feed_state) has a row per LEDGER key: a feed's or an ingest
-- run's key. The API builds each family's version, Last-Modified and ETag from the family's row, keyed on the
-- family's source id (contract_sources.source_ref), and a family whose data is loaded under another key has none:
-- production, read only, 2026-11-29, 45 families of contract_sources without a row (43 the API's source rules do not
-- exclude). So its answers carry no ETag and never answer 304, and its freshness reads "never loaded".
--
-- Of the 45, 14 are Mobilithek catalogue rows that are disabled and have no run at all (db_bahnpark,
-- park_by_lkw_dyn, park_dortmund_dyn, park_kiel_dyn, park_sh_truck, park_sh_truck_dyn, park_thiersheim_dyn,
-- roadweather_sh_dyn, roadweather_sh_static, routing_vmz_rheinmain, traffic_koeln_dyn, traffic_koeln_static,
-- truckpark_occ, truckpark_sid_static): nothing is loaded, so they stay without a row, which is the truth. The
-- other 31 are loaded, under the keys below.
--
-- control.family_status_sources names, per family, the ledger row(s) whose loads ARE the family's loads, and the
-- loader that keeps them current from now on; nothing is copied, so a family's row moves the moment its loader's
-- run is folded into control.feed_state (0306's trigger), with no second writer to forget:
--   ledger feed / ingest  the family's row is the fold of these control.feed_state rows: last_changed_at the latest
--                         change of any of them, held_since the OLDEST confirmation (a family is confirmed when
--                         every part of it is), cadence the longest, paused when every part is, stale when any
--                         part is. A family loaded under several keys moves its version when any part changes (a
--                         cached answer then ends early, never late);
--   ledger rules          the curated driving rules, loaded by viafrei-database migrations (0310 and after): their
--                         newest reviewed_on, read from the tables, so the migration that edits a rule moves it;
--   ledger constant       data shipped as a constant of the main app, no table and no loader: changed_at, the
--                         instant the constant last changed, moved by the migration that records a new one.
-- A family that has a ledger row of its own (its key IS a feed or ingest key) is never folded again: its own row
-- wins, so a mapping row can never shadow or duplicate a real one.
--
-- THE MAPPING (production, 2026-11-29; last load = the mapped row's last_changed_at today):
--   bast_lcl                       ingest tmc_lcl              main app ingest, the TMC LCL load (2026-10-12)
--   bkg_gvisys, geonames           ingest gazetteer            main app ingest, the gazetteer load (gazetteer_places)
--   delfi_zhv                      ingest zhv, gazetteer       main app ingest-zhv, and the gazetteer load of its places
--   db_timetables                  ingest db_station_boards    main app ingest, the DB station boards
--   flix_transit                   feed flix-* (7 keys)        viafrei-ingestor, the FlixBus/FlixTrain GTFS and its RT
--   osm                            ingest osm_pois, osm_addresses, osm_boundary, osm_streets   the OSM extract loads
--   osm_underground_stations       ingest osm_pois, zhv        the match of OSM stations to zHV stops (0255) reads both
--   parkapi_bw_* (15)              feed parkapi_bw             main app ingest-mobilithek, the one ParkAPI BW cycle
--   hh_tld                         feed hh_lichtsignalanlagen  main app road context, the overlay of the LSBG lights
--   leipzig_pr_standorte           feed leipzig_pr             main app ingest-mobilithek, its facilities licence
--   muenchen_3l_zonen              feed muenchen_lieferzonen   main app road context, the overlay of the delivery zones
--   polizei_hamburg_lms            feed nms_events             main app ingest-mobilithek, the NMS data set carries it
--   viafrei_watch                  ingest watch_notifier       main app ingest, the watch notifier
--   viafrei_rules                  rules                       viafrei-database migrations (driving_rule_*, lez_list_entries)
--   destatis_gv_laender            constant 2026-11-03 17:01:27Z   main app constant (domain/places/laender.ts)
--   dbinfrago_streckennetz         constant 2026-11-08 19:08:39Z   main app generated asset (rail-infrago.ts)
--
-- The view keeps every column, type and row it had; the family rows are added with ledger 'family'. Readers that
-- select a ledger ('feed', 'ingest') see what they saw. A reader of every paused row sees a family row too, when
-- every part of the family is paused.
--
-- rollback:
--   create or replace view control.data_status as the baseline's select (db/baseline/0293_baseline.sql);
--   drop view if exists control.ledger_status;
--   drop table if exists control.family_status_sources;
--   delete from schema_migrations where version = 360;

set local lock_timeout = '5s';

create table if not exists control.family_status_sources (
    family     text not null check (family ~ '^[a-z][a-z0-9_]{0,63}$'),
    ledger     text not null check (ledger in ('feed', 'ingest', 'rules', 'constant')),
    key        text not null check (btrim(key) <> ''),
    changed_at timestamptz,
    loader     text not null check (btrim(loader) <> ''),
    primary key (family, ledger, key),
    check ((ledger = 'constant') = (changed_at is not null)),
    check (ledger not in ('rules', 'constant') or key = family)
);

revoke all on table control.family_status_sources from public;

comment on table control.family_status_sources is 'Per source family, the ledger rows whose loads are its loads (feed, ingest), or how its data is dated without one (rules: the driving rules'' newest review; constant: changed_at), and the loader that keeps it current. control.data_status folds them into one row per family, ledger ''family'' (0360). Written only by migrations.';

insert into control.family_status_sources (family, ledger, key, changed_at, loader) values
  ('bast_lcl', 'ingest', 'tmc_lcl', null, 'main app ingest: the TMC Location Code List load (tmc_locations)'),
  ('bkg_gvisys', 'ingest', 'gazetteer', null, 'main app ingest: the gazetteer load (gazetteer_places, ags_regions)'),
  ('geonames', 'ingest', 'gazetteer', null, 'main app ingest: the gazetteer load (gazetteer_places)'),
  ('delfi_zhv', 'ingest', 'zhv', null, 'main app ingest-zhv: the zentrales Haltestellenverzeichnis load'),
  ('delfi_zhv', 'ingest', 'gazetteer', null, 'main app ingest: the gazetteer load of the zHV places'),
  ('db_timetables', 'ingest', 'db_station_boards', null, 'main app ingest: the DB station boards'),
  ('flix_transit', 'feed', 'flix-agencies', null, 'viafrei-ingestor: the FlixBus/FlixTrain GTFS'),
  ('flix_transit', 'feed', 'flix-stops', null, 'viafrei-ingestor: the FlixBus/FlixTrain GTFS'),
  ('flix_transit', 'feed', 'flix-routes', null, 'viafrei-ingestor: the FlixBus/FlixTrain GTFS'),
  ('flix_transit', 'feed', 'flix-trips', null, 'viafrei-ingestor: the FlixBus/FlixTrain GTFS'),
  ('flix_transit', 'feed', 'flix-stop-times', null, 'viafrei-ingestor: the FlixBus/FlixTrain GTFS'),
  ('flix_transit', 'feed', 'flix-service-dates', null, 'viafrei-ingestor: the FlixBus/FlixTrain GTFS'),
  ('flix_transit', 'feed', 'flix-trip-updates', null, 'viafrei-ingestor: the FlixBus/FlixTrain GTFS-RT'),
  ('osm', 'ingest', 'osm_pois', null, 'main app ingest: the OpenStreetMap extract (places of interest)'),
  ('osm', 'ingest', 'osm_addresses', null, 'main app ingest: the OpenStreetMap extract (addresses)'),
  ('osm', 'ingest', 'osm_boundary', null, 'main app ingest: the OpenStreetMap extract (boundary)'),
  ('osm', 'ingest', 'osm_streets', null, 'main app ingest: the OpenStreetMap extract (streets)'),
  ('osm_underground_stations', 'ingest', 'osm_pois', null, 'main app ingest: the OSM extract the station match reads (0255)'),
  ('osm_underground_stations', 'ingest', 'zhv', null, 'main app ingest-zhv: the stops the station match reads (0255)'),
  ('parkapi_bw_aalen', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_buchen', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_freiburg', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_friedrichshafen', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_heidelberg', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_herrenberg', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_karlsruhe', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_konstanz', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_mannheim', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_pbw', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_p_m_bw', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_stuttgart', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_ulm', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_vrn', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('parkapi_bw_vrs', 'feed', 'parkapi_bw', null, 'main app ingest-mobilithek: the ParkAPI BW cycle'),
  ('hh_tld', 'feed', 'hh_lichtsignalanlagen', null, 'main app road context: the TLD overlay of the Hamburg traffic lights'),
  ('leipzig_pr_standorte', 'feed', 'leipzig_pr', null, 'main app ingest-mobilithek: the Leipzig P+R feed, its facilities'),
  ('muenchen_3l_zonen', 'feed', 'muenchen_lieferzonen', null, 'main app road context: the sensor overlay of the Munich delivery zones'),
  ('polizei_hamburg_lms', 'feed', 'nms_events', null, 'main app ingest-mobilithek: the NMS data set of VIZ.NRW that carries the Hamburg police messages'),
  ('viafrei_watch', 'ingest', 'watch_notifier', null, 'main app ingest: the watch notifier'),
  ('viafrei_rules', 'rules', 'viafrei_rules', null, 'viafrei-database migrations: driving_rule_topics, driving_rule_facts, lez_list_entries (reviewed_on)'),
  ('destatis_gv_laender', 'constant', 'destatis_gv_laender', '2026-11-03 17:01:27+00', 'main app constant: domain/places/laender.ts; a new figure moves changed_at in a migration'),
  ('dbinfrago_streckennetz', 'constant', 'dbinfrago_streckennetz', '2026-11-08 19:08:39+00', 'main app generated asset: presentation/generated/rail-infrago.ts; a new build moves changed_at in a migration')
on conflict (family, ledger, key) do update set changed_at = excluded.changed_at, loader = excluded.loader;

-- The baseline's select, unchanged, under its own name: data_status reads it in both branches, and as a plain view
-- (not a CTE) it is inlined, so a reader's ledger and key reach control.feed_state as before (feed_checks asks one
-- key per catalogue row; a materialized CTE would compute every row for each).
create or replace view control.ledger_status as
 SELECT fs.ledger,
    fs.key,
    fs.budget_key,
    COALESCE(c.cadence_s, fs.cadence_s) AS cadence_s,
    fs.next_due_at,
    fs.last_success_at AS held_since,
    (EXTRACT(epoch FROM (now() - fs.last_success_at)))::bigint AS held_age_s,
    fs.last_changed_at,
    (pr.reason IS NOT NULL) AS paused,
    pr.reason AS pause_reason,
        CASE
            WHEN (pr.reason = 'budget'::text) THEN fs.last_refusal
            ELSE NULL::text
        END AS budget_hit,
        CASE pr.reason
            WHEN 'owner'::text THEN pr.owner_since
            WHEN 'hold'::text THEN (bs.held_until - make_interval(secs => (b.hold_s)::double precision))
            WHEN 'budget'::text THEN fs.refused_since
            ELSE NULL::timestamp with time zone
        END AS paused_since,
        CASE pr.reason
            WHEN 'hold'::text THEN bs.held_until
            WHEN 'budget'::text THEN COALESCE(( SELECT (r.at + make_interval(secs => (((COALESCE(r.wait_ms, 0))::numeric / 1000.0))::double precision))
               FROM control.refusals r
              WHERE (r.subject = fs.key)
              ORDER BY r.at DESC
             LIMIT 1), ( SELECT (r.at + make_interval(secs => (((COALESCE(r.wait_ms, 0))::numeric / 1000.0))::double precision))
               FROM control.refusals r
              WHERE (r.budget_key = fs.budget_key)
              ORDER BY r.at DESC
             LIMIT 1))
            ELSE NULL::timestamp with time zone
        END AS resumes_at,
    ((pr.reason IS NULL) AND (fs.last_success_at IS NOT NULL) AND (COALESCE(c.cadence_s, fs.cadence_s) IS NOT NULL) AND ((now() - fs.last_success_at) > make_interval(secs => ((3 * COALESCE(c.cadence_s, fs.cadence_s)))::double precision))) AS stale
   FROM ((((control.feed_state fs
     LEFT JOIN public.feed_catalog c ON (((fs.ledger = 'feed'::text) AND (c.feed_key = fs.key))))
     LEFT JOIN control.budget_state bs ON ((bs.budget_key = fs.budget_key)))
     LEFT JOIN control.budgets b ON ((b.budget_key = fs.budget_key)))
     CROSS JOIN LATERAL ( SELECT o.since AS owner_since,
                CASE
                    WHEN (o.since IS NOT NULL) THEN 'owner'::text
                    WHEN (bs.held_until > now()) THEN 'hold'::text
                    WHEN (fs.refused_since IS NOT NULL) THEN 'budget'::text
                    ELSE NULL::text
                END AS reason
           FROM ( SELECT COALESCE(( SELECT ss.paused_at
                           FROM public.source_schedule ss
                          WHERE ((ss.source_key = fs.key) AND (ss.state = 'paused'::text))
                          ORDER BY ss.paused_at
                         LIMIT 1), ( SELECT rc.changed_at
                           FROM public.runtime_config rc
                          WHERE ((rc.key = ANY (ARRAY[(('source.'::text || fs.key) || '.paused'::text), (('mobilithek.'::text || fs.key) || '.paused'::text)])) AND (rc.value = 'true'::text))
                          ORDER BY rc.changed_at
                         LIMIT 1)) AS since) o) pr);

revoke all on table control.ledger_status from public;

comment on view control.ledger_status is 'control.data_status as the baseline defined it: one row per ledger key of control.feed_state, with its pause and staleness. Read by control.data_status (0360); readers read data_status.';

create or replace view control.data_status as
 SELECT l.ledger, l.key, l.budget_key, l.cadence_s, l.next_due_at, l.held_since, l.held_age_s,
    l.last_changed_at, l.paused, l.pause_reason, l.budget_hit, l.paused_since, l.resumes_at, l.stale
   FROM control.ledger_status l
UNION ALL
 SELECT 'family'::text, p.family, NULL::text, max(p.cadence_s), min(p.next_due_at),
    CASE WHEN bool_and(p.held_since IS NOT NULL) THEN min(p.held_since) END,
    CASE WHEN bool_and(p.held_since IS NOT NULL) THEN (EXTRACT(epoch FROM (now() - min(p.held_since))))::bigint END,
    max(p.last_changed_at), bool_and(p.paused), CASE WHEN bool_and(p.paused) THEN min(p.pause_reason) END,
    NULL::text, NULL::timestamp with time zone, NULL::timestamp with time zone, bool_or(p.stale)
   FROM ( SELECT f.family, x.cadence_s, x.next_due_at, x.held_since, x.last_changed_at, x.paused, x.pause_reason, x.stale
           FROM control.family_status_sources f
           JOIN control.ledger_status x ON x.ledger = f.ledger AND x.key = f.key
        UNION ALL
         SELECT f.family, NULL::integer, NULL::timestamp with time zone, d.at, d.at, false, NULL::text, false
           FROM control.family_status_sources f
           CROSS JOIN LATERAL ( SELECT CASE f.ledger
                    WHEN 'constant'::text THEN f.changed_at
                    ELSE ( SELECT (max(r.on_day)::timestamp without time zone AT TIME ZONE 'UTC'::text)
                             FROM ( SELECT max(t.reviewed_on) AS on_day FROM public.driving_rule_topics t
                                    UNION ALL SELECT max(k.reviewed_on) FROM public.driving_rule_facts k
                                    UNION ALL SELECT max(e.reviewed_on) FROM public.lez_list_entries e) r)
                END AS at) d
          WHERE f.ledger = ANY (ARRAY['rules'::text, 'constant'::text]) AND d.at IS NOT NULL) p
  WHERE NOT EXISTS (SELECT FROM control.feed_state y WHERE y.key = p.family)
  GROUP BY p.family;

comment on view control.data_status is 'Per ledger key (feed, ingest: control.feed_state with its pause and staleness), and per source family loaded under other keys (ledger ''family'', folded from control.family_status_sources, 0360): the data''s last change, its confirmation, cadence and pause.';
