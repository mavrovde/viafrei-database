/**
 * `partitions retain [--apply]`: the database's half of the tick retention,
 * driven by partition_retention (0296, 0305) and nothing else: the daily ticks
 * of every schema it names. A table without a row there is never looked at (the
 * hourly jam table is one).
 *
 * A day partition is `<table>_YYYYMMDD` whose range is exactly that UTC day;
 * anything else under a parent is reported by name and never touched.
 *
 * road_event_ticks keeps its days longer where the config of a source asks for it: the longest changes.keep_h in the
 * facts of the enabled sources, in whole days, when that is more than keep_days (0440).
 *
 * Past its window a day goes, whatever it holds and whether or not a dump of it was ever recorded: no tick is
 * archived (decided 29 December 2026). The window is keep_days, and the archive flag of the table's row only says
 * how it is counted and detached, both as before:
 *
 *   archive = false: older than keep_days whole days before today on the BERLIN calendar (keep 1 = today and
 *     yesterday stay). Detached CONCURRENTLY (SHARE UPDATE EXCLUSIVE on the parent: no reader or writer waits), a
 *     pending detach of the parent finalized first, then dropped. A standalone `<table>_YYYYMMDD` past its window (a
 *     detach whose drop failed) is dropped too.
 *   archive = true: keep_days or more UTC days old. Detached and dropped in one transaction, so a crash leaves the
 *     day as it was, for the next run.
 *
 * Never dropped: today's day or a later one, whatever the policy says; an empty day inside the partition maker's three
 * days back (the maker would make it again); a day of a table without a policy. One run drops VF_DB_RETAIN_MAX_DAYS
 * days at most, the oldest first, and names the number it left.
 *
 * partition_archives, the ledger of the platform's former cold store, is not asked. While that store still runs, a day
 * may be dropped before its dump, never during it: pg_dump holds ACCESS SHARE on the day until it ends and a drop needs
 * ACCESS EXCLUSIVE. So that readers do not queue behind that wait, a day a dump is reading is named and left for the
 * next run before any lock is asked for. A ledger row of a dropped day is stamped dropped_at, as before.
 *
 * This command is the ONLY dropper of a tick partition. Without --apply nothing changes and the plan is printed.
 *
 * A lock that is waited for blocks every later reader of the table behind it, so
 * each wait has a limit (VF_DB_RETAIN_LOCK_TIMEOUT_MS). The locks on the table and
 * on its day are taken by statements of their own, and the line of each day dropped
 * says how long its drop waited for those. The detach and the drop can wait for one
 * more, a table the day has a foreign key to (fuel_products for fuel_prices), and
 * the archive row's lock can be waited for too: the same limit holds, but these
 * waits are not in the logged time and their timeout names no lock. A day whose lock was not given in time stays and is dropped
 * by the next run.
 *
 * Exit: 0 done, 1 a step failed (the others still ran).
 */
import pg from "pg";

export const PARTITION_RE = /^[a-z][a-z0-9_]*_(\d{4})(\d{2})(\d{2})$/;
/** ensure_daily_partitions' default days back (0043): a day it re-creates empty. */
export const MAKER_DAYS_BACK = 3;
/** How long a concurrent detach waits for its lock, per phase. */
export const DETACH_WAIT_MS = 60_000;
/** How long a drop (and an archived day's plain detach) waits for a lock, unless VF_DB_RETAIN_LOCK_TIMEOUT_MS says otherwise. */
export const DROP_LOCK_TIMEOUT_MS = 3_000;
/** How many days one run drops at most, unless VF_DB_RETAIN_MAX_DAYS says otherwise: about twice what one day's turn brings. */
export const RETAIN_MAX_DAYS = 60;

export type Retained = {
  readonly schema: string;
  readonly parent: string;
  readonly partition: string;
  readonly keepDays: number;
  readonly archive: boolean;
  readonly lo: Date | null;
  readonly hi: Date | null;
  readonly pending: boolean;
  readonly hasRow: boolean;
};

export type Leftover = { readonly schema: string; readonly table: string; readonly relation: string; readonly keepDays: number };

export type Step =
  | { readonly kind: "drop-unarchived"; readonly r: Retained; readonly day: string }
  | { readonly kind: "drop-archived"; readonly r: Retained; readonly day: string }
  | { readonly kind: "drop-leftover"; readonly l: Leftover; readonly day: string };

export type RetainPlan = {
  readonly steps: readonly Step[];
  readonly kept: number;
  readonly lines: readonly string[];
  /** Days past their window beyond the run's limit. */
  readonly left: number;
};

const DAY_MS = 86_400_000;

export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  return utcDay(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS));
}

export function berlinDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** `<table>_YYYYMMDD` → `YYYY-MM-DD`, or null when the name is none or spells no date. */
export function dayOf(name: string): string | null {
  const m = PARTITION_RE.exec(name);
  if (m === null) return null;
  const day = `${m[1] ?? ""}-${m[2] ?? ""}-${m[3] ?? ""}`;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) && utcDay(new Date(t)) === day ? day : null;
}

/** The newest day a no-archive table may drop: Berlin today less keep + 1. */
export const noArchiveCutoff = (now: Date, keep: number): string => addDays(berlinDay(now), -(keep + 1));
/** The newest day an archived table may drop: UTC today less keep. */
export const archiveCutoff = (now: Date, keep: number): string => addDays(utcDay(now), -keep);

/** A relation as the lines name it: schema public's by its name alone. */
const shown = (schema: string, name: string): string => (schema === "public" ? name : `${schema}.${name}`);

/** The plan: pure, so every rule is a unit test. */
export function planRetain(parts: readonly Retained[], leftovers: readonly Leftover[], now: Date, maxDays = RETAIN_MAX_DAYS): RetainPlan {
  const steps: Step[] = [];
  const lines: string[] = [];
  let kept = 0;
  const today = utcDay(now);
  const band = addDays(today, -MAKER_DAYS_BACK);
  for (const r of parts) {
    const name = shown(r.schema, r.partition);
    const day = dayOf(r.partition);
    if (day === null || r.lo === null || r.hi === null || r.lo.getTime() !== Date.parse(`${day}T00:00:00Z`) || r.hi.getTime() - r.lo.getTime() !== DAY_MS) {
      lines.push(`– ${name}: not a <table>_YYYYMMDD partition of exactly that UTC day; not touched`);
      continue;
    }
    const cutoff = r.archive ? archiveCutoff(now, r.keepDays) : noArchiveCutoff(now, r.keepDays);
    if (day >= today || day > cutoff || (day >= band && !r.hasRow)) kept++;
    else steps.push({ kind: r.archive ? "drop-archived" : "drop-unarchived", r, day });
  }
  for (const l of leftovers) {
    const day = dayOf(l.relation);
    if (day !== null && day < today && day <= noArchiveCutoff(now, l.keepDays)) steps.push({ kind: "drop-leftover", l, day });
  }
  const oldest = new Set([...steps].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)).slice(0, maxDays));
  return { steps: steps.filter((x) => oldest.has(x)), kept, lines, left: steps.length - oldest.size };
}

/** The days a table is kept: keep_days, or more for the changes of messages where the facts of an enabled source say so (0440). */
const KEEP_DAYS = `case when r.schema_name = 'public' and r.table_name = 'road_event_ticks'
            then greatest(r.keep_days, (select ceil(max((f.facts #>> '{changes,keep_h}')::numeric) / 24)::integer
                                          from public.source_facts f where f.facts -> 'enabled' = 'true'))
            else r.keep_days end as "keepDays"`;

/** pg_get_expr renders bounds in the session's TimeZone; the cast reads them back as instants. */
export const SCAN_SQL = `select r.schema_name as schema, c.relname as parent, p.relname as partition, ${KEEP_DAYS}, r.archive,
       (regexp_match(pg_get_expr(p.relpartbound, p.oid), $1::text))[1]::timestamptz as lo,
       (regexp_match(pg_get_expr(p.relpartbound, p.oid), $1::text))[2]::timestamptz as hi,
       h.inhdetachpending as pending,
       exists (select 1 from pg_class x where x.oid = p.oid and x.reltuples > 0) as "hasRow"
  from public.partition_retention r
  join pg_class c on c.relname = r.table_name and c.relkind = 'p'
  join pg_namespace n on n.oid = c.relnamespace and n.nspname = r.schema_name
  join pg_inherits h on h.inhparent = c.oid
  join pg_class p on p.oid = h.inhrelid
 order by r.schema_name <> 'public', r.schema_name, c.relname, p.relname`;

export const BOUNDS_RE = String.raw`FOR VALUES FROM \('([^']+)'\) TO \('([^']+)'\)`;

export const LEFTOVER_SQL = `select r.schema_name as schema, r.table_name as table, c.relname as relation, ${KEEP_DAYS}
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join public.partition_retention r on r.schema_name = n.nspname and not r.archive
       and c.relname = r.table_name || '_' || right(c.relname, 8)
 where c.relkind = 'r' and not c.relispartition
   and c.relname ~ '_[0-9]{8}$'
   and not exists (select 1 from pg_inherits h where h.inhrelid = c.oid or h.inhparent = c.oid)
 order by r.schema_name <> 'public', r.schema_name, c.relname`;

/** A catalogue name, quoted: names reach SQL only from pg_class, and are quoted all the same. */
const ident = (schema: string, name: string): string => `${pg.escapeIdentifier(schema)}.${pg.escapeIdentifier(name)}`;

export async function scan(c: pg.ClientBase): Promise<{ parts: Retained[]; leftovers: Leftover[] }> {
  // The real row test for a day with no statistics: reltuples is -1 or 0 until analysed.
  const parts = (await c.query<Retained>(SCAN_SQL, [BOUNDS_RE])).rows;
  const out: Retained[] = [];
  for (const p of parts) out.push(p.hasRow ? p : { ...p, hasRow: (await c.query(`select 1 from ${ident(p.schema, p.partition)} limit 1`)).rows.length > 0 });
  return { parts: out, leftovers: (await c.query<Leftover>(LEFTOVER_SQL)).rows };
}

const STAMP = `update public.partition_archives set dropped_at = now()
  where table_name = $1 and day = $2::date and (dropped_at is null or restored_at >= dropped_at)`;

/** The dumps that read the day now: each holds ACCESS SHARE on it until it ends. */
export const DUMPING_SQL = `select 1 from pg_catalog.pg_locks l join pg_catalog.pg_stat_activity a on a.pid = l.pid
  where l.locktype = 'relation' and l.database = (select d.oid from pg_catalog.pg_database d where d.datname = current_database())
    and l.relation = $1::regclass and a.application_name = 'pg_dump' limit 1`;

/** Drops the day and stamps it; answers how long it waited for the locks on the table and its day, in ms. A wait inside the detach, the drop or the archive row's stamp (a foreign key's table, the row itself) is not in it. */
export async function dropStamped(pool: pg.Pool, relation: string, table: string, day: string, archived: boolean, lockTimeoutMs = DROP_LOCK_TIMEOUT_MS, schema = "public"): Promise<number> {
  const c = await pool.connect();
  let waited = 0;
  // ONLY: a lock on a partitioned table without it goes down to every partition.
  const lock = async (name: string, mode: "share" | "access exclusive"): Promise<void> => {
    const t0 = performance.now();
    try {
      await c.query(`lock table only ${ident(schema, name)} in ${mode} mode`);
    } catch (e) {
      if ((e as { code?: string }).code !== "55P03") throw e;
      throw new Error(`${(e as Error).message}: no ${mode} lock on ${name} within ${String(lockTimeoutMs)} ms`, { cause: e });
    }
    waited += performance.now() - t0;
  };
  try {
    await c.query("begin");
    await c.query(`set local lock_timeout = ${String(lockTimeoutMs)}`);
    if (archived) {
      await lock(table, "access exclusive");
      await lock(relation, "access exclusive");
      await c.query(`alter table ${ident(schema, table)} detach partition ${ident(schema, relation)}`);
    } else await lock(relation, "access exclusive");
    await c.query(`drop table ${ident(schema, relation)}`);
    if (schema === "public") await c.query(STAMP, [table, day]);
    await c.query("commit");
    return Math.round(waited);
  } catch (e) {
    await c.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** The concurrent detach, outside a transaction, on a connection destroyed afterwards so its timeouts die with it. */
async function detachConcurrently(pool: pg.Pool, schema: string, table: string, partition: string, waitMs: number): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query(`set lock_timeout = ${String(waitMs)}`);
    await c.query(`set statement_timeout = ${String(2 * waitMs + 10_000)}`);
    const p = await c.query<{ rel: string; pending: boolean }>(
      `select k.relname as rel, h.inhdetachpending as pending from pg_inherits h join pg_class k on k.oid = h.inhrelid
        where h.inhparent = $1::regclass and (h.inhdetachpending or h.inhrelid = $2::regclass)`,
      [ident(schema, table), ident(schema, partition)],
    );
    for (const s of p.rows.filter((x) => x.pending && x.rel !== partition)) await c.query(`alter table ${ident(schema, table)} detach partition ${ident(schema, s.rel)} finalize`);
    const own = p.rows.find((x) => x.rel === partition);
    if (own !== undefined) await c.query(`alter table ${ident(schema, table)} detach partition ${ident(schema, partition)} ${own.pending ? "finalize" : "concurrently"}`);
  } finally {
    c.release(true);
  }
}

export type RetainResult = { readonly ok: boolean; readonly lines: readonly string[]; readonly exitCode: number };

export async function retain(pool: pg.Pool, opts: { readonly apply: boolean; readonly now?: Date; readonly detachWaitMs?: number; readonly dropLockMs?: number; readonly maxDays?: number }): Promise<RetainResult> {
  const now = opts.now ?? new Date();
  const c = await pool.connect();
  let found: { parts: Retained[]; leftovers: Leftover[] };
  try {
    await c.query("set timezone = 'UTC'");
    found = await scan(c);
  } finally {
    c.release(true);
  }
  if (!found.parts.some((p) => p.schema === "public")) return { ok: false, exitCode: 1, lines: ["✗ partition_retention reaches no day partition of schema public — a retain over nothing is not a pass"] };
  const plan = planRetain(found.parts, found.leftovers, now, opts.maxDays);
  const lines = [...plan.lines];
  let failed = 0;
  let dumping = 0;
  for (const s of plan.steps) {
    const relation = s.kind === "drop-leftover" ? s.l.relation : s.r.partition;
    const { schema } = s.kind === "drop-leftover" ? s.l : s.r;
    const name = shown(schema, relation);
    const what = s.kind === "drop-leftover" ? "detached leftover" : `past its ${String(s.r.keepDays)} days`;
    if (!opts.apply) {
      lines.push(`· would drop ${name} (${what})`);
      continue;
    }
    const parent = s.kind === "drop-leftover" ? s.l.table : s.r.parent;
    try {
      if ((await pool.query(DUMPING_SQL, [ident(schema, relation)])).rows.length > 0) {
        dumping++;
        lines.push(`– ${name}: a dump is reading it; left for the next run`);
        continue;
      }
      let detached = "";
      if (s.kind === "drop-unarchived") {
        // The concurrent detach waits for older transactions, and no reader or writer waits for it: a time of its own, not a lock wait.
        const t0 = performance.now();
        await detachConcurrently(pool, schema, parent, relation, opts.detachWaitMs ?? DETACH_WAIT_MS);
        detached = `, detached concurrently in ${String(Math.round(performance.now() - t0))} ms`;
      }
      const waited = await dropStamped(pool, relation, parent, s.day, s.kind === "drop-archived", opts.dropLockMs, schema);
      lines.push(`✓ dropped ${name} (${what})${detached}, waited ${String(waited)} ms for the locks on the table and its day`);
    } catch (e) {
      failed++;
      lines.push(`✗ ${name}: ${(e as Error).message.slice(0, 300)}`);
    }
  }
  const verb = opts.apply ? "dropped" : "to drop";
  lines.push(`${failed > 0 ? "✗" : "✓"} partitions retain: ${String(plan.steps.length - failed - dumping)} ${verb}, ${String(failed)} failed, ${String(plan.kept)} kept, ${String(plan.left + dumping)} left for the next run${opts.apply ? "" : " (dry run: nothing changed; --apply to act)"}`);
  const exitCode = failed > 0 ? 1 : 0;
  return { ok: exitCode === 0, lines, exitCode };
}
