-- The three licence labels production's sources carry that no licence_texts
-- row named and no known-licence pattern links (viafrei-api's licenceURL and
-- contract.licence, 0312): their licence URL read NULL, and viafrei-api's
-- provenance read, which scanned the URL as a non-null string, failed whole.
-- Production 2026-12-21, 10:00 to 12:12 Berlin: 37 % of requests answered 503,
-- every page with provenance. The rows were inserted by hand on production at
-- 11:12:04 UTC; this file carries them, word for word, and changes nothing
-- where they are (on conflict do nothing).
--
--   'Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)'
--       15 AFIR charging sources of viafrei-ingestor; the statute, as the
--       existing 'AFIR Art. 20, keine Lizenz angegeben' row links it.
--   'Open Data (freie Nutzung), keine benannte Lizenz'
--       15 sources; the Mobilithek rights class LICENSE_FREE_USE_OPEN_DATA
--       spelled out, linked as that class's row links it.
--   'Creative Commons Attribution 4.0'
--       the dwd-* sources (2); CC BY 4.0 spelled out, which the '^CC BY 4\.0'
--       pattern does not match.
--
-- The test (licence-labels-resolve-0400) holds every label production carried
-- that day, and every label of a published source, to a URL.
--
-- rollback:
--   nothing to undo on production (the rows predate this file there);
--   elsewhere: delete from public.licence_texts where licence_label in (the three labels above);
--   delete from schema_migrations where version = 400;

insert into public.licence_texts (licence_label, url, url_kind, note) values
  ('Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)', 'https://eur-lex.europa.eu/eli/reg/2023/1804/oj', 'statute',
   'The offers name no licence; the basis is AFIR Art. 20 (Regulation (EU) 2023/1804) with Delegated Regulation (EU) 2022/670.'),
  ('Open Data (freie Nutzung), keine benannte Lizenz', 'https://mobilithek.info/', 'rights_class',
   'A Mobilithek rights class (LICENSE_FREE_USE_OPEN_DATA), not a licence: no licence text exists; the platform whose catalogue states the class.'),
  ('Creative Commons Attribution 4.0', 'https://creativecommons.org/licenses/by/4.0/', 'licence_text', null)
on conflict (licence_label) do nothing;
