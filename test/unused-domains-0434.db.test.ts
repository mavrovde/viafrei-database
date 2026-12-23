/**
 * 0434: eight tables of schema domains nothing used are gone.
 *
 *  - none of them is left, and the ones a config still names are;
 *  - an empty table is dropped, a table with a row stops the file, and without any the file changes nothing.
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
requireDatabase(url, "0434 unused domains", "0434");
const FILE = readFileSync(join(REPO, "db", "migrations", "0434_drop_unused_domains.sql"), "utf8");
const GONE = ["lorry_restrictions", "lorry_restrictions_odbl", "road_weather_stations", "station_equipment", "stop_accessibility", "street_bays", "traffic_sites", "webcams"];
const KEPT = ["hydrogen_stations", "road_context_feature_versions", "road_context_features", "station_equipment_state", "stop_accessibility_odbl", "street_bay_state", "traffic_state"];

describe.skipIf(url === undefined)("0434 unused domains", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "unused0434");

  it("the eight tables are gone, their neighbours are not", async () => {
    const r = await t.pool.query<{ n: string }>("select n from unnest($1::text[]) n where to_regclass('domains.' || n) is not null order by 1", [[...GONE, ...KEPT]]);
    expect(r.rows.map((x) => x.n).sort()).toEqual([...KEPT].sort());
  });

  it("drops an empty table, stops on one with a row and drops nothing then, and changes nothing without any", async () => {
    await t.planted(async (c) => {
      const left = async (): Promise<string[]> => (await c.query<{ n: string }>("select n from unnest($1::text[]) n where to_regclass('domains.' || n) is not null order by 1", [GONE])).rows.map((x) => x.n);
      await c.query(FILE);
      expect(await left()).toEqual([]);
      for (const n of GONE) await c.query(`create table domains.${n} (id int)`);
      for (const n of GONE) {
        await c.query("savepoint s");
        await c.query(`insert into domains.${n} values (1)`);
        await expect(c.query(FILE), n).rejects.toMatchObject({ code: "P0001", message: expect.stringContaining(`domains.${n} holds rows`) as string });
        await c.query("rollback to savepoint s");
        expect(await left()).toEqual(GONE);
      }
      await c.query(FILE);
      expect(await left()).toEqual([]);
    });
  });
});
