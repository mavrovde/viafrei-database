/**
 * 0357: gtfs_derived_refresh logs each call's temp files between a start and
 * a done line and analyzes the view it refreshed; gazetteer_places is analyzed
 * after 2 % of its rows changed.
 *
 *  - the function's settings are 0322's plus log_temp_files 0, its grants are
 *    unchanged;
 *  - a refresh of each view leaves statistics on that view and returns 0322's
 *    line with "; analyzed" at its end;
 *  - the call logs "<view> start" before and "<view> done in <n> ms" after the
 *    refresh, at LOG, where log_temp_files' lines are written;
 *  - gazetteer_places carries autovacuum_analyze_scale_factor 0.02 and no
 *    other storage parameter;
 *  - run again over its own result (production after a retried migrate), the
 *    file is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { DatabaseService } from "../src/service.js";
import { DomainDb, endPool } from "./domain-db.js";
import { one, requireDb, rows, url } from "./schema-db.js";

requireDb("0357 gtfs_derived_refresh temp files and analyze");

const VIEWS = ["gtfs_untimed_trips", "gtfs_route_kreise", "transit_stop_modes"] as const;
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** The columns of a view that hold statistics (pg_stats), by view. */
const statsOf = async (c: pg.ClientBase, view: string): Promise<number> =>
  (await one<{ n: number }>(c, "select count(*)::int as n from pg_stats where schemaname = 'public' and tablename = $1", [view])).n;

describe.skipIf(url === undefined)("0357 gtfs_derived_refresh temp files and analyze", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "refresh0357");

  beforeAll(async () => {
    await t.make([]);
  }, 900_000);

  afterAll(async () => {
    await t.drop();
  });

  it("runs under 0322's build session plus log_temp_files 0, executable by the owner and viafrei_ingestor only", async () => {
    expect(
      await one(
        t.pool,
        `select coalesce(p.proconfig, '{}') as config, p.prosecdef as definer,
                array(select case when a.grantee = p.proowner then 'owner' when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end || ':' || a.privilege_type
                        from aclexplode(p.proacl) a order by 1) as acl
           from pg_proc p where p.oid = 'public.gtfs_derived_refresh(text)'::regprocedure`,
      ),
    ).toEqual({
      config: ["search_path=public, pg_temp", "max_parallel_workers_per_gather=0", "hash_mem_multiplier=1", "jit=off", "temp_file_limit=6GB", "work_mem=16MB", "log_temp_files=0"],
      definer: true,
      acl: ["owner:EXECUTE", "viafrei_ingestor:EXECUTE"],
    });
  });

  it("leaves statistics on each view it refreshed, and says so at the end of its line", async () => {
    await t.planted(async (c) => {
      await c.query(`insert into stop_times (gtfs_feed_key, trip_id, stop_id, stop_sequence, arrival, departure) values
        (1, 'U1', 'a', 0, '08:00', '08:00'), (1, 'U1', 'b', 1, '08:00', '08:00')`);
      for (const v of VIEWS) {
        expect(await statsOf(c, v)).toBe(0);
        expect(await one(c, "select relname, (reltuples >= 0) as analyzed from pg_class where oid = $1::regclass", [`public.${v}`])).toEqual({ relname: v, analyzed: false });
        const line = (await one<{ l: string }>(c, "select gtfs_derived_refresh($1) as l", [v])).l;
        expect(line).toMatch(new RegExp(`^refresh materialized view concurrently public\\.${v} \\(work_mem \\d+MB, hash_mem_multiplier 1, max_parallel_workers_per_gather 0, jit off, temp_file_limit 6GB\\); analyzed$`));
        expect(await one(c, "select relname, (reltuples >= 0) as analyzed from pg_class where oid = $1::regclass", [`public.${v}`])).toEqual({ relname: v, analyzed: true });
      }
      // gtfs_untimed_trips holds the one untimed trip planted above, so its analyze wrote column statistics.
      expect(await statsOf(c, "gtfs_untimed_trips")).toBeGreaterThan(0);
    });
  });

  it("logs '<view> start' before and '<view> done in <n> ms' after the refresh, at LOG", async () => {
    const c = await t.pool.connect();
    const said: { severity: string | undefined; message: string }[] = [];
    const listen = (n: { severity?: string | undefined; message?: string | undefined }): void => {
      said.push({ severity: n.severity, message: n.message ?? "" });
    };
    c.on("notice", listen);
    try {
      await c.query("begin");
      await c.query("set local client_min_messages = log");
      await c.query("select gtfs_derived_refresh('gtfs_route_kreise')");
      await c.query("rollback");
    } finally {
      c.off("notice", listen);
      c.release();
    }
    const mine = said.filter((s) => s.message.startsWith("gtfs_derived_refresh: "));
    expect(mine.map((s) => s.severity)).toEqual(["LOG", "LOG"]);
    expect(mine[0]?.message).toBe("gtfs_derived_refresh: gtfs_route_kreise start");
    expect(mine[1]?.message).toMatch(/^gtfs_derived_refresh: gtfs_route_kreise done in \d+ ms$/);
  });

  it("has gazetteer_places analyzed after 2 % of its rows changed, its other parameters the server's", async () => {
    expect(await one(t.pool, "select reloptions as o from pg_class where oid = 'public.gazetteer_places'::regclass")).toEqual({ o: ["autovacuum_analyze_scale_factor=0.02"] });
  });

  it("run again over its own result, the file is a no-op", async () => {
    const before = await rows(t.pool, "select coalesce(proconfig, '{}') as c, prosrc from pg_proc where oid = 'public.gtfs_derived_refresh(text)'::regprocedure");
    await t.pool.query("delete from schema_migrations where version = 357");
    const svc = new DatabaseService({ config: loadConfig({ DATABASE_URL: t.url, DB_MIGRATE_LOCK_PAUSE_S: "1" }, "serve"), log: quiet });
    try {
      const run = await svc.migrate("cli");
      expect(run.ok, run.lines.join("\n")).toBe(true);
      expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual(["0357_gtfs_derived_refresh_temp_and_analyze.sql"]);
    } finally {
      await endPool(svc.pool, () => svc.close());
    }
    expect(await rows(t.pool, "select coalesce(proconfig, '{}') as c, prosrc from pg_proc where oid = 'public.gtfs_derived_refresh(text)'::regprocedure")).toEqual(before);
    expect(await one(t.pool, "select reloptions as o from pg_class where oid = 'public.gazetteer_places'::regclass")).toEqual({ o: ["autovacuum_analyze_scale_factor=0.02"] });
  });
});
