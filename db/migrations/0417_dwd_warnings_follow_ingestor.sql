-- dwd_warnings_follow_ingestor: the status, the holdings and the held-rows figure of the DWD weather warnings follow
-- viafrei-ingestor, whose tables viafrei-api answers from.
--
-- viafrei-api reads the warnings from domains.weather_warnings and domains.weather_warnings_en (0396), which
-- viafrei-ingestor writes under the keys dwd-warnungen-gemeinden and dwd-cap-en. It credits them to the families
-- dwd_warnings and dwd_warnings_en and judges their age by control.data_status under those names, and those rows are
-- the main app's own runs into its own two tables. So the age shown was not the age of the rows answered: on
-- 2026-12-22 the ingestor had no good run for three hours while every main app run succeeded, and the answers, with
-- new warnings missing, read as fresh. The day the main app stops its loader the fault turns round: fresh rows
-- would read as stale.
--
-- 1. control.family_status_sources gains `supersedes`. A family with a ledger row of its own kept that row alone
--    (0360). A mapping row that supersedes takes its place: the family's status is the fold of the superseding ledger
--    rows, with ledger 'family', and its own ledger row is not shown. Only while the named ledger row exists: a
--    database where viafrei-ingestor has never run keeps the family's own row, so no family loses its status.
--    The two families are mapped to the ingestor's two keys. The other rows keep their meaning (false).
--    A family with no ledger row of its own is the fold of all its mapping rows, superseding or not, as in 0360; no
--    family has both kinds today, so nothing changes by it.
--    control.ledger_status still shows every ledger row, the main app's two included.
--    What a reader of ledger 'feed' sees: no row for dwd_warnings and dwd_warnings_en. public.feed_checks reads the
--    pause of a feed there, so an owner's pause of the main app's two feeds no longer shows in it.
-- 2. control.family_holdings_datasets: the 'warnings' dataset counts the families of domains.weather_warnings, under
--    the names the API credits (its table warningSources: the two sources above by these two names, any other source
--    by its id). The query keeps 0363's skip scan. viafrei-ingestor already calls the refresh with this table's name.
-- 3. public.ops_rollup_refresh: the held-rows figure 'weather_warnings' is the estimate of domains.weather_warnings.
--    The function reads its relations from a list and passes over a missing one in silence, so the figure would end
--    with the old table. One list entry is changed in the function's own text, and the file fails when that entry is
--    not there exactly once.
--
-- Safe while both loaders run; no table changes hands and nothing is dropped. alter table takes an ACCESS EXCLUSIVE
-- lock on control.family_status_sources and create or replace view one on control.data_status, and both last until
-- COMMIT: every reader of the status waits from the first of them on. So they come last. The holdings go first, as
-- their recount can wait for a loader's recount of the same dataset; the rollup's function follows, and after the two
-- locks only the closing check runs. lock_timeout bounds each wait. The holdings' advisory lock is taken before their
-- row, the order control.family_holdings_refresh takes them in, so the file and a loader cannot deadlock.
--
-- The closing check refuses the file when, for a family whose ingestor key is in the ledger, control.data_status does
-- not hold exactly one row, of ledger 'family', with that key's confirmation, or when its cadence is null: with no
-- cadence `stale` is never true, which is the fault this file ends.
--
-- Idempotent: the column is added if missing, the rows and the view are written again, the function's entry is
-- changed only while it is the old one.
--
-- rollback: only while public.weather_warnings exists (a later file drops it), and with the service's older image, which
-- does not carry this file. The view and the column stay: with no superseding row the view answers as 0360's. Once the
-- main app has stopped its loader, the two families then read as stale although the ingestor's rows are fresh: the
-- status errs on the safe side. The test of this file runs the lines between begin and commit as they stand here.
--   begin;
--   set local lock_timeout = '5s';
--   select pg_advisory_xact_lock(hashtext('control.family_holdings'), hashtext('warnings'));
--   delete from control.family_status_sources where supersedes;
--   update control.family_holdings_datasets
--      set reads = array['public.weather_warnings']::regclass[],
--          families = $q$select f.s, null::text from (with recursive f(s) as (
--     select (select w.source_feed from public.weather_warnings w where w.deleted_at is null and w.valid_from is not null order by w.source_feed limit 1)
--     union all
--     select (select w.source_feed from public.weather_warnings w where w.source_feed > f.s and w.deleted_at is null and w.valid_from is not null order by w.source_feed limit 1)
--     from f where f.s is not null)
--   select s from f where s is not null) f$q$
--    where dataset = 'warnings';
--   select control.family_holdings_refresh(array['public.weather_warnings']);
--   do $$
--   declare
--     def text := pg_get_functiondef('public.ops_rollup_refresh(timestamptz, timestamptz)'::regprocedure);
--   begin
--     if strpos(def, '(''domains.weather_warnings'', ''weather_warnings'')') = 0 then
--       raise exception 'public.ops_rollup_refresh does not list domains.weather_warnings';
--     end if;
--     execute replace(def, '(''domains.weather_warnings'', ''weather_warnings'')', '(''weather_warnings'', ''weather_warnings'')');
--   end $$;
--   delete from schema_migrations where version = 417;
--   commit;

set local lock_timeout = '5s';

-- the holdings and the rollup first: nothing of theirs holds a reader of the status
select pg_advisory_xact_lock(hashtext('control.family_holdings'), hashtext('warnings'));

update control.family_holdings_datasets
   set reads = array['domains.weather_warnings']::regclass[],
       families = $q$select case f.s when 'dwd-warnungen-gemeinden' then 'dwd_warnings' when 'dwd-cap-en' then 'dwd_warnings_en' else f.s end, null::text from (with recursive f(s) as (
  select (select w.source_id from domains.weather_warnings w where w.valid_from is not null order by w.source_id limit 1)
  union all
  select (select w.source_id from domains.weather_warnings w where w.source_id > f.s and w.valid_from is not null order by w.source_id limit 1)
  from f where f.s is not null)
select s from f where s is not null) f$q$
 where dataset = 'warnings';

select control.family_holdings_refresh(array['domains.weather_warnings']);

do $$
declare
  old_entry constant text := '(''weather_warnings'', ''weather_warnings'')';
  new_entry constant text := '(''domains.weather_warnings'', ''weather_warnings'')';
  def text := pg_get_functiondef('public.ops_rollup_refresh(timestamptz, timestamptz)'::regprocedure);
begin
  if strpos(def, new_entry) = 0 then
    if (length(def) - length(replace(def, old_entry, ''))) / length(old_entry) <> 1 then
      raise exception '0417: public.ops_rollup_refresh does not list % exactly once', old_entry;
    end if;
    execute replace(def, old_entry, new_entry);
  end if;
end $$;

-- from here to COMMIT the status' readers wait
alter table control.family_status_sources add column if not exists supersedes boolean not null default false;

comment on column control.family_status_sources.supersedes is 'True where this ledger row''s loads are the family''s although the family''s name is a ledger key too: control.data_status then shows the fold and not the row of that name, while this ledger row exists (0417).';

insert into control.family_status_sources (family, ledger, key, changed_at, loader, supersedes) values
  ('dwd_warnings', 'feed', 'dwd-warnungen-gemeinden', null, 'viafrei-ingestor: the DWD warnings per municipality (domains.weather_warnings)', true),
  ('dwd_warnings_en', 'feed', 'dwd-cap-en', null, 'viafrei-ingestor: the DWD''s own English warning texts (domains.weather_warnings_en)', true)
on conflict (family, ledger, key) do update set loader = excluded.loader, supersedes = excluded.supersedes;

create or replace view control.data_status as
 SELECT l.ledger, l.key, l.budget_key, l.cadence_s, l.next_due_at, l.held_since, l.held_age_s,
    l.last_changed_at, l.paused, l.pause_reason, l.budget_hit, l.paused_since, l.resumes_at, l.stale
   FROM control.ledger_status l
  WHERE NOT EXISTS (SELECT FROM control.family_status_sources f
                      JOIN control.feed_state y ON y.ledger = f.ledger AND y.key = f.key
                     WHERE f.family = l.key AND f.supersedes)
UNION ALL
 SELECT 'family'::text, p.family, NULL::text, max(p.cadence_s), min(p.next_due_at),
    CASE WHEN bool_and(p.held_since IS NOT NULL) THEN min(p.held_since) END,
    CASE WHEN bool_and(p.held_since IS NOT NULL) THEN (EXTRACT(epoch FROM (now() - min(p.held_since))))::bigint END,
    max(p.last_changed_at), bool_and(p.paused), CASE WHEN bool_and(p.paused) THEN min(p.pause_reason) END,
    NULL::text, NULL::timestamp with time zone, NULL::timestamp with time zone, bool_or(p.stale)
   FROM ( SELECT f.family, x.cadence_s, x.next_due_at, x.held_since, x.last_changed_at, x.paused, x.pause_reason, x.stale, f.supersedes
           FROM control.family_status_sources f
           JOIN control.ledger_status x ON x.ledger = f.ledger AND x.key = f.key
        UNION ALL
         SELECT f.family, NULL::integer, NULL::timestamp with time zone, d.at, d.at, false, NULL::text, false, false
           FROM control.family_status_sources f
           CROSS JOIN LATERAL ( SELECT CASE f.ledger
                    WHEN 'constant'::text THEN f.changed_at
                    ELSE ( SELECT (max(r.on_day)::timestamp without time zone AT TIME ZONE 'UTC'::text)
                             FROM ( SELECT max(t.reviewed_on) AS on_day FROM public.driving_rule_topics t
                                    UNION ALL SELECT max(k.reviewed_on) FROM public.driving_rule_facts k
                                    UNION ALL SELECT max(e.reviewed_on) FROM public.lez_list_entries e) r)
                END AS at) d
          WHERE f.ledger = ANY (ARRAY['rules'::text, 'constant'::text]) AND d.at IS NOT NULL) p
  WHERE p.supersedes OR NOT EXISTS (SELECT FROM control.feed_state y WHERE y.key = p.family)
  GROUP BY p.family;

comment on table control.family_status_sources is 'Per source family, the ledger rows whose loads are its loads (feed, ingest), or how its data is dated without one (rules: the driving rules'' newest review; constant: changed_at), and the loader that keeps it current. control.data_status folds them into one row per family, ledger ''family'' (0360); a row that supersedes takes the place of the family''s own ledger row there (0417). Written only by migrations.';
comment on view control.data_status is 'Per ledger key (feed, ingest: control.feed_state with its pause and staleness), and per source family loaded under other keys (ledger ''family'', folded from control.family_status_sources, 0360): the data''s last change, its confirmation, cadence and pause. A family with a superseding row there shows that fold and not the ledger row of its own name, while the superseding ledger row exists (0417).';

do $$
declare
  r record;
begin
  for r in
    select f.family, f.key, y.last_success_at,
           (select count(*) from control.data_status d where d.key = f.family) as shown,
           (select count(*) from control.data_status d
             where d.key = f.family and d.ledger = 'family' and d.held_since is not distinct from y.last_success_at) as followed,
           (select max(d.cadence_s) from control.data_status d where d.key = f.family) as cadence_s
      from control.family_status_sources f
      join control.feed_state y on y.ledger = f.ledger and y.key = f.key
     where f.family in ('dwd_warnings', 'dwd_warnings_en') and f.supersedes
  loop
    if r.shown <> 1 or r.followed <> 1 then
      raise exception '0417: control.data_status shows % row(s) for %, % of them the confirmation of %', r.shown, r.family, r.followed, r.key;
    end if;
    if r.cadence_s is null then
      raise exception '0417: % has no cadence, so % would never read as stale', r.key, r.family;
    end if;
  end loop;
end $$;
