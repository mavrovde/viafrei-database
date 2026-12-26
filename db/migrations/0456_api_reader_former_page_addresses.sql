-- viafrei-api tells a former page address of a charging site from one nobody ever had, so
-- its role api_reader may select the charging rows of public.energy_page_slug_history.
--
-- The table holds the address, the row it belonged to and the day it was replaced; the row
-- itself is read under the licence rules as before. The primary key (kind, slug) serves the read.
--
-- The fuel rows stay out, by row-level security as in 0370: whether a fuel station's address
-- may reach a read beside the person-gated one awaits a data-steward ruling. The table's
-- owner, who writes it, is under no policy, and no other role holds a privilege on it.
--
-- Enabling row-level security takes ACCESS EXCLUSIVE for milliseconds once granted; past
-- lock_timeout the file fails holding nothing and is run again. Applied again, it changes nothing.
--
-- rollback:
--   begin; set local lock_timeout = '1500ms';
--   revoke select on public.energy_page_slug_history from api_reader;
--   alter table public.energy_page_slug_history disable row level security;
--   drop policy energy_page_slug_history_api_charging_only on public.energy_page_slug_history;
--   drop policy energy_page_slug_history_api_read on public.energy_page_slug_history;
--   delete from schema_migrations where version = 456;
--   commit;

set local lock_timeout = '1500ms';

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid = 'public.energy_page_slug_history'::regclass AND polname = 'energy_page_slug_history_api_read') THEN
    CREATE POLICY energy_page_slug_history_api_read ON public.energy_page_slug_history AS PERMISSIVE FOR SELECT TO api_reader USING (true);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid = 'public.energy_page_slug_history'::regclass AND polname = 'energy_page_slug_history_api_charging_only') THEN
    CREATE POLICY energy_page_slug_history_api_charging_only ON public.energy_page_slug_history AS RESTRICTIVE FOR ALL TO api_reader USING (kind = 'charging');
  END IF;
END $$;

alter table public.energy_page_slug_history enable row level security;

comment on table public.energy_page_slug_history is 'A slug a fuel station or charging site page carried before: the row it belonged to, so that a former address is told from one nobody ever had. Written by the engine job energy_page_keys.';

grant select on public.energy_page_slug_history to api_reader;
