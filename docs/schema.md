# The schema

The migrations are the reference; each names what it changes and why. This page says what they add up to.

## What it holds

Real-time ticks are append-only and partitioned by day. Each table keeps its days for the time that
`partition_retention` states, from one day to four weeks; a day past it is dropped, and no copy of it is kept.
Reference data is what the ticks are about, kept current by the loaders and stamped with when it was first and last
seen. Every time is stored as `timestamptz` in UTC. Prices are `numeric`, never floating point. Places are mostly
`geography(Point, 4326)` with a GiST index, and some `geometry`, including EPSG:25832.

| Domain | Kind |
|---|---|
| Motorway events and traffic | ticks: events, traffic counts and level of service, over a reference of motorways and junctions |
| Roadworks and closures | current records with their version history, and road-event ticks |
| Public transport | reference: stops, routes, trips and stop times from GTFS; ticks: delays and estimated calls |
| Fuel prices | ticks, over a reference of stations and products |
| Charging | ticks: the status of a point, over a reference of sites and points |
| Parking | ticks: occupancy, over a reference of facilities |
| Weather warnings | current records with their version history |
| Station lifts and escalators | current records, and ticks of their changes of state |
| Places, the gazetteer and addresses | reference data |
| The attribution and licence register | reference data: every source with its licence, attribution and limits |
| The facts of the ingestor's sources (`source_facts`) | one row per source, as its config states them: see [The facts of a source](#the-facts-of-a-source) |
| The API's read contract (`contract`) | views in the shape of the read contract, whose version `contract.contract_info` states, for `api_reader`. Each adds a licence envelope to every row (`source_ref`, `source_refs`, `display_class`, `audience`, confidentiality, terms gate, hold) from `public.contract_source_rules`, which the API enforces per key. The API reads a part of its answers through them and the rest from the tables themselves |
| Train boards (`domains.train_board_departures`) | ticks: the DB Timetables departure boards fetched for a person, one row per departure per fetch, appended by the live ingestor alone; `contract.train_board` publishes each station's newest fetch |
| The API's access store (`access`) | plans, keys (stored as MACs, never secrets), terms acceptances, hourly usage, an append-only audit and the owner console's passkeys, written by `api_access` alone |
| Refreshes on demand (`live`) | requests that viafrei-api records and the live ingestor claims and settles; see [Refreshes on demand](#refreshes-on-demand) |
| The API's kept answers (`live.kept_answers`) | ready for answers that one process of viafrei-api reads and its other processes take over; nothing released uses it yet: see [Kept answers](#kept-answers) |

## The service roles

One login role per service, each granted only what it reads or writes. The migrations' `grant` lines say exactly what.

| Role | Used by | May |
|---|---|---|
| `api_reader` | viafrei-api | read the contract views and, named one by one, the tables its answers need; of the page addresses the charging rows alone by row-level security, and of the former ones those of exits, stops and filling stations too |
| `api_access` | viafrei-api | write the access store and record refresh requests |
| `viafrei_kept` | nothing released yet | write and clean the kept answers |
| `viafrei_translate` | viafrei-translator | read and write the stored translations, read streets and places |
| `viafrei_ingestor` | the ingestor | write its sources' tables, as `ingestor.target_tables` lists them |
| `viafrei_live_ingestor` | the live ingestor | claim and settle a refresh request, write the train boards and the fuel price path's tables, call the request budget's functions, record when a filling station was first reported missing, and withdraw one |
| `viafrei_mcp`, `viafrei_ops`, `viafrei_status` | older programs of the platform | read what those programs show; `viafrei_ops` also writes the operator console's passkeys |

## Refreshes on demand

`live.refresh_requests` and `live.refresh_askers`: one open request per source and subject. Any source id is
accepted. For every source the subject is one member whose value is the request's key: an id of at most 64 letters,
digits, `:`, `_` and `-`, so no decimal point, comma or blank, and no second value; a single word, or a place
written in letters and digits, is not excluded here. `fuel-prices-de` (an AGS or a numeric BASt LCL anchor) and
`train-board-de` (an EVA number) have a stricter check of their own. That the id of another source is a public one,
and not a place packed into letters and digits, is for the program that writes the request to see to. `requested_by`
is `site`, `mcp` or `dev` (debugging). `live_refresh_requested` is notified on insert, `live_refresh_settled` on
settle. Rows are kept 30 days in any state: `live.prune_refresh_requests(before)` deletes older ones with their
askers and refuses a date less than 30 days ago. No provider data passes through these two tables.

## Kept answers

The table `live.kept_answers` and the role `viafrei_kept` are ready; no released viafrei-api uses them yet. They are
there so that a background read runs once and not once in every process of the API. The table is unlogged: empty after
a crash, and a process that finds no row is to read for itself. An answer holds 4 MiB at most; a new key is refused at
2,000 rows or 512 MiB, and an answer that would grow past the 512 MiB is not stored. A clean restart or a restore keeps
the rows, so a reader has to check the age of `read_at`.

## Maintenance functions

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

## The facts of a source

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

## The facts of a place

What a place says of itself beside its name and address stands in the table of the place, under the same names
everywhere (0462 to 0467). An empty column says "not stated", never "no"; so does a key that is missing in `payment` or
`facts`.

| Column | What it holds |
|---|---|
| `opening_hours` | the hours as stated, in the notation of OpenStreetMap's `opening_hours`, local time; whether a place is open now is worked out by the reader |
| `phone`, `website` | contact data, only where the contact rule allows it: no mobile number, no number of a small practice or a one-person firm. What the rule refuses is not stored, and no e-mail address is |
| `wheelchair` | `yes`, `limited`, `no` or `designated` |
| `fee` | `yes`, `no`, or the condition as stated |
| `price_text` | the price in the words of the source, with its currency and unit |
| `payment` | an object of means and answer, `{"cash": "yes"}`, at most 4096 bytes |
| `facts_stated_on` | the day the facts were last confirmed, where the source gives one |
| `facts` | what one kind of place has of its own, an object with one key a fact and the unit in the key (`max_stay_min`, `max_height_cm`), at most 16384 bytes |

| Table | Its facts |
|---|---|
| `osm_pois`, `parking_facilities_sid` | all of them |
| `parking_facilities`, `parking_facilities_bysa`, `parking_facilities_odbl` | all but `opening_hours`: their hours are in `opening`, as the source sends them; see below |
| `charging_sites` | `opening_hours`, `phone` (the hotline), `wheelchair`, `payment`, `facts`; prices are in `charging_points` |
| `fuel_stations`, `hydrogen_stations`, `db_stations` | none of these columns: their own hold what their sources state |

In those three tables `opening` holds the hours alone. Its other keys, `fees` and `max_stay`, are old and get no new
writer: a price goes to `price_text`, whether there is a fee to `fee`, a longest stay to `max_stay_min` in `facts`. A
source moves its old key in the same change of its configuration that fills the new column. Until then a reader takes the
new column first, then the old key.

The checks ask for the form alone; units and wording are made one by the configuration of the program that writes. One
bad value is refused with everything written beside it, which for OpenStreetMap is a whole Land. So the configuration
has to:

- trim every text and make an empty one null (`trim`, `null_if_empty`);
- map the words of `wheelchair` to the four, with null for any other;
- leave out an object of `payment` or `facts` that has no key.

Facts of OpenStreetMap (ODbL) stay in `osm_pois` and fill no gap in another table.

## A place without a name

A place of `osm_pois`, of any kind, may have no name of its own (0469; car parks since 0462): `name` and `name_norm`
are then both empty, and every reader of that table has to expect it, `contract.poi` included. The operator and the
brand stand in their own columns and are never written into `name`. What such a place is called is for the reader to
say.

## New kinds, charging feeds and target tables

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

## Partition index names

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
