import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CONTROL_S,
  controlRuns,
  dirtyFiles,
  failureOf,
  formatCosts,
  type Mutant,
  type MutateIo,
  mutantFiles,
  parseCosts,
  parseShard,
  nextCosts,
  planShards,
  RESTORE_SIGNALS,
  restoreOnSignals,
  runMutants,
  shardOf,
} from "../scripts/mutate-run.js";

const DEFAULTS = { file: "plan.ts", tests: ["test/plan.test.ts"] };
const MUTANTS: readonly Mutant[] = [
  { name: "unit a", from: "a", to: "A" },
  { name: "unit b", from: "b", to: "B", file: "cli.ts", tests: ["test/cli.test.ts"] },
  { name: "unit c", from: "c", to: "C" },
  { name: "db d", from: "d", to: "D", file: "base.sql", tests: ["test/x.db.test.ts"], config: "vitest.db.config.ts" },
];

/**
 * An in-memory tree and a vitest stand-in: a run fails when one of `red` is
 * among its tests (an unmutated failure), or when a file it guards carries a
 * planted mutant and the mutant is not in `survive`.
 */
function fake(red: readonly string[], survive: readonly string[] = []) {
  const files = new Map([["plan.ts", "a c"], ["cli.ts", "b"], ["base.sql", "d"]]);
  const runs: string[] = [];
  const batches: Array<boolean | undefined> = [];
  const writes: string[] = [];
  const lines: string[] = [];
  const io: MutateIo = {
    run: (config, tests, batch) => {
      batches.push(batch);
      runs.push(`${config ?? "unit"}: ${tests.join(" ")}`);
      if (tests.some((t) => red.includes(t))) return 1;
      const planted = [...files.values()].some((t) => /[A-Z]/.test(t) && !survive.some((s) => t.includes(s)));
      return planted ? 1 : 0;
    },
    read: (f) => files.get(f) ?? "",
    write: (f, t) => {
      writes.push(f);
      files.set(f, t);
    },
    log: (l) => lines.push(l),
  };
  return { io, files, runs, batches, writes, lines };
}

describe("the mutation runner", () => {
  it("makes each distinct run once, unit and database alike", () => {
    expect(controlRuns(MUTANTS, DEFAULTS)).toEqual([
      [undefined, ["test/plan.test.ts"]],
      [undefined, ["test/cli.test.ts"]],
      ["vitest.db.config.ts", ["test/x.db.test.ts"]],
    ]);
  });

  it("refuses with exit 2, before any mutant is planted, when a UNIT run fails unmutated", () => {
    const f = fake(["test/cli.test.ts"]);
    expect(runMutants(MUTANTS, DEFAULTS, f.io)).toEqual({ code: 2, killed: 0, survived: 0 });
    expect(f.writes).toEqual([]);
    // the suite in one run, then each run alone to name the one that is red
    expect(f.runs).toEqual(["unit: test/plan.test.ts test/cli.test.ts", "unit: test/plan.test.ts", "unit: test/cli.test.ts"]);
    expect(f.lines.at(-1)).toBe("✗ refused: test/cli.test.ts fails UNMUTATED under the unit config — no mutant of it can be judged");
  });

  it("refuses with exit 2 when a database run fails unmutated", () => {
    const f = fake(["test/x.db.test.ts"]);
    expect(runMutants(MUTANTS, DEFAULTS, f.io)).toEqual({ code: 2, killed: 0, survived: 0 });
    expect(f.writes).toEqual([]);
    expect(f.lines.at(-1)).toContain("fails UNMUTATED under vitest.db.config.ts (TEST_DATABASE_URL and psql set?)");
  });

  it("refuses when the batch is red though each run alone is green, and when a database run fails from empty only", () => {
    const f = fake([]);
    expect(runMutants(MUTANTS, DEFAULTS, { ...f.io, run: (_c, tests) => (tests.length > 1 ? 1 : 0) })).toEqual({ code: 2, killed: 0, survived: 0 });
    expect(f.lines.at(-1)).toContain("test/plan.test.ts test/cli.test.ts fails in the run over all 2 files, and passes alone, UNMUTATED");
    const g = fake([]);
    expect(runMutants(MUTANTS, DEFAULTS, { ...g.io, run: (c, _t, batch) => (c !== undefined && batch !== true ? 1 : 0) })).toEqual({ code: 2, killed: 0, survived: 0 });
    expect(g.lines.at(-1)).toContain("test/x.db.test.ts, from an empty database, fails UNMUTATED under vitest.db.config.ts");
    expect(g.writes).toEqual([]);
  });

  it("names the one failing file of a batch and prints its test and message, and asks that file alone, not the others", () => {
    const said = "\u001B[31m ✓ test/plan.test.ts\u001B[39m\n\n\u001B[31m FAIL \u001B[39m test/cli.test.ts > cli > counts the days\nAssertionError: expected 19 to be +0\n ❯ test/cli.test.ts:4:5\n";
    const f = fake([]);
    const asked: string[] = [];
    const run = (_c: string | undefined, tests: readonly string[]): number => {
      asked.push(tests.join(" "));
      return tests.length > 1 ? 1 : 0;
    };
    expect(runMutants(MUTANTS, DEFAULTS, { ...f.io, run, said: () => said })).toEqual({ code: 2, killed: 0, survived: 0 });
    expect(asked).toEqual(["test/plan.test.ts test/cli.test.ts", "test/cli.test.ts"]);
    expect(f.lines.slice(-4)).toEqual([
      "    |  FAIL  test/cli.test.ts > cli > counts the days",
      "    | AssertionError: expected 19 to be +0",
      "    |  ❯ test/cli.test.ts:4:5",
      "✗ refused: test/cli.test.ts fails in the run over all 2 files, and passes alone, UNMUTATED under the unit config — no mutant of it can be judged",
    ]);
  });

  it("asks every run alone when the batch names a file that is in none of them", () => {
    const f = fake([]);
    const asked: string[] = [];
    const run = (_c: string | undefined, tests: readonly string[]): number => {
      asked.push(tests.join(" "));
      return tests.length > 1 ? 1 : 0;
    };
    expect(runMutants(MUTANTS, DEFAULTS, { ...f.io, run, said: () => " FAIL  test/elsewhere.test.ts > x" }).code).toBe(2);
    expect(asked).toEqual(["test/plan.test.ts test/cli.test.ts", "test/plan.test.ts", "test/cli.test.ts"]);
  });

  it("names the one failing file of a run over several, and prints that run's words", () => {
    const f = fake(["test/b.test.ts"]);
    const two: Mutant[] = [{ name: "two", from: "a", to: "A", tests: ["test/a.test.ts", "test/b.test.ts"] }];
    expect(runMutants(two, DEFAULTS, { ...f.io, said: () => " FAIL  test/b.test.ts > b > is right\nError: no" })).toEqual({ code: 2, killed: 0, survived: 0 });
    expect(f.lines).toEqual(["    |  FAIL  test/b.test.ts > b > is right", "    | Error: no", "✗ refused: test/b.test.ts fails UNMUTATED under the unit config — no mutant of it can be judged"]);
  });

  it("takes the last lines of a run that names no failing test, and no more than asked of one that does", () => {
    expect(failureOf("a\nb\n\nc\n", 2)).toEqual({ files: [], lines: ["b", "c"] });
    expect(failureOf(" FAIL  x.test.ts > a\n1\n2\n FAIL  y.test.ts > b\n", 2)).toEqual({ files: ["x.test.ts", "y.test.ts"], lines: [" FAIL  x.test.ts > a", "1"] });
  });

  it("with green controls, kills each mutant and restores every file", () => {
    const f = fake([]);
    expect(runMutants(MUTANTS, DEFAULTS, f.io)).toEqual({ code: 0, killed: 4, survived: 0 });
    // one control per suite, and the first database run once more as the mutants make it
    expect(f.runs.slice(0, 3)).toEqual(["unit: test/plan.test.ts test/cli.test.ts", "vitest.db.config.ts: test/x.db.test.ts", "vitest.db.config.ts: test/x.db.test.ts"]);
    expect(f.batches).toEqual([true, true, undefined, undefined, undefined, undefined, undefined]);
    expect(Object.fromEntries(f.files)).toEqual({ "plan.ts": "a c", "cli.ts": "b", "base.sql": "d" });
    expect(f.lines.at(-1)).toBe("✓ mutants: 4 killed, 0 survived");
  });

  it("a survivor and a pattern that matches nothing are each exit 1", () => {
    const f = fake([], ["B"]);
    expect(runMutants([...MUTANTS, { name: "gone", from: "zzz", to: "Z" }], DEFAULTS, f.io)).toEqual({ code: 1, killed: 3, survived: 2 });
    expect(f.lines).toContain("  ✗ SURVIVED: unit b");
    expect(f.lines).toContain("  ? gone: the pattern no longer matches plan.ts — fix the mutant");
    expect(f.files.get("cli.ts")).toBe("b");
  });

  it("a pattern found in two places plants nothing and is exit 1, and so is a mutant that changes nothing", () => {
    const f = fake([]);
    f.files.set("plan.ts", "a c a");
    const twice = MUTANTS.filter((m) => m.name === "unit a");
    expect(runMutants([...twice, { name: "same", from: "c", to: "c" }], DEFAULTS, f.io)).toEqual({ code: 1, killed: 0, survived: 2 });
    expect(f.lines).toContain("  ? unit a: the pattern matches 2 places of plan.ts — fix the mutant");
    expect(f.lines).toContain("  ? same: the mutant changes nothing in plan.ts — fix the mutant");
    expect(f.runs).toEqual(["unit: test/plan.test.ts"]);
    expect(f.files.get("plan.ts")).toBe("a c a");
  });
});

describe("the shards of the set", () => {
  it("takes k/n with 1 <= k <= n and nothing else", () => {
    expect(parseShard("1/4")).toEqual({ index: 1, count: 4 });
    expect(parseShard("4/4")).toEqual({ index: 4, count: 4 });
    expect(parseShard("1/1")).toEqual({ index: 1, count: 1 });
    for (const bad of ["0/4", "5/4", "1/0", "-1/4", "1/4/2", "1.5/4", "01/4", "a/4", "1", "", " 1/4"]) expect(parseShard(bad), bad).toBeNull();
  });

  const unit = (name: string, run = "u"): Mutant => ({ name, from: name, to: name.toUpperCase(), tests: [`test/${run}.test.ts`] });
  const T = { tests: ["test/plan.test.ts"] };

  it("cuts disjoint shards that together are the whole list, for any length, count and costs", () => {
    for (const length of [0, 1, 3, 4, 5, 9, 60]) {
      const list = Array.from({ length }, (_, i) => unit(`m${String(i)}`, `r${String(i % 5)}`));
      const costs = new Map(list.filter((_, i) => i % 7 !== 3).map((m, i) => [m.name, (i * 37) % 23] as const));
      for (const count of [1, 2, 4, 7]) {
        const shards = Array.from({ length: count }, (_, k) => shardOf(list, { index: k + 1, count }, costs, T));
        const names = shards.flat().map((m) => m.name);
        expect(new Set(names).size, `${String(length)}/${String(count)}`).toBe(names.length);
        expect(names.sort()).toEqual(list.map((m) => m.name).sort());
      }
    }
  });

  it("balances by cost: a dear mutant gets a shard of its own, and the rest are dealt around it", () => {
    const list = ["a", "b", "c", "d", "e"].map((n) => unit(n));
    const costs = new Map([["a", 1], ["b", 1], ["c", 10], ["d", 1], ["e", 1]]);
    const p = planShards(list, 2, costs, T);
    // c first (dearest) to shard 0; then a, b, d, e (equal, by position) to shard 1 while it is cheaper.
    expect(p.assign).toEqual([1, 1, 0, 1, 1]);
    // A shard's load is its mutants plus one control run per distinct run (the median of that run's mutants: 1).
    expect(p.loads).toEqual([10 + 1, 4 + 1]);
  });

  it("counts in a shard's load one control run per distinct run it holds, and gathers a run where its control is paid", () => {
    const list = [unit("y", "y"), unit("x1", "x"), unit("x2", "x"), unit("x3", "x")];
    const costs = new Map([["y", 6], ["x1", 2], ["x2", 2], ["x3", 2]]);
    const p = planShards(list, 2, costs, T);
    expect(p.assign).toEqual([0, 1, 1, 1]);
    expect(p.loads).toEqual([6 + 6, 3 * 2 + 2]);
    for (const count of [1, 3, 5]) {
      const many = Array.from({ length: 40 }, (_, i) => unit(`m${String(i)}`, `r${String(i % 6)}`));
      const c = new Map(many.map((m, i) => [m.name, 1 + ((i * 13) % 17)] as const));
      const q = planShards(many, count, c, T);
      const control = (run: string): number => {
        const v = many.filter((m) => m.tests?.[0] === run).map((m) => c.get(m.name)!).sort((x, y) => x - y);
        return Math.min(CONTROL_S, v.length % 2 === 1 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2);
      };
      const again = Array.from({ length: count }, (_, s) => {
        const mine = many.filter((_, i) => q.assign[i] === s);
        return mine.reduce((t, m) => t + c.get(m.name)!, 0) + [...new Set(mine.map((m) => m.tests![0]!))].reduce((t, r) => t + control(r), 0);
      });
      expect(q.loads).toEqual(again);
    }
  });

  it("gives a mutant missing from the file the median of the file's costs, and breaks ties the same way every time", () => {
    const list = ["a", "b", "c", "new"].map((n) => unit(n));
    const costs = new Map([["a", 2], ["b", 4], ["c", 9]]);
    // median 4: "new" costs as b does, so it is dealt right after b (equal cost, later position), to the next cheapest shard.
    const p = planShards(list, 3, costs, T);
    expect(p.assign).toEqual([1, 1, 0, 2]);
    expect(planShards(list, 3, costs, T)).toEqual(p);
    // No cost known at all: every mutant costs 1, dealt by position.
    expect(planShards(list, 2, new Map(), T).assign).toEqual([0, 1, 0, 1]);
  });

  it("a new mutant costs what its own run costs, else its suite, before what the whole list does", () => {
    const db = (name: string, run: string): Mutant => ({ ...unit(name, run), config: "db" });
    const list = [unit("u1"), unit("u2"), unit("u3"), db("d1", "x"), db("d2", "y"), db("new", "x"), db("other", "z")];
    const costs = new Map([["u1", 1], ["u2", 1], ["u3", 1], ["d1", 30], ["d2", 90]]);
    // units 3, their control 1; d1 and new 60, d2 90, other 60 (the suite's median); three controls of the suite
    expect(planShards(list, 1, costs, T).loads).toEqual([3 + 1 + 60 + 90 + 60 + 3 * CONTROL_S]);
  });

  it("the next cost file counts every shard on the middle runner, and forgets a mutant that is gone", () => {
    const old = new Map([["a", 10], ["b", 10], ["c", 10], ["gone", 5], ["unmeasured", 10]]);
    const listed = new Set(["a", "b", "c", "n", "unmeasured"]);
    // a runner twice as slow as the file, the middle one 1.5 times, a fast one as the file says
    const next = nextCosts(old, [new Map([["a", 20], ["n", 40], ["gone", 10]]), new Map([["b", 15]]), new Map([["c", 10]])], listed);
    expect([...next].sort()).toEqual([["a", 15], ["b", 15], ["c", 15], ["n", 30], ["unmeasured", 15]]);
    // nothing to compare with: the seconds as they are
    expect([...nextCosts(new Map(), [new Map([["a", 7]])], listed)]).toEqual([["a", 7]]);
    // one mutant that grew does not hide in its shard's speed when the others did not
    expect(nextCosts(new Map([["a", 10], ["b", 90]]), [new Map([["a", 30], ["b", 90]])], new Set(["a", "b"])).get("a")).toBe(30);
  });

  it("reads and writes the cost file, and refuses a line it cannot read", () => {
    const costs = parseCosts("# header\n\n6.1\tgate: a b\n12\tlint: c\n");
    expect([...costs]).toEqual([["gate: a b", 6.1], ["lint: c", 12]]);
    expect(parseCosts(formatCosts(costs))).toEqual(costs);
    expect(formatCosts(costs).split("\n").slice(1)).toEqual(["6.1\tgate: a b", "12.0\tlint: c", ""]);
    expect(() => parseCosts("x\tname\n")).toThrow(/line 1/);
    expect(() => parseCosts("-1\tname\n")).toThrow(/line 1/);
    expect(() => parseCosts("3\t\n")).toThrow(/line 1/);
    expect(() => parseCosts("nameonly\n")).toThrow(/line 1/);
    expect(() => parseCosts("1\tn\n2\tn\n")).toThrow(/line 2: "n" is given twice/);
  });

  it("tells each judged mutant's seconds, plant to restore, and none for a refused pattern", () => {
    const f = fake([]);
    let t = 0;
    const seen: Array<[string, number]> = [];
    const io: MutateIo = { ...f.io, clock: () => (t += 1500), cost: (n, s) => seen.push([n, s]) };
    runMutants([...MUTANTS, { name: "gone", from: "zzz", to: "Z" }], DEFAULTS, io);
    expect(seen).toEqual([["unit a", 1.5], ["unit b", 1.5], ["unit c", 1.5], ["db d", 1.5]]);
  });

  it("each shard runs the controls of its own mutants before any is planted", () => {
    const f = fake([]);
    const shard = shardOf(MUTANTS, { index: 2, count: 2 }, new Map(), DEFAULTS);
    expect(shard.map((m) => m.name)).toEqual(["unit b", "db d"]);
    expect(runMutants(shard, DEFAULTS, f.io)).toEqual({ code: 0, killed: 2, survived: 0 });
    expect(f.runs.slice(0, 2)).toEqual(["unit: test/cli.test.ts", "vitest.db.config.ts: test/x.db.test.ts"]);
  });

  it("names each mutant's file once, the default for a mutant without one", () => {
    expect(mutantFiles(MUTANTS, DEFAULTS)).toEqual(["plan.ts", "cli.ts", "base.sql"]);
  });

  it("finds the files whose working copy is not HEAD's, a file HEAD does not hold among them", () => {
    const head = new Map<string, string>([["plan.ts", "a c"], ["cli.ts", "b"]]);
    const work = new Map<string, string>([["plan.ts", "a c"], ["cli.ts", "B"], ["base.sql", "d"]]);
    expect(dirtyFiles(["plan.ts", "cli.ts", "base.sql"], (f) => head.get(f) ?? null, (f) => work.get(f) ?? "")).toEqual(["cli.ts", "base.sql"]);
    expect(dirtyFiles(["plan.ts"], (f) => head.get(f) ?? null, (f) => work.get(f) ?? "")).toEqual([]);
  });

  it("on SIGINT, SIGHUP and SIGTERM writes every planted file back, then exits 128 + the signal", () => {
    const handlers = new Map<string, () => void>();
    const writes: string[] = [];
    const exits: number[] = [];
    const originals = new Map([["plan.ts", "a c"], ["base.sql", "d"]]);
    restoreOnSignals(originals, { on: (s, h) => handlers.set(s, h), write: (f, t) => writes.push(`${f}=${t}`), exit: (c) => exits.push(c) });
    expect([...handlers.keys()].sort()).toEqual(["SIGHUP", "SIGINT", "SIGTERM"]);
    for (const s of ["SIGTERM", "SIGHUP", "SIGINT"] as const) handlers.get(s)?.();
    expect(writes).toEqual(["plan.ts=a c", "base.sql=d", "plan.ts=a c", "base.sql=d", "plan.ts=a c", "base.sql=d"]);
    expect(exits).toEqual([143, 129, 130]);
    expect(RESTORE_SIGNALS).toEqual({ SIGINT: 2, SIGHUP: 1, SIGTERM: 15 });
  });

  it("the mutation run registers the restore and refuses a file off HEAD before any control runs", () => {
    // Source-level: a real run would edit a tracked file the database tests read in parallel.
    const src = readFileSync(join(import.meta.dirname, "..", "scripts", "mutate.ts"), "utf8");
    const at = (needle: string): number => src.indexOf(needle);
    expect(at("restoreOnSignals(originals,")).toBeGreaterThan(0);
    expect(src).not.toMatch(/process\.on\("SIGINT"/);
    expect(at("if (dirty.length > 0) {")).toBeGreaterThan(at("restoreOnSignals(originals,"));
    expect(at("process.exit(2);\n}\nconst measured")).toBeGreaterThan(at("if (dirty.length > 0) {"));
    expect(at("const result = runMutants(")).toBeGreaterThan(at("if (dirty.length > 0) {"));
    expect(src).toContain('spawnSync(gitBin(), ["show", `HEAD:${f}`]');
    // git is found in, and handed, the system directories alone (S4036): no node manager's or psql's directory
    expect(src).toContain('const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter);');
    expect(src).toContain("SYSTEM_PATH.split(delimiter).map((d) => join(d, \"git\")).find(executable)");
    expect(src).toContain("maxBuffer: 64 * 1024 * 1024, env: { PATH: SYSTEM_PATH } });");
  });
});
