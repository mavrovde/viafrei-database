-- The facts of a source may name its new kinds of places and register its charging feed.
-- Both are optional: a source that sends neither is registered as before.
--
-- 1. facts.kinds: [{"kind": "bike_pump", "names": {"de": "Luftpumpe", "en": "Air pump"}}],
--    the words for a kind the readers do not know. They are stored with the facts, in
--    public.source_facts, and belong to the source's own rows, so two sources never
--    argue over a word. A reader shows a row of such a kind by the name in its own
--    language, and does not show it where that name is missing. Here only the form is
--    checked; which languages a source must name is its config's rule.
-- 2. facts.charging: the source's own row of public.charging_feed_register, which
--    row-level security asks before it takes a row of a charging feed.
--      role           "site" or "status"; a role once registered does not change
--      points_from    status: the site feed whose points it speaks for. While that feed is
--                     not registered the row says null, and the next registration fills it
--      site_rank      site: 1 to 89, before the national register at 90; 89 when a new
--                     feed names none. Of two copies of a point the lower rank is shown.
--                     Feeds of one rank are ordered by feed key: a reader has to compare
--                     (site_rank, feed_key), for the rank alone does not tell them apart
--      stale_after_s, statement_max_age_s, frozen_after_s
--                     status: the age limits; 2700, 1800 and 86400 when a new feed names
--                     none, as 0395 gave them
--    What the facts leave out stays as it is in a row that exists. A row of the platform
--    is refused (42501): ingestor.take_feed alone hands a feed over. Facts without
--    charging leave the row alone.
-- 3. A source is stored whatever its facts say, and readers that do not ask the facts go
--    by public.source_rules, where a key no pattern matches is open to all. So a source of
--    the ingestor has a rule of its own there, ahead of the rulings (priority below 0),
--    while its facts allow less than the rulings and its register row do. The rule is
--    always the stricter of the two, computed by ingestor.rule_of alone, in the
--    transaction that changes the facts, a ruling, a register row or a link to one. Where
--    they allow the same there is no rule. A source without facts keeps the rule it has;
--    a feed given back loses it.
--    What a rule cannot say hides the source: an origin restriction or a terms gate the
--    ruling does not have, use classes without consumer among them.
--
-- 0422's function keeps its body under the name ingestor.register_source_facts, which the
-- ingestor may not call; ingestor.register_source is new, checks the two keys, calls it
-- and writes the register row.
--
-- Registrations run one after the other: whatever makes 0402 or 3 write a rule locks
-- public.source_rules (SHARE ROW EXCLUSIVE) before its first row, until it commits. Two
-- that took 0402's weaker lock first and this one later would stop each other (40P01), and a
-- source just held back would stay shown.
--
-- Locks: SHARE ROW EXCLUSIVE on ingestor.sources, feed_catalog, source_rules, source_facts,
-- source_register and feed_source_links for their triggers, until the commit; no reader
-- waits. All six are taken first, in the order that a registration and
-- the platform's publish of its catalogue take them. The rule of
-- every source with facts is computed once, some 0.1 ms each. On 2026-12-23 no source's
-- facts allowed less than its rulings, so this file writes no rule there.
-- Run again, the file changes nothing.
--
-- rollback: in one transaction:
--   set local lock_timeout = '5s';
--   drop trigger source_facts_rule on public.source_facts;
--   drop trigger source_rules_facts on public.source_rules;
--   drop trigger source_register_facts on public.source_register;
--   drop trigger feed_source_links_facts on public.feed_source_links;
--   drop trigger source_rules_locked on public.source_facts;
--   drop trigger source_rules_locked on public.source_register;
--   drop trigger source_rules_locked on public.feed_source_links;
--   drop trigger source_rules_locked on public.feed_catalog;
--   drop trigger source_rules_locked on ingestor.sources;
--   drop function ingestor.lock_source_rules();
--   comment on function ingestor.give_feed(text, text) is null;
--   drop function ingestor.rule_changed_source(), ingestor.rule_all_sources();
--   drop function ingestor.register_source(jsonb);
--   drop function ingestor.rule_sources(text[]);
--   drop function ingestor.rule_of(text);
--   drop function ingestor.facts_fault(jsonb);
--   alter function ingestor.register_source_facts(jsonb) rename to register_source;
--   comment on function ingestor.register_source(jsonb) as 0422 writes it, and grant execute on it to viafrei_ingestor;
--   delete from schema_migrations where version = 428;
-- Register rows written meanwhile stay, and so does what the facts say. The rules below 0
-- stay too, and keep their feeds hidden; delete one by hand once the feed may be shown.

set local lock_timeout = '5s';

lock table ingestor.sources, public.feed_catalog, public.source_rules, public.source_facts, public.source_register, public.feed_source_links in share row exclusive mode;

do $$
begin
  if to_regprocedure('ingestor.register_source_facts(jsonb)') is null then
    alter function ingestor.register_source(jsonb) rename to register_source_facts;
  end if;
end $$;
revoke all on function ingestor.register_source_facts(jsonb) from public, viafrei_ingestor;
comment on function ingestor.register_source_facts(jsonb) is 'What 0422''s register_source did: the catalogue row and the facts of the transaction''s source. Called by ingestor.register_source alone (0428).';

-- What is wrong with facts.kinds or facts.charging; null when nothing is.
create or replace function ingestor.facts_fault(facts jsonb) returns text
 language sql immutable set search_path to 'pg_catalog', 'pg_temp'
as $$
  select case
    when not facts ? 'kinds' then null
    when jsonb_typeof(facts -> 'kinds') <> 'array' then 'kinds is no list'
    when exists (select 1 from jsonb_array_elements(facts -> 'kinds') k
                  where coalesce(k.value ->> 'kind', '') !~ '^[a-z][a-z0-9_]{1,62}$'
                     or coalesce(jsonb_typeof(k.value -> 'names'), 'missing') <> 'object'
                     or k.value -> 'names' = '{}')
      then 'kinds holds one without a kind or without names'
    when exists (select 1 from jsonb_array_elements(facts -> 'kinds') k cross join lateral jsonb_each(k.value -> 'names') n
                  where n.key !~ '^[a-z]{2}$' or jsonb_typeof(n.value) <> 'string' or n.value #>> '{}' !~ '\S')
      then 'kinds holds a name without a two-letter language or without a word'
    when (select count(*) <> count(distinct k.value ->> 'kind') from jsonb_array_elements(facts -> 'kinds') k)
      then 'kinds holds one kind twice'
  end
  union all
  select case
    when not facts ? 'charging' then null
    when jsonb_typeof(facts -> 'charging') <> 'object' then 'charging is no object'
    when coalesce(facts #>> '{charging,role}', '') not in ('site', 'status') then 'charging.role is neither site nor status'
    when exists (select 1 from jsonb_object_keys(facts -> 'charging') k(key)
                  where k.key <> all (case facts #>> '{charging,role}' when 'site' then array['role', 'site_rank']
                                      else array['role', 'points_from', 'stale_after_s', 'statement_max_age_s', 'frozen_after_s'] end))
      then 'charging holds a key its role does not have'
    when facts #> '{charging,points_from}' <> 'null' and coalesce(facts #>> '{charging,points_from}', '') !~ '^[a-z][a-z0-9_-]{2,62}$'
      then 'charging.points_from is no feed key'
    when exists (select 1 from jsonb_each(facts -> 'charging') v
                  where v.key in ('site_rank', 'stale_after_s', 'statement_max_age_s', 'frozen_after_s')
                    and not (v.key = 'frozen_after_s' and v.value = 'null')
                    and (jsonb_typeof(v.value) <> 'number' or v.value #>> '{}' !~ case v.key when 'site_rank' then '^([1-9]|[1-8][0-9])$' else '^[1-9][0-9]{0,8}$' end))
      then 'charging holds a number out of its range'
  end
  order by 1
  limit 1
$$;
revoke all on function ingestor.facts_fault(jsonb) from public;

-- The rule of 3 for one source: the stricter of the first ruling its key matches and its facts; excluded is null when that is the ruling itself.
create or replace function ingestor.rule_of(p_source text) returns public.source_rules
 language plpgsql stable set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_owned constant boolean := ingestor.owns_feed(p_source);
  v_facts jsonb;
  v_ruling public.source_rules;
  v_new public.source_rules;
  v_allowed text[];
  v_more boolean;
  v_class text;
begin
  select f.facts into v_facts from public.source_facts f where f.source_id = p_source;
  select * into v_ruling from public.source_rules k where k.priority >= 0 and p_source ~ k.pattern order by k.priority limit 1;
  v_ruling.excluded := coalesce(v_ruling.excluded, false);
  v_ruling.audience := coalesce(v_ruling.audience, 'public');
  v_ruling.display_class := coalesce(v_ruling.display_class, 'open');
  v_new := v_ruling;

  if v_owned and not v_ruling.excluded and v_ruling.display_class <> 'withhold' then
    v_allowed := array(select jsonb_array_elements_text(v_facts #> '{licence,use_classes}'));
    -- whether the rulings give the source to a use class its facts leave out: a reader takes the classes of the register row, and of these consumer alone when the ruling is not open
    v_more := exists (select 1 from public.source_register g cross join unnest(g.use_classes) u
                       where g.source_id = coalesce((select l.source_id from public.feed_source_links l where l.feed_key = p_source), v_facts #>> '{licence,id}')
                         and (v_ruling.display_class = 'open' or u = 'consumer') and u <> all (v_allowed));
    v_class := case when (v_facts #> '{licence,no_redistribution}')::boolean then 'no_redistribution'
                    when (v_facts #> '{licence,consumer_answers_only}')::boolean then 'consumer_only'
                    when v_more then 'consumer_only' end;
    v_class := coalesce(v_facts #>> '{display,class}', v_class, 'open');
    if v_ruling.display_class = 'open' then v_new.display_class := v_class; end if;
    if v_facts #>> '{display,audience}' <> 'public' then v_new.audience := 'own'; end if;
    if v_facts #> '{display,shown}' = 'false' or v_class = 'withhold' or v_allowed = '{}'
       or v_more and 'consumer' <> all (v_allowed)
       or v_facts #>> '{display,terms_gate}' <> coalesce(v_ruling.terms_gate, '')
       or v_facts #>> '{display,origin_restriction}' <> coalesce(v_ruling.origin_restriction, '') then
      v_new.excluded := true;
      v_new.display_class := 'withhold';
      v_new.hold_reason := 'config_facts';
    end if;
  end if;

  if v_new is not distinct from v_ruling then v_new := null; end if;
  v_new.pattern := '^' || p_source || '$';
  return v_new;
end $$;
revoke all on function ingestor.rule_of(text) from public;

-- Brings the sources' own rules in step with rule_of: one statement for all that go, one for all that change, one for
-- all that come, for each makes 0402 match every family again. Each is asked for first: a statement that finds no row
-- would still fire that. A source of the ingestor without facts is left as it is.
create or replace function ingestor.rule_sources(p_sources text[]) returns void
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_want public.source_rules[] := array(select ingestor.rule_of(s) from unnest(p_sources) s
                                         where not ingestor.owns_feed(s) or exists (select 1 from public.source_facts f where f.source_id = s));
begin
  if exists (select 1 from unnest(v_want) w join public.source_rules k on k.priority < 0 and k.pattern = w.pattern where w.excluded is null) then
    lock table public.source_rules in share row exclusive mode;
    delete from public.source_rules k using unnest(v_want) w where k.priority < 0 and k.pattern = w.pattern and w.excluded is null;
  end if;
  if exists (select 1 from unnest(v_want) w join public.source_rules k on k.priority < 0 and k.pattern = w.pattern
              where w.excluded is not null and (k.excluded, k.audience, k.display_class, k.terms_gate, k.hold_reason, k.origin_restriction)
                    is distinct from (w.excluded, w.audience, w.display_class, w.terms_gate, w.hold_reason, w.origin_restriction)) then
    lock table public.source_rules in share row exclusive mode;
    update public.source_rules k
       set excluded = w.excluded, audience = w.audience, display_class = w.display_class, terms_gate = w.terms_gate,
           hold_reason = w.hold_reason, origin_restriction = w.origin_restriction
      from unnest(v_want) w
     where k.priority < 0 and k.pattern = w.pattern and w.excluded is not null;
  end if;
  if exists (select 1 from unnest(v_want) w where w.excluded is not null and not exists (select 1 from public.source_rules k where k.priority < 0 and k.pattern = w.pattern)) then
    lock table public.source_rules in share row exclusive mode;
    insert into public.source_rules (priority, pattern, excluded, audience, display_class, terms_gate, hold_reason, origin_restriction)
    select (select least(min(k.priority), 0) from public.source_rules k) - row_number() over (order by w.pattern),
           w.pattern, w.excluded, w.audience, w.display_class, w.terms_gate, w.hold_reason, w.origin_restriction
      from unnest(v_want) w
     where w.excluded is not null and not exists (select 1 from public.source_rules k where k.priority < 0 and k.pattern = w.pattern);
  end if;
end $$;
comment on function ingestor.rule_sources(text[]) is 'Keeps the sources'' own rules in public.source_rules (priority below 0): the stricter of the rulings and their facts, for sources of the ingestor (0428).';
revoke all on function ingestor.rule_sources(text[]) from public;

create or replace function ingestor.rule_changed_source() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  perform ingestor.rule_sources(array[case tg_op when 'DELETE' then old.source_id else new.source_id end]);
  return null;
end $$;
revoke all on function ingestor.rule_changed_source() from public;
create or replace trigger source_facts_rule after insert or update or delete on public.source_facts
  for each row execute function ingestor.rule_changed_source();

-- A ruling, a register row or a link changed: every source again. What rule_sources writes from a trigger changes no other source's rule, so it does not come back here.
create or replace function ingestor.rule_all_sources() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  perform ingestor.rule_sources(array(select f.source_id from public.source_facts f));
  return null;
end $$;
revoke all on function ingestor.rule_all_sources() from public;
create or replace trigger source_rules_facts after insert or update or delete on public.source_rules
  for each statement when (pg_trigger_depth() = 0) execute function ingestor.rule_all_sources();
create or replace trigger source_register_facts after insert or update or delete on public.source_register
  for each statement execute function ingestor.rule_all_sources();
create or replace trigger feed_source_links_facts after insert or update or delete on public.feed_source_links
  for each statement execute function ingestor.rule_all_sources();

-- Before the first row, and before 0402's sync takes its weaker lock.
create or replace function ingestor.lock_source_rules() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  lock table public.source_rules in share row exclusive mode;
  return null;
end $$;
revoke all on function ingestor.lock_source_rules() from public;
create or replace trigger source_rules_locked before insert or update or delete on public.source_facts
  for each statement execute function ingestor.lock_source_rules();
create or replace trigger source_rules_locked before insert or update or delete on public.source_register
  for each statement execute function ingestor.lock_source_rules();
create or replace trigger source_rules_locked before insert or update or delete on public.feed_source_links
  for each statement execute function ingestor.lock_source_rules();
create or replace trigger source_rules_locked before insert or delete or update of feed_key on public.feed_catalog
  for each statement execute function ingestor.lock_source_rules();
create or replace trigger source_rules_locked before insert or delete or update of id on ingestor.sources
  for each statement execute function ingestor.lock_source_rules();

comment on function ingestor.give_feed(text, text) is 'Gives a feed of the ingestor back to the publisher named (0416). It takes the feed''s catalogue row before the lock on source_rules, a registration the other way round: stopped by one of the same feed (40P01) it has changed nothing, run it again.';

create or replace function ingestor.register_source(facts jsonb) returns void
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_id text := facts ->> 'id';
  v_charging jsonb := facts -> 'charging';
  v_role text := facts #>> '{charging,role}';
  v_fault text := ingestor.facts_fault(facts);
  v_row public.charging_feed_register;
begin
  if v_fault is not null then
    raise exception 'ingestor.register_source: %: %', coalesce(v_id, 'a source without an id'), v_fault using errcode = '22023';
  end if;
  perform ingestor.register_source_facts(facts);
  if v_charging is null then return; end if;

  select * into v_row from public.charging_feed_register r where r.feed_key = v_id for update;
  if not found then
    v_row.feed_key := v_id;
    v_row.source_id := v_id;
    v_row.role := v_role;
    v_row.writer := 'ingestor';
    if v_role = 'site' then
      v_row.site_rank := 89;
    else
      v_row.stale_after_s := 2700;
      v_row.statement_max_age_s := 1800;
      v_row.frozen_after_s := 86400;
    end if;
  elsif v_row.writer <> 'ingestor' then
    raise exception 'ingestor.register_source: % is written by % in charging_feed_register', v_id, v_row.writer using errcode = '42501';
  elsif v_row.role <> v_role then
    raise exception 'ingestor.register_source: % is a % feed in charging_feed_register, not a % feed', v_id, v_row.role, v_role using errcode = '22023';
  end if;
  v_row.site_rank := coalesce((v_charging ->> 'site_rank')::smallint, v_row.site_rank);
  v_row.stale_after_s := coalesce((v_charging ->> 'stale_after_s')::integer, v_row.stale_after_s);
  v_row.statement_max_age_s := coalesce((v_charging ->> 'statement_max_age_s')::integer, v_row.statement_max_age_s);
  if v_charging ? 'frozen_after_s' then v_row.frozen_after_s := (v_charging ->> 'frozen_after_s')::integer; end if;
  if v_charging ? 'points_from' then
    v_row.points_from := (select r.feed_key from public.charging_feed_register r where r.feed_key = v_charging ->> 'points_from' and r.role = 'site');
  end if;

  insert into public.charging_feed_register as r select v_row.*
  on conflict (feed_key) do update
     set site_rank = excluded.site_rank, stale_after_s = excluded.stale_after_s, statement_max_age_s = excluded.statement_max_age_s,
         frozen_after_s = excluded.frozen_after_s, points_from = excluded.points_from
   where r is distinct from excluded;
end $$;
comment on function ingestor.register_source(jsonb) is 'Writes the feed_catalog row and the facts of the transaction''s source from one jsonb, the config''s; with facts.charging its row of charging_feed_register too (0422, 0428).';
revoke all on function ingestor.register_source(jsonb) from public;
grant execute on function ingestor.register_source(jsonb) to viafrei_ingestor;

do $$ begin perform ingestor.rule_sources(array(select f.source_id from public.source_facts f)); end $$;
