import { describe, expect, it } from "vitest";
import { scopeOf, shardCount, statementAt, touchedBy, type Tree } from "../scripts/mutant-scope.js";
import type { Mutant } from "../scripts/mutate-run.js";

const FILES: Record<string, string> = {
  "src/plan.ts": "export const a = 1;",
  "src/deep.ts": "export const d = 1;",
  "test/plan.test.ts": 'import { a } from "../src/plan.js";\nimport { h } from "./helper.js";',
  "test/helper.ts": 'import { d } from "../src/deep.js";\nconst F = join(REPO, "test", "acl", "expected.tsv");',
  "test/x.db.test.ts": 'import { d } from "../src/deep.js";',
  "db/migrations/0001_a.sql": "create table a (n int);\ncreate view v as select n from a;\ngrant select on v to r;\n",
  "db/migrations/0009_new.sql": "create or replace view v as select 1 as n;\n",
  "db/migrations/0010_new.sql": "create index i on a (n);\n-- create or replace view v\ncreate view w as select * from v;\n",
};
const tree: Tree = { read: (f) => FILES[f] ?? null };
const unit: Mutant = { name: "unit", from: "1", to: "2" };
const view: Mutant = { name: "view", file: "db/migrations/0001_a.sql", from: "select n", to: "select 0", tests: ["test/x.db.test.ts"], config: "db" };
const table: Mutant = { name: "table", file: "db/migrations/0001_a.sql", from: "n int", to: "n text", tests: ["test/x.db.test.ts"], config: "db" };
const scope = (changed: string[], known: (m: Mutant) => boolean = () => true): string[] =>
  scopeOf({ mutants: [unit, view, table], defaults: { file: "src/plan.ts", tests: ["test/plan.test.ts"] }, changed: new Set(changed), known, tree }).map((s) => `${s.mutant.name}: ${s.why}`);

describe("the mutants a change can have moved", () => {
  it("none for a change no mutant's file or test sees", () => {
    expect(scope([])).toEqual([]);
    expect(scope(["README.md", "test/other.test.ts", "test/other.tsv"])).toEqual([]);
  });
  it("a mutant whose file, test, test helper, or data a test reads changed, or that is new", () => {
    expect(scope(["src/plan.ts"])).toEqual(["unit: src/plan.ts changed"]);
    expect(scope(["test/plan.test.ts"])).toEqual(["unit: test/plan.test.ts changed"]);
    expect(scope(["test/helper.ts"])).toEqual(["unit: test/plan.test.ts imports test/helper.ts, which changed"]);
    expect(scope(["test/acl/expected.tsv"])).toEqual(["unit: test/helper.ts reads test/acl/expected.tsv, which changed"]);
    expect(scope([], (m) => m.name !== "view")).toEqual(["view: the mutant is new or was edited"]);
  });
  it("a module of src moves the mutants of src whose tests import it, and none of a migration", () => {
    expect(scope(["src/deep.ts"])).toEqual(["unit: test/plan.test.ts imports src/deep.ts, which changed"]);
  });
  it("a new migration moves the mutants of the object it replaces, and not the others of their file", () => {
    expect(scope(["db/migrations/0009_new.sql"])).toEqual(["view: db/migrations/0009_new.sql touches public.v"]);
  });
  it("an index, a comment and a reader of the view hide nothing", () => {
    expect(scope(["db/migrations/0010_new.sql"])).toEqual([]);
  });
});

describe("what a migration touches", () => {
  it("created, altered, dropped, granted and written objects, by schema", () => {
    const sql = 'create table if not exists s.a (n int);\nalter table only b add c int;\ndrop function f(int);\ninsert into "D" values (1);\ngrant select, insert on e, s.g to r;\ncreate trigger t before update on h for each row execute function f();\nupdate k set n = 1;';
    for (const o of ["s.a", "public.b", "public.f", "public.d", "public.e", "s.g", "public.t", "public.h", "public.k"]) expect(touchedBy(sql).has(o), o).toBe(true);
    expect(touchedBy("select * from a;\n-- drop table a;\n").size).toBe(0);
  });
  it("a statement ends at its own ;, not at one of a body, a string or a comment", () => {
    const sql = "create function f() returns int language plpgsql as $x$ begin perform 1; return 2; end $x$;\n-- a; b\ninsert into t values ('x;y');\n";
    expect(statementAt(sql, sql.indexOf("return 2"))).toMatch(/^create function f[^]*\$x\$;$/);
    expect(statementAt(sql, sql.indexOf("x;y"))).toMatch(/insert into t values \('x;y'\);$/);
    expect(touchedBy(statementAt(sql, sql.indexOf("x;y")))).toEqual(new Set(["public.t"]));
  });
});

describe("the number of shards", () => {
  const list = Array.from({ length: 40 }, (_, i): Mutant => ({ name: `m${String(i)}`, from: "a", to: "b" }));
  const costs = new Map(list.map((m) => [m.name, 10]));
  const d = { tests: ["test/plan.test.ts"] };
  it("is the fewest that fit the fast plan while all run at once, and none for no mutant", () => {
    expect(shardCount([], costs, d, 50)).toBe(0);
    expect(shardCount(list, costs, d, 50, 500, 1000)).toBe(1);
    expect(shardCount(list, costs, d, 50, 500, 110)).toBe(4);
  });
  it("is fourteen, or what the budget needs, for a bigger set, and null when it does not fit", () => {
    expect(shardCount(list, costs, d, 50, 60, 20)).toBe(14);
    expect(shardCount(list, costs, d, 50, 30, 20)).toBe(20);
    expect(shardCount(list, costs, d, 15, 30, 20)).toBeNull();
  });
});
