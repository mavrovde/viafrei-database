/**
 * 0436: the states of city street segments take a source no migration names.
 *
 *  - the check of the feeds' names is gone, and the trigger in its place holds the names the check had;
 *  - a new source writes the state of its own segments under facts that show it to everybody, and is refused
 *    without facts and under facts that hold it back or are share-alike;
 *  - it writes no other source's row, no row under another name, and no state for another feed's segment;
 *  - the platform's writer goes on without facts, until facts hold its feed back, and a segment that is no longer
 *    listed loses its status by it;
 *  - what the API reads, the state of the newest pull, is read alike for a feed of today and a new one;
 *  - the row of ingestor.target_tables says the rights the ingestor has; a run of the file again changes nothing.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";
import { changed, factsOf, HELD, registeredSource, type Facts } from "./source-facts-fixture.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0436 city traffic state", "0436");

const ID = "vf0436_mine";
const OTHER = "vf0436_other";
const TODAY = ["hh_verkehrslage", "bonn_verkehrslage"] as const;
const FEEDS = [...TODAY, ID, OTHER];
const segmentOf = (feed: string): number => 436 + FEEDS.indexOf(feed);

/** One state of a pull, as the platform's writer and the ingestor's put it in. */
const state = (feed: string, status: string | null = "dicht", segment = segmentOf(feed)): string => {
  const [word, level] = status === null ? ["null", "null"] : [`'${status}'`, "'heavy'"];
  return `insert into public.city_traffic_state as n (segment_id, source_feed, source_publisher, status, level, status_since, last_seen_at)
    values (${String(segment)}, '${feed}', 'test', ${word}, ${level}, now(), now())
    on conflict (segment_id) do update set status_since = case when n.status is distinct from excluded.status then excluded.status_since else n.status_since end,
      status = excluded.status, level = excluded.level, last_seen_at = excluded.last_seen_at, updated_at = now()`;
};
const refused = (guard: string): object => ({ code: "42501", message: expect.stringContaining(`ingestor.${guard}:`) as string });

describe.skipIf(url === undefined)("0436 city traffic state", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "citystate0436");
  const q = async <T>(c: pg.PoolClient | pg.Pool, sql: string, p: unknown[] = []): Promise<T[]> => (await c.query(sql, p)).rows as T[];

  /** Runs one statement as `role` under `source`, inside a savepoint kept only when it succeeds; "none" is the platform, the owner. */
  const as = async (c: pg.PoolClient, role: string, source: string, sql: string, p: unknown[] = []): Promise<void> => {
    await c.query("savepoint s");
    try {
      await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      await c.query(`set local role ${role}`);
      await c.query(sql, p);
      await c.query("reset role");
    } catch (e) {
      await c.query("rollback to savepoint s");
      throw e;
    }
  };
  const mine = (c: pg.PoolClient, sql: string): Promise<void> => as(c, "viafrei_ingestor", ID, sql);
  const register = (c: pg.PoolClient, facts: Facts): Promise<void> => as(c, "viafrei_ingestor", facts["id"] as string, "select ingestor.register_source($1::jsonb)", [JSON.stringify(facts)]);
  /** Two sources of the ingestor, and a segment and a pull of each feed. */
  const planted = (fn: (c: pg.PoolClient) => Promise<void>): Promise<void> =>
    t.planted(async (c) => {
      for (const id of [ID, OTHER]) {
        await registeredSource(c, id);
        await register(c, factsOf(id));
      }
      for (const feed of FEEDS) {
        await c.query(
          `insert into public.city_traffic_segments (id, segment_key, geom, first_seen_at, last_seen_at, source_feed, source_publisher)
             overriding system value values ($1, 's1', 'SRID=4326;LINESTRING(9 50, 9 51)'::geography, now(), now(), $2, 'test')`,
          [segmentOf(feed), feed],
        );
        await c.query("insert into public.city_traffic_pulls (feed_key, observed_at, measured_at, segments, listing) values ($1, now(), now(), 1, 'all')", [feed]);
      }
      await fn(c);
    });
  /** The states a reader takes: those of the newest pull that say something. */
  const read = async (c: pg.PoolClient): Promise<string[]> => {
    await c.query("set local role api_reader");
    const rows = await q<{ x: string }>(
      c,
      `select n.source_feed || ' ' || n.status x from public.city_traffic_state n
         join public.city_traffic_segments s on s.id = n.segment_id and s.source_feed = n.source_feed
         join public.city_traffic_pulls p on p.feed_key = s.source_feed and p.observed_at = n.last_seen_at where n.status is not null order by 1`,
    );
    await c.query("reset role");
    return rows.map((r) => r.x);
  };

  it("no check names a feed any more, and the trigger holds the names it had", async () => {
    expect(await q(t.pool, "select conname from pg_constraint where conrelid = 'public.city_traffic_state'::regclass and contype = 'c' and pg_get_constraintdef(oid) ~ 'source_feed'")).toEqual([]);
    const [shown] = await q<{ d: string }>(t.pool, "select pg_get_triggerdef(oid) d from pg_trigger where tgrelid = 'public.city_traffic_state'::regclass and tgname = 'city_traffic_state_shown'");
    expect([...(shown?.d ?? "").matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()).toEqual([...TODAY].sort());
  });

  it("a new source writes and is read beside the feeds of today, which the platform writes without facts", async () => {
    await planted(async (c) => {
      for (const feed of TODAY) await as(c, "none", feed, state(feed));
      await mine(c, state(ID));
      await mine(c, state(ID, "frei"));
      expect(await read(c)).toEqual(["bonn_verkehrslage dicht", "hh_verkehrslage dicht", `${ID} frei`]);
      // no longer listed: the row stays and says nothing
      for (const feed of TODAY) await as(c, "none", feed, state(feed, null));
      await mine(c, state(ID, null));
      expect(await read(c)).toEqual([]);
      expect(await q(c, "select count(*)::int n from public.city_traffic_state")).toEqual([{ n: 3 }]);
    });
  });

  it("refuses a source without facts, and one its facts hold back or whose licence is share-alike", async () => {
    await planted(async (c) => {
      const shown = refused("guard_shown_kept");
      await expect(as(c, "none", "vf0436_nobody", state(ID).replace(`'${ID}'`, "'vf0436_nobody'"))).rejects.toMatchObject(shown);
      for (const [what, changes] of [...HELD, ["share-alike", { "licence.share_alike": true, "licence.share_alike_database": true }] as const]) {
        await register(c, changed(factsOf(ID), changes));
        await expect(mine(c, state(ID)), what).rejects.toMatchObject(shown);
      }
      await register(c, factsOf(ID));
      await mine(c, state(ID));
      // a feed of today is refused only once its facts hold it back
      const [feed] = TODAY;
      await registeredSource(c, feed);
      await c.query("insert into public.source_facts (source_id, facts, ruling, config_sha256) values ($1, $2::jsonb, '{}', repeat('0', 64))", [feed, JSON.stringify(changed(factsOf(feed), HELD[0]?.[1] ?? {}))]);
      await expect(as(c, "none", feed, state(feed))).rejects.toMatchObject(shown);
    });
  });

  it("the ingestor writes its own rows on its own segments alone", async () => {
    await planted(async (c) => {
      await as(c, "viafrei_ingestor", OTHER, state(OTHER));
      await expect(mine(c, state(OTHER))).rejects.toMatchObject(refused("guard_owner"));
      await expect(mine(c, "update public.city_traffic_state set status = 'frei'")).rejects.toMatchObject(refused("guard_owner"));
      await expect(as(c, "viafrei_ingestor", TODAY[0], state(TODAY[0]))).rejects.toMatchObject(refused("guard_owner"));
      for (const segment of [segmentOf(TODAY[0]), 1]) await expect(mine(c, state(ID, "dicht", segment)), String(segment)).rejects.toMatchObject(refused("guard_segment"));
      await mine(c, state(ID));
      await expect(mine(c, `update public.city_traffic_state set segment_id = ${String(segmentOf(TODAY[0]))} where source_feed = '${ID}'`)).rejects.toMatchObject(refused("guard_segment"));
      await expect(mine(c, "delete from public.city_traffic_state")).rejects.toMatchObject({ code: "42501" });
      expect(await q(c, "select segment_id::int s, source_feed f, status w from public.city_traffic_state order by 1")).toEqual([ID, OTHER].map((f) => ({ s: segmentOf(f), f, w: "dicht" })));
    });
  });

  it("the ingestor has the rights its row of ingestor.target_tables says", async () => {
    const [row] = await q<{ writer: string; owner_column: string; key_columns: string[]; rights: Record<string, string[]> }>(
      t.pool,
      "select writer, owner_column, key_columns, rights from ingestor.target_tables where table_name = 'public.city_traffic_state'",
    );
    expect(row).toMatchObject({ writer: "readings", owner_column: "source_feed", key_columns: ["segment_id"] });
    for (const [table, rights] of Object.entries(row?.rights ?? {})) {
      const held = await q<{ p: string }>(t.pool, "select lower(p) p from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p where has_table_privilege('viafrei_ingestor', $1, p)", [table]);
      expect(held.map((x) => x.p), table).toEqual(expect.arrayContaining(rights));
      if (table === "public.city_traffic_state") expect(held.map((x) => x.p)).toEqual(["select", "insert", "update"]);
    }
  });

  it("applied again, changes nothing", async () => {
    await rerunIsNoop(
      t,
      "0436_city_traffic_state.sql",
      `select 'trigger' k, pg_get_triggerdef(oid) d from pg_trigger where tgrelid = 'public.city_traffic_state'::regclass
       union all select 'check', pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.city_traffic_state'::regclass
       union all select 'rights', relacl::text from pg_class where oid = 'public.city_traffic_state'::regclass
       union all select 'row', to_jsonb(x)::text from ingestor.target_tables x where table_name = 'public.city_traffic_state' order by 1, 2`,
    );
  });
});
