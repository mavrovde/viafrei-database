/**
 * The pure rules of `reindex` (src/reindex.ts): the size of a fresh index,
 * which index is rebuilt, which copy is our own, and the settings; and the
 * run's order over a planted pool. The rebuilds themselves run against a
 * database in reindex.db.test.ts.
 */
import { describe, expect, it } from "vitest";
import type pg from "pg";
import { loadConfig } from "../src/config.js";
import { freeAt, SERVER_SIDE_SQL } from "../src/disk.js";
import { BUSY_SQL, freshBytes, type Index, INDEXES_SQL, isCopyOf, judgeIndex, MARK, patternOf, reindex, type ReindexOpts, sortIndexes, unmarked } from "../src/reindex.js";
import { DatabaseService } from "../src/service.js";

const MB = 1024 * 1024;
const int8 = { len: 8, align: "d", width: 8, nulls: 0 };
const text = (width: number | null, nulls: number | null = 0): Index["cols"][number] => ({ len: -1, align: "i", width, nulls });
const idx = (name: string, o: Partial<Index> = {}): Index => ({ schema: "public", name, method: "btree", valid: true, unique: false, exclusion: false, rows: 1_000_000, bytes: 100 * MB, fillfactor: 90, comment: null, cols: [int8], ...o });
const limits = { bloatPct: 50, minMb: 10 };

describe("the size of a fresh B-tree", () => {
  it("a bigint key: 20 bytes a row at 90 per cent full, the inner pages and the index's own", () => {
    // 8152 * 0.9 / 20 = 366 a page (PostgreSQL's own 366 for a bigint), 2733 leaves, 28 inner pages, 1 more.
    expect(freshBytes([int8], 1_000_000, 90)).toBe((2733 + 28 + 1) * 8192);
    expect(freshBytes([int8], 1_000_000, 45)).toBeGreaterThan(1.9 * 2733 * 8192);
    expect(freshBytes([int8], 0, 90)).toBe(8192);
  });

  it("aligns a fixed column, not a short text, and counts the null bitmap", () => {
    // One row a tuple of `n` bytes with its line pointer: the pages of a million of them.
    const pagesOf = (n: number): number => {
      const leaves = Math.ceil(1_000_000 / Math.floor((8152 * 0.9) / n));
      return (leaves + Math.ceil(leaves / 100) + 1) * 8192;
    };
    // text 3 then bigint: 8 + 3, up to 16, + 8 = 24, + 4 of line pointer.
    expect(freshBytes([text(3), int8], 1_000_000, 90)).toBe(pagesOf(28));
    expect(freshBytes([int8, text(3)], 1_000_000, 90)).toBe(pagesOf(28));
    // smallint, text 3: 8 + 2 + 3 = 13, up to 16.
    expect(freshBytes([{ len: 2, align: "s", width: 2, nulls: 0 }, text(3)], 1_000_000, 90)).toBe(pagesOf(20));
    // A column with nulls: a header of 16, half the width on average.
    expect(freshBytes([text(16, 0.5)], 1_000_000, 90)).toBe(pagesOf(28));
  });

  it("a tuple wider than a page still takes one page a row, and a column without a width is not guessed", () => {
    expect(freshBytes([text(9000)], 100, 90)).toBe((100 + 1 + 1) * 8192);
    expect(freshBytes([int8, text(null, null)], 100, 90)).toBeNull();
    expect(freshBytes([{ len: 4, align: "i", width: null, nulls: null }], 100, 90)).toBe(3 * 8192);
    expect(freshBytes([{ len: 4, align: "?", width: 4, nulls: 0 }], 100, 90)).toBe(3 * 8192);
  });
});

describe("which index is rebuilt", () => {
  it("the one whose bloat reaches the limit, and no other", () => {
    expect(judgeIndex(idx("a"), limits)).toMatchObject({ rebuild: true, pct: 78, why: "100 MB, about 22 MB fresh, 78 % bloat" });
    expect(judgeIndex(idx("a"), { ...limits, bloatPct: 78 }).rebuild).toBe(true);
    expect(judgeIndex(idx("a"), { ...limits, bloatPct: 79 }).rebuild).toBe(false);
    expect(judgeIndex(idx("a", { bytes: 15 * MB }), limits)).toMatchObject({ rebuild: false, pct: 0 });
  });

  it("a small one, another method, an exclusion constraint, uncounted rows and missing statistics are named and left", () => {
    expect(judgeIndex(idx("a", { bytes: 10 * MB - 1 }), limits)).toMatchObject({ rebuild: false, why: "10 MB, under the 10 MB an index must have" });
    expect(judgeIndex(idx("a", { method: "gist" }), limits)).toMatchObject({ rebuild: false, why: "100 MB, cannot be judged: gist, not a B-tree" });
    expect(judgeIndex(idx("a", { exclusion: true }), limits)).toMatchObject({ rebuild: false, why: "100 MB, cannot be rebuilt concurrently: it holds an exclusion constraint" });
    expect(judgeIndex(idx("a", { rows: -1 }), limits).why).toMatch(/its rows were never counted/);
    expect(judgeIndex(idx("a", { cols: [text(null)] }), limits).why).toMatch(/a column has no statistics/);
  });
});

describe("whose copy it is", () => {
  const long = "x".repeat(63);

  it("a copy's name is its index's, cut to 63 bytes with the suffix", () => {
    expect(isCopyOf("a_ccnew", "a")).toBe(true);
    expect(isCopyOf("a_ccold2", "a")).toBe(true);
    expect(isCopyOf(`${"x".repeat(57)}_ccnew`, long)).toBe(true);
    expect(isCopyOf(`${"x".repeat(56)}_ccnew1`, long)).toBe(true);
    expect(isCopyOf("ab_ccnew", "a")).toBe(false);
    expect(isCopyOf("a_ccnew_b", "a")).toBe(false);
    expect(isCopyOf("a", "a")).toBe(false);
  });

  it("own: invalid and named after a marked index; every other invalid or copy-like one is foreign", () => {
    const s = sortIndexes([
      idx("a", { comment: `${MARK} 2026-12-24T00:00:00Z` }),
      idx("a_ccnew", { valid: false }),
      idx("a_ccold", { valid: false }),
      idx("a_ccnew1", { valid: true }),
      idx("b", { comment: "about b" }),
      idx("b_ccnew", { valid: false }),
      idx("c", { valid: false }),
    ]);
    expect(s.own.map((i) => i.name)).toEqual(["a_ccnew", "a_ccold"]);
    expect(s.foreign.map((i) => i.name)).toEqual(["a_ccnew1", "b_ccnew", "c"]);
    expect(s.rest.map((i) => i.name)).toEqual(["a", "b"]);
  });

  it("the former comment comes back off the mark, or none", () => {
    expect(unmarked(`${MARK} x`)).toBeNull();
    expect(unmarked(`${MARK} x\ntwo\nlines`)).toBe("two\nlines");
  });
});

describe("reindex: the settings", () => {
  const cfg = (env: Record<string, string> = {}): ReturnType<typeof loadConfig>["reindex"] => loadConfig({ DATABASE_URL: "postgresql://x@127.0.0.1/x", ...env }).reindex;

  it("have defaults for all but the tables and the disk's path", () => {
    expect(cfg()).toEqual({
      tables: [],
      uniqueTables: [],
      clientCheckS: 10,
      bloatPct: 50,
      minMb: 100,
      maxMin: 60,
      waitMin: 10,
      cleanupMin: 30,
      reserveGb: 20,
      diskPath: null,
      yieldRuns: ["delfi_static", "gtfs_*", "connect_gtfs", "connect_gtfs_roll", "connect_static", "osm_*", "osm-*"],
      yieldTables: ["osm_*", "stop_times", "trips", "gtfs_*"],
    });
  });

  it("give way to the loads of the timetables, not to the live feeds read every minute", () => {
    const yields = new RegExp(patternOf(cfg({}).yieldRuns));
    for (const load of ["delfi_static", "gtfs_roll", "connect_gtfs", "connect_gtfs_roll", "connect_static", "osm_streets", "osm-berlin"]) expect(yields.test(load), load).toBe(true);
    for (const live of ["connect_gtfs_rt", "delfi_rt_tu", "vbb_rt"]) expect(yields.test(live), live).toBe(false);
  });

  it("take a table with or without its schema, each once, and refuse anything else by the key's name", () => {
    expect(cfg({ VF_DB_REINDEX_TABLES: "stop_times, public.stop_times,domains.lifts" }).tables).toEqual(["public.stop_times", "domains.lifts"]);
    for (const bad of ["a;b", "a.b.c", "a,", "A"]) expect(() => cfg({ VF_DB_REINDEX_TABLES: bad }), bad).toThrow(/^VF_DB_REINDEX_TABLES must be a comma-separated list of tables/);
    expect(() => cfg({ VF_DB_REINDEX_YIELD_RUNS: "a|b" })).toThrow(/^VF_DB_REINDEX_YIELD_RUNS must be/);
    expect(cfg({ VF_DB_REINDEX_YIELD_TABLES: "x*" }).yieldTables).toEqual(["x*"]);
    const out = [["BLOAT_PCT", "9"], ["BLOAT_PCT", "100"], ["MIN_MB", "0"], ["MAX_MIN", "0"], ["MAX_MIN", "1441"], ["WAIT_MIN", "1441"], ["CLEANUP_MIN", "0"], ["RESERVE_GB", "0"], ["CLIENT_CHECK_S", "0"]] as const;
    expect(cfg({ VF_DB_REINDEX_UNIQUE_TABLES: "stop_times" }).uniqueTables).toEqual(["public.stop_times"]);
    for (const [k, v] of out) expect(() => cfg({ [`VF_DB_REINDEX_${k}`]: v }), `${k} ${v}`).toThrow(new RegExp(`^VF_DB_REINDEX_${k} must be between`));
  });

  it("a name's * stands for any characters, and the whole name must fit", () => {
    const re = new RegExp(patternOf(["osm_*", "trips"]));
    expect(["osm_streets", "osm_", "trips", "my_osm_x", "trips2", "trip"].map((n) => re.test(n))).toEqual([true, true, true, false, false, false]);
  });

  it("the free disk is read from the file system of the path", async () => {
    expect(await freeAt("/")).toBeGreaterThan(0);
    await expect(freeAt("/no/such/path")).rejects.toThrow(/ENOENT/);
  });
});

type World = { indexes: Index[]; busy: (string | null)[]; kind?: string | null; reindex?: () => Promise<unknown>; lock?: boolean; gtfs?: boolean; dropFails?: boolean; cancelFails?: boolean };

/** A pool over a small world: the catalogue read, the busy answers in turn (the last one stays), the rebuild, which a cancel ends; each connection reports its loss at once, which must end nothing. */
function world(w: World): { pool: pg.Pool; sent: string[] } {
  const sent: string[] = [];
  let cancel: (e: Error) => void = () => undefined;
  const query = async (sql: string): Promise<{ rows: unknown[] }> => {
    if (sql === INDEXES_SQL) return { rows: w.indexes.map((i) => ({ ...i })) };
    if (sql === SERVER_SIDE_SQL) throw new Error("permission denied for function pg_read_file");
    if (sql === BUSY_SQL) {
      const why = w.busy.length > 1 ? w.busy.shift() : w.busy[0];
      if (why === "ERROR") throw new Error("no answer");
      return { rows: why == null ? [] : [{ why }] };
    }
    if (sql.includes("from pg_class c join pg_namespace")) return { rows: w.kind === null ? [] : [{ oid: "1", kind: w.kind ?? "r" }] };
    if (sql.includes("pg_backend_pid()")) return { rows: [{ pid: 7, locked: w.gtfs !== false }] };
    if (sql.includes("pg_try_advisory_lock($1")) return { rows: [{ ok: w.lock !== false }] };
    sent.push(sql);
    if (sql.startsWith("select pg_cancel_backend") && w.cancelFails === true) throw new Error("connection lost");
    if (sql.startsWith("select pg_cancel_backend")) cancel(new Error("canceling statement due to user request"));
    if (sql.startsWith("reindex") && w.reindex !== undefined) await Promise.race([w.reindex(), new Promise((_, reject) => (cancel = reject))]);
    const comment = /^comment on index "public"\."(\w+)" is (?:null|'([\s\S]*)')$/.exec(sql);
    if (comment !== null) w.indexes = w.indexes.map((i) => (i.name === comment[1] ? { ...i, comment: comment[2] ?? null } : i));
    const drop = /^drop index concurrently if exists "public"\."(\w+)"$/.exec(sql);
    if (drop !== null) {
      if (w.dropFails === true) throw new Error("statement timeout");
      w.indexes = w.indexes.filter((i) => i.name !== drop[1]);
    }
    return { rows: [] };
  };
  return { pool: { connect: () => Promise.resolve({ query, on: (_: string, lost: (e: Error) => void) => lost(new Error("connection terminated")), release: () => {
    sent.push("released");
    // A connection that is cut ends the statement it runs.
    cancel(new Error("Connection terminated"));
  } }) } as unknown as pg.Pool, sent };
}

const opts = (o: Partial<ReindexOpts> = {}): ReindexOpts => ({
  tables: ["public.t"],
  uniqueTables: [],
  clientCheckS: 7,
  bloatPct: 50,
  minMb: 10,
  maxMin: 1,
  waitMin: 0,
  cleanupMin: 2,
  reserveGb: 1,
  diskPath: "/",
  yieldRuns: ["r"],
  yieldTables: ["y"],
  apply: true,
  pollMs: 5,
  free: () => Promise.resolve(1e12),
  ...o,
});
/** The statements that change something. */
const changes = (sent: readonly string[]): string[] => sent.filter((s) => /^(reindex|drop|comment)/.test(s));
const hangs = (): Promise<unknown> => new Promise(() => undefined);

describe("the run", () => {
  it("without tables, or --apply without the disk's path, is a missing setting: exit 2, nothing asked", async () => {
    const w = world({ indexes: [], busy: [null] });
    const none = await reindex(w.pool, opts({ tables: [] }));
    expect([none.exitCode, none.lines[0]]).toEqual([2, "✗ reindex needs VF_DB_REINDEX_TABLES, the tables whose indexes it looks at"]);
    const blind = await reindex(w.pool, opts({ diskPath: null }));
    expect(blind.exitCode).toBe(2);
    expect(blind.lines[0]).toMatch(/^✗ reindex --apply needs VF_DB_REINDEX_DISK_PATH/);
    expect(w.sent).toEqual([]);
  });

  it("a dry run names what it would do and what it leaves, and changes nothing, without a disk path too", async () => {
    const w = world({ indexes: [idx("a"), idx("m", { comment: `${MARK} x`, bytes: 20 * MB }), idx("m_ccnew", { valid: false, bytes: 5 * MB }), idx("s", { bytes: 1 })], busy: ["a dump"] });
    expect(await reindex(w.pool, opts({ apply: false, diskPath: null }))).toEqual({
      ok: true,
      exitCode: 0,
      lines: [
        "· would remove public.m_ccnew, 5 MB: the half-built copy of a rebuild that was broken off",
        "– public.m: 20 MB, about 22 MB fresh, 0 % bloat",
        "– public.s: 0 MB, under the 10 MB an index must have",
        "· would rebuild public.a: 100 MB, about 22 MB fresh, 78 % bloat",
        "✓ reindex: 1 of 1 bloated index(es) to rebuild, 0 failed, 0 foreign leftover(s) (dry run: nothing changed; --apply to act)",
      ],
    });
    expect(w.sent).toEqual(["released"]);
  });

  it("rebuilds the largest gain first, each marked before and unmarked after, its former comment back", async () => {
    const w = world({ indexes: [idx("a", { comment: "about a" }), idx("b", { bytes: 300 * MB })], busy: [null] });
    const live: string[] = [];
    const r = await reindex(w.pool, opts({ log: (l) => live.push(l) }));
    expect(r.exitCode).toBe(0);
    expect(live).toEqual(r.lines);
    expect(r.lines.filter((l) => l.startsWith("✓ rebuilt"))).toEqual(["✓ rebuilt public.b: 300 MB before, 300 MB after, in 0 s", "✓ rebuilt public.a: 100 MB before, 100 MB after, in 0 s"]);
    expect(changes(w.sent).map((s) => s.replace(/begun [^\n']+/, "begun T"))).toEqual([
      `comment on index "public"."b" is '${MARK} T'`,
      'reindex index concurrently "public"."b"',
      'comment on index "public"."b" is null',
      `comment on index "public"."a" is '${MARK} T\nabout a'`,
      'reindex index concurrently "public"."a"',
      `comment on index "public"."a" is 'about a'`,
    ]);
    // No limit on a wait nobody stands behind; the time that is left ends it.
    const at = w.sent.indexOf('reindex index concurrently "public"."b"');
    expect(w.sent[at - 2]).toBe("set lock_timeout = 0");
    const left = Number(/^set statement_timeout = (\d+)$/.exec(w.sent[at - 1] ?? "")?.[1]);
    expect(left).toBeGreaterThan(50_000);
    expect(left).toBeLessThanOrEqual(60_000);
  });

  it("leaves a bloated unique index of a table that may be upserted, and says so; one of a table that is named is rebuilt", async () => {
    const w = world({ indexes: [idx("a"), idx("k", { unique: true })], busy: [null] });
    const r = await reindex(w.pool, opts());
    expect(r.exitCode).toBe(0);
    expect(r.lines[0]).toBe("– public.k: 100 MB, about 22 MB fresh, 78 % bloat; unique, so not rebuilt while the table may be upserted (VF_DB_REINDEX_UNIQUE_TABLES)");
    expect(w.sent.filter((s) => s.startsWith("reindex"))).toEqual(['reindex index concurrently "public"."a"']);
    await reindex(w.pool, opts({ uniqueTables: ["public.t"] }));
    expect(w.sent).toContain('reindex index concurrently "public"."k"');
    // The server is told to watch for our death before anything else on that session.
    const told = w.sent.indexOf("set client_connection_check_interval = '7s'");
    expect(told).toBeGreaterThanOrEqual(0);
    expect(told).toBeLessThan(w.sent.findIndex((s) => s.startsWith("comment")));
  });

  it("removes its own copy before anything else, and leaves a table with somebody else's alone (exit 4)", async () => {
    const own = world({ indexes: [idx("a", { comment: `${MARK} x` }), idx("a_ccnew", { valid: false })], busy: [null] });
    const r = await reindex(own.pool, opts());
    expect(r.exitCode).toBe(0);
    expect(changes(own.sent)[0]).toBe('drop index concurrently if exists "public"."a_ccnew"');
    expect(r.lines[0]).toBe("✓ removed public.a_ccnew, 100 MB: the half-built copy of a rebuild that was broken off");
    const other = world({ indexes: [idx("a"), idx("a_ccnew", { valid: false }), idx("a_ccold")], busy: [null] });
    const f = await reindex(other.pool, opts());
    expect(f).toMatchObject({ ok: false, exitCode: 4 });
    expect(f.lines.slice(0, 2)).toEqual([
      "⚠ public.a_ccnew, 100 MB: invalid and not left by this command; not touched, public.t is left alone until somebody has looked",
      "⚠ public.a_ccold, 100 MB: named like the copy of a rebuild and not left by this command; not touched, public.t is left alone until somebody has looked",
    ]);
    expect(changes(other.sent)).toEqual([]);
  });

  it("needs room for the index, or twice its fresh size, and the reserve (exit 1); a read that fails is not room", async () => {
    const need = 100 * MB + 1024 * MB;
    const w = world({ indexes: [idx("a")], busy: [null] });
    const r = await reindex(w.pool, opts({ free: () => Promise.resolve(need - 1) }));
    expect(r.exitCode).toBe(1);
    expect(r.lines[0]).toBe("✗ public.a: not rebuilt, 1124 MB of disk free and 1124 MB needed (100 MB, about 22 MB fresh, 78 % bloat)");
    expect((await reindex(w.pool, opts({ diskPath: "/no/such/path", free: freeAt }))).lines[0]).toMatch(/^✗ public\.a: ENOENT/);
    expect(changes(w.sent)).toEqual([]);
    expect((await reindex(w.pool, opts({ free: () => Promise.resolve(need) }))).exitCode).toBe(0);
    // Little bloat: twice the fresh size is more than the index.
    const lean = world({ indexes: [idx("a", { bytes: 27 * MB })], busy: [null] });
    expect((await reindex(lean.pool, opts({ bloatPct: 10, free: () => Promise.resolve(1024 * MB + 40 * MB) }))).exitCode).toBe(1);
    // Without a reader of its own it asks whether the path is on the database's disk, and refuses when it cannot know.
    const { free, ...real } = opts();
    expect(free).toBeDefined();
    const before = changes(w.sent).length;
    expect(await reindex(w.pool, real)).toEqual({ ok: false, exitCode: 2, lines: ["✗ VF_DB_REINDEX_DISK_PATH does not show the database's disk: permission denied for function pg_read_file; nothing rebuilt"] });
    expect(changes(w.sent)).toHaveLength(before);
  });

  it("without a wait it gives way before a table, before an index and for the GTFS lock (exit 75); a second run is refused", async () => {
    const first = world({ indexes: [idx("a")], busy: ["a dump"] });
    expect(await reindex(first.pool, opts())).toEqual({ ok: false, exitCode: 75, lines: ["⚠ public.t is left for the next run: a dump", "⚠ reindex: 0 of 0 bloated index(es) rebuilt, 0 failed, 0 foreign leftover(s), 1 left for the next run"] });
    const second = world({ indexes: [idx("a")], busy: [null, "a run"] });
    const s = await reindex(second.pool, opts());
    expect([s.exitCode, s.lines[0]]).toEqual([75, "⚠ public.a is left for the next run: a run"]);
    const load = world({ indexes: [idx("a")], busy: [null], gtfs: false });
    const l = await reindex(load.pool, opts());
    expect([l.exitCode, l.lines[1]]).toEqual([75, "⚠ public.a is left for the next run: a timetable load holds the GTFS write lock"]);
    const twice = world({ indexes: [idx("a")], busy: [null], lock: false });
    expect(await reindex(twice.pool, opts())).toEqual({ ok: false, exitCode: 75, lines: ["✗ another reindex is running against this database: nothing rebuilt"] });
    const over = world({ indexes: [idx("a")], busy: [null] });
    expect((await reindex(over.pool, opts({ maxMin: 0 }))).lines).toEqual(["⚠ reindex stops before public.t: its 0 minutes are over"]);
    for (const w of [first, second, load, twice, over]) expect(changes(w.sent)).toEqual([]);
  });

  it("waits for what is in the way, says so once, and goes on when it has ended", async () => {
    const w = world({ indexes: [idx("a")], busy: ["a load", "a load", null, "a dump", null] });
    const live: string[] = [];
    const r = await reindex(w.pool, opts({ waitMin: 1, log: (l) => live.push(l) }));
    expect(r.exitCode, r.lines.join("\n")).toBe(0);
    expect(live).toEqual([
      "· public.t waits, 1 min at most: a load",
      "· public.a waits, 1 min at most: a dump",
      "· rebuilding public.a: 100 MB, about 22 MB fresh, 78 % bloat",
      "✓ rebuilt public.a: 100 MB before, 100 MB after, in 0 s",
      "✓ reindex: 1 of 1 bloated index(es) rebuilt, 0 failed, 0 foreign leftover(s)",
    ]);
  });

  it("a wait that is over leaves that index for the next run, and the next index has its turn (exit 75)", async () => {
    const w: World = { indexes: [idx("a"), idx("b")], busy: [null, "a load"] };
    const p = world(w);
    // The load ends once the first index was given up.
    const log = (l: string): void => {
      if (l.startsWith("⚠ public.a")) w.busy = [null];
    };
    const r = await reindex(p.pool, opts({ waitMin: 0.001, log }));
    expect(r.lines.slice(0, 3)).toEqual(["· public.a waits, 0.001 min at most: a load", "⚠ public.a is left for the next run: a load", "· rebuilding public.b: 100 MB, about 22 MB fresh, 78 % bloat"]);
    expect([r.exitCode, r.lines.at(-1)]).toEqual([75, "⚠ reindex: 1 of 2 bloated index(es) rebuilt, 0 failed, 0 foreign leftover(s), 1 left for the next run"]);
    expect(p.sent.filter((s) => s.startsWith("reindex"))).toEqual(['reindex index concurrently "public"."b"']);
  });

  it("the time limit and a stop end a wait and with it the run, without waiting for the next look", async () => {
    const late = await reindex(world({ indexes: [idx("a"), idx("b")], busy: [null, "a load"] }).pool, opts({ waitMin: 5, maxMin: 0.001, pollMs: 60_000 }));
    expect([late.exitCode, late.lines[1]]).toEqual([75, "⚠ reindex stops at public.a: its 0.001 minutes are over"]);
    expect(late.lines).toHaveLength(3);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 20);
    const told = await reindex(world({ indexes: [idx("a")], busy: ["a load"] }).pool, opts({ waitMin: 5, pollMs: 60_000, signal: stop.signal }));
    expect(told).toEqual({ ok: false, exitCode: 75, lines: ["· public.t waits, 5 min at most: a load", "⚠ reindex stops before public.t: it was told to stop"] });
  });

  it("a dump that starts during a rebuild cancels it, the copy goes, and beside the dump no other index is begun", async () => {
    const w: World = { indexes: [idx("a"), idx("b")], busy: [null, null, null, "a dump"] };
    w.reindex = () => {
      w.indexes = [...w.indexes, idx("a_ccnew", { valid: false })];
      return hangs();
    };
    const p = world(w);
    const r = await reindex(p.pool, opts());
    expect(r.exitCode).toBe(75);
    expect(r.lines.slice(1)).toEqual([
      "✓ removed public.a_ccnew, 100 MB: the half-built copy of a rebuild that was broken off",
      "⚠ public.a is left for the next run: a dump",
      "⚠ public.b is left for the next run: a dump",
      "⚠ reindex: 0 of 2 bloated index(es) rebuilt, 0 failed, 0 foreign leftover(s), 2 left for the next run",
    ]);
    expect(p.sent.filter((s) => s.startsWith("reindex"))).toHaveLength(1);
    expect(changes(p.sent).at(-1)).toBe('comment on index "public"."a" is null');
  });

  it("cuts the rebuild's connection when the cancel cannot be sent, once, and gives way without waiting for the time limit", async () => {
    // It never ends by itself.
    const w = world({ indexes: [idx("a")], busy: [null, null, "a dump is running"], cancelFails: true, reindex: hangs });
    const r = await reindex(w.pool, opts());
    expect([r.exitCode, r.lines[1]]).toEqual([75, "⚠ public.a is left for the next run: a dump is running"]);
    expect(w.sent.filter((s) => s.startsWith("select pg_cancel_backend"))).toHaveLength(1);
    // The rebuild's connection and, at the end, the run's own: a connection released twice throws.
    expect(w.sent.filter((s) => s === "released")).toHaveLength(2);
  });

  it("ends with the rebuild, before its first wait or during it, not with the next look", async () => {
    for (const rebuild of [undefined, () => new Promise((r) => setTimeout(r, 20))]) {
      const w = world({ indexes: [idx("a")], busy: [null], ...(rebuild === undefined ? {} : { reindex: rebuild }) });
      const from = performance.now();
      expect((await reindex(w.pool, opts({ pollMs: 1_500 }))).exitCode).toBe(0);
      expect(performance.now() - from).toBeLessThan(1_000);
    }
  });

  it("a check that cannot be made during a rebuild ends it too", async () => {
    const w = world({ indexes: [idx("a")], busy: [null, null, "ERROR"], reindex: hangs });
    expect((await reindex(w.pool, opts())).lines[1]).toBe("⚠ public.a is left for the next run: the check for a dump, a load or an import failed (no answer)");
  });

  it("stops when it is told to, before and during a rebuild, without waiting for the next look", async () => {
    const stop = new AbortController();
    const w = world({
      indexes: [idx("a"), idx("b")],
      busy: [null],
      reindex: () => {
        setTimeout(() => stop.abort(), 20);
        return hangs();
      },
    });
    const r = await reindex(w.pool, opts({ signal: stop.signal, pollMs: 60_000 }));
    expect([r.exitCode, r.lines[1]]).toEqual([75, "⚠ reindex stops at public.a: it was told to stop"]);
    expect((await reindex(w.pool, opts({ signal: stop.signal }))).lines).toEqual(["⚠ reindex stops before it began: it was told to stop"]);
    // Told while the rebuild was being sent: seen at once, and no event is waited for.
    const early = new AbortController();
    const e = world({
      indexes: [idx("a")],
      busy: [null],
      reindex: () => {
        early.abort();
        return hangs();
      },
    });
    expect((await reindex(e.pool, opts({ signal: early.signal, pollMs: 60_000 }))).exitCode).toBe(75);
  });

  it("the time limit ends a rebuild (exit 75)", async () => {
    const w = world({ indexes: [idx("a")], busy: [null], reindex: () => new Promise((_, reject) => setTimeout(() => reject(new Error("canceling statement due to statement timeout")), 80)) });
    const r = await reindex(w.pool, opts({ maxMin: 0.001 }));
    expect([r.exitCode, r.lines[1]]).toEqual([75, "⚠ reindex stops at public.a: its 0.001 minutes are over"]);
  });

  it("a deadlock with a load that came to wait is a reason to give way, not a failure, and this session is the one that looks first", async () => {
    const w = world({ indexes: [idx("a"), idx("b")], busy: [null], reindex: () => Promise.reject(Object.assign(new Error("deadlock detected"), { code: "40P01" })) });
    const r = await reindex(w.pool, opts());
    expect([r.exitCode, r.lines[1]]).toEqual([75, "⚠ public.a is left for the next run: a load came to wait for the GTFS write lock"]);
    expect(w.sent.indexOf("set deadlock_timeout = '10ms'")).toBeLessThan(w.sent.findIndex((s) => s.startsWith("reindex")));
    expect(w.sent).toContain("set deadlock_timeout = '10ms'");
  });

  it("a rebuild that fails is a failure, its mark is taken off, and the next index is rebuilt; a table that is none is named (exit 1)", async () => {
    let n = 0;
    const w = world({ indexes: [idx("a"), idx("b")], busy: [null], reindex: () => (n++ === 0 ? Promise.reject(new Error("could not extend file")) : Promise.resolve()) });
    const r = await reindex(w.pool, opts());
    expect(r.exitCode).toBe(1);
    expect(r.lines).toContain("✗ public.a: could not extend file");
    expect(r.lines.at(-1)).toBe("✗ reindex: 1 of 2 bloated index(es) rebuilt, 1 failed, 0 foreign leftover(s)");
    expect(changes(w.sent).filter((s) => s.endsWith("is null"))).toHaveLength(2);
    expect((await reindex(world({ indexes: [], busy: [null], kind: null }).pool, opts())).lines[0]).toBe("✗ public.t: no such table");
    const parent = await reindex(world({ indexes: [], busy: [null], kind: "p" }).pool, opts());
    expect([parent.exitCode, parent.lines[0]]).toEqual([1, "✗ public.t: not an ordinary table; name its partitions instead"]);
  });

  it("a clean-up that does not end stops the run and keeps the mark for the next one (exit 1)", async () => {
    const w: World = { indexes: [idx("a"), idx("b")], busy: [null], dropFails: true };
    w.reindex = () => {
      w.indexes = [...w.indexes, idx("a_ccnew", { valid: false })];
      return Promise.reject(new Error("deadlock detected"));
    };
    const p = world(w);
    const r = await reindex(p.pool, opts());
    expect(r.exitCode).toBe(1);
    expect(r.lines.slice(1, 3)).toEqual([
      "✗ public.a: the clean-up after it did not end (statement timeout); its mark stays, and the next run removes what is left before anything else",
      "⚠ reindex stops at public.a: a clean-up is open",
    ]);
    expect(p.sent).toContain("set statement_timeout = 120000");
    expect(p.sent.filter((s) => s.startsWith("comment"))).toHaveLength(1);
    expect(p.sent.filter((s) => s.startsWith("reindex"))).toHaveLength(1);
    // The next run, with the drop working: the copy goes first.
    const next = world({ indexes: w.indexes, busy: [null] });
    expect((await reindex(next.pool, opts())).lines[0]).toBe("✓ removed public.a_ccnew, 100 MB: the half-built copy of a rebuild that was broken off");
  });

  it("the service gives the run its settings, its log and the signal", async () => {
    const w = world({ indexes: [idx("a", { bytes: 200 * MB })], busy: [null] });
    const seen: string[] = [];
    const log = { info: (_: object, m: string) => void seen.push(m), warn: () => undefined, error: () => undefined };
    const pool = { connect: () => w.pool.connect(), query: () => Promise.reject(new Error("no ledger here")) } as unknown as pg.Pool;
    const config = loadConfig({ DATABASE_URL: "postgresql://x@127.0.0.1/x", VF_DB_REINDEX_TABLES: "t", VF_DB_REINDEX_DISK_PATH: "/", VF_DB_REINDEX_BLOAT_PCT: "99" });
    const s = new DatabaseService({ config, log, pool, files: [] });
    // The service puts nothing in the place of the file system.
    expect(await s.reindex("cli", true)).toMatchObject({ action: "reindex", subject: "apply", ok: false, exitCode: 2 });
    expect(await s.reindex("cli", true, AbortSignal.abort())).toMatchObject({ exitCode: 75 });
    const r = await s.reindex("cli", false);
    expect(r).toMatchObject({ action: "reindex", subject: "dry-run", ok: true, exitCode: 0 });
    expect(r.lines[0]).toBe("– public.a: 200 MB, about 22 MB fresh, 89 % bloat");
    expect(seen).toContain("– public.a: 200 MB, about 22 MB fresh, 89 % bloat");
  });
});
