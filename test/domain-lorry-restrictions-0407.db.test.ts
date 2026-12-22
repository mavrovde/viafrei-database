/**
 * 0407 (viafrei-database#23): domains.lorry_restrictions and its ODbL twin
 * against the domain battery (test/domain-suite.ts), the licence pair kept
 * apart, and the radius read on the open features.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { expect, it } from "vitest";
import { ARRAY_DEFAULT, domainSuite, type RefusalCase, type Row, type SuiteTable, TZ } from "./domain-suite.js";

const COLS = {
  layer: "text",
  publisher_id: "text",
  group_id: "text",
  road: "text",
  road_raw: "text",
  land: "text",
  street: "text",
  municipality: "text",
  district: "text",
  kind: "text",
  sign: "text",
  value: "numeric",
  unit: "text",
  published_text: "text",
  exceptions: "jsonb",
  times: "text",
  days: "text",
  one_way: "boolean",
  category: "text",
  direction: "text",
  length_m: "numeric",
  network_state: "text",
  ordinance: "text",
  version_date: "date",
  source_publisher: "text",
  provider_updated_at: TZ,
} as const;
const FEATURE: Row = {
  external_id: "F-1",
  geom_wkt: "LINESTRING(7.4653 51.5136, 7.4700 51.5150)",
  layer: "restriction",
  publisher_id: "p-1",
  group_id: "g-1",
  road: "B1",
  road_raw: "B 1",
  land: "NW",
  street: "Musterstraße",
  municipality: "Dortmund",
  district: "Dortmund",
  kind: "weight",
  sign: "262",
  value: 7.5,
  unit: "t",
  published_text: "Verbot für Fahrzeuge über 7,5 t",
  exceptions: ["Anlieger frei"],
  times: "22-6",
  days: "Mo-Fr",
  one_way: false,
  category: "ban",
  direction: "both",
  length_m: 1234.5,
  network_state: null,
  ordinance: "VO 1/2026",
  version_date: "2026-11-01",
  source_publisher: "Eine Behörde",
  provider_updated_at: "2026-12-20T04:00:00Z",
};
const own = ["c:geom_present", "c:layer", "c:exceptions_array", "i:geography_open"];
const TABLES: readonly SuiteTable[] = ["lorry_restrictions", "lorry_restrictions_odbl"].map((name) => ({
  name,
  kind: "state" as const,
  cols: COLS,
  required: ["layer", "exceptions"],
  defaults: { exceptions: ARRAY_DEFAULT },
  own,
  sample: FEATURE,
}));

const REFUSALS: readonly RefusalCase[] = ["lorry_restrictions", "lorry_restrictions_odbl"].flatMap((n): RefusalCase[] => [
  [n, { ...FEATURE, layer: "advisory" }, "23514", `${n}_layer`],
  [n, { ...FEATURE, layer: null }, "23502", "layer"],
  [n, { ...FEATURE, exceptions: "Anlieger frei" }, "23514", `${n}_exceptions_array`],
  [n, { ...FEATURE, geom_wkt: null }, "23514", `${n}_geom_present`],
  [n, { ...FEATURE, external_id: "" }, "23514", `${n}_external_id_check`],
]);

domainSuite({
  title: "0407 lorry restrictions",
  version: 407,
  file: "0407_domain_lorry_restrictions.sql",
  suffix: "lorry",
  tables: TABLES,
  refusals: REFUSALS,
  old: ["lorry_sevas", "lorry_ivm"],
  oldAdded: { lorry_sevas: ["geom_utm"] },
  extra: (t, h, catalogue) => {
    it("has the system columns of speed_cameras, then the domain columns, each in a type a writer declares", catalogue.columns);
    it("has the constraints and indexes of the convention, and each table its own", catalogue.shape);
    it("enables and forces row-level security; the state tables have the policies of speed_cameras, the ticks no update policy", catalogue.policies);
    it("has no merged view; grants the ingestor what speed_cameras grants on a state table, select and insert on a tick table, and no reader anything", catalogue.grants);
    it("partitions each tick table by day with no default partition and gives it its retention row; no state table is partitioned", catalogue.partitions);

    it("takes a priority-route line and a sign point in either table", async () => {
      for (const name of ["lorry_restrictions", "lorry_restrictions_odbl"]) {
        await t.asSource(h.src(name), async (c) => {
          const r = await h.write(c, h.byName(name), h.src(name), [
            { ...FEATURE, external_id: "F-2", layer: "priority_route" },
            { ...FEATURE, external_id: "F-3", geom_wkt: "POINT(7.4653 51.5136)" },
          ]);
          expect(r.rows, name).toEqual([{ inserted: true }, { inserted: true }]);
        });
      }
    });

    it("finds the open features within a radius through the geography index", async () => {
      await t.planted(async (c) => {
        await c.query(
          `insert into domains.lorry_restrictions_odbl (source_id, external_id, layer, geom, closed_at)
           select 'lorry-restrictions-odbl-a', 'F' || g, 'restriction', ST_SetSRID(ST_MakePoint(6 + (g % 300) * 0.01, 50 + (g / 300) * 0.01), 4326), case when g % 5 = 0 then now() end
             from generate_series(1, 9000) g`,
        );
        await c.query("analyze domains.lorry_restrictions_odbl");
        await c.query("set local enable_seqscan = off");
        const plan = (await c.query<{ "QUERY PLAN": string }>(
          "explain select external_id from domains.lorry_restrictions_odbl where closed_at is null and ST_DWithin(geom::geography, ST_SetSRID(ST_MakePoint(7.0, 50.1), 4326)::geography, 500)",
        )).rows.map((x) => x["QUERY PLAN"]).join("\n");
        expect(plan).toContain("lorry_restrictions_odbl_geography_open");
      });
    });
  },
});
