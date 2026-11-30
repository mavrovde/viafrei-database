/**
 * 0366: gtfs_route_kreise and transit_stop_modes are built route by route, and
 * answer exactly what the baseline's texts answered.
 *
 *  - over a planted timetable of two feeds (deleted trips, stop times, stops
 *    and routes; trips of routes the timetable lacks; stop times of stops it
 *    lacks; German, foreign and malformed DHIDs; parent families; every mode;
 *    a family of more than 200 lines; a stop id that sorts differently under
 *    the database's collation and bytewise), each refreshed view holds the
 *    rows the baseline's text returns, every column equal; a family's centre
 *    (a float sum over its points, in the order they reach the aggregate)
 *    within 1e-12 degrees, because the baseline's text itself moves it in its
 *    last bits under another plan of its own, which the test shows;
 *  - a concurrent refresh through gtfs_derived_refresh, after the timetable
 *    changed, holds the baseline's rows again;
 *  - each view's query under its build session writes no temp file in the
 *    route step: no node over all of stop_times is a hash or a sort;
 *  - both views are populated straight after the migration, before any refresh;
 *  - the file applied again over a planted timetable builds both from it: the
 *    baseline's rows, populated, and analyzed (last_analyze, pg_stats);
 *  - the swap keeps the names, indexes, owner, privileges and the exact comments
 *    of all three objects, and contract.stop_place reads the new transit_stop_modes.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";
import { one, requireDb, rows, url } from "./schema-db.js";

requireDb("0366 gtfs derived views by route");

const BASELINE = readFileSync(join(import.meta.dirname, "..", "db", "baseline", "0293_baseline.sql"), "utf8");
const FILE = "0366_gtfs_derived_views_by_route.sql";

/** The comment a migration gave an object: the literal right after `head` in `file`, its quotes undone. */
function commentIn(file: string, head: string): string {
  const text = readFileSync(join(import.meta.dirname, "..", "db", "migrations", file), "utf8");
  const at = text.indexOf(head);
  if (at < 0) throw new Error(`no ${head} in ${file}`);
  const m = /^'((?:[^']|'')*)'/.exec(text.slice(at + head.length));
  if (m?.[1] === undefined) throw new Error(`no literal after ${head}`);
  return m[1].replaceAll("''", "'");
}
/** The three objects' comments as their migrations wrote them (0303 the views'; 0312 the contract view's, after its prefix). */
const NOTES = {
  "contract.stop_place": "Contract 0.3. " + commentIn("0312_contract_mapping.sql", "('stop_place', "),
  gtfs_route_kreise: commentIn("0303_carried_comments.sql", "COMMENT ON MATERIALIZED VIEW public.gtfs_route_kreise IS "),
  transit_stop_modes: commentIn("0303_carried_comments.sql", "COMMENT ON MATERIALIZED VIEW public.transit_stop_modes IS "),
} as const;

/** The baseline's query of a materialized view: its block, without the CREATE line and WITH NO DATA. */
function baselineQuery(view: string): string {
  const head = `\nCREATE MATERIALIZED VIEW public.${view} AS\n`;
  const at = BASELINE.indexOf(head);
  if (at < 0) throw new Error(`no ${view} in the baseline`);
  return BASELINE.slice(at + head.length, BASELINE.indexOf("\n  WITH NO DATA;", at));
}

/**
 * A view's rows (or a query's) as text, in one order. transit_stop_modes' point is compared apart (`centreGap`): a
 * family without a live parent takes st_centroid(st_collect(points)), a float sum in the order the rows reach the
 * aggregate, and the baseline's text itself gives other last bits under another plan of its own (shown below).
 */
const ROWS = {
  gtfs_route_kreise: (from: string) => `select gtfs_feed_key, route_id, kreise::text as kreise from (${from}) v order by 1, 2`,
  transit_stop_modes: (from: string) =>
    `select gtfs_feed_key, root_id, name, st_srid(geom::geometry) as srid, modes::text as modes, lines::text as lines, stop_ids::text as stop_ids
       from (${from}) v order by 1, 2`,
} as const;

/** The largest gap in degrees between two answers' points, key by key (null when no key is shared). */
const centreGap = (a: string, b: string): string =>
  `select max(greatest(abs(st_x(a.geom::geometry) - st_x(b.geom::geometry)), abs(st_y(a.geom::geometry) - st_y(b.geom::geometry)))) as gap,
          count(*) filter (where a.geom::geometry::bytea <> b.geom::geometry::bytea)::int as unequal
     from (${a}) a join (${b}) b using (gtfs_feed_key, root_id)`;
/** A gap far below a millimetre (1e-9 degrees is ~0.1 mm) and far above the last bits of a float sum (~1e-15). */
const CENTRE_GAP = 1e-12;
type View = keyof typeof ROWS;
const VIEWS: readonly View[] = ["gtfs_route_kreise", "transit_stop_modes"];

/**
 * Two feeds. Feed 1: 60 routes of every type over 400 stops in 120 families (parents, some deleted), 900 trips of
 * 3-25 stop times. Feed 2: the same shape smaller, foreign stop ids. Deleted rows and dangling keys throughout.
 */
const PLANT = `
insert into feeds (gtfs_feed_key, provider, source_feed, feed_version, active)
select k, 'p' || k, 'f0366_' || k, 'v1', true from generate_series(1, 2) k
 where not exists (select from feeds f where f.gtfs_feed_key = k);
insert into stops (gtfs_feed_key, id, name, geom, parent_id, location_type, deleted_at)
select k, 'de:05315:' || p::text, 'Parent ' || p, st_makepoint(6 + p * 0.01, 50 + p * 0.007)::geography, null, 1,
       case when p % 29 = 0 then now() end
  from generate_series(1, 120) p, generate_series(1, 2) k;
insert into stops (gtfs_feed_key, id, name, geom, parent_id, location_type, deleted_at)
select k,
       case when k = 2 then 'at:' || s::text
            when s % 41 = 0 then 'de:0531x:' || s::text
            when s % 43 = 0 then 'B' || s::text || 'a'
            when s % 47 = 0 then 'b' || s::text || 'A'
            else 'de:0' || (5300 + s % 7)::text || ':' || (s % 120 + 1)::text || ':' || s::text end,
       case when s % 5 = 0 then 'Z child ' || s else 'child ' || s end,
       st_makepoint(6 + s * 0.0031 + k, 50 + s * 0.0017)::geography,
       case when s % 3 = 0 then null else 'de:05315:' || (s % 120 + 1)::text end,
       0, case when s % 37 = 0 then now() end
  from generate_series(1, 400) s, generate_series(1, 2) k;
insert into routes (gtfs_feed_key, id, route_type, short_name, deleted_at)
select k, 'r' || r::text,
       (array[0, 1, 2, 3, 4, 11, 100, 109, 199, 200, 209, 400, 405, 700, 716, 800, 900, 906, 1000, 1021, 1200, 1700, 5])[1 + r % 23],
       case when r % 9 = 0 then '' when r % 11 = 0 then null when r % 13 = 0 then ' L' || r::text || ' ' else 'L' || r::text end,
       case when r % 31 = 0 then now() end
  from generate_series(1, 60) r, generate_series(1, 2) k
 where r % 17 <> 0;
insert into trips (gtfs_feed_key, id, route_id, service_id, deleted_at)
select k, 't' || t::text, 'r' || (t % 60 + 1)::text, 'svc', case when t % 23 = 0 then now() end
  from generate_series(1, 900) t, generate_series(1, 2) k
 where k = 1 or t % 3 = 0;
insert into stop_times (gtfs_feed_key, trip_id, stop_sequence, stop_id, deleted_at)
select t.gtfs_feed_key, t.id, n, s.id, case when (t.n0 + n) % 19 = 0 then now() end
  from (select gtfs_feed_key, id, substr(id, 2)::int as n0 from trips) t
  cross join lateral generate_series(1, 3 + t.n0 % 23) n
  join lateral (select s.id from stops s where s.gtfs_feed_key = t.gtfs_feed_key and s.location_type = 0
                 order by s.id offset (t.n0 * 7 + n * 13) % 400 limit 1) s on true;
-- stop times of a stop the timetable lacks, and a trip with no route row
insert into stop_times (gtfs_feed_key, trip_id, stop_sequence, stop_id) values (1, 't1', 100, 'de:05315:404404'), (1, 't2', 100, 'nowhere');
insert into trips (gtfs_feed_key, id, route_id, service_id) values (1, 'orphan', 'r-missing', 'svc');
insert into stop_times (gtfs_feed_key, trip_id, stop_sequence, stop_id) values (1, 'orphan', 1, 'de:05315:1:4');
-- a family of more than 200 lines: 240 tram routes at one parent's child
insert into routes (gtfs_feed_key, id, route_type, short_name) select 1, 'wide' || w, 0, 'W' || lpad(w::text, 3, '0') from generate_series(1, 240) w;
insert into trips (gtfs_feed_key, id, route_id, service_id) select 1, 'wt' || w, 'wide' || w, 'svc' from generate_series(1, 240) w;
insert into stop_times (gtfs_feed_key, trip_id, stop_sequence, stop_id) select 1, 'wt' || w, 1, 'de:05301:2:1' from generate_series(1, 240) w;
analyze stops, routes, trips, stop_times;
`;

/** The timetable changes the next refresh must follow: a trip deleted, a stop time added, a route renamed. */
const CHANGE = `
update trips set deleted_at = now() where gtfs_feed_key = 1 and id in ('t4', 't5', 't6');
insert into stop_times (gtfs_feed_key, trip_id, stop_sequence, stop_id) values (1, 't7', 200, 'de:09162:77:1');
insert into stops (gtfs_feed_key, id, name, geom, location_type) values (1, 'de:09162:77:1', 'new', st_makepoint(11.5, 48.1)::geography, 0);
update routes set short_name = 'renamed', route_type = 109 where gtfs_feed_key = 1 and id = 'r8';
`;

describe.skipIf(url === undefined)("0366 gtfs derived views by route", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "views0366");
  const populated = async (): Promise<unknown[]> =>
    rows(t.pool, "select relname, relispopulated as populated from pg_class where oid in ('public.gtfs_route_kreise'::regclass, 'public.transit_stop_modes'::regclass) order by 1");
  const BOTH_POPULATED = [
    { relname: "gtfs_route_kreise", populated: true },
    { relname: "transit_stop_modes", populated: true },
  ];

  it("leaves both views populated straight after the migration, before any refresh", async () => {
    expect(await populated()).toEqual(BOTH_POPULATED);
  });

  it("plants the timetable", async () => {
    await t.pool.query(PLANT);
  }, 300_000);

  const same = async (c: pg.ClientBase, v: View): Promise<number> => {
    const got = await rows(c, ROWS[v](`select * from public.${v}`));
    const want = await rows(c, ROWS[v](baselineQuery(v)));
    expect(got, v).toEqual(want);
    if (v === "transit_stop_modes") {
      const g = await one<{ gap: number | null }>(c, centreGap("select * from public.transit_stop_modes", baselineQuery(v)));
      expect(g.gap, "points").not.toBeNull();
      expect(g.gap ?? 1, "points").toBeLessThan(CENTRE_GAP);
    }
    return got.length;
  };

  it("the baseline's own text moves a family's centre in its last bits under another plan of its own", async () => {
    // Why the points are compared within CENTRE_GAP and not as bytes: the old text, run under two plans, differs from itself.
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query("create temp table old_hash on commit drop as " + baselineQuery("transit_stop_modes"));
      await c.query("set local enable_hashjoin = off");
      await c.query("set local enable_hashagg = off");
      const g = await one<{ gap: number; unequal: number }>(c, centreGap("select * from old_hash", baselineQuery("transit_stop_modes")));
      expect(g.unequal).toBeGreaterThan(0);
      expect(g.gap).toBeLessThan(CENTRE_GAP);
    } finally {
      await c.query("rollback");
      c.release();
    }
  }, 300_000);

  it("holds, refreshed, the rows the baseline's text returns: every column equal, the points within the float sum's last bits", async () => {
    const c = await t.pool.connect();
    try {
      for (const v of VIEWS) await c.query(`refresh materialized view public.${v}`);
      const n = { gtfs_route_kreise: await same(c, "gtfs_route_kreise"), transit_stop_modes: await same(c, "transit_stop_modes") };
      // the plant reaches every arm: Kreise for many routes, families of every mode, the 200-line cut
      expect(n.gtfs_route_kreise).toBeGreaterThan(40);
      expect(n.transit_stop_modes).toBeGreaterThan(100);
      const wide = await one<{ n: number }>(c, "select max(cardinality(lines))::int as n from public.transit_stop_modes");
      expect(wide.n).toBe(200);
      const modes = await rows<{ m: string }>(c, "select distinct unnest(modes) as m from public.transit_stop_modes order by 1");
      expect(modes.map((r) => r.m)).toEqual(["bus", "ferry", "rail", "sbahn", "subway", "tram"]);
    } finally {
      c.release();
    }
  }, 300_000);

  it("holds the baseline's rows again after a concurrent refresh over a changed timetable", async () => {
    const c = await t.pool.connect();
    try {
      await c.query(CHANGE);
      for (const v of VIEWS) await c.query("select gtfs_derived_refresh($1)", [v]);
      for (const v of VIEWS) await same(c, v);
      expect(await rows(c, "select route_id from public.gtfs_route_kreise where gtfs_feed_key = 1 and kreise @> '{09162}' and route_id = 'r8'")).toEqual([{ route_id: "r8" }]);
    } finally {
      c.release();
    }
  }, 300_000);

  it("reads stop_times route by route under each build session: no hash or sort over all of it, no temp written", async () => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      for (const [v, mem] of [["gtfs_route_kreise", "27MB"], ["transit_stop_modes", "16MB"]] as const) {
        await c.query(`set local work_mem = '${mem}'`);
        await c.query("set local hash_mem_multiplier = 1");
        await c.query("set local max_parallel_workers_per_gather = 0");
        const def = (await one<{ d: string }>(c, "select pg_get_viewdef($1::regclass) as d", [`public.${v}`])).d.replace(/;\s*$/, "");
        const plan = (await rows<{ "QUERY PLAN": string }>(c, `explain (analyze, buffers, costs off, timing off) ${def}`)).map((r) => r["QUERY PLAN"]).join("\n");
        expect(plan, v).toMatch(/Index Scan using stop_times_pkey on stop_times st/);
        expect(plan, v).not.toMatch(/Seq Scan on stop_times/);
        expect(plan, v).not.toMatch(/temp (read|written)=/);
      }
    } finally {
      await c.query("rollback");
      c.release();
    }
  }, 300_000);

  it("applied again over the timetable, builds both from it: the baseline's rows, populated, analyzed", async () => {
    await t.pool.query("delete from schema_migrations where version = 366");
    const run = await service().migrate("cli");
    expect(run.ok, run.lines.join("\n")).toBe(true);
    expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual([FILE]);
    const c = await t.pool.connect();
    try {
      for (const v of VIEWS) expect(await same(c, v)).toBeGreaterThan(40);
    } finally {
      c.release();
    }
    expect(await populated()).toEqual(BOTH_POPULATED);
    expect(
      await rows(
        t.pool,
        `select c.relname, c.reltuples > 0 as counted,
                exists (select from pg_stats s where s.schemaname = 'public' and s.tablename = c.relname) as stats
           from pg_class c where c.oid in ('public.gtfs_route_kreise'::regclass, 'public.transit_stop_modes'::regclass) order by 1`,
      ),
    ).toEqual([
      { relname: "gtfs_route_kreise", counted: true, stats: true },
      { relname: "transit_stop_modes", counted: true, stats: true },
    ]);
    // last_analyze: the cumulative statistics' record of the ANALYZE, flushed by the migrating session after it
    await expect
      .poll(
        async () =>
          rows(t.pool, "select relname, last_analyze is not null as analyzed from pg_stat_user_tables where relname in ('gtfs_route_kreise', 'transit_stop_modes') order by 1"),
        { timeout: 15_000 },
      )
      .toEqual([
        { relname: "gtfs_route_kreise", analyzed: true },
        { relname: "transit_stop_modes", analyzed: true },
      ]);
  }, 600_000);

  it("keeps names, indexes, owner, privileges and comments; contract.stop_place reads the new view", async () => {
    const c = t.pool;
    expect(
      await rows(
        c,
        `select c.oid::regclass::text as name, c.relkind::text as kind, pg_get_userbyid(c.relowner) = current_user as owned,
                obj_description(c.oid, 'pg_class') as note
           from pg_class c where c.oid in ('public.gtfs_route_kreise'::regclass, 'public.transit_stop_modes'::regclass, 'contract.stop_place'::regclass) order by 1`,
      ),
    ).toEqual([
      { name: "contract.stop_place", kind: "v", owned: true, note: NOTES["contract.stop_place"] },
      { name: "gtfs_route_kreise", kind: "m", owned: true, note: NOTES.gtfs_route_kreise },
      { name: "transit_stop_modes", kind: "m", owned: true, note: NOTES.transit_stop_modes },
    ]);
    expect((await rows<{ d: string }>(c, "select pg_get_indexdef(indexrelid) as d from pg_index where indrelid in ('public.gtfs_route_kreise'::regclass, 'public.transit_stop_modes'::regclass) order by 1")).map((r) => r.d)).toEqual([
      "CREATE INDEX transit_stop_modes_geom ON public.transit_stop_modes USING gist (geom)",
      "CREATE UNIQUE INDEX gtfs_route_kreise_key ON public.gtfs_route_kreise USING btree (gtfs_feed_key, route_id)",
      "CREATE UNIQUE INDEX transit_stop_modes_key ON public.transit_stop_modes USING btree (gtfs_feed_key, root_id)",
    ]);
    expect(await rows(c, "select count(*)::int as n from pg_class where relname like '%\\_0366%'")).toEqual([{ n: 0 }]);
    // each object's grants, as the migrations before 0366 left them, on all three
    const grants = (name: string): Promise<unknown[]> =>
      rows(
        c,
        `select x.grantee::regrole::text as who, x.privilege_type as priv, x.is_grantable as opt
           from pg_class k, aclexplode(k.relacl) x where k.oid = $1::regclass and x.grantee <> k.relowner order by 1, 2`,
        [name],
      );
    const readers = await rows(
      c,
      `select x.who, 'SELECT'::text as priv, false as opt from (values ('api_reader'), ('viafrei_digest'), ('viafrei_mcp')) x(who)
        where exists (select from pg_roles r where r.rolname = x.who) order by 1`,
    );
    expect(await grants("public.transit_stop_modes")).toEqual(readers);
    // gtfs_route_kreise was never granted to the digest (baseline: viafrei_mcp; 0347: api_reader)
    expect(await grants("public.gtfs_route_kreise")).toEqual((readers as { who: string }[]).filter((r) => r.who !== "viafrei_digest"));
    expect(await grants("contract.stop_place")).toEqual([{ who: "api_reader", priv: "SELECT", opt: false }]);
    const sp = await one<{ reads: boolean }>(
      c,
      `select exists (select from pg_depend d join pg_rewrite r on r.oid = d.objid
                       where r.ev_class = 'contract.stop_place'::regclass and d.refobjid = 'public.transit_stop_modes'::regclass) as reads`,
    );
    expect(sp.reads).toBe(true);
    const fam = await one<{ n: number }>(c, "select count(*)::int as n from contract.stop_place where cardinality(modes) > 0");
    expect(fam.n).toBeGreaterThan(0);
  });
});
