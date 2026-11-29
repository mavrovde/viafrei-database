/**
 * 0362: contract_bigrams(a, b) and osm_pois_bigrams_gin over the open POIs (viafrei-api #196).
 *
 *  - contract_bigrams: the distinct bigrams of both arguments, one sorted array, by characters; a NULL or a string
 *    of fewer than two characters adds none, so the answer is never NULL;
 *  - the index exists, VALID, with its definition; the overlap match over the open POIs is a scan of it under the
 *    custom and the generic plan, with the table's answer;
 *  - the file run again is a no-op that applies outside a transaction; an INVALID index of its name is built again.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite, reapply } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0362 osm pois bigrams", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0362 test did not run");
    });
  });
}

const FILE = "0362_osm_pois_bigrams.sql";
const DEF = "CREATE INDEX osm_pois_bigrams_gin ON public.osm_pois USING gin (public.contract_bigrams(name_norm, lower(brand))) WHERE (closed_at IS NULL)";
const POIS = `insert into osm_pois (osm_type, osm_id, name, name_norm, category, category_value, geom, extract_date, brand, source_id, closed_at)
  select 'node', g, 'poi' || g, 'poi' || md5(g::text), 'amenity', 'cafe', st_setsrid(st_makepoint(6 + (g % 900) / 100.0, 47 + (g % 700) / 100.0), 4326)::geography,
         date '2026-11-01', case when g % 10 = 0 then (array['Aral', 'Shell', 'Edeka', 'Rewe'])[1 + g % 4] end, 'osm',
         case when g % 7 = 0 then now() end
    from generate_series(1, 20000) g`;
const MATCH = `select p.id from osm_pois p
  where public.contract_bigrams(p.name_norm, lower(p.brand)) && $1::text[] and p.closed_at is null order by p.id`;

describe.skipIf(url === undefined)("0362 osm pois bigrams", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "bigrams0362");
  const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await t.pool.query(sql, p)).rows as T[];
  // pg_get_indexdef qualifies the function by the search path in force: read under an empty one, as the shape table does.
  const indexRow = async (): Promise<unknown[]> => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query("set local search_path = pg_catalog");
      return (await c.query("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.osm_pois_bigrams_gin'::regclass")).rows as unknown[];
    } finally {
      await c.query("rollback");
      c.release();
    }
  };

  it("contract_bigrams: both arguments' distinct bigrams, sorted, by characters; short or NULL arguments add none", async () => {
    expect(
      await q(`select public.contract_bigrams('aral', 'rale') both_, public.contract_bigrams('öl', null) umlaut,
                      public.contract_bigrams('a', null) one, public.contract_bigrams('', '') empty, public.contract_bigrams(null, null) nulls,
                      public.contract_bigrams(null, 'ab') brand_only, public.contract_bigrams('abab', null) repeated`),
    ).toEqual([
      {
        both_: ["al", "ar", "le", "ra"],
        umlaut: ["öl"],
        one: [],
        empty: [],
        nulls: [],
        brand_only: ["ab"],
        repeated: ["ab", "ba"],
      },
    ]);
    expect(await q("select provolatile v, proparallel p from pg_proc where oid = 'public.contract_bigrams(text, text)'::regprocedure")).toEqual([{ v: "i", p: "s" }]);
  });

  it("holds osm_pois_bigrams_gin VALID with its definition", async () => {
    expect(await indexRow()).toEqual([{ def: DEF, valid: true }]);
  });

  it("the overlap match over the open POIs reads it, custom and generic plan, with the table's answer", async () => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query(POIS);
      await c.query("analyze osm_pois");
      const want = (
        await c.query<{ id: string }>(
          `select p.id from osm_pois p where p.closed_at is null and (lower(p.brand) like '%ar%' or p.name_norm like '%ar%') order by p.id`,
        )
      ).rows;
      expect(want.length).toBeGreaterThan(0);
      await c.query(`prepare t_bi(text[]) as ${MATCH}`);
      for (const mode of ["force_custom_plan", "force_generic_plan"]) {
        await c.query(`set local plan_cache_mode = ${mode}`);
        const plan = (await c.query<{ "QUERY PLAN": string }>("explain (costs off) execute t_bi('{ar}')")).rows.map((x) => x["QUERY PLAN"]).join("\n");
        expect(plan, mode).toMatch(/Bitmap Index Scan on osm_pois_bigrams_gin/);
        expect((await c.query("execute t_bi('{ar}')")).rows, mode).toEqual(want);
      }
    } finally {
      await c.query("rollback");
      c.release();
    }
  }, 120_000);

  it("run again keeps everything, outside a transaction; an INVALID index of its name is built again", async () => {
    const oid = async (): Promise<number> => (await q<{ o: number }>("select 'public.osm_pois_bigrams_gin'::regclass::oid o"))[0]!.o;
    const first = await oid();
    await reapply(t, service(), FILE);
    expect(await oid()).toBe(first);
    await t.pool.query("drop index public.osm_pois_bigrams_gin");
    // A concurrent build that fails part-way leaves an INVALID index of the name: its expression divides by zero on one row.
    await t.pool.query(`insert into osm_pois (osm_type, osm_id, name, name_norm, category, category_value, geom, extract_date, source_id)
      values ('node', 987654, 'boom', 'boom', 'amenity', 'cafe', st_setsrid(st_makepoint(9, 50), 4326)::geography, date '2026-11-01', 'osm')`);
    await expect(
      t.pool.query("create index concurrently osm_pois_bigrams_gin on public.osm_pois ((1 / (case when name_norm = 'boom' then 0 else 1 end)))"),
    ).rejects.toThrow(/division by zero/);
    expect((await t.pool.query("select 1 from pg_index where indexrelid = to_regclass('public.osm_pois_bigrams_gin') and not indisvalid")).rowCount).toBe(1);
    await reapply(t, service(), FILE);
    expect(await indexRow()).toEqual([{ def: DEF, valid: true }]);
    await t.pool.query("delete from osm_pois where osm_id = 987654");
  });
});
