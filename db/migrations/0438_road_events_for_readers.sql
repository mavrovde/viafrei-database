-- A table can take a source whose facts give it to readers alone, once everything that
-- hands its rows on says so. This file makes the switch for public.road_events and leaves
-- it off: today three views hand the rows on without a word of the restriction.
--
-- 1. ingestor.target_tables gets two columns, read by ingestor.guard_shown:
--      readers_ask_rule  the readers of this table ask each source's rule. False for every
--                        table by this file. The trigger target_tables_readers_ask refuses
--                        it (55000) while a view over the table, or over such a view, has
--                        not both columns display_class and audience: it would hand a row on without
--                        its restriction. For public.road_events these are, at 0438,
--                        road_events_live, road_events_current and road_event_locations_live;
--                        contract.traffic_event and traffic_event_observation have both.
--      known_feeds       the feeds that had rows before 0427. 0427 wrote them into the
--                        arguments of two triggers, read from the data, so the schema of two
--                        databases differed. They move here as they are, and the triggers
--                        road_events_shown and road_context_features_shown lose them.
-- 2. ingestor.guard_shown lets a row pass in a table switched on when
--    ingestor.shown_to_readers says yes, and that asks both halves:
--      the facts: shown, to the public, for the use class consumer alone, without
--        share-alike, terms gate or rule on where it goes, and of no other class than
--        consumer_only or no_redistribution;
--      a rule that says it to every reader: the first rule of the source in
--        public.source_rules is consumer_only or no_redistribution. ingestor.rule_sources
--        (0428) writes it when the facts name such a class, consumer_answers_only or
--        no_redistribution. A register row for the consumer class is not enough: a reader who finds
--        no rule takes the source as open.
--    What passed before passes, and what is held back is refused and closed as before.
--
-- Nothing a reader sees changes by this file, and no source may write what it could not.
-- THE SWITCH, by the owner of the database, when the views are gone or name the restriction:
--   update ingestor.target_tables set readers_ask_rule = true where table_name = 'public.road_events';
-- A statement that reads the table itself is not seen by this check: every such statement has to ask the
-- rule first, or leave the feeds out. Off again: the same with false, after the sources are disabled.
--
-- Locks, until the commit: ACCESS EXCLUSIVE on ingestor.target_tables, which the ingestor
-- reads, and SHARE ROW EXCLUSIVE on road_events and road_context_features: a write to them
-- waits, no reader does. lock_timeout ends the wait behind an open write after 5 s, and the
-- migrator tries the file again. Run again, the file changes nothing.
--
-- rollback: first disable the sources that write public.road_events for readers alone; then in one
-- transaction:
--   set local lock_timeout = '5s';
--   do $$ declare r record; begin
--     for r in select split_part(x.table_name, '.', 2) t, (select coalesce(string_agg(quote_literal(f), ', ' order by f), '') from unnest(x.known_feeds) f) a from ingestor.target_tables x where x.table_name in ('public.road_events', 'public.road_context_features') loop
--       execute format('create or replace trigger %I before insert or update on public.%I for each row when (current_user = ''viafrei_ingestor'') execute function ingestor.guard_shown(%s)', r.t || '_shown', r.t, r.a);
--     end loop; end $$;
--   create or replace ingestor.guard_shown as 0422 writes it, and its comment;
--   drop function ingestor.shown_to_readers(jsonb, text);
--   drop trigger target_tables_readers_ask on ingestor.target_tables;
--   drop function ingestor.guard_readers_ask();
--   alter table ingestor.target_tables drop column readers_ask_rule, drop column known_feeds;
--   delete from schema_migrations where version = 438;

set local lock_timeout = '5s';

alter table ingestor.target_tables
  add column if not exists readers_ask_rule boolean not null default false,
  add column if not exists known_feeds text[] not null default '{}';
comment on column ingestor.target_tables.readers_ask_rule is 'Whether the readers of this table ask the rule of each row''s source, so that it may hold a source for readers alone (0438). Set by the owner; refused while a view hands its rows on without display_class and audience.';
comment on column ingestor.target_tables.known_feeds is 'Feeds that had rows here before the table asked for facts: they pass ingestor.guard_shown unless their facts hold them back (0427, 0438).';

-- Refuses the switch while a view over the table, or over such a view, hands its rows on without the restriction.
create or replace function ingestor.guard_readers_ask() returns trigger
 language plpgsql set search_path to 'pg_catalog', 'pg_temp'
as $$
declare v_views text;
begin
  with recursive over_it(rel) as (
    select to_regclass(new.table_name)::oid
    union
    select w.ev_class
      from over_it v
      join pg_depend d on d.refclassid = 'pg_class'::regclass and d.refobjid = v.rel and d.classid = 'pg_rewrite'::regclass
      join pg_rewrite w on w.oid = d.objid)
  select string_agg(format('%s.%s', c.relnamespace::regnamespace, c.relname), ', ' order by c.relname) into v_views
    from over_it v join pg_class c on c.oid = v.rel
   where c.relkind in ('v', 'm')
     and (select count(*) from pg_attribute a where a.attrelid = c.oid and a.attname in ('display_class', 'audience') and not a.attisdropped) < 2;
  if v_views is not null then
    raise exception 'ingestor.guard_readers_ask: % cannot hold a source for readers alone while these views hand its rows on without the restriction: %', new.table_name, v_views
      using errcode = '55000';
  end if;
  return new;
end $$;
comment on function ingestor.guard_readers_ask() is 'Refuses ingestor.target_tables.readers_ask_rule while a view over the table has not both display_class and audience (0438).';
revoke all on function ingestor.guard_readers_ask() from public;
create or replace trigger target_tables_readers_ask before insert or update on ingestor.target_tables
  for each row when (new.readers_ask_rule) execute function ingestor.guard_readers_ask();

-- Whether a source for readers alone may stand in a table whose readers ask its rule: its facts say so, and so does the rule.
create or replace function ingestor.shown_to_readers(p_facts jsonb, p_feed text) returns boolean
 language plpgsql stable set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare v_class text;
begin
  if not coalesce(p_facts @> '{"display": {"shown": true, "audience": "public", "terms_gate": null, "origin_restriction": null}, "licence": {"share_alike": false, "share_alike_database": false}}'
                  and p_facts #> '{licence,use_classes}' = '["consumer"]'
                  and coalesce(p_facts #>> '{display,class}', 'consumer_only') in ('consumer_only', 'no_redistribution'), false) then
    return false;
  end if;
  select k.display_class into v_class from public.source_rules k where p_feed ~ k.pattern order by k.priority limit 1;
  return coalesce(v_class in ('consumer_only', 'no_redistribution'), false);
end $$;
comment on function ingestor.shown_to_readers(jsonb, text) is 'Whether a source is for readers alone by its facts, and its first rule in public.source_rules tells every reader so (0438).';
revoke all on function ingestor.shown_to_readers(jsonb, text) from public;

create or replace function ingestor.guard_shown() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_facts jsonb;
  v_target ingestor.target_tables;
begin
  if tg_op = 'UPDATE' and new.closed_at is not null then return new; end if;
  select f.facts into v_facts from public.source_facts f where f.source_id = new.source_feed;
  if ingestor.shown_to_all(v_facts) then return new; end if;
  select * into v_target from ingestor.target_tables x where x.table_name = tg_table_schema || '.' || tg_table_name;
  if (new.source_feed = any (tg_argv) or new.source_feed = any (v_target.known_feeds)) and not ingestor.held_back(v_facts) then return new; end if;
  if v_target.readers_ask_rule and ingestor.shown_to_readers(v_facts, new.source_feed) then return new; end if;
  raise exception 'ingestor.guard_shown: %.% is shown to everybody, and % has no facts that allow it', tg_table_schema, tg_table_name, new.source_feed
    using errcode = '42501';
end $$;
comment on function ingestor.guard_shown() is 'Refuses an open row of a feed that not everybody may see and use, by its facts, in a table whose readers do not ask (0422). A feed the trigger or ingestor.target_tables names passes unless its facts hold it back; a table whose readers ask the rule takes a source for readers alone (0438).';

-- 0427's lists move from the triggers' arguments to the table. A trigger without arguments has moved them already.
do $$
declare v_table text; v_args bytea;
begin
  foreach v_table in array array['road_context_features', 'road_events'] loop
    execute format('lock table public.%I in share row exclusive mode', v_table);
    select t.tgargs into strict v_args from pg_trigger t where t.tgrelid = format('public.%I', v_table)::regclass and t.tgname = v_table || '_shown';
    if v_args = '' then continue; end if;
    update ingestor.target_tables
       set known_feeds = array(select f from unnest(string_to_array(encode(v_args, 'escape'), '\000')) f where f <> '' order by f)
     where table_name = 'public.' || v_table;
    execute format('create or replace trigger %I before insert or update on public.%I for each row when (current_user = ''viafrei_ingestor'') execute function ingestor.guard_shown()', v_table || '_shown', v_table);
  end loop;
end $$;
