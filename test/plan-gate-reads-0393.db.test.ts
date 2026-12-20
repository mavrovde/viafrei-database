/**
 * 0393: the open warnings' start and Land indexes, the out-of-service equipment index and the motorway junction
 * points' indexes (the site's API plan gate after the API's 2.17.0 deploy).
 *
 *  - the five indexes exist VALID with their definitions;
 *  - each of the API's reads they serve (the map's next weather change, a Land's lamp warnings, the affected
 *    stations' lifts, the meets of a motorway) takes its index under the custom and the generic plan, with no
 *    sequential read of the table, and answers the same rows as without it;
 *  - station_equipment_state is analysed after 20 000 changes, and the file's analyze sets a drifted row count right;
 *  - the file run again keeps the indexes, outside a transaction; an INVALID index of a name is built again.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { migratedSuite, reapply } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0393 plan gate reads", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0393 test did not run");
    });
  });
}

const FILE = "0393_plan_gate_reads.sql";
const JUNCTION = "(cid = 58) AND (tabcd = 1) AND (tcd = 1) AND (stcd = ANY (ARRAY[1, 2]))";
const INDEXES = [
  {
    n: "public.station_equipment_state_inactive",
    d: "CREATE INDEX station_equipment_state_inactive ON public.station_equipment_state USING btree (equipment_id) WHERE (state = 'inactive'::text)",
    v: true,
  },
  {
    n: "public.tmc_locations_junction_geom",
    d: `CREATE INDEX tmc_locations_junction_geom ON public.tmc_locations USING gist (geom) WHERE (${JUNCTION} AND (road_number ~ '^A[1-9][0-9]{0,2}$'::text) AND (geom IS NOT NULL))`,
    v: true,
  },
  {
    n: "public.tmc_locations_junction_road",
    d: `CREATE INDEX tmc_locations_junction_road ON public.tmc_locations USING btree (road_number) WHERE (${JUNCTION} AND (geom IS NOT NULL))`,
    v: true,
  },
  {
    n: "public.weather_warnings_live_from",
    d: "CREATE INDEX weather_warnings_live_from ON public.weather_warnings USING btree (valid_from) WHERE ((closed_at IS NULL) AND (deleted_at IS NULL))",
    v: true,
  },
  {
    n: "public.weather_warnings_live_land",
    d: "CREATE INDEX weather_warnings_live_land ON public.weather_warnings USING btree (substr(warncell_id, 2, 2)) WHERE ((closed_at IS NULL) AND (deleted_at IS NULL))",
    v: true,
  },
];

/** The open warnings of the map (viafrei-api's warningsOpenOf / warningsInForceOf), $1 families, $2 now. */
const OPEN = `from weather_warnings w
where w.closed_at is null and w.deleted_at is null and w.valid_from is not null and w.area is not null
  and w.source_feed = any((select $1::text[])::text[])
  and (w.valid_to is null or w.valid_to > (select $2::timestamptz))
  and left(w.warncell_id, 1) in ('7', '8')
  and w.level::int >= 1`;
/** api_map_weather_next: the earliest start of the warnings not begun and the earliest end of those in force. */
const NEXT = `select least(
  (select min(w.valid_from) ${OPEN} and w.valid_from > (select $2::timestamptz)),
  (select min(w.valid_to) ${OPEN} and w.valid_from <= (select $2::timestamptz)))`;
/** api_lamp_warnings_state's lamp warning conditions, $1 families, $2 now. */
const LAMP = `w.deleted_at is null and w.valid_from is not null and w.closed_at is null
  and coalesce(w.closed_reason, '') <> 'withdrawn'
  and w.source_feed = any((select $1::text[])::text[])
  and (w.valid_to is null or w.valid_to > (select $2::timestamptz))`;
/** api_lamp_warnings_state: Germany's warnings or a Land's ($3), each a branch guarded by the scope. */
const STATE = `select w.source_feed, w.level::int, w.valid_from <= (select $2::timestamptz),
  case when w.valid_from > (select $2::timestamptz) then w.valid_from else w.valid_to end
from (select w.id, w.source_feed, w.level, w.valid_from, w.valid_to from weather_warnings w
       where ${LAMP} and (select $3::text) = 'de'
      union all
      select w.id, w.source_feed, w.level, w.valid_from, w.valid_to from weather_warnings w
       where ${LAMP} and (select $3::text) <> 'de'
         and left(w.warncell_id, 1) in ('7', '8') and substr(w.warncell_id, 2, 2) = (select $3::text)) w
order by w.level::int desc, 'dwd:' || w.id`;
/** api_affected_lifts' lifts and escalators out of service, $1 families. */
const LIFTS = `select contract_stop_place_of(e.stop_place_id) stop_place_id, st.source_feed
  from station_equipment_state st
  join station_equipment e on e.equipment_id = st.equipment_id and e.closed_at is null
  where st.state = 'inactive' and st.source_feed = any(((select $1::text[])::text[]))
  order by 1, 2`;
/** api_motorway_meets: the motorways meeting the roads $1 within $2 m, or $3 m under another name. */
const MEETS = `select distinct a.road_number, b.road_number
from tmc_locations a
join tmc_locations b on b.cid = 58 and b.tabcd = 1 and b.tcd = 1 and b.stcd in (1, 2) and b.road_number <> a.road_number
  and b.road_number ~ '^A[1-9][0-9]{0,2}$' and b.geom is not null
  and st_dwithin(b.geom, a.geom, (select $2::float8)) and (b.name = a.name or st_dwithin(b.geom, a.geom, (select $3::float8)))
where a.cid = 58 and a.tabcd = 1 and a.tcd = 1 and a.stcd in (1, 2) and a.geom is not null
  and a.road_number = any((select $1::text[])::text[])
order by 1, 2`;

/** The plan of `execute <name><args>` under plan_cache_mode `mode`, one string. */
async function planOf(c: pg.PoolClient, mode: string, exec: string): Promise<string> {
  await c.query(`set plan_cache_mode = ${mode}`);
  return (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) ${exec}`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
}

describe.skipIf(url === undefined)("0393 plan gate reads", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "pg0393");
  const indexRows = async (): Promise<unknown[]> =>
    (
      await t.pool.query<Record<string, unknown>>(
        `select n, pg_get_indexdef(x.indexrelid) d, x.indisvalid v from unnest($1::text[]) n join pg_index x on x.indexrelid = to_regclass(n) order by 1`,
        [INDEXES.map((w) => w.n)],
      )
    ).rows;

  it("holds the five indexes VALID with their definitions", async () => {
    expect(await indexRows()).toEqual(INDEXES);
  });

  // 60 000 closed versions of warnings and 4 000 open ones over 16 Länder, a tenth of them not begun; the map's
  // open warnings have an area.
  const seedWarnings = async (): Promise<void> => {
    await t.pool.query(`insert into weather_warnings (source_feed, source_id, identifier, warncell_id, version, level, official_sha256, valid_from, valid_to,
                          area_sha256, raw, area, closed_at, closed_reason)
      select 'dwd_warnings', 'dwd', 'id' || g, (7 + g % 2)::text || lpad((1 + g % 16)::text, 2, '0') || lpad((g % 997)::text, 6, '0'), 1, 1 + g % 4,
             repeat('a', 64),
             case when g > 60000 and g % 10 = 0 then now() + (g % 50) * interval '1 hour' else now() - (g % 50) * interval '1 hour' end,
             now() + (51 + g % 70) * interval '1 hour', repeat('b', 64), '{}',
             st_buffer(st_point(9 + (g % 100) * 0.01, 50)::geography, 1000),
             case when g <= 60000 then now() - interval '1 day' end, case when g <= 60000 then 'superseded' end
        from generate_series(1, 64000) g`);
    await t.pool.query("analyze weather_warnings");
  };
  const clean = "delete from weather_warnings where identifier like 'id%'";

  const reads = [
    {
      what: "the map's next weather change",
      seed: seedWarnings,
      prepare: `prepare r(text[], timestamptz) as ${NEXT}`,
      exec: "execute r(array['dwd_warnings'], now())",
      rows: 1,
      index: /(using|Index Scan on) weather_warnings_live_from/,
      seq: /Seq Scan on weather_warnings|(using|Index Scan on) weather_warnings_live_cell/,
      drop: "drop index public.weather_warnings_live_from",
      clean,
    },
    {
      what: "a Land's lamp warnings",
      seed: seedWarnings,
      prepare: `prepare r(text[], timestamptz, text) as ${STATE}`,
      exec: "execute r(array['dwd_warnings'], now(), '14')",
      rows: 250,
      // Germany's branch, guarded off for a Land, keeps its read of every open warning
      index: /"\*SELECT\* 2"[\s\S]*(using|Index Scan on) weather_warnings_live_land/,
      seq: /Seq Scan on weather_warnings|"\*SELECT\* 2"[\s\S]*(using|Index Scan on) weather_warnings_live_cell/,
      drop: "drop index public.weather_warnings_live_land",
      clean,
    },
    {
      what: "the affected stations' lifts",
      seed: async (): Promise<void> => {
        // 15 000 lifts and escalators, 200 of them out of service
        await t.pool.query(`insert into station_equipment (equipment_id, kind, stop_place_id, first_seen_at, last_seen_at, source_feed, source_publisher)
          select 'eq' || g, 'elevator', 'de:09162:' || (g % 3000), now(), now(), 'openstation_netex', 'DB' from generate_series(1, 15000) g`);
        await t.pool.query(`insert into station_equipment_state (equipment_id, status, state, status_since, last_seen_at, known_equipment, source_feed, source_publisher)
          select 'eq' || g, 'X', case when g % 75 = 0 then 'inactive' else 'active' end, now(), now(), true, 'openstation_siri_fm', 'DB'
            from generate_series(1, 15000) g`);
        await t.pool.query("analyze station_equipment, station_equipment_state");
      },
      prepare: `prepare r(text[]) as ${LIFTS}`,
      exec: "execute r(array['openstation_siri_fm'])",
      rows: 200,
      index: /(using|Index Scan on) station_equipment_state_inactive/,
      seq: /Seq Scan on station_equipment_state/,
      drop: "drop index public.station_equipment_state_inactive",
      clean: "delete from station_equipment_state where equipment_id like 'eq%'; delete from station_equipment where equipment_id like 'eq%'",
    },
    {
      what: "the meets of a motorway",
      seed: async (): Promise<void> => {
        // 40 000 location points: 6 000 junctions of 60 motorways (100 each along a line), the rest other points;
        // A1 and A2 cross at their 50th junction
        await t.pool.query(`insert into tmc_locations (cid, tabcd, lcd, lcl_version, class, tcd, stcd, name, road_number, geom)
          select 58, 1, g, '22.0', 'P', case when g <= 6000 then 1 else 3 end, 1 + g % 2, 'J' || g,
                 case when g <= 6000 then 'A' || (1 + (g - 1) / 100) else 'B' || (g % 500) end,
                 case when g <= 6000 then st_point(6 + ((g - 1) % 100) * 0.05, 47 + ((g - 1) / 100) * 0.1)::geography
                      else st_point(6 + (g % 200) * 0.03, 47 + (g % 97) * 0.07)::geography end
            from generate_series(1, 40000) g`);
        await t.pool.query(`update tmc_locations set geom = st_point(8.45, 47.0)::geography where lcd = 150`);
        await t.pool.query("analyze tmc_locations");
      },
      prepare: `prepare r(text[], float8, float8) as ${MEETS}`,
      exec: "execute r(array['A1'], 2000, 500)",
      rows: 1,
      index: /(using|Index Scan on) tmc_locations_junction_road[\s\S]*(using|Index Scan on) tmc_locations_junction_geom/,
      seq: /Seq Scan on tmc_locations/,
      drop: "drop index public.tmc_locations_junction_road; drop index public.tmc_locations_junction_geom",
      clean: "delete from tmc_locations where lcl_version = '22.0' and name like 'J%'",
    },
  ];

  for (const r of reads) {
    it(`${r.what} takes its index under the custom and the generic plan, no sequential read, and the rows without it`, async () => {
      await r.seed();
      const c = await t.pool.connect();
      try {
        await c.query(r.prepare);
        const rows = (await c.query(r.exec)).rows;
        expect(rows.length).toBe(r.rows);
        for (const mode of ["force_custom_plan", "force_generic_plan"]) {
          const plan = await planOf(c, mode, r.exec);
          expect(plan, `${mode}, the whole plan:\n${plan}`).toMatch(r.index);
          expect(plan, `${mode}, the whole plan:\n${plan}`).not.toMatch(r.seq);
          expect((await c.query(r.exec)).rows, mode).toEqual(rows);
        }
        await c.query("reset plan_cache_mode");
        await c.query("begin");
        await c.query(r.drop);
        const without = (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) ${r.exec}`)).rows.map((x) => x["QUERY PLAN"]).join("\n");
        expect(without, `without the index:\n${without}`).not.toMatch(r.index);
        expect((await c.query(r.exec)).rows).toEqual(rows);
        await c.query("rollback");
      } finally {
        await c.query("rollback").catch(() => undefined);
        await c.query("reset plan_cache_mode");
        await c.query("deallocate all");
        c.release();
      }
      await t.pool.query(r.clean);
    }, 300_000);
  }

  it("analyses station_equipment_state after 20 000 changes, and its run analyses the table: a drifted row count is set right", async () => {
    const opts = await t.pool.query<{ o: string[] }>("select reloptions o from pg_class where oid = 'public.station_equipment_state'::regclass");
    expect([...opts.rows[0]!.o].sort()).toEqual([
      "autovacuum_analyze_scale_factor=0",
      "autovacuum_analyze_threshold=20000",
      "autovacuum_vacuum_scale_factor=0",
      "autovacuum_vacuum_threshold=20000",
    ]);
    // 3 500 state rows; the catalog's count drifted to four times that, as vacuum's estimate did on prod
    await t.pool.query(`insert into station_equipment_state (equipment_id, status, state, status_since, last_seen_at, known_equipment, source_feed, source_publisher)
      select 'dr' || g, 'X', 'active', now(), now(), true, 'openstation_siri_fm', 'DB' from generate_series(1, 3500) g`);
    await t.pool.query("analyze station_equipment_state");
    await t.pool.query("update pg_class set reltuples = 14000 where oid = 'public.station_equipment_state'::regclass");
    const estimate = async (): Promise<number> =>
      Number(/rows=(\d+)/.exec((await t.pool.query<{ "QUERY PLAN": string }>("explain select 1 from station_equipment_state")).rows[0]!["QUERY PLAN"])![1]);
    expect(await estimate()).toBeGreaterThan(10000);
    await reapply(t, service(), FILE);
    expect(await estimate()).toBe(3500);
    await t.pool.query("delete from station_equipment_state where equipment_id like 'dr%'");
  }, 300_000);

  it(`${FILE} run again keeps the indexes, outside a transaction; an INVALID index of a name is built again`, async () => {
    const oids = async (): Promise<number[]> =>
      (await t.pool.query<{ o: number }>(`select to_regclass(n)::oid o from unnest($1::text[]) n order by n`, [INDEXES.map((w) => w.n)])).rows.map((r) => r.o);
    const first = await oids();
    expect(first).toHaveLength(5);
    expect(first).not.toContain(null);
    await reapply(t, service(), FILE);
    expect(await oids()).toEqual(first);
    await t.pool.query("update pg_index set indisvalid = false where indexrelid = 'public.weather_warnings_live_land'::regclass");
    await reapply(t, service(), FILE);
    expect(await indexRows()).toEqual(INDEXES);
  }, 300_000);
});
