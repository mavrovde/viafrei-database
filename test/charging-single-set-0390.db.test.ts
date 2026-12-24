/**
 * 0389 and 0390: one set of charging tables for both writers.
 *
 *  - 0389: charging_points leaves 40 % of a page free (fillfactor 60), so the load's rewrite of every point stays
 *    heap-only for most rows instead of feeding all nine indexes;
 *  - 0390: viafrei-ingestor writes public.charging_sites, charging_points and charging_point_status for the feeds the
 *    register gives it (charging_feed_register.writer = 'ingestor') and the transaction's viafrei.source_id names, and
 *    nothing else; its status tick keeps the newest-status tables and charging_status_runs as a platform tick does,
 *    through triggers that run as their owner; every reader reads every row, and the API's statements keep their plans
 *    (a constant-true read policy adds no qualifier); the AFIR per-minute and per-session prices have columns of their
 *    own, never negative.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0390 charging single set", "0390");

const REG = "insert into public.charging_feed_register (feed_key, source_id, role, site_rank, stale_after_s, statement_max_age_s, writer) values ";
const SITE = (feed: string, id: string): string =>
  `insert into public.charging_sites (source_feed, site_id, name, geom) values ('${feed}', '${id}', 'Ladepark', st_setsrid(st_makepoint(9, 49), 4326)::geography)`;
const POINT = (feed: string, key: string, site = "s1"): string =>
  `insert into public.charging_points (source_feed, point_key, site_id, evse_id, geom) values ('${feed}', '${key}', '${site}', 'DE*ABC*E${key}', st_setsrid(st_makepoint(9, 49), 4326)::geography)`;
const TICK = (feed: string, evse: string): string =>
  `insert into public.charging_point_status (evse_id, observed_at, source_feed, status, exchange_protocol, raw) values ('${evse}', now(), '${feed}', 'AVAILABLE', 'snapshotPull', '{}')`;

/** The API's reads over the three tables, in the shapes its named statements take. */
const READS = [
  "select s.site_id, s.name from charging_sites s where s.source_feed = 'app1' and s.closed_at is null and st_dwithin(s.geom, st_setsrid(st_makepoint(9, 49), 4326)::geography, 500)",
  "select p.point_key, p.evse_id from charging_points p where p.source_feed = 'app1' and p.site_id = 's1' and p.deleted_at is null",
  "select n.status from charging_point_status_newest n where n.evse_id = 'DE*ABC*Ep1' and n.source_feed = 'app1'",
  "select t.status from charging_point_status t where t.evse_id = 'DE*ABC*Ep1' and t.observed_at > now() - interval '1 hour' order by t.observed_at desc limit 1",
];

describe.skipIf(url === undefined)("0390 charging single set", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "chset0390");

  /** Runs fn as viafrei_ingestor with viafrei.source_id = source, in a transaction rolled back; the register rows planted first. */
  const asIngestor = async <R>(source: string | null, fn: (c: pg.PoolClient) => Promise<R>): Promise<R> =>
    t.planted(async (c) => {
      await c.query(REG + "('ing1', 'ing1', 'site', 90, null, null, 'ingestor'), ('app1', 'app1', 'site', 91, null, null, 'app')");
      await c.query(REG + "('ing1_stat', 'ing1', 'status', null, 600, 600, 'ingestor')");
      await c.query(SITE("app1", "s1"));
      await c.query(POINT("app1", "p1"));
      await c.query("set local role viafrei_ingestor");
      if (source !== null) await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      return fn(c);
    });
  const refused = async (source: string | null, sql: string, code: string): Promise<void> => {
    await expect(asIngestor(source, (c) => c.query(sql)), sql).rejects.toMatchObject({ code });
  };

  it("0389: charging_points keeps 40 % of each page free, beside the vacuum setting it had", async () => {
    const r = await t.pool.query<{ o: string[] }>("select reloptions o from pg_class where oid = 'public.charging_points'::regclass");
    expect([...(r.rows[0]?.o ?? [])].sort()).toEqual(["autovacuum_vacuum_scale_factor=0.02", "fillfactor=60"]);
  });

  it("0389: the load's rewrite of every point of a feed, in one statement, is heap-only for most rows", async () => {
    // 2 000 points about 640 bytes wide (production's average), written after 0389 so their pages hold the fillfactor;
    // then the load's statement sets last_seen_at on every one. At the default fillfactor 100 the pages are full and
    // almost no update stays on its page; at 60 most do.
    const hot = await t.planted(async (c) => {
      await c.query(`insert into charging_sites (source_feed, site_id, geom) select 'hot', 's' || g, st_setsrid(st_makepoint(9, 49), 4326)::geography from generate_series(0, 500) g`);
      await c.query(`insert into charging_points (source_feed, point_key, site_id, evse_id, geom, extras, last_seen_at)
        select 'hot', 'p' || g, 's' || (g / 4), 'DE*HOT*E' || g, st_setsrid(st_makepoint(9, 49), 4326)::geography,
               jsonb_build_object('note', repeat('x', 520)), now() - interval '1 hour'
          from generate_series(1, 2000) g`);
      await c.query("update charging_points set last_seen_at = now() where source_feed = 'hot'");
      const s = await c.query<{ upd: string; hot: string }>(
        "select pg_stat_get_xact_tuples_updated('public.charging_points'::regclass) upd, pg_stat_get_xact_tuples_hot_updated('public.charging_points'::regclass) hot",
      );
      return Number(s.rows[0]!.hot) / Number(s.rows[0]!.upd);
    });
    expect(hot).toBeGreaterThan(0.5);
  });

  it("0390: every register row is the platform's until moved; a writer other than app or ingestor is refused", async () => {
    const r = await t.pool.query<{ d: string; n: string }>(
      "select column_default d, is_nullable n from information_schema.columns where table_schema = 'public' and table_name = 'charging_feed_register' and column_name = 'writer'",
    );
    expect(r.rows).toEqual([{ d: "'app'::text", n: "NO" }]);
    await expect(t.planted((c) => c.query(REG + "('x1', 'x1', 'site', 1, null, null, 'someone')"))).rejects.toMatchObject({
      code: "23514",
      constraint: "charging_feed_register_writer_check",
    });
  });

  it("0390: the AFIR per-minute and per-session prices are numeric(6,3), null by default, never negative", async () => {
    const r = await t.pool.query<{ c: string; ty: string }>(
      `select column_name c, format_type(atttypid, atttypmod) ty from information_schema.columns
         join pg_attribute on attrelid = 'public.charging_points'::regclass and attname = column_name
        where table_schema = 'public' and table_name = 'charging_points' and column_name in ('price_per_minute', 'price_per_session') order by 1`,
    );
    expect(r.rows).toEqual([
      { c: "price_per_minute", ty: "numeric(6,3)" },
      { c: "price_per_session", ty: "numeric(6,3)" },
    ]);
    const kept = await t.planted(async (c) => {
      await c.query(SITE("pz", "s1"));
      await c.query(POINT("pz", "a"));
      await c.query("update charging_points set price_per_minute = 0.100, price_per_session = 0 where source_feed = 'pz'");
      return (await c.query<{ m: string; s: string }>("select price_per_minute::text m, price_per_session::text s from charging_points where source_feed = 'pz'")).rows;
    });
    expect(kept).toEqual([{ m: "0.100", s: "0.000" }]);
    for (const [col, constraint] of [
      ["price_per_minute", "charging_points_price_per_minute_check"],
      ["price_per_session", "charging_points_price_per_session_check"],
    ] as const) {
      await expect(
        t.planted(async (c) => {
          await c.query(SITE("pz", "s1"));
          await c.query(POINT("pz", "a"));
          await c.query(`update charging_points set ${col} = -0.001 where source_feed = 'pz'`);
        }),
      ).rejects.toMatchObject({ code: "23514", constraint });
    }
  });

  it("0390: the ingestor writes a site, a point and a status tick of its own feed, and the tick reaches the newest tables", async () => {
    const got = await asIngestor("ing1", async (c) => {
      await c.query(SITE("ing1", "s9"));
      await c.query(POINT("ing1", "p9", "s9"));
      await c.query("update charging_points set max_power_kw = 150, price_per_kwh = 0.590 where source_feed = 'ing1' and point_key = 'p9'");
      await c.query(
        `insert into charging_sites (source_feed, site_id, name, geom) values ('ing1', 's9', 'Neu', st_setsrid(st_makepoint(9, 49), 4326)::geography)
           on conflict (source_feed, site_id) do update set name = excluded.name`,
      );
      await c.query(TICK("ing1", "DE*ABC*Ep9"));
      await c.query("reset role");
      return {
        site: (await c.query("select name from charging_sites where source_feed = 'ing1'")).rows,
        point: (await c.query("select max_power_kw::text kw from charging_points where source_feed = 'ing1'")).rows,
        newest: (await c.query("select status from charging_point_status_newest where source_feed = 'ing1' and evse_id = 'DE*ABC*Ep9'")).rows,
        runs: (await c.query("select count(*)::int n from charging_status_runs where source_feed = 'ing1'")).rows,
      };
    });
    expect(got).toEqual({ site: [{ name: "Neu" }], point: [{ kw: "150.00" }], newest: [{ status: "AVAILABLE" }], runs: [{ n: 1 }] });
  });

  it("0390: the ingestor writes no row of a platform feed, of another source's feed, or without its source set", async () => {
    // a platform feed, named as its own source: the register says app
    await refused("app1", SITE("app1", "s2"), "42501");
    await refused("app1", POINT("app1", "p2"), "42501");
    await refused("app1", TICK("app1", "DE*ABC*Ep1"), "42501");
    // an existing platform row cannot be taken over by an upsert or an update
    await refused("app1", `${SITE("app1", "s1")} on conflict (source_feed, site_id) do update set name = 'mine'`, "42501");
    const untouched = await asIngestor("app1", async (c) => {
      const u = await c.query("update charging_points set max_power_kw = 1 where source_feed = 'app1'");
      return u.rowCount;
    });
    expect(untouched).toBe(0);
    // its own feed, but the transaction names another source, or none
    await refused("other", SITE("ing1", "s3"), "42501");
    await refused(null, SITE("ing1", "s3"), "42501");
    await refused("ing1_stat", TICK("ing1", "DE*ABC*Ep9"), "42501");
  });

  it("0390: the ingestor neither updates nor deletes a tick, deletes no site or point, and reads the newest tables not at all", async () => {
    await refused("ing1", "update charging_point_status set status = 'x' where source_feed = 'ing1'", "42501");
    await refused("ing1", "delete from charging_point_status where source_feed = 'ing1'", "42501");
    await refused("ing1", "delete from charging_points where source_feed = 'ing1'", "42501");
    await refused("ing1", "delete from charging_sites where source_feed = 'ing1'", "42501");
    await refused("ing1", "insert into charging_point_status_newest (evse_id, observed_at, source_feed) values ('e', now(), 'ing1')", "42501");
    await refused("ing1", "select 1 from charging_status_runs limit 1", "42501");
  });

  it("0390: every reader still reads every row: the read policy filters nothing", async () => {
    const counts = await t.planted(async (c) => {
      await c.query(REG + "('ing1', 'ing1', 'site', 90, null, null, 'ingestor')");
      await c.query(SITE("ing1", "s1"));
      await c.query(SITE("app1", "s1"));
      await c.query(POINT("app1", "p1"));
      await c.query(TICK("app1", "DE*ABC*Ep1"));
      const n = async (): Promise<unknown> =>
        (
          await c.query(
            "select (select count(*) from charging_sites)::int s, (select count(*) from charging_points)::int p, (select count(*) from charging_point_status)::int t",
          )
        ).rows[0];
      const owner = await n();
      const seen: Record<string, unknown> = {};
      for (const role of ["api_reader", "viafrei_ingestor"]) {
        await c.query(`set local role ${role}`);
        seen[role] = await n();
        await c.query("reset role");
      }
      return { owner, seen };
    });
    expect(counts.owner).toEqual({ s: 2, p: 1, t: 1 });
    expect(counts.seen).toEqual({ api_reader: counts.owner, viafrei_ingestor: counts.owner });
  });

  it("0390: api_reader's plans are the plans without row-level security, statement for statement", async () => {
    const plans = await t.planted(async (c) => {
      const explain = async (): Promise<string[]> => {
        await c.query("set local role api_reader");
        const out: string[] = [];
        for (const sql of READS) out.push((await c.query<{ "QUERY PLAN": string }>(`explain (costs off) ${sql}`)).rows.map((x) => x["QUERY PLAN"]).join("\n"));
        await c.query("reset role");
        return out;
      };
      const withRls = await explain();
      for (const table of ["charging_sites", "charging_points", "charging_point_status"]) await c.query(`alter table public.${table} disable row level security`);
      return { withRls, without: await explain() };
    });
    expect(plans.withRls).toEqual(plans.without);
    expect(plans.withRls.join("\n")).not.toMatch(/SubPlan|Filter: true/);
  });

  it("0390: row-level security is on and not forced on the three tables, so the owner's loads write as before", async () => {
    const r = await t.pool.query<{ t: string; rls: boolean; forced: boolean }>(
      `select relname t, relrowsecurity rls, relforcerowsecurity forced from pg_class
        where oid in ('public.charging_sites'::regclass, 'public.charging_points'::regclass, 'public.charging_point_status'::regclass) order by 1`,
    );
    expect(r.rows).toEqual([
      { t: "charging_point_status", rls: true, forced: false },
      { t: "charging_points", rls: true, forced: false },
      { t: "charging_sites", rls: true, forced: false },
    ]);
    const p = await t.pool.query<{ p: string }>(
      `select tablename || ':' || policyname || ':' || cmd || ':' || array_to_string(roles, ',') p from pg_policies
        where schemaname = 'public' and tablename in ('charging_sites', 'charging_points', 'charging_point_status') order by 1`,
    );
    expect(p.rows.map((x) => x.p)).toEqual([
      "charging_point_status:charging_point_status_ingestor_insert:INSERT:viafrei_ingestor",
      "charging_point_status:charging_point_status_ingestor_mark:UPDATE:viafrei_ingestor",
      "charging_point_status:charging_point_status_read:SELECT:public",
      "charging_points:charging_points_ingestor_insert:INSERT:viafrei_ingestor",
      "charging_points:charging_points_ingestor_update:UPDATE:viafrei_ingestor",
      "charging_points:charging_points_read:SELECT:public",
      "charging_sites:charging_sites_ingestor_insert:INSERT:viafrei_ingestor",
      "charging_sites:charging_sites_ingestor_update:UPDATE:viafrei_ingestor",
      "charging_sites:charging_sites_read:SELECT:public",
    ]);
  });
});
