/**
 * 0383: eight more tables the workers rewrite all day (delfi_siri_et_calls_latest, gbfs_vehicles, db_facilities,
 * station_equipment_state, los_state, parking_facilities, gbfs_stations, street_bay_state) are analysed and
 * vacuumed at thresholds set from their measured change rates, not at the defaults (or calls_latest's 2 %) that
 * rebuilt every connection's cached plan over them every few minutes (viafrei-api #338).
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0383 hot tables analysed by rate", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0383 test did not run");
    });
  });
}

const inPlace = (vacuum: number, analyze: number): string[] => [
  "autovacuum_analyze_scale_factor=0",
  `autovacuum_analyze_threshold=${String(analyze)}`,
  "autovacuum_vacuum_scale_factor=0",
  `autovacuum_vacuum_threshold=${String(vacuum)}`,
];

describe.skipIf(url === undefined)("0383 hot tables analysed by rate", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "hot0383");
  const options = async (table: string): Promise<string[]> => {
    const r = await t.pool.query<{ o: string[] | null }>("select reloptions as o from pg_class where oid = $1::regclass", [table]);
    return [...(r.rows[0]?.o ?? [])].sort();
  };

  it("public.delfi_siri_et_calls_latest is analysed after 2 000 000 changes and vacuumed after 1 000 000 dead rows, its fillfactor 50 kept", async () => {
    expect(await options("public.delfi_siri_et_calls_latest")).toEqual([...inPlace(1000000, 2000000), "fillfactor=50"].sort());
  });

  it("public.gbfs_vehicles, every row deleted and inserted again, is vacuumed after 50 000 dead or inserted rows and analysed after 2 000 000", async () => {
    expect(await options("public.gbfs_vehicles")).toEqual([
      "autovacuum_analyze_scale_factor=0",
      "autovacuum_analyze_threshold=2000000",
      "autovacuum_vacuum_insert_scale_factor=0",
      "autovacuum_vacuum_insert_threshold=50000",
      "autovacuum_vacuum_scale_factor=0",
      "autovacuum_vacuum_threshold=50000",
    ]);
  });

  it("public.db_facilities, updated in place several times a second, is analysed after 200 000 changes and vacuumed after 20 000 dead rows", async () => {
    expect(await options("public.db_facilities")).toEqual(inPlace(20000, 200000));
  });

  // 0393 analyses station_equipment_state as often as it is vacuumed: its reltuples drifted to four times its rows
  it("public.station_equipment_state is vacuumed after 20 000 dead rows and, since 0393, analysed after 20 000 changes", async () => {
    expect(await options("public.station_equipment_state")).toEqual(inPlace(20000, 20000));
  });

  for (const table of ["public.los_state", "public.parking_facilities", "public.gbfs_stations", "public.street_bay_state"]) {
    it(`${table}, updated in place more slowly, takes 0333's 20 000 changes and 5 000 dead rows`, async () => {
      expect(await options(table)).toEqual(inPlace(5000, 20000));
    });
  }

  it("leaves the platform's other parking and bay tables (domains.*) at the defaults", async () => {
    expect(await options("domains.parking_facilities")).toEqual([]);
    expect(await options("domains.street_bay_state")).toEqual([]);
  });
});
