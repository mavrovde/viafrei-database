-- no-transaction: builds delfi_siri_et_calls_latest_recorded with create index
-- concurrently, which PostgreSQL refuses inside a transaction block. Idempotent:
-- the build is if not exists, and an INVALID index of the name (a concurrent
-- build that failed) is dropped first and built again.
--
-- delfi_siri_et_calls_latest_recorded: a B-tree on (aimed_dep) of the RECORDED
-- calls only, for the SIRI ET loader's recorded prune (viafrei-ingestor #82, the
-- main app's SIRI_ET_RECORDED_PRUNE_SQL). A recorded row is read by the bridge
-- alone, which looks back INGEST_SIRI_BRIDGE_WINDOW_BEFORE_S (the keep, default
-- three hours); every departures read drops a call whose newest row is
-- recorded. The loader removes a recorded row once its departure, planned and
-- live, is the keep past, in a band of aimed departures
-- INGEST_SIRI_RECORDED_PRUNE_BAND_S wide (default 30 minutes):
--   ... from delfi_siri_et_calls_latest
--    where recorded
--      and aimed_dep < $1 - keep and aimed_dep >= $1 - (keep + band)
--      and greatest(aimed_dep, expected_dep) < $1 - keep
--    limit 5000 for update skip locked
-- On delfi_siri_et_calls_latest_departed (aimed_dep, every row) the scan reads
-- each non-recorded row of the band to reach the recorded ones. Production, read
-- only, 2026-12-21: 67 k non-recorded rows in a 30-minute band (6 k buffers per
-- batch); without the band, every row three to eight hours past (about 0.6 M,
-- 4.4 s per pull). The partial index holds the recorded rows alone.
--
-- Size, estimated from production's statistics of 2026-12-21: the departed index
-- is 107 MB for 7.0 M rows (about 16 bytes a row); the table holds 4.29 M
-- recorded rows today (about 68 MB built now) and about 1.9 M once the prune
-- holds them to the last three and a half hours (about 31 MB).
--
-- Writes: an update that turns a call recorded (once in its life) or moves a
-- recorded row's aimed departure is no longer heap-only; a restatement of a
-- recorded row (a new observed_at, expected times, a delay) still is, and an
-- estimated row's updates are untouched. Rows read and written are the same.
--
-- rollback:
--   drop index concurrently if exists public.delfi_siri_et_calls_latest_recorded;
--   delete from schema_migrations where version = 401;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.delfi_siri_et_calls_latest_recorded') and not x.indisvalid
\gexec
create index concurrently if not exists delfi_siri_et_calls_latest_recorded
  on public.delfi_siri_et_calls_latest (aimed_dep)
  where recorded;
reset lock_timeout;
comment on index public.delfi_siri_et_calls_latest_recorded is 'The SIRI ET loader''s recorded prune (0401, viafrei-ingestor #82): the recorded calls by aimed departure, so the prune reads no estimated row.';
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.delfi_siri_et_calls_latest_recorded') and x.indisvalid) then
    raise exception 'public.delfi_siri_et_calls_latest_recorded missing or INVALID after its build';
  end if;
end
$$;
