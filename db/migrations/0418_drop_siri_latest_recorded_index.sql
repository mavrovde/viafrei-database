-- no-transaction: drops delfi_siri_et_calls_latest_recorded with drop index
-- concurrently, which PostgreSQL refuses inside a transaction block. Idempotent:
-- the drop is if exists, so a database without the index is left as it is.
--
-- 0401 built this partial index, (aimed_dep) where recorded, for the SIRI ET
-- loader's recorded prune. Its predicate reads the column recorded, so every
-- update that turns a call recorded writes a new entry into all five indexes of
-- the table instead of staying heap-only. 0401 counted that as once in a call's
-- life and rare; it is about half of the table's updates. Production, read only,
-- 2026-12-22: 98 % of the updates were heap-only before 0401 and 48 % after it.
-- The index served one scan in its first 17 hours there.
--
-- The recorded prune without it:
--   ... from delfi_siri_et_calls_latest
--    where recorded
--      and aimed_dep < $1 - keep and aimed_dep >= $1 - (keep + band)
--      and greatest(aimed_dep, expected_dep) < $1 - keep
--    limit 5000 for update skip locked
-- enters delfi_siri_et_calls_latest_departed (aimed_dep) by the band and reads
-- the band's rows that are not recorded beside the recorded ones: a bounded
-- range, never the whole table. The band is the loader's setting
-- INGEST_SIRI_RECORDED_PRUNE_BAND_S (30 minutes by default); a shorter one reads
-- fewer rows. A row the band misses leaves with the loader's eight-hour prune.
-- Rows read, written and removed are the same with and without the index.
--
-- A concurrent drop takes SHARE UPDATE EXCLUSIVE on the table, waits for the
-- transactions that hold a lock on it, then takes ACCESS EXCLUSIVE on the index
-- alone for a moment: no reader or writer of the table is blocked.
--
-- rollback:
--   create index concurrently if not exists delfi_siri_et_calls_latest_recorded on public.delfi_siri_et_calls_latest using btree (aimed_dep) where recorded;
--   delete from schema_migrations where version = 418;

set lock_timeout = '30s';
drop index concurrently if exists public.delfi_siri_et_calls_latest_recorded;
reset lock_timeout;
