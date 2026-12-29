# viafrei-database

[![CI](https://github.com/mavrovde/viafrei-database/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/mavrovde/viafrei-database/actions/workflows/ci.yml)
[![Security](https://github.com/mavrovde/viafrei-database/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/mavrovde/viafrei-database/actions/workflows/security.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/mavrovde/viafrei-database/badge)](https://scorecard.dev/viewer/?uri=github.com/mavrovde/viafrei-database)
![coverage](https://img.shields.io/badge/coverage-lines%20100%25-brightgreen)
[![licence](https://img.shields.io/badge/licence-Apache--2.0-blue)](LICENSE)
![release](https://img.shields.io/github/v/release/mavrovde/viafrei-database?sort=semver)

The schema of the [ViaFrei](https://viafrei.de) database, German open mobility data in PostgreSQL 16 with PostGIS 3.4, and
the program that applies and maintains it. Both ship as one signed image: a schema change is a release here first, and
every project that uses the database pins that release.

## Its place in ViaFrei

```mermaid
flowchart LR
  sources["public data sources"] --> ingestors["the ingestors"] --> db[("the database")]
  this["viafrei-database"] -->|migrates and maintains| db
  db --> api["viafrei-api"]
  db <--> translator["viafrei-translator"]
  api --> web["viafrei-web, viafrei.de"]
  api --> mcp["viafrei-mcp, the AI server"]
```

The site and the AI server never read the database: they ask viafrei-api. The links are in the table at
the end.

## Quick start

You need Docker and an empty PostGIS database. This makes one, applies every migration and asks for the verdict:

```bash
docker network create vf
docker run -d --name pg --network vf -e POSTGRES_PASSWORD=dev postgis/postgis:16-3.4
until docker exec pg pg_isready -q -h 127.0.0.1 -U postgres; do sleep 1; done
docker run --rm --platform linux/amd64 --network vf -e DATABASE_URL=postgresql://postgres:dev@pg:5432/postgres \
  ghcr.io/mavrovde/viafrei-database migrate          # apply every migration
docker run --rm --platform linux/amd64 --network vf -e DATABASE_URL=postgresql://postgres:dev@pg:5432/postgres \
  ghcr.io/mavrovde/viafrei-database head             # READY <head>
```

Then `docker rm -f pg && docker network rm vf`. How to run it for real, as a service or as jobs:
[docs/deployment.md](docs/deployment.md).

## Commands

| Command | What it does |
|---|---|
| [`serve`](docs/commands.md#serve) | migrates, creates partitions, sets the role passwords, then answers readiness and serves the optional interface (the default) |
| [`migrate`](docs/commands.md#migrate) | applies the pending migrations in order |
| [`partitions ensure`](docs/commands.md#partitions-ensure) | creates the days ahead of every tick table |
| [`partitions retain`](docs/commands.md#partitions-retain) | drops the days past their retention |
| [`reclaim`](docs/commands.md#reclaim) | gives the space of the pruned timetable tables back to the disk |
| [`reindex`](docs/commands.md#reindex) | rebuilds bloated indexes without stopping a reader or a writer |
| [`addresses`](docs/commands.md#addresses) | gives every filling station and charging site its page address and keeps the former ones |
| [`report`](docs/commands.md#report) | names the tables whose vacuum lags and the large indexes nobody uses |
| [`roles settings`](docs/commands.md#roles-settings) | applies the settings and connection limits of the service roles |
| [`roles passwords`](docs/commands.md#roles-passwords) | applies the passwords of the service roles |
| [`check`](docs/commands.md#check) | a verdict: schema at head, today and tomorrow covered |
| [`head`](docs/commands.md#head) | `READY <head>` or why not |
| [`status`](docs/commands.md#status) | the diagnostics as JSON |
| [`analyze`](docs/commands.md#analyze) | `ANALYZE` of one table |
| [`lint`](docs/commands.md#lint) | the migration lint |
| [`test-fixtures install`](docs/commands.md#test-fixtures-install) | the fixture functions of a test database |
| [`test-fixtures seed`](docs/commands.md#test-fixtures-seed) | rows for a test database |
| [`export-migrations`](docs/commands.md#export-migrations) | the baseline and the migrations as a tar |
| [`version`](docs/commands.md#version) | the version and the schema head of the image |
| [`ledger-compare`](docs/commands.md#ledger-compare) | an exported ledger against the baseline's |

## What it guarantees

- **One migrator.** An advisory lock lets one migration run at a time, even when several start together.
- **One ledger.** `schema_migrations` records each applied file's version, name and SHA-256. An applied migration that
  was edited later stops the run instead of drifting silently.
- **One verdict.** `head`, and `GET /ready` of `serve`, say READY only when the database holds every migration this image
  carries with equal checksums. Other workloads can wait for it and never start against a half-migrated schema.
- **No tick is dropped by accident.** `partitions retain` alone drops a day, and only with `--apply`.

## Documentation

| Document | What it holds |
|---|---|
| [docs/schema.md](docs/schema.md) | what the schema holds, its roles, the facts of a source, partition names, the baseline |
| [docs/commands.md](docs/commands.md) | every command in full, with its exit codes |
| [docs/deployment.md](docs/deployment.md) | running it: settings, jobs, readiness, the interface, a Kubernetes example |
| [docs/troubleshooting.md](docs/troubleshooting.md) | the messages it prints when something is wrong, and what to do |
| [docs/checks.md](docs/checks.md) | what CI checks, schema coverage, test fixtures |
| [docs/releasing.md](docs/releasing.md) | versions, tags, how to verify an image, when a release stops |
| [CONTRIBUTING.md](CONTRIBUTING.md) | the tests on your machine and the rules for a migration |
| [SECURITY.md](SECURITY.md) | the security model, how to report a fault |
| [CHANGELOG.md](CHANGELOG.md) | what changed when |

## The ViaFrei projects

| Repository | Area |
|---|---|
| [viafrei-web](https://github.com/mavrovde/viafrei-web) | the website, viafrei.de, which reads only viafrei-api |
| [viafrei-mcp](https://github.com/mavrovde/viafrei-mcp) | the MCP server, which reads only viafrei-api, and its stdio bridge |
| [viafrei-api](https://github.com/mavrovde/viafrei-api) | the REST API, which reads this database |
| [viafrei-translator](https://github.com/mavrovde/viafrei-translator) | the translation service, which keeps its translations in this database |
| **viafrei-database** | the schema, its migrations and the program that owns them |
| [viafrei-status](https://github.com/mavrovde/viafrei-status) | the page of status.viafrei.de, which reads nothing |

## Licence

[Apache-2.0](LICENSE). This covers the code and schema only. Data you load
keeps its provider's licence; see [NOTICE](NOTICE).
