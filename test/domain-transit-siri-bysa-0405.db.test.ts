/**
 * 0405 (viafrei-database#20): domains.transit_estimated_calls_bysa, the SIRI-ET
 * calls as day-partitioned ticks in which an unchanged call is skipped, and
 * domains.transit_service_alerts_bysa, against the domain battery
 * (test/domain-suite.ts) and the two reads the writer and a board make.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { expect, it } from "vitest";
import { ARRAY_DEFAULT, domainSuite, type RefusalCase, type Row, type SuiteTable, TZ } from "./domain-suite.js";

const now = new Date();
const at = (minutes: number): string => new Date(now.getTime() + minutes * 60_000).toISOString();
const DAY = now.toISOString().slice(0, 10);

const CALL: Row = {
  external_id: `${DAY}|J-1|de:05315:11201:1:1|1`,
  observed_at: at(0),
  feed_ts: at(-1),
  service_day: DAY,
  journey_ref: "J-1",
  stop_ref: "de:05315:11201:1:1",
  visit: 1,
  line: "S 11",
  category: "S",
  operator_ref: "DB",
  destination: "Bergisch Gladbach",
  aimed_arr: at(9),
  expected_arr: at(11),
  aimed_dep: at(10),
  expected_dep: at(12),
  delay_s: 120,
  platform: "1",
  recorded: false,
  cancelled: false,
  journey_cancelled: false,
  extra: false,
  vehicle_mode: "rail",
  content_hash: "9f2c41",
  source_run_id: 7,
};
const ALERT: Row = {
  external_id: "A-1",
  header: "Bauarbeiten",
  description: "Ersatzverkehr zwischen zwei Halten",
  cause: "CONSTRUCTION",
  effect: "DETOUR",
  url: "https://example.org/a1",
  active_from: "2026-12-20T05:00:00Z",
  active_to: "2026-12-24T22:00:00Z",
  active_periods: [{ from: "2026-12-20T05:00:00Z", to: "2026-12-24T22:00:00Z" }],
  route_ids: ["r-1"],
  line_names: ["S 11"],
  stop_ids: ["de:05315:11201"],
  kreise: ["05315"],
  lands: ["05"],
  placed_by: "route",
  dedupe_key: "d-1",
  message_ref: null,
  content_hash: "h-1",
  confidentiality: null,
  source_publisher: "Ein Verbund",
  provider_updated_at: "2026-12-20T04:00:00Z",
  last_seen_at: "2026-12-21T08:00:00Z",
};

const TABLES: readonly SuiteTable[] = [
  {
    name: "transit_estimated_calls_bysa",
    kind: "tick",
    cols: {
      feed_ts: TZ,
      service_day: "date",
      journey_ref: "text",
      stop_ref: "text",
      visit: "integer",
      line: "text",
      category: "text",
      operator_ref: "text",
      destination: "text",
      aimed_arr: TZ,
      expected_arr: TZ,
      aimed_dep: TZ,
      expected_dep: TZ,
      delay_s: "integer",
      platform: "text",
      recorded: "boolean",
      cancelled: "boolean",
      journey_cancelled: "boolean",
      extra: "boolean",
      vehicle_mode: "text",
      content_hash: "text",
      source_run_id: "bigint",
    },
    required: ["service_day", "journey_ref", "stop_ref", "visit", "recorded", "cancelled", "journey_cancelled", "extra", "content_hash"],
    defaults: { recorded: "false", cancelled: "false", journey_cancelled: "false", extra: "false" },
    own: ["c:geom_point", "c:visit", "c:delay", "c:content_hash_nonempty", "i:stop_aimed"],
    sample: CALL,
    retention: { keep_days: 1, archive: false },
  },
  {
    name: "transit_service_alerts_bysa",
    kind: "state",
    cols: {
      header: "text",
      description: "text",
      cause: "text",
      effect: "text",
      url: "text",
      active_from: TZ,
      active_to: TZ,
      active_periods: "jsonb",
      route_ids: "jsonb",
      line_names: "jsonb",
      stop_ids: "jsonb",
      kreise: "jsonb",
      lands: "jsonb",
      placed_by: "text",
      dedupe_key: "text",
      message_ref: "text",
      content_hash: "text",
      confidentiality: "text",
      source_publisher: "text",
      provider_updated_at: TZ,
      last_seen_at: TZ,
    },
    required: ["header", "active_periods", "route_ids", "line_names", "stop_ids", "kreise", "lands", "placed_by", "dedupe_key", "content_hash"],
    defaults: { active_periods: ARRAY_DEFAULT, route_ids: ARRAY_DEFAULT, line_names: ARRAY_DEFAULT, stop_ids: ARRAY_DEFAULT, kreise: ARRAY_DEFAULT, lands: ARRAY_DEFAULT, placed_by: "'none'::text" },
    own: ["c:geom_point", "c:placed_by", "c:arrays", "c:content_hash_nonempty", "i:lands_open"],
    sample: ALERT,
  },
];

const C = "transit_estimated_calls_bysa";
const A = "transit_service_alerts_bysa";
const REFUSALS: readonly RefusalCase[] = [
  [C, { ...CALL, visit: 0 }, "23514", `${C}_visit`],
  [C, { ...CALL, delay_s: 21_601 }, "23514", `${C}_delay`],
  [C, { ...CALL, delay_s: -21_601 }, "23514", `${C}_delay`],
  [C, { ...CALL, content_hash: "" }, "23514", `${C}_content_hash_nonempty`],
  [C, { ...CALL, content_hash: null }, "23502", "content_hash"],
  [C, { ...CALL, stop_ref: null }, "23502", "stop_ref"],
  [C, { ...CALL, geom_wkt: "LINESTRING(7 51, 7.1 51.1)" }, "23514", `${C}_geom_point`],
  [C, { ...CALL, external_id: "" }, "23514", `${C}_external_id_check`],
  [C, { ...CALL, observed_at: at(365 * 24 * 60) }, "23514", "no partition of relation"],
  [A, { ...ALERT, placed_by: "kreis" }, "23514", `${A}_placed_by`],
  [A, { ...ALERT, lands: { "05": true } }, "23514", `${A}_arrays`],
  [A, { ...ALERT, active_periods: "x" }, "23514", `${A}_arrays`],
  [A, { ...ALERT, content_hash: "" }, "23514", `${A}_content_hash_nonempty`],
  [A, { ...ALERT, header: null }, "23502", "header"],
  [A, { ...ALERT, geom_wkt: "LINESTRING(7 51, 7.1 51.1)" }, "23514", `${A}_geom_point`],
];

domainSuite({
  title: "0405 the SIRI-ET calls and service alerts under CC BY-SA",
  version: 405,
  file: "0405_domain_transit_siri_bysa.sql",
  suffix: "siri_bysa",
  tables: TABLES,
  refusals: REFUSALS,
  old: ["delfi_siri_et_calls", "vbn_siri_et_calls", "delfi_siri_et_calls_latest", "delfi_service_alerts"],
  extra: (t, h, catalogue) => {
    it("has the system columns of speed_cameras, then the domain columns, each in a type a writer declares", catalogue.columns);
    it("has the constraints and indexes of the convention, and each table its own", catalogue.shape);
    it("enables and forces row-level security; the state tables have the policies of speed_cameras, the ticks no update policy", catalogue.policies);
    it("has no merged view; grants the ingestor what speed_cameras grants on a state table, select and insert on a tick table, and no reader anything", catalogue.grants);
    it("partitions each tick table by day with no default partition and gives it its retention row; no state table is partitioned", catalogue.partitions);

    it("finds the newest row of a call by one backward read of the owner key, so an unchanged call is skipped and a changed one appended", async () => {
      const table = h.byName(C);
      await t.asSource(h.src(C), async (c) => {
        await h.write(c, table, h.src(C), [CALL, { ...CALL, observed_at: at(1), delay_s: 180, content_hash: "77ab01" }]);
        const newest = "select content_hash from domains.transit_estimated_calls_bysa where source_id = $1 and feed = 'default' and external_id = $2 order by observed_at desc limit 1";
        expect((await c.query<{ content_hash: string }>(newest, [h.src(C), CALL.external_id])).rows).toEqual([{ content_hash: "77ab01" }]);
      });
      await t.planted(async (c) => {
        await c.query(
          `insert into domains.transit_estimated_calls_bysa (source_id, external_id, observed_at, service_day, journey_ref, stop_ref, visit, aimed_dep, content_hash)
           select 'transit-estimated-calls-bysa-a', 'C' || (g % 800), now() - (g / 800) * interval '1 minute', current_date, 'J' || (g % 800), 'S' || (g % 40), 1, now() + (g % 90) * interval '1 minute', md5(g::text)
             from generate_series(1, 16000) g`,
        );
        await c.query("analyze domains.transit_estimated_calls_bysa");
        await c.query("set local enable_seqscan = off");
        const plan = (await c.query<{ "QUERY PLAN": string }>(
          "explain select content_hash from domains.transit_estimated_calls_bysa where source_id = 'transit-estimated-calls-bysa-a' and feed = 'default' and external_id = 'C42' order by observed_at desc limit 1",
        )).rows.map((x) => x["QUERY PLAN"]).join("\n");
        expect(plan).toMatch(/Index Scan Backward using transit_estimated_calls_bysa_\w*source_id\w*/);
        expect(plan).not.toContain("Seq Scan");
        const board = (await c.query<{ "QUERY PLAN": string }>(
          "explain select external_id, aimed_dep, expected_dep from domains.transit_estimated_calls_bysa where stop_ref = 'S7' and aimed_dep between now() and now() + interval '1 hour'",
        )).rows.map((x) => x["QUERY PLAN"]).join("\n");
        expect(board).toMatch(/transit_estimated_calls_bysa_\w*stop_ref_aimed_dep\w*/);
      });
    });

    it("finds the open alerts of a Land through the lands index", async () => {
      await t.planted(async (c) => {
        await c.query(
          `insert into domains.transit_service_alerts_bysa (source_id, external_id, header, lands, dedupe_key, content_hash, closed_at)
           select 'transit-service-alerts-bysa-a', 'A' || g, 'h', jsonb_build_array(lpad((g % 16 + 1)::text, 2, '0')), 'd' || g, 'c' || g, case when g % 3 = 0 then now() end
             from generate_series(1, 4000) g`,
        );
        await c.query("analyze domains.transit_service_alerts_bysa");
        await c.query("set local enable_seqscan = off");
        const plan = (await c.query<{ "QUERY PLAN": string }>("explain select external_id from domains.transit_service_alerts_bysa where lands ? '05' and closed_at is null")).rows
          .map((x) => x["QUERY PLAN"])
          .join("\n");
        expect(plan).toContain("transit_service_alerts_bysa_lands_open");
      });
    });
  },
});
