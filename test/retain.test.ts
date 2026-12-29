/**
 * The pure rules of `partitions retain` (src/retain.ts) and of `reclaim`'s
 * preconditions (src/reclaim.ts): the windows on their calendars, the maker's
 * band, the limit of a run, the leftovers, and each refusal.
 * The statements themselves run against a database in db-owned-maintenance.db.test.ts.
 */
import { describe, expect, it } from "vitest";
import type pg from "pg";
import { loadConfig } from "../src/config.js";
import { addDays, archiveCutoff, berlinDay, dayOf, dropStamped, DUMPING_SQL, LEFTOVER_SQL, noArchiveCutoff, planRetain, retain, SCAN_SQL, type Retained } from "../src/retain.js";
import { DatabaseService } from "../src/service.js";
import { refusals } from "../src/reclaim.js";

const at = (iso: string): Date => new Date(iso);
const day = (d: string): { lo: Date; hi: Date } => ({ lo: at(`${d}T00:00:00Z`), hi: at(`${addDays(d, 1)}T00:00:00Z`) });
const part = (parent: string, d: string, o: Partial<Retained> = {}): Retained => ({
  schema: "public",
  parent,
  partition: `${parent}_${d.replaceAll("-", "")}`,
  keepDays: 1,
  archive: false,
  ...day(d),
  pending: false,
  hasRow: true,
  ...o,
});

describe("the calendars", () => {
  it("a partition name gives its day only when it spells a real one", () => {
    expect(dayOf("transit_delays_20261119")).toBe("2026-11-19");
    expect(dayOf("transit_delays_20260230")).toBeNull();
    expect(dayOf("transit_delays_default")).toBeNull();
    expect(dayOf("Transit_20261119")).toBeNull();
  });

  it("the no-archive window counts on the Berlin calendar, the archive window on the UTC one", () => {
    // 23:30 UTC on 11-19 is 00:30 on 11-20 in Berlin.
    const late = at("2026-11-19T23:30:00Z");
    expect(berlinDay(late)).toBe("2026-11-20");
    expect(noArchiveCutoff(late, 1)).toBe("2026-11-18");
    expect(noArchiveCutoff(at("2026-11-19T12:00:00Z"), 1)).toBe("2026-11-17");
    expect(archiveCutoff(late, 14)).toBe("2026-11-05");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("both windows at the turn of a year and at both clock changes, a minute before and at midnight in Berlin", () => {
    // now, the newest day a window of 1 day may drop (Berlin), the newest one of 14 days (UTC).
    const cases = [
      ["2026-12-31T22:59:00Z", "2026-12-29", "2026-12-17"],
      ["2026-12-31T23:00:00Z", "2026-12-30", "2026-12-17"],
      ["2027-01-01T00:00:00Z", "2026-12-30", "2026-12-18"],
      // The clocks go forward on 29 March 2026: midnight in Berlin is 23:00 UTC before it and 22:00 UTC after it.
      ["2026-03-28T22:59:00Z", "2026-03-26", "2026-03-14"],
      ["2026-03-28T23:00:00Z", "2026-03-27", "2026-03-14"],
      ["2026-03-29T21:59:00Z", "2026-03-27", "2026-03-15"],
      ["2026-03-29T22:00:00Z", "2026-03-28", "2026-03-15"],
      // They go back on 25 October 2026.
      ["2026-10-24T21:59:00Z", "2026-10-22", "2026-10-10"],
      ["2026-10-24T22:00:00Z", "2026-10-23", "2026-10-10"],
      ["2026-10-25T22:59:00Z", "2026-10-23", "2026-10-11"],
      ["2026-10-25T23:00:00Z", "2026-10-24", "2026-10-11"],
    ] as const;
    for (const [now, berlin, utc] of cases) {
      expect([noArchiveCutoff(at(now), 1), archiveCutoff(at(now), 14)], now).toEqual([berlin, utc]);
      const days = Array.from({ length: 20 }, (_, n) => addDays(now.slice(0, 10), -n));
      const newest = (o: Partial<Retained>): string | undefined => planRetain(days.map((d) => part("x_ticks", d, o)), [], at(now)).steps[0]?.day;
      expect([newest({ keepDays: 1 }), newest({ keepDays: 14, archive: true })], now).toEqual([berlin, utc]);
    }
  });
});

describe("planRetain", () => {
  const now = at("2026-11-19T12:00:00Z");

  it("drops a no-archive day past keep + 1 Berlin days, keeps the newer, and inside the maker's three days back keeps an empty one", () => {
    const p = planRetain(
      [part("transit_delays", "2026-11-18"), part("transit_delays", "2026-11-17"), part("transit_delays", "2026-11-16", { hasRow: false }), part("transit_delays", "2026-11-15", { hasRow: false })],
      [],
      now,
    );
    expect(p.steps.map((s) => (s.kind === "drop-leftover" ? s.l.relation : `${s.kind} ${s.r.partition}`))).toEqual(["drop-unarchived transit_delays_20261117", "drop-unarchived transit_delays_20261115"]);
    expect({ kept: p.kept, left: p.left, lines: p.lines }).toEqual({ kept: 2, left: 0, lines: [] });
  });

  const names = (p: ReturnType<typeof planRetain>): string[] => p.steps.map((s) => (s.kind === "drop-leftover" ? s.l.relation : `${s.kind} ${s.r.schema}.${s.r.partition}`));

  it("a day of a table that was archived goes at keep_days UTC days, with its rows and with no dump asked for; the day before that stays", () => {
    const a = { archive: true, keepDays: 28 };
    const p = planRetain([part("fuel_prices", "2026-10-23", a), part("fuel_prices", "2026-10-22", a), part("fuel_prices", "2026-10-21", a), part("parking_occupancy", "2026-11-05", { archive: true, keepDays: 14, schema: "domains" })], [], now);
    expect(names(p)).toEqual(["drop-archived public.fuel_prices_20261022", "drop-archived public.fuel_prices_20261021", "drop-archived domains.parking_occupancy_20261105"]);
    expect([p.kept, p.lines]).toEqual([1, []]);
    expect(SCAN_SQL).not.toMatch(/partition_archives/);
  });

  it("never drops a day inside a window of any length, on either calendar", () => {
    for (const hour of ["00:05", "23:30"]) {
      const t = at(`2026-11-19T${hour}:00Z`);
      for (const archive of [false, true]) {
        for (const keepDays of [1, 14, 28]) {
          const days = Array.from({ length: 40 }, (_, n) => addDays("2026-11-22", -n));
          const gone = planRetain(days.map((d) => part("x_ticks", d, { archive, keepDays })), [], t, 1000).steps.map((x) => x.day);
          const newest = archive ? addDays("2026-11-19", -keepDays) : addDays(berlinDay(t), -(keepDays + 1));
          expect(gone, `${hour} ${String(archive)} ${String(keepDays)}`).toEqual(days.filter((d) => d <= newest));
        }
      }
    }
  });

  it("never drops today's day or a later one, even for a window of no day", () => {
    const late = at("2026-11-19T23:30:00Z");
    const o = { keepDays: -5 };
    const p = planRetain(["2026-11-21", "2026-11-20", "2026-11-19", "2026-11-18"].flatMap((d) => [part("a", d, o), part("b", d, { ...o, archive: true })]), [
      { schema: "public", table: "a", relation: "a_20261119", keepDays: -5 },
      { schema: "public", table: "a", relation: "a_20261118", keepDays: -5 },
    ], late);
    expect(names(p)).toEqual(["drop-unarchived public.a_20261118", "drop-archived public.b_20261118", "a_20261118"]);
  });

  it("drops so many days a run and no more, the oldest first, and says how many it left", () => {
    const days = ["2026-11-10", "2026-11-08", "2026-11-09", "2026-11-07"];
    const p = planRetain(days.map((d) => part("transit_delays", d)), [{ schema: "public", table: "x", relation: "x_20261106", keepDays: 1 }], now, 3);
    expect(p.steps.map((s) => s.day)).toEqual(["2026-11-08", "2026-11-07", "2026-11-06"]);
    expect([p.left, p.kept]).toEqual([2, 0]);
    expect(planRetain(Array.from({ length: 70 }, (_, n) => part("a", addDays("2026-11-01", -n))), [], now).left).toBe(10);
  });

  it("touches no partition whose name is no day or whose range is not exactly that UTC day", () => {
    const p = planRetain(
      [
        part("transit_delays", "2026-11-01", { partition: "transit_delays_old" }),
        part("transit_delays", "2026-11-01", { lo: null }),
        part("transit_delays", "2026-11-01", { hi: null }),
        part("transit_delays", "2026-11-01", { lo: at("2026-11-01T01:00:00Z") }),
        part("transit_delays", "2026-11-01", { hi: at("2026-11-08T00:00:00Z") }),
      ],
      [],
      now,
    );
    expect(p.steps).toEqual([]);
    expect(p.kept).toBe(0);
    expect(p.lines).toHaveLength(5);
    for (const l of p.lines) expect(l).toMatch(/not a <table>_YYYYMMDD partition of exactly that UTC day; not touched$/);
  });

  it("drops a detached leftover past its window and leaves a newer one or one whose name is no day", () => {
    const p = planRetain(
      [],
      [
        { schema: "public", table: "transit_delays", relation: "transit_delays_20261110", keepDays: 1 },
        { schema: "public", table: "transit_delays", relation: "transit_delays_20261118", keepDays: 1 },
        { schema: "public", table: "transit_delays", relation: "transit_delays_20261332", keepDays: 1 },
      ],
      now,
    );
    expect(p.steps).toEqual([{ kind: "drop-leftover", l: { schema: "public", table: "transit_delays", relation: "transit_delays_20261110", keepDays: 1 }, day: "2026-11-10" }]);
  });

  it("an empty day inside the maker's three days back stays, of a table that was archived too", () => {
    const dom = (d: string): Retained => part("parking_occupancy", d, { schema: "domains", keepDays: 1, archive: true, hasRow: false });
    const p = planRetain([dom("2026-11-17"), dom("2026-11-16"), dom("2026-11-15")], [], now);
    expect([names(p), p.kept]).toEqual([["drop-archived domains.parking_occupancy_20261115"], 2]);
  });

  // A text guard only: the behaviour is proved by day 7 in db-owned-maintenance.db.test.ts.
  it("finds a no-archive leftover whatever partition_archives says of its day: the drop stamps a row it has, it never waits on one", () => {
    expect(LEFTOVER_SQL).not.toMatch(/partition_archives/);
    expect(LEFTOVER_SQL).toMatch(/not r\.archive/);
  });
});

describe("reclaim's preconditions", () => {
  const fine = { stale: 0, queued: 0, open_runs: 0, locked: true };
  const noon = at("2026-11-19T12:00:00Z");

  it("none when the prune is done, no load runs, the lock was taken and it is outside the load window", () => {
    expect(refusals(fine, noon)).toEqual([]);
    expect(refusals(fine, at("2026-11-19T21:59:00Z"))).toEqual([]);
    expect(refusals(fine, at("2026-11-19T23:31:00Z"))).toEqual([]);
  });

  it("one line per precondition that does not hold", () => {
    expect(refusals({ stale: 3, queued: 2, open_runs: 1, locked: false }, at("2026-11-19T22:00:00Z"))).toEqual([
      "the prune is not done: 3 stale trip(s) are still in trips",
      "the prune is not done: 2 retired trip(s) still have stop times to delete",
      "1 delfi_static/gtfs_roll run(s) are open: a load is running",
      "the GTFS write lock is held (a load or the catch-up prune)",
      "it is 22:00 UTC, inside the GTFS load window (22:00-23:30 UTC)",
    ]);
    expect(refusals(fine, at("2026-11-19T23:30:00Z"))).toEqual(["it is 23:30 UTC, inside the GTFS load window (22:00-23:30 UTC)"]);
  });
});

describe("dropStamped", () => {
  it("rethrows the drop's error even when the rollback fails too, and always releases", async () => {
    const sent: string[] = [];
    let released = 0;
    const client = {
      query: (sql: string) => {
        sent.push(sql);
        return sql.startsWith("drop table") || sql === "rollback" ? Promise.reject(new Error(sql === "rollback" ? "gone" : "lock timeout")) : Promise.resolve({ rows: [] });
      },
      release: () => void (released += 1),
    };
    const pool = { connect: () => Promise.resolve(client) } as unknown as pg.Pool;
    await expect(dropStamped(pool, "transit_delays_20261110", "transit_delays", "2026-11-10", false)).rejects.toThrow("lock timeout");
    expect(sent.at(-1)).toBe("rollback");
    expect(released).toBe(1);
  });

  /** A pool whose client takes `slow[k]` ms over the statement that starts with k. */
  const timed = (sent: string[], slow: Readonly<Record<string, number>>): pg.Pool =>
    ({
      connect: () =>
        Promise.resolve({
          query: async (sql: string) => {
            sent.push(sql);
            const ms = Object.entries(slow).find(([k]) => sql.startsWith(k))?.[1] ?? 0;
            if (ms > 0) await new Promise((r) => setTimeout(r, ms));
            return { rows: [] };
          },
          release: () => undefined,
        }),
    }) as unknown as pg.Pool;

  it("takes each lock by a statement of its own under the limit given, the parent's before the day's, and counts those waits alone", async () => {
    const sent: string[] = [];
    const waited = await dropStamped(timed(sent, { 'lock table only "public"."fuel_prices" ': 60, "alter table": 200, "drop table": 200 }), "fuel_prices_20261110", "fuel_prices", "2026-11-10", true, 750);
    expect(sent.filter((s) => /^(set|lock|alter|drop)/.test(s))).toEqual([
      "set local lock_timeout = 750",
      'lock table only "public"."fuel_prices" in access exclusive mode',
      'lock table only "public"."fuel_prices_20261110" in access exclusive mode',
      'alter table "public"."fuel_prices" detach partition "public"."fuel_prices_20261110"',
      'drop table "public"."fuel_prices_20261110"',
    ]);
    expect(waited).toBeGreaterThanOrEqual(55);
    expect(waited).toBeLessThan(200);
  });

  it("names the lock it did not get and the limit; another error of the lock statement passes as it is", async () => {
    const refusing = (code: string): pg.Pool =>
      ({
        connect: () => Promise.resolve({ query: (sql: string) => (sql.startsWith("lock") ? Promise.reject(Object.assign(new Error("no"), { code })) : Promise.resolve({ rows: [] })), release: () => undefined }),
      }) as unknown as pg.Pool;
    await expect(dropStamped(refusing("55P03"), "a_20261110", "a", "2026-11-10", false, 400)).rejects.toThrow(/^no: no access exclusive lock on a_20261110 within 400 ms$/);
    await expect(dropStamped(refusing("42P01"), "a_20261110", "a", "2026-11-10", false, 400)).rejects.toThrow(/^no$/);
  });

  it("reads no row of the day, stamps the old ledger for a day of schema public, and never touches it for another schema's", async () => {
    const sent: string[] = [];
    await dropStamped(timed(sent, {}), "a_20261110", "a", "2026-11-10", true, 400, "domains");
    expect(sent).toContain('drop table "domains"."a_20261110"');
    expect(sent.join("\n")).not.toMatch(/partition_archives|"public"|count\(/);
    sent.length = 0;
    await dropStamped(timed(sent, {}), "a_20261110", "a", "2026-11-10", true, 400);
    expect(sent.filter((x) => x.includes("partition_archives"))).toEqual([expect.stringMatching(/^update public\.partition_archives set dropped_at = now\(\)/)]);
    expect(sent.join("\n")).not.toMatch(/count\(/);
  });

  it("without a limit given waits 3 s at most for each lock, and a day already detached locks itself alone", async () => {
    const sent: string[] = [];
    await dropStamped(timed(sent, {}), "transit_delays_20261110", "transit_delays", "2026-11-10", false);
    expect(sent.filter((s) => /^(set|lock)/.test(s))).toEqual(["set local lock_timeout = 3000", 'lock table only "public"."transit_delays_20261110" in access exclusive mode']);
  });
});

describe("the limit of retain's lock waits", () => {
  it("the service hands the setting to every drop, and the drop's line says how long it waited", async () => {
    const sent: string[] = [];
    const query = (sql: string): Promise<{ rows: unknown[] }> => {
      sent.push(sql);
      return Promise.resolve({ rows: sql === SCAN_SQL ? [part("transit_delays", "2126-11-19")] : sql === LEFTOVER_SQL ? [{ schema: "public", table: "transit_delays", relation: "transit_delays_20261110", keepDays: 1 }] : [] });
    };
    const pool = { query, connect: () => Promise.resolve({ query, release: () => undefined }) } as unknown as pg.Pool;
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const s = new DatabaseService({ config: loadConfig({ DATABASE_URL: "postgresql://x@127.0.0.1/x", VF_DB_RETAIN_LOCK_TIMEOUT_MS: "750" }), log, pool, files: [] });
    const r = await s.retainPartitions("cli", true);
    expect(sent).toContain("set local lock_timeout = 750");
    expect(r.lines).toContainEqual(expect.stringMatching(/^✓ dropped transit_delays_20261110 \(detached leftover\), waited \d+ ms for the locks on the table and its day$/));
  });

  it("a day a dump is reading is named and left before any lock is asked for; the others go, and the run is no failure", async () => {
    const sent: string[] = [];
    const query = (sql: string, args?: readonly unknown[]): Promise<{ rows: unknown[] }> => {
      sent.push(sql);
      if (sql === SCAN_SQL) return Promise.resolve({ rows: [part("a", "2026-11-01", { archive: true }), part("b", "2026-11-01", { archive: true })] });
      return Promise.resolve({ rows: sql === DUMPING_SQL && args?.[0] === '"public"."a_20261101"' ? [{}] : [] });
    };
    const pool = { query, connect: () => Promise.resolve({ query, release: () => undefined }) } as unknown as pg.Pool;
    const res = await retain(pool, { apply: true, now: at("2026-11-19T12:00:00Z") });
    expect(res.lines[0]).toBe("– a_20261101: a dump is reading it; left for the next run");
    expect(res.lines.at(-1)).toBe("✓ partitions retain: 1 dropped, 0 failed, 0 kept, 1 left for the next run");
    expect(res.exitCode).toBe(0);
    expect(sent.filter((x) => x.includes("a_20261101"))).toEqual([]);
    expect(sent).toContain('drop table "public"."b_20261101"');
  });

  it("the service hands the most days of a run on: a setting from 1 to 1000, 60 without one", async () => {
    const query = (sql: string): Promise<{ rows: unknown[] }> => Promise.resolve({ rows: sql === SCAN_SQL ? [part("a", "2026-11-01"), part("a", "2026-11-02")] : [] });
    const pool = { query, connect: () => Promise.resolve({ query, release: () => undefined }) } as unknown as pg.Pool;
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const config = (v?: string): ReturnType<typeof loadConfig> => loadConfig({ DATABASE_URL: "postgresql://x@127.0.0.1/x", ...(v === undefined ? {} : { VF_DB_RETAIN_MAX_DAYS: v }) });
    const run = await new DatabaseService({ config: config("1"), log, pool, files: [] }).retainPartitions("cli", false);
    expect(run.lines).toEqual(["· would drop a_20261101 (past its 1 days)", "✓ partitions retain: 1 to drop, 0 failed, 0 kept, 1 left for the next run (dry run: nothing changed; --apply to act)"]);
    expect([config().retainMaxDays, config("1000").retainMaxDays]).toEqual([60, 1000]);
    for (const bad of ["0", "1001", "x"]) expect(() => config(bad), bad).toThrow(/^VF_DB_RETAIN_MAX_DAYS must be/);
  });

  const limit = (v?: string): number => loadConfig({ DATABASE_URL: "postgresql://x@127.0.0.1/x", ...(v === undefined ? {} : { VF_DB_RETAIN_LOCK_TIMEOUT_MS: v }) }).retainLockTimeoutMs;

  it("is a setting from 100 ms to a minute, 3 s without one; 0, which would switch the limit off, is refused", () => {
    expect([limit(), limit("500"), limit("100"), limit("60000")]).toEqual([3000, 500, 100, 60000]);
    for (const bad of ["0", "99", "60001", "3s", "-1"]) expect(() => limit(bad), bad).toThrow(/^VF_DB_RETAIN_LOCK_TIMEOUT_MS must be/);
  });
});
