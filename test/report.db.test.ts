/**
 * `report` (src/report.ts) against a database: its two statements read what
 * they say. A table's own autovacuum options come before the server's, a
 * partition's indexes and unique ones are left out, and nothing is written.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INDEXES_SQL, report, TABLES_SQL, type IndexRow, type TableRow } from "../src/report.js";
import { DomainDb, endPool } from "./domain-db.js";
import { requireDb, rows, url } from "./schema-db.js";

requireDb("report");

describe.skipIf(url === undefined)("report", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "report");
  let pool: pg.Pool;
  const opts = { deadFactor: 2, deadMin: 100, freezePct: 150, unusedDays: 30, unusedMb: 0 };

  beforeAll(async () => {
    await t.make([]);
    pool = new pg.Pool({ connectionString: t.url, max: 2 });
    await pool.query(`create table public.zz_own (id int primary key, a int) with (autovacuum_vacuum_threshold = 7, autovacuum_vacuum_scale_factor = 0, autovacuum_enabled = off);
      create index zz_own_a on public.zz_own (a);
      create table public.zz_server (id int);
      create table public.zz_days (d date, a int) partition by range (d);
      create table public.zz_days_1 partition of public.zz_days for values from ('2026-01-01') to ('2026-01-02');
      create index zz_days_a on public.zz_days (a);
      insert into public.zz_own select g, g from generate_series(1, 1000) g;`);
    // One session, so its counts are flushed by itself before they are read.
    const c = await pool.connect();
    await c.query("delete from public.zz_own where id <= 500");
    await c.query("select pg_stat_force_next_flush()");
    await c.query("select 1");
    c.release();
  }, 600_000);
  afterAll(async () => {
    await endPool(pool);
    await t.drop();
  });

  it("measures a table by its own options, and another by the server's", async () => {
    const by = new Map((await rows<TableRow>(pool, TABLES_SQL)).map((r) => [r.name, r]));
    expect(by.get("public.zz_own")).toMatchObject({ allowed: 7, dead: 500, vacuumed: null });
    expect(by.get("public.zz_server")?.allowed).toBe(50);
    expect(by.get("public.zz_own")!.age).toBeLessThan(by.get("public.zz_own")!.ageMax);
  });

  it("names plain indexes alone: no unique one, none of a partition", async () => {
    const got = (await rows<IndexRow>(pool, INDEXES_SQL)).filter((r) => r.name.startsWith("public.zz_"));
    expect(got).toEqual([{ name: "public.zz_own_a", bytes: 40960, days: null }]);
  });

  it("names the lagging table, exits 4 and writes nothing", async () => {
    const r = await report(pool, opts);
    expect(r.exitCode).toBe(4);
    expect(r.lines).toContain("⚠ public.zz_own: 500 dead rows, its autovacuum should start at 7; last vacuumed never");
    expect((await rows<{ n: number }>(pool, "select count(*)::int as n from public.zz_own"))[0]!.n).toBe(500);
  });
});
