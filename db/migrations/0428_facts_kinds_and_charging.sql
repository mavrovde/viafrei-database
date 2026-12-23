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
-- 3. A charging feed is stored whatever its facts say, and readers that do not ask the
--    facts go by public.source_rules, where a key no pattern matches is open to all. So
--    the same call keeps one rule for the feed there, ahead of the rulings (priority
--    below 0), while its facts allow less than these rulings and its register row do:
--    excluded when the facts hold it back or open it to nobody, else narrowed. The rule
--    goes when the facts allow as much again, or when the feed is given back. It is
--    written for every charging feed of the ingestor, with facts.charging or without.
--
-- 0422's function keeps its body under the name ingestor.register_source_facts, which the
-- ingestor may not call; ingestor.register_source is new, checks the two keys, calls it
-- and writes the register row.
--
-- Locks: SHARE ROW EXCLUSIVE on charging_feed_register for one trigger; no reader waits.
-- A registration that changes a rule of 3 locks public.source_rules against writers until
-- it ends; of two that do so at once PostgreSQL may stop one (40P01), which then has
-- registered nothing and is tried again. Run again, the file changes nothing.
--
-- rollback: in one transaction:
--   set local lock_timeout = '5s';
--   drop trigger charging_feed_register_rule on public.charging_feed_register;
--   drop function ingestor.drop_charging_rule();
--   drop function ingestor.register_source(jsonb);
--   drop function ingestor.rule_charging_feed(text);
--   drop function ingestor.facts_fault(jsonb);
--   alter function ingestor.register_source_facts(jsonb) rename to register_source;
--   comment on function ingestor.register_source(jsonb) as 0422 writes it, and grant execute on it to viafrei_ingestor;
--   delete from schema_migrations where version = 428;
-- Register rows written meanwhile stay, and so does what the facts say. The rules below 0
-- stay too, and keep their feeds hidden; delete one by hand once the feed may be shown.

set local lock_timeout = '5s';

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

-- The rule of 3 for one feed: written, changed or deleted, as its facts and the rulings now say.
create or replace function ingestor.rule_charging_feed(p_feed text) returns void
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_pattern constant text := '^' || p_feed || '$';
  v_facts jsonb;
  v_ruling public.source_rules;
  v_held public.source_rules;
  v_new public.source_rules;
  v_given text[];
  v_allowed text[];
  v_class text;
  v_gate text;
begin
  select f.facts into v_facts from public.source_facts f where f.source_id = p_feed;
  v_allowed := array(select jsonb_array_elements_text(v_facts #> '{licence,use_classes}'));
  v_class := coalesce(v_facts #>> '{display,class}', 'open');
  v_gate := v_facts #>> '{display,terms_gate}';
  select * into v_ruling from public.source_rules k where k.priority >= 0 and p_feed ~ k.pattern order by k.priority limit 1;
  select * into v_held from public.source_rules k where k.priority < 0 and k.pattern = v_pattern;
  -- what a reader gives by the rulings: the register row's use classes, only consumer when the ruling is not open
  select array(select u from unnest(g.use_classes) u where coalesce(v_ruling.display_class, 'open') = 'open' or u = 'consumer') into v_given
    from public.feed_catalog c
    left join public.feed_source_links l on l.feed_key = c.feed_key
    join public.source_register g on g.source_id = coalesce(l.source_id, c.licence_id)
   where c.feed_key = p_feed;

  v_new := v_ruling;
  v_new.pattern := v_pattern;
  v_new.excluded := coalesce(v_ruling.excluded, false);
  if v_facts #>> '{display,audience}' <> 'public' then v_new.audience := 'own'; end if;
  if v_class <> 'open' and coalesce(v_ruling.display_class, 'open') = 'open' then
    v_new.display_class := v_class;
  elsif not coalesce(v_given, '{}') <@ v_allowed then
    v_new.display_class := 'consumer_only';
  end if;
  if v_facts #> '{display,shown}' = 'false' or v_class = 'withhold' or v_allowed = '{}'
     or (v_class = 'gated' or v_gate is not null) and v_ruling.terms_gate is distinct from v_gate
     or not coalesce(v_given, '{}') <@ v_allowed and not 'consumer' = any (v_allowed) then
    v_new.excluded := true;
    v_new.display_class := 'withhold';
    v_new.hold_reason := 'config_facts';
  end if;

  v_new.priority := v_held.priority;
  if coalesce(v_ruling.excluded, false) or v_ruling.display_class = 'withhold'
     or (v_new.excluded, v_new.audience, v_new.display_class) is not distinct from (coalesce(v_ruling.excluded, false), v_ruling.audience, v_ruling.display_class) then
    v_new := null;
  end if;
  if v_new.pattern is null and v_held.pattern is null or v_new is not distinct from v_held then return; end if;
  lock table public.source_rules in share row exclusive mode;
  delete from public.source_rules k where k.priority < 0 and k.pattern = v_pattern;
  if v_new.pattern is not null then
    v_new.priority := (select least(min(k.priority), 0) - 1 from public.source_rules k);
    insert into public.source_rules select v_new.*;
  end if;
end $$;
comment on function ingestor.rule_charging_feed(text) is 'Keeps the rule of public.source_rules (priority below 0) that lets a charging feed be shown to no more readers than its facts do (0428).';
revoke all on function ingestor.rule_charging_feed(text) from public;

-- A feed given back is ruled by the rulings alone.
create or replace function ingestor.drop_charging_rule() returns trigger
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  delete from public.source_rules k where k.priority < 0 and k.pattern = '^' || new.feed_key || '$';
  return null;
end $$;
revoke all on function ingestor.drop_charging_rule() from public;
create or replace trigger charging_feed_register_rule after update of writer on public.charging_feed_register
  for each row when (old.writer = 'ingestor' and new.writer <> 'ingestor') execute function ingestor.drop_charging_rule();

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
  if v_charging is null then
    if exists (select 1 from public.charging_feed_register r where r.feed_key = v_id) then perform ingestor.rule_charging_feed(v_id); end if;
    return;
  end if;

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
  perform ingestor.rule_charging_feed(v_id);
end $$;
comment on function ingestor.register_source(jsonb) is 'Writes the feed_catalog row and the facts of the transaction''s source from one jsonb, the config''s; with facts.charging its row of charging_feed_register too (0422, 0428).';
revoke all on function ingestor.register_source(jsonb) from public;
grant execute on function ingestor.register_source(jsonb) to viafrei_ingestor;
