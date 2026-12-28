/** The address job's rules that need no database (src/addresses.ts): who may leave, and what a kept address does. */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { addresses, addressesOf, descriptionOf, idOf, identityOf, judgeLost, listTooShort, takenBy, type Lost, type Row, type Source } from "../src/addresses.js";
import { ConfigError, loadConfig } from "../src/config.js";
import { pageKeyOf } from "../src/page-slug.js";

const AT = new Date("2026-12-28T12:00:00Z");
const ago = (h: number): Date => new Date(AT.getTime() - h * 3_600_000);
const row = (item: string, operator: string | null = "Lade", o: Partial<Row> = {}): Row => ({ feed: "a", item, operator, name: "N", city: "Ulm", street: "Ring", ...o });
const lost = (item: string, closed: Date | null = ago(3), o: Partial<Lost> = {}): Lost => ({ ...row(item), record: true, closed, ...o });
const S = { sharePct: 10, freeRows: 2, freeSharePct: 100, minRemain: 1, sourceMaxAgeH: 48, waitDays: 14 };
const judge = (rows: readonly Lost[], o: { open?: number; had?: number; source?: Source | null } = {}, s = S): ReturnType<typeof judgeLost> =>
  judgeLost({ kind: "charging", lost: rows, open: new Map([["a", o.open ?? 100]]), had: new Map([["a", o.had ?? 100]]), sources: o.source === null ? new Map() : new Map([["a", o.source ?? { read: ago(1), whole: true, ended: false, lately: 0 }]]), at: AT }, s);
const items = (rs: readonly Lost[]): string[] => rs.map((r) => r.item);
const many = (n: number, closed: Date | null = ago(3)): Lost[] => Array.from({ length: n }, (_, i) => lost(String(i), closed));

describe("descriptionOf and identityOf", () => {
  it("takes the operator, and the name where there is none", () => {
    expect([descriptionOf(row("1")), descriptionOf(row("1", null)), descriptionOf(row("1", "  "))]).toEqual(["lade-ulm-ring", "n-ulm-ring", "n-ulm-ring"]);
  });
  it("keys a fuel station by its id and a charging site by its source and id", () => {
    expect([identityOf("fuel", row("x", null, { feed: "" })), identityOf("charging", row("x"))]).toEqual(["fuel:x", "charging:a:x"]);
  });
});

describe("addressesOf", () => {
  const key = (item: string): string => pageKeyOf(`charging:a:${item}`, 4);
  it("keeps the address of a row held back, and its neighbours' too", () => {
    const rows = [row("1"), row("2")];
    const before = addressesOf("charging", rows);
    expect(before.get("a\t1")).toBe(`lade-ulm-ring-${key("1")}`);
    const after = addressesOf("charging", [row("1")], [{ row: lost("2"), slug: before.get("a\t2") as string }]);
    expect(after).toEqual(before);
    expect(addressesOf("charging", [row("1")]).get("a\t1")).toBe("lade-ulm-ring");
  });
  it("gives the bare address of a vanished row, held back, to nobody else", () => {
    const m = addressesOf("charging", [row("1")], [{ row: lost("2", null, { record: false, operator: null, name: null, city: null, street: null }), slug: "lade-ulm-ring" }]);
    expect(m.get("a\t2")).toBe("lade-ulm-ring");
    expect(m.get("a\t1")).toBe(`lade-ulm-ring-${key("1")}`);
  });
  it("keeps the address of a row whose record reads differently by now", () => {
    const m = addressesOf("charging", [row("1", "Neu")], [{ row: lost("2", null, { operator: "Neu" }), slug: "alt-ulm-ring" }]);
    expect([m.get("a\t1"), m.get("a\t2")]).toEqual(["neu-ulm-ring", "alt-ulm-ring"]);
  });
  it("gives an address somebody else owns to nobody, whatever a row reads", () => {
    const taken = (slug: string, id: string): boolean => id !== "a\t9" && (slug === "lade-ulm-ring" || slug === `lade-ulm-ring-${key("1")}`);
    const one = addressesOf("charging", [row("1")], [], taken).get("a\t1");
    expect(one).toBe(`lade-ulm-ring-${pageKeyOf("charging:a:1", 5)}`);
    expect(addressesOf("charging", [row("9")], [], taken).get("a\t9")).toBe("lade-ulm-ring");
  });
  it("names a row by its source and id", () => {
    expect(idOf(row("x y"))).toBe("a\tx y");
  });
});

describe("takenBy", () => {
  const own = (item: string, slug: string, retired: Date | null): { feed: string; item: string; slug: string; retired: Date | null } => ({ feed: "a", item, slug, retired });
  const before = ago(14 * 24);
  it("leaves an address to its owner, and one nobody owns to anybody", () => {
    const f = takenBy([own("1", "x", null)], () => true, before);
    expect([f("x", "a\t1"), f("x", "a\t2"), f("y", "a\t2")]).toEqual([false, true, false]);
  });
  it("keeps the earlier address of a row that has a page, however old", () => {
    expect(takenBy([own("1", "x", ago(9999)), own("1", "y", null)], (id) => id === "a\t1", before)("x", "a\t2")).toBe(true);
    // It is back and has no address yet.
    expect(takenBy([own("1", "x", ago(9999))], (id) => id === "a\t1", before)("x", "a\t2")).toBe(true);
  });
  it("frees the addresses of a gone row by its newest one", () => {
    const gone = (...days: number[]): boolean => takenBy(days.map((d, i) => own("1", `x${String(i)}`, ago(d * 24))), () => false, before)("x0", "a\t2");
    expect([gone(13), gone(14), gone(30, 1), gone(1, 30), gone(30, 20)]).toEqual([true, false, true, true, false]);
  });
});

describe("judgeLost", () => {
  it("retires a closed row with the day it was closed, one without a day with the run's time", () => {
    const j = judge([lost("1", ago(5)), lost("2", null)]);
    expect(j.retire.map((r) => [r.row.item, r.at])).toEqual([["1", ago(5)], ["2", AT]]);
    expect([j.keep, j.lines, j.held]).toEqual([[], [], 0]);
  });
  it("never dates a retirement into the future", () => {
    expect(judge([lost("1", ago(-1))], { source: { read: null, whole: true, ended: true, lately: 0 } }).retire[0]?.at).toEqual(AT);
  });
  it("retires nothing of a source that was not read, or not lately", () => {
    for (const source of [null, { read: null, whole: true, ended: false, lately: 0 }, { read: ago(48.1), whole: true, ended: false, lately: 0 }]) {
      const j = judge([lost("1", ago(100))], { source });
      expect([items(j.keep), j.retire, j.held]).toEqual([["1"], [], 0]);
      expect(j.lines).toEqual(["– charging a: 1 row(s) without a page keep their address: no complete read of the source within 48 h"]);
    }
    expect(judge([lost("1", ago(100))], { source: { read: ago(48), whole: true, ended: false, lately: 0 } }).retire).toHaveLength(1);
  });
  it("retires a row only when the source was read after it was closed", () => {
    const j = judge([lost("late", ago(1)), lost("early", ago(2)), lost("same", ago(1.5))], { source: { read: ago(1.5), whole: true, ended: false, lately: 0 } });
    expect([items(j.keep), j.retire.map((r) => r.row.item)]).toEqual([["late"], ["early", "same"]]);
    expect(j.lines).toEqual(["– charging a: 1 row(s) keep their address: no complete read of the source since they went"]);
  });
  it("retires everything of a source that has ended", () => {
    const j = judge(many(100), { open: 0, source: { read: null, whole: true, ended: true, lately: 0 } });
    expect([j.retire.length, j.keep.length, j.held]).toEqual([100, 0, 0]);
  });
  it("holds a source that lost more than its share at once, and says so", () => {
    expect(judge(many(10)).held).toBe(0);
    const j = judge(many(11));
    expect([j.retire.length, j.keep.length, j.held]).toEqual([0, 11, 1]);
    expect(j.lines).toEqual(["⚠ charging a: HELD — 11 of its 100 addresses would retire, 11 within 14 days are more than 10 %; they stay until a whole read or somebody has looked"]);
  });
  it("retires a row without a day only when no broken read came after the complete one", () => {
    const source = { read: ago(1), whole: false, ended: false, lately: 0 };
    const j = judge([lost("vanished", null), lost("closed", ago(3))], { source });
    expect([items(j.keep), j.retire.map((r) => r.row.item)]).toEqual([["vanished"], ["closed"]]);
  });
  it("counts what the source lost in earlier runs of the wait", () => {
    const source = (lately: number): Source => ({ read: ago(1), whole: true, ended: false, lately });
    expect([judge(many(3), { had: 93, source: source(7) }).held, judge(many(3), { had: 93, source: source(8) }).held]).toEqual([0, 1]);
    const old = judge([lost("old", ago(15 * 24))], { had: 90, source: source(50) });
    expect([old.retire.length, old.held, old.lines]).toEqual([1, 0, []]);
  });
  it("lets fewer go freely of a small source, but one", () => {
    const s = { ...S, freeRows: 20, freeSharePct: 25 };
    const held = (n: number, had: number): number => judge(many(n), { had }, s).held;
    expect([held(5, 20), held(6, 20), held(1, 2), held(2, 7), held(2, 8), held(20, 100), held(21, 100)]).toEqual([0, 1, 0, 1, 0, 0, 1]);
    expect(judge(many(1), { had: 2 }, { ...s, freeRows: 0 }).held).toBe(1);
  });
  it("always lets a few go, whatever their share", () => {
    expect([judge(many(2), { had: 4 }).held, judge(many(3), { had: 4 }).held]).toEqual([0, 1]);
  });
  it("lets go what has been gone for longer than the wait, and does not count it", () => {
    const old = lost("old", ago(14 * 24 + 1));
    const j = judge([old, ...many(11)]);
    expect([j.retire.map((r) => r.row.item), j.keep.length]).toEqual([["old"], 11]);
    expect(judge([lost("edge", ago(14 * 24)), ...many(10)]).held).toBe(1);
    expect(judge(many(50, ago(15 * 24)), { source: { read: ago(1), whole: true, ended: false, lately: 0 } }).retire).toHaveLength(50);
  });
  it("never takes a source's last addresses, even of rows long gone", () => {
    const j = judge([lost("1", ago(15 * 24))], { open: 0, had: 1 });
    expect([items(j.keep), j.held]).toEqual([["1"], 1]);
    expect(j.lines[0]).toContain("it would keep fewer than 1;");
    expect(judge([lost("1", ago(15 * 24))], { open: 0, had: 1 }, { ...S, minRemain: 0 }).retire).toHaveLength(1);
  });
  it("judges each source by itself, and names fuel without one", () => {
    const j = judgeLost({ kind: "fuel", lost: [lost("1", null, { feed: "" })], open: new Map(), had: new Map(), sources: new Map(), at: AT }, S);
    expect(j.lines[0]).toMatch(/^– fuel: 1 row/);
    const two = judgeLost({ kind: "charging", lost: [...many(11), lost("x", ago(3), { feed: "b" })], open: new Map([["a", 100], ["b", 9]]), had: new Map([["a", 100], ["b", 10]]), sources: new Map([["a", { read: ago(1), whole: true, ended: false, lately: 0 }], ["b", { read: ago(1), whole: true, ended: false, lately: 0 }]]), at: AT }, S);
    expect([two.retire.map((r) => r.row.item), two.held]).toEqual([["x"], 1]);
  });
});

describe("listTooShort", () => {
  it("allows the share and no more", () => {
    expect([listTooShort(90, 100, 10), listTooShort(89, 100, 10), listTooShort(0, 0, 10)]).toEqual([false, true, false]);
  });
});

describe("addresses over a connection that breaks", () => {
  it("fails with the reason, for each kind, and gives the connection back", async () => {
    let given = 0;
    const broken = { query: (): Promise<never> => Promise.reject(new Error("Connection terminated unexpectedly")), release: (): void => void (given += 1) };
    const pool = { connect: () => Promise.resolve(broken) } as unknown as pg.Pool;
    const r = await addresses(pool, { ...loadConfig({ DATABASE_URL: "postgresql://x@127.0.0.1/x" }).addresses, apply: true });
    expect(r).toEqual({ ok: false, exitCode: 1, lines: ["fuel", "charging"].map((k) => `✗ ${k}: left as it was: Connection terminated unexpectedly`) });
    expect(given).toBe(2);
  });
});

describe("the settings of addresses", () => {
  const load = (o: Record<string, string>): ReturnType<typeof loadConfig>["addresses"] => loadConfig({ DATABASE_URL: "postgresql://x@127.0.0.1/x", ...o }).addresses;
  it("has a value for each, and takes another one", () => {
    expect(load({})).toEqual({ sharePct: 10, freeRows: 20, freeSharePct: 25, minRemain: 1, sourceMaxAgeH: 48, waitDays: 14, sameSiteM: 500, anewH: 24, recoverNameSites: 3, copyRadiusM: 60, lockTimeoutMs: 3000, statementTimeoutS: 120 });
    expect(load({ VF_DB_ADDRESSES_SHARE_PCT: "5", VF_DB_ADDRESSES_FREE_ROWS: "0", VF_DB_ADDRESSES_FREE_SHARE_PCT: "0", VF_DB_ADDRESSES_MIN_REMAIN: "0", VF_DB_ADDRESSES_SOURCE_MAX_AGE_H: "24", VF_DB_ADDRESSES_WAIT_DAYS: "7", VF_DB_ADDRESSES_SAME_SITE_M: "100", VF_DB_ADDRESSES_ANEW_H: "0", VF_DB_ADDRESSES_RECOVER_NAME_SITES: "9", VF_DB_ADDRESSES_COPY_RADIUS_M: "50", VF_DB_ADDRESSES_LOCK_TIMEOUT_MS: "500", VF_DB_ADDRESSES_STATEMENT_TIMEOUT_S: "60" })).toEqual({ sharePct: 5, freeRows: 0, freeSharePct: 0, minRemain: 0, sourceMaxAgeH: 24, waitDays: 7, sameSiteM: 100, anewH: 0, recoverNameSites: 9, copyRadiusM: 50, lockTimeoutMs: 500, statementTimeoutS: 60 });
  });
  it("refuses a value that would switch a guard off", () => {
    for (const [k, v] of [["SHARE_PCT", "0"], ["SHARE_PCT", "101"], ["SOURCE_MAX_AGE_H", "0"], ["WAIT_DAYS", "366"], ["SAME_SITE_M", "0"], ["COPY_RADIUS_M", "0"], ["ANEW_H", "-1"], ["RECOVER_NAME_SITES", "0"], ["LOCK_TIMEOUT_MS", "0"], ["STATEMENT_TIMEOUT_S", "0"], ["FREE_ROWS", "x"], ["FREE_SHARE_PCT", "101"], ["MIN_REMAIN", "-1"]] as const) expect(() => load({ [`VF_DB_ADDRESSES_${k}`]: v }), k).toThrow(ConfigError);
  });
});
