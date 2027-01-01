/**
 * 0471 and 0472: two indexes of the places of OpenStreetMap for the search by name and by operator, once most places have no name (0469).
 *
 *  - each index exists, VALID, with its definition;
 *  - the read it is for takes it, under the custom and the generic plan, with no sequential read, and answers the same rows without it:
 *    0471 the named places around a point, 0472 an operator in the search form of a name (an umlaut, a hyphen, a sign);
 *  - an INVALID index of its name, or one of another definition, is built again; the file run again is a no-op outside a transaction.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { migratedSuite, reapplyKeepsAndRebuildsInvalid, reapplyRebuildsAnother, takesItsIndex } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0471 places by name and operator", "0471");

/** viafrei-api's search form of an operator (places.NameFold in SQL). */
const FOLD = `btrim(regexp_replace(translate(replace(lower(operator), 'ß', 'ss'), 'àáâãäåçèéêëìíîïñòóôõöùúûüýÿāăąćĉċčďēĕėęěĝğġģĥĩīĭįĵķĺļľńņňōŏőŕŗřśŝşšţťũūŭůűųŵŷźżž', 'aaaaaaceeeeiiiinooooouuuuyyaaaccccdeeeeegggghiiiijklllnnnooorrrssssttuuuuuuwyzzz'), '[^[:alnum:]]+', ' ', 'g'))`;
const COLS = "(osm_type, osm_id, name, name_norm, operator, category, category_value, geom, extract_date, source_id, closed_at)";
const SEED = `insert into osm_pois ${COLS}
  select 'node', g, n.v, n.v, case when g % 50 = 0 then (array['Sparkasse KölnBonn', 'Bäckerei Österle', 'H&M', 'Lidl-Markt'])[1 + (g / 50) % 4] end, 'amenity', 'atm',
         st_setsrid(st_makepoint(6 + (g % 997) / 100.0, 47 + (g % 701) / 100.0), 4326)::geography, date '2027-01-01', 'osm', case when g % 7 = 0 then now() end
    from generate_series(1, 30000) g cross join lateral (select case when g % 10 = 0 then 'poi ' || g end v) n`;
const CLEAN = "delete from osm_pois";
const CASES = [
  {
    file: "0471_osm_pois_named_geom_index.sql",
    name: "osm_pois_named_geom",
    def: "CREATE INDEX osm_pois_named_geom ON public.osm_pois USING gist (geom) WHERE ((closed_at IS NULL) AND (name IS NOT NULL))",
    other: "on public.osm_pois using gist (geom) where closed_at is null",
    prepare: `prepare r(float8, float8, float8) as select p.osm_id from osm_pois p where p.closed_at is null and p.name is not null
      and st_dwithin(p.geom, st_setsrid(st_makepoint($1, $2), 4326)::geography, $3) order by p.osm_id`,
    exec: "execute r(10, 50, 20000)",
    count: `select count(*)::int n from osm_pois p where p.closed_at is null and p.name is not null and st_distance(p.geom, st_setsrid(st_makepoint(10, 50), 4326)::geography) <= 20000`,
  },
  {
    file: "0472_osm_pois_operator_index.sql",
    name: "osm_pois_operator_fold_trgm",
    def: `CREATE INDEX osm_pois_operator_fold_trgm ON public.osm_pois USING gin (btrim(regexp_replace(translate(replace(lower(operator), 'ß'::text, 'ss'::text), 'àáâãäåçèéêëìíîïñòóôõöùúûüýÿāăąćĉċčďēĕėęěĝğġģĥĩīĭįĵķĺļľńņňōŏőŕŗřśŝşšţťũūŭůűųŵŷźżž'::text, 'aaaaaaceeeeiiiinooooouuuuyyaaaccccdeeeeegggghiiiijklllnnnooorrrssssttuuuuuuwyzzz'::text), '[^[:alnum:]]+'::text, ' '::text, 'g'::text)) gin_trgm_ops) WHERE ((closed_at IS NULL) AND (operator IS NOT NULL))`,
    other: "on public.osm_pois using gin (lower(operator) gin_trgm_ops) where closed_at is null and operator is not null",
    prepare: `prepare r(text) as select p.osm_id from osm_pois p where p.closed_at is null and ${FOLD.replace("operator", "p.operator")} like '%' || $1 || '%' order by p.osm_id`,
    exec: "execute r('sparkasse kolnbonn')",
    count: "select count(*)::int n from osm_pois where closed_at is null and operator = 'Sparkasse KölnBonn'",
  },
] as const;

describe.skipIf(url === undefined)("0471 and 0472 places by name and operator", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "poinamed0471");

  for (const c of CASES) {
    // pg_get_indexdef names a function by the search path in force: read as the migrator does.
    const indexRow = async (): Promise<unknown[]> =>
      (await t.pool.query<Record<string, unknown>>("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = to_regclass($1)", [`public.${c.name}`])).rows;

    it(`${c.name}: VALID, with its definition`, async () => {
      expect(await indexRow()).toEqual([{ def: c.def, valid: true }]);
    });

    it(`${c.name}: its read takes it, custom and generic`, async () => {
      await t.pool.query(SEED);
      const rows = (await t.pool.query<{ n: number }>(c.count)).rows[0]!.n;
      expect(rows).toBeGreaterThan(0);
      await takesItsIndex(t, {
        seed: async () => {
          await t.pool.query("vacuum analyze osm_pois");
        },
        prepare: c.prepare,
        exec: c.exec,
        rows,
        index: new RegExp(`Scan (using|on) ${c.name}`),
        seq: /Seq Scan on osm_pois/,
        drop: `drop index public.${c.name}`,
        clean: CLEAN,
      });
    }, 300_000);

    it(`${c.name}: with another definition, or INVALID with its own, it is built again`, async () => {
      await reapplyRebuildsAnother(t, service(), c.file, { index: c.name, other: `create index ${c.name} ${c.other}`, indexRow, def: c.def });
    });

    it(`${c.name}: run again keeps it, outside a transaction; an INVALID index of its name is built again`, async () => {
      await reapplyKeepsAndRebuildsInvalid(t, service(), c.file, {
        index: c.name,
        table: "osm_pois",
        plant: `insert into osm_pois ${COLS} values ('node', 9000000471, null, null, 'boom', 'amenity', 'atm', st_setsrid(st_makepoint(10, 50), 4326)::geography, date '2027-01-01', 'osm', null)`,
        failsOn: "operator = 'boom'",
        unplant: CLEAN,
        indexRow,
        def: c.def,
      });
    });
  }

  it("the operators are searched in the form of a name", async () => {
    const said = ["Sparkasse KölnBonn", "Bäckerei Österle", "H&M", "Lidl-Markt", "Straßenmeisterei Łódź"];
    const got = (await t.pool.query<{ f: string }>(`select ${FOLD} f from unnest($1::text[]) with ordinality u(operator, n) order by n`, [said])).rows.map((r) => r.f);
    expect(got).toEqual(["sparkasse kolnbonn", "backerei osterle", "h m", "lidl markt", "strassenmeisterei łodz"]);
  });
});
