-- The register rows of eleven open lists of cities and districts: loading zones and
-- coach parking (Hamburg, Köln, Rostock, Karlsruhe) and cycle routes, junctions and
-- paths (Hamburg, Münsterland, Krefeld, Viersen, Freiburg, Augsburg, Wuppertal).
--
-- Data-steward ruling of 2026-12-24. Each row is written word for word as ruled.
-- All eleven may be stored, passed on and sold, raw, derived and aggregated, with
-- their line; none is share-alike:
--   dl-de/by-2-0  (hh_ladezonen, hh_radrouten, freiburg_radnetz): the line names the
--                 licence's text (2) and that the data was changed (3);
--   CC BY 4.0     (karlsruhe_busparkplaetze, augsburg_radwege, wuppertal_radwege): the
--                 licence link stands beside the line wherever it is shown;
--   dl-de/zero-2-0 and CC0 1.0 (the other five): no duty, the line is our custom.
--
-- A register id has no '-' (the table's check), so each is the feed's key with '_'
-- for '-', and feed_source_links ties the two, as 0410 did. From then on the credit
-- of these feeds is the register's line, not the catalogue's own.
--
-- Idempotent: a row already there is left as it is.
--
-- rollback:
--   delete from public.feed_source_links where feed_key in ('hh-ladezonen', 'koeln-busparkplaetze', 'rostock-reisebusparkplaetze', 'karlsruhe-busparkplaetze', 'hh-radrouten', 'muensterland-radknotenpunkte', 'krefeld-radknotenpunkte', 'viersen-radrouten', 'freiburg-radnetz', 'augsburg-radwege', 'wuppertal-radwege');
--   delete from public.source_register where source_id in ('hh_ladezonen', 'koeln_busparkplaetze', 'rostock_reisebusparkplaetze', 'karlsruhe_busparkplaetze', 'hh_radrouten', 'muensterland_radknotenpunkte', 'krefeld_radknotenpunkte', 'viersen_radrouten', 'freiburg_radnetz', 'augsburg_radwege', 'wuppertal_radwege');
--   delete from schema_migrations where version = 445;

set local lock_timeout = '5s';

insert into public.source_register (source_id, attribution_text, source_url, licence_label, share_alike, share_alike_database, changes_statement, use_classes, consumer_answers_only, no_redistribution, verified_on, register_version)
select v.source_id, v.attribution_text, v.source_url, v.licence_label, false, false, v.changes_statement,
       array['consumer', 'non_commercial', 'commercial'], false, false, '2026-12-24'::date, '2026-12-24'::date
  from (values
    ('hh_ladezonen', 'Quellenvermerk: Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende, Datenlizenz Deutschland – Namensnennung – Version 2.0 (www.govdata.de/dl-de/by-2-0), Datensatz: https://suche.transparenz.hamburg.de/dataset/liefer-und-ladezonen-hamburg1, bearbeitet', 'https://suche.transparenz.hamburg.de/dataset/liefer-und-ladezonen-hamburg1', 'dl-de/by-2-0', 'bearbeitet'),
    ('koeln_busparkplaetze', 'Daten: Stadt Köln, Datenlizenz Deutschland – Zero – Version 2.0 (www.govdata.de/dl-de/zero-2-0)', 'https://open.nrw/dataset/busparkplatze-in-koln-k', 'dl-de/zero-2-0', null),
    ('rostock_reisebusparkplaetze', 'Daten: Hanse- und Universitätsstadt Rostock, CC0 1.0 (https://www.opendata-hro.de/dataset/reisebusparkplaetze_terminals)', 'https://www.opendata-hro.de/dataset/reisebusparkplaetze_terminals', 'CC0 1.0', null),
    ('karlsruhe_busparkplaetze', 'Busparkplätze: Stadt Karlsruhe, Tiefbauamt – Digitale Mobilität, CC BY 4.0, bearbeitet', 'https://www.govdata.de/daten/-/details/busparkplatzec886f', 'CC BY 4.0', 'bearbeitet'),
    ('hh_radrouten', 'Radnetz Hamburg: Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende, Datenlizenz Deutschland – Namensnennung – Version 2.0 (www.govdata.de/dl-de/by-2-0), bearbeitet', 'https://suche.transparenz.hamburg.de/dataset/radnetz-hamburg3', 'dl-de/by-2-0', 'bearbeitet'),
    ('muensterland_radknotenpunkte', 'Radwege-Knotenpunktnetz Münsterland: Stadt Münster (Daten: Landesbehörden NRW, Radroutenplaner NRW), Datenlizenz Deutschland – Zero – Version 2.0, bearbeitet', 'https://opendata.stadt-muenster.de/dataset/radwege-knotenpunktnetz-im-m%C3%BCnsterland', 'dl-de/zero-2-0', 'bearbeitet'),
    ('krefeld_radknotenpunkte', 'Radknotenpunkte: Stadt Krefeld, Datenlizenz Deutschland – Zero – Version 2.0, bearbeitet', 'https://registry.gdi-de.org/id/de.nw/74e928b4-242a-47cf-aba2-f548b20dd47e', 'dl-de/zero-2-0', 'bearbeitet'),
    ('viersen_radrouten', 'Radrouten: Kreis Viersen, Datenlizenz Deutschland – Zero – Version 2.0, bearbeitet', 'https://registry.gdi-de.org/id/de.nw/543c87d2-f37e-4753-8fc8-2867ab391b46', 'dl-de/zero-2-0', 'bearbeitet'),
    ('freiburg_radnetz', 'Radwegenetz — Datengrundlage: Stadt Freiburg, www.freiburg.de, Datenlizenz Deutschland – Namensnennung – Version 2.0 (www.govdata.de/dl-de/by-2-0), bearbeitet', 'https://registry.gdi-de.org/id/de.bw.fr/e9b20a29-c7af-4e0b-89db-569b6ae42bbd', 'dl-de/by-2-0', 'bearbeitet'),
    ('augsburg_radwege', 'Radwege: Stadt Augsburg, CC BY 4.0, bearbeitet', 'https://open.bydata.de/datasets/radwege-augsburg', 'CC BY 4.0', 'bearbeitet'),
    ('wuppertal_radwege', 'Radwege: Stadt Wuppertal, Ressort Vermessung, Katasteramt und Geodaten, CC BY 4.0, bearbeitet', 'https://www.offenedaten-wuppertal.de/dataset/radwege-wuppertal', 'CC BY 4.0', 'bearbeitet')
  ) v(source_id, attribution_text, source_url, licence_label, changes_statement)
on conflict (source_id) do nothing;

insert into public.feed_source_links (feed_key, source_id) values
  ('hh-ladezonen', 'hh_ladezonen'),
  ('koeln-busparkplaetze', 'koeln_busparkplaetze'),
  ('rostock-reisebusparkplaetze', 'rostock_reisebusparkplaetze'),
  ('karlsruhe-busparkplaetze', 'karlsruhe_busparkplaetze'),
  ('hh-radrouten', 'hh_radrouten'),
  ('muensterland-radknotenpunkte', 'muensterland_radknotenpunkte'),
  ('krefeld-radknotenpunkte', 'krefeld_radknotenpunkte'),
  ('viersen-radrouten', 'viersen_radrouten'),
  ('freiburg-radnetz', 'freiburg_radnetz'),
  ('augsburg-radwege', 'augsburg_radwege'),
  ('wuppertal-radwege', 'wuppertal_radwege')
on conflict (feed_key) do nothing;
