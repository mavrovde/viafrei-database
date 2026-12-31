/**
 * 0469 and 0470: a place of OpenStreetMap may have no name of its own, whatever its kind.
 *
 *  - every kind is taken without a name, with an operator, with a brand and with neither; the two forms of a name are
 *    set together or empty together, and none is blank;
 *  - the ingestor writes such a row, the API reads it, and contract.poi shows it with an empty name;
 *  - the file waits for its lock no longer than a reader can, and the check is validated;
 *  - the way back deletes the places without a name but for car parks, and gives the check and the texts of 0462 back.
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
requireDatabase(url, "0469 places without a name", "0469");

const text = (file: string): string => readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8");
const FILE = text("0469_places_without_name.sql");
const VALIDATED = text("0470_places_without_name_validated.sql");
/** The statements of a file's way back, in order, without its transactions and the VACUUM, which runs in none. */
const wayBack = (sql: string): string[] =>
  [...sql.slice(sql.indexOf("-- rollback:")).matchAll(/^-- {3}(.*)$/gmu)].map((m) => m[1] ?? "").filter((l) => !/^(?:begin;|commit;|vacuum )/u.test(l));

const PUT = `insert into public.osm_pois (osm_type, osm_id, name, name_norm, category, category_value, operator, brand, geom, extract_date)
  values ('node', $1, $2, $3, $4, $5, $6, $7, 'SRID=4326;POINT(9 50)', '2026-12-31')`;
const KINDS = [
  ["amenity", "atm"],
  ["amenity", "parking"],
  ["amenity", "toilets"],
  ["shop", "bakery"],
  ["office", "company"],
  ["tourism", "information"],
  ["healthcare", "doctor"],
  ["leisure", "playground"],
  ["industrial", "depot"],
  ["historic", "memorial"],
  ["natural", "peak"],
  ["highway", "motorway_junction"],
  ["building", "retail"],
  ["railway", "subway"],
] as const;
const CHECKS = "select conname::text n, pg_get_constraintdef(oid) d, convalidated v from pg_constraint where conrelid = 'public.osm_pois'::regclass and conname ~ '_name_' order by 1";
const says = (table: string): string => `col_description('${table}'::regclass, (select attnum from pg_attribute where attrelid = '${table}'::regclass and attname = 'name'))`;
const SAYS = `select ${says("public.osm_pois")} col, ${says("contract.poi")} poi, obj_description('public.osm_pois'::regclass, 'pg_class') tab`;

describe.skipIf(url === undefined)("0469 places without a name", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "unnamed0469");
  /** "ok", or the check that refused the row; its effect is undone. */
  const tried = async (c: pg.PoolClient, values: unknown[]): Promise<string> => {
    await c.query("savepoint s");
    const e: { constraint?: string; message: string } | null = await refusal(c.query(PUT, values));
    await c.query("rollback to savepoint s");
    return e === null ? "ok" : (e.constraint ?? e.message);
  };

  it("a place of every kind may have no name, and the two forms of a name are set together or empty together", async () => {
    await t.planted(async (c) => {
      for (const kind of KINDS) {
        const label = kind.join("=");
        for (const who of [["Sparkasse Test", null], [null, "Testmarke"], [null, null]]) expect(await tried(c, [1, null, null, ...kind, ...who]), label).toBe("ok");
        expect(await tried(c, [1, "Test", "test", ...kind, null, null]), label).toBe("ok");
        for (const names of [["Test", null], [null, "test"]]) expect(await tried(c, [1, ...names, ...kind, null, null]), label).toBe("osm_pois_name_whole_or_empty");
      }
      for (const names of [["", "test"], ["Test", ""], ["", ""]]) expect(await tried(c, [1, ...names, "amenity", "atm", null, null])).toBe("osm_pois_name_not_blank");
    });
  });

  it("the ingestor writes a place without a name; the API reads it, with its operator beside the empty name", async () => {
    await t.planted(async (c) => {
      await c.query("alter table public.osm_pois disable trigger user");
      await c.query("select set_config('viafrei.source_id', 'vf0469', true)");
      await c.query("set local role viafrei_ingestor");
      await c.query(PUT, [9000000469, null, null, "amenity", "atm", "Sparkasse Test", null]);
      await c.query("set local role api_reader");
      expect((await c.query("select name, name_norm, operator from public.osm_pois where osm_id = 9000000469")).rows).toEqual([{ name: null, name_norm: null, operator: "Sparkasse Test" }]);
      await c.query("reset role");
      expect((await c.query("select name, name_fold, operator_name from contract.poi where category_value = 'atm'")).rows).toEqual([{ name: null, name_fold: null, operator_name: "Sparkasse Test" }]);
    });
  });

  it("the file closes one table, gives up at once beside a transaction that stays, and the check is validated", async () => {
    expect((await t.pool.query(CHECKS)).rows).toEqual([
      { n: "osm_pois_name_not_blank", d: "CHECK (((name <> ''::text) AND (name_norm <> ''::text)))", v: true },
      { n: "osm_pois_name_whole_or_empty", d: "CHECK (((name IS NULL) = (name_norm IS NULL)))", v: true },
    ]);
    await t.planted(async (c) => {
      await c.query(FILE);
      const locked = await c.query(
        "select distinct relation::regclass::text r from pg_locks where pid = pg_backend_pid() and mode = 'AccessExclusiveLock' and relation in (select oid from pg_class where relkind in ('r', 'v'))",
      );
      expect(locked.rows).toHaveLength(1);
      expect((await c.query("select current_setting('lock_timeout') l, current_setting('deadlock_timeout') d")).rows).toEqual([{ l: "200ms", d: "50ms" }]);
    });
    const other = await t.pool.connect();
    try {
      await other.query("begin");
      await other.query("select 1 from public.osm_pois limit 1");
      await t.planted(async (c) => {
        const t0 = performance.now();
        expect((await refusal(c.query(FILE)))?.code).toBe("55P03");
        expect(performance.now() - t0).toBeLessThan(1000);
      });
    } finally {
      await other.query("rollback");
      other.release();
    }
  });

  it("the way back keeps the car parks without a name and gives 0462 back; the files applied after it give this head again", async () => {
    const [checks, comments] = [(await t.pool.query(CHECKS)).rows, (await t.pool.query(SAYS)).rows];
    await t.planted(async (c) => {
      await c.query("alter table public.osm_pois disable trigger user");
      for (const [id, name, kind] of [[1, null, "parking"], [2, null, "atm"], [3, "Test", "atm"]] as const) await c.query(PUT, [id, name, name === null ? null : "test", "amenity", kind, null, null]);
      for (const f of [VALIDATED, FILE]) for (const l of wayBack(f)) await c.query(l);
      expect((await c.query("select osm_id::int id from public.osm_pois order by 1")).rows).toEqual([{ id: 1 }, { id: 3 }]);
      expect((await c.query("select 1 from schema_migrations where version in (469, 470)")).rowCount).toBe(0);
      expect((await c.query(CHECKS)).rows[1]).toEqual({
        n: "osm_pois_name_unless_car_park",
        d: "CHECK ((((name IS NOT NULL) AND (name_norm IS NOT NULL)) OR ((name IS NULL) AND (name_norm IS NULL) AND (category = 'amenity'::text) AND (category_value = 'parking'::text))))",
        v: true,
      });
      const was = (await c.query<Record<string, string>>(SAYS)).rows[0] ?? {};
      const older = text("0462_osm_place_facts.sql");
      for (const [of, key] of [["column public.osm_pois.name", "col"], ["column contract.poi.name", "poi"], ["table public.osm_pois", "tab"]] as const)
        expect(older).toContain(`\ncomment on ${of} is '${(was[key] ?? "none").replaceAll("'", "''")}';`);
      for (const f of [FILE, VALIDATED]) await c.query(f);
      expect((await c.query(CHECKS)).rows).toEqual(checks);
      expect((await c.query(SAYS)).rows).toEqual(comments);
    });
  });
});
