# When something is wrong

Start with the program's own words: `viafrei-db check`, the log, and, where `serve` runs, `GET /ready` on port 8080.
Each section below starts from a message you can see. The commands are in [commands.md](commands.md), the settings in
[deployment.md](deployment.md#environment).

## `/ready` says NOT READY

The reasons are judged in this order, and the first one that fails is shown.

| Reason | What to do |
|---|---|
| `schema not at head: the ledger (schema_migrations) could not be read` | Check `DATABASE_URL` and that the database accepts connections. The migrate step creates the table on its next attempt |
| `schema not at head: this image carries no migration` | The image is broken; use a released one |
| `schema not at head: N applied migration(s) differ from this image's files, first …` | See [A different checksum](#a-different-checksum). Never migrate past it |
| `schema not at head: N migration(s) pending, first …` | Read the log for the file that failed. The boot tries again by itself |
| `partitions not ensured yet`, `role passwords not applied yet` | Wait: the boot has not reached that step |
| `partitions ensure failed` | See [A missing partition](#a-missing-partition). The next ensure that succeeds restores READY |
| `a required role password could not be applied` | See [Role passwords](#role-passwords) |

## A different checksum

```text
✗ 0301_example.sql is applied with a different checksum than the file or a recorded alias — never edit an applied migration
```

The image's copy of an applied file has other bytes than the file the database ran. Files before it were applied,
nothing after it.

- Never correct the checksum in `schema_migrations`: that hides a schema that may not be the one the image expects.
- If the file was edited after it was applied, ship an image with the original bytes, and put the change into a new
  migration. Line endings count: a file saved with CRLF has another checksum.
- If somebody changed the ledger by hand, restore the rows the files wrote, or the database from a dump.

## A partial ledger

```text
✗ the ledger holds K of the baseline's N versions (first missing: …) — the baseline only starts an EMPTY database, …
✗ the ledger holds versions above the baseline but none of 1..N — this is not a database the baseline can start
```

One file cannot finish a half-built schema, so it is refused. Use an empty database for a new installation. An older
database must first reach the baseline's newest version but one with its original migrations;
[schema.md](schema.md#the-baseline) says how the last one is applied. `ledger-compare` checks a database beforehand.

## A missing partition

```text
✗ <table> has no partition for now — …
✗ <table> has no partition for tomorrow — …
```

A row for a day without a partition is refused; there is no default partition on purpose. Create the days with
`viafrei-db partitions ensure`, which is safe to run at any time. Run as a command it does not change the `/ready` of a
running `serve`; the interface's `partitions` action does.

If the ensure itself fails, its message says why:

| Message | Cause and fix |
|---|---|
| `no row in partition_settings` | The least number of tick tables is missing. The message gives the statement that restores it |
| `… expected at least M` | A tick table left the schedule. Restore its partitioning in a new migration, or lower the number there if the table was retired on purpose |
| `… outside the daily schedule` | A range-partitioned table has another key than `observed_at`. Give it that key, or add it to the function's `daily_exempt` list in a new migration and say why |

## Role passwords

The log names the role and never the password.

| Log line | Fix |
|---|---|
| `no password file was mounted` | Mount one file per role, named like the role, in `VF_DB_ROLE_DIR` |
| `the mounted password is not one word of 16-200 letters, digits or ._~+=-` | Make a new one, for example with `openssl rand -hex 32` |
| `the role does not exist after the migrations ran` | The migrations create the role: check that the schema is at head |
| `the database could not be asked …`, `the password could not be applied …` | Check the database and the rights of its owner |

Which roles hold readiness back is in [deployment.md](deployment.md#readiness-and-making-the-others-wait).

## A role exists with other attributes

```text
ERROR:  role … exists with other attributes than the baseline gives it; align it first …
```

Roles belong to the whole PostgreSQL cluster, not to one database, so a migration never changes an existing one. The
transaction is rolled back. If the role is meant for this database, give it the attributes the message's file asks for,
as a superuser. If it belongs to something else, use another cluster.

## Exit code 75

Another `migrate` runs, or a long transaction holds a table a file needs (`lock timeout`). Every file before that one is
applied. Wait, or end the transaction, and run it again.

## The ledger holds versions this image does not carry

A newer image has already migrated this database. That is a warning and holds nothing back. Go on with the newer image,
and do not delete the ledger rows.
