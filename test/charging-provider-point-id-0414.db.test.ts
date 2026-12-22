/**
 * 0414: charging_points_provider_point_id, a B-tree on charging_points (provider_point_id) of the points with an id and
 * not deleted (viafrei-api's charging status twins, probed by the id alone).
 *
 *  - the index exists, VALID, with its definition;
 *  - the twins' probe takes it under the custom and the generic plan, with no sequential read and not the
 *    (source_feed, provider_point_id) index, and answers the rows it answers without it;
 *  - a deleted point is not in it, and a restatement of a point (last_seen_at) stays a heap-only update;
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
  describe("0414 charging provider point id", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0414 test did not run");
    });
  });
}

const FILE = "0414_charging_points_provider_point_id_index.sql";
const DEF =
  "CREATE INDEX charging_points_provider_point_id ON public.charging_points USING btree (provider_point_id) WHERE ((provider_point_id IS NOT NULL) AND (deleted_at IS NULL))";
// The twins' probe by the id alone, as the migration's head writes it.
const PROBE = `select h.source_feed, h.point_key
    from charging_points h
   where h.provider_point_id = $1
     and h.source_feed <> $2
     and h.deleted_at is null and h.closed_at is null
     and coalesce(h.confidentiality, 'noRestriction') = 'noRestriction'
   order by 1, 2`;
const ID = "0b6f6d2c-1007-4a1e-9c33-5f2a7c0e9d17";

/**
 * Four feeds, 200 sites each, 100 points a site (80 000 points). Every 20th point carries one of 2 000 UUIDs, so
 * each id is on two points; every other point carries an id of its own or none. The id ID is on four points, one per
 * feed: one deleted, one closed, one confidential; the probe from feed t0 answers the one left (feed t3).
 */
const PLANT = `
  insert into charging_sites (source_feed, site_id, geom)
    select 't' || f, 's' || s, ST_SetSRID(ST_MakePoint(9.9 + s * 0.0001, 53.5), 4326)::geography
      from generate_series(0, 3) f, generate_series(1, 200) s;
  insert into charging_points (source_feed, point_key, site_id, geom, provider_point_id)
    select 't' || f, 'p' || f || '-' || g, 's' || (1 + g % 200), ST_SetSRID(ST_MakePoint(9.9, 53.5), 4326)::geography,
           case when g % 20 = 0 then '0b6f6d2c-' || lpad((g / 20 % 2000)::text, 4, '0') || '-4a1e-9c33-5f2a7c0e9d00'
                when g % 3 = 0 then 'own-' || f || '-' || g end
      from generate_series(0, 3) f, generate_series(1, 20000) g;
  insert into charging_points (source_feed, point_key, site_id, geom, provider_point_id, deleted_at, closed_at, confidentiality)
    values ('t0', 'twin0', 's1', ST_SetSRID(ST_MakePoint(9.9, 53.5), 4326)::geography, '${ID}', null, null, null),
           ('t1', 'twin1', 's1', ST_SetSRID(ST_MakePoint(9.9, 53.5), 4326)::geography, '${ID}', now(), null, null),
           ('t2', 'twin2', 's1', ST_SetSRID(ST_MakePoint(9.9, 53.5), 4326)::geography, '${ID}', null, now(), 'restrictedToClosedUsers'),
           ('t3', 'twin3', 's1', ST_SetSRID(ST_MakePoint(9.9, 53.5), 4326)::geography, '${ID}', null, null, null)`;
const CLEAN = "delete from charging_points where source_feed like 't_'; delete from charging_sites where source_feed like 't_'";

describe.skipIf(url === undefined)("0414 charging provider point id", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "charging0414");
  const q = async <T = Record<string, unknown>>(sql: string): Promise<T[]> => (await t.pool.query(sql)).rows as T[];
  const indexRow = (): Promise<unknown[]> =>
    q("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.charging_points_provider_point_id'::regclass");

  it("holds charging_points_provider_point_id VALID with its definition", async () => {
    expect(await indexRow()).toEqual([{ def: DEF, valid: true }]);
  });

  it("the twins' probe takes it under the custom and the generic plan, and answers the rows it answers without it", async () => {
    await takesItsIndex(t, {
      seed: async () => {
        await t.pool.query(CLEAN);
        await t.pool.query(PLANT);
        await t.pool.query("analyze charging_points");
      },
      prepare: `prepare w(text, text) as ${PROBE}`,
      exec: `execute w('${ID}', 't0')`,
      rows: 1,
      index: /(using|on) charging_points_provider_point_id\b/,
      seq: /Seq Scan on charging_points|(using|on) charging_points_provider_point\b(?!_id)/,
      drop: "drop index public.charging_points_provider_point_id",
      clean: CLEAN,
    });
    await t.pool.query(PLANT);
    expect(await q(`select source_feed, point_key from (${PROBE.replace("$1", `'${ID}'`).replace("$2", "'t0'")}) x`)).toEqual([
      { source_feed: "t3", point_key: "twin3" },
    ]);
    await t.pool.query(CLEAN);
  }, 300_000);

  it("leaves a deleted point and a point without an id out, and a restatement of a point stays heap-only", async () => {
    await t.pool.query(CLEAN);
    await t.pool.query(PLANT);
    // the deleted rows of the earlier plants are gone, so the rebuild below counts the live entries alone
    await t.pool.query("vacuum analyze charging_points");
    // every point with an id and not deleted is an entry, the one deleted twin is not: a build writes its exact count
    // to reltuples, where a vacuum or an analyze may leave an estimate
    await t.pool.query("reindex index public.charging_points_provider_point_id");
    const [n] = await q<{ ids: number; live: number; entries: number }>(
      `select (select count(*)::int from charging_points where provider_point_id is not null) ids,
              (select count(*)::int from charging_points where provider_point_id is not null and deleted_at is null) live,
              (select reltuples::int from pg_class where oid = 'public.charging_points_provider_point_id'::regclass) entries`,
    );
    expect(n!.entries).toBe(n!.live);
    expect(n!.ids - n!.live).toBe(1);

    const u = await t.pool.connect();
    try {
      await u.query("begin");
      // points 100 apart, so none shares its page with another: a page has room for some new versions (fillfactor 60), not for all
      const n = (await u.query("update charging_points set last_seen_at = last_seen_at + interval '1 minute' where source_feed = 't1' and point_key like 'p1-%00'")).rowCount;
      const counted = (await u.query<{ upd: string; hot: string }>(
        "select pg_stat_get_xact_tuples_updated(c.oid)::text as upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::text as hot from pg_class c where c.oid = 'public.charging_points'::regclass",
      )).rows[0];
      expect(n).toBeGreaterThan(0);
      expect(counted).toEqual({ upd: String(n), hot: String(n) });
    } finally {
      await u.query("rollback");
      u.release();
    }
    await t.pool.query(CLEAN);
  }, 300_000);

  it("run again keeps everything, outside a transaction; an INVALID index of its name is built again", async () => {
    // A concurrent build that fails part-way leaves an INVALID index of the name: its expression divides by zero on one row.
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: "charging_points_provider_point_id",
      table: "charging_points",
      plant: `insert into charging_sites (source_feed, site_id, geom) values ('tb', 'sb', ST_SetSRID(ST_MakePoint(9.9, 53.5), 4326)::geography);
              insert into charging_points (source_feed, point_key, site_id, geom) values ('tb', 'boom', 'sb', ST_SetSRID(ST_MakePoint(9.9, 53.5), 4326)::geography)`,
      failsOn: "point_key = 'boom'",
      unplant: "delete from charging_points where source_feed = 'tb'; delete from charging_sites where source_feed = 'tb'",
      indexRow,
      def: DEF,
    });
  });
});
