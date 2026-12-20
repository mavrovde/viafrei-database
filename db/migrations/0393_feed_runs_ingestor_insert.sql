-- viafrei-ingestor records the cycles of the charging feeds it writes in public.feed_runs, as the platform's loads do:
-- an INSERT of its own feed's runs, nothing else (AFIR, after 0390).
--
-- Why. The API's charging liveness (api_charging_status_liveness: the newest conclusive cycle, the jump, the
-- validator) and its last-body read (api_charging_last_bodies) read feed_runs by feed_key. 0390 lets the ingestor
-- write a feed's sites, points and status ticks; without a run of that feed in feed_runs the API reads the feed as
-- one that never landed a cycle. The readers stay as they are.
--
-- What.
--   - row-level security enabled (not forced) on public.feed_runs: the owner (the platform's loads, the retention,
--     the derived tables' triggers) bypasses it and writes as before;
--   - feed_runs_read: SELECT for every role, using (true). It filters nothing: every role that holds SELECT on the
--     table (api_reader's column grants among them) reads every row it read before, and a constant-true qualifier
--     leaves the planner's plans as they were (test/feed-runs-ingestor-0393);
--   - feed_runs_ingestor_insert: viafrei_ingestor inserts a run whose feed_key is the transaction's viafrei.source_id
--     and whose register row (charging_feed_register) says writer = 'ingestor'. A platform feed, another source's
--     feed, or a transaction with no source set is refused;
--   - INSERT on public.feed_runs to viafrei_ingestor. No SELECT, UPDATE or DELETE: a run is inserted once it is
--     known (finished_at, status, items_seen); id comes from the identity. The insert triggers
--     (control.feed_state_after_change, public.feed_versions_bump) are security definer since the baseline, so the
--     ingestor's run folds into control.feed_state and bumps feed_versions as a platform run does.
--
-- Locks: ENABLE ROW LEVEL SECURITY, CREATE POLICY and GRANT take ACCESS EXCLUSIVE on feed_runs for a catalogue update
-- only (no rewrite, no scan); the lock_timeout gives up instead of queueing behind a long read.
--
-- rollback:
--   revoke insert on public.feed_runs from viafrei_ingestor;
--   drop policy feed_runs_ingestor_insert on public.feed_runs;
--   drop policy feed_runs_read on public.feed_runs;
--   alter table public.feed_runs disable row level security;
--   delete from schema_migrations where version = 393;

set local lock_timeout = '5s';

alter table public.feed_runs enable row level security;

create policy feed_runs_read on public.feed_runs for select using (true);
create policy feed_runs_ingestor_insert on public.feed_runs for insert to viafrei_ingestor
  with check (feed_key = current_setting('viafrei.source_id', true)
              and exists (select 1 from public.charging_feed_register r where r.feed_key = feed_runs.feed_key and r.writer = 'ingestor'));

grant insert on public.feed_runs to viafrei_ingestor;
