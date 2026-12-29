/**
 * `reindex` (src/reindex.ts) against a database: a bloated index is found and
 * rebuilt with its comment kept; a rebuild that is broken off, by a signal, a
 * dump that starts or its time limit, leaves no copy, or leaves its mark and
 * the next run removes the copy; somebody else's copy is named and stays; and
 * each thing it gives way to is seen.
 */
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MARK, reindex, type ReindexOpts, type ReindexResult } from "../src/reindex.js";
import { deviceOf, SERVER_SIDE_SQL, type Side } from "../src/disk.js";
import { MIGRATE_LOCK_KEY } from "../src/locks.js";
import { GTFS_WRITE_LOCK } from "../src/reclaim.js";
import { DomainDb, endPool } from "./domain-db.js";
import { one, requireDb, rows, url } from "./schema-db.js";

requireDb("reindex");

describe.skipIf(url === undefined)("reindex", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "reindex");
  let pool: pg.Pool;

  const run = (o: Partial<ReindexOpts> = {}, on: pg.Pool = pool): Promise<ReindexResult> =>
    reindex(on, {
      tables: ["public.zz_calls"],
      uniqueTables: ["public.zz_calls"],
      clientCheckS: 1,
      bloatPct: 50,
      minMb: 1,
      maxMin: 1,
      waitMin: 0,
      cleanupMin: 1,
      reserveGb: 1,
      diskPath: "/",
      yieldRuns: ["gtfs_*"],
      yieldTables: ["zz_osm_*"],
      apply: true,
      pollMs: 100,
      free: () => Promise.resolve(1e13),
      ...o,
    });
  /** The pool with every connection handed out kept: the run's own first, then the rebuild's. */
  const watchedPool = (): { taken: pg.PoolClient[]; watched: pg.Pool } => {
    const taken: pg.PoolClient[] = [];
    const watched = { connect: async () => { const c = await pool.connect(); taken.push(c); return c; } } as unknown as pg.Pool;
    return { taken, watched };
  };
  /** Cut as a killed process or a lost network cuts it: no goodbye to the server. */
  const cut = (c: pg.PoolClient | undefined): void => {
    (c as unknown as { connection: { stream: { destroy: () => void } } }).connection.stream.destroy();
  };
  /** How many sessions hold the GTFS write lock in this database, asked until it is none or ten seconds are over. */
  const lockHeld = async (): Promise<number> =>
    (await one<{ n: number }>(pool, "select count(*)::int as n from pg_locks where locktype = 'advisory' and objid = $1 and classid = 0 and database = (select oid from pg_database where datname = current_database())", [GTFS_WRITE_LOCK])).n;
  const lockFreed = async (): Promise<number> => {
    let n = 1;
    for (let i = 0; i < 100 && n > 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
      n = await lockHeld();
    }
    return n;
  };
  type Row = { name: string; valid: boolean; node: string; comment: string | null };
  const indexes = (): Promise<Row[]> =>
    rows<Row>(
      pool,
      `select x.relname as name, i.indisvalid as valid, x.relfilenode::text as node, obj_description(x.oid, 'pg_class') as comment
         from pg_index i join pg_class x on x.oid = i.indexrelid where i.indrelid = 'public.zz_calls'::regclass order by 1`,
    );
  const names = async (): Promise<string[]> => (await indexes()).map((i) => i.name);
  /** A transaction that has written the table: a concurrent rebuild waits for its end. */
  const writer = async (): Promise<{ end: () => Promise<void> }> => {
    const c = await pool.connect();
    await c.query("begin");
    await c.query("lock table public.zz_calls in row exclusive mode");
    return {
      end: async () => {
        await c.query("rollback");
        c.release();
      },
    };
  };
  const waiting = async (): Promise<void> => {
    for (let i = 0; i < 200; i++) {
      if ((await one<{ n: number }>(pool, "select count(*)::int as n from pg_stat_progress_create_index where relid = 'public.zz_calls'::regclass and phase like 'waiting%'")).n > 0) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("no rebuild came to wait");
  };

  beforeAll(async () => {
    await t.make([]);
    pool = new pg.Pool({ connectionString: t.url, max: 6 });
    await pool.query("create table public.zz_osm_ways (id int)");
  }, 600_000);
  afterAll(async () => {
    await endPool(pool);
    await t.drop();
  }, 60_000);

  // 60 000 rows of 150 bytes, one in twenty kept: both indexes are nearly all bloat.
  beforeEach(async () => {
    await pool.query("drop table if exists public.zz_calls");
    await pool.query("create table public.zz_calls (id bigint primary key, ref text not null, at timestamptz) with (autovacuum_enabled = false)");
    await pool.query("create index zz_calls_ref on public.zz_calls (ref, (date_part('epoch', at at time zone 'UTC'))) include (id) where at is not null");
    await pool.query("create index zz_calls_at on public.zz_calls using brin (at)");
    await pool.query("comment on index public.zz_calls_ref is 'the calls'' own\nindex'");
    await pool.query("insert into public.zz_calls select g, md5(g::text) || md5((g + 1)::text), timestamptz '2026-12-01' + g * interval '1 s' from generate_series(1, 60000) g");
    await pool.query("delete from public.zz_calls where id % 20 <> 0");
    await pool.query("vacuum (analyze) public.zz_calls");
  }, 60_000);

  it("a dry run judges each index and changes nothing; a run rebuilds the bloated ones, the names, the comment and the constraint kept", async () => {
    const before = await indexes();
    const dry = await run({ apply: false, diskPath: null });
    expect(dry.exitCode).toBe(0);
    expect(dry.lines.filter((l) => l.startsWith("· would rebuild")).map((l) => l.replace(/:.*/, ""))).toEqual(["· would rebuild public.zz_calls_ref", "· would rebuild public.zz_calls_pkey"]);
    expect(dry.lines).toContainEqual(expect.stringMatching(/^– public\.zz_calls_at: 0 MB, under the 1 MB/));
    expect(await indexes()).toEqual(before);

    const size = async (): Promise<number> => (await one<{ n: number }>(pool, "select pg_relation_size('public.zz_calls_ref')::int as n")).n;
    const old = await size();
    const r = await run();
    expect(r.exitCode, r.lines.join("\n")).toBe(0);
    const estimate = Number(/zz_calls_ref: \d+ MB, about (\d+) MB fresh/.exec(r.lines.join("\n"))?.[1]);
    const now = await size();
    expect(now).toBeLessThan(old / 5);
    // The estimate is the fresh size, to the megabyte it is printed in.
    expect(Math.abs(now / 1024 / 1024 - estimate)).toBeLessThanOrEqual(1);
    const after = await indexes();
    expect(after.map((i) => [i.name, i.valid, i.comment])).toEqual(before.map((i) => [i.name, i.valid, i.comment]));
    expect(after.find((i) => i.name === "zz_calls_ref")?.comment).toBe("the calls' own\nindex");
    for (const n of ["zz_calls_pkey", "zz_calls_ref"]) expect(after.find((i) => i.name === n)?.node, n).not.toBe(before.find((i) => i.name === n)?.node);
    expect(await one(pool, "select conname from pg_constraint where conrelid = 'public.zz_calls'::regclass and contype = 'p'")).toEqual({ conname: "zz_calls_pkey" });
    // Fresh now: nothing left to do.
    expect((await run()).lines.at(-1)).toMatch(/^✓ reindex: 0 of 0 /);
  }, 60_000);

  it("judges an index on a text expression by the width of the expression, which the index's own statistics hold", async () => {
    await pool.query("create index zz_calls_lower on public.zz_calls (lower(ref))");
    await pool.query("insert into public.zz_calls select g, md5(g::text) || md5((g + 1)::text), null from generate_series(100001, 160000) g");
    await pool.query("vacuum (analyze) public.zz_calls");
    await pool.query("reindex index public.zz_calls_lower");
    const size = (await one<{ n: number }>(pool, "select pg_relation_size('public.zz_calls_lower')::int as n")).n / 1024 / 1024;
    expect(size).toBeGreaterThan(4);
    const estimate = async (): Promise<number> => {
      const said = (await run({ apply: false })).lines.find((l) => l.includes("zz_calls_lower")) ?? "";
      return Number(/zz_calls_lower: \d+ MB, about (\d+) MB fresh/.exec(said)?.[1]);
    };
    // Looked for in the table's statistics there is no width: such an index would be "a column has no statistics" for ever, and its bloat would stay.
    expect(Math.abs(size - (await estimate()))).toBeLessThanOrEqual(1);
    // Nor is the table's column of the same name a stand-in: its two bytes would make a sound index look like bloat.
    await pool.query("alter table public.zz_calls add column lower text default 'x'");
    await pool.query("analyze public.zz_calls");
    expect(Math.abs(size - (await estimate()))).toBeLessThanOrEqual(1);
  }, 60_000);

  it("a primary key whose writers each write keys of their own is rebuilt while they upsert: no error, no row lost or twice", async () => {
    await pool.query("drop table public.zz_calls");
    await pool.query("create table public.zz_calls (stop text, n int, source text, seen int not null, primary key (stop, n, source)) with (autovacuum_enabled = false)");
    await pool.query("insert into public.zz_calls select md5((g % 500)::text), g, 'old', 0 from generate_series(1, 60000) g");
    await pool.query("delete from public.zz_calls where n % 20 <> 0");
    await pool.query("vacuum (analyze) public.zz_calls");
    let going = true;
    let during = 0;
    const errors: string[] = [];
    // One session a source, as one run a source: half of a batch are keys it wrote before, half are new.
    const write = async (source: string): Promise<number> => {
      const c = new pg.Client({ connectionString: t.url });
      await c.connect();
      let top = 0;
      for (let i = 1; going; i++) {
        top += 50;
        await c.query({ name: "put", text: "insert into public.zz_calls as z select md5((g % 500)::text), g, $1::text, $3::int from generate_series($2::int - 99, $2::int) g where g > 0 on conflict (stop, n, source) do update set seen = excluded.seen", values: [source, top, i] })
          .then(() => during++, (e: unknown) => errors.push((e as Error).message));
      }
      await c.end();
      return top;
    };
    const writers = ["a", "b", "c", "d"].map(write);
    const done: ReindexResult[] = [];
    try {
      for (let i = 0; i < 5; i++) done.push(await run({ bloatPct: 0, minMb: 0 }));
    } finally {
      going = false;
    }
    const tops = await Promise.all(writers);
    for (const r of done) expect(r.lines, r.lines.join("\n")).toContainEqual(expect.stringMatching(/^✓ rebuilt public\.zz_calls_pkey/));
    expect(errors).toEqual([]);
    expect(during).toBeGreaterThan(50);
    expect((await rows<{ n: number }>(pool, "select count(*)::int as n from public.zz_calls where source <> 'old' group by source order by source")).map((x) => x.n)).toEqual(tops);
    expect((await indexes()).map((i) => [i.name, i.valid])).toEqual([["zz_calls_pkey", true]]);
  }, 60_000);

  it("told to stop in the middle, it gives way and leaves no copy and no mark (exit 75); readers and writers never waited", async () => {
    const before = await names();
    const w = await writer();
    const stop = new AbortController();
    const going = run({ signal: stop.signal });
    await waiting();
    expect((await indexes()).find((i) => i.name === "zz_calls_ref")?.comment).toMatch(new RegExp(`^${MARK} .*Z\nthe calls' own\nindex$`));
    const c = await pool.connect();
    try {
      await c.query("set statement_timeout = '2s'");
      await c.query("select count(*) from public.zz_calls");
      await c.query("insert into public.zz_calls values (-1, 'x', now())");
    } finally {
      c.release(true);
    }
    stop.abort();
    // The clean-up waits for the writer too, so let it go.
    setTimeout(() => void w.end(), 300);
    const r = await going;
    expect(r.exitCode, r.lines.join("\n")).toBe(75);
    expect(r.lines).toContainEqual(expect.stringMatching(/^✓ removed public\.zz_calls_ref_ccnew/));
    expect(r.lines).toContain("⚠ reindex stops at public.zz_calls_ref: it was told to stop");
    expect(await names()).toEqual(before);
    expect((await indexes()).find((i) => i.name === "zz_calls_ref")?.comment).toBe("the calls' own\nindex");
  }, 60_000);

  it("a dump that starts during a rebuild ends it", async () => {
    const w = await writer();
    const going = run();
    await waiting();
    const dump = new pg.Client({ connectionString: t.url, application_name: "pg_dump" });
    await dump.connect();
    try {
      setTimeout(() => void w.end(), 600);
      const r = await going;
      expect(r.exitCode, r.lines.join("\n")).toBe(75);
      expect(r.lines).toContain("⚠ public.zz_calls_ref is left for the next run: a dump or restore is running (pg_dump)");
    } finally {
      await dump.end();
    }
    expect((await names()).filter((n) => n.includes("_cc"))).toEqual([]);
  }, 60_000);

  it("a load that comes to wait for the GTFS write lock, which a rebuild holds, ends it", async () => {
    const w = await writer();
    const going = run();
    await waiting();
    const load = new pg.Client({ connectionString: t.url });
    await load.connect();
    try {
      const got = load.query("select pg_advisory_lock($1::bigint)", [GTFS_WRITE_LOCK]);
      setTimeout(() => void w.end(), 600);
      const r = await going;
      expect(r.exitCode, r.lines.join("\n")).toBe(75);
      expect(r.lines).toContain("⚠ public.zz_calls_ref is left for the next run: a timetable load waits for the GTFS write lock");
      // The load has the lock once the rebuild is gone.
      await got;
      expect((await run()).lines[0]).toBe("⚠ public.zz_calls is left for the next run: a timetable load holds the GTFS write lock");
    } finally {
      await load.end();
    }
  }, 60_000);

  it("a load that waits for the lock is never the one a deadlock ends: the rebuild is, and gives way", async () => {
    const w = await writer();
    // It looks for a load only once a minute here, so the deadlock is what meets it.
    const going = run({ pollMs: 60_000 });
    await waiting();
    const load = new pg.Client({ connectionString: t.url });
    await load.connect();
    try {
      await load.query("begin");
      const got = load.query("select pg_advisory_xact_lock($1::bigint)", [GTFS_WRITE_LOCK]).then(
        () => "locked",
        (e: unknown) => (e as Error).message,
      );
      // Let the rebuild go on at once: it comes to wait for the load's snapshot inside the load's own second.
      await new Promise((r) => setTimeout(r, 100));
      await w.end();
      const r = await going;
      expect(await got).toBe("locked");
      expect(r.exitCode, r.lines.join("\n")).toBe(75);
      expect(r.lines).toContain("⚠ public.zz_calls_ref is left for the next run: a load came to wait for the GTFS write lock");
    } finally {
      await load.end();
    }
    expect((await names()).filter((n) => n.includes("_cc"))).toEqual([]);
  }, 60_000);

  it("when this process is gone the server ends the rebuild and gives the GTFS write lock back, long before the time limit", async () => {
    const w = await writer();
    const { taken, watched } = watchedPool();
    const going = run({ uniqueTables: [], maxMin: 5, pollMs: 60_000 }, watched);
    await waiting();
    expect(await lockHeld()).toBe(1);
    cut(taken[1]);
    expect(await lockFreed()).toBe(0);
    await w.end();
    const r = await going;
    expect(r.exitCode, r.lines.join("\n")).toBe(1);
    expect((await names()).filter((x) => x.includes("_cc"))).toEqual([]);
  }, 60_000);

  it("a cancel that is refused: the rebuild's connection is cut, the server ends it, and the same run removes the copy", async () => {
    const before = await names();
    const w = await writer();
    const { taken, watched } = watchedPool();
    const stop = new AbortController();
    const going = run({ signal: stop.signal, maxMin: 5 }, watched);
    await waiting();
    const c = taken[0] as unknown as { query: (sql: string, p?: unknown[]) => Promise<unknown> };
    const ask = c.query.bind(c);
    let refused = 0;
    c.query = (sql, p) => (sql.includes("pg_cancel_backend") ? (refused++, Promise.reject(new Error("permission denied to cancel query"))) : ask(sql, p));
    stop.abort();
    // The writer it waits for is still open: what ends the rebuild is the server, which sees the cut connection.
    expect(await lockFreed()).toBe(0);
    await w.end();
    const r = await going;
    expect(refused).toBe(1);
    expect(r.exitCode, r.lines.join("\n")).toBe(75);
    expect(r.lines).toContainEqual(expect.stringMatching(/^✓ removed public\.zz_calls_ref_ccnew/));
    expect(r.lines).toContain("⚠ reindex stops at public.zz_calls_ref: it was told to stop");
    expect(await names()).toEqual(before);
    expect((await indexes()).find((i) => i.name === "zz_calls_ref")?.comment).toBe("the calls' own\nindex");
  }, 60_000);

  it("the run's own connection is lost: the rebuild is ended, its mark and copy stay, and the next run removes the copy before it rebuilds", async () => {
    const w = await writer();
    const { taken, watched } = watchedPool();
    const going = run({ maxMin: 5 }, watched);
    await waiting();
    cut(taken[0]);
    expect(await lockFreed()).toBe(0);
    await w.end();
    const r = await going;
    expect(r.exitCode, r.lines.join("\n")).toBe(1);
    expect(r.lines).toContainEqual(expect.stringMatching(/^✗ public\.zz_calls_ref: the clean-up after it did not end/));
    const left = await indexes();
    expect(left.find((i) => i.name === "zz_calls_ref_ccnew")?.valid).toBe(false);
    expect(left.find((i) => i.name === "zz_calls_ref")?.comment).toMatch(new RegExp(`^${MARK}`));
    const next = await run();
    expect(next.exitCode, next.lines.join("\n")).toBe(0);
    expect(next.lines[0]).toMatch(/^✓ removed public\.zz_calls_ref_ccnew/);
    expect(await names()).toEqual(["zz_calls_at", "zz_calls_pkey", "zz_calls_ref"]);
  }, 60_000);

  it("the server's side of the disk check is readable: its kernel, its mounts and the device of its data directory", async () => {
    const s = await one<Side>(pool, SERVER_SIDE_SQL);
    expect(s.boot.trim()).toMatch(/^[0-9a-f-]{36}$/);
    expect(deviceOf(s.mounts, s.path)).toMatch(/^\d+:\d+$/);
  });

  it("a copy its clean-up could not remove in time keeps its mark, and the next run removes it before it rebuilds", async () => {
    const w = await writer();
    const r = await run({ maxMin: 0.02, cleanupMin: 0.01 });
    expect(r.exitCode, r.lines.join("\n")).toBe(1);
    expect(r.lines).toContainEqual(expect.stringMatching(/^✗ public\.zz_calls_ref: the clean-up after it did not end/));
    expect(r.lines).toContain("⚠ reindex stops at public.zz_calls_ref: its 0.02 minutes are over");
    const left = await indexes();
    expect(left.find((i) => i.name === "zz_calls_ref_ccnew")?.valid).toBe(false);
    expect(left.find((i) => i.name === "zz_calls_ref")?.comment).toMatch(new RegExp(`^${MARK}`));
    await w.end();
    const next = await run();
    expect(next.exitCode, next.lines.join("\n")).toBe(0);
    expect(next.lines[0]).toMatch(/^✓ removed public\.zz_calls_ref_ccnew/);
    expect(next.lines.filter((l) => l.startsWith("✓ rebuilt"))).toHaveLength(2);
    expect(await names()).toEqual(["zz_calls_at", "zz_calls_pkey", "zz_calls_ref"]);
  }, 60_000);

  it("a copy somebody else's rebuild left is named and stays, and the table is left alone (exit 4)", async () => {
    const w = await writer();
    const c = await pool.connect();
    try {
      await c.query("set statement_timeout = '700ms'");
      await expect(c.query("reindex index concurrently public.zz_calls_ref")).rejects.toThrow(/statement timeout/);
    } finally {
      c.release(true);
      await w.end();
    }
    const before = await indexes();
    expect(before.map((i) => i.name)).toContain("zz_calls_ref_ccnew");
    const r = await run();
    expect(r.exitCode).toBe(4);
    expect(r.lines[0]).toMatch(/^⚠ public\.zz_calls_ref_ccnew, \d+ MB: invalid and not left by this command; not touched/);
    expect(await indexes()).toEqual(before);
  }, 60_000);

  it("begins nothing beside an open run, a write to an import's table, another index build or another reindex; a finished or old run and a plain read are none of it", async () => {
    const why = async (): Promise<string> => (await run({ bloatPct: 99 })).lines[0] ?? "";
    await pool.query("insert into public.ingest_runs (provider, status, started_at, finished_at) values ('gtfs_roll', 'ok', now(), now()), ('gtfs_roll', 'running', now() - interval '2 days', null), ('other', 'running', now(), null)");
    const reader = await pool.connect();
    await reader.query("begin");
    await reader.query("select * from public.zz_osm_ways");
    expect(await why()).toMatch(/^– /);
    await reader.query("insert into public.zz_osm_ways values (1)");
    expect(await why()).toBe("⚠ public.zz_calls is left for the next run: a session is writing zz_osm_ways");
    await reader.query("rollback");
    reader.release();

    const id = (await one<{ id: string }>(pool, "insert into public.ingest_runs (provider) values ('gtfs_roll') returning id::text")).id;
    expect(await why()).toBe("⚠ public.zz_calls is left for the next run: a run of gtfs_roll is open");
    await pool.query("delete from public.ingest_runs where id = $1::bigint", [id]);

    const migrating = await pool.connect();
    await migrating.query("select pg_advisory_lock($1::bigint)", [MIGRATE_LOCK_KEY]);
    expect(await why()).toBe("⚠ public.zz_calls is left for the next run: a migration is running");
    migrating.release(true);

    const w = await writer();
    const build = new pg.Client({ connectionString: t.url });
    await build.connect();
    const made = build.query("create index concurrently zz_calls_more on public.zz_calls (at)");
    await waiting();
    expect(await why()).toBe("⚠ public.zz_calls is left for the next run: another index build is running on zz_calls");
    await w.end();
    await made;
    await build.end();

    const held = await writer();
    const first = run();
    await waiting();
    expect(await run()).toEqual({ ok: false, exitCode: 75, lines: ["✗ another reindex is running against this database: nothing rebuilt"] });
    await held.end();
    expect((await first).exitCode).toBe(0);
  }, 60_000);

  it("an open run of the ingestor's own ledger counts the same, and a missing or partitioned table is named", async () => {
    await pool.query("insert into ingestor.sources (id, name, domain, provider, config_sha256, status, publisher, country, added_in, licence_id, attribution, trust, schedule, registered_by) values ('gtfs_x', 'x', 'speed_cameras', 'test', repeat('0', 64), 'enabled', 'Test', 'DE', '0.0.1', 'CC-BY-4.0', 'Test', 1, '{}'::jsonb, 'test')");
    await pool.query("insert into ingestor.runs (source_id, status) values ('gtfs_x', 'running')");
    // It waits for the run's end, then rebuilds: a load of some minutes costs no night.
    const waited = run({ waitMin: 1 });
    setTimeout(() => void pool.query("delete from ingestor.runs where source_id = 'gtfs_x'"), 500);
    const done = await waited;
    expect([done.exitCode, done.lines[0]]).toEqual([0, "· public.zz_calls waits, 1 min at most: a run of gtfs_x is open"]);
    expect(done.lines.filter((l) => l.startsWith("✓ rebuilt"))).toHaveLength(2);
    const r = await run({ tables: ["public.zz_none", "public.fuel_prices"], apply: false });
    expect(r.exitCode).toBe(1);
    expect(r.lines.slice(0, 2)).toEqual(["✗ public.zz_none: no such table", "✗ public.fuel_prices: not an ordinary table; name its partitions instead"]);
  }, 60_000);
});
