-- viafrei-api answers the lorry rules from the tables themselves, as it does
-- lorry_sevas since 0415, so its role api_reader may select public.lorry_city,
-- lorry_hb, lorry_ivm and lorry_long_network.
--
-- What the views <table>_live left out and a reader of the table has to leave out itself:
--   the closed rows: every statement needs "closed_at is null";
--   the columns raw, source_publisher and source_run_id, which are not for an answer.
-- The views hide nothing else: no row of the four carries a confidentiality, and the terms
-- of a source are asked of its facts or rules for the view and the table alike.
--
-- Grants only: no row, view, policy or index changes, the views stay, and nothing a reader
-- sees changes. A GRANT takes no lock that blocks a reader or a writer. Run again, it
-- changes nothing.
--
-- rollback:
--   revoke select on public.lorry_city, public.lorry_hb, public.lorry_ivm, public.lorry_long_network from api_reader;
--   delete from schema_migrations where version = 435;

set local lock_timeout = '5s';

grant select on public.lorry_city, public.lorry_hb, public.lorry_ivm, public.lorry_long_network to api_reader;
