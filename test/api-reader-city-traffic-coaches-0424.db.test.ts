/**
 * 0424: api_reader reads city traffic, the traffic counts and the coach timetable.
 *
 *  - it reads the rows of each table as itself, those of every source where the table is row-level secured;
 *  - a day of traffic_count_ticks made after the grant is read through the parent, and not by its own name;
 *  - it writes none of them, and no other reader role gains one;
 *  - the file applied again, its ledger row deleted, is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { API_READER_0424 } from "./api-reader-base.js";
import { READERS, refusal, rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0424 api_reader city traffic and coaches", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0424 test did not run");
    });
  });
}

const FILE = "0424_api_reader_city_traffic_coaches.sql";
const COACH = API_READER_0424.filter((r) => r.startsWith("domains."));
/** What each coach table requires beside its source and key (0302). */
const COACH_ROW: Readonly<Record<string, readonly [columns: string, values: string]>> = {
  agencies: ["agency_name, agency_timezone, feed_version", "'A', 'Europe/Berlin', 'v1'"],
  routes: ["route_type, feed_version", "3, 'v1'"],
  service_dates: ["service_id, service_date, feed_version", "'s', '2026-12-23', 'v1'"],
  stop_times: ["trip_id, stop_sequence, stop_id, feed_version", "'t', 1, 'h', 'v1'"],
  stops: ["stop_name, feed_version", "'H', 'v1'"],
  trip_updates: ["entity_id", "'e'"],
  trips: ["route_id, service_id, feed_version", "'r', 's', 'v1'"],
};
const CITY = `
  insert into public.city_traffic_segments (id, segment_key, geom, first_seen_at, last_seen_at, source_feed, source_publisher)
    overriding system value values (424, 's424', 'SRID=4326;LINESTRING(9 50, 9 51)'::geography, now(), now(), 'hh_verkehrslage', 'test');
  insert into public.city_traffic_state (segment_id, status, level, status_since, last_seen_at, source_feed, source_publisher)
    values (424, 'dicht', 'heavy', now(), now(), 'hh_verkehrslage', 'test');
  insert into public.city_traffic_pulls (feed_key, observed_at, measured_at, segments, listing) values ('hh_verkehrslage', now(), now(), 1, 'all')`;

describe.skipIf(url === undefined)("0424 api_reader city traffic and coaches", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "city0424");

  it("api_reader reads the rows of each city traffic and coach table, as itself, whatever their source", async () => {
    expect(COACH).toHaveLength(7);
    const read = await t.planted(async (c) => {
      await c.query(CITY);
      for (const [rel, [columns, values]] of Object.entries(COACH_ROW)) {
        await c.query(`insert into domains.transit_${rel}_odbl (source_id, external_id, ${columns}) values ('coach-one', 'a', ${values}), ('coach-two', 'b', ${values})`);
      }
      await c.query("set local role api_reader");
      const rows: Record<string, unknown> = {};
      for (const rel of COACH) rows[rel] = (await c.query<{ s: string }>(`select source_id s from ${rel} order by 1`)).rows.map((x) => x.s);
      const city = await c.query(
        `select s.segment_key, n.level, p.listing from public.city_traffic_segments s
           join public.city_traffic_state n on n.segment_id = s.id join public.city_traffic_pulls p on p.feed_key = s.source_feed`,
      );
      return { rows, city: city.rows as unknown[] };
    });
    expect(read).toEqual({
      rows: Object.fromEntries(COACH.map((rel) => [rel, ["coach-one", "coach-two"]])),
      city: [{ segment_key: "s424", level: "heavy", listing: "all" }],
    });
  });

  it("a day of traffic_count_ticks made after the grant is read through the parent, and not by its own name", async () => {
    await t.planted(async (c) => {
      await c.query("create table public.traffic_count_ticks_20990101 partition of public.traffic_count_ticks for values from ('2099-01-01 00:00+00') to ('2099-01-02 00:00+00')");
      await c.query(`insert into public.traffic_count_sites (id, site_key, location_key, section_key, scope, name, geom, vehicles_stream, first_seen_at, last_seen_at, source_feed, source_publisher)
        overriding system value values (424, 's424', 'l1', 'c1', 'both', 'S', 'SRID=4326;POINT(9 50)', 'v1', now(), now(), 'hh_verkehrszaehlstellen', 'test')`);
      await c.query(`insert into public.traffic_count_ticks (observed_at, site_id, measure, interval_start, interval_end, vehicles, result_time, source_feed)
        values ('2099-01-01 08:00+00', 424, 'vehicles', '2099-01-01 07:45+00', '2099-01-01 08:00+00', 7, '2099-01-01 08:00+00', 'hh_verkehrszaehlstellen')`);
      await c.query("set local role api_reader");
      expect((await c.query("select vehicles from public.traffic_count_ticks where observed_at >= '2099-01-01'")).rows).toEqual([{ vehicles: 7 }]);
      expect((await refusal(c.query("select 1 from public.traffic_count_ticks_20990101")))?.code).toBe("42501");
    });
  });

  it("api_reader selects and does nothing else to them; no other reader gains one", async () => {
    const held = await t.pool.query<{ g: string }>(
      `select r || ' ' || rel || ' ' || p as g from unnest($1::text[]) r cross join unnest($2::text[]) rel
        cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p where has_table_privilege(r, rel, p)`,
      [["api_reader", ...READERS], API_READER_0424],
    );
    expect(held.rows.map((x) => x.g).sort()).toEqual(API_READER_0424.map((rel) => `api_reader ${rel} SELECT`).sort());
  });

  it("applied again, changes nothing", async () => {
    await rerunIsNoop(t, FILE, `select c.oid::regclass::text r, c.relacl::text from pg_class c where c.oid in (${API_READER_0424.map((r) => `'${r}'::regclass`).join(", ")}) order by 1`);
  });
});
