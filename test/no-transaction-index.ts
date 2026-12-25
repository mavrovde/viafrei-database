/**
 * What the DB tests of a `-- no-transaction:` index migration share (0317,
 * 0318): a database of their own migrated to head, with a service to migrate
 * it again; and the re-application of one file with its ledger row deleted,
 * production's case when the index was built by hand first.
 */
import { afterAll, beforeAll, expect } from "vitest";
import { loadConfig } from "../src/config.js";
import { DatabaseService } from "../src/service.js";
import { DomainDb, endPool } from "./domain-db.js";

/** Registers the suite's beforeAll/afterAll: a migrated database `t`, and `service()` to migrate it again. Call inside a describe. */
export function migratedSuite(url: string, suffix: string): { t: DomainDb; service: () => DatabaseService } {
  const t = new DomainDb(url, suffix);
  let svc: DatabaseService | undefined;

  beforeAll(async () => {
    await t.make([]);
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    svc = new DatabaseService({ config: loadConfig({ DATABASE_URL: t.url, DB_MIGRATE_LOCK_PAUSE_S: "1" }, "serve"), log });
  }, 900_000);

  afterAll(async () => {
    const s = svc;
    if (s !== undefined) await endPool(s.pool, () => s.close());
    await t.drop();
  });

  return {
    t,
    service: () => {
      if (svc === undefined) throw new Error("no service");
      return svc;
    },
  };
}

/** Deletes `file`'s ledger row and migrates: the run succeeds, applies that file alone, and applies it outside a transaction. */
export async function reapply(t: DomainDb, svc: DatabaseService, file: string): Promise<void> {
  const version = Number(file.slice(0, 4));
  await t.pool.query("delete from schema_migrations where version = $1", [version]);
  const run = await svc.migrate("cli");
  expect(run.ok, run.lines.join("\n")).toBe(true);
  const applying = run.lines.filter((l) => l.startsWith("applying"));
  expect(applying.map((l) => l.split(" ")[1])).toEqual([file]);
  expect(applying[0]).toMatch(/\(no transaction — see the file's -- no-transaction: note\)$/);
}

/**
 * The re-run of a `-- no-transaction:` index file: it keeps the index (same oid); and when a concurrent build that
 * failed part-way left an INVALID index of the name (`plant` inserts the row `failsOn` divides by zero on, `unplant`
 * removes it), it builds it again, valid, as `indexRow` reads it.
 */
export async function reapplyKeepsAndRebuildsInvalid(
  t: DomainDb,
  svc: DatabaseService,
  file: string,
  o: { index: string; table: string; plant: string; failsOn: string; unplant: string; indexRow: () => Promise<unknown[]>; def: string },
): Promise<void> {
  const oid = async (): Promise<number> => (await t.pool.query<{ o: number }>("select $1::regclass::oid o", [`public.${o.index}`])).rows[0]!.o;
  const first = await oid();
  await reapply(t, svc, file);
  expect(await oid()).toBe(first);
  await t.pool.query(`drop index public.${o.index}`);
  await t.pool.query(o.plant);
  await expect(t.pool.query(`create index concurrently ${o.index} on public.${o.table} ((1 / (case when ${o.failsOn} then 0 else 1 end)))`)).rejects.toThrow(/division by zero/);
  expect((await t.pool.query("select 1 from pg_index where indexrelid = to_regclass($1) and not indisvalid", [`public.${o.index}`])).rowCount).toBe(1);
  await reapply(t, svc, file);
  expect(await o.indexRow()).toEqual([{ def: o.def, valid: true }]);
  await t.pool.query(o.unplant);
}

/** The re-run of a `-- no-transaction:` index file builds its index again where one of its name has another definition (`other` creates it), or its own and INVALID. */
export async function reapplyRebuildsAnother(
  t: DomainDb,
  svc: DatabaseService,
  file: string,
  o: { index: string; other: string; indexRow: () => Promise<unknown[]>; def: string },
): Promise<void> {
  const atHead = [{ def: o.def, valid: true }];
  await t.pool.query(`drop index public.${o.index}`);
  await t.pool.query(o.other);
  await reapply(t, svc, file);
  expect(await o.indexRow()).toEqual(atHead);
  await t.pool.query("update pg_index set indisvalid = false where indexrelid = $1::regclass", [`public.${o.index}`]);
  await reapply(t, svc, file);
  expect(await o.indexRow()).toEqual(atHead);
}

/**
 * Waits until no snapshot can still miss the rows transaction `xid` wrote (#149). VACUUM marks a page all-visible
 * only when each row's inserter is older than the oldest snapshot of the database, and it does not wait for one.
 * Here the only other backends of a suite's database are autovacuum workers, which visit a freshly migrated database
 * and the tables just written; one that took its snapshot while the insert ran holds such a snapshot for as long as
 * it works. The pages then stay not all-visible, relallvisible stays below relpages, and the planner prices an
 * index-only scan with a heap fetch per row and takes another path. A transaction older than `xid` still running
 * anywhere counts too: the next snapshot here would take it as its xmin.
 */
export async function noSnapshotMisses(t: DomainDb, xid: string): Promise<void> {
  const holders = async (): Promise<Record<string, unknown>[]> =>
    (
      await t.pool.query<Record<string, unknown>>(
        `select pid, datname, backend_type, backend_xid::text xid, backend_xmin::text xmin, left(query, 80) query from pg_stat_activity
         where pid <> pg_backend_pid()
           and ((backend_xid is not null and age(backend_xid) >= age($1::xid))
             or (datname = current_database() and backend_xmin is not null and age(backend_xmin) >= age($1::xid)))`,
        [xid],
      )
    ).rows;
  for (const until = Date.now() + 60_000; Date.now() < until; await new Promise((r) => setTimeout(r, 50))) {
    if ((await holders()).length === 0) return;
  }
  expect.fail(`a snapshot older than the rows' transaction ${xid} was still held after 60 s: ${JSON.stringify(await holders())}`);
}

/** Each named index's definition and validity, `{ n, d, v }` by name: what a migration's index list is held to. */
export async function indexRowsOf(t: DomainDb, names: readonly string[]): Promise<unknown[]> {
  return (
    await t.pool.query<Record<string, unknown>>(
      `select n, pg_get_indexdef(x.indexrelid) d, x.indisvalid v from unnest($1::text[]) n join pg_index x on x.indexrelid = to_regclass(n) order by 1`,
      [names],
    )
  ).rows;
}

/** One read an index migration serves: its seed, its prepared statement and execution, its rows, the plan it must and must not show, how to drop the index, and the clean-up. */
export type IndexedRead = {
  readonly seed: () => Promise<void>;
  readonly prepare: string;
  readonly exec: string;
  readonly rows: number;
  readonly index: RegExp;
  readonly seq: RegExp;
  readonly drop: string;
  readonly clean: string;
  /** What the plan shows with the index dropped; without it, only that the index is gone from the plan. */
  readonly without?: RegExp;
};

/**
 * The read takes its index under the custom and the generic plan, with no sequential read, the same rows under both;
 * and with the index dropped (rolled back) it plans without it and answers the same rows.
 */
export async function takesItsIndex(t: DomainDb, r: IndexedRead): Promise<void> {
  await r.seed();
  const c = await t.pool.connect();
  const planOf = async (): Promise<string> => (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) ${r.exec}`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
  try {
    await c.query(r.prepare);
    const rows = (await c.query(r.exec)).rows;
    expect(rows).toHaveLength(r.rows);
    for (const mode of ["force_custom_plan", "force_generic_plan"]) {
      await c.query(`set plan_cache_mode = ${mode}`);
      const plan = await planOf();
      expect(plan, `${mode}, the whole plan:\n${plan}`).toMatch(r.index);
      expect(plan, `${mode}, the whole plan:\n${plan}`).not.toMatch(r.seq);
      expect((await c.query(r.exec)).rows, mode).toEqual(rows);
    }
    await c.query("reset plan_cache_mode");
    await c.query("begin");
    await c.query(r.drop);
    const without = await planOf();
    if (r.without === undefined) expect(without, `without the index:\n${without}`).not.toMatch(r.index);
    else expect(without, `without the index:\n${without}`).toMatch(r.without);
    expect((await c.query(r.exec)).rows).toEqual(rows);
    await c.query("rollback");
  } finally {
    await c.query("rollback").catch(() => undefined);
    await c.query("reset plan_cache_mode");
    await c.query("deallocate all");
    c.release();
  }
  await t.pool.query(r.clean);
}
