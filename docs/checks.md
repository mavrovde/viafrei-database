# Checks and tests

How to run them yourself: [CONTRIBUTING.md](../CONTRIBUTING.md#running-it).

## Checks

Every pull request and every push to `main` runs the jobs of CI and Security (dependency review on
pull requests only); branch protection requires them by name. Scorecard, Release and Mutation run at
other times.
When each one runs: [SECURITY.md](../SECURITY.md#automated-checks).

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
| Scorecard | Scorecard analysis | the OpenSSF Scorecard of this repository; it runs on a branch-protection change and by hand only |
| Release | Release gate | a tag publishes an image only when it is an annotated `vX.Y.Z` on `main`, equals `package.json`, names the commit the run was started for, and its CI and Security workflows concluded successfully on that commit, every required job of them included (`scripts/jobs-passed.sh`), and no night has an open fault (`scripts/night.sh clear`; a missing, old or cut night is a notice) |
| Mutation | Mutation plan | lists the mutants to judge (`scripts/mutant-scope.ts`): for a night (`mutation-nightly.yml`) every one, for the repeat of a red one those it did not kill and those the change since can have moved; and cuts them into shards by their cost in `scripts/mutant-costs.tsv` |
| Mutation | Mutation shard | one of the parallel jobs, at most sixteen at a time (`npm run mutate -- --from <list> --shard k/n`), each against an empty PostGIS of its own, with its unmutated control run first and a 15-minute limit of which the plan takes 8 on the slowest runner, uploading the names it killed and the seconds each mutant took: one surviving mutant, a mutant whose pattern no longer matches or matches more than one place, a unit or database run that fails before any mutant is planted, or a shard that selects no mutant fails the shard. No pull request, release or push runs it |
| Mutation | Mutation check: mutants | the fan-in the night's report waits for: green only when every Mutation shard finished green and the names killed, with those the repeated night had killed before, are the whole list, so a survivor in any shard, or a shard that failed, timed out or never started, makes the night red, and a survivor stops every release; it writes the shards' measured seconds into the artifact `mutant-costs`, the next `scripts/mutant-costs.tsv` |

## Schema coverage

Every object in the catalogue of a database migrated to head is proved by a
test here: `npm run coverage:schema` reads the tables, views, functions,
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
