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
-- What no subject can hold, whatever its source: a decimal point, a comma or a blank, and a
-- second value beside the id. (reason is free text, and no check here is about it.) A single
-- word, or a place written in letters and digits, is not excluded here: for a source without a
-- check of its own the database cannot tell whether the id is the id of a public thing. That is
-- held where a source is registered (the anchored pattern of its subject in the live ingestor's
-- registry, data steward 2026-12-29) and by viafrei-api, which resolves a place to a public id
-- before it writes. A source whose subject says more than a public id gets a check of its own
-- here, as the two of today have.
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
--   comment on table live.refresh_requests is 'One on-demand refresh of a live source, shared by everyone asking about its subject while it is open. Inserted by api_access, claimed and settled by viafrei_live_ingestor. Holds public ids only (data-steward ruling 2026-11-17). Deleted 30 days after created_at by live.prune_refresh_requests.';
--   comment on column live.refresh_requests.source is 'The source id of the live ingestor''s registry (fuel-prices-de, train-board-de).';
--   comment on column live.refresh_requests.subject is 'The subject as the API resolved it: its canonical public id only, never a position.';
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
comment on column live.refresh_requests.subject is 'The subject as the API resolved it: one member, whose value is subject_key. The check holds its form alone: at most 64 letters, digits, '':'', ''_'' and ''-'', not starting with pt: or cell:, so no decimal point, comma or blank. That it is the id of a public thing and not a position is held by the reviewed pattern of the subject in the live ingestor''s registry and by the API; for fuel-prices-de and train-board-de by a check of their own too.';
comment on table live.refresh_requests is 'One on-demand refresh of a live source, shared by everyone asking about its subject while it is open. Inserted by api_access, claimed and settled by viafrei_live_ingestor. Meant for public ids only (data-steward rulings 2026-11-17 and 2026-12-29); the checks hold the form of a subject, the live ingestor''s registry and the API hold the rest. Deleted 30 days after created_at by live.prune_refresh_requests.';
