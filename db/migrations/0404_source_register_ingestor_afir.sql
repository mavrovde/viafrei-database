-- The source register rows of viafrei-ingestor's 37 shown AFIR charging
-- families (the data steward's 52 licence rulings of 2026-12-20, register
-- skill "AFIR on Mobilithek: the unstated confidentiality marking, and 52
-- licence rulings"). Production 2026-12-21, read only: none of the 52 had a
-- source_register row, so viafrei-api's gate read their use classes as empty
-- and refused every one as unreviewed; their rows landed and no page or tool
-- answer carried them.
--
-- 1. public.source_register: one row per shown family, keyed by the family's
--    own name. attribution_text and licence_label are the ingestor config's
--    licence.attribution and licence.label word for word (a register row's
--    text overrides the catalogue's in contract_sources);
--    test/families/afir-ingestor-licences.json is the configs' copy
--    (scripts/afir-ingestor-licences.ts) and the test holds the rows to it.
--    source_url is the platform's home page: an offer page names an offer id,
--    which no file of this repository carries; the catalogue row keeps the
--    offer page as the family's terms link.
--    Use classes, by the ruling's class:
--      A  NO_LICENSE, AFIR Art. 20 basis (15): consumer (answers only, no sale);
--      C  open data, no named licence (15): consumer (no sale, no B2B, no export);
--      D  CC0 1.0, companies (3): consumer, non_commercial, commercial;
--      D  CC0 1.0, private persons (4, P1-P4): consumer (no sale until a
--         data-protection ruling).
-- 2. public.feed_source_links (0398): each family's catalogue row links to its
--    own register row. The catalogue's licence_id is the licence the ingestor
--    names (15 families share each), not a register id, so without the link
--    the join would find no row, or one row for fifteen families.
--
-- Held, no row (class B, restricted use, no terms published; the ruling's 15):
--   afir_chargepool_gmbh_dyn, afir_chargepool_gmbh_stat, afir_enerando_stat, afir_esploro_projects_dyn,
--   afir_esploro_projects_stat, afir_hoba_green_energy_stat, afir_prox_it_dyn, afir_prox_it_stat,
--   afir_rehl_energy_dyn, afir_rehl_energy_stat, afir_smartops_dyn, afir_smartops_stat,
--   afir_solar_bewegt_stat, afir_tiger_energy_project_dyn, afir_tiger_energy_project_stat.
-- source_rules rule 1 excludes them as before; without a register row they
-- stay unreviewed in any case.
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   delete from public.feed_source_links where feed_key ~ '^afir_' and source_id = feed_key;
--   delete from public.source_register where source_id ~ '^afir_' and register_version = '2026-12-20';
--   delete from schema_migrations where version = 404;
--   commit;
-- Nothing else reads the rows: the families fall back to unreviewed, as before.

set local lock_timeout = '5s';

insert into public.source_register (source_id, attribution_text, source_url, licence_label, share_alike, share_alike_database, changes_statement, use_classes, consumer_answers_only, no_redistribution, verified_on, register_version) values
  ('afir_ahbet_dyn', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: AH Beteiligungsgesellschaft mbH) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_ahbet_stat', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: AH Beteiligungsgesellschaft mbH) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_privat_laden_01_dyn', 'Ladepunkte und Verfügbarkeit: Privatperson via Mobilithek, CC0 1.0',
   'https://mobilithek.info/', 'CC0 1.0', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_privat_laden_01_stat', 'Ladepunkte und Verfügbarkeit: Privatperson via Mobilithek, CC0 1.0',
   'https://mobilithek.info/', 'CC0 1.0', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_enerando_chargepool_stat', 'Ladepunkte und Verfügbarkeit: ENERANDO Technologies GmbH (Chargepool) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_eulektro_dyn', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_eulektro_stat', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_evry_dyn', 'Ladepunkte und Verfügbarkeit: Evry Operations GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_evry_stat', 'Ladepunkte und Verfügbarkeit: Evry Operations GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_privat_laden_02_stat', 'Ladepunkte und Verfügbarkeit: Privatperson via Mobilithek, CC0 1.0',
   'https://mobilithek.info/', 'CC0 1.0', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_heinrich_koch_dyn', 'Ladepunkte und Verfügbarkeit: Heinrich Koch Internationale Spedition GmbH & Co. KG via Mobilithek, CC0 1.0',
   'https://mobilithek.info/', 'CC0 1.0', false, false, null, array['consumer', 'non_commercial', 'commercial'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_heinrich_koch_stat', 'Ladepunkte und Verfügbarkeit: Heinrich Koch Internationale Spedition GmbH & Co. KG via Mobilithek, CC0 1.0',
   'https://mobilithek.info/', 'CC0 1.0', false, false, null, array['consumer', 'non_commercial', 'commercial'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_innocept_stat', 'Ladepunkte und Verfügbarkeit: innocept mobility GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_inselwerke_dyn', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: Inselwerke eG) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_inselwerke_stat', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: Inselwerke eG) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_ladegmbh_dyn', 'Ladepunkte und Verfügbarkeit: LADE GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_ladegmbh_stat', 'Ladepunkte und Verfügbarkeit: LADE GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_ladesonne_dyn', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: Ladesonne GmbH & Co. KG) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_ladesonne_stat', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: Ladesonne GmbH & Co. KG) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_m8mit_dyn', 'Ladepunkte und Verfügbarkeit: msu solutions GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_m8mit_stat', 'Ladepunkte und Verfügbarkeit: msu solutions GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_midorion_dyn', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: Midorion) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_midorion_stat', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: Midorion) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_parklade_dyn', 'Ladepunkte und Verfügbarkeit: ParkLade via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_parklade_stat', 'Ladepunkte und Verfügbarkeit: ParkLade via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_privat_laden_03_stat', 'Ladepunkte und Verfügbarkeit: Privatperson via Mobilithek, CC0 1.0',
   'https://mobilithek.info/', 'CC0 1.0', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_planungsbuero_jansen_stat', 'Ladepunkte und Verfügbarkeit: Planungsbüro Jansen GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_pump_dyn', 'Ladepunkte und Verfügbarkeit: 800 Volt Technologies GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_rmbet_dyn', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: R & M Beteiligungsgesellschaft mbH) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_rmbet_stat', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: R & M Beteiligungsgesellschaft mbH) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_sonnenstrom_dyn', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: Sonnenstrom-Saarpfalz-OHG) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_sonnenstrom_stat', 'Ladepunkte und Verfügbarkeit: Eulektro GmbH (Betreiber: Sonnenstrom-Saarpfalz-OHG) via Mobilithek (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)',
   'https://mobilithek.info/', 'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_stadtwerke_leipzig_dyn', 'Ladepunkte und Verfügbarkeit: Stadtwerke Leipzig GmbH via Mobilithek, CC0 1.0',
   'https://mobilithek.info/', 'CC0 1.0', false, false, null, array['consumer', 'non_commercial', 'commercial'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_stadtwerke_leipzig_stat', 'Ladepunkte und Verfügbarkeit: Stadtwerke Leipzig GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_virta_dyn', 'Ladepunkte und Verfügbarkeit: Virta International GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_virta_stat', 'Ladepunkte und Verfügbarkeit: Virta International GmbH via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date),
  ('afir_widu_muehlenbau_stat', 'Ladepunkte und Verfügbarkeit: WIDU Mühlenbau via Mobilithek, Open Data (freie Nutzung)',
   'https://mobilithek.info/', 'Open Data (freie Nutzung), keine benannte Lizenz', false, false, null, array['consumer'], false, false, '2026-12-20'::date, '2026-12-20'::date);

insert into public.feed_source_links (feed_key, source_id) values
  ('afir_ahbet_dyn', 'afir_ahbet_dyn'),
  ('afir_ahbet_stat', 'afir_ahbet_stat'),
  ('afir_privat_laden_01_dyn', 'afir_privat_laden_01_dyn'),
  ('afir_privat_laden_01_stat', 'afir_privat_laden_01_stat'),
  ('afir_enerando_chargepool_stat', 'afir_enerando_chargepool_stat'),
  ('afir_eulektro_dyn', 'afir_eulektro_dyn'),
  ('afir_eulektro_stat', 'afir_eulektro_stat'),
  ('afir_evry_dyn', 'afir_evry_dyn'),
  ('afir_evry_stat', 'afir_evry_stat'),
  ('afir_privat_laden_02_stat', 'afir_privat_laden_02_stat'),
  ('afir_heinrich_koch_dyn', 'afir_heinrich_koch_dyn'),
  ('afir_heinrich_koch_stat', 'afir_heinrich_koch_stat'),
  ('afir_innocept_stat', 'afir_innocept_stat'),
  ('afir_inselwerke_dyn', 'afir_inselwerke_dyn'),
  ('afir_inselwerke_stat', 'afir_inselwerke_stat'),
  ('afir_ladegmbh_dyn', 'afir_ladegmbh_dyn'),
  ('afir_ladegmbh_stat', 'afir_ladegmbh_stat'),
  ('afir_ladesonne_dyn', 'afir_ladesonne_dyn'),
  ('afir_ladesonne_stat', 'afir_ladesonne_stat'),
  ('afir_m8mit_dyn', 'afir_m8mit_dyn'),
  ('afir_m8mit_stat', 'afir_m8mit_stat'),
  ('afir_midorion_dyn', 'afir_midorion_dyn'),
  ('afir_midorion_stat', 'afir_midorion_stat'),
  ('afir_parklade_dyn', 'afir_parklade_dyn'),
  ('afir_parklade_stat', 'afir_parklade_stat'),
  ('afir_privat_laden_03_stat', 'afir_privat_laden_03_stat'),
  ('afir_planungsbuero_jansen_stat', 'afir_planungsbuero_jansen_stat'),
  ('afir_pump_dyn', 'afir_pump_dyn'),
  ('afir_rmbet_dyn', 'afir_rmbet_dyn'),
  ('afir_rmbet_stat', 'afir_rmbet_stat'),
  ('afir_sonnenstrom_dyn', 'afir_sonnenstrom_dyn'),
  ('afir_sonnenstrom_stat', 'afir_sonnenstrom_stat'),
  ('afir_stadtwerke_leipzig_dyn', 'afir_stadtwerke_leipzig_dyn'),
  ('afir_stadtwerke_leipzig_stat', 'afir_stadtwerke_leipzig_stat'),
  ('afir_virta_dyn', 'afir_virta_dyn'),
  ('afir_virta_stat', 'afir_virta_stat'),
  ('afir_widu_muehlenbau_stat', 'afir_widu_muehlenbau_stat');
