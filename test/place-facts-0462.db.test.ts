/**
 * 0462 to 0468: the facts of a place in osm_pois, the four tables of car parks and charging_sites.
 *
 *  - each table has the columns its migration names, of one type and with one comment everywhere, none with a default, and
 *    no second column for the hours where the table has `opening`;
 *  - a car park of OpenStreetMap may have no name, no other place may, and name and name_norm are empty together;
 *  - the checks ask for the form: the words of wheelchair, an object of a bounded size, no blank;
 *  - every role holds on a new column what it holds on the column beside it, and the ingestor and the API use them;
 *  - no file closes more than one table, none waits long for its lock, and an autovacuum gives way to it;
 *  - the checks are validated, the files applied again change nothing, and the way back gives the tables of before.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { refusal } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0462 facts of a place", "0462");

const FILES = [
  "0462_osm_place_facts.sql",
  "0463_parking_facilities_facts.sql",
  "0464_parking_facilities_bysa_facts.sql",
  "0465_parking_facilities_odbl_facts.sql",
  "0466_parking_facilities_sid_facts.sql",
  "0467_charging_sites_facts.sql",
  "0468_place_facts_validated.sql",
] as const;
const text = (file: string): string => readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8");
/** The statements of a file's way back, in order, without its transaction. */
const wayBack = (file: string): string[] => {
  const sql = text(file);
  return [...sql.slice(sql.indexOf("-- rollback:")).matchAll(/^-- {3}(.*)$/gmu)].map((m) => m[1] ?? "").filter((l) => !/^(?:begin;|commit;)/u.test(l));
};

const TYPES: Readonly<Record<string, string>> = {
  opening_hours: "text",
  phone: "text",
  website: "text",
  wheelchair: "text",
  fee: "text",
  price_text: "text",
  payment: "jsonb",
  facts_stated_on: "date",
  facts: "jsonb",
};
const ALL = Object.keys(TYPES);
const CAR_PARK = ALL.filter((c) => c !== "opening_hours");
/** Each table: its new columns, the column beside them whose rights they share, and a row without any fact. */
const TABLES: Readonly<Record<string, { readonly cols: readonly string[]; readonly beside: string; readonly row: string }>> = {
  osm_pois: { cols: ALL, beside: "access", row: "(osm_type, osm_id, name, name_norm, category, category_value, geom, extract_date) values ('node', 9000000462, 'Test', 'test', 'amenity', 'cafe', 'SRID=4326;POINT(9 50)', '2026-12-30')" },
  parking_facilities: { cols: CAR_PARK, beside: "address", row: "(source_feed, external_id, kind, geom, attribution_id) values ('vf0462', 'p', 'car_park', 'SRID=4326;POINT(9 50)', 'x')" },
  parking_facilities_bysa: { cols: CAR_PARK, beside: "address", row: "(source_feed, external_id, kind, geom, attribution_id) values ('vf0462', 'p', 'car_park', 'SRID=4326;POINT(9 50)', 'x')" },
  parking_facilities_odbl: { cols: CAR_PARK, beside: "address", row: "(source_feed, external_id, kind, geom, attribution_id) values ('vf0462', 'p', 'car_park', 'SRID=4326;POINT(9 50)', 'x')" },
  parking_facilities_sid: { cols: ALL, beside: "address", row: "(source_feed, external_id, kind, geom, attribution_id) values ('vf0462', 'p', 'car_park', 'SRID=4326;POINT(9 50)', 'x')" },
  charging_sites: { cols: ["opening_hours", "phone", "wheelchair", "payment", "facts"], beside: "street", row: "(source_feed, site_id, geom) values ('vf0462', 's', 'SRID=4326;POINT(9 50)')" },
};
const SAMPLE: Readonly<Record<string, string>> = {
  opening_hours: "Mo-Fr 08:00-18:00; PH off",
  phone: "+49 30 1234567",
  website: "https://example.org/",
  wheelchair: "limited",
  fee: "yes @ (Mo-Fr 08:00-18:00)",
  price_text: "1.50 EUR/hour",
  payment: '{"cash": "yes"}',
  facts_stated_on: "2026-05-11",
  facts: '{"max_stay_min": 120}',
};
const NAMES = Object.keys(TABLES)
  .map((n) => `'${n}'`)
  .join(", ");
/** Columns, checks and comments of the six tables, and what contract.poi says of a name: what a second run must leave and the way back must restore. */
const STATE = `select c.relname t, a.attname::text n, format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then ' not null' else '' end d, col_description(c.oid, a.attnum) says
   from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped where c.relnamespace = 'public'::regnamespace and c.relname in (${NAMES})
  union all select c.relname, k.conname::text, pg_get_constraintdef(k.oid), k.convalidated::text from pg_class c join pg_constraint k on k.conrelid = c.oid and k.contype = 'c' where c.relnamespace = 'public'::regnamespace and c.relname in (${NAMES})
  union all select 'contract.poi', a.attname, '', col_description(a.attrelid, a.attnum) from pg_attribute a where a.attrelid = 'contract.poi'::regclass and a.attname in ('name', 'name_fold')
  union all select c.relname, 'table', '', obj_description(c.oid, 'pg_class') from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in (${NAMES}) order by 1, 2`;
type Held = { t: string; n: string; d: string; says: string | null };

describe.skipIf(url === undefined)("0462 facts of a place", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "facts0462");
  const held = async (c: pg.Pool | pg.PoolClient = t.pool): Promise<Held[]> => (await c.query<Held>(STATE)).rows;
  /** The row of a table, its owner and licence guards off: these tests are about the columns. */
  const plant = async (c: pg.PoolClient, table: string): Promise<void> => {
    await c.query(`alter table public.${table} disable trigger user`);
    await c.query(`insert into public.${table} ${TABLES[table]!.row}`);
  };
  /** "ok", or the check that refused the statement; its effect is undone. */
  const tried = async (c: pg.PoolClient, sql: string, values: unknown[] = []): Promise<string> => {
    await c.query("savepoint s");
    const e: { constraint?: string; message: string } | null = await refusal(c.query(sql, values));
    await c.query("rollback to savepoint s");
    return e === null ? "ok" : (e.constraint ?? e.message);
  };

  it("each table has its facts, of one type and one meaning everywhere, and each says what empty means", async () => {
    const rows = await held();
    const of = (table: string, name: string): Held | undefined => rows.find((r) => r.t === table && r.n === name);
    for (const [table, x] of Object.entries(TABLES)) {
      expect(ALL.filter((c) => of(table, c) !== undefined), table).toEqual(x.cols);
      for (const c of x.cols) {
        expect(of(table, c)?.d, `${table}.${c}`).toBe(TYPES[c]);
        const says = of(table, c)?.says ?? "";
        expect(says, `${table}.${c}`).toMatch(/Empty = (?:not|none) stated/);
        expect(says.startsWith(of("osm_pois", c)?.says ?? "none"), `${table}.${c}`).toBe(true);
      }
      // the hours stand in one column
      expect([of(table, "opening"), of(table, "opening_hours")].filter((h) => h !== undefined), table).toHaveLength(1);
      // one home a fact: the hours in opening, and what its old keys hold named where it goes
      if (of(table, "opening") !== undefined) {
        expect(of(table, "opening")?.says, table).toMatch(/hours alone.+old and get no new writer: a price goes to price_text, .+ to fee, a longest stay to max_stay_min in facts\. .+ the new column first, then the old key\. Empty = not stated/);
        for (const [c, old] of [["fee", "opening.fees"], ["price_text", "opening.fees"], ["facts", "opening.max_stay"]] as const) expect(of(table, c)?.says, `${table}.${c}`).toContain(`stands in ${old}: the reader takes`);
      }
      if (x.cols.includes("phone")) expect(of(table, "phone")?.says).toMatch(/contact rule .+ no mobile number/);
    }
    for (const c of ["name", "name_norm"]) expect(of("osm_pois", c)?.says).toMatch(/^The name .+\. Empty /);
    expect(of("contract.poi", "name")?.says).toMatch(/Can be empty .+ for a car park/);
    expect(of("contract.poi", "name_fold")?.says).toMatch(/Empty exactly where name is/);
    const defaults = await t.pool.query(`select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid where c.relnamespace = 'public'::regnamespace and c.relname in (${NAMES}) and a.attname = any($1) and a.atthasdef`, [ALL]);
    expect(defaults.rowCount).toBe(0);
  });

  it("a car park may have no name, nothing else may, and the two forms of a name are empty together", async () => {
    const put = "insert into public.osm_pois (osm_type, osm_id, name, name_norm, category, category_value, geom, extract_date) values ('way', 9000000463, $1, $2, $3, $4, 'SRID=4326;POINT(9 50)', '2026-12-30')";
    const RULE = "osm_pois_name_unless_car_park";
    await t.planted(async (c) => {
      expect(await tried(c, put, [null, null, "amenity", "parking"])).toBe("ok");
      expect(await tried(c, put, ["P1", "p1", "amenity", "parking"])).toBe("ok");
      expect(await tried(c, put, ["Test", "test", "shop", "bakery"])).toBe("ok");
      for (const kind of [["amenity", "toilets"], ["amenity", "bicycle_parking"], ["building", "parking"], ["shop", "bakery"]]) expect(await tried(c, put, [null, null, ...kind]), kind.join("=")).toBe(RULE);
      for (const names of [["P1", null], [null, "p1"]]) for (const value of ["parking", "cafe"]) expect(await tried(c, put, [...names, "amenity", value]), JSON.stringify(names)).toBe(RULE);
      for (const names of [["", "p1"], ["P1", ""]]) expect(await tried(c, put, [...names, "amenity", "parking"])).toBe("osm_pois_name_not_blank");
    });
  });

  it("the checks ask for the form alone: the words of wheelchair, an object of a bounded size, no blank", async () => {
    await t.planted(async (c) => {
      for (const [table, x] of Object.entries(TABLES)) {
        await plant(c, table);
        const set = (col: string, value: string): Promise<string> => tried(c, `update public.${table} set ${col} = $1::${TYPES[col]!}`, [value]);
        for (const col of x.cols) expect(await set(col, SAMPLE[col]!), `${table}.${col}`).toBe("ok");
        for (const w of ["yes", "no", "designated"]) expect(await set("wheelchair", w), `${table} ${w}`).toBe("ok");
        for (const w of ["", "Yes", "unknown"]) expect(await set("wheelchair", w), `${table} "${w}"`).toBe(`${table}_wheelchair_known`);
        for (const [col, limit] of [["payment", 4096], ["facts", 16384]] as const) {
          // {"k": "…"} is nine bytes and the value
          const sized = (bytes: number): string => JSON.stringify({ k: "x".repeat(bytes - 9) });
          expect(await set(col, sized(limit)), `${table}.${col}`).toBe("ok");
          for (const v of [sized(limit + 1), "[]", '"yes"', "null", "1"]) expect(await set(col, v), `${table}.${col} ${v.slice(0, 9)}`).toBe(`${table}_facts_form`);
        }
        for (const col of x.cols.filter((k) => TYPES[k] === "text" && k !== "wheelchair")) for (const v of ["", " ", "   "]) expect(await set(col, v), `${table}.${col} "${v}"`).toBe(`${table}_facts_not_blank`);
      }
    });
  });

  it("every role holds on a new column what it holds on the column beside it; the ingestor writes them and the API reads them", async () => {
    for (const [table, x] of Object.entries(TABLES)) {
      const { rows } = await t.pool.query<{ r: string; p: string; c: string }>(
        `select r.rolname r, p, a.c from pg_roles r cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p cross join unnest($2::text[]) a(c)
          where (r.rolname like 'viafrei\\_%' or r.rolname in ('api_reader', 'api_access'))
            and has_column_privilege(r.oid, $1::regclass, a.c, p) <> has_column_privilege(r.oid, $1::regclass, $3, p)`,
        [`public.${table}`, x.cols, x.beside],
      );
      expect(rows, table).toEqual([]);
    }
    await t.planted(async (c) => {
      for (const [table, x] of Object.entries(TABLES)) {
        await plant(c, table);
        // charging_sites asks by row whose feed it is
        if (table === "charging_sites") await c.query("insert into public.charging_feed_register (feed_key, source_id, role, site_rank, writer) values ('vf0462', 'vf0462', 'site', 89, 'ingestor')");
        await c.query("select set_config('viafrei.source_id', 'vf0462', true)");
        await c.query("set local role viafrei_ingestor");
        const set = x.cols.map((k, i) => `${k} = $${String(i + 1)}::${TYPES[k]!}`).join(", ");
        expect((await c.query(`update public.${table} set ${set}`, x.cols.map((k) => SAMPLE[k]))).rowCount, table).toBe(1);
        await c.query("set local role api_reader");
        const read = (await c.query<Record<string, string>>(`select ${x.cols.map((k) => `${k}::text`).join(", ")} from public.${table}`)).rows;
        expect(read, table).toEqual([Object.fromEntries(x.cols.map((k) => [k, SAMPLE[k]]))]);
        expect((await refusal(c.query(`update public.${table} set facts = null`)))?.code, table).toBe("42501");
        await c.query("rollback");
        await c.query("begin");
      }
    });
  });

  it("a file closes one table at a time, waits for it no longer than a reader can, and gives an autovacuum the sign to stop", async () => {
    for (const f of FILES.slice(0, -1)) {
      await t.planted(async (c) => {
        await c.query(text(f));
        const locked = (await c.query<{ r: string }>("select distinct relation::regclass::text r from pg_locks where pid = pg_backend_pid() and mode = 'AccessExclusiveLock' and relation in (select oid from pg_class where relkind in ('r', 'v'))")).rows;
        expect(locked, f).toHaveLength(1);
        expect((await c.query("select current_setting('lock_timeout') l, current_setting('deadlock_timeout') d")).rows, f).toEqual([{ l: "200ms", d: "50ms" }]);
      });
      // beside a transaction that stays, the file gives up at once and leaves nothing
      const table = /^alter table public\.(\w+)/mu.exec(text(f))?.[1] ?? "none";
      const other = await t.pool.connect();
      try {
        await other.query("begin");
        await other.query(`select 1 from public.${table} limit 1`);
        await t.planted(async (c) => {
          const t0 = performance.now();
          expect((await refusal(c.query(text(f))))?.code, f).toBe("55P03");
          expect(performance.now() - t0, f).toBeLessThan(1000);
        });
      } finally {
        await other.query("rollback");
        other.release();
      }
    }
  });

  it("the checks are validated, and the files applied again change nothing", async () => {
    const before = await held();
    const checks = before.filter((r) => /_(?:name_unless_car_park|wheelchair_known|facts_form|facts_not_blank)$/.test(r.n));
    expect(checks).toHaveLength(19);
    expect(checks.filter((r) => r.says !== "true")).toEqual([]);
    await t.planted(async (c) => {
      for (const f of FILES) await c.query(text(f));
      expect(await held(c)).toEqual(before);
    });
  });

  it("the way back drops the facts and the car parks without a name, and gives each text back; the files applied after it give this head again", async () => {
    const before = await held();
    const mine = (r: Held): boolean => ALL.includes(r.n) || /_(?:name_unless_car_park|wheelchair_known|facts_form|facts_not_blank)$/.test(r.n);
    await t.planted(async (c) => {
      await c.query("insert into public.osm_pois (osm_type, osm_id, category, category_value, geom, extract_date) values ('way', 9000000464, 'amenity', 'parking', 'SRID=4326;POINT(9 50)', '2026-12-30')");
      await plant(c, "osm_pois");
      for (const f of [...FILES].reverse()) for (const l of wayBack(f)) await c.query(l);
      expect((await c.query("select name from public.osm_pois")).rows).toEqual([{ name: "Test" }]);
      expect((await c.query("select 1 from schema_migrations where version between 462 and 468")).rowCount).toBe(0);
      const was = await held(c);
      expect(was.filter(mine)).toEqual([]);
      const at = (rows: readonly Held[], table: string, n: string): Held | undefined => rows.find((r) => r.t === table && r.n === n);
      for (const n of ["name", "name_norm"]) expect(at(was, "osm_pois", n)).toMatchObject({ d: "text not null", says: null });
      for (const n of ["name", "name_fold"]) expect(at(was, "contract.poi", n)?.says).toBeNull();
      expect(at(was, "osm_pois", "osm_pois_named")).toBeUndefined();
      const older = text("0303_carried_comments.sql");
      const quoted = (s: string | null | undefined): string => `'${(s ?? "none").replaceAll("'", "''")}'`;
      expect(older).toContain(`COMMENT ON TABLE public.osm_pois IS ${quoted(at(was, "osm_pois", "table")?.says)};`);
      expect(older).toContain(`COMMENT ON COLUMN public.parking_facilities.opening IS ${quoted(at(was, "parking_facilities", "opening")?.says)};`);
      for (const x of ["bysa", "odbl"]) expect(at(was, `parking_facilities_${x}`, "opening")?.says).toBeNull();
      // nothing else of the six tables moved
      const texts = new Set(["osm_pois.table", "contract.poi.name", "contract.poi.name_fold", "osm_pois.name", "osm_pois.name_norm", "parking_facilities.opening", "parking_facilities_bysa.opening", "parking_facilities_odbl.opening"]);
      const rest = (rows: readonly Held[]): Held[] => rows.filter((r) => !mine(r) && !texts.has(`${r.t}.${r.n}`));
      expect(rest(was)).toEqual(rest(before));
      for (const f of FILES) await c.query(text(f));
      expect(await held(c)).toEqual(before);
    });
  });
});
