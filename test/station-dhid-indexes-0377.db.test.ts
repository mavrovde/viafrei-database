/**
 * 0377: db_stations_dhid and station_equipment_dhid_open, B-trees on the DHID a stop reference names (the API's station
 * facilities read).
 *
 *  - both indexes exist, VALID, with their definitions;
 *  - the read's DHID lookups in their equality form (the ref's DHID = any of the station's DHIDs k) read db_stations
 *    and the open units of station_equipment through them, under the custom and the generic plan; with the indexes
 *    dropped the same text reads both tables by a sequential scan (the control that shows the test tells the two
 *    apart);
 *  - the equality form keeps exactly the rows today's text keeps (a like pre-filter, then the DHID compared inside a
 *    strpos guard), over refs with and without the dhid: prefix, with a quay suffix, with a longer DHID that contains
 *    one of k, with no DHID, and closed units;
 *  - an update of last_seen_at stays a heap-only update on both tables;
 *  - the file run again keeps both indexes and applies outside a transaction; an INVALID index of either name is
 *    built again.
 *
 * random_page_cost is production's (1.1); the migration's header holds the production measurement.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { migratedSuite, reapplyKeepsAndRebuildsInvalid } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0377 station dhid indexes", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0377 test did not run");
    });
  });
}

const FILE = "0377_station_dhid_indexes.sql";
const PATTERN = "^(?:dhid:)?([a-z]{2}:[0-9]{5}:[0-9]+)";
const STATIONS_DEF = `CREATE INDEX db_stations_dhid ON public.db_stations USING btree ("substring"(ifopt, '${PATTERN}'::text))`;
const EQUIPMENT_DEF = `CREATE INDEX station_equipment_dhid_open ON public.station_equipment USING btree ("substring"(stop_place_id, '${PATTERN}'::text)) WHERE (closed_at IS NULL)`;

/** The station's DHIDs as the read's k holds them: one row per DHID, from the array $1. */
const K = "k as (select distinct x.d from unnest($1::text[]) x(d))";

/** The read's DHID lookups in the equality form the indexes serve, as the API is to send them. */
const STATIONS_EQ = `with ${K} select d.station_no from db_stations d where substring(d.ifopt, '${PATTERN}') = any(array(select k.d from k))`;
const EQUIPMENT_EQ = `with ${K} select e.equipment_id from (select e.equipment_id from station_equipment e
  where e.closed_at is null and substring(e.stop_place_id, '${PATTERN}') = any(array(select k.d from k)) offset 0) e`;

/** Today's text of the same lookups (a like pre-filter, then the DHID inside a strpos guard), which no index serves. */
const among = (ref: string): string =>
  `${ref} like any(array(select '%' || k.d || '%' from k)) and exists (select 1 from k where substring(case when strpos(${ref}, k.d) > 0 then ${ref} end, '${PATTERN}') = k.d)`;
const STATIONS_TODAY = `with ${K} select d.station_no from db_stations d where ${among("d.ifopt")}`;
const EQUIPMENT_TODAY = `with ${K} select e.equipment_id from (select e.equipment_id from station_equipment e where e.closed_at is null and ${among("e.stop_place_id")} offset 0) e`;

/**
 * The station asked for: DHIDs de:05111:120 and de:05111:17. Among the refs planted, de:05111:1200 and de:05111:170
 * contain them without naming them.
 */
const KS = ["de:05111:120", "de:05111:17"];

/**
 * 9 000 register stations, one DHID each (ifopt the bare DHID, as the register writes it), ten without ifopt; 3 500
 * equipment units over about 1 300 DHIDs, each ref with the dhid: prefix or without it and with or without a quay
 * suffix, every seventh closed, a few without a stop place. Rows are about 1 KB wide, as on production.
 */
async function plant(c: pg.PoolClient): Promise<void> {
  await c.query(
    `insert into public.db_stations (station_no, name, ifopt, content_hash, first_seen_at, last_seen_at, updated_at, mobility_service)
     select g::text, 'S' || g, case when g <= 10 then null else 'de:05111:' || g end, 'h', now(), now(), now(), repeat('x', 800)
       from generate_series(1, 9000) g`,
  );
  await c.query(
    `insert into public.station_equipment (equipment_id, kind, stop_place_id, description, first_seen_at, last_seen_at, closed_at, source_feed, source_publisher)
     select 'e' || g, 'elevator',
            case when g % 500 = 0 then null
                 when g % 3 = 0 then 'dhid:de:05111:' || (g % 1300) || ':EdB'
                 when g % 3 = 1 then 'de:05111:' || (g % 1300)
                 else 'dhid:de:05111:' || (g % 1300) || ':1:2' end,
            repeat('x', 900), now(), now(), case when g % 7 = 0 then now() end,
            case when g % 500 = 0 then 'kvb_aufzuege' else 'openstation_netex' end, 'p'
       from generate_series(1, 3500) g`,
  );
  await c.query("analyze public.db_stations");
  await c.query("analyze public.station_equipment");
  await c.query("set local random_page_cost = 1.1");
}

const plan = async (c: pg.PoolClient, sql: string, generic: boolean): Promise<string> =>
  (
    await c.query<{ "QUERY PLAN": string }>(
      generic ? `explain (generic_plan, costs off) ${sql}` : `explain (costs off) ${sql.replaceAll("$1::text[]", `'{${KS.join(",")}}'::text[]`)}`,
    )
  ).rows
    .map((x) => x["QUERY PLAN"])
    .join("\n");

const ids = async (c: pg.PoolClient, sql: string): Promise<string[]> =>
  (await c.query<{ id: string }>({ text: `select x.* from (${sql}) x(id) order by 1`, values: [KS] })).rows.map((r) => r.id);

describe.skipIf(url === undefined)("0377 station dhid indexes", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "dhid0377");
  const indexRow = (name: string) => async (): Promise<unknown[]> =>
    (await t.pool.query<{ def: string; valid: boolean }>("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = to_regclass($1)", [`public.${name}`])).rows;

  it("holds db_stations_dhid and station_equipment_dhid_open VALID with their definitions", async () => {
    expect(await indexRow("db_stations_dhid")()).toEqual([{ def: STATIONS_DEF, valid: true }]);
    expect(await indexRow("station_equipment_dhid_open")()).toEqual([{ def: EQUIPMENT_DEF, valid: true }]);
  });

  it("reads both lookups through them, custom and generic plan; without them the same text scans both tables", async () => {
    const plans = await t.planted(async (c) => {
      await plant(c);
      const out = {
        stations: [await plan(c, STATIONS_EQ, false), await plan(c, STATIONS_EQ, true)],
        equipment: [await plan(c, EQUIPMENT_EQ, false), await plan(c, EQUIPMENT_EQ, true)],
        stationsNone: "",
        equipmentNone: "",
      };
      await c.query("drop index public.db_stations_dhid");
      await c.query("drop index public.station_equipment_dhid_open");
      out.stationsNone = await plan(c, STATIONS_EQ, true);
      out.equipmentNone = await plan(c, EQUIPMENT_EQ, true);
      return out;
    });
    for (const p of plans.stations) {
      expect(p).toMatch(/Index Scan using db_stations_dhid on db_stations|Bitmap Index Scan on db_stations_dhid/);
      expect(p).not.toMatch(/Seq Scan on db_stations/);
    }
    for (const p of plans.equipment) {
      expect(p).toMatch(/Index Scan using station_equipment_dhid_open on station_equipment|Bitmap Index Scan on station_equipment_dhid_open/);
      expect(p).not.toMatch(/Seq Scan on station_equipment/);
    }
    expect(plans.stationsNone).toMatch(/Seq Scan on db_stations/);
    expect(plans.equipmentNone).toMatch(/Seq Scan on station_equipment/);
  }, 300_000);

  it("keeps exactly the rows today's text keeps", async () => {
    const r = await t.planted(async (c) => {
      await plant(c);
      return {
        stations: await ids(c, STATIONS_EQ),
        stationsToday: await ids(c, STATIONS_TODAY),
        equipment: await ids(c, EQUIPMENT_EQ),
        equipmentToday: await ids(c, EQUIPMENT_TODAY),
        // the open units the planted refs name de:05111:120 or de:05111:17 by, counted by hand
        equipmentWant: (
          await c.query<{ id: string }>(
            `select equipment_id id from station_equipment
              where closed_at is null and split_part(stop_place_id, ':', case when stop_place_id like 'dhid:%' then 4 else 3 end) in ('120', '17')
              order by 1`,
          )
        ).rows.map((x) => x.id),
      };
    });
    expect(r.stations).toEqual(["120", "17"].sort());
    expect(r.stations).toEqual(r.stationsToday);
    expect(r.equipment.length).toBeGreaterThan(0);
    expect(r.equipment).toEqual(r.equipmentWant);
    expect(r.equipment).toEqual(r.equipmentToday);
  }, 300_000);

  it("keeps an update of last_seen_at a heap-only update on both tables", async () => {
    const counted = await t.planted(async (c) => {
      await c.query("alter table public.db_stations set (fillfactor = 50)");
      await c.query("alter table public.station_equipment set (fillfactor = 50)");
      await c.query(
        `insert into public.db_stations (station_no, name, ifopt, content_hash, first_seen_at, last_seen_at, updated_at)
         select (100000 + g)::text, 'S', 'de:05111:' || g, 'h', now(), now(), now() from generate_series(1, 50) g`,
      );
      await c.query(
        `insert into public.station_equipment (equipment_id, kind, stop_place_id, first_seen_at, last_seen_at, source_feed, source_publisher)
         select 'h' || g, 'elevator', 'dhid:de:05111:' || g || ':EdB', now(), now(), 'openstation_netex', 'p' from generate_series(1, 50) g`,
      );
      await c.query("update public.db_stations set last_seen_at = last_seen_at + interval '5 minutes' where station_no::int > 100000");
      await c.query("update public.station_equipment set last_seen_at = last_seen_at + interval '5 minutes' where equipment_id like 'h%'");
      return (
        await c.query<{ rel: string; upd: string; hot: string }>(
          `select c.relname rel, pg_stat_get_xact_tuples_updated(c.oid)::text upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::text hot
             from pg_class c where c.oid in ('public.db_stations'::regclass, 'public.station_equipment'::regclass) order by 1`,
        )
      ).rows;
    });
    expect(counted).toEqual([
      { rel: "db_stations", upd: "50", hot: "50" },
      { rel: "station_equipment", upd: "50", hot: "50" },
    ]);
  });

  it("run again keeps both, outside a transaction; an INVALID index of either name is built again", async () => {
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: "db_stations_dhid",
      table: "db_stations",
      plant: "insert into public.db_stations (station_no, name, content_hash, first_seen_at, last_seen_at, updated_at) values ('999999', 'S', 'h', now(), now(), now())",
      failsOn: "station_no = '999999'",
      unplant: "delete from public.db_stations where station_no = '999999'",
      indexRow: indexRow("db_stations_dhid"),
      def: STATIONS_DEF,
    });
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: "station_equipment_dhid_open",
      table: "station_equipment",
      plant: "insert into public.station_equipment (equipment_id, kind, first_seen_at, last_seen_at, source_feed, source_publisher) values ('boom', 'elevator', now(), now(), 'kvb_aufzuege', 'p')",
      failsOn: "equipment_id = 'boom'",
      unplant: "delete from public.station_equipment where equipment_id = 'boom'",
      indexRow: indexRow("station_equipment_dhid_open"),
      def: EQUIPMENT_DEF,
    });
  }, 300_000);
});
