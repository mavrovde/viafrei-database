/**
 * 0415: public.lorry_sevas.geom_utm, geom in ETRS89 / UTM zone 32N (EPSG:25832), kept by a trigger.
 *
 *  - the column is the table's last, a plain one, SRID 25832, of the geometry type of geom;
 *  - a written row carries it, an update of geom moves it, and a writer's own value is overwritten;
 *  - its planar distance agrees with the geography distance within 0.2 % from the west to the east of Germany;
 *  - api_reader reads the table whole (SELECT, no column grant); the view lorry_sevas_live is as before;
 *  - the fill gives every row written before the trigger its value, over more than one batch, with no table rewrite; the
 *    file run again writes no row.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0415 lorry sevas geom_utm", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0415 test did not run");
    });
  });
}

const FILE = "0415_lorry_sevas_geom_utm.sql";
const ROW = (key: string, wkt: string): string =>
  `insert into public.lorry_sevas (source_feed, feature_key, layer, geom, first_seen_at, source_publisher)
   values ('lorry_sevas_nrw', 'vf0415-${key}', 'restriction', ST_GeogFromText('SRID=4326;${wkt}'), now(), 'test') returning id`;
const CLEAN = "delete from public.lorry_sevas where feature_key like 'vf0415-%'";

describe.skipIf(url === undefined)("0415 lorry sevas geom_utm", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "lorry0415");
  const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await t.pool.query(sql, p)).rows as T[];

  it("is the table's last column, a plain geometry of SRID 25832, kept by the trigger", async () => {
    expect(
      await q(`select a.attname, a.attgenerated, format_type(a.atttypid, a.atttypmod) type, a.attnum = (select max(attnum) from pg_attribute where attrelid = a.attrelid and attnum > 0 and not attisdropped) last
                 from pg_attribute a where a.attrelid = 'public.lorry_sevas'::regclass and a.attname = 'geom_utm'`),
    ).toEqual([{ attname: "geom_utm", attgenerated: "", type: "geometry(Geometry,25832)", last: true }]);
  });

  it("carries geom in 25832 for a written row, moves with an update of geom, and overwrites a value of a writer", async () => {
    await t.pool.query(CLEAN);
    const [line] = await q<{ id: string }>(ROW("k1", "LINESTRING(6.95 50.94,6.96 50.94)"));
    const read = async (): Promise<Record<string, unknown>[]> =>
      q(`select ST_SRID(geom_utm) srid, ST_GeometryType(geom_utm) kind,
                ST_Equals(geom_utm, ST_Transform(geom::geometry, 25832)) same, round(ST_XMin(geom_utm))::int x
           from public.lorry_sevas where id = $1`, [line!.id]);
    const [first] = await read();
    expect({ ...first, x: undefined }).toEqual({ srid: 25832, kind: "ST_LineString", same: true, x: undefined });
    // Köln, 2.05° west of the zone's central meridian 9° E: about 144 km west of its false easting 500 000
    expect(Math.abs(Number(first!.x) - 356_000)).toBeLessThan(1_000);
    await t.pool.query("update public.lorry_sevas set geom = ST_GeogFromText('SRID=4326;POINT(9.0 51.0)') where id = $1", [line!.id]);
    expect(await read()).toEqual([{ srid: 25832, kind: "ST_Point", same: true, x: 500000 }]);
    // a value a writer gives is overwritten, on insert and on update
    const [own] = await q<{ id: string }>(
      `insert into public.lorry_sevas (source_feed, feature_key, layer, geom, geom_utm, first_seen_at, source_publisher)
       values ('lorry_sevas_nrw', 'vf0415-k2', 'restriction', ST_GeogFromText('SRID=4326;POINT(9 51)'), ST_SetSRID(ST_MakePoint(0, 0), 25832), now(), 'test') returning id`,
    );
    await t.pool.query("update public.lorry_sevas set geom_utm = null where id = $1", [line!.id]);
    for (const id of [line!.id, own!.id]) {
      expect(await q("select ST_Equals(geom_utm, ST_Transform(geom::geometry, 25832)) same from public.lorry_sevas where id = $1", [id])).toEqual([{ same: true }]);
    }
    await t.pool.query(CLEAN);
  });

  it("measures within 0.2 % of the geography distance from Aachen to Görlitz", async () => {
    await t.pool.query(CLEAN);
    // a rule 2 km east of each place, read from the place as the API's place read does
    const places: [string, number, number][] = [["Aachen", 6.08, 50.78], ["Köln", 6.96, 50.94], ["Berlin", 13.40, 52.52], ["Görlitz", 14.99, 51.15]];
    for (const [name, lon, lat] of places) {
      const [r] = await q<{ id: string }>(ROW(name, `POINT(${String(lon + 2000 / (111_320 * Math.cos((lat * Math.PI) / 180)))} ${String(lat)})`));
      const [d] = await q<{ geog: number; utm: number }>(
        `select ST_Distance(geom, ST_SetSRID(ST_MakePoint($2::float8, $3::float8), 4326)::geography) geog,
                ST_Distance(geom_utm, ST_Transform(ST_SetSRID(ST_MakePoint($2::float8, $3::float8), 4326), 25832)) utm
           from public.lorry_sevas where id = $1`,
        [r!.id, lon, lat],
      );
      expect(Math.abs(d!.utm / d!.geog - 1), name).toBeLessThan(0.002);
    }
    await t.pool.query(CLEAN);
  });

  it("api_reader reads the table whole, and the view is as it was", async () => {
    expect(await q("select has_table_privilege('api_reader', 'public.lorry_sevas', 'select') t, has_table_privilege('api_reader', 'public.lorry_sevas', 'insert,update,delete') w")).toEqual([{ t: true, w: false }]);
    expect(await q("select count(*)::int n from pg_attribute where attrelid = 'public.lorry_sevas'::regclass and attacl is not null")).toEqual([{ n: 0 }]);
    const cols = (await q<{ a: string }>("select attname a from pg_attribute where attrelid = 'public.lorry_sevas_live'::regclass and attnum > 0 order by attnum")).map((x) => x.a);
    expect(cols).not.toContain("geom_utm");
    expect(cols.at(-1)).toBe("first_seen_at");
  });

  it("fills the rows written before the trigger, all batches of them, touches no filled row, and rewrites nothing", async () => {
    await t.pool.query(CLEAN);
    // 5 001 rows written with the trigger off, as before the file: one more than a batch
    await t.pool.query("alter table public.lorry_sevas disable trigger lorry_sevas_geom_utm");
    await t.pool.query(
      `insert into public.lorry_sevas (source_feed, feature_key, layer, geom, first_seen_at, source_publisher)
       select 'lorry_sevas_nrw', 'vf0415-f' || g, 'restriction', ST_SetSRID(ST_MakePoint(6 + g * 1e-4, 51), 4326)::geography, now(), 'test' from generate_series(1, 5001) g`,
    );
    await t.pool.query("alter table public.lorry_sevas enable trigger lorry_sevas_geom_utm");
    const missing = async (): Promise<unknown> => (await q("select count(*) filter (where geom_utm is null)::int n, count(*) filter (where not ST_Equals(geom_utm, ST_Transform(geom::geometry, 25832)))::int wrong from public.lorry_sevas"))[0];
    expect(await missing()).toEqual({ n: 5001, wrong: 0 });
    const state = async (): Promise<unknown> => (await q("select pg_relation_filenode('public.lorry_sevas') node, md5(string_agg(xmin::text, ',' order by id)) rows from public.lorry_sevas"))[0];
    const again = async (): Promise<void> => {
      await t.pool.query("delete from schema_migrations where version = 415");
      const run = await service().migrate("cli");
      expect(run.ok, run.lines.join("\n")).toBe(true);
      expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual([FILE]);
    };
    const { node } = (await state()) as { node: number };
    await again();
    expect(await missing()).toEqual({ n: 0, wrong: 0 });
    // over its own result it is a no-op: the same file on disk, and no row written
    const filled = await state();
    expect(filled).toMatchObject({ node });
    await again();
    expect(await state()).toEqual(filled);
    // a fill that stopped halfway: the run after it writes the rows without a value and no other
    const half = "(substr(feature_key, 9)::int % 2 = 0)";
    await t.pool.query("alter table public.lorry_sevas disable trigger lorry_sevas_geom_utm");
    await t.pool.query(`update public.lorry_sevas set geom_utm = null where ${half}`);
    await t.pool.query("alter table public.lorry_sevas enable trigger lorry_sevas_geom_utm");
    expect(await missing()).toEqual({ n: 2500, wrong: 0 });
    const kept = async (): Promise<unknown> => q(`select md5(string_agg(xmin::text, ',' order by id)) rows from public.lorry_sevas where not ${half}`);
    const before = await kept();
    await again();
    expect(await missing()).toEqual({ n: 0, wrong: 0 });
    expect(await kept()).toEqual(before);
    await t.pool.query(CLEAN);
  }, 300_000);
});
