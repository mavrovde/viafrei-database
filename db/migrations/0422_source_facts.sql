-- The facts of an ingestor source come from its config, and from nowhere else
-- (#240). The ingestor hands them over whole, as one jsonb, each time it
-- registers a source. A changed credit, page or licence is then a change of the
-- config: no migration, and no release of the database.
--
-- 1. public.source_facts: one row per source, the facts as sent. It is empty
--    after this file, no view reads it, and no reader knows it yet: nothing
--    anybody sees changes by the migration.
-- 2. ingestor.register_source(facts) writes the source's feed_catalog row, the
--    page address (offer_url) too, and its facts row. It checks the keys it knows
--    (version 1 of the facts) and stores the others as they come, so a new fact
--    needs no migration. It refuses
--      * facts that are incomplete or have a wrong value (22023),
--      * a source that is not the transaction's (viafrei.source_id), or whose
--        feed_catalog row is another publisher's (42501),
--      * commercial use where the results must carry the same licence
--        (share_alike without share_alike_database) (22023).
--    A page of null empties offer_url: the config is the only source of it. A
--    spacing of 0 is stored as none, for the catalogue takes no 0. Facts equal to
--    the stored ones leave the row untouched; a new commit or hash of the config
--    alone is stored and leaves updated_at, the last change of what the facts say.
--    A topic and a note's language are checked by their form alone, so a new one
--    needs no migration. display.class is a list, for its meaning is code.
-- 3. ingestor.register_feed keeps its ten arguments and what it does, and deletes
--    the facts row: an ingestor that sends no facts, one rolled back too, is read
--    by the register again and not by facts nobody keeps. offer_url stays as it
--    is there, for that call never carried it.
-- 4. ingestor.give_feed deletes the facts row too: a feed that is the platform's
--    again has no facts of the ingestor's.
-- 5. ingestor.runs.config_commit: the commit of the config a run used.
-- 6. street_bays, hh_cameras and hh_roadworks no longer name their feeds in a check,
--    so a new source for one needs no migration. Today's readers show an open row of
--    a feed they do not know to everybody, so the trigger <table>_shown takes the
--    check's place, for every writer. The feeds the check took, read from it when
--    this file runs, pass as before unless their facts hold them back: shown is false,
--    the audience is not the public, the class is withhold or gated, or there is a
--    terms_gate (no reader of these three tables asks for terms). Every other feed
--    needs facts that let everybody see and use it. Closing a row is always allowed:
--    it hides it.
--    register_source closes the open rows of a source its facts hold back, and the
--    first read after facts that no longer do opens those it still finds. Nothing else
--    closes a row: not a missing detail, not a limit on use or redistribution, not
--    facts that go missing (register_feed, give_feed). A row written under the old
--    facts while the new ones are stored may stay open: each run registers its source
--    again, and that closes it.
--    street_bay_state keeps its check: a state names its bay alone, the owner trigger
--    does not ask whose bay it is, and version 1 of the facts pairs no two sources.
--    Version 2 is to name the pair; until then a new source of states needs a migration.
--
-- Rights: viafrei_ingestor may execute register_source and read the facts, and
-- writes the table through the functions alone. api_reader reads every column but
-- ruling, which says where the licence decision is written and is never served.
--
-- Locks, all held until the commit, no row read or rewritten. A test database with
-- 1 000 000 runs, 2026-12-23: 0.1 s for the first, 41 ms for the others:
-- SHARE ROW EXCLUSIVE on ingestor.sources (a registration waits, no reader does),
-- then ACCESS EXCLUSIVE on ingestor.runs (the new column has no default, so no
-- rewrite), and last on the three tables of 6 (their readers wait too). While one of
-- them waits behind a long statement, later ones queue behind it; lock_timeout
-- ends that after 5 s, nothing is changed, and the migrator tries the file again.
--
-- Back to an ingestor that calls register_feed, with or without this file: that call
-- deletes the facts, and a feed is judged without them. Two kinds of feed need a step:
--   a feed the old checks named and its facts hold back: its next write opens its rows
--     again. Disable it in the older ingestor's config before that runs, then close
--     what is open: update public.<table> set closed_at = now(), updated_at = now()
--     where source_feed = '<feed>' and closed_at is null;
--   a feed they did not name: its writes are refused (42501), and its open rows stay
--     open and grow old. Disable it before the older ingestor runs, and close its
--     rows in the same way.
--
-- rollback: first run an ingestor that calls register_feed, then
--   begin;
--   set local lock_timeout = '5s';
--   run 0339's create or replace function ingestor.register_feed and 0416's ingestor.give_feed again;
--   drop function ingestor.register_source(jsonb);
--   drop table public.source_facts;
--   alter table ingestor.runs drop column config_commit;
--   drop trigger street_bays_shown on public.street_bays;
--   drop trigger hh_cameras_shown on public.hh_cameras;
--   drop trigger hh_roadworks_shown on public.hh_roadworks;
--   drop function ingestor.guard_shown();
--   drop function ingestor.shown_to_all(jsonb);
--   drop function ingestor.held_back(jsonb);
--   add the check street_bays_source_registered as the last statement of 0416 writes it, and
--     hh_cameras_source_known and hh_roadworks_source_known as db/baseline/0293_baseline.sql does;
--   delete from schema_migrations where version = 422;
--   commit;
-- A check refuses to come back while a feed it does not name has rows in its
-- table: delete those rows first, or leave the check out. An offer_url
-- register_source wrote stays.

set local lock_timeout = '5s';

create table public.source_facts (
  source_id text primary key references ingestor.sources (id) on update cascade on delete cascade,
  facts jsonb not null,
  ruling jsonb not null,
  config_sha256 text not null,
  config_commit text,
  updated_at timestamptz not null default clock_timestamp()
);
comment on table public.source_facts is 'What the config of an ingestor source says about it: name, publisher, page, licence, display, notes (0422). Written by ingestor.register_source alone, at each registration; a source without a row is described by the register.';
comment on column public.source_facts.facts is 'The facts as sent, unknown keys too, without the ruling.';
comment on column public.source_facts.ruling is 'Where the licence decision is written. Internal, never served: api_reader has no right to it.';
comment on column public.source_facts.updated_at is 'When the facts last changed; a registration with the same facts, or with another commit or hash of the config alone, does not move it.';
grant select on public.source_facts to viafrei_ingestor;
grant select (source_id, facts, config_sha256, config_commit, updated_at) on public.source_facts to api_reader;

-- Whether a source's facts let everybody see and use its rows; null without facts.
create or replace function ingestor.shown_to_all(p_facts jsonb) returns boolean
 language sql immutable set search_path to 'pg_catalog', 'pg_temp'
as $$ select p_facts @> '{"display": {"shown": true, "audience": "public", "class": null, "terms_gate": null, "origin_restriction": null},
                          "licence": {"use_classes": ["consumer", "non_commercial", "commercial"], "consumer_answers_only": false, "no_redistribution": false}}' $$;
revoke all on function ingestor.shown_to_all(jsonb) from public;

-- Whether a source's facts say that not everybody is shown it as it is; false where they say nothing. Asked by guard_shown and register_source.
create or replace function ingestor.held_back(p_facts jsonb) returns boolean
 language sql immutable set search_path to 'pg_catalog', 'pg_temp'
as $$ select coalesce(p_facts #> '{display,shown}' = 'false', false) or coalesce(p_facts #>> '{display,audience}' <> 'public', false)
          or coalesce(p_facts #>> '{display,class}' in ('withhold', 'gated'), false) or p_facts #>> '{display,terms_gate}' is not null $$;
revoke all on function ingestor.held_back(jsonb) from public;

create or replace function ingestor.register_source(facts jsonb) returns void
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_id text := facts ->> 'id';
  v_fault text;
  v_table regclass;
  v_config constant text[] := array['config_sha256', 'config_commit'];
begin
  -- each key: the types it may have, and what its text must match (every value, where null)
  select string_agg(k.path, ', ' order by k.path) into v_fault
    from (values
      ('version', 'number', '^1$'),
      ('id', 'string', '^[a-z][a-z0-9_-]{2,62}$'),
      ('name', 'string', '\S'),
      ('publisher', 'string', '\S'),
      ('country', 'string', '^[A-Z]{2}$'),
      ('topic', 'string', '^[a-z][a-z0-9_]{1,62}$'),
      ('provider', 'string', '\S'),
      ('unit', 'string', '\S'),
      ('enabled', 'boolean', null),
      ('cadence_s', 'number', '^[1-9][0-9]{0,8}$'),
      ('min_interval_s', 'number null', '^(0|[1-9][0-9]{0,8})$'),
      ('page', 'string null', '^https://'),
      ('licence.id', 'string', '^[a-z0-9_]+$'),
      ('licence.label', 'string', '\S'),
      ('licence.url', 'string null', '^https://'),
      ('licence.credit', 'string', '\S'),
      ('licence.changes', 'string null', '\S'),
      ('licence.share_alike', 'boolean', null),
      ('licence.share_alike_database', 'boolean', null),
      ('licence.use_classes', 'array', null),
      ('licence.consumer_answers_only', 'boolean', null),
      ('licence.no_redistribution', 'boolean', null),
      ('licence.may_translate', 'boolean', null),
      ('display.shown', 'boolean', null),
      ('display.hold_reason', 'string null', '\S'),
      ('display.audience', 'string', '^(public|own)$'),
      ('display.class', 'string null', '^(withhold|consumer_only|gated|no_redistribution)$'),
      ('display.terms_gate', 'string null', '\S'),
      ('display.origin_restriction', 'string null', '\S'),
      ('notes', 'array', null),
      ('ruling.date', 'string', '^\d{4}-\d{2}-\d{2}$'),
      ('ruling.ref', 'string', '\S'),
      ('config_sha256', 'string', '^[0-9a-f]{64}$'),
      ('config_commit', 'string null', '^[0-9a-f]{40}$')
    ) k(path, types, pattern)
    cross join lateral (select facts #> string_to_array(k.path, '.') as j, facts #>> string_to_array(k.path, '.') as t) v
   where coalesce(jsonb_typeof(v.j), 'missing') <> all (string_to_array(k.types, ' '))
      or v.t !~ k.pattern;
  if v_fault is not null then
    raise exception 'ingestor.register_source: % has no valid %', coalesce(v_id, 'a source without an id'), v_fault using errcode = '22023';
  end if;

  v_fault := case
    when not pg_input_is_valid(facts #>> '{ruling,date}', 'date')
      then 'ruling.date is no day of the calendar'
    when exists (select 1 from jsonb_array_elements(facts #> '{licence,use_classes}') e
                  where e.value not in ('"consumer"', '"non_commercial"', '"commercial"'))
      or (select count(*) <> count(distinct e.value) from jsonb_array_elements(facts #> '{licence,use_classes}') e)
      then 'licence.use_classes holds an unknown class, or one twice'
    when exists (select 1 from jsonb_array_elements(facts -> 'notes') n
                  where coalesce(n.value ->> 'kind', '') not in ('condition', 'purpose')
                     or coalesce(n.value ->> 'lang', '') !~ '^[a-z]{2}$'
                     or coalesce(jsonb_typeof(n.value -> 'body'), 'missing') <> 'string'
                     or n.value ->> 'body' !~ '\S')
      then 'notes holds one without a known kind, a two-letter lang or a body'
    when (select count(*) <> count(distinct (n.value ->> 'kind', n.value ->> 'lang')) from jsonb_array_elements(facts -> 'notes') n)
      then 'notes holds two of one kind and lang'
    when (facts #> '{licence,share_alike_database}')::boolean and not (facts #> '{licence,share_alike}')::boolean
      then 'licence.share_alike_database without share_alike'
    when (facts #> '{licence,share_alike}')::boolean and not (facts #> '{licence,share_alike_database}')::boolean
         and facts #> '{licence,use_classes}' ? 'commercial'
      then 'licence.use_classes allows commercial use, which share-alike on the results excludes'
    when not (facts #> '{display,shown}')::boolean and facts #>> '{display,hold_reason}' is null
      then 'display.shown is false without a hold_reason'
    when facts #>> '{display,class}' = 'gated' and facts #>> '{display,terms_gate}' is null
      then 'display.class is gated without a terms_gate'
  end;
  if v_fault is not null then
    raise exception 'ingestor.register_source: %: %', v_id, v_fault using errcode = '22023';
  end if;

  if v_id is distinct from current_setting('viafrei.source_id', true) then
    raise exception 'ingestor.register_source: % is not this transaction''s source', v_id using errcode = '42501';
  end if;
  if not exists (select 1 from ingestor.sources s where s.id = v_id) then
    raise exception 'ingestor.register_source: % is not a registered ingestor source', v_id using errcode = '22023';
  end if;

  insert into public.feed_catalog as c (feed_key, provider, display_name, offer_url, licence_id, licence_label, attribution,
                                        format, cadence_s, min_interval_s, enabled, registry_version, published_by, updated_at, closed_at)
  values (v_id, facts ->> 'provider', facts ->> 'name', facts ->> 'page', facts #>> '{licence,id}', facts #>> '{licence,label}', facts #>> '{licence,credit}',
          'ingestor', (facts ->> 'cadence_s')::integer, nullif((facts ->> 'min_interval_s')::integer, 0), (facts -> 'enabled')::boolean,
          left(facts ->> 'config_sha256', 12), 'ingestor', clock_timestamp(), null)
  on conflict (feed_key) do update
     set provider = excluded.provider, display_name = excluded.display_name, offer_url = excluded.offer_url, licence_id = excluded.licence_id,
         licence_label = excluded.licence_label, attribution = excluded.attribution, cadence_s = excluded.cadence_s,
         min_interval_s = excluded.min_interval_s, enabled = excluded.enabled, registry_version = excluded.registry_version,
         updated_at = excluded.updated_at, closed_at = null
   where c.published_by = 'ingestor';
  if not found then
    raise exception 'ingestor.register_source: feed_key % belongs to another publisher', v_id using errcode = '42501';
  end if;

  insert into public.source_facts as f (source_id, facts, ruling, config_sha256, config_commit)
  values (v_id, facts - 'ruling', facts -> 'ruling', facts ->> 'config_sha256', facts ->> 'config_commit')
  on conflict (source_id) do update
     set facts = excluded.facts, ruling = excluded.ruling, config_sha256 = excluded.config_sha256, config_commit = excluded.config_commit,
         updated_at = case when (f.facts - v_config, f.ruling) is distinct from (excluded.facts - v_config, excluded.ruling) then clock_timestamp() else f.updated_at end
   where (f.facts, f.ruling) is distinct from (excluded.facts, excluded.ruling);

  if ingestor.held_back(facts) then
    for v_table in select t.tgrelid from pg_trigger t where t.tgfoid = 'ingestor.guard_shown()'::regprocedure order by 1 loop
      execute format('update %s set closed_at = clock_timestamp(), updated_at = clock_timestamp() where source_feed = $1 and closed_at is null', v_table) using v_id;
    end loop;
  end if;
end $$;
comment on function ingestor.register_source(jsonb) is 'Registers the transaction''s source with the facts of its config: its feed_catalog row and its public.source_facts row (0422).';
revoke all on function ingestor.register_source(jsonb) from public;
grant execute on function ingestor.register_source(jsonb) to viafrei_ingestor;

-- ingestor.register_feed as 0339 wrote it, and the last statement.
create or replace function ingestor.register_feed(p_feed_key text, p_display_name text, p_provider text, p_licence_id text, p_licence_label text, p_attribution text, p_cadence_s integer, p_min_interval_s integer, p_enabled boolean, p_registry_version text) returns void
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  if not exists (select 1 from ingestor.sources s where s.id = p_feed_key) then
    raise exception 'ingestor.register_feed: % is not a registered ingestor source', p_feed_key;
  end if;
  if exists (select 1 from public.feed_catalog c where c.feed_key = p_feed_key and c.published_by is distinct from 'ingestor') then
    raise exception 'ingestor.register_feed: feed_key % belongs to another publisher', p_feed_key;
  end if;
  insert into public.feed_catalog as c (feed_key, provider, display_name, licence_id, licence_label, attribution,
                                        format, cadence_s, min_interval_s, enabled, registry_version, published_by, updated_at, closed_at)
  values (p_feed_key, p_provider, p_display_name, p_licence_id, p_licence_label, p_attribution,
          'ingestor', p_cadence_s, p_min_interval_s, p_enabled, p_registry_version, 'ingestor', clock_timestamp(), null)
  on conflict (feed_key) do update
     set provider = excluded.provider, display_name = excluded.display_name, licence_id = excluded.licence_id,
         licence_label = excluded.licence_label, attribution = excluded.attribution, cadence_s = excluded.cadence_s,
         min_interval_s = excluded.min_interval_s, enabled = excluded.enabled, registry_version = excluded.registry_version,
         updated_at = clock_timestamp(), closed_at = null
   where c.published_by = 'ingestor';
  delete from public.source_facts f where f.source_id = p_feed_key;
end $$;

-- ingestor.give_feed as 0416 wrote it, and the last statement.
create or replace function ingestor.give_feed(p_feed_key text, p_publisher text) returns void
 language plpgsql set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare v_publisher text;
begin
  if coalesce(btrim(p_publisher), '') in ('', 'ingestor') then
    raise exception 'ingestor.give_feed: name the publisher feed_key % goes back to', p_feed_key using errcode = '22023';
  end if;
  select c.published_by into v_publisher from public.feed_catalog c where c.feed_key = p_feed_key for update;
  if not found then
    raise exception 'ingestor.give_feed: no feed_key %', p_feed_key using errcode = 'P0002';
  end if;
  if v_publisher is distinct from 'ingestor' then
    raise exception 'ingestor.give_feed: feed_key % is not the ingestor''s', p_feed_key using errcode = '55000';
  end if;
  if exists (select 1 from ingestor.runs r
              join ingestor.source_state s on s.source_id = r.source_id
              where r.source_id = p_feed_key and r.status = 'running'
                and s.next_due_at > clock_timestamp()) then
    raise exception 'ingestor.give_feed: the ingestor has an open run of feed_key %', p_feed_key using errcode = '55006';
  end if;
  update public.feed_catalog set published_by = p_publisher, updated_at = clock_timestamp() where feed_key = p_feed_key;
  update public.charging_feed_register set writer = 'app' where feed_key = p_feed_key;
  delete from public.source_facts f where f.source_id = p_feed_key;
end $$;

alter table ingestor.runs add column config_commit text;
comment on column ingestor.runs.config_commit is 'The commit of the config the run used; null when unknown (0422).';
grant insert (config_commit) on ingestor.runs to viafrei_ingestor;

-- BEFORE INSERT OR UPDATE, FOR EACH ROW, after <table>_ingestor_owner (by name). Its arguments are the feeds the dropped check took.
create or replace function ingestor.guard_shown() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare v_facts jsonb;
begin
  if tg_op = 'UPDATE' and new.closed_at is not null then return new; end if;
  select f.facts into v_facts from public.source_facts f where f.source_id = new.source_feed;
  if new.source_feed = any (tg_argv) and not ingestor.held_back(v_facts) then return new; end if;
  if ingestor.shown_to_all(v_facts) then return new; end if;
  raise exception 'ingestor.guard_shown: %.% is shown to everybody, and % has no facts that allow it', tg_table_schema, tg_table_name, new.source_feed
    using errcode = '42501';
end $$;
comment on function ingestor.guard_shown() is 'Refuses an open row of a feed that not everybody may see and use, by its facts, in a table whose readers do not ask (0422). A feed the trigger names passes unless its facts hold it back.';
revoke all on function ingestor.guard_shown() from public;

do $$
declare v_table text; v_check text; v_feeds text;
begin
  for v_table, v_check in values ('street_bays', 'street_bays_source_registered'), ('hh_cameras', 'hh_cameras_source_known'), ('hh_roadworks', 'hh_roadworks_source_known') loop
    select string_agg(quote_literal(m.feed[1]), ', ') into v_feeds
      from pg_constraint k cross join lateral regexp_matches(pg_get_constraintdef(k.oid), '''([^'']+)''::text', 'g') m(feed)
     where k.conrelid = format('public.%I', v_table)::regclass and k.conname = v_check;
    if v_feeds is null then
      raise exception '0422: the check % of public.% names no feed', v_check, v_table;
    end if;
    execute format('create trigger %I before insert or update on public.%I for each row execute function ingestor.guard_shown(%s)', v_table || '_shown', v_table, v_feeds);
    execute format('alter table public.%I drop constraint %I', v_table, v_check);
  end loop;
end $$;
