/**
 * 0365: delfi_siri_et_calls_latest_line, a B-tree on delfi_siri_et_calls_latest (line) (the main app's SIRI ET
 * bridge calls read).
 *
 *  - the index exists, VALID, with its definition;
 *  - the bridge's calls read for a few lines reads the calls through it, not by a sequential scan of the table,
 *    and returns the rows the same text returns with the index unused;
 *  - a restated call (a new observed_at, the same line) stays a heap-only update;
 *  - the file run again is a no-op that applies outside a transaction; an INVALID index of its name is built again.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite, reapplyKeepsAndRebuildsInvalid } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0365 siri calls line", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0365 test did not run");
    });
  });
}

const FILE = "0365_delfi_siri_et_calls_latest_line.sql";
const DEF = "CREATE INDEX delfi_siri_et_calls_latest_line ON public.delfi_siri_et_calls_latest USING btree (line)";
// the main app's BRIDGE_CALLS_SQL (packages/ingest/src/connectors/siri/et-bridge.ts), as it is sent
const CALLS = `
  select z.service_day::text as service_day, z.journey_ref, z.stop_ref, z.line, z.aimed_dep as aimed, z.destination
    from (
      select distinct on (c.service_day, c.journey_ref, c.stop_ref, c.visit)
             c.service_day, c.journey_ref, c.stop_ref, c.line, c.aimed_dep, c.destination
        from delfi_siri_et_calls_latest c
       where c.observed_at > $1::timestamptz
         and c.observed_at <= $2::timestamptz
         and c.line = any($3::text[])
       order by c.service_day, c.journey_ref, c.stop_ref, c.visit, c.observed_at desc
    ) z
   where z.aimed_dep >= $4::timestamptz
     and z.aimed_dep <= $5::timestamptz`;
const ARGS = "(timestamptz '2026-11-29 16:00Z', timestamptz '2026-11-30 00:00Z', '{L7,L42,L99}', timestamptz '2026-11-29 21:00Z', timestamptz '2026-11-30 01:00Z')";

/** 60 000 calls of 2 000 lines over two feeds, eight hours of observations; some calls carried by both feeds. */
const PLANT = `insert into delfi_siri_et_calls_latest (stop_ref, service_day, journey_ref, visit, source_feed, line, aimed_dep, observed_at, destination, recorded, cancelled, journey_cancelled)
  select 'de:05315:' || (g % 900), date '2026-11-29', 'j' || (g / 20), 1, f.feed, 'L' || (g % 2000),
         timestamptz '2026-11-29 20:00Z' + make_interval(mins => g % 360), timestamptz '2026-11-29 16:00Z' + make_interval(secs => g / 10),
         'dest ' || (g % 7), false, false, false
    from generate_series(1, 60000) g, (values ('delfi_siri_et'), ('delfi_siri_et_b')) f(feed)
   where f.feed = 'delfi_siri_et' or g % 5 = 0`;

describe.skipIf(url === undefined)("0365 siri calls line", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "siri0365");
  const q = async <T = Record<string, unknown>>(sql: string): Promise<T[]> => (await t.pool.query(sql)).rows as T[];

  it("holds delfi_siri_et_calls_latest_line VALID with its definition", async () => {
    expect(await q("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.delfi_siri_et_calls_latest_line'::regclass")).toEqual([
      { def: DEF, valid: true },
    ]);
  });

  it("reads the due lines' calls through it, with the rows the text returns over a sequential scan; a restatement stays heap-only", async () => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query(PLANT);
      await c.query("analyze delfi_siri_et_calls_latest");
      await c.query(`prepare t_calls(timestamptz, timestamptz, text[], timestamptz, timestamptz) as ${CALLS}`);
      const plan = (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) execute t_calls${ARGS}`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
      expect(plan).toMatch(/Index Scan on delfi_siri_et_calls_latest_line|Index Scan using delfi_siri_et_calls_latest_line on delfi_siri_et_calls_latest c/);
      expect(plan).not.toMatch(/Seq Scan on delfi_siri_et_calls_latest/);
      const got = (await c.query(`execute t_calls${ARGS}`)).rows;
      await c.query("set local enable_indexscan = off");
      await c.query("set local enable_bitmapscan = off");
      const want = (await c.query(`execute t_calls${ARGS}`)).rows;
      expect(got.length).toBeGreaterThan(10);
      expect(got).toEqual(want);
      await c.query("commit");
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
    // a restatement moves observed_at only: no index holds it, so each update is heap-only (counted in its own transaction)
    const u = await t.pool.connect();
    try {
      await u.query("begin");
      const n = (await u.query("update delfi_siri_et_calls_latest set observed_at = observed_at + interval '1 minute' where line = 'L40' and source_feed = 'delfi_siri_et_b'")).rowCount;
      const counted = (await u.query<{ upd: string; hot: string }>(
        "select pg_stat_get_xact_tuples_updated(c.oid)::text as upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::text as hot from pg_class c where c.oid = 'public.delfi_siri_et_calls_latest'::regclass",
      )).rows[0];
      expect(n).toBeGreaterThan(0);
      expect(counted).toEqual({ upd: String(n), hot: String(n) });
    } finally {
      await u.query("rollback");
      u.release();
    }
    await t.pool.query("delete from delfi_siri_et_calls_latest");
  }, 120_000);

  it("run again keeps everything, outside a transaction; an INVALID index of its name is built again", async () => {
    // A concurrent build that fails part-way leaves an INVALID index of the name: its expression divides by zero on one row.
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: "delfi_siri_et_calls_latest_line",
      table: "delfi_siri_et_calls_latest",
      plant: `insert into delfi_siri_et_calls_latest (stop_ref, service_day, journey_ref, visit, source_feed, line, aimed_dep, observed_at, recorded, cancelled, journey_cancelled)
        values ('boom', date '2026-11-29', 'j', 1, 'delfi_siri_et', 'L1', now(), now(), false, false, false)`,
      failsOn: "stop_ref = 'boom'",
      unplant: "delete from delfi_siri_et_calls_latest where stop_ref = 'boom'",
      indexRow: () => q("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.delfi_siri_et_calls_latest_line'::regclass"),
      def: DEF,
    });
  });
});
