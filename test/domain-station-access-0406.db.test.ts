/**
 * 0406 (viafrei-database#21): domains.station_equipment_state and
 * stop_accessibility_odbl against the domain battery
 * (test/domain-suite.ts), and the read of the inactive equipment.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { expect, it } from "vitest";
import { ARRAY_DEFAULT, domainSuite, type RefusalCase, type Row, type SuiteTable, TZ } from "./domain-suite.js";

const TAIL = { source_publisher: "text", provider_updated_at: TZ, last_seen_at: TZ } as const;
const TAIL_ROW = { source_publisher: "Ein Verbund", provider_updated_at: "2026-12-20T04:00:00Z", last_seen_at: "2026-12-21T08:00:00Z" };

const STATE: Row = { external_id: "E-1", status: "available", state: "active", status_description: null, status_since: "2026-12-20T06:00:00Z", feed_ts: "2026-12-21T07:59:00Z", known_equipment: true, ...TAIL_ROW };
const ACCESS: Row = {
  external_id: "Q-1",
  geom_wkt: "POINT(6.9583 50.9430)",
  element_kind: "quay",
  stop_place_id: "de:05315:11201",
  dhid: "de:05315:11201:1:1",
  stop_ref: null,
  eva_no: "8000207",
  eva_nos: ["8000207"],
  station_name: "Köln Hbf",
  municipality: "Köln",
  quay_type: "railPlatform",
  quay_name: "Gleis 1",
  plate_code: "1",
  parent_quay_id: null,
  platform_height_raw: "76",
  platform_height_cm: 76,
  has_assessment: true,
  mobility_impaired_access: "true",
  step_free_access: "true",
  wheelchair_access: "true",
  lift_free_access: "false",
  escalator_free_access: "true",
  stair_free_access: "false",
  ramp_free_access: "true",
  tactile_guidance: "true",
  audible_signals: "true",
  visual_signs: "true",
  guide_dog_access: "true",
  level_access_into_vehicle: "partial",
  validated: true,
  collected_by: "Ein Erheber",
  platforms: 2,
  platforms_height_known: 2,
  platform_height_min_cm: 55,
  platform_height_max_cm: 76,
  platforms_guidance: 1,
  platforms_level_boarding: 1,
  platforms_ramp_boarding: 0,
  platforms_limited_boarding: 1,
  platforms_no_step_free: 0,
  lifts: 2,
  lift_door_min_cm: 90,
  lift_cabin_min_width_cm: 110,
  lift_cabin_min_length_cm: 140,
  ramps: 1,
  ramp_max_slope_pct: 6.25,
  stairs: 2,
  escalators: 1,
  entrances: 3,
  entrances_lift: 1,
  step_free: "partial",
  publisher_note: null,
  ...TAIL_ROW,
};
const ODBL: Row = {
  external_id: "de:14612:28",
  geom_wkt: "POINT(13.7320 51.0404)",
  dhid: "de:14612:28",
  source_stop_ids: ["28"],
  name: "Dresden Hbf",
  quays: 4,
  quays_rail: 2,
  quays_height_known: 3,
  quay_height_min_cm: 18,
  quay_height_max_cm: 55.5,
  quays_high_kerb: 1,
  quays_tactile: 2,
  quays_portable_ramp: 0,
  quays_platform_lift: 0,
  lifts: 1,
  lift_cabin_min_width_cm: 100,
  lift_cabin_min_length_cm: 120,
  ramps: 0,
  ramp_max_slope_pct: null,
  stairs: 2,
  escalators: 0,
  published_at: "2026-12-01T00:00:00Z",
  ...TAIL_ROW,
};

const ACCESS_COLS: Record<string, string> = {};
for (const [k, v] of Object.entries(ACCESS)) {
  if (k === "external_id" || k === "geom_wkt") continue;
  ACCESS_COLS[k] = typeof v === "number" ? (["platform_height_min_cm", "platform_height_max_cm", "ramp_max_slope_pct"].includes(k) ? "numeric" : "integer") : typeof v === "boolean" ? "boolean" : Array.isArray(v) ? "jsonb" : "text";
}
Object.assign(ACCESS_COLS, TAIL);
const COUNT_COLS = ["quays", "quays_rail", "quays_height_known", "quays_high_kerb", "quays_tactile", "quays_portable_ramp", "quays_platform_lift", "lifts", "ramps", "stairs", "escalators"];

const TABLES: readonly SuiteTable[] = [
  {
    name: "station_equipment_state",
    kind: "state",
    cols: { status: "text", state: "text", status_description: "text", status_since: TZ, feed_ts: TZ, known_equipment: "boolean", ...TAIL },
    required: ["status", "state", "status_since", "known_equipment"],
    own: ["c:geom_point", "c:known", "i:inactive_open", "i:feed_seen"],
    sample: STATE,
  },
  {
    name: "stop_accessibility_odbl",
    kind: "state",
    cols: {
      dhid: "text",
      source_stop_ids: "jsonb",
      name: "text",
      quays: "integer",
      quays_rail: "integer",
      quays_height_known: "integer",
      quay_height_min_cm: "numeric",
      quay_height_max_cm: "numeric",
      quays_high_kerb: "integer",
      quays_tactile: "integer",
      quays_portable_ramp: "integer",
      quays_platform_lift: "integer",
      lifts: "integer",
      lift_cabin_min_width_cm: "integer",
      lift_cabin_min_length_cm: "integer",
      ramps: "integer",
      ramp_max_slope_pct: "numeric",
      stairs: "integer",
      escalators: "integer",
      published_at: TZ,
      ...TAIL,
    },
    required: ["dhid", "source_stop_ids", "name", ...COUNT_COLS],
    defaults: { source_stop_ids: ARRAY_DEFAULT, ...Object.fromEntries(COUNT_COLS.map((k) => [k, "0"])) },
    own: ["c:geom_point", "c:source_stop_ids_array", "c:counts", "i:dhid_open"],
    sample: ODBL,
  },
];

const S = "station_equipment_state";
const O = "stop_accessibility_odbl";
const REFUSALS: readonly RefusalCase[] = [
  [S, { ...STATE, state: "broken" }, "23514", `${S}_known`],
  [S, { ...STATE, status_since: null }, "23502", "status_since"],
  [S, { ...STATE, known_equipment: null }, "23502", "known_equipment"],
  [O, { ...ODBL, quays_rail: 5 }, "23514", `${O}_counts`],
  [O, { ...ODBL, stairs: -1 }, "23514", `${O}_counts`],
  [O, { ...ODBL, source_stop_ids: "28" }, "23514", `${O}_source_stop_ids_array`],
  [O, { ...ODBL, name: null }, "23502", "name"],
  [O, { ...ODBL, dhid: null }, "23502", "dhid"],
];

domainSuite({
  title: "0406 station equipment and stop accessibility",
  version: 406,
  file: "0406_domain_station_access.sql",
  suffix: "station_access",
  tables: TABLES,
  refusals: REFUSALS,
  old: ["station_equipment", "station_equipment_state", "station_accessibility", "bfrk_stops", "stop_access_odbl"],
  oldAdded: { station_equipment: ["station_no", "operator", "geom"], station_equipment_state: ["resume_at"] },
  extra: (t, h, catalogue) => {
    it("has the system columns of speed_cameras, then the domain columns, each in a type a writer declares", catalogue.columns);
    it("has the constraints and indexes of the convention, and each table its own", catalogue.shape);
    it("enables and forces row-level security; the state tables have the policies of speed_cameras, the ticks no update policy", catalogue.policies);
    it("has no merged view; grants the ingestor what speed_cameras grants on a state table, select and insert on a tick table, and no reader anything", catalogue.grants);
    it("partitions each tick table by day with no default partition and gives it its retention row; no state table is partitioned", catalogue.partitions);

    it("finds the inactive equipment through its index", async () => {
      await t.planted(async (c) => {
        await c.query(
          `insert into domains.station_equipment_state (source_id, external_id, status, state, status_since, known_equipment)
           select 'station-equipment-state-a', 'E' || g, 's', case when g % 50 = 0 then 'inactive' else 'active' end, now(), true from generate_series(1, 6000) g`,
        );
        await c.query("analyze domains.station_equipment_state");
        await c.query("set local enable_seqscan = off");
        const plan = async (q: string): Promise<string> => (await c.query<{ "QUERY PLAN": string }>(`explain ${q}`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
        expect(await plan("select external_id from domains.station_equipment_state where state = 'inactive' and closed_at is null")).toContain("station_equipment_state_inactive_open");
      });
    });
  },
});
