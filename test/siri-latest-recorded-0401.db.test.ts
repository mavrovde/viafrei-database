/**
 * 0401: delfi_siri_et_calls_latest_recorded, a B-tree on delfi_siri_et_calls_latest (aimed_dep) where recorded (the
 * main app's SIRI ET recorded prune, viafrei-ingestor #82).
 *
 *  - the index exists, VALID, with its definition;
 *  - the prune's select takes it under the custom and the generic plan, reads no estimated row and no sequential
 *    scan, and returns the rows the departed index returns without it;
 *  - a restatement of a recorded row (observed_at, expected times) stays a heap-only update;
 *  - the file run again is a no-op that applies outside a transaction; an INVALID index of its name is built again.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite, reapplyKeepsAndRebuildsInvalid, takesItsIndex } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0401 siri latest recorded", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0401 test did not run");
    });
  });
}

const FILE = "0401_siri_latest_recorded_index.sql";
const DEF = "CREATE INDEX delfi_siri_et_calls_latest_recorded ON public.delfi_siri_et_calls_latest USING btree (aimed_dep) WHERE recorded";
const AT = "timestamptz '2026-12-21 12:00Z'";
// the main app's SIRI_ET_RECORDED_PRUNE_SQL select (packages/ingest/src/connectors/siri/et-load.ts), keep 3 h, band 30 min
const PRUNE = `select ctid from delfi_siri_et_calls_latest
    where recorded
      and aimed_dep < $1::timestamptz - make_interval(secs => 10800)
      and aimed_dep >= $1::timestamptz - make_interval(secs => 12600)
      and coalesce(expected_dep, aimed_dep) < $1::timestamptz - make_interval(secs => 10800)
    limit 5000`;

/**
 * 80 000 calls aimed over the eight hours before AT and the two after: a fifth recorded (each departed), the rest
 * estimated; every 7th delayed by ten minutes. 720 recorded calls fall in the band, 686 of them departed for the prune (the
 * delayed ones of its last ten minutes are not).
 */
const PLANT = `insert into delfi_siri_et_calls_latest (stop_ref, service_day, journey_ref, visit, source_feed, line, aimed_dep, expected_dep, observed_at, recorded, cancelled, journey_cancelled)
  select 'de:05315:' || (g % 900), date '2026-12-21', 'j' || g, 1, 'delfi_siri_et', 'L' || (g % 200),
         a, case when g % 7 = 0 then a + interval '10 minutes' end, ${AT} - interval '5 minutes',
         g % 5 = 0 and a < ${AT}, false, false
    from generate_series(1, 80000) g, lateral (select ${AT} - interval '8 hours' + make_interval(secs => (g % 36000)::float8) a) x`;
const CLEAN = "delete from delfi_siri_et_calls_latest";

describe.skipIf(url === undefined)("0401 siri latest recorded", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "siri0401");
  const q = async <T = Record<string, unknown>>(sql: string): Promise<T[]> => (await t.pool.query(sql)).rows as T[];
  const indexRow = (): Promise<unknown[]> =>
    q("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.delfi_siri_et_calls_latest_recorded'::regclass");

  it("holds delfi_siri_et_calls_latest_recorded VALID with its definition", async () => {
    expect(await indexRow()).toEqual([{ def: DEF, valid: true }]);
  });

  it("the recorded prune takes it under the custom and the generic plan, reads no estimated row, and the rows without it", async () => {
    await takesItsIndex(t, {
      seed: async () => {
        await t.pool.query(CLEAN);
        await t.pool.query(PLANT);
        await t.pool.query("analyze delfi_siri_et_calls_latest");
      },
      prepare: `prepare r(timestamptz) as ${PRUNE}`,
      exec: `execute r(${AT})`,
      rows: 686,
      index: /(using|on) delfi_siri_et_calls_latest_recorded/,
      seq: /Seq Scan on delfi_siri_et_calls_latest|(using|on) delfi_siri_et_calls_latest_(departed|contract_ref_aimed)/,
      drop: "drop index public.delfi_siri_et_calls_latest_recorded",
      clean: CLEAN,
    });
  }, 300_000);

  it("a restatement of a recorded row (observed_at, expected times, delay) stays heap-only", async () => {
    await t.pool.query(CLEAN);
    await t.pool.query(PLANT);
    const u = await t.pool.connect();
    try {
      await u.query("begin");
      const n = (await u.query(`update delfi_siri_et_calls_latest set observed_at = observed_at + interval '1 minute',
                                  expected_dep = coalesce(expected_dep, aimed_dep) + interval '1 minute', delay_s = 60
                                where recorded and line = 'L40'`)).rowCount;
      const counted = (await u.query<{ upd: string; hot: string }>(
        "select pg_stat_get_xact_tuples_updated(c.oid)::text as upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::text as hot from pg_class c where c.oid = 'public.delfi_siri_et_calls_latest'::regclass",
      )).rows[0];
      expect(n).toBeGreaterThan(0);
      expect(counted).toEqual({ upd: String(n), hot: String(n) });
    } finally {
      await u.query("rollback");
      u.release();
    }
    await t.pool.query(CLEAN);
  }, 120_000);

  it("run again keeps everything, outside a transaction; an INVALID index of its name is built again", async () => {
    // A concurrent build that fails part-way leaves an INVALID index of the name: its expression divides by zero on one row.
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: "delfi_siri_et_calls_latest_recorded",
      table: "delfi_siri_et_calls_latest",
      plant: `insert into delfi_siri_et_calls_latest (stop_ref, service_day, journey_ref, visit, source_feed, line, aimed_dep, observed_at, recorded, cancelled, journey_cancelled)
        values ('boom', date '2026-12-21', 'j', 1, 'delfi_siri_et', 'L1', now(), now(), true, false, false)`,
      failsOn: "stop_ref = 'boom'",
      unplant: "delete from delfi_siri_et_calls_latest where stop_ref = 'boom'",
      indexRow,
      def: DEF,
    });
  });
});
