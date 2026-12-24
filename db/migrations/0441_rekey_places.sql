-- Places of one feed key move to a key of their own, and keep their ids.
--
-- A feed is switched to the ingestor by its key, and one key of the platform may hold
-- messages, car parks and charging sites of one publisher, which the ingestor reads as a
-- source each. ingestor.rekey_places(p_from, p_to, p_table, p_runs_under) gives the rows of one table the
-- new key, closed rows too, and returns how many:
--   public.parking_facilities  source_feed, and facilities_source where it names the old
--                              key; id, external_id, attribution_id and first_seen_at stay;
--   public.charging_sites      source_feed; site_id and first_seen_at stay.
-- source_run_id goes to null, for it names a run of the other writer; updated_at stays, for
-- nothing changed for a reader. Where a public id is the old key and the row's own id
-- (<old key>:<site_id>), the readers go on writing and accepting it: the stored part of
-- it does not change here, and the key in it is theirs to keep.
--
-- FIRST the platform's writer of the old key is off. This function sees a run that is open, and
-- no run that starts later: such a run would write its rows again under the old key.
--
-- p_runs_under is the key the platform schedules that writer under, as in ingestor.take_feed
-- (0416): left out, the old key itself; the old key said once more when the platform no longer
-- runs it. An old key the ingestor owns needs none, for the platform runs nothing for it.
--
-- It refuses another table, or no two different keys (22023); an old key that is no feed,
-- or has no row in the table (P0002); a new key that is not the ingestor's (P0002); a
-- p_runs_under the platform does not schedule, for an open run could not be seen (22023);
-- a new key with rows in the table (23505); charging sites with points under the old key
-- (23503); and an open run of one of the keys, the platform's or the ingestor's (55006).
-- It writes no licence and no rule: the new key has the facts and the charging register row
-- its own registration wrote (ingestor.register_source, 0422 and 0428).
--
-- Run by the owner of the database, as ingestor.take_feed is; nobody else may execute it.
-- Way back of a call: the same call with the keys changed round, while the ingestor still has
-- the old key, so before ingestor.give_feed.
--
-- Locks: none by this file. A call locks the rows it changes, some thousands, and the two
-- catalogue rows, until its commit.
--
-- rollback:
--   drop function ingestor.rekey_places(text, text, text, text);
--   delete from schema_migrations where version = 441;

set local lock_timeout = '5s';

create or replace function ingestor.rekey_places(p_from text, p_to text, p_table text, p_runs_under text default null) returns bigint
 language plpgsql set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare v_taken boolean; v_n bigint;
begin
  if p_from is null or p_to is null or p_from = p_to or coalesce(p_table, '') not in ('public.parking_facilities', 'public.charging_sites') then
    raise exception 'ingestor.rekey_places: name two keys, and public.parking_facilities or public.charging_sites' using errcode = '22023';
  end if;
  perform 1 from public.feed_catalog c where c.feed_key in (p_from, p_to) order by c.feed_key for update;
  if not exists (select 1 from public.feed_catalog c where c.feed_key = p_from) then
    raise exception 'ingestor.rekey_places: no feed_key %', p_from using errcode = 'P0002';
  end if;
  if not ingestor.owns_feed(p_to) then
    raise exception 'ingestor.rekey_places: feed_key % is not registered as the ingestor''s', p_to using errcode = 'P0002';
  end if;
  if p_runs_under is distinct from p_from and not ingestor.owns_feed(p_from)
     and not exists (select 1 from public.source_schedule s where s.source_key = coalesce(p_runs_under, p_from)) then
    raise exception 'ingestor.rekey_places: the platform schedules no source %, so an open run of feed_key % cannot be seen', coalesce(p_runs_under, p_from), p_from
      using errcode = '22023', hint = 'name the key it runs under as the fourth argument; the old key itself when the platform no longer runs it';
  end if;
  if exists (select 1 from public.source_schedule s
              where s.source_key in (p_from, p_to, p_runs_under) and s.running_since is not null
                and greatest(s.running_since, s.heartbeat_at) > clock_timestamp() - interval '10 minutes')
     or exists (select 1 from public.ingest_runs r
                 where r.provider in (p_from, p_to, p_runs_under) and r.status = 'running' and r.started_at > clock_timestamp() - interval '6 hours')
     or exists (select 1 from ingestor.runs r join ingestor.source_state s on s.source_id = r.source_id
                 where r.source_id in (p_from, p_to) and r.status = 'running' and s.next_due_at > clock_timestamp()) then
    raise exception 'ingestor.rekey_places: %, % or % has an open run', p_from, p_to, coalesce(p_runs_under, p_from) using errcode = '55006';
  end if;
  execute format('select exists (select 1 from %s where source_feed = $1)', p_table::regclass) into v_taken using p_to;
  if v_taken then
    raise exception 'ingestor.rekey_places: % has rows of % already', p_table, p_to using errcode = '23505';
  end if;

  if p_table = 'public.parking_facilities' then
    update public.parking_facilities p
       set source_feed = p_to, facilities_source = case when p.facilities_source = p_from then p_to else p.facilities_source end, source_run_id = null
     where p.source_feed = p_from;
  else
    if exists (select 1 from public.charging_points c where c.source_feed = p_from) then
      raise exception 'ingestor.rekey_places: public.charging_points has points of %', p_from using errcode = '23503';
    end if;
    update public.charging_sites s set source_feed = p_to, source_run_id = null where s.source_feed = p_from;
  end if;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'ingestor.rekey_places: % has no row of %', p_table, p_from using errcode = 'P0002';
  end if;
  return v_n;
end $$;
comment on function ingestor.rekey_places(text, text, text, text) is 'Gives the places of one feed key in parking_facilities or charging_sites another key, their ids kept; run by the database''s owner at a switch (0441).';
revoke all on function ingestor.rekey_places(text, text, text, text) from public;
