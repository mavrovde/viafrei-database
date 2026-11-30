-- no-transaction: builds delfi_siri_et_calls_latest_line with create index
-- concurrently, which PostgreSQL refuses inside a transaction block. Idempotent:
-- the build is if not exists, and an INVALID index of the name (a concurrent
-- build that failed) is dropped first and built again.
--
-- delfi_siri_et_calls_latest_line: a B-tree on (line) for the SIRI ET bridge's
-- calls read (the main app's BRIDGE_CALLS_SQL), which asks for the calls of the
-- pass's 25 due lines:
--   ... from delfi_siri_et_calls_latest c
--    where c.observed_at > $1 and c.observed_at <= $2 and c.line = any($3::text[])
-- No index leads with line or observed_at, so every pass is a sequential scan of
-- the whole heap. Production, read only, 2026-11-30 (pg_stat_statements since
-- 2026-11-14): 347 calls, 8.95 s mean, 3.67 M temp blocks; EXPLAIN (ANALYZE,
-- BUFFERS) at that night's 25 due lines: a sequential scan that removed
-- 2 404 657 rows to keep 29 327, 506 058 buffers (351 146 read), 6.37 s.
-- The 25 lines hold 30 177 rows in the whole table, so the line alone is the
-- selective key. observed_at is left out on purpose: every restatement of a call
-- moves its observed_at, and an index on it would end the heap-only updates the
-- table lives on (165.8 M of its 364.8 M updates are HOT); a restated call keeps
-- its line. The rows are the same: the read's text is unchanged.
--
-- rollback:
--   drop index concurrently if exists public.delfi_siri_et_calls_latest_line;
--   delete from schema_migrations where version = 365;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '64MB';

set lock_timeout = '30s';
select 'drop index concurrently ' || x.indexrelid::regclass::text
  from pg_index x
 where x.indexrelid = to_regclass('public.delfi_siri_et_calls_latest_line') and not x.indisvalid
\gexec
create index concurrently if not exists delfi_siri_et_calls_latest_line
  on public.delfi_siri_et_calls_latest (line);
reset lock_timeout;
comment on index public.delfi_siri_et_calls_latest_line is 'The SIRI ET bridge''s calls read: the calls of the pass''s due lines through this index (0365). line does not change on an upsert, so unlike an observed_at index it does not stop an update from being HOT.';
reset maintenance_work_mem;
reset max_parallel_maintenance_workers;

do $$
begin
  if not exists (select from pg_index x where x.indexrelid = to_regclass('public.delfi_siri_et_calls_latest_line') and x.indisvalid) then
    raise exception 'public.delfi_siri_et_calls_latest_line missing or INVALID after its build';
  end if;
end
$$;
