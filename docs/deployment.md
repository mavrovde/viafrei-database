# Deploying viafrei-database

There are two ways to run the image, and they can be combined.

- **As a service** (`serve`, the default): one long-lived process. It migrates the database, creates the tick tables'
  daily partitions 30 days ahead and applies the service-role passwords. It then reports readiness, keeps the
  partitions ahead once a day, and serves the optional interface.
- **As jobs:** one verb per run, for example from a scheduler. `serve` never drops, rebuilds or renames anything, so
  retention, index rebuilds, page addresses and the reports are always jobs of their own.

## Scheduled jobs

| Job | Why |
|---|---|
| `partitions ensure --days 7` | a tick for a day without a partition is refused, so the days must exist ahead of time |
| `partitions retain --apply` | drops the days past their retention |
| `check` | says when the schema is behind or a day is missing |
| `reindex --apply` | rebuilds bloated indexes |
| `report` | names the tables whose vacuum lags and the indexes nobody uses |
| `addresses --apply` | keeps the page addresses and the page lists |

Each may meet another one: exit 75 means try again at the next turn. What each does, and its exit codes:
[commands.md](commands.md).

## The image

`ghcr.io/mavrovde/viafrei-database:<version>`: pin it by digest. Tags,
versioning and how to verify the signature are in
[Images and versions](releasing.md#images-and-versions).

- **User and file system.** It runs as uid/gid 10001 and needs no capability.
  The root file system can be read-only; mount a small tmpfs at `/tmp`
  (`HOME` points there).
- **Ports.** 8080 is readiness (`/healthz`, `/ready`). 8090 is the interface,
  opened only when `DB_HOST` is set.
- **Signals.** `tini` is PID 1. `SIGTERM` closes both listeners and the pool.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | (required) | `postgresql://` URL of the database owner. The role must be able to run every migration and to `set log_statement` (the role-password step switches statement logging off), which in practice means the owner role the database was created with |
| `DB_MIGRATE_LOCK_ATTEMPTS` | 4 (`serve`), 1 (CLI) | Attempts per file when a migration hits a lock timeout (SQLSTATE 55P03) or loses a deadlock (40P01). A migration that says it waits for long writers names the number a CLI run needs |
| `DB_MIGRATE_LOCK_PAUSE_S` | 20 | Pause between those attempts |
| `VF_DB_PARTITION_DAYS` | 30 (`serve`), 7 (CLI) | Days ahead that partitions are created |
| `VF_DB_PARTITIONS_EVERY_H` | 24 | How often `serve` re-runs partitions ensure |
| `VF_DB_RETAIN_LOCK_TIMEOUT_MS` | 3000 | How long `partitions retain` waits for each lock of a drop, 100 to 60000. Readers of the table queue behind such a wait, so keep it below their time budget; a day whose lock was not given stays, the run exits 1, and the next run drops it. Keep 3000: an archived day's drop holds its parent closed to all readers while it waits for the next lock, so near the upper limit they can be shut out for that long |
| `VF_DB_RETAIN_MAX_DAYS` | 60 | How many days one `partitions retain` drops at most, 1 to 1000, the oldest first. The days left are named by number and go with the next run |
| `VF_DB_REINDEX_TABLES` | unset (`reindex` then exits 2) | The tables whose indexes `reindex` looks at, comma-separated, `table` or `schema.table`; ordinary tables, not partitioned ones |
| `VF_DB_REINDEX_UNIQUE_TABLES` | unset (no unique index is rebuilt) | Those of the tables whose unique indexes, the primary key too, are rebuilt as well. See [Unique indexes of a table that is upserted](#unique-indexes-of-a-table-that-is-upserted) |
| `VF_DB_REINDEX_CLIENT_CHECK_S` | 10 | How often the server looks whether the process that started a rebuild is still there, 1 to 600 seconds. A killed one no longer keeps the rebuild and the GTFS write lock until the time limit |
| `VF_DB_REINDEX_BLOAT_PCT` | 50 | The share of an index, in per cent, that must be bloat before it is rebuilt, 10 to 99 |
| `VF_DB_REINDEX_MIN_MB` | 100 | Smaller indexes are left alone |
| `VF_DB_REINDEX_DISK_PATH` | unset (`reindex --apply` then exits 2) | A directory on the file system that holds the DATABASE's files, mounted into the job (read-only is enough). The free disk is read there. The run compares the machine and the device of the path with those of the server's data directory and exits 2 when they differ or cannot be read (the database role must be a superuser or hold `pg_read_server_files`) |
| `VF_DB_REINDEX_RESERVE_GB` | 20 | The disk that must stay free beside the index being built |
| `VF_DB_REINDEX_MAX_MIN` | 60 | The time limit of a run, 1 to 1440 minutes. A rebuild still going then is ended and its copy removed |
| `VF_DB_REINDEX_WAIT_MIN` | 10 | How long `reindex` waits before an index for a dump, a migration, a load or an import to end, 0 to 1440 minutes; then it leaves the index for the next run and goes on with the next one. Every wait counts against `VF_DB_REINDEX_MAX_MIN` |
| `VF_DB_REINDEX_CLEANUP_MIN` | 30 | How long removing a copy may take; it waits for every session that uses the table, a dump too. Give the job a deadline above the sum of both limits |
| `VF_DB_REINDEX_YIELD_RUNS` | `delfi_static,gtfs_*,connect_gtfs,connect_gtfs_roll,connect_static,osm_*,osm-*` | `reindex` gives way to an open run of these names in `ingest_runs` or `ingestor.runs` (`*` for any characters). Name the loads that fill whole tables, never a feed that is read every minute (`connect_gtfs_rt`): its runs are open so often that no rebuild would ever end |
| `VF_DB_REINDEX_YIELD_TABLES` | `osm_*,stop_times,trips,gtfs_*` | It gives way to a session that writes one of these tables too: an import that records its run only at the end shows there |
| `VF_DB_REPORT_DEAD_FACTOR` | 2 | `report` names a table with this many times the dead rows at which its own autovacuum starts, 1 to 1000 |
| `VF_DB_REPORT_DEAD_MIN` | 100000 | ... and at least this many |
| `VF_DB_REPORT_FREEZE_PCT` | 150 | It names a table whose oldest transaction id is older than this share of `autovacuum_freeze_max_age`, 100 to 1000 per cent |
| `VF_DB_REPORT_UNUSED_DAYS` | 30 | It names an index without a scan for this many days |
| `VF_DB_REPORT_UNUSED_MB` | 100 | ... of at least this size |
| `VF_DB_ADDRESSES_SHARE_PCT` | 10 | `addresses` holds back a source that lost more than this share of its addresses within the wait (`VF_DB_ADDRESSES_WAIT_DAYS`), and leaves a page list alone that would shrink by more, 1 to 100 per cent |
| `VF_DB_ADDRESSES_FREE_ROWS` | 20 | ... but so many addresses of a source may always go, whatever their share |
| `VF_DB_ADDRESSES_FREE_SHARE_PCT` | 25 | ... of a small source no more than this share of its addresses, and one, 0 to 100 per cent |
| `VF_DB_ADDRESSES_MIN_REMAIN` | 1 | The fewest addresses a source keeps, unless the register says that it has ended |
| `VF_DB_ADDRESSES_SOURCE_MAX_AGE_H` | 48 | A source whose last complete read (`feed_runs`, `ok` or `unchanged`) is older loses no address, 1 to 2160 hours. Keep it above the longest interval of a charging source |
| `VF_DB_ADDRESSES_WAIT_DAYS` | 14 | How long a missing site is waited for: after that its earlier addresses are free and may lead to another site, and its loss no longer counts towards the share. Set it to the wait of viafrei-api, or the two disagree on when a page is gone |
| `VF_DB_ADDRESSES_SAME_SITE_M` | 500 | How far apart two sites with the same EVSE id may be to be one station. Some sources publish ids that are not theirs |
| `VF_DB_ADDRESSES_ANEW_H` | 24 | How many hours before a site's closing the record its source cut it anew into may have been written. An older record at the same place is a neighbour, which gets the address only after the wait |
| `VF_DB_ADDRESSES_RECOVER_NAME_SITES` | 3 | `addresses --recover` gives an address with a name no open site has only when more than so many sites carry it, 1 or more: it may be a person's |
| `VF_DB_ADDRESSES_COPY_RADIUS_M` | 60 | How far around a site a better-ranked source's copy of its points is looked for, for the page list. It is the radius of the site page's own read |
| `VF_DB_ADDRESSES_LOCK_TIMEOUT_MS` | 3000 | How long it waits for a lock, 100 to 60000 |
| `VF_DB_ADDRESSES_STATEMENT_TIMEOUT_S` | 120 | The limit of each statement, 1 to 3600 |
| `VF_DB_RECHECK_S` | 30 | How often `serve` re-reads the ledger for `/ready` |
| `VF_DB_ROLE_CONNLIMIT_API_READER` | unset = 16 | `api_reader`'s CONNECTION LIMIT, set after every migrate and by `roles settings`. Unset applies the default and resets a limit raised by hand, so a deployment that raises it carries the setting on EVERY deploy. A whole number from 1; the sum of the five roles' limits (92 with every default) must fit `max_connections` less the reserved connections, or the run fails and no limit changes. The role is the cluster's: size it for every pod that can hold a pool at once (a rollout runs two). A lowered limit refuses new sessions beyond it and ends none that are open |
| `VF_DB_ROLE_CONNLIMIT_API_ACCESS` | unset = 8 | `api_access`'s CONNECTION LIMIT, the same way and in the same all-or-nothing step |
| `VF_DB_ROLE_CONNLIMIT_KEPT` | unset = 4 | `viafrei_kept`'s CONNECTION LIMIT, the same way and in the same all-or-nothing step |
| `VF_DB_ROLE_CONNLIMIT_TRANSLATE` | unset = 4 | `viafrei_translate`'s CONNECTION LIMIT, the same way and in the same all-or-nothing step. The baseline asserts 4: before a NEW database is migrated in a cluster where it was raised, set it back (`alter role viafrei_translate connection limit 4`); the migration then applies the configured value |
| `VF_DB_ROLE_CONNLIMIT_INGESTOR` | unset = 60 | `viafrei_ingestor`'s CONNECTION LIMIT, the same way and in the same all-or-nothing step. Size it for every ingestor process that can hold a pool at once, a replaced one beside its successor included. The baseline asserts 60: before a NEW database is migrated in a cluster where it was raised, set it back (`alter role viafrei_ingestor connection limit 60`); the migration then applies the configured value |
| `VF_DB_ROLE_DIR` | unset (step skipped) | Directory of mounted secret files, one per role, each named exactly like the role (`viafrei_mcp`, …, viafrei-api's `api_reader`, `api_access` and `viafrei_kept`, and the live ingestor's `viafrei_live_ingestor`) and holding its password |
| `VF_DB_BASELINE_DIR` | `/app/db/baseline` | The baseline (`ledger.tsv` and one `NNNN_baseline.sql`); absent means no baseline |
| `VF_DB_MIGRATIONS_DIR` | `/app/db/migrations` | The migrations after the baseline; the image's own by default |
| `VF_DB_ROLES_SQL_DIR` | `/app/db/roles` | The role-password SQL files |
| `VF_DB_PSQL` | `psql` | The `psql` binary (version 16) |
| `VF_DB_READY_PORT` / `VF_DB_HTTP_PORT` | 8080 / 8090 | The two ports; they must differ |
| `VF_DB_BIND` | `0.0.0.0` | Listen address |
| `DB_HOST` | unset (no interface) | The interface's host name. Requests naming another `Host` get 421 |
| `DB_ALLOW_CIDR` | empty (deny all) | Comma-separated CIDRs allowed to reach the interface |
| `DB_TRUSTED_PROXY_CIDR` | empty | Peers whose `X-Forwarded-For` is believed (your ingress or proxy). It must not overlap `DB_ALLOW_CIDR` |
| `DB_OWNER_TOKEN_SHA256` | unset (actions off) | SHA-256 (lower-case hex) of the owner's sign-in token |
| `DB_SESSION_SECRET` | unset | At least 32 characters; signs the session cookie. Set together with the token hash, or not at all |

Generate the owner token and its hash:

```bash
token="$(openssl rand -base64 32)"; printf '%s' "$token" | sha256sum | cut -c1-64
```

Keep the token in a password manager. Only the hash goes into the deployment.

## Readiness, and making the others wait

`/ready` answers `200 READY <head>` only when all of these hold:

- every migration in the image is applied with an equal checksum;
- the boot's partitions ensure succeeded;
- every required role password was applied, or the role step is not configured
  (a password missing for `viafrei_status`, `api_reader`,
  `api_access`, `viafrei_kept` or `viafrei_live_ingestor` is reported as a warning and does not hold readiness back).

In every other case it answers `503 NOT READY: <why>`. A database that a
NEWER image has already migrated stays ready: the extra versions are reported
but do not block.

Every workload that uses the database should wait for it. In Kubernetes, use
an init container:

```yaml
initContainers:
  - name: wait-for-schema
    image: curlimages/curl:8.17.0  # pin by digest
    command: ["sh", "-c", "until curl -fsS http://viafrei-database:8080/ready; do sleep 2; done"]
    securityContext: { runAsNonRoot: true, allowPrivilegeEscalation: false, capabilities: { drop: [ALL] } }
```

In Docker Compose, a service that ends once the schema is ready does the same:

```yaml
services:
  db:
    image: postgis/postgis:16-3.4  # pin by digest
    environment: { POSTGRES_PASSWORD: "${OWNER_PASSWORD:?}" }
    volumes: ["pgdata:/var/lib/postgresql/data"]

  schema:
    image: ghcr.io/mavrovde/viafrei-database:<version>@sha256:<digest>
    platform: linux/amd64
    environment: { DATABASE_URL: "postgresql://postgres:${OWNER_PASSWORD:?}@db:5432/postgres" }
    read_only: true
    tmpfs: [/tmp]
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    depends_on: [db]

  wait-for-schema:
    image: curlimages/curl:8.17.0  # pin by digest
    command: ["sh", "-c", "until curl -fsS http://schema:8080/ready; do sleep 2; done"]
    depends_on: [schema]

  workload:
    image: <your image>
    depends_on:
      wait-for-schema: { condition: service_completed_successfully }

volumes:
  pgdata:
```

Keep the password in an env file outside the repository. Port 8080 is not published: only the services of the network
reach it.

## Example Kubernetes manifest

The values in angle brackets are placeholders.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata: { name: viafrei-database, namespace: <namespace> }
spec:
  replicas: 1                # one: see "Replicas" below
  strategy: { type: Recreate }
  selector: { matchLabels: { app: viafrei-database } }
  template:
    metadata: { labels: { app: viafrei-database } }
    spec:
      automountServiceAccountToken: false
      securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001, seccompProfile: { type: RuntimeDefault } }
      containers:
        - name: viafrei-database
          image: ghcr.io/mavrovde/viafrei-database:<version>@sha256:<digest>
          args: ["serve"]
          ports:
            - { name: ready, containerPort: 8080 }
            - { name: http, containerPort: 8090 }
          env:
            - name: DATABASE_URL
              valueFrom: { secretKeyRef: { name: viafrei-database, key: database-url } }
            - { name: VF_DB_ROLE_DIR, value: /run/secrets/roles }
            - { name: DB_HOST, value: <interface host name> }
            - { name: DB_ALLOW_CIDR, value: "<your address>/32" }
            - { name: DB_TRUSTED_PROXY_CIDR, value: "<ingress pod CIDR>" }
            - name: DB_OWNER_TOKEN_SHA256
              valueFrom: { secretKeyRef: { name: viafrei-database, key: owner-token-sha256 } }
            - name: DB_SESSION_SECRET
              valueFrom: { secretKeyRef: { name: viafrei-database, key: session-secret } }
          livenessProbe: { httpGet: { path: /healthz, port: ready }, periodSeconds: 10 }
          # No readinessProbe on /ready: a long first migration must not get the pod killed
          # or pulled; the other workloads wait on /ready themselves.
          securityContext:
            readOnlyRootFilesystem: true
            allowPrivilegeEscalation: false
            capabilities: { drop: [ALL] }
          resources:
            requests: { cpu: 50m, memory: 96Mi }
            limits: { memory: 256Mi }
          volumeMounts:
            - { name: tmp, mountPath: /tmp }
            - { name: roles, mountPath: /run/secrets/roles, readOnly: true }
      volumes:
        - { name: tmp, emptyDir: { medium: Memory, sizeLimit: 64Mi } }
        - name: roles
          secret: { secretName: viafrei-database-roles, defaultMode: 0400 }
---
apiVersion: v1
kind: Service
metadata: { name: viafrei-database, namespace: <namespace> }
spec:
  selector: { app: viafrei-database }
  ports: [{ name: ready, port: 8080, targetPort: ready }]
---
# The interface gets its own Service, so that only the ingress routes it.
apiVersion: v1
kind: Service
metadata: { name: viafrei-database-http, namespace: <namespace> }
spec:
  selector: { app: viafrei-database }
  ports: [{ name: http, port: 8090, targetPort: http }]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: viafrei-database, namespace: <namespace> }
spec:
  podSelector: { matchLabels: { app: viafrei-database } }
  policyTypes: [Ingress]
  ingress:
    - from: [{ podSelector: {} }]                      # the namespace's workloads: readiness only
      ports: [{ port: 8080 }]
    - from: [{ namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: <ingress namespace> } } }]
      ports: [{ port: 8090 }]                          # the ingress: interface only
```

Route the interface through your ingress with the same allow-list at the
edge, so a refused address never reaches the pod. Never route port 8080.

## Page addresses

`addresses` keeps every address a page once had, so an old link leads to the page or says that it is gone.

- On a database whose closed sites lost their addresses earlier, run `addresses --recover` once and read the counts:
  how many closed sites get an address back, how many are left out for their name, how many are handed over. Then once
  with `--apply`. Do not repeat `--recover` after it succeeded: a second run could give a site another address.
- An address no table names, such as one of a site left out by `--recover`, is answered with 404, not 410.
- A source that lost many addresses within `VF_DB_ADDRESSES_WAIT_DAYS` is held (exit 4) as soon as it loses one more,
  until those days are over. The addresses `--recover` gives back count as lost on the day the site closed. It needs no
  action when the source's reads are whole.
- Exit 75 of a migration or of this job means that one met the other: run it again.

## Unique indexes of a table that is upserted

While PostgreSQL rebuilds a unique index concurrently, an `INSERT ... ON
CONFLICT` on that table can fail with "duplicate key value violates unique
constraint" although the statement resolves the conflict: for a moment there are
two unique indexes, and one session settles its conflict on the first while
another settles it on the second. It takes two sessions that insert the same new
key at the same time. So `reindex` names a bloated unique index and leaves it,
unless `VF_DB_REINDEX_UNIQUE_TABLES` names the table.

- **The timetable's tables** (`stop_times`, `trips`) may be named: their loader
  takes the GTFS write lock, and `reindex` holds it during each rebuild.
- **A table whose key holds the writer's own source** may be named and is written all through the rebuild, when one
  source has one run at a time: two sessions then never insert the same key. `delfi_siri_et_calls_latest` is such a
  table as long as the ingestor alone writes it: `source_feed` is part of its key, a run writes the rows of its own
  source, and the ingestor leases a source to one run. The rebuild waits for the transactions that are open, several
  times; nobody waits for it.
- **Any other table that is upserted** may be named only for a run in which its writer is stopped: stop the writer,
  run `reindex --apply` with the table in both settings, start the writer. Its other indexes need no such pause.

**Before you name a table, ask what the rebuild is worth.** In a table whose rows come and go within a day, a key's
place in the index is filled and emptied again and again, and the index settles at two to three times the size of a
fresh one, whatever its fill factor: one rebuilt is back there after about a day. That space is used again, not lost.
A rebuild pays where rows were deleted for good, or after a day of far more rows than usual.

## The interface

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

**The safe actions.** Signed in, the owner can run **migrate**, **partitions ensure**, **analyze**
and **check** from the page. Nothing drops, truncates or deletes. All four are
idempotent and run one at a time.

## Replicas

Run **one** replica. Migrations would be safe with more (an advisory lock
serialises them), but the interface keeps its sign-in sessions, its
single-use confirmations and its sign-in rate limit in the process: behind a
second replica a confirmation could be used twice, the rate limit would
double, and a sign-out on one replica would not revoke the session on the
other. A restart signs the owner out. `strategy: Recreate` keeps a rollout
from running two at once.

## Checking a deployment

From an address outside the allow-list, `/` on the interface host returns
`403` with an empty body. From an allowed address it returns the page.
Port 8080 is unreachable from outside the cluster. Inside the cluster,
`curl http://viafrei-database:8080/ready` says `READY <head>`.
