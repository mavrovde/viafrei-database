-- The curated low-emission-zone list carries its own words: each entry's zone
-- description, the closed-licence sentence and the to-verify note, in German
-- and English, as today's site renders them for a zone answer. viafrei-api
-- serves the low-emission-zone rules from this table (api_reader has read it
-- whole since 0336; this file grants nothing).
--
--   zone_de, zone_en             what the zone covers, or that it was lifted
--                                and when; every entry has one: both are
--                                NOT NULL once filled, like name.
--   excluded_de, excluded_en     why we do not publish the zone's data (a
--                                closed licence); only the entry whose
--                                covered is false has one, and
--                                lez_list_entries_excluded_uncovered_check
--                                refuses it on a covered entry.
--   to_verify_de, to_verify_en   the open doubt, the bare clause: a reader
--                                wraps it as the site does ("nicht bestätigt:
--                                <doubt> — bitte an der Quelle nachlesen" /
--                                "not confirmed: <doubt> — check the source"),
--                                as driving_rule_facts.to_verify_* (0310).
--
-- A NULL is "the entry has no such text". The excluded and to-verify pairs
-- are each NULL in both languages or in neither, as driving_rule_facts' pairs
-- are. The texts are our own
-- curated wording, read against the Umweltbundesamt's list on the entries'
-- reviewed_on; a change of wording is a new migration.
--
-- The table holds 59 rows written only by migrations: adding the columns and
-- checks takes its ACCESS EXCLUSIVE lock for milliseconds, bounded by the
-- lock_timeout below (migrate retries a 55P03). Re-applied, its ledger row
-- deleted, it is a no-op: the columns and checks exist already, no update
-- matches a row whose texts are equal, and SET NOT NULL on a NOT NULL column
-- changes nothing.
--
-- rollback:
--   alter table public.lez_list_entries drop column zone_de, drop column zone_en,
--     drop column excluded_de, drop column excluded_en, drop column to_verify_de, drop column to_verify_en;
--   delete from schema_migrations where version = 372;

set local lock_timeout = '5s';

alter table public.lez_list_entries
    add column if not exists zone_de      text,
    add column if not exists zone_en      text,
    add column if not exists excluded_de  text,
    add column if not exists excluded_en  text,
    add column if not exists to_verify_de text,
    add column if not exists to_verify_en text;

do $$
begin
  if not exists (select from pg_catalog.pg_constraint where conrelid = 'public.lez_list_entries'::regclass and conname = 'lez_list_entries_excluded_pair_check') then
    alter table public.lez_list_entries add constraint lez_list_entries_excluded_pair_check check ((excluded_de is null) = (excluded_en is null));
  end if;
  if not exists (select from pg_catalog.pg_constraint where conrelid = 'public.lez_list_entries'::regclass and conname = 'lez_list_entries_to_verify_pair_check') then
    alter table public.lez_list_entries add constraint lez_list_entries_to_verify_pair_check check ((to_verify_de is null) = (to_verify_en is null));
  end if;
end
$$;

comment on column public.lez_list_entries.zone_de is 'The zone description in German, as the curated list states it (0372).';
comment on column public.lez_list_entries.zone_en is 'The zone description in English, as the curated list states it (0372).';
comment on column public.lez_list_entries.excluded_de is 'Why the zone''s data is not published (a closed licence), in German; NULL on every other entry (0372).';
comment on column public.lez_list_entries.excluded_en is 'Why the zone''s data is not published (a closed licence), in English; NULL on every other entry (0372).';
comment on column public.lez_list_entries.to_verify_de is 'The open doubt in German, the bare clause a reader wraps as "nicht bestätigt: … — bitte an der Quelle nachlesen"; NULL when none (0372).';
comment on column public.lez_list_entries.to_verify_en is 'The open doubt in English, the bare clause a reader wraps as "not confirmed: … — check the source"; NULL when none (0372).';

update public.lez_list_entries set
    zone_de = 'Umweltzone im Bereich innerhalb des S-Bahn-Rings; der Ring selbst gehört nicht dazu.',
    zone_en = 'Zone covering the area inside the S-Bahn ring; the ring road itself is outside it.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'berlin'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone im Bereich innerhalb des S-Bahn-Rings; der Ring selbst gehört nicht dazu.', 'Zone covering the area inside the S-Bahn ring; the ring road itself is outside it.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone innerhalb des Mittleren Rings; der Mittlere Ring selbst ist frei befahrbar.',
    zone_en = 'Zone inside the Mittlerer Ring; the ring road itself may be used freely.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = 'ob zusätzlich ein Diesel-Fahrverbot gilt und für welche Euro-Normen',
    to_verify_en = 'whether an additional diesel ban applies and to which Euro classes'
  where entry_key = 'muenchen'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone innerhalb des Mittleren Rings; der Mittlere Ring selbst ist frei befahrbar.', 'Zone inside the Mittlerer Ring; the ring road itself may be used freely.', null::text, null::text, 'ob zusätzlich ein Diesel-Fahrverbot gilt und für welche Euro-Normen', 'whether an additional diesel ban applies and to which Euro classes');

update public.lez_list_entries set
    zone_de = 'Umweltzone über das gesamte Stadtgebiet — sie beginnt an der Stadtgrenze, nicht erst in der Innenstadt.',
    zone_en = 'Zone covering the entire city area — it starts at the city boundary, not at the centre.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = 'der aktuelle Stand der zusätzlichen Diesel-Beschränkungen in Stuttgart, die sich mehrfach geändert haben',
    to_verify_en = 'the current state of Stuttgart''s additional diesel restrictions, which have changed repeatedly'
  where entry_key = 'stuttgart'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone über das gesamte Stadtgebiet — sie beginnt an der Stadtgrenze, nicht erst in der Innenstadt.', 'Zone covering the entire city area — it starts at the city boundary, not at the centre.', null::text, null::text, 'der aktuelle Stand der zusätzlichen Diesel-Beschränkungen in Stuttgart, die sich mehrfach geändert haben', 'the current state of Stuttgart''s additional diesel restrictions, which have changed repeatedly');

update public.lez_list_entries set
    zone_de = 'Umweltzone über weite Teile des Stadtgebiets innerhalb des Autobahnrings.',
    zone_en = 'Zone covering much of the city inside the motorway ring.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'koeln'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone über weite Teile des Stadtgebiets innerhalb des Autobahnrings.', 'Zone covering much of the city inside the motorway ring.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone über das gesamte Stadtgebiet innerhalb der Autobahnen.',
    zone_en = 'Zone covering the whole city area inside the motorways.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'frankfurtammain'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone über das gesamte Stadtgebiet innerhalb der Autobahnen.', 'Zone covering the whole city area inside the motorways.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone über das Stadtgebiet innerhalb des Mittleren Rings.',
    zone_en = 'Zone covering the city area inside the middle ring.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'leipzig'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone über das Stadtgebiet innerhalb des Mittleren Rings.', 'Zone covering the city area inside the middle ring.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Zusammenhängende Umweltzone Ruhrgebiet über Teile von Bochum, Bottrop, Castrop-Rauxel, Dortmund, Duisburg, Essen, Gelsenkirchen, Gladbeck, Herne, Herten, Mülheim, Oberhausen und Recklinghausen — die Grenzen verlaufen nicht entlang der Stadtgrenzen.',
    zone_en = 'One continuous Ruhr low-emission zone across parts of Bochum, Bottrop, Castrop-Rauxel, Dortmund, Duisburg, Essen, Gelsenkirchen, Gladbeck, Herne, Herten, Mülheim, Oberhausen and Recklinghausen — its boundaries do not follow the city limits.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'ruhrgebiet'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Zusammenhängende Umweltzone Ruhrgebiet über Teile von Bochum, Bottrop, Castrop-Rauxel, Dortmund, Duisburg, Essen, Gelsenkirchen, Gladbeck, Herne, Herten, Mülheim, Oberhausen und Recklinghausen — die Grenzen verlaufen nicht entlang der Stadtgrenzen.', 'One continuous Ruhr low-emission zone across parts of Bochum, Bottrop, Castrop-Rauxel, Dortmund, Duisburg, Essen, Gelsenkirchen, Gladbeck, Herne, Herten, Mülheim, Oberhausen and Recklinghausen — its boundaries do not follow the city limits.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone über das innere Stadtgebiet.',
    zone_en = 'Zone covering the inner city area.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'augsburg'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone über das innere Stadtgebiet.', 'Zone covering the inner city area.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone über das innere Stadtgebiet.',
    zone_en = 'Zone covering the inner city area.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'regensburg'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone über das innere Stadtgebiet.', 'Zone covering the inner city area.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone über das innere Stadtgebiet.',
    zone_en = 'Zone covering the inner city area.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'bremen'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone über das innere Stadtgebiet.', 'Zone covering the inner city area.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2013; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2013; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'ludwigsburgundumgebung'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2013; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2013; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2013; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2013; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'pforzheim'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2013; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2013; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.11.2015; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.11.2015; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'darmstadt'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.11.2015; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.11.2015; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 31.01.2018; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 31.01.2018; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'limburganderlahn'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 31.01.2018; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 31.01.2018; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.04.2016; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.04.2016; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'marburg'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.04.2016; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.04.2016; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2015; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2015; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'offenbachammain'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2015; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2015; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.02.2013; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.02.2013; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'wiesbaden'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.02.2013; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.02.2013; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 03.01.2012; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 03.01.2012; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'osnabrueck'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 03.01.2012; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 03.01.2012; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.02.2016; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.02.2016; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'aachen'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.02.2016; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.02.2016; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'bonn'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.10.2012; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.10.2012; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'dinslaken'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.10.2012; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.10.2012; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.06.2016; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.06.2016; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'eschweiler'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.06.2016; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.06.2016; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'hagen'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2012; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2012; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'krefeld'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2012; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2012; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'langenfeldrheinland'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'moenchengladbach'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2015; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2015; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'muenster'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2015; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2015; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'neuss'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.10.2017; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.10.2017; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'overath'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.10.2017; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.10.2017; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'remscheid'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2015; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2015; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'siegen'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2015; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2015; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'wuppertal'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.07.2014; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.07.2014; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2013; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2013; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'hallesaale'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2013; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2013; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2013; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).',
    zone_en = 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2013; which streets belong to it is shown by the signs (sign 270.1).',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'magdeburg'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2013; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).', 'Low-emission zone per the Umweltbundesamt, green plaque only since 01.01.2013; which streets belong to it is shown by the signs (sign 270.1).', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 22.02.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 22.02.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'hannover'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 22.02.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 22.02.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.03.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.03.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'heidelberg'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.03.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.03.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 22.04.2025 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 22.04.2025 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'freiburgimbreisgau'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 22.04.2025 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 22.04.2025 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.10.2025 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.10.2025 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'mainz'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.10.2025 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.10.2025 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.11.2020 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.11.2020 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'balingen'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.11.2020 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.11.2020 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.01.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.01.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'heidenheimanderbrenz'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.01.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.01.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.01.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.01.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'heilbronn'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.01.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.01.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.01.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.01.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'herrenberg'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.01.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.01.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.05.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.05.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'ilsfeld'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.05.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.05.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.03.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.03.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'karlsruhe'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.03.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.03.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.01.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.01.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'leonberghemmingenundumgebung'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.01.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.01.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.08.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.08.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'mannheim'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.08.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.08.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.08.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.08.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'muehlacker'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.08.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.08.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.03.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.03.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'pfinztal'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.03.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.03.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 04.06.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 04.06.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'reutlingen'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 04.06.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 04.06.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.03.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.03.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'schramberg'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.03.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.03.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.05.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.05.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'schwaebischgmuend'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.05.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.05.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 04.06.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 04.06.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'tuebingen'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 04.06.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 04.06.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 04.06.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 04.06.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'ulm'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 04.06.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 04.06.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.05.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.05.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'urbach'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.05.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.05.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.05.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.05.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'wendlingenamneckar'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.05.2023 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.05.2023 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 04.06.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 04.06.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'neuulm'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 04.06.2024 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 04.06.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Die Umweltzone wurde am 01.05.2021 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.',
    zone_en = 'The low-emission zone was lifted on 01.05.2021 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'erfurt'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Die Umweltzone wurde am 01.05.2021 aufgehoben (Umweltbundesamt); eine Plakette ist dort nicht mehr nötig — maßgeblich bleibt die Beschilderung vor Ort.', 'The low-emission zone was lifted on 01.05.2021 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.', null::text, null::text, null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Düsseldorf hat eine Umweltzone — welche Straßen dazugehören, steht hier aber nicht.',
    zone_en = 'Düsseldorf does have a low-emission zone — but which streets belong to it is not stated here.',
    excluded_de = 'Die Zonendaten für Düsseldorf stehen unter einer geschlossenen Lizenz, die uns die Weitergabe verbietet. Das heißt ausdrücklich nicht, dass es keine Zone gibt: ohne grüne Plakette besser nicht hineinfahren und die Angaben der Stadt Düsseldorf sowie die Liste des Umweltbundesamts prüfen.',
    excluded_en = 'The zone data for Düsseldorf is under a closed licence that forbids us to pass it on. This expressly does not mean there is no zone: without a green plaque do not drive in, and check the City of Düsseldorf''s own information and the Umweltbundesamt list.',
    to_verify_de = null,
    to_verify_en = null
  where entry_key = 'duesseldorf'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Düsseldorf hat eine Umweltzone — welche Straßen dazugehören, steht hier aber nicht.', 'Düsseldorf does have a low-emission zone — but which streets belong to it is not stated here.', 'Die Zonendaten für Düsseldorf stehen unter einer geschlossenen Lizenz, die uns die Weitergabe verbietet. Das heißt ausdrücklich nicht, dass es keine Zone gibt: ohne grüne Plakette besser nicht hineinfahren und die Angaben der Stadt Düsseldorf sowie die Liste des Umweltbundesamts prüfen.', 'The zone data for Düsseldorf is under a closed licence that forbids us to pass it on. This expressly does not mean there is no zone: without a green plaque do not drive in, and check the City of Düsseldorf''s own information and the Umweltbundesamt list.', null::text, null::text);

update public.lez_list_entries set
    zone_de = 'Hamburg hat keine Umweltzone und verlangt keine Plakette; einzelne Straßen hatten stattdessen Durchfahrtsverbote für ältere Diesel.',
    zone_en = 'Hamburg has no low-emission zone and requires no plaque; instead, individual streets had through-traffic bans for older diesels.',
    excluded_de = null,
    excluded_en = null,
    to_verify_de = 'ob die straßenbezogenen Diesel-Durchfahrtsverbote in Hamburg-Altona noch gelten',
    to_verify_en = 'whether the street-level diesel bans in Hamburg-Altona are still in force'
  where entry_key = 'hamburg'
    and (zone_de, zone_en, excluded_de, excluded_en, to_verify_de, to_verify_en)
        is distinct from ('Hamburg hat keine Umweltzone und verlangt keine Plakette; einzelne Straßen hatten stattdessen Durchfahrtsverbote für ältere Diesel.', 'Hamburg has no low-emission zone and requires no plaque; instead, individual streets had through-traffic bans for older diesels.', null::text, null::text, 'ob die straßenbezogenen Diesel-Durchfahrtsverbote in Hamburg-Altona noch gelten', 'whether the street-level diesel bans in Hamburg-Altona are still in force');

alter table public.lez_list_entries
    alter column zone_de set not null,
    alter column zone_en set not null;

do $$
begin
  if not exists (select from pg_catalog.pg_constraint where conrelid = 'public.lez_list_entries'::regclass and conname = 'lez_list_entries_excluded_uncovered_check') then
    alter table public.lez_list_entries add constraint lez_list_entries_excluded_uncovered_check check (excluded_de is null or not covered);
  end if;
end
$$;
