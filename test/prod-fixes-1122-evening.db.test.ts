/**
 * 0328 and 0329: two more changes production was given by hand on 2026-11-22,
 * made the schema's:
 *
 *   0328  weather_warnings_area_live_de: its tests went with the view (0392
 *         dropped it: the digest, its one reader, is retired);
 *   0329  every day partition of autobahn_events analysed after 1 % plus 2 000
 *         changed rows, through tick_partition_options(), which
 *         ensure_daily_partitions calls for each day it keeps.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0328-0329 hand changes of 2026-11-22", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0328-0329 test did not run");
    });
  });
}

type Q = pg.Pool | pg.PoolClient;
const WANT = ["autovacuum_analyze_scale_factor=0.01", "autovacuum_analyze_threshold=2000"];
/** Each day partition of `parent` and its reloptions, by name. */
const partOptions = async (q: Q, parent: string): Promise<Record<string, string[]>> =>
  Object.fromEntries(
    (
      await q.query<{ n: string; o: string[] | null }>(
        "select c.relname as n, c.reloptions as o from pg_inherits i join pg_class c on c.oid = i.inhrelid where i.inhparent = $1::regclass order by 1",
        [parent],
      )
    ).rows.map((r) => [r.n, [...(r.o ?? [])].sort()]),
  );

describe.skipIf(url === undefined)("0328-0329 hand changes of 2026-11-22", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "hand1122e");

  const rerun = async (version: number): Promise<{ ok: boolean; text: string; applying: string[] }> => {
    await t.pool.query("delete from schema_migrations where version = $1", [version]);
    const run = await service().migrate("cli");
    return { ok: run.ok, text: run.lines.join("\n"), applying: run.lines.filter((l) => l.startsWith("applying")) };
  };

  it("every day partition of autobahn_events carries the analyze settings, and no other tick table's does", async () => {
    const days = await partOptions(t.pool, "public.autobahn_events");
    expect(Object.keys(days).length).toBeGreaterThanOrEqual(11);
    for (const [n, o] of Object.entries(days)) expect(o, n).toEqual(expect.arrayContaining(WANT));
    for (const o of Object.values(await partOptions(t.pool, "public.transit_delays"))) expect(o.filter((x) => x.startsWith("autovacuum_analyze"))).toEqual([]);
  });

  it("a day ensure_daily_partitions makes later gets them too", async () => {
    // The newest day, dropped and made again by the helper, as a day it reaches for the first time.
    const newest = Object.keys(await partOptions(t.pool, "public.autobahn_events")).sort().at(-1);
    if (newest === undefined) throw new Error("no partition");
    const ahead = (
      await t.pool.query<{ n: number }>("select (to_date(right($1, 8), 'YYYYMMDD') - current_date)::int as n", [newest])
    ).rows[0]?.n;
    await t.pool.query(`drop table public.${newest}`);
    expect(Object.keys(await partOptions(t.pool, "public.autobahn_events"))).not.toContain(newest);
    await t.pool.query("select public.ensure_daily_partitions($1, 3)", [ahead]);
    const after = await partOptions(t.pool, "public.autobahn_events");
    expect(after[newest], newest).toEqual(expect.arrayContaining(WANT));
  });

  it("tick_partition_options sets a partition that lost them once, then nothing; another relation it leaves alone", async () => {
    const part = Object.keys(await partOptions(t.pool, "public.autobahn_events"))[0];
    if (part === undefined) throw new Error("no partition");
    await t.pool.query(`alter table public.${part} reset (autovacuum_analyze_scale_factor, autovacuum_analyze_threshold)`);
    const one = async (rel: string): Promise<number> =>
      (await t.pool.query<{ n: number }>("select public.tick_partition_options($1::regclass) as n", [rel])).rows[0]?.n ?? -1;
    expect(await one(`public.${part}`)).toBe(1);
    expect((await partOptions(t.pool, "public.autobahn_events"))[part]).toEqual(expect.arrayContaining(WANT));
    expect(await one(`public.${part}`)).toBe(0);
    const other = Object.keys(await partOptions(t.pool, "public.transit_delays"))[0];
    if (other === undefined) throw new Error("no transit_delays partition");
    expect(await one(`public.${other}`)).toBe(0);
    expect(await one("public.autobahn_events")).toBe(0);
    expect((await partOptions(t.pool, "public.transit_delays"))[other]?.filter((x) => x.startsWith("autovacuum_analyze"))).toEqual([]);
  });

  it("0329 sets an existing day outside every partition run's window, and run again resets nothing", async () => {
    // A day 20 back, attached by hand without the settings: no ensure run reaches it, only the file's own pass.
    const old = (await t.pool.query<{ n: string }>("select 'autobahn_events_' || to_char(current_date - 20, 'YYYYMMDD') as n")).rows[0]?.n ?? "";
    await t.pool.query(`create table public.${old} (like public.autobahn_events including all excluding indexes excluding statistics)`);
    await t.pool.query(
      `alter table public.autobahn_events attach partition public.${old} for values from ((current_date - 20)::timestamptz) to ((current_date - 19)::timestamptz)`,
    );
    expect((await partOptions(t.pool, "public.autobahn_events"))[old]).toEqual([]);
    const run = await rerun(329);
    expect(run.ok, run.text).toBe(true);
    expect(run.applying).toEqual(["applying 0329_autobahn_events_analyze.sql"]);
    const after = await partOptions(t.pool, "public.autobahn_events");
    expect(after[old], old).toEqual(expect.arrayContaining(WANT));
    const again = await rerun(329);
    expect(again.ok, again.text).toBe(true);
    expect(await partOptions(t.pool, "public.autobahn_events")).toEqual(after);
  });
});
