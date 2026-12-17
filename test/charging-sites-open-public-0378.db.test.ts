/**
 * 0378: charging_sites_open_public, a B-tree on charging_sites (source_feed, site_id) of the sites a public answer
 * counts (the API's national energy read).
 *
 *  - the index exists, VALID, with its definition;
 *  - the read's two per-feed counts of sites (the feed's public sites, and the same sites as the semi-join of its
 *    point count) read the index alone, with no heap fetch on an all-visible heap, under the custom and the generic
 *    plan; with the index dropped the same text reads charging_sites_pkey (the control that shows the test tells the
 *    two apart);
 *  - the read counts the sites and points a hand count over the planted rows gives: closed, retracted, confidential
 *    and private sites left out, and the points at them;
 *  - an update of last_seen_at stays a heap-only update;
 *  - the file run again keeps the index and applies outside a transaction; an INVALID index of its name is built
 *    again.
 *
 * random_page_cost is production's (1.1); the migration's header holds the production measurement.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite, noSnapshotMisses, reapplyKeepsAndRebuildsInvalid } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0378 charging sites open public", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0378 test did not run");
    });
  });
}

const FILE = "0378_charging_sites_open_public.sql";
const DEF =
  "CREATE INDEX charging_sites_open_public ON public.charging_sites USING btree (source_feed, site_id) WHERE ((deleted_at IS NULL) AND (closed_at IS NULL) AND (COALESCE(confidentiality, 'noRestriction'::text) = 'noRestriction'::text) AND (NOT COALESCE(access_private, false)) AND (geom IS NOT NULL))";

/** The site conditions of the read, as the API sends them. */
const OPEN = (c: string): string =>
  `${c}.deleted_at is null and ${c}.geom is not null and ${c}.closed_at is null and coalesce(${c}.confidentiality, 'noRestriction') = 'noRestriction' and not coalesce(${c}.access_private, false)`;

/** The charging part of the API's national energy read: per feed asked, its public sites and the public points at them. */
const ENERGY = `with rules as materialized (select distinct f as feed from unnest(((select $1::text[])::text[])::text[]) f)
select 'charging', r.feed, null, r.feed, x.n, x.m, null, null
from rules r
cross join lateral (
  select count(*)::int as n,
         (select count(*) from charging_points p
           where p.source_feed = r.feed and p.deleted_at is null and p.site_id is not null
             and coalesce(p.confidentiality, 'noRestriction') = 'noRestriction'
             and (p.evse_id is not null or p.point_key is not null)
             and p.site_id in (select c.site_id from charging_sites c
                                where c.source_feed = r.feed and ${OPEN("c")}))::int as m
  from charging_sites c
  where c.source_feed = r.feed and ${OPEN("c")}) x
where x.n > 0 and r.feed = any(((select $1::text[])::text[]))
order by 1, 2, 4`;

const FEEDS = ["f0", "f1", "f2", "f3"];

describe.skipIf(url === undefined)("0378 charging sites open public", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "chopen0378");
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> => (await t.pool.query<T & Record<string, unknown>>(sql, args)).rows;
  const indexRow = async (): Promise<unknown[]> =>
    q("select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = to_regclass('public.charging_sites_open_public')");

  it("holds charging_sites_open_public VALID with its definition", async () => {
    expect(await indexRow()).toEqual([{ def: DEF, valid: true }]);
  });

  it("counts the sites from it alone, custom and generic plan, with the hand count's rows; without it the same text reads the primary key", async () => {
    // 4 feeds of 6 000 sites each, rows about 700 bytes wide as on production; every 11th closed, every 13th
    // retracted, every 17th confidential, every 19th private by name. Two points per site, every 7th retracted.
    await t.pool.query(`insert into charging_sites (source_feed, site_id, name, street, geom, closed_at, deleted_at, confidentiality)
      select 'f' || (g % 4), 's' || g, case when g % 19 = 0 then 'Privatparkplatz' else 'Ladepunkt ' || g end, repeat('x', 600),
             st_setsrid(st_makepoint(9 + (g % 100) / 100.0, 49), 4326)::geography,
             case when g % 11 = 0 then now() end, case when g % 13 = 0 then now() end, case when g % 17 = 0 then 'restricted' end
        from generate_series(1, 24000) g`);
    const xid = (
      await t.pool.query<{ x: string }>(`with i as (insert into charging_points (source_feed, point_key, evse_id, site_id, geom, deleted_at)
        select 'f' || (g / 2 % 4), 'p' || g, case when g % 5 > 0 then 'e' || g end, 's' || (g / 2), st_setsrid(st_makepoint(9, 49), 4326)::geography,
               case when g % 7 = 0 then now() end
          from generate_series(2, 48001) g
        returning 1) select xid(pg_current_xact_id())::text x from i limit 1`)
    ).rows[0]!.x;
    await noSnapshotMisses(t, xid);
    // vacuum cannot run in a transaction: the rows go at the end of the test
    await t.pool.query("vacuum analyze charging_sites");
    await t.pool.query("vacuum analyze charging_points");
    expect(await q("select relpages > 0 and relallvisible = relpages all_visible from pg_class where oid = 'public.charging_sites'::regclass")).toEqual([{ all_visible: true }]);
    const want = await q<{ feed: string; n: number; m: number }>(
      `select s.source_feed feed, count(*)::int n,
              (select count(*)::int from charging_points p where p.source_feed = s.source_feed and p.deleted_at is null
                  and p.site_id in (select s2.site_id from charging_sites s2 where s2.source_feed = s.source_feed
                                       and s2.closed_at is null and s2.deleted_at is null and s2.confidentiality is null and s2.name not like 'Privat%')) m
         from charging_sites s
        where s.closed_at is null and s.deleted_at is null and s.confidentiality is null and s.name not like 'Privat%'
        group by 1 order by 1`,
    );
    expect(want.map((w) => w.feed)).toEqual(FEEDS);
    const c = await t.pool.connect();
    try {
      await c.query("set random_page_cost = 1.1");
      await c.query(`prepare t_energy(text[]) as ${ENERGY}`);
      for (const mode of ["force_custom_plan", "force_generic_plan"]) {
        await c.query(`set plan_cache_mode = ${mode}`);
        const plan = (await c.query<{ "QUERY PLAN": string }>(`explain (analyze, costs off, timing off, summary off) execute t_energy('{${FEEDS.join(",")}}')`)).rows
          .map((x) => x["QUERY PLAN"])
          .join("\n");
        // the whole plan in the message: vitest cuts the received string in its headline (#149)
        const onIndex = /Index Only Scan using charging_sites_open_public on charging_sites c[^\n]*\n(\s*(Index Cond|Filter):[^\n]*\n)*\s*Heap Fetches: 0(\n|$)/g;
        expect(plan.match(onIndex)?.length, `${mode}, the whole plan:\n${plan}`).toBe(2);
        expect(plan, `${mode}, the whole plan:\n${plan}`).not.toMatch(/charging_sites_pkey|Seq Scan on charging_sites/);
      }
      const rows = (await c.query<[string, string, null, string, number, number]>({ text: `execute t_energy('{${FEEDS.join(",")}}')`, rowMode: "array" })).rows;
      expect(rows.map((r) => ({ feed: r[1], n: r[4], m: r[5] }))).toEqual(want);
      await c.query("reset plan_cache_mode");
      await c.query("begin");
      await c.query("drop index public.charging_sites_open_public");
      const without = (await c.query<{ "QUERY PLAN": string }>(`explain (costs off) select * from (${ENERGY.replaceAll("$1::text[]", `'{${FEEDS.join(",")}}'::text[]`)}) x`)).rows
        .map((x) => x["QUERY PLAN"])
        .join("\n");
      await c.query("rollback");
      expect(without).toMatch(/Index Scan using charging_sites_pkey on charging_sites c|Bitmap Index Scan on charging_sites_pkey|Seq Scan on charging_sites c/);
      expect(without).not.toMatch(/charging_sites_open_public/);
    } finally {
      await c.query("rollback").catch(() => undefined);
      await c.query("reset plan_cache_mode");
      await c.query("reset random_page_cost");
      await c.query("deallocate all");
      c.release();
    }
    await t.pool.query("delete from charging_points");
    await t.pool.query("delete from charging_sites");
  }, 300_000);

  it("keeps an update of last_seen_at a heap-only update", async () => {
    const counted = await t.planted(async (c) => {
      await c.query(
        `insert into public.charging_sites (source_feed, site_id, geom)
         select 'hot', 'h' || g, st_setsrid(st_makepoint(9, 49), 4326)::geography from generate_series(1, 50) g`,
      );
      await c.query("update public.charging_sites set last_seen_at = last_seen_at + interval '5 minutes' where source_feed = 'hot'");
      return (
        await c.query<{ upd: string; hot: string }>(
          "select pg_stat_get_xact_tuples_updated(c.oid)::text upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::text hot from pg_class c where c.oid = 'public.charging_sites'::regclass",
        )
      ).rows;
    });
    expect(counted).toEqual([{ upd: "50", hot: "50" }]);
  });

  it("run again keeps it, outside a transaction; an INVALID index of its name is built again", async () => {
    await reapplyKeepsAndRebuildsInvalid(t, service(), FILE, {
      index: "charging_sites_open_public",
      table: "charging_sites",
      plant: "insert into public.charging_sites (source_feed, site_id, geom) values ('boom', 'boom', st_setsrid(st_makepoint(9, 49), 4326)::geography)",
      failsOn: "site_id = 'boom'",
      unplant: "delete from public.charging_sites where site_id = 'boom'",
      indexRow,
      def: DEF,
    });
  }, 300_000);
});
