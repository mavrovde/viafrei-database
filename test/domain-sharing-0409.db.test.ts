/**
 * 0409 (viafrei-database#25): domains.sharing_systems, sharing_stations and
 * sharing_vehicles (GBFS) against the domain battery (test/domain-suite.ts):
 * the licence checks of the systems, and vehicle slots that keep no history.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { expect, it } from "vitest";
import { domainSuite, type RefusalCase, type Row, type SuiteTable, TZ } from "./domain-suite.js";

const TAIL_ROW = { source_publisher: "Ein Anbieter", provider_updated_at: "2026-12-20T04:00:00Z" };
const SYSTEM: Row = {
  external_id: "nextbike_de",
  name: "Ein Radverleih",
  operator: "Ein Betreiber",
  gbfs_version: "2.3",
  license_id: "CC0-1.0",
  admitted: true,
  refused_reason: null,
  licence_basis: "stated",
  licence_read_at: "2026-12-21T06:00:00Z",
  ttl_s: 60,
  status_seen_at: "2026-12-21T07:59:00Z",
  vehicles_seen_at: "2026-12-21T07:59:30Z",
  ...TAIL_ROW,
  last_seen_at: "2026-12-21T08:00:00Z",
};
const STATION: Row = { external_id: "nextbike_de:123", geom_wkt: "POINT(11.5755 48.1374)", system_id: "nextbike_de", station_id: "123", name: "Marienplatz", capacity: 10, is_virtual: false, ...TAIL_ROW, last_seen_at: "2026-12-21T08:00:00Z" };
const VEHICLE: Row = { external_id: "donkey_x:5", geom_wkt: "POINT(11.5800 48.1400)", system_id: "donkey_x", seq: 5, form_factor: "bicycle", propulsion: "human", range_m: null, ...TAIL_ROW };

const TABLES: readonly SuiteTable[] = [
  {
    name: "sharing_systems",
    kind: "state",
    cols: {
      name: "text",
      operator: "text",
      gbfs_version: "text",
      license_id: "text",
      admitted: "boolean",
      refused_reason: "text",
      licence_basis: "text",
      licence_read_at: TZ,
      ttl_s: "integer",
      status_seen_at: TZ,
      vehicles_seen_at: TZ,
      source_publisher: "text",
      provider_updated_at: TZ,
      last_seen_at: TZ,
    },
    required: ["admitted", "licence_read_at"],
    own: ["c:geom_point", "c:admitted_licence", "c:basis_iff_admitted", "c:licence_basis_known", "c:refusal_reasoned", "c:ttl"],
    sample: SYSTEM,
  },
  {
    name: "sharing_stations",
    kind: "state",
    cols: { system_id: "text", station_id: "text", name: "text", capacity: "integer", is_virtual: "boolean", source_publisher: "text", provider_updated_at: TZ, last_seen_at: TZ },
    required: ["system_id", "station_id"],
    own: ["c:geom_point", "c:capacity", "c:external_id", "i:system_open"],
    sample: STATION,
  },
  {
    name: "sharing_vehicles",
    kind: "state",
    cols: { system_id: "text", seq: "integer", form_factor: "text", propulsion: "text", range_m: "integer", source_publisher: "text", provider_updated_at: TZ },
    required: ["system_id", "seq"],
    own: ["c:geom_point", "c:range", "c:seq", "c:external_id", "i:system_open"],
    sample: VEHICLE,
  },
];

const REFUSED: Row = { ...SYSTEM, admitted: false, licence_basis: null, refused_reason: "no open licence" };
const REFUSALS: readonly RefusalCase[] = [
  ["sharing_systems", { ...SYSTEM, license_id: "CC-BY-4.0" }, "23514", "sharing_systems_admitted_licence"],
  ["sharing_systems", { ...SYSTEM, license_id: null, licence_basis: "gbfs_3_default", gbfs_version: "2.3" }, "23514", "sharing_systems_admitted_licence"],
  ["sharing_systems", { ...REFUSED, licence_basis: "stated" }, "23514", "sharing_systems_basis_iff_admitted"],
  ["sharing_systems", { ...SYSTEM, licence_basis: null }, "23514", "sharing_systems_basis_iff_admitted"],
  ["sharing_systems", { ...SYSTEM, licence_basis: "assumed" }, "23514", "sharing_systems_licence_basis_known"],
  ["sharing_systems", { ...REFUSED, refused_reason: null }, "23514", "sharing_systems_refusal_reasoned"],
  ["sharing_systems", { ...SYSTEM, ttl_s: -1 }, "23514", "sharing_systems_ttl"],
  ["sharing_systems", { ...SYSTEM, admitted: null }, "23502", "admitted"],
  ["sharing_stations", { ...STATION, geom_wkt: null }, "23514", "sharing_stations_geom_point"],
  ["sharing_stations", { ...STATION, geom_wkt: "LINESTRING(11 48, 11.1 48.1)" }, "23514", "sharing_stations_geom_point"],
  ["sharing_stations", { ...STATION, capacity: -1 }, "23514", "sharing_stations_capacity"],
  ["sharing_stations", { ...STATION, station_id: "124" }, "23514", "sharing_stations_external_id"],
  ["sharing_vehicles", { ...VEHICLE, geom_wkt: null }, "23514", "sharing_vehicles_geom_point"],
  ["sharing_vehicles", { ...VEHICLE, range_m: -1 }, "23514", "sharing_vehicles_range"],
  ["sharing_vehicles", { ...VEHICLE, external_id: "donkey_x:-1", seq: -1 }, "23514", "sharing_vehicles_seq"],
  ["sharing_vehicles", { ...VEHICLE, seq: 6 }, "23514", "sharing_vehicles_external_id"],
];

domainSuite({
  title: "0409 sharing systems, stations and vehicles",
  version: 409,
  file: "0409_domain_sharing.sql",
  suffix: "sharing",
  tables: TABLES,
  refusals: REFUSALS,
  old: ["gbfs_systems", "gbfs_stations", "gbfs_vehicles"],
  oldAdded: { gbfs_systems: ["closed_at"] },
  extra: (t, h, catalogue) => {
    it("has the system columns of speed_cameras, then the domain columns, each in a type a writer declares", catalogue.columns);
    it("has the constraints and indexes of the convention, and each table its own", catalogue.shape);
    it("enables and forces row-level security; the state tables have the policies of speed_cameras, the ticks no update policy", catalogue.policies);
    it("has no merged view; grants the ingestor what speed_cameras grants on a state table, select and insert on a tick table, and no reader anything", catalogue.grants);
    it("partitions each tick table by day with no default partition and gives it its retention row; no state table is partitioned", catalogue.partitions);

    it("admits a GBFS 3 system on the default licence, and keeps a refused one with its reason", async () => {
      await t.asSource(h.src("sharing_systems"), async (c) => {
        const r = await h.write(c, h.byName("sharing_systems"), h.src("sharing_systems"), [
          { ...SYSTEM, external_id: "gbfs3", license_id: null, licence_basis: "gbfs_3_default", gbfs_version: "3.0" },
          { ...REFUSED, external_id: "closed" },
        ]);
        expect(r.rows).toEqual([{ inserted: true }, { inserted: true }]);
      });
    });

    it("keeps no vehicle history: a slot (a feed position, not a vehicle) whose vehicle changes updates its one row, and a slot the feed no longer fills is closed, not deleted", async () => {
      const table = h.byName("sharing_vehicles");
      await t.asSource(h.src("sharing_vehicles"), async (c) => {
        await h.write(c, table, h.src("sharing_vehicles"), [VEHICLE]);
        expect((await h.write(c, table, h.src("sharing_vehicles"), [{ ...VEHICLE, geom_wkt: "POINT(11.5900 48.1500)" }])).rows).toEqual([{ inserted: false }]);
        const r = await c.query<{ n: string; x: number }>("select count(*) as n, max(ST_X(geom)) as x from domains.sharing_vehicles");
        expect(r.rows).toEqual([{ n: "1", x: 11.59 }]);
        await c.query("update domains.sharing_vehicles set closed_at = clock_timestamp() where external_id = 'donkey_x:5'");
        await c.query("savepoint s");
        expect((await c.query("delete from domains.sharing_vehicles").catch((e: unknown) => e as { code?: string })) as { code?: string }).toMatchObject({ code: "42501" });
        await c.query("rollback to savepoint s");
      });
    });

    it("finds the open stations and vehicles of a system through their indexes", async () => {
      await t.planted(async (c) => {
        await c.query(
          `insert into domains.sharing_vehicles (source_id, external_id, geom, system_id, seq)
           select 'sharing-vehicles-a', 's' || (g % 40) || ':' || g, ST_SetSRID(ST_MakePoint(11, 48), 4326), 's' || (g % 40), g from generate_series(1, 8000) g`,
        );
        await c.query("analyze domains.sharing_vehicles");
        await c.query("set local enable_seqscan = off");
        const plan = (await c.query<{ "QUERY PLAN": string }>("explain select external_id from domains.sharing_vehicles where system_id = 's7' and closed_at is null")).rows
          .map((x) => x["QUERY PLAN"])
          .join("\n");
        expect(plan).toContain("sharing_vehicles_system_open");
      });
    });
  },
});
