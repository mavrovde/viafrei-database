-- live.kept_answers: an answer one process of the API has read, kept for its other
-- processes, so that a background read runs once and not once in every process.
--
-- 1. The table is UNLOGGED: storing an answer writes no WAL, and after a crash of the server
--    the table is empty. That is right: a reader that finds no row reads for itself. A row
--    holds nothing that is not in the other tables. A clean restart and a restore from a dump
--    keep the rows, however old they are by then: a reader checks the age of read_at itself.
-- 2. The key is a SHA-256 over everything the answer depends on, the release of the API among
--    it, so that two releases never read each other's answers. read_name says in plain words
--    which read it was, for people.
-- 3. Size (kept_answers_limit): an answer holds 4 MiB at most, the table 2,000 rows and
--    512 MiB of answers. A NEW key beyond that is refused (54000). An update that makes an
--    answer larger and would pass the 512 MiB is not stored: the old row stays and the
--    statement ends without an error, with 0 rows; every other update passes. Either way the
--    process keeps its own answer. Writers at the same moment do not see each other's rows:
--    with 8 connections up to 7 rows and 28 MiB more are possible.
-- 4. Cleaning: the writer deletes what was stored too long ago, by stored_at; the age is a
--    setting of the API. No job of this schema cleans the table.
-- 5. viafrei_kept is a login role of its own: it reads and writes this table and nothing
--    else. Its connection limit is 4 at first and a setting from then on
--    (VF_DB_ROLE_CONNLIMIT_KEPT, applied by the role step after every migrate), so an existing
--    role is not asked for its limit here. idle_in_transaction_session_timeout is 75 s because
--    a transaction holds an advisory lock while its process reads the answer on a connection
--    of api_reader, for up to 60 s. The password comes from the deployment, as every role's.
-- 6. api_reader reads the table (SELECT) and gets USAGE on schema live for it; it gets no
--    right on the other tables of that schema.
--
-- Every row is written again every few minutes. The autovacuum settings start a vacuum after
-- 200 dead rows, in the table and in its TOAST table; the answers arrive compressed and are
-- stored as they are (storage external).
--
-- Nothing that exists reads or writes the table, and nothing a reader sees changes.
--
-- Locks: none on an existing table; the catalogue rows of the schema and the roles only.
--
-- rollback:
--   drop table live.kept_answers;
--   drop function live.kept_answers_limit();
--   revoke usage on schema live from api_reader, viafrei_kept;
--   comment on schema live is '<the text of 0315>';
--   delete from schema_migrations where version = 437;
-- The role is the cluster's and stays, without a right; an older image does not know it.

set local lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'viafrei_kept') THEN
    CREATE ROLE viafrei_kept WITH NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB LOGIN NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4;
  ELSIF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'viafrei_kept' AND rolsuper = false AND rolinherit = false AND rolcreaterole = false AND rolcreatedb = false AND rolcanlogin = true AND rolreplication = false AND rolbypassrls = false AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE member = 'viafrei_kept'::regrole)) THEN
    RAISE EXCEPTION 'role viafrei_kept exists with other attributes or a membership this migration does not give it; align it first (roles are cluster-wide and never altered here)';
  END IF;
END $$;

DO $$ BEGIN EXECUTE format('ALTER ROLE viafrei_kept IN DATABASE %I SET statement_timeout TO ''5s''', current_database()); END $$;
DO $$ BEGIN EXECUTE format('ALTER ROLE viafrei_kept IN DATABASE %I SET lock_timeout TO ''1s''', current_database()); END $$;
DO $$ BEGIN EXECUTE format('ALTER ROLE viafrei_kept IN DATABASE %I SET idle_in_transaction_session_timeout TO ''75s''', current_database()); END $$;

create unlogged table if not exists live.kept_answers (
    key       text primary key check (key ~ '^[0-9a-f]{64}$'),
    read_name text not null check (length(read_name) between 1 and 60),
    read_at   timestamptz not null,
    stored_at timestamptz not null default clock_timestamp(),
    answer    bytea not null check (octet_length(answer) between 1 and 4194304)
) with (
    autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 200,
    toast.autovacuum_vacuum_scale_factor = 0, toast.autovacuum_vacuum_threshold = 200
);
alter table live.kept_answers alter column answer set storage external;

comment on schema live is 'What the services pass to each other: the on-demand refreshes of live sources, recorded by viafrei-api (api_access) and claimed and settled by the live ingestor (viafrei_live_ingestor), without provider data; and the answers the API''s processes keep for each other (kept_answers).';
comment on table live.kept_answers is 'An answer one process of the API has read, kept for its other processes (0437). Unlogged: empty after a crash, and a reader without a row reads for itself. Written and cleaned by viafrei_kept, read by api_reader.';
comment on column live.kept_answers.key is 'SHA-256 (hex) over everything the answer depends on, the API''s release among it.';
comment on column live.kept_answers.read_name is 'Which read it was, in plain words; for people, no statement asks for it.';
comment on column live.kept_answers.read_at is 'When the answer was read from the tables: its age is counted from here. The writer''s statement never puts an older read in the place of a newer one.';
comment on column live.kept_answers.stored_at is 'When the row was last written; the writer deletes by it.';
comment on column live.kept_answers.answer is 'The answer, compressed by the API; 4 MiB at most.';

create or replace function live.kept_answers_limit() returns trigger
    language plpgsql set search_path = pg_catalog, live, pg_temp as $$
declare
  v_rows  bigint;
  v_bytes bigint;
begin
  -- An insert that ends as the update of an existing row passes here too; the update is judged below.
  if tg_op = 'INSERT' and exists (select 1 from live.kept_answers k where k.key = new.key) then return new; end if;
  select count(*), coalesce(sum(octet_length(k.answer)), 0) into v_rows, v_bytes from live.kept_answers k;
  if tg_op = 'UPDATE' then
    if v_bytes - octet_length(old.answer) + octet_length(new.answer) > 536870912 then return null; end if;
    return new;
  end if;
  if v_rows >= 2000 or v_bytes + octet_length(new.answer) > 536870912 then
    raise exception 'live.kept_answers is full: % rows, % bytes', v_rows, v_bytes using errcode = '54000';
  end if;
  return new;
end $$;
comment on function live.kept_answers_limit() is 'Refuses a new key when live.kept_answers holds 2,000 rows or 512 MiB, and leaves the old row, without an error, when a larger answer would pass the 512 MiB (0437).';
revoke all on function live.kept_answers_limit() from public;

create or replace trigger kept_answers_limit before insert on live.kept_answers
    for each row execute function live.kept_answers_limit();
create or replace trigger kept_answers_growth before update on live.kept_answers
    for each row when (octet_length(new.answer) > octet_length(old.answer)) execute function live.kept_answers_limit();

grant usage on schema live to viafrei_kept, api_reader;
grant select, insert, update, delete on live.kept_answers to viafrei_kept;
grant select on live.kept_answers to api_reader;
