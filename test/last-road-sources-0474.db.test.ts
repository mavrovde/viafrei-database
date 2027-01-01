/**
 * 0474: what the last lists of road messages need before the ingestor can read them.
 *
 *  - the ingestor writes and deletes pairs of works whose two rows are of its own feeds, under a source of its own, and no
 *    other pair; it changes none; a pair whose rows are gone may go; it can lock the table against a second writer;
 *  - every reader reads every pair, at the plan it had before, and the platform writes as before;
 *  - routing_bab and autobahn, for display to a person alone, may have rows of public.road_events; any other such
 *    source may not, and neither may these two once their facts hold them back;
 *  - the file applied again changes nothing, and its way back leaves what was there.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { rerunIsNoop } from "./domain-db.js";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";
import { changed, factsOf, HELD, registeredSource, type Json } from "./source-facts-fixture.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0474 last road sources", "0474");

const NAME = "0474_last_road_sources.sql";
const FILE = readFileSync(join(REPO, "db", "migrations", NAME), "utf8");
const ORIGIN = "vf0474_origin";
const TWIN = "vf0474_twin";
const PLATFORM = "vf0474_platform";
const CONSUMER_ROW = "vf0474_licence";
const DISPLAY_ONLY: Readonly<Record<string, Json>> = { "licence.id": CONSUMER_ROW, "licence.use_classes": ["consumer"] };
const TWINS = "public.road_event_twins";

const EVENT = (feed: string, id: number): string =>
  `insert into public.road_events (id, feed_key, source_feed, source_id, publication_id, version, payload, geom) overriding system value
     values (${String(id)}, '${feed}', '${feed}', 'vf0474_list', 'p${String(id)}', 1, '{}', 'SRID=4326;POINT(9 50)')`;
const PAIR = (twin: number, origin: number): string => `insert into ${TWINS} (twin_id, origin_id, rule, score) values (${String(twin)}, ${String(origin)}, 'asb_node', 2)`;
const UNPAIR = (twin: number): string => `delete from ${TWINS} where twin_id = ${String(twin)} returning twin_id::int t`;
const DENIED = { code: "42501" };

describe.skipIf(url === undefined)("0474 last road sources", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "roads0474");
  const q = async <T>(c: pg.PoolClient | pg.Pool, sql: string, p: unknown[] = []): Promise<T[]> => (await c.query(sql, p)).rows as T[];

  /** Runs one statement as `role` under `source`, inside a savepoint kept only when it succeeds. */
  const as = async (c: pg.PoolClient, role: string, source: string, sql: string, p: unknown[] = []): Promise<unknown[]> => {
    await c.query("savepoint s");
    try {
      await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      await c.query(`set local role ${role}`);
      const r = await c.query<Record<string, unknown>>(sql, p);
      await c.query("reset role");
      return r.rows;
    } catch (e) {
      await c.query("rollback to savepoint s");
      throw e;
    }
  };
  const mine = (c: pg.PoolClient, sql: string, source = TWIN): Promise<unknown[]> => as(c, "viafrei_ingestor", source, sql);
  const register = (c: pg.PoolClient, id: string, changes: Readonly<Record<string, Json>> = {}): Promise<unknown[]> =>
    as(c, "viafrei_ingestor", id, "select ingestor.register_source($1::jsonb)", [JSON.stringify(changed(factsOf(id), changes))]);

  /** Two lists of the ingestor (rows 1, 2 and 11, 12) and one of the platform (21, 22), in a transaction rolled back after. */
  const planted = (fn: (c: pg.PoolClient) => Promise<void>): Promise<void> =>
    t.planted(async (c) => {
      await c.query("insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ($1, 't', 'T', 'x', 'platform')", [PLATFORM]);
      for (const [feed, from] of [[ORIGIN, 1], [TWIN, 11], [PLATFORM, 21]] as const) {
        if (feed !== PLATFORM) {
          await registeredSource(c, feed);
          await register(c, feed);
        }
        for (const id of [from, from + 1]) await c.query(EVENT(feed, id));
      }
      await fn(c);
    });

  it("the ingestor pairs rows of its own feeds, from the run of either, and ends such a pair", async () => {
    await planted(async (c) => {
      await mine(c, `lock table ${TWINS} in share row exclusive mode`);
      await mine(c, PAIR(11, 1));
      await mine(c, PAIR(12, 2), ORIGIN);
      expect(await mine(c, UNPAIR(11), ORIGIN)).toEqual([{ t: 11 }]);
      expect(await mine(c, UNPAIR(12))).toEqual([{ t: 12 }]);
    });
  });

  it("it writes no pair with a row of the platform's, with no row, or without a source of its own", async () => {
    await planted(async (c) => {
      for (const [twin, origin] of [[21, 1], [11, 21], [21, 22], [99, 1], [11, 99]] as const) await expect(mine(c, PAIR(twin, origin)), `${String(twin)}-${String(origin)}`).rejects.toMatchObject(DENIED);
      for (const source of ["", PLATFORM, "vf0474_unknown"]) await expect(mine(c, PAIR(11, 1), source), source).rejects.toMatchObject(DENIED);
      await mine(c, PAIR(11, 1));
      await expect(mine(c, `update ${TWINS} set score = 3`)).rejects.toMatchObject(DENIED);
      await expect(mine(c, `truncate ${TWINS}`)).rejects.toMatchObject(DENIED);
    });
  });

  it("it deletes no pair with a row of the platform's, none without a source of its own, and one whose rows are gone", async () => {
    await planted(async (c) => {
      for (const sql of [PAIR(21, 1), PAIR(11, 22), PAIR(98, 99), PAIR(12, 2)]) await c.query(sql);
      expect(await mine(c, UNPAIR(12), PLATFORM)).toEqual([]);
      expect(await mine(c, `with gone as (delete from ${TWINS} returning twin_id) select twin_id::int t from gone order by 1`)).toEqual([{ t: 12 }, { t: 98 }]);
      // a list given back to the platform takes its pairs with it
      await c.query(PAIR(12, 2));
      await c.query("select ingestor.give_feed($1, 'platform')", [ORIGIN]);
      expect(await mine(c, UNPAIR(12))).toEqual([]);
      await expect(mine(c, PAIR(98, 2))).rejects.toMatchObject(DENIED);
    });
  });

  it("every reader reads every pair, and its plan is the one without row-level security", async () => {
    await planted(async (c) => {
      for (const sql of [PAIR(21, 1), PAIR(98, 99)]) await c.query(sql);
      const plan = async (role: string): Promise<unknown[]> => as(c, role, "", `explain (costs off) select origin_id from ${TWINS} where twin_id = 21`);
      const secured: unknown[][] = [];
      for (const role of ["api_reader", "viafrei_mcp", "viafrei_ingestor"]) {
        expect(await as(c, role, "", `select twin_id::int t from ${TWINS} order by 1`), role).toEqual([{ t: 21 }, { t: 98 }]);
        secured.push(await plan(role));
      }
      await c.query(`alter table ${TWINS} disable row level security`);
      const open = await plan("api_reader");
      expect(secured).toEqual([open, open, open]);
    });
  });

  it("row-level security is on and not forced, so the table's owner writes as before", async () => {
    expect(await q(t.pool, "select relrowsecurity rls, relforcerowsecurity forced from pg_class where oid = $1::regclass", [TWINS])).toEqual([{ rls: true, forced: false }]);
  });

  it("the table is described: written with the road events, and no target of a source", async () => {
    expect(await q(t.pool, "select writer, written_with, owner_column, key_columns, unique_columns, not_mapped, rights from ingestor.target_tables where table_name = $1", [TWINS])).toEqual([
      {
        writer: "events",
        written_with: "public.road_events",
        owner_column: null,
        key_columns: ["twin_id"],
        unique_columns: ["twin_id"],
        not_mapped: ["linked_at"],
        rights: { [TWINS]: ["select", "insert", "delete"], "public.road_events": ["select"] },
      },
    ]);
  });

  it("routing_bab and autobahn may have rows for display alone, no other new source may, and no fact that holds them back is passed over", async () => {
    await planted(async (c) => {
      await c.query(
        `insert into public.source_register (source_id, attribution_text, source_url, licence_label, share_alike, share_alike_database, use_classes, no_redistribution, consumer_answers_only, register_version)
         values ('${CONSUMER_ROW}', 'Test', 'https://example.org', 'test', false, false, '{consumer}', false, false, '2027-01-01')`,
      );
      expect(await q(c, "select readers_ask_rule r from ingestor.target_tables where table_name = 'public.road_events'")).toEqual([{ r: false }]);
      await register(c, TWIN, DISPLAY_ONLY);
      await expect(mine(c, EVENT(TWIN, 31))).rejects.toMatchObject({ ...DENIED, message: expect.stringContaining("ingestor.guard_shown") as string });
      let id = 40;
      for (const feed of ["routing_bab", "autobahn"]) {
        await c.query("insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ($1, 't', 'T', 'x', 'platform') on conflict (feed_key) do nothing", [feed]);
        await registeredSource(c, feed);
        // the platform's until it is taken
        await expect(mine(c, EVENT(feed, ++id), feed), feed).rejects.toMatchObject(DENIED);
        await c.query("select ingestor.take_feed($1, $1)", [feed]);
        await register(c, feed, DISPLAY_ONLY);
        await mine(c, EVENT(feed, id), feed);
        for (const [what, changes] of HELD) {
          await register(c, feed, { ...DISPLAY_ONLY, ...changes });
          await expect(mine(c, EVENT(feed, ++id), feed), `${feed}: ${what}`).rejects.toMatchObject({ ...DENIED, message: expect.stringContaining("ingestor.guard_shown") as string });
        }
      }
    });
  });

  const STATE = `select c.relacl::text, c.relrowsecurity, (select array_agg(p.polname || pg_get_expr(coalesce(p.polqual, p.polwithcheck), p.polrelid) order by p.polname) from pg_policy p where p.polrelid = c.oid) policies,
      (select known_feeds from ingestor.target_tables where table_name = 'public.road_events') known, (select count(*)::int from ingestor.target_tables) tables
    from pg_class c where c.oid = '${TWINS}'::regclass`;

  it("a reader waits behind the change for 200 ms at most", async () => {
    await t.planted(async (c) => {
      await c.query(FILE);
      expect((await c.query("select current_setting('lock_timeout') l")).rows).toEqual([{ l: "200ms" }]);
    });
  });

  it("applied again, changes nothing, and keeps the feeds the list had", async () => {
    await rerunIsNoop(t, NAME, STATE);
    await t.planted(async (c) => {
      await c.query("update ingestor.target_tables set known_feeds = '{zz_list,autobahn,aa_list}' where table_name = 'public.road_events'");
      await c.query(FILE);
      expect(await q(c, "select known_feeds k from ingestor.target_tables where table_name = 'public.road_events'")).toEqual([{ k: ["aa_list", "autobahn", "routing_bab", "zz_list"] }]);
    });
  });

  it("its way back leaves the table as it was, and the file applies again after it", async () => {
    const back = /^-- rollback:[\s\S]*?begin;([\s\S]*?)--\s+commit;/m.exec(FILE)?.[1]?.replace(/^--/gm, "") ?? "";
    await t.planted(async (c) => {
      const before = await q(c, STATE);
      await c.query(back);
      expect(await q(c, "select relrowsecurity r, has_table_privilege('viafrei_ingestor', oid, 'select, insert, update, delete') h, (select count(*)::int from pg_policy where polrelid = k.oid) n from pg_class k where oid = $1::regclass", [TWINS])).toEqual([{ r: false, h: false, n: 0 }]);
      expect(await q(c, `select known_feeds && '{autobahn,routing_bab}' k, exists (select from ingestor.target_tables where table_name = '${TWINS}') e from ingestor.target_tables where table_name = 'public.road_events'`)).toEqual([{ k: false, e: false }]);
      await c.query(FILE);
      const after = await q(c, STATE);
      expect(after).toEqual(before);
    });
  });
});
