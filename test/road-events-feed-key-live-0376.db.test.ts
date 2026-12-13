/**
 * 0376: road_events_feed_key_live becomes btree (feed_key, closed_at) where deleted_at is null (0375 keyed feed_key
 * alone).
 *
 *  - the index exists, VALID, with its new definition;
 *  - the generic plan of the national road read (the open live rows of a list of feeds, in force at a clock parameter)
 *    reads road_events through road_events_open_feed alone, as its custom plan does, and never ANDs
 *    road_events_feed_key_live with road_events_open; with 0375's definition in place of 0376's, the same field and
 *    the same text give exactly that BitmapAnd (the test tells the two definitions apart);
 *  - the BEMaS held publication time still reads one feed's live rows, open or closed, through the index;
 *  - a sighting (a new feed_ts and last_seen_at, nothing else) stays a heap-only update;
 *  - the file run again keeps the index; a database holding 0375's definition, or an INVALID index of the name, is
 *    rebuilt to 0376's.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { migratedSuite, reapply, reapplyKeepsAndRebuildsInvalid } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0376 road events feed key live, closed_at keyed", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0376 test did not run");
    });
  });
}

const FILE = "0376_road_events_feed_key_live_closed_at.sql";
const DEF = "CREATE INDEX road_events_feed_key_live ON public.road_events USING btree (feed_key, closed_at) WHERE (deleted_at IS NULL)";
const DEF_0375 = "CREATE INDEX road_events_feed_key_live ON public.road_events USING btree (feed_key) WHERE (deleted_at IS NULL)";
const FEEDS = Array.from({ length: 40 }, (_, i) => `feed_${String(i).padStart(2, "0")}`);

/**
 * The national road read's road_events part, as its callers send it: the open live rows of the feeds in $2 whose feed
 * the caller still trusts (an InitPlan over $2), started by the clock $1 (the read tests that on its rows' start, and the
 * planner pushes it down to road_events) and in force at it.
 */
const NATIONAL = `
  select e.id, e.feed_key, e.publication_id
    from road_events_live e
   where e.closed_at is null
     and e.feed_key = any($2::text[])
     and (e.overall_start is null or e.overall_start <= $1::timestamptz)
     and coalesce(e.confidentiality, 'noRestriction') = 'noRestriction'
     and road_event_in_force_known(e.overall_start, e.overall_end, e.suspended, e.payload, e.valid_windows, $1::timestamptz)
     and e.feed_key = any(array(select f from unnest($2::text[]) f where f <> ''))`;
const HELD = "select max(feed_ts) as t from road_events_live where feed_key = $1::text";

/**
 * A national field at production's proportions: 40 000 messages over forty feeds, a third of them closed an hour ago (by g % 3, so not by feed), and
 * a closed history of 150 000, all in force since yesterday; analyzed at target 1 000 so the plans are the same on
 * every run.
 */
async function plant(c: pg.PoolClient): Promise<void> {
  await c.query(
    `insert into public.road_events (feed_key, source_id, publication_id, version, event_type, overall_start, overall_end, payload, closed_at, feed_ts)
     select ($1::text[])[1 + g % cardinality($1::text[])], 'S', 'field-' || g, 1, 'roadworks', now() - interval '1 day', now() + interval '1 day',
            jsonb_build_object('pad', repeat('x', 300)), case when g % 3 = 0 then now() - interval '1 hour' end, now()
       from generate_series(1, 40000) g`,
    [FEEDS],
  );
  await c.query(
    `insert into public.road_events (feed_key, source_id, publication_id, version, event_type, overall_start, overall_end, payload, closed_at, feed_ts)
     select ($1::text[])[1 + g % cardinality($1::text[])], 'S', 'hist-' || g, 1, 'roadworks', now() - interval '20 day', now() - interval '10 day',
            '{"pad":"z"}', now() - interval '10 day', now() - interval '10 day'
       from generate_series(1, 150000) g`,
    [FEEDS],
  );
  await c.query("set local default_statistics_target = 1000");
  await c.query("analyze public.road_events");
}

/** The executed scans of road_events in a plan's text, sorted, as `Bitmap Index Scan on <index>` and the like. */
const roadEventScans = (plan: string[]): string[] =>
  plan
    .filter((l) => /Scan/.test(l) && /road_events/.test(l))
    .map((l) => l.replace(/\(.*?\)/g, "").replace(/^\s*->\s*/, "").replace(/\s+on road_events\b.*$|\s+road_events\s+e\b.*$/, "").trim())
    .sort();

const genericPlan = async (c: pg.PoolClient): Promise<string[]> =>
  (await c.query<{ "QUERY PLAN": string }>(`explain (generic_plan, costs off) ${NATIONAL}`)).rows.map((x) => x["QUERY PLAN"]);

const customPlan = async (c: pg.PoolClient): Promise<string[]> =>
  (
    await c.query<{ "QUERY PLAN": string }>(
      `explain (costs off) ${NATIONAL.replaceAll("$1::timestamptz", "now()").replaceAll("$2::text[]", `'{${FEEDS.slice(0, 5).join(",")}}'::text[]`)}`,
    )
  ).rows.map((x) => x["QUERY PLAN"]);

describe.skipIf(url === undefined)("0376 road events feed key live, closed_at keyed", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "rev0376");
  const indexRow = async (): Promise<unknown[]> =>
    (await t.pool.query<{ def: string; valid: boolean }>("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.road_events_feed_key_live'::regclass")).rows;

  it("holds road_events_feed_key_live VALID with its definition", async () => {
    expect(await indexRow()).toEqual([{ def: DEF, valid: true }]);
  });

  it("the national read's generic plan reads road_events_open_feed alone, as its custom plan does; with 0375's definition it ANDs the index with road_events_open", async () => {
    const [generic, custom, generic0375, rows, rows0375] = await t.planted(async (c) => {
      await plant(c);
      const g = await genericPlan(c);
      const cu = await customPlan(c);
      const args = [new Date(), FEEDS.slice(0, 5)];
      const r = (await c.query({ text: `${NATIONAL} order by 1`, values: args })).rows;
      // 0375's definition on the same field: the control that shows the test tells the two apart
      await c.query("drop index public.road_events_feed_key_live");
      await c.query(DEF_0375.replace("CREATE INDEX", "create index"));
      const g0375 = await genericPlan(c);
      const r0375 = (await c.query({ text: `${NATIONAL} order by 1`, values: args })).rows;
      return [g, cu, g0375, r, r0375];
    });
    const scans = roadEventScans(generic);
    expect(scans, generic.join("\n")).toEqual(["Bitmap Heap Scan", "Bitmap Index Scan on road_events_open_feed"]);
    expect(scans, custom.join("\n")).toEqual(roadEventScans(custom));
    expect(generic.join("\n")).not.toMatch(/BitmapAnd|road_events_feed_key_live/);
    expect(generic0375.join("\n")).toMatch(/BitmapAnd/);
    expect(generic0375.join("\n")).toMatch(/Bitmap Index Scan on road_events_feed_key_live/);
    expect(generic0375.join("\n")).toMatch(/Bitmap Index Scan on road_events_open\b/);
    expect(rows.length).toBe(3334);
    expect(rows).toEqual(rows0375);
  }, 300_000);

  it("reads one feed's held publication time through it, a closed row counted", async () => {
    const [plan, held] = await t.planted(async (c) => {
      await plant(c);
      await c.query("set local random_page_cost = 1.1");
      await c.query(
        `insert into public.road_events (feed_key, source_id, publication_id, version, payload, feed_ts, closed_at, deleted_at) values
           ('feed_00', 'S', 'closed', 1, '{}', now() + interval '1 hour', now(), null),
           ('feed_00', 'S', 'deleted', 1, '{}', now() + interval '2 hours', null, now())`,
      );
      await c.query(`prepare t_held(text) as ${HELD}`);
      const p = (await c.query<{ "QUERY PLAN": string }>("explain (costs off) execute t_held('feed_00')")).rows.map((x) => x["QUERY PLAN"]).join("\n");
      const h = (await c.query<{ ok: boolean }>("select max(feed_ts) = now() + interval '1 hour' as ok from road_events_live where feed_key = 'feed_00'")).rows[0]?.ok;
      return [p, h];
    });
    expect(plan).toMatch(/Index (Only )?Scan using road_events_feed_key_live on road_events|Bitmap Index Scan on road_events_feed_key_live/);
    expect(plan).not.toMatch(/Seq Scan on road_events/);
    expect(held).toBe(true);
  }, 300_000);

  it("keeps a sighting (feed_ts and last_seen_at rewritten) a heap-only update", async () => {
    await t.planted(async (c) => {
      await c.query("alter table public.road_events set (fillfactor = 50)");
      await c.query(
        `insert into public.road_events (feed_key, source_id, publication_id, version, payload, feed_ts)
         select 'feed_00', 'S', 'h' || g, 1, '{}', timestamptz '2026-12-13 00:00Z' from generate_series(1, 50) g`,
      );
      const n = (await c.query("update public.road_events set feed_ts = feed_ts + interval '5 minutes', last_seen_at = now() where feed_key = 'feed_00'")).rowCount;
      const counted = (await c.query<{ upd: string; hot: string }>(
        "select pg_stat_get_xact_tuples_updated(c.oid)::text as upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::text as hot from pg_class c where c.oid = 'public.road_events'::regclass",
      )).rows[0];
      expect(n).toBe(50);
      expect(counted).toEqual({ upd: "50", hot: "50" });
    });
  });

  it("run again keeps everything, outside a transaction; 0375's definition or an INVALID index of its name is built again", async () => {
    // production's case: 0375's index in place when 0376 applies
    await t.pool.query("drop index public.road_events_feed_key_live");
    await t.pool.query(DEF_0375.replace("CREATE INDEX", "create index"));
    await reapply(t, service(), FILE);
    expect(await indexRow()).toEqual([{ def: DEF, valid: true }]);
    // an INVALID index of exactly 0376's definition (a concurrent build of this file that failed part-way): dropped
    // and built again, not kept because its definition already matches
    const oid = async (): Promise<number> => (await t.pool.query<{ o: number }>("select 'public.road_events_feed_key_live'::regclass::oid as o")).rows[0]!.o;
    const before = await oid();
    await t.pool.query("update pg_index set indisvalid = false where indexrelid = 'public.road_events_feed_key_live'::regclass");
    expect(await indexRow()).toEqual([{ def: DEF, valid: false }]);
    await reapply(t, service(), FILE);
    expect(await oid()).not.toBe(before);
    expect(await indexRow()).toEqual([{ def: DEF, valid: true }]);
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: "road_events_feed_key_live",
      table: "road_events",
      plant: "insert into public.road_events (feed_key, source_id, publication_id, version, payload) values ('boom', 'S', 'boom', 1, '{}')",
      failsOn: "feed_key = 'boom'",
      unplant: "delete from public.road_events where feed_key = 'boom'",
      indexRow,
      def: DEF,
    });
  }, 300_000);
});
