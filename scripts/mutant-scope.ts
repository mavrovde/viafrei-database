/**
 * Which mutants a release judges, and in how many shards.
 *
 *   tsx scripts/mutant-scope.ts [--base vA.B.C] [--max N] [--out FILE]
 *
 * Every mutant without --base (a full run, or the first release). Otherwise the mutants the change since the base can have moved:
 *   - its file changed, or it is new or was itself edited (its entry differs from the base's);
 *   - one of its tests changed, or a file of test/ such a test imports or names (a .tsv it reads);
 *   - for a mutant of src/ or scripts/: also a module its tests import from there;
 *   - for a mutant of a migration: a changed SQL file creates, alters, drops, renames, comments on, grants on or writes
 *     rows of something the mutant's own statement does too, under any name it had, for that file can now hide what the
 *     mutant changes.
 * A migration never changes once it is released (rule 4 of the migration lint), so a mutant of an old one with the same
 * tests ends as it did in the release that judged it.
 *
 * The first kind (its file changed, it is new or edited) is always judged. The others are judged as far as one wave of
 * PARALLEL shards holds them; what it does not hold is left to the full run beside the release (`beside=true`), which the
 * next release waits for (scripts/full-run-green.sh). So is every mutant when the runner that judges them changed (RUNNER,
 * or a package of RUNNER_PACKAGES in package-lock.json), and when a changed SQL file changes something whose name cannot
 * be read from it (dynamic SQL, `drop owned by`; dynamicOf()).
 *
 * NOT seen, and left without a word to the full run that every X.Y.0 starts:
 *   - a change of src/ or of the image that hides a mutant of a migration from tests that did not change;
 *   - another version of any package that is not in RUNNER_PACKAGES, of Node or of PostGIS;
 *   - a new caller that goes round an old helper function, whose mutants then change nothing anybody runs;
 *   - a changed table under a view that did not change, for the mutants of that view;
 *   - what an existing function changes when a new migration calls it.
 *
 * The number of shards is the smallest whose plans (scripts/mutant-costs.tsv, planShards) all fit BUDGET_S. More than
 * --max is a refusal.
 *
 * Writes `mode=`, `beside=`, `selected=`, `left=`, `count=` and `shards=` (a JSON list) to $GITHUB_OUTPUT and the names to --out, one a line.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseCosts, planShards, type Costs, type Mutant } from "./mutate-run.js";

/** The end of a shard on the slowest runner. */
export const TARGET_S = 8 * 60;
/** What a job needs before its first control: the machine, PostGIS, psql and npm ci (28 s in the middle, 41 s at most). */
export const SETUP_S = 40;
/** What a shard needs beside its plan: the template database (50 s) and the control run from empty (23 s). */
export const SUITE_S = 73;
/**
 * How much slower the slowest runner is than the middle one, which scripts/mutant-costs.tsv is counted on: 1.45 over the
 * 56 shards of v0.40.0's run (the fastest 0.7). Fourteen of them ended at their 15 minutes, for they were cut to 10 by
 * seconds measured on faster runners.
 */
export const SLOWEST = 1.45;
/** What a shard plans at most, in seconds of its mutants and control files on the middle runner. */
export const BUDGET_S = Math.floor((TARGET_S - SETUP_S) / SLOWEST - SUITE_S);
/** How many shards run at a time (mutation.yml's max-parallel). */
export const PARALLEL = 14;

/** The files that decide how a mutant is judged: a change of one of them may move any mutant. */
export const RUNNER = ["scripts/mutate.ts", "scripts/mutate-run.ts", "scripts/mutant-scope.ts", "vitest.config.ts", "vitest.db.config.ts"];

/** The packages that run or judge a mutant: another version of one of them in package-lock.json counts as a changed runner. */
export const RUNNER_PACKAGES = ["vitest", "tsx", "pg", "typescript"];

/** The runner packages whose locked version differs between two package-lock.json texts. */
export function runnerPackages(before: string, now: string): string[] {
  const version = (lock: string, name: string): string | undefined => (JSON.parse(lock) as { packages?: Record<string, { version?: string }> }).packages?.[`node_modules/${name}`]?.version;
  return RUNNER_PACKAGES.filter((n) => version(before, n) !== version(now, n));
}

const NAME = '"?[a-z_]\\w*"?(?:\\."?[a-z_]\\w*"?){0,2}';
const RELATION = "(?:table|view|materialized view|function|procedure|trigger|type|sequence|domain|policy|index|aggregate|schema|extension|statistics|foreign table|rule)";
const re = (x: string): RegExp => new RegExp(x.replace(/ /g, "\\s+"), "gim");
/** What is named, by the kind of statement; a trigger or a policy is part of the table it is on. */
const TOUCHES = [
  // an index is INDEX's, which knows its table's schema
  re(`(?!create index\\b)(?:create|alter)(?: or replace)?(?: unlogged| recursive| temporary| temp)? ${RELATION}(?: concurrently)?(?: if (?:not )?exists)?(?: only)? (?!on\\b)(${NAME})`),
  re(`(?:insert into|delete from(?: only)?|copy) (${NAME})`),
  re(`(?:^|;|\\)|then|loop|begin|else|do)\\s*update(?: only)? (${NAME})`),
  re(`create(?: or replace)?(?: constraint)? (?:trigger|policy) [^;]*? on (${NAME})`),
  // a rule is part of the table it rewrites: `create rule r as on insert to t`, `alter rule r on t`
  re(`create(?: or replace)? rule ${NAME} as on \\w+ to (${NAME})`),
  re(`alter rule ${NAME} on (${NAME})`),
];
/** A list of names after these: `drop view a, b`, `truncate a, b`, `grant … on a, b to r`. */
const LISTS = [
  re(`drop ${RELATION}(?: concurrently)?(?: if exists)? ([^;]+)`),
  re(`truncate(?: table)?(?: only)? ([^;]+)`),
  re(`(?:grant|revoke) [^;]*? on (?:table |function |sequence |schema )?(${NAME}(?:\\([^)]*\\))?(?:\\s*,\\s*${NAME}(?:\\([^)]*\\))?)*)`),
];
const ROLE = re(`(?:create|alter|drop) (?:role|user|group)(?: if exists)? (${NAME})`);
/** A setting of the database or the server; one of a role hides one of the database, for the role's own counts. */
const SETTING = re(`alter (?:database ${NAME}|system|(?:role|user) ${NAME}(?: in database ${NAME})? (?:set|reset)) `);
/** Drops or hands over whatever a role owns, which the file does not name. */
const OWNED = re(`(?:drop|reassign) owned by [^;]+`);
const INDEX = re(`create(?: unique)? index(?: concurrently)?(?: if not exists)?(?: (?!on\\b)(${NAME}))? on(?: only)? (${NAME})`);
const COMMENT = re(`comment on (column |constraint |trigger |policy |rule )?(?:${RELATION} )?(${NAME})(?: on (${NAME}))?`);
const RENAME = re(`alter ${RELATION}(?: if exists)? (${NAME})(?:\\s*\\([^)]*\\))? (rename to|set schema) (${NAME})`);

const plain = (raw: string): string => raw.trim().replace(/"/g, "").toLowerCase();
/** `x` counts as `public.x`. */
const relation = (raw: string): string => (plain(raw).includes(".") ? plain(raw) : `public.${plain(raw)}`);
/** The same for a column, `[schema.]table.column`. */
const column = (raw: string): string => (plain(raw).split(".").length > 2 ? plain(raw) : `public.${plain(raw)}`);
const uncommented = (sql: string): string => sql.replace(/\/\*[^]*?\*\//g, "").replace(/--.*$/gm, "");

/**
 * What a migration creates, alters, drops, comments on, grants on or writes rows of, lower case, as it names it
 * (`public.x`; `x` counts as `public.x`), with `role:x`, `index on x` and `comment on x` of their own, and `setting` for one of the database: a later index or
 * comment of a table hides the mutants of that table's indexes and of that comment, and no other of the table. A mutant's
 * own statement (`own`) counts for the table it indexes or comments on as well, for a change of the table can hide it.
 */
export function touchedBy(sql: string, own = false): Set<string> {
  const code = uncommented(sql);
  const names = new Set<string>();
  for (const r of TOUCHES) for (const m of code.matchAll(r)) names.add(relation(m[1] ?? ""));
  for (const r of LISTS) {
    for (const m of code.matchAll(r)) {
      // a function's argument list holds commas of its own
      const list = (m[1] ?? "").replace(/\([^)]*\)/g, "").replace(/\b(?:cascade|restrict|restart identity|continue identity)\b[^]*$/i, "");
      // `drop trigger t on x`, `drop policy p on x`
      for (const n of list.split(/,|\bon\b/i)) if (new RegExp(`^${NAME}$`, "i").test(n.trim())) names.add(relation(n));
    }
  }
  for (const m of code.matchAll(ROLE)) names.add(`role:${plain(m[1] ?? "")}`);
  if (code.match(SETTING) !== null) names.add("setting");
  for (const m of code.matchAll(INDEX)) {
    const table = relation(m[2] ?? "");
    names.add(`index on ${table}`);
    // an index lives in its table's schema
    if (m[1] !== undefined) names.add(`${table.slice(0, table.lastIndexOf("."))}.${plain(m[1])}`);
    if (own) names.add(table);
  }
  for (const m of code.matchAll(COMMENT)) {
    const isColumn = /^column/i.test(m[1] ?? "");
    const what = m[3] !== undefined ? `${plain(m[2] ?? "")} of ${relation(m[3])}` : isColumn ? column(m[2] ?? "") : relation(m[2] ?? "");
    names.add(`comment on ${what}`);
    if (own) names.add(m[3] !== undefined ? relation(m[3]) : isColumn ? what.slice(0, what.lastIndexOf(".")) : what);
  }
  for (const m of code.matchAll(RENAME)) names.add(renamed(m));
  return names;
}

/** The name an `alter … rename to` or `set schema` gives. */
const renamed = (m: RegExpMatchArray): string => {
  const from = relation(m[1] ?? "");
  const cut = from.lastIndexOf(".");
  return /^rename/i.test(m[2] ?? "") ? `${from.slice(0, cut)}.${plain(m[3] ?? "")}` : `${plain(m[3] ?? "")}${from.slice(cut)}`;
};

/** Every rename or move of an object in the files, as [old name, new name]. */
export const renamesOf = (files: readonly string[]): Array<readonly [string, string]> => files.flatMap((sql) => [...uncommented(sql).matchAll(RENAME)].map((m) => [relation(m[1] ?? ""), renamed(m)] as const));

/** Every name an object of `names` had or got by one of the renames. */
export function withRenames(names: ReadonlySet<string>, pairs: ReadonlyArray<readonly [string, string]>): Set<string> {
  const all = new Set(names);
  for (let before = -1; before !== all.size; ) {
    before = all.size;
    for (const [a, b] of pairs) {
      if (all.has(a)) all.add(b);
      if (all.has(b)) all.add(a);
    }
  }
  return all;
}

/** A comma list at its top level: a comma in a string or in brackets separates nothing. */
function parts(list: string): string[] {
  const out = [""];
  let depth = 0;
  for (const m of list.matchAll(/'(?:[^']|'')*'|[^]/g)) {
    if (m[0] === "(" || m[0] === "[") depth += 1;
    if (m[0] === ")" || m[0] === "]") depth -= 1;
    if (depth < 0) break;
    if (m[0] === "," && depth === 0) out.push("");
    else out.push(`${out.pop() ?? ""}${m[0]}`);
  }
  return out.map((x) => x.trim());
}

/** The values of literals and known variables joined by `||`, or null when a part of it is neither. */
function values(expr: string, known: ReadonlyMap<string, readonly string[]>): string[] | null {
  let out = [""];
  for (const m of `${expr}||`.matchAll(/\s*('(?:[^']|'')*'|[^']*?)\s*(?:::\s*(?:text|regclass))?\s*\|\|/g)) {
    const part = m[1] ?? "";
    const v = part.startsWith("'") ? [part.slice(1, -1).replaceAll("''", "'")] : known.get(part.toLowerCase());
    if (v === undefined) return null;
    out = out.flatMap((o) => v.map((x) => o + x));
  }
  return out;
}

/**
 * The dynamic SQL a migration runs, in a DO block or in a function the same file calls: each command as far as the file
 * itself says it (literals, `format`, a loop over a literal array), and in `open` the first that writes or changes
 * something under a name the file does not say. Reading and locking hide nothing, and neither does the name of the
 * current database or a literal value (`%L`). A psql \gexec that makes nothing but index commands counts for every index.
 */
export function dynamicOf(sql: string): { readonly commands: string[]; readonly open: string | null } {
  const code = uncommented(sql);
  const commands: string[] = [];
  let open: string | null = null;
  const say = (what: string): void => {
    open ??= what.replace(/\s+/g, " ").slice(0, 100);
  };
  for (const m of code.matchAll(/(?:^|;)([^;]*)\\gexec\b/g)) {
    if (/'\s*(?:(?:drop|alter)\s+index|reindex\s+index|create\s+(?:unique\s+)?index)\b/i.test(m[1] ?? "") && !/'\s*(?:drop|alter|create)\s+(?!index|unique)/i.test(m[1] ?? "")) commands.push(ANY_INDEX);
    else say(`\\gexec of ${(m[1] ?? "").trim()}`);
  }
  const owned = code.match(OWNED)?.[0];
  if (owned !== undefined) say(owned);
  const statements: string[] = [];
  for (let at = 0; at < code.length; ) {
    const s = statementAt(code, at);
    statements.push(s.trim());
    at += Math.max(s.length, 1);
  }
  const blocks = statements.filter((s) => /^do\b/i.test(s));
  const runs = statements.filter((s) => !/^create(?:\s+or\s+replace)?\s+(?:function|procedure)\b/i.test(s)).join("\n");
  for (const s of statements) {
    const fn = /^create(?:\s+or\s+replace)?\s+(?:function|procedure)\s+(?:"?\w+"?\.)?"?(\w+)/i.exec(s)?.[1];
    if (fn !== undefined && new RegExp(`\\b(?:select|perform|call|from|in)\\s+(?:"?\\w+"?\\.)?"?${fn}"?\\s*\\(`, "i").test(runs)) blocks.push(s);
  }
  for (const b of blocks) {
    const known = new Map<string, string[]>([["current_database()", ["this_database"]]]);
    const lists = [...b.matchAll(/\bforeach\s+(\w+)\s+in\s+array\s+(?:array\s*\[([^\]]*)\])?/gi)];
    for (const m of lists) {
      const list = m[2] === undefined ? null : parts(m[2]).map((x) => values(x, new Map()));
      const name = (m[1] ?? "").toLowerCase();
      // a variable of two loops has the values of both; one list that cannot be read leaves it unknown
      if (list === null || list.some((x) => x === null)) known.delete(name);
      else if (lists.filter((l) => l[1]?.toLowerCase() === name).every((l) => l[2] !== undefined)) known.set(name, [...(known.get(name) ?? []), ...list.flatMap((x) => x ?? [])]);
    }
    // an assignment takes a variable away from its list
    for (const m of b.matchAll(/(\w+)\s*:=/g)) known.delete((m[1] ?? "").toLowerCase());
    // `grant execute on`, `execute function` and `returns … execute` name no command
    for (const m of b.matchAll(/\bexecute\b(?!\s*(?:on\b|function\b|procedure\b|,))\s*((?:'(?:[^']|'')*'|[^';])*)/gi)) {
      const text = (m[1] ?? "").replace(/\s+(?:into|using|loop)\b(?=(?:[^']|'[^']*')*$)[^]*$/i, "").trim();
      const call = /^format\s*\(([^]*)\)$/i.exec(text);
      const [template = "", ...args] = call === null ? [text] : parts(call[1] ?? "");
      const first = /^'\s*((?:[^']|'')*)/.exec(template)?.[1] ?? "";
      if (/^(?:select|lock|set|reset|analyze)\b/i.test(first)) continue;
      let made = values(template, known);
      if (made !== null && call !== null) {
        const given = args.map((a) => values(a, known));
        let n = 0;
        // one argument after the other, in the order of the template; %L is a value, whatever it is
        for (const f of made[0]?.match(/%(?:%|[ILs])/g) ?? []) {
          if (f === "%%") continue;
          const v = f === "%L" ? ["'x'"] : given[n];
          n += 1;
          if (v === undefined || v === null) {
            made = null;
            break;
          }
          made = made.flatMap((t) => v.map((x) => t.replace(f, () => x)));
        }
        // a form of argument that is not read here (`%1$I`, `%-10s`)
        if (made?.some((t) => t.replaceAll("%%", "").includes("%")) === true) made = null;
      }
      if (made === null) say(`execute ${text}`);
      else commands.push(...made);
    }
  }
  return { commands, open };
}
/** What stands for every index, in a command that names none. */
const ANY_INDEX = "-- any index";

/** What a migration touches, its dynamic SQL as far as it can be read included. */
function allTouched(sql: string, own = false): Set<string> {
  const { commands } = dynamicOf(sql);
  const names = touchedBy([sql, ...commands.map((c) => `;\n${c};`)].join("\n"), own);
  if (commands.includes(ANY_INDEX) || (own && [...names].some((n) => n.startsWith("index on ")))) names.add("any index");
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
  /** Every SQL file of db/ as it stands, for the renames in them. */
  readonly sql: readonly string[];
};

/** A mutant the change can have moved; `rank` 0 is always judged, 1 comes before 2 where not all of them fit. */
export type Moved = { readonly mutant: Mutant; readonly why: string; readonly rank: 0 | 1 | 2 };

/** The mutants the change can have moved, each with the reason, in the list's order. */
export function scopeOf(input: ScopeInput): Moved[] {
  const { changed, tree, defaults } = input;
  const reached = new Map<string, Set<string>>();
  const reachOf = (t: string): Set<string> => {
    const r = reached.get(t) ?? reach(t, tree);
    reached.set(t, r);
    return r;
  };
  // the data files of test/ that changed, by the name a test would read them under
  const data = [...changed].filter((f) => f.startsWith("test/") && !f.endsWith(".ts"));
  const sql = [...changed].filter(isSql).map((f) => ({ f, text: tree.read(f) ?? "" })).map((s) => ({ ...s, touches: allTouched(s.text) }));
  // a role's connection limit is set by src/roles.ts too, so a file that sets one can hide a mutant there
  const limits = sql.find((s) => /\bconnection\s+limit\b/i.test(uncommented(s.text)));
  const named = new Map<string, Set<string>>();
  const renames = renamesOf(input.sql);
  const out: Moved[] = [];
  type Why = Omit<Moved, "mutant">;
  for (const m of input.mutants) {
    const file = m.file ?? defaults.file;
    const why = ((): Why | null => {
      if (changed.has(file)) return { why: `${file} changed`, rank: 0 };
      if (!input.known(m)) return { why: "the mutant is new or was edited", rank: 0 };
      for (const t of m.tests ?? defaults.tests) {
        for (const f of reachOf(t)) {
          if (isSql(file) && !f.startsWith("test/")) continue;
          if (changed.has(f)) return f === t ? { why: `${t} changed`, rank: 1 } : { why: `${t} imports ${f}, which changed`, rank: 2 };
          const text = tree.read(f) ?? "";
          const d = f.endsWith(".ts") ? data.find((x) => text.includes(basename(x))) : undefined;
          if (d !== undefined) return { why: `${f} reads ${d}, which changed`, rank: 2 };
        }
      }
      if (isSql(file)) {
        const text = tree.read(file) ?? "";
        const statement = statementAt(text, text.indexOf(m.from) + changeAt(m.from, m.to));
        const of = allTouched(statement, true);
        // a statement that names nothing we can read (a DO block): everything its file touches
        const key = of.size > 0 && dynamicOf(statement).open === null ? `${file}\0${statement}` : file;
        const own = named.get(key) ?? withRenames(key === file ? allTouched(text, true) : of, renames);
        named.set(key, own);
        for (const s of sql) for (const o of own) if (s.touches.has(o)) return { why: `${s.f} touches ${o}`, rank: 1 };
      }
      if (limits !== undefined && /\bconnection\s+limit\b/i.test(tree.read(file) ?? "")) return { why: `${limits.f} sets a connection limit, and so does ${file}`, rank: 1 };
      return null;
    })();
    if (why !== null) out.push({ mutant: m, ...why });
  }
  return out;
}

type Defaults = { readonly tests: readonly string[] };

/** The smallest number of shards that all fit the budget; 0 for no mutant, null when `max` shards do not. One mutant alone cannot be cut and always fits. */
export function shardCount(mutants: readonly Mutant[], costs: Costs, defaults: Defaults, max: number, budget: number = BUDGET_S): number | null {
  if (mutants.length === 0) return 0;
  const top = Math.min(max, mutants.length);
  for (let n = 1; n <= top; n += 1) {
    const { assign, loads } = planShards(mutants, n, costs, defaults);
    const held = loads.map(() => 0);
    for (const s of assign) held[s] = (held[s] ?? 0) + 1;
    if (loads.every((l, s) => l <= budget || held[s] === 1)) return n;
  }
  return null;
}

/** What a release judges of the mutants its change can have moved: every one of rank 0, and of the others, rank 1 first, as many as one wave of shards holds. */
export function waveOf(moved: readonly Moved[], costs: Costs, defaults: Defaults, budget: number = BUDGET_S): { readonly judged: readonly Mutant[]; readonly left: number } {
  const sorted = [...moved].sort((a, b) => a.rank - b.rank).map((m) => m.mutant);
  const fits = (n: number): boolean => shardCount(sorted.slice(0, n), costs, defaults, PARALLEL, budget) !== null;
  // The first `held` fit (or must be judged anyway), the first `over` do not.
  let held = moved.filter((m) => m.rank === 0).length;
  let over = sorted.length + 1;
  while (over - held > 1) {
    const mid = Math.floor((held + over) / 2);
    if (fits(mid)) held = mid;
    else over = mid;
  }
  return { judged: sorted.slice(0, held), left: sorted.length - held };
}

const ROOT = join(import.meta.dirname, "..");
// git and tar run by their absolute path from the system directories alone, with a PATH of those alone (S4036, as in mutate.ts).
const SYSTEM_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const run = (name: "git" | "tar", args: readonly string[]): string => {
  const found = SYSTEM_DIRS.map((d) => join(d, name)).find((f) => existsSync(f));
  if (found === undefined) throw new Error(`no ${name} in ${SYSTEM_DIRS.join(delimiter)}`);
  return execFileSync(found, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { PATH: SYSTEM_DIRS.join(delimiter) } });
};
const git = (args: readonly string[]): string => run("git", args);

/** A mutant's entry as one text: what it plants, where, and what must fail on it. */
const entry = (m: Mutant): string => JSON.stringify([m.name, m.file ?? null, m.from, m.to, m.tests ?? null, m.config ?? null]);

/** The entries of the list as it stood at `base`, read by running that list in a copy of that tree (it reads its files). */
async function baseEntries(base: string): Promise<Set<string>> {
  const dir = mkdtempSync(join(ROOT, ".mutants-base-"));
  try {
    const tar = join(dir, "base.tar");
    git(["archive", "--format=tar", "-o", tar, base]);
    run("tar", ["-xf", tar, "-C", dir]);
    const old = (await import(pathToFileURL(join(dir, "scripts", "mutants.ts")).href)) as { readonly MUTANTS: readonly Mutant[] };
    return new Set(old.MUTANTS.map((m) => entry(m.file === undefined ? m : { ...m, file: relative(dir, m.file) })));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const arg = (name: string): string | undefined => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const base = arg("--base") ?? "";
  const max = Number(arg("--max") ?? "250"); // a matrix holds 256 jobs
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
  if (changed.has("package-lock.json")) runner.push(...runnerPackages(git(["show", `${base}:package-lock.json`]), readFileSync(join(ROOT, "package-lock.json"), "utf8")));
  const read = (f: string): string | null => (existsSync(join(ROOT, f)) ? readFileSync(join(ROOT, f), "utf8") : null);
  const dynamic = [...changed].filter(isSql).flatMap((f) => {
    const what = dynamicOf(read(f) ?? "").open;
    return what === null ? [] : [`${f} changes what cannot be read from it: ${what}`];
  });
  const costs = parseCosts(readFileSync(join(ROOT, "scripts", "mutant-costs.tsv"), "utf8"));
  // Why the full run must be started beside this release.
  const beside = [...(runner.length > 0 ? [`${runner.join(", ")} changed`] : []), ...dynamic];
  let selected: readonly Mutant[] = mutants;
  let left = 0;
  if (base !== "") {
    const known = await baseEntries(base);
    const texts = new Map<string, string | null>();
    const cached = (f: string): string | null => {
      if (!texts.has(f)) texts.set(f, read(f));
      return texts.get(f) ?? null;
    };
    const scope = scopeOf({ mutants, defaults, changed, known: (m) => known.has(entry(m)), tree: { read: cached }, sql: git(["ls-files", "db"]).split("\n").filter(isSql).map((f) => cached(f) ?? "") });
    const wave = waveOf(scope, costs, defaults);
    selected = wave.judged;
    left = wave.left;
    if (left > 0) beside.push(`${String(left)} of the ${String(scope.length)} mutants the change can have moved are left to it`);
    const by = new Map<string, number>();
    for (const s of scope) by.set(s.why, (by.get(s.why) ?? 0) + 1);
    for (const [why, n] of [...by].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n)}: ${why}`);
  }
  const n = shardCount(selected, costs, defaults, max);
  if (n === null) {
    console.log(`✗ refused: ${String(selected.length)} mutants do not fit ${String(max)} shards of ${String(BUDGET_S)} s`);
    return 2;
  }
  for (const why of beside) console.log(`the full run beside this release is needed: ${why}`);
  console.log(`${base === "" ? "every mutant" : `the change since ${base}`}: ${String(selected.length)} of ${String(mutants.length)} mutants in ${String(n)} shard(s)`);
  const out = arg("--out");
  if (out !== undefined) writeFileSync(out, selected.map((m) => `${m.name}\n`).join(""));
  const gh = process.env["GITHUB_OUTPUT"];
  if (gh !== undefined && gh !== "") {
    appendFileSync(gh, `mode=${base === "" ? "full" : "changed"}\nbeside=${String(beside.length > 0)}\nselected=${String(selected.length)}\nleft=${String(left)}\ncount=${String(n)}\nshards=${JSON.stringify(Array.from({ length: n }, (_, i) => i + 1))}\n`);
  }
  return 0;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(await main(process.argv.slice(2)));
