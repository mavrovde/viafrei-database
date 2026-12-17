-- ledger_status_pause_once: control.ledger_status reads the owner's pauses once per read, not once per ledger row
-- and per use (viafrei-api #339).
--
-- control.ledger_status (0360, the baseline's control.data_status) finds a ledger key's owner pause with two
-- correlated subqueries: the earliest paused_at of its source_schedule row in state 'paused', else the earliest
-- changed_at of its runtime_config switch 'source.<key>.paused' or 'mobilithek.<key>.paused' set to 'true'. The
-- pause sits inside a lateral subquery that the planner inlines, so the two subqueries are copied into every
-- column that uses the pause (owner_since, reason, and through reason paused, pause_reason, budget_hit,
-- paused_since, resumes_at, stale) and run per ledger row for each copy.
--
-- Here the pauses are read once, as two grouped sets joined by key: the earliest paused_at of each paused
-- source_schedule row, and the earliest changed_at of each runtime_config switch set to 'true', keyed by the
-- ledger key its name carries. The earliest of a set is the first row of the old ORDER BY ... LIMIT 1 (an
-- ascending order puts nulls last, and min() skips them; a key whose rows are all null reads null either way),
-- and a key with no row reads null as before, so the pause, its start and every column derived from them are
-- the same. A key is read from a switch's name exactly when the old subquery matched it: 'source.' and
-- 'mobilithek.' are distinct prefixes, '.paused' the one suffix, and what lies between is the ledger key.
-- A reader of one key (feed_checks) still reaches control.feed_state by that key: the joins are by key.
--
-- control.data_status (0360) reads control.ledger_status by name in both its branches and is not touched.
--
-- Measured on production, read only, 2026-12-17, in one repeatable-read snapshot (305 ledger rows, 336
-- status rows; every pause path is covered by the test, as production had no paused row that day):
--   the view's select, every column       21.1-25.0 ms  ->  this migration's text, same rows (except all both ways: 0)
--   control.data_status, the API's columns  5.83 ms median of 30  ->  3.61 ms
--   the API's versions read (once a second per pod, api_freshness_versions)
--                                         11.31 ms median of 30  ->  8.75 ms
--
-- rollback:
--   create or replace view control.ledger_status as the select of 0360_data_status_families.sql;
--   delete from schema_migrations where version = 381;

set local lock_timeout = '5s';

create or replace view control.ledger_status as

 SELECT fs.ledger,
    fs.key,
    fs.budget_key,
    COALESCE(c.cadence_s, fs.cadence_s) AS cadence_s,
    fs.next_due_at,
    fs.last_success_at AS held_since,
    (EXTRACT(epoch FROM (now() - fs.last_success_at)))::bigint AS held_age_s,
    fs.last_changed_at,
    (pr.reason IS NOT NULL) AS paused,
    pr.reason AS pause_reason,
        CASE
            WHEN (pr.reason = 'budget'::text) THEN fs.last_refusal
            ELSE NULL::text
        END AS budget_hit,
        CASE pr.reason
            WHEN 'owner'::text THEN pr.owner_since
            WHEN 'hold'::text THEN (bs.held_until - make_interval(secs => (b.hold_s)::double precision))
            WHEN 'budget'::text THEN fs.refused_since
            ELSE NULL::timestamp with time zone
        END AS paused_since,
        CASE pr.reason
            WHEN 'hold'::text THEN bs.held_until
            WHEN 'budget'::text THEN COALESCE(( SELECT (r.at + make_interval(secs => (((COALESCE(r.wait_ms, 0))::numeric / 1000.0))::double precision))
               FROM control.refusals r
              WHERE (r.subject = fs.key)
              ORDER BY r.at DESC
             LIMIT 1), ( SELECT (r.at + make_interval(secs => (((COALESCE(r.wait_ms, 0))::numeric / 1000.0))::double precision))
               FROM control.refusals r
              WHERE (r.budget_key = fs.budget_key)
              ORDER BY r.at DESC
             LIMIT 1))
            ELSE NULL::timestamp with time zone
        END AS resumes_at,
    ((pr.reason IS NULL) AND (fs.last_success_at IS NOT NULL) AND (COALESCE(c.cadence_s, fs.cadence_s) IS NOT NULL) AND ((now() - fs.last_success_at) > make_interval(secs => ((3 * COALESCE(c.cadence_s, fs.cadence_s)))::double precision))) AS stale
   FROM ((((((control.feed_state fs
     LEFT JOIN public.feed_catalog c ON (((fs.ledger = 'feed'::text) AND (c.feed_key = fs.key))))
     LEFT JOIN control.budget_state bs ON ((bs.budget_key = fs.budget_key)))
     LEFT JOIN control.budgets b ON ((b.budget_key = fs.budget_key)))
     LEFT JOIN ( SELECT ss.source_key, min(ss.paused_at) AS paused_at
           FROM public.source_schedule ss
          WHERE (ss.state = 'paused'::text)
          GROUP BY ss.source_key) sp ON ((sp.source_key = fs.key)))
     LEFT JOIN ( SELECT rk.key, min(rk.changed_at) AS changed_at
           FROM ( SELECT
                        CASE
                            WHEN (rc.key ~~ 'source.%.paused'::text) THEN substr(rc.key, 8, (length(rc.key) - 14))
                            WHEN (rc.key ~~ 'mobilithek.%.paused'::text) THEN substr(rc.key, 12, (length(rc.key) - 18))
                            ELSE NULL::text
                        END AS key,
                    rc.changed_at
                   FROM public.runtime_config rc
                  WHERE (rc.value = 'true'::text)) rk
          WHERE (rk.key IS NOT NULL)
          GROUP BY rk.key) rp ON ((rp.key = fs.key)))
     CROSS JOIN LATERAL ( SELECT o.since AS owner_since,
                CASE
                    WHEN (o.since IS NOT NULL) THEN 'owner'::text
                    WHEN (bs.held_until > now()) THEN 'hold'::text
                    WHEN (fs.refused_since IS NOT NULL) THEN 'budget'::text
                    ELSE NULL::text
                END AS reason
           FROM ( SELECT COALESCE(sp.paused_at, rp.changed_at) AS since) o) pr);

comment on view control.ledger_status is 'control.data_status as the baseline defined it: one row per ledger key of control.feed_state, with its pause and staleness; the owner''s pauses are read once per read, by key (0381). Read by control.data_status (0360); readers read data_status.';
