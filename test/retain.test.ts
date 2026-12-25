/**
 * The pure rules of `partitions retain` (src/retain.ts) and of `reclaim`'s
 * preconditions (src/reclaim.ts): the windows on their calendars, the maker's
 * band, the archive ledger's four states, the leftovers, and each refusal.
 * The statements themselves run against a database in db-owned-maintenance.db.test.ts.
 */
import { describe, expect, it } from "vitest";
import type pg from "pg";
import { loadConfig } from "../src/config.js";
import { addDays, archiveCutoff, berlinDay, dayOf, dropStamped, LEFTOVER_SQL, noArchiveCutoff, planRetain, SCAN_SQL, type Retained } from "../src/retain.js";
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
  ledger: "none",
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
    expect({ kept: p.kept, held: p.held, lines: p.lines }).toEqual({ kept: 2, held: 0, lines: [] });
  });

  it("an archived day past keep_days UTC days is dropped only on a recorded dump; none and restored wait, dropped is HELD", () => {
    const a = { archive: true, keepDays: 28 };
    const p = planRetain(
      [
        part("fuel_prices", "2026-10-23", { ...a, ledger: "recorded" }),
        part("fuel_prices", "2026-10-21", { ...a, ledger: "recorded" }),
        part("fuel_prices", "2026-10-20", { ...a, ledger: "none" }),
        part("fuel_prices", "2026-10-19", { ...a, ledger: "restored" }),
        part("fuel_prices", "2026-10-18", { ...a, ledger: "dropped", hasRow: false }),
      ],
      [],
      now,
    );
    expect(p.steps.map((s) => (s.kind === "drop-leftover" ? s.l.relation : `${s.kind} ${s.r.partition} ${s.day}`))).toEqual(["drop-archived fuel_prices_20261021 2026-10-21"]);
    expect(p.kept).toBe(1);
    expect(p.held).toBe(1);
    expect(p.lines).toEqual([
      "– fuel_prices_20261020: past its 28 days, waiting for the cold store to record its dump",
      "– fuel_prices_20261019: past its 28 days, waiting for the cold store to record its fresh dump (restored since its drop)",
      "⚠ fuel_prices_20261018: HELD — partition_archives says it was dropped and no restore since explains why it exists; not dropped until somebody has looked",
    ]);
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

  it("another schema's archived day has no dump to wait for: an empty one past its window goes, one with a row stays and is named, the ledger is not asked", () => {
    const dom = (d: string, o: Partial<Retained> = {}): Retained => part("parking_occupancy", d, { schema: "domains", keepDays: 14, archive: true, hasRow: false, ...o });
    const gone = dom("2026-11-01", { ledger: "dropped" });
    const p = planRetain([gone, dom("2026-11-02", { hasRow: true }), dom("2026-11-06"), dom("2026-11-17", { keepDays: 1 }), dom("2026-11-15", { keepDays: 1 })], [], now);
    expect(p.steps.map((x) => (x.kind === "drop-leftover" ? "" : `${x.kind} ${x.r.partition}`))).toEqual(["drop-archived parking_occupancy_20261101", "drop-archived parking_occupancy_20261115"]);
    expect(p.lines).toEqual(["– domains.parking_occupancy_20261102: past its 14 days and holds rows; nobody dumps schema domains, so it stays"]);
    // 6 November is inside its 14 days; 17 November is empty and inside the maker's three days back.
    expect([p.kept, p.held]).toEqual([2, 0]);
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
            return { rows: sql.startsWith("select count") ? [{ n: "2" }] : sql.startsWith("select rows") ? [{ rows: "2" }] : [] };
          },
          release: () => undefined,
        }),
    }) as unknown as pg.Pool;

  it("takes each lock by a statement of its own under the limit given, the parent's before the day's, and counts those waits alone", async () => {
    const sent: string[] = [];
    const waited = await dropStamped(timed(sent, { 'lock table only "public"."fuel_prices" ': 60, "select count": 200, "drop table": 200 }), "fuel_prices_20261110", "fuel_prices", "2026-11-10", true, 750);
    expect(sent.filter((s) => /^(set|lock|alter|drop)/.test(s))).toEqual([
      "set local lock_timeout = 750",
      'lock table only "public"."fuel_prices_20261110" in share mode',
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

  it("another schema's archived day: dropped in that schema when empty, held when a row came, the archive ledger never touched", async () => {
    const world = (n: string): { sent: string[]; pool: pg.Pool } => {
      const sent: string[] = [];
      return { sent, pool: { connect: () => Promise.resolve({ query: (sql: string) => (sent.push(sql), Promise.resolve({ rows: sql.startsWith("select count") ? [{ n }] : [] })), release: () => undefined }) } as unknown as pg.Pool };
    };
    const empty = world("0");
    await dropStamped(empty.pool, "a_20261110", "a", "2026-11-10", true, 400, "domains");
    expect(empty.sent).toContain('drop table "domains"."a_20261110"');
    expect(empty.sent.join("\n")).not.toMatch(/partition_archives|"public"/);
    const filled = world("3");
    await expect(dropStamped(filled.pool, "a_20261110", "a", "2026-11-10", true, 400, "domains")).rejects.toThrow("HELD — it holds 3 row(s) by now, and nobody dumps schema domains; it stays");
    expect(filled.sent.join("\n")).not.toMatch(/drop table|detach/);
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

  const limit = (v?: string): number => loadConfig({ DATABASE_URL: "postgresql://x@127.0.0.1/x", ...(v === undefined ? {} : { VF_DB_RETAIN_LOCK_TIMEOUT_MS: v }) }).retainLockTimeoutMs;

  it("is a setting from 100 ms to a minute, 3 s without one; 0, which would switch the limit off, is refused", () => {
    expect([limit(), limit("500"), limit("100"), limit("60000")]).toEqual([3000, 500, 100, 60000]);
    for (const bad of ["0", "99", "60001", "3s", "-1"]) expect(() => limit(bad), bad).toThrow(/^VF_DB_RETAIN_LOCK_TIMEOUT_MS must be/);
  });
});
