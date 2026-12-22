/**
 * 0419: opendata_roadworks_beside_traffic_anchor, a GiST on opendata_roadworks (anchor) of the open, answerable rows that
 * do not affect traffic (viafrei-api's no-stopping zones, permits and works beside the road near a point).
 *
 *  - the index exists, VALID, with its definition;
 *  - the read near a point takes it under the custom and the generic plan, with no sequential read, and answers the rows
 *    it answers without it: not the closed, the unanswerable and the traffic rows at the same point;
 *  - a restatement of a row (last_seen_at) stays a heap-only update;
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
  describe("0419 roadworks beside traffic", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0419 test did not run");
    });
  });
}

const FILE = "0419_opendata_roadworks_beside_traffic_index.sql";
const DEF =
  "CREATE INDEX opendata_roadworks_beside_traffic_anchor ON public.opendata_roadworks USING gist (anchor) WHERE ((closed_at IS NULL) AND answerable AND (NOT affects_traffic))";
const NEAR = `select site_id from opendata_roadworks
   where closed_at is null and answerable and not affects_traffic
     and anchor && st_expand(st_setsrid(st_makepoint($1, $2), 4326), 0.01)
     and st_dwithin(anchor::geography, st_setsrid(st_makepoint($1, $2), 4326)::geography, 500)
   order by 1`;

const COLS = "(source_feed, source_publisher, site_id, kind, title, props, geom, anchor, content_hash, first_seen_at, last_seen_at, affects_traffic, answerable, closed_at)";
const row = (id: string, x: string, y: string, affects: string, answerable: string, closed: string): string =>
  `select 'vf0419', 'test', ${id}, 'roadworks', 'T', '{}'::jsonb, p, p, 'h', now(), now(), ${affects}, ${answerable}, ${closed}
     from (select st_setsrid(st_makepoint(${x}, ${y}), 4326) p) q`;
/** 20 000 rows over the country, a third beside the traffic; at the point asked one of each kind, and one 2 km away. */
const PLANT = `
  insert into opendata_roadworks ${COLS}
    select r.* from generate_series(1, 20000) g, lateral (${row("'g' || g", "7 + (g % 200) * 0.03", "48 + (g / 200) * 0.05", "g % 3 <> 0", "true", "null::timestamptz")}) r;
  insert into opendata_roadworks ${COLS} ${row("'zone'", "9.991", "53.551", "false", "true", "null::timestamptz")};
  insert into opendata_roadworks ${COLS} ${row("'traffic'", "9.991", "53.551", "true", "true", "null::timestamptz")};
  insert into opendata_roadworks ${COLS} ${row("'silent'", "9.991", "53.551", "false", "false", "null::timestamptz")};
  insert into opendata_roadworks ${COLS} ${row("'closed'", "9.991", "53.551", "false", "true", "now()")};
  insert into opendata_roadworks ${COLS} ${row("'far'", "9.991", "53.569", "false", "true", "null::timestamptz")}`;
const CLEAN = "delete from opendata_roadworks where source_feed = 'vf0419'";

describe.skipIf(url === undefined)("0419 roadworks beside traffic", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "roadworks0419");
  const indexRow = async (): Promise<unknown[]> =>
    (await t.pool.query<Record<string, unknown>>("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.opendata_roadworks_beside_traffic_anchor'::regclass")).rows;

  it("holds opendata_roadworks_beside_traffic_anchor VALID with its definition", async () => {
    expect(await indexRow()).toEqual([{ def: DEF, valid: true }]);
  });

  it("the read near a point takes it under the custom and the generic plan, and answers the one row of its kind there", async () => {
    await takesItsIndex(t, {
      seed: async () => {
        await t.pool.query(PLANT);
        await t.pool.query("analyze opendata_roadworks");
        expect((await t.pool.query(NEAR, [9.99, 53.55])).rows).toEqual([{ site_id: "zone" }]);
      },
      prepare: `prepare r(float8, float8) as ${NEAR}`,
      exec: "execute r(9.99, 53.55)",
      rows: 1,
      index: /(using|on) opendata_roadworks_beside_traffic_anchor/,
      seq: /Seq Scan on opendata_roadworks/,
      drop: "drop index public.opendata_roadworks_beside_traffic_anchor",
      clean: CLEAN,
    });
  }, 300_000);

  it("a restatement of a row stays heap-only", async () => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query(`insert into opendata_roadworks ${COLS} ${row("'zone'", "9.991", "53.551", "false", "true", "null::timestamptz")}`);
      await c.query("update opendata_roadworks set last_seen_at = now() + interval '1 minute' where source_feed = 'vf0419'");
      const { rows } = await c.query(
        "select pg_stat_get_xact_tuples_updated(c.oid)::int upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::int hot from pg_class c where c.oid = 'public.opendata_roadworks'::regclass",
      );
      expect(rows).toEqual([{ upd: 1, hot: 1 }]);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("run again keeps everything, outside a transaction; an INVALID index of its name is built again", async () => {
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: "opendata_roadworks_beside_traffic_anchor",
      table: "opendata_roadworks",
      plant: `insert into opendata_roadworks ${COLS} ${row("'boom'", "9.991", "53.551", "false", "true", "null::timestamptz")}`,
      failsOn: "site_id = 'boom'",
      unplant: CLEAN,
      indexRow,
      def: DEF,
    });
  });
});
