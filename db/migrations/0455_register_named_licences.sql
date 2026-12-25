-- The licence thirteen charging feeds name today, and the DWD's note on the borders its
-- warnings are drawn by.
--
-- Data-steward ruling of 2026-12-25. 0404 recorded these feeds as open data without a
-- named licence, for consumers alone. Their offers, read again that day, name one:
--   CC0 1.0 (ten feeds) and dl-de/zero-2-0 (ParkLade, two): no duty, the line is our custom;
--   CC BY 4.0 (innocept): the line is owed, and says that the data was changed.
-- All thirteen may be stored, passed on and sold. Each line is the one the feed's
-- configuration carries, word for word. The page of a row and may_translate stay.
--
-- The DWD marks its warnings by municipality, German and English, with the licence note of
-- the borders. It is a condition of both register rows, unchanged and untranslated: the
-- same words under de and en.
--
-- A row changes only where it still holds what 0404 wrote: one somebody has changed since
-- is left as it is, and so is a note already there. Run again, the file changes nothing.
--
-- rollback:
--   delete from public.source_register_notes where source_id in ('dwd_warnungen_gemeinden', 'dwd_cap_en') and note_kind = 'condition' and body = '© GeoBasis-DE / BKG 2021 (Daten modifiziert)';
--   update public.source_register set attribution_text = 'Ladepunkte und Verfügbarkeit: ' || substring(attribution_text from ': (.*) via Mobilithek, ') || ' via Mobilithek, Open Data (freie Nutzung)', licence_label = 'Open Data (freie Nutzung), keine benannte Lizenz', changes_statement = null, use_classes = array['consumer'], verified_on = '2026-12-20', register_version = '2026-12-20' where register_version = '2026-12-25' and source_id in ('afir_evry_dyn', 'afir_evry_stat', 'afir_ladegmbh_dyn', 'afir_ladegmbh_stat', 'afir_pump_dyn', 'afir_virta_dyn', 'afir_virta_stat', 'afir_stadtwerke_leipzig_stat', 'afir_widu_muehlenbau_stat', 'afir_planungsbuero_jansen_stat', 'afir_parklade_dyn', 'afir_parklade_stat', 'afir_innocept_stat');
--   delete from schema_migrations where version = 455;

set local lock_timeout = '5s';

update public.source_register g
   set attribution_text = v.line,
       licence_label = v.licence_label,
       changes_statement = v.changes_statement,
       use_classes = array['consumer', 'non_commercial', 'commercial'],
       verified_on = '2026-12-25',
       register_version = '2026-12-25'
  from (values
    ('afir_evry_dyn', 'Evry Operations GmbH', 'Ladepunkte und Verfügbarkeit: Evry Operations GmbH via Mobilithek, CC0 1.0', 'CC0 1.0', null),
    ('afir_evry_stat', 'Evry Operations GmbH', 'Ladepunkte und Verfügbarkeit: Evry Operations GmbH via Mobilithek, CC0 1.0', 'CC0 1.0', null),
    ('afir_ladegmbh_dyn', 'LADE GmbH', 'Ladepunkte und Verfügbarkeit: LADE GmbH via Mobilithek, CC0 1.0', 'CC0 1.0', null),
    ('afir_ladegmbh_stat', 'LADE GmbH', 'Ladepunkte und Verfügbarkeit: LADE GmbH via Mobilithek, CC0 1.0', 'CC0 1.0', null),
    ('afir_pump_dyn', '800 Volt Technologies GmbH', 'Ladepunkte und Verfügbarkeit: 800 Volt Technologies GmbH via Mobilithek, CC0 1.0', 'CC0 1.0', null),
    ('afir_virta_dyn', 'Virta International GmbH', 'Ladepunkte und Verfügbarkeit: Virta International GmbH via Mobilithek, CC0 1.0', 'CC0 1.0', null),
    ('afir_virta_stat', 'Virta International GmbH', 'Ladepunkte und Verfügbarkeit: Virta International GmbH via Mobilithek, CC0 1.0', 'CC0 1.0', null),
    ('afir_stadtwerke_leipzig_stat', 'Stadtwerke Leipzig GmbH', 'Ladepunkte und Verfügbarkeit: Stadtwerke Leipzig GmbH via Mobilithek, CC0 1.0', 'CC0 1.0', null),
    ('afir_widu_muehlenbau_stat', 'WIDU Mühlenbau', 'Ladepunkte und Verfügbarkeit: WIDU Mühlenbau via Mobilithek, CC0 1.0', 'CC0 1.0', null),
    ('afir_planungsbuero_jansen_stat', 'Planungsbüro Jansen GmbH', 'Ladepunkte und Verfügbarkeit: Planungsbüro Jansen GmbH via Mobilithek, CC0 1.0', 'CC0 1.0', null),
    ('afir_parklade_dyn', 'ParkLade', 'Ladepunkte und Verfügbarkeit: ParkLade via Mobilithek, Datenlizenz Deutschland – Zero – Version 2.0', 'dl-de/zero-2-0', null),
    ('afir_parklade_stat', 'ParkLade', 'Ladepunkte und Verfügbarkeit: ParkLade via Mobilithek, Datenlizenz Deutschland – Zero – Version 2.0', 'dl-de/zero-2-0', null),
    ('afir_innocept_stat', 'innocept mobility GmbH', 'Ladepunkte: innocept mobility GmbH via Mobilithek, CC BY 4.0, bearbeitet', 'CC BY 4.0', 'bearbeitet')
  ) v(source_id, publisher, line, licence_label, changes_statement)
 where g.source_id = v.source_id
   and g.attribution_text = 'Ladepunkte und Verfügbarkeit: ' || v.publisher || ' via Mobilithek, Open Data (freie Nutzung)'
   and g.licence_label = 'Open Data (freie Nutzung), keine benannte Lizenz'
   and g.use_classes = array['consumer'];

insert into public.source_register_notes (source_id, note_kind, lang, body) values
  ('dwd_warnungen_gemeinden', 'condition', 'de', '© GeoBasis-DE / BKG 2021 (Daten modifiziert)'),
  ('dwd_warnungen_gemeinden', 'condition', 'en', '© GeoBasis-DE / BKG 2021 (Daten modifiziert)'),
  ('dwd_cap_en', 'condition', 'de', '© GeoBasis-DE / BKG 2021 (Daten modifiziert)'),
  ('dwd_cap_en', 'condition', 'en', '© GeoBasis-DE / BKG 2021 (Daten modifiziert)')
on conflict (source_id, note_kind, lang) do nothing;
