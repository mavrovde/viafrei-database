/**
 * 0388: statistics on gazetteer_places (kind, source_id) and osm_pois (category, category_value), and the indexes
 * ingestor.runs_running and fuel_price_latest_observed (viafrei-database #144, AC5 and AC2).
 *
 *  - the two statistics objects exist with their kinds, the two indexes VALID with their definitions;
 *  - a filter on both columns of a pair is estimated within 2x of its rows, and more than 10x away with the object
 *    dropped (AC5's before and after);
 *  - the ingestor's sweep of abandoned runs and the fuel summary's window read take their index under the custom and
 *    the generic plan, with no sequential read of the table, and answer the same rows as without it (AC2, AC7);
 *  - the file run again keeps the objects and the indexes, outside a transaction; an INVALID index of a name is built
 *    again.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { migratedSuite, reapply } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0388 estimates and sequential reads", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0388 test did not run");
    });
  });
}

const FILE = "0388_estimates_and_seq_reads.sql";
const INDEXES = [
  {
    n: "ingestor.runs_running",
    d: "CREATE INDEX runs_running ON ingestor.runs USING btree (source_id, started_at) WHERE (status = 'running'::text)",
    v: true,
  },
  {
    n: "public.fuel_price_latest_observed",
    d: "CREATE INDEX fuel_price_latest_observed ON public.fuel_price_latest USING btree (observed_at) WHERE ((deleted_at IS NULL) AND (price IS NOT NULL))",
    v: true,
  },
];
const STATS = [
  { n: "gazetteer_places_kind_source", t: "gazetteer_places", c: "kind, source_id", k: ["f", "m"] },
  { n: "osm_pois_category_value", t: "osm_pois", c: "category, category_value", k: ["f", "m"] },
];

/** The ingestor's sweep of abandoned runs (viafrei-ingestor's ledger reap), $1 source, $2 age in ms. */
const REAP = `select id from ingestor.runs
 where source_id = $1 and status = 'running' and started_at < clock_timestamp() - make_interval(secs => $2::double precision / 1000)
 order by id`;
/** The fuel summary's window read (api_fuel_summary's fresh), $1 now, $2 window in seconds. */
const FRESH = `select f.product, f.price, f.observed_at, s.name station
  from fuel_price_latest f
  join fuel_stations s on s.id = f.station_id and s.deleted_at is null
  where f.deleted_at is null and f.price is not null and f.price > 0 and f.is_open is not false
    and f.observed_at <= (select $1::timestamptz)
    and f.observed_at > (select $1::timestamptz) - make_interval(secs => (select $2::int8))
  order by f.product, f.price, f.observed_at, s.name`;

/** The top node's estimated rows of a plan. */
const estimate = (plan: readonly { "QUERY PLAN": string }[]): number => Number(/rows=(\d+)/.exec(plan[0]!["QUERY PLAN"])![1]);

/** The plan of `execute <name><args>` under plan_cache_mode `mode`, one string. */
async function planOf(c: pg.PoolClient, mode: string, exec: string): Promise<string> {
  await c.query(`set plan_cache_mode = ${mode}`);
  return (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) ${exec}`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
}

describe.skipIf(url === undefined)("0388 estimates and sequential reads", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "est0388");
  const indexRows = async (): Promise<unknown[]> =>
    (
      await t.pool.query<Record<string, unknown>>(
        `select n, pg_get_indexdef(x.indexrelid) d, x.indisvalid v from unnest($1::text[]) n join pg_index x on x.indexrelid = to_regclass(n) order by 1`,
        [INDEXES.map((w) => w.n)],
      )
    ).rows;
  const statRows = async (): Promise<unknown[]> =>
    (
      await t.pool.query<Record<string, unknown>>(
        `select s.stxname n, s.stxrelid::regclass::text t,
                (select string_agg(a.attname, ', ' order by k.o) from unnest(s.stxkeys) with ordinality k(a, o) join pg_attribute a on a.attrelid = s.stxrelid and a.attnum = k.a) c,
                (select array_agg(x order by x) from unnest(s.stxkind) x)::text[] k
           from pg_statistic_ext s where s.stxname = any($1::text[]) and s.stxnamespace = 'public'::regnamespace order by 1`,
        [STATS.map((s) => s.n)],
      )
    ).rows;

  it("holds the two statistics objects and the two indexes VALID with their definitions", async () => {
    expect(await statRows()).toEqual(STATS);
    expect(await indexRows()).toEqual(INDEXES);
  });

  it("estimates a filter on both columns of each pair within 2x of its rows, and more than 10x away without the object", async () => {
    // gazetteer: 30 000 stops of one source; 9 000 towns and 40 districts of another; 1 100 towns and 400 districts of
    // a third. osm_pois: 1 000 motorway junctions and 1 000 bus stops are the only highways among 40 000 points.
    await t.pool.query(`insert into gazetteer_places (kind, name, name_norm, source_id, external_id, geom)
      select k, 'p' || g, 'p' || g, s, 'e' || g, st_point(7 + g * 0.00001, 51)::geography from (
        select g, case when g <= 30000 then 'stop' when g <= 39000 then 'city' when g <= 39040 then 'district' when g <= 40140 then 'city' else 'district' end k,
               case when g <= 30000 then 'delfi_zhv' when g <= 39040 then 'geonames' else 'bkg_gvisys' end s
          from generate_series(1, 40540) g) x`);
    await t.pool.query(`insert into osm_pois (osm_type, osm_id, name, name_norm, category, category_value, geom, extract_date)
      select 'node', g, 'p' || g, 'p' || g, case when g <= 2000 then 'highway' else 'amenity' end,
             case when g <= 1000 then 'motorway_junction' when g <= 2000 then 'bus_stop' else 'v' || (g % 300) end,
             st_point(7 + g * 0.00001, 51)::geography, current_date
        from generate_series(1, 40000) g`);
    const reads = [
      { q: "select 1 from gazetteer_places where kind = 'district' and source_id = 'bkg_gvisys'", rows: 400, stat: "gazetteer_places_kind_source", t: "gazetteer_places" },
      { q: "select 1 from osm_pois where category = 'highway' and category_value = 'motorway_junction'", rows: 1000, stat: "osm_pois_category_value", t: "osm_pois" },
    ];
    const c = await t.pool.connect();
    try {
      await c.query("analyze gazetteer_places, osm_pois");
      for (const r of reads) {
        expect((await c.query(r.q)).rowCount).toBe(r.rows);
        const est = estimate((await c.query<{ "QUERY PLAN": string }>(`explain ${r.q}`)).rows);
        expect(est, `${r.q}: estimated ${String(est)} against ${String(r.rows)}`).toBeGreaterThanOrEqual(r.rows / 2);
        expect(est, `${r.q}: estimated ${String(est)} against ${String(r.rows)}`).toBeLessThanOrEqual(r.rows * 2);
        await c.query("begin");
        await c.query(`drop statistics public.${r.stat}`);
        await c.query(`analyze ${r.t}`);
        const without = estimate((await c.query<{ "QUERY PLAN": string }>(`explain ${r.q}`)).rows);
        expect(without, `${r.q} without ${r.stat}: estimated ${String(without)} against ${String(r.rows)}`).toBeLessThan(r.rows / 10);
        await c.query("rollback");
      }
    } finally {
      await c.query("rollback").catch(() => undefined);
      c.release();
    }
    await t.pool.query("delete from gazetteer_places where external_id like 'e%'");
    await t.pool.query("delete from osm_pois where osm_type = 'node' and name like 'p%'");
    await t.pool.query("analyze gazetteer_places, osm_pois");
  }, 300_000);

  const reads = [
    {
      what: "the sweep of abandoned runs",
      seed: async (): Promise<void> => {
        // 20 000 finished runs of one source and 3 still running, two of them abandoned; 500 runs of another source
        await t.pool.query(
          `insert into ingestor.sources (id, name, domain, provider, config_sha256, status, publisher, country, added_in, licence_id, attribution, trust, schedule, registered_by)
           select s, s, 'fuel', 'test', repeat('0', 64), 'enabled', 'Test', 'DE', '0.0.1', 'CC-BY-4.0', 'Test', 50, '{}'::jsonb, 'test'
             from unnest(array['flix-trip-updates', 'other']) s`,
        );
        await t.pool.query(`insert into ingestor.runs (source_id, status, started_at)
          select case when g <= 20000 then 'flix-trip-updates' else 'other' end, 'ok', now() - g * interval '1 minute' from generate_series(1, 20500) g`);
        await t.pool.query(`insert into ingestor.runs (source_id, status, started_at)
          values ('flix-trip-updates', 'running', now() - interval '3 hours'), ('flix-trip-updates', 'running', now() - interval '2 hours'),
                 ('flix-trip-updates', 'running', now()), ('other', 'running', now() - interval '3 hours')`);
        await t.pool.query("analyze ingestor.runs");
      },
      prepare: `prepare r(text, int) as ${REAP}`,
      exec: "execute r('flix-trip-updates', 3600000)",
      rows: 2,
      index: /Index (Only )?Scan using runs_running on runs/,
      seq: /Seq Scan on runs/,
      drop: "drop index ingestor.runs_running",
      clean: "delete from ingestor.runs where source_id in ('flix-trip-updates', 'other'); delete from ingestor.sources where id in ('flix-trip-updates', 'other')",
    },
    {
      what: "the fuel summary's window read",
      seed: async (): Promise<void> => {
        // 12 000 stations, three prices each; the prices of 40 stations observed in the last half hour, the rest a day ago
        await t.pool.query(`insert into fuel_stations (id, name, geom) select 'fs' || g, 'S' || g, st_point(9 + g * 0.0001, 50)::geography from generate_series(1, 12000) g`);
        await t.pool.query(`insert into fuel_price_latest (station_id, product, price, observed_at, is_open)
          select 'fs' || g, p, 1.5 + (g % 100) * 0.01, case when g <= 40 then now() - interval '10 minutes' else now() - interval '1 day' end, true
            from generate_series(1, 12000) g cross join unnest(array['e5', 'e10', 'diesel']) p`);
        await t.pool.query("analyze fuel_stations, fuel_price_latest");
      },
      prepare: `prepare r(timestamptz, int8) as ${FRESH}`,
      exec: "execute r(now(), 1800)",
      rows: 120,
      index: /Index (Only )?Scan using fuel_price_latest_observed on fuel_price_latest f/,
      seq: /Seq Scan on fuel_price_latest/,
      drop: "drop index public.fuel_price_latest_observed",
      clean: "delete from fuel_stations where id like 'fs%'",
    },
  ];

  for (const r of reads) {
    it(`${r.what} takes its index under the custom and the generic plan, no sequential read, and the rows without it`, async () => {
      await r.seed();
      const c = await t.pool.connect();
      try {
        await c.query(r.prepare);
        const rows = (await c.query(r.exec)).rows;
        expect(rows.length).toBe(r.rows);
        for (const mode of ["force_custom_plan", "force_generic_plan"]) {
          const plan = await planOf(c, mode, r.exec);
          expect(plan, `${mode}, the whole plan:\n${plan}`).toMatch(r.index);
          expect(plan, `${mode}, the whole plan:\n${plan}`).not.toMatch(r.seq);
          expect((await c.query(r.exec)).rows, mode).toEqual(rows);
        }
        await c.query("reset plan_cache_mode");
        await c.query("begin");
        await c.query(r.drop);
        const without = (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) ${r.exec}`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
        expect(without, `without the index:\n${without}`).toMatch(r.seq);
        expect((await c.query(r.exec)).rows).toEqual(rows);
        await c.query("rollback");
      } finally {
        await c.query("rollback").catch(() => undefined);
        await c.query("reset plan_cache_mode");
        await c.query("deallocate all");
        c.release();
      }
      await t.pool.query(r.clean);
    }, 300_000);
  }

  it(`${FILE} run again keeps the objects and the indexes, outside a transaction; an INVALID index of a name is built again`, async () => {
    const oids = async (): Promise<number[]> =>
      (
        await t.pool.query<{ o: number }>(
          `select o from (select to_regclass(n)::oid o, n from unnest($1::text[]) n
            union all select s.oid, s.stxname from pg_statistic_ext s where s.stxname = any($2::text[])) x order by n`,
          [INDEXES.map((w) => w.n), STATS.map((s) => s.n)],
        )
      ).rows.map((r) => r.o);
    const first = await oids();
    expect(first).toHaveLength(4);
    await reapply(t, service(), FILE);
    expect(await oids()).toEqual(first);
    await t.pool.query("update pg_index set indisvalid = false where indexrelid = 'ingestor.runs_running'::regclass");
    await reapply(t, service(), FILE);
    expect(await indexRows()).toEqual(INDEXES);
    expect(await statRows()).toEqual(STATS);
  }, 300_000);
});
