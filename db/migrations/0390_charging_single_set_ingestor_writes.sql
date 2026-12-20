-- One set of charging tables for both writers: viafrei-ingestor writes public.charging_sites, public.charging_points
-- and public.charging_point_status for the feeds the register gives it, beside the platform's loads, and the AFIR
-- prices a point publishes per minute and per session get columns of their own.
--
-- Why one set. The readers (viafrei-api's charging statements, the twin and derived refreshes, the newest-status
-- tables 0354/0367 keep) all read these public tables by source_feed. The domain tables 0295/0296 made for the
-- ingestor (domains.charging_points, domains.charging_point_status) have the national register's shape, no
-- writer and no reader (0 rows on production, 2026-12-20); a second set would need every read twice. 0392 drops
-- them. The ingestor writes here instead, row-level security deciding which rows, as on its domain tables.
--
-- 1. charging_feed_register.writer: 'app' (the platform's loads, every row today) or 'ingestor'. A feed moves by one
--    update of its row, when its ingestor source is enabled; its rows, keys and source_feed stay as they are.
--
-- 2. Row-level security on the three tables, ENABLED and not forced: the tables' owner (the platform's writer, a
--    superuser on production) bypasses it and writes as today.
--    - <table>_read: SELECT for every role, using (true). It filters nothing: every role that holds SELECT on the
--      table (api_reader, viafrei_mcp on the status, the ingestor) reads every row as before. A constant-true policy
--      adds no qualifier, so the API's named statements keep their plans (test/charging-single-set-0390).
--    - <table>_ingestor_insert / _update, to viafrei_ingestor only: a row whose source_feed is the transaction's
--      viafrei.source_id (the setting the ingestor's engine makes per source, as on every domain table) AND whose
--      feed the register gives the ingestor. No setting, or another feed, no write; a row of a platform feed can be
--      neither inserted nor taken over by an upsert (the update's USING refuses the existing row).
--    - charging_point_status takes ticks only: no update policy and no UPDATE grant (ticks are append-only). The
--      parent's policies govern every day partition read or written through the parent; no partition is granted.
--
-- 3. The six trigger functions on charging_point_status (charging_status_runs_*, charging_point_status_newest_* and
--    _newest_delta_*) run as their owner (SECURITY DEFINER; each already pins its search_path to pg_catalog, public,
--    pg_temp). An ingestor tick keeps charging_status_runs, charging_point_status_newest and _newest_delta exactly as a
--    platform tick does, while those three tables stay closed to the ingestor. A trigger function cannot be called
--    on its own, so the definer right reaches nothing else.
--
-- 4. charging_points.price_per_minute and price_per_session, numeric(6,3) in the point's price_currency, like
--    price_per_kwh: AFIR's ad-hoc energyPrice of priceType pricePerMinute and flatRate, the first of the chosen ad-hoc
--    rate without a validity window, as price_per_kwh is taken. Null when none is published. A windowed per-minute
--    fee (a blocking fee from minute N) is a tariff, not a price, and stays in extras as the platform keeps it today.
--    Both checked >= 0, NOT VALID: the columns are new, every existing row holds null, which passes; validating
--    would read the 478 MB heap again under this file's ACCESS EXCLUSIVE lock. New and updated rows are checked.
--    Adding a nullable column without a default rewrites nothing.
--
-- 5. Grants: viafrei_ingestor gets SELECT on charging_feed_register (its policies read it), SELECT, INSERT, UPDATE on
--    charging_sites and charging_points, SELECT, INSERT on charging_point_status. No DELETE anywhere: a point the
--    feed dropped is closed (closed_at), never deleted. It already holds EXECUTE on refresh_charging_derived and
--    refresh_charging_twin_pairs (0326, 0331), the refreshes after a load.
--
-- Locks. ENABLE ROW LEVEL SECURITY, CREATE POLICY and ADD COLUMN take ACCESS EXCLUSIVE on their table for a moment
-- (no rewrite, no scan); the lock_timeout gives up behind a long reader instead of queueing every reader behind
-- this file, and migrate retries.
--
-- rollback:
--   drop policy charging_sites_read on public.charging_sites; drop policy charging_sites_ingestor_insert on public.charging_sites; drop policy charging_sites_ingestor_update on public.charging_sites;
--   drop policy charging_points_read on public.charging_points; drop policy charging_points_ingestor_insert on public.charging_points; drop policy charging_points_ingestor_update on public.charging_points;
--   drop policy charging_point_status_read on public.charging_point_status; drop policy charging_point_status_ingestor_insert on public.charging_point_status;
--   alter table public.charging_sites disable row level security; alter table public.charging_points disable row level security; alter table public.charging_point_status disable row level security;
--   revoke all on public.charging_feed_register, public.charging_sites, public.charging_points, public.charging_point_status from viafrei_ingestor;
--   alter function <each of the six trigger functions>() security invoker;
--   alter table public.charging_points drop column price_per_minute, drop column price_per_session;   (irreversible for the values written since)
--   alter table public.charging_feed_register drop column writer;
--   delete from schema_migrations where version = 390;

set local lock_timeout = '5s';

alter table public.charging_feed_register
  add column writer text not null default 'app'
    constraint charging_feed_register_writer_check check (writer in ('app', 'ingestor'));
comment on column public.charging_feed_register.writer is 'Who writes the feed''s rows: app (the platform''s loads) or ingestor (viafrei-ingestor, under row-level security on the charging tables).';

alter table public.charging_points
  add column price_per_minute numeric(6,3),
  add column price_per_session numeric(6,3),
  add constraint charging_points_price_per_minute_check check (price_per_minute >= 0) not valid,
  add constraint charging_points_price_per_session_check check (price_per_session >= 0) not valid;
comment on column public.charging_points.price_per_minute is 'AFIR ad-hoc price per minute of charging, in price_currency; null when none is published. A windowed (blocking) fee stays in extras.';
comment on column public.charging_points.price_per_session is 'AFIR ad-hoc flat price per charging session, in price_currency; null when none is published.';

alter table public.charging_sites enable row level security;
create policy charging_sites_read on public.charging_sites for select using (true);
create policy charging_sites_ingestor_insert on public.charging_sites for insert to viafrei_ingestor
  with check (source_feed = current_setting('viafrei.source_id', true)
              and exists (select 1 from public.charging_feed_register r where r.feed_key = charging_sites.source_feed and r.writer = 'ingestor'));
create policy charging_sites_ingestor_update on public.charging_sites for update to viafrei_ingestor
  using (source_feed = current_setting('viafrei.source_id', true)
         and exists (select 1 from public.charging_feed_register r where r.feed_key = charging_sites.source_feed and r.writer = 'ingestor'))
  with check (source_feed = current_setting('viafrei.source_id', true)
              and exists (select 1 from public.charging_feed_register r where r.feed_key = charging_sites.source_feed and r.writer = 'ingestor'));

alter table public.charging_points enable row level security;
create policy charging_points_read on public.charging_points for select using (true);
create policy charging_points_ingestor_insert on public.charging_points for insert to viafrei_ingestor
  with check (source_feed = current_setting('viafrei.source_id', true)
              and exists (select 1 from public.charging_feed_register r where r.feed_key = charging_points.source_feed and r.writer = 'ingestor'));
create policy charging_points_ingestor_update on public.charging_points for update to viafrei_ingestor
  using (source_feed = current_setting('viafrei.source_id', true)
         and exists (select 1 from public.charging_feed_register r where r.feed_key = charging_points.source_feed and r.writer = 'ingestor'))
  with check (source_feed = current_setting('viafrei.source_id', true)
              and exists (select 1 from public.charging_feed_register r where r.feed_key = charging_points.source_feed and r.writer = 'ingestor'));

alter table public.charging_point_status enable row level security;
create policy charging_point_status_read on public.charging_point_status for select using (true);
create policy charging_point_status_ingestor_insert on public.charging_point_status for insert to viafrei_ingestor
  with check (source_feed = current_setting('viafrei.source_id', true)
              and exists (select 1 from public.charging_feed_register r where r.feed_key = charging_point_status.source_feed and r.writer = 'ingestor'));

alter function public.charging_status_runs_note() security definer;
alter function public.charging_status_runs_recompute() security definer;
alter function public.charging_point_status_newest_note() security definer;
alter function public.charging_point_status_newest_restate() security definer;
alter function public.charging_point_status_newest_delta_note() security definer;
alter function public.charging_point_status_newest_delta_restate() security definer;

grant select on public.charging_feed_register to viafrei_ingestor;
grant select, insert, update on public.charging_sites, public.charging_points to viafrei_ingestor;
grant select, insert on public.charging_point_status to viafrei_ingestor;
