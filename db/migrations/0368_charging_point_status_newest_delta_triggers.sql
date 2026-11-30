-- The two row triggers that keep public.charging_point_status_newest_delta
-- (0367) current, and the catch-up of the deltaPull ticks written between
-- 0367's fill and them. 0355's triggers, which keep
-- charging_point_status_newest, are left as they are.
--
-- Cloned to every day partition, existing and future, as 0355's are:
--   charging_point_status_newest_delta_note, after insert of a deltaPull tick
--     (lower(exchange_protocol) = 'deltapull', the trigger's WHEN, so a
--     snapshot tick runs no function): the tick replaces the feed's row of the
--     point only when it is newer; an equal or older one never overwrites it;
--   charging_point_status_newest_delta_restate, after update or delete: when
--     the changed tick was the row held, the row is taken again from the
--     deltaPull ticks left (none left, no row); an update's new tick, when it
--     is deltaPull, is then noted as an insert is. The writers only append.
-- Retention fires neither (a whole day is detached and dropped), so a row
-- outlives the retained days; a reader bounds it by
-- charging_point_status_held_since() (0367).
--
-- The catch-up: every deltaPull tick from 0367's applied_at less an hour on,
-- newer wins, inside the lock window of the trigger creation, as 0355's: a
-- writer that holds a pulled tick more than an hour before its commit, across
-- the migration, is the one case not covered.
--
-- What waits on what is 0355's: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on the
-- table and every partition (lock_timeout 5s, then 55P03 and migrate retries
-- the file); the status writers' inserts and retention's detach wait until
-- this file's commit, for the catalogue work and a catch-up over the last hour
-- or so of ticks (BRIN on observed_at).
--
-- rollback:
--   drop trigger if exists charging_point_status_newest_delta_note on public.charging_point_status;
--   drop trigger if exists charging_point_status_newest_delta_restate on public.charging_point_status;
--   drop function if exists public.charging_point_status_newest_delta_note(), public.charging_point_status_newest_delta_restate();
--   delete from schema_migrations where version = 368;

set local lock_timeout = '5s';

CREATE FUNCTION public.charging_point_status_newest_delta_note() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
begin
  insert into charging_point_status_newest_delta as n
         (evse_id, observed_at, feed_ts, last_updated, source_feed, status, operation_status, opening_status, exchange_protocol, confidentiality, source_run_id)
  values (new.evse_id, new.observed_at, new.feed_ts, new.last_updated, new.source_feed, new.status, new.operation_status, new.opening_status,
          new.exchange_protocol, new.confidentiality, new.source_run_id)
  on conflict (evse_id, source_feed) do update
     set observed_at = excluded.observed_at, feed_ts = excluded.feed_ts, last_updated = excluded.last_updated,
         status = excluded.status, operation_status = excluded.operation_status, opening_status = excluded.opening_status,
         exchange_protocol = excluded.exchange_protocol, confidentiality = excluded.confidentiality, source_run_id = excluded.source_run_id
   where excluded.observed_at > n.observed_at;
  return null;
end
$$;

COMMENT ON FUNCTION public.charging_point_status_newest_delta_note() IS 'After insert of a deltaPull tick on charging_point_status, each row: the tick becomes its point''s and feed''s charging_point_status_newest_delta row when it is newer than the row held (0368)';

CREATE FUNCTION public.charging_point_status_newest_delta_restate() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
begin
  delete from charging_point_status_newest_delta n
   where n.evse_id = old.evse_id and n.source_feed = old.source_feed and n.observed_at = old.observed_at;
  if found then
    insert into charging_point_status_newest_delta as n
           (evse_id, observed_at, feed_ts, last_updated, source_feed, status, operation_status, opening_status, exchange_protocol, confidentiality, source_run_id)
    select t.evse_id, t.observed_at, t.feed_ts, t.last_updated, t.source_feed, t.status, t.operation_status, t.opening_status,
           t.exchange_protocol, t.confidentiality, t.source_run_id
      from charging_point_status t
     where t.evse_id = old.evse_id and t.source_feed = old.source_feed and lower(t.exchange_protocol) = 'deltapull'
     order by t.observed_at desc
     limit 1
    on conflict (evse_id, source_feed) do update
       set observed_at = excluded.observed_at, feed_ts = excluded.feed_ts, last_updated = excluded.last_updated,
           status = excluded.status, operation_status = excluded.operation_status, opening_status = excluded.opening_status,
           exchange_protocol = excluded.exchange_protocol, confidentiality = excluded.confidentiality, source_run_id = excluded.source_run_id
     where excluded.observed_at > n.observed_at;
  end if;
  if tg_op = 'UPDATE' and lower(new.exchange_protocol) = 'deltapull' then
    insert into charging_point_status_newest_delta as n
           (evse_id, observed_at, feed_ts, last_updated, source_feed, status, operation_status, opening_status, exchange_protocol, confidentiality, source_run_id)
    values (new.evse_id, new.observed_at, new.feed_ts, new.last_updated, new.source_feed, new.status, new.operation_status, new.opening_status,
            new.exchange_protocol, new.confidentiality, new.source_run_id)
    on conflict (evse_id, source_feed) do update
       set observed_at = excluded.observed_at, feed_ts = excluded.feed_ts, last_updated = excluded.last_updated,
           status = excluded.status, operation_status = excluded.operation_status, opening_status = excluded.opening_status,
           exchange_protocol = excluded.exchange_protocol, confidentiality = excluded.confidentiality, source_run_id = excluded.source_run_id
     where excluded.observed_at > n.observed_at;
  end if;
  return null;
end
$$;

COMMENT ON FUNCTION public.charging_point_status_newest_delta_restate() IS 'After update or delete on charging_point_status, each row: a changed tick that was its point''s and feed''s charging_point_status_newest_delta row is replaced by the newest deltaPull tick left; an update''s new deltaPull tick is noted as an insert is (0368)';

CREATE TRIGGER charging_point_status_newest_delta_note AFTER INSERT ON public.charging_point_status FOR EACH ROW
  WHEN (lower(new.exchange_protocol) = 'deltapull') EXECUTE FUNCTION public.charging_point_status_newest_delta_note();
CREATE TRIGGER charging_point_status_newest_delta_restate AFTER UPDATE OR DELETE ON public.charging_point_status FOR EACH ROW
  EXECUTE FUNCTION public.charging_point_status_newest_delta_restate();

insert into public.charging_point_status_newest_delta as n
       (evse_id, observed_at, feed_ts, last_updated, source_feed, status, operation_status, opening_status, exchange_protocol, confidentiality, source_run_id)
select distinct on (t.evse_id, t.source_feed)
       t.evse_id, t.observed_at, t.feed_ts, t.last_updated, t.source_feed, t.status, t.operation_status, t.opening_status,
       t.exchange_protocol, t.confidentiality, t.source_run_id
  from public.charging_point_status t
 where t.observed_at >= coalesce((select m.applied_at from schema_migrations m where m.version = 367), '-infinity'::timestamptz) - interval '1 hour'
   and lower(t.exchange_protocol) = 'deltapull'
 order by t.evse_id, t.source_feed, t.observed_at desc
on conflict (evse_id, source_feed) do update
   set observed_at = excluded.observed_at, feed_ts = excluded.feed_ts, last_updated = excluded.last_updated,
       status = excluded.status, operation_status = excluded.operation_status, opening_status = excluded.opening_status,
       exchange_protocol = excluded.exchange_protocol, confidentiality = excluded.confidentiality, source_run_id = excluded.source_run_id
 where excluded.observed_at > n.observed_at;
