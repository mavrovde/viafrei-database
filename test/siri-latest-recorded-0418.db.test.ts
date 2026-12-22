/**
 * 0418: delfi_siri_et_calls_latest_recorded (0401) is dropped, so an update that turns a call recorded is a HOT update
 * again, and the SIRI ET loader's recorded prune (viafrei-ingestor #82) reads its band through the departed index.
 *
 *  - at head the index is gone;
 *  - the prune's select enters delfi_siri_et_calls_latest_departed by both ends of the band under the custom and the
 *    generic plan, with no sequential read, and answers the rows it answers without that index;
 *  - an update that turns a call recorded is HOT; with 0401's index built again the same update is not: it was the cause;
 *  - the file drops the index from a database that holds it (production's case), outside a transaction, and the prune
 *    names the same rows before and after; run again it is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite, reapply, takesItsIndex } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0418 siri latest recorded index dropped", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0418 test did not run");
    });
  });
}

const FILE = "0418_drop_siri_latest_recorded_index.sql";
const BUILD = "create index delfi_siri_et_calls_latest_recorded on public.delfi_siri_et_calls_latest using btree (aimed_dep) where recorded";
const AT = "timestamptz '2026-12-21 12:00Z'";
// the main app's SIRI_ET_RECORDED_PRUNE_SQL select (packages/ingest/src/connectors/siri/et-load.ts), keep 3 h, band 30 min
const PRUNE = `select ctid from delfi_siri_et_calls_latest
    where recorded
      and aimed_dep < $1::timestamptz - make_interval(secs => 10800)
      and aimed_dep >= $1::timestamptz - make_interval(secs => 12600)
      and greatest(aimed_dep, expected_dep) < $1::timestamptz - make_interval(secs => 10800)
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

describe.skipIf(url === undefined)("0418 siri latest recorded index dropped", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "siri0418");
  const present = async (): Promise<boolean> =>
    (await t.pool.query<{ p: boolean }>("select to_regclass('public.delfi_siri_et_calls_latest_recorded') is not null p")).rows[0]!.p;

  it("at head the index is gone", async () => {
    expect(await present()).toBe(false);
  });

  it("the recorded prune enters the departed index by both ends of its band, custom and generic plan, and answers the rows it answers without it", async () => {
    await takesItsIndex(t, {
      seed: async () => {
        await t.pool.query(CLEAN);
        await t.pool.query(PLANT);
        await t.pool.query("analyze delfi_siri_et_calls_latest");
      },
      prepare: `prepare r(timestamptz) as ${PRUNE}`,
      exec: `execute r(${AT})`,
      rows: 686,
      index: /(using|on) delfi_siri_et_calls_latest_departed[\s\S]*Index Cond: [^\n]*aimed_dep < [^\n]*aimed_dep >= /,
      seq: /Seq Scan on delfi_siri_et_calls_latest/,
      drop: "drop index public.delfi_siri_et_calls_latest_departed",
      clean: CLEAN,
    });
  }, 300_000);

  it("an update that turns a call recorded is heap-only, which 0401's index prevented", async () => {
    type Counted = { upd: number; hot: number };
    /** The updates and the HOT updates of one call turned recorded, in a transaction rolled back after. */
    const turned = async (): Promise<Counted> => {
      const c = await t.pool.connect();
      try {
        await c.query("begin");
        const count = `select pg_stat_get_xact_tuples_updated(c.oid)::int as upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::int as hot
                         from pg_class c where c.oid = 'public.delfi_siri_et_calls_latest'::regclass`;
        const before = (await c.query<Counted>(count)).rows[0]!;
        await c.query("update delfi_siri_et_calls_latest set recorded = true, observed_at = now() where stop_ref = 's1'");
        const after = (await c.query<Counted>(count)).rows[0]!;
        return { upd: after.upd - before.upd, hot: after.hot - before.hot };
      } finally {
        await c.query("rollback");
        c.release();
      }
    };
    await t.pool.query(
      `insert into delfi_siri_et_calls_latest (stop_ref, service_day, journey_ref, visit, source_feed, line, aimed_dep, observed_at, recorded, cancelled, journey_cancelled)
       values ('s1', date '2026-12-21', 'j', 1, 'delfi_siri_et', 'L1', now(), now(), false, false, false)`,
    );
    expect(await turned()).toEqual({ upd: 1, hot: 1 });
    await t.pool.query(BUILD);
    expect(await turned()).toEqual({ upd: 1, hot: 0 });
    await t.pool.query("drop index public.delfi_siri_et_calls_latest_recorded");
    await t.pool.query(CLEAN);
  });

  it("drops it from a database that holds it, outside a transaction, and the prune names the same rows; run again is a no-op", async () => {
    await t.pool.query(PLANT);
    await t.pool.query(BUILD);
    await t.pool.query("analyze delfi_siri_et_calls_latest");
    const named = async (): Promise<Record<string, unknown>[]> =>
      (await t.pool.query<Record<string, unknown>>(`select x.ctid::text id from (${PRUNE.replaceAll("$1::timestamptz", AT)}) x order by 1`)).rows;
    const before = await named();
    expect(before).toHaveLength(686);
    await reapply(t, service(), FILE);
    expect(await present()).toBe(false);
    expect(await named()).toEqual(before);
    await reapply(t, service(), FILE);
    expect(await present()).toBe(false);
    await t.pool.query(CLEAN);
  }, 300_000);
});
