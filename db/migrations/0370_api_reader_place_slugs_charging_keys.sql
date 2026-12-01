-- api_reader reads the place slugs and the charging rows of the page keys.
--
-- The site's page catalogue through the API: viafrei-api lists the place pages
-- and the charging site pages as the digest's sitemap parts do today. It needs
-- three relations:
--
--   place_slugs            our own place-page slug per AGS (derived from the
--                          BKG boundaries), read by viafrei_digest and
--                          viafrei_mcp already; granted whole.
--   energy_page_keys       one row per fuel station page AND per charging site
--                          page, by kind. api_reader may read the CHARGING rows
--                          only: no row of kind 'fuel' (a Tankerkönig station's
--                          name, brand and street) may reach any API path but
--                          the person-gated, area-bounded fuel read, and never
--                          as a list of stations (data-steward ruling
--                          2026-12-01).
--   energy_page_key_heads  the generation each kind's readers take; the fuel
--                          head holds no station data, but it is kept from
--                          api_reader the same way, so of these two tables
--                          api_reader reads nothing of the fuel list.
--
-- Not covered here: public.energy_page_slugs, which api_reader has read whole
-- since 0350, holds the fuel station pages' slugs as well as the charging
-- sites'. Whether api_reader may keep reading its fuel rows awaits a
-- data-steward ruling; a follow-up migration will apply it.
--
-- Mechanism: row-level security on the two energy tables. A column grant
-- cannot tell rows apart; a view is refused (the API reads base tables); a
-- partition per kind or a table of its own would rewrite 145 MB and change the
-- writer. RLS is enabled, NOT forced:
--
--   - the table owner, the role the writer job runs as, is exempt from RLS
--     without FORCE: its INSERT, DELETE, head flip and the prune run exactly as before, with
--     no policy and no predicate. The writer is the owner, so it is given no
--     policy of its own: one by name would bind this file to a role this
--     repository does not create, and would never be consulted;
--   - viafrei_digest gets a permissive SELECT policy `using (true)` on each:
--     every row as before. A constant-true qual is folded away by the planner,
--     so its sitemap reads keep their plans (the test compares them, plan for
--     plan, with the owner's);
--   - api_reader gets a permissive SELECT policy `using (true)` and a
--     RESTRICTIVE policy `kind = 'charging'` for every command. Restrictive
--     policies are ANDed onto whatever the permissive ones admit, so even if
--     api_reader were later made a member of a role a permissive policy
--     names (viafrei_digest's), it would still see no fuel row. `kind =` is a
--     leakproof text equality, so the catalogue read of one charging part
--     (kind, generation, ord range) stays the primary key's range scan.
--
-- Any other role that can read either table would read zero rows once RLS is
-- on. The guard below refuses to run while such a role exists, other than the
-- owner, a superuser or a BYPASSRLS role: a grant on the table, a grant on one
-- of its columns, or membership in pg_read_all_data. It also refuses while
-- api_reader itself is a superuser or BYPASSRLS, which would void the policy.
--
-- Locks: CREATE POLICY and ENABLE ROW LEVEL SECURITY each take ACCESS
-- EXCLUSIVE on their table; both tables are locked first, together, in the
-- writer's order (heads, then keys), so the file cannot deadlock against a
-- refresh. Catalogue changes only, no rewrite and no scan: the locks are held
-- for milliseconds once granted. lock_timeout is the writer's own, 1500ms,
-- and LOCK applies it to each of the two relations in turn, so queued behind
-- a running refresh or read the file waits at most 3 s in all, during which
-- new readers of the table it waits on queue behind it. Past that it fails
-- with 55P03, holding nothing. migrate retries it in serve mode, or wherever
-- DB_MIGRATE_LOCK_ATTEMPTS is set above 1 (DB_MIGRATE_LOCK_PAUSE_S apart); a
-- cli migrate makes one attempt by default and is simply run again.
-- The GRANT on place_slugs takes no lock that blocks its readers.
--
-- Re-applied, its ledger row deleted, it is a no-op: grants are idempotent,
-- each policy is created only when absent, and enabling RLS again changes
-- nothing (it takes the lock once more).
--
-- rollback:
--   begin; set local lock_timeout = '1500ms';
--   revoke select on public.energy_page_keys, public.energy_page_key_heads, public.place_slugs from api_reader;
--   alter table public.energy_page_keys disable row level security;
--   alter table public.energy_page_key_heads disable row level security;
--   drop policy energy_page_keys_api_charging_only on public.energy_page_keys;
--   drop policy energy_page_keys_api_read on public.energy_page_keys;
--   drop policy energy_page_keys_digest_read on public.energy_page_keys;
--   drop policy energy_page_key_heads_api_charging_only on public.energy_page_key_heads;
--   drop policy energy_page_key_heads_api_read on public.energy_page_key_heads;
--   drop policy energy_page_key_heads_digest_read on public.energy_page_key_heads;
--   delete from schema_migrations where version = 370;
--   commit;

set local lock_timeout = '1500ms';

DO $$
DECLARE
  stray text;
BEGIN
  WITH rel AS (
    SELECT c.oid, c.relowner, c.relacl FROM pg_catalog.pg_class c
     WHERE c.oid IN ('public.energy_page_keys'::regclass, 'public.energy_page_key_heads'::regclass)
  ), reader AS (
    SELECT rel.oid AS rel, x.grantee, 'table' AS how FROM rel CROSS JOIN LATERAL pg_catalog.aclexplode(rel.relacl) x
    UNION
    SELECT rel.oid, x.grantee, 'column' FROM rel
      JOIN pg_catalog.pg_attribute a ON a.attrelid = rel.oid
     CROSS JOIN LATERAL pg_catalog.aclexplode(a.attacl) x
    UNION
    SELECT rel.oid, r.oid, 'pg_read_all_data' FROM rel CROSS JOIN pg_catalog.pg_roles r
     WHERE r.rolname <> 'pg_read_all_data' AND pg_catalog.pg_has_role(r.oid, 'pg_read_all_data', 'MEMBER')
  )
  SELECT string_agg(DISTINCT format('%s on %s (%s)', coalesce(g.rolname, 'PUBLIC'), reader.rel::regclass, reader.how), ', ')
    INTO stray
    FROM reader
    JOIN rel ON rel.oid = reader.rel
    LEFT JOIN pg_catalog.pg_roles g ON g.oid = reader.grantee
   WHERE reader.grantee <> rel.relowner
     AND (g.rolname IS NULL OR g.rolname NOT IN ('viafrei_digest', 'api_reader'))
     AND NOT coalesce(g.rolsuper OR g.rolbypassrls, false);
  IF stray IS NOT NULL THEN
    RAISE EXCEPTION 'a role holds a privilege on the energy page keys and would read no row once RLS is on: %; give it a policy first', stray;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'api_reader' AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'api_reader is a superuser or BYPASSRLS: no policy could keep the fuel rows from it';
  END IF;
END $$;

grant select on public.place_slugs to api_reader;

lock table public.energy_page_key_heads, public.energy_page_keys in access exclusive mode;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid = 'public.energy_page_key_heads'::regclass AND polname = 'energy_page_key_heads_digest_read') THEN
    CREATE POLICY energy_page_key_heads_digest_read ON public.energy_page_key_heads AS PERMISSIVE FOR SELECT TO viafrei_digest USING (true);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid = 'public.energy_page_key_heads'::regclass AND polname = 'energy_page_key_heads_api_read') THEN
    CREATE POLICY energy_page_key_heads_api_read ON public.energy_page_key_heads AS PERMISSIVE FOR SELECT TO api_reader USING (true);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid = 'public.energy_page_key_heads'::regclass AND polname = 'energy_page_key_heads_api_charging_only') THEN
    CREATE POLICY energy_page_key_heads_api_charging_only ON public.energy_page_key_heads AS RESTRICTIVE FOR ALL TO api_reader USING (kind = 'charging');
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid = 'public.energy_page_keys'::regclass AND polname = 'energy_page_keys_digest_read') THEN
    CREATE POLICY energy_page_keys_digest_read ON public.energy_page_keys AS PERMISSIVE FOR SELECT TO viafrei_digest USING (true);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid = 'public.energy_page_keys'::regclass AND polname = 'energy_page_keys_api_read') THEN
    CREATE POLICY energy_page_keys_api_read ON public.energy_page_keys AS PERMISSIVE FOR SELECT TO api_reader USING (true);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid = 'public.energy_page_keys'::regclass AND polname = 'energy_page_keys_api_charging_only') THEN
    CREATE POLICY energy_page_keys_api_charging_only ON public.energy_page_keys AS RESTRICTIVE FOR ALL TO api_reader USING (kind = 'charging');
  END IF;
END $$;

alter table public.energy_page_key_heads enable row level security;
alter table public.energy_page_keys enable row level security;

grant select on public.energy_page_key_heads, public.energy_page_keys to api_reader;
