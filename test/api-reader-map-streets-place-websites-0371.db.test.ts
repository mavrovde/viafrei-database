/**
 * 0371: api_reader reads the map streets and the towns' websites.
 *
 *  - api_reader reads osm_streets, both street tile views and place_websites,
 *    as itself;
 *  - it may write none of them (no INSERT, UPDATE, DELETE or TRUNCATE, and an
 *    insert as itself is refused with 42501);
 *  - no other reader role gains a privilege on them: viafrei_digest keeps its
 *    own SELECT, the rest still hold none;
 *  - the file applied again, its ledger row deleted, is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { READERS, refusal, rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0371 api_reader map streets and place websites", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0371 test did not run");
    });
  });
}

const FILE = "0371_api_reader_map_streets_place_websites.sql";
const RELATIONS = ["public.osm_street_tiles", "public.osm_street_tiles_lo", "public.osm_streets", "public.place_websites"];

/** One street of class 3 (it lies in both drawings) and one town website, then both tile views refreshed. */
async function plant(c: pg.PoolClient): Promise<void> {
  await c.query(
    `insert into public.osm_streets (osm_id, cls, geom, geom_lo, extract_date, last_seen_at)
     values (371, 3, st_setsrid(st_makeline(st_point(500000, 5500000), st_point(500100, 5500000)), 25832),
                     st_setsrid(st_makeline(st_point(500000, 5500000), st_point(500100, 5500000)), 25832),
             date '2026-12-01', now())`,
  );
  await c.query(
    `insert into public.place_websites (ags, url, source_id, wikidata_id, retrieved_at, checked_at)
     values ('09162000', 'https://example.org/0371', 'wikidata', 'Q371', now(), now())`,
  );
  await c.query("refresh materialized view public.osm_street_tiles");
  await c.query("refresh materialized view public.osm_street_tiles_lo");
}

describe.skipIf(url === undefined)("0371 api_reader map streets and place websites", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "streets0371");

  /** Whether role holds privilege on rel. */
  const may = async (role: string, rel: string, privilege: string): Promise<boolean> =>
    (await t.pool.query<{ ok: boolean }>("select has_table_privilege($1, $2, $3) ok", [role, rel, privilege])).rows[0]?.ok ?? false;

  it("api_reader reads the streets, both tile drawings and the town websites, as itself", async () => {
    const r = await t.planted(async (c) => {
      await plant(c);
      await c.query("set local role api_reader");
      const one = async (sql: string): Promise<unknown[]> => (await c.query<Record<string, unknown>>(sql)).rows;
      return {
        streets: await one("select osm_id::int id, cls::int cls from public.osm_streets where osm_id = 371"),
        hi: await one("select cls::int cls, tx, ty, ways from public.osm_street_tiles"),
        lo: await one("select cls::int cls, tx, ty, ways from public.osm_street_tiles_lo"),
        websites: await one("select ags, url from public.place_websites where ags = '09162000'"),
      };
    });
    expect(r).toEqual({
      streets: [{ id: 371, cls: 3 }],
      hi: [{ cls: 3, tx: 500, ty: 5500, ways: 1 }],
      lo: [{ cls: 3, tx: 50, ty: 550, ways: 1 }],
      websites: [{ ags: "09162000", url: "https://example.org/0371" }],
    });
  });

  it("api_reader writes none of them", async () => {
    for (const rel of RELATIONS) {
      for (const privilege of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect(await may("api_reader", rel, privilege), `${rel} ${privilege}`).toBe(false);
    }
    const insert = await t.planted(async (c) => {
      await c.query("set local role api_reader");
      return refusal(c.query("insert into public.place_websites (ags, url, source_id, wikidata_id, retrieved_at, checked_at) values ('09162000', 'https://example.org/x', 'wikidata', 'Q1', now(), now())"));
    });
    expect(insert?.code).toBe("42501");
  });

  it("no other reader gains anything: viafrei_digest keeps its own read, the rest hold none", async () => {
    for (const rel of RELATIONS) {
      expect(await may("api_reader", rel, "SELECT"), rel).toBe(true);
      for (const role of READERS) expect(await may(role, rel, "SELECT"), `${role} ${rel}`).toBe(role === "viafrei_digest");
    }
  });

  it("applied again, its ledger row deleted, applies that file alone and changes nothing", async () => {
    const probe = `select c.relname, c.relacl::text from pg_class c
                    where c.oid in (${RELATIONS.map((r) => `'${r}'::regclass`).join(", ")}) order by 1`;
    await rerunIsNoop(t, FILE, probe);
  });
});
