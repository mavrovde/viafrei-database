/**
 * 0408 (viafrei-database#24): domains.traffic_sites, traffic_state,
 * traffic_count_ticks, traffic_count_profiles and bus_load against the domain
 * battery (test/domain-suite.ts): one site and state pair for LOS and counts,
 * count ticks keyed as their old twin (the pull that carried the count is the
 * partition key, so a late interval lands and a correction is a second row),
 * and the newest count of a site read from its index.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { expect, it } from "vitest";
import { domainSuite, type RefusalCase, type Row, type SuiteTable, TZ } from "./domain-suite.js";

const TAIL = { source_publisher: "text", provider_updated_at: TZ, last_seen_at: TZ } as const;
const TAIL_ROW = { source_publisher: "Ein Land", provider_updated_at: "2026-12-20T04:00:00Z", last_seen_at: "2026-12-21T08:00:00Z" };
const quarter = new Date(Math.floor(Date.now() / 900_000) * 900_000 - 900_000);
const iso = (d: Date, minutes = 0): string => new Date(d.getTime() + minutes * 60_000).toISOString();
/** The tick's external_id: site, measure and the interval's start in epoch seconds. */
const tickId = (site: string, measure: string, start: string): string => `${site}:${measure}:${String(Math.floor(Date.parse(start) / 1000))}`;

const SITE: Row = {
  external_id: "mq.1/1",
  geom_wkt: "POINT(7.0 51.4)",
  kind: "los_lane",
  parent_site_id: "mq.1",
  lane: 1,
  section: "AS Essen-Ost",
  carriageway: "hfb",
  direction: "Dortmund",
  road: "A40",
  road_rule: "single",
  version: "3",
  confidentiality: "noRestriction",
  location_key: null,
  section_key: null,
  scope: null,
  name: null,
  vehicles_stream: null,
  heavy_stream: null,
  ...TAIL_ROW,
};
const COUNT_SITE: Row = { ...SITE, external_id: "S-1", kind: "count", parent_site_id: null, lane: null, carriageway: null, road: null, road_rule: null, location_key: "L-1", section_key: "Q-1", scope: "both", name: "Musterallee", vehicles_stream: "v-1", heavy_stream: "h-1" };
const STATE: Row = { external_id: "mq.1", kind: "los", parent_site_id: null, status: "free", measured_at: "2026-12-21T07:59:00Z", status_since: "2026-12-21T06:00:00Z", confidentiality: "noRestriction", ...TAIL_ROW };
const TICK: Row = {
  external_id: tickId("S-1", "vehicles", iso(quarter)),
  observed_at: iso(quarter, 16),
  site_id: "S-1",
  measure: "vehicles",
  interval_start: iso(quarter),
  interval_end: iso(quarter, 15),
  vehicles: 42,
  result_time: iso(quarter, 16),
  source_run_id: 7,
};
const PROFILE: Row = {
  external_id: "S-1:2026-12-01:workday:7",
  site_id: "S-1",
  month: "2026-12-01",
  day_kind: "workday",
  hour: 7,
  vehicles: 900,
  heavy: 40,
  speed_kmh: 48.5,
  days: 20,
  source_publisher: "Ein Land",
  provider_updated_at: "2026-12-20T04:00:00Z",
};
const LOAD: Row = { external_id: "MFS|de:09162:1|100|1|07:15", day_type: "MFS", dhid: "de:09162:1", line: "100", direction: 1, dep_time: "07:15", load_class: 3, file_rows: 1200, release_year: 2026, ...TAIL_ROW };

const TABLES: readonly SuiteTable[] = [
  {
    name: "traffic_sites",
    kind: "state",
    cols: {
      kind: "text",
      parent_site_id: "text",
      lane: "integer",
      section: "text",
      carriageway: "text",
      direction: "text",
      road: "text",
      road_rule: "text",
      version: "text",
      confidentiality: "text",
      location_key: "text",
      section_key: "text",
      scope: "text",
      name: "text",
      vehicles_stream: "text",
      heavy_stream: "text",
      ...TAIL,
    },
    required: ["kind"],
    own: ["c:geom_point", "c:kind", "c:lane_fields", "c:lane_range", "c:carriageway_known", "c:road_shape", "c:rule_known", "c:scope", "c:count_stream", "i:parent_open"],
    sample: SITE,
  },
  {
    name: "traffic_state",
    kind: "state",
    cols: { kind: "text", parent_site_id: "text", status: "text", measured_at: TZ, status_since: TZ, confidentiality: "text", ...TAIL },
    required: ["kind", "status", "status_since"],
    own: ["c:geom_point", "c:kind", "c:lane_parent"],
    sample: STATE,
  },
  {
    name: "traffic_count_ticks",
    kind: "tick",
    cols: { site_id: "text", measure: "text", interval_start: TZ, interval_end: TZ, vehicles: "integer", result_time: TZ, source_run_id: "bigint" },
    required: ["site_id", "measure", "interval_start", "interval_end", "vehicles", "result_time"],
    own: ["c:geom_point", "c:measure", "c:interval", "c:count", "c:key", "i:site"],
    sample: TICK,
    retention: { keep_days: 14, archive: true },
  },
  {
    name: "traffic_count_profiles",
    kind: "state",
    cols: { site_id: "text", month: "date", day_kind: "text", hour: "integer", vehicles: "integer", heavy: "integer", speed_kmh: "numeric", days: "integer", source_publisher: "text", provider_updated_at: TZ },
    required: ["site_id", "month", "day_kind", "hour", "vehicles", "days"],
    own: ["c:geom_point", "c:counts", "c:day_kind", "c:days", "c:hour", "c:month", "i:site_open"],
    sample: PROFILE,
  },
  {
    name: "bus_load",
    kind: "state",
    cols: { day_type: "text", dhid: "text", line: "text", direction: "integer", dep_time: "text", load_class: "integer", file_rows: "integer", release_year: "integer", ...TAIL },
    required: ["day_type", "dhid", "line", "direction", "dep_time", "load_class", "file_rows"],
    own: ["c:geom_point", "c:class", "c:day", "c:rows", "c:time", "i:stop_open"],
    sample: LOAD,
  },
];

const REFUSALS: readonly RefusalCase[] = [
  ["traffic_sites", { ...SITE, kind: "radar", lane: null, parent_site_id: null }, "23514", "traffic_sites_kind"],
  ["traffic_sites", { ...SITE, lane: null }, "23514", "traffic_sites_lane_fields"],
  ["traffic_sites", { ...SITE, parent_site_id: null }, "23514", "traffic_sites_lane_fields"],
  ["traffic_sites", { ...COUNT_SITE, lane: 2, parent_site_id: "mq.1" }, "23514", "traffic_sites_lane_fields"],
  ["traffic_sites", { ...SITE, lane: 100 }, "23514", "traffic_sites_lane_range"],
  ["traffic_sites", { ...SITE, carriageway: "shoulder" }, "23514", "traffic_sites_carriageway_known"],
  ["traffic_sites", { ...SITE, road: "B1" }, "23514", "traffic_sites_road_shape"],
  ["traffic_sites", { ...SITE, road_rule: "guess" }, "23514", "traffic_sites_rule_known"],
  ["traffic_sites", { ...COUNT_SITE, scope: "all" }, "23514", "traffic_sites_scope"],
  ["traffic_sites", { ...COUNT_SITE, vehicles_stream: null, heavy_stream: null }, "23514", "traffic_sites_count_stream"],
  ["traffic_sites", { ...SITE, geom_wkt: "LINESTRING(7 51, 7.1 51.1)" }, "23514", "traffic_sites_geom_point"],
  ["traffic_state", { ...STATE, kind: "count" }, "23514", "traffic_state_kind"],
  ["traffic_state", { ...STATE, kind: "los_lane" }, "23514", "traffic_state_lane_parent"],
  ["traffic_state", { ...STATE, parent_site_id: "mq.1" }, "23514", "traffic_state_lane_parent"],
  ["traffic_state", { ...STATE, status_since: null }, "23502", "status_since"],
  ["traffic_count_ticks", { ...TICK, external_id: tickId("S-1", "bikes", iso(quarter)), measure: "bikes" }, "23514", "traffic_count_ticks_measure"],
  ["traffic_count_ticks", { ...TICK, interval_end: TICK.interval_start }, "23514", "traffic_count_ticks_interval"],
  ["traffic_count_ticks", { ...TICK, vehicles: -1 }, "23514", "traffic_count_ticks_count"],
  ["traffic_count_ticks", { ...TICK, external_id: tickId("S-1", "heavy", iso(quarter)) }, "23514", "traffic_count_ticks_key"],
  ["traffic_count_ticks", { ...TICK, interval_start: iso(quarter, -15) }, "23514", "traffic_count_ticks_key"],
  ["traffic_count_ticks", { ...TICK, result_time: null }, "23502", "result_time"],
  ["traffic_count_profiles", { ...PROFILE, vehicles: -1 }, "23514", "traffic_count_profiles_counts"],
  ["traffic_count_profiles", { ...PROFILE, speed_kmh: -1 }, "23514", "traffic_count_profiles_counts"],
  ["traffic_count_profiles", { ...PROFILE, day_kind: "holiday" }, "23514", "traffic_count_profiles_day_kind"],
  ["traffic_count_profiles", { ...PROFILE, days: 2 }, "23514", "traffic_count_profiles_days"],
  ["traffic_count_profiles", { ...PROFILE, hour: 24 }, "23514", "traffic_count_profiles_hour"],
  ["traffic_count_profiles", { ...PROFILE, month: "2026-12-02" }, "23514", "traffic_count_profiles_month"],
  ["bus_load", { ...LOAD, load_class: 5 }, "23514", "bus_load_class"],
  ["bus_load", { ...LOAD, load_class: 0 }, "23514", "bus_load_class"],
  ["bus_load", { ...LOAD, day_type: "Mo" }, "23514", "bus_load_day"],
  ["bus_load", { ...LOAD, file_rows: 0 }, "23514", "bus_load_rows"],
  ["bus_load", { ...LOAD, dep_time: "7:15" }, "23514", "bus_load_time"],
  ["bus_load", { ...LOAD, dhid: null }, "23502", "dhid"],
];

domainSuite({
  title: "0408 traffic flow and counts, and bus load",
  version: 408,
  file: "0408_domain_traffic_flow.sql",
  suffix: "traffic",
  tables: TABLES,
  refusals: REFUSALS,
  old: ["los_sites", "los_state", "los_lane_sites", "los_lane_state", "traffic_count_sites", "traffic_count_ticks", "traffic_count_profiles", "traffic_count_latest", "mvv_bus_load"],
  extra: (t, h, catalogue) => {
    it("has the system columns of speed_cameras, then the domain columns, each in a type a writer declares", catalogue.columns);
    it("has the constraints and indexes of the convention, and each table its own", catalogue.shape);
    it("enables and forces row-level security; the state tables have the policies of speed_cameras, the ticks no update policy", catalogue.policies);
    it("has no merged view; grants the ingestor what speed_cameras grants on a state table, select and insert on a tick table, and no reader anything", catalogue.grants);
    it("partitions each tick table by day with no default partition and gives it its retention row; no state table is partitioned", catalogue.partitions);

    it("takes a LOS section, a lane and a counting site in the one site table", async () => {
      await t.asSource(h.src("traffic_sites"), async (c) => {
        const r = await h.write(c, h.byName("traffic_sites"), h.src("traffic_sites"), [{ ...SITE, external_id: "mq.1", kind: "los", parent_site_id: null, lane: null }, SITE, COUNT_SITE]);
        expect(r.rows).toEqual([{ inserted: true }, { inserted: true }, { inserted: true }]);
      });
    });

    it("keeps one row per site, measure, interval and pull: the same pull replayed moves no row, the next interval is a new row", async () => {
      const table = h.byName("traffic_count_ticks");
      await t.asSource(h.src("traffic_count_ticks"), async (c) => {
        const start = iso(quarter, 15);
        const next = { ...TICK, external_id: tickId("S-1", "vehicles", start), interval_start: start, interval_end: iso(quarter, 30), vehicles: 51 };
        expect((await h.write(c, table, h.src("traffic_count_ticks"), [TICK, next])).rows).toEqual([{ inserted: true }, { inserted: true }]);
        expect((await h.write(c, table, h.src("traffic_count_ticks"), [TICK, next])).rows).toEqual([]);
        const newest = await c.query<{ vehicles: number }>(
          "select vehicles from domains.traffic_count_ticks where site_id = 'S-1' and measure = 'vehicles' order by interval_start desc, observed_at desc limit 1",
        );
        expect(newest.rows).toEqual([{ vehicles: 51 }]);
      });
    });

    it("lands a late count of an interval older than every partition in the partition of the pull that carried it, as the old twin did", async () => {
      const table = h.byName("traffic_count_ticks");
      const old = new Date(Date.now() - 60 * 86_400_000);
      old.setUTCHours(6, 0, 0, 0);
      const before = await t.pool.query<{ n: string }>(
        "select count(*) as n from pg_inherits i join pg_class p on p.oid = i.inhparent join pg_namespace s on s.oid = p.relnamespace where s.nspname = 'domains' and p.relname = 'traffic_count_ticks'",
      );
      expect(Number(before.rows[0]?.n)).toBeGreaterThan(0);
      await t.asSource(h.src("traffic_count_ticks"), async (c) => {
        const late = { ...TICK, external_id: tickId("S-1", "vehicles", old.toISOString()), interval_start: old.toISOString(), interval_end: iso(old, 15), result_time: iso(old, 16), vehicles: 17 };
        expect((await h.write(c, table, h.src("traffic_count_ticks"), [late])).rows).toEqual([{ inserted: true }]);
        const r = await c.query<{ part: string; vehicles: number; same_day: boolean }>(
          `select tableoid::regclass::text as part, vehicles, date_trunc('day', observed_at) = date_trunc('day', $1::timestamptz) as same_day
             from domains.traffic_count_ticks where interval_start = $2::timestamptz`,
          [TICK["observed_at"], old.toISOString()],
        );
        expect(r.rows).toHaveLength(1);
        expect(r.rows[0]).toMatchObject({ vehicles: 17, same_day: true });
        expect(r.rows[0]?.part).not.toMatch(/default/);
      });
    });

    it("keeps a corrected count of an interval, carried by a later pull, as a second row beside the first, and reads the correction as the newest", async () => {
      const table = h.byName("traffic_count_ticks");
      await t.asSource(h.src("traffic_count_ticks"), async (c) => {
        const corrected = { ...TICK, observed_at: iso(quarter, 31), result_time: iso(quarter, 30), vehicles: 45 };
        expect((await h.write(c, table, h.src("traffic_count_ticks"), [TICK])).rows).toEqual([{ inserted: true }]);
        expect((await h.write(c, table, h.src("traffic_count_ticks"), [corrected])).rows).toEqual([{ inserted: true }]);
        const all = await c.query<{ vehicles: number }>(
          "select vehicles from domains.traffic_count_ticks where site_id = 'S-1' and measure = 'vehicles' and interval_start = $1::timestamptz order by observed_at",
          [TICK["interval_start"]],
        );
        expect(all.rows).toEqual([{ vehicles: 42 }, { vehicles: 45 }]);
        const newest = await c.query<{ vehicles: number }>(
          "select vehicles from domains.traffic_count_ticks where site_id = 'S-1' and measure = 'vehicles' order by interval_start desc, observed_at desc limit 1",
        );
        expect(newest.rows).toEqual([{ vehicles: 45 }]);
      });
    });

    it("reads the newest count of a site through the site index", async () => {
      await t.planted(async (c) => {
        await c.query(
          `insert into domains.traffic_count_ticks (source_id, external_id, observed_at, site_id, measure, interval_start, interval_end, vehicles, result_time)
           select 'traffic-count-ticks-a', 'S' || (g % 400) || ':vehicles:' || floor(extract(epoch from ts))::bigint, ts + interval '16 minutes', 'S' || (g % 400), 'vehicles', ts, ts + interval '15 minutes', g % 90, ts + interval '16 minutes'
             from generate_series(1, 12000) g, lateral (select date_trunc('hour', now()) - (g / 400) * interval '15 minutes' as ts) x
            where ts > now() - interval '2 days'`,
        );
        await c.query("analyze domains.traffic_count_ticks");
        await c.query("set local enable_seqscan = off");
        const plan = (await c.query<{ "QUERY PLAN": string }>(
          "explain select vehicles, interval_start from domains.traffic_count_ticks where site_id = 'S42' and measure = 'vehicles' and observed_at > now() - interval '2 hours' order by interval_start desc, observed_at desc limit 1",
        )).rows.map((x) => x["QUERY PLAN"]).join("\n");
        expect(plan).toMatch(/traffic_count_ticks_\w*site_id_measure\w*/);
        expect(plan).not.toContain("Seq Scan");
      });
    });
  },
});
