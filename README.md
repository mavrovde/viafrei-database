# viafrei-database

[![CI](https://github.com/mavrovde/viafrei-database/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/mavrovde/viafrei-database/actions/workflows/ci.yml)
[![Security](https://github.com/mavrovde/viafrei-database/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/mavrovde/viafrei-database/actions/workflows/security.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/mavrovde/viafrei-database/badge)](https://scorecard.dev/viewer/?uri=github.com/mavrovde/viafrei-database)
![coverage](https://img.shields.io/badge/coverage-lines%20100%25-brightgreen)
[![licence](https://img.shields.io/badge/licence-Apache--2.0-blue)](LICENSE)
![release](https://img.shields.io/github/v/release/mavrovde/viafrei-database?sort=semver)

*The German Real-Time Mobility Context Platform for AI*

**The schema of [ViaFrei](https://viafrei.de), and the one small service that
owns it.** ViaFrei is real-time mobility context for AI assistants in Germany:
motorway traffic and closures, public transport, fuel, charging, parking,
weather warnings and places, from open data. Every real-time tick is kept as
history in PostgreSQL 16 with PostGIS 3.4. This repository holds that
database's migrations, and a container that applies them, keeps the tick
tables' partitions ahead of time and tells everyone else when the schema is
ready.

The schema ships only as this repository's signed image and its TypeScript
migrator (`viafrei-db`): a schema change is a release here first, and every
other service pins that release. Of the public services, viafrei-api reads
this database; the site at viafrei.de and the MCP server read only
viafrei-api, never the database.

```
docker run --rm -e DATABASE_URL=postgresql://… ghcr.io/mavrovde/viafrei-database migrate
```

## What the schema holds

Every real-time tick is kept as history, never overwritten: the tick tables
are append-only and partitioned by day, and every time is stored as
`timestamptz` in UTC. Reference data is what those ticks are about, kept
current by the loaders and stamped with when it was first and last seen.

| Domain | Kind |
|---|---|
| Motorway events and traffic | append-only real-time ticks (day-partitioned): events, traffic counts and level of service, over a reference of motorways and junctions; the events inside a box are read by a GiST index on their position (0319) |
| Roadworks and closures | current records with their version history, plus append-only road-event ticks (day-partitioned); the open events of a feed are read by index (0317); the provider's message is stored with lz4 compression (0320) |
| Public transport (GTFS, real time) | reference: stops, routes, trips and stop times from GTFS; append-only real-time ticks (day-partitioned): delays and estimated calls; the newest feed time of the VBN and VRN delay feeds is read by a backward walk of a `feed_ts` index (0243, 0318); the live VBN Connect stops near a stop are read by a GiST index of their own (0327) |
| Fuel prices | append-only real-time ticks (day-partitioned), over a reference of stations and products |
| Charging | append-only real-time ticks (day-partitioned): point status, over a reference of sites and points |
| Parking | append-only real-time ticks (day-partitioned): occupancy, over a reference of facilities |
| Weather warnings | current records with their version history |
| Station lifts and escalators | current records of the DB facilities, plus append-only state-change ticks (day-partitioned); the facilities within a distance of a point are read by a GiST index on their position (0317) |
| Places, the gazetteer and addresses | reference data |
| The attribution and licence register | reference data: every source with its licence, attribution and limits |
| The facts of the ingestor's sources (`source_facts`) | one row per source, as its config states them: name, publisher, page, licence, display and notes (0422); see [The facts of a source](#the-facts-of-a-source) |
| The API's read contract (`contract`) | views in the shape viafrei-api reads, contract version 0.3 (`contract_info` states it), read by `api_reader` alone. Every view reads the tables above (0312; `departure` is the live board, each scheduled call with the newest DELFI SIRI ET or Trip Updates figure, as the platform's departure tools read it) and appends a licence envelope to each row (`source_ref`, `source_refs`, `display_class`, `audience`, confidentiality, terms gate, hold) from `public.contract_source_rules`, which the API enforces per key. The source register (0309), the curated driving rules and low-emission zones (0310) (0372: each zone entry carries our own description of the zone, the closed-licence sentence and the to-verify note, in German and English, as the site renders them) and the message coverage (0311) are tables of their own, so `source_note`, `rule_topic`, `rule_statement` and `message_coverage` publish rows too; 0313 adds the indexes the API's reads need to stay index scans, and 0316 makes the stop place lookup of `station_facility` an index range and spares a read of `road` that asks for no shape the shape's cost |
| Train boards (`domains.train_board_departures`) | append-only real-time ticks (day-partitioned, kept 14 days): the DB Timetables departure boards fetched for a person, one row per departure per fetch, appended by the live ingestor alone; `contract.train_board` publishes each station's newest fetch (0314, 0315) |
| The API's access store (`access`) | plans, keys (stored as MACs, never secrets), terms acceptances, hourly usage, an append-only audit and the owner console's passkeys, written by `api_access` alone |
| On-demand refreshes (`live`) | `live.refresh_requests` and `live.refresh_askers` (0315): a refresh viafrei-api records (`api_access` inserts and reads both) and the live ingestor claims and settles (`viafrei_live_ingestor` updates the claim and settle columns only); one open request per source and subject. Public ids only, never a person's position: only the sources `fuel-prices-de` (an AGS or a numeric BASt LCL anchor) and `train-board-de` (an EVA number) are accepted, each with a check pinning its subject's form, and `requested_by` is `site`, `mcp` or `dev` (debugging). `live_refresh_requested` is notified on insert, `live_refresh_settled` on settle. Kept 30 days after `created_at`, in any state: `live.prune_refresh_requests(before)` deletes older rows with their askers and refuses a date less than 30 days ago. No provider data passes through these two tables |
| The API's kept answers (`live.kept_answers`) | an answer one process of viafrei-api has read, kept for its other processes (0437), so that a background read runs once and not once in every process. Unlogged: empty after a crash, and a process that finds no row reads for itself. Written and cleaned by `viafrei_kept` alone, read by `api_reader`; an answer holds 4 MiB at most, a new key is refused at 2,000 rows or 512 MiB, and an answer that would grow past the 512 MiB is not stored. A clean restart or a restore keeps the rows, so a reader checks the age of `read_at` |
| The service roles | one login role per service, each granted only what it reads or writes: the platform's own; viafrei-api's `api_reader` (0307, the contract; 0336, SELECT on each platform relation the contract views read, named one by one, while the API moves off the views; 0337 states control.data_status again, beside the indexes the moved reads need; 0370, for the site's page catalogue, `place_slugs` and, through row-level security, only the charging rows of `energy_page_keys` and `energy_page_key_heads`: no fuel row of these two tables, while the writer (the tables' owner) keeps its access; the role `viafrei_digest` of the retired page renderer, which read both, was dropped with its policies, grants, settings and password step in 0413; `energy_page_slugs`, read whole since 0350, still carries the fuel pages' slugs to it, and awaits a data-steward ruling; 0456, the former page addresses `energy_page_slug_history`, the charging rows alone by row-level security, for the same reason, and since 0457 those of motorway exits, stops and fuel stations too, the last to look up one former address (data-steward ruling 2026-12-28); 0371, for the site's maps and the cities card, the map streets `osm_streets`, `osm_street_tiles` and `osm_street_tiles_lo` and the towns' websites `place_websites`, whole; 0424, the city traffic tables, the counts `traffic_count_ticks` and the coach timetable `domains.transit_*_odbl`, whole) and `api_access` (0308, the access store and the refresh requests) and `viafrei_kept` (0437, the kept answers alone); and the live ingestor's `viafrei_live_ingestor` (0315: the claim and settle of a refresh request, the train boards, the fuel price path's tables and the request budget functions it calls; 0458: when a filling station was first reported missing, `fuel_station_watch.missing_since`, and the withdrawal of a station, `deleted_at`, `deleted_reason` and `deleted_run_id` of `fuel_stations`) |

Prices are `numeric`, never floating point; places are mostly
`geography(Point, 4326)` with a GiST index, and some `geometry`, including
EPSG:25832.

## Why it exists

A schema shared by several services needs one owner. Without one, each
service migrates on its own start, races the others, and finds out at runtime
that a column it reads is not there yet. Here the database has its own
release, its own image and its own readiness signal:

- **One migrator.** A PostgreSQL advisory lock means only one migration run
  happens at a time, even when replicas start together.
- **One ledger.** `schema_migrations` records each applied file's version,
  name and SHA-256. An applied migration that was later edited stops the run
  instead of drifting silently.
- **One readiness answer.** `GET /ready` returns `200 READY <head>` only when
  the database holds every migration this image carries with equal checksums,
  today's and tomorrow's partitions exist and the service roles have their
  passwords. Other workloads wait on it (an init container, a compose
  `depends_on`) and never start against a half-migrated schema.

## Quick start

You need Docker and an empty PostGIS database.

```bash
docker network create vf
docker run -d --name pg --network vf -e POSTGRES_PASSWORD=dev postgis/postgis:16-3.4
docker run --rm --network vf -e DATABASE_URL=postgresql://postgres:dev@pg:5432/postgres \
  ghcr.io/mavrovde/viafrei-database migrate          # apply every migration
docker run --rm --network vf -e DATABASE_URL=postgresql://postgres:dev@pg:5432/postgres \
  ghcr.io/mavrovde/viafrei-database head             # READY <head>
```

To run it as a service instead (migrate, ensure partitions, then serve), see
[docs/deployment.md](docs/deployment.md).

## Commands

| Command | What it does |
|---|---|
| `serve` (default) | Runs migrate, then partitions ensure (30 days ahead), then the role passwords. Then it serves `/healthz` and `/ready` on 8080, and the interface on 8090 when `DB_HOST` is set. A failed step is retried with backoff while the process stays up and not ready |
| `migrate [--dry-run]` | Applies the pending migrations in order, each in its own transaction (except files marked `-- no-transaction:`), and reads the ledger back after each: a file psql reports as run but whose version is not in `schema_migrations` (it quit psql with `\q`, or switched `ON_ERROR_STOP` off before an error) fails the run with exit 1, naming the file. After every successful run (not a dry run) it applies the role settings of `db/roles/settings.sql` to this database, so a database copied from a template (`CREATE DATABASE … TEMPLATE`, which copies no role setting) gets them even when nothing is pending |
| `partitions ensure [--days N] [--days-back B \| --from YYYY-MM-DD]` | Creates the daily partitions of every tick table from 3 days back (or B days back, or from the given date; at most 400) through today + N, so a test or a restore that needs a dated past row gets its partition without writing `partition of` |
| `partitions retain [--apply]` | The database's half of the tick retention, driven by `partition_retention`, in every schema it names (the cold store dumps schema `public` alone, so an archived table's day in another schema is dropped only when it is empty, and named when it is not): a no-archive day past `keep_days` on the Berlin calendar is detached concurrently (a pending detach of the parent finalized first) and dropped, an empty one inside the partition maker's three days back left alone, a detached leftover dropped too; an archived day past `keep_days` UTC days is dropped (its rows counted against the row count of its recorded dump under a SHARE lock, then detach, drop, `dropped_at` in one transaction) only once the cold store has recorded its dump as a `partition_archives` row with `dropped_at` NULL; a count that differs holds the day by name. A day the ledger says was dropped, with no restore since, is held too (exit 4). From 0.3.5 on this is the ONLY dropper of a tick partition: the cold store (the platform's partition-archive pass) dumps, checks the file and writes the `partition_archives` row, and detaches and drops nothing; a day whose drop a crash interrupted is finished here, the count standing in for the file's re-hash. The line of each day dropped says how long the drop waited for the locks on the table and its day; `VF_DB_RETAIN_LOCK_TIMEOUT_MS` (default 3000) is the limit of each wait. Without `--apply` it prints the plan and changes nothing. The dump, its verification and the restore read and write files and stay with the cold store; all they write here is a `partition_archives` row |
| `reclaim [--dry-run]` | `VACUUM (FULL, ANALYZE)` of `stop_times` and `trips`, the space the GTFS prune freed returned to the disk. Refused (exit 2, nothing rewritten; a usage error also exits 2, as for every verb, so a caller that reads 2 as a skip passes only the fixed arguments it was tested with) while the prune is not done, a GTFS load runs, another session holds the GTFS write lock, or it is 22:00–23:30 UTC; the session takes the write lock, `lock_timeout` 5s, no statement timeout. The free disk the rewrite needs is a fact of the host and is judged by the caller first |
| `reindex [--apply]` | Rebuilds the bloated B-tree indexes of the tables in `VF_DB_REINDEX_TABLES`, one at a time, the largest gain first, with `REINDEX INDEX CONCURRENTLY`: no reader and no writer of the table waits. An index is rebuilt when `VF_DB_REINDEX_BLOAT_PCT` per cent of it or more is bloat (its size against that of a fresh one, estimated from its rows, column widths and fill factor), and only when the disk has room. A unique index is rebuilt only for a table in `VF_DB_REINDEX_UNIQUE_TABLES`, because an `INSERT … ON CONFLICT` beside its rebuild can fail with a false duplicate key. It never runs beside a dump, a migration, a timetable load or a map import, looks again every ten seconds during a rebuild and gives way, as it does at its time limit and on SIGTERM; the half-built copy is removed. A copy that a killed run left (`<index>_ccnew`, `<index>_ccold`) is known by a mark in its index's comment, and the next run removes it first; anybody else's is named and never touched, and its table is left alone. Each rebuild prints the size before and after. Without `--apply` it prints the plan and changes nothing. Exit 0 done or nothing to do, 1 a rebuild or its clean-up failed or the disk is too full, 2 a setting is missing or names the wrong disk, 4 somebody else's leftover was found, 75 it gave way or ran out of time (the next run goes on). Settings: [docs/deployment.md](docs/deployment.md) |
| `addresses [--recover] [--apply]` | Gives every fuel station and charging site its page address (`energy_page_slugs`): operator or brand, town and street, with a short key only where two pages read the same. A page whose name changes takes the new address and the earlier one goes to `energy_page_slug_history`; so does the address of a site that is closed, has vanished or whose source has ended (`answers_until` in `charging_feed_register`), with the day it ended: no address is dropped. Nobody else gets an address while its owner, present or earlier, has a page or has been gone for less than `VF_DB_ADDRESSES_WAIT_DAYS`; after that its earlier addresses are given to an open site with the same EVSE id close by, else to its source's other record of the same station (same coordinate and town, the same operator or no charge point left at the old one), before any page may take them. A record of the same station first written no more than `VF_DB_ADDRESSES_ANEW_H` before the closing is the site cut anew: it gets the addresses at once. It also writes the ordered page lists (`energy_page_keys`). A source that was not read whole since a row went missing, or that lost more than `VF_DB_ADDRESSES_SHARE_PCT` of its addresses within the wait, loses none; a few (`VF_DB_ADDRESSES_FREE_ROWS`, fewer of a small source) may always go. One transaction a kind; it never writes beside a migration or a second run, nor does a dry run, which writes and rolls back. A migration that meets it exits 75: run it again. `--recover` is for the day this job takes over: closed sites whose address was dropped before get the one they would have, but only with a name (operator, else the site's) that an open site we show has, or more than `VF_DB_ADDRESSES_RECOVER_NAME_SITES` sites, because it may be a person's; the run prints how many it left out. An address no table names is answered with 404, not 410. The day it takes over: [docs/deployment.md](docs/deployment.md#taking-over-the-page-addresses). Without `--apply` it prints the counts and changes nothing. Exit 0 done, 1 failed, 4 a source or a list was held back, 75 it gave way (the next run goes on). Settings: [docs/deployment.md](docs/deployment.md) |
| `report` | Names the tables whose vacuum lags (dead rows at `VF_DB_REPORT_DEAD_FACTOR` times or more what the table's own autovacuum setting lets stand, or an oldest transaction id that should have been frozen long ago) and the large indexes that nobody has scanned for a while. It reads the statistics and changes nothing. Exit 0 no table lags (unused indexes are named all the same), 1 it could not read, 4 a table lags. Settings: [docs/deployment.md](docs/deployment.md) |
| `roles settings` | Applies the role settings (`ALTER ROLE … IN DATABASE`: timeouts, memory, `jit`, read-only) and the one database-wide setting production holds (PostGIS's `search_path`) to this database alone, then the connection limits of viafrei-api's roles, of `viafrei_translate` and of `viafrei_ingestor` (`VF_DB_ROLE_CONNLIMIT_API_READER`, default 16, `VF_DB_ROLE_CONNLIMIT_API_ACCESS`, default 8, `VF_DB_ROLE_CONNLIMIT_KEPT`, default 4, `VF_DB_ROLE_CONNLIMIT_TRANSLATE`, default 4, and `VF_DB_ROLE_CONNLIMIT_INGESTOR`, default 60; `migrate` applies them after every good run, unset resetting a hand-set limit to its default; all or nothing: a value that is no whole number from 1, or limits that add up to more than the server's `max_connections` less its reserved connections, fail the run and change none) |
| `roles passwords` | Applies the role passwords from `VF_DB_ROLE_DIR` outside `serve`, the same step `serve` runs at boot; without `VF_DB_ROLE_DIR` it is a usage error (exit 2) |
| `check` | A verdict: schema at head, and today and tomorrow covered on every tick table (the tick tables have no default partition on purpose: a tick outside the window is refused, so a default partition is reported as a warning) |
| `head` | Prints `READY <head>` (exit 0) or `NOT READY: <why>` (exit 1) |
| `status` | All the diagnostics below, as JSON |
| `analyze <table>` | `ANALYZE` on one table, found by name in the catalogue |
| `lint [--root DIR]` | The migration lint: naming, contiguous numbering, a carried file equal to its `ledger.tsv` row, a rollback note that names its own ledger row, `concurrently` only where marked, no edit to a file already on `origin/main`, and (rule 6, from 0294) a `set local lock_timeout` before the first statement that takes a strong lock on a table the file did not create — a non-concurrent `create index`, `alter table`, `create`/`drop trigger`, `lock table`, `truncate`, a non-concurrent `drop index` or `reindex`, `create or replace view`, or an `execute format('alter …')` in a `do` block (function bodies are not read; the rule's header in `src/lint/check-migrations.ts` names what it cannot see) — so a migration gives up on a writer's lock instead of queueing behind it; `migrate` retries a lock timeout (SQLSTATE 55P03) `DB_MIGRATE_LOCK_ATTEMPTS` times and stops with 75 after the last |
| `test-fixtures install` | Test databases only: installs the fixture functions of `db/test-fixtures/vf_test.sql` (see [Test fixtures](#test-fixtures)). Refused with exit 2, before any connection, unless `VF_TEST_FIXTURES=1` is set and the database `DATABASE_URL` names starts with `test_`; the file refuses again on the server's own database name. Never run by `migrate` or `serve` |
| `test-fixtures seed FILE` | Test databases only, same gate as `install`: runs FILE's `insert into contract.<relation> (<contract columns>) values ...` statements through `db/test-fixtures/contract_seed.sql`, whose INSTEAD OF INSERT triggers write the platform tables each view reads and raise unless the view reads the row back as given (`source_ref` unchanged). One transaction; a database is seeded once, a second seed is refused. Never run by `migrate` or `serve` |
| `export-migrations` | Writes the baseline and the migrations this image carries to stdout as a tar, so another project's tests can build a throwaway database from the exact same files |
| `version` | Prints `viafrei-database <version> schema-head <N>` |
| `ledger-compare <file\|->` | Read-only, needs no database: compares an exported ledger (`version`, `name`, `checksum`, tab- or `\|`-separated, e.g. `psql -At -c "select version, name, checksum from schema_migrations order by version"`) with the baseline's `ledger.tsv` and names every version that differs. Exit 0 when all are equal |

### Maintenance functions

The maintenance the applications ran after their bulk loads is part of the schema
(migration 0322). Each is `SECURITY DEFINER`, executable by the owner and
`viafrei_ingestor`, not by PUBLIC or a reader:

| Call | What it does |
|---|---|
| `select gtfs_derived_refresh('gtfs_untimed_trips' \| 'gtfs_route_kreise' \| 'transit_stop_modes')` | `REFRESH MATERIALIZED VIEW CONCURRENTLY` of one view under its build session (serial, `hash_mem_multiplier` 1, `jit` off, `temp_file_limit` 6GB, `work_mem` 82/27/16 MB), restored when it returns; returns the statement and its settings. One call per view, each its own transaction, in this order, after a committed GTFS load; the caller sets `statement_timeout` (600s) |
| `select osm_street_tiles_refresh('osm_street_tiles' \| 'osm_street_tiles_lo')` | The same for the street maps' cells, in this order after a streets load; the caller sets `statement_timeout` (300s) |
| `select analyze_after_load('trips', 'stop_times', …)` | `ANALYZE` of the named tables in one statement, only from `gtfs_service_dates`, `routes`, `stops`, `trips`, `stop_times`, `osm_addresses`, `osm_pois`, `osm_streets`, `osm_speed_cameras`; any other name refuses the whole call. Usable inside the caller's transaction |
| `select refresh_charging_twin_pairs(feed)` | Migration 0326. Rebuilds the `charging_site_twin_pairs` rows of one feed's sites: for a register feed (`charging_twin_register_feeds()`, today `bnetza_lsr`) its register side, for any other feed its twin side. A pair is a register site and a site of another feed, both open, within 150 m, sharing an operator token or a non-empty street key: a superset of what the register-twin rule accepts, which the reads still test on the live rows. Pairs that still hold are left in place. One refresh at a time (a transaction-scoped advisory lock). Every charging load calls it for its feed inside its own transaction, after its last write; returns the pairs inserted |

`energy_page_keys` is vacuumed and analysed by autovacuum after every refresh of a
kind (fixed thresholds of 5 000 changed or inserted rows, no scale factor, no cost
delay), so its writer runs no `VACUUM` of its own.

### The facts of a source

What a source is called, who publishes it, where its page is, what its licence allows and
whether it is shown is stated in the ingestor's config and nowhere else. The ingestor hands
it over at every registration, so a change of a source needs no migration and no release
of this repository (0422):

| Call | What it does |
|---|---|
| `select ingestor.register_source(facts)` | Writes the source's `feed_catalog` row and its `public.source_facts` row from one jsonb. Only for the transaction's own source (`viafrei.source_id`), never for another publisher's feed (42501). Keys it knows are checked, and a missing or wrong one is refused (22023); a key it does not know is stored as it comes. A licence that puts share-alike on the results (`share_alike` without `share_alike_database`) may not list `commercial` |
| `select ingestor.register_feed(…)` | The older call with ten arguments. It works as before and deletes the source's facts row, so a source registered by it is described by `source_register` again |

A reader takes a source's facts first and `source_register` for a source without a row.
The column `ruling` says where the licence decision is written; it is internal, and
`api_reader` has no right to it. `ingestor.runs.config_commit` names the commit of the
config a run used.

The readers of `street_bays`, `hh_cameras`, `hh_roadworks` (0422) and thirteen more
tables (0423: stops, stations, lorry networks, counting sites, city traffic) show every
open row, so the trigger `<table>_shown` takes a row only if the feed's facts let
everybody see and use it, without share-alike (42501 otherwise). The feeds the check it
replaced named pass unless their facts hold them back: `shown` is false, the `audience`
is not `public`, the `class` is `withhold` or `gated`, or there is a `terms_gate`. Facts
that hold a source back close its open rows in the same call; nothing else does.
`city_traffic_segments` and `city_traffic_pulls` have no `closed_at`: a source held back
writes no more there, and its last pull is too old to be answered after 30 minutes.

Fourteen more tables (0433) ask the facts through the trigger `<table>_licence`. Three are
open to everybody under the same rule: `road_weather_stations`, `station_equipment_state`,
`street_bay_state`. `hydrogen_stations` takes any source with facts, for its readers go by
the source's rule (0428). Ten are read under one licence, for example
`parking_facilities_odbl` or `delfi_service_alerts`: a new source is taken there only if its
licence is of the family of a source the table already had (the label without its version,
and both share-alike values) and its facts allow no less than that source's ruling and
register row. Where a row names its licence in a column (`attribution_id`, `source_id`), it
is the `licence.id` of the facts.
The ingestor writes the state of a lift or a bay only for a place of its own provider, and
registers no place that has another provider's state; where the platform does, that state goes.

`source_register.answers` and `source_register.may_translate` (0432) say how a source
without such facts is answered. Migrations write no value there; `answers` is null and
`may_translate` false until the configuration states them.

### New kinds, charging feeds and target tables

| What is new | What it takes |
|---|---|
| A kind of place in `road_context_features` | `kinds` in the source's facts: the kind and its name in each language, `[{"kind": "bike_pump", "names": {"de": "…", "en": "…"}}]`. The table takes any kind of the right form (0425); the ten kinds it knew keep their lists of variants. A reader shows a kind it does not know by the name in its own language, and leaves it out without one |
| A charging feed | `charging` in the source's facts: `{"role": "site"}`, or `{"role": "status", "points_from": "<site feed>"}`. `register_source` writes the source's own row of `charging_feed_register` (0428). Without a `site_rank` a new feed gets 89, just before the national register; a reader orders copies of a point by `(site_rank, feed_key)`. |
| A table of schema `public` the ingestor may write | A migration: the grant, the guard and a row of `ingestor.target_tables` (0427), which says what names a row, which columns a source may not map and how the history is written |

A source is stored whatever its facts say. While they allow less than the rulings in
`source_rules`, the source has a rule of its own there (priority below 0, 0428): the
stricter of both, so that a reader that goes by the rules alone shows no more than the
facts allow. It follows every change of the facts, the rulings and `source_register`.

The ingestor writes road events (0427) of a feed handed over by `ingestor.take_feed`. It
may not delete: `select ingestor.clear_event_locations(ids)` removes the stretches of its
own events before they are written again. `road_events` is unique by `(source_id,
publication_id)` over all feeds, so its upsert needs `where road_events.feed_key =
excluded.feed_key`; without it another feed's event stops the statement (42501).

### Partition index names

`partitions ensure` creates a day as `CREATE TABLE <table>_YYYYMMDD PARTITION OF <table>`,
and PostgreSQL names each index it clones onto that day from the parent index alone
(`test/index-names.ts`, held against every partition by `test/partitioned.db.test.ts`):
`<partition>_pkey` for the primary key, `<partition>_<columns>_key` for a unique
constraint, `<partition>_<columns>_idx` for any other index. `<columns>` is the key's
column names joined by `_` (an expression by its function's name, `left`), and the whole
is cut to 63 bytes by shortening the longer part. On a clash the label takes the first
free number in the schema (`_idx1`).

The names are a function of the day everywhere but four parent indexes of schema
`domains` — `parking_occupancy_sid_owner_key`, `road_weather_forecast_owner_key`,
`road_weather_forecast_station` and `transit_estimated_calls_bysa_owner_key` (0405) — where the cut reaches the day, so every day's clone
shares one base and is numbered in the order the days were made
(`parking_occupancy_sid_2026121_source_id_feed_external_id_o_key1`).
Name a partition's index by its parent (`pg_inherits`), never by the clone's name.

## The baseline

The schema's first versions are one file: `db/baseline/0293_baseline.sql`,
with `db/baseline/ledger.tsv` listing every version it stands for, by number,
name and SHA-256. On an empty database `migrate` applies the baseline and
writes all of its ledger rows in one transaction. A database that already
holds those rows with equal checksums skips it.

The baseline's newest version also ships as a file,
`db/migrations/0293_neutral_texts.sql`, byte for byte the one `ledger.tsv`
records. A database that holds 1..292 gets that file applied and reaches the
same ledger as an empty one. Any other database that holds only some of the
baseline's versions is refused rather than guessed at. New migrations in
`db/migrations` continue from `0294`, and the baseline itself is never edited.

## The diagnostics page

With `DB_HOST` set, port 8090 serves one small server-rendered page with no
JavaScript. It shows:

- readiness and the image and database heads, plus pending and mismatched files;
- PostgreSQL and PostGIS versions, total size and the largest relations
  (a partitioned table counts its partitions);
- the partition window of every tick table, and whether its default partition
  holds rows;
- connections by role and state, queries running over 30 seconds (literals
  hidden), and waiting locks with their blockers;
- autovacuum activity, dead tuples, the oldest transaction ids, and the newest
  rows of the migration ledger.

`/api/status.json` serves the same as JSON. Every diagnostic runs in a
read-only transaction with a statement timeout.

## The safe actions

Signed in, the owner can run **migrate**, **partitions ensure**, **analyze**
and **check** from the page. Nothing drops, truncates or deletes. All four are
idempotent and run one at a time.

## Security model

- **Two allow-list layers.** Put the interface behind a reverse proxy that
  allows only your addresses. The service checks a second allow-list itself
  (`DB_ALLOW_CIDR`). It trusts `X-Forwarded-For` only from `DB_TRUSTED_PROXY_CIDR`,
  read from the right. A refusal is `403` with an empty body: nothing about
  what is behind it.
- **The readiness port is separate** and never routed; only your workloads
  reach it.
- **Actions need a sign-in.** The token is never stored: only its SHA-256 is
  (`DB_OWNER_TOKEN_SHA256`). A sign-in gets a `__Host-` session cookie
  (Secure, HttpOnly, SameSite=Strict). Every POST checks Origin and a CSRF
  token. Every action needs a confirmation that is bound to the action and its
  subject, valid two minutes and usable once. Sign-in failures are rate-limited.
- **Sign-out revokes.** The service remembers the sessions it issued; signing
  out forgets the session, so a copied cookie stops working, and a restart
  signs everyone out.
- **One replica for the interface.** Sessions, single-use confirmations and
  the sign-in rate limit live in the process. Run the interface on one
  replica (see [docs/deployment.md](docs/deployment.md#replicas)).
- **Strict headers.** The CSP is `default-src 'none'`; there is no script and
  no framing. Every response also carries a Permissions-Policy and the
  cross-origin isolation headers (COOP, COEP, CORP). The service itself speaks
  plain HTTP, so it sends no HSTS: set `Strict-Transport-Security` on the
  TLS-terminating proxy in front of the interface.
- **Passwords never reach argv.** The database password goes to `psql` via
  `PGPASSWORD`, never as an argument. Service-role passwords come from mounted
  secret files as the first line of stdin, with statement logging off for that
  session.
- **A small, hardened image.** It runs as a non-root uid, works on a read-only
  root file system with all capabilities dropped, and its base is pinned by
  digest.

Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

## Images and versions

Images are published to `ghcr.io/mavrovde/viafrei-database` for releases
only, never for a branch or a commit on `main`. The version is the semantic
version of this database service (`package.json`): a minor adds migrations or
a capability, a patch fixes one, and a migration that changes what an existing
reader sees is said in the release notes.

| Tag | Points at |
|---|---|
| `X.Y.Z` | that release; never moved or re-pushed |
| `X.Y` | the newest patch of that minor |
| `latest` | the newest release |

`X.Y` and `latest` follow the highest `vX.Y.Z` **tag**, counted when a
release runs. A tag whose release failed still counts: a later, lower patch
does not move `latest` past it. A version tag is never reused, moved or
deleted: a release that stopped for an outside reason is started again on
the same tag, and a fault in the tagged commit is fixed forward with a new
patch or minor ([CONTRIBUTING](CONTRIBUTING.md#releases) says which applies when).

0.29.0 is such a tag: its release stopped in the mutation check, so there is no
0.29.0 image. 0.30.0 contains everything of 0.29.0; from 0.28.0, go to 0.30.0.

Versions come from the commit messages on `main`
([Conventional Commits](CONTRIBUTING.md#pull-requests)). release-please keeps
a release pull request open that bumps `package.json` and writes the
`CHANGELOG.md` section; merging it releases:

```text
merge of the release pull request into main
  -> CI and Security succeed on that commit
  -> a draft GitHub release, then the annotated tag vX.Y.Z on that commit
     (CI and Security checked again first; an existing tag is refused)
  -> the release workflow, started on that tag:
     gate, the change's mutants (npm run mutate, in parallel shards), build,
     push by digest, sign,
     attest, verify, tag the image
  -> the draft release is published with the image digest and how to verify it
```

The next release pull request is built only once the released version has its
tag: the tag job starts release-please again for that, after it has started
the release. Until the tag exists, release-please would count from
bootstrap-sha (the 0.1.0 commit) and list released changes again.

The release workflow always runs on a tag, so whatever started it (the
release pull request, a maintainer pushing an annotated `vX.Y.Z` tag by hand,
or a retry with `gh workflow run release.yml --ref vX.Y.Z`) it passes the same
gate and signs with the same identity.

A release is published only from an annotated `vX.Y.Z` tag (no pre-release
suffix: an `rc` tag publishes nothing) whose version equals `package.json`,
whose commit is on `main` and whose CI and Security workflows concluded
successfully on that commit (the newest run of each, a push to `main`), every
required job of them run and green: a skipped job is no evidence.
Every mutant of `npm run mutate` that the change since the last published
release can have moved ([which](CONTRIBUTING.md#releases)) must then be killed on
that commit (Mutation shard jobs in parallel, gathered by the Mutation check
job); a survivor stops the release before anything is built. A `X.Y.0` release,
and any other that left mutants to it, runs every mutant on its tag after the image is published,
and the next release waits for that run.
Each image is built for `linux/amd64` only (0.39.0 is the last with
`linux/arm64`; on an ARM machine pull and run it with
`--platform linux/amd64`), carries the OCI
`version`, `revision` and `source` labels, and is signed with cosign (keyless)
with a build-provenance attestation and an SPDX SBOM. Before it is pushed, the
release checks that `docker run IMAGE version` reports the tag's version and
that the image's schema head is the newest version in the tree. It is pushed
by digest only, signed and attested, then pulled, verified and probed
(`/healthz`, `/ready`). Only then are the tags above pointed at that digest,
so a release that fails on the way leaves no tag behind. The release page
is published last and carries the digest and the commands below.

Pin by digest, and verify the signature before you run it:

```bash
cosign verify ghcr.io/mavrovde/viafrei-database@sha256:<digest> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/mavrovde/viafrei-database/\.github/workflows/release\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$'
gh attestation verify oci://ghcr.io/mavrovde/viafrei-database@sha256:<digest> --repo mavrovde/viafrei-database \
  --signer-workflow mavrovde/viafrei-database/.github/workflows/release.yml
```

The identity accepts the release workflow on a version tag only, so an image
signed from a branch or by any other workflow does not verify. A tag runs the
workflow file of the commit it points at, so also check that the commit which
signed the image is on `main`:

```bash
sha=$(cosign verify ghcr.io/mavrovde/viafrei-database@sha256:<digest> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/mavrovde/viafrei-database/\.github/workflows/release\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$' \
  --output json | jq -r '.[0].optional.githubWorkflowSha')
gh api "repos/mavrovde/viafrei-database/compare/main...$sha" --jq .status   # must print identical or behind
```

Anything else (`ahead`, `diverged`, an error) means the image was not built
from `main`'s history: do not run it.

## Checks

Every pull request and every push to `main` runs these jobs (dependency
review runs on pull requests only); branch protection requires them by name.
When each one runs: [SECURITY.md](SECURITY.md).

| Workflow | Job | What it checks |
|---|---|---|
| CI | Lint | `tsc`, ESLint, the shell scripts' syntax, and actionlint (with shellcheck) over every workflow |
| CI | Unit tests | the unit suite, no database, each case under two seconds |
| CI | Migration lint | `viafrei-db lint` over the baseline and the migrations |
| CI | Tree tested already | pushes to `main` only: when the merged pull request's head has exactly the same tree and every job of its CI run passed, the coverage shards are not run again (`scripts/same-tree.sh`); in every other case, an unreadable answer included, they run |
| CI | Coverage shard | one of five parallel jobs (`npm run coverage:shard -- --shard k/5`, the test files cut by vitest), each against an empty PostGIS of its own (a plain `create database` in a PostGIS cluster), with a 15-minute limit: the unit and database tests of its shard, a failing test fails the shard; it holds no coverage threshold of its own and uploads its results and raw coverage as a blob |
| CI | Integration tests (PostGIS) | the fan-in branch protection requires: green only when every Coverage shard finished green; it runs even when the run is cancelled, and then fails (a shard that failed, timed out, was cancelled or never started fails it, so it is never skipped; shards spared on a push to `main` pass only on the evidence of Tree tested already), it merges the five blobs (`npm run coverage:merge`), each shard having migrated an empty database to head through the service once, as the template most of its database test files copy (`test/template-db.ts`; the files about the migration itself still start from an empty database), under the coverage gate: lines 100 · branches 93.88 · functions 100 · statements 100 (per cent, minimums; below any one fails the job, and so does a coverage badge that differs from the measured lines figure); then the schema coverage gate (below) |
| CI | Image (build, scan, healthz) | the image is built, scanned by Trivy (HIGH and CRITICAL fail) and started read-only as a non-root user to answer `/healthz` and `/ready`; its interface answers the allow-listed network, gives any other address 403 with an empty body and a wrong Host 421 |
| Security | CodeQL (TypeScript) | static analysis, the extended query set |
| Security | Dependency review | a pull request adds no dependency with a known advisory |
| Security | Secrets in history (gitleaks) | no secret anywhere in the history |
| Scorecard | Scorecard analysis | the OpenSSF Scorecard of this repository; the exception to the sentence above, it runs on a branch-protection change and by hand only |
| Release | Release gate | a tag publishes an image only when it is an annotated `vX.Y.Z` on `main`, equals `package.json`, names the commit the run was started for, and its CI and Security workflows concluded successfully on that commit, every required job of them included (`scripts/jobs-passed.sh`), and no issue of a red nightly mutation run is open (`scripts/mutation-night.sh clear`) |
| Mutation | Mutation plan | lists the mutants to judge (`scripts/mutant-scope.ts`): for a release those the change since the last published release can have moved, as far as fourteen shards hold them, for the nightly run (`mutation-nightly.yml`) every one; and cuts them into shards by their cost in `scripts/mutant-costs.tsv` |
| Mutation | Mutation shard | one of the parallel jobs, at most fourteen at a time, eight at night (`npm run mutate -- --from <list> --shard k/n`), each against an empty PostGIS of its own, with its unmutated control run first and a 15-minute limit of which the plan takes 8 on the slowest runner, uploading the seconds each mutant took: one surviving mutant, a mutant whose pattern no longer matches or matches more than one place, a unit or database run that fails before any mutant is planted, or a shard that selects no mutant fails the shard. No pull request or push runs it |
| Mutation | Mutation check | the fan-in the build waits for: green only when every Mutation shard finished green, or the plan succeeded and found no mutant to judge, so a survivor in any shard, or a shard that failed, timed out or never started, stops the release before anything is built; it writes the shards' measured seconds into the artifact `mutant-costs`, the next `scripts/mutant-costs.tsv` |

What changed when: [CHANGELOG.md](CHANGELOG.md).

## Schema coverage

Every object in the catalogue of a database migrated to head is proved by a
test here (#32): `npm run coverage:schema` reads the tables, views, functions,
triggers, checks, policies, grants (to a `viafrei_*` role or PUBLIC), the
`viafrei_*` roles and the partitioned tables, extension members and partitions
left out, and judges them against two files:

- `test/coverage/schema.tsv` — `kind`, `object`, `<test file> > <test title>`,
  one row per object and test that proves it;
- `test/coverage/gap.tsv` — `kind`, `object`: what has no test yet. It only
  shrinks, and has been empty since v0.2.0, so a new object needs its test in
  the same pull request.

It fails on an object with neither row, a row naming an object or a test that
does not exist, and a gap row the manifest covers or the catalogue no longer
holds. It refuses (exit 2) a catalogue read with no object of a kind the schema
always holds, a database that was never migrated or is not at the checkout's
head, an empty manifest, and a test tree it cannot list. Without `--url` it
migrates a throwaway database next to `TEST_DATABASE_URL` and drops it.

The `fixture` kind is the test-only functions of `db/test-fixtures/vf_test.sql`,
read from the file because no served catalogue holds them: the gate refuses a
catalogue that does (the fixtures were installed on it), and a file that
defines none.

## Test fixtures

A test that must plant a row a guard refuses (a frozen slug, a value outside a
licence floor, a postcode as a feed wrote it, a row from before a CHECK
existed) lifts that one guard through a fixture function, inside its own
transaction, and rolls back. `viafrei-db test-fixtures install` (with
`VF_TEST_FIXTURES=1`, on a `test_` database) puts them in the schemas
`vf_test`, `vf_test_clock` and `vf_test_shadow`; no other verb does.

```sql
begin;
set local vf_test.armed = 'on';
select vf_test.unfreeze_station_slugs();
-- the plant and the test
rollback;
```

Every function first calls `vf_test.armed()`, which refuses outside a `test_`
database (42501), without `vf_test.armed = 'on'` (55000) and in autocommit
(25P01), so a lift cannot outlive the test that asked for it.

| Function | Lifts |
|---|---|
| `vf_test.unfreeze_station_slugs()` | the trigger `station_slugs_frozen` |
| `vf_test.lift_runtime_config_source_bounds()` | the trigger `runtime_config_source_bounds` |
| `vf_test.lift_postcode_trigger(relation)` | that table's `vf_postcode_normalise` trigger |
| `vf_test.drop_check(relation, name)` | one CHECK constraint (a key or a foreign key is refused) |
| `vf_test.set_n_distinct(relation, column, n)` | one column's `n_distinct` (applied by the next `ANALYZE`) |
| `vf_test.set_clock(at)` | `now()` in an unqualified query reads `at` (`vf_test_clock.now()` first on the search path) |
| `vf_test.shadow_rows(relation, rows)` / `shadow_slow(relation, seconds)` / `shadow_put(relation, body)` | an unqualified read of the relation sees the given rows, waits first, or reads the given query (a view in `vf_test_shadow`, granted to the original's readers) |
| `vf_test.revoke_select(relation, role)` | one role's SELECT on one relation |

## Development

```bash
npm ci
npm run typecheck && npm run lint && npm test        # each unit test < 2 s
TEST_DATABASE_URL=postgresql://… npm run test:db     # empty PostGIS → head
TEST_DATABASE_URL=postgresql://… npm run coverage    # both, with the coverage gate
scripts/image-smoke.sh                               # build + harden + serve + probe
TEST_DATABASE_URL=postgresql://… npm run mutate -- --only <text>   # the mutants whose name contains <text>; the release runs the set (below)
TEST_DATABASE_URL=postgresql://… npm run mutate -- --shard 2/55    # one shard of the whole set
TEST_DATABASE_URL=postgresql://… npm run coverage:schema   # every catalogue object has its test (or a gap row)
npm run coverage:schema -- --gap                     # the uncovered objects, as gap.tsv rows
```

The mutation tally is proved by the release workflow: its Mutation shard
jobs run the change's mutants on the tagged commit in parallel before the image is
built, the Mutation check job gathers them, and the release stops on a
survivor in any shard. There is no separate local run of the full set to
record; `--only` is for working on one mutant.

[CONTRIBUTING.md](CONTRIBUTING.md) has the migration rules.

## The ViaFrei projects

| Repository | Area |
|---|---|
| [viafrei-web](https://github.com/mavrovde/viafrei-web) | the site at viafrei.de, which reads only viafrei-api |
| [viafrei-mcp](https://github.com/mavrovde/viafrei-mcp) | the MCP server, which reads only viafrei-api, and its stdio bridge |
| [viafrei-api](https://github.com/mavrovde/viafrei-api) | the REST API's contract and server, the one public service that reads this database |
| **viafrei-database** | the schema, its migrations and the service that owns them |

ViaFrei itself runs at [viafrei.de](https://viafrei.de); its API is `api.viafrei.de` and its hosted MCP server `mcp.viafrei.de`.

## Licence

[Apache-2.0](LICENSE). This covers the code and schema only. Data you load
keeps its provider's licence; see [NOTICE](NOTICE).
