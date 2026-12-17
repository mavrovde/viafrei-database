/**
 * 0379 and 0380: the two indexes of the API's station list with no text, position or code.
 *
 *  - 0379 stops_contract_name_order, a B-tree on stops (name, stop place id) of the live stops: the list of every
 *    station reads its page from the index in order, with no sort of every stop;
 *  - 0380 stops_contract_area_key, a B-tree on stops (split_part(id, ':', 2) text_pattern_ops) of the live stops:
 *    the list of a region reads the region's stops by the district key's prefix range;
 *  - each exists, VALID, with its definition; each read uses its index under the custom and the generic plan, and
 *    with the index dropped the same text reads every stop (the control that shows the test tells the two apart);
 *  - each read answers the rows a hand query over the planted stops gives;
 *  - each file run again keeps its index and applies outside a transaction; an INVALID index of its name is built
 *    again.
 *
 * The reads are the API's page CTE over its station keys (viafrei-api's stationKeys, unnarrowedPage), with the
 * parameters sent as the API sends them (opaque, a sub-select each). random_page_cost is production's (1.1); the
 * migrations' headers hold the production measurement.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite, reapplyKeepsAndRebuildsInvalid } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0379 and 0380 stops station page", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0379 and 0380 test did not run");
    });
  });
}

const NAME = {
  file: "0379_stops_contract_name_order.sql",
  index: "stops_contract_name_order",
  def: "CREATE INDEX stops_contract_name_order ON public.stops USING btree (name, ((((gtfs_feed_key)::text || ':'::text) || id))) WHERE (deleted_at IS NULL)",
};
const AREA = {
  file: "0380_stops_contract_area_key.sql",
  index: "stops_contract_area_key",
  def: "CREATE INDEX stops_contract_area_key ON public.stops USING btree (split_part(id, ':'::text, 2) text_pattern_ops) WHERE (deleted_at IS NULL)",
};

/** viafrei-api's station keys: the stop places with the columns a list filters and orders on. */
const KEYS = `
 SELECT (s.gtfs_feed_key || ':'::text) || s.id AS stop_place_id,
    s.id AS origin_key,
    s.name,
    s.geom::geometry(Point,4326) AS location,
    ( SELECT a.ags
           FROM ags_regions a
          WHERE a.ags = split_part(s.id, ':'::text, 2)) AS region_code,
    split_part(s.id, ':'::text, 2) AS area_key,
    f.source_feed AS source_ref,
    NULL::timestamp with time zone AS withdrawn_at
   FROM stops s
     JOIN feeds f ON f.gtfs_feed_key = s.gtfs_feed_key
  WHERE s.deleted_at IS NULL AND s.geom IS NOT NULL AND s.name IS NOT NULL AND (s.location_type = 1 OR COALESCE(s.location_type::integer, 0) = 0 AND s.parent_id IS NULL)`;

/** The page of the list, $1 the families, $2 the page size, $3 the region key; area adds the region's test. */
const PAGE = (area: boolean): string => `select s.stop_place_id, s.name
from (${KEYS}) s
where s.withdrawn_at is null
  and s.location is not null
  and s.source_ref = any(((select $1::text[])::text[])::text[])${
    area
      ? `
  and s.area_key ~>=~ ((select $3::text)::text)::text and s.area_key ~<~ (((select $3::text)::text)::text || chr(1114111))
  and s.area_key like ((select $3::text)::text)::text || '%' and s.region_code is not null`
      : ""
  }
order by s.name, s.stop_place_id
limit ((select $2::bigint)::bigint)::bigint`;

/** The same rows by hand, with no index's help asked. */
const HAND = (area: boolean): string => `select (s.gtfs_feed_key::text || ':' || s.id) stop_place_id, s.name
  from stops s join feeds f on f.gtfs_feed_key = s.gtfs_feed_key
 where s.deleted_at is null and (s.location_type = 1 or s.location_type = 0 and s.parent_id is null)
   and f.source_feed = any($1::text[])${area ? " and split_part(s.id, ':', 2) like $3 || '%' and exists (select 1 from ags_regions a where a.ags = split_part(s.id, ':', 2))" : ""}
 order by 2, 1
 limit $2`;

const FAMILIES = "{fam_a,fam_b}";

describe.skipIf(url === undefined)("0379 and 0380 stops station page", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "stpage0379");
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> => (await t.pool.query<T & Record<string, unknown>>(sql, args)).rows;
  const indexRow = (index: string) => async (): Promise<unknown[]> =>
    q(`select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = to_regclass('public.${index}')`);

  it("holds both indexes VALID with their definitions", async () => {
    expect(await indexRow(NAME.index)()).toEqual([{ def: NAME.def, valid: true }]);
    expect(await indexRow(AREA.index)()).toEqual([{ def: AREA.def, valid: true }]);
  });

  it("reads each page from its index, custom and generic plan, with the hand query's rows; without it the same text reads every stop", async () => {
    // 3 feeds (fam_c not asked), 60 000 stops over 400 district keys of 8 Länder, rows about 300 bytes wide; every
    // 13th retracted, every 7th a platform of a parent, every 101st with a district key of letters. The district keys
    // (Kreis 900-949 of each Land) are none of the seeded regions'; the Länder may be seeded already.
    await t.pool.query(`insert into feeds (provider, feed_version, gtfs_feed_key, source_feed)
      values ('pa', 'v', 71, 'fam_a'), ('pb', 'v', 72, 'fam_b'), ('pc', 'v', 73, 'fam_c')`);
    await t.pool.query(`insert into ags_regions (ags, level, name, name_norm, source_id)
      select lpad(g::text, 2, '0'), 'land', 'L' || g, 'l' || g, 'destatis_gv' from generate_series(1, 8) g
      on conflict (ags) do nothing`);
    await t.pool.query(`insert into ags_regions (ags, level, name, name_norm, parent_ags, source_id)
      select lpad((g / 50 + 1)::text, 2, '0') || lpad((g % 50 + 900)::text, 3, '0'), 'kreis', 'K' || g, 'k' || g, lpad((g / 50 + 1)::text, 2, '0'), 'destatis_gv'
        from generate_series(0, 399) g`);
    await t.pool.query(`insert into stops (gtfs_feed_key, id, name, geom, location_type, parent_id, deleted_at, extras)
      select 71 + g % 3,
             'de:' || case when g % 101 = 0 then 'x' || g % 7 else lpad((g % 400 / 50 + 1)::text, 2, '0') || lpad((g % 400 % 50 + 900)::text, 3, '0') end || ':' || g,
             'Halt ' || md5(g::text), st_setsrid(st_makepoint(9 + (g % 100) / 100.0, 49), 4326)::geography,
             0, case when g % 7 = 0 then 'de:p:' || g end, case when g % 13 = 0 then now() end,
             jsonb_build_object('pad', repeat('x', 200))
        from generate_series(1, 60000) g`);
    await t.pool.query("vacuum analyze stops");
    await t.pool.query("analyze feeds");
    await t.pool.query("analyze ags_regions");
    const reads = [
      { name: "every station", index: NAME.index, area: false, args: [FAMILIES, 11, null] },
      { name: "a Kreis", index: AREA.index, area: true, args: [FAMILIES, 11, "03925"] },
    ];
    const c = await t.pool.connect();
    try {
      await c.query("set random_page_cost = 1.1");
      for (const r of reads) {
        const want = await q<{ stop_place_id: string; name: string }>(HAND(r.area), r.area ? r.args : r.args.slice(0, 2));
        expect(want.length, r.name).toBe(11);
        await c.query(`prepare t_page(text[], bigint, text) as ${PAGE(r.area)}`);
        const lit = `'${r.args[0] as string}', ${String(r.args[1])}, ${r.args[2] === null ? "null" : `'${r.args[2] as string}'`}`;
        for (const mode of ["force_custom_plan", "force_generic_plan"]) {
          await c.query(`set plan_cache_mode = ${mode}`);
          const plan = (await c.query<{ "QUERY PLAN": string }>(`explain (analyze, costs off, timing off, summary off) execute t_page(${lit})`)).rows
            .map((x) => x["QUERY PLAN"])
            .join("\n");
          // the whole plan in the message: vitest cuts the received string in its headline (#149)
          expect(plan, `${r.name}, ${mode}, the whole plan:\n${plan}`).toMatch(new RegExp(`(Index|Bitmap Index) Scan using ${r.index} on stops`));
          expect(plan, `${r.name}, ${mode}, the whole plan:\n${plan}`).not.toMatch(/Seq Scan on stops/);
          const rows = (await c.query<{ stop_place_id: string; name: string }>(`execute t_page(${lit})`)).rows;
          expect(rows, `${r.name}, ${mode}`).toEqual(want);
        }
        await c.query("reset plan_cache_mode");
        await c.query("deallocate t_page");
        await c.query("begin");
        await c.query(`drop index public.${r.index}`);
        const without = (
          await c.query<{ "QUERY PLAN": string }>(
            `explain (costs off) select * from (${PAGE(r.area)
              .replaceAll("$1::text[]", `'${FAMILIES}'::text[]`)
              .replaceAll("$2::bigint", "11::bigint")
              .replaceAll("$3::text", r.args[2] === null ? "null::text" : `'${r.args[2] as string}'::text`)}) x`,
          )
        ).rows
          .map((x) => x["QUERY PLAN"])
          .join("\n");
        await c.query("rollback");
        // without its index the page reads every stop: a whole scan of the table, or (a Kreis)
        // the name order of 0379 walked whole, the area only a filter on it
        const every = r.area
          ? new RegExp(`Seq Scan on stops|Index Scan using (stops_(pkey|contract_stop_point)|${NAME.index}) on stops`)
          : /Seq Scan on stops|Index Scan using stops_(pkey|contract_stop_point) on stops/;
        expect(without, `${r.name}, without ${r.index}:\n${without}`).toMatch(every);
        expect(without, `${r.name}, without ${r.index}:\n${without}`).not.toMatch(/Index Cond: \(split_part\(id/);
        expect(without, `${r.name}, without ${r.index}:\n${without}`).not.toMatch(new RegExp(r.index));
      }
    } finally {
      await c.query("rollback").catch(() => undefined);
      await c.query("reset plan_cache_mode");
      await c.query("reset random_page_cost");
      await c.query("deallocate all");
      c.release();
    }
    await t.pool.query("delete from stops");
    await t.pool.query("delete from ags_regions where level = 'kreis' and ags ~ '^0[1-8]9'");
    await t.pool.query("delete from feeds where gtfs_feed_key in (71, 72, 73)");
  }, 300_000);

  for (const m of [NAME, AREA]) {
    it(`${m.file} run again keeps ${m.index}, outside a transaction; an INVALID index of its name is built again`, async () => {
      await reapplyKeepsAndRebuildsInvalid(t, service(), m.file, {
        index: m.index,
        table: "stops",
        plant: "insert into public.stops (gtfs_feed_key, id, name, geom) values (9, 'boom', 'Boom', st_setsrid(st_makepoint(9, 49), 4326)::geography)",
        failsOn: "id = 'boom'",
        unplant: "delete from public.stops where id = 'boom'",
        indexRow: indexRow(m.index),
        def: m.def,
      });
    }, 300_000);
  }
});
