-- public.charging_point_status_newest_delta: the newest deltaPull status tick
-- of each charging point and feed, filled here from the ticks held; 0368 adds
-- the triggers that keep it. And public.charging_point_status_held_since():
-- the oldest instant whose ticks the day partitions still hold.
--
-- Why. A charging read near a point (the API's places near) takes, per match
-- key, the newest tick in a window ending at the request's clock:
--   - any tick newer than the snapshot window (48 hours or more), or
--   - a deltaPull tick newer than the delta window (30 days),
-- whichever is newest. charging_point_status_newest (0354) holds the newest
-- tick of each (evse_id, source_feed). That is the answer when it lies inside
-- the snapshot window. When it does not (a key whose feed moved from deltaPull
-- to snapshotPull, its newest snapshot tick older than 48 hours), the answer is
-- the newest deltaPull tick inside the delta window, which 0354 does not hold:
-- this table holds it. The two together answer a key with at most two
-- primary-key probes instead of a walk of every day partition of 30 days.
--
-- The retention edge. Both tables outlive retention (no row trigger fires when
-- a day is detached and dropped), while the tick walk sees only the days still
-- attached. A reader that must answer exactly what the walk answers also asks
-- that the row it takes is not older than charging_point_status_held_since():
-- the lower bound of the oldest day partition attached and not pending a
-- detach. Retention retires days oldest first, so the days held are
-- contiguous from that bound on; a day detached out of order by hand would
-- leave a gap this bound cannot see. A DEFAULT partition, which none of this
-- table has today, may hold ticks older than every day: its oldest tick then
-- bounds instead, read through the parent table (the readers' SELECT is on the
-- parent, not on a partition), its day partitions pruned by that bound. A
-- MINVALUE bound is -infinity. No partition at all: null, and nothing compares
-- as held.
--
-- Columns: those of charging_point_status_newest, in its order; the same row
-- is carried. fillfactor 80, as 0354's: every newer deltaPull tick rewrites
-- its row.
--
-- The fill: the newest deltaPull tick (lower(exchange_protocol) = 'deltapull',
-- the reader's own test) of each (evse_id, source_feed) of every day partition,
-- one scan of the tick table, as 0354's (production: about 6 M ticks; the
-- deltaPull share was not counted, the count past 30 s was stopped). Nothing
-- else writes the table yet: 0368's triggers come after this file's commit.
-- What waits on what is 0354's: ACCESS SHARE on the tick table and every
-- partition until commit, the status writers' inserts do not wait, a
-- retention detach waits behind the fill (lock_timeout 3s, then 55P03 and the
-- next run retries it). A tick committed after the fill's snapshot is 0368's
-- catch-up's.
--
-- Read by: api_reader and viafrei_mcp the table and the function, as they read
-- charging_point_status_newest. No view: the digest does not read it.
--
-- rollback:
--   drop function if exists public.charging_point_status_held_since();
--   drop table if exists public.charging_point_status_newest_delta;
--   delete from schema_migrations where version = 367;

set local lock_timeout = '5s';

CREATE TABLE public.charging_point_status_newest_delta (
    evse_id text NOT NULL,
    observed_at timestamp with time zone NOT NULL,
    feed_ts timestamp with time zone,
    last_updated timestamp with time zone,
    source_feed text NOT NULL,
    status text,
    operation_status text,
    opening_status text,
    exchange_protocol text,
    confidentiality text,
    source_run_id bigint,
    CONSTRAINT charging_point_status_newest_delta_pkey PRIMARY KEY (evse_id, source_feed)
)
WITH (fillfactor = 80);

COMMENT ON TABLE public.charging_point_status_newest_delta IS 'The newest deltaPull charging_point_status tick (lower(exchange_protocol) = ''deltapull'') of each (evse_id, source_feed), the columns of charging_point_status_newest; filled by 0367, kept by the tick table''s row triggers (0368, the newer observed_at wins), never pruned by retention: a reader bounds it by charging_point_status_held_since().';

CREATE FUNCTION public.charging_point_status_held_since() RETURNS timestamp with time zone
    LANGUAGE plpgsql STABLE
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
declare
  edge timestamptz;
  has_default boolean;
  oldest timestamptz;
begin
  select min(case when b = 'DEFAULT' then null
                  when b ~ '^FOR VALUES FROM \(MINVALUE\)' then '-infinity'::timestamptz
                  else (regexp_match(b, '^FOR VALUES FROM \(''([^'']+)''\)'))[1]::timestamptz end),
         coalesce(bool_or(b = 'DEFAULT'), false)
    into edge, has_default
    from (select pg_get_expr(c.relpartbound, c.oid) as b
            from pg_inherits h join pg_class c on c.oid = h.inhrelid
           where h.inhparent = 'public.charging_point_status'::regclass and not h.inhdetachpending) p;
  -- The DEFAULT partition's ticks older than every day are read through the parent: its readers hold SELECT on
  -- the parent, not on the partition. observed_at < edge prunes every day partition (edge is their lowest bound)
  -- and leaves the DEFAULT one; with no day partition, the DEFAULT one is all there is. A MINVALUE bound is
  -- already the lowest instant: nothing is read.
  if has_default and edge is distinct from '-infinity'::timestamptz then
    if edge is null then
      select min(t.observed_at) into oldest from public.charging_point_status t;
    else
      select min(t.observed_at) into oldest from public.charging_point_status t where t.observed_at < edge;
    end if;
    if oldest is not null then
      edge := oldest;
    end if;
  end if;
  return edge;
end
$$;

COMMENT ON FUNCTION public.charging_point_status_held_since() IS 'The oldest instant whose charging_point_status ticks are still held: the lower bound of the oldest day partition attached and not pending a detach (MINVALUE: -infinity), or the DEFAULT partition''s oldest tick when older; null without a partition (0367)';

REVOKE ALL ON FUNCTION public.charging_point_status_held_since() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.charging_point_status_held_since() TO api_reader;
GRANT EXECUTE ON FUNCTION public.charging_point_status_held_since() TO viafrei_mcp;

GRANT SELECT ON TABLE public.charging_point_status_newest_delta TO api_reader;
GRANT SELECT ON TABLE public.charging_point_status_newest_delta TO viafrei_mcp;

insert into public.charging_point_status_newest_delta
       (evse_id, observed_at, feed_ts, last_updated, source_feed, status, operation_status, opening_status, exchange_protocol, confidentiality, source_run_id)
select distinct on (t.evse_id, t.source_feed)
       t.evse_id, t.observed_at, t.feed_ts, t.last_updated, t.source_feed, t.status, t.operation_status, t.opening_status,
       t.exchange_protocol, t.confidentiality, t.source_run_id
  from public.charging_point_status t
 where lower(t.exchange_protocol) = 'deltapull'
 order by t.evse_id, t.source_feed, t.observed_at desc;
