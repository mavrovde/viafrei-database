# Commands

The image's entry point is `viafrei-db`, and these are its verbs:

```bash
docker run --rm -e DATABASE_URL=postgresql://… ghcr.io/mavrovde/viafrei-database <verb>
```

Every setting is an environment variable, listed in [deployment.md](deployment.md#environment).

Exit codes, where a command below says nothing else: 0 done, 1 failed, 2 a wrong call or setting, 75 it met a lock or
another run (try again later).

## serve

```text
serve
```

Runs migrate, then partitions ensure (30 days ahead), then the role passwords. Then it serves `/healthz` and
`/ready` on 8080, and the interface on 8090 when `DB_HOST` is set. A failed step is retried with backoff while
the process stays up and not ready. It is the default.

## migrate

```text
migrate [--dry-run]
```

Applies the pending migrations in order, each in its own transaction (except files marked
`-- no-transaction:`), and reads the ledger back after each: a file psql reports as run but whose version is
not in `schema_migrations` (it quit psql with `\q`, or switched `ON_ERROR_STOP` off before an error) fails the
run with exit 1, naming the file.

After every successful run (not a dry run) it applies the role settings of `db/roles/settings.sql` to this
database, so a database copied from a template (`CREATE DATABASE … TEMPLATE`, which copies no role setting)
gets them even when nothing is pending.

## partitions ensure

```text
partitions ensure [--days N] [--days-back B | --from YYYY-MM-DD]
```

Creates the daily partitions of every tick table from 3 days back (or B days back, or from the given date; at
most 400) through today + N, so a test or a restore that needs a dated past row gets its partition without
writing `partition of`.

## partitions retain

```text
partitions retain [--apply]
```

Drops the day partitions past their window, in every schema `partition_retention` names. It is the only dropper of a
tick partition. No day is archived: past its window it goes with its rows, whether or not a dump of it was ever
recorded.

- **The window** is at least `keep_days` of the table's row; the days of `road_event_ticks` are kept longer where
  the facts of an enabled source ask for it. With `archive = false` it counts whole days before today in Berlin (1
  keeps today and yesterday), the day is detached concurrently and a detach left pending or a detached day left
  behind is finished. With `archive = true` it counts UTC days, and the day is detached and dropped in one
  transaction. The flag says nothing else any more.
- **Never dropped**: today's day or a later one, a day of a table without a row in `partition_retention`, a partition
  that is not exactly one UTC day, and an empty day of the last three, which `partitions ensure` would make again.
- **Limits**: `VF_DB_RETAIN_MAX_DAYS` (default 60) days a run, the oldest first; `VF_DB_RETAIN_LOCK_TIMEOUT_MS` (default
  3000) for each lock wait. The line of each day dropped says how long it waited.
- **A dump in progress**: a day that a `pg_dump` is reading is named and left for the next run, before any lock is asked
  for. A dump that starts later still cannot lose its day: it holds a lock the drop must wait for, up to the limit.
- `partition_archives`, the ledger of the former archive, is not asked; a dropped day's row there gets its `dropped_at`.
- **A restored day**: a day put back from an old dump is past its window, so the next run with `--apply` drops it again,
  within the hour where the job is hourly. Before a restore, suspend the job or raise `keep_days` of the table's row,
  and undo that when the day is no longer needed.

Without `--apply` it prints the plan and changes nothing. Exit 0 done, 1 a day could not be dropped (the others were).

## reclaim

```text
reclaim [--dry-run]
```

`VACUUM (FULL, ANALYZE)` of `stop_times` and `trips`, the space the GTFS prune freed returned to the disk.
Refused (exit 2, nothing rewritten; a usage error also exits 2, as for every verb, so a caller that reads 2 as
a skip passes only the fixed arguments it was tested with) while the prune is not done, a GTFS load runs,
another session holds the GTFS write lock, or it is 22:00–23:30 UTC; the session takes the write lock,
`lock_timeout` 5s, no statement timeout.

The free disk the rewrite needs is a fact of the host and is judged by the caller first.

## reindex

```text
reindex [--apply]
```

Rebuilds the bloated B-tree indexes of the tables in `VF_DB_REINDEX_TABLES`, one at a time, the largest gain
first, with `REINDEX INDEX CONCURRENTLY`: no reader and no writer of the table waits. An index is rebuilt when
`VF_DB_REINDEX_BLOAT_PCT` per cent of it or more is bloat (its size against that of a fresh one, estimated
from its rows, column widths and fill factor), and only when the disk has room. A unique index is rebuilt only
for a table in `VF_DB_REINDEX_UNIQUE_TABLES`, because two sessions that `INSERT … ON CONFLICT` the same new key
beside its rebuild can fail with a false duplicate key.

It never runs beside a dump, a migration, a timetable load or a map import. Before each index it waits for them
to end, `VF_DB_REINDEX_WAIT_MIN` minutes at most; then that index is left for the next run and the next index
has its turn. It looks again every ten seconds during a rebuild and gives way, as it does at its time limit and
on SIGTERM; the half-built copy is removed.

A copy that a killed run left (`<index>_ccnew`, `<index>_ccold`) is known by a mark in its index's comment,
and the next run removes it first; anybody else's is named and never touched, and its table is left alone.
Each rebuild prints the size before and after.

Without `--apply` it prints the plan and changes nothing.

Exit 0 done or nothing to do, 1 a rebuild or its clean-up failed or the disk is too full, 2 a setting is
missing or names the wrong disk, 4 somebody else's leftover was found, 75 an index was left for the next run (it
gave way, was stopped or ran out of time). Settings: [deployment.md](deployment.md#environment).

## addresses

```text
addresses [--recover] [--apply]
```

Gives every fuel station and charging site its page address (`energy_page_slugs`): operator or brand, town and
street, with a short key only where two pages read the same. A page whose name changes takes the new address
and the earlier one goes to `energy_page_slug_history`; so does the address of a site that is closed, has
vanished or whose source has ended (`answers_until` in `charging_feed_register`), with the day it ended: no
address is dropped.

Nobody else gets an address while its owner, present or earlier, has a page or has been gone for less than
`VF_DB_ADDRESSES_WAIT_DAYS`; after that its earlier addresses are given to an open site with the same EVSE id
close by, else to its source's other record of the same station (same coordinate and town, the same operator
or no charge point left at the old one), before any page may take them. A record of the same station first
written no more than `VF_DB_ADDRESSES_ANEW_H` before the closing is the site cut anew: it gets the addresses
at once.

It also writes the ordered page lists (`energy_page_keys`). A source that was not read whole since a row went
missing, or that lost more than `VF_DB_ADDRESSES_SHARE_PCT` of its addresses within the wait, loses none; a
few (`VF_DB_ADDRESSES_FREE_ROWS`, fewer of a small source) may always go.

One transaction a kind; it never writes beside a migration or a second run, nor does a dry run, which writes
and rolls back. A migration that meets it exits 75: run it again.

`--recover` is for the first run on a database whose closed sites lost their addresses: closed sites whose
address was dropped before get the one they would have, but only with a name (operator, else the site's) that
an open site we show has, or more than `VF_DB_ADDRESSES_RECOVER_NAME_SITES` sites, because it may be a
person's; the run prints how many it left out. An address no table names is answered with 404, not 410. See
also [deployment.md](deployment.md#page-addresses).

Without `--apply` it prints the counts and changes nothing.

Exit 0 done, 1 failed, 4 a source or a list was held back, 75 it gave way (the next run goes on). Settings:
[deployment.md](deployment.md#environment).

## report

```text
report
```

Names the tables whose vacuum lags (dead rows at `VF_DB_REPORT_DEAD_FACTOR` times or more what the table's own
autovacuum setting lets stand, or an oldest transaction id that should have been frozen long ago) and the
large indexes that nobody has scanned for a while. It reads the statistics and changes nothing.

Exit 0 no table lags (unused indexes are named all the same), 1 it could not read, 4 a table lags. Settings:
[deployment.md](deployment.md#environment).

## roles settings

```text
roles settings
```

Applies the role settings (`ALTER ROLE … IN DATABASE`: timeouts, memory, `jit`, read-only) and the one
database-wide setting production holds (PostGIS's `search_path`) to this database alone, then the connection
limits of viafrei-api's roles, of `viafrei_translate` and of `viafrei_ingestor`
(`VF_DB_ROLE_CONNLIMIT_API_READER`, default 16, `VF_DB_ROLE_CONNLIMIT_API_ACCESS`, default 8,
`VF_DB_ROLE_CONNLIMIT_KEPT`, default 4, `VF_DB_ROLE_CONNLIMIT_TRANSLATE`, default 4, and
`VF_DB_ROLE_CONNLIMIT_INGESTOR`, default 60; `migrate` applies them after every good run, unset resetting a
hand-set limit to its default; all or nothing: a value that is no whole number from 1, or limits that add up
to more than the server's `max_connections` less its reserved connections, fail the run and change none).

## roles passwords

```text
roles passwords
```

Applies the role passwords from `VF_DB_ROLE_DIR` outside `serve`, the same step `serve` runs at boot; without
`VF_DB_ROLE_DIR` it is a usage error (exit 2).

## check

```text
check
```

A verdict: schema at head, and today and tomorrow covered on every tick table (the tick tables have no default
partition on purpose: a tick outside the window is refused, so a default partition is reported as a warning).

## head

```text
head
```

Prints `READY <head>` (exit 0) or `NOT READY: <why>` (exit 1).

## status

```text
status
```

All the diagnostics of [the interface](deployment.md#the-interface), as JSON.

## analyze

```text
analyze <table>
```

`ANALYZE` on one table, found by name in the catalogue.

## lint

```text
lint [--root DIR]
```

The migration lint: naming, contiguous numbering, a carried file equal to its `ledger.tsv` row, a rollback
note that names its own ledger row, `concurrently` only where marked, no edit to a file already on
`origin/main`, and (rule 6, from 0294) a `set local lock_timeout` before the first statement that takes a
strong lock on a table the file did not create — a non-concurrent `create index`, `alter table`,
`create`/`drop trigger`, `lock table`, `truncate`, a non-concurrent `drop index` or `reindex`,
`create or replace view`, or an `execute format('alter …')` in a `do` block (function bodies are not read; the
rule's header in `src/lint/check-migrations.ts` names what it cannot see) — so a migration gives up on a
writer's lock instead of queueing behind it; `migrate` retries a lock timeout (SQLSTATE 55P03)
`DB_MIGRATE_LOCK_ATTEMPTS` times and stops with 75 after the last.

## test-fixtures install

```text
test-fixtures install
```

Test databases only: installs the fixture functions of `db/test-fixtures/vf_test.sql` (see [Test
fixtures](checks.md#test-fixtures)). Refused with exit 2, before any connection, unless `VF_TEST_FIXTURES=1`
is set and the database `DATABASE_URL` names starts with `test_`; the file refuses again on the server's own
database name. Never run by `migrate` or `serve`.

## test-fixtures seed

```text
test-fixtures seed FILE
```

Test databases only, same gate as `install`: runs FILE's
`insert into contract.<relation> (<contract columns>) values ...` statements through
`db/test-fixtures/contract_seed.sql`, whose INSTEAD OF INSERT triggers write the platform tables each view
reads and raise unless the view reads the row back as given (`source_ref` unchanged). One transaction; a
database is seeded once, a second seed is refused. Never run by `migrate` or `serve`.

## export-migrations

```text
export-migrations
```

Writes the baseline and the migrations this image carries to stdout as a tar, so another project's tests can
build a throwaway database from the exact same files.

## version

```text
version
```

Prints `viafrei-database <version> schema-head <N>`.

## ledger-compare

```text
ledger-compare <file|->
```

Read-only, needs no database: compares an exported ledger (`version`, `name`, `checksum`, tab- or
`|`-separated, e.g. `psql -At -c "select version, name, checksum from schema_migrations order by version"`)
with the baseline's `ledger.tsv` and names every version that differs.

Exit 0 when all are equal.
