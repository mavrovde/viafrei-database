/**
 * Mutation check: each mutant is one small, plausible bug — in the head and
 * readiness logic, the schema coverage gate, the consumer verbs, the lint, the
 * migrations and the baseline (the schema behaviour mutants of
 * scripts/mutants-schema-behaviour.ts: functions, triggers, views). The tests
 * named for it must fail on every one of them, or they do not guard what they
 * claim to. The file is restored after
 * each mutant, also on an interrupted run (SIGINT, SIGHUP, SIGTERM); a run
 * refuses to start while a mutant's file differs from git HEAD.
 *
 *   npm run mutate                       every mutant
 *   npm run mutate -- --only <text>      the mutants whose name contains <text>
 *   npm run mutate -- --shard <k>/<n>    shard k of n (scripts/mutate-run.ts shardOf), cut
 *                                        by the costs in scripts/mutant-costs.tsv, each
 *                                        shard with its own controls; the night runs the
 *                                        n shards as parallel jobs
 *   npm run mutate -- --from <f>         only the mutants named in <f>, one a line, before any
 *                                        shard is cut (scripts/mutant-scope.ts writes it)
 *   npm run mutate -- --costs-out <f>    also write each judged mutant's seconds to <f>, in
 *                                        the cost file's shape (the night uploads the
 *                                        shards' files as one artifact, mutant-costs, the
 *                                        next cost file)
 *   npm run mutate -- --killed-out <f>   also add each killed mutant's name to <f>, a line each,
 *                                        as it is killed: the repeat of a red night judges
 *                                        the others (scripts/mutant-scope.ts --killed)
 *
 * A mutant with `config: DB` (every schema behaviour mutant has it) runs its
 * tests with vitest.db.config.ts and VF_REQUIRE_DB=1, so it needs
 * TEST_DATABASE_URL (and psql) like `npm run test:db` and cannot pass by being
 * skipped; each such run migrates its own database. Every test file of the
 * mutants must pass unmutated first, or the script exits 2 with no
 * mutant planted (scripts/mutate-run.ts). A mutant's run ends at its first
 * failing test, which already kills it. The set itself is scripts/mutants.ts.
 */
import { spawnSync } from "node:child_process";
import { accessSync, appendFileSync, constants, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { FILE, MUTANTS, TESTS } from "./mutants.js";
import { dirtyFiles, formatCosts, mutantFiles, parseCosts, parseShard, restoreOnSignals, runMutants, shardOf } from "./mutate-run.js";

const ROOT = join(import.meta.dirname, "..");

// vitest is run by this node from the repository's own install, never found on
// PATH; the runs get a fixed PATH: this node's directory, psql's (VF_DB_PSQL, or
// the psql the caller's PATH names, resolved once to an absolute path, which
// the database tests then call by name) and the system directories.
const VITEST = join(ROOT, "node_modules", "vitest", "vitest.mjs");
const executable = (f: string): boolean => {
  try {
    accessSync(f, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
const psqlBin = ((): string | null => {
  const given = process.env["VF_DB_PSQL"];
  if (given !== undefined && isAbsolute(given)) return given;
  for (const d of (process.env["PATH"] ?? "").split(delimiter)) if (isAbsolute(d) && executable(join(d, given ?? "psql"))) return join(d, given ?? "psql");
  return null;
})();
const FIXED_PATH = [...new Set([dirname(process.execPath), ...(psqlBin === null ? [] : [dirname(psqlBin)]), "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(delimiter);
// git, which only reads HEAD here, runs by its absolute path from the system directories alone, with a PATH of
// those alone: no user-writable directory (a node manager's, a psql's) is searched for it or handed to it (S4036).
// The test runs keep FIXED_PATH: their tests start npx from node's own directory.
const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter);
const gitBin = (): string => {
  const found = SYSTEM_PATH.split(delimiter).map((d) => join(d, "git")).find(executable);
  if (found === undefined) {
    console.log(`✗ refused: no git in ${SYSTEM_PATH}`);
    process.exit(2);
  }
  return found;
};
const vitest = (args: readonly string[], env: NodeJS.ProcessEnv) =>
  spawnSync(process.execPath, [VITEST, "run", ...args], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...env, PATH: FIXED_PATH, ...(psqlBin === null ? {} : { VF_DB_PSQL: psqlBin }) } });

const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] ?? "" : null;
const shardArg = process.argv.includes("--shard") ? process.argv[process.argv.indexOf("--shard") + 1] ?? "" : null;
const shard = shardArg === null ? null : parseShard(shardArg);
const fromFile = process.argv.includes("--from") ? process.argv[process.argv.indexOf("--from") + 1] ?? "" : null;
const costsOut = process.argv.includes("--costs-out") ? process.argv[process.argv.indexOf("--costs-out") + 1] ?? "" : null;
const killedOut = process.argv.includes("--killed-out") ? process.argv[process.argv.indexOf("--killed-out") + 1] ?? "" : null;
if (costsOut === "" || killedOut === "") {
  console.log("✗ refused: --costs-out and --killed-out take a file");
  process.exit(2);
}
if (shardArg !== null && shard === null) {
  console.log(`✗ refused: --shard takes <k>/<n> with 1 <= k <= n, not '${shardArg}'`);
  process.exit(2);
}

const originals = new Map<string, string>();
// SIGINT, SIGHUP and SIGTERM (a closed terminal, a job's timeout) write every planted file back before the exit.
restoreOnSignals(originals, { on: (signal, handler) => process.on(signal, handler), write: writeFileSync, exit: (code) => process.exit(code) });

// A database mutant runs under its own config and VF_REQUIRE_DB=1, so it cannot
// pass by being skipped; a unit mutant runs the unit config. Each distinct run
// is first made UNMUTATED (scripts/mutate-run.ts): a red control is exit 2.
// A shard is cut before --only is read, so a mutant's shard does not depend on
// it; an empty shard is a refusal, never a green job that judged nothing.
const named = fromFile === null ? null : new Set(readFileSync(fromFile, "utf8").split("\n").filter((l) => l !== ""));
const listed = named === null ? MUTANTS : MUTANTS.filter((m) => named.has(m.name));
if (named !== null && (named.size === 0 || listed.length !== named.size)) {
  console.log(`✗ refused: ${String(fromFile)} names ${String(named.size)} mutant(s), ${String(listed.length)} of them in the list`);
  process.exit(2);
}
const pool = shard === null ? listed : shardOf(listed, shard, parseCosts(readFileSync(join(ROOT, "scripts", "mutant-costs.tsv"), "utf8")), { tests: TESTS });
const selected = pool.filter((m) => only === null || m.name.includes(only));
if (shard !== null) {
  console.log(`  shard ${String(shard.index)}/${String(shard.count)}: ${String(selected.length)} of ${String(listed.length)} mutants`);
  if (selected.length === 0) {
    console.log("✗ refused: this shard selects no mutant");
    process.exit(2);
  }
}
// Every file a selected mutant plants into must be git HEAD's: an edited file would be "restored" to the edit,
// and a mutant a killed run left behind would be taken for the original.
const headOf = (f: string): string | null => {
  const r = spawnSync(gitBin(), ["show", `HEAD:${f}`], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { PATH: SYSTEM_PATH } });
  return r.status === 0 ? r.stdout : null;
};
const inRepo = (f: string): string => relative(ROOT, isAbsolute(f) ? f : join(ROOT, f));
const dirty = dirtyFiles(mutantFiles(selected, { file: FILE }).map(inRepo), headOf, (f) => readFileSync(join(ROOT, f), "utf8"));
if (dirty.length > 0) {
  console.log(`✗ refused: a mutant's file differs from git HEAD, commit or restore it first: ${dirty.join(", ")}`);
  process.exit(2);
}
const measured = new Map<string, number>();
let said = "";
const result = runMutants(selected, { file: FILE, tests: TESTS }, {
  run: (config, tests, batch) => {
    const r = vitest([...(config === undefined ? [] : ["--config", config]), "--bail=1", ...tests], config === undefined ? process.env : { ...process.env, VF_REQUIRE_DB: "1", ...(batch === true ? {} : { VF_DB_TEMPLATE: "0" }) });
    said = `${r.stdout}\n${r.stderr}`;
    return r.status;
  },
  said: () => said,
  read: (f) => readFileSync(f, "utf8"),
  write: (f, text) => writeFileSync(f, text),
  log: (line) => console.log(line),
  cost: (name, seconds) => measured.set(name, seconds),
  killed: (name) => (killedOut === null ? undefined : appendFileSync(killedOut, `${name}\n`)),
}, originals);
if (costsOut !== null) writeFileSync(costsOut, formatCosts(measured));
process.exit(result.code);
