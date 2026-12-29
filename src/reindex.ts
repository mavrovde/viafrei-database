/**
 * `reindex [--apply]`: rebuilds the bloated B-tree indexes of the tables named
 * in VF_DB_REINDEX_TABLES, one at a time, with `REINDEX INDEX CONCURRENTLY`:
 * no reader and no writer of the table waits for it. Without --apply it prints
 * what it would do and changes nothing.
 *
 * WHICH. An index is rebuilt when it is at least VF_DB_REINDEX_MIN_MB large and
 * VF_DB_REINDEX_BLOAT_PCT per cent of it or more is bloat: its size against the
 * size a fresh build would have, estimated from its row count, the planner's
 * column widths and its fill factor. Deduplication is not in the estimate, so
 * an index of many equal keys is judged less bloated than it is, never more.
 * A UNIQUE index is rebuilt only for a table VF_DB_REINDEX_UNIQUE_TABLES names:
 * while one is rebuilt concurrently, two sessions that INSERT ... ON CONFLICT
 * the SAME NEW key at the same time can fail with a duplicate key they should have resolved, named
 * after the index or its copy (PostgreSQL warns of it in its notes on INSERT). Name a table there only when no
 * two sessions ever do that: nothing upserts it during the run (its writer is stopped, or, for the
 * timetable's tables, held out by the GTFS write lock), or its key holds the writer's own
 * source and a source has one run at a time. Such a table may be written all through the rebuild: a test does it.
 * Another access method, or a column without statistics, cannot be judged: such
 * an index is named and left alone. The largest gain goes first.
 *
 * WHEN. Never beside a dump (a session of pg_dump, pg_restore or
 * pg_basebackup), a migration (its advisory lock), a load or an import: an open run in ingest_runs or
 * ingestor.runs of a name in VF_DB_REINDEX_YIELD_RUNS, a session holding a
 * write lock on a table in VF_DB_REINDEX_YIELD_TABLES (an import that writes
 * its run only at the end shows there), or anybody holding or waiting for the
 * GTFS write lock, which each rebuild holds itself. All of it is asked before
 * each index and every few seconds during a rebuild; the rebuild gives way.
 * Before an index it waits for all that to end, VF_DB_REINDEX_WAIT_MIN minutes
 * at most; then the index is left for the next run and the next index has its
 * turn, as after a rebuild that gave way. SIGTERM and the time limit of the
 * whole run, VF_DB_REINDEX_MAX_MIN, end the run, a wait too.
 *
 * DISK. A rebuild writes the new index beside the old one, and sorts on disk.
 * It starts only when the file system of VF_DB_REINDEX_DISK_PATH has room for
 * the larger of the index and twice its fresh size, with
 * VF_DB_REINDEX_RESERVE_GB left over. SQL cannot read the free disk, so the
 * path is a directory of the DATABASE's file system that this process sees; it
 * is compared with the server's own mounts (src/disk.ts) and refused when it is
 * on another one.
 *
 * LEFTOVERS. A rebuild that is broken off leaves an INVALID copy,
 * <index>_ccnew or <index>_ccold, which costs writes and stands in the way of
 * the next one. So the index is marked first, in its own comment (PostgreSQL
 * moves the comment along with the name); the mark is taken off, and the former
 * comment put back, when the rebuild is done or its copy removed. A run that
 * was killed leaves the mark, and the next one removes the copy before anything
 * else. The server looks every VF_DB_REINDEX_CLIENT_CHECK_S seconds whether this
 * process is still there and ends the rebuild, and with it the GTFS write lock,
 * when it is not. An invalid index, or one named like a copy, beside an unmarked index is
 * somebody else's: it is named, never touched, and its table is left alone.
 *
 * Exit: 0 done or nothing to do, 1 a step failed or the disk is too full,
 * 2 a setting is missing or names the wrong disk, 4 somebody else's leftover was found, 75 an index was left for
 * the next run: it gave way, was told to stop or ran out of time.
 */
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { assertDatabaseDisk, freeAt } from "./disk.js";
import { MIGRATE_LOCK_KEY } from "./locks.js";
import { GTFS_WRITE_LOCK } from "./reclaim.js";

/** The advisory lock of this command, one run at a time: 'vfreindx' as a bigint. */
export const REINDEX_LOCK_KEY = "8531632323986089080";
export const MARK = "viafrei-db reindex begun";
const MB = 1024 * 1024;
const LOCK_WAIT = "5s";

export type ReindexSettings = {
  /** schema.table, each once. */
  readonly tables: readonly string[];
  /** Those of them nothing upserts during a run: their unique indexes are rebuilt too. */
  readonly uniqueTables: readonly string[];
  readonly clientCheckS: number;
  readonly bloatPct: number;
  readonly minMb: number;
  readonly maxMin: number;
  /** How long one index waits for a dump, a load, an import or a migration to end; 0 = not at all. */
  readonly waitMin: number;
  readonly cleanupMin: number;
  readonly reserveGb: number;
  readonly diskPath: string | null;
  /** Names, `*` for any characters. */
  readonly yieldRuns: readonly string[];
  readonly yieldTables: readonly string[];
};

export type Column = { readonly len: number; readonly align: string; readonly width: number | null; readonly nulls: number | null };

export type Index = {
  readonly schema: string;
  readonly name: string;
  readonly method: string;
  readonly valid: boolean;
  readonly unique: boolean;
  readonly exclusion: boolean;
  readonly rows: number;
  readonly bytes: number;
  readonly fillfactor: number;
  readonly comment: string | null;
  readonly cols: readonly Column[];
};

const ALIGN: Readonly<Record<string, number>> = { c: 1, s: 2, i: 4, d: 8 };
const up = (n: number, to: number): number => Math.ceil(n / to) * to;

/** The bytes a fresh B-tree of these rows takes; null when a column's width is not known. */
export function freshBytes(cols: readonly Column[], rows: number, fillfactor: number): number | null {
  // The index tuple's header, with the null bitmap when a column has nulls.
  let at = cols.some((c) => (c.nulls ?? 0) > 0) ? 16 : 8;
  for (const c of cols) {
    const width = c.len > 0 ? c.len : c.width;
    if (width === null) return null;
    // A short text has a one-byte header and no alignment.
    at = up(at, c.len > 0 ? (ALIGN[c.align] ?? 8) : 1) + width * (1 - (c.nulls ?? 0));
  }
  // A line pointer per tuple; a page less its header and the B-tree's own 16 bytes.
  const perPage = Math.max(1, Math.floor(((8192 - 24 - 16) * fillfactor) / 100 / (up(at, 8) + 4)));
  const leaves = Math.ceil(rows / perPage);
  // The inner pages are about one in a hundred; one page of the index's own.
  return (leaves + Math.ceil(leaves / 100) + 1) * 8192;
}

export type Judged = { readonly rebuild: boolean; readonly fresh: number; readonly pct: number; readonly why: string };

const mb = (n: number): string => `${String(Math.round(n / MB))} MB`;

export function judgeIndex(i: Index, s: Pick<ReindexSettings, "bloatPct" | "minMb">): Judged {
  const no = (why: string): Judged => ({ rebuild: false, fresh: 0, pct: 0, why });
  if (i.bytes < s.minMb * MB) return no(`${mb(i.bytes)}, under the ${String(s.minMb)} MB an index must have`);
  if (i.method !== "btree") return no(`${mb(i.bytes)}, cannot be judged: ${i.method}, not a B-tree`);
  if (i.exclusion) return no(`${mb(i.bytes)}, cannot be rebuilt concurrently: it holds an exclusion constraint`);
  if (i.rows < 0) return no(`${mb(i.bytes)}, cannot be judged: its rows were never counted (ANALYZE the table)`);
  const fresh = freshBytes(i.cols, i.rows, i.fillfactor);
  if (fresh === null) return no(`${mb(i.bytes)}, cannot be judged: a column has no statistics (ANALYZE the table)`);
  const pct = Math.max(0, Math.round((1 - fresh / i.bytes) * 100));
  return { rebuild: pct >= s.bloatPct, fresh, pct, why: `${mb(i.bytes)}, about ${mb(fresh)} fresh, ${String(pct)} % bloat` };
}

const COPY = /_cc(?:new|old)\d*$/;

/** The name PostgreSQL gives a concurrent rebuild's copy: the index's, cut so that name and suffix fit 63 bytes. */
export function isCopyOf(copy: string, index: string): boolean {
  const suffix = COPY.exec(copy)?.[0];
  return suffix !== undefined && copy === index.slice(0, 63 - suffix.length) + suffix;
}

export const isMarked = (i: Pick<Index, "comment">): boolean => i.comment?.startsWith(MARK) === true;
/** The comment the index had before it was marked. */
export function unmarked(comment: string): string | null {
  const nl = comment.indexOf("\n");
  return nl < 0 ? null : comment.slice(nl + 1);
}

export type Sorted = { readonly own: readonly Index[]; readonly foreign: readonly Index[]; readonly rest: readonly Index[] };

/** Our own leftovers (invalid, named after an index that carries our mark), somebody else's, and the indexes proper. */
export function sortIndexes(all: readonly Index[]): Sorted {
  const marked = all.filter((i) => isMarked(i));
  const own = all.filter((i) => !i.valid && marked.some((m) => m.name !== i.name && isCopyOf(i.name, m.name)));
  const foreign = all.filter((i) => !own.includes(i) && (!i.valid || COPY.test(i.name)));
  return { own, foreign, rest: all.filter((i) => !own.includes(i) && !foreign.includes(i)) };
}

/** `a_*` and the like as one anchored regular expression; the names are checked where the settings are read. */
export const patternOf = (names: readonly string[]): string => `^(${names.map((n) => n.replaceAll("*", ".*")).join("|")})$`;

export const INDEXES_SQL = `select n.nspname as schema, x.relname as name, am.amname as method, i.indisvalid as valid, i.indisunique as "unique", i.indisexclusion as exclusion,
       x.reltuples::float8 as rows, pg_relation_size(x.oid)::float8 as bytes, obj_description(x.oid, 'pg_class') as comment,
       coalesce((select o.option_value::integer from pg_options_to_table(x.reloptions) o where o.option_name = 'fillfactor'), 90) as fillfactor,
       (select json_agg(json_build_object('len', a.attlen, 'align', a.attalign, 'width', s.avg_width, 'nulls', s.null_frac) order by a.attnum)
          from pg_attribute a
          left join pg_attribute ta on ta.attrelid = i.indrelid and ta.attnum = i.indkey[a.attnum - 1] and ta.attnum > 0
          left join pg_stats s on s.schemaname = n.nspname and not s.inherited
               and s.tablename = case when ta.attnum is null then x.relname else t.relname end and s.attname = coalesce(ta.attname, a.attname)
         where a.attrelid = x.oid and a.attnum > 0) as cols
  from pg_index i
  join pg_class x on x.oid = i.indexrelid
  join pg_class t on t.oid = i.indrelid
  join pg_namespace n on n.oid = x.relnamespace
  join pg_am am on am.oid = x.relam
 where i.indrelid = $1::oid
 order by x.relname`;

/** Everything a rebuild gives way to; $1 our rebuilding session (0 = none yet), $2 the table, $3 the runs, $4 the tables. */
export const BUSY_SQL = `select 'a dump or restore is running (' || a.application_name || ')' as why
  from pg_stat_activity a where a.application_name in ('pg_dump', 'pg_dumpall', 'pg_restore', 'pg_basebackup')
union all
select 'a migration is running'
  from pg_locks l
 where l.locktype = 'advisory' and l.classid = ${String(BigInt(MIGRATE_LOCK_KEY) >> 32n)} and l.objid = ${String(BigInt(MIGRATE_LOCK_KEY) & 0xffffffffn)} and l.objsubid = 1
   and l.database = (select d.oid from pg_database d where d.datname = current_database())
union all
select 'a run of ' || r.provider || ' is open'
  from public.ingest_runs r where r.finished_at is null and r.started_at > now() - interval '1 day' and r.provider ~ $3
union all
select 'a run of ' || r.source_id || ' is open'
  from ingestor.runs r where r.finished_at is null and r.started_at > now() - interval '1 day' and r.source_id ~ $3
union all
select 'a session is writing ' || c.relname
  from pg_locks l join pg_class c on c.oid = l.relation and c.relkind in ('r', 'p') join pg_stat_activity a on a.pid = l.pid and a.backend_type = 'client backend'
 where l.locktype = 'relation' and l.granted and l.pid <> $1 and l.database = (select d.oid from pg_database d where d.datname = current_database())
   and l.mode in ('RowExclusiveLock', 'ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock') and c.relname ~ $4
union all
select 'a timetable load ' || case when l.granted then 'holds' else 'waits for' end || ' the GTFS write lock'
  from pg_locks l
 where l.locktype = 'advisory' and l.classid = 0 and l.objid = ${String(GTFS_WRITE_LOCK)} and l.objsubid = 1 and l.pid <> $1
   and l.database = (select d.oid from pg_database d where d.datname = current_database())
union all
select 'another index build is running on ' || p.relid::regclass::text
  from pg_stat_progress_create_index p where p.pid <> $1 and p.relid = $2::oid
limit 1`;

export type ReindexOpts = ReindexSettings & {
  readonly apply: boolean;
  /** Live lines for the log; the same lines are in the result. */
  readonly log?: (line: string) => void;
  readonly signal?: AbortSignal;
  readonly pollMs?: number;
  /** Stands in for the file system and the check that it is the database's. */
  readonly free?: (path: string) => Promise<number>;
};
export type ReindexResult = { readonly ok: boolean; readonly lines: readonly string[]; readonly exitCode: number };

type Table = { readonly label: string; readonly oid: string };
/** Why an index is not rebuilt now; `ends`: the run stops with it, else the next index has its turn. */
type Way = { readonly why: string; readonly ends: boolean };
type Candidate = { readonly table: Table; readonly index: Index; readonly judged: Judged };

const q = (i: Pick<Index, "schema" | "name">): string => `${pg.escapeIdentifier(i.schema)}.${pg.escapeIdentifier(i.name)}`;
const label = (i: Pick<Index, "schema" | "name">): string => `${i.schema}.${i.name}`;
const msg = (e: unknown): string => (e as Error).message.slice(0, 300);

const indexesOf = async (c: pg.ClientBase, t: Table): Promise<Index[]> => (await c.query<Index>(INDEXES_SQL, [t.oid])).rows;

/** A connection whose loss is its query's error, not the process's end. */
async function connected(pool: pg.Pool): Promise<pg.PoolClient> {
  const c = await pool.connect();
  c.on("error", () => undefined);
  return c;
}

/** Read anew: the build ends while the loop waits. */
const isOver = (s: AbortSignal): boolean => s.aborted;

const setComment = (c: pg.ClientBase, i: Index, text: string | null): Promise<unknown> => c.query(`comment on index ${q(i)} is ${text === null ? "null" : pg.escapeLiteral(text)}`);

/** Removes our own leftovers of the table and takes the marks off; answers what it removed. A drop that fails leaves the mark for the next run. */
async function recover(c: pg.ClientBase, t: Table, limitMs: number): Promise<string[]> {
  const { own } = sortIndexes(await indexesOf(c, t));
  // The drop waits for whoever uses the table; nobody waits for it.
  await c.query("set lock_timeout = 0");
  await c.query(`set statement_timeout = ${String(limitMs)}`);
  for (const i of own) await c.query(`drop index concurrently if exists ${q(i)}`);
  await c.query(`set lock_timeout = '${LOCK_WAIT}'`);
  for (const i of (await indexesOf(c, t)).filter(isMarked)) await setComment(c, i, unmarked(i.comment ?? ""));
  return own.map((i) => `✓ removed ${label(i)}, ${mb(i.bytes)}: the half-built copy of a rebuild that was broken off`);
}

export async function reindex(pool: pg.Pool, o: ReindexOpts): Promise<ReindexResult> {
  const lines: string[] = [];
  const say = (l: string): void => {
    lines.push(l);
    o.log?.(l);
  };
  const end = (exitCode: number): ReindexResult => ({ ok: exitCode === 0, exitCode, lines });
  if (o.tables.length === 0) {
    say("✗ reindex needs VF_DB_REINDEX_TABLES, the tables whose indexes it looks at");
    return end(2);
  }
  if (o.apply && o.diskPath === null) {
    say("✗ reindex --apply needs VF_DB_REINDEX_DISK_PATH, a directory on the database's file system: without it the free disk is not known");
    return end(2);
  }
  const deadline = performance.now() + o.maxMin * 60_000;
  const cleanupMs = o.cleanupMin * 60_000;
  const runs = patternOf(o.yieldRuns);
  const tables = patternOf(o.yieldTables);
  const c = await connected(pool);
  const busy = async (pid: number, t: Table): Promise<string | null> => (await c.query<{ why: string }>(BUSY_SQL, [pid, t.oid, runs, tables])).rows[0]?.why ?? null;
  const over = (): string | null => (o.signal?.aborted === true ? "it was told to stop" : performance.now() >= deadline ? `its ${String(o.maxMin)} minutes are over` : null);
  /** Waits until nothing is in the way of the table; null then. */
  const clear = async (t: Table, before: string): Promise<Way | null> => {
    const until = performance.now() + o.waitMin * 60_000;
    for (let said = false; ; said = true) {
      const end = over();
      if (end !== null) return { why: end, ends: true };
      const why = await busy(0, t);
      if (why === null) return null;
      const left = Math.min(until, deadline) - performance.now();
      if (performance.now() >= until) return { why, ends: false };
      if (!said) say(`· ${before} waits, ${String(o.waitMin)} min at most: ${why}`);
      // Settled either way: a stop wakes it.
      await Promise.allSettled([sleep(Math.max(1, Math.min(o.pollMs ?? 10_000, left)), undefined, { ...(o.signal === undefined ? {} : { signal: o.signal }) })]);
    }
  };

  let failures = 0;
  let foreign = 0;
  let left = 0;

  /** One index; null when it was rebuilt, else why not. A build's own error is thrown once the copy is gone. */
  const rebuild = async ({ table, index }: Candidate): Promise<Way | null> => {
    const w = await connected(pool);
    let why: string | null = null;
    let failed: unknown = null;
    let dropped = false;
    // Its connection is cut, never given back: the GTFS write lock and a cancel that came late die with it.
    const drop = (): void => {
      if (!dropped) w.release(true);
      dropped = true;
    };
    try {
      // Before the lock is taken: a server that is not told of our death would keep both the build and the lock.
      await w.query(`set client_connection_check_interval = '${String(o.clientCheckS)}s'`);
      const own = (await w.query<{ pid: number; locked: boolean }>(`select pg_backend_pid() as pid, pg_try_advisory_lock(${String(GTFS_WRITE_LOCK)}) as locked`)).rows[0];
      if (own?.locked !== true) return { why: "a timetable load holds the GTFS write lock", ends: false };
      await w.query(`set lock_timeout = '${LOCK_WAIT}'`);
      await setComment(w, index, `${MARK} ${new Date().toISOString()}${index.comment === null ? "" : `\n${index.comment}`}`);
      // A load that waits for the GTFS write lock holds a snapshot, and the rebuild waits for old snapshots: a deadlock,
      // which would end whichever of the two looks first. This session looks first, so it is never the load.
      await w.query("set deadlock_timeout = '10ms'");
      // Its waits are for other transactions to end; nobody waits for them, and the time limit ends them.
      await w.query("set lock_timeout = 0");
      const rest = Math.max(1, Math.round(deadline - performance.now()));
      await w.query(`set statement_timeout = ${String(rest)}`);
      const ended = new AbortController();
      const run = w.query(`reindex index concurrently ${q(index)}`).then(
        () => null,
        (e: unknown) => e,
      ).finally(() => ended.abort());
      const wake = AbortSignal.any([ended.signal, ...(o.signal === undefined ? [] : [o.signal])]);
      while (!isOver(ended.signal) && why === null) {
        // Settled either way: the time is up, or the rebuild's end or a stop woke it.
        await Promise.allSettled([sleep(o.pollMs ?? 10_000, undefined, { signal: wake })]);
        if (isOver(ended.signal)) break;
        why = o.signal?.aborted === true ? "it was told to stop" : await busy(own.pid, table).catch((e: unknown) => `the check for a dump, a load or an import failed (${msg(e)})`);
        // When the cancel cannot be sent, the rebuild's connection is cut: the server sees that within clientCheckS and
        // ends the rebuild, long before the time limit would.
        if (why !== null) await c.query("select pg_cancel_backend($1)", [own.pid]).catch(drop);
      }
      failed = await run;
      if (failed === null) why = null;
      else if (why === null && (failed as { code?: string }).code === "40P01") why = "a load came to wait for the GTFS write lock";
      else if (why === null && performance.now() >= deadline) why = `its ${String(o.maxMin)} minutes are over`;
    } finally {
      drop();
    }
    try {
      for (const l of await recover(c, table, cleanupMs)) say(l);
    } catch (e) {
      failures++;
      say(`✗ ${label(index)}: the clean-up after it did not end (${msg(e)}); its mark stays, and the next run removes what is left before anything else`);
      return { why: why ?? "a clean-up is open", ends: true };
    }
    if (failed !== null && why === null) throw failed as Error;
    return why === null ? null : { why, ends: over() !== null };
  };

  try {
    if (o.apply && (await c.query<{ ok: boolean }>("select pg_try_advisory_lock($1::bigint) as ok", [REINDEX_LOCK_KEY])).rows[0]?.ok !== true) {
      say("✗ another reindex is running against this database: nothing rebuilt");
      return end(75);
    }
    if (o.apply && o.signal?.aborted === true) {
      say("⚠ reindex stops before it began: it was told to stop");
      return end(75);
    }
    if (o.apply && o.diskPath !== null && o.free === undefined) {
      try {
        await assertDatabaseDisk(c, o.diskPath);
      } catch (e) {
        say(`✗ VF_DB_REINDEX_DISK_PATH does not show the database's disk: ${msg(e)}; nothing rebuilt`);
        return end(2);
      }
    }
    const candidates: Candidate[] = [];
    for (const name of o.tables) {
      const [schema = "", relation = ""] = name.split(".");
      const found = (await c.query<{ oid: string; kind: string }>("select c.oid::text as oid, c.relkind as kind from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relname = $2", [schema, relation])).rows[0];
      if (found === undefined || !["r", "m"].includes(found.kind)) {
        failures++;
        say(`✗ ${name}: ${found === undefined ? "no such table" : "not an ordinary table; name its partitions instead"}`);
        continue;
      }
      const table = { label: name, oid: found.oid };
      if (o.apply) {
        const way = await clear(table, name);
        if (way?.ends === true) {
          say(`⚠ reindex stops before ${name}: ${way.why}`);
          return end(75);
        }
        if (way !== null) {
          left++;
          say(`⚠ ${name} is left for the next run: ${way.why}`);
          continue;
        }
        for (const l of await recover(c, table, cleanupMs)) say(l);
      }
      const sorted = sortIndexes(await indexesOf(c, table));
      for (const i of sorted.own) say(`· would remove ${label(i)}, ${mb(i.bytes)}: the half-built copy of a rebuild that was broken off`);
      if (sorted.foreign.length > 0) {
        foreign += sorted.foreign.length;
        for (const i of sorted.foreign) say(`⚠ ${label(i)}, ${mb(i.bytes)}: ${i.valid ? "named like the copy of a rebuild" : "invalid"} and not left by this command; not touched, ${name} is left alone until somebody has looked`);
        continue;
      }
      for (const index of sorted.rest) {
        const judged = judgeIndex(index, o);
        if (judged.rebuild && index.unique && !o.uniqueTables.includes(name)) say(`– ${label(index)}: ${judged.why}; unique, so not rebuilt while the table may be upserted (VF_DB_REINDEX_UNIQUE_TABLES)`);
        else if (judged.rebuild) candidates.push({ table, index, judged });
        else say(`– ${label(index)}: ${judged.why}`);
      }
    }
    candidates.sort((a, b) => b.index.bytes - b.judged.fresh - (a.index.bytes - a.judged.fresh));
    let rebuilt = 0;
    for (const k of candidates) {
      const name = label(k.index);
      let gave: Way | null = null;
      if (!o.apply || o.diskPath === null) {
        say(`· would rebuild ${name}: ${k.judged.why}`);
        continue;
      }
      try {
        gave = await clear(k.table, name);
        if (gave === null) {
          const need = Math.max(k.index.bytes, 2 * k.judged.fresh) + o.reserveGb * 1024 * MB;
          const free = await (o.free ?? freeAt)(o.diskPath);
          if (free < need) {
            failures++;
            say(`✗ ${name}: not rebuilt, ${mb(free)} of disk free and ${mb(need)} needed (${k.judged.why})`);
            continue;
          }
          say(`· rebuilding ${name}: ${k.judged.why}`);
          const t0 = performance.now();
          gave = await rebuild(k);
          if (gave === null) {
            rebuilt++;
            const now = (await indexesOf(c, k.table)).find((i) => i.name === k.index.name);
            say(`✓ rebuilt ${name}: ${mb(k.index.bytes)} before, ${mb(now?.bytes ?? 0)} after, in ${String(Math.round((performance.now() - t0) / 1000))} s`);
          }
        }
      } catch (e) {
        failures++;
        say(`✗ ${name}: ${msg(e)}`);
      }
      if (gave !== null) {
        left++;
        say(gave.ends ? `⚠ reindex stops at ${name}: ${gave.why}` : `⚠ ${name} is left for the next run: ${gave.why}`);
        if (gave.ends) break;
      }
    }
    const marks = failures > 0 ? "✗" : foreign > 0 || left > 0 ? "⚠" : "✓";
    say(`${marks} reindex: ${String(o.apply ? rebuilt : candidates.length)} of ${String(candidates.length)} bloated index(es) ${o.apply ? "rebuilt" : "to rebuild"}, ${String(failures)} failed, ${String(foreign)} foreign leftover(s)${left > 0 ? `, ${String(left)} left for the next run` : ""}${o.apply ? "" : " (dry run: nothing changed; --apply to act)"}`);
    return end(failures > 0 ? 1 : foreign > 0 ? 4 : left > 0 ? 75 : 0);
  } finally {
    c.release(true);
  }
}
