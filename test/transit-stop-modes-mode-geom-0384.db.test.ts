/**
 * 0384: the four partial GiST indexes of transit_stop_modes, one for each mode few stop families serve (rail, S-Bahn,
 * underground, tram), which viafrei-api's stops near a position reads its nearest stations of the mode from.
 *
 *  - each exists, VALID, with its definition;
 *  - the API's branch of a mode, the mode a literal and the parameters sent as the API sends them (a sub-select
 *    each), reads that mode's index under the custom and the generic plan, and answers the rows a hand query gives;
 *    the bus branch keeps transit_stop_modes_geom; with the mode's index dropped the same text reads the one index
 *    over every family (the control that shows the test tells the two apart);
 *  - the file run again keeps the indexes and applies outside a transaction; an INVALID index of a name is built
 *    again.
 *
 * The families come from a planted timetable (stops, routes, trips, stop times) and a refresh of the materialized
 * view, as production's derived refresh makes them; the migration's header holds the production measurement.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite, reapply } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0384 transit_stop_modes mode indexes", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0384 test did not run");
    });
  });
}

const FILE = "0384_transit_stop_modes_mode_geom.sql";
const MODES = ["rail", "sbahn", "subway", "tram"] as const;
const def = (m: string): string =>
  `CREATE INDEX transit_stop_modes_geom_${m} ON public.transit_stop_modes USING gist (geom) WHERE (modes @> '{${m}}'::text[])`;

/**
 * The API's branch of one mode (viafrei-api #338): $1 lon, $2 lat, $3 metres, $4 how many, $5 the families. The n
 * nearest families nearest first from the index give the n-th distance (c.d); the families at most that far, found
 * from the index by that distance, are taken by the distance and the family's key, so a tie at the n-th place is
 * determined.
 */
const AT = "st_point((select $1::float8), (select $2::float8))::geography";
const BRANCH = (pred: string): string => `select t.gtfs_feed_key, t.root_id,
       st_distance(t.geom, ${AT}) metres
  from (select max(k.d) d
          from (select t.geom <-> ${AT} d
                  from transit_stop_modes t
                  join feeds f on f.gtfs_feed_key = t.gtfs_feed_key
                 where ${pred}
                   and st_dwithin(t.geom, ${AT}, (select $3::float8))
                   and f.source_feed = any((select $5::text[])::text[])
                 order by t.geom <-> ${AT}
                 limit (select $4::int)) k) c
  join transit_stop_modes t on st_dwithin(t.geom, ${AT}, c.d * 1.01 + 1, false) and t.geom <-> ${AT} <= c.d
  join feeds f on f.gtfs_feed_key = t.gtfs_feed_key
 where ${pred}
   and st_dwithin(t.geom, ${AT}, (select $3::float8)) is true
   and f.source_feed = any((select $5::text[])::text[])
 order by t.geom <-> ${AT}, t.gtfs_feed_key, t.root_id
 limit (select $4::int)`;

/** The same rows by hand, every family's distance computed and sorted. */
const HAND = `select t.gtfs_feed_key, t.root_id, st_distance(t.geom, st_point($1, $2)::geography) metres
  from transit_stop_modes t join feeds f on f.gtfs_feed_key = t.gtfs_feed_key
 where t.modes @> array[$6::text] and st_dwithin(t.geom, st_point($1, $2)::geography, $3) and f.source_feed = any($5::text[])
 order by 3, 1, 2
 limit $4`;

const FAMILIES = "{fam_a,fam_b}";

describe.skipIf(url === undefined)("0384 transit_stop_modes mode indexes", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "tsm0384");
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> => (await t.pool.query<T & Record<string, unknown>>(sql, args)).rows;
  const indexRows = async (): Promise<unknown[]> =>
    q(`select m, pg_get_indexdef(x.indexrelid) def, x.indisvalid valid
         from unnest($1::text[]) m join pg_index x on x.indexrelid = to_regclass('public.transit_stop_modes_geom_' || m) order by 1`, [MODES]);
  const want = [...MODES].sort().map((m) => ({ m, def: def(m), valid: true }));

  it("holds the four indexes VALID with their definitions", async () => {
    expect(await indexRows()).toEqual(want);
  });

  it("reads each mode's nearest families from its index, custom and generic plan, with the hand query's rows; the bus keeps the index over every family", async () => {
    // 2 feeds asked and 1 not; 40 000 stops on a grid of 200 x 200 points 100 m apart; 2 000 routes of 20 calls each:
    // every 40th route rail, sbahn, subway or tram (in turn), the rest bus, so about 4 % of the families serve a mode
    // other than the bus, as on production.
    await t.pool.query(`insert into feeds (provider, feed_version, gtfs_feed_key, source_feed)
      values ('pa', 'v', 71, 'fam_a'), ('pb', 'v', 72, 'fam_b'), ('pc', 'v', 73, 'fam_c')`);
    await t.pool.query(`insert into stops (gtfs_feed_key, id, name, geom, location_type)
      select 71 + g % 3, 's' || g, 'Halt ' || g, st_setsrid(st_makepoint(9 + (g % 200) * 0.0014, 49 + (g / 200) * 0.0009), 4326)::geography, 0
        from generate_series(0, 39999) g`);
    await t.pool.query(`insert into routes (gtfs_feed_key, id, route_type, short_name)
      select k, 'r' || g, case when g % 40 = 0 then (array[2, 109, 1, 0])[(g / 40) % 4 + 1] else 3 end, 'L' || g
        from generate_series(0, 1999) g cross join (values (71), (72), (73)) f(k)`);
    await t.pool.query(`insert into trips (gtfs_feed_key, id, route_id, service_id)
      select k, 't' || g, 'r' || g, 'daily' from generate_series(0, 1999) g cross join (values (71), (72), (73)) f(k)`);
    await t.pool.query(`insert into stop_times (gtfs_feed_key, trip_id, stop_sequence, stop_id, departure)
      select s.gtfs_feed_key, 't' || (s.g / 20), s.g % 20, s.id, make_interval(mins => s.g % 20)
        from (select gtfs_feed_key, id, substr(id, 2)::int g from stops where id ~ '^s[0-9]+$') s`);
    // the view's own query, planned without statistics of the planted rows, took most of a minute
    await t.pool.query("analyze stops, routes, trips, stop_times");
    await t.pool.query("refresh materialized view transit_stop_modes");
    await t.pool.query("vacuum analyze transit_stop_modes");
    await t.pool.query("analyze feeds");
    const counts = await q<{ m: string; n: string }>("select m, count(*) n from transit_stop_modes, unnest(modes) m group by 1 order by 1");
    expect(counts.map((c) => c.m)).toEqual(["bus", "rail", "sbahn", "subway", "tram"]);
    const at = [9.02, 49.09, 5000, 8, FAMILIES];
    const lit = `9.02, 49.09, 5000, 8, '${FAMILIES}'`;
    const c = await t.pool.connect();
    try {
      await c.query("set random_page_cost = 1.1");
      for (const m of [...MODES, "bus"]) {
        const index = m === "bus" ? "transit_stop_modes_geom" : `transit_stop_modes_geom_${m}`;
        const hand = await q<{ root_id: string }>(HAND, [...at, m]);
        expect(hand.length, m).toBe(8);
        await c.query(`prepare t_near(float8, float8, float8, int, text[]) as ${BRANCH(`t.modes @> '{${m}}'`)}`);
        for (const mode of ["force_custom_plan", "force_generic_plan"]) {
          await c.query(`set plan_cache_mode = ${mode}`);
          const plan = (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) execute t_near(${lit})`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
          // the whole plan in the message: vitest cuts the received string in its headline (#149)
          expect(plan, `${m}, ${mode}, the whole plan:\n${plan}`).toMatch(new RegExp(`Index Scan using ${index} on transit_stop_modes`));
          expect(plan, `${m}, ${mode}, the whole plan:\n${plan}`).toMatch(/Order By: \(geom <->/);
          // both reads take the mode's index: nearest first, then the families within the n-th distance
          expect(plan.split(`Index Scan using ${index} on transit_stop_modes`).length - 1, `${m}, ${mode}, the whole plan:\n${plan}`).toBe(2);
          expect(plan, `${m}, ${mode}, the whole plan:\n${plan}`).toMatch(/_st_expand\(.*\(\(\(max\(/);
          const rows = (await c.query<{ root_id: string }>(`execute t_near(${lit})`)).rows;
          expect(
            rows.map((r) => r.root_id).sort(),
            `${m}, ${mode}`,
          ).toEqual(hand.map((r) => r.root_id).sort());
        }
        await c.query("reset plan_cache_mode");
        await c.query("deallocate t_near");
        if (m === "bus") continue;
        await c.query("begin");
        await c.query(`drop index public.${index}`);
        const without = (
          await c.query<{ "QUERY PLAN": string }>(
            `explain (costs off) ${BRANCH(`t.modes @> '{${m}}'`)
              .replaceAll("$1::float8", "9.02::float8")
              .replaceAll("$2::float8", "49.09::float8")
              .replaceAll("$3::float8", "5000::float8")
              .replaceAll("$4::int", "8::int")
              .replaceAll("$5::text[]", `'${FAMILIES}'::text[]`)}`,
          )
        ).rows
          .map((x) => x["QUERY PLAN"])
          .join("\n");
        await c.query("rollback");
        expect(without, `${m}, without ${index}:\n${without}`).not.toMatch(new RegExp(index));
        expect(without, `${m}, without ${index}:\n${without}`).toMatch(/transit_stop_modes_geom on transit_stop_modes|Seq Scan on transit_stop_modes/);
      }
    } finally {
      await c.query("rollback").catch(() => undefined);
      await c.query("reset plan_cache_mode");
      await c.query("reset random_page_cost");
      await c.query("deallocate all");
      c.release();
    }
    await t.pool.query("delete from stop_times where gtfs_feed_key in (71, 72, 73)");
    await t.pool.query("delete from trips where gtfs_feed_key in (71, 72, 73)");
    await t.pool.query("delete from routes where gtfs_feed_key in (71, 72, 73)");
    await t.pool.query("delete from stops where gtfs_feed_key in (71, 72, 73)");
    await t.pool.query("refresh materialized view transit_stop_modes");
    await t.pool.query("delete from feeds where gtfs_feed_key in (71, 72, 73)");
  }, 600_000);

  it(`${FILE} run again keeps the indexes, outside a transaction; an INVALID index of a name is built again`, async () => {
    const oids = async (): Promise<number[]> =>
      (await q<{ o: number }>("select to_regclass('public.transit_stop_modes_geom_' || m)::oid o from unnest($1::text[]) m order by m", [MODES])).map((r) => r.o);
    const first = await oids();
    await reapply(t, service(), FILE);
    expect(await oids()).toEqual(first);
    // a concurrent build that failed part-way leaves its index INVALID; the run drops it and builds it again
    await t.pool.query("update pg_index set indisvalid = false where indexrelid = 'public.transit_stop_modes_geom_tram'::regclass");
    expect((await t.pool.query("select 1 from pg_index where indexrelid = 'public.transit_stop_modes_geom_tram'::regclass and not indisvalid")).rowCount).toBe(1);
    await reapply(t, service(), FILE);
    expect(await indexRows()).toEqual(want);
  }, 300_000);
});
