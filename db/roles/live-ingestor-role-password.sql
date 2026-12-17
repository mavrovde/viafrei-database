-- Sets the password of the viafrei_live_ingestor role (the live ingestor's own, 0315). The role itself, its grants and
-- its connection settings are created by the migrations; this file only gives
-- it a password, and is safe to run on every start (idempotent).
--
-- The service sends this file to psql with ONE line in front of it,
--     \set pw <value>
-- read from the mounted secret file named viafrei_live_ingestor. The value is never a
-- command-line argument and never logged by the service; psql quotes it
-- (:'pw' below). The three settings switch statement logging off for this
-- session, so a slow-statement or error log cannot capture the value; the
-- fourth keeps the statement out of pg_stat_statements, which otherwise
-- stores a utility statement's text with its literal (the password).
set log_min_duration_statement = -1;
set log_min_error_statement = panic;
set log_statement = 'none';
set pg_stat_statements.track_utility = off;
alter role viafrei_live_ingestor password :'pw';
