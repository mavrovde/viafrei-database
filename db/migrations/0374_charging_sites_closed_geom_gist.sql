-- The closed charging sites get their own nearest-first index.
--
-- viafrei-api's "use my location" read (POST /v1/spot) takes the charging
-- sites around a position in two nearest-first arms: the open sites, ordered
-- by charging_sites_geom_gist (gist (geom) where closed_at is null), and the
-- closed ones. Both GiST indexes of the table are partial on closed_at is
-- null, so the closed arm has no index to order by: it reads the whole table
-- and sorts. charging_sites_closed_geom_gist is the same GiST on the other
-- side of that predicate, so the closed arm becomes an index-ordered read of
-- the few closed sites. It returns the same rows: the arm's filter and order
-- are unchanged, only the path to them is.
--
-- Measured on production 2026-12-10, read only: 163 069 charging sites, 2 356
-- of them closed; the heap is 95 MB (12 123 pages), 140 MB with its indexes;
-- the open-site GiST is 12 MB. A nearest-five read of the closed sites is a
-- sequential scan of 12 262 buffers, 97 ms with every page in shared buffers.
-- No index named charging_sites_closed_geom_gist exists there, so
-- `if not exists` cannot keep a different definition.
--
-- The build reads the heap once (the same 12 123 pages) and sorts 2 356
-- points into a GiST of a few hundred kB: well under a second, under the
-- SHARE lock. That lock delays the charging ingestor's writes, never a reader,
-- so the index is built in this transaction, as 0373's was.
--
-- Re-applied, its ledger row deleted, it is a no-op: the index exists.
--
-- rollback:
--   begin;
--   drop index if exists public.charging_sites_closed_geom_gist;
--   delete from schema_migrations where version = 374;
--   commit;
-- The rollback costs only speed: the closed arm reads the table again.

set local lock_timeout = '5s';

create index if not exists charging_sites_closed_geom_gist on public.charging_sites using gist (geom) where closed_at is not null;
