/**
 * 0454: lorry_city_road_open, a B-tree on lorry_city (road) of the open rows that name a road (viafrei-api #581).
 *
 *  - the index exists, VALID, with its definition;
 *  - viafrei-api's read of the open rules on one road (the union of the long-lorry network and the city rules, the road asked
 *    outside it) takes it and the network's own index, under the custom and the generic plan, with no sequential read of
 *    either table, and leaves out a closed rule;
 *  - an INVALID index of its name, or one of another definition, is built again; the file run again is a no-op outside a transaction.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { migratedSuite, noSnapshotMisses, reapply, reapplyKeepsAndRebuildsInvalid, takesItsIndex } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0454 lorry rules by road", "0454");

const FILE = "0454_lorry_city_road_index.sql";
const NAME = "lorry_city_road_open";
const DEF = `CREATE INDEX ${NAME} ON public.lorry_city USING btree (road) WHERE ((closed_at IS NULL) AND (road IS NOT NULL))`;
const COLS = "(source_feed, feature_key, layer, kind, road, geom, first_seen_at, closed_at, source_publisher)";
const row = (key: string, road: string, closed: string): string =>
  `select 'lorry_koeln_beschraenkungen', ${key}, 'restriction', 'height', ${road}, 'SRID=4326;POINT(7 51)'::geography, now(), ${closed}, 'test'`;
const CLEAN = "delete from lorry_city; delete from lorry_long_network";
/** viafrei-api 2.30.0, api_lorry_rules without a point (internal/adapters/store/lorry.go): $1 the road, $2 the layer asked, $3 a longitude (none here), $4 the limit. */
const READ = `select r.rule_id, r.layer, r.road, r.geom from (
  select r.rule_id, r.layer, r.kind, r.sign, r.value, r.unit, r.published_text, r.road, r.street, r.municipality, r.direction,
         r.exceptions, r.times, r.days, r.category, r.network_state, r.version_date, r.geom, r.source_feed
  from (
    select 'long:' || l.id rule_id, l.layer, null::text kind, null::text sign, null::numeric value, null::text unit, null::text published_text,
           l.road, null::text street, null::text municipality, l.direction, '{}'::text[] exceptions, null::text times, null::text days,
           null::text category, l.network_state, l.version_date, l.geom, l.source_feed
    from lorry_long_network_live l
    union all
    select 'city:' || v.id, v.layer, v.kind, v.sign, v.value, v.unit, v.published_text, v.road, v.street, null, v.direction, v.exceptions,
           v.times, v.days, v.category, null, v.version_date, v.geom, v.source_feed
    from lorry_city_live v) r
  where (select $3::float8) is null and r.road = (select $1::text)) r
where r.source_feed = any (array['lorry_koeln_beschraenkungen', 'lorry_bast_langlkw'])
  and (case when (select $2::text) = 'long_lorry' then r.layer = 'long_lorry' else r.layer <> 'long_lorry' end)
order by r.rule_id limit (select $4::int)`;

describe.skipIf(url === undefined)("0454 lorry rules by road", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "lorryroad0454");
  const indexRow = async (): Promise<unknown[]> =>
    (await t.pool.query<Record<string, unknown>>("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = to_regclass($1)", [`public.${NAME}`])).rows;
  const AT_HEAD = [{ def: DEF, valid: true }];

  it("holds the index VALID with its definition", async () => {
    expect(await indexRow()).toEqual(AT_HEAD);
  });

  it("the API's read of the rules on one road takes it, custom and generic, and reads neither table whole", async () => {
    await takesItsIndex(t, {
      seed: async () => {
        // The live tables' size: 13 498 open city rows, 922 of them on 40 roads, one closed rule, and 7396 rows of the network on 828 roads.
        const c = await t.pool.connect();
        let xid = "";
        try {
          await c.query("begin");
          await c.query("set local session_replication_role = replica");
          xid = (
            await c.query<{ x: string }>(
              `with i as (insert into lorry_city ${COLS} ${row("'r' || g", "case when g <= 922 then 'A' || g % 40 end", "null::timestamptz")} from generate_series(1, 13498) g
                 union all ${row("'closed'", "'A7'", "now()")} returning 1) select xid(pg_current_xact_id())::text x from i limit 1`,
            )
          ).rows[0]!.x;
          await c.query(
            `insert into lorry_long_network (source_feed, feature_key, layer, road, geom, first_seen_at, source_publisher)
             select 'lorry_bast_langlkw', 'n' || g, 'long_lorry', case when g <= 7244 then 'A' || g % 828 end, 'SRID=4326;LINESTRING(7 51, 7.1 51)'::geography, now(), 'test' from generate_series(1, 7396) g`,
          );
          await c.query("commit");
        } finally {
          c.release();
        }
        await noSnapshotMisses(t, xid);
        await t.pool.query("vacuum analyze lorry_city, lorry_long_network");
      },
      prepare: `prepare r(text, text, float8, int) as ${READ}`,
      exec: "execute r('A7', 'other', null, 200)",
      rows: 23,
      index: new RegExp(`Scan (using|on) lorry_long_network_road_open[^]*Scan (using|on) ${NAME}`),
      seq: /Seq Scan on lorry_/,
      drop: `drop index public.${NAME}`,
      clean: CLEAN,
      without: /Seq Scan on lorry_city/,
    });
  }, 300_000);

  it("an index of its name with another definition, or INVALID with its own, is built again", async () => {
    await t.pool.query(`drop index public.${NAME}`);
    await t.pool.query(`create index ${NAME} on public.lorry_city (road)`);
    await reapply(t, service(), FILE);
    expect(await indexRow()).toEqual(AT_HEAD);
    await t.pool.query("update pg_index set indisvalid = false where indexrelid = $1::regclass", [`public.${NAME}`]);
    await reapply(t, service(), FILE);
    expect(await indexRow()).toEqual(AT_HEAD);
  });

  it("run again keeps it, outside a transaction; an INVALID index of its name is built again", async () => {
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: NAME,
      table: "lorry_city",
      plant: `insert into lorry_city ${COLS} ${row("'boom'", "'A1'", "null::timestamptz")}`,
      failsOn: "feature_key = 'boom'",
      unplant: CLEAN,
      indexRow,
      def: DEF,
    });
  });
});
