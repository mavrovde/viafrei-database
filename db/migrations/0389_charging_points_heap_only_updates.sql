-- public.charging_points leaves room on its pages for heap-only updates (fillfactor 60, as charging_sites since
-- its own measurement), and its statistics are read again.
--
-- Why. Every charging load rewrites every point of its feed: the AFIR load's upsert sets last_seen_at, source_run_id
-- and the provenance on each row it sees, whether or not anything else changed. Production, read only, 2026-12-20
-- about 13:20 UTC (pg_stat_user_tables, counters since 2026-11-14):
--   charging_points   10 983 667 updates,    425 058 heap-only (3.9 %), fillfactor 100 (the default)
--   charging_sites     4 322 602 updates,  4 283 541 heap-only (99.1 %), fillfactor 60
-- A full page sends the new version to another page, and then every one of the table's nine indexes takes an entry
-- for it. That is where the size went: 467 454 rows (count(*)) hold 282 MB of live tuples in a 478 MB heap, and the
-- nine indexes hold 461 MB; the two hottest, charging_points_open_site (194 MB) and charging_points_contract_count
-- (115 MB), are about 2.5 times the size their entries need (about 77 MB and 45 MB at a fresh build's fill). The
-- updated columns that are indexed (evse_id, site_id, provider_point_id, connector_types, max_power_kw, closed_at,
-- confidentiality, operator) almost never change value, so a page with room keeps the update heap-only, as it does on
-- charging_sites. 60 is charging_sites' setting, the one measured at 99 % on the same load's rows of a similar width
-- (634 bytes on average here).
--
-- The setting governs the pages written from now on: the table reaches it as the loads rewrite their rows, with no
-- rewrite here (a VACUUM FULL would hold ACCESS EXCLUSIVE on the API's hottest charging table for its whole run).
-- 0391 rebuilds the bloated indexes concurrently once the heap stops feeding them.
--
-- Statistics. pg_class.reltuples said 636 363 rows against the 467 454 counted, an estimate the vacuums of the bloated
-- heap carried forward; every plan of the API's charging reads costs from it. The analyse reads a sample (30 000 rows
-- at the default target) under SHARE UPDATE EXCLUSIVE, which blocks no reader or writer.
--
-- Rows read and written are the same; only where a new row version lands, and the row estimate, change.
--
-- rollback:
--   alter table public.charging_points reset (fillfactor);
--   delete from schema_migrations where version = 389;

set local lock_timeout = '5s';

alter table public.charging_points set (fillfactor = 60);

analyze public.charging_points;
