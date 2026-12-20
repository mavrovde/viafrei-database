/**
 * 0387: the tables over 100 000 rows that take updates or deletes are vacuumed after 1 000 + 4 % dead rows, and
 * trips, stops (fillfactor 70), weather_warnings and road_events (80) leave room for heap-only updates
 * (viafrei-database #144, AC4).
 *
 *  - each table holds exactly the options it should: 0387's beside the ones it had (charging_point_status_newest's
 *    fillfactor), the analyse thresholds untouched;
 *  - stop_times keeps 0324's options, untouched by 0387 (test/prod-fixes-1122 holds them too);
 *  - the tables earlier files set from measured rates keep theirs, and the platform's domains.* tables the defaults;
 *  - rows identical (AC7): a page of trips updated in place keeps its rows and, with room on the page, the update is
 *    heap-only.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0387 dead rows vacuum and fillfactor", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0387 test did not run");
    });
  });
}

const VACUUM = ["autovacuum_vacuum_scale_factor=0.04", "autovacuum_vacuum_threshold=1000"];

const WANT: Record<string, string[]> = {
  "public.trips": [...VACUUM, "fillfactor=70"],
  "public.stops": [...VACUUM, "fillfactor=70"],
  "public.weather_warnings": [...VACUUM, "fillfactor=80"],
  "public.road_events": [...VACUUM, "fillfactor=80"],
  "public.charging_point_status_newest": [...VACUUM, "fillfactor=80"],
  "public.charging_point_status_newest_delta": [...VACUUM, "fillfactor=80"],
  "public.road_weather_forecast": VACUUM,
  "public.translation_cache": VACUUM,
  "public.road_event_locations": VACUUM,
  "public.transit_stop_modes": VACUUM,
  "public.error_events": VACUUM,
  "public.ingest_runs": VACUUM,
  "public.autobahn_jam_hours": VACUUM,
  "public.charging_status_runs": VACUUM,
  "public.energy_page_slugs": VACUUM,
  "public.lorry_sevas": VACUUM,
};

describe.skipIf(url === undefined)("0387 dead rows vacuum and fillfactor", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "dead0387");
  const options = async (table: string): Promise<string[]> => {
    const r = await t.pool.query<{ o: string[] | null }>("select reloptions as o from pg_class where oid = $1::regclass", [table]);
    return [...(r.rows[0]?.o ?? [])].sort();
  };

  for (const [table, want] of Object.entries(WANT)) {
    it(`${table} holds ${want.join(", ")}`, async () => {
      expect(await options(table)).toEqual([...want].sort());
    });
  }

  it("keeps the thresholds earlier files set from measured rates, and the platform's tables at the defaults", async () => {
    expect(await options("public.charging_points")).toEqual(["autovacuum_vacuum_scale_factor=0.02", "fillfactor=60"]); // fillfactor: 0389
    expect(await options("public.stop_times")).toEqual(["autovacuum_vacuum_cost_limit=1000", "autovacuum_vacuum_scale_factor=0.1"]);
    expect(await options("public.charging_sites")).toEqual(["autovacuum_vacuum_scale_factor=0.02", "fillfactor=60"]);
    expect(await options("public.delfi_siri_et_calls_latest")).toContain("autovacuum_vacuum_threshold=1000000");
    expect(await options("domains.road_events")).toEqual([]);
    expect(await options("domains.transit_trip_updates_odbl")).toEqual([]);
  });

  it("a trip rewritten in place by the timetable load's upsert keeps its row and, with room on its page, stays heap-only", async () => {
    await t.pool.query("insert into feeds (provider, feed_version, gtfs_feed_key, source_feed) values ('pz', 'v', 77, 'fam_z')");
    await t.pool.query("insert into routes (gtfs_feed_key, id, route_type, short_name) values (77, 'r', 3, 'L')");
    // 2 000 rows fill several pages up to the fillfactor; the load then rewrites every fifth row. At 70 a page keeps 30 %
    // free, room for each rewritten row's new version beside it; at 100 a page is full and almost every new version
    // moves to another page, so the update is no longer heap-only.
    await t.pool.query(`insert into trips (gtfs_feed_key, id, route_id, service_id, headsign)
      select 77, 't' || lpad(g::text, 4, '0'), 'r', 'daily', 'Nach ' || lpad(g::text, 4, '0') from generate_series(1, 2000) g`);
    expect(Number((await t.pool.query<{ n: string }>("select count(distinct (ctid::text::point)[0]) n from trips where gtfs_feed_key = 77")).rows[0]?.n)).toBeGreaterThan(3);
    const before = (await t.pool.query("select id, route_id, service_id, headsign from trips where gtfs_feed_key = 77 order by id")).rows;
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      const h0 = Number((await c.query<{ n: string }>("select pg_stat_get_xact_tuples_hot_updated('public.trips'::regclass) n")).rows[0]?.n);
      await c.query(`insert into trips (gtfs_feed_key, id, route_id, service_id, headsign)
        select 77, 't' || lpad(g::text, 4, '0'), 'r', 'daily', 'Nach ' || lpad(g::text, 4, '0') from generate_series(5, 2000, 5) g
        on conflict (gtfs_feed_key, id) do update set route_id = excluded.route_id, service_id = excluded.service_id, headsign = excluded.headsign`);
      const h1 = Number((await c.query<{ n: string }>("select pg_stat_get_xact_tuples_hot_updated('public.trips'::regclass) n")).rows[0]?.n);
      await c.query("commit");
      expect(h1 - h0).toBe(400);
    } finally {
      await c.query("rollback").catch(() => undefined);
      c.release();
    }
    expect((await t.pool.query("select id, route_id, service_id, headsign from trips where gtfs_feed_key = 77 order by id")).rows).toEqual(before);
    await t.pool.query("delete from trips where gtfs_feed_key = 77");
    await t.pool.query("delete from routes where gtfs_feed_key = 77");
    await t.pool.query("delete from feeds where gtfs_feed_key = 77");
  });
});
