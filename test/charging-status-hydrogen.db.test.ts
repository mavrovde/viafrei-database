/**
 * domains.hydrogen_stations (a state table) against a real catalogue: the
 * domain shape compared with domains.speed_cameras, the writes the ingestor role
 * makes, and the old tables left as the baseline made them; and the daily
 * partitions of a tick table outside the current schema, on
 * domains.parking_occupancy. domains.charging_point_status, the tick table this
 * file was written for, is gone (0392: the ingestor writes the public charging
 * tables, 0390), and with it its tests; no state table has a merged view (0392).
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { DomainDb, READERS, refusal, SYSTEM, upsertSql, WRITER_TYPES } from "./domain-db.js";

const url = process.env["TEST_DATABASE_URL"];
const required = process.env["VF_REQUIRE_DB"] === "1";

if (url === undefined && required) {
  describe("domains.hydrogen_stations and the domains tick-table schedule", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the charging status test did not run");
    });
  });
}

const S = "domains.parking_occupancy";
const H = "domains.hydrogen_stations";
const HYDROGEN: Readonly<Record<string, string>> = {
  name: "text",
  operator: "text",
  brand: "text",
  address: "jsonb",
  refill: "jsonb",
  opening: "jsonb",
  source_publisher: "text",
  provider_updated_at: "timestamp with time zone",
  last_seen_at: "timestamp with time zone",
};

type Row = { external_id: string; match_key?: string | null; observed_at?: string | null; geom_wkt?: string | null; extras?: unknown } & Record<string, unknown>;

describe.skipIf(url === undefined)("domains.hydrogen_stations and the domains tick-table schedule", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "status_h2");

  beforeAll(async () => {
    await t.make([
      ["h2-high", "hydrogen_stations", 80],
      ["h2-low", "hydrogen_stations", 20],
      ["h2-peer", "hydrogen_stations", 80],
      ["cameras-only", "speed_cameras", 50],
    ]);
  }, 900_000);

  afterAll(async () => {
    await t.drop();
  });

  const upsert = (c: pg.PoolClient, source: string, rows: Row[]): Promise<pg.QueryResult<{ inserted: boolean }>> => c.query<{ inserted: boolean }>(upsertSql(H, HYDROGEN), [JSON.stringify(rows), source, "default"]);

  const STATION: Row = {
    external_id: "H2-1",
    geom_wkt: "POINT(9.993682 53.551086)",
    name: "H2 Musterstadt",
    operator: "Wasserstoff GmbH",
    brand: "H2",
    address: { street: "Hafenstraße 1", postcode: "20095", city: "Hamburg" },
    refill: [{ pressure: "700 bar", vehicle: "car", state: "open" }],
    opening: { always: true },
    source_publisher: "Ein Verbund",
    provider_updated_at: "2026-11-10T08:00:00Z",
    last_seen_at: "2026-11-14T08:00:00Z",
  };

  it("is at head with the migration applied", async () => {
    const r = await t.pool.query<{ version: number }>("select max(version)::int as version from schema_migrations");
    expect(r.rows[0]?.version).toBe(t.files.at(-1)?.version);
    expect((await t.pool.query("select 1 from schema_migrations where version = 296 and name = '0296_domain_charging_point_status_hydrogen_stations.sql'")).rowCount).toBe(1);
  });

  it("has the system columns of speed_cameras, then the domain columns, each in a type a writer declares", async () => {
    const cameras = (await t.columnsOf("speed_cameras")).slice(0, SYSTEM.length);
    for (const [table, writable, required] of [["hydrogen_stations", HYDROGEN, new Set(["refill"])]] as const) {
      const mine = await t.columnsOf(table);
      expect(mine.map((x) => x.column_name), table).toEqual([...SYSTEM, ...Object.keys(writable)]);
      expect(mine.slice(0, SYSTEM.length), table).toEqual(cameras);
      for (const x of mine.slice(SYSTEM.length)) {
        expect(x.data_type, x.column_name).toBe(writable[x.column_name]);
        expect(WRITER_TYPES.has(x.data_type), x.column_name).toBe(true);
        expect(x.is_nullable, x.column_name).toBe(required.has(x.column_name) ? "NO" : "YES");
        expect(x.column_default, x.column_name).toBeNull();
      }
    }
  });

  it("keeps a domains tick table partitioned by day on observed_at, no default partition, today and tomorrow covered", async () => {
    const key = await t.pool.query<{ k: string }>(`select pg_get_partkeydef('${S}'::regclass) as k`);
    expect(key.rows[0]?.k).toBe("RANGE (observed_at)");
    const kids = await t.pool.query<{ name: string; bound: string }>(
      `select k.relname as name, pg_get_expr(k.relpartbound, k.oid) as bound
         from pg_inherits i join pg_class k on k.oid = i.inhrelid where i.inhparent = '${S}'::regclass order by 1`,
    );
    expect(kids.rows.filter((x) => x.bound === "DEFAULT")).toEqual([]);
    // boot ensures 3 days back and the serve days ahead (30): 34 partitions.
    expect(kids.rows.length).toBe(34);
    expect(kids.rows.every((x) => /^parking_occupancy_\d{8}$/.test(x.name))).toBe(true);
    const ns = await t.pool.query<{ n: string }>(`select distinct n.nspname as n from pg_inherits i join pg_class k on k.oid = i.inhrelid join pg_namespace n on n.oid = k.relnamespace where i.inhparent = '${S}'::regclass`);
    expect(ns.rows).toEqual([{ n: "domains" }]);
    const w = await t.pool.query<{ now: boolean; tomorrow: boolean }>(
      `select bool_or(now() >= lo and now() < hi) as now, bool_or(now() + interval '1 day' >= lo and now() + interval '1 day' < hi) as tomorrow
         from (select substring(pg_get_expr(k.relpartbound, k.oid) from 'FROM \\(''([^'']+)''\\)')::timestamptz as lo,
                      substring(pg_get_expr(k.relpartbound, k.oid) from 'TO \\(''([^'']+)''\\)')::timestamptz as hi
                 from pg_inherits i join pg_class k on k.oid = i.inhrelid where i.inhparent = '${S}'::regclass) b`,
    );
    expect(w.rows[0]).toEqual({ now: true, tomorrow: true });
    // The BRIN of a day partition is set to autosummarize, as the public tick tables' are.
    const brin = await t.pool.query<{ n: number }>(
      `select count(*)::int as n from pg_inherits i join pg_index x on x.indrelid = i.inhrelid join pg_class ic on ic.oid = x.indexrelid join pg_am am on am.oid = ic.relam
        where i.inhparent = '${S}'::regclass and am.amname = 'brin' and 'autosummarize=on' = any(coalesce(ic.reloptions, '{}'))`,
    );
    expect(brin.rows[0]?.n).toBe(34);
  });

  it("the partition helper keeps both schemas: a second run makes nothing, a missing day of a domain tick table is made again", async () => {
    await t.planted(async (c) => {
      const notes: string[] = [];
      c.on("notice", (m) => notes.push(m.message ?? ""));
      const none = /^ensure_daily_partitions: \d+ table\(s\) on the daily schedule in schema\(s\) public, domains, days .* 0 partition\(s\) created/;
      await c.query("select ensure_daily_partitions(30)");
      // serve's boot made every day of both schemas; only for a database made before midnight the first run adds today's last day
      const today = (await c.query<{ d: string }>("select to_char(current_date, 'YYYY-MM-DD') as d")).rows[0]?.d;
      if (today === t.madeOn) expect(notes.at(-1)).toMatch(none);
      await c.query("select ensure_daily_partitions(30)");
      expect(notes.at(-1)).toMatch(none);
      const day = (await c.query<{ d: string }>("select to_char(current_date + 5, 'YYYYMMDD') as d")).rows[0]?.d ?? "";
      await c.query(`alter table ${S} detach partition domains.parking_occupancy_${day}`);
      await c.query(`drop table domains.parking_occupancy_${day}`);
      await c.query("select ensure_daily_partitions(30)");
      expect(notes.at(-1)).toMatch(/ 1 partition\(s\) created/);
      expect((await c.query(`select to_regclass('domains.parking_occupancy_${day}') is not null as ok`)).rows).toEqual([{ ok: true }]);
    });
  });

  it("the partition helper refuses a range-partitioned domain table that is not keyed on observed_at, naming its schema", async () => {
    await t.planted(async (c) => {
      await c.query("create table domains.vf_probe (k int) partition by range (k)");
      const e = await refusal(c.query("select ensure_daily_partitions()"));
      expect(e?.code).toBe("P0001");
      expect(e?.message).toMatch(/^ensure_daily_partitions: range-partitioned table\(s\) outside the daily schedule in schema domains: vf_probe partitioned by RANGE \(k\)\. /);
    });
  });

  it("keeps the public status ticks' retention, the domains row gone with its table, and the helper refuses a domains tick table without one", async () => {
    const r = await t.pool.query<{ schema_name: string; table_name: string; keep_days: number; archive: boolean }>("select schema_name, table_name, keep_days, archive from partition_retention where table_name = 'charging_point_status' order by 1, 2");
    // 0296's domains row went with domains.charging_point_status (0392); the public row of 0305 stays.
    expect(r.rows).toEqual([{ schema_name: "public", table_name: "charging_point_status", keep_days: 14, archive: true }]);
    // Every domains tick table has its row.
    const missing = await t.pool.query<{ t: string }>(
      `select c.relname as t from pg_partitioned_table p join pg_class c on c.oid = p.partrelid
        where c.relnamespace = 'domains'::regnamespace and not exists (select 1 from partition_retention r where r.schema_name = 'domains' and r.table_name = c.relname)`,
    );
    expect(missing.rows).toEqual([]);
    await t.planted(async (c) => {
      await c.query("create table domains.vf_ticks (observed_at timestamptz not null) partition by range (observed_at)");
      const e = await refusal(c.query("select ensure_daily_partitions()"));
      expect(e?.message).toBe(
        "ensure_daily_partitions: tick table(s) of schema domains without a row in partition_retention: vf_ticks. Add the row (how many days a day partition is kept, and whether it is archived first) in the migration that creates the table.",
      );
    });
    await t.planted(async (c) => {
      for (const [sql, word] of [
        ["insert into partition_retention values ('domains', 'x', 0, true, 'r')", "partition_retention_keep_days"],
        ["insert into partition_retention values ('domains', 'x', 1, true, '')", "partition_retention_reason"],
        ["insert into partition_retention values ('domains', 'parking_occupancy', 1, true, 'r')", "partition_retention_pkey"],
      ] as const) {
        await c.query("savepoint s");
        expect((await refusal(c.query(sql)))?.message, word).toContain(word);
        await c.query("rollback to savepoint s");
      }
    });
    expect((await t.readable(["public.partition_retention"])).open).toEqual([]);
  });

  it("the partition helper still refuses a public schema below its floor", async () => {
    await t.planted(async (c) => {
      await c.query("savepoint s");
      await c.query("update partition_settings set min_daily_tables = 1000");
      const e = await refusal(c.query("select ensure_daily_partitions()"));
      await c.query("rollback to savepoint s");
      expect(e?.message).toMatch(/^ensure_daily_partitions: \d+ range-partitioned table\(s\) keyed on observed_at in schema public, expected at least 1000 /);
      await c.query("delete from partition_settings");
      expect((await refusal(c.query("select ensure_daily_partitions()")))?.message).toMatch(/^ensure_daily_partitions: no row in partition_settings/);
    });
  });

  it("has the constraints and indexes of the convention", async () => {
    const own = /T_(geom_point|refill_nonempty|address_object) /;
    const h2 = await t.shape("hydrogen_stations");
    expect(h2.filter((d) => own.test(d))).toEqual([
      "c T_address_object CHECK (((address IS NULL) OR (jsonb_typeof(address) = 'object'::text)))",
      "c T_geom_point CHECK (((geom IS NULL) OR (geometrytype(geom) = 'POINT'::text)))",
      "c T_refill_nonempty CHECK (((jsonb_typeof(refill) = 'array'::text) AND (jsonb_array_length(refill) > 0)))",
    ]);
    expect(h2.filter((d) => !own.test(d))).toEqual(await t.convention());
  });

  it("enables and forces row-level security with the policies of speed_cameras", async () => {
    expect(await t.rls("hydrogen_stations")).toEqual({ e: true, f: true });
    expect(await t.policies("hydrogen_stations")).toEqual(await t.policies("speed_cameras"));
  });

  it("has no merged view (0392), and the domain charging tables are gone", async () => {
    expect(await t.columnsOf("hydrogen_stations_merged")).toEqual([]);
    for (const gone of ["charging_points", "charging_points_merged", "charging_point_status"]) expect(await t.columnsOf(gone), gone).toEqual([]);
  });

  it("grants what speed_cameras grants on the state table, no day partition a grant of its own, and no reader anything", async () => {
    const g = await t.grants(["hydrogen_stations", "speed_cameras"]);
    expect(g.get("hydrogen_stations")).toEqual(g.get("speed_cameras"));
    expect(g.get("hydrogen_stations")).toEqual(["viafrei_ingestor:INSERT,SELECT,UPDATE"]);
    // A day partition carries no grant of its own: it is reached through its parent only.
    const part = await t.pool.query<{ n: number }>(`select count(*)::int as n from pg_inherits i join pg_class k on k.oid = i.inhrelid where i.inhparent = '${S}'::regclass and k.relacl is not null`);
    expect(part.rows[0]?.n).toBe(0);
    const r = await t.readable([H]);
    expect(r.checked).toBe(READERS.length);
    expect(r.open).toEqual([]);
  });

  it("takes a hydrogen station through the ingestor's upsert, and an unchanged one moves no row", async () => {
    await t.asSource("h2-high", async (c) => {
      expect((await upsert(c, "h2-high", [STATION])).rows).toEqual([{ inserted: true }]);
      expect((await upsert(c, "h2-high", [STATION])).rows).toEqual([]);
      const before = (await c.query<{ u: string }>(`select updated_at::text as u from ${H}`)).rows[0]?.u;
      expect((await upsert(c, "h2-high", [{ ...STATION, refill: [{ pressure: "350 bar", vehicle: "bus", state: "open" }] }])).rows).toEqual([{ inserted: false }]);
      const after = await c.query<{ moved: boolean }>(`select updated_at > $1::timestamptz as moved from ${H}`, [before]);
      expect(after.rows).toEqual([{ moved: true }]);
      await upsert(c, "h2-high", [STATION]);
      const r = await c.query<Record<string, unknown>>(`select external_id, name, address, refill, opening, provider_updated_at = '2026-11-10T08:00:00Z' as at, ST_AsText(geom) as wkt from ${H}`);
      expect(r.rows).toEqual([
        { external_id: "H2-1", name: "H2 Musterstadt", address: STATION["address"], refill: STATION["refill"], opening: { always: true }, at: true, wkt: "POINT(9.993682 53.551086)" },
      ]);
    });
  });

  it("refuses a station without refill points, with refill points that are not a list, an address that is not an object, a line, or an empty key", async () => {
    await t.asSource("h2-high", async (c) => {
      for (const [row, code, word] of [
        [{ ...STATION, refill: null }, "23502", "refill"],
        [{ ...STATION, refill: [] }, "23514", "hydrogen_stations_refill_nonempty"],
        [{ ...STATION, refill: { pressure: "700 bar" } }, "23514", "hydrogen_stations_refill_nonempty"],
        [{ ...STATION, address: "Hafenstraße 1" }, "23514", "hydrogen_stations_address_object"],
        [{ ...STATION, geom_wkt: "LINESTRING(13 52, 13.1 52.1)" }, "23514", "hydrogen_stations_geom_point"],
        [{ ...STATION, external_id: "" }, "23514", "hydrogen_stations_external_id_check"],
      ] as const) {
        await c.query("savepoint s");
        const e = await refusal(upsert(c, "h2-high", [row]));
        await c.query("rollback to savepoint s");
        expect(e?.code, word).toBe(code);
        expect(e?.message, word).toContain(word);
      }
    });
  });

  it("refuses a station write for another source, a source of another domain, and without a source", async () => {
    await t.asSource("h2-high", async (c) => {
      expect((await refusal(upsert(c, "h2-low", [STATION])))?.code).toBe("42501");
    });
    await t.asSource("cameras-only", async (c) => {
      expect((await refusal(upsert(c, "cameras-only", [STATION])))?.code).toBe("42501");
    });
    await t.asSource(null, async (c) => {
      expect((await refusal(upsert(c, "h2-high", [STATION])))?.code).toBe("42501");
    });
  });

  it("lets a source close only its own stations", async () => {
    await t.asSource("h2-high", async (c) => {
      await upsert(c, "h2-high", [STATION]);
      await c.query("select set_config('viafrei.source_id', 'h2-low', true)");
      await upsert(c, "h2-low", [STATION]);
      const closed = await c.query(`update ${H} set closed_at = clock_timestamp() where feed = 'default' and closed_at is null and not (external_id = any($1::text[]))`, [["none"]]);
      expect(closed.rowCount).toBe(1);
      const r = await c.query<{ source_id: string; open: boolean }>(`select source_id, closed_at is null as open from ${H} order by source_id`);
      expect(r.rows).toEqual([
        { source_id: "h2-high", open: true },
        { source_id: "h2-low", open: false },
      ]);
    });
  });

  it("leaves the old tables as the baseline made them: the same columns and constraints", async () => {
    for (const table of ["charging_point_status", "charging_status_runs", "hydrogen_stations"]) {
      const a = await t.baselineAgreement(table);
      expect(a.baseline.columns.length, table).toBeGreaterThan(5);
      // 0433 drops the check of the hydrogen stations' credit
      const named = (d: string): boolean => d.startsWith("hydrogen_stations_licence ");
      expect(a.baseline.constraints.filter(named), table).toHaveLength(table === "hydrogen_stations" ? 1 : 0);
      expect(a.catalogue, table).toEqual({ ...a.baseline, constraints: a.baseline.constraints.filter((d) => !named(d)) });
    }
    // The old tick table is still on the daily schedule of its own schema.
    const kids = await t.pool.query<{ n: number }>("select count(*)::int as n from pg_inherits where inhparent = 'public.charging_point_status'::regclass");
    expect(kids.rows[0]?.n).toBe(34);
  });
});
