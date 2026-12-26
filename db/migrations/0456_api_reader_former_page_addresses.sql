-- viafrei-api tells a former page address of a charging site or a fuel station from one
-- nobody ever had, so its role api_reader may select public.energy_page_slug_history.
--
-- The table holds the address, the row it belonged to and the day it was replaced; the row
-- itself is read under the licence rules as before. The primary key (kind, slug) serves the read.
--
-- Grant only: no row, view, policy or index changes. A GRANT takes no lock that blocks a
-- reader or a writer. Run again, it changes nothing.
--
-- rollback:
--   revoke select on public.energy_page_slug_history from api_reader;
--   delete from schema_migrations where version = 456;

set local lock_timeout = '5s';

grant select on public.energy_page_slug_history to api_reader;
