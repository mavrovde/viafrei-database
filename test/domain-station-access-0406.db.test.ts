/**
 * 0406 (viafrei-database#21): domains.station_equipment, station_equipment_state,
 * stop_accessibility and stop_accessibility_odbl against the domain battery
 * (test/domain-suite.ts), and the reads by station the old indexes served.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { expect, it } from "vitest";
import { ARRAY_DEFAULT, domainSuite, type RefusalCase, type Row, type SuiteTable, TZ } from "./domain-suite.js";

const TAIL = { source_publisher: "text", provider_updated_at: TZ, last_seen_at: TZ } as const;
const TAIL_ROW = { source_publisher: "Ein Verbund", provider_updated_at: "2026-12-20T04:00:00Z", last_seen_at: "2026-12-21T08:00:00Z" };

const EQUIPMENT: Row = {
  external_id: "E-1",
  geom_wkt: "POINT(6.9583 50.9430)",
  kind: "elevator",
  equipment_no: "10500001",
  stop_place_id: "de:05315:11201",
  eva_no: "8000207",
  station_name: "Köln Hbf",
  description: "zu Gleis 1",
  info_url: "https://example.org/e1",
  wheelchair_passable: true,
  ...TAIL_ROW,
};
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
    name: "station_equipment",
    kind: "state",
    cols: { kind: "text", equipment_no: "text", stop_place_id: "text", eva_no: "text", station_name: "text", description: "text", info_url: "text", wheelchair_passable: "boolean", ...TAIL },
    required: ["kind"],
    own: ["c:geom_point", "c:kind_known", "c:eva_digits", "i:eva_open", "i:stop_place_open", "i:dhid_open"],
    sample: EQUIPMENT,
  },
  {
    name: "station_equipment_state",
    kind: "state",
    cols: { status: "text", state: "text", status_description: "text", status_since: TZ, feed_ts: TZ, known_equipment: "boolean", ...TAIL },
    required: ["status", "state", "status_since", "known_equipment"],
    own: ["c:geom_point", "c:known", "i:inactive_open", "i:feed_seen"],
    sample: STATE,
  },
  {
    name: "stop_accessibility",
    kind: "state",
    cols: ACCESS_COLS,
    required: ["element_kind", "eva_nos"],
    defaults: { eva_nos: ARRAY_DEFAULT },
    own: ["c:geom_point", "c:kind_known", "c:eva_digits", "c:eva_nos_array", "c:height_credible", "c:quay_fields", "c:counts", "c:boarding", "c:entrances", "c:step_free", "i:dhid_open", "i:stop_place_open"],
    sample: ACCESS,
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

const E = "station_equipment";
const S = "station_equipment_state";
const X = "stop_accessibility";
const O = "stop_accessibility_odbl";
const STOP: Row = { ...ACCESS, element_kind: "stop", quay_type: null, quay_name: null, plate_code: null, platform_height_raw: null };
const REFUSALS: readonly RefusalCase[] = [
  [E, { ...EQUIPMENT, kind: "lift" }, "23514", `${E}_kind_known`],
  [E, { ...EQUIPMENT, kind: null }, "23502", "kind"],
  [E, { ...EQUIPMENT, eva_no: "80002" }, "23514", `${E}_eva_digits`],
  [E, { ...EQUIPMENT, geom_wkt: "LINESTRING(7 51, 7.1 51.1)" }, "23514", `${E}_geom_point`],
  [S, { ...STATE, state: "broken" }, "23514", `${S}_known`],
  [S, { ...STATE, status_since: null }, "23502", "status_since"],
  [S, { ...STATE, known_equipment: null }, "23502", "known_equipment"],
  [X, { ...STOP, element_kind: "entrance" }, "23514", `${X}_kind_known`],
  [X, { ...STOP, quay_type: "railPlatform" }, "23514", `${X}_quay_fields`],
  [X, { ...STOP, platform_height_raw: "76" }, "23514", `${X}_quay_fields`],
  [X, { ...ACCESS, eva_no: "8000207x" }, "23514", `${X}_eva_digits`],
  [X, { ...ACCESS, eva_nos: { a: 1 } }, "23514", `${X}_eva_nos_array`],
  [X, { ...ACCESS, platform_height_cm: 201 }, "23514", `${X}_height_credible`],
  [X, { ...ACCESS, platform_height_cm: 0 }, "23514", `${X}_height_credible`],
  [X, { ...ACCESS, platforms_height_known: 3 }, "23514", `${X}_counts`],
  [X, { ...ACCESS, lifts: -1 }, "23514", `${X}_counts`],
  [X, { ...ACCESS, platforms_ramp_boarding: 1 }, "23514", `${X}_boarding`],
  [X, { ...ACCESS, entrances_lift: 4 }, "23514", `${X}_entrances`],
  [X, { ...ACCESS, step_free: "no" }, "23514", `${X}_step_free`],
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
  extra: (t, h, catalogue) => {
    it("has the system columns of speed_cameras, then the domain columns, each in a type a writer declares", catalogue.columns);
    it("has the constraints and indexes of the convention, and each table its own", catalogue.shape);
    it("enables and forces row-level security; the state tables have the policies of speed_cameras, the ticks no update policy", catalogue.policies);
    it("has no merged view; grants the ingestor what speed_cameras grants on a state table, select and insert on a tick table, and no reader anything", catalogue.grants);
    it("partitions each tick table by day with no default partition and gives it its retention row; no state table is partitioned", catalogue.partitions);

    it("takes a stop survey row with no quay fields, and a stop place's assessment with no counts", async () => {
      await t.asSource(h.src(X), async (c) => {
        const none = Object.fromEntries(Object.keys(ACCESS).filter((k) => /^(platforms|lifts|ramps|stairs|escalators|entrances)/.test(k)).map((k) => [k, null]));
        const rows = await h.write(c, h.byName(X), h.src(X), [
          { ...STOP, external_id: "de:05315:11201" },
          { ...ACCESS, ...none, external_id: "SP-1", element_kind: "stop_place", quay_type: null, quay_name: null, plate_code: null, platform_height_raw: null, platform_height_cm: null },
        ]);
        expect(rows.rows).toEqual([{ inserted: true }, { inserted: true }]);
      });
    });

    it("finds the open equipment of a station by EVA number, stop place and DHID, and the inactive ones, through their indexes", async () => {
      await t.planted(async (c) => {
        await c.query(
          `insert into domains.station_equipment (source_id, external_id, kind, stop_place_id, eva_no, closed_at)
           select 'station-equipment-a', 'E' || g, 'elevator', 'dhid:de:05315:' || (g % 900) || ':1', (8000000 + g % 900)::text, case when g % 4 = 0 then now() end
             from generate_series(1, 6000) g`,
        );
        await c.query(
          `insert into domains.station_equipment_state (source_id, external_id, status, state, status_since, known_equipment)
           select 'station-equipment-state-a', 'E' || g, 's', case when g % 50 = 0 then 'inactive' else 'active' end, now(), true from generate_series(1, 6000) g`,
        );
        await c.query("analyze domains.station_equipment");
        await c.query("analyze domains.station_equipment_state");
        await c.query("set local enable_seqscan = off");
        const plan = async (q: string): Promise<string> => (await c.query<{ "QUERY PLAN": string }>(`explain ${q}`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
        expect(await plan("select external_id from domains.station_equipment where eva_no = '8000207' and closed_at is null")).toContain("station_equipment_eva_open");
        expect(await plan("select external_id from domains.station_equipment where stop_place_id = 'dhid:de:05315:7:1' and closed_at is null")).toContain("station_equipment_stop_place_open");
        expect(
          await plan("select external_id from domains.station_equipment where substring(stop_place_id, '^(?:dhid:)?([a-z]{2}:[0-9]{5}:[0-9]+)') = 'de:05315:7' and closed_at is null"),
        ).toContain("station_equipment_dhid_open");
        expect(await plan("select external_id from domains.station_equipment_state where state = 'inactive' and closed_at is null")).toContain("station_equipment_state_inactive_open");
      });
    });
  },
});
