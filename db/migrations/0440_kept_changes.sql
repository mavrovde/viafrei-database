-- A source says in its config how long the changes of its messages are kept.
--
-- 1. facts.changes: {"keep_h": 72}, a whole number of hours from 24 to 336. Optional: a
--    source without it is registered as before. ingestor.facts_fault refuses any other form
--    (22023).
-- 2. This release's `partitions retain` reads it: public.road_event_ticks keeps its days for
--    the longer of public.partition_retention.keep_days and the longest keep_h of the
--    enabled sources, in whole days. The table is shared, so the longest value holds for all of its
--    rows. A new value is a new config, neither a migration nor a release. Without such a
--    source the table is kept as today. public.autobahn_jam_hours is not touched: the
--    hourly series stays.
-- 3. ingestor.clear_event_changes(events) deletes the kept changes of these road events, for a
--    message its publisher restricts later. The ingestor may not delete there itself, and
--    the function takes events of the transaction's own source alone (42501).
--
-- Nothing a reader sees changes by this file. Locks: none on a table. Run again, the file
-- changes nothing.
--
-- rollback: first an ingestor that does not call ingestor.clear_event_changes; then in one
-- transaction:
--   drop function ingestor.clear_event_changes(bigint[]);
--   create or replace ingestor.facts_fault as 0428 writes it;
--   delete from schema_migrations where version = 440;
-- A release before this one keeps road_event_ticks for keep_days alone and drops the older days at
-- its next `partitions retain`, for good.

set local lock_timeout = '5s';

-- What is wrong with facts.kinds, facts.charging or facts.changes; null when nothing is.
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
  union all
  select case
    when not facts ? 'changes' then null
    when jsonb_typeof(facts -> 'changes') <> 'object' then 'changes is no object'
    when array(select jsonb_object_keys(facts -> 'changes')) <> '{keep_h}' then 'changes holds not keep_h alone'
    when jsonb_typeof(facts #> '{changes,keep_h}') <> 'number' or facts #>> '{changes,keep_h}' !~ '^(2[4-9]|[3-9][0-9]|[12][0-9][0-9]|3[0-2][0-9]|33[0-6])$'
      then 'changes.keep_h is no whole number from 24 to 336'
  end
  order by 1
  limit 1
$$;
revoke all on function ingestor.facts_fault(jsonb) from public;

-- Deletes the kept changes of these events, of all days; returns how many. An event of another feed refuses the call.
create or replace function ingestor.clear_event_changes(p_events bigint[]) returns bigint
 language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_source text := current_setting('viafrei.source_id', true);
  v_other bigint;
  v_n bigint;
begin
  if not ingestor.owns_feed(v_source) then
    raise exception 'ingestor.clear_event_changes: feed_key % is not the ingestor''s', coalesce(v_source, 'null') using errcode = '42501';
  end if;
  select min(e.id) into v_other from public.road_events e where e.id = any (p_events) and e.feed_key <> v_source;
  if v_other is not null then
    raise exception 'ingestor.clear_event_changes: event % is not of this transaction''s source', v_other using errcode = '42501';
  end if;
  delete from public.road_event_ticks t using public.road_events e
   where e.id = any (p_events) and t.source_id = e.source_id and t.publication_id = e.publication_id;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
comment on function ingestor.clear_event_changes(bigint[]) is 'Deletes the kept changes (road_event_ticks) of road events of the transaction''s source, for the ingestor, which may not delete itself (0440).';
revoke all on function ingestor.clear_event_changes(bigint[]) from public;
grant execute on function ingestor.clear_event_changes(bigint[]) to viafrei_ingestor;
