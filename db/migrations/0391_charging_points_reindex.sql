-- no-transaction: rebuilds charging_points' indexes with reindex index concurrently, which PostgreSQL refuses inside a
-- transaction block. Idempotent: the leftovers a concurrent rebuild that failed part-way leaves (an INVALID
-- <index>_ccnew, or <index>_ccold after the swap) are dropped first with drop index concurrently if exists, and a
-- rebuild run twice builds the same index twice.
--
-- The nine charging_points indexes the non-heap-only updates bloated (0389 says why), rebuilt once now that 0389
-- keeps the updates heap-only. Production, read only, 2026-12-20 about 13:20 UTC, 467 454 rows:
--   index                            now      a fresh build's size, estimated from the entries' widths
--   charging_points_open_site        194 MB   about 77 MB
--   charging_points_contract_count   115 MB   about 45 MB
--   charging_points_pkey              41 MB   about 21 MB
--   charging_points_provider_point    26 MB   about 12 MB
--   charging_points_site              24 MB   about 22 MB
--   charging_points_evse              17 MB   about 13 MB
--   charging_points_evse_norm         16 MB   about 13 MB
--   charging_points_open_feed         14 MB   about 10 MB
--   charging_points_operator          13 MB   about 12 MB
-- About 460 MB to about 225 MB. Every one of them is read: in 7 minutes of production traffic (13:18 to 13:26 UTC)
-- charging_points_site took 280 477 scans, open_site 140 252, pkey 28 432, evse 14 589, evse_norm 5 587,
-- provider_point 3 403, contract_count 186; open_feed and operator serve daily jobs (last scans 2026-12-14 and
-- 2026-12-20 11:04). open_site is the API's charging-near read: half its pages is half the buffers per probe.
-- charging_points_deleted (8 kB, no row deleted) is left alone.
--
-- A concurrent rebuild holds SHARE UPDATE EXCLUSIVE on the table, which blocks no reader and no writer (it waits for
-- the transactions older than each of its phases, and an autovacuum of the table waits for it), and swaps the new
-- index in under a momentary ACCESS EXCLUSIVE on the index alone. Each rebuild reads the heap twice; on production
-- about a minute per index. Rows read and written are the same; the plans keep their indexes, by the same names.
--
-- rollback:
--   nothing to undo: each index is the same definition, rebuilt.
--   delete from schema_migrations where version = 391;

set max_parallel_maintenance_workers = 0;
set maintenance_work_mem = '128MB';

drop index concurrently if exists public.charging_points_open_site_ccnew;
drop index concurrently if exists public.charging_points_open_site_ccold;
reindex index concurrently public.charging_points_open_site;

drop index concurrently if exists public.charging_points_contract_count_ccnew;
drop index concurrently if exists public.charging_points_contract_count_ccold;
reindex index concurrently public.charging_points_contract_count;

drop index concurrently if exists public.charging_points_pkey_ccnew;
drop index concurrently if exists public.charging_points_pkey_ccold;
reindex index concurrently public.charging_points_pkey;

drop index concurrently if exists public.charging_points_provider_point_ccnew;
drop index concurrently if exists public.charging_points_provider_point_ccold;
reindex index concurrently public.charging_points_provider_point;

drop index concurrently if exists public.charging_points_site_ccnew;
drop index concurrently if exists public.charging_points_site_ccold;
reindex index concurrently public.charging_points_site;

drop index concurrently if exists public.charging_points_evse_ccnew;
drop index concurrently if exists public.charging_points_evse_ccold;
reindex index concurrently public.charging_points_evse;

drop index concurrently if exists public.charging_points_evse_norm_ccnew;
drop index concurrently if exists public.charging_points_evse_norm_ccold;
reindex index concurrently public.charging_points_evse_norm;

drop index concurrently if exists public.charging_points_open_feed_ccnew;
drop index concurrently if exists public.charging_points_open_feed_ccold;
reindex index concurrently public.charging_points_open_feed;

drop index concurrently if exists public.charging_points_operator_ccnew;
drop index concurrently if exists public.charging_points_operator_ccold;
reindex index concurrently public.charging_points_operator;
