-- A live source needs no release of this schema any more to be asked for a refresh:
-- live.refresh_requests names no list of sources, and holds every source's subject to one
-- general shape instead. The two sources of today keep their own, stricter checks (0315).
--
--   refresh_requests_source_check    was a list of two ids; now the form of an id: lower-case
--                                    letters, digits and hyphens, at most 64
--   refresh_requests_public_subject  new, for every source: the subject has exactly one member,
--                                    a plain name; its value is the request's key; the key is an
--                                    id of at most 64 letters, digits, ':', '_' and '-', and is
--                                    not the form in which a place asked from is written (pt:, cell:)
--
-- What no row can hold, whatever its source: a decimal point, a comma or a blank, and a second
-- value beside the id. A single word, or a place written in letters and digits, is not excluded
-- here: for a source without a check of its own the database cannot tell whether the id is the
-- id of a public thing. That is held where a source is registered (the anchored pattern of its
-- subject in the live ingestor's registry, data steward 2026-12-29) and by viafrei-api, which
-- resolves a place to a public id before it writes. A source whose subject says more than a
-- public id gets a check of its own here, as the two of today have.
--
-- Nothing changes for the requests of today. Every row held passes: they obey the two stricter
-- checks.
--
-- Locks: ACCESS EXCLUSIVE on live.refresh_requests for the time it takes to read it once: a
-- month of requests, some thousands. Past lock_timeout the file fails holding nothing and is run
-- again. Applied again, it changes nothing.
--
-- On the way back the list refuses to return while a source it does not name has requests:
-- delete those first (they live thirty days at most).
--
-- rollback:
--   begin; set local lock_timeout = '1500ms';
--   alter table live.refresh_requests drop constraint if exists refresh_requests_public_subject, drop constraint if exists refresh_requests_source_check, add constraint refresh_requests_source_check check (source in ('fuel-prices-de', 'train-board-de'));
--   delete from schema_migrations where version = 460;
--   commit;

set local lock_timeout = '1500ms';

alter table live.refresh_requests
  drop constraint if exists refresh_requests_source_check,
  drop constraint if exists refresh_requests_public_subject,
  add constraint refresh_requests_source_check check (source ~ '^[a-z][a-z0-9-]{0,63}$'),
  add constraint refresh_requests_public_subject check (
    jsonb_path_query_array(subject, '$.*') = jsonb_build_array(subject_key)
    and jsonb_path_exists(subject, '$.keyvalue() ? (@.key like_regex "^[a-z][a-z0-9_]{0,31}$")', silent => true)
    and subject_key ~ '^[A-Za-z0-9:_-]{1,64}$'
    and subject_key !~* '^(pt|cell):');

comment on column live.refresh_requests.source is 'The source id of the live ingestor''s registry, of any source it has.';
