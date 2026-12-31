# Contributing

Thank you for looking. This repository is the schema of the ViaFrei database
and the service that applies it. Changes reach `main` through a pull request
with green checks; `main` is squash-merged and linear.

## Running it

Node 26 (CI and the image run 26.15.0). For the integration test, an empty database in a PostGIS
16-3.4 cluster, made with a plain `create database` (not the image's `POSTGRES_DB`, which its init
fills with extensions no migration makes), and `psql` 16.

```bash
npm ci
psql postgresql://postgres:dev@127.0.0.1:5432/postgres -c 'create database empty'
npm run typecheck && npm run lint && npm test
TEST_DATABASE_URL=postgresql://postgres:dev@127.0.0.1:5432/empty npm run test:db
TEST_DATABASE_URL=postgresql://postgres:dev@127.0.0.1:5432/empty npm run coverage
scripts/image-smoke.sh                                   # build, harden, serve, probe
```

With the same `TEST_DATABASE_URL`:

```bash
npm run mutate -- --only <text>      # the mutants whose name contains <text>
npm run mutate -- --shard 2/55       # one shard of the whole set
npm run coverage:schema              # every catalogue object has its test
npm run coverage:schema -- --gap     # those that have none
```

Every unit test runs in under two seconds. The from-empty integration test is
the one exception, and says so. `npm run coverage` runs both layers under the
coverage gate in `vitest.coverage.config.ts`; a figure below its threshold
fails. Lines and functions are held at 100 %: a statement no test can reach
carries `/* v8 ignore next */` with its reason on the line above, and a test
checks that every such comment has one. What CI runs, and the fixtures for tests that plant refused rows:
[docs/checks.md](docs/checks.md).

## Writing a migration

Migrations are plain SQL in `db/migrations/NNNN_slug.sql`, numbered after
the newest file there, with no gap. The baseline is `db/baseline/0293_baseline.sql`;
`db/migrations/0293_neutral_texts.sql` is the baseline's own newest version,
carried as a file so a database at 0292 can reach the head; its name and
bytes must stay those `ledger.tsv` records. `db/baseline/` (the baseline and
its `ledger.tsv`) is frozen; a change to the schema is always a new migration.
`db/baseline/aliases.tsv` is the one exception that grows: a version whose
file was edited in its comments only after the baseline was cut, and applied
in that form by a database migrated file by file, is listed there with the
checksum that database holds and the reason. `migrate`, readiness and
`ledger-compare` accept either checksum for that version; any other is still a
mismatch.

An alias may also name a migration AFTER the baseline, in two cases. One: an
applied migration's role check no longer asserts a connection limit, which a
deploy-time setting now owns (`VF_DB_ROLE_CONNLIMIT_*`, applied by the role
step; 0307 and 0308 are the two so far). The row names the version, the
file's name, the checksum the file had when databases applied it, and the
reason, which is required. `migrate` and readiness then accept both
checksums. The lint's rule 4 lets such an edited file through only when both
hold:

- its origin/main bytes hash to the checksum the alias row records; and
- with `--` comments, trailing blanks and empty lines taken out of both
  texts, the new text equals the origin/main text with every
  ` AND rolconnlimit = <n>` removed from its
  `ELSIF NOT EXISTS (SELECT FROM pg_catalog.pg_roles …) THEN` lines, and from
  no other line, and at least one was removed.

Two: a source id in the file was replaced by its neutral form. The lint lets the
file through when the new text is the origin/main text with ids replaced by
neutral ones (`afir_privat_laden_NN_stat` or `_dyn`, one for one), and nothing
else. 0431 does the same to the rows of a database.

Any other edit, a changed GRANT or a role attribute other than the limit
included, fails rule 4 with or without an alias. `ledger.tsv` keeps the bytes the baseline was cut from, which is what
a database the baseline starts writes.
`npm run lint:migrations` enforces the rules below on every pull request:

1. **The next number, no gap.** The prefix is four digits and the slug starts
   with a lower-case letter, digit or underscore (the shell glob
   `[0-9][0-9][0-9][0-9]_[a-z0-9_]*.sql`); keep the whole slug lower case.
2. **Never edit an applied file.** The ledger stores each file's SHA-256, and
   an edited file stops every later migrate. Write the next number instead.
   The exceptions are a loosened role check and a neutral id for a private
   person's source, each with the file's old checksum recorded
   in `db/baseline/aliases.tsv` (above).
3. **End with a rollback note.** A `-- rollback:` comment says how to undo the
   file. It must include the statement that deletes the file's own ledger row
   (`delete from schema_migrations where version = N;`), or say
   `irreversible:` and what a restore needs.
4. **End with a newline.**
5. **`concurrently` needs its own line.** PostgreSQL refuses
   `create index concurrently` inside a transaction. A file that runs it
   carries a `-- no-transaction: <why>` line within its first 20 lines, and
   every statement in it is idempotent (`if not exists` / `or replace`),
   because such a file can half-apply and be retried from the top. A `do`
   block that commits a batch at a time needs the line for the same reason.

Schema conventions:

- `timestamptz` only, stored in UTC;
- `numeric` for money, never a float;
- `geography(Point,4326)` with a GiST index for locations;
- plural snake_case table names.

Tick tables are append-only and partitioned by day on `observed_at`, with
**no** default partition: a tick outside the covered days is refused loudly
instead of being parked where nothing looks. `ensure_daily_partitions` keeps
them ahead, and `check` and `/ready` require today and tomorrow covered.

## Pull requests

- Use one topic per pull request, and a Conventional Commit title (`feat:`,
  `fix:`, `docs:`, `deps:`, `ci:`…). Pull requests are squashed, so the title
  becomes the commit on `main`, and the commits on `main` decide the next
  version: release-please reads them and keeps a release pull request open
  with the version bump and the `CHANGELOG.md` section. While the version is
  `0.x`, `feat:` raises the minor and `fix:` the patch; `feat!:` or a
  `BREAKING CHANGE:` footer raises the minor too. `docs:`, `deps:`, `ci:`,
  `build:`, `perf:`, `refactor:` and `revert:` are listed in the changelog
  and raise the patch; `test:`, `chore:` and `style:` are left out and
  release nothing on their own.
- Do not edit a released section of `CHANGELOG.md` or the version in
  `package.json` by hand; the release pull request writes both.
- For a migration that adds a query path, include the `EXPLAIN (ANALYZE,
  BUFFERS)` of the query it serves.
- Issues and pull requests use four labels: `type:bug`, `type:feature`,
  `dependencies` and `documentation`. release-please adds its own
  `autorelease: pending` and `autorelease: tagged` to the release pull request.
- Never put a real credential, host, address or production figure in a commit,
  a comment or a test fixture. The secret scan reads the whole history.

## Releases

A merged release pull request releases by itself: [docs/releasing.md](docs/releasing.md) says what it publishes, what
runs at night, and what to do when it stops on the way. Merge it only when CI is green and no night is red (no issue
"The night is red" is open, and the newest night on `main` is younger than 48 hours).

## Code of conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
