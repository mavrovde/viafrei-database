/**
 * The battery every domain migration of 0405-0409 runs against its own tables
 * (one database per test file, DomainDb): each table compared with
 * domains.speed_cameras (system columns, convention constraints and indexes,
 * policies, grants), its own checks and indexes by name, the tick tables'
 * day partitions and retention rows, the ingestor's upsert and append, a
 * source of another domain and none refused, every own check refusing its
 * row by name, and the old tables left as the baseline made them.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendSql, DomainDb, READERS, refusal, upsertSql } from "./domain-db.js";
import { expectSystemThenDomainColumns, expectTickShape } from "./domain-expect.js";

export type Cols = Readonly<Record<string, string>>;
export type Row = { external_id: string; match_key?: string | null; observed_at?: string | null; geom_wkt?: string | null } & Record<string, unknown>;
export type SuiteTable = {
  readonly name: string;
  readonly kind: "state" | "tick";
  readonly cols: Cols;
  readonly required: readonly string[];
  readonly defaults?: Readonly<Record<string, string>>;
  /** Own checks and indexes by name suffix: `c:<suffix>` or `i:<suffix>`. */
  readonly own: readonly string[];
  readonly sample: Row;
  /** A tick table's retention row. */
  readonly retention?: { readonly keep_days: number; readonly archive: boolean };
};
/** A row the table must refuse: the table, the row, the SQLSTATE and a word of the message (the constraint's name). */
export type RefusalCase = readonly [table: string, row: Row, code: string, word: string];

export const TZ = "timestamp with time zone";
export const ARRAY_DEFAULT = "'[]'::jsonb";

/** The checks of the feeds' names that 0423, 0429, 0430, 0433 and 0459 drop. */
const NAMED_FEEDS_GONE = new Set([
  "bfrk_stops_feed",
  "bw_detours_source_registered",
  "city_traffic_pulls_feed_registered",
  "city_traffic_segments_feed_registered",
  "delfi_service_alerts_licence",
  "gbfs_stations_source_known",
  "lorry_city_source",
  "lorry_long_network_source",
  "los_lane_sites_source_registered",
  "los_sites_source_registered",
  "los_state_source_registered",
  "los_lane_state_source_registered",
  "gbfs_systems_publisher_known",
  "mvv_bus_load_feed",
  "station_accessibility_source_registered",
  "station_equipment_source_registered",
  "station_equipment_stop_place_known",
  "station_equipment_state_source_registered",
  "stop_access_odbl_licence",
  "traffic_count_sites_feed_registered",
  "traffic_count_latest_feed_registered",
  "traffic_count_profiles_feed_registered",
  "gbfs_vehicles_source_known",
]);
/** The tables whose feeds the register's key judges since 0459. */
const KEYED_BY_REGISTER = new Set(["traffic_count_latest", "traffic_count_profiles", "gbfs_vehicles"]);
const withoutNamedFeeds = (table: string, baseline: readonly string[]): string[] =>
  [...baseline.filter((d) => !NAMED_FEEDS_GONE.has(d.split(" ")[0] ?? "")), ...(KEYED_BY_REGISTER.has(table) ? [`${table}_source_feed_fkey FOREIGN KEY (source_feed) REFERENCES public.feed_catalog(feed_key)`] : [])].sort((a, b) => (a < b ? -1 : 1));

/** The suite; `extra` adds the file's own tests inside the same describe, with the database. */
export function domainSuite(o: {
  readonly title: string;
  readonly version: number;
  readonly file: string;
  readonly suffix: string;
  readonly tables: readonly SuiteTable[];
  readonly refusals: readonly RefusalCase[];
  /** Old public tables of this domain that no later migration changed: compared with the baseline's text. */
  readonly old: readonly string[];
  /** Columns a later migration appended to an old table (0415 lorry_sevas.geom_utm), by table: held at its end. */
  readonly oldAdded?: Readonly<Record<string, readonly string[]>>;
  readonly extra: (t: DomainDb, h: Helpers, catalogue: Catalogue) => void;
}): void {
  const url = process.env["TEST_DATABASE_URL"];
  if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
    describe(o.title, () => {
      it("has a database to run against", () => {
        expect.fail(`VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the ${o.title} test did not run`);
      });
    });
  }
  describe.skipIf(url === undefined)(o.title, () => {
    const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", o.suffix);
    const src = (table: string): string => `${table.replaceAll("_", "-")}-a`;
    const byName = (n: string): SuiteTable => {
      const x = o.tables.find((y) => y.name === n);
      if (x === undefined) throw new Error(n);
      return x;
    };
    const write = (c: pg.PoolClient, table: SuiteTable, source: string, rows: Row[]): Promise<pg.QueryResult<{ inserted: boolean }>> =>
      c.query<{ inserted: boolean }>((table.kind === "tick" ? appendSql : upsertSql)(`domains.${table.name}`, table.cols), [JSON.stringify(rows), source, "default"]);
    const h: Helpers = { src, byName, write };
    const states = o.tables.filter((x) => x.kind === "state");
    const ticks = o.tables.filter((x) => x.kind === "tick");

    beforeAll(async () => {
      await t.make([...o.tables.map((x) => [src(x.name), x.name, 60] as const), ["cameras-only", "speed_cameras", 50]]);
    }, 900_000);
    afterAll(async () => {
      await t.drop();
    });

    it("is applied", async () => {
      expect((await t.pool.query("select 1 from schema_migrations where version = $1 and name = $2", [o.version, o.file])).rowCount).toBe(1);
    });

    const columns = async (): Promise<void> => {
      await expectSystemThenDomainColumns(t, o.tables);
    };

    const shape = async (): Promise<void> => {
      const model = await t.convention();
      for (const table of o.tables) {
        const shape = await t.shape(table.name);
        const own = table.own.map((x) => (x.startsWith("c:") ? `c T_${x.slice(2)} CHECK ` : `CREATE INDEX T_${x.slice(2)} ON `));
        for (const p of own) expect(shape.filter((d) => d.startsWith(p)), `${table.name}: ${p}`).toHaveLength(1);
        const rest = shape.filter((d) => !own.some((p) => d.startsWith(p)));
        if (table.kind === "state") expect(rest, table.name).toEqual(model);
        else expectTickShape(rest.filter((d) => !d.startsWith("CREATE INDEX T_brin ")), model, table.name, "ON ONLY");
        if (table.kind === "tick") expect(shape, table.name).toContain("CREATE INDEX T_brin ON ONLY domains.T USING brin (observed_at)");
      }
    };

    const policies = async (): Promise<void> => {
      const cameras = await t.policies("speed_cameras");
      for (const table of o.tables) {
        expect(await t.rls(table.name), table.name).toEqual({ e: true, f: true });
        expect(await t.policies(table.name), table.name).toEqual(table.kind === "state" ? cameras : cameras.filter((p) => p.cmd !== "UPDATE"));
      }
    };

    const grants = async (): Promise<void> => {
      for (const table of o.tables) expect(await t.columnsOf(`${table.name}_merged`), table.name).toEqual([]);
      const g = await t.grants([...o.tables.map((x) => x.name), "speed_cameras"]);
      for (const table of states) expect(g.get(table.name), table.name).toEqual(g.get("speed_cameras"));
      for (const table of ticks) expect(g.get(table.name), table.name).toEqual(["viafrei_ingestor:INSERT,SELECT"]);
      const r = await t.readable(o.tables.map((x) => `domains.${x.name}`));
      expect(r.checked).toBe(READERS.length * o.tables.length);
      expect(r.open).toEqual([]);
    };

    const partitions = async (): Promise<void> => {
      for (const table of o.tables) {
        const key = await t.pool.query<{ k: string | null }>(`select pg_get_partkeydef('domains.${table.name}'::regclass) as k`);
        expect(key.rows[0]?.k, table.name).toBe(table.kind === "tick" ? "RANGE (observed_at)" : null);
      }
      for (const table of ticks) {
        const kids = await t.pool.query<{ bound: string }>(`select pg_get_expr(k.relpartbound, k.oid) as bound from pg_inherits i join pg_class k on k.oid = i.inhrelid where i.inhparent = 'domains.${table.name}'::regclass`);
        expect(kids.rows.length, table.name).toBeGreaterThan(30);
        expect(kids.rows.filter((x) => x.bound === "DEFAULT"), table.name).toEqual([]);
      }
      const r = await t.pool.query<{ table_name: string; keep_days: number; archive: boolean }>(
        "select table_name, keep_days, archive from partition_retention where schema_name = 'domains' and table_name = any($1::text[]) order by 1",
        [o.tables.map((x) => x.name)],
      );
      expect(r.rows).toEqual(ticks.map((x) => ({ table_name: x.name, ...x.retention })).sort((a, b) => (a.table_name < b.table_name ? -1 : 1)));
    };

    it("takes one row into each state table through the ingestor's upsert, reads it back, and an unchanged one moves no row", async () => {
      for (const table of states) {
        await t.asSource(src(table.name), async (c) => {
          const row = table.sample;
          expect((await write(c, table, src(table.name), [row])).rows, table.name).toEqual([{ inserted: true }]);
          expect((await write(c, table, src(table.name), [row])).rows, table.name).toEqual([]);
          const back = (await c.query<Record<string, unknown>>(`select * from domains.${table.name}`)).rows[0] ?? {};
          for (const k of Object.keys(table.cols)) expect(norm(back[k], table.cols[k]), `${table.name}.${k}`).toEqual(norm(row[k] ?? null, table.cols[k]));
        });
      }
    });

    it("appends to each tick table and reads it back: a repeat is a no-op, and nothing is updated or deleted", async () => {
      for (const table of ticks) {
        await t.asSource(src(table.name), async (c) => {
          expect((await write(c, table, src(table.name), [table.sample])).rows, table.name).toEqual([{ inserted: true }]);
          expect((await write(c, table, src(table.name), [table.sample])).rows, table.name).toEqual([]);
          const back = (await c.query<Record<string, unknown>>(`select * from domains.${table.name}`)).rows[0] ?? {};
          for (const k of Object.keys(table.cols)) expect(norm(back[k], table.cols[k]), `${table.name}.${k}`).toEqual(norm(table.sample[k] ?? null, table.cols[k]));
          await c.query("savepoint s");
          expect((await refusal(c.query(`update domains.${table.name} set extras = '{"x":1}'`)))?.code, table.name).toBe("42501");
          await c.query("rollback to savepoint s");
          await c.query("savepoint s");
          expect((await refusal(c.query(`delete from domains.${table.name}`)))?.code, table.name).toBe("42501");
          await c.query("rollback to savepoint s");
        });
      }
    });

    it("refuses a source registered for another domain, and a write with no source", async () => {
      for (const table of o.tables) {
        const other = o.tables.find((x) => x.name !== table.name);
        if (other !== undefined) {
          await t.asSource(src(other.name), async (c) => {
            expect((await refusal(write(c, table, src(other.name), [table.sample])))?.code, `${table.name} by ${other.name}`).toBe("42501");
          });
        }
        await t.asSource("cameras-only", async (c) => {
          expect((await refusal(write(c, table, "cameras-only", [table.sample])))?.code, table.name).toBe("42501");
        });
        await t.asSource(null, async (c) => {
          expect((await refusal(write(c, table, src(table.name), [table.sample])))?.code, table.name).toBe("42501");
        });
      }
    });

    it("refuses each row its own checks refuse, by constraint name", async () => {
      for (const [name, row, code, word] of o.refusals) {
        await t.asSource(src(name), async (c) => {
          const e = await refusal(write(c, byName(name), src(name), [row]));
          expect(e?.code, word).toBe(code);
          expect(e?.message, word).toContain(word);
        });
      }
    });

    it("leaves the old tables as the baseline made them: the same columns and constraints", async () => {
      for (const table of o.old) {
        const a = await t.baselineAgreement(table);
        expect(a.baseline.columns.length, table).toBeGreaterThan(3);
        expect(a.catalogue, table).toEqual({ columns: [...a.baseline.columns, ...(o.oldAdded?.[table] ?? [])], constraints: withoutNamedFeeds(table, a.baseline.constraints) });
      }
    });

    o.extra(t, h, { columns, shape, policies, grants, partitions });
  });
}

/**
 * The catalogue assertions, which each test file registers under its own literal titles (the schema coverage
 * manifest names a test by the title in its file): columns, shape, policies, grants, partitions.
 */
export type Catalogue = Readonly<Record<"columns" | "shape" | "policies" | "grants" | "partitions", () => Promise<void>>>;

export type Helpers = {
  readonly src: (table: string) => string;
  readonly byName: (n: string) => SuiteTable;
  readonly write: (c: pg.PoolClient, table: SuiteTable, source: string, rows: Row[]) => Promise<pg.QueryResult<{ inserted: boolean }>>;
};

/** A value read back or written, compared the same way: instants as ISO strings, numerics as numbers, dates as YYYY-MM-DD. */
export function norm(v: unknown, type?: string): unknown {
  if (v instanceof Date && type === "date") return `${String(v.getFullYear())}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string" && type === TZ) return new Date(v).toISOString();
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) && type !== "text") return Number(v);
  return v;
}
