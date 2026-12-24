/**
 * 0403, 0446 and 0447: viafrei-ingestor writes the OpenStreetMap geocoding tables (viafrei-ingestor #120) and the streets
 * (#246).
 *
 *  - as viafrei_ingestor: insert, update and select a row of osm_addresses, osm_pois and osm_replication_state, the
 *    identity numbering the row with no sequence grant; delete is refused on those three;
 *  - as viafrei_ingestor: insert, update and select a row of osm_speed_cameras, delete refused (the reload closes);
 *  - as viafrei_ingestor (0446): insert, update and select a row of osm_streets, delete refused; and it redraws the
 *    street drawing, which it may not read;
 *  - 0447: each of the five tables is described in ingestor.target_tables by its Land and its key, and the file applied again
 *    changes nothing;
 *  - what neither migration names (osm_street_tiles, the drawing) stays closed to the ingestor.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0403 osm ingestor writes", "0403");

const PT = "'SRID=4326;POINT(7.1 50.7)'::geography";
const INSERTS: Readonly<Record<string, string>> = {
  "public.osm_addresses": `insert into public.osm_addresses (osm_type, osm_id, street, house_number, postcode, street_norm, house_number_norm, geom, extract_date, land)
    values ('node', 9000000001, 'Teststraße', '1', '53111', 'teststrasse', '1', ${PT}, '2026-10-27', 'nordrhein-westfalen') returning id`,
  "public.osm_pois": `insert into public.osm_pois (osm_type, osm_id, name, name_norm, category, category_value, geom, extract_date, land)
    values ('node', 9000000002, 'Test', 'test', 'amenity', 'cafe', ${PT}, '2026-10-27', 'nordrhein-westfalen') returning id`,
  "public.osm_speed_cameras": `insert into public.osm_speed_cameras (osm_id, geom, extract_date, last_seen_at, land)
    values (9000000003, ${PT}, '2026-10-27', now(), 'nordrhein-westfalen') returning id`,
  "public.osm_streets": `insert into public.osm_streets (osm_id, cls, geom, extract_date, last_seen_at, land)
    values (9000000004, 6, 'SRID=25832;LINESTRING(366000 5620000,366100 5620000)'::geometry, '2026-10-27', now(), 'nordrhein-westfalen') returning id`,
};
const UPDATES: Readonly<Record<string, string>> = {
  "public.osm_addresses": "update public.osm_addresses set closed_at = now() where osm_id = 9000000001",
  "public.osm_pois": "update public.osm_pois set closed_at = now() where osm_id = 9000000002",
  "public.osm_speed_cameras": "update public.osm_speed_cameras set closed_at = now() where osm_id = 9000000003",
  "public.osm_streets": "update public.osm_streets set closed_at = now() where osm_id = 9000000004",
  "public.osm_replication_state": "update public.osm_replication_state set sequence = 4945, source = 'diff' where land = 'test-land'",
};

type Q = (sql: string) => Promise<{ rowCount: number | null; rows: unknown[] }>;

describe.skipIf(url === undefined)("0403 osm ingestor writes", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "osm0403");

  /** Runs `body` as viafrei_ingestor in a transaction that is always rolled back. */
  const asIngestor = async <T,>(body: (q: Q) => Promise<T>): Promise<T> => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role viafrei_ingestor");
      return await body((sql) => c.query(sql));
    } finally {
      await c.query("rollback");
      c.release();
    }
  };
  /** "allowed", or the SQLSTATE that refused the statement as viafrei_ingestor. */
  const asIngestorCode = async (sql: string): Promise<unknown> =>
    asIngestor(async (q) => q(sql)).then(
      () => "allowed",
      (e: unknown) => (e as { code?: string }).code,
    );

  it("0403: the ingestor inserts, updates and reads osm_addresses, osm_pois and osm_replication_state, and deletes none of them", async () => {
    for (const table of ["public.osm_addresses", "public.osm_pois"]) {
      await asIngestor(async (q) => {
        expect((await q(INSERTS[table]!)).rows, table).toHaveLength(1);
        expect((await q(UPDATES[table]!)).rowCount, table).toBe(1);
        expect((await q(`select osm_id from ${table} where closed_at is not null`)).rows, table).toHaveLength(1);
      });
      expect(await asIngestorCode(`delete from ${table}`), table).toBe("42501");
    }
    await asIngestor(async (q) => {
      await q(
        "insert into public.osm_replication_state (land, sequence, sequence_timestamp, source, extract_date) values ('test-land', 4944, '2026-10-27T20:21:00Z', 'baseline', '2026-10-27')",
      );
      expect((await q(UPDATES["public.osm_replication_state"]!)).rowCount).toBe(1);
      expect((await q("select sequence::text as sequence from public.osm_replication_state where land = 'test-land'")).rows).toEqual([{ sequence: "4945" }]);
    });
    expect(await asIngestorCode("delete from public.osm_replication_state")).toBe("42501");
  });

  it("0403: the ingestor inserts, updates and reads osm_speed_cameras, and deletes none", async () => {
    await asIngestor(async (q) => {
      expect((await q(INSERTS["public.osm_speed_cameras"]!)).rows).toHaveLength(1);
      expect((await q(UPDATES["public.osm_speed_cameras"]!)).rowCount).toBe(1);
      expect((await q("select osm_id from public.osm_speed_cameras where closed_at is not null")).rows).toHaveLength(1);
    });
    expect(await asIngestorCode("delete from public.osm_speed_cameras")).toBe("42501");
  });

  it("0446: the ingestor inserts, updates and reads osm_streets, redraws the street drawing, and deletes none", async () => {
    await asIngestor(async (q) => {
      expect((await q(INSERTS["public.osm_streets"]!)).rows).toHaveLength(1);
      await q("select public.osm_street_tiles_refresh('osm_street_tiles')");
      expect((await q(UPDATES["public.osm_streets"]!)).rowCount).toBe(1);
      expect((await q("select osm_id from public.osm_streets where closed_at is not null")).rows).toHaveLength(1);
    });
    expect(await asIngestorCode("delete from public.osm_streets")).toBe("42501");
  });

  it("0447: the five tables are described: owned by the Land, keyed by the object, the position written with them", async () => {
    const rows = async (): Promise<Record<string, unknown>[]> =>
      (
        await t.pool.query<Record<string, unknown>>(
          "select table_name t, written_with w, owner_column o, key_columns::text k, unique_columns::text u, reader_columns::text r, not_mapped::text n, licence_id l from ingestor.target_tables where table_name ~ '^public\\.osm_' order by 1",
        )
      ).rows;
    const object = { w: null, o: "land", k: "{osm_type,osm_id}", u: "{osm_type,osm_id}", r: "{}", n: "{source_id}" };
    const before = await rows();
    expect(before).toEqual([
      { ...object, t: "public.osm_addresses", l: "osm" },
      { ...object, t: "public.osm_pois", l: "osm" },
      { t: "public.osm_replication_state", w: "public.osm_addresses", o: "land", k: "{land}", u: "{land}", r: "{}", n: "{}", l: null },
      { ...object, t: "public.osm_speed_cameras", l: "osm_speed_cameras" },
      { ...object, t: "public.osm_streets", l: "osm_streets" },
    ]);
    // the licence each row names is the one its table's constant names, and stands in the register
    for (const x of before.filter((y) => y["l"] !== null)) {
      const d = await t.pool.query<{ d: string }>("select column_default d from information_schema.columns where table_schema || '.' || table_name = $1 and column_name = 'source_id'", [x["t"]]);
      expect(d.rows[0]?.d, String(x["t"])).toBe(`'${String(x["l"])}'::text`);
      expect((await t.pool.query("select 1 from public.source_register where source_id = $1", [x["l"]])).rowCount).toBe(1);
    }
    await t.pool.query(readFileSync(join(REPO, "db", "migrations", "0447_osm_ingestor_target_tables.sql"), "utf8"));
    expect(await rows()).toEqual(before);
  });

  it("a relation neither migration names stays closed to the ingestor", async () => {
    expect(await asIngestorCode("select 1 from public.osm_street_tiles limit 1")).toBe("42501");
  });
});
