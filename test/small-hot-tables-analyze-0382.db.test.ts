/**
 * 0382: seven more small tables every tick rewrites (source_hosts, autobahn_roads, autobahn_sweeps,
 * feed_versions, feed_run_extents, db_station_boards, motorway_summary) are analysed after 20 000 changed rows
 * and vacuumed at their own size, not at the default 50 rows + 10/20 % that rebuilt every connection's cached
 * plan over them every few minutes (viafrei-api #338).
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0382 small hot tables analyse", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0382 test did not run");
    });
  });
}

const IN_PLACE = [
  "autovacuum_analyze_scale_factor=0",
  "autovacuum_analyze_threshold=20000",
  "autovacuum_vacuum_scale_factor=0",
  "autovacuum_vacuum_threshold=5000",
];

describe.skipIf(url === undefined)("0382 small hot tables analyse", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "hot0382");
  const options = async (table: string): Promise<string[]> => {
    const r = await t.pool.query<{ o: string[] | null }>("select reloptions as o from pg_class where oid = $1::regclass", [table]);
    return [...(r.rows[0]?.o ?? [])].sort();
  };

  for (const table of ["public.source_hosts", "public.autobahn_roads", "public.autobahn_sweeps", "public.feed_versions", "public.feed_run_extents", "public.db_station_boards"]) {
    it(`${table}, updated in place, is analysed after 20 000 changed rows and vacuumed after 5 000, whatever its size`, async () => {
      expect(await options(table)).toEqual(IN_PLACE);
    });
  }

  it("public.motorway_summary, deleted and inserted again, is vacuumed after 2 000 dead or inserted rows and analysed after 20 000", async () => {
    expect(await options("public.motorway_summary")).toEqual([
      "autovacuum_analyze_scale_factor=0",
      "autovacuum_analyze_threshold=20000",
      "autovacuum_vacuum_insert_scale_factor=0",
      "autovacuum_vacuum_insert_threshold=2000",
      "autovacuum_vacuum_scale_factor=0",
      "autovacuum_vacuum_threshold=2000",
    ]);
  });
});
