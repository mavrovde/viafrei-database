/**
 * 0375: road_events_feed_key_live, a B-tree on road_events (feed_key) where deleted_at is null (the main app's BEMaS
 * scheduler's held publication time).
 *
 *  - the index exists, VALID, with the definition 0376 gave it at head (closed_at added as its second key column);
 *  - the held publication time of one feed reads that feed's live rows through it, not by a sequential scan of the
 *    table, and returns what the same text returns with every index unused: the newest feed_ts of the feed's live
 *    rows, a closed row counted, a deleted row and every other feed left out;
 *  - a sighting (a new feed_ts and last_seen_at, nothing else) stays a heap-only update;
 *  - the file run again is a no-op that applies outside a transaction; an INVALID index of its name is built again.
 *
 * random_page_cost is production's (1.1): the planner's choice between this index and the sequential scan rests on
 * it; the migration's header holds the production measurement.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { migratedSuite, reapplyKeepsAndRebuildsInvalid } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0375 road events feed key live", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0375 test did not run");
    });
  });
}

const FILE = "0375_road_events_feed_key_live.sql";
const DEF = "CREATE INDEX road_events_feed_key_live ON public.road_events USING btree (feed_key) WHERE (deleted_at IS NULL)";
// at head: 0376 keys closed_at too (road-events-feed-key-live-0376.db.test.ts); this file's re-run below still builds DEF
const HEAD_DEF = "CREATE INDEX road_events_feed_key_live ON public.road_events USING btree (feed_key, closed_at) WHERE (deleted_at IS NULL)";
// the main app's heldPublicationTime (packages/ingest/src/schedulers/bemas.ts), as it is sent
const HELD = "select max(feed_ts) as t from road_events_live where feed_key = $1::text";

/**
 * 20 000 events of 100 feeds, about six to a heap page (a payload of 1 200 bytes, as production's rows are wide).
 * The feed `bemas_bw` holds 200 of them, one in every hundred, with feed_ts up to 12:00. Beside them, for that feed:
 * a closed row at 13:00 (counted: closed is not deleted) and a deleted row at 14:00 (not counted); another feed's row
 * at 15:00.
 */
async function plant(c: pg.PoolClient): Promise<void> {
  await c.query(
    `insert into public.road_events (feed_key, source_id, publication_id, version, payload, feed_ts)
     select case when g % 100 = 0 then 'bemas_bw' else 'feed_' || (g % 100) end, 'S', g::text, 1,
            jsonb_build_object('pad', repeat('x', 1200)),
            timestamptz '2026-12-13 00:00Z' + make_interval(secs => g * 2)
       from generate_series(1, 20000) g`,
  );
  await c.query(
    `insert into public.road_events (feed_key, source_id, publication_id, version, payload, feed_ts, closed_at, deleted_at) values
       ('bemas_bw', 'S', 'closed', 1, '{}', timestamptz '2026-12-13 13:00Z', now(), null),
       ('bemas_bw', 'S', 'deleted', 1, '{}', timestamptz '2026-12-13 14:00Z', null, now()),
       ('feed_7', 'S', 'other', 1, '{}', timestamptz '2026-12-13 15:00Z', null, null)`,
  );
  await c.query("analyze public.road_events");
  await c.query("set local random_page_cost = 1.1");
  await c.query(`prepare t_held(text) as ${HELD}`);
}

const planOf = async (c: pg.PoolClient): Promise<string> =>
  (await c.query<{ "QUERY PLAN": string }>("explain (costs off) execute t_held('bemas_bw')")).rows.map((x) => x["QUERY PLAN"]).join("\n");

const held = async (c: pg.PoolClient): Promise<string | null> =>
  (await c.query<{ t: Date | null }>("execute t_held('bemas_bw')")).rows[0]?.t?.toISOString() ?? null;

describe.skipIf(url === undefined)("0375 road events feed key live", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "rev0375");
  const q = async <T = Record<string, unknown>>(sql: string): Promise<T[]> => (await t.pool.query(sql)).rows as T[];
  const indexRow = (): Promise<unknown[]> =>
    q("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.road_events_feed_key_live'::regclass");

  it("holds road_events_feed_key_live VALID, as 0376 redefined it", async () => {
    expect(await indexRow()).toEqual([{ def: HEAD_DEF, valid: true }]);
  });

  it("reads one feed's held publication time through it, with the value the text returns over a sequential scan", async () => {
    const [plan, byIndex, byScan, scanPlan] = await t.planted(async (c) => {
      await plant(c);
      const p = await planOf(c);
      const a = await held(c);
      await c.query("set local enable_indexscan = off");
      await c.query("set local enable_bitmapscan = off");
      await c.query("set local enable_indexonlyscan = off");
      const sp = await planOf(c);
      return [p, a, await held(c), sp];
    });
    expect(plan).toMatch(/Index Scan using road_events_feed_key_live on road_events|Bitmap Index Scan on road_events_feed_key_live/);
    expect(plan).not.toMatch(/Seq Scan on road_events/);
    expect(scanPlan).toMatch(/Seq Scan on road_events/);
    // the closed row's 13:00: newer than the open rows' 12:00, older than the deleted row and the other feed's
    expect(byIndex).toBe("2026-12-13T13:00:00.000Z");
    expect(byIndex).toBe(byScan);
  }, 120_000);

  it("keeps a sighting (feed_ts and last_seen_at rewritten) a heap-only update", async () => {
    await t.planted(async (c) => {
      // Room on every page for the new versions, so only an index on a rewritten column can make an update non-HOT.
      await c.query("alter table public.road_events set (fillfactor = 50)");
      await c.query(
        `insert into public.road_events (feed_key, source_id, publication_id, version, payload, feed_ts)
         select 'bemas_bw', 'S', 'h' || g, 1, '{}', timestamptz '2026-12-13 00:00Z' from generate_series(1, 50) g`,
      );
      const n = (await c.query("update public.road_events set feed_ts = feed_ts + interval '5 minutes', last_seen_at = now() where feed_key = 'bemas_bw'")).rowCount;
      const counted = (await c.query<{ upd: string; hot: string }>(
        "select pg_stat_get_xact_tuples_updated(c.oid)::text as upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::text as hot from pg_class c where c.oid = 'public.road_events'::regclass",
      )).rows[0];
      expect(n).toBe(50);
      expect(counted).toEqual({ upd: "50", hot: "50" });
    });
  });

  it("run again keeps everything, outside a transaction; an INVALID index of its name is built again", async () => {
    // A concurrent build that fails part-way leaves an INVALID index of the name: its expression divides by zero on one row.
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: "road_events_feed_key_live",
      table: "road_events",
      plant: "insert into public.road_events (feed_key, source_id, publication_id, version, payload) values ('boom', 'S', 'boom', 1, '{}')",
      failsOn: "feed_key = 'boom'",
      unplant: "delete from public.road_events where feed_key = 'boom'",
      indexRow,
      def: DEF,
    });
  });
});
