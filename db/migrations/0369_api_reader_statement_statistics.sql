-- api_reader reads the statement statistics of its own statements.
--
-- viafrei-api answers its operators the plan statistics of each named
-- statement it runs (GET /v1/ops/statements, scope ops): calls, plannings,
-- planning and execution time, rows and blocks, from pg_stat_statements, for
-- its own role and database, top-level executions only. The baseline revokes
-- the extension's function and views from PUBLIC; this grants api_reader
-- EXECUTE on the function alone, pg_stat_statements(boolean), which the API
-- calls with showtext false. The views, the info view and the reset
-- functions stay revoked.
--
-- What a role without pg_read_all_stats receives from the function is the
-- extension's own rule: its own statements in full, and of another role's
-- only the counters, with no query identifier and no query text. api_reader
-- is granted no member of pg_read_all_stats.
--
-- A GRANT takes no lock on the function; re-applied, it is a no-op.
--
-- rollback:
--   revoke execute on function public.pg_stat_statements(boolean) from api_reader;
--   delete from schema_migrations where version = 369;

set local lock_timeout = '5s';

grant execute on function public.pg_stat_statements(boolean) to api_reader;
