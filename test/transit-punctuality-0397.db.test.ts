/**
 * 0397: domains.transit_punctuality, the punctuality of every area kept by viafrei-ingestor's derive unit for
 * viafrei-api's area read (viafrei-api #507).
 *
 *  - the system columns of speed_cameras, then its own, each in a type a writer declares;
 *  - the convention's constraints and indexes, and its own checks and the API read's two indexes;
 *  - row-level security with the convention's policies; the ingestor's grants, api_reader's select, no other reader;
 *  - the ingestor writes a run for a registered transit_punctuality source and nothing else; each check refuses
 *    its row;
 *  - viafrei_ingestor reads the three tables the definition reads;
 *  - the API's two reads (one area's row of a window; the newest snapshot) take their indexes under the generic plan.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { DomainDb, READERS, refusal, SYSTEM, upsertSql, WRITER_TYPES } from "./domain-db.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0397 transit punctuality", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0397 test did not run");
    });
  });
}

const T = "domains.transit_punctuality";
const COLS: Readonly<Record<string, string>> = {
  time_window: "text",
  area_level: "text",
  area_code: "text",
  area_name: "text",
  trips_observed: "integer",
  trips_late: "integer",
  trips_skipped_stop: "integer",
  trips_untimed: "integer",
  median_worst_delay_s: "integer",
  stops_seen: "integer",
  newest_at: "timestamp with time zone",
  source_ref: "text",
  snapshot_at: "timestamp with time zone",
};
const OPTIONAL = new Set(["area_name", "median_worst_delay_s", "newest_at"]);
const SOURCE = "transit-punctuality";
const AT = "2026-12-21T06:13:00Z";

type Row = { external_id: string; geom_wkt?: string | null } & Record<string, unknown>;

const row = (over: Partial<Row> = {}): Row => ({
  external_id: "current:05",
  time_window: "current",
  area_level: "land",
  area_code: "05",
  area_name: null,
  trips_observed: 8874,
  trips_late: 1200,
  trips_skipped_stop: 40,
  trips_untimed: 769,
  median_worst_delay_s: 95,
  stops_seen: 29853,
  newest_at: AT,
  source_ref: "tripupdates",
  snapshot_at: AT,
  ...over,
});

describe.skipIf(url === undefined)("0397 transit punctuality", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "tp0397");

  beforeAll(async () => {
    await t.make([
      [SOURCE, "transit_punctuality", 50],
      ["cameras-only", "speed_cameras", 50],
    ]);
  }, 900_000);

  afterAll(async () => {
    await t.drop();
  });

  const upsert = (c: pg.PoolClient, source: string, rows: Row[]): Promise<pg.QueryResult<{ inserted: boolean }>> =>
    c.query<{ inserted: boolean }>(upsertSql(T, COLS), [JSON.stringify(rows), source, "default"]);
  const may = async (role: string, rel: string, privilege: string): Promise<boolean> =>
    (await t.pool.query<{ ok: boolean }>("select has_table_privilege($1, $2, $3) ok", [role, rel, privilege])).rows[0]?.ok ?? false;

  it("is at head with the migration applied", async () => {
    expect((await t.pool.query("select 1 from schema_migrations where version = 397 and name = '0397_transit_punctuality.sql'")).rowCount).toBe(1);
  });

  it("has the system columns of speed_cameras, then its own, each in a type a writer declares", async () => {
    const cameras = (await t.columnsOf("speed_cameras")).slice(0, SYSTEM.length);
    const mine = await t.columnsOf("transit_punctuality");
    expect(mine.map((x) => x.column_name)).toEqual([...SYSTEM, ...Object.keys(COLS)]);
    expect(mine.slice(0, SYSTEM.length)).toEqual(cameras);
    for (const x of mine.slice(SYSTEM.length)) {
      expect(x.data_type, x.column_name).toBe(COLS[x.column_name]);
      expect(WRITER_TYPES.has(x.data_type), x.column_name).toBe(true);
      expect(x.is_nullable, x.column_name).toBe(OPTIONAL.has(x.column_name) ? "YES" : "NO");
      expect(x.column_default, x.column_name).toBeNull();
    }
  });

  it("has the constraints and indexes of the convention, its own checks and the API read's two indexes", async () => {
    const own = /T_(window|level|level_area|external_id|name_nonempty|counts|source_ref_nonempty|geom_none|area_open|snapshot_open) /;
    const shape = await t.shape("transit_punctuality");
    expect(shape.filter((d) => !own.test(d))).toEqual(await t.convention());
    expect(shape.filter((d) => own.test(d))).toEqual([
      "CREATE INDEX T_area_open ON domains.T USING btree (area_code, time_window) WHERE (closed_at IS NULL)",
      "CREATE INDEX T_snapshot_open ON domains.T USING btree (snapshot_at DESC) WHERE (closed_at IS NULL)",
      "c T_counts CHECK (((trips_observed >= 0) AND (trips_late >= 0) AND (trips_late <= trips_observed) AND (trips_skipped_stop >= 0) AND (trips_untimed >= 0) AND (stops_seen >= 0)))",
      "c T_external_id CHECK ((external_id = ((time_window || ':'::text) || area_code)))",
      "c T_geom_none CHECK ((geom IS NULL))",
      "c T_level CHECK ((area_level = ANY (ARRAY['all'::text, 'land'::text, 'city'::text, 'kreis'::text])))",
      "c T_level_area CHECK ((((area_level = 'all'::text) AND (area_code = 'de'::text)) OR ((area_level = 'land'::text) AND (area_code ~ '^[0-9]{2}$'::text)) OR ((area_level = ANY (ARRAY['city'::text, 'kreis'::text])) AND (area_code ~ '^[0-9]{5}$'::text))))",
      "c T_name_nonempty CHECK (((area_name IS NULL) OR (btrim(area_name) <> ''::text)))",
      "c T_source_ref_nonempty CHECK ((source_ref <> ''::text))",
      "c T_window CHECK ((time_window = ANY (ARRAY['current'::text, 'previous'::text])))",
    ]);
  });

  it("enables and forces row-level security with the convention's policies", async () => {
    expect(await t.rls("transit_punctuality")).toEqual({ e: true, f: true });
    const mine = await t.policies("transit_punctuality");
    const cameras = (await t.policies("speed_cameras")).map((p) => ({
      ...p,
      with_check: p.with_check?.replace("'speed_cameras'", "'transit_punctuality'") ?? null,
    }));
    expect(mine).toEqual(cameras);
  });

  it("grants the ingestor what speed_cameras grants and api_reader select; no other reader reads it", async () => {
    const g = await t.grants(["transit_punctuality", "speed_cameras"]);
    expect(g.get("transit_punctuality")).toEqual(["api_reader:SELECT", ...(g.get("speed_cameras") ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(await t.readable([T])).toEqual({ checked: READERS.length, open: [] });
    for (const p of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect(await may("api_reader", T, p), p).toBe(false);
    expect(await may("viafrei_ingestor", T, "DELETE")).toBe(false);
  });

  it("lets viafrei_ingestor read the three tables the definition reads", async () => {
    for (const rel of ["public.transit_delays", "public.gtfs_untimed_trips", "public.gazetteer_places"]) {
      expect(await may("viafrei_ingestor", rel, "SELECT"), rel).toBe(true);
      // 0420 lets it append delays as well
      for (const p of ["INSERT", "UPDATE", "DELETE"]) expect(await may("viafrei_ingestor", rel, p), `${rel} ${p}`).toBe(rel === "public.transit_delays" && p === "INSERT");
    }
    const n = await t.asSource(null, async (c) => {
      const counts = [];
      for (const rel of ["public.transit_delays", "public.gtfs_untimed_trips", "public.gazetteer_places"]) {
        counts.push((await c.query<{ n: number }>(`select count(*)::int n from ${rel}`)).rows[0]?.n);
      }
      return counts;
    });
    expect(n).toEqual([0, 0, 0]);
  });

  it("bounds the grant on the hot tick table with a 30 s lock_timeout, set in the migration's transaction before it", () => {
    const sql = readFileSync(join(import.meta.dirname, "..", "db", "migrations", "0397_transit_punctuality.sql"), "utf8")
      .split("\n")
      .filter((l) => !l.startsWith("--"));
    const bound = sql.indexOf("set local lock_timeout = '30s';");
    const grant = sql.findIndex((l) => l.startsWith("grant select on public.transit_delays"));
    expect(grant).toBeGreaterThan(-1);
    expect(bound).toBeGreaterThan(-1);
    expect(bound).toBeLessThan(grant);
    expect(sql.slice(bound + 1, grant).some((l) => /lock_timeout/.test(l))).toBe(false);
  });

  it("takes a run of its own source, closes nothing by itself, and refuses another domain's source and none", async () => {
    const run = [
      row({ external_id: "current:de", area_level: "all", area_code: "de" }),
      row(),
      row({ external_id: "current:05315", area_level: "city", area_code: "05315", area_name: "Köln", trips_observed: 900, trips_late: 100 }),
      row({ external_id: "previous:05", time_window: "previous", trips_observed: 8000, trips_late: 1000 }),
    ];
    const done = await t.asSource(SOURCE, async (c) => {
      const first = (await upsert(c, SOURCE, run)).rows.map((x) => x.inserted);
      const later = "2026-12-21T06:14:00Z";
      const second = (await upsert(c, SOURCE, run.map((r) => ({ ...r, snapshot_at: later })))).rows.map((x) => x.inserted);
      const kept = (await c.query<{ n: number; at: Date }>(`select count(*)::int n, max(snapshot_at) at from ${T} where closed_at is null`)).rows[0];
      return { first, second, n: kept?.n, at: kept?.at.toISOString() };
    });
    expect(done).toEqual({ first: [true, true, true, true], second: [false, false, false, false], n: 4, at: "2026-12-21T06:14:00.000Z" });
    const other = await t.asSource("cameras-only", (c) => refusal(upsert(c, "cameras-only", [row()])));
    expect(other?.code).toBe("42501");
    const none = await t.asSource(null, (c) => refusal(upsert(c, SOURCE, [row()])));
    expect(none?.code).toBe("42501");
    const removed = await t.asSource(SOURCE, async (c) => {
      await upsert(c, SOURCE, [row()]);
      return refusal(c.query(`delete from ${T}`));
    });
    expect(removed?.code).toBe("42501");
  });

  it("api_reader reads the rows as itself and writes none", async () => {
    const read = await t.planted(async (c) => {
      await c.query("select set_config('viafrei.source_id', $1, true)", [SOURCE]);
      await upsert(c, SOURCE, [row()]);
      await c.query("set local role api_reader");
      const n = (await c.query<{ n: number }>(`select count(*)::int n from ${T}`)).rows[0]?.n;
      const write = await refusal(c.query(`update ${T} set trips_late = 0`));
      return { n, write: write?.code };
    });
    expect(read).toEqual({ n: 1, write: "42501" });
  });

  const refusals: readonly [string, Partial<Row>][] = [
    ["transit_punctuality_window", { external_id: "next:05", time_window: "next" }],
    ["transit_punctuality_level", { area_level: "bund" }],
    ["transit_punctuality_level_area", { external_id: "current:de", area_code: "de" }],
    ["transit_punctuality_level_area", { external_id: "current:051", area_code: "051" }],
    ["transit_punctuality_level_area", { external_id: "current:05", area_level: "kreis" }],
    ["transit_punctuality_level_area", { external_id: "current:05", area_level: "all" }],
    ["transit_punctuality_level_area", { external_id: "current:05315", area_level: "land", area_code: "05315" }],
    ["transit_punctuality_external_id", { external_id: "previous:05" }],
    ["transit_punctuality_name_nonempty", { area_name: " " }],
    ["transit_punctuality_counts", { trips_observed: -1, trips_late: -2 }],
    ["transit_punctuality_counts", { trips_late: -1 }],
    ["transit_punctuality_counts", { trips_late: 9000 }],
    ["transit_punctuality_counts", { trips_skipped_stop: -1 }],
    ["transit_punctuality_counts", { trips_untimed: -1 }],
    ["transit_punctuality_counts", { stops_seen: -1 }],
    ["transit_punctuality_source_ref_nonempty", { source_ref: "" }],
    ["transit_punctuality_geom_none", { geom_wkt: "POINT(7 51)" }],
  ];
  it.each(refusals)("refuses a row against %s (%#)", async (constraint, over) => {
    const r = await t.asSource(SOURCE, (c) => refusal(upsert(c, SOURCE, [row(over)])));
    expect(r?.code).toBe("23514");
    expect(r?.message).toContain(constraint);
  });

  it("takes the city and Kreis levels with a five-digit key, and Germany as all/de", async () => {
    const ok = await t.asSource(SOURCE, async (c) => {
      const r = await upsert(c, SOURCE, [
        row({ external_id: "current:de", area_level: "all", area_code: "de" }),
        row({ external_id: "current:09162", area_level: "city", area_code: "09162", area_name: "München" }),
        row({ external_id: "previous:09184", time_window: "previous", area_level: "kreis", area_code: "09184", area_name: "München", median_worst_delay_s: null, newest_at: null }),
      ]);
      return r.rowCount;
    });
    expect(ok).toBe(3);
  });

  // The API's two reads, as viafrei-api names them: one area's row of one window, and the newest snapshot.
  const AREA = `select p.area_level, p.trips_observed from ${T} p
where p.area_code = (select $1::text) and p.time_window = (select $2::text) and p.closed_at is null`;
  const NEWEST = `select max(p.snapshot_at) from ${T} p where p.closed_at is null`;

  it("serves the API's two reads from their indexes under the generic plan, with no sequential read", async () => {
    const plans = await t.planted(async (c) => {
      await c.query("select set_config('viafrei.source_id', $1, true)", [SOURCE]);
      // 20 000 open rows (10 000 Kreis keys, both windows) and 20 000 closed ones of an older run
      await c.query(`insert into ${T} (source_id, feed, external_id, time_window, area_level, area_code, trips_observed, trips_late,
                       trips_skipped_stop, trips_untimed, stops_seen, source_ref, snapshot_at, closed_at)
        select $1, case when g % 2 = 1 then 'old' else 'default' end, w || ':' || k, w, 'kreis', k, 10, 1, 0, 0, 5, 'tripupdates', $2::timestamptz - (g % 2) * interval '1 hour',
               case when g % 2 = 1 then $2::timestamptz end
          from generate_series(0, 39999) g, lateral (select lpad((g / 2 % 10000)::text, 5, '0') k,
                                                            case when g / 2 >= 10000 then 'previous' else 'current' end w) x`,
        [SOURCE, AT]);
      await c.query(`analyze ${T}`);
      await c.query("set local plan_cache_mode = force_generic_plan");
      await c.query(`prepare area(text, text) as ${AREA}`);
      await c.query(`prepare newest as ${NEWEST}`);
      const plan = async (q: string): Promise<string> =>
        (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) ${q}`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
      const rows = (await c.query<{ area_level: string; trips_observed: number }>("execute area('05315', 'current')")).rows;
      const newest = (await c.query<{ max: Date }>("execute newest")).rows[0]?.max.toISOString();
      return { area: await plan("execute area('05315', 'current')"), newest: await plan("execute newest"), rows, at: newest };
    });
    expect(plans.area).toContain("Index Scan using transit_punctuality_area_open");
    expect(plans.newest).toContain("Index Only Scan using transit_punctuality_snapshot_open");
    for (const p of [plans.area, plans.newest]) expect(p).not.toContain("Seq Scan");
    expect(plans.rows).toEqual([{ area_level: "kreis", trips_observed: 10 }]);
    expect(plans.at).toBe("2026-12-21T06:13:00.000Z");
  });
});
