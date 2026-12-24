/**
 * Which mutants a release judges, and in how many shards.
 *
 *   tsx scripts/mutant-scope.ts [--base vA.B.C] [--max N] [--out FILE]
 *
 * Every mutant without --base (a full run, or the first release) and when the runner that judges them changed. Otherwise the mutants the change since the
 * base can have moved:
 *   - its file changed, or it is new or was itself edited (its entry differs from the base's);
 *   - one of its tests changed, or a file of test/ such a test imports or names (a .tsv it reads);
 *   - for a mutant of src/ or scripts/: also a module its tests import from there;
 *   - for a mutant of a migration: a changed SQL file creates, alters, drops, grants on or writes rows of something the
 *     mutant's own statement does too, for that file can now hide what the mutant changes.
 * A migration never changes once it is released (rule 4 of the migration lint), so a mutant of an old one with the same
 * tests ends as it did in the release that judged it. NOT seen: a change of src/ or of the image that hides a mutant of
 * a migration from tests that did not change; the next full run sees it.
 *
 * The number of shards is the smallest whose dearest plan (scripts/mutant-costs.tsv, planShards) fits FAST_S, as long as
 * they all run at once (PARALLEL, mutation.yml's max-parallel); a bigger set takes PARALLEL shards or as many as BUDGET_S
 * needs. More than --max is a refusal.
 *
 * Writes `mode=`, `shards=` (a JSON list) and `selected=` to $GITHUB_OUTPUT and the names to --out, one a line.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseCosts, planShards, type Costs, type Mutant } from "./mutate-run.js";

/**
 * What a shard plans at most, in seconds of its mutants and control files: with the 60 s of set-up and the 45 s of a
 * template database and a run from empty it is 10 of the job's 15 minutes. The rest is for a slow runner: 1.5 times
 * the plan still ends in 14.1 minutes.
 */
export const BUDGET_S = 10 * 60 - 60 - 45;
/** What a shard plans while all of them run at once: a release then waits about 7 minutes for its mutants. */
export const FAST_S = 5 * 60;
/** How many shards run at a time (mutation.yml's max-parallel). */
export const PARALLEL = 14;

/** The files that decide how a mutant is judged: a change of one of them judges every mutant again. */
export const RUNNER = ["scripts/mutate.ts", "scripts/mutate-run.ts", "scripts/mutant-scope.ts", "vitest.config.ts", "vitest.db.config.ts"];

const NAME = '"?[a-z_]\\w*"?(?:\\."?[a-z_]\\w*"?)?';
const TOUCHES = [
  `(?:create|alter|drop)(?: or replace)?(?: unlogged| recursive)?(?: table| view| materialized view| function| procedure| trigger| type| sequence| domain| policy)(?: if (?:not )?exists)?(?: only)? (${NAME})`,
  `(?:insert into|delete from(?: only)?|truncate(?: table)?|copy) (${NAME})`,
  `(?:^|;|\\))\\s*update(?: only)? (${NAME})`,
  `(?:grant|revoke) [^;]*? on (?:table |function |sequence |schema )?(${NAME}(?:\\s*,\\s*${NAME})*)`,
  // a trigger or a policy is part of the table it is on
  `create(?: or replace)?(?: constraint)? (?:trigger|policy) [^;]*? on (${NAME})`,
].map((x) => new RegExp(x.replace(/ /g, "\\s+"), "gim"));

/**
 * What a migration creates, alters, drops, grants on or writes rows of, lower case, as it names it (`public.x`; `x` counts
 * as `public.x`). An index or a comment hides nothing and is not counted.
 */
export function touchedBy(sql: string): Set<string> {
  const code = sql.replace(/--.*$/gm, "");
  const names = new Set<string>();
  for (const re of TOUCHES) {
    for (const m of code.matchAll(re)) {
      for (const n of (m[1] ?? "").split(",")) {
        const name = n.trim().replace(/"/g, "").toLowerCase();
        names.add(name.includes(".") ? name : `public.${name}`);
      }
    }
  }
  return names;
}

/**
 * The top-level statement of `sql` that holds offset `at`: a `;` inside a string, a dollar-quoted body, a quoted name or
 * a comment ends none.
 */
export function statementAt(sql: string, at: number): string {
  let start = 0;
  for (const m of sql.matchAll(/--.*$|\/\*[^]*?\*\/|'(?:[^']|'')*'|"[^"]*"|\$(\w*)\$[^]*?\$\1\$|;/gm)) {
    if (m[0] !== ";") continue;
    if (m.index >= at) return sql.slice(start, m.index + 1);
    start = m.index + 1;
  }
  return sql.slice(start);
}

/** Where `to` first differs from `from`. */
const changeAt = (from: string, to: string): number => {
  let i = 0;
  while (i < from.length && i < to.length && from[i] === to[i]) i += 1;
  return i;
};

export type Tree = {
  /** A file's text now, or null when there is none; paths are the repository's, with `/`. */
  readonly read: (path: string) => string | null;
};

/** The files a test reaches: itself, what it imports by a relative path, and the files of test/ it names in a string. */
export function reach(test: string, tree: Tree): Set<string> {
  const seen = new Set<string>();
  const todo = [test];
  for (let f = todo.pop(); f !== undefined; f = todo.pop()) {
    if (seen.has(f)) continue;
    const text = tree.read(f);
    if (text === null) continue;
    seen.add(f);
    if (!f.endsWith(".ts")) continue;
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) todo.push(join(dirname(f), m[1] ?? "").replace(/\.js$/, ".ts"));
  }
  return seen;
}

const isSql = (f: string): boolean => f.startsWith("db/") && f.endsWith(".sql");

export type ScopeInput = {
  readonly mutants: readonly Mutant[];
  /** The default file and tests of a mutant that names none, paths of the repository. */
  readonly defaults: { readonly file: string; readonly tests: readonly string[] };
  /** Every path that differs from the base. */
  readonly changed: ReadonlySet<string>;
  /** Whether the mutant's entry stands in the base as it does now. */
  readonly known: (m: Mutant) => boolean;
  readonly tree: Tree;
};

/** The mutants the change can have moved, each with the reason, in the list's order. */
export function scopeOf(input: ScopeInput): Array<{ readonly mutant: Mutant; readonly why: string }> {
  const { changed, tree, defaults } = input;
  const reached = new Map<string, Set<string>>();
  const reachOf = (t: string): Set<string> => {
    const r = reached.get(t) ?? reach(t, tree);
    reached.set(t, r);
    return r;
  };
  // the data files of test/ that changed, by the name a test would read them under
  const data = [...changed].filter((f) => f.startsWith("test/") && !f.endsWith(".ts"));
  const sql = [...changed].filter(isSql).map((f) => ({ f, touches: touchedBy(tree.read(f) ?? "") }));
  const out: Array<{ mutant: Mutant; why: string }> = [];
  for (const m of input.mutants) {
    const file = m.file ?? defaults.file;
    const why = ((): string | null => {
      if (changed.has(file)) return `${file} changed`;
      if (!input.known(m)) return "the mutant is new or was edited";
      for (const t of m.tests ?? defaults.tests) {
        for (const f of reachOf(t)) {
          if (isSql(file) && !f.startsWith("test/")) continue;
          if (changed.has(f)) return f === t ? `${t} changed` : `${t} imports ${f}, which changed`;
          const text = tree.read(f) ?? "";
          const d = f.endsWith(".ts") ? data.find((x) => text.includes(basename(x))) : undefined;
          if (d !== undefined) return `${f} reads ${d}, which changed`;
        }
      }
      if (isSql(file)) {
        const text = tree.read(file) ?? "";
        const of = touchedBy(statementAt(text, text.indexOf(m.from) + changeAt(m.from, m.to)));
        // a statement that names nothing we can read (a DO block): everything its file touches
        const own = of.size > 0 ? of : touchedBy(text);
        for (const s of sql) for (const o of own) if (s.touches.has(o)) return `${s.f} touches ${o}`;
      }
      return null;
    })();
    if (why !== null) out.push({ mutant: m, why });
  }
  return out;
}

/** The number of shards, as the head of this file says; 0 for no mutant, null when `max` shards do not fit the budget. */
export function shardCount(mutants: readonly Mutant[], costs: Costs, defaults: { readonly tests: readonly string[] }, max: number, budget: number = BUDGET_S, fast: number = FAST_S): number | null {
  if (mutants.length === 0) return 0;
  const top = Math.min(max, mutants.length);
  const dearest = (n: number): number => Math.max(...planShards(mutants, n, costs, defaults).loads);
  for (let n = 1; n <= Math.min(PARALLEL, top); n += 1) if (dearest(n) <= fast) return n;
  for (let n = Math.min(PARALLEL, top); n <= top; n += 1) if (dearest(n) <= budget) return n;
  return null;
}

const ROOT = join(import.meta.dirname, "..");
const git = (args: readonly string[]): string => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** A mutant's entry as one text: what it plants, where, and what must fail on it. */
const entry = (m: Mutant): string => JSON.stringify([m.name, m.file ?? null, m.from, m.to, m.tests ?? null, m.config ?? null]);

/** The entries of the list as it stood at `base`, read by running that list in a copy of that tree (it reads its files). */
async function baseEntries(base: string): Promise<Set<string>> {
  const dir = mkdtempSync(join(ROOT, ".mutants-base-"));
  try {
    const tar = join(dir, "base.tar");
    git(["archive", "--format=tar", "-o", tar, base]);
    execFileSync("tar", ["-xf", tar, "-C", dir]);
    const old = (await import(pathToFileURL(join(dir, "scripts", "mutants.ts")).href)) as { readonly MUTANTS: readonly Mutant[] };
    return new Set(old.MUTANTS.map((m) => entry(m.file === undefined ? m : { ...m, file: relative(dir, m.file) })));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const arg = (name: string): string | undefined => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const base = arg("--base") ?? "";
  const max = Number(arg("--max") ?? "120");
  if (!Number.isInteger(max) || max < 1 || (base !== "" && !/^v\d+\.\d+\.\d+$/.test(base))) {
    console.log("usage: mutant-scope.ts [--base vA.B.C] [--max N] [--out FILE]");
    return 2;
  }
  const { FILE, MUTANTS, TESTS } = await import("./mutants.js");
  const rel = (f: string): string => relative(ROOT, f);
  const mutants = MUTANTS.map((m) => (m.file === undefined ? m : { ...m, file: rel(m.file) }));
  const defaults = { file: rel(FILE), tests: TESTS };
  const changed = new Set(base === "" ? [] : git(["diff", "--name-only", "--no-renames", base, "HEAD"]).split("\n").filter((l) => l !== ""));
  const runner = RUNNER.filter((f) => changed.has(f));
  const whole =
    base === "" ? "no base" : runner.length > 0 ? `${runner.join(", ")} changed` : null;
  let selected: readonly Mutant[] = mutants;
  if (whole === null) {
    const known = await baseEntries(base);
    const read = (f: string): string | null => (existsSync(join(ROOT, f)) ? readFileSync(join(ROOT, f), "utf8") : null);
    const texts = new Map<string, string | null>();
    const cached = (f: string): string | null => {
      if (!texts.has(f)) texts.set(f, read(f));
      return texts.get(f) ?? null;
    };
    const scope = scopeOf({ mutants, defaults, changed, known: (m) => known.has(entry(m)), tree: { read: cached } });
    selected = scope.map((s) => s.mutant);
    const by = new Map<string, number>();
    for (const s of scope) by.set(s.why, (by.get(s.why) ?? 0) + 1);
    for (const [why, n] of [...by].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n)}: ${why}`);
  }
  const costs = parseCosts(readFileSync(join(ROOT, "scripts", "mutant-costs.tsv"), "utf8"));
  const n = shardCount(selected, costs, defaults, max);
  if (n === null) {
    console.log(`✗ refused: ${String(selected.length)} mutants do not fit ${String(max)} shards of ${String(BUDGET_S)} s`);
    return 2;
  }
  console.log(`${whole === null ? `the change since ${base}` : `every mutant (${whole})`}: ${String(selected.length)} of ${String(mutants.length)} mutants in ${String(n)} shard(s)`);
  const out = arg("--out");
  if (out !== undefined) writeFileSync(out, selected.map((m) => `${m.name}\n`).join(""));
  const gh = process.env["GITHUB_OUTPUT"];
  if (gh !== undefined && gh !== "") {
    appendFileSync(gh, `mode=${whole === null ? "changed" : "full"}\nselected=${String(selected.length)}\ncount=${String(n)}\nshards=${JSON.stringify(Array.from({ length: n }, (_, i) => i + 1))}\n`);
  }
  return 0;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(await main(process.argv.slice(2)));
