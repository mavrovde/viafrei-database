import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { dynamicOf, renamesOf, runnerPackages, scopeOf, shardCount, statementAt, touchedBy, waveOf, withRenames, type Moved, type Tree } from "../scripts/mutant-scope.js";
import { FILE, MUTANTS, TESTS } from "../scripts/mutants.js";
import type { Mutant } from "../scripts/mutate-run.js";
import { REPO } from "./helpers.js";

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
  scopeOf({ mutants: [unit, view, table], defaults: { file: "src/plan.ts", tests: ["test/plan.test.ts"] }, changed: new Set(changed), known, tree, sql: [] }).map((s) => `${s.mutant.name}: ${s.why}`);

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
    const ranks = (changed: string[], known = true): number[] => scopeOf({ mutants: [unit, view], defaults: { file: "src/plan.ts", tests: ["test/plan.test.ts"] }, changed: new Set(changed), known: () => known, tree, sql: [] }).map((s) => s.rank);
    expect([ranks(["src/plan.ts"]), ranks([], false), ranks(["test/plan.test.ts"]), ranks(["db/migrations/0009_new.sql"]), ranks(["test/helper.ts"]), ranks(["test/acl/expected.tsv"])]).toEqual([[0], [0, 0], [1], [1], [2], [2]]);
  });
  it("a module of src moves the mutants of src whose tests import it, and none of a migration", () => {
    expect(scope(["src/deep.ts"])).toEqual(["unit: test/plan.test.ts imports src/deep.ts, which changed"]);
  });
  it("a new migration moves the mutants of the object it replaces, and not the others of their file", () => {
    expect(scope(["db/migrations/0009_new.sql"])).toEqual(["view: db/migrations/0009_new.sql touches public.v"]);
  });
  it("an index of the table, a comment in the code and a reader of the view hide neither", () => {
    expect(scope(["db/migrations/0010_new.sql"])).toEqual([]);
  });
});

describe("a new migration against the real list", () => {
  const files = execFileSync("git", ["ls-files", "db"], { cwd: REPO, encoding: "utf8" }).split("\n").filter((f) => f.endsWith(".sql"));
  const sql = files.map((f) => readFileSync(join(REPO, f), "utf8"));
  const mutants = MUTANTS.map((m) => (m.file === undefined ? m : { ...m, file: relative(REPO, m.file) }));
  const NEW = "db/migrations/9999_new.sql";
  const texts = new Map<string, string | null>();
  const picked = (text: string): string[] => {
    const read = (f: string): string | null => {
      if (f === NEW) return text;
      if (!texts.has(f)) {
        try {
          texts.set(f, readFileSync(join(REPO, f), "utf8"));
        } catch {
          texts.set(f, null);
        }
      }
      return texts.get(f) ?? null;
    };
    return scopeOf({ mutants, defaults: { file: relative(REPO, FILE), tests: TESTS }, changed: new Set([NEW]), known: () => true, tree: { read }, sql: [...sql, text] }).map((s) => s.mutant.name);
  };
  // Each was planted in a review and selected no mutant.
  it.each([
    ["an index dropped and made again", "drop index los_ticks_brin;\ncreate index los_ticks_brin on public.los_ticks using brin (observed_at);", "db: 0305 leaves los_ticks without its BRIN"],
    ["another index of the same table", "create index concurrently los_ticks_more on los_ticks (observed_at);", "db: 0305 leaves los_ticks without its BRIN"],
    ["an index dropped by a name put together", "do $$ begin execute 'drop index ' || 'los_ticks_' || 'brin'; end $$;", "db: 0305 leaves los_ticks without its BRIN"],
    ["an index dropped by gexec", "select 'drop index concurrently ' || indexrelid::regclass from pg_index\n\\gexec\n", "db: 0305 leaves los_ticks without its BRIN"],
    ["a loop over a literal list", "do $$ declare t text; begin foreach t in array array['a', 'los_ticks'] loop execute format('create index %I on public.%I (n)', t || '_x', t); end loop; end $$;", "db: 0305 leaves los_ticks without its BRIN"],
    ["a comment written again", "comment on column feed_runs.status is 'ok | skipped';", "db: 0303 carries feed_runs.status without its skipped state"],
    ["a role's connection limit", "alter role api_reader connection limit 5;", "db: role limits are altered outside the one checked block"],
    ["a role's connection limit, for the block that checks it", "alter role api_reader connection limit 5;", "db: 0307 asserts api_reader's connection limit again"],
    ["a rule on the table", "create or replace rule no_ticks as on insert to public.los_ticks do instead nothing;", "db: 0305 leaves los_ticks without its BRIN"],
    ["a rule taken from the table", "drop rule if exists no_ticks on los_ticks;", "db: 0305 leaves los_ticks without its BRIN"],
    ["a rule of the table, renamed", "alter rule no_ticks on los_ticks rename to none;", "db: 0305 leaves los_ticks without its BRIN"],
    ["a setting of the database", "alter database viafrei set search_path to public;", "settings.sql: the database-wide search_path is dropped"],
    ["the same, put together", "do $$ begin execute format('alter database %I reset search_path', current_database()); end $$;", "settings.sql: the database-wide search_path is dropped"],
    ["a setting of the server", "alter system set search_path = 'public';", "db: migrate applies no database-wide setting"],
    ["a role's own setting over the database's", "alter role api_reader set search_path = public;", "db: migrate applies no database-wide setting"],
  ])("%s selects its mutant", (_n, text, want) => {
    expect(picked(text)).toContain(want);
  });
  it("what a role owns is not in the file, so dropping or handing it over needs the full run", () => {
    for (const sql of ["drop owned by api_reader;", "reassign owned by api_reader to viafrei;", "do $$ begin drop owned by api_reader; end $$;"]) expect(dynamicOf(sql).open, sql).toMatch(/^(?:drop|reassign) owned by api_reader/);
    expect(dynamicOf("-- drop owned by api_reader;\nselect 1;").open).toBeNull();
  });
  it("a change of nothing a mutant names selects none", () => {
    expect(picked("create table public.brand_new (n int);\ncomment on table public.brand_new is 'x';\ncreate index on public.brand_new (n);")).toEqual([]);
  });
});

describe("a renamed object", () => {
  const RENAMED = "alter view old_v rename to new_v;\nalter table public.a set schema s;\nalter function f(int, text) rename to g;";
  it("carries its mutants to every name it had, both ways", () => {
    expect([...withRenames(new Set(["public.old_v"]), renamesOf([RENAMED]))].sort()).toEqual(["public.new_v", "public.old_v"]);
    expect([...withRenames(new Set(["s.a"]), renamesOf([RENAMED]))].sort()).toEqual(["public.a", "s.a"]);
    expect(withRenames(new Set(["public.f"]), renamesOf([RENAMED])).has("public.g")).toBe(true);
    expect([...withRenames(new Set(["public.x"]), renamesOf(["alter table x rename to y;", "alter table y rename to z;"]))].sort()).toEqual(["public.x", "public.y", "public.z"]);
    // a column's new name is no object's
    expect([...withRenames(new Set(["public.x"]), renamesOf(["alter table x rename column a to b;"]))]).toEqual(["public.x"]);
  });
  it("is found by a migration that replaces it under its new name, or renames it", () => {
    const at = (text: string): string[] => {
      const t: Tree = { read: (f) => (f === "db/migrations/0011_new.sql" ? text : tree.read(f)) };
      return scopeOf({ mutants: [view, table], defaults: { file: "src/plan.ts", tests: [] }, changed: new Set(["db/migrations/0011_new.sql"]), known: () => true, tree: t, sql: ["alter view v rename to v2;", text] }).map((s) => s.mutant.name);
    };
    expect(at("create or replace view v2 as select 1 as n;")).toEqual(["view"]);
    expect(at("alter view v rename to v3;")).toEqual(["view"]);
    expect(at("create or replace view v9 as select 1 as n;")).toEqual([]);
  });
});

describe("a migration whose target cannot be read", () => {
  const block = (x: string): string => `do $$ begin ${x} end $$;`;
  it.each([
["a name put together from a variable", block("execute 'drop index ' || v || '_brin';")],
    ["a list that is not literal", block("foreach t in array v loop execute 'drop view ' || t; end loop;")],
    ["a listed variable that is assigned", block("foreach t in array array['a'] loop t := f(t); execute format('drop view %I', t); end loop;")],
    ["the second of two arguments", block("foreach t in array array['a'] loop execute format('alter table %I drop constraint %I', t, c); end loop;")],
    ["a name given", block("foreach t in array v loop execute format('drop table domains.%I', t); end loop;")],
    ["an argument by its number", block("execute format('drop view %1$I', 'v');")],
    ["a command in a variable", block("execute v_sql;")],
    ["a write under a given name", block("execute format('update %s set n = 1', t);")],
    ["a function the file calls", "create function pg_temp.f(t text) returns void language plpgsql as $x$ begin execute format('drop view %I', t); end $x$;\nselect pg_temp.f('v');"],
    ["psql's gexec", "select 'drop table ' || tablename from pg_tables \\gexec"],
  ])("%s: the full run is needed", (_n, sql) => {
    expect(dynamicOf(sql).open).not.toBeNull();
  });
  it.each([
    ["a setting of a role in this database", block("execute format('alter role r in database %I set jit to on', current_database());")],
    ["a loop over a literal list", block("foreach t in array array['a', 'b'] loop execute format('drop table domains.%I', t); end loop;")],
    ["a value", block("execute format('alter role r password %L', v);")],
    ["a whole command", block("execute 'drop view v';")],
    ["a read and a lock", block("execute format('select exists (select 1 from %I)', t) into x; execute format('lock table %I', t);")],
    ["a function nobody calls here", "create function f(t text) returns void language plpgsql as $x$ begin execute format('update %s set n = 1', t); end $x$;\ngrant execute on function f(text) to r;"],
    ["a trigger's function and a comment", "create trigger t before update on a for each row execute function f();\n-- execute v_sql;"],
  ])("%s can be read", (_n, sql) => {
    expect(dynamicOf(sql).open).toBeNull();
  });
});

describe("the dynamic SQL that can be read", () => {
  it("is each command the block makes, one for each value of its loops", () => {
    const sql = "do $$ begin foreach t in array array['a', 'b'] loop execute format('create or replace trigger %I before insert on public.%I for each row execute function f(%L)', t || '_shown', t, x); end loop; execute 'drop ' || 'view v'; end $$;";
    expect(dynamicOf(sql)).toEqual({
      commands: ["create or replace trigger a_shown before insert on public.a for each row execute function f('x')", "create or replace trigger a_shown before insert on public.b for each row execute function f('x')", "create or replace trigger b_shown before insert on public.a for each row execute function f('x')", "create or replace trigger b_shown before insert on public.b for each row execute function f('x')", "drop view v"],
      open: null,
    });
  });
});

describe("the runner's packages in the lock", () => {
  const lock = (v: Record<string, string>): string => JSON.stringify({ packages: Object.fromEntries(Object.entries(v).map(([n, version]) => [`node_modules/${n}`, { version }])) });
  const all = { vitest: "5.1.2", tsx: "4.0.0", pg: "8.0.0", typescript: "6.0.0", eslint: "10.0.0" };
  it("each of them counts as a changed runner, another package does not", () => {
    for (const n of ["vitest", "tsx", "pg", "typescript"]) expect(runnerPackages(lock(all), lock({ ...all, [n]: "9.9.9" })), n).toEqual([n]);
    expect(runnerPackages(lock(all), lock({ ...all, eslint: "11.0.0" }))).toEqual([]);
    const now = readFileSync(join(REPO, "package-lock.json"), "utf8");
    expect(runnerPackages("{}", now)).toEqual(["vitest", "tsx", "pg", "typescript"]);
  });
});

describe("what a migration touches", () => {
  it("created, altered, dropped, granted and written objects, by schema", () => {
    const sql = 'create table if not exists s.a (n int);\nalter table only b add c int;\ndrop function f(int);\ninsert into "D" values (1);\ngrant select, insert on e, s.g to r;\ncreate trigger t before update on h for each row execute function f();\nupdate k set n = 1;';
    for (const o of ["s.a", "public.b", "public.f", "public.d", "public.e", "s.g", "public.t", "public.h", "public.k"]) expect(touchedBy(sql).has(o), o).toBe(true);
    expect(touchedBy("select * from a;\n-- drop table a;\n").size).toBe(0);
    expect([...touchedBy("drop view if exists a, s.b cascade;\ndrop function f(int, text), g(int);\ntruncate c, d;")].sort()).toEqual(["public.a", "public.c", "public.d", "public.f", "public.g", "s.b"]);
    expect([...touchedBy("alter role api_reader connection limit 3;")]).toEqual(["role:api_reader"]);
    expect([...touchedBy("create index concurrently i on s.t (n);")].sort()).toEqual(["index on s.t", "s.i"]);
    expect([...touchedBy("comment on column feed_runs.status is 'x';", true)].sort()).toEqual(["comment on public.feed_runs.status", "public.feed_runs"]);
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
  it("is the fewest that fit the budget, none for no mutant, and null when it does not fit", () => {
    expect(shardCount([], costs, d, 50)).toBe(0);
    expect(shardCount(list, costs, d, 50, 1000)).toBe(1);
    expect(shardCount(list, costs, d, 50, 110)).toBe(4);
    expect(shardCount(list, costs, d, 50, 30)).toBe(20);
    expect(shardCount(list, costs, d, 15, 30)).toBeNull();
  });
  it("a mutant dearer than the budget has a shard of its own", () => {
    expect(shardCount(list.slice(0, 3), new Map([["m0", 400], ["m1", 10], ["m2", 10]]), d, 50, 50)).toBe(2);
    expect(shardCount(list.slice(0, 3), costs, d, 50, 5)).toBe(3);
  });
});

describe("what a release judges at once", () => {
  const costs = new Map(Array.from({ length: 60 }, (_, i) => [`m${String(i)}`, 10]));
  const d = { tests: ["test/plan.test.ts"] };
  const moved = (ranks: readonly Moved["rank"][]): Moved[] => ranks.map((rank, i) => ({ mutant: { name: `m${String(i)}`, from: "a", to: "b" }, why: "x", rank }));
  // Fourteen shards of 26 s hold two mutants of 10 s and their control of 6 s each.
  it("is everything the change can have moved while one wave holds it", () => {
    const w = waveOf(moved(Array.from({ length: 28 }, () => 2)), costs, d, 26);
    expect([w.judged.length, w.left]).toEqual([28, 0]);
    expect(waveOf([], costs, d, 26)).toEqual({ judged: [], left: 0 });
  });
  it("is the changed ones first, then those of a changed test or statement, then the rest, and says how many are left", () => {
    const w = waveOf(moved([...Array.from({ length: 20 }, () => 2 as const), ...Array.from({ length: 10 }, () => 1 as const), ...Array.from({ length: 10 }, () => 0 as const)]), costs, d, 26);
    expect([w.judged.length, w.left]).toEqual([28, 12]);
    expect(w.judged.slice(0, 20).map((m) => Number(m.name.slice(1)))).toEqual([30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29]);
  });
  it("never leaves a changed one, however many shards they take", () => {
    const w = waveOf(moved([...Array.from({ length: 40 }, () => 0 as const), 1]), costs, d, 26);
    expect([w.judged.length, w.left]).toEqual([40, 1]);
  });
});
