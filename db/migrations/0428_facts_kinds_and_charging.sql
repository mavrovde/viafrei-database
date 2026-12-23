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
--
-- 0422's function keeps its body under the name ingestor.register_source_facts, which the
-- ingestor may not call; ingestor.register_source is new, checks the two keys, calls it
-- and writes the register row.
--
-- Locks: none on a table. Run again, it changes nothing.
--
-- rollback: in one transaction:
--   set local lock_timeout = '5s';
--   drop function ingestor.register_source(jsonb);
--   alter function ingestor.register_source_facts(jsonb) rename to register_source;
--   comment on function ingestor.register_source(jsonb) as 0422 writes it, and grant execute on it to viafrei_ingestor;
--   delete from schema_migrations where version = 428;
-- Register rows written meanwhile stay, and so does what the facts say.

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
