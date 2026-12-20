/**
 * 0391 and 0392.
 *
 *  - 0391: charging_points' nine indexes rebuilt concurrently, the same definitions under the same names, valid; a
 *    re-run drops what a rebuild that failed part-way left (an INVALID <index>_ccnew, an <index>_ccold) first;
 *  - 0392: the fourteen domain _merged views and four public views no statement reads, and the domain charging tables
 *    nothing writes, are gone, with the tick table's retention row; the ten _merged views something still names stay,
 *    and the partition maker runs without the dropped tick table.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { migratedSuite, reapply } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0391-0392 charging reindex and drops", "0391-0392");

const FILE = "0391_charging_points_reindex.sql";
const NINE = ["open_site", "contract_count", "pkey", "provider_point", "site", "evse", "evse_norm", "open_feed", "operator"].map((x) => `charging_points_${x}`);

const GONE_MERGED = [
  "charging_points", "hydrogen_stations", "parking_facilities", "parking_facilities_bysa", "parking_facilities_odbl", "parking_facilities_sid",
  "road_context_features", "road_events", "road_weather_stations", "street_bay_state", "street_bays", "weather_warnings", "weather_warnings_en", "webcams",
].map((x) => `domains.${x}_merged`);
const GONE_PUBLIC = ["motorway_summary_live", "service_alert_lands_live", "transit_station_live", "weather_warnings_area_live_de"].map((x) => `public.${x}`);
const KEPT_MERGED = [
  "road_works", "route_recommendations", "speed_cameras", "transit_agencies_odbl", "transit_routes_odbl", "transit_service_dates_odbl",
  "transit_stop_times_odbl", "transit_stops_odbl", "transit_trip_updates_odbl", "transit_trips_odbl",
].map((x) => `domains.${x}_merged`);

describe.skipIf(url === undefined)("0391-0392 charging reindex and drops", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "chre0391");

  const indexes = async (): Promise<{ name: string; def: string; valid: boolean }[]> =>
    (
      await t.pool.query<{ name: string; def: string; valid: boolean }>(
        `select c.relname as name, pg_get_indexdef(i.indexrelid) as def, i.indisvalid as valid
           from pg_index i join pg_class c on c.oid = i.indexrelid
          where i.indrelid = 'public.charging_points'::regclass order by 1`,
      )
    ).rows;
  const oids = async (): Promise<Record<string, number>> =>
    Object.fromEntries(
      (await t.pool.query<{ n: string; o: number }>("select relname n, oid::int o from pg_class where relname = any($1::text[])", [NINE])).rows.map((r) => [r.n, r.o]),
    );

  it("0391: the nine indexes are valid, under their names, and a re-run rebuilds each one with the same definition", async () => {
    const before = await indexes();
    for (const name of NINE) expect(before.find((x) => x.name === name), name).toMatchObject({ valid: true });
    expect(before.filter((x) => /_cc(new|old)\d*$/.test(x.name))).toEqual([]);
    const was = await oids();
    await reapply(t, service(), FILE);
    expect(await indexes()).toEqual(before);
    const now = await oids();
    for (const name of NINE) expect(now[name], name).not.toBe(was[name]);
  });

  it("0391: a re-run drops the INVALID _ccnew and the _ccold a failed rebuild left, and leaves none of its own", async () => {
    const before = await indexes();
    await t.pool.query("insert into public.charging_sites (source_feed, site_id, name, geom) values ('cc', 's1', 'Ladepark', st_setsrid(st_makepoint(9, 49), 4326)::geography)");
    await t.pool.query("insert into public.charging_points (source_feed, point_key, site_id, evse_id, geom) values ('cc', 'p1', 's1', 'DE*ABC*Ep1', st_setsrid(st_makepoint(9, 49), 4326)::geography)");
    await expect(t.pool.query("create index concurrently charging_points_open_site_ccnew on public.charging_points ((1 / (case when point_key = 'p1' then 0 else 1 end)))")).rejects.toThrow(/division by zero/);
    expect((await t.pool.query("select 1 from pg_index where indexrelid = to_regclass('public.charging_points_open_site_ccnew') and not indisvalid")).rowCount).toBe(1);
    await t.pool.query("create index charging_points_pkey_ccold on public.charging_points (point_key)");
    await reapply(t, service(), FILE);
    expect(await indexes()).toEqual(before);
    await t.pool.query("delete from public.charging_points where source_feed = 'cc'");
    await t.pool.query("delete from public.charging_sites where source_feed = 'cc'");
  });

  it("0392: the eighteen unread views and the two domain charging tables are gone, the ten named _merged views stay", async () => {
    const exists = async (names: string[]): Promise<string[]> =>
      (await t.pool.query<{ n: string }>("select n from unnest($1::text[]) n where to_regclass(n) is not null order by 1", [names])).rows.map((r) => r.n);
    expect(await exists([...GONE_MERGED, ...GONE_PUBLIC, "domains.charging_points", "domains.charging_point_status"])).toEqual([]);
    expect((await exists(KEPT_MERGED)).sort()).toEqual([...KEPT_MERGED].sort());
    const parts = await t.pool.query("select 1 from pg_class where relnamespace = 'domains'::regnamespace and relname ~ '^charging_point'");
    expect(parts.rowCount).toBe(0);
  });

  it("0392: no retention row names the dropped tick table, and the partition maker runs without it", async () => {
    const rows = await t.pool.query<{ s: string; n: string }>("select schema_name s, table_name n from public.partition_retention where table_name ~ '^charging' order by 1, 2");
    expect(rows.rows).toEqual([{ s: "public", n: "charging_point_status" }]);
    await t.pool.query("select ensure_daily_partitions()");
    expect((await t.pool.query("select 1 from pg_class where relnamespace = 'domains'::regnamespace and relname ~ '^charging_point'")).rowCount).toBe(0);
  });
});
