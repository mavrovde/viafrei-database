/**
 * 0359: stops.search_fold, contract_search_fold(name) stored (viafrei-api #210, #211, #213).
 *
 *  - stops_search_fold sets it on insert, on an update of name, and puts back a write of search_fold alone;
 *    an update of another column leaves it alone;
 *  - stops_search_fold_fill stores the fold where it differs, every chunk, the last one included, and writes no
 *    row twice; a batch below 1 is refused;
 *  - stops_search_fold_trgm is a valid partial trigram index the substring match uses;
 *  - api_reader reads the column (table-level grant); PUBLIC cannot run the fill;
 *  - run again over its own result, the file is a no-op; an INVALID index of its name is built again.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { DatabaseService } from "../src/service.js";
import { DomainDb, endPool } from "./domain-db.js";
import { one, requireDb, rows, url } from "./schema-db.js";

requireDb("0359 stops search fold");

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
const PT = "st_setsrid(st_makepoint(9.18, 48.78), 4326)::geography";

describe.skipIf(url === undefined)("0359 stops search fold", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "searchfold0359");

  beforeAll(async () => {
    await t.make([]);
  }, 900_000);

  afterAll(async () => {
    await t.drop();
  });

  it("stores contract_search_fold(name) on insert and on a name update, puts a search_fold write back, and ignores other columns", async () => {
    await t.planted(async (c) => {
      await c.query(`insert into public.stops (gtfs_feed_key, id, name, geom) values (1, 'f-1', 'Köln Messe/Deutz (tief)', ${PT}), (1, 'f-2', 'Straße', ${PT})`);
      const fold = (id: string): Promise<unknown> => one(c, "select search_fold, search_fold = contract_search_fold(name) as same from public.stops where id = $1", [id]);
      expect(await fold("f-1")).toEqual({ search_fold: "koelnmessedeutztief", same: true });
      expect(await fold("f-2")).toEqual({ search_fold: "strasse", same: true });
      await c.query("update public.stops set name = 'Düsseldorf Hbf' where id = 'f-1'");
      expect(await fold("f-1")).toEqual({ search_fold: "duesseldorfhbf", same: true });
      await c.query("update public.stops set search_fold = 'falsch' where id = 'f-2'");
      expect(await fold("f-2")).toEqual({ search_fold: "strasse", same: true });
      // a write of another column does not fire it: plant a stale fold with the trigger off, then touch platform_code
      await c.query("alter table public.stops disable trigger stops_search_fold");
      await c.query("update public.stops set search_fold = 'alt' where id = 'f-2'");
      await c.query("alter table public.stops enable trigger stops_search_fold");
      await c.query("update public.stops set platform_code = '3' where id = 'f-2'");
      expect(await fold("f-2")).toEqual({ search_fold: "alt", same: false });
    });
  });

  it("the fill stores the fold where it differs, over every chunk, and writes no row twice", async () => {
    // committed rows: the fill commits each chunk, so it runs outside a transaction block
    await t.pool.query("alter table public.stops disable trigger stops_search_fold");
    try {
      await t.pool.query(
        `insert into public.stops (gtfs_feed_key, id, name, geom, search_fold)
         select k, 'fill-' || lpad(n::text, 2, '0'), 'Haltestelle Nr. ' || n || ' Süd', ${PT}, case when n % 3 = 0 then contract_search_fold('Haltestelle Nr. ' || n || ' Süd') when n % 3 = 1 then 'alt' end
           from generate_series(1, 11) n, (values (1::smallint), (2::smallint)) f(k)`,
      );
    } finally {
      await t.pool.query("alter table public.stops enable trigger stops_search_fold");
    }
    const xmins = async (): Promise<Map<string, string>> =>
      new Map(
        (await rows<{ k: string; x: string }>(t.pool, "select gtfs_feed_key || '/' || id as k, xmin::text as x from public.stops where id like 'fill-%'")).map((r) => [r.k, r.x]),
      );
    const before = await xmins();
    // a batch of 4 over 22 rows: six chunks, the last one short
    await t.pool.query("call public.stops_search_fold_fill(4)");
    expect(
      await one(t.pool, "select count(*)::int as n, count(*) filter (where search_fold is distinct from contract_search_fold(name))::int as wrong from public.stops where id like 'fill-%'"),
    ).toEqual({ n: 22, wrong: 0 });
    const after = await xmins();
    // the rows already right (n % 3 = 0: 3, 6, 9 of each key) were not written
    const untouched = [...before.keys()].filter((k) => before.get(k) === after.get(k)).sort();
    expect(untouched).toEqual(["1/fill-03", "1/fill-06", "1/fill-09", "2/fill-03", "2/fill-06", "2/fill-09"]);
    // a second call writes nothing
    await t.pool.query("call public.stops_search_fold_fill(4)");
    expect(await xmins()).toEqual(after);
    await t.pool.query("delete from public.stops where id like 'fill-%'");
  });

  it("a fill batch below 1 is refused", async () => {
    await expect(t.pool.query("call public.stops_search_fold_fill(0)")).rejects.toThrow(/p_batch must be at least 1/);
    await expect(t.pool.query("call public.stops_search_fold_fill(null)")).rejects.toThrow(/p_batch must be at least 1/);
  });

  it("stops_search_fold_trgm is a valid partial trigram index the substring match uses", async () => {
    expect(
      await one(
        t.pool,
        `select x.indisvalid as valid, pg_get_indexdef(x.indexrelid) as def from pg_index x where x.indexrelid = 'public.stops_search_fold_trgm'::regclass`,
      ),
    ).toEqual({ valid: true, def: "CREATE INDEX stops_search_fold_trgm ON public.stops USING gin (search_fold gin_trgm_ops) WHERE (deleted_at IS NULL)" });
    await t.planted(async (c) => {
      await c.query(`insert into public.stops (gtfs_feed_key, id, name, geom) select 3, 'p-' || n, 'Halt ' || md5(n::text), ${PT} from generate_series(1, 3000) n`);
      await c.query("select gin_clean_pending_list('public.stops_search_fold_trgm'::regclass)");
      await c.query("analyze public.stops");
      await c.query("set local enable_seqscan = off");
      const plan = await rows<{ "QUERY PLAN": string }>(c, "explain select id from public.stops where deleted_at is null and search_fold like '%' || 'messe' || '%'");
      expect(plan.map((r) => r["QUERY PLAN"]).join("\n")).toContain("stops_search_fold_trgm");
    });
  });

  it("api_reader reads the column; PUBLIC cannot run the fill", async () => {
    expect(
      await one(
        t.pool,
        `select has_column_privilege('api_reader', 'public.stops', 'search_fold', 'select') as reads,
                has_function_privilege('public', 'public.stops_search_fold_fill(integer)', 'execute') as public_runs`,
      ),
    ).toEqual({ reads: true, public_runs: false });
  });

  it("run again over its own result, the file is a no-op", async () => {
    const q = `select (select format_type(atttypid, atttypmod) from pg_attribute where attrelid = 'public.stops'::regclass and attname = 'search_fold') as col,
                      (select array_agg(p.oid::regprocedure::text || md5(p.prosrc) order by p.proname) from pg_proc p
                        where p.proname in ('stops_fill_search_fold', 'stops_search_fold_fill')) as fns,
                      (select count(*)::int from pg_trigger where tgname = 'stops_search_fold') as trg,
                      (select pg_get_indexdef('public.stops_search_fold_trgm'::regclass)) as idx`;
    const before = await one(t.pool, q);
    await t.pool.query("delete from schema_migrations where version = 359");
    const svc = new DatabaseService({ config: loadConfig({ DATABASE_URL: t.url, DB_MIGRATE_LOCK_PAUSE_S: "1" }, "serve"), log: quiet });
    try {
      const run = await svc.migrate("cli");
      expect(run.ok, run.lines.join("\n")).toBe(true);
      expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual(["0359_stops_search_fold.sql"]);
    } finally {
      await endPool(svc.pool, () => svc.close());
    }
    expect(await one(t.pool, q)).toEqual(before);
  });

  it("run again over an INVALID index of its name, the file builds it again, valid", async () => {
    const DEF = "CREATE INDEX stops_search_fold_trgm ON public.stops USING gin (search_fold gin_trgm_ops) WHERE (deleted_at IS NULL)";
    await t.pool.query("drop index public.stops_search_fold_trgm");
    // A concurrent build that fails part-way leaves an INVALID index of the name: its expression divides by zero on one row.
    await t.pool.query(`insert into public.stops (gtfs_feed_key, id, name, geom) values (9, 'boom', 'Boom', ${PT})`);
    try {
      await expect(
        t.pool.query("create index concurrently stops_search_fold_trgm on public.stops ((1 / (case when id = 'boom' then 0 else 1 end)))"),
      ).rejects.toThrow(/division by zero/);
      expect((await t.pool.query("select 1 from pg_index where indexrelid = to_regclass('public.stops_search_fold_trgm') and not indisvalid")).rowCount).toBe(1);
      await t.pool.query("delete from schema_migrations where version = 359");
      const svc = new DatabaseService({ config: loadConfig({ DATABASE_URL: t.url, DB_MIGRATE_LOCK_PAUSE_S: "1" }, "serve"), log: quiet });
      try {
        const run = await svc.migrate("cli");
        expect(run.ok, run.lines.join("\n")).toBe(true);
      } finally {
        await endPool(svc.pool, () => svc.close());
      }
      expect(
        await rows(t.pool, "select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.stops_search_fold_trgm'::regclass"),
      ).toEqual([{ def: DEF, valid: true }]);
    } finally {
      await t.pool.query("delete from public.stops where id = 'boom'");
    }
  });
});
