/**
 * 0386: fuel_station_watch_detail_attempted and fuel_station_watch_active_asked, the two indexes the fuel detail
 * scheduler's read takes instead of two sequential scans of the watch list (viafrei-database #144, AC2).
 *
 *  - each exists, VALID, with its definition;
 *  - the scheduler's read, its parameters typed as the worker sends them, takes the newest attempt from the first
 *    and the recently asked from the second under the custom and the generic plan, reads fuel_station_watch with no
 *    sequential scan, and answers the same rows as with both indexes dropped (AC7);
 *  - the file run again keeps the indexes, outside a transaction; an INVALID index of a name is built again.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite, reapply } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0386 fuel_station_watch detail indexes", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0386 test did not run");
    });
  });
}

const FILE = "0386_fuel_station_watch_detail_indexes.sql";
const WANT = [
  { n: "fuel_station_watch_active_asked", d: "CREATE INDEX fuel_station_watch_active_asked ON public.fuel_station_watch USING btree (asked_at) WHERE active", v: true },
  { n: "fuel_station_watch_detail_attempted", d: "CREATE INDEX fuel_station_watch_detail_attempted ON public.fuel_station_watch USING btree (detail_attempted_at)", v: true },
];

/** The fuel detail scheduler's read: $1 stale hours, $2 how many, $3 asked within seconds, $4 base back-off seconds, $5 cap, $6 factor. */
const READ = `select w.station_id, s.detail_refreshed_at, w.detail_errors, w.asked_at,
       (select max(detail_attempted_at) from fuel_station_watch) as last_attempt_at
  from fuel_station_watch w join fuel_stations s on s.id = w.station_id
 where w.active and w.asked_at > now() - make_interval(secs => $3::int)
   and (s.detail_refreshed_at is null or s.detail_refreshed_at < now() - make_interval(hours => $1::int))
   and (w.detail_attempted_at is null
        or w.detail_attempted_at <= now() - make_interval(secs => $4::double precision * power($6, least(w.detail_errors, $5::int))))
 order by w.asked_at desc, s.detail_refreshed_at nulls first, w.station_id
 limit $2::int`;
const ARGS = "(24, 10, 86400, 60, 6, 2)";

describe.skipIf(url === undefined)("0386 fuel_station_watch detail indexes", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "fsw0386");
  const indexRows = async (): Promise<unknown[]> =>
    (
      await t.pool.query<Record<string, unknown>>(
        `select n, pg_get_indexdef(x.indexrelid) d, x.indisvalid v from unnest($1::text[]) n join pg_index x on x.indexrelid = to_regclass('public.' || n) order by 1`,
        [WANT.map((w) => w.n)],
      )
    ).rows;

  it("holds the two indexes VALID with their definitions", async () => {
    expect(await indexRows()).toEqual(WANT);
  });

  it("the scheduler's read takes both indexes, custom and generic plan, no sequential read of the watch list, and the rows without them", async () => {
    // 12 000 watched stations, as on production; 120 asked within the day, a third of those attempted
    await t.pool.query(`insert into fuel_stations (id, geom, detail_refreshed_at)
      select 'st' || g, st_point(9 + g * 0.0001, 50)::geography, case when g % 4 = 0 then now() - interval '3 days' when g % 4 = 1 then now() end
        from generate_series(1, 12000) g`);
    await t.pool.query(`insert into fuel_station_watch (station_id, asked_at, detail_attempted_at, detail_errors)
      select 'st' || g, case when g % 100 = 0 then now() - g * interval '1 second' else now() - interval '10 days' - g * interval '1 second' end,
             case when g % 3 = 0 then now() - interval '2 hours' - g * interval '1 second' end, (g % 4)::smallint
        from generate_series(1, 12000) g`);
    await t.pool.query("analyze fuel_stations, fuel_station_watch");
    const c = await t.pool.connect();
    try {
      await c.query(`prepare r(int, int, int, double precision, int, double precision) as ${READ}`);
      const rows = (await c.query(`execute r${ARGS}`)).rows;
      expect(rows.length).toBe(10);
      for (const mode of ["force_custom_plan", "force_generic_plan"]) {
        await c.query(`set plan_cache_mode = ${mode}`);
        const plan = (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) execute r${ARGS}`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
        expect(plan, `${mode}, the whole plan:\n${plan}`).toMatch(/Index Only Scan Backward using fuel_station_watch_detail_attempted|Index Scan Backward using fuel_station_watch_detail_attempted/);
        expect(plan, `${mode}, the whole plan:\n${plan}`).toMatch(/using fuel_station_watch_active_asked on fuel_station_watch w/);
        expect(plan, `${mode}, the whole plan:\n${plan}`).not.toMatch(/Seq Scan on fuel_station_watch/);
        expect((await c.query(`execute r${ARGS}`)).rows, mode).toEqual(rows);
      }
      await c.query("reset plan_cache_mode");
      await c.query("begin");
      await c.query("drop index public.fuel_station_watch_detail_attempted");
      await c.query("drop index public.fuel_station_watch_active_asked");
      const without = (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) execute r${ARGS}`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
      expect(without, `without the indexes:\n${without}`).toMatch(/Seq Scan on fuel_station_watch/);
      expect((await c.query(`execute r${ARGS}`)).rows).toEqual(rows);
      await c.query("rollback");
    } finally {
      await c.query("rollback").catch(() => undefined);
      await c.query("reset plan_cache_mode");
      await c.query("deallocate all");
      c.release();
    }
    await t.pool.query("delete from fuel_stations where id like 'st%'");
  }, 300_000);

  it(`${FILE} run again keeps the indexes, outside a transaction; an INVALID index of a name is built again`, async () => {
    const oids = async (): Promise<number[]> =>
      (await t.pool.query<{ o: number }>("select to_regclass('public.' || n)::oid o from unnest($1::text[]) n order by n", [WANT.map((w) => w.n)])).rows.map((r) => r.o);
    const first = await oids();
    await reapply(t, service(), FILE);
    expect(await oids()).toEqual(first);
    await t.pool.query("update pg_index set indisvalid = false where indexrelid = 'public.fuel_station_watch_active_asked'::regclass");
    await reapply(t, service(), FILE);
    expect(await indexRows()).toEqual(WANT);
  }, 300_000);
});
