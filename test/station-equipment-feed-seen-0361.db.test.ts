/**
 * 0361: station_equipment_state_feed_seen, a B-tree on station_equipment_state (source_feed, last_seen_at desc)
 * (the main app's station equipment reads).
 *
 *  - the index exists, VALID, with its definition;
 *  - each feed's clock, max(last_seen_at) of the feed, is read through it under the custom and the generic plan,
 *    and the answer is the one the table holds;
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
  describe("0361 station equipment feed seen", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0361 test did not run");
    });
  });
}

const FILE = "0361_station_equipment_state_feed_seen.sql";
const DEF = "CREATE INDEX station_equipment_state_feed_seen ON public.station_equipment_state USING btree (source_feed, last_seen_at DESC)";
const FEEDS = ["openstation_siri_fm", "kvb_aufzugsstoerung", "kvb_fahrtreppenstoerung"];
// the digest's station card's clock read (main app packages/digest/src/cards/stations/sql.ts)
const CLOCKS = `select f.feed, (select max(x.last_seen_at) from station_equipment_state x where x.source_feed = f.feed) as seen_at
  from unnest($1::text[]) f(feed) order by f.feed`;

describe.skipIf(url === undefined)("0361 station equipment feed seen", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "equip0361");
  const q = async <T = Record<string, unknown>>(sql: string): Promise<T[]> => (await t.pool.query(sql)).rows as T[];

  it("holds station_equipment_state_feed_seen VALID with its definition", async () => {
    expect(await q("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.station_equipment_state_feed_seen'::regclass")).toEqual([
      { def: DEF, valid: true },
    ]);
  });

  it("reads each feed's clock through it, custom and generic plan, with the table's answer", async () => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      // 6 000 rows over the three feeds, as on production most of them openstation's
      await c.query(`insert into station_equipment_state (equipment_id, status, state, status_since, last_seen_at, known_equipment, source_feed, source_publisher)
        select 'e' || g, 'x', 'active', now(), timestamptz '2026-11-29 00:00Z' + make_interval(secs => g),
               true, case when g % 10 = 0 then 'kvb_aufzugsstoerung' when g % 10 = 1 then 'kvb_fahrtreppenstoerung' else 'openstation_siri_fm' end, 'p'
          from generate_series(1, 6000) g`);
      await c.query("analyze station_equipment_state");
      const want = (
        await c.query(`select f.feed, (select x.last_seen_at from station_equipment_state x where x.source_feed = f.feed order by x.last_seen_at desc limit 1) as seen_at
          from unnest($1::text[]) f(feed) order by f.feed`, [FEEDS])
      ).rows;
      expect(want.map((r) => (r as { seen_at: Date }).seen_at)).toEqual([
        new Date("2026-11-29T01:40:00Z"),
        new Date("2026-11-29T01:39:51Z"),
        new Date("2026-11-29T01:39:59Z"),
      ]);
      await c.query(`prepare t_clocks(text[]) as ${CLOCKS}`);
      for (const mode of ["force_custom_plan", "force_generic_plan"]) {
        await c.query(`set local plan_cache_mode = ${mode}`);
        const plan = (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) execute t_clocks('{${FEEDS.join(",")}}')`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
        expect(plan, mode).toMatch(/Index Only Scan using station_equipment_state_feed_seen on station_equipment_state x|Index Scan using station_equipment_state_feed_seen on station_equipment_state x/);
        expect(plan, mode).not.toMatch(/Seq Scan on station_equipment_state/);
        expect((await c.query(`execute t_clocks('{${FEEDS.join(",")}}')`)).rows, mode).toEqual(want);
      }
    } finally {
      await c.query("rollback");
      c.release();
    }
  }, 120_000);

  it("run again keeps everything, outside a transaction; an INVALID index of its name is built again", async () => {
    const oid = async (): Promise<number> => (await q<{ o: number }>("select 'public.station_equipment_state_feed_seen'::regclass::oid o"))[0]!.o;
    const first = await oid();
    await reapply(t, service(), FILE);
    expect(await oid()).toBe(first);
    await t.pool.query("drop index public.station_equipment_state_feed_seen");
    // A concurrent build that fails part-way leaves an INVALID index of the name: its expression divides by zero on one row.
    await t.pool.query(`insert into station_equipment_state (equipment_id, status, state, status_since, last_seen_at, known_equipment, source_feed, source_publisher)
      values ('boom', 'x', 'active', now(), now(), true, 'openstation_siri_fm', 'p')`);
    await expect(
      t.pool.query("create index concurrently station_equipment_state_feed_seen on public.station_equipment_state ((1 / (case when equipment_id = 'boom' then 0 else 1 end)))"),
    ).rejects.toThrow(/division by zero/);
    expect((await t.pool.query("select 1 from pg_index where indexrelid = to_regclass('public.station_equipment_state_feed_seen') and not indisvalid")).rowCount).toBe(1);
    await reapply(t, service(), FILE);
    expect(await q("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.station_equipment_state_feed_seen'::regclass")).toEqual([
      { def: DEF, valid: true },
    ]);
    await t.pool.query("delete from station_equipment_state where equipment_id = 'boom'");
  });
});
