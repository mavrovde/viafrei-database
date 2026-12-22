-- The SID purpose note: the Toll Collect SID terms' own purpose clause, verbatim,
-- as the purpose note of the register row toll_collect_sid.
--
-- Steward ruling of 2026-12-22 (condition B5 of the SID B2B ruling): the note is
-- the clause of the terms (section "Nutzungsrechte"), word for word, one German
-- sentence, held under both de and en with no translation, as the register
-- already does for tankerkoenig's purpose note (0309). The condition note of
-- toll_collect_sid stays as it is. The notes join on source_id, the register row:
-- the SID feed families (truckpark_sid_*) reach it through the contract mapping
-- (0312, 0398), and the API reads condition and purpose notes from the same table.
--
-- On conflict nothing is written: a note already there is kept.
--
-- rollback:
--   delete from public.source_register_notes where source_id = 'toll_collect_sid' and note_kind = 'purpose';
--   delete from schema_migrations where version = 411;

set local lock_timeout = '5s';

insert into public.source_register_notes (source_id, note_kind, lang, body) values
  ('toll_collect_sid', 'purpose', 'de', 'Die bereitgestellten Daten dienen ausschließlich als Hilfsmittel zur Identifizierung belegten Parkraums und ermöglichen keine verlässliche oder exakte Vorhersage über tatsächlich verfügbare Stellplätze oder Parkstände.'),
  ('toll_collect_sid', 'purpose', 'en', 'Die bereitgestellten Daten dienen ausschließlich als Hilfsmittel zur Identifizierung belegten Parkraums und ermöglichen keine verlässliche oder exakte Vorhersage über tatsächlich verfügbare Stellplätze oder Parkstände.')
on conflict (source_id, note_kind, lang) do nothing;
