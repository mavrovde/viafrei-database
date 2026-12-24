/**
 * 0448: station_accessibility_source_feed, a B-tree on station_accessibility (source_feed) (viafrei-api #566).
 *
 *  - the index exists, VALID, with its definition;
 *  - the API register's read of the sources that have rows here takes it alone, under the custom and the generic plan,
 *    with no sequential read of the table, and names the registered sources that have a row, a closed one too;
 *  - a restatement of a row (last_seen_at) stays a heap-only update;
 *  - the file run again is a no-op that applies outside a transaction; an INVALID index of its name, or one of another
 *    definition, is built again.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { migratedSuite, noSnapshotMisses, reapply, reapplyKeepsAndRebuildsInvalid, takesItsIndex } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0448 station accessibility by source", "0448");

const FILE = "0448_station_accessibility_source_index.sql";
const NAME = "station_accessibility_source_feed";
const DEF = `CREATE INDEX ${NAME} ON public.station_accessibility USING btree (source_feed)`;
/** viafrei-api's register, api_register_rows_station_accessibility (internal/adapters/store/row_kinds.go). */
const REGISTER = `select s.source_ref, k.kind from contract_sources s cross join lateral (select 'platform'::text where s.source_ref in (select r.source_feed from station_accessibility r)) k(kind)`;
const COLS = "(element_id, element_kind, stop_place_id, has_assessment, extras, first_seen_at, last_seen_at, closed_at, source_feed, source_publisher)";
const row = (id: string, feed: string, closed: string): string => `select ${id}, 'quay', 'p', false, jsonb_build_object('pad', repeat('x', 500)), now(), now(), ${closed}, ${feed}, 'test'`;
const CLEAN = "delete from station_accessibility";

describe.skipIf(url === undefined)("0448 station accessibility by source", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "stationaccess0448");
  const indexRow = async (): Promise<unknown[]> =>
    (await t.pool.query<Record<string, unknown>>("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = to_regclass($1)", [`public.${NAME}`])).rows;
  const AT_HEAD = [{ def: DEF, valid: true }];

  it("holds the index VALID with its definition", async () => {
    expect(await indexRow()).toEqual(AT_HEAD);
  });

  it("the register's read of the sources takes it alone, custom and generic, and never the table", async () => {
    const [one, two] = (await t.pool.query<{ r: string }>("select source_ref r from contract_sources group by 1 having count(*) = 1 order by 1 limit 2")).rows.map((x) => x.r);
    await takesItsIndex(t, {
      seed: async () => {
        // The live table's size: 28 600 rows of one source, and one closed row of another.
        const c = await t.pool.connect();
        let xid = "";
        try {
          await c.query("begin");
          // The table takes the rows of its known source alone, so these are planted past its trigger.
          await c.query("set local session_replication_role = replica");
          xid = (
            await c.query<{ x: string }>(
              `with i as (insert into station_accessibility ${COLS} ${row("'q' || g", "$1::text", "null::timestamptz")} from generate_series(1, 28600) g union all ${row("'closed'", "$2::text", "now()")} returning 1) select xid(pg_current_xact_id())::text x from i limit 1`,
              [one, two],
            )
          ).rows[0]!.x;
          await c.query("commit");
        } finally {
          c.release();
        }
        await noSnapshotMisses(t, xid);
        await t.pool.query("vacuum analyze station_accessibility");
        expect((await t.pool.query<{ source_ref: string }>(REGISTER)).rows.map((x) => x.source_ref).sort()).toEqual([one, two].sort());
      },
      prepare: `prepare r as ${REGISTER}`,
      exec: "execute r",
      rows: 2,
      index: new RegExp(`Index Only Scan using ${NAME}`),
      seq: /Seq Scan on station_accessibility/,
      drop: `drop index public.${NAME}`,
      clean: CLEAN,
      without: /Seq Scan on station_accessibility/,
    });
  }, 300_000);

  it("a restatement of a row stays heap-only", async () => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query(`insert into station_accessibility ${COLS} ${row("'one'", "'openstation_netex'", "null::timestamptz")}`);
      await c.query("update station_accessibility set source_feed = 'openstation_netex', last_seen_at = now() + interval '1 minute' where element_id = 'one'");
      const { rows } = await c.query(
        "select pg_stat_get_xact_tuples_updated(c.oid)::int upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::int hot from pg_class c where c.oid = 'public.station_accessibility'::regclass",
      );
      expect(rows).toEqual([{ upd: 1, hot: 1 }]);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("an index of its name with another definition, or INVALID with its own, is built again", async () => {
    await t.pool.query(`drop index public.${NAME}`);
    await t.pool.query(`create index ${NAME} on public.station_accessibility (source_feed) where closed_at is null`);
    await reapply(t, service(), FILE);
    expect(await indexRow()).toEqual(AT_HEAD);
    await t.pool.query("update pg_index set indisvalid = false where indexrelid = $1::regclass", [`public.${NAME}`]);
    await reapply(t, service(), FILE);
    expect(await indexRow()).toEqual(AT_HEAD);
  });

  it("run again keeps it, outside a transaction; an INVALID index of its name is built again", async () => {
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: NAME,
      table: "station_accessibility",
      plant: `insert into station_accessibility ${COLS} ${row("'boom'", "'openstation_netex'", "null::timestamptz")}`,
      failsOn: "element_id = 'boom'",
      unplant: CLEAN,
      indexRow,
      def: DEF,
    });
  });
});
