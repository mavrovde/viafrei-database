/**
 * 0385: 53 non-unique indexes no statement reads, dropped (viafrei-database #144, AC1).
 *
 *  - at head none of them exists, and the indexes the file's header keeps on purpose still do;
 *  - the file bounds each drop's lock wait: lock_timeout set before the first drop, reset at its end;
 *  - over a database that holds every one (the rollback's definitions, production's case) the file drops them all,
 *    outside a transaction, and run again it is a no-op;
 *  - rows identical (AC7): the run history's newest finished runs per provider, read with the dropped indexes in place
 *    and after the drop, are the same rows.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { migratedSuite, reapply } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0385 unused indexes dropped", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0385 test did not run");
    });
  });
}

const FILE = "0385_drop_unused_indexes.sql";

/** The 53 indexes, as the issue's production reading named them (schema-qualified). */
const DROPPED = [
  "control.changes_budget", "control.refusals_budget", "control.refusals_subject",
  "public.ags_regions_geom_gist", "public.ags_regions_name_trgm", "public.alarm_episodes_cleared_at_idx",
  "public.bfrk_stops_geom", "public.charging_points_contract_site", "public.charging_sites_contract_location",
  "public.delfi_service_alerts_open_kreise", "public.feed_runs_feed_changed", "public.feed_runs_feed_refused",
  "public.fuel_station_watch_due_idx", "public.fuel_stations_detail_stale", "public.hh_cameras_open_geom",
  "public.hh_roadwork_versions_observed", "public.ingest_runs_provider_changed", "public.ingest_runs_provider_finished",
  "public.ingest_runs_provider_refused", "public.lez_zone_versions_observed", "public.lez_zones_open_geom",
  "public.los_lane_sites_site_open",
  "public.los_sites_geom_gist", "public.oom_kills_container_killed", "public.opendata_roadwork_versions_observed",
  "public.ops_requests_pending", "public.ops_requests_target", "public.osm_pois_everyday_geom", "public.osm_pois_place_name",
  "public.osm_streets_lo_secondary", "public.osm_streets_lo_trunk", "public.parking_facilities_bysa_road",
  "public.parking_facilities_contract_id", "public.parking_facilities_odbl_contract_id",
  "public.parking_facilities_odbl_contract_location", "public.parking_facilities_odbl_road",
  "public.parking_facilities_sid_contract_id", "public.parking_facilities_sid_contract_location",
  "public.parking_facilities_station", "public.parking_sites_deleted", "public.parking_sites_geom_gist",
  "public.road_event_locations_deleted", "public.road_events_entry_records_unfilled",
  "public.road_events_entry_static_unfilled", "public.source_schedule_host", "public.station_accessibility_stop_place",
  "public.station_equipment_equipment_no", "public.stop_access_odbl_geom", "public.stops_contract_stop_place",
  "public.stops_name_trgm", "public.watch_events_created", "public.watches_open_by_kind", "public.weather_warnings_en_live_base",
];

/** Unscanned too, but kept by the header's reasons: a rare job, a recent build, a reader still named, a future feed. */
const KEPT = [
  "public.osm_addresses_postcode", "public.osm_addresses_open_land", "public.osm_streets_open_land",
  "public.osm_speed_cameras_open_land", "public.energy_page_keys_feed", "public.place_website_checks_checked_at",
  "public.fuel_station_watch_sample_stratum", "public.stops_contract_name_order", "public.stops_contract_area_key",
  "public.road_events_geom_gist", "public.osm_pois_kind", "public.lorry_long_network_road_open", "public.lorry_ivm_geom_open",
  "public.watches_session", "public.parking_facilities_odbl_geom_gist", "public.parking_facilities_sid_geom_gist",
  "public.lorry_city_contract_geography", "public.lorry_hb_contract_geography", "public.lorry_ivm_contract_geography",
  "public.lorry_long_network_contract_geography", "public.lorry_sevas_contract_geography",
];

/** 0452 dropped this table, so its index cannot come back. */
const TABLE_GONE = "public.weather_warnings_en";

const sql = readFileSync(new URL(`../db/migrations/${FILE}`, import.meta.url), "utf8");

describe.skipIf(url === undefined)("0385 unused indexes dropped", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "idx0385");
  const present = async (names: string[]): Promise<string[]> =>
    (await t.pool.query<{ n: string }>(`select n from unnest($1::text[]) n where to_regclass(n) is not null order by n collate "C"`, [names])).rows.map((r) => r.n);
  /** The rollback's create lines, one for each dropped index whose table stands. */
  const rollback = sql.split("\n").filter((l) => l.startsWith("--   create index concurrently") && !l.includes(TABLE_GONE)).map((l) => l.replace(/^--\s+/, ""));
  const NEWEST = `select x.provider, x.id, x.status from (select r.provider, r.id, r.status,
       row_number() over (partition by r.provider order by r.finished_at desc, r.id) rn
       from ingest_runs r where r.finished_at is not null and r.budget_hit is null and coalesce(r.rows, 0) > 0) x
     where x.rn <= 3 order by 1, 2`;

  it("drops all 53, each named once by a drop of the file", () => {
    expect(DROPPED).toHaveLength(53);
    const drops = [...sql.replace(/--[^\n]*/g, "").matchAll(/drop index concurrently if exists ([a-z_.]+);/g)].map((m) => m[1]);
    expect([...drops].sort()).toEqual([...DROPPED].sort());
  });

  it("at head none of them exists, and the kept ones do", async () => {
    expect(await present(DROPPED)).toEqual([]);
    expect(await present(KEPT)).toEqual([...KEPT].sort());
  });

  it("bounds each drop's lock wait: lock_timeout set before the first drop, reset at the end", () => {
    const body = sql.replace(/--[^\n]*/g, "");
    const set = body.indexOf("set lock_timeout = '5s';");
    expect(set).toBeGreaterThan(-1);
    expect(set).toBeLessThan(body.indexOf("drop index concurrently"));
    expect(body.trimEnd().endsWith("reset lock_timeout;")).toBe(true);
  });

  it("drops every one from a database that holds them (production's case), outside a transaction, with the same rows", async () => {
    await t.pool.query(
      `insert into ingest_runs (provider, started_at, finished_at, status, rows, budget_hit)
       select 'p' || (g % 4), now() - g * interval '1 minute', now() - g * interval '1 minute' + interval '5 seconds',
              case when g % 3 = 0 then 'error' else 'ok' end, g % 5, case when g % 7 = 0 then 'ceiling' end
         from generate_series(1, 400) g`,
    );
    expect(rollback).toHaveLength(52);
    for (const create of rollback) await t.pool.query(create);
    expect(await present(DROPPED)).toEqual(DROPPED.filter((n) => !n.includes(TABLE_GONE)).sort());
    await t.pool.query("analyze ingest_runs");
    const before = (await t.pool.query(NEWEST)).rows;
    expect(before.length).toBeGreaterThan(0);
    await reapply(t, service(), FILE);
    expect(await present(DROPPED)).toEqual([]);
    expect((await t.pool.query(NEWEST)).rows).toEqual(before);
  });

  it("run again where they are already gone is a no-op", async () => {
    await reapply(t, service(), FILE);
    expect(await present(DROPPED)).toEqual([]);
    expect(await present(KEPT)).toEqual([...KEPT].sort());
  });
});
