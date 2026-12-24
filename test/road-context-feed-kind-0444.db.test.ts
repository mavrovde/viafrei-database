/**
 * 0444: road_context_features_feed_kind_open, a B-tree on road_context_features (source_feed, kind) of the open rows, in
 * the place of road_context_features_feed_open, which had source_feed alone (viafrei-api #566).
 *
 *  - the new index exists, VALID, with its definition, and the old one is gone;
 *  - the register's read of the kinds each source has open rows of takes it under the custom and the generic plan, with no
 *    sequential read, and answers the pairs it answers without it: not the closed row's, not another kind's;
 *  - a loader's read of one source's open rows takes it as it took the old one;
 *  - a restatement of a row (last_seen_at) stays a heap-only update;
 *  - a run that broke off in the build or in the drop is finished by the next one;
 *  - a database that holds the old index gets the new one and loses the old; the file run again is a no-op that applies
 *    outside a transaction; an INVALID index of its name, or one of another definition, is built again.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { indexRowsOf, migratedSuite, noSnapshotMisses, reapply, reapplyKeepsAndRebuildsInvalid, takesItsIndex } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0444 road context by source and kind", "0444");

const FILE = "0444_road_context_feed_kind_index.sql";
const NEW = "road_context_features_feed_kind_open";
const OLD = "road_context_features_feed_open";
const DEF = `CREATE INDEX ${NEW} ON public.road_context_features USING btree (source_feed, kind) WHERE (closed_at IS NULL)`;
const OLD_DDL = `create index ${OLD} on public.road_context_features (source_feed) where closed_at is null`;

/** viafrei-api's register: the kinds of places each source has open rows of. */
const KINDS = `select distinct source_feed, kind from road_context_features
   where closed_at is null and kind in ('border_crossing', 'motorway_detour') order by 1, 2`;
/** A loader's read of what one source has open. */
const OPEN = "select count(*)::int n from road_context_features where source_feed = $1 and closed_at is null";

const COLS = "(source_feed, source_publisher, feature_id, kind, variant, name, props, geom, anchor, content_hash, first_seen_at, last_seen_at, closed_at)";
const row = (feed: string, id: string, kind: string, variant: string, closed: string): string =>
  `select ${feed}, 'test', ${id}, ${kind}, ${variant}, 'x', jsonb_build_object('pad', repeat('x', 400)), p, p, 'h', now(), now(), ${closed}
     from (select 'SRID=4326;POINT(9 50)'::geometry p) q`;
/** 20 000 open rows of twenty sources and one kind; two sources with a kind the register asks for, and one whose only such row is closed. */
const PLANT = `insert into road_context_features ${COLS}
    select r.* from generate_series(1, 20000) g, lateral (${row("'vf0444_' || lpad((g % 20)::text, 2, '0')", "'g' || g", "'bike_pump'", "'plain'", "null::timestamptz")}) r
    union all ${row("'vf0444_03'", "'b1'", "'border_crossing'", "'motorway'", "null")}
    union all ${row("'vf0444_03'", "'b2'", "'border_crossing'", "'federal'", "null")}
    union all ${row("'vf0444_07'", "'d1'", "'motorway_detour'", "'signed'", "null")}
    union all ${row("'vf0444_09'", "'c1'", "'motorway_detour'", "'signed'", "now()")}`;
const CLEAN = "delete from road_context_features where source_feed like 'vf0444%'";
const PAIRS = [
  { source_feed: "vf0444_03", kind: "border_crossing" },
  { source_feed: "vf0444_07", kind: "motorway_detour" },
];

describe.skipIf(url === undefined)("0444 road context by source and kind", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "roadcontext0444");
  const indexRow = async (): Promise<unknown[]> =>
    (await t.pool.query<Record<string, unknown>>("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = to_regclass($1)", [`public.${NEW}`])).rows;
  const both = (): Promise<unknown[]> => indexRowsOf(t, [`public.${NEW}`, `public.${OLD}`]);
  const AT_HEAD = [{ n: `public.${NEW}`, d: DEF, v: true }];

  /** The rows, every page marked all-visible and the statistics taken: what lets a plan read an index alone. */
  const seed = async (): Promise<void> => {
    const xid = (await t.pool.query<{ x: string }>(`with i as (${PLANT} returning 1) select xid(pg_current_xact_id())::text x from i limit 1`)).rows[0]!.x;
    await noSnapshotMisses(t, xid);
    await t.pool.query("vacuum analyze road_context_features");
  };

  it("holds the new index VALID with its definition, and the old one is gone", async () => {
    expect(await both()).toEqual(AT_HEAD);
  });

  it("the register's read of the kinds takes it alone under the custom and the generic plan, and answers the open pairs", async () => {
    await takesItsIndex(t, {
      seed: async () => {
        await seed();
        expect((await t.pool.query(KINDS)).rows).toEqual(PAIRS);
      },
      prepare: `prepare r as ${KINDS}`,
      exec: "execute r",
      rows: 2,
      index: /Index Only Scan using road_context_features_feed_kind_open/,
      seq: /Seq Scan on road_context_features/,
      drop: `drop index public.${NEW}`,
      clean: CLEAN,
      without: /Seq Scan on road_context_features/,
    });
  }, 300_000);

  it("a loader's read of one source's open rows takes it, and counts no closed row", async () => {
    await takesItsIndex(t, {
      seed: async () => {
        await seed();
        expect((await t.pool.query(OPEN, ["vf0444_09"])).rows).toEqual([{ n: 1000 }]);
      },
      prepare: `prepare r(text) as ${OPEN}`,
      exec: "execute r('vf0444_09')",
      rows: 1,
      index: /(using|on) road_context_features_feed_kind_open/,
      seq: /Seq Scan on road_context_features/,
      drop: `drop index public.${NEW}`,
      clean: CLEAN,
    });
  }, 300_000);

  it("a restatement of a row stays heap-only", async () => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query(`insert into road_context_features ${COLS} ${row("'vf0444'", "'one'", "'bike_pump'", "'plain'", "null::timestamptz")}`);
      await c.query("update road_context_features set kind = 'bike_pump', last_seen_at = now() + interval '1 minute' where source_feed = 'vf0444'");
      const { rows } = await c.query(
        "select pg_stat_get_xact_tuples_updated(c.oid)::int upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::int hot from pg_class c where c.oid = 'public.road_context_features'::regclass",
      );
      expect(rows).toEqual([{ upd: 1, hot: 1 }]);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("a database that holds the old index gets the new one and loses the old", async () => {
    await t.pool.query(`drop index public.${NEW}`);
    await t.pool.query(OLD_DDL);
    await reapply(t, service(), FILE);
    expect(await both()).toEqual(AT_HEAD);
  });

  it("a run that broke off is finished by the next one: an INVALID new index beside the old one, or the old one INVALID", async () => {
    const invalid = (name: string): Promise<unknown> => t.pool.query("update pg_index set indisvalid = false where indexrelid = $1::regclass", [`public.${name}`]);
    // during the build: the ledger has no row of the file, the old index still serves
    await t.pool.query(OLD_DDL);
    await invalid(NEW);
    await reapply(t, service(), FILE);
    expect(await both()).toEqual(AT_HEAD);
    // during the drop: the new index is whole
    await t.pool.query(OLD_DDL);
    await invalid(OLD);
    await reapply(t, service(), FILE);
    expect(await both()).toEqual(AT_HEAD);
  });

  it("an index of its name with another definition is built again", async () => {
    await t.pool.query(`drop index public.${NEW}`);
    await t.pool.query(`create index ${NEW} on public.road_context_features (source_feed)`);
    await reapply(t, service(), FILE);
    expect(await both()).toEqual(AT_HEAD);
  });

  it("an INVALID index of exactly its definition is not kept", async () => {
    const oid = async (): Promise<number> => (await t.pool.query<{ o: number }>("select $1::regclass::oid o", [`public.${NEW}`])).rows[0]!.o;
    const before = await oid();
    await t.pool.query("update pg_index set indisvalid = false where indexrelid = $1::regclass", [`public.${NEW}`]);
    await reapply(t, service(), FILE);
    expect(await oid()).not.toBe(before);
    expect(await both()).toEqual(AT_HEAD);
  });

  it("run again keeps it, outside a transaction; an INVALID index of its name is built again", async () => {
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: NEW,
      table: "road_context_features",
      plant: `insert into road_context_features ${COLS} ${row("'vf0444'", "'boom'", "'bike_pump'", "'plain'", "null::timestamptz")}`,
      failsOn: "feature_id = 'boom'",
      unplant: CLEAN,
      indexRow,
      def: DEF,
    });
  });
});
