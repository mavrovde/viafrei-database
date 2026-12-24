-- Two credit lines of the city of Hamburg, in full: the traffic cameras and the
-- construction sites.
--
-- Data-steward ruling of 2026-12-24. The licence dl-de/by-2-0 asks for the link to
-- its text in the credit (2) and, where the data was changed, for a note that it was
-- (3). The cameras' line had neither, the construction sites' line lacked the link.
-- Fields are picked, texts cleaned and the point converted, so both are "bearbeitet".
-- The new lines are the ones the source configurations carry, word for word.
--
-- Two rows by their key, only where the line is still the one named here: a line
-- somebody has changed since is left as it is.
--
-- rollback:
--   update public.source_register set attribution_text = replace(attribution_text, ' (www.govdata.de/dl-de/by-2-0), bearbeitet', ', bearbeitet'), register_version = '2026-11-14' where source_id = 'hh_bauweiser';
--   update public.source_register set attribution_text = replace(attribution_text, ' (www.govdata.de/dl-de/by-2-0), bearbeitet', ''), changes_statement = null, register_version = '2026-11-14' where source_id = 'hh_verkehrskameras';
--   delete from schema_migrations where version = 443;

set local lock_timeout = '5s';

update public.source_register
   set attribution_text = 'Verkehrskameras: Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende, (BVM), Datenlizenz Deutschland – Namensnennung – Version 2.0 (www.govdata.de/dl-de/by-2-0), bearbeitet',
       changes_statement = 'bearbeitet',
       register_version = '2026-12-24'
 where source_id = 'hh_verkehrskameras'
   and attribution_text = 'Verkehrskameras: Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende, (BVM), Datenlizenz Deutschland – Namensnennung – Version 2.0';

update public.source_register
   set attribution_text = 'Baustellen (Bauweiser): Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende, Datenlizenz Deutschland – Namensnennung – Version 2.0 (www.govdata.de/dl-de/by-2-0), bearbeitet',
       register_version = '2026-12-24'
 where source_id = 'hh_bauweiser'
   and attribution_text = 'Baustellen (Bauweiser): Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende, Datenlizenz Deutschland – Namensnennung – Version 2.0, bearbeitet';
